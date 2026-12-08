-- ── A dead card must stop occupying the one-open-card slot (20261208020000) ──
-- Each predicate is a way the fault could come back. The function missing is
-- the fault itself. `anon` holding EXECUTE would let a signed-out caller close
-- cards. Not being a definer makes it a no-op for the case it exists for -- a
-- card raised by a COWORKER, which the caller's own RLS will not let them
-- update -- and that failure is invisible: the sweep reports success and the
-- ask stays blocked.
select
  case
    when to_regprocedure('public.silo_action_expire_overdue()') is null
      then 'MISSING: silo_action_expire_overdue (20261208020000 not applied)'
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'silo_action_expire_overdue'
         and p.prosecdef)
      then 'BROKEN: silo_action_expire_overdue is not SECURITY DEFINER'
    when has_function_privilege('anon', 'public.silo_action_expire_overdue()', 'execute')
      then 'BROKEN: anon may close cards'
    when not has_function_privilege('authenticated', 'public.silo_action_expire_overdue()', 'execute')
      then 'BROKEN: authenticated cannot close its own stale cards'
    -- Since 20261208230000 the WRITE lives in silo_action_expire_overdue_for
    -- (the clock has no active company, so routines need a company argument)
    -- and this function passes active_company_id() to it. So the company guard
    -- is asserted here and the deadline and proposed-only guards on the writer
    -- -- asserting all three here is what turned main red at that merge, with
    -- nothing wrong in the database.
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'silo_action_expire_overdue'
         and pg_get_functiondef(p.oid) ilike '%active_company_id()%')
      then 'BROKEN: the sweep no longer scopes itself to the caller''s company'
    when to_regprocedure('public.silo_action_expire_overdue_for(uuid)') is null
      then 'MISSING: silo_action_expire_overdue_for -- the sweep has no writer (20261208230000)'
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'silo_action_expire_overdue_for'
         and pg_get_functiondef(p.oid) ilike '%expires_at%'
         and pg_get_functiondef(p.oid) ilike '%''proposed''%'
         and pg_get_functiondef(p.oid) ilike '%company_entity_id%')
      then 'BROKEN: the sweep''s writer lost one of its three guards (company, deadline, proposed-only)'
    else 'ok'
  end as silo_action_expire_overdue_check;
