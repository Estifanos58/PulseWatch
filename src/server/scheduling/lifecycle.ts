import type { SupabaseClient } from "@supabase/supabase-js";
import { SLEEP_DEFAULTS, type SleepLifecycleState } from "@/lib/constants/monitoring";
import { logStructured, sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  MonitorRecord,
  ServiceSleepOccurrenceRecord,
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
    | "enter_sleep"
    | "skip_conflict"
    | "refresh_next_sleep";
  scheduleId: string;
  scheduleName: string;
  occurrenceId?: string | null;
  window?: ComputedOccurrenceWindow;
  warmupUntilIso?: string;
  nextSleepAtIso?: string | null;
  reason?: string;
}

export interface PureLifecyclePlan {
  actions: PureLifecycleAction[];
  sleepingScheduleIds: Set<string>;
  sleepingMonitorIds: Set<string>;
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

/**
 * Pure, deterministic planner deciding all sleep/warm-up lifecycle transitions
 * for a given tick (`nowMs`) respecting `maxConcurrentSleeping`, missed cron
 * windows, paused/disabled clean exits, and warm-up grace deadlines.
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
  const nowIso = new Date(nowMs).toISOString();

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

  // Phase 2: Transition sleeping schedules whose scheduled resume time arrived
  // (or which were disabled/paused) into warming_up or straight to active if cron
  // caught up after the warm-up deadline.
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

    const graceMs = Math.max(30, schedule.warmup_grace_seconds) * 1000;
    const effectiveEndMs =
      !schedule.is_enabled || schedule.is_paused || Number.isNaN(resumeAtMs) || resumeAtMs <= 0
        ? nowMs
        : resumeAtMs;
    const warmupUntilMs = effectiveEndMs + graceMs;
    const warmupUntilIso = new Date(warmupUntilMs).toISOString();

    for (const mid of schedule.monitor_ids) {
      monitorsToWakeIds.add(mid);
    }

    const { nextWindow } = getCurrentOrNextWindowForSchedule(
      schedule,
      nowMs,
      nonReentrantKeysBySchedule.get(schedule.id)
    );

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

  // Count how many schedules remain sleeping right now
  let activeSleepingCount = 0;
  for (const state of nextStates.values()) {
    if (state === "sleeping") activeSleepingCount += 1;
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

  // Deterministic ordering: earlier scheduled start time enters sleep first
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
        actions.push({
          type: "enter_sleep",
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          window: currentWindow,
          nextSleepAtIso: nextWindow?.startsAtIso ?? null,
        });
        nextStates.set(schedule.id, "sleeping");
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

    // Refresh stale `next_sleep_at` pointer when schedule stays active
    const desiredNextIso = nextWindow?.startsAtIso ?? null;
    const currentNextMs = schedule.next_sleep_at
      ? Date.parse(schedule.next_sleep_at)
      : null;
    const desiredNextMs = desiredNextIso ? Date.parse(desiredNextIso) : null;
    const needsRefresh =
      (schedule.next_sleep_at ?? null) !== desiredNextIso ||
      (currentNextMs !== null && currentNextMs <= nowMs && desiredNextMs !== currentNextMs);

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
  const sleepingMonitorIds = new Set<string>();
  const warmingMonitorIds = new Set<string>();

  for (const schedule of schedules) {
    const finalState = nextStates.get(schedule.id) ?? schedule.lifecycle_state;
    if (finalState === "sleeping") {
      sleepingScheduleIds.add(schedule.id);
      for (const mid of schedule.monitor_ids) {
        sleepingMonitorIds.add(mid);
      }
    } else if (finalState === "warming_up") {
      for (const mid of schedule.monitor_ids) {
        if (!sleepingMonitorIds.has(mid)) {
          warmingMonitorIds.add(mid);
        }
      }
    }
  }

  void nowIso;
  return {
    actions,
    sleepingScheduleIds,
    sleepingMonitorIds,
    warmingMonitorIds,
    monitorsToWakeIds,
    nextResumeAtBySchedule,
  };
}

export interface ProcessSleepLifecycleResult {
  sleepingMonitorIds: Set<string>;
  warmingMonitorIds: Set<string>;
  transitionsApplied: number;
  conflictsSkipped: number;
  suppressedMonitorsCount: number;
}

function isMissingSleepSchemaError(error: { code?: string; message?: string } | null | undefined): boolean {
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
 * Durable cron-driven execution of Scheduled Service Sleep Management.
 * Reconciles sleep transitions, enforces concurrency limits, advances due
 * sleeping monitors' `next_check_at` to `next_resume_at` so cron batches are
 * never starved, and wakes monitors immediately upon resume.
 */
export async function processServiceSleepLifecycle(params: {
  admin: SupabaseClient;
  runId: string;
  nowMs?: number;
}): Promise<ProcessSleepLifecycleResult> {
  const { admin, runId } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const emptyResult: ProcessSleepLifecycleResult = {
    sleepingMonitorIds: new Set(),
    warmingMonitorIds: new Set(),
    transitionsApplied: 0,
    conflictsSkipped: 0,
    suppressedMonitorsCount: 0,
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
        .select("id, schedule_id, idempotency_key, status, actual_started_at, checks_suppressed_count")
        .or(`scheduled_start_at.gte.${lookbackIso},status.in.(sleeping,warming_up)`),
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

    const coordinatorSettings = settingsRes.data as SleepCoordinatorSettingsRecord | null;
    const maxConcurrentSleeping =
      coordinatorSettings?.max_concurrent_sleeping ??
      SLEEP_DEFAULTS.MAX_CONCURRENT_SLEEPING;

    const schedules = (schedulesRes.data ?? []) as ServiceSleepScheduleRecord[];
    if (schedules.length === 0) {
      return emptyResult;
    }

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
        "id" | "schedule_id" | "idempotency_key" | "status" | "actual_started_at" | "checks_suppressed_count"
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
          actualStartMs: occ.actual_started_at ? Date.parse(occ.actual_started_at) : nowMs,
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
              nextState === "warming_up" ? (action.warmupUntilIso ?? nowIso) : null,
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
      } else if (action.type === "enter_sleep" && action.window) {
        const { data: occRow, error: occError } = await admin
          .from("service_sleep_occurrences")
          .upsert(
            {
              schedule_id: action.scheduleId,
              deployment_integration_id: scheduleMeta.deployment_integration_id ?? null,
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
      } else if (action.type === "skip_conflict" && action.window) {
        const { data: occRow, error: skipError } = await admin
          .from("service_sleep_occurrences")
          .upsert(
            {
              schedule_id: action.scheduleId,
              deployment_integration_id: scheduleMeta.deployment_integration_id ?? null,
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

    // Wake monitors exiting sleep so the very same cron cycle immediately picks them up
    if (plan.monitorsToWakeIds.size > 0) {
      await admin
        .from("monitors")
        .update({ next_check_at: nowIso })
        .in("id", Array.from(plan.monitorsToWakeIds))
        .gt("next_check_at", nowIso);
    }

    // Advance next_check_at on sleeping monitors to `next_resume_at` so they
    // never waste cron batch slots, and record deterministic suppressed checks count.
    let suppressedMonitorsCount = 0;
    if (plan.sleepingMonitorIds.size > 0) {
      const { data: sleepingMonitorRows } = await admin
        .from("monitors")
        .select("id, interval_seconds, is_active, next_check_at, current_status")
        .in("id", Array.from(plan.sleepingMonitorIds))
        .eq("is_active", true);

      const monitorMetaMap = new Map<
        string,
        Pick<MonitorRecord, "id" | "interval_seconds" | "is_active" | "next_check_at" | "current_status">
      >();
      for (const row of (sleepingMonitorRows ?? []) as Array<
        Pick<MonitorRecord, "id" | "interval_seconds" | "is_active" | "next_check_at" | "current_status">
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

    return {
      sleepingMonitorIds: plan.sleepingMonitorIds,
      warmingMonitorIds: plan.warmingMonitorIds,
      transitionsApplied,
      conflictsSkipped,
      suppressedMonitorsCount,
    };
  } catch (err) {
    logStructured("warn", "sleep_lifecycle_processing_error", {
      runId,
      error: sanitizeErrorMessage(err),
    });
    return emptyResult;
  }
}
