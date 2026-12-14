-- ── A day's rebuild is one transaction (20261214190000) ─────────────────────
-- The rebuild used to delete a day's rows and then upsert the new ones in
-- chunks, each its own transaction through PostgREST, so between them the day
-- was visibly incomplete: Dec 13 read $87,750 against a real $135,669 and the
-- page showed a false "-$48k". The swap is what makes a reader see the old day
-- or the new one and never half of either. If it goes missing the sync does
-- not fail -- it goes back to being wrong for a few seconds a minute, which no
-- check but this one would notice.
select
  case
    when to_regclass('public.sales_by_day_rebuild') is null
      then 'MISSING: sales_by_day_rebuild (20261214190000 not applied); a rebuild has nowhere to stage and cannot swap'
    when to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)') is null
      then 'MISSING: shopify_commit_sales_day_rebuild; a day would be replaced in several transactions again'
    when has_table_privilege('anon', 'public.sales_by_day_rebuild', 'select')
      or has_table_privilege('authenticated', 'public.sales_by_day_rebuild', 'select')
      then 'CRITICAL: a browser can read sales_by_day_rebuild, which holds every workspace''s staged rows. Run: revoke all on table public.sales_by_day_rebuild from anon, authenticated;'
    when has_function_privilege('anon', to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)'), 'execute')
      then 'CRITICAL: a browser can run the sales-day swap, which deletes and writes sales_by_day. Run: revoke all on function public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz) from public, anon, authenticated;'
    when pg_get_functiondef(to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)'))
         not like '%coalesce(d.total_orders, 0) > 0%'
      then 'BROKEN: the swap no longer spares refund rows, so every refund on a rebuilt day is deleted and never written back'
    when pg_get_functiondef(to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)'))
         not like '%d.day_date >= p_start%'
      then 'BROKEN: the swap no longer bounds its delete to the rebuilt window'
    when pg_get_functiondef(to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)'))
         not like '%pg_advisory_xact_lock%'
      then 'BROKEN: the swap takes no per-shop lock, so the nightly run and the minute refresh can rebuild one day at once and leave behind a row neither of them built'
    when pg_get_functiondef(to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)'))
         not like '%x.newest > p_synced_at%'
      then 'BROKEN: the swap no longer declines a day already rebuilt from a newer fetch, so a slow nightly run can write pre-cancellation rows back over a corrected day'
    when to_regprocedure('public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date)') is not null
      then 'BROKEN: the six-argument swap is back; a caller that omits the fetch stamp would skip the staleness check entirely'
    else 'ok'
  end as sales_day_atomic_swap_check;
