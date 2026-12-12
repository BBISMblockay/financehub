-- ── The board is ONE JOB, not four department lists (20261211200000) ──
-- Blake, 2026-12-11, on what the first board shipped: "This page looks like
-- just suite department lists. Not great. Or even close to our plan." The tabs
-- were the failure, so this file checks the thing that replaced them: a job,
-- its decision, its evidence, and the fact that the thirteen department blocks
-- are SWITCHED OFF rather than deleted.
--
-- Rows of silo_board_blocks may be read here (the table is created by
-- 20261211090000, applied long before this file shipped) -- but its job_key
-- COLUMN is added by 20261211200000, and a column reference resolves at PLAN
-- time, which would abort this whole verify file between a merge and its
-- apply. So every read of that column goes through to_jsonb(b), which needs
-- nothing of the column at plan time.
select
  case
    when to_regclass('public.silo_board_jobs') is null
      then 'MISSING: silo_board_jobs (20261211200000 not applied)'
    when not exists (
      select 1 from pg_class c
       where c.oid = to_regclass('public.silo_board_jobs') and c.relrowsecurity)
      then 'CRITICAL: silo_board_jobs has RLS off -- every workspace would read every job'
    when exists (
      select 1 from pg_policy p
       where p.polrelid = to_regclass('public.silo_board_jobs') and p.polcmd <> 'r')
      then 'CRITICAL: silo_board_jobs has a write policy -- a browser could choose the question the board answers'
    when has_table_privilege('authenticated', 'public.silo_board_jobs', 'insert')
      or has_table_privilege('authenticated', 'public.silo_board_jobs', 'update')
      or has_table_privilege('authenticated', 'public.silo_board_jobs', 'delete')
      then 'CRITICAL: authenticated can write silo_board_jobs'
    when has_table_privilege('anon', 'public.silo_board_jobs', 'select')
      then 'CRITICAL: anon can read silo_board_jobs'
    when to_regclass('public.silo_next_launch_v') is null
      then 'MISSING: silo_next_launch_v -- the job has no launch to be about'
    when not exists (
      select 1 from pg_class c
       where c.oid = to_regclass('public.silo_next_launch_v')
         and 'security_invoker=true' = any (c.reloptions))
      then 'CRITICAL: silo_next_launch_v is not security_invoker -- it would read past RLS'
    when has_table_privilege('anon', 'public.silo_next_launch_v', 'select')
      then 'CRITICAL: anon can read silo_next_launch_v'
    when not exists (
      select 1 from pg_constraint
       where conrelid = to_regclass('public.silo_board_blocks')
         and conname = 'silo_board_blocks_belongs')
      then 'MISSING: silo_board_blocks_belongs -- a block could belong to neither a suite nor a job'
    when (select count(*) from public.silo_board_blocks b
           where b.active and (to_jsonb(b) ->> 'job_key') is not null) < 9
      then 'BROKEN: fewer than nine active job blocks -- the board is missing its decision or its evidence'
    -- A job-less block that is ON is a department list come back -- unless it
    -- is the coverage block, which belongs to no job by design
    -- (20261212080000): it reports on every loop, so it cannot sit in one.
    when exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'job_key') is null
         and coalesce(to_jsonb(b) ->> 'kind', '') <> 'coverage')
      then 'BROKEN: a department block is still active -- the suite lists were the thing that was rejected (20261211200000 owed)'
    when exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'job_key') is not null
         -- 'followup' arrives with 20261211230000 and 'link' with
         -- 20261212020000. Both are allowed here as
         -- well, because this check runs against production while that apply
         -- may still be owed, and a kind the page CAN draw is not a fault.
         -- 'match' arrives with 20261212100000.
         and b.kind not in ('decision', 'evidence', 'moved', 'quiet', 'followup', 'link', 'match'))
      then 'BROKEN: an active job block carries a kind v2/today-board.js cannot draw, so it would be skipped'
    when not exists (
      select 1 from public.silo_board_blocks b
       where b.active and b.kind = 'decision'
         and b.query like '%silo_next_launch_v%')
      then 'BROKEN: the decision no longer reads silo_next_launch_v'
    else 'ok'
  end as silo_board_jobs;
