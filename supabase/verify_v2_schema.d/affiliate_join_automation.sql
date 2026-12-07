-- ── Affiliate joining without a person in the middle (20261207200000) ─────
-- The switch, and the two functions' own guards. Each predicate below is a
-- way an application could be approved that nobody chose: the flag missing
-- (so every program reads as automatic to a later edit), a client able to
-- call the approver itself, or the source/decided guards gone -- any of which
-- would let a public form approve a creator a search found, or re-invite a
-- partner the brand ended.
select
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_programs'
                        and column_name = 'auto_approve_applications')
      then 'MISSING: affiliate_programs.auto_approve_applications (20261207200000 not applied)'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliates'
                        and column_name = 'payout_ask_at')
      then 'MISSING: affiliates.payout_ask_at (20261207200000 not applied)'
    when to_regprocedure('public.affiliate_portal_auto_approve(uuid, uuid)') is null
      then 'MISSING: affiliate_portal_auto_approve'
    when to_regprocedure('public.affiliate_claim_payout_detail_asks(integer)') is null
      then 'MISSING: affiliate_claim_payout_detail_asks'
    when has_function_privilege('anon', 'public.affiliate_portal_auto_approve(uuid, uuid)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_portal_auto_approve(uuid, uuid)', 'execute')
      then 'CRITICAL: a client can approve applications itself'
    when has_function_privilege('anon', 'public.affiliate_claim_payout_detail_asks(integer)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_claim_payout_detail_asks(integer)', 'execute')
      then 'CRITICAL: a client can claim the payout-detail asks'
    when position('not_an_application' in coalesce(
           pg_get_functiondef(to_regprocedure('public.affiliate_portal_auto_approve(uuid, uuid)')), '')) = 0
      then 'CRITICAL: auto-approval no longer refuses a prospect a search found'
    when position('already_decided' in coalesce(
           pg_get_functiondef(to_regprocedure('public.affiliate_portal_auto_approve(uuid, uuid)')), '')) = 0
      then 'CRITICAL: auto-approval no longer refuses a prospect someone already decided'
    when position('already_an_affiliate' in coalesce(
           pg_get_functiondef(to_regprocedure('public.affiliate_portal_auto_approve(uuid, uuid)')), '')) = 0
      then 'CRITICAL: auto-approval could re-invite someone who already has a record'
    when position('affiliate_outreach_can_contact' in coalesce(
           pg_get_functiondef(to_regprocedure('public.affiliate_portal_auto_approve(uuid, uuid)')), '')) = 0
      then 'CRITICAL: auto-approval no longer asks the do-not-contact list'
    when position('payout_ask_at = now()' in coalesce(
           pg_get_functiondef(to_regprocedure('public.affiliate_claim_payout_detail_asks(integer)')), '')) = 0
      then 'CRITICAL: the payout-detail ask is not claimed, so a re-run would ask twice'
    else 'ok'
  end as affiliate_join_automation;
