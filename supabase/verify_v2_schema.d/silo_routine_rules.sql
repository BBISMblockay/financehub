-- ── Routines are RULES: a finder, not one record (20261209190000) ──
-- A clock routine finds its own records. Each predicate below is a way that
-- could turn back into something else: a routine locked to one record (which
-- is what Blake said must be impossible, not merely discouraged), a finder a
-- client can write (a person would then be writing SQL that runs with the
-- clock's own privileges), a missing dedupe (the same rule asking about the
-- same record every morning), or a declaration that names a column the table
-- does not have (which is how set_payment_request_state spent two days
-- writing `status` to a table whose column is `workflow_status`).
select
  case
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.silo_routines')
         and a.attname = 'finder_key' and not a.attisdropped)
      then 'MISSING: silo_routines.finder_key (20261209190000 not applied)'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_routines')
         and c.conname = 'silo_routines_clock_is_a_rule'
         and pg_get_constraintdef(c.oid) ilike '%finder_key is not null%'
         and pg_get_constraintdef(c.oid) ilike '%target_id is null%')
      then 'CRITICAL: a clock routine may name a single record again -- a routine could replay one item for ever'
    when to_regclass('public.silo_routine_finders') is null
      then 'MISSING: silo_routine_finders'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_routine_finders'))
      then 'BROKEN: silo_routine_finders has row level security off'
    when has_table_privilege('authenticated', to_regclass('public.silo_routine_finders'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_routine_finders'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_routine_finders'), 'delete')
      then 'CRITICAL: a client may write a finder -- its SQL runs inside a definer function with the clock''s privileges'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_routine_finders')
         and p.polcmd in ('a', 'w', 'd', '*'))
      then 'CRITICAL: silo_routine_finders has a write policy -- a person could write the SQL a rule runs'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_routine_finders')
         and c.conname = 'silo_routine_finders_query_shape'
         and pg_get_constraintdef(c.oid) ilike '%company_entity_id = $1%')
      then 'CRITICAL: a finder no longer has to scope itself by company -- in a definer function that predicate IS the tenant boundary'
    when to_regclass('public.silo_routine_record_runs') is null
      then 'MISSING: silo_routine_record_runs -- nothing remembers which records a rule has asked about'
    when not exists (
      select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid
       where i.indrelid = to_regclass('public.silo_routine_record_runs') and i.indisunique
         and ic.relname = 'silo_routine_record_runs_once')
      then 'BROKEN: the once-per-record index is gone -- a rule could ask about the same record every morning'
    when has_table_privilege('authenticated', to_regclass('public.silo_routine_record_runs'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_routine_record_runs'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_routine_record_runs'), 'delete')
      then 'BROKEN: a client may write the once-per-record log, so it could silence a rule or make it repeat'
    else 'ok'
  end as silo_routine_rules_check;

-- Every finder that exists must still be one self-scoping, read-only SELECT,
-- and must read its dates in the WORKSPACE's day: the clock session's own day
-- is UTC, so a Pacific workspace asked after 4pm would see tomorrow's date and
-- a "N days past due" rule would raise its card a local day early.
-- The CHECK enforces the shape on write; this says so about the rows that are
-- there, because a row predating a tightened CHECK is exactly what a CHECK
-- does not catch.
--
-- Read through query_to_xml, the pattern the base file uses for the ledger
-- balance check: a plain `from public.silo_routine_finders` resolves at PLAN
-- time, so between a merge and its apply this statement would abort rather
-- than report, which is the fault class #1627 was.
select
  case
    when to_regclass('public.silo_routine_finders') is null
      then 'MISSING: silo_routine_finders'
    when (xpath('/row/n/text()', query_to_xml(
      'select count(*) as n from public.silo_routine_finders f
        where f.query !~* ''^\s*select\s''
           or position('';'' in f.query) > 0
           or position(''company_entity_id = $1'' in f.query) = 0', false, true, '')))[1]::text <> '0'
      then 'CRITICAL: a stored finder is not one self-scoping SELECT'
    when (xpath('/row/n/text()', query_to_xml(
      'select count(*) as n from public.silo_routine_finders f
        where f.query ~* ''\y(insert|update|delete|drop|alter|grant|revoke|create|truncate)\y''', false, true, '')))[1]::text <> '0'
      then 'CRITICAL: a stored finder contains a write statement'
    when (xpath('/row/n/text()', query_to_xml(
      'select count(*) as n from public.silo_routine_finders f
        where f.query ~* ''\y(current_date|current_time|localtimestamp|localtime)\y''
           or f.query ~* ''now\(\)\s*::\s*date''', false, true, '')))[1]::text <> '0'
      then 'CRITICAL: a stored finder reads the DATABASE day -- "N days past its ETA" would fire a day early for any workspace behind UTC'
    when (xpath('/row/n/text()', query_to_xml(
      'select count(*) as n from public.silo_routine_finders f
         left join public.silo_action_capabilities c on c.capability = f.capability
        where f.active and (c.capability is null or c.record_write is null)', false, true, '')))[1]::text <> '0'
      then 'BROKEN: a live rule points at a capability that changes nothing in SILO'
    else 'ok'
  end as silo_routine_finders_rows_check;

-- THE DECLARATION TEST. Every active record_write capability must name a
-- column that EXISTS on the table it acts on, and a find_by column that
-- exists. set_payment_request_state declared `status` on payment_requests
-- (whose column is `workflow_status`) from 20261207060000 to 20261209190000,
-- and nothing failed: the apply path refuses at the catalog check, so the
-- fault only ever showed as a card that would not work.
--
-- verify-only: needs production's own tables. The database test runs every
-- other statement in this file against its PGlite fixture, which holds some of
-- production's tables and not others -- so this one would read "a table that
-- does not exist" there and mean nothing. The fixture checks the declarations
-- it CAN judge (test AO), and this is the half that judges all of them, on the
-- real database, every day.
select
  case
    when exists (
      select 1 from public.silo_action_capabilities c
       where c.active and c.record_write is not null
         and (c.target_table is null
              or to_regclass('public.' || quote_ident(c.target_table)) is null))
      then 'BROKEN: a live capability names a table that does not exist'
    when exists (
      select 1 from public.silo_action_capabilities c
       where c.active and c.record_write is not null
         and not exists (
           select 1 from information_schema.columns ic
            where ic.table_schema = 'public'
              and ic.table_name = c.target_table
              and ic.column_name = c.record_write->>'column'))
      then 'BROKEN: a live capability writes a column that does not exist -- the card can only ever fail'
    when exists (
      select 1 from public.silo_action_capabilities c
       where c.active and c.record_write->>'find_by' is not null
         and not exists (
           select 1 from information_schema.columns ic
            where ic.table_schema = 'public'
              and ic.table_name = c.target_table
              and ic.column_name = c.record_write->>'find_by'))
      then 'BROKEN: a live capability finds records by a column that does not exist'
    when exists (
      select 1 from public.silo_action_capabilities c
       where c.active and c.follow_up->>'column' is not null
         and not exists (
           select 1 from information_schema.columns ic
            where ic.table_schema = 'public'
              and ic.table_name = c.target_table
              and ic.column_name = c.follow_up->>'column'))
      then 'BROKEN: a live capability''s follow-up writes a column that does not exist'
    else 'ok'
  end as silo_action_declarations_check;
