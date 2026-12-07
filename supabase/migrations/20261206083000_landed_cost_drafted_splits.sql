-- =============================================================================
-- Drafted freight splits: SILO finds the POs a bill belongs to, a person confirms
-- =============================================================================
--
-- 20261128040000 made freight a bank of bills spent across POs and containers.
-- It left the spending to a person, and on 2026-12-06 the bank held 31 bills
-- worth $198,973.46 with only $40,958.23 allocated: 22 bills, $158,015.23, had
-- never been placed at all. Paid, visible in SILO, and absent from every landed
-- cost.
--
-- Most of that does not need guessing. The payment request a bill was mirrored
-- from usually SAYS where it belongs -- "MasterCap-90, MasterCap-95,
-- MasterCap-96, MasterCap-97, MasterCap-98" -- and on the day this was written
-- 11 unallocated bills worth $90,952.33 named a purchase order that way, with
-- every one of the 25 names found resolving to a real po_headers.po_name.
--
-- So SILO drafts the split and a person confirms it. The rules here:
--
--   * A draft WRITES NOTHING. This migration adds one read-only function. The
--     write is still silo_allocate_landed_cost_bill(), called by the person,
--     under the same guard and the same po_costing_can_write() gate. Blake's
--     rule from 1424 was auto-correct rather than a new queue of work; a draft
--     that allocated itself would be neither.
--   * Every row says WHICH RUNG it stands on and why, and a stronger rung never
--     silently falls through to a weaker one. A bill whose text names a PO is
--     answered from that text alone.
--   * A bill with any allocation is never drafted. Re-stating a split somebody
--     already made is not SILO's to suggest.
--   * Nothing company-specific. The rungs read text, PO names, shipment
--     references and product titles. No vendor, factory, forwarder or company
--     is named anywhere in this file.
--
-- The three rungs, strongest first:
--
--   1. po_name   -- the bill's own text names a purchase order. Exact.
--   2. ship_ref  -- the bill's text carries a carrier reference that a shipment
--                   of this company holds. Exact when it hits, and it hands over
--                   the container as well as the PO. Thin today (8 of 74
--                   shipments carry a tracking number, shipment_bookings is
--                   empty) and it improves by itself as people fill those in.
--   3. product   -- the bill's text lists product names that appear on PO lines.
--                   Loose: a bill's "Duck Camo Youth Mesh Shorts" is a line's
--                   "Duck Camo Diamond Pro Mesh Shorts - Youth", on several POs
--                   months apart. CANDIDATES, never a conclusion -- which is the
--                   whole reason a person confirms.
--
-- =============================================================================

-- ---------------------------------------------------------------------------
-- The text a bill can be matched on
-- ---------------------------------------------------------------------------

-- landed_cost_bills.notes holds a TRUNCATED copy of what the payment request
-- said, so the request itself is read first and the bill's copy added to it.
-- Read as the caller: a bill the caller cannot see yields no text and therefore
-- no draft.
create or replace function public.landed_cost_bill_text(p_bill_id uuid)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select concat_ws(' ',
           pr.notes_comments, pr.internal_notes, pr.payment_detail,
           pr.file_name, pr.invoice_number, pr.internal_po_number,
           b.notes, b.bill_ref)
  from public.landed_cost_bills b
  left join public.payment_requests pr on pr.id = b.payment_request_id
  where b.id = p_bill_id;
$$;

comment on function public.landed_cost_bill_text(uuid) is
  'Everything written about a freight bill, for matching it to purchase orders. '
  'The payment request first: landed_cost_bills.notes is a truncated copy of it.';

-- A purchase order name goes into a regular expression, and a name is free text
-- somebody typed. Without this a PO called "A+B (2)" is a syntax error that
-- takes the whole draft down, and a name of "." would match every bill.
create or replace function public.landed_cost_regex_literal(p_text text)
returns text
language sql
immutable
as $$
  select regexp_replace(coalesce(p_text, ''), '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g');
$$;

comment on function public.landed_cost_regex_literal(text) is
  'Escapes a string so it matches itself inside a regular expression.';

-- ---------------------------------------------------------------------------
-- The draft
-- ---------------------------------------------------------------------------

-- One function for one bill and for every bill, because a summary that can
-- disagree with the detail it summarises is worse than no summary. The bank
-- list calls it with null and groups; the dialog calls it with a bill id.
--
-- SECURITY INVOKER: it reads bills, purchase orders, shipments and line costs,
-- and the caller's own RLS is what decides which of those exist for them. An
-- unreadable bill produces no rows, which reads as "nothing to go on" -- the
-- honest answer, and never someone else's data.
create or replace function public.landed_cost_draft_targets(p_bill_id uuid default null)
returns table (
  bill_id          uuid,
  rung             text,
  po_header_id     uuid,
  po_name          text,
  shipment_id      uuid,
  shipment_label   text,
  reason           text,
  units            numeric,
  line_value       numeric,
  uncosted_lines   integer,
  match_strength   integer
)
language sql
stable
security invoker
set search_path = public
as $$
with bills as (
  -- Only bills with money still on them, and only ones nobody has placed.
  -- A bill that is partly allocated is a decision already taken.
  select b.id, b.company_entity_id, b.bill_date, b.amount,
         public.landed_cost_bill_text(b.id) as txt
  from public.landed_cost_bills b
  where (p_bill_id is null or b.id = p_bill_id)
    and not exists (select 1 from public.landed_cost_allocations a where a.bill_id = b.id)
    and b.amount > 0
),
-- ── rung 1: the text names a purchase order ──────────────────────────────
by_name as (
  select bl.id as bill_id, ph.id as po_header_id, ph.po_name,
         'named on the bill'::text as reason, 3 as match_strength
  from bills bl
  join public.po_headers ph
    on ph.company_entity_id = bl.company_entity_id
   and bl.txt ~* ('(^|[^A-Za-z0-9])' || public.landed_cost_regex_literal(ph.po_name) || '([^0-9A-Za-z]|$)')
  where coalesce(btrim(ph.po_name), '') <> ''
    -- A one or two character name would match half the alphabet soup in an
    -- invoice reference. Those exist; they are not evidence.
    and length(btrim(ph.po_name)) >= 4
),
-- ── rung 2: the text carries a reference a shipment holds ────────────────
-- Only for bills rung 1 did not answer. Compared with the punctuation stripped,
-- because a bill writes "DHL- 9319093700" for a shipment's "9319093700".
refs as (
  -- Split on WHITESPACE, then strip the punctuation inside each word, because
  -- a bill writes a container as "FCVX-577" and a waybill as "DHL- 9319093700"
  -- for records that hold "FCVX577" and "9319093700". Splitting on punctuation
  -- instead would break the first of those into two halves that match nothing.
  select bl.id as bill_id, bl.company_entity_id,
         regexp_replace(upper(t), '[^A-Z0-9]', '', 'g') as ref
  from bills bl,
       lateral regexp_split_to_table(bl.txt, '\s+') as t
  where not exists (select 1 from by_name n where n.bill_id = bl.id)
    and length(regexp_replace(upper(t), '[^A-Z0-9]', '', 'g')) >= 6
),
by_ref as (
  -- One row per container, however many ways the bill names it.
  select distinct on (r.bill_id, s.id)
         r.bill_id, s.po_header_id, ph.po_name, s.id as shipment_id,
         coalesce(nullif(btrim(s.container_ref), ''), nullif(btrim(s.tracking_number), ''), 'Container') as shipment_label,
         ('the bill names ' || coalesce(nullif(btrim(s.tracking_number), ''), btrim(s.container_ref)))::text as reason,
         2 as match_strength
  from refs r
  join public.incoming_shipments s
    on s.company_entity_id = r.company_entity_id
   and (regexp_replace(upper(coalesce(s.tracking_number, '')), '[^A-Z0-9]', '', 'g') = r.ref
     or regexp_replace(upper(coalesce(s.container_ref, '')), '[^A-Z0-9]', '', 'g') = r.ref)
  join public.po_headers ph on ph.id = s.po_header_id
  order by r.bill_id, s.id, r.ref
),
-- ── rung 3: the text lists products that are on PO lines ─────────────────
-- Only for bills neither rung above answered. The probe is the first three
-- words of each phrase the bill lists, because the bill's wording and the PO
-- line's wording are never the same sentence.
probes as (
  -- The probe is the first two words of each phrase the bill lists, because the
  -- bill's wording and the PO line's wording are never the same sentence: a
  -- bill's "Duck Camo Youth Mesh Shorts" is a line's "Duck Camo Diamond Pro
  -- Mesh Shorts - Youth". Two words is what survives that rewording.
  --
  -- Two things are stripped off the front first, and both are real: what comes
  -- before a colon ("Air Freight: Duck Camo ..."), and any leading word holding
  -- a digit, which is how a waybill number is written in front of the first
  -- product it paid for ("SMDE00381712- Duck Camo ...").
  select distinct bl.id as bill_id, bl.company_entity_id, bl.bill_date,
         btrim(array_to_string(
           (string_to_array(
              btrim(regexp_replace(
                regexp_replace(btrim(phrase), '^.*:', ''),
                '^(\s*\S*[0-9]\S*)+\s+', '')),
              ' ')
           )[1:2], ' ')) as probe
  from bills bl,
       lateral regexp_split_to_table(bl.txt, '[,()\n;]+') as phrase
  where not exists (select 1 from by_name n where n.bill_id = bl.id)
    and not exists (select 1 from by_ref f where f.bill_id = bl.id)
),
by_product_all as (
  select p.bill_id, ph.id as po_header_id, ph.po_name,
         ('products on this PO are listed on the bill')::text as reason,
         1 as match_strength,
         count(distinct p.probe) as probes_hit
  from probes p
  join public.po_lines pl
    on pl.company_entity_id = p.company_entity_id
   and pl.title_snapshot ilike '%' || p.probe || '%'
  join public.po_headers ph on ph.id = pl.po_header_id
  where length(p.probe) >= 8
    and array_length(string_to_array(p.probe, ' '), 1) = 2
    -- A bill pays for something bought near it in time, and a purchase order
    -- that already carries freight is not what this bill is missing from.
    and (p.bill_date is null or ph.created_at between p.bill_date::timestamptz - interval '400 days'
                                                  and p.bill_date::timestamptz + interval '120 days')
    and not exists (select 1 from public.landed_cost_allocations a where a.po_header_id = ph.id)
  group by p.bill_id, ph.id, ph.po_name
),
by_product as (
  -- Likeliest first, and a ceiling on how many are offered: an unbounded
  -- candidate list is a guess wearing a draft's clothes.
  select bill_id, po_header_id, po_name, reason, match_strength, probes_hit
  from (
    select *, row_number() over (partition by bill_id order by probes_hit desc, po_name) as rn
    from by_product_all
  ) ranked
  where rn <= 8
),
-- Weights, read once for every purchase order any rung reached.
reached as (
  select bill_id, po_header_id from by_name
  union select bill_id, po_header_id from by_ref
  union select bill_id, po_header_id from by_product
),
weights as (
  select pl.po_header_id,
         sum(coalesce(pl.qty, 0))::numeric as units,
         sum(coalesce(pl.qty, 0) * coalesce(pl.unit_cost, 0))::numeric as line_value,
         count(*) filter (where pl.unit_cost is null)::int as uncosted_lines
  from public.po_lines pl
  where pl.po_header_id in (select po_header_id from reached)
  group by pl.po_header_id
),
-- A target that names a CONTAINER is weighed on what travelled in that
-- container, never on the whole purchase order. A PO with 100 units of which
-- 10 shipped would otherwise be weighed at 100 against another PO's 20, and
-- the dialog -- which reads the container's own lines -- would then pre-fill a
-- different number from the one the card promised. `qty` null on a shipment
-- line means the whole PO line, the same reading the page uses.
ship_weights as (
  select isl.shipment_id,
         sum(coalesce(isl.qty, pl.qty, 0))::numeric as units,
         sum(coalesce(isl.qty, pl.qty, 0) * coalesce(pl.unit_cost, 0))::numeric as line_value,
         count(*) filter (where pl.unit_cost is null)::int as uncosted_lines
  from public.incoming_shipment_lines isl
  join public.po_lines pl on pl.id = isl.po_line_id
  where isl.shipment_id in (select shipment_id from by_ref)
  group by isl.shipment_id
)
select t.bill_id, t.rung, t.po_header_id, t.po_name, t.shipment_id, t.shipment_label,
       t.reason,
       coalesce(case when t.shipment_id is null then w.units else sw.units end, 0)::numeric,
       coalesce(case when t.shipment_id is null then w.line_value else sw.line_value end, 0)::numeric,
       coalesce(case when t.shipment_id is null then w.uncosted_lines else sw.uncosted_lines end, 0),
       t.match_strength
from (
  select bill_id, 'po_name'::text as rung, po_header_id, po_name,
         null::uuid as shipment_id, null::text as shipment_label, reason, match_strength
  from by_name
  union all
  select bill_id, 'ship_ref', po_header_id, po_name, shipment_id, shipment_label, reason, match_strength
  from by_ref
  union all
  select bill_id, 'product', po_header_id, po_name, null::uuid, null::text, reason, match_strength
  from by_product
) t
left join weights w on w.po_header_id = t.po_header_id
left join ship_weights sw on sw.shipment_id = t.shipment_id
order by t.bill_id, t.match_strength desc, t.po_name;
$$;

comment on function public.landed_cost_draft_targets(uuid) is
  'Where a freight bill belongs, drafted: one row per purchase order (and container) '
  'a rung reached, with the rung, the reason, and the units and factory value to split on. '
  'Reads only. The write is still silo_allocate_landed_cost_bill(), called by a person.';

-- One row per unallocated bill, for the bank list: which rung answered it, how
-- many targets, and whether a value split would be safe. Built on the same
-- function, so the list and the dialog cannot disagree.
create or replace function public.landed_cost_draft_summary()
returns table (
  bill_id        uuid,
  rung           text,
  target_count   integer,
  po_count       integer,
  basis          text,
  state          text
)
language sql
stable
security invoker
set search_path = public
as $$
  -- Only the strongest rung that answered a bill is reported, and the targets
  -- counted are that rung's alone: a bill whose text names a purchase order is
  -- never also offered the products it happens to mention.
  with d as (
    select t.*, max(t.match_strength) over (partition by t.bill_id) as best
    from public.landed_cost_draft_targets(null) t
  ), top as (
    select * from d where match_strength = best
  )
  select
    top.bill_id,
    min(top.rung) as rung,
    count(*)::int as target_count,
    count(distinct top.po_header_id)::int as po_count,
    -- Factory value by default. Units when any purchase order in the set has a
    -- line with no unit cost, because a value split would then weigh that whole
    -- purchase order at nothing and quietly give its freight to the others.
    case when sum(top.uncosted_lines) > 0 or sum(top.line_value) <= 0
         then 'units' else 'value' end as basis,
    case when min(top.match_strength) >= 2 then 'drafted' else 'needs_choice' end as state
  from top
  group by top.bill_id;
$$;

comment on function public.landed_cost_draft_summary() is
  'One row per unallocated freight bill SILO can place: the rung, how many targets, '
  'and whether the split should go by factory value or by units.';

-- Postgres grants EXECUTE on a new function to PUBLIC, which includes anon.
revoke execute on function public.landed_cost_bill_text(uuid) from public, anon;
revoke execute on function public.landed_cost_regex_literal(text) from public, anon;
revoke execute on function public.landed_cost_draft_targets(uuid) from public, anon;
revoke execute on function public.landed_cost_draft_summary() from public, anon;
grant execute on function public.landed_cost_bill_text(uuid) to authenticated;
grant execute on function public.landed_cost_regex_literal(text) to authenticated;
grant execute on function public.landed_cost_draft_targets(uuid) to authenticated;
grant execute on function public.landed_cost_draft_summary() to authenticated;

select public.refresh_chat_schema_catalog();
