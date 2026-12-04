-- affiliate_autopay_runs (20261203080000) carries a program_id and NONE of the
-- three program-scope triggers every other such table has, which the daily
-- schema check reads as BROKEN.
--
-- WHY THE TRIGGER AND NOT THE POLICY. A policy is not the boundary for a
-- SECURITY DEFINER function, and thirteen of those are callable by
-- `authenticated` on the company gate alone. For those the statement trigger
-- is the only thing standing between a manager scoped to one program and a
-- write that touches another -- which on this table means the record of a
-- Friday money run. 20261121210000 is explicit that every affiliate table
-- carrying a program must have all three.
--
-- This is the same omission as the missing same-company twin
-- (20261203190000): that one stops a row NAMING another workspace's program,
-- this one stops a scoped manager WRITING one. They are different checks and
-- neither covers the other.
--
-- attach_affiliate_program_scope_triggers() is the one place that knows how to
-- add them. It is idempotent, it skips every table that already has its three,
-- and since 20261125233000 it deliberately excludes
-- affiliate_customer_scans / affiliate_customer_social, where program_id is
-- history only and a guard would refuse a scoped manager's company-wide
-- decision -- so running it adds exactly the three triggers that are missing
-- and touches nothing else.
select public.attach_affiliate_program_scope_triggers();

-- Fail here rather than leaving the daily check to find it.
do $$
declare
  n integer;
begin
  select count(*) into n
    from pg_trigger t
   where t.tgrelid = to_regclass('public.affiliate_autopay_runs')
     and t.tgname like '%\_program\_scope\_%'
     and t.tgenabled <> 'D';
  if n <> 3 then
    raise exception 'affiliate_autopay_runs has % of 3 program-scope triggers', n;
  end if;

  -- And the reverse rule, which the same function is responsible for.
  if exists (
    select 1 from pg_trigger t
     where t.tgrelid in (to_regclass('public.affiliate_customer_scans'),
                         to_regclass('public.affiliate_customer_social'))
       and t.tgname like '%\_program\_scope\_%'
  ) then
    raise exception 'a company-level customer table gained a program-scope guard';
  end if;
end $$;
