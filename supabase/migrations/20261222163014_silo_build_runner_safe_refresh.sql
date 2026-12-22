-- A versioned runner contract prevents the old parser from becoming active
-- if migrations deploy ahead of the edge function (or the reverse).
-- The new functions use SQL role authorization, never the SECURITY DEFINER owner.
create or replace function public.silo_build_claim_v2(p_limit integer default 5)
returns table (id uuid, company_entity_id uuid, created_by uuid, title text, spec jsonb, rows jsonb, schedule jsonb, version integer, owner_live boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- SECURITY DEFINER changes current_user to the function owner. The SQL
  -- role set by PostgREST (or a direct service-role session) is the caller.
  -- Do not trust a JWT claim to authorize this privileged operation.
  if coalesce(nullif(current_setting('role', true), 'none'), session_user) <> 'service_role' then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  return query
  with due as (
    select b.id from public.silo_builds b
     where b.next_run_at is not null and b.next_run_at <= now() and b.schedule is not null
     order by b.next_run_at
     limit greatest(1, least(coalesce(p_limit, 5), 20))
     for update skip locked
  ), moved as (
    update public.silo_builds b
       set next_run_at = public.silo_routine_next_run_at(public.silo_build_cadence(b.schedule),
             public.silo_company_timezone(b.company_entity_id), now()),
           last_run_at = now()
      from due where b.id = due.id
    returning b.id, b.company_entity_id, b.created_by, b.title, b.spec, b.rows, b.schedule, b.version
  )
  select m.id, m.company_entity_id, m.created_by, m.title, m.spec, m.rows, m.schedule, m.version,
         public.silo_build_owner_live(m.id) from moved m;
end;
$$;
revoke all on function public.silo_build_claim_v2(integer) from public, anon, authenticated;
grant execute on function public.silo_build_claim_v2(integer) to service_role;

create or replace function public.silo_build_store_run_v2(p_build uuid, p_version integer, p_rows jsonb, p_outcome text, p_note text, p_added integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- SECURITY DEFINER changes current_user to the function owner. The SQL
  -- role set by PostgREST (or a direct service-role session) is the caller.
  -- Do not trust a JWT claim to authorize this privileged operation.
  if coalesce(nullif(current_setting('role', true), 'none'), session_user) <> 'service_role' then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  if p_outcome not in ('ok', 'partial', 'failed', 'skipped') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  if p_rows is not null and (jsonb_typeof(p_rows) <> 'array' or p_outcome <> 'ok') then
    raise exception 'Only a successful row array may replace the grid' using errcode = '22023';
  end if;
  if p_rows is not null then
    update public.silo_builds
       set rows = p_rows, last_run_outcome = p_outcome, last_run_note = left(p_note, 300), last_run_added = p_added
     where id = p_build and version = p_version;
    if found then return true; end if;
    return false;
  end if;
  update public.silo_builds
     set last_run_outcome = p_outcome, last_run_note = left(p_note, 300), last_run_added = p_added
   where id = p_build;
  return true;
end;
$$;
revoke all on function public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer) to service_role;

-- Fail closed during rollout: an old edge handler must not claim or store.
revoke all on function public.silo_build_claim(integer) from service_role;
revoke all on function public.silo_build_store_run(uuid, integer, jsonb, text, text, integer) from service_role;
