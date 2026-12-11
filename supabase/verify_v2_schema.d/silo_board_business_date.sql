-- ── The suite board reads the COMPANY's day, not the session's (20261211120000) ──
-- current_date in Postgres is the database session's date, which is UTC here.
-- A board that uses it tells a workspace west of UTC what tomorrow looks like,
-- for as long as the two midnights are apart -- most of a Pacific working day.
-- Every date on this board therefore goes through silo_business_today(), and
-- this check is how a replacement block, or a view recreated from the older
-- file, is caught. Reading rows of silo_board_blocks is safe here: the table
-- is created by 20261211090000, which was applied before this file shipped, so
-- nothing in this statement resolves against something that may not exist yet.
select
  case
    when to_regclass('public.silo_board_blocks') is null
      then 'MISSING: silo_board_blocks (20261211090000 not applied)'
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'silo_business_today')
      then 'MISSING: silo_business_today() -- the board has no company date to read'
    when exists (
      select 1 from public.silo_board_blocks b
       where b.query ~ '\ycurrent_date\y')
      then 'BROKEN: a board block reads current_date -- that is the database session''s day, not the company''s (20261211120000 owed)'
    when to_regclass('public.launch_stock_readiness_v') is null
      then 'MISSING: launch_stock_readiness_v'
    when pg_get_viewdef(to_regclass('public.launch_stock_readiness_v')) ~ '\ycurrent_date\y'
      then 'BROKEN: launch_stock_readiness_v counts days to a launch from the session''s date (20261211120000 owed)'
    when not exists (
      select 1 from public.silo_board_blocks b
       where b.block_key = 'owner.lead.launch_at_risk'
         and b.query like '%launch_calendar%')
      then 'BROKEN: the owner lead no longer reads launch_calendar -- a launch with no products on it cannot reach the board'
    else 'ok'
  end as silo_board_business_date;
