-- ── Today as each person's own desk (20261224060000) ──
select case
  when (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'silo_today_watch_mutes' and column_name in ('stance', 'origin')) < 2 then 'MISSING stance on silo_today_watch_mutes'
  when (select count(*) from public.silo_board_areas where company_entity_id is null and departments <> '{}') < 13 then 'MISSING departments on silo_board_areas'
  when to_regprocedure('public.silo_today_desk()') is null then 'MISSING silo_today_desk'
  when pg_get_functiondef(to_regprocedure('public.silo_finding_claim()')) not like '%silo_bg_person_left%' then 'MISSING the per-person cap on looks'
  when pg_get_functiondef(to_regprocedure('public.silo_bg_claim(integer)')) not like '%silo_bg_person_left%' then 'MISSING the per-person cap on prepared work'
  when pg_get_functiondef(to_regprocedure('public.silo_check_claim(integer)')) not like '%silo_check_paused%' then 'MISSING paused watches in the background'
  when (select query from public.silo_today_checks where check_key = 'close.not_posted' and company_entity_id is null) not like '%close.entry|%' then 'MISSING the shared entry item'
  when has_function_privilege('authenticated', 'public.silo_desk_order(uuid, uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_bg_person_used(uuid, uuid)', 'execute')
    or has_function_privilege('anon', 'public.silo_today_desk()', 'execute') then 'CRITICAL a service helper is open to clients'
  else 'OK'
end as silo_personal_desk;
