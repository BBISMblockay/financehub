-- ── New companies start on the canvas (20261228233000) ──
select
  case
    when not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('public.onboarding_chat_defaults')
                      and a.attname = 'canvas_for_new_companies' and not a.attisdropped)
      or to_regprocedure('public.onboarding_chat_for_new_company()') is null
      or pg_get_functiondef(to_regprocedure('public.onboarding_chat_for_new_company()')) not like '%canvas_home%'
      then 'MISSING: run 20261228233000_new_companies_start_on_the_canvas.sql'
    when has_function_privilege('anon', to_regprocedure('public.onboarding_chat_for_new_company()'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.onboarding_chat_for_new_company()'), 'execute')
      then 'CRITICAL: a browser role can call the new-company stamp'
    when not exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.entities')
                      and t.tgname = 'trg_onboarding_chat_for_new_company' and t.tgenabled <> 'D')
      then 'BROKEN: new companies are not stamped'
    else 'ok'
  end as new_companies_start_on_the_canvas;
