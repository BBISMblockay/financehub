-- 20261220040000 -- Every page action of a workspace member, from SILO's canvas.
--
-- Blake 2026-12-20: "Upon human approval I'm down with user being able to do
-- whatever as long as rls" / "And approved by human" / "Assuming this doesn't
-- allow platform actions or something it shouldn't allow but user actions
-- fine". So every action a person can take on a SILO page can be taken on the
-- canvas, after they review it and press, AS THEM: RLS, column grants and the
-- function's own checks decide what happens, exactly as on the page. Three
-- generic reviews, each read from the catalog row:
--
--   * "x-silo-record" (record_write rows): create, edit or delete one record
--     of the row's table. The form is the table's own writable columns
--     (beacon_table_form, snapshotted into the row here; the save checks the
--     live table again). beacon_save_record(): compare-and-set on edit and
--     delete, receipt on create and edit, retry-safe by request id.
--   * "x-silo-call" (rpc rows): the row's ONE function with its named
--     arguments (beacon_function_form). beacon_call() runs it as the person.
--   * "x-silo-edge" (edge rows): beacon_edge_request() checks the row and the
--     arguments and returns the body; the canvas then calls the edge function
--     with the person's own session, the same call their page makes.
--
-- User actions only, enforced here (beacon_work_refusal) and pinned by
-- scripts/tests/beacon-every-action-database.test.mjs:
--   * nothing gated on, or whose function body checks, platform admin;
--   * nothing a signed-in person cannot call or write (grants);
--   * no SILO internals (runner, background, delegate, API, catalog,
--     switches, receipts, memberships, profiles, the workspace itself);
--   * no secret: no argument or column named like a token, key or password.
-- Rows owed a safeguard stay off (silo_operation_catalog). The create pilot
-- (20261220010000) ends: its rows keep their own gates. Idempotent.

-- ── the user-actions-only rule ─────────────────────────────────────────────
create or replace function public.beacon_work_refusal(p_kind text, p_name text)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_fn record;
  v_n int;
begin
  if p_kind = 'edge' then
    if coalesce(p_name, '') !~ '^[a-z0-9][a-z0-9-]{0,62}$' or p_name in ('silo-action-run', 'silo-chat', 'mcp', 'silo-today-background') then
      return 'a SILO internal';
    end if;
    return null;
  end if;
  if coalesce(p_name, '') !~ '^[a-z_][a-z0-9_]{0,62}$' then return 'not a SILO name'; end if;
  if p_name ~ '^(silo_action_|silo_operation_|silo_bg_|silo_delegate_|silo_api_|silo_mcp_|bg_|delegate_|api_|beacon_call$|beacon_save_record$|beacon_edge_request$|beacon_work_|beacon_create_pilot|beacon_field_receipts$)'
     or p_name in ('entity_memberships', 'profiles', 'entities', 'silo_action_capabilities', 'silo_operation_switches',
                   'beacon_create_pilot', 'beacon_field_receipts', 'silo_delegate_grants') then
    return 'a SILO internal';
  end if;
  if p_kind = 'rpc' then
    select count(*) into v_n from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = p_name
       and pg_catalog.has_function_privilege('authenticated', p.oid, 'execute');
    if v_n <> 1 then return 'not one function a signed-in person can call'; end if;
    select p.prosrc, p.proargnames, p.pronargs into v_fn
      from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = p_name
       and pg_catalog.has_function_privilege('authenticated', p.oid, 'execute');
    if v_fn.prosrc ~* 'platform_admin' then return 'a platform action'; end if;
    if exists (select 1 from unnest(coalesce(v_fn.proargnames, '{}'::text[])) a
                where a ~* '(token|secret|password|api_key|apikey|credential)') then
      return 'takes a secret';
    end if;
    return null;
  elsif p_kind = 'table' then
    if not exists (select 1 from information_schema.columns c
                    where c.table_schema = 'public' and c.table_name = p_name and c.column_name = 'company_entity_id') then
      return 'not a workspace table';
    end if;
    if exists (select 1 from pg_catalog.pg_policy p
                where p.polrelid = to_regclass('public.' || p_name)
                  and coalesce(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '')
                      ~* 'is_platform_admin|platform_admin') then
      return 'a platform action';
    end if;
    return null;
  end if;
  return 'unknown kind';
end
$fn$;
comment on function public.beacon_work_refusal(text, text) is
  'User actions only (Blake 2026-12-20): why SILO''s canvas may not run this function / write this table / call this edge function, or NULL when it may. 20261220040000.';
revoke all on function public.beacon_work_refusal(text, text) from public, anon;
grant execute on function public.beacon_work_refusal(text, text) to authenticated;

-- One value checked against its declared property (text form).
create or replace function public.beacon_form_value(p_key text, p_prop jsonb, p_text text)
returns void
language plpgsql
immutable
security invoker
set search_path = ''
as $fn$
declare
  v_title text := coalesce(p_prop ->> 'title', p_key);
begin
  if p_prop ? 'maxLength' and length(p_text) > (p_prop ->> 'maxLength')::int then
    raise exception '% is too long.', v_title using errcode = '22023';
  end if;
  if p_prop ? 'enum' and not ((p_prop -> 'enum') ? p_text) then
    raise exception 'Choose one of the listed values for %.', v_title using errcode = '22023';
  end if;
  if p_prop ->> 'format' = 'date' then
    if p_text !~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'
       or substr(p_text, 9, 2)::int > extract(day from (make_date(substr(p_text, 1, 4)::int, substr(p_text, 6, 2)::int, 1)
                                                        + interval '1 month - 1 day'))::int then
      raise exception '% must be a date (YYYY-MM-DD).', v_title using errcode = '22023';
    end if;
  end if;
  if p_prop ->> 'type' in ('number', 'integer') and p_text !~ '^-?\d+(\.\d+)?$' then
    raise exception '% must be a number.', v_title using errcode = '22023';
  end if;
  if p_prop ->> 'type' = 'integer' and p_text !~ '^-?\d+$' then
    raise exception '% must be a whole number.', v_title using errcode = '22023';
  end if;
  if p_prop ? 'pattern' and p_text !~ (p_prop ->> 'pattern') then
    raise exception '% is not in the expected form.', v_title using errcode = '22023';
  end if;
  if (p_prop ? 'x-record' or p_prop ->> 'format' = 'uuid')
     and p_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Choose the % from the list.', lower(v_title) using errcode = '22023';
  end if;
end
$fn$;
revoke all on function public.beacon_form_value(text, jsonb, text) from public, anon;
grant execute on function public.beacon_form_value(text, jsonb, text) to authenticated;

-- A record's own name column: what a person calls it.
create or replace function public.beacon_name_column(p_table text)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce((
    select c.column_name::text from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = p_table
       and c.data_type in ('text', 'character varying')
       and c.column_name in ('name', 'title', 'label', 'subject', 'display_name', 'full_name', 'po_number', 'booking_ref',
                             'factory_name', 'product_title', 'item_title', 'keyword', 'sku', 'code', 'email', 'description', 'body')
     order by array_position(array['name', 'title', 'label', 'subject', 'display_name', 'full_name', 'po_number', 'booking_ref',
                                   'factory_name', 'product_title', 'item_title', 'keyword', 'sku', 'code', 'email', 'description', 'body'],
                             c.column_name::text)
     limit 1), 'id')
$$;
revoke all on function public.beacon_name_column(text) from public, anon;
grant execute on function public.beacon_name_column(text) to authenticated;

-- A JSON Schema property for one Postgres type, or NULL when the canvas
-- cannot review it as one value.
create or replace function public.beacon_type_property(p_type regtype, p_title text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_name text := pg_catalog.format_type(p_type, null);
  v_typ record;
begin
  select t.typtype, t.typcategory, t.typelem into v_typ from pg_catalog.pg_type t where t.oid = p_type;
  if v_typ.typtype = 'e' then
    return jsonb_build_object('type', 'string', 'title', p_title,
      'enum', (select jsonb_agg(e.enumlabel order by e.enumsortorder) from pg_catalog.pg_enum e where e.enumtypid = p_type));
  end if;
  return case
    when v_name in ('text', 'character varying', 'citext', 'character') then jsonb_build_object('type', 'string', 'title', p_title, 'maxLength', 5000)
    when v_name = 'uuid' then jsonb_build_object('type', 'string', 'title', p_title, 'format', 'uuid')
    when v_name = 'date' then jsonb_build_object('type', 'string', 'title', p_title, 'format', 'date')
    when v_name in ('timestamp with time zone', 'timestamp without time zone', 'time without time zone') then
      jsonb_build_object('type', 'string', 'title', p_title, 'maxLength', 40)
    when v_name in ('smallint', 'integer', 'bigint') then jsonb_build_object('type', 'integer', 'title', p_title)
    when v_name in ('numeric', 'real', 'double precision') or v_name like 'numeric(%' then jsonb_build_object('type', 'number', 'title', p_title)
    when v_name = 'boolean' then jsonb_build_object('type', 'string', 'title', p_title, 'enum', jsonb_build_array('true', 'false'),
                                                    'x-enumLabels', jsonb_build_array('Yes', 'No'))
    when v_name in ('jsonb', 'json') then jsonb_build_object('type', 'object', 'title', p_title)
    when v_typ.typcategory = 'A' and pg_catalog.format_type(v_typ.typelem, null) in ('uuid', 'text', 'character varying', 'integer', 'bigint', 'numeric')
      then jsonb_build_object('type', 'array', 'title', p_title, 'items', pg_catalog.format_type(v_typ.typelem, null))
    else null
  end;
end
$fn$;
revoke all on function public.beacon_type_property(regtype, text) from public, anon;
grant execute on function public.beacon_type_property(regtype, text) to authenticated;

-- The review form of a workspace table: the columns a signed-in person may
-- write, linked records as pickers, required = not null without a default.
create or replace function public.beacon_table_form(p_table text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_rel regclass := to_regclass('public.' || p_table);
  v_col record;
  v_prop jsonb;
  v_ref text;
  v_props jsonb := '{}'::jsonb;
  v_required jsonb := '[]'::jsonb;
  v_order jsonb := '[]'::jsonb;
  v_find text := public.beacon_name_column(p_table);
  v_sort text;
begin
  if v_rel is null or public.beacon_work_refusal('table', p_table) is not null then return null; end if;
  for v_col in
    select a.attname::text as name, a.atttypid::regtype as typ, a.attnotnull as notnull, a.atthasdef as hasdef,
           a.attgenerated <> '' or a.attidentity <> '' as generated
      from pg_catalog.pg_attribute a
     where a.attrelid = v_rel and a.attnum > 0 and not a.attisdropped
     order by a.attnum
  loop
    continue when v_col.generated
      or v_col.name in ('id', 'company_entity_id', 'created_at', 'updated_at', 'created_by', 'updated_by', 'changed_by', 'deleted_at')
      or v_col.name ~* '(token|secret|password|api_key|apikey|credential)'
      or not (pg_catalog.has_column_privilege('authenticated', v_rel, v_col.name, 'INSERT')
              or pg_catalog.has_column_privilege('authenticated', v_rel, v_col.name, 'UPDATE'));
    v_prop := public.beacon_type_property(v_col.typ, initcap(replace(regexp_replace(v_col.name, '_id$', ''), '_', ' ')));
    continue when v_prop is null or v_prop ->> 'type' in ('object', 'array');
    -- A link to another record of this workspace: the person picks it by name.
    select cl.relname::text into v_ref
      from pg_catalog.pg_constraint k join pg_catalog.pg_class cl on cl.oid = k.confrelid
     where k.conrelid = v_rel and k.contype = 'f' and k.conkey = array[(select a.attnum from pg_catalog.pg_attribute a
                                                                         where a.attrelid = v_rel and a.attname = v_col.name)]
       and cl.relnamespace = 'public'::regnamespace
     limit 1;
    if v_ref is not null and exists (select 1 from information_schema.columns c where c.table_schema = 'public'
                                        and c.table_name = v_ref and c.column_name = 'company_entity_id') then
      v_prop := (v_prop - 'format') || jsonb_build_object('x-record',
        jsonb_build_object('table', v_ref, 'find_by', public.beacon_name_column(v_ref), 'column', v_col.name));
    end if;
    v_ref := null;
    v_props := v_props || jsonb_build_object(v_col.name, v_prop);
    v_order := v_order || to_jsonb(v_col.name);
    if v_col.notnull and not v_col.hasdef then v_required := v_required || to_jsonb(v_col.name); end if;
  end loop;
  if v_props = '{}'::jsonb then return null; end if;
  select c.column_name::text into v_sort from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = p_table and c.column_name in ('updated_at', 'created_at')
   order by c.column_name desc limit 1;
  return jsonb_build_object('type', 'object', 'additionalProperties', false, 'x-silo-record', true,
    'properties', v_props, 'required', v_required, 'x-order', v_order,
    'x-target', jsonb_build_object('find_by', v_find, 'show', '[]'::jsonb, 'where', '{}'::jsonb, 'order', v_sort));
end
$fn$;
revoke all on function public.beacon_table_form(text) from public, anon;
grant execute on function public.beacon_table_form(text) to authenticated;

-- The review form of a function: its named arguments. The workspace and a
-- request id are SILO's to fill (x-auto), never the person's.
create or replace function public.beacon_function_form(p_function text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_fn record;
  v_i int;
  v_name text;
  v_prop jsonb;
  v_props jsonb := '{}'::jsonb;
  v_required jsonb := '[]'::jsonb;
  v_order jsonb := '[]'::jsonb;
  v_auto jsonb := '{}'::jsonb;
  v_ref text;
begin
  if public.beacon_work_refusal('rpc', p_function) is not null then return null; end if;
  select p.proargnames, array(select unnest(p.proargtypes::oid[])) as types, p.pronargs, p.pronargdefaults, p.prosrc into v_fn
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = p_function
     and pg_catalog.has_function_privilege('authenticated', p.oid, 'execute');
  for v_i in 1 .. v_fn.pronargs loop
    v_name := v_fn.proargnames[v_i];
    if coalesce(v_name, '') !~ '^[a-z_][a-z0-9_]{0,62}$' then return null; end if;
    if v_name in ('p_company', 'p_company_id', 'p_company_entity_id') and v_fn.types[v_i] = 'uuid'::regtype then
      v_auto := v_auto || jsonb_build_object(v_name, 'company'); continue;
    end if;
    if v_name in ('p_request', 'p_request_id') and v_fn.types[v_i] = 'uuid'::regtype then
      v_auto := v_auto || jsonb_build_object(v_name, 'request'); continue;
    end if;
    v_prop := public.beacon_type_property(v_fn.types[v_i]::regtype,
      initcap(replace(regexp_replace(regexp_replace(v_name, '^p_', ''), '_id$', ''), '_', ' ')));
    if v_prop is null then return null; end if;
    -- p_<thing>_id / p_<thing> naming a workspace table: pick it by name.
    if v_fn.types[v_i] = 'uuid'::regtype then
      -- The table the function itself reads it from (… from t where id = p_x),
      -- else the argument's own name as a table.
      select t.table_name::text into v_ref
        from (select unnest(array[(regexp_match(v_fn.prosrc,
                 '(?:from|update|join)\s+(?:public\.)?([a-z_][a-z0-9_]*)(?:\s+(?:as\s+)?[a-z_][a-z0-9_]*)?\s+(?:where|set)[^;]*?(?:[a-z_][a-z0-9_]*\.)?id\s*=\s*' || v_name || '(?![a-z0-9_])', 'i'))[1],
                                  regexp_replace(regexp_replace(v_name, '^p_', ''), '_id$', '') || 's',
                                  regexp_replace(regexp_replace(v_name, '^p_', ''), '_id$', '') || 'es',
                                  regexp_replace(regexp_replace(regexp_replace(v_name, '^p_', ''), '_id$', ''), 'y$', 'ies')]) as table_name) t
       where exists (select 1 from information_schema.columns c where c.table_schema = 'public'
                       and c.table_name = t.table_name and c.column_name = 'company_entity_id')
       limit 1;
      if v_ref is not null then
        v_prop := (v_prop - 'format') || jsonb_build_object('x-record',
          jsonb_build_object('table', v_ref, 'find_by', public.beacon_name_column(v_ref), 'column', v_name));
      end if;
      v_ref := null;
    end if;
    v_props := v_props || jsonb_build_object(v_name, v_prop);
    v_order := v_order || to_jsonb(v_name);
    if v_i <= v_fn.pronargs - v_fn.pronargdefaults
       and (v_prop ->> 'type' <> 'string' or v_prop ? 'x-record' or v_prop ->> 'format' in ('uuid', 'date') or v_prop ? 'enum') then
      v_required := v_required || to_jsonb(v_name);
    end if;
  end loop;
  return jsonb_build_object('type', 'object', 'additionalProperties', false, 'x-silo-call', true,
    'properties', v_props, 'required', v_required, 'x-order', v_order, 'x-auto', v_auto);
end
$fn$;
revoke all on function public.beacon_function_form(text) from public, anon;
grant execute on function public.beacon_function_form(text) to authenticated;

-- A JSON value for one declared argument as SQL: ($1 -> key)::type, an array
-- from a JSON array, else ($1 ->> key)::type.
create or replace function public.beacon_arg_sql(p_key text, p_type oid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when pg_catalog.format_type(p_type, null) in ('jsonb', 'json') then format('($1 -> %L)::%s', p_key, pg_catalog.format_type(p_type, null))
    when (select t.typcategory from pg_catalog.pg_type t where t.oid = p_type) = 'A'
      then format('array(select jsonb_array_elements_text($1 -> %L))::%s', p_key, pg_catalog.format_type(p_type, null))
    else format('($1 ->> %L)::%s', p_key, pg_catalog.format_type(p_type, null))
  end
$$;
revoke all on function public.beacon_arg_sql(text, oid) from public, anon;
grant execute on function public.beacon_arg_sql(text, oid) to authenticated;

-- Checks every declared value of p_args (text, arrays, objects) and that a
-- picked record is in this workspace. Returns the arguments with SILO's own
-- (workspace, request) filled in.
create or replace function public.beacon_work_args(p_inputs jsonb, p_args jsonb, p_request uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_props jsonb := p_inputs -> 'properties';
  v_required text[] := array(select jsonb_array_elements_text(coalesce(p_inputs -> 'required', '[]'::jsonb)));
  v_out jsonb := '{}'::jsonb;
  v_key text;
  v_prop jsonb;
  v_val jsonb;
  v_text text;
  v_found boolean;
  v_auto record;
begin
  if p_args is null or jsonb_typeof(p_args) <> 'object' or jsonb_typeof(v_props) is distinct from 'object' then
    raise exception 'Review it before running it.' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_args) loop
    if not (v_props ? v_key) then
      raise exception 'That is not a field of this action.' using errcode = '22023';
    end if;
  end loop;
  for v_key, v_prop in select e.key, e.value from jsonb_each(v_props) e loop
    v_val := p_args -> v_key;
    if v_val is null or v_val = 'null'::jsonb or (jsonb_typeof(v_val) = 'string' and btrim(v_val #>> '{}') = '') then
      if v_key = any (v_required) then
        raise exception '% is required.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
      end if;
      continue;
    end if;
    if v_prop ->> 'type' = 'object' then
      if jsonb_typeof(v_val) not in ('object', 'array') then
        raise exception '% must be a list or an object.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
      end if;
      v_out := v_out || jsonb_build_object(v_key, v_val);
      continue;
    end if;
    if v_prop ->> 'type' = 'array' then
      if jsonb_typeof(v_val) <> 'array' or exists (select 1 from jsonb_array_elements(v_val) x where jsonb_typeof(x) not in ('string', 'number')) then
        raise exception '% must be a list.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
      end if;
      v_out := v_out || jsonb_build_object(v_key, v_val);
      continue;
    end if;
    if jsonb_typeof(v_val) not in ('string', 'number', 'boolean') then
      raise exception '% must be one value.', coalesce(v_prop ->> 'title', v_key) using errcode = '22023';
    end if;
    v_text := btrim(v_val #>> '{}');
    perform public.beacon_form_value(v_key, v_prop, v_text);
    if v_prop ? 'x-record' then
      if public.beacon_work_refusal('table', v_prop #>> '{x-record,table}') is not null then
        raise exception 'SILO cannot run this here.' using errcode = '22023';
      end if;
      execute format('select exists (select 1 from public.%I t where t.id = $1 and t.company_entity_id = $2)', v_prop #>> '{x-record,table}')
        into v_found using v_text::uuid, v_co;
      if not v_found then
        raise exception 'That % is not in this workspace.', lower(coalesce(v_prop ->> 'title', v_key)) using errcode = '22023';
      end if;
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_text);
  end loop;
  for v_auto in select e.key, e.value #>> '{}' as what from jsonb_each(coalesce(p_inputs -> 'x-auto', '{}'::jsonb)) e loop
    v_out := v_out || jsonb_build_object(v_auto.key, case v_auto.what when 'company' then v_co::text else coalesce(p_request, gen_random_uuid())::text end);
  end loop;
  return v_out;
end
$fn$;
revoke all on function public.beacon_work_args(jsonb, jsonb, uuid) from public, anon;
grant execute on function public.beacon_work_args(jsonb, jsonb, uuid) to authenticated;

-- ── run a SILO function ────────────────────────────────────────────────────
create or replace function public.beacon_call(p_capability text, p_args jsonb, p_request uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_cap public.silo_action_capabilities;
  v_runnable boolean;
  v_args jsonb;
  v_fn record;
  v_i int;
  v_name text;
  v_list text := '';
  v_out jsonb;
  v_void text;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  select c.runnable into v_runnable
    from public.silo_operation_catalog('canvas') c where c.capability = p_capability;
  if v_runnable is not true then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  select c.* into v_cap from public.silo_action_capabilities c where c.capability = p_capability;
  if v_cap.service_kind is distinct from 'rpc' or v_cap.catalog_state is distinct from 'canvas'
     or coalesce((v_cap.inputs ->> 'x-silo-call')::boolean, false) is not true
     or coalesce(v_cap.gate, '') ~* 'platform'
     or public.beacon_work_refusal('rpc', v_cap.service_ref) is not null then
    raise exception 'SILO cannot run this here.' using errcode = '22023';
  end if;
  v_args := public.beacon_work_args(v_cap.inputs, p_args, p_request);

  select p.proargnames, array(select unnest(p.proargtypes::oid[])) as types, p.pronargs, p.proretset, p.prorettype = 'void'::regtype as is_void
    into v_fn
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = v_cap.service_ref
     and pg_catalog.has_function_privilege('authenticated', p.oid, 'execute');
  for v_i in 1 .. v_fn.pronargs loop
    v_name := v_fn.proargnames[v_i];
    continue when not (v_args ? v_name);
    v_list := v_list || case when v_list = '' then '' else ', ' end
      || format('%I => %s', v_name, public.beacon_arg_sql(v_name, v_fn.types[v_i]));
  end loop;
  -- Every declared argument is a real argument of this function.
  if exists (select 1 from jsonb_object_keys(v_args) k where not (k = any (v_fn.proargnames[1:v_fn.pronargs]))) then
    raise exception 'SILO cannot run this here.' using errcode = '22023';
  end if;

  if v_fn.is_void then
    execute format('select public.%I(%s)::text', v_cap.service_ref, v_list) into v_void using v_args;
    v_out := 'null'::jsonb;
  elsif v_fn.proretset then
    execute format('select coalesce(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) from public.%I(%s) r', v_cap.service_ref, v_list) into v_out using v_args;
  else
    execute format('select to_jsonb(public.%I(%s))', v_cap.service_ref, v_list) into v_out using v_args;
  end if;
  return jsonb_build_object('capability', p_capability, 'label', v_cap.label, 'result', v_out, 'done', true);
end
$fn$;
comment on function public.beacon_call(text, jsonb, uuid) is
  'The canvas run review (v2/beacon-work-review.mjs, x-silo-call): runs a catalog row''s ONE SILO function with its declared named arguments, as the caller, when silo_operation_catalog says the row runs here and beacon_work_refusal allows it (user actions only). The function''s own checks and RLS decide the effect. 20261220040000.';
revoke all on function public.beacon_call(text, jsonb, uuid) from public, anon;
grant execute on function public.beacon_call(text, jsonb, uuid) to authenticated;

-- ── call an edge function as the person ────────────────────────────────────
create or replace function public.beacon_edge_request(p_capability text, p_args jsonb, p_request uuid default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_cap public.silo_action_capabilities;
  v_runnable boolean;
  v_body jsonb;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  select c.runnable into v_runnable
    from public.silo_operation_catalog('canvas') c where c.capability = p_capability;
  if v_runnable is not true then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  select c.* into v_cap from public.silo_action_capabilities c where c.capability = p_capability;
  if v_cap.service_kind is distinct from 'edge' or v_cap.catalog_state is distinct from 'canvas'
     or coalesce((v_cap.inputs ->> 'x-silo-edge')::boolean, false) is not true
     or coalesce(v_cap.gate, '') ~* 'platform'
     or public.beacon_work_refusal('edge', v_cap.service_ref) is not null then
    raise exception 'SILO cannot run this here.' using errcode = '22023';
  end if;
  -- What the person reviewed, then what the page always sends (it wins).
  v_body := public.beacon_work_args(v_cap.inputs, p_args, p_request) || coalesce(v_cap.service_args -> 'body', '{}'::jsonb);
  return jsonb_build_object('function', v_cap.service_ref, 'body', v_body, 'label', v_cap.label);
end
$fn$;
comment on function public.beacon_edge_request(text, jsonb, uuid) is
  'The canvas edge review (x-silo-edge): checks the caller may run this catalog row here and the reviewed arguments, and returns the edge function and body the canvas then sends with the person''s own session, the same call their page makes. 20261220040000.';
revoke all on function public.beacon_edge_request(text, jsonb, uuid) from public, anon;
grant execute on function public.beacon_edge_request(text, jsonb, uuid) to authenticated;

-- ── create, edit or delete one record ──────────────────────────────────────
create or replace function public.beacon_save_record(p_capability text, p_mode text, p_id uuid, p_values jsonb, p_expect jsonb, p_request uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_cap public.silo_action_capabilities;
  v_runnable boolean;
  v_table text;
  v_name text;
  v_props jsonb;
  v_vals jsonb;
  v_key text;
  v_cols text;
  v_old jsonb;
  v_new jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_prior record;
  v_priv text;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if p_mode not in ('create', 'edit', 'delete') or p_request is null
     or (p_mode <> 'create' and p_id is null)
     or (p_mode <> 'delete' and (p_values is null or jsonb_typeof(p_values) <> 'object'))
     or (p_mode <> 'create' and (p_expect is null or jsonb_typeof(p_expect) <> 'object')) then
    raise exception 'Review the record before saving it.' using errcode = '22023';
  end if;
  select c.runnable into v_runnable
    from public.silo_operation_catalog('canvas') c where c.capability = p_capability;
  if v_runnable is not true then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  select c.* into v_cap from public.silo_action_capabilities c where c.capability = p_capability;
  v_table := v_cap.service_ref;
  v_props := v_cap.inputs -> 'properties';
  v_name := v_cap.inputs #>> '{x-target,find_by}';
  if v_cap.service_kind is distinct from 'record_write' or v_cap.catalog_state is distinct from 'canvas'
     or coalesce((v_cap.inputs ->> 'x-silo-record')::boolean, false) is not true
     or not coalesce((v_cap.inputs -> 'x-silo-modes') ? p_mode, false)
     or coalesce(v_cap.gate, '') ~* 'platform'
     or public.beacon_work_refusal('table', v_table) is not null
     or coalesce(v_name, '') !~ '^[a-z_][a-z0-9_]{0,62}$' then
    raise exception 'SILO cannot save this record here.' using errcode = '22023';
  end if;

  -- A retry of the same review returns the first answer.
  select r.target_id, r.operation, r.record_name into v_prior
    from public.beacon_field_receipts r
   where r.actor_id = auth.uid() and r.request_id = p_request;
  if found then
    if v_prior.operation is distinct from p_capability or (p_mode <> 'create' and v_prior.target_id is distinct from p_id) then
      raise exception 'Review the record before saving it.' using errcode = '22023';
    end if;
    return jsonb_build_object('id', v_prior.target_id, 'title', v_prior.record_name, 'capability', p_capability, 'mode', p_mode, 'saved', false);
  end if;

  if p_mode = 'delete' then
    -- The record the person saw, by its name, as them.
    execute format('delete from public.%I t where t.id = $1 and t.company_entity_id = $2 and t.%I::text is not distinct from ($3 ->> %L) returning to_jsonb(t)',
                   v_table, v_name, v_name)
      into v_old using p_id, v_co, p_expect;
    if v_old is null then return null; end if;
    return jsonb_build_object('id', p_id, 'title', v_old ->> v_name, 'capability', p_capability, 'mode', 'delete', 'saved', true);
  end if;

  -- Only declared fields, each checked; picked records in this workspace.
  -- A create needs the required fields; an edit changes only what it names.
  v_vals := public.beacon_work_args(case when p_mode = 'create' then v_cap.inputs else v_cap.inputs - 'required' end,
                                    p_values, p_request);
  if v_vals = '{}'::jsonb then
    raise exception 'Nothing to save.' using errcode = '22023';
  end if;
  -- The live table still has each column and the person may write it.
  v_priv := case when p_mode = 'create' then 'INSERT' else 'UPDATE' end;
  for v_key in select jsonb_object_keys(v_vals) loop
    if v_key in ('id', 'company_entity_id', 'created_at', 'created_by') or v_key ~* '(token|secret|password|api_key|apikey|credential)'
       or not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = v_table and c.column_name = v_key)
       or not pg_catalog.has_column_privilege(current_user, ('public.' || quote_ident(v_table))::regclass, v_key, v_priv) then
      raise exception 'SILO cannot save this record here.' using errcode = '22023';
    end if;
  end loop;
  if p_mode = 'edit' and exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = v_table and c.column_name = 'updated_at')
     and pg_catalog.has_column_privilege(current_user, ('public.' || quote_ident(v_table))::regclass, 'updated_at', 'UPDATE') then
    v_vals := v_vals || jsonb_build_object('updated_at', now());
  end if;
  select string_agg(quote_ident(k), ', ' order by k) into v_cols from jsonb_object_keys(v_vals) k;

  if p_mode = 'create' then
    execute format('insert into public.%I as t (%s, company_entity_id) select %s, $2 from jsonb_populate_record(null::public.%I, $1) returning to_jsonb(t)',
                   v_table, v_cols, v_cols, v_table)
      into v_new using v_vals, v_co;
    for v_key in select jsonb_object_keys(v_vals) loop
      v_changes := v_changes || jsonb_build_object(v_key, jsonb_build_object('was', null, 'becomes', v_new -> v_key));
    end loop;
  else
    for v_key in select jsonb_object_keys(p_expect) loop
      if not (v_props ? v_key or v_key = v_name) then
        raise exception 'Review the record before saving it.' using errcode = '22023';
      end if;
    end loop;
    execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.company_entity_id = $2 for update', v_table)
      into v_old using p_id, v_co;
    if v_old is null then return null; end if;
    -- What the person reviewed must still be there.
    for v_key in select jsonb_object_keys(p_expect) loop
      if (v_old ->> v_key) is distinct from (p_expect ->> v_key) then return null; end if;
    end loop;
    for v_key in select jsonb_object_keys(v_vals) loop
      if v_key <> 'updated_at' and not (p_expect ? v_key) then
        raise exception 'Review the record before saving it.' using errcode = '22023';
      end if;
    end loop;
    execute format('update public.%I t set (%s) = (select %s from jsonb_populate_record(null::public.%I, $1)) where t.id = $2 and t.company_entity_id = $3 returning to_jsonb(t)',
                   v_table, v_cols, v_cols, v_table)
      into v_new using v_vals, p_id, v_co;
    -- An RLS-refused UPDATE changes zero rows and raises nothing.
    if v_new is null then return null; end if;
    for v_key in select jsonb_object_keys(v_vals) loop
      continue when v_key = 'updated_at';
      v_changes := v_changes || jsonb_build_object(v_key, jsonb_build_object('was', v_old -> v_key, 'becomes', v_new -> v_key));
    end loop;
  end if;

  insert into public.beacon_field_receipts
    (company_entity_id, actor_id, operation, target_table, target_id, field, record_name, was, becomes, changes, request_id)
  values (v_co, auth.uid(), p_capability, v_table, (v_new ->> 'id')::uuid, v_name, left(v_new ->> v_name, 150),
          v_old ->> v_name, v_new ->> v_name, v_changes, p_request);
  return jsonb_build_object('id', v_new ->> 'id', 'title', v_new ->> v_name, 'capability', p_capability, 'mode', p_mode,
    'page_href', v_cap.page_href, 'saved', true);
end
$fn$;
comment on function public.beacon_save_record(text, text, uuid, jsonb, jsonb, uuid) is
  'The canvas record review (v2/beacon-work-review.mjs, x-silo-record): creates, edits (compare-and-set) or deletes (by the name the person saw) one record of a catalog row''s workspace table, as the caller (RLS and column grants decide), when silo_operation_catalog says the row runs here; receipt on create/edit; a repeated request id returns the first answer; NULL = nothing saved. 20261220040000.';
revoke all on function public.beacon_save_record(text, text, uuid, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.beacon_save_record(text, text, uuid, jsonb, jsonb, uuid) to authenticated;

-- ── declare every page action ──────────────────────────────────────────────
-- Records: the table's form, and the modes the row's label names that the
-- table's policies allow (falling back to what the policies allow).
do $do$
declare
  r record;
  v_form jsonb;
  v_cmds text;
  v_modes jsonb;
  v_label text;
begin
  for r in select c.* from public.silo_action_capabilities c
            where c.catalog_state = 'page' and c.service_kind = 'record_write' and cardinality(c.safeguards) = 0
              and coalesce(c.gate, '') !~* 'platform'
  loop
    continue when public.beacon_work_refusal('table', r.service_ref) is not null;
    v_form := public.beacon_table_form(r.service_ref);
    continue when v_form is null;
    select string_agg(p.polcmd::text, '') into v_cmds from pg_catalog.pg_policy p
     where p.polrelid = to_regclass('public.' || r.service_ref) and p.polcmd::text <> 'r';
    v_cmds := coalesce(v_cmds, '');
    v_label := lower(r.label);
    v_modes := '[]'::jsonb;
    if (v_cmds ~ '[a*]') and pg_catalog.has_any_column_privilege('authenticated', to_regclass('public.' || r.service_ref), 'INSERT')
       and v_label ~ '(create|add|draft|file|log|capture|book|save|queue|attach|comment|tag|suppress|schedule|link|keep|teach|note|set)'
       and r.capability !~ '^delete_' then
      v_modes := v_modes || '"create"';
    end if;
    if (v_cmds ~ '[w*]') and pg_catalog.has_any_column_privilege('authenticated', to_regclass('public.' || r.service_ref), 'UPDATE')
       and v_label ~ '(edit|update|change|rename|set|mark|link|fill|answer|decide|reorder|pause|approve|unsuppress|book)'
       and r.capability !~ '^delete_' then
      v_modes := v_modes || '"edit"';
    end if;
    if (v_cmds ~ '[d*]') and pg_catalog.has_table_privilege('authenticated', to_regclass('public.' || r.service_ref), 'DELETE')
       and v_label ~ '(delete|remove|withdraw|take back|unsuppress|mute)' then
      v_modes := v_modes || '"delete"';
    end if;
    continue when v_modes = '[]'::jsonb;
    update public.silo_action_capabilities c
       set inputs = v_form || jsonb_build_object('x-silo-modes', v_modes), catalog_state = 'canvas'
     where c.capability = r.capability;
  end loop;

  -- Functions: their named arguments.
  for r in select c.* from public.silo_action_capabilities c
            where c.catalog_state = 'page' and c.service_kind = 'rpc' and cardinality(c.safeguards) = 0
              and coalesce(c.gate, '') !~* 'platform'
  loop
    continue when public.beacon_work_refusal('rpc', r.service_ref) is not null;
    v_form := public.beacon_function_form(r.service_ref);
    continue when v_form is null;
    update public.silo_action_capabilities c set inputs = v_form, catalog_state = 'canvas'
     where c.capability = r.capability;
  end loop;
end
$do$;

-- Turning on "work while I'm away" is a standing grant to background SILO: it
-- stays a press on Today (Blake 2026-12-17: the grant stays off).
update public.silo_action_capabilities set catalog_state = 'page', inputs = '{"type":"object"}'::jsonb
 where capability = 'work_while_away' and catalog_state = 'canvas';

-- Edge functions, as their pages call them (body = what the page sends).
create or replace function pg_temp.beacon_edge_row(p_cap text, p_props jsonb, p_required jsonb, p_fixed jsonb)
returns void language plpgsql as $f$
begin
  update public.silo_action_capabilities c
     set inputs = jsonb_build_object('type', 'object', 'additionalProperties', false, 'x-silo-edge', true,
                    'properties', p_props, 'required', p_required,
                    'x-order', (select jsonb_agg(k) from jsonb_object_keys(p_props) k)),
         service_args = jsonb_build_object('body', p_fixed),
         catalog_state = 'canvas'
   where c.capability = p_cap and c.service_kind = 'edge' and c.catalog_state = 'page' and cardinality(c.safeguards) = 0;
end $f$;

select pg_temp.beacon_edge_row('notify_payment_request',
  jsonb_build_object('payment_request_id', jsonb_build_object('type', 'string', 'title', 'Payment request',
    'x-record', jsonb_build_object('table', 'payment_requests', 'find_by', public.beacon_name_column('payment_requests'), 'column', 'payment_request_id'))),
  '["payment_request_id"]', '{}');
select pg_temp.beacon_edge_row('forward_bills',
  jsonb_build_object('payment_request_id', jsonb_build_object('type', 'string', 'title', 'Payment request',
    'x-record', jsonb_build_object('table', 'payment_requests', 'find_by', public.beacon_name_column('payment_requests'), 'column', 'payment_request_id'))),
  '["payment_request_id"]', '{"once": true}');
select pg_temp.beacon_edge_row('create_invoice_customer',
  jsonb_build_object('name', jsonb_build_object('type', 'string', 'title', 'Name', 'maxLength', 200),
                     'email', jsonb_build_object('type', 'string', 'title', 'Email', 'maxLength', 320),
                     'phone', jsonb_build_object('type', 'string', 'title', 'Phone', 'maxLength', 40)),
  '["name"]', '{"action": "create_customer"}');
select pg_temp.beacon_edge_row('finalize_customer_invoice',
  jsonb_build_object('invoice_id', jsonb_build_object('type', 'string', 'title', 'Invoice', 'maxLength', 120),
                     'action', jsonb_build_object('type', 'string', 'title', 'Do', 'enum', jsonb_build_array('finalize', 'uncollectible'),
                                                  'x-enumLabels', jsonb_build_array('Finalize', 'Mark uncollectible'))),
  '["invoice_id", "action"]', '{}');
select pg_temp.beacon_edge_row('send_customer_invoice',
  jsonb_build_object('invoice_id', jsonb_build_object('type', 'string', 'title', 'Invoice', 'maxLength', 120)),
  '["invoice_id"]', '{"action": "send"}');
select pg_temp.beacon_edge_row('void_customer_invoice',
  jsonb_build_object('invoice_id', jsonb_build_object('type', 'string', 'title', 'Invoice', 'maxLength', 120)),
  '["invoice_id"]', '{"action": "void"}');
select pg_temp.beacon_edge_row('post_journal',
  jsonb_build_object('batch_id', jsonb_build_object('type', 'string', 'title', 'Journal batch', 'format', 'uuid'),
                     'expected_approval_hash', jsonb_build_object('type', 'string', 'title', 'Approved version', 'maxLength', 200)),
  '["batch_id", "expected_approval_hash"]', '{}');
select pg_temp.beacon_edge_row('notify_mail_item',
  jsonb_build_object('mail_item_id', jsonb_build_object('type', 'string', 'title', 'Mail item',
                       'x-record', jsonb_build_object('table', 'mail_items', 'find_by', public.beacon_name_column('mail_items'), 'column', 'mail_item_id')),
                     'kind', jsonb_build_object('type', 'string', 'title', 'Tell them', 'enum', jsonb_build_array('assigned', 'resolved'),
                                                'x-enumLabels', jsonb_build_array('It is theirs', 'It is resolved'))),
  '["mail_item_id", "kind"]', '{}');
select pg_temp.beacon_edge_row('send_review',
  jsonb_build_object('review_id', jsonb_build_object('type', 'string', 'title', 'Review',
    'x-record', jsonb_build_object('table', 'reviews', 'find_by', public.beacon_name_column('reviews'), 'column', 'review_id'))),
  '["review_id"]', '{}');
select pg_temp.beacon_edge_row('inspect_page',
  jsonb_build_object('url', jsonb_build_object('type', 'string', 'title', 'Page URL', 'maxLength', 2000, 'pattern', '^https?://\S+$')),
  '["url"]', '{}');

-- ── the create pilot ends ──────────────────────────────────────────────────
-- Every pilot row keeps the gate it had before (log_sample:
-- po_builder_can_write), and beacon_create_record's own pilot check passes.
update public.silo_action_capabilities c
   set gate = nullif(c.service_args ->> 'beacon_pilot_previous_gate', ''),
       service_args = c.service_args - 'beacon_pilot_previous_gate'
 where c.gate like 'beacon_create_pilot_%';
create or replace function public.beacon_create_pilot_for_me()
returns boolean language sql stable security invoker set search_path = ''
as $$ select public.active_company_id() is not null $$;
