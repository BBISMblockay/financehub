-- SILO builds: a saved build now saves what is typed in it as it is typed
-- (v2/silo-builds.mjs). Every save kept the version before it and only the last
-- fifty numbers were kept, so a few minutes of typing would have pushed every
-- useful version out. One sitting of typing is now one version.
--
-- Replaces the trigger function only; the trigger, its grants and every other
-- rule in it are as 20261222030000 left them. Re-runnable.

create or replace function public.silo_build_before_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cadence text;
  v_last record;
  v_typing boolean;
begin
  if new.schedule is not null then
    v_cadence := public.silo_build_cadence(new.schedule);
    if v_cadence is null then
      raise exception 'A schedule needs a cadence (weekdays, daily, monday, month_first) and a time HH:MM' using errcode = '22023';
    end if;
    if coalesce(new.schedule ->> 'mode', 'refresh') not in ('refresh', 'append') then
      raise exception 'A schedule refreshes or adds new rows' using errcode = '22023';
    end if;
  end if;
  if tg_op = 'INSERT' then
    new.version := 1;
    if auth.uid() is not null then
      -- A person's insert (current_user is the definer here, so ask the claim): no carried-over tracker link, and a fork names
      -- only a build this person can read in this workspace.
      new.legacy_tracker_id := null;
      new.created_at := now();
      if new.forked_from is not null and not exists (
           select 1 from public.silo_builds f
            where f.id = new.forked_from and f.company_entity_id = new.company_entity_id
              and (f.created_by = auth.uid() or f.shared)) then
        new.forked_from := null;
      end if;
    end if;
    new.next_run_at := case when new.schedule is null then null
      else public.silo_routine_next_run_at(public.silo_build_cadence(new.schedule),
             public.silo_company_timezone(new.company_entity_id), now()) end;
    new.last_run_at := null; new.last_run_outcome := null; new.last_run_note := null; new.last_run_added := null;
    return new;
  end if;
  -- The owner and workspace never move.
  new.created_by := old.created_by;
  new.company_entity_id := old.company_entity_id;
  new.forked_from := old.forked_from;
  new.legacy_tracker_id := old.legacy_tracker_id;
  if new.schedule is distinct from old.schedule then
    new.next_run_at := case when new.schedule is null then null
      else public.silo_routine_next_run_at(public.silo_build_cadence(new.schedule),
             public.silo_company_timezone(new.company_entity_id), now()) end;
  end if;
  if (new.title, new.spec, new.rows) is distinct from (old.title, old.spec, old.rows) then
    -- Typing saves itself every few seconds. Versions holds the build as it was
    -- before that sitting, not one copy a cell: the owner's own typing, within
    -- ten minutes of the last version they made of this same design, makes no
    -- other. Any change to the design, any row that goes, and any run always does.
    select v.title, v.spec, v.created_by, v.created_at into v_last
      from public.silo_build_versions v where v.build_id = old.id order by v.version desc limit 1;
    v_typing := found and auth.uid() is not null and v_last.created_by is not distinct from auth.uid()
      and v_last.created_at > pg_catalog.now() - interval '10 minutes'
      and (new.title, new.spec) is not distinct from (old.title, old.spec)
      and (v_last.title, v_last.spec) is not distinct from (old.title, old.spec)
      and not exists (
        select o.r ->> '_key' from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(old.rows) = 'array' then old.rows else '[]'::jsonb end) o(r)
        except
        select n.r ->> '_key' from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(new.rows) = 'array' then new.rows else '[]'::jsonb end) n(r));
    if not v_typing then
      insert into public.silo_build_versions (build_id, company_entity_id, version, title, spec, rows, created_by)
      values (old.id, old.company_entity_id, old.version, old.title, old.spec, old.rows, auth.uid())
      on conflict (build_id, version) do nothing;
      -- The newest fifty kept, whatever their numbers.
      delete from public.silo_build_versions v
       where v.build_id = old.id
         and v.version < (select min(k.version) from (
               select x.version from public.silo_build_versions x where x.build_id = old.id order by x.version desc limit 50) k);
    end if;
    new.version := old.version + 1;
  else
    new.version := old.version;
  end if;
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;
revoke all on function public.silo_build_before_write() from public, anon, authenticated;
