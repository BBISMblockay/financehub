-- ── Today, live: event sources and events (20261214070000, 20261214090000) ──
-- An event row is visible to the whole workspace, so it must carry no record
-- content and only the trigger may write it. Reads catalogs only: a plain
-- table reference resolves at PLAN time and would abort this file between a
-- merge and its apply.
select
  case
    when to_regclass('public.silo_today_event_sources') is null
      or to_regclass('public.silo_today_events') is null
      then 'MISSING: Today event tables (20261214070000 not applied)'
    when exists (select 1 from pg_class c
                  where c.oid in (to_regclass('public.silo_today_event_sources'), to_regclass('public.silo_today_events'))
                    and not c.relrowsecurity)
      then 'BROKEN: a Today event table has RLS off'
    when exists (select 1 from pg_policy p
                  where p.polrelid in (to_regclass('public.silo_today_event_sources'), to_regclass('public.silo_today_events'))
                    and p.polcmd <> 'r')
      then 'BROKEN: a write policy on Today events or their sources'
    when has_table_privilege('authenticated', to_regclass('public.silo_today_events'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_events'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_event_sources'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_today_event_sources'), 'update')
      then 'BROKEN: authenticated can write Today events or their sources'
    when has_table_privilege('anon', to_regclass('public.silo_today_events'), 'select')
      then 'BROKEN: anon can read Today events'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = to_regclass('public.silo_today_events') and p.polcmd = 'r'
                        and pg_get_expr(p.polqual, p.polrelid) like '%active_company_id()%')
      then 'BROKEN: Today events are not scoped to the active company'
    when exists (select 1 from pg_attribute a
                  where a.attrelid = to_regclass('public.silo_today_events') and not a.attisdropped
                    and a.attname in ('record_key', 'record_name', 'title', 'amount', 'actor', 'created_by'))
      then 'BROKEN: a Today event carries record content -- it is read by the whole workspace'
    when has_function_privilege('authenticated', 'public.silo_today_attach_event_triggers()', 'execute')
      or has_function_privilege('anon', 'public.silo_today_attach_event_triggers()', 'execute')
      then 'BROKEN: a browser can re-attach Today event triggers'
    when exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'silo_today_events')
      then 'BROKEN: Today events are not published to Realtime -- the canvas goes stale'
    when to_regprocedure('public.silo_today_strip_stamps(jsonb)') is null
      then 'MISSING: silo_today_strip_stamps (20261214090000 not applied) -- every sync batch reads as an update'
    when to_regclass('public.payment_requests') is not null
     and not exists (select 1 from pg_trigger t
                      where t.tgrelid = to_regclass('public.payment_requests') and t.tgname = 'silo_today_event_upd')
      then 'BROKEN: payment_requests has no Today event trigger'
    else 'ok'
  end as silo_today_events;
