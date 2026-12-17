-- A reporting classification, not a payout policy. Nothing is marked by
-- default. Only a closed program can be explicitly filed as test history.
alter table public.affiliate_programs
  add column if not exists reporting_test_only boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.affiliate_programs'::regclass
      and conname = 'affiliate_programs_test_reporting_closed'
  ) then
    alter table public.affiliate_programs add constraint affiliate_programs_test_reporting_closed
      check (not reporting_test_only or status = 'closed');
  end if;
end $$;

comment on column public.affiliate_programs.reporting_test_only is
  'Explicit closed test-history classification for default Studio and assistant reporting. Does not change attribution, code status, balances, payouts or records.';
