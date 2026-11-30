-- Usage billed monthly on the card (Blake, 2026-11-29: "auto charge on Ai
-- usage amount monthly").
--
-- WHAT THIS DOES NOT CHANGE. Usage is already priced and recorded on every
-- AI operation by 20261001120000: a reservation is opened, settled, and
-- carries `computed_charge_micros` in CUSTOMER micros (the provider's cost at
-- the configured multiplier). 1,019 operations have been metered that way with
-- nothing charged, because `ai_billing_settings.mode` is 'shadow'. Shadow is
-- exactly right for postpaid -- price and record, hold nothing -- so the mode
-- stays as it is and none of the credit machinery is touched. 'enforce' remains
-- what it always was: the PREPAID path, holds against a balance, unused (0
-- ledger rows, 0 accounts, 0 grants ever).
--
-- WHAT IT ADDS. One switch per workspace, and a daily record of what was put on
-- the card. Each night, for each workspace that is switched on, the oldest day
-- of usage that has not been billed yet is added to that workspace's open
-- Stripe invoice as a line, so it rides the next monthly charge instead of
-- becoming a separate hit. Two lines, kept apart because Blake asked for
-- Affiliate Studio to read as one thing: 'ai' and 'affiliate_studio'.
--
-- THREE PROPERTIES WORTH THE SCHEMA THEY COST.
--
-- 1. A DAY CANNOT BE BILLED TWICE. (company, usage_date, line) is the primary
--    key, and the recording insert is `on conflict do nothing`. A retried night,
--    a double-invoked function and a replayed workflow all land on the same row.
--    The posting call also sends Stripe its own idempotency key, so even the
--    half-second between "Stripe accepted" and "we wrote it down" cannot double
--    charge.
--
-- 2. NOT ONE MICRO IS LOST OR INVENTED. Money is metered in micros and billed
--    in cents, so most days do not divide. Each row therefore carries what came
--    in (`micros`), what was carried in from the day before (`carried_micros`),
--    what was billed (`cents`) and what carries on (`remainder_micros`) -- and a
--    CHECK holds `micros + carried = cents * 10000 + remainder`. The invariant is
--    in the schema rather than in the code that writes it, so no later caller can
--    quietly round money away.
--
-- 3. ONLY CLOSED DAYS ARE BILLED. A day is eligible once it is over in the
--    workspace's own timezone. That makes the set a night reads immutable, which
--    is what lets the database recompute the same figures when the posting is
--    recorded rather than trusting them back from the caller.
--
-- THE CEILING. A workspace can set a monthly ceiling. Over it, a day is recorded
-- 'held' and its whole amount carries forward -- charges WAIT, they are never
-- forgiven, and they flow again when the ceiling rises or the period turns. That
-- is deliberate: a ceiling is there so nobody is surprised by a large bill, not
-- so usage becomes free. It is a different thing from Affiliate Studio's own
-- monthly cap (20261125040000), which stops the WORK from happening; this one
-- only paces the BILL.

-- 1 ── The switch, and the ceiling ───────────────────────────────────────────
create table if not exists public.billing_usage_settings (
  company_entity_id      uuid primary key references public.entities(id) on delete cascade,
  enabled                boolean not null default false,
  monthly_ceiling_micros bigint check (monthly_ceiling_micros is null or monthly_ceiling_micros > 0),
  updated_by             uuid,
  updated_at             timestamptz not null default now(),
  note                   text
);

comment on table public.billing_usage_settings is
  'Per workspace: whether metered AI usage is added to its Stripe invoice each '
  'night, and an optional monthly ceiling. No row means not switched on. The '
  'ceiling paces the bill (a day over it is held and carries forward); it never '
  'forgives usage, and it does not stop the work -- Affiliate Studio''s own cap '
  'does that.';

-- 2 ── What was billed, one row per workspace per day per line ───────────────
create table if not exists public.billing_usage_postings (
  company_entity_id      uuid not null references public.entities(id) on delete cascade,
  usage_date             date not null,
  line                   text not null check (line in ('ai','affiliate_studio')),
  micros                 bigint not null check (micros >= 0),
  carried_micros         bigint not null default 0 check (carried_micros >= 0),
  cents                  bigint not null default 0 check (cents >= 0),
  remainder_micros       bigint not null default 0 check (remainder_micros >= 0),
  status                 text not null check (status in ('posted','nothing_to_post','held')),
  stripe_invoice_item_id text,
  stripe_customer_id     text,
  note                   text,
  posted_at              timestamptz not null default now(),
  primary key (company_entity_id, usage_date, line),
  -- Every micro is either billed or carried. In the schema on purpose: this is
  -- the one thing a later caller must not be able to get wrong.
  constraint billing_usage_nothing_lost
    check (micros + carried_micros = cents * 10000 + remainder_micros),
  -- A day that billed something carries less than a cent. A HELD day is the
  -- exception: its whole amount carries, which is what "waits" means.
  constraint billing_usage_remainder_bounded
    check (status = 'held' or remainder_micros < 10000),
  constraint billing_usage_posted_has_item
    check (status <> 'posted' or stripe_invoice_item_id is not null),
  constraint billing_usage_only_posted_charges
    check (status = 'posted' or cents = 0)
);

create index if not exists billing_usage_postings_company_idx
  on public.billing_usage_postings (company_entity_id, usage_date desc);

comment on table public.billing_usage_postings is
  'One row per workspace per day per line: what usage came in, what carried, '
  'what was added to the Stripe invoice, and what carries on. The primary key '
  'is the idempotency key -- a retried or replayed night cannot bill a day '
  'twice. Append-only in practice: the recording insert never updates.';

-- 2b ── An attempt that reached Stripe, written down BEFORE it did ───────────
-- The one thing that cannot be worked out after the fact: whether a run got as
-- far as Stripe. The night writes a row here before it creates anything, and
-- billing_usage_record deletes it in the same transaction as the posting. So
-- "there is a row here and none in billing_usage_postings" is durable evidence
-- that Stripe may be holding an item nobody wrote down -- and `first_attempt_at`
-- says exactly how far back to look for it.
--
-- Guessing instead does not work in either direction, and both ways were tried:
-- a scan reaching back to the usage day cannot finish for a workspace catching
-- up months of usage (so the oldest day is refused every night and billing never
-- advances), while a scan reaching back a fixed number of days ages the orphan
-- out and creates a SECOND item once a database fault or an outage outlasts the
-- window. This row is the evidence neither heuristic had.
create table if not exists public.billing_usage_attempts (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  usage_date        date not null,
  line              text not null check (line in ('ai','affiliate_studio')),
  first_attempt_at  timestamptz not null default now(),
  last_attempt_at   timestamptz not null default now(),
  attempts          integer not null default 1 check (attempts > 0),
  cents             bigint,
  primary key (company_entity_id, usage_date, line)
);

comment on table public.billing_usage_attempts is
  'A day this night is about to send to Stripe, written down before it is sent '
  'and deleted when the posting is recorded. A row left here means Stripe may '
  'hold an invoice item that SILO never recorded; first_attempt_at bounds the '
  'search for it. Never a record of what was billed -- that is '
  'billing_usage_postings.';

-- 3 ── Row level security: readable by the workspace, written by nobody ──────
alter table public.billing_usage_settings  enable row level security;
alter table public.billing_usage_postings  enable row level security;
alter table public.billing_usage_attempts  enable row level security;

drop policy if exists billing_usage_settings_read on public.billing_usage_settings;
create policy billing_usage_settings_read on public.billing_usage_settings
  for select using (company_entity_id = public.active_company_id());

drop policy if exists billing_usage_postings_read on public.billing_usage_postings;
create policy billing_usage_postings_read on public.billing_usage_postings
  for select using (company_entity_id = public.active_company_id());

-- No insert, update or delete policy anywhere: every write goes through the
-- definer functions below, so there is one place that decides what is billed.
revoke all on public.billing_usage_settings from anon;
revoke all on public.billing_usage_postings from anon;
-- The attempts table has NO policy and NO grant for either browser role: it is
-- the night's own scratch record of what it is in the middle of, and a client
-- that could read it learns nothing and a client that could write it could make
-- the night skip a scan or scan the wrong window.
revoke all on public.billing_usage_attempts from anon, authenticated;
grant select on public.billing_usage_settings to authenticated;
grant select on public.billing_usage_postings to authenticated;
grant select, insert, update, delete on public.billing_usage_attempts to service_role;

-- 4 ── The figure ───────────────────────────────────────────────────────────
-- Settled, succeeded operations for one day in the workspace's own timezone,
-- in customer micros, split into the two lines. Unpriced operations count 0,
-- because there is nothing to bill for them.
create or replace function public.billing_usage_day_micros(
  p_company uuid, p_day date, p_line text)
returns bigint language sql stable security definer set search_path to 'public' as $$
  with tz as (
    select coalesce(public.silo_company_timezone(p_company), 'UTC') as zone
  ), bounds as (
    select (p_day::timestamp at time zone zone) as starts_at,
           ((p_day + 1)::timestamp at time zone zone) as ends_at
      from tz
  )
  select coalesce(sum(
           case when x.enforced then x.charged_micros
                else coalesce(x.computed_charge_micros, 0) end), 0)::bigint
    from public.ai_credit_reservations x, bounds b
   where x.company_entity_id = p_company
     and x.status = 'settled' and x.outcome = 'succeeded'
     and x.settled_at >= b.starts_at and x.settled_at < b.ends_at
     and (case when x.feature = 'affiliate_research' then 'affiliate_studio' else 'ai' end) = p_line
$$;

revoke all on function public.billing_usage_day_micros(uuid, date, text) from public, anon, authenticated;
grant execute on function public.billing_usage_day_micros(uuid, date, text) to service_role;

-- 5 ── Which day a line bills next ──────────────────────────────────────────
-- One definition, used both by the night's list and by the recorder that
-- enforces it, so "the next day due" cannot mean two things. It is the oldest
-- day, over in the workspace's timezone, that is after everything already
-- billed AND either has usage or has a carry waiting. Days with neither are
-- skipped rather than written down: there is nothing to carry across an empty
-- day, so jumping it changes no figure and leaves the table meaning what it
-- says. Null when the line is up to date.
create or replace function public.billing_usage_next_day(
  p_company uuid, p_line text, p_as_of timestamptz default now())
returns date language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_zone  text := coalesce(public.silo_company_timezone(p_company), 'UTC');
  v_today date := (p_as_of at time zone v_zone)::date;
  v_last  public.billing_usage_postings;
  v_from  date;
  v_day   date;
begin
  select * into v_last from public.billing_usage_postings
   where company_entity_id = p_company and line = p_line
   order by usage_date desc limit 1;

  v_from := case when found then v_last.usage_date + 1 else '-infinity'::date end;

  -- A carry worth a cent or more can be billed on its own, so it goes on the
  -- very next day whether or not anything was used -- that is how an amount a
  -- ceiling held gets out once the ceiling rises, with no new usage needed. A
  -- carry under a cent has nothing to bill yet, so it simply rides the next day
  -- that does have usage; writing a row for each empty day in between would
  -- change no figure and say nothing.
  if found and v_last.remainder_micros >= 10000 then
    return case when v_from < v_today then v_from else null end;
  end if;

  select min((x.settled_at at time zone v_zone)::date) into v_day
    from public.ai_credit_reservations x
   where x.company_entity_id = p_company
     and x.status = 'settled' and x.outcome = 'succeeded'
     and (case when x.feature = 'affiliate_research' then 'affiliate_studio' else 'ai' end) = p_line
     and (x.settled_at at time zone v_zone)::date >= v_from
     and (x.settled_at at time zone v_zone)::date < v_today;

  return v_day;
end $$;

revoke all on function public.billing_usage_next_day(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.billing_usage_next_day(uuid, text, timestamptz) to service_role;

-- 6 ── ONE place where money is worked out ───────────────────────────────────
-- Everything about a day: which day it is, what came in, what carried, what to
-- charge, what carries on, and whether a ceiling holds it. Null when the line
-- has nothing to do.
--
-- Both halves call this -- the night's list, and the recorder that writes the
-- answer down. That is the point: if the recorder had its own copy, the STATUS
-- would be a decision its caller makes, and a caller that said 'posted' about a
-- day the ceiling holds would charge it anyway. There is no second copy to
-- disagree with.
create or replace function public.billing_usage_day_plan(
  p_company uuid, p_line text, p_as_of timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_set     public.billing_usage_settings;
  v_sub     public.billing_subscriptions;
  v_last    public.billing_usage_postings;
  v_day     date;
  v_micros  bigint;
  v_carried bigint := 0;
  v_total   bigint;
  v_cents   bigint;
  v_billed  bigint;
  v_status  text;
begin
  v_day := public.billing_usage_next_day(p_company, p_line, p_as_of);
  if v_day is null then return null; end if;

  select * into v_set from public.billing_usage_settings where company_entity_id = p_company;
  select * into v_sub from public.billing_subscriptions where company_entity_id = p_company;

  select * into v_last from public.billing_usage_postings
   where company_entity_id = p_company and line = p_line
   order by usage_date desc limit 1;
  if found then v_carried := v_last.remainder_micros; end if;

  v_micros := public.billing_usage_day_micros(p_company, v_day, p_line);
  v_total  := v_micros + v_carried;
  v_cents  := v_total / 10000;

  if v_cents <= 0 then
    v_status := 'nothing_to_post';
  elsif v_set.monthly_ceiling_micros is null then
    v_status := 'posted';
  else
    -- The ceiling is read against this Stripe period, which is the window the
    -- bill itself covers.
    select coalesce(sum(p.cents), 0) * 10000 into v_billed
      from public.billing_usage_postings p
     where p.company_entity_id = p_company and p.status = 'posted'
       and (v_sub.current_period_start is null or p.posted_at >= v_sub.current_period_start);
    if v_billed + v_cents * 10000 > v_set.monthly_ceiling_micros then
      v_status := 'held';
      v_cents  := 0;
    else
      v_status := 'posted';
    end if;
  end if;

  return jsonb_build_object(
    'line', p_line, 'usage_date', v_day, 'micros', v_micros, 'carried_micros', v_carried,
    'cents', v_cents, 'remainder_micros', v_total - v_cents * 10000, 'status', v_status);
end $$;

revoke all on function public.billing_usage_day_plan(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.billing_usage_day_plan(uuid, text, timestamptz) to service_role;

-- 7 ── The night's list ──────────────────────────────────────────────────────
-- One entry per line, or an empty array when the workspace is up to date, each
-- straight from billing_usage_day_plan() with the Stripe facts a create needs
-- alongside. The caller gets `cents` to post and nothing else to decide.
create or replace function public.billing_usage_next_due(
  p_company uuid, p_as_of timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_zone     text := coalesce(public.silo_company_timezone(p_company), 'UTC');
  v_today    date := (p_as_of at time zone v_zone)::date;
  v_sub      public.billing_subscriptions;
  v_set      public.billing_usage_settings;
  v_out      jsonb := '[]'::jsonb;
  v_line     text;
  v_plan     jsonb;
begin
  select * into v_set from public.billing_usage_settings where company_entity_id = p_company;
  if not found or not v_set.enabled then
    return jsonb_build_object('company', p_company, 'eligible', false,
                              'reason', 'not_switched_on', 'due', '[]'::jsonb);
  end if;

  -- A workspace with no live subscription has no invoice to add a line to.
  -- 'trialing' counts: usage during a trial belongs on the first real invoice.
  select * into v_sub from public.billing_subscriptions where company_entity_id = p_company;
  if not found or v_sub.stripe_customer_id is null
     or coalesce(v_sub.status, '') not in ('active','trialing','past_due') then
    return jsonb_build_object('company', p_company, 'eligible', false,
                              'reason', 'no_live_subscription', 'due', '[]'::jsonb);
  end if;

  foreach v_line in array array['ai','affiliate_studio'] loop
    v_plan := public.billing_usage_day_plan(p_company, v_line, p_as_of);
    if v_plan is null then continue; end if;     -- up to date, or today is still running
    v_out := v_out || (v_plan || jsonb_build_object(
      'period_start', v_sub.current_period_start,
      'period_end', v_sub.current_period_end,
      'currency', coalesce(v_sub.currency, 'usd')));
  end loop;

  return jsonb_build_object(
    'company', p_company, 'eligible', true,
    'stripe_customer_id', v_sub.stripe_customer_id,
    'timezone', v_zone, 'today', v_today, 'due', v_out);
end $$;

revoke all on function public.billing_usage_next_due(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.billing_usage_next_due(uuid, timestamptz) to service_role;

-- 7b ── The attempt record: read before Stripe, written before Stripe ────────
-- Two calls, both service-role only. `seen` answers "did a run already get as
-- far as Stripe for this day, and when did it first try" -- null in every
-- ordinary night, which is what keeps the Stripe scan off the normal path
-- entirely. `note` writes that row down, and must succeed BEFORE anything is
-- created: a create with no row behind it is an item nothing can find again.
create or replace function public.billing_usage_attempt_seen(
  p_company uuid, p_day date, p_line text)
returns timestamptz language sql security definer set search_path to 'public' as $$
  select first_attempt_at from public.billing_usage_attempts
   where company_entity_id = p_company and usage_date = p_day and line = p_line;
$$;

-- `p_at` exists so a test can hold two different clocks over one retry; in
-- production it is always now(). It sets the row's timestamps on the FIRST
-- attempt only, which is the one that matters: a later call can never move
-- first_attempt_at, whatever it passes.
create or replace function public.billing_usage_attempt_note(
  p_company uuid, p_day date, p_line text, p_cents bigint default null,
  p_at timestamptz default now())
returns timestamptz language plpgsql security definer set search_path to 'public' as $$
declare v_at timestamptz;
begin
  if p_line not in ('ai','affiliate_studio') then
    raise exception 'billing_usage_attempt_note: unknown line %', p_line
      using errcode = '22023';
  end if;
  insert into public.billing_usage_attempts
    (company_entity_id, usage_date, line, cents, first_attempt_at, last_attempt_at)
  values (p_company, p_day, p_line, p_cents, p_at, p_at)
  on conflict (company_entity_id, usage_date, line) do update
    -- first_attempt_at is NEVER moved: it is the far edge of the search, and
    -- moving it forward on each retry is exactly how an orphan would age out.
    set attempts        = billing_usage_attempts.attempts + 1,
        last_attempt_at = excluded.last_attempt_at,
        cents           = excluded.cents
  returning first_attempt_at into v_at;
  return v_at;
end $$;

revoke all on function public.billing_usage_attempt_seen(uuid, date, text)
  from public, anon, authenticated;
revoke all on function public.billing_usage_attempt_note(uuid, date, text, bigint, timestamptz)
  from public, anon, authenticated;
grant execute on function public.billing_usage_attempt_seen(uuid, date, text)
  to service_role;
grant execute on function public.billing_usage_attempt_note(uuid, date, text, bigint, timestamptz)
  to service_role;

-- 8 ── Writing down what happened ────────────────────────────────────────────
-- The caller supplies the Stripe invoice-item id and NOTHING ELSE that matters.
-- The day, the amounts and the status all come from billing_usage_day_plan(),
-- the same answer the caller was given; `p_status` is only checked against it,
-- so a caller that claimed 'posted' about a day the ceiling holds, or named a
-- day out of turn, is refused rather than believed. `on conflict do nothing`
-- makes a replay a no-op rather than a rewrite, and the answer says which.
create or replace function public.billing_usage_record(
  p_company uuid, p_day date, p_line text, p_status text,
  p_invoice_item text default null, p_note text default null,
  p_as_of timestamptz default now())
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_zone    text := coalesce(public.silo_company_timezone(p_company), 'UTC');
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
  -- A day still running is never the next day due (billing_usage_next_day
  -- stops before today), but say so plainly rather than as an ordering error:
  -- it is the mistake a new caller actually makes.
  if p_day >= (p_as_of at time zone v_zone)::date then
    raise exception 'billing_usage_record: % is not over yet', p_day using errcode = '22023';
  end if;
  if p_status = 'posted' and p_invoice_item is null then
    raise exception 'billing_usage_record: a posted day needs its Stripe invoice item'
      using errcode = '22023';
  end if;

  select * into v_sub from public.billing_subscriptions where company_entity_id = p_company;

  -- A day already written down is the replay the primary key exists for: the
  -- row that is there stands, and the answer says so. Checked before the
  -- ordering rules below, so a retry is never an error, whenever it arrives.
  select * into v_last from public.billing_usage_postings
   where company_entity_id = p_company and usage_date = p_day and line = p_line;
  if found then
    -- The day is written down, so any attempt row for it is spent.
    delete from public.billing_usage_attempts
     where company_entity_id = p_company and usage_date = p_day and line = p_line;
    return jsonb_build_object('recorded', false, 'repeated', true,
                              'cents', v_last.cents, 'status', v_last.status,
                              'stripe_invoice_item_id', v_last.stripe_invoice_item_id);
  end if;

  -- The plan for this line, from the one place money is worked out. It carries
  -- the day as well, so an out-of-order record is refused by the same check:
  -- days go in order because each carry is the day before's remainder, and a
  -- day written down out of turn is a day skipped for good -- the night walks
  -- forward from the last row and never looks behind it again.
  v_plan := public.billing_usage_day_plan(p_company, p_line, p_as_of);
  if v_plan is null or (v_plan->>'usage_date')::date <> p_day then
    raise exception 'billing_usage_record: % is not the next day % has to bill (that is %)',
      p_day, p_line, coalesce(v_plan->>'usage_date', 'nothing') using errcode = '22023';
  end if;
  -- The status is the database's, not the caller's. A caller that said 'posted'
  -- about a day the ceiling holds would charge for it.
  if p_status <> (v_plan->>'status') then
    raise exception 'billing_usage_record: % on % is %, not %',
      p_line, p_day, v_plan->>'status', p_status using errcode = '22023';
  end if;

  v_micros  := (v_plan->>'micros')::bigint;
  v_carried := (v_plan->>'carried_micros')::bigint;
  v_cents   := (v_plan->>'cents')::bigint;

  insert into public.billing_usage_postings
    (company_entity_id, usage_date, line, micros, carried_micros, cents,
     remainder_micros, status, stripe_invoice_item_id, stripe_customer_id, note)
  values (p_company, p_day, p_line, v_micros, v_carried, v_cents,
          (v_plan->>'remainder_micros')::bigint, p_status, p_invoice_item,
          v_sub.stripe_customer_id, p_note)
  on conflict (company_entity_id, usage_date, line) do nothing;

  v_written := found;
  -- Same transaction as the posting: the attempt row and the posting row are
  -- never both present and never both absent after a run that got this far.
  delete from public.billing_usage_attempts
   where company_entity_id = p_company and usage_date = p_day and line = p_line;

  select * into v_last from public.billing_usage_postings
   where company_entity_id = p_company and usage_date = p_day and line = p_line;

  return jsonb_build_object('recorded', v_written, 'repeated', not v_written,
                            'cents', v_last.cents, 'status', v_last.status,
                            'stripe_invoice_item_id', v_last.stripe_invoice_item_id);
end $$;

revoke all on function public.billing_usage_record(uuid, date, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.billing_usage_record(uuid, date, text, text, text, text, timestamptz)
  to service_role;

-- 9 ── The workspaces a night should visit ───────────────────────────────────
create or replace function public.billing_usage_companies()
returns setof uuid language sql stable security definer set search_path to 'public' as $$
  select s.company_entity_id
    from public.billing_usage_settings s
    join public.billing_subscriptions b on b.company_entity_id = s.company_entity_id
   where s.enabled
     and b.stripe_customer_id is not null
     and coalesce(b.status, '') in ('active','trialing','past_due')
   order by s.company_entity_id
$$;

revoke all on function public.billing_usage_companies() from public, anon, authenticated;
grant execute on function public.billing_usage_companies() to service_role;

-- 10 ── What the Billing tab shows ────────────────────────────────────────────
-- This Stripe period: what has been added to the invoice per line, what is
-- metered but not billed yet (today included), and whether anything is waiting
-- on the ceiling. Customer dollars only -- the provider's cost is never shown.
create or replace function public.billing_usage_summary()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_co    uuid := public.active_company_id();
  v_sub   public.billing_subscriptions;
  v_set   public.billing_usage_settings;
  v_start timestamptz;
begin
  if v_co is null then return jsonb_build_object('ok', false, 'reason', 'no_company'); end if;
  select * into v_sub from public.billing_subscriptions where company_entity_id = v_co;
  select * into v_set from public.billing_usage_settings where company_entity_id = v_co;
  v_start := coalesce(v_sub.current_period_start, date_trunc('month', now()));

  return jsonb_build_object(
    'ok', true,
    'enabled', coalesce(v_set.enabled, false),
    'can_edit', coalesce(public.is_owner_admin_of_active_company(), false),
    'monthly_ceiling_micros', v_set.monthly_ceiling_micros,
    'period_start', v_sub.current_period_start,
    'period_end', v_sub.current_period_end,
    'billed_cents', (
      select coalesce(jsonb_object_agg(line, cents), '{}'::jsonb) from (
        select p.line, sum(p.cents) as cents
          from public.billing_usage_postings p
         where p.company_entity_id = v_co and p.status = 'posted' and p.posted_at >= v_start
         group by p.line) q),
    'held_micros', (
      select coalesce(sum(p.remainder_micros), 0)
        from public.billing_usage_postings p
       where p.company_entity_id = v_co and p.status = 'held'
         and p.usage_date = (select max(usage_date) from public.billing_usage_postings q
                              where q.company_entity_id = v_co and q.line = p.line)),
    -- Metered since the period began but not billed yet, per line: everything
    -- settled after the last day that line has a posting for, today included.
    'unbilled_micros', (
      with lines as (
        select 'ai' as line union all select 'affiliate_studio'
      ), cut as (
        select l.line,
               coalesce((select (max(p.usage_date) + 1)::timestamp
                                  at time zone coalesce(public.silo_company_timezone(v_co), 'UTC')
                           from public.billing_usage_postings p
                          where p.company_entity_id = v_co and p.line = l.line),
                        v_start) as from_at
          from lines l
      )
      select coalesce(jsonb_object_agg(c.line, (
        select coalesce(sum(
                 case when x.enforced then x.charged_micros
                      else coalesce(x.computed_charge_micros, 0) end), 0)
          from public.ai_credit_reservations x
         where x.company_entity_id = v_co
           and x.status = 'settled' and x.outcome = 'succeeded'
           and x.settled_at >= greatest(c.from_at, v_start)
           and (case when x.feature = 'affiliate_research'
                     then 'affiliate_studio' else 'ai' end) = c.line)), '{}'::jsonb)
        from cut c));
end $$;

revoke all on function public.billing_usage_summary() from public, anon;
grant execute on function public.billing_usage_summary() to authenticated;

-- 11 ── Turning it on, and the ceiling ───────────────────────────────────────
-- A workspace owner or admin switches their own workspace on, the same gate
-- Affiliate Studio's limits use. Dollars in, micros stored; blank means no
-- ceiling.
create or replace function public.billing_usage_set(
  p_enabled boolean, p_monthly_ceiling_usd numeric default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_co uuid := public.active_company_id();
begin
  if v_co is null then raise exception 'No active company.' using errcode = '42501'; end if;
  if not coalesce(public.is_owner_admin_of_active_company(), false) then
    raise exception 'Only a workspace owner or admin can change usage billing.'
      using errcode = '42501';
  end if;
  if p_monthly_ceiling_usd is not null
     and (p_monthly_ceiling_usd <= 0 or p_monthly_ceiling_usd > 1000000) then
    raise exception 'The monthly ceiling must be more than $0, or blank for none.'
      using errcode = '22023';
  end if;

  insert into public.billing_usage_settings as s
    (company_entity_id, enabled, monthly_ceiling_micros, updated_by, updated_at)
  values (v_co, coalesce(p_enabled, false),
          case when p_monthly_ceiling_usd is null then null
               else round(p_monthly_ceiling_usd * 1000000)::bigint end,
          auth.uid(), now())
  on conflict (company_entity_id) do update set
    enabled = excluded.enabled,
    monthly_ceiling_micros = excluded.monthly_ceiling_micros,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;

  return public.billing_usage_summary();
end $$;

revoke all on function public.billing_usage_set(boolean, numeric) from public, anon;
grant execute on function public.billing_usage_set(boolean, numeric) to authenticated;

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();
