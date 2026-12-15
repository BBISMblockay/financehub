-- ── Affiliate emails in the company's own words (20261215210000) ──
-- BROKEN means a one-program manager could rewrite every program's email, an
-- email the affiliate needs could be switched off, or anon could read them.
select
  case
    when to_regclass('public.affiliate_email_templates') is null
      then 'MISSING: affiliate_email_templates (20261215210000 not applied)'
    when not (select relrowsecurity from pg_class where oid = to_regclass('public.affiliate_email_templates'))
      then 'BROKEN: affiliate_email_templates has RLS off'
    when has_table_privilege('anon', to_regclass('public.affiliate_email_templates'), 'select')
      then 'BROKEN: anon may read affiliate email copy'
    when not exists (select 1 from pg_policy where polrelid = to_regclass('public.affiliate_email_templates') and polcmd = '*'
                       and lower(pg_get_expr(polwithcheck, polrelid)) like '%affiliate_manager_scoped%')
      then 'BROKEN: a manager limited to one program may rewrite every program''s email'
    when not exists (select 1 from pg_constraint where conrelid = to_regclass('public.affiliate_email_templates')
                       and conname = 'affiliate_email_templates_required_on')
      then 'BROKEN: an email the affiliate needs (invite, welcome, payout paid) may be turned off'
    when not exists (select 1 from pg_constraint where conrelid = to_regclass('public.affiliate_email_templates')
                       and contype = 'f' and array_length(conkey, 1) = 2)
      then 'CRITICAL: affiliate_email_templates has no same-company twin on program_id'
    when (select count(*) from pg_trigger where tgrelid = to_regclass('public.affiliate_email_templates')
            and tgname like '%\_program\_scope\_%') < 3
      then 'BROKEN: affiliate_email_templates has no program scope guard'
    else 'ok: affiliate email copy is the company''s own, per program, and the needed emails stay on'
  end as affiliate_email_copy;
