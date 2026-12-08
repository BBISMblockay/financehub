-- 20261208020000: AN EXPIRED CARD MUST STOP BLOCKING THE SAME ASK.
--
-- Found live 2026-12-08 01:50, and it is the whole reason Ask SILO read as
-- "blockful" (Blake: "Idk why it feels so locked down. It's not being helpful
-- it's more blockful"). A card carries a 30-minute deadline and
-- silo_action_approve refuses an expired one -- but NOTHING ever changes an
-- expired card's status. It stays `proposed` forever.
--
-- Both one-open-card indexes count a card as open purely by status:
--
--   silo_action_requests_one_open_per_target
--     (company, capability, target_id) where status in
--     ('proposed','approved','running','unknown')
--   silo_action_requests_one_open_per_tool
--     (company, capability, connection_id, detail->>'tool',
--      md5(detail->>'arguments')) where ... same statuses
--
-- So a card that died hours ago still occupies the slot, and the identical ask
-- can never be raised again by ANYONE in that workspace -- the indexes are
-- company-scoped, not per person. Measured on production at 01:52: every open
-- card in the system (2 of 2) was already past its deadline, permanently
-- blocking one Gmail forward and one Linear issue.
--
-- This gives expiry a writer. It is SECURITY DEFINER on purpose and the reason
-- is the company scope above: the card blocking you may have been raised by a
-- coworker, whose row your own RLS will not let you update, so a caller-token
-- sweep would fix only the half of the cases where you blocked yourself.
--
-- What keeps that safe is the WHERE clause, not the caller:
--   * `active_company_id()` -- never another workspace's rows, and the caller's
--     own active company is the only thing it will touch;
--   * `status = 'proposed'` -- an approved, running or `unknown` card is
--     mid-flight and its outcome is the runner's to write. Expiring one of
--     those would lose a write that may already have left SILO;
--   * `expires_at < now()` -- a live card is never touched, so this can never
--     cancel something a person was about to approve;
--   * it only ever moves `proposed` -> `expired`, which is a terminal state
--     the status CHECK already allows and which approve already refuses.
--
-- It changes nothing a person can see except that dead cards stop pretending
-- to be open, and it returns how many it closed so a caller can say so.

create or replace function public.silo_action_expire_overdue()
returns integer
language sql
security definer
set search_path = public
as $$
  with gone as (
    update public.silo_action_requests
       set status = 'expired',
           updated_at = now()
     where company_entity_id = public.active_company_id()
       and status = 'proposed'
       and expires_at is not null
       and expires_at < now()
    returning 1
  )
  select coalesce(count(*), 0)::integer from gone;
$$;

comment on function public.silo_action_expire_overdue() is
  'Closes this company''s past-deadline proposed cards so they stop occupying the one-open-card slot. Definer because the blocking card may be a coworker''s; scoped by active_company_id(), status proposed and expires_at < now().';

revoke all on function public.silo_action_expire_overdue() from public;
revoke all on function public.silo_action_expire_overdue() from anon;
grant execute on function public.silo_action_expire_overdue() to authenticated;
