-- ── Connected-app answers are the asker's own (20261208110000) ──
-- A row can hold what one person's mailbox search returned. BROKEN means a
-- colleague in the same workspace could read it.
select
  case
    when to_regclass('public.silo_mcp_results') is null
      then 'ok: silo_mcp_results not present'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_mcp_results'))
      then 'BROKEN: silo_mcp_results has row level security off'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_mcp_results')
         and p.polcmd in ('r', '*')
         and pg_get_expr(p.polqual, p.polrelid) not ilike '%created_by = auth.uid()%')
      then 'MISSING: silo_mcp_results is readable workspace-wide (20261208110000 not applied)'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_mcp_results')
         and p.polcmd <> 'r')
      then 'BROKEN: silo_mcp_results has a policy that is not a read'
    when has_table_privilege('anon', to_regclass('public.silo_mcp_results'), 'select')
      then 'BROKEN: anon may read silo_mcp_results'
    else 'ok: connected-app answers are read by the person who asked'
  end as silo_mcp_results_owner_read;
