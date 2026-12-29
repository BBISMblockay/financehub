-- A release notice is personal, company-scoped, and never opens an OAuth flow itself.
select case
  when exists (select 1 from public.silo_notifications where kind='mcp.new_tools'
    and (target_user_id is null or department is not null
      or url is distinct from '/v2/settings-connect-ai.html#mcp-upgrade'
      or event_key is distinct from 'mcp-dashboard-tools-2026-12-22'))
    then 'BROKEN: this MCP upgrade release notice is not personal or has the wrong destination'
  when exists (select 1 from public.silo_notifications where kind='mcp.new_tools'
    group by company_entity_id,target_user_id,event_key having count(*)>1)
    then 'BROKEN: duplicate MCP upgrade notice for the same person and workspace'
  else 'ok'
end as mcp_dashboard_upgrade_notice;
