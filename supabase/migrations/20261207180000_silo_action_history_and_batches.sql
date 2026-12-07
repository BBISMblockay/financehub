-- One list of everything SILO did, and one card for several records.
--
-- Blake, 2026-12-07, after the cards work went live: "follow your lead" on the
-- plan he signed off (https://claude.ai/artifact/Gi1hiFfCnBkwzVNzfJbjh3) --
-- (1) one list of every action that ran, who approved it, what it changed and
-- where, with undo where undo is honest, and (2) "mark these 6 POs shipped" as
-- ONE card with one confirm.
--
-- Both come down to the same two gaps in what a card records:
--
--   * WHAT IT CHANGED FROM is nowhere. A card carries the value it was
--     approved to set; nothing stores what the record held before it. So a
--     list can say "set to Sent to Factory" and not "from Draft", and an undo
--     has nothing to put back.
--   * ONE record per card. The target is two columns on the request, so six
--     purchase orders is six cards, six approvals and six presses.
--
-- So the targets of a card become ROWS -- `silo_action_request_targets`, one
-- per record, each with its own prior value, its own outcome and its own
-- error. A single-record card is a batch of one, which is the whole reason to
-- do it this way: one apply loop, one settle, one index, no second path that
-- only batches take and only batches test.
--
-- THE RULES THAT MATTER, each of which has a test and a mutation:
--
--   * A value still never comes from the caller. For an ordinary card every
--     row takes the parent's approved `detail.becomes`; for an undo card each
--     row carries the value recorded as its PRIOR value, written by the undo
--     function and not writable from a browser (the insert policy refuses a
--     client-set `becomes`). The two cycles of review on 20261207060000 were
--     both this mistake, and widening a card to many rows is exactly where it
--     would come back.
--   * ONE OPEN CARD PER RECORD still holds. The uniqueness moves onto the
--     target rows, so a purchase order sitting on an open batch is refused
--     from a single card and the other way round. The parent's older index
--     stays for a card that still carries its own target.
--   * A ROW CAN FAIL ALONE. RLS refuses an update by changing zero rows, per
--     row, so `partial` is a settled outcome of its own -- "5 of 6, and here
--     is the one you cannot change" -- rather than a success with a hole in it
--     or a failure that hides five real writes.
--   * APPROVAL IS ALL OF IT. The authority gate is per record, so a card is
--     approvable only where the approver may move EVERY row of it. A card you
--     may only half approve is refused and names the row, and the page offers
--     to drop it. Fail closed, and no half-authorised press.
--   * UNDO IS ITSELF A CARD. It goes through the same approve path, the same
--     authority gate and the same RLS, and it appears in the history pointing
--     at what it reversed. It restores only a value SILO itself recorded, only
--     where the record STILL holds what SILO wrote, and never for anything
--     that left SILO.

-- ---------------------------------------------------------------------------
-- 1. `partial` is a settled outcome
-- ---------------------------------------------------------------------------

alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_status_check;
alter table public.silo_action_requests
  add constraint silo_action_requests_status_check
    check (status in ('proposed', 'approved', 'running', 'done', 'partial', 'failed',
                      'unknown', 'expired', 'cancelled'));

-- Partly done is DONE WITH IT: it stopped, and what happened is per row.
alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_settled_shape;
alter table public.silo_action_requests
  add constraint silo_action_requests_settled_shape
    check ((status in ('done', 'partial', 'failed', 'unknown')) = (settled_at is not null));

-- 'partial' is approved-and-attempted, so it belongs with the statuses that
-- must carry an approver.
alter table public.silo_action_requests
  drop constraint if exists silo_action_requests_approved_shape;
alter table public.silo_action_requests
  add constraint silo_action_requests_approved_shape
    check (status in ('proposed', 'expired', 'cancelled')
           or (approved_by is not null and approved_at is not null));

-- ---------------------------------------------------------------------------
-- 2. The records a card acts on
-- ---------------------------------------------------------------------------

create table if not exists public.silo_action_request_targets (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  action_id uuid not null references public.silo_action_requests(id) on delete cascade,

  -- Carried from the parent, by trigger, because the "one open card per
  -- record" index has to be built on this table's own columns.
  capability text not null,

  target_table text not null,
  target_id uuid not null,

  -- What a person calls this record, written down at proposal time so the
  -- history can name it without reading a table it may no longer reach.
  label text,

  -- WHAT IT HELD BEFORE, captured by the apply path at the moment it writes.
  -- This is what undo puts back, and it is why undo cannot be forged: a
  -- browser may not write this column at all.
  was text,

  -- The value for THIS row, where the card carries one per row. Only the undo
  -- function writes it; an ordinary card leaves it null and every row takes
  -- the parent's approved value.
  becomes text,

  status text not null default 'pending',
  error text,
  settled_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint silo_action_request_targets_status_check
    check (status in ('pending', 'done', 'failed', 'skipped')),
  constraint silo_action_request_targets_settled_shape
    check ((status in ('done', 'failed', 'skipped')) = (settled_at is not null)),
  constraint silo_action_request_targets_table_name
    check (target_table ~ '^[a-z_][a-z0-9_]{0,62}$'),
  constraint silo_action_request_targets_label_len
    check (label is null or length(label) <= 200),
  constraint silo_action_request_targets_error_len
    check (error is null or length(error) <= 2000)
);

comment on table public.silo_action_request_targets is
  'The records one Ask SILO card acts on: one row per record, with the value it held before SILO wrote (`was`), its own outcome and its own error. A single-record card is a batch of one. `was` and `becomes` are never writable from a browser, which is what keeps an approval bound to values SILO itself recorded. 20261207180000.';

create index if not exists silo_action_request_targets_action
  on public.silo_action_request_targets (action_id);

-- ONE OPEN CARD PER RECORD, now judged here rather than on the parent, so a
-- record on an open BATCH is refused from a single card and the other way
-- round. 'pending' means exactly "on a card that has not settled": the trigger
-- below moves every remaining row off it the moment the parent stops.
create unique index if not exists silo_action_request_targets_one_open
  on public.silo_action_request_targets (company_entity_id, capability, target_table, target_id)
  where status = 'pending';

alter table public.silo_action_request_targets enable row level security;

-- Visible to the workspace, exactly as the card itself is.
drop policy if exists silo_action_request_targets_select on public.silo_action_request_targets;
create policy silo_action_request_targets_select on public.silo_action_request_targets
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- The rows of a card the asker is still proposing. Nothing else: no update, no
-- delete, and no client-written `was` or `becomes`, because those two are what
-- the write and the undo are bound to.
drop policy if exists silo_action_request_targets_insert on public.silo_action_request_targets;
create policy silo_action_request_targets_insert on public.silo_action_request_targets
  for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and public.silo_actions_enabled(company_entity_id)
    and status = 'pending'
    and was is null
    and becomes is null
    and settled_at is null
    -- Qualified on purpose: inside the subquery a bare `company_entity_id`
    -- would resolve to `r`'s own column and compare a row with itself.
    and exists (
      select 1 from public.silo_action_requests r
       where r.id = public.silo_action_request_targets.action_id
         and r.company_entity_id = public.silo_action_request_targets.company_entity_id
         and r.requested_by = auth.uid()
         and r.status = 'proposed'
    )
  );

-- The parent decides the capability and the table, and a card is capped, so
-- one press is never an unbounded write. 25 rows, which is Blake's answer of
-- 2026-12-07 to the question the plan asked.
create or replace function public.silo_action_request_targets_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_count integer;
begin
  select * into v_parent from public.silo_action_requests where id = new.action_id;
  if v_parent.id is null then
    raise exception 'unknown_action: that card does not exist';
  end if;
  new.company_entity_id := v_parent.company_entity_id;
  new.capability := v_parent.capability;

  select * into v_cap from public.silo_action_capabilities where capability = v_parent.capability;
  if v_cap.capability is null or v_cap.target_table is null then
    raise exception 'no_record_write: % names nothing in SILO to act on', v_parent.capability;
  end if;
  if new.target_table is distinct from v_cap.target_table then
    raise exception 'wrong_table: % acts on public.%, not public.%',
      v_parent.capability, v_cap.target_table, new.target_table;
  end if;

  select count(*) into v_count
    from public.silo_action_request_targets
   where action_id = new.action_id;
  if v_count >= 25 then
    raise exception 'too_many_records: one card carries at most 25 records (this one already has %)', v_count;
  end if;
  return new;
end;
$$;

comment on function public.silo_action_request_targets_guard() is
  'Holds every target row to its parent card: the company and capability are copied from it, the table must be the capability''s own, and a card carries at most 25 records. 20261207180000.';

drop trigger if exists silo_action_request_targets_guard on public.silo_action_request_targets;
create trigger silo_action_request_targets_guard
  before insert on public.silo_action_request_targets
  for each row execute function public.silo_action_request_targets_guard();

-- A card that stops -- cancelled, expired, settled -- must not leave rows
-- 'pending', or the record they name is blocked from every later card by the
-- uniqueness above. Settling writes its own outcomes first; this sweeps up
-- whatever is left.
create or replace function public.silo_action_request_targets_release()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('proposed', 'approved', 'running', 'unknown') then
    return new;
  end if;
  update public.silo_action_request_targets
     set status = 'skipped',
         settled_at = now(),
         error = coalesce(error, format('the card was %s', new.status)),
         updated_at = now()
   where action_id = new.id and status = 'pending';
  return new;
end;
$$;

comment on function public.silo_action_request_targets_release() is
  'Releases the records of a card that stopped: any target row still pending when the card is cancelled, expired or settled becomes skipped, so that record is not blocked from a later card. 20261207180000.';

drop trigger if exists silo_action_request_targets_release on public.silo_action_requests;
create trigger silo_action_request_targets_release
  after update of status on public.silo_action_requests
  for each row when (old.status is distinct from new.status)
  execute function public.silo_action_request_targets_release();

select public.attach_stamp_company_entity_id_triggers();

-- ---------------------------------------------------------------------------
-- 3. Approval is all of it
-- ---------------------------------------------------------------------------
-- The authority gate takes a RECORD, so a card with several of them has to be
-- judged against every one. A card the approver may only half approve is
-- refused, naming the record, rather than approved and then half carried out:
-- an approval that means "some of this" is not an approval anybody gave.
--
-- Recreated in full because its `case` is the one place the authorities live.
-- Every guard this function carries is also one the capability contract
-- (20261205150000) is mutation-tested on, so the suite asserts that this file
-- still carries each of them -- see CONTRACT_GUARDS_RECOPIED in
-- scripts/tests/ask-silo-actions-database.test.mjs.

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
      v_ok := case v_cap.authority
                when 'po_status'  then public.silo_api_may_set_po_status(v_user, v_company, v_target.target_id)
                when 'task_edit'  then public.silo_action_may_create_tracker_issue(v_user, v_company, v_target.target_id)
                when 'payment_request_edit' then public.silo_action_may_edit_payment_request(v_user, v_company, v_target.target_id)
                when 'connection_write' then public.silo_action_may_call_connection_tool(v_user, v_company, v_row.connection_id)
                when 'local_only' then true
                else null
              end;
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
    v_ok := case v_cap.authority
              when 'po_status'  then public.silo_api_may_set_po_status(v_user, v_company, v_row.target_id)
              when 'task_edit'  then public.silo_action_may_create_tracker_issue(v_user, v_company, v_row.target_id)
              when 'payment_request_edit' then public.silo_action_may_edit_payment_request(v_user, v_company, v_row.target_id)
              -- A tool card names no SILO record, so what is judged is the
              -- CONNECTION it would act through.
              when 'connection_write' then public.silo_action_may_call_connection_tool(v_user, v_company, v_row.connection_id)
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
  'A person approves one open action in Ask SILO: records who and when, keeps any edit they made, refuses a stale, already-answered or unknown-outcome proposal, and is the only route from ''proposed'' towards running. The authority the capability declares is checked against the approver for EVERY record on the card, so a card is approvable only where all of it is theirs to act on, and an authority this function does not recognise is refused. 20261207180000 made it per record.';

-- ---------------------------------------------------------------------------
-- 4. What the record held before
-- ---------------------------------------------------------------------------
-- Captured at the moment of writing, by the only thing that may write it. A
-- browser cannot set `was`, which is what makes an undo built from it
-- something SILO recorded rather than something a caller asserted.

create or replace function public.silo_action_record_write_begin(p_action_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_target record;
  v_now text;
  v_seen integer := 0;
begin
  -- The caller must be able to SEE the card under their own RLS. Same guard as
  -- the settle helper, same reason: a definer function must not reach a
  -- workspace the caller cannot.
  if not exists (
    select 1 from public.silo_action_requests
     where id = p_action_id and company_entity_id = active_company_id()
  ) then
    raise exception 'action_not_found: that action is not available in this workspace';
  end if;

  select * into v_action from public.silo_action_requests where id = p_action_id;
  if v_action.status <> 'approved' then
    raise exception 'action_not_approved: SILO records what a record held once the card is approved (this one is %)', v_action.status;
  end if;

  select * into v_cap from public.silo_action_capabilities where capability = v_action.capability;
  if v_cap.capability is null or v_cap.record_write is null or v_cap.target_table is null then
    raise exception 'no_record_write: % changes nothing in SILO', v_action.capability;
  end if;
  v_column := v_cap.record_write->>'column';
  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = v_cap.target_table
       and c.column_name = v_column
  ) then
    raise exception 'record_write_unknown: public.%.% does not exist', v_cap.target_table, v_column;
  end if;

  for v_target in
    select t.id, t.target_id
      from public.silo_action_request_targets t
     where t.action_id = p_action_id and t.status = 'pending'
     order by t.created_at, t.id
  loop
    execute format('select %I::text from public.%I where id = $1', v_column, v_cap.target_table)
      into v_now using v_target.target_id;
    update public.silo_action_request_targets
       set was = v_now, updated_at = now()
     where id = v_target.id and status = 'pending';
    v_seen := v_seen + 1;
  end loop;

  return v_seen;
end;
$$;

comment on function public.silo_action_record_write_begin(uuid) is
  'Records what each record on an APPROVED card holds, just before SILO writes it. SECURITY DEFINER because `was` is deliberately not writable from a browser: an undo built from it is then something SILO recorded rather than something a caller asserted. Scoped to a card the caller can already see. 20261207180000.';

revoke all on function public.silo_action_record_write_begin(uuid) from public, anon;
grant execute on function public.silo_action_record_write_begin(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The write, per record
-- ---------------------------------------------------------------------------
-- SECURITY INVOKER, as before: RLS decides, and an RLS-refused update changes
-- zero rows without raising, which is why each row's own row count is read and
-- why a card of six can settle as five.
--
-- The value STILL never comes from the caller:
--   * an ordinary card -- every row takes the parent's approved
--     `detail.becomes`, and `p_value` must be exactly that or the call is
--     refused (review cycle 1 on 20261207060000);
--   * an undo card -- each row carries its own value, written by the undo
--     function from what SILO recorded the record held, and `p_value` must be
--     null because there is no single value to name.

create or replace function public.silo_action_apply_record_write(
  p_action_id uuid,
  p_value text default null
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_action public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_approved text;
  v_per_row boolean := false;
  v_undoes uuid;
  v_target record;
  v_value text;
  v_rows integer := 0;
  v_changed integer := 0;
  v_total integer := 0;
  v_done boolean;
  v_outcome jsonb := '[]'::jsonb;
  v_update text;
  v_update_undo text;
  v_expected text;
begin
  select * into v_action from public.silo_action_requests where id = p_action_id;
  if v_action.id is null then
    raise exception 'action_not_found: that action is not available in this workspace';
  end if;
  if v_action.status <> 'approved' then
    raise exception 'action_not_approved: SILO changes the record once the card is approved (this one is %)', v_action.status;
  end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = v_action.capability;
  if not found or v_cap.record_write is null then
    raise exception 'no_record_write: % changes nothing in SILO', v_action.capability;
  end if;

  v_approved := v_action.detail->>'becomes';
  v_undoes := case when (v_action.detail->>'undoes') ~ '^[0-9a-f-]{36}$'
                   then (v_action.detail->>'undoes')::uuid else null end;

  -- Does this card carry a value per row? Only the undo function writes one,
  -- and a browser may not, so this is a property of the card and not of the
  -- call.
  select exists (
    select 1 from public.silo_action_request_targets t
     where t.action_id = p_action_id and t.status = 'pending' and t.becomes is not null
  ) into v_per_row;

  -- THE VALUE THE PERSON APPROVED, and no other. This function is callable by
  -- `authenticated`, so the argument is an assertion and not an instruction:
  -- without this, somebody who approved "move it to Sent to Factory" could
  -- call it again with any OTHER offered step and that step would be written
  -- and settled as done (review cycle 1, 2026-12-07).
  if v_per_row then
    if p_value is not null then
      raise exception 'value_not_approved: that card carries its own value for each record, so there is no value to pass';
    end if;
  else
    if coalesce(v_approved, '') = '' then
      raise exception 'no_approved_value: that card carries no value to write';
    end if;
    if p_value is distinct from v_approved then
      raise exception 'value_not_approved: that card was approved to set %, not %', v_approved, p_value;
    end if;
  end if;

  v_column := v_cap.record_write->>'column';

  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = v_column
  ) then
    raise exception 'record_write_unknown: public.%.% does not exist', v_cap.target_table, v_column;
  end if;

  -- A column nobody may change this way, whatever a declaration says: who the
  -- row belongs to, which tenant it is in, and the audit trail. The same list
  -- 20261206004500 keeps, and a new protected column is added to both.
  if v_column in ('id', 'company_entity_id', 'created_at', 'created_by', 'created_by_grant_id',
                  'created_via', 'created_by_app', 'is_private', 'updated_at') then
    raise exception 'column_protected: % is not a column SILO offers to change', v_column;
  end if;

  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = 'company_entity_id'
  ) then
    raise exception 'target_not_scoped: public.% carries no company_entity_id', v_cap.target_table;
  end if;

  -- What SILO is about to overwrite, written down first, by the one thing that
  -- may write it.
  perform public.silo_action_record_write_begin(p_action_id);

  v_update := format(
    'update public.%I set %I = $1%s where id = $2',
    v_cap.target_table,
    v_column,
    case when exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_cap.target_table
         and c.column_name = 'updated_at'
    ) then ', updated_at = now()' else '' end);

  -- THE UNDO'S OWN STATEMENT, and the reason it is a different one: putting a
  -- record back is only honest while the record still holds what SILO wrote.
  -- Proposal checks that, but approval happens later and anybody may move the
  -- record in between -- so the check belongs in the WRITE, where it is a
  -- condition rather than a read that can go stale. A record somebody has
  -- moved since matches nothing, changes zero rows, and settles as not
  -- changed: theirs is the newer decision and the card reports the truth.
  v_update_undo := format(
    'update public.%I set %I = $1%s where id = $2 and %I::text = $3',
    v_cap.target_table,
    v_column,
    case when exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_cap.target_table
         and c.column_name = 'updated_at'
    ) then ', updated_at = now()' else '' end,
    v_column);

  -- Every record on the card, each written on its own, because a workspace may
  -- let this person move five of them and not the sixth -- and a card that
  -- hides that is worse than six cards. A card that still carries its own
  -- target and no target rows is one iteration of the same loop.
  for v_target in
    (select t.id as row_id, t.target_id, t.label, coalesce(t.becomes, v_approved) as value
       from public.silo_action_request_targets t
      where t.action_id = p_action_id and t.status = 'pending'
      order by t.created_at, t.id)
    union all
    (select null::uuid, v_action.target_id, v_action.detail->>'record', v_approved
      where v_action.target_id is not null
        and not exists (select 1 from public.silo_action_request_targets t2
                         where t2.action_id = p_action_id))
  loop
    v_total := v_total + 1;
    v_value := v_target.value;
    if coalesce(v_value, '') = '' then
      raise exception 'no_approved_value: one of those records carries no value to write';
    end if;

    if v_undoes is not null then
      -- AN UNDO RESTORES WHAT SILO RECORDED, and only that. The value must be
      -- the `was` SILO itself wrote for this very record on the card being
      -- reversed -- server-written, never writable from a browser -- which is
      -- why an undo may restore a step this workspace no longer OFFERS
      -- (putting a record back where it was is not choosing a new value for
      -- it) without that becoming a way to write anything at all.
      -- `becomes` of the card being reversed comes back with it: that is what
      -- SILO WROTE, and the undo may only overwrite that exact value.
      select coalesce(o.becomes, a.detail->>'becomes') into v_expected
        from public.silo_action_request_targets o
        join public.silo_action_requests a on a.id = o.action_id
       where o.action_id = v_undoes
         and o.target_table = v_cap.target_table
         and o.target_id = v_target.target_id
         and o.status = 'done'
         and o.was is not distinct from v_value
         and a.company_entity_id = v_action.company_entity_id
         and a.capability = v_action.capability
       limit 1;
      if not found or coalesce(v_expected, '') = '' then
        raise exception 'value_not_restorable: % is not what SILO recorded that record held', v_value;
      end if;
    else
      -- And it must STILL be one this workspace is offered. Anything else is a
      -- value nobody declared, whoever asked for it -- and for a purchase
      -- order that is what keeps approve, close and cancel out of reach.
      if not exists (
        select 1 from public.silo_action_record_write_options(v_action.capability) o
         where o.value = v_value
      ) then
        raise exception 'value_not_offered: % is not one of the values % may set here', v_value, v_action.capability;
      end if;
    end if;

    if v_undoes is not null then
      execute v_update_undo using v_value, v_target.target_id, v_expected;
    else
      execute v_update using v_value, v_target.target_id;
    end if;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then v_changed := v_changed + 1; end if;
    v_outcome := v_outcome || jsonb_build_object(
      'record', v_target.label,
      'value', v_value,
      'rows', v_rows);
  end loop;

  if v_total = 0 then
    raise exception 'no_target: that action does not point at a SILO record this can change';
  end if;

  -- Zero rows is RLS refusing, which is a real answer and not an error: the
  -- row settles as failed and says so, rather than reporting the attempt. The
  -- settle function is told nothing about any of this -- it READS every record
  -- -- so the row counts here are a check on the same answer and never the
  -- source of it.
  v_done := public.silo_action_settle_record_write(p_action_id);

  return jsonb_build_object(
    'changed', v_done,
    'records', v_total,
    'written', v_changed,
    'table', v_cap.target_table,
    'column', v_column,
    'rows', v_outcome);
end;
$$;

comment on function public.silo_action_apply_record_write(uuid, text) is
  'Carries out an APPROVED card that changes SILO''s own records: the table and column the capability declares, every record the card names, and a value this workspace is offered -- or, for an undo card, the value SILO recorded that record held. SECURITY INVOKER, so RLS decides per record; a record SILO may not change settles as failed on its own and the card as partial. 20261207180000 made it one row or many.';

revoke all on function public.silo_action_apply_record_write(uuid, text) from public, anon;
grant execute on function public.silo_action_apply_record_write(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Settling, by reading every record
-- ---------------------------------------------------------------------------
-- Still told NOTHING AT ALL BEYOND WHICH CARD, for the reason two rounds of
-- review on 20261207060000 established: every other argument turned out to be
-- a way of asserting the outcome rather than reporting it. The values come
-- from the card -- the parent's `becomes`, or each row's own -- and the
-- comparison is against the record.

create or replace function public.silo_action_settle_record_write(
  p_action_id uuid
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_approved text;
  v_target record;
  v_value text;
  v_now text;
  v_row_done boolean;
  v_done integer := 0;
  v_total integer := 0;
  v_status text;
begin
  -- The caller must be able to SEE the action under their own RLS, which is
  -- what keeps a definer function from settling somebody else's. The second
  -- read, as definer, is what it then settles by.
  if not exists (
    select 1 from public.silo_action_requests
     where id = p_action_id and company_entity_id = active_company_id()
  ) then
    raise exception 'action_not_found: that action is not available in this workspace';
  end if;

  select * into v_action from public.silo_action_requests where id = p_action_id;
  select * into v_cap from public.silo_action_capabilities
   where capability = v_action.capability;
  if not found or v_cap.record_write is null then
    raise exception 'no_record_write: % changes nothing in SILO', v_action.capability;
  end if;
  v_column := v_cap.record_write->>'column';
  v_approved := v_action.detail->>'becomes';

  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = v_column
  ) then
    raise exception 'record_write_unknown: public.%.% does not exist', v_cap.target_table, v_column;
  end if;

  for v_target in
    (select t.id as row_id, t.target_id, coalesce(t.becomes, v_approved) as value
       from public.silo_action_request_targets t
      where t.action_id = p_action_id and t.status = 'pending'
      order by t.created_at, t.id)
    union all
    (select null::uuid, v_action.target_id, v_approved
      where v_action.target_id is not null
        and not exists (select 1 from public.silo_action_request_targets t2
                         where t2.action_id = p_action_id))
  loop
    v_value := v_target.value;
    -- THE VALUE ON THE CARD. Not an argument: see the note above.
    if coalesce(v_value, '') = '' then
      raise exception 'no_approved_value: that card carries no value to settle against';
    end if;

    -- The declared column of the declared table, catalog-verified and quoted,
    -- read for THIS record and nothing else. A row that is gone, or a value
    -- that is not the approved one, is a record that did not move.
    v_now := null;
    execute format('select %I::text from public.%I where id = $1', v_column, v_cap.target_table)
      into v_now using v_target.target_id;
    v_row_done := v_now is not null and v_now = v_value;

    v_total := v_total + 1;
    if v_row_done then v_done := v_done + 1; end if;

    if v_target.row_id is not null then
      update public.silo_action_request_targets
         set status = case when v_row_done then 'done' else 'failed' end,
             settled_at = now(),
             error = case when v_row_done then null
                          else 'Nothing was changed: you may not change that record in SILO.' end,
             updated_at = now()
       where id = v_target.row_id and status = 'pending';
    end if;
  end loop;

  -- ALL, NONE, OR SOME. Some is its own settled outcome: a card reporting
  -- `done` with one record untouched, or `failed` with five real writes behind
  -- it, would both be untrue.
  v_status := case when v_total = 0 then 'failed'
                   when v_done = v_total then 'done'
                   when v_done = 0 then 'failed'
                   else 'partial' end;

  update public.silo_action_requests
     set status = v_status,
         settled_at = now(),
         attempts = attempts + 1,
         result = case when v_done > 0
                       then jsonb_build_object('changed', v_done, 'of', v_total)
                       else result end,
         error = case when v_done = v_total then null
                      when v_done = 0 then 'Nothing was changed: you may not change that record in SILO.'
                      else format('%s of %s records were changed; the rest are not yours to change in SILO.', v_done, v_total) end,
         updated_at = now()
   where id = p_action_id and status = 'approved';

  return v_done > 0 and v_done = v_total;
end;
$$;

comment on function public.silo_action_settle_record_write(uuid) is
  'Settles a record_write card by READING every record it names and comparing each with the value on the CARD: a record done only where it really holds the value a person approved, and the card done, partial or failed by how many did. SECURITY DEFINER because a settled card is not writable from a browser, and scoped to a card the caller can already see. It takes nothing but the card''s id, so a direct call can assert nothing. 20261207180000.';

revoke all on function public.silo_action_settle_record_write(uuid) from public, anon;
grant execute on function public.silo_action_settle_record_write(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. The list of everything that ran
-- ---------------------------------------------------------------------------
-- A function and not a view, for one reason: whether a change can still be
-- undone depends on what the record holds NOW, which is a read of a declared
-- table and a view cannot do a dynamic one. Everything else about a row is
-- already written down, so nothing here recomputes what happened -- it reports
-- it, and adds the one live fact a person needs before pressing Undo.
--
-- SECURITY INVOKER: the caller sees their own workspace's cards and no others,
-- exactly as they see the cards themselves.

create or replace function public.silo_action_history(
  p_since timestamptz default null,
  p_limit integer default 50
) returns table (
  id uuid,
  capability text,
  noun text,
  title text,
  status text,
  kind text,
  what text,
  via text,
  field text,
  approved_by uuid,
  approved_at timestamptz,
  settled_at timestamptz,
  records integer,
  records_changed integer,
  rows jsonb,
  undoes uuid,
  undo_state text,
  undo_records integer
)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_action record;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_target record;
  v_now text;
  v_rows jsonb;
  v_total integer;
  v_changed integer;
  v_undoable integer;
  v_restorable integer;
  v_state text;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  for v_action in
    select r.*, c.label as connection_label
      from public.silo_action_requests r
      left join public.silo_mcp_connections c on c.id = r.connection_id
     where r.status in ('done', 'partial', 'failed', 'unknown')
       and (p_since is null or r.settled_at >= p_since)
     order by r.settled_at desc nulls last, r.created_at desc
     limit v_limit
  loop
    -- Qualified: this function's OUT parameters carry the same names as these
    -- columns, and an unqualified one is ambiguous.
    select * into v_cap from public.silo_action_capabilities c2
     where c2.capability = v_action.capability;

    v_rows := '[]'::jsonb;
    v_total := 0;
    v_changed := 0;
    v_undoable := 0;
    v_restorable := 0;
    v_column := case when v_cap.record_write is not null then v_cap.record_write->>'column' else null end;

    -- A record card: one line per record, with what it was, what it became,
    -- and whether the record still holds what SILO wrote -- which is the only
    -- honest basis for offering an undo.
    if v_column is not null and exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_cap.target_table
         and c.column_name = v_column
    ) then
      -- `recorded` is the whole of the difference between a card SILO holds a
      -- per-record `was` for and one that ran BEFORE this migration. A card
      -- from before it is still listed, with what its detail said -- but it
      -- can never be undone, because the write path restores only from a
      -- target row SILO itself wrote, and offering a button that would come
      -- back `value_not_restorable` is worse than saying so.
      for v_target in
        (select t.target_id, t.label, t.was, coalesce(t.becomes, v_action.detail->>'becomes') as value,
                t.status, true as recorded
           from public.silo_action_request_targets t
          where t.action_id = v_action.id and t.status in ('done', 'failed')
          order by t.created_at, t.id)
        union all
        (select v_action.target_id, v_action.detail->>'record', v_action.detail->>'now',
                v_action.detail->>'becomes',
                case when v_action.status = 'done' then 'done' else 'failed' end,
                false
          where v_action.target_id is not null
            and not exists (select 1 from public.silo_action_request_targets t2
                             where t2.action_id = v_action.id))
      loop
        v_total := v_total + 1;
        if v_target.status = 'done' then v_changed := v_changed + 1; end if;
        v_now := null;
        -- Read as the CALLER: a record this person cannot see reports no
        -- current value, and an undo is then not offered for it.
        execute format('select %I::text from public.%I where id = $1 and company_entity_id = active_company_id()',
                       v_column, v_cap.target_table)
          into v_now using v_target.target_id;
        -- Something SILO could put back at all: it wrote the record and
        -- recorded what it held. That is what separates "somebody has moved
        -- it since" from "there was never anything to put back", which is
        -- every card from before this migration.
        if v_target.recorded and v_target.status = 'done' and v_target.was is not null then
          v_restorable := v_restorable + 1;
          if v_now is not null and v_now = v_target.value then
            v_undoable := v_undoable + 1;
          end if;
        end if;
        v_rows := v_rows || jsonb_build_object(
          'record', v_target.label,
          'was', v_target.was,
          'becomes', v_target.value,
          'now', v_now,
          'status', v_target.status);
      end loop;
    end if;

    -- WHICH KIND OF UNDO, said in one word the page can show without knowing
    -- what any capability is:
    --   reversible    -- SILO wrote it and the record still holds that value
    --   changed_since -- somebody has moved it since; theirs is the newer
    --                    decision and SILO will not overwrite it
    --   outside       -- it left SILO. An email is sent; an item created in a
    --                    connected system exists at their end
    --   local         -- nothing in SILO changed (a draft on that device)
    --   nothing       -- nothing was changed, so there is nothing to put back
    v_state := case
      when v_cap.record_write is null and v_action.connection_id is not null then 'outside'
      when v_cap.record_write is null then 'local'
      when v_action.status not in ('done', 'partial') then 'nothing'
      when v_undoable > 0 then 'reversible'
      when v_restorable > 0 then 'changed_since'
      else 'nothing'
    end;

    return query select
      v_action.id,
      v_action.capability,
      v_cap.noun,
      v_action.title,
      v_action.status,
      coalesce(v_action.detail->>'kind',
               case when v_cap.record_write is not null then 'record_write' else null end),
      coalesce(v_action.detail->>'record', v_action.detail->>'po_name', v_action.title),
      coalesce(v_action.connection_label, case when v_cap.record_write is not null then 'SILO' else null end),
      v_column,
      v_action.approved_by,
      v_action.approved_at,
      v_action.settled_at,
      greatest(v_total, 0),
      v_changed,
      v_rows,
      case when (v_action.detail->>'undoes') ~ '^[0-9a-f-]{36}$'
           then (v_action.detail->>'undoes')::uuid else null end,
      v_state,
      v_undoable;
  end loop;
end;
$$;

comment on function public.silo_action_history(timestamptz, integer) is
  'Every Ask SILO action that settled, newest first: what it was, who approved it, what each record held before and after, and whether it can still be undone -- which is a live read of the record, so it is a function rather than a view. SECURITY INVOKER, so a person sees their own workspace. 20261207180000.';

revoke all on function public.silo_action_history(timestamptz, integer) from public, anon;
grant execute on function public.silo_action_history(timestamptz, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Undo, as a card
-- ---------------------------------------------------------------------------
-- It proposes; it does not write. The reversing card then goes through the
-- same approve path, the same per-record authority gate and the same RLS as
-- any other, which is why this function checks who may SEE the original and
-- leaves who may DO it to the gate that already decides that.
--
-- It restores only what SILO recorded, and only where the record still holds
-- it. A record somebody has moved since is left alone and named: theirs is the
-- newer decision.

create or replace function public.silo_action_undo(p_action_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := active_company_id();
  v_user uuid := auth.uid();
  v_action public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_target record;
  v_now text;
  v_new_id uuid;
  v_title text;
  v_count integer := 0;
  v_skipped integer := 0;
begin
  if v_company is null or v_user is null then
    raise exception 'no_active_company: sign in and pick a workspace first' using errcode = 'check_violation';
  end if;
  if not silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_action from public.silo_action_requests
   where id = p_action_id and company_entity_id = v_company;
  if v_action.id is null then
    raise exception 'unknown_action: no such action in this workspace' using errcode = 'check_violation';
  end if;
  if v_action.status not in ('done', 'partial') then
    raise exception 'nothing_to_undo: that card is %, so nothing was changed', v_action.status
      using errcode = 'check_violation';
  end if;

  select * into v_cap from public.silo_action_capabilities where capability = v_action.capability;
  if v_cap.capability is null or v_cap.record_write is null or v_cap.target_table is null then
    raise exception 'cannot_undo: that action did not change one of SILO''s own records, so SILO cannot take it back'
      using errcode = 'check_violation';
  end if;
  if v_cap.active is not true then
    raise exception 'capability_withdrawn: SILO no longer carries out %', v_action.capability
      using errcode = 'check_violation';
  end if;
  v_column := v_cap.record_write->>'column';

  -- An undo of an undo is an ordinary card and allowed; an undo of a card that
  -- already has one open is not, because the second would restore a value the
  -- first is about to change.
  if exists (
    select 1 from public.silo_action_requests r
     where r.company_entity_id = v_company
       and (r.detail->>'undoes') = p_action_id::text
       and r.status in ('proposed', 'approved', 'running')
  ) then
    raise exception 'already_undoing: there is already an open card to undo that one'
      using errcode = 'check_violation';
  end if;

  v_title := left(format('Undo: %s', v_action.title), 200);

  insert into public.silo_action_requests
    (company_entity_id, capability, title, detail, target_table, requested_by)
  values (
    v_company,
    v_action.capability,
    v_title,
    jsonb_build_object(
      'kind', 'record_write',
      'undoes', p_action_id::text,
      'record', v_action.detail->>'record',
      'field', v_column),
    v_cap.target_table,
    v_user)
  returning id into v_new_id;

  -- One row per record SILO moved AND still holds, and ONLY from the card's
  -- own target rows. A card that ran before this migration has none, and
  -- `detail.now` is not the same thing: the write path restores only from a
  -- row SILO itself wrote, so proposing from detail would offer a card that
  -- could only come back `value_not_restorable`. Those cards are listed in
  -- the history and report `nothing`, which is the migration boundary said
  -- out loud rather than a button that cannot work.
  for v_target in
    select t.target_id, t.label, t.was, coalesce(t.becomes, v_action.detail->>'becomes') as value
      from public.silo_action_request_targets t
     where t.action_id = p_action_id and t.status = 'done'
     order by t.created_at, t.id
  loop
    if v_target.was is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_now := null;
    execute format('select %I::text from public.%I where id = $1 and company_entity_id = $2',
                   v_column, v_cap.target_table)
      into v_now using v_target.target_id, v_company;
    -- SOMEBODY ELSE'S NEWER DECISION IS NOT UNDONE. The record has to still
    -- hold what SILO wrote.
    if v_now is null or v_now is distinct from v_target.value then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    insert into public.silo_action_request_targets
      (company_entity_id, action_id, capability, target_table, target_id, label, becomes)
    values (v_company, v_new_id, v_action.capability, v_cap.target_table,
            v_target.target_id, v_target.label, v_target.was);
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    -- Nothing to put back, so the card is withdrawn rather than left waiting.
    update public.silo_action_requests
       set status = 'cancelled', updated_at = now()
     where id = v_new_id;
    raise exception 'changed_since: nothing on that card can be put back -- either SILO recorded no earlier value, or those records have moved since'
      using errcode = 'check_violation';
  end if;

  -- The card's own target, where it is a single record, so the older
  -- one-open-per-target index and every link that reads it keep working.
  if v_count = 1 then
    update public.silo_action_requests r
       set target_id = t.target_id,
           title = left(format('Undo: put %s back to %s',
                               coalesce(t.label, 'that record'), t.becomes), 200),
           updated_at = now()
      from public.silo_action_request_targets t
     where r.id = v_new_id and t.action_id = v_new_id;
  else
    update public.silo_action_requests
       set title = left(format('Undo: put %s records back', v_count), 200),
           updated_at = now()
     where id = v_new_id;
  end if;

  return jsonb_build_object(
    'action_id', v_new_id,
    'records', v_count,
    'skipped', v_skipped);
end;
$$;

comment on function public.silo_action_undo(uuid) is
  'Proposes a card that puts back what an earlier card changed: one row per record SILO moved and that still holds what SILO wrote, carrying the value SILO recorded it held. It writes nothing itself -- the new card is approved like any other, through the same per-record authority gate -- and it refuses a card that changed nothing in SILO, a record somebody has moved since, and a second undo of the same card. SECURITY DEFINER because `was` and `becomes` are deliberately not writable from a browser. 20261207180000.';

revoke all on function public.silo_action_undo(uuid) from public, anon;
grant execute on function public.silo_action_undo(uuid) to authenticated;

-- The browser reads these two columns of the target rows; `was` and `becomes`
-- are readable (a person is shown what their own card did) and writable by
-- nobody but the two definer functions above.
grant select on public.silo_action_request_targets to authenticated;
grant insert (company_entity_id, action_id, capability, target_table, target_id, label)
  on public.silo_action_request_targets to authenticated;
