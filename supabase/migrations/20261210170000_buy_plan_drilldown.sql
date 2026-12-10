-- Buy plan drill-down: a category opens into its titles, a title into its sizes.
--
-- WHY. 20261210060000 answers "is this category short against the plan" and
-- stops there. A buyer who believes the answer still cannot act on it: an open
-- to buy of 4,000 Tees is not an order until it says which tees and which
-- sizes. 20261210003000's per-title page was rejected because it judged every
-- title against its OWN reorder point and so could only say "restock what ran
-- out". This view does the opposite: the CATEGORY's plan is the quantity, and
-- a title's only job is to say how much of it belongs to it. Nothing here
-- invents demand a category does not already have.
--
-- HOW THE ALLOCATION WORKS. One category plan is divided over the titles that
-- actually sold in the mix window, in proportion to their NET sales -- the
-- same price-weighted share the category plan itself was split from projected
-- dollars with, so a $60 title is not handed the same share as a $12 one on
-- equal units. Where a category's net is zero over the window (refunds can
-- make it so) the share falls back to units, and `share_basis` says which was
-- used. A title with no sales in the window takes NOTHING: its stock still
-- counts in the category's position, and the row says "no sales" rather than
-- pretending to a quantity. The allocated units are reported beside the
-- category's own plan (`category_allocated_units` against
-- `category_plan_units`), so a category whose plan lands on no title at all --
-- every title silent, the plan coming from a frozen forecast -- is visible as
-- exactly that instead of silently vanishing.
--
-- WHY A TITLE IS NEVER ASKED TO ORDER ITS OWN SHORTFALL. Measured on
-- production 2026-12-10 over the 6,003 titles this view returns: plan minus
-- position adds up to 119,269 units of title-level shortfall, against a
-- category-level open to buy of 4,736. The difference is entirely titles that
-- are LONG, netted off at the category level and not at the title level --
-- the same arithmetic that made the per-title page ask for $1.64M in
-- categories already covered. So `gap_units` is signed and is a mix signal,
-- and the only quantity to order is `buy_units`: the CATEGORY's own open to
-- buy divided over its titles by the same share. A covered category hands out
-- nothing, however light one of its titles looks.
--
-- WHOLE UNITS ARE ALLOCATED BY LARGEST REMAINDER, never by rounding each
-- child's share on its own. Independent rounding does not reconcile: a
-- category with 2 units open to buy over three titles of equal share rounds
-- 0.667 up three times and asks the buyer for 3, and other fractions leave
-- units unassigned. Each child takes the FLOOR of its exact share and the
-- units left over go to the largest fractional remainders, tie-broken by
-- title (and by SKU at the size level) so two reads of the same data hand out
-- the same units. A child with no share is ordered last and guarded, so a
-- dead title or size never receives a leftover unit. That is what makes the
-- titles of a category sum to exactly its plan and its open to buy, and the
-- sizes of a title to exactly what the title was given.
--
-- SIZES COME FROM A DIFFERENT SERIES, deliberately. SILO's daily sales series
-- is per TITLE and carries only an array of SKUs, so there is no per-SKU
-- revenue to weight with. The stock series (inventory_workboard_mv) carries
-- units sold per SKU per location over fixed buckets -- 7, 30, 90, 120 and
-- 365 days -- so a size's share is a UNIT share over the bucket closest to
-- the workspace's own mix window, and `window_days` says which bucket was
-- read. Two consequences stated rather than hidden: a size's share is units,
-- not money, so one title's sizes can be weighted differently from its
-- category's titles; and a size with no stock row and no open PO line does not
-- appear at all, because nothing in SILO knows it exists.
--
-- ONE SKU, SEVERAL VARIANT LABELS. The same SKU reaches SILO as "YS" from one
-- store and "Youth Small" from another, so grouping by variant_title splits
-- one size in two and makes each half read as half covered. Every row here is
-- grouped by SKU within its title and reports `variant_labels` -- the number
-- of names that SKU goes by -- so the collapse is visible.
--
-- EXCLUDED LOCATIONS ARE HONOURED AT EVERY LEVEL. 20261210100000 lets a
-- workspace say a location's stock does not count as coverage. The same rule
-- applies here, through the same `coalesce(location_tag, '(unassigned)')`, or
-- a drill-down would add up to more stock than the category row it opened
-- from.
--
-- COST, measured on production under `authenticated` for the biggest tenant
-- (2,408 titles, 24,510 sizes): title sales 238 ms, title stock and open POs
-- 92 ms, sizes 173 ms, the category plan it joins 380 ms. The one measurement
-- worth carrying: `today` and `co` are MATERIALIZED here. Without that the
-- planner inlines silo_business_today() into every aggregate FILTER and the
-- title grouping took 47 SECONDS against 238 ms -- 137,705 rows times four
-- filter expressions, each re-evaluating the function.

-- ---------------------------------------------------------------------------
-- 1. The titles inside a category.
-- ---------------------------------------------------------------------------
-- Dropped first for the reason 20261210060000 gives: a column added to it
-- later cannot be taken back by `create or replace view`, and cascade is what
-- lets buy_plan_sizes_v -- which reads this view -- be rebuilt below.
drop view if exists public.buy_plan_titles_v cascade;
create view public.buy_plan_titles_v as
with co as materialized (select public.active_company_id() as cid),
today as materialized (select public.silo_business_today() as d),
cfg as materialized (
  select coalesce(s.horizon_days, 90)::integer    as horizon_days,
         coalesce(s.mix_window_days, 90)::integer as mix_window_days,
         coalesce(s.excluded_location_tags, '{}'::text[]) as excluded_tags
    from co
    left join public.buy_plan_settings s on s.company_entity_id = co.cid
),
-- The trailing window, the previous equal window and the realised price of
-- every title, from ONE bounded index range over the daily series.
tsales as (
  select s.product_type,
         s.product_title,
         sum(s.units_sold) filter (where s.day_date >= t.d - cfg.mix_window_days)::numeric as units_window,
         sum(s.net_sales)  filter (where s.day_date >= t.d - cfg.mix_window_days)::numeric as net_window,
         sum(s.units_sold) filter (where s.day_date <  t.d - cfg.mix_window_days)::numeric as units_prior,
         max(s.day_date)   filter (where s.units_sold > 0)                                 as last_sold_date
    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where s.company_entity_id = co.cid
     and s.product_type is not null
     and s.product_title is not null
     and s.day_date >= t.d - (2 * cfg.mix_window_days)
     and s.day_date <  t.d
   group by 1, 2
),
tstock as (
  select i.product_type,
         i.product_title,
         sum(case when coalesce(i.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(i.total_available_quantity, 0) end)::numeric        as on_hand,
         sum(case when coalesce(i.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(i.total_available_inventory_value, 0) end)::numeric as on_hand_retail,
         sum(case when coalesce(i.location_tag, '(unassigned)') = any(cfg.excluded_tags)
                  then coalesce(i.total_available_quantity, 0) else 0 end)::numeric as on_hand_excluded
    from public.inventory_on_hand_current_v i, co, cfg
   where i.company_entity_id = co.cid
     and i.product_type is not null
     and i.product_title is not null
   group by 1, 2
),
-- Open PO lines by the title they were ordered under. The catalog answers for
-- a line that carries no snapshot, and the lookup is skipped where it does --
-- the same lateral-not-join shape 20261210060000 measured.
po_title as (
  select coalesce(l.product_type_snapshot, pm.product_type) as product_type,
         coalesce(l.title_snapshot, pm.product_title)       as product_title,
         coalesce(l.qty, 0)::numeric                        as qty,
         h.expected_arrival_date
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id
    left join lateral (
      select min(m.product_type) as product_type, min(m.product_title) as product_title
        from public.products_master m
       where (l.product_type_snapshot is null or l.title_snapshot is null)
         and m.company_entity_id = h.company_entity_id
         and m.sku = l.sku_snapshot
    ) pm on true, co
   where h.company_entity_id = co.cid
     and coalesce(h.status, '') not in ('Draft', 'Cancelled', 'Closed', 'Received')
),
torder as (
  select p.product_type,
         p.product_title,
         sum(p.qty)::numeric as on_order,
         sum(p.qty) filter (
           where p.expected_arrival_date is not null
             and p.expected_arrival_date < (select d from today))::numeric as on_order_late
    from po_title p
   where p.product_type is not null
     and p.product_title is not null
   group by 1, 2
),
-- The category's own plan, read from the one view that computes it. The
-- drill-down never re-derives a plan: a title's quantity is a share of this
-- number or it does not exist.
cat as (
  select b.product_type, b.has_plan, b.plan_units, b.plan_source,
         b.open_to_buy, b.on_hand as cat_on_hand, b.on_order as cat_on_order,
         b.position_units as cat_position
    from public.buy_plan_v b
),
universe as (
  select product_type, product_title from tsales
  union select product_type, product_title from tstock
  union select product_type, product_title from torder
),
base as (
  select u.product_type,
         u.product_title,
         t.d as as_of,
         cfg.horizon_days,
         cfg.mix_window_days,
         coalesce(s.units_window, 0)    as units_window,
         coalesce(s.net_window, 0)      as net_window,
         coalesce(s.units_prior, 0)     as units_prior,
         s.last_sold_date,
         coalesce(k.on_hand, 0)         as on_hand,
         coalesce(k.on_hand_retail, 0)  as on_hand_retail,
         coalesce(k.on_hand_excluded, 0) as on_hand_excluded,
         coalesce(o.on_order, 0)        as on_order,
         coalesce(o.on_order_late, 0)   as on_order_late,
         coalesce(c.has_plan, false)    as has_plan,
         c.plan_units                   as category_plan_units,
         c.plan_source,
         c.open_to_buy                  as category_open_to_buy,
         coalesce(c.cat_on_hand, 0)     as category_on_hand,
         coalesce(c.cat_on_order, 0)    as category_on_order
    from universe u
    cross join cfg
    cross join today t
    left join tsales s on s.product_type = u.product_type and s.product_title = u.product_title
    left join tstock k on k.product_type = u.product_type and k.product_title = u.product_title
    left join torder o on o.product_type = u.product_type and o.product_title = u.product_title
    left join cat    c on c.product_type = u.product_type
),
shared as (
  -- greatest(x, 0) on both the row and the total, so the shares of a category
  -- sum to exactly 100 and buy_units sums to its open to buy. A title whose
  -- window is net NEGATIVE -- more refunded than sold, which happens -- would
  -- otherwise take a negative share of the plan and hand back a negative
  -- quantity to order, while inflating every other title's share by sitting
  -- in the denominator.
  select b.*,
         sum(greatest(b.net_window, 0))   over (partition by b.product_type) as cat_net_window,
         sum(greatest(b.units_window, 0)) over (partition by b.product_type) as cat_units_window
    from base b
),
allocated as (
  select s.*,
         -- Price-weighted where the category has revenue over the window,
         -- units where it has none, nothing where it has neither.
         case when s.cat_net_window > 0   then 100 * greatest(s.net_window, 0) / s.cat_net_window
              when s.cat_units_window > 0 then 100 * greatest(s.units_window, 0) / s.cat_units_window
         end as share_pct,
         case when s.cat_net_window > 0   then 'net'
              when s.cat_units_window > 0 then 'units'
              else 'none' end as share_basis
    from shared s
),
unrounded as (
  -- Integer units are allocated by LARGEST REMAINDER, never by round() per
  -- row. Rounding each child on its own does not reconcile: a category with
  -- 2 units open to buy over three titles of equal share rounds 0.667 up
  -- three times and asks the buyer for 3, and other fractions leave units
  -- unassigned. Each title takes the FLOOR of its exact share; the whole
  -- units left over go to the largest fractional remainders, tie-broken by
  -- title so the answer is stable. A title with no share is ordered last and
  -- guarded, so a dead title never receives a leftover unit.
  select a.*,
         case when a.has_plan and a.share_pct is not null
              then a.category_plan_units * a.share_pct / 100.0 end as plan_exact,
         case when a.share_pct is not null and coalesce(a.category_open_to_buy, 0) > 0
              then a.category_open_to_buy * a.share_pct / 100.0 end as buy_exact
    from allocated a
),
floors as (
  select u.*,
         floor(coalesce(u.plan_exact, 0)) as plan_floor,
         floor(coalesce(u.buy_exact, 0))  as buy_floor,
         sum(floor(coalesce(u.plan_exact, 0))) over w as plan_floor_total,
         sum(floor(coalesce(u.buy_exact, 0)))  over w as buy_floor_total,
         row_number() over (partition by u.product_type
           order by case when coalesce(u.share_pct, 0) > 0 then 0 else 1 end,
                    coalesce(u.plan_exact, 0) - floor(coalesce(u.plan_exact, 0)) desc,
                    u.product_title) as plan_rank,
         row_number() over (partition by u.product_type
           order by case when coalesce(u.share_pct, 0) > 0 then 0 else 1 end,
                    coalesce(u.buy_exact, 0) - floor(coalesce(u.buy_exact, 0)) desc,
                    u.product_title) as buy_rank
    from unrounded u
  window w as (partition by u.product_type)
),
planned as (
  select f.*,
         case when f.plan_exact is not null
              then f.plan_floor + case
                   when coalesce(f.share_pct, 0) > 0
                    and f.plan_rank <= greatest(coalesce(f.category_plan_units, 0) - f.plan_floor_total, 0)
                   then 1 else 0 end
         end as plan_units,
         case when f.buy_exact is not null
              then f.buy_floor + case
                   when coalesce(f.share_pct, 0) > 0
                    and f.buy_rank <= greatest(coalesce(f.category_open_to_buy, 0) - f.buy_floor_total, 0)
                   then 1 else 0 end
         end as buy_units
    from floors f
)
select p.product_type,
       p.product_title,
       p.as_of,
       p.horizon_days,
       p.mix_window_days,

       -- what it sells
       p.units_window::bigint,
       round(p.net_window, 2) as net_window,
       p.units_prior::bigint,
       case when p.units_prior > 0
            then round(100 * (p.units_window - p.units_prior) / p.units_prior, 1) end as momentum_pct,
       p.last_sold_date,
       round(p.share_pct, 2) as share_pct,
       p.share_basis,
       case when p.units_window > 0 then round(p.net_window / p.units_window, 2) end as price_per_unit,

       -- what it holds
       p.on_hand::bigint,
       round(p.on_hand_retail) as on_hand_retail,
       p.on_hand_excluded::bigint,
       p.on_order::bigint,
       p.on_order_late::bigint,
       (p.on_hand + p.on_order)::bigint as position_units,

       -- its share of the category's plan
       p.has_plan,
       p.plan_source,
       p.plan_units::bigint as plan_units,
       -- SIGNED, and never called an order. A title holding less than its
       -- share of the plan is a MIX fault inside the category, and the
       -- category may be two times over-bought while this row is short: the
       -- per-title page that got rejected read 119,269 units of title-level
       -- shortfall out of a 4,736-unit open to buy, because it netted nothing
       -- off against the titles that are long. The only quantity to order is
       -- buy_units below.
       case when p.plan_units is not null
            then (p.plan_units - (p.on_hand + p.on_order))::bigint end as gap_units,
       -- The ONE actionable number: the category's own open to buy, divided
       -- over its titles by the same share. It sums to the category's open to
       -- buy, so a covered category hands out nothing however light one of
       -- its titles looks.
       p.buy_units::bigint as buy_units,
       case when coalesce(p.plan_units, 0) > 0
            then round((p.on_hand + p.on_order) / p.plan_units, 2) end as cover_x,
       case when coalesce(p.plan_units, 0) > 0 and p.horizon_days > 0
            then round((p.on_hand + p.on_order) / (p.plan_units / p.horizon_days::numeric)) end as cover_days,

       -- the category it was divided out of
       p.category_plan_units,
       sum(p.plan_units) over (partition by p.product_type)::bigint as category_allocated_units,
       p.category_open_to_buy,
       p.category_on_hand::bigint,
       p.category_on_order::bigint,

       -- How this title sits inside its category's mix, in the same words a
       -- location gets in buy_plan_locations_v.
       case when not p.has_plan                                   then 'no plan'
            when p.units_window <= 0 and p.on_hand > 0            then 'no sales'
            when p.units_window <= 0                              then 'nothing here'
            when coalesce(p.plan_units, 0) <= 0                   then 'no share'
            when (p.on_hand + p.on_order) >= 3 * p.plan_units     then 'stranded'
            when (p.on_hand + p.on_order) >  p.plan_units         then 'heavy'
            when (p.on_hand + p.on_order) <  p.plan_units / 2.0   then 'light'
            else 'balanced' end as stance
  from planned p;

alter view public.buy_plan_titles_v set (security_invoker = true);
revoke all on public.buy_plan_titles_v from public, anon;
grant select on public.buy_plan_titles_v to authenticated;

comment on view public.buy_plan_titles_v is
  'The titles inside a buy plan category: what each sold over the workspace mix window, its share of the category net sales, what it holds on hand and on open POs, and the slice of the CATEGORY plan that share earns it. No title has a plan of its own -- a title with no sales in the window takes nothing and says so. gap_units is SIGNED and is a mix signal, never an order; buy_units is the category open to buy divided by the same share and is the only quantity to order, so the titles of a covered category are handed nothing. category_allocated_units against category_plan_units shows how much of a category plan landed on no title at all.';

-- ---------------------------------------------------------------------------
-- 2. The sizes inside a title.
-- ---------------------------------------------------------------------------
drop view if exists public.buy_plan_sizes_v;
create view public.buy_plan_sizes_v as
with co as materialized (select public.active_company_id() as cid),
cfg as materialized (
  select coalesce(s.mix_window_days, 90)::integer as mix_window_days,
         coalesce(s.excluded_location_tags, '{}'::text[]) as excluded_tags,
         -- The stock series counts units sold in fixed buckets. Pick the one
         -- nearest the workspace's own window and report which, rather than
         -- pretending to its exact number of days.
         case when coalesce(s.mix_window_days, 90) <= 15  then 7
              when coalesce(s.mix_window_days, 90) <= 60  then 30
              when coalesce(s.mix_window_days, 90) <= 105 then 90
              when coalesce(s.mix_window_days, 90) <= 240 then 120
              else 365 end as window_days
    from co
    left join public.buy_plan_settings s on s.company_entity_id = co.cid
),
stock as (
  select w.product_type,
         w.product_title,
         w.variant_sku,
         min(w.variant_title)                     as variant_title,
         count(distinct w.variant_title)::integer as variant_labels,
         sum(case when coalesce(w.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(w.total_available_quantity, 0) end)::numeric        as on_hand,
         sum(case when coalesce(w.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(w.total_available_inventory_value, 0) end)::numeric as on_hand_retail,
         sum(case when coalesce(w.location_tag, '(unassigned)') = any(cfg.excluded_tags)
                  then coalesce(w.total_available_quantity, 0) else 0 end)::numeric as on_hand_excluded,
         sum(case cfg.window_days
               when 7   then coalesce(w.qty_7d, 0)
               when 30  then coalesce(w.sold_30, 0)
               when 90  then coalesce(w.qty_90d, 0)
               when 120 then coalesce(w.qty_120d, 0)
               else coalesce(w.qty_365d, 0) end)::numeric as units_window,
         max(w.last_sold_date) as last_sold_date
    from public.inventory_workboard_v w, co, cfg
   where w.company_entity_id = co.cid
     and w.product_title is not null
     and w.variant_sku is not null
   group by 1, 2, 3
),
sku_order as (
  select coalesce(l.product_type_snapshot, pm.product_type) as product_type,
         coalesce(l.title_snapshot, pm.product_title)       as product_title,
         l.sku_snapshot                                     as variant_sku,
         min(l.variant_title_snapshot)                      as variant_title,
         sum(coalesce(l.qty, 0))::numeric                   as on_order,
         sum(coalesce(l.qty, 0)) filter (
           where h.expected_arrival_date is not null
             and h.expected_arrival_date < public.silo_business_today())::numeric as on_order_late
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id
    left join lateral (
      select min(m.product_type) as product_type, min(m.product_title) as product_title
        from public.products_master m
       where (l.product_type_snapshot is null or l.title_snapshot is null)
         and m.company_entity_id = h.company_entity_id
         and m.sku = l.sku_snapshot
    ) pm on true, co
   where h.company_entity_id = co.cid
     and l.sku_snapshot is not null
     and coalesce(h.status, '') not in ('Draft', 'Cancelled', 'Closed', 'Received')
   group by 1, 2, 3
),
-- A title's own plan, so a size's quantity is a share of ITS title and of
-- nothing else.
tit as (
  select t.product_type, t.product_title, t.plan_units, t.has_plan,
         t.buy_units as title_buy_units, t.horizon_days
    from public.buy_plan_titles_v t
),
universe as (
  select product_type, product_title, variant_sku from stock
  union select product_type, product_title, variant_sku from sku_order
),
base as (
  select u.product_type,
         u.product_title,
         u.variant_sku,
         coalesce(s.variant_title, o.variant_title) as variant_title,
         coalesce(s.variant_labels, 0)      as variant_labels,
         coalesce(s.on_hand, 0)             as on_hand,
         coalesce(s.on_hand_retail, 0)      as on_hand_retail,
         coalesce(s.on_hand_excluded, 0)    as on_hand_excluded,
         coalesce(s.units_window, 0)        as units_window,
         s.last_sold_date,
         coalesce(o.on_order, 0)            as on_order,
         coalesce(o.on_order_late, 0)       as on_order_late,
         cfg.window_days,
         coalesce(t.has_plan, false)        as has_plan,
         t.plan_units                       as title_plan_units,
         t.title_buy_units,
         t.horizon_days
    from universe u
    cross join cfg
    left join stock     s on s.product_type = u.product_type
                         and s.product_title = u.product_title
                         and s.variant_sku = u.variant_sku
    left join sku_order o on o.product_type = u.product_type
                         and o.product_title = u.product_title
                         and o.variant_sku = u.variant_sku
    left join tit       t on t.product_type = u.product_type
                         and t.product_title = u.product_title
   where u.product_type is not null and u.product_title is not null
),
shared as (
  -- greatest(x, 0) for the reason given at the title level.
  select b.*,
         sum(greatest(b.units_window, 0))
           over (partition by b.product_type, b.product_title) as title_units_window
    from base b
),
allocated as (
  select s.*,
         case when s.title_units_window > 0
              then 100 * greatest(s.units_window, 0) / s.title_units_window end as share_pct
    from shared s
),
unrounded as (
  -- Largest remainder here too, for the reason given at the title level: a
  -- title with 1 unit to order over two equal sizes would round 0.5 up twice
  -- and order 2. Tie-broken by SKU, so the sizes of a title sum to exactly
  -- what the title was given and no further.
  select a.*,
         case when a.share_pct is not null and a.title_plan_units is not null
              then a.title_plan_units * a.share_pct / 100.0 end as plan_exact,
         case when a.share_pct is not null and coalesce(a.title_buy_units, 0) > 0
              then a.title_buy_units * a.share_pct / 100.0 end as buy_exact
    from allocated a
),
floors as (
  select u.*,
         floor(coalesce(u.plan_exact, 0)) as plan_floor,
         floor(coalesce(u.buy_exact, 0))  as buy_floor,
         sum(floor(coalesce(u.plan_exact, 0))) over w as plan_floor_total,
         sum(floor(coalesce(u.buy_exact, 0)))  over w as buy_floor_total,
         row_number() over (partition by u.product_type, u.product_title
           order by case when coalesce(u.share_pct, 0) > 0 then 0 else 1 end,
                    coalesce(u.plan_exact, 0) - floor(coalesce(u.plan_exact, 0)) desc,
                    u.variant_sku) as plan_rank,
         row_number() over (partition by u.product_type, u.product_title
           order by case when coalesce(u.share_pct, 0) > 0 then 0 else 1 end,
                    coalesce(u.buy_exact, 0) - floor(coalesce(u.buy_exact, 0)) desc,
                    u.variant_sku) as buy_rank
    from unrounded u
  window w as (partition by u.product_type, u.product_title)
),
placed as (
  select f.*,
         case when f.plan_exact is not null
              then f.plan_floor + case
                   when coalesce(f.share_pct, 0) > 0
                    and f.plan_rank <= greatest(coalesce(f.title_plan_units, 0) - f.plan_floor_total, 0)
                   then 1 else 0 end
         end as plan_units,
         case when f.buy_exact is not null
              then f.buy_floor + case
                   when coalesce(f.share_pct, 0) > 0
                    and f.buy_rank <= greatest(coalesce(f.title_buy_units, 0) - f.buy_floor_total, 0)
                   then 1 else 0 end
         end as buy_units
    from floors f
)
select a.product_type,
       a.product_title,
       a.variant_sku,
       a.variant_title,
       a.variant_labels,
       a.window_days,
       a.units_window::bigint,
       round(a.share_pct, 2) as share_pct,
       a.last_sold_date,
       a.on_hand::bigint,
       round(a.on_hand_retail) as on_hand_retail,
       a.on_hand_excluded::bigint,
       a.on_order::bigint,
       a.on_order_late::bigint,
       (a.on_hand + a.on_order)::bigint as position_units,
       a.has_plan,
       a.title_plan_units,
       a.plan_units::bigint as plan_units,
       -- Signed, for the same reason as the title level: a size short of its
       -- share of a title that is already over-bought is a size-mix fault,
       -- not units to order.
       case when a.plan_units is not null
            then (a.plan_units - (a.on_hand + a.on_order))::bigint end as gap_units,
       -- The title's own buy quantity split by this size's share, so the
       -- sizes of a title sum to what the title was given and no further.
       a.buy_units::bigint as buy_units,
       case when coalesce(a.plan_units, 0) > 0
            then round((a.on_hand + a.on_order) / a.plan_units, 2) end as cover_x,
       case when coalesce(a.plan_units, 0) > 0 and a.horizon_days > 0
            then round((a.on_hand + a.on_order) / (a.plan_units / a.horizon_days::numeric)) end as cover_days,
       a.title_buy_units,
       sum(a.plan_units) over (partition by a.product_type, a.product_title)::bigint as title_allocated_units,
       case when not a.has_plan                               then 'no plan'
            when a.units_window <= 0 and a.on_hand > 0        then 'no sales'
            when a.units_window <= 0                          then 'nothing here'
            when coalesce(a.plan_units, 0) <= 0               then 'no share'
            when (a.on_hand + a.on_order) >= 3 * a.plan_units then 'stranded'
            when (a.on_hand + a.on_order) >  a.plan_units     then 'heavy'
            when (a.on_hand + a.on_order) <  a.plan_units / 2.0 then 'light'
            else 'balanced' end as stance
  from placed a;

alter view public.buy_plan_sizes_v set (security_invoker = true);
revoke all on public.buy_plan_sizes_v from public, anon;
grant select on public.buy_plan_sizes_v to authenticated;

comment on view public.buy_plan_sizes_v is
  'The sizes inside a buy plan title, one row per SKU: units sold over the nearest bucket the stock series carries (window_days says which, 7/30/90/120/365), that size share of the title units, what it holds, the slice of the TITLE plan the share earns it, and buy_units -- the title own buy quantity split by the same share, which is the only quantity to order. Grouped by SKU, because the same SKU reaches SILO under several variant labels -- variant_labels says how many were collapsed. A size with no stock row and no open PO line does not appear, because nothing in SILO records it.';

-- ---------------------------------------------------------------------------
-- 3. House-keeping.
-- ---------------------------------------------------------------------------
select public.refresh_chat_schema_catalog();
