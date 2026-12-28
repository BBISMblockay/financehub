-- On Deck is retired (Blake, 2026-12-28: "yes kill un needed on deck costs and
-- debt"). In the three months it ran, nobody approved a draft: production holds
-- no on_deck_proposals row with an approver and no person's event other than
-- "refresh", the last on 2026-10-15.
--
-- What goes: the clock entry that started it every hour, the bell and task
-- triggers, every function only On Deck called, and its rows in Open work.
--
-- What stays:
--   * on_deck_settings / _proposals / _attempts / _events, with every row. The
--     drafts and what they cost remain readable to the same people.
--   * on_deck_can_review(), which those tables' read policies call.
--   * card_import_batch_preview() and approve_reviewed_card_import_batch(),
--     which arrived with On Deck and are how QuickBooks sync approves a month.
--   * inventory_on_hand_current_mv_company_sku_idx and
--     sync_jobs_company_type_status_finished, which other readers use.
--
-- Idempotent, and safe after a full rebuild has re-created the originals.

-- 1. The clock. Its run log goes with the manifest row (on delete cascade).
do $$
declare v_job bigint;
begin
  if to_regclass('cron.job') is not null then
    for v_job in select jobid from cron.job where jobname = 'silo_on_deck_prepare' loop
      perform cron.unschedule(v_job);
    end loop;
  end if;
end $$;
delete from public.silo_cron_jobs where job_key = 'silo_on_deck_prepare';

-- 2. A draft still being written when this runs. Unscheduling does not stop a
-- request already in flight, and the function that closes one is dropped below.
-- So close each open attempt here the way the hourly job closed an abandoned
-- one: outcome unknown, the full hold counted as its cost. The table is
-- locked first so nothing can be reserved or finished in between, and the constraint
-- refuses a reservation that was waiting on that lock, before it pays for a
-- call. It also stops this migration if any attempt is still open.
-- One block, so the lock holds even where a replay runs without a transaction.
drop trigger if exists zz_notify_on_deck on public.on_deck_proposals;
do $$
begin
  lock table public.on_deck_attempts in access exclusive mode;
  if to_regprocedure('public.on_deck_finish(uuid,jsonb,integer,integer,text)') is not null then
    perform public.on_deck_finish(a.id, null, null, null, 'interrupted_outcome_unknown')
       from public.on_deck_attempts a where a.state = 'reserved';
  end if;
  alter table public.on_deck_attempts drop constraint if exists on_deck_attempts_none_open;
  alter table public.on_deck_attempts add constraint on_deck_attempts_none_open check (state <> 'reserved');
end $$;

-- 3. Task trigger. Production also keeps launch_tasks.updated_at with
-- trg_launch_tasks_updated_at, which no migration creates: a rebuilt database
-- has only On Deck's, so make sure the general one is there before dropping it.
do $$
begin
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.launch_tasks'::regclass
                    and tgname = 'trg_launch_tasks_updated_at') then
    create trigger trg_launch_tasks_updated_at before update on public.launch_tasks
      for each row execute function public.set_updated_at();
  end if;
end $$;
drop trigger if exists on_deck_touch_launch_task on public.launch_tasks;

-- 4. Bells that point at the page. Resolved, not deleted: the bell stops
-- listing them and the record of what was sent remains.
update public.silo_notifications set resolved_at = now()
 where kind like 'on\_deck.%' and resolved_at is null;
delete from public.silo_notification_routes where kind_prefix = 'on_deck';

-- 5. Functions. No CASCADE: anything still depending on one of these must stop
-- the migration rather than disappear with it.
drop function if exists public.on_deck_ad_facts(uuid, integer);
drop function if exists public.on_deck_coding_access();
drop function if exists public.on_deck_coding_items();
drop function if exists public.on_deck_configure(boolean, numeric, numeric, text[]);
drop function if exists public.on_deck_context(uuid, integer, text, uuid, uuid, text);
drop function if exists public.on_deck_context_evidence(uuid, text, jsonb);
drop function if exists public.on_deck_context_findings(text, jsonb);
drop function if exists public.on_deck_creation_body(jsonb);
drop function if exists public.on_deck_decide(uuid, integer, text, text, jsonb, integer);
drop function if exists public.on_deck_draft_blockers(jsonb, text);
drop function if exists public.on_deck_finish(uuid, jsonb, integer, integer, text);
drop function if exists public.on_deck_input_plan(jsonb);
drop function if exists public.on_deck_launch_facts(uuid, integer);
drop function if exists public.on_deck_preparation_state(public.on_deck_proposals);
drop function if exists public.on_deck_product_facts(uuid, integer);
drop function if exists public.on_deck_ready_count();
drop function if exists public.on_deck_request_preparation();
drop function if exists public.on_deck_reserve(uuid, integer, uuid);
drop function if exists public.on_deck_review_content(jsonb, jsonb);
drop function if exists public.on_deck_review_state();
drop function if exists public.on_deck_seo_facts(uuid, integer);
drop function if exists public.on_deck_source_version(uuid, text);
drop function if exists public.on_deck_stage(uuid, jsonb, text);
drop function if exists public.on_deck_stats();
drop function if exists public.on_deck_touch_launch_task();
drop function if exists public.on_deck_valid_content(jsonb, text);
drop function if exists public.tg_notify_on_deck();

-- 6. Open work without the On Deck rows. The rest of the query is unchanged
-- from 20261030080000; its three remaining tie-outs are rewritten because each
-- one is pinned to the md5 of the report it checks.
update public.silo_chat_saved_reports
   set description = $d$Every open task, launch initiative and payment request in the company that you can see, with its status, due date, days overdue and who it is waiting on. is_mine is true for work assigned to you, and for your own payment requests that need more information from you. Initiatives match you only when their owner is your full name or email. Each row links to where the work is done in SILO.$d$,
       queries_run = array[$q$with today as (
  select public.silo_business_today() as d
), me as (
  select p.id, lower(p.email) as email, lower(p.name) as name
    from public.profiles p
   where p.id = auth.uid()
), items as (
  select 'Task'::text as work_type,
         t.task_title as item,
         t.status,
         t.priority,
         t.due_date,
         coalesce(t.assigned_to_name, 'Unassigned') as assigned_to,
         coalesce(t.assigned_to_user_id = (select id from me), false) as is_mine,
         l.title as launch,
         'https://get-silo.com/v2/tasks.html?task=' || t.id as open_in_silo
    from public.launch_tasks t
    left join public.launch_calendar l on l.id = t.launch_id
   where t.status <> 'done'
  union all
  select 'Initiative',
         coalesce(i.item_title, i.channel) || ' (' || i.channel || ')',
         i.status,
         i.priority,
         i.scheduled_date,
         coalesce(nullif(btrim(i.owner), ''), 'Unassigned'),
         coalesce(lower(btrim(i.owner)) in ((select email from me), (select name from me)), false),
         l.title,
         case when i.launch_id is not null
              then 'https://get-silo.com/v2/launch-calendar.html?launch=' || i.launch_id
              else 'https://get-silo.com/v2/marketing-ops.html' end
    from public.launch_channel_items i
    left join public.launch_calendar l on l.id = i.launch_id
   where i.status <> 'live'
  union all
  select 'Payment request',
         coalesce(r.effective_vendor_name, 'Unknown vendor')
           || coalesce(' · $' || to_char(r.amount_due, 'FM999,999,990.00'), '')
           || coalesce(' · ' || r.request_type, ''),
         r.workflow_status,
         r.priority,
         r.due_date,
         case when r.workflow_status = 'needs_info' then 'Requester: ' || coalesce(r.requester_email, 'unknown')
              else coalesce(r.assigned_to_name, 'Unassigned') end,
         coalesce(case when r.workflow_status = 'needs_info' then r.created_by = (select id from me)
                       else r.assigned_to = (select id from me) end, false),
         null::text,
         'https://get-silo.com/v2/request_manager.html?request=' || r.id
    from public.payment_requests_v r
   where not r.completed
)
select i.work_type,
       i.item,
       i.status,
       i.priority,
       i.due_date,
       case when i.due_date is null then null else greatest((select d from today) - i.due_date, 0) end as days_overdue,
       i.assigned_to,
       i.is_mine,
       i.launch,
       i.open_in_silo
  from items i
 order by i.is_mine desc,
          (i.due_date < (select d from today)) desc nulls last,
          i.due_date nulls last,
          i.work_type,
          i.item$q$],
       updated_at = now()
 where id = 'c7000000-0000-4000-a000-000000000001';

do $$
declare
  r      record;
  guard  text;
  note   constant text := 'Counts the base table directly. NO DATA means the report changed and this check must be regenerated in the same migration.';
begin
  select * into r from public.silo_chat_saved_reports
   where id = 'c7000000-0000-4000-a000-000000000001' and source = 'system' and company_entity_id is null;
  if not found then
    raise exception 'Open work report missing: run 20261030060000_work_queue_reports.sql first';
  end if;
  guard := format('(select md5(queries_run::text || parameters::text) = %L from public.silo_chat_saved_reports where id = %L)',
                  md5(r.queries_run::text || r.parameters::text), r.id);
  delete from public.silo_report_tieouts where report_id = r.id;

  insert into public.silo_report_tieouts (report_id, name, kind, check_sql, tolerance, note) values
  (r.id, 'Open payment requests tie to payment_requests', 'reconciliation',
   format('with report as materialized (%s) select case when %s then count(*) filter (where work_type = ''Payment request'') end as left_value, '
     || '(select count(*) from public.payment_requests p where p.company_entity_id = (select public.active_company_id()) and not p.completed) as right_value from report',
     r.queries_run[1], guard), 0, note),
  (r.id, 'Open tasks tie to launch_tasks', 'reconciliation',
   format('with report as materialized (%s) select case when %s then count(*) filter (where work_type = ''Task'') end as left_value, '
     || '(select count(*) from public.launch_tasks t where t.company_entity_id = (select public.active_company_id()) and t.status <> ''done'') as right_value from report',
     r.queries_run[1], guard), 0, note),
  (r.id, 'Open initiatives tie to launch_channel_items', 'reconciliation',
   format('with report as materialized (%s) select case when %s then count(*) filter (where work_type = ''Initiative'') end as left_value, '
     || '(select count(*) from public.launch_channel_items i where i.company_entity_id = (select public.active_company_id()) and i.status <> ''live'') as right_value from report',
     r.queries_run[1], guard), 0, note);

  if (select count(*) from public.silo_report_tieouts
       where report_id in ('c7000000-0000-4000-a000-000000000001',
                           'c7000000-0000-4000-a000-000000000002',
                           'c7000000-0000-4000-a000-000000000003')) <> 7 then
    raise exception 'work-queue tie-outs: expected 7 checks across the three reports';
  end if;
end $$;
