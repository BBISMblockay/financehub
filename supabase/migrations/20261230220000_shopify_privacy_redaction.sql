-- Shopify's privacy webhooks erase EVERY copy of a customer, not three
-- columns on two tables (2026-12-30).
--
-- customers/redact and shop/redact blanked customer_name, customer_email and
-- customer_id on shopify_orders and shopify_draft_orders. The same person is
-- also held in shopify_customers (email, phone, name, city, consent) and in
-- three tables built from those two: company_customer_profiles,
-- affiliate_customer_social and the affiliate_prospects added from them. None
-- of those was touched. An email-only request, which Shopify documents as
-- possible, matched nothing at all.
--
-- What these functions do:
--   shopify_redact_customer   one customers/redact, one transaction
--   shopify_redact_shop_step  one bounded batch of a shop/redact; call until
--                             it answers done. Each batch commits whole, and
--                             picks only rows that still hold a person, so a
--                             run that dies resumes by being called again.
--                             Given a company, it touches that company alone
--   shopify_redaction_guard   (trigger) a sync that fetched the person before
--                             the erasure cannot write them back after it
--   shopify_settle_redacted_customers   (internal) the derived copies
--
-- Scope rules:
--   * The rows Shopify named are found by SHOP, in every company holding that
--     shop: one store can be connected to more than one workspace.
--   * The derived tables are per COMPANY. A person another store of the same
--     company still holds keeps their record, rebuilt from what is left; a
--     person nobody holds any more is deleted.
--   * shop/redact skips a company that still has its OWN live connection to
--     the shop. Another company's connection does not keep this one's data.
--
-- A shop/redact can arrive for an install that is no longer the current one.
-- It is sent 48 hours after an uninstall, carries only the shop's id and
-- domain, and Shopify does not document that a reinstall cancels it. The old
-- handler closed the reinstalled connection and erased its customers. So a
-- connection now says when it was last AUTHORIZED, and
-- shopify_close_uninstalled closes only what the uninstall can have meant.
--
-- Returns imported from Redo hold the person's name, address and comments, and
-- name the Shopify order but not the store. The whole return goes (Blake,
-- 2026-12-31: delete what a person asks to have deleted).
--
-- Kept on purpose: order, line, payout and sales figures (a retention
-- decision, not made here), an affiliate's own signed-up record, and the
-- do-not-contact list.
--
-- One lock for all of it. Two stores of one company erased at the same moment
-- would each see the other's rows as still there and both keep the person.
-- These are rare, so taking turns costs nothing.

-- Finds a store's rows by customer without reading the whole store: Shopify
-- waits five seconds, and the largest store took nine. Its predicate is also
-- what lets a batch skip the rows already blanked.
create index if not exists shopify_orders_shop_customer_idx
  on public.shopify_orders (shop_domain, customer_id)
  where customer_id is not null or customer_email is not null or customer_name is not null;

-- When this connection last received a grant from the store: its first connect,
-- a reopen, or a new token stored together with its scopes, which every connect
-- path does in one update (20261230090000 relies on the same pair). A token
-- renewal or a Re-test moves one of the two and is not a new grant.
-- reopened_at does not cover it: a reinstall whose uninstall SILO never heard
-- about leaves the row active throughout.
alter table public.shopify_connections add column if not exists authorized_at timestamptz;
-- Members read this table column by column; a new column starts ungranted.
grant select (authorized_at) on public.shopify_connections to authenticated;
-- No backfill: reopened_at and created_at stand in for the rows before this
-- one, and touching every row would wipe updated_by (its trigger stamps it).

-- The latest moment the uninstall behind a shop/redact can have happened, from
-- the time Shopify raised it. A delayed delivery is logged days later, and the
-- 30 days a store's data may be kept run from the uninstall.
alter table public.shopify_compliance_requests add column if not exists uninstalled_by timestamptz;

create or replace function public.shopify_stamp_authorized()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.authorized_at := now();
  elsif (old.is_active is not true and new.is_active is true)
     or (old.access_token is distinct from new.access_token and old.scopes_checked_at is distinct from new.scopes_checked_at) then
    new.authorized_at := now();
  end if;
  return new;
end $$;
drop trigger if exists shopify_connections_authorized on public.shopify_connections;
create trigger shopify_connections_authorized before insert or update on public.shopify_connections
  for each row execute function public.shopify_stamp_authorized();

-- Close the connections one of SILO's apps issued to a store that removed it.
-- p_uninstalled_by is the latest moment the uninstall can have happened (48
-- hours before Shopify raised the event). A connection granted after that is
-- a later install and is left alone. So is one whose hourly token was minted
-- after that: Shopify revokes an uninstalled app's tokens and will not renew
-- them, so the renewal proves the app was back. An inactive one is closed
-- whatever its dates: nothing is installed behind it.
-- One statement, so a reconnect committing at the same moment is seen: the
-- row is re-checked after its lock is granted.
create or replace function public.shopify_close_uninstalled(p_shop text, p_app text, p_uninstalled_by timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_closed uuid[]; v_reinstalled integer;
begin
  if nullif(btrim(p_shop), '') is null or p_app not in ('public', 'legacy') or p_uninstalled_by is null then
    raise exception 'shopify_close_uninstalled: shop, app and time are required';
  end if;
  with shut as (
    update shopify_connections c
       set access_token = null, token_expires_at = null, refresh_token = null, refresh_token_expires_at = null,
           is_active = false, sync_enabled = false
     where c.shop_domain = p_shop and coalesce(c.auth_method, 'oauth') = 'oauth' and coalesce(c.oauth_app, 'legacy') = p_app
       and (c.is_active is not true
            or greatest(c.authorized_at, c.reopened_at, c.created_at, c.token_expires_at - interval '1 hour') <= p_uninstalled_by)
    returning c.id)
  select coalesce(array_agg(id), '{}') into v_closed from shut;
  delete from shopify_client_credentials where connection_id = any (v_closed);
  select count(*)::int into v_reinstalled from shopify_connections c
   where c.shop_domain = p_shop and c.is_active is true
     and coalesce(c.auth_method, 'oauth') = 'oauth' and coalesce(c.oauth_app, 'legacy') = p_app;
  return jsonb_build_object('closed', cardinality(v_closed), 'reinstalled', v_reinstalled);
end $$;

-- app/uninstalled for SILO's App Store app. It can arrive late, or be retried,
-- after the store reinstalled, and names no installation either. The
-- subscription is cancelled only when no later install is connected: the
-- mirror is one row per workspace, so a stale notice would lock a store that
-- is paying again. Cancel first: the upsert finds the workspace through the
-- connection that is about to close. One transaction, connections locked, so a
-- reconnect committing at the same moment waits.
create or replace function public.shopify_app_uninstalled(p_shop text, p_uninstalled_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_mirror jsonb; v_shut jsonb; v_later boolean;
begin
  if nullif(btrim(p_shop), '') is null or p_uninstalled_at is null then
    raise exception 'shopify_app_uninstalled: shop and time are required';
  end if;
  perform 1 from shopify_connections where shop_domain = p_shop order by id for update;
  select exists (select 1 from shopify_connections c
    where c.shop_domain = p_shop and c.is_active is true
      and coalesce(c.auth_method, 'oauth') = 'oauth' and c.oauth_app = 'public'
      and greatest(c.authorized_at, c.reopened_at, c.created_at, c.token_expires_at - interval '1 hour') > p_uninstalled_at)
    into v_later;
  if not v_later then
    v_mirror := shopify_app_subscription_upsert(p_shop_domain => p_shop, p_status => 'CANCELLED',
                                                p_raw => jsonb_build_object('webhook', 'app/uninstalled'));
  end if;
  v_shut := shopify_close_uninstalled(p_shop, 'public', p_uninstalled_at);
  return v_shut || jsonb_build_object('applied', coalesce((v_mirror ->> 'applied')::boolean, false),
    'reason', case when v_later then 'reinstalled_since' else v_mirror ->> 'reason' end);
end $$;

-- What has been erased, so a sync that fetched it earlier cannot write it back.
-- Holds no name or address: a customer or order id, or a hash of the address.
--   customer  that Shopify customer, for good (Shopify gives a returning
--             person a new id)
--   order     that order, for good
--   email     records made before the erasure; a later purchase is new.
--             guest_only: the request named an id, so a record belonging to
--             another customer with the same address is not this person's
--   return    returns of that order, for good: the order was erased
--   shop      everything from the store, for one company, while that company
--             has no live connection to it. A reinstall lifts it
create table if not exists public.shopify_redaction_fences (
  id bigint generated always as identity primary key,
  shop_domain text not null,
  erased_company_id uuid references public.entities(id) on delete cascade,
  kind text not null check (kind in ('customer', 'order', 'return', 'email', 'shop')),
  value text not null,
  guest_only boolean not null default false,
  fenced_at timestamptz not null default clock_timestamp(),
  check ((kind = 'shop') = (erased_company_id is not null))
);
create unique index if not exists shopify_redaction_fences_key on public.shopify_redaction_fences (shop_domain, kind, value);
create index if not exists shopify_redaction_fences_recent on public.shopify_redaction_fences (fenced_at);
-- A return names its order and its company, not its store.
create index if not exists shopify_redaction_fences_order on public.shopify_redaction_fences (value) where kind in ('order', 'return');
create index if not exists shopify_redaction_fences_company on public.shopify_redaction_fences (erased_company_id) where kind = 'shop';
alter table public.shopify_redaction_fences enable row level security;
revoke all on public.shopify_redaction_fences from public, anon, authenticated;

create or replace function public.shopify_redaction_email_key(p_shop text, p_email text)
returns text language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(p_shop || ':' || lower(btrim(p_email)), 'UTF8')), 'hex')
$$;

create or replace function public.shopify_redaction_fence(p_shop text, p_kind text, p_values text[], p_guest_only boolean default false, p_at timestamptz default null)
returns void language sql security definer set search_path = public as $$
  insert into shopify_redaction_fences (shop_domain, kind, value, guest_only, fenced_at)
  select p_shop, p_kind, v, p_guest_only, coalesce(p_at, clock_timestamp())
    -- One row per value first: the clock moves between two copies of one.
    from (select distinct u v from unnest(p_values) u where nullif(btrim(u), '') is not null) x
  on conflict (shop_domain, kind, value) do update
    set fenced_at = greatest(shopify_redaction_fences.fenced_at, excluded.fenced_at), guest_only = shopify_redaction_fences.guest_only and excluded.guest_only
$$;

-- The write boundary. A writer holds this lock shared until it commits and an
-- erasure takes it alone, so either the erasure sees the written row or the
-- writer sees the fence. Never the gap between. A writer takes it once per
-- statement, BEFORE any row: one taken row by row would deadlock against an
-- erasure that already wants those rows.
create or replace function public.shopify_redaction_writer()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock_shared(hashtext('shopify_privacy_redaction'));
  return null;
end $$;

-- An erasure waits two seconds and gives up: while it waits, every writer
-- queues behind it. The webhook then fails and Shopify sends it again.
create or replace function public.shopify_redaction_lock()
returns void language plpgsql set search_path = public as $$
begin
  perform set_config('lock_timeout', '2s', true);
  perform pg_advisory_xact_lock(hashtext('shopify_privacy_redaction'));
end $$;

create or replace function public.shopify_redaction_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_order text; v_erased boolean;
begin
  -- An update that brings no details refills nothing. Removing a store
  -- unlinks its orders this way, and their history is kept.
  -- (The last three are generated, and not worked out yet in here.)
  if tg_op = 'UPDATE' and to_jsonb(new) - '{connection_id,email_lc,email_subscribed,sms_subscribed}'::text[] = to_jsonb(old) - '{connection_id,email_lc,email_subscribed,sms_subscribed}'::text[] then return new; end if;
  if not exists (select 1 from shopify_redaction_fences where shop_domain = new.shop_domain) then return new; end if;
  if tg_table_name <> 'shopify_customers' then v_order := to_jsonb(new) ->> 'order_id'; end if;
  -- One key at a time, so a store with many past erasures costs no more.
  v_erased := exists (select 1 from shopify_redaction_fences f where f.shop_domain = new.shop_domain and f.kind = 'customer' and f.value = new.customer_id)
    or exists (select 1 from shopify_redaction_fences f where f.shop_domain = new.shop_domain and f.kind = 'order' and f.value = v_order)
    or exists (select 1 from shopify_redaction_fences f where f.shop_domain = new.shop_domain and f.kind = 'email'
                and f.value = shopify_redaction_email_key(new.shop_domain, to_jsonb(new) ->> tg_argv[0])
                and (not f.guest_only or new.customer_id is null)
                and coalesce(new.shopify_created_at, '-infinity') <= f.fenced_at)
    or exists (select 1 from shopify_redaction_fences f where f.shop_domain = new.shop_domain and f.kind = 'shop' and f.value = new.company_entity_id::text
                and not exists (select 1 from shopify_connections c where c.company_entity_id = new.company_entity_id
                                  and c.shop_domain = new.shop_domain and c.is_active is not false
                                  and (c.access_token is not null or c.auth_method = 'client_credentials')));
  if not v_erased then return new; end if;
  if tg_table_name = 'shopify_customers' then return null; end if;
  -- The sale stays; who it was does not.
  new.customer_id := null; new.customer_email := null; new.customer_name := null;
  if tg_table_name = 'shopify_draft_orders' then new.note := null; end if;
  return new;
end $$;
drop trigger if exists shopify_redaction_guard on public.shopify_orders;
create trigger shopify_redaction_guard before insert or update on public.shopify_orders for each row
  when (new.customer_id is not null or new.customer_email is not null or new.customer_name is not null)
  execute function public.shopify_redaction_guard('customer_email');
drop trigger if exists shopify_redaction_guard on public.shopify_draft_orders;
create trigger shopify_redaction_guard before insert or update on public.shopify_draft_orders for each row
  when (new.customer_id is not null or new.customer_email is not null or new.customer_name is not null or new.note is not null)
  execute function public.shopify_redaction_guard('customer_email');
drop trigger if exists shopify_redaction_guard on public.shopify_customers;
create trigger shopify_redaction_guard before insert or update on public.shopify_customers for each row
  execute function public.shopify_redaction_guard('email');

drop trigger if exists shopify_redaction_writer on public.shopify_orders;
create trigger shopify_redaction_writer before insert or update on public.shopify_orders for each statement execute function public.shopify_redaction_writer();
drop trigger if exists shopify_redaction_writer on public.shopify_draft_orders;
create trigger shopify_redaction_writer before insert or update on public.shopify_draft_orders for each statement execute function public.shopify_redaction_writer();
drop trigger if exists shopify_redaction_writer on public.shopify_customers;
create trigger shopify_redaction_writer before insert or update on public.shopify_customers for each statement execute function public.shopify_redaction_writer();
-- Removing a connection goes on to write its orders.
drop trigger if exists shopify_redaction_writer on public.shopify_connections;
create trigger shopify_redaction_writer before delete on public.shopify_connections for each statement execute function public.shopify_redaction_writer();

-- A customer scan, or somebody pressing Add to outreach, that read the person
-- before the erasure. For two days after any erasure a new copy must still
-- have a customer behind it.
create or replace function public.shopify_redaction_copy_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_keys text[];
begin
  perform pg_advisory_xact_lock_shared(hashtext('shopify_privacy_redaction'));
  if not exists (select 1 from shopify_redaction_fences where fenced_at > now() - interval '2 days') then return new; end if;
  v_keys := array_remove(array[to_jsonb(new) ->> 'customer_key', to_jsonb(new) ->> 'customer_match_key',
                               lower(btrim(to_jsonb(new) ->> 'contact_email'))], null);
  if cardinality(v_keys) = 0
     or exists (select 1 from company_customer_profiles p where p.company_entity_id = new.company_entity_id and p.customer_key = any (v_keys))
     or exists (select 1 from shopify_customers c where c.company_entity_id = new.company_entity_id and c.email_lc = any (v_keys)) then
    return new;
  end if;
  return null;
end $$;
drop trigger if exists shopify_redaction_copy_guard on public.affiliate_customer_social;
create trigger shopify_redaction_copy_guard before insert on public.affiliate_customer_social for each row
  execute function public.shopify_redaction_copy_guard();
drop trigger if exists shopify_redaction_copy_guard on public.affiliate_prospects;
create trigger shopify_redaction_copy_guard before insert on public.affiliate_prospects for each row
  when (new.source = 'customer') execute function public.shopify_redaction_copy_guard();

-- Redo sends a return again whenever it changes, and its import reads back
-- weeks. An erased order's return is refused. So is one a company cannot tie
-- to a store it still has, once a store of that company was erased.
create or replace function public.shopify_redaction_return_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from shopify_redaction_fences f where f.kind in ('order', 'return') and f.value = new.shopify_order_id) then return null; end if;
  -- An erased address, on an order SILO had not seen. Same limits as the
  -- erasure: not another store's order, nor one that names another customer.
  if exists (select 1 from shopify_connections c
               join shopify_redaction_fences f on f.shop_domain = c.shop_domain and f.kind = 'email' and f.value = shopify_redaction_email_key(c.shop_domain, new.customer_email)
              where c.company_entity_id = new.company_entity_id and coalesce(new.redo_created_at, '-infinity') <= f.fenced_at
                and not exists (select 1 from shopify_connections k join shopify_orders o on o.shop_domain = k.shop_domain
                                  and o.order_id = new.shopify_order_id and o.company_entity_id = k.company_entity_id
                                 where k.company_entity_id = new.company_entity_id and (k.shop_domain <> c.shop_domain or o.customer_id is not null))) then
    return null;
  end if;
  if exists (select 1 from shopify_redaction_fences f where f.kind = 'shop' and f.erased_company_id = new.company_entity_id
               and not exists (select 1 from shopify_connections c where c.company_entity_id = new.company_entity_id and c.shop_domain = f.shop_domain
                                 and c.is_active is not false and (c.access_token is not null or c.auth_method = 'client_credentials')))
     and not exists (select 1 from shopify_connections c join shopify_orders o on o.shop_domain = c.shop_domain
                       and o.order_id = new.shopify_order_id and o.company_entity_id = c.company_entity_id
                      where c.company_entity_id = new.company_entity_id and c.is_active is not false
                        and (c.access_token is not null or c.auth_method = 'client_credentials')) then
    return null;
  end if;
  return new;
end $$;
drop trigger if exists shopify_redaction_guard on public.redo_returns;
create trigger shopify_redaction_guard before insert or update on public.redo_returns for each row
  execute function public.shopify_redaction_return_guard();
drop trigger if exists shopify_redaction_writer on public.redo_returns;
create trigger shopify_redaction_writer before insert or update on public.redo_returns for each statement execute function public.shopify_redaction_writer();
create index if not exists redo_returns_company_email_lc_idx on public.redo_returns (company_entity_id, lower(btrim(customer_email)));

-- One company's returns of the erased orders, and those carrying an erased
-- address. An address does not reach a return of another store's order, or of
-- an order that names another customer. Items go with their return.
create or replace function public.shopify_redact_returns(p_company uuid, p_shop text, p_orders text[], p_emails text[], p_id text, p_at timestamptz)
returns integer language plpgsql security definer set search_path = public as $$
declare v_gone text[]; n integer;
begin
  with gone as (
    delete from redo_returns r
     where r.company_entity_id = p_company
       and (r.shopify_order_id = any (p_orders)
            or (lower(btrim(r.customer_email)) = any (p_emails) and coalesce(r.redo_created_at, '-infinity') <= p_at
                and not exists (select 1 from shopify_connections c join shopify_orders o on o.shop_domain = c.shop_domain
                                  and o.order_id = r.shopify_order_id and o.company_entity_id = c.company_entity_id
                                 where c.company_entity_id = p_company and (c.shop_domain <> p_shop or (p_id is not null and o.customer_id <> p_id)))))
    returning r.shopify_order_id)
  select count(*)::int, array_agg(shopify_order_id) into n, v_gone from gone;
  perform shopify_redaction_fence(p_shop, 'return', p_orders || v_gone);
  return n;
end $$;

-- 20261124001000 with one line added, the lock. Taken before the orders are
-- read: a refresh that read them first would write the person back afterwards.
create or replace function public.refresh_company_customer_profiles(
  p_company uuid,
  p_since   timestamptz,
  p_until   timestamptz default null,
  p_recent_months integer default 24
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_until  timestamptz := coalesce(p_until, now() + interval '1 day');
  v_recent timestamptz := now() - make_interval(months => greatest(coalesce(p_recent_months, 24), 1));
  v_rows   integer := 0;
  v_total  integer := 0;
begin
  if p_company is null or p_since is null then
    raise exception 'refresh_company_customer_profiles: company and since are required';
  end if;

  perform pg_advisory_xact_lock_shared(hashtext('shopify_privacy_redaction'));
  with touched as (
    select distinct coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) as customer_key
      from public.shopify_orders o
     where o.company_entity_id = p_company
       and o.shopify_created_at >= p_since
       and o.shopify_created_at <  v_until
       and o.cancelled_at is null
       and (o.customer_email is not null or o.customer_id is not null)
  ),
  -- One index-driven pass per customer the window touched, NOT one aggregate
  -- over the company's whole order history: see the measurement in the header.
  -- The key expression here is the one shopify_orders_co_customer_key_idx
  -- carries; they must stay identical, AND so must the index's PREDICATE --
  -- without it in the query the planner cannot prove the partial index covers
  -- these rows and falls back to scanning the company's orders, once per
  -- customer (20261124000000). It excludes no row that `touched` can produce:
  -- the key it matches is built from the same two columns.
  agg as (
    select t.customer_key, a.customer_id, a.email_lc, a.customer_name,
           a.order_count, a.orders_recent, a.first_order_at, a.last_order_at, a.lifetime_spend
      from touched t
      cross join lateral (
        select (array_agg(nullif(btrim(o.customer_id), '') order by o.shopify_created_at desc nulls last))[1] as customer_id,
               (array_agg(nullif(lower(btrim(o.customer_email)), '') order by o.shopify_created_at desc nulls last))[1] as email_lc,
               (array_agg(nullif(btrim(o.customer_name), '') order by o.shopify_created_at desc nulls last))[1] as customer_name,
               count(*)::int as order_count,
               count(*) filter (where o.shopify_created_at >= v_recent)::int as orders_recent,
               min(o.shopify_created_at) as first_order_at,
               max(o.shopify_created_at) as last_order_at,
               coalesce(sum(o.total_price), 0) as lifetime_spend
          from public.shopify_orders o
         where o.company_entity_id = p_company
           and (o.customer_email is not null or o.customer_id is not null)
           and o.cancelled_at is null
           and coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) = t.customer_key
      ) a
     where a.order_count > 0
  )
  insert into public.company_customer_profiles as t (
    company_entity_id, customer_key, customer_id, email_lc,
    name_lc, first_name_lc, last_name_lc,
    order_count, orders_recent, first_order_at, last_order_at, lifetime_spend, source, updated_at
  )
  select p_company, a.customer_key, a.customer_id, a.email_lc,
         public.silo_name_key(a.customer_name),
         nullif(split_part(public.silo_name_key(a.customer_name), ' ', 1), ''),
         nullif(regexp_replace(coalesce(public.silo_name_key(a.customer_name), ''), '^.* ', ''), ''),
         a.order_count, a.orders_recent, a.first_order_at, a.last_order_at, a.lifetime_spend,
         'shopify', now()
    from agg a
  on conflict (company_entity_id, customer_key) do update
    set customer_id    = coalesce(excluded.customer_id, t.customer_id),
        email_lc       = coalesce(excluded.email_lc, t.email_lc),
        name_lc        = coalesce(excluded.name_lc, t.name_lc),
        first_name_lc  = coalesce(excluded.first_name_lc, t.first_name_lc),
        last_name_lc   = coalesce(excluded.last_name_lc, t.last_name_lc),
        order_count    = excluded.order_count,
        orders_recent  = excluded.orders_recent,
        first_order_at = excluded.first_order_at,
        last_order_at  = excluded.last_order_at,
        lifetime_spend = excluded.lifetime_spend,
        updated_at     = now();
  get diagnostics v_rows = row_count;

  select count(*)::int into v_total
    from public.company_customer_profiles where company_entity_id = p_company;

  -- covered_from only ever moves BACKWARD (least), and the caller only ever
  -- asks for a window that abuts what is already covered -- newest half
  -- first when a window is split, so a half that fails leaves the frontier at
  -- the edge of what really landed (scripts/lib/affiliate-commissions-core.mjs,
  -- 20261124000000).
  insert into public.company_customer_profile_state (company_entity_id, covered_from, last_refreshed_at, customers)
  values (p_company, p_since, now(), v_total)
  on conflict (company_entity_id) do update
    set covered_from      = least(coalesce(company_customer_profile_state.covered_from, excluded.covered_from), excluded.covered_from),
        last_refreshed_at = now(),
        customers         = excluded.customers;

  return jsonb_build_object(
    'company_entity_id', p_company,
    'since', p_since, 'until', v_until,
    'customers_written', v_rows,
    'customers_total', v_total
  );
end $$;

create or replace function public.shopify_drop_customer_prospects(p_ids uuid[])
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  -- A link that also belongs to a signed-up affiliate is theirs: it lets go
  -- of the prospect instead of being deleted with it.
  update affiliate_access_tokens set prospect_id = null
   where prospect_id = any (p_ids) and affiliate_id is not null;
  -- Drafts, observations and unused invite links cascade.
  delete from affiliate_prospects where id = any (p_ids) and source = 'customer';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.shopify_settle_redacted_customers(p_company uuid, p_keys text[])
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_keys text[];
  v_held text[];
  v_n integer := 0;
  v_rows integer;
begin
  select array_agg(distinct k) into v_keys from unnest(p_keys) k where nullif(btrim(k), '') is not null;
  if p_company is null or v_keys is null then return 0; end if;

  -- Still a customer through another store: rebuilt from the orders that are
  -- left, in place. Nothing falls back to the old value, which may have come
  -- from the store being erased. Consent is left alone (the consent step
  -- rebuilds it): dropping an unsubscribe would make the person emailable.
  update company_customer_profiles p
     set customer_id = a.customer_id, email_lc = a.email_lc, name_lc = silo_name_key(a.customer_name),
         first_name_lc = nullif(split_part(silo_name_key(a.customer_name), ' ', 1), ''),
         last_name_lc = nullif(regexp_replace(coalesce(silo_name_key(a.customer_name), ''), '^.* ', ''), ''),
         order_count = a.order_count, orders_recent = a.orders_recent, first_order_at = a.first_order_at,
         last_order_at = a.last_order_at, lifetime_spend = a.lifetime_spend, updated_at = now()
    from unnest(v_keys) k
   cross join lateral (
      select (array_agg(nullif(btrim(o.customer_id), '') order by o.shopify_created_at desc nulls last))[1] customer_id,
             (array_agg(nullif(lower(btrim(o.customer_email)), '') order by o.shopify_created_at desc nulls last))[1] email_lc,
             (array_agg(nullif(btrim(o.customer_name), '') order by o.shopify_created_at desc nulls last))[1] customer_name,
             count(*)::int order_count,
             (count(*) filter (where o.shopify_created_at >= now() - interval '24 months'))::int orders_recent,
             min(o.shopify_created_at) first_order_at, max(o.shopify_created_at) last_order_at,
             coalesce(sum(o.total_price), 0) lifetime_spend
        from shopify_orders o
       where o.company_entity_id = p_company
         and (o.customer_email is not null or o.customer_id is not null)
         and coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) = k
         and o.cancelled_at is null) a
   where p.company_entity_id = p_company and p.customer_key = k and a.order_count > 0;

  delete from company_customer_profiles p
   where p.company_entity_id = p_company and p.customer_key = any (v_keys)
     and not exists (
       select 1 from shopify_orders o
        where o.company_entity_id = p_company
          and (o.customer_email is not null or o.customer_id is not null)
          and coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) = p.customer_key
          and o.cancelled_at is null);
  get diagnostics v_rows = row_count; v_n := v_n + v_rows;

  select coalesce(array_agg(k), '{}') into v_held from unnest(v_keys) k
   where exists (select 1 from company_customer_profiles p where p.company_entity_id = p_company and p.customer_key = k)
      or exists (select 1 from shopify_customers c where c.company_entity_id = p_company and c.email_lc = k);

  delete from affiliate_customer_social
   where company_entity_id = p_company and customer_key = any (v_keys) and customer_key <> all (v_held);
  get diagnostics v_rows = row_count; v_n := v_n + v_rows;

  -- Kept because another store holds the person: the name and city may be the
  -- erased store's, so they come from what is left or go.
  update affiliate_customer_social s
     set query = null,
         city = (select c.city from shopify_customers c where c.company_entity_id = p_company and c.email_lc = s.customer_key
                  and c.city is not null order by c.shopify_updated_at desc nulls last limit 1),
         display_name = coalesce(
           (select c.customer_name from shopify_customers c where c.company_entity_id = p_company and c.email_lc = s.customer_key
             and c.customer_name is not null order by c.shopify_updated_at desc nulls last limit 1),
           (select initcap(p.name_lc) from company_customer_profiles p where p.company_entity_id = p_company and p.customer_key = s.customer_key))
   where s.company_entity_id = p_company and s.customer_key = any (v_held);

  v_n := v_n + shopify_drop_customer_prospects(array(
    select id from affiliate_prospects
     where company_entity_id = p_company and source = 'customer'
       and (lower(btrim(contact_email)) = any (v_keys) or customer_match_key = any (v_keys))
       and coalesce(lower(btrim(contact_email)), '') <> all (v_held)
       and coalesce(customer_match_key, '') <> all (v_held)));

  -- Someone found another way keeps their public profile and loses what their
  -- orders said about them.
  update affiliate_prospects
     set customer_match_status = 'unknown', customer_match_score = null, customer_match_basis = null,
         customer_match_key = null, customer_match_customer_id = null, customer_order_count = null,
         customer_last_order_at = null, customer_lifetime_spend = null, customer_matched_at = null
   where company_entity_id = p_company and customer_match_key = any (v_keys) and customer_match_key <> all (v_held);
  get diagnostics v_rows = row_count; v_n := v_n + v_rows;

  update affiliate_prospects a
     set customer_match_customer_id = p.customer_id, customer_order_count = p.order_count,
         customer_last_order_at = p.last_order_at, customer_lifetime_spend = p.lifetime_spend
    from company_customer_profiles p
   where a.company_entity_id = p_company and a.customer_match_key = any (v_held)
     and p.company_entity_id = p_company and p.customer_key = a.customer_match_key;
  return v_n;
end $$;

create or replace function public.shopify_redaction_log_payload(p_payload jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select jsonb_strip_nulls(jsonb_build_object('shop_id', p_payload -> 'shop_id', 'shop_domain', p_payload -> 'shop_domain',
    'customer', jsonb_build_object('id', p_payload #> '{customer,id}'), 'orders_to_redact', p_payload -> 'orders_to_redact',
    'orders_requested', p_payload -> 'orders_requested', 'data_request', p_payload -> 'data_request',
    'matched_by_email', p_payload -> 'matched_by_email', 'erased', true))
$$;

create or replace function public.shopify_redact_customer(
  p_shop text, p_customer_id text default null, p_email text default null, p_order_ids text[] default '{}', p_requested_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id text := nullif(btrim(p_customer_id), '');
  v_email text := nullif(lower(btrim(p_email)), '');
  v_orders text[] := coalesce(p_order_ids, '{}');
  -- A retry must not reach a person who came back after they asked.
  v_at timestamptz := least(coalesce(p_requested_at, now()), now());
  v_companies uuid[];
  v_company uuid;
  v_ids text[]; v_emails text[]; v_order_rows bigint[]; v_draft_rows bigint[]; v_keys text[]; v_more text[];
  v_all_ids text[] := '{}'; v_all_emails text[] := '{}';
  n_orders integer := 0; n_drafts integer := 0; n_customers integer := 0; n_copies integer := 0; n_returns integer := 0; n integer;
begin
  if nullif(btrim(p_shop), '') is null then raise exception 'shopify_redact_customer: shop is required'; end if;
  if v_id is null and v_email is null and cardinality(v_orders) = 0 then
    raise exception 'shopify_redact_customer: nothing identifies the customer';
  end if;
  perform shopify_redaction_lock();
  perform shopify_redaction_fence(p_shop, 'customer', array[v_id]);
  perform shopify_redaction_fence(p_shop, 'order', v_orders);
  perform shopify_redaction_fence(p_shop, 'email', array[shopify_redaction_email_key(p_shop, v_email)], v_id is not null, v_at);
  select array_agg(id) into v_companies from entities;

  foreach v_company in array coalesce(v_companies, '{}') loop
    v_ids := array_remove(array[v_id], null);
    v_emails := array_remove(array[v_email], null);
    -- A missing identifier is filled in from the store's own customer record,
    -- or failing that from the orders Shopify listed. One that was SENT is
    -- never widened: an address can move between two customers.
    if v_id is null and v_email is not null then
      select coalesce(array_agg(customer_id), '{}') into v_ids from shopify_customers
       where company_entity_id = v_company and shop_domain = p_shop and email_lc = v_email and coalesce(shopify_created_at, '-infinity') <= v_at;
    elsif v_id is null then
      select coalesce(array_agg(distinct customer_id), '{}') into v_ids from shopify_orders
       where company_entity_id = v_company and shop_domain = p_shop and order_id = any (v_orders) and customer_id is not null;
    end if;
    if v_email is null then
      select coalesce(array_agg(distinct email_lc), '{}') into v_emails from shopify_customers
       where company_entity_id = v_company and shop_domain = p_shop and customer_id = any (v_ids) and email_lc is not null;
    end if;

    perform shopify_redaction_fence(p_shop, 'customer', v_ids);
    perform shopify_redaction_fence(p_shop, 'email', array(select shopify_redaction_email_key(p_shop, e) from unnest(v_emails) e), v_id is not null, v_at);

    -- With an id, an address finds only records that name nobody else: the
    -- same address can belong to a second customer.
    -- Three reads, one per index, rather than one OR that can use none.
    select array_agg(distinct x.id), array_agg(distinct x.k) into v_order_rows, v_keys from (
      select o.id, coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) k from shopify_orders o
       where o.company_entity_id = v_company and o.shop_domain = p_shop and o.customer_id = any (v_ids)
      union all
      select o.id, coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) from shopify_orders o
       where o.company_entity_id = v_company and o.shop_domain = p_shop
         and (o.customer_email is not null or o.customer_id is not null)
         and coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) = any (v_emails)
         and (v_id is null or o.customer_id is null or o.customer_id = v_id)
         and coalesce(o.shopify_created_at, '-infinity') <= v_at
      union all
      select o.id, coalesce(nullif(lower(btrim(o.customer_email)), ''), 'cid:' || o.customer_id) from shopify_orders o
       where o.company_entity_id = v_company and o.shop_domain = p_shop and o.order_id = any (v_orders)
         and (o.customer_id is not null or o.customer_email is not null or o.customer_name is not null)) x;
    select array_agg(d.id), array_agg(coalesce(nullif(lower(btrim(d.customer_email)), ''), 'cid:' || d.customer_id))
      into v_draft_rows, v_more from shopify_draft_orders d
     where d.company_entity_id = v_company and d.shop_domain = p_shop
       and (d.customer_id = any (v_ids) or (lower(btrim(d.customer_email)) = any (v_emails) and (v_id is null or d.customer_id is null or d.customer_id = v_id)
                                         and coalesce(d.shopify_created_at, '-infinity') <= v_at) or d.order_id = any (v_orders))
       and (d.customer_id is not null or d.customer_email is not null or d.customer_name is not null or d.note is not null);
    v_keys := coalesce(v_keys, '{}') || coalesce(v_more, '{}') || v_emails
              || array(select 'cid:' || i from unnest(v_ids) i);

    n_returns := n_returns + shopify_redact_returns(v_company, p_shop, v_orders || array(select order_id from shopify_orders where id = any (v_order_rows)), '{}', v_id, v_at);
    update shopify_orders set customer_name = null, customer_email = null, customer_id = null where id = any (v_order_rows);
    get diagnostics n = row_count; n_orders := n_orders + n;
    -- A draft's note is free text a person typed about this customer.
    update shopify_draft_orders set customer_name = null, customer_email = null, customer_id = null, note = null
     where id = any (v_draft_rows);
    get diagnostics n = row_count; n_drafts := n_drafts + n;
    with gone as (
      delete from shopify_customers
       where company_entity_id = v_company and shop_domain = p_shop
         and (customer_id = any (v_ids) or (v_id is null and email_lc = any (v_emails) and coalesce(shopify_created_at, '-infinity') <= v_at))
      returning email_lc)
    select count(*)::int, array_agg(email_lc) into n, v_more from gone;
    n_customers := n_customers + n;
    -- Only a company this shop belongs to: the address may be a customer of
    -- an unrelated company, whose record this request says nothing about.
    if cardinality(coalesce(v_order_rows, '{}')) > 0 or cardinality(coalesce(v_draft_rows, '{}')) > 0 or n > 0
       or exists (select 1 from shopify_connections c where c.company_entity_id = v_company and c.shop_domain = p_shop) then
      n_copies := n_copies + shopify_settle_redacted_customers(v_company, v_keys || coalesce(v_more, '{}'));
      n_returns := n_returns + shopify_redact_returns(v_company, p_shop, '{}', v_emails, v_id, v_at);
    end if;
    v_all_ids := v_all_ids || v_ids; v_all_emails := v_all_emails || v_emails;
  end loop;
  -- Earlier requests about this person kept what Shopify sent. What is left
  -- says that a request came and for which record, and no longer who.
  update shopify_compliance_requests q
     set payload = shopify_redaction_log_payload(q.payload)
   where q.shop_domain = p_shop and q.topic like 'customers/%'
     and (q.payload #>> '{customer,id}' = any (v_all_ids)
          or (lower(btrim(q.payload #>> '{customer,email}')) = any (v_all_emails)
              and (v_id is null or q.payload #>> '{customer,id}' is null)))
     and q.payload is distinct from shopify_redaction_log_payload(q.payload);
  return jsonb_build_object('orders', n_orders, 'drafts', n_drafts, 'customers', n_customers, 'copies', n_copies, 'returns', n_returns,
                            'rows', n_orders + n_drafts + n_customers + n_copies + n_returns);
end $$;

create or replace function public.shopify_redact_shop_step(p_shop text, p_limit integer default 500, p_company uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_kept uuid[]; v_companies uuid[]; v_company uuid;
  v_order_rows bigint[]; v_draft_rows bigint[]; v_customer_rows bigint[]; v_ids uuid[];
  v_pairs jsonb := '[]'; v_more jsonb; v_keys text[];
  n_orders integer; n_drafts integer; n_customers integer; n_copies integer := 0; n_returns integer; n_left integer; v_done boolean;
begin
  if nullif(btrim(p_shop), '') is null then raise exception 'shopify_redact_shop_step: shop is required'; end if;
  if p_limit is null or p_limit not between 1 and 5000 then raise exception 'shopify_redact_shop_step: limit must be 1..5000'; end if;
  perform shopify_redaction_lock();

  -- Held until this batch commits: a store reconnecting right now waits, and
  -- the next batch sees it and stops.
  perform 1 from shopify_connections where shop_domain = p_shop order by id for update;
  -- An own-app connection mints its token when it needs one, so an empty
  -- token there does not mean closed.
  select coalesce(array_agg(distinct company_entity_id), '{}') into v_kept from shopify_connections
   where shop_domain = p_shop and is_active is not false
     and (access_token is not null or auth_method = 'client_credentials');
  select coalesce(array_agg(id), '{}') into v_companies from entities where id <> all (v_kept) and id = coalesce(p_company, id);
  select coalesce(array_agg(id), '{}'), coalesce(jsonb_agg(jsonb_build_array(c, k)), '[]') into v_order_rows, v_pairs from (
    select id, company_entity_id c, coalesce(nullif(lower(btrim(customer_email)), ''), 'cid:' || customer_id) k
      from shopify_orders
     where shop_domain = p_shop and company_entity_id = any (v_companies)
       and (customer_id is not null or customer_email is not null or customer_name is not null)
     limit p_limit) x;
  update shopify_orders set customer_name = null, customer_email = null, customer_id = null where id = any (v_order_rows);
  n_orders := cardinality(v_order_rows);

  select coalesce(array_agg(id), '{}'), coalesce(jsonb_agg(jsonb_build_array(c, k)), '[]') into v_draft_rows, v_more from (
    select id, company_entity_id c, coalesce(nullif(lower(btrim(customer_email)), ''), 'cid:' || customer_id) k
      from shopify_draft_orders
     where shop_domain = p_shop and company_entity_id = any (v_companies)
       and (customer_id is not null or customer_email is not null or customer_name is not null or note is not null)
     limit p_limit) x;
  update shopify_draft_orders set customer_name = null, customer_email = null, customer_id = null, note = null
   where id = any (v_draft_rows);
  n_drafts := cardinality(v_draft_rows); v_pairs := v_pairs || v_more;

  select coalesce(array_agg(id), '{}'),
         coalesce(jsonb_agg(jsonb_build_array(c, email_lc)) || jsonb_agg(jsonb_build_array(c, 'cid:' || customer_id)), '[]')
    into v_customer_rows, v_more from (
    select id, company_entity_id c, email_lc, customer_id from shopify_customers
     where company_entity_id = any (v_companies) and shop_domain = p_shop limit p_limit) x;
  delete from shopify_customers where id = any (v_customer_rows);
  n_customers := cardinality(v_customer_rows); v_pairs := v_pairs || v_more;

  for v_company, v_keys in
    select (p ->> 0)::uuid, array_agg(p ->> 1) from jsonb_array_elements(v_pairs) p group by 1
  loop
    n_copies := n_copies + shopify_settle_redacted_customers(v_company, v_keys);
  end loop;
  -- Only companies that held the store. One with nothing but orders is found
  -- in the batches: asking every company would read the store's orders each time.
  insert into shopify_redaction_fences (shop_domain, erased_company_id, kind, value)
  select p_shop, e, 'shop', e::text from unnest(v_companies) e
   where exists (select 1 from shopify_connections c where c.company_entity_id = e and c.shop_domain = p_shop)
      or exists (select 1 from jsonb_array_elements(v_pairs) p where (p ->> 0)::uuid = e)
  on conflict (shop_domain, kind, value) do update set fenced_at = excluded.fenced_at;
  -- Found by order, so orders blanked long ago still lead to their returns.
  delete from redo_returns where id = any (array(
    select r.id from redo_returns r
      join shopify_redaction_fences f on f.erased_company_id = r.company_entity_id and f.kind = 'shop' and f.shop_domain = p_shop
     where r.company_entity_id = any (v_companies)
       and exists (select 1 from shopify_orders o where o.shop_domain = p_shop and o.order_id = r.shopify_order_id and o.company_entity_id = r.company_entity_id)
     limit p_limit));
  get diagnostics n_returns = row_count;
  v_done := n_orders < p_limit and n_drafts < p_limit and n_customers < p_limit and n_returns < p_limit;

  -- The store's rows are gone. A company left holding no Shopify customer at
  -- all cannot still hold copies of one: this catches a copy whose order was
  -- edited or blanked before, whose key no batch above could see.
  if v_done then
    -- A request logged against no company is the store's own; one logged
    -- against a company that keeps the store is still that company's to answer,
    -- and so is an open one: it names one company and may be about both.
    update shopify_compliance_requests q set payload = shopify_redaction_log_payload(q.payload) - 'customer'
     where q.shop_domain = p_shop and q.topic like 'customers/%'
       and not (q.status = 'needs_response' and cardinality(v_kept) > 0)
       and (q.company_entity_id = any (v_companies) or (q.company_entity_id is null and cardinality(v_kept) = 0 and p_company is null))
       and q.payload is distinct from shopify_redaction_log_payload(q.payload) - 'customer';
    for v_company in
      select c.id from (select erased_company_id id from shopify_redaction_fences where shop_domain = p_shop and kind = 'shop') c
       where c.id = any (v_companies)
         and not exists (select 1 from shopify_orders o where o.company_entity_id = c.id
                          and (o.customer_email is not null or o.customer_id is not null))
         and not exists (select 1 from shopify_customers s where s.company_entity_id = c.id)
    loop
      select array_agg(k) into v_keys from (
        select customer_key k from company_customer_profiles where company_entity_id = v_company
        union select customer_key from affiliate_customer_social where company_entity_id = v_company
        union select customer_match_key from affiliate_prospects where company_entity_id = v_company and customer_match_key is not null
        limit p_limit) x;
      n_copies := n_copies + shopify_settle_redacted_customers(v_company, v_keys);
      select coalesce(array_agg(id), '{}') into v_ids from (
        select id from affiliate_prospects where company_entity_id = v_company and source = 'customer' limit p_limit) x;
      n_copies := n_copies + shopify_drop_customer_prospects(v_ids);
      -- And a return whose order SILO never had.
      delete from redo_returns where id = any (array(select id from redo_returns where company_entity_id = v_company limit p_limit));
      get diagnostics n_left = row_count; n_returns := n_returns + n_left;
      if cardinality(coalesce(v_keys, '{}')) >= p_limit or cardinality(v_ids) >= p_limit or n_left >= p_limit then v_done := false; end if;
    end loop;
  end if;

  return jsonb_build_object('done', v_done, 'orders', n_orders, 'drafts', n_drafts, 'customers', n_customers,
    'copies', n_copies, 'returns', n_returns, 'rows', n_orders + n_drafts + n_customers + n_copies + n_returns, 'kept_companies', cardinality(v_kept));
end $$;

revoke all on function public.shopify_drop_customer_prospects(uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.shopify_redaction_fence(text, text, text[], boolean, timestamptz), public.shopify_redaction_guard(),
  public.shopify_redact_returns(uuid, text, text[], text[], text, timestamptz), public.shopify_redaction_return_guard(),
  public.shopify_redaction_writer(), public.shopify_redaction_copy_guard(), public.shopify_redaction_lock(),
  public.shopify_redaction_email_key(text, text), public.shopify_redaction_log_payload(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.shopify_settle_redacted_customers(uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.shopify_close_uninstalled(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.shopify_close_uninstalled(text, text, timestamptz) to service_role;
revoke all on function public.shopify_app_uninstalled(text, timestamptz) from public, anon, authenticated;
grant execute on function public.shopify_app_uninstalled(text, timestamptz) to service_role;
revoke all on function public.shopify_redact_customer(text, text, text, text[], timestamptz) from public, anon, authenticated;
revoke all on function public.shopify_redact_shop_step(text, integer, uuid) from public, anon, authenticated;
grant execute on function public.shopify_redact_customer(text, text, text, text[], timestamptz) to service_role;
grant execute on function public.shopify_redact_shop_step(text, integer, uuid) to service_role;
revoke all on function public.refresh_company_customer_profiles(uuid, timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.refresh_company_customer_profiles(uuid, timestamptz, timestamptz, integer) to service_role;

select public.refresh_chat_schema_catalog();
