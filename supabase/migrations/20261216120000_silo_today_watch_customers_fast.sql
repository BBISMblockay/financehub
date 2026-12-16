-- Today: the new-customers watch reads its two windows through the index.
--
-- 20261216090000 bounded shopify_customers.shopify_created_at (timestamptz) by
-- DATE values from a CTE. A date-vs-timestamptz comparison against an InitPlan
-- param is not used as an index condition, so the planner scanned every row
-- of the company in shopify_customers_co_created_idx (about 2M, 850k heap
-- fetches): 12-25 s cold as a member, past the 8 s statement timeout. Casting
-- each bound to timestamptz (same session-zone meaning as the implicit cast)
-- makes both windows index ranges. Idempotent: the replaced text no longer
-- contains the pattern it looks for. A watch already started from this offer
-- is fixed the same way.

update public.silo_today_watch_offers
   set check_query = replace(replace(replace(replace(check_query,
         '(select last_wk - 77 from b)',  '(select (last_wk - 77)::timestamptz from b)'),
         '(select last_wk + 7 from b)',   '(select (last_wk + 7)::timestamptz from b)'),
         '(select last_wk - 441 from b)', '(select (last_wk - 441)::timestamptz from b)'),
         '(select last_wk - 357 from b)', '(select (last_wk - 357)::timestamptz from b)'),
       backtest_query = replace(replace(replace(replace(backtest_query,
         '(select last_wk - 77 from b)',  '(select (last_wk - 77)::timestamptz from b)'),
         '(select last_wk + 7 from b)',   '(select (last_wk + 7)::timestamptz from b)'),
         '(select last_wk - 441 from b)', '(select (last_wk - 441)::timestamptz from b)'),
         '(select last_wk - 357 from b)', '(select (last_wk - 357)::timestamptz from b)')
 where offer_key = 'customers.new_vs_ly';

update public.silo_today_checks
   set query = replace(replace(replace(replace(query,
         '(select last_wk - 77 from b)',  '(select (last_wk - 77)::timestamptz from b)'),
         '(select last_wk + 7 from b)',   '(select (last_wk + 7)::timestamptz from b)'),
         '(select last_wk - 441 from b)', '(select (last_wk - 441)::timestamptz from b)'),
         '(select last_wk - 357 from b)', '(select (last_wk - 357)::timestamptz from b)')
 where check_key like 'customers.new\_vs\_ly.w%' and origin = 'person';
