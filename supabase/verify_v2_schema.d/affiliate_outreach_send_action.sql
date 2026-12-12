-- ── SILO sends affiliate outreach from the person's own mailbox (20261212010000) ──
-- BROKEN means a schedule or a browser could mint links or record sends that
-- nobody approved, or that the approval no longer checks who manages the program.
select
  case
    when to_regprocedure('public.silo_action_may_send_affiliate_outreach(uuid,uuid,uuid)') is null
      then 'MISSING: silo_action_may_send_affiliate_outreach (20261212010000 not applied)'
    when pg_get_functiondef(to_regprocedure('public.silo_action_authority_ok(uuid,uuid,text,uuid,uuid)')) not ilike '%silo_action_may_send_affiliate_outreach%'
      then 'BROKEN: approving an outreach card checks nobody''s authority'
    when pg_get_functiondef(to_regprocedure('public.silo_action_may_send_affiliate_outreach(uuid,uuid,uuid)')) not ilike '%auth.uid()%'
      then 'BROKEN: an outreach send may be approved without a person''s own session (a schedule could send it)'
    when pg_get_functiondef(to_regprocedure('public.silo_action_may_send_affiliate_outreach(uuid,uuid,uuid)')) not ilike '%can_manage_affiliate_program%'
      then 'BROKEN: anyone may approve outreach for a program they do not manage'
    when to_regprocedure('public.silo_action_outreach_claim(uuid)') is null
      or to_regprocedure('public.silo_action_outreach_mark_sent(uuid,text,text)') is null
      or to_regprocedure('public.silo_action_outreach_release(uuid,uuid)') is null
      then 'MISSING: an outreach claim, release or mark-sent function'
    when has_function_privilege('anon', to_regprocedure('public.silo_action_outreach_claim(uuid)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.silo_action_outreach_mark_sent(uuid,text,text)'), 'execute')
      then 'BROKEN: anon may mint outreach links or record sends'
    when pg_get_functiondef(to_regprocedure('public.silo_action_outreach_claim(uuid)')) not ilike '%already_has_link%'
      then 'BROKEN: a claim may mint a second link over one that may already be in somebody''s inbox'
    when pg_get_functiondef(to_regprocedure('public.silo_action_outreach_card(uuid)')) not ilike '%approved_by is distinct from auth.uid()%'
      then 'BROKEN: somebody other than the approver may send an outreach card'
    else 'ok: affiliate outreach is sent only on a person''s own approved card'
  end as affiliate_outreach_send_action;
