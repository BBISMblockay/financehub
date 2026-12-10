-- ── The buy plan (20261210060000) ────────────────────────────────────────────
-- Every object is reached through to_regclass(), never a literal cast: a
-- literal is resolved when the STATEMENT IS PARSED, so a branch written to say
-- "this is missing" would never run and the whole file would raise between a
-- merge and its apply.
--
-- WHAT COULD GO WRONG, in the order this checks it:
--
--   * The migration is not applied, so the Buy plan tab has nothing to read.
--   * buy_plan_v loses security_invoker, which would serve one workspace's
--     plan, stock, factories and open POs to another.
--   * The view stops saying WHERE its plan came from (plan_source,
--     history_basis, mix_source, lead_source). That is the failure that looks
--     right: every row still carries a quantity, and a run rate taken from a
--     90-day window reads exactly like the frozen forecast the company's own
--     method competition picked.
--   * The "is this a category SILO can buy at all" guard goes, and the plan
--     asks for units of a checkout service line. Measured on production
--     2026-12-10: that one row was the largest open to buy on the page.
--   * open_to_buy stops being floored at zero, so an over-bought category
--     reads as a negative order.
--   * order_by_date stops being clamped to today, so a category already past
--     its order date is given a date in the past as an instruction.
--   * Either new table becomes readable by anon or writable without the admin
--     gate, or loses row-level security.
select
  case
    when to_regclass('public.buy_plan_v') is null
      then 'MISSING: buy_plan_v (20261210060000 not applied); the Inventory Manager''s Buy plan tab has no plan to read'
    when to_regclass('public.buy_plan_settings') is null
      then 'MISSING: buy_plan_settings (20261210060000 not applied); a workspace cannot set its own plan window'
    when to_regclass('public.buy_plan_mix_overrides') is null
      then 'MISSING: buy_plan_mix_overrides (20261210060000 not applied); a buyer cannot set a category''s share of projected sales'
    when coalesce((select option_value from pg_options_to_table(
                     (select reloptions from pg_class where oid = to_regclass('public.buy_plan_v')))
                    where option_name = 'security_invoker'), 'false') <> 'true'
      then 'CRITICAL: buy_plan_v is not security_invoker, so one workspace''s plan, stock, factories and open POs are served to another'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.buy_plan_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname in ('plan_source', 'history_basis', 'mix_source',
                               'lead_source', 'lead_basis', 'projection_days',
                               'history_days', 'is_stocked', 'on_order_late')) < 9
      then 'BROKEN: buy_plan_v no longer says where its plan, its mix or its lead time came from; a run rate and the company''s own frozen forecast read the same on screen'
    when position('ever_ordered' in pg_get_viewdef(to_regclass('public.buy_plan_v'))) = 0
      then 'BROKEN: buy_plan_v lost the guard that a category must be stocked or once ordered; the plan asks for units of a service line nobody can buy'
    -- pg_get_viewdef reprints the view, so these read the expression that
    -- ends in the column being checked rather than hunting for source text.
    when position('GREATEST' in right(
           split_part(pg_get_viewdef(to_regclass('public.buy_plan_v')), 'AS open_to_buy', 1), 300)) = 0
      then 'BROKEN: buy_plan_v''s open_to_buy is no longer floored at zero; an over-bought category reads as a negative order'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.buy_plan_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname = 'order_by_date') = 0
      then 'BROKEN: buy_plan_v stopped reporting the date an order has to be placed by, which is the only thing that makes today different from tomorrow'
    when position('GREATEST' in right(
           split_part(pg_get_viewdef(to_regclass('public.buy_plan_v')), 'AS order_by_date', 1), 500)) = 0
      then 'BROKEN: buy_plan_v''s order_by_date is no longer clamped to today, so a category already past its date is handed a day in the past as an instruction'
    when not exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('public.buy_plan_mix_overrides')
         and t.tgname = 'buy_plan_mix_overrides_total'
         and not t.tgisinternal)
      then 'BROKEN: buy_plan_mix_overrides lost the trigger holding its shares to 100 percent; two categories can each be given the whole projection and the plan counts the same dollar twice'
    when position('pg_advisory_xact_lock' in (
           select pg_get_functiondef(p.oid) from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname = 'buy_plan_mix_overrides_total_ok')) = 0
      then 'BROKEN: the buy plan mix check no longer serialises writers per workspace; two concurrent writes can each pass it and leave the shares over 100 percent'
    when position('override_scale' in pg_get_viewdef(to_regclass('public.buy_plan_v'))) = 0
      then 'BROKEN: buy_plan_v no longer scales a stored set of hand-set shares back to 100 percent, so a bad row set makes the plan allocate the same projected dollar twice'
    when position('share_remainder_pct' in pg_get_viewdef(to_regclass('public.buy_plan_v'))) = 0
      then 'BROKEN: buy_plan_v no longer gives the categories without a hand-set share only what is left over, so a projected dollar is planned more than once'
    when exists (
      select 1 from pg_class c
       where c.oid in (to_regclass('public.buy_plan_settings'),
                       to_regclass('public.buy_plan_mix_overrides'))
         and not c.relrowsecurity)
      then 'CRITICAL: a buy plan table has row-level security off; its rows are every workspace''s'
    when has_table_privilege('anon', 'public.buy_plan_settings', 'select')
      or has_table_privilege('anon', 'public.buy_plan_mix_overrides', 'select')
      then 'CRITICAL: anon can read the buy plan tables'
    when (select count(*) from pg_policy p
           where p.polrelid = to_regclass('public.buy_plan_settings')) < 2
      or (select count(*) from pg_policy p
           where p.polrelid = to_regclass('public.buy_plan_mix_overrides')) < 2
      then 'BROKEN: a buy plan table lost a policy; either nobody can read it or anybody can write it'
    else 'ok buy plan: one row per category, every plan naming its source, open to buy floored at zero and an order-by date never in the past'
  end as buy_plan;
