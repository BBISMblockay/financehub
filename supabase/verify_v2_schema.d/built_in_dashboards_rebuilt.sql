-- ── Built-in dashboards read reports that exist (20261223090000) ────────────
select 'built-in dashboards' as check_name,
  case
    when to_regclass('public.open_po_lines_v') is null or to_regclass('public.silo_report_options_v') is null
      then 'MISSING: apply 20261223090000_built_in_dashboards_rebuilt.sql'
    when exists (select 1 from pg_class c where c.oid in (to_regclass('public.open_po_lines_v'), to_regclass('public.silo_report_options_v'))
                  and not coalesce(c.reloptions @> array['security_invoker=true'], false))
      then 'CRITICAL: open_po_lines_v or silo_report_options_v reads past row security'
    when has_table_privilege('anon', 'public.open_po_lines_v', 'select') or has_table_privilege('anon', 'public.silo_report_options_v', 'select')
      then 'CRITICAL: anon can read open orders or report options'
    when (select count(*) from public.silo_chat_saved_reports where source = 'system' and id::text like 'b0a4d000-0000-4000-a000-%') <> 5
      then 'MISSING: a built-in dashboard report'
    when exists (select 1 from public.dashboard_widgets w
                   join public.dashboards d on d.id = w.dashboard_id and d.source = 'system'
                   left join public.silo_chat_saved_reports r on r.id = w.report_id
                  where w.visual_type <> 'section'
                    and (r.id is null or r.company_entity_id is not null or r.queries_run[w.query_index + 1] is null))
      then 'BROKEN: a built-in dashboard tile has no report query behind it'
    else 'ok'
  end as status;
