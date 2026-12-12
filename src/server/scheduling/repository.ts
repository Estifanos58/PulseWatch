import "server-only";
import { SLEEP_DEFAULTS } from "@/lib/constants/monitoring";
import { formatSafeDisplayTarget } from "@/lib/formatting";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { getRenderApiKey } from "@/server/env";
import { detectScheduleConflicts } from "@/server/scheduling/coordinator";
import { isMissingProviderQueueSchemaError } from "@/server/scheduling/provider-actions";
import {
  buildSevenDayPreview,
  getCurrentOrNextWindowForSchedule,
} from "@/server/scheduling/recurrence";
import type {
  DeploymentIntegrationRecord,
  MonitorRecord,
  ProjectRecord,
  ServiceSleepLifecycleEventRecord,
  ServiceSleepOccurrenceRecord,
  ServiceSleepProviderActionRecord,
  ServiceSleepScheduleMonitorRecord,
  ServiceSleepScheduleRecord,
  SleepCoordinatorSettingsRecord,
} from "@/types/database";
import type {
  MonitorSleepOverlayState,
  SchedulingOverviewData,
  SleepLifecycleEventWithContext,
  SleepOccurrenceWithContext,
  SleepProviderActionWithContext,
  SleepScheduleWithContext,
} from "@/types/domain";

export interface MonitorSleepContext {
  sleep_state: MonitorSleepOverlayState;
  sleep_schedule_id: string | null;
  sleep_schedule_name: string | null;
  sleep_resume_at: string | null;
  warmup_until: string | null;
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
 * Loads active sleep / provider transition / warm-up / scheduled overlay metadata
 * per monitor ID so dashboard, project detail, monitor detail, and public status
 * views accurately distinguish intentional scheduled sleep and Render API
 * suspension/resumption from outages or stale monitoring.
 */
export async function loadMonitorSleepContextMap(
  nowMs: number = Date.now()
): Promise<Map<string, MonitorSleepContext>> {
  const map = new Map<string, MonitorSleepContext>();
  const admin = createSupabaseServiceClient();

  const [schedulesRes, linksRes] = await Promise.all([
    admin
      .from("service_sleep_schedules")
      .select("id, name, lifecycle_state, is_enabled, is_paused, next_resume_at, warmup_until")
      .eq("is_enabled", true),
    admin.from("service_sleep_schedule_monitors").select("schedule_id, monitor_id"),
  ]);

  if (
    isMissingSleepSchemaError(schedulesRes.error) ||
    isMissingSleepSchemaError(linksRes.error)
  ) {
    return map;
  }

  if (schedulesRes.error || linksRes.error) {
    return map;
  }

  const scheduleById = new Map<
    string,
    Pick<
      ServiceSleepScheduleRecord,
      | "id"
      | "name"
      | "lifecycle_state"
      | "is_enabled"
      | "is_paused"
      | "next_resume_at"
      | "warmup_until"
    >
  >();

  for (const s of (schedulesRes.data ?? []) as Array<
    Pick<
      ServiceSleepScheduleRecord,
      | "id"
      | "name"
      | "lifecycle_state"
      | "is_enabled"
      | "is_paused"
      | "next_resume_at"
      | "warmup_until"
    >
  >) {
    scheduleById.set(s.id, s);
  }

  const priority: Record<MonitorSleepOverlayState, number> = {
    sleeping: 5,
    resuming: 4,
    suspending: 3,
    warming_up: 2,
    scheduled: 1,
    none: 0,
  };

  for (const link of (linksRes.data ?? []) as ServiceSleepScheduleMonitorRecord[]) {
    const s = scheduleById.get(link.schedule_id);
    if (!s || (s.is_paused && s.lifecycle_state !== "resuming")) continue;

    let overlay: MonitorSleepOverlayState = "scheduled";
    if (s.lifecycle_state === "sleeping") {
      overlay = "sleeping";
    } else if (s.lifecycle_state === "resuming") {
      overlay = "resuming";
    } else if (s.lifecycle_state === "suspending") {
      overlay = "suspending";
    } else if (
      s.lifecycle_state === "warming_up" &&
      s.warmup_until &&
      Date.parse(s.warmup_until) > nowMs
    ) {
      overlay = "warming_up";
    }

    const existing = map.get(link.monitor_id);
    if (!existing || priority[overlay] > priority[existing.sleep_state]) {
      map.set(link.monitor_id, {
        sleep_state: overlay,
        sleep_schedule_id: s.id,
        sleep_schedule_name: s.name,
        sleep_resume_at:
          overlay === "sleeping" || overlay === "suspending" || overlay === "resuming"
            ? s.next_resume_at
            : null,
        warmup_until: overlay === "warming_up" ? s.warmup_until : null,
      });
    }
  }

  return map;
}

export function getDefaultCoordinatorSettings(): SleepCoordinatorSettingsRecord {
  return {
    id: "owner",
    max_concurrent_sleeping: SLEEP_DEFAULTS.MAX_CONCURRENT_SLEEPING,
    quiet_hours_start_minute: SLEEP_DEFAULTS.QUIET_HOURS_START_MINUTE,
    quiet_hours_end_minute: SLEEP_DEFAULTS.QUIET_HOURS_END_MINUTE,
    default_timezone: "UTC",
    default_warmup_grace_seconds: SLEEP_DEFAULTS.DEFAULT_WARMUP_GRACE_SECONDS,
    updated_at: new Date().toISOString(),
  };
}

/**
 * Loads complete Service Scheduling workspace data: global coordinator settings,
 * Render integration targets, configured sleep schedules, Render provider action
 * queue & status, 7-day timeline preview, conflict warnings, occurrence logs,
 * lifecycle audit history, and project/monitor targets.
 */
export async function getSchedulingOverviewData(): Promise<SchedulingOverviewData> {
  const admin = createSupabaseServiceClient();
  const nowMs = Date.now();
  const sevenDaysAgoIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
  const lookaheadEndMs = nowMs + 7 * 24 * 60 * 60 * 1000;
  const renderApiKeyConfigured = Boolean(getRenderApiKey());

  const [
    settingsRes,
    schedulesRes,
    sleepModeProbeRes,
    linksRes,
    occurrencesRes,
    eventsRes,
    projectsRes,
    monitorsRes,
    integrationsRes,
    providerActionsRes,
  ] = await Promise.all([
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
      .from("service_sleep_schedules")
      .select("sleep_mode")
      .limit(1),
    admin.from("service_sleep_schedule_monitors").select("*"),
    admin
      .from("service_sleep_occurrences")
      .select("*")
      .order("scheduled_start_at", { ascending: false })
      .limit(120),
    admin
      .from("service_sleep_lifecycle_events")
      .select("*")
      .order("occurred_at", { ascending: false })
      .limit(80),
    admin
      .from("projects")
      .select("*")
      .is("archived_at", null)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    admin
      .from("monitors")
      .select("*")
      .order("created_at", { ascending: true }),
    admin
      .from("deployment_integrations")
      .select("*")
      .eq("provider", "render")
      .order("created_at", { ascending: true }),
    admin
      .from("service_sleep_provider_actions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(80),
  ]);

  const migrationMissing =
    isMissingSleepSchemaError(settingsRes.error) ||
    isMissingSleepSchemaError(schedulesRes.error) ||
    isMissingSleepSchemaError(linksRes.error) ||
    isMissingSleepSchemaError(occurrencesRes.error) ||
    isMissingSleepSchemaError(eventsRes.error);

  const providerMigrationRequired =
    !migrationMissing &&
    (isMissingProviderQueueSchemaError(sleepModeProbeRes?.error) ||
      isMissingProviderQueueSchemaError(providerActionsRes?.error) ||
      isMissingProviderQueueSchemaError(schedulesRes.error));

  const projects = (projectsRes.data ?? []) as ProjectRecord[];
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  const monitors = (monitorsRes.data ?? []) as MonitorRecord[];
  const monitorMap = new Map(monitors.map((m) => [m.id, m]));

  const rawRenderIntegrations = (integrationsRes.data ??
    []) as DeploymentIntegrationRecord[];
  const renderIntegrationMap = new Map(
    rawRenderIntegrations.map((i) => [i.id, i])
  );

  const renderIntegrations = rawRenderIntegrations.map((i) => ({
    id: i.id,
    project_id: i.project_id,
    project_name: projectMap.get(i.project_id)?.name ?? "Unknown Project",
    display_label: i.display_label,
    provider_service_id: i.provider_project_id,
    provider_project_name: i.provider_project_name,
    default_environment: i.default_environment,
    is_active: i.is_active,
  }));

  const monitorsByProject = projects.map((p) => ({
    project_id: p.id,
    project_name: p.name,
    project_slug: p.slug,
    environment: p.environment ?? "production",
    monitors: monitors
      .filter((m) => m.project_id === p.id)
      .map((m) => ({
        id: m.id,
        name: m.name,
        type: m.type,
        display_target: formatSafeDisplayTarget(m.target_url),
        is_active: m.is_active,
      })),
  }));

  const defaultSettings = getDefaultCoordinatorSettings();

  if (migrationMissing) {
    return {
      coordinatorSettings: defaultSettings,
      renderApiKeyConfigured,
      renderIntegrations,
      schedules: [],
      previewOccurrences: [],
      conflictWarnings: [],
      recentOccurrences: [],
      providerActions: [],
      lifecycleEvents: [],
      monitorsByProject,
      stats: {
        totalSchedules: 0,
        enabledSchedules: 0,
        sleepingNow: 0,
        transitioningNow: 0,
        warmingUpNow: 0,
        pendingProviderActions: 0,
        failedProviderActions: 0,
        conflictsCount: 0,
        suppressedChecks7d: 0,
      },
      migrationRequired: true,
      providerMigrationRequired: false,
    };
  }

  const coordinatorSettings =
    (settingsRes.data as SleepCoordinatorSettingsRecord | null) ?? defaultSettings;
  const rawSchedules = (schedulesRes.data ?? []) as ServiceSleepScheduleRecord[];
  const rawLinks = (linksRes.data ?? []) as ServiceSleepScheduleMonitorRecord[];
  const rawOccurrences = (occurrencesRes.data ??
    []) as ServiceSleepOccurrenceRecord[];
  const rawEvents = (eventsRes.data ?? []) as ServiceSleepLifecycleEventRecord[];
  const rawProviderActions = providerMigrationRequired
    ? []
    : ((providerActionsRes.data ?? []) as ServiceSleepProviderActionRecord[]);

  const latestActionBySchedule = new Map<
    string,
    ServiceSleepProviderActionRecord
  >();
  for (const act of rawProviderActions) {
    if (act.schedule_id && !latestActionBySchedule.has(act.schedule_id)) {
      latestActionBySchedule.set(act.schedule_id, act);
    }
  }

  const monitorIdsBySchedule = new Map<string, string[]>();
  for (const link of rawLinks) {
    const list = monitorIdsBySchedule.get(link.schedule_id) ?? [];
    list.push(link.monitor_id);
    monitorIdsBySchedule.set(link.schedule_id, list);
  }

  const canceledKeysBySchedule = new Map<string, Set<string>>();
  for (const occ of rawOccurrences) {
    if (occ.status === "canceled") {
      const set = canceledKeysBySchedule.get(occ.schedule_id) ?? new Set();
      set.add(occ.idempotency_key);
      canceledKeysBySchedule.set(occ.schedule_id, set);
    }
  }

  const { warnings: conflictWarnings, conflictingWindowKeys } =
    detectScheduleConflicts(
      rawSchedules,
      coordinatorSettings.max_concurrent_sleeping,
      nowMs,
      lookaheadEndMs,
      canceledKeysBySchedule
    );

  const schedules: SleepScheduleWithContext[] = rawSchedules.map((s) => {
    const project = projectMap.get(s.project_id);
    const mIds = monitorIdsBySchedule.get(s.id) ?? [];
    const mList = mIds
      .map((id) => monitorMap.get(id))
      .filter((m): m is MonitorRecord => Boolean(m))
      .map((m) => ({
        id: m.id,
        name: m.name,
        type: m.type,
        display_target: formatSafeDisplayTarget(m.target_url),
        is_active: m.is_active,
      }));

    const canceledKeys = canceledKeysBySchedule.get(s.id);
    const { currentWindow, nextWindow } = getCurrentOrNextWindowForSchedule(
      s,
      nowMs,
      canceledKeys
    );

    const linkedIntegration = s.deployment_integration_id
      ? renderIntegrationMap.get(s.deployment_integration_id)
      : undefined;

    return {
      ...s,
      sleep_mode: s.sleep_mode ?? "passive",
      next_sleep_at: s.next_sleep_at ?? nextWindow?.startsAtIso ?? null,
      next_resume_at:
        s.lifecycle_state === "sleeping" || s.lifecycle_state === "suspending"
          ? (s.next_resume_at ?? currentWindow?.endsAtIso ?? null)
          : s.next_resume_at,
      project_name: project?.name ?? "Unknown Project",
      project_slug: project?.slug ?? "unknown",
      project_environment: project?.environment ?? "production",
      render_integration: linkedIntegration
        ? {
            id: linkedIntegration.id,
            display_label: linkedIntegration.display_label,
            provider_project_name: linkedIntegration.provider_project_name,
            provider_service_id: linkedIntegration.provider_project_id,
            default_environment: linkedIntegration.default_environment,
            is_active: linkedIntegration.is_active,
          }
        : null,
      latest_provider_action: latestActionBySchedule.get(s.id) ?? null,
      monitor_ids: mIds,
      monitors: mList,
    };
  });

  const previewOccurrences = buildSevenDayPreview(
    schedules.map((s) => ({
      ...s,
      monitor_count: s.monitors.length,
    })),
    canceledKeysBySchedule,
    conflictingWindowKeys,
    nowMs
  );

  const scheduleById = new Map(schedules.map((s) => [s.id, s]));

  const recentOccurrences: SleepOccurrenceWithContext[] = rawOccurrences
    .slice(0, 60)
    .map((occ) => {
      const s = scheduleById.get(occ.schedule_id);
      const p = projectMap.get(occ.project_id);
      return {
        ...occ,
        schedule_name: s?.name ?? "Deleted Schedule",
        project_name: s?.project_name ?? p?.name ?? "Unknown Project",
      };
    });

  const providerActions: SleepProviderActionWithContext[] = rawProviderActions
    .slice(0, 60)
    .map((act) => {
      const s = act.schedule_id ? scheduleById.get(act.schedule_id) : undefined;
      const p = projectMap.get(act.project_id);
      const di = act.deployment_integration_id
        ? renderIntegrationMap.get(act.deployment_integration_id)
        : undefined;
      return {
        ...act,
        schedule_name: s?.name ?? "Removed Schedule",
        project_name: s?.project_name ?? p?.name ?? "Project",
        integration_label: di?.display_label ?? null,
      };
    });

  const lifecycleEvents: SleepLifecycleEventWithContext[] = rawEvents.map(
    (ev) => {
      const s = ev.schedule_id ? scheduleById.get(ev.schedule_id) : undefined;
      const p = ev.project_id ? projectMap.get(ev.project_id) : undefined;
      return {
        ...ev,
        schedule_name: s?.name ?? "Schedule",
        project_name: s?.project_name ?? p?.name ?? "Project",
      };
    }
  );

  const suppressedChecks7d = rawOccurrences
    .filter((o) => o.scheduled_start_at >= sevenDaysAgoIso)
    .reduce((sum, o) => sum + (o.checks_suppressed_count ?? 0), 0);

  return {
    coordinatorSettings,
    renderApiKeyConfigured,
    renderIntegrations,
    schedules,
    previewOccurrences,
    conflictWarnings,
    recentOccurrences,
    providerActions,
    lifecycleEvents,
    monitorsByProject,
    stats: {
      totalSchedules: schedules.length,
      enabledSchedules: schedules.filter((s) => s.is_enabled && !s.is_paused)
        .length,
      sleepingNow: schedules.filter((s) => s.lifecycle_state === "sleeping")
        .length,
      transitioningNow: schedules.filter(
        (s) =>
          s.lifecycle_state === "suspending" ||
          s.lifecycle_state === "resuming"
      ).length,
      warmingUpNow: schedules.filter((s) => s.lifecycle_state === "warming_up")
        .length,
      pendingProviderActions: rawProviderActions.filter(
        (a) => a.status === "pending" || a.status === "awaiting_confirmation"
      ).length,
      failedProviderActions: rawProviderActions.filter(
        (a) => a.status === "failed"
      ).length,
      conflictsCount: conflictWarnings.length,
      suppressedChecks7d,
    },
    migrationRequired: false,
    providerMigrationRequired,
  };
}
