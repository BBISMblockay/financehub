-- Today, the business as a CYCLE with its hand-offs (Blake 2026-12-14: "my goal
-- is keep the business gaps and breaks known where to connect and fill a loop
-- essentially"; signed-off mockup https://claude.ai/artifact/DKMKumnmXYUKBfRELj99pZ).
--
-- 1. silo_board_areas.slot now orders the shipped areas in the order work
--    moves through a business: launches, purchasing, stock, search,
--    marketing, affiliates, sales, customers, returns, cash, money owed,
--    product cost, close, team. Today draws them round a ring in slot order,
--    so neighbours are hand-offs. Only the shipped (NULL company) rows move; a
--    workspace's own area keeps the slot it was given.
--
-- 2. silo_area_handoffs: per pair of NEIGHBOURING areas, one declared SELECT
--    that measures whether work crosses from one to the next. One row:
--      state     'flow' | 'weak' | 'break'
--      label     a few words drawn on the ring at the hand-off (null on flow)
--      headline  one sentence the page leads with when the hand-off is pressed
--      n         how many records are stuck at it
--      open_href the page that owns the fix
--    Same contract and guard as silo_today_checks: it runs as the reader
--    through chat_run_readonly_query with {{company}} filled, so RLS is the
--    boundary and the ring costs no model call. A pair with no declared query
--    is drawn as a plain line: the page never draws a hand-off as flowing, or
--    broken, unless a query measured it. A workspace row overrides the shipped
--    one of the same pair.
--
-- Every day/company bound below is a scalar subquery in the WHERE clause, never
-- a CTE joined into the scan (20261214200000: a joined CTE cost 8.5 s under
-- RLS, past the API's 8 s cancel). Measured as a reader on Baseballism
-- 2026-12-14: 22 ms to 0.7 s each.
--
-- 20261215023700.

create table if not exists public.silo_area_handoffs (
  id uuid primary key default gen_random_uuid(),
  from_area text not null,
  to_area text not null,
  company_entity_id uuid references public.entities(id) on delete cascade,
  query text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_area_handoffs_area_len check (length(btrim(from_area)) between 2 and 40 and length(btrim(to_area)) between 2 and 40),
  constraint silo_area_handoffs_not_self check (from_area <> to_area),
  constraint silo_area_handoffs_query_shape check (
    length(query) between 20 and 8000
    and query ~* '^\s*(select|with)\s'
    and position(';' in query) = 0
    and position('{{company}}' in query) > 0
    and query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

create unique index if not exists silo_area_handoffs_one_per_scope
  on public.silo_area_handoffs (from_area, to_area, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid));

comment on table public.silo_area_handoffs is
  'Today''s business cycle: per pair of neighbouring areas, a declared SELECT returning one row (state flow|weak|break, label, headline, n, open_href). Runs as the reader through chat_run_readonly_query with {{company}} filled. company_entity_id NULL ships to every workspace; a workspace row overrides it. Written only by migration -- no write policy. 20261215023700.';

alter table public.silo_area_handoffs enable row level security;
drop policy if exists silo_area_handoffs_select on public.silo_area_handoffs;
create policy silo_area_handoffs_select on public.silo_area_handoffs
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
revoke all on table public.silo_area_handoffs from anon;
grant select on table public.silo_area_handoffs to authenticated;
revoke insert, update, delete on table public.silo_area_handoffs from authenticated;

-- --------------------------------------------------------- the cycle order
update public.silo_board_areas a
   set slot = v.slot
  from (values ('launches', 10), ('purchasing', 20), ('stock', 30), ('seo', 40), ('marketing', 50),
               ('affiliates', 60), ('sales', 70), ('customers', 80), ('returns', 90), ('cash', 100),
               ('ap', 110), ('cost', 120), ('close', 130), ('team', 140)) as v(area_key, slot)
 where a.area_key = v.area_key and a.company_entity_id is null and a.slot is distinct from v.slot;

-- ------------------------------------------------------ shipped hand-offs
insert into public.silo_area_handoffs (from_area, to_area, company_entity_id, query) values
('launches', 'purchasing', null, $q$
with l as (
  select c.id
    from public.launch_calendar c
   where c.company_entity_id = {{company}} and c.archived_at is null
     and c.launch_date between (select public.silo_business_today()) and (select public.silo_business_today()) + 60
     and not exists (select 1 from public.launch_stock_readiness_v v where v.launch_id = c.id and v.readiness_id is not null)
),
t as (select count(*)::int as n,
             count(*) filter (where c.launch_date <= (select public.silo_business_today()) + 14)::int as soon
        from l join public.launch_calendar c on c.id = l.id)
select case when t.soon > 0 then 'break' when t.n > 0 then 'weak' else 'flow' end as state,
       case when t.n = 0 then null
            when t.soon > 0 then t.soon || ' in 14 days, nothing linked'
            when t.n = 1 then '1 launch, nothing linked' else t.n || ' launches, nothing linked' end as label,
       case when t.n = 0 then 'Every launch in the next 60 days has products linked.'
            when t.soon = 1 then 'A launch in the next 14 days has nothing linked to buy or sell'
                 || case when t.n > 1 then ', and ' || (t.n - 1) || ' more in the next 60.' else '.' end
            when t.soon > 1 then t.soon || ' launches in the next 14 days have nothing linked to buy or sell'
                 || case when t.n > t.soon then ', and ' || (t.n - t.soon) || ' more in the next 60.' else '.' end
            when t.n = 1 then 'One launch in the next 60 days has nothing linked to buy or sell.'
            else t.n || ' launches in the next 60 days have nothing linked to buy or sell.' end as headline,
       t.n, '/v2/launch-calendar.html' as open_href
  from t
$q$),
('purchasing', 'stock', null, $q$
with o as (
  select distinct lower(btrim(so.name)) as s
    from public.po_status_options so
   where so.company_entity_id = {{company}} and so.is_active and coalesce(so.is_open, false)
),
t as (
  select (count(*) filter (where p.expected_arrival_date < (select public.silo_business_today())))::int as n,
         count(*)::int as open
    from public.po_headers p
   where p.company_entity_id = {{company}}
     and lower(btrim(coalesce(p.status, ''))) in (select s from o)
)
select case when t.n = 0 then 'flow' when t.n * 4 >= t.open then 'break' else 'weak' end as state,
       case when t.n = 0 then null when t.n = 1 then '1 PO past its date' else t.n || ' POs past their date' end as label,
       case when t.n = 0 then 'Every open purchase order is inside its expected date.'
            when t.n = 1 then 'One open purchase order is past its expected date, so its stock is not arriving when planned.'
            else t.n || ' open purchase orders are past their expected date, so their stock is not arriving when planned.' end as headline,
       t.n, '/v2/po-report.html' as open_href
  from t
$q$),
('cash', 'ap', null, $q$
with a as (
  select a.id, a.current_balance as balance
    from public.plaid_accounts a
   where a.company_entity_id = {{company}} and a.type = 'depository'
),
p as (
  select t.plaid_account_id, count(*) as n, sum(t.amount) as pending
    from public.card_transactions t
   where t.company_entity_id = {{company}}
     and t.plaid_account_id in (select id from a)
     and coalesce(t.provider_status, '') = 'pending'
   group by t.plaid_account_id
),
m as (
  select count(*)::int as accounts,
         (count(*) filter (where a.balance is null))::int as unstated,
         (count(*) filter (where coalesce(p.n, 0) > 0 and a.balance is not null and abs(a.balance + coalesce(p.pending, 0)) < 1))::int as mirrors
    from a left join p on p.plaid_account_id = a.id
)
select case when m.accounts = 0 or m.unstated > 0 or m.mirrors > 0 then 'weak' else 'flow' end as state,
       case when m.accounts = 0 then 'no bank connected' when m.unstated > 0 or m.mirrors > 0 then 'cash not stated' else null end as label,
       case when m.accounts = 0 then 'No bank account is connected, so bills are paid without a cash figure beside them.'
            when m.unstated > 0 then m.unstated || ' of ' || m.accounts || ' connected accounts have not reported a balance, so cash cannot be stated beside the bills.'
            when m.mirrors > 0 then 'A connected balance mirrors its own pending rows, so cash cannot be stated beside the bills today.'
            else 'Every connected account reports a balance.' end as headline,
       (m.unstated + m.mirrors)::int as n, '/v2/transactions.html' as open_href
  from m
$q$),
('cost', 'close', null, $q$
with s as (
  select x.sku, sum(x.total_net_sales) as rev
    from public.sales_by_day x
   where x.company_entity_id = {{company}}
     and x.day_date >= (select public.silo_business_today()) - 90
     and coalesce(x.sku, '') <> ''
   group by x.sku
  having sum(x.total_net_sales) > 0
),
t as (
  select count(*)::int as skus,
         (count(*) filter (where c.cost_unit > 0))::int as costed,
         coalesce(sum(s.rev), 0) as rev,
         coalesce(sum(s.rev) filter (where c.cost_unit > 0), 0) as rev_costed
    from s left join public.v_product_cost c on c.sku = s.sku and c.company_entity_id = {{company}}
)
select case when t.rev = 0 then 'weak' when t.rev_costed * 2 < t.rev then 'break' when t.rev_costed * 10 < t.rev * 9 then 'weak' else 'flow' end as state,
       case when t.rev = 0 then 'no sales to cost'
            when t.rev_costed * 10 < t.rev * 9 then 'cost on ' || round(100 * t.rev_costed / t.rev) || '% of sales' else null end as label,
       case when t.rev = 0 then 'Nothing sold in 90 days, so there is no margin to close.'
            else 'SILO has a cost for ' || to_char(t.costed, 'FM999,999,999') || ' of ' || to_char(t.skus, 'FM999,999,999')
                 || ' products sold in 90 days, ' || round(100 * t.rev_costed / t.rev) || '% of $'
                 || to_char(round(t.rev), 'FM999,999,999') || ' net sales'
                 || case when t.rev_costed * 10 < t.rev * 9 then '. Margin cannot close on the other $' || to_char(round(t.rev - t.rev_costed), 'FM999,999,999') || '.' else '.' end
       end as headline,
       (t.skus - t.costed)::int as n, '/v2/product-margin.html' as open_href
  from t
$q$)
on conflict (from_area, to_area, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set query = excluded.query, active = true;

select public.attach_stamp_company_entity_id_triggers();
