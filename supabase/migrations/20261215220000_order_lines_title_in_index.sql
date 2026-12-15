-- ── Attribution product filter: carry `title` in the index (20261215220000) ──
--
-- Blake, 2026-12-15, on the live page: "cat and product filtering still tough but
-- working somewhat", then "timeouts, if you do product title plus category combo,
-- cancels etc just not the greatest loading".
--
-- Measured on production as `authenticated` with his own JWT, 30 days, Baseballism
-- Online (the largest store: 3,174,901 lines / 2,833 MB), Category = T-Shirts with
-- the title "vintage": 8,704 ms for 323 matching orders.
--
-- Where it went. Narrowing to the category is already cheap -- an index-only scan of
-- 344,298 entries on shopify_order_lines_co_conn_type_order_idx, ~10,500 buffers.
-- The cost was the step after it: because `title` is not in that index, the title
-- had to be checked by going back to the TABLE once per order the category left --
--
--     ->  Nested Loop Semi Join (actual rows=323 loops=1)
--           ->  Merge Join (actual rows=16272 loops=1)
--           ->  Index Scan ... (actual rows=0 loops=16272)
--                 Filter: (title ~~* '%vintage%')
--                 Buffers: shared hit=74383 read=8862
--
-- 16,272 probes, ~83,000 buffers, which is nearly all of the 8.7 seconds.
--
-- With `title` carried in the index the whole filter is ONE index-only scan with the
-- title as a filter on the index tuple, so the per-order probe disappears and the
-- query can ask for the category and the title together. "Index only" holds while the
-- pages are all-visible: this table is delete-then-reinsert churned for every touched
-- order on every sync, so straight after one the scan does take heap fetches for the
-- lines just written, and settles back to zero once autovacuum has been round.
-- Verified before building, with hypopg, under RLS as `authenticated`:
--
--     Index Only Scan using <hypothetical> on shopify_order_lines l
--       Index Cond: (company_entity_id = ... AND connection_id = ... AND product_type = 'T-Shirts')
--       Filter: (title ~~* '%vintage%')
--
-- `title` is an INCLUDE column, not a key: nothing searches it by range, it only has
-- to be readable from the index tuple. The key columns and their ORDER are unchanged,
-- so every read the old index served -- the category list's loose index scan, the
-- category-only match -- gets the same plan from this one. It replaces the old index
-- rather than joining it; keeping both would cost 179 MB and a second write on every
-- synced line for nothing.
--
-- `title` is plain `text`. An INCLUDE column still has to fit a btree item, which is
-- BTMaxItemSize -- about 2,704 bytes, a third of a page, NOT the 8 kB page -- and a row
-- that does not fit fails the INSERT inside the sync, not a read. So this was checked
-- first: the longest title on production is 176 bytes, nothing is over 1 kB, and
-- Shopify caps a product title at 255 characters (1,020 bytes at worst).
--
-- Idempotent, and no data is touched: an index is built, an index is dropped. Both run
-- in the applier's single transaction, so a failure rolls the whole thing back and
-- leaves the old index in place. `statement_timeout = 0` because the build reads 2,833
-- MB; the ShareLock it holds blocks WRITES to shopify_order_lines until it commits, so
-- apply this outside the Shopify sync window (it runs from 08:00 UTC). `lock_timeout`
-- is the bound the warning itself cannot enforce, since the apply fires on merge: if the
-- build cannot TAKE that lock within 30s -- a sync upsert in flight, a long reader -- the
-- apply fails loudly and rolls back rather than queueing, with every later statement
-- stuck behind the lock it is waiting for. Re-run it; it is idempotent.
--
-- 20261215190000 must not be re-applied on its own after this: it would recreate the
-- superseded index, which verify_v2_schema.d/order_lines_product_type_index.sql then
-- reports as BROKEN. Re-apply this file instead; it is idempotent.
set statement_timeout = 0;
set lock_timeout = '30s';

create index if not exists shopify_order_lines_co_conn_type_order_title_idx
  on public.shopify_order_lines (company_entity_id, connection_id, product_type, order_id)
  include (title);

drop index if exists public.shopify_order_lines_co_conn_type_order_idx;
