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

-- THE COPIES ALREADY THERE, for every company. That one row is newer does not
-- prove the other obsolete: a sync that died between two batches leaves the two
-- halves of one split refund with different stamps. So a row goes only when the
-- order itself says it is one too many:
--   * a merchandise refund, when Shopify's refund total for the order
--     (`shopify_orders.refunded_subtotal`, read no earlier than the rows) is
--     exactly what the newer rows add up to and less than all of them;
--   * a shipping or discrepancy row, which one fetch files under one location.
-- Anything else is left for the sync, which knows the current locations.
do $$
declare
  v_dropped integer := 0;
begin
  with refunds as materialized (
    select id, company_entity_id, shop_domain, source, day_date, sku, product_name,
           location_tag, row_hash, synced_at, coalesce(total_refunds, 0) as amount,
           coalesce(sku, '') in ('[Shipping]', '[Refund discrepancy]') as order_level
      from public.sales_by_day
     where source = 'shopify_api' and total_orders = 0 and shop_domain is not null
  ), pairs as materialized (
    select o.*, k.location_tag as kept_tag, k.row_hash as kept_hash
      from refunds o
      join refunds k
        on k.company_entity_id = o.company_entity_id
       and k.shop_domain = o.shop_domain
       and k.day_date = o.day_date
       and coalesce(k.sku, '') = coalesce(o.sku, '')
       and coalesce(k.product_name, '') = coalesce(o.product_name, '')
     where k.location_tag <> o.location_tag
       and k.synced_at > o.synced_at
  ), older as materialized (
    select distinct p.id, p.company_entity_id, p.shop_domain, s.order_id,
           s.refunded_subtotal, s.synced_at as order_synced_at
      from pairs p
      join public.shopify_orders s
        on s.company_entity_id = p.company_entity_id
       and s.shop_domain = p.shop_domain
     where p.row_hash = public.shopify_refund_row_hash(p.company_entity_id, p.location_tag,
             p.day_date, p.sku, p.product_name, p.shop_domain, s.order_id, p.source)
       and p.kept_hash = public.shopify_refund_row_hash(p.company_entity_id, p.kept_tag,
             p.day_date, p.sku, p.product_name, p.shop_domain, s.order_id, p.source)
  ), order_rows as materialized (
    -- Every refund row of those orders, so the order's total can be compared.
    select r.id, r.amount, r.order_level, r.synced_at, o.company_entity_id, o.shop_domain,
           o.order_id, o.refunded_subtotal, o.order_synced_at,
           exists (select 1 from older x where x.id = r.id) as is_older
      from (select distinct company_entity_id, shop_domain, order_id, refunded_subtotal, order_synced_at
              from older) o
      join refunds r
        on r.company_entity_id = o.company_entity_id
       and r.shop_domain = o.shop_domain
     where r.row_hash = public.shopify_refund_row_hash(r.company_entity_id, r.location_tag,
             r.day_date, r.sku, r.product_name, r.shop_domain, o.order_id, r.source)
  ), settled as materialized (
    select company_entity_id, shop_domain, order_id
      from order_rows
     where not order_level
     group by company_entity_id, shop_domain, order_id, refunded_subtotal, order_synced_at
    having round(coalesce(sum(amount) filter (where not is_older), 0), 2) = round(refunded_subtotal, 2)
       and round(sum(amount), 2) > round(refunded_subtotal, 2)
       and order_synced_at >= max(synced_at)
  ), copies as materialized (
    select r.id
      from order_rows r
     where r.is_older
       and (r.order_level
            or (r.amount > 0
                and (r.company_entity_id, r.shop_domain, r.order_id) in (select * from settled)))
  )
  delete from public.sales_by_day d using copies c where d.id = c.id;
  get diagnostics v_dropped = row_count;

  -- Measured read-only before this was written: 133 rows (8 zero-value ones stay). A count far from that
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
