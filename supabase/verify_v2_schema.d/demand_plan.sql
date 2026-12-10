-- ── The demand plan (20261210003000) ─────────────────────────────────────────
-- Every object is reached through to_regclass(), never a literal cast: a
-- literal is resolved when the STATEMENT IS PARSED, so a branch written to say
-- "this is missing" would never run and the whole file would raise between a
-- merge and its apply.
--
-- WHAT COULD GO WRONG, in the order this checks it:
--
--   * The migration is not applied, so the Demand plan tab has nothing to read.
--   * A view loses security_invoker, which would serve one workspace's buy plan
--     to another -- the plan carries stock, costs of being out, and factories.
--   * demand_plan_v stops naming where its lead time came from. That is the
--     one failure that looks RIGHT: every row still carries a number, and a
--     company median taken from planned dates reads exactly like a measured
--     one. Production's planned dates run about 19 days optimistic (41 received
--     POs, median actual 92 days against a planned 73.5, 37 of 41 late), so a
--     silent fallback buys late and nothing on screen says so.
--   * The seasonal verdict loses its year-of-history guard, so a title too
--     young to have an arrival window gets told not to buy.
--   * The seasonal window stops following each title's OWN lead time, so a
--     title that ships in two weeks is judged on the season the company's
--     median lead would have landed in -- which silently drops it from the
--     buy list.
--   * An out-of-season title starts carrying a buy quantity again, so the
--     status says don't and the number says how many.
--   * Either new table becomes readable by anon or writable without the admin
--     gate, or loses row-level security.
select
  case
    when to_regclass('public.demand_plan_v') is null
      then 'MISSING: demand_plan_v (20261210003000 not applied); the Inventory Manager''s Demand plan tab has no buy plan to read'
    when to_regclass('public.demand_plan_variants_v') is null
      then 'MISSING: demand_plan_variants_v (20261210003000 not applied); a title cannot open into its variant SKUs'
    when to_regclass('public.demand_lead_time_v') is null
      then 'MISSING: demand_lead_time_v (20261210003000 not applied); nothing can say where a lead time came from'
    when to_regclass('public.demand_plan_settings') is null
      then 'MISSING: demand_plan_settings (20261210003000 not applied); a workspace cannot set its own planning numbers'
    when to_regclass('public.demand_plan_exclusions') is null
      then 'MISSING: demand_plan_exclusions (20261210003000 not applied); "don''t buy this" has nowhere to be recorded'
    when exists (
      select 1 from pg_class c
       where c.oid in (to_regclass('public.demand_plan_v'),
                       to_regclass('public.demand_plan_variants_v'),
                       to_regclass('public.demand_lead_time_v'))
         and coalesce((select option_value from pg_options_to_table(c.reloptions)
                        where option_name = 'security_invoker'), 'false') <> 'true')
      then 'CRITICAL: a demand plan view is not security_invoker, so one workspace''s buy plan, stock and factories are served to another'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.demand_plan_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname in ('lead_source', 'lead_basis', 'confidence',
                               'has_year_of_history', 'risk_30d', 'status',
                               'would_have_ordered_qty')) < 7
      then 'BROKEN: demand_plan_v no longer reports where its lead time came from or how confident it is; a guess and a measured number read the same'
    when position('has_year_of_history' in pg_get_viewdef(to_regclass('public.demand_plan_v'))) = 0
      then 'BROKEN: demand_plan_v''s out_of_season verdict lost its year-of-history guard; a title too young to have an arrival window is told not to buy'
    when position('lead_bucket' in pg_get_viewdef(to_regclass('public.demand_plan_v'))) = 0
      then 'BROKEN: demand_plan_v''s seasonal window no longer follows each title''s own lead time; a title that ships in weeks is judged on the company median''s season and drops out of the buy list'
    when position('out_of_season' in pg_get_viewdef(to_regclass('public.demand_plan_v'))) = 0
      then 'BROKEN: demand_plan_v no longer decides the seasonal verdict once, so its status and its quantity can disagree'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.demand_plan_variants_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname in ('units_window', 'window_days')) < 2
      then 'BROKEN: demand_plan_variants_v stopped saying which window its size mix came from; a shortened planning window would still split by last quarter''s mix'
    when exists (
      select 1 from pg_class c
       where c.oid in (to_regclass('public.demand_plan_settings'),
                       to_regclass('public.demand_plan_exclusions'))
         and not c.relrowsecurity)
      then 'CRITICAL: a demand plan table has row-level security off; its rows are every workspace''s'
    when has_table_privilege('anon', 'public.demand_plan_settings', 'select')
      or has_table_privilege('anon', 'public.demand_plan_exclusions', 'select')
      then 'CRITICAL: anon can read the demand plan tables'
    when (select count(*) from pg_policy p
           where p.polrelid = to_regclass('public.demand_plan_exclusions')) < 2
      or (select count(*) from pg_policy p
           where p.polrelid = to_regclass('public.demand_plan_settings')) < 2
      then 'BROKEN: a demand plan table lost a policy; either nobody can read it or anybody can write it'
    else 'ok demand plan: buy plan, variants, lead-time sources, settings and exclusions, each view company-scoped and each verdict carrying its basis'
  end as demand_plan;
