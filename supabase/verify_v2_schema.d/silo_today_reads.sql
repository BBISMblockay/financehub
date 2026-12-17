-- ── Today, SILO's read (20261217010000) ──
-- Table with RLS, no direct writes, functions not open to anon.
select case
  when to_regclass('public.silo_today_reads') is null then 'MISSING silo_today_reads'
  when not (select relrowsecurity from pg_class where oid = to_regclass('public.silo_today_reads')) then 'CRITICAL silo_today_reads RLS off'
  when has_table_privilege('authenticated', 'public.silo_today_reads', 'insert')
    or has_table_privilege('authenticated', 'public.silo_today_reads', 'update') then 'CRITICAL silo_today_reads writable by authenticated'
  when to_regprocedure('public.silo_today_read_claim(text,text,text)') is null
    or to_regprocedure('public.silo_today_read_finish(uuid,uuid)') is null
    or to_regprocedure('public.silo_today_read_acted(uuid,text)') is null then 'MISSING silo_today_read functions'
  when has_function_privilege('anon', 'public.silo_today_read_claim(text,text,text)', 'execute') then 'CRITICAL silo_today_read_claim open to anon'
  else 'OK' end as silo_today_reads;
