-- =============================================================================
-- PulseWatch — Row Level Security & Atomic RPC Functions (Migration 0002)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Single-Owner RLS Helper Function
-- Matches the authenticated Supabase JWT email against owner_access_control.
-- Service-role bypasses RLS for trusted background monitoring jobs.
-- -----------------------------------------------------------------------------
create or replace function public.is_pulsewatch_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.owner_access_control o
    where o.id = 'owner'
      and lower(trim(o.owner_email)) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
      and coalesce((auth.jwt() ->> 'email_verified')::boolean, true) = true
  );
$$;

-- Enable RLS on every table
alter table public.projects enable row level security;
alter table public.monitors enable row level security;
alter table public.monitoring_runs enable row level security;
alter table public.monitor_checks enable row level security;
alter table public.incidents enable row level security;
alter table public.notification_outbox enable row level security;
alter table public.monitoring_leases enable row level security;
alter table public.notification_settings enable row level security;
alter table public.owner_access_control enable row level security;

-- Owner policies (full CRUD for authenticated single owner)
drop policy if exists "owner_all_projects" on public.projects;
create policy "owner_all_projects" on public.projects
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

drop policy if exists "owner_all_monitors" on public.monitors;
create policy "owner_all_monitors" on public.monitors
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

drop policy if exists "owner_read_monitoring_runs" on public.monitoring_runs;
create policy "owner_read_monitoring_runs" on public.monitoring_runs
  for select to authenticated
  using (public.is_pulsewatch_owner());

drop policy if exists "owner_read_monitor_checks" on public.monitor_checks;
create policy "owner_read_monitor_checks" on public.monitor_checks
  for select to authenticated
  using (public.is_pulsewatch_owner());

drop policy if exists "owner_read_incidents" on public.incidents;
create policy "owner_read_incidents" on public.incidents
  for select to authenticated
  using (public.is_pulsewatch_owner());

drop policy if exists "owner_read_notification_outbox" on public.notification_outbox;
create policy "owner_read_notification_outbox" on public.notification_outbox
  for select to authenticated
  using (public.is_pulsewatch_owner());

drop policy if exists "owner_all_notification_settings" on public.notification_settings;
create policy "owner_all_notification_settings" on public.notification_settings
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

-- monitoring_leases and owner_access_control have NO authenticated/anon policies;
-- only the server-side service role may read or mutate them.

-- -----------------------------------------------------------------------------
-- 2. Atomic Lease Acquisition & Release
-- -----------------------------------------------------------------------------
create or replace function public.acquire_monitoring_lease(
  p_lock_key text,
  p_owner_run_id uuid,
  p_ttl_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expires_at timestamptz := now() + make_interval(secs => greatest(p_ttl_seconds, 10));
  v_acquired boolean := false;
begin
  insert into public.monitoring_leases (lock_key, owner_run_id, expires_at, updated_at)
  values (p_lock_key, p_owner_run_id, v_expires_at, now())
  on conflict (lock_key) do update
    set owner_run_id = excluded.owner_run_id,
        expires_at = excluded.expires_at,
        updated_at = now()
    where public.monitoring_leases.expires_at <= now();

  select (owner_run_id = p_owner_run_id)
    into v_acquired
  from public.monitoring_leases
  where lock_key = p_lock_key;

  return coalesce(v_acquired, false);
end;
$$;

create or replace function public.release_monitoring_lease(
  p_lock_key text,
  p_owner_run_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer := 0;
begin
  delete from public.monitoring_leases
  where lock_key = p_lock_key
    and owner_run_id = p_owner_run_id;

  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Atomic Check Persistence + Monitor Transition + Incident + Outbox
-- Runs inside a single database transaction so an incident is never created
-- without its notification outbox record, and duplicate check slots are no-ops.
-- -----------------------------------------------------------------------------
create or replace function public.record_monitor_check_and_transition(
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
  p_next_status text,
  p_consecutive_failures integer,
  p_consecutive_successes integer,
  p_first_failure_at timestamptz,
  p_next_check_at timestamptz,
  p_incident_action text, -- 'none' | 'open' | 'resolve'
  p_incident_started_at timestamptz,
  p_incident_reason_code text,
  p_incident_summary text,
  p_fallback_alert_email text,
  p_outbox_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_check_id uuid;
  v_incident_id uuid;
  v_outbox_id uuid;
  v_recipient text;
  v_notify_open boolean := true;
  v_notify_resolved boolean := true;
  v_idempotency_key text;
  v_is_success boolean := (p_outcome in ('success', 'slow'));
begin
  -- 1. Idempotently persist the check result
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

  -- If this scheduled slot was already processed, exit cleanly without duplicating transitions
  if v_check_id is null then
    return jsonb_build_object(
      'duplicate', true,
      'check_id', null,
      'incident_id', null,
      'outbox_id', null
    );
  end if;

  -- 2. Update monitor operational state
  update public.monitors
  set
    current_status = p_next_status,
    consecutive_failures = p_consecutive_failures,
    consecutive_successes = p_consecutive_successes,
    first_failure_at = p_first_failure_at,
    last_checked_at = p_completed_at,
    last_succeeded_at = case when v_is_success then p_completed_at else last_succeeded_at end,
    last_response_time_ms = p_response_time_ms,
    last_http_status = p_http_status,
    next_check_at = p_next_check_at
  where id = p_monitor_id;

  -- Load notification settings (fall back to server env default if row not yet created)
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

  -- 3. Handle confirmed outage (open incident + outbox in same transaction)
  if p_incident_action = 'open' then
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
      coalesce(p_incident_started_at, p_completed_at),
      p_completed_at,
      coalesce(p_incident_reason_code, 'http_error'),
      coalesce(p_incident_summary, 'Confirmed monitor outage')
    )
    on conflict (monitor_id) where (state = 'open') do nothing
    returning id into v_incident_id;

    if v_incident_id is not null and v_notify_open and v_recipient is not null and trim(v_recipient) <> '' then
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
          'incident_started_at', coalesce(p_incident_started_at, p_completed_at),
          'incident_detected_at', p_completed_at
        )
      )
      on conflict (idempotency_key) do nothing
      returning id into v_outbox_id;
    end if;

  -- 4. Handle confirmed recovery (resolve open incident + recovery outbox in same transaction)
  elsif p_incident_action = 'resolve' then
    update public.incidents
    set
      state = 'resolved',
      resolved_at = p_completed_at
    where monitor_id = p_monitor_id
      and state = 'open'
    returning id into v_incident_id;

    if v_incident_id is not null and v_notify_resolved and v_recipient is not null and trim(v_recipient) <> '' then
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
          'incident_resolved_at', p_completed_at
        )
      )
      on conflict (idempotency_key) do nothing
      returning id into v_outbox_id;
    end if;
  end if;

  return jsonb_build_object(
    'duplicate', false,
    'check_id', v_check_id,
    'incident_id', v_incident_id,
    'outbox_id', v_outbox_id
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Atomic Notification Outbox Claim (FOR UPDATE SKIP LOCKED)
-- Prevents concurrent dispatcher runs from double-sending the same alert.
-- -----------------------------------------------------------------------------
create or replace function public.claim_due_notifications(p_limit integer default 10)
returns setof public.notification_outbox
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with due as (
    select id
    from public.notification_outbox
    where (
      delivery_status = 'pending'
      and next_attempt_at <= now()
    ) or (
      delivery_status = 'sending'
      and updated_at <= now() - interval '2 minutes'
    )
    order by next_attempt_at asc
    limit greatest(p_limit, 1)
    for update skip locked
  )
  update public.notification_outbox o
  set
    delivery_status = 'sending',
    attempt_count = o.attempt_count + 1,
    updated_at = now()
  from due
  where o.id = due.id
  returning o.*;
end;
$$;

-- Restrict RPC execution to service_role only
revoke all on function public.acquire_monitoring_lease(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.acquire_monitoring_lease(text, uuid, integer) to service_role;

revoke all on function public.release_monitoring_lease(text, uuid) from public, anon, authenticated;
grant execute on function public.release_monitoring_lease(text, uuid) to service_role;

revoke all on function public.record_monitor_check_and_transition(
  uuid, uuid, timestamptz, timestamptz, timestamptz, text, integer, integer,
  text, text, text, integer, integer, timestamptz, timestamptz, text,
  timestamptz, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.record_monitor_check_and_transition(
  uuid, uuid, timestamptz, timestamptz, timestamptz, text, integer, integer,
  text, text, text, integer, integer, timestamptz, timestamptz, text,
  timestamptz, text, text, text, jsonb
) to service_role;

revoke all on function public.claim_due_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_due_notifications(integer) to service_role;
