-- ── A tracker's new emailed answers are told (20261230080000) ──
select 'Tracker reply notice' as check_name,
  case
    when not exists (select 1 from pg_attribute where attrelid = to_regclass('public.silo_build_told') and attname = 'answer' and not attisdropped)
      then 'MISSING: 20261230080000_tracker_reply_notice.sql is owed'
    when coalesce(pg_get_functiondef(to_regprocedure('public.silo_build_store_run_v2(uuid,integer,jsonb,text,text,integer)')), '') not like '%v_reply%'
      then 'BROKEN: a later create or replace of silo_build_store_run_v2() dropped the notice for a new answer'
    else 'ok'
  end as result;
