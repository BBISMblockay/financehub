-- ── A kept query's blank column keeps its earlier type (20261223003000) ──
select
  case
    when to_regprocedure('public.silo_api_merge_columns(jsonb,jsonb)') is null
      or pg_get_functiondef(to_regprocedure('public.silo_api_keep_query(text,jsonb,jsonb,json,integer,integer)')) not like '%silo_api_merge_columns(%'
      then 'MISSING: run 20261223003000_kept_query_blank_columns.sql'
    when has_function_privilege('anon', to_regprocedure('public.silo_api_keep_query(text,jsonb,jsonb,json,integer,integer)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.silo_api_keep_query(text,jsonb,jsonb,json,integer,integer)'), 'execute')
      or has_function_privilege('silo_integration', to_regprocedure('public.silo_api_keep_query(text,jsonb,jsonb,json,integer,integer)'), 'execute')
      then 'CRITICAL: a client role can write kept queries directly'
    when not has_function_privilege('silo_api_exec', to_regprocedure('public.silo_api_keep_query(text,jsonb,jsonb,json,integer,integer)'), 'execute')
      then 'BROKEN: the query tool can no longer keep a query'
    else 'ok'
  end as kept_query_blank_columns;
