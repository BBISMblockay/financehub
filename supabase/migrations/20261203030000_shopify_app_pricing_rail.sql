-- 20261203030000: a second billing rail -- Shopify App Pricing -- beside the
-- Stripe one, for workspaces that arrive through the Shopify App Store.
--
-- WHY. Shopify paused the public app "Silo" on 2026-12-02 (reference 156519)
-- under requirements 1.2.1, 1.2.2, 1.1.2 and 1.1.7: an app distributed through
-- the App Store may not charge for itself off platform, and the reviewer found
-- Stripe Checkout for the $299 plan, Stripe top-ups, and the merchant-facing
-- Stripe invoicing page. Shopify's own answer is Shopify App Pricing: plans and
-- trial are configured in the Dev Dashboard, Shopify hosts the plan selection
-- page and runs accept, decline, trials, proration and reinstall, and usage is
-- reported with the App Events API. None of the charge code is ours, which is
-- what satisfies 1.2.2 by construction.
--
--   Blake 2026-12-02: "silo.com - install shopify - pay with stripe /
--   shopify-install-silo - pay with shopify"
--   Blake 2026-12-03: "Both paths should bill out the same amounts and
--   tracking usage...and then plan enforcement"
--   Blake 2026-12-03: "next steps can't ruin current users or on boarding as
--   is now"
--
-- SO THE STRIPE RAIL IS FROZEN. Every existing workspace reads as
-- `billing_source = 'stripe'` -- including the eighteen with no gate row at all,
-- because the resolver's default is 'stripe' and not 'unknown'. Nothing in this
-- file edits a Stripe code path: the two functions it replaces
-- (billing_entitlement, billing_usage_next_due) gain a LEADING branch and keep
-- their Stripe bodies, and billing_usage_record gains one column write. A
-- workspace moves rails only by a platform admin saying so, or by a Shopify
-- install that created the workspace.
--
-- AND BOTH RAILS BILL THE SAME AMOUNTS, because nothing upstream of the money is
-- rail-aware. The markup, the reservation, billing_usage_day_plan(), the
-- micros -> cents conversion with its carry and remainder, and the monthly
-- ceiling are all exactly as they were; the rail decides only which HTTP call
-- carries the cents that were already settled. The two rails cannot differ in
-- amount without one of those shared functions being wrong for both.
--
-- TWO THINGS SHOPIFY'S RAIL CANNOT DO, held in this schema rather than
-- discovered at 3am:
--
--   * A billing event must fall inside the merchant's CURRENT billing cycle;
--     an older one is rejected PERIOD_CLOSED, and there is no synchronous
--     billing error to read. So a Shopify-rail event carries the time it is
--     SENT, while the usage day it is for stays in our own record and in the
--     event's description. Per-day rows are unchanged; only the instant on the
--     wire differs.
--   * Events during a free trial are not billed at all (PERIOD_CLOSED). The
--     Stripe rail puts trial usage on the first real invoice, so to keep the
--     amounts equal, a Shopify-rail workspace POSTS NOTHING while trialing and
--     the days wait. They are not forgiven: the night walks forward from the
--     last posted day, so the first paid cycle bills them.
--
-- Idempotent. Adds no read of anything a role could not already see, except its
-- own company's Shopify subscription state.

-- 1 ── Which rail a workspace is on ─────────────────────────────────────────
alter table public.billing_company_gate
  add column if not exists billing_source text not null default 'stripe';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'billing_company_gate_source') then
    alter table public.billing_company_gate
      add constraint billing_company_gate_source
      check (billing_source in ('stripe', 'shopify'));
  end if;
end $$;

comment on column public.billing_company_gate.billing_source is
  'Which rail bills this workspace: ''stripe'' (signed up on the web, Stripe '
  'Checkout) or ''shopify'' (installed from the Shopify App Store, Shopify App '
  'Pricing). Set once, by the path that CREATED the workspace, and never moved '
  'automatically -- connecting or disconnecting a Shopify store is not a billing '
  'event. No row, or no value, reads as ''stripe'', which is how every workspace '
  'that existed before this migration keeps the behaviour it has. 20261203030000.';

-- The one answer to "which rail", for every caller. A workspace with no gate
-- row is a Stripe workspace: that is the eighteen that predate the pay gate,
-- and being ungated has never meant being unbillable by Stripe.
create or replace function public.billing_source_for_company(p_company uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select g.billing_source from public.billing_company_gate g
      where g.company_entity_id = p_company),
    'stripe')
$$;
comment on function public.billing_source_for_company(uuid) is
  'The billing rail for one workspace: ''stripe'' or ''shopify''. Defaults to '
  '''stripe'' when the workspace has no gate row. The single definition -- no '
  'caller re-derives it from a Shopify connection, because a connection is not '
  'a billing fact. 20261203030000.';
revoke all on function public.billing_source_for_company(uuid) from public, anon;
grant execute on function public.billing_source_for_company(uuid) to authenticated;

-- 2 ── What Shopify says about the subscription ─────────────────────────────
-- A mirror, never a source of truth: every row is written from a payload
-- Shopify sent or an answer Shopify gave, and the reconcile re-reads it. One
-- row per workspace, because a workspace has at most one app subscription.
create table if not exists public.shopify_app_subscriptions (
  company_entity_id  uuid primary key references public.entities(id) on delete cascade,
  shop_domain        text not null,
  -- The App Events API addresses the merchant by shop id, not by domain, and
  -- the domain is the only thing an install gives us. Learned on first sync.
  shop_gid           text,
  subscription_gid   text,
  plan_handle        text,
  plan_name          text,
  -- Shopify's own vocabulary, kept verbatim rather than mapped on the way in:
  -- ACTIVE, PENDING, DECLINED, EXPIRED, FROZEN, CANCELLED. 'none' is ours, for
  -- a workspace Shopify has no subscription for at all.
  status             text not null default 'none',
  trial_ends_at      timestamptz,
  cycle_start_at     timestamptz,
  cycle_end_at       timestamptz,
  price_amount       numeric(12,2),
  price_currency     text,
  -- A test subscription on a development store charges nothing. Kept so a
  -- figure from a dev store can never be mistaken for revenue.
  is_test            boolean not null default false,
  raw                jsonb,
  synced_at          timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.shopify_app_subscriptions is
  'Mirror of what Shopify App Pricing says about a workspace''s app '
  'subscription: status, plan, trial end and current cycle. Written only from a '
  'Shopify payload or answer (the APP_SUBSCRIPTIONS_UPDATE webhook, the '
  'app/uninstalled webhook, or a sync), never from what SILO believes happened. '
  'Read by billing_entitlement() for shopify-rail workspaces. One row per '
  'workspace. 20261203030000.';
comment on column public.shopify_app_subscriptions.status is
  'Only ACTIVE entitles. The Partner API''s activeSubscription returns an object '
  'or null and carries no status of its own, so a SYNC writes ''ACTIVE'' or '
  '''none'' -- null means the merchant has not approved a charge, which is the '
  'decline case requirement 1.2.2 tests, and it is also what a reinstall looks '
  'like. A WEBHOOK can write Shopify''s own words instead (FROZEN, CANCELLED, '
  'DECLINED, EXPIRED, PENDING), which are all non-entitling; a webhook only '
  'brings the lock forward, since Shopify''s guidance is to gate on the live '
  'subscription, which the sync and the nightly reconcile read.';

alter table public.shopify_app_subscriptions enable row level security;
drop policy if exists shopify_app_subscriptions_select on public.shopify_app_subscriptions;
-- Every role in the company, like billing_company_gate: a member has to be able
-- to be told why their workspace is locked.
create policy shopify_app_subscriptions_select on public.shopify_app_subscriptions
  for select to authenticated using (company_entity_id = public.active_company_id());
revoke all on public.shopify_app_subscriptions from anon, authenticated;
grant select on public.shopify_app_subscriptions to authenticated;

create index if not exists shopify_app_subscriptions_shop_idx
  on public.shopify_app_subscriptions (shop_domain);

create or replace function public.shopify_app_subscriptions_touch()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_shopify_app_subscriptions_touch on public.shopify_app_subscriptions;
create trigger trg_shopify_app_subscriptions_touch before update
  on public.shopify_app_subscriptions
  for each row execute function public.shopify_app_subscriptions_touch();

-- The one write path. Service role only: its callers are the billing webhook
-- and the sync action, both of which hold a payload Shopify signed or served.
-- `p_shop_domain` identifies the workspace when a webhook knows the shop and
-- nothing else; a payload for a shop no live connection claims is DROPPED
-- rather than guessed at, and says so.
create or replace function public.shopify_app_subscription_upsert(
  p_shop_domain      text,
  p_status           text,
  p_subscription_gid text default null,
  p_plan_handle      text default null,
  p_plan_name        text default null,
  p_trial_ends_at    timestamptz default null,
  p_cycle_start_at   timestamptz default null,
  p_cycle_end_at     timestamptz default null,
  p_price_amount     numeric default null,
  p_price_currency   text default null,
  p_is_test          boolean default false,
  p_shop_gid         text default null,
  p_raw              jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_shop text := lower(btrim(coalesce(p_shop_domain, '')));
  v_co   uuid;
  v_n    integer := 0;
begin
  if v_shop = '' then
    raise exception 'shopify_app_subscription_upsert: shop domain is required'
      using errcode = '22023';
  end if;
  if coalesce(p_status, '') = '' then
    raise exception 'shopify_app_subscription_upsert: status is required'
      using errcode = '22023';
  end if;

  -- Which workspace owns this shop. Only a public-app connection counts: a
  -- store connected with the merchant's own custom app is not a merchant of
  -- OUR App Store listing and is not billed by Shopify.
  -- array_agg, not min(): Postgres has no min(uuid), and this is the only
  -- place the workspace is resolved -- the whole write path would have failed
  -- at runtime with "function min(uuid) does not exist". Caught by
  -- scripts/tests/shopify-app-pricing-database.test.mjs, which runs this
  -- migration for real. Only ever read when exactly one row matched.
  select count(*), (array_agg(c.company_entity_id order by c.company_entity_id))[1]
    into v_n, v_co
    from public.shopify_connections c
   where lower(c.shop_domain) = v_shop
     and c.is_active
     and c.auth_method is not distinct from 'oauth'
     and c.oauth_app is not distinct from 'public';

  if v_n <> 1 then
    -- Nothing is written on a guess. Two workspaces claiming one store is a
    -- state a person has to resolve; none means the install was never claimed.
    return jsonb_build_object('applied', false,
      'reason', case when v_n = 0 then 'no_public_app_connection' else 'ambiguous_shop' end,
      'shop_domain', v_shop, 'matches', v_n);
  end if;

  insert into public.shopify_app_subscriptions as s (
    company_entity_id, shop_domain, shop_gid, subscription_gid, plan_handle, plan_name,
    status, trial_ends_at, cycle_start_at, cycle_end_at, price_amount, price_currency,
    is_test, raw, synced_at)
  values (
    v_co, v_shop, p_shop_gid, p_subscription_gid, p_plan_handle, p_plan_name,
    p_status, p_trial_ends_at, p_cycle_start_at, p_cycle_end_at, p_price_amount,
    p_price_currency, coalesce(p_is_test, false), p_raw, now())
  on conflict (company_entity_id) do update set
    shop_domain      = excluded.shop_domain,
    -- A null in an answer means "not told this time", never "cleared": the
    -- shop id and the plan are learned once and the webhook does not repeat them.
    shop_gid         = coalesce(excluded.shop_gid, s.shop_gid),
    subscription_gid = coalesce(excluded.subscription_gid, s.subscription_gid),
    plan_handle      = coalesce(excluded.plan_handle, s.plan_handle),
    plan_name        = coalesce(excluded.plan_name, s.plan_name),
    -- The status is the one field always taken as given: it is the whole point
    -- of the payload, and a cancellation must not be coalesced away.
    status           = excluded.status,
    trial_ends_at    = coalesce(excluded.trial_ends_at, s.trial_ends_at),
    cycle_start_at   = coalesce(excluded.cycle_start_at, s.cycle_start_at),
    cycle_end_at     = coalesce(excluded.cycle_end_at, s.cycle_end_at),
    price_amount     = coalesce(excluded.price_amount, s.price_amount),
    price_currency   = coalesce(excluded.price_currency, s.price_currency),
    is_test          = excluded.is_test,
    raw              = coalesce(excluded.raw, s.raw),
    synced_at        = now();

  return jsonb_build_object('applied', true, 'company_entity_id', v_co,
                            'shop_domain', v_shop, 'status', p_status);
end $$;
comment on function public.shopify_app_subscription_upsert(text, text, text, text, text, timestamptz, timestamptz, timestamptz, numeric, text, boolean, text, jsonb) is
  'Service role only: write the Shopify app-subscription mirror for the '
  'workspace that owns a shop through the PUBLIC app. Refuses to guess -- a shop '
  'no live public-app connection claims, or one claimed by two workspaces, is '
  'reported back unapplied. A null field means "not told", except status, which '
  'is always taken as given. 20261203030000.';
revoke all on function public.shopify_app_subscription_upsert(text, text, text, text, text, timestamptz, timestamptz, timestamptz, numeric, text, boolean, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.shopify_app_subscription_upsert(text, text, text, text, text, timestamptz, timestamptz, timestamptz, numeric, text, boolean, text, jsonb)
  to service_role;

-- What the nightly reconcile and the sync action need to know about a
-- shopify-rail workspace, with the shop it belongs to. Service role only.
create or replace function public.shopify_billing_companies()
returns table (company_entity_id uuid, shop_domain text, shop_gid text,
               subscription_gid text, status text)
language sql
stable
security definer
set search_path to 'public'
as $$
  select c.company_entity_id,
         min(lower(c.shop_domain)),
         min(s.shop_gid),
         min(s.subscription_gid),
         coalesce(min(s.status), 'none')
    from public.shopify_connections c
    join public.billing_company_gate g on g.company_entity_id = c.company_entity_id
    left join public.shopify_app_subscriptions s on s.company_entity_id = c.company_entity_id
   where g.billing_source = 'shopify'
     and c.is_active
     and c.auth_method is not distinct from 'oauth'
     and c.oauth_app is not distinct from 'public'
   group by c.company_entity_id
   order by c.company_entity_id
$$;
comment on function public.shopify_billing_companies() is
  'Service role only: every shopify-rail workspace with its public-app shop and '
  'last known subscription state, for the nightly reconcile. 20261203030000.';
revoke all on function public.shopify_billing_companies() from public, anon, authenticated;
grant execute on function public.shopify_billing_companies() to service_role;

-- How old a mirrored subscription may be before SILO stops treating it as
-- evidence of anything. The nightly reconcile refreshes every shopify-rail
-- workspace minutes before the usage run, and the Billing page refreshes the
-- one it is showing, so a row older than this means every one of those failed.
--
-- It is one definition because it is used for OPPOSITE purposes, and getting
-- either one wrong is a real incident: the pay gate fails OPEN on a stale row
-- (a merchant must never be locked out of their workspace because Shopify was
-- unreachable), while usage posting fails CLOSED (a billing event must never be
-- sent against a subscription nobody has confirmed still exists -- the days are
-- not forgiven, they wait for a fresh read).
create or replace function public.shopify_billing_staleness()
returns interval language sql immutable set search_path to 'public' as $$
  select interval '26 hours'
$$;
comment on function public.shopify_billing_staleness() is
  'How old a shopify_app_subscriptions row may be before the pay gate reports '
  '`unknown` (locking nobody) and the nightly usage run holds the day. One '
  'definition for both. 20261203030000.';
revoke all on function public.shopify_billing_staleness() from public, anon, authenticated;
grant execute on function public.shopify_billing_staleness() to service_role;

-- 3 ── One entitlement answer, now for two rails ────────────────────────────
-- The Stripe branch below is the body of 20261129213000, unchanged. The whole
-- of this migration's behaviour change for existing workspaces is that the
-- answer carries one more key, `source`, which reads 'stripe' for all of them.
create or replace function public.billing_entitlement()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_co      uuid := public.active_company_id();
  g         public.billing_company_gate;
  v_sh      public.shopify_app_subscriptions;
  v_source  text;
  v_status  text;
  v_issue   text;
  v_state   text;
  v_days    integer;
  v_ends    timestamptz;
begin
  if v_co is null then
    return jsonb_build_object('state', 'unknown', 'locked', false,
                              'required', false, 'source', 'stripe');
  end if;

  select * into g from public.billing_company_gate where company_entity_id = v_co;
  v_source := coalesce(g.billing_source, 'stripe');

  -- ── The Shopify rail ──────────────────────────────────────────────────
  -- Shopify owns the trial here, so the trial window is read from the
  -- subscription Shopify reports and not from billing_company_gate: a trial
  -- Shopify has ended must not be extended by a date stored in SILO.
  if v_source = 'shopify' then
    select * into v_sh from public.shopify_app_subscriptions
     where company_entity_id = v_co;
    v_ends := v_sh.trial_ends_at;
    if v_ends is not null then
      v_days := greatest(0, ceil(extract(epoch from (v_ends - now())) / 86400.0)::integer);
    end if;

    -- A mirror nobody has refreshed is not evidence that a merchant stopped
    -- paying. Shopify's own guidance is to gate on the live subscription, so a
    -- stale answer here reports `unknown` and locks nothing: the Billing page
    -- refreshes it on sight and the nightly reconcile refreshes them all. The
    -- rest of the gate already fails open, and this is the same rule.
    -- Review finding on #1482 (cycle 1, P1): this used to exempt a last known
    -- ACTIVE, which meant a merchant who cancelled while the webhook was missed
    -- and the Partner API unreachable stayed reported as subscribed for ever.
    -- Staleness is now about the ROW's age and nothing else. It still locks
    -- nobody -- an unverifiable subscription is not a decision, and the way out
    -- is a fresh read, which the page and the nightly reconcile both attempt.
    if v_sh.company_entity_id is not null
       and v_sh.synced_at < now() - public.shopify_billing_staleness() then
      return jsonb_build_object(
        'state', 'unknown', 'locked', false,
        'required', coalesce(g.billing_required, true), 'source', 'shopify',
        'subscription_status', v_sh.status, 'shop_domain', v_sh.shop_domain,
        'stale_since', v_sh.synced_at, 'needs_attention', true, 'as_of', now());
    end if;

    if coalesce(v_sh.status, 'none') = 'ACTIVE' then
      -- Trialing is a kind of subscribed on this rail: the merchant approved
      -- the charge and Shopify is holding it. The banner still shows the days.
      v_state := case when v_ends is not null and v_ends > now() then 'trialing' else 'subscribed' end;
    elsif not coalesce(g.billing_required, true) then
      v_state := 'not_required';
    else
      -- PENDING (approval not given), DECLINED, FROZEN, EXPIRED, CANCELLED and
      -- 'none' all mean the same thing to the workspace: there is no charge, so
      -- the way in is the Shopify plan page. That is what makes a reinstall
      -- ask again without a stored flag.
      v_state := 'locked';
    end if;

    return jsonb_build_object(
      'state', v_state,
      'locked', v_state = 'locked',
      'required', coalesce(g.billing_required, true),
      'source', 'shopify',
      'trial_ends_at', v_ends,
      'days_left', v_days,
      'subscription_status', v_sh.status,
      'shop_domain', v_sh.shop_domain,
      'needs_attention', coalesce(v_sh.status, 'none') in ('FROZEN', 'PENDING'),
      'as_of', now());
  end if;

  -- ── The Stripe rail, exactly as before ────────────────────────────────
  select s.status, s.collection_issue into v_status, v_issue
    from public.billing_subscriptions s where s.company_entity_id = v_co;

  v_ends := g.trial_ends_at;
  if v_ends is not null then
    v_days := greatest(0, ceil(extract(epoch from (v_ends - now())) / 86400.0)::integer);
  end if;

  if coalesce(v_status, '') in ('active', 'trialing') then
    v_state := 'subscribed';
  elsif g.company_entity_id is null or not g.billing_required then
    v_state := 'not_required';
  elsif coalesce(v_status, '') = 'past_due' then
    v_state := 'payment_issue';
  elsif v_ends is not null and v_ends > now() then
    v_state := 'trialing';
  else
    v_state := 'locked';
  end if;

  return jsonb_build_object(
    'state', v_state,
    'locked', v_state = 'locked',
    'required', g.company_entity_id is not null and g.billing_required,
    'source', 'stripe',
    'trial_ends_at', v_ends,
    'days_left', v_days,
    'subscription_status', v_status,
    'needs_attention', v_issue is not null,
    'as_of', now());
end $$;
comment on function public.billing_entitlement() is
  'What the pay gate says about the ACTIVE company, for any role: state '
  '(subscribed / not_required / trialing / payment_issue / locked / unknown), '
  'locked, days_left, trial_ends_at, and `source` -- which rail bills it. The '
  'single definition; a page must not re-derive it. On the stripe rail past_due '
  'does not lock, because Stripe is still retrying. On the shopify rail only '
  'ACTIVE entitles, the trial window comes from Shopify, and everything else '
  '(PENDING, DECLINED, FROZEN, CANCELLED, none) locks to the plan page -- which '
  'is what makes a decline and a reinstall ask again with no stored flag. '
  '20261129213000; source 20261203030000.';
revoke all on function public.billing_entitlement() from public, anon;
grant execute on function public.billing_entitlement() to authenticated;

-- 4 ── The platform admin's write, now including the rail ───────────────────
-- Dropped and recreated rather than replaced: a defaulted fifth argument is a
-- different signature, and leaving the four-argument function in place would
-- let a caller set a gate without ever naming a rail. The four-argument CALLS
-- in the tests and in /v2/platform-admin.html still resolve, through the
-- default.
drop function if exists public.billing_set_company_gate(uuid, boolean, timestamptz, text);

create function public.billing_set_company_gate(
  p_company       uuid,
  p_required      boolean,
  p_trial_ends_at timestamptz default null,
  p_note          text default null,
  p_source        text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_row public.billing_company_gate;
begin
  if not public.is_platform_admin() then
    raise exception 'only a SILO platform admin can change a company''s pay gate';
  end if;
  if p_company is null or not exists (
       select 1 from public.entities
        where id = p_company and entity_type = 'company') then
    raise exception 'no such company: %', p_company;
  end if;
  if p_source is not null and p_source not in ('stripe', 'shopify') then
    raise exception 'unknown billing source: %', p_source using errcode = '22023';
  end if;

  insert into public.billing_company_gate
    (company_entity_id, billing_required, trial_started_at, trial_ends_at, note,
     billing_source, updated_by)
  values
    (p_company, coalesce(p_required, true), now(), p_trial_ends_at, p_note,
     coalesce(p_source, 'stripe'), auth.uid())
  on conflict (company_entity_id) do update
    set billing_required = coalesce(p_required, true),
        trial_ends_at    = coalesce(p_trial_ends_at, billing_company_gate.trial_ends_at),
        note             = coalesce(p_note, billing_company_gate.note),
        -- Null leaves the rail where it is. Moving a workspace between rails is
        -- always a deliberate act, never a side effect of extending a trial.
        billing_source   = coalesce(p_source, billing_company_gate.billing_source),
        updated_by       = auth.uid()
  returning * into v_row;

  return jsonb_build_object(
    'company_entity_id', v_row.company_entity_id,
    'billing_required', v_row.billing_required,
    'billing_source', v_row.billing_source,
    'trial_ends_at', v_row.trial_ends_at);
end $$;
comment on function public.billing_set_company_gate(uuid, boolean, timestamptz, text, text) is
  'Platform admin only: set whether a company must pay, when its trial ends, '
  'and which rail bills it. The way a workspace is exempted, a trial extended, '
  'a grandfathered company brought into the gate, or a workspace moved onto '
  'Shopify App Pricing -- all as data, no deploy. trial_started_at is never '
  'rewritten, and a null source leaves the rail alone. 20261129213000; '
  'p_source 20261203030000.';
revoke all on function public.billing_set_company_gate(uuid, boolean, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.billing_set_company_gate(uuid, boolean, timestamptz, text, text)
  to authenticated;

-- 5 ── The usage rail ───────────────────────────────────────────────────────
-- An id that is not a Stripe invoice item. The Stripe column keeps its name and
-- its rows: renaming it would rewrite history for no gain, and every existing
-- row IS a Stripe item.
alter table public.billing_usage_postings
  add column if not exists external_item_id text;
comment on column public.billing_usage_postings.external_item_id is
  'The id the OTHER rail gave for this posting -- a Shopify App Events billing '
  'event''s idempotency key. Null on the Stripe rail, where '
  'stripe_invoice_item_id holds it. 20261203030000.';

-- A posted day needs an id from whichever rail it went to. The original check
-- demanded a Stripe one, which a Shopify posting cannot have.
alter table public.billing_usage_postings
  drop constraint if exists billing_usage_posted_has_item;
alter table public.billing_usage_postings
  add constraint billing_usage_posted_has_item
  check (status <> 'posted'
         or stripe_invoice_item_id is not null
         or external_item_id is not null);

-- The workspaces a night visits. The Stripe half is the original query; the
-- Shopify half is its mirror image, with ACTIVE in place of the Stripe statuses
-- and the trial excluded, because Shopify does not bill usage during a trial
-- and a day sent then would be rejected PERIOD_CLOSED and silently lost.
create or replace function public.billing_usage_companies()
returns setof uuid language sql stable security definer set search_path to 'public' as $$
  select s.company_entity_id
    from public.billing_usage_settings s
    join public.billing_subscriptions b on b.company_entity_id = s.company_entity_id
   where s.enabled
     and public.billing_source_for_company(s.company_entity_id) = 'stripe'
     and b.stripe_customer_id is not null
     and coalesce(b.status, '') in ('active','trialing','past_due')
  union
  select s.company_entity_id
    from public.billing_usage_settings s
    join public.shopify_app_subscriptions sh on sh.company_entity_id = s.company_entity_id
   where s.enabled
     and public.billing_source_for_company(s.company_entity_id) = 'shopify'
     and sh.status = 'ACTIVE'
     and sh.synced_at > now() - public.shopify_billing_staleness()
     and (sh.trial_ends_at is null or sh.trial_ends_at <= now())
   order by 1
$$;
comment on function public.billing_usage_companies() is
  'The workspaces a nightly usage run visits, on either rail: switched on, and '
  'with a live subscription on the rail that bills them. A shopify-rail '
  'workspace inside its free trial is deliberately absent -- Shopify does not '
  'bill usage during a trial, so the days wait and the first paid cycle bills '
  'them. 20261130043000; two rails 20261203030000.';
revoke all on function public.billing_usage_companies() from public, anon, authenticated;
grant execute on function public.billing_usage_companies() to service_role;

-- The night's list. The money comes from billing_usage_day_plan() either way --
-- this function only says where to send it and what the rail needs to address
-- the merchant.
create or replace function public.billing_usage_next_due(
  p_company uuid, p_as_of timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_zone     text := coalesce(public.silo_company_timezone(p_company), 'UTC');
  v_today    date := (p_as_of at time zone v_zone)::date;
  v_source   text := public.billing_source_for_company(p_company);
  v_sub      public.billing_subscriptions;
  v_sh       public.shopify_app_subscriptions;
  v_set      public.billing_usage_settings;
  v_out      jsonb := '[]'::jsonb;
  v_line     text;
  v_plan     jsonb;
begin
  select * into v_set from public.billing_usage_settings where company_entity_id = p_company;
  if not found or not v_set.enabled then
    return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                              'reason', 'not_switched_on', 'due', '[]'::jsonb);
  end if;

  -- ── The Shopify rail ──────────────────────────────────────────────────
  if v_source = 'shopify' then
    select * into v_sh from public.shopify_app_subscriptions where company_entity_id = p_company;
    if not found or coalesce(v_sh.status, 'none') <> 'ACTIVE' then
      return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                                'reason', 'no_live_subscription', 'due', '[]'::jsonb);
    end if;
    -- Review finding on #1482 (cycle 1, P1): ACTIVE is only worth acting on if
    -- somebody confirmed it recently. A billing event against a subscription
    -- that may have been cancelled is a charge we cannot justify, so the night
    -- holds -- and holding costs nothing, because the day stays unposted and
    -- the next run with a fresh mirror bills it.
    if v_sh.synced_at < p_as_of - public.shopify_billing_staleness() then
      return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                                'reason', 'subscription_stale', 'due', '[]'::jsonb);
    end if;
    -- A billing event sent during a trial is rejected PERIOD_CLOSED, and there
    -- is no synchronous error to notice it by. So the night does not try: the
    -- days stay unposted and are billed, in order, once the trial is over.
    if v_sh.trial_ends_at is not null and v_sh.trial_ends_at > p_as_of then
      return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                                'reason', 'shopify_trial_not_billable', 'due', '[]'::jsonb);
    end if;
    if v_sh.shop_gid is null then
      -- The App Events API addresses the merchant by shop id. Without it there
      -- is nowhere to send the event, and guessing is not available.
      return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                                'reason', 'shop_id_unknown', 'due', '[]'::jsonb);
    end if;

    foreach v_line in array array['ai','affiliate_studio'] loop
      v_plan := public.billing_usage_day_plan(p_company, v_line, p_as_of);
      if v_plan is null then continue; end if;
      v_out := v_out || (v_plan || jsonb_build_object(
        'period_start', v_sh.cycle_start_at,
        'period_end', v_sh.cycle_end_at,
        'currency', lower(coalesce(v_sh.price_currency, 'usd'))));
    end loop;

    return jsonb_build_object(
      'company', p_company, 'eligible', true, 'rail', 'shopify',
      'shop_domain', v_sh.shop_domain, 'shop_gid', v_sh.shop_gid,
      'timezone', v_zone, 'today', v_today, 'due', v_out);
  end if;

  -- ── The Stripe rail, exactly as before ────────────────────────────────
  select * into v_sub from public.billing_subscriptions where company_entity_id = p_company;
  if not found or v_sub.stripe_customer_id is null
     or coalesce(v_sub.status, '') not in ('active','trialing','past_due') then
    return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                              'reason', 'no_live_subscription', 'due', '[]'::jsonb);
  end if;

  foreach v_line in array array['ai','affiliate_studio'] loop
    v_plan := public.billing_usage_day_plan(p_company, v_line, p_as_of);
    if v_plan is null then continue; end if;
    v_out := v_out || (v_plan || jsonb_build_object(
      'period_start', v_sub.current_period_start,
      'period_end', v_sub.current_period_end,
      'currency', coalesce(v_sub.currency, 'usd')));
  end loop;

  return jsonb_build_object(
    'company', p_company, 'eligible', true, 'rail', 'stripe',
    'stripe_customer_id', v_sub.stripe_customer_id,
    'timezone', v_zone, 'today', v_today, 'due', v_out);
end $$;
comment on function public.billing_usage_next_due(uuid, timestamptz) is
  'The next closed day each usage line owes, for one workspace, with what the '
  'workspace''s own rail needs to post it: `rail` plus the Stripe customer, or '
  'the Shopify shop id. The amounts come from billing_usage_day_plan() on both '
  'rails, so the rail cannot change what is owed. Shopify-rail reasons of its '
  'own: shopify_trial_not_billable (Shopify does not bill usage during a trial, '
  'so the days wait) and shop_id_unknown. 20261130043000; two rails '
  '20261203030000.';
revoke all on function public.billing_usage_next_due(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.billing_usage_next_due(uuid, timestamptz) to service_role;

-- Writing down what happened, now on either rail. Everything that decides money
-- is untouched: the day, the amounts and the status still come from
-- billing_usage_day_plan() and the caller's status is still only checked against
-- it. The one change is which column the posting's id lands in.
create or replace function public.billing_usage_record(
  p_company uuid, p_day date, p_line text, p_status text,
  p_invoice_item text default null, p_note text default null,
  p_as_of timestamptz default now())
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_zone    text := coalesce(public.silo_company_timezone(p_company), 'UTC');
  v_source  text := public.billing_source_for_company(p_company);
  v_sub     public.billing_subscriptions;
  v_last    public.billing_usage_postings;
  v_plan    jsonb;
  v_micros  bigint;
  v_carried bigint;
  v_cents   bigint;
  v_written boolean;
begin
  if p_status not in ('posted','nothing_to_post','held') then
    raise exception 'billing_usage_record: unknown status %', p_status using errcode = '22023';
  end if;
  if p_line not in ('ai','affiliate_studio') then
    raise exception 'billing_usage_record: unknown line %', p_line using errcode = '22023';
  end if;
  if p_day >= (p_as_of at time zone v_zone)::date then
    raise exception 'billing_usage_record: % is not over yet', p_day using errcode = '22023';
  end if;
  if p_status = 'posted' and p_invoice_item is null then
    raise exception 'billing_usage_record: a posted day needs the id its rail gave it'
      using errcode = '22023';
  end if;

  select * into v_sub from public.billing_subscriptions where company_entity_id = p_company;

  select * into v_last from public.billing_usage_postings
   where company_entity_id = p_company and usage_date = p_day and line = p_line;
  if found then
    delete from public.billing_usage_attempts
     where company_entity_id = p_company and usage_date = p_day and line = p_line;
    return jsonb_build_object('recorded', false, 'repeated', true,
                              'cents', v_last.cents, 'status', v_last.status,
                              'stripe_invoice_item_id', v_last.stripe_invoice_item_id,
                              'external_item_id', v_last.external_item_id);
  end if;

  v_plan := public.billing_usage_day_plan(p_company, p_line, p_as_of);
  if v_plan is null or (v_plan->>'usage_date')::date <> p_day then
    raise exception 'billing_usage_record: % is not the next day % has to bill (that is %)',
      p_day, p_line, coalesce(v_plan->>'usage_date', 'nothing') using errcode = '22023';
  end if;
  if p_status <> (v_plan->>'status') then
    raise exception 'billing_usage_record: % on % is %, not %',
      p_line, p_day, v_plan->>'status', p_status using errcode = '22023';
  end if;

  v_micros  := (v_plan->>'micros')::bigint;
  v_carried := (v_plan->>'carried_micros')::bigint;
  v_cents   := (v_plan->>'cents')::bigint;

  insert into public.billing_usage_postings
    (company_entity_id, usage_date, line, micros, carried_micros, cents,
     remainder_micros, status, stripe_invoice_item_id, external_item_id,
     stripe_customer_id, note)
  values (p_company, p_day, p_line, v_micros, v_carried, v_cents,
          (v_plan->>'remainder_micros')::bigint, p_status,
          case when v_source = 'stripe'  then p_invoice_item end,
          case when v_source <> 'stripe' then p_invoice_item end,
          v_sub.stripe_customer_id, p_note)
  on conflict (company_entity_id, usage_date, line) do nothing;

  v_written := found;
  delete from public.billing_usage_attempts
   where company_entity_id = p_company and usage_date = p_day and line = p_line;

  select * into v_last from public.billing_usage_postings
   where company_entity_id = p_company and usage_date = p_day and line = p_line;

  return jsonb_build_object('recorded', v_written, 'repeated', not v_written,
                            'cents', v_last.cents, 'status', v_last.status,
                            'stripe_invoice_item_id', v_last.stripe_invoice_item_id,
                            'external_item_id', v_last.external_item_id);
end $$;
comment on function public.billing_usage_record(uuid, date, text, text, text, text, timestamptz) is
  'Write down one workspace-day-line: the day, the amounts and the status all '
  'come from billing_usage_day_plan(), so a caller that claimed the wrong figure '
  'or the wrong day is refused rather than believed. The id the caller supplies '
  'lands in stripe_invoice_item_id on the stripe rail and in external_item_id on '
  'the shopify rail. Replay is a no-op and says so. 20261130043000; two rails '
  '20261203030000.';
revoke all on function public.billing_usage_record(uuid, date, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.billing_usage_record(uuid, date, text, text, text, text, timestamptz)
  to service_role;

-- 6 ── The rail, on the platform admin's Companies tab ──────────────────────
drop function if exists public.platform_list_companies();

create function public.platform_list_companies()
returns table(
  entity_id uuid,
  title text,
  entity_key text,
  created_at timestamptz,
  member_count bigint,
  active_member_count bigint,
  owner_admin_count bigint,
  business_timezone text,
  default_currency text,
  subscription_status text,
  plan_key text,
  last_sync_at timestamptz,
  gate_has_row boolean,
  gate_required boolean,
  gate_trial_ends_at timestamptz,
  gate_note text,
  -- Appended 20261203030000, so every earlier column keeps its position.
  gate_source text,
  shopify_subscription_status text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized';
  end if;

  return query
  select e.id,
         e.title,
         e.entity_key,
         e.created_at,
         (select count(*) from public.entity_memberships em where em.entity_id = e.id),
         (select count(*) from public.entity_memberships em
            join public.profiles pr on pr.id = em.user_id
           where em.entity_id = e.id and coalesce(pr.is_active, true)),
         (select count(*) from public.entity_memberships em
           where em.entity_id = e.id and em.role = 'owner_admin'),
         cs.business_timezone,
         cs.default_currency,
         bs.status,
         bs.plan_key,
         (select max(sj.finished_at) from public.sync_jobs sj
           where sj.company_entity_id = e.id and sj.status = 'success'),
         (g.company_entity_id is not null),
         g.billing_required,
         g.trial_ends_at,
         g.note,
         coalesce(g.billing_source, 'stripe'),
         sh.status
    from public.entities e
    left join public.company_settings cs on cs.company_entity_id = e.id
    left join public.billing_subscriptions bs on bs.company_entity_id = e.id
    left join public.billing_company_gate g on g.company_entity_id = e.id
    left join public.shopify_app_subscriptions sh on sh.company_entity_id = e.id
   where e.entity_type = 'company'
   order by e.created_at desc nulls last, e.title asc;
end;
$function$;

comment on function public.platform_list_companies() is
  'Platform admin only: every tenant on this project, with its membership '
  'counts, settings, subscription, last successful sync, PAY GATE state and '
  'BILLING RAIL (gate_source / shopify_subscription_status, appended '
  '20261203030000). Read-only -- the gate and the rail are written by '
  'billing_set_company_gate(). 20260920120000.';

revoke all on function public.platform_list_companies() from public, anon;
grant execute on function public.platform_list_companies() to authenticated;

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();
