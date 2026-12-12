-- Today: a follow-up chip reads 21,596, not 21596.
--
-- 20261211230000 shipped the strip with bare counts. Every other number this
-- board says goes through to_char(..., 'FM999,999,999') -- the catalogue count
-- in the margin evidence, the money in the AP evidence, the row counts in what
-- moved -- so a chip reading "21596 products with no unit cost" beside them is
-- the page disagreeing with itself about what a number looks like. Seen live
-- on Baseballism the hour it shipped.
--
-- The block is re-declared whole rather than patched: these rows are the unit
-- a migration writes, and a half-row update is how two files end up each
-- holding part of one query.
insert into public.silo_board_blocks
  (block_key, company_entity_id, job_key, suite, slot, kind, title, subtitle, query)
values

('job.launch.followup', null, 'job.launch', null, 95, 'followup', null, null,
$q$
select 1 as ord,
       to_char((select count(*) from public.launch_calendar c
         where c.company_entity_id = {{company}} and c.archived_at is null
           and c.launch_date between (select public.silo_business_today()) - 7 and (select public.silo_business_today()) + 21
           and not exists (select 1 from public.launch_product_readiness r
                            where r.launch_id = c.id and r.company_entity_id = c.company_entity_id))::bigint, 'FM999,999,999')
       || ' launches in the window with nothing linked' as label,
       '/v2/launch-calendar.html' as open_href
union all
select 2,
       to_char((select count(*) from public.payment_requests
         where company_entity_id = {{company}}
           and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')
           and due_date < (select public.silo_business_today()))::bigint, 'FM999,999,999')
       || ' requests past their due date',
       '/v2/request_manager.html'
union all
select 3,
       to_char((with t as (
          select i.variant_sku, i.product_title, sum(i.total_available_quantity) as units,
                 (i.product_title ~* '\y(free|gift|giveaway)\y') as is_free
            from public.inventory_on_hand_current_v i
           where i.company_entity_id = {{company}}
             and nullif(btrim(i.variant_sku), '') is not null
           group by i.variant_sku, i.product_title)
        select count(*) from (
          select t.variant_sku from t group by t.variant_sku
           having count(*) filter (where t.is_free) > 0
              and count(*) filter (where not t.is_free) > 0
              and max(t.units) > 0) g)::bigint, 'FM999,999,999')
       || ' giveaway listings sharing a SKU with something you sell',
       '/v2/inventory.html'
union all
select 4,
       to_char((select count(*) from public.products_master
         where company_entity_id = {{company}} and coalesce(unit_cost, 0) = 0)::bigint, 'FM999,999,999')
       || ' products with no unit cost',
       '/v2/product-margin.html'
 order by ord
$q$)

on conflict (block_key) do update
  set job_key = excluded.job_key,
      suite = excluded.suite,
      slot = excluded.slot,
      kind = excluded.kind,
      title = excluded.title,
      subtitle = excluded.subtitle,
      query = excluded.query,
      active = true;

select public.attach_stamp_company_entity_id_triggers();
