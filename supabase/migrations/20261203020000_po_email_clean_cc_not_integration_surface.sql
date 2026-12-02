-- 20261203020000_po_email_clean_cc_not_integration_surface.sql
--
-- 20261203010000 granted EXECUTE on public.po_email_clean_cc(text[]) to
-- silo_integration as well as authenticated. That is wrong, and the drift
-- check said so on the merge that applied it: the integration role's EXECUTE
-- list IS the developer API's surface, and nothing outside the silo_api_*
-- functions belongs on it.
--
-- The grant was never needed. The only place a connection reaches this helper
-- is inside silo_api_mark_po_email_sent and silo_api_po_emails_to_send, which
-- are SECURITY DEFINER: the body runs with the owner's privileges, so the
-- caller's own EXECUTE on a function it calls is not checked. The browser
-- keeps its grant, because the Factories page's own trigger path runs as the
-- person (and a CHECK constraint evaluates the helper as the writer).
--
-- Idempotent, and no transaction control of its own (auto-apply wraps it).

revoke execute on function public.po_email_clean_cc(text[]) from silo_integration;

-- Confirm it, so a re-apply of the earlier file cannot leave this red.
do $$
begin
  if has_function_privilege('silo_integration', 'public.po_email_clean_cc(text[])', 'execute') then
    raise exception 'po_email_clean_cc is still on the integration surface';
  end if;
  if not has_function_privilege('authenticated', 'public.po_email_clean_cc(text[])', 'execute') then
    raise exception 'the browser can no longer normalise a cc list';
  end if;
end $$;
