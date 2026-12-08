-- WHAT AN ASK SILO CONVERSATION HAS ALREADY FOUND IN A CONNECTED APP.
--
-- The page sends a conversation back as text only, so everything a connected
-- read returned is gone by the next message. Measured on production
-- 2026-12-07: a mailbox search found an invoice email; one message later
-- "forward that Dec 7 FedEx invoice to me" was answered "Which message ID
-- should I use? I don't have it captured from earlier in this conversation",
-- and the person typed a sixteen-character id by hand.
--
-- silo-chat now keeps, per person and per conversation, a short list of the
-- THINGS a connected read returned -- a label and the ids the app itself gave
-- -- and reads it back into the next request's prompt. This table is that
-- list and nothing else reads it.
--
-- WHOSE ROWS. Each row belongs to one person in one workspace and is visible
-- to nobody else: not a workspace admin, not a platform admin. It can hold an
-- email subject. The policies say user_id = auth.uid() AND the active
-- company, for every command, and there is no definer function over it.
--
-- WHAT A ROW CAN DO. It is read into its OWNER's prompt and nowhere else, as
-- one bounded line. A person who inserts rows by hand has told their own
-- chat something they could have typed into it; no card, approval or call is
-- decided by this table -- the runner still checks every write against the
-- connection, the allowlist and the app's own schema. The CHECKs bound what a
-- row can carry so the prompt cannot be grown from here.
--
-- Re-runnable: create if not exists, drop policy if exists.

create table if not exists public.silo_chat_found_items (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  conversation_id text not null,
  connection_label text,
  tool text,
  label text not null,
  ids jsonb not null,
  -- WHICH THING THIS IS: the app it came from, the tool that returned it,
  -- what it is called and the app's own ids -- not the ids alone. Two apps,
  -- or two kinds of record in one app, can each answer `{"id": "1"}`; keyed
  -- on the ids alone the second was silently dropped and "that second item"
  -- had nothing behind it (review, cycle 1). The tool is in it because one
  -- app's team and its board can share a name AND an id (review, cycle 2);
  -- the cost is that one thing read by two tools is listed twice.
  ids_digest text generated always as (
    md5(coalesce(connection_label, '') || chr(31) || coalesce(tool, '') || chr(31) || label || chr(31) || ids::text)
  ) stored,
  found_when text,
  position integer not null default 0,
  found_at timestamptz not null default now(),
  constraint silo_chat_found_items_conversation_check check (conversation_id ~ '^[A-Za-z0-9-]{8,64}$'),
  constraint silo_chat_found_items_label_check check (length(label) between 1 and 140 and label !~ '[\n\r]'),
  constraint silo_chat_found_items_ids_check check (jsonb_typeof(ids) = 'object' and length(ids::text) between 3 and 1200),
  constraint silo_chat_found_items_small_check check (
    coalesce(length(connection_label), 0) <= 80 and coalesce(length(tool), 0) <= 120
    and coalesce(length(found_when), 0) <= 32)
);

comment on table public.silo_chat_found_items is
  'Things an Ask SILO conversation already read from a connected app (label + the app''s own ids), kept per person per conversation so the next message can refer to them. Owner-only.';

create unique index if not exists silo_chat_found_items_once_idx
  on public.silo_chat_found_items (user_id, conversation_id, ids_digest);
create index if not exists silo_chat_found_items_recent_idx
  on public.silo_chat_found_items (user_id, conversation_id, found_at desc, position);

alter table public.silo_chat_found_items enable row level security;

revoke all on public.silo_chat_found_items from public, anon, authenticated;
grant select, insert, delete on public.silo_chat_found_items to authenticated;
grant all on public.silo_chat_found_items to service_role;

drop policy if exists silo_chat_found_items_select on public.silo_chat_found_items;
create policy silo_chat_found_items_select on public.silo_chat_found_items
  for select to authenticated
  using (user_id = auth.uid() and company_entity_id = public.active_company_id());

drop policy if exists silo_chat_found_items_insert on public.silo_chat_found_items;
create policy silo_chat_found_items_insert on public.silo_chat_found_items
  for insert to authenticated
  with check (user_id = auth.uid() and company_entity_id = public.active_company_id());

drop policy if exists silo_chat_found_items_delete on public.silo_chat_found_items;
create policy silo_chat_found_items_delete on public.silo_chat_found_items
  for delete to authenticated
  using (user_id = auth.uid() and company_entity_id = public.active_company_id());

select public.attach_stamp_company_entity_id_triggers();
