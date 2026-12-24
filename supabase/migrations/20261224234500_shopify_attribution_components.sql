-- Shopify's own gross sales, discounts and returns beside the published net ledger, and
-- a comparison of each against SILO. Comparison only: no sales figure reads either one,
-- and shopify_attribution_days is not touched.

create table if not exists public.shopify_attribution_components (
  company_entity_id  uuid not null references public.entities(id),
  connection_id      uuid not null references public.shopify_connections(id) on delete cascade,
  day                date not null,
  gross_cents        bigint,
  discounts_cents    bigint,
  returns_cents      bigint,
  net_cents          bigint,
  orders             jsonb check (orders is null or jsonb_typeof(orders) = 'array'),
  collected_at       timestamptz,
  attempted_at       timestamptz not null,
  unavailable_reason text,
  primary key (connection_id, day),
  check (discounts_cents is null or returns_cents is null or gross_cents is null
         or gross_cents - discounts_cents - returns_cents = net_cents)
);
create index if not exists shopify_attribution_components_company_day
  on public.shopify_attribution_components (company_entity_id, day);

comment on table public.shopify_attribution_components is
  'Shopify''s own gross sales, discounts and returns per order per store-local day, in cents, kept only to compare with SILO. Discounts and returns are positive when they reduce sales. NULL means Shopify did not give the figure, never zero. Not a sales source: use sales_by_day. Read it through shopify_attribution_component_check().';
comment on column public.shopify_attribution_components.collected_at is
  'When the figures here were read. attempted_at is the last try, which may have failed: see unavailable_reason.';

alter table public.shopify_attribution_components enable row level security;
revoke all on public.shopify_attribution_components from anon, authenticated;
grant select on public.shopify_attribution_components to authenticated;
grant all on public.shopify_attribution_components to service_role;
drop policy if exists shopify_attribution_components_read on public.shopify_attribution_components;
create policy shopify_attribution_components_read on public.shopify_attribution_components
  for select to authenticated using (company_entity_id = (select public.active_company_id()));

-- One row per metric, so a matching net can never hide a gross and a discount that
-- differ by the same amount.
--
-- Dates. Shopify dates a sale by its processed day and an edit or return by the day it
-- happened. SILO dates a sale by the day it was created and a return by the day it was
-- processed. So a `day` row can differ only in timing, and an `order` row compares the
-- whole order instead: Shopify summed over the days asked for against SILO's order. That
-- is only fair when those days hold the order's whole life, so an order that began
-- before them, or changed after them, is unavailable rather than different.
create or replace function public.shopify_attribution_component_check(
  p_connection uuid, p_start date, p_end date
) returns table (
  level text, day date, order_id text, order_number text, metric text,
  shopify_cents bigint, silo_cents bigint, difference_cents bigint, status text, reason text
) language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 30 then
    raise exception 'Ask for 1 to 31 days';
  end if;
  return query
  with conn as materialized (
    select c.id, c.company_entity_id as co, c.shop_domain as shop
      from public.shopify_connections c where c.id = p_connection
  ), ledger as materialized (
    select l.day, l.net_cents, l.shop_timezone, l.ledger
      from public.shopify_attribution_days l join conn on conn.id = l.connection_id
     where l.day between p_start and p_end
  ), parts as materialized (
    -- Parts count only while they still describe the published day.
    select k.day, k.gross_cents, k.discounts_cents, k.returns_cents, k.net_cents, k.orders
      from public.shopify_attribution_components k join ledger l on l.day = k.day and l.net_cents = k.net_cents
     where k.connection_id = p_connection and k.collected_at is not null
  ), why as (
    select g.d::date as day,
           case when l.day is null then 'shopify_day_not_collected'
                when k.collected_at is not null and k.net_cents is distinct from l.net_cents then 'day_changed_since_collected'
                else coalesce(k.unavailable_reason, 'parts_not_collected') end as reason
      from generate_series(p_start::timestamp, p_end::timestamp, interval '1 day') g(d)
      left join ledger l on l.day = g.d::date
      left join public.shopify_attribution_components k on k.connection_id = p_connection and k.day = g.d::date
  ), silo_day as (
    select s.day_date as day,
           round(sum(s.total_gross_sales) * 100)::bigint as gross,
           round(sum(s.total_discounts) * 100)::bigint as discounts,
           round(sum(s.total_refunds) * 100)::bigint as returns,
           round(sum(s.total_net_sales) * 100)::bigint as net
      from public.sales_by_day s join conn on s.company_entity_id = conn.co and s.shop_domain = conn.shop
     where s.source = 'shopify_api' and s.day_date between p_start and p_end
     group by s.day_date
  ), day_rows as (
    select 'day'::text as level, w.day, null::text as order_id, null::text as order_number, m.metric,
           m.shopify, m.silo, case when m.shopify is null then w.reason when m.silo is null then 'silo_day_missing' end as reason
      from why w
      left join ledger l on l.day = w.day
      left join parts p on p.day = w.day
      left join silo_day s on s.day = w.day
      cross join lateral (values
        ('gross', p.gross_cents, s.gross), ('discounts', p.discounts_cents, s.discounts),
        ('returns', p.returns_cents, s.returns), ('net', l.net_cents, s.net)) m(metric, shopify, silo)
  ), shop_net as materialized (
    select x.order_id, sum(x.net_cents)::bigint as net
      from ledger l cross join lateral jsonb_to_recordset(l.ledger) x(order_id text, net_cents bigint)
     group by x.order_id
  ), shop_parts as materialized (
    -- A sum over days is a figure only when every one of those days gave it.
    select x.order_id,
           case when count(x.gross_cents) = count(*) then sum(x.gross_cents) end::bigint as gross,
           case when count(x.discounts_cents) = count(*) then sum(x.discounts_cents) end::bigint as discounts,
           case when count(x.returns_cents) = count(*) then sum(x.returns_cents) end::bigint as returns
      from parts p cross join lateral jsonb_to_recordset(p.orders)
        x(order_id text, gross_cents bigint, discounts_cents bigint, returns_cents bigint)
     group by x.order_id
  ), zone as (select max(l.shop_timezone) as tz from ledger l),
  orders as materialized (
    select n.order_id, o.order_number, n.net as shop_net, sp.gross, sp.discounts, sp.returns, o.refunded_subtotal,
           conn.co, conn.shop, o.order_id is not null as in_silo,
           least((o.shopify_created_at at time zone zone.tz)::date, (o.shopify_processed_at at time zone zone.tz)::date) as first_day,
           (greatest(o.shopify_updated_at, o.shopify_created_at) at time zone zone.tz)::date as last_day
      from shop_net n cross join conn cross join zone
      left join shop_parts sp on sp.order_id = n.order_id
      left join public.shopify_orders o
        on o.company_entity_id = conn.co and o.shop_domain = conn.shop and o.order_id = n.order_id
  ), lines as materialized (
    select o.order_id, bool_or(coalesce(li.gift_card, false)) as gift,
           round(sum(case when coalesce(li.gift_card, false) then 0 else li.price * li.quantity end) * 100)::bigint as gross,
           round(sum(case when coalesce(li.gift_card, false) then 0 else li.discount_allocated end) * 100)::bigint as discounts
      from orders o join public.shopify_order_lines li
        on li.company_entity_id = o.co and li.shop_domain = o.shop and li.order_id = o.order_id
     group by o.order_id
  ), judged as (
    select o.order_id, o.order_number, o.first_day, o.shop_net, o.gross as s_gross, o.discounts as s_discounts, o.returns as s_returns,
           li.gross, li.discounts,
           -- SILO's per-order refund includes gift cards, which sales leave out.
           case when not (coalesce(li.gift, false) and coalesce(o.refunded_subtotal, 0) <> 0)
                then round(o.refunded_subtotal * 100)::bigint end as returns,
           case when not o.in_silo then 'order_not_in_silo'
                when o.first_day < p_start then 'order_began_before_range'
                when o.last_day > p_end then 'order_changed_after_range'
                when exists (select 1 from why w where w.day between o.first_day and p_end
                              and not exists (select 1 from ledger l where l.day = w.day)) then 'shopify_day_not_collected'
           end as unfair,
           exists (select 1 from why w where w.day between o.first_day and p_end
                    and not exists (select 1 from parts p where p.day = w.day)) as parts_short
      from orders o left join lines li on li.order_id = o.order_id
  ), order_rows as (
    select 'order'::text as level, j.first_day as day, j.order_id, j.order_number, m.metric, m.shopify, m.silo,
           case when j.unfair is not null then j.unfair
                when m.metric <> 'net' and j.parts_short then 'parts_not_collected'
                when m.shopify is null then 'metric_missing'
                when m.silo is null then 'silo_figure_missing' end as reason
      from judged j
      cross join lateral (values
        ('gross', j.s_gross, j.gross), ('discounts', j.s_discounts, j.discounts), ('returns', j.s_returns, j.returns),
        ('net', j.shop_net, j.gross - j.discounts - j.returns)) m(metric, shopify, silo)
  )
  select r.level, r.day, r.order_id, r.order_number, r.metric, r.shopify, r.silo,
         case when r.reason is null then r.silo - r.shopify end,
         case when r.reason is not null then 'unavailable' when r.silo = r.shopify then 'match' else 'differs' end,
         r.reason
    from (select * from day_rows union all select * from order_rows) r
   order by r.level, r.day, r.order_id, array_position(array['gross', 'discounts', 'returns', 'net'], r.metric);
end $$;
comment on function public.shopify_attribution_component_check(uuid, date, date) is
  'Compares Shopify''s own gross, discounts, returns and net with SILO''s, one row per metric, per day and per order, in cents (difference = SILO minus Shopify). Up to 31 days. unavailable is not a match and not a difference; reason says why.';
revoke all on function public.shopify_attribution_component_check(uuid, date, date) from public, anon;
grant execute on function public.shopify_attribution_component_check(uuid, date, date) to authenticated, service_role;

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();
