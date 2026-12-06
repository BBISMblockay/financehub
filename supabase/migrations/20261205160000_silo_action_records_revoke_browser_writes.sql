-- The two tables 20261205150000 added carry Supabase's DEFAULT privileges, so
-- `authenticated` holds insert/update/delete on both. RLS is what refuses the
-- write today -- neither table has a write policy, and that is the tenant
-- boundary -- but the default grant is one policy away from being the only
-- thing standing between a browser and a row that says SILO created something
-- outside SILO. The money and authority tables in this database do not keep
-- those grants (affiliate_autopay_runs, billing_usage_settings), and these
-- belong in that class: a row in silo_action_external_records is SILO's record
-- of a write that happened in somebody else's system, and a row in
-- silo_action_capabilities declares what an outside action may DO.
--
-- Found by reading production after 20261205150000 merged, not by the tests:
-- PGlite has no default-privileges machinery, so the suite's "a browser may
-- not claim SILO created something" assertion passed for the wrong reason.
-- The suite now grants the tables the way production does before it asserts.
--
-- SELECT stays: the capability list and the external record are both read by
-- the page, through RLS.
revoke insert, update, delete, truncate on public.silo_action_external_records from authenticated;
revoke insert, update, delete, truncate on public.silo_action_capabilities from authenticated;
revoke all on public.silo_action_external_records from anon;
revoke all on public.silo_action_capabilities from anon;

comment on table public.silo_action_external_records is
  'What an approved action created outside SILO -- the id, the link, and the marker SILO put in the record so a lost reply can be found again. Written ONLY by the runner through silo_action_record_external()/silo_action_recover_unknown(); the browser has SELECT and nothing else (20261205160000), because a row here asserts that something happened in somebody else''s system. 20261205150000.';
