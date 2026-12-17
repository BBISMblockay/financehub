-- ── Today, background work (20261217040000) ──
-- Grants, events and prepared work have RLS and no client writes; the
-- runner's calls are closed to people; prepared work is shown only while the
-- grant is live.
select case
  when to_regclass('public.silo_bg_work') is null or to_regclass('public.silo_delegate_grants') is null then 'MISSING silo_today_background'
  when exists (select 1 from pg_class where oid in (to_regclass('public.silo_delegate_grants'), to_regclass('public.silo_delegate_tools'),
                to_regclass('public.silo_bg_events'), to_regclass('public.silo_bg_work'), to_regclass('public.silo_today_next_steps')) and not relrowsecurity) then 'CRITICAL silo_today_background RLS off'
  when has_table_privilege('authenticated', 'public.silo_bg_work', 'insert') or has_table_privilege('authenticated', 'public.silo_delegate_grants', 'update')
    or has_table_privilege('authenticated', 'public.silo_today_next_steps', 'insert') then 'CRITICAL silo_today_background writable by clients'
  when to_regclass('public.silo_today_next_steps') is null then 'MISSING silo_today_next_steps'
  when to_regprocedure('public.silo_delegate_read(uuid, uuid, text)') is null or to_regprocedure('public.silo_bg_claim(integer)') is null
    or to_regprocedure('public.silo_bg_budget_left(uuid)') is null then 'MISSING silo_today_background functions'
  when has_function_privilege('authenticated', 'public.silo_delegate_read(uuid, uuid, text)', 'execute')
    or has_function_privilege('anon', 'public.silo_bg_claim(integer)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_bg_budget_left(uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_bg_prepare(uuid, uuid, text, text, jsonb, jsonb, boolean)', 'execute') then 'CRITICAL silo_today_background runner calls open to clients'
  when (select prosecdef from pg_proc where oid = to_regprocedure('public.silo_delegate_read(uuid, uuid, text)')) then 'CRITICAL silo_delegate_read must not be SECURITY DEFINER'
  when not exists (select 1 from pg_policy where polrelid = to_regclass('public.silo_bg_work') and pg_get_expr(polqual, polrelid) like '%silo_delegate_grant_live%') then 'CRITICAL silo_bg_work shown without a live grant'
  else 'OK'
end as silo_today_background;
