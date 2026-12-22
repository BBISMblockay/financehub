-- ── The sync's role carries its own query budget (20261222014500) ──
-- service_role inherits PostgREST's 8s session timeout when it has no setting
-- of its own, which is a browser's budget for a server's job. Checked here
-- because nothing else would notice: the sync would simply start failing again
-- the next time the disk is slow.
select 'service role statement timeout' as check_name,
  case
    when (select count(*) from pg_db_role_setting s
            join pg_roles r on r.oid = s.setrole
           where r.rolname = 'service_role'
             and array_to_string(s.setconfig, ',') like '%statement_timeout%') = 0
      then 'MISSING — run 20261222014500; the sync writes under authenticator''s 8s and fail whenever the disk is slow'
    else 'ok'
  end as status,
  (select array_to_string(s.setconfig, ', ') from pg_db_role_setting s
     join pg_roles r on r.oid = s.setrole where r.rolname = 'service_role') as detail;
