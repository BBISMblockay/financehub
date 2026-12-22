-- 20261222013000: take the rebuild lock BEFORE clearing the watermarks.
--
-- 20261222001500 gave both refresh functions
-- `pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'))` so two rebuilds can
-- never share a day. It left `rebuild_silo_rollups_full()` outside that lock,
-- and that inverts the order the two paths take their locks in:
--
--   the weekly rebuild   DELETEs the watermark rows (row locks), then calls a
--                        refresh, which waits for the advisory lock
--   an incremental run   holds the advisory lock, then UPSERTs its watermark
--                        row, which waits for those row locks
--
-- PostgreSQL detects the cycle and aborts one of them. The one it aborts may be
-- the weekly repair, which is the only thing that rebuilds a day whose source
-- rows were all deleted -- so the failure mode is a rollup that stays wrong for
-- another week, reported as a cron error nobody reads.
--
-- The fix is one line, and it is the ordinary rule: every path takes the same
-- lock first. The advisory lock is re-entrant within a transaction, so the
-- refresh functions' own calls are satisfied immediately.
create or replace function public.rebuild_silo_rollups_full()
returns void
language plpgsql
security definer
set search_path to 'public'
set statement_timeout to '900s'
as $function$
begin
  -- Before the DELETE, not after it: see the header.
  perform pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'));
  delete from public.silo_rollup_watermark where true;
  perform public.refresh_silo_daily_rollups();
  perform public.refresh_silo_product_day();
end;
$function$;

revoke all on function public.rebuild_silo_rollups_full() from public, anon, authenticated;
grant execute on function public.rebuild_silo_rollups_full() to service_role;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261222013000', 'rollup_rebuild_lock_order')
on conflict do nothing;
