-- 20261221230000 -- Bound the report-cache warm loop so it cannot starve the app.
--
-- Found on production 2026-12-21 (Blake: "data load issues", Attribution page):
-- every browser read was hitting the 8s statement cap, in every module, and the
-- cause was this job rather than any page. Measured:
--
--   * `report_cache_refresh` is scheduled EVERY MINUTE and averaged 42 seconds a
--     run over the preceding six hours (337 runs), with 11 runs killed at 121s.
--     It was 3-5s on 2026-12-15, 14s on 12-17, 45s from 12-18 on. So the job was
--     holding the disk for roughly three quarters of every hour.
--   * `pg_stat_statements` had it at 390,238,149 shared blocks READ -- about 3 TB
--     off disk -- against 200,062,822 ms of execution. Nothing else on the
--     instance came within an order of magnitude. Every other statement was
--     therefore reading cold, which is why unrelated pages timed out.
--   * 93 of the 94 remembered entries matched the due test at the same moment,
--     averaging 13.6s each: ~1,265s of work to refresh, against a 10-minute
--     (600s) staleness window. The set could never go quiet, so the loop ran
--     flat out for ever.
--   * Most of those entries had `last_wanted_at` on 12-15, 12-18 or 12-19 -- the
--     14-day window kept recomputing boards nobody had opened in days.
--
-- Three bounds, in the order they matter:
--
-- 1. A HARD DUTY CYCLE. Only the FIRST entry of a tick may start without being
--    priced; every later one must carry a measurement that still fits
--    `p_budget_seconds` (12). The first entry is bounded instead by a
--    `statement_timeout` of `p_max_seconds` (30) set on the impersonated read.
--    So the worst a tick can cost is about 30 seconds of the 60 between ticks,
--    and the usual cost is 12. This is the only guarantee that does not depend
--    on how many entries exist or how big the tenant is; the other two decide
--    what gets the slice, not how big it is.
--
--    `chat_run_readonly_query` already sets `set local statement_timeout =
--    '30s'` for the report itself, and its own comment says that set can be
--    REFUSED once the transaction is read-only. So the ceiling is also set
--    here, outside it, where it cannot be refused -- and in one place, which is
--    what makes `p_max_seconds` mean anything.
--
-- 2. ONLY WHAT SOMEBODY IS STILL LOOKING AT: `last_wanted_at` within 2 days
--    rather than 14. An older entry keeps its rows and is still served (stale,
--    labelled, as before) -- it is simply not recomputed until a reader opens
--    that board again, which is exactly what sets `last_wanted_at`.
--
-- 3. BACK OFF BY COST. A report's own measured `duration_ms` now sets how often
--    it may be recomputed: 60x its last run, with the old 10 minutes as the
--    floor. A 10-second tile still warms every 10 minutes; a 30-second one every
--    half hour. So an expensive report costs at most 1/60th of a worker instead
--    of the same share as a cheap one.
--
-- The 11 runs killed at 121s were the TICK hitting pg_cron's own 2-minute
-- statement timeout, not one report: a 45-second budget kept starting another
-- report as long as any budget was left, and four slow ones in a row reach two
-- minutes. The first-entry rule is what stops that; the ceiling is what bounds
-- the one entry the rule lets through unpriced.
--
-- An entry whose last run was slower than `p_max_seconds` is also no longer
-- STARTED at all: it cannot finish inside the ceiling, so starting it spends
-- the slice to re-learn what `duration_ms` already said. Parked this way it
-- keeps serving the rows it has, with the reason in `last_error`. `note_timeout`
-- clears `attempts` but NOT `duration_ms`, so the park holds until the query
-- itself gets cheaper -- except where `silo_report_result_get` clears the
-- measurement because the reader's authority moved, which makes the entry
-- unmeasured again; the statement timeout, not the park, is what bounds it
-- then.
--
-- Nothing about authority, impersonation or the sentinel-raise contract moves
-- here; this is scheduling only.

create or replace function public.silo_report_cache_tick(
  p_limit           integer default 2,
  p_budget_seconds  integer default 12,
  p_max_seconds     integer default 30
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_run     uuid := public.silo_cron_run_start('report_cache_refresh');
  v_started timestamptz := clock_timestamp();
  v_budget  integer := greatest(coalesce(p_budget_seconds, 12), 5);
  v_ceiling integer := greatest(coalesce(p_max_seconds, 30), 5);
  v_first   boolean := true;
  v_declined integer := 0;
  v_t0      timestamptz;
  j         record;
  v_rows    jsonb;
  v_held    jsonb;
  v_fp      text;
  v_fp_held text;
  v_err     text;
  v_skip    boolean;
  v_skipped integer := 0;
  v_ok      integer := 0;
  v_failed  integer := 0;
  v_res     jsonb;
begin
  -- Switched off in the manifest: the same answer every other job gives.
  if v_run is null then return jsonb_build_object('skipped', 'inactive'); end if;

  -- One tick at a time. pg_cron has no overlap protection and this job runs
  -- every minute against a budget that may reach it, so without this the next
  -- tick reads the same rows from its own snapshot, waits on the claim, and
  -- then runs the same 15-second query a second time. The lock is
  -- transaction-scoped, so it is released however this ends.
  if not pg_try_advisory_xact_lock(hashtext('silo_report_cache_tick')::bigint) then
    perform public.silo_cron_run_finish(v_run, 'skipped', 0,
      jsonb_build_object('skipped', 'a tick is already running'));
    return jsonb_build_object('skipped', 'running');
  end if;

  -- Say why an entry is parked, where a reader and the watchdog can see it.
  -- Guarded on the text, so a tick does not rewrite it every minute. It IS
  -- written again after a reader's board times out, because note_timeout puts
  -- that read's own error there -- and of the two, the park is the line that
  -- says what to do about it.
  update public.silo_report_results r
     set last_error = 'Too slow to warm in the background; shown from the last '
                      || 'result it managed. Needs the query itself made cheaper.',
         updated_at = now()
   where r.last_wanted_at > now() - interval '2 days'
     and coalesce(r.duration_ms, 0) > v_ceiling * 1000
     and r.last_error is distinct from 'Too slow to warm in the background; shown from the last '
                                      || 'result it managed. Needs the query itself made cheaper.';

  for j in
    -- At most TWO entries per person per tick, then the global priority:
    -- never computed first, and among those whoever asked most recently -- a
    -- board somebody is looking at now beats one nobody has opened since
    -- Tuesday. The per-person step is what stops one account with 300
    -- remembered queries from taking every slot there is; two rather than one
    -- so that a board with several different slow reports warms in a couple
    -- of minutes rather than one tile a minute.
    with ranked as (
      select r.id, r.requested_by, r.company_entity_id, r.query_sql, r.p_offset,
             r.computed_at, r.last_wanted_at, r.duration_ms,
             row_number() over (partition by r.requested_by
                                order by (r.computed_at is not null), r.last_wanted_at desc) as rn
        from public.silo_report_results r
         -- Two days, not fourteen: warming is for a board somebody is still
         -- opening. An older entry is served from what it already has.
       where r.last_wanted_at > now() - interval '2 days'
         -- Due no sooner than 60x what this report last cost, floored at the
         -- original ten minutes. A report with no measurement yet is treated as
         -- cheap, which is what the very first warm is for.
         and (r.computed_at is null
              or r.computed_at < now() - greatest(
                   interval '10 minutes',
                   make_interval(secs => coalesce(r.duration_ms, 0) / 1000.0 * 60)))
         -- Slower than the per-entry ceiling: pg_cron's own statement timeout
         -- would kill it, so starting it only spends the instance. It keeps
         -- the rows it already has and is still served from them; note_timeout
         -- clears `attempts` but NOT `duration_ms`, so this park holds until
         -- the query itself gets cheaper. That is the honest answer -- warming
         -- cannot rescue a report the database cannot finish -- and the
         -- statement below says so in `last_error` rather than leaving it
         -- quietly dormant.
         and coalesce(r.duration_ms, 0) <= v_ceiling * 1000
         and (r.last_direct_ok_at is null or r.last_direct_ok_at < now() - interval '1 day')
         and (r.refresh_started_at is null or r.refresh_started_at < now() - interval '5 minutes')
         -- Five failures and it is left alone: it is broken, not slow, and
         -- retrying it every minute for ever would hold a slot and keep the
         -- watchdog red. The count is of CONSECUTIVE failures -- a success
         -- clears it -- so this catches a report that worked yesterday and
         -- whose schema has moved since, which keeps its old rows and so
         -- would otherwise stay due for ever. A reader opening that board
         -- again resets the count (note_timeout).
         and r.attempts < 5
    )
    select d.id, d.requested_by, d.company_entity_id, d.query_sql, d.p_offset,
           d.duration_ms
      from ranked d
     where d.rn <= 2
     order by (d.computed_at is not null), d.last_wanted_at desc
     limit greatest(coalesce(p_limit, 2), 1)
  loop
    -- The ceiling is the TICK's: this is one statement, and pg_cron's session
    -- carries the database default (2 minutes today). So a report is only
    -- STARTED while there is budget left for it, and what is left over waits
    -- for the next minute rather than being killed half way. The budget is
    -- deliberately a fraction of the minute between ticks: that ratio, not the
    -- size of the queue, is what the rest of the database is protected by.
    exit when clock_timestamp() > v_started + make_interval(secs => v_budget);

    -- THE FIRST ENTRY OF A TICK ALWAYS STARTS; every later one has to be
    -- PRICED and fit what is left of the budget.
    --
    -- Both halves were paid for. Checking only "is any budget left" let two
    -- 4-second reports both start inside a 5-second budget and the tick ran 8
    -- seconds (measured on a scratch instance while this was written). But
    -- pricing the FIRST entry too would have been worse: with a 12-second
    -- budget, every report between 12 and 30 seconds could never fit, so it
    -- would be declined every minute for ever -- never warmed, never parked,
    -- nothing in last_error -- and the fleet this migration was written for
    -- averages 13.6 seconds. The statement timeout below, not arithmetic over
    -- `duration_ms`, is what bounds that first entry.
    --
    -- `continue` rather than `exit`, so a cheap entry further down the batch
    -- still warms in the leftover. An entry with no measurement cannot be
    -- priced at all, so it only ever runs as the first.
    if not v_first
       and (j.duration_ms is null
            or clock_timestamp() + make_interval(secs => j.duration_ms / 1000.0)
               > v_started + make_interval(secs => v_budget))
    then
      v_declined := v_declined + 1;
      continue;
    end if;
    v_first := false;

    -- Claimed in the OUTER transaction, so a sub-transaction that fails -- and
    -- a statement timeout that fires inside one -- still leaves the attempt
    -- recorded. Another tick skips a claim younger than five minutes.
    update public.silo_report_results
       set refresh_started_at = now(),
           attempts           = attempts + 1,
           updated_at         = now()
     where id = j.id;

    v_rows    := null;
    v_held    := null;
    v_fp      := null;
    v_fp_held := null;
    v_err  := null;
    v_skip := false;
    v_t0   := clock_timestamp();

    begin
      -- The ceiling, on the STATEMENT, before the role switch and before the
      -- transaction goes read-only -- which is where chat_run_readonly_query's
      -- own `set local statement_timeout` can be refused, by its own comment.
      -- Local to this sub-transaction, so the rollback restores pg_cron's. It
      -- is what bounds the one entry a tick may start unpriced, including an
      -- entry whose measurement silo_report_result_get has just cleared because
      -- the reader's authority moved.
      perform set_config('statement_timeout', (v_ceiling * 1000)::text, true);
      perform set_config('role', 'authenticated', true);
      perform set_config('request.jwt.claims',
        json_build_object('sub', j.requested_by, 'role', 'authenticated')::text, true);

      -- The entry belongs to ONE workspace, and RLS answers for whichever one
      -- that person is in NOW. Someone who switched workspace since the tile
      -- timed out would otherwise have the other workspace's rows written
      -- into this entry and drawn under this board's filters. Skipped, not
      -- failed: it is due again the moment they switch back.
      if public.active_company_id() is distinct from j.company_entity_id then
        raise exception using errcode = 'P0001', message = '__silo_report_cache_skip__';
      end if;

      -- Read while impersonating, like the rows themselves: this is the
      -- authority the rows about to be stored were computed under, and a
      -- reader whose authority has moved since must not be served them.
      v_fp_held := public.silo_report_auth_fingerprint();

      v_held := public.chat_run_readonly_query(j.query_sql, j.p_offset)::jsonb;

      -- The whole point: this aborts the sub-transaction, which restores `role`,
      -- the claims and `transaction_read_only` and undoes anything the report's
      -- SQL managed to write. v_held is a plpgsql variable and survives it.
      raise exception using errcode = 'P0001', message = '__silo_report_cache_done__';
    exception when others then
      v_rows := null;
      if sqlerrm = '__silo_report_cache_done__' then
        v_rows := v_held;
        v_fp   := v_fp_held;
      elsif sqlerrm = '__silo_report_cache_skip__' then
        v_skip := true;
      else
        v_err := left(coalesce(sqlerrm, 'failed'), 500);
      end if;
    end;

    if v_skip then
      update public.silo_report_results
         set refresh_started_at = null,
             attempts           = greatest(attempts - 1, 0),
             updated_at         = now()
       where id = j.id;
      v_skipped := v_skipped + 1;
      continue;
    end if;

    if v_rows is not null then
      update public.silo_report_results
         set result_rows        = v_rows,
             row_count          = jsonb_array_length(v_rows),
             computed_at        = now(),
             duration_ms        = (extract(epoch from (clock_timestamp() - v_t0)) * 1000)::integer,
             status             = 'ok',
             last_error         = null,
             auth_fingerprint   = v_fp,
             attempts           = 0,
             refresh_started_at = null,
             updated_at         = now()
       where id = j.id;
      v_ok := v_ok + 1;
    else
      -- A failed refresh never discards rows that are already there: yesterday's
      -- numbers, labelled with their age, beat nothing at all.
      update public.silo_report_results
         set status             = case when result_rows is null then 'failed' else status end,
             last_error         = v_err,
             refresh_started_at = null,
             updated_at         = now()
       where id = j.id;
      v_failed := v_failed + 1;
    end if;
  end loop;

  -- Nobody has opened it in a month: the query, its rows and the refresh go.
  delete from public.silo_report_results
   where last_wanted_at < now() - interval '30 days';

  v_res := jsonb_build_object(
    'computed', v_ok,
    'failed',   v_failed,
    'skipped',  v_skipped,
    -- Due, but it does not fit what is left of this tick. Counted so that a
    -- queue nothing fits is visible in the run history instead of looking like
    -- a tick that found nothing to do.
    'declined', v_declined,
    'ms',       (extract(epoch from (clock_timestamp() - v_started)) * 1000)::integer
  );

  -- 'skipped' when there was nothing due, which the watchdog counts as alive:
  -- a refresh that correctly finds no stale entry is working.
  perform public.silo_cron_run_finish(
    v_run,
    case when v_failed > 0 then 'error'
         when v_ok > 0 then 'ok'
         else 'skipped' end,
    v_ok + v_failed,
    v_res
  );
  return v_res;
end;
$$;

-- The two-argument signature this replaces is left behind by `create or
-- replace` under a new argument list, and pg_cron calls the job with no
-- arguments at all -- two candidates with all-default parameters is an
-- ambiguous call that would fail every minute. Dropped, and the grants are
-- re-stated for the one that remains.
drop function if exists public.silo_report_cache_tick(integer, integer);

revoke all on function public.silo_report_cache_tick(integer, integer, integer)
  from public, anon, authenticated;

comment on function public.silo_report_cache_tick(integer, integer, integer) is
  'Recomputes remembered dashboard results that a signed-in read cannot finish. '
  'Each query runs AS the person who wants it (role + JWT claims, inside a '
  'sub-transaction that is rolled back), never as this function''s owner. '
  'Bounded to p_budget_seconds of each minute so it cannot starve page loads.';

insert into supabase_migrations.schema_migrations (version, name)
values ('20261221230000', 'report_cache_tick_budget')
on conflict (version) do nothing;
