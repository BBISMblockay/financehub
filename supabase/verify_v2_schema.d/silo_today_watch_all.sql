-- ── Today, every area watchable (20261216090000) ──
-- Each offer can say what it needs; a ready query keeps the read-only shape.
-- Reads catalogs only.
select
  case
    when not exists (select 1 from pg_attribute where attrelid = to_regclass('public.silo_today_watch_offers') and attname = 'ready_query' and not attisdropped)
      or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.silo_today_watch_offers') and attname = 'connect_href' and not attisdropped)
      then 'MISSING: silo_today_watch_offers ready/connect columns (20261216090000 not applied)'
    when not exists (select 1 from pg_constraint where conrelid = to_regclass('public.silo_today_watch_offers') and conname = 'silo_today_watch_offers_ready_shape')
      then 'BROKEN: a ready query is not held to the read-only shape'
    when not exists (select 1 from pg_constraint where conrelid = to_regclass('public.silo_today_watch_offers') and conname = 'silo_today_watch_offers_connect_shape')
      then 'BROKEN: a connect link is not held inside SILO'
    when has_table_privilege('authenticated', to_regclass('public.silo_today_watch_offers'), 'update')
      then 'BROKEN: a reader can rewrite watcher offers'
    else 'ok'
  end as silo_today_watch_all;
