-- Today: watch an area, or stop watching it (20261215120000).
--
-- Blake, 2026-12-15: "v4 if not watching a section or item -- what is play?
-- can we toggle "not watched" vs "watched"", then "go" on the mockup
-- https://claude.ai/artifact/KGYKgNAR4EXxW2qrYJ9bDF
--
-- An area is watched when Today has a check for it. Until now a check could
-- only arrive by migration. Here:
--   silo_today_watch_offers  a watcher SILO offers for an area, as DATA: the
--                            rule in words, the check it becomes, and a
--                            backtest that replays the rule on the last 12
--                            weeks so the person sees what it would have said
--                            before they turn it on. NULL company = shipped to
--                            every workspace; a workspace row overrides.
--   silo_today_watch_start   copies an offer into silo_today_checks for the
--                            ACTIVE company (origin 'person'). Admins only:
--                            it changes what everyone in the workspace sees.
--   silo_today_watch_stop    turns such a check off for the workspace. Only a
--                            watch started this way; a shipped check is muted
--                            per person instead.
--   silo_today_watch_mutes   per person: pause a check until a date, or stop
--                            it just for me ('infinity'). Own rows only.
-- The offer's SQL is never taken from the caller: start reads it from the
-- offer row by key, so a press cannot smuggle a query into the checks table.

create table if not exists public.silo_today_watch_offers (
  offer_key text not null,
  company_entity_id uuid references public.entities(id) on delete cascade,
  area_key text not null,
  rule text not null,
  cadence text not null,
  check_title text not null,
  check_query text not null,
  backtest_query text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_today_watch_offers_key check (offer_key ~ '^[a-z][a-z0-9_.]{2,40}$'),
  constraint silo_today_watch_offers_area check (area_key ~ '^[a-z][a-z0-9_]{0,40}$'),
  constraint silo_today_watch_offers_words check (length(btrim(rule)) between 8 and 200 and length(btrim(cadence)) between 2 and 60
                                                  and length(btrim(check_title)) between 2 and 80),
  constraint silo_today_watch_offers_query_shape check (
    length(check_query) between 20 and 8000 and length(backtest_query) between 20 and 8000
    and check_query ~* '^\s*(select|with)\s' and backtest_query ~* '^\s*(select|with)\s'
    and position(';' in check_query) = 0 and position(';' in backtest_query) = 0
    and position('{{company}}' in check_query) > 0 and position('{{company}}' in backtest_query) > 0
    and check_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
    and backtest_query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\y'
  )
);
create unique index if not exists silo_today_watch_offers_one
  on public.silo_today_watch_offers (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid));

alter table public.silo_today_watch_offers enable row level security;
drop policy if exists silo_today_watch_offers_read on public.silo_today_watch_offers;
create policy silo_today_watch_offers_read on public.silo_today_watch_offers
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
revoke all on table public.silo_today_watch_offers from anon;
revoke insert, update, delete on table public.silo_today_watch_offers from authenticated;
grant select on table public.silo_today_watch_offers to authenticated;

create table if not exists public.silo_today_watch_mutes (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  created_by uuid not null default auth.uid(),
  check_key text not null,
  until timestamptz not null,
  created_at timestamptz not null default now(),
  constraint silo_today_watch_mutes_key check (check_key ~ '^[a-z][a-z0-9_.]{2,60}$'),
  constraint silo_today_watch_mutes_once unique (company_entity_id, created_by, check_key)
);
alter table public.silo_today_watch_mutes enable row level security;
drop policy if exists silo_today_watch_mutes_read on public.silo_today_watch_mutes;
create policy silo_today_watch_mutes_read on public.silo_today_watch_mutes
  for select to authenticated
  using (company_entity_id = public.active_company_id() and created_by = auth.uid());
drop policy if exists silo_today_watch_mutes_add on public.silo_today_watch_mutes;
create policy silo_today_watch_mutes_add on public.silo_today_watch_mutes
  for insert to authenticated
  with check (company_entity_id = public.active_company_id() and created_by = auth.uid());
drop policy if exists silo_today_watch_mutes_change on public.silo_today_watch_mutes;
create policy silo_today_watch_mutes_change on public.silo_today_watch_mutes
  for update to authenticated
  using (company_entity_id = public.active_company_id() and created_by = auth.uid())
  with check (company_entity_id = public.active_company_id() and created_by = auth.uid());
drop policy if exists silo_today_watch_mutes_remove on public.silo_today_watch_mutes;
create policy silo_today_watch_mutes_remove on public.silo_today_watch_mutes
  for delete to authenticated
  using (company_entity_id = public.active_company_id() and created_by = auth.uid());
revoke all on table public.silo_today_watch_mutes from anon;
grant select, insert, delete on table public.silo_today_watch_mutes to authenticated;
revoke update on table public.silo_today_watch_mutes from authenticated;
grant update (until) on table public.silo_today_watch_mutes to authenticated;

-- Start: the offer becomes the workspace's own check. Returns its check_key.
create or replace function public.silo_today_watch_start(p_offer text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_co uuid := public.active_company_id();
  v_o public.silo_today_watch_offers;
  v_key text;
  v_n int;
begin
  if v_co is null or auth.uid() is null then
    raise exception 'No active workspace' using errcode = '42501';
  end if;
  if not coalesce(public.is_entity_admin(v_co), false) then
    raise exception 'Only a workspace admin can start a watch' using errcode = '42501';
  end if;
  select * into v_o from public.silo_today_watch_offers o
   where o.offer_key = p_offer and o.active
     and (o.company_entity_id is null or o.company_entity_id = v_co)
   order by o.company_entity_id is null
   limit 1;
  if not found then
    raise exception 'No such watcher' using errcode = 'P0002';
  end if;
  v_key := v_o.offer_key || '.w' || substr(replace(v_co::text, '-', ''), 1, 12);
  insert into public.silo_today_checks (check_key, company_entity_id, area_key, title, slot, origin, query, active)
  values (v_key, v_co, v_o.area_key, v_o.check_title, 500, 'person', v_o.check_query, true)
  on conflict (check_key) do update
     set active = true, query = excluded.query, title = excluded.title, area_key = excluded.area_key
   where public.silo_today_checks.company_entity_id = v_co
     and public.silo_today_checks.origin = 'person';
  get diagnostics v_n = row_count;
  if v_n <> 1 then
    raise exception 'That watcher could not be started' using errcode = '42501';
  end if;
  return v_key;
end $$;

-- Stop for the workspace: only a watch started from Today.
create or replace function public.silo_today_watch_stop(p_check text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_co uuid := public.active_company_id();
  v_n int;
begin
  if v_co is null or auth.uid() is null then
    raise exception 'No active workspace' using errcode = '42501';
  end if;
  if not coalesce(public.is_entity_admin(v_co), false) then
    raise exception 'Only a workspace admin can stop a watch for everyone' using errcode = '42501';
  end if;
  update public.silo_today_checks c set active = false
   where c.check_key = p_check and c.company_entity_id = v_co and c.origin = 'person' and c.active;
  get diagnostics v_n = row_count;
  if v_n <> 1 then
    raise exception 'Only a watch started on Today can be stopped for the workspace' using errcode = 'P0002';
  end if;
end $$;

revoke all on function public.silo_today_watch_start(text) from public, anon;
revoke all on function public.silo_today_watch_stop(text) from public, anon;
grant execute on function public.silo_today_watch_start(text) to authenticated;
grant execute on function public.silo_today_watch_stop(text) to authenticated;

-- The first offer SILO ships: returns, week over the same week last year.
-- It reads only redo_returns, a SILO table every workspace with Redo has.
insert into public.silo_today_watch_offers (offer_key, company_entity_id, area_key, rule, cadence, check_title, check_query, backtest_query)
values ('returns.vs_last_year', null, 'returns',
  'Tell me when returns run 25% above the same week last year.',
  'every week', 'Returns above last year',
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', r.redo_created_at)::date as wk, count(*) as n, sum(coalesce(r.refund_amount, 0)) as refunds
    from public.redo_returns r
   where r.company_entity_id = {{company}}
     and r.redo_created_at >= (select last_wk - 448 from b) and r.redo_created_at < (select last_wk + 7 from b)
   group by 1
),
x as (
  select s.wk, coalesce(t.n, 0) as n, coalesce(l.n, 0) as ly, coalesce(t.refunds, 0) as refunds,
         coalesce(t.n, 0) >= 1.25 * coalesce(l.n, 0) and coalesce(l.n, 0) >= 20 as fired
    from (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g) s
    left join w t on t.wk = s.wk
    left join w l on l.wk = s.wk - 364
)
select x.wk as day, x.n as value, x.ly as last_year,
       'Returns ran ' || to_char(f.n, 'FM999,999') || ' last week, ' || round(100.0 * (f.n - f.ly) / f.ly) || '% over the same week last year.' as headline,
       round(f.refunds) as stake_usd,
       '$' || to_char(round(f.refunds), 'FM999,999,999') || ' refunded' as stake_label,
       f.wk::text || '|' || f.n as watch,
       '/v2/returns-overview.html' as open_href
  from x, (select * from x, b where x.wk = b.last_wk) f
 where f.fired
 order by x.wk$q$,
$q$with b as (select date_trunc('week', (select public.silo_business_today()))::date - 7 as last_wk),
w as (
  select date_trunc('week', r.redo_created_at)::date as wk, count(*) as n, sum(coalesce(r.refund_amount, 0)) as refunds
    from public.redo_returns r
   where r.company_entity_id = {{company}}
     and r.redo_created_at >= (select last_wk - 448 from b) and r.redo_created_at < (select last_wk + 7 from b)
   group by 1
),
x as (
  select s.wk, coalesce(t.n, 0) as n, coalesce(l.n, 0) as ly, coalesce(t.refunds, 0) as refunds,
         coalesce(t.n, 0) >= 1.25 * coalesce(l.n, 0) and coalesce(l.n, 0) >= 20 as fired
    from (select b.last_wk - 7 * g as wk from b, generate_series(0, 11) g) s
    left join w t on t.wk = s.wk
    left join w l on l.wk = s.wk - 364
)
select to_char(x.wk, 'Mon FMDD') as label, x.n as value, x.ly as last_year, x.fired
  from x order by x.wk$q$)
on conflict (offer_key, coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
do update set rule = excluded.rule, cadence = excluded.cadence, check_title = excluded.check_title,
              check_query = excluded.check_query, backtest_query = excluded.backtest_query, area_key = excluded.area_key, active = true;

select public.attach_stamp_company_entity_id_triggers();
