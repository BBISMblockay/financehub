-- ── Tracker findings and handing a record over (20261229190000) ──
-- Catalogs only, so this still parses between the merge and the apply.
with f(sig) as (values ('public.silo_handoff_send(uuid,uuid,text,date,text,text,text)'), ('public.silo_handoff_change(uuid,text,integer,uuid)'),
                       ('public.silo_handoff_can_open(uuid,text,text)'), ('public.silo_my_items()')),
inner_only(sig) as (values ('public.silo_person_can_open(uuid,uuid,text,text)'), ('public.silo_build_store_run_v2(uuid,integer,jsonb,text,text,integer)'),
                           ('public.silo_notice_over(uuid,text,uuid,text,uuid)'))
select 'Tracker findings and handoffs' as check_name,
  case
    when exists (select 1 from f where to_regprocedure(sig) is null) or to_regclass('public.silo_build_told') is null
      or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.silo_builds') and attname = 'notify' and not attisdropped)
      then 'MISSING: 20261229190000_tracker_findings_and_handoffs.sql is owed'
    when exists (select 1 from f where has_function_privilege('anon', to_regprocedure(sig), 'execute'))
      then 'CRITICAL: anon can hand work over or read who has it'
    when exists (select 1 from inner_only where has_function_privilege('authenticated', to_regprocedure(sig), 'execute') or has_function_privilege('anon', to_regprocedure(sig), 'execute'))
      then 'CRITICAL: a signed-in person can ask who may open a record, or store a tracker run'
    when exists (select 1 from pg_class where oid = to_regclass('public.silo_build_told') and not relrowsecurity)
      then 'CRITICAL: silo_build_told has no row level security'
    when (select count(*) from pg_trigger where not tgisinternal and tgenabled <> 'D' and tgname in ('zz_silo_task_record_guard', 'zz_notify_po_assigned')) <> 2
      then 'BROKEN: a task can carry a record its new person cannot open, or a purchase order is given with no notice'
    when pg_get_functiondef(to_regprocedure('public.tg_notify_payment_request()')) not like '%payment_request.approved%'
      or pg_get_functiondef(to_regprocedure('public.tg_notify_payment_request()')) not like '%silo_handoff_actor%'
      then 'BROKEN: a later create or replace of tg_notify_payment_request() dropped one of its notices'
    -- silo_person_can_open() says these two policies again for somebody else.
    when not exists (select 1 from pg_policy where polrelid = to_regclass('public.payment_requests') and polname = 'payment_requests_active_select'
           and regexp_replace(pg_get_expr(polqual, polrelid), '\s|public\.', '', 'g') like '%AND((created_by=(SELECTauth.uid()ASuid))ORcurrent_user_can_manage_payment_requests()OR(SELECTis_admin_user()ASis_admin_user)))')
      or not exists (select 1 from pg_policy where polrelid = to_regclass('public.po_headers') and polname = 'po_headers_active_select'
           and regexp_replace(pg_get_expr(polqual, polrelid), '\s|public\.', '', 'g') like '%AND((SELECTis_admin_user()ASis_admin_user)OR(created_by=(SELECTauth.uid()ASuid))))')
      then 'CHECK: who may read bills or purchase orders changed; silo_person_can_open() must say the same'
    else 'ok'
  end as result;
