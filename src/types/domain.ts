import type {
  AnalyticsWindowKey,
  DeploymentEnvironment,
  DeploymentProvider,
  DeploymentStatus,
  MonitorStatus,
  MonitorType,
  ProjectEnvironment,
} from "@/lib/constants/monitoring";
import type {
  DeploymentIntegrationRecord,
  DeploymentRecord,
  IncidentRecord,
  MaintenanceWindowRecord,
  MonitorCheckRecord,
  MonitorRecord,
  MonitoringRunRecord,
  NotificationOutboxRecord,
  ProjectRecord,
  ServiceSleepLifecycleEventRecord,
  ServiceSleepOccurrenceRecord,
  ServiceSleepProviderActionRecord,
  ServiceSleepScheduleRecord,
  SleepCoordinatorSettingsRecord,
} from "@/types/database";

export type DataCompleteness = "complete" | "partial" | "insufficient";

export type MonitorSleepOverlayState =
  | "sleeping"
  | "suspending"
  | "resuming"
  | "warming_up"
  | "scheduled"
  | "none";

export interface EffectiveMonitorView extends MonitorRecord {
  effective_status: MonitorStatus;
  is_stale: boolean;
  stale_after_seconds: number;
  display_target: string;
  in_maintenance?: boolean;
  sleep_state?: MonitorSleepOverlayState;
  sleep_schedule_id?: string | null;
  sleep_schedule_name?: string | null;
  sleep_resume_at?: string | null;
  warmup_until?: string | null;
}

export interface ProjectWithMonitors extends ProjectRecord {
  monitors: EffectiveMonitorView[];
  aggregated_status: MonitorStatus;
  active_monitor_count: number;
  open_incident_count: number;
  last_checked_at: string | null;
  last_succeeded_at: string | null;
  active_maintenance_count?: number;
  sleeping_monitor_count?: number;
  warming_up_monitor_count?: number;
  latest_deployment?: DeploymentRecord | null;
}

export interface DeploymentWithContext extends DeploymentRecord {
  project_name: string;
  project_slug: string;
  integration_label: string | null;
}

export interface DeploymentIntegrationWithProject
  extends DeploymentIntegrationRecord {
  project_name: string;
  project_slug: string;
}

export interface DeploymentCorrelation {
  deployment: DeploymentWithContext;
  minutesBeforeIncident: number;
  proximity: "high_proximity" | "moderate_proximity";
  note: string;
}

export interface IncidentWithContext extends IncidentRecord {
  monitor_name: string;
  monitor_type: MonitorType;
  project_id: string;
  project_name: string;
  project_slug: string;
  notifications: NotificationOutboxRecord[];
  correlatedDeployments?: DeploymentCorrelation[];
  recentProjectDeployments?: DeploymentWithContext[];
}

export interface MaintenanceWindowWithContext extends MaintenanceWindowRecord {
  project_name: string;
  project_slug: string;
  monitor_names: string[];
  state: "scheduled" | "active" | "completed" | "canceled";
}

export interface WindowMetrics {
  window: AnalyticsWindowKey;
  availabilityPercent: number | null;
  coveragePercent: number | null;
  dataCompleteness: DataCompleteness;
  isTrustworthy: boolean;
  totalChecks: number;
  successfulChecks: number;
  slowChecks: number;
  failedChecks: number;
  expectedChecks: number;
  plannedSleepMinutes?: number;
  averageResponseTimeMs: number | null;
  latestResponseTimeMs: number | null;
  minResponseTimeMs: number | null;
  maxResponseTimeMs: number | null;
}

export interface StaleMonitorAlert {
  id: string;
  project_id: string;
  project_name: string;
  name: string;
  last_checked_at: string | null;
  interval_seconds: number;
}

export interface SleepProviderActionWithContext
  extends ServiceSleepProviderActionRecord {
  schedule_name: string;
  project_name: string;
  integration_label: string | null;
}

export interface SleepScheduleWithContext extends ServiceSleepScheduleRecord {
  project_name: string;
  project_slug: string;
  project_environment: ProjectEnvironment;
  sleep_mode: NonNullable<ServiceSleepScheduleRecord["sleep_mode"]>;
  render_integration?: {
    id: string;
    display_label: string;
    provider_project_name: string | null;
    provider_service_id: string;
    default_environment: DeploymentEnvironment;
    is_active: boolean;
  } | null;
  latest_provider_action?: ServiceSleepProviderActionRecord | null;
  monitor_ids: string[];
  monitors: Array<{
    id: string;
    name: string;
    type: MonitorType;
    display_target: string;
    is_active: boolean;
  }>;
}

export interface SleepPreviewOccurrence {
  schedule_id: string;
  schedule_name: string;
  project_name: string;
  sleep_mode: NonNullable<ServiceSleepScheduleRecord["sleep_mode"]>;
  mode: ServiceSleepScheduleRecord["mode"];
  recurrence: ServiceSleepScheduleRecord["recurrence"];
  timezone: string;
  starts_at: string;
  ends_at: string;
  duration_minutes: number;
  monitor_count: number;
  has_conflict: boolean;
}

export interface SleepConflictWarning {
  overlap_start: string;
  overlap_end: string;
  concurrent_count: number;
  max_concurrent_sleeping: number;
  schedule_ids: string[];
  schedule_names: string[];
  message: string;
}

export interface SleepLifecycleEventWithContext
  extends ServiceSleepLifecycleEventRecord {
  schedule_name: string;
  project_name: string;
}

export interface SleepOccurrenceWithContext
  extends ServiceSleepOccurrenceRecord {
  schedule_name: string;
  project_name: string;
}

export interface SchedulingOverviewData {
  coordinatorSettings: SleepCoordinatorSettingsRecord;
  renderApiKeyConfigured: boolean;
  renderIntegrations: Array<{
    id: string;
    project_id: string;
    project_name: string;
    display_label: string;
    provider_service_id: string;
    provider_project_name: string | null;
    default_environment: DeploymentEnvironment;
    is_active: boolean;
  }>;
  schedules: SleepScheduleWithContext[];
  previewOccurrences: SleepPreviewOccurrence[];
  conflictWarnings: SleepConflictWarning[];
  recentOccurrences: SleepOccurrenceWithContext[];
  providerActions: SleepProviderActionWithContext[];
  lifecycleEvents: SleepLifecycleEventWithContext[];
  monitorsByProject: Array<{
    project_id: string;
    project_name: string;
    project_slug: string;
    environment: ProjectEnvironment;
    monitors: Array<{
      id: string;
      name: string;
      type: MonitorType;
      display_target: string;
      is_active: boolean;
    }>;
  }>;
  stats: {
    totalSchedules: number;
    enabledSchedules: number;
    sleepingNow: number;
    transitioningNow: number;
    warmingUpNow: number;
    pendingProviderActions: number;
    failedProviderActions: number;
    conflictsCount: number;
    suppressedChecks7d: number;
  };
  migrationRequired: boolean;
  providerMigrationRequired?: boolean;
}

export interface DashboardSummary {
  overallStatus: MonitorStatus;
  totalProjects: number;
  activeMonitors: number;
  pausedMonitors: number;
  sleepingMonitors?: number;
  warmingUpMonitors?: number;
  statusCounts: Record<MonitorStatus, number>;
  staleMonitorCount: number;
  staleMonitors?: StaleMonitorAlert[];
  openIncidents: IncidentWithContext[];
  projects: ProjectWithMonitors[];
  latestRun: MonitoringRunRecord | null;
  lastSuccessfulRun: MonitoringRunRecord | null;
  recentEngineErrors?: MonitoringRunRecord[];
  activeMaintenanceWindows?: MaintenanceWindowWithContext[];
  activeSleepSchedules?: number;
  pendingNotificationCount: number;
  failedNotificationCount: number;
  stuckNotificationCount: number;
  databaseConnected?: boolean;
  databaseLatencyMs?: number | null;
  generatedAt: string;
}

export interface DeploymentsOverviewData {
  deployments: DeploymentWithContext[];
  integrations: DeploymentIntegrationWithProject[];
  projects: Array<{ id: string; name: string; slug: string }>;
  stats: {
    total: number;
    successful: number;
    failed: number;
    running: number;
    canceled: number;
    successRatePercent: number | null;
    latestDeployment: DeploymentWithContext | null;
    byProvider: Record<
      DeploymentProvider,
      { total: number; successful: number; failed: number; running: number }
    >;
    byEnvironment: Record<
      DeploymentEnvironment,
      { total: number; successful: number; failed: number }
    >;
    byStatus: Record<DeploymentStatus, number>;
  };
}

export interface PublicComponentStatus {
  name: string;
  type: MonitorType;
  status: MonitorStatus;
  uptime24hPercent: number | null;
  coverage24hPercent: number | null;
  uptime30dPercent: number | null;
  coverage30dPercent: number | null;
  dataCompleteness: DataCompleteness;
  averageLatencyMs: number | null;
  lastCheckedAt: string | null;
}

export interface PublicProjectStatus {
  slug: string;
  name: string;
  status: MonitorStatus;
  uptime24hPercent: number | null;
  coverage24hPercent: number | null;
  uptime30dPercent: number | null;
  coverage30dPercent: number | null;
  dataCompleteness: DataCompleteness;
  averageLatencyMs: number | null;
  components: PublicComponentStatus[];
}

export interface PublicStatusResponse {
  version: "v1";
  generatedAt: string;
  overallStatus: MonitorStatus;
  projects: PublicProjectStatus[];
}

export interface MonitorDetailView {
  project: ProjectRecord;
  monitor: EffectiveMonitorView;
  metricsByWindow: Record<AnalyticsWindowKey, WindowMetrics>;
  recentChecks: MonitorCheckRecord[];
  incidents: IncidentWithContext[];
}

export interface OperationalHealthSummary {
  service: "pulsewatch";
  status: "healthy" | "degraded" | "unconfigured";
  timestamp: string;
  configuration: {
    dashboardConfigured: boolean;
    productionReady: boolean;
    schedulerSecretConfigured: boolean;
    schedulingEnabled: boolean;
    emailProviderConfigured: boolean;
    appBaseUrlConfigured: boolean;
    supabaseKeySource: "SUPABASE_SECRET_KEY" | "SUPABASE_SERVICE_ROLE_KEY" | "none";
    missingCoreVars: string[];
    missingProductionVars: string[];
  };
  database: {
    status: "connected" | "error" | "unconfigured";
    latencyMs: number | null;
    error: string | null;
  };
  scheduler: {
    status: "healthy" | "stale" | "failing" | "never_run" | "disabled" | "unconfigured";
    lastRunAt: string | null;
    lastRunStatus: string | null;
    lastCompletedRunAt: string | null;
    lastSuccessfulRunAt: string | null;
    minutesSinceLastSuccess: number | null;
    missedIntervalsEstimate?: number;
    recentErrorCount?: number;
  };
  monitors?: {
    staleCount: number;
  };
  notifications: {
    emailProviderConfigured: boolean;
    pendingCount: number;
    failedCount: number;
    stuckSendingCount: number;
    lastFailedAt: string | null;
    lastVerifiedTestEmailAt: string | null;
    lastVerifiedTestEmailStatus: string | null;
  };
}

export interface ActionResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
  fieldErrors?: Record<string, string[]>;
}
