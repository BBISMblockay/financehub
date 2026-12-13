-- 20261213190000 -- the two guards 20261213060000 should have ended with.
--
-- Every affiliate table that carries company_entity_id and a reference to
-- another affiliate table needs a same-company TWIN (20261111181000), and
-- every one that carries program_id needs the three program SCOPE triggers
-- (20261121210000), because a policy is not the boundary for the dozen
-- SECURITY DEFINER functions `authenticated` may call on the company gate
-- alone. Both are attached by a sweep each new affiliate migration is
-- supposed to end with, exactly as a company-scoped table ends with
-- attach_stamp_company_entity_id_triggers().
--
-- 20261213060000 added affiliate_payout_blocks (program_id, company_entity_id)
-- and affiliate_attributions.blocked_rule_id and called neither, so the
-- production check went CRITICAL on the twin and BROKEN on the scope guard
-- within the hour. This is the third time: 20261203190000 and 20261203200000
-- are the same two fixes for affiliate_autopay_runs.
--
-- Nothing here is specific to this table. Both functions read the catalog,
-- add only what is missing, and alter nothing else; the twin inherits its
-- single-column sibling's delete action, so blocked_rule_id's twin is
-- `on delete set null (blocked_rule_id)` and deleting a rule still keeps the
-- attribution (the release trigger nulls it first in any case).

select public.attach_affiliate_same_company_twins();
select public.attach_affiliate_program_scope_triggers();

-- Neither call reports what it did, and a silent no-op is exactly how this
-- went unnoticed once already, so the migration refuses to apply unless both
-- guards are actually on the new table.
do $$
begin
  if to_regclass('public.affiliate_payout_blocks') is null then
    raise exception '20261213190000: affiliate_payout_blocks is missing -- apply 20261213060000 first';
  end if;

  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.affiliate_payout_blocks'::regclass
                    and contype = 'f' and array_length(conkey, 1) = 2) then
    raise exception 'affiliate_payout_blocks has no same-company twin on program_id';
  end if;

  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.affiliate_attributions'::regclass
                    and conname = 'affiliate_attributions_blocked_rule_id_same_co'
                    and confdeltype = 'n') then
    raise exception 'affiliate_attributions.blocked_rule_id has no SET NULL same-company twin';
  end if;

  if (select count(*) from pg_trigger
       where tgrelid = 'public.affiliate_payout_blocks'::regclass
         and tgname like '%\_program\_scope\_%' and tgenabled <> 'D') <> 3 then
    raise exception 'affiliate_payout_blocks has fewer than three program scope triggers';
  end if;
end $$;
