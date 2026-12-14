-- Today's sales, live: Shopify tells SILO the moment an order happens.
--
-- Blake 2026-12-14: "Agreed on accuracy and I think speed of sales and syncs
-- too... Like day of type showing".
--
-- WHAT THIS IS. Shopify sends an order webhook (created / updated / cancelled
-- / refunded) to the shopify-order-webhook function. That function verifies
-- the signature, records the delivery once, and marks the SHOP-LOCAL DAY the
-- order belongs to as dirty. shopify-live-refresh then rebuilds exactly those
-- days through the SAME code the nightly sync uses (ordersToSalesRows ->
-- sales_by_day, upsertOrderFacts -> shopify_orders / shopify_order_lines), so
-- a live number and a nightly number can never be produced two different ways.
-- The nightly sync stays, and stays the authority: it rebuilds yesterday and
-- today in full every night and is what fixes anything a webhook missed.
--
-- WHY A DAY AND NOT AN ORDER. sales_by_day holds one row per day + location +
-- SKU, aggregated over every order of that day. It cannot be patched one order
-- at a time -- a refund or an edit changes an existing row rather than adding
-- to it, which is why runIncrementalSales already rebuilds whole days. The
-- queue here is therefore a set of DIRTY DAYS, not a queue of orders, and that
-- is what makes a duplicate delivery, an out-of-order delivery and a delivery
-- that arrives mid-rebuild all harmless: each one only ever says "this day
-- needs rebuilding again".
--
-- THE ONE RACE THAT MATTERS. A webhook that lands WHILE its day is being
-- rebuilt must not be swallowed by that rebuild's own success. So a claim
-- remembers the dirty_at it was claimed for (claim_dirty_at), and finishing
-- well sets refreshed_at to THAT stamp, never to now(): an event that arrived
-- during the run has already pushed dirty_at past it, so the day reads dirty
-- again and is rebuilt once more.
--
-- NOTHING HERE IS A SECOND SOURCE OF TRUTH. No totals, no amounts, no order
-- content: a delivery record (which shop, which topic, which delivery id) and
-- a day marked dirty. Everything a person reads still comes from sales_by_day
-- and the order tables.
--
-- 20261214100000.

-- ------------------------------------------------------------- deliveries
-- One row per delivery per connection. The unique index is the idempotency:
-- Shopify retries a webhook it did not hear 200 from, and at least once is the
-- only guarantee it offers.
--
-- Per CONNECTION and not per shop: two workspaces may both have connected the
-- same store, Shopify keeps ONE subscription per shop + topic + address, and
-- so one delivery is news to every connection behind that address.
create table if not exists public.shopify_webhook_events (
  id bigint generated always as identity primary key,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid not null references public.shopify_connections(id) on delete cascade,
  shop_domain text not null,
  topic text not null,
  webhook_id text not null,
  triggered_at timestamptz,
  received_at timestamptz not null default now(),
  days date[] not null default '{}'::date[],
  constraint shopify_webhook_events_topic_len check (length(btrim(topic)) between 3 and 80),
  constraint shopify_webhook_events_delivery_len check (length(btrim(webhook_id)) between 1 and 200)
);

create unique index if not exists shopify_webhook_events_once
  on public.shopify_webhook_events (connection_id, webhook_id);
create index if not exists shopify_webhook_events_company_at
  on public.shopify_webhook_events (company_entity_id, received_at desc);

comment on table public.shopify_webhook_events is
  'One row per Shopify order webhook delivery per connection: shop, topic, Shopify''s delivery id, and the shop-local days it marked dirty. The unique index on (connection_id, webhook_id) is what makes a retried delivery a no-op. No order content. Kept 3 days. 20261214100000.';

alter table public.shopify_webhook_events enable row level security;
revoke all on table public.shopify_webhook_events from anon, authenticated;

-- ------------------------------------------------------------ dirty days
create table if not exists public.shopify_live_refresh_days (
  connection_id uuid not null references public.shopify_connections(id) on delete cascade,
  day_date date not null,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  dirty_at timestamptz not null default now(),
  refreshed_at timestamptz,
  claimed_by text,
  claim_dirty_at timestamptz,
  claim_expires_at timestamptz,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  primary key (connection_id, day_date)
);

-- The due list: a day whose newest event is newer than its newest rebuild.
create index if not exists shopify_live_refresh_days_due
  on public.shopify_live_refresh_days (dirty_at)
  where refreshed_at is null or dirty_at > refreshed_at;

comment on table public.shopify_live_refresh_days is
  'Shop-local days a Shopify webhook says need rebuilding, one row per connection + day. Due when dirty_at > refreshed_at. Claimed with shopify_claim_live_refresh() and settled with shopify_finish_live_refresh(); the rebuild itself is the nightly sync''s own code. 20261214100000.';

alter table public.shopify_live_refresh_days enable row level security;
revoke all on table public.shopify_live_refresh_days from anon, authenticated;

-- ------------------------------------------------------------- recording
-- Called by shopify-order-webhook, with the service role, AFTER the signature
-- verified. Everything it is told about the delivery is data; which
-- connections it applies to is decided here, from the shop domain.
--
-- A topic that is not an order topic, a shop nobody has connected, or a
-- connection with sync switched off: recorded as nothing, reported as nothing,
-- never an error -- Shopify must still hear 200, or it retries for days.
create or replace function public.shopify_webhook_record(
  p_shop         text,
  p_topic        text,
  p_webhook_id   text,
  p_triggered_at timestamptz,
  p_days         date[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r_conn   record;
  v_days   date[] := coalesce(p_days, '{}'::date[]);
  v_new    integer := 0;
  v_dupe   integer := 0;
  v_conns  integer := 0;
  v_marked integer := 0;
  v_rows   integer := 0;
  v_busy   boolean := false;
  v_ins    bigint;
begin
  if coalesce(btrim(p_shop), '') = '' or coalesce(btrim(p_webhook_id), '') = '' then
    return jsonb_build_object('connections', 0, 'recorded', 0, 'duplicate', 0, 'days_marked', 0);
  end if;

  for r_conn in
    select c.id, c.company_entity_id
      from public.shopify_connections c
     where lower(c.shop_domain) = lower(btrim(p_shop))
       and c.is_active is true
       and coalesce(c.sync_enabled, false) is true
  loop
    v_conns := v_conns + 1;

    insert into public.shopify_webhook_events
      (company_entity_id, connection_id, shop_domain, topic, webhook_id, triggered_at, days)
    values (r_conn.company_entity_id, r_conn.id, lower(btrim(p_shop)), btrim(p_topic),
            btrim(p_webhook_id), p_triggered_at, v_days)
    on conflict (connection_id, webhook_id) do nothing
    returning id into v_ins;

    if v_ins is null then
      -- Shopify is retrying a delivery SILO already took. The day it marked is
      -- either rebuilt or still queued; marking it again would be honest but
      -- pointless, and would let an endless retry keep a day permanently dirty.
      v_dupe := v_dupe + 1;
      continue;
    end if;
    v_new := v_new + 1;
    v_ins := null;

    insert into public.shopify_live_refresh_days
      (connection_id, day_date, company_entity_id, dirty_at)
    select r_conn.id, d, r_conn.company_entity_id, now()
      from unnest(v_days) as d
    on conflict (connection_id, day_date) do update
      set dirty_at = greatest(public.shopify_live_refresh_days.dirty_at, excluded.dirty_at),
          -- A day that has failed its way to the attempt cap is given another
          -- chance by a NEW event: the cap exists to stop a hopeless retry
          -- loop, not to retire a day for the rest of the store's life.
          attempts = case when public.shopify_live_refresh_days.attempts >= 8 then 0
                          else public.shopify_live_refresh_days.attempts end;
    get diagnostics v_rows = row_count;
    v_marked := v_marked + v_rows;

    -- Is one of those days being rebuilt RIGHT NOW? During a drop, hundreds of
    -- deliveries arrive while one rebuild holds the lease, and each one would
    -- otherwise ask the refresh function to run again -- hundreds of calls that
    -- can only claim nothing. The day is already dirty and the rebuild that
    -- settles will leave it dirty, so the next delivery after that, or the
    -- minute job, picks it up. Nothing waits on this answer being perfect.
    if exists (select 1 from public.shopify_live_refresh_days d
                where d.connection_id = r_conn.id
                  and d.day_date = any (v_days)
                  and d.claim_expires_at > now())
    then
      v_busy := true;
    end if;

    update public.shopify_connections
       set meta = coalesce(meta, '{}'::jsonb)
                  || jsonb_build_object('last_webhook_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
     where id = r_conn.id;
  end loop;

  return jsonb_build_object(
    'connections', v_conns, 'recorded', v_new, 'duplicate', v_dupe,
    'days_marked', v_marked, 'kick', v_new > 0 and not v_busy);
end;
$$;

revoke all on function public.shopify_webhook_record(text, text, text, timestamptz, date[])
  from public, anon, authenticated;

comment on function public.shopify_webhook_record(text, text, text, timestamptz, date[]) is
  'Records one verified Shopify order webhook against every live connection to that shop and marks the days it touched dirty. Service role only; the caller has already verified the HMAC. 20261214100000.';

-- --------------------------------------------------------------- claiming
-- One statement, FOR UPDATE SKIP LOCKED: two sweeps running at once take
-- different days rather than the same day twice.
create or replace function public.shopify_claim_live_refresh(
  p_owner         text,
  p_lease_seconds integer default 120,
  p_limit         integer default 3
)
returns table (connection_id uuid, day_date date, company_entity_id uuid, attempts integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(btrim(p_owner), '') = '' then
    raise exception 'shopify_claim_live_refresh needs an owner';
  end if;

  return query
  with due as (
    select d.connection_id, d.day_date
      from public.shopify_live_refresh_days d
      join public.shopify_connections c on c.id = d.connection_id
     where (d.refreshed_at is null or d.dirty_at > d.refreshed_at)
       and (d.claim_expires_at is null or d.claim_expires_at < now())
       and d.attempts < 8
       and c.is_active is true
       and coalesce(c.sync_enabled, false) is true
     order by d.dirty_at
     limit greatest(coalesce(p_limit, 3), 1)
     for update of d skip locked
  )
  update public.shopify_live_refresh_days t
     set claimed_by       = btrim(p_owner),
         claim_dirty_at   = t.dirty_at,
         claim_expires_at = now() + make_interval(secs => greatest(coalesce(p_lease_seconds, 120), 10)),
         attempts         = t.attempts + 1
    from due
   where t.connection_id = due.connection_id
     and t.day_date = due.day_date
  returning t.connection_id, t.day_date, t.company_entity_id, t.attempts;
end;
$$;

revoke all on function public.shopify_claim_live_refresh(text, integer, integer)
  from public, anon, authenticated;

comment on function public.shopify_claim_live_refresh(text, integer, integer) is
  'Claims up to p_limit due (connection, day) pairs for a live rebuild and leases them to p_owner. Service role only. 20261214100000.';

-- --------------------------------------------------------------- settling
-- refreshed_at takes the stamp the claim was made for, NEVER now(): a webhook
-- that arrived while the day was being rebuilt has already pushed dirty_at
-- past it, and must leave the day dirty.
create or replace function public.shopify_finish_live_refresh(
  p_connection uuid,
  p_day        date,
  p_owner      text,
  p_ok         boolean,
  p_error      text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer;
begin
  update public.shopify_live_refresh_days d
     set refreshed_at     = case when p_ok then coalesce(d.claim_dirty_at, d.dirty_at) else d.refreshed_at end,
         attempts         = case when p_ok then 0 else d.attempts end,
         last_error       = case when p_ok then null else left(coalesce(p_error, 'failed'), 500) end,
         claimed_by       = null,
         claim_dirty_at   = null,
         claim_expires_at = null
   where d.connection_id = p_connection
     and d.day_date = p_day
     and d.claimed_by = btrim(coalesce(p_owner, ''));
  get diagnostics v_rows = row_count;

  -- The lease is the authority on who may settle a day: a run whose lease
  -- expired and was taken by another sweep settles nothing, so it cannot mark
  -- a day clean that the live run is still working on.
  if v_rows = 0 then return false; end if;

  if p_ok then
    update public.shopify_connections
       set meta = coalesce(meta, '{}'::jsonb)
                  || jsonb_build_object('last_live_refresh_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
     where id = p_connection;
  end if;

  return true;
end;
$$;

revoke all on function public.shopify_finish_live_refresh(uuid, date, text, boolean, text)
  from public, anon, authenticated;

comment on function public.shopify_finish_live_refresh(uuid, date, text, boolean, text) is
  'Settles one claimed live rebuild. On success refreshed_at takes the claim''s own dirty stamp, so an event that arrived mid-rebuild leaves the day dirty. Service role only. 20261214100000.';

-- ---------------------------------------------------------------- pruning
create or replace function public.shopify_webhook_prune(p_days integer default 3)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_rows integer;
begin
  delete from public.shopify_webhook_events
   where received_at < now() - make_interval(days => greatest(coalesce(p_days, 3), 1));
  get diagnostics v_rows = row_count;

  -- A day that is clean and old is finished with. One that is still dirty is
  -- kept however old it is: it is work that has not happened.
  delete from public.shopify_live_refresh_days
   where refreshed_at is not null
     and dirty_at <= refreshed_at
     and refreshed_at < now() - interval '7 days';

  return v_rows;
end;
$$;

revoke all on function public.shopify_webhook_prune(integer) from public, anon, authenticated;

-- -------------------------------------------------------------- freshness
-- What a page shows as "as of N min ago". One row per Shopify connection the
-- reader's workspace can see; security_invoker, so RLS on shopify_connections
-- is the tenant boundary here exactly as it is everywhere else.
create or replace view public.shopify_live_freshness_v
with (security_invoker = true) as
select c.id                                            as connection_id,
       c.company_entity_id,
       c.shop_domain,
       (c.meta ->> 'last_webhook_at')::timestamptz      as last_webhook_at,
       (c.meta ->> 'last_live_refresh_at')::timestamptz as last_live_refresh_at,
       (c.meta ->> 'last_sales_sync_at')::timestamptz   as last_sales_sync_at,
       (c.meta -> 'order_webhooks' ->> 'registered_at')::timestamptz as webhooks_registered_at,
       coalesce((select count(*) from public.shopify_live_refresh_days d
                  where d.connection_id = c.id
                    and (d.refreshed_at is null or d.dirty_at > d.refreshed_at)), 0) as days_pending,
       coalesce(c.sync_enabled, false)                  as sync_enabled
  from public.shopify_connections c
 where c.is_active is true;

comment on view public.shopify_live_freshness_v is
  'Per Shopify connection: when a webhook last arrived, when a live day rebuild last finished, when the nightly sync last ran, and how many days are waiting. What a page reads to say "as of N min ago". security_invoker. 20261214100000.';

grant select on public.shopify_live_freshness_v to authenticated;
revoke all on public.shopify_live_freshness_v from anon;

-- ------------------------------------------------------------- the sweep
-- The guarantee. A webhook also kicks the refresh at once, off its own
-- response path, so the usual case is seconds -- but a kick is best effort and
-- a burst is deliberately debounced, so something has to come back for a day
-- left dirty. Every minute, the database asks the function to drain the queue.
select public.silo_cron_define(
  'shopify_live_refresh',
  'Rebuilds the Shopify days that order webhooks marked dirty, so today''s sales are current within a minute',
  '* * * * *',
  $cmd$select public.silo_cron_call_once('shopify_live_refresh', 'shopify-live-refresh', '{"source":"cron"}'::jsonb);$cmd$,
  15
);

select public.attach_stamp_company_entity_id_triggers();
