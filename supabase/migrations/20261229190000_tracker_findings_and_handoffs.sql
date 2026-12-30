-- Tracker findings and handoffs.
--
-- 1. A scheduled tracker tells its owner what it found: the rows and their
--    notice are one save, one notice a run, and a row is never told twice.
--    A run that stops working is told once, until it has worked again.
-- 2. A task can carry the record it is about. It goes only to someone who can
--    already open that record, the notice names who sent it, whoever sent it
--    hears when it is done, and a notice about work that moved on is cleared.
--
-- Each half has its own switch in entities.meta ('tracker_notices',
-- 'handoffs'), off unless it says 'on'. Re-runnable.

create or replace function public.silo_company_switch(p_company uuid, p_key text)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.entities e where e.id = p_company and e.meta ->> p_key = 'on')
$$;
revoke all on function public.silo_company_switch(uuid, text) from public, anon, authenticated;

-- ── a notice says a little more than its title ──
alter table public.silo_notifications add column if not exists detail text;
create or replace view public.silo_notifications_v with (security_invoker = true) as
 select n.id, n.company_entity_id, n.kind, split_part(n.kind, '.', 1) as kind_prefix, n.source_table, n.source_id,
        n.title, n.url, n.severity, n.target_user_id, n.department, n.created_at,
        coalesce(n.target_user_id = auth.uid(), false) as is_mine,
        r.notification_id is not null as is_read, r.read_at, n.detail
   from public.silo_notifications n
   left join public.silo_notification_reads r on r.notification_id = n.id and r.user_id = auth.uid()
  where n.created_at > now() - interval '30 days' and n.resolved_at is null;

-- ── when a tracker tells its owner ──
alter table public.silo_builds add column if not exists notify jsonb;
alter table public.silo_builds add column if not exists last_ok_at timestamptz;
alter table public.silo_builds add column if not exists last_ok_added integer;
alter table public.silo_builds add column if not exists stuck_since timestamptz;
alter table public.silo_builds drop constraint if exists silo_builds_notify_check;
alter table public.silo_builds add constraint silo_builds_notify_check check (notify is null
  or coalesce(jsonb_typeof(notify) = 'object' and (notify ->> 'when' in ('any', 'never')
    or (notify ->> 'when' = 'value' and length(coalesce(notify ->> 'column', '')) between 1 and 120)), false));
grant update (notify) on public.silo_builds to authenticated;

-- What has been told, so a retry, a refresh or a row that went and came back
-- is not told again.
create table if not exists public.silo_build_told (
  build_id uuid not null references public.silo_builds(id) on delete cascade,
  row_key text not null,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  notification_id uuid references public.silo_notifications(id) on delete set null,
  told_at timestamptz not null default now(),
  primary key (build_id, row_key)
);
create index if not exists silo_build_told_notice_idx on public.silo_build_told (notification_id);
alter table public.silo_build_told enable row level security;
revoke all on public.silo_build_told from public, anon, authenticated;
grant select on public.silo_build_told to authenticated;
grant all on public.silo_build_told to service_role;
drop policy if exists silo_build_told_select_own on public.silo_build_told;
create policy silo_build_told_select_own on public.silo_build_told for select to authenticated
  using (company_entity_id = (select public.active_company_id())
         and exists (select 1 from public.silo_builds b where b.id = build_id and b.created_by = (select auth.uid())));

-- The rule a tracker runs under. Unsaid, or naming a column that is gone, it
-- is the first column SILO fills in, else any new row. The page shows the
-- same rule (noticeRule in v2/canvas-items.mjs).
create or replace function public.silo_build_notice_rule(p_spec jsonb, p_notify jsonb)
returns jsonb language plpgsql immutable set search_path to '' as $$
declare
  v_grid jsonb; v_cols jsonb; v_col text;
begin
  if p_notify ->> 'when' in ('any', 'never') then return pg_catalog.jsonb_build_object('when', p_notify ->> 'when'); end if;
  select b.v into v_grid from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(p_spec -> 'blocks') = 'array' then p_spec -> 'blocks' else '[]'::jsonb end)
    with ordinality b(v, n) where b.v ->> 'type' = 'grid' and coalesce(b.v ->> 'source', '') <> '' order by b.n limit 1;
  v_cols := case when pg_catalog.jsonb_typeof(v_grid -> 'columns') = 'array' then v_grid -> 'columns' else '[]'::jsonb end;
  select c.v ->> 'name' into v_col from pg_catalog.jsonb_array_elements(v_cols) with ordinality c(v, n)
   where c.v ->> 'name' = p_notify ->> 'column' or coalesce(c.v ->> 'fill', '') <> ''
   order by (c.v ->> 'name' = p_notify ->> 'column') desc nulls last, c.n limit 1;
  if v_col is null then return pg_catalog.jsonb_build_object('when', 'any'); end if;
  return pg_catalog.jsonb_build_object('when', 'value', 'column', v_col);
end $$;
revoke all on function public.silo_build_notice_rule(jsonb, jsonb) from public, anon, authenticated;

create or replace function public.silo_build_store_run_v2(p_build uuid, p_version integer, p_rows jsonb, p_outcome text, p_note text, p_added integer)
returns boolean language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_was record; v_tell boolean; v_rule jsonb; v_col text; v_keys text[]; v_first text; v_n integer; v_notice uuid;
begin
  -- SECURITY DEFINER changes current_user to the function owner. The SQL
  -- role set by PostgREST (or a direct service-role session) is the caller.
  -- Do not trust a JWT claim to authorize this privileged operation.
  if coalesce(nullif(current_setting('role', true), 'none'), session_user) <> 'service_role' then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  if p_outcome not in ('ok', 'partial', 'failed', 'skipped') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  if p_rows is not null and (jsonb_typeof(p_rows) <> 'array' or p_outcome <> 'ok') then
    raise exception 'Only a successful row array may replace the grid' using errcode = '22023';
  end if;
  select * into v_was from public.silo_builds where id = p_build for update;
  if v_was.id is null or (p_rows is not null and v_was.version <> p_version) then return false; end if;
  v_tell := public.silo_company_switch(v_was.company_entity_id, 'tracker_notices');

  update public.silo_builds
     set rows = coalesce(p_rows, rows), last_run_outcome = p_outcome, last_run_note = left(p_note, 300), last_run_added = p_added,
         last_ok_at = case when p_outcome = 'ok' then now() else last_ok_at end,
         last_ok_added = case when p_outcome = 'ok' then p_added else last_ok_added end,
         stuck_since = case when p_outcome = 'ok' then null when p_outcome = 'failed' then coalesce(stuck_since, now()) else stuck_since end
   where id = p_build;

  -- It works again: what said it did not is over.
  if p_outcome = 'ok' and v_was.stuck_since is not null then
    update public.silo_notifications set resolved_at = now()
     where company_entity_id = v_was.company_entity_id and source_table = 'silo_builds' and source_id = p_build
       and kind = 'tracker.stuck' and resolved_at is null;
  end if;
  if not v_tell then return true; end if;

  if p_outcome = 'failed' and v_was.stuck_since is null then
    insert into public.silo_notifications (company_entity_id, kind, title, detail, url, source_table, source_id, target_user_id, severity, event_key)
    values (v_was.company_entity_id, 'tracker.stuck', left(v_was.title, 120) || ' did not finish', left(p_note, 200),
            '/v2/today.html?canvas=beacon&build=' || p_build, 'silo_builds', p_build, v_was.created_by, 'warn', now()::text)
    on conflict do nothing;
  end if;

  if p_rows is null then return true; end if;
  v_rule := public.silo_build_notice_rule(v_was.spec, v_was.notify);
  if v_rule ->> 'when' = 'never' then return true; end if;
  v_col := v_rule ->> 'column';
  -- New to the tracker on this run, or filled in on it. One still waiting to
  -- be filled is counted on the run that fills it.
  with before as (
    select o.r ->> '_key' as k, o.r ? '_due' as due
      from jsonb_array_elements(case when jsonb_typeof(v_was.rows) = 'array' then v_was.rows else '[]'::jsonb end) o(r)
  ), found as (
    select x.r ->> '_key' as k, min(x.n) as n,
           min(btrim(coalesce(case when v_col is not null then x.r ->> v_col
             else (select e.value from jsonb_each_text(x.r) e where left(e.key, 1) <> '_' and btrim(coalesce(e.value, '')) <> ''
                    order by array_position(array(select c ->> 'name' from jsonb_array_elements(v_was.spec -> 'blocks') b(v), jsonb_array_elements(case when jsonb_typeof(b.v -> 'columns') = 'array' then b.v -> 'columns' else '[]'::jsonb end) c where b.v ->> 'type' = 'grid'), e.key) nulls last limit 1) end, ''))) as says
      from jsonb_array_elements(p_rows) with ordinality x(r, n)
     where coalesce(x.r ->> '_key', '') <> ''
       and not exists (select 1 from before b where b.k = x.r ->> '_key' and not (v_col is not null and b.due))
       and (v_col is null or (not x.r ? '_due' and btrim(coalesce(x.r ->> v_col, '')) not in ('', 'false')))
     group by 1
  ), fresh as (
    select f.* from found f
     where not exists (select 1 from public.silo_build_told t where t.build_id = p_build and t.row_key = f.k)
  )
  select count(*)::integer, array_agg(f.k order by f.n), (array_agg(f.says order by f.n))[1] into v_n, v_keys, v_first from fresh f;
  if v_n = 0 then return true; end if;

  v_notice := gen_random_uuid();
  insert into public.silo_notifications (id, company_entity_id, kind, title, detail, url, source_table, source_id, target_user_id, severity, event_key)
  values (v_notice, v_was.company_entity_id, 'tracker.found',
          left(v_was.title, 120) || ': ' || v_n || case when v_col is null then ' new' when v_n = 1 then ' needs you' else ' need you' end,
          nullif(left(coalesce(v_first, ''), 140) || case when v_n > 1 and coalesce(v_first, '') <> '' then ', and ' || (v_n - 1) || ' more' else '' end, ''),
          '/v2/today.html?canvas=beacon&build=' || p_build || '&notice=' || v_notice,
          'silo_builds', p_build, v_was.created_by, 'info', v_notice::text);
  insert into public.silo_build_told (build_id, row_key, company_entity_id, notification_id)
  select p_build, k, v_was.company_entity_id, v_notice from unnest(v_keys) k;
  return true;
end;
$function$;
revoke all on function public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer) to service_role;

-- ── the record a task is about ──
alter table public.launch_tasks add column if not exists record_type text;
alter table public.launch_tasks add column if not exists record_key text;
alter table public.launch_tasks add column if not exists record_id uuid;
alter table public.launch_tasks add column if not exists record_label text;
alter table public.launch_tasks add column if not exists taken_back_at timestamptz;
-- Counts every change but its place in a list, so an item that moved away and came back is not taken
-- for the one that was read. Set by the guard below, never by a caller.
alter table public.launch_tasks add column if not exists handoff_rev integer not null default 0;
create index if not exists launch_tasks_assignee_idx on public.launch_tasks (company_entity_id, assigned_to_user_id) where status = 'open';
create index if not exists launch_tasks_sender_idx on public.launch_tasks (company_entity_id, created_by);

-- Can this person open that record here? The same people each table's own read
-- policy lets in (pinned by supabase/verify_v2_schema.d). A type it does not
-- know is refused, never guessed.
create or replace function public.silo_person_can_open(p_company uuid, p_user uuid, p_type text, p_key text)
returns boolean language plpgsql stable security definer set search_path to '' as $$
declare v_admin boolean; v_dept text;
begin
  select m.role::text in ('owner_admin', 'admin'), p.department::text into v_admin, v_dept
    from public.entity_memberships m join public.profiles p on p.id = m.user_id
   where m.entity_id = p_company and m.user_id = p_user and p.is_active = true;
  if not found then return false; end if;
  case p_type
    when 'bill' then return exists (select 1 from public.payment_requests r where r.company_entity_id = p_company and r.id::text = p_key
      and (r.created_by = p_user or v_admin or coalesce(v_dept in ('finance', 'admin', 'exec'), false)));
    when 'vendor' then return exists (select 1 from public.payment_requests r where r.company_entity_id = p_company and r.vendor_name = p_key
      and (r.created_by = p_user or v_admin or coalesce(v_dept in ('finance', 'admin', 'exec'), false)));
    when 'po' then return exists (select 1 from public.po_headers h where h.company_entity_id = p_company and h.po_name = p_key
      and (h.created_by = p_user or v_admin));
    when 'product' then return exists (select 1 from public.products_master m where m.company_entity_id = p_company and m.product_title = p_key);
    when 'launch' then return exists (select 1 from public.launch_calendar l where l.company_entity_id = p_company and l.title = p_key);
    else return false;
  end case;
end $$;
revoke all on function public.silo_person_can_open(uuid, uuid, text, text) from public, anon, authenticated;

-- Asked before sending, by someone who can open the record themselves.
create or replace function public.silo_handoff_can_open(p_to uuid, p_type text, p_key text)
returns boolean language sql stable security definer set search_path to '' as $$
  select auth.uid() is not null and public.active_company_id() is not null
     and public.silo_person_can_open(public.active_company_id(), auth.uid(), p_type, p_key)
     and public.silo_person_can_open(public.active_company_id(), p_to, p_type, p_key)
$$;
revoke all on function public.silo_handoff_can_open(uuid, text, text) from public, anon;
grant execute on function public.silo_handoff_can_open(uuid, text, text) to authenticated;

-- Whatever page or API moves the task: its record goes only to someone who can
-- open it and never changes under them, it stays between the two people on it,
-- and only the one who has it can finish it.
create or replace function public.silo_task_record_guard()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  -- Its place in somebody's list is not a change to it.
  new.handoff_rev := case when tg_op = 'INSERT' then 0
    when to_jsonb(new) - array['sort_order', 'updated_at', 'handoff_rev'] = to_jsonb(old) - array['sort_order', 'updated_at', 'handoff_rev'] then old.handoff_rev
    else old.handoff_rev + 1 end;
  if new.record_type is not null and not new.is_private then
    raise exception 'A task about a record stays private to the people on it.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' then
    if (new.record_type, new.record_key, new.record_id, new.record_label) is distinct from (old.record_type, old.record_key, old.record_id, old.record_label) then
      raise exception 'The record on a task does not change.' using errcode = '22023';
    end if;
    if new.record_type is not null and new.created_by is distinct from old.created_by then
      raise exception 'Who sent a task does not change.' using errcode = '22023';
    end if;
    if new.record_type is not null and new.status is distinct from old.status and auth.uid() is not null
       and coalesce(old.assigned_to_user_id, old.created_by) is distinct from auth.uid() then
      raise exception 'Only the person who has it can mark it done.' using errcode = '42501';
    end if;
    if new.record_type is null or new.assigned_to_user_id is not distinct from old.assigned_to_user_id then return new; end if;
  end if;
  if new.record_type is null then return new; end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null and (new.created_by is distinct from auth.uid()
       or not public.silo_person_can_open(new.company_entity_id, auth.uid(), new.record_type, new.record_key)) then
      raise exception 'You cannot open this record.' using errcode = '42501';
    end if;
    new.record_id := case new.record_type
      when 'bill' then (select r.id from public.payment_requests r where r.company_entity_id = new.company_entity_id and r.id::text = new.record_key)
      when 'po' then (select h.id from public.po_headers h where h.company_entity_id = new.company_entity_id and h.po_name = new.record_key order by h.updated_at desc limit 1) end;
  end if;
  if new.assigned_to_user_id is not null and new.assigned_to_user_id is distinct from new.created_by
     and not public.silo_person_can_open(new.company_entity_id, new.assigned_to_user_id, new.record_type,
       case when new.record_type = 'po' then coalesce((select h.po_name from public.po_headers h where h.id = new.record_id), new.record_key) else new.record_key end) then
    raise exception 'That person cannot open this record. Sending it does not give access.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.silo_task_record_guard() from public, anon, authenticated;
drop trigger if exists zz_silo_task_record_guard on public.launch_tasks;
create trigger zz_silo_task_record_guard before insert or update on public.launch_tasks
  for each row execute function public.silo_task_record_guard();

-- A private task is read by the two people on it. Changing or deleting one
-- asks the same question.
drop policy if exists launch_tasks_active_update on public.launch_tasks;
create policy launch_tasks_active_update on public.launch_tasks for update
  using (company_entity_id = (select public.active_company_id())
         and (not is_private or assigned_to_user_id = (select auth.uid()) or created_by = (select auth.uid())))
  with check (company_entity_id = (select public.active_company_id()));
drop policy if exists launch_tasks_active_delete on public.launch_tasks;
create policy launch_tasks_active_delete on public.launch_tasks for delete
  using (company_entity_id = (select public.active_company_id())
         and (not is_private or assigned_to_user_id = (select auth.uid()) or created_by = (select auth.uid())));

create or replace function public.silo_handoff_send(p_id uuid, p_to uuid, p_ask text, p_due date, p_type text, p_key text, p_label text)
returns uuid language plpgsql set search_path to '' as $$
declare v_co uuid := public.active_company_id(); v_id uuid;
begin
  if auth.uid() is null or v_co is null then raise exception 'Sign in to a workspace first.' using errcode = '42501'; end if;
  if not public.silo_handoffs_on() or not public.silo_operation_on_for_me('create_silo_task') then
    raise exception 'Handing work to a teammate is not on in this workspace.' using errcode = '42501';
  end if;
  if p_id is null or btrim(coalesce(p_ask, '')) = '' then raise exception 'Say what you need.' using errcode = '22023'; end if;
  if p_to is null or p_to = auth.uid() then raise exception 'Choose a teammate.' using errcode = '22023'; end if;
  if coalesce(p_type, '') = '' or coalesce(p_key, '') = '' then raise exception 'Name the record this is about.' using errcode = '22023'; end if;
  -- The page names the task, so a press that was sent twice is one task.
  insert into public.launch_tasks (id, company_entity_id, task_title, status, assigned_to_user_id, due_date, is_private, created_by, record_type, record_key, record_label)
  values (p_id, v_co, left(btrim(p_ask), 200), 'open', p_to, p_due, true, auth.uid(), p_type, p_key, left(nullif(btrim(coalesce(p_label, '')), ''), 160))
  on conflict (id) do nothing returning id into v_id;
  if v_id is null and not exists (select 1 from public.launch_tasks t where t.id = p_id and t.created_by = auth.uid()
      and t.assigned_to_user_id = p_to and t.task_title = left(btrim(p_ask), 200) and t.due_date is not distinct from p_due
      and t.record_type = p_type and t.record_key = p_key) then
    raise exception 'This was already sent, as you first wrote it. Change it in My items.' using errcode = '40001';
  end if;
  return p_id;
end $$;

create or replace function public.silo_handoffs_on()
returns boolean language sql stable security definer set search_path to '' as $$
  select auth.uid() is not null and public.silo_company_switch(public.active_company_id(), 'handoffs')
$$;

-- Done, given to someone else, or taken back: one task throughout, against the
-- revision the person was looking at.
create or replace function public.silo_handoff_change(p_id uuid, p_action text, p_rev integer, p_to uuid default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_co uuid := public.active_company_id(); v_t public.launch_tasks; v_me uuid := auth.uid();
begin
  if v_me is null or v_co is null then raise exception 'Sign in to a workspace first.' using errcode = '42501'; end if;
  if not public.silo_handoffs_on() then raise exception 'Handing work to a teammate is not on in this workspace.' using errcode = '42501'; end if;
  select * into v_t from public.launch_tasks t where t.id = p_id and t.company_entity_id = v_co
     and (t.created_by = v_me or t.assigned_to_user_id = v_me) for update;
  if v_t.id is null then raise exception 'That item is not yours any more.' using errcode = '40001'; end if;
  if v_t.status <> 'open' or v_t.handoff_rev is distinct from p_rev then
    raise exception 'This changed since you opened it.' using errcode = '40001';
  end if;
  if p_action = 'done' then
    if v_t.assigned_to_user_id <> v_me or not public.silo_operation_on_for_me('field_task_complete') then
      raise exception 'Only the person who has it can mark it done.' using errcode = '42501';
    end if;
    update public.launch_tasks set status = 'done', completed_at = now(), completed_by = v_me where id = p_id;
  elsif p_action = 'give' then
    if not public.silo_operation_on_for_me('create_silo_task') then raise exception 'Handing work on is not available to you.' using errcode = '42501'; end if;
    if p_to is null or p_to = v_t.assigned_to_user_id then raise exception 'Choose someone else.' using errcode = '22023'; end if;
    if not exists (select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to) then
      raise exception 'That person is not in this workspace.' using errcode = '22023';
    end if;
    update public.launch_tasks set assigned_to_user_id = p_to, taken_back_at = null where id = p_id;
  elsif p_action = 'back' then
    if v_t.created_by <> v_me or v_t.assigned_to_user_id = v_me then raise exception 'Only the person who sent it can take it back.' using errcode = '42501'; end if;
    update public.launch_tasks set assigned_to_user_id = v_me, taken_back_at = now() where id = p_id;
  else raise exception 'Unknown change.' using errcode = '22023';
  end if;
  return jsonb_build_object('id', p_id, 'saved', true);
end $$;

-- What is with me and what I have out, as the person asking: their own row
-- security decides which bills, orders and tasks are here at all.
create or replace function public.silo_my_items()
returns table (kind text, id uuid, side text, what text, label text, who_id uuid, who text, due date, state text, record_type text, record_key text, at timestamptz, rev integer)
language sql stable set search_path to '' as $$
  with me as (select auth.uid() as id, public.active_company_id() as co where public.silo_handoffs_on()),
  t as (
    select 'task'::text, t.id, case when t.created_by = me.id then 'sent' else 'mine' end,
           t.task_title, t.record_label,
           case when t.created_by = me.id then t.assigned_to_user_id else t.created_by end,
           t.due_date, case when t.status = 'done' then 'done' when t.taken_back_at is not null then 'back' else 'open' end,
           t.record_type, case when t.record_type = 'po' then coalesce((select h.po_name from public.po_headers h where h.id = t.record_id), t.record_key) else t.record_key end,
           coalesce(t.completed_at, t.updated_at, t.created_at), t.handoff_rev
      from public.launch_tasks t, me
     where t.company_entity_id = me.co and (t.created_by = me.id or t.assigned_to_user_id = me.id)
       and t.created_by is not null and (t.created_by is distinct from t.assigned_to_user_id or t.taken_back_at is not null) and t.assigned_to_user_id is not null
       and (t.status = 'open' and (t.taken_back_at is null or t.taken_back_at > now() - interval '7 days') or t.status = 'done' and t.completed_at > now() - interval '7 days')
  ), b as (
    select 'bill'::text, r.id, case when r.assigned_to = me.id then 'mine' else 'sent' end,
           'Bill to review'::text, concat_ws(' · ', coalesce(nullif(btrim(r.vendor_name), ''), 'Bill'), nullif(btrim(r.invoice_number), '')),
           case when r.assigned_to = me.id then a.created_by else r.assigned_to end, r.due_date, 'open'::text, 'bill'::text, r.id::text, a.created_at, null::integer
      from public.payment_requests r cross join me
      join lateral (select x.created_by, x.created_at from public.payment_request_activity x where x.payment_request_id = r.id and x.activity_type = 'assignment_changed'
                     order by x.created_at desc limit 1) a on true
     where r.company_entity_id = me.co and r.assigned_to is not null and coalesce(r.completed, false) = false
       and coalesce(r.workflow_status, 'new') not in ('approved', 'paid', 'cancelled', 'rejected')
       and (r.assigned_to = me.id and a.created_by is distinct from me.id or a.created_by = me.id and r.assigned_to <> me.id)
  ), p as (
    select 'po'::text, h.id, case when h.assigned_to = me.id then 'mine' else 'sent' end,
           'Purchase order to follow'::text, h.po_name, case when h.assigned_to = me.id then h.assigned_by else h.assigned_to end,
           h.expected_arrival_date, 'open'::text, 'po'::text, h.po_name, h.assigned_at, null::integer
      from public.po_headers h, me
     where h.company_entity_id = me.co and h.assigned_to is not null and h.assigned_by is distinct from h.assigned_to and (h.assigned_to = me.id or h.assigned_by = me.id)
       and exists (select 1 from public.po_status_options so where so.company_entity_id = me.co and so.is_open and lower(btrim(so.name)) = lower(btrim(coalesce(h.status, ''))))
  ), u(kind, id, side, what, label, who_id, due, state, record_type, record_key, at, rev) as (select * from t union all select * from b union all select * from p)
  select u.kind, u.id, u.side, u.what, u.label, u.who_id, coalesce(nullif(btrim(w.name), ''), 'Someone'), u.due, u.state, u.record_type, u.record_key, u.at, u.rev
    from u left join public.profiles w on w.id = u.who_id
   order by (u.state <> 'open'), u.due nulls last, u.at desc limit 200
$$;
revoke all on function public.silo_handoffs_on(), public.silo_handoff_send(uuid, uuid, text, date, text, text, text),
  public.silo_handoff_change(uuid, text, integer, uuid), public.silo_my_items() from public, anon;
grant execute on function public.silo_handoffs_on(), public.silo_handoff_send(uuid, uuid, text, date, text, text, text),
  public.silo_handoff_change(uuid, text, integer, uuid), public.silo_my_items() to authenticated;

-- ── who sent it, and what is over ──
-- The name a notice carries: the person acting, where handoffs are on.
create or replace function public.silo_handoff_actor(p_company uuid)
returns text language sql stable security definer set search_path to '' as $$
  select coalesce(nullif(btrim(p.name), ''), 'A teammate') from public.profiles p
   where p.id = auth.uid() and public.silo_company_switch(p_company, 'handoffs')
$$;
create or replace function public.silo_notice_over(p_company uuid, p_table text, p_id uuid, p_kind text, p_user uuid)
returns void language sql security definer set search_path to '' as $$
  update public.silo_notifications n set resolved_at = now()
   where n.company_entity_id = p_company and n.source_table = p_table and n.source_id = p_id and n.kind = p_kind
     and n.target_user_id = p_user and n.resolved_at is null and public.silo_company_switch(p_company, 'handoffs')
$$;
revoke all on function public.silo_handoff_actor(uuid), public.silo_notice_over(uuid, text, uuid, text, uuid) from public, anon, authenticated;

create or replace function public.tg_notify_launch_task()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare v_from text; v_what text; v_moved boolean; v_url text;
begin
  begin
    v_from := public.silo_handoff_actor(new.company_entity_id);
    v_what := coalesce(nullif(btrim(new.task_title), ''), 'Untitled');
    v_moved := tg_op = 'INSERT' or new.assigned_to_user_id is distinct from old.assigned_to_user_id;
    v_url := case when v_from is not null and new.record_type is not null then '/v2/today.html?canvas=beacon&item=' || new.id else '/v2/tasks.html?task=' || new.id end;
    if tg_op = 'UPDATE' and old.assigned_to_user_id is not null and (v_moved or (new.status = 'done' and old.status is distinct from 'done')) then
      perform public.silo_notice_over(new.company_entity_id, 'launch_tasks', new.id, 'task.assigned', old.assigned_to_user_id);
    end if;
    -- Whoever sent it hears that it is done, and once.
    if v_from is not null and tg_op = 'UPDATE' and new.status = 'done' and old.status is distinct from 'done' and new.created_by is not null then
      insert into public.silo_notifications (company_entity_id, kind, title, detail, url, source_table, source_id, target_user_id, severity, actor_user_id, event_key)
      select new.company_entity_id, 'task.done', v_from || ' finished: ' || v_what, new.record_label, v_url, 'launch_tasks', new.id, new.created_by, 'info', auth.uid(), new.updated_at::text
       where new.created_by <> auth.uid() on conflict do nothing;
    end if;
    -- The assignee did not change: nobody new to tell.
    if not v_moved then return null; end if;
    if new.assigned_to_user_id is not null and coalesce(new.status, '') <> 'done' then
      if v_from is not null and new.assigned_to_user_id is distinct from auth.uid() then
        insert into public.silo_notifications (company_entity_id, kind, title, detail, url, source_table, source_id, target_user_id, severity, actor_user_id, event_key)
        values (new.company_entity_id, 'task.assigned', v_from || ' needs you: ' || v_what,
                nullif(concat_ws(' · ', new.record_label, 'due ' || to_char(new.due_date, 'Mon FMDD')), ''),
                v_url, 'launch_tasks', new.id, new.assigned_to_user_id, 'info', auth.uid(), new.updated_at::text) on conflict do nothing;
      else
        perform public.silo_notify(
          new.company_entity_id, 'task.assigned',
          'Task “' || v_what || '” was assigned to you'
            || coalesce(', due ' || to_char(new.due_date, 'Mon DD'), ''),
          '/v2/tasks.html?task=' || new.id,
          'launch_tasks', new.id, new.assigned_to_user_id, 'info', auth.uid(),
          new.updated_at::text);
      end if;
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$function$;

create or replace function public.tg_notify_payment_request()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_label text;
  v_from text;
begin
  begin
    v_label := coalesce(nullif(btrim(new.vendor_name_manual), ''),
                        nullif(btrim(new.vendor_name), ''), 'Unknown vendor')
               || coalesce(' · $' || to_char(new.amount_due, 'FM999,999,990.00'), '');
    v_from := public.silo_handoff_actor(new.company_entity_id);

    -- With someone else now, or nobody: the notice to the last person is over.
    if tg_op = 'UPDATE' and old.assigned_to is not null and new.assigned_to is distinct from old.assigned_to then
      perform public.silo_notice_over(new.company_entity_id, 'payment_requests', new.id, 'payment_request.assigned', old.assigned_to);
    end if;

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
        coalesce(v_from || ' gave you ' || v_label, v_label || ' was assigned to you'),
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

    -- Approved: tell the person who raised it. Its own test, because one save
    -- can assign a request and approve it. Never from paid: reopening a paid
    -- request lands it in 'approved' and nobody approved anything. Nobody to
    -- tell (a request raised by no one here) is silence, not a department.
    if tg_op = 'UPDATE'
      and new.workflow_status = 'approved'
      and coalesce(old.workflow_status, 'new') not in ('approved', 'paid')
      and new.created_by is not null
      and exists (select 1 from public.entities e
                   where e.id = new.company_entity_id
                     and e.meta ->> 'bill_approved_notice' = 'on') then
      perform public.silo_notify(
        new.company_entity_id, 'payment_request.approved',
        v_label || ' was approved',
        '/v2/request_manager.html?request=' || new.id,
        'payment_requests', new.id, new.created_by, 'info', auth.uid(),
        new.updated_at::text);
    end if;
  exception when others then
    null;   -- a notification must never block a payment request
  end;
  return null;
end;
$function$;

create or replace function public.tg_notify_po_assigned()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare v_from text;
begin
  begin
    v_from := public.silo_handoff_actor(new.company_entity_id);
    if v_from is null or new.assigned_to is not distinct from old.assigned_to then return null; end if;
    if old.assigned_to is not null then
      perform public.silo_notice_over(new.company_entity_id, 'po_headers', new.id, 'po.assigned', old.assigned_to);
    end if;
    if new.assigned_to is not null then
      perform public.silo_notify(new.company_entity_id, 'po.assigned', v_from || ' gave you ' || coalesce(nullif(btrim(new.po_name), ''), 'a purchase order'),
        '/v2/today.html?canvas=beacon&item=' || new.id, 'po_headers', new.id, new.assigned_to, 'info', auth.uid(), new.assigned_at::text);
    end if;
  exception when others then
    null;   -- a notification must never block a purchase order
  end;
  return null;
end;
$function$;
revoke all on function public.tg_notify_launch_task(), public.tg_notify_payment_request(), public.tg_notify_po_assigned() from public, anon, authenticated;
drop trigger if exists zz_notify_po_assigned on public.po_headers;
create trigger zz_notify_po_assigned after update of assigned_to on public.po_headers
  for each row execute function public.tg_notify_po_assigned();

-- ── a bill, like a PO, goes only to someone who can open it ──
create or replace function public.beacon_assign_bill(p_id uuid, p_reviewed_to uuid, p_to uuid)
returns jsonb language plpgsql set search_path to '' as $function$
declare
  v_co uuid := public.active_company_id();
  v_row record;
  v_old text;
  v_new text;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('edit_payment_request')
     or not coalesce(public.current_user_can_manage_payment_requests(), false) then
    raise exception 'Changing a bill is not available to you in this workspace.' using errcode = '42501';
  end if;
  if p_to is not null and not exists (
    select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = p_to) then
    raise exception 'That person is not in this workspace.' using errcode = '22023';
  end if;
  -- Being given a bill opens nothing: it goes to someone who can already see it.
  if p_to is not null and not public.silo_handoff_can_open(p_to, 'bill', p_id::text) then
    raise exception 'That person cannot open this bill.' using errcode = '22023';
  end if;
  update public.payment_requests p
     set assigned_to = p_to, updated_by = auth.uid()
   where p.id = p_id and p.company_entity_id = v_co
     and p.assigned_to is not distinct from p_reviewed_to
  returning p.id into v_row;
  if v_row.id is null then
    raise exception 'This bill changed since you opened it.' using errcode = '40001';
  end if;
  select coalesce(nullif(btrim(name), ''), 'Unassigned') into v_old from public.profiles where id = p_reviewed_to;
  select coalesce(nullif(btrim(name), ''), 'Unassigned') into v_new from public.profiles where id = p_to;
  insert into public.payment_request_activity
    (company_entity_id, payment_request_id, activity_type, field_name, old_value, new_value, message, created_by)
  values (v_co, p_id, 'assignment_changed', 'assigned_to', coalesce(v_old, 'Unassigned'), coalesce(v_new, 'Unassigned'),
          'Assignment changed from ' || coalesce(v_old, 'Unassigned') || ' to ' || coalesce(v_new, 'Unassigned'), auth.uid());
  return jsonb_build_object('id', p_id, 'assigned_to', p_to, 'saved', true);
end
$function$;

select public.attach_stamp_company_entity_id_triggers();
do $$ begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then perform public.refresh_chat_schema_catalog(); end if;
end $$;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261229190000', 'tracker_findings_and_handoffs')
on conflict (version) do nothing;
