-- The bank check wrote a balance below zero as "The bank holds $-1,000". It is
-- said plainly, with the sign where people write it. Words only: when the
-- check fires is unchanged. Idempotent: the replaced text no longer contains
-- the pattern it looks for. A watch already started from this offer holds its
-- own copy and is fixed the same way.

update public.silo_today_watch_offers
   set check_query = replace(check_query,
         $q$'The bank holds $' || to_char(round(f.bank), $q$,
         $q$case when round(f.bank) < 0 then 'The bank balance is -$' else 'The bank holds $' end || to_char(abs(round(f.bank)), $q$),
       backtest_query = replace(backtest_query,
         $q$'$' || to_char(round(f.bank), $q$,
         $q$case when round(f.bank) < 0 then '-$' else '$' end || to_char(abs(round(f.bank)), $q$)
 where offer_key = 'cash.below_bills';

update public.silo_today_checks
   set query = replace(query,
         $q$'The bank holds $' || to_char(round(f.bank), $q$,
         $q$case when round(f.bank) < 0 then 'The bank balance is -$' else 'The bank holds $' end || to_char(abs(round(f.bank)), $q$)
 where check_key like 'cash.below\_bills.w%' and origin = 'person';
