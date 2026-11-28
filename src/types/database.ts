import type {
  CheckOutcome,
  DeliveryStatus,
  HttpMethod,
  IncidentState,
  MonitorStatus,
  MonitorType,
  MonitoringRunStatus,
  NotificationEventType,
} from "@/lib/constants/monitoring";

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  description: string | null;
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
  incident_id: string;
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
  last_test_email_at: string | null;
  last_test_email_status: string | null;
  last_test_email_message_id: string | null;
  updated_at: string;
}
