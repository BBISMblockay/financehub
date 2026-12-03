-- Affiliate Studio: retire the seeded demo balances in Test Company.
-- Approved by Blake 2026-12-02. Run the WHOLE file in the Supabase SQL editor.
--
-- WHAT THIS DOES, AND WHY IT IS SHAPED THIS WAY
--
-- The commission ledger is append-only by design: a trigger refuses UPDATE and
-- DELETE even for the service role, because a paid commission that can be
-- deleted is a paid commission nobody can audit. So "cleaning up" seeded money
-- is not a DELETE. It is the same move the module already uses for a refund --
-- append the reversal and let the balance go to zero, with the history intact.
--
-- Three rules this file follows:
--
--   1. ONLY Test Company (549324ed-6e36-45c9-bf7b-b9dbb253d6fc). Baseballism's
--      affiliate data is real -- six affiliates, four codes, one genuinely
--      attributed order and its $4.41 commission -- and is not touched. Every
--      statement below carries the company id; none of them can reach another
--      workspace even if run twice.
--
--   2. ONLY what is still owed. An entry already claimed by a payout that was
--      marked paid is OUT of the balance already, so reversing it would push
--      the balance negative and invent money owed back to the company. The
--      reversal therefore covers exactly the unclaimed remainder.
--
--   3. The live payout stays. 8ed7c138-7778-4641-aa1f-efcf0693a425 is the
--      first real PayPal payout SILO ever made ($35.75, 2026-12-02, PayPal
--      SUCCESS). It is the only evidence the rail works end to end, and it is
--      deliberately left exactly as it is, with its attempt history.
--
-- Safe to run twice: step 2 reverses the balance that exists WHEN IT RUNS, so
-- a second run finds zero and writes nothing.

-- ---------------------------------------------------------------------------
-- Before: what is about to change
-- ---------------------------------------------------------------------------
-- Two numbers, because a draft payout HOLDS the entries it claims: owed today,
-- and owed once the drafts below are voided and those entries come back. The
-- second column is what step 2 reverses.
select 'BEFORE' as phase, a.display_name, l.currency,
       sum(l.amount_cents) filter (
         where not exists (
           select 1 from public.affiliate_payout_items i
             join public.affiliate_payouts p on p.id = i.payout_id
            where i.ledger_entry_id = l.id and p.status <> 'void')
       ) as owed_now_cents,
       sum(l.amount_cents) filter (
         where not exists (
           select 1 from public.affiliate_payout_items i
             join public.affiliate_payouts p on p.id = i.payout_id
            where i.ledger_entry_id = l.id and p.status not in ('void','draft'))
       ) as owed_after_void_cents
  from public.affiliate_commission_ledger l
  join public.affiliates a on a.id = l.affiliate_id
 where l.company_entity_id = '549324ed-6e36-45c9-bf7b-b9dbb253d6fc'
 group by 1,2,3
 order by 2;

-- ---------------------------------------------------------------------------
-- 1. Void the two drafts, which releases the entries they were holding
-- ---------------------------------------------------------------------------
-- affiliate_void_payout() cannot be used here: it reads active_company_id()
-- and can_approve_affiliate_commissions() from the session, and the SQL editor
-- has neither. Its guard -- refuse while a provider attempt is open -- is
-- honoured explicitly below instead, so this cannot release a commission that
-- is in flight at PayPal.

update public.affiliate_payouts p
   set status = 'void',
       void_reason = 'Seeded demo data retired 2026-12-02 (approved by Blake).'
 where p.company_entity_id = '549324ed-6e36-45c9-bf7b-b9dbb253d6fc'
   and p.status = 'draft'
   and not exists (
     select 1 from public.affiliate_payout_sends s
      where s.payout_id = p.id
        and s.environment = 'live'
        and s.state in ('unknown','sent','unclaimed','paid')
   );

-- Only the payouts THIS file voided, matched on the reason it wrote. A payout
-- voided earlier for some other reason keeps whatever state it was left in.
delete from public.affiliate_payout_items i
 using public.affiliate_payouts p
 where i.payout_id = p.id
   and p.company_entity_id = '549324ed-6e36-45c9-bf7b-b9dbb253d6fc'
   and p.status = 'void'
   and p.void_reason = 'Seeded demo data retired 2026-12-02 (approved by Blake).';

-- ---------------------------------------------------------------------------
-- 2. Append one reversal per affiliate for whatever is still owed
-- ---------------------------------------------------------------------------
-- One row per affiliate and currency rather than one per seeded entry: the
-- ledger's own answer to a wrong number is a reversal, and a single explained
-- line reads better in the statement than eleven. created_by is Blake, who
-- approved this.

insert into public.affiliate_commission_ledger
  (company_entity_id, program_id, affiliate_id, kind, source,
   amount_cents, currency, memo, created_by)
select
  '549324ed-6e36-45c9-bf7b-b9dbb253d6fc',
  a.program_id,
  l.affiliate_id,
  'manual_adjustment',
  'manual',
  -sum(l.amount_cents),
  l.currency,
  'Seeded demo balance retired 2026-12-02 (approved by Blake). Reverses the sample data this workspace was set up with; the paid history above it is untouched.',
  '69bd02b7-c711-4d4d-a03b-15d3e88d1932'
  from public.affiliate_commission_ledger l
  join public.affiliates a on a.id = l.affiliate_id
 where l.company_entity_id = '549324ed-6e36-45c9-bf7b-b9dbb253d6fc'
   and not exists (
     select 1 from public.affiliate_payout_items i
       join public.affiliate_payouts p on p.id = i.payout_id
      where i.ledger_entry_id = l.id and p.status <> 'void')
 group by a.program_id, l.affiliate_id, l.currency
having sum(l.amount_cents) <> 0;

-- ---------------------------------------------------------------------------
-- After: every balance should be 0.00, and the live payout still paid
-- ---------------------------------------------------------------------------
select 'AFTER' as phase, a.display_name, l.currency,
       sum(l.amount_cents) filter (
         where not exists (
           select 1 from public.affiliate_payout_items i
             join public.affiliate_payouts p on p.id = i.payout_id
            where i.ledger_entry_id = l.id and p.status <> 'void')
       ) as owed_cents
  from public.affiliate_commission_ledger l
  join public.affiliates a on a.id = l.affiliate_id
 where l.company_entity_id = '549324ed-6e36-45c9-bf7b-b9dbb253d6fc'
 group by 1,2,3
 order by 2;

select 'LIVE PAYOUT KEPT' as phase, status, amount_cents, marked_paid_at
  from public.affiliate_payouts
 where id = '8ed7c138-7778-4641-aa1f-efcf0693a425';
