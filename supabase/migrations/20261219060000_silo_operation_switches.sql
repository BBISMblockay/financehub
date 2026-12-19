-- 20261219060000 -- turn a SILO action off, per workspace, by role or department.
--
-- Blake 2026-12-19: "Fix all dead ends knowing we may need to turn off by role
-- department etc." Every action SILO can offer is a row of
-- silo_action_capabilities. A SWITCH is workspace data that turns actions OFF
-- for the people it matches; it never turns anything on. Each column left
-- blank matches everyone:
--
--   capability  one action               (null = every action...)
--   suite       every action in an area  (...or every action of this area)
--   membership_role  owner_admin | admin | member | viewer, in THIS workspace
--   department  the person's department (profiles.department, case ignored)
--
-- Where it holds, by construction, not by wording:
--   * silo_operation_catalog() marks it not allowed, so SILO never offers it
--     (skills list, review tools, record card, MCP list);
--   * a card for it cannot be raised or approved (BEFORE trigger on
--     silo_action_requests: every card, runner and background path writes one);
--   * a canvas field save for it cannot keep its receipt, which rolls the save
--     back (BEFORE trigger on beacon_field_receipts, same transaction).
-- Who may set one: an owner_admin of the active workspace. Idempotent.

create table if not exists public.silo_operation_switches (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  capability text references public.silo_action_capabilities(capability) on delete cascade,
  suite text check (suite is null or length(suite) between 1 and 80),
  membership_role text check (membership_role is null or membership_role in ('owner_admin', 'admin', 'member', 'viewer')),
  department text check (department is null or length(btrim(department)) between 1 and 120),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index if not exists silo_operation_switches_one
  on public.silo_operation_switches (company_entity_id, coalesce(capability, ''), coalesce(suite, ''),
    coalesce(membership_role, ''), coalesce(lower(btrim(department)), ''));

alter table public.silo_operation_switches enable row level security;
revoke all on public.silo_operation_switches from public, anon, authenticated;
grant select, insert, delete on public.silo_operation_switches to authenticated;

drop policy if exists silo_operation_switches_read on public.silo_operation_switches;
create policy silo_operation_switches_read on public.silo_operation_switches
  for select to authenticated using (company_entity_id = public.active_company_id());
drop policy if exists silo_operation_switches_add on public.silo_operation_switches;
create policy silo_operation_switches_add on public.silo_operation_switches
  for insert to authenticated
  with check (company_entity_id = public.active_company_id() and public.is_owner_admin_of_active_company());
drop policy if exists silo_operation_switches_remove on public.silo_operation_switches;
create policy silo_operation_switches_remove on public.silo_operation_switches
  for delete to authenticated
  using (company_entity_id = public.active_company_id() and public.is_owner_admin_of_active_company());

-- Is this action off for this person in this workspace? Internal: callable by
-- the triggers below (definer) and nobody else, so no one can ask about
-- another person.
create or replace function public.silo_operation_switched_off(p_user uuid, p_company uuid, p_capability text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select p_user is not null and p_company is not null and exists (
    select 1
      from public.silo_operation_switches s
      left join public.silo_action_capabilities c on c.capability = p_capability
     where s.company_entity_id = p_company
       and (s.capability is null or s.capability = p_capability)
       and (s.suite is null or s.suite = c.suite)
       and (s.membership_role is null or s.membership_role = (
             select m.role::text from public.entity_memberships m
              where m.entity_id = p_company and m.user_id = p_user limit 1))
       and (s.department is null or lower(btrim(s.department)) = (
             select lower(btrim(p.department)) from public.profiles p where p.id = p_user)))
$fn$;
revoke all on function public.silo_operation_switched_off(uuid, uuid, text) from public, anon, authenticated;

-- The caller's own: every action off for them in the active workspace. The
-- catalog reads this once per call.
create or replace function public.silo_operation_off_for_me()
returns setof text
language sql
stable
security definer
set search_path = ''
as $fn$
  select c.capability from public.silo_action_capabilities c
   where public.silo_operation_switched_off(auth.uid(), public.active_company_id(), c.capability)
$fn$;
revoke all on function public.silo_operation_off_for_me() from public, anon;
grant execute on function public.silo_operation_off_for_me() to authenticated;

-- Cards: none raised, none approved, for an action that is off for that person.
create or replace function public.silo_action_request_switch_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if tg_op = 'INSERT' then
    if public.silo_operation_switched_off(new.requested_by, new.company_entity_id, new.capability) then
      raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
    end if;
  elsif new.status = 'approved' and old.status is distinct from 'approved' then
    if public.silo_operation_switched_off(coalesce(new.approved_by, auth.uid(), new.requested_by), new.company_entity_id, new.capability) then
      raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
    end if;
  end if;
  return new;
end
$fn$;
revoke all on function public.silo_action_request_switch_check() from public, anon, authenticated;
drop trigger if exists silo_action_request_switch_check on public.silo_action_requests;
create trigger silo_action_request_switch_check
  before insert or update of status on public.silo_action_requests
  for each row execute function public.silo_action_request_switch_check();

-- Canvas field saves: the receipt is written in the save's own transaction, so
-- refusing it refuses the save.
create or replace function public.beacon_field_receipt_switch_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if public.silo_operation_switched_off(coalesce(auth.uid(), new.actor_id), new.company_entity_id, 'field_' || new.operation) then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  return new;
end
$fn$;
revoke all on function public.beacon_field_receipt_switch_check() from public, anon, authenticated;
drop trigger if exists zz_beacon_field_receipt_switch_check on public.beacon_field_receipts;
create trigger zz_beacon_field_receipt_switch_check
  before insert on public.beacon_field_receipts
  for each row execute function public.beacon_field_receipt_switch_check();

select public.attach_stamp_company_entity_id_triggers();
