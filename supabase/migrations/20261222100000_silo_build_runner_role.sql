-- The SILO build runner never ran a build.
--
-- 2026-12-22: the first scheduled build (a daily 7:00 tracker) was still due
-- two hours after its slot, with no outcome recorded. Every silo-build-run
-- call since the cron started (05:00 UTC) answered 503 run_failed, while
-- pg_cron's own log said "succeeded" (it only records that the call was made).
-- Cause: silo_build_claim and silo_build_store_run are SECURITY DEFINER, and
-- inside a definer function current_user is the function's OWNER, never the
-- caller. So "current_user <> 'service_role'" was true for the runner too, the
-- owner is not a superuser on Supabase, and both raised "Not the runner" on
-- every call. The test applied them as a superuser, which passed the fallback.
--
-- Fix: judge the CALLER the way the rest of the schema does, by auth.role()
-- (the request's role claim). EXECUTE stays service_role only, so this is the
-- second lock, not the first. Bodies are otherwise 20261222030000's, verbatim.
-- The two invoker runner functions (read_as_owner, owner_connections) keep
-- current_user: in an invoker function it IS the caller.

create or replace function public.silo_build_claim(p_limit integer default 5)
returns table (id uuid, company_entity_id uuid, created_by uuid, title text, spec jsonb, rows jsonb, schedule jsonb, version integer, owner_live boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(auth.role()::text, '') <> 'service_role' then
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
revoke all on function public.silo_build_claim(integer) from public, anon, authenticated;
grant execute on function public.silo_build_claim(integer) to service_role;

create or replace function public.silo_build_store_run(p_build uuid, p_version integer, p_rows jsonb, p_outcome text, p_note text, p_added integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(auth.role()::text, '') <> 'service_role' then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  if p_outcome not in ('ok', 'partial', 'failed', 'skipped') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  if p_rows is not null and jsonb_typeof(p_rows) = 'array' then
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
revoke all on function public.silo_build_store_run(uuid, integer, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.silo_build_store_run(uuid, integer, jsonb, text, text, integer) to service_role;
