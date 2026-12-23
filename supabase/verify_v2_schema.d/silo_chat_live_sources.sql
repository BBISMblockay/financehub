-- ── The live list of sources is the asker's own (20261223233000) ──
select
  case
    when to_regclass('public.silo_chat_progress') is null
      then 'MISSING: run 20261223233000_silo_chat_live_sources.sql'
    when not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.silo_chat_progress'))
      then 'CRITICAL: row security is off on silo_chat_progress'
    when has_table_privilege('anon', 'public.silo_chat_progress', 'select')
      then 'CRITICAL: anon can read silo_chat_progress'
    when exists (select 1 from pg_policy p
                  where p.polrelid = to_regclass('public.silo_chat_progress') and p.polpermissive
                    and (pg_get_expr(p.polqual, p.polrelid) not like '%created_by%auth.uid%'
                      or pg_get_expr(p.polqual, p.polrelid) not like '%active_company_id%'
                      or pg_get_expr(p.polwithcheck, p.polrelid) not like '%created_by%auth.uid%'
                      or pg_get_expr(p.polwithcheck, p.polrelid) not like '%active_company_id%'))
      then 'CRITICAL: silo_chat_progress is open to more than the asker'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'silo_chat_schema_catalog' and column_name = 'label')
      then 'MISSING: catalog labels, run 20261223233000_silo_chat_live_sources.sql'
    else 'ok'
  end as silo_chat_live_sources;
