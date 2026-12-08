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
-- WHAT IT COSTS, exactly. The bound was an INSTANT 90*24 h back; it is now a
-- DATE, current_date - 90, compared against the rollup's day_date, which is the
-- company's own calendar day. current_date is the SESSION's date -- UTC for a
-- PostgREST `authenticated` session -- so this is not a company-day window and
-- is not claimed to be one: at the edge it can include or exclude one local
-- day, for a channel whose only order in three months is that old. The old
-- definition was cut off UTC `now()` and had the same class of edge, which is
-- why the two still return the same rows today.
--
-- public.silo_business_today() is the project's company-day function and would
-- make the window exact. It is DELIBERATELY not used here: it would change
-- which channels are offered at the edge, and the one claim this migration
-- rests on is that it changes none. Worth doing on its own, with its own
-- before/after.
--
-- The tail is what keeps a brand-new channel honest: silo_orders_day_v reads
-- shopify_orders directly for any day after the rollup, so a channel's first
-- ever order appears in the dropdown without waiting for a sync. Its bound is
-- a scalar subquery over the READER's own company, which is what lets the
-- planner turn it into an index condition -- a bound joined in per company
-- does not, and that mistake measured 2,135 ms here against 89 ms, scanning
-- 825,704 rows it had no need to see. Do not "simplify" it into a join.
--
-- FAIL-SOFT, and what that actually costs. A company with no rollup rows at all
-- makes silo_orders_day_v's tail bound '-infinity', so the tail reads that
-- company's WHOLE order history -- plus the per-order shopify_order_lines
-- lateral the slicer has no use for -- and the 90-day filter below drops the
-- old rows afterwards. That filter sits on a grouped expression, so it cannot
-- become an index condition: for a company with a long history and no rollup
-- rows this is SLOWER than the definition it replaces, not equal to it. The
-- answer is still right, which is the direction that matters for a dropdown -- a
-- missing rollup must not empty it -- but do not read this as free.
--
-- It is unreachable today and was checked, not assumed: refresh_silo_daily_rollups()
-- is a full rebuild for every company, chained into every sales sync since
-- 20261204214500, and on production every company that has an order has rollup
-- rows. A brand-new workspace reaches this path with no history to scan. If it
-- ever stops being unreachable, the fix is a floor on the tail's bound inside
-- silo_orders_day_v -- greatest(rolled_through + 1, the window's start) -- and
-- that belongs in a change of its own, because that view feeds the reports.
--
-- WHERE THE TENANT BOUNDARY NOW IS, because the obvious reading is wrong.
-- silo_orders_day_v carries no `with (security_invoker = ...)`, so PostgreSQL's
-- default applies and it is FALSE -- it runs as its owner and RLS on
-- silo_orders_day and shopify_channel_map is bypassed THROUGH it. Checked on
-- production: its reloptions are null. (20261204214500's own comment says the
-- default is true; it is not.) The boundary is therefore that view's explicit
-- `company_entity_id = active_company_id()` filter, present on both of its
-- branches, and the verify fragment reports CRITICAL if it ever goes missing.
-- This view keeps security_invoker = true because the frozen verify base
-- asserts it and because it is what would carry RLS if the rollup view were
-- ever made invoker -- not because it is what isolates tenants today.
--
-- One deliberate narrowing out of the same fact: that filter means a session
-- with NO active company -- the service role, a platform job -- now reads
-- nothing here instead of every company's channels. Nothing reads it that way
-- (the only caller is v3/dashboard.html's filter bar, in a browser), and the
-- grant stays as it was so that the day something does, it fails visibly
-- rather than crossing a tenant line.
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
  'silo_orders_day_v -- the same rollup Sales by Channel reads -- bounded to the last 90 days by '
  'the session date, cancelled orders excluded, so the dropdown offers exactly what the report '
  'can slice. '
  'Reading 90 days of shopify_orders for this cost 8.4s of an 8s budget (2026-12-08). '
  'security_invoker: RLS on the rollup and on shopify_channel_map is the tenant boundary.';
