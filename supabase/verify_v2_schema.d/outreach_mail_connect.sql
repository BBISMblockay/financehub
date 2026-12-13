-- ── Affiliate Studio connects a mailbox in place (20261213010000) ──
-- MISSING means Connect in Studio would fail at the sign-in start (the return
-- page is refused) or Studio has no vendor to offer.
select
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'silo_mcp_catalog' and column_name = 'offers')
      then 'MISSING: silo_mcp_catalog.offers not present (20261213010000 not applied)'
    when not exists (select 1 from pg_constraint
                      where conname = 'silo_mcp_oauth_states_return_page'
                        and pg_get_constraintdef(oid) ilike '%affiliates%')
      then 'MISSING: a sign-in cannot return to Affiliate Studio (20261213010000 not applied)'
    else 'ok'
  end as outreach_mail_connect;
