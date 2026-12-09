-- Routines become RULES, not replays of one item.
--
-- Blake, 2026-12-08 23:28, verbatim: "routines calling out very specific
-- items, shouldn't it be more generic? like if it was forwarding a PO or
-- senidng PO or creating task, it wouldn't routinely 'create
-- pilot-tracker-001' that would be duplicative routine and wierd setup." And
-- again on 2026-12-09, after the plan was signed off: "definitely don't want
-- to lock to single items."
--
-- 20261208230000 shipped the record, the clock and the raise, and a routine
-- there was ONE card kept verbatim -- so it replayed that card's own record
-- every morning. This file makes the clock incapable of that: a clock routine
-- now carries a FINDER instead of a record, and a CHECK refuses one that names
-- a record at all. Keeping a single card survives only as a PIN (firing
-- 'manual'), which is a thing somebody presses, not a thing the clock does.
--
-- THE SHAPE: clock + finder + action + once per record.
--   * the finder asks which records match NOW;
--   * records this routine already carried out are never raised again
--     (silo_routine_record_runs), and neither is one with a card waiting;
--   * one firing raises ONE card covering every new match, as the batch cards
--     from 20261207180000 already do, capped at 25 oldest-first;
--   * nothing matching is recorded as 'nothing_matched' and raises no card.
--
-- WHERE FINDERS COME FROM, and why it is safe for them to be SQL in a row:
-- Blake, 2026-12-08 23:43, "yeah short silo savvy list would be good". They
-- are a short list WE write, seeded here, and there is no INSERT, UPDATE or
-- DELETE policy on the table and no RPC that writes one -- a person chooses a
-- sentence, never SQL. The rows are data rather than code so that a company
-- whose purchase orders work differently gets its own sentence in a later
-- migration without a company branch in shared code, which is the project
-- rule. A CHECK still holds every row to SELECT-only text that scopes itself
-- by company, because a row with the wrong shape should fail to exist rather
-- than fail at 7 AM.
--
-- WHAT IT CAN ACT ON. Two faults found in the capability list while preflighting
-- this (both in the DATA, both meaning the card could never have worked):
--   * set_payment_request_state declared column `status`. payment_requests has
--     no such column -- it is `workflow_status` -- so every apply would have
--     raised on the catalog check. Its three offered values were not in that
--     column's CHECK either.
--   * set_task_stage offered not_started / in_progress / blocked / complete.
--     v2/tasks.html writes open / in-progress / done, and launch_tasks has
--     never held any of the other four. So "a tracker issue for every task
--     that goes blocked" could never have matched a row.
-- Both are corrected here, and four new capabilities are added -- requests,
-- concepts, marketing tests and shipment bookings -- each one a row on the
-- machinery 20261207060000 already has, which is what "the capability list is
-- data" was for. Creating a record (a purchase order, a task, a receipt
-- draft) is NOT a row: it needs an apply path of its own, and is deliberately
-- not in this file.
--
-- ONE AUTHORITY IS ADDED, and one duplication is removed. silo_action_approve
-- held the authority CASE twice and silo_action_authority_ok (20261208230000)
-- held a third copy for the clock. A new authority therefore had to be added
-- in three places or it would be refused in one of them -- a fault waiting to
-- happen. Approve now ASKS silo_action_authority_ok, so there is one CASE.

-- ---------------------------------------------------------------------------
-- 1. An authority for SILO's own work records
-- ---------------------------------------------------------------------------
-- The operational pages (requests, launches, concepts, tests, bookings) are
-- used by members, not only admins, and each has its own RLS. So this gate
-- asks the two things the APPROVAL needs: is this person a working member of
-- this workspace, and is the row one of this workspace's own. It is not the
-- security boundary -- silo_action_apply_record_write is SECURITY INVOKER, so
-- an RLS-refused UPDATE changes zero rows and the card settles failed rather
-- than done. It is what stops a card being OFFERED to somebody who could not
-- carry it out.
--
-- The table is the capability's own target_table, and it must be one an active
-- capability declares, so this cannot be turned into a probe for the existence
-- of an arbitrary row in an arbitrary table.
create or replace function public.silo_action_may_edit_work_record(
  p_user    uuid,
  p_company uuid,
  p_target  uuid,
  p_table   text
) returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_is_member boolean;
  v_exists    boolean;
begin
  if p_user is null or p_company is null or p_target is null then return false; end if;
  if coalesce(p_table, '') !~ '^[a-z_][a-z0-9_]{0,62}$' then return false; end if;

  -- Only a table some active capability names. A declaration is the only way
  -- a table gets here.
  if not exists (
    select 1 from public.silo_action_capabilities c
     where c.active and c.target_table = p_table
  ) then
    return false;
  end if;

  -- A working member of THIS workspace. Roles are per company
  -- (entity_memberships), falling back to the legacy global role only where
  -- there is no membership, which is the rule the rest of SILO follows.
  -- 'viewer' is deliberately out of the membership list: a viewer approving a
  -- change is not a thing. The legacy global list is the app_role ENUM's own
  -- four values (owner, admin, user, executive), compared as text because
  -- profiles.role is an ENUM.
  select exists (
    select 1
      from public.profiles p
      left join public.entity_memberships em
        on em.user_id = p.id and em.entity_id = p_company
     where p.id = p_user
       and p.is_active = true
       and case when em.role is not null
                then em.role in ('owner_admin', 'admin', 'member')
                else p.role::text in ('owner', 'admin', 'executive', 'user')
           end
  ) into v_is_member;
  if not v_is_member then return false; end if;

  -- And the row is this workspace's. Catalog-checked, %I-quoted, both values
  -- bound.
  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = p_table
       and c.column_name = 'company_entity_id'
  ) then
    return false;
  end if;

  execute format(
    'select exists (select 1 from public.%I where id = $1 and company_entity_id = $2)', p_table)
    into v_exists
    using p_target, p_company;

  return coalesce(v_exists, false);
end;
$$;

comment on function public.silo_action_may_edit_work_record(uuid, uuid, uuid, text) is
  'Whether a named person may be OFFERED a change to one of SILO''s own work records in a named workspace: a working member of that workspace (viewer excluded), and the row is that workspace''s own in a table some active capability declares. Not the boundary -- the write is SECURITY INVOKER, so RLS still decides and a refused write settles failed. 20261209190000.';

revoke all on function public.silo_action_may_edit_work_record(uuid, uuid, uuid, text) from public, anon;
-- Server only, for the same reason silo_action_authority_ok is: it is a definer
-- probe that answers about a named person, a named company and a named row.
revoke all on function public.silo_action_may_edit_work_record(uuid, uuid, uuid, text) from authenticated;

-- ---------------------------------------------------------------------------
-- 2. One authority CASE, asked by everything
-- ---------------------------------------------------------------------------
-- The new authority goes in silo_action_authority_ok, and silo_action_approve
-- is rewritten to ASK it rather than hold its own two copies. That is the
-- whole point: before this, adding an authority meant editing three CASEs, and
-- missing one meant either a card nobody could approve or -- worse -- a clock
-- that refused to raise what approve would have allowed.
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

  -- A capability that names a SILO table must be given a record.
  if v_cap.target_table is not null and p_target is null then return false; end if;

  return case v_cap.authority
           when 'po_status'            then public.silo_api_may_set_po_status(p_user, p_company, p_target)
           when 'task_edit'            then public.silo_action_may_create_tracker_issue(p_user, p_company, p_target)
           when 'payment_request_edit' then public.silo_action_may_edit_payment_request(p_user, p_company, p_target)
           when 'connection_write'     then public.silo_action_may_call_connection_tool(p_user, p_company, p_connection)
           when 'work_record_edit'     then public.silo_action_may_edit_work_record(p_user, p_company, p_target, v_cap.target_table)
           when 'local_only'           then true
           else null
         end;
end;
$$;

comment on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid) is
  'Whether a NAMED person may act on a capability in a named workspace. THE one authority CASE: silo_action_approve asks it about the approver and the clock asks it about the routine''s owner, so an authority cannot be recognised in one path and unknown in the other. NULL means unrecognised, which every caller treats as no. 20261209190000 added work_record_edit and made approve ask this.';

revoke all on function public.silo_action_authority_ok(uuid, uuid, text, uuid, uuid)
  from public, anon, authenticated;

alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_authority_check;
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_authority_check
    check (authority in ('po_status', 'task_edit', 'local_only', 'payment_request_edit',
                         'connection_write', 'work_record_edit'));

-- ---------------------------------------------------------------------------
-- 3. Approval asks the one authority question
-- ---------------------------------------------------------------------------
-- Recreated in full because that is how a function is changed, but ONLY the
-- two authority CASEs are gone -- every guard 20261205150000 and 20261207180000
-- put here is still here, word for word, and CONTRACT_GUARDS_RECOPIED in
-- scripts/tests/ask-silo-actions-database.test.mjs is what proves it.
create or replace function public.silo_action_approve(p_id uuid, p_detail jsonb default null::jsonb)
returns json
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_company uuid := public.active_company_id();
  v_user    uuid := auth.uid();
  v_row     public.silo_action_requests;
  v_cap     public.silo_action_capabilities;
  v_edited  boolean;
  v_ok      boolean;
  v_targets integer := 0;
  v_target  record;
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

  select count(*) into v_targets
    from public.silo_action_request_targets
   where action_id = v_row.id and status = 'pending';

  -- The capability's own authority, checked against the APPROVER -- not the
  -- person who asked the question, and not the model. A capability whose
  -- authority this function does not know is REFUSED, not waved through: an
  -- unrecognised gate must fail closed, because the alternative is a new
  -- capability row quietly granting itself to everyone.
  if v_cap.target_table is not null and v_row.target_id is null and v_targets = 0 then
    raise exception 'not_permitted: that action names nothing in SILO to act on'
      using errcode = 'insufficient_privilege';
  end if;

  -- EVERY RECORD ON THE CARD, one at a time. The gate is per record (whose
  -- purchase order, whose task), so a card of six is approvable only where
  -- all six are this person's to move. The first one that is not refuses the
  -- card and names it, and nothing is approved.
  if v_targets > 0 then
    for v_target in
      select t.target_id, t.label
        from public.silo_action_request_targets t
       where t.action_id = v_row.id and t.status = 'pending'
       order by t.created_at, t.id
    loop
      -- ONE authority CASE, and it is not here: silo_action_authority_ok holds
      -- it, and the clock asks the same function about the routine's owner.
      -- NULL still means "SILO does not know how to check this", which the
      -- lines below refuse rather than wave through.
      v_ok := public.silo_action_authority_ok(
                v_user, v_company, v_row.capability, v_target.target_id, v_row.connection_id);
      if v_ok is null then
        raise exception 'authority_unknown: SILO does not know how to check who may approve %', v_row.capability
          using errcode = 'insufficient_privilege';
      end if;
      if v_ok is not true then
        raise exception 'not_permitted: you may not act on % in SILO, so this card cannot be approved. Take it off the card and press again.',
          coalesce(v_target.label, 'one of those records')
          using errcode = 'insufficient_privilege';
      end if;
    end loop;
  else
    -- The same one question, about the card's own record (or, for a tool card,
    -- its connection -- silo_action_authority_ok judges whichever the
    -- capability declares).
    v_ok := public.silo_action_authority_ok(
              v_user, v_company, v_row.capability, v_row.target_id, v_row.connection_id);
    if v_ok is not true then
      if v_ok is null then
        raise exception 'authority_unknown: SILO does not know how to check who may approve %', v_row.capability
          using errcode = 'insufficient_privilege';
      end if;
      raise exception 'not_permitted: you may not act on that in SILO'
        using errcode = 'insufficient_privilege';
    end if;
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

  return json_build_object('id', v_row.id, 'status', 'approved', 'replayed', false,
                           'user_edited', v_edited, 'records', greatest(v_targets, 1));
end;
$function$;

comment on function public.silo_action_approve(uuid, jsonb) is
  'A person approves one open action in Ask SILO: records who and when, keeps any edit they made, refuses a stale, already-answered or unknown-outcome proposal, and is the only route from ''proposed'' towards running. The capability''s authority is checked against the approver for EVERY record on the card, by silo_action_authority_ok -- the one CASE -- so a card is approvable only where all of it is theirs, and an authority nobody recognises is refused. 20261209190000 made it ask that function.';

-- ---------------------------------------------------------------------------
-- 4. The capability list, corrected and widened
-- ---------------------------------------------------------------------------
-- All data. No machinery: every row below is the declaration
-- 20261207060000 already reads -- a question, a column, the words a person
-- calls the record by, and the values the column may be given.

-- 4a. THE TWO FAULTS. Both are the same class: a declaration written from what
-- the column was expected to hold rather than from what it holds.

-- payment_requests has no `status` column at all; the workflow lives in
-- `workflow_status`. Its own CHECK is
-- new / in_review / needs_info / approved / processing / paid / rejected /
-- cancelled, and only the first three are a step rather than a decision about
-- money -- approving, paying, rejecting and cancelling stay a person's, which
-- is the same line can_manage_client_invoices() draws elsewhere.
update public.silo_action_capabilities
   set record_write = jsonb_build_object(
         'ask', 'Move it to',
         'column', 'workflow_status',
         'find_by', 'invoice_number',
         'names', jsonb_build_array('payment request', 'bill', 'invoice'),
         'options', jsonb_build_array(
           jsonb_build_object('value', 'in_review',  'label', 'In review'),
           jsonb_build_object('value', 'needs_info', 'label', 'Needs info')
         ))
 where capability = 'set_payment_request_state';

-- launch_tasks.status holds what v2/tasks.html writes: open, in-progress,
-- done. There is no CHECK on the column, which is exactly why the wrong four
-- words sat here unnoticed -- nothing refused them, they simply never matched
-- a row.
update public.silo_action_capabilities
   set record_write = jsonb_build_object(
         'ask', 'Move it to',
         'column', 'status',
         'find_by', 'task_title',
         'names', jsonb_build_array('task'),
         'options', jsonb_build_array(
           jsonb_build_object('value', 'open',        'label', 'Open'),
           jsonb_build_object('value', 'in-progress', 'label', 'In progress'),
           jsonb_build_object('value', 'done',        'label', 'Done')
         ))
 where capability = 'set_task_stage';

-- The same three words in the follow-up create_tracker_issue offers once the
-- outside write worked. 'in_progress' was never a value either.
update public.silo_action_capabilities
   set follow_up = jsonb_build_object(
         'ask', 'Anything to change on the task in SILO?',
         'column', 'status',
         'done_value', 'done',
         'options', jsonb_build_array(
           jsonb_build_object('value', 'in-progress', 'label', 'Mark it in progress'),
           jsonb_build_object('value', 'done',        'label', 'Mark it done')
         ))
 where capability = 'create_tracker_issue';

-- 4b. FOUR MORE THINGS A ROUTINE CAN ACT ON. Each is a page people already
-- work in, each column is one a person moves by hand today, and in each the
-- values that are somebody's judgement are left off the list:
--   * a concept is never moved to 'approved' here -- that is Product Studio's
--     Ready-for-PO gate;
--   * a test is never 'concluded' -- its own CHECK requires an outcome and a
--     written result, which is a person writing something;
--   * a booking is never 'Arrived' -- units arriving is a receipt, recorded
--     against the lines, not a status somebody flips.
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, needs_connection, proof_kind, active, record_write)
values
  ('set_request_status', 'request', 'work_record_edit', 'mail_items', false, 'none', true,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'find_by', 'subject',
     'names', jsonb_build_array('request', 'mail item', 'mail'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'open',     'label', 'Open'),
       jsonb_build_object('value', 'done',     'label', 'Done'),
       jsonb_build_object('value', 'archived', 'label', 'Archived')))),

  ('set_concept_status', 'product concept', 'work_record_edit', 'product_concepts', false, 'none', true,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'find_by', 'title',
     'names', jsonb_build_array('concept', 'product concept'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'draft',    'label', 'Draft'),
       jsonb_build_object('value', 'archived', 'label', 'Archived')))),

  ('set_marketing_test_status', 'marketing test', 'work_record_edit', 'marketing_tests', false, 'none', true,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'find_by', 'title',
     'names', jsonb_build_array('test', 'marketing test'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'running',   'label', 'Running'),
       jsonb_build_object('value', 'reading',   'label', 'Reading results'),
       jsonb_build_object('value', 'abandoned', 'label', 'Abandoned')))),

  ('set_booking_status', 'shipment booking', 'work_record_edit', 'shipment_bookings', false, 'none', true,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'find_by', 'booking_ref',
     'names', jsonb_build_array('booking', 'shipment booking', 'container'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'Booked',     'label', 'Booked'),
       jsonb_build_object('value', 'In Transit', 'label', 'In transit'),
       jsonb_build_object('value', 'Delayed',    'label', 'Delayed'),
       jsonb_build_object('value', 'Closed',     'label', 'Closed'))))
on conflict (capability) do update
   set noun = excluded.noun,
       authority = excluded.authority,
       target_table = excluded.target_table,
       needs_connection = excluded.needs_connection,
       proof_kind = excluded.proof_kind,
       record_write = excluded.record_write;

-- ---------------------------------------------------------------------------
-- 5. The finders
-- ---------------------------------------------------------------------------
-- A finder is a sentence, a value and the read behind it. The sentence is what
-- a person picks; the read is ours.
--
-- company_entity_id NULL means SILO ships it to every workspace. A row WITH a
-- company is that company's own sentence -- which is how a company whose
-- purchase-order steps are its own gets a PO rule without a company name ever
-- appearing in shared code. That is also why no finder ships for
-- set_po_status: po_status_options is company data, so no shipped row could
-- name a step that exists everywhere, while mail_items, product_concepts,
-- marketing_tests, payment_requests and shipment_bookings all carry SILO's own
-- CHECK-constrained vocabulary and can.
--
-- THE READ IS SQL IN A ROW, and these are the four things that make that safe:
--   1. nothing writes this table. No INSERT, UPDATE or DELETE policy, no RPC,
--      no grant beyond SELECT. A row arrives in a reviewed migration.
--   2. a CHECK holds every row to one SELECT, with no semicolon and no write
--      word, that scopes itself with `company_entity_id = $1`.
--   3. the clock runs it wrapped -- `select id, label from (<read>) f` -- so it
--      must produce exactly those two columns and cannot bring anything else
--      back.
--   4. it runs in a SECURITY DEFINER function, so `$1` IS the tenant boundary,
--      the same way the repository's deliberate definer wrappers carry an
--      explicit company predicate. The CHECK in (2) is what keeps that true.
create table if not exists public.silo_routine_finders (
  id uuid primary key default gen_random_uuid(),
  finder_key text not null unique,
  -- NULL = every workspace. A company's own sentence names that company.
  company_entity_id uuid references public.entities(id) on delete cascade,
  capability text not null references public.silo_action_capabilities(capability),

  -- What the person reads and picks. No capability id, no column name, no SQL.
  sentence text not null,
  -- What the card writes, and it must still be a value the capability offers:
  -- silo_action_apply_record_write checks that at apply time, so a finder
  -- naming a withdrawn step fails there rather than writing it.
  becomes text not null,

  -- The one number a person may tune, with its own bounds.
  param_label text,
  param_default integer,
  param_min integer,
  param_max integer,

  query text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),

  constraint silo_routine_finders_sentence_len
    check (length(btrim(sentence)) between 8 and 160),
  constraint silo_routine_finders_becomes_len
    check (length(btrim(becomes)) between 1 and 80),
  constraint silo_routine_finders_param_shape check (
    (param_label is null and param_default is null and param_min is null and param_max is null)
    or (param_label is not null and param_default is not null
        and param_min is not null and param_max is not null
        and param_min >= 0 and param_max > param_min and param_max <= 3650
        and param_default between param_min and param_max)
  ),
  -- SELECT-only, one statement, self-scoping. A write word is matched on word
  -- boundaries so that `updated_at` and `order by created_at` are not caught.
  constraint silo_routine_finders_query_shape check (
    length(query) between 20 and 2000
    and query ~* '^\s*select\s'
    and position(';' in query) = 0
    and position('company_entity_id = $1' in query) > 0
    and query !~* '\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|lo_import|lo_export)\y'
  )
);

comment on table public.silo_routine_finders is
  'The short list of rules a routine may be built on: a plain sentence, the value the card writes, one tunable number, and the read that says which records match now. Written only by migration -- there is no policy or RPC that writes a row, so a person picks a sentence and never SQL. company_entity_id NULL ships it to every workspace; a row with a company is that company''s own sentence, which is how a company-specific rule exists without a company branch in shared code. 20261209190000.';
comment on column public.silo_routine_finders.query is
  'One SELECT returning id and label, scoped by company_entity_id = $1, with $2 the tunable number. Run wrapped (select id, label from (...) f) inside a SECURITY DEFINER function, so $1 IS the tenant boundary -- which is what the CHECK on this column exists to keep true.';

create index if not exists silo_routine_finders_pick_idx
  on public.silo_routine_finders (capability, finder_key)
  where active;

alter table public.silo_routine_finders enable row level security;

drop policy if exists silo_routine_finders_select on public.silo_routine_finders;
-- A workspace sees the rules SILO ships plus its own. No write policy at all.
create policy silo_routine_finders_select on public.silo_routine_finders
  for select to authenticated
  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));

revoke all on table public.silo_routine_finders from anon;
grant select on table public.silo_routine_finders to authenticated;
revoke insert, update, delete on table public.silo_routine_finders from authenticated;

-- The five SILO ships. Each one is something an operations person does by
-- hand: tidy what is finished, move on what has gone past its own date.
insert into public.silo_routine_finders
  (finder_key, capability, sentence, becomes, param_label, param_default, param_min, param_max, query)
values
  ('requests_done_not_archived', 'set_request_status',
   'every request finished more than N days ago and still not archived', 'archived',
   'days since it was finished', 30, 1, 365,
   'select m.id, left(coalesce(nullif(btrim(m.subject), ''''), ''request''), 200) as label
      from public.mail_items m
     where m.company_entity_id = $1
       and m.status = ''done''
       and m.updated_at < (now() - make_interval(days => $2))
     order by m.updated_at'),

  ('concepts_stale_draft', 'set_concept_status',
   'every product concept still a draft more than N days after it was written', 'archived',
   'days as a draft', 60, 7, 365,
   'select c.id, left(coalesce(nullif(btrim(c.title), ''''), ''concept''), 200) as label
      from public.product_concepts c
     where c.company_entity_id = $1
       and c.status = ''draft''
       and c.created_at < (now() - make_interval(days => $2))
     order by c.created_at'),

  ('tests_running_past_end', 'set_marketing_test_status',
   'every marketing test still running N days after the date it was due to end', 'reading',
   'days past its end date', 1, 0, 90,
   'select t.id, left(coalesce(nullif(btrim(t.title), ''''), ''test''), 200) as label
      from public.marketing_tests t
     where t.company_entity_id = $1
       and t.status = ''running''
       and t.ends_on is not null
       and t.ends_on < ((now() at time zone public.silo_company_timezone($1))::date - make_interval(days => $2))
     order by t.ends_on'),

  ('bookings_in_transit_past_eta', 'set_booking_status',
   'every container still in transit N days after the day it was due to arrive', 'Delayed',
   'days past its ETA', 3, 0, 120,
   'select b.id, left(coalesce(nullif(btrim(b.booking_ref), ''''), ''booking''), 200) as label
      from public.shipment_bookings b
     where b.company_entity_id = $1
       and b.status = ''In Transit''
       and b.eta is not null
       and b.eta < ((now() at time zone public.silo_company_timezone($1))::date - make_interval(days => $2))
     order by b.eta'),

  ('payment_requests_new_stale', 'set_payment_request_state',
   'every payment request still untouched N days after it arrived', 'in_review',
   'days since it arrived', 3, 1, 90,
   'select p.id, left(coalesce(nullif(btrim(p.invoice_number), ''''), p.vendor_name, ''payment request''), 200) as label
      from public.payment_requests p
     where p.company_entity_id = $1
       and p.workflow_status = ''new''
       and p.created_at < (now() - make_interval(days => $2))
     order by p.created_at')
on conflict (finder_key) do update
   set capability = excluded.capability,
       sentence = excluded.sentence,
       becomes = excluded.becomes,
       param_label = excluded.param_label,
       param_default = excluded.param_default,
       param_min = excluded.param_min,
       param_max = excluded.param_max,
       query = excluded.query,
       active = true;

-- ---------------------------------------------------------------------------
-- 6. Once per record, for good
-- ---------------------------------------------------------------------------
-- The whole difference between a rule and a nag. A record this routine has
-- already put on a card is never put on another one, however many mornings it
-- goes on matching -- so "every request finished more than 30 days ago" asks
-- once per request and then goes quiet, instead of asking again tomorrow about
-- the same forty.
--
-- It records the RAISE, not the outcome: a card the person refused is still a
-- record this routine already asked about, and asking again because they said
-- no is the behaviour this table exists to prevent.
create table if not exists public.silo_routine_record_runs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  routine_id uuid not null references public.silo_routines(id) on delete cascade,
  target_id uuid not null,
  action_id uuid references public.silo_action_requests(id) on delete set null,
  raised_at timestamptz not null default now()
);

comment on table public.silo_routine_record_runs is
  'One row per record a routine has already raised a card about, ever. The dedupe that makes a rule ask once per record rather than every morning. Records the raise and not the answer: a refusal is still an answer, and asking again because of it is the thing this prevents. 20261209190000.';

create unique index if not exists silo_routine_record_runs_once
  on public.silo_routine_record_runs (routine_id, target_id);

create index if not exists silo_routine_record_runs_company_idx
  on public.silo_routine_record_runs (company_entity_id, raised_at desc);

alter table public.silo_routine_record_runs enable row level security;

drop policy if exists silo_routine_record_runs_select on public.silo_routine_record_runs;
create policy silo_routine_record_runs_select on public.silo_routine_record_runs
  for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and exists (
      select 1 from public.silo_routines r
       where r.id = silo_routine_record_runs.routine_id
         and (r.created_by = auth.uid() or public.is_entity_admin(r.company_entity_id))
    )
  );

revoke all on table public.silo_routine_record_runs from anon;
grant select on table public.silo_routine_record_runs to authenticated;
revoke insert, update, delete on table public.silo_routine_record_runs from authenticated;

-- ---------------------------------------------------------------------------
-- 7. A clock routine is a RULE, by constraint
-- ---------------------------------------------------------------------------
alter table public.silo_routines
  add column if not exists finder_key text references public.silo_routine_finders(finder_key),
  add column if not exists finder_param integer;

comment on column public.silo_routines.finder_key is
  'The rule this routine runs. Required for firing = ''clock'': a clock routine finds its own records and may not name one. 20261209190000.';
comment on column public.silo_routines.finder_param is
  'The person''s answer to the finder''s one number, held inside the finder''s own bounds at save.';

-- THE CONSTRAINT BLAKE ASKED FOR, 2026-12-09: "definitely don't want to lock
-- to single items". A clock routine carries a finder and no record. Keeping one
-- card is still possible, as a PIN -- firing 'manual', which no clock reads.
alter table public.silo_routines
  drop constraint if exists silo_routines_clock_is_a_rule;
alter table public.silo_routines
  add constraint silo_routines_clock_is_a_rule check (
    (firing = 'clock' and finder_key is not null and target_id is null and target_table is null)
    or (firing = 'manual' and finder_key is null and finder_param is null)
  );

-- One rule per person per sentence, rather than per record: the old index was
-- keyed on target_id, which a rule does not have.
drop index if exists public.silo_routines_one_per_record;
create unique index if not exists silo_routines_one_per_rule
  on public.silo_routines (company_entity_id, created_by, finder_key)
  where finder_key is not null;
create unique index if not exists silo_routines_one_pin_per_record
  on public.silo_routines (company_entity_id, created_by, capability, target_id)
  where target_id is not null;

-- ---------------------------------------------------------------------------
-- 8. Keeping a rule
-- ---------------------------------------------------------------------------
-- A person picks a sentence, a number and a time. There is no card to copy,
-- because a rule is not about the record that happened to be on one.
create or replace function public.silo_routine_save_rule(
  p_finder_key text,
  p_param      integer default null,
  p_cadence    text default 'weekdays_0700',
  p_timezone   text default null,
  p_name       text default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user    uuid := auth.uid();
  v_company uuid := public.active_company_id();
  v_f       public.silo_routine_finders;
  v_cap     public.silo_action_capabilities;
  v_param   integer;
  v_tz      text;
  v_id      uuid;
begin
  if v_user is null or v_company is null then
    raise exception 'no_active_company: sign in and pick a workspace first' using errcode = 'check_violation';
  end if;
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;

  -- A rule this workspace is actually offered: one SILO ships, or one of its
  -- own. Another company's sentence is simply not there.
  select * into v_f from public.silo_routine_finders
   where finder_key = p_finder_key
     and active
     and (company_entity_id is null or company_entity_id = v_company);
  if v_f.finder_key is null then
    raise exception 'no_such_rule: SILO has no rule by that name here' using errcode = 'no_data_found';
  end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = v_f.capability and active;
  if v_cap.capability is null then
    raise exception 'capability_withdrawn: SILO no longer carries out %', v_f.capability
      using errcode = 'check_violation';
  end if;
  if v_cap.record_write is null then
    raise exception 'not_a_record_rule: % changes nothing in SILO', v_f.capability
      using errcode = 'check_violation';
  end if;

  -- THE OWNER'S AUTHORITY, now rather than at 7 AM. A rule finds its own
  -- records, so there is no one record to judge; what is asked is whether this
  -- person may act on this capability here at all, which for a work record is
  -- membership. A record they may not move is refused per record by
  -- silo_action_approve when the card is pressed.
  if v_cap.authority = 'work_record_edit' then
    if not exists (
      select 1 from public.profiles p
        left join public.entity_memberships em on em.user_id = p.id and em.entity_id = v_company
       where p.id = v_user and p.is_active = true
         and case when em.role is not null
                  then em.role in ('owner_admin', 'admin', 'member')
                  else p.role::text in ('owner', 'admin', 'executive', 'user')
             end
    ) then
      raise exception 'not_permitted: you may not change those in SILO' using errcode = 'insufficient_privilege';
    end if;
  elsif public.silo_action_authority_ok(v_user, v_company, v_f.capability, null, null) is not true
        and v_cap.target_table is null then
    raise exception 'not_permitted: you may not do that in SILO' using errcode = 'insufficient_privilege';
  end if;

  -- The value the rule writes must still be one this workspace is offered.
  -- Checked here as well as at apply: a rule nobody could carry out should not
  -- be saveable.
  if not exists (
    select 1 from public.silo_action_record_write_options(v_f.capability) o
     where o.value = v_f.becomes
  ) then
    raise exception 'value_not_offered: this workspace does not offer %', v_f.becomes
      using errcode = 'check_violation';
  end if;

  if v_f.param_default is null then
    v_param := null;
  else
    v_param := least(greatest(coalesce(p_param, v_f.param_default), v_f.param_min), v_f.param_max);
  end if;

  if btrim(coalesce(p_cadence, '')) !~ '^(weekdays|daily|monday|month_first)_([01][0-9]|2[0-3])[0-5][0-9]$' then
    raise exception 'bad_cadence: %', p_cadence using errcode = 'check_violation';
  end if;

  v_tz := coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), public.silo_company_timezone(v_company));

  insert into public.silo_routines (
    company_entity_id, name, card_title, capability, connection_id, detail,
    target_table, target_id, target_label,
    firing, cadence_preset, timezone, finder_key, finder_param, created_by
  ) values (
    v_company,
    -- The name a person sees (in lists, and in the confirm before removing
    -- one) is the sentence WITH its number, not the template's bare N.
    left(coalesce(nullif(btrim(coalesce(p_name, '')), ''),
                  public.silo_routine_rule_title(v_f.sentence, v_param)), 120),
    -- The card's title is the rule, with the number in it, because that is
    -- what the person reading the card needs to know it came from.
    left(public.silo_routine_rule_title(v_f.sentence, v_param), 200),
    v_f.capability,
    null,
    jsonb_build_object('becomes', v_f.becomes, 'finder_key', v_f.finder_key,
                       'sentence', v_f.sentence, 'param', v_param),
    null, null, null,
    'clock',
    btrim(p_cadence),
    v_tz,
    v_f.finder_key,
    v_param,
    v_user
  )
  returning id into v_id;

  return v_id;
exception
  when unique_violation then
    raise exception 'already_a_routine: you already keep that rule'
      using errcode = 'unique_violation';
end;
$$;

comment on function public.silo_routine_save_rule(text, integer, text, text, text) is
  'Keeps one of the rules this workspace is offered: the sentence, its one number held inside the rule''s own bounds, a cadence and the company''s zone. Refuses a rule this workspace does not have, a capability it has withdrawn, a value it does not offer, and a person who may not make that change. 20261209190000.';

revoke all on function public.silo_routine_save_rule(text, integer, text, text, text) from public, anon;
grant execute on function public.silo_routine_save_rule(text, integer, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. The sentence, with the number in it
-- ---------------------------------------------------------------------------
-- Every sentence writes its tunable number as a bare N, so one function turns
-- "every container still in transit N days after the day it was due to arrive"
-- into the card's own title. The page shows the same thing, from the same
-- function, so a card and the row that raised it can never read differently.
create or replace function public.silo_routine_rule_title(
  p_sentence text,
  p_param    integer
) returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when coalesce(btrim(p_sentence), '') = '' then 'A routine'
    else
      upper(left(regexp_replace(btrim(p_sentence), '\yN\y',
                                coalesce(p_param::text, 'N'), 'g'), 1))
      || substr(regexp_replace(btrim(p_sentence), '\yN\y',
                               coalesce(p_param::text, 'N'), 'g'), 2)
  end;
$$;

comment on function public.silo_routine_rule_title(text, integer) is
  'A rule''s sentence with its number in place of the bare N, capitalised -- the card''s title and the page''s row, from one place so they cannot disagree. 20261209190000.';

revoke all on function public.silo_routine_rule_title(text, integer) from public, anon;
grant execute on function public.silo_routine_rule_title(text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. What the page offers
-- ---------------------------------------------------------------------------
-- The rules this workspace may keep, as sentences, with how many records each
-- one matches RIGHT NOW -- so a rule that would do nothing says so before
-- somebody keeps it, and nobody is offered a rule about records they cannot
-- see. No capability id reaches this result: Blake's screenshot of the live
-- page (2026-12-08 23:32) had `call_connected_tool` and `send_po_email` on
-- screen, and that is what this shape is for.
create or replace function public.silo_routine_rules_available()
returns table (
  finder_key    text,
  sentence      text,
  title         text,
  noun          text,
  becomes       text,
  becomes_label text,
  param_label   text,
  param_default integer,
  param_min     integer,
  param_max     integer,
  matches_now   integer,
  kept          boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user    uuid := auth.uid();
  v_company uuid := public.active_company_id();
  r         record;
  v_count   integer;
begin
  if v_user is null or v_company is null then return; end if;
  if not public.silo_actions_enabled(v_company) then return; end if;

  for r in
    select f.*, c.noun, c.authority, c.target_table
      from public.silo_routine_finders f
      join public.silo_action_capabilities c on c.capability = f.capability
     where f.active
       and c.active
       and c.record_write is not null
       and (f.company_entity_id is null or f.company_entity_id = v_company)
     order by c.noun, f.sentence
  loop
    -- The value must still be one this workspace offers. A definer function
    -- cannot ask silo_action_record_write_options, which is invoker and reads
    -- active_company_id(), so it is asked the same question directly: a static
    -- list is the declaration, and a company list is that company's rows.
    if not public.silo_routine_value_offered(v_company, r.capability, r.becomes) then
      continue;
    end if;

    -- Only somebody who could act on it is offered it.
    if r.authority = 'work_record_edit' then
      if not exists (
        select 1 from public.profiles p
          left join public.entity_memberships em on em.user_id = p.id and em.entity_id = v_company
         where p.id = v_user and p.is_active = true
           and case when em.role is not null
                    then em.role in ('owner_admin', 'admin', 'member')
                    else p.role::text in ('owner', 'admin', 'executive', 'user')
               end
      ) then
        continue;
      end if;
    end if;

    -- A rule whose read cannot run is not offered. That should never happen --
    -- every shipped rule reads SILO's own tables -- but a listing that dies on
    -- one bad row would take every other rule off the page with it.
    begin
      v_count := public.silo_routine_finder_count(r.finder_key, v_company, r.param_default);
    exception when others then
      continue;
    end;

    return query
      select r.finder_key,
             r.sentence,
             public.silo_routine_rule_title(r.sentence, r.param_default),
             r.noun,
             r.becomes,
             coalesce(public.silo_routine_value_label(r.capability, r.becomes), r.becomes),
             r.param_label,
             r.param_default,
             r.param_min,
             r.param_max,
             v_count,
             exists (
               select 1 from public.silo_routines s
                where s.company_entity_id = v_company
                  and s.created_by = v_user
                  and s.finder_key = r.finder_key
             );
  end loop;
end;
$$;

comment on function public.silo_routine_rules_available() is
  'The rules this workspace may keep: the sentence, what it would set, the one number and how many records match right now, plus whether the caller already keeps it. Offers nothing whose value the workspace no longer has and nothing the caller may not do. Carries no capability id: a person reads sentences. 20261209190000.';

revoke all on function public.silo_routine_rules_available() from public, anon;
grant execute on function public.silo_routine_rules_available() to authenticated;

-- ---------------------------------------------------------------------------
-- 11. The values a NAMED workspace is offered
-- ---------------------------------------------------------------------------
-- silo_action_record_write_options() answers this for the SESSION, as the
-- caller, and that is deliberately what the card and the apply path use --
-- RLS decides whether a workspace may read its own steps. The clock has no
-- session and the listing above runs definer, so the same question is asked
-- about a NAMED company here, with the company bound rather than taken from
-- active_company_id(). Same declaration, same catalog checks, same boolean
-- flags; nothing here is reachable by a client.
create or replace function public.silo_routine_offered_values(
  p_capability text,
  p_company    uuid
) returns table (value text, label text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_cap public.silo_action_capabilities;
  v_table text;
  v_value_column text;
  v_label_column text;
  v_order_by text;
  v_where text := '';
  v_flag text;
begin
  if p_company is null then return; end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = p_capability and active;
  if v_cap.capability is null or v_cap.record_write is null then return; end if;

  if v_cap.record_write->'options' is not null then
    return query
      select o->>'value', coalesce(o->>'label', o->>'value')
        from jsonb_array_elements(v_cap.record_write->'options') o
       where coalesce(o->>'value', '') <> '';
    return;
  end if;

  v_table        := v_cap.record_write#>>'{options_from,table}';
  v_value_column := v_cap.record_write#>>'{options_from,value_column}';
  v_label_column := coalesce(v_cap.record_write#>>'{options_from,label_column}', v_value_column);
  v_order_by     := coalesce(v_cap.record_write#>>'{options_from,order_by}', v_value_column);

  if coalesce(v_table, '') !~ '^[a-z_][a-z0-9_]{0,62}$' then return; end if;
  if exists (
    select 1
      from unnest(array[v_value_column, v_label_column, v_order_by, 'company_entity_id']) wanted
     where not exists (
       select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = v_table
          and c.column_name = wanted)
  ) then
    raise exception 'options_unknown: public.% does not publish the columns % names', v_table, p_capability;
  end if;

  for v_flag in
    select jsonb_array_elements_text(coalesce(v_cap.record_write#>'{options_from,where_true}', '[]'::jsonb))
  loop
    if v_flag !~ '^[a-z_][a-z0-9_]{0,62}$' or not exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_table
         and c.column_name = v_flag and c.data_type = 'boolean') then
      raise exception 'options_flag_unknown: public.%.% is not a boolean column', v_table, v_flag;
    end if;
    v_where := v_where || format(' and %I is true', v_flag);
  end loop;
  for v_flag in
    select jsonb_array_elements_text(coalesce(v_cap.record_write#>'{options_from,where_false}', '[]'::jsonb))
  loop
    if v_flag !~ '^[a-z_][a-z0-9_]{0,62}$' or not exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_table
         and c.column_name = v_flag and c.data_type = 'boolean') then
      raise exception 'options_flag_unknown: public.%.% is not a boolean column', v_table, v_flag;
    end if;
    v_where := v_where || format(' and coalesce(%I, false) is false', v_flag);
  end loop;

  return query execute format(
    'select %I::text, %I::text from public.%I where company_entity_id = $1%s order by %I',
    v_value_column, v_label_column, v_table, v_where, v_order_by)
    using p_company;
end;
$$;

comment on function public.silo_routine_offered_values(text, uuid) is
  'The values a record_write capability may be given in a NAMED workspace: the same declaration silo_action_record_write_options() reads, asked with the company bound because the clock has no session. Server only. 20261209190000.';

revoke all on function public.silo_routine_offered_values(text, uuid) from public, anon, authenticated;

create or replace function public.silo_routine_value_offered(
  p_company uuid, p_capability text, p_value text
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.silo_routine_offered_values(p_capability, p_company) o
     where o.value = p_value
  );
$$;

comment on function public.silo_routine_value_offered(uuid, text, text) is
  'Whether a named workspace still offers the value a rule would write. Server only. 20261209190000.';

revoke all on function public.silo_routine_value_offered(uuid, text, text) from public, anon, authenticated;

create or replace function public.silo_routine_value_label(
  p_capability text, p_value text
) returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- The words on screen, from the declaration. A company list labels itself,
  -- so this answers for the static case and falls back to the value.
  select coalesce(
    (select o->>'label'
       from public.silo_action_capabilities c,
            jsonb_array_elements(coalesce(c.record_write->'options', '[]'::jsonb)) o
      where c.capability = p_capability and o->>'value' = p_value
      limit 1),
    p_value);
$$;

comment on function public.silo_routine_value_label(text, text) is
  'What a declared value is called on screen. 20261209190000.';

revoke all on function public.silo_routine_value_label(text, text) from public, anon;
grant execute on function public.silo_routine_value_label(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 12. Running a finder
-- ---------------------------------------------------------------------------
-- The read, wrapped. Two things are worth saying out loud:
--   * the wrapper forces the shape -- `select id, label from (<read>) f` --
--     so a row's SQL cannot hand back a third column or a different one;
--   * `$1` is the company and `$2` the number, both BOUND. The CHECK on the
--     column is what guarantees the read scopes itself by $1, and this function
--     is definer, so that predicate IS the tenant boundary.
-- The limit is the caller's, and the clock asks for one more than the cap so
-- it can say how many were left over without a second read.
drop function if exists public.silo_routine_find(text, uuid, integer, integer);
drop function if exists public.silo_routine_find(text, uuid, integer, integer, uuid);

create or replace function public.silo_routine_find(
  p_finder_key      text,
  p_company         uuid,
  p_param           integer,
  p_limit           integer default 26,
  p_exclude_routine uuid default null,
  p_skip_pending    boolean default true
) returns table (id uuid, label text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_f      public.silo_routine_finders;
  v_limit  integer := case when p_limit is null or p_limit < 1 or p_limit > 500 then 26 else p_limit end;
  v_skip   text := '';
begin
  if p_company is null then return; end if;

  select * into v_f from public.silo_routine_finders
   where finder_key = p_finder_key and active
     and (company_entity_id is null or company_entity_id = p_company);
  if v_f.finder_key is null then
    raise exception 'no_such_rule: %', p_finder_key using errcode = 'no_data_found';
  end if;

  -- WHAT A ROUTINE CANNOT USE COMES OFF INSIDE THE LIMIT, not after it. A
  -- rule's read is oldest-first and bounded, so subtracting afterwards means
  -- that once the oldest N matches are all unusable, every later firing sees
  -- only those N and the record that matched this morning never reaches a
  -- card -- the rule stops while still looking healthy. Two things make a
  -- record unusable, and BOTH belong inside the bound: this routine has
  -- already asked about it (for good -- a refusal is an answer), and it is
  -- already on a card nobody has answered (anybody's card, so the oldest 500
  -- can be made unusable by somebody else's work).
  -- p_exclude_routine is a uuid, so %L can only produce a uuid literal.
  if p_exclude_routine is not null then
    v_skip := format(
      ' where not exists (select 1 from public.silo_routine_record_runs rr'
      || ' where rr.routine_id = %1$L::uuid and rr.target_id = f.id::uuid)',
      p_exclude_routine);
    if p_skip_pending then
      v_skip := v_skip || format(
        ' and not exists (select 1 from public.silo_action_request_targets t'
        || ' join public.silo_routines r2 on r2.id = %1$L::uuid'
        || ' join public.silo_action_capabilities c2 on c2.capability = r2.capability'
        || ' where t.company_entity_id = r2.company_entity_id'
        || ' and t.capability = r2.capability'
        || ' and t.target_table = c2.target_table'
        || ' and t.target_id = f.id::uuid and t.status = ''pending'')',
        p_exclude_routine);
    end if;
  end if;

  -- A rule with no number uses only $1, and EXECUTE refuses an argument the
  -- statement does not take -- so what is passed follows what the read asks
  -- for, rather than both always.
  if position('$2' in v_f.query) > 0 then
    return query execute
      format('select f.id::uuid, left(f.label::text, 200) from (%s) f%s limit %s',
             v_f.query, v_skip, v_limit)
      using p_company, coalesce(p_param, v_f.param_default, 0);
  else
    return query execute
      format('select f.id::uuid, left(f.label::text, 200) from (%s) f%s limit %s',
             v_f.query, v_skip, v_limit)
      using p_company;
  end if;
end;
$$;

comment on function public.silo_routine_find(text, uuid, integer, integer, uuid, boolean) is
  'The records a rule matches in a named workspace right now: the row''s own SELECT, wrapped so it can only produce id and label, with the company and the number bound. Given a routine id, the records that routine has already asked about -- and, unless p_skip_pending is false, those already on a card nobody has answered -- are taken off INSIDE the limit, so the bound is on records a firing could actually use. Server only -- it is definer, and the company predicate inside the read is the tenant boundary. 20261209190000.';

revoke all on function public.silo_routine_find(text, uuid, integer, integer, uuid, boolean) from public, anon, authenticated;

create or replace function public.silo_routine_finder_count(
  p_finder_key text,
  p_company    uuid,
  p_param      integer
) returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Capped at the batch limit plus one: "25+" is all the page needs, and a
  -- rule matching ten thousand rows should not count them to say so.
  select count(*)::integer from public.silo_routine_find(p_finder_key, p_company, p_param, 26);
$$;

comment on function public.silo_routine_finder_count(text, uuid, integer) is
  'How many records a rule matches now, counted no further than the batch cap plus one. 20261209190000.';

revoke all on function public.silo_routine_finder_count(text, uuid, integer) from public, anon, authenticated;

-- Whether a routine's owner can still act in this workspace AT ALL: an active
-- profile with a membership here, or the legacy global role where they have no
-- membership. This is what PAUSES a routine, and it is deliberately not the
-- per-record question: a rule that matches one record this person happens not
-- to own should go quiet about that record, not stop.
create or replace function public.silo_routine_owner_active(
  p_user uuid, p_company uuid
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
      left join public.entity_memberships em on em.user_id = p.id and em.entity_id = p_company
     where p.id = p_user
       and p.is_active = true
       and case when em.role is not null
                then em.role in ('owner_admin', 'admin', 'member')
                else p.role::text in ('owner', 'admin', 'executive', 'user')
           end
  );
$$;

comment on function public.silo_routine_owner_active(uuid, uuid) is
  'Whether a routine''s owner can still act in that workspace at all -- an active profile with a working membership. The condition that PAUSES a routine, as distinct from the per-record authority, which only decides which records go on a card. 20261209190000.';

revoke all on function public.silo_routine_owner_active(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 13. Firing a rule
-- ---------------------------------------------------------------------------
-- One pass, one row per routine considered, every exit recorded -- the same
-- contract 20261208230000 set, with the middle replaced: instead of re-reading
-- one stored record, a firing asks its rule what matches now and raises ONE
-- card covering every record it has not already asked about.
--
-- The slot is still claimed by the statement that finds the work. That part is
-- deliberately unchanged, including the absence of a second compare-and-swap:
-- `for update skip locked` is what prevents a double firing, and the extra
-- swap was unobservable (its mutation passed) when it was there.
--
-- Eleven named skip reasons now, because a rule has two ways of doing nothing
-- that must not read alike: `nothing_matched` (the rule found no records) and
-- `already_raised` (it found records and had already asked about all of them).
-- Collapsing those two would make a broken finder look like a tidy workspace.
create or replace function public.silo_routines_raise_due(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now     timestamptz := now();
  v_limit   integer := case when p_limit is null or p_limit < 1 or p_limit > 500 then 50 else p_limit end;
  v_cap_rows constant integer := 25;
  r         record;
  v_cap     public.silo_action_capabilities;
  v_raised  integer := 0;
  v_skipped integer := 0;
  v_errors  integer := 0;
  v_armed   integer := 0;
  v_seen    integer := 0;
  v_action  uuid;
  v_today   integer;
  v_reason  text;
  v_msg     text;
  v_found   integer;
  v_new     integer;
  v_unasked integer;
  v_put     integer;
  v_cand    record;
  v_fresh   jsonb := '[]'::jsonb;
begin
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
    v_found := 0;
    v_new := 0;
    v_put := 0;
    v_action := null;
    begin
      -- ARMED, not fired: a routine's first run is its first whole slot.
      if r.was_due is null then
        v_armed := v_armed + 1;
        continue;
      end if;

      if not public.silo_actions_enabled(r.company_entity_id) then
        v_reason := 'actions_off';
      end if;

      select * into v_cap from public.silo_action_capabilities where capability = r.capability;
      if v_reason is null and (v_cap.capability is null or v_cap.active is not true) then
        v_reason := 'capability_withdrawn';
      end if;
      if v_reason is null and (v_cap.record_write is null or v_cap.target_table is null) then
        v_reason := 'capability_withdrawn';
      end if;
      -- A step the workspace has since taken off the list. The apply path
      -- would refuse it, so raising it would only waste somebody's press.
      if v_reason is null and not public.silo_routine_value_offered(
           r.company_entity_id, r.capability, r.detail->>'becomes') then
        v_reason := 'value_not_offered';
      end if;

      -- THE PAUSE. The owner can no longer act in this workspace at all, so
      -- every morning from here would be a refusal: it stops, and says why.
      if v_reason is null and not public.silo_routine_owner_active(r.created_by, r.company_entity_id) then
        v_reason := 'owner_gone';
        update public.silo_routines
           set is_paused = true,
               paused_reason = 'Paused: the person this routine runs as can no longer act in this workspace.',
               updated_at = v_now
         where id = r.id;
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

      -- A card nobody answered stops holding its records (20261208020000 plus
      -- the per-record trigger from 20261207180000), so expiry runs before the
      -- rule is asked anything.
      if v_reason is null then
        perform public.silo_action_expire_overdue_for(r.company_entity_id);
      end if;

      if v_reason is null then
        -- THE RULE, ASKED NOW, once. 500 rather than 25: the cap is on what
        -- goes on the CARD, not on what the rule may look at. Both of the
        -- things that make a record unusable -- this routine has asked about
        -- it already, or it is on a card nobody has answered -- are taken off
        -- INSIDE that 500 by silo_routine_find, so the bound is on records
        -- this firing could actually use. Subtracting either one afterwards
        -- would mean 500 unusable records could hide the 501st for ever while
        -- the rule looked healthy. One statement, so what was counted and
        -- what was kept are the same read.
        select count(*)::integer,
               coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'label', f.label)
                                    order by f.ord), '[]'::jsonb)
          into v_found, v_fresh
          from (select x.id, x.label, row_number() over () as ord
                  from public.silo_routine_find(
                         r.finder_key, r.company_entity_id, r.finder_param, 500, r.id) x) f;

        v_new := jsonb_array_length(v_fresh);
        if v_found = 0 then
          -- WHICH silence this is cannot be read off the scan above, because
          -- what it leaves out never reaches it. So the rule is asked again,
          -- on this quiet path only: once plainly (does it match anything at
          -- all?) and once without the pending-card rule (is what it matches
          -- answered, or merely waiting?). Three silences that look identical
          -- on screen would make a broken rule indistinguishable from a tidy
          -- workspace.
          select count(*)::integer
            into v_found
            from public.silo_routine_find(
                   r.finder_key, r.company_entity_id, r.finder_param, 500) f;
          if v_found = 0 then
            v_reason := 'nothing_matched';
          else
            select count(*)::integer
              into v_unasked
              from public.silo_routine_find(
                     r.finder_key, r.company_entity_id, r.finder_param, 500, r.id, false) f;
            if v_unasked = 0 then
              v_reason := 'already_raised';
            else
              -- Every record it has not asked about is sitting on a card
              -- nobody has answered. It recovers by itself: that card settles
              -- or lapses, and lapsing is what the 30-minute deadline is for.
              v_reason := 'card_waiting';
            end if;
          end if;
        end if;
      end if;

      -- The owner's authority, per record, because that is how
      -- silo_action_approve judges the card: one record they may not move
      -- would refuse the whole card at the press, so it never goes on it.
      if v_reason is null then
        select coalesce(jsonb_agg(e), '[]'::jsonb)
          into v_fresh
          from jsonb_array_elements(v_fresh) e
         where public.silo_action_authority_ok(
                 r.created_by, r.company_entity_id, r.capability,
                 (e->>'id')::uuid, null) is true;
        v_new := jsonb_array_length(v_fresh);
        if v_new = 0 then
          -- Nothing left that this person may move. NOT a pause: a rule
          -- matching one record that happens to be somebody else's should go
          -- quiet about that record, and come back the moment it is theirs or
          -- a different record matches. Losing the authority ALTOGETHER is the
          -- check above (owner_gone), which is the one that stops a routine.
          -- Nothing is written against the refused records either, so this
          -- recovers by itself.
          v_reason := 'no_authority';
        end if;
      end if;

      if v_reason is not null then
        -- On a quiet row `matched` means what the RULE matches, not what was
        -- left after the dedupe: that is what makes a quiet rule readable
        -- ("it matches 30 records and has asked about all of them" rather
        -- than "it matches nothing"). The scan above cannot say it, because
        -- the records already asked about never reach it.
        if v_reason = 'no_authority' and r.finder_key is not null then
          select count(*)::integer
            into v_found
            from public.silo_routine_find(
                   r.finder_key, r.company_entity_id, r.finder_param, 500) f;
        end if;
        insert into public.silo_routine_runs
          (company_entity_id, routine_id, outcome, reason, fired_at, detail)
        values (r.company_entity_id, r.id, 'skipped', v_reason, v_now,
                jsonb_build_object('matched', v_found, 'new', v_new));
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- ONE CARD FOR THE WHOLE RULE. No target on the parent: the records are
      -- its own rows, which is what makes one press settle per record and the
      -- one-open-per-record index hold across single and batch cards alike.
      insert into public.silo_action_requests (
        company_entity_id, capability, title, detail, target_table, target_id,
        connection_id, status, requested_by, expires_at
      ) values (
        r.company_entity_id,
        r.capability,
        left(r.card_title, 200),
        r.detail || jsonb_build_object(
          'routine_id', r.id::text,
          'routine_name', r.name,
          'matched', v_found,
          'from_rule', true),
        null, null, null,
        'proposed',
        r.created_by,
        v_now + interval '30 minutes'
      )
      returning id into v_action;

      -- Oldest first, capped. A record that loses a race to another card is
      -- skipped by its own row, never by the card.
      for v_cand in
        select (e->>'id')::uuid as target_id, e->>'label' as label
          from jsonb_array_elements(v_fresh) with ordinality t(e, ord)
         order by t.ord
         limit v_cap_rows
      loop
        begin
          insert into public.silo_action_request_targets (
            company_entity_id, action_id, capability, target_table, target_id, label
          ) values (
            r.company_entity_id, v_action, r.capability, v_cap.target_table,
            v_cand.target_id, left(coalesce(v_cand.label, ''), 200)
          );
          insert into public.silo_routine_record_runs (
            company_entity_id, routine_id, target_id, action_id
          ) values (r.company_entity_id, r.id, v_cand.target_id, v_action);
          v_put := v_put + 1;
        exception when unique_violation then
          -- Something else put this record on a card between the read above
          -- and here. Its own row is dropped; the rest of the card stands.
          null;
        end;
      end loop;

      if v_put = 0 then
        -- Every record was taken while this card was being built. The card
        -- would be an empty one, which approve refuses, so it does not survive
        -- the firing.
        delete from public.silo_action_requests where id = v_action;
        insert into public.silo_routine_runs
          (company_entity_id, routine_id, outcome, reason, fired_at, detail)
        values (r.company_entity_id, r.id, 'skipped', 'card_waiting_race', v_now,
                jsonb_build_object('matched', v_found, 'new', v_new));
        v_skipped := v_skipped + 1;
        continue;
      end if;

      insert into public.silo_routine_runs (
        company_entity_id, routine_id, outcome, action_id, fired_at, detail
      ) values (
        r.company_entity_id, r.id, 'raised', v_action, v_now,
        jsonb_build_object(
          'title', left(r.card_title, 200),
          'matched', v_found,
          'new', v_new,
          'records', v_put,
          -- Never a silent drop: what was left over is said here, and the
          -- next firing picks it up because nothing was recorded against it.
          'left_over', greatest(v_new - v_put, 0),
          -- The scan itself stops at 500 records still to ask about, so a
          -- backlog deeper than that is "at least this many", never a number
          -- the history row states as the whole truth.
          'left_over_capped', (v_found >= 500))
      );
      update public.silo_routines
         set consecutive_failures = 0, updated_at = v_now
       where id = r.id;
      v_raised := v_raised + 1;

    exception
      when others then
      v_msg := left(coalesce(sqlerrm, 'unknown'), 500);
      begin
        insert into public.silo_routine_runs (company_entity_id, routine_id, outcome, reason, fired_at, detail)
        values (r.company_entity_id, r.id, 'error', v_msg, v_now,
                jsonb_build_object('sqlstate', sqlstate, 'matched', v_found));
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
  'Fires the rules whose routines are due: claims each slot first, asks the rule what matches now, takes off every record it has already asked about and every record already on an open card, checks the owner''s authority per record, and raises ONE card of up to 25 -- recording raised / skipped (eleven named reasons) / error per firing. Reaches nothing outside the database and calls no model. 20261209190000 made a routine a rule.';

revoke all on function public.silo_routines_raise_due(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 14. Keeping one card is a PIN now, never a clock routine
-- ---------------------------------------------------------------------------
-- The same function, with the one change the CHECK above demands: a card is
-- kept as something you press, not as something that happens every morning.
-- Blake's screenshot of the live page offered "Save issue on Linear" and
-- PILOT-TRACKER-001 as DAILY routines -- a routine that would open the same
-- ticket again tomorrow. Asking for a cadence here is now refused and says
-- where to go instead, rather than being quietly honoured.
create or replace function public.silo_routine_save_from_action(
  p_action_id uuid,
  p_name      text,
  p_cadence   text default null,
  p_timezone  text default null,
  p_firing    text default 'manual'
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
  v_firing  text := coalesce(nullif(btrim(coalesce(p_firing, '')), ''), 'manual');
  v_name    text := btrim(coalesce(p_name, ''));
  v_tz      text;
  v_id      uuid;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = 'insufficient_privilege';
  end if;
  -- A CLOCK ROUTINE IS A RULE. One card's own record is not one, and a
  -- cadence over it would raise the same thing about the same record for ever.
  if v_firing = 'clock' or coalesce(btrim(coalesce(p_cadence, '')), '') <> '' then
    raise exception 'pin_only: a card is kept as a pin you press. A routine on a clock is one of SILO''s rules, saved with silo_routine_save_rule.'
      using errcode = 'feature_not_supported';
  end if;
  if v_firing <> 'manual' then
    raise exception 'bad_firing: a kept card is a pin' using errcode = 'check_violation';
  end if;

  select * into v_card from public.silo_action_requests where id = p_action_id;
  if v_card.id is null then
    raise exception 'no_such_action' using errcode = 'no_data_found';
  end if;

  -- The caller's own card, in the workspace they are in. Not an admin route:
  -- a pin runs as the person who saved it.
  if v_card.company_entity_id is distinct from public.active_company_id()
     or v_card.requested_by is distinct from v_user then
    raise exception 'not_your_action: a routine is saved from your own card'
      using errcode = 'insufficient_privilege';
  end if;
  if not public.silo_actions_enabled(v_card.company_entity_id) then
    raise exception 'actions_not_enabled: this workspace does not act outside SILO yet'
      using errcode = 'insufficient_privilege';
  end if;
  if v_card.status not in ('done', 'partial') then
    raise exception 'action_not_done: keep a card that actually ran, not one waiting to be answered'
      using errcode = 'check_violation';
  end if;

  select count(*) into v_targets from public.silo_action_request_targets t
   where t.action_id = v_card.id;
  if v_targets > 1 then
    raise exception 'batch_not_a_pin: a card of several records is a rule, not a pin'
      using errcode = 'feature_not_supported';
  end if;

  if public.silo_action_authority_ok(
       v_user, v_card.company_entity_id, v_card.capability, v_card.target_id, v_card.connection_id
     ) is not true then
    raise exception 'not_permitted: you may not act on that in SILO'
      using errcode = 'insufficient_privilege';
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
    'manual',
    null,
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
  'Keeps a card the caller''s own and already carried out as a PIN: something they press, copying its capability, connection, detail and record verbatim. A cadence is refused and says so -- a routine on a clock is one of SILO''s rules (silo_routine_save_rule), because a clock over one card''s own record would raise the same thing for ever. 20261209190000.';

revoke all on function public.silo_routine_save_from_action(uuid, text, text, text, text) from public, anon;
grant execute on function public.silo_routine_save_from_action(uuid, text, text, text, text) to authenticated;

-- A pin has no cadence, so changing one is refused rather than written.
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
         next_run_at = case
           when p_cadence is not null or p_timezone is not null then null
           else next_run_at
         end,
         updated_at = now()
   where id = p_id;
end;
$$;

-- A rule's one number, changed without rebuilding it. Held inside the rule's
-- own bounds, and the card title is rewritten with it so the two never drift.
create or replace function public.silo_routine_set_param(
  p_id    uuid,
  p_param integer
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_r    public.silo_routines;
  v_f    public.silo_routine_finders;
  v_new  integer;
begin
  select * into v_r from public.silo_routines where id = p_id;
  if v_r.id is null then raise exception 'no_such_routine' using errcode = 'no_data_found'; end if;
  if v_user is null
     or v_r.company_entity_id is distinct from public.active_company_id()
     or not (v_r.created_by = v_user or public.is_entity_admin(v_r.company_entity_id)) then
    raise exception 'not_yours' using errcode = 'insufficient_privilege';
  end if;
  if v_r.finder_key is null then
    raise exception 'pin_has_no_number' using errcode = 'check_violation';
  end if;

  select * into v_f from public.silo_routine_finders where finder_key = v_r.finder_key;
  if v_f.param_default is null then
    raise exception 'rule_has_no_number' using errcode = 'check_violation';
  end if;
  v_new := least(greatest(coalesce(p_param, v_f.param_default), v_f.param_min), v_f.param_max);

  update public.silo_routines
     set finder_param = v_new,
         card_title = left(public.silo_routine_rule_title(v_f.sentence, v_new), 200),
         updated_at = now()
   where id = p_id;
end;
$$;

comment on function public.silo_routine_set_param(uuid, integer) is
  'Changes a rule''s one number, held inside the rule''s own bounds, and rewrites the card title with it so the row and the card cannot read differently. 20261209190000.';

revoke all on function public.silo_routine_set_param(uuid, integer) from public, anon;
grant execute on function public.silo_routine_set_param(uuid, integer) to authenticated;

select public.attach_stamp_company_entity_id_triggers();
