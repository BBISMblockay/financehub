-- 20261214110000 -- A day summarised BEFORE its journeys arrived must be
-- summarised again.
--
-- Found on production the hour 20261214080000 went live: Shopify's
-- customerJourneySummary does not arrive with the order. Measured on
-- 2026-12-14 for Baseballism, by order day:
--
--   2026-12-13  1,723 orders      0 with journey evidence
--   2026-12-12  1,974 orders  1,974 with evidence, fetched ~1.5 days after
--   2026-12-11  1,168 orders  1,168 with evidence, fetched ~2.5 days after
--
-- So the day the nightly run summarises first is always a day with no
-- journeys at all. affiliate_source_days_pending re-reads the most recent
-- p_recheck days (3), which happens to cover a 1.5-day lag on this store --
-- and would not cover a slower one. A day whose journeys landed on the fourth
-- day would keep its zeros for ever: its channel counts would be right, its
-- referring sites would be silently absent, and the journey-position signal
-- that distinguishes a coupon site from a real referrer would never fire for
-- it.
--
-- A window guess is the wrong instrument. The question the summariser can
-- answer for itself is whether the EVIDENCE arrived: how many of the day's
-- orders have an attribution row at all. A day some of whose orders have none
-- is PROVISIONAL, and stays pending until the rest land, however many nights
-- that takes. A day with no orders is simply done, and so is a day Shopify has
-- answered for in full -- even when every journey in it is empty or points at
-- the brand's own store, because that is an answer and not a gap.

alter table public.affiliate_source_day_state
  add column if not exists orders integer not null default 0,
  add column if not exists orders_with_evidence integer not null default 0,
  add column if not exists touches integer not null default 0,
  add column if not exists provisional boolean not null default false;

-- Days 20261214080000 already recorded are judged by the same question the
-- summariser now asks, read from the same two tables: how many of the day's
-- orders have an attribution row. Counting the touches it wrote instead would
-- call a day with one journey among a thousand orders finished (review cycle 2
-- of #1680), and once it fell out of the recheck window the other 999 would
-- never be read.
with st as (
  select s.company_entity_id, s.day,
         public.affiliate_company_timezone(s.company_entity_id) as tz
    from public.affiliate_source_day_state s
   where s.orders = 0 and s.touches = 0 and not s.provisional
),
cnt as (
  select st.company_entity_id, st.day,
         count(distinct so.order_id)::int as orders,
         count(distinct ao.order_id)::int as orders_with_evidence
    from st
    join public.shopify_orders so
      on so.company_entity_id = st.company_entity_id
     and (so.shopify_created_at at time zone st.tz)::date = st.day
    left join public.shopify_attribution_orders ao
      on ao.company_entity_id = so.company_entity_id and ao.order_id = so.order_id
   group by 1, 2
),
t as (
  select company_entity_id, day, coalesce(sum(touches), 0)::int as touches
    from public.affiliate_source_daily
   group by 1, 2
)
update public.affiliate_source_day_state s
   set orders = c.orders,
       orders_with_evidence = c.orders_with_evidence,
       touches = coalesce(t.touches, 0),
       provisional = (c.orders > c.orders_with_evidence)
  from cnt c
       left join t on t.company_entity_id = c.company_entity_id and t.day = c.day
 where c.company_entity_id = s.company_entity_id and c.day = s.day
   and s.orders = 0 and s.touches = 0 and not s.provisional;

comment on column public.affiliate_source_day_state.provisional is
  'True when some of the day''s orders have no attribution row yet, which means Shopify''s customerJourneySummary has not arrived for them. Judged on whether the EVIDENCE arrived, not on whether it yielded a countable site: an empty journey and a journey to the brand''s own store are both answers. A provisional day stays pending until the rest of its evidence lands, however many nights that takes, for as long as the backfill window reaches it.';
comment on column public.affiliate_source_day_state.orders_with_evidence is
  'How many of the day''s orders have an attribution row. Equal to orders once Shopify has answered for all of them, which is what ends a provisional day.';

create or replace function public.affiliate_summarise_order_sources(
  p_company uuid,
  p_day date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tz      text;
  v_today   date;
  v_day     date;
  v_rows     integer := 0;
  v_total    integer := 0;
  v_orders   integer := 0;
  v_evidence integer := 0;
  v_touches  integer := 0;
begin
  if p_company is null then
    raise exception 'affiliate_summarise_order_sources: a company is required';
  end if;
  -- The nightly run calls this with the service role, which has no person and
  -- no active company. Everyone else is held to their own company and the
  -- manager gate, the same shape as every other affiliate entry point.
  if coalesce(auth.role()::text, '') <> 'service_role'
     and (p_company is distinct from public.active_company_id()
          or not public.can_manage_affiliate_programs()) then
    raise exception 'affiliate_summarise_order_sources: not permitted for this company'
      using errcode = '42501';
  end if;

  v_today := public.affiliate_company_today(p_company);
  v_tz := public.affiliate_company_timezone(p_company);
  v_day := coalesce(p_day, v_today);
  if v_day > v_today then
    raise exception 'affiliate_summarise_order_sources: % is not a day this company has had yet', v_day
      using errcode = '22007';
  end if;

  -- The day is replaced whole, so a re-run writes the same numbers and a
  -- late-arriving order is picked up by the next sweep of its own day.
  delete from public.affiliate_source_daily
   where company_entity_id = p_company and day = v_day;

  with ord as (
    select so.order_id,
           coalesce(nullif(btrim(m.display_name), ''), nullif(btrim(so.source_name), ''), 'Unknown') as channel,
           (jsonb_typeof(so.discount_codes) = 'array' and jsonb_array_length(so.discount_codes) > 0) as has_code,
           exists (
             select 1 from jsonb_array_elements_text(case when jsonb_typeof(so.discount_codes) = 'array'
                                                          then so.discount_codes else '[]'::jsonb end) d
              join public.affiliate_codes ac
                on ac.company_entity_id = p_company and lower(btrim(ac.code)) = lower(btrim(d))
           ) as has_affiliate_code,
           ao.evidence
      from public.shopify_orders so
      left join public.shopify_channel_map m
        on m.company_entity_id = so.company_entity_id and m.source_name = so.source_name
      left join public.shopify_attribution_orders ao
        on ao.company_entity_id = so.company_entity_id and ao.order_id = so.order_id
     where so.company_entity_id = p_company
       and (so.shopify_created_at at time zone v_tz)::date = v_day
  ),
  -- The brand's own addresses never suggest anything: a visit from its own
  -- store or its programs' store_url is the shopper coming back, and it is
  -- read from the company's own records rather than written down here.
  own as (
    select lower(btrim(h)) as host from (
      select regexp_replace(lower(sc.shop_domain), '^https?://(www\.)?', '') as h
        from public.shopify_connections sc where sc.company_entity_id = p_company
      union
      select split_part(regexp_replace(lower(ap.store_url), '^https?://(www\.)?', ''), '/', 1)
        from public.affiliate_programs ap
       where ap.company_entity_id = p_company and coalesce(ap.store_url, '') <> ''
    ) s where coalesce(btrim(h), '') <> ''
  ),
  -- Every visit of every journey, with its position, so first touch and
  -- late-last touch are counted from the same pass.
  visit as (
    select o.order_id,
           jsonb_array_length(o.evidence->'order'->'customerJourneySummary'->'moments'->'nodes') as n,
           row_number() over (partition by o.order_id
                              order by (x->>'occurredAt'), (x->>'id')) as pos,
           public.affiliate_journey_host(x) as host
      from ord o,
           lateral jsonb_array_elements(o.evidence->'order'->'customerJourneySummary'->'moments'->'nodes') x
     where jsonb_typeof(o.evidence->'order'->'customerJourneySummary'->'moments'->'nodes') = 'array'
  ),
  -- An order belongs to the source of its LAST visit, which is what the rules
  -- judge by default (last click decides, Blake 2026-12-13).
  chan as (
    select 'channel'::text as kind, o.channel as value,
           count(*)::int as orders,
           count(*) filter (where o.has_code)::int as orders_with_code,
           count(*) filter (where o.has_affiliate_code)::int as orders_with_affiliate_code,
           count(*) filter (where coalesce(o.evidence->'order'->'customerJourneySummary'->'lastVisit', 'null'::jsonb) = 'null'::jsonb)::int as no_journey_orders,
           0 as touches, 0 as first_touches, 0 as late_last_touches
      from ord o
     group by 2
  ),
  site as (
    select 'referrer_host'::text as kind, v.host as value,
           count(distinct v.order_id) filter (where v.pos = v.n)::int as orders,
           count(distinct v.order_id) filter (where v.pos = v.n and o.has_code)::int as orders_with_code,
           count(distinct v.order_id) filter (where v.pos = v.n and o.has_affiliate_code)::int as orders_with_affiliate_code,
           0 as no_journey_orders,
           count(*)::int as touches,
           count(*) filter (where v.pos = 1)::int as first_touches,
           count(*) filter (where v.pos = v.n and v.n > 1)::int as late_last_touches
      from visit v join ord o on o.order_id = v.order_id
     where v.host is not null
       and not exists (select 1 from own w where v.host = w.host or v.host like ('%.' || w.host))
     group by 2
  )
  insert into public.affiliate_source_daily (
    company_entity_id, day, kind, value, orders, orders_with_code,
    orders_with_affiliate_code, no_journey_orders, touches, first_touches, late_last_touches)
  select p_company, v_day, s.kind, left(s.value, 200), s.orders, s.orders_with_code,
         s.orders_with_affiliate_code, s.no_journey_orders, s.touches, s.first_touches, s.late_last_touches
    from (select * from chan union all select * from site) s
   where coalesce(btrim(s.value), '') <> ''
     and (s.orders > 0 or s.touches > 0);

  get diagnostics v_rows = row_count;
  v_total := v_total + v_rows;

  -- Read back from what was just written, so the day's own record cannot
  -- disagree with the counts the page reads.
  select coalesce(sum(d.orders) filter (where d.kind = 'channel'), 0),
         coalesce(sum(d.touches), 0)
    into v_orders, v_touches
    from public.affiliate_source_daily d
   where d.company_entity_id = p_company and d.day = v_day;

  -- Whether the EVIDENCE arrived, which is not the same question as whether
  -- it yielded a countable site. Two cases the touch count gets wrong, both
  -- raised by review cycle 1:
  --   * part of a day arrives early. One journey among a thousand orders would
  --     end the day, and the other 999 would never be counted.
  --   * a day whose journeys all point at the brand's own store is filtered
  --     down to zero touches, and would be re-read every night for 90 days
  --     although nothing is missing.
  -- An attribution row IS the evidence: the journey inside it may be empty,
  -- and often is (121 of JON10's Shop App orders had no visits at all), but
  -- that is Shopify's answer, not a gap in it.
  select count(*)::int
    into v_evidence
    from public.shopify_orders so
    join public.shopify_attribution_orders ao
      on ao.company_entity_id = so.company_entity_id and ao.order_id = so.order_id
   where so.company_entity_id = p_company
     and (so.shopify_created_at at time zone v_tz)::date = v_day;

  -- The day is done, even if it held nothing worth a row -- unless some of its
  -- orders have no journey answer yet, in which case this day's referring
  -- sites are not absent but UNKNOWN.
  insert into public.affiliate_source_day_state (
    company_entity_id, day, rows_written, orders, orders_with_evidence, touches, provisional, computed_at)
       values (p_company, v_day, v_total, v_orders, v_evidence, v_touches, (v_orders > v_evidence), now())
  on conflict (company_entity_id, day)
    do update set rows_written = excluded.rows_written, orders = excluded.orders,
                  orders_with_evidence = excluded.orders_with_evidence,
                  touches = excluded.touches, provisional = excluded.provisional,
                  computed_at = excluded.computed_at;

  return jsonb_build_object('company_entity_id', p_company, 'day', v_day,
                            'timezone', v_tz, 'rows_written', v_total,
                            'orders', v_orders, 'orders_with_evidence', v_evidence,
                            'touches', v_touches, 'provisional', (v_orders > v_evidence));
end;
$$;

comment on function public.affiliate_summarise_order_sources(uuid, date) is
  'Summarises ONE day of a company''s sales channels and referring sites into affiliate_source_daily, in that company''s own business timezone. Counts only -- no customer, no order, no money. One day per call on purpose: a loop inside the function would share one statement timeout and roll back every day it had written. Records the day in affiliate_source_day_state, marking it provisional when it had orders but no journey visits, because Shopify''s journeys arrive a day or more after the order. A re-run writes the same numbers.';

revoke execute on function public.affiliate_summarise_order_sources(uuid, date) from public, anon;
grant execute on function public.affiliate_summarise_order_sources(uuid, date) to authenticated, service_role;

-- Which days the nightly run should ask for, newest first. Dropped rather
-- than replaced: a set-returning function cannot gain a column in place.
drop function if exists public.affiliate_source_days_pending(uuid, integer, integer);
drop function if exists public.affiliate_source_days_pending(uuid, integer, integer, integer);
create or replace function public.affiliate_source_days_pending(
  p_company uuid,
  p_days integer default 90,
  p_recheck integer default 3
)
returns table (day date, already_summarised boolean, provisional boolean)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today   date;
  v_days    integer := least(greatest(coalesce(p_days, 90), 1), 365);
  v_recheck integer := least(greatest(coalesce(p_recheck, 3), 0), v_days);
begin
  if p_company is null then
    raise exception 'affiliate_source_days_pending: a company is required';
  end if;
  if coalesce(auth.role()::text, '') <> 'service_role'
     and (p_company is distinct from public.active_company_id()
          or not public.can_manage_affiliate_programs()) then
    raise exception 'affiliate_source_days_pending: not permitted for this company'
      using errcode = '42501';
  end if;
  v_today := public.affiliate_company_today(p_company);

  return query
  with want as (
    select generate_series(v_today - v_days + 1, v_today, interval '1 day')::date as d
  ),
  have as (
    select s.day, s.provisional from public.affiliate_source_day_state s
     where s.company_entity_id = p_company and s.day > v_today - v_days
  )
  select w.d, (h.day is not null), coalesce(h.provisional, false)
    from want w left join have h on h.day = w.d
   where h.day is null                                        -- never summarised
      or h.provisional                                        -- still waiting on its journeys
      or w.d > v_today - v_recheck                            -- recent enough to still change
   order by w.d desc;
end;
$$;

comment on function public.affiliate_source_days_pending(uuid, integer, integer) is
  'The days the nightly run should summarise for this company, newest first: every day with nothing written for it, every day still waiting on its journeys (provisional), and the most recent few days whatever is written for them, because an order can arrive or be refunded after its own day was summarised. A provisional day stays in the list for as long as p_days reaches it, however late Shopify answers; the caller''s wall-clock budget, not a staleness window, is what bounds the work. already_summarised and provisional say which is which, so a caller with a time budget can spend it on the days that have nothing first.';

revoke execute on function public.affiliate_source_days_pending(uuid, integer, integer) from public, anon;
grant execute on function public.affiliate_source_days_pending(uuid, integer, integer) to authenticated, service_role;

select public.attach_stamp_company_entity_id_triggers();
select public.attach_affiliate_same_company_twins();
select public.attach_affiliate_program_scope_triggers();
