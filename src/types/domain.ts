import type {
  AnalyticsWindowKey,
  MonitorStatus,
  MonitorType,
} from "@/lib/constants/monitoring";
import type {
  IncidentRecord,
  MonitorCheckRecord,
  MonitorRecord,
  MonitoringRunRecord,
  NotificationOutboxRecord,
  ProjectRecord,
} from "@/types/database";

export interface EffectiveMonitorView extends MonitorRecord {
  effective_status: MonitorStatus;
  is_stale: boolean;
  stale_after_seconds: number;
  display_target: string;
}

export interface ProjectWithMonitors extends ProjectRecord {
  monitors: EffectiveMonitorView[];
  aggregated_status: MonitorStatus;
  active_monitor_count: number;
  open_incident_count: number;
  last_checked_at: string | null;
  last_succeeded_at: string | null;
}

export interface IncidentWithContext extends IncidentRecord {
  monitor_name: string;
  monitor_type: MonitorType;
  project_id: string;
  project_name: string;
  project_slug: string;
  notifications: NotificationOutboxRecord[];
}

export interface WindowMetrics {
  window: AnalyticsWindowKey;
  availabilityPercent: number | null;
  coveragePercent: number | null;
  totalChecks: number;
  successfulChecks: number;
  slowChecks: number;
  failedChecks: number;
  expectedChecks: number;
  averageResponseTimeMs: number | null;
  latestResponseTimeMs: number | null;
  minResponseTimeMs: number | null;
  maxResponseTimeMs: number | null;
}

export interface DashboardSummary {
  overallStatus: MonitorStatus;
  totalProjects: number;
  activeMonitors: number;
  pausedMonitors: number;
  statusCounts: Record<MonitorStatus, number>;
  staleMonitorCount: number;
  openIncidents: IncidentWithContext[];
  projects: ProjectWithMonitors[];
  latestRun: MonitoringRunRecord | null;
  lastSuccessfulRun: MonitoringRunRecord | null;
  pendingNotificationCount: number;
  failedNotificationCount: number;
  generatedAt: string;
}

export interface PublicComponentStatus {
  name: string;
  type: MonitorType;
  status: MonitorStatus;
  uptime24hPercent: number | null;
  uptime30dPercent: number | null;
  averageLatencyMs: number | null;
  lastCheckedAt: string | null;
}

export interface PublicProjectStatus {
  slug: string;
  name: string;
  status: MonitorStatus;
  uptime24hPercent: number | null;
  uptime30dPercent: number | null;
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

export interface ActionResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
  fieldErrors?: Record<string, string[]>;
}
