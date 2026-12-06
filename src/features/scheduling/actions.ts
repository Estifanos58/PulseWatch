"use server";

import { revalidatePath } from "next/cache";
import { SLEEP_DEFAULTS } from "@/lib/constants/monitoring";
import {
  serviceSleepScheduleInputSchema,
  sleepCoordinatorSettingsSchema,
} from "@/lib/validation/schemas";
import { requireOwnerAction } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { assignAutomaticSlots } from "@/server/scheduling/coordinator";
import { getCurrentOrNextWindowForSchedule } from "@/server/scheduling/recurrence";
import { getDefaultCoordinatorSettings } from "@/server/scheduling/repository";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  ProjectRecord,
  ServiceSleepOccurrenceRecord,
  ServiceSleepScheduleRecord,
  SleepCoordinatorSettingsRecord,
} from "@/types/database";
import type { ActionResult } from "@/types/domain";

function revalidateSchedulingPaths(projectId?: string) {
  revalidatePath("/scheduling");
  revalidatePath("/dashboard");
  revalidatePath("/deployments");
  if (projectId) {
    revalidatePath(`/projects/${projectId}`);
  }
}

/**
 * Recomputes coordinator automatic slot assignments + next_sleep_at pointers
 * across all enabled schedules whenever schedules or global settings change.
 */
async function recomputeAllCoordinatorSlots(nowMs: number = Date.now()): Promise<void> {
  const admin = createSupabaseServiceClient();

  const [settingsRes, schedulesRes, canceledOccsRes] = await Promise.all([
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
      .from("service_sleep_occurrences")
      .select("schedule_id, idempotency_key")
      .eq("status", "canceled"),
  ]);

  if (settingsRes.error || schedulesRes.error) {
    return;
  }

  const settings =
    (settingsRes.data as SleepCoordinatorSettingsRecord | null) ??
    getDefaultCoordinatorSettings();
  const schedules = (schedulesRes.data ?? []) as ServiceSleepScheduleRecord[];
  if (schedules.length === 0) return;

  const canceledBySchedule = new Map<string, Set<string>>();
  for (const row of (canceledOccsRes.data ?? []) as Array<
    Pick<ServiceSleepOccurrenceRecord, "schedule_id" | "idempotency_key">
  >) {
    const set = canceledBySchedule.get(row.schedule_id) ?? new Set();
    set.add(row.idempotency_key);
    canceledBySchedule.set(row.schedule_id, set);
  }

  const assignments = assignAutomaticSlots(
    schedules,
    settings,
    nowMs,
    canceledBySchedule
  );
  const assignmentById = new Map(assignments.map((a) => [a.scheduleId, a]));

  for (const s of schedules) {
    const assigned = assignmentById.get(s.id);
    const updatedSchedule: ServiceSleepScheduleRecord = assigned
      ? {
          ...s,
          assigned_start_minute: assigned.assignedStartMinute,
          conflict_warning: assigned.conflictWarning,
        }
      : {
          ...s,
          conflict_warning: null,
        };

    const { nextWindow } = getCurrentOrNextWindowForSchedule(
      updatedSchedule,
      nowMs,
      canceledBySchedule.get(s.id)
    );

    await admin
      .from("service_sleep_schedules")
      .update({
        assigned_start_minute: updatedSchedule.assigned_start_minute,
        conflict_warning: updatedSchedule.conflict_warning,
        next_sleep_at: nextWindow?.startsAtIso ?? null,
      })
      .eq("id", s.id);
  }
}

export async function upsertCoordinatorSettingsAction(
  input: unknown
): Promise<ActionResult<SleepCoordinatorSettingsRecord>> {
  try {
    await requireOwnerAction();
    const parsed = sleepCoordinatorSettingsSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted coordinator settings fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();
    const { data, error } = await admin
      .from("sleep_coordinator_settings")
      .upsert(
        {
          id: "owner",
          ...parsed.data,
        },
        { onConflict: "id" }
      )
      .select("*")
      .single();

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    await recomputeAllCoordinatorSlots();
    revalidateSchedulingPaths();

    return { ok: true, data: data as SleepCoordinatorSettingsRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function createSleepScheduleAction(
  input: unknown
): Promise<ActionResult<ServiceSleepScheduleRecord>> {
  try {
    await requireOwnerAction();
    const parsed = serviceSleepScheduleInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted schedule fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();

    // Verify selected project exists and is not archived (completely provider-independent)
    const { data: projectRow, error: projError } = await admin
      .from("projects")
      .select("id, name, archived_at")
      .eq("id", parsed.data.project_id)
      .single();

    if (projError || !projectRow) {
      return {
        ok: false,
        error: "Selected project was not found.",
      };
    }

    const project = projectRow as Pick<ProjectRecord, "id" | "name" | "archived_at">;
    if (project.archived_at) {
      return {
        ok: false,
        error: "Archived projects cannot be scheduled for service sleep.",
      };
    }

    // Verify all selected monitors exist and belong strictly to the selected project
    const { data: monitorRows, error: monError } = await admin
      .from("monitors")
      .select("id, project_id")
      .in("id", parsed.data.monitor_ids);

    if (
      monError ||
      !monitorRows ||
      monitorRows.length !== parsed.data.monitor_ids.length
    ) {
      return {
        ok: false,
        error: "One or more selected monitors do not exist.",
      };
    }

    const wrongProjectMonitor = (
      monitorRows as Array<{ id: string; project_id: string }>
    ).find((m) => m.project_id !== project.id);

    if (wrongProjectMonitor) {
      return {
        ok: false,
        error:
          "All associated monitors must belong to the selected project.",
      };
    }

    const { data: created, error: createError } = await admin
      .from("service_sleep_schedules")
      .insert({
        deployment_integration_id: null,
        project_id: project.id,
        name: parsed.data.name,
        mode: parsed.data.mode,
        recurrence: parsed.data.recurrence,
        timezone: parsed.data.timezone,
        duration_minutes: parsed.data.duration_minutes,
        preferred_start_minute:
          parsed.data.mode === "custom" ? parsed.data.preferred_start_minute : null,
        days_of_week: parsed.data.days_of_week,
        day_of_month: parsed.data.day_of_month,
        one_time_start_at: parsed.data.one_time_start_at,
        warmup_grace_seconds: parsed.data.warmup_grace_seconds,
        is_enabled: parsed.data.is_enabled,
      })
      .select("*")
      .single();

    if (createError || !created) {
      return {
        ok: false,
        error: sanitizeErrorMessage(
          createError?.message ?? "Failed to create sleep schedule"
        ),
      };
    }

    const schedule = created as ServiceSleepScheduleRecord;

    const { error: linkError } = await admin
      .from("service_sleep_schedule_monitors")
      .insert(
        parsed.data.monitor_ids.map((monitorId) => ({
          schedule_id: schedule.id,
          monitor_id: monitorId,
        }))
      );

    if (linkError) {
      await admin.from("service_sleep_schedules").delete().eq("id", schedule.id);
      return { ok: false, error: sanitizeErrorMessage(linkError.message) };
    }

    await recomputeAllCoordinatorSlots();

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: schedule.id,
      project_id: project.id,
      event_type: "schedule_created",
      summary: `Created ${schedule.mode} ${schedule.recurrence} sleep schedule "${schedule.name}" (${Math.round((schedule.duration_minutes / 60) * 10) / 10}h) covering ${parsed.data.monitor_ids.length} monitor(s) in ${project.name}.`,
      details: {
        actor_type: "owner",
        monitor_count: parsed.data.monitor_ids.length,
      },
    });

    const { data: refreshed } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", schedule.id)
      .single();

    revalidateSchedulingPaths(project.id);
    return { ok: true, data: (refreshed ?? schedule) as ServiceSleepScheduleRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function updateSleepScheduleAction(
  scheduleId: string,
  input: unknown
): Promise<ActionResult<ServiceSleepScheduleRecord>> {
  try {
    await requireOwnerAction();
    const parsed = serviceSleepScheduleInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted schedule fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();
    const { data: existingRow, error: existingErr } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", scheduleId)
      .single();

    if (existingErr || !existingRow) {
      return { ok: false, error: "Sleep schedule not found." };
    }

    const existingSchedule = existingRow as ServiceSleepScheduleRecord;

    const { data: projectRow, error: projError } = await admin
      .from("projects")
      .select("id, name, archived_at")
      .eq("id", parsed.data.project_id)
      .single();

    if (projError || !projectRow) {
      return { ok: false, error: "Selected project was not found." };
    }

    const project = projectRow as Pick<ProjectRecord, "id" | "name" | "archived_at">;
    if (project.archived_at) {
      return {
        ok: false,
        error: "Archived projects cannot be scheduled for service sleep.",
      };
    }

    const { data: monitorRows, error: monError } = await admin
      .from("monitors")
      .select("id, project_id")
      .in("id", parsed.data.monitor_ids);

    if (
      monError ||
      !monitorRows ||
      monitorRows.length !== parsed.data.monitor_ids.length ||
      (monitorRows as Array<{ project_id: string }>).some(
        (m) => m.project_id !== project.id
      )
    ) {
      return {
        ok: false,
        error:
          "All associated monitors must belong to the selected project.",
      };
    }

    // Preserve optional legacy integration ref only if project did not change
    const preservedIntegrationId =
      existingSchedule.project_id === project.id
        ? (existingSchedule.deployment_integration_id ?? null)
        : null;

    const { data: updated, error: updateErr } = await admin
      .from("service_sleep_schedules")
      .update({
        deployment_integration_id: preservedIntegrationId,
        project_id: project.id,
        name: parsed.data.name,
        mode: parsed.data.mode,
        recurrence: parsed.data.recurrence,
        timezone: parsed.data.timezone,
        duration_minutes: parsed.data.duration_minutes,
        preferred_start_minute:
          parsed.data.mode === "custom" ? parsed.data.preferred_start_minute : null,
        days_of_week: parsed.data.days_of_week,
        day_of_month: parsed.data.day_of_month,
        one_time_start_at: parsed.data.one_time_start_at,
        warmup_grace_seconds: parsed.data.warmup_grace_seconds,
        is_enabled: parsed.data.is_enabled,
      })
      .eq("id", scheduleId)
      .select("*")
      .single();

    if (updateErr || !updated) {
      return {
        ok: false,
        error: sanitizeErrorMessage(updateErr?.message ?? "Failed to update schedule"),
      };
    }

    await admin
      .from("service_sleep_schedule_monitors")
      .delete()
      .eq("schedule_id", scheduleId);

    const { error: relinkErr } = await admin
      .from("service_sleep_schedule_monitors")
      .insert(
        parsed.data.monitor_ids.map((monitorId) => ({
          schedule_id: scheduleId,
          monitor_id: monitorId,
        }))
      );

    if (relinkErr) {
      return { ok: false, error: sanitizeErrorMessage(relinkErr.message) };
    }

    await recomputeAllCoordinatorSlots();

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: scheduleId,
      project_id: project.id,
      event_type: "schedule_updated",
      summary: `Updated sleep schedule "${parsed.data.name}".`,
      details: { actor_type: "owner" },
    });

    revalidateSchedulingPaths(project.id);
    return { ok: true, data: updated as ServiceSleepScheduleRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

async function exitActiveSleepCleanly(params: {
  schedule: ServiceSleepScheduleRecord;
  nowIso: string;
  occurrenceStatus: "completed" | "emergency_resumed";
  nextLifecycleState: "active" | "warming_up";
  warmupUntilIso: string | null;
}) {
  const admin = createSupabaseServiceClient();

  if (params.schedule.current_occurrence_id) {
    await admin
      .from("service_sleep_occurrences")
      .update({
        status: params.occurrenceStatus,
        actual_ended_at: params.nowIso,
        warmup_ends_at: params.warmupUntilIso ?? params.nowIso,
      })
      .eq("id", params.schedule.current_occurrence_id);
  }

  const { data: linkRows } = await admin
    .from("service_sleep_schedule_monitors")
    .select("monitor_id")
    .eq("schedule_id", params.schedule.id);

  const monitorIds = ((linkRows ?? []) as Array<{ monitor_id: string }>).map(
    (r) => r.monitor_id
  );
  if (monitorIds.length > 0) {
    await admin
      .from("monitors")
      .update({ next_check_at: params.nowIso })
      .in("id", monitorIds);
  }

  await admin
    .from("service_sleep_schedules")
    .update({
      lifecycle_state: params.nextLifecycleState,
      current_occurrence_id:
        params.nextLifecycleState === "warming_up"
          ? params.schedule.current_occurrence_id
          : null,
      next_resume_at: null,
      warmup_until: params.warmupUntilIso,
      last_resumed_at: params.nowIso,
      ...(params.occurrenceStatus === "emergency_resumed"
        ? { emergency_resumed_at: params.nowIso }
        : {}),
    })
    .eq("id", params.schedule.id);
}

export async function toggleSleepSchedulePausedAction(
  scheduleId: string,
  paused: boolean
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const nowIso = new Date().toISOString();

    const { data: scheduleRow, error: fetchErr } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", scheduleId)
      .single();

    if (fetchErr || !scheduleRow) {
      return { ok: false, error: "Sleep schedule not found." };
    }

    const schedule = scheduleRow as ServiceSleepScheduleRecord;
    if (paused && schedule.lifecycle_state === "sleeping") {
      const warmupIso = new Date(
        Date.now() +
          Math.max(
            SLEEP_DEFAULTS.MIN_WARMUP_GRACE_SECONDS,
            schedule.warmup_grace_seconds
          ) *
            1000
      ).toISOString();
      await exitActiveSleepCleanly({
        schedule,
        nowIso,
        occurrenceStatus: "completed",
        nextLifecycleState: "warming_up",
        warmupUntilIso: warmupIso,
      });
    }

    const { error } = await admin
      .from("service_sleep_schedules")
      .update({ is_paused: paused })
      .eq("id", scheduleId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    await recomputeAllCoordinatorSlots();

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: scheduleId,
      project_id: schedule.project_id,
      event_type: paused ? "schedule_paused" : "schedule_resumed",
      summary: paused
        ? `Paused sleep schedule "${schedule.name}". Monitoring will remain continuous until unpaused.`
        : `Resumed sleep schedule "${schedule.name}".`,
      details: { actor_type: "owner" },
    });

    revalidateSchedulingPaths(schedule.project_id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function toggleSleepScheduleEnabledAction(
  scheduleId: string,
  enabled: boolean
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const nowIso = new Date().toISOString();

    const { data: scheduleRow, error: fetchErr } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", scheduleId)
      .single();

    if (fetchErr || !scheduleRow) {
      return { ok: false, error: "Sleep schedule not found." };
    }

    const schedule = scheduleRow as ServiceSleepScheduleRecord;
    if (!enabled && schedule.lifecycle_state === "sleeping") {
      await exitActiveSleepCleanly({
        schedule,
        nowIso,
        occurrenceStatus: "completed",
        nextLifecycleState: "active",
        warmupUntilIso: null,
      });
    }

    const { error } = await admin
      .from("service_sleep_schedules")
      .update({ is_enabled: enabled })
      .eq("id", scheduleId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    await recomputeAllCoordinatorSlots();

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: scheduleId,
      project_id: schedule.project_id,
      event_type: enabled ? "schedule_resumed" : "schedule_updated",
      summary: enabled
        ? `Enabled sleep schedule "${schedule.name}".`
        : `Disabled sleep schedule "${schedule.name}".`,
      details: { actor_type: "owner", is_enabled: enabled },
    });

    revalidateSchedulingPaths(schedule.project_id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function emergencyResumeSleepScheduleAction(
  scheduleId: string
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const { data: scheduleRow, error: fetchErr } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", scheduleId)
      .single();

    if (fetchErr || !scheduleRow) {
      return { ok: false, error: "Sleep schedule not found." };
    }

    const schedule = scheduleRow as ServiceSleepScheduleRecord;
    const warmupUntilIso = new Date(
      nowMs +
        Math.max(
          SLEEP_DEFAULTS.MIN_WARMUP_GRACE_SECONDS,
          schedule.warmup_grace_seconds
        ) *
          1000
    ).toISOString();

    await exitActiveSleepCleanly({
      schedule,
      nowIso,
      occurrenceStatus: "emergency_resumed",
      nextLifecycleState: "warming_up",
      warmupUntilIso,
    });

    await recomputeAllCoordinatorSlots(nowMs);

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: schedule.id,
      occurrence_id: schedule.current_occurrence_id,
      project_id: schedule.project_id,
      event_type: "emergency_resumed",
      summary: `Emergency Resume triggered for "${schedule.name}". Health checks resumed immediately under ${schedule.warmup_grace_seconds}s warm-up grace.`,
      details: { actor_type: "owner" },
    });

    revalidateSchedulingPaths(schedule.project_id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function skipNextSleepOccurrenceAction(
  scheduleId: string
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const nowMs = Date.now();

    const [scheduleRes, canceledRes] = await Promise.all([
      admin
        .from("service_sleep_schedules")
        .select("*")
        .eq("id", scheduleId)
        .single(),
      admin
        .from("service_sleep_occurrences")
        .select("idempotency_key")
        .eq("schedule_id", scheduleId)
        .eq("status", "canceled"),
    ]);

    if (scheduleRes.error || !scheduleRes.data) {
      return { ok: false, error: "Sleep schedule not found." };
    }

    const schedule = scheduleRes.data as ServiceSleepScheduleRecord;
    const canceledKeys = new Set(
      ((canceledRes.data ?? []) as Array<{ idempotency_key: string }>).map(
        (r) => r.idempotency_key
      )
    );

    const { nextWindow } = getCurrentOrNextWindowForSchedule(
      schedule,
      nowMs,
      canceledKeys
    );

    if (!nextWindow) {
      return {
        ok: false,
        error: "No upcoming sleep window found to skip.",
      };
    }

    const { data: occRow, error: occErr } = await admin
      .from("service_sleep_occurrences")
      .upsert(
        {
          schedule_id: schedule.id,
          deployment_integration_id: schedule.deployment_integration_id ?? null,
          project_id: schedule.project_id,
          idempotency_key: nextWindow.idempotencyKey,
          scheduled_start_at: nextWindow.startsAtIso,
          scheduled_end_at: nextWindow.endsAtIso,
          status: "canceled",
          resolution_reason: "Canceled by owner before window start",
        },
        { onConflict: "idempotency_key" }
      )
      .select("id")
      .single();

    if (occErr) {
      return { ok: false, error: sanitizeErrorMessage(occErr.message) };
    }

    await recomputeAllCoordinatorSlots(nowMs);

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: schedule.id,
      occurrence_id: (occRow as { id: string } | null)?.id ?? null,
      project_id: schedule.project_id,
      event_type: "window_canceled",
      summary: `Skipped next upcoming sleep window (${nextWindow.startsAtIso}) for "${schedule.name}".`,
      details: { actor_type: "owner" },
    });

    revalidateSchedulingPaths(schedule.project_id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function deleteSleepScheduleAction(
  scheduleId: string
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const nowIso = new Date().toISOString();

    const { data: scheduleRow } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", scheduleId)
      .single();

    const schedule = scheduleRow as ServiceSleepScheduleRecord | null;
    if (schedule?.lifecycle_state === "sleeping") {
      await exitActiveSleepCleanly({
        schedule,
        nowIso,
        occurrenceStatus: "completed",
        nextLifecycleState: "active",
        warmupUntilIso: null,
      });
    }

    const { error } = await admin
      .from("service_sleep_schedules")
      .delete()
      .eq("id", scheduleId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    await recomputeAllCoordinatorSlots();
    revalidateSchedulingPaths(schedule?.project_id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}
