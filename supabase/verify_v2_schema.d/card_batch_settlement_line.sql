-- ── A card batch's settlement line always posts (20261210204500) ──
-- The settlement account on a card source (card_sources.credit_qbo_account_id)
-- is the other side of every coded line in its batches. It used to be appended
-- only when the coded lines did not already net to zero -- and a swept bank
-- account nets to zero, so three of Baseballism's monthly entries reached
-- QuickBooks with no line on the account the feed came from. The entry is then
-- absent from that account's register and from the balance sheet.
--
-- pg_get_functiondef is read as text because the property is about what the
-- approval BUILDS, which no catalogue column states.
select
  case
    when to_regprocedure('public.approve_card_import_batch(uuid)') is null
      then 'MISSING: approve_card_import_batch (card coding not applied)'
    when pg_get_functiondef(to_regprocedure('public.approve_card_import_batch(uuid)')::oid) like '%v_net <> 0%'
      then 'CRITICAL: approve_card_import_batch settles only a non-zero net again -- a swept month posts an entry with no line on its own bank account (20261210204500 reverted)'
    when pg_get_functiondef(to_regprocedure('public.approve_card_import_batch(uuid)')::oid) not like '%credit_qbo_account_id%'
      then 'CRITICAL: approve_card_import_batch no longer writes the settlement line at all'
    when pg_get_functiondef(to_regprocedure('public.approve_card_import_batch(uuid)')::oid) not like '%balancing payable account requires a valid vendor%'
      or pg_get_functiondef(to_regprocedure('public.approve_card_import_batch(uuid)')::oid) not like '%balancing receivable account requires a valid customer%'
      then 'BROKEN: the settlement account''s entity checks are gone -- an unusable settlement account would pass review and fail at Intuit'
    else 'ok'
  end as card_batch_settlement_line_check;
