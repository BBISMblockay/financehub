-- Today, live figures: a band of numbers that tick in place as SILO's data
-- moves (Blake 2026-12-14: "want live sales on canvas").
--
-- A PULSE is a declared SELECT, as data, filed under a business area. Its
-- rows are the band's figures: sort, label, value, format ('usd' | 'count'),
-- note, at (how fresh the figure is) and banner_word (the words a change is
-- announced with; null = never announced). It runs as the reader through
-- chat_run_readonly_query with {{company}} filled, exactly like a check, and
-- re-reads when a live event lands in its area, so the figure moves without a
-- press and what it shows is still RLS's.
--
-- Shipped: one pulse, 'sales'. Net sales today (sales_by_day, which the Shopify
-- order webhook rebuilds within seconds), orders today (shopify_orders by
-- Shopify's processed time, cancelled left out, in the company's own day), the same weekday last year as a WHOLE day and
-- yesterday as a whole day. Today against last year is said against the
-- whole of that day, never as a pace, because no hour-by-hour history is
-- kept for last year. A day with no rows yet reads "Not read yet today",
-- never $0. A workspace's own row overrides the shipped one.
--
-- 20261214160000.

create table if not exists public.silo_today_pulses (
  id uuid primary key default gen_random_uuid(),
  area_key text not null,
  company_entity_id uuid references public.entities(id) on delete cascade,
  query text not null,
  slot int not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_today_pulses_area_len check (length(btrim(area_key)) between 2 and 40),
  constraint silo_today_pulses_query_shape check (
    length(query) between 20 and 8000
    and query ~* '^\s*(select|with)\s'
    and position(';' in query) = 0
    and position('{{company}}' in query) > 0
    and query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

create unique index if not exists silo_today_pulses_one_per_scope
  on public.silo_today_pulses (area_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid));

comment on table public.silo_today_pulses is
  'Live figures on Today: per business area, a declared SELECT returning (sort, label, value, format usd|count, note, at, banner_word). Runs as the reader through chat_run_readonly_query with {{company}} filled; re-read when a live event lands in its area. company_entity_id NULL ships to every workspace; a workspace row overrides it. Written only by migration -- no write policy. 20261214160000.';

alter table public.silo_today_pulses enable row level security;
drop policy if exists silo_today_pulses_select on public.silo_today_pulses;
create policy silo_today_pulses_select on public.silo_today_pulses
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
revoke all on table public.silo_today_pulses from anon;
grant select on table public.silo_today_pulses to authenticated;
revoke insert, update, delete on table public.silo_today_pulses from authenticated;

-- ------------------------------------------------------------ shipped pulse
insert into public.silo_today_pulses (area_key, company_entity_id, slot, query) values
('sales', null, 10, $q$
with d as (select (select public.silo_business_today()) as today, (select public.silo_business_timezone()) as tz),
s as (
  select x.day_date, sum(x.total_net_sales) as net, max(x.synced_at) as at
    from public.sales_by_day x cross join d
   where x.company_entity_id = {{company}} and x.day_date in (d.today, d.today - 1, d.today - 364)
   group by x.day_date
),
o as (
  select count(*)::numeric as n, max(o.shopify_processed_at) as at
    from public.shopify_orders o cross join d
   where o.company_entity_id = {{company}}
     and o.cancelled_at is null
     and o.shopify_processed_at >= (d.today::timestamp at time zone d.tz)
     and o.shopify_processed_at < ((d.today + 1)::timestamp at time zone d.tz)
),
t as (select (select net from s, d where s.day_date = d.today) as now_net,
             (select at from s, d where s.day_date = d.today) as now_at,
             (select net from s, d where s.day_date = d.today - 364) as ly_net,
             (select net from s, d where s.day_date = d.today - 1) as y_net)
select 1 as sort, 'Net sales today' as label, t.now_net as value, 'usd' as format,
       case when t.now_net is null then 'Not read yet today'
            when t.ly_net > 0 and t.now_net >= t.ly_net then round(100 * (t.now_net / t.ly_net - 1)) || '% past all of the same day last year'
            when t.ly_net > 0 then '$' || to_char(round(t.ly_net - t.now_net), 'FM999,999,999') || ' to match the same day last year'
       end as note,
       t.now_at as at, 'net sales' as banner_word
  from t
union all
select 2, 'Orders', o.n, 'count', null, o.at, 'orders' from o
union all
select 3, 'Same day last year', t.ly_net, 'usd', to_char(d.today - 364, 'Dy Mon FMDD, YYYY') || ' · whole day', null::timestamptz, null from t, d
union all
select 4, 'Yesterday', t.y_net, 'usd', to_char(d.today - 1, 'Dy Mon FMDD') || ' · whole day', null::timestamptz, null from t, d
order by 1
$q$)
on conflict (area_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set query = excluded.query, slot = excluded.slot, active = true;

select public.attach_stamp_company_entity_id_triggers();
