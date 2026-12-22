-- SILO builds: one thing for trackers, dashboards, custom reports and flows.
--
-- Blake 2026-12-22: "trackers / custom builds need to merge together", "add
-- to, generate off of etc like we do with artifacts", "full out". A build is
-- a private (optionally shared) canvas object with
--   * sources: SILO queries (run as the reader) and connected-app reads (run
--     with the owner's own connection),
--   * blocks: figures, charts, tables, one editable typed grid, checklist,
--     notes, a what-if,
--   * an optional schedule that refreshes it or adds new grid rows,
--   * versions (every save keeps the one before) and forks (forked_from).
--
-- Security model, the same as every canvas read:
--   * The table is RLS-scoped to the active workspace. The owner reads and
--     writes; a build the owner shared is readable by members of that
--     workspace. A reader's SQL blocks run as the READER through
--     chat_run_readonly_query, so sharing a build never shares data.
--   * The scheduled runner is the service role. It reads a build's SQL as the
--     OWNER through silo_build_read_as_owner(), which sets a `silo_build`
--     claim that active_company_id() honours only for a live build whose
--     owner is that same person and still a member. chat_run_readonly_query
--     refuses set_config, so a query cannot forge the claim.
--   * Nothing here writes a business record. Row actions open the existing
--     canvas reviews and need the person's press.

-- ── 1. Builds ────────────────────────────────────────────────────────────
create table if not exists public.silo_builds (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  created_by        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title             text not null check (char_length(btrim(title)) between 1 and 100),
  spec              jsonb not null default '{}'::jsonb
                      check (jsonb_typeof(spec) = 'object' and octet_length(spec::text) <= 200000),
  rows              jsonb not null default '[]'::jsonb
                      check (jsonb_typeof(rows) = 'array' and jsonb_array_length(rows) <= 2000 and octet_length(rows::text) <= 1000000),
  -- {cadence: weekdays|daily|monday|month_first, at: 'HH:MM', mode: refresh|append}
  schedule          jsonb check (schedule is null or jsonb_typeof(schedule) = 'object'),
  shared            boolean not null default false,
  forked_from       uuid references public.silo_builds(id) on delete set null,
  legacy_tracker_id uuid unique,
  version           integer not null default 1,
  -- Written only by the trigger and the runner.
  next_run_at       timestamptz,
  last_run_at       timestamptz,
  last_run_outcome  text check (last_run_outcome is null or last_run_outcome in ('ok', 'partial', 'failed', 'skipped')),
  last_run_note     text check (last_run_note is null or char_length(last_run_note) <= 300),
  last_run_added    integer,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists silo_builds_owner_updated
  on public.silo_builds (company_entity_id, created_by, updated_at desc);
create index if not exists silo_builds_shared
  on public.silo_builds (company_entity_id, updated_at desc) where shared;
create index if not exists silo_builds_due
  on public.silo_builds (next_run_at) where next_run_at is not null;

alter table public.silo_builds enable row level security;
revoke all on public.silo_builds from public, anon, authenticated;
grant select, insert, delete on public.silo_builds to authenticated;
grant update (title, spec, rows, schedule, shared) on public.silo_builds to authenticated;

-- Only the owner reads the row itself: `rows` holds what the build read AS
-- its owner (their Gmail, their SILO access), so a shared build is read by
-- the workspace through silo_builds_shared(), which never returns rows.
drop policy if exists silo_builds_read on public.silo_builds;
drop policy if exists silo_builds_read_own on public.silo_builds;
create policy silo_builds_read_own on public.silo_builds for select to authenticated
  using (company_entity_id = (select public.active_company_id())
         and created_by = (select auth.uid()));
drop policy if exists silo_builds_insert_own on public.silo_builds;
create policy silo_builds_insert_own on public.silo_builds for insert to authenticated
  with check (created_by = (select auth.uid()) and company_entity_id = (select public.active_company_id()));
drop policy if exists silo_builds_update_own on public.silo_builds;
create policy silo_builds_update_own on public.silo_builds for update to authenticated
  using (created_by = (select auth.uid()) and company_entity_id = (select public.active_company_id()))
  with check (created_by = (select auth.uid()) and company_entity_id = (select public.active_company_id()));
drop policy if exists silo_builds_delete_own on public.silo_builds;
create policy silo_builds_delete_own on public.silo_builds for delete to authenticated
  using (created_by = (select auth.uid()) and company_entity_id = (select public.active_company_id()));

comment on table public.silo_builds is
  'SILO builds: a person''s canvas object (sources, blocks, one editable grid, optional schedule). Only the owner reads or writes the row; shared = its design (never its rows) is readable by the workspace through silo_builds_shared(), and the reader''s own reads fill it. Versions in silo_build_versions. 20261222030000.';

-- A shared build as the rest of the workspace sees it: its design, never the
-- rows its owner's reads produced. Definer, so the tenant boundary is the
-- explicit active_company_id() filter here.
create or replace function public.silo_builds_shared(p_id uuid default null)
returns table (id uuid, title text, spec jsonb, schedule jsonb, shared boolean, created_by uuid,
               version integer, updated_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select b.id, b.title, b.spec, b.schedule, b.shared, b.created_by, b.version, b.updated_at
    from public.silo_builds b
   where b.shared
     and auth.uid() is not null
     and b.company_entity_id = public.active_company_id()
     and b.created_by is distinct from auth.uid()
     and (p_id is null or b.id = p_id)
   order by b.updated_at desc
   limit 200;
$$;
revoke all on function public.silo_builds_shared(uuid) from public, anon;
grant execute on function public.silo_builds_shared(uuid) to authenticated;

-- ── 2. Versions ──────────────────────────────────────────────────────────
create table if not exists public.silo_build_versions (
  id                uuid primary key default gen_random_uuid(),
  build_id          uuid not null references public.silo_builds(id) on delete cascade,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  version           integer not null,
  title             text not null,
  spec              jsonb not null,
  rows              jsonb not null,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  unique (build_id, version)
);
alter table public.silo_build_versions enable row level security;
revoke all on public.silo_build_versions from public, anon, authenticated;
grant select on public.silo_build_versions to authenticated;
drop policy if exists silo_build_versions_read_own on public.silo_build_versions;
create policy silo_build_versions_read_own on public.silo_build_versions for select to authenticated
  using (company_entity_id = (select public.active_company_id())
         and exists (select 1 from public.silo_builds b
                      where b.id = build_id and b.created_by = (select auth.uid())));
comment on table public.silo_build_versions is
  'Every earlier version of a SILO build, written by trigger on each change of title, spec or rows (last 50 kept). Restoring = saving a version''s content as the build, which keeps the current one as a version too. 20261222030000.';

-- ── 3. Triggers: schedule slot, version, touch ───────────────────────────
create or replace function public.silo_build_cadence(p_schedule jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_schedule is null then null
    when coalesce(p_schedule ->> 'cadence', '') in ('weekdays', 'daily', 'monday', 'month_first')
     and coalesce(p_schedule ->> 'at', '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      then (p_schedule ->> 'cadence') || '_' || replace(p_schedule ->> 'at', ':', '')
    else null
  end
$$;
revoke all on function public.silo_build_cadence(jsonb) from public, anon;
grant execute on function public.silo_build_cadence(jsonb) to authenticated, service_role;

create or replace function public.silo_build_before_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cadence text;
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
    insert into public.silo_build_versions (build_id, company_entity_id, version, title, spec, rows, created_by)
    values (old.id, old.company_entity_id, old.version, old.title, old.spec, old.rows, auth.uid())
    on conflict (build_id, version) do nothing;
    delete from public.silo_build_versions v
     where v.build_id = old.id
       and v.version <= old.version - 50;
    new.version := old.version + 1;
  else
    new.version := old.version;
  end if;
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;
revoke all on function public.silo_build_before_write() from public, anon, authenticated;

drop trigger if exists silo_build_before_write on public.silo_builds;
create trigger silo_build_before_write before insert or update on public.silo_builds
  for each row execute function public.silo_build_before_write();

-- ── 4. Who the scheduled runner may act for ──────────────────────────────
-- An active profile with a membership in that workspace. Without one the
-- build's schedule is skipped and says so; it is never run as anybody else.
create or replace function public.silo_build_owner_live(p_build uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.silo_builds b
      join public.profiles p on p.id = b.created_by and p.is_active = true
      join public.entity_memberships m on m.entity_id = b.company_entity_id and m.user_id = b.created_by
     where b.id = p_build)
$$;
revoke all on function public.silo_build_owner_live(uuid) from public, anon, authenticated;
grant execute on function public.silo_build_owner_live(uuid) to service_role;

-- active_company_id(), unchanged from 20261217040000 (live definition read
-- 2026-12-22, md5 f826d2c5…) but for one branch: a `silo_build` claim, set
-- only inside silo_build_read_as_owner, names the build's workspace when that
-- build belongs to the same person and its owner is still live. NULL
-- otherwise, so every policy then sees nothing.
create or replace function public.active_company_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when public.silo_api_is_integration()
      then (select g.company_entity_id from public.silo_api_grant() g)
    when coalesce(public.silo_api_claims() ->> 'silo_delegate', '') <> ''
      then (select g.company_entity_id from public.silo_delegate_grants g
             where (public.silo_api_claims() ->> 'silo_delegate') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and g.id = (public.silo_api_claims() ->> 'silo_delegate')::uuid
               and g.user_id = (select auth.uid())
               and public.silo_delegate_grant_live(g.id))
    when coalesce(public.silo_api_claims() ->> 'silo_build', '') <> ''
      then (select b.company_entity_id from public.silo_builds b
             where (public.silo_api_claims() ->> 'silo_build') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and b.id = (public.silo_api_claims() ->> 'silo_build')::uuid
               and b.created_by = (select auth.uid())
               and public.silo_build_owner_live(b.id))
    else (select p.active_company_id from public.profiles p where p.id = auth.uid())
  end
$$;
comment on function public.active_company_id() is
  'The company this request is scoped to. First-party: profiles.active_company_id (set by set_active_company()). Integration (token carries client_id): the company recorded on its live grant, and NULL if the grant is missing, revoked, expired or bound to another session -- never a fallback to profiles. Delegated read (claim silo_delegate, set only inside silo_delegate_read): the live grant''s workspace for the same person, else NULL. Scheduled build read (claim silo_build, set only inside silo_build_read_as_owner): that build''s workspace when it belongs to the same live member, else NULL. 20261020030000, delegate branch 20261217040000, build branch 20261222030000.';

-- ── 5. The runner's calls (service role only) ────────────────────────────
-- Claim due builds: each slot is moved to the next one in the same statement,
-- so a build is never run twice for one slot, whatever the runner does next.
create or replace function public.silo_build_claim(p_limit integer default 5)
returns table (id uuid, company_entity_id uuid, created_by uuid, title text, spec jsonb, rows jsonb, schedule jsonb, version integer, owner_live boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if current_user <> 'service_role' and not (select rolsuper from pg_roles where rolname = current_user) then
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

-- Run ONE of the build's own SQL sources as its owner. The statement must be
-- one the build already holds (the person saved it); nothing else is run.
create or replace function public.silo_build_read_as_owner(p_build uuid, p_sql text)
returns json
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_b public.silo_builds;
begin
  if current_user <> 'service_role' and not (select rolsuper from pg_roles where rolname = current_user) then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  select * into v_b from public.silo_builds where id = p_build;
  if not found then raise exception 'No such build' using errcode = '22023'; end if;
  if not public.silo_build_owner_live(p_build) then
    raise exception 'The build''s owner is no longer a live member here' using errcode = '42501';
  end if;
  if p_sql is null or not exists (
       select 1 from jsonb_array_elements(coalesce(v_b.spec -> 'sources', '[]'::jsonb)) s
        where s ->> 'kind' = 'sql' and s ->> 'sql' = p_sql) then
    raise exception 'Not one of this build''s own queries' using errcode = '42501';
  end if;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_b.created_by, 'role', 'authenticated', 'silo_build', v_b.id)::text, true);
  perform set_config('role', 'authenticated', true);
  return public.chat_run_readonly_query(p_sql, 0);
end;
$$;
revoke all on function public.silo_build_read_as_owner(uuid, text) from public, anon, authenticated;
grant execute on function public.silo_build_read_as_owner(uuid, text) to service_role;

-- Which of the owner's connections a scheduled read may use: the ones the
-- owner can see in that workspace now, read under the owner's own RLS.
create or replace function public.silo_build_owner_connections(p_build uuid)
returns json
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_b public.silo_builds;
  v_out json;
begin
  if current_user <> 'service_role' and not (select rolsuper from pg_roles where rolname = current_user) then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  select * into v_b from public.silo_builds where id = p_build;
  if not found or not public.silo_build_owner_live(p_build) then return '[]'::json; end if;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_b.created_by, 'role', 'authenticated', 'silo_build', v_b.id)::text, true);
  perform set_config('role', 'authenticated', true);
  select coalesce(json_agg(json_build_object(
           'id', c.id, 'label', c.label, 'company_entity_id', c.company_entity_id,
           'catalog_slug', c.catalog_slug, 'server_url', c.server_url,
           'tool_allowlist', c.tool_allowlist, 'write_allowlist', c.write_allowlist, 'enabled', c.enabled)), '[]'::json)
    into v_out
    from public.silo_mcp_connections_v c
   where c.enabled is true and c.company_entity_id = v_b.company_entity_id;
  return v_out;
end;
$$;
revoke all on function public.silo_build_owner_connections(uuid) from public, anon, authenticated;
grant execute on function public.silo_build_owner_connections(uuid) to service_role;

-- What a run did, and the new rows. The rows are replaced only if the build
-- is still the version the run read: an edit the owner saved meanwhile is
-- never overwritten (the runner reads again and retries once). The outcome is
-- always recorded. Returns whether the rows were stored.
drop function if exists public.silo_build_store_run(uuid, jsonb, text, text, integer);
create or replace function public.silo_build_store_run(p_build uuid, p_version integer, p_rows jsonb, p_outcome text, p_note text, p_added integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if current_user <> 'service_role' and not (select rolsuper from pg_roles where rolname = current_user) then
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

-- ── 6. Earlier private trackers become builds ────────────────────────────
-- Copied, not moved: beacon_private_trackers stays as it is.
insert into public.silo_builds (company_entity_id, created_by, title, spec, rows, legacy_tracker_id, created_at, updated_at)
select t.company_entity_id, t.created_by, t.title,
       jsonb_build_object(
         'kind', coalesce(t.items -> 0 ->> 'artifact_kind', 'tracker'),
         'sources', '[]'::jsonb,
         'blocks', jsonb_build_array(jsonb_build_object('type', 'grid', 'title', t.title, 'columns', jsonb_build_array(
            jsonb_build_object('name', 'Item', 'type', 'text'),
            jsonb_build_object('name', 'Status', 'type', 'choice', 'options', jsonb_build_array('Not started', 'In progress', 'Done')),
            jsonb_build_object('name', 'Notes', 'type', 'text'))))
         || case when t.items -> 0 -> 'artifact_calculation' is not null
                 then jsonb_build_array(jsonb_build_object('type', 'what_if', 'calculation', t.items -> 0 -> 'artifact_calculation'))
                 else '[]'::jsonb end),
       coalesce((select jsonb_agg(jsonb_build_object('_key', 'r' || ord, 'Item', coalesce(i ->> 'item', ''),
                                                     'Status', coalesce(i ->> 'status', 'Not started'),
                                                     'Notes', coalesce(i ->> 'notes', '')) order by ord)
                   from jsonb_array_elements(t.items) with ordinality as x(i, ord)), '[]'::jsonb),
       t.id, t.updated_at, t.updated_at
  from public.beacon_private_trackers t
 where not exists (select 1 from public.silo_builds b where b.legacy_tracker_id = t.id);

-- ── 7. The clock ─────────────────────────────────────────────────────────
-- Every five minutes; with nothing due the function answers without work.
select public.silo_cron_define(
  'silo_build_run',
  'Refreshes scheduled SILO builds and adds new rows from their sources, as each build''s owner',
  '*/5 * * * *',
  $$select public.silo_cron_call_once('silo_build_run', 'silo-build-run', '{}'::jsonb)$$,
  30
);
update public.silo_cron_jobs set timeout_ms = 120000, updated_at = now() where job_key = 'silo_build_run';

select public.attach_stamp_company_entity_id_triggers();
