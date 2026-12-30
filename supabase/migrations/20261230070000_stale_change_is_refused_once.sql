-- A change made from an out-of-date view is refused at once, instead of hanging.
--
-- These functions refused with SQLSTATE 40001 (serialization_failure). That code
-- tells the API layer that the same call may succeed if tried again, so PostgREST
-- ran it again, forever: the person's page waited until the gateway gave up, and
-- the call went on in the database after they had gone (seen live 2026-12-30).
-- PT409 is PostgREST's own way of saying 409 Conflict, and is never tried again.
--
-- Every function here that raises it is said again as it stands, with that code
-- alone changed; owner, grants and settings stay. Re-runnable.
do $$
declare f record; v_def text;
begin
  for f in select p.oid from pg_catalog.pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
              and p.prosrc ~* 'errcode\s*=\s*''40001''' loop
    v_def := pg_catalog.regexp_replace(pg_catalog.pg_get_functiondef(f.oid), '(errcode\s*=\s*)''40001''', '\1''PT409''', 'gi');
    execute v_def;
  end loop;
end $$;
