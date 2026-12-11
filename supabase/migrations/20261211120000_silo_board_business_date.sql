-- The suite board, corrected on two findings from the review of #1650 that
-- arrived after it had merged.
--
-- 1. EVERY DATE ON THE BOARD WAS THE DATABASE SESSION'S DATE, NOT THE
--    COMPANY'S. `current_date` in Postgres is the session's date, which is UTC
--    here; `public.silo_business_today()` is the active company's own date
--    through silo_company_timezone(), and 48 migrations in this repo already
--    use it for exactly this. A workspace west of UTC therefore read a board
--    from the future for the hours between the two midnights: a launch dated
--    the company's today was labelled "went live", an order due the company's
--    today joined the late queue, and the 14/45-day windows moved a day early.
--    For a Pacific workspace that is 16 or 17 hours of every day, which is
--    most of the working day -- the opposite of an edge case.
--
--    It is called as `(select public.silo_business_today())`, never bare: the
--    function is STABLE, not immutable, so Postgres will not fold it to a
--    constant, and a bare call inside an aggregate FILTER is re-evaluated per
--    row. That is the shape that cost 47 seconds in the buy plan
--    (20261210170000) against 238 ms for the same query. As a scalar subquery
--    it is one InitPlan, evaluated once.
--
-- 2. A DATED LAUNCH WITH NO PRODUCTS COULD NOT REACH THE OWNER'S BOARD.
--    `launch_stock_readiness_v` inner-joins launch_product_readiness, so a
--    launch with no readiness row has no row in it, and the owner lead -- which
--    read only that view -- had a `products = 0` branch that nothing could
--    satisfy. The lead is now seeded from launch_calendar and left-joined to
--    the view. This is not hypothetical on the workspace it was built against:
--    the launch three days out carries ZERO linked products, and a promise in
--    its title ("free swinging bag on orders $50+") that nothing in SILO can
--    check against stock. The board's job is to say that, not to omit it.
--
-- 3. AND THE SAME FAULT ONE LEVEL DOWN, which the review of this file caught:
--    `created_at::date` casts a timestamptz through the SESSION's timezone, so
--    a request raised at 4pm in California already carries the next UTC date.
--    Aged against the company's own today that reads "raised 1 day ago" on the
--    day it was raised, and it sorts an undated request into the wrong place.
--    It goes through silo_business_timezone() first. Measured on the workspace
--    this was built against: 22 of its 220 open requests are dated a day off
--    by the session cast.
--
-- All three are behaviour, not schema, so this migration recreates the view
-- and re-ships the thirteen declared blocks under the same keys. The do-update
-- on block_key is the route that was designed for this.

-- The view, unchanged but for days_to_launch, which is now the company's own
-- day.
--
-- CASCADE, amended 2026-12-11 when 20261211200000 added silo_next_launch_v on
-- top of this view. apply_all_post_merge.sql replays every file in version
-- order in one transaction, so on a rebuild this drop runs while the later
-- view exists and depends on it -- without cascade the whole rebuild fails
-- here, which is the trap 20261210060000 paid for with buy_plan_v. Cascade is
-- safe BECAUSE the file that creates the dependent view runs after this one:
-- anything dropped here is recreated later in the same transaction.
drop view if exists public.launch_stock_readiness_v cascade;
create view public.launch_stock_readiness_v as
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
  -- The product is named on the launch but SILO has no stock row for it at
  -- all, which is a different statement from "stock is zero": one says the
  -- title does not exist in the snapshot, the other says it is sold out.
  (s.stock_as_of is null)                     as unknown_to_stock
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
   where lower(btrim(i.product_title)) = lower(btrim(r.product_title))
     and i.company_entity_id = l.company_entity_id
) s on true
where l.archived_at is null;

alter view public.launch_stock_readiness_v set (security_invoker = true);

comment on view public.launch_stock_readiness_v is
  'One row per product on a launch: the launch, the purchase order named on the row, and whether that title has sellable stock in the current snapshot. is_sellable is "the snapshot holds units"; unknown_to_stock is "the snapshot has never heard of this title", which is what a launch built against a product that was never created looks like. A launch with NO products has no row here at all -- read launch_calendar and left join this view where an empty launch matters. days_to_launch is counted from the company''s own date, not the session''s. security_invoker, so the launch tables'' RLS is the boundary; stock arrives through inventory_on_hand_current_v, the definer wrapper, because authenticated has no grant on the matview. 20261211120000.';

grant select on public.launch_stock_readiness_v to authenticated;
revoke all on public.launch_stock_readiness_v from anon;

insert into public.silo_board_blocks
  (block_key, company_entity_id, suite, slot, kind, title, subtitle, query)
values

-- ===== owner =============================================================
-- Grouped by launch_id, NOT by title: two launches can share a title and a
-- date (a recurring weekly release, a duplicated calendar row), and merging
-- them reports one launch's products as another's. The window is the same
-- same window every other launch block uses -- the company's own today, minus
-- 14, plus 45 -- so a number in one block and the list in the next cannot
-- disagree.
--
-- It is seeded from launch_calendar and LEFT JOINED to the readiness view,
-- not read out of the view, because the view inner-joins readiness rows: a
-- dated launch with no product on it has no row there at all, so the
-- "nothing on it yet" sentence was unreachable and the launch was invisible.
-- On Baseballism today that launch is the one three days out.
--
-- The note lives HERE and not inside the query, because a comment inside a
-- declared query is part of the query TEXT: the first draft of it said
-- "a recurring drop", and the shape CHECK refused the row on the word `drop`.
-- That is the CHECK working, and it is a reason to keep prose out of a block.
('owner.lead.launch_at_risk', null, 'owner', 10, 'lead',
 'Before Friday', null,
$q$
with today as (select public.silo_business_today() as d),
cal as (
  select c.id as launch_id,
         coalesce(nullif(btrim(c.title), ''), 'An untitled launch') as launch_title,
         c.launch_date,
         (c.launch_date - t.d) as days_to_launch
    from public.launch_calendar c
    cross join today t
   where c.company_entity_id = {{company}}
     and c.archived_at is null
     and c.launch_date between t.d - 14 and t.d + 45
),
x as (
  select cal.launch_id, cal.launch_title, cal.launch_date, cal.days_to_launch,
         count(r.readiness_id) as products,
         count(r.readiness_id) filter (where not r.is_sellable) as blocked,
         count(r.readiness_id) filter (where r.unknown_to_stock) as missing
    from cal
    left join public.launch_stock_readiness_v r
      on r.launch_id = cal.launch_id
     and r.company_entity_id = {{company}}
   group by cal.launch_id, cal.launch_title, cal.launch_date, cal.days_to_launch
)
select case
         when products = 0 then launch_title || ' has nothing on it yet.'
         when blocked = products then launch_title || ' has nothing sellable on it.'
         when blocked = 1 and products = 1 then 'The one product on ' || launch_title || ' cannot sell.'
         when blocked = 1 then 'One of ' || products || ' products on ' || launch_title || ' cannot sell.'
         when blocked > 0 then blocked || ' of ' || products || ' products on ' || launch_title || ' cannot sell.'
         else launch_title || ' can sell every product on it.'
       end as headline,
       case
         when days_to_launch < 0 then 'Went live ' || public.silo_day_count(days_to_launch) || ' ago'
         when days_to_launch = 0 then 'Goes live today'
         else 'Goes live in ' || public.silo_day_count(days_to_launch)
       end
       || case when products = 0 then ' · no product is named on it, so nothing about it can be checked against stock'
               when missing = 1 then ' · one of them is not in the stock snapshot at all'
               when missing > 1 then ' · ' || missing || ' of them are not in the stock snapshot at all'
               else '' end
       || case when products = 0 then ''
               else ' · measured against stock on hand, not against the purchase order status' end
       as detail
  from x
 -- A launch with blocked stock outranks one with nothing on it: measured on
 -- the workspace this was built against, 21 of the 27 launches in the window
 -- have no product linked at all, because a promo or a send is a launch row
 -- too. Leading with one of those would bury a launch that genuinely cannot
 -- sell what it names. An empty launch leads only when nothing is blocked,
 -- and the quiet line carries the count either way.
 order by (blocked > 0) desc, (products = 0) desc, abs(days_to_launch)
 limit 1
$q$),

('owner.numbers.three', null, 'owner', 20, 'numbers',
 'Where the money is', null,
$q$
select 'Requests waiting to be paid' as label,
       '$' || to_char(coalesce(sum(amount_due), 0), 'FM999,999,999') as value,
       case when count(*) > 0 then 'warn' else 'ok' end as tone
  from public.payment_requests
 where company_entity_id = {{company}}
   and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')
union all
select 'Products on a launch that cannot sell',
       count(*)::text,
       case when count(*) > 0 then 'neg' else 'ok' end
  from public.launch_stock_readiness_v
 where company_entity_id = {{company}}
   and not is_sellable
   and launch_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 45
union all
select 'Orders still owed past their arrival date',
       count(*)::text,
       case when count(*) > 0 then 'warn' else 'ok' end
  from public.po_headers p
  left join lateral (
    select o.is_open, o.needs_receipt
      from public.po_status_options o
     where o.company_entity_id = p.company_entity_id
       and lower(btrim(o.name)) = lower(btrim(p.status))
     order by o.is_active desc, o.sort_order
     limit 1
  ) o on true
 where p.company_entity_id = {{company}}
   and p.expected_arrival_date < (select public.silo_business_today())
   and coalesce(o.is_open, true)
$q$),

('owner.queue.launches', null, 'owner', 30, 'queue',
 'Launches that cannot sell what they name', null,
$q$
select coalesce(nullif(btrim(launch_title), ''), 'Untitled launch') as title,
       case when count(*) = 1 then 'Its one product has no stock'
            when count(*) filter (where not is_sellable) = 1
            then 'One of ' || count(*) || ' products has no stock'
            else count(*) filter (where not is_sellable) || ' of ' || count(*) || ' products have no stock' end
       || case when count(*) filter (where unknown_to_stock) = 1
               then ' · one never reached the stock snapshot'
               when count(*) filter (where unknown_to_stock) > 1
               then ' · ' || count(*) filter (where unknown_to_stock) || ' never reached the stock snapshot'
               else '' end as detail,
       to_char(max(launch_date), 'Mon FMDD') || ' · ' || coalesce(max(launch_status), 'no status') as record,
       case when max(launch_date) >= (select public.silo_business_today()) then 'warn' else 'neg' end as tone,
       'Open in Launch Calendar' as open_label,
       '/v2/launch-calendar.html' as open_href,
       false as is_mine
  from public.launch_stock_readiness_v
 where company_entity_id = {{company}}
   and launch_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 45
 group by launch_id, launch_title
having count(*) filter (where not is_sellable) > 0
 order by max(launch_date)
 limit 10
$q$),

('owner.quiet.checked', null, 'owner', 90, 'quiet',
 null, null,
$q$
select 'Looked at ' || (select count(*) from public.launch_stock_readiness_v where company_entity_id = {{company}} and launch_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 45)
       || ' launch products, ' || (select count(*) from public.payment_requests where company_entity_id = {{company}} and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled'))
       || ' open requests and ' || (select count(*) from public.po_headers where company_entity_id = {{company}})
       || ' purchase orders. '
       || (select count(*) from public.launch_calendar c where c.company_entity_id = {{company}} and c.archived_at is null and c.launch_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 45 and not exists (select 1 from public.launch_product_readiness r where r.launch_id = c.id and r.company_entity_id = c.company_entity_id))
       || ' of the launches in that window have no product linked to them at all, so nothing on them can be checked against stock. Stock is counted across every location the snapshot holds, not the web store alone, and margin is not quoted here at all: unit cost is set on too few products to stand behind.' as label
$q$),

-- ===== marketing =========================================================
('mktg.lead.next_launch', null, 'marketing', 10, 'lead',
 'The next thing you ship', null,
$q$
with x as (
  select l.id, coalesce(nullif(btrim(l.title), ''), 'An untitled launch') as title,
         l.launch_date, (l.launch_date - (select public.silo_business_today())) as days_away,
         (select count(*) from public.launch_product_readiness r
           where r.launch_id = l.id and r.company_entity_id = l.company_entity_id) as products,
         (select count(*) from public.launch_channel_items i
           where i.launch_id = l.id and i.company_entity_id = l.company_entity_id) as items
    from public.launch_calendar l
   where l.company_entity_id = {{company}}
     and l.archived_at is null
     and l.launch_date >= (select public.silo_business_today())
   order by l.launch_date
   limit 1
)
select case
         when products = 0 then title || ' names no products, so nothing on it can be checked against stock.'
         when items = 0 then title || ' has no channel items yet.'
         else title || ' has ' || items || ' channel items over ' || products || ' products.'
       end as headline,
       case when days_away = 0 then 'Goes live today' else 'Goes live in ' || public.silo_day_count(days_away) end as detail
  from x
$q$),

('mktg.queue.channel_items', null, 'marketing', 20, 'queue',
 'Scheduled and not finished', null,
$q$
select coalesce(nullif(btrim(i.item_title), ''), 'Untitled item') as title,
       coalesce(i.channel, 'no channel') || ' · ' || coalesce(i.status, 'no status')
       || case when i.scheduled_date is null then ''
               when i.scheduled_date < (select public.silo_business_today()) then ' · scheduled ' || public.silo_day_count((select public.silo_business_today()) - i.scheduled_date) || ' ago'
               when i.scheduled_date = (select public.silo_business_today()) then ' · scheduled today'
               else ' · scheduled in ' || public.silo_day_count(i.scheduled_date - (select public.silo_business_today())) end as detail,
       coalesce(nullif(btrim(l.title), ''), 'no launch') as record,
       case when i.scheduled_date <= (select public.silo_business_today()) then 'warn' else 'ok' end as tone,
       'Open in Launch Calendar' as open_label,
       '/v2/launch-calendar.html' as open_href,
       (i.assigned_to = auth.uid() or (i.assigned_to is null and i.created_by = auth.uid())) as is_mine
  from public.launch_channel_items i
  left join public.launch_calendar l
    on l.id = i.launch_id
   and l.company_entity_id = i.company_entity_id
 where i.company_entity_id = {{company}}
   and coalesce(i.status, '') <> 'done'
   and i.scheduled_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 14
 order by i.scheduled_date, i.item_title
 limit 12
$q$),

('mktg.quiet.checked', null, 'marketing', 90, 'quiet',
 null, null,
$q$
select 'Looked at ' || (select count(*) from public.launch_channel_items where company_entity_id = {{company}} and scheduled_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 14)
       || ' scheduled items across ' || (select count(*) from public.launch_calendar where company_entity_id = {{company}} and archived_at is null and launch_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 45)
       || ' launches. A status of planned is not evidence that nothing was made, and nothing here was published.' as label
$q$),

-- ===== finance ===========================================================
('fin.numbers.open_ap', null, 'finance', 10, 'numbers',
 'The queue', null,
$q$
select 'Waiting to be paid' as label,
       count(*)::text as value,
       case when count(*) > 0 then 'warn' else 'ok' end as tone
  from public.payment_requests
 where company_entity_id = {{company}} and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')
union all
select 'Past their due date',
       count(*)::text,
       case when count(*) > 0 then 'neg' else 'ok' end
  from public.payment_requests
 where company_entity_id = {{company}} and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled') and due_date < (select public.silo_business_today())
union all
select 'Open amount',
       '$' || to_char(coalesce(sum(amount_due), 0), 'FM999,999,999'),
       'ok'
  from public.payment_requests
 where company_entity_id = {{company}} and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')
$q$),

('fin.queue.oldest', null, 'finance', 20, 'queue',
 'Oldest first', null,
$q$
select coalesce(nullif(btrim(coalesce(vendor_name_manual, vendor_name)), ''), 'no vendor named') as title,
       '$' || to_char(coalesce(amount_due, 0), 'FM999,999,990.00')
       || case when due_date is null then ' · no due date'
               when due_date < (select public.silo_business_today()) then ' · past its due date by ' || public.silo_day_count((select public.silo_business_today()) - due_date)
               else ' · due in ' || public.silo_day_count(due_date - (select public.silo_business_today())) end
       || ' · raised ' || public.silo_day_count((select public.silo_business_today()) - (created_at at time zone (select public.silo_business_timezone()))::date) || ' ago' as detail,
       coalesce('invoice ' || nullif(btrim(invoice_number), ''), 'request ' || left(id::text, 8)) as record,
       case when due_date < (select public.silo_business_today()) then 'neg' else 'warn' end as tone,
       'Open in Request Manager' as open_label,
       '/v2/request_manager.html' as open_href,
       (assigned_to = auth.uid() or (assigned_to is null and created_by = auth.uid())) as is_mine
  from public.payment_requests
 where company_entity_id = {{company}}
   and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')
 order by coalesce(due_date, (created_at at time zone (select public.silo_business_timezone()))::date), coalesce(amount_due, 0) desc
 limit 12
$q$),

('fin.quiet.checked', null, 'finance', 90, 'quiet',
 null, null,
$q$
select 'Looked at ' || (select count(*) from public.payment_requests where company_entity_id = {{company}} and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled'))
       || ' open requests. A request marked paid can still sit past its due date, so this counts only what is still open, and nothing here moves money.' as label
$q$),

-- ===== purchasing ========================================================
('buy.lead.late_orders', null, 'purchasing', 10, 'lead',
 'Still owed', null,
$q$
with x as (
  select count(*) as late_orders,
         count(*) filter (where coalesce(o.needs_receipt, false)) as awaiting_receipt,
         min(p.expected_arrival_date) as oldest
    from public.po_headers p
    left join lateral (
      select o.is_open, o.needs_receipt
        from public.po_status_options o
       where o.company_entity_id = p.company_entity_id
         and lower(btrim(o.name)) = lower(btrim(p.status))
       order by o.is_active desc, o.sort_order
       limit 1
    ) o on true
   where p.company_entity_id = {{company}}
     and p.expected_arrival_date < (select public.silo_business_today())
     and coalesce(o.is_open, true)
)
select case
         when late_orders = 0 then 'Every open order is inside its arrival date.'
         when late_orders = 1 then 'One open order is past the date it was due to arrive.'
         else late_orders || ' open orders are past the date they were due to arrive.'
       end as headline,
       case
         when late_orders = 0 then 'Nothing to chase'
         else 'The oldest was due ' || public.silo_day_count((select public.silo_business_today()) - oldest) || ' ago'
              || case when awaiting_receipt = 1 then ' · one is waiting on a receipt being recorded'
                      when awaiting_receipt > 1 then ' · ' || awaiting_receipt || ' are waiting on a receipt being recorded'
                      else '' end
       end as detail
  from x
$q$),

('buy.queue.late_orders', null, 'purchasing', 20, 'queue',
 'Past the arrival date', null,
$q$
select coalesce(nullif(btrim(p.po_name), ''), 'Unnamed order') as title,
       coalesce(p.status, 'no status') || ' · due ' || to_char(p.expected_arrival_date, 'Mon FMDD YYYY')
       || ' · ' || public.silo_day_count((select public.silo_business_today()) - p.expected_arrival_date) || ' ago' as detail,
       coalesce(f.factory_name, 'no factory') as record,
       case when (select public.silo_business_today()) - p.expected_arrival_date > 60 then 'neg' else 'warn' end as tone,
       'Open in PO Report' as open_label,
       '/v2/po-report.html' as open_href,
       (p.created_by = auth.uid()) as is_mine
  from public.po_headers p
  left join lateral (
    select o.is_open
      from public.po_status_options o
     where o.company_entity_id = p.company_entity_id
       and lower(btrim(o.name)) = lower(btrim(p.status))
     order by o.is_active desc, o.sort_order
     limit 1
  ) o on true
  left join public.factories f
    on f.id = p.factory_id
   and f.company_entity_id = p.company_entity_id
 where p.company_entity_id = {{company}}
   and p.expected_arrival_date < (select public.silo_business_today())
   and coalesce(o.is_open, true)
 order by p.expected_arrival_date
 limit 12
$q$),

('buy.quiet.checked', null, 'purchasing', 90, 'quiet',
 null, null,
$q$
select 'Looked at ' || (select count(*) from public.po_headers where company_entity_id = {{company}})
       || ' purchase orders. An order marked as arrived is not sellable stock until the snapshot holds units, which is why the launch board reads stock and not status.' as label
$q$)

on conflict (block_key) do update
  set suite = excluded.suite,
      slot = excluded.slot,
      kind = excluded.kind,
      title = excluded.title,
      subtitle = excluded.subtitle,
      query = excluded.query,
      active = true;

select public.attach_stamp_company_entity_id_triggers();
