-- ── Vendor send proof (20261216213000) ──
-- Catalog reads only: a plain table reference resolves at PLAN time.
select
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'silo_mcp_catalog'
                        and column_name = 'sent_on_id')
      then 'MISSING: silo_mcp_catalog.sent_on_id (20261216213000 not applied) -- every Gmail send stays "not confirmed" and must be marked by hand'
    else 'ok'
  end as mcp_catalog_sent_on_id;
