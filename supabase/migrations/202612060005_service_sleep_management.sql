-- =============================================================================
-- PulseWatch — Scheduled Service Sleep Management (Migration 0005)
-- Strictly additive & backward-compatible. Keeps sleep schedules cleanly
-- separate from maintenance_windows (maintenance continues checking and only
-- suppresses alert emails; sleep management stops sending health checks so
-- idle services such as Render free-tier instances can sleep naturally).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Global Sleep Coordinator Settings (Singleton Owner Config)
-- Default max_concurrent_sleeping = 1 so services do not all sleep at once.
-- -----------------------------------------------------------------------------
create table if not exists public.sleep_coordinator_settings (
  id text primary key default 'owner' check (id = 'owner'),
  max_concurrent_sleeping integer not null default 1 check (max_concurrent_sleeping between 1 and 20),
  quiet_hours_start_minute integer not null default 1380 check (quiet_hours_start_minute between 0 and 1439), -- 23:00
  quiet_hours_end_minute integer not null default 420 check (quiet_hours_end_minute between 0 and 1439),     -- 07:00
  default_timezone text not null default 'UTC' check (char_length(trim(default_timezone)) between 1 and 80),
  default_warmup_grace_seconds integer not null default 180 check (default_warmup_grace_seconds between 30 and 1800),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_sleep_coordinator_settings_updated_at on public.sleep_coordinator_settings;
create trigger trg_sleep_coordinator_settings_updated_at
  before update on public.sleep_coordinator_settings
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. Service Sleep Schedules (Bound to Connected Render Deployment Integrations)
-- Note: Never stores Render API keys, OAuth tokens, or suspend/resume creds.
-- -----------------------------------------------------------------------------
create table if not exists public.service_sleep_schedules (
  id uuid primary key default gen_random_uuid(),
  deployment_integration_id uuid not null references public.deployment_integrations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  is_enabled boolean not null default true,
  is_paused boolean not null default false,
  mode text not null default 'automatic' check (mode in ('automatic', 'custom')),
  recurrence text not null default 'daily' check (recurrence in ('daily', 'weekly', 'monthly', 'one_time')),
  timezone text not null default 'UTC' check (char_length(trim(timezone)) between 1 and 80),
  duration_minutes integer not null check (duration_minutes between 30 and 1440),
  preferred_start_minute integer check (preferred_start_minute is null or (preferred_start_minute between 0 and 1439)),
  assigned_start_minute integer check (assigned_start_minute is null or (assigned_start_minute between 0 and 1439)),
  days_of_week integer[] not null default '{}'::integer[],
  day_of_month integer check (day_of_month is null or (day_of_month between 1 and 31)),
  one_time_start_at timestamptz,
  warmup_grace_seconds integer not null default 180 check (warmup_grace_seconds between 30 and 1800),
  lifecycle_state text not null default 'active'
    check (lifecycle_state in ('active', 'sleeping', 'warming_up', 'paused', 'disabled')),
  current_occurrence_id uuid,
  next_sleep_at timestamptz,
  next_resume_at timestamptz,
  last_sleep_started_at timestamptz,
  last_resumed_at timestamptz,
  warmup_until timestamptz,
  emergency_resumed_at timestamptz,
  conflict_warning text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sleep_schedules_integration
  on public.service_sleep_schedules (deployment_integration_id);

create index if not exists idx_sleep_schedules_project
  on public.service_sleep_schedules (project_id);

create index if not exists idx_sleep_schedules_lifecycle
  on public.service_sleep_schedules (lifecycle_state, is_enabled, is_paused, next_sleep_at);

drop trigger if exists trg_service_sleep_schedules_updated_at on public.service_sleep_schedules;
create trigger trg_service_sleep_schedules_updated_at
  before update on public.service_sleep_schedules
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. Associated Monitors per Sleep Schedule
-- -----------------------------------------------------------------------------
create table if not exists public.service_sleep_schedule_monitors (
  schedule_id uuid not null references public.service_sleep_schedules(id) on delete cascade,
  monitor_id uuid not null references public.monitors(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (schedule_id, monitor_id)
);

create index if not exists idx_sleep_schedule_monitors_monitor
  on public.service_sleep_schedule_monitors (monitor_id);

-- -----------------------------------------------------------------------------
-- 4. Durable Sleep Occurrences (Window Executions & Analytics Exclusion Ledger)
-- -----------------------------------------------------------------------------
create table if not exists public.service_sleep_occurrences (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references public.service_sleep_schedules(id) on delete cascade,
  deployment_integration_id uuid not null references public.deployment_integrations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  monitor_ids uuid[] not null default '{}'::uuid[],
  idempotency_key text not null unique,
  scheduled_start_at timestamptz not null,
  scheduled_end_at timestamptz not null,
  actual_started_at timestamptz,
  actual_ended_at timestamptz,
  warmup_ends_at timestamptz,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'sleeping', 'warming_up', 'completed', 'canceled', 'emergency_resumed', 'skipped_conflict')),
  resolution_reason text,
  checks_suppressed_count integer not null default 0 check (checks_suppressed_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_sleep_occurrence_range check (scheduled_end_at > scheduled_start_at)
);

create index if not exists idx_sleep_occurrences_schedule_start
  on public.service_sleep_occurrences (schedule_id, scheduled_start_at desc);

create index if not exists idx_sleep_occurrences_status
  on public.service_sleep_occurrences (status, scheduled_start_at desc);

create index if not exists idx_sleep_occurrences_monitor_gin
  on public.service_sleep_occurrences using gin (monitor_ids);

drop trigger if exists trg_service_sleep_occurrences_updated_at on public.service_sleep_occurrences;
create trigger trg_service_sleep_occurrences_updated_at
  before update on public.service_sleep_occurrences
  for each row execute function public.set_updated_at();

-- Add deferred FK from current_occurrence_id -> service_sleep_occurrences(id) safely
do $do$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'fk_sleep_schedules_current_occurrence'
      and conrelid = 'public.service_sleep_schedules'::regclass
  ) then
    alter table public.service_sleep_schedules
      add constraint fk_sleep_schedules_current_occurrence
      foreign key (current_occurrence_id)
      references public.service_sleep_occurrences(id)
      on delete set null;
  end if;
end;
$do$;

-- -----------------------------------------------------------------------------
-- 5. Service Sleep Lifecycle Events (Durable Audit & Visibility History)
-- -----------------------------------------------------------------------------
create table if not exists public.service_sleep_lifecycle_events (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid references public.service_sleep_schedules(id) on delete cascade,
  occurrence_id uuid references public.service_sleep_occurrences(id) on delete set null,
  project_id uuid not null references public.projects(id) on delete cascade,
  event_type text not null check (
    event_type in (
      'schedule_created',
      'schedule_updated',
      'sleep_started',
      'sleep_skipped_conflict',
      'sleep_resumed_warmup',
      'warmup_completed',
      'emergency_resumed',
      'schedule_paused',
      'schedule_resumed',
      'window_canceled',
      'caught_up_missed_cron'
    )
  ),
  summary text not null,
  details jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create index if not exists idx_sleep_lifecycle_events_occurred
  on public.service_sleep_lifecycle_events (occurred_at desc);

create index if not exists idx_sleep_lifecycle_events_schedule
  on public.service_sleep_lifecycle_events (schedule_id, occurred_at desc);

-- -----------------------------------------------------------------------------
-- 6. Row Level Security (Single-Owner Authenticated Access)
-- -----------------------------------------------------------------------------
alter table public.sleep_coordinator_settings enable row level security;
alter table public.service_sleep_schedules enable row level security;
alter table public.service_sleep_schedule_monitors enable row level security;
alter table public.service_sleep_occurrences enable row level security;
alter table public.service_sleep_lifecycle_events enable row level security;

drop policy if exists "owner_all_sleep_coordinator_settings" on public.sleep_coordinator_settings;
create policy "owner_all_sleep_coordinator_settings" on public.sleep_coordinator_settings
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

drop policy if exists "owner_all_service_sleep_schedules" on public.service_sleep_schedules;
create policy "owner_all_service_sleep_schedules" on public.service_sleep_schedules
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

drop policy if exists "owner_all_service_sleep_schedule_monitors" on public.service_sleep_schedule_monitors;
create policy "owner_all_service_sleep_schedule_monitors" on public.service_sleep_schedule_monitors
  for all to authenticated
  using (public.is_pulsewatch_owner())
  with check (public.is_pulsewatch_owner());

drop policy if exists "owner_read_service_sleep_occurrences" on public.service_sleep_occurrences;
create policy "owner_read_service_sleep_occurrences" on public.service_sleep_occurrences
  for select to authenticated
  using (public.is_pulsewatch_owner());

drop policy if exists "owner_read_service_sleep_lifecycle_events" on public.service_sleep_lifecycle_events;
create policy "owner_read_service_sleep_lifecycle_events" on public.service_sleep_lifecycle_events
  for select to authenticated
  using (public.is_pulsewatch_owner());

-- -----------------------------------------------------------------------------
-- 7. Update apply_monitor_check_atomic to Respect Post-Sleep Warm-Up Grace
-- During active warm-up grace (`lifecycle_state = 'warming_up'` & `p_completed_at < warmup_until`),
-- cold-start failures are recorded truthfully in monitor_checks WITHOUT triggering
-- false outage incidents or escalating current_status to `down`.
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
  v_in_sleep_warmup boolean := false;
  v_had_open_alert boolean := false;
  v_suppressed_by_maintenance boolean := false;
  v_suppressed_by_warmup boolean := false;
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

  -- 5. Check open incident & post-sleep warm-up grace status
  select exists (
    select 1
    from public.incidents
    where monitor_id = p_monitor_id
      and state = 'open'
  ) into v_has_open_incident;

  select exists (
    select 1
    from public.service_sleep_schedules s
    join public.service_sleep_schedule_monitors sm on sm.schedule_id = s.id
    where sm.monitor_id = p_monitor_id
      and s.is_enabled = true
      and s.is_paused = false
      and s.lifecycle_state = 'warming_up'
      and s.warmup_until is not null
      and p_completed_at < s.warmup_until
  ) into v_in_sleep_warmup;

  v_failure_threshold := greatest(1, v_monitor.failure_threshold);
  v_recovery_threshold := greatest(1, v_monitor.recovery_threshold);

  if not v_is_success then
    if v_in_sleep_warmup and not v_has_open_incident and v_monitor.current_status <> 'down' then
      -- Warm-up grace: absorb cold-start wake latency/errors without false outage incidents
      v_next_failures := 0;
      v_next_successes := 0;
      v_first_failure_at := null;
      v_next_status := 'degraded';
      v_incident_action := 'none';
      v_suppressed_by_warmup := true;
    else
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
    'suppressed_by_warmup', v_suppressed_by_warmup,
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
-- 8. Update get_monitor_window_analytics to Exclude Planned Sleep Windows
-- from Coverage Denominators and Report Planned Sleep Minutes Separately
-- -----------------------------------------------------------------------------
drop function if exists public.get_monitor_window_analytics(uuid[], timestamptz);

create function public.get_monitor_window_analytics(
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
  planned_sleep_seconds integer,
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
as $fn$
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
      greatest(p_now - make_interval(hours => w.window_hours), tm.created_at) as effective_start,
      tm.interval_seconds,
      greatest(
        0,
        extract(epoch from (p_now - greatest(p_now - make_interval(hours => w.window_hours), tm.created_at)))
      ) as effective_elapsed_seconds
    from target_monitors tm
    cross join windows w
  ),
  sleep_durations as (
    select
      mw.monitor_id,
      mw.window_key,
      coalesce(
        (
          with mr as (
            select range_agg(
              tstzrange(
                greatest(mw.effective_start, o.actual_started_at),
                least(p_now, coalesce(o.actual_ended_at, o.scheduled_end_at, p_now)),
                '[)'
              )
            ) as merged
            from public.service_sleep_occurrences o
            where mw.monitor_id = any(o.monitor_ids)
              and o.status in ('sleeping', 'warming_up', 'completed', 'emergency_resumed')
              and o.actual_started_at is not null
              and o.actual_started_at < p_now
              and coalesce(o.actual_ended_at, o.scheduled_end_at, p_now) > mw.effective_start
              and least(p_now, coalesce(o.actual_ended_at, o.scheduled_end_at, p_now)) >
                  greatest(mw.effective_start, o.actual_started_at)
          )
          select round(sum(extract(epoch from (upper(r) - lower(r)))))::integer
          from mr, lateral unnest(mr.merged) as r
          where mr.merged is not null
        ),
        0
      ) as planned_sleep_seconds
    from monitor_windows mw
  ),
  agg as (
    select
      mw.monitor_id,
      mw.window_key,
      mw.interval_seconds,
      mw.effective_elapsed_seconds,
      sd.planned_sleep_seconds,
      greatest(0, mw.effective_elapsed_seconds - sd.planned_sleep_seconds) as active_elapsed_seconds,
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
    join sleep_durations sd
      on sd.monitor_id = mw.monitor_id
      and sd.window_key = mw.window_key
    left join public.monitor_checks c
      on c.monitor_id = mw.monitor_id
      and c.completed_at >= mw.window_start
      and c.completed_at <= p_now
    group by
      mw.monitor_id,
      mw.window_key,
      mw.interval_seconds,
      mw.effective_elapsed_seconds,
      sd.planned_sleep_seconds
  )
  select
    a.monitor_id,
    a.window_key,
    a.total_checks,
    a.successful_checks,
    a.slow_checks,
    a.failed_checks,
    case
      when a.active_elapsed_seconds < a.interval_seconds and a.total_checks = 0 then 0::bigint
      else greatest(1::bigint, floor(a.active_elapsed_seconds / a.interval_seconds)::bigint)
    end as expected_checks,
    a.planned_sleep_seconds,
    case
      when a.total_checks > 0 then
        round((((a.successful_checks + a.slow_checks)::numeric / a.total_checks::numeric) * 100.0), 2)
      else null
    end as availability_percent,
    case
      when a.active_elapsed_seconds < a.interval_seconds and a.total_checks = 0 then null
      else round(
        least(
          100.0,
          (a.total_checks::numeric / greatest(1::bigint, floor(a.active_elapsed_seconds / a.interval_seconds)::bigint)::numeric) * 100.0
        ),
        2
      )
    end as coverage_percent,
    a.average_response_time_ms,
    a.latest_response_time_ms,
    a.min_response_time_ms,
    a.max_response_time_ms
  from agg a;
$fn$;

revoke all on function public.get_monitor_window_analytics(uuid[], timestamptz) from public, anon, authenticated;
grant execute on function public.get_monitor_window_analytics(uuid[], timestamptz) to service_role;
