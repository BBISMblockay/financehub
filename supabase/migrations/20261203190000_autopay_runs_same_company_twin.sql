-- affiliate_autopay_runs.program_id shipped (20261203080000) with a plain
-- single-column reference to affiliate_programs and no same-company twin: the
-- only affiliate reference in the schema without one, which the daily schema
-- check reads as CRITICAL. Every other affiliate table carries a composite
-- (col, company_entity_id) foreign key so a row cannot name another company's
-- parent; on the table that records a Friday money run, that guarantee is the
-- difference between a claim scoped to one workspace and a claim that could
-- name another workspace's program.
--
-- attach_affiliate_same_company_twins() is the one place that knows how to add
-- these (it creates the parent's UNIQUE (id, company_entity_id) first and
-- inherits the sibling's ON DELETE action, CASCADE here). It is idempotent and
-- skips every reference that already has its twin, so this file adds exactly
-- the one that is missing.
select public.attach_affiliate_same_company_twins();

-- Belt and braces: fail loudly here rather than leaving the daily check to
-- find it, if the twin still is not there once the function has run.
do $$
begin
  if not exists (
    select 1 from pg_constraint t
     where t.contype = 'f'
       and t.conrelid = to_regclass('public.affiliate_autopay_runs')
       and t.confrelid = to_regclass('public.affiliate_programs')
       and array_length(t.conkey, 1) = 2
  ) then
    raise exception 'affiliate_autopay_runs.program_id still has no same-company twin';
  end if;
end $$;
