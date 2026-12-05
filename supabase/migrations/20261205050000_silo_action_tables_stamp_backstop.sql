-- The company-stamp backstop for the three Ask SILO action tables.
--
-- 20261205031000 created four tables with company_entity_id and called
-- attach_stamp_company_entity_id_triggers() in the MIDDLE of the file, right
-- after silo_mcp_connections and BEFORE silo_action_requests,
-- silo_action_runs and silo_mcp_results existed. The helper only visits the
-- tables present when it runs, so connections got the trigger and the other
-- three did not -- which the daily drift check found as check 6/#9
-- ("MISSING -- run attach_stamp_company_entity_id_triggers()").
--
-- Nothing was written wrong: every insert path already stamps the company
-- itself (withCompany in the page, the definer RPCs, the runner's service
-- role). The trigger is the backstop for the path that forgets, which is why
-- supabase/CLAUDE.md asks for it, and why that call belongs LAST in a
-- migration that creates tables.
--
-- One idempotent call: the helper skips every table already bound correctly,
-- so it takes no locks where there is nothing to do.

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'attach_stamp_company_entity_id_triggers') then
    perform public.attach_stamp_company_entity_id_triggers();
  end if;
end $$;
