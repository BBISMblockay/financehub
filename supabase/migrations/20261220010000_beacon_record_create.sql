-- 20261220010000 -- SILO's canvas creates a record from a declared form.
--
-- The scenario bank's dead ends included "create an ad idea", "add a marketing
-- item", "log a sample" and "add a launch": SILO found what was meant and had
-- no way to make the record (catalog_state 'page'). One shared create review
-- now does all four, and the next one is a row, not code:
--
--   * a row's `inputs` declares the form (JSON Schema properties: title,
--     maxLength, enum, format date, required) and carries "x-silo-create":
--     true. silo_operation_catalog already returns `inputs`, so the review
--     selector and the canvas read the form from the catalog.
--   * a property with "x-record" is another record, chosen by the person
--     (its id): {table, find_by, column, copy}. "x-sets" maps a choice to
--     the columns it sets ("$now" = now(), "$me" = the person).
--   * "x-order" is the form's field order (jsonb does not keep key order).
--   * `service_args.insert` holds what the page always sets: {title, fixed}.
--
-- beacon_create_record() inserts ONLY declared columns, as the person
-- (SECURITY INVOKER: the table's RLS decides), only when the caller's catalog
-- says the row runs on the canvas now (so a gate, a viewer and, once
-- 20261219061000 is applied, a workspace switch all apply), and keeps a
-- beacon_field_receipts row in the same transaction. A retry with the same
-- request id returns the first record instead of a second one.
-- No EXCEPTION block: a subtransaction would give the insert another xid and
-- the receipt's same-transaction rule would refuse it. Idempotent.

alter table public.beacon_field_receipts add column if not exists request_id uuid;
grant insert (request_id) on public.beacon_field_receipts to authenticated;
create unique index if not exists beacon_field_receipts_request
  on public.beacon_field_receipts (actor_id, request_id) where request_id is not null;

create or replace function public.beacon_create_value(p_value jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $fn$
  select case
    when p_value = '"$now"'::jsonb then to_jsonb(now())
    when p_value = '"$me"'::jsonb then to_jsonb(auth.uid())
    else p_value end
$fn$;
revoke all on function public.beacon_create_value(jsonb) from public, anon;
grant execute on function public.beacon_create_value(jsonb) to authenticated;

create or replace function public.beacon_create_record(p_capability text, p_values jsonb, p_request uuid)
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
  v_ins jsonb;
  v_props jsonb;
  v_required text[];
  v_table text;
  v_title text;
  v_key text;
  v_prop jsonb;
  v_val jsonb;
  v_text text;
  v_spec jsonb;
  v_found jsonb;
  v_set record;
  v_row jsonb := '{}'::jsonb;
  v_cols text;
  v_new jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_prior record;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if p_request is null or p_values is null or jsonb_typeof(p_values) <> 'object' then
    raise exception 'Review the record before creating it.' using errcode = '22023';
  end if;

  if p_capability in ('create_ad_idea', 'create_marketing_item', 'create_launch', 'log_sample') and not public.beacon_create_pilot_for_me() then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;

  -- What SILO offers this person here, now (gate, viewer, switches).
  select c.runnable into v_runnable
    from public.silo_operation_catalog('canvas') c where c.capability = p_capability;
  if v_runnable is not true then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  select c.* into v_cap from public.silo_action_capabilities c where c.capability = p_capability;
  v_ins := v_cap.service_args -> 'insert';
  v_props := v_cap.inputs -> 'properties';
  v_table := v_cap.service_ref;
  v_title := v_ins ->> 'title';
  if v_cap.service_kind is distinct from 'record_write' or v_cap.catalog_state is distinct from 'canvas'
     or coalesce((v_cap.inputs ->> 'x-silo-create')::boolean, false) is not true
     or jsonb_typeof(v_ins) is distinct from 'object' or jsonb_typeof(v_props) is distinct from 'object'
     or coalesce(v_table, '') !~ '^[a-z_][a-z0-9_]{0,62}$' or coalesce(v_title, '') !~ '^[a-z_][a-z0-9_]{0,62}$'
     or not exists (select 1 from information_schema.columns c
                     where c.table_schema = 'public' and c.table_name = v_table and c.column_name = 'company_entity_id') then
    raise exception 'SILO cannot create this record here.' using errcode = '22023';
  end if;

  -- A retry of the same review returns the record it made.
  select r.target_id, r.operation, r.record_name into v_prior
    from public.beacon_field_receipts r
   where r.actor_id = auth.uid() and r.request_id = p_request;
  if found then
    if v_prior.operation is distinct from p_capability then
      raise exception 'Review the record before creating it.' using errcode = '22023';
    end if;
    return jsonb_build_object('id', v_prior.target_id, 'title', v_prior.record_name, 'capability', p_capability,
      'page_href', v_cap.page_href, 'created', false);
  end if;

  for v_key in select jsonb_object_keys(p_values) loop
    if not (v_props ? v_key) then
      raise exception 'That is not a field of this record.' using errcode = '22023';
    end if;
  end loop;
  v_required := array(select jsonb_array_elements_text(coalesce(v_cap.inputs -> 'required', '[]'::jsonb)));

  for v_key, v_prop in select e.key, e.value from jsonb_each(v_props) e loop
    v_val := p_values -> v_key;
    if v_val is not null and jsonb_typeof(v_val) not in ('string', 'null') then
      raise exception '% must be text.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    v_text := nullif(btrim(coalesce(v_val #>> '{}', '')), '');
    if v_text is null then
      if v_key = any (v_required) then
        raise exception '% is required.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
      end if;
      continue;
    end if;
    if v_prop ? 'maxLength' and length(v_text) > (v_prop ->> 'maxLength')::int then
      raise exception '% is too long.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    if v_prop ? 'enum' and not ((v_prop -> 'enum') ? v_text) then
      raise exception 'Choose one of the listed values for %.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    -- A real calendar day, checked without a cast that would raise its own error.
    if v_prop ->> 'format' = 'date' and (v_text !~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'
       or substr(v_text, 9, 2)::int > extract(day from (make_date(substr(v_text, 1, 4)::int, substr(v_text, 6, 2)::int, 1)
                                                        + interval '1 month - 1 day'))::int) then
      raise exception '% must be a date (YYYY-MM-DD).', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    if v_prop ? 'pattern' and v_text !~ (v_prop ->> 'pattern') then
      raise exception '% is not in the expected form.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;

    if v_prop ? 'x-record' then
      -- Another record, chosen by the person: read as them, in this workspace.
      v_spec := v_prop -> 'x-record';
      if coalesce(v_spec ->> 'table', '') !~ '^[a-z_][a-z0-9_]{0,62}$' or coalesce(v_spec ->> 'column', '') !~ '^[a-z_][a-z0-9_]{0,62}$'
         or v_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'Choose the % from the list.', lower(coalesce(v_prop ->> 'title', v_key)) using errcode = '22023';
      end if;
      execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.company_entity_id = $2', v_spec ->> 'table')
        into v_found using v_text::uuid, v_co;
      if v_found is null then
        raise exception 'That % is not in this workspace.', lower(coalesce(v_prop ->> 'title', v_key)) using errcode = '22023';
      end if;
      v_row := v_row || jsonb_build_object(v_spec ->> 'column', v_found -> 'id');
      for v_set in select e.key, e.value from jsonb_each_text(coalesce(v_spec -> 'copy', '{}'::jsonb)) e loop
        v_row := v_row || jsonb_build_object(v_set.key, v_found -> v_set.value);
      end loop;
    elsif v_prop ? 'x-sets' then
      for v_set in select e.key, e.value from jsonb_each(coalesce(v_prop -> 'x-sets' -> v_text, '{}'::jsonb)) e loop
        v_row := v_row || jsonb_build_object(v_set.key, public.beacon_create_value(v_set.value));
      end loop;
    else
      v_row := v_row || jsonb_build_object(v_key, to_jsonb(v_text));
    end if;
  end loop;

  for v_set in select e.key, e.value from jsonb_each(coalesce(v_ins -> 'fixed', '{}'::jsonb)) e loop
    v_row := v_row || jsonb_build_object(v_set.key, public.beacon_create_value(v_set.value));
  end loop;
  v_row := v_row || jsonb_build_object('company_entity_id', v_co);

  if not (v_row ? v_title) then
    raise exception 'Give the record a name.' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_row) loop
    if v_key !~ '^[a-z_][a-z0-9_]{0,62}$' or v_key in ('id', 'created_at', 'updated_at')
       or not exists (select 1 from information_schema.columns c
                       where c.table_schema = 'public' and c.table_name = v_table and c.column_name = v_key) then
      raise exception 'SILO cannot create this record here.' using errcode = '22023';
    end if;
  end loop;
  select string_agg(quote_ident(k), ', ' order by k) into v_cols from jsonb_object_keys(v_row) k;

  execute format('insert into public.%I as t (%s) select %s from jsonb_populate_record(null::public.%I, $1) returning to_jsonb(t)',
                 v_table, v_cols, v_cols, v_table)
    into v_new using v_row;

  for v_key in select jsonb_object_keys(v_row) loop
    continue when v_key = 'company_entity_id';
    v_changes := v_changes || jsonb_build_object(v_key, jsonb_build_object('was', null, 'becomes', v_new -> v_key));
  end loop;
  insert into public.beacon_field_receipts
    (company_entity_id, actor_id, operation, target_table, target_id, field, record_name, was, becomes, changes, request_id)
  values (v_co, auth.uid(), p_capability, v_table, (v_new ->> 'id')::uuid, v_title, left(v_new ->> v_title, 150),
          null, v_new ->> v_title, v_changes, p_request);

  return jsonb_build_object('id', v_new ->> 'id', 'title', v_new ->> v_title, 'capability', p_capability,
    'page_href', v_cap.page_href, 'created', true);
end
$fn$;
comment on function public.beacon_create_record(text, jsonb, uuid) is
  'The canvas create review (v2/beacon-record-create.mjs): inserts one record of a catalog row whose inputs carry x-silo-create, only the declared columns, as the caller, when silo_operation_catalog says the row runs here; keeps a receipt in the same transaction; a repeated request id returns the first record. 20261220010000.';
revoke all on function public.beacon_create_record(text, jsonb, uuid) from public, anon;
grant execute on function public.beacon_create_record(text, jsonb, uuid) to authenticated;

-- The four forms, as their pages save them. Only what the page itself sets
-- is declared; everything else keeps the table's default.
update public.silo_action_capabilities
   set catalog_state = 'canvas',
       inputs = jsonb_build_object(
         'type', 'object', 'additionalProperties', false, 'x-silo-create', true,
         'required', jsonb_build_array('title'),
         'x-order', jsonb_build_array('title', 'hook', 'angle', 'body_draft', 'format', 'objective', 'destination_url', 'notes'),
         'properties', jsonb_build_object(
           'title', jsonb_build_object('type', 'string', 'title', 'Title', 'maxLength', 200),
           'hook', jsonb_build_object('type', 'string', 'title', 'Hook', 'maxLength', 500),
           'angle', jsonb_build_object('type', 'string', 'title', 'Angle', 'maxLength', 2000),
           'body_draft', jsonb_build_object('type', 'string', 'title', 'Body copy', 'maxLength', 5000),
           'format', jsonb_build_object('type', 'string', 'title', 'Format',
              'enum', jsonb_build_array('image', 'video', 'carousel', 'ugc', 'catalog', 'other')),
           'objective', jsonb_build_object('type', 'string', 'title', 'Objective',
              'enum', jsonb_build_array('purchase', 'thruplay', 'subscribers', 'followers', 'traffic', 'other')),
           'destination_url', jsonb_build_object('type', 'string', 'title', 'Destination URL', 'maxLength', 2000, 'pattern', '^https?://\S+$'),
           'notes', jsonb_build_object('type', 'string', 'title', 'Notes', 'maxLength', 5000))),
       service_args = service_args || jsonb_build_object('insert', jsonb_build_object(
         'title', 'title', 'fixed', jsonb_build_object('status', 'idea', 'source', 'ask_silo')))
 where capability = 'create_ad_idea' and service_kind = 'record_write' and service_ref = 'ad_ideas';

update public.silo_action_capabilities
   set catalog_state = 'canvas',
       inputs = jsonb_build_object(
         'type', 'object', 'additionalProperties', false, 'x-silo-create', true,
         'required', jsonb_build_array('launch', 'item_title', 'channel'),
         'x-order', jsonb_build_array('launch', 'item_title', 'channel', 'scheduled_date', 'owner', 'notes'),
         'properties', jsonb_build_object(
           'launch', jsonb_build_object('type', 'string', 'title', 'Launch', 'maxLength', 160,
              'x-record', jsonb_build_object('table', 'launch_calendar', 'find_by', 'title', 'column', 'launch_id')),
           'item_title', jsonb_build_object('type', 'string', 'title', 'Title', 'maxLength', 200),
           'channel', jsonb_build_object('type', 'string', 'title', 'Type', 'maxLength', 80, 'default', 'email'),
           'scheduled_date', jsonb_build_object('type', 'string', 'title', 'Date', 'format', 'date'),
           'owner', jsonb_build_object('type', 'string', 'title', 'Owner', 'maxLength', 120),
           'notes', jsonb_build_object('type', 'string', 'title', 'Notes', 'maxLength', 5000))),
       service_args = service_args || jsonb_build_object('insert', jsonb_build_object(
         'title', 'item_title', 'fixed', jsonb_build_object('status', 'planned')))
 where capability = 'create_marketing_item' and service_kind = 'record_write' and service_ref = 'launch_channel_items';

-- Launch Calendar refuses a launch whose sales cannot be measured
-- (v2/launch-product-link.js decideSave): no PO and no products attached
-- needs "attach after saving" or "not known yet". The same choice is asked here.
update public.silo_action_capabilities
   set catalog_state = 'canvas',
       inputs = jsonb_build_object(
         'type', 'object', 'additionalProperties', false, 'x-silo-create', true,
         'required', jsonb_build_array('title', 'launch_date', 'products'),
         'x-order', jsonb_build_array('title', 'launch_date', 'products', 'launch_type', 'details', 'notes'),
         'properties', jsonb_build_object(
           'title', jsonb_build_object('type', 'string', 'title', 'Title', 'maxLength', 200),
           'launch_date', jsonb_build_object('type', 'string', 'title', 'Launch date', 'format', 'date'),
           'launch_type', jsonb_build_object('type', 'string', 'title', 'Type', 'maxLength', 80),
           'details', jsonb_build_object('type', 'string', 'title', 'Details', 'maxLength', 5000),
           'notes', jsonb_build_object('type', 'string', 'title', 'Notes', 'maxLength', 5000),
           'products', jsonb_build_object('type', 'string', 'title', 'Products',
              'enum', jsonb_build_array('attach_later', 'not_known'),
              'x-enumLabels', jsonb_build_array('I''ll attach products after saving', 'Not known yet'),
              'x-sets', jsonb_build_object('attach_later', '{}'::jsonb,
                                           'not_known', jsonb_build_object('products_unknown_at', '$now'))))),
       service_args = service_args || jsonb_build_object('insert', jsonb_build_object(
         'title', 'title', 'fixed', jsonb_build_object('created_by', '$me')))
 where capability = 'create_launch' and service_kind = 'record_write' and service_ref = 'launch_calendar';

-- Products writes samples only for people who may write purchasing records
-- (RLS: po_builder_can_write()), so the row carries that gate.
update public.silo_action_capabilities
   set catalog_state = 'canvas',
       gate = coalesce(gate, 'po_builder_can_write'),
       inputs = jsonb_build_object(
         'type', 'object', 'additionalProperties', false, 'x-silo-create', true,
         'required', jsonb_build_array('product_title'),
         'x-order', jsonb_build_array('product_title', 'factory', 'product_type', 'collection', 'bulk_eta', 'notes'),
         'properties', jsonb_build_object(
           'product_title', jsonb_build_object('type', 'string', 'title', 'Product', 'maxLength', 200),
           'factory', jsonb_build_object('type', 'string', 'title', 'Factory', 'maxLength', 150,
              'x-record', jsonb_build_object('table', 'factories', 'find_by', 'factory_name', 'column', 'factory_id',
                                             'copy', jsonb_build_object('factory_name', 'factory_name'))),
           'product_type', jsonb_build_object('type', 'string', 'title', 'Product type', 'maxLength', 80),
           'collection', jsonb_build_object('type', 'string', 'title', 'Collection', 'maxLength', 120),
           'bulk_eta', jsonb_build_object('type', 'string', 'title', 'Bulk ETA', 'format', 'date'),
           'notes', jsonb_build_object('type', 'string', 'title', 'Notes', 'maxLength', 5000))),
       service_args = service_args || jsonb_build_object('insert', jsonb_build_object(
         'title', 'product_title', 'fixed', '{}'::jsonb))
 where capability = 'log_sample' and service_kind = 'record_write' and service_ref = 'product_samples';

-- Empty on deployment. Only the database operator can provision the verified
-- Test Company UUID. The singleton prevents enabling multiple tenants.
create table if not exists public.beacon_create_pilot (
  singleton boolean primary key default true check (singleton),
  company_entity_id uuid not null references public.entities(id) on delete cascade
);
alter table public.beacon_create_pilot enable row level security;
revoke all on public.beacon_create_pilot from public, anon, authenticated;

create or replace function public.beacon_create_pilot_for_me()
returns boolean language sql stable security definer set search_path = ''
as $$ select auth.uid() is not null and exists (
  select 1 from public.beacon_create_pilot p where p.company_entity_id = public.active_company_id()
) $$;
revoke all on function public.beacon_create_pilot_for_me() from public, anon;
grant execute on function public.beacon_create_pilot_for_me() to authenticated;

create or replace function public.beacon_create_pilot_gate(p_cap text)
returns boolean language plpgsql stable security invoker set search_path = ''
as $$
declare previous_gate text; ok boolean;
begin
  if not public.beacon_create_pilot_for_me() then return false; end if;
  select service_args ->> 'beacon_pilot_previous_gate' into previous_gate
    from public.silo_action_capabilities where capability = p_cap;
  if not found then return false; end if;
  if previous_gate is null then return true; end if;
  if previous_gate like 'beacon_create_pilot_%' then return false; end if;
  execute format('select coalesce(public.%I(), false)', previous_gate) into ok;
  return coalesce(ok, false);
end $$;
revoke all on function public.beacon_create_pilot_gate(text) from public, anon;
grant execute on function public.beacon_create_pilot_gate(text) to authenticated;

create or replace function public.beacon_create_pilot_create_ad_idea()
returns boolean language sql stable security invoker set search_path = ''
as $$ select public.beacon_create_pilot_gate('create_ad_idea') $$;
revoke all on function public.beacon_create_pilot_create_ad_idea() from public, anon;
grant execute on function public.beacon_create_pilot_create_ad_idea() to authenticated;
update public.silo_action_capabilities
   set service_args = case when service_args ? 'beacon_pilot_previous_gate' then service_args
                           else service_args || jsonb_build_object('beacon_pilot_previous_gate', gate) end,
       exposure = exposure || '{"mcp":false,"background":false}'::jsonb,
       gate = 'beacon_create_pilot_create_ad_idea'
 where capability = 'create_ad_idea' and inputs @> '{"x-silo-create":true}';

create or replace function public.beacon_create_pilot_create_marketing_item()
returns boolean language sql stable security invoker set search_path = ''
as $$ select public.beacon_create_pilot_gate('create_marketing_item') $$;
revoke all on function public.beacon_create_pilot_create_marketing_item() from public, anon;
grant execute on function public.beacon_create_pilot_create_marketing_item() to authenticated;
update public.silo_action_capabilities
   set service_args = case when service_args ? 'beacon_pilot_previous_gate' then service_args
                           else service_args || jsonb_build_object('beacon_pilot_previous_gate', gate) end,
       exposure = exposure || '{"mcp":false,"background":false}'::jsonb,
       gate = 'beacon_create_pilot_create_marketing_item'
 where capability = 'create_marketing_item' and inputs @> '{"x-silo-create":true}';

create or replace function public.beacon_create_pilot_create_launch()
returns boolean language sql stable security invoker set search_path = ''
as $$ select public.beacon_create_pilot_gate('create_launch') $$;
revoke all on function public.beacon_create_pilot_create_launch() from public, anon;
grant execute on function public.beacon_create_pilot_create_launch() to authenticated;
update public.silo_action_capabilities
   set service_args = case when service_args ? 'beacon_pilot_previous_gate' then service_args
                           else service_args || jsonb_build_object('beacon_pilot_previous_gate', gate) end,
       exposure = exposure || '{"mcp":false,"background":false}'::jsonb,
       gate = 'beacon_create_pilot_create_launch'
 where capability = 'create_launch' and inputs @> '{"x-silo-create":true}';

create or replace function public.beacon_create_pilot_log_sample()
returns boolean language sql stable security invoker set search_path = ''
as $$ select public.beacon_create_pilot_gate('log_sample') $$;
revoke all on function public.beacon_create_pilot_log_sample() from public, anon;
grant execute on function public.beacon_create_pilot_log_sample() to authenticated;
update public.silo_action_capabilities
   set service_args = case when service_args ? 'beacon_pilot_previous_gate' then service_args
                           else service_args || jsonb_build_object('beacon_pilot_previous_gate', gate) end,
       exposure = exposure || '{"mcp":false,"background":false}'::jsonb,
       gate = 'beacon_create_pilot_log_sample'
 where capability = 'log_sample' and inputs @> '{"x-silo-create":true}';
