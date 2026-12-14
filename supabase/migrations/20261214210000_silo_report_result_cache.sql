-- A dashboard tile keeps its last good result, and the result is recomputed
-- where there is no 8-second cap.
--
-- WHAT WAS WRONG (Blake, 2026-12-14: "this query timeout on dashboards happens
-- daily, its gotta stop and be better"). Every tile on /v3/dashboard.html runs
-- its report's SQL through chat_run_readonly_query as the signed-in reader.
-- `authenticated` carries statement_timeout = 8s, so a report whose honest work
-- takes longer can NEVER draw -- not slowly, not sometimes: never, for anyone,
-- on every open, until somebody rewrites the report.
--
-- MEASURED on production 2026-12-14, as a profile whose active company is the
-- biggest tenant, which is how the browser runs it. One real board's five tiles
-- share one saved report; that report reads shopify_orders_v and selects 59
-- rows out of 861,063 by a TAG:
--
--     Wholesale Tracking, 2025-01-01 .. 2026-11-04     14,896 ms
--     (Index Scan on company, 861,004 rows removed by filter, 177k buffers)
--
-- No index fixes it: the predicate that narrows it is `exists (select 1 from
-- unnest(string_to_array(o.tags, ',')) ...)`, and the date basis is an
-- expression over a timezone the report chooses at runtime. And the next slow
-- report will be slow for its own reason. The fault is not this report -- it is
-- that a tile has exactly one way to get its numbers, down a path with a hard
-- 8-second ceiling, and nothing to show when it does not fit.
--
-- WHAT THIS DOES, generically, for any company and any report:
--
--   1. A tile's result is REMEMBERED (silo_report_results), per person, per
--      resolved SQL, per page.
--   2. A read that runs out of time says so (silo_report_result_note_timeout),
--      and the board draws the remembered rows with the time they were
--      computed rather than an error.
--   3. A job inside the database (silo_report_cache_tick, every minute)
--      recomputes those entries. pg_cron's session carries the database default
--      statement_timeout of 2 minutes rather than the reader's 8 seconds, so
--      the work that cannot fit in a browser read fits here. That ceiling is
--      the whole TICK's, not each report's: the tick is one statement, so it
--      stops starting reports once 45 seconds have gone and leaves the rest
--      for the next minute.
--   4. A read that SUCCEEDS stores its rows too (silo_report_result_save), so
--      the memory stays current for free and a report that becomes fast again
--      quietly stops being refreshed (last_direct_ok_at).
--
-- WHY THE RESULT IS PER PERSON, AND NOT PER COMPANY. chat_run_readonly_query is
-- SECURITY INVOKER precisely so a dashboard can never show a reader rows their
-- own RLS would not return -- SILO has policies that judge a person's role for
-- the active company (money and people tables) and policies that judge
-- auth.uid() itself. A result computed for one person is therefore that
-- person's answer, not the workspace's. So it is stored under requested_by, the
-- only reader who can ever read it back is that same person in that same
-- company, and the refresh runs AS THEM -- role authenticated with their own
-- JWT claims -- never as the job's owner, and never for a workspace they have
-- since left. Tests B, E and the `anyreader`, `ownerrls`, `othercompany` and
-- `anycompanyrefresh` mutations pin all four.
--
-- WHY THE REFRESH IMPERSONATES RATHER THAN READING AS postgres. Running the
-- report as the job's owner would return rows RLS would have refused, and they
-- would then be served to the person. Instead the job sets `role` and
-- `request.jwt.claims` for the requester inside a SUB-TRANSACTION, runs the
-- query through chat_run_readonly_query -- the same validation, the same
-- read-only transaction, the same 1000-row page as the browser gets -- and then
-- raises a sentinel so that sub-transaction rolls back. The rollback is what
-- restores `role`, the JWT claims and `transaction_read_only`, which is what
-- lets the job write the result afterwards; the rows themselves survive in a
-- plpgsql variable, which a sub-transaction abort does not touch. It is also
-- the backstop against a report whose SQL writes: anything it did is undone.
--
-- WHY A HELD RESULT IS TIED TO THE READER'S PERMISSIONS, NOT ONLY TO THEM.
-- Being the same person in the same workspace is not the same authority it was:
-- SILO's gates read entity_memberships.role for the active company and, with no
-- membership, the global profiles.role / department / is_active. An admin
-- downgraded to member is still requested_by and still in that company, so
-- without more than identity the board would draw rows computed under the
-- authority they used to have -- immediately, before the live read has re-asked
-- the source tables, and for as long as that read keeps timing out. So every
-- entry carries auth_fingerprint, a hash of exactly those four inputs
-- (silo_report_auth_fingerprint()), stamped whenever rows are written and
-- checked whenever they are read -- in the SELECT policy as well as in the get
-- function. A reader whose fingerprint has moved is told there is nothing
-- remembered, the held rows are dropped in the same statement, and the entry
-- goes back on the refresh list to be recomputed under what they can see now.
-- Mutations `nofingerprint`, `fingerprintnotstamped` and `policyignoresrole`
-- pin all three halves.
--
-- Nothing here is specific to any company, dashboard or report.

-- ---------------------------------------------------------------------------
-- 1. The memory.
-- ---------------------------------------------------------------------------
create table if not exists public.silo_report_results (
  id                 uuid primary key default gen_random_uuid(),
  company_entity_id  uuid not null,
  requested_by       uuid not null,
  -- md5 of the RESOLVED sql: two tiles on one report with the same slicer
  -- values are one entry, and moving a slicer is a different entry rather than
  -- an invalidation anybody has to remember.
  sql_hash           text not null,
  p_offset           integer not null default 0,
  query_sql          text not null,
  -- Exactly what chat_run_readonly_query returns: a JSON array of row objects,
  -- already capped at 1000 rows by the runner.
  result_rows        jsonb,
  row_count          integer,
  computed_at        timestamptz,
  duration_ms        integer,
  status             text not null default 'wanted',
  last_error         text,
  last_wanted_at     timestamptz not null default now(),
  -- When a plain signed-in read of this query last succeeded. A report that
  -- became fast again stops being refreshed on a schedule without anybody
  -- deleting anything.
  last_direct_ok_at  timestamptz,
  attempts           integer not null default 0,
  refresh_started_at timestamptz,
  -- The authority the rows were computed under; see the header. Null only
  -- for an entry that has never held rows.
  auth_fingerprint   text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint silo_report_results_status_check
    check (status in ('wanted', 'ok', 'failed')),
  constraint silo_report_results_offset_check check (p_offset >= 0),
  -- The company is IN the key: the same person can run the same resolved SQL
  -- in two workspaces (a report copied at onboarding), and without it the
  -- second one collides with a row stamped for the first -- which the UPDATE
  -- policy then refuses, leaving that tile preparing for ever.
  constraint silo_report_results_key unique (requested_by, company_entity_id, sql_hash, p_offset)
);

-- A replay over a table an earlier run of this file created.
alter table public.silo_report_results
  add column if not exists auth_fingerprint text;

create index if not exists silo_report_results_due_idx
  on public.silo_report_results (last_wanted_at desc);

alter table public.silo_report_results enable row level security;

-- The authority the caller holds right now, as one opaque value. Takes no
-- argument and reads nobody but auth.uid() in the caller's own active company,
-- on purpose: a function that took a user id and returned a hash of their role
-- would let any signed-in caller discover anyone's role by hashing the handful
-- of values a role can have.
--
-- The four inputs are what every gate in this schema judges -- the membership
-- role for the active company and, with no membership row, the global
-- profiles.role, department and is_active (department alone carries
-- journal-entry authority). Null means "cannot be established", which never
-- matches a stamped entry, so a reader with no profile row is shown nothing
-- remembered rather than everything.
create or replace function public.silo_report_auth_fingerprint()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select md5(
           coalesce(em.role, '-') || '|' ||
           coalesce(p.role::text, '-') || '|' ||
           coalesce(p.department, '-') || '|' ||
           coalesce(p.is_active, true)::text
         )
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
   where p.id = auth.uid()
     and p.active_company_id is not null;
$$;

revoke all on function public.silo_report_auth_fingerprint() from public, anon;
grant execute on function public.silo_report_auth_fingerprint() to authenticated;

comment on function public.silo_report_auth_fingerprint() is
  'A hash of the calling user''s policy-relevant authority in their active '
  'company: membership role, and the global role / department / is_active the '
  'gates fall back to. Changes when a reader is promoted or demoted, which is '
  'what retires the dashboard results computed under the old one.';

-- One person, one company, their own rows -- for every command. A result
-- computed under one reader's RLS is never offered to another reader, and the
-- company test means a person who switches workspace does not see the entry
-- they left behind in the other one.
do $$
begin
  if not exists (select 1 from pg_policy where polrelid = 'public.silo_report_results'::regclass
                   and polname = 'silo_report_results_own_select') then
    create policy silo_report_results_own_select on public.silo_report_results
      for select to authenticated
      using (requested_by = (select auth.uid())
             and company_entity_id = (select public.active_company_id())
             -- Same person, same workspace, same authority. A direct
             -- PostgREST read of this table is held to it too, not only the
             -- get function.
             and auth_fingerprint is not distinct from (select public.silo_report_auth_fingerprint()));
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.silo_report_results'::regclass
                   and polname = 'silo_report_results_own_insert') then
    create policy silo_report_results_own_insert on public.silo_report_results
      for insert to authenticated
      with check (requested_by = (select auth.uid())
                  and company_entity_id = (select public.active_company_id()));
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.silo_report_results'::regclass
                   and polname = 'silo_report_results_own_update') then
    create policy silo_report_results_own_update on public.silo_report_results
      for update to authenticated
      using (requested_by = (select auth.uid())
             and company_entity_id = (select public.active_company_id()))
      with check (requested_by = (select auth.uid())
                  and company_entity_id = (select public.active_company_id()));
  end if;
end $$;

-- Supabase's default privileges hand every new public table to authenticated,
-- so the grant is revoked first and only SELECT is granted back -- under RLS,
-- so a reader sees their own entries and nothing else. INSERT and UPDATE are
-- NOT granted: they happen inside the three functions below, which is what
-- makes their guards (one SELECT only, 300 entries a person, a page of rows
-- at most) real rather than advisory. With the grant, PostgREST would let any
-- signed-in user POST a row of their own making and PATCH computed_at into
-- the past to be recomputed every minute. DELETE is nobody's: entries are
-- retired by the tick.
revoke all on public.silo_report_results from public, anon, authenticated;
grant select on public.silo_report_results to authenticated;

comment on table public.silo_report_results is
  'The last result a dashboard tile got, per person, per resolved SQL, per page. '
  'Read back only by the person it was computed for, in the same company, because '
  'it was computed under that person''s RLS. Refreshed by silo_report_cache_tick().';

select public.attach_stamp_company_entity_id_triggers();

-- ---------------------------------------------------------------------------
-- 2. What the browser calls.
-- ---------------------------------------------------------------------------
-- All three are SECURITY DEFINER and every one of them is written against
-- auth.uid() and active_company_id() explicitly: the authority they carry is
-- exactly "write MY entry for MY workspace", which is also what the policies
-- say. They are definer rather than invoker because the table grants no INSERT
-- or UPDATE -- see the note on the grants above. None of them runs a report:
-- the rows a caller hands to save() are rows that caller just read under their
-- own RLS, and the query note_timeout stores is run later AS THEM by the tick.

-- Is there a remembered result for this query? Also records that somebody
-- wanted it just now, which is what keeps the refresh pointed at the boards
-- people actually open rather than every query ever run.
create or replace function public.silo_report_result_get(
  p_sql    text,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v    public.silo_report_results%rowtype;
  v_co uuid    := public.active_company_id();
  v_fp text    := public.silo_report_auth_fingerprint();
  -- A local, not the argument: plpgsql would read a bare `p_offset` in a
  -- statement over this table as the COLUMN of that name and refuse it as
  -- ambiguous.
  v_off integer := greatest(coalesce(p_offset, 0), 0);
begin
  if p_sql is null or v_co is null or auth.uid() is null then
    return jsonb_build_object('state', 'none');
  end if;

  update public.silo_report_results r
     set last_wanted_at = now(),
         updated_at     = now()
   where r.requested_by      = auth.uid()
     and r.company_entity_id = v_co
     and r.sql_hash          = md5(p_sql)
     and r.p_offset          = v_off
  returning r.* into v;

  if not found then
    return jsonb_build_object('state', 'none');
  end if;

  -- The rows were computed under authority this reader no longer holds (or
  -- holds more of): they are not an answer to anything they can ask now. They
  -- go in the same statement, and the entry stays on the refresh list so the
  -- tick recomputes it as whoever this person is today.
  if v.auth_fingerprint is distinct from v_fp then
    update public.silo_report_results r
       set result_rows      = null,
           row_count        = null,
           computed_at      = null,
           duration_ms      = null,
           status           = 'wanted',
           last_error       = null,
           attempts         = 0,
           auth_fingerprint = v_fp,
           updated_at       = now()
     where r.id = v.id;
    return jsonb_build_object('state', 'none');
  end if;

  return jsonb_build_object(
    'state',       v.status,
    'rows',        v.result_rows,
    'row_count',   v.row_count,
    'computed_at', v.computed_at,
    'age_seconds', case when v.computed_at is null then null
                        else floor(extract(epoch from (now() - v.computed_at)))::bigint end,
    'error',       v.last_error
  );
end;
$$;

-- A signed-in read of this query ran out of time. Remember the query so the
-- tick can compute it where there is no 8-second cap, and hand back whatever is
-- already remembered so the tile can draw something now.
create or replace function public.silo_report_result_note_timeout(
  p_sql    text,
  p_offset integer default 0,
  p_error  text    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_co      uuid    := public.active_company_id();
  v_off     integer := greatest(coalesce(p_offset, 0), 0);
  v_fp      text    := public.silo_report_auth_fingerprint();
  v_trimmed text;
  v_mine    integer;
begin
  if p_sql is null or v_co is null or auth.uid() is null then
    return jsonb_build_object('state', 'none');
  end if;

  -- The same first test chat_run_readonly_query applies, for the same reason:
  -- what is stored here is run again later, so nothing but a single read
  -- belongs in the table. The runner validates it fully every time it runs it;
  -- this only keeps the obvious junk out of the memory.
  v_trimmed := btrim(regexp_replace(p_sql, '^(\s+|--[^\n]*(\n|$)|/\*.*?\*/)+', ''), E' \t\r\n');
  if v_trimmed !~* '^(select|with)\s' or length(p_sql) > 100000 then
    return jsonb_build_object('state', 'none');
  end if;

  -- An entry that already exists is always brought up to date; the cap is
  -- only about taking on a NEW query, where past it the tile still works, it
  -- just does not gain a remembered result. The count is every entry this
  -- person holds, in every workspace -- which is what it can be now that this
  -- function, not the caller's RLS, does the counting.
  update public.silo_report_results r
     set last_wanted_at = now(),
         last_error     = left(coalesce(p_error, ''), 500),
         query_sql      = p_sql,
         -- Rows computed under authority this reader no longer holds are
         -- dropped here as well, not only in get(): this is the call a board
         -- makes when the live read times out, and it is the one whose answer
         -- the tile draws.
         result_rows    = case when r.auth_fingerprint is distinct from v_fp
                               then null else r.result_rows end,
         row_count      = case when r.auth_fingerprint is distinct from v_fp
                               then null else r.row_count end,
         computed_at    = case when r.auth_fingerprint is distinct from v_fp
                               then null else r.computed_at end,
         auth_fingerprint = v_fp,
         status         = case when r.result_rows is null
                                 or r.auth_fingerprint is distinct from v_fp
                               then 'wanted' else r.status end,
         -- Somebody is looking at this board right now, so a query the
         -- refresh gave up on after five tries is worth trying again.
         attempts       = 0,
         updated_at     = now()
   where r.requested_by      = auth.uid()
     and r.company_entity_id = v_co
     and r.sql_hash          = md5(p_sql)
     and r.p_offset          = v_off;

  if not found then
    select count(*) into v_mine
      from public.silo_report_results r
     where r.requested_by = auth.uid();

    if v_mine < 300 then
      insert into public.silo_report_results
        (company_entity_id, requested_by, sql_hash, p_offset, query_sql, status, last_error,
         auth_fingerprint)
      values (v_co, auth.uid(), md5(p_sql), v_off, p_sql, 'wanted', left(coalesce(p_error, ''), 500),
              v_fp)
      on conflict on constraint silo_report_results_key do nothing;
    end if;
  end if;

  return public.silo_report_result_get(p_sql, v_off);
end;
$$;

-- A signed-in read of this query SUCCEEDED. If this query is one we remember,
-- store what came back: the memory stays current at no extra cost, and the
-- report drops off the refresh list a day after it stops timing out.
--
-- The rows are the caller's own: they just read them under their own RLS, and
-- they are the only person who can ever read them back. The function writes no
-- row that does not already exist, so it cannot be used to put a query on the
-- refresh list.
create or replace function public.silo_report_result_save(
  p_sql    text,
  p_offset integer,
  p_rows   jsonb,
  p_ms     integer default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_co  uuid    := public.active_company_id();
  v_off integer := greatest(coalesce(p_offset, 0), 0);
  v_fp  text    := public.silo_report_auth_fingerprint();
begin
  -- The runner's own page cap: a caller cannot store more than a page of
  -- rows against an entry just because this path takes them as an argument.
  if p_sql is null or v_co is null or auth.uid() is null
     or p_rows is null or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) > 1000 then
    return;
  end if;

  update public.silo_report_results r
     set result_rows       = p_rows,
         row_count         = jsonb_array_length(p_rows),
         computed_at       = now(),
         duration_ms       = greatest(coalesce(p_ms, 0), 0),
         status            = 'ok',
         last_error        = null,
         auth_fingerprint  = v_fp,
         last_direct_ok_at = now(),
         updated_at        = now()
   where r.requested_by      = auth.uid()
     and r.company_entity_id = v_co
     and r.sql_hash          = md5(p_sql)
     and r.p_offset          = v_off;
end;
$$;

revoke all on function public.silo_report_result_get(text, integer) from public, anon;
revoke all on function public.silo_report_result_note_timeout(text, integer, text) from public, anon;
revoke all on function public.silo_report_result_save(text, integer, jsonb, integer) from public, anon;
grant execute on function public.silo_report_result_get(text, integer) to authenticated;
grant execute on function public.silo_report_result_note_timeout(text, integer, text) to authenticated;
grant execute on function public.silo_report_result_save(text, integer, jsonb, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The refresh.
-- ---------------------------------------------------------------------------
-- Chooses the work and writes the result as its caller -- pg_cron's `postgres`,
-- which owns the table; the query itself runs as the person who wants it. See
-- the header for why the sentinel raise is load-bearing rather than clever.
--
-- SECURITY INVOKER, and it has to be: PostgreSQL refuses `set role` inside a
-- security-definer function ("cannot set parameter \"role\" within
-- security-definer function"), and the whole design rests on running each
-- report as its requester. Execute is revoked from every client role below, so
-- the only caller is the scheduler, which is already `postgres`. It is also why
-- this job RECORDS ITSELF rather than being wrapped by silo_cron_run_sql: that
-- wrapper is security definer, and a tick called from inside it could not
-- impersonate anybody either.
create or replace function public.silo_report_cache_tick(
  p_limit           integer default 4,
  p_budget_seconds  integer default 45
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_run     uuid := public.silo_cron_run_start('report_cache_refresh');
  v_started timestamptz := clock_timestamp();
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
             r.computed_at, r.last_wanted_at,
             row_number() over (partition by r.requested_by
                                order by (r.computed_at is not null), r.last_wanted_at desc) as rn
        from public.silo_report_results r
       where r.last_wanted_at > now() - interval '14 days'
         and (r.computed_at is null or r.computed_at < now() - interval '10 minutes')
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
    select d.id, d.requested_by, d.company_entity_id, d.query_sql, d.p_offset
      from ranked d
     where d.rn <= 2
     order by (d.computed_at is not null), d.last_wanted_at desc
     limit greatest(coalesce(p_limit, 4), 1)
  loop
    -- The ceiling is the TICK's: this is one statement, and pg_cron's session
    -- carries the database default (2 minutes today). So a report is only
    -- STARTED while there is budget left for it, and what is left over waits
    -- for the next minute rather than being killed half way.
    exit when clock_timestamp() > v_started + make_interval(secs => greatest(coalesce(p_budget_seconds, 45), 5));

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

revoke all on function public.silo_report_cache_tick(integer, integer) from public, anon, authenticated;

comment on function public.silo_report_cache_tick(integer, integer) is
  'Recomputes remembered dashboard results that a signed-in read cannot finish. '
  'Each query runs AS the person who wants it (role + JWT claims, inside a '
  'sub-transaction that is rolled back), never as this function''s owner.';

-- Every minute, like the live sales refresh: the first run of a slow tile is
-- the only one anybody waits for, and a minute is what that wait is.
-- The manifest row first, with records_itself set, so silo_cron_define leaves
-- the command alone instead of wrapping it in silo_cron_run_sql (which is
-- security definer -- see the function's own note). The flag is sticky, so a
-- replay of this file produces exactly the same job.
insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes, records_itself)
values ('report_cache_refresh',
        'Recomputes dashboard results a signed-in read cannot finish inside 8 seconds',
        '* * * * *', 60, true)
on conflict (job_key) do update set records_itself = true;

select public.silo_cron_define(
  'report_cache_refresh',
  'Recomputes dashboard results a signed-in read cannot finish inside 8 seconds',
  '* * * * *',
  'select public.silo_report_cache_tick();',
  60
);
