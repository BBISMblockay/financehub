-- =============================================================================
-- Conversational first-run onboarding — pilot storage (2026-12-01)
-- =============================================================================
-- One conversation per owner per workspace, plus the one write the conversation
-- cannot do safely from the browser: creating the first dashboard exactly once.
--
-- What this table is NOT: the source of truth for progress. Whether a store is
-- connected, whether its first import landed, whether an invite was accepted,
-- what the plan is -- every one of those is read from the authorized record
-- that already holds it (shopify_connections, integration_bootstrap_jobs,
-- sync_jobs, entity_memberships, org invites, billing_entitlement()). A chat
-- transcript is evidence of what somebody was TOLD, never of what is true, and
-- an onboarding flow that believes its own transcript is how a workspace ends
-- up "set up" with nothing connected. This table stores progress, the owner's
-- own confirmations, and the id of the dashboard that was made.
--
-- Additive and fail-soft by construction: nothing else reads it, no existing
-- policy, grant or trigger is altered, and the pilot's entry point is gated
-- OUTSIDE the database (entities.meta.onboarding_chat), so applying this file
-- turns nothing on for anybody.

create table if not exists public.onboarding_sessions (
  id                 uuid primary key default gen_random_uuid(),
  company_entity_id  uuid not null references public.entities(id) on delete cascade,
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  -- 'active' while the conversation is open, 'deferred' when the owner left
  -- apps or teammates for later, 'finished' only when they said Ready to
  -- finish. Nothing sets 'finished' on their behalf.
  status             text not null default 'active'
                       check (status in ('active', 'deferred', 'finished')),
  -- The step the conversation is ON, so a return lands where they left off
  -- rather than at the top. A label, never an authority: each step re-derives
  -- its own state from the records above on every pass.
  step               text,
  -- The owner's own answers and confirmations, keyed by step. The only thing
  -- in here that decides anything is a DEFERRAL ("not for now"), which is a
  -- decision nothing else records.
  answers            jsonb not null default '{}'::jsonb,
  -- The first dashboard. One per session, by construction: see
  -- onboarding_first_dashboard() below. `on delete set null` so an owner who
  -- deletes the board gets a fresh one next time instead of a dead link.
  first_dashboard_id uuid references public.dashboards(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  finished_at        timestamptz
);

-- One conversation per owner per workspace. This is what makes the page's
-- insert idempotent (on conflict do nothing, then read) across a refresh, a
-- second tab and a double click.
create unique index if not exists onboarding_sessions_one_per_owner
  on public.onboarding_sessions (company_entity_id, user_id);

create index if not exists onboarding_sessions_company_idx
  on public.onboarding_sessions (company_entity_id);

alter table public.onboarding_sessions enable row level security;

-- A session belongs to ONE person in ONE workspace, and only that person
-- reads or writes it. Scoped by active_company_id() as well as user_id: a
-- row must not be reachable from a tab whose active workspace is a different
-- one, which is also what makes the page's "recheck the workspace before you
-- write" honest rather than decorative.
drop policy if exists onboarding_sessions_select on public.onboarding_sessions;
create policy onboarding_sessions_select on public.onboarding_sessions
  for select using (company_entity_id = public.active_company_id() and user_id = auth.uid());

drop policy if exists onboarding_sessions_insert on public.onboarding_sessions;
create policy onboarding_sessions_insert on public.onboarding_sessions
  for insert with check (company_entity_id = public.active_company_id() and user_id = auth.uid());

drop policy if exists onboarding_sessions_update on public.onboarding_sessions;
create policy onboarding_sessions_update on public.onboarding_sessions
  for update using (company_entity_id = public.active_company_id() and user_id = auth.uid())
          with check (company_entity_id = public.active_company_id() and user_id = auth.uid());

-- No DELETE policy: there is nothing to gain from deleting one, and a missing
-- row would read as "never started" on a workspace that is half set up.

revoke all on public.onboarding_sessions from anon;
grant select, insert, update on public.onboarding_sessions to authenticated;

create or replace function public.onboarding_sessions_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  -- finished_at follows status rather than being passed in, so it cannot
  -- disagree with it.
  if new.status = 'finished' and old.status <> 'finished' then
    new.finished_at := now();
  elsif new.status <> 'finished' then
    new.finished_at := null;
  end if;
  return new;
end $$;

revoke all on function public.onboarding_sessions_touch() from anon, authenticated;

drop trigger if exists trg_onboarding_sessions_touch on public.onboarding_sessions;
create trigger trg_onboarding_sessions_touch
  before update on public.onboarding_sessions
  for each row execute function public.onboarding_sessions_touch();

-- =============================================================================
-- The first dashboard, created exactly once
-- =============================================================================
-- SECURITY INVOKER (the default, stated here because it is the point): every
-- insert below is made AS the caller, so dashboards_insert and
-- dashboard_widgets_insert decide whether it is allowed and which company it
-- lands in. The tenant boundary is untouched -- this function cannot create a
-- dashboard anywhere the caller could not create one by hand.
--
-- Retry-safety is structural, not a flag:
--   * the session row is LOCKED (`for update`) before anything is read or
--     written, so two concurrent calls are serialised on it. The second one
--     waits, then sees first_dashboard_id already set and returns that id --
--     so a refresh, a double click, a reconnect and two tabs all yield ONE
--     dashboard;
--   * the claim is still written CONDITIONALLY (`where first_dashboard_id is
--     null`) and a lost race RAISES rather than returning, so the losing
--     call's own dashboard rolls back with its transaction instead of being
--     orphaned. Belt and braces: the lock is what makes it unreachable.
--   * the dashboard is inserted BEFORE the claim, because the foreign key is
--     checked immediately -- claiming an id that does not exist yet is
--     refused outright (found by applying this file to a throwaway Postgres
--     and running the double-click case against it);
--   * if any insert fails, the claim rolls back with it, because the whole
--     function is one transaction. There is no state where the session points
--     at a dashboard that does not exist.
-- `created` in the result says which happened, so the page can tell "made it"
-- from "you already had one" instead of announcing a new board twice.
create or replace function public.onboarding_first_dashboard(
  p_name          text,
  p_description   text,
  p_report_id     uuid,
  p_widgets       jsonb,
  p_filter_state  jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
as $$
declare
  v_co        uuid := public.active_company_id();
  v_session   uuid;
  v_existing  uuid;
  v_new       uuid := gen_random_uuid();
  v_widget    jsonb;
  v_i         integer := 0;
begin
  if v_co is null then
    raise exception 'no active workspace for this session';
  end if;
  if p_report_id is null then
    raise exception 'a first dashboard needs a report';
  end if;
  if jsonb_typeof(coalesce(p_widgets, 'null'::jsonb)) <> 'array'
     or jsonb_array_length(p_widgets) = 0
     or jsonb_array_length(p_widgets) > 6 then
    raise exception 'between one and six widgets are required';
  end if;
  if jsonb_typeof(coalesce(p_filter_state, '{}'::jsonb)) <> 'object' then
    raise exception 'filter_state must be an object';
  end if;

  -- The report has to be one the CALLER can see. Read under the caller's own
  -- RLS, so a system report or one of their own passes and another tenant's
  -- private report is simply not found.
  if not exists (select 1 from public.silo_chat_saved_reports r where r.id = p_report_id) then
    raise exception 'that report is not available to you';
  end if;

  select s.id, s.first_dashboard_id into v_session, v_existing
    from public.onboarding_sessions s
   where s.company_entity_id = v_co and s.user_id = auth.uid()
     for update;

  if v_session is null then
    raise exception 'no onboarding session for this workspace';
  end if;

  -- Already made, and still there (the FK nulls the column when a dashboard is
  -- deleted, so a non-null value is a live row).
  if v_existing is not null then
    return jsonb_build_object('dashboard_id', v_existing, 'created', false);
  end if;

  -- PRIVATE. A first dashboard is a draft somebody is about to look at, not a
  -- thing to publish to a workspace that may have other people in it already.
  insert into public.dashboards (id, company_entity_id, name, description, visibility, filter_state)
  values (v_new, v_co, coalesce(nullif(btrim(p_name), ''), 'First dashboard'),
          nullif(btrim(coalesce(p_description, '')), ''), 'private',
          coalesce(p_filter_state, '{}'::jsonb));

  for v_widget in select * from jsonb_array_elements(p_widgets) loop
    insert into public.dashboard_widgets
      (dashboard_id, company_entity_id, report_id, query_index, title,
       visual_type, visual_config, layout, sort_order)
    values
      (v_new, v_co, p_report_id,
       greatest(0, coalesce((v_widget->>'query_index')::integer, 0)),
       nullif(btrim(coalesce(v_widget->>'title', '')), ''),
       coalesce(v_widget->>'visual_type', 'table'),
       case when jsonb_typeof(v_widget->'visual_config') = 'object'
            then v_widget->'visual_config' else '{}'::jsonb end,
       case when jsonb_typeof(v_widget->'layout') = 'object'
            then v_widget->'layout' else '{}'::jsonb end,
       v_i);
    v_i := v_i + 1;
  end loop;

  update public.onboarding_sessions
     set first_dashboard_id = v_new
   where id = v_session and first_dashboard_id is null;

  if not found then
    -- Unreachable while the `for update` above holds, and deliberately fatal
    -- rather than forgiving: returning here would leave the dashboard this
    -- call just inserted with nothing pointing at it.
    raise exception 'another setup session claimed the first dashboard; reload and try again';
  end if;

  return jsonb_build_object('dashboard_id', v_new, 'created', true);
end $$;

revoke all on function public.onboarding_first_dashboard(text, text, uuid, jsonb, jsonb) from anon;
grant execute on function public.onboarding_first_dashboard(text, text, uuid, jsonb, jsonb) to authenticated;

-- The insert backstop for company_entity_id (not automatic; see supabase/CLAUDE.md).
select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's schema map, after a new public table.
do $$
begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
