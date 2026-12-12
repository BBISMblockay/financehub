-- SILO SENDS AFFILIATE OUTREACH FROM THE PERSON'S OWN CONNECTED MAILBOX
-- (Blake 2026-12-11: "aff studio should show gmail connection as well?",
-- "'you send from your mailbox' shouldn't that read (if connected) 'Silo uses
-- your Gmail to send'").
--
-- One more capability beside send_po_email, on the same engine: a card
-- (silo_action_requests), an approval that checks the approver's authority
-- (silo_action_authority_ok), one run per card (silo_action_run_start), proof
-- from the mailbox's own message id, and only then the record. Nothing here
-- sends anything: silo-action-run calls the person's own connected tool.
--
-- Three functions, all judged by the CALLER's own session (auth.uid() and the
-- active workspace) rather than by a user id somebody passes in:
--   * silo_action_outreach_claim      mints the person's sign-up link, once per run
--   * silo_action_outreach_release    takes an unsent link back after a send that
--                                     certainly did not happen
--   * silo_action_outreach_mark_sent  records the send, with the mailbox's proof
-- The routine clock has no session, so silo_action_may_send_affiliate_outreach
-- answers false for it: outreach is never sent by a schedule.

begin;

-- ── 1. The authority ────────────────────────────────────────────────────────
alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_authority_check;
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_authority_check
  check (authority = any (array['po_status', 'task_edit', 'local_only', 'payment_request_edit',
                                'connection_write', 'work_record_edit', 'affiliate_outreach']));

-- Who may approve sending one outreach email: somebody who manages that
-- program, in their own session, while the message is still waiting, still an
-- email, and carries no link yet (a message whose link was already copied by
-- hand may be in somebody's inbox; minting a second would cancel it).
create or replace function public.silo_action_may_send_affiliate_outreach(
  p_user uuid, p_company uuid, p_target uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user is not null
     and p_user = auth.uid()
     and p_company = public.active_company_id()
     and exists (
       select 1
         from public.affiliate_outreach_drafts d
        where d.id = p_target
          and d.company_entity_id = p_company
          and d.channel = 'email'
          and btrim(coalesce(d.recipient_email, '')) <> ''
          and d.state in ('draft', 'approved')
          and d.token_id is null
          and public.can_manage_affiliate_program(d.program_id));
$$;

revoke all on function public.silo_action_may_send_affiliate_outreach(uuid, uuid, uuid) from public, anon, authenticated;

-- The one authority CASE, copied from production and extended by one line.
create or replace function public.silo_action_authority_ok(
  p_user uuid, p_company uuid, p_capability text, p_target uuid, p_connection uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_cap public.silo_action_capabilities;
begin
  if p_user is null or p_company is null then return false; end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = p_capability;
  if v_cap.capability is null or v_cap.active is not true then return false; end if;

  -- A capability that names a SILO table must be given a record.
  if v_cap.target_table is not null and p_target is null then return false; end if;

  return case v_cap.authority
           when 'po_status'            then public.silo_api_may_set_po_status(p_user, p_company, p_target)
           when 'task_edit'            then public.silo_action_may_create_tracker_issue(p_user, p_company, p_target)
           when 'payment_request_edit' then public.silo_action_may_edit_payment_request(p_user, p_company, p_target)
           when 'connection_write'     then public.silo_action_may_call_connection_tool(p_user, p_company, p_connection)
           when 'work_record_edit'     then public.silo_action_may_edit_work_record(p_user, p_company, p_target, v_cap.target_table)
           when 'affiliate_outreach'   then public.silo_action_may_send_affiliate_outreach(p_user, p_company, p_target)
           when 'local_only'           then true
           else null
         end;
end;
$function$;

insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection, active)
values
  ('send_affiliate_outreach', 'affiliate outreach email', 'affiliate_outreach',
   'affiliate_outreach_drafts', 'send', true, true)
on conflict (capability) do update
   set noun = excluded.noun,
       authority = excluded.authority,
       target_table = excluded.target_table,
       proof_kind = excluded.proof_kind,
       needs_connection = excluded.needs_connection,
       active = excluded.active;

-- ── 2. The card this run belongs to ─────────────────────────────────────────
-- Shared by the three below: the caller's own approved outreach card, running.
-- 'running' is set only by silo_action_run_start for the one attempt that
-- acquired the run, so a second press can never reach the claim.
create or replace function public.silo_action_outreach_card(p_action_id uuid)
returns public.silo_action_requests
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.silo_action_requests;
begin
  if auth.uid() is null or public.active_company_id() is null then
    raise exception 'no_active_company: sign in and pick a workspace first' using errcode = 'check_violation';
  end if;
  select * into v_row
    from public.silo_action_requests r
   where r.id = p_action_id
     and r.company_entity_id = public.active_company_id()
     and r.capability = 'send_affiliate_outreach';
  if v_row.id is null then
    raise exception 'unknown_action: no such outreach card in this workspace' using errcode = 'check_violation';
  end if;
  if v_row.approved_by is distinct from auth.uid() then
    raise exception 'not_permitted: only the person who approved this card can send it' using errcode = 'insufficient_privilege';
  end if;
  if v_row.target_id is null then
    raise exception 'unknown_draft: this card names no message' using errcode = 'check_violation';
  end if;
  return v_row;
end;
$$;

revoke all on function public.silo_action_outreach_card(uuid) from public, anon, authenticated;

-- ── 3. Claim: the person's own sign-up link, minted once ─────────────────────
create or replace function public.silo_action_outreach_claim(p_action_id uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_card    public.silo_action_requests;
  v_d       record;
  v_link    json;
begin
  v_card := public.silo_action_outreach_card(p_action_id);
  if not public.silo_actions_enabled(v_card.company_entity_id) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;
  if v_card.status <> 'running' then
    raise exception 'not_running: that card is %, so nothing is claimed', v_card.status using errcode = 'check_violation';
  end if;

  select d.id, d.program_id, d.prospect_id, d.channel, d.state, d.token_id,
         lower(btrim(coalesce(d.recipient_email, ''))) as email, d.subject, d.body,
         p.handle, p.profile_url, pr.status as program_status
    into v_d
    from public.affiliate_outreach_drafts d
    join public.affiliate_prospects p on p.id = d.prospect_id and p.company_entity_id = d.company_entity_id
    join public.affiliate_programs pr on pr.id = d.program_id and pr.company_entity_id = d.company_entity_id
   where d.id = v_card.target_id
     and d.company_entity_id = v_card.company_entity_id
   for update of d;

  if v_d.id is null then
    raise exception 'unknown_draft: that message is no longer in this workspace' using errcode = 'check_violation';
  end if;
  if not public.can_manage_affiliate_program(v_d.program_id) then
    raise exception 'not_permitted: you do not manage this program' using errcode = 'insufficient_privilege';
  end if;
  if v_d.channel <> 'email' or v_d.email = '' then
    raise exception 'not_email: that message has no email address to send to' using errcode = 'check_violation';
  end if;
  if v_d.state not in ('draft', 'approved') then
    raise exception 'not_waiting: that message is already %', v_d.state using errcode = 'check_violation';
  end if;
  if v_d.token_id is not null then
    raise exception 'already_has_link: that message already carries a sign-up link, so SILO will not mint a second one'
      using errcode = 'check_violation';
  end if;
  if v_d.program_status <> 'active' then
    raise exception 'program_not_active: outreach goes out only for an active program' using errcode = 'check_violation';
  end if;
  if not public.affiliate_outreach_can_contact(
       v_card.company_entity_id, v_d.program_id, v_d.email, v_d.handle, v_d.profile_url) then
    raise exception 'suppressed: this person asked not to be contacted' using errcode = 'insufficient_privilege';
  end if;

  v_link := public.affiliate_outreach_mint_signup(
    v_card.company_entity_id, v_d.program_id, v_d.prospect_id, v_d.email, v_user);

  update public.affiliate_outreach_drafts
     set token_id = (v_link ->> 'token_id')::uuid, changed_by = v_user
   where id = v_d.id;

  insert into public.silo_api_writes
    (company_entity_id, grant_id, user_id, via, kind, target_id, idempotency_key)
  values
    (v_card.company_entity_id, null, v_user, 'ask_silo', 'outreach_claim', v_d.id, 'action:' || v_card.id::text);

  return json_build_object(
    'draft_id', v_d.id,
    'to', v_d.email,
    'subject', v_d.subject,
    'body', v_d.body,
    'token_id', v_link ->> 'token_id',
    'signup_url', v_link ->> 'url',
    'expires_at', v_link ->> 'expires_at');
end;
$$;

-- ── 4. Release: a link for a send that certainly did not happen ──────────────
-- Only the token this card minted, only while unused, and only while the
-- message still carries it. A send whose outcome is UNKNOWN is never released:
-- the email may be in their inbox with that link in it.
create or replace function public.silo_action_outreach_release(p_action_id uuid, p_token_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_card public.silo_action_requests;
  v_rows integer;
begin
  v_card := public.silo_action_outreach_card(p_action_id);
  if v_card.status not in ('running', 'failed') then
    raise exception 'not_releasable: that card is %', v_card.status using errcode = 'check_violation';
  end if;

  update public.affiliate_outreach_drafts
     set token_id = null, changed_by = auth.uid()
   where id = v_card.target_id
     and company_entity_id = v_card.company_entity_id
     and token_id = p_token_id
     and state in ('draft', 'approved');
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return 0; end if;

  update public.affiliate_access_tokens
     set revoked_at = now(), revoked_by = auth.uid()
   where id = p_token_id
     and company_entity_id = v_card.company_entity_id
     and revoked_at is null
     and first_used_at is null;
  return v_rows;
end;
$$;

-- ── 5. Mark sent: only with the mailbox's own proof ───────────────────────────
create or replace function public.silo_action_outreach_mark_sent(
  p_action_id uuid, p_evidence text, p_sent_via text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user     uuid := auth.uid();
  v_card     public.silo_action_requests;
  v_evidence text := btrim(coalesce(p_evidence, ''));
  v_via      text := left(nullif(btrim(coalesce(p_sent_via, '')), ''), 120);
  v_d        public.affiliate_outreach_drafts;
  v_rows     integer;
begin
  if v_evidence = '' then
    raise exception 'evidence_required: pass the sent message''s id' using errcode = 'check_violation';
  end if;
  if length(v_evidence) > 400 then
    raise exception 'invalid_evidence: keep the evidence under 400 characters' using errcode = 'check_violation';
  end if;
  v_card := public.silo_action_outreach_card(p_action_id);

  select * into v_d
    from public.affiliate_outreach_drafts d
   where d.id = v_card.target_id and d.company_entity_id = v_card.company_entity_id
   for update;
  if v_d.id is null then
    raise exception 'unknown_draft: that message is no longer in this workspace' using errcode = 'check_violation';
  end if;
  if v_d.state = 'sent' and position(v_evidence in coalesce(v_d.sent_evidence, '')) > 0 then
    return json_build_object('draft_id', v_d.id, 'state', 'sent', 'replayed', true);
  end if;
  if v_card.status <> 'running' then
    raise exception 'not_running: that card is %, so it cannot record a send', v_card.status using errcode = 'check_violation';
  end if;
  if v_d.state not in ('draft', 'approved') or v_d.token_id is null then
    raise exception 'not_claimed: SILO did not prepare that message for this send' using errcode = 'check_violation';
  end if;

  update public.affiliate_outreach_drafts
     set state = 'sent',
         approved_by = coalesce(approved_by, v_user),
         approved_at = coalesce(approved_at, now()),
         sent_marked_by = v_user,
         sent_marked_at = now(),
         sent_evidence = 'Sent from ' || coalesce(v_via, 'your mailbox') || ' · ' || v_evidence,
         sent_via_app = coalesce(v_via, 'ask_silo'),
         changed_by = v_user
   where id = v_d.id
     and state in ('draft', 'approved');
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'draft_moved: that message changed while this was being recorded' using errcode = 'check_violation';
  end if;

  return json_build_object('draft_id', v_d.id, 'state', 'sent', 'replayed', false, 'via', coalesce(v_via, 'ask_silo'));
end;
$$;

revoke all on function public.silo_action_outreach_claim(uuid) from public, anon;
revoke all on function public.silo_action_outreach_release(uuid, uuid) from public, anon;
revoke all on function public.silo_action_outreach_mark_sent(uuid, text, text) from public, anon;
grant execute on function public.silo_action_outreach_claim(uuid) to authenticated;
grant execute on function public.silo_action_outreach_release(uuid, uuid) to authenticated;
grant execute on function public.silo_action_outreach_mark_sent(uuid, text, text) to authenticated;

commit;
