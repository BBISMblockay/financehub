-- 20261201200000 -- a claimed PO email that was never sent is not a dead end.
--
-- WHAT WENT WRONG. A connection claims a queued email, and from that moment
-- the Factories page shows a flat "With your AI" pill. If the AI then does not
-- send it -- it hit an error, the person changed their mind, the conversation
-- ended -- the row stays `claimed` forever: the browser's UPDATE policy allows
-- only ('queued', 'cancelled') in its USING clause, so the person cannot move
-- it, and po_vendor_emails_one_live_per_po means they cannot queue another for
-- that purchase order either. The PO is stranded.
--
-- Found on production 2026-12-01: Blake's own test claim could not be sent
-- (the document link was failing), and there was no way to put it back.
--
-- THE RULE. The person who could queue it can always take it back. Taking it
-- back is not a plain UPDATE, because it must also RETIRE THE DOCUMENT LINK --
-- a token minted for a claim that no longer exists must stop opening the PO --
-- and the browser deliberately has no UPDATE grant on the token columns
-- (verify_v2_schema.sql asserts that, and it stays true). So it is one
-- SECURITY DEFINER function that does the whole thing, under the same
-- authority as queueing.
--
-- A claim that is never taken back still sits there; a timeout is a separate
-- decision and is not made here.

create or replace function public.po_vendor_email_take_back(p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.po_vendor_emails;
begin
  select * into v_row
    from public.po_vendor_emails
   where id = p_id
     and company_entity_id = public.active_company_id()
   for update;

  if v_row.id is null then
    raise exception 'unknown_email: no such queued email in this workspace'
      using errcode = 'check_violation';
  end if;

  -- The same authority as queueing it in the first place.
  if not public.may_queue_po_vendor_email(v_row.company_entity_id, v_row.po_header_id) then
    raise exception 'not_allowed: you may not change this purchase order'
      using errcode = 'insufficient_privilege';
  end if;

  if v_row.status = 'queued' then
    return jsonb_build_object('id', v_row.id, 'status', 'queued', 'changed', false);
  end if;
  if v_row.status <> 'claimed' then
    raise exception 'already_%: this email can no longer be taken back', v_row.status
      using errcode = 'check_violation';
  end if;

  update public.po_vendor_emails
     set status = 'queued',
         claimed_at = null,
         claimed_by_grant_id = null,
         claimed_by_app = null,
         idempotency_key = null,
         doc_token_hash = null,          -- the link minted for that claim dies with it
         doc_token_expires_at = null,
         updated_at = now()
   where id = v_row.id
   returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'changed', true);
end;
$$;

comment on function public.po_vendor_email_take_back(uuid) is
  'Returns a CLAIMED purchase-order email to the queue and retires the document link that claim was given, for a person with the authority to queue it. The browser has no UPDATE grant on the token columns, which is why this is one definer function rather than a policy change. 20261201200000.';

revoke all on function public.po_vendor_email_take_back(uuid)
  from public, anon, silo_integration, silo_revoked;
grant execute on function public.po_vendor_email_take_back(uuid) to authenticated;

-- -- Verify ---------------------------------------------------------------------
do $$
declare
  v_missing text := '';
begin
  if not has_function_privilege('authenticated', 'public.po_vendor_email_take_back(uuid)', 'execute') then
    v_missing := v_missing || ' the Factories page cannot take a claimed email back;';
  end if;
  if exists (select 1 from unnest(array['anon', 'silo_integration']) r(role)
              where has_function_privilege(r.role, 'public.po_vendor_email_take_back(uuid)', 'execute')) then
    v_missing := v_missing || ' a connection or a signed-out caller can take an email back;';
  end if;
  if position('doc_token_hash = null' in pg_get_functiondef(to_regprocedure('public.po_vendor_email_take_back(uuid)'))) = 0 then
    v_missing := v_missing || ' taking an email back leaves its document link alive;';
  end if;
  if position('may_queue_po_vendor_email' in pg_get_functiondef(to_regprocedure('public.po_vendor_email_take_back(uuid)'))) = 0 then
    v_missing := v_missing || ' taking an email back does not check who is asking;';
  end if;
  if v_missing <> '' then
    raise exception '20261201200000 did not take:%', v_missing;
  end if;
end $$;
