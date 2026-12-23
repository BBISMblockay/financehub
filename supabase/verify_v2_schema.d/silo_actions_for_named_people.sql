-- ── SILO's actions open for named people (20261223210000) ──
select
  case
    when position('working_boards' in pg_get_functiondef('public.beacon_create_pilot_for_me()'::regprocedure)) = 0
      then 'MISSING: run 20261223210000_silo_actions_for_named_people.sql'
    when has_function_privilege('anon', 'public.beacon_create_pilot_for_me()', 'execute')
      then 'BROKEN: signed-out callers can ask who the pilot is for'
    else 'ok'
  end as silo_actions_for_named_people;
