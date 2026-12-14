-- 20261214080000 -- SILO suggests which of a brand's own channels and
-- referring sites look like affiliate code leaks.
--
-- Blake 2026-12-14: "On aff block can you suggest from known sites" /
-- "knowing what has potential leak is half battle so suggestions help".
--
-- 20261213060000 can only show a source that is ALREADY on an affiliate
-- order: affiliate_payout_block_candidates_v reads attributed orders. That
-- finds the leak you have, never the one arriving. This reads the whole
-- store's journeys instead and scores every source against THE SAME BRAND'S
-- OWN BASELINE, so there is no threshold and no domain in the code:
--
--   * affiliate-code lift -- the share of a source's orders carrying one of
--     this brand's affiliate codes over the same share store-wide. Measured
--     on Baseballism 2026-12-14: the Shop App channel is 2.2% of orders and
--     carries 188 of 355 affiliate-code orders, a 42x lift, against 1 in 350
--     on the online store. That is the JON10 signature.
--   * journey position -- how often a site STARTS a journey against how often
--     it arrives LAST after other visits. A real referrer introduces the
--     shopper; a coupon or cashback site turns up at the end, after they have
--     already chosen. capitaloneshopping.com 1% first / 69% last,
--     simplycodes.com 3% / 50%, movarodeal.com 0% / 44% -- against google.com
--     40% first, duckduckgo.com 60%, instagram.com 31%.
--   * discount-code lift -- the share of its orders using ANY discount code
--     over the store's own share, which catches a code farm before an
--     affiliate code ever reaches it. Baseballism's baseline is 14%:
--     movarodeal 47%, worthepenny 38%, couponharborr 35%, simplycodes 29%.
--
-- The shipped coupon catalogue is a HINT on the card, never a signal: it
-- cannot know the next leak's domain.
--
-- A suggestion is never a rule. Studio's press writes the rule with
-- active = false like every other rule, and "Not a leak" is remembered here.
--
-- A known and accepted consequence: a checkout, discount-gateway or returns
-- step has the same journey shape as a coupon site, so auth.govx.com (the
-- brand's own military-discount gateway) and returns.getredo.com are
-- suggested on the first run. SILO cannot tell those apart by shape, and a
-- built-in list of exceptions is the hardcoding this project forbids, so they
-- are shown with their evidence and dismissed in one press.

-- ── 1. What a person has already judged ─────────────────────────────────────

create table if not exists public.affiliate_payout_block_dismissals (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  kind              text not null check (kind in ('channel', 'referrer_host')),
  pattern           text not null check (btrim(pattern) <> ''),
  note              text,
  created_at        timestamptz not null default now(),
  created_by        uuid references public.profiles(id),
  changed_by        uuid references public.profiles(id)
);

create unique index if not exists affiliate_payout_block_dismissals_identity
  on public.affiliate_payout_block_dismissals (company_entity_id, kind, lower(btrim(pattern)));

grant select, insert, update, delete on public.affiliate_payout_block_dismissals to authenticated;
grant all on public.affiliate_payout_block_dismissals to service_role;

comment on table public.affiliate_payout_block_dismissals is
  'Sources a person judged NOT to be a leak. A dismissal suppresses the suggestion and nothing else: it is not a rule, it blocks nothing, and deleting the row brings the suggestion back. Its own list is shown in Studio so a dismissal is never invisible.';

alter table public.affiliate_payout_block_dismissals enable row level security;

drop policy if exists affiliate_payout_block_dismissals_select on public.affiliate_payout_block_dismissals;
create policy affiliate_payout_block_dismissals_select on public.affiliate_payout_block_dismissals
  for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists affiliate_payout_block_dismissals_write on public.affiliate_payout_block_dismissals;
create policy affiliate_payout_block_dismissals_write on public.affiliate_payout_block_dismissals
  for all to authenticated
  using (company_entity_id = public.active_company_id() and public.can_manage_affiliate_programs())
  with check (company_entity_id = public.active_company_id() and public.can_manage_affiliate_programs());

-- ── 2. The daily summary the page reads ─────────────────────────────────────
--
-- Never computed on page load. 30 days of Baseballism is 68k orders and about
-- 900k journey visits; the first draft of this query timed out at 60 seconds,
-- which is six times the API statement timeout every caller shares. So the
-- nightly affiliate run summarises each DAY once and the page reads the
-- summary.

create table if not exists public.affiliate_source_daily (
  company_entity_id   uuid not null references public.entities(id) on delete cascade,
  day                 date not null,
  kind                text not null check (kind in ('channel', 'referrer_host')),
  value               text not null,
  orders              integer not null default 0,
  orders_with_code    integer not null default 0,
  orders_with_affiliate_code integer not null default 0,
  no_journey_orders   integer not null default 0,
  touches             integer not null default 0,
  first_touches       integer not null default 0,
  late_last_touches   integer not null default 0,
  computed_at         timestamptz not null default now(),
  primary key (company_entity_id, day, kind, value)
);

grant select on public.affiliate_source_daily to authenticated;
grant all on public.affiliate_source_daily to service_role;

comment on table public.affiliate_source_daily is
  'One row per day per sales channel and per referring site: how many orders it brought, how many used any discount code, how many used one of this brand''s affiliate codes, and -- for a site -- how its visits sit in the journey (first touch against arriving last after others). Written by the nightly affiliate run, read by the payout block suggestions. Counts only; it names no customer and no order.';
comment on column public.affiliate_source_daily.late_last_touches is
  'Visits that were the LAST of a journey with more than one visit. High here with first_touches near zero is the code-discovery shape: the site did not introduce the shopper, it arrived once they had chosen.';
comment on column public.affiliate_source_daily.no_journey_orders is
  'Orders from this source with no journey at all. 121 of the Shop App orders carrying JON10 were these, which is why a referring-site rule can never see them and only a channel rule can.';

alter table public.affiliate_source_daily enable row level security;

drop policy if exists affiliate_source_daily_select on public.affiliate_source_daily;
create policy affiliate_source_daily_select on public.affiliate_source_daily
  for select to authenticated
  using (company_entity_id = public.active_company_id());
-- No write policy: the nightly run writes it with the service role, which RLS
-- does not apply to. Nothing a person presses writes a count.

-- Which days have been summarised, whatever they held. A day with no orders
-- writes no counts, so without this the backfill would ask for every quiet
-- day again every night and never finish. This table IS the backfill cursor.
create table if not exists public.affiliate_source_day_state (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  day               date not null,
  rows_written      integer not null default 0,
  computed_at       timestamptz not null default now(),
  primary key (company_entity_id, day)
);

alter table public.affiliate_source_day_state enable row level security;

drop policy if exists affiliate_source_day_state_select on public.affiliate_source_day_state;
create policy affiliate_source_day_state_select on public.affiliate_source_day_state
  for select to authenticated
  using (company_entity_id = public.active_company_id());
-- No write policy, for the same reason as affiliate_source_daily: the nightly
-- run writes it with the service role.

grant select on public.affiliate_source_day_state to authenticated;
grant all on public.affiliate_source_day_state to service_role;

comment on table public.affiliate_source_day_state is
  'One row per day this company''s order sources have been summarised, written even when the day held nothing. It is the backfill cursor: affiliate_source_days_pending asks for the days missing from here, so a 90-day first backfill resumes across nights instead of starting again.';

-- One place that turns a journey visit into a host, so the summariser and
-- anything after it read a referrer the same way. A value that is not shaped
-- like a host is dropped rather than suggested: Shopify writes "direct",
-- "email", "an unknown source" and a channel's own name into the same field,
-- and none of those is a site a rule could ever match.
create or replace function public.affiliate_journey_host(p_visit jsonb)
returns text
language sql
immutable
as $$
  -- Lowercased BEFORE the scheme and www are stripped: Shopify writes
  -- "https://WWW.CouponFarm.Example/deals", and a case-sensitive strip would
  -- leave "www.couponfarm.example" beside "couponfarm.example" as two sites.
  select h from (
    select btrim(coalesce(
      nullif(split_part(regexp_replace(lower(coalesce(p_visit->>'referrerUrl', '')), '^https?://(www\.)?', ''), '/', 1), ''),
      nullif(split_part(regexp_replace(lower(coalesce(p_visit->>'source', '')), '^https?://(www\.)?', ''), '/', 1), ''),
      '')) as h
  ) v
   where h <> '' and position('.' in h) > 0 and position(' ' in h) = 0
$$;

comment on function public.affiliate_journey_host(jsonb) is
  'The host a customerJourneySummary visit came from: the referrer URL, else the visit''s own source, lowercased and stripped of scheme, www and path. NULL for anything not shaped like a host ("direct", "email", "an unknown source", a channel name), because a rule could never match those.';

revoke execute on function public.affiliate_journey_host(jsonb) from public, anon;
grant execute on function public.affiliate_journey_host(jsonb) to authenticated, service_role;

-- ── 3. The summariser ───────────────────────────────────────────────────────

-- A company's own business day. silo_business_today() is this company's day
-- only when there IS an active company; the nightly run has none, so the
-- timezone is read from the company named in the argument.
create or replace function public.affiliate_company_timezone(p_company uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select nullif(btrim(cs.business_timezone), '') from public.company_settings cs
      where cs.company_entity_id = p_company),
    'America/Los_Angeles')
$$;

create or replace function public.affiliate_company_today(p_company uuid)
returns date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (now() at time zone public.affiliate_company_timezone(p_company))::date
$$;

revoke execute on function public.affiliate_company_timezone(uuid) from public, anon;
revoke execute on function public.affiliate_company_today(uuid) from public, anon;
grant execute on function public.affiliate_company_timezone(uuid) to authenticated, service_role;
grant execute on function public.affiliate_company_today(uuid) to authenticated, service_role;

-- ONE DAY PER CALL, and the caller loops. Review cycle 1 of #1677 was right
-- that a loop INSIDE the function does not restart the statement timeout:
-- PostgREST sees one outer statement whatever the function does inside it, so
-- a 90-day first backfill would roll back every day it had already written
-- the moment it ran out of time. One day is one statement, one timeout and one
-- committed result, which is also what makes a backfill resumable: the days
-- already in affiliate_source_daily ARE the cursor
-- (affiliate_source_days_pending below reads them).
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
  v_tz    text;
  v_today date;
  v_day   date;
  v_rows  integer := 0;
  v_total integer := 0;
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
  -- An order belongs to the source of its LAST visit, which is what the
  -- rules judge by default (last click decides, Blake 2026-12-13).
  last_host as (
    select v.order_id, v.host
      from visit v
     where v.pos = v.n and v.host is not null
  ),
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

  -- The day is done, even if it held nothing worth a row.
  insert into public.affiliate_source_day_state (company_entity_id, day, rows_written, computed_at)
       values (p_company, v_day, v_total, now())
  on conflict (company_entity_id, day)
    do update set rows_written = excluded.rows_written, computed_at = excluded.computed_at;

  return jsonb_build_object('company_entity_id', p_company, 'day', v_day,
                           'timezone', v_tz, 'rows_written', v_total);
end;
$$;

comment on function public.affiliate_summarise_order_sources(uuid, date) is
  'Summarises ONE day of a company''s sales channels and referring sites into affiliate_source_daily, in that company''s own business timezone. Counts only -- no customer, no order, no money. One day per call on purpose: a loop inside the function would share one statement timeout and roll back every day it had written. The nightly affiliate run calls it once per day that affiliate_source_days_pending names. A re-run writes the same numbers.';

revoke execute on function public.affiliate_summarise_order_sources(uuid, date) from public, anon;
grant execute on function public.affiliate_summarise_order_sources(uuid, date) to authenticated, service_role;

-- Which days the nightly run should ask for, newest first. It is declared
-- here rather than worked out by the caller because two things decide it and
-- both belong to the data: the company's own business day, and the fact that
-- the most recent days must be re-read however complete they look (an order
-- can arrive, or be refunded, after its own day has been summarised).
create or replace function public.affiliate_source_days_pending(
  p_company uuid,
  p_days integer default 90,
  p_recheck integer default 3
)
returns table (day date, already_summarised boolean)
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
    select s.day from public.affiliate_source_day_state s
     where s.company_entity_id = p_company and s.day > v_today - v_days
  )
  select w.d, (h.day is not null)
    from want w left join have h on h.day = w.d
   where h.day is null or w.d > v_today - v_recheck
   order by w.d desc;
end;
$$;

comment on function public.affiliate_source_days_pending(uuid, integer, integer) is
  'The days the nightly run should summarise for this company, newest first: every day in the window with nothing written for it, plus the most recent few days whatever is written for them, because an order can arrive or be refunded after its own day was summarised. already_summarised says which is which, so a caller with a time budget can spend it on the empty days first.';

revoke execute on function public.affiliate_source_days_pending(uuid, integer, integer) from public, anon;
grant execute on function public.affiliate_source_days_pending(uuid, integer, integer) to authenticated, service_role;

-- ── 4. What the page asks for ───────────────────────────────────────────────
--
-- SECURITY INVOKER, so RLS on affiliate_source_daily answers for the caller's
-- own workspace and nothing here is a second tenant boundary to get wrong.
-- A function rather than a view because the window is the person's choice
-- (30 days by default, 90 behind a toggle) and a view takes no argument.

create or replace function public.affiliate_payout_block_suggestions(
  p_days integer default 30,
  p_min_orders integer default 20
)
returns table (
  kind text,
  value text,
  confidence text,
  orders bigint,
  orders_with_code bigint,
  orders_with_affiliate_code bigint,
  no_journey_orders bigint,
  code_rate numeric,
  affiliate_code_rate numeric,
  code_lift numeric,
  affiliate_code_lift numeric,
  first_touch_share numeric,
  late_last_share numeric,
  store_code_rate numeric,
  store_affiliate_code_rate numeric,
  share_of_store_orders numeric,
  first_day date,
  last_day date,
  on_silo_list boolean,
  reasons text[]
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
with w as (
  select greatest(least(coalesce(p_days, 30), 365), 1) as days,
         greatest(coalesce(p_min_orders, 20), 1) as min_orders
),
d as (
  select s.* from public.affiliate_source_daily s, w
   where s.day > ((select public.silo_business_today()) - w.days)
),
-- The store's own baseline, from the channel rows: every order belongs to
-- exactly one channel, so they add up to the store without double counting a
-- journey's visits.
base as (
  select sum(orders)::numeric as orders,
         sum(orders_with_code)::numeric as with_code,
         sum(orders_with_affiliate_code)::numeric as with_affiliate
    from d where kind = 'channel'
),
agg as (
  select d.kind, d.value,
         sum(d.orders) as orders,
         sum(d.orders_with_code) as orders_with_code,
         sum(d.orders_with_affiliate_code) as orders_with_affiliate_code,
         sum(d.no_journey_orders) as no_journey_orders,
         sum(d.touches) as touches,
         sum(d.first_touches) as first_touches,
         sum(d.late_last_touches) as late_last_touches,
         min(d.day) as first_day,
         max(d.day) as last_day
    from d group by 1, 2
),
rate as (
  select a.*,
         case when a.orders > 0 then round(a.orders_with_code::numeric / a.orders, 4) end as code_rate,
         case when a.orders > 0 then round(a.orders_with_affiliate_code::numeric / a.orders, 4) end as affiliate_code_rate,
         case when a.touches > 0 then round(a.first_touches::numeric / a.touches, 4) end as first_touch_share,
         case when a.touches > 0 then round(a.late_last_touches::numeric / a.touches, 4) end as late_last_share,
         case when (select orders from base) > 0 then round((select with_code from base) / (select orders from base), 4) end as store_code_rate,
         case when (select orders from base) > 0 then round((select with_affiliate from base) / (select orders from base), 4) end as store_affiliate_code_rate,
         case when (select orders from base) > 0 then round(a.orders::numeric / (select orders from base), 4) end as share_of_store_orders
    from agg a
),
lift as (
  select r.*,
         case when coalesce(r.store_code_rate, 0) > 0 and r.code_rate is not null
              then round(r.code_rate / r.store_code_rate, 2) end as code_lift,
         case when coalesce(r.store_affiliate_code_rate, 0) > 0 and r.affiliate_code_rate is not null
              then round(r.affiliate_code_rate / r.store_affiliate_code_rate, 2) end as affiliate_code_lift
    from rate r
),
-- Each signal is a ratio against this brand's own numbers, and each one has to
-- clear a floor of evidence as well as a ratio: a 40x lift on three orders is
-- arithmetic, not a leak.
scored as (
  select l.*,
         (l.affiliate_code_lift >= 5 and l.orders_with_affiliate_code >= 10) as sig_affiliate,
         (l.first_touch_share is not null and l.first_touch_share <= 0.10
            and l.late_last_share >= 0.30 and l.touches >= 20)               as sig_journey,
         (l.code_lift >= 2 and l.orders_with_code >= 10)                      as sig_code
    from lift l
),
-- SILO's shipped list is a HINT, not a signal: it raises confidence on a name
-- it recognises and never creates a suggestion, because it cannot know the
-- next leak's domain.
named as (
  select s.*, exists (
    select 1 from public.silo_coupon_source_catalog c
     where c.active and c.kind = 'referrer_host'
       and (case c.match_mode
              when 'exact'    then s.value = lower(btrim(c.pattern))
              when 'suffix'   then s.value = lower(btrim(c.pattern)) or s.value like ('%.' || lower(btrim(c.pattern)))
              when 'contains' then position(lower(btrim(c.pattern)) in s.value) > 0
            end)) as on_silo_list
    from scored s
)
select n.kind, n.value,
       case when (n.sig_affiliate and n.sig_journey)
                 or (n.sig_affiliate and n.sig_code)
                 or (n.sig_journey and n.sig_code)
                 or (n.sig_affiliate and n.affiliate_code_lift >= 20)
                 or (n.sig_journey and n.on_silo_list)
            then 'likely' else 'possible' end as confidence,
       n.orders, n.orders_with_code, n.orders_with_affiliate_code, n.no_journey_orders,
       n.code_rate, n.affiliate_code_rate, n.code_lift, n.affiliate_code_lift,
       n.first_touch_share, n.late_last_share,
       n.store_code_rate, n.store_affiliate_code_rate, n.share_of_store_orders,
       n.first_day, n.last_day, n.on_silo_list,
       array_remove(array[
         case when n.sig_affiliate then 'affiliate_code_lift' end,
         case when n.sig_journey   then 'journey_position' end,
         case when n.sig_code      then 'discount_code_lift' end,
         case when n.on_silo_list  then 'on_silo_list' end
       ], null) as reasons
  from named n, w
 where (n.sig_affiliate or n.sig_journey or n.sig_code)
   and n.orders >= w.min_orders
   -- Nothing a rule already covers, and nothing a person has judged.
   and not exists (
     select 1 from public.affiliate_payout_blocks r
      where r.active and r.kind = n.kind
        and (case r.match_mode
               when 'exact'    then n.value = lower(btrim(r.pattern))
               when 'suffix'   then n.value = lower(btrim(r.pattern)) or n.value like ('%.' || lower(btrim(r.pattern)))
               when 'contains' then position(lower(btrim(r.pattern)) in n.value) > 0
             end))
   and not exists (
     select 1 from public.affiliate_payout_block_dismissals x
      where x.kind = n.kind and lower(btrim(x.pattern)) = n.value)
 order by (case when (n.sig_affiliate and n.sig_journey) or (n.sig_affiliate and n.sig_code)
                     or (n.sig_journey and n.sig_code) or (n.sig_affiliate and n.affiliate_code_lift >= 20)
                     or (n.sig_journey and n.on_silo_list) then 0 else 1 end),
          coalesce(n.affiliate_code_lift, 0) desc, n.orders desc;
$$;

comment on function public.affiliate_payout_block_suggestions(integer, integer) is
  'The channels and referring sites of the caller''s own workspace that look like affiliate code discovery, scored against that brand''s own baseline: affiliate-code lift, journey position (starts a journey against arrives last after others) and discount-code lift, each with a floor of evidence. SILO''s coupon catalogue only raises confidence on a name it recognises. Excludes what an active rule already covers and what a person dismissed. Suggests nothing on its own: Studio writes any rule it leads to with active = false.';

revoke execute on function public.affiliate_payout_block_suggestions(integer, integer) from public, anon;
grant execute on function public.affiliate_payout_block_suggestions(integer, integer) to authenticated, service_role;

select public.attach_stamp_company_entity_id_triggers();
select public.attach_affiliate_same_company_twins();
select public.attach_affiliate_program_scope_triggers();
