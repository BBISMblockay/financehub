-- v4: prove the gap, then close it -- a launch product that sells under
-- another name is a LINK gap, not a stock problem.
--
-- Blake, 2026-12-12, on the live board: "This tech travel one is tough cause
-- shopify has different names so this reads as false claims cause is ready
-- technically." He was right. Every product on that launch is in the stock
-- snapshot under the name it SELLS under, with units, and the board matched
-- on the name the LAUNCH gives it -- so a naming gap was headlined as
-- "nothing can sell". The rule this migration makes structural: a launch
-- product the snapshot does not know by name is UNLINKED until a likely
-- listing has been looked for and ruled out, and the board says so.
--
-- FOUR THINGS SHIP.
--
--   1. launch_product_readiness.listing_title (+ who confirmed it, when): the
--      name the product sells under, confirmed once by a person. Stock is
--      then read under that name. Nullable: unset means "the launch's own
--      name is the listing name", which is every row today.
--   2. launch_stock_readiness_v reads stock under coalesce(listing_title,
--      product_title) and says which one it used. CREATE OR REPLACE with the
--      new columns LAST, so silo_next_launch_v (which is built on this view)
--      is untouched and nothing needs dropping.
--   3. silo_launch_listing_candidates(launch): for each unlinked product, the listings
--      in the snapshot that are the same garment, the same age group, and
--      carry the same colourway in their SKU or their title -- scored, with
--      the reason in words. Measured on production against the launch that
--      started this: one candidate per product, all eight right, ~0.6 s.
--      A product whose name carries no "- Colourway" suffix gets NO
--      candidate rather than a guess.
--   4. silo_confirm_launch_listings(jsonb): a person confirms one or many.
--      SECURITY INVOKER, so the readiness table's own RLS is the boundary;
--      every listing named must exist in the reader's own snapshot; the
--      whole batch is one transaction and fails whole if ANY row did not
--      change (an RLS-refused UPDATE changes zero rows and raises nothing,
--      so the count is the only honest outcome). A null listing unlinks.
--
-- And the board stops calling a naming gap "cannot sell": the decision, the
-- stock evidence and the stock hand-off now separate a product with NO UNITS
-- (break) from one that is NOT LINKED (weak, with likely listings shown under
-- the decision as the next move -- a new block kind, `match`).

-- ------------------------------------------------------------------ 1. columns
alter table public.launch_product_readiness
  add column if not exists listing_title text,
  add column if not exists listing_confirmed_by uuid references auth.users(id) on delete set null,
  add column if not exists listing_confirmed_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'launch_product_readiness_listing_len') then
    alter table public.launch_product_readiness
      add constraint launch_product_readiness_listing_len
      check (listing_title is null or char_length(btrim(listing_title)) between 1 and 300);
  end if;
end $$;

comment on column public.launch_product_readiness.listing_title is
  'The product title this launch product SELLS under in the stock snapshot, when that differs from product_title. Confirmed by a person through silo_confirm_launch_listings(); null means product_title is the listing name. Stock for the launch is read under coalesce(listing_title, product_title). 20261212100000.';

-- ------------------------------------------------- 2. stock under the real name
create or replace view public.launch_stock_readiness_v as
select
  l.id                                        as launch_id,
  l.company_entity_id,
  l.title                                     as launch_title,
  l.launch_date,
  l.status                                    as launch_status,
  (l.launch_date - (select public.silo_business_today()))
                                              as days_to_launch,
  r.id                                        as readiness_id,
  r.product_title,
  r.po_number,
  r.vendor_name,
  r.expected_units,
  r.readiness_status,
  r.website_status,
  r.product_shot_status,
  r.copy_status,
  p.status                                    as po_status,
  p.expected_arrival_date                     as po_expected_arrival,
  coalesce(s.on_hand_units, 0)                as on_hand_units,
  s.stock_as_of,
  (coalesce(s.on_hand_units, 0) > 0)          as is_sellable,
  -- The snapshot has no row under the name stock was read by. That is never
  -- proof of zero units: before a listing is confirmed it is a naming gap,
  -- and a CONFIRMED listing that is absent was most likely renamed in the
  -- store (listing_absent says which). Either way it reads "not linked",
  -- never "no units", and silo_launch_listing_candidates() looks again.
  (s.stock_as_of is null)                     as unknown_to_stock,
  nullif(btrim(r.listing_title), '')          as listing_title,
  case when nullif(btrim(r.listing_title), '') is null then 'launch name'
       else 'confirmed listing' end           as stock_read_by,
  (s.stock_as_of is null
   and nullif(btrim(r.listing_title), '') is not null)
                                              as listing_absent
from public.launch_calendar l
join public.launch_product_readiness r
  on r.launch_id = l.id
 and r.company_entity_id = l.company_entity_id
left join public.po_headers p
  on p.po_name = r.po_number
 and p.company_entity_id = l.company_entity_id
left join lateral (
  select sum(i.total_available_quantity) as on_hand_units,
         max(i.snapshot_at)              as stock_as_of
    from public.inventory_on_hand_current_v i
   where lower(btrim(i.product_title))
         = lower(btrim(coalesce(nullif(btrim(r.listing_title), ''), r.product_title)))
     and i.company_entity_id = l.company_entity_id
) s on true
where l.archived_at is null;
alter view public.launch_stock_readiness_v set (security_invoker = true);
comment on view public.launch_stock_readiness_v is
  'One row per product on a launch: the launch, the purchase order named on the row, and whether it has sellable stock in the current snapshot. Stock is read under the CONFIRMED listing name when a person has set one (listing_title), otherwise under the launch''s own product name; stock_read_by says which. is_sellable is "the snapshot holds units"; unknown_to_stock is "the snapshot has no row under that name", which is a naming gap, never proof of zero units; listing_absent marks the case where the name is a CONFIRMED listing the snapshot no longer holds (most likely renamed in the store), which is offered a new listing like any other gap. A launch with NO products has no row here at all. days_to_launch is counted from the company''s own date. security_invoker, so the launch tables'' RLS is the boundary; stock arrives through inventory_on_hand_current_v, the definer wrapper, because authenticated has no grant on the matview. 20261212100000.';

-- --------------------------------------------------------- 3. likely listings
-- How a candidate is found, in the order the conditions cut:
--   * the launch name ends "- <colourway>": no colourway, no candidate. A
--     guess from the garment alone would offer every hoodie in the catalogue.
--   * the listing is the same GARMENT (the last word before the colourway
--     appears in its title as a word) and the same AGE GROUP (both or
--     neither say youth / kid / toddler / infant);
--   * and the colourway, with spaces and punctuation stripped, appears in its
--     SKUs ("HT Grey" -> "htgrey" in FM-2XL-TTHoodie(HTGrey)-Mens) or in its
--     title. SKU wins ties: a SKU is written by whoever made the product, a
--     title by whoever wrote the copy.
-- Score: 3 colour in SKU, 2 colour in title, +1 per other word the two names
-- share. rank 1 is the one offered; `others` says how many scored the same,
-- so a tie is shown as a tie and never confirmed for the person.
-- A FUNCTION of one launch, not a view over all of them: across every
-- launch in a workspace the same join is ~5.8 s on production (179 named
-- products against 5,352 listings), and a join to "the next launch" cannot be
-- pushed through the rank below it. Called per launch it is ~0.6 s, almost
-- all of it reading the snapshot once.
create or replace function public.silo_launch_listing_candidates(p_launch_id uuid)
returns table (launch_id uuid, company_entity_id uuid, readiness_id uuid, product_title text,
               listing_title text, units numeric, sku_example text, stock_as_of timestamptz,
               score integer, rank bigint, others integer, reason text)
language sql
stable
security invoker
set search_path = public
as $fn$
with u as (
  select r.launch_id, r.company_entity_id, r.readiness_id, r.product_title,
         case when r.listing_absent then r.listing_title end                as gone_listing,
         lower(regexp_replace(coalesce(substring(r.product_title from ' - ([^-]+)$'), ''),
                              '[^A-Za-z0-9]', '', 'g'))                     as colour,
         btrim(coalesce(substring(r.product_title from ' - ([^-]+)$'), '')) as colour_text,
         lower(substring(coalesce(substring(r.product_title from '^(.*) - [^-]+$'), r.product_title)
                         from '([A-Za-z]+)\s*$'))                            as garment,
         (r.product_title ~* '\y(youth|kids?|toddler|infant)\y')            as young,
         array(select distinct x
                 from unnest(regexp_split_to_array(lower(r.product_title), '[^a-z0-9]+')) x
                where length(x) >= 3)                                        as words
    from public.launch_stock_readiness_v r
   where r.launch_id = p_launch_id
     and r.unknown_to_stock
     and nullif(btrim(r.product_title), '') is not null
),
t as (
  select i.company_entity_id, i.product_title,
         sum(i.total_available_quantity)::numeric                           as units,
         lower(regexp_replace(string_agg(distinct i.variant_sku, ' '), '[^A-Za-z0-9 ]', '', 'g')) as skus,
         min(i.variant_sku)                                                 as sku_example,
         max(i.snapshot_at)                                                 as stock_as_of
    from public.inventory_on_hand_current_v i
   where nullif(btrim(i.product_title), '') is not null
   group by i.company_entity_id, i.product_title
),
c as (
  select u.launch_id, u.company_entity_id, u.readiness_id, u.product_title,
         t.product_title as listing_title, t.units, t.sku_example, t.stock_as_of,
         u.colour_text, u.garment, u.gone_listing,
         (position(u.colour in t.skus) > 0)                                as colour_in_sku,
         (position(u.colour in lower(regexp_replace(t.product_title, '[^A-Za-z0-9]', '', 'g'))) > 0)
                                                                            as colour_in_title,
         (select count(*) from unnest(u.words) x
           where x <> u.garment
             and x = any(regexp_split_to_array(lower(t.product_title), '[^a-z0-9]+')))::int
                                                                            as shared
    from u
    join t
      on t.company_entity_id = u.company_entity_id
     and u.colour <> ''
     and u.garment is not null
     and (t.product_title ~* '\y(youth|kids?|toddler|infant)\y') = u.young
     and lower(t.product_title) ~ ('\y' || u.garment)
     and (position(u.colour in t.skus) > 0
          or position(u.colour in lower(regexp_replace(t.product_title, '[^A-Za-z0-9]', '', 'g'))) > 0)
),
s as (
  select c.*,
         (case when colour_in_sku then 3 else 0 end)
         + (case when colour_in_title then 2 else 0 end) + shared            as score_n
    from c
)
select z.launch_id, z.company_entity_id, z.readiness_id, z.product_title,
       z.listing_title, z.units, z.sku_example, z.stock_as_of, z.score_n::int, z.rank_n,
       z.others_n,
       coalesce('Its confirmed listing "' || z.gone_listing || '" is no longer in the snapshot · ', '')
       || 'Same ' || z.garment || ', '
       || case when z.colour_in_sku and z.colour_in_title then z.colour_text || ' in its SKU and its name'
               when z.colour_in_sku then z.colour_text || ' in its SKU'
               else z.colour_text || ' in its name' end
       || case when z.others_n > 0 then ' · ' || z.others_n || ' other listing'
                 || case when z.others_n = 1 then ' scores' else 's score' end || ' the same'
               else '' end                                                  as reason
  from (
    select s.*,
           rank() over (partition by s.readiness_id order by s.score_n desc)        as rank_n,
           (count(*) over (partition by s.readiness_id, s.score_n) - 1)::int        as others_n
      from s
  ) z
$fn$;
comment on function public.silo_launch_listing_candidates(uuid) is
  'For each launch product the stock snapshot does not know by name, the listings that are the same garment, the same age group, and carry the same colourway in their SKU or title, scored (3 colour in SKU, 2 colour in title, +1 per shared word) with the reason in words. rank 1 is the offer; others > 0 means a tie, which a person resolves. A product with no "- Colourway" suffix gets no candidate rather than a guess. SECURITY INVOKER; stock through inventory_on_hand_current_v. Call it for ONE launch. 20261212100000.';

revoke all on function public.silo_launch_listing_candidates(uuid) from public, anon;
grant execute on function public.silo_launch_listing_candidates(uuid) to authenticated;

-- --------------------------------------------------------------- 4. confirm
-- p_pairs: [{"readiness_id": "<uuid>", "listing_title": "<title>" | null}, ...]
-- Returns how many products were linked (or unlinked). Fails WHOLE if any
-- pair is malformed, names a listing the reader's snapshot does not hold, or
-- changes no row -- the last is what an RLS refusal looks like.
create or replace function public.silo_confirm_launch_listings(p_pairs jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_company uuid := public.active_company_id();
  v_pair jsonb;
  v_id uuid;
  v_listing text;
  v_changed integer;
  v_total integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Sign in to link a launch product.' using errcode = '42501';
  end if;
  if v_company is null then
    raise exception 'No active workspace.' using errcode = '42501';
  end if;
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' or jsonb_array_length(p_pairs) = 0 then
    raise exception 'Nothing to link.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_pairs) > 50 then
    raise exception 'Link at most 50 products at a time.' using errcode = '22023';
  end if;

  for v_pair in select * from jsonb_array_elements(p_pairs) loop
    begin
      v_id := (v_pair ->> 'readiness_id')::uuid;
    exception when others then
      raise exception 'A launch product id is not an id.' using errcode = '22023';
    end;
    if v_id is null then
      raise exception 'A launch product id is missing.' using errcode = '22023';
    end if;
    v_listing := nullif(btrim(coalesce(v_pair ->> 'listing_title', '')), '');

    if v_listing is not null and not exists (
      select 1 from public.inventory_on_hand_current_v i
       where i.company_entity_id = v_company
         and lower(btrim(i.product_title)) = lower(v_listing)) then
      raise exception 'There is no listing called "%" in this workspace''s stock.', v_listing
        using errcode = '22023';
    end if;

    update public.launch_product_readiness r
       set listing_title        = v_listing,
           listing_confirmed_by = case when v_listing is null then null else auth.uid() end,
           listing_confirmed_at = case when v_listing is null then null else now() end,
           updated_at           = now()
     where r.id = v_id
       and r.company_entity_id = v_company;
    get diagnostics v_changed = row_count;
    if v_changed <> 1 then
      raise exception 'That launch product could not be changed, so nothing was linked.'
        using errcode = '42501';
    end if;
    v_total := v_total + 1;
  end loop;

  return v_total;
end;
$$;

revoke all on function public.silo_confirm_launch_listings(jsonb) from public, anon;
grant execute on function public.silo_confirm_launch_listings(jsonb) to authenticated;
comment on function public.silo_confirm_launch_listings(jsonb) is
  'Confirms (or, with a null listing_title, clears) the listing a launch product sells under. SECURITY INVOKER: launch_product_readiness RLS is the boundary. Every listing must exist in the reader''s own stock snapshot; the batch is all-or-nothing and fails if any row did not change. 20261212100000.';

-- ------------------------------------------------------------- 5. the board
-- The page's new kind, `match`: one row per unlinked product with its best
-- listing. Every earlier file that re-adds the kind CHECK lists it too, or
-- the composed rebuild replays this row into a constraint that refuses it.
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_kind_check;
alter table public.silo_board_blocks add constraint silo_board_blocks_kind_check
  check (kind in ('lead', 'queue', 'numbers', 'bars', 'quiet',
                  'decision', 'evidence', 'moved', 'followup', 'link', 'coverage', 'match'));

insert into public.silo_board_blocks
  (block_key, company_entity_id, job_key, suite, slot, kind, title, subtitle, area_key, query)
values
('job.launch.match', null, 'job.launch', null, 12, 'match', 'Likely listings',
 'Same garment, same age group, same colourway in its SKU or name.', 'stock',
$q$
select c.readiness_id::text as readiness_id,
       c.product_title as product,
       c.listing_title as listing,
       to_char(coalesce(c.units, 0), 'FM999,999,999') as units,
       c.reason,
       c.others
  from public.silo_next_launch_v n
 cross join lateral public.silo_launch_listing_candidates(n.launch_id) c
 where n.company_entity_id = {{company}}
   and c.company_entity_id = {{company}}
   and c.rank = 1
 order by c.product_title, c.listing_title
 limit 200
$q$)
on conflict (block_key) do update
  set job_key = excluded.job_key,
      suite = excluded.suite,
      slot = excluded.slot,
      kind = excluded.kind,
      title = excluded.title,
      subtitle = excluded.subtitle,
      area_key = excluded.area_key,
      query = excluded.query,
      active = true;

-- While the move is "confirm the listings below" the move is ON this page, so
-- the decision carries no button: the match block carries the one primary
-- press. The query is kept flat because the shape CHECK caps it at 4000.
--
-- The decision. "Cannot sell" is kept for what it means -- in the snapshot
-- with NO UNITS. A product the snapshot does not know by its launch name is
-- "not linked", and the move is to confirm its listing, not to pull it.
update public.silo_board_blocks set query = $q$
select coalesce(
  case
  when n.launch_id is null then 'No launch is dated in the next three weeks.'
  when n.products = 0 then n.launch_title || ' ' ||
  case when n.days_to_launch < 0 then 'went live ' || public.silo_day_count(n.days_to_launch) || ' ago'
  when n.days_to_launch = 0 then 'goes live today'
  else 'goes live in ' || public.silo_day_count(n.days_to_launch) end
  || ' with nothing linked to it.'
  when n.blocked - n.missing = n.products then 'Nothing on ' || n.launch_title || ' has units to sell.'
  when n.blocked - n.missing = 1 and n.products = 1 then 'The one product on ' || n.launch_title || ' has no units to sell.'
  when n.blocked - n.missing = 1 then 'One of ' || n.products || ' products on ' || n.launch_title || ' has no units to sell.'
  when n.blocked - n.missing > 0 then (n.blocked - n.missing) || ' of ' || n.products || ' products on ' || n.launch_title || ' have no units to sell.'
  when n.missing = n.products and n.products = 1 then 'The product on ' || n.launch_title || ' is not linked to the listing it sells under.'
  when n.missing = n.products then 'None of the ' || n.products || ' products on ' || n.launch_title || ' is linked to the listing it sells under.'
  when n.missing = 1 then 'One of ' || n.products || ' products on ' || n.launch_title || ' is not linked to the listing it sells under.'
  when n.missing > 0 then n.missing || ' of ' || n.products || ' products on ' || n.launch_title || ' are not linked to the listing they sell under.'
  else n.launch_title || ' can sell everything on it.'
  end, 'No launch is dated in the next three weeks.') as headline,
  coalesce(
  case
  when n.launch_id is null then 'Nothing is in the window, so this board has no job today. That is an absence of launches, not an all clear on the rest of the business.'
  when n.products = 0 then
  'Nothing in SILO can check what it promises against stock. '
  || case when n.items = 0 then 'No scheduled item is on it either.'
  when n.items_open = 0 then 'Its ' || n.items || ' scheduled items are all done.'
  else n.items_open || ' of its ' || n.items || ' scheduled items are still open'
  || case when n.item_owner is null then '.' else ', and ' || n.item_owner || ' owns them.' end end
  || ' Linking its products takes a minute. Running it unlinked means the promise in its title is unverified, which is a record nobody finished rather than proof the launch is off.'
  when n.blocked - n.missing > 0 then
  'Pull those products off the launch, or run it short. Stock is read from the snapshot, not from the purchase order status, so an order marked received with no units still counts as nothing to sell.'
  || case when n.missing = 1 then ' One more is not linked to the listing it sells under, so its units are not counted yet.'
  when n.missing > 1 then ' ' || n.missing || ' more are not linked to the listing they sell under, so their units are not counted yet.' else '' end
  when n.missing > 0 then
  'The launch names them differently from the listings they sell under, so their units are not counted. Confirm the likely listings below and the launch is read against real stock. Until then this is a naming gap, not proof they cannot sell.'
  else 'Measured against the stock snapshot rather than the purchase order status. Margin is not part of this: see the cost line below.'
  end, 'Nothing is in the window, so this board has no job today.') as tradeoff,
  case when n.launch_id is null then null
  when n.missing > 0 and n.blocked - n.missing = 0 and n.products > 0 then null
  else 'Open in Launch Calendar' end as open_label,
  case when n.launch_id is null then null
  when n.missing > 0 and n.blocked - n.missing = 0 and n.products > 0 then null
  else '/v2/launch-calendar.html' end as open_href
  from (select 1 as one) z
  left join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$
 where block_key = 'job.launch.decision';

update public.silo_board_blocks set query = $q$
select coalesce(
         case when n.launch_id is null then 'No launch, so no stock reading.'
              when n.products = 0 then 'No product is linked, so there is nothing to measure against stock.'
              when n.blocked = 0 then 'Every product on it has units in the snapshot.'
              when n.blocked - n.missing = 0 and n.missing = 1 then
                'One of its ' || n.products || ' products is not linked to the listing it sells under, so its units are not counted.'
              when n.blocked - n.missing = 0 then
                n.missing || ' of its ' || n.products || ' products are not linked to the listing they sell under, so their units are not counted.'
              else (n.blocked - n.missing) || ' of its ' || n.products || ' products '
                   || case when n.blocked - n.missing = 1 then 'has' else 'have' end || ' no units in the snapshot'
                   || case when n.missing = 1 then ', and one more is not linked to the listing it sells under.'
                           when n.missing > 1 then ', and ' || n.missing || ' more are not linked to the listing they sell under.'
                           else '.' end end,
         'No launch, so no stock reading.') as claim,
       coalesce('Snapshot taken ' || to_char(coalesce(n.stock_as_of,
                    (select max(i.snapshot_at) from public.inventory_on_hand_current_v i
                      where i.company_entity_id = {{company}})) at time zone (select public.silo_business_timezone()), 'Mon FMDD HH24:MI')
                || ' · counted across every location it holds, not the web store alone'
                || coalesce((select ' · ' || count(*) || ' read through a confirmed listing'
                               from public.launch_stock_readiness_v r
                              where r.launch_id = n.launch_id
                                and r.company_entity_id = n.company_entity_id
                                and r.stock_read_by = 'confirmed listing'
                                and not r.listing_absent
                             having count(*) > 0), '')
                || coalesce((select ' · ' || count(*) || ' confirmed listing'
                                    || case when count(*) = 1 then ' is' else 's are' end || ' no longer in the snapshot'
                               from public.launch_stock_readiness_v r
                              where r.launch_id = n.launch_id
                                and r.company_entity_id = n.company_entity_id
                                and r.listing_absent
                             having count(*) > 0), ''),
                'No snapshot time to quote') as detail,
       'Open in Inventory' as open_label,
       '/v2/inventory.html' as open_href
  from (select 1 as one) z
  left join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$
 where block_key = 'job.launch.ev.stock';

-- The stock hand-off: no units is a BREAK; not linked is WEAK. Blake on the
-- first ring: "every node looks red". A naming gap is not a red node.
update public.silo_board_blocks
   set query = replace(query,
$o$select 'job.launch.ev.stock', 'job.launch.ev.giveaway',
case when coalesce((select max(blocked) from n), 0) > 0 then 'break' else 'flow' end,
case when coalesce((select max(missing) from n), 0) > 0
then (select max(missing) || ' of ' || max(products) || ' not matched to stock' from n)
when coalesce((select max(blocked) from n), 0) > 0
then (select max(blocked) || ' of ' || max(products) || ' show no units' from n) else null end$o$,
$n$select 'job.launch.ev.stock', 'job.launch.ev.giveaway',
case when coalesce((select max(blocked - missing) from n), 0) > 0 then 'break'
when coalesce((select max(missing) from n), 0) > 0 then 'weak' else 'flow' end,
case when coalesce((select max(blocked - missing) from n), 0) > 0
then (select max(blocked - missing) || ' of ' || max(products) || ' show no units' from n)
when coalesce((select max(missing) from n), 0) > 0
then (select max(missing) || ' of ' || max(products) || ' not linked to a listing' from n) else null end$n$)
 where block_key = 'job.launch.links';

do $$
begin
  if not exists (select 1 from public.silo_board_blocks
                  where block_key = 'job.launch.links'
                    and query like '%not linked to a listing%') then
    raise exception 'job.launch.links did not take the new stock hand-off; its text moved under this migration';
  end if;
end $$;

-- A new public view and a changed one: Ask SILO's map of the schema is rebuilt.
select public.refresh_chat_schema_catalog();

select public.attach_stamp_company_entity_id_triggers();
