-- ── An outreach message is not closed by the invite its own link makes (20261214235000) ──
-- BROKEN means a SILO-sent outreach email closes itself as "already an
-- affiliate" mid-send, and the send can be neither recorded nor retried.
select
  case
    when pg_get_functiondef(to_regprocedure('public.affiliate_outreach_mint_signup(uuid,uuid,uuid,text,uuid)')) not ilike '%silo.outreach_minting_prospect%'
      then 'BROKEN: the sign-up mint does not say which prospect it is minting for (20261214235000 not applied)'
    when pg_get_functiondef(to_regprocedure('public.affiliate_outreach_close_when_joined()')) not ilike '%silo.outreach_minting_prospect%'
      then 'BROKEN: the close rule closes the outreach message its own invite was minted for'
    else 'ok: an outreach message survives the invite its own link creates'
  end as outreach_send_keeps_draft;
