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
