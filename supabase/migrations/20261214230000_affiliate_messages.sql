-- EMAIL YOUR CURRENT AFFILIATES FROM YOUR OWN GMAIL
-- (Blake 2026-12-14: "current comms not evident like if i wanted to reachout to
-- current affiliates with connected gmail"; plan signed off with "looks good",
-- cap 1,500 per send, and "if they came in as DM ... use affiliate email not dm"
-- -- an affiliate with no contact email is written to at the PayPal address
-- they gave at onboarding, never by DM.)
--
-- One row per affiliate per send. The row holds the message AS IT WILL BE SENT
-- (the person wrote it once and saw each copy filled in), and it moves
-- queued -> sending -> sent | failed | unknown only through the functions
-- below, on the person's own approved card, with the mailbox's own proof for
-- 'sent'. Nothing here sends anything: silo-action-run calls the person's own
-- connected mail tool, the same engine as send_affiliate_outreach (20261212010000).


-- ── 1. Where an affiliate is written to ────────────────────────────────────
-- Their contact email; else the payout email they gave at onboarding. Only
-- for someone who manages that affiliate's program in the active workspace,
-- because a payout address is not everybody's to read.
create or replace function public.affiliate_message_address(p_affiliate uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
           nullif(lower(btrim(coalesce(a.contact_email, ''))), ''),
           (select nullif(lower(btrim(coalesce(pa.payout_email, ''))), '')
              from public.affiliate_payout_accounts pa
             where pa.affiliate_id = a.id
               and pa.company_entity_id = a.company_entity_id
               and btrim(coalesce(pa.payout_email, '')) <> ''
             order by pa.created_at desc
             limit 1))
    from public.affiliates a
   where a.id = p_affiliate
     and a.company_entity_id = public.active_company_id()
     and public.can_manage_affiliate_program(a.program_id);
$$;

revoke all on function public.affiliate_message_address(uuid) from public, anon;
grant execute on function public.affiliate_message_address(uuid) to authenticated;


-- ── 2. The messages ─────────────────────────────────────────────────────────
create table if not exists public.affiliate_messages (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id        uuid not null references public.affiliate_programs(id) on delete cascade,
  affiliate_id      uuid not null references public.affiliates(id) on delete cascade,
  -- One press of Send: every row it queued shares this, so "Send the rest"
  -- finds what a closed tab left behind.
  send_group        uuid not null,
  recipient_email   text not null,
  subject           text not null,
  body              text not null,
  state             text not null default 'queued',
  action_id         uuid references public.silo_action_requests(id) on delete set null,
  sent_via          text,
  sent_evidence     text,
  sent_at           timestamptz,
  error             text,
  created_by        uuid references public.profiles(id),
  changed_by        uuid references public.profiles(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint affiliate_messages_state_check
    check (state in ('queued', 'sending', 'sent', 'failed', 'unknown')),
  constraint affiliate_messages_email_shape
    check (recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  constraint affiliate_messages_subject_len
    check (length(btrim(subject)) between 1 and 300),
  constraint affiliate_messages_body_len
    check (length(btrim(body)) between 1 and 20000),
  constraint affiliate_messages_sent_has_proof
    check (state <> 'sent' or (btrim(coalesce(sent_evidence, '')) <> '' and sent_at is not null)),
  constraint affiliate_messages_error_len
    check (error is null or length(error) <= 2000)
);

create index if not exists affiliate_messages_affiliate
  on public.affiliate_messages (company_entity_id, affiliate_id, created_at desc);
create index if not exists affiliate_messages_group
  on public.affiliate_messages (send_group);

alter table public.affiliate_messages enable row level security;

-- Read: whoever manages that program, in the active workspace.
drop policy if exists affiliate_messages_select on public.affiliate_messages;
create policy affiliate_messages_select on public.affiliate_messages
  for select to authenticated
  using (company_entity_id = public.active_company_id()
         and public.can_manage_affiliate_program(program_id));

-- Queue: only as yourself, only 'queued', only to an affiliate of that
-- program who is not ended, and only to the address SILO holds for them.
drop policy if exists affiliate_messages_insert on public.affiliate_messages;
create policy affiliate_messages_insert on public.affiliate_messages
  for insert to authenticated
  with check (company_entity_id = public.active_company_id()
              and public.can_manage_affiliate_program(program_id)
              and created_by = auth.uid()
              and state = 'queued'
              and action_id is null and sent_evidence is null and sent_at is null and sent_via is null
              and exists (select 1 from public.affiliates a
                           where a.id = affiliate_id
                             and a.program_id = affiliate_messages.program_id
                             and a.company_entity_id = affiliate_messages.company_entity_id
                             and a.status <> 'terminated')
              and recipient_email = public.affiliate_message_address(affiliate_id));

-- Take back what has not gone: only a row still queued. No update policy at
-- all: every change of state is one of the functions below.
drop policy if exists affiliate_messages_delete on public.affiliate_messages;
create policy affiliate_messages_delete on public.affiliate_messages
  for delete to authenticated
  using (company_entity_id = public.active_company_id()
         and public.can_manage_affiliate_program(program_id)
         and state = 'queued');

revoke all on public.affiliate_messages from anon;
grant select, insert, delete on public.affiliate_messages to authenticated;

-- 1,500 per press (Blake 2026-12-14). Gmail's own daily limit is about 2,000
-- per Workspace user; one press stays under it.
create or replace function public.affiliate_messages_group_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select count(*) from public.affiliate_messages m where m.send_group = new.send_group) >= 1500 then
    raise exception 'too_many: one send reaches at most 1,500 people' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.affiliate_messages_group_cap() from public, anon, authenticated;

drop trigger if exists affiliate_messages_group_cap on public.affiliate_messages;
create trigger affiliate_messages_group_cap
  before insert on public.affiliate_messages
  for each row execute function public.affiliate_messages_group_cap();


-- Saved messages to send again ("New drop" next month). Written with the
-- merge fields still in them; one list per program.
create table if not exists public.affiliate_message_templates (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id        uuid not null references public.affiliate_programs(id) on delete cascade,
  subject           text not null,
  body              text not null,
  created_by        uuid references public.profiles(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint affiliate_message_templates_subject_len check (length(btrim(subject)) between 1 and 300),
  constraint affiliate_message_templates_body_len check (length(btrim(body)) between 1 and 20000)
);

alter table public.affiliate_message_templates enable row level security;

drop policy if exists affiliate_message_templates_all on public.affiliate_message_templates;
create policy affiliate_message_templates_all on public.affiliate_message_templates
  for all to authenticated
  using (company_entity_id = public.active_company_id()
         and public.can_manage_affiliate_program(program_id))
  with check (company_entity_id = public.active_company_id()
              and public.can_manage_affiliate_program(program_id));

revoke all on public.affiliate_message_templates from anon;
grant select, insert, update, delete on public.affiliate_message_templates to authenticated;


-- ── 3. The authority ────────────────────────────────────────────────────────
alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_authority_check;
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_authority_check
  check (authority = any (array['po_status', 'task_edit', 'local_only', 'payment_request_edit',
                                'connection_write', 'work_record_edit', 'affiliate_outreach',
                                'affiliate_message']));

-- Who may approve sending one affiliate email: somebody who manages that
-- program, in their own session, while the message is waiting (queued, or
-- failed for certain and so safe to try again). Never one 'sending' or
-- 'unknown': it may already be in their inbox.
create or replace function public.silo_action_may_send_affiliate_message(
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
         from public.affiliate_messages m
        where m.id = p_target
          and m.company_entity_id = p_company
          and m.state in ('queued', 'failed')
          and public.can_manage_affiliate_program(m.program_id));
$$;

revoke all on function public.silo_action_may_send_affiliate_message(uuid, uuid, uuid) from public, anon, authenticated;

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
           when 'affiliate_message'    then public.silo_action_may_send_affiliate_message(p_user, p_company, p_target)
           when 'local_only'           then true
           else null
         end;
end;
$function$;

insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection, active)
values
  ('send_affiliate_message', 'email to an affiliate', 'affiliate_message',
   'affiliate_messages', 'send', true, true)
on conflict (capability) do update
   set noun = excluded.noun,
       authority = excluded.authority,
       target_table = excluded.target_table,
       proof_kind = excluded.proof_kind,
       needs_connection = excluded.needs_connection,
       active = excluded.active;


-- ── 4. The card this run belongs to ─────────────────────────────────────────
create or replace function public.silo_action_affiliate_message_card(p_action_id uuid)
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
     and r.capability = 'send_affiliate_message';
  if v_row.id is null then
    raise exception 'unknown_action: no such affiliate email card in this workspace' using errcode = 'check_violation';
  end if;
  if v_row.approved_by is distinct from auth.uid() then
    raise exception 'not_permitted: only the person who approved this card can send it' using errcode = 'insufficient_privilege';
  end if;
  if v_row.target_id is null then
    raise exception 'unknown_message: this card names no message' using errcode = 'check_violation';
  end if;
  return v_row;
end;
$$;

revoke all on function public.silo_action_affiliate_message_card(uuid) from public, anon, authenticated;


-- ── 5. Claim: the message, checked again, held as 'sending' ─────────────────
-- The address is checked against what SILO holds NOW: an affiliate whose
-- email changed since the press is not written to at the old one.
create or replace function public.silo_action_affiliate_message_claim(p_action_id uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_card public.silo_action_requests;
  v_m    record;
  v_now  text;
begin
  v_card := public.silo_action_affiliate_message_card(p_action_id);
  if not public.silo_actions_enabled(v_card.company_entity_id) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;
  if v_card.status <> 'running' then
    raise exception 'not_running: that card is %, so nothing is claimed', v_card.status using errcode = 'check_violation';
  end if;

  select m.id, m.program_id, m.affiliate_id, m.state, m.recipient_email, m.subject, m.body,
         a.status as affiliate_status, a.handle, a.profile_url
    into v_m
    from public.affiliate_messages m
    join public.affiliates a on a.id = m.affiliate_id and a.company_entity_id = m.company_entity_id
   where m.id = v_card.target_id
     and m.company_entity_id = v_card.company_entity_id
   for update of m;

  if v_m.id is null then
    raise exception 'unknown_message: that message is no longer in this workspace' using errcode = 'check_violation';
  end if;
  if not public.can_manage_affiliate_program(v_m.program_id) then
    raise exception 'not_permitted: you do not manage this program' using errcode = 'insufficient_privilege';
  end if;
  if v_m.state not in ('queued', 'failed') then
    raise exception 'not_waiting: that message is already %', v_m.state using errcode = 'check_violation';
  end if;
  if v_m.affiliate_status = 'terminated' then
    raise exception 'ended: that affiliate is no longer in the program' using errcode = 'check_violation';
  end if;
  v_now := public.affiliate_message_address(v_m.affiliate_id);
  if v_now is distinct from v_m.recipient_email then
    raise exception 'address_changed: that affiliate''s email changed since this was written' using errcode = 'check_violation';
  end if;
  if not public.affiliate_outreach_can_contact(
       v_card.company_entity_id, v_m.program_id, v_m.recipient_email, v_m.handle, v_m.profile_url) then
    raise exception 'suppressed: this person asked not to be contacted' using errcode = 'insufficient_privilege';
  end if;

  update public.affiliate_messages
     set state = 'sending', action_id = v_card.id, error = null, changed_by = v_user, updated_at = now()
   where id = v_m.id;

  return json_build_object(
    'message_id', v_m.id,
    'to', v_m.recipient_email,
    'subject', v_m.subject,
    'body', v_m.body);
end;
$$;


-- ── 6. Settle: sent (with proof), failed (certainly not sent) or unknown ────
create or replace function public.silo_action_affiliate_message_settle(
  p_action_id uuid, p_outcome text, p_evidence text, p_sent_via text, p_error text)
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
  v_m        public.affiliate_messages;
  v_rows     integer;
begin
  if p_outcome not in ('sent', 'failed', 'unknown') then
    raise exception 'invalid_outcome: sent, failed or unknown' using errcode = 'check_violation';
  end if;
  if p_outcome = 'sent' and v_evidence = '' then
    raise exception 'evidence_required: pass the sent message''s id' using errcode = 'check_violation';
  end if;
  if length(v_evidence) > 400 then
    raise exception 'invalid_evidence: keep the evidence under 400 characters' using errcode = 'check_violation';
  end if;
  v_card := public.silo_action_affiliate_message_card(p_action_id);

  select * into v_m
    from public.affiliate_messages m
   where m.id = v_card.target_id and m.company_entity_id = v_card.company_entity_id
   for update;
  if v_m.id is null then
    raise exception 'unknown_message: that message is no longer in this workspace' using errcode = 'check_violation';
  end if;
  if v_m.state = 'sent' and p_outcome = 'sent' and v_m.sent_evidence = v_evidence then
    return json_build_object('message_id', v_m.id, 'state', 'sent', 'replayed', true);
  end if;
  if v_card.status <> 'running' then
    raise exception 'not_running: that card is %, so it cannot record a send', v_card.status using errcode = 'check_violation';
  end if;
  if v_m.state <> 'sending' or v_m.action_id is distinct from v_card.id then
    raise exception 'not_claimed: SILO did not prepare that message for this send' using errcode = 'check_violation';
  end if;

  update public.affiliate_messages
     set state = p_outcome,
         sent_evidence = case when p_outcome = 'sent' then v_evidence else null end,
         sent_at = case when p_outcome = 'sent' then now() else null end,
         sent_via = coalesce(v_via, sent_via),
         error = case when p_outcome = 'sent' then null else left(nullif(btrim(coalesce(p_error, '')), ''), 2000) end,
         changed_by = v_user,
         updated_at = now()
   where id = v_m.id and state = 'sending';
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'message_moved: that message changed while this was being recorded' using errcode = 'check_violation';
  end if;
  return json_build_object('message_id', v_m.id, 'state', p_outcome, 'replayed', false);
end;
$$;

revoke all on function public.silo_action_affiliate_message_claim(uuid) from public, anon;
revoke all on function public.silo_action_affiliate_message_settle(uuid, text, text, text, text) from public, anon;
grant execute on function public.silo_action_affiliate_message_claim(uuid) to authenticated;
grant execute on function public.silo_action_affiliate_message_settle(uuid, text, text, text, text) to authenticated;

select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's map of the schema learns the new table.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'refresh_chat_schema_catalog') then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
