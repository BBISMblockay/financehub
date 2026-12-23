-- ── Built-in dashboards name only columns their report returns (20261223060000) ──
-- A tile that lists a column its query lacks draws it blank and says nothing.
with tile as (
  select d.name as board, w.title, w.visual_config as cfg, r.queries_run[w.query_index + 1] as sql
    from public.dashboard_widgets w
    join public.dashboards d on d.id = w.dashboard_id
    join public.silo_chat_saved_reports r on r.id = w.report_id
   where d.source = 'system'
), field as (
  select board, title, sql, c.name
    from tile, jsonb_array_elements_text(case when jsonb_typeof(cfg->'columns') = 'array' then cfg->'columns' else '[]'::jsonb end) as c(name)
  union
  select board, title, sql, v.value
    from tile, jsonb_each_text(cfg) as v(key, value)
   where v.key ~ '_field$' and coalesce(v.value, '') <> ''
)
select 'built-in dashboard columns' as check_name,
  case
    when exists (select 1 from field where sql is null or sql !~ ('\m' || name || '\M'))
      then 'BROKEN: a built-in tile names a column its report does not return: '
           || (select string_agg(distinct board || ' / ' || title || ' / ' || name, ', ')
                 from field where sql is null or sql !~ ('\m' || name || '\M'))
    when exists (select 1 from public.silo_chat_saved_reports, unnest(queries_run) s
                  where source = 'system' and s ~* '\mcurrent_date\M')
      then 'BROKEN: a built-in report counts from the UTC date, use silo_business_today()'
    else 'ok'
  end as status;
