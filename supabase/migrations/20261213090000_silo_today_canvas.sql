-- Today as one canvas: stories, record cards and "In motion" (PR 1 of 4).
--
-- Blake, 2026-12-13: "this capability shouldn't all be trained skill for
-- skill. Be generative", "just cause silo has status on item etc doesn't make
-- it the Bible for reality", and "Just want agent and human working together
-- moving things forward". The plan he signed off:
-- https://claude.ai/artifact/KGw7Ss4qPf71kYx4jNqhzr
--
-- THREE TABLES, all new, none of them silo_board_blocks. The old board's kind
-- list is re-asserted by four earlier files in the composed rebuild, so a new
-- kind on that table means editing every one of them; the canvas is a new
-- renderer over new rows, so it gets its own table and the old rows stay as
-- they are (kept, not deleted, like the suite blocks before them).
--
--   silo_today_checks  one declared SELECT a row. Every check answers with
--                      the SAME header columns on its rows (headline,
--                      stake_usd, stake_label, forecast, as_of, records,
--                      watch, open_href) plus the columns of ONE picture
--                      shape. The page picks the picture from the columns, so
--                      a new check needs no new drawing code.
--   silo_record_types  what SILO can show about a record a story names: one
--                      declared card query per type (product, po, vendor,
--                      launch), and the table whose capabilities can act on it.
--                      A workspace's own type is a ROW.
--   silo_today_marks   what people decided or set SILO watching: a decision
--                      quiets a story until its `watch` value moves; a watch
--                      follows an action to its outcome.
--
-- STAKE IS WHAT ACTING COULD SAVE IN THE NEXT 30 DAYS, in dollars, or NULL.
-- A trend (sales behind last year) or a flow (bills falling due) is not money
-- one action recovers, so it carries no stake and ranks after the stories that
-- do, instead of a hand-tuned weight deciding that $457k of bills outranks a
-- best seller running out.
--
-- A STATUS IS A CLAIM. The PO card reads "says Shipped" and marks it
-- unconfirmed once its date has passed; the runway check quotes the status
-- beside the evidence (stock still falling) rather than as the fact.
--
-- Reads: every query runs in the browser through chat_run_readonly_query
-- (SECURITY INVOKER, SELECT-only), so RLS stays the tenant boundary and the
-- page costs no model call. {{company}} is filled with the validated uuid of
-- the active company; {{keys}} with an escaped text[] literal of record keys.
-- Writes: only silo_today_marks, and only a person's own row in their own
-- workspace. Actions go through the existing card path (silo-action-run draft,
-- then approve-and-run), unchanged.

-- ---------------------------------------------------------------- checks
create table if not exists public.silo_today_checks (
  check_key text primary key,
  company_entity_id uuid references public.entities(id) on delete cascade,
  area_key text,
  title text not null,
  slot integer not null default 100,
  origin text not null default 'shipped',
  query text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_today_checks_key_shape check (check_key ~ '^[a-z][a-z0-9_.]{2,60}$'),
  constraint silo_today_checks_title_len check (length(btrim(title)) between 2 and 80),
  constraint silo_today_checks_area_len check (area_key is null or length(btrim(area_key)) between 2 and 40),
  constraint silo_today_checks_slot_range check (slot between 0 and 10000),
  constraint silo_today_checks_origin check (origin in ('shipped', 'person', 'silo')),
  -- The board's own rule, with room for a check that draws a picture: one
  -- SELECT or WITH, no semicolon, the company token, no write word on a word
  -- boundary (so `updated_at` survives).
  constraint silo_today_checks_query_shape check (
    length(query) between 20 and 8000
    and query ~* '^\s*(select|with)\s'
    and position(';' in query) = 0
    and position('{{company}}' in query) > 0
    and query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

comment on table public.silo_today_checks is
  'The checks Today runs: one declared SELECT a row, answering with the header columns (headline, stake_usd, stake_label, forecast, as_of, records, watch, open_href) and the columns of one picture shape. company_entity_id NULL ships to every workspace. origin: shipped | person | silo. Written only by migration in this release -- no write policy. 20261213090000.';
comment on column public.silo_today_checks.query is
  'One SELECT or WITH, no semicolon, containing {{company}}. The page fills it with the validated active-company uuid and runs it as the reader through chat_run_readonly_query.';

alter table public.silo_today_checks enable row level security;
drop policy if exists silo_today_checks_select on public.silo_today_checks;
create policy silo_today_checks_select on public.silo_today_checks
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
revoke all on table public.silo_today_checks from anon;
grant select on table public.silo_today_checks to authenticated;
revoke insert, update, delete on table public.silo_today_checks from authenticated;

-- ---------------------------------------------------------- record types
create table if not exists public.silo_record_types (
  id uuid primary key default gen_random_uuid(),
  record_type text not null,
  company_entity_id uuid references public.entities(id) on delete cascade,
  label text not null,
  target_table text,
  card_query text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_record_types_type_shape check (record_type ~ '^[a-z][a-z0-9_]{1,30}$'),
  constraint silo_record_types_label_len check (length(btrim(label)) between 2 and 40),
  constraint silo_record_types_table_shape check (target_table is null or target_table ~ '^[a-z_][a-z0-9_]{1,62}$'),
  constraint silo_record_types_query_shape check (
    length(card_query) between 20 and 4000
    and card_query ~* '^\s*(select|with)\s'
    and position(';' in card_query) = 0
    and position('{{company}}' in card_query) > 0
    and position('{{keys}}' in card_query) > 0
    and card_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

create unique index if not exists silo_record_types_one_per_scope
  on public.silo_record_types (record_type, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid));

comment on table public.silo_record_types is
  'What Today can show about a record a story names. card_query returns key, name, image_url, facts (jsonb array of {text, tone}), as_of, open_href for the keys in {{keys}}. target_table names the table whose silo_action_capabilities rows can act on the record. A workspace row overrides the shipped (NULL company) row of the same type. 20261213090000.';

alter table public.silo_record_types enable row level security;
drop policy if exists silo_record_types_select on public.silo_record_types;
create policy silo_record_types_select on public.silo_record_types
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
revoke all on table public.silo_record_types from anon;
grant select on table public.silo_record_types to authenticated;
revoke insert, update, delete on table public.silo_record_types from authenticated;

-- ----------------------------------------------------------------- marks
create table if not exists public.silo_today_marks (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  check_key text not null,
  kind text not null,
  watch_value text not null,
  note text,
  action_id uuid references public.silo_action_requests(id) on delete set null,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  cleared_at timestamptz,
  constraint silo_today_marks_kind check (kind in ('decision', 'watch')),
  constraint silo_today_marks_watch_len check (length(watch_value) between 1 and 500),
  constraint silo_today_marks_note_len check (note is null or length(btrim(note)) between 1 and 300),
  constraint silo_today_marks_key_shape check (check_key ~ '^[a-z][a-z0-9_.]{2,60}$')
);

create index if not exists silo_today_marks_open_idx
  on public.silo_today_marks (company_entity_id, check_key, created_at desc)
  where cleared_at is null;

comment on table public.silo_today_marks is
  'A decision (quiet this story until its watch value moves) or a watch (follow an action to its outcome), written by a person on Today. watch_value is the check''s own `watch` column at the moment of the mark, so reopening is a comparison, not a judgement. 20261213090000.';

alter table public.silo_today_marks enable row level security;
drop policy if exists silo_today_marks_select on public.silo_today_marks;
create policy silo_today_marks_select on public.silo_today_marks
  for select to authenticated
  using (company_entity_id = public.active_company_id());
drop policy if exists silo_today_marks_insert on public.silo_today_marks;
create policy silo_today_marks_insert on public.silo_today_marks
  for insert to authenticated
  with check (company_entity_id = public.active_company_id()
              and created_by = auth.uid()
              and cleared_at is null);
-- Clearing is the only change, and only a person's own mark: the column grant
-- below lets UPDATE touch cleared_at and nothing else.
drop policy if exists silo_today_marks_clear on public.silo_today_marks;
create policy silo_today_marks_clear on public.silo_today_marks
  for update to authenticated
  using (company_entity_id = public.active_company_id() and created_by = auth.uid() and cleared_at is null)
  with check (company_entity_id = public.active_company_id() and created_by = auth.uid() and cleared_at is not null);
revoke all on table public.silo_today_marks from anon;
revoke all on table public.silo_today_marks from authenticated;
grant select, insert on table public.silo_today_marks to authenticated;
grant update (cleared_at) on table public.silo_today_marks to authenticated;


-- ------------------------------------------------------------ the checks
-- Six to start. Each was run on a real workspace as its owner through
-- chat_run_readonly_query before it shipped. They are the SEED: PR 2 lets SILO
-- write more of them. Nothing in them names a company, a channel or a product;
-- the online and retail channels come from silo_channel_location_tags, which
-- reads each workspace's own locations.store_type.
--
-- The runway check ranks best sellers by DOLLARS, not units, and only stocked
-- goods (a product type on the snapshot): ranked by units, a returns-insurance
-- line and two free-gift bags outsold the real best seller on the first run.
insert into public.silo_today_checks (check_key, company_entity_id, area_key, title, slot, origin, query)
values
('stock.runway', null, 'stock', 'Best seller running out', 10, 'shipped', $q$
with d as (select (select public.silo_business_today()) as today),
s as (
  select v.product_title, sum(v.units_sold) as units, sum(v.net_sales) as net
    from public.sales_by_product_title_daily_v v, d
   where v.company_entity_id = {{company}}
     and v.day_date between d.today - 7 and d.today - 1
   group by 1
  having sum(v.net_sales) > 0 and sum(v.units_sold) > 0
),
i as (
  select product_title, sum(total_available_quantity) as on_hand, max(snapshot_at) as as_of
    from public.inventory_on_hand_current_v
   where company_entity_id = {{company}}
     and product_type is not null
     and product_title in (select product_title from s)
   group by 1
),
po as (
  select l.title_snapshot as product_title, h.po_name, h.status, h.expected_arrival_date as eta, sum(l.qty) as qty
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id
    join lateral (select o.is_open from public.po_status_options o
                   where o.company_entity_id = h.company_entity_id
                     and lower(btrim(o.name)) = lower(btrim(coalesce(h.status, '')))
                   order by o.is_active desc limit 1) so on so.is_open
   where l.company_entity_id = {{company}}
     and l.title_snapshot in (select product_title from i)
   group by 1, 2, 3, 4
),
nx as (
  select distinct on (po.product_title) po.*, coalesce(po.eta >= d.today, false) as dated
    from po, d
   order by po.product_title, coalesce(po.eta >= d.today, false) desc,
            case when po.eta >= d.today then po.eta end asc, po.eta desc nulls last
),
r as (
  select s.product_title, s.units, s.net / 7.0 as per_day, s.units / 7.0 as rate, i.on_hand, i.as_of,
         greatest(i.on_hand, 0) / (s.units / 7.0) as days_left,
         nx.po_name, nx.status, nx.eta, nx.qty, coalesce(nx.dated, false) as dated, d.today
    from s join i using (product_title) left join nx using (product_title) cross join d
),
k as (
  select r.*, greatest(0, least(case when r.dated then r.eta - r.today else 30 end, 30) - r.days_left) as dark_days
    from r
),
top as (select * from k where dark_days >= 1 order by per_day * dark_days desc, product_title limit 1)
select v.day_date as day,
       sum(v.units_sold)::int as units,
       t.on_hand::int as stock_left,
       (t.today + floor(t.days_left)::int) as out_on,
       coalesce(t.po_name || ' · ' || to_char(t.qty, 'FM999,999')
                || case when t.dated then ' · lands ' || to_char(t.eta, 'Mon FMDD')
                        when t.eta is not null then ' · was due ' || to_char(t.eta, 'Mon FMDD') || ' · no new date'
                        else ' · no date' end,
                'nothing on order') as arrival_label,
       t.product_title
         || case when t.on_hand <= 0 then ' is out of stock'
                 else ' runs out in ' || public.silo_day_count(ceil(t.days_left)::int) end
         || case when t.po_name is null then ', and nothing is on order.'
                 when t.dated then ', and ' || t.po_name || ' lands ' || to_char(t.eta, 'Mon FMDD') || '.'
                 else ', and ' || t.po_name || ' says ' || coalesce(nullif(btrim(t.status), ''), 'open')
                      || coalesce(' but was due ' || to_char(t.eta, 'Mon FMDD'), ' with no date') || '.' end as headline,
       round(t.per_day * t.dark_days) as stake_usd,
       '~$' || to_char(round(t.per_day), 'FM999,999,999') || ' a day of sales' as stake_label,
       'If nothing changes: nothing to sell for ' || public.silo_day_count(round(t.dark_days)::int)
         || ' of the next 30, about $' || to_char(round(t.per_day * t.dark_days), 'FM999,999,999') || ' of sales.' as forecast,
       t.as_of,
       jsonb_build_array(jsonb_build_object('type', 'product', 'key', t.product_title))
         || case when t.po_name is null then '[]'::jsonb
                 else jsonb_build_array(jsonb_build_object('type', 'po', 'key', t.po_name)) end as records,
       concat_ws('|', t.product_title, t.po_name, t.status, t.eta, (t.on_hand > 0)) as watch,
       '/v2/po-report.html' as open_href
  from top t
  join public.sales_by_product_title_daily_v v
    on v.company_entity_id = {{company}}
   and v.product_title = t.product_title
   and v.day_date between t.today - 7 and t.today - 1
 group by v.day_date, t.product_title, t.on_hand, t.today, t.days_left, t.po_name, t.qty, t.dated, t.eta, t.status, t.per_day, t.dark_days, t.as_of
 order by v.day_date
$q$),

('launch.match', null, 'launches', 'Launch products not linked', 20, 'shipped', $q$
with c as (
  select n.launch_title, n.launch_date, c.readiness_id, c.product_title, c.listing_title, c.units, c.others, c.reason, c.stock_as_of
    from public.silo_next_launch_v n
   cross join lateral public.silo_launch_listing_candidates(n.launch_id) c
   where n.company_entity_id = {{company}}
     and c.company_entity_id = {{company}}
     and c.rank = 1
),
t as (
  select count(*) as n, sum(coalesce(units, 0)) as u, count(*) filter (where others > 0) as ties,
         max(coalesce(nullif(btrim(launch_title), ''), 'the next launch')) as launch, max(stock_as_of) as as_of
    from c
)
select c.product_title as left_label, c.listing_title as right_label, coalesce(c.units, 0)::int as value,
       c.readiness_id::text as readiness_id, c.others, c.reason,
       case when t.n = 1 then 'One product on ' || t.launch || ' is not linked to the listing it sells under'
            else t.n || ' products on ' || t.launch || ' are not linked to the listings they sell under' end
         || ', and SILO found a likely listing for '
         || case when t.n = 1 then 'it' else 'each' end || ' holding '
         || to_char(t.u, 'FM999,999,999') || ' units.' as headline,
       null::numeric as stake_usd,
       to_char(t.u, 'FM999,999,999') || ' units unlinked' as stake_label,
       'If nothing changes: the launch reads as unsellable and its sales are not counted against it.' as forecast,
       t.as_of,
       jsonb_build_array(jsonb_build_object('type', 'launch', 'key', t.launch)) as records,
       t.n || '|' || t.ties as watch,
       '/v2/launch-calendar.html' as open_href
  from c cross join t
 order by c.product_title, c.listing_title
 limit 200
$q$),

('marketing.discount_depth', null, 'marketing', 'Discount depth against last year', 30, 'shipped', $q$
with d as (select (select public.silo_business_today()) as today,
                  (select public.silo_channel_location_tags('online')) as tags),
a as (
  select s.day_date, sum(s.total_discounts) as disc, sum(s.total_gross_sales) as gross
    from public.silo_sales_day_v s, d
   where s.company_entity_id = {{company}}
     and s.location_tag = any(d.tags)
     and (s.day_date between d.today - 21 and d.today - 1
          or s.day_date between d.today - 21 - 364 and d.today - 1 - 364)
   group by s.day_date
),
x as (
  select g::date as day,
         (select round(100.0 * a.disc / nullif(a.gross, 0), 1) from a where a.day_date = g::date) as pct,
         (select round(100.0 * a.disc / nullif(a.gross, 0), 1) from a where a.day_date = g::date - 364) as last_year_pct
    from d, generate_series(d.today - 21, d.today - 1, interval '1 day') g
),
w as (
  select sum(a.disc) filter (where a.day_date >= d.today - 7) as tw_disc,
         sum(a.gross) filter (where a.day_date >= d.today - 7) as tw_gross,
         sum(a.disc) filter (where a.day_date between d.today - 7 - 364 and d.today - 1 - 364) as ly_disc,
         sum(a.gross) filter (where a.day_date between d.today - 7 - 364 and d.today - 1 - 364) as ly_gross
    from a, d
),
r as (
  select round(100.0 * tw_disc / nullif(tw_gross, 0), 1) as tw_pct,
         round(100.0 * ly_disc / nullif(ly_gross, 0), 1) as ly_pct, tw_gross
    from w
),
c as (select count(*) filter (where pct > last_year_pct) as deeper, count(*) filter (where pct is not null and last_year_pct is not null) as days from x)
select x.day, x.pct, x.last_year_pct,
       'Discounts ran ' || r.tw_pct || '% of gross this week against ' || r.ly_pct || '% last year, deeper on '
         || c.deeper || ' of the last ' || c.days || ' days.' as headline,
       greatest(0, round((r.tw_pct - r.ly_pct) / 100.0 * r.tw_gross / 7.0 * 30)) as stake_usd,
       r.tw_pct || '% vs ' || r.ly_pct || '%' as stake_label,
       case when r.tw_pct > r.ly_pct then 'If it holds: about $' || to_char(round((r.tw_pct - r.ly_pct) / 100.0 * r.tw_gross / 7.0 * 30), 'FM999,999,999')
            || ' more given away than last year''s rate over the next 30 days.' end as forecast,
       now() as as_of,
       '[]'::jsonb as records,
       (r.tw_pct > r.ly_pct)::text || '|' || round(r.tw_pct - r.ly_pct) as watch,
       '/v2/marketing-overview.html' as open_href
  from x cross join r cross join c
 where r.ly_pct is not null and r.tw_pct is not null
 order by x.day
$q$),

('sales.online_pace', null, 'sales', 'Online sales against last year', 40, 'shipped', $q$
with d as (select (select public.silo_business_today()) as today,
                  (select public.silo_channel_location_tags('online')) as tags),
a as (
  select s.day_date, sum(s.total_net_sales) as v, max(s.day_date) over () as last_day
    from public.silo_sales_day_v s, d
   where s.company_entity_id = {{company}}
     and s.location_tag = any(d.tags)
     and (s.day_date between d.today - 14 and d.today - 1
          or s.day_date between d.today - 14 - 364 and d.today - 1 - 364)
   group by s.day_date
),
x as (
  select g::date as day,
         (select a.v from a where a.day_date = g::date) as value,
         (select a.v from a where a.day_date = g::date - 364) as last_year
    from d, generate_series(d.today - 14, d.today - 1, interval '1 day') g
),
w as (
  select sum(value) filter (where day >= (select today from d) - 7) as tw,
         sum(last_year) filter (where day >= (select today from d) - 7) as ly,
         count(*) filter (where value < last_year) as behind,
         count(*) as days
    from x
)
select x.day, round(coalesce(x.value, 0)) as value, round(x.last_year) as last_year,
       'Online sales are ' || abs(round(100.0 * (w.tw - w.ly) / nullif(w.ly, 0)))::text || '% '
         || case when w.tw < w.ly then 'behind' else 'ahead of' end || ' last year this week, and behind it on '
         || w.behind || ' of the last ' || w.days || ' days.' as headline,
       null::numeric as stake_usd,
       case when w.tw < w.ly then '−' else '+' end
         || abs(round(100.0 * (w.tw - w.ly) / nullif(w.ly, 0)))::text || '% vs last year' as stake_label,
       case when w.tw < w.ly then 'If the gap holds: about $' || to_char(round((w.ly - w.tw) / 7.0 * 30), 'FM999,999,999')
            || ' less than last year over the next 30 days.' end as forecast,
       now() as as_of,
       '[]'::jsonb as records,
       (w.tw < w.ly)::text || '|' || round(100.0 * (w.tw - w.ly) / nullif(w.ly, 0) / 5) as watch,
       '/v2/bi-sales-overview.html' as open_href
  from x cross join w
 where w.ly > 0
 order by x.day
$q$),

('money.bills_due', null, 'ap', 'Bills falling due', 50, 'shipped', $q$
with d as (select (select public.silo_business_today()) as today),
o as (
  select p.id, p.vendor_name, p.amount_due, p.due_date
    from public.payment_requests p, d
   where p.company_entity_id = {{company}}
     and coalesce(p.workflow_status, '') not in ('paid', 'cancelled', 'rejected')
     and coalesce(p.completed, false) = false
     and p.due_date between d.today and d.today + 13
),
x as (
  select g::date as day, coalesce((select sum(o.amount_due) from o where o.due_date = g::date), 0) as amount
    from d, generate_series(d.today, d.today + 13, interval '1 day') g
),
t as (
  select coalesce(sum(amount_due), 0) as total, count(*) as n, count(*) filter (where amount_due is null) as no_amount
    from o
),
big as (select day, amount from x order by amount desc, day limit 1),
v as (
  select vendor_name, sum(amount_due) as amt from o where vendor_name is not null
   group by 1 order by 2 desc nulls last limit 2
)
select x.day, round(x.amount) as amount,
       '$' || to_char(round(t.total), 'FM999,999,999') || ' of bills fall due in the next two weeks, the biggest day '
         || to_char(big.day, 'Dy Mon FMDD') || ' at $' || to_char(round(big.amount), 'FM999,999,999') || '.'
         || case when t.no_amount > 0 then ' ' || t.no_amount || ' carry no amount and are not in the total.' else '' end as headline,
       null::numeric as stake_usd,
       '$' || to_char(round(t.total), 'FM999,999,999') || ' in 14 days' as stake_label,
       null::text as forecast,
       now() as as_of,
       coalesce((select jsonb_agg(jsonb_build_object('type', 'vendor', 'key', v.vendor_name)) from v), '[]'::jsonb) as records,
       t.n || '|' || round(t.total / 10000) as watch,
       '/v2/request_manager.html' as open_href
  from x cross join t cross join big
 where t.n > 0
 order by x.day
$q$),

('sales.stores', null, 'sales', 'Stores against last year', 60, 'shipped', $q$
with d as (select (select public.silo_business_today()) as today,
                  (select public.silo_channel_location_tags('retail')) as tags),
a as (
  select s.location_tag,
         sum(s.total_net_sales) filter (where s.day_date between d.today - 7 and d.today - 1) as tw,
         sum(s.total_net_sales) filter (where s.day_date between d.today - 7 - 364 and d.today - 1 - 364) as ly
    from public.silo_sales_day_v s, d
   where s.company_entity_id = {{company}}
     and s.location_tag = any(d.tags)
     and (s.day_date between d.today - 7 and d.today - 1 or s.day_date between d.today - 7 - 364 and d.today - 1 - 364)
   group by s.location_tag
),
r as (select * from a where coalesce(tw, 0) > 0 or coalesce(ly, 0) > 0 order by coalesce(tw, 0) desc limit 12),
t as (select sum(tw) as tw, sum(ly) as ly from a),
w as (select location_tag from r where ly > 0 order by (tw - ly) asc limit 2)
select initcap(replace(r.location_tag, '_', ' ')) as label, round(coalesce(r.tw, 0)) as value, round(r.ly) as last_year,
       'Stores took $' || to_char(round(t.tw), 'FM999,999,999') || ' this week, '
         || abs(round(100.0 * (t.tw - t.ly) / nullif(t.ly, 0)))::text || '% '
         || case when t.tw < t.ly then 'below' else 'above' end || ' last year'
         || coalesce(', and ' || (select string_agg(initcap(replace(location_tag, '_', ' ')), ' and ') from w) || ' moved it most.', '.') as headline,
       null::numeric as stake_usd,
       case when t.tw < t.ly then '−' else '+' end || abs(round(100.0 * (t.tw - t.ly) / nullif(t.ly, 0)))::text || '% vs last year' as stake_label,
       null::text as forecast,
       now() as as_of,
       '[]'::jsonb as records,
       (t.tw < t.ly)::text || '|' || round(100.0 * (t.tw - t.ly) / nullif(t.ly, 0) / 10) as watch,
       '/v2/bi-sales-overview.html' as open_href
  from r cross join t
 where t.ly > 0
 order by coalesce(r.tw, 0) desc
$q$)
on conflict (check_key) do update
  set area_key = excluded.area_key,
      title = excluded.title,
      slot = excluded.slot,
      query = excluded.query,
      active = true;

-- ----------------------------------------------------------- record cards
insert into public.silo_record_types (record_type, company_entity_id, label, target_table, card_query)
values
('product', null, 'Product', 'products_master', $q$
with k as (select distinct unnest({{keys}}) as key),
d as (select (select public.silo_business_today()) as today),
i as (
  select i.product_title as key, sum(i.total_available_quantity) as on_hand,
         max(i.product_image_url) filter (where i.product_image_url ~ '^https://') as image_url,
         max(i.product_type) as product_type, count(distinct i.variant_sku) as skus, max(i.snapshot_at) as as_of
    from public.inventory_on_hand_current_v i
   where i.company_entity_id = {{company}} and i.product_title in (select key from k)
   group by 1
),
p as (
  select m.product_title as key, max(m.image_url) filter (where m.image_url ~ '^https://') as image_url
    from public.products_master m
   where m.company_entity_id = {{company}} and m.product_title in (select key from k)
   group by 1
),
s as (
  select v.product_title as key, sum(v.units_sold) as units
    from public.sales_by_product_title_daily_v v, d
   where v.company_entity_id = {{company}} and v.product_title in (select key from k)
     and v.day_date between d.today - 7 and d.today - 1
   group by 1
)
-- The catalogue's picture first: a workspace with several stores carries one
-- snapshot image per store, and which of those max() picks is arbitrary.
select k.key, k.key as name, coalesce(p.image_url, i.image_url) as image_url,
       jsonb_path_query_array(jsonb_build_array(
         case when i.key is null then jsonb_build_object('text', 'not in the stock snapshot', 'tone', 'claim')
              else jsonb_build_object('text', to_char(i.on_hand, 'FM999,999,990') || ' on hand',
                                      'tone', case when i.on_hand <= 0 then 'neg' end) end,
         case when s.units > 0 then jsonb_build_object('text', '~' || to_char(round(s.units / 7.0), 'FM999,990') || ' a day') end,
         case when i.key is not null then jsonb_build_object('text', coalesce(nullif(btrim(i.product_type), '') || ' · ', '')
                                                           || i.skus || case when i.skus = 1 then ' SKU' else ' SKUs' end) end
       ), '$[*] ? (@ != null)') as facts,
       i.as_of,
       '/v2/inventory.html' as open_href
  from k left join i using (key) left join p using (key) left join s using (key)
$q$),

('po', null, 'Purchase order', 'po_headers', $q$
with k as (select distinct unnest({{keys}}) as key),
d as (select (select public.silo_business_today()) as today),
h as (
  select distinct on (h.po_name) h.id, h.po_name as key, h.status, h.expected_arrival_date as eta, h.updated_at,
         f.factory_name, so.is_open
    from public.po_headers h
    left join public.factories f on f.id = h.factory_id
    left join lateral (select o.is_open from public.po_status_options o
                        where o.company_entity_id = h.company_entity_id
                          and lower(btrim(o.name)) = lower(btrim(coalesce(h.status, '')))
                        order by o.is_active desc limit 1) so on true
   where h.company_entity_id = {{company}} and h.po_name in (select key from k)
   order by h.po_name, h.updated_at desc
),
q as (select l.po_header_id, sum(l.qty) as qty from public.po_lines l where l.po_header_id in (select id from h) group by 1)
select h.key, h.key as name, null::text as image_url,
       jsonb_build_array(
         jsonb_build_object('text', coalesce(to_char(q.qty, 'FM999,999,990') || ' units', 'no lines')),
         jsonb_build_object('text', 'says ' || coalesce(nullif(btrim(h.status), ''), 'no status')
                                    || case when coalesce(h.is_open, false) and h.eta < d.today then ' · unconfirmed' else '' end,
                            'tone', case when coalesce(h.is_open, false) and h.eta < d.today then 'claim' end),
         jsonb_build_object('text', case when h.eta is null then 'no date'
                                         when coalesce(h.is_open, false) and h.eta < d.today
                                           then 'was due ' || to_char(h.eta, 'Mon FMDD') || ' · ' || public.silo_day_count(d.today - h.eta) || ' late'
                                         else 'due ' || to_char(h.eta, 'Mon FMDD') end,
                            'tone', case when coalesce(h.is_open, false) and h.eta < d.today then 'neg' end),
         jsonb_build_object('text', coalesce(nullif(btrim(h.factory_name), ''), 'no factory'))
       ) as facts,
       h.updated_at as as_of,
       '/v2/po-report.html' as open_href
  from h cross join d left join q on q.po_header_id = h.id
$q$),

('vendor', null, 'Vendor', null, $q$
with k as (select distinct unnest({{keys}}) as key),
d as (select (select public.silo_business_today()) as today),
o as (
  select p.vendor_name as key, p.amount_due, p.due_date, p.updated_at
    from public.payment_requests p
   where p.company_entity_id = {{company}} and p.vendor_name in (select key from k)
     and coalesce(p.workflow_status, '') not in ('paid', 'cancelled', 'rejected')
     and coalesce(p.completed, false) = false
)
select o.key, o.key as name, null::text as image_url,
       jsonb_build_array(
         jsonb_build_object('text', count(*) || case when count(*) = 1 then ' open request' else ' open requests' end),
         jsonb_build_object('text', '$' || to_char(round(coalesce(sum(o.amount_due), 0)), 'FM999,999,990') || ' owed'
                                    || case when count(*) filter (where o.amount_due is null) > 0
                                            then ' · ' || count(*) filter (where o.amount_due is null) || ' with no amount' else '' end),
         jsonb_build_object('text', coalesce('next due ' || to_char(min(o.due_date) filter (where o.due_date >= d.today), 'Mon FMDD'), 'nothing dated ahead'))
       ) as facts,
       max(o.updated_at) as as_of,
       '/v2/request_manager.html' as open_href
  from o cross join d
 group by o.key
$q$),

('launch', null, 'Launch', 'launch_calendar', $q$
with k as (select distinct unnest({{keys}}) as key),
l as (
  select distinct on (lc.title) lc.id, lc.title as key, lc.launch_date, lc.status, lc.launch_image_url, lc.updated_at
    from public.launch_calendar lc
   where lc.company_entity_id = {{company}} and lc.title in (select key from k)
   order by lc.title, lc.launch_date desc nulls last
),
r as (select r.launch_id, count(*) as products from public.launch_product_readiness r where r.launch_id in (select id from l) group by 1)
select l.key, l.key as name,
       case when l.launch_image_url ~ '^https://' then l.launch_image_url end as image_url,
       jsonb_build_array(
         jsonb_build_object('text', coalesce(to_char(l.launch_date, 'Mon FMDD'), 'no date')),
         jsonb_build_object('text', 'says ' || coalesce(nullif(btrim(l.status), ''), 'no status')),
         jsonb_build_object('text', coalesce(r.products, 0) || case when coalesce(r.products, 0) = 1 then ' product' else ' products' end)
       ) as facts,
       l.updated_at as as_of,
       '/v2/launch-calendar.html' as open_href
  from l left join r on r.launch_id = l.id
$q$)
on conflict (record_type, (coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))) do update
  set label = excluded.label,
      target_table = excluded.target_table,
      card_query = excluded.card_query,
      active = true;

select public.attach_stamp_company_entity_id_triggers();
