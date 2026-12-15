-- ── Today, a picture's part opens its records in place (20261215060000) ──
-- A drill is a declared SELECT run as the reader; only a migration may write
-- it. Reads catalogs only: a plain table reference resolves at PLAN time and
-- would abort this file between a merge and its apply.
select
  case
    when not exists (select 1 from pg_attribute a
                      where a.attrelid = to_regclass('public.silo_today_checks')
                        and a.attname = 'drill_query' and not a.attisdropped)
      then 'MISSING: silo_today_checks.drill_query (20261215060000 not applied)'
    when not exists (select 1 from pg_constraint k
                      where k.conrelid = to_regclass('public.silo_today_checks')
                        and k.conname = 'silo_today_checks_drill_shape')
      then 'BROKEN: silo_today_checks lost its drill guard -- a drill runs on a reader''s page'
    else 'ok'
  end as silo_today_drill;
