-- ── The report channel slicer is served from the rollup (20261208060000) ──
-- Every object is reached through to_regclass(), never a '...'::regclass cast:
-- a literal cast is resolved when the STATEMENT IS PARSED, so a CASE branch
-- that exists to say "this is missing" never runs -- the whole fragment raises
-- instead, and the drift check prints a relation-does-not-exist where it should
-- have printed the name of the migration to run. The base file documents the
-- same rule; a test below drops the view and asserts the message.
--
-- THE TENANT BOUNDARY IS NOT THIS VIEW'S security_invoker, which is worth
-- stating because the obvious reading is wrong. silo_orders_day_v carries NO
-- `with (security_invoker = ...)`, so PostgreSQL's default applies and it is
-- FALSE: it runs as its owner, RLS on silo_orders_day and shopify_channel_map
-- is bypassed through it, and the boundary is that view's own explicit
-- `company_entity_id = active_company_id()` filter. (20261204214500's comment
-- says the default is true. It is not; checked on production -- reloptions is
-- null.) So the check that actually guards a cross-tenant leak here is the
-- filter one, and what it can and cannot promise is worth being exact about,
-- because the first two attempts at it both failed OPEN.
--
--   * A presence test ('%active_company_id%') fires only if EVERY filter goes.
--   * A count of that string is no better: pg_get_viewdef writes each scalar
--     subquery with an `AS active_company_id` alias, so the real count is 6,
--     not 3, and a threshold of 3 passes with one branch's filter pulled.
--
-- So this counts the COMPARISON, `company_entity_id = ( SELECT
-- active_company_id`, which is exactly 3 -- the rolled-through CTE, the rolled
-- branch and the live tail -- and it checks WHERE they sit as well as how many
-- there are. Three arms, and which one catches what is worth being precise
-- about, because it is easy to get backwards:
--
-- The split is on UNION, EXCEPT and INTERSECT, with or without ALL, not on
-- `UNION ALL` alone. A new leg attached with a BARE `UNION` is deparsed as
-- `) UNION SELECT ...`, so splitting on `UNION ALL` leaves it inside the last
-- segment: the per-side arm sees a segment that does carry a filter, the sides
-- still count 2, and an unfiltered leg reads as OK. Measured, not assumed.
--
--   * EACH side must carry at least one. This is the arm that
--     catches an UNGUARDED new branch -- such a branch adds no comparison at
--     all, so no count can see it -- and the arm that stops the live tail
--     losing its filter while the rolled side carries two.
--   * The sides are EXACTLY 2. A third side is a shape this check has never
--     been read against, so it says so rather than guessing.
--   * The total going DOWN (< 3) is CRITICAL, with the per-side arm, because
--     the commonest cause by far is a filter removed from a branch that shares
--     a side with another -- the leak the per-side arm cannot see (see the
--     ONE-filter test). A genuine rewrite to FEWER branches is reported as a
--     leak too; that is a false alarm, and the safe direction.
--   * The total going UP (> 3) is only a shape change: a branch added WITH a
--     filter is safe, so it is a separate BROKEN message asking whoever
--     rewrote the view to come and re-read this check.
--
-- WHAT IT STILL CANNOT SEE, measured rather than assumed: the CTE and the
-- rolled branch sit on the same side of the UNION ALL, so pulling the ROLLED
-- BRANCH's filter while adding a redundant one in the CTE keeps the total at 3
-- and keeps both sides non-empty, and this check says OK while company A sees
-- company B's channels. Isolating those two would mean splitting deparsed text
-- on its indentation, which is not a contract. A text guard is not a substitute
-- for reading the view: if you are editing silo_orders_day_v, the rule is that
-- EVERY branch filters on active_company_id(), and
-- scripts/tests/silo-daily-rollups-database.test.mjs proves what the leak looks
-- like when one does not.
--
-- The next one is the speed itself: back on shopify_orders the view returns the
-- RIGHT answer, so nothing visibly breaks except that the dropdown starts
-- timing out again for the biggest tenant, which is the whole reason this
-- exists. It asks for silo_orders_day_v by its full name on purpose: reading
-- the rollup TABLE instead would also be fast and would also look right, and
-- would quietly drop the live tail, so a channel's first ever order would
-- appear in Sales by Channel and never in the dropdown that filters it.
select
  case
    when to_regclass('public.silo_report_channels_v') is null
      then 'MISSING: silo_report_channels_v is gone; a channel slicer has no choices to offer'
    when to_regclass('public.silo_orders_day_v') is null
      then 'MISSING: silo_orders_day_v, which the channel slicer now reads (20261204214500 not applied)'
    -- A FILTER LOST. This is the leak, and it is the per-side arm that sees
    -- the unguarded-branch form of it, not the count.
    when exists (
           select 1
             from regexp_split_to_table(
                    pg_get_viewdef(to_regclass('public.silo_orders_day_v')),
                    '\m(UNION|EXCEPT|INTERSECT)( ALL)?\M') seg
            where seg !~* 'company_entity_id = \(+\s*SELECT active_company_id')
      or (select count(*) from regexp_matches(
            pg_get_viewdef(to_regclass('public.silo_orders_day_v')),
            'company_entity_id = \(+\s*SELECT active_company_id', 'gi')) < 3
      then 'CRITICAL — silo_orders_day_v has lost a company filter. It is not security_invoker, so those filters ARE the tenant boundary, and silo_report_channels_v would hand every workspace every other workspace''s channel names'
    -- THE SHAPE CHANGED, every branch still filtered. Not a leak, and said as
    -- a separate sentence on purpose: whoever reads this at 12:00 UTC should
    -- not be told there is a live cross-tenant leak when there is not.
    when (select count(*) from regexp_split_to_table(
            pg_get_viewdef(to_regclass('public.silo_orders_day_v')),
            '\m(UNION|EXCEPT|INTERSECT)( ALL)?\M')) <> 2
      or (select count(*) from regexp_matches(
            pg_get_viewdef(to_regclass('public.silo_orders_day_v')),
            'company_entity_id = \(+\s*SELECT active_company_id', 'gi')) > 3
      then 'BROKEN: silo_orders_day_v has a new shape -- a different number of set-operation legs, or more company filters than this check was written against. Every branch it can see is still filtered, so this is not a leak; re-read verify_v2_schema.d/report_channels_from_orders_day.sql against the new definition and update the two counts'
    when pg_get_viewdef(to_regclass('public.silo_report_channels_v')) not ilike '%silo_orders_day_v%'
      then 'BROKEN: silo_report_channels_v is not reading silo_orders_day_v. On raw orders it was 8.4s of an 8s budget; on the rollup TABLE it silently loses the live tail. Run 20261208060000_report_channels_from_orders_day.sql'
    when pg_get_viewdef(to_regclass('public.silo_report_channels_v')) not ilike '%interval%'
      then 'BROKEN: silo_report_channels_v has lost its 90-day bound'
    when not exists (select 1 from pg_class c
                      where c.oid = to_regclass('public.silo_report_channels_v')
                        and 'security_invoker=true' = any (c.reloptions))
      then 'BROKEN: silo_report_channels_v is not security_invoker. Today the boundary is silo_orders_day_v''s own filters, so this leaks nothing by itself -- but the frozen verify base asserts it too, and it is what would carry RLS if that view were ever made invoker'
    when has_table_privilege('anon', 'public.silo_report_channels_v', 'select')
      then 'CRITICAL — anon can read silo_report_channels_v. Run: revoke all on public.silo_report_channels_v from anon;'
    when not has_table_privilege('authenticated', 'public.silo_report_channels_v', 'select')
      then 'BROKEN: authenticated cannot read silo_report_channels_v; the slicer would be empty'
    else 'OK: report channel slicer on the daily rollup (20261208060000)'
  end as report_channels_rollup_check;
