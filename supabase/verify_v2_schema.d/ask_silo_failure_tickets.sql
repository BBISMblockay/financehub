-- ── Ask SILO failure tickets (20261208070000) ──
-- Each predicate is a way this could quietly become something else: a queue a
-- workspace admin can read (it holds other workspaces' failures), a table a
-- browser can insert into (a ticket would then be whatever a caller typed), a
-- filing function a signed-out caller can run, or one that stopped being a
-- definer and so files nothing while reporting nothing.
select
  case
    when to_regclass('public.silo_chat_failure_tickets') is null
      then 'MISSING: silo_chat_failure_tickets (20261208070000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_chat_failure_tickets'))
      then 'BROKEN: silo_chat_failure_tickets has row level security off'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_chat_failure_tickets')
         and pg_get_expr(p.polqual, p.polrelid) not ilike '%is_platform_admin()%')
      then 'BROKEN: a policy on silo_chat_failure_tickets is not platform-admin only'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_chat_failure_tickets')
         and p.polcmd in ('a', 'd', '*'))
      then 'BROKEN: silo_chat_failure_tickets has an insert, delete or all policy'
    when has_table_privilege('authenticated', to_regclass('public.silo_chat_failure_tickets'), 'insert')
      or has_table_privilege('authenticated', to_regclass('public.silo_chat_failure_tickets'), 'delete')
      then 'BROKEN: authenticated may insert into or delete from the ticket queue'
    when has_table_privilege('anon', to_regclass('public.silo_chat_failure_tickets'), 'select')
      then 'BROKEN: anon may read the ticket queue'
    when to_regclass('public.silo_chat_failure_ticket_sources') is null
      then 'MISSING: silo_chat_failure_ticket_sources (20261208070000 not applied whole)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_chat_failure_ticket_sources'))
      or has_table_privilege('authenticated', to_regclass('public.silo_chat_failure_ticket_sources'), 'select')
      or has_table_privilege('anon', to_regclass('public.silo_chat_failure_ticket_sources'), 'select')
      then 'BROKEN: silo_chat_failure_ticket_sources is readable by a client role'
    when to_regprocedure('public.silo_chat_file_failure(text, uuid, uuid, text)') is null
      then 'MISSING: silo_chat_file_failure'
    when not (select p.prosecdef from pg_proc p
               where p.oid = to_regprocedure('public.silo_chat_file_failure(text, uuid, uuid, text)'))
      then 'BROKEN: silo_chat_file_failure is not SECURITY DEFINER'
    when has_function_privilege('anon', to_regprocedure('public.silo_chat_file_failure(text, uuid, uuid, text)'), 'execute')
      then 'BROKEN: anon may file tickets'
    when not has_function_privilege('authenticated', to_regprocedure('public.silo_chat_file_failure(text, uuid, uuid, text)'), 'execute')
      then 'BROKEN: authenticated cannot file a ticket'
    else 'ok'
  end as ask_silo_failure_tickets_check;
