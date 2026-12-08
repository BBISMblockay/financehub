-- ── A directory row's extra authorize parameters (20261208220000) ──
-- BROKEN means a row could set a parameter that secures the sign-in itself.
select
  case
    when to_regclass('public.silo_mcp_catalog') is null
      then 'ok: silo_mcp_catalog not present'
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.silo_mcp_catalog')
         and a.attname = 'authorize_params' and not a.attisdropped)
      then 'MISSING: silo_mcp_catalog.authorize_params (20261208220000 not applied)'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.silo_mcp_catalog')
         and c.conname = 'silo_mcp_catalog_authorize_params_ok' and c.convalidated)
      then 'BROKEN: silo_mcp_catalog.authorize_params is unchecked'
    when to_regprocedure('public.silo_mcp_authorize_params_ok(jsonb)') is null
      then 'BROKEN: silo_mcp_authorize_params_ok(jsonb) is gone'
    when (select p.prosrc from pg_proc p
           where p.oid = to_regprocedure('public.silo_mcp_authorize_params_ok(jsonb)'))
         not like '%redirect_uri%'
      then 'BROKEN: the authorize-parameter check no longer refuses the parameters SILO sets'
    else 'ok: directory rows may add authorize parameters, never replace SILO''s'
  end as silo_mcp_catalog_authorize_params;
