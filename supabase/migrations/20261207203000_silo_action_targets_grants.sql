-- ---------------------------------------------------------------------------
-- The record of what a card did is writable by nobody but the server
-- (20261207203000).
--
-- 20261207180000 granted the browser exactly the six columns of
-- `silo_action_request_targets` it fills in:
--
--   grant insert (company_entity_id, action_id, capability,
--                 target_table, target_id, label) ... to authenticated;
--
-- That grant was ADDITIVE and therefore did nothing. Supabase's default
-- privileges on the `public` schema grant ALL on every new table to `anon`
-- and `authenticated`, so the table already carried table-wide INSERT,
-- UPDATE, DELETE and TRUNCATE for both roles -- `was` and `becomes`
-- included, which are SILO's own record of what a record held and what it was
-- moved to, and which an undo is built from. A grant cannot be narrowed by
-- adding a narrower one; the wide one has to be revoked.
--
-- Nothing was exploitable: RLS is the boundary and it held. The only INSERT
-- policy requires `was is null and becomes is null`, there is no UPDATE and no
-- DELETE policy at all, and `anon` has no policy on the table, so it could
-- neither read a row nor write one. What this migration closes is the second
-- line of defence: the day somebody adds an UPDATE policy for an unrelated
-- reason, the forged `was` becomes reachable, and nothing in the policy they
-- write would look wrong.
--
-- `verify_v2_schema.sql` has asserted the absence of these grants since
-- 20261207180000 ("a browser can write what a record held, so an undo can be
-- forged"); the nightly drift check is what found this. The guard was right
-- and the schema was wrong.
--
-- The parent table gets the same treatment. Its intended grants are
-- select, insert, update (20261205031000) -- a requester may cancel their own
-- proposed card -- and it carried DELETE and TRUNCATE for both roles, and
-- everything for `anon`, for the same reason. Those have no policy behind them
-- and so were already refused; they are surface, not a hole.
--
-- The definer functions that write `was` and `becomes`
-- (silo_action_record_write_begin, silo_action_apply_record_write,
-- silo_action_settle_record_write) run as the table owner and are unaffected,
-- as are the service role and the two SECURITY DEFINER triggers.
-- ---------------------------------------------------------------------------

revoke all on public.silo_action_request_targets from anon;
revoke all on public.silo_action_request_targets from authenticated;

grant select on public.silo_action_request_targets to authenticated;
grant insert (company_entity_id, action_id, capability, target_table, target_id, label)
  on public.silo_action_request_targets to authenticated;

revoke all on public.silo_action_requests from anon;
revoke all on public.silo_action_requests from authenticated;

grant select, insert, update on public.silo_action_requests to authenticated;
