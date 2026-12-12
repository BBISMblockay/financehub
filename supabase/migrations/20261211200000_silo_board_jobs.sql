-- v4 PR 2: the board stops being four department lists and becomes ONE JOB.
--
-- Blake, 2026-12-11 17:45, on the page PR 1 shipped: "This page looks like
-- just suite department lists. Not great. Or even close to our plan." He is
-- right, and the sharpest statement of why is that THE SUITE TABS WERE THE
-- FAILURE. The whole premise of v4 is that you should not have to decide
-- whether "can we still run Friday's drop?" is a Marketing, Buying or Finance
-- question -- it is all three -- and a tab strip makes you decide exactly that
-- before you read anything.
--
-- So a board is now a JOB: one question, one decision with its trade-off, and
-- numbered evidence rows, each of which carries the query that produced it and
-- the rows it returned. A claim you cannot open is a claim you have to trust.
--
-- WHAT IS NEW, AND WHAT IS NOT. The safety argument is unchanged and is the
-- reason this is data and not generated code: a block is still one declared
-- SELECT, written only by a migration, with no write policy and no writing
-- function, run through chat_run_readonly_query as the person reading it. The
-- page still costs no model call. What is added is the grouping (a job), three
-- kinds (decision, evidence, moved), and the fact that the page now SHOWS each
-- block's own query text rather than only its answer.
--
-- GENERIC BY CONSTRUCTION. Every query below works on any workspace: the
-- launch it picks is whichever is nearest, the giveaway check is "a SKU that
-- appears under two listings, one of which says free", the cash check is "a
-- balance that equals the day's pending rows", and the cost check counts the
-- workspace's own products. No company, entity_key or id appears anywhere.

create table if not exists public.silo_board_jobs (
  id uuid primary key default gen_random_uuid(),
  job_key text not null unique,
  -- NULL = every workspace, the same rule the blocks use.
  company_entity_id uuid references public.entities(id) on delete cascade,
  -- The question the job answers, in the words a person would ask it.
  question text not null,
  slot integer not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_board_jobs_question_len check (length(btrim(question)) between 6 and 120),
  constraint silo_board_jobs_slot_range check (slot between 0 and 10000)
);

alter table public.silo_board_jobs enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.silo_board_jobs'::regclass
                    and p.polname = 'silo_board_jobs_read') then
    create policy silo_board_jobs_read on public.silo_board_jobs
      for select to authenticated
      using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
  end if;
end $$;

revoke all on table public.silo_board_jobs from anon;
grant select on table public.silo_board_jobs to authenticated;
revoke insert, update, delete on table public.silo_board_jobs from authenticated;

comment on table public.silo_board_jobs is
  'One row per job the board answers: a question, and the blocks in silo_board_blocks that carry its decision and evidence. Written by migration only -- no write policy, no write grant. 20261211200000.';

-- The blocks table gains the grouping and the three new kinds. A block now
-- belongs EITHER to a job (the v4 page) or to a suite (the PR 1 lists, kept in
-- place but switched off below), and the CHECK says so rather than leaving a
-- row that belongs to neither.
alter table public.silo_board_blocks add column if not exists job_key text;
alter table public.silo_board_blocks alter column suite drop not null;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.silo_board_blocks'::regclass
                    and conname = 'silo_board_blocks_belongs') then
    alter table public.silo_board_blocks
      add constraint silo_board_blocks_belongs
      check (suite is not null or job_key is not null);
  end if;
end $$;

alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_kind_check;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_kind_check
  check (kind in ('lead', 'queue', 'numbers', 'bars', 'quiet',
                  -- v4: the decision and what stands behind it.
                  --   decision  headline, tradeoff
                  --   evidence  claim                     (detail extra)
                  --   moved     label, value              (note extra)
                  --   followup  label, open_href
                  -- 'followup' is carried here as well as in 20261211230000,
                  -- which is the file that introduces it. The composed rebuild
                  -- replays every migration in version order in ONE
                  -- transaction, so this ADD CONSTRAINT runs again while the
                  -- follow-up block that later file inserted already exists --
                  -- and a constraint this file re-adds without it would fail
                  -- the whole rebuild. Same class as the cascade drops above.
                  'decision', 'evidence', 'moved', 'followup', 'link',
                  -- coverage: 20261212080000. Listed here because the rebuild
                  -- replays this file after that one's rows exist.
                  'coverage', 'match'));

-- A decision carries no heading either: it IS the heading.
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_title_len;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_title_len
  check (kind in ('quiet', 'decision', 'followup', 'link')
         or (title is not null and length(btrim(title)) between 2 and 80));

create index if not exists silo_board_blocks_job_idx
  on public.silo_board_blocks (job_key, slot) where active;

comment on column public.silo_board_blocks.job_key is
  'The job this block belongs to (silo_board_jobs.job_key). A block has a job or a suite; the v4 page reads jobs. 20261211200000.';

-- The launch the job is about, picked the same way for every workspace: a
-- launch with products that cannot sell first, then one with nothing linked at
-- all, then whichever is nearest. One row per company, so a block reads it
-- instead of carrying its own copy of the picker -- three copies of a picker
-- is three places for them to drift apart.
create or replace view public.silo_next_launch_v as
select distinct on (c.company_entity_id)
  c.company_entity_id,
  c.id                                                   as launch_id,
  coalesce(nullif(btrim(c.title), ''), 'An untitled launch') as launch_title,
  c.launch_date,
  coalesce(nullif(btrim(c.status), ''), 'no status')     as launch_status,
  c.updated_at,
  (c.launch_date - (select public.silo_business_today())) as days_to_launch,
  coalesce(s.products, 0)                                as products,
  coalesce(s.blocked, 0)                                 as blocked,
  coalesce(s.missing, 0)                                 as missing,
  s.stock_as_of,
  coalesce(i.items, 0)                                   as items,
  coalesce(i.items_open, 0)                              as items_open,
  i.item_owner
from public.launch_calendar c
left join lateral (
  select count(r.readiness_id)                                      as products,
         count(r.readiness_id) filter (where not r.is_sellable)     as blocked,
         count(r.readiness_id) filter (where r.unknown_to_stock)    as missing,
         max(r.stock_as_of)                                         as stock_as_of
    from public.launch_stock_readiness_v r
   where r.launch_id = c.id
     and r.company_entity_id = c.company_entity_id
) s on true
left join lateral (
  select count(*)                                                   as items,
         count(*) filter (where coalesce(ci.status, '') not in ('done', 'posted', 'complete', 'cancelled')) as items_open,
         nullif(btrim(max(ci.owner)), '')                           as item_owner
    from public.launch_channel_items ci
   where ci.launch_id = c.id
     and ci.company_entity_id = c.company_entity_id
) i on true
where c.archived_at is null
  and c.launch_date between (select public.silo_business_today()) - 7
                        and (select public.silo_business_today()) + 21
order by c.company_entity_id,
         (coalesce(s.blocked, 0) > 0) desc,
         (coalesce(s.products, 0) = 0) desc,
         abs(c.launch_date - (select public.silo_business_today()));

alter view public.silo_next_launch_v set (security_invoker = true);

comment on view public.silo_next_launch_v is
  'The launch the v4 board is about, one row per company: blocked stock first, then nothing linked, then nearest. days_to_launch and the window are the company''s own day. security_invoker, so the launch tables'' RLS is the boundary. 20261211200000.';

grant select on public.silo_next_launch_v to authenticated;
revoke all on public.silo_next_launch_v from anon;

-- ===================================================================== job ==
insert into public.silo_board_jobs (job_key, company_entity_id, question, slot)
values ('job.launch', null, 'Can we still run the next launch?', 10)
on conflict (job_key) do update
  set question = excluded.question, slot = excluded.slot, active = true;

-- The PR 1 suite lists stay in the table and stop being read. They are not
-- deleted: they are the same declared queries, and the next surface that wants
-- a departmental list has them. The page reads jobs.
update public.silo_board_blocks set active = false where job_key is null;

-- ================================================================== blocks ==
-- Every block below is LEFT JOINED from a one-row source where it reads the
-- picked launch, so it answers even when a workspace has no launch dated at
-- all: a block that returns no row is skipped by the page, and a skipped
-- decision is a blank page that looks like an all-clear.
--
-- No apostrophe appears in any sentence these queries build. The text is a SQL
-- string literal inside a string literal, and an apostrophe there has to be
-- doubled; leaving the rule to a reviewer is how a block that passes the CHECK
-- still fails at the moment somebody reads the board.
insert into public.silo_board_blocks
  (block_key, company_entity_id, job_key, suite, slot, kind, title, subtitle, query)
values

('job.launch.decision', null, 'job.launch', null, 10, 'decision', null, null,
$q$
select coalesce(
         case
           when n.launch_id is null then 'No launch is dated in the next three weeks.'
           when n.products = 0 then n.launch_title || ' ' ||
             case when n.days_to_launch < 0 then 'went live ' || public.silo_day_count(n.days_to_launch) || ' ago'
                  when n.days_to_launch = 0 then 'goes live today'
                  else 'goes live in ' || public.silo_day_count(n.days_to_launch) end
             || ' with nothing linked to it.'
           when n.blocked = n.products then 'Nothing on ' || n.launch_title || ' can sell.'
           when n.blocked = 1 and n.products = 1 then 'The one product on ' || n.launch_title || ' cannot sell.'
           when n.blocked > 0 then n.blocked || ' of ' || n.products || ' products on ' || n.launch_title || ' cannot sell.'
           else n.launch_title || ' can sell everything on it.'
         end, 'No launch is dated in the next three weeks.') as headline,
       coalesce(
         case
           when n.launch_id is null then 'Nothing is in the window, so this board has no job today. That is an absence of launches, not an all clear on the rest of the business.'
           when n.products = 0 then
             'Nothing in SILO can check what it promises against stock. '
             || case when n.items = 0 then 'No scheduled item is on it either.'
                     when n.items_open = 0 then 'Its ' || n.items || ' scheduled items are all done.'
                     else n.items_open || ' of its ' || n.items || ' scheduled items are still open'
                          || case when n.item_owner is null then '.' else ', and ' || n.item_owner || ' owns them.' end end
             || ' Linking its products takes a minute. Running it unlinked means the promise in its title is unverified, which is a record nobody finished rather than proof the launch is off.'
           when n.blocked > 0 then
             'Pull those products off the launch, or run it short. Stock is read from the snapshot, not from the purchase order status, so an order marked received with no units still counts as nothing to sell'
             || case when n.missing > 0 then ', and ' || n.missing || ' of them are not in the snapshot at all.' else '.' end
           else 'Measured against the stock snapshot rather than the purchase order status. Margin is not part of this: see the cost line below.'
         end, 'Nothing is in the window, so this board has no job today.') as tradeoff,
       case when n.launch_id is null then null else 'Open in Launch Calendar' end as open_label,
       case when n.launch_id is null then null else '/v2/launch-calendar.html' end as open_href
  from (select 1 as one) z
  left join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$),

('job.launch.ev.record', null, 'job.launch', null, 20, 'evidence', 'Launch record', null,
$q$
select coalesce(
         case when n.launch_id is null then 'There is no launch record to read in the window.'
              else 'The record reads ' || n.launch_status || ', was last touched '
                   || public.silo_day_count((select public.silo_business_today())
                        - (n.updated_at at time zone (select public.silo_business_timezone()))::date)
                   || ' ago, and carries ' || n.products || ' products and ' || n.items || ' scheduled items.' end,
         'There is no launch record to read in the window.') as claim,
       coalesce(n.launch_title || ' · ' || to_char(n.launch_date, 'Mon FMDD')
         || case when n.products = 0 then ' · nothing linked, which is a container nobody carried through rather than an empty launch' else '' end
         || case when n.item_owner is null then '' else ' · ' || n.item_owner end, 'launch_calendar') as detail,
       'Open in Launch Calendar' as open_label,
       '/v2/launch-calendar.html' as open_href
  from (select 1 as one) z
  left join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$),

('job.launch.ev.stock', null, 'job.launch', null, 30, 'evidence', 'Stock on it', null,
$q$
select coalesce(
         case when n.launch_id is null then 'No launch, so no stock reading.'
              when n.products = 0 then 'No product is linked, so there is nothing to measure against stock.'
              when n.blocked = 0 then 'Every product on it has units in the snapshot.'
              else n.blocked || ' of its ' || n.products || ' products have no units in the snapshot'
                   || case when n.missing = 1 then ', and one of them is not in the snapshot at all.'
                           when n.missing > 1 then ', and ' || n.missing || ' of them are not in the snapshot at all.'
                           else '.' end end,
         'No launch, so no stock reading.') as claim,
       coalesce('Snapshot taken ' || to_char(coalesce(n.stock_as_of,
                    (select max(i.snapshot_at) from public.inventory_on_hand_current_v i
                      where i.company_entity_id = {{company}})) at time zone (select public.silo_business_timezone()), 'Mon FMDD HH24:MI')
                || ' · counted across every location it holds, not the web store alone',
                'No snapshot time to quote') as detail,
       'Open in Inventory' as open_label,
       '/v2/inventory.html' as open_href
  from (select 1 as one) z
  left join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$),

('job.launch.ev.giveaway', null, 'job.launch', null, 40, 'evidence', 'Giveaways that share a SKU', null,
$q$
with t as (
  select i.variant_sku, i.product_title, sum(i.total_available_quantity) as units,
         (i.product_title ~* '\y(free|gift|giveaway)\y') as is_free
    from public.inventory_on_hand_current_v i
   where i.company_entity_id = {{company}}
     and nullif(btrim(i.variant_sku), '') is not null
   group by i.variant_sku, i.product_title),
g as (
  select t.variant_sku,
         max(t.units) as pool,
         min(t.product_title) filter (where t.is_free) as free_title,
         min(t.product_title) filter (where not t.is_free) as sold_title
    from t
   group by t.variant_sku
  having count(*) filter (where t.is_free) > 0
     and count(*) filter (where not t.is_free) > 0
     and max(t.units) > 0)
select case when count(*) = 0 then 'No giveaway listing with units in stock shares a SKU with a product you sell.'
            when count(*) = 1 then 'One giveaway listing shares its SKU with a product you sell, so the promo and the product take from the same units.'
            else count(*) || ' giveaway listings with units in stock share a SKU with a product you sell, so each pair takes from the same units.' end as claim,
       coalesce((select g2.free_title || ' and ' || g2.sold_title || ' · ' || g2.pool::bigint || ' units in one pool'
                   from g g2 order by g2.pool desc nulls last limit 1),
                'Checked every SKU in the stock snapshot') as detail,
       'Open in Inventory' as open_label,
       '/v2/inventory.html' as open_href
  from g
$q$),

('job.launch.ev.ap', null, 'job.launch', null, 50, 'evidence', 'Money behind it', null,
$q$
select case when z.open_n = 0 then 'No request is waiting to be paid.'
            else '$' || to_char(z.amount, 'FM999,999,999') || ' is waiting to be paid across ' || z.open_n || ' requests'
                 || case when z.past = 0 then ', none of them past a due date.'
                         when z.past = 1 then ', one of them past its due date.'
                         else ', ' || z.past || ' of them past their due date.' end
                 -- An amount nobody has filled in is not nothing. Summed as
                 -- zero it leaves a bill out of a figure that still reads like
                 -- the whole of what is owed.
                 || case when z.no_amount = 0 then ''
                         when z.no_amount = 1 then ' One of them carries no amount, so it is not in that figure.'
                         else ' ' || z.no_amount || ' of them carry no amount, so they are not in that figure.' end end as claim,
       'A discount weekend is a money question as well as a marketing one' as detail,
       'Open in Request Manager' as open_label,
       '/v2/request_manager.html' as open_href
  from (select count(*) as open_n,
               coalesce(sum(amount_due), 0) as amount,
               count(*) filter (where amount_due is null) as no_amount,
               count(*) filter (where due_date < (select public.silo_business_today())) as past
          from public.payment_requests
         where company_entity_id = {{company}}
           and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')) z
$q$),

('job.launch.ev.cash', null, 'job.launch', null, 60, 'evidence', 'What the bank feed says', null,
$q$
with d as (
  select a.id, a.name, a.mask, a.current_balance as balance, a.balance_updated_at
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
select case when (select count(*) from m) = 0 then 'No bank account is connected, so cash is not on this board.'
            when (select count(*) from m where mirrors) > 0
              then 'A connected balance is the exact mirror of its pending rows, so cash cannot be stated from it today.'
            -- A balance of NULL is a balance NOBODY HAS REPORTED: a freshly
            -- connected account, or one whose last sync did not come back.
            -- Read as zero it is silently left out of a total that still reads
            -- like the whole of cash, which is the one way this sentence could
            -- be wrong without looking wrong.
            when (select count(*) from m where balance is null) > 0
              then case when (select count(*) from m where balance is null) = 1
                          then 'One connected account has not reported a balance, so cash cannot be stated today.'
                        else (select count(*) from m where balance is null)
                             || ' connected accounts have not reported a balance, so cash cannot be stated today.' end
            else 'Cash reads $' || to_char((select sum(balance) from m), 'FM999,999,999') || ' across the connected accounts.' end as claim,
       coalesce((select 'Account ' || m.mask || ' reads $' || to_char(m.balance, 'FM999,999,999.00')
                        || ' against ' || m.pending_n || ' pending rows of $' || to_char(m.pending_sum, 'FM999,999,999.00')
                        || ' · pending is reported beside cash, never subtracted from it'
                   from m where m.mirrors order by abs(m.balance) desc limit 1),
                'Pending is reported beside cash, never subtracted from it')
         || ' · read across ' || (select count(*) from m) || ' cash accounts'
         || case when (select count(*) from m where balance is null) = 0 then ''
                 else ' · ' || (select count(*) from m where balance is null)
                      || ' of them have reported no balance at all' end as detail,
       'Open in Transactions' as open_label,
       '/v2/transactions.html' as open_href
$q$),

('job.launch.ev.cost', null, 'job.launch', null, 70, 'evidence', 'Why margin is not quoted', null,
$q$
select case when z.total = 0 then 'No product is in the catalogue, so margin cannot be quoted.'
            when z.priced = 0 then 'Unit cost is set on none of the ' || to_char(z.total, 'FM999,999,999') || ' products, so margin is not quoted here.'
            else 'Unit cost is set on ' || to_char(z.priced, 'FM999,999,999') || ' of ' || to_char(z.total, 'FM999,999,999') || ' products, so margin is not quoted here.' end as claim,
       'A discount needs a cost to judge. SILO says what it cannot stand behind rather than quoting it anyway.' as detail,
       'Open in Product Margin' as open_label,
       '/v2/product-margin.html' as open_href
  from (select count(*) as total,
               count(*) filter (where coalesce(unit_cost, 0) > 0) as priced
          from public.products_master
         where company_entity_id = {{company}}) z
$q$),

('job.launch.moved', null, 'job.launch', null, 80, 'moved', 'What moved since yesterday', null,
$q$
select 'Requests raised' as label,
       to_char(count(*), 'FM999,999,999') as value,
       '$' || to_char(coalesce(sum(amount_due), 0), 'FM999,999,999') || ' in 24 hours' as note
  from public.payment_requests
 where company_entity_id = {{company}} and created_at > now() - interval '24 hours'
union all
select 'Orders yesterday',
       to_char(count(*), 'FM999,999,999'),
       '$' || to_char(coalesce(sum(total_price), 0), 'FM999,999,999')
  from public.shopify_orders
 where company_entity_id = {{company}}
   and (created_at at time zone (select public.silo_business_timezone()))::date
       = (select public.silo_business_today()) - 1
union all
select 'Purchase orders touched',
       to_char(count(*), 'FM999,999,999'),
       count(*) filter (where expected_arrival_date < (select public.silo_business_today()))::text || ' of them already late'
  from public.po_headers
 where company_entity_id = {{company}} and updated_at > now() - interval '24 hours'
union all
select 'Stock snapshot',
       coalesce(to_char(max(snapshot_at) at time zone (select public.silo_business_timezone()), 'HH24:MI'), 'never'),
       to_char(count(*), 'FM999,999,999') || ' rows read'
  from public.inventory_on_hand_current_v
 where company_entity_id = {{company}}
$q$),

('job.launch.quiet', null, 'job.launch', null, 90, 'quiet', null, null,
$q$
select 'Also checked and not raised here: ' || (select count(*) from public.po_headers where company_entity_id = {{company}})
       || ' purchase orders, ' || (select count(*) from public.launch_calendar where company_entity_id = {{company}} and archived_at is null and launch_date between (select public.silo_business_today()) - 7 and (select public.silo_business_today()) + 21)
       || ' launches in the window, of which ' || (select count(*) from public.launch_calendar c where c.company_entity_id = {{company}} and c.archived_at is null and c.launch_date between (select public.silo_business_today()) - 7 and (select public.silo_business_today()) + 21 and not exists (select 1 from public.launch_product_readiness r where r.launch_id = c.id and r.company_entity_id = c.company_entity_id))
       || ' have nothing linked to them at all. Everything on this page runs as whoever opens it, so what you can read here is what you could query yourself.' as label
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
