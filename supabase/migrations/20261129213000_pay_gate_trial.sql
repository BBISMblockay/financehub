-- 20261129213000: the pay gate -- a seven-day trial, then the workspace is
-- locked to Billing until someone subscribes.
--
--   Blake 2026-11-29: "We want 7 day trial then monthly auto billing and auto
--   charge on Ai usage amount monthly. I'd want to be showing banner or pop up
--   regarding people trial being up to ensure free on boarding"
--   "After 7 day trial can lock ui to then lock to billing on new clients
--   going forward."
--
-- Until now `billing_subscriptions_v.is_entitled` was a display fact and
-- nothing in SILO gated on it. This migration is the gate's DECISION, in one
-- function, read by the chrome. The lock itself is UI; RLS is unchanged and
-- stays the security boundary, because a pay wall is a commercial rule, not a
-- permission -- a locked tenant's own data is still theirs.
--
-- Four things, in order:
--   1. billing_gate_defaults -- trial length and whether NEW workspaces are
--      gated at all. Data, not code: the "7" is a row, so changing it, or
--      turning the gate off for new signups, never needs a deploy.
--   2. billing_company_gate -- one row per company: is billing required of it,
--      and when does its trial end. No row at all = not gated, which is why
--      the eighteen companies that already exist are untouched by this file.
--      That is also the "new clients going forward" rule, held in data rather
--      than as a date or a company list in code.
--   3. A trigger on `entities` that gives every NEW company its trial window.
--      On the table rather than inside redeem_platform_invite(), so a second
--      creation path cannot be born ungated by being written later.
--   4. billing_entitlement() -- the ONE answer to "what should this workspace
--      see", for every role, including a member who cannot read
--      billing_subscriptions at all.
--
-- What deliberately does NOT lock:
--   * past_due. Stripe is still retrying a failed renewal and its own dunning
--     is better at this than a wall would be; the state says payment_issue and
--     the chrome shows a banner. `unpaid`, `canceled` and `incomplete_expired`
--     are Stripe giving up, and those lock.
--   * A company with no gate row (every existing tenant).
--   * The Billing page itself, or the workspace picker -- the UI decides that,
--     since a lock that hides the way to pay is just a lost customer.
--
-- Idempotent. Grants no new read of anything a role could not already see,
-- except its own company's trial dates.

-- 1 ── Defaults ──────────────────────────────────────────────────────────
create table if not exists public.billing_gate_defaults (
  id              boolean primary key default true check (id),
  trial_days      integer not null default 7 check (trial_days between 0 and 365),
  gate_new_companies boolean not null default true,
  updated_by      uuid,
  updated_at      timestamptz not null default now()
);
comment on table public.billing_gate_defaults is
  'Singleton. How a NEW company is gated: trial_days is the length of its free trial, gate_new_companies turns the gate off for new signups entirely. Read by billing_gate_for_new_company(); existing companies are not affected by a change here, since their window is already stored. Service role / platform admin only. 20261129213000.';

insert into public.billing_gate_defaults (id) values (true) on conflict (id) do nothing;

alter table public.billing_gate_defaults enable row level security;
revoke all on public.billing_gate_defaults from anon, authenticated;

-- 2 ── Per-company gate ──────────────────────────────────────────────────
create table if not exists public.billing_company_gate (
  company_entity_id uuid primary key references public.entities(id) on delete cascade,
  billing_required  boolean not null default true,
  trial_started_at  timestamptz not null default now(),
  -- Null = required to pay with no trial left to run (an expired window is
  -- just a past timestamp; null is "there was never one").
  trial_ends_at     timestamptz,
  note              text,
  updated_by        uuid,
  updated_at        timestamptz not null default now(),
  constraint billing_company_gate_window
    check (trial_ends_at is null or trial_ends_at >= trial_started_at)
);
comment on table public.billing_company_gate is
  'One row per company: whether SILO requires payment of it, and when its free trial ends. NO ROW means not gated -- that is how every company created before the gate existed stays open, with no date or company list in code. Written by the entities trigger for new companies and by billing_set_company_gate() (platform admin); never by a client. 20261129213000.';
comment on column public.billing_company_gate.billing_required is
  'False exempts the company from the pay gate for good (a partner, an internal workspace, a deal). The trial dates are kept either way so turning it back on does not restart the clock.';

alter table public.billing_company_gate enable row level security;
drop policy if exists billing_company_gate_select on public.billing_company_gate;
-- Every role in the company, not just admins: a member has to be told why the
-- page they opened is locked, and billing_subscriptions is admin-only.
create policy billing_company_gate_select on public.billing_company_gate
  for select to authenticated using (company_entity_id = public.active_company_id());
revoke all on public.billing_company_gate from anon, authenticated;
grant select on public.billing_company_gate to authenticated;

create or replace function public.billing_company_gate_touch()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_billing_company_gate_touch on public.billing_company_gate;
create trigger trg_billing_company_gate_touch before update on public.billing_company_gate
  for each row execute function public.billing_company_gate_touch();

-- 3 ── Every new company gets a trial ────────────────────────────────────
-- Definer: the insert happens as whoever founded the company, and the table
-- has no insert policy by design.
create or replace function public.billing_gate_for_new_company()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  d public.billing_gate_defaults;
begin
  if new.entity_type is distinct from 'company' then
    return new;
  end if;
  select * into d from public.billing_gate_defaults where id;
  if not found or not d.gate_new_companies then
    return new;
  end if;
  insert into public.billing_company_gate
    (company_entity_id, billing_required, trial_started_at, trial_ends_at)
  values
    (new.id, true, now(), now() + make_interval(days => d.trial_days))
  on conflict (company_entity_id) do nothing;
  return new;
exception when others then
  -- A workspace that cannot be created is worse than one created ungated: the
  -- founder is mid-signup and has no way round it. The miss is visible --
  -- billing_ungated_companies_v lists exactly this.
  raise warning 'billing_gate_for_new_company failed for %: %', new.id, sqlerrm;
  return new;
end $$;

drop trigger if exists trg_billing_gate_for_new_company on public.entities;
create trigger trg_billing_gate_for_new_company after insert on public.entities
  for each row execute function public.billing_gate_for_new_company();

-- Which companies the gate does not cover, for the platform admin who needs
-- to know whether a trigger miss left somebody open. Platform admin only.
drop view if exists public.billing_ungated_companies_v;
create view public.billing_ungated_companies_v
with (security_invoker = true) as
  select e.id as company_entity_id, e.title, e.entity_key, e.created_at,
         (g.company_entity_id is not null) as has_gate_row,
         g.billing_required, g.trial_ends_at
    from public.entities e
    left join public.billing_company_gate g on g.company_entity_id = e.id
   where e.entity_type = 'company'
     and public.is_platform_admin()
     and (g.company_entity_id is null or not g.billing_required);
comment on view public.billing_ungated_companies_v is
  'Companies the pay gate does not cover: no gate row (created before the gate, or a trigger miss) or billing_required false. Platform admin only -- the where clause carries is_platform_admin() and the view is security_invoker, so a tenant admin reads nothing. 20261129213000.';
revoke all on public.billing_ungated_companies_v from anon, authenticated;
grant select on public.billing_ungated_companies_v to authenticated;

-- 4 ── The one entitlement answer ────────────────────────────────────────
-- Definer because the states it reports are derived from billing_subscriptions,
-- which only an admin may read, while the LOCK has to apply to every role.
-- It returns no money, no Stripe id and no plan price: just what the chrome
-- needs to draw a banner or a wall.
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
  v_status  text;
  v_issue   text;
  v_state   text;
  v_days    integer;
  v_ends    timestamptz;
begin
  -- No active company: the picker and the onboarding pages run without one,
  -- and a page that cannot name a company must not be walled.
  if v_co is null then
    return jsonb_build_object('state', 'unknown', 'locked', false, 'required', false);
  end if;

  select * into g from public.billing_company_gate where company_entity_id = v_co;
  select s.status, s.collection_issue into v_status, v_issue
    from public.billing_subscriptions s where s.company_entity_id = v_co;

  v_ends := g.trial_ends_at;
  if v_ends is not null then
    -- Days LEFT, rounded up: 20 hours remaining reads as "1 day left", never 0.
    v_days := greatest(0, ceil(extract(epoch from (v_ends - now())) / 86400.0)::integer);
  end if;

  if coalesce(v_status, '') in ('active', 'trialing') then
    v_state := 'subscribed';
  elsif g.company_entity_id is null or not g.billing_required then
    v_state := 'not_required';
  elsif coalesce(v_status, '') = 'past_due' then
    -- Paid once, a renewal is failing, Stripe is still retrying.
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
    'trial_ends_at', v_ends,
    'days_left', v_days,
    'subscription_status', v_status,
    'needs_attention', v_issue is not null,
    'as_of', now()
  );
end $$;
comment on function public.billing_entitlement() is
  'What the pay gate says about the ACTIVE company, for any role: state (subscribed / not_required / trialing / payment_issue / locked / unknown), locked, days_left, trial_ends_at. The single definition -- a page must not re-derive it. Definer, because the lock applies to members who cannot read billing_subscriptions; returns no amount, price or Stripe id. past_due does not lock: Stripe is still retrying. 20261129213000.';
revoke all on function public.billing_entitlement() from public, anon;
grant execute on function public.billing_entitlement() to authenticated;

-- The platform admin's one write path: exempt a workspace, extend a trial, or
-- bring a grandfathered company into the gate. is_platform_admin(), not
-- is_admin_user() -- a tenant admin must not lift their own pay wall.
create or replace function public.billing_set_company_gate(
  p_company       uuid,
  p_required      boolean,
  p_trial_ends_at timestamptz default null,
  p_note          text default null)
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

  insert into public.billing_company_gate
    (company_entity_id, billing_required, trial_started_at, trial_ends_at, note, updated_by)
  values
    (p_company, coalesce(p_required, true), now(), p_trial_ends_at, p_note, auth.uid())
  on conflict (company_entity_id) do update
    set billing_required = coalesce(p_required, true),
        -- trial_started_at is history and is never rewritten.
        trial_ends_at    = coalesce(p_trial_ends_at, billing_company_gate.trial_ends_at),
        note             = coalesce(p_note, billing_company_gate.note),
        updated_by       = auth.uid()
  returning * into v_row;

  return jsonb_build_object(
    'company_entity_id', v_row.company_entity_id,
    'billing_required', v_row.billing_required,
    'trial_ends_at', v_row.trial_ends_at);
end $$;
comment on function public.billing_set_company_gate(uuid, boolean, timestamptz, text) is
  'Platform admin only: set whether a company must pay and when its trial ends. The way a workspace is exempted, a trial extended, or a grandfathered company brought into the gate -- all as data, no deploy. trial_started_at is never rewritten. 20261129213000.';
revoke all on function public.billing_set_company_gate(uuid, boolean, timestamptz, text) from public, anon, authenticated;
grant execute on function public.billing_set_company_gate(uuid, boolean, timestamptz, text) to authenticated;

-- What stripe-billing reads to decide the Stripe trial end at checkout.
-- Service role only: it runs with the service key and has no active company.
create or replace function public.billing_trial_end_for_checkout(p_company uuid)
returns timestamptz
language sql
stable
security definer
set search_path to 'public'
as $$
  select g.trial_ends_at
    from public.billing_company_gate g
   where g.company_entity_id = p_company
     and g.billing_required
     and g.trial_ends_at > now()
$$;
comment on function public.billing_trial_end_for_checkout(uuid) is
  'The company''s remaining trial end, or null if it is exempt or the window has passed. stripe-billing passes it to Checkout as an ABSOLUTE trial_end, so subscribing on day 3 of 7 still bills on day 7 and waiting never buys extra free days. Service role only. 20261129213000.';
revoke all on function public.billing_trial_end_for_checkout(uuid) from public, anon, authenticated;

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();
