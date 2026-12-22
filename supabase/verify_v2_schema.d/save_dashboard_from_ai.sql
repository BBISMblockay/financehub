-- ── Saving a dashboard from a person's own AI (20261222210000) ──
-- The kept SQL is private to its author, the save is for approved connections
-- only, and what it makes is private.
select
  case
    when to_regclass('public.silo_api_kept_queries') is null
      or to_regprocedure('public.silo_api_save_dashboard(jsonb,text,uuid)') is null
      or to_regprocedure('public.silo_api_kept_queries(uuid[])') is null
      then 'MISSING: run 20261222210000_save_dashboard_from_ai.sql'
    when not (select relrowsecurity from pg_class where oid = to_regclass('public.silo_api_kept_queries'))
      or has_table_privilege('authenticated', to_regclass('public.silo_api_kept_queries'), 'select')
      or has_table_privilege('silo_integration', to_regclass('public.silo_api_kept_queries'), 'select')
      or has_table_privilege('anon', to_regclass('public.silo_api_kept_queries'), 'select')
      then 'CRITICAL: a client role can read other people''s kept SQL'
    when has_function_privilege('anon', to_regprocedure('public.silo_api_save_dashboard(jsonb,text,uuid)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.silo_api_save_dashboard(jsonb,text,uuid)'), 'execute')
      or has_function_privilege('silo_revoked', to_regprocedure('public.silo_api_save_dashboard(jsonb,text,uuid)'), 'execute')
      then 'CRITICAL: silo_api_save_dashboard is reachable without an approved connection'
    when not has_function_privilege('silo_integration', to_regprocedure('public.silo_api_save_dashboard(jsonb,text,uuid)'), 'execute')
      then 'BROKEN: an approved connection cannot run silo_api_save_dashboard'
    when pg_get_functiondef(to_regprocedure('public.silo_api_save_dashboard(jsonb,text,uuid)')) not like '%silo_api_require_scope(''reports:write'')%'
      or pg_get_functiondef(to_regprocedure('public.silo_api_kept_queries(uuid[])')) not like '%silo_api_require_scope(''reports:write'')%'
      then 'CRITICAL: saving no longer checks reports:write'
    when pg_get_functiondef(to_regprocedure('public.silo_api_consent(text,text[])')) not like '%''reports:write''%'
      then 'MISSING: consent does not offer reports:write'
    when pg_get_functiondef(to_regprocedure('public.silo_api_path_allowed()')) not like '%/rpc/silo_api_save_dashboard%'
      or pg_get_functiondef(to_regprocedure('public.silo_api_path_allowed()')) not like '%/rpc/silo_api_kept_queries%'
      then 'BROKEN: the path allowlist does not admit the save'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'dashboards_v' and column_name = 'made_in')
      then 'MISSING: dashboards_v does not say where a dashboard was made'
    when not exists (select 1 from public.silo_action_capabilities where 'save_dashboard' = any(mcp_aliases))
      then 'MISSING: run 20261222210100_save_dashboard_catalog_alias.sql'
    else 'ok'
  end as save_dashboard_from_ai;
