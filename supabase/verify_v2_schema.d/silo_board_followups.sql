-- ── Today: the follow-up strip and the dock note (20261211230000) ──
-- Blake, 2026-12-11: "we need it to look more aligned to artifact and have the
-- agentic-ness". Most of that is layout; the two pieces that are DATA are a
-- strip of follow-ups (a live count, and the page that owns the work behind it)
-- and the line under an opened query saying what those rows are not.
--
-- job_key and kind are read through to_jsonb(b): a column reference resolves at
-- PLAN time, which would abort this whole verify file between a merge and the
-- apply that adds the column.
select
  case
    when to_regclass('public.silo_board_blocks') is null
      then 'MISSING: silo_board_blocks (20261211090000 not applied)'
    when not exists (
      select 1 from pg_constraint
       where conrelid = to_regclass('public.silo_board_blocks')
         and conname = 'silo_board_blocks_kind_check'
         and pg_get_constraintdef(oid) like '%followup%')
      then 'MISSING: the kind CHECK does not allow a followup block (20261211230000 not applied)'
    when not exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'kind') = 'followup')
      then 'MISSING: no active followup block -- the page has nowhere to send a reader next (20261211230000 not applied)'
    when exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'kind') = 'evidence'
         and (to_jsonb(b) ->> 'job_key') is not null
         and coalesce(btrim(b.subtitle), '') = '')
      then 'BROKEN: an evidence block opens a query with no line saying what its rows are not'
    else 'ok'
  end as silo_board_followups;
