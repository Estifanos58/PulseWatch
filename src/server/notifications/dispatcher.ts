import "server-only";
import { MONITORING_DEFAULTS } from "@/lib/constants/monitoring";
import { getAppBaseUrl } from "@/server/env";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import {
  computeRetryBackoffMs,
  renderDeploymentNotificationEmail,
  renderIncidentOpenedEmail,
  renderIncidentResolvedEmail,
  renderSleepProviderFailureEmail,
  type DeploymentEmailPayload,
  type IncidentEmailPayload,
  type SleepProviderFailureEmailPayload,
} from "@/server/notifications/outbox";
import {
  sendEmailViaResend,
  type EmailSendRequest,
  type EmailSendResult,
} from "@/server/notifications/providers/resend";
import { logStructured, sanitizeErrorMessage } from "@/server/security/sanitize";
import type { NotificationOutboxRecord } from "@/types/database";

export interface DispatchSummary {
  claimed: number;
  sent: number;
  requeued: number;
  permanentlyFailed: number;
  updateErrors: number;
}

export type EmailSenderFn = (req: EmailSendRequest) => Promise<EmailSendResult>;

export interface OutboxStoragePort {
  claimDue: (
    limit: number
  ) => Promise<{ data: NotificationOutboxRecord[] | null; error: { message: string } | null }>;
  updateItem: (
    id: string,
    patch: Record<string, unknown>
  ) => Promise<{ error: { message: string } | null }>;
}

function createSupabaseOutboxPort(): OutboxStoragePort {
  const admin = createSupabaseServiceClient();
  return {
    async claimDue(limit) {
      const { data, error } = await admin.rpc("claim_due_notifications", {
        p_limit: limit,
      });
      return {
        data: (data as NotificationOutboxRecord[] | null) ?? null,
        error,
      };
    },
    async updateItem(id, patch) {
      const { error } = await admin
        .from("notification_outbox")
        .update(patch)
        .eq("id", id);
      return { error };
    },
  };
}

function buildEmailFromOutboxItem(
  item: NotificationOutboxRecord,
  appBaseUrl: string
) {
  const payload = item.payload ?? {};

  if (
    item.event_type === "deployment_failed" ||
    item.event_type === "deployment_succeeded" ||
    item.event_type === "deployment_canceled"
  ) {
    const deployData: DeploymentEmailPayload = {
      deploymentId: item.deployment_id ?? item.id,
      projectId: String(payload.project_id ?? ""),
      projectName: String(payload.project_name ?? "Monitored Project"),
      integrationLabel: String(payload.integration_label ?? "Deployment"),
      provider: String(payload.provider ?? "vercel"),
      environment: String(payload.environment ?? "production"),
      status: String(payload.status ?? "error"),
      externalDeploymentId: String(
        payload.external_deployment_id ?? item.deployment_id ?? "unknown"
      ),
      branch: typeof payload.branch === "string" ? payload.branch : null,
      commitSha:
        typeof payload.commit_sha === "string" ? payload.commit_sha : null,
      commitMessage:
        typeof payload.commit_message === "string"
          ? payload.commit_message
          : null,
      deploymentUrl:
        typeof payload.deployment_url === "string"
          ? payload.deployment_url
          : null,
      inspectorUrl:
        typeof payload.inspector_url === "string"
          ? payload.inspector_url
          : null,
      eventTimestamp: String(payload.event_timestamp ?? item.created_at),
      appBaseUrl,
    };

    return renderDeploymentNotificationEmail(item.event_type, deployData);
  }

  if (item.event_type === "sleep_provider_failed") {
    const providerData: SleepProviderFailureEmailPayload = {
      providerActionId: item.provider_action_id ?? item.id,
      projectId: String(payload.project_id ?? ""),
      projectName: String(payload.project_name ?? "Monitored Project"),
      scheduleName: String(payload.schedule_name ?? "Service Sleep Schedule"),
      integrationLabel:
        typeof payload.integration_label === "string"
          ? payload.integration_label
          : null,
      actionType: payload.action_type === "suspend" ? "suspend" : "resume",
      triggerSource: String(payload.trigger_source ?? "reconciliation"),
      httpStatus:
        typeof payload.http_status === "number" ? payload.http_status : null,
      lastProviderState:
        typeof payload.last_provider_state === "string"
          ? payload.last_provider_state
          : null,
      suspenders: Array.isArray(payload.suspenders)
        ? payload.suspenders.filter((s): s is string => typeof s === "string")
        : [],
      errorMessage: String(
        payload.error_message ?? "Render provider action failed."
      ),
      failedAt: String(payload.failed_at ?? item.created_at),
      appBaseUrl,
    };

    return renderSleepProviderFailureEmail(providerData);
  }

  const emailData: IncidentEmailPayload = {
    incidentId: item.incident_id ?? item.id,
    projectName: String(payload.project_name ?? "Monitored Project"),
    monitorName: String(payload.monitor_name ?? "Service Component"),
    monitorType: String(payload.monitor_type ?? "custom"),
    safeTargetLabel: String(payload.safe_target_label ?? "Configured endpoint"),
    reasonCode: String(payload.reason_code ?? "http_error"),
    summary: String(payload.summary ?? "Confirmed availability failure"),
    consecutiveFailures:
      typeof payload.consecutive_failures === "number"
        ? payload.consecutive_failures
        : undefined,
    startedAt: String(payload.incident_started_at ?? item.created_at),
    detectedAt: String(payload.incident_detected_at ?? item.created_at),
    resolvedAt:
      typeof payload.incident_resolved_at === "string"
        ? payload.incident_resolved_at
        : null,
    latestResponseTimeMs:
      typeof payload.latest_response_time_ms === "number"
        ? payload.latest_response_time_ms
        : null,
    currentStatus:
      typeof payload.current_status === "string"
        ? payload.current_status
        : "operational",
    appBaseUrl,
  };

  if (item.event_type === "incident_resolved") {
    return renderIncidentResolvedEmail(emailData);
  }
  return renderIncidentOpenedEmail(emailData);
}

/**
 * Claims due outbox records atomically using `claim_due_notifications` RPC
 * (`FOR UPDATE SKIP LOCKED`), delivers via Resend with idempotency keys,
 * inspects every database `.update()` error, and applies exponential retry
 * backoff on transient errors.
 *
 * Delivery or outbox persistence failures NEVER roll back incidents or
 * interrupt monitoring.
 */
export async function dispatchDueNotifications(options?: {
  limit?: number;
  sender?: EmailSenderFn;
  runId?: string;
  storage?: OutboxStoragePort;
  appBaseUrl?: string;
}): Promise<DispatchSummary> {
  const storage = options?.storage ?? createSupabaseOutboxPort();
  const sender = options?.sender ?? sendEmailViaResend;
  const limit = options?.limit ?? MONITORING_DEFAULTS.OUTBOX_BATCH_LIMIT;
  const appBaseUrl = options?.appBaseUrl ?? getAppBaseUrl();

  const summary: DispatchSummary = {
    claimed: 0,
    sent: 0,
    requeued: 0,
    permanentlyFailed: 0,
    updateErrors: 0,
  };

  const claimResponse = await storage.claimDue(limit);
  if (!claimResponse) {
    return summary;
  }
  const { data: claimedRows, error: claimError } = claimResponse;

  if (claimError) {
    logStructured("error", "outbox_claim_failed", {
      runId: options?.runId,
      error: claimError.message,
    });
    return summary;
  }

  const items = claimedRows ?? [];
  summary.claimed = items.length;

  for (const item of items) {
    try {
      const rendered = buildEmailFromOutboxItem(item, appBaseUrl);
      const sendResult = await sender({
        to: item.recipient,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        idempotencyKey: item.idempotency_key,
      });

      if (sendResult.ok) {
        const { error: updateError } = await storage.updateItem(item.id, {
          delivery_status: "sent",
          sent_at: new Date().toISOString(),
          provider_message_id: sendResult.messageId,
          last_error: null,
        });

        if (updateError) {
          summary.updateErrors += 1;
          logStructured("error", "outbox_mark_sent_failed", {
            runId: options?.runId,
            outboxId: item.id,
            incidentId: item.incident_id,
            providerMessageId: sendResult.messageId,
            error: updateError.message,
          });
        } else {
          summary.sent += 1;
        }
      } else {
        const shouldRetry =
          sendResult.retryable &&
          item.attempt_count < MONITORING_DEFAULTS.OUTBOX_MAX_ATTEMPTS;

        if (shouldRetry) {
          const nextAttempt = new Date(
            Date.now() + computeRetryBackoffMs(item.attempt_count)
          ).toISOString();
          const { error: updateError } = await storage.updateItem(item.id, {
            delivery_status: "pending",
            next_attempt_at: nextAttempt,
            last_error: sanitizeErrorMessage(sendResult.error),
          });
          if (updateError) {
            summary.updateErrors += 1;
            logStructured("error", "outbox_requeue_update_failed", {
              runId: options?.runId,
              outboxId: item.id,
              incidentId: item.incident_id,
              error: updateError.message,
            });
          } else {
            summary.requeued += 1;
          }
        } else {
          const { error: updateError } = await storage.updateItem(item.id, {
            delivery_status: "failed",
            last_error: sanitizeErrorMessage(sendResult.error),
          });
          if (updateError) {
            summary.updateErrors += 1;
            logStructured("error", "outbox_mark_failed_update_failed", {
              runId: options?.runId,
              outboxId: item.id,
              incidentId: item.incident_id,
              error: updateError.message,
            });
          } else {
            summary.permanentlyFailed += 1;
          }
        }
      }
    } catch (err) {
      const shouldRetry =
        item.attempt_count < MONITORING_DEFAULTS.OUTBOX_MAX_ATTEMPTS;
      const nextAttempt = new Date(
        Date.now() + computeRetryBackoffMs(item.attempt_count)
      ).toISOString();

      const { error: updateError } = await storage.updateItem(item.id, {
        delivery_status: shouldRetry ? "pending" : "failed",
        next_attempt_at: nextAttempt,
        last_error: sanitizeErrorMessage(err),
      });

      if (updateError) {
        summary.updateErrors += 1;
        logStructured("error", "outbox_exception_recovery_update_failed", {
          runId: options?.runId,
          outboxId: item.id,
          incidentId: item.incident_id,
          error: updateError.message,
        });
      } else if (shouldRetry) {
        summary.requeued += 1;
      } else {
        summary.permanentlyFailed += 1;
      }
    }
  }

  return summary;
}
