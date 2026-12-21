-- ── Beacon canvas chats (20261221040000) ──
-- A chat is its author's own: RLS on, nothing for anon, the stamp backstop on.
select case
  when to_regclass('public.beacon_chats') is null then 'MISSING beacon_chats'
  when not (select relrowsecurity from pg_class where oid = 'public.beacon_chats'::regclass)
    then 'CRITICAL beacon_chats has row level security off'
  when has_table_privilege('anon', 'public.beacon_chats', 'select')
    then 'CRITICAL beacon_chats is readable signed out'
  when has_column_privilege('authenticated', 'public.beacon_chats', 'created_by', 'update')
    then 'CRITICAL a chat can be moved to another author'
  when not exists (select 1 from pg_policy where polrelid = 'public.beacon_chats'::regclass and polname = 'beacon_chats_read_own'
      and pg_get_expr(polqual, polrelid) like '%created_by = auth.uid()%')
    then 'CRITICAL beacon_chats can be read by someone other than its author'
  else 'OK' end as beacon_chats;
