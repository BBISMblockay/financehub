-- SILO's full set of actions opens for the people a workspace names for boards.
-- entities.meta.working_boards is 'on' or a JSON list of profiles.id
-- (v3/js/dashboard-page.js). Only the list opens actions, one person at a time;
-- 'on' shows boards and nothing more. The pilot workspace stays as it was.
--
-- This opens a door, never a permission: each action's own gate, the
-- workspace's switches and row-level security are still asked, as the caller
-- (beacon_create_pilot_gate, 20261220010000). Nobody can write entities.meta
-- under row-level security, so nobody can name themselves.
create or replace function public.beacon_create_pilot_for_me()
returns boolean language sql stable security definer set search_path = ''
as $$ select auth.uid() is not null and (exists (
  select 1 from public.beacon_create_pilot p where p.company_entity_id = public.active_company_id()
) or exists (
  select 1 from public.entities e
   where e.id = public.active_company_id()
     and jsonb_typeof(e.meta -> 'working_boards') = 'array'
     and e.meta -> 'working_boards' ? auth.uid()::text
)) $$;
revoke all on function public.beacon_create_pilot_for_me() from public, anon;
grant execute on function public.beacon_create_pilot_for_me() to authenticated;
