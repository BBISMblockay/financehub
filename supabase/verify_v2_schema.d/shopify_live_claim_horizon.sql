-- ── Shopify live feed: which days a rebuild may claim (20261214170000) ─────
-- The live feed claims only days it is FOR. Without this bound a refund on a
-- Black Friday order queues a 2,500-SKU rebuild inside an edge worker, which
-- dies on WORKER_RESOURCE_LIMIT and is retried until it burns its attempts,
-- while today's sales wait behind it. 20261214170000.
select
  case
    when to_regprocedure('public.shopify_claim_live_refresh(text, integer, integer)') is null
      then 'MISSING: shopify_claim_live_refresh'
    when pg_get_functiondef(to_regprocedure('public.shopify_claim_live_refresh(text, integer, integer)'))
         not like '%current_date - 3%'
      then 'CRITICAL: shopify_claim_live_refresh has no live horizon -- a historical day can be claimed for a live rebuild, which kills the worker and holds today''s sales behind it'
    when pg_get_functiondef(to_regprocedure('public.shopify_claim_live_refresh(text, integer, integer)'))
         not like '%current_date + 1%'
      then 'BROKEN: shopify_claim_live_refresh has no upper bound -- a skewed order date queues a day nothing can ever reconcile'
    else 'ok'
  end as shopify_live_claim_horizon;
