-- ── Today: the circuit, and the hand-offs it is drawn from (20261212010000) ──
-- Blake, 2026-12-11: "you still in list mode." The numbered findings became a
-- ring, and the wires between them are DATA: one declared query of kind `link`
-- returning from_key, to_key, state and mark. A ring drawn from anything else
-- would be a picture of a circuit nobody measured.
--
-- kind and job_key are read through to_jsonb(b): a column reference resolves at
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
         and pg_get_constraintdef(oid) like '%link%')
      then 'MISSING: the kind CHECK does not allow a link block (20261212010000 not applied)'
    when not exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'kind') = 'link')
      then 'MISSING: no active link block -- Today has no hand-offs to draw (20261212010000 not applied)'
    -- A link block with no title is correct: the ring is the heading. A link
    -- block whose query lost its company token would be read across every
    -- workspace at once, which is the one way this block could be wrong
    -- without looking wrong.
    when exists (
      select 1 from public.silo_board_blocks b
       where b.active and (to_jsonb(b) ->> 'kind') = 'link'
         and position('{{company}}' in b.query) = 0)
      then 'BROKEN: a link block runs without the company token'
    else 'ok'
  end as silo_board_circuit;
