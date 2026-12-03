-- Importing reps a brand already runs, with the discount codes those reps are
-- already using (Blake 2026-12-02: "we should have easy migration to onboard
-- list of current reps (not yet in silo) with their codes that may already be
-- working").
--
-- The whole risk of this feature is a code that is EARNING MONEY in the
-- brand's store today. SILO must take it over for attribution, pausing,
-- scheduling and ending WITHOUT recreating, renaming, re-dating or re-rating
-- it. Two facts make that possible and are what this migration records:
--
--   1. `affiliate_codes.adopted_at` -- this code existed in Shopify before
--      SILO knew about it, and SILO did not create it. Every Shopify write
--      SILO performs on a code goes through `shopify_discount_id` (see
--      shopify-codes.mjs `discountId()`, which refuses anything else), so an
--      adopted code is driven by that stored id and never by its text or by
--      the "Affiliate: " title SILO puts on codes it makes itself. The title
--      prefix is only how SILO's own CREATE path recognises its own work; an
--      adopted code keeps whatever the brand called it.
--
--   2. `affiliates.imported_at` -- this rep came in on a list, not from an
--      application or a search. It is how "imported, invite not sent yet" is
--      told apart from a prospect who applied, and it is the provenance a
--      brand needs when a rep asks why they are in SILO at all.
--
-- Commission starts at the import day. That is not a default this migration
-- can enforce -- `starts_on` is given per code by the importer -- but it is
-- why `starts_on` was NOT NULL from the beginning (20261110084000): an
-- open-ended start would hand a rep every historical order that ever used a
-- code the brand had been running for years. Blake 2026-12-02: "all prior
-- commissions to be paid out prior to migration, then payments can calculate
-- going forward. past history or orders is fine to show."
--
-- Showing that history is the third piece: `affiliate_code_order_history()`
-- counts the orders a code has already taken, so a brand can see what a code
-- did before SILO and still not pay commission on any of it.
--
-- Additive: two nullable columns and one new read-only function. Nothing
-- changes behaviour until the import UI is used.

-- ── 1. A code SILO adopted rather than created ────────────────────────────
alter table public.affiliate_codes add column if not exists adopted_at timestamptz;

comment on column public.affiliate_codes.adopted_at is
  'When SILO took over a discount that ALREADY EXISTED in the brand''s Shopify store (rep import), rather than creating it. SILO never recreates, renames, re-dates or re-rates an adopted code: it drives it only by shopify_discount_id, so the brand''s own title and settings stand. Null = not adopted (SILO made it, or it is tracked by text alone). 20261203030000.';

-- ── 2. A rep who came in on a list ────────────────────────────────────────
alter table public.affiliates add column if not exists imported_at timestamptz;

comment on column public.affiliates.imported_at is
  'When this affiliate was created by a rep import (a pasted or uploaded list, or a match against the store''s existing discount codes), rather than by applying or being invited one at a time. Provenance only: it changes no gate. 20261203030000.';

-- ── 3. What a code did before SILO ────────────────────────────────────────
-- Read-only history for the import preview and the codes table: how many
-- orders have already used each code, over what period, and for how much.
--
-- SECURITY INVOKER: `shopify_orders` RLS is what scopes this to the caller's
-- active company, exactly as `shopify_order_discount_codes_v` relies on.
--
-- The `discount_codes @> ...` containment is what the partial GIN index
-- `shopify_orders_discount_codes_idx` serves (20261110083000), and the
-- predicate below repeats that index's `discount_codes is not null` so the
-- planner can use it -- the same trap that made the attribution resolver time
-- out before #1258. One statement for every code asked about, because 200
-- codes as 200 statements cannot finish inside the 8s `authenticated` allows.
--
-- The stored array is folded to upper case by the sync, which is the column's
-- documented invariant, and the all-lower-case form is matched as well
-- because that is what a person types and what an older or hand-written row
-- can hold. Both are containment tests, so both still use that index --
-- `upper(code.value)` through shopify_order_discount_codes_v would be correct
-- for any mixture and could not use it, which on a store with a hundred
-- thousand coded orders is the 8s timeout again.
--
-- NULL means not measured, as everywhere: an order synced before
-- 20261110083000 has NULL `discount_codes` and is not counted, which is
-- "unknown", not "no code". `net_subtotal_sum` ignores orders whose refunds
-- were never measured for the same reason, and `orders` counts them.
create or replace function public.affiliate_code_order_history(p_codes text[])
returns table (
  code text,
  orders bigint,
  first_order_at timestamptz,
  last_order_at timestamptz,
  net_subtotal_sum numeric,
  net_subtotal_measured bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with want as (
    select distinct upper(btrim(c)) as code
    from unnest(coalesce(p_codes, array[]::text[])) as c
    where btrim(coalesce(c, '')) <> ''
  )
  select
    w.code,
    count(o.order_id) as orders,
    min(coalesce(o.shopify_processed_at, o.shopify_created_at)) as first_order_at,
    max(coalesce(o.shopify_processed_at, o.shopify_created_at)) as last_order_at,
    sum(o.subtotal_price - o.refunded_subtotal) as net_subtotal_sum,
    count(o.subtotal_price - o.refunded_subtotal) as net_subtotal_measured
  from want w
  left join public.shopify_orders o
    on o.discount_codes is not null
   and (o.discount_codes @> jsonb_build_array(w.code)
        or o.discount_codes @> jsonb_build_array(lower(w.code)))
   and o.cancelled_at is null
  group by w.code;
$$;

comment on function public.affiliate_code_order_history(text[]) is
  'For each code given (folded to upper case, as Shopify matches), how many of the active company''s Shopify orders have already used it, when the first and last were, and their net subtotal. Read-only history for the rep import preview and the codes table: it says what a code did BEFORE SILO adopted it and never creates an entitlement -- commission is decided by affiliate_codes.starts_on. Orders whose refunds were never measured are counted in `orders` but left out of `net_subtotal_sum`; net_subtotal_measured says how many went in. Cancelled orders are excluded. Matches the stored code folded (the sync''s invariant) and all-lower-case, both by containment so the partial GIN index serves them. 20261203030000.';

revoke all on function public.affiliate_code_order_history(text[]) from public, anon;
grant execute on function public.affiliate_code_order_history(text[]) to authenticated, service_role;

-- ── 4. A rep who arrived on the brand's own list is a recognised source ───
-- Imported reps take the SAME path every other person takes: a prospect row,
-- an affiliate row pointing at it, then the existing invite, suppression,
-- status-line and resend behaviour, untouched. Nothing about the import has
-- its own pipeline -- that is the lesson of the customer source
-- (20261124030000), which made room the same way.
--
-- `imported` rather than `csv_import`: those are two different facts. A
-- `csv_import` row is a list of creators a brand WANTS to reach, and SILO
-- must never email one (INVITE_SOURCES in affiliate-invite). An `imported`
-- row is a rep the brand ALREADY works with, usually with a live code in the
-- store, and the onboarding invite is exactly what they are owed.
-- An imported rep is identified by their EMAIL. The constraint already
-- accepts that (20261124030000, for customers, who have no channel either),
-- and it is re-stated here verbatim because this is the migration that makes
-- email-only rows the normal case: applying this file alone must be enough
-- for an import to work, rather than depending on an earlier file having
-- landed. Identical to the live definition, so re-running it changes nothing.
alter table public.affiliate_prospects drop constraint if exists affiliate_prospects_identifiable;
alter table public.affiliate_prospects add constraint affiliate_prospects_identifiable
  check (btrim(coalesce(profile_url, '')) <> ''
      or btrim(coalesce(handle, '')) <> ''
      or btrim(coalesce(contact_email, '')) <> '');

alter table public.affiliate_prospects drop constraint if exists affiliate_prospects_source_check;
alter table public.affiliate_prospects add constraint affiliate_prospects_source_check
  check (source in ('serp', 'manual', 'csv_import', 'applied', 'ai_research', 'customer', 'imported'));

-- One imported rep per email per program, enforced by the DATABASE, for the
-- same reason the customer index exists: `affiliate_prospects_identity` keys
-- on the profile URL or handle, and an imported rep usually has neither, so
-- that expression is NULL and a unique index permits NULLs without limit.
-- Two imports of the same list would otherwise be two prospects, two
-- affiliates and two signup links to one person. The importer's own
-- duplicate check spares the round trip; this is the guard.
--
-- Partial on `source = 'imported'`, which no existing row can carry, so
-- nothing already stored can collide with it.
create unique index if not exists affiliate_prospects_imported_identity
  on public.affiliate_prospects (company_entity_id, program_id, lower(btrim(contact_email)))
  where source = 'imported' and btrim(coalesce(contact_email, '')) <> '';

comment on index public.affiliate_prospects_imported_identity is
  'One imported rep per email per program (20261203030000). An imported rep has no handle or profile URL, so affiliate_prospects_identity keys them all as NULL and cannot deduplicate them.';

do $$ begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
