import "server-only";
import { MONITORING_DEFAULTS } from "@/lib/constants/monitoring";
import { getAppBaseUrl } from "@/server/env";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import {
  computeRetryBackoffMs,
  renderIncidentOpenedEmail,
  renderIncidentResolvedEmail,
  type IncidentEmailPayload,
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
}

export type EmailSenderFn = (req: EmailSendRequest) => Promise<EmailSendResult>;

function buildEmailFromOutboxItem(
  item: NotificationOutboxRecord,
  appBaseUrl: string
) {
  const payload = item.payload ?? {};
  const emailData: IncidentEmailPayload = {
    incidentId: item.incident_id,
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
 * and applies exponential retry backoff on transient errors.
 *
 * Delivery failures NEVER roll back incidents or interrupt monitoring.
 */
export async function dispatchDueNotifications(options?: {
  limit?: number;
  sender?: EmailSenderFn;
  runId?: string;
}): Promise<DispatchSummary> {
  const admin = createSupabaseServiceClient();
  const sender = options?.sender ?? sendEmailViaResend;
  const limit = options?.limit ?? MONITORING_DEFAULTS.OUTBOX_BATCH_LIMIT;
  const appBaseUrl = getAppBaseUrl();

  const summary: DispatchSummary = {
    claimed: 0,
    sent: 0,
    requeued: 0,
    permanentlyFailed: 0,
  };

  const { data: claimedRows, error: claimError } = await admin.rpc(
    "claim_due_notifications",
    { p_limit: limit }
  );

  if (claimError) {
    logStructured("error", "outbox_claim_failed", {
      runId: options?.runId,
      error: claimError.message,
    });
    return summary;
  }

  const items = (claimedRows ?? []) as NotificationOutboxRecord[];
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
        await admin
          .from("notification_outbox")
          .update({
            delivery_status: "sent",
            sent_at: new Date().toISOString(),
            provider_message_id: sendResult.messageId,
            last_error: null,
          })
          .eq("id", item.id);
        summary.sent += 1;
      } else {
        const shouldRetry =
          sendResult.retryable &&
          item.attempt_count < MONITORING_DEFAULTS.OUTBOX_MAX_ATTEMPTS;

        if (shouldRetry) {
          const nextAttempt = new Date(
            Date.now() + computeRetryBackoffMs(item.attempt_count)
          ).toISOString();
          await admin
            .from("notification_outbox")
            .update({
              delivery_status: "pending",
              next_attempt_at: nextAttempt,
              last_error: sanitizeErrorMessage(sendResult.error),
            })
            .eq("id", item.id);
          summary.requeued += 1;
        } else {
          await admin
            .from("notification_outbox")
            .update({
              delivery_status: "failed",
              last_error: sanitizeErrorMessage(sendResult.error),
            })
            .eq("id", item.id);
          summary.permanentlyFailed += 1;
        }
      }
    } catch (err) {
      const shouldRetry =
        item.attempt_count < MONITORING_DEFAULTS.OUTBOX_MAX_ATTEMPTS;
      const nextAttempt = new Date(
        Date.now() + computeRetryBackoffMs(item.attempt_count)
      ).toISOString();

      await admin
        .from("notification_outbox")
        .update({
          delivery_status: shouldRetry ? "pending" : "failed",
          next_attempt_at: nextAttempt,
          last_error: sanitizeErrorMessage(err),
        })
        .eq("id", item.id);

      if (shouldRetry) {
        summary.requeued += 1;
      } else {
        summary.permanentlyFailed += 1;
      }
    }
  }

  return summary;
}
