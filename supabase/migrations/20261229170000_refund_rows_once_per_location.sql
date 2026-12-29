-- 20261229170000: a refund is subtracted once, whichever location it is filed under.
--
-- WHAT WENT WRONG. A Shopify refund is a `sales_by_day` row with
-- `total_orders = 0`. The day swap leaves those rows alone, because the fetch
-- that rebuilds a day may not hold the older order a refund belongs to, and
-- they are refreshed by `row_hash` instead. That hash includes the location tag.
-- So when a company maps or renames a sales location and the order is fetched
-- again, the refund is inserted under the new tag, the old row stays, and net
-- sales are too low by the refund from then on.
--
-- THE FIX has two halves:
--   * `shopify_drop_retagged_refunds()`, which the sync calls after it writes a
--     batch, removes the copies an earlier sync left under another tag.
--   * The copies already there are removed once, below.
--
-- WHAT MAKES THE DELETE SAFE. The rows carry no order id, and two customers can
-- return the same product on the same day, so matching on day, SKU and amount
-- would delete real refunds. `row_hash` was computed WITH the order id. A row is
-- a copy only if its own hash comes back when it is recomputed from its own
-- location tag and the same order that the surviving row's hash proves, and a
-- row is never removed unless every row that replaces it is present.

create or replace function public.shopify_refund_row_hash(
  p_company uuid, p_location_tag text, p_day date, p_sku text,
  p_product_name text, p_shop text, p_order_id text, p_source text
)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
  -- buildRefundRow() in scripts/lib/shopify-sync-core.mjs, part for part.
  -- concat_ws skips a NULL argument, so every part is coalesced to ''.
  select encode(sha256(convert_to(concat_ws('|',
    coalesce(p_company::text, ''), coalesce(p_location_tag, ''), coalesce(p_day::text, ''),
    coalesce(p_sku, ''), coalesce(p_product_name, ''), coalesce(p_shop, ''),
    coalesce(p_order_id, ''), 'refund', coalesce(p_source, '')), 'UTF8')), 'hex')
$$;

revoke all on function public.shopify_refund_row_hash(uuid, text, date, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.shopify_refund_row_hash(uuid, text, date, text, text, text, text, text)
  to service_role;

-- p_refunds: [{ day, sku, product_name, order_id, keep: [row_hash, ...] }].
-- `keep` is every hash the current fetch filed that refund under, because one
-- order can fulfil the same SKU from two locations and both rows then belong.
create or replace function public.shopify_drop_retagged_refunds(
  p_company uuid, p_shop text, p_source text, p_refunds jsonb
)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_dropped integer := 0;
begin
  if p_company is null or coalesce(p_shop, '') = '' or coalesce(p_source, '') = '' then
    raise exception 'shopify_drop_retagged_refunds: a company, a shop and a source are all required';
  end if;

  -- The day swap's lock, and for its reason. Two runs that disagree about the
  -- tag would otherwise each see the other's row present and delete it, and the
  -- refund would be gone. Behind the lock the second run's snapshot is taken
  -- after the first commits, finds its own row gone, and removes nothing.
  -- EVERY row of the current set must be there, not one of them: for a refund
  -- split over two locations, runs that agree on one and disagree on the other
  -- would each delete the other's half on the strength of the shared one.
  perform pg_advisory_xact_lock(
    hashtextextended(p_company::text || '|' || p_shop || '|' || p_source, 0)
  );

  delete from public.sales_by_day d
   using jsonb_to_recordset(coalesce(p_refunds, '[]'::jsonb))
           as i(day date, sku text, product_name text, order_id text, keep text[])
   where d.company_entity_id = p_company
     and d.day_date = i.day
     and d.shop_domain = p_shop
     and d.source = p_source
     and d.total_orders = 0
     and coalesce(d.sku, '') = coalesce(i.sku, '')
     and coalesce(d.product_name, '') = coalesce(i.product_name, '')
     and coalesce(i.order_id, '') <> ''
     and not (d.row_hash = any (i.keep))
     and d.row_hash = public.shopify_refund_row_hash(
           d.company_entity_id, d.location_tag, d.day_date, d.sku,
           d.product_name, d.shop_domain, i.order_id, d.source)
     and cardinality(i.keep) > 0
     and not exists (
           select 1 from unnest(i.keep) as want(row_hash)
            where not exists (
                    select 1 from public.sales_by_day k
                     where k.row_hash = want.row_hash
                       and k.company_entity_id = p_company
                       and k.shop_domain = p_shop
                       and k.source = p_source
                       and k.total_orders = 0));
  get diagnostics v_dropped = row_count;
  return v_dropped;
end;
$$;

revoke all on function public.shopify_drop_retagged_refunds(uuid, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.shopify_drop_retagged_refunds(uuid, text, text, jsonb)
  to service_role;

-- THE COPIES ALREADY THERE, for every company. A newer row does not by itself
-- prove an older one obsolete: a sync that died between two batches leaves the
-- halves of a split refund with different stamps, and no stored refund total
-- carries a stamp of its own to settle it. The older row has to have been the
-- WHOLE refund, which is certain when all of this holds:
--   * it carries the store's own label (storeNameLocation() in the sync core),
--     used only when none of the order's locations is mapped, so that fetch
--     filed the entire order under it;
--   * it was written before any location was mapped to that label;
--   * its day was already over, so no later refund can join it;
--   * the newer rows of the same order, day and product add up to exactly it.
-- Anything else is left for the sync, which knows the current locations.
do $$
declare
  v_dropped integer := 0;
begin
  with refunds as materialized (
    select id, company_entity_id, shop_domain, source, day_date, sku, product_name,
           location_tag, row_hash, synced_at,
           coalesce(total_quantity_sold, 0)::numeric as units, coalesce(total_refunds, 0) as refunded,
           coalesce(total_net_sales, 0) as net, coalesce(total_sales, 0) as total
      from public.sales_by_day
     where source = 'shopify_api' and total_orders = 0 and shop_domain is not null
  ), whole as materialized (
    select o.*
      from refunds o
     where o.location_tag = trim(both '_' from regexp_replace(
             'shopify_' || regexp_replace(lower(trim(o.shop_domain)), '\.myshopify\.com$', ''), '[^a-z0-9]+', '_', 'g'))
       and o.synced_at >= (o.day_date + 2)::timestamp at time zone 'UTC'
       and not exists (
             select 1 from public.shopify_location_mappings m
              where m.company_entity_id = o.company_entity_id
                and trim(both '_' from regexp_replace(lower(m.silo_location_code), '[^a-z0-9]+', '_', 'g')) = o.location_tag
                and coalesce(m.created_at, '-infinity') <= o.synced_at)
       and not exists (
             select 1 from public.locations l
              where l.company_entity_id = o.company_entity_id
                and l.shopify_location_id is not null
                and trim(both '_' from regexp_replace(lower(coalesce(nullif(l.location_code, ''), l.location_name)), '[^a-z0-9]+', '_', 'g')) = o.location_tag
                and coalesce(l.created_at, '-infinity') <= o.synced_at)
  ), pairs as materialized (
    select o.*, k.id as kept_id, k.location_tag as kept_tag, k.row_hash as kept_hash,
           k.units as kept_units, k.refunded as kept_refunded, k.net as kept_net, k.total as kept_total
      from whole o
      join refunds k
        on k.company_entity_id = o.company_entity_id
       and k.shop_domain = o.shop_domain
       and k.day_date = o.day_date
       and coalesce(k.sku, '') = coalesce(o.sku, '')
       and coalesce(k.product_name, '') = coalesce(o.product_name, '')
     where k.location_tag <> o.location_tag
       and k.synced_at > o.synced_at
  ), proven as materialized (
    select distinct p.id, p.units, p.refunded, p.net, p.total,
           p.kept_id, p.kept_units, p.kept_refunded, p.kept_net, p.kept_total
      from pairs p
      join public.shopify_orders s
        on s.company_entity_id = p.company_entity_id
       and s.shop_domain = p.shop_domain
     where p.row_hash = public.shopify_refund_row_hash(p.company_entity_id, p.location_tag,
             p.day_date, p.sku, p.product_name, p.shop_domain, s.order_id, p.source)
       and p.kept_hash = public.shopify_refund_row_hash(p.company_entity_id, p.kept_tag,
             p.day_date, p.sku, p.product_name, p.shop_domain, s.order_id, p.source)
  ), copies as materialized (
    select id
      from proven
     group by id, units, refunded, net, total
    having sum(kept_units) = units and sum(kept_refunded) = refunded
       and sum(kept_net) = net and sum(kept_total) = total
  )
  delete from public.sales_by_day d using copies c where d.id = c.id;
  get diagnostics v_dropped = row_count;

  -- Measured read-only before this was written: 138 rows. A count far from that
  -- means the data is not what was looked at, so nothing is deleted.
  if v_dropped > 1000 then
    raise exception 'refund copies: % rows would be deleted, far more than were found; stopping', v_dropped;
  end if;

  -- A deleted row leaves nothing for the incremental rollups to notice, so the
  -- two that sum refunds rebuild once on the next sync. The rebuild lock comes
  -- before the row locks (20261222013000).
  if v_dropped > 0 then
    perform pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'));
    delete from public.silo_rollup_watermark
     where rollup in ('silo_sales_day', 'silo_product_day');
  end if;
  raise notice 'refund copies removed: %', v_dropped;
end $$;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261229170000', 'refund_rows_once_per_location')
on conflict (version) do nothing;
