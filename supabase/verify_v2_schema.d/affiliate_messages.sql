-- ── Email current affiliates from your own mailbox (20261214230000) ──
-- BROKEN means an affiliate email could be sent or recorded without a
-- manager's own approval, to an address SILO does not hold, or read by anon.
select
  case
    when to_regclass('public.affiliate_messages') is null
      then 'MISSING: affiliate_messages (20261214230000 not applied)'
    when not (select relrowsecurity from pg_class where oid = to_regclass('public.affiliate_messages'))
      then 'BROKEN: affiliate_messages has RLS off'
    when has_table_privilege('anon', to_regclass('public.affiliate_messages'), 'select')
      then 'BROKEN: anon may read affiliate emails'
    when exists (select 1 from pg_policy where polrelid = to_regclass('public.affiliate_messages') and polcmd in ('w', '*'))
      then 'BROKEN: affiliate_messages has an update policy, so a browser could mark an email sent'
    when not exists (select 1 from pg_policy where polrelid = to_regclass('public.affiliate_messages') and polcmd = 'a'
                       and lower(pg_get_expr(polwithcheck, polrelid)) like '%affiliate_message_address%')
      then 'BROKEN: an affiliate email may be queued to an address SILO does not hold for them'
    when to_regprocedure('public.silo_action_may_send_affiliate_message(uuid,uuid,uuid)') is null
      or pg_get_functiondef(to_regprocedure('public.silo_action_authority_ok(uuid,uuid,text,uuid,uuid)')) not ilike '%silo_action_may_send_affiliate_message%'
      then 'BROKEN: approving an affiliate email checks nobody''s authority'
    when pg_get_functiondef(to_regprocedure('public.silo_action_may_send_affiliate_message(uuid,uuid,uuid)')) not ilike '%auth.uid()%'
      then 'BROKEN: an affiliate email may be approved without a person''s own session'
    when to_regprocedure('public.silo_action_affiliate_message_claim(uuid)') is null
      or to_regprocedure('public.silo_action_affiliate_message_settle(uuid,text,text,text,text)') is null
      then 'MISSING: the affiliate email claim or settle function'
    when has_function_privilege('anon', to_regprocedure('public.silo_action_affiliate_message_claim(uuid)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.silo_action_affiliate_message_settle(uuid,text,text,text,text)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.affiliate_message_address(uuid)'), 'execute')
      then 'BROKEN: anon may claim, settle or read affiliate email addresses'
    when not exists (select 1 from pg_trigger where tgrelid = to_regclass('public.affiliate_messages') and tgname = 'affiliate_messages_group_cap')
      then 'BROKEN: one send may reach more than 1,500 people'
    when to_regclass('public.affiliate_message_templates') is null
      then 'MISSING: affiliate_message_templates'
    when not (select relrowsecurity from pg_class where oid = to_regclass('public.affiliate_message_templates'))
      or has_table_privilege('anon', to_regclass('public.affiliate_message_templates'), 'select')
      then 'BROKEN: affiliate message templates are readable outside their program'
    else 'ok: affiliate emails go only to SILO''s own address, on a manager''s own approved card'
  end as affiliate_messages;
