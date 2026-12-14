-- Today, live: what happens in SILO crosses the canvas as it happens.
--
-- Blake 2026-12-14: "as something happens in silo it comes across screen or
-- canvas. I don't just want a stale canvas all day".
--
-- ONE APPEND-ONLY TABLE, FED BY TRIGGERS ON THE TABLES SILO WATCHES.
--   silo_today_event_sources  which tables are watched, as DATA: the table,
--                             the business area it belongs to, and what to
--                             call one row and many. Adding a source is a row
--                             plus one call to silo_today_attach_event_triggers().
--   silo_today_events         one row per company per write statement on a
--                             watched table: which table, insert or update,
--                             how many rows, and whether a signed-in person
--                             or a sync made it. Published to Realtime; RLS
--                             scopes every read to the active company.
--
-- AN EVENT CARRIES NO CONTENT. No record name, no key, no amount, no person:
-- only the table, the count and the kind of writer. RLS today separates
-- companies, not departments, and a watched table may be narrower than its
-- company; an event that named a record would put that name in front of
-- everyone in the workspace. The page re-runs its own checks as the reader to
-- learn what changed, so the boundary stays RLS.
--
-- AN EVENT NEVER FAILS THE WRITE THAT CAUSED IT. These triggers sit on sync
-- tables (orders, stock) whose nightly runs must not break because of Today:
-- the trigger body swallows its own error and warns.
--
-- A NO-OP UPDATE IS NOT AN EVENT. Syncs upsert rows that did not change; an
-- update counts only rows whose content differs (bookkeeping stamps aside).
--
-- 20261214050000.

-- ---------------------------------------------------------------- sources
create table if not exists public.silo_today_event_sources (
  table_name text primary key,
  area_key text not null,
  noun text not null,
  nouns text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint silo_today_event_sources_table_shape check (table_name ~ '^[a-z][a-z0-9_]{1,62}$'),
  constraint silo_today_event_sources_area_len check (length(btrim(area_key)) between 2 and 40),
  constraint silo_today_event_sources_noun_len check (length(btrim(noun)) between 2 and 40 and length(btrim(nouns)) between 2 and 40)
);

comment on table public.silo_today_event_sources is
  'Tables whose writes Today shows live: table, business area (silo_board_areas.area_key), what to call one row and many. Written only by migration; attach triggers with silo_today_attach_event_triggers(). 20261214050000.';

alter table public.silo_today_event_sources enable row level security;
drop policy if exists silo_today_event_sources_select on public.silo_today_event_sources;
create policy silo_today_event_sources_select on public.silo_today_event_sources
  for select to authenticated using (active);
revoke all on table public.silo_today_event_sources from anon;
grant select on table public.silo_today_event_sources to authenticated;
revoke insert, update, delete on table public.silo_today_event_sources from authenticated;

insert into public.silo_today_event_sources (table_name, area_key, noun, nouns) values
  ('payment_requests',         'ap',         'payment request',  'payment requests'),
  ('po_headers',               'purchasing', 'purchase order',   'purchase orders'),
  ('launch_calendar',          'launches',   'launch',           'launches'),
  ('launch_product_readiness', 'launches',   'launch product',   'launch products'),
  ('shopify_orders',           'sales',      'order',            'orders'),
  ('inventory_on_hand',        'stock',      'stock row',        'stock rows'),
  ('products_master',          'cost',       'product',          'products'),
  ('redo_returns',             'returns',    'return',           'returns'),
  ('affiliate_attributions',   'affiliates', 'affiliate order',  'affiliate orders'),
  ('launch_tasks',             'team',       'task',             'tasks')
on conflict (table_name) do update
  set area_key = excluded.area_key, noun = excluded.noun, nouns = excluded.nouns, active = true;

-- ----------------------------------------------------------------- events
create table if not exists public.silo_today_events (
  id bigint generated always as identity primary key,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  table_name text not null,
  area_key text,
  op text not null,
  row_count integer not null,
  by_person boolean not null,
  created_at timestamptz not null default now(),
  constraint silo_today_events_op check (op in ('insert', 'update')),
  constraint silo_today_events_rows check (row_count > 0)
);

create index if not exists silo_today_events_company_at
  on public.silo_today_events (company_entity_id, created_at desc);

comment on table public.silo_today_events is
  'One row per company per write statement on a watched table (silo_today_event_sources): table, insert|update, how many rows changed, and whether a signed-in person or a sync wrote it. No record content by design. Written only by the trigger; published to Realtime; read scoped to the active company. Kept 3 days. 20261214050000.';

alter table public.silo_today_events enable row level security;
drop policy if exists silo_today_events_select on public.silo_today_events;
create policy silo_today_events_select on public.silo_today_events
  for select to authenticated
  using (company_entity_id = public.active_company_id());
revoke all on table public.silo_today_events from anon;
grant select on table public.silo_today_events to authenticated;
revoke insert, update, delete, truncate on table public.silo_today_events from authenticated;

-- ---------------------------------------------------------------- trigger
-- Statement level, with transition tables, so a sync writing 5,000 orders is
-- one event per company, not 5,000.
create or replace function public.silo_today_record_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area text;
  v_person boolean := auth.uid() is not null;
begin
  select s.area_key into v_area
    from public.silo_today_event_sources s
   where s.table_name = tg_table_name and s.active;
  if not found then
    return null;
  end if;
  begin
    if tg_op = 'INSERT' then
      insert into public.silo_today_events (company_entity_id, table_name, area_key, op, row_count, by_person)
      -- PL/pgSQL compiles this per table, so the column resolves on each;
      -- attach only puts it on tables that carry company_entity_id.
      select n.company_entity_id, tg_table_name, v_area, 'insert', count(*)::int, v_person
        from silo_today_new n
       where n.company_entity_id is not null
       group by 1;
    else
      -- Only rows whose content moved; the stamps a sync rewrites every run
      -- do not count as a change.
      insert into public.silo_today_events (company_entity_id, table_name, area_key, op, row_count, by_person)
      select (c.j ->> 'company_entity_id')::uuid, tg_table_name, v_area, 'update', count(*)::int, v_person
        from (
          select to_jsonb(x) - 'updated_at' - 'synced_at' - 'last_synced_at' - 'last_seen_at' as j from silo_today_new x
          except all
          select to_jsonb(y) - 'updated_at' - 'synced_at' - 'last_synced_at' - 'last_seen_at' from silo_today_old y
        ) c
       where c.j ->> 'company_entity_id' is not null
       group by 1;
    end if;
    -- Three days is enough for "since you last looked"; the table stays small.
    if random() < 0.02 then
      delete from public.silo_today_events where created_at < now() - interval '3 days';
    end if;
  exception when others then
    raise warning 'silo_today_record_event on %: %', tg_table_name, sqlerrm;
  end;
  return null;
end
$$;

comment on function public.silo_today_record_event() is
  'Statement trigger on every watched table: one silo_today_events row per company written, counting changed rows only on update. Never raises: an event must not fail the write that caused it. 20261214050000.';

revoke all on function public.silo_today_record_event() from public;
revoke all on function public.silo_today_record_event() from anon;
revoke all on function public.silo_today_record_event() from authenticated;

-- Attaches (or re-attaches) the two statement triggers to every active
-- source that exists here and carries company_entity_id. Not callable from a
-- browser; a migration calls it.
create or replace function public.silo_today_attach_event_triggers()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select s.table_name, s.active
      from public.silo_today_event_sources s
  loop
    if to_regclass('public.' || r.table_name) is null then
      continue;
    end if;
    execute format('drop trigger if exists silo_today_event_ins on public.%I', r.table_name);
    execute format('drop trigger if exists silo_today_event_upd on public.%I', r.table_name);
    if not r.active or not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.' || r.table_name)
         and a.attname = 'company_entity_id' and not a.attisdropped
    ) then
      continue;
    end if;
    execute format('create trigger silo_today_event_ins after insert on public.%I
                      referencing new table as silo_today_new
                      for each statement execute function public.silo_today_record_event()', r.table_name);
    execute format('create trigger silo_today_event_upd after update on public.%I
                      referencing old table as silo_today_old new table as silo_today_new
                      for each statement execute function public.silo_today_record_event()', r.table_name);
    n := n + 1;
  end loop;
  return n;
end
$$;

revoke all on function public.silo_today_attach_event_triggers() from public;
revoke all on function public.silo_today_attach_event_triggers() from anon;
revoke all on function public.silo_today_attach_event_triggers() from authenticated;

select public.silo_today_attach_event_triggers();

-- --------------------------------------------------------------- realtime
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'silo_today_events') then
    execute 'alter publication supabase_realtime add table public.silo_today_events';
  end if;
end
$$;

select public.attach_stamp_company_entity_id_triggers();
