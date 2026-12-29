-- ── MCP dashboard upgrade notice (20261229173800) ──
-- A release notice is personal, company-scoped, and never opens an OAuth flow itself.
-- Later MCP releases have their own event keys and do not invalidate this one.
select case
  when exists (select 1 from public.silo_notifications where event_key='mcp-dashboard-tools-2026-12-22'
    and (kind is distinct from 'mcp.new_tools' or target_user_id is null or department is not null
      or url is distinct from '/v2/settings-connect-ai.html#mcp-upgrade'))
    then 'BROKEN: this MCP upgrade release notice is not personal or has the wrong destination'
  when exists (select 1 from public.silo_notifications where event_key='mcp-dashboard-tools-2026-12-22'
    group by company_entity_id,target_user_id,event_key having count(*)>1)
    then 'BROKEN: duplicate MCP upgrade notice for the same person and workspace'
  else 'ok'
end as mcp_dashboard_upgrade_notice;
