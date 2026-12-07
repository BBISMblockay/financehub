-- 20261207193000 -- an undo may not overwrite a newer decision, and a card
-- from before 20261207180000 offers none.
--
-- Review cycle 1 on PR #1574, after that migration had already been applied,
-- which is why these are replacements rather than edits to it.
--
-- 1. THE WINDOW BETWEEN PROPOSING AN UNDO AND RUNNING IT. silo_action_undo()
--    checks that the record still holds what SILO wrote, and then the write
--    updated BY ID -- so anybody who moved the record in between had their
--    newer decision overwritten, which is the opposite of the rule the whole
--    feature is built on. The undo now has its OWN update statement,
--    conditional on the column still holding the value SILO wrote, taken from
--    the card being reversed and never from a caller. A record moved since
--    matches nothing, changes zero rows, and is reported as not changed by the
--    per-record outcome that already exists.
--
-- 2. A CARD THAT RAN BEFORE 20261207180000 has no rows in
--    silo_action_request_targets, so SILO never recorded what its record held.
--    silo_action_history() read `detail.now` as `was` and could report such a
--    card `reversible`, and silo_action_undo() fell back to the same place --
--    but the write restores only from a row SILO itself wrote, so pressing
--    that Undo could only come back `value_not_restorable`. Those cards are
--    now listed with what their detail said and report `nothing`, and the
--    proposal refuses them. The migration boundary said out loud, rather than
--    a button that cannot work.
--
-- 3. A ZERO-ROW UNDO COULD STILL BE RECORDED AS DONE (review cycle 2 on
--    #1577). The guarded write above refuses a record that no longer holds
--    what SILO wrote -- but settlement decided a row was done purely from the
--    record's CURRENT value. So if somebody moved the record back by hand
--    before the card was approved, the write matched nothing and the settle
--    then found the right value and marked the undo done: the runner said
--    "Nothing was put back" while the stored history said it succeeded.
--    Reading the record cannot tell those apart, because both end in the same
--    value. `was` can: silo_action_record_write_begin writes it as the write
--    is about to happen, and the guarded write matched only where the record
--    then held the value this undo was reversing. Both sides are
--    server-written, so there is still nothing a caller can assert.
--
-- Idempotent: four create-or-replace bodies, no schema change, no data
-- change. Grants are unchanged and re-stated for the same reason they were
-- stated the first time.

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
  v_undoes uuid;
  v_expected text;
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
  v_undoes := case when (v_action.detail->>'undoes') ~ '^[0-9a-f-]{36}$'
                   then (v_action.detail->>'undoes')::uuid else null end;

  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = v_column
  ) then
    raise exception 'record_write_unknown: public.%.% does not exist', v_cap.target_table, v_column;
  end if;

  for v_target in
    (select t.id as row_id, t.target_id, coalesce(t.becomes, v_approved) as value, t.was
       from public.silo_action_request_targets t
      where t.action_id = p_action_id and t.status = 'pending'
      order by t.created_at, t.id)
    union all
    (select null::uuid, v_action.target_id, v_approved, null::text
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

    -- AN UNDO IS NOT DONE BECAUSE THE RECORD HAPPENS TO HOLD THE RIGHT VALUE.
    -- If somebody moved it back by hand before the card was approved, the
    -- guarded write matched nothing and SILO did nothing -- and reading the
    -- record cannot tell the two apart, because both end in the same value.
    -- What can: `was`, which silo_action_record_write_begin wrote as the
    -- caller's own write was about to happen. The guarded write matched only
    -- where the record then held the value this undo was reversing, so that is
    -- the test. Both sides are server-written; there is nothing here a caller
    -- can assert. (Review cycle 2 on #1577.)
    if v_undoes is not null then
      v_expected := null;
      select coalesce(o.becomes, a.detail->>'becomes') into v_expected
        from public.silo_action_request_targets o
        join public.silo_action_requests a on a.id = o.action_id
       where o.action_id = v_undoes
         and o.target_id = v_target.target_id
         and o.status = 'done'
         and a.company_entity_id = v_action.company_entity_id
       limit 1;
      v_row_done := v_row_done and v_expected is not null
        and v_target.was is not distinct from v_expected;
    end if;

    v_total := v_total + 1;
    if v_row_done then v_done := v_done + 1; end if;

    if v_target.row_id is not null then
      update public.silo_action_request_targets
         set status = case when v_row_done then 'done' else 'failed' end,
             settled_at = now(),
             error = case when v_row_done then null
                          when v_undoes is not null
                            then 'Nothing was put back: that record has moved since SILO changed it, or is not yours to change.'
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
                      when v_done = 0 and v_undoes is not null
                        then 'Nothing was put back: those records have moved since SILO changed them, or are not yours to change.'
                      when v_done = 0 then 'Nothing was changed: you may not change that record in SILO.'
                      else format('%s of %s records were changed; the rest are not yours to change in SILO.', v_done, v_total) end,
         updated_at = now()
   where id = p_action_id and status = 'approved';

  return v_done > 0 and v_done = v_total;
end;
$$;

comment on function public.silo_action_settle_record_write(uuid) is
  'Settles a record_write card by READING every record it names and comparing each with the value on the CARD: a record done only where it really holds the value a person approved, and the card done, partial or failed by how many did. SECURITY DEFINER because a settled card is not writable from a browser, and scoped to a card the caller can already see. An undo row is done only where SILO''s own record of what that record held says the guarded write matched, because a record somebody moved back by hand reads the same from the outside. It takes nothing but the card''s id, so a direct call can assert nothing. 20261207193000.';

revoke all on function public.silo_action_settle_record_write(uuid) from public, anon;
grant execute on function public.silo_action_settle_record_write(uuid) to authenticated;
