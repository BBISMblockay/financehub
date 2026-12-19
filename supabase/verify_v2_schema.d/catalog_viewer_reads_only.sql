-- ── The catalog offers a viewer reads only (20261219050000) ──
select case
  when to_regprocedure('public.silo_operation_catalog(text)') is null then 'MISSING silo_operation_catalog'
  when position('v_viewer' in coalesce(pg_get_functiondef(to_regprocedure('public.silo_operation_catalog(text)')), '')) = 0
    then 'MISSING 20261219050000 viewer reads-only rule in silo_operation_catalog'
  else 'OK' end as catalog_viewer_reads_only;
