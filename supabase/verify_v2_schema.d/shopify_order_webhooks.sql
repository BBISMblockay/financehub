-- ── Shopify order webhooks: today's sales, live (20261214100000) ────────────
-- The whole point of the design is that nothing a webhook sends becomes a
-- number: it names a DAY, and the nightly sync's own code rebuilds it. These
-- checks hold that shape, and hold the three service-role functions out of the
-- browser's reach. Reads catalogs only: a plain table reference resolves at
-- PLAN time and would abort this file between a merge and its apply.
select
  case
    when to_regclass('public.shopify_webhook_events') is null
      or to_regclass('public.shopify_live_refresh_days') is null
      then 'MISSING: Shopify order webhook tables (20261214100000 not applied)'
    when exists (select 1 from pg_class c
                  where c.oid in (to_regclass('public.shopify_webhook_events'), to_regclass('public.shopify_live_refresh_days'))
                    and not c.relrowsecurity)
      then 'BROKEN: a Shopify webhook table has RLS off'
    when has_table_privilege('authenticated', to_regclass('public.shopify_webhook_events'), 'select')
      or has_table_privilege('authenticated', to_regclass('public.shopify_live_refresh_days'), 'select')
      or has_table_privilege('anon', to_regclass('public.shopify_webhook_events'), 'select')
      then 'BROKEN: a browser can read the Shopify webhook queue -- it is service role only'
    when not exists (select 1 from pg_index i
                      where i.indrelid = to_regclass('public.shopify_webhook_events')
                        and i.indisunique
                        and pg_get_indexdef(i.indexrelid) like '%connection_id%webhook_id%')
      then 'BROKEN: a retried Shopify delivery is no longer a no-op (the unique index is gone)'
    when to_regprocedure('public.shopify_webhook_record(text, text, text, timestamptz, date[])') is null
      or to_regprocedure('public.shopify_claim_live_refresh(text, integer, integer)') is null
      or to_regprocedure('public.shopify_finish_live_refresh(uuid, date, text, boolean, text)') is null
      then 'MISSING: a Shopify live-refresh function (20261214100000 not applied)'
    when has_function_privilege('authenticated', 'public.shopify_webhook_record(text, text, text, timestamptz, date[])', 'execute')
      or has_function_privilege('authenticated', 'public.shopify_claim_live_refresh(text, integer, integer)', 'execute')
      or has_function_privilege('authenticated', 'public.shopify_finish_live_refresh(uuid, date, text, boolean, text)', 'execute')
      or has_function_privilege('anon', 'public.shopify_webhook_record(text, text, text, timestamptz, date[])', 'execute')
      then 'BROKEN: a browser can drive the Shopify live refresh'
    -- refreshed_at takes the claim's own dirty stamp, never now(): a webhook
    -- that arrived mid-rebuild must leave its day dirty. Settling with now()
    -- swallows it, and nothing else in the system would notice.
    when (select pg_get_functiondef(to_regprocedure('public.shopify_finish_live_refresh(uuid, date, text, boolean, text)')))
         not like '%claim_dirty_at%'
      then 'CRITICAL: shopify_finish_live_refresh no longer settles against the claim''s dirty stamp -- a webhook arriving mid-rebuild is lost'
    when to_regclass('public.shopify_live_freshness_v') is null
      then 'MISSING: shopify_live_freshness_v'
    when to_regclass('public.shopify_live_state') is null
      then 'MISSING: shopify_live_state (20261214140000 not applied)'
    when has_table_privilege('authenticated', to_regclass('public.shopify_live_state'), 'select')
      or has_table_privilege('anon', to_regclass('public.shopify_live_state'), 'select')
      then 'BROKEN: a browser can read shopify_live_state -- it is service role only'
    -- The view is a DEFINER wrapper (days_pending counts a service-role-only
    -- table, so an invoker view raises permission denied on any select naming
    -- it). That makes the explicit company filter the tenant boundary here, and
    -- losing it would show one workspace another's stores.
    when exists (select 1 from pg_class c
                  where c.oid = to_regclass('public.shopify_live_freshness_v')
                    and c.reloptions::text like '%security_invoker=true%')
      then 'BROKEN: shopify_live_freshness_v is security_invoker again -- its days_pending count raises permission denied for a browser'
    when pg_get_viewdef(to_regclass('public.shopify_live_freshness_v')) not like '%active_company_id()%'
      then 'CRITICAL: shopify_live_freshness_v is a definer wrapper with no company filter -- it would show one workspace another''s stores'
    when not exists (select 1 from public.silo_cron_jobs j
                      where j.job_key = 'shopify_live_refresh' and j.is_active)
      then 'BROKEN: the minute job that drains the Shopify live queue is not scheduled'
    else 'ok'
  end as shopify_order_webhooks;
