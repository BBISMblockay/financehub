-- ── A program that is not active reverses, never accrues (20261210190000) ──
-- The nightly run now records orders for every non-draft program, so the ONE
-- thing standing between a leaked code on a closed program and a commission
-- is this guard inside affiliate_accrue_commissions. A later migration that
-- re-states the function from an older copy would drop it silently, and the
-- loss would be invisible until somebody was paid, so it is checked on
-- production rather than trusted.
select
  'Affiliate closed program reversals' as check_name,
  case
    when not exists (
      select 1 from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'affiliate_accrue_commissions')
      then 'MISSING: affiliate_accrue_commissions'
    when exists (
      select 1 from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'affiliate_accrue_commissions'
         and p.prosrc not like '%v_skipped_program%')
      then 'CRITICAL: affiliate_accrue_commissions has no program-status guard, so a closed or paused program can accrue (20261210190000 not applied, or re-stated from an older copy)'
    else 'ok'
  end as status;

-- The other half of 20261210190000: the resolver lets an ACTIVE program take
-- over a row owned by one that is not active, while that row has no ledger
-- entry. It is a PATCH of the live body, so a later re-statement of the
-- resolver from an older copy would drop it and a live rep would silently
-- stop being credited on a code another program recorded first.
select
  'Affiliate closed program order takeover' as check_name,
  case
    when not exists (
      select 1 from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'affiliate_resolve_attributions')
      then 'MISSING: affiliate_resolve_attributions'
    when exists (
      select 1 from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'affiliate_resolve_attributions'
         and p.prosrc not like '%and pr.status = ''active''%')
      then 'CRITICAL: affiliate_resolve_attributions has no takeover exception, so a program that cannot pay can hold an order a live program should credit (20261210190000 not applied, or the resolver was re-stated over it)'
    else 'ok'
  end as status;
