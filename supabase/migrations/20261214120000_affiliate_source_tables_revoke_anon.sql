-- 20261214120000 -- Take anon's default grants off the three affiliate tables
-- 20261214080000 and 20261214110000 added, and stop writing the Pacific
-- fallback a second time.
--
-- Found by deployment-drift-check within minutes of 20261214110000 going live,
-- checks #438, #439, #355 and #236.
--
-- Supabase's default privileges grant anon EVERY right on a table created in
-- `public`, so a new table is exposed unless the migration takes them off --
-- 20261213060000 does exactly that for affiliate_payout_blocks and
-- silo_coupon_source_catalog, and these three were written without it.
--
-- Nothing was readable and nothing was writable: RLS is on for all three, and
-- every policy on them calls active_company_id(), which anon cannot execute at
-- all (`permission denied for function active_company_id`), so the policy never
-- evaluates true. affiliate_source_daily and affiliate_source_day_state have no
-- write policy of any kind. The grant is still wrong: RLS is the boundary, and
-- a table that also hands anon the privilege is one policy edit away from an
-- open door.
-- authenticated holds the same default grants, which is the second half of the
-- same mistake: the counts are written by the nightly run under the service
-- role and nobody else, so a signed-in person has no business inserting into
-- them. Taken off here and granted back deliberately below.
revoke all on public.affiliate_source_daily from anon, authenticated;
revoke all on public.affiliate_source_day_state from anon, authenticated;
revoke all on public.affiliate_payout_block_dismissals from anon, authenticated;

-- And what each role is actually meant to have, stated rather than inherited.
grant select on public.affiliate_source_daily to authenticated;
grant select on public.affiliate_source_day_state to authenticated;
grant select, insert, update, delete on public.affiliate_payout_block_dismissals to authenticated;
grant all on public.affiliate_source_daily to service_role;
grant all on public.affiliate_source_day_state to service_role;
grant all on public.affiliate_payout_block_dismissals to service_role;

-- Pacific is written in ONE place, silo_company_timezone() (20260924130000-130300,
-- and verify check #236 holds it there). 20261214080000 wrote the fallback a
-- second time, which is how a tenant in another timezone quietly gets Pacific day
-- boundaries. The wrapper stays -- the affiliate code reads a timezone for a
-- COMPANY, not for the caller -- but it now asks the one function that knows.
create or replace function public.affiliate_company_timezone(p_company uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.silo_company_timezone(p_company)
$$;

comment on function public.affiliate_company_timezone(uuid) is
  'The business timezone of one company, for the nightly affiliate run, which acts with the service role and so has no active company of its own. A thin wrapper over silo_company_timezone(): the Pacific fallback lives there and nowhere else.';

revoke execute on function public.affiliate_company_timezone(uuid) from public, anon;
grant execute on function public.affiliate_company_timezone(uuid) to authenticated, service_role;

-- This migration exists only to make four production checks true, so it refuses
-- to be recorded as applied unless they are. A silent no-op here is the failure
-- mode it is correcting.
do $$
declare
  v_bad text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into v_bad
    from pg_class c
   where c.oid in (to_regclass('public.affiliate_source_daily'),
                   to_regclass('public.affiliate_source_day_state'),
                   to_regclass('public.affiliate_payout_block_dismissals'))
     and (has_table_privilege('anon', c.oid, 'select')
       or has_table_privilege('anon', c.oid, 'insert')
       or has_table_privilege('anon', c.oid, 'update')
       or has_table_privilege('anon', c.oid, 'delete'));
  if v_bad is not null then
    raise exception '20261214120000: anon still holds privileges on %', v_bad;
  end if;

  select string_agg(c.relname, ', ' order by c.relname) into v_bad
    from pg_class c
   where c.oid in (to_regclass('public.affiliate_source_daily'),
                   to_regclass('public.affiliate_source_day_state'))
     and (has_table_privilege('authenticated', c.oid, 'insert')
       or has_table_privilege('authenticated', c.oid, 'update')
       or has_table_privilege('authenticated', c.oid, 'delete'));
  if v_bad is not null then
    raise exception '20261214120000: authenticated may still write %, which only the nightly run writes', v_bad;
  end if;

  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.prokind = 'f'
                and p.proname <> 'silo_company_timezone'
                and p.prosrc like '%America/Los_Angeles%') then
    raise exception '20261214120000: % still writes the Pacific fallback -- it belongs to silo_company_timezone alone',
      (select string_agg(p.proname, ', ' order by p.proname)
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prokind = 'f'
          and p.proname <> 'silo_company_timezone'
          and p.prosrc like '%America/Los_Angeles%');
  end if;
end;
$$;

select public.attach_stamp_company_entity_id_triggers();
select public.attach_affiliate_same_company_twins();
select public.attach_affiliate_program_scope_triggers();
