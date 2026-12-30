-- ── A stale change is refused once, never retried forever (20261230070000) ──
select 'Stale changes refused once' as check_name,
  coalesce('BROKEN: raises a code PostgREST retries forever; use PT409: '
    || (select string_agg(p.proname, ', ' order by p.proname) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and regexp_replace(p.prosrc, '^\s*--.*$', '', 'gn') ~* 'errcode\s*=\s*''(40001|40P01)''|raise\s+(exception\s+)?sqlstate\s+''(40001|40P01)''|errcode\s*=\s*''?(serialization_failure|deadlock_detected)|raise\s+(exception\s+)?(serialization_failure|deadlock_detected)'), 'ok') as result;
