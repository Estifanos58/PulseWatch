-- =============================================================================
-- PulseWatch — Initial Database Schema (Migration 0001)
-- Compatible with Supabase PostgreSQL (15+)
-- All timestamps stored in UTC (timestamptz). All primary keys are UUIDs.
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Projects
-- -----------------------------------------------------------------------------
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  description text check (description is null or char_length(description) <= 500),
  is_public boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create index if not exists idx_projects_public_active
  on public.projects (sort_order, name)
  where is_public = true and archived_at is null;

create index if not exists idx_projects_active
  on public.projects (archived_at, sort_order, created_at desc);

-- -----------------------------------------------------------------------------
-- 2. Monitors
-- -----------------------------------------------------------------------------
create table if not exists public.monitors (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  type text not null check (type in ('frontend', 'backend', 'health', 'custom')),
  target_url text not null check (char_length(target_url) between 8 and 2048),
  http_method text not null default 'GET' check (http_method in ('GET', 'HEAD')),
  expected_status_codes integer[],
  expected_body_text text check (expected_body_text is null or char_length(expected_body_text) <= 200),
  interval_seconds integer not null default 60 check (interval_seconds between 60 and 3600),
  timeout_ms integer not null default 10000 check (timeout_ms between 1000 and 20000),
  slow_threshold_ms integer not null default 2000 check (slow_threshold_ms between 100 and 20000),
  failure_threshold integer not null default 3 check (failure_threshold between 1 and 10),
  recovery_threshold integer not null default 2 check (recovery_threshold between 1 and 10),
  is_active boolean not null default true,
  is_public boolean not null default false,
  current_status text not null default 'unknown' check (current_status in ('unknown', 'operational', 'degraded', 'down')),
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  consecutive_successes integer not null default 0 check (consecutive_successes >= 0),
  first_failure_at timestamptz,
  last_checked_at timestamptz,
  last_succeeded_at timestamptz,
  last_response_time_ms integer check (last_response_time_ms is null or last_response_time_ms >= 0),
  last_http_status integer,
  next_check_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_monitors_project_id
  on public.monitors (project_id);

create index if not exists idx_monitors_due
  on public.monitors (next_check_at asc)
  where is_active = true;

create index if not exists idx_monitors_public
  on public.monitors (project_id)
  where is_active = true and is_public = true;

-- -----------------------------------------------------------------------------
-- 3. Monitoring Runs (engine observability)
-- -----------------------------------------------------------------------------
create table if not exists public.monitoring_runs (
  id uuid primary key default gen_random_uuid(),
  trigger_source text not null default 'cron' check (trigger_source in ('cron', 'manual')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'completed', 'partial', 'failed', 'skipped')),
  monitors_due integer not null default 0 check (monitors_due >= 0),
  monitors_processed integer not null default 0 check (monitors_processed >= 0),
  checks_succeeded integer not null default 0 check (checks_succeeded >= 0),
  checks_failed integer not null default 0 check (checks_failed >= 0),
  error_summary text,
  created_at timestamptz not null default now()
);

create index if not exists idx_monitoring_runs_started_at
  on public.monitoring_runs (started_at desc);

-- -----------------------------------------------------------------------------
-- 4. Monitor Checks (append-only check history; 30-day retention target)
-- -----------------------------------------------------------------------------
create table if not exists public.monitor_checks (
  id uuid primary key default gen_random_uuid(),
  monitor_id uuid not null references public.monitors(id) on delete cascade,
  run_id uuid references public.monitoring_runs(id) on delete set null,
  scheduled_for timestamptz not null,
  started_at timestamptz not null,
  completed_at timestamptz not null,
  outcome text not null check (outcome in ('success', 'slow', 'failure', 'timeout')),
  http_status integer,
  response_time_ms integer check (response_time_ms is null or response_time_ms >= 0),
  error_code text,
  error_summary text,
  created_at timestamptz not null default now()
);

-- Idempotency guarantee: at most one persisted check per monitor per scheduled slot
create unique index if not exists idx_monitor_checks_idempotent_slot
  on public.monitor_checks (monitor_id, scheduled_for);

create index if not exists idx_monitor_checks_monitor_completed
  on public.monitor_checks (monitor_id, completed_at desc);

create index if not exists idx_monitor_checks_run_id
  on public.monitor_checks (run_id);

-- -----------------------------------------------------------------------------
-- 5. Incidents (confirmed outages; at most one open incident per monitor)
-- -----------------------------------------------------------------------------
create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(),
  monitor_id uuid not null references public.monitors(id) on delete cascade,
  state text not null default 'open' check (state in ('open', 'resolved')),
  started_at timestamptz not null,
  detected_at timestamptz not null,
  resolved_at timestamptz,
  reason_code text not null,
  summary text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_incidents_one_open_per_monitor
  on public.incidents (monitor_id)
  where state = 'open';

create index if not exists idx_incidents_monitor_detected
  on public.incidents (monitor_id, detected_at desc);

create index if not exists idx_incidents_state_detected
  on public.incidents (state, detected_at desc);

-- -----------------------------------------------------------------------------
-- 6. Notification Outbox (transactional, retryable alert delivery)
-- -----------------------------------------------------------------------------
create table if not exists public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  event_type text not null check (event_type in ('incident_opened', 'incident_resolved')),
  channel text not null default 'email' check (channel in ('email')),
  recipient text not null,
  idempotency_key text not null unique,
  delivery_status text not null default 'pending' check (delivery_status in ('pending', 'sending', 'sent', 'failed')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  provider_message_id text,
  last_error text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_notification_outbox_due
  on public.notification_outbox (next_attempt_at asc)
  where delivery_status in ('pending', 'sending');

create index if not exists idx_notification_outbox_incident
  on public.notification_outbox (incident_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 7. Monitoring Leases (atomic lock preventing overlapping scheduler runs)
-- -----------------------------------------------------------------------------
create table if not exists public.monitoring_leases (
  lock_key text primary key,
  owner_run_id uuid not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 8. Notification Settings (single-owner alert preferences)
-- -----------------------------------------------------------------------------
create table if not exists public.notification_settings (
  id text primary key default 'owner' check (id = 'owner'),
  alert_email text not null,
  notify_on_incident_open boolean not null default true,
  notify_on_incident_resolved boolean not null default true,
  last_test_email_at timestamptz,
  last_test_email_status text,
  last_test_email_message_id text,
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 9. Owner Access Control (single-row RLS anchor synced with OWNER_EMAIL)
-- -----------------------------------------------------------------------------
create table if not exists public.owner_access_control (
  id text primary key default 'owner' check (id = 'owner'),
  owner_email text not null,
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Updated-at trigger helper
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_projects_updated_at on public.projects;
create trigger trg_projects_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

drop trigger if exists trg_monitors_updated_at on public.monitors;
create trigger trg_monitors_updated_at
  before update on public.monitors
  for each row execute function public.set_updated_at();

drop trigger if exists trg_incidents_updated_at on public.incidents;
create trigger trg_incidents_updated_at
  before update on public.incidents
  for each row execute function public.set_updated_at();

drop trigger if exists trg_notification_outbox_updated_at on public.notification_outbox;
create trigger trg_notification_outbox_updated_at
  before update on public.notification_outbox
  for each row execute function public.set_updated_at();

drop trigger if exists trg_notification_settings_updated_at on public.notification_settings;
create trigger trg_notification_settings_updated_at
  before update on public.notification_settings
  for each row execute function public.set_updated_at();
