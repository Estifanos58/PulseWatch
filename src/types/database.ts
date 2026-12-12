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
  RenderSuspendState,
  SleepExecutionMode,
  SleepLifecycleEventType,
  SleepLifecycleState,
  SleepOccurrenceStatus,
  SleepProviderActionStatus,
  SleepProviderActionTrigger,
  SleepProviderActionType,
  SleepRecurrenceType,
  SleepScheduleMode,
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
  provider_action_id?: string | null;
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

export interface SleepCoordinatorSettingsRecord {
  id: "owner";
  max_concurrent_sleeping: number;
  quiet_hours_start_minute: number;
  quiet_hours_end_minute: number;
  default_timezone: string;
  default_warmup_grace_seconds: number;
  updated_at: string;
}

export interface ServiceSleepScheduleRecord {
  id: string;
  deployment_integration_id: string | null;
  project_id: string;
  name: string;
  sleep_mode?: SleepExecutionMode;
  is_enabled: boolean;
  is_paused: boolean;
  mode: SleepScheduleMode;
  recurrence: SleepRecurrenceType;
  timezone: string;
  duration_minutes: number;
  preferred_start_minute: number | null;
  assigned_start_minute: number | null;
  days_of_week: number[];
  day_of_month: number | null;
  one_time_start_at: string | null;
  warmup_grace_seconds: number;
  lifecycle_state: SleepLifecycleState;
  current_occurrence_id: string | null;
  next_sleep_at: string | null;
  next_resume_at: string | null;
  last_sleep_started_at: string | null;
  last_resumed_at: string | null;
  warmup_until: string | null;
  emergency_resumed_at: string | null;
  conflict_warning: string | null;
  last_provider_state?: RenderSuspendState | null;
  last_provider_sync_at?: string | null;
  last_provider_error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ServiceSleepScheduleMonitorRecord {
  schedule_id: string;
  monitor_id: string;
  created_at: string;
}

export interface ServiceSleepOccurrenceRecord {
  id: string;
  schedule_id: string;
  deployment_integration_id: string | null;
  project_id: string;
  sleep_mode?: SleepExecutionMode;
  monitor_ids: string[];
  idempotency_key: string;
  scheduled_start_at: string;
  scheduled_end_at: string;
  actual_started_at: string | null;
  actual_ended_at: string | null;
  warmup_ends_at: string | null;
  status: SleepOccurrenceStatus;
  resolution_reason: string | null;
  checks_suppressed_count: number;
  created_at: string;
  updated_at: string;
}

export interface ServiceSleepLifecycleEventRecord {
  id: string;
  schedule_id: string | null;
  occurrence_id: string | null;
  project_id: string;
  event_type: SleepLifecycleEventType;
  summary: string;
  details: Record<string, unknown>;
  occurred_at: string;
}

export interface ServiceSleepProviderActionRecord {
  id: string;
  schedule_id: string | null;
  occurrence_id: string | null;
  deployment_integration_id: string | null;
  project_id: string;
  provider: "render";
  provider_service_id: string;
  action_type: SleepProviderActionType;
  trigger_source: SleepProviderActionTrigger;
  idempotency_key: string;
  status: SleepProviderActionStatus;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  last_http_status: number | null;
  last_provider_state: RenderSuspendState | null;
  last_suspenders: string[];
  last_error: string | null;
  accepted_at: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}
