-- ── Today: audiences, the money loop and the coverage lens (20261212080000) ──
-- Blake, 2026-12-12: "Should be owner executive cant just be one person?" and
-- "Def cool how to ensure all be captured". An audience is a view, never a
-- permission; the areas are what coverage is measured over; and one block of
-- kind `coverage` says what nothing on the board is watching.
--
-- No row of silo_board_areas is read here, and no new column is named: a table
-- or column reference resolves at PLAN time, and this file must answer between
-- a merge and the apply that creates them. Rows of the older tables are read
-- through to_jsonb(...) for the same reason.
select
  case
    when not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'silo_board_jobs'
         and column_name = 'audience')
      then 'MISSING: silo_board_jobs.audience (20261212080000 not applied)'
    when to_regclass('public.silo_board_areas') is null
      then 'MISSING: silo_board_areas (20261212080000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_board_areas'))
      then 'BROKEN: silo_board_areas has RLS off'
    when exists (select 1 from pg_policy p
                  where p.polrelid = to_regclass('public.silo_board_areas')
                    and p.polcmd <> 'r')
      then 'BROKEN: silo_board_areas has a write policy -- a browser could decide what counts as covered'
    when has_table_privilege('authenticated', to_regclass('public.silo_board_areas'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_board_areas'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_board_areas'), 'delete')
      then 'BROKEN: authenticated can write silo_board_areas'
    when has_table_privilege('anon', to_regclass('public.silo_board_areas'), 'select')
      then 'BROKEN: anon can read silo_board_areas'
    when not exists (
      select 1 from pg_constraint
       where conrelid = to_regclass('public.silo_board_blocks')
         and conname = 'silo_board_blocks_kind_check'
         and pg_get_constraintdef(oid) like '%coverage%')
      then 'MISSING: the kind CHECK does not allow a coverage block (20261212080000 not applied)'
    when not exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'kind') = 'coverage')
      then 'MISSING: no active coverage block -- Today cannot say what it is not watching (20261212080000 not applied)'
    when exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'kind') = 'coverage'
         and position('{{company}}' in b.query) = 0)
      then 'BROKEN: the coverage block runs without the company token'
    when (select count(distinct coalesce(to_jsonb(j) ->> 'audience', 'owner'))
            from public.silo_board_jobs j where j.active) < 2
      then 'MISSING: only one audience ships, so the switcher has nothing to switch (20261212080000 not applied)'
    else 'ok'
  end as silo_board_audiences;
