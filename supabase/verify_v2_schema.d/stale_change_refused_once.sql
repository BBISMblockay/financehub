-- ── A stale change is refused once, never retried forever (20261230070000) ──
select 'Stale changes refused once' as check_name,
  coalesce('BROKEN: raises 40001, which PostgREST retries forever; use PT409: '
    || (select string_agg(p.proname, ', ' order by p.proname) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.prosrc ~* 'errcode\s*=\s*''40001'''), 'ok') as result;
