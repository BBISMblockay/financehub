-- A person's own canvas chats, so a conversation can be found again after a
-- reload, in another tab or on another device (Blake 2026-12-21: things
-- "disappear when refreshed or come back to chat"; "chat needs a button, new
-- chat etc.").
--
-- A chat holds only its questions and the request id of each answer. The
-- answer itself is already stored, as the person, in silo_chat_responses
-- (readable only by its author in the active company), so nothing here can
-- show anyone an answer they could not already read. Private to its author.

create table if not exists public.beacon_chats (
  id uuid primary key,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  turns jsonb not null default '[]'::jsonb check (
    case when jsonb_typeof(turns) = 'array'
      then jsonb_array_length(turns) <= 60 and octet_length(turns::text) <= 60000
      else false end
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create index if not exists beacon_chats_owner_updated
  on public.beacon_chats (company_entity_id, created_by, updated_at desc);

alter table public.beacon_chats enable row level security;
revoke all on public.beacon_chats from public, anon, authenticated;
grant select, insert on public.beacon_chats to authenticated;
grant update (title, turns, archived_at) on public.beacon_chats to authenticated;

drop policy if exists beacon_chats_read_own on public.beacon_chats;
create policy beacon_chats_read_own on public.beacon_chats for select to authenticated
  using (created_by = auth.uid() and company_entity_id = (select public.active_company_id()));
drop policy if exists beacon_chats_insert_own on public.beacon_chats;
create policy beacon_chats_insert_own on public.beacon_chats for insert to authenticated
  with check (created_by = auth.uid() and company_entity_id = (select public.active_company_id()));
drop policy if exists beacon_chats_update_own on public.beacon_chats;
create policy beacon_chats_update_own on public.beacon_chats for update to authenticated
  using (created_by = auth.uid() and company_entity_id = (select public.active_company_id()))
  with check (created_by = auth.uid() and company_entity_id = (select public.active_company_id()));

create or replace function public.beacon_chat_touch() returns trigger language plpgsql
set search_path = '' as $$
begin
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;
revoke all on function public.beacon_chat_touch() from public, anon, authenticated;
drop trigger if exists beacon_chat_touch on public.beacon_chats;
create trigger beacon_chat_touch before update on public.beacon_chats
  for each row execute function public.beacon_chat_touch();

select public.attach_stamp_company_entity_id_triggers();
