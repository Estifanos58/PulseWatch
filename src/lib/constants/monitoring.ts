export const MONITOR_STATUSES = [
  "unknown",
  "operational",
  "degraded",
  "down",
] as const;

export type MonitorStatus = (typeof MONITOR_STATUSES)[number];

export const MONITOR_TYPES = [
  "frontend",
  "backend",
  "health",
  "custom",
] as const;

export type MonitorType = (typeof MONITOR_TYPES)[number];

export const HTTP_METHODS = ["GET", "HEAD"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export const CHECK_OUTCOMES = [
  "success",
  "slow",
  "failure",
  "timeout",
] as const;

export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export const INCIDENT_STATES = ["open", "resolved"] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];

export const NOTIFICATION_EVENT_TYPES = [
  "incident_opened",
  "incident_resolved",
  "deployment_failed",
  "deployment_succeeded",
  "deployment_canceled",
  "sleep_provider_failed",
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export const DELIVERY_STATUSES = [
  "pending",
  "sending",
  "sent",
  "failed",
] as const;

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const MONITORING_RUN_STATUSES = [
  "running",
  "completed",
  "partial",
  "failed",
  "skipped",
] as const;

export type MonitoringRunStatus = (typeof MONITORING_RUN_STATUSES)[number];

export const DEPLOYMENT_PROVIDERS = ["vercel", "render"] as const;
export type DeploymentProvider = (typeof DEPLOYMENT_PROVIDERS)[number];

export const DEPLOYMENT_ENVIRONMENTS = [
  "production",
  "staging",
  "preview",
] as const;
export type DeploymentEnvironment = (typeof DEPLOYMENT_ENVIRONMENTS)[number];

export const DEPLOYMENT_STATUSES = [
  "queued",
  "building",
  "ready",
  "error",
  "canceled",
] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];

export const PROJECT_ENVIRONMENTS = [
  "production",
  "staging",
  "development",
  "other",
] as const;
export type ProjectEnvironment = (typeof PROJECT_ENVIRONMENTS)[number];

export const MAINTENANCE_SCOPES = ["project", "monitors"] as const;
export type MaintenanceScope = (typeof MAINTENANCE_SCOPES)[number];

export const SLEEP_MODES = ["passive", "render_api"] as const;
export type SleepExecutionMode = (typeof SLEEP_MODES)[number];

export const SLEEP_SCHEDULE_MODES = ["automatic", "custom"] as const;
export type SleepScheduleMode = (typeof SLEEP_SCHEDULE_MODES)[number];

export const SLEEP_RECURRENCE_TYPES = [
  "daily",
  "weekly",
  "monthly",
  "one_time",
] as const;
export type SleepRecurrenceType = (typeof SLEEP_RECURRENCE_TYPES)[number];

export const SLEEP_LIFECYCLE_STATES = [
  "active",
  "suspending",
  "sleeping",
  "resuming",
  "warming_up",
  "paused",
  "disabled",
] as const;
export type SleepLifecycleState = (typeof SLEEP_LIFECYCLE_STATES)[number];

export const SLEEP_OCCURRENCE_STATUSES = [
  "scheduled",
  "suspending",
  "sleeping",
  "resuming",
  "warming_up",
  "completed",
  "canceled",
  "emergency_resumed",
  "skipped_conflict",
] as const;
export type SleepOccurrenceStatus = (typeof SLEEP_OCCURRENCE_STATUSES)[number];

export const SLEEP_LIFECYCLE_EVENT_TYPES = [
  "schedule_created",
  "schedule_updated",
  "sleep_started",
  "sleep_skipped_conflict",
  "sleep_resumed_warmup",
  "warmup_completed",
  "emergency_resumed",
  "schedule_paused",
  "schedule_resumed",
  "window_canceled",
  "caught_up_missed_cron",
  "provider_suspend_requested",
  "provider_suspend_confirmed",
  "provider_suspend_failed",
  "provider_resume_requested",
  "provider_resume_confirmed",
  "provider_resume_failed",
  "provider_state_reconciled",
] as const;
export type SleepLifecycleEventType =
  (typeof SLEEP_LIFECYCLE_EVENT_TYPES)[number];

export const SLEEP_PROVIDER_ACTION_TYPES = ["suspend", "resume"] as const;
export type SleepProviderActionType =
  (typeof SLEEP_PROVIDER_ACTION_TYPES)[number];

export const SLEEP_PROVIDER_ACTION_STATUSES = [
  "pending",
  "processing",
  "awaiting_confirmation",
  "succeeded",
  "failed",
  "canceled",
] as const;
export type SleepProviderActionStatus =
  (typeof SLEEP_PROVIDER_ACTION_STATUSES)[number];

export const SLEEP_PROVIDER_ACTION_TRIGGERS = [
  "cron_start",
  "cron_end",
  "emergency_resume",
  "schedule_paused",
  "schedule_disabled",
  "schedule_deleted",
  "window_canceled",
  "manual_retry",
  "reconciliation",
] as const;
export type SleepProviderActionTrigger =
  (typeof SLEEP_PROVIDER_ACTION_TRIGGERS)[number];

export const RENDER_SUSPEND_STATES = [
  "suspended",
  "not_suspended",
  "unknown",
] as const;
export type RenderSuspendState = (typeof RENDER_SUSPEND_STATES)[number];

export const SLEEP_DURATION_PRESETS_HOURS = [2, 4, 6, 8, 10, 12] as const;

export const SLEEP_DEFAULTS = {
  MAX_CONCURRENT_SLEEPING: 1,
  MIN_CONCURRENT_SLEEPING: 1,
  MAX_CONCURRENT_LIMIT: 20,
  QUIET_HOURS_START_MINUTE: 23 * 60, // 23:00
  QUIET_HOURS_END_MINUTE: 7 * 60, // 07:00
  MIN_DURATION_MINUTES: 30,
  MAX_DURATION_MINUTES: 24 * 60, // 1440m = 24h
  DEFAULT_DURATION_MINUTES: 8 * 60, // 8h
  DEFAULT_WARMUP_GRACE_SECONDS: 180,
  MIN_WARMUP_GRACE_SECONDS: 30,
  MAX_WARMUP_GRACE_SECONDS: 1800,
  PREVIEW_DAYS: 7,
  PROVIDER_ACTION_MAX_ATTEMPTS: 8,
  PROVIDER_ACTION_LEASE_TTL_SECONDS: 45,
  PROVIDER_CONFIRM_POLL_SECONDS: 20,
  PROVIDER_STUCK_TRANSITION_MINUTES: 15,
  PROVIDER_FAILED_RESUME_RECONCILE_MINUTES: 15,
} as const;

export const MONITORING_DEFAULTS = {
  INTERVAL_SECONDS: 60,
  MIN_INTERVAL_SECONDS: 60,
  MAX_INTERVAL_SECONDS: 3600,
  TIMEOUT_MS: 10_000,
  MIN_TIMEOUT_MS: 1_000,
  MAX_TIMEOUT_MS: 20_000,
  SLOW_THRESHOLD_MS: 2_000,
  MIN_SLOW_THRESHOLD_MS: 100,
  MAX_SLOW_THRESHOLD_MS: 20_000,
  FAILURE_THRESHOLD: 3,
  RECOVERY_THRESHOLD: 2,
  MIN_THRESHOLD: 1,
  MAX_THRESHOLD: 10,
  STALE_MULTIPLIER: 3,
  MAX_REDIRECT_HOPS: 3,
  MAX_RESPONSE_BODY_BYTES: 65_536, // 64 KiB cap for plain-text body assertion
  DEPLOYMENT_CORRELATION_WINDOW_MINUTES: 60,
  BATCH_LIMIT: 25,
  CONCURRENCY_LIMIT: 10,
  RUN_BUDGET_MS: 45_000,
  LEASE_TTL_SECONDS: 55,
  LEASE_LOCK_KEY: "pulsewatch:monitor-runner",
  OUTBOX_MAX_ATTEMPTS: 5,
  OUTBOX_BATCH_LIMIT: 10,
  MANUAL_CHECK_COOLDOWN_MS: 15_000,
} as const;

export const ANALYTICS_WINDOWS = {
  "24h": { label: "Last 24 hours", hours: 24 },
  "7d": { label: "Last 7 days", hours: 24 * 7 },
  "30d": { label: "Last 30 days", hours: 24 * 30 },
} as const;

export type AnalyticsWindowKey = keyof typeof ANALYTICS_WINDOWS;
