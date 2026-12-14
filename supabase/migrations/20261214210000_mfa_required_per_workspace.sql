-- Two-step sign-in REQUIRED, per workspace, with a grace period.
--
-- 20261014000000 already enforces two-step on the server for everyone who
-- opted in: public.mfa_session_satisfied() is false when a user holds a
-- VERIFIED factor and the session is not aal2, and public.silo_check_request()
-- (PostgREST's pgrst.db_pre_request hook) refuses every Data API request in
-- that state, with a restrictive policy on storage.objects for Storage.
--
-- Its third branch -- "a user with NO factor passes straight through" -- is the
-- hole this closes. A workspace can now require enrollment, and its members get
-- a deadline; past that deadline a member with no verified factor is refused
-- exactly where an aal1 session already is, with a DIFFERENT code so the app
-- can show the countdown screen instead of the code step.
--
-- Declared as DATA, never a company branch in code (the project rule):
--   entities.meta.mfa_required    'on' | anything else = off (unset = off)
--   entities.meta.mfa_grace_days  integer, default 14
--   entity_memberships.mfa_due_at the member's own deadline
-- Scope is the member's ACTIVE company: the requirement belongs to the
-- workspace, so someone who belongs to a strict workspace and a lax one is held
-- out of the strict one and can still work in the other -- the same way every
-- other gate judges entity_memberships.role for the active company.
--
-- ROLLBACK (one statement, instant, same as the original):
--   alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
-- Turning one workspace back off is an ordinary call to
-- set_workspace_mfa_requirement(false).
--
-- Idempotent. No explicit transaction control (auto-apply wraps the file).

alter table public.entity_memberships
  add column if not exists mfa_due_at timestamptz;

comment on column public.entity_memberships.mfa_due_at is
  'When this member must hold a verified MFA factor for this workspace. NULL = not due (never overdue). Written by set_workspace_mfa_requirement() and extend_member_mfa_deadline(). 20261214210000.';

-- A membership with no deadline must read as NOT DUE, so a row written before
-- this column existed can never lock anyone out.
create index if not exists entity_memberships_mfa_due_at_idx
  on public.entity_memberships (entity_id, mfa_due_at)
  where mfa_due_at is not null;

-- Does this workspace require two-step? Reads the flag as data.
create or replace function public.mfa_required_for_company(p_entity_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select lower(nullif(e.meta ->> 'mfa_required', '')) = 'on'
       from public.entities e
      where e.id = p_entity_id),
    false)
$$;

comment on function public.mfa_required_for_company(uuid) is
  'True when entities.meta.mfa_required is ''on'' for this workspace. 20261214210000.';

-- NOT granted to anon. The hook calls it from inside a SECURITY DEFINER
-- function, so the caller's own privilege is never consulted there; the
-- storage policy calls it as `authenticated`. Granting it to anon would also
-- put it in front of verify_v2_schema.sql's "definer functions reachable by
-- anon" check, whose allowlist lives in a file that is now frozen.
revoke all on function public.mfa_required_for_company(uuid) from public;
revoke all on function public.mfa_required_for_company(uuid) from anon;
grant execute on function public.mfa_required_for_company(uuid) to authenticated, service_role;

-- Somebody who JOINS a workspace that already requires two-step. Their
-- membership row is written by invite acceptance, by onboarding and by Team --
-- several paths, none of which know about this column -- and a NULL deadline
-- reads as not due, so without this they could work in a requiring workspace
-- for ever without enrolling. One BEFORE INSERT trigger on the one table every
-- path writes is the whole answer, and it gives them the SAME grace the
-- workspace chose rather than the deadline the first wave got.
--
-- It never overrides a date the caller supplied, and a workspace that does not
-- require two-step leaves the column NULL, exactly as before.
create or replace function public.stamp_membership_mfa_due_at()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.mfa_due_at is null and public.mfa_required_for_company(new.entity_id) then
    -- meta is DATA, so it can hold anything a person typed. A bad grace value
    -- must not make joining a workspace fail: a cast that raises here would
    -- abort the INSERT, which is invite acceptance, onboarding and Team. So
    -- only digits are read, and anything else falls back to the default.
    new.mfa_due_at := now() + make_interval(days => least(greatest(coalesce(
      (select (e.meta ->> 'mfa_grace_days')::integer
         from public.entities e
        where e.id = new.entity_id
          and e.meta ->> 'mfa_grace_days' ~ '^[0-9]{1,4}$'),
      14), 0), 90));
  end if;
  return new;
end;
$$;

comment on function public.stamp_membership_mfa_due_at() is
  'Gives a new membership in a workspace that requires two-step its own deadline, the workspace''s own grace from today. 20261214210000.';

revoke all on function public.stamp_membership_mfa_due_at() from public, anon, authenticated;

drop trigger if exists entity_memberships_stamp_mfa_due_at on public.entity_memberships;
create trigger entity_memberships_stamp_mfa_due_at
  before insert on public.entity_memberships
  for each row execute function public.stamp_membership_mfa_due_at();

-- The new half of the gate: a signed-in user with NO verified factor whose
-- ACTIVE workspace requires one and whose own deadline has passed.
--
-- Deliberately false when:
--   * there is no signed-in user (anon and the service role pass through);
--   * the user holds a verified factor -- then mfa_session_satisfied() is the
--     predicate that matters, and the session is either aal2 or refused with
--     the OLDER code, which sends the person to the code step, not here;
--   * the active company is null, or does not require it;
--   * the membership row has no mfa_due_at, or it is still in the future.
create or replace function public.mfa_enrollment_overdue()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
     and not exists (
           select 1 from auth.mfa_factors f
            where f.user_id = (select auth.uid()) and f.status = 'verified')
     and exists (
           select 1
             from public.profiles p
             join public.entity_memberships em
               on em.user_id = p.id and em.entity_id = p.active_company_id
            where p.id = (select auth.uid())
              and em.mfa_due_at is not null
              and em.mfa_due_at <= now()
              and public.mfa_required_for_company(p.active_company_id))
$$;

comment on function public.mfa_enrollment_overdue() is
  'True when the caller has no verified MFA factor and their ACTIVE workspace required one by a deadline that has passed. Used by silo_check_request() and the storage.objects policy. 20261214210000.';

-- Same reasoning as above: authenticated (for the storage policy) and the
-- service role, never anon.
revoke all on function public.mfa_enrollment_overdue() from public;
revoke all on function public.mfa_enrollment_overdue() from anon;
grant execute on function public.mfa_enrollment_overdue() to authenticated, service_role;

-- What the countdown screen reads. NO ARGUMENTS: an argument to a function
-- granted to `authenticated` is an assertion, not an instruction (#1570, twice),
-- so this reports on the caller's own membership in their own active workspace
-- and nothing else.
create or replace function public.mfa_requirement_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'has_factor', exists (
      select 1 from auth.mfa_factors f
       where f.user_id = (select auth.uid()) and f.status = 'verified'),
    'required', coalesce(public.mfa_required_for_company(p.active_company_id), false),
    'workspace', e.title,
    'due_at', em.mfa_due_at,
    'days_left', case
        when em.mfa_due_at is null then null
        else greatest(0, ceil(extract(epoch from (em.mfa_due_at - now())) / 86400.0)::int)
      end,
    'overdue', coalesce(em.mfa_due_at <= now(), false)
      and coalesce(public.mfa_required_for_company(p.active_company_id), false))
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    left join public.entities e on e.id = p.active_company_id
   where p.id = (select auth.uid())
$$;

comment on function public.mfa_requirement_status() is
  'The caller''s own two-step requirement in their active workspace: has_factor, required, workspace, due_at, days_left, overdue. Takes no arguments on purpose. Allowlisted in silo_check_request() so a blocked session can still read it. 20261214210000.';

revoke all on function public.mfa_requirement_status() from public;
grant execute on function public.mfa_requirement_status() to authenticated, service_role;

-- The workspaces a blocked member could switch to. Also no arguments, and it
-- reads only the caller's own memberships.
create or replace function public.mfa_switchable_companies()
returns table (id uuid, title text, requires_two_step boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.title, public.mfa_required_for_company(e.id)
    from public.entity_memberships em
    join public.entities e on e.id = em.entity_id
   where em.user_id = (select auth.uid())
   order by e.title
$$;

comment on function public.mfa_switchable_companies() is
  'The caller''s own workspaces and whether each requires two-step, for the countdown screen. Allowlisted in silo_check_request(). 20261214210000.';

revoke all on function public.mfa_switchable_companies() from public;
grant execute on function public.mfa_switchable_companies() to authenticated, service_role;

-- The gate. Two predicates, two codes, and a NAMED allowlist of the paths a
-- blocked session still needs -- without it the browser cannot read its own
-- deadline or switch workspace, because both are PostgREST RPCs, and the person
-- is stuck on a dead page with no way out. Enrollment itself never comes
-- through here: it goes to GoTrue (/auth/v1/factors).
create or replace function public.silo_check_request()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_path text := coalesce(current_setting('request.path', true), '');
begin
  -- Always reachable, whatever either predicate says. Each is SECURITY DEFINER,
  -- takes either no arguments or a company the caller must belong to, and reads
  -- only the caller's own rows.
  if v_path in ('/rpc/mfa_requirement_status',
                '/rpc/mfa_switchable_companies',
                '/rpc/set_active_company') then
    return;
  end if;

  if not public.mfa_session_satisfied() then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'mfa_required',
        'message', 'Enter the code from your authenticator app to continue.',
        'hint', 'Sign in again to finish two-step login.')::text,
      -- PostgREST parses DETAIL with `status` AND `headers` both required
      -- (PgRaiseErrDetails, v12-v14); without headers it answers 500 PGRST121
      -- instead of this 403.
      detail = json_build_object('status', 403, 'headers', json_build_object())::text;
  end if;

  if public.mfa_enrollment_overdue() then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'mfa_enrollment_required',
        'message', 'Turn on two-step sign-in to continue.',
        'hint', 'This workspace requires it.')::text,
      detail = json_build_object('status', 403, 'headers', json_build_object())::text;
  end if;
end;
$$;

comment on function public.silo_check_request() is
  'PostgREST pre-request hook (pgrst.db_pre_request): refuses every Data API request from an aal1 session of an enrolled user (mfa_required, 20261014000000) and from a user whose active workspace required enrollment by a deadline that has passed (mfa_enrollment_required, 20261214210000). Three RPC paths are allowlisted so a blocked session can read its deadline and switch workspace. Rollback: alter role authenticator reset pgrst.db_pre_request; notify pgrst, ''reload config'';';

revoke all on function public.silo_check_request() from public;
grant execute on function public.silo_check_request() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.silo_check_request';
notify pgrst, 'reload config';

-- Storage runs no pre-request hook, so the same two predicates go on the
-- restrictive policy.
drop policy if exists mfa_session_required on storage.objects;
create policy mfa_session_required on storage.objects
  as restrictive
  for all
  to authenticated
  using ((select public.mfa_session_satisfied()) and not (select public.mfa_enrollment_overdue()))
  with check ((select public.mfa_session_satisfied()) and not (select public.mfa_enrollment_overdue()));

-- Turning the requirement on, for the caller's own active workspace.
--
-- The flag and every member's deadline are written in ONE call, so there is no
-- window in which a workspace requires two-step and a member has no deadline.
-- Turning it OFF leaves the deadlines in place but mfa_enrollment_overdue()
-- stops reading them. Turning it back ON is a NEW grace period, though: a date
-- that has already passed while the requirement was off would otherwise refuse
-- that member on the spot, while the press that did it says fourteen days. So
-- an off -> on transition re-dates every deadline already in the past, and
-- leaves a live countdown alone -- pressing on while it is already on must not
-- hand everybody another fortnight.
create or replace function public.set_workspace_mfa_requirement(
  p_on boolean,
  p_grace_days integer default 14)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_entity uuid := public.active_company_id();
  v_days integer := least(greatest(coalesce(p_grace_days, 14), 0), 90);
  v_was_on boolean;
  v_due timestamptz;
  v_members integer := 0;
begin
  if v_entity is null then
    raise exception 'no active workspace' using errcode = '42501';
  end if;
  if not public.is_owner_admin_of_company(v_entity) then
    raise exception 'only an owner or admin of this workspace can change two-step sign-in'
      using errcode = '42501';
  end if;

  v_was_on := coalesce(public.mfa_required_for_company(v_entity), false);

  update public.entities
     set meta = coalesce(meta, '{}'::jsonb)
       || jsonb_build_object('mfa_required', case when p_on then 'on' else 'off' end)
       || case when p_on then jsonb_build_object('mfa_grace_days', v_days) else '{}'::jsonb end
   where id = v_entity;

  if p_on then
    v_due := now() + make_interval(days => v_days);
    update public.entity_memberships em
       set mfa_due_at = v_due
     where em.entity_id = v_entity
       and (em.mfa_due_at is null
            -- Only on the way back on, and only a date that is already spent.
            or (not v_was_on and em.mfa_due_at <= now()));
    get diagnostics v_members = row_count;
  end if;

  return jsonb_build_object(
    'required', p_on,
    'grace_days', v_days,
    'due_at', v_due,
    'members_dated', v_members);
end;
$$;

comment on function public.set_workspace_mfa_requirement(boolean, integer) is
  'Turns two-step sign-in on or off for the caller''s ACTIVE workspace, owner_admin only. In the same call it dates every member who has no deadline, and on an off -> on transition re-dates any deadline already in the past. 20261214210000.';

revoke all on function public.set_workspace_mfa_requirement(boolean, integer) from public;
revoke all on function public.set_workspace_mfa_requirement(boolean, integer) from anon;
grant execute on function public.set_workspace_mfa_requirement(boolean, integer) to authenticated;

-- One member, one more chance. There is deliberately no exempt-for-ever flag:
-- an override is a date, bounded, and it is an ordinary UPDATE of that
-- membership in the caller's own workspace.
create or replace function public.extend_member_mfa_deadline(
  p_user_id uuid,
  p_days integer default 7)
returns timestamptz
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_entity uuid := public.active_company_id();
  v_days integer := least(greatest(coalesce(p_days, 7), 1), 30);
  v_due timestamptz;
begin
  if v_entity is null then
    raise exception 'no active workspace' using errcode = '42501';
  end if;
  if not public.is_owner_admin_of_company(v_entity) then
    raise exception 'only an owner or admin of this workspace can move a two-step deadline'
      using errcode = '42501';
  end if;

  update public.entity_memberships em
     set mfa_due_at = now() + make_interval(days => v_days)
   where em.entity_id = v_entity
     and em.user_id = p_user_id
  returning em.mfa_due_at into v_due;

  if v_due is null then
    raise exception 'that person is not a member of this workspace' using errcode = '42501';
  end if;
  return v_due;
end;
$$;

comment on function public.extend_member_mfa_deadline(uuid, integer) is
  'Moves ONE member''s two-step deadline out by 1-30 days, owner_admin of the active workspace only. No exemption flag exists on purpose. 20261214210000.';

revoke all on function public.extend_member_mfa_deadline(uuid, integer) from public;
revoke all on function public.extend_member_mfa_deadline(uuid, integer) from anon;
grant execute on function public.extend_member_mfa_deadline(uuid, integer) to authenticated;

-- Who in this workspace still has no verified factor. Read by the Team tab.
--
-- A DELIBERATE definer wrapper (security_invoker = false): it reads
-- auth.mfa_factors, which `authenticated` cannot select, so an invoker view
-- would be permission-denied for every caller. Per supabase/CLAUDE.md a definer
-- view carries its own tenant boundary, and here that is the explicit
-- company filter PLUS owner_admin of that same company -- so it answers for the
-- caller's active workspace only, and only for someone who runs it.
create or replace view public.workspace_two_step_v
with (security_invoker = false) as
  select em.entity_id as company_entity_id,
         em.user_id,
         em.role,
         p.name,
         p.email,
         em.mfa_due_at,
         exists (
           select 1 from auth.mfa_factors f
            where f.user_id = em.user_id and f.status = 'verified') as has_factor,
         public.mfa_required_for_company(em.entity_id) as required
    from public.entity_memberships em
    left join public.profiles p on p.id = em.user_id
   where em.entity_id = public.active_company_id()
     and public.is_owner_admin_of_company(public.active_company_id());

comment on view public.workspace_two_step_v is
  'One row per membership of the caller''s ACTIVE workspace: role, deadline and whether that member holds a verified MFA factor. A deliberate definer wrapper (it reads auth.mfa_factors); its tenant boundary is the explicit company filter plus is_owner_admin_of_company(). 20261214210000.';

revoke all on public.workspace_two_step_v from public;
revoke all on public.workspace_two_step_v from anon;
grant select on public.workspace_two_step_v to authenticated;

-- "Remind the N" on the Team tab: one bell each to the members of the caller's
-- active workspace who hold no verified factor. silo_notify() is definer and
-- revoked from `authenticated`, so this wrapper is the only way in, and it is
-- owner_admin-gated like the two writes above. The event_key carries the day,
-- so pressing it twice in one day adds nothing (on conflict do nothing).
create or replace function public.remind_workspace_two_step()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_entity uuid := public.active_company_id();
  v_sent integer := 0;
  v_row record;
begin
  if v_entity is null then
    raise exception 'no active workspace' using errcode = '42501';
  end if;
  if not public.is_owner_admin_of_company(v_entity) then
    raise exception 'only an owner or admin of this workspace can send this reminder'
      using errcode = '42501';
  end if;
  if not public.mfa_required_for_company(v_entity) then
    raise exception 'this workspace does not require two-step sign-in' using errcode = '42501';
  end if;

  for v_row in
    select em.user_id, em.mfa_due_at
      from public.entity_memberships em
     where em.entity_id = v_entity
       and not exists (select 1 from auth.mfa_factors f
                        where f.user_id = em.user_id and f.status = 'verified')
  loop
    if public.silo_notify(
         v_entity,
         'two_step_required',
         case when v_row.mfa_due_at is null then 'Turn on two-step sign-in'
              else 'Turn on two-step sign-in by ' || to_char(v_row.mfa_due_at, 'Mon DD') end,
         '/v2/two-step.html',
         'entity_memberships',
         null,
         v_row.user_id,
         case when v_row.mfa_due_at is not null and v_row.mfa_due_at <= now() + interval '3 days'
              then 'warn' else 'info' end,
         null,
         'two_step_required:' || v_row.user_id::text || ':' || to_char(now(), 'YYYY-MM-DD')
       ) is not null then
      v_sent := v_sent + 1;
    end if;
  end loop;

  return v_sent;
end;
$$;

comment on function public.remind_workspace_two_step() is
  'Sends one bell to each member of the caller''s active workspace without a verified MFA factor. Owner_admin only; deduped per member per day by event_key. 20261214210000.';

revoke all on function public.remind_workspace_two_step() from public;
revoke all on function public.remind_workspace_two_step() from anon;
grant execute on function public.remind_workspace_two_step() to authenticated;
