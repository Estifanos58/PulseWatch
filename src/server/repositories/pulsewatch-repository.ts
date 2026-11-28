import "server-only";
import type { AnalyticsWindowKey } from "@/lib/constants/monitoring";
import { formatSafeDisplayTarget } from "@/lib/formatting";
import { getAdminAlertEmail } from "@/server/env";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import {
  aggregateOverallStatus,
  aggregateProjectStatus,
} from "@/server/monitoring/aggregation";
import {
  buildEmptyWindowMetrics,
  calculateWindowMetrics,
  mapAnalyticsRpcRowToWindowMetrics,
  worstDataCompleteness,
  type AnalyticsRpcRow,
} from "@/server/monitoring/analytics";
import { getEffectiveMonitorStatus } from "@/server/monitoring/state-machine";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  IncidentRecord,
  MonitorCheckRecord,
  MonitorRecord,
  MonitoringRunRecord,
  NotificationOutboxRecord,
  NotificationSettingsRecord,
  ProjectRecord,
} from "@/types/database";
import type {
  DashboardSummary,
  EffectiveMonitorView,
  IncidentWithContext,
  MonitorDetailView,
  ProjectWithMonitors,
  PublicComponentStatus,
  PublicProjectStatus,
  PublicStatusResponse,
  WindowMetrics,
} from "@/types/domain";

const STUCK_SENDING_THRESHOLD_MS = 2 * 60 * 1000;

export class DatabaseOperationError extends Error {
  readonly operation: string;
  readonly code?: string;

  constructor(operation: string, message: string, code?: string) {
    super(`Database operation failed (${operation}): ${sanitizeErrorMessage(message)}`);
    this.name = "DatabaseOperationError";
    this.operation = operation;
    this.code = code;
  }
}

interface SupabaseErrorLike {
  message: string;
  code?: string;
}

/**
 * Throws a `DatabaseOperationError` whenever a Supabase read or RPC fails,
 * preventing database outages from silently degrading into empty dashboard data.
 */
export function assertQueryOk(
  error: SupabaseErrorLike | null | undefined,
  operation: string
): void {
  if (error) {
    throw new DatabaseOperationError(operation, error.message, error.code);
  }
}

function isNotFoundSingleError(error: SupabaseErrorLike | null | undefined): boolean {
  return Boolean(error && error.code === "PGRST116");
}

export function toEffectiveMonitorView(
  monitor: MonitorRecord,
  nowMs: number = Date.now()
): EffectiveMonitorView {
  const { effectiveStatus, isStale, staleAfterSeconds } =
    getEffectiveMonitorStatus(monitor, nowMs);
  return {
    ...monitor,
    effective_status: effectiveStatus,
    is_stale: isStale,
    stale_after_seconds: staleAfterSeconds,
    display_target: formatSafeDisplayTarget(monitor.target_url),
  };
}

/**
 * Queries complete PostgreSQL-side aggregated metrics for 24h, 7d, and 30d
 * windows via `get_monitor_window_analytics` — eliminating row truncation caps.
 */
async function fetchMonitorWindowMetricsMap(
  monitorIds: string[],
  nowIso: string
): Promise<Map<string, Record<AnalyticsWindowKey, WindowMetrics>>> {
  const map = new Map<string, Record<AnalyticsWindowKey, WindowMetrics>>();
  if (monitorIds.length === 0) return map;

  const admin = createSupabaseServiceClient();
  const { data, error } = await admin.rpc("get_monitor_window_analytics", {
    p_monitor_ids: monitorIds,
    p_now: nowIso,
  });

  assertQueryOk(error, "get_monitor_window_analytics");

  for (const row of (data ?? []) as AnalyticsRpcRow[]) {
    const metrics = mapAnalyticsRpcRowToWindowMetrics(row);
    const existing =
      map.get(row.monitor_id) ??
      ({} as Record<AnalyticsWindowKey, WindowMetrics>);
    existing[row.window_key] = metrics;
    map.set(row.monitor_id, existing);
  }

  return map;
}

export async function getDashboardSummary(options?: {
  includeArchived?: boolean;
}): Promise<DashboardSummary> {
  const admin = createSupabaseServiceClient();
  const nowMs = Date.now();
  const stuckBeforeIso = new Date(nowMs - STUCK_SENDING_THRESHOLD_MS).toISOString();

  let projectQuery = admin
    .from("projects")
    .select("*")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: false });

  if (!options?.includeArchived) {
    projectQuery = projectQuery.is("archived_at", null);
  }

  const [
    projectsRes,
    monitorsRes,
    openIncidentsRes,
    runsRes,
    outboxRes,
    pendingCountRes,
    failedCountRes,
    stuckCountRes,
  ] = await Promise.all([
    projectQuery,
    admin
      .from("monitors")
      .select("*")
      .order("created_at", { ascending: true }),
    admin
      .from("incidents")
      .select("*")
      .eq("state", "open")
      .order("detected_at", { ascending: false }),
    admin
      .from("monitoring_runs")
      .select("*")
      .eq("trigger_source", "cron")
      .order("started_at", { ascending: false })
      .limit(20),
    admin
      .from("notification_outbox")
      .select(
        "id, incident_id, delivery_status, event_type, channel, recipient, idempotency_key, attempt_count, next_attempt_at, sent_at, provider_message_id, last_error, payload, created_at, updated_at"
      )
      .order("created_at", { ascending: false })
      .limit(100),
    admin
      .from("notification_outbox")
      .select("*", { count: "exact", head: true })
      .eq("delivery_status", "pending"),
    admin
      .from("notification_outbox")
      .select("*", { count: "exact", head: true })
      .eq("delivery_status", "failed"),
    admin
      .from("notification_outbox")
      .select("*", { count: "exact", head: true })
      .eq("delivery_status", "sending")
      .lt("updated_at", stuckBeforeIso),
  ]);

  assertQueryOk(projectsRes.error, "dashboard:projects");
  assertQueryOk(monitorsRes.error, "dashboard:monitors");
  assertQueryOk(openIncidentsRes.error, "dashboard:open_incidents");
  assertQueryOk(runsRes.error, "dashboard:monitoring_runs");
  assertQueryOk(outboxRes.error, "dashboard:notification_outbox");
  assertQueryOk(pendingCountRes.error, "dashboard:outbox_pending_count");
  assertQueryOk(failedCountRes.error, "dashboard:outbox_failed_count");
  assertQueryOk(stuckCountRes.error, "dashboard:outbox_stuck_count");

  const projects = (projectsRes.data ?? []) as ProjectRecord[];
  const allMonitors = (monitorsRes.data ?? []) as MonitorRecord[];
  const openIncidentsRaw = (openIncidentsRes.data ?? []) as IncidentRecord[];
  const recentRuns = (runsRes.data ?? []) as MonitoringRunRecord[];
  const recentOutbox = (outboxRes.data ?? []) as NotificationOutboxRecord[];

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const monitorMap = new Map(allMonitors.map((m) => [m.id, m]));
  const openIncidentCountByMonitor = new Map<string, number>();

  for (const inc of openIncidentsRaw) {
    openIncidentCountByMonitor.set(
      inc.monitor_id,
      (openIncidentCountByMonitor.get(inc.monitor_id) ?? 0) + 1
    );
  }

  const outboxByIncident = new Map<string, NotificationOutboxRecord[]>();
  for (const item of recentOutbox) {
    const list = outboxByIncident.get(item.incident_id) ?? [];
    list.push(item);
    outboxByIncident.set(item.incident_id, list);
  }

  const pendingNotificationCount = pendingCountRes.count ?? 0;
  const failedNotificationCount = failedCountRes.count ?? 0;
  const stuckNotificationCount = stuckCountRes.count ?? 0;

  const monitorsByProject = new Map<string, EffectiveMonitorView[]>();
  const statusCounts = {
    operational: 0,
    degraded: 0,
    down: 0,
    unknown: 0,
  };
  let activeMonitors = 0;
  let pausedMonitors = 0;
  let staleMonitorCount = 0;

  for (const rawMonitor of allMonitors) {
    const project = projectMap.get(rawMonitor.project_id);
    if (!project) continue;

    const view = toEffectiveMonitorView(rawMonitor, nowMs);
    const list = monitorsByProject.get(rawMonitor.project_id) ?? [];
    list.push(view);
    monitorsByProject.set(rawMonitor.project_id, list);

    if (!project.archived_at) {
      if (view.is_active) {
        activeMonitors += 1;
        statusCounts[view.effective_status] += 1;
        if (view.is_stale) staleMonitorCount += 1;
      } else {
        pausedMonitors += 1;
      }
    }
  }

  const projectViews: ProjectWithMonitors[] = projects.map((project) => {
    const projectMonitors = monitorsByProject.get(project.id) ?? [];
    const aggregatedStatus = aggregateProjectStatus(projectMonitors);
    const activeCount = projectMonitors.filter((m) => m.is_active).length;

    let openIncidentCount = 0;
    let latestChecked: string | null = null;
    let latestSucceeded: string | null = null;

    for (const m of projectMonitors) {
      openIncidentCount += openIncidentCountByMonitor.get(m.id) ?? 0;
      if (
        m.last_checked_at &&
        (!latestChecked || m.last_checked_at > latestChecked)
      ) {
        latestChecked = m.last_checked_at;
      }
      if (
        m.last_succeeded_at &&
        (!latestSucceeded || m.last_succeeded_at > latestSucceeded)
      ) {
        latestSucceeded = m.last_succeeded_at;
      }
    }

    return {
      ...project,
      monitors: projectMonitors,
      aggregated_status: aggregatedStatus,
      active_monitor_count: activeCount,
      open_incident_count: openIncidentCount,
      last_checked_at: latestChecked,
      last_succeeded_at: latestSucceeded,
    };
  });

  const nonArchivedProjectStatuses = projectViews
    .filter((p) => !p.archived_at)
    .map((p) => p.aggregated_status);

  const openIncidents: IncidentWithContext[] = openIncidentsRaw
    .map((inc) => {
      const monitor = monitorMap.get(inc.monitor_id);
      const project = monitor ? projectMap.get(monitor.project_id) : undefined;
      if (!monitor || !project) return null;
      return {
        ...inc,
        monitor_name: monitor.name,
        monitor_type: monitor.type,
        project_id: project.id,
        project_name: project.name,
        project_slug: project.slug,
        notifications: outboxByIncident.get(inc.id) ?? [],
      };
    })
    .filter((v): v is IncidentWithContext => v !== null);

  const latestRun = recentRuns[0] ?? null;
  const lastSuccessfulRun =
    recentRuns.find((r) => r.status === "completed" || r.status === "partial") ??
    null;

  return {
    overallStatus: aggregateOverallStatus(nonArchivedProjectStatuses),
    totalProjects: projectViews.filter((p) => !p.archived_at).length,
    activeMonitors,
    pausedMonitors,
    statusCounts,
    staleMonitorCount,
    openIncidents,
    projects: projectViews,
    latestRun,
    lastSuccessfulRun,
    pendingNotificationCount,
    failedNotificationCount,
    stuckNotificationCount,
    generatedAt: new Date(nowMs).toISOString(),
  };
}

export async function getProjectDetailById(projectId: string): Promise<{
  project: ProjectWithMonitors;
  recentChecks: Array<MonitorCheckRecord & { monitor_name: string }>;
  incidents: IncidentWithContext[];
  metrics24hByMonitor: Record<string, WindowMetrics>;
} | null> {
  const admin = createSupabaseServiceClient();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: projectRaw, error } = await admin
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .single();

  if (isNotFoundSingleError(error)) return null;
  assertQueryOk(error, "project_detail:project");
  if (!projectRaw) return null;

  const project = projectRaw as ProjectRecord;

  const { data: monitorsRaw, error: monitorsError } = await admin
    .from("monitors")
    .select("*")
    .eq("project_id", project.id)
    .order("created_at", { ascending: true });

  assertQueryOk(monitorsError, "project_detail:monitors");

  const monitors = ((monitorsRaw ?? []) as MonitorRecord[]).map((m) =>
    toEffectiveMonitorView(m, nowMs)
  );
  const monitorIds = monitors.map((m) => m.id);
  const monitorMap = new Map(monitors.map((m) => [m.id, m]));

  let checks: MonitorCheckRecord[] = [];
  let incidentsRaw: IncidentRecord[] = [];
  let outboxRaw: NotificationOutboxRecord[] = [];
  let aggregatedMetricsMap = new Map<
    string,
    Record<AnalyticsWindowKey, WindowMetrics>
  >();

  if (monitorIds.length > 0) {
    const [checksRes, incRes, metricsMap] = await Promise.all([
      admin
        .from("monitor_checks")
        .select("*")
        .in("monitor_id", monitorIds)
        .order("completed_at", { ascending: false })
        .limit(60),
      admin
        .from("incidents")
        .select("*")
        .in("monitor_id", monitorIds)
        .order("detected_at", { ascending: false })
        .limit(50),
      fetchMonitorWindowMetricsMap(monitorIds, nowIso),
    ]);

    assertQueryOk(checksRes.error, "project_detail:recent_checks");
    assertQueryOk(incRes.error, "project_detail:incidents");

    checks = (checksRes.data ?? []) as MonitorCheckRecord[];
    incidentsRaw = (incRes.data ?? []) as IncidentRecord[];
    aggregatedMetricsMap = metricsMap;

    const incidentIds = incidentsRaw.map((i) => i.id);
    if (incidentIds.length > 0) {
      const outboxRes = await admin
        .from("notification_outbox")
        .select("*")
        .in("incident_id", incidentIds)
        .order("created_at", { ascending: false });
      assertQueryOk(outboxRes.error, "project_detail:outbox");
      outboxRaw = (outboxRes.data ?? []) as NotificationOutboxRecord[];
    }
  }

  const outboxByIncident = new Map<string, NotificationOutboxRecord[]>();
  for (const row of outboxRaw) {
    const list = outboxByIncident.get(row.incident_id) ?? [];
    list.push(row);
    outboxByIncident.set(row.incident_id, list);
  }

  const metrics24hByMonitor: Record<string, WindowMetrics> = {};
  for (const m of monitors) {
    metrics24hByMonitor[m.id] =
      aggregatedMetricsMap.get(m.id)?.["24h"] ??
      buildEmptyWindowMetrics({
        window: "24h",
        intervalSeconds: m.interval_seconds,
        monitorCreatedAt: m.created_at,
        nowMs,
      });
  }

  const openIncidentCount = incidentsRaw.filter((i) => i.state === "open").length;
  let lastChecked: string | null = null;
  let lastSucceeded: string | null = null;
  for (const m of monitors) {
    if (m.last_checked_at && (!lastChecked || m.last_checked_at > lastChecked)) {
      lastChecked = m.last_checked_at;
    }
    if (
      m.last_succeeded_at &&
      (!lastSucceeded || m.last_succeeded_at > lastSucceeded)
    ) {
      lastSucceeded = m.last_succeeded_at;
    }
  }

  const projectView: ProjectWithMonitors = {
    ...project,
    monitors,
    aggregated_status: aggregateProjectStatus(monitors),
    active_monitor_count: monitors.filter((m) => m.is_active).length,
    open_incident_count: openIncidentCount,
    last_checked_at: lastChecked,
    last_succeeded_at: lastSucceeded,
  };

  const recentChecks = checks.map((c) => ({
    ...c,
    monitor_name: monitorMap.get(c.monitor_id)?.name ?? "Monitor",
  }));

  const incidents: IncidentWithContext[] = incidentsRaw.map((inc) => {
    const m = monitorMap.get(inc.monitor_id);
    return {
      ...inc,
      monitor_name: m?.name ?? "Monitor",
      monitor_type: m?.type ?? "custom",
      project_id: project.id,
      project_name: project.name,
      project_slug: project.slug,
      notifications: outboxByIncident.get(inc.id) ?? [],
    };
  });

  return {
    project: projectView,
    recentChecks,
    incidents,
    metrics24hByMonitor,
  };
}

export async function getMonitorDetailById(
  monitorId: string
): Promise<MonitorDetailView | null> {
  const admin = createSupabaseServiceClient();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: monitorRaw, error } = await admin
    .from("monitors")
    .select("*")
    .eq("id", monitorId)
    .single();

  if (isNotFoundSingleError(error)) return null;
  assertQueryOk(error, "monitor_detail:monitor");
  if (!monitorRaw) return null;

  const monitor = toEffectiveMonitorView(monitorRaw as MonitorRecord, nowMs);

  const [projectRes, checksRes, incidentsRes, metricsMap] = await Promise.all([
    admin.from("projects").select("*").eq("id", monitor.project_id).single(),
    admin
      .from("monitor_checks")
      .select("*")
      .eq("monitor_id", monitor.id)
      .order("completed_at", { ascending: false })
      .limit(150),
    admin
      .from("incidents")
      .select("*")
      .eq("monitor_id", monitor.id)
      .order("detected_at", { ascending: false })
      .limit(50),
    fetchMonitorWindowMetricsMap([monitor.id], nowIso),
  ]);

  if (isNotFoundSingleError(projectRes.error)) return null;
  assertQueryOk(projectRes.error, "monitor_detail:project");
  assertQueryOk(checksRes.error, "monitor_detail:recent_checks");
  assertQueryOk(incidentsRes.error, "monitor_detail:incidents");

  if (!projectRes.data) return null;
  const project = projectRes.data as ProjectRecord;
  const checks = (checksRes.data ?? []) as MonitorCheckRecord[];
  const incidentsRaw = (incidentsRes.data ?? []) as IncidentRecord[];

  let outboxRaw: NotificationOutboxRecord[] = [];
  if (incidentsRaw.length > 0) {
    const outboxRes = await admin
      .from("notification_outbox")
      .select("*")
      .in(
        "incident_id",
        incidentsRaw.map((i) => i.id)
      )
      .order("created_at", { ascending: false });
    assertQueryOk(outboxRes.error, "monitor_detail:outbox");
    outboxRaw = (outboxRes.data ?? []) as NotificationOutboxRecord[];
  }

  const outboxByIncident = new Map<string, NotificationOutboxRecord[]>();
  for (const row of outboxRaw) {
    const list = outboxByIncident.get(row.incident_id) ?? [];
    list.push(row);
    outboxByIncident.set(row.incident_id, list);
  }

  const monitorAgg = metricsMap.get(monitor.id);
  const windows: AnalyticsWindowKey[] = ["24h", "7d", "30d"];
  const metricsByWindow = {} as Record<AnalyticsWindowKey, WindowMetrics>;
  for (const w of windows) {
    metricsByWindow[w] =
      monitorAgg?.[w] ??
      buildEmptyWindowMetrics({
        window: w,
        intervalSeconds: monitor.interval_seconds,
        monitorCreatedAt: monitor.created_at,
        nowMs,
      });
  }

  const incidents: IncidentWithContext[] = incidentsRaw.map((inc) => ({
    ...inc,
    monitor_name: monitor.name,
    monitor_type: monitor.type,
    project_id: project.id,
    project_name: project.name,
    project_slug: project.slug,
    notifications: outboxByIncident.get(inc.id) ?? [],
  }));

  return {
    project,
    monitor,
    metricsByWindow,
    recentChecks: checks,
    incidents,
  };
}

export async function listIncidentsWithContext(
  limit: number = 100
): Promise<IncidentWithContext[]> {
  const admin = createSupabaseServiceClient();

  const { data: incidentsRaw, error: incError } = await admin
    .from("incidents")
    .select("*")
    .order("detected_at", { ascending: false })
    .limit(limit);

  assertQueryOk(incError, "incidents:list");

  const incidents = (incidentsRaw ?? []) as IncidentRecord[];
  if (incidents.length === 0) return [];

  const monitorIds = Array.from(new Set(incidents.map((i) => i.monitor_id)));
  const incidentIds = incidents.map((i) => i.id);

  const [monitorsRes, outboxRes] = await Promise.all([
    admin.from("monitors").select("*").in("id", monitorIds),
    admin
      .from("notification_outbox")
      .select("*")
      .in("incident_id", incidentIds)
      .order("created_at", { ascending: false }),
  ]);

  assertQueryOk(monitorsRes.error, "incidents:monitors");
  assertQueryOk(outboxRes.error, "incidents:outbox");

  const monitors = (monitorsRes.data ?? []) as MonitorRecord[];
  const projectIds = Array.from(new Set(monitors.map((m) => m.project_id)));
  const projectsRes =
    projectIds.length > 0
      ? await admin.from("projects").select("*").in("id", projectIds)
      : { data: [], error: null };

  assertQueryOk(projectsRes.error, "incidents:projects");

  const projects = (projectsRes.data ?? []) as ProjectRecord[];
  const monitorMap = new Map(monitors.map((m) => [m.id, m]));
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const outboxByIncident = new Map<string, NotificationOutboxRecord[]>();

  for (const row of (outboxRes.data ?? []) as NotificationOutboxRecord[]) {
    const list = outboxByIncident.get(row.incident_id) ?? [];
    list.push(row);
    outboxByIncident.set(row.incident_id, list);
  }

  return incidents
    .map((inc) => {
      const m = monitorMap.get(inc.monitor_id);
      const p = m ? projectMap.get(m.project_id) : undefined;
      if (!m || !p) return null;
      return {
        ...inc,
        monitor_name: m.name,
        monitor_type: m.type,
        project_id: p.id,
        project_name: p.name,
        project_slug: p.slug,
        notifications: outboxByIncident.get(inc.id) ?? [],
      };
    })
    .filter((v): v is IncidentWithContext => v !== null);
}

export async function getIncidentDetailById(
  incidentId: string
): Promise<IncidentWithContext | null> {
  const admin = createSupabaseServiceClient();
  const { data: incRaw, error } = await admin
    .from("incidents")
    .select("*")
    .eq("id", incidentId)
    .single();

  if (isNotFoundSingleError(error)) return null;
  assertQueryOk(error, "incident_detail:incident");
  if (!incRaw) return null;

  const inc = incRaw as IncidentRecord;

  const [monitorRes, outboxRes] = await Promise.all([
    admin.from("monitors").select("*").eq("id", inc.monitor_id).single(),
    admin
      .from("notification_outbox")
      .select("*")
      .eq("incident_id", inc.id)
      .order("created_at", { ascending: false }),
  ]);

  if (isNotFoundSingleError(monitorRes.error)) return null;
  assertQueryOk(monitorRes.error, "incident_detail:monitor");
  assertQueryOk(outboxRes.error, "incident_detail:outbox");

  if (!monitorRes.data) return null;
  const monitor = monitorRes.data as MonitorRecord;
  const { data: projectRaw, error: projectError } = await admin
    .from("projects")
    .select("*")
    .eq("id", monitor.project_id)
    .single();

  if (isNotFoundSingleError(projectError)) return null;
  assertQueryOk(projectError, "incident_detail:project");
  if (!projectRaw) return null;
  const project = projectRaw as ProjectRecord;

  return {
    ...inc,
    monitor_name: monitor.name,
    monitor_type: monitor.type,
    project_id: project.id,
    project_name: project.name,
    project_slug: project.slug,
    notifications: (outboxRes.data ?? []) as NotificationOutboxRecord[],
  };
}

export async function getNotificationSettings(): Promise<NotificationSettingsRecord> {
  const admin = createSupabaseServiceClient();
  const { data, error } = await admin
    .from("notification_settings")
    .select("*")
    .eq("id", "owner")
    .maybeSingle();

  assertQueryOk(error, "notification_settings:get");

  if (data) {
    return data as NotificationSettingsRecord;
  }

  return {
    id: "owner",
    alert_email: getAdminAlertEmail() ?? "",
    notify_on_incident_open: true,
    notify_on_incident_resolved: true,
    last_test_email_at: null,
    last_test_email_status: null,
    last_test_email_message_id: null,
    updated_at: new Date().toISOString(),
  };
}

export async function getRecentMonitoringRuns(
  limit: number = 15
): Promise<MonitoringRunRecord[]> {
  const admin = createSupabaseServiceClient();
  const { data, error } = await admin
    .from("monitoring_runs")
    .select("*")
    .order("started_at", { ascending: false })
    .limit(limit);

  assertQueryOk(error, "monitoring_runs:recent");
  return (data ?? []) as MonitoringRunRecord[];
}

function averageNullable(values: Array<number | null>, decimals: number): number | null {
  const valid = values.filter((v): v is number => v !== null);
  if (valid.length === 0) return null;
  const avg = valid.reduce((sum, v) => sum + v, 0) / valid.length;
  return decimals === 0 ? Math.round(avg) : Number(avg.toFixed(decimals));
}

/**
 * Pure builder for the sanitized Public Status API (v1) payload.
 * Accepts either PostgreSQL pre-aggregated `metricsByMonitor` OR raw `checks30d`
 * (for deterministic unit/contract tests). Always includes monitoring coverage
 * and `dataCompleteness` so incomplete windows are never misrepresented as
 * trustworthy 100% uptime.
 */
export function buildSanitizedPublicStatusPayload(params: {
  projects: ProjectRecord[];
  monitors: MonitorRecord[];
  checks30d?: Pick<
    MonitorCheckRecord,
    "monitor_id" | "outcome" | "response_time_ms" | "completed_at"
  >[];
  metricsByMonitor?: Map<string, Record<AnalyticsWindowKey, WindowMetrics>>;
  nowMs?: number;
}): PublicStatusResponse {
  const nowMs = params.nowMs ?? Date.now();
  const checksByMonitor = new Map<
    string,
    Pick<MonitorCheckRecord, "outcome" | "response_time_ms" | "completed_at">[]
  >();

  if (params.checks30d) {
    for (const check of params.checks30d) {
      const list = checksByMonitor.get(check.monitor_id) ?? [];
      list.push(check);
      checksByMonitor.set(check.monitor_id, list);
    }
  }

  // Strictly filter to explicitly published, non-archived projects
  const publicProjects = params.projects
    .filter((p) => p.is_public && !p.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

  const renderedProjects: PublicProjectStatus[] = publicProjects.map((project) => {
    // Strictly filter to active, explicitly published components
    const projectMonitors = params.monitors.filter(
      (m) => m.project_id === project.id && m.is_active && m.is_public
    );

    const components: PublicComponentStatus[] = projectMonitors.map((m) => {
      const { effectiveStatus } = getEffectiveMonitorStatus(m, nowMs);
      const precomputed = params.metricsByMonitor?.get(m.id);
      const monitorChecks = checksByMonitor.get(m.id) ?? [];

      const m24h =
        precomputed?.["24h"] ??
        calculateWindowMetrics({
          window: "24h",
          checks: monitorChecks,
          intervalSeconds: m.interval_seconds,
          monitorCreatedAt: m.created_at,
          nowMs,
        });

      const m30d =
        precomputed?.["30d"] ??
        calculateWindowMetrics({
          window: "30d",
          checks: monitorChecks,
          intervalSeconds: m.interval_seconds,
          monitorCreatedAt: m.created_at,
          nowMs,
        });

      const componentCompleteness = worstDataCompleteness([
        m24h.dataCompleteness,
        m30d.dataCompleteness,
      ]);

      return {
        name: m.name,
        type: m.type,
        status: effectiveStatus,
        uptime24hPercent: m24h.availabilityPercent,
        coverage24hPercent: m24h.coveragePercent,
        uptime30dPercent: m30d.availabilityPercent,
        coverage30dPercent: m30d.coveragePercent,
        dataCompleteness: componentCompleteness,
        averageLatencyMs: m24h.averageResponseTimeMs,
        lastCheckedAt: m.last_checked_at,
      };
    });

    const projectStatus = aggregateProjectStatus(
      components.map((c) => ({ is_active: true, effective_status: c.status }))
    );

    const projectCompleteness = worstDataCompleteness(
      components.map((c) => c.dataCompleteness)
    );

    return {
      slug: project.slug,
      name: project.name,
      status: projectStatus,
      uptime24hPercent: averageNullable(
        components.map((c) => c.uptime24hPercent),
        2
      ),
      coverage24hPercent: averageNullable(
        components.map((c) => c.coverage24hPercent),
        2
      ),
      uptime30dPercent: averageNullable(
        components.map((c) => c.uptime30dPercent),
        2
      ),
      coverage30dPercent: averageNullable(
        components.map((c) => c.coverage30dPercent),
        2
      ),
      dataCompleteness: projectCompleteness,
      averageLatencyMs: averageNullable(
        components.map((c) => c.averageLatencyMs),
        0
      ),
      components,
    };
  });

  return {
    version: "v1",
    generatedAt: new Date(nowMs).toISOString(),
    overallStatus: aggregateOverallStatus(renderedProjects.map((p) => p.status)),
    projects: renderedProjects,
  };
}

export async function getPublicStatusPayload(): Promise<PublicStatusResponse> {
  const admin = createSupabaseServiceClient();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: projectsRaw, error: projectsError } = await admin
    .from("projects")
    .select("*")
    .eq("is_public", true)
    .is("archived_at", null)
    .order("sort_order", { ascending: true });

  assertQueryOk(projectsError, "public_status:projects");

  const projects = (projectsRaw ?? []) as ProjectRecord[];
  const projectIds = projects.map((p) => p.id);

  if (projectIds.length === 0) {
    return buildSanitizedPublicStatusPayload({
      projects: [],
      monitors: [],
      nowMs,
    });
  }

  const { data: monitorsRaw, error: monitorsError } = await admin
    .from("monitors")
    .select("*")
    .in("project_id", projectIds)
    .eq("is_active", true)
    .eq("is_public", true);

  assertQueryOk(monitorsError, "public_status:monitors");

  const monitors = (monitorsRaw ?? []) as MonitorRecord[];
  const monitorIds = monitors.map((m) => m.id);

  // Aggregate complete 24h & 30d windows directly in PostgreSQL (no 10,000-row cap)
  const metricsByMonitor = await fetchMonitorWindowMetricsMap(monitorIds, nowIso);

  return buildSanitizedPublicStatusPayload({
    projects,
    monitors,
    metricsByMonitor,
    nowMs,
  });
}
