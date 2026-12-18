-- ── Beacon recurring reviews (20261218050000) ──
-- Beacon recurring reviews: owner-scoped reads, no raw client writes or clock controls.
select case
  when to_regclass('public.beacon_review_schedules') is null or to_regclass('public.beacon_review_runs') is null
    then 'MISSING Beacon recurring reviews'
  when to_regprocedure('public.beacon_review_prepare_due(timestamptz)') is null
    or to_regprocedure('public.beacon_review_tick()') is null
    or to_regprocedure('public.beacon_review_schedule_save(uuid,text,integer,time,text,boolean)') is null
    then 'MISSING Beacon recurring review functions'
  when exists (select 1 from pg_class where oid in (to_regclass('public.beacon_review_schedules'),to_regclass('public.beacon_review_runs'))
    and not relrowsecurity)
    then 'CRITICAL Beacon recurring reviews have RLS off'
  when exists (select 1 from (values ('public.beacon_review_schedules'),('public.beacon_review_runs')) t(name)
    cross join (values ('anon'),('authenticated')) u(role)
    cross join (values ('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) p(priv)
    where has_table_privilege(u.role,t.name,p.priv))
    or has_table_privilege('anon','public.beacon_review_schedules','SELECT')
    or has_table_privilege('anon','public.beacon_review_runs','SELECT')
    then 'CRITICAL Beacon recurring review tables have unexpected client privileges'
  when has_function_privilege('authenticated','public.beacon_review_prepare_due(timestamptz)','EXECUTE')
    or has_function_privilege('anon','public.beacon_review_prepare_due(timestamptz)','EXECUTE')
    or has_function_privilege('authenticated','public.beacon_review_tick()','EXECUTE')
    or has_function_privilege('anon','public.beacon_review_tick()','EXECUTE')
    or has_function_privilege('anon','public.beacon_review_schedule_save(uuid,text,integer,time,text,boolean)','EXECUTE')
    then 'CRITICAL Beacon recurring reviews expose a private clock or authorization operation'
  when not exists (select 1 from public.silo_cron_jobs where job_key='silo_beacon_review_prepare')
    then 'MISSING Beacon recurring review scheduler manifest entry'
  else 'OK Beacon recurring reviews are prepared by the database clock, private and read-only to clients'
end as beacon_recurring_reviews;
