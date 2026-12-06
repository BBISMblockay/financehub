-- 20261206050000_product_cost_and_margin.sql
--
-- Trustworthy product margin.
--
-- Measured on production before this was written (last 90 days, all tenants):
-- $9.29M of net sales across 7,680 SKUs, and a cost of ANY kind existed for
-- 1,372 of them -- 42.3% of the revenue. Of 2,153 costed PO lines only 50
-- carried any freight or duty, so `po_costing_lines.landed_unit` is a factory
-- price wearing a landed label almost everywhere. products_master.unit_cost
-- was filled on 2 rows out of 29,785, and Shopify's own per-variant cost was
-- not stored in SILO at all.
--
-- So this migration does four things, all additive:
--
--   1. gives shopify_product_skus somewhere to keep Shopify's own unit cost
--      (the catalog sync fills it; reading it needs read_inventory, which the
--      app already holds)
--   2. records a person's PICK of which cost to believe, append-only, with
--      the amounts it was made against so the pick can be shown as stale
--      rather than silently sitting on a number that has since moved
--   3. queues a push of that pick back to Shopify, which cannot run until the
--      app is granted write_inventory -- so a push with no scope is recorded
--      as blocked_scope and nothing else waits on it
--   4. resolves the four candidates into one cost of record (v_product_cost)
--      and reports margin against it (product_margin_rows / _summary)
--
-- The resolution order is a workspace SETTING, not code: Blake's default is
-- landed -> fob -> shopify -> silo, and a workspace that trusts its Shopify
-- costs more says so in its own row. No company, entity key or SKU convention
-- appears anywhere here.
--
-- A SKU with no candidate cost has NO cost. It is never imputed from a
-- sibling, an average or a product type, and its revenue is reported
-- separately rather than counted into a margin.

-- ---------------------------------------------------------------------------
-- 1. Shopify's own cost, per variant
-- ---------------------------------------------------------------------------

alter table public.shopify_product_skus
  add column if not exists unit_cost numeric,
  add column if not exists unit_cost_currency text,
  add column if not exists unit_cost_seen_at timestamptz;

comment on column public.shopify_product_skus.unit_cost is
  'Shopify InventoryItem.unitCost for this variant, as last read by catalog_sync. NULL means not read or not set in Shopify -- never zero.';

create index if not exists shopify_product_skus_cost
  on public.shopify_product_skus (company_entity_id, sku)
  where unit_cost is not null;

-- ---------------------------------------------------------------------------
-- 2. Workspace settings: which cost wins, and how close counts as agreement
-- ---------------------------------------------------------------------------

alter table public.company_settings
  add column if not exists product_cost_priority text[],
  add column if not exists product_cost_tolerance_pct numeric,
  add column if not exists product_cost_tolerance_abs numeric;

comment on column public.company_settings.product_cost_priority is
  'Order the cost of record is resolved in, e.g. {landed,fob,shopify,silo}. NULL = SILO default (landed, fob, shopify, silo).';

-- The defaults live in ONE function so the view, the RPCs and any later caller
-- cannot drift apart on what "unset" means.
create or replace function public.product_cost_default_priority()
returns text[]
language sql
immutable
set search_path = ''
as $$ select array['landed','fob','shopify','silo']::text[] $$;

-- ---------------------------------------------------------------------------
-- 3. The pick
-- ---------------------------------------------------------------------------

create table if not exists public.product_cost_decisions (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  sku               text not null,
  cost_source       text not null
                      check (cost_source in ('landed','fob','shopify','silo','manual')),
  unit_cost         numeric not null check (unit_cost >= 0),
  -- What the candidates were worth when the pick was made. A source that moves
  -- beyond tolerance after this makes the pick stale; it does not overwrite it.
  seen_landed       numeric,
  seen_fob          numeric,
  seen_shopify      numeric,
  seen_silo         numeric,
  note              text,
  decided_by        uuid references auth.users(id),
  decided_at        timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Append-only: the latest row per SKU is the pick, and the rows behind it are
-- the history the rail shows. Nothing here is ever updated in place.
create index if not exists product_cost_decisions_current
  on public.product_cost_decisions (company_entity_id, sku, decided_at desc);

comment on table public.product_cost_decisions is
  'Append-only record of which cost a person chose for a SKU. Latest row per (company, sku) is the one in force; the rest is history.';

-- ---------------------------------------------------------------------------
-- 4. The push back to Shopify
-- ---------------------------------------------------------------------------

create table if not exists public.product_cost_pushes (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  sku               text not null,
  unit_cost         numeric not null check (unit_cost >= 0),
  decision_id       uuid references public.product_cost_decisions(id) on delete set null,
  state             text not null default 'queued'
                      check (state in ('queued','sent','failed','blocked_scope','cancelled')),
  reason            text,
  requested_by      uuid references auth.users(id),
  requested_at      timestamptz not null default now(),
  attempted_at      timestamptz,
  completed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  -- Success, skip and failure stay distinguishable on the row itself: a sent
  -- push has a completed_at and no reason; a blocked or failed one has a
  -- reason and no completed_at.
  constraint product_cost_pushes_outcome check (
    case state
      when 'sent' then completed_at is not null
      when 'queued' then completed_at is null
      else true
    end
  )
);

create index if not exists product_cost_pushes_open
  on public.product_cost_pushes (company_entity_id, state, requested_at desc);

comment on table public.product_cost_pushes is
  'Queue of chosen costs to write back to Shopify. Until the app holds write_inventory every row lands blocked_scope with its reason; nothing else depends on this table.';

-- ---------------------------------------------------------------------------
-- 5. RLS
-- ---------------------------------------------------------------------------

alter table public.product_cost_decisions enable row level security;
alter table public.product_cost_pushes    enable row level security;

drop policy if exists product_cost_decisions_select on public.product_cost_decisions;
create policy product_cost_decisions_select on public.product_cost_decisions
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- Writing a pick is purchasing/finance authority, the same gate the costing
-- module already uses -- NOT is_admin_user(), which nearly everyone passes.
drop policy if exists product_cost_decisions_insert on public.product_cost_decisions;
create policy product_cost_decisions_insert on public.product_cost_decisions
  for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and public.po_costing_can_write()
  );

drop policy if exists product_cost_pushes_select on public.product_cost_pushes;
create policy product_cost_pushes_select on public.product_cost_pushes
  for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists product_cost_pushes_insert on public.product_cost_pushes;
create policy product_cost_pushes_insert on public.product_cost_pushes
  for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and public.po_costing_can_write()
  );

-- A person may cancel their workspace's own queued push; nothing else about a
-- push row is client-writable, and the delivery states are the worker's.
drop policy if exists product_cost_pushes_cancel on public.product_cost_pushes;
create policy product_cost_pushes_cancel on public.product_cost_pushes
  for update to authenticated
  using (
    company_entity_id = public.active_company_id()
    and public.po_costing_can_write()
    and state in ('queued','blocked_scope')
  )
  with check (
    company_entity_id = public.active_company_id()
    and state = 'cancelled'
  );

revoke all on public.product_cost_decisions from anon;
revoke all on public.product_cost_pushes    from anon;
grant select, insert on public.product_cost_decisions to authenticated;
grant select, insert, update on public.product_cost_pushes to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The four candidates, and the cost of record
-- ---------------------------------------------------------------------------

-- Latest PO line per SKU, with its costing line. landed_unit and fob_unit are
-- kept apart: where no freight, duty or misc has been allocated, the landed
-- number IS the factory price, and freight_included says so rather than
-- letting the page call it landed.
create or replace view public.v_product_cost_po as
select distinct on (pl.company_entity_id, pl.sku_snapshot)
  pl.company_entity_id,
  pl.sku_snapshot                                              as sku,
  nullif(pcl.landed_unit, 0)                                   as landed_unit,
  coalesce(nullif(pcl.fob_unit, 0), nullif(pl.unit_cost, 0))   as fob_unit,
  (coalesce(pcl.freight_alloc, 0) + coalesce(pcl.duty_alloc, 0)
     + coalesce(pcl.misc_alloc, 0)) > 0                        as freight_included,
  ph.po_name                                                   as po_name,
  ph.order_date                                                as po_order_date,
  pl.created_at                                                as line_created_at
from public.po_lines pl
join public.po_headers ph on ph.id = pl.po_header_id
left join public.po_costing_lines pcl on pcl.po_line_id = pl.id
where pl.sku_snapshot is not null
  and btrim(pl.sku_snapshot) <> ''
order by pl.company_entity_id, pl.sku_snapshot, pl.created_at desc;

alter view public.v_product_cost_po set (security_invoker = true);

-- Shopify's own cost. A SKU can exist in more than one shop; the most recently
-- read row wins, and the shop it came from is carried so the rail can say so.
create or replace view public.v_product_cost_shopify as
select distinct on (s.company_entity_id, s.sku)
  s.company_entity_id,
  s.sku,
  s.unit_cost          as shopify_unit,
  s.unit_cost_currency as shopify_currency,
  s.unit_cost_seen_at  as shopify_seen_at,
  s.shop_domain        as shopify_shop_domain
from public.shopify_product_skus s
where s.sku is not null
  and btrim(s.sku) <> ''
  and s.unit_cost is not null
order by s.company_entity_id, s.sku, s.unit_cost_seen_at desc nulls last;

alter view public.v_product_cost_shopify set (security_invoker = true);

-- The cost of record. One row per SKU SILO knows a cost or a sale for.
create or replace view public.v_product_cost as
with skus as (
  select company_entity_id, sku from public.v_product_cost_po
  union
  select company_entity_id, sku from public.v_product_cost_shopify
  union
  select company_entity_id, sku from public.products_master
    where sku is not null and btrim(sku) <> '' and unit_cost is not null and unit_cost > 0
  union
  select company_entity_id, sku from public.product_cost_decisions
),
candidates as (
  select
    k.company_entity_id,
    k.sku,
    po.landed_unit,
    po.fob_unit,
    coalesce(po.freight_included, false)        as freight_included,
    po.po_name,
    po.po_order_date,
    sh.shopify_unit,
    sh.shopify_currency,
    sh.shopify_seen_at,
    sh.shopify_shop_domain,
    nullif(pm.unit_cost, 0)                     as silo_unit,
    d.cost_source                               as decided_source,
    d.unit_cost                                 as decided_unit,
    d.decided_at,
    d.decided_by,
    d.seen_landed, d.seen_fob, d.seen_shopify, d.seen_silo,
    coalesce(cs.product_cost_priority, public.product_cost_default_priority()) as priority,
    coalesce(cs.product_cost_tolerance_pct, 2)    as tol_pct,
    coalesce(cs.product_cost_tolerance_abs, 0.25) as tol_abs
  from skus k
  left join public.v_product_cost_po po
    on po.company_entity_id = k.company_entity_id and po.sku = k.sku
  left join public.v_product_cost_shopify sh
    on sh.company_entity_id = k.company_entity_id and sh.sku = k.sku
  left join public.products_master pm
    on pm.company_entity_id = k.company_entity_id and pm.sku = k.sku
  left join lateral (
    select dd.* from public.product_cost_decisions dd
    where dd.company_entity_id = k.company_entity_id and dd.sku = k.sku
    order by dd.decided_at desc, dd.created_at desc
    limit 1
  ) d on true
  left join public.company_settings cs
    on cs.company_entity_id = k.company_entity_id
),
resolved as (
  select
    c.*,
    -- First source in the workspace's own order that actually has a number.
    (
      select p
      from unnest(c.priority) with ordinality as t(p, ord)
      where (case t.p
               when 'landed'  then c.landed_unit
               when 'fob'     then c.fob_unit
               when 'shopify' then c.shopify_unit
               when 'silo'    then c.silo_unit
             end) is not null
      order by t.ord
      limit 1
    ) as auto_source,
    (select count(*) from (values (c.landed_unit), (c.fob_unit), (c.shopify_unit), (c.silo_unit)) v(x)
       where v.x is not null)                                        as candidate_count,
    (select max(v.x) from (values (c.landed_unit), (c.fob_unit), (c.shopify_unit), (c.silo_unit)) v(x)) as candidate_max,
    (select min(v.x) from (values (c.landed_unit), (c.fob_unit), (c.shopify_unit), (c.silo_unit)) v(x)) as candidate_min
  from candidates c
)
select
  r.company_entity_id,
  r.sku,
  r.landed_unit,
  r.fob_unit,
  r.shopify_unit,
  r.silo_unit,
  r.freight_included,
  r.po_name,
  r.po_order_date,
  r.shopify_currency,
  r.shopify_seen_at,
  r.shopify_shop_domain,
  r.decided_source,
  r.decided_unit,
  r.decided_at,
  r.decided_by,
  r.priority,
  -- A pick wins; otherwise the workspace's order; otherwise there is no cost.
  case when r.decided_source is not null then r.decided_source else r.auto_source end as cost_source,
  case
    when r.decided_source is not null then r.decided_unit
    else (case r.auto_source
            when 'landed'  then r.landed_unit
            when 'fob'     then r.fob_unit
            when 'shopify' then r.shopify_unit
            when 'silo'    then r.silo_unit
          end)
  end                                                                as cost_unit,
  (r.decided_source is not null)                                     as cost_is_chosen,
  case
    when r.candidate_count = 0 then 'none'
    when r.candidate_count = 1 then 'single'
    when (r.candidate_max - r.candidate_min)
           <= greatest(r.tol_abs, r.candidate_max * r.tol_pct / 100) then 'agree'
    else 'disagree'
  end                                                                as agreement,
  -- A pick goes stale rather than going quiet: if a candidate has moved past
  -- tolerance since the pick was made, the row asks to be looked at again.
  (
    r.decided_source is not null
    and (
         abs(coalesce(r.landed_unit, 0)  - coalesce(r.seen_landed, 0))
           > greatest(r.tol_abs, coalesce(r.landed_unit, 0)  * r.tol_pct / 100)
      or abs(coalesce(r.fob_unit, 0)     - coalesce(r.seen_fob, 0))
           > greatest(r.tol_abs, coalesce(r.fob_unit, 0)     * r.tol_pct / 100)
      or abs(coalesce(r.shopify_unit, 0) - coalesce(r.seen_shopify, 0))
           > greatest(r.tol_abs, coalesce(r.shopify_unit, 0) * r.tol_pct / 100)
      or abs(coalesce(r.silo_unit, 0)    - coalesce(r.seen_silo, 0))
           > greatest(r.tol_abs, coalesce(r.silo_unit, 0)    * r.tol_pct / 100)
    )
  )                                                                  as decision_stale
from resolved r;

alter view public.v_product_cost set (security_invoker = true);

comment on view public.v_product_cost is
  'The cost of record per (company, sku): a person''s pick, else the workspace''s priority order over landed / fob / shopify / silo, else no cost. Never imputed.';

revoke all on public.v_product_cost_po      from anon;
revoke all on public.v_product_cost_shopify from anon;
revoke all on public.v_product_cost         from anon;
grant select on public.v_product_cost_po      to authenticated;
grant select on public.v_product_cost_shopify to authenticated;
grant select on public.v_product_cost         to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Margin
-- ---------------------------------------------------------------------------
--
-- Revenue is sales_by_day.total_net_sales -- already net of discounts and
-- refunds, already multi-source, already what SILO's other sales reports read.
-- COGS is units x the cost of record. This is NOT ledger COGS: there is no
-- cost layer per receipt yet, so it is the current cost of record applied to
-- units sold, which is what the page says under the table.
--
-- Both functions are SECURITY INVOKER, so RLS on sales_by_day and the cost
-- tables is what scopes them. They are STABLE so PostgREST runs them read-only.

create or replace function public.product_margin_rows(
  p_from         date,
  p_to           date,
  p_filter       text    default 'all',
  p_search       text    default null,
  p_sort         text    default 'net_sales',
  p_limit        int     default 200,
  p_offset       int     default 0,
  p_shop_domains text[]  default null
)
returns table (
  sku              text,
  product_title    text,
  units            numeric,
  net_sales        numeric,
  cost_unit        numeric,
  cost_source      text,
  cost_is_chosen   boolean,
  landed_unit      numeric,
  fob_unit         numeric,
  shopify_unit     numeric,
  silo_unit        numeric,
  freight_included boolean,
  agreement        text,
  decision_stale   boolean,
  decided_at       timestamptz,
  cogs             numeric,
  margin           numeric,
  margin_pct       numeric
)
language sql
stable
set search_path = public
as $$
  with sold as (
    select s.sku,
           sum(s.total_quantity_sold)::numeric as units,
           sum(s.total_net_sales)::numeric     as net_sales
    from public.sales_by_day s
    where s.day_date between p_from and p_to
      -- RLS already scopes this table, and the filter is here ANYWAY: the
      -- company key belongs in every join and filter of a cross-company
      -- table, so a future definer caller, or a read through the integration
      -- grant, cannot quietly total two tenants together.
      and s.company_entity_id = (select public.active_company_id())
      and s.sku is not null
      and btrim(s.sku) <> ''
      and (p_shop_domains is null or s.shop_domain = any (p_shop_domains))
    group by s.sku
  ),
  joined as (
    select
      sold.sku,
      coalesce(pm.product_title, sold.sku)                      as product_title,
      sold.units,
      sold.net_sales,
      c.cost_unit,
      coalesce(c.cost_source, 'none')                           as cost_source,
      coalesce(c.cost_is_chosen, false)                         as cost_is_chosen,
      c.landed_unit, c.fob_unit, c.shopify_unit, c.silo_unit,
      coalesce(c.freight_included, false)                       as freight_included,
      coalesce(c.agreement, 'none')                             as agreement,
      coalesce(c.decision_stale, false)                         as decision_stale,
      c.decided_at,
      case when c.cost_unit is null then null else sold.units * c.cost_unit end as cogs,
      case when c.cost_unit is null then null
           else sold.net_sales - sold.units * c.cost_unit end                   as margin,
      case when c.cost_unit is null or sold.net_sales = 0 then null
           else (sold.net_sales - sold.units * c.cost_unit) / sold.net_sales * 100 end as margin_pct
    from sold
    left join public.v_product_cost c
      on c.sku = sold.sku and c.company_entity_id = (select public.active_company_id())
    left join public.products_master pm
      on pm.sku = sold.sku and pm.company_entity_id = (select public.active_company_id())
  )
  select j.sku, j.product_title, j.units, j.net_sales, j.cost_unit, j.cost_source,
         j.cost_is_chosen, j.landed_unit, j.fob_unit, j.shopify_unit, j.silo_unit,
         j.freight_included, j.agreement, j.decision_stale, j.decided_at,
         j.cogs, j.margin, j.margin_pct
  from joined j
  where (
          p_filter is null or p_filter = 'all'
          or (p_filter = 'no_cost'   and j.cost_unit is null)
          or (p_filter = 'disagree'  and j.agreement = 'disagree')
          or (p_filter = 'stale'     and j.decision_stale)
          or (p_filter = 'chosen'    and j.cost_is_chosen)
          or (p_filter = 'negative'  and j.margin is not null and j.margin < 0)
        )
    and (
          p_search is null or btrim(p_search) = ''
          or j.sku ilike '%' || btrim(p_search) || '%'
          or j.product_title ilike '%' || btrim(p_search) || '%'
        )
  order by
    case when p_sort = 'margin_pct' then j.margin_pct end desc nulls last,
    case when p_sort = 'margin'     then j.margin     end desc nulls last,
    case when p_sort = 'units'      then j.units      end desc nulls last,
    case when p_sort = 'gap'
         then greatest(coalesce(j.landed_unit, 0), coalesce(j.fob_unit, 0),
                       coalesce(j.shopify_unit, 0), coalesce(j.silo_unit, 0))
            - least(coalesce(j.landed_unit, 1e9), coalesce(j.fob_unit, 1e9),
                    coalesce(j.shopify_unit, 1e9), coalesce(j.silo_unit, 1e9))
         end desc nulls last,
    j.net_sales desc nulls last,
    j.sku
  limit greatest(1, least(coalesce(p_limit, 200), 1000))
  offset greatest(0, coalesce(p_offset, 0));
$$;

create or replace function public.product_margin_summary(
  p_from         date,
  p_to           date,
  p_shop_domains text[] default null
)
returns table (
  skus_sold        bigint,
  net_sales        numeric,
  costed_skus      bigint,
  costed_net_sales numeric,
  cogs             numeric,
  margin           numeric,
  margin_pct       numeric,
  costed_pct       numeric,
  no_cost_skus     bigint,
  disagree_skus    bigint,
  stale_skus       bigint,
  chosen_skus      bigint,
  negative_skus    bigint
)
language sql
stable
set search_path = public
as $$
  with sold as (
    select s.sku,
           sum(s.total_quantity_sold)::numeric as units,
           sum(s.total_net_sales)::numeric     as net_sales
    from public.sales_by_day s
    where s.day_date between p_from and p_to
      -- RLS already scopes this table, and the filter is here ANYWAY: the
      -- company key belongs in every join and filter of a cross-company
      -- table, so a future definer caller, or a read through the integration
      -- grant, cannot quietly total two tenants together.
      and s.company_entity_id = (select public.active_company_id())
      and s.sku is not null
      and btrim(s.sku) <> ''
      and (p_shop_domains is null or s.shop_domain = any (p_shop_domains))
    group by s.sku
  ),
  joined as (
    select sold.sku, sold.units, sold.net_sales,
           c.cost_unit,
           coalesce(c.cost_is_chosen, false) as cost_is_chosen,
           coalesce(c.agreement, 'none')     as agreement,
           coalesce(c.decision_stale, false) as decision_stale,
           case when c.cost_unit is null then null else sold.units * c.cost_unit end as cogs
    from sold
    left join public.v_product_cost c
      on c.sku = sold.sku and c.company_entity_id = (select public.active_company_id())
  )
  select
    count(*)::bigint                                                      as skus_sold,
    coalesce(sum(j.net_sales), 0)                                         as net_sales,
    count(*) filter (where j.cost_unit is not null)::bigint               as costed_skus,
    coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)  as costed_net_sales,
    coalesce(sum(j.cogs), 0)                                              as cogs,
    coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)
      - coalesce(sum(j.cogs), 0)                                          as margin,
    case when coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0) = 0 then null
         else (coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)
                 - coalesce(sum(j.cogs), 0))
              / sum(j.net_sales) filter (where j.cost_unit is not null) * 100 end as margin_pct,
    case when coalesce(sum(j.net_sales), 0) = 0 then null
         else coalesce(sum(j.net_sales) filter (where j.cost_unit is not null), 0)
              / sum(j.net_sales) * 100 end                                as costed_pct,
    count(*) filter (where j.cost_unit is null)::bigint                   as no_cost_skus,
    count(*) filter (where j.agreement = 'disagree')::bigint              as disagree_skus,
    count(*) filter (where j.decision_stale)::bigint                      as stale_skus,
    count(*) filter (where j.cost_is_chosen)::bigint                      as chosen_skus,
    count(*) filter (where j.cost_unit is not null
                       and j.net_sales - j.cogs < 0)::bigint              as negative_skus
  from joined j;
$$;

-- The stores that actually sold in the period, for the page's store filter.
-- Read from the sales themselves, not from shopify_connections, whose columns
-- are admin-gated: a buyer must be able to filter the list they can see.
create or replace function public.product_margin_shops(p_from date, p_to date)
returns table (shop_domain text, net_sales numeric)
language sql
stable
set search_path = public
as $$
  select s.shop_domain, sum(s.total_net_sales)::numeric
  from public.sales_by_day s
  where s.day_date between p_from and p_to
    and s.company_entity_id = (select public.active_company_id())
    and s.shop_domain is not null
  group by s.shop_domain
  order by 2 desc nulls last;
$$;

revoke all on function public.product_margin_shops(date, date) from public, anon;
grant execute on function public.product_margin_shops(date, date) to authenticated;

revoke all on function public.product_margin_rows(date, date, text, text, text, int, int, text[]) from public, anon;
revoke all on function public.product_margin_summary(date, date, text[]) from public, anon;
grant execute on function public.product_margin_rows(date, date, text, text, text, int, int, text[]) to authenticated;
grant execute on function public.product_margin_summary(date, date, text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Recording a pick
-- ---------------------------------------------------------------------------
--
-- One call, so the pick and its optional push cannot half-happen: the pick is
-- written with the candidate amounts it was made against, and the push is
-- queued only when the caller asked for one. Nothing here talks to Shopify --
-- the app has no write_inventory scope yet, so the push is recorded as
-- blocked_scope with that reason and drains when the scope arrives.

create or replace function public.set_product_cost(
  p_sku    text,
  p_source text,
  p_unit   numeric default null,
  p_push   boolean default false,
  p_note   text    default null
)
returns public.product_cost_decisions
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_co   uuid := public.active_company_id();
  v_cost public.v_product_cost%rowtype;
  v_unit numeric;
  v_row  public.product_cost_decisions;
begin
  if v_co is null then
    raise exception 'no active company';
  end if;
  if p_sku is null or btrim(p_sku) = '' then
    raise exception 'sku is required';
  end if;
  if p_source is null or p_source not in ('landed','fob','shopify','silo','manual') then
    raise exception 'unknown cost source: %', coalesce(p_source, '(null)');
  end if;

  select * into v_cost
  from public.v_product_cost c
  where c.company_entity_id = v_co and c.sku = p_sku;

  v_unit := case p_source
              when 'landed'  then v_cost.landed_unit
              when 'fob'     then v_cost.fob_unit
              when 'shopify' then v_cost.shopify_unit
              when 'silo'    then v_cost.silo_unit
              when 'manual'  then p_unit
            end;

  if v_unit is null then
    raise exception 'no % cost to choose for %', p_source, p_sku;
  end if;

  -- The insert is the permission check: product_cost_decisions_insert carries
  -- po_costing_can_write(), so there is no second copy of that gate here.
  insert into public.product_cost_decisions (
    company_entity_id, sku, cost_source, unit_cost,
    seen_landed, seen_fob, seen_shopify, seen_silo, note, decided_by
  ) values (
    v_co, p_sku, p_source, v_unit,
    v_cost.landed_unit, v_cost.fob_unit, v_cost.shopify_unit, v_cost.silo_unit,
    nullif(btrim(coalesce(p_note, '')), ''), auth.uid()
  )
  returning * into v_row;

  if coalesce(p_push, false) then
    insert into public.product_cost_pushes (
      company_entity_id, sku, unit_cost, decision_id, state, reason, requested_by
    ) values (
      v_co, p_sku, v_unit, v_row.id, 'blocked_scope',
      'Shopify app has no write_inventory scope yet', auth.uid()
    );
  end if;

  return v_row;
end;
$$;

revoke all on function public.set_product_cost(text, text, numeric, boolean, text) from public, anon;
grant execute on function public.set_product_cost(text, text, numeric, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Company stamp backstop
-- ---------------------------------------------------------------------------

select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's schema map, so margin is askable the day this lands.
select public.refresh_chat_schema_catalog();
