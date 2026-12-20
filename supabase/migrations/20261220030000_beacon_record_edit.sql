-- 20261220030000 -- SILO's canvas edits an existing record from a declared form.
--
-- The scenario bank's "rewrite the latest creator outreach email and keep it a
-- draft" dead-ended: the canvas could create (20261220010000) but not change a
-- record of several fields. This is the edit twin of the create review:
--
--   * a row's `inputs` carries "x-silo-edit": true, the editable properties
--     (same JSON Schema subset as a create, no linked records) and
--     "x-target": {find_by, show, where, order}: how the person picks WHICH
--     record (by its find_by text, newest first by `order`), and the fixed
--     conditions a record must meet to be edited here (e.g. still a draft).
--   * `service_args.update.fixed` holds what the page always sets.
--
-- beacon_edit_record() changes ONLY declared columns of one record, as the
-- person (INVOKER: RLS decides), only when their catalog offers the row, only
-- if the record still holds what they reviewed (compare-and-set) and still
-- meets x-target.where, and keeps a beacon_field_receipts row in the same
-- transaction. A repeated request id returns the first answer. NULL means
-- nothing was saved (changed since review, or not theirs to edit).
-- No EXCEPTION block (the receipt's same-transaction rule). Idempotent.

create or replace function public.beacon_edit_record(p_capability text, p_id uuid, p_values jsonb, p_expect jsonb, p_request uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_cap record;
  v_runnable boolean;
  v_target jsonb;
  v_props jsonb;
  v_required text[];
  v_table text;
  v_name text;
  v_key text;
  v_prop jsonb;
  v_val jsonb;
  v_text text;
  v_set record;
  v_where text := '';
  v_patch jsonb := '{}'::jsonb;
  v_cols text;
  v_old jsonb;
  v_new jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_prior record;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if p_request is null or p_id is null or p_values is null or jsonb_typeof(p_values) <> 'object'
     or p_expect is null or jsonb_typeof(p_expect) <> 'object' then
    raise exception 'Review the record before saving it.' using errcode = '22023';
  end if;

  select c.runnable into v_runnable
    from public.silo_operation_catalog('canvas') c where c.capability = p_capability;
  if v_runnable is not true then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  select c.* into v_cap from public.silo_action_capabilities c where c.capability = p_capability;
  v_target := v_cap.inputs -> 'x-target';
  v_props := v_cap.inputs -> 'properties';
  v_table := v_cap.service_ref;
  v_name := v_target ->> 'find_by';
  if v_cap.service_kind is distinct from 'record_write' or v_cap.catalog_state is distinct from 'canvas'
     or coalesce((v_cap.inputs ->> 'x-silo-edit')::boolean, false) is not true
     or jsonb_typeof(v_target) is distinct from 'object' or jsonb_typeof(v_props) is distinct from 'object'
     or coalesce(v_table, '') !~ '^[a-z_][a-z0-9_]{0,62}$' or coalesce(v_name, '') !~ '^[a-z_][a-z0-9_]{0,62}$'
     or not exists (select 1 from information_schema.columns c
                     where c.table_schema = 'public' and c.table_name = v_table and c.column_name = 'company_entity_id') then
    raise exception 'SILO cannot edit this record here.' using errcode = '22023';
  end if;

  select r.target_id, r.operation, r.record_name into v_prior
    from public.beacon_field_receipts r
   where r.actor_id = auth.uid() and r.request_id = p_request;
  if found then
    if v_prior.operation is distinct from p_capability or v_prior.target_id is distinct from p_id then
      raise exception 'Review the record before saving it.' using errcode = '22023';
    end if;
    return jsonb_build_object('id', v_prior.target_id, 'title', v_prior.record_name, 'capability', p_capability, 'saved', false);
  end if;

  for v_key in select jsonb_object_keys(p_values) union select jsonb_object_keys(p_expect) loop
    if not (v_props ? v_key) then
      raise exception 'That is not a field of this record.' using errcode = '22023';
    end if;
  end loop;
  v_required := array(select jsonb_array_elements_text(coalesce(v_cap.inputs -> 'required', '[]'::jsonb)));

  for v_key, v_prop in select e.key, e.value from jsonb_each(v_props) e loop
    continue when not (p_values ? v_key);
    if v_prop ? 'x-record' or v_prop ? 'x-sets' or not (p_expect ? v_key) then
      raise exception 'Review the record before saving it.' using errcode = '22023';
    end if;
    v_val := p_values -> v_key;
    if jsonb_typeof(v_val) not in ('string', 'null') then
      raise exception '% must be text.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    v_text := nullif(btrim(coalesce(v_val #>> '{}', '')), '');
    if v_text is null and v_key = any (v_required) then
      raise exception '% is required.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    if v_text is not null and v_prop ? 'maxLength' and length(v_text) > (v_prop ->> 'maxLength')::int then
      raise exception '% is too long.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    if v_text is not null and v_prop ? 'enum' and not ((v_prop -> 'enum') ? v_text) then
      raise exception 'Choose one of the listed values for %.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    v_patch := v_patch || jsonb_build_object(v_key, to_jsonb(v_text));
  end loop;
  if v_patch = '{}'::jsonb then
    raise exception 'Nothing to save.' using errcode = '22023';
  end if;
  for v_set in select e.key, e.value from jsonb_each(coalesce(v_cap.service_args #> '{update,fixed}', '{}'::jsonb)) e loop
    v_patch := v_patch || jsonb_build_object(v_set.key, public.beacon_create_value(v_set.value));
  end loop;
  for v_key in select jsonb_object_keys(v_patch) loop
    if v_key !~ '^[a-z_][a-z0-9_]{0,62}$' or v_key in ('id', 'company_entity_id', 'created_at', 'created_by')
       or not exists (select 1 from information_schema.columns c
                       where c.table_schema = 'public' and c.table_name = v_table and c.column_name = v_key) then
      raise exception 'SILO cannot edit this record here.' using errcode = '22023';
    end if;
  end loop;
  -- The conditions a record must still meet to be edited here.
  for v_set in select e.key, e.value from jsonb_each_text(coalesce(v_target -> 'where', '{}'::jsonb)) e loop
    if v_set.key !~ '^[a-z_][a-z0-9_]{0,62}$' then
      raise exception 'SILO cannot edit this record here.' using errcode = '22023';
    end if;
    v_where := v_where || format(' and t.%I::text = %L', v_set.key, v_set.value);
  end loop;

  -- What the person reviewed must still be there (read as them, locked).
  execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.company_entity_id = $2%s for update', v_table, v_where)
    into v_old using p_id, v_co;
  if v_old is null then return null; end if;
  for v_key in select jsonb_object_keys(p_expect) loop
    if (v_old -> v_key) is distinct from (p_expect -> v_key) then return null; end if;
  end loop;

  select string_agg(quote_ident(k), ', ' order by k) into v_cols from jsonb_object_keys(v_patch) k;
  execute format('update public.%I t set (%s) = (select %s from jsonb_populate_record(null::public.%I, $1)) where t.id = $2 and t.company_entity_id = $3%s returning to_jsonb(t)',
                 v_table, v_cols, v_cols, v_table, v_where)
    into v_new using v_patch, p_id, v_co;
  -- An RLS-refused UPDATE changes zero rows and raises nothing.
  if v_new is null then return null; end if;

  for v_key in select jsonb_object_keys(v_patch) loop
    v_changes := v_changes || jsonb_build_object(v_key, jsonb_build_object('was', v_old -> v_key, 'becomes', v_new -> v_key));
  end loop;
  insert into public.beacon_field_receipts
    (company_entity_id, actor_id, operation, target_table, target_id, field, record_name, was, becomes, changes, request_id)
  values (v_co, auth.uid(), p_capability, v_table, p_id, v_name, left(v_new ->> v_name, 150),
          v_old ->> v_name, v_new ->> v_name, v_changes, p_request);

  return jsonb_build_object('id', p_id, 'title', v_new ->> v_name, 'capability', p_capability, 'saved', true);
end
$fn$;
comment on function public.beacon_edit_record(text, uuid, jsonb, jsonb, uuid) is
  'The canvas edit review (v2/beacon-record-edit.mjs): changes declared columns of one record of a catalog row whose inputs carry x-silo-edit, as the caller, when silo_operation_catalog says the row runs here and the record still holds what they reviewed; receipt in the same transaction; NULL = not saved. 20261220030000.';
revoke all on function public.beacon_edit_record(text, uuid, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.beacon_edit_record(text, uuid, jsonb, jsonb, uuid) to authenticated;

-- Rewrite an outreach draft, as Affiliate Studio's draft editor saves it
-- (subject and message of a draft that is still a draft). Its own row, so the
-- broad page row (create/edit/delete batches) stays a page action. It joins
-- the canvas pilot (20261220010000): off until a workspace is the pilot.
create or replace function public.beacon_create_pilot_rewrite_outreach_draft()
returns boolean language sql stable security invoker set search_path = ''
as $$ select public.beacon_create_pilot_gate('rewrite_outreach_draft') $$;
revoke all on function public.beacon_create_pilot_rewrite_outreach_draft() from public, anon;
grant execute on function public.beacon_create_pilot_rewrite_outreach_draft() to authenticated;

insert into public.silo_action_capabilities
select (jsonb_populate_record(null::public.silo_action_capabilities, to_jsonb(c) || jsonb_build_object(
  'capability', 'rewrite_outreach_draft',
  'label', 'Rewrite an outreach draft',
  'catalog_state', 'canvas',
  'active', false,
  'gate', 'beacon_create_pilot_rewrite_outreach_draft',
  'exposure', jsonb_build_object('canvas', true, 'mcp', false, 'background', false),
  'mcp_aliases', '{}'::text[],
  'service_args', jsonb_build_object('beacon_pilot_previous_gate', null,
                    'update', jsonb_build_object('fixed', jsonb_build_object('changed_by', '$me', 'updated_at', '$now'))),
  'inputs', jsonb_build_object(
    'type', 'object', 'additionalProperties', false, 'x-silo-edit', true,
    'required', jsonb_build_array('body'),
    'x-order', jsonb_build_array('subject', 'body'),
    'x-target', jsonb_build_object('find_by', 'subject', 'show', jsonb_build_array('recipient_email', 'recipient_handle'),
                                   'where', jsonb_build_object('state', 'draft'), 'order', 'updated_at'),
    'properties', jsonb_build_object(
      'subject', jsonb_build_object('type', 'string', 'title', 'Subject', 'maxLength', 300),
      'body', jsonb_build_object('type', 'string', 'title', 'Message', 'maxLength', 20000)))))).*
  from public.silo_action_capabilities c
 where c.capability = 'edit_outreach_draft'
on conflict (capability) do nothing;
