import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SLEEP_DEFAULTS,
  type RenderSuspendState,
  type SleepLifecycleEventType,
  type SleepProviderActionTrigger,
  type SleepProviderActionType,
} from "@/lib/constants/monitoring";
import { getAdminAlertEmail, getRenderApiKey } from "@/server/env";
import {
  createRenderApiClient,
  getBlockingNonUserSuspenders,
  type RenderApiCallResult,
  type RenderApiClient,
} from "@/server/scheduling/render-api";
import { getCurrentOrNextWindowForSchedule } from "@/server/scheduling/recurrence";
import { logStructured, sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  DeploymentIntegrationRecord,
  ServiceSleepOccurrenceRecord,
  ServiceSleepProviderActionRecord,
  ServiceSleepScheduleRecord,
} from "@/types/database";

export function computeProviderRetryDelayMs(params: {
  attemptCount: number;
  rateLimited: boolean;
  retryAfterMs: number | null;
}): number {
  if (params.rateLimited) {
    const raw = params.retryAfterMs ?? 60_000;
    return Math.min(15 * 60_000, Math.max(15_000, raw));
  }
  const exp = 15_000 * 2 ** Math.max(0, params.attemptCount - 1);
  return Math.min(15 * 60_000, exp);
}

export function isMissingProviderQueueSchemaError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "42703" ||
    error.code === "PGRST202" ||
    error.code === "PGRST204" ||
    error.code === "PGRST205" ||
    /Could not find the .* (table|function|column) .* in the schema cache|Could not find the '.*' column .* in the schema cache|relation .* does not exist|function .* does not exist|column .* does not exist/i.test(
      error.message ?? ""
    )
  );
}

export async function enqueueSleepProviderAction(params: {
  admin: SupabaseClient;
  scheduleId: string | null;
  occurrenceId: string | null;
  deploymentIntegrationId: string | null;
  projectId: string;
  providerServiceId: string;
  actionType: SleepProviderActionType;
  triggerSource: SleepProviderActionTrigger;
  idempotencyKey: string;
  nowMs?: number;
}): Promise<{ id: string } | null> {
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();

  if (params.actionType === "resume") {
    // Prevent any stale queued suspends for the same Render service from racing behind a resume
    await params.admin
      .from("service_sleep_provider_actions")
      .update({
        status: "canceled",
        lease_owner: null,
        lease_expires_at: null,
        last_error: `Canceled because ${params.triggerSource} requested service resume.`,
      })
      .eq("provider_service_id", params.providerServiceId)
      .eq("action_type", "suspend")
      .in("status", ["pending", "awaiting_confirmation"]);
  }

  const { data, error } = await params.admin
    .from("service_sleep_provider_actions")
    .upsert(
      {
        schedule_id: params.scheduleId,
        occurrence_id: params.occurrenceId,
        deployment_integration_id: params.deploymentIntegrationId,
        project_id: params.projectId,
        provider: "render",
        provider_service_id: params.providerServiceId,
        action_type: params.actionType,
        trigger_source: params.triggerSource,
        idempotency_key: params.idempotencyKey,
        status: "pending",
        next_attempt_at: nowIso,
      },
      { onConflict: "idempotency_key", ignoreDuplicates: true }
    )
    .select("id")
    .maybeSingle();

  if (error) {
    if (!isMissingProviderQueueSchemaError(error)) {
      logStructured("warn", "provider_action_enqueue_failed", {
        scheduleId: params.scheduleId,
        actionType: params.actionType,
        error: error.message,
      });
    }
    return null;
  }

  if (data) {
    return data as { id: string };
  }

  // Row already existed cleanly via idempotency_key
  const { data: existing } = await params.admin
    .from("service_sleep_provider_actions")
    .select("id")
    .eq("idempotency_key", params.idempotencyKey)
    .maybeSingle();

  return (existing as { id: string } | null) ?? null;
}

async function loadScheduleMonitors(
  admin: SupabaseClient,
  scheduleId: string | null,
  occurrenceId: string | null
): Promise<string[]> {
  if (scheduleId) {
    const { data } = await admin
      .from("service_sleep_schedule_monitors")
      .select("monitor_id")
      .eq("schedule_id", scheduleId);
    const ids = ((data ?? []) as Array<{ monitor_id: string }>).map(
      (r) => r.monitor_id
    );
    if (ids.length > 0) return ids;
  }

  if (occurrenceId) {
    const { data } = await admin
      .from("service_sleep_occurrences")
      .select("monitor_ids")
      .eq("id", occurrenceId)
      .maybeSingle();
    const occ = data as Pick<ServiceSleepOccurrenceRecord, "monitor_ids"> | null;
    if (occ?.monitor_ids?.length) return occ.monitor_ids;
  }

  return [];
}

async function insertLifecycleEvent(params: {
  admin: SupabaseClient;
  scheduleId: string | null;
  occurrenceId: string | null;
  projectId: string;
  eventType: SleepLifecycleEventType;
  summary: string;
  details?: Record<string, unknown>;
}) {
  await params.admin.from("service_sleep_lifecycle_events").insert({
    schedule_id: params.scheduleId,
    occurrence_id: params.occurrenceId,
    project_id: params.projectId,
    event_type: params.eventType,
    summary: params.summary,
    details: params.details ?? {},
  });
}

async function enqueueSleepProviderFailureNotification(params: {
  admin: SupabaseClient;
  action: ServiceSleepProviderActionRecord;
  schedule: ServiceSleepScheduleRecord | null;
  httpStatus: number | null;
  providerState?: RenderSuspendState | null;
  suspenders?: string[];
  errorMessage: string;
  nowMs: number;
}): Promise<void> {
  const { admin, action, schedule, nowMs } = params;
  const nowIso = new Date(nowMs).toISOString();

  try {
    const settingsQuery = await admin
      .from("notification_settings")
      .select("alert_email")
      .eq("id", "owner")
      .maybeSingle();

    const recipient =
      (settingsQuery?.data as { alert_email?: string | null } | null)
        ?.alert_email?.trim() ||
      getAdminAlertEmail() ||
      null;

    if (!recipient) {
      logStructured("warn", "sleep_provider_failure_no_recipient", {
        providerActionId: action.id,
        actionType: action.action_type,
      });
      return;
    }

    let projectName = "Project";
    let integrationLabel: string | null = null;

    const projRes = await admin
      .from("projects")
      .select("name")
      .eq("id", action.project_id)
      .maybeSingle();
    if ((projRes?.data as { name?: string } | null)?.name) {
      projectName = (projRes.data as { name: string }).name;
    }

    if (action.deployment_integration_id) {
      const intRes = await admin
        .from("deployment_integrations")
        .select("display_label")
        .eq("id", action.deployment_integration_id)
        .maybeSingle();
      integrationLabel =
        (intRes?.data as { display_label?: string | null } | null)
          ?.display_label ?? null;
    }

    const { error } = await admin.from("notification_outbox").upsert(
      {
        incident_id: null,
        deployment_id: null,
        provider_action_id: action.id,
        event_type: "sleep_provider_failed",
        channel: "email",
        recipient,
        idempotency_key: `sleep_provider_failed:${action.id}`,
        delivery_status: "pending",
        next_attempt_at: nowIso,
        payload: {
          project_id: action.project_id,
          project_name: projectName,
          schedule_id: schedule?.id ?? action.schedule_id,
          schedule_name:
            schedule?.name ?? integrationLabel ?? "Removed Sleep Schedule",
          integration_label: integrationLabel,
          action_type: action.action_type,
          trigger_source: action.trigger_source,
          http_status: params.httpStatus,
          last_provider_state:
            params.providerState ?? action.last_provider_state,
          suspenders: params.suspenders ?? action.last_suspenders ?? [],
          error_message: params.errorMessage,
          failed_at: nowIso,
        },
      },
      { onConflict: "idempotency_key", ignoreDuplicates: true }
    );

    if (error && !isMissingProviderQueueSchemaError(error)) {
      logStructured("warn", "sleep_provider_outbox_enqueue_failed", {
        providerActionId: action.id,
        error: error.message,
      });
    }
  } catch (err) {
    logStructured("warn", "sleep_provider_outbox_enqueue_exception", {
      providerActionId: action.id,
      error: sanitizeErrorMessage(err),
    });
  }
}

async function applyConfirmedSuspend(params: {
  admin: SupabaseClient;
  action: ServiceSleepProviderActionRecord;
  schedule: ServiceSleepScheduleRecord | null;
  providerState: RenderSuspendState;
  suspenders: string[];
  runId: string;
  nowMs: number;
}) {
  const { admin, action, schedule, runId, nowMs } = params;
  const nowIso = new Date(nowMs).toISOString();

  await admin
    .from("service_sleep_provider_actions")
    .update({
      status: "succeeded",
      lease_owner: null,
      lease_expires_at: null,
      confirmed_at: nowIso,
      last_provider_state: params.providerState,
      last_suspenders: params.suspenders,
      last_error: null,
    })
    .eq("id", action.id);

  // If schedule was deleted/paused/disabled before suspend completed, immediately
  // trigger a safety resume so the service is NEVER left unintentionally suspended!
  if (
    !schedule ||
    !schedule.is_enabled ||
    schedule.is_paused ||
    schedule.lifecycle_state === "resuming" ||
    (schedule.next_resume_at && Date.parse(schedule.next_resume_at) <= nowMs)
  ) {
    const safetyTrigger: SleepProviderActionTrigger = !schedule
      ? "schedule_deleted"
      : !schedule.is_enabled
        ? "schedule_disabled"
        : schedule.is_paused
          ? "schedule_paused"
          : "cron_end";

    await enqueueSleepProviderAction({
      admin,
      scheduleId: schedule?.id ?? null,
      occurrenceId: action.occurrence_id,
      deploymentIntegrationId: action.deployment_integration_id,
      projectId: action.project_id,
      providerServiceId: action.provider_service_id,
      actionType: "resume",
      triggerSource: safetyTrigger,
      idempotencyKey: `render:safety_resume:${action.id}`,
      nowMs,
    });

    if (schedule) {
      await admin
        .from("service_sleep_schedules")
        .update({
          lifecycle_state: "resuming",
          last_provider_state: params.providerState,
          last_provider_sync_at: nowIso,
          last_provider_error: null,
        })
        .eq("id", schedule.id);
    }

    await insertLifecycleEvent({
      admin,
      scheduleId: schedule?.id ?? null,
      occurrenceId: action.occurrence_id,
      projectId: action.project_id,
      eventType: "provider_state_reconciled",
      summary: `Render confirmed suspension for "${schedule?.name ?? action.provider_service_id}", but sleep window is inactive or ended; queued immediate safety resume.`,
      details: { actor_type: "render_api", run_id: runId, trigger: safetyTrigger },
    });
    return;
  }

  if (action.occurrence_id) {
    await admin
      .from("service_sleep_occurrences")
      .update({
        status: "sleeping",
        actual_started_at: nowIso,
      })
      .eq("id", action.occurrence_id);
  }

  await admin
    .from("service_sleep_schedules")
    .update({
      lifecycle_state: "sleeping",
      last_sleep_started_at: nowIso,
      last_provider_state: params.providerState,
      last_provider_sync_at: nowIso,
      last_provider_error: null,
    })
    .eq("id", schedule.id);

  await insertLifecycleEvent({
    admin,
    scheduleId: schedule.id,
    occurrenceId: action.occurrence_id,
    projectId: action.project_id,
    eventType: "provider_suspend_confirmed",
    summary: `Render confirmed "${schedule.name}" is suspended; checks remain paused until ${schedule.next_resume_at ?? "window end"}.`,
    details: {
      actor_type: "render_api",
      run_id: runId,
      suspenders: params.suspenders,
    },
  });
}

async function applyConfirmedResume(params: {
  admin: SupabaseClient;
  action: ServiceSleepProviderActionRecord;
  schedule: ServiceSleepScheduleRecord | null;
  providerState: RenderSuspendState;
  suspenders: string[];
  runId: string;
  nowMs: number;
}) {
  const { admin, action, schedule, runId, nowMs } = params;
  const nowIso = new Date(nowMs).toISOString();

  await admin
    .from("service_sleep_provider_actions")
    .update({
      status: "succeeded",
      lease_owner: null,
      lease_expires_at: null,
      confirmed_at: nowIso,
      last_provider_state: params.providerState,
      last_suspenders: params.suspenders,
      last_error: null,
    })
    .eq("id", action.id);

  const monitorIds = await loadScheduleMonitors(
    admin,
    schedule?.id ?? null,
    action.occurrence_id
  );

  // Wake monitors ONLY after Render confirms the service is not_suspended
  if (monitorIds.length > 0) {
    await admin
      .from("monitors")
      .update({ next_check_at: nowIso })
      .in("id", monitorIds)
      .gt("next_check_at", nowIso);
  }

  const graceSec = Math.max(
    SLEEP_DEFAULTS.MIN_WARMUP_GRACE_SECONDS,
    schedule?.warmup_grace_seconds ?? SLEEP_DEFAULTS.DEFAULT_WARMUP_GRACE_SECONDS
  );
  const warmupUntilIso = new Date(nowMs + graceSec * 1000).toISOString();

  const shouldEnterWarmup =
    Boolean(schedule) &&
    schedule!.is_enabled &&
    action.trigger_source !== "schedule_disabled" &&
    action.trigger_source !== "schedule_deleted";

  const nextState = shouldEnterWarmup ? "warming_up" : "active";
  const occStatus =
    action.trigger_source === "emergency_resume"
      ? "emergency_resumed"
      : shouldEnterWarmup
        ? "warming_up"
        : "completed";

  if (action.occurrence_id) {
    await admin
      .from("service_sleep_occurrences")
      .update({
        status: occStatus,
        actual_ended_at: nowIso,
        warmup_ends_at: warmupUntilIso,
      })
      .eq("id", action.occurrence_id);
  }

  if (schedule) {
    const { nextWindow } = getCurrentOrNextWindowForSchedule(schedule, nowMs);
    await admin
      .from("service_sleep_schedules")
      .update({
        lifecycle_state: nextState,
        current_occurrence_id:
          nextState === "warming_up" ? (action.occurrence_id ?? schedule.current_occurrence_id) : null,
        next_resume_at: null,
        warmup_until: nextState === "warming_up" ? warmupUntilIso : null,
        next_sleep_at: nextWindow?.startsAtIso ?? null,
        last_resumed_at: nowIso,
        ...(action.trigger_source === "emergency_resume"
          ? { emergency_resumed_at: nowIso }
          : {}),
        last_provider_state: params.providerState,
        last_provider_sync_at: nowIso,
        last_provider_error: null,
      })
      .eq("id", schedule.id);
  }

  await insertLifecycleEvent({
    admin,
    scheduleId: schedule?.id ?? null,
    occurrenceId: action.occurrence_id,
    projectId: action.project_id,
    eventType: "provider_resume_confirmed",
    summary: schedule
      ? nextState === "warming_up"
        ? `Render confirmed "${schedule.name}" resumed; monitoring restarted under ${graceSec}s warm-up grace.`
        : `Render confirmed "${schedule.name}" resumed; monitoring is active.`
      : `Render confirmed service resumed safely following schedule removal.`,
    details: {
      actor_type: "render_api",
      run_id: runId,
      trigger_source: action.trigger_source,
      next_state: nextState,
    },
  });
}

async function handleActionFailure(params: {
  admin: SupabaseClient;
  action: ServiceSleepProviderActionRecord;
  schedule: ServiceSleepScheduleRecord | null;
  httpStatus: number | null;
  providerState?: RenderSuspendState | null;
  suspenders?: string[];
  errorMessage: string;
  retryable: boolean;
  rateLimited: boolean;
  retryAfterMs: number | null;
  nextAttemptCount: number;
  runId: string;
  nowMs: number;
}) {
  const { admin, action, schedule, nextAttemptCount, nowMs, runId } = params;
  const nowIso = new Date(nowMs).toISOString();
  const safeErr = sanitizeErrorMessage(params.errorMessage, 240);
  const canRetry = params.retryable && nextAttemptCount < action.max_attempts;

  if (canRetry) {
    const delayMs = computeProviderRetryDelayMs({
      attemptCount: nextAttemptCount,
      rateLimited: params.rateLimited,
      retryAfterMs: params.retryAfterMs,
    });
    const nextAttemptIso = new Date(nowMs + delayMs).toISOString();
    const keepAwaiting = Boolean(action.accepted_at);

    await admin
      .from("service_sleep_provider_actions")
      .update({
        status: keepAwaiting ? "awaiting_confirmation" : "pending",
        attempt_count: nextAttemptCount,
        next_attempt_at: nextAttemptIso,
        lease_owner: null,
        lease_expires_at: null,
        last_http_status: params.httpStatus,
        ...(params.providerState ? { last_provider_state: params.providerState } : {}),
        ...(params.suspenders ? { last_suspenders: params.suspenders } : {}),
        last_error: safeErr,
      })
      .eq("id", action.id);

    if (schedule) {
      await admin
        .from("service_sleep_schedules")
        .update({
          last_provider_sync_at: nowIso,
          last_provider_error: safeErr,
        })
        .eq("id", schedule.id);
    }
    return;
  }

  // Permanent failure or retry ceiling exhausted
  await admin
    .from("service_sleep_provider_actions")
    .update({
      status: "failed",
      attempt_count: nextAttemptCount,
      lease_owner: null,
      lease_expires_at: null,
      last_http_status: params.httpStatus,
      ...(params.providerState ? { last_provider_state: params.providerState } : {}),
      ...(params.suspenders ? { last_suspenders: params.suspenders } : {}),
      last_error: safeErr,
    })
    .eq("id", action.id);

  if (schedule) {
    if (action.action_type === "suspend" && schedule.lifecycle_state === "suspending") {
      // Revert stuck suspending back to active and wake monitors so outages aren't hidden!
      const monitorIds = await loadScheduleMonitors(
        admin,
        schedule.id,
        action.occurrence_id
      );
      if (monitorIds.length > 0) {
        await admin
          .from("monitors")
          .update({ next_check_at: nowIso })
          .in("id", monitorIds)
          .gt("next_check_at", nowIso);
      }

      if (action.occurrence_id) {
        await admin
          .from("service_sleep_occurrences")
          .update({
            status: "canceled",
            resolution_reason: `Render suspend failed: ${safeErr}`,
          })
          .eq("id", action.occurrence_id);
      }

      const { nextWindow } = getCurrentOrNextWindowForSchedule(schedule, nowMs);
      await admin
        .from("service_sleep_schedules")
        .update({
          lifecycle_state: "active",
          current_occurrence_id: null,
          next_resume_at: null,
          next_sleep_at: nextWindow?.startsAtIso ?? null,
          last_provider_sync_at: nowIso,
          last_provider_error: safeErr,
        })
        .eq("id", schedule.id);
    } else {
      await admin
        .from("service_sleep_schedules")
        .update({
          last_provider_sync_at: nowIso,
          last_provider_error: safeErr,
        })
        .eq("id", schedule.id);
    }
  }

  await insertLifecycleEvent({
    admin,
    scheduleId: schedule?.id ?? null,
    occurrenceId: action.occurrence_id,
    projectId: action.project_id,
    eventType:
      action.action_type === "suspend"
        ? "provider_suspend_failed"
        : "provider_resume_failed",
    summary: `Render ${action.action_type} failed for "${schedule?.name ?? action.provider_service_id}": ${safeErr}`,
    details: {
      actor_type: "render_api",
      run_id: runId,
      http_status: params.httpStatus,
      attempt_count: nextAttemptCount,
      suspenders: params.suspenders ?? action.last_suspenders ?? [],
    },
  });

  await enqueueSleepProviderFailureNotification({
    admin,
    action,
    schedule,
    httpStatus: params.httpStatus,
    providerState: params.providerState,
    suspenders: params.suspenders,
    errorMessage: safeErr,
    nowMs,
  });
}

export async function processSingleProviderAction(params: {
  admin: SupabaseClient;
  action: ServiceSleepProviderActionRecord;
  schedule: ServiceSleepScheduleRecord | null;
  runId: string;
  nowMs?: number;
  apiKey?: string;
  renderClient?: RenderApiClient;
}): Promise<{ outcome: "confirmed" | "awaiting_confirmation" | "retry_scheduled" | "failed" | "canceled" }> {
  const { admin, action, schedule, runId } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const apiKey = params.apiKey ?? getRenderApiKey();
  const client = params.renderClient ?? createRenderApiClient();
  const nextAttempt = action.attempt_count + 1;

  // Before suspending, verify the window hasn't already expired or been canceled
  if (
    action.action_type === "suspend" &&
    (!schedule ||
      !schedule.is_enabled ||
      schedule.is_paused ||
      schedule.lifecycle_state === "resuming" ||
      (schedule.next_resume_at && Date.parse(schedule.next_resume_at) <= nowMs))
  ) {
    if (action.accepted_at && apiKey) {
      // Suspend request was already accepted by Render — check actual Render status
      const verify = await client.getService(action.provider_service_id, apiKey);
      if (verify.ok && verify.service?.suspended === "suspended") {
        await applyConfirmedSuspend({
          admin,
          action,
          schedule,
          providerState: verify.service.suspended,
          suspenders: verify.service.suspenders,
          runId,
          nowMs,
        });
        return { outcome: "confirmed" };
      }
    }

    await admin
      .from("service_sleep_provider_actions")
      .update({
        status: "canceled",
        lease_owner: null,
        lease_expires_at: null,
        last_error: "Sleep window ended or schedule became inactive before suspension.",
      })
      .eq("id", action.id);

    if (schedule && schedule.lifecycle_state === "suspending") {
      const monitorIds = await loadScheduleMonitors(
        admin,
        schedule.id,
        action.occurrence_id
      );
      if (monitorIds.length > 0) {
        await admin
          .from("monitors")
          .update({ next_check_at: nowIso })
          .in("id", monitorIds)
          .gt("next_check_at", nowIso);
      }
      await admin
        .from("service_sleep_schedules")
        .update({
          lifecycle_state: "active",
          current_occurrence_id: null,
          next_resume_at: null,
        })
        .eq("id", schedule.id);
    }
    return { outcome: "canceled" };
  }

  if (!apiKey) {
    await handleActionFailure({
      admin,
      action,
      schedule,
      httpStatus: null,
      errorMessage:
        "RENDER_API_KEY is not configured in server environment variables.",
      retryable: action.action_type === "resume",
      rateLimited: false,
      retryAfterMs: null,
      nextAttemptCount: nextAttempt,
      runId,
      nowMs,
    });
    return { outcome: "failed" };
  }

  let acceptedAt = action.accepted_at;
  let lastHttpStatus: number | null = action.last_http_status;

  // Pre-flight Render inspection BEFORE calling POST /suspend or POST /resume:
  // 1) For suspend: never take ownership of a service already suspended manually
  //    or by Render for billing/administrative/crashloop reasons.
  // 2) For background reconciliation resume: inspect GET first so Render API
  //    rate limits aren't burned when the service is already awake or admin-blocked.
  if (!acceptedAt) {
    if (action.action_type === "suspend") {
      const preInspect = await client.getService(action.provider_service_id, apiKey);
      if (!preInspect.ok || !preInspect.service) {
        await handleActionFailure({
          admin,
          action,
          schedule,
          httpStatus: preInspect.httpStatus,
          errorMessage:
            preInspect.errorMessage ??
            "Unable to inspect Render service state before suspending.",
          retryable: preInspect.retryable,
          rateLimited: preInspect.rateLimited,
          retryAfterMs: preInspect.retryAfterMs,
          nextAttemptCount: nextAttempt,
          runId,
          nowMs,
        });
        return {
          outcome:
            preInspect.retryable && nextAttempt < action.max_attempts
              ? "retry_scheduled"
              : "failed",
        };
      }

      const preSvc = preInspect.service;
      if (preSvc.type === "static_site") {
        await handleActionFailure({
          admin,
          action,
          schedule,
          httpStatus: preInspect.httpStatus,
          providerState: preSvc.suspended,
          suspenders: preSvc.suspenders,
          errorMessage:
            "Render static sites cannot be suspended via the Render API. Switch this schedule to Passive mode.",
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          nextAttemptCount: nextAttempt,
          runId,
          nowMs,
        });
        return { outcome: "failed" };
      }

      if (preSvc.suspended === "suspended" || preSvc.suspenders.length > 0) {
        const nonUserBlockers = getBlockingNonUserSuspenders(preSvc.suspenders);
        const alreadyMsg =
          nonUserBlockers.length > 0
            ? `Render service is already suspended by Render (${nonUserBlockers.join(", ")}); PulseWatch will not take ownership or resume it automatically.`
            : `Render service is already suspended externally${preSvc.suspenders.length ? ` (${preSvc.suspenders.join(", ")})` : ""}; PulseWatch will not take ownership of a pre-existing suspension.`;

        await handleActionFailure({
          admin,
          action,
          schedule,
          httpStatus: preInspect.httpStatus,
          providerState: preSvc.suspended,
          suspenders: preSvc.suspenders,
          errorMessage: alreadyMsg,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          nextAttemptCount: nextAttempt,
          runId,
          nowMs,
        });
        return { outcome: "failed" };
      }

      if (preSvc.suspended === "unknown") {
        await handleActionFailure({
          admin,
          action,
          schedule,
          httpStatus: preInspect.httpStatus,
          providerState: preSvc.suspended,
          suspenders: preSvc.suspenders,
          errorMessage:
            "Render returned an indeterminate suspension state before suspend; deferring for safety.",
          retryable: true,
          rateLimited: false,
          retryAfterMs: null,
          nextAttemptCount: nextAttempt,
          runId,
          nowMs,
        });
        return {
          outcome: nextAttempt < action.max_attempts ? "retry_scheduled" : "failed",
        };
      }
    } else if (action.trigger_source === "reconciliation") {
      const preInspect = await client.getService(action.provider_service_id, apiKey);
      if (preInspect.ok && preInspect.service) {
        const preSvc = preInspect.service;
        const blockers = getBlockingNonUserSuspenders(preSvc.suspenders);
        if (preSvc.suspended === "not_suspended" && blockers.length === 0) {
          await applyConfirmedResume({
            admin,
            action,
            schedule,
            providerState: preSvc.suspended,
            suspenders: preSvc.suspenders,
            runId,
            nowMs,
          });
          return { outcome: "confirmed" };
        }
        if (blockers.length > 0) {
          await handleActionFailure({
            admin,
            action,
            schedule,
            httpStatus: preInspect.httpStatus,
            providerState: preSvc.suspended,
            suspenders: preSvc.suspenders,
            errorMessage: `Render service resume is blocked by non-user suspender(s): ${blockers.join(", ")}.`,
            retryable: false,
            rateLimited: false,
            retryAfterMs: null,
            nextAttemptCount: nextAttempt,
            runId,
            nowMs,
          });
          return { outcome: "failed" };
        }
      }
    }
  }

  // Step A: Execute mutation only if we haven't received 2xx acceptance yet
  if (!acceptedAt) {
    const mutationRes: RenderApiCallResult =
      action.action_type === "suspend"
        ? await client.suspendService(action.provider_service_id, apiKey)
        : await client.resumeService(action.provider_service_id, apiKey);

    lastHttpStatus = mutationRes.httpStatus;

    if (!mutationRes.ok) {
      await handleActionFailure({
        admin,
        action,
        schedule,
        httpStatus: mutationRes.httpStatus,
        errorMessage:
          mutationRes.errorMessage ?? `Render ${action.action_type} call failed.`,
        retryable: mutationRes.retryable,
        rateLimited: mutationRes.rateLimited,
        retryAfterMs: mutationRes.retryAfterMs,
        nextAttemptCount: nextAttempt,
        runId,
        nowMs,
      });
      return {
        outcome:
          mutationRes.retryable && nextAttempt < action.max_attempts
            ? "retry_scheduled"
            : "failed",
      };
    }

    acceptedAt = nowIso;
    await admin
      .from("service_sleep_provider_actions")
      .update({
        accepted_at: acceptedAt,
        last_http_status: lastHttpStatus,
      })
      .eq("id", action.id);
  }

  // Step B: Verify actual service state via GET /v1/services/{serviceId}
  // Never assume HTTP 202 Accepted means suspend/resume has completed!
  const inspectRes = await client.getService(action.provider_service_id, apiKey);
  if (!inspectRes.ok || !inspectRes.service) {
    const backoffMs = computeProviderRetryDelayMs({
      attemptCount: nextAttempt,
      rateLimited: inspectRes.rateLimited,
      retryAfterMs: inspectRes.retryAfterMs,
    });
    const canPollRetry =
      (inspectRes.retryable || inspectRes.ok) && nextAttempt < action.max_attempts;

    if (canPollRetry) {
      await admin
        .from("service_sleep_provider_actions")
        .update({
          status: "awaiting_confirmation",
          attempt_count: nextAttempt,
          next_attempt_at: new Date(nowMs + backoffMs).toISOString(),
          lease_owner: null,
          lease_expires_at: null,
          accepted_at: acceptedAt,
          last_http_status: inspectRes.httpStatus ?? lastHttpStatus,
          last_error:
            inspectRes.errorMessage ??
            "Waiting to verify service state via Render API.",
        })
        .eq("id", action.id);
      return { outcome: "awaiting_confirmation" };
    }

    await handleActionFailure({
      admin,
      action: { ...action, accepted_at: acceptedAt },
      schedule,
      httpStatus: inspectRes.httpStatus ?? lastHttpStatus,
      errorMessage:
        inspectRes.errorMessage ?? "Unable to confirm Render service state.",
      retryable: false,
      rateLimited: false,
      retryAfterMs: null,
      nextAttemptCount: nextAttempt,
      runId,
      nowMs,
    });
    return { outcome: "failed" };
  }

  const service = inspectRes.service;

  if (service.type === "static_site" && action.action_type === "suspend") {
    await handleActionFailure({
      admin,
      action,
      schedule,
      httpStatus: inspectRes.httpStatus,
      providerState: service.suspended,
      suspenders: service.suspenders,
      errorMessage:
        "Render static sites cannot be suspended via the Render API. Switch this schedule to Passive mode.",
      retryable: false,
      rateLimited: false,
      retryAfterMs: null,
      nextAttemptCount: nextAttempt,
      runId,
      nowMs,
    });
    return { outcome: "failed" };
  }

  if (action.action_type === "suspend") {
    if (service.suspended === "suspended") {
      await applyConfirmedSuspend({
        admin,
        action,
        schedule,
        providerState: service.suspended,
        suspenders: service.suspenders,
        runId,
        nowMs,
      });
      return { outcome: "confirmed" };
    }
  } else {
    // action_type === "resume"
    const blockers = getBlockingNonUserSuspenders(service.suspenders);
    if (blockers.length > 0) {
      await handleActionFailure({
        admin,
        action: { ...action, accepted_at: acceptedAt },
        schedule,
        httpStatus: inspectRes.httpStatus,
        providerState: service.suspended,
        suspenders: service.suspenders,
        errorMessage: `Render service resume is blocked by non-user suspender(s): ${blockers.join(", ")}.`,
        retryable: false,
        rateLimited: false,
        retryAfterMs: null,
        nextAttemptCount: nextAttempt,
        runId,
        nowMs,
      });
      return { outcome: "failed" };
    }

    if (service.suspended === "not_suspended") {
      await applyConfirmedResume({
        admin,
        action,
        schedule,
        providerState: service.suspended,
        suspenders: service.suspenders,
        runId,
        nowMs,
      });
      return { outcome: "confirmed" };
    }
  }

  // Accepted by Render, still transitioning (suspended != target state)
  if (nextAttempt >= action.max_attempts) {
    await handleActionFailure({
      admin,
      action: { ...action, accepted_at: acceptedAt },
      schedule,
      httpStatus: inspectRes.httpStatus,
      providerState: service.suspended,
      suspenders: service.suspenders,
      errorMessage: `Timed out waiting for Render to confirm "${action.action_type === "suspend" ? "suspended" : "not_suspended"}" state after ${nextAttempt} verification checks.`,
      retryable: false,
      rateLimited: false,
      retryAfterMs: null,
      nextAttemptCount: nextAttempt,
      runId,
      nowMs,
    });
    return { outcome: "failed" };
  }

  await admin
    .from("service_sleep_provider_actions")
    .update({
      status: "awaiting_confirmation",
      attempt_count: nextAttempt,
      next_attempt_at: new Date(
        nowMs + SLEEP_DEFAULTS.PROVIDER_CONFIRM_POLL_SECONDS * 1000
      ).toISOString(),
      lease_owner: null,
      lease_expires_at: null,
      accepted_at: acceptedAt,
      last_http_status: lastHttpStatus ?? inspectRes.httpStatus,
      last_provider_state: service.suspended,
      last_suspenders: service.suspenders,
      last_error: null,
    })
    .eq("id", action.id);

  if (schedule) {
    await admin
      .from("service_sleep_schedules")
      .update({
        last_provider_state: service.suspended,
        last_provider_sync_at: nowIso,
      })
      .eq("id", schedule.id);
  }

  return { outcome: "awaiting_confirmation" };
}

export interface ProcessProviderActionsResult {
  claimedCount: number;
  confirmedCount: number;
  awaitingConfirmationCount: number;
  failedCount: number;
}

/**
 * Claims and processes due Render provider actions using lease-safe RPC
 * (`FOR UPDATE SKIP LOCKED`) and deduplicates by Render service ID per run.
 */
export async function processDueProviderActions(params: {
  admin: SupabaseClient;
  runId: string;
  nowMs?: number;
  budgetDeadlineMs?: number;
  renderClient?: RenderApiClient;
  apiKey?: string;
}): Promise<ProcessProviderActionsResult> {
  const { admin, runId } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const empty: ProcessProviderActionsResult = {
    claimedCount: 0,
    confirmedCount: 0,
    awaitingConfirmationCount: 0,
    failedCount: 0,
  };

  const { data: claimedRows, error: claimErr } = await admin.rpc(
    "claim_due_sleep_provider_actions",
    {
      p_lease_owner: runId,
      p_lease_ttl_seconds: SLEEP_DEFAULTS.PROVIDER_ACTION_LEASE_TTL_SECONDS,
      p_limit: 10,
      p_now: nowIso,
    }
  );

  if (claimErr) {
    if (!isMissingProviderQueueSchemaError(claimErr)) {
      logStructured("warn", "provider_action_claim_failed", {
        runId,
        error: claimErr.message,
      });
    }
    return empty;
  }

  const actions = (claimedRows ?? []) as ServiceSleepProviderActionRecord[];
  if (actions.length === 0) {
    return empty;
  }

  const scheduleIds = Array.from(
    new Set(
      actions
        .map((a) => a.schedule_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  const scheduleMap = new Map<string, ServiceSleepScheduleRecord>();
  if (scheduleIds.length > 0) {
    const { data: schedRows } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .in("id", scheduleIds);
    for (const s of (schedRows ?? []) as ServiceSleepScheduleRecord[]) {
      scheduleMap.set(s.id, s);
    }
  }

  const processedServicesThisTick = new Set<string>();
  let confirmedCount = 0;
  let awaitingConfirmationCount = 0;
  let failedCount = 0;

  for (const action of actions) {
    if (params.budgetDeadlineMs && Date.now() >= params.budgetDeadlineMs) {
      // Release unexecuted claimed lease cleanly for next cron tick
      await admin
        .from("service_sleep_provider_actions")
        .update({
          status: action.accepted_at ? "awaiting_confirmation" : "pending",
          lease_owner: null,
          lease_expires_at: null,
        })
        .eq("id", action.id);
      continue;
    }

    if (processedServicesThisTick.has(action.provider_service_id)) {
      await admin
        .from("service_sleep_provider_actions")
        .update({
          status: action.accepted_at ? "awaiting_confirmation" : "pending",
          lease_owner: null,
          lease_expires_at: null,
          next_attempt_at: new Date(nowMs + 10_000).toISOString(),
        })
        .eq("id", action.id);
      continue;
    }
    processedServicesThisTick.add(action.provider_service_id);

    const schedule = action.schedule_id
      ? (scheduleMap.get(action.schedule_id) ?? null)
      : null;

    const result = await processSingleProviderAction({
      admin,
      action,
      schedule,
      runId,
      nowMs,
      apiKey: params.apiKey,
      renderClient: params.renderClient,
    });

    if (result.outcome === "confirmed") confirmedCount += 1;
    else if (result.outcome === "awaiting_confirmation") {
      awaitingConfirmationCount += 1;
    } else if (result.outcome === "failed") {
      failedCount += 1;
    }
  }

  return {
    claimedCount: actions.length,
    confirmedCount,
    awaitingConfirmationCount,
    failedCount,
  };
}

/**
 * Atomically claims a specific provider action via `claim_sleep_provider_action`
 * (advisory-locked per `provider_service_id`), guaranteeing owner-triggered
 * resumes/retries never execute concurrently alongside cron workers or another
 * suspend/resume on the same Render service.
 */
export async function claimSleepProviderActionById(params: {
  admin: SupabaseClient;
  actionId: string;
  leaseOwner: string;
  nowMs?: number;
  leaseTtlSeconds?: number;
}): Promise<
  | { claimed: true; action: ServiceSleepProviderActionRecord }
  | { claimed: false; busy: boolean; error?: string }
> {
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const { data, error } = await params.admin.rpc("claim_sleep_provider_action", {
    p_action_id: params.actionId,
    p_lease_owner: params.leaseOwner,
    p_lease_ttl_seconds:
      params.leaseTtlSeconds ?? SLEEP_DEFAULTS.PROVIDER_ACTION_LEASE_TTL_SECONDS,
    p_now: nowIso,
  });

  if (error) {
    if (isMissingProviderQueueSchemaError(error)) {
      return {
        claimed: false,
        busy: false,
        error:
          "Database migration 0007 (202612120007_render_api_sleep_management.sql) must be applied before executing Render provider actions.",
      };
    }
    return {
      claimed: false,
      busy: false,
      error: sanitizeErrorMessage(error.message),
    };
  }

  const rows = (data ?? []) as ServiceSleepProviderActionRecord[];
  if (rows.length === 0) {
    return { claimed: false, busy: true };
  }
  return { claimed: true, action: rows[0] };
}

export async function claimAndExecuteProviderActionById(params: {
  admin: SupabaseClient;
  actionId: string;
  schedule: ServiceSleepScheduleRecord | null;
  runId: string;
  nowMs?: number;
  apiKey?: string;
  renderClient?: RenderApiClient;
}): Promise<{
  outcome:
    | "confirmed"
    | "awaiting_confirmation"
    | "retry_scheduled"
    | "failed"
    | "canceled"
    | "busy_queued"
    | "claim_error";
  error?: string;
}> {
  const claim = await claimSleepProviderActionById({
    admin: params.admin,
    actionId: params.actionId,
    leaseOwner: params.runId,
    nowMs: params.nowMs,
  });

  if (!claim.claimed) {
    return claim.busy
      ? { outcome: "busy_queued" }
      : { outcome: "claim_error", error: claim.error };
  }

  return processSingleProviderAction({
    admin: params.admin,
    action: claim.action,
    schedule: params.schedule,
    runId: params.runId,
    nowMs: params.nowMs,
    apiKey: params.apiKey,
    renderClient: params.renderClient,
  });
}

/**
 * Resolves the Render service ID (`srv-...`) for a Render API schedule cleanly.
 */
export async function resolveRenderIntegrationForSchedule(
  admin: SupabaseClient,
  integrationId: string | null | undefined
): Promise<Pick<
  DeploymentIntegrationRecord,
  "id" | "project_id" | "provider" | "provider_project_id" | "display_label" | "is_active"
> | null> {
  if (!integrationId) return null;
  const { data } = await admin
    .from("deployment_integrations")
    .select("id, project_id, provider, provider_project_id, display_label, is_active")
    .eq("id", integrationId)
    .maybeSingle();

  const row = data as Pick<
    DeploymentIntegrationRecord,
    "id" | "project_id" | "provider" | "provider_project_id" | "display_label" | "is_active"
  > | null;
  if (!row || row.provider !== "render") return null;
  return row;
}
