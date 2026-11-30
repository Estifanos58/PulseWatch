-- =============================================================================
-- PulseWatch — Deployment Intelligence, Maintenance Windows & Organization
-- (Migration 0004)
-- Strictly additive & backward-compatible. Preserves all existing projects,
-- monitors, check history, incidents, and notification outbox records.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Project Organization Metadata (Environment, Category, Tags)
-- -----------------------------------------------------------------------------
alter table public.projects
  add column if not exists environment text not null default 'production'
    check (environment in ('production', 'staging', 'development', 'other'));

alter table public.projects
  add column if not exists category text
    check (category is null or char_length(trim(category)) <= 60);

alter table public.projects
  add column if not exists tags text[] not null default '{}'::text[];

create index if not exists idx_projects_environment
  on public.projects (environment)
  where archived_at is null;

-- -----------------------------------------------------------------------------
-- 2. Deployment Integrations (Vercel & Render project/service bindings)
-- One PulseWatch project can attach multiple providers/services (e.g. Vercel
-- frontend + Render backend API).
-- -----------------------------------------------------------------------------
create table if not exists public.deployment_integrations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  provider text not null check (provider in ('vercel', 'render')),
  provider_project_id text not null check (char_length(trim(provider_project_id)) between 1 and 160),
  provider_project_name text check (provider_project_name is null or char_length(trim(provider_project_name)) <= 160),
  display_label text not null check (char_length(trim(display_label)) between 1 and 120),
  default_environment text not null default 'production'
    check (default_environment in ('production', 'staging', 'preview')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_deployment_integrations_provider_external
  on public.deployment_integrations (provider, provider_project_id);

create index if not exists idx_deployment_integrations_project
  on public.deployment_integrations (project_id, created_at desc);

drop trigger if exists trg_deployment_integrations_updated_at on public.deployment_integrations;
create trigger trg_deployment_integrations_updated_at
  before update on public.deployment_integrations
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. Deployments (Full normalized deployment lifecycle history)
-- -----------------------------------------------------------------------------
create table if not exists public.deployments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  integration_id uuid references public.deployment_integrations(id) on delete set null,
  provider text not null check (provider in ('vercel', 'render')),
  external_deployment_id text not null check (char_length(trim(external_deployment_id)) between 1 and 180),
  provider_project_id text not null check (char_length(trim(provider_project_id)) between 1 and 160),
  environment text not null default 'production'
    check (environment in ('production', 'staging', 'preview')),
  status text not null check (status in ('queued', 'building', 'ready', 'error', 'canceled')),
  provider_status text,
  branch text,
  commit_sha text,
  commit_message text,
  deployment_url text,
  inspector_url text,
  started_at timestamptz,
  completed_at timestamptz,
  last_event_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_deployments_provider_external_id
  on public.deployments (provider, external_deployment_id);

create index if not exists idx_deployments_project_timeline
  on public.deployments (project_id, created_at desc);

create index if not exists idx_deployments_status_created
  on public.deployments (status, created_at desc);

create index if not exists idx_deployments_provider_env_created
  on public.deployments (provider, environment, created_at desc);

drop trigger if exists trg_deployments_updated_at on public.deployments;
create trigger trg_deployments_updated_at
  before update on public.deployments
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Deployment Webhook Events (Replay/idempotency + failure observability)
-- Never stores raw secrets or sensitive webhook payloads.
-- -----------------------------------------------------------------------------
create table if not exists public.deployment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('vercel', 'render')),
  webhook_event_id text not null check (char_length(trim(webhook_event_id)) between 1 and 200),
  event_type text not null,
  external_deployment_id text,
  provider_project_id text,
  project_id uuid references public.projects(id) on delete set null,
  processing_status text not null
    check (processing_status in ('processed', 'ignored', 'duplicate', 'rejected', 'failed')),
  error_summary text,
  event_timestamp timestamptz,
  received_at timestamptz not null default now()
);

create unique index if not exists idx_deployment_webhook_events_idempotency
  on public.deployment_webhook_events (provider, webhook_event_id);

create index if not exists idx_deployment_webhook_events_recent
  on public.deployment_webhook_events (received_at desc);

create index if not exists idx_deployment_webhook_events_failures
  on public.deployment_webhook_events (processing_status, received_at desc)
  where processing_status in ('rejected', 'failed');

-- -----------------------------------------------------------------------------
-- 5. Scheduled Maintenance Windows
-- Suppresses outage notifications during scheduled maintenance while continuing
-- to execute and record genuine health checks and status history.
-- -----------------------------------------------------------------------------
create table if not exists public.maintenance_windows (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 140),
  notes text check (notes is null or char_length(notes) <= 500),
  scope text not null default 'project' check (scope in ('project', 'monitors')),
  monitor_ids uuid[] not null default '{}'::uuid[],
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  timezone text not null default 'UTC' check (char_length(trim(timezone)) between 1 and 80),
  suppress_notifications boolean not null default true,
  canceled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_maintenance_window_range check (ends_at > starts_at)
);

create index if not exists idx_maintenance_windows_active_lookup
  on public.maintenance_windows (project_id, starts_at, ends_at)
  where canceled_at is null;

drop trigger if exists trg_maintenance_windows_updated_at on public.maintenance_windows;
create trigger trg_maintenance_windows_updated_at
  before update on public.maintenance_windows
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. Safely Extend Notification Outbox & Settings for Deployment Alerts
-- -----------------------------------------------------------------------------
alter table public.notification_outbox
  alter column incident_id drop not null;

alter table public.notification_outbox
  add column if not exists deployment_id uuid references public.deployments(id) on delete cascade;

do $do$
declare
  v_constraint_name text;
begin
  -- Drop previous event_type CHECK constraint safely regardless of generated name
  for v_constraint_name in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'notification_outbox'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%event_type%'
  loop
    execute format('alter table public.notification_outbox drop constraint %I', v_constraint_name);
  end loop;
end;
$do$;

alter table public.notification_outbox
  add constraint chk_notification_outbox_event_type
  check (
    event_type in (
      'incident_opened',
      'incident_resolved',
      'deployment_failed',
      'deployment_succeeded',
      'deployment_canceled'
    )
  );

do $do$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'chk_notification_outbox_subject_ref'
      and conrelid = 'public.notification_outbox'::regclass
  ) then
    alter table public.notification_outbox
      add constraint chk_notification_outbox_subject_ref
      check (incident_id is not null or deployment_id is not null);
  end if;
end;
$do$;

create index if not exists idx_notification_outbox_deployment
  on public.notification_outbox (deployment_id, created_at desc)
  where deployment_id is not null;

alter table public.notification_settings
  add column if not exists notify_on_deployment_failed boolean not null default true;

alter table public.notification_settings
  add column if not exists notify_on_deployment_succeeded boolean not null default false;

alter table public.notification_settings
  add column if not exists notify_on_deployment_canceled boolean not null default false;

-- -----------------------------------------------------------------------------
-- 7. Row Level Security for New Tables (Consistent Single-Owner Access)
-- -----------------------------------------------------------------------------
alter table public.deployment_integrations enable row level security;
alter table public.deployments enable row level security;
alter table public.deployment_webhook_events enable row level security;
alter table public.maintenance_windows enable row level security;

drop policy if exists "owner_all_deployment_integrations" on public.deployment_integrations;
create policy "owner_all_deployment_integrations" on public.deployment_integrations
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

drop policy if exists "owner_read_deployments" on public.deployments;
create policy "owner_read_deployments" on public.deployments
  for select to authenticated
  using (public.is_pulsewatch_owner());

drop policy if exists "owner_read_deployment_webhook_events" on public.deployment_webhook_events;
create policy "owner_read_deployment_webhook_events" on public.deployment_webhook_events
  for select to authenticated
  using (public.is_pulsewatch_owner());

drop policy if exists "owner_all_maintenance_windows" on public.maintenance_windows;
create policy "owner_all_maintenance_windows" on public.maintenance_windows
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

-- -----------------------------------------------------------------------------
-- 8. Update apply_monitor_check_atomic to Respect Scheduled Maintenance Windows
-- Health checks, monitor status, and incidents are ALWAYS recorded honestly;
-- only outage email alerts are suppressed during an active maintenance window.
-- -----------------------------------------------------------------------------
create or replace function public.apply_monitor_check_atomic(
  p_monitor_id uuid,
  p_run_id uuid,
  p_scheduled_for timestamptz,
  p_started_at timestamptz,
  p_completed_at timestamptz,
  p_outcome text,
  p_http_status integer,
  p_response_time_ms integer,
  p_error_code text,
  p_error_summary text,
  p_expected_config_version integer,
  p_fallback_alert_email text,
  p_outbox_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_monitor public.monitors%rowtype;
  v_check_id uuid;
  v_has_open_incident boolean := false;
  v_is_success boolean := (p_outcome in ('success', 'slow'));
  v_healthy_status text := case when p_outcome = 'slow' then 'degraded' else 'operational' end;
  v_failure_threshold integer;
  v_recovery_threshold integer;
  v_next_status text;
  v_next_failures integer;
  v_next_successes integer;
  v_first_failure_at timestamptz;
  v_next_check_at timestamptz;
  v_incident_action text := 'none';
  v_incident_started_at timestamptz := null;
  v_incident_id uuid := null;
  v_outbox_id uuid := null;
  v_recipient text;
  v_notify_open boolean := true;
  v_notify_resolved boolean := true;
  v_idempotency_key text;
  v_in_maintenance boolean := false;
  v_had_open_alert boolean := false;
  v_suppressed_by_maintenance boolean := false;
begin
  -- 1. Lock the monitor row exclusively
  select *
    into v_monitor
  from public.monitors
  where id = p_monitor_id
  for update;

  if not found then
    return jsonb_build_object(
      'applied', false,
      'reason', 'monitor_not_found',
      'duplicate', false,
      'stale_out_of_order', false,
      'config_changed', false
    );
  end if;

  -- 2. Reject state overwrite if monitor target configuration changed mid-flight
  if p_expected_config_version is not null
     and v_monitor.config_version <> p_expected_config_version then
    return jsonb_build_object(
      'applied', false,
      'reason', 'config_version_mismatch',
      'duplicate', false,
      'stale_out_of_order', false,
      'config_changed', true,
      'next_status', v_monitor.current_status,
      'incident_action', 'none'
    );
  end if;

  -- 3. Idempotently insert check record for (monitor_id, scheduled_for)
  insert into public.monitor_checks (
    monitor_id,
    run_id,
    scheduled_for,
    started_at,
    completed_at,
    outcome,
    http_status,
    response_time_ms,
    error_code,
    error_summary
  )
  values (
    p_monitor_id,
    p_run_id,
    p_scheduled_for,
    p_started_at,
    p_completed_at,
    p_outcome,
    p_http_status,
    p_response_time_ms,
    p_error_code,
    p_error_summary
  )
  on conflict (monitor_id, scheduled_for) do nothing
  returning id into v_check_id;

  if v_check_id is null then
    return jsonb_build_object(
      'applied', false,
      'reason', 'duplicate_slot',
      'duplicate', true,
      'stale_out_of_order', false,
      'config_changed', false,
      'check_id', null,
      'next_status', v_monitor.current_status,
      'incident_action', 'none'
    );
  end if;

  -- 4. Guard against out-of-order results overwriting fresher monitor state
  if v_monitor.last_checked_at is not null
     and p_completed_at < v_monitor.last_checked_at then
    return jsonb_build_object(
      'applied', false,
      'reason', 'out_of_order_result',
      'duplicate', false,
      'stale_out_of_order', true,
      'config_changed', false,
      'check_id', v_check_id,
      'next_status', v_monitor.current_status,
      'incident_action', 'none'
    );
  end if;

  -- 5. Evaluate canonical MASTER_PLAN §5.3 state machine inside row lock
  select exists (
    select 1
    from public.incidents
    where monitor_id = p_monitor_id
      and state = 'open'
  ) into v_has_open_incident;

  v_failure_threshold := greatest(1, v_monitor.failure_threshold);
  v_recovery_threshold := greatest(1, v_monitor.recovery_threshold);

  if not v_is_success then
    v_next_failures := v_monitor.consecutive_failures + 1;
    v_next_successes := 0;
    v_first_failure_at := case
      when v_monitor.consecutive_failures = 0 or v_monitor.first_failure_at is null
        then p_completed_at
      else v_monitor.first_failure_at
    end;

    if v_monitor.current_status = 'down' or v_has_open_incident then
      v_next_status := 'down';
      v_incident_action := 'none';
    elsif v_next_failures >= v_failure_threshold then
      v_next_status := 'down';
      v_incident_action := 'open';
      v_incident_started_at := v_first_failure_at;
    else
      v_next_status := 'degraded';
      v_incident_action := 'none';
    end if;
  else
    v_next_failures := 0;
    v_next_successes := v_monitor.consecutive_successes + 1;
    v_first_failure_at := null;

    if v_monitor.current_status = 'down' or v_has_open_incident then
      if v_next_successes >= v_recovery_threshold then
        v_next_status := v_healthy_status;
        v_incident_action := case when v_has_open_incident then 'resolve' else 'none' end;
      else
        v_next_status := 'down';
        v_incident_action := 'none';
      end if;
    else
      v_next_status := v_healthy_status;
      v_incident_action := 'none';
    end if;
  end if;

  v_next_check_at := p_completed_at + make_interval(secs => greatest(v_monitor.interval_seconds, 60));

  -- 6. Update monitor operational state (always genuine, never faked during maintenance)
  update public.monitors
  set
    current_status = v_next_status,
    consecutive_failures = v_next_failures,
    consecutive_successes = v_next_successes,
    first_failure_at = v_first_failure_at,
    last_checked_at = p_completed_at,
    last_succeeded_at = case when v_is_success then p_completed_at else last_succeeded_at end,
    last_response_time_ms = p_response_time_ms,
    last_http_status = p_http_status,
    next_check_at = v_next_check_at
  where id = p_monitor_id;

  -- Check if an active, non-canceled maintenance window suppresses notifications
  select exists (
    select 1
    from public.maintenance_windows mw
    where mw.project_id = v_monitor.project_id
      and mw.canceled_at is null
      and mw.suppress_notifications = true
      and mw.starts_at <= p_completed_at
      and mw.ends_at > p_completed_at
      and (
        mw.scope = 'project'
        or (mw.scope = 'monitors' and p_monitor_id = any(mw.monitor_ids))
      )
  ) into v_in_maintenance;

  -- 7. Load notification settings
  select
    alert_email,
    notify_on_incident_open,
    notify_on_incident_resolved
  into v_recipient, v_notify_open, v_notify_resolved
  from public.notification_settings
  where id = 'owner';

  if v_recipient is null or trim(v_recipient) = '' then
    v_recipient := p_fallback_alert_email;
  end if;

  -- 8. Apply transactional incident + outbox mutation
  if v_incident_action = 'open' then
    insert into public.incidents (
      monitor_id,
      state,
      started_at,
      detected_at,
      reason_code,
      summary
    )
    values (
      p_monitor_id,
      'open',
      coalesce(v_incident_started_at, p_completed_at),
      p_completed_at,
      coalesce(p_error_code, 'http_error'),
      coalesce(p_error_summary, 'Confirmed monitor outage')
    )
    on conflict (monitor_id) where (state = 'open') do nothing
    returning id into v_incident_id;

    if v_incident_id is not null and v_in_maintenance then
      v_suppressed_by_maintenance := true;
    elsif v_incident_id is not null and v_notify_open and v_recipient is not null and trim(v_recipient) <> '' then
      v_idempotency_key := 'incident_opened:' || v_incident_id::text;
      insert into public.notification_outbox (
        incident_id,
        event_type,
        channel,
        recipient,
        idempotency_key,
        delivery_status,
        next_attempt_at,
        payload
      )
      values (
        v_incident_id,
        'incident_opened',
        'email',
        v_recipient,
        v_idempotency_key,
        'pending',
        now(),
        coalesce(p_outbox_payload, '{}'::jsonb) || jsonb_build_object(
          'consecutive_failures', v_next_failures,
          'current_status', v_next_status,
          'incident_started_at', coalesce(v_incident_started_at, p_completed_at),
          'incident_detected_at', p_completed_at
        )
      )
      on conflict (idempotency_key) do nothing
      returning id into v_outbox_id;
    end if;

  elsif v_incident_action = 'resolve' then
    update public.incidents
    set
      state = 'resolved',
      resolved_at = p_completed_at
    where monitor_id = p_monitor_id
      and state = 'open'
    returning id into v_incident_id;

    if v_incident_id is not null then
      select exists (
        select 1
        from public.notification_outbox
        where incident_id = v_incident_id
          and event_type = 'incident_opened'
      ) into v_had_open_alert;

      if v_in_maintenance and not v_had_open_alert then
        v_suppressed_by_maintenance := true;
      elsif v_notify_resolved and v_recipient is not null and trim(v_recipient) <> '' then
        v_idempotency_key := 'incident_resolved:' || v_incident_id::text;
        insert into public.notification_outbox (
          incident_id,
          event_type,
          channel,
          recipient,
          idempotency_key,
          delivery_status,
          next_attempt_at,
          payload
        )
        values (
          v_incident_id,
          'incident_resolved',
          'email',
          v_recipient,
          v_idempotency_key,
          'pending',
          now(),
          coalesce(p_outbox_payload, '{}'::jsonb) || jsonb_build_object(
            'current_status', v_next_status,
            'incident_resolved_at', p_completed_at
          )
        )
        on conflict (idempotency_key) do nothing
        returning id into v_outbox_id;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'applied', true,
    'reason', null,
    'duplicate', false,
    'stale_out_of_order', false,
    'config_changed', false,
    'notification_suppressed_by_maintenance', v_suppressed_by_maintenance,
    'check_id', v_check_id,
    'next_status', v_next_status,
    'consecutive_failures', v_next_failures,
    'consecutive_successes', v_next_successes,
    'incident_action', v_incident_action,
    'incident_id', v_incident_id,
    'outbox_id', v_outbox_id
  );
end;
$fn$;

-- -----------------------------------------------------------------------------
-- 9. Atomic Deployment Webhook Persistence & Transactional Outbox RPC
-- Enforces webhook event idempotency, monotonic status progression (safe against
-- repeated and out-of-order deliveries), and transactional notification queuing.
-- -----------------------------------------------------------------------------
create or replace function public.upsert_deployment_event_atomic(
  p_provider text,
  p_webhook_event_id text,
  p_event_type text,
  p_provider_project_id text,
  p_external_deployment_id text,
  p_status text,
  p_provider_status text,
  p_environment text,
  p_branch text,
  p_commit_sha text,
  p_commit_message text,
  p_deployment_url text,
  p_inspector_url text,
  p_started_at timestamptz,
  p_completed_at timestamptz,
  p_event_timestamp timestamptz,
  p_metadata jsonb default '{}'::jsonb,
  p_fallback_alert_email text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_event_row_id uuid;
  v_integration public.deployment_integrations%rowtype;
  v_project_name text;
  v_existing public.deployments%rowtype;
  v_deployment_id uuid;
  v_effective_env text;
  v_existing_rank integer := 0;
  v_incoming_rank integer := 0;
  v_prev_status text := null;
  v_outbox_id uuid := null;
  v_outbox_event_type text := null;
  v_recipient text;
  v_notify_failed boolean := true;
  v_notify_succeeded boolean := false;
  v_notify_canceled boolean := false;
  v_idempotency_key text;
begin
  -- 1. Match active integration for (provider, provider_project_id)
  select *
    into v_integration
  from public.deployment_integrations
  where provider = p_provider
    and provider_project_id = p_provider_project_id
    and is_active = true
  limit 1;

  -- 2. Idempotently record webhook event delivery
  insert into public.deployment_webhook_events (
    provider,
    webhook_event_id,
    event_type,
    external_deployment_id,
    provider_project_id,
    project_id,
    processing_status,
    event_timestamp
  )
  values (
    p_provider,
    p_webhook_event_id,
    p_event_type,
    p_external_deployment_id,
    p_provider_project_id,
    v_integration.project_id,
    case when v_integration.id is not null then 'processed' else 'ignored' end,
    p_event_timestamp
  )
  on conflict (provider, webhook_event_id) do nothing
  returning id into v_event_row_id;

  if v_event_row_id is null then
    return jsonb_build_object(
      'applied', false,
      'duplicate', true,
      'ignored', false,
      'out_of_order', false,
      'deployment_id', null,
      'project_id', v_integration.project_id,
      'outbox_id', null
    );
  end if;

  if v_integration.id is null then
    return jsonb_build_object(
      'applied', false,
      'duplicate', false,
      'ignored', true,
      'reason', 'unregistered_provider_project',
      'out_of_order', false,
      'deployment_id', null,
      'project_id', null,
      'outbox_id', null
    );
  end if;

  select name into v_project_name
  from public.projects
  where id = v_integration.project_id;

  v_effective_env := coalesce(nullif(trim(p_environment), ''), v_integration.default_environment, 'production');

  -- 3. Lock existing deployment row if present
  select *
    into v_existing
  from public.deployments
  where provider = p_provider
    and external_deployment_id = p_external_deployment_id
  for update;

  v_incoming_rank := case p_status
    when 'queued' then 1
    when 'building' then 2
    else 3
  end;

  if found then
    v_prev_status := v_existing.status;
    v_existing_rank := case v_existing.status
      when 'queued' then 1
      when 'building' then 2
      else 3
    end;

    -- Guard against out-of-order deliveries regressing a terminal or newer state
    if v_existing_rank = 3 and v_incoming_rank < 3 then
      return jsonb_build_object(
        'applied', false,
        'duplicate', false,
        'ignored', false,
        'out_of_order', true,
        'deployment_id', v_existing.id,
        'project_id', v_existing.project_id,
        'status', v_existing.status,
        'outbox_id', null
      );
    end if;

    if p_event_timestamp < v_existing.last_event_at and v_incoming_rank <= v_existing_rank then
      return jsonb_build_object(
        'applied', false,
        'duplicate', false,
        'ignored', false,
        'out_of_order', true,
        'deployment_id', v_existing.id,
        'project_id', v_existing.project_id,
        'status', v_existing.status,
        'outbox_id', null
      );
    end if;

    update public.deployments
    set
      status = p_status,
      provider_status = coalesce(p_provider_status, provider_status),
      environment = v_effective_env,
      branch = coalesce(nullif(trim(p_branch), ''), branch),
      commit_sha = coalesce(nullif(trim(p_commit_sha), ''), commit_sha),
      commit_message = coalesce(nullif(trim(p_commit_message), ''), commit_message),
      deployment_url = coalesce(nullif(trim(p_deployment_url), ''), deployment_url),
      inspector_url = coalesce(nullif(trim(p_inspector_url), ''), inspector_url),
      started_at = coalesce(started_at, p_started_at),
      completed_at = coalesce(p_completed_at, completed_at),
      last_event_at = greatest(last_event_at, p_event_timestamp),
      metadata = coalesce(metadata, '{}'::jsonb) || coalesce(p_metadata, '{}'::jsonb)
    where id = v_existing.id
    returning id into v_deployment_id;
  else
    insert into public.deployments (
      project_id,
      integration_id,
      provider,
      external_deployment_id,
      provider_project_id,
      environment,
      status,
      provider_status,
      branch,
      commit_sha,
      commit_message,
      deployment_url,
      inspector_url,
      started_at,
      completed_at,
      last_event_at,
      metadata
    )
    values (
      v_integration.project_id,
      v_integration.id,
      p_provider,
      p_external_deployment_id,
      p_provider_project_id,
      v_effective_env,
      p_status,
      p_provider_status,
      nullif(trim(p_branch), ''),
      nullif(trim(p_commit_sha), ''),
      nullif(trim(p_commit_message), ''),
      nullif(trim(p_deployment_url), ''),
      nullif(trim(p_inspector_url), ''),
      coalesce(p_started_at, p_event_timestamp),
      p_completed_at,
      p_event_timestamp,
      coalesce(p_metadata, '{}'::jsonb)
    )
    returning id into v_deployment_id;
  end if;

  -- 4. Transactional notification outbox for production terminal transitions only
  if v_effective_env = 'production' and (v_prev_status is null or v_prev_status <> p_status) then
    if p_status = 'error' then
      v_outbox_event_type := 'deployment_failed';
    elsif p_status = 'ready' then
      v_outbox_event_type := 'deployment_succeeded';
    elsif p_status = 'canceled' then
      v_outbox_event_type := 'deployment_canceled';
    end if;

    if v_outbox_event_type is not null then
      select
        alert_email,
        notify_on_deployment_failed,
        notify_on_deployment_succeeded,
        notify_on_deployment_canceled
      into v_recipient, v_notify_failed, v_notify_succeeded, v_notify_canceled
      from public.notification_settings
      where id = 'owner';

      if v_recipient is null or trim(v_recipient) = '' then
        v_recipient := p_fallback_alert_email;
      end if;

      if v_recipient is not null and trim(v_recipient) <> '' and (
        (v_outbox_event_type = 'deployment_failed' and coalesce(v_notify_failed, true))
        or (v_outbox_event_type = 'deployment_succeeded' and coalesce(v_notify_succeeded, false))
        or (v_outbox_event_type = 'deployment_canceled' and coalesce(v_notify_canceled, false))
      ) then
        v_idempotency_key := v_outbox_event_type || ':' || v_deployment_id::text;
        insert into public.notification_outbox (
          deployment_id,
          event_type,
          channel,
          recipient,
          idempotency_key,
          delivery_status,
          next_attempt_at,
          payload
        )
        values (
          v_deployment_id,
          v_outbox_event_type,
          'email',
          v_recipient,
          v_idempotency_key,
          'pending',
          now(),
          jsonb_build_object(
            'project_id', v_integration.project_id,
            'project_name', coalesce(v_project_name, 'Project'),
            'integration_label', v_integration.display_label,
            'provider', p_provider,
            'environment', v_effective_env,
            'status', p_status,
            'external_deployment_id', p_external_deployment_id,
            'branch', nullif(trim(p_branch), ''),
            'commit_sha', nullif(trim(p_commit_sha), ''),
            'commit_message', nullif(trim(p_commit_message), ''),
            'deployment_url', nullif(trim(p_deployment_url), ''),
            'inspector_url', nullif(trim(p_inspector_url), ''),
            'event_timestamp', p_event_timestamp
          )
        )
        on conflict (idempotency_key) do nothing
        returning id into v_outbox_id;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'applied', true,
    'duplicate', false,
    'ignored', false,
    'out_of_order', false,
    'deployment_id', v_deployment_id,
    'project_id', v_integration.project_id,
    'status', p_status,
    'outbox_id', v_outbox_id
  );
end;
$fn$;

revoke all on function public.upsert_deployment_event_atomic(
  text, text, text, text, text, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, timestamptz, jsonb, text
) from public, anon, authenticated;
grant execute on function public.upsert_deployment_event_atomic(
  text, text, text, text, text, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, timestamptz, jsonb, text
) to service_role;
