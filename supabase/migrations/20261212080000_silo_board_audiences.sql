-- v4 PR 5: one page, three loops -- the board gets an AUDIENCE, and a lens that
-- says what nothing is watching.
--
-- Blake, 2026-12-12, on the ring: "we just need to make morphing generative
-- cool and legit and specific to that person etc department and person", then
-- the correction that settles the shape of it: "Should be owner executive
-- cant just be one person?" So the switcher names an AUDIENCE, never an
-- individual. A person's name appears on this board only where a record names
-- them, which is the same rule the suite board was held to on 2026-12-11.
--
-- WHAT AN AUDIENCE IS, AND WHAT IT IS NOT. It is which loop you are looking
-- at. It is NOT a permission boundary and this migration does not pretend
-- otherwise: every block still runs through chat_run_readonly_query as
-- whoever opened the page, so what any audience shows you is what you could
-- query yourself, and switching audience cannot widen that by one row. RLS
-- today separates COMPANIES, not departments; read-side department policies
-- are their own piece of work and are not claimed here.
--
-- THREE THINGS SHIP.
--
--   1. silo_board_jobs.audience (+ audience_label), so the page can draw a
--      switcher from data instead of a branch in shared code.
--   2. A SECOND loop, job.money, for the executive audience: what is owed,
--      what the bank will say, what is still coming, and what can be priced,
--      with the four hand-offs between them measured the same way the launch
--      loop measures its own. The money checks were already on this page as
--      evidence nothing wired in -- Blake, on the launch verdict: "Keep
--      workspace-wide AP and cash warnings out of the launch verdict unless
--      they actually affect it." They are not a hand-off IN a launch. They are
--      a loop of their own.
--   3. COVERAGE. Blake: "Def cool how to ensure all be captured". A new block
--      kind, `coverage`, over a new table of AREAS: every area of the business
--      with how many checks watch it, how many of those a hand-off names, and
--      how often somebody asked about it. An area with no check reads "nothing
--      is watching it" -- the page is only honest if it can say where it is
--      blind.
--
-- GENERIC BY CONSTRUCTION. The areas are SILO's own vocabulary, shipped with
-- company_entity_id NULL exactly as the blocks are; every figure is measured
-- on the reader's own rows. No company, entity_key or id appears anywhere.

-- ---------------------------------------------------------------- audience

alter table public.silo_board_jobs
  add column if not exists audience text not null default 'owner';
alter table public.silo_board_jobs
  add column if not exists audience_label text;

alter table public.silo_board_jobs drop constraint if exists silo_board_jobs_audience_shape;
alter table public.silo_board_jobs
  add constraint silo_board_jobs_audience_shape
  check (length(btrim(audience)) between 2 and 40
         and (audience_label is null or length(btrim(audience_label)) between 2 and 40));

comment on column public.silo_board_jobs.audience is
  'Which loop this job belongs to: a switcher key, written only by migration. An audience is a VIEW, never a permission -- every block runs as whoever opens the page, so switching audience cannot widen what the reader can read by one row.';
comment on column public.silo_board_jobs.audience_label is
  'The word the switcher shows for this audience. Null falls back to the audience key.';

-- The launch loop is what an owner opens.
update public.silo_board_jobs
   set audience = 'owner', audience_label = 'Owner'
 where job_key = 'job.launch';

-- --------------------------------------------------------------- the areas

create table if not exists public.silo_board_areas (
  id uuid primary key default gen_random_uuid(),
  area_key text not null unique,
  company_entity_id uuid references public.entities(id) on delete cascade,
  label text not null,
  slot integer not null default 100,
  open_href text,
  -- A POSIX pattern matched against the text of a question somebody asked, so
  -- an area can say how much it was ASKED about beside how much is watched.
  -- Written only by migration, like every query on this board, and capped so
  -- no row can carry a pattern big enough to be the point of the query.
  ask_pattern text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_board_areas_label_len check (length(btrim(label)) between 2 and 60),
  constraint silo_board_areas_pattern_len check (length(btrim(ask_pattern)) between 2 and 160),
  constraint silo_board_areas_href_shape
    check (open_href is null
           or (open_href ~ '^/v2/[A-Za-z0-9._/-]+\.html$' and position('..' in open_href) = 0))
);

comment on table public.silo_board_areas is
  'The areas of the business Today reports coverage over: a label, the page that owns the work, and the pattern that recognises a question about it. Rows are written only by migration -- there is no write policy and no writing function -- and company_entity_id NULL ships an area to every workspace. 20261212080000.';

alter table public.silo_board_areas enable row level security;

drop policy if exists silo_board_areas_read on public.silo_board_areas;
create policy silo_board_areas_read on public.silo_board_areas
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));

revoke all on public.silo_board_areas from anon, authenticated;
grant select on public.silo_board_areas to authenticated;

create index if not exists silo_board_areas_slot_idx
  on public.silo_board_areas (slot, area_key)
  where active;

-- Which area a check watches. Loose text, like suite and job_key before it: a
-- check whose area is null is NOT quietly dropped from coverage, it is counted
-- and said out loud, because a check nobody has filed is exactly the thing a
-- coverage figure would otherwise hide.
alter table public.silo_board_blocks add column if not exists area_key text;
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_area_len;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_area_len
  check (area_key is null or length(btrim(area_key)) between 2 and 40);

comment on column public.silo_board_blocks.area_key is
  'The area of the business this check watches, for the coverage lens. Null is allowed and is reported as uncovered rather than ignored.';

-- The kind list, re-added in full. The composed rebuild replays every file in
-- version order in ONE transaction, so an earlier file re-adds this constraint
-- while this file's coverage rows already exist; a list without them would
-- fail the whole rebuild. Third time this class has had to be honoured.
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_kind_check;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_kind_check
  check (kind in ('lead', 'queue', 'numbers', 'bars', 'quiet',
                  --   decision  headline, tradeoff
                  --   evidence  claim                            (detail extra)
                  --   moved     label, value                     (note extra)
                  --   followup  label, open_href
                  --   link      from_key, to_key, state          (mark extra)
                  --   coverage  area, checks, wired, asks, state  (open_href, note extra)
                  'decision', 'evidence', 'moved', 'followup', 'link', 'coverage', 'match'));

comment on constraint silo_board_blocks_kind_check on public.silo_board_blocks is
  'The kinds v2/today-board.js can draw. coverage (area, checks, wired, asks, state) added 20261212080000.';

-- A block has had to belong to a suite or a job since 20261211200000, and the
-- suite column allows four names only. The coverage block belongs to NEITHER
-- on purpose: it is not about one question, and it is not one of the four
-- department boards this page replaced. So the rule gains one exemption rather
-- than the block being filed somewhere untrue to make the rule pass.
-- 20261211200000 adds this constraint only when it is absent, so a rebuild
-- that replays both files in order ends with this definition.
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_belongs;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_belongs
  check (suite is not null or job_key is not null or kind = 'coverage');

-- The areas themselves. Fourteen, each naming the page that owns the work and
-- the pattern that recognises a question about it. These are SILO's own
-- vocabulary, not any company's: they ship with no company, exactly as the
-- blocks do, and a workspace that wants its own area is one more ROW.
insert into public.silo_board_areas (area_key, company_entity_id, label, slot, open_href, ask_pattern)
values
  ('launches',   null, 'Launches',                10, '/v2/launch-calendar.html',     'launch|\ydrop\y|teaser|go.?live'),
  ('stock',      null, 'Stock and inventory',     20, '/v2/inventory-overview.html',  '\ystock|inventor|on.?hand|sellable|\yskus?\y'),
  ('purchasing', null, 'Purchasing and orders',   30, '/v2/po-report.html',           'purchase.?order|\ypos?\y|vendor|factor|reorder|buy.?plan|landed'),
  ('sales',      null, 'Sales and orders',        40, '/v2/bi-sales-overview.html',   'sales|revenue|orders|best.?sell|top.?sell|aov'),
  ('marketing',  null, 'Marketing and ads',       50, '/v2/marketing-overview.html',  '\yads?\y|marketing|roas|\ymer\y|spend|klaviyo|campaign|creative'),
  ('affiliates', null, 'Affiliates',              60, '/v2/affiliates/index.html',    'affiliate|influencer|ambassador|commission'),
  ('ap',         null, 'Money owed',              70, '/v2/request_manager.html',     'payment.?request|invoice|payable|owed|past.?due|\yap\y'),
  ('cash',       null, 'Cash and banking',        80, '/v2/transactions.html',        '\ycash\y|bank.?(balance|account|feed)|plaid|cleared|pending.?debit'),
  ('cost',       null, 'Product cost and margin', 90, '/v2/product-margin.html',      'margin|unit.?cost|\ycogs\y|cost.?per.?item'),
  ('returns',    null, 'Returns',                100, '/v2/returns-overview.html',    'refund|\yrma\y|return.?rate|\yreturns\y|\yredo\y'),
  ('seo',        null, 'Search and SEO',          110, '/v2/seo-overview.html',        '\yseo\y|keyword|search.?console|ranking|organic.?search'),
  ('customers',  null, 'Customers',               120, '/v2/customers.html',          'customer|\yltv\y|cohort|repeat.?purchase|churn'),
  ('close',      null, 'Accounting close',        130, '/v2/accounting-month-end.html','month.?end|\yclose\y|journal|\ybooks\y|reconcil|quickbooks|\yqbo\y|p.?&.?l'),
  ('team',       null, 'Team and tasks',          140, '/v2/tasks.html',              '\ytasks?\y|assign|who.?owns|headcount|\yteam\y')
on conflict (area_key) do update
  set label = excluded.label,
      slot = excluded.slot,
      open_href = excluded.open_href,
      ask_pattern = excluded.ask_pattern,
      active = true;

-- The checks that already ship, filed under the area each one watches. An
-- UPDATE by key: a block this file does not know about keeps its null area and
-- is reported as uncovered, which is the honest answer.
update public.silo_board_blocks set area_key = 'launches'
 where block_key in ('job.launch.decision', 'job.launch.ev.record', 'job.launch.moved',
                     'job.launch.quiet', 'job.launch.followup', 'job.launch.links');
update public.silo_board_blocks set area_key = 'stock'      where block_key = 'job.launch.ev.stock';
update public.silo_board_blocks set area_key = 'marketing'  where block_key = 'job.launch.ev.giveaway';
update public.silo_board_blocks set area_key = 'ap'         where block_key = 'job.launch.ev.ap';
update public.silo_board_blocks set area_key = 'cash'       where block_key = 'job.launch.ev.cash';
update public.silo_board_blocks set area_key = 'cost'       where block_key = 'job.launch.ev.cost';

-- ------------------------------------------------------- the second loop

-- The executive audience. The money checks have been on this page since PR 2
-- as evidence no hand-off named; here they are the loop. Four hand-offs, each
-- measured on the workspace's own rows:
--
--   owed  -> cash    can what is owed be covered by what the bank states
--   cash  -> orders  what is still to be owed, because an order is a bill
--   orders-> cost    whether what arrives can be priced at all
--   cost  -> owed    whether every open request even carries an amount
--
-- The fourth is the one that keeps the first honest: a request with no amount
-- is missing from the figure the first hand-off compares, so the loop says so
-- rather than reading a short total as good news.
insert into public.silo_board_jobs (job_key, company_entity_id, question, slot, audience, audience_label)
values ('job.money', null, 'Is the money moving?', 20, 'executive', 'Executive')
on conflict (job_key) do update
  set question = excluded.question,
      slot = excluded.slot,
      audience = excluded.audience,
      audience_label = excluded.audience_label,
      active = true;

insert into public.silo_board_blocks
  (block_key, company_entity_id, job_key, suite, slot, kind, title, subtitle, area_key, query)
values

('job.money.decision', null, 'job.money', null, 10, 'decision', null,
 'what is owed, against what a connected account has actually reported', 'ap',
$q$
with r as (
  select count(*) as open_n,
         coalesce(sum(amount_due), 0) as amount,
         count(*) filter (where amount_due is null) as no_amount,
         count(*) filter (where due_date < (select public.silo_business_today())) as past
    from public.payment_requests
   where company_entity_id = {{company}}
     and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')),
d as (
  select a.id, a.current_balance as balance
    from public.plaid_accounts a
   where a.company_entity_id = {{company}} and a.type = 'depository'),
p as (
  select t.plaid_account_id, count(*) as n, sum(t.amount) as pending
    from public.card_transactions t
    join d on d.id = t.plaid_account_id
   where coalesce(t.provider_status, '') = 'pending'
   group by t.plaid_account_id),
-- The SAME three refusals the bank check makes, in the same order: no
-- account, a balance nobody reported, and a balance that is the exact mirror
-- of its own pending rows. A decision that quoted a figure its own evidence
-- refuses to state would be the board contradicting itself on one screen --
-- which it did, on production, the first time this ran.
a as (
  select count(*) as accounts,
         count(*) filter (where d.balance is null) as unreported,
         count(*) filter (where p.n > 0 and d.balance is not null
                          and abs(d.balance + p.pending) < 1) as mirrors,
         coalesce(sum(d.balance), 0) as stated
    from d left join p on p.plaid_account_id = d.id)
select case
         when (select open_n from r) = 0 then 'Nothing is waiting to be paid.'
         when (select accounts from a) = 0
           then '$' || to_char((select amount from r), 'FM999,999,999') || ' is owed and no bank account is connected, so nothing here says it can be covered.'
         when (select unreported from a) > 0
           then '$' || to_char((select amount from r), 'FM999,999,999') || ' is owed and a connected account has reported no balance, so nothing here says it can be covered.'
         when (select mirrors from a) > 0
           then '$' || to_char((select amount from r), 'FM999,999,999') || ' is owed and the bank balance cannot be stated today, so nothing here says it can be covered.'
         when (select stated from a) < (select amount from r)
           then '$' || to_char((select amount from r), 'FM999,999,999') || ' is owed against '
                || (select case when stated < 0 then '-$' else '$' end || to_char(abs(stated), 'FM999,999,999') from a)
                || ' the bank has stated.'
         else '$' || to_char((select amount from r), 'FM999,999,999') || ' is owed and the bank states $' || to_char((select stated from a), 'FM999,999,999') || '.'
       end as headline,
       case
         when (select open_n from r) = 0 then 'Nothing is owed, so nothing here is waiting on money'
         else (select case when past = 0 then 'None of it is past a due date'
                           when past = 1 then 'One request is past its due date'
                           else past || ' requests are past their due date' end from r)
              || (select case when no_amount = 0 then ''
                              when no_amount = 1 then ' · one carries no amount, so it is not in that figure'
                              else ' · ' || no_amount || ' carry no amount, so they are not in that figure' end from r)
              || ' · pending debits are reported beside cash, never subtracted from it'
       end as tradeoff,
       'Open in Request Manager' as open_label,
       '/v2/request_manager.html' as open_href
$q$),

('job.money.ev.owed', null, 'job.money', null, 20, 'evidence', 'What is owed',
 'Only requests nobody has paid, rejected or cancelled.', 'ap',
$q$
select case when z.open_n = 0 then 'No request is waiting to be paid.'
            else '$' || to_char(z.amount, 'FM999,999,999') || ' is waiting to be paid across '
                 || to_char(z.open_n, 'FM999,999,999') || ' requests'
                 || case when z.past = 0 then ', none of them past a due date.'
                         when z.past = 1 then ', one of them past its due date.'
                         else ', ' || to_char(z.past, 'FM999,999,999') || ' of them past their due date.' end
                 || case when z.no_amount = 0 then ''
                         when z.no_amount = 1 then ' One carries no amount, so it is not in that figure.'
                         else ' ' || to_char(z.no_amount, 'FM999,999,999') || ' carry no amount, so they are not in that figure.' end end as claim,
       case when z.oldest is null then 'Nothing is past a due date'
            else 'The oldest past its due date was due ' || public.silo_day_count((select public.silo_business_today()) - z.oldest) || ' ago' end as detail,
       'Open in Request Manager' as open_label,
       '/v2/request_manager.html' as open_href
  from (select count(*) as open_n,
               coalesce(sum(amount_due), 0) as amount,
               count(*) filter (where amount_due is null) as no_amount,
               count(*) filter (where due_date < (select public.silo_business_today())) as past,
               min(due_date) filter (where due_date < (select public.silo_business_today())) as oldest
          from public.payment_requests
         where company_entity_id = {{company}}
           and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')) z
$q$),

('job.money.ev.cash', null, 'job.money', null, 30, 'evidence', 'What the bank states',
 'Only depository accounts, and pending rows are not subtracted.', 'cash',
$q$
with d as (
  select a.id, a.mask, a.current_balance as balance
    from public.plaid_accounts a
   where a.company_entity_id = {{company}} and a.type = 'depository'),
p as (
  select t.plaid_account_id, count(*) as n, sum(t.amount) as pending
    from public.card_transactions t
    join d on d.id = t.plaid_account_id
   where coalesce(t.provider_status, '') = 'pending'
   group by t.plaid_account_id),
m as (
  select d.*, coalesce(p.n, 0) as pending_n, coalesce(p.pending, 0) as pending_sum,
         (coalesce(p.n, 0) > 0 and d.balance is not null
          and abs(d.balance + coalesce(p.pending, 0)) < 1) as mirrors
    from d left join p on p.plaid_account_id = d.id)
select case when (select count(*) from m) = 0 then 'No bank account is connected, so cash is not stated here.'
            when (select count(*) from m where mirrors) > 0
              then 'A connected balance is the exact mirror of its pending rows, so cash cannot be stated from it today.'
            when (select count(*) from m where balance is null) = 1
              then 'One connected account has reported no balance, so cash cannot be stated today.'
            when (select count(*) from m where balance is null) > 1
              then (select count(*) from m where balance is null) || ' connected accounts have reported no balance, so cash cannot be stated today.'
            else 'The bank states ' || (select case when sum(balance) < 0 then '-$' else '$' end
                                                || to_char(abs(sum(balance)), 'FM999,999,999') from m)
                 || ' across '
                 || (select case when count(*) = 1 then 'one account.' else count(*) || ' accounts.' end from m) end as claim,
       'Read across ' || (select case when count(*) = 1 then 'one cash account' else count(*) || ' cash accounts' end from m)
       || ' · ' || (select case when count(*) filter (where pending_n > 0) = 0 then 'none with pending rows'
                                when count(*) filter (where pending_n > 0) = 1 then 'one with pending rows'
                                else count(*) filter (where pending_n > 0) || ' with pending rows' end from m)
       || ', reported beside cash and never subtracted from it' as detail,
       'Open in Transactions' as open_label,
       '/v2/transactions.html' as open_href
$q$),

('job.money.ev.orders', null, 'job.money', null, 40, 'evidence', 'Bills still coming',
 'Only orders whose own status this workspace still counts as open.', 'purchasing',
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
         and lower(btrim(o.name)) = lower(btrim(coalesce(p.status, '')))
       order by o.is_active desc, o.sort_order
       limit 1
    ) o on true
   where p.company_entity_id = {{company}}
     and p.expected_arrival_date < (select public.silo_business_today())
     and coalesce(o.is_open, true))
select case when late_orders = 0 then 'Every open order is inside its arrival date.'
            when late_orders = 1 then 'One open order is past the date it was due to arrive, and it is still a bill.'
            else to_char(late_orders, 'FM999,999,999') || ' open orders are past the date they were due to arrive, and each is still a bill.' end as claim,
       case when late_orders = 0 then 'Nothing to chase'
            else 'The oldest was due ' || public.silo_day_count((select public.silo_business_today()) - oldest) || ' ago'
                 || case when awaiting_receipt = 1 then ' · one is waiting on a receipt being recorded'
                         when awaiting_receipt > 1 then ' · ' || to_char(awaiting_receipt, 'FM999,999,999') || ' are waiting on a receipt being recorded'
                         else '' end end as detail,
       'Open in PO Report' as open_label,
       '/v2/po-report.html' as open_href
  from x
$q$),

('job.money.ev.cost', null, 'job.money', null, 50, 'evidence', 'What can be priced',
 'Unit cost as the catalogue holds it, which is not a landed cost.', 'cost',
$q$
select case when z.total = 0 then 'No product is in the catalogue, so nothing here can be priced.'
            when z.priced = 0 then 'Unit cost is set on none of the ' || to_char(z.total, 'FM999,999,999') || ' products, so margin is not quoted anywhere on this board.'
            else 'Unit cost is set on ' || to_char(z.priced, 'FM999,999,999') || ' of ' || to_char(z.total, 'FM999,999,999') || ' products, so margin is not quoted anywhere on this board.' end as claim,
       'SILO says what it cannot stand behind rather than quoting it anyway' as detail,
       'Open in Product Margin' as open_label,
       '/v2/product-margin.html' as open_href
  from (select count(*) as total,
               count(*) filter (where coalesce(unit_cost, 0) > 0) as priced
          from public.products_master
         where company_entity_id = {{company}}) z
$q$),

('job.money.links', null, 'job.money', null, 15, 'link', null,
 'measured on your own rows each time the page looks', 'ap',
$q$
with r as (
  select count(*) as open_n, coalesce(sum(amount_due), 0) as amount,
         count(*) filter (where amount_due is null) as no_amount,
         count(*) filter (where due_date < (select public.silo_business_today())) as past
    from public.payment_requests
   where company_entity_id = {{company}}
     and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')),
d as (
  select a.id, a.current_balance as balance from public.plaid_accounts a
   where a.company_entity_id = {{company}} and a.type = 'depository'),
pe as (
  select t.plaid_account_id, count(*) as n, sum(t.amount) as pending
    from public.card_transactions t join d on d.id = t.plaid_account_id
   where coalesce(t.provider_status, '') = 'pending' group by t.plaid_account_id),
a as (
  select count(*) as accounts, count(*) filter (where d.balance is null) as unreported,
         count(*) filter (where pe.n > 0 and d.balance is not null
                          and abs(d.balance + pe.pending) < 1) as mirrors,
         coalesce(sum(d.balance), 0) as stated
    from d left join pe on pe.plaid_account_id = d.id),
o as (
  select count(*) as late_orders
    from public.po_headers p
    left join lateral (
      select o.is_open from public.po_status_options o
       where o.company_entity_id = p.company_entity_id
         and lower(btrim(o.name)) = lower(btrim(coalesce(p.status, '')))
       order by o.is_active desc, o.sort_order limit 1) o on true
   where p.company_entity_id = {{company}}
     and p.expected_arrival_date < (select public.silo_business_today())
     and coalesce(o.is_open, true)),
m as (
  select count(*) as total, count(*) filter (where coalesce(unit_cost, 0) > 0) as priced
    from public.products_master where company_entity_id = {{company}})

select 'job.money.ev.owed' as from_key, 'job.money.ev.cash' as to_key,
case when (select open_n from r) = 0 then 'flow'
when (select accounts from a) = 0 or (select unreported from a) > 0
or (select mirrors from a) > 0 then 'break'
when (select stated from a) < (select amount from r) then 'break'
when (select past from r) > 0 then 'weak' else 'flow' end as state,
case when (select open_n from r) = 0 then null
when (select accounts from a) = 0 then 'no account to cover it from'
when (select unreported from a) > 0 then 'a balance nobody reported'
when (select mirrors from a) > 0 then 'cash cannot be stated today'
when (select stated from a) < (select amount from r) then 'owed is more than the bank states'
when (select past from r) > 0 then (select to_char(past, 'FM999,999,999') || ' past a due date' from r)
else null end as mark
union all
select 'job.money.ev.cash', 'job.money.ev.orders',
case when (select late_orders from o) > 0 then 'weak' else 'flow' end,
case when (select late_orders from o) > 0
then (select to_char(late_orders, 'FM999,999,999') || ' orders past their arrival date' from o) else null end
union all
select 'job.money.ev.orders', 'job.money.ev.cost',
case when (select total from m) = 0 then 'break'
when (select priced from m) < (select total from m) then 'weak' else 'flow' end,
case when (select total from m) = 0 then 'nothing in the catalogue to price'
when (select priced from m) < (select total from m)
then (select 'cost on ' || to_char(priced, 'FM999,999,999') || ' of ' || to_char(total, 'FM999,999,999') from m)
else null end
union all
select 'job.money.ev.cost', 'job.money.ev.owed',
case when (select no_amount from r) > 0 then 'break' else 'flow' end,
case when (select no_amount from r) > 0
then (select to_char(no_amount, 'FM999,999,999') || ' requests carry no amount' from r) else null end
$q$),

('job.money.quiet', null, 'job.money', null, 90, 'quiet', null, null, 'ap',
$q$
select 'Also read and not raised here: '
       || (select to_char(count(*), 'FM999,999,999') from public.payment_requests where company_entity_id = {{company}} and coalesce(workflow_status, '') = 'paid')
       || ' requests already paid, '
       || (select to_char(count(*), 'FM999,999,999') from public.po_headers where company_entity_id = {{company}})
       || ' purchase orders in all, and '
       || (select to_char(count(*), 'FM999,999,999') from public.plaid_accounts where company_entity_id = {{company}})
       || ' connected accounts of every type. Every figure on this page ran as whoever opened it, so what you can read here is what you could query yourself.' as label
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

-- ------------------------------------------------------- the coverage lens

-- Blake: "Def cool how to ensure all be captured". This is the answer, and it
-- is the one block on the board whose job is to say where the board is BLIND.
--
-- Per area: how many checks watch it, how many of those a hand-off NAMES (a
-- check no hand-off names is never drawn on a loop -- that is the ring's own
-- rule, so coverage counts it the same way), and how many questions somebody
-- asked about it. A hand-off names a check as a QUOTED literal in its link
-- query, so that is what is looked for: the key wrapped in quotes, found with
-- position() -- not LIKE, where an underscore in a key is a wildcard, and not
-- the bare key, which would also find every key it is a prefix of. The three together are the useful shape: an area with asks
-- and no checks is where the next check belongs.
--
-- WHAT THE ASK FIGURE CAN AND CANNOT SEE, and it matters: silo_chat_audit_log
-- is readable row by row -- your own questions, or everybody's if you are an
-- exec or the owner -- and this query runs as whoever opened the page. So the
-- figure is the demand THE READER CAN SEE, not a claim about the workspace.
-- The subtitle says so inside the opened dock, where the rows are.
--
-- A question over 400 characters is not counted. Measured on production
-- 2026-12-12: the median question is 86 characters and 86 percent are under
-- 400; the rest are pasted reports and pasted SQL, which name every area at
-- once and inflated each of them by up to half. A pasted report is not
-- somebody asking about money owed.
--
-- Only an EVIDENCE block is a check here. A decision restates its evidence, and
-- moved, quiet and follow-up lines are summaries: one filed under an area
-- measures nothing about it, so counting it would call a blind area watched.
--
-- The last row is the one that keeps the rest honest: an active check filed
-- under no area is in none of the figures above it, so it is counted and named
-- rather than rounded away.
insert into public.silo_board_blocks
  (block_key, company_entity_id, job_key, suite, slot, kind, title, subtitle, area_key, query)
values

-- It belongs to no job and no suite: the page finds it by its kind, with no
-- job on it, and silo_board_blocks_belongs carries the exemption above.
('board.coverage', null, null, null, 10, 'coverage', 'What is watched',
 'Asks count the questions you can read, your own unless you are an exec.', null,
$q$
with b as (
select block_key, area_key, kind, query from public.silo_board_blocks
where active and (company_entity_id is null or company_entity_id = {{company}})),
w as (select coalesce(string_agg(query, ' '), '') as txt from b where kind = 'link'),
c as (
select block_key, area_key,
position(chr(39) || block_key || chr(39) in (select txt from w)) > 0 as wired
from b where kind = 'evidence'),
ar as (
select area_key, label, slot, open_href, ask_pattern from public.silo_board_areas
where active and (company_entity_id is null or company_entity_id = {{company}})),
d as (
select ar.area_key, count(q.id) as asks
from ar left join public.silo_chat_audit_log q
on q.company_entity_id = {{company}}
and (q.created_at at time zone (select public.silo_business_timezone()))::date
>= (select public.silo_business_today()) - 119
and length(coalesce(q.question, '')) <= 400
and coalesce(q.question, '') ~* ar.ask_pattern
group by ar.area_key),
t as (
select ar.label as area, ar.slot, ar.open_href,
count(c.block_key) as checks,
count(c.block_key) filter (where c.wired) as wired,
coalesce(max(d.asks), 0) as asks
from ar left join c on c.area_key = ar.area_key left join d on d.area_key = ar.area_key
group by ar.label, ar.slot, ar.open_href),
u as (select count(*) as loose from c
where area_key is null or area_key not in (select area_key from ar))
select z.area, z.checks, z.wired, z.asks, z.state, z.open_href, z.note from (
select case when checks = 0 then 0 when wired = 0 then 1 else 2 end as rk,
asks as ask_n, area,
to_char(checks, 'FM999,999,999') as checks,
to_char(wired, 'FM999,999,999') as wired,
to_char(asks, 'FM999,999,999') as asks,
case when checks = 0 then 'nothing is watching it'
when wired = 0 then 'watched, not on a loop'
else 'watched' end as state,
open_href,
null::text as note
from t
union all
select 3, 0, 'Checks filed under no area',
to_char(loose, 'FM999,999,999'), '0', '0', 'in none of the figures above',
null::text, 'a check with no area, or one this board does not list, is counted here and nowhere else'
from u where loose > 0) z
order by z.rk, z.ask_n desc, z.area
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

select public.attach_stamp_company_entity_id_triggers();
