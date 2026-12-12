"use server";

import { revalidatePath } from "next/cache";
import { SLEEP_DEFAULTS } from "@/lib/constants/monitoring";
import {
  serviceSleepScheduleInputSchema,
  sleepCoordinatorSettingsSchema,
} from "@/lib/validation/schemas";
import { requireOwnerAction } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { getRenderApiKey } from "@/server/env";
import { dispatchDueNotifications } from "@/server/notifications/dispatcher";
import { assignAutomaticSlots } from "@/server/scheduling/coordinator";
import {
  claimAndExecuteProviderActionById,
  enqueueSleepProviderAction,
  isMissingProviderQueueSchemaError,
  resolveRenderIntegrationForSchedule,
} from "@/server/scheduling/provider-actions";
import { getCurrentOrNextWindowForSchedule } from "@/server/scheduling/recurrence";
import {
  createRenderApiClient,
  getBlockingNonUserSuspenders,
  validateRenderApiScheduleTargets,
} from "@/server/scheduling/render-api";
import { getDefaultCoordinatorSettings } from "@/server/scheduling/repository";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  DeploymentIntegrationRecord,
  MonitorRecord,
  ProjectRecord,
  ServiceSleepOccurrenceRecord,
  ServiceSleepProviderActionRecord,
  ServiceSleepScheduleMonitorRecord,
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
async function recomputeAllCoordinatorSlots(
  nowMs: number = Date.now()
): Promise<void> {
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

async function validateRenderScheduleSetup(params: {
  projectId: string;
  integrationId: string | null;
  selectedMonitors: Array<
    Pick<MonitorRecord, "id" | "project_id" | "name" | "type" | "target_url">
  >;
  currentScheduleId?: string;
}): Promise<{ ok: true; integration: DeploymentIntegrationRecord } | { ok: false; error: string }> {
  if (!getRenderApiKey()) {
    return {
      ok: false,
      error:
        "RENDER_API_KEY is not configured in server environment variables. Configure RENDER_API_KEY on the server or choose Passive sleep mode.",
    };
  }

  if (!params.integrationId) {
    return {
      ok: false,
      error: "Select a connected Render deployment integration for Render API mode.",
    };
  }

  const admin = createSupabaseServiceClient();
  const [integrationRes, otherSchedulesRes, otherLinksRes] = await Promise.all([
    admin
      .from("deployment_integrations")
      .select("*")
      .eq("id", params.integrationId)
      .maybeSingle(),
    admin
      .from("service_sleep_schedules")
      .select("id, project_id, deployment_integration_id, sleep_mode, is_enabled")
      .eq("sleep_mode", "render_api")
      .eq("is_enabled", true),
    admin.from("service_sleep_schedule_monitors").select("schedule_id, monitor_id"),
  ]);

  if (isMissingProviderQueueSchemaError(otherSchedulesRes.error)) {
    return {
      ok: false,
      error:
        "Database migration 0007 (supabase/migrations/202612120007_render_api_sleep_management.sql) must be applied and Supabase schema cache reloaded before enabling Render API mode.",
    };
  }

  if (integrationRes.error || !integrationRes.data) {
    return {
      ok: false,
      error: "Selected Render deployment integration was not found.",
    };
  }

  const integration = integrationRes.data as DeploymentIntegrationRecord;
  const linksBySchedule = new Map<string, string[]>();
  for (const l of (otherLinksRes.data ?? []) as ServiceSleepScheduleMonitorRecord[]) {
    const arr = linksBySchedule.get(l.schedule_id) ?? [];
    arr.push(l.monitor_id);
    linksBySchedule.set(l.schedule_id, arr);
  }

  const rawOtherSchedules = (otherSchedulesRes.data ?? []) as Array<
    Pick<
      ServiceSleepScheduleRecord,
      "id" | "project_id" | "deployment_integration_id" | "sleep_mode" | "is_enabled"
    >
  >;

  const providerServiceByIntegrationId = new Map<string, string>([
    [integration.id, integration.provider_project_id],
  ]);
  const otherIntegrationIds = Array.from(
    new Set(
      rawOtherSchedules
        .map((s) => s.deployment_integration_id)
        .filter((id): id is string => Boolean(id) && id !== integration.id)
    )
  );
  if (otherIntegrationIds.length > 0) {
    const { data: otherIntRows } = await admin
      .from("deployment_integrations")
      .select("id, provider_project_id")
      .in("id", otherIntegrationIds);
    for (const row of (otherIntRows ?? []) as Array<
      Pick<DeploymentIntegrationRecord, "id" | "provider_project_id">
    >) {
      providerServiceByIntegrationId.set(row.id, row.provider_project_id);
    }
  }

  const otherActiveRenderApiSchedules = rawOtherSchedules.map((s) => ({
    id: s.id,
    project_id: s.project_id,
    deployment_integration_id: s.deployment_integration_id,
    provider_service_id: s.deployment_integration_id
      ? (providerServiceByIntegrationId.get(s.deployment_integration_id) ?? null)
      : null,
    monitor_ids: linksBySchedule.get(s.id) ?? [],
  }));

  const check = validateRenderApiScheduleTargets({
    projectId: params.projectId,
    integration,
    selectedMonitors: params.selectedMonitors,
    otherActiveRenderApiSchedules,
    currentScheduleId: params.currentScheduleId,
  });

  if (!check.ok) {
    return check;
  }

  return { ok: true, integration };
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

    const { data: monitorRows, error: monError } = await admin
      .from("monitors")
      .select("id, project_id, name, type, target_url")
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

    const monitors = monitorRows as Array<
      Pick<MonitorRecord, "id" | "project_id" | "name" | "type" | "target_url">
    >;
    if (monitors.some((m) => m.project_id !== project.id)) {
      return {
        ok: false,
        error: "All associated monitors must belong to the selected project.",
      };
    }

    let boundIntegrationId: string | null = null;
    if (parsed.data.sleep_mode === "render_api") {
      const renderValidation = await validateRenderScheduleSetup({
        projectId: project.id,
        integrationId: parsed.data.deployment_integration_id,
        selectedMonitors: monitors,
      });
      if (!renderValidation.ok) {
        return { ok: false, error: renderValidation.error };
      }
      boundIntegrationId = renderValidation.integration.id;
    }

    const insertBasePayload = {
      deployment_integration_id: boundIntegrationId,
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
    };

    let { data: created, error: createError } = await admin
      .from("service_sleep_schedules")
      .insert({
        ...insertBasePayload,
        sleep_mode: parsed.data.sleep_mode,
      })
      .select("*")
      .single();

    if (
      createError &&
      parsed.data.sleep_mode === "passive" &&
      isMissingProviderQueueSchemaError(createError)
    ) {
      // Allow Passive schedules to keep working cleanly if migration 0007 has not been applied yet
      const fallback = await admin
        .from("service_sleep_schedules")
        .insert(insertBasePayload)
        .select("*")
        .single();
      created = fallback.data;
      createError = fallback.error;
    }

    if (createError || !created) {
      if (isMissingProviderQueueSchemaError(createError)) {
        return {
          ok: false,
          error:
            "Database migration 0007 (supabase/migrations/202612120007_render_api_sleep_management.sql) must be applied and Supabase schema cache reloaded.",
        };
      }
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
      summary: `Created ${parsed.data.sleep_mode === "render_api" ? "Render API" : "Passive"} ${schedule.mode} ${schedule.recurrence} sleep schedule "${schedule.name}" (${Math.round((schedule.duration_minutes / 60) * 10) / 10}h) covering ${parsed.data.monitor_ids.length} monitor(s) in ${project.name}.`,
      details: {
        actor_type: "owner",
        sleep_mode: parsed.data.sleep_mode,
        monitor_count: parsed.data.monitor_ids.length,
      },
    });

    const { data: refreshed } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", schedule.id)
      .single();

    revalidateSchedulingPaths(project.id);
    return {
      ok: true,
      data: (refreshed ?? schedule) as ServiceSleepScheduleRecord,
    };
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
    const isInProviderTransitionOrSleep =
      existingSchedule.sleep_mode === "render_api" &&
      (existingSchedule.lifecycle_state === "sleeping" ||
        existingSchedule.lifecycle_state === "suspending" ||
        existingSchedule.lifecycle_state === "resuming");

    if (
      isInProviderTransitionOrSleep &&
      (parsed.data.sleep_mode !== existingSchedule.sleep_mode ||
        parsed.data.project_id !== existingSchedule.project_id ||
        parsed.data.deployment_integration_id !==
          existingSchedule.deployment_integration_id)
    ) {
      return {
        ok: false,
        error:
          "Resume the active Render sleep window (via Emergency Resume) before changing the project, Render service integration, or sleep mode.",
      };
    }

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
      .select("id, project_id, name, type, target_url")
      .in("id", parsed.data.monitor_ids);

    if (monError || !monitorRows || monitorRows.length !== parsed.data.monitor_ids.length) {
      return {
        ok: false,
        error: "One or more selected monitors do not exist.",
      };
    }

    const monitors = monitorRows as Array<
      Pick<MonitorRecord, "id" | "project_id" | "name" | "type" | "target_url">
    >;
    if (monitors.some((m) => m.project_id !== project.id)) {
      return {
        ok: false,
        error: "All associated monitors must belong to the selected project.",
      };
    }

    let boundIntegrationId: string | null = null;
    if (parsed.data.sleep_mode === "render_api") {
      const renderValidation = await validateRenderScheduleSetup({
        projectId: project.id,
        integrationId: parsed.data.deployment_integration_id,
        selectedMonitors: monitors,
        currentScheduleId: scheduleId,
      });
      if (!renderValidation.ok) {
        return { ok: false, error: renderValidation.error };
      }
      boundIntegrationId = renderValidation.integration.id;
    } else if (
      typeof input === "object" &&
      input !== null &&
      !("deployment_integration_id" in input) &&
      project.id === existingSchedule.project_id
    ) {
      boundIntegrationId = existingSchedule.deployment_integration_id;
    }

    const updateBasePayload = {
      deployment_integration_id: boundIntegrationId,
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
    };

    let { data: updated, error: updateErr } = await admin
      .from("service_sleep_schedules")
      .update({
        ...updateBasePayload,
        sleep_mode: parsed.data.sleep_mode,
      })
      .eq("id", scheduleId)
      .select("*")
      .single();

    if (
      updateErr &&
      parsed.data.sleep_mode === "passive" &&
      isMissingProviderQueueSchemaError(updateErr)
    ) {
      const fallback = await admin
        .from("service_sleep_schedules")
        .update(updateBasePayload)
        .eq("id", scheduleId)
        .select("*")
        .single();
      updated = fallback.data;
      updateErr = fallback.error;
    }

    if (updateErr || !updated) {
      if (isMissingProviderQueueSchemaError(updateErr)) {
        return {
          ok: false,
          error:
            "Database migration 0007 (supabase/migrations/202612120007_render_api_sleep_management.sql) must be applied and Supabase schema cache reloaded.",
        };
      }
      return {
        ok: false,
        error: sanitizeErrorMessage(
          updateErr?.message ?? "Failed to update schedule"
        ),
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

    // If owner turned off `is_enabled` while sleeping in render_api mode, initiate safe resume
    const updatedSchedule = updated as ServiceSleepScheduleRecord;
    if (
      !parsed.data.is_enabled &&
      existingSchedule.sleep_mode === "render_api" &&
      (existingSchedule.lifecycle_state === "sleeping" ||
        existingSchedule.lifecycle_state === "suspending")
    ) {
      await initiateRenderProviderResume({
        admin,
        schedule: updatedSchedule,
        triggerSource: "schedule_disabled",
        nowMs: Date.now(),
      });
    }

    await recomputeAllCoordinatorSlots();

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: scheduleId,
      project_id: project.id,
      event_type: "schedule_updated",
      summary: `Updated sleep schedule "${parsed.data.name}" (${parsed.data.sleep_mode === "render_api" ? "Render API" : "Passive"} mode).`,
      details: { actor_type: "owner", sleep_mode: parsed.data.sleep_mode },
    });

    revalidateSchedulingPaths(project.id);
    return { ok: true, data: updatedSchedule };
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

/**
 * Transitions a Render API schedule to `resuming`, enqueues a durable idempotent
 * `resume` provider action (canceling any pending suspend), and attempts immediate
 * execution & GET verification before returning.
 */
async function initiateRenderProviderResume(params: {
  admin: ReturnType<typeof createSupabaseServiceClient>;
  schedule: ServiceSleepScheduleRecord;
  triggerSource:
    | "emergency_resume"
    | "schedule_paused"
    | "schedule_disabled"
    | "schedule_deleted";
  nowMs: number;
  scheduleAlreadyDeleted?: boolean;
}): Promise<{
  outcome:
    | "confirmed"
    | "awaiting_confirmation"
    | "retry_scheduled"
    | "failed"
    | "busy_queued"
    | "claim_error"
    | "skipped";
  error?: string;
}> {
  const { admin, schedule, triggerSource, nowMs } = params;
  const integration = await resolveRenderIntegrationForSchedule(
    admin,
    schedule.deployment_integration_id
  );

  if (!integration) {
    return {
      outcome: "skipped",
      error: "No linked Render integration found for resume.",
    };
  }

  if (!params.scheduleAlreadyDeleted) {
    if (schedule.current_occurrence_id) {
      await admin
        .from("service_sleep_occurrences")
        .update({ status: "resuming" })
        .eq("id", schedule.current_occurrence_id);
    }

    await admin
      .from("service_sleep_schedules")
      .update({
        lifecycle_state: "resuming",
        last_provider_error: null,
        ...(triggerSource === "emergency_resume"
          ? { emergency_resumed_at: new Date(nowMs).toISOString() }
          : {}),
      })
      .eq("id", schedule.id);
  }

  // Reuse an open resume action for this Render service if one is already pending/processing/awaiting_confirmation
  let targetActionId: string | null = null;
  if (!params.scheduleAlreadyDeleted) {
    const { data: existingResume } = await admin
      .from("service_sleep_provider_actions")
      .select("id")
      .eq("provider_service_id", integration.provider_project_id)
      .eq("action_type", "resume")
      .in("status", ["pending", "processing", "awaiting_confirmation"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    targetActionId = (existingResume as { id?: string } | null)?.id ?? null;
  }

  if (!targetActionId) {
    const enqueued = await enqueueSleepProviderAction({
      admin,
      scheduleId: params.scheduleAlreadyDeleted ? null : schedule.id,
      occurrenceId: params.scheduleAlreadyDeleted
        ? null
        : schedule.current_occurrence_id,
      deploymentIntegrationId: integration.id,
      projectId: schedule.project_id,
      providerServiceId: integration.provider_project_id,
      actionType: "resume",
      triggerSource,
      idempotencyKey: `render:resume:${schedule.current_occurrence_id ?? schedule.id}:${triggerSource}:${Math.floor(nowMs / 60_000)}`,
      nowMs,
    });
    targetActionId = enqueued?.id ?? null;
  }

  await admin.from("service_sleep_lifecycle_events").insert({
    schedule_id: params.scheduleAlreadyDeleted ? null : schedule.id,
    occurrence_id: params.scheduleAlreadyDeleted
      ? null
      : schedule.current_occurrence_id,
    project_id: schedule.project_id,
    event_type: "provider_resume_requested",
    summary: `Owner action (${triggerSource.replace(/_/g, " ")}) requested Render service resume for "${schedule.name}".`,
    details: { actor_type: "owner", trigger_source: triggerSource },
  });

  if (!targetActionId) {
    return {
      outcome: "claim_error",
      error:
        "Unable to enqueue Render resume action. Ensure database migration 0007 has been applied.",
    };
  }

  const runId = `owner-${crypto.randomUUID()}`;
  const res = await claimAndExecuteProviderActionById({
    admin,
    actionId: targetActionId,
    schedule: params.scheduleAlreadyDeleted
      ? null
      : { ...schedule, lifecycle_state: "resuming" },
    runId,
    nowMs,
  });

  if (res.outcome === "failed") {
    try {
      await dispatchDueNotifications({ runId });
    } catch {
      // Best-effort immediate alert dispatch; durable outbox row remains for cron
    }
    const { data: errRow } = await admin
      .from("service_sleep_provider_actions")
      .select("last_error")
      .eq("id", targetActionId)
      .maybeSingle();
    return {
      outcome: "failed",
      error:
        (errRow as { last_error?: string | null } | null)?.last_error ??
        "Render resume failed; background reconciliation and email alert have been triggered.",
    };
  }

  return {
    outcome: res.outcome === "canceled" ? "skipped" : res.outcome,
    error: res.error,
  };
}

export async function toggleSleepSchedulePausedAction(
  scheduleId: string,
  paused: boolean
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
    const isSleepingOrTransitioning =
      schedule.lifecycle_state === "sleeping" ||
      schedule.lifecycle_state === "suspending" ||
      schedule.lifecycle_state === "resuming";

    const { error } = await admin
      .from("service_sleep_schedules")
      .update({ is_paused: paused })
      .eq("id", scheduleId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    if (paused && isSleepingOrTransitioning) {
      if (schedule.sleep_mode === "render_api") {
        await initiateRenderProviderResume({
          admin,
          schedule: { ...schedule, is_paused: true },
          triggerSource: "schedule_paused",
          nowMs,
        });
      } else {
        const warmupIso = new Date(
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
          occurrenceStatus: "completed",
          nextLifecycleState: "warming_up",
          warmupUntilIso: warmupIso,
        });
      }
    }

    await recomputeAllCoordinatorSlots(nowMs);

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
    const isSleepingOrTransitioning =
      schedule.lifecycle_state === "sleeping" ||
      schedule.lifecycle_state === "suspending" ||
      schedule.lifecycle_state === "resuming";

    const { error } = await admin
      .from("service_sleep_schedules")
      .update({ is_enabled: enabled })
      .eq("id", scheduleId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    if (!enabled && isSleepingOrTransitioning) {
      if (schedule.sleep_mode === "render_api") {
        await initiateRenderProviderResume({
          admin,
          schedule: { ...schedule, is_enabled: false },
          triggerSource: "schedule_disabled",
          nowMs,
        });
      } else {
        await exitActiveSleepCleanly({
          schedule,
          nowIso,
          occurrenceStatus: "completed",
          nextLifecycleState: "active",
          warmupUntilIso: null,
        });
      }
    }

    await recomputeAllCoordinatorSlots(nowMs);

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
): Promise<ActionResult<{ providerOutcome?: string }>> {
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

    if (schedule.sleep_mode === "render_api") {
      const providerRes = await initiateRenderProviderResume({
        admin,
        schedule,
        triggerSource: "emergency_resume",
        nowMs,
      });

      await recomputeAllCoordinatorSlots(nowMs);

      await admin.from("service_sleep_lifecycle_events").insert({
        schedule_id: schedule.id,
        occurrence_id: schedule.current_occurrence_id,
        project_id: schedule.project_id,
        event_type: "emergency_resumed",
        summary:
          providerRes.outcome === "confirmed"
            ? `Emergency Resume triggered for "${schedule.name}": Render confirmed service is awake and checks resumed under ${schedule.warmup_grace_seconds}s warm-up grace.`
            : providerRes.outcome === "failed" || providerRes.outcome === "claim_error"
              ? `Emergency Resume triggered for "${schedule.name}", but Render API returned an error: ${providerRes.error ?? "unknown error"}`
              : `Emergency Resume triggered for "${schedule.name}": queued Render resume and polling for confirmation before restarting outage checks.`,
        details: {
          actor_type: "owner",
          provider_outcome: providerRes.outcome,
        },
      });

      revalidateSchedulingPaths(schedule.project_id);
      if (providerRes.outcome === "failed" || providerRes.outcome === "claim_error") {
        return {
          ok: false,
          error:
            providerRes.error ??
            "Render Emergency Resume failed; periodic recovery and failure alerts remain active.",
        };
      }
      return { ok: true, data: { providerOutcome: providerRes.outcome } };
    }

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
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const { data: scheduleRow } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", scheduleId)
      .single();

    const schedule = scheduleRow as ServiceSleepScheduleRecord | null;
    const isRenderSleepActive =
      schedule?.sleep_mode === "render_api" &&
      (schedule.lifecycle_state === "sleeping" ||
        schedule.lifecycle_state === "suspending" ||
        schedule.lifecycle_state === "resuming");

    if (schedule && isRenderSleepActive) {
      // Wake PulseWatch monitors immediately since the schedule row is being deleted,
      // and enqueue a durable Render resume action (preserved via ON DELETE SET NULL)
      // so Render is never left suspended.
      const { data: linkRows } = await admin
        .from("service_sleep_schedule_monitors")
        .select("monitor_id")
        .eq("schedule_id", schedule.id);

      const monitorIds = ((linkRows ?? []) as Array<{ monitor_id: string }>).map(
        (r) => r.monitor_id
      );
      if (monitorIds.length > 0) {
        await admin
          .from("monitors")
          .update({ next_check_at: nowIso })
          .in("id", monitorIds)
          .gt("next_check_at", nowIso);
      }

      const integration = await resolveRenderIntegrationForSchedule(
        admin,
        schedule.deployment_integration_id
      );

      let queuedActionId: string | null = null;
      if (integration) {
        const enqueued = await enqueueSleepProviderAction({
          admin,
          scheduleId: schedule.id,
          occurrenceId: schedule.current_occurrence_id,
          deploymentIntegrationId: integration.id,
          projectId: schedule.project_id,
          providerServiceId: integration.provider_project_id,
          actionType: "resume",
          triggerSource: "schedule_deleted",
          idempotencyKey: `render:resume:deleted:${schedule.id}:${Math.floor(nowMs / 1000)}`,
          nowMs,
        });
        queuedActionId = enqueued?.id ?? null;
      }

      const { error } = await admin
        .from("service_sleep_schedules")
        .delete()
        .eq("id", scheduleId);

      if (error) {
        return { ok: false, error: sanitizeErrorMessage(error.message) };
      }

      if (queuedActionId) {
        const runId = `owner-delete-${crypto.randomUUID()}`;
        const execRes = await claimAndExecuteProviderActionById({
          admin,
          actionId: queuedActionId,
          schedule: null,
          runId,
          nowMs,
        });
        if (execRes.outcome === "failed") {
          try {
            await dispatchDueNotifications({ runId });
          } catch {
            // Durable outbox row will be delivered by cron
          }
        }
      }

      await admin.from("service_sleep_lifecycle_events").insert({
        schedule_id: null,
        occurrence_id: null,
        project_id: schedule.project_id,
        event_type: "provider_resume_requested",
        summary: `Deleted Render API schedule "${schedule.name}" while asleep/transitioning and queued atomic Render service resume.`,
        details: { actor_type: "owner", trigger_source: "schedule_deleted" },
      });

      await recomputeAllCoordinatorSlots(nowMs);
      revalidateSchedulingPaths(schedule.project_id);
      return { ok: true };
    }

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

    await recomputeAllCoordinatorSlots(nowMs);
    revalidateSchedulingPaths(schedule?.project_id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function retrySleepProviderAction(
  actionId: string
): Promise<ActionResult<{ outcome: string }>> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const { data: actionData, error: actionErr } = await admin
      .from("service_sleep_provider_actions")
      .select("*")
      .eq("id", actionId)
      .single();

    if (actionErr || !actionData) {
      return { ok: false, error: "Provider action not found." };
    }

    const action = actionData as ServiceSleepProviderActionRecord;
    if (action.status === "succeeded" || action.status === "canceled") {
      return {
        ok: false,
        error: `This provider action is already ${action.status}.`,
      };
    }

    if (
      action.status === "processing" &&
      action.lease_expires_at &&
      Date.parse(action.lease_expires_at) > nowMs
    ) {
      return {
        ok: false,
        error:
          "This Render provider action is currently running under an active worker lease. Wait a moment and refresh.",
      };
    }

    const resetAttemptCount = action.status === "failed" ? 0 : action.attempt_count;
    const resetStatus = action.accepted_at ? "awaiting_confirmation" : "pending";

    const { data: updatedRow, error: resetErr } = await admin
      .from("service_sleep_provider_actions")
      .update({
        status: resetStatus,
        attempt_count: resetAttemptCount,
        next_attempt_at: nowIso,
        lease_owner: null,
        lease_expires_at: null,
        last_error: null,
      })
      .eq("id", action.id)
      .neq("status", "processing")
      .select("*")
      .single();

    if (resetErr || !updatedRow) {
      return {
        ok: false,
        error: sanitizeErrorMessage(
          resetErr?.message ??
            "Provider action is busy or could not be reset for retry."
        ),
      };
    }

    let schedule: ServiceSleepScheduleRecord | null = null;
    if (action.schedule_id) {
      const { data: schedRow } = await admin
        .from("service_sleep_schedules")
        .select("*")
        .eq("id", action.schedule_id)
        .maybeSingle();
      schedule = (schedRow as ServiceSleepScheduleRecord | null) ?? null;
    }

    const runId = `owner-retry-${crypto.randomUUID()}`;
    const result = await claimAndExecuteProviderActionById({
      admin,
      actionId: action.id,
      schedule,
      runId,
      nowMs,
    });

    const { data: latestRow } = await admin
      .from("service_sleep_provider_actions")
      .select("last_error")
      .eq("id", action.id)
      .maybeSingle();

    revalidateSchedulingPaths(action.project_id);

    if (result.outcome === "claim_error") {
      return {
        ok: false,
        error: result.error ?? "Unable to claim Render provider action.",
      };
    }

    if (result.outcome === "busy_queued") {
      return {
        ok: false,
        error:
          "Another Render provider action already holds an active worker lease for this service. Refresh in a few seconds.",
      };
    }

    if (result.outcome === "failed") {
      try {
        await dispatchDueNotifications({ runId });
      } catch {
        // Durable outbox row will be delivered by cron
      }
      return {
        ok: false,
        error:
          (latestRow as { last_error?: string | null } | null)?.last_error ??
          "Render provider action failed.",
      };
    }

    return { ok: true, data: { outcome: result.outcome } };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function reconcileSleepScheduleStateAction(
  scheduleId: string
): Promise<ActionResult<{ providerState: string }>> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const { data: scheduleRow, error: schedErr } = await admin
      .from("service_sleep_schedules")
      .select("*")
      .eq("id", scheduleId)
      .single();

    if (schedErr || !scheduleRow) {
      return { ok: false, error: "Sleep schedule not found." };
    }

    const schedule = scheduleRow as ServiceSleepScheduleRecord;
    if (schedule.sleep_mode !== "render_api" || !schedule.deployment_integration_id) {
      return {
        ok: false,
        error: "Live Render state verification is only available for Render API schedules.",
      };
    }

    const apiKey = getRenderApiKey();
    if (!apiKey) {
      return {
        ok: false,
        error: "RENDER_API_KEY is not configured on the server.",
      };
    }

    const integration = await resolveRenderIntegrationForSchedule(
      admin,
      schedule.deployment_integration_id
    );
    if (!integration) {
      return { ok: false, error: "Linked Render integration not found." };
    }

    const { data: activeProcessing } = await admin
      .from("service_sleep_provider_actions")
      .select("id")
      .eq("provider_service_id", integration.provider_project_id)
      .eq("status", "processing")
      .gt("lease_expires_at", nowIso)
      .limit(1);

    if (Array.isArray(activeProcessing) && activeProcessing.length > 0) {
      return {
        ok: false,
        error:
          "A Render suspend/resume worker lease is currently active for this service. Refresh in a few seconds.",
      };
    }

    const client = createRenderApiClient();
    const inspect = await client.getService(integration.provider_project_id, apiKey);
    if (!inspect.ok || !inspect.service) {
      await admin
        .from("service_sleep_schedules")
        .update({
          last_provider_sync_at: nowIso,
          last_provider_error:
            inspect.errorMessage ?? "Failed to read Render service state.",
        })
        .eq("id", schedule.id);

      revalidateSchedulingPaths(schedule.project_id);
      return {
        ok: false,
        error:
          inspect.errorMessage ?? "Failed to fetch live Render service status.",
      };
    }

    const liveState = inspect.service.suspended;
    const blockers = getBlockingNonUserSuspenders(inspect.service.suspenders);
    const blockerMsg =
      blockers.length > 0
        ? `Non-user suspender(s) reported by Render: ${blockers.join(", ")}.`
        : null;

    if (
      schedule.lifecycle_state === "resuming" &&
      liveState === "not_suspended" &&
      blockers.length === 0
    ) {
      // Complete resume immediately if Render already finished waking the service
      const { data: links } = await admin
        .from("service_sleep_schedule_monitors")
        .select("monitor_id")
        .eq("schedule_id", schedule.id);
      const monitorIds = ((links ?? []) as Array<{ monitor_id: string }>).map(
        (r) => r.monitor_id
      );
      if (monitorIds.length > 0) {
        await admin
          .from("monitors")
          .update({ next_check_at: nowIso })
          .in("id", monitorIds)
          .gt("next_check_at", nowIso);
      }

      const graceSec = Math.max(
        SLEEP_DEFAULTS.MIN_WARMUP_GRACE_SECONDS,
        schedule.warmup_grace_seconds
      );
      const warmupUntilIso = new Date(nowMs + graceSec * 1000).toISOString();
      const enterWarmup = schedule.is_enabled && !schedule.is_paused;

      if (schedule.current_occurrence_id) {
        await admin
          .from("service_sleep_occurrences")
          .update({
            status: enterWarmup ? "warming_up" : "completed",
            actual_ended_at: nowIso,
            warmup_ends_at: warmupUntilIso,
          })
          .eq("id", schedule.current_occurrence_id);
      }

      const { nextWindow } = getCurrentOrNextWindowForSchedule(schedule, nowMs);
      await admin
        .from("service_sleep_schedules")
        .update({
          lifecycle_state: enterWarmup ? "warming_up" : "active",
          current_occurrence_id: enterWarmup
            ? schedule.current_occurrence_id
            : null,
          next_resume_at: null,
          warmup_until: enterWarmup ? warmupUntilIso : null,
          next_sleep_at: nextWindow?.startsAtIso ?? null,
          last_resumed_at: nowIso,
          last_provider_state: liveState,
          last_provider_sync_at: nowIso,
          last_provider_error: blockerMsg,
        })
        .eq("id", schedule.id);

      await admin
        .from("service_sleep_provider_actions")
        .update({
          status: "succeeded",
          confirmed_at: nowIso,
          lease_owner: null,
          lease_expires_at: null,
          last_provider_state: liveState,
          last_suspenders: inspect.service.suspenders,
          last_error: null,
        })
        .eq("schedule_id", schedule.id)
        .eq("action_type", "resume")
        .in("status", ["pending", "awaiting_confirmation", "failed"]);
    } else if (
      schedule.lifecycle_state === "suspending" &&
      liveState === "suspended" &&
      schedule.next_resume_at &&
      Date.parse(schedule.next_resume_at) > nowMs
    ) {
      if (schedule.current_occurrence_id) {
        await admin
          .from("service_sleep_occurrences")
          .update({ status: "sleeping", actual_started_at: nowIso })
          .eq("id", schedule.current_occurrence_id);
      }

      await admin
        .from("service_sleep_schedules")
        .update({
          lifecycle_state: "sleeping",
          last_sleep_started_at: nowIso,
          last_provider_state: liveState,
          last_provider_sync_at: nowIso,
          last_provider_error: blockerMsg,
        })
        .eq("id", schedule.id);

      await admin
        .from("service_sleep_provider_actions")
        .update({
          status: "succeeded",
          confirmed_at: nowIso,
          lease_owner: null,
          lease_expires_at: null,
          last_provider_state: liveState,
          last_suspenders: inspect.service.suspenders,
          last_error: null,
        })
        .eq("schedule_id", schedule.id)
        .eq("action_type", "suspend")
        .in("status", ["pending", "awaiting_confirmation"]);
    } else {
      await admin
        .from("service_sleep_schedules")
        .update({
          last_provider_state: liveState,
          last_provider_sync_at: nowIso,
          last_provider_error: blockerMsg,
        })
        .eq("id", schedule.id);
    }

    await admin.from("service_sleep_lifecycle_events").insert({
      schedule_id: schedule.id,
      occurrence_id: schedule.current_occurrence_id,
      project_id: schedule.project_id,
      event_type: "provider_state_reconciled",
      summary: `Verified live Render state for "${schedule.name}": ${liveState}${inspect.service.suspenders.length ? ` (suspenders: ${inspect.service.suspenders.join(", ")})` : ""}.`,
      details: {
        actor_type: "owner",
        provider_state: liveState,
        suspenders: inspect.service.suspenders,
      },
    });

    revalidateSchedulingPaths(schedule.project_id);
    return { ok: true, data: { providerState: liveState } };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}
