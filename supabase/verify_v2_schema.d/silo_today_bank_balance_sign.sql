-- ── Bank check wording (20261229184000) ──
-- A balance below zero is written -$1,000, in the offer and in every watch started from it.
select case
  when exists (select 1 from public.silo_today_watch_offers
    where offer_key = 'cash.below_bills' and (check_query || backtest_query) like '%$'' || to_char(round(f.bank)%')
    then 'MISSING: the bank watch still writes a negative balance as $-1,000 (20261229184000)'
  when exists (select 1 from public.silo_today_checks
    where check_key like 'cash.below\_bills.w%' and query like '%$'' || to_char(round(f.bank)%')
    then 'MISSING: a started bank watch still writes a negative balance as $-1,000 (20261229184000)'
  else 'ok'
end as bank_balance_sign;
