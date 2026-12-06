-- =============================================================================
-- PulseWatch — Generalize Scheduled Service Sleep Management (Migration 0006)
-- Removes the mandatory Render deployment_integrations dependency so any
-- registered PulseWatch project and selected monitor(s) — backend, frontend,
-- health, or custom, on any hosting provider — can be scheduled independently.
--
-- Backward-compatibility guarantees:
-- - Preserves all existing rows in service_sleep_schedules and
--   service_sleep_occurrences (including existing deployment_integration_id refs).
-- - Converts deployment_integration_id FKs from ON DELETE CASCADE to ON DELETE
--   SET NULL so removing an optional deployment integration never deletes a
--   service sleep schedule or its historical analytics ledger.
-- - Safe and idempotent to re-run against an already-migrated database.
-- =============================================================================

-- 1. Make deployment_integration_id nullable on service_sleep_schedules
alter table public.service_sleep_schedules
  alter column deployment_integration_id drop not null;

-- 2. Make deployment_integration_id nullable on service_sleep_occurrences
alter table public.service_sleep_occurrences
  alter column deployment_integration_id drop not null;

-- 3. Replace ON DELETE CASCADE foreign keys on deployment_integration_id with
--    ON DELETE SET NULL so schedules survive optional integration removal.
do $do$
declare
  v_constraint_name text;
begin
  -- service_sleep_schedules.deployment_integration_id
  for v_constraint_name in
    select con.conname
    from pg_constraint con
    join pg_attribute att
      on att.attrelid = con.conrelid
     and att.attnum = any(con.conkey)
    where con.conrelid = 'public.service_sleep_schedules'::regclass
      and con.contype = 'f'
      and att.attname = 'deployment_integration_id'
  loop
    execute format(
      'alter table public.service_sleep_schedules drop constraint if exists %I',
      v_constraint_name
    );
  end loop;

  alter table public.service_sleep_schedules
    add constraint fk_sleep_schedules_deployment_integration
    foreign key (deployment_integration_id)
    references public.deployment_integrations(id)
    on delete set null;

  -- service_sleep_occurrences.deployment_integration_id
  for v_constraint_name in
    select con.conname
    from pg_constraint con
    join pg_attribute att
      on att.attrelid = con.conrelid
     and att.attnum = any(con.conkey)
    where con.conrelid = 'public.service_sleep_occurrences'::regclass
      and con.contype = 'f'
      and att.attname = 'deployment_integration_id'
  loop
    execute format(
      'alter table public.service_sleep_occurrences drop constraint if exists %I',
      v_constraint_name
    );
  end loop;

  alter table public.service_sleep_occurrences
    add constraint fk_sleep_occurrences_deployment_integration
    foreign key (deployment_integration_id)
    references public.deployment_integrations(id)
    on delete set null;
end;
$do$;

-- 4. Index project-level schedule lookups directly
create index if not exists idx_sleep_schedules_project_active
  on public.service_sleep_schedules (project_id, is_enabled, is_paused);
