-- The live Shopify feed keeps its state in its OWN table.
--
-- Found in review of #1682 (20261214100000), after it merged. Three faults,
-- one cause: everything the live feed knows was being written into
-- shopify_connections.meta.
--
--   1. shopify_live_freshness_v could not be read by a browser at all. It is
--      security_invoker, and its days_pending subquery reads
--      shopify_live_refresh_days, which is revoked from authenticated -- so a
--      `select *` raised "permission denied". The DB test read it as the owner
--      and passed. Nothing read it yet, but the changelog and the README both
--      tell the next person it is "what a page reads".
--   2. The store's whole CATALOGUE (one entry per SKU, hundreds of KB for a
--      real store) was parked in meta as live_sku_meta -- a column that
--      v2/integrations.html selects in full for every connection, and that
--      every read-modify-write of meta now carries.
--   3. shopify_webhook_record rewrote that same jsonb on EVERY delivery to
--      stamp last_webhook_at. Four topics per order means thousands of full
--      jsonb rewrites a day on one row, all serialising, all leaving dead
--      tuples -- beside a catalogue.
--
-- So: one row per connection in its own service-role table, holding what the
-- live feed writes often (the two stamps), what it writes rarely (the webhook
-- registration) and what is big (the catalogue cache). shopify_connections is
-- left to the connection itself, and the freshness view becomes a definer
-- wrapper with its own explicit tenant filter -- the pattern supabase/CLAUDE.md
-- allows for exactly this case.
--
-- 20261214140000.

create table if not exists public.shopify_live_state (
  connection_id uuid primary key references public.shopify_connections(id) on delete cascade,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  last_webhook_at timestamptz,
  last_live_refresh_at timestamptz,
  webhooks_registered_at timestamptz,
  webhooks_address text,
  webhooks_topics text[],
  sku_meta jsonb,
  sku_meta_at timestamptz,
  updated_at timestamptz not null default now()
);

comment on table public.shopify_live_state is
  'Per Shopify connection, what the LIVE feed knows: when a webhook last arrived, when a live day rebuild last finished, when the order webhooks were registered and where, and the cached SKU catalogue a rebuild needs. Service role only; read through shopify_live_freshness_v. Kept out of shopify_connections.meta because the stamps are written on every delivery and the catalogue is large. 20261214140000.';

alter table public.shopify_live_state enable row level security;
revoke all on table public.shopify_live_state from anon, authenticated;

-- What #1682 already wrote into meta, moved, so nothing re-registers and no
-- catalogue is re-read. Then taken OUT of meta, which is what makes this a
-- move rather than a copy.
insert into public.shopify_live_state
  (connection_id, company_entity_id, last_webhook_at, last_live_refresh_at,
   webhooks_registered_at, webhooks_address, webhooks_topics, sku_meta, sku_meta_at)
select c.id,
       c.company_entity_id,
       (c.meta ->> 'last_webhook_at')::timestamptz,
       (c.meta ->> 'last_live_refresh_at')::timestamptz,
       (c.meta -> 'order_webhooks' ->> 'registered_at')::timestamptz,
       c.meta -> 'order_webhooks' ->> 'address',
       case when jsonb_typeof(c.meta -> 'order_webhooks' -> 'topics') = 'array'
            then array(select jsonb_array_elements_text(c.meta -> 'order_webhooks' -> 'topics'))
            else null end,
       c.meta -> 'live_sku_meta' -> 'skus',
       (c.meta -> 'live_sku_meta' ->> 'at')::timestamptz
  from public.shopify_connections c
 where c.meta ?| array['last_webhook_at', 'last_live_refresh_at', 'order_webhooks', 'live_sku_meta']
on conflict (connection_id) do nothing;

update public.shopify_connections
   set meta = meta - 'last_webhook_at' - 'last_live_refresh_at' - 'order_webhooks' - 'live_sku_meta'
 where meta ?| array['last_webhook_at', 'last_live_refresh_at', 'order_webhooks', 'live_sku_meta'];

-- ------------------------------------------------------------- recording
-- Same contract as 20261214100000, with the stamp written to the live-state
-- row instead of rewriting the connection's jsonb on every delivery.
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
    return jsonb_build_object('connections', 0, 'recorded', 0, 'duplicate', 0, 'days_marked', 0, 'kick', false);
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

    insert into public.shopify_live_state (connection_id, company_entity_id, last_webhook_at)
    values (r_conn.id, r_conn.company_entity_id, now())
    on conflict (connection_id) do update
      set last_webhook_at = now(), updated_at = now();
  end loop;

  return jsonb_build_object(
    'connections', v_conns, 'recorded', v_new, 'duplicate', v_dupe,
    'days_marked', v_marked, 'kick', v_new > 0 and not v_busy);
end;
$$;

revoke all on function public.shopify_webhook_record(text, text, text, timestamptz, date[])
  from public, anon, authenticated;

-- --------------------------------------------------------------- settling
-- Unchanged except for where the stamp goes. refreshed_at still takes the
-- stamp the claim was made for, NEVER now(): a webhook that arrived while the
-- day was being rebuilt has already pushed dirty_at past it, and must leave
-- the day dirty.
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
  v_company uuid;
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
     and d.claimed_by = btrim(coalesce(p_owner, ''))
  returning d.company_entity_id into v_company;
  get diagnostics v_rows = row_count;

  -- The lease is the authority on who may settle a day: a run whose lease
  -- expired and was taken by another sweep settles nothing, so it cannot mark
  -- a day clean that the live run is still working on.
  if v_rows = 0 then return false; end if;

  if p_ok then
    insert into public.shopify_live_state (connection_id, company_entity_id, last_live_refresh_at)
    values (p_connection, v_company, now())
    on conflict (connection_id) do update
      set last_live_refresh_at = now(), updated_at = now();
  end if;

  return true;
end;
$$;

revoke all on function public.shopify_finish_live_refresh(uuid, date, text, boolean, text)
  from public, anon, authenticated;

-- -------------------------------------------------------------- freshness
-- A DEFINER wrapper with its own explicit tenant filter, not security_invoker:
-- days_pending has to count rows in shopify_live_refresh_days, which no
-- browser may read, so an invoker view raised "permission denied for table
-- shopify_live_refresh_days" on any select that named the column. The filter
-- below IS the tenant boundary here, which is why it is spelled out, and the
-- view exposes nothing a member of the workspace may not see: three stamps and
-- a count.
drop view if exists public.shopify_live_freshness_v;
create view public.shopify_live_freshness_v
with (security_invoker = false) as
select c.id                                          as connection_id,
       c.company_entity_id,
       c.shop_domain,
       s.last_webhook_at,
       s.last_live_refresh_at,
       (c.meta ->> 'last_sales_sync_at')::timestamptz as last_sales_sync_at,
       s.webhooks_registered_at,
       coalesce((select count(*) from public.shopify_live_refresh_days d
                  where d.connection_id = c.id
                    and (d.refreshed_at is null or d.dirty_at > d.refreshed_at)), 0) as days_pending,
       coalesce(c.sync_enabled, false)                as sync_enabled
  from public.shopify_connections c
  left join public.shopify_live_state s on s.connection_id = c.id
 where c.is_active is true
   and c.company_entity_id = public.active_company_id();

comment on view public.shopify_live_freshness_v is
  'Per Shopify connection of the ACTIVE company: when a webhook last arrived, when a live day rebuild last finished, when the nightly sync last ran, whether the order webhooks are registered, and how many days are waiting. A definer wrapper with an explicit company filter, because days_pending counts a service-role-only table. 20261214140000.';

revoke all on public.shopify_live_freshness_v from anon;
grant select on public.shopify_live_freshness_v to authenticated;

select public.attach_stamp_company_entity_id_triggers();
