-- =============================================================================
-- PulseWatch — Production Hardening Migration (Migration 0003)
-- Additive & backward-compatible. Preserves all existing projects, monitors,
-- check history, incidents, and notification outbox records.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Monitor Configuration Version (protects in-flight checks from overwriting
--    reset state when a monitor's target configuration changes)
-- -----------------------------------------------------------------------------
alter table public.monitors
  add column if not exists config_version integer not null default 1
  check (config_version >= 1);

-- -----------------------------------------------------------------------------
-- 2. Harden Single-Owner RLS Helper (verify confirmed, unbanned auth.users row)
-- -----------------------------------------------------------------------------
create or replace function public.is_pulsewatch_owner()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.owner_access_control o
    join auth.users u
      on lower(trim(u.email)) = lower(trim(o.owner_email))
    where o.id = 'owner'
      and auth.role() = 'authenticated'
      and auth.uid() is not null
      and u.id = auth.uid()
      and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until <= now())
  );
$$;

-- -----------------------------------------------------------------------------
-- 3. Per-Monitor Execution Lease Helpers (prevent manual vs scheduled overlap)
-- -----------------------------------------------------------------------------
create or replace function public.acquire_monitor_check_lease(
  p_monitor_id uuid,
  p_owner_run_id uuid,
  p_ttl_seconds integer default 35
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.acquire_monitoring_lease(
    'pulsewatch:monitor:' || p_monitor_id::text,
    p_owner_run_id,
    greatest(p_ttl_seconds, 10)
  );
end;
$$;

create or replace function public.release_monitor_check_lease(
  p_monitor_id uuid,
  p_owner_run_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.release_monitoring_lease(
    'pulsewatch:monitor:' || p_monitor_id::text,
    p_owner_run_id
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Atomic Row-Locked State Transition RPC
-- Acquires FOR UPDATE lock on public.monitors, enforces check-slot idempotency,
-- guards against out-of-order completions & target-config races, evaluates the
-- canonical MASTER_PLAN §5.3 state machine inside the transaction, and writes
-- incidents + notification_outbox atomically.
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
as $$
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
begin
  -- 1. Lock the monitor row exclusively to serialize concurrent manual/scheduled checks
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

  -- 2. Reject state overwrite if the monitor's target configuration changed mid-flight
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

  -- 6. Update monitor operational state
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
          'current_status', v_next_status,
          'incident_resolved_at', p_completed_at
        )
      )
      on conflict (idempotency_key) do nothing
      returning id into v_outbox_id;
    end if;
  end if;

  return jsonb_build_object(
    'applied', true,
    'reason', null,
    'duplicate', false,
    'stale_out_of_order', false,
    'config_changed', false,
    'check_id', v_check_id,
    'next_status', v_next_status,
    'consecutive_failures', v_next_failures,
    'consecutive_successes', v_next_successes,
    'incident_action', v_incident_action,
    'incident_id', v_incident_id,
    'outbox_id', v_outbox_id
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Complete PostgreSQL-Side Historical Analytics Aggregation (24h, 7d, 30d)
-- Eliminates 500 / 5,000 / 10,000 client-side row truncation limits.
-- -----------------------------------------------------------------------------
create or replace function public.get_monitor_window_analytics(
  p_monitor_ids uuid[],
  p_now timestamptz default now()
)
returns table (
  monitor_id uuid,
  window_key text,
  total_checks bigint,
  successful_checks bigint,
  slow_checks bigint,
  failed_checks bigint,
  expected_checks bigint,
  availability_percent numeric(6,2),
  coverage_percent numeric(6,2),
  average_response_time_ms integer,
  latest_response_time_ms integer,
  min_response_time_ms integer,
  max_response_time_ms integer
)
language sql
stable
security definer
set search_path = public
as $$
  with windows(window_key, window_hours) as (
    values
      ('24h'::text, 24),
      ('7d'::text, 168),
      ('30d'::text, 720)
  ),
  target_monitors as (
    select
      m.id,
      greatest(m.interval_seconds, 60) as interval_seconds,
      m.created_at
    from public.monitors m
    where m.id = any(p_monitor_ids)
  ),
  monitor_windows as (
    select
      tm.id as monitor_id,
      w.window_key,
      p_now - make_interval(hours => w.window_hours) as window_start,
      tm.interval_seconds,
      greatest(
        0,
        extract(epoch from (p_now - greatest(p_now - make_interval(hours => w.window_hours), tm.created_at)))
      ) as effective_elapsed_seconds
    from target_monitors tm
    cross join windows w
  ),
  agg as (
    select
      mw.monitor_id,
      mw.window_key,
      mw.interval_seconds,
      mw.effective_elapsed_seconds,
      count(c.id)::bigint as total_checks,
      count(c.id) filter (where c.outcome = 'success')::bigint as successful_checks,
      count(c.id) filter (where c.outcome = 'slow')::bigint as slow_checks,
      count(c.id) filter (where c.outcome in ('failure', 'timeout'))::bigint as failed_checks,
      round(avg(c.response_time_ms))::integer as average_response_time_ms,
      min(c.response_time_ms)::integer as min_response_time_ms,
      max(c.response_time_ms)::integer as max_response_time_ms,
      (
        select lc.response_time_ms
        from public.monitor_checks lc
        where lc.monitor_id = mw.monitor_id
          and lc.completed_at >= mw.window_start
          and lc.completed_at <= p_now
        order by lc.completed_at desc
        limit 1
      ) as latest_response_time_ms
    from monitor_windows mw
    left join public.monitor_checks c
      on c.monitor_id = mw.monitor_id
      and c.completed_at >= mw.window_start
      and c.completed_at <= p_now
    group by
      mw.monitor_id,
      mw.window_key,
      mw.interval_seconds,
      mw.effective_elapsed_seconds
  )
  select
    a.monitor_id,
    a.window_key,
    a.total_checks,
    a.successful_checks,
    a.slow_checks,
    a.failed_checks,
    greatest(1::bigint, floor(a.effective_elapsed_seconds / a.interval_seconds)::bigint) as expected_checks,
    case
      when a.total_checks > 0 then
        round((((a.successful_checks + a.slow_checks)::numeric / a.total_checks::numeric) * 100.0), 2)
      else null
    end as availability_percent,
    case
      when a.effective_elapsed_seconds < a.interval_seconds and a.total_checks = 0 then null
      else round(
        least(
          100.0,
          (a.total_checks::numeric / greatest(1::bigint, floor(a.effective_elapsed_seconds / a.interval_seconds)::bigint)::numeric) * 100.0
        ),
        2
      )
    end as coverage_percent,
    a.average_response_time_ms,
    a.latest_response_time_ms,
    a.min_response_time_ms,
    a.max_response_time_ms
  from agg a;
$$;

-- Restrict new RPC execution to service_role only
revoke all on function public.acquire_monitor_check_lease(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.acquire_monitor_check_lease(uuid, uuid, integer) to service_role;

revoke all on function public.release_monitor_check_lease(uuid, uuid) from public, anon, authenticated;
grant execute on function public.release_monitor_check_lease(uuid, uuid) to service_role;

revoke all on function public.apply_monitor_check_atomic(
  uuid, uuid, timestamptz, timestamptz, timestamptz, text, integer, integer,
  text, text, integer, text, jsonb
) from public, anon, authenticated;
grant execute on function public.apply_monitor_check_atomic(
  uuid, uuid, timestamptz, timestamptz, timestamptz, text, integer, integer,
  text, text, integer, text, jsonb
) to service_role;

revoke all on function public.get_monitor_window_analytics(uuid[], timestamptz) from public, anon, authenticated;
grant execute on function public.get_monitor_window_analytics(uuid[], timestamptz) to service_role;
