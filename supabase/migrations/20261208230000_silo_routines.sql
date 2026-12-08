-- ROUTINES, step A: a card a person already approved, raised again by the clock.
--
-- WHY THIS EXISTS
--
-- Blake, 2026-12-08: "just tryna get more out of automation ... Yeah but can't
-- cost user a fortune needs to be efficient." Measured on production the same
-- day: a question answered by the model costs a median of 49c because the
-- prompt in front of it is 68,852 cached tokens, while the 13 action runs and
-- 28 report sends of the last 30 days cost NOTHING -- no model is involved in
-- either. A routine is that free path on a timer, and it stays free by
-- construction rather than by care: nothing in this file calls a model, and
-- nothing in it can.
--
-- WHAT A ROUTINE IS, AND WHAT IT IS NOT
--
-- A routine is one row naming a capability, a connection, the arguments and
-- the record a CARD already carried, plus when to raise it again. Firing
-- raises that same card, `proposed`, attributed to the person whose routine it
-- is. A person still presses it, and `silo_action_approve` still decides who
-- may. So a routine adds no execution path: everything after the card is the
-- path that was already there and already reviewed.
--
-- `level` is therefore pinned to 'raise' by a CHECK. Anything that acts without
-- a press would be using the owner's stored credential while they are not
-- there, which the per-user-connections rule has never had a path for -- that
-- is a decision Blake has not made, so the column exists for the ladder to
-- grow into and the CHECK is what stops it arriving by accident.
--
-- WHY THE FIRING IS SQL AND NOT A FUNCTION DEPLOY
--
-- Raising a card reaches nothing outside the database: no vendor, no model, no
-- HTTP. `silo_cron_watchdog` is already a SQL-only cron job, so this follows
-- it -- `silo_routines_tick()` is the whole clock path. The authority is not
-- loosened by that: the gates the approve path uses are called here BY NAME,
-- about the routine's owner, which is the only way to ask the question when
-- there is no session to ask it of (`silo_action_authority_ok`, below).
--
-- THE FIVE THINGS THAT MAKE A FIRING SAFE
--
--   1. The slot is claimed before anything happens. next_run_at is advanced in
--      the same statement that reads it (compare-and-swap), exactly as report
--      delivery leases its slot, so a crash mid-firing cannot re-fire in a
--      loop and two overlapping ticks cannot both raise.
--   2. A card already waiting for the same thing stops the firing, and says
--      so. One open card per thing is the product rule and both unique indexes
--      enforce it anyway -- this is so the skip is a visible reason instead of
--      a unique-violation.
--   3. A record already holding the value it would be moved to is a skip, not
--      a card. A daily routine that raises an identical card every morning for
--      something nobody needs to do is the noise this is meant to remove.
--   4. Authority is re-asked at every firing, about the OWNER. Lost authority
--      pauses the routine with a reason rather than failing quietly forever.
--   5. raised / skipped / error are three outcomes, each with its reason, and
--      a raised run is the only one that carries a card (a CHECK, not a
--      convention). "It didn't happen" has to be answerable without a log.
--
-- Safe to run again: every statement is `if not exists` / `create or replace`,
-- and the one data statement is a job definition that upserts.

-- ---------------------------------------------------------------------------
-- 1. The authority question, asked about a named person
-- ---------------------------------------------------------------------------
-- silo_action_approve holds this CASE for the APPROVER, and it is deliberately
-- a CASE rather than a lookup: adding an authority is then a reviewed change in
-- one place, and an authority nobody recognises is REFUSED instead of waved
-- through. The clock needs the same question about the routine's owner before
-- raising a card they could not approve, so the CASE is lifted here and
-- approve's copy is left exactly as it is -- this PR does not rewrite the
-- approval path. `silo_routines_database.test.mjs` fails if the two lists of
-- authorities ever differ.
--
-- NULL means "SILO does not know how to check this", which every caller must
-- treat as no, never as yes.
create or replace function public.silo_action_authority_ok(
  p_user       uuid,
  p_company    uuid,
  p_capability text,
  p_target     uuid,
  p_connection uuid
) returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_cap public.silo_action_capabilities;
begin
  if p_user is null or p_company is null then return false; end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = p_capability;
  if v_cap.capability is null or v_cap.active is not true then return false; end if;

  -- A capability that names a SILO table must be given a record. The approve
  -- path refuses the same shape.
  if v_cap.target_table is not null and p_target is null then return false; end if;

  return case v_cap.authority
           when 'po_status'            then public.silo_api_may_set_po_status(p_user, p_company, p_target)
           when 'task_edit'            then public.silo_action_may_create_tracker_issue(p_user, p_company, p_target)
           when 'payment_request_edit' then public.silo_action_may_edit_payment_request(p_user, p_company, p_target)
           when 'connection_write'     then public.silo_action_may_call_connection_tool(p_user, p_company, p_connection)
           when 'local_only'           then true
           else null
         end;
end;
$$;

comment on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid) is
  'Whether a NAMED person may act on a capability in a named workspace: the same CASE silo_action_approve checks against the approver, asked about a user because the clock has no session. NULL means the authority is unrecognised, which every caller treats as no. 20261208230000.';

-- SERVER ONLY. It is a definer probe that takes any user, company and record
-- and answers whether THAT person may act there, so a grant to `authenticated`
-- is a cross-workspace oracle: a member of one workspace could ask about a
-- named person and a known record id in another, which they cannot read. It
-- would also reach silo_api_may_set_po_status, which is deliberately revoked
-- from clients. Its only callers are definer functions in this file (the clock
-- and the save RPC), and a definer runs as the owner, so neither needs a
-- grant. (Review cycle 1, PR #1625.)
revoke all on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Expiry, for a named company
-- ---------------------------------------------------------------------------
-- 20261208020000 gave expiry a writer, scoped to active_company_id() because
-- its caller is always a signed-in person. The clock has no active company, so
-- the sweep is split in two: the work takes a company, and the function the
-- browser calls passes its own. ONE writer either way -- an expired card is
-- what frees the one-open-card slot, and two implementations of that rule is
-- how one of them silently stops matching.
create or replace function public.silo_action_expire_overdue_for(p_company uuid)
returns integer
language sql
security definer
set search_path = public
as $$
  with gone as (
    update public.silo_action_requests
       set status = 'expired',
           updated_at = now()
     where company_entity_id = p_company
       and p_company is not null
       and status = 'proposed'
       and expires_at is not null
       and expires_at < now()
    returning 1)
  select coalesce(count(*), 0)::integer from gone;
$$;

comment on function public.silo_action_expire_overdue_for(uuid) is
  'Closes one company''s past-deadline proposals. The body of the sweep, taking the company explicitly so the clock (which has no session) and a signed-in person share one writer. 20261208230000.';

revoke all on function public.silo_action_expire_overdue_for(uuid) from public;
revoke all on function public.silo_action_expire_overdue_for(uuid) from anon;
revoke all on function public.silo_action_expire_overdue_for(uuid) from authenticated;

-- Unchanged in what it does and in who may call it: the caller's own company,
-- and nothing else, is still the whole boundary.
create or replace function public.silo_action_expire_overdue()
returns integer
language sql
security definer
set search_path = public
as $$
  select public.silo_action_expire_overdue_for(public.active_company_id());
$$;

comment on function public.silo_action_expire_overdue() is
  'Closes the caller''s own workspace''s past-deadline proposals, so a card nobody answered stops holding the one-open-card slot. Delegates to silo_action_expire_overdue_for(active_company_id()). 20261208020000, split 20261208230000.';

revoke all on function public.silo_action_expire_overdue() from public;
revoke all on function public.silo_action_expire_overdue() from anon;
grant execute on function public.silo_action_expire_overdue() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. When a routine is next due
-- ---------------------------------------------------------------------------
-- A cadence is a WALL-CLOCK time in the company's own zone -- "weekdays at
-- 7:00" -- and next_run_at is an instant, so the conversion goes through the
-- zone's offset ON THAT DATE or a schedule delivers hours early and nothing
-- errors (which is the defect report delivery's own comment records).
--
-- The vocabulary is report delivery's, deliberately: `<frequency>_<HHMM>` with
-- frequency in weekdays / daily / monday / month_first. That math already
-- exists in JavaScript twice (the delivery core and the browser's preview,
-- pinned against each other by one test over shared fixtures); this is the
-- third copy, in the only language the clock speaks, and the routines database
-- test runs BOTH engines over the same fixtures and fails if they ever
-- disagree -- including across both DST changes.
--
-- Two behaviours are copied exactly because they are load-bearing, not
-- incidental:
--   * strictly tomorrow or later, so a routine saved at 09:00 does not fire
--     for the 07:00 slot that has already passed today;
--   * an unparseable cadence yields tomorrow at 07:00 rather than NULL, so a
--     preset from some future migration is LATE, never un-scheduled.
create or replace function public.silo_routine_next_run_at(
  p_cadence  text,
  p_timezone text,
  p_from     timestamptz default now()
) returns timestamptz
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  -- The zone is the CALLER'S to supply, and every caller has one: the column
  -- is NOT NULL and silo_routine_save_from_action resolves it with
  -- silo_company_timezone(). 'UTC' is the fallback for a direct call with
  -- nothing, and it is deliberately not a company's zone -- a Pacific literal
  -- in a function body is a day boundary computed for one company, which is
  -- both the project rule and a CRITICAL in verify_v2_schema.sql.
  v_tz     text := coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), 'UTC');
  v_parts  text[];
  v_freq   text;
  v_hour   integer := 7;
  v_minute integer := 0;
  v_day    date;
  v_cand   timestamptz;
  v_dow    integer;
  n        integer;
begin
  if p_cadence is null then return null; end if;

  v_parts := regexp_match(btrim(p_cadence), '^([a-z_]+)_([0-9]{2})([0-9]{2})$');
  if v_parts is not null
     and v_parts[1] in ('weekdays', 'daily', 'monday', 'month_first')
     and v_parts[2]::integer <= 23
     and v_parts[3]::integer <= 59
  then
    v_freq   := v_parts[1];
    v_hour   := v_parts[2]::integer;
    v_minute := v_parts[3]::integer;
  end if;

  -- The wall-clock day it is for this company right now.
  v_day := (coalesce(p_from, now()) at time zone v_tz)::date;

  if v_freq = 'month_first' then
    -- The 1st of NEXT month, always -- the same as the JavaScript, including
    -- on the 1st itself, where "next month" is a month away rather than today.
    return ((date_trunc('month', v_day::timestamp) + interval '1 month')::date
            + make_interval(hours => v_hour, mins => v_minute)) at time zone v_tz;
  end if;

  if v_freq is not null then
    for n in 1..370 loop
      v_cand := ((v_day + n) + make_interval(hours => v_hour, mins => v_minute)) at time zone v_tz;
      v_dow  := extract(isodow from (v_cand at time zone v_tz))::integer;
      if v_freq = 'weekdays' and v_dow in (6, 7) then continue; end if;
      if v_freq = 'monday'   and v_dow <> 1      then continue; end if;
      return v_cand;
    end loop;
  end if;

  return ((v_day + 1) + make_interval(hours => v_hour, mins => v_minute)) at time zone v_tz;
end;
$$;

comment on function public.silo_routine_next_run_at(text, text, timestamptz) is
  'The next instant a cadence (`<frequency>_<HHMM>`, the vocabulary report schedules use) is due in a named timezone, strictly tomorrow or later. The SQL half of math that also exists in JavaScript; the routines database test runs both over the same fixtures. 20261208230000.';

revoke all on function public.silo_routine_next_run_at(text, text, timestamptz) from public, anon;
grant execute on function public.silo_routine_next_run_at(text, text, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The routine, and what each firing did
-- ---------------------------------------------------------------------------
create table if not exists public.silo_routines (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  -- What the person called it, and the card's own title, kept separately: the
  -- title is what the card must read when it is raised again, and renaming the
  -- routine must not quietly reword a card somebody is approving.
  name text not null,
  card_title text not null,

  capability text not null references public.silo_action_capabilities(capability),
  -- A routine whose connection is removed cannot raise anything it could carry
  -- out, so it goes with the connection rather than surviving as a row that
  -- fails every morning.
  connection_id uuid references public.silo_mcp_connections(id) on delete cascade,

  -- The card's own detail, copied at save. Nothing re-derives it, and nothing
  -- in this file writes a value a person has not already approved once.
  detail jsonb not null default '{}'::jsonb,
  target_table text,
  target_id uuid,
  target_label text,

  -- 'clock' is due at a cadence; 'manual' is a pin -- the same saved card with
  -- no clock, fired when somebody presses it. A pin needs no new machinery,
  -- which is why it is one value here rather than its own feature.
  firing text not null default 'clock' check (firing in ('clock', 'manual')),
  cadence_preset text,
  -- No default: a routine's zone is its COMPANY's, which a table default
  -- cannot know. silo_routine_save_from_action resolves it with
  -- silo_company_timezone() and NOT NULL is what makes forgetting it fail.
  timezone text not null,

  -- THE LADDER STOPS HERE ON PURPOSE. See the header.
  level text not null default 'raise' check (level in ('raise')),

  -- The ceiling. A routine that would raise more cards in a day than this
  -- skips, visibly, instead of filling somebody's chat.
  max_firings_per_day integer not null default 4 check (max_firings_per_day between 1 and 24),

  is_paused boolean not null default false,
  paused_reason text,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),

  -- Written only by the clock (there is no UPDATE policy at all), so a client
  -- cannot bring a slot forward.
  next_run_at timestamptz,
  last_run_at timestamptz,

  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint silo_routines_name_len check (length(btrim(name)) between 1 and 120),
  constraint silo_routines_card_title_len check (length(btrim(card_title)) between 1 and 200),
  constraint silo_routines_paused_reason_len
    check (paused_reason is null or length(paused_reason) <= 300),
  -- A clock routine has a cadence; a pin has neither a cadence nor a slot.
  constraint silo_routines_firing_shape check (
    (firing = 'clock' and cadence_preset is not null)
    or (firing = 'manual' and cadence_preset is null and next_run_at is null)
  ),
  constraint silo_routines_cadence_shape
    check (cadence_preset is null or cadence_preset ~ '^[a-z_]+_[0-9]{4}$'),
  -- A tool card acts through a connection; a record card names a record. The
  -- same shape the card itself carries.
  constraint silo_routines_target_shape check (
    (target_table is null) = (target_id is null)
  )
);

comment on table public.silo_routines is
  'A card a person already approved, with a WHEN: the capability, connection, arguments and record it carried, plus a cadence (or ''manual'', which is a pin). Firing raises the same card for somebody to press -- level is pinned to ''raise'' because acting unattended would use the owner''s credential with nobody there. 20261208230000.';
comment on column public.silo_routines.detail is
  'The approved card''s own detail, copied once. A firing re-reads what a record currently holds but never re-derives what to write.';
comment on column public.silo_routines.next_run_at is
  'The claimed slot. Advanced by the clock in the same statement that reads it, which is the lease that stops two ticks raising one card twice. No client may write it: this table has no UPDATE policy.';

create index if not exists silo_routines_due_idx
  on public.silo_routines (next_run_at)
  where firing = 'clock' and not is_paused;

create index if not exists silo_routines_company_owner_idx
  on public.silo_routines (company_entity_id, created_by, created_at desc);

-- ONE ROUTINE PER THING, per person. Two identical routines would raise one
-- card and skip the other every morning, which reads as a broken routine. The
-- shape mirrors the card's own two indexes: by record where there is one, by
-- tool and arguments where there is not.
create unique index if not exists silo_routines_one_per_record
  on public.silo_routines (company_entity_id, created_by, capability, target_id)
  where target_id is not null;

create unique index if not exists silo_routines_one_per_tool
  on public.silo_routines (
    company_entity_id, created_by, capability, connection_id,
    (detail->>'tool'), md5(coalesce(detail->>'arguments', ''))
  )
  where target_id is null and connection_id is not null;

create table if not exists public.silo_routine_runs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  routine_id uuid not null references public.silo_routines(id) on delete cascade,
  fired_at timestamptz not null default now(),

  -- Three outcomes, never two. A routine that "did nothing" has a reason, and
  -- a routine that failed is not the same as one that correctly found nothing.
  outcome text not null check (outcome in ('raised', 'skipped', 'error')),
  reason text,
  action_id uuid references public.silo_action_requests(id) on delete set null,

  -- What the firing cost, in cents, measured rather than assumed. At level
  -- 'raise' it is zero by construction: nothing here calls a model.
  cost_cents numeric(12, 4) not null default 0 check (cost_cents >= 0),
  detail jsonb not null default '{}'::jsonb,

  constraint silo_routine_runs_reason_len check (reason is null or length(reason) <= 500),
  -- A raised run carries its card; nothing else does.
  constraint silo_routine_runs_card_shape check ((outcome = 'raised') = (action_id is not null))
);

comment on table public.silo_routine_runs is
  'One row per firing: raised (with the card), skipped (with the reason) or error (with the message), and what it cost. Written only by the clock. 20261208230000.';

create index if not exists silo_routine_runs_routine_idx
  on public.silo_routine_runs (routine_id, fired_at desc);

create index if not exists silo_routine_runs_company_idx
  on public.silo_routine_runs (company_entity_id, fired_at desc);

-- ---------------------------------------------------------------------------
-- 5. Who sees a routine
-- ---------------------------------------------------------------------------
-- A routine acts with its owner's authority, so it is theirs; a workspace admin
-- also sees it, because somebody has to be able to find the thing that keeps
-- raising cards. There is no INSERT, UPDATE or DELETE policy on either table at
-- all: every write goes through the functions below, which is what keeps the
-- authority check and the slot in one place.
alter table public.silo_routines enable row level security;
alter table public.silo_routine_runs enable row level security;

drop policy if exists silo_routines_select on public.silo_routines;
create policy silo_routines_select on public.silo_routines
  for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (created_by = auth.uid() or public.is_entity_admin(company_entity_id))
  );

drop policy if exists silo_routine_runs_select on public.silo_routine_runs;
create policy silo_routine_runs_select on public.silo_routine_runs
  for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and exists (
      select 1 from public.silo_routines r
       where r.id = silo_routine_runs.routine_id
         and (r.created_by = auth.uid() or public.is_entity_admin(r.company_entity_id))
    )
  );

revoke all on table public.silo_routines from anon;
revoke all on table public.silo_routine_runs from anon;
grant select on table public.silo_routines to authenticated;
grant select on table public.silo_routine_runs to authenticated;
revoke insert, update, delete on table public.silo_routines from authenticated;
revoke insert, update, delete on table public.silo_routine_runs from authenticated;

-- ---------------------------------------------------------------------------
-- 6. Saving a routine from a card that already ran
-- ---------------------------------------------------------------------------
-- Routines are not built in a form, because a form would be a second place
-- that decides what an action's arguments are. You do the thing once, it
-- works, and then you keep it: the card is the source, and its detail is
-- copied verbatim.
--
-- Only a card of the caller's own, and only one that actually ran -- a
-- proposal nobody pressed proves nothing about whether this should happen
-- every morning. A card carrying several records is refused for now: a routine
-- over "whatever is open this morning" is a firing-time query rather than
-- stored arguments, and that is the next step, not this one.
create or replace function public.silo_routine_save_from_action(
  p_action_id uuid,
  p_name      text,
  p_cadence   text default null,
  p_timezone  text default null,
  p_firing    text default 'clock'
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user    uuid := auth.uid();
  v_card    public.silo_action_requests;
  v_targets integer;
  v_label   text;
  v_firing  text := coalesce(nullif(btrim(coalesce(p_firing, '')), ''), 'clock');
  v_name    text := btrim(coalesce(p_name, ''));
  v_tz      text;
  v_id      uuid;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = 'insufficient_privilege';
  end if;
  if v_firing not in ('clock', 'manual') then
    raise exception 'bad_firing: a routine is on a clock or it is a pin' using errcode = 'check_violation';
  end if;

  select * into v_card from public.silo_action_requests where id = p_action_id;
  if v_card.id is null then
    raise exception 'no_such_action' using errcode = 'no_data_found';
  end if;

  -- The caller's own card, in the workspace they are in. Not an admin route:
  -- a routine runs as the person who saved it, so saving somebody else's card
  -- would be acting as them.
  if v_card.company_entity_id is distinct from public.active_company_id()
     or v_card.requested_by is distinct from v_user then
    raise exception 'not_your_action: a routine is saved from your own card'
      using errcode = 'insufficient_privilege';
  end if;
  if not public.silo_actions_enabled(v_card.company_entity_id) then
    raise exception 'actions_not_enabled: this workspace does not act outside SILO yet'
      using errcode = 'insufficient_privilege';
  end if;
  -- It has to have worked. 'partial' counts: some of it worked, and the
  -- routine is for the thing that did.
  if v_card.status not in ('done', 'partial') then
    raise exception 'action_not_done: keep a card that actually ran, not one waiting to be answered'
      using errcode = 'check_violation';
  end if;

  select count(*) into v_targets from public.silo_action_request_targets t
   where t.action_id = v_card.id;
  if v_targets > 1 then
    raise exception 'batch_not_supported: a routine over several records comes with conditions, not stored arguments'
      using errcode = 'feature_not_supported';
  end if;

  -- The authority is re-asked here as well as at every firing: a card that ran
  -- last month is no licence to keep raising it after somebody's role changed.
  if public.silo_action_authority_ok(
       v_user, v_card.company_entity_id, v_card.capability, v_card.target_id, v_card.connection_id
     ) is not true then
    raise exception 'not_permitted: you may not act on that in SILO'
      using errcode = 'insufficient_privilege';
  end if;

  if v_firing = 'clock' then
    if p_cadence is null or btrim(p_cadence) = '' then
      raise exception 'cadence_required: a routine on a clock needs a cadence'
        using errcode = 'check_violation';
    end if;
    -- The table's own CHECK allows this shape; a cadence whose FREQUENCY is
    -- unknown would still be stored, and the clock would then fire it at 07:00
    -- tomorrow rather than never -- which is the documented fallback, but not
    -- something to accept from a caller who can be told now.
    if btrim(p_cadence) !~ '^(weekdays|daily|monday|month_first)_([01][0-9]|2[0-3])[0-5][0-9]$' then
      raise exception 'bad_cadence: %', p_cadence using errcode = 'check_violation';
    end if;
  end if;

  select t.label into v_label from public.silo_action_request_targets t
   where t.action_id = v_card.id
   order by t.id
   limit 1;

  v_tz := coalesce(
    nullif(btrim(coalesce(p_timezone, '')), ''),
    public.silo_company_timezone(v_card.company_entity_id));

  insert into public.silo_routines (
    company_entity_id, name, card_title, capability, connection_id, detail,
    target_table, target_id, target_label, firing, cadence_preset, timezone, created_by
  ) values (
    v_card.company_entity_id,
    left(case when v_name = '' then v_card.title else v_name end, 120),
    left(v_card.title, 200),
    v_card.capability,
    v_card.connection_id,
    v_card.detail,
    v_card.target_table,
    v_card.target_id,
    left(v_label, 200),
    v_firing,
    case when v_firing = 'clock' then btrim(p_cadence) else null end,
    v_tz,
    v_user
  )
  returning id into v_id;

  return v_id;
exception
  when unique_violation then
    raise exception 'already_a_routine: you already keep this one'
      using errcode = 'unique_violation';
end;
$$;

comment on function public.silo_routine_save_from_action(uuid, text, text, text, text) is
  'Keeps a card the caller''s own and already carried out as a routine, copying its capability, connection, detail and record verbatim. Refuses somebody else''s card, a card that has not run, a card of several records, and a capability the caller may not act on. 20261208230000.';

revoke all on function public.silo_routine_save_from_action(uuid, text, text, text, text) from public, anon;
grant execute on function public.silo_routine_save_from_action(uuid, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Changing and stopping one
-- ---------------------------------------------------------------------------
-- The owner, or an admin of the workspace (who can see it and therefore has to
-- be able to stop it). Changing the cadence clears the slot, so the clock
-- re-arms it from the new cadence rather than firing on the old one's minute.
create or replace function public.silo_routine_update(
  p_id        uuid,
  p_name      text default null,
  p_cadence   text default null,
  p_timezone  text default null,
  p_max_firings_per_day integer default null
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_r    public.silo_routines;
begin
  select * into v_r from public.silo_routines where id = p_id;
  if v_r.id is null then raise exception 'no_such_routine' using errcode = 'no_data_found'; end if;
  if v_user is null
     or v_r.company_entity_id is distinct from public.active_company_id()
     or not (v_r.created_by = v_user or public.is_entity_admin(v_r.company_entity_id)) then
    raise exception 'not_yours' using errcode = 'insufficient_privilege';
  end if;
  if p_cadence is not null
     and btrim(p_cadence) !~ '^(weekdays|daily|monday|month_first)_([01][0-9]|2[0-3])[0-5][0-9]$' then
    raise exception 'bad_cadence: %', p_cadence using errcode = 'check_violation';
  end if;
  if p_cadence is not null and v_r.firing <> 'clock' then
    raise exception 'pin_has_no_cadence' using errcode = 'check_violation';
  end if;

  update public.silo_routines
     set name = left(coalesce(nullif(btrim(coalesce(p_name, '')), ''), name), 120),
         cadence_preset = coalesce(nullif(btrim(coalesce(p_cadence, '')), ''), cadence_preset),
         timezone = coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), timezone),
         max_firings_per_day = coalesce(p_max_firings_per_day, max_firings_per_day),
         -- A new cadence or zone means the old slot is meaningless.
         next_run_at = case
           when p_cadence is not null or p_timezone is not null then null
           else next_run_at
         end,
         updated_at = now()
   where id = p_id;
end;
$$;

comment on function public.silo_routine_update(uuid, text, text, text, integer) is
  'Renames a routine, changes its cadence, zone or daily ceiling. The owner or a workspace admin. A new cadence or zone clears the claimed slot so the clock re-arms it. 20261208230000.';

revoke all on function public.silo_routine_update(uuid, text, text, text, integer) from public, anon;
grant execute on function public.silo_routine_update(uuid, text, text, text, integer) to authenticated;

create or replace function public.silo_routine_set_paused(
  p_id     uuid,
  p_paused boolean,
  p_reason text default null
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_r    public.silo_routines;
begin
  select * into v_r from public.silo_routines where id = p_id;
  if v_r.id is null then raise exception 'no_such_routine' using errcode = 'no_data_found'; end if;
  if v_user is null
     or v_r.company_entity_id is distinct from public.active_company_id()
     or not (v_r.created_by = v_user or public.is_entity_admin(v_r.company_entity_id)) then
    raise exception 'not_yours' using errcode = 'insufficient_privilege';
  end if;

  update public.silo_routines
     set is_paused = coalesce(p_paused, true),
         paused_reason = case when coalesce(p_paused, true) then left(p_reason, 300) else null end,
         -- Resuming clears the failure count and the slot: the clock re-arms
         -- it, so resuming never fires a slot that passed while it was paused.
         consecutive_failures = case when coalesce(p_paused, true) then consecutive_failures else 0 end,
         next_run_at = case when coalesce(p_paused, true) then next_run_at else null end,
         updated_at = now()
   where id = p_id;
end;
$$;

comment on function public.silo_routine_set_paused(uuid, boolean, text) is
  'Pauses or resumes a routine. Resuming clears the failure count and the claimed slot, so nothing fires for a slot that passed while it was off. 20261208230000.';

revoke all on function public.silo_routine_set_paused(uuid, boolean, text) from public, anon;
grant execute on function public.silo_routine_set_paused(uuid, boolean, text) to authenticated;

create or replace function public.silo_routine_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_r    public.silo_routines;
begin
  select * into v_r from public.silo_routines where id = p_id;
  if v_r.id is null then return; end if;
  if v_user is null
     or v_r.company_entity_id is distinct from public.active_company_id()
     or not (v_r.created_by = v_user or public.is_entity_admin(v_r.company_entity_id)) then
    raise exception 'not_yours' using errcode = 'insufficient_privilege';
  end if;
  -- The runs go with it (cascade). A card it already raised does not: that is
  -- a thing that happened, and the action history keeps it.
  delete from public.silo_routines where id = p_id;
end;
$$;

comment on function public.silo_routine_delete(uuid) is
  'Removes a routine and its own run log. Cards it already raised are left alone -- those happened, and the action history keeps them. 20261208230000.';

revoke all on function public.silo_routine_delete(uuid) from public, anon;
grant execute on function public.silo_routine_delete(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Firing
-- ---------------------------------------------------------------------------
-- The clock's whole path. One pass, one row per routine considered, every exit
-- recorded. Nothing here reaches outside the database.
create or replace function public.silo_routines_raise_due(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now     timestamptz := now();
  v_limit   integer := case when p_limit is null or p_limit < 1 or p_limit > 500 then 50 else p_limit end;
  r         record;
  v_cap     public.silo_action_capabilities;
  v_raised  integer := 0;
  v_skipped integer := 0;
  v_errors  integer := 0;
  v_armed   integer := 0;
  v_seen    integer := 0;
  v_action  uuid;
  v_today   integer;
  v_open    boolean;
  v_column  text;
  v_holds   text;
  v_detail  jsonb;
  v_rows    integer;
  v_reason  text;
  v_msg     text;
begin
  -- THE SLOT IS CLAIMED BY THE STATEMENT THAT FINDS THE WORK, not by a second
  -- one afterwards. One UPDATE advances every due routine and hands back the
  -- rows it claimed, so there is no window between deciding to fire and owning
  -- the firing: a tick that crashes mid-pass cannot come round again until the
  -- next slot, and `for update skip locked` means an overlapping tick walks
  -- past whatever this one holds. `was_due` carries the OLD slot, because
  -- RETURNING gives the new one -- and a routine whose slot was NULL is being
  -- armed for the first time rather than fired.
  for r in
    with due as (
      select id, next_run_at as was_due
        from public.silo_routines
       where firing = 'clock'
         and not is_paused
         and (next_run_at is null or next_run_at <= v_now)
       order by coalesce(next_run_at, v_now), id
       limit v_limit
       for update skip locked
    )
    update public.silo_routines s
       set next_run_at = public.silo_routine_next_run_at(s.cadence_preset, s.timezone, v_now),
           last_run_at = case when due.was_due is null then s.last_run_at else v_now end,
           updated_at = v_now
      from due
     where s.id = due.id
    returning s.*, due.was_due
  loop
    v_seen := v_seen + 1;
    v_reason := null;
    begin
      -- ARMED, not fired: a routine's first run is its first whole slot, not
      -- the minute somebody saved it.
      if r.was_due is null then
        v_armed := v_armed + 1;
        continue;
      end if;

      -- The workspace still acts outside SILO at all.
      if not public.silo_actions_enabled(r.company_entity_id) then
        v_reason := 'actions_off';
      end if;

      select * into v_cap from public.silo_action_capabilities where capability = r.capability;
      if v_reason is null and (v_cap.capability is null or v_cap.active is not true) then
        v_reason := 'capability_withdrawn';
      end if;

      -- The owner's authority, re-asked every time. Losing it PAUSES the
      -- routine: a routine that would fail every morning is worse than one
      -- that stopped and says why.
      if v_reason is null and public.silo_action_authority_ok(
           r.created_by, r.company_entity_id, r.capability, r.target_id, r.connection_id) is not true then
        v_reason := 'authority_lost';
        update public.silo_routines
           set is_paused = true,
               paused_reason = 'Paused: the person this routine runs as may no longer do this.',
               updated_at = v_now
         where id = r.id;
      end if;

      -- A tool the connection no longer offers for writing. The runner would
      -- refuse it at approval; a card nobody can carry out is not worth
      -- raising.
      if v_reason is null and r.connection_id is not null and (r.detail->>'tool') is not null then
        if not exists (
          select 1 from public.silo_mcp_connections c
           where c.id = r.connection_id
             and c.enabled
             and (r.detail->>'tool') = any (coalesce(c.write_allowlist, array[]::text[]))
        ) then
          v_reason := 'tool_not_allowed';
        end if;
      end if;

      -- The ceiling, counted over this company's own day.
      if v_reason is null then
        select count(*) into v_today
          from public.silo_routine_runs ru
         where ru.routine_id = r.id
           and ru.outcome = 'raised'
           and ru.fired_at >= date_trunc('day', v_now at time zone r.timezone) at time zone r.timezone;
        if v_today >= r.max_firings_per_day then
          v_reason := 'daily_ceiling';
        end if;
      end if;

      -- A card nobody answered stops holding the slot (20261208020000), and
      -- then: is something genuinely waiting for this same thing?
      if v_reason is null then
        perform public.silo_action_expire_overdue_for(r.company_entity_id);

        if r.target_id is not null then
          select exists (
            select 1 from public.silo_action_requests a
             where a.company_entity_id = r.company_entity_id
               and a.capability = r.capability
               and a.target_id = r.target_id
               and a.status in ('proposed', 'approved', 'running', 'unknown')
          ) into v_open;
        else
          select exists (
            select 1 from public.silo_action_requests a
             where a.company_entity_id = r.company_entity_id
               and a.capability = r.capability
               and a.connection_id is not distinct from r.connection_id
               and (a.detail->>'tool') is not distinct from (r.detail->>'tool')
               and md5(coalesce(a.detail->>'arguments', '')) = md5(coalesce(r.detail->>'arguments', ''))
               and a.status in ('proposed', 'approved', 'running', 'unknown')
          ) into v_open;
        end if;
        if v_open then v_reason := 'card_waiting'; end if;
      end if;

      -- NOTHING TO DO IS NOT A CARD. For a change to one of SILO's own
      -- records, read what it holds now: if it is already the value this
      -- routine would set, there is nothing to approve. The column comes from
      -- the capability's own declaration, which a CHECK constrains to a plain
      -- identifier, and format('%I') quotes it regardless.
      v_detail := r.detail;
      if v_reason is null
         and v_cap.record_write is not null
         and r.target_table is not null
         and r.target_id is not null then
        v_column := v_cap.record_write->>'column';
        if coalesce(v_column, '') !~ '^[a-z_][a-z0-9_]{0,62}$'
           or coalesce(v_cap.target_table, '') !~ '^[a-z_][a-z0-9_]{0,62}$' then
          raise exception 'bad_declaration: % declares no readable column', r.capability;
        end if;
        execute format(
          'select %I::text from public.%I where id = $1 and company_entity_id = $2',
          v_column, v_cap.target_table)
          into v_holds
          using r.target_id, r.company_entity_id;
        -- EXECUTE does not set FOUND, which is the kind of thing that reads
        -- correct and silently means "always found".
        get diagnostics v_rows = row_count;
        if v_rows = 0 then
          -- The record is gone, or is no longer this workspace's. A card
          -- pointing at nothing can only fail at approval.
          v_reason := 'record_gone';
        elsif v_holds is not distinct from (r.detail->>'becomes') then
          v_reason := 'already_set';
        else
          -- The card shows what the record holds NOW, which is the one part of
          -- a stored card that must never be a copy of last week's answer.
          v_detail := jsonb_set(r.detail, '{now}', coalesce(to_jsonb(v_holds), 'null'::jsonb), true);
        end if;
      end if;

      if v_reason is not null then
        insert into public.silo_routine_runs (company_entity_id, routine_id, outcome, reason, fired_at)
        values (r.company_entity_id, r.id, 'skipped', v_reason, v_now);
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- THE CARD. Status, requester and deadline are the ordinary ones: a
      -- routine's card is indistinguishable from one a person asked for,
      -- except that it says which routine raised it.
      insert into public.silo_action_requests (
        company_entity_id, capability, title, detail, target_table, target_id,
        connection_id, status, requested_by, expires_at
      ) values (
        r.company_entity_id,
        r.capability,
        left(r.card_title, 200),
        v_detail || jsonb_build_object('routine_id', r.id::text, 'routine_name', r.name),
        r.target_table,
        r.target_id,
        r.connection_id,
        'proposed',
        r.created_by,
        v_now + interval '30 minutes'
      )
      returning id into v_action;

      -- One row per record, always, including the card of one -- the runner
      -- settles per record and the one-open-per-record index lives here.
      if r.target_id is not null then
        insert into public.silo_action_request_targets (
          company_entity_id, action_id, capability, target_table, target_id, label
        ) values (
          r.company_entity_id, v_action, r.capability, r.target_table, r.target_id,
          left(coalesce(r.target_label, ''), 200)
        );
      end if;

      insert into public.silo_routine_runs (
        company_entity_id, routine_id, outcome, action_id, fired_at, detail
      ) values (
        r.company_entity_id, r.id, 'raised', v_action, v_now,
        jsonb_build_object('title', left(r.card_title, 200))
      );
      update public.silo_routines
         set consecutive_failures = 0, updated_at = v_now
       where id = r.id;
      v_raised := v_raised + 1;

    exception
      when unique_violation then
        -- Something raised the same card between the check above and this
        -- insert. The index is what makes that impossible to get wrong, so
        -- this is not a failure -- but it is recorded as its OWN reason, never
        -- as `card_waiting`: a race and a card this firing could see are
        -- different facts, and collapsing them would hide the check above
        -- going missing.
        begin
          insert into public.silo_routine_runs (company_entity_id, routine_id, outcome, reason, fired_at)
          values (r.company_entity_id, r.id, 'skipped', 'card_waiting_race', v_now);
        exception when others then null;
        end;
        v_skipped := v_skipped + 1;

      when others then
      -- One routine's failure is its own. The slot was already advanced, so
      -- this cannot spin, and three in a row stops it rather than failing
      -- every morning in silence.
      v_msg := left(coalesce(sqlerrm, 'unknown'), 500);
      begin
        insert into public.silo_routine_runs (company_entity_id, routine_id, outcome, reason, fired_at, detail)
        values (r.company_entity_id, r.id, 'error', v_msg, v_now,
                jsonb_build_object('sqlstate', sqlstate));
        update public.silo_routines
           set consecutive_failures = consecutive_failures + 1,
               is_paused = (consecutive_failures + 1) >= 3,
               paused_reason = case when (consecutive_failures + 1) >= 3
                 then 'Paused after three failures in a row.' else paused_reason end,
               updated_at = v_now
         where id = r.id;
      exception when others then null;
      end;
      v_errors := v_errors + 1;
    end;
  end loop;

  return jsonb_build_object(
    'considered', v_seen,
    'raised', v_raised,
    'skipped', v_skipped,
    'armed', v_armed,
    'errors', v_errors,
    'at', v_now
  );
end;
$$;

comment on function public.silo_routines_raise_due(integer) is
  'Raises the cards whose routines are due: claims each slot first, re-asks the owner''s authority, skips what is already waiting or already in that state, and records raised / skipped / error per firing. Reaches nothing outside the database and calls no model. 20261208230000.';

revoke all on function public.silo_routines_raise_due(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. The clock
-- ---------------------------------------------------------------------------
-- One tick, recorded like every other job. 'skipped' means nothing was due,
-- which the watchdog counts as alive -- a routine clock that correctly finds
-- nothing is working, and only silence is worth waking somebody for.
create or replace function public.silo_routines_tick()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_run uuid := public.silo_cron_run_start('silo_routines_due');
  v_res jsonb;
begin
  if v_run is null then return jsonb_build_object('skipped', 'inactive'); end if;
  begin
    v_res := public.silo_routines_raise_due(50);
  exception when others then
    perform public.silo_cron_run_finish(v_run, 'error', 0,
      jsonb_build_object('error', left(coalesce(sqlerrm, 'unknown'), 500), 'sqlstate', sqlstate));
    return jsonb_build_object('error', left(coalesce(sqlerrm, 'unknown'), 500));
  end;
  perform public.silo_cron_run_finish(
    v_run,
    case when coalesce((v_res->>'raised')::integer, 0)
            + coalesce((v_res->>'errors')::integer, 0)
            + coalesce((v_res->>'armed')::integer, 0)
            + coalesce((v_res->>'skipped')::integer, 0) > 0 then 'ok' else 'skipped' end,
    coalesce((v_res->>'considered')::integer, 0),
    v_res
  );
  return v_res;
end;
$$;

comment on function public.silo_routines_tick() is
  'The routines clock: one pass of silo_routines_raise_due, recorded in silo_cron_runs like every other job. SQL only, the way silo_cron_watchdog is -- raising a card reaches nothing outside the database. 20261208230000.';

revoke all on function public.silo_routines_tick() from public, anon, authenticated;

-- Every ten minutes, off the other jobs' minutes. A cadence is a wall-clock
-- minute in the company's zone, so the clock has to tick often enough that
-- "7:00" means within ten minutes of 7:00 rather than within an hour.
select public.silo_cron_define(
  'silo_routines_due',
  'Raise the cards whose routines are due',
  '4-59/10 * * * *',
  'select public.silo_routines_tick();',
  60
);

select public.attach_stamp_company_entity_id_triggers();
