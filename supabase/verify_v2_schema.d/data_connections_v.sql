-- ── data_connections_v (20261222190000) ──
-- Ask SILO's read of which data sources are connected. Invoker, so each
-- source's own policy applies; unhidden in the catalog; never readable by anon.
select
  case
    when to_regclass('public.data_connections_v') is null
      then 'MISSING: data_connections_v (20261222190000 not applied)'
    when not exists (select 1 from pg_class where oid = 'public.data_connections_v'::regclass
                      and coalesce(reloptions, '{}') @> array['security_invoker=true'])
      then 'CRITICAL: data_connections_v is not security_invoker -- every workspace sees every connection'
    when has_table_privilege('anon', 'public.data_connections_v', 'select')
      then 'CRITICAL: anon can read data_connections_v'
    when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'data_connections_v'
                  and column_name ~ '(token|secret|credential)')
      then 'CRITICAL: data_connections_v exposes a token or secret column'
    when not exists (select 1 from public.silo_chat_schema_catalog where relname = 'data_connections_v' and not is_hidden)
      then 'MISSING: data_connections_v catalog row (Ask SILO cannot read it)'
    else 'ok'
  end as data_connections_view;
