-- Ask SILO actions: one capability contract, an honest "unknown", and a way
-- back from one.
--
-- 20261205031000 shipped the first outside action (a purchase-order email) and
-- said in its own comment that the next PR would replace its capability CHECK
-- with a foreign key to a registry. This is that PR. Four things in the write
-- path knew the action was a PO email; this file removes the first of them --
-- the authority branch -- and makes the rest declarable.
--
-- THREE THINGS CHANGE, and each is here because of a specific failure:
--
--   1. CAPABILITIES BECOME ROWS. A capability declares its own authority, the
--      SILO table it acts on, and what counts as proof. Adding a second kind
--      of write is then a row and a registry entry in the runner, not a new
--      branch in a function money and mail both pass through.
--
--   2. 'unknown' BECOMES A STORED OUTCOME. The runner already tells a person
--      "SILO cannot say whether that went out" when a server breaks off AFTER
--      the call left -- but it stored that as `error` and marked the action
--      `failed`. The record therefore said something stronger than SILO knew.
--      A row that cannot distinguish "definitely did not happen" from "nobody
--      knows" is a row that will eventually be used to do the thing twice.
--
--   3. AN UNKNOWN CAN BE RESOLVED. A write carries a marker SILO generated, so
--      the record the provider may have created can be found again by reading
--      -- and `silo_action_recover_unknown` is the ONLY route from 'unknown' to
--      'done'. It cannot touch a run that refused, errored or already settled
--      ok, so recovery can never manufacture a success.
--
-- Nothing here widens who may do what: every gate the PO email passed through
-- it still passes through, by the same function, and the only new authority is
-- a gate of its own for the new capability.

-- -- 1. The capability registry ---------------------------------------------

create table if not exists public.silo_action_capabilities (
  capability text primary key,

  -- What the person pressed, in their words. The card and the chat say this.
  noun text not null,

  -- WHICH authority the APPROVER must hold. A value here, not a function name:
  -- a function name in a table is dynamic SQL in silo_action_approve, and that
  -- function is the one every outside action passes through. The CASE that
  -- reads this lives in the function, so adding an authority is a reviewed
  -- change to it; adding a capability that reuses one is only a row.
  authority text not null,

  -- The SILO table whose row the action acts on. The one-open-proposal index
  -- is keyed on (company, capability, target_id), so a capability without a
  -- target can only ever have one open proposal per workspace -- which is why
  -- a target table is declared rather than assumed.
  target_table text,

  -- What the far side must hand back before SILO records the thing as done.
  --   'send'   -- a message id under a result that does not deny sending.
  --   'record' -- the id, or the link, of a record that now exists.
  proof_kind text not null,

  -- A capability SILO carries out itself, with no connected server at all
  -- (file_invoice_as_payment_request is settled by the browser against SILO's
  -- own tables). It needs no connection, no write allowlist and no proof.
  needs_connection boolean not null default true,

  -- Switched off here rather than deleted: an action row references this, and
  -- history must stay readable after a capability is withdrawn.
  active boolean not null default true,

  created_at timestamptz not null default now(),

  constraint silo_action_capabilities_authority_check
    check (authority in ('po_status', 'task_edit', 'local_only')),
  constraint silo_action_capabilities_proof_check
    check (proof_kind in ('send', 'record', 'none')),
  constraint silo_action_capabilities_noun_len
    check (length(btrim(noun)) between 1 and 60)
);

comment on table public.silo_action_capabilities is
  'Every kind of outside action SILO can be asked to carry out, as data: which authority the approver must hold, which SILO record it acts on, and what counts as proof it happened. A second kind of write is a row here plus an entry in the runner''s registry, never a new branch in the shared approval path. 20261205150000.';
comment on column public.silo_action_capabilities.authority is
  'WHICH gate, not WHICH function. A function name read from a table would make silo_action_approve run dynamic SQL, and that function is the single door every outside action passes through.';
comment on column public.silo_action_capabilities.proof_kind is
  'What the far side must return before SILO records the action as done. ''send'' wants a message id under a result that does not deny sending; ''record'' wants the id or link of a record that now exists; ''none'' is for a capability SILO settles itself.';

alter table public.silo_action_capabilities enable row level security;

-- Readable by anyone signed in: it is the product's own vocabulary, carries no
-- company data, and the page needs it to label a card. Written by migration
-- only -- no insert, update or delete privilege is granted to anybody.
grant select on public.silo_action_capabilities to authenticated;
revoke all on public.silo_action_capabilities from anon;

drop policy if exists silo_action_capabilities_select on public.silo_action_capabilities;
create policy silo_action_capabilities_select on public.silo_action_capabilities
  for select to authenticated using (true);

insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection)
values
  ('send_po_email', 'purchase-order email', 'po_status', 'po_headers', 'send', true),
  ('create_tracker_issue', 'task in a connected tracker', 'task_edit', 'launch_tasks', 'record', true),
  ('file_invoice_as_payment_request', 'payment request', 'local_only', null, 'none', false)
on conflict (capability) do update
  set noun = excluded.noun,
      authority = excluded.authority,
      target_table = excluded.target_table,
      proof_kind = excluded.proof_kind,
      needs_connection = excluded.needs_connection,
      active = true;

-- The CHECK becomes a foreign key, exactly as 20261205031000 said it would.
-- The three values it admitted are the three rows above, so no existing action
-- row can be orphaned by this.
alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_capability_check;
alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_capability_fkey;
alter table public.silo_action_requests
  add constraint silo_action_requests_capability_fkey
  foreign key (capability) references public.silo_action_capabilities(capability);

-- -- 2. 'unknown' is a state the record can hold ----------------------------

-- An attempt that may or may not have happened. Separate from 'error' because
-- the two lead a person to opposite actions: an error says try again, an
-- unknown says go and look first.
alter table public.silo_action_runs
  drop constraint if exists silo_action_runs_outcome_check;
alter table public.silo_action_runs
  add constraint silo_action_runs_outcome_check
  check (outcome in ('running', 'ok', 'error', 'refused', 'timeout', 'unknown'));

alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_status_check;
alter table public.silo_action_requests
  add constraint silo_action_requests_status_check
  check (status in ('proposed', 'approved', 'running', 'done', 'failed', 'unknown', 'expired', 'cancelled'));

-- An unknown action has STOPPED, so it is settled. Leaving it unsettled would
-- make it look like something still running, which is the one thing it is not.
alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_settled_shape;
alter table public.silo_action_requests
  add constraint silo_action_requests_settled_shape
  check ((status in ('done', 'failed', 'unknown')) = (settled_at is not null));

-- One open thing per target, and an UNKNOWN counts as one. The index that
-- shipped counted only proposed/approved/running, so a person asking again --
-- "create task PACK-12 in Tracker" -- while the first attempt sat unknown
-- would be handed a fresh proposal with a Create button for a record that may
-- already exist. Replaying the APPROVAL was already refused; this is the other
-- door into the same duplicate, and the runner now answers such an ask with
-- the original attempt. This index is the backstop under that.
drop index if exists public.silo_action_requests_one_open_per_target;
create unique index if not exists silo_action_requests_one_open_per_target
  on public.silo_action_requests (company_entity_id, capability, target_id)
  where status in ('proposed', 'approved', 'running', 'unknown') and target_id is not null;

-- 'unknown' is approved-and-attempted, so it belongs with the statuses that
-- must carry an approver.
alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_approved_shape;
alter table public.silo_action_requests
  add constraint silo_action_requests_approved_shape
  check (status in ('proposed', 'expired', 'cancelled')
         or (approved_by is not null and approved_at is not null));

comment on column public.silo_action_requests.status is
  'Where the action stands. ''failed'' means SILO knows nothing happened; ''unknown'' means the far side may or may not have acted and nobody can yet say which -- the two are kept apart because they lead a person to opposite next steps, and because an unknown must never be retried blindly. 20261205150000.';

-- -- 3. What a write created outside SILO -----------------------------------

create table if not exists public.silo_action_external_records (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  action_request_id uuid not null references public.silo_action_requests(id) on delete cascade,

  -- The token SILO put into the write itself, so the record can be found again
  -- by reading when the reply is lost. Generated by SILO, never by a model.
  marker text not null,

  -- What the far side called the thing, and where a person can open it.
  external_id text,
  external_url text,

  -- true when this row came from a marker search after an unknown outcome
  -- rather than from the write's own reply.
  recovered boolean not null default false,

  recorded_at timestamptz not null default now(),

  constraint silo_action_external_records_marker_len
    check (length(btrim(marker)) between 8 and 120),
  constraint silo_action_external_records_id_len
    check (external_id is null or length(external_id) <= 200),
  constraint silo_action_external_records_url_len
    check (external_url is null or length(external_url) <= 1000),
  -- A row that names neither the record nor its link records nothing.
  constraint silo_action_external_records_something
    check (external_id is not null or external_url is not null)
);

comment on table public.silo_action_external_records is
  'The record an approved SILO action created in somebody else''s system: the marker SILO wrote into it, what the far side called it, and where to open it. One row per action, so a replay or a recovery updates rather than adds. 20261205150000.';

-- One per action: the write happens once, so there is one record to point at.
-- A recovery updates this row rather than adding a second claim about it.
create unique index if not exists silo_action_external_records_one_per_action
  on public.silo_action_external_records (action_request_id);

create index if not exists silo_action_external_records_company_idx
  on public.silo_action_external_records (company_entity_id, recorded_at desc);

alter table public.silo_action_external_records enable row level security;

grant select on public.silo_action_external_records to authenticated;
revoke all on public.silo_action_external_records from anon;

drop policy if exists silo_action_external_records_select on public.silo_action_external_records;
create policy silo_action_external_records_select on public.silo_action_external_records
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- Written by the runner with the service role, like a run row: it is a claim
-- about what SILO did, not something a browser may assert.

-- -- 4. The new capability's own authority ----------------------------------

-- May this person push THIS task out of SILO? The same shape as
-- silo_api_may_set_po_status: the row has to be in their workspace, and a
-- private task is only actionable by the people it already belongs to.
create or replace function public.silo_action_may_create_tracker_issue(
  p_user uuid,
  p_company uuid,
  p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.launch_tasks t
     where t.id = p_task_id
       and t.company_entity_id = p_company
       and (
         coalesce(t.is_private, false) = false
         or t.created_by = p_user
         or t.assigned_to_user_id = p_user
         or t.assigned_to = p_user
       )
  );
$$;

comment on function public.silo_action_may_create_tracker_issue(uuid, uuid, uuid) is
  'Whether this person may send this SILO task to a connected tracker: the task is in their workspace, and a private task is theirs to act on. Checked against the APPROVER at approval time, the way the purchase-order gate is. 20261205150000.';

revoke all on function public.silo_action_may_create_tracker_issue(uuid, uuid, uuid)
  from public, anon, silo_revoked;
grant execute on function public.silo_action_may_create_tracker_issue(uuid, uuid, uuid) to authenticated, service_role;

-- -- 5. The shared approval path reads the registry --------------------------

-- Same function, same gates, same replay behaviour. The ONE change is that the
-- authority is looked up from the capability row instead of being a branch on
-- one capability's name -- and that an unknown or settled action is refused by
-- name, so a replay after a lost reply cannot start a second attempt.
create or replace function public.silo_action_approve(
  p_id uuid,
  p_detail jsonb default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.active_company_id();
  v_user    uuid := auth.uid();
  v_row     public.silo_action_requests;
  v_cap     public.silo_action_capabilities;
  v_edited  boolean;
  v_ok      boolean;
begin
  if v_company is null or v_user is null then
    raise exception 'no_active_company: sign in and pick a workspace first' using errcode = 'check_violation';
  end if;
  -- Approval is the moment something would happen outside SILO, so the pilot
  -- gate is checked here too and not only where the card was proposed.
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_row
    from public.silo_action_requests
   where id = p_id and company_entity_id = v_company
   for update;

  if v_row.id is null then
    raise exception 'unknown_action: no such action in this workspace' using errcode = 'check_violation';
  end if;
  if v_row.status = 'approved' or v_row.status = 'running' then
    -- Pressing twice is the same approval, not a second one.
    return json_build_object('id', v_row.id, 'status', v_row.status, 'replayed', true);
  end if;
  -- An attempt whose outcome nobody knows is NOT a thing to approve again.
  -- Said by name, because "already failed" would invite exactly the retry this
  -- state exists to prevent.
  if v_row.status = 'unknown' then
    raise exception 'outcome_unknown: SILO cannot say whether that action happened, so it will not be run again. Check the connected system first.'
      using errcode = 'check_violation';
  end if;
  if v_row.status <> 'proposed' then
    raise exception 'not_open: that action is already %', v_row.status using errcode = 'check_violation';
  end if;
  if v_row.expires_at <= now() then
    update public.silo_action_requests
       set status = 'expired', updated_at = now()
     where id = v_row.id and status = 'proposed';
    raise exception 'expired: that suggestion is stale. Ask again and SILO will draft it fresh.'
      using errcode = 'check_violation';
  end if;

  select * into v_cap
    from public.silo_action_capabilities
   where capability = v_row.capability;
  if v_cap.capability is null or v_cap.active is not true then
    raise exception 'capability_withdrawn: SILO no longer carries out %', v_row.capability
      using errcode = 'check_violation';
  end if;

  -- The capability's own authority, checked against the APPROVER -- not the
  -- person who asked the question, and not the model. A capability whose
  -- authority this function does not know is REFUSED, not waved through: an
  -- unrecognised gate must fail closed, because the alternative is a new
  -- capability row quietly granting itself to everyone.
  if v_cap.target_table is not null and v_row.target_id is null then
    raise exception 'not_permitted: that action names nothing in SILO to act on'
      using errcode = 'insufficient_privilege';
  end if;
  v_ok := case v_cap.authority
            when 'po_status'  then public.silo_api_may_set_po_status(v_user, v_company, v_row.target_id)
            when 'task_edit'  then public.silo_action_may_create_tracker_issue(v_user, v_company, v_row.target_id)
            when 'local_only' then true
            else null
          end;
  if v_ok is not true then
    if v_ok is null then
      raise exception 'authority_unknown: SILO does not know how to check who may approve %', v_row.capability
        using errcode = 'insufficient_privilege';
    end if;
    raise exception 'not_permitted: you may not act on that in SILO'
      using errcode = 'insufficient_privilege';
  end if;

  v_edited := p_detail is not null and p_detail <> v_row.detail;

  update public.silo_action_requests
     set status = 'approved',
         approved_by = v_user,
         approved_at = now(),
         detail = coalesce(p_detail, detail),
         user_edited = user_edited or coalesce(v_edited, false),
         updated_at = now()
   where id = v_row.id and status = 'proposed';

  return json_build_object('id', v_row.id, 'status', 'approved', 'replayed', false, 'user_edited', v_edited);
end;
$$;

comment on function public.silo_action_approve(uuid, jsonb) is
  'A person approves one open action in Ask SILO: records who and when, keeps any edit they made, refuses a stale, already-answered or unknown-outcome proposal, and is the only route from ''proposed'' towards running. The authority checked is the one the capability row declares, and a capability whose authority this function does not recognise is refused. 20261205150000.';

revoke all on function public.silo_action_approve(uuid, jsonb) from public, anon, silo_revoked;
grant execute on function public.silo_action_approve(uuid, jsonb) to authenticated;

-- -- 6. Settling, now able to say "nobody knows" -----------------------------

-- Same function. 'unknown' joins the outcomes it accepts, and it is the one
-- outcome that leaves the action in 'unknown' rather than 'failed'.
create or replace function public.silo_action_run_settle(
  p_run_id uuid,
  p_outcome text,
  p_evidence text default null,
  p_error text default null,
  p_result jsonb default null,
  p_as_of timestamptz default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_run    public.silo_action_runs;
  v_status text;
begin
  if p_outcome not in ('ok', 'error', 'refused', 'timeout', 'unknown') then
    raise exception 'invalid_outcome: %', p_outcome using errcode = 'check_violation';
  end if;

  update public.silo_action_runs
     set outcome = p_outcome,
         evidence = left(nullif(btrim(coalesce(p_evidence, '')), ''), 500),
         error = left(nullif(btrim(coalesce(p_error, '')), ''), 2000),
         as_of = coalesce(p_as_of, now()),
         finished_at = now()
   where id = p_run_id
     and outcome = 'running'
  returning * into v_run;

  if v_run.id is null then
    -- Already settled: the first settlement stands. A late second one is not
    -- allowed to rewrite what happened.
    select * into v_run from public.silo_action_runs where id = p_run_id;
    if v_run.id is null then
      raise exception 'unknown_run: no such run' using errcode = 'check_violation';
    end if;
    return json_build_object('run_id', v_run.id, 'outcome', v_run.outcome, 'replayed', true);
  end if;

  -- 'ok' settles the action done. 'unknown' settles it unknown, which is the
  -- honest state when the far side broke off after SILO asked it to act.
  -- Anything else is failed with the reason. None of the three is retried
  -- silently.
  v_status := case p_outcome
                when 'ok' then 'done'
                when 'unknown' then 'unknown'
                else 'failed'
              end;

  update public.silo_action_requests
     set status = v_status,
         settled_at = now(),
         result = coalesce(p_result, result),
         error = case when p_outcome = 'ok' then null
                      else left(nullif(btrim(coalesce(p_error, '')), ''), 2000) end,
         updated_at = now()
   where id = v_run.action_request_id;

  return json_build_object('run_id', v_run.id, 'outcome', p_outcome, 'action_status', v_status, 'replayed', false);
end;
$$;

comment on function public.silo_action_run_settle(uuid, text, text, text, jsonb, timestamptz) is
  'Settles one attempt and its action: ''ok'' with the evidence a person can look up, ''unknown'' where the far side may or may not have acted, anything else failed with the reason. The first settlement stands, and no outcome is retried silently. 20261205150000.';

revoke all on function public.silo_action_run_settle(uuid, text, text, text, jsonb, timestamptz)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_action_run_settle(uuid, text, text, text, jsonb, timestamptz) to service_role;

-- -- 7. Recording what was created, and recovering it ------------------------

-- The write's own reply, recorded. Called with the service role right after a
-- run settles ok, so the link is on the action from the first moment.
create or replace function public.silo_action_record_external(
  p_action_id uuid,
  p_marker text,
  p_external_id text default null,
  p_external_url text default null,
  p_recovered boolean default false)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_action public.silo_action_requests;
  v_id     uuid;
begin
  select * into v_action from public.silo_action_requests where id = p_action_id;
  if v_action.id is null then
    raise exception 'unknown_action: no such action' using errcode = 'check_violation';
  end if;
  if coalesce(p_external_id, p_external_url) is null then
    raise exception 'nothing_to_record: a record needs an id or a link' using errcode = 'check_violation';
  end if;

  insert into public.silo_action_external_records
    (company_entity_id, action_request_id, marker, external_id, external_url, recovered)
  values
    (v_action.company_entity_id, p_action_id, btrim(p_marker),
     left(nullif(btrim(coalesce(p_external_id, '')), ''), 200),
     left(nullif(btrim(coalesce(p_external_url, '')), ''), 1000),
     coalesce(p_recovered, false))
  on conflict (action_request_id) do update
     -- A later read may learn the link for a record whose id was already
     -- known, so each column is filled where it was empty and never blanked.
     set external_id = coalesce(public.silo_action_external_records.external_id, excluded.external_id),
         external_url = coalesce(public.silo_action_external_records.external_url, excluded.external_url),
         recovered = public.silo_action_external_records.recovered or excluded.recovered
  returning id into v_id;

  return json_build_object('id', v_id);
end;
$$;

comment on function public.silo_action_record_external(uuid, text, text, text, boolean) is
  'Records the record an approved action created outside SILO, by its marker. One row per action: a replay or a later recovery fills what was missing and never blanks what was already known. 20261205150000.';

revoke all on function public.silo_action_record_external(uuid, text, text, text, boolean)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_action_record_external(uuid, text, text, text, boolean) to service_role;

-- THE ONLY ROUTE OUT OF 'unknown'. It moves the action to 'done' and the run
-- to 'ok' only when a read found the record the write would have created, and
-- it refuses any run that is not unknown -- so recovery can never turn a
-- refusal, an error or a running attempt into a success.
create or replace function public.silo_action_recover_unknown(
  p_action_id uuid,
  p_marker text,
  p_evidence text,
  p_external_id text default null,
  p_external_url text default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_action public.silo_action_requests;
  v_run_id uuid;
begin
  select * into v_action
    from public.silo_action_requests
   where id = p_action_id
   for update;
  if v_action.id is null then
    raise exception 'unknown_action: no such action' using errcode = 'check_violation';
  end if;
  if v_action.status <> 'unknown' then
    raise exception 'not_unknown: that action is %, so there is nothing to recover', v_action.status
      using errcode = 'check_violation';
  end if;
  if coalesce(p_external_id, p_external_url) is null then
    raise exception 'nothing_to_record: a recovery needs the id or the link of what was found'
      using errcode = 'check_violation';
  end if;

  -- The attempt that ended unknown. Only that one is rewritten, and only from
  -- 'unknown' -- an attempt that refused or errored is a different claim about
  -- the world and is left exactly as it was recorded.
  update public.silo_action_runs
     set outcome = 'ok',
         evidence = left(btrim(p_evidence), 500),
         error = null,
         finished_at = coalesce(finished_at, now())
   where action_request_id = p_action_id
     and outcome = 'unknown'
  returning id into v_run_id;
  if v_run_id is null then
    raise exception 'no_unknown_attempt: that action has no attempt with an unknown outcome'
      using errcode = 'check_violation';
  end if;

  perform public.silo_action_record_external(
    p_action_id, p_marker, p_external_id, p_external_url, true);

  update public.silo_action_requests
     set status = 'done',
         error = null,
         settled_at = coalesce(settled_at, now()),
         updated_at = now()
   where id = p_action_id;

  return json_build_object('action_id', p_action_id, 'run_id', v_run_id, 'status', 'done', 'recovered', true);
end;
$$;

comment on function public.silo_action_recover_unknown(uuid, text, text, text, text) is
  'Resolves an action whose outcome nobody knew, after a READ found the record its write would have created by SILO''s own marker. The only route from ''unknown'' to ''done''; it refuses an action in any other state and an attempt with any other outcome, so it cannot manufacture a success. 20261205150000.';

revoke all on function public.silo_action_recover_unknown(uuid, text, text, text, text)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_action_recover_unknown(uuid, text, text, text, text) to service_role;

select public.attach_stamp_company_entity_id_triggers();

-- -- 8. A required input the server insists on, kept per connection ----------
--
-- The generic form of the sending-address problem (20261205060000). A tool's
-- published schema can REQUIRE a property SILO has no value for and must never
-- invent -- a tracker's team, a list, a project. action-registry.mjs refuses to
-- guess one, so the chat asks for it once, quoting the server's own property
-- name, and keeps the answer here. After that the write is built with no model.
--
-- Keyed by tool name so two tools on one connection cannot overwrite each
-- other's defaults. A value is NEVER a credential: the check below refuses a
-- property whose name reads like one, because this column is readable by the
-- person through a view and a token must only ever live in auth_token.
alter table public.silo_mcp_connections
  add column if not exists tool_defaults jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'silo_mcp_connections_tool_defaults_shape'
                    and conrelid = 'public.silo_mcp_connections'::regclass) then
    alter table public.silo_mcp_connections
      add constraint silo_mcp_connections_tool_defaults_shape
      check (jsonb_typeof(tool_defaults) = 'object'
             and pg_column_size(tool_defaults) <= 8192);
  end if;
end $$;

comment on column public.silo_mcp_connections.tool_defaults is
  'Per tool, the required arguments SILO cannot derive and must not invent -- {"create_issue": {"teamId": "..."}}. Asked once in Ask SILO, quoting the server''s own property name, and kept here so later writes need no model. Never a credential: the setter refuses a property whose name reads like one, because this is readable by the person through silo_mcp_connection_defaults_v while a token is not. 20261205150000.';

grant select (tool_defaults) on public.silo_mcp_connections to authenticated;

-- Its own view, for the reason the sender column has its own: the big
-- connections view is a shared surface that more than one change rebuilds, and
-- `create or replace view` can only append.
create or replace view public.silo_mcp_connection_defaults_v
with (security_invoker = true) as
select c.id,
       c.tool_defaults
  from public.silo_mcp_connections c
 where c.company_entity_id = public.active_company_id()
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());

comment on view public.silo_mcp_connection_defaults_v is
  'The stored per-tool default arguments for the connections the caller may use in the active workspace. A view of its own rather than a column on silo_mcp_connections_v, because that view is rebuilt by more than one change. security_invoker, so the table''s own RLS applies, and the stored token is not readable through it. 20261205150000.';

grant select on public.silo_mcp_connection_defaults_v to authenticated;

create or replace function public.silo_mcp_connection_set_tool_default(
  p_id uuid,
  p_tool text,
  p_property text,
  p_value text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company  uuid := public.active_company_id();
  v_tool     text := nullif(btrim(coalesce(p_tool, '')), '');
  v_property text := nullif(btrim(coalesce(p_property, '')), '');
  v_value    text := nullif(btrim(coalesce(p_value, '')), '');
  v_conn     public.silo_mcp_connections;
begin
  if v_company is null then
    raise exception 'no_active_company: pick a workspace first' using errcode = 'check_violation';
  end if;
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;
  if v_tool is null or v_property is null or v_value is null then
    raise exception 'incomplete: say which tool, which argument and what value'
      using errcode = 'check_violation';
  end if;
  if length(v_property) > 80 or v_property !~ '^[A-Za-z_][A-Za-z0-9_.-]*$' then
    raise exception 'property_invalid: that is not an argument name' using errcode = 'check_violation';
  end if;
  if length(v_value) > 500 then
    raise exception 'value_too_long: that value is too long to keep as a default'
      using errcode = 'check_violation';
  end if;
  -- A credential does not live here. This column is readable by the person
  -- through a view; auth_token is not, and that distinction is the whole
  -- reason the token sits where it sits.
  if lower(v_property) ~ '(token|secret|password|passwd|credential|apikey|api_key|private_key|authorization)' then
    raise exception 'not_a_credential_store: % cannot be kept as a tool default -- a sign-in belongs to the connection itself', v_property
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_conn
    from public.silo_mcp_connections
   where id = p_id and company_entity_id = v_company;
  if not found then
    raise exception 'unknown_connection: no such connection in this workspace'
      using errcode = 'check_violation';
  end if;
  if v_conn.owner_user_id is not null and v_conn.owner_user_id <> auth.uid() then
    raise exception 'not_permitted: that connection belongs to somebody else'
      using errcode = 'insufficient_privilege';
  end if;
  if v_conn.owner_user_id is null and not public.is_admin_user() then
    raise exception 'not_permitted: only an admin can change a shared connection'
      using errcode = 'insufficient_privilege';
  end if;
  -- A default is only kept for a tool this workspace has already allowed. A
  -- default for a tool nobody allowed is an argument for a call that cannot
  -- happen, and it would let this RPC store arbitrary text under any name.
  if not (v_tool = any (coalesce(v_conn.tool_allowlist, array[]::text[]))
          or v_tool = any (coalesce(v_conn.write_allowlist, array[]::text[]))) then
    raise exception 'tool_not_allowed: % is not a tool this connection is allowed to be asked for', v_tool
      using errcode = 'insufficient_privilege';
  end if;

  update public.silo_mcp_connections
     -- jsonb_set does NOT create an intermediate object, even with
     -- create_missing: a path into a tool nothing is stored for yet would
     -- return the document unchanged and this RPC would answer true having
     -- saved nothing. So the tool's own object is ensured first.
     set tool_defaults = jsonb_set(
           case when jsonb_typeof(coalesce(tool_defaults, '{}'::jsonb) -> v_tool) = 'object'
                  then coalesce(tool_defaults, '{}'::jsonb)
                else coalesce(tool_defaults, '{}'::jsonb) || jsonb_build_object(v_tool, '{}'::jsonb)
           end,
           array[v_tool, v_property],
           to_jsonb(v_value),
           true),
         updated_at = now()
   where id = p_id
     and company_entity_id = v_company
     and coalesce(tool_defaults #>> array[v_tool, v_property], '') <> v_value;

  return found;
end;
$$;

comment on function public.silo_mcp_connection_set_tool_default(uuid, text, text, text) is
  'Keeps one required argument SILO cannot derive for one allowed tool on one connection -- asked once in Ask SILO, quoting the server''s own property name. Refuses a tool the workspace has not allowed, somebody else''s connection, a shared connection for a non-admin, a workspace without the actions flag, and any property whose name reads like a credential. Returns whether the stored value changed. 20261205150000.';

revoke all on function public.silo_mcp_connection_set_tool_default(uuid, text, text, text)
  from public, anon, silo_revoked;
grant execute on function public.silo_mcp_connection_set_tool_default(uuid, text, text, text) to authenticated;

-- -- 9. Self-check, in the same request --------------------------------------
-- The privileges and shapes this file is responsible for, asked of the live
-- catalog rather than assumed.
do $$
begin
  if not has_function_privilege('authenticated', 'public.silo_mcp_connection_set_tool_default(uuid, text, text, text)', 'execute') then
    raise exception 'BROKEN: authenticated cannot call silo_mcp_connection_set_tool_default';
  end if;
  if has_function_privilege('anon', 'public.silo_mcp_connection_set_tool_default(uuid, text, text, text)', 'execute') then
    raise exception 'BROKEN: anon can call silo_mcp_connection_set_tool_default';
  end if;
  if has_function_privilege('authenticated', 'public.silo_action_recover_unknown(uuid, text, text, text, text)', 'execute') then
    raise exception 'BROKEN: authenticated can call silo_action_recover_unknown -- only the runner may resolve an unknown';
  end if;
  if has_function_privilege('authenticated', 'public.silo_action_record_external(uuid, text, text, text, boolean)', 'execute') then
    raise exception 'BROKEN: authenticated can call silo_action_record_external';
  end if;
  if exists (select 1 from information_schema.column_privileges
              where grantee in ('authenticated', 'anon') and table_schema = 'public'
                and table_name = 'silo_mcp_connections' and column_name = 'auth_token') then
    raise exception 'BROKEN: a browser role can read silo_mcp_connections.auth_token';
  end if;
  -- Every capability an action row can carry must be a row in the registry,
  -- and every registry authority must be one the approval function knows.
  if exists (select 1 from public.silo_action_capabilities
              where authority not in ('po_status', 'task_edit', 'local_only')) then
    raise exception 'BROKEN: a capability declares an authority silo_action_approve does not check';
  end if;
  if (select count(*) from public.silo_action_capabilities where active) < 3 then
    raise exception 'BROKEN: the capability registry is missing a seeded row';
  end if;
end $$;
