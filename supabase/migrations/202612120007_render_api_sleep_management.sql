-- =============================================================================
-- PulseWatch — Render API Suspend/Resume Integration (Migration 0007)
-- Extends Scheduled Service Sleep Management with opt-in Render REST API
-- suspend/resume orchestration while preserving passive mode as the default.
--
-- Backward-compatibility & safety guarantees:
-- - Existing schedules default to sleep_mode = 'passive'.
-- - Provider secrets (RENDER_API_KEY) are strictly server-only env vars and
--   are NEVER stored in any table or column.
-- - Durable provider action queue uses ON DELETE SET NULL for schedule_id so
--   deleting/pausing a sleeping schedule can safely complete Render resumption.
-- =============================================================================

-- 1. Add sleep_mode and provider confirmation snapshot columns on schedules
alter table public.service_sleep_schedules
  add column if not exists sleep_mode text not null default 'passive';

alter table public.service_sleep_schedules
  add column if not exists last_provider_state text;

alter table public.service_sleep_schedules
  add column if not exists last_provider_sync_at timestamptz;

alter table public.service_sleep_schedules
  add column if not exists last_provider_error text;

alter table public.service_sleep_occurrences
  add column if not exists sleep_mode text not null default 'passive';

-- 2. Replace CHECK constraints to support sleep_mode, suspending, resuming, and provider events
do $do$
declare
  v_constraint_name text;
begin
  -- service_sleep_schedules: drop existing CHECK constraints referencing sleep_mode, lifecycle_state, last_provider_state
  for v_constraint_name in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.service_sleep_schedules'::regclass
      and con.contype = 'c'
      and (
        pg_get_constraintdef(con.oid) ~* 'lifecycle_state'
        or pg_get_constraintdef(con.oid) ~* 'sleep_mode'
        or pg_get_constraintdef(con.oid) ~* 'last_provider_state'
      )
  loop
    execute format(
      'alter table public.service_sleep_schedules drop constraint if exists %I',
      v_constraint_name
    );
  end loop;

  alter table public.service_sleep_schedules
    add constraint chk_sleep_schedules_sleep_mode
    check (sleep_mode in ('passive', 'render_api'));

  alter table public.service_sleep_schedules
    add constraint chk_sleep_schedules_lifecycle_state
    check (lifecycle_state in ('active', 'suspending', 'sleeping', 'resuming', 'warming_up', 'paused', 'disabled'));

  alter table public.service_sleep_schedules
    add constraint chk_sleep_schedules_last_provider_state
    check (last_provider_state is null or last_provider_state in ('suspended', 'not_suspended', 'unknown'));

  -- service_sleep_occurrences: drop existing CHECK constraints referencing status or sleep_mode
  for v_constraint_name in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.service_sleep_occurrences'::regclass
      and con.contype = 'c'
      and (
        pg_get_constraintdef(con.oid) ~* '\mstatus\M'
        or pg_get_constraintdef(con.oid) ~* 'sleep_mode'
      )
  loop
    execute format(
      'alter table public.service_sleep_occurrences drop constraint if exists %I',
      v_constraint_name
    );
  end loop;

  alter table public.service_sleep_occurrences
    add constraint chk_sleep_occurrences_sleep_mode
    check (sleep_mode in ('passive', 'render_api'));

  alter table public.service_sleep_occurrences
    add constraint chk_sleep_occurrences_status
    check (
      status in (
        'scheduled',
        'suspending',
        'sleeping',
        'resuming',
        'warming_up',
        'completed',
        'canceled',
        'emergency_resumed',
        'skipped_conflict'
      )
    );

  -- service_sleep_lifecycle_events: expand event_type CHECK constraint
  for v_constraint_name in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.service_sleep_lifecycle_events'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ~* 'event_type'
  loop
    execute format(
      'alter table public.service_sleep_lifecycle_events drop constraint if exists %I',
      v_constraint_name
    );
  end loop;

  alter table public.service_sleep_lifecycle_events
    add constraint chk_sleep_lifecycle_events_type
    check (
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
        'caught_up_missed_cron',
        'provider_suspend_requested',
        'provider_suspend_confirmed',
        'provider_suspend_failed',
        'provider_resume_requested',
        'provider_resume_confirmed',
        'provider_resume_failed',
        'provider_state_reconciled'
      )
    );
end;
$do$;

-- 3. Durable Provider Action Queue (Render Suspend / Resume & Confirmation Polling)
create table if not exists public.service_sleep_provider_actions (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid references public.service_sleep_schedules(id) on delete set null,
  occurrence_id uuid references public.service_sleep_occurrences(id) on delete set null,
  deployment_integration_id uuid references public.deployment_integrations(id) on delete set null,
  project_id uuid not null references public.projects(id) on delete cascade,
  provider text not null check (provider in ('render')),
  provider_service_id text not null check (char_length(trim(provider_service_id)) between 3 and 160),
  action_type text not null check (action_type in ('suspend', 'resume')),
  trigger_source text not null check (
    trigger_source in (
      'cron_start',
      'cron_end',
      'emergency_resume',
      'schedule_paused',
      'schedule_disabled',
      'schedule_deleted',
      'window_canceled',
      'manual_retry',
      'reconciliation'
    )
  ),
  idempotency_key text not null unique,
  status text not null default 'pending' check (
    status in (
      'pending',
      'processing',
      'awaiting_confirmation',
      'succeeded',
      'failed',
      'canceled'
    )
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 8 check (max_attempts between 1 and 25),
  next_attempt_at timestamptz not null default now(),
  lease_owner text,
  lease_expires_at timestamptz,
  last_http_status integer,
  last_provider_state text check (
    last_provider_state is null or last_provider_state in ('suspended', 'not_suspended', 'unknown')
  ),
  last_suspenders text[] not null default '{}'::text[],
  last_error text,
  accepted_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sleep_provider_actions_due
  on public.service_sleep_provider_actions (status, next_attempt_at)
  where status in ('pending', 'awaiting_confirmation', 'processing');

create index if not exists idx_sleep_provider_actions_schedule
  on public.service_sleep_provider_actions (schedule_id, created_at desc);

create index if not exists idx_sleep_provider_actions_service_active
  on public.service_sleep_provider_actions (provider_service_id, status);

drop trigger if exists trg_service_sleep_provider_actions_updated_at on public.service_sleep_provider_actions;
create trigger trg_service_sleep_provider_actions_updated_at
  before update on public.service_sleep_provider_actions
  for each row execute function public.set_updated_at();

alter table public.service_sleep_provider_actions enable row level security;

drop policy if exists "owner_read_service_sleep_provider_actions" on public.service_sleep_provider_actions;
create policy "owner_read_service_sleep_provider_actions" on public.service_sleep_provider_actions
  for select to authenticated
  using (public.is_pulsewatch_owner());

-- 3B. Extend notification_outbox to deliver durable owner alerts if Render
--     resume/suspend permanently fails or is blocked
alter table public.notification_outbox
  add column if not exists provider_action_id uuid references public.service_sleep_provider_actions(id) on delete cascade;

do $do$
declare
  v_constraint_name text;
begin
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
      'deployment_canceled',
      'sleep_provider_failed'
    )
  );

alter table public.notification_outbox
  drop constraint if exists chk_notification_outbox_subject_ref;

alter table public.notification_outbox
  add constraint chk_notification_outbox_subject_ref
  check (
    incident_id is not null
    or deployment_id is not null
    or provider_action_id is not null
  );

create index if not exists idx_notification_outbox_provider_action
  on public.notification_outbox (provider_action_id, created_at desc)
  where provider_action_id is not null;

-- 4. Atomic Lease-Safe Queue Claim RPCs (Per-Service Serialized Execution)
--    Guarantees at most ONE active processing lease per provider_service_id across
--    cron workers and immediate owner actions (Emergency Resume, pause, disable, delete).
create or replace function public.claim_due_sleep_provider_actions(
  p_lease_owner text,
  p_lease_ttl_seconds integer default 45,
  p_limit integer default 10,
  p_now timestamptz default now()
)
returns setof public.service_sleep_provider_actions
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 25));
  v_ttl integer := greatest(15, least(coalesce(p_lease_ttl_seconds, 45), 180));
  v_claimed integer := 0;
  v_svc record;
  v_candidate_id uuid;
  v_updated public.service_sleep_provider_actions%rowtype;
begin
  for v_svc in
    select distinct a.provider_service_id
    from public.service_sleep_provider_actions a
    where (
      a.status in ('pending', 'awaiting_confirmation')
      and a.next_attempt_at <= p_now
      and (a.lease_expires_at is null or a.lease_expires_at <= p_now)
    ) or (
      a.status = 'processing'
      and a.lease_expires_at is not null
      and a.lease_expires_at <= p_now
    )
    order by a.provider_service_id asc
  loop
    exit when v_claimed >= v_limit;

    perform pg_advisory_xact_lock(hashtext('sleep_provider:' || v_svc.provider_service_id));

    -- Skip this Render service if another row currently holds an active lease
    if exists (
      select 1
      from public.service_sleep_provider_actions active
      where active.provider_service_id = v_svc.provider_service_id
        and active.status = 'processing'
        and active.lease_expires_at is not null
        and active.lease_expires_at > p_now
    ) then
      continue;
    end if;

    select a.id
    into v_candidate_id
    from public.service_sleep_provider_actions a
    where a.provider_service_id = v_svc.provider_service_id
      and (
        (
          a.status in ('pending', 'awaiting_confirmation')
          and a.next_attempt_at <= p_now
          and (a.lease_expires_at is null or a.lease_expires_at <= p_now)
        ) or (
          a.status = 'processing'
          and a.lease_expires_at is not null
          and a.lease_expires_at <= p_now
        )
      )
    order by
      case when a.action_type = 'resume' then 0 else 1 end asc,
      a.next_attempt_at asc,
      a.created_at asc
    limit 1
    for update of a skip locked;

    if v_candidate_id is not null then
      update public.service_sleep_provider_actions a
      set
        status = 'processing',
        lease_owner = p_lease_owner,
        lease_expires_at = p_now + make_interval(secs => v_ttl),
        updated_at = p_now
      where a.id = v_candidate_id
      returning a.* into v_updated;

      v_claimed := v_claimed + 1;
      return next v_updated;
    end if;
  end loop;
  return;
end;
$fn$;

revoke all on function public.claim_due_sleep_provider_actions(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_due_sleep_provider_actions(text, integer, integer, timestamptz) to service_role;

create or replace function public.claim_sleep_provider_action(
  p_action_id uuid,
  p_lease_owner text,
  p_lease_ttl_seconds integer default 45,
  p_now timestamptz default now()
)
returns setof public.service_sleep_provider_actions
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_ttl integer := greatest(15, least(coalesce(p_lease_ttl_seconds, 45), 180));
  v_service_id text;
  v_updated public.service_sleep_provider_actions%rowtype;
begin
  select a.provider_service_id
  into v_service_id
  from public.service_sleep_provider_actions a
  where a.id = p_action_id;

  if v_service_id is null then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('sleep_provider:' || v_service_id));

  if exists (
    select 1
    from public.service_sleep_provider_actions active
    where active.provider_service_id = v_service_id
      and active.id <> p_action_id
      and active.status = 'processing'
      and active.lease_expires_at is not null
      and active.lease_expires_at > p_now
  ) then
    return;
  end if;

  update public.service_sleep_provider_actions a
  set
    status = 'processing',
    lease_owner = p_lease_owner,
    lease_expires_at = p_now + make_interval(secs => v_ttl),
    updated_at = p_now
  where a.id = p_action_id
    and (
      (
        a.status in ('pending', 'awaiting_confirmation')
        and (a.lease_expires_at is null or a.lease_expires_at <= p_now)
      ) or (
        a.status = 'processing'
        and (a.lease_expires_at is null or a.lease_expires_at <= p_now)
      )
    )
  returning a.* into v_updated;

  if v_updated.id is not null then
    return next v_updated;
  end if;
  return;
end;
$fn$;

revoke all on function public.claim_sleep_provider_action(uuid, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_sleep_provider_action(uuid, text, integer, timestamptz) to service_role;

-- 5. Update get_monitor_window_analytics so 'resuming' windows with checks paused
--    remain cleanly excluded from coverage denominators (includes mw.window_start in GROUP BY)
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
              and o.status in ('sleeping', 'resuming', 'warming_up', 'completed', 'emergency_resumed')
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
      mw.window_start,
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

-- 6. Force PostgREST schema cache reload so new columns/tables/RPCs are immediately visible
notify pgrst, 'reload schema';
