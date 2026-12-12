import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SLEEP_DEFAULTS,
  type RenderSuspendState,
  type SleepLifecycleEventType,
  type SleepProviderActionTrigger,
  type SleepProviderActionType,
} from "@/lib/constants/monitoring";
import { getRenderApiKey } from "@/server/env";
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
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    /Could not find the (table|function) .* in the schema cache|relation .* does not exist|function .* does not exist|column .* does not exist/i.test(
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

  if (params.actionType === "resume" && params.scheduleId) {
    // Prevent stale queued suspends from ever racing behind a resume
    await params.admin
      .from("service_sleep_provider_actions")
      .update({
        status: "canceled",
        lease_owner: null,
        lease_expires_at: null,
        last_error: `Canceled because ${params.triggerSource} requested service resume.`,
      })
      .eq("schedule_id", params.scheduleId)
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
    },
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
