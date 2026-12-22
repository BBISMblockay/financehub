-- The connector's save_dashboard tool is the catalog's "edit a dashboard".
--
-- Every tool the MCP server offers is an alias of exactly one operation, which
-- is how a workspace switching that operation off also switches off the tool
-- (silo_api_write_switch_check(), 20261222210000). Re-runnable.
update public.silo_action_capabilities
   set mcp_aliases = array_append(coalesce(mcp_aliases, '{}'), 'save_dashboard')
 where capability = 'edit_dashboard'
   and not ('save_dashboard' = any(coalesce(mcp_aliases, '{}')));
