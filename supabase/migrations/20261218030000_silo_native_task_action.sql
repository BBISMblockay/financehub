-- Beacon may propose a private native task. Only the approved caller inserts it,
-- using launch_tasks RLS, and the same action id can create at most one task.
insert into public.silo_action_capabilities
  (capability,noun,authority,target_table,proof_kind,needs_connection)
values ('create_silo_task','private task in SILO Task Manager','local_only',null,'record',false)
on conflict (capability) do nothing;

-- Other action kinds keep their existing visibility. A private task proposal
-- contains its title and should not appear on a coworker's action feed.
drop policy if exists silo_action_native_task_private on public.silo_action_requests;
create policy silo_action_native_task_private on public.silo_action_requests
as restrictive for select to authenticated
using (capability <> 'create_silo_task' or requested_by = auth.uid());

create or replace function public.silo_action_settle_native_task(p_action_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid := public.active_company_id();
  v_updated integer;
begin
  if v_user is null or v_company is null or not public.silo_actions_enabled(v_company) then
    return false;
  end if;
  -- The only elevated write is settling the caller's action. The task has
  -- already been inserted under RLS, and the row is the proof, not an input.
  update public.silo_action_requests a
     set status='done', settled_at=pg_catalog.now(), updated_at=pg_catalog.now(),
         attempts=a.attempts+1, result=pg_catalog.jsonb_build_object('task_id',a.id)
   where a.id=p_action_id and a.capability='create_silo_task'
     and a.company_entity_id=v_company and a.requested_by=v_user and a.approved_by=v_user
     and a.status='approved' and a.expires_at > pg_catalog.now()
     and exists (select 1 from public.silo_action_capabilities c where c.capability=a.capability and c.active)
     and exists (
       select 1 from public.launch_tasks t
        where t.id=a.id and t.company_entity_id=v_company and t.created_by=v_user
          and t.is_private and t.assigned_to_user_id=v_user
          and t.task_title=a.title and t.status='open'
     );
  get diagnostics v_updated = row_count;
  return v_updated=1;
end;
$$;

create or replace function public.silo_action_apply_native_task(p_action_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid := public.active_company_id();
  v_action public.silo_action_requests;
  v_task_id uuid;
begin
  if v_user is null or v_company is null or not public.silo_actions_enabled(v_company) then
    raise exception 'Task actions are unavailable' using errcode='42501';
  end if;
  -- Serialize presses in one transaction. A lost response can return the
  -- same receipt, never create another row or revive a deleted task.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('silo-native-task:' || p_action_id::text,0));
  select a.* into v_action from public.silo_action_requests a
   where a.id=p_action_id and a.capability='create_silo_task'
     and a.company_entity_id=v_company and a.requested_by=v_user and a.approved_by=v_user;
  if not found then
    raise exception 'That approved task is unavailable' using errcode='42501';
  end if;
  if v_action.status='done' and v_action.result->>'task_id'=v_action.id::text then
    return pg_catalog.jsonb_build_object('task_id',v_action.id,'replayed',true);
  end if;
  if v_action.status<>'approved' or v_action.expires_at<=pg_catalog.now()
     or pg_catalog.char_length(pg_catalog.btrim(v_action.title)) not between 2 and 150
     or v_action.title ~ '[\r\n]' then
    raise exception 'That task card is no longer ready' using errcode='42501';
  end if;

  insert into public.launch_tasks
    (id,company_entity_id,task_title,created_by,assigned_to_user_id,status,priority,is_private)
  values (v_action.id,v_company,v_action.title,v_user,v_user,'open','normal',true)
  returning id into v_task_id;

  if v_task_id is distinct from v_action.id or not public.silo_action_settle_native_task(v_action.id) then
    raise exception 'Could not record the task receipt';
  end if;
  return pg_catalog.jsonb_build_object('task_id',v_task_id,'replayed',false);
end;
$$;

revoke all on function public.silo_action_settle_native_task(uuid) from public, anon;
revoke all on function public.silo_action_apply_native_task(uuid) from public, anon;
grant execute on function public.silo_action_settle_native_task(uuid) to authenticated;
grant execute on function public.silo_action_apply_native_task(uuid) to authenticated;
