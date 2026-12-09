-- ── Routines: a kept card, raised again on a clock (20261208230000) ──
-- A routine fires with nobody present, so each predicate below is a way this
-- could become something other than "the same card, raised again": a table a
-- browser can write (a routine would then be whatever a caller typed), a
-- firing function a client can call (anyone could raise every workspace's
-- cards on demand), a level other than 'raise' (acting unattended with the
-- owner's stored credential, which is not a decision anyone has made), or a
-- cron job that stopped being defined (the routines then simply never fire,
-- and nothing on any page says so).
select
  case
    when to_regclass('public.silo_routines') is null
      then 'MISSING: silo_routines (20261208230000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_routines'))
      then 'BROKEN: silo_routines has row level security off'
    when has_table_privilege('authenticated', to_regclass('public.silo_routines'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_routines'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_routines'), 'delete')
      then 'BROKEN: authenticated may write silo_routines directly, bypassing every check'
    when has_table_privilege('anon', to_regclass('public.silo_routines'), 'select')
      then 'BROKEN: anon may read silo_routines'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_routines')
         and p.polcmd = 'r'
         and pg_get_expr(p.polqual, p.polrelid) ilike '%active_company_id()%')
      then 'BROKEN: silo_routines is not scoped to the active company on read'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_routines')
         and p.polcmd in ('a', 'w', 'd', '*'))
      then 'BROKEN: silo_routines has a write policy -- every write must go through a definer function'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_routines')
         and c.contype = 'c'
         and pg_get_constraintdef(c.oid) ilike '%level%raise%')
      then 'CRITICAL: silo_routines.level is no longer pinned to raise -- a routine could act unattended'
    when not exists (
      select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid
       where i.indrelid = to_regclass('public.silo_routines') and i.indisunique
         and ic.relname = 'silo_routines_one_per_rule')
      then 'BROKEN: silo_routines_one_per_rule is gone -- two routines could keep the same rule'
    when not exists (
      select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid
       where i.indrelid = to_regclass('public.silo_routines') and i.indisunique
         and ic.relname = 'silo_routines_one_pin_per_record')
      then 'BROKEN: silo_routines_one_pin_per_record is gone -- two pins could keep the same record'
    when not exists (
      select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid
       where i.indrelid = to_regclass('public.silo_routines') and i.indisunique
         and ic.relname = 'silo_routines_one_per_tool')
      then 'BROKEN: silo_routines_one_per_tool is gone -- two routines could keep the same tool call'
    when to_regclass('public.silo_routine_runs') is null
      then 'MISSING: silo_routine_runs (20261208230000 not applied whole)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_routine_runs'))
      or has_table_privilege('authenticated', to_regclass('public.silo_routine_runs'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_routine_runs'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_routine_runs'), 'delete')
      then 'BROKEN: silo_routine_runs is writable by a client, so a history row proves nothing'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_routine_runs')
         and c.contype = 'c'
         and pg_get_constraintdef(c.oid) ilike '%action_id%')
      then 'BROKEN: a silo_routine_runs row can claim it raised a card with no card'
    else 'ok'
  end as silo_routines_record_check;

-- The firing path: SQL only, definer, callable by no client role, and still
-- on the clock. silo_action_authority_ok is what lets the clock ask whether a
-- NAMED person may do this, since a cron job has no session.
select
  case
    when to_regprocedure('public.silo_routines_raise_due(integer)') is null
      then 'MISSING: silo_routines_raise_due (20261208230000 not applied)'
    when to_regprocedure('public.silo_routines_tick()') is null
      then 'MISSING: silo_routines_tick'
    when has_function_privilege('authenticated', to_regprocedure('public.silo_routines_raise_due(integer)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.silo_routines_raise_due(integer)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.silo_routines_tick()'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.silo_routines_tick()'), 'execute')
      then 'CRITICAL: a client role may raise every due card on demand'
    when not (select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.silo_routines_raise_due(integer)'))
      then 'BROKEN: silo_routines_raise_due is not SECURITY DEFINER, so the clock raises nothing'
    when to_regprocedure('public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)') is null
      then 'MISSING: silo_action_authority_ok'
    when not (select p.prosecdef from pg_proc p
               where p.oid = to_regprocedure('public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)'))
      then 'BROKEN: silo_action_authority_ok is not SECURITY DEFINER'
    when has_function_privilege('authenticated', to_regprocedure('public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)'), 'execute')
      then 'CRITICAL: silo_action_authority_ok is callable by a client -- a cross-workspace authority oracle'
    when to_regprocedure('public.silo_action_expire_overdue_for(uuid)') is null
      then 'MISSING: silo_action_expire_overdue_for -- the sweep that frees the one-open-card slot'
    when has_function_privilege('authenticated', to_regprocedure('public.silo_action_expire_overdue_for(uuid)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.silo_action_expire_overdue_for(uuid)'), 'execute')
      then 'BROKEN: a client may expire another workspace''s cards'
    when to_regprocedure('public.silo_routine_next_run_at(text, text, timestamptz)') is null
      then 'MISSING: silo_routine_next_run_at'
    when to_regprocedure('public.silo_routine_save_from_action(uuid, text, text, text, text)') is null
      then 'MISSING: silo_routine_save_from_action -- the Routines page cannot pin a card'
    when not has_function_privilege('authenticated', to_regprocedure('public.silo_routine_save_from_action(uuid, text, text, text, text)'), 'execute')
      then 'BROKEN: a signed-in person cannot keep one of their own cards'
    when to_regprocedure('public.silo_routine_set_paused(uuid, boolean, text)') is null
      or to_regprocedure('public.silo_routine_delete(uuid)') is null
      or to_regprocedure('public.silo_routine_update(uuid, text, text, text, integer)') is null
      then 'MISSING: a routine cannot be paused, renamed or removed'
    else 'ok'
  end as silo_routines_firing_check;

-- The clock itself. A routine with no job is a promise nothing keeps.
-- silo_cron_jobs is read as a plain table, which resolves at PLAN time: that
-- is safe only because the registry predates this migration (20261205020000),
-- and it is how product_cost_cache.sql checks its own job. Nothing here reads
-- a table 20261208230000 creates.
-- The registry holds the job's KEY, PURPOSE, SCHEDULE and overdue window; the
-- COMMAND lives only in cron.job, which is why the base file joins the two by
-- jobname. A registry row whose cron entry is gone is a routine that is
-- "scheduled" and never runs, so both halves are checked.
select
  case
    when not exists (select 1 from public.silo_cron_jobs where job_key = 'silo_routines_due')
      then 'MISSING: the silo_routines_due cron job is not defined -- no routine will ever fire'
    when not exists (
      select 1 from public.silo_cron_jobs j join cron.job c on c.jobname = j.job_key
       where j.job_key = 'silo_routines_due')
      then 'BROKEN: silo_routines_due is in the registry with no cron entry -- nothing fires'
    when not exists (
      select 1 from public.silo_cron_jobs j join cron.job c on c.jobname = j.job_key
       where j.job_key = 'silo_routines_due'
         and c.command = 'select public.silo_routines_tick();')
      then 'DRIFT: silo_routines_due no longer calls silo_routines_tick()'
    when not exists (
      select 1 from public.silo_cron_jobs j join cron.job c on c.jobname = j.job_key
       where j.job_key = 'silo_routines_due' and j.is_active and c.active
         and c.schedule = j.schedule)
      then 'BROKEN: silo_routines_due is inactive, or its cron schedule and the registry disagree'
    else 'ok'
  end as silo_routines_clock_check;
