-- ── The catalog honours per-workspace off switches (20261219061000) ──
select case
  when to_regprocedure('public.silo_operation_catalog(text)') is null then 'MISSING silo_operation_catalog'
  when position('silo_operation_off_for_me' in coalesce(pg_get_functiondef(to_regprocedure('public.silo_operation_catalog(text)')), '')) = 0
    then 'MISSING 20261219061000 off-switch rule in silo_operation_catalog'
  when position('v_viewer' in coalesce(pg_get_functiondef(to_regprocedure('public.silo_operation_catalog(text)')), '')) = 0
    then 'MISSING viewer reads-only rule in silo_operation_catalog'
  else 'OK' end as catalog_honours_switches;
