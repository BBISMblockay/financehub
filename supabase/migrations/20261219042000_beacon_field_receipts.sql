-- Beacon tool-up (2026-12-19): a RECEIPT for every field a person changes in
-- a Beacon review (v2/beacon-reviewed-fields.mjs). Those saves were plain
-- PostgREST updates under the person's RLS and left nothing behind, so
-- "what did SILO change today" could not list them.
--
-- The receipt is written by beacon_record_field_receipt, SECURITY INVOKER: it
-- re-reads the record AS THE PERSON (so RLS decides whether they may see it)
-- and records it only if the record holds the value now. A receipt therefore
-- says what the record held after the save, read back, never what a browser
-- claimed. Nobody writes the table directly.

create table if not exists public.beacon_field_receipts (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  actor_id uuid not null,
  operation text not null check (operation ~ '^[a-z][a-z0-9_]{1,79}$'),
  target_table text not null check (target_table ~ '^[a-z_][a-z0-9_]{0,62}$'),
  target_id uuid not null,
  field text not null check (field ~ '^[a-z_][a-z0-9_]{0,62}$'),
  record_name text check (length(record_name) <= 150),
  was text check (length(was) <= 5000),
  becomes text check (length(becomes) <= 5000),
  created_at timestamptz not null default now()
);
create index if not exists beacon_field_receipts_company_time on public.beacon_field_receipts (company_entity_id, created_at desc);
alter table public.beacon_field_receipts enable row level security;
revoke all on public.beacon_field_receipts from public, anon, authenticated;
grant select on public.beacon_field_receipts to authenticated;
grant insert (company_entity_id, actor_id, operation, target_table, target_id, field, record_name, was, becomes)
  on public.beacon_field_receipts to authenticated;
drop policy if exists beacon_field_receipts_read on public.beacon_field_receipts;
create policy beacon_field_receipts_read on public.beacon_field_receipts
  for select to authenticated using (company_entity_id = public.active_company_id());
drop policy if exists beacon_field_receipts_own_insert on public.beacon_field_receipts;
create policy beacon_field_receipts_own_insert on public.beacon_field_receipts
  for insert to authenticated
  with check (actor_id = auth.uid() and company_entity_id = public.active_company_id());

-- The check is a BEFORE INSERT trigger, not only the RPC, so a direct insert
-- (the person holds INSERT for RLS to judge) carries the same guarantee: the
-- record is readable by this person in this workspace and holds `becomes` now.
-- Trigger functions run as the inserting user, so RLS decides the read-back.
create or replace function public.beacon_field_receipt_check()
returns trigger
language plpgsql security invoker set search_path = public
as $$
declare
  v_found boolean := false;
  v_now text;
begin
  new.actor_id := auth.uid();
  new.created_at := now();
  if new.actor_id is null or new.company_entity_id is distinct from public.active_company_id() then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if new.field in ('id', 'company_entity_id', 'created_at', 'created_by')
     or not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = new.target_table and c.column_name = new.field)
     or not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = new.target_table and c.column_name = 'company_entity_id') then
    raise exception 'That is not a field SILO records' using errcode = '22023';
  end if;
  execute format('select true, %I::text from public.%I where id = $1 and company_entity_id = $2', new.field, new.target_table)
    into v_found, v_now using new.target_id, new.company_entity_id;
  if v_found is not true then
    raise exception 'That record is not readable in this workspace' using errcode = '42501';
  end if;
  if v_now is distinct from new.becomes then
    raise exception 'The record does not hold the saved value' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.beacon_field_receipt_check() from public, anon, authenticated;
-- zz_ so it fires after the company stamp trigger fills company_entity_id.
drop trigger if exists zz_beacon_field_receipt_check on public.beacon_field_receipts;
create trigger zz_beacon_field_receipt_check before insert on public.beacon_field_receipts
  for each row execute function public.beacon_field_receipt_check();
revoke update, delete, truncate on public.beacon_field_receipts from public, anon, authenticated;

create or replace function public.beacon_record_field_receipt(
  p_operation text, p_table text, p_id uuid, p_field text, p_name text, p_was text, p_becomes text
) returns uuid
language plpgsql security invoker set search_path = public
as $$
declare v_id uuid;
begin
  insert into public.beacon_field_receipts (company_entity_id, actor_id, operation, target_table, target_id, field, record_name, was, becomes)
  values (public.active_company_id(), auth.uid(), p_operation, p_table, p_id, p_field, left(p_name, 150), left(p_was, 5000), left(p_becomes, 5000))
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.beacon_record_field_receipt(text, text, uuid, text, text, text, text) from public, anon;
grant execute on function public.beacon_record_field_receipt(text, text, uuid, text, text, text, text) to authenticated;

select public.attach_stamp_company_entity_id_triggers();
