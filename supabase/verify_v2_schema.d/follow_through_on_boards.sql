-- ── SILO follows up from a board (20261223080000) ──
select
  case
    when to_regprocedure('public.beacon_assign_po(uuid,uuid,uuid)') is null
      or not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.silo_record_types') and a.attname = 'waiting_query' and not a.attisdropped)
      or not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.po_headers') and a.attname = 'assigned_over' and not a.attisdropped)
      then 'MISSING: run 20261223080000_follow_through_on_boards.sql'
    when has_function_privilege('anon', to_regprocedure('public.beacon_assign_po(uuid,uuid,uuid)'), 'execute')
      then 'CRITICAL: anon can give a purchase order to someone'
    when exists (select 1 from pg_proc p where p.prosecdef and p.oid = to_regprocedure('public.beacon_assign_po(uuid,uuid,uuid)'))
      then 'BROKEN: giving a purchase order no longer runs as the person'
    else 'ok'
  end as follow_through_on_boards;
