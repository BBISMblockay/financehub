-- A tie-out may allow a share of the total, not only a fixed amount.
--
-- "Ad-level spend agrees with campaign-level paid spend" compares two totals
-- Meta reports separately. Meta's own ad-level rows add up to slightly less
-- than its campaign rows for the same campaign and day (read from its API
-- 2026-12-28; the stored rows matched it at both levels), by parts per
-- million. Under a flat $1.00 that fails any workspace that spends enough.
--
-- A check now passes within the LARGER of `tolerance` and `tolerance_rate`
-- times the larger side. 0, the default, leaves every other check as it was.
-- The nightly (scripts/lib/report-tieouts-nightly.mjs) takes this verdict as is.
alter table public.silo_report_tieouts
  add column if not exists tolerance_rate numeric not null default 0;

alter table public.silo_report_tieouts
  drop constraint if exists silo_report_tieouts_tolerance_rate_check;
-- At most 0.1%: a check that needs more than that is not reconciling.
alter table public.silo_report_tieouts
  add constraint silo_report_tieouts_tolerance_rate_check
  check (tolerance_rate >= 0 and tolerance_rate <= 0.001);

comment on column public.silo_report_tieouts.tolerance_rate is
  'Share of the larger side a check may differ by; the check allows the larger of this and tolerance. For two totals a provider itself reports slightly apart. 0 means tolerance alone.';

create or replace function public.run_report_tieouts(p_report_id uuid default null)
returns table (
  report_title text, check_name text, kind text,
  left_value numeric, right_value numeric, diff numeric, verdict text
)
language plpgsql stable
set search_path to 'public'
as $fn$
declare
  t record;
  l numeric;
  r numeric;
begin
  for t in
    select o.id, o.name, o.kind, o.check_sql, o.tolerance, o.tolerance_rate, s.title
      from public.silo_report_tieouts o
      join public.silo_chat_saved_reports s on s.id = o.report_id
     where o.enabled
       and (p_report_id is null or o.report_id = p_report_id)
     order by s.title, o.name
  loop
    begin
      execute t.check_sql into l, r;
      report_title := t.title;
      check_name   := t.name;
      kind         := t.kind;
      left_value   := l;
      right_value  := r;
      diff         := coalesce(l, 0) - coalesce(r, 0);
      verdict := case
        when l is null or r is null then 'NO DATA'
        when abs(l - r) <= greatest(t.tolerance, t.tolerance_rate * greatest(abs(l), abs(r))) then 'OK'
        else 'MISMATCH'
      end;
      return next;
    exception when others then
      report_title := t.title;
      check_name   := t.name;
      kind         := t.kind;
      left_value   := null;
      right_value  := null;
      diff         := null;
      verdict      := 'ERROR: ' || left(SQLERRM, 120);
      return next;
    end;
  end loop;
end;
$fn$;

update public.silo_report_tieouts
   set tolerance_rate = 0.0001,
       note = 'Uses deployed default SQL. NO DATA can mean no source rows or a changed definition requiring a refreshed check; never a certification of completeness. Meta ad rows are summed from the ad-level table and compared with the campaign-level table, a second route. Allows $1 or 0.01% of spend, whichever is larger: Meta''s own ad-level totals run a few parts per million below its campaign totals.'
 where report_id = 'c3000000-0000-4000-a000-00000000000a'
   and name = 'Ad-level spend agrees with campaign-level paid spend';
