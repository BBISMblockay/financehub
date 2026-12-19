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

-- One action, for a SILO save that runs in the browser (the canvas PO arrival
-- and launch archive reviews): checked again right before it saves, so a review
-- opened before a switch was added cannot save after it (review of #1870).
create or replace function public.silo_operation_on_for_me(p_capability text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select auth.uid() is not null and public.active_company_id() is not null
     and not public.silo_operation_switched_off(auth.uid(), public.active_company_id(), p_capability)
$fn$;
revoke all on function public.silo_operation_on_for_me(text) from public, anon;
grant execute on function public.silo_operation_on_for_me(text) to authenticated;

-- Connected apps (MCP): every write a connection makes is counted in
-- silo_api_writes in the same transaction, so refusing that row refuses the
-- write. The kind names the action; the grant's person and workspace decide.
create or replace function public.silo_api_write_switch_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_cap text := case new.kind
    when 'po_status' then 'set_po_status'
    when 'task' then 'create_silo_task'
    when 'outreach_claim' then 'send_affiliate_outreach'
    when 'code_created' then 'make_discount_code'
    when 'shipment_receipt' then 'draft_shipment_receipt'
    when 'po_email_claim' then 'send_po_email'
  end;
begin
  if v_cap is not null and public.silo_operation_switched_off(new.user_id, new.company_entity_id, v_cap) then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  return new;
end
$fn$;
revoke all on function public.silo_api_write_switch_check() from public, anon, authenticated;
drop trigger if exists silo_api_write_switch_check on public.silo_api_writes;
create trigger silo_api_write_switch_check
  before insert on public.silo_api_writes
  for each row execute function public.silo_api_write_switch_check();

-- The canvas's own saves check the switch IN the transaction that writes
-- (review of #1870, cycle 2), so a switch added after a review opened still
-- holds. Page editing on PO Builder / Launch Calendar is not touched.

-- PO drafts: every canvas draft (beacon_save_catalog_po_draft and
-- beacon_save_po_draft_lines) records its request here in the same
-- transaction as the PO, so refusing this row refuses the draft.
create or replace function public.beacon_po_request_switch_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if public.silo_operation_switched_off(new.actor_id, new.company_entity_id, 'draft_po') then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  return new;
end
$fn$;
revoke all on function public.beacon_po_request_switch_check() from public, anon, authenticated;
drop trigger if exists beacon_po_request_switch_check on public.beacon_catalog_po_requests;
create trigger beacon_po_request_switch_check
  before insert on public.beacon_catalog_po_requests
  for each row execute function public.beacon_po_request_switch_check();

-- PO arrival date (v2/beacon-po-arrival.js): compare-and-set on the reviewed
-- date, as the person (INVOKER, so their RLS decides), only while it is on.
create or replace function public.beacon_save_po_arrival(p_po uuid, p_from date, p_to date)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_row jsonb;
begin
  if auth.uid() is null or public.active_company_id() is null then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('set_po_arrival') then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  if not coalesce(public.po_builder_can_write(), false) then
    raise exception 'Purchasing access in this company is required' using errcode = '42501';
  end if;
  if p_po is null or p_to is null or p_to is not distinct from p_from then
    raise exception 'Review a different valid arrival date for the selected PO' using errcode = '22023';
  end if;
  update public.po_headers h set expected_arrival_date = p_to
   where h.id = p_po and h.company_entity_id = public.active_company_id()
     and h.expected_arrival_date is not distinct from p_from
  returning jsonb_build_object('id', h.id, 'po_name', h.po_name, 'expected_arrival_date', h.expected_arrival_date) into v_row;
  return v_row;
end
$fn$;
revoke all on function public.beacon_save_po_arrival(uuid, date, date) from public, anon;
grant execute on function public.beacon_save_po_arrival(uuid, date, date) to authenticated;

-- Launch archive / restore (v2/beacon-launch-archive.mjs): the same exact
-- compare-and-set on every reviewed column, as the person, only while on.
create or replace function public.beacon_save_launch_archive(
  p_launch uuid, p_archive boolean, p_at timestamptz,
  p_title text, p_launch_date date, p_status text, p_archived_at timestamptz)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_row jsonb;
begin
  if auth.uid() is null or public.active_company_id() is null then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('archive_launch') then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  if p_launch is null or p_archive is null or (p_archive and p_at is null) then
    raise exception 'Review an exact launch and choose a different archive state' using errcode = '22023';
  end if;
  update public.launch_calendar l set archived_at = case when p_archive then p_at end
   where l.id = p_launch and l.company_entity_id = public.active_company_id()
     and l.title is not distinct from p_title and l.launch_date is not distinct from p_launch_date
     and l.status is not distinct from p_status and l.archived_at is not distinct from p_archived_at
  returning jsonb_build_object('id', l.id, 'company_entity_id', l.company_entity_id, 'title', l.title,
    'launch_date', l.launch_date, 'status', l.status, 'archived_at', l.archived_at, 'archived_by', l.archived_by) into v_row;
  return v_row;
end
$fn$;
revoke all on function public.beacon_save_launch_archive(uuid, boolean, timestamptz, text, date, text, timestamptz) from public, anon;
grant execute on function public.beacon_save_launch_archive(uuid, boolean, timestamptz, text, date, text, timestamptz) to authenticated;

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
