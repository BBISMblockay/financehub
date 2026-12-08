-- The report channel slicer: stop reading 90 days of orders to list 12 names.
--
-- Found in the 2026-12-08 sweep of SILO's slowest browser-facing reads.
-- Measured on production as `authenticated` with a real JWT whose active
-- company is the biggest tenant -- which is how the browser runs it:
--
--     silo_report_channels_v   8,426 ms, and 16,102 ms under EXPLAIN
--                              ... to return TWELVE rows
--
-- `authenticated` has an 8s statement_timeout, so that is not slow, it is a
-- dropdown that fails. pg_stat_statements agrees: 230 calls, 2,032 ms mean,
-- 7,994 ms max -- the max IS the cap, so some of those calls were cancelled
-- and /v3/dashboard.html?tab=silo drew a channel slicer with no choices in it.
--
-- WHERE THE TIME GOES. The plan is already the right plan: an index scan on
-- (company_entity_id, shopify_processed_at) for the 90-day window. The cost is
-- what comes after it -- 121,324 order rows reached to collect one column,
-- source_name, at 111,736 buffer touches of which 32,278 were read from disk.
--
-- AND NO INDEX FIXES IT, which is worth writing down because it is the obvious
-- thing to try. shopify_orders_co_processed_idx already INCLUDEs cancelled_at,
-- so source_name is the only column forcing the heap; adding it would make the
-- scan index-only. Measured what that buys, with the count that IS already
-- index-only on that index: 121,324 rows, **Heap Fetches: 119,046**. The
-- visibility map is empty for this table -- the sync upserts constantly, so
-- almost no page is ever all-visible -- and an index-only scan that fetches
-- 98% of its rows from the heap is the scan we already have. The same reading
-- cost 212 ms with the pages in cache and 16 s without: it is disk, and the fix
-- has to read fewer rows, not reach them differently. 20261204214500 found the
-- same thing from the other end ("the visibility map always lags").
--
-- THE ROWS ARE ALREADY COUNTED. silo_orders_day (20261204214500) is Shopify
-- orders rolled to (company, store, source_name, day, cancelled) -- 20k rows
-- against 1.02M -- and silo_orders_day_v serves it with source_name resolved
-- through shopify_channel_map AT READ TIME, plus a live tail of any day newer
-- than the rollup. That is this view's whole question, already answered, and
-- it is what Sales by Channel itself reads since 20261204215000. So the
-- dropdown now offers exactly the channels the report it feeds can slice.
--
--     before   8,426 ms / 111,736 buffers
--     after       89 ms first run, 4 ms warm / 1,943 buffers      12 rows, same 12
--
-- PROVED ROW-IDENTICAL, not assumed: the old definition and the new one were
-- run side by side on production over every company that has orders, and
-- full-joined on (company, channel). Zero rows on either side only:
--     3bd934c9 12 | 6c31a540 7 | 998f69e6 1 | b95f2822 7 | cd1b9ba2 9
-- scripts/tests/silo-daily-rollups-database.test.mjs pins the same comparison
-- in a real PostgreSQL, over a remap, a cancelled-only channel, the 90-day
-- edge and the live tail.
--
-- WHAT IT COSTS. The window is now the company's own calendar day rather than
-- an instant 90*24 h back, because that is the grain the rollup is kept at.
-- At the boundary that can differ by one local day -- for a channel whose only
-- order in three months is that old. The report behind the slicer is cut the
-- same way, so the two now agree where before they could disagree.
--
-- The tail is what keeps a brand-new channel honest: silo_orders_day_v reads
-- shopify_orders directly for any day after the rollup, so a channel's first
-- ever order appears in the dropdown without waiting for a sync. Its bound is
-- a scalar subquery over the READER's own company, which is what lets the
-- planner turn it into an index condition -- a bound joined in per company
-- does not, and that mistake measured 2,135 ms here against 89 ms, scanning
-- 825,704 rows it had no need to see. Do not "simplify" it into a join.
--
-- FAIL-SOFT, not fail-fast: a company with no rollup rows at all -- a brand-new
-- workspace, or one whose rebuild has never run -- makes silo_orders_day_v's
-- tail bound '-infinity', so the tail reads that company's orders directly and
-- the 90-day filter below drops the old ones. The answer is still right; it
-- just costs what it used to. That is the correct direction for a dropdown: a
-- missing rollup must not empty it.
--
-- One deliberate narrowing: silo_orders_day_v filters to active_company_id()
-- on both branches, so a session with no active company -- the service role,
-- a platform job -- now reads nothing here instead of every company's
-- channels. Nothing reads it that way (the only caller is v3/dashboard.html's
-- filter bar, in a browser), and the grant stays as it was so that the day
-- something does, it fails visibly rather than crossing a tenant line.
--
-- Generic by construction: no company, entity_key or id appears anywhere here.

create or replace view public.silo_report_channels_v with (security_invoker = true) as
select d.company_entity_id,
       d.resolved_channel_name as channel,
       d.resolved_channel_name as label
  from public.silo_orders_day_v d
 -- The same 90-day bound, at the rollup's grain. The literal interval is also
 -- what verify_v2_schema.sql looks for to tell this view apart from the
 -- unbounded one it replaced in 20261021200000.
 where d.day_date >= (current_date - interval '90 days')::date
   -- Matching the report: a channel with nothing but cancelled orders in the
   -- window would offer a slice the report cannot show.
   and d.is_cancelled = false
   and d.resolved_channel_name is not null
 group by 1, 2;

-- Unchanged from 20261021200000, restated because `create or replace view`
-- keeps privileges and a future reader should not have to go and check.
revoke all on public.silo_report_channels_v from anon;
grant select on public.silo_report_channels_v to authenticated, service_role;

comment on view public.silo_report_channels_v is
  'Per-company channel choices for a report channel slicer. channel is the value a query filters on '
  '(it is matched against shopify_orders_v.resolved_channel_name) and label is for display; they are '
  'the same string, since a resolved channel name is already the display name. Served from '
  'silo_orders_day_v -- the same rollup Sales by Channel reads -- bounded to the last 90 company '
  'days, cancelled orders excluded, so the dropdown offers exactly what the report can slice. '
  'Reading 90 days of shopify_orders for this cost 8.4s of an 8s budget (2026-12-08). '
  'security_invoker: RLS on the rollup and on shopify_channel_map is the tenant boundary.';
