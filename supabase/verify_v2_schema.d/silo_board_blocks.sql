-- ── The suite board: declared SQL as data, and no way to write it (20261211090000) ──
-- silo_board_blocks holds SQL that runs on a person's board. The whole safety
-- argument is that NOBODY but a migration can put a row there, that every row
-- is one self-scoping SELECT, and that the query still runs under the viewer's
-- own RLS through chat_run_readonly_query. Each predicate below is one way
-- that argument could quietly stop being true.
select
  case
    when to_regclass('public.silo_board_blocks') is null
      then 'MISSING: silo_board_blocks (20261211090000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_board_blocks'))
      then 'BROKEN: silo_board_blocks has row level security off'
    when has_table_privilege('authenticated', to_regclass('public.silo_board_blocks'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_board_blocks'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_board_blocks'), 'delete')
      then 'CRITICAL: authenticated may write silo_board_blocks -- a browser could choose the SQL a board runs'
    when has_table_privilege('anon', to_regclass('public.silo_board_blocks'), 'select')
      then 'BROKEN: anon may read silo_board_blocks'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_board_blocks')
         and p.polcmd in ('a', 'w', 'd', '*'))
      then 'CRITICAL: silo_board_blocks has a write policy -- blocks are shipped by migration only'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_board_blocks')
         and p.polcmd = 'r'
         and pg_get_expr(p.polqual, p.polrelid) ilike '%active_company_id()%')
      then 'BROKEN: silo_board_blocks is not scoped to the active company on read'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_board_blocks')
         and c.conname = 'silo_board_blocks_query_shape')
      then 'CRITICAL: silo_board_blocks_query_shape is gone -- a block''s query is no longer held to one SELECT'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_board_blocks')
         and c.conname = 'silo_board_blocks_query_shape'
         and pg_get_constraintdef(c.oid) like '%{{company}}%')
      then 'CRITICAL: a board block no longer has to scope itself to one workspace'
    -- No predicate here READS a silo_board_blocks row. A plain table
    -- reference resolves at PLAN time, so one SELECT against a table this
    -- same migration creates would abort the whole verify file in the window
    -- between a merge and its apply -- the fault 20261207060000 paid for.
    -- That the SHIPPED rows satisfy the shape is asserted in
    -- scripts/tests/silo-board-database.test.mjs instead, where the table is
    -- built from the migration itself.
    else 'ok'
  end as silo_board_blocks_check;

-- The cross-domain view. It exists so a launch, the purchase order behind each
-- product and whether that product can actually SELL are one read: on
-- production, eight products went live against a purchase order marked
-- received with no stock row of any kind, and no page could see it. It must
-- stay security_invoker (the launch tables' RLS is the boundary), it must stay
-- unreadable to anon, and it must keep the two columns that separate "sold
-- out" from "SILO has never heard of this product".
select
  case
    when to_regclass('public.launch_stock_readiness_v') is null
      then 'MISSING: launch_stock_readiness_v (20261211090000 not applied)'
    when not exists (
      select 1 from pg_class c
       where c.oid = to_regclass('public.launch_stock_readiness_v')
         and c.reloptions @> array['security_invoker=true'])
      then 'CRITICAL: launch_stock_readiness_v is not security_invoker -- it would read across workspaces'
    when has_table_privilege('anon', to_regclass('public.launch_stock_readiness_v'), 'select')
      then 'BROKEN: anon may read launch_stock_readiness_v'
    when not has_table_privilege('authenticated', to_regclass('public.launch_stock_readiness_v'), 'select')
      then 'BROKEN: a signed-in person cannot read launch_stock_readiness_v'
    when not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'launch_stock_readiness_v'
         and column_name = 'is_sellable')
      or not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'launch_stock_readiness_v'
         and column_name = 'unknown_to_stock')
      then 'BROKEN: launch_stock_readiness_v lost is_sellable or unknown_to_stock -- the board cannot tell empty from unknown'
    when exists (
      select 1 from pg_views v
       where v.schemaname = 'public' and v.viewname = 'launch_stock_readiness_v'
         and v.definition ilike '%inventory_on_hand_current_mv%')
      then 'BROKEN: launch_stock_readiness_v reads the matview directly -- authenticated has no grant on it, so stock reads as zero for everyone'
    when to_regprocedure('public.silo_day_count(integer)') is null
      then 'MISSING: silo_day_count -- every board sentence counting days breaks'
    when not has_function_privilege('authenticated', to_regprocedure('public.silo_day_count(integer)'), 'execute')
      then 'BROKEN: a signed-in person cannot run silo_day_count, so every board block fails'
    else 'ok'
  end as launch_stock_readiness_check;
