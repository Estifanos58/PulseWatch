import "server-only";
import { SLEEP_DEFAULTS } from "@/lib/constants/monitoring";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { detectScheduleConflicts } from "@/server/scheduling/coordinator";
import {
  buildSevenDayPreview,
  getCurrentOrNextWindowForSchedule,
} from "@/server/scheduling/recurrence";
import { formatSafeDisplayTarget } from "@/lib/formatting";
import type {
  DeploymentIntegrationRecord,
  MonitorRecord,
  ProjectRecord,
  ServiceSleepLifecycleEventRecord,
  ServiceSleepOccurrenceRecord,
  ServiceSleepScheduleMonitorRecord,
  ServiceSleepScheduleRecord,
  SleepCoordinatorSettingsRecord,
} from "@/types/database";
import type {
  MonitorSleepOverlayState,
  SchedulingOverviewData,
  SleepLifecycleEventWithContext,
  SleepOccurrenceWithContext,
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
 * Loads active sleep / warm-up / scheduled overlay metadata per monitor ID so
 * dashboard, project detail, monitor detail, and public status views accurately
 * distinguish intentional scheduled sleep from outages or stale monitoring.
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
    sleeping: 3,
    warming_up: 2,
    scheduled: 1,
    none: 0,
  };

  for (const link of (linksRes.data ?? []) as ServiceSleepScheduleMonitorRecord[]) {
    const s = scheduleById.get(link.schedule_id);
    if (!s || s.is_paused) continue;

    let overlay: MonitorSleepOverlayState = "scheduled";
    if (s.lifecycle_state === "sleeping") {
      overlay = "sleeping";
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
        sleep_resume_at: overlay === "sleeping" ? s.next_resume_at : null,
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
 * configured Render service schedules, 7-day timeline preview, conflict warnings,
 * occurrence logs, lifecycle audit history, and Render integration candidates.
 */
export async function getSchedulingOverviewData(): Promise<SchedulingOverviewData> {
  const admin = createSupabaseServiceClient();
  const nowMs = Date.now();
  const sevenDaysAgoIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
  const lookaheadEndMs = nowMs + 7 * 24 * 60 * 60 * 1000;

  const [
    settingsRes,
    schedulesRes,
    linksRes,
    occurrencesRes,
    eventsRes,
    integrationsRes,
    projectsRes,
    monitorsRes,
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
      .from("service_sleep_schedule_monitors")
      .select("*"),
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
      .from("deployment_integrations")
      .select("*")
      .eq("provider", "render")
      .order("created_at", { ascending: false }),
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
  ]);

  const migrationMissing =
    isMissingSleepSchemaError(settingsRes.error) ||
    isMissingSleepSchemaError(schedulesRes.error) ||
    isMissingSleepSchemaError(linksRes.error) ||
    isMissingSleepSchemaError(occurrencesRes.error) ||
    isMissingSleepSchemaError(eventsRes.error);

  const projects = (projectsRes.data ?? []) as ProjectRecord[];
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  const monitors = (monitorsRes.data ?? []) as MonitorRecord[];
  const monitorMap = new Map(monitors.map((m) => [m.id, m]));

  const renderIntegrationsRaw = integrationsRes.error
    ? []
    : ((integrationsRes.data ?? []) as DeploymentIntegrationRecord[]);
  const renderIntegrations = renderIntegrationsRaw
    .map((int) => {
      const p = projectMap.get(int.project_id);
      if (!p) return null;
      return {
        ...int,
        project_name: p.name,
        project_slug: p.slug,
      };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);
  const integrationMap = new Map(renderIntegrations.map((i) => [i.id, i]));

  const monitorsByProject = projects.map((p) => ({
    project_id: p.id,
    project_name: p.name,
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
      schedules: [],
      previewOccurrences: [],
      conflictWarnings: [],
      recentOccurrences: [],
      lifecycleEvents: [],
      renderIntegrations,
      monitorsByProject,
      stats: {
        totalSchedules: 0,
        enabledSchedules: 0,
        sleepingNow: 0,
        warmingUpNow: 0,
        conflictsCount: 0,
        suppressedChecks7d: 0,
      },
      migrationRequired: true,
    };
  }

  const coordinatorSettings =
    (settingsRes.data as SleepCoordinatorSettingsRecord | null) ??
    defaultSettings;
  const rawSchedules = (schedulesRes.data ?? []) as ServiceSleepScheduleRecord[];
  const rawLinks = (linksRes.data ?? []) as ServiceSleepScheduleMonitorRecord[];
  const rawOccurrences = (occurrencesRes.data ?? []) as ServiceSleepOccurrenceRecord[];
  const rawEvents = (eventsRes.data ?? []) as ServiceSleepLifecycleEventRecord[];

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
    const integration = integrationMap.get(s.deployment_integration_id);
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

    return {
      ...s,
      next_sleep_at: s.next_sleep_at ?? nextWindow?.startsAtIso ?? null,
      next_resume_at:
        s.lifecycle_state === "sleeping"
          ? (s.next_resume_at ?? currentWindow?.endsAtIso ?? null)
          : s.next_resume_at,
      project_name: project?.name ?? "Unknown Project",
      project_slug: project?.slug ?? "unknown",
      integration_label: integration?.display_label ?? "Render Service",
      provider_service_id: integration?.provider_project_id ?? "render",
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
      return {
        ...occ,
        schedule_name: s?.name ?? "Deleted Schedule",
        integration_label: s?.integration_label ?? "Render Service",
      };
    });

  const lifecycleEvents: SleepLifecycleEventWithContext[] = rawEvents.map(
    (ev) => {
      const s = ev.schedule_id ? scheduleById.get(ev.schedule_id) : undefined;
      return {
        ...ev,
        schedule_name: s?.name ?? "Schedule",
        integration_label: s?.integration_label ?? "Render Service",
      };
    }
  );

  const suppressedChecks7d = rawOccurrences
    .filter((o) => o.scheduled_start_at >= sevenDaysAgoIso)
    .reduce((sum, o) => sum + (o.checks_suppressed_count ?? 0), 0);

  return {
    coordinatorSettings,
    schedules,
    previewOccurrences,
    conflictWarnings,
    recentOccurrences,
    lifecycleEvents,
    renderIntegrations,
    monitorsByProject,
    stats: {
      totalSchedules: schedules.length,
      enabledSchedules: schedules.filter((s) => s.is_enabled && !s.is_paused).length,
      sleepingNow: schedules.filter((s) => s.lifecycle_state === "sleeping").length,
      warmingUpNow: schedules.filter((s) => s.lifecycle_state === "warming_up").length,
      conflictsCount: conflictWarnings.length,
      suppressedChecks7d,
    },
    migrationRequired: false,
  };
}
