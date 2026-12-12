-- ── The workspace's own registered application (20261211220000) ──
-- The one place SILO deliberately shares a client secret between people, so
-- what matters is what is NOT shared. BROKEN means the browser can read the
-- secret, or write the table directly.
select
  case
    when to_regclass('public.silo_mcp_workspace_clients') is null
      then 'MISSING: silo_mcp_workspace_clients not present (20261211220000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_mcp_workspace_clients'))
      then 'BROKEN: silo_mcp_workspace_clients has row level security off'
    when has_column_privilege('authenticated', to_regclass('public.silo_mcp_workspace_clients'), 'client_secret', 'select')
      then 'BROKEN: the browser may read the workspace application secret'
    when has_column_privilege('anon', to_regclass('public.silo_mcp_workspace_clients'), 'client_id', 'select')
      then 'BROKEN: anon may read the workspace application'
    when not has_column_privilege('authenticated', to_regclass('public.silo_mcp_workspace_clients'), 'client_id', 'select')
      then 'BROKEN: nobody may see whether an application is set up, so Sign in cannot be offered'
    when has_table_privilege('authenticated', to_regclass('public.silo_mcp_workspace_clients'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_mcp_workspace_clients'), 'update')
      or has_table_privilege('authenticated', to_regclass('public.silo_mcp_workspace_clients'), 'delete')
      then 'BROKEN: the browser may write the workspace application directly'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_mcp_workspace_clients')
         and (p.polcmd <> 'r'
              or pg_get_expr(p.polqual, p.polrelid) not ilike '%active_company_id()%'))
      then 'BROKEN: a policy on silo_mcp_workspace_clients is not a workspace-scoped read'
    when to_regprocedure('public.silo_mcp_workspace_client_save(text,text,text,text,text)') is null
      then 'MISSING: silo_mcp_workspace_client_save is not there'
    when pg_get_functiondef(to_regprocedure('public.silo_mcp_workspace_client_save(text,text,text,text,text)')) not ilike '%is_admin_user()%'
      then 'BROKEN: anyone may save the application the whole workspace signs in with'
    when to_regprocedure('public.silo_mcp_workspace_client_apply(uuid,uuid,text,text,text,text,text)') is null
      then 'MISSING: the shared rotation rule silo_mcp_workspace_client_apply is not there'
    when pg_get_functiondef(to_regprocedure('public.silo_mcp_workspace_client_apply(uuid,uuid,text,text,text,text,text)')) not ilike '%no_binding%'
      then 'BROKEN: an application may be saved without the authorization server and redirect it was registered against'
    when has_function_privilege('authenticated', to_regprocedure('public.silo_mcp_workspace_client_apply(uuid,uuid,text,text,text,text,text)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.silo_mcp_workspace_client_put(uuid,uuid,text,text,text,text,text)'), 'execute')
      then 'BROKEN: a browser may store an application for any workspace it names'
    when pg_get_functiondef(to_regprocedure('public.silo_mcp_workspace_client_apply(uuid,uuid,text,text,text,text,text)')) not ilike '%client_id = excluded.client_id%'
      then 'BROKEN: a rotated client id may inherit the previous application''s secret'
    when to_regprocedure('public.silo_mcp_workspace_client_forget(text)') is null
      then 'MISSING: silo_mcp_workspace_client_forget is not there'
    when has_function_privilege('anon', to_regprocedure('public.silo_mcp_workspace_client_forget(text)'), 'execute')
      then 'BROKEN: anon may call silo_mcp_workspace_client_forget (20261212004500 not applied)'
    when pg_get_functiondef(to_regprocedure('public.silo_mcp_workspace_client_forget(text)')) not ilike '%row_count%'
      then 'BROKEN: forgetting an application does not report whether anything went'
    else 'ok: the workspace application is shared without its secret'
  end as mcp_workspace_clients;
