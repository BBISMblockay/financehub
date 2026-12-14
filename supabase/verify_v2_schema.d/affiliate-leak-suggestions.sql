-- ── Affiliate leak suggestions (20261214080000) ─────────────────────────────
-- A suggestion costs nothing when it is wrong about a coupon site and a great
-- deal when it is wrong about a person: the counts behind it are a whole
-- store's traffic, so each predicate below is a way that could become
-- readable, writable or cross-company.
select 'affiliate source daily' as check_name,
  case
    when to_regclass('public.affiliate_source_daily') is null
      then 'MISSING: affiliate_source_daily (20261214080000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.affiliate_source_daily'))
      then 'CRITICAL: affiliate_source_daily has row level security off -- one workspace could read another store''s traffic'
    when has_table_privilege('anon', to_regclass('public.affiliate_source_daily'), 'select')
      then 'CRITICAL: anon may read affiliate_source_daily'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.affiliate_source_daily')
         and p.polcmd = 'r'
         and pg_get_expr(p.polqual, p.polrelid) ilike '%active_company_id()%')
      then 'CRITICAL: affiliate_source_daily is not scoped to the active company on read'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.affiliate_source_daily')
         and p.polcmd in ('a', 'w', 'd', '*'))
      then 'BROKEN: affiliate_source_daily has a write policy -- a person could type the evidence a suggestion rests on'
    when has_table_privilege('authenticated', to_regclass('public.affiliate_source_daily'), 'insert')
      then 'BROKEN: authenticated may insert into affiliate_source_daily -- only the nightly run writes counts'
    when to_regprocedure('public.affiliate_summarise_order_sources(uuid, date)') is null
      then 'MISSING: affiliate_summarise_order_sources (20261214080000 not applied)'
    when not (select p.prosecdef from pg_proc p
               where p.oid = to_regprocedure('public.affiliate_summarise_order_sources(uuid, date)'))
      then 'BROKEN: affiliate_summarise_order_sources is not SECURITY DEFINER, so the nightly run cannot write the summary'
    when has_function_privilege('anon', to_regprocedure('public.affiliate_summarise_order_sources(uuid, date)'), 'execute')
      then 'CRITICAL: anon may run a whole store''s journeys through the summariser'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_summarise_order_sources(uuid, date)'))
         not like '%can_manage_affiliate_programs()%'
      then 'CRITICAL: the summariser no longer holds a caller to their own company and the program-money gate'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_summarise_order_sources(uuid, date)'))
         not like '%delete from public.affiliate_source_daily%'
      then 'BROKEN: the summariser no longer replaces a day, so a second run would double its counts'
    when to_regprocedure('public.affiliate_source_days_pending(uuid, integer, integer, integer)') is null
      then 'MISSING: affiliate_source_days_pending -- the nightly run has no list of days to ask for'
    when has_function_privilege('anon', to_regprocedure('public.affiliate_source_days_pending(uuid, integer, integer, integer)'), 'execute')
      then 'CRITICAL: anon may read which days of a store have been summarised'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_source_days_pending(uuid, integer, integer, integer)'))
         not like '%v_recheck%'
      then 'BROKEN: the most recent days are no longer re-read, so an order arriving after its own day was summarised is never counted'
    when to_regclass('public.affiliate_source_day_state') is null
      then 'MISSING: affiliate_source_day_state -- the backfill has no cursor, so every quiet day would be asked for again every night'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.affiliate_source_day_state'))
      then 'BROKEN: affiliate_source_day_state has row level security off'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.affiliate_source_day_state')
         and p.polcmd in ('a', 'w', 'd', '*'))
      then 'BROKEN: affiliate_source_day_state has a write policy -- a person could mark a day summarised that never was'
    -- 20261214110000. Shopify's journeys arrive a day or more after the order,
    -- so the day the nightly run summarises first has none; without this a day
    -- whose journeys landed late keeps its zeros and its referring sites are
    -- silently absent for ever.
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.affiliate_source_day_state')
         and a.attname = 'provisional' and not a.attisdropped)
      then 'BROKEN: affiliate_source_day_state.provisional is gone -- a day summarised before its journeys arrived would never be read again. Run 20261214110000'
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.affiliate_source_day_state')
         and a.attname = 'orders_with_evidence' and not a.attisdropped)
      then 'BROKEN: affiliate_source_day_state.orders_with_evidence is gone -- a day would be finished by ONE early journey, leaving the rest of its orders uncounted'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_summarise_order_sources(uuid, date)'))
         not like '%v_orders > v_evidence%'
      then 'BROKEN: a day is finished by its counted touches rather than by whether its journeys arrived -- one early journey, or journeys to the brand''s own store, would end it'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_source_days_pending(uuid, integer, integer, integer)'))
         not like '%h.provisional%'
      then 'BROKEN: a provisional day is no longer asked for again, so its referring sites stay absent'
    when to_regprocedure('public.affiliate_journey_host(jsonb)') is null
      then 'MISSING: affiliate_journey_host -- the one place a journey visit becomes a host'
    else 'ok'
  end as status;

-- What the panel reads, and what a person has already judged.
select 'affiliate payout block suggestions' as check_name,
  case
    when to_regprocedure('public.affiliate_payout_block_suggestions(integer, integer)') is null
      then 'MISSING: affiliate_payout_block_suggestions (20261214080000 not applied)'
    when (select p.prosecdef from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_payout_block_suggestions(integer, integer)'))
      then 'CRITICAL: affiliate_payout_block_suggestions is SECURITY DEFINER -- RLS no longer answers for the caller, so it would suggest from every workspace''s traffic'
    when has_function_privilege('anon', to_regprocedure('public.affiliate_payout_block_suggestions(integer, integer)'), 'execute')
      then 'CRITICAL: anon may read which of a brand''s channels carry its affiliate codes'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_payout_block_suggestions(integer, integer)'))
         not like '%affiliate_payout_block_dismissals%'
      then 'BROKEN: a dismissed source is suggested again -- "not a leak" stopped meaning anything'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_payout_block_suggestions(integer, integer)'))
         not like '%affiliate_payout_blocks%'
      then 'BROKEN: a source an active rule already covers is suggested again'
    when to_regclass('public.affiliate_payout_block_dismissals') is null
      then 'MISSING: affiliate_payout_block_dismissals'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.affiliate_payout_block_dismissals'))
      then 'BROKEN: affiliate_payout_block_dismissals has row level security off'
    when has_table_privilege('anon', to_regclass('public.affiliate_payout_block_dismissals'), 'select')
      then 'BROKEN: anon may read affiliate_payout_block_dismissals'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.affiliate_payout_block_dismissals')
         and p.polcmd = 'r'
         and pg_get_expr(p.polqual, p.polrelid) ilike '%active_company_id()%')
      then 'CRITICAL: affiliate_payout_block_dismissals is not scoped to the active company on read'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.affiliate_payout_block_dismissals')
         and p.polcmd in ('a', 'w', 'd', '*')
         and pg_get_expr(p.polqual, p.polrelid) ilike '%can_manage_affiliate_programs()%')
      then 'BROKEN: who may judge a source "not a leak" is no longer the program-money gate'
    when not exists (
      select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid
       where i.indrelid = to_regclass('public.affiliate_payout_block_dismissals') and i.indisunique
         and ic.relname = 'affiliate_payout_block_dismissals_identity')
      then 'BROKEN: affiliate_payout_block_dismissals_identity is gone -- one source could be dismissed twice'
    else 'ok'
  end as status;
