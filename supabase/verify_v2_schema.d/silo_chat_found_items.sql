-- ── Ask SILO found items (20261208100000) ──
-- A row can hold an email subject from one person's own mailbox. Each BROKEN
-- line is a way that could become visible to someone else, or editable.
select
  case
    when to_regclass('public.silo_chat_found_items') is null
      then 'MISSING: silo_chat_found_items (20261208100000 not applied)'
    when not (select c.relrowsecurity from pg_class c
               where c.oid = to_regclass('public.silo_chat_found_items'))
      then 'BROKEN: silo_chat_found_items has row level security off'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_chat_found_items')
         and coalesce(pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
             not ilike '%user_id = auth.uid()%')
      then 'BROKEN: a policy on silo_chat_found_items is not owner-only'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_chat_found_items')
         and p.polcmd in ('w', '*'))
      or has_table_privilege('authenticated', to_regclass('public.silo_chat_found_items'), 'update')
      then 'BROKEN: silo_chat_found_items rows can be edited'
    when has_table_privilege('anon', to_regclass('public.silo_chat_found_items'), 'select')
      then 'BROKEN: anon may read silo_chat_found_items'
    else 'ok: Ask SILO found items are owner-only'
  end as silo_chat_found_items;
