-- A stored connected-app answer belongs to whoever asked for it.
--
-- WHY THIS FILE HAS THIS VERSION. It first merged as 20261208110000 (#1619).
-- Another migration claimed that same version and merged minutes earlier
-- (marketing_mer_daily_pushdown, #1617), so production already had the
-- version on record and the apply step SKIPPED this file: the run was green
-- and the policy below never ran. Nothing was half-applied. The file is
-- re-issued here under a version nobody holds, unchanged in what it does.
--
-- WHAT IT DOES. silo_mcp_results stores every answer a connected server
-- gave. Reading it used to need only membership of the workspace, although
-- a connection is personal, and a mailbox search now comes back with real
-- content. After this:
--   1. a row is visible to the user recorded in created_by, inside the
--      active company;
--   2. a row whose tool_name is 'tools/list' is additionally visible to
--      anyone silo_mcp_connections_v lets use that connection, because the
--      chat and the runner read tool lists as the caller.
-- Only the service role writes. Safe to run again.

drop policy if exists silo_mcp_results_select on public.silo_mcp_results;

create policy silo_mcp_results_select on public.silo_mcp_results
  for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      created_by = auth.uid()
      or (
        tool_name = 'tools/list'
        and exists (
          select 1 from public.silo_mcp_connections_v v
           where v.id = silo_mcp_results.connection_id
        )
      )
    )
  );

comment on policy silo_mcp_results_select on public.silo_mcp_results is
  'A stored answer is read by the person it was fetched for. A tool list is also read by anyone who may use its connection (silo_mcp_connections_v). Never workspace-wide: a read can hold mailbox content.';
