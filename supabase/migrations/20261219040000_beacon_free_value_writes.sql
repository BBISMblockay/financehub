-- Beacon tool-up (2026-12-19, Blake: "okay get after it in one pr").
--
-- FREE VALUES ON A DECLARED RECORD CHANGE. A record_write row named its
--    values as a list (options / options_from). A date, a note or an owner
--    has no list, so the 70 plain saves pages make had no card. A row may now
--    declare  value_type: 'date' | 'text'  (with max_length for text) and no
--    list. Everything else about the card is unchanged: the person approves
--    the exact value, apply writes only that value (as the column's own
--    type), SECURITY INVOKER so RLS decides, the receipt and undo are the
--    same rows. Numbers are left out on purpose: settle compares column::text
--    with the card, and 5 vs 5.00 would settle a real write as not done.
-- (Same release: 20261219041000 PO with lines, 20261219042000 the catalog.)

-- ---------------------------------------------------------------------------
-- 1. free values
-- ---------------------------------------------------------------------------
alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_record_write_shape;
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_record_write_shape check (
    record_write is null or (
      jsonb_typeof(record_write) = 'object'
      and length(btrim(coalesce(record_write->>'ask', ''))) between 1 and 120
      and coalesce(record_write->>'column', '') ~ '^[a-z_][a-z0-9_]{0,62}$'
      and (record_write->'find_by' is null
           or coalesce(record_write->>'find_by', '') ~ '^[a-z_][a-z0-9_]{0,62}$')
      and (record_write->'names' is null
           or (jsonb_typeof(record_write->'names') = 'array'
               and jsonb_array_length(record_write->'names') between 1 and 6))
      -- Exactly one source of values: a list, a company table, or a type.
      and (
        (jsonb_typeof(record_write->'options') = 'array'
         and jsonb_array_length(record_write->'options') between 1 and 20
         and record_write->'options_from' is null and record_write->'value_type' is null)
        or
        (jsonb_typeof(record_write->'options_from') = 'object'
         and record_write->'options' is null and record_write->'value_type' is null
         and coalesce(record_write#>>'{options_from,table}', '') ~ '^[a-z_][a-z0-9_]{0,62}$'
         and coalesce(record_write#>>'{options_from,value_column}', '') ~ '^[a-z_][a-z0-9_]{0,62}$')
        or
        (record_write->>'value_type' in ('date', 'text')
         and record_write->'options' is null and record_write->'options_from' is null
         and (record_write->'max_length' is null
              or (jsonb_typeof(record_write->'max_length') = 'number'
                  and (record_write->>'max_length')::numeric between 1 and 5000)))
      )
    )
  );

-- Is this a value the card may carry? A listed row: one of its listed values.
-- A typed row: a real calendar date (YYYY-MM-DD) or a text within its length
-- with no control characters. INVOKER; it reads only the catalog row.
create or replace function public.silo_action_record_write_value_ok(p_capability text, p_value text)
returns boolean
language plpgsql stable security invoker set search_path = public
as $$
declare
  v_rw jsonb;
  v_d date;
begin
  if p_value is null or btrim(p_value) = '' then return false; end if;
  select record_write into v_rw from public.silo_action_capabilities where capability = p_capability and active;
  if v_rw is null then return false; end if;
  if v_rw->>'value_type' = 'date' then
    if p_value !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if;
    begin v_d := p_value::date; exception when others then return false; end;
    return to_char(v_d, 'YYYY-MM-DD') = p_value and v_d between date '2000-01-01' and date '2100-12-31';
  elsif v_rw->>'value_type' = 'text' then
    return length(p_value) <= coalesce((v_rw->>'max_length')::int, 1000)
       and p_value !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'
       and p_value = btrim(p_value);
  end if;
  return exists (select 1 from public.silo_action_record_write_options(p_capability) o where o.value = p_value);
end;
$$;
revoke all on function public.silo_action_record_write_value_ok(text, text) from public, anon;
grant execute on function public.silo_action_record_write_value_ok(text, text) to authenticated, service_role;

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
  v_type text;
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

  -- The value goes in as the COLUMN'S OWN TYPE. A declared free value can
  -- be a date (20261219040000); text into a date column is refused, so the
  -- cast is named rather than left to an implicit one that does not exist.
  select format_type(a.atttypid, a.atttypmod) into v_type
    from pg_attribute a
   where a.attrelid = format('public.%I', v_cap.target_table)::regclass
     and a.attname = v_column and not a.attisdropped;

  v_update := format(
    'update public.%I set %I = $1::%s%s where id = $2',
    v_cap.target_table,
    v_column,
    v_type,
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
    'update public.%I set %I = $1::%s%s where id = $2 and %I::text = $3',
    v_cap.target_table,
    v_column,
    v_type,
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
      -- A declared free value (a date, a short text) has no list to be on;
      -- it must be the TYPE the row declares instead
      -- (silo_action_record_write_value_ok). A listed one must still be listed.
      if not public.silo_action_record_write_value_ok(v_action.capability, v_value) then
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
  'Carries out an APPROVED card that changes SILO''s own records: the table and column the capability declares, every record the card names, and a value the row allows (a listed value, or since 20261219040000 a declared date/text) -- or, for an undo card, the value SILO recorded that record held. Written as the column''s own type. SECURITY INVOKER, so RLS decides per record.';
revoke all on function public.silo_action_apply_record_write(uuid, text) from public, anon;
grant execute on function public.silo_action_apply_record_write(uuid, text) to authenticated;
