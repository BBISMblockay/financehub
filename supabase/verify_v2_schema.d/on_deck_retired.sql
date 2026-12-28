-- ── On Deck is retired (20261228190000) ──
-- Its drafting ran on a clock and spent AI credit, so what must stay true is
-- that nothing can start it again and nothing still points a person at it.
select 'On Deck is retired' as check_name, case
  when exists (select 1 from public.silo_cron_jobs where job_key = 'silo_on_deck_prepare')
    or exists (select 1 from cron.job where jobname = 'silo_on_deck_prepare')
    then 'BROKEN: the clock still starts On Deck. Run 20261228190000_retire_on_deck.sql'
  when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public'
                  and (p.proname like 'on\_deck\_%' or p.proname = 'tg_notify_on_deck')
                  and p.proname <> 'on_deck_can_review')
    then 'BROKEN: an On Deck function is back. Run 20261228190000_retire_on_deck.sql'
  when to_regprocedure('public.on_deck_can_review()') is null
    then 'BROKEN: on_deck_can_review() is gone, and the saved drafts'' read policies call it'
  when exists (select 1 from public.silo_chat_saved_reports
                where id = 'c7000000-0000-4000-a000-000000000001'
                  and queries_run[1] like '%on_deck%')
    then 'BROKEN: Open work still lists On Deck drafts'
  else 'ok' end as status;
