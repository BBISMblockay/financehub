-- ── Stop can reach a question still being answered (20261229040000) ──
select
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'silo_chat_progress' and column_name = 'stopped_at')
      then 'MISSING: run 20261229040000_silo_chat_stop.sql'
    else 'ok'
  end as silo_chat_stop;
