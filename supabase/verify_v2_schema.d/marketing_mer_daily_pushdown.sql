-- ── The MER view keeps its pushdown shape (20261208110000) ──────────────────
-- Reached through to_regclass(), never a '...'::regclass cast: a literal cast
-- resolves when the STATEMENT IS PARSED, so a branch written to say "this is
-- missing" would never run and the whole fragment would raise instead.
--
-- WHAT THIS GUARDS. The view used to FULL OUTER JOIN spend to online revenue,
-- and its day_date was a coalesce of the two sides, which a filter cannot be
-- pushed through: every read aggregated the WHOLE history of sales_by_day for
-- the workspace (1,280,685 rows, 16,922 ms) and then kept 90 days of the
-- result, against an 8 s authenticated statement_timeout. A future edit that
-- reintroduces a full join -- or that groups by day without the company --
-- brings that back, and nothing else would notice: the NUMBERS stay right, only
-- the page stops loading. So this checks the shape, and says what each failure
-- costs.
select
  case
    when to_regclass('public.v_marketing_mer_daily') is null
      then 'MISSING: v_marketing_mer_daily; /v2/marketing-overview.html loses its MER series and the paid-spend tie-outs have nothing to agree with'
    when pg_get_viewdef(to_regclass('public.v_marketing_mer_daily')) ilike '%full join%'
      then 'BROKEN: v_marketing_mer_daily is a FULL OUTER JOIN again, so a day filter cannot reach either table and every read aggregates the workspace''s whole sales history (16,922 ms for 90 days on the biggest tenant, against an 8 s timeout). Re-apply 20261208110000'
    when pg_get_viewdef(to_regclass('public.v_marketing_mer_daily')) not ilike '%union all%'
      then 'BROKEN: v_marketing_mer_daily no longer unions its two sides; the day filter is pushed into each branch only when day_date is a grouping key of one plain aggregate. Re-apply 20261208110000'
    when pg_get_viewdef(to_regclass('public.v_marketing_mer_daily')) not ilike '%group by%company_entity_id%'
      then 'CRITICAL — v_marketing_mer_daily groups without company_entity_id, so one company''s spend and another''s revenue land on the same row'
    when pg_get_viewdef(to_regclass('public.v_marketing_mer_daily')) not ilike '%store_type%'
      then 'BROKEN: v_marketing_mer_daily no longer restricts revenue to the ONLINE location, so retail sales are being divided by online ad spend'
    when pg_get_viewdef(to_regclass('public.v_marketing_mer_daily')) not ilike '%ga4%'
      then 'BROKEN: v_marketing_mer_daily counts GA4 rows as spend; GA4 is directional, not billed, so blended spend would be overstated'
    when not exists (select 1 from pg_class c
                      where c.oid = to_regclass('public.v_marketing_mer_daily')
                        and c.reloptions::text ilike '%security_invoker=true%')
      then 'CRITICAL — v_marketing_mer_daily is no longer security_invoker, so it reads sales_by_day and marketing_kpis_daily as its owner and RLS no longer scopes it to the caller''s company'
    when has_table_privilege('anon', to_regclass('public.v_marketing_mer_daily'), 'select')
      then 'CRITICAL — anon can read v_marketing_mer_daily. Run: revoke all on public.v_marketing_mer_daily from anon;'
    when not has_table_privilege('authenticated', to_regclass('public.v_marketing_mer_daily'), 'select')
      then 'BROKEN: authenticated cannot read v_marketing_mer_daily; the marketing page''s MER series would fail with permission denied'
    else 'OK: marketing MER view keeps its pushdown shape (20261208110000)'
  end as marketing_mer_daily_check;
