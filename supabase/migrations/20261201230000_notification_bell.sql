-- The notification bell becomes a feed of EVENTS, in two scopes: what is
-- targeted at you, and what is waiting on your department.
--
-- Why events and not a count of open work: on production 2026-12-01 one
-- company had 184 open payment requests with ZERO assigned, 104 open launch
-- initiatives and 16 open tasks. A bell that counted open work would show
-- "300+" permanently and be ignored. "What happened since you last looked" is
-- the only count that can reach zero, and it is also the one thing Open work
-- (saved report c7000000-...-0001) and Home's "Needs you" do NOT already say --
-- so this adds a surface, it does not duplicate one. Every row links OUT to
-- the page where the work is actually done.
--
-- Departments: `profiles.department` is the only department the schema has and
-- it is GLOBAL (one value per person, not per workspace). No work item carries
-- a department at all. So routing a kind of event to a department is DATA, not
-- code: silo_notification_routes holds a product default (company_entity_id is
-- null) that any company may override with its own row. Nothing here names a
-- company, and nothing here branches on one.
--
-- Fail-soft by construction: every trigger swallows its own errors, because a
-- bell row must never fail or roll back the business write it describes. The
-- source row is the record of truth; a missing notification is recoverable, a
-- refused payment request is not.
--
-- Idempotent.

-- ---------------------------------------------------------------------------
-- 1. Routes: kind prefix -> department. Data, overridable per company.
-- ---------------------------------------------------------------------------
create table if not exists public.silo_notification_routes (
  id                 uuid primary key default gen_random_uuid(),
  company_entity_id  uuid references public.entities(id) on delete cascade,
  kind_prefix        text not null,
  department         text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint silo_notification_routes_prefix_ck check (btrim(kind_prefix) <> ''),
  constraint silo_notification_routes_department_ck check (btrim(department) <> '')
);

-- One route per (company, prefix); the product default is the row with no
-- company. Expression index because NULLs are distinct in a plain unique.
create unique index if not exists silo_notification_routes_uq
  on public.silo_notification_routes
     (coalesce(company_entity_id, '00000000-0000-0000-0000-000000000000'::uuid), kind_prefix);

alter table public.silo_notification_routes enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Notifications and read markers
-- ---------------------------------------------------------------------------
create table if not exists public.silo_notifications (
  id                 uuid primary key default gen_random_uuid(),
  company_entity_id  uuid not null references public.entities(id) on delete cascade,
  kind               text not null,
  source_table       text,
  source_id          uuid,
  title              text not null,
  url                text,
  severity           text not null default 'info',
  target_user_id     uuid references public.profiles(id) on delete cascade,
  department         text,
  actor_user_id      uuid references public.profiles(id) on delete set null,
  -- Which CHANGE of the source row this is. The writer's idempotency key:
  -- a replayed trigger for the same statement repeats it, while a later
  -- transition carries a new one. Each trigger passes the marker its own
  -- table maintains (On Deck's `version`, everyone else's `updated_at`).
  event_key          text,
  created_at         timestamptz not null default now(),
  constraint silo_notifications_severity_ck check (severity in ('info','warn','alert')),
  constraint silo_notifications_title_ck check (btrim(title) <> ''),
  -- A row with neither an audience would be visible to nobody; refuse it at
  -- the table rather than let a writer create invisible noise.
  constraint silo_notifications_audience_ck
    check (target_user_id is not null or department is not null)
);

-- `create table if not exists` adds no column to a table that already exists.
alter table public.silo_notifications add column if not exists event_key text;

-- Idempotency, WITHOUT silencing a real second event. A replayed update, a
-- double trigger or a re-run repeats the event_key and is refused; a draft
-- that goes ready -> needs_info -> ready again carries a new one and notifies
-- again, which is the whole point of the bell. Keying on
-- (company, kind, source, audience) alone would have made the corrected draft
-- silent forever once the first notification was read.
drop index if exists public.silo_notifications_event_uq;
create unique index if not exists silo_notifications_event_uq
  on public.silo_notifications
     (company_entity_id, kind, coalesce(source_id, '00000000-0000-0000-0000-000000000000'::uuid),
      coalesce(target_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
      coalesce(event_key, ''));

create index if not exists silo_notifications_target_idx
  on public.silo_notifications (company_entity_id, target_user_id, created_at desc);
create index if not exists silo_notifications_department_idx
  on public.silo_notifications (company_entity_id, department, created_at desc);

alter table public.silo_notifications enable row level security;

create table if not exists public.silo_notification_reads (
  notification_id uuid not null references public.silo_notifications(id) on delete cascade,
  user_id         uuid not null references public.profiles(id) on delete cascade,
  read_at         timestamptz not null default now(),
  primary key (notification_id, user_id)
);

alter table public.silo_notification_reads enable row level security;

-- ---------------------------------------------------------------------------
-- 3. Who sees what
-- ---------------------------------------------------------------------------

-- The caller's department, read from their own profile row. SECURITY DEFINER
-- so a policy can use it without re-entering profiles' own RLS (the same
-- pattern as active_company_id()).
create or replace function public.silo_my_department()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select nullif(btrim(lower(p.department)), '')
    from public.profiles p
   where p.id = auth.uid()
$$;

revoke execute on function public.silo_my_department() from public, anon;
grant execute on function public.silo_my_department() to authenticated;

drop policy if exists silo_notifications_select on public.silo_notifications;
create policy silo_notifications_select on public.silo_notifications
  for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      target_user_id = auth.uid()
      -- A department row with nobody on it is the department's to pick up.
      or (target_user_id is null
          and department is not null
          and department = public.silo_my_department())
      -- Exec/owner are the fallback for anything NOBODY has claimed -- any
      -- department's unassigned work, never another person's targeted row.
      or (target_user_id is null and public.is_exec_or_owner())
    )
  );

-- No client write path: rows come from triggers through silo_notify().

drop policy if exists silo_notification_reads_select on public.silo_notification_reads;
create policy silo_notification_reads_select on public.silo_notification_reads
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists silo_notification_reads_insert on public.silo_notification_reads;
create policy silo_notification_reads_insert on public.silo_notification_reads
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists silo_notification_reads_delete on public.silo_notification_reads;
create policy silo_notification_reads_delete on public.silo_notification_reads
  for delete to authenticated
  using (user_id = auth.uid());

drop policy if exists silo_notification_routes_select on public.silo_notification_routes;
create policy silo_notification_routes_select on public.silo_notification_routes
  for select to authenticated
  using (company_entity_id is null or company_entity_id = public.active_company_id());

drop policy if exists silo_notification_routes_write on public.silo_notification_routes;
create policy silo_notification_routes_write on public.silo_notification_routes
  for all to authenticated
  using (company_entity_id = public.active_company_id() and public.is_admin_user())
  with check (company_entity_id = public.active_company_id() and public.is_admin_user());

revoke all on public.silo_notifications from anon, authenticated;
grant select on public.silo_notifications to authenticated;
revoke all on public.silo_notification_reads from anon, authenticated;
grant select, insert, delete on public.silo_notification_reads to authenticated;
revoke all on public.silo_notification_routes from anon, authenticated;
grant select, insert, update, delete on public.silo_notification_routes to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The feed the browser reads
-- ---------------------------------------------------------------------------
create or replace view public.silo_notifications_v
with (security_invoker = true) as
  select n.id,
         n.company_entity_id,
         n.kind,
         split_part(n.kind, '.', 1) as kind_prefix,
         n.source_table,
         n.source_id,
         n.title,
         n.url,
         n.severity,
         n.target_user_id,
         n.department,
         n.created_at,
         coalesce(n.target_user_id = auth.uid(), false) as is_mine,
         (r.notification_id is not null)           as is_read,
         r.read_at
    from public.silo_notifications n
    left join public.silo_notification_reads r
           on r.notification_id = n.id
          and r.user_id = auth.uid()
   where n.created_at > now() - interval '30 days';

revoke all on public.silo_notifications_v from anon;
grant select on public.silo_notifications_v to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The one writer
-- ---------------------------------------------------------------------------

-- Resolve a kind's department: the company's own route wins over the product
-- default, and no route at all means the event is personal only.
create or replace function public.silo_notification_department(
  p_company uuid,
  p_kind    text
)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.department
    from public.silo_notification_routes r
   where r.kind_prefix = split_part(p_kind, '.', 1)
     and (r.company_entity_id = p_company or r.company_entity_id is null)
   order by (r.company_entity_id is not null) desc
   limit 1
$$;

revoke execute on function public.silo_notification_department(uuid, text) from public, anon, authenticated;

create or replace function public.silo_notify(
  p_company      uuid,
  p_kind         text,
  p_title        text,
  p_url          text default null,
  p_source_table text default null,
  p_source_id    uuid default null,
  p_target_user  uuid default null,
  p_severity     text default 'info',
  p_actor        uuid default null,
  p_event_key    text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dept text;
  v_id   uuid;
begin
  if p_company is null or btrim(coalesce(p_title,'')) = '' then
    return null;
  end if;

  -- Telling someone what they themselves just did is noise, not news.
  if p_target_user is not null and p_target_user = coalesce(p_actor, auth.uid()) then
    return null;
  end if;

  -- A personal notification stays personal; only an unclaimed one is routed to
  -- a department, so an assigned item never shows up twice.
  if p_target_user is null then
    v_dept := public.silo_notification_department(p_company, p_kind);
    if v_dept is null then
      return null;   -- nobody to tell
    end if;
  end if;

  insert into public.silo_notifications
    (company_entity_id, kind, title, url, source_table, source_id,
     target_user_id, department, severity, actor_user_id, event_key)
  values
    (p_company, p_kind, btrim(p_title), p_url, p_source_table, p_source_id,
     p_target_user, v_dept,
     case when p_severity in ('info','warn','alert') then p_severity else 'info' end,
     coalesce(p_actor, auth.uid()), nullif(btrim(coalesce(p_event_key, '')), ''))
  on conflict do nothing
  returning id into v_id;

  return v_id;
end;
$$;

-- The older 9-argument signature would otherwise survive a re-apply as a
-- second, UNREVOKED overload.
drop function if exists public.silo_notify(uuid, text, text, text, text, uuid, uuid, text, uuid);
revoke execute on function public.silo_notify(uuid, text, text, text, text, uuid, uuid, text, uuid, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Mark read / unread counts
-- ---------------------------------------------------------------------------

-- SECURITY INVOKER on purpose: the caller's own RLS decides which rows they may
-- mark, so this can never mark a row they cannot see.
create or replace function public.silo_notifications_mark_read(
  p_ids uuid[] default null
)
returns integer
language sql
security invoker
set search_path = public, pg_temp
as $$
  with target as (
    select n.id
      from public.silo_notifications n
     where n.created_at > now() - interval '30 days'
       and (p_ids is null or n.id = any(p_ids))
  ), ins as (
    insert into public.silo_notification_reads (notification_id, user_id)
    select t.id, auth.uid() from target t
    on conflict do nothing
    returning 1
  )
  select coalesce(count(*), 0)::integer from ins
$$;

revoke execute on function public.silo_notifications_mark_read(uuid[]) from public, anon;
grant execute on function public.silo_notifications_mark_read(uuid[]) to authenticated;

create or replace function public.silo_notification_counts()
returns table (mine integer, department integer, department_label text)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select count(*) filter (where v.is_mine)::integer,
         count(*) filter (where not v.is_mine)::integer,
         public.silo_my_department()
    from public.silo_notifications_v v
   where not v.is_read
$$;

revoke execute on function public.silo_notification_counts() from public, anon;
grant execute on function public.silo_notification_counts() to authenticated;

-- Retention. Not wired to a schedule here; it is safe to call repeatedly.
create or replace function public.silo_notifications_purge()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_n integer;
begin
  delete from public.silo_notifications where created_at < now() - interval '90 days';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.silo_notifications_purge() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Sources
--
-- Every trigger below is SECURITY DEFINER (so it may call the writer, which is
-- revoked from authenticated) and swallows its own errors (so a bell row can
-- never fail the business write).
-- ---------------------------------------------------------------------------

create or replace function public.tg_notify_payment_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_label text;
begin
  begin
    v_label := coalesce(nullif(btrim(new.vendor_name_manual), ''),
                        nullif(btrim(new.vendor_name), ''), 'Unknown vendor')
               || coalesce(' · $' || to_char(new.amount_due, 'FM999,999,990.00'), '');

    if tg_op = 'INSERT' then
      -- A backfill or legacy import is not news; only a request raised in
      -- SILO is. Without this an import of N rows posts N notifications.
      if new.imported_at is not null or new.legacy_request_id is not null then
        return null;
      end if;
      -- A request can arrive WITH an assignee (the mail intake and the
      -- importers both set one). Telling the department it is unclaimed
      -- would be wrong, and the assignee would hear nothing at all, since
      -- the targeted event only ever fired on a later UPDATE.
      if new.assigned_to is not null then
        perform public.silo_notify(
          new.company_entity_id, 'payment_request.assigned',
          v_label || ' was assigned to you',
          '/v2/request_manager.html?request=' || new.id,
          'payment_requests', new.id, new.assigned_to, 'info', new.created_by,
          new.updated_at::text);
      else
        perform public.silo_notify(
          new.company_entity_id, 'payment_request.new',
          v_label || ' needs review',
          '/v2/request_manager.html?request=' || new.id,
          'payment_requests', new.id, null, 'info', new.created_by,
          new.updated_at::text);
      end if;

    elsif new.assigned_to is distinct from old.assigned_to and new.assigned_to is not null then
      perform public.silo_notify(
        new.company_entity_id, 'payment_request.assigned',
        v_label || ' was assigned to you',
        '/v2/request_manager.html?request=' || new.id,
        'payment_requests', new.id, new.assigned_to, 'info', auth.uid(),
        new.updated_at::text);

    elsif new.workflow_status is distinct from old.workflow_status
      and new.workflow_status = 'needs_info' then
      perform public.silo_notify(
        new.company_entity_id, 'payment_request.needs_info',
        v_label || ' needs more information from you',
        '/v2/request_manager.html?request=' || new.id,
        'payment_requests', new.id, new.created_by, 'warn', auth.uid(),
        new.updated_at::text);
    end if;
  exception when others then
    null;   -- a notification must never block a payment request
  end;
  return null;
end;
$$;

drop trigger if exists zz_notify_payment_request on public.payment_requests;
create trigger zz_notify_payment_request
  after insert or update on public.payment_requests
  for each row execute function public.tg_notify_payment_request();

create or replace function public.tg_notify_launch_task()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if tg_op = 'UPDATE' and new.assigned_to_user_id is not distinct from old.assigned_to_user_id then
      return null;   -- the assignee did not change; OLD is only read here
    end if;
    if new.assigned_to_user_id is not null and coalesce(new.status, '') <> 'done' then
      perform public.silo_notify(
        new.company_entity_id, 'task.assigned',
        'Task “' || coalesce(nullif(btrim(new.task_title), ''), 'Untitled') || '” was assigned to you'
          || coalesce(', due ' || to_char(new.due_date, 'Mon DD'), ''),
        '/v2/tasks.html?task=' || new.id,
        'launch_tasks', new.id, new.assigned_to_user_id, 'info', auth.uid(),
        new.updated_at::text);
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;

drop trigger if exists zz_notify_launch_task on public.launch_tasks;
create trigger zz_notify_launch_task
  after insert or update on public.launch_tasks
  for each row execute function public.tg_notify_launch_task();

create or replace function public.tg_notify_comp_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    -- Only the move OUT of draft is news; a draft is nobody else's business.
    if coalesce(old.status, '') = 'draft' and coalesce(new.status, '') <> 'draft' then
      perform public.silo_notify(
        new.company_entity_id, 'comp_request.submitted',
        'A compensation request was submitted for review',
        '/v2/comp-requests.html?request=' || new.id,
        'comp_adjustment_requests', new.id, null, 'info', auth.uid(),
        new.updated_at::text);
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;

drop trigger if exists zz_notify_comp_request on public.comp_adjustment_requests;
create trigger zz_notify_comp_request
  after update on public.comp_adjustment_requests
  for each row execute function public.tg_notify_comp_request();

create or replace function public.tg_notify_on_deck()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if new.status is distinct from old.status and new.status in ('ready','needs_info','failed') then
      perform public.silo_notify(
        new.company_entity_id, 'on_deck.' || new.status,
        case new.status
          when 'ready'      then 'On Deck draft ready to review: '
          when 'needs_info' then 'On Deck draft needs information: '
          else                   'On Deck draft could not be prepared: '
        end || coalesce(nullif(btrim(new.title), ''), new.kind),
        '/v2/on-deck.html?proposal=' || new.id,
        'on_deck_proposals', new.id, null,
        case when new.status = 'failed' then 'warn' else 'info' end,
        auth.uid(),
        -- On Deck keeps no updated_at trigger; `version` is its own
        -- optimistic-concurrency counter and moves on every revision, so a
        -- re-prepared draft that becomes ready again is a NEW event.
        new.version::text);
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;

drop trigger if exists zz_notify_on_deck on public.on_deck_proposals;
create trigger zz_notify_on_deck
  after update on public.on_deck_proposals
  for each row execute function public.tg_notify_on_deck();

-- ---------------------------------------------------------------------------
-- 8. Product defaults for routing (no company_entity_id -> applies to every
--    company that has not written its own row). These are generic facts about
--    what each module IS, not about any one company.
-- ---------------------------------------------------------------------------
insert into public.silo_notification_routes (company_entity_id, kind_prefix, department)
values (null, 'payment_request', 'finance'),
       (null, 'comp_request',    'finance'),
       (null, 'on_deck',         'finance'),
       (null, 'task',            'marketing'),
       (null, 'sync',            'ops')
on conflict do nothing;

-- Required for every table carrying company_entity_id. On
-- silo_notification_routes it stamps the ACTIVE company into an insert that
-- left it null, which is right for a company's own override; the product
-- defaults above are inserted by the migration itself (no active company, so
-- nothing to stamp) and are the only rows that stay null.
select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's map of the schema, so the new tables and view are answerable.
do $$
begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
