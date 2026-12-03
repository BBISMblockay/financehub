-- Affiliates: schedule a pause and a resume ahead of time (Blake 2026-12-02:
-- "will need scheduled, can't be 'day of' type shit").
--
-- Pausing an affiliate already switches their Shopify discount off
-- (20261202230000), but only the moment a person presses it. A brand plans a
-- blackout -- a sale week, a holiday, a rep taking a break -- days ahead, so
-- these two dates say WHEN, and a run every two hours applies the ones that
-- have come due in the company's own timezone:
--   pause_on   the company-local day this affiliate goes to 'paused'
--   resume_on  the company-local day a paused affiliate goes back to 'active'
-- Each date is cleared once it has been applied, so a row never re-fires, and
-- a date already in the past still fires on the next run (a missed run is
-- caught up, never skipped).
--
-- Dates, not timestamps: the window a brand means is calendar days in its own
-- timezone, which is also how a code's starts_on / ends_on are already held.
-- Additive and nullable; every existing row reads as "nothing scheduled".

alter table public.affiliates add column if not exists pause_on date;
alter table public.affiliates add column if not exists resume_on date;

-- A window that ends before it begins is a typo, not an instruction. Only
-- when BOTH are set: either alone is a one-way change with no window.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.affiliates'::regclass and conname = 'affiliates_pause_window_check'
  ) then
    alter table public.affiliates add constraint affiliates_pause_window_check
      check (pause_on is null or resume_on is null or resume_on > pause_on);
  end if;
end $$;

-- The two-hourly run asks only for rows with a date set, so it reads an index
-- the size of what is scheduled rather than the whole affiliate list. Keyed by
-- id because that is also how the run pages.
create index if not exists affiliates_scheduled_idx
  on public.affiliates (id)
  where pause_on is not null or resume_on is not null;

comment on column public.affiliates.pause_on is
  'Company-local day this affiliate should go to paused (their Shopify codes off with it). Cleared once applied; null = nothing scheduled (20261203000000).';
comment on column public.affiliates.resume_on is
  'Company-local day a paused affiliate should go back to active (their Shopify codes back on). Cleared once applied; null = nothing scheduled (20261203000000).';
