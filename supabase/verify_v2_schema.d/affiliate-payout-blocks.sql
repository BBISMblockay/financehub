-- ── Affiliate payout blocks: a source that never pays (20261213060000) ──
-- Each predicate is a way "a blocked order pays nothing" could stop being
-- true: the rules table readable or writable by the wrong people (anyone
-- could decide whose orders pay), the blocked_source shape losing its zero
-- base (accrual SKIPS an unknown base, so a commission already accrued would
-- stay payable for ever), the pass losing its definer or its gate, or the
-- per-rep revenue view counting a blocked order again.
select 'affiliate payout blocks' as check_name,
  case
    when to_regclass('public.affiliate_payout_blocks') is null
      then 'MISSING: affiliate_payout_blocks (20261213060000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.affiliate_payout_blocks'))
      then 'BROKEN: affiliate_payout_blocks has row level security off'
    when has_table_privilege('anon', to_regclass('public.affiliate_payout_blocks'), 'select')
      then 'BROKEN: anon may read affiliate_payout_blocks'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.affiliate_payout_blocks')
         and p.polcmd = 'r'
         and pg_get_expr(p.polqual, p.polrelid) ilike '%active_company_id()%')
      then 'BROKEN: affiliate_payout_blocks is not scoped to the active company on read'
    when not exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.affiliate_payout_blocks')
         and p.polcmd in ('a', 'w', 'd', '*')
         and pg_get_expr(p.polqual, p.polrelid) ilike '%can_manage_affiliate_programs()%')
      then 'CRITICAL: who may decide that a rep is not paid is no longer the program-money gate'
    when not exists (
      select 1 from pg_attrdef d
        join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
       where d.adrelid = to_regclass('public.affiliate_payout_blocks')
         and a.attname = 'active'
         and pg_get_expr(d.adbin, d.adrelid) ilike '%false%')
      then 'CRITICAL: a payout block rule now ships ON -- adding one would stop paying before anybody chose to'
    when not exists (
      select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid
       where i.indrelid = to_regclass('public.affiliate_payout_blocks') and i.indisunique
         and ic.relname = 'affiliate_payout_blocks_identity')
      then 'BROKEN: affiliate_payout_blocks_identity is gone -- one source could carry two contradicting rules'
    else 'ok'
  end as status;

-- The verdict on the order. Zero, not NULL, is what makes the reversal happen.
select 'affiliate blocked_source shape' as check_name,
  case
    when to_regclass('public.affiliate_attributions') is null
      then 'MISSING: affiliate_attributions'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.affiliate_attributions')
         and c.conname = 'affiliate_attributions_basis_check'
         and pg_get_constraintdef(c.oid) like '%blocked_source%')
      then 'MISSING: basis blocked_source is not allowed (20261213060000 not applied)'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.affiliate_attributions')
         and c.conname = 'affiliate_attributions_basis_shape'
         and pg_get_constraintdef(c.oid) like '%blocked_source%'
         and pg_get_constraintdef(c.oid) like '%commissionable_cents = 0%')
      then 'CRITICAL: a blocked order may carry a base other than zero -- commission already accrued would never reverse'
    when not exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('public.affiliate_attributions')
         and c.conname = 'affiliate_attributions_basis_shape'
         and pg_get_constraintdef(c.oid) like '%blocked_rule_id IS NOT NULL%')
      then 'BROKEN: a blocked order need not name the rule that blocked it, so nobody can be told why'
    when not exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('public.affiliate_attributions')
         and a.attname = 'blocked_prior_basis' and not a.attisdropped)
      then 'MISSING: affiliate_attributions.blocked_prior_basis -- switching a rule off could not restore the credit'
    else 'ok'
  end as status;

-- The pass, and the views that must keep ignoring a blocked order.
select 'affiliate payout block pass' as check_name,
  case
    when to_regprocedure('public.affiliate_apply_payout_blocks(uuid, date, date)') is null
      then 'MISSING: affiliate_apply_payout_blocks (20261213060000 not applied)'
    when not (select p.prosecdef from pg_proc p
               where p.oid = to_regprocedure('public.affiliate_apply_payout_blocks(uuid, date, date)'))
      then 'BROKEN: affiliate_apply_payout_blocks is not SECURITY DEFINER, so the nightly run cannot apply it'
    when has_function_privilege('anon', to_regprocedure('public.affiliate_apply_payout_blocks(uuid, date, date)'), 'execute')
      then 'CRITICAL: anon may decide which affiliate orders pay'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_apply_payout_blocks(uuid, date, date)'))
         not like '%can_manage_affiliate_programs()%'
      then 'CRITICAL: affiliate_apply_payout_blocks no longer re-checks its caller'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_apply_payout_blocks(uuid, date, date)'))
         not like '%affiliate_payout_items%'
      then 'CRITICAL: the pass no longer spares commission already paid out -- a rule would claw money back'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_apply_payout_blocks(uuid, date, date)'))
         not like '%marked_paid%'
      then 'CRITICAL: the pass no longer asks WHICH payout holds the commission -- a draft would count as money sent'
    when not exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('public.affiliate_payout_blocks')
         and t.tgname = 'affiliate_payout_blocks_release_before_delete'
         and not t.tgisinternal)
      then 'BROKEN: no release trigger on affiliate_payout_blocks -- deleting a rule that blocked an order fails the basis shape check'
    when (select pg_get_functiondef(p.oid) from pg_proc p
           where p.oid = to_regprocedure('public.affiliate_payout_block_release_on_delete()'))
         not like '%affiliate_accrue_commissions%'
      then 'CRITICAL: the release trigger no longer accrues the dates it released -- an order older than the caller''s window would count as revenue with its commission still reversed'
    when to_regclass('public.affiliate_performance_v') is null
      then 'MISSING: affiliate_performance_v'
    when (select pg_get_viewdef(to_regclass('public.affiliate_performance_v'), true)) like '%blocked_source%'
      then 'CRITICAL: affiliate_performance_v counts blocked orders as generated revenue'
    when to_regclass('public.affiliate_payout_block_candidates_v') is null
      then 'MISSING: affiliate_payout_block_candidates_v -- nothing shows which sources could be blocked'
    when not exists (
      select 1 from pg_class c
       where c.oid = to_regclass('public.affiliate_payout_block_candidates_v')
         and 'security_invoker=true' = any (c.reloptions))
      then 'BROKEN: affiliate_payout_block_candidates_v is not security_invoker, so it reads across companies'
    when to_regclass('public.affiliate_payout_block_effect_v') is null
      then 'MISSING: affiliate_payout_block_effect_v -- nothing says what a rule has held back'
    when to_regclass('public.silo_coupon_source_catalog') is null
      then 'MISSING: silo_coupon_source_catalog -- the starter list a workspace copies from'
    -- 20261213190000. The two sweeps 20261213060000 should have ended with;
    -- the global affiliate checks report these as well, but by class, so this
    -- one names the table.
    when not exists (select 1 from pg_constraint
                      where conrelid = to_regclass('public.affiliate_payout_blocks')
                        and contype = 'f' and array_length(conkey, 1) = 2)
      then 'CRITICAL: affiliate_payout_blocks has no same-company twin on program_id -- run 20261213190000'
    when (select count(*) from pg_trigger
           where tgrelid = to_regclass('public.affiliate_payout_blocks')
             and tgname like '%\_program\_scope\_%' and tgenabled <> 'D') <> 3
      then 'BROKEN: affiliate_payout_blocks has no program scope guard, so a definer RPC can write a rule across programs -- run 20261213190000'
    when not exists (select 1 from pg_constraint
                      where conrelid = to_regclass('public.affiliate_attributions')
                        and conname = 'affiliate_attributions_blocked_rule_id_same_co'
                        and confdeltype = 'n')
      then 'CRITICAL: affiliate_attributions.blocked_rule_id has no SET NULL same-company twin -- run 20261213190000'
    else 'ok'
  end as status;
