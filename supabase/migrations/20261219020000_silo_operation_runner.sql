-- ════════════════════════════════════════════════════════════════════════════
-- One runner for the operation catalog (Beacon actions, PR B).
--
-- 20261219010000 made silo_action_capabilities the one catalog and declared
-- every operation switched OFF. This is what lets a row be switched on and run
-- through the existing card path (silo-action-run) with no code of its own:
--
--   * service_args: fixed arguments an edge-function row always sends (they
--     win over anything on a card, so a card cannot turn "send" into "void").
--   * silo_operation_may_run(): the approval question for a catalog row --
--     the person is a member of the workspace, it is their active workspace,
--     the row is on, owes no safeguard, and its gate passes FOR THEM.
--   * silo_action_authority_ok() learns 'catalog_gate' and asks that.
--   * silo_operation_service_valid: a row can only be switched ON when the
--     service it names is real, callable by a signed-in person, not one of
--     SILO's own action/runner internals, and takes the arguments it declares.
--
-- No row is switched on here. Each one is turned on as data, after its
-- safeguards are fixed and proven.
--
-- Idempotent; no begin/commit (the applier wraps it).
-- ════════════════════════════════════════════════════════════════════════════

alter table public.silo_action_capabilities
  add column if not exists service_args jsonb not null default '{}'::jsonb;

comment on column public.silo_action_capabilities.service_args is
  'Fixed arguments an edge-function operation always sends; they override the card. Must be {} for an rpc operation. 20261219020000.';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'silo_operation_service_args_shape') then
    alter table public.silo_action_capabilities
      add constraint silo_operation_service_args_shape check (jsonb_typeof(service_args) = 'object');
  end if;
end $$;

-- ── The approval question for a catalog row ─────────────────────────────────
-- Asked by silo_action_authority_ok (definer) for p_user. Gate functions judge
-- auth.uid() and active_company_id(), so the answer is only meaningful for the
-- signed-in person in their active workspace: anyone else -- the background
-- runner asking about a grant's owner included -- gets false, and that person
-- is asked again when they press.
create or replace function public.silo_operation_may_run(p_user uuid, p_company uuid, p_capability text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r public.silo_action_capabilities;
  v_ok boolean;
begin
  if p_user is null or p_company is null or p_user is distinct from auth.uid() then
    return false;
  end if;
  if p_company is distinct from public.active_company_id() then
    return false;
  end if;
  select * into r from public.silo_action_capabilities where capability = p_capability;
  if r.capability is null or r.active is not true or r.authority <> 'catalog_gate'
     or cardinality(r.safeguards) > 0 then
    return false;
  end if;
  if not exists (select 1 from public.entity_memberships m
                  where m.entity_id = p_company and m.user_id = p_user) then
    return false;
  end if;
  if r.gate is null then
    return true;
  end if;
  execute format('select coalesce(public.%I(), false)', r.gate) into v_ok;
  return coalesce(v_ok, false);
end;
$$;

revoke all on function public.silo_operation_may_run(uuid, uuid, text) from public, anon, authenticated;

-- ── silo_action_authority_ok, restated with the catalog branch ─────────────
-- Every other branch is exactly as before.
create or replace function public.silo_action_authority_ok(p_user uuid, p_company uuid, p_capability text, p_target uuid, p_connection uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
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
           when 'affiliate_outreach'   then public.silo_action_may_send_affiliate_outreach(p_user, p_company, p_target)
           when 'affiliate_message'    then public.silo_action_may_send_affiliate_message(p_user, p_company, p_target)
           when 'local_only'           then true
           when 'catalog_gate'         then public.silo_operation_may_run(p_user, p_company, p_capability)
           else null
         end;
end;
$function$;

-- ── A row is switched on only with a real service behind it ────────────────
create or replace function public.silo_operation_service_valid()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_props jsonb;
  v_key text;
  v_def jsonb;
  v_fn oid;
  v_args text[];
  v_target text;
begin
  if not new.active or new.service_kind not in ('rpc', 'edge') then
    return new;
  end if;
  if new.authority <> 'catalog_gate' then
    raise exception 'operation %: a catalog operation is approved by its catalog gate (authority catalog_gate)', new.capability
      using errcode = 'check_violation';
  end if;

  if jsonb_typeof(new.inputs) <> 'object' then
    raise exception 'operation %: inputs must be an object', new.capability using errcode = 'check_violation';
  end if;
  v_props := coalesce(new.inputs -> 'properties', '{}'::jsonb);
  if jsonb_typeof(v_props) <> 'object' then
    raise exception 'operation %: inputs.properties must be an object', new.capability using errcode = 'check_violation';
  end if;
  for v_key, v_def in select * from jsonb_each(v_props) loop
    if v_key !~ '^[a-z_][a-z0-9_]{0,62}$' then
      raise exception 'operation %: input name % is not an argument name', new.capability, v_key using errcode = 'check_violation';
    end if;
    if coalesce(v_def ->> 'type', 'string') not in ('string', 'number', 'integer', 'boolean') then
      raise exception 'operation %: input % has a type SILO cannot check', new.capability, v_key using errcode = 'check_violation';
    end if;
    if new.service_args ? v_key then
      raise exception 'operation %: input % would be overridden by a fixed argument', new.capability, v_key using errcode = 'check_violation';
    end if;
  end loop;
  if new.inputs ? 'required' and (jsonb_typeof(new.inputs -> 'required') <> 'array'
     or exists (select 1 from jsonb_array_elements_text(new.inputs -> 'required') q(n)
                 where not v_props ? q.n and q.n is distinct from new.inputs ->> 'target_arg')) then
    raise exception 'operation %: every required input must be declared', new.capability using errcode = 'check_violation';
  end if;
  v_target := new.inputs ->> 'target_arg';
  if v_target is not null and (v_target !~ '^[a-z_][a-z0-9_]{0,62}$' or new.target_table is null or v_props ? v_target) then
    raise exception 'operation %: target_arg needs a target_table and must not also be a typed input', new.capability
      using errcode = 'check_violation';
  end if;

  if new.service_kind = 'rpc' then
    if new.service_args <> '{}'::jsonb then
      raise exception 'operation %: an rpc operation takes no fixed arguments', new.capability using errcode = 'check_violation';
    end if;
    if new.service_ref is null or new.service_ref !~ '^[a-z_][a-z0-9_]{0,62}$'
       or new.service_ref ~ '^(silo_action_|silo_operation_|silo_bg_|silo_delegate_|silo_api_)' then
      raise exception 'operation %: % is not a service an operation may call', new.capability, coalesce(new.service_ref, 'nothing')
        using errcode = 'check_violation';
    end if;
    -- Exactly one function by that name, so PostgREST resolves the same one.
    select p.oid, p.proargnames into v_fn, v_args
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = new.service_ref;
    if v_fn is null or (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                         where n.nspname = 'public' and p.proname = new.service_ref) <> 1 then
      raise exception 'operation %: public.% is not one function', new.capability, new.service_ref using errcode = 'check_violation';
    end if;
    if not has_function_privilege('authenticated', v_fn, 'execute') then
      raise exception 'operation %: a signed-in person cannot call public.%', new.capability, new.service_ref
        using errcode = 'check_violation';
    end if;
    for v_key in select * from jsonb_object_keys(v_props) union all select v_target where v_target is not null loop
      if not (v_key = any (coalesce(v_args, '{}'::text[]))) then
        raise exception 'operation %: public.% has no argument %', new.capability, new.service_ref, v_key
          using errcode = 'check_violation';
      end if;
    end loop;
  else
    if new.service_ref is null or new.service_ref !~ '^[a-z0-9][a-z0-9-]{0,62}$'
       or new.service_ref in ('silo-action-run', 'silo-chat', 'mcp', 'silo-today-background') then
      raise exception 'operation %: % is not an edge function an operation may call', new.capability, coalesce(new.service_ref, 'nothing')
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists silo_operation_service_valid on public.silo_action_capabilities;
create trigger silo_operation_service_valid
  before insert or update on public.silo_action_capabilities
  for each row execute function public.silo_operation_service_valid();

notify pgrst, 'reload schema';
