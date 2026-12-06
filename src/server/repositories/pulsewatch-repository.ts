import "server-only";
import type {
  AnalyticsWindowKey,
  DeploymentEnvironment,
  DeploymentProvider,
  DeploymentStatus,
} from "@/lib/constants/monitoring";
import { formatSafeDisplayTarget } from "@/lib/formatting";
import { getAdminAlertEmail } from "@/server/env";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { correlateDeploymentsWithIncident } from "@/server/deployments/normalize";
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
import {
  loadMonitorSleepContextMap,
  type MonitorSleepContext,
} from "@/server/scheduling/repository";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  DeploymentIntegrationRecord,
  DeploymentRecord,
  IncidentRecord,
  MaintenanceWindowRecord,
  MonitorCheckRecord,
  MonitorRecord,
  MonitoringRunRecord,
  NotificationOutboxRecord,
  NotificationSettingsRecord,
  ProjectRecord,
} from "@/types/database";
import type {
  DashboardSummary,
  DeploymentIntegrationWithProject,
  DeploymentWithContext,
  DeploymentsOverviewData,
  EffectiveMonitorView,
  IncidentWithContext,
  MaintenanceWindowWithContext,
  MonitorDetailView,
  MonitorSleepOverlayState,
  ProjectWithMonitors,
  PublicComponentStatus,
  PublicProjectStatus,
  PublicStatusResponse,
  StaleMonitorAlert,
  WindowMetrics,
} from "@/types/domain";

const STUCK_SENDING_THRESHOLD_MS = 2 * 60 * 1000;

export class DatabaseOperationError extends Error {
  readonly operation: string;
  readonly code?: string;

  constructor(operation: string, message: string, code?: string) {
    super(
      `Database operation failed (${operation}): ${sanitizeErrorMessage(message)}`
    );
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

function isNotFoundSingleError(
  error: SupabaseErrorLike | null | undefined
): boolean {
  return Boolean(error && error.code === "PGRST116");
}

export function isMissingSchemaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown };
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const message =
    typeof candidate.message === "string" ? candidate.message : "";
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /Could not find the table .* in the schema cache|relation .* does not exist/i.test(
      message
    )
  );
}

function isMissingMigrationRelationError(
  error: SupabaseErrorLike | null | undefined
): boolean {
  if (!error) return false;
  return (
    isMissingSchemaError(error) ||
    /does not exist|Could not find the table/i.test(error.message)
  );
}

export function computeMaintenanceWindowState(
  window: Pick<MaintenanceWindowRecord, "starts_at" | "ends_at" | "canceled_at">,
  nowMs: number = Date.now()
): MaintenanceWindowWithContext["state"] {
  if (window.canceled_at) return "canceled";
  const startMs = Date.parse(window.starts_at);
  const endMs = Date.parse(window.ends_at);
  if (nowMs >= startMs && nowMs < endMs) return "active";
  if (nowMs < startMs) return "scheduled";
  return "completed";
}

export function isMonitorCoveredByMaintenance(
  monitor: Pick<MonitorRecord, "id" | "project_id">,
  activeWindows: MaintenanceWindowRecord[],
  nowMs: number = Date.now()
): boolean {
  return activeWindows.some((mw) => {
    if (mw.project_id !== monitor.project_id) return false;
    if (computeMaintenanceWindowState(mw, nowMs) !== "active") return false;
    if (mw.scope === "project") return true;
    return Array.isArray(mw.monitor_ids) && mw.monitor_ids.includes(monitor.id);
  });
}

export function toEffectiveMonitorView(
  monitor: MonitorRecord,
  nowMs: number = Date.now(),
  inMaintenance: boolean = false,
  sleepContext?: MonitorSleepContext
): EffectiveMonitorView {
  const sleepState: MonitorSleepOverlayState =
    sleepContext?.sleep_state ?? "none";
  const { effectiveStatus, isStale, staleAfterSeconds } =
    getEffectiveMonitorStatus(monitor, nowMs, sleepState);
  return {
    ...monitor,
    effective_status: effectiveStatus,
    is_stale: isStale,
    stale_after_seconds: staleAfterSeconds,
    display_target: formatSafeDisplayTarget(monitor.target_url),
    in_maintenance: inMaintenance,
    sleep_state: sleepState,
    sleep_schedule_id: sleepContext?.sleep_schedule_id ?? null,
    sleep_schedule_name: sleepContext?.sleep_schedule_name ?? null,
    sleep_resume_at: sleepContext?.sleep_resume_at ?? null,
    warmup_until: sleepContext?.warmup_until ?? null,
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
  const nowIso = new Date(nowMs).toISOString();
  const stuckBeforeIso = new Date(
    nowMs - STUCK_SENDING_THRESHOLD_MS
  ).toISOString();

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
    deploymentsRes,
    maintenanceRes,
    sleepContextMap,
    sleepCountRes,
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
    admin
      .from("deployments")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(80),
    admin
      .from("maintenance_windows")
      .select("*")
      .is("canceled_at", null)
      .gte("ends_at", nowIso)
      .order("starts_at", { ascending: true })
      .limit(50),
    loadMonitorSleepContextMap(nowMs),
    admin
      .from("service_sleep_schedules")
      .select("*", { count: "exact", head: true })
      .eq("is_enabled", true)
      .eq("is_paused", false),
  ]);

  assertQueryOk(projectsRes.error, "dashboard:projects");
  assertQueryOk(monitorsRes.error, "dashboard:monitors");
  assertQueryOk(openIncidentsRes.error, "dashboard:open_incidents");
  assertQueryOk(runsRes.error, "dashboard:monitoring_runs");
  assertQueryOk(outboxRes.error, "dashboard:notification_outbox");
  assertQueryOk(pendingCountRes.error, "dashboard:outbox_pending_count");
  assertQueryOk(failedCountRes.error, "dashboard:outbox_failed_count");
  assertQueryOk(stuckCountRes.error, "dashboard:outbox_stuck_count");

  // Gracefully allow Migration 0004/0005 tables to be absent before migration runs
  if (deploymentsRes.error && !isMissingMigrationRelationError(deploymentsRes.error)) {
    assertQueryOk(deploymentsRes.error, "dashboard:deployments");
  }
  if (
    maintenanceRes.error &&
    !isMissingMigrationRelationError(maintenanceRes.error)
  ) {
    assertQueryOk(maintenanceRes.error, "dashboard:maintenance_windows");
  }
  const activeSleepSchedules = sleepCountRes.error ? 0 : (sleepCountRes.count ?? 0);

  const projects = (projectsRes.data ?? []) as ProjectRecord[];
  const allMonitors = (monitorsRes.data ?? []) as MonitorRecord[];
  const openIncidentsRaw = (openIncidentsRes.data ?? []) as IncidentRecord[];
  const recentRuns = (runsRes.data ?? []) as MonitoringRunRecord[];
  const recentOutbox = (outboxRes.data ?? []) as NotificationOutboxRecord[];
  const recentDeployments = deploymentsRes.error
    ? []
    : ((deploymentsRes.data ?? []) as DeploymentRecord[]);
  const upcomingMaintenance = maintenanceRes.error
    ? []
    : ((maintenanceRes.data ?? []) as MaintenanceWindowRecord[]);

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const monitorMap = new Map(allMonitors.map((m) => [m.id, m]));
  const openIncidentCountByMonitor = new Map<string, number>();

  for (const inc of openIncidentsRaw) {
    openIncidentCountByMonitor.set(
      inc.monitor_id,
      (openIncidentCountByMonitor.get(inc.monitor_id) ?? 0) + 1
    );
  }

  const latestDeploymentByProject = new Map<string, DeploymentRecord>();
  for (const dep of recentDeployments) {
    if (!latestDeploymentByProject.has(dep.project_id)) {
      latestDeploymentByProject.set(dep.project_id, dep);
    }
  }

  const activeMaintenanceRaw = upcomingMaintenance.filter(
    (mw) => computeMaintenanceWindowState(mw, nowMs) === "active"
  );

  const activeMaintenanceWindows: MaintenanceWindowWithContext[] =
    activeMaintenanceRaw
      .map((mw) => {
        const project = projectMap.get(mw.project_id);
        if (!project) return null;
        const monitorNames = (mw.monitor_ids ?? [])
          .map((id) => monitorMap.get(id)?.name)
          .filter((name): name is string => Boolean(name));
        return {
          ...mw,
          project_name: project.name,
          project_slug: project.slug,
          monitor_names: monitorNames,
          state: "active" as MaintenanceWindowWithContext["state"],
        };
      })
      .filter((w): w is MaintenanceWindowWithContext => w !== null);

  const outboxByIncident = new Map<string, NotificationOutboxRecord[]>();
  for (const item of recentOutbox) {
    if (!item.incident_id) continue;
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
  let sleepingMonitors = 0;
  let warmingUpMonitors = 0;
  let staleMonitorCount = 0;
  const staleMonitors: StaleMonitorAlert[] = [];

  for (const rawMonitor of allMonitors) {
    const project = projectMap.get(rawMonitor.project_id);
    if (!project) continue;

    const inMaintenance = isMonitorCoveredByMaintenance(
      rawMonitor,
      activeMaintenanceRaw,
      nowMs
    );
    const view = toEffectiveMonitorView(
      rawMonitor,
      nowMs,
      inMaintenance,
      sleepContextMap.get(rawMonitor.id)
    );
    const list = monitorsByProject.get(rawMonitor.project_id) ?? [];
    list.push(view);
    monitorsByProject.set(rawMonitor.project_id, list);

    if (!project.archived_at) {
      if (view.is_active) {
        activeMonitors += 1;
        statusCounts[view.effective_status] += 1;
        if (view.sleep_state === "sleeping") {
          sleepingMonitors += 1;
        } else if (view.sleep_state === "warming_up") {
          warmingUpMonitors += 1;
        }
        if (view.is_stale) {
          staleMonitorCount += 1;
          staleMonitors.push({
            id: view.id,
            project_id: project.id,
            project_name: project.name,
            name: view.name,
            last_checked_at: view.last_checked_at,
            interval_seconds: view.interval_seconds,
          });
        }
      } else {
        pausedMonitors += 1;
      }
    }
  }

  const projectViews: ProjectWithMonitors[] = projects.map((project) => {
    const projectMonitors = monitorsByProject.get(project.id) ?? [];
    const aggregatedStatus = aggregateProjectStatus(projectMonitors);
    const activeCount = projectMonitors.filter((m) => m.is_active).length;
    const sleepingCount = projectMonitors.filter(
      (m) => m.is_active && m.sleep_state === "sleeping"
    ).length;
    const warmingCount = projectMonitors.filter(
      (m) => m.is_active && m.sleep_state === "warming_up"
    ).length;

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

    const activeMaintCount = activeMaintenanceRaw.filter(
      (mw) => mw.project_id === project.id
    ).length;

    return {
      ...project,
      monitors: projectMonitors,
      aggregated_status: aggregatedStatus,
      active_monitor_count: activeCount,
      open_incident_count: openIncidentCount,
      last_checked_at: latestChecked,
      last_succeeded_at: latestSucceeded,
      active_maintenance_count: activeMaintCount,
      sleeping_monitor_count: sleepingCount,
      warming_up_monitor_count: warmingCount,
      latest_deployment: latestDeploymentByProject.get(project.id) ?? null,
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
  const recentEngineErrors = recentRuns
    .filter((r) => r.status === "failed" || r.status === "partial")
    .slice(0, 5);

  return {
    overallStatus: aggregateOverallStatus(nonArchivedProjectStatuses),
    totalProjects: projectViews.filter((p) => !p.archived_at).length,
    activeMonitors,
    pausedMonitors,
    sleepingMonitors,
    warmingUpMonitors,
    activeSleepSchedules,
    statusCounts,
    staleMonitorCount,
    staleMonitors,
    openIncidents,
    projects: projectViews,
    latestRun,
    lastSuccessfulRun,
    recentEngineErrors,
    activeMaintenanceWindows,
    pendingNotificationCount,
    failedNotificationCount,
    stuckNotificationCount,
    generatedAt: nowIso,
  };
}

export async function getProjectDetailById(projectId: string): Promise<{
  project: ProjectWithMonitors;
  recentChecks: Array<MonitorCheckRecord & { monitor_name: string }>;
  incidents: IncidentWithContext[];
  metrics24hByMonitor: Record<string, WindowMetrics>;
  deployments: DeploymentWithContext[];
  deploymentIntegrations: DeploymentIntegrationRecord[];
  maintenanceWindows: MaintenanceWindowWithContext[];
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

  const [monitorsRes, integrationsRes, deploymentsRes, maintenanceRes, sleepContextMap] =
    await Promise.all([
      admin
        .from("monitors")
        .select("*")
        .eq("project_id", project.id)
        .order("created_at", { ascending: true }),
      admin
        .from("deployment_integrations")
        .select("*")
        .eq("project_id", project.id)
        .order("created_at", { ascending: false }),
      admin
        .from("deployments")
        .select("*")
        .eq("project_id", project.id)
        .order("created_at", { ascending: false })
        .limit(40),
      admin
        .from("maintenance_windows")
        .select("*")
        .eq("project_id", project.id)
        .order("starts_at", { ascending: false })
        .limit(20),
      loadMonitorSleepContextMap(nowMs),
    ]);

  assertQueryOk(monitorsRes.error, "project_detail:monitors");
  if (
    integrationsRes.error &&
    !isMissingMigrationRelationError(integrationsRes.error)
  ) {
    assertQueryOk(integrationsRes.error, "project_detail:integrations");
  }
  if (
    deploymentsRes.error &&
    !isMissingMigrationRelationError(deploymentsRes.error)
  ) {
    assertQueryOk(deploymentsRes.error, "project_detail:deployments");
  }
  if (
    maintenanceRes.error &&
    !isMissingMigrationRelationError(maintenanceRes.error)
  ) {
    assertQueryOk(maintenanceRes.error, "project_detail:maintenance_windows");
  }

  const deploymentIntegrations = integrationsRes.error
    ? []
    : ((integrationsRes.data ?? []) as DeploymentIntegrationRecord[]);
  const integrationMap = new Map(
    deploymentIntegrations.map((i) => [i.id, i])
  );
  const rawDeployments = deploymentsRes.error
    ? []
    : ((deploymentsRes.data ?? []) as DeploymentRecord[]);
  const deployments: DeploymentWithContext[] = rawDeployments.map((dep) => ({
    ...dep,
    project_name: project.name,
    project_slug: project.slug,
    integration_label: dep.integration_id
      ? (integrationMap.get(dep.integration_id)?.display_label ?? null)
      : null,
  }));

  const rawMaintenance = maintenanceRes.error
    ? []
    : ((maintenanceRes.data ?? []) as MaintenanceWindowRecord[]);
  const activeMaintenanceRaw = rawMaintenance.filter(
    (mw) => computeMaintenanceWindowState(mw, nowMs) === "active"
  );

  const monitors = ((monitorsRes.data ?? []) as MonitorRecord[]).map((m) =>
    toEffectiveMonitorView(
      m,
      nowMs,
      isMonitorCoveredByMaintenance(m, activeMaintenanceRaw, nowMs),
      sleepContextMap.get(m.id)
    )
  );
  const monitorIds = monitors.map((m) => m.id);
  const monitorMap = new Map(monitors.map((m) => [m.id, m]));

  const maintenanceWindows: MaintenanceWindowWithContext[] = rawMaintenance.map(
    (mw) => ({
      ...mw,
      project_name: project.name,
      project_slug: project.slug,
      monitor_names: (mw.monitor_ids ?? [])
        .map((id) => monitorMap.get(id)?.name)
        .filter((name): name is string => Boolean(name)),
      state: computeMaintenanceWindowState(mw, nowMs),
    })
  );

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
    if (!row.incident_id) continue;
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

  const openIncidentCount = incidentsRaw.filter(
    (i) => i.state === "open"
  ).length;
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
    active_maintenance_count: activeMaintenanceRaw.length,
    sleeping_monitor_count: monitors.filter(
      (m) => m.is_active && m.sleep_state === "sleeping"
    ).length,
    warming_up_monitor_count: monitors.filter(
      (m) => m.is_active && m.sleep_state === "warming_up"
    ).length,
    latest_deployment: rawDeployments[0] ?? null,
  };

  const recentChecks = checks.map((c) => ({
    ...c,
    monitor_name: monitorMap.get(c.monitor_id)?.name ?? "Monitor",
  }));

  const incidents: IncidentWithContext[] = incidentsRaw.map((inc) => {
    const m = monitorMap.get(inc.monitor_id);
    const correlatedDeployments = correlateDeploymentsWithIncident({
      incidentStartedAt: inc.started_at,
      projectDeployments: deployments,
    });
    return {
      ...inc,
      monitor_name: m?.name ?? "Monitor",
      monitor_type: m?.type ?? "custom",
      project_id: project.id,
      project_name: project.name,
      project_slug: project.slug,
      notifications: outboxByIncident.get(inc.id) ?? [],
      correlatedDeployments,
    };
  });

  return {
    project: projectView,
    recentChecks,
    incidents,
    metrics24hByMonitor,
    deployments,
    deploymentIntegrations,
    maintenanceWindows,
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

  const rawMonitor = monitorRaw as MonitorRecord;

  const [
    projectRes,
    checksRes,
    incidentsRes,
    metricsMap,
    maintenanceRes,
    sleepContextMap,
  ] = await Promise.all([
    admin
      .from("projects")
      .select("*")
      .eq("id", rawMonitor.project_id)
      .single(),
    admin
      .from("monitor_checks")
      .select("*")
      .eq("monitor_id", rawMonitor.id)
      .order("completed_at", { ascending: false })
      .limit(150),
    admin
      .from("incidents")
      .select("*")
      .eq("monitor_id", rawMonitor.id)
      .order("detected_at", { ascending: false })
      .limit(50),
    fetchMonitorWindowMetricsMap([rawMonitor.id], nowIso),
    admin
      .from("maintenance_windows")
      .select("*")
      .eq("project_id", rawMonitor.project_id)
      .is("canceled_at", null)
      .gte("ends_at", nowIso),
    loadMonitorSleepContextMap(nowMs),
  ]);

  if (isNotFoundSingleError(projectRes.error)) return null;
  assertQueryOk(projectRes.error, "monitor_detail:project");
  assertQueryOk(checksRes.error, "monitor_detail:recent_checks");
  assertQueryOk(incidentsRes.error, "monitor_detail:incidents");

  const activeMaint = maintenanceRes.error
    ? []
    : ((maintenanceRes.data ?? []) as MaintenanceWindowRecord[]);
  const monitor = toEffectiveMonitorView(
    rawMonitor,
    nowMs,
    isMonitorCoveredByMaintenance(rawMonitor, activeMaint, nowMs),
    sleepContextMap.get(rawMonitor.id)
  );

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
    if (!row.incident_id) continue;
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
    if (!row.incident_id) continue;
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
  const [projectRes, deploymentsRes, integrationsRes] = await Promise.all([
    admin
      .from("projects")
      .select("*")
      .eq("id", monitor.project_id)
      .single(),
    admin
      .from("deployments")
      .select("*")
      .eq("project_id", monitor.project_id)
      .order("created_at", { ascending: false })
      .limit(20),
    admin
      .from("deployment_integrations")
      .select("*")
      .eq("project_id", monitor.project_id),
  ]);

  if (isNotFoundSingleError(projectRes.error)) return null;
  assertQueryOk(projectRes.error, "incident_detail:project");
  if (!projectRes.data) return null;
  const project = projectRes.data as ProjectRecord;

  const integrationMap = new Map(
    (integrationsRes.error
      ? []
      : ((integrationsRes.data ?? []) as DeploymentIntegrationRecord[])
    ).map((i) => [i.id, i])
  );

  const recentProjectDeployments: DeploymentWithContext[] = (
    deploymentsRes.error
      ? []
      : ((deploymentsRes.data ?? []) as DeploymentRecord[])
  ).map((dep) => ({
    ...dep,
    project_name: project.name,
    project_slug: project.slug,
    integration_label: dep.integration_id
      ? (integrationMap.get(dep.integration_id)?.display_label ?? null)
      : null,
  }));

  const correlatedDeployments = correlateDeploymentsWithIncident({
    incidentStartedAt: inc.started_at,
    projectDeployments: recentProjectDeployments,
  });

  return {
    ...inc,
    monitor_name: monitor.name,
    monitor_type: monitor.type,
    project_id: project.id,
    project_name: project.name,
    project_slug: project.slug,
    notifications: (outboxRes.data ?? []) as NotificationOutboxRecord[],
    correlatedDeployments,
    recentProjectDeployments: recentProjectDeployments.slice(0, 6),
  };
}

export async function getDeploymentsOverview(
  limit: number = 150
): Promise<DeploymentsOverviewData> {
  const admin = createSupabaseServiceClient();

  const [projectsRes, integrationsRes, deploymentsRes] = await Promise.all([
    admin
      .from("projects")
      .select("id, name, slug")
      .is("archived_at", null)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    admin
      .from("deployment_integrations")
      .select("*")
      .order("created_at", { ascending: false }),
    admin
      .from("deployments")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit),
  ]);

  assertQueryOk(projectsRes.error, "deployments_overview:projects");
  if (
    integrationsRes.error &&
    !isMissingMigrationRelationError(integrationsRes.error)
  ) {
    assertQueryOk(integrationsRes.error, "deployments_overview:integrations");
  }
  if (
    deploymentsRes.error &&
    !isMissingMigrationRelationError(deploymentsRes.error)
  ) {
    assertQueryOk(deploymentsRes.error, "deployments_overview:deployments");
  }

  const projects = (projectsRes.data ?? []) as Array<{
    id: string;
    name: string;
    slug: string;
  }>;
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  const rawIntegrations = integrationsRes.error
    ? []
    : ((integrationsRes.data ?? []) as DeploymentIntegrationRecord[]);
  const integrationMap = new Map(rawIntegrations.map((i) => [i.id, i]));

  const integrations: DeploymentIntegrationWithProject[] = rawIntegrations.map(
    (int) => {
      const p = projectMap.get(int.project_id);
      return {
        ...int,
        project_name: p?.name ?? "Archived Project",
        project_slug: p?.slug ?? "archived",
      };
    }
  );

  const rawDeployments = deploymentsRes.error
    ? []
    : ((deploymentsRes.data ?? []) as DeploymentRecord[]);

  const deployments: DeploymentWithContext[] = rawDeployments.map((dep) => {
    const p = projectMap.get(dep.project_id);
    const integration = dep.integration_id
      ? integrationMap.get(dep.integration_id)
      : null;
    return {
      ...dep,
      project_name: p?.name ?? "Archived Project",
      project_slug: p?.slug ?? "archived",
      integration_label: integration?.display_label ?? null,
    };
  });

  const byProvider: Record<
    DeploymentProvider,
    { total: number; successful: number; failed: number; running: number }
  > = {
    vercel: { total: 0, successful: 0, failed: 0, running: 0 },
    render: { total: 0, successful: 0, failed: 0, running: 0 },
  };

  const byEnvironment: Record<
    DeploymentEnvironment,
    { total: number; successful: number; failed: number }
  > = {
    production: { total: 0, successful: 0, failed: 0 },
    staging: { total: 0, successful: 0, failed: 0 },
    preview: { total: 0, successful: 0, failed: 0 },
  };

  const byStatus: Record<DeploymentStatus, number> = {
    queued: 0,
    building: 0,
    ready: 0,
    error: 0,
    canceled: 0,
  };

  for (const dep of deployments) {
    byStatus[dep.status] += 1;

    const pStats = byProvider[dep.provider];
    pStats.total += 1;
    if (dep.status === "ready") pStats.successful += 1;
    else if (dep.status === "error") pStats.failed += 1;
    else if (dep.status === "queued" || dep.status === "building") {
      pStats.running += 1;
    }

    const eStats = byEnvironment[dep.environment];
    eStats.total += 1;
    if (dep.status === "ready") eStats.successful += 1;
    else if (dep.status === "error") eStats.failed += 1;
  }

  const completedOutcomeCount = byStatus.ready + byStatus.error;
  const successRatePercent =
    completedOutcomeCount > 0
      ? Number(((byStatus.ready / completedOutcomeCount) * 100).toFixed(1))
      : null;

  return {
    deployments,
    integrations,
    projects,
    stats: {
      total: deployments.length,
      successful: byStatus.ready,
      failed: byStatus.error,
      running: byStatus.queued + byStatus.building,
      canceled: byStatus.canceled,
      successRatePercent,
      latestDeployment: deployments[0] ?? null,
      byProvider,
      byEnvironment,
      byStatus,
    },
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
    const row = data as NotificationSettingsRecord;
    return {
      ...row,
      notify_on_deployment_failed: row.notify_on_deployment_failed ?? true,
      notify_on_deployment_succeeded:
        row.notify_on_deployment_succeeded ?? false,
      notify_on_deployment_canceled: row.notify_on_deployment_canceled ?? false,
    };
  }

  return {
    id: "owner",
    alert_email: getAdminAlertEmail() ?? "",
    notify_on_incident_open: true,
    notify_on_incident_resolved: true,
    notify_on_deployment_failed: true,
    notify_on_deployment_succeeded: false,
    notify_on_deployment_canceled: false,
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

function averageNullable(
  values: Array<number | null>,
  decimals: number
): number | null {
  const valid = values.filter((v): v is number => v !== null);
  if (valid.length === 0) return null;
  const avg = valid.reduce((sum, v) => sum + v, 0) / valid.length;
  return decimals === 0 ? Math.round(avg) : Number(avg.toFixed(decimals));
}

/**
 * Pure builder for the sanitized Public Status API (v1) payload.
 */
export function buildSanitizedPublicStatusPayload(params: {
  projects: ProjectRecord[];
  monitors: MonitorRecord[];
  checks30d?: Pick<
    MonitorCheckRecord,
    "monitor_id" | "outcome" | "response_time_ms" | "completed_at"
  >[];
  metricsByMonitor?: Map<string, Record<AnalyticsWindowKey, WindowMetrics>>;
  sleepContextByMonitor?: Map<string, MonitorSleepContext>;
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

  const publicProjects = params.projects
    .filter((p) => p.is_public && !p.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

  const renderedProjects: PublicProjectStatus[] = publicProjects.map(
    (project) => {
      const projectMonitors = params.monitors.filter(
        (m) => m.project_id === project.id && m.is_active && m.is_public
      );

      const componentsWithSleep = projectMonitors.map((m) => {
        const sleepState =
          params.sleepContextByMonitor?.get(m.id)?.sleep_state ?? "none";
        const { effectiveStatus } = getEffectiveMonitorStatus(
          m,
          nowMs,
          sleepState
        );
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

        const component: PublicComponentStatus = {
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

        return { component, sleepState };
      });

      const components = componentsWithSleep.map((item) => item.component);

      const projectStatus = aggregateProjectStatus(
        componentsWithSleep.map((item) => ({
          is_active: true,
          effective_status: item.component.status,
          sleep_state: item.sleepState,
        }))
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
    }
  );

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

  const [metricsByMonitor, sleepContextByMonitor] = await Promise.all([
    fetchMonitorWindowMetricsMap(monitorIds, nowIso),
    loadMonitorSleepContextMap(nowMs),
  ]);

  return buildSanitizedPublicStatusPayload({
    projects,
    monitors,
    metricsByMonitor,
    sleepContextByMonitor,
    nowMs,
  });
}
