-- =============================================================================
-- The payroll import surface comes out (2026-12-12)
--
-- Blake: "Payroll tables in database probably need to be deleted we are not
-- importing payrolls by hand anymore or at all."
--
-- What this removes, and why it is safe to remove:
--
--   * payroll_import_batches / payroll_register_lines / payroll_time_lines --
--     the landing tables of a BY-HAND upload (a register file and a time file
--     per pay period). The upload page was retired 2026-08-17 as a bad flow
--     (docs/agents/current-status.md), so nothing has written to them since:
--     the newest pay period ends 2026-05-22 and payroll_time_lines has never
--     held a row in production. There is no sync, no edge function, no cron
--     job and no script that writes any of the three.
--
--   * the seven read views over them (payroll_combined_cost_v,
--     payroll_department_cost_v, payroll_employee_cost_v,
--     payroll_pay_type_summary_v, payroll_register_bucket_v,
--     payroll_register_monthly_v, payroll_time_daily_summary_v). No page, no
--     report, no saved report and no tie-out reads one; the only live reader
--     was Ask SILO's schema catalog, which offered them as queryable tables.
--
--   * their rows in silo_chat_schema_catalog, so Ask SILO and the MCP
--     describe_tables tool stop offering a payroll surface that is gone. A
--     catalog row is generated from pg_class by refresh_chat_schema_catalog(),
--     so a dropped relation does not come back on the next refresh.
--
--   * the payday branch of calendar_events_v, which projected
--     payroll_import_batches.check_date onto the Org Calendar and deep-linked
--     to `/payroll.html` -- a URL that has not existed since the page was
--     retired. That dead link is recorded as a known gap in
--     docs/ops/org-calendar.md; this is the fix.
--
-- What this does NOT touch, though it is spelled "payroll":
--
--   * payment_requests.request_type / payment_type = 'payroll_payment' -- the
--     W-2 pay route AP files for live-schedule hosts and moderators. Live.
--   * the 'payroll_settlement' accounting treatment on card/bank
--     transactions, and the gates that police it. Live.
--   * the books. Payroll reaches the general ledger from QuickBooks, not from
--     these tables: accounting_ledger_v carries Payroll Expense - Salary &
--     Wage and Payroll Expense - Payroll Tax from 2023-01 to the current
--     month, and no journal, ledger entry or tie-out reads a payroll_* table.
--     Dropping them changes no reported number.
--
-- Written generically: the objects are named, nothing about one company is.
--
-- No BEGIN/COMMIT: auto-apply-migrations.yml sends the file as one
-- transaction and refuses a file that controls its own.
-- =============================================================================

-- ── 1. The Org Calendar stops projecting paydays ────────────────────────────
-- calendar_events_v is a ten-branch UNION ALL view that has been recreated by
-- four later migrations (the live definition no longer matches the one in
-- 20260810120000 -- the live-session branch now reads
-- silo_company_timezone()). So the branch is removed from the view AS IT
-- STANDS, the way 20261204230000 does it: read the live definition, operate on
-- it, put it back. Hand-writing the other nine branches here would silently
-- revert whatever the next change to them was.
--
-- The split is on the deparser's own branch separator, so the nine branches
-- that stay are preserved byte for byte, and the whole thing FAILS CLOSED:
-- if there is not exactly one payroll branch among exactly ten, nothing is
-- replaced and the migration raises rather than reporting success over a view
-- it did not understand.
do $$
declare
  v_def   text := pg_get_viewdef('public.calendar_events_v'::regclass, true);
  v_parts text[];
  v_keep  text[] := '{}';
  v_dropped int := 0;
  v_part  text;
begin
  -- Already removed (a re-run, or a replay of this file): nothing to do.
  if position('payroll_import_batches' in v_def) = 0 then
    return;
  end if;

  v_parts := regexp_split_to_array(v_def, E'\nUNION ALL\n');
  if coalesce(array_length(v_parts, 1), 0) <> 10 then
    raise exception
      'calendar_events_v has % UNION ALL branches, not the 10 this migration was written against -- remove the payroll branch by hand',
      coalesce(array_length(v_parts, 1), 0);
  end if;

  foreach v_part in array v_parts loop
    if position('payroll_import_batches' in v_part) > 0 then
      v_dropped := v_dropped + 1;
    else
      v_keep := v_keep || v_part;
    end if;
  end loop;

  if v_dropped <> 1 then
    raise exception
      'calendar_events_v names payroll_import_batches in % branches, expected exactly 1 -- remove them by hand',
      v_dropped;
  end if;

  -- security_invoker is restated: every branch must go on running under the
  -- caller's own RLS, which is the calendar's entire access model.
  execute 'create or replace view public.calendar_events_v with (security_invoker = true) as '
       || array_to_string(v_keep, E'\nUNION ALL\n');
end $$;

-- Fail closed on the result too. A view that still reaches the table cannot be
-- left behind for the drop below to turn into a cascade decision.
do $$
begin
  if position('payroll_import_batches' in pg_get_viewdef('public.calendar_events_v'::regclass, true)) > 0 then
    raise exception 'calendar_events_v still reads payroll_import_batches';
  end if;
end $$;

-- ── 2. The read views, DEPENDENTS FIRST ─────────────────────────────────────
-- These seven are not seven flat views over the tables: four of them read
-- another one. Read off pg_depend on production 2026-12-12 --
--   payroll_department_cost_v  ─┐
--   payroll_employee_cost_v     ├─ read payroll_combined_cost_v
--   payroll_pay_type_summary_v ─┘
--   payroll_register_monthly_v ─── reads payroll_register_bucket_v
-- and combined/bucket/time_daily read the tables. So alphabetical order would
-- try payroll_combined_cost_v first, Postgres would refuse it ("other objects
-- depend on it"), and the whole file would roll back at the merge. No CASCADE:
-- a cascade would hide exactly this and could take an object nobody listed.
drop view if exists public.payroll_department_cost_v;
drop view if exists public.payroll_employee_cost_v;
drop view if exists public.payroll_pay_type_summary_v;
drop view if exists public.payroll_register_monthly_v;
drop view if exists public.payroll_combined_cost_v;
drop view if exists public.payroll_register_bucket_v;
drop view if exists public.payroll_time_daily_summary_v;

-- ── 3. The tables ───────────────────────────────────────────────────────────
-- Children first, so no CASCADE is needed anywhere: a CASCADE here could take
-- an object nobody listed. Policies, grants, indexes, the stamp trigger and
-- the batch foreign keys go with the tables.
drop table if exists public.payroll_register_lines;
drop table if exists public.payroll_time_lines;
drop table if exists public.payroll_import_batches;

-- ── 4. Ask SILO stops offering them ─────────────────────────────────────────
-- Two statements, deliberately. refresh_chat_schema_catalog() keeps every
-- OTHER relation's row current after a schema change and, on production,
-- PRUNES rows whose relation has gone -- so it would remove these ten by
-- itself. The delete is explicit anyway, because this file should not depend
-- on the body of a function it does not define: a refresh that stops pruning
-- would otherwise leave Ask SILO offering a surface that is gone, silently.
-- Either statement suffices; the suite's keepcatalog mutation removes both.
select public.refresh_chat_schema_catalog();

delete from public.silo_chat_schema_catalog
 where relname in (
   'payroll_import_batches', 'payroll_register_lines', 'payroll_time_lines',
   'payroll_combined_cost_v', 'payroll_department_cost_v',
   'payroll_employee_cost_v', 'payroll_pay_type_summary_v',
   'payroll_register_bucket_v', 'payroll_register_monthly_v',
   'payroll_time_daily_summary_v');

-- ── 4b. The calendar's own description stops advertising paydays ────────────
-- refresh_chat_schema_catalog() PRESERVES a curated description, so deleting
-- the payroll rows leaves calendar_events_v telling the model it projects
-- paydays. A model that believes it then reads zero rows and answers "no
-- paydays scheduled" instead of "SILO does not track paydays" -- the same
-- stale-surface fault this migration removes everywhere else. Rewritten only
-- where it still says what it said, so a later edit is not clobbered.
update public.silo_chat_schema_catalog set
  description = $d$Org calendar -- one time layer over launches, tasks, POs, AP, live slots and mail.$d$,
  updated_at = now()
where relname = 'calendar_events_v'
  and description = $d$Org calendar -- one time layer over launches, tasks, POs, AP, paydays, live slots and mail.$d$;

-- ── 5. Nothing payroll-shaped is left in public ─────────────────────────────
-- Named relations only -- a later company-specific payroll table would be a
-- different change, and this check is about THIS file having finished its job.
do $$
declare v_left text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into v_left
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'v', 'm')
     and c.relname in (
       'payroll_import_batches', 'payroll_register_lines', 'payroll_time_lines',
       'payroll_combined_cost_v', 'payroll_department_cost_v',
       'payroll_employee_cost_v', 'payroll_pay_type_summary_v',
       'payroll_register_bucket_v', 'payroll_register_monthly_v',
       'payroll_time_daily_summary_v');
  if v_left is not null then
    raise exception 'payroll relations survived the drop: %', v_left;
  end if;
end $$;

