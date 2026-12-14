-- Today, loops inside loops: zoom into an area and see its own loop of stages.
--
-- Blake 2026-12-14: "Within major functions are mini loops of things needing
-- done and worked." Mockup he said "Ok" to:
-- https://claude.ai/artifact/LD3quo8aM85FcnPBFMSDei
--
-- ONE TABLE, AS DATA. silo_area_loops holds, per business area, two declared
-- SELECTs -- the same contract and guard as silo_today_checks:
--   stages_query  one row a stage: stage, sort, n, late, done, amount
--   items_query   the stuck records, worst first, at most 8 a stage:
--                 stage, record_type, record_key, title, detail, value_label,
--                 late, weight
-- The page fills {{company}} with the validated active-company uuid and runs
-- both through chat_run_readonly_query as the reader, so RLS stays the
-- boundary and a loop costs no model call. A workspace row overrides the
-- shipped (NULL company) row of the same area.
--
-- STAGES COME FROM THE COMPANY'S OWN DATA, never from this file:
--   purchasing  the company's po_status_options in sort order; done = is_final,
--               late = an open step past its expected arrival. A PO whose
--               status matches no step is counted in "No matching step", so
--               the loop's total is every PO.
--   ap          the request states the company actually uses, ordered by
--               evidence: states whose rows are all completed last, the rest
--               by how long their rows have existed. done = every row
--               completed; late = not completed and past its due date.
--   launches    placed by EVIDENCE, not by launch_calendar.status (which reads
--               "planned" on every launch here): nothing linked -> products
--               linked -> stock matched -> selling, read from
--               launch_stock_readiness_v. A status is a claim.
--
-- ACTIONS. An item names a record type and its record_key is the row's ID --
-- never a name: silo-action-run resolves a name with ILIKE '%name%', so
-- "INV-1" would also find "INV-10", and two bills may share an invoice
-- number. Whatever silo_action_capabilities can do to the type's target_table
-- is offered on the existing card path (draft, then approve). This file adds
-- the 'bill' record type (payment_requests, keyed by id).
-- A launch item names NO record type: its stage is evidence (linked, matched,
-- selling) and the only launch write SILO has sets launch_calendar.status,
-- which cannot move it a stage -- a button that "succeeds" and moves nothing
-- is worse than none. The full page stays one link away.
--
-- 20261214100000.

create table if not exists public.silo_area_loops (
  id uuid primary key default gen_random_uuid(),
  area_key text not null,
  company_entity_id uuid references public.entities(id) on delete cascade,
  stages_query text not null,
  items_query text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_area_loops_area_len check (length(btrim(area_key)) between 2 and 40),
  constraint silo_area_loops_stages_shape check (
    length(stages_query) between 20 and 8000
    and stages_query ~* '^\s*(select|with)\s'
    and position(';' in stages_query) = 0
    and position('{{company}}' in stages_query) > 0
    and stages_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  ),
  constraint silo_area_loops_items_shape check (
    length(items_query) between 20 and 8000
    and items_query ~* '^\s*(select|with)\s'
    and position(';' in items_query) = 0
    and position('{{company}}' in items_query) > 0
    and items_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);

create unique index if not exists silo_area_loops_one_per_scope
  on public.silo_area_loops (area_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid));

comment on table public.silo_area_loops is
  'Loops inside loops on Today: per business area, stages_query (stage, sort, n, late, done, amount) and items_query (stage, record_type, record_key, title, detail, value_label, late, weight; at most 8 a stage). Both run as the reader through chat_run_readonly_query with {{company}} filled. company_entity_id NULL ships to every workspace; a workspace row overrides it. Written only by migration in this release -- no write policy. 20261214100000.';

alter table public.silo_area_loops enable row level security;
drop policy if exists silo_area_loops_select on public.silo_area_loops;
create policy silo_area_loops_select on public.silo_area_loops
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
revoke all on table public.silo_area_loops from anon;
grant select on table public.silo_area_loops to authenticated;
revoke insert, update, delete on table public.silo_area_loops from authenticated;

-- ------------------------------------------------------------ shipped loops
insert into public.silo_area_loops (area_key, company_entity_id, stages_query, items_query) values
('purchasing', null, $q$
with d as (select (select public.silo_business_today()) as today),
o as (
  select distinct on (lower(btrim(so.name))) so.name, so.sort_order, coalesce(so.is_open, false) as is_open, coalesce(so.is_final, false) as is_final
    from public.po_status_options so
   where so.company_entity_id = {{company}} and so.is_active and nullif(btrim(so.name), '') is not null
   order by lower(btrim(so.name)), so.sort_order
),
h as (
  select lower(btrim(coalesce(p.status, ''))) as s, p.expected_arrival_date as eta
    from public.po_headers p
   where p.company_entity_id = {{company}}
)
select o.name as stage, o.sort_order::int as sort, count(h.s)::int as n,
       (count(h.s) filter (where o.is_open and h.eta < d.today))::int as late,
       o.is_final as done, null::numeric as amount
  from o cross join d
  left join h on h.s = lower(btrim(o.name))
 group by o.name, o.sort_order, o.is_open, o.is_final, d.today
union all
select 'No matching step', 100000, count(*)::int, 0, false, null::numeric
  from h
 where not exists (select 1 from o where lower(btrim(o.name)) = h.s)
having count(*) > 0
order by 2
$q$, $q$
with d as (select (select public.silo_business_today()) as today),
o as (
  select distinct on (lower(btrim(so.name))) so.name, so.sort_order, coalesce(so.is_open, false) as is_open
    from public.po_status_options so
   where so.company_entity_id = {{company}} and so.is_active and nullif(btrim(so.name), '') is not null
   order by lower(btrim(so.name)), so.sort_order
),
x as (
  select o.name as stage, p.id, p.po_name, p.expected_arrival_date as eta, f.factory_name,
         row_number() over (partition by o.name order by p.expected_arrival_date, p.po_name) as rn
    from public.po_headers p
    join o on lower(btrim(o.name)) = lower(btrim(coalesce(p.status, '')))
    cross join d
    left join public.factories f on f.id = p.factory_id
   where p.company_entity_id = {{company}}
     and o.is_open and p.expected_arrival_date < d.today
     and nullif(btrim(p.po_name), '') is not null
)
select x.stage, 'po' as record_type, x.id::text as record_key, x.po_name as title,
       concat_ws(' · ', coalesce(nullif(btrim(x.factory_name), ''), 'No factory on the PO'), 'due ' || to_char(x.eta, 'Mon FMDD')) as detail,
       public.silo_day_count(d.today - x.eta) || ' late' as value_label,
       true as late, (d.today - x.eta)::numeric as weight
  from x cross join d
 where x.rn <= 8
 order by x.stage, x.rn
$q$),
('ap', null, $q$
with d as (select (select public.silo_business_today()) as today),
r as (
  select coalesce(nullif(btrim(p.workflow_status), ''), 'No state') as s, p.due_date, coalesce(p.completed, false) as c,
         p.created_at, p.amount_due
    from public.payment_requests p
   where p.company_entity_id = {{company}}
)
select r.s as stage,
       (row_number() over (order by bool_and(r.c), avg(extract(epoch from (now() - r.created_at)))))::int as sort,
       count(*)::int as n,
       (count(*) filter (where not r.c and r.due_date < d.today))::int as late,
       bool_and(r.c) as done,
       sum(r.amount_due) filter (where not r.c) as amount
  from r cross join d
 group by r.s, d.today
 order by 2
$q$, $q$
with d as (select (select public.silo_business_today()) as today),
x as (
  select coalesce(nullif(btrim(p.workflow_status), ''), 'No state') as stage, p.id, p.invoice_number, p.vendor_name, p.amount_due, p.due_date,
         row_number() over (partition by coalesce(nullif(btrim(p.workflow_status), ''), 'No state')
                            order by coalesce(p.amount_due, 0) desc, p.due_date) as rn
    from public.payment_requests p cross join d
   where p.company_entity_id = {{company}}
     and not coalesce(p.completed, false)
     and p.due_date < d.today
)
select x.stage, 'bill' as record_type, x.id::text as record_key,
       coalesce(nullif(btrim(x.vendor_name), ''), 'No vendor named') as title,
       concat_ws(' · ', case when x.amount_due is null then 'no amount stated' else to_char(x.amount_due, 'FM$999,999,990') end,
                 coalesce('invoice ' || nullif(btrim(x.invoice_number), ''), 'no invoice number')) as detail,
       public.silo_day_count(d.today - x.due_date) || ' late' as value_label,
       true as late, coalesce(x.amount_due, 0) as weight
  from x cross join d
 where x.rn <= 8
 order by x.stage, x.rn
$q$),
('launches', null, $q$
with d as (select (select public.silo_business_today()) as today),
l as (
  select c.id, c.launch_date,
         exists (select 1 from public.launch_stock_readiness_v v where v.launch_id = c.id and v.readiness_id is not null) as linked,
         exists (select 1 from public.launch_stock_readiness_v v where v.launch_id = c.id and not coalesce(v.unknown_to_stock, true)) as matched,
         exists (select 1 from public.launch_stock_readiness_v v where v.launch_id = c.id and coalesce(v.is_sellable, false)) as selling
    from public.launch_calendar c cross join d
   where c.company_entity_id = {{company}} and c.archived_at is null
     and c.launch_date between d.today - 30 and d.today + 60
),
s as (
  select case when selling then 4 when matched then 3 when linked then 2 else 1 end as k, launch_date from l
),
st(k, stage) as (values (1, 'Nothing linked'), (2, 'Products linked'), (3, 'Stock matched'), (4, 'Selling'))
select st.stage, st.k as sort, count(s.k)::int as n,
       (count(s.k) filter (where st.k < 4 and s.launch_date < d.today))::int as late,
       st.k = 4 as done, null::numeric as amount
  from st cross join d
  left join s on s.k = st.k
 group by st.stage, st.k, d.today
 order by st.k
$q$, $q$
with d as (select (select public.silo_business_today()) as today),
l as (
  select c.title, c.launch_date,
         (select count(*) from public.launch_stock_readiness_v v where v.launch_id = c.id and v.readiness_id is not null) as products,
         (select count(*) from public.launch_stock_readiness_v v where v.launch_id = c.id and not coalesce(v.unknown_to_stock, true)) as matched,
         exists (select 1 from public.launch_stock_readiness_v v where v.launch_id = c.id and coalesce(v.is_sellable, false)) as selling
    from public.launch_calendar c cross join d
   where c.company_entity_id = {{company}} and c.archived_at is null
     and c.launch_date between d.today - 30 and d.today + 60
     and nullif(btrim(c.title), '') is not null
),
x as (
  select case when selling then 'Selling' when matched > 0 then 'Stock matched' when products > 0 then 'Products linked' else 'Nothing linked' end as stage,
         l.*, row_number() over (partition by case when selling then 4 when matched > 0 then 3 when products > 0 then 2 else 1 end
                                 order by abs(l.launch_date - (select today from d)), l.title) as rn
    from l
)
select x.stage, null::text as record_type, null::text as record_key, x.title as title,
       concat_ws(' · ', to_char(x.launch_date, 'Mon FMDD'),
                 case when x.products = 0 then 'no products linked' else x.products || case when x.products = 1 then ' product, ' else ' products, ' end || x.matched || ' matched to stock' end) as detail,
       case when x.launch_date < d.today then public.silo_day_count(d.today - x.launch_date) || ' in'
            when x.launch_date = d.today then 'today'
            else 'in ' || public.silo_day_count(x.launch_date - d.today) end as value_label,
       (x.launch_date < d.today and x.stage <> 'Selling') as late,
       (60 - abs(x.launch_date - d.today))::numeric as weight
  from x cross join d
 where x.rn <= 8
 order by x.stage, x.rn
$q$)
on conflict (area_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set stages_query = excluded.stages_query, items_query = excluded.items_query, active = true;

-- ------------------------------------------------------- the bill record type
insert into public.silo_record_types (record_type, company_entity_id, label, target_table, card_query) values
('bill', null, 'Bill', 'payment_requests', $q$
with k as (select distinct unnest({{keys}}) as key),
d as (select (select public.silo_business_today()) as today),
r as (
  select p.id::text as key, p.invoice_number, p.vendor_name, p.amount_due, p.due_date,
         p.workflow_status, coalesce(p.completed, false) as completed, p.updated_at
    from public.payment_requests p
   where p.company_entity_id = {{company}} and p.id::text in (select key from k)
)
select r.key, coalesce(nullif(btrim(r.vendor_name), ''), nullif(btrim(r.invoice_number), ''), 'Bill') as name, null::text as image_url,
       jsonb_build_array(
         jsonb_build_object('text', case when r.amount_due is null then 'No amount stated' else to_char(r.amount_due, 'FM$999,999,990') end,
                            'tone', case when r.amount_due is null then 'claim' else '' end),
         jsonb_build_object('text', coalesce('Invoice ' || nullif(btrim(r.invoice_number), ''), 'No invoice number'), 'tone', ''),
         jsonb_build_object('text', case when r.due_date is null then 'No due date'
                                         when r.completed then 'Completed'
                                         when r.due_date < d.today then public.silo_day_count(d.today - r.due_date) || ' past due'
                                         else 'Due ' || to_char(r.due_date, 'Mon FMDD') end,
                            'tone', case when not r.completed and r.due_date < d.today then 'neg' else '' end),
         jsonb_build_object('text', 'Reads ' || coalesce(nullif(btrim(r.workflow_status), ''), 'no state'), 'tone', 'claim')
       ) as facts,
       r.updated_at as as_of,
       '/v2/request_manager.html' as open_href
  from r cross join d
$q$)
on conflict (record_type, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set label = excluded.label, target_table = excluded.target_table, card_query = excluded.card_query, active = true;

select public.attach_stamp_company_entity_id_triggers();
