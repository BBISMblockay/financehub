-- The board: what SILO already looked at, composed per suite, read-only.
--
-- Blake, 2026-12-11: "v4 can be ask silo in concept but like a proactive
-- generative ask silo page and not stale waiting for prompts", and then, on
-- the first mockup, "How would this look to workers this feels like ceo board
-- lol" and "If all same just call it more suite or department and say hello
-- Jenny." So this is not one executive screen: it is a SUITE's board -- owner,
-- marketing, finance, purchasing -- and the page greets the person by name
-- while being honest that everyone in that suite sees the same rows.
--
-- WHAT IS NEW HERE, and what deliberately is not:
--   * silo_board_blocks -- the blocks a suite's board is made of, as DATA.
--     Same shape as silo_routine_finders (20261209190000): declared SELECTs
--     written only by migration, no INSERT/UPDATE/DELETE policy and no RPC
--     that writes one, a CHECK that holds every row to a single self-scoping
--     SELECT, and company_entity_id NULL meaning "shipped to every workspace"
--     so a company's own block is a ROW rather than a branch in shared code.
--   * launch_stock_readiness_v -- the join nothing in SILO had: a launch, the
--     products on it, the purchase order behind each one, and whether any of
--     it is SELLABLE RIGHT NOW. Measured on production while planning this:
--     eight products went live on 10 Dec against a PO marked Received, with
--     zero inventory rows under any of their titles. Every page involved was
--     telling the truth on its own; only the join says the launch is empty.
--
-- NO MODEL CALL IS INVOLVED. Every block is a declared query the page runs
-- through chat_run_readonly_query -- SECURITY INVOKER, SELECT-only -- so the
-- board costs $0 of model, and RLS stays the tenant boundary exactly as it is
-- on every other page. That is also why the blocks table carries SQL rather
-- than the page: a block is a row somebody can add for a workspace without
-- shipping code, which is the project rule.
--
-- NOTHING HERE WRITES. No action, no card, no schedule. The board links into
-- the page that owns each record and stops there.

-- ---------------------------------------------------------------------------
-- 1. A launch, its products, its purchase orders, and whether it can sell
-- ---------------------------------------------------------------------------
-- security_invoker = true: the launch tables carry RLS and that is the
-- boundary. Stock comes from inventory_on_hand_current_v, the existing
-- DEFINER wrapper over the matview (20260708060000) -- `authenticated` has no
-- grant on the matview itself, so reading the wrapper is the only honest way
-- to see stock from an invoker view, and the wrapper carries its own
-- active_company_id() filter.
--
-- THE TITLE IS MATCHED ON lower(btrim(...)), never raw. It is the only link
-- between a launch row and stock, and a launch row's title is typed by a
-- person: an exact match turns "Tech Travel Duffel " into "the snapshot has
-- never heard of this product", which this board then prints as a headline.
-- Every other title resolver in this schema normalises the same way
-- (launch_product_readiness_v, wow_report_rpc), and 20260826080000 already
-- builds lower(btrim(product_title)) indexes for exactly this reason.
--
-- WHY on_hand IS A LATERAL AND NOT A JOIN: the wrapper is 68,000-odd rows for
-- a real workspace and a launch names a handful of titles. As a join filter
-- the planner walks the whole wrapper; inside the lateral it is an index
-- lookup on the key below, skipped entirely for a launch with no products.

-- WHAT on_hand_units COUNTS, decided deliberately: every location the
-- snapshot holds for that title, added up. It is NOT the web store's own
-- pool. A product with units only in a retail or wholesale location therefore
-- reads as sellable, which is the opposite of the mistake this view was built
-- to catch -- so it is stated on the board (the owner's quiet line says stock
-- is counted across every location) rather than decided here. Splitting it
-- would mean naming a location tag, and a tag is a workspace's own word: the
-- buy plan settled the same question the same way (20261210100000), and
-- Blake's rule on a workspace's wrong per-location stock is that right-sizing
-- it is the user's job, not SILO's.
--
-- The index that makes that lookup a lookup. Without it every lateral
-- iteration filters the whole company partition, which on a 68,600-row
-- workspace is the realistic route to chat_run_readonly_query's statement
-- timeout. It goes on the matview, because that is where the rows are; the
-- definer wrapper over it uses the same index.
create index if not exists inventory_on_hand_current_mv_title_key_idx
  on public.inventory_on_hand_current_mv (company_entity_id, lower(btrim(product_title)));
-- CASCADE, amended 2026-12-11. This file originally refused cascade so that a
-- later view built on this one would make a replay FAIL loudly rather than be
-- deleted in silence. 20261211200000 then added silo_next_launch_v on top of
-- it, and apply_all_post_merge.sql replays every file in version order inside
-- ONE transaction -- so without cascade the whole rebuild stops here, which is
-- what 20261210060000 paid for with buy_plan_v. Cascade is safe BECAUSE the
-- file that creates the dependent view runs after this one: anything dropped
-- here is recreated later in the same transaction. A view that exists only in
-- the database, and in no migration, is the case this loses -- and the drift
-- check is what catches that.
drop view if exists public.launch_stock_readiness_v cascade;
create view public.launch_stock_readiness_v as
select
  l.id                                        as launch_id,
  l.company_entity_id,
  l.title                                     as launch_title,
  l.launch_date,
  l.status                                    as launch_status,
  (l.launch_date - current_date)              as days_to_launch,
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
  'One row per product on a launch: the launch, the purchase order named on the row, and whether that title has sellable stock in the current snapshot. is_sellable is "the snapshot holds units"; unknown_to_stock is "the snapshot has never heard of this title", which is what a launch built against a product that was never created looks like. security_invoker, so the launch tables'' RLS is the boundary; stock arrives through inventory_on_hand_current_v, the definer wrapper, because authenticated has no grant on the matview. 20261211090000.';

grant select on public.launch_stock_readiness_v to authenticated;
revoke all on public.launch_stock_readiness_v from anon;

-- ---------------------------------------------------------------------------
-- 2. The blocks a board is made of
-- ---------------------------------------------------------------------------
create table if not exists public.silo_board_blocks (
  id uuid primary key default gen_random_uuid(),
  block_key text not null unique,
  -- NULL = every workspace. A row with a company is that company's own block.
  company_entity_id uuid references public.entities(id) on delete cascade,

  -- Which board it appears on. A person sees every suite; what they can READ
  -- is still decided by RLS, so a block whose rows they cannot see is empty
  -- rather than hidden -- the page says so in words.
  suite text not null check (suite in ('owner', 'marketing', 'finance', 'purchasing')),
  slot integer not null default 100,

  -- How the page draws it. Each kind names the columns its query must return,
  -- and today-board.js refuses a row missing them rather than printing blanks:
  --   lead     headline, detail
  --   queue    title, detail, record, open_label, open_href  (tone, is_mine extra)
  --   numbers  label, value                                  (tone extra)
  --   bars     label, value, pct                             (tone extra)
  --   quiet    label
  kind text not null check (kind in ('lead', 'queue', 'numbers', 'bars', 'quiet')),

  -- A quiet block is one sentence and carries no heading; every other kind
  -- names itself, so the CHECK below asks for a title from the kinds that
  -- draw one rather than from all of them.
  title text,
  subtitle text,

  query text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),

  constraint silo_board_blocks_title_len
    check (kind = 'quiet'
           or (title is not null and length(btrim(title)) between 2 and 80)),
  constraint silo_board_blocks_subtitle_len
    check (subtitle is null or length(btrim(subtitle)) between 2 and 80),
  constraint silo_board_blocks_slot_range check (slot between 0 and 10000),
  -- SELECT-only, one statement, and it must scope itself to one workspace.
  -- {{company}} is substituted by the page with the active company's uuid
  -- after validating it as a uuid; the query then runs through
  -- chat_run_readonly_query as the signed-in user, so RLS is still the
  -- boundary and this predicate is correctness, not security. A write word is
  -- matched on word boundaries so `updated_at` and `order by created_at`
  -- survive, the same rule silo_routine_finders uses.
  constraint silo_board_blocks_query_shape check (
    length(query) between 20 and 4000
    and query ~* '^\s*(select|with)\s'
    and position(';' in query) = 0
    and position('{{company}}' in query) > 0
    and query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

comment on table public.silo_board_blocks is
  'The blocks a suite board is composed of: a kind, a title and one declared SELECT, written only by migration -- there is no write policy and no RPC that writes a row, so nobody picks SQL from a browser. company_entity_id NULL ships a block to every workspace; a row with a company is that company''s own, which is how a workspace-specific block exists with no company branch in shared code. The page runs each query through chat_run_readonly_query (SECURITY INVOKER, SELECT-only), so a board costs no model call and RLS remains the tenant boundary. 20261211090000.';
comment on column public.silo_board_blocks.query is
  'One SELECT or WITH, no semicolon, containing the literal {{company}} where the active company''s uuid belongs. The page substitutes it after validating the uuid and runs the result as the signed-in user.';
comment on column public.silo_board_blocks.kind is
  'lead | queue | numbers | bars | quiet. Each names the columns its query must return; today-board.js refuses a block whose first row is missing them rather than drawing empty cells.';

create index if not exists silo_board_blocks_suite_idx
  on public.silo_board_blocks (suite, slot)
  where active;

alter table public.silo_board_blocks enable row level security;

drop policy if exists silo_board_blocks_select on public.silo_board_blocks;
create policy silo_board_blocks_select on public.silo_board_blocks
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));

revoke all on table public.silo_board_blocks from anon;
grant select on table public.silo_board_blocks to authenticated;
revoke insert, update, delete on table public.silo_board_blocks from authenticated;

-- ---------------------------------------------------------------------------
-- 3. "1 day", never "1 days"
-- ---------------------------------------------------------------------------
-- Every block counts days in a sentence, and a board that tells a buyer an
-- order was due "1 days ago" reads like a machine. One immutable helper keeps
-- the thirteen queries below readable instead of carrying a case expression
-- each.
create or replace function public.silo_day_count(n integer)
returns text
language sql
immutable
parallel safe
set search_path = public, pg_temp
as $fn$
  select abs(coalesce(n, 0))::text
      || case when abs(coalesce(n, 0)) = 1 then ' day' else ' days' end
$fn$;

comment on function public.silo_day_count(integer) is
  'A day count as words for a sentence: 1 -> "1 day", 0 and 3 -> "0 days" / "3 days". Sign is dropped, so the sentence says before or after. 20261211090000.';

grant execute on function public.silo_day_count(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The blocks themselves
-- ---------------------------------------------------------------------------
-- Every one is shipped to EVERY workspace (company_entity_id null) and is
-- generic: no company name, no entity id, no workspace's own vocabulary. Where
-- a company's own words are needed the query JOINS the table that holds them
-- -- po_status_options.is_open decides what "still owed" means, because one
-- workspace's "Partially Received" is another's "Open", and hard-coding either
-- is the branch this project forbids.
--
-- on conflict (block_key) do update so re-running the file is idempotent and a
-- later migration corrects a sentence by shipping the same key again.
insert into public.silo_board_blocks
  (block_key, company_entity_id, suite, slot, kind, title, subtitle, query)
values

-- ===== owner =============================================================
-- Grouped by launch_id, NOT by title: two launches can share a title and a
-- date (a recurring weekly release, a duplicated calendar row), and merging
-- them reports one launch's products as another's. The window is the same
-- current_date - 14 .. + 45 every other launch block uses, so a number in one
-- block and the list in the next cannot disagree.
--
-- The note lives HERE and not inside the query, because a comment inside a
-- declared query is part of the query TEXT: the first draft of it said
-- "a recurring drop", and the shape CHECK refused the row on the word `drop`.
-- That is the CHECK working, and it is a reason to keep prose out of a block.
('owner.lead.launch_at_risk', null, 'owner', 10, 'lead',
 'Before Friday', null,
$q$
with x as (
  select r.launch_id,
         coalesce(nullif(btrim(max(r.launch_title)), ''), 'An untitled launch') as launch_title,
         max(r.launch_date) as launch_date, max(r.days_to_launch) as days_to_launch,
         count(*) as products,
         count(*) filter (where not r.is_sellable) as blocked,
         count(*) filter (where r.unknown_to_stock) as missing
    from public.launch_stock_readiness_v r
   where r.company_entity_id = {{company}}
     and r.launch_date between current_date - 14 and current_date + 45
   group by r.launch_id
)
select case
         when products = 0 then launch_title || ' has no products on it yet.'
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
       || case when missing = 1 then ' · one of them is not in the stock snapshot at all'
               when missing > 1 then ' · ' || missing || ' of them are not in the stock snapshot at all'
               else '' end
       || ' · measured against stock on hand, not against the purchase order status'
       as detail
  from x
 order by (blocked > 0) desc, abs(days_to_launch)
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
   and launch_date between current_date - 14 and current_date + 45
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
   and p.expected_arrival_date < current_date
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
       case when max(launch_date) >= current_date then 'warn' else 'neg' end as tone,
       'Open in Launch Calendar' as open_label,
       '/v2/launch-calendar.html' as open_href,
       false as is_mine
  from public.launch_stock_readiness_v
 where company_entity_id = {{company}}
   and launch_date between current_date - 14 and current_date + 45
 group by launch_id, launch_title
having count(*) filter (where not is_sellable) > 0
 order by max(launch_date)
 limit 10
$q$),

('owner.quiet.checked', null, 'owner', 90, 'quiet',
 null, null,
$q$
select 'Looked at ' || (select count(*) from public.launch_stock_readiness_v where company_entity_id = {{company}} and launch_date between current_date - 14 and current_date + 45)
       || ' launch products, ' || (select count(*) from public.payment_requests where company_entity_id = {{company}} and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled'))
       || ' open requests and ' || (select count(*) from public.po_headers where company_entity_id = {{company}})
       || ' purchase orders. Stock is counted across every location the snapshot holds, not the web store alone, and margin is not quoted here at all: unit cost is set on too few products to stand behind.' as label
$q$),

-- ===== marketing =========================================================
('mktg.lead.next_launch', null, 'marketing', 10, 'lead',
 'The next thing you ship', null,
$q$
with x as (
  select l.id, coalesce(nullif(btrim(l.title), ''), 'An untitled launch') as title,
         l.launch_date, (l.launch_date - current_date) as days_away,
         (select count(*) from public.launch_product_readiness r
           where r.launch_id = l.id and r.company_entity_id = l.company_entity_id) as products,
         (select count(*) from public.launch_channel_items i
           where i.launch_id = l.id and i.company_entity_id = l.company_entity_id) as items
    from public.launch_calendar l
   where l.company_entity_id = {{company}}
     and l.archived_at is null
     and l.launch_date >= current_date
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
               when i.scheduled_date < current_date then ' · scheduled ' || public.silo_day_count(current_date - i.scheduled_date) || ' ago'
               when i.scheduled_date = current_date then ' · scheduled today'
               else ' · scheduled in ' || public.silo_day_count(i.scheduled_date - current_date) end as detail,
       coalesce(nullif(btrim(l.title), ''), 'no launch') as record,
       case when i.scheduled_date <= current_date then 'warn' else 'ok' end as tone,
       'Open in Launch Calendar' as open_label,
       '/v2/launch-calendar.html' as open_href,
       (i.assigned_to = auth.uid() or (i.assigned_to is null and i.created_by = auth.uid())) as is_mine
  from public.launch_channel_items i
  left join public.launch_calendar l
    on l.id = i.launch_id
   and l.company_entity_id = i.company_entity_id
 where i.company_entity_id = {{company}}
   and coalesce(i.status, '') <> 'done'
   and i.scheduled_date between current_date - 14 and current_date + 14
 order by i.scheduled_date, i.item_title
 limit 12
$q$),

('mktg.quiet.checked', null, 'marketing', 90, 'quiet',
 null, null,
$q$
select 'Looked at ' || (select count(*) from public.launch_channel_items where company_entity_id = {{company}} and scheduled_date between current_date - 14 and current_date + 14)
       || ' scheduled items across ' || (select count(*) from public.launch_calendar where company_entity_id = {{company}} and archived_at is null and launch_date between current_date - 14 and current_date + 45)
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
 where company_entity_id = {{company}} and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled') and due_date < current_date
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
               when due_date < current_date then ' · past its due date by ' || public.silo_day_count(current_date - due_date)
               else ' · due in ' || public.silo_day_count(due_date - current_date) end
       || ' · raised ' || public.silo_day_count(current_date - created_at::date) || ' ago' as detail,
       coalesce('invoice ' || nullif(btrim(invoice_number), ''), 'request ' || left(id::text, 8)) as record,
       case when due_date < current_date then 'neg' else 'warn' end as tone,
       'Open in Request Manager' as open_label,
       '/v2/request_manager.html' as open_href,
       (assigned_to = auth.uid() or (assigned_to is null and created_by = auth.uid())) as is_mine
  from public.payment_requests
 where company_entity_id = {{company}}
   and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')
 order by coalesce(due_date, created_at::date), coalesce(amount_due, 0) desc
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
     and p.expected_arrival_date < current_date
     and coalesce(o.is_open, true)
)
select case
         when late_orders = 0 then 'Every open order is inside its arrival date.'
         when late_orders = 1 then 'One open order is past the date it was due to arrive.'
         else late_orders || ' open orders are past the date they were due to arrive.'
       end as headline,
       case
         when late_orders = 0 then 'Nothing to chase'
         else 'The oldest was due ' || public.silo_day_count(current_date - oldest) || ' ago'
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
       || ' · ' || public.silo_day_count(current_date - p.expected_arrival_date) || ' ago' as detail,
       coalesce(f.factory_name, 'no factory') as record,
       case when current_date - p.expected_arrival_date > 60 then 'neg' else 'warn' end as tone,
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
   and p.expected_arrival_date < current_date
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
