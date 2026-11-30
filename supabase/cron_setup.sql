-- =============================================================================
-- PulseWatch — Supabase Cron (pg_cron) + pg_net Production Setup & Verification
-- =============================================================================
-- NEVER COMMIT REAL SECRETS TO THIS FILE.
-- Run each section manually in the Supabase SQL Editor for your target
-- environment AFTER:
--   1. Applying migrations 0001, 0002, 0003, and 0004 in order.
--   2. Deploying PulseWatch with APP_BASE_URL and MONITOR_CRON_SECRET configured.
--
-- All blocks below are idempotent and use distinct PostgreSQL dollar-quote
-- delimiters ($do$ / $fn$ / $cmd$) to prevent nested dollar-quoting syntax errors.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- STEP 1: Enable required Supabase extensions (safe & idempotent)
-- -----------------------------------------------------------------------------
create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net with schema extensions;

-- -----------------------------------------------------------------------------
-- STEP 2: Configure Single-Owner RLS Identity (replace with your real email)
-- Must match your confirmed Supabase Auth user and OWNER_EMAIL env var.
-- -----------------------------------------------------------------------------
/*
insert into public.owner_access_control (id, owner_email)
values ('owner', 'owner@example.com')
on conflict (id) do update
  set owner_email = excluded.owner_email,
      updated_at = now();
*/

-- -----------------------------------------------------------------------------
-- STEP 3: Store / Rotate Scheduler Secrets in Supabase Vault
-- Replace placeholder values before running. Safe to re-run when rotating.
-- -----------------------------------------------------------------------------
/*
do $do$
declare
  v_url_id uuid;
  v_secret_id uuid;
begin
  select id into v_url_id
  from vault.secrets
  where name = 'pulsewatch_app_base_url'
  limit 1;

  if v_url_id is null then
    perform vault.create_secret(
      'https://your-pulsewatch-domain.vercel.app',
      'pulsewatch_app_base_url'
    );
  else
    perform vault.update_secret(
      v_url_id,
      'https://your-pulsewatch-domain.vercel.app',
      'pulsewatch_app_base_url'
    );
  end if;

  select id into v_secret_id
  from vault.secrets
  where name = 'pulsewatch_monitor_cron_secret'
  limit 1;

  if v_secret_id is null then
    perform vault.create_secret(
      'REPLACE_WITH_HIGH_ENTROPY_MONITOR_CRON_SECRET',
      'pulsewatch_monitor_cron_secret'
    );
  else
    perform vault.update_secret(
      v_secret_id,
      'REPLACE_WITH_HIGH_ENTROPY_MONITOR_CRON_SECRET',
      'pulsewatch_monitor_cron_secret'
    );
  end if;
end;
$do$;
*/

-- -----------------------------------------------------------------------------
-- STEP 4: Create / Update the Scheduler Trigger Function (idempotent)
-- Invokes POST /api/internal/monitor/run with Bearer token from Vault.
-- -----------------------------------------------------------------------------
create or replace function public.trigger_pulsewatch_monitor_run()
returns bigint
language plpgsql
security definer
set search_path = public, extensions, vault
as $fn$
declare
  v_base_url text;
  v_cron_secret text;
  v_request_id bigint;
begin
  select decrypted_secret into v_base_url
  from vault.decrypted_secrets
  where name = 'pulsewatch_app_base_url'
  limit 1;

  select decrypted_secret into v_cron_secret
  from vault.decrypted_secrets
  where name = 'pulsewatch_monitor_cron_secret'
  limit 1;

  if v_base_url is null or trim(v_base_url) = '' or v_cron_secret is null or trim(v_cron_secret) = '' then
    raise exception 'PulseWatch Vault secrets (pulsewatch_app_base_url, pulsewatch_monitor_cron_secret) are missing.';
  end if;

  select net.http_post(
    url := rtrim(trim(v_base_url), '/') || '/api/internal/monitor/run',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || trim(v_cron_secret)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  into v_request_id;

  return v_request_id;
end;
$fn$;

revoke all on function public.trigger_pulsewatch_monitor_run() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- STEP 5: Schedule One-Minute Monitoring Job (idempotent re-schedule)
-- Removes any existing job(s) with the same name before scheduling so re-running
-- never creates duplicate pg_cron jobs.
-- Uncomment and execute after Steps 2, 3, and 4 succeed.
-- -----------------------------------------------------------------------------
/*
do $do$
declare
  v_job_id bigint;
begin
  for v_job_id in
    select jobid
    from cron.job
    where jobname = 'pulsewatch-monitor-every-minute'
  loop
    perform cron.unschedule(v_job_id);
  end loop;

  perform cron.schedule(
    'pulsewatch-monitor-every-minute',
    '* * * * *',
    $cmd$select public.trigger_pulsewatch_monitor_run();$cmd$
  );
end;
$do$;
*/

-- -----------------------------------------------------------------------------
-- OPTIONAL STEP 6: Daily 30-Day Check Retention Cleanup (03:15 UTC)
-- Preserves incidents, deployments, and notification history while pruning raw
-- monitor_checks older than 30 days. Safe to re-run without creating duplicates.
-- -----------------------------------------------------------------------------
/*
do $do$
declare
  v_job_id bigint;
begin
  for v_job_id in
    select jobid
    from cron.job
    where jobname = 'pulsewatch-prune-old-checks'
  loop
    perform cron.unschedule(v_job_id);
  end loop;

  perform cron.schedule(
    'pulsewatch-prune-old-checks',
    '15 3 * * *',
    $cmd$delete from public.monitor_checks where completed_at < now() - interval '30 days';$cmd$
  );
end;
$do$;
*/

-- =============================================================================
-- VERIFICATION QUERIES (run after scheduling to confirm live execution)
-- =============================================================================

-- 1. Verify active pg_cron job definitions and schedules (expect 1 row per jobname):
-- select jobid, jobname, schedule, active, command
-- from cron.job
-- where jobname like 'pulsewatch-%'
-- order by jobname;

-- 2. Inspect recent pg_cron execution attempts and any SQL errors:
-- select j.jobname, d.runid, d.status, d.return_message, d.start_time, d.end_time
-- from cron.job_run_details d
-- join cron.job j on j.jobid = d.jobid
-- where j.jobname like 'pulsewatch-%'
-- order by d.start_time desc
-- limit 20;

-- 3. Verify outbound HTTP responses received by pg_net from /api/internal/monitor/run:
-- select id, status_code, timed_out, error_msg, created, left(content, 240) as response_preview
-- from net._http_response
-- order by created desc
-- limit 20;

-- 4. Confirm monitoring runs recorded inside PulseWatch itself:
-- select id, trigger_source, status, monitors_due, monitors_processed,
--        checks_succeeded, checks_failed, started_at, finished_at, error_summary
-- from public.monitoring_runs
-- order by started_at desc
-- limit 20;
