-- A fixed app-page key, not a redirect URL supplied by the caller.
alter table public.silo_mcp_oauth_states
  drop constraint silo_mcp_oauth_states_return_page,
  add constraint silo_mcp_oauth_states_return_page
    check (return_page in ('silo-chat', 'integrations', 'affiliates', 'beacon'));
