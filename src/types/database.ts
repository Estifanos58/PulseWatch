import type {
  CheckOutcome,
  DeliveryStatus,
  DeploymentEnvironment,
  DeploymentProvider,
  DeploymentStatus,
  HttpMethod,
  IncidentState,
  MaintenanceScope,
  MonitorStatus,
  MonitorType,
  MonitoringRunStatus,
  NotificationEventType,
  ProjectEnvironment,
  WebhookProcessingStatus,
} from "@/lib/constants/monitoring";

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  environment?: ProjectEnvironment;
  category?: string | null;
  tags?: string[];
  is_public: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface MonitorRecord {
  id: string;
  project_id: string;
  name: string;
  type: MonitorType;
  target_url: string;
  http_method: HttpMethod;
  expected_status_codes: number[] | null;
  expected_body_text: string | null;
  interval_seconds: number;
  timeout_ms: number;
  slow_threshold_ms: number;
  failure_threshold: number;
  recovery_threshold: number;
  is_active: boolean;
  is_public: boolean;
  current_status: MonitorStatus;
  consecutive_failures: number;
  consecutive_successes: number;
  first_failure_at: string | null;
  last_checked_at: string | null;
  last_succeeded_at: string | null;
  last_response_time_ms: number | null;
  last_http_status: number | null;
  config_version: number;
  next_check_at: string;
  created_at: string;
  updated_at: string;
}

export interface MonitorCheckRecord {
  id: string;
  monitor_id: string;
  run_id: string | null;
  scheduled_for: string;
  started_at: string;
  completed_at: string;
  outcome: CheckOutcome;
  http_status: number | null;
  response_time_ms: number | null;
  error_code: string | null;
  error_summary: string | null;
  created_at: string;
}

export interface IncidentRecord {
  id: string;
  monitor_id: string;
  state: IncidentState;
  started_at: string;
  detected_at: string;
  resolved_at: string | null;
  reason_code: string;
  summary: string;
  created_at: string;
  updated_at: string;
}

export interface NotificationOutboxRecord {
  id: string;
  incident_id: string | null;
  deployment_id?: string | null;
  event_type: NotificationEventType;
  channel: "email";
  recipient: string;
  idempotency_key: string;
  delivery_status: DeliveryStatus;
  attempt_count: number;
  next_attempt_at: string;
  sent_at: string | null;
  provider_message_id: string | null;
  last_error: string | null;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface MonitoringRunRecord {
  id: string;
  trigger_source: "cron" | "manual";
  started_at: string;
  finished_at: string | null;
  status: MonitoringRunStatus;
  monitors_due: number;
  monitors_processed: number;
  checks_succeeded: number;
  checks_failed: number;
  error_summary: string | null;
  created_at: string;
}

export interface NotificationSettingsRecord {
  id: "owner";
  alert_email: string;
  notify_on_incident_open: boolean;
  notify_on_incident_resolved: boolean;
  notify_on_deployment_failed?: boolean;
  notify_on_deployment_succeeded?: boolean;
  notify_on_deployment_canceled?: boolean;
  last_test_email_at: string | null;
  last_test_email_status: string | null;
  last_test_email_message_id: string | null;
  updated_at: string;
}

export interface DeploymentIntegrationRecord {
  id: string;
  project_id: string;
  provider: DeploymentProvider;
  provider_project_id: string;
  provider_project_name: string | null;
  display_label: string;
  default_environment: DeploymentEnvironment;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DeploymentRecord {
  id: string;
  project_id: string;
  integration_id: string | null;
  provider: DeploymentProvider;
  external_deployment_id: string;
  provider_project_id: string;
  environment: DeploymentEnvironment;
  status: DeploymentStatus;
  provider_status: string | null;
  branch: string | null;
  commit_sha: string | null;
  commit_message: string | null;
  deployment_url: string | null;
  inspector_url: string | null;
  started_at: string | null;
  completed_at: string | null;
  last_event_at: string;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface DeploymentWebhookEventRecord {
  id: string;
  provider: DeploymentProvider;
  webhook_event_id: string;
  event_type: string;
  external_deployment_id: string | null;
  provider_project_id: string | null;
  project_id: string | null;
  processing_status: WebhookProcessingStatus;
  error_summary: string | null;
  event_timestamp: string | null;
  received_at: string;
}

export interface MaintenanceWindowRecord {
  id: string;
  project_id: string;
  title: string;
  notes: string | null;
  scope: MaintenanceScope;
  monitor_ids: string[];
  starts_at: string;
  ends_at: string;
  timezone: string;
  suppress_notifications: boolean;
  canceled_at: string | null;
  created_at: string;
  updated_at: string;
}
