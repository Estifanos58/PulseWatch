-- =============================================================================
-- PulseWatch — Supabase Cron (pg_cron) + pg_net Production Setup Script
-- =============================================================================
-- DO NOT COMMIT REAL SECRETS TO THIS FILE.
-- Run the steps below manually in the Supabase SQL Editor for your target
-- environment (staging / production) after deploying PulseWatch to Vercel.
--
-- Prerequisites:
--   1. Enable the `pg_cron`, `pg_net`, and `vault` extensions in Supabase.
--   2. Store your production app URL and MONITOR_CRON_SECRET in Supabase Vault.
--   3. Insert your OWNER_EMAIL into `public.owner_access_control`.
-- =============================================================================

-- Step 1: Enable required extensions
create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net with schema extensions;

-- Step 2: Configure your single-owner RLS identity (replace with your real email)
-- insert into public.owner_access_control (id, owner_email)
-- values ('owner', 'owner@example.com')
-- on conflict (id) do update set owner_email = excluded.owner_email;

-- Step 3: Store secrets securely in Supabase Vault (replace placeholder values)
-- select vault.create_secret('https://your-pulsewatch-domain.vercel.app', 'pulsewatch_app_base_url');
-- select vault.create_secret('REPLACE_WITH_YOUR_HIGH_ENTROPY_MONITOR_CRON_SECRET', 'pulsewatch_monitor_cron_secret');

-- Step 4: Helper function invoked by pg_cron every minute
create or replace function public.trigger_pulsewatch_monitor_run()
returns bigint
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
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

  if v_base_url is null or v_cron_secret is null then
    raise exception 'PulseWatch Vault secrets (pulsewatch_app_base_url, pulsewatch_monitor_cron_secret) are not configured.';
  end if;

  select net.http_post(
    url := rtrim(v_base_url, '/') || '/api/internal/monitor/run',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_cron_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  into v_request_id;

  return v_request_id;
end;
$$;

revoke all on function public.trigger_pulsewatch_monitor_run() from public, anon, authenticated;

-- Step 5: Schedule one-minute execution via pg_cron
-- Uncomment and execute after Steps 2 & 3 succeed:
--
-- select cron.unschedule('pulsewatch-monitor-every-minute')
-- where exists (
--   select 1 from cron.job where jobname = 'pulsewatch-monitor-every-minute'
-- );
--
-- select cron.schedule(
--   'pulsewatch-monitor-every-minute',
--   '* * * * *',
--   $$select public.trigger_pulsewatch_monitor_run();$$
-- );

-- Optional Step 6: 30-day retention cleanup job for raw monitor_checks (daily at 03:15 UTC)
-- select cron.schedule(
--   'pulsewatch-prune-old-checks',
--   '15 3 * * *',
--   $$delete from public.monitor_checks where completed_at < now() - interval '30 days';$$
-- );
