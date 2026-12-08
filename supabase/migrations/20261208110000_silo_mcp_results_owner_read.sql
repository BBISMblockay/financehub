-- What a connected app answered is the business of the person who asked.
--
-- silo_mcp_results keeps every answer a connected server gave: the tool list
-- of a connection, and since reads started coming back whole, the CONTENT of a
-- read (a mailbox search holds subjects and senders). Its read policy was
-- "anyone in the workspace", while a connection is one person's own
-- (silo_mcp_connections: owner_user_id = auth.uid(), or no owner for one that
-- is deliberately shared). So a colleague could read another person's search
-- results with a direct query.
--
-- Now:
--   * any row: readable by the person it was fetched for (created_by);
--   * a connection's TOOL LIST only: also readable by whoever may use that
--     connection, which is what silo_mcp_connections_v already decides. A
--     shared connection's tools stay visible to the people sharing it; the
--     content one of them read through it does not.
--
-- Writers are unchanged (service role only; no insert/update/delete policy).
-- Re-runnable: drop policy if exists, then create.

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
