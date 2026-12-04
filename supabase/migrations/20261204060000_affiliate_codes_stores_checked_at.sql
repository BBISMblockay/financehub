-- 20261204060000 -- the per-store sweep gets a cursor, so EVERY live code is
-- eventually looked at.
--
-- `fillCodeStores` read the 300 NEWEST live codes each run (COVERAGE_CODES).
-- A company with more live codes than that never had its older ones looked
-- at: a store they are missing from was never made, and -- since the review
-- of #1504 -- a store the brand UNTICKED was never switched off either. The
-- newest-first order made that permanent rather than slow, because the same
-- 300 come back every night.
--
-- `stores_checked_at` is when the sweep last finished looking at a code. The
-- sweep now takes the codes never looked at first, then the ones looked at
-- longest ago, so the window walks the whole list and every code's dropped
-- store is eventually attempted. A code left with work still to do (the
-- run's per-run Shopify budget is spent) is NOT stamped, so it is first in
-- line next run.
--
-- Additive and fail-soft: the column is nullable, nothing reads it but the
-- sweep's ordering, and a NULL simply means "not looked at yet", which is
-- what every existing row is.

alter table public.affiliate_codes
  add column if not exists stores_checked_at timestamptz;

comment on column public.affiliate_codes.stores_checked_at is
  'When the per-store coverage sweep (affiliate-invite fillCodeStores) last finished looking at this code. NULL = never. Ordering only.';

-- The sweep's own order: never-looked-at first, then longest ago. Not
-- partial on purpose, so this applies to any schema shape the column exists
-- in and nothing has to be re-stated when the sweep's filters change.
create index if not exists affiliate_codes_stores_checked_idx
  on public.affiliate_codes (company_entity_id, stores_checked_at nulls first);

select public.attach_affiliate_same_company_twins();
