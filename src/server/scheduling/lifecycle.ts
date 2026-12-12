import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SLEEP_DEFAULTS,
  type SleepLifecycleState,
  type SleepProviderActionTrigger,
} from "@/lib/constants/monitoring";
import {
  enqueueSleepProviderAction,
  isMissingProviderQueueSchemaError,
  processDueProviderActions,
  resolveRenderIntegrationForSchedule,
} from "@/server/scheduling/provider-actions";
import type { RenderApiClient } from "@/server/scheduling/render-api";
import { logStructured, sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  MonitorRecord,
  ServiceSleepOccurrenceRecord,
  ServiceSleepProviderActionRecord,
  ServiceSleepScheduleMonitorRecord,
  ServiceSleepScheduleRecord,
  SleepCoordinatorSettingsRecord,
} from "@/types/database";
import {
  getCurrentOrNextWindowForSchedule,
  type ComputedOccurrenceWindow,
} from "./recurrence";

export interface PureLifecycleScheduleInput extends ServiceSleepScheduleRecord {
  monitor_ids: string[];
}

export interface PureLifecycleAction {
  type:
    | "finish_warmup"
    | "end_sleep_to_warmup"
    | "end_sleep_to_active"
    | "start_provider_resume"
    | "abort_suspending"
    | "enter_sleep"
    | "start_provider_suspend"
    | "skip_conflict"
    | "refresh_next_sleep";
  scheduleId: string;
  scheduleName: string;
  occurrenceId?: string | null;
  triggerSource?: SleepProviderActionTrigger;
  window?: ComputedOccurrenceWindow;
  warmupUntilIso?: string;
  nextSleepAtIso?: string | null;
  reason?: string;
}

export interface PureLifecyclePlan {
  actions: PureLifecycleAction[];
  sleepingScheduleIds: Set<string>;
  suspendingScheduleIds: Set<string>;
  resumingScheduleIds: Set<string>;
  sleepingMonitorIds: Set<string>;
  suspendingMonitorIds: Set<string>;
  resumingMonitorIds: Set<string>;
  warmingMonitorIds: Set<string>;
  monitorsToWakeIds: Set<string>;
  nextResumeAtBySchedule: Map<string, string>;
}

const NON_REENTRANT_OCCURRENCE_STATUSES = new Set([
  "canceled",
  "skipped_conflict",
  "emergency_resumed",
  "completed",
]);

function isRenderApiSchedule(schedule: ServiceSleepScheduleRecord): boolean {
  return (
    schedule.sleep_mode === "render_api" &&
    Boolean(schedule.deployment_integration_id)
  );
}

/**
 * Pure, deterministic planner deciding all sleep, Render suspend/resume,
 * and warm-up lifecycle transitions for a given tick (`nowMs`) respecting
 * `maxConcurrentSleeping`, missed cron windows, paused/disabled clean exits,
 * and warm-up grace deadlines.
 */
export function planLifecycleStep(params: {
  schedules: PureLifecycleScheduleInput[];
  occurrences: Pick<
    ServiceSleepOccurrenceRecord,
    "id" | "schedule_id" | "idempotency_key" | "status"
  >[];
  maxConcurrentSleeping: number;
  nowMs: number;
}): PureLifecyclePlan {
  const { schedules, occurrences, nowMs } = params;
  const maxConcurrent = Math.max(1, params.maxConcurrentSleeping);

  const nonReentrantKeysBySchedule = new Map<string, Set<string>>();
  for (const occ of occurrences) {
    if (NON_REENTRANT_OCCURRENCE_STATUSES.has(occ.status)) {
      let set = nonReentrantKeysBySchedule.get(occ.schedule_id);
      if (!set) {
        set = new Set();
        nonReentrantKeysBySchedule.set(occ.schedule_id, set);
      }
      set.add(occ.idempotency_key);
    }
  }

  const actions: PureLifecycleAction[] = [];
  const nextStates = new Map<string, SleepLifecycleState>();
  const nextResumeAtBySchedule = new Map<string, string>();
  const monitorsToWakeIds = new Set<string>();

  for (const s of schedules) {
    nextStates.set(s.id, s.lifecycle_state);
    if (s.next_resume_at) {
      nextResumeAtBySchedule.set(s.id, s.next_resume_at);
    }
  }

  // Phase 1: Complete any expired or canceled warm-up states first
  for (const schedule of schedules) {
    if (schedule.lifecycle_state !== "warming_up") continue;
    const warmupUntilMs = schedule.warmup_until
      ? Date.parse(schedule.warmup_until)
      : 0;
    if (
      !schedule.warmup_until ||
      Number.isNaN(warmupUntilMs) ||
      nowMs >= warmupUntilMs ||
      !schedule.is_enabled ||
      schedule.is_paused
    ) {
      const { nextWindow } = getCurrentOrNextWindowForSchedule(
        schedule,
        nowMs,
        nonReentrantKeysBySchedule.get(schedule.id)
      );
      actions.push({
        type: "finish_warmup",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        occurrenceId: schedule.current_occurrence_id,
        nextSleepAtIso: nextWindow?.startsAtIso ?? null,
      });
      nextStates.set(schedule.id, "active");
    }
  }

  // Phase 2A: Handle `suspending` schedules whose window expired or schedule
  // was disabled/paused before Render confirmed suspension
  for (const schedule of schedules) {
    if (nextStates.get(schedule.id) !== "suspending") continue;

    const resumeAtMs = schedule.next_resume_at
      ? Date.parse(schedule.next_resume_at)
      : 0;
    const shouldAbortSuspend =
      !schedule.is_enabled ||
      schedule.is_paused ||
      !schedule.next_resume_at ||
      Number.isNaN(resumeAtMs) ||
      nowMs >= resumeAtMs;

    if (shouldAbortSuspend) {
      const triggerSource: SleepProviderActionTrigger = !schedule.is_enabled
        ? "schedule_disabled"
        : schedule.is_paused
          ? "schedule_paused"
          : "cron_end";
      actions.push({
        type: "abort_suspending",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        occurrenceId: schedule.current_occurrence_id,
        triggerSource,
      });
      nextStates.set(schedule.id, "resuming");
      nextResumeAtBySchedule.delete(schedule.id);
    }
  }

  // Phase 2B: Transition sleeping schedules whose scheduled resume time arrived
  // (or which were disabled/paused). Render API schedules transition through
  // `resuming` and wait for Render confirmation before entering `warming_up`.
  for (const schedule of schedules) {
    if (nextStates.get(schedule.id) !== "sleeping") continue;

    const resumeAtMs = schedule.next_resume_at
      ? Date.parse(schedule.next_resume_at)
      : 0;
    const shouldExitSleep =
      !schedule.is_enabled ||
      schedule.is_paused ||
      !schedule.next_resume_at ||
      Number.isNaN(resumeAtMs) ||
      nowMs >= resumeAtMs;

    if (!shouldExitSleep) {
      continue;
    }

    const { nextWindow } = getCurrentOrNextWindowForSchedule(
      schedule,
      nowMs,
      nonReentrantKeysBySchedule.get(schedule.id)
    );

    if (isRenderApiSchedule(schedule)) {
      const triggerSource: SleepProviderActionTrigger = !schedule.is_enabled
        ? "schedule_disabled"
        : schedule.is_paused
          ? "schedule_paused"
          : "cron_end";
      actions.push({
        type: "start_provider_resume",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        occurrenceId: schedule.current_occurrence_id,
        triggerSource,
        nextSleepAtIso: nextWindow?.startsAtIso ?? null,
      });
      nextStates.set(schedule.id, "resuming");
      nextResumeAtBySchedule.delete(schedule.id);
      continue;
    }

    const graceMs = Math.max(30, schedule.warmup_grace_seconds) * 1000;
    const effectiveEndMs =
      !schedule.is_enabled ||
      schedule.is_paused ||
      Number.isNaN(resumeAtMs) ||
      resumeAtMs <= 0
        ? nowMs
        : resumeAtMs;
    const warmupUntilMs = effectiveEndMs + graceMs;
    const warmupUntilIso = new Date(warmupUntilMs).toISOString();

    for (const mid of schedule.monitor_ids) {
      monitorsToWakeIds.add(mid);
    }

    if (!schedule.is_enabled || schedule.is_paused || nowMs >= warmupUntilMs) {
      actions.push({
        type: "end_sleep_to_active",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        occurrenceId: schedule.current_occurrence_id,
        warmupUntilIso,
        nextSleepAtIso: nextWindow?.startsAtIso ?? null,
      });
      nextStates.set(schedule.id, "active");
      nextResumeAtBySchedule.delete(schedule.id);
    } else {
      actions.push({
        type: "end_sleep_to_warmup",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        occurrenceId: schedule.current_occurrence_id,
        warmupUntilIso,
        nextSleepAtIso: nextWindow?.startsAtIso ?? null,
      });
      nextStates.set(schedule.id, "warming_up");
      nextResumeAtBySchedule.delete(schedule.id);
    }
  }

  // Count schedules currently sleeping, suspending, or resuming (resuming still holds a slot until confirmed awake)
  let activeSleepingCount = 0;
  for (const state of nextStates.values()) {
    if (
      state === "sleeping" ||
      state === "suspending" ||
      state === "resuming"
    ) {
      activeSleepingCount += 1;
    }
  }

  // Phase 3: Evaluate enabled, unpaused active schedules to enter due sleep windows
  const candidateEntries: Array<{
    schedule: PureLifecycleScheduleInput;
    currentWindow: ComputedOccurrenceWindow | null;
    nextWindow: ComputedOccurrenceWindow | null;
  }> = [];

  for (const schedule of schedules) {
    if (nextStates.get(schedule.id) !== "active") continue;
    const nonReentrant = nonReentrantKeysBySchedule.get(schedule.id);
    const { currentWindow, nextWindow } = getCurrentOrNextWindowForSchedule(
      schedule,
      nowMs,
      nonReentrant
    );
    candidateEntries.push({ schedule, currentWindow, nextWindow });
  }

  candidateEntries.sort((a, b) => {
    const as = a.currentWindow?.startsAtMs ?? Number.MAX_SAFE_INTEGER;
    const bs = b.currentWindow?.startsAtMs ?? Number.MAX_SAFE_INTEGER;
    if (as !== bs) return as - bs;
    return a.schedule.id.localeCompare(b.schedule.id);
  });

  for (const entry of candidateEntries) {
    const { schedule, currentWindow, nextWindow } = entry;

    if (currentWindow && schedule.is_enabled && !schedule.is_paused) {
      if (activeSleepingCount < maxConcurrent) {
        if (isRenderApiSchedule(schedule)) {
          actions.push({
            type: "start_provider_suspend",
            scheduleId: schedule.id,
            scheduleName: schedule.name,
            window: currentWindow,
            nextSleepAtIso: nextWindow?.startsAtIso ?? null,
          });
          nextStates.set(schedule.id, "suspending");
        } else {
          actions.push({
            type: "enter_sleep",
            scheduleId: schedule.id,
            scheduleName: schedule.name,
            window: currentWindow,
            nextSleepAtIso: nextWindow?.startsAtIso ?? null,
          });
          nextStates.set(schedule.id, "sleeping");
        }
        nextResumeAtBySchedule.set(schedule.id, currentWindow.endsAtIso);
        activeSleepingCount += 1;
      } else {
        actions.push({
          type: "skip_conflict",
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          window: currentWindow,
          nextSleepAtIso: nextWindow?.startsAtIso ?? null,
          reason: `Global concurrency limit (${maxConcurrent} sleeping service${maxConcurrent === 1 ? "" : "s"}) already reached.`,
        });
      }
      continue;
    }

    const desiredNextIso = nextWindow?.startsAtIso ?? null;
    const currentNextMs = schedule.next_sleep_at
      ? Date.parse(schedule.next_sleep_at)
      : null;
    const desiredNextMs = desiredNextIso ? Date.parse(desiredNextIso) : null;
    const needsRefresh =
      (schedule.next_sleep_at ?? null) !== desiredNextIso ||
      (currentNextMs !== null &&
        currentNextMs <= nowMs &&
        desiredNextMs !== currentNextMs);

    if (needsRefresh && !actions.some((a) => a.scheduleId === schedule.id)) {
      actions.push({
        type: "refresh_next_sleep",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        nextSleepAtIso: desiredNextIso,
      });
    }
  }

  const sleepingScheduleIds = new Set<string>();
  const suspendingScheduleIds = new Set<string>();
  const resumingScheduleIds = new Set<string>();
  const sleepingMonitorIds = new Set<string>();
  const suspendingMonitorIds = new Set<string>();
  const resumingMonitorIds = new Set<string>();
  const warmingMonitorIds = new Set<string>();

  for (const schedule of schedules) {
    const finalState = nextStates.get(schedule.id) ?? schedule.lifecycle_state;
    if (finalState === "sleeping") {
      sleepingScheduleIds.add(schedule.id);
      for (const mid of schedule.monitor_ids) {
        sleepingMonitorIds.add(mid);
      }
    } else if (finalState === "suspending") {
      suspendingScheduleIds.add(schedule.id);
      for (const mid of schedule.monitor_ids) {
        suspendingMonitorIds.add(mid);
      }
    } else if (finalState === "resuming") {
      resumingScheduleIds.add(schedule.id);
      for (const mid of schedule.monitor_ids) {
        resumingMonitorIds.add(mid);
      }
    } else if (finalState === "warming_up") {
      for (const mid of schedule.monitor_ids) {
        if (
          !sleepingMonitorIds.has(mid) &&
          !suspendingMonitorIds.has(mid) &&
          !resumingMonitorIds.has(mid)
        ) {
          warmingMonitorIds.add(mid);
        }
      }
    }
  }

  return {
    actions,
    sleepingScheduleIds,
    suspendingScheduleIds,
    resumingScheduleIds,
    sleepingMonitorIds,
    suspendingMonitorIds,
    resumingMonitorIds,
    warmingMonitorIds,
    monitorsToWakeIds,
    nextResumeAtBySchedule,
  };
}

export interface ProcessSleepLifecycleResult {
  sleepingMonitorIds: Set<string>;
  suspendingMonitorIds: Set<string>;
  resumingMonitorIds: Set<string>;
  warmingMonitorIds: Set<string>;
  pausedCheckMonitorIds: Set<string>;
  transitionsApplied: number;
  conflictsSkipped: number;
  suppressedMonitorsCount: number;
  providerActionsProcessed: number;
}

function isMissingSleepSchemaError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /Could not find the table .* in the schema cache|relation .* does not exist/i.test(
      error.message ?? ""
    )
  );
}

/**
 * Reconciles any `suspending` or `resuming` schedules that do NOT have an active
 * (`pending`, `processing`, `awaiting_confirmation`) provider action so interrupted
 * runs or missed crons never leave a Render service stuck or unintentionally suspended.
 */
async function reconcileOrphanedProviderTransitions(params: {
  admin: SupabaseClient;
  schedules: ServiceSleepScheduleRecord[];
  runId: string;
  nowMs: number;
}): Promise<number> {
  const { admin, schedules, runId, nowMs } = params;
  const nowIso = new Date(nowMs).toISOString();

  const transitioning = schedules.filter(
    (s) =>
      isRenderApiSchedule(s) &&
      (s.lifecycle_state === "suspending" || s.lifecycle_state === "resuming")
  );
  if (transitioning.length === 0) return 0;

  try {
    const actionsTable = admin.from("service_sleep_provider_actions");
    if (!actionsTable || typeof actionsTable.select !== "function") {
      return 0;
    }

    const { data: recentActionsData, error: openErr } = await actionsTable
      .select("schedule_id, action_type, status, created_at")
      .in(
        "schedule_id",
        transitioning.map((s) => s.id)
      )
      .order("created_at", { ascending: false });

    if (openErr) {
      if (!isMissingProviderQueueSchemaError(openErr)) {
        logStructured("warn", "reconcile_orphaned_actions_query_failed", {
          runId,
          error: openErr.message,
        });
      }
      return 0;
    }

    const recentActions = (recentActionsData ?? []) as Array<
      Pick<
        ServiceSleepProviderActionRecord,
        "schedule_id" | "action_type" | "status" | "created_at"
      >
    >;

    const schedulesWithOpenAction = new Set<string>();
    const schedulesWithLatestFailedResume = new Set<string>();
    const seenLatestBySchedule = new Set<string>();

    for (const act of recentActions) {
      if (!act.schedule_id) continue;
      if (
        act.status === "pending" ||
        act.status === "processing" ||
        act.status === "awaiting_confirmation"
      ) {
        schedulesWithOpenAction.add(act.schedule_id);
      }
      if (!seenLatestBySchedule.has(act.schedule_id) && act.status !== "canceled") {
        seenLatestBySchedule.add(act.schedule_id);
        if (act.action_type === "resume" && act.status === "failed") {
          schedulesWithLatestFailedResume.add(act.schedule_id);
        }
      }
    }

    let enqueued = 0;
    for (const s of transitioning) {
      if (schedulesWithOpenAction.has(s.id)) continue;

      // Never enqueue a fresh automatic suspend if retrying after an explicit failure
      if (s.lifecycle_state === "suspending" && s.last_provider_error) continue;
      if (s.lifecycle_state === "resuming") {
        // Cooldown-gated failed resumes are re-queued by reconcileFailedResumeActions
        if (schedulesWithLatestFailedResume.has(s.id)) continue;

        const integration = await resolveRenderIntegrationForSchedule(
          admin,
          s.deployment_integration_id
        );
        if (!integration) continue;

        const queued = await enqueueSleepProviderAction({
          admin,
          scheduleId: s.id,
          occurrenceId: s.current_occurrence_id,
          deploymentIntegrationId: integration.id,
          projectId: s.project_id,
          providerServiceId: integration.provider_project_id,
          actionType: "resume",
          triggerSource: "reconciliation",
          idempotencyKey: `render:reconcile_resume:${s.id}:${s.current_occurrence_id ?? Math.floor(nowMs / 60_000)}`,
          nowMs,
        });
        if (queued) {
          enqueued += 1;
          await admin.from("service_sleep_lifecycle_events").insert({
            schedule_id: s.id,
            occurrence_id: s.current_occurrence_id,
            project_id: s.project_id,
            event_type: "provider_state_reconciled",
            summary: `Reconciled interrupted resuming state for "${s.name}" by queueing Render resume verification.`,
            details: { actor_type: "scheduler", run_id: runId },
          });
        }
      } else if (s.lifecycle_state === "suspending") {
        // Stale suspending without an active queue action -> recover safely via resume/reset
        const integration = await resolveRenderIntegrationForSchedule(
          admin,
          s.deployment_integration_id
        );
        if (integration) {
          await enqueueSleepProviderAction({
            admin,
            scheduleId: s.id,
            occurrenceId: s.current_occurrence_id,
            deploymentIntegrationId: integration.id,
            projectId: s.project_id,
            providerServiceId: integration.provider_project_id,
            actionType: "resume",
            triggerSource: "reconciliation",
            idempotencyKey: `render:reconcile_abort_suspend:${s.id}:${Math.floor(nowMs / 60_000)}`,
            nowMs,
          });
          await admin
            .from("service_sleep_schedules")
            .update({
              lifecycle_state: "resuming",
              last_provider_sync_at: nowIso,
            })
            .eq("id", s.id);
          enqueued += 1;
        }
      }
    }

    return enqueued;
  } catch (err) {
    logStructured("warn", "reconcile_orphaned_transitions_error", {
      runId,
      error: sanitizeErrorMessage(err),
    });
    return 0;
  }
}

/**
 * Periodically re-attempts reconciliation for services whose latest resume
 * action failed permanently (retry ceiling exhausted) — including schedules
 * that were deleted (`schedule_id IS NULL`) — so a service is never silently
 * left suspended forever. Rate-limited by PROVIDER_FAILED_RESUME_RECONCILE_MINUTES.
 */
async function reconcileFailedResumeActions(params: {
  admin: SupabaseClient;
  scheduleById: Map<string, ServiceSleepScheduleRecord>;
  runId: string;
  nowMs: number;
}): Promise<number> {
  const { admin, scheduleById, runId, nowMs } = params;
  const cooldownMinutes = SLEEP_DEFAULTS.PROVIDER_FAILED_RESUME_RECONCILE_MINUTES;
  const cooldownMs = cooldownMinutes * 60_000;
  const bucket = Math.floor(nowMs / cooldownMs);

  try {
    const actionsTable = admin.from("service_sleep_provider_actions");
    if (!actionsTable || typeof actionsTable.select !== "function") {
      return 0;
    }

    const { data, error } = await actionsTable
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);

    if (error) {
      if (!isMissingProviderQueueSchemaError(error)) {
        logStructured("warn", "reconcile_failed_resumes_query_failed", {
          runId,
          error: error.message,
        });
      }
      return 0;
    }

    const rows = (data ?? []) as ServiceSleepProviderActionRecord[];
    if (rows.length === 0) return 0;

    const latestNonCanceledByService = new Map<
      string,
      ServiceSleepProviderActionRecord
    >();
    for (const row of rows) {
      if (row.status === "canceled") continue;
      if (!latestNonCanceledByService.has(row.provider_service_id)) {
        latestNonCanceledByService.set(row.provider_service_id, row);
      }
    }

    let queuedCount = 0;
    for (const latest of latestNonCanceledByService.values()) {
      if (latest.action_type !== "resume" || latest.status !== "failed") {
        continue;
      }

      const schedule = latest.schedule_id
        ? (scheduleById.get(latest.schedule_id) ?? null)
        : null;
      if (
        schedule &&
        (schedule.lifecycle_state === "active" ||
          schedule.lifecycle_state === "warming_up")
      ) {
        continue;
      }

      const lastAttemptMs = Date.parse(latest.updated_at || latest.created_at);
      if (!Number.isNaN(lastAttemptMs) && nowMs - lastAttemptMs < cooldownMs) {
        continue;
      }

      const queued = await enqueueSleepProviderAction({
        admin,
        scheduleId: latest.schedule_id,
        occurrenceId: latest.occurrence_id,
        deploymentIntegrationId: latest.deployment_integration_id,
        projectId: latest.project_id,
        providerServiceId: latest.provider_service_id,
        actionType: "resume",
        triggerSource: "reconciliation",
        idempotencyKey: `render:failed_resume_reconcile:${latest.provider_service_id}:${bucket}`,
        nowMs,
      });

      if (queued) {
        queuedCount += 1;
        await admin.from("service_sleep_lifecycle_events").insert({
          schedule_id: latest.schedule_id,
          occurrence_id: latest.occurrence_id,
          project_id: latest.project_id,
          event_type: "provider_state_reconciled",
          summary: `Scheduled periodic Render resume reconciliation for ${schedule ? `"${schedule.name}"` : "removed schedule"} after earlier resume failure.`,
          details: {
            actor_type: "scheduler",
            run_id: runId,
            previous_action_id: latest.id,
          },
        });
      }
    }

    return queuedCount;
  } catch (err) {
    logStructured("warn", "reconcile_failed_resumes_error", {
      runId,
      error: sanitizeErrorMessage(err),
    });
    return 0;
  }
}

/**
 * Durable cron-driven execution of Scheduled Service Sleep Management.
 * Supports both Passive mode (check suppression only) and Render API mode
 * (explicit suspend/resume queue with state verification and safety recovery).
 */
export async function processServiceSleepLifecycle(params: {
  admin: SupabaseClient;
  runId: string;
  nowMs?: number;
  renderClient?: RenderApiClient;
  renderApiKey?: string;
  budgetDeadlineMs?: number;
}): Promise<ProcessSleepLifecycleResult> {
  const { admin, runId } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const emptyResult: ProcessSleepLifecycleResult = {
    sleepingMonitorIds: new Set(),
    suspendingMonitorIds: new Set(),
    resumingMonitorIds: new Set(),
    warmingMonitorIds: new Set(),
    pausedCheckMonitorIds: new Set(),
    transitionsApplied: 0,
    conflictsSkipped: 0,
    suppressedMonitorsCount: 0,
    providerActionsProcessed: 0,
  };

  try {
    const lookbackIso = new Date(nowMs - 45 * 24 * 60 * 60 * 1000).toISOString();
    const [settingsRes, schedulesRes, linksRes, occurrencesRes] = await Promise.all([
      admin
        .from("sleep_coordinator_settings")
        .select("*")
        .eq("id", "owner")
        .maybeSingle(),
      admin
        .from("service_sleep_schedules")
        .select("*")
        .order("created_at", { ascending: true }),
      admin
        .from("service_sleep_schedule_monitors")
        .select("schedule_id, monitor_id"),
      admin
        .from("service_sleep_occurrences")
        .select(
          "id, schedule_id, idempotency_key, status, actual_started_at, checks_suppressed_count"
        )
        .or(
          `scheduled_start_at.gte.${lookbackIso},status.in.(suspending,sleeping,resuming,warming_up)`
        ),
    ]);

    if (
      isMissingSleepSchemaError(settingsRes.error) ||
      isMissingSleepSchemaError(schedulesRes.error) ||
      isMissingSleepSchemaError(linksRes.error) ||
      isMissingSleepSchemaError(occurrencesRes.error)
    ) {
      return emptyResult;
    }

    if (
      settingsRes.error ||
      schedulesRes.error ||
      linksRes.error ||
      occurrencesRes.error
    ) {
      const errMsg =
        settingsRes.error?.message ??
        schedulesRes.error?.message ??
        linksRes.error?.message ??
        occurrencesRes.error?.message ??
        "Unknown scheduling query failure";
      throw new Error(errMsg);
    }

    const coordinatorSettings =
      settingsRes.data as SleepCoordinatorSettingsRecord | null;
    const maxConcurrentSleeping =
      coordinatorSettings?.max_concurrent_sleeping ??
      SLEEP_DEFAULTS.MAX_CONCURRENT_SLEEPING;

    const schedules = (schedulesRes.data ?? []) as ServiceSleepScheduleRecord[];
    const scheduleById = new Map(schedules.map((s) => [s.id, s]));

    const links = (linksRes.data ?? []) as ServiceSleepScheduleMonitorRecord[];
    const monitorIdsBySchedule = new Map<string, string[]>();
    for (const link of links) {
      const list = monitorIdsBySchedule.get(link.schedule_id) ?? [];
      list.push(link.monitor_id);
      monitorIdsBySchedule.set(link.schedule_id, list);
    }

    const pureInputs: PureLifecycleScheduleInput[] = schedules.map((s) => ({
      ...s,
      monitor_ids: monitorIdsBySchedule.get(s.id) ?? [],
    }));

    const occurrences = (occurrencesRes.data ?? []) as Array<
      Pick<
        ServiceSleepOccurrenceRecord,
        | "id"
        | "schedule_id"
        | "idempotency_key"
        | "status"
        | "actual_started_at"
        | "checks_suppressed_count"
      >
    >;

    const plan = planLifecycleStep({
      schedules: pureInputs,
      occurrences,
      maxConcurrentSleeping,
      nowMs,
    });

    let transitionsApplied = 0;
    let conflictsSkipped = 0;
    const activeOccurrenceBySchedule = new Map<
      string,
      { id: string; actualStartMs: number; checksSuppressedCount: number }
    >();

    for (const occ of occurrences) {
      if (occ.status === "sleeping") {
        activeOccurrenceBySchedule.set(occ.schedule_id, {
          id: occ.id,
          actualStartMs: occ.actual_started_at
            ? Date.parse(occ.actual_started_at)
            : nowMs,
          checksSuppressedCount: occ.checks_suppressed_count ?? 0,
        });
      }
    }

    for (const action of plan.actions) {
      const scheduleMeta = scheduleById.get(action.scheduleId);
      if (!scheduleMeta) continue;
      const scheduleMonitors = monitorIdsBySchedule.get(action.scheduleId) ?? [];

      if (action.type === "finish_warmup") {
        if (action.occurrenceId) {
          await admin
            .from("service_sleep_occurrences")
            .update({ status: "completed" })
            .eq("id", action.occurrenceId)
            .eq("status", "warming_up");
        }
        await admin
          .from("service_sleep_schedules")
          .update({
            lifecycle_state: "active",
            current_occurrence_id: null,
            next_resume_at: null,
            warmup_until: null,
            next_sleep_at: action.nextSleepAtIso ?? null,
          })
          .eq("id", action.scheduleId);

        await admin.from("service_sleep_lifecycle_events").insert({
          schedule_id: action.scheduleId,
          occurrence_id: action.occurrenceId ?? null,
          project_id: scheduleMeta.project_id,
          event_type: "warmup_completed",
          summary: `${action.scheduleName} warm-up grace window completed; normal outage detection resumed.`,
          details: { actor_type: "scheduler", run_id: runId },
        });
        transitionsApplied += 1;
      } else if (
        action.type === "end_sleep_to_warmup" ||
        action.type === "end_sleep_to_active"
      ) {
        const nextState =
          action.type === "end_sleep_to_warmup" ? "warming_up" : "active";
        const occStatus =
          action.type === "end_sleep_to_warmup" ? "warming_up" : "completed";

        if (action.occurrenceId) {
          await admin
            .from("service_sleep_occurrences")
            .update({
              status: occStatus,
              actual_ended_at: nowIso,
              warmup_ends_at: action.warmupUntilIso ?? nowIso,
            })
            .eq("id", action.occurrenceId);
        }

        await admin
          .from("service_sleep_schedules")
          .update({
            lifecycle_state: nextState,
            current_occurrence_id:
              nextState === "warming_up" ? (action.occurrenceId ?? null) : null,
            next_resume_at: null,
            warmup_until:
              nextState === "warming_up"
                ? (action.warmupUntilIso ?? nowIso)
                : null,
            next_sleep_at: action.nextSleepAtIso ?? null,
            last_resumed_at: nowIso,
          })
          .eq("id", action.scheduleId);

        await admin.from("service_sleep_lifecycle_events").insert({
          schedule_id: action.scheduleId,
          occurrence_id: action.occurrenceId ?? null,
          project_id: scheduleMeta.project_id,
          event_type:
            nextState === "warming_up"
              ? "sleep_resumed_warmup"
              : "warmup_completed",
          summary:
            nextState === "warming_up"
              ? `${action.scheduleName} sleep window ended; monitoring resumed under warm-up grace until ${action.warmupUntilIso}.`
              : `${action.scheduleName} sleep window and warm-up grace period completed; monitoring is active.`,
          details: { actor_type: "scheduler", run_id: runId },
        });
        activeOccurrenceBySchedule.delete(action.scheduleId);
        transitionsApplied += 1;
      } else if (
        action.type === "start_provider_resume" ||
        action.type === "abort_suspending"
      ) {
        const integration = await resolveRenderIntegrationForSchedule(
          admin,
          scheduleMeta.deployment_integration_id
        );

        if (action.occurrenceId) {
          await admin
            .from("service_sleep_occurrences")
            .update({ status: "resuming" })
            .eq("id", action.occurrenceId);
        }

        await admin
          .from("service_sleep_schedules")
          .update({
            lifecycle_state: "resuming",
            next_sleep_at: action.nextSleepAtIso ?? scheduleMeta.next_sleep_at,
          })
          .eq("id", action.scheduleId);

        if (integration) {
          const trigger = action.triggerSource ?? "cron_end";
          await enqueueSleepProviderAction({
            admin,
            scheduleId: action.scheduleId,
            occurrenceId: action.occurrenceId ?? null,
            deploymentIntegrationId: integration.id,
            projectId: scheduleMeta.project_id,
            providerServiceId: integration.provider_project_id,
            actionType: "resume",
            triggerSource: trigger,
            idempotencyKey: `render:resume:${action.occurrenceId ?? action.scheduleId}:${trigger}:${Math.floor(nowMs / 60_000)}`,
            nowMs,
          });
        }

        await admin.from("service_sleep_lifecycle_events").insert({
          schedule_id: action.scheduleId,
          occurrence_id: action.occurrenceId ?? null,
          project_id: scheduleMeta.project_id,
          event_type: "provider_resume_requested",
          summary: `Queued Render resume for "${action.scheduleName}" (${action.type === "abort_suspending" ? "window ended while suspending" : "sleep window ended"}); waiting for provider confirmation.`,
          details: { actor_type: "scheduler", run_id: runId },
        });
        activeOccurrenceBySchedule.delete(action.scheduleId);
        transitionsApplied += 1;
      } else if (action.type === "enter_sleep" && action.window) {
        const { data: occRow, error: occError } = await admin
          .from("service_sleep_occurrences")
          .upsert(
            {
              schedule_id: action.scheduleId,
              deployment_integration_id:
                scheduleMeta.deployment_integration_id ?? null,
              project_id: scheduleMeta.project_id,
              monitor_ids: scheduleMonitors,
              idempotency_key: action.window.idempotencyKey,
              scheduled_start_at: action.window.startsAtIso,
              scheduled_end_at: action.window.endsAtIso,
              actual_started_at: nowIso,
              status: "sleeping",
            },
            { onConflict: "idempotency_key" }
          )
          .select("id")
          .single();

        if (occError) {
          logStructured("warn", "sleep_occurrence_upsert_failed", {
            runId,
            scheduleId: action.scheduleId,
            error: occError.message,
          });
          continue;
        }

        const occId = (occRow as { id: string }).id;
        await admin
          .from("service_sleep_schedules")
          .update({
            lifecycle_state: "sleeping",
            current_occurrence_id: occId,
            next_resume_at: action.window.endsAtIso,
            next_sleep_at: action.nextSleepAtIso ?? null,
            warmup_until: null,
            last_sleep_started_at: nowIso,
          })
          .eq("id", action.scheduleId);

        await admin.from("service_sleep_lifecycle_events").insert({
          schedule_id: action.scheduleId,
          occurrence_id: occId,
          project_id: scheduleMeta.project_id,
          event_type: "sleep_started",
          summary: `${action.scheduleName} entered scheduled sleep; checks paused until ${action.window.endsAtIso}.`,
          details: {
            actor_type: "scheduler",
            run_id: runId,
            scheduled_start_at: action.window.startsAtIso,
            scheduled_end_at: action.window.endsAtIso,
          },
        });

        activeOccurrenceBySchedule.set(action.scheduleId, {
          id: occId,
          actualStartMs: nowMs,
          checksSuppressedCount: 0,
        });
        transitionsApplied += 1;
      } else if (action.type === "start_provider_suspend" && action.window) {
        const integration = await resolveRenderIntegrationForSchedule(
          admin,
          scheduleMeta.deployment_integration_id
        );
        if (!integration || !integration.is_active) {
          continue;
        }

        const { data: occRow, error: occError } = await admin
          .from("service_sleep_occurrences")
          .upsert(
            {
              schedule_id: action.scheduleId,
              deployment_integration_id: integration.id,
              project_id: scheduleMeta.project_id,
              sleep_mode: "render_api",
              monitor_ids: scheduleMonitors,
              idempotency_key: action.window.idempotencyKey,
              scheduled_start_at: action.window.startsAtIso,
              scheduled_end_at: action.window.endsAtIso,
              status: "suspending",
            },
            { onConflict: "idempotency_key" }
          )
          .select("id")
          .single();

        if (occError) {
          logStructured("warn", "sleep_occurrence_upsert_failed", {
            runId,
            scheduleId: action.scheduleId,
            error: occError.message,
          });
          continue;
        }

        const occId = (occRow as { id: string }).id;
        await admin
          .from("service_sleep_schedules")
          .update({
            lifecycle_state: "suspending",
            current_occurrence_id: occId,
            next_resume_at: action.window.endsAtIso,
            next_sleep_at: action.nextSleepAtIso ?? null,
            warmup_until: null,
            last_provider_error: null,
          })
          .eq("id", action.scheduleId);

        await enqueueSleepProviderAction({
          admin,
          scheduleId: action.scheduleId,
          occurrenceId: occId,
          deploymentIntegrationId: integration.id,
          projectId: scheduleMeta.project_id,
          providerServiceId: integration.provider_project_id,
          actionType: "suspend",
          triggerSource: "cron_start",
          idempotencyKey: `render:suspend:${occId}:${action.window.idempotencyKey}`,
          nowMs,
        });

        await admin.from("service_sleep_lifecycle_events").insert({
          schedule_id: action.scheduleId,
          occurrence_id: occId,
          project_id: scheduleMeta.project_id,
          event_type: "provider_suspend_requested",
          summary: `Queued Render suspend for "${action.scheduleName}"; monitoring checks paused while awaiting Render confirmation.`,
          details: {
            actor_type: "scheduler",
            run_id: runId,
            scheduled_start_at: action.window.startsAtIso,
            scheduled_end_at: action.window.endsAtIso,
          },
        });
        transitionsApplied += 1;
      } else if (action.type === "skip_conflict" && action.window) {
        const { data: occRow, error: skipError } = await admin
          .from("service_sleep_occurrences")
          .upsert(
            {
              schedule_id: action.scheduleId,
              deployment_integration_id:
                scheduleMeta.deployment_integration_id ?? null,
              project_id: scheduleMeta.project_id,
              monitor_ids: scheduleMonitors,
              idempotency_key: action.window.idempotencyKey,
              scheduled_start_at: action.window.startsAtIso,
              scheduled_end_at: action.window.endsAtIso,
              status: "skipped_conflict",
              resolution_reason:
                action.reason ?? "Global concurrency limit reached",
            },
            { onConflict: "idempotency_key" }
          )
          .select("id")
          .single();

        if (!skipError && occRow) {
          await admin.from("service_sleep_lifecycle_events").insert({
            schedule_id: action.scheduleId,
            occurrence_id: (occRow as { id: string }).id,
            project_id: scheduleMeta.project_id,
            event_type: "sleep_skipped_conflict",
            summary: `Skipped sleep window for ${action.scheduleName}: ${action.reason}`,
            details: {
              actor_type: "scheduler",
              run_id: runId,
              scheduled_start_at: action.window.startsAtIso,
              scheduled_end_at: action.window.endsAtIso,
            },
          });
        }

        await admin
          .from("service_sleep_schedules")
          .update({
            next_sleep_at: action.nextSleepAtIso ?? null,
          })
          .eq("id", action.scheduleId);
        conflictsSkipped += 1;
      } else if (action.type === "refresh_next_sleep") {
        await admin
          .from("service_sleep_schedules")
          .update({
            next_sleep_at: action.nextSleepAtIso ?? null,
          })
          .eq("id", action.scheduleId);
      }
    }

    // Reconcile interrupted transitions & cooldown-gated failed resumes, then process due actions
    await reconcileOrphanedProviderTransitions({
      admin,
      schedules,
      runId,
      nowMs,
    });

    await reconcileFailedResumeActions({
      admin,
      scheduleById,
      runId,
      nowMs,
    });

    const providerResult = await processDueProviderActions({
      admin,
      runId,
      nowMs,
      budgetDeadlineMs: params.budgetDeadlineMs,
      renderClient: params.renderClient,
      apiKey: params.renderApiKey,
    });

    // Wake monitors exiting passive sleep immediately
    if (plan.monitorsToWakeIds.size > 0) {
      await admin
        .from("monitors")
        .update({ next_check_at: nowIso })
        .in("id", Array.from(plan.monitorsToWakeIds))
        .gt("next_check_at", nowIso);
    }

    // Advance next_check_at on sleeping monitors to `next_resume_at` and defer
    // monitors in `suspending` / `resuming` by 60s so cron doesn't probe them mid-transition.
    let suppressedMonitorsCount = 0;
    const pausedCheckMonitorIds = new Set<string>([
      ...plan.sleepingMonitorIds,
      ...plan.suspendingMonitorIds,
      ...plan.resumingMonitorIds,
    ]);

    if (plan.sleepingMonitorIds.size > 0) {
      const { data: sleepingMonitorRows } = await admin
        .from("monitors")
        .select("id, interval_seconds, is_active, next_check_at, current_status")
        .in("id", Array.from(plan.sleepingMonitorIds))
        .eq("is_active", true);

      const monitorMetaMap = new Map<
        string,
        Pick<
          MonitorRecord,
          | "id"
          | "interval_seconds"
          | "is_active"
          | "next_check_at"
          | "current_status"
        >
      >();
      for (const row of (sleepingMonitorRows ?? []) as Array<
        Pick<
          MonitorRecord,
          | "id"
          | "interval_seconds"
          | "is_active"
          | "next_check_at"
          | "current_status"
        >
      >) {
        monitorMetaMap.set(row.id, row);
      }

      for (const scheduleId of plan.sleepingScheduleIds) {
        const resumeAtIso = plan.nextResumeAtBySchedule.get(scheduleId);
        const monitorIds = monitorIdsBySchedule.get(scheduleId) ?? [];
        const activeSleepingMonitors = monitorIds
          .map((id) => monitorMetaMap.get(id))
          .filter((m): m is NonNullable<typeof m> => Boolean(m));

        if (activeSleepingMonitors.length === 0) continue;

        if (resumeAtIso) {
          const toAdvance = activeSleepingMonitors
            .filter((m) => Date.parse(m.next_check_at) < Date.parse(resumeAtIso))
            .map((m) => m.id);
          if (toAdvance.length > 0) {
            await admin
              .from("monitors")
              .update({
                next_check_at: resumeAtIso,
              })
              .in("id", toAdvance);
          }
        }

        const activeOcc = activeOccurrenceBySchedule.get(scheduleId);
        if (activeOcc) {
          const elapsedSec = Math.max(
            0,
            Math.floor((nowMs - activeOcc.actualStartMs) / 1000)
          );
          let expectedSuppressed = 0;
          for (const m of activeSleepingMonitors) {
            expectedSuppressed +=
              1 + Math.floor(elapsedSec / Math.max(60, m.interval_seconds));
          }
          if (expectedSuppressed > activeOcc.checksSuppressedCount) {
            await admin
              .from("service_sleep_occurrences")
              .update({ checks_suppressed_count: expectedSuppressed })
              .eq("id", activeOcc.id);
          }
        }

        suppressedMonitorsCount += activeSleepingMonitors.length;
      }
    }

    const transitioningMonitorIds = Array.from(
      new Set([...plan.suspendingMonitorIds, ...plan.resumingMonitorIds])
    );
    if (transitioningMonitorIds.length > 0) {
      const deferIso = new Date(nowMs + 60_000).toISOString();
      await admin
        .from("monitors")
        .update({ next_check_at: deferIso })
        .in("id", transitioningMonitorIds)
        .lt("next_check_at", deferIso);
    }

    return {
      sleepingMonitorIds: plan.sleepingMonitorIds,
      suspendingMonitorIds: plan.suspendingMonitorIds,
      resumingMonitorIds: plan.resumingMonitorIds,
      warmingMonitorIds: plan.warmingMonitorIds,
      pausedCheckMonitorIds,
      transitionsApplied,
      conflictsSkipped,
      suppressedMonitorsCount,
      providerActionsProcessed: providerResult.claimedCount,
    };
  } catch (err) {
    logStructured("warn", "sleep_lifecycle_processing_error", {
      runId,
      error: sanitizeErrorMessage(err),
    });
    return emptyResult;
  }
}
