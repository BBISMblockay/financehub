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
  -- The published day these figures describe: shopify_attribution_days.extracted_at.
  ledger_extracted_at timestamptz,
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

-- Saves one attempt. A failed attempt (p_parts null) records only itself, so figures
-- collected earlier stay, still tied to the day they described. Nothing is saved for a day
-- that has since been published again: that publish brings its own attempt.
create or replace function public.save_shopify_attribution_components(
  p_connection uuid, p_day date, p_extracted timestamptz, p_parts jsonb, p_reason text
) returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
declare co uuid;
begin
  select l.company_entity_id into co from public.shopify_attribution_days l
   where l.connection_id = p_connection and l.day = p_day and l.extracted_at = p_extracted for share;
  if co is null then return false; end if;
  insert into public.shopify_attribution_components as k
    (company_entity_id, connection_id, day, gross_cents, discounts_cents, returns_cents, net_cents, orders,
     ledger_extracted_at, collected_at, attempted_at, unavailable_reason)
  values (co, p_connection, p_day, (p_parts->>'gross_cents')::bigint, (p_parts->>'discounts_cents')::bigint,
     (p_parts->>'returns_cents')::bigint, (p_parts->>'net_cents')::bigint, p_parts->'orders',
     case when p_parts is not null then p_extracted end, case when p_parts is not null then now() end, now(), p_reason)
  on conflict (connection_id, day) do update set
    company_entity_id = excluded.company_entity_id, attempted_at = excluded.attempted_at, unavailable_reason = excluded.unavailable_reason,
    gross_cents = case when p_parts is null then k.gross_cents else excluded.gross_cents end,
    discounts_cents = case when p_parts is null then k.discounts_cents else excluded.discounts_cents end,
    returns_cents = case when p_parts is null then k.returns_cents else excluded.returns_cents end,
    net_cents = case when p_parts is null then k.net_cents else excluded.net_cents end,
    orders = case when p_parts is null then k.orders else excluded.orders end,
    ledger_extracted_at = case when p_parts is null then k.ledger_extracted_at else excluded.ledger_extracted_at end,
    collected_at = case when p_parts is null then k.collected_at else excluded.collected_at end;
  return true;
end $$;
revoke all on function public.save_shopify_attribution_components(uuid, date, timestamptz, jsonb, text) from public, anon, authenticated;
grant execute on function public.save_shopify_attribution_components(uuid, date, timestamptz, jsonb, text) to service_role;

-- One row per metric, so a matching net can never hide a gross and a discount that
-- differ by the same amount.
--
-- Dates. Shopify dates a sale by its processed day and an edit or return by the day it
-- happened. SILO dates a sale by the day it was created and a return by the day it was
-- processed. So a `day` row can differ only in timing, and an `order` row compares the
-- whole order instead: Shopify summed over the days asked for against SILO's order. That
-- is only fair when those days hold the order's whole life, so an order that began
-- before them, or changed after them, is unavailable rather than different.
--
-- An order's returns are the refund rows sales_by_day itself carries for it, so the order
-- and the day use one definition: refund adjustments count, gift cards do not. Those rows
-- name no order, but each row_hash is made from its order id (buildRefundRow in
-- scripts/lib/shopify-sync-core.mjs), so the owner is the order whose id gives that hash.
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
    select l.day, l.net_cents, l.extracted_at, l.shop_timezone, l.ledger
      from public.shopify_attribution_days l join conn on conn.id = l.connection_id
     where l.day between p_start and p_end
  ), parts as materialized (
    -- Parts count only for the very publish they were read with: an unchanged total can
    -- still hide orders that moved.
    select k.day, k.gross_cents, k.discounts_cents, k.returns_cents, k.net_cents, k.orders
      from public.shopify_attribution_components k join ledger l on l.day = k.day and l.extracted_at = k.ledger_extracted_at
     where k.connection_id = p_connection
  ), why as (
    select g.d::date as day,
           case when l.day is null then 'shopify_day_not_collected'
                when k.collected_at is not null and k.ledger_extracted_at is distinct from l.extracted_at
                  then case when k.attempted_at > l.extracted_at and k.unavailable_reason is not null then k.unavailable_reason else 'day_changed_since_collected' end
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
  ), shop_rows as materialized (
    select l.day, x.order_id, x.net_cents
      from ledger l cross join lateral jsonb_to_recordset(l.ledger) x(order_id text, net_cents bigint)
  ), shop_net as materialized (
    select x.order_id, sum(x.net_cents)::bigint as net from shop_rows x group by x.order_id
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
  ids as materialized (
    select n.order_id from shop_net n
    union
    select o.order_id from public.shopify_orders o join conn on o.company_entity_id = conn.co and o.shop_domain = conn.shop cross join zone
     where o.shopify_created_at >= p_start::timestamp at time zone zone.tz and o.shopify_created_at < (p_end + 1)::timestamp at time zone zone.tz
  ), orders as materialized (
    select i.order_id, o.order_number, n.order_id is not null as in_shopify, n.net as shop_net, sp.gross, sp.discounts, sp.returns,
           o.refunded_subtotal, conn.co, conn.shop, o.order_id is not null as in_silo,
           o.financial_status is distinct from 'paid' or o.refunded_subtotal is distinct from 0 as likely_refunded,
           least((o.shopify_created_at at time zone zone.tz)::date, (o.shopify_processed_at at time zone zone.tz)::date) as first_day,
           (greatest(o.shopify_updated_at, o.shopify_created_at) at time zone zone.tz)::date as last_day
      from ids i cross join conn cross join zone
      left join shop_net n on n.order_id = i.order_id
      left join shop_parts sp on sp.order_id = i.order_id
      left join public.shopify_orders o
        on o.company_entity_id = conn.co and o.shop_domain = conn.shop and o.order_id = i.order_id
  ), refund_rows as materialized (
    select s.day_date as day, s.row_hash, s.total_refunds,
           s.company_entity_id::text || '|' || coalesce(s.location_tag, '') || '|' || to_char(s.day_date, 'YYYY-MM-DD') || '|' || coalesce(s.sku, '')
             || '|' || coalesce(s.product_name, '') || '|' || coalesce(s.shop_domain, '') || '|' as head
      from public.sales_by_day s join conn on s.company_entity_id = conn.co and s.shop_domain = conn.shop
     where s.source = 'shopify_api' and s.day_date between p_start and p_end and s.total_orders = 0 and s.total_refunds <> 0
  ), refunded as materialized (
    select x.day, x.order_id from shop_rows x join orders o on o.order_id = x.order_id where o.likely_refunded
  ), refund_owner as materialized (
    -- First the refunded orders Shopify lists that day, which is nearly every row.
    select r.row_hash, r.total_refunds, o.order_id
      from refund_rows r join refunded o on o.day = r.day
     where encode(sha256(convert_to(r.head || o.order_id || '|refund|shopify_api', 'UTF8')), 'hex') = r.row_hash
  ), refund_left as materialized (
    select r.* from refund_rows r where not exists (select 1 from refund_owner w where w.row_hash = r.row_hash)
  ), refund_rest as materialized (
    -- Then any other order that existed that day, for the few rows left.
    select r.row_hash, r.total_refunds, o.order_id
      from refund_left r join orders o on r.day between o.first_day and o.last_day
     where encode(sha256(convert_to(r.head || o.order_id || '|refund|shopify_api', 'UTF8')), 'hex') = r.row_hash
  ), refund_unowned as materialized (
    select r.* from refund_left r where not exists (select 1 from refund_rest w where w.row_hash = r.row_hash)
  ), older as materialized (
    -- Refunded orders from before the range that Shopify lists nowhere in it. Read only
    -- when a refund is still without an owner.
    select o.order_id, o.order_number, (o.shopify_created_at at time zone zone.tz)::date as first_day,
           (greatest(o.shopify_updated_at, o.shopify_created_at) at time zone zone.tz)::date as last_day
      from public.shopify_orders o join conn on o.company_entity_id = conn.co and o.shop_domain = conn.shop cross join zone
     where exists (select 1 from refund_unowned)
       and o.shopify_created_at < p_start::timestamp at time zone zone.tz
       and o.shopify_updated_at >= p_start::timestamp at time zone zone.tz
       and not exists (select 1 from ids i where i.order_id = o.order_id)
  ), refund_older as (
    select o.order_id, o.order_number, o.first_day, round(sum(r.total_refunds) * 100)::bigint as returns
      from refund_unowned r join older o on r.day between o.first_day and o.last_day
     where encode(sha256(convert_to(r.head || o.order_id || '|refund|shopify_api', 'UTF8')), 'hex') = r.row_hash
     group by o.order_id, o.order_number, o.first_day
  ), refunds as materialized (
    select w.order_id, round(sum(w.total_refunds) * 100)::bigint as returns
      from (select * from refund_owner union all select * from refund_rest) w group by w.order_id
  ), lines as materialized (
    select o.order_id,
           round(sum(case when coalesce(li.gift_card, false) then 0 else li.price * li.quantity end) * 100)::bigint as gross,
           round(sum(case when coalesce(li.gift_card, false) then 0 else li.discount_allocated end) * 100)::bigint as discounts
      from orders o join public.shopify_order_lines li
        on li.company_entity_id = o.co and li.shop_domain = o.shop and li.order_id = o.order_id
     group by o.order_id
  ), judged as (
    select o.order_id, o.order_number, o.first_day, o.shop_net, o.gross as s_gross, o.discounts as s_discounts, o.returns as s_returns,
           li.gross, li.discounts,
           -- No refund row is a measured zero only when Shopify's refunds were read at all.
           case when o.refunded_subtotal is not null then coalesce(rf.returns, 0) end as returns,
           case when not o.in_silo then 'order_not_in_silo'
                when not o.in_shopify then 'order_not_in_shopify_report'
                when o.first_day < p_start then 'order_began_before_range'
                when o.last_day > p_end then 'order_changed_after_range'
                when exists (select 1 from why w where w.day between o.first_day and p_end
                              and not exists (select 1 from ledger l where l.day = w.day)) then 'shopify_day_not_collected'
           end as unfair,
           exists (select 1 from why w where w.day between o.first_day and p_end
                    and not exists (select 1 from parts p where p.day = w.day)) as parts_short
      from orders o left join lines li on li.order_id = o.order_id left join refunds rf on rf.order_id = o.order_id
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
    union all
    select 'order', w.first_day, w.order_id, w.order_number, m.metric, null::bigint, m.silo, 'order_not_in_shopify_report'
      from refund_older w
      cross join lateral (values ('gross', null::bigint), ('discounts', null), ('returns', w.returns), ('net', null)) m(metric, silo)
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
