-- 20261217040000_silo_today_background.sql
--
-- Proactive Today, checkpoint 1: SILO investigates a change while Today is
-- closed and has the evidence (and, where SILO has a real action for it, the
-- move) waiting when the person opens Today.
--
-- WHO THE WORK RUNS AS. A person turns it on for themselves, in one workspace,
-- for at most 30 days (silo_delegate_grants). The grant names the declared read
-- tools it covers. Nothing here stores a session or a token. The background
-- runner holds the scheduler key and the service role, but it never READS with
-- them: silo_delegate_read() checks the grant is still live, then drops to
-- `authenticated` with the grant owner's identity and the grant's workspace for
-- the one declared SELECT, so row-level security judges every row exactly as it
-- would for that person in that workspace. No generic SQL: the model chooses a
-- tool key from the grant's list, and the record is the event's own.
--
-- WHAT A CHANGE IS. A declared source (silo_bg_sources, data) names a table and
-- the columns whose values make a fact. A row trigger digests those values. The
-- same digest again (a replay, a sync rewriting the same values) is the same
-- event and does nothing; a different digest is a changed fact: a new event,
-- and anything prepared for the old one is superseded at once.
--
-- WHAT IS SHOWN. silo_bg_work rows are readable only by their owner, in that
-- workspace, while the grant is live: stopping the grant hides them the same
-- moment. A move is offered only when it names an active SILO capability for
-- that record and the owner holds the authority for it today. Approving it
-- goes through the existing card path (checkpoint 2); nothing here writes
-- outside SILO or changes a business record.

-- ── 1. Grants ───────────────────────────────────────────────────────────
create table if not exists public.silo_delegate_grants (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  user_id           uuid not null,
  purpose           text not null default 'today_background' check (purpose in ('today_background')),
  tools             text[] not null,
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null,
  revoked_at        timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '31 days'),
  check (cardinality(tools) between 1 and 40)
);
create unique index if not exists silo_delegate_grants_one_live
  on public.silo_delegate_grants (company_entity_id, user_id, purpose) where revoked_at is null;
alter table public.silo_delegate_grants enable row level security;
drop policy if exists silo_delegate_grants_own on public.silo_delegate_grants;
create policy silo_delegate_grants_own on public.silo_delegate_grants
  for select to authenticated
  using (user_id = (select auth.uid()) and company_entity_id = (select public.active_company_id()));
revoke insert, update, delete on public.silo_delegate_grants from anon, authenticated;
grant select on public.silo_delegate_grants to authenticated;
comment on table public.silo_delegate_grants is
  'A person''s own permission for SILO to read, as them, in one workspace, while they are away: which declared read tools, until when. Revocable at any moment; checked live on every read and every display. Written only through silo_delegate_grant_start/stop. 20261217040000.';

-- Live = not stopped, not expired, and the person is still an active member of
-- that workspace. Asked at every read, every display and every claim.
create or replace function public.silo_delegate_grant_live(p_grant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.silo_delegate_grants g
     where g.id = p_grant and g.revoked_at is null and g.expires_at > now()
       and exists (select 1 from public.entity_memberships m
                    where m.entity_id = g.company_entity_id and m.user_id = g.user_id)
       and coalesce((select p.is_active from public.profiles p where p.id = g.user_id), false))
$$;
revoke all on function public.silo_delegate_grant_live(uuid) from public, anon;
grant execute on function public.silo_delegate_grant_live(uuid) to authenticated, service_role;

-- ── 2. Declared read tools ──────────────────────────────────────────────
-- A tool is one SELECT with {{company}} and {{record}} placeholders, filled
-- with quoted literals. Shipped rows have no company; a workspace row with the
-- same key overrides one. The model only ever names a key.
create table if not exists public.silo_delegate_tools (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id) on delete cascade,
  tool_key          text not null check (tool_key ~ '^[a-z][a-z0-9_]{2,40}$'),
  record_kind       text not null check (record_kind ~ '^[a-z][a-z0-9_]{1,30}$'),
  label             text not null check (length(label) between 3 and 80),
  description       text not null check (length(description) between 10 and 400),
  sql               text not null check (sql ~* '^\s*(select|with)\s' and sql like '%{{company}}%' and sql like '%{{record}}%' and sql !~ ';'),
  active            boolean not null default true,
  created_at        timestamptz not null default now()
);
create unique index if not exists silo_delegate_tools_key
  on public.silo_delegate_tools (coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid), tool_key);
alter table public.silo_delegate_tools enable row level security;
drop policy if exists silo_delegate_tools_read on public.silo_delegate_tools;
create policy silo_delegate_tools_read on public.silo_delegate_tools
  for select to authenticated
  using (company_entity_id is null or company_entity_id = (select public.active_company_id()));
revoke insert, update, delete on public.silo_delegate_tools from anon, authenticated;
grant select on public.silo_delegate_tools to authenticated;
comment on table public.silo_delegate_tools is
  'Declared read tools SILO may run while a person is away: one SELECT each, over {{company}} and {{record}} only, run as that person under RLS by silo_delegate_read(). No company = shipped; a workspace row overrides by key. 20261217040000.';

-- The tools that apply to a workspace: its own row for a key, else the shipped one.
create or replace function public.silo_delegate_tools_for(p_company uuid)
returns setof public.silo_delegate_tools
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct on (t.tool_key) t.*
    from public.silo_delegate_tools t
   where t.active and (t.company_entity_id is null or t.company_entity_id = p_company)
   order by t.tool_key, (t.company_entity_id is null)
$$;
revoke all on function public.silo_delegate_tools_for(uuid) from public, anon, authenticated;
grant execute on function public.silo_delegate_tools_for(uuid) to service_role;

insert into public.silo_delegate_tools (company_entity_id, tool_key, record_kind, label, description, sql) values
 (null, 'po_detail', 'po', 'The purchase order',
  'The PO itself: its step, vendor, order, ship and arrival dates, days past its ship date, line count, units and cost.',
  $q$select h.po_name, h.status, f.factory_name as vendor, h.order_date, h.req_ship_date, h.expected_arrival_date,
       case when h.req_ship_date < current_date then current_date - h.req_ship_date end as days_past_ship_date,
       count(l.id) as lines, sum(l.qty) as units, sum(l.qty * l.unit_cost) as cost,
       count(l.id) filter (where l.unit_cost is null) as lines_without_cost
  from public.po_headers h
  left join public.factories f on f.id = h.factory_id
  left join public.po_lines l on l.po_header_id = h.id
 where h.company_entity_id = {{company}} and h.id = {{record}}
 group by h.id, f.factory_name$q$),
 (null, 'po_vendor_record', 'po', 'The vendor''s other open POs',
  'Every other open PO with the same vendor: its step, ship date and whether it is past that date.',
  $q$select o.po_name, o.status, o.req_ship_date, o.expected_arrival_date,
       (o.req_ship_date < current_date) as past_ship_date
  from public.po_headers h
  join public.po_headers o on o.factory_id = h.factory_id and o.company_entity_id = h.company_entity_id and o.id <> h.id
 where h.company_entity_id = {{company}} and h.id = {{record}}
   and coalesce(o.status, '') not in ('Received', 'Closed', 'Cancelled')
 order by o.req_ship_date nulls last
 limit 25$q$),
 (null, 'po_launches', 'po', 'Launches this PO feeds',
  'Launches linked to this PO (by link or by PO number): title, date, step and days until launch.',
  $q$select c.title, c.launch_date, c.status, c.launch_date - current_date as days_to_launch
  from public.po_headers h
  join public.launch_calendar c on c.company_entity_id = h.company_entity_id
   and (c.linked_po_id = h.id or (c.po_number is not null and c.po_number = h.po_name))
 where h.company_entity_id = {{company}} and h.id = {{record}} and c.archived_at is null
 order by c.launch_date
 limit 10$q$),
 (null, 'task_detail', 'task', 'The task and its launch',
  'The task itself: title, step, due date, days overdue, who has it, and the launch it belongs to with that launch''s date.',
  $q$select t.task_title, t.status, t.due_date,
       case when t.due_date < current_date and t.completed_at is null then current_date - t.due_date end as days_overdue,
       t.assigned_to_name, c.title as launch, c.launch_date, c.status as launch_status
  from public.launch_tasks t
  left join public.launch_calendar c on c.id = t.launch_id
 where t.company_entity_id = {{company}} and t.id = {{record}}$q$),
 (null, 'task_launch_open', 'task', 'Other open tasks on that launch',
  'The other tasks on the same launch that are not done: title, step, due date and who has it.',
  $q$select o.task_title, o.status, o.due_date, o.assigned_to_name, (o.due_date < current_date) as overdue
  from public.launch_tasks t
  join public.launch_tasks o on o.launch_id = t.launch_id and o.company_entity_id = t.company_entity_id and o.id <> t.id
 where t.company_entity_id = {{company}} and t.id = {{record}} and o.completed_at is null
 order by o.due_date nulls last
 limit 25$q$),
 (null, 'task_launch_pos', 'task', 'POs behind that launch',
  'The POs the task''s launch depends on: name, step, ship and arrival dates, and whether arrival lands after the launch.',
  $q$select h.po_name, h.status, h.req_ship_date, h.expected_arrival_date, c.launch_date,
       (h.expected_arrival_date > c.launch_date) as arrives_after_launch
  from public.launch_tasks t
  join public.launch_calendar c on c.id = t.launch_id
  join public.po_headers h on h.company_entity_id = c.company_entity_id
   and (h.id = c.linked_po_id or (c.po_number is not null and h.po_name = c.po_number))
 where t.company_entity_id = {{company}} and t.id = {{record}}
 limit 10$q$)
on conflict do nothing;

-- ── 3. Turning it on and off (the person, for themselves) ───────────────
create or replace function public.silo_delegate_grant_start(p_days integer default 14)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me uuid := auth.uid();
  v_co uuid := public.active_company_id();
  v_tools text[];
  v_row public.silo_delegate_grants;
begin
  if v_me is null or v_co is null
     or not exists (select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = v_me) then
    raise exception 'No active workspace' using errcode = '42501';
  end if;
  select array_agg(t.tool_key order by t.tool_key) into v_tools from public.silo_delegate_tools_for(v_co) t;
  if v_tools is null then raise exception 'Nothing to read' using errcode = '22023'; end if;
  update public.silo_delegate_grants set revoked_at = now()
   where company_entity_id = v_co and user_id = v_me and purpose = 'today_background' and revoked_at is null;
  insert into public.silo_delegate_grants (company_entity_id, user_id, tools, expires_at)
  values (v_co, v_me, v_tools, now() + make_interval(days => greatest(1, least(coalesce(p_days, 14), 30))))
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'expires_at', v_row.expires_at, 'tools', to_jsonb(v_row.tools));
end $$;
revoke all on function public.silo_delegate_grant_start(integer) from public, anon;
grant execute on function public.silo_delegate_grant_start(integer) to authenticated;

create or replace function public.silo_delegate_grant_stop()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_n integer;
begin
  update public.silo_delegate_grants set revoked_at = now()
   where company_entity_id = public.active_company_id() and user_id = auth.uid()
     and purpose = 'today_background' and revoked_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.silo_delegate_grant_stop() from public, anon;
grant execute on function public.silo_delegate_grant_stop() to authenticated;

-- ── 4. The workspace a delegated read is in ─────────────────────────────
-- The first-party and integration branches are 20261020030000's body,
-- verbatim. The new branch answers only inside silo_delegate_read(), which is
-- the one place that sets a `silo_delegate` claim (chat_run_readonly_query
-- refuses set_config, so a query cannot), and only for a live grant of the
-- same person -- so even a forged claim names nothing beyond a workspace the
-- person already belongs to. NULL otherwise: every policy then sees nothing.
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
    else (select p.active_company_id from public.profiles p where p.id = auth.uid())
  end
$$;
comment on function public.active_company_id() is
  'The company this request is scoped to. First-party: profiles.active_company_id (set by set_active_company()). Integration (token carries client_id): the company recorded on its live grant, and NULL if the grant is missing, revoked, expired or bound to another session -- never a fallback to profiles. Delegated read (claim silo_delegate, set only inside silo_delegate_read): the live grant''s workspace for the same person, else NULL. 20261020030000, delegate branch 20261217040000.';

-- ── 5. Declared sources and events ──────────────────────────────────────
create table if not exists public.silo_bg_sources (
  source_key  text primary key check (source_key ~ '^[a-z][a-z0-9_]{1,30}$'),
  table_name  text not null unique,
  record_kind text not null,
  area_key    text not null,
  label       text not null,
  watched     text[] not null check (cardinality(watched) between 1 and 12),
  open_href   text check (open_href is null or open_href ~ '^/v2/[a-z0-9-]+\.html(\?[a-z_]+=\{\{id\}\})?$'),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
alter table public.silo_bg_sources enable row level security;
drop policy if exists silo_bg_sources_read on public.silo_bg_sources;
create policy silo_bg_sources_read on public.silo_bg_sources for select to authenticated using (true);
revoke insert, update, delete on public.silo_bg_sources from anon, authenticated;
grant select on public.silo_bg_sources to authenticated;
comment on table public.silo_bg_sources is
  'Tables whose changes SILO looks into while people are away: the columns whose values make the fact (watched). Data, not code. 20261217040000.';

insert into public.silo_bg_sources (source_key, table_name, record_kind, area_key, label, watched, open_href) values
 ('po', 'po_headers', 'po', 'purchasing', 'Purchase order', array['status', 'req_ship_date', 'expected_arrival_date', 'factory_id'], '/v2/po-builder.html?po_id={{id}}'),
 ('task', 'launch_tasks', 'task', 'launches', 'Task', array['status', 'due_date', 'assigned_to_user_id', 'task_title', 'completed_at'], '/v2/tasks.html?task={{id}}')
on conflict (source_key) do nothing;

create table if not exists public.silo_bg_events (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  source_key        text not null references public.silo_bg_sources(source_key),
  record_id         uuid not null,
  digest            text not null check (digest ~ '^[0-9a-f]{16}$'),
  status            text not null default 'new' check (status in ('new', 'claimed', 'done', 'superseded', 'failed')),
  claims            integer not null default 0,
  claimed_at        timestamptz,
  -- The live grants this claim took, so a slot counts once per person while
  -- the look runs, not only once it is stored.
  claimed_for       uuid[] not null default '{}',
  -- Order of occurrence on the record. The same values may come back later
  -- (A, then B, then A again): that is a new occurrence, not a replay.
  seq               bigint generated always as identity,
  created_at        timestamptz not null default now()
);
create index if not exists silo_bg_events_open on public.silo_bg_events (status, created_at) where status in ('new', 'claimed');
create index if not exists silo_bg_events_record on public.silo_bg_events (company_entity_id, source_key, record_id, seq desc);
alter table public.silo_bg_events enable row level security;
revoke all on public.silo_bg_events from anon, authenticated;
comment on table public.silo_bg_events is
  'One row per occurrence of a fact on a declared source: (record, digest of its watched values, seq). The record''s latest digest again is a replay and does nothing; any other digest, including one seen before, is a new occurrence that supersedes everything open for that record. Runner-only. 20261217040000.';

create table if not exists public.silo_bg_work (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  user_id           uuid not null,
  grant_id          uuid not null references public.silo_delegate_grants(id) on delete cascade,
  event_id          uuid not null references public.silo_bg_events(id) on delete cascade,
  source_key        text not null,
  record_id         uuid not null,
  status            text not null check (status in ('ready', 'quiet', 'superseded')),
  headline          text not null check (length(headline) between 1 and 300),
  answer            text check (length(answer) <= 2000),
  evidence          jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  action            jsonb,
  created_at        timestamptz not null default now(),
  superseded_at     timestamptz,
  unique (grant_id, event_id)
);
create index if not exists silo_bg_work_reader on public.silo_bg_work (user_id, company_entity_id, created_at desc);
alter table public.silo_bg_work enable row level security;
drop policy if exists silo_bg_work_own on public.silo_bg_work;
create policy silo_bg_work_own on public.silo_bg_work
  for select to authenticated
  using (user_id = (select auth.uid())
         and company_entity_id = (select public.active_company_id())
         and public.silo_delegate_grant_live(grant_id));
revoke insert, update, delete on public.silo_bg_work from anon, authenticated;
grant select on public.silo_bg_work to authenticated;
comment on table public.silo_bg_work is
  'What SILO prepared for one person about one changed fact: headline, the evidence it read (tool, label, rows), and at most one move naming a real SILO capability. Shown only to that person, in that workspace, while their grant is live. 20261217040000.';

-- The capture trigger. Never fails the write it watches.
create or replace function public.silo_bg_capture()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_src public.silo_bg_sources;
  v_new jsonb := to_jsonb(new);
  v_co uuid;
  v_digest text;
  v_old text;
  v_last text;
  v_id uuid;
  v_rec uuid;
begin
  begin
    select * into v_src from public.silo_bg_sources s where s.table_name = tg_table_name and s.active;
    if not found then return null; end if;
    v_co := nullif(v_new ->> 'company_entity_id', '')::uuid;
    if v_co is null then return null; end if;
    if not exists (select 1 from public.silo_delegate_grants g
                    where g.company_entity_id = v_co and g.revoked_at is null and g.expires_at > now()) then
      return null;
    end if;
    select left(md5(coalesce(jsonb_object_agg(k, v_new -> k), '{}'::jsonb)::text), 16) into v_digest
      from unnest(v_src.watched) k;
    if tg_op = 'UPDATE' then
      select left(md5(coalesce(jsonb_object_agg(k, to_jsonb(old) -> k), '{}'::jsonb)::text), 16) into v_old
        from unnest(v_src.watched) k;
      if v_old = v_digest then return null; end if;
    end if;
    v_rec := (v_new ->> 'id')::uuid;
    -- One writer per record at a time, so two saves of one record cannot both
    -- read the same "latest" and both insert.
    perform pg_advisory_xact_lock(hashtextextended('silo_bg_capture:' || v_co || ':' || v_src.source_key || ':' || v_rec, 0));
    select e.digest into v_last from public.silo_bg_events e
     where e.company_entity_id = v_co and e.source_key = v_src.source_key and e.record_id = v_rec
     order by e.seq desc limit 1;
    -- A replay of what the record already says: nothing new.
    if v_last is not distinct from v_digest then return null; end if;
    insert into public.silo_bg_events (company_entity_id, source_key, record_id, digest)
    values (v_co, v_src.source_key, v_rec, v_digest)
    returning id into v_id;
    update public.silo_bg_events e set status = 'superseded'
     where e.company_entity_id = v_co and e.source_key = v_src.source_key
       and e.record_id = v_rec and e.id <> v_id and e.status in ('new', 'claimed', 'failed');
    update public.silo_bg_work w set status = 'superseded', superseded_at = now()
     where w.company_entity_id = v_co and w.source_key = v_src.source_key
       and w.record_id = v_rec and w.status <> 'superseded';
  exception when others then
    raise warning 'silo_bg_capture on %: %', tg_table_name, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.silo_bg_capture() from public, anon, authenticated;

create or replace function public.silo_bg_attach_triggers()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r record;
begin
  for r in select s.table_name from public.silo_bg_sources s where s.active and to_regclass('public.' || quote_ident(s.table_name)) is not null loop
    execute format('drop trigger if exists silo_bg_capture_ins on public.%I', r.table_name);
    execute format('drop trigger if exists silo_bg_capture_upd on public.%I', r.table_name);
    execute format('create trigger silo_bg_capture_ins after insert on public.%I for each row execute function public.silo_bg_capture()', r.table_name);
    execute format('create trigger silo_bg_capture_upd after update on public.%I for each row execute function public.silo_bg_capture()', r.table_name);
  end loop;
end $$;
revoke all on function public.silo_bg_attach_triggers() from public, anon, authenticated;
select public.silo_bg_attach_triggers();

-- ── 6. The runner's three calls (service role only) ─────────────────────
-- What a workspace has left today: its cap (entities.meta.today_background_per_day,
-- default 20, 0..200) less what was stored today and less every person a claim
-- still running has taken. One slot is one person's prepared item.
create or replace function public.silo_bg_budget_left(p_company uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select greatest(0, least(coalesce((select nullif(x.meta ->> 'today_background_per_day', '')::int
                                       from public.entities x where x.id = p_company), 20), 200))
       - (select count(*)::int from public.silo_bg_work w
           where w.company_entity_id = p_company
             and (w.created_at at time zone public.silo_company_timezone(p_company))::date
               = (now() at time zone public.silo_company_timezone(p_company))::date)
       - (select count(*)::int from public.silo_bg_events e, unnest(e.claimed_for) as cf(grant_id)
           where e.company_entity_id = p_company and e.status = 'claimed'
             and e.claimed_at >= now() - interval '15 minutes'
             and not exists (select 1 from public.silo_bg_work w where w.grant_id = cf.grant_id and w.event_id = e.id)
             and public.silo_delegate_grant_live(cf.grant_id))
$$;
revoke all on function public.silo_bg_budget_left(uuid) from public, anon, authenticated;
grant execute on function public.silo_bg_budget_left(uuid) to service_role;

-- Claim: oldest first, but a workspace with nothing left today is passed
-- over, never allowed to fill the batch. Each event is taken for at most as
-- many people as its workspace has slots left; the rest wait for tomorrow.
-- Skip-locked, the rule silo_routines_raise_due uses, so two ticks never take
-- one event; the per-workspace lock makes two ticks count each other's
-- slots. A claim older than 15 minutes is taken again, three tries at most.
create or replace function public.silo_bg_claim(p_limit integer default 3)
returns table (event_id uuid, company_entity_id uuid, source_key text, table_name text, record_kind text, area_key text,
               label text, watched text[], record_id uuid, grant_id uuid, user_id uuid, tools text[])
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  v_max integer := greatest(1, least(coalesce(p_limit, 3), 10));
  v_taken integer := 0;
  v_left integer;
  v_for uuid[];
begin
  for r in
    select e.id, e.company_entity_id
      from public.silo_bg_events e
     where (e.status = 'new' or (e.status = 'claimed' and e.claimed_at < now() - interval '15 minutes'))
       and e.claims < 3
       and public.silo_bg_budget_left(e.company_entity_id) > 0
     order by e.created_at, e.seq
     for update skip locked
  loop
    exit when v_taken >= v_max;
    -- Another tick is counting this workspace: leave it to that one.
    if not pg_try_advisory_xact_lock(hashtextextended('silo_bg_claim:' || r.company_entity_id, 0)) then continue; end if;
    v_left := public.silo_bg_budget_left(r.company_entity_id);
    if v_left <= 0 then continue; end if;
    select coalesce(array_agg(x.id order by x.created_at, x.id), '{}') into v_for
      from (select g.id, g.created_at from public.silo_delegate_grants g
             where g.company_entity_id = r.company_entity_id and public.silo_delegate_grant_live(g.id)
               and not exists (select 1 from public.silo_bg_work w where w.grant_id = g.id and w.event_id = r.id)
             order by g.created_at, g.id
             limit v_left) x;
    if cardinality(v_for) = 0 then
      update public.silo_bg_events e set status = 'done' where e.id = r.id;
      continue;
    end if;
    update public.silo_bg_events e
       set status = 'claimed', claimed_at = now(), claims = e.claims + 1, claimed_for = v_for
     where e.id = r.id;
    v_taken := v_taken + 1;
    return query
      select e.id, e.company_entity_id, e.source_key, s.table_name, s.record_kind, s.area_key, s.label, s.watched,
             e.record_id, g.id, g.user_id, g.tools
        from public.silo_bg_events e
        join public.silo_bg_sources s on s.source_key = e.source_key
        join public.silo_delegate_grants g on g.id = any (v_for)
       where e.id = r.id
       order by g.created_at, g.id;
  end loop;
end $$;
revoke all on function public.silo_bg_claim(integer) from public, anon, authenticated;
grant execute on function public.silo_bg_claim(integer) to service_role;

-- Read: the one declared SELECT, as the grant's owner, in the grant's
-- workspace, under RLS. SECURITY INVOKER on purpose: a definer function may
-- not change role, and the point is that the read is NOT the runner's.
create or replace function public.silo_delegate_read(p_grant uuid, p_event uuid, p_tool text)
returns json
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_g public.silo_delegate_grants;
  v_e public.silo_bg_events;
  v_kind text;
  v_sql text;
  v_out json;
begin
  if current_user <> 'service_role' and not (select rolsuper from pg_roles where rolname = current_user) then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  select * into v_g from public.silo_delegate_grants where id = p_grant;
  if not found or not public.silo_delegate_grant_live(p_grant) then
    raise exception 'Access was stopped' using errcode = '42501';
  end if;
  select * into v_e from public.silo_bg_events where id = p_event and company_entity_id = v_g.company_entity_id and status = 'claimed';
  if not found then raise exception 'Not a claimed event of this workspace' using errcode = '42501'; end if;
  if not (p_tool = any (v_g.tools)) then raise exception 'Tool not covered by the grant' using errcode = '42501'; end if;
  select s.record_kind into v_kind from public.silo_bg_sources s where s.source_key = v_e.source_key;
  select t.sql into v_sql from public.silo_delegate_tools_for(v_g.company_entity_id) t where t.tool_key = p_tool and t.record_kind = v_kind;
  if v_sql is null then raise exception 'No such tool for this record' using errcode = '22023'; end if;
  v_sql := replace(replace(v_sql, '{{company}}', quote_literal(v_g.company_entity_id::text) || '::uuid'),
                   '{{record}}', quote_literal(v_e.record_id::text) || '::uuid');
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_g.user_id, 'role', 'authenticated', 'silo_delegate', v_g.id)::text, true);
  perform set_config('role', 'authenticated', true);
  v_out := public.chat_run_readonly_query(v_sql, 0);
  return v_out;
end $$;
revoke all on function public.silo_delegate_read(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.silo_delegate_read(uuid, uuid, text) to service_role;

-- Prepare: store what was found. A move survives only if it names an active
-- SILO capability for this record's table, SILO actions are on for the
-- workspace, and the owner holds that authority on this record today.
create or replace function public.silo_bg_prepare(p_grant uuid, p_event uuid, p_headline text, p_answer text,
                                                  p_evidence jsonb, p_action jsonb, p_quiet boolean default false)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_g public.silo_delegate_grants;
  v_e public.silo_bg_events;
  v_table text;
  v_cap text := nullif(p_action ->> 'capability', '');
  v_act jsonb := null;
  v_id uuid;
begin
  select * into v_g from public.silo_delegate_grants where id = p_grant;
  if not found or not public.silo_delegate_grant_live(p_grant) then return 'stopped'; end if;
  -- Locked: a change to the record that lands while this look ran supersedes
  -- this event under the same lock, so a look that finishes late can never
  -- put back what its replacement retired.
  select * into v_e from public.silo_bg_events where id = p_event and company_entity_id = v_g.company_entity_id for update;
  if not found then raise exception 'Not an event of this workspace' using errcode = '42501'; end if;
  if v_e.status = 'superseded'
     or exists (select 1 from public.silo_bg_events n
                 where n.company_entity_id = v_e.company_entity_id and n.source_key = v_e.source_key
                   and n.record_id = v_e.record_id and n.seq > v_e.seq) then
    update public.silo_bg_events set status = 'superseded' where id = v_e.id and status <> 'superseded';
    return 'superseded';
  end if;
  select s.table_name into v_table from public.silo_bg_sources s where s.source_key = v_e.source_key;
  if v_cap is not null
     and exists (select 1 from public.silo_action_capabilities c
                  where c.capability = v_cap and c.active and c.target_table = v_table)
     and public.silo_actions_enabled(v_g.company_entity_id)
     and public.silo_action_authority_ok(v_g.user_id, v_g.company_entity_id, v_cap, v_e.record_id, null) then
    v_act := jsonb_build_object('capability', v_cap, 'target_id', v_e.record_id,
      'value', left(p_action ->> 'value', 120), 'title', left(coalesce(p_action ->> 'title', ''), 160));
  end if;
  insert into public.silo_bg_work (company_entity_id, user_id, grant_id, event_id, source_key, record_id, status,
                                   headline, answer, evidence, action)
  values (v_g.company_entity_id, v_g.user_id, v_g.id, v_e.id, v_e.source_key, v_e.record_id,
          case when coalesce(p_quiet, false) then 'quiet' else 'ready' end,
          left(coalesce(nullif(btrim(p_headline), ''), 'Changed'), 300), left(p_answer, 2000),
          case when jsonb_typeof(p_evidence) = 'array' then p_evidence else '[]'::jsonb end, v_act)
  on conflict (grant_id, event_id) do nothing
  returning id into v_id;
  -- Once everyone this claim took has their item: done if no live grant is
  -- still owed it, otherwise back in the queue for the people the cap left out.
  -- A claim that served everyone it took did not fail, so it gives its try
  -- back: the three-try bound is for looks that failed or went stale, never
  -- for people a daily cap made wait.
  if not exists (select 1 from unnest(v_e.claimed_for) cf(gid)
                  where not exists (select 1 from public.silo_bg_work w where w.grant_id = cf.gid and w.event_id = v_e.id)
                    and public.silo_delegate_grant_live(cf.gid)) then
    update public.silo_bg_events
       set status = case when exists (select 1 from public.silo_delegate_grants g
                                       where g.company_entity_id = v_e.company_entity_id and public.silo_delegate_grant_live(g.id)
                                         and not exists (select 1 from public.silo_bg_work w where w.grant_id = g.id and w.event_id = v_e.id))
                         then 'new' else 'done' end,
           claimed_for = '{}',
           claims = greatest(claims - 1, 0)
     where id = v_e.id and status = 'claimed';
  end if;
  return case when v_id is null then 'duplicate' else 'prepared' end;
end $$;
revoke all on function public.silo_bg_prepare(uuid, uuid, text, text, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.silo_bg_prepare(uuid, uuid, text, text, jsonb, jsonb, boolean) to service_role;

create or replace function public.silo_bg_release(p_event uuid, p_error text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.silo_bg_events
     set status = case when claims >= 3 then 'failed' else 'new' end
   where id = p_event and status = 'claimed'
$$;
revoke all on function public.silo_bg_release(uuid, text) from public, anon, authenticated;
grant execute on function public.silo_bg_release(uuid, text) to service_role;

-- ── 6b. Next steps for a quiet Today ────────────────────────────────────
-- When nothing needs anyone, Today may offer one or two next steps, each from
-- a real row the reader can see (a launch coming up with products still
-- without a placed PO, a PO past its ship date). Declared SELECTs, run by the
-- page as the reader through chat_run_readonly_query; each returns at most a
-- row with title (what the step is), question (what pressing it asks SILO,
-- in place) and record_id. No row, no step: never filler. Pressing one asks;
-- it writes nothing. Shipped rows have no company; a workspace row with the
-- same key overrides.
create table if not exists public.silo_today_next_steps (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id) on delete cascade,
  step_key          text not null check (step_key ~ '^[a-z0-9_.]{2,60}$'),
  area_key          text,
  query             text not null check (query ~* '^\s*(select|with)\s' and position(';' in query) = 0 and position('{{company}}' in query) > 0),
  slot              integer not null default 100,
  active            boolean not null default true,
  created_at        timestamptz not null default now()
);
create unique index if not exists silo_today_next_steps_key on public.silo_today_next_steps (coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid), step_key);
alter table public.silo_today_next_steps enable row level security;
drop policy if exists silo_today_next_steps_read on public.silo_today_next_steps;
create policy silo_today_next_steps_read on public.silo_today_next_steps
  for select to authenticated
  using (company_entity_id is null or company_entity_id = (select public.active_company_id()));
revoke insert, update, delete on public.silo_today_next_steps from anon, authenticated;
grant select on public.silo_today_next_steps to authenticated;
comment on table public.silo_today_next_steps is
  'Next steps a quiet Today may offer: one declared SELECT each, run as the reader, returning at most a row (title, question, record_id). Pressing one asks SILO the question in place; nothing is written. 20261217040000.';

insert into public.silo_today_next_steps (company_entity_id, step_key, area_key, slot, query) values
(null, 'launch.pos_to_place', 'launches', 10,
$q$select 'Open ' || l.launch_title || ' and check which POs still need placing' as title,
       'For the launch "' || l.launch_title || '" on ' || to_char(l.launch_date, 'Mon DD') || ' (launch id ' || l.launch_id
         || '): which of its products still have no placed PO, and which should be placed first?' as question,
       l.launch_id as record_id
  from public.launch_stock_readiness_v l
 where l.company_entity_id = {{company}} and l.days_to_launch between 0 and 45
 group by l.launch_id, l.launch_title, l.launch_date
having count(*) filter (where l.po_status is null or l.po_status ~* '^draft') > 0
 order by l.launch_date
 limit 1$q$),
(null, 'po.past_ship_date', 'purchasing', 20,
$q$select 'Check ' || p.po_name || ': ' || ((select public.silo_business_today()) - p.req_ship_date) || ' days past its ship date' as title,
       'PO ' || p.po_name || ' (id ' || p.id || ') was due to ship ' || to_char(p.req_ship_date, 'Mon DD') || ' and is still "'
         || p.status || '". What do we know, and what should happen next?' as question,
       p.id as record_id
  from public.po_headers p
 where p.company_entity_id = {{company}}
   and p.req_ship_date < (select public.silo_business_today())
   and p.req_ship_date >= (select public.silo_business_today()) - 60
   and p.status !~* '(draft|receiv|clos|cancel|ship|transit)'
 order by p.req_ship_date
 limit 1$q$)
on conflict do nothing;

-- ── 7. The clock ────────────────────────────────────────────────────────
-- Every two minutes. With no live grant there is no event, and the function
-- answers without a model call.
select public.silo_cron_define(
  'silo_today_background',
  'Looks into changes on watched records for people who turned on background work, so Today has the evidence ready',
  '*/2 * * * *',
  $$select public.silo_cron_call_once('silo_today_background', 'silo-today-background', '{}'::jsonb)$$,
  30
);
-- One look can take two model turns and four reads: give the call the most the
-- scheduler allows, and the function answers inside it (RUN_BUDGET_MS).
update public.silo_cron_jobs set timeout_ms = 120000, updated_at = now() where job_key = 'silo_today_background';

select public.attach_stamp_company_entity_id_triggers();
