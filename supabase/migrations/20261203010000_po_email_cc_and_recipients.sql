-- 20261203010000_po_email_cc_and_recipients.sql
--
-- A purchase-order email goes to the factory AND to the people in the company
-- who are always copied on one. Until now the queue held one address, the MCP
-- tool told the application to send to that address only, and a person who
-- wanted a colleague copied had to leave SILO -- which is what happened on
-- 2026-12-02: the CCs were added by hand in the mailbox, outside anything
-- SILO could record, and the record kept one recipient out of three.
--
-- So the cc list becomes DATA, in the two places a person already works:
--   * factories.cc_emails  -- who this factory's emails are always copied to
--   * po_vendor_emails.cc_emails -- the list on this one email, drafted from
--     the factory's and editable before it is queued
-- and the send record keeps the whole list (po_vendor_emails.sent_recipients),
-- so "who got this PO" is answerable from SILO afterwards.
--
-- The authority does not move. A person still queues and edits; the
-- application still only sends what it was handed, and it still may not add a
-- recipient of its own: 'to' plus 'cc' IS the allowed list, and what
-- mark_po_email_sent records is SILO's own copy of that list, never the
-- application's word for who it mailed.
--
-- Idempotent, and no transaction control of its own (auto-apply wraps it).
--
-- NOT APPLIED BY ITS OWN MERGE. GitHub created no workflow runs for the merge
-- that added this file (6d2e5a2, 2026-12-02 19:04 UTC): only the Pages job
-- ran, and `auto-apply-migrations.yml` -- which that push's paths match -- was
-- never started. Nothing to re-run, and that workflow has no manual trigger.
-- It is designed for exactly this: its base is the head of the last
-- SUCCESSFUL run of itself, not the push's own base, so the next push to
-- `main` touching `supabase/migrations/**` or `supabase/functions/**` diffs
-- from there and catches this file up as added, with `mcp` as changed. This
-- comment is that push. Nothing else here is touched; the file's content is
-- what was reviewed on #1476.

-- -- 1. A cc list, cleaned the same way everywhere ---------------------------
-- One helper, so the factory, the email, the draft and the send record all
-- agree on what a cc list is: trimmed, lower-cased, de-duplicated, in order,
-- addresses only, at most ten.
create or replace function public.po_email_clean_cc(p_list text[])
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(a order by a), '{}'::text[])
    from (
      select distinct btrim(lower(x)) as a
        from unnest(coalesce(p_list, '{}'::text[])) as x
       where btrim(x) <> ''
         and position('@' in btrim(x)) > 1
         and length(btrim(x)) <= 320
       order by 1
       limit 10
    ) t;
$$;

comment on function public.po_email_clean_cc(text[]) is
  'Normalises a purchase-order email cc list: trimmed, lower-cased, de-duplicated, sorted, addresses only, at most ten. Used by the factory default, the drafted email, the claim handed to an AI connection and the send record, so all four agree. 20261203010000.';

revoke all on function public.po_email_clean_cc(text[]) from public, anon, silo_revoked;
-- The BROWSER only. A connection never needs it: the two silo_api_* functions
-- that use it are SECURITY DEFINER, so their bodies run with the owner's
-- privileges -- and the integration role's EXECUTE list is the developer
-- API's surface, which the drift check holds to the silo_api_* functions
-- alone (20261203020000 revoked the grant this line used to make).
grant execute on function public.po_email_clean_cc(text[]) to authenticated;

-- A trigger does the cleaning, so a person can type "Bob@X.com, bob@x.com "
-- in the browser and the row is still one clean address: the CHECK below is
-- then a backstop that cannot be argued with, not a thing a page must get
-- right.
create or replace function public.po_email_normalize_cc()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  new.cc_emails := public.po_email_clean_cc(new.cc_emails);
  return new;
end;
$fn$;

comment on function public.po_email_normalize_cc() is
  'BEFORE INSERT/UPDATE on factories and po_vendor_emails: stores cc_emails as po_email_clean_cc() returns it. 20261203010000.';

revoke all on function public.po_email_normalize_cc() from public, anon, authenticated, silo_revoked;

-- -- 2. The factory's standing cc list ---------------------------------------
alter table public.factories
  add column if not exists cc_emails text[] not null default '{}'::text[];

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.factories'::regclass
                    and conname = 'factories_cc_emails_check') then
    alter table public.factories
      add constraint factories_cc_emails_check
      check (cc_emails is not null and cc_emails = public.po_email_clean_cc(cc_emails));
  end if;
end $$;

comment on column public.factories.cc_emails is
  'Who this factory''s purchase-order emails are always copied to. Drafted onto each email, where a person can still change it. 20261203010000.';

drop trigger if exists factories_normalize_cc on public.factories;
create trigger factories_normalize_cc
  before insert or update of cc_emails on public.factories
  for each row execute function public.po_email_normalize_cc();

-- A new column carries no grant of its own: factories is column-granted.
grant select (cc_emails), insert (cc_emails), update (cc_emails)
  on public.factories to authenticated;

-- -- 3. The cc list on the email, and the recipients it went to -------------
alter table public.po_vendor_emails
  add column if not exists cc_emails text[] not null default '{}'::text[];

-- Who it actually went to, written by silo_api_mark_po_email_sent from
-- SILO's own list. A browser may read it and never write it, exactly like
-- sent_evidence: it is the record of what a connection did.
alter table public.po_vendor_emails
  add column if not exists sent_recipients text[];

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.po_vendor_emails'::regclass
                    and conname = 'po_vendor_emails_cc_check') then
    alter table public.po_vendor_emails
      add constraint po_vendor_emails_cc_check
      check (cc_emails is not null and cc_emails = public.po_email_clean_cc(cc_emails));
  end if;
end $$;

comment on column public.po_vendor_emails.cc_emails is
  'The addresses a PERSON put on this email beside the factory. Handed to the AI connection as "cc": with "to" it is the whole list of recipients an application is allowed to use. 20261203010000.';
comment on column public.po_vendor_emails.sent_recipients is
  'Every address this email was sent to, as SILO handed it over (to + cc). Written by silo_api_mark_po_email_sent, never by a browser. 20261203010000.';

drop trigger if exists po_vendor_emails_normalize_cc on public.po_vendor_emails;
create trigger po_vendor_emails_normalize_cc
  before insert or update of cc_emails on public.po_vendor_emails
  for each row execute function public.po_email_normalize_cc();

grant select (cc_emails, sent_recipients), insert (cc_emails), update (cc_emails)
  on public.po_vendor_emails to authenticated;

-- -- 4. The drafted copy carries the factory's cc list ----------------------
create or replace function public.po_vendor_email_draft(p_po_header_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_po        record;
  v_fac       record;
  v_set       record;
  v_ent       record;
  v_styles    integer := 0;
  v_units     numeric := 0;
  v_lines     text := '';
  v_open      text := '';
  v_subject   text;
  v_body      text;
  v_contact   text;
  v_signoff   text;
  v_greeting  text;
  v_company   text;
begin
  select h.id, h.po_name, h.factory_id, h.order_date, h.req_ship_date, h.expected_arrival_date,
         h.status, h.notes, h.is_new_product_po, h.company_entity_id
    into v_po
    from public.po_headers h
   where h.id = p_po_header_id;
  if v_po.id is null then
    raise exception 'unknown_po: no such purchase order' using errcode = 'check_violation';
  end if;

  select f.id, f.factory_name, f.contact_name, f.contact_email, f.payment_terms, f.shipping_terms,
         coalesce(f.cc_emails, '{}'::text[]) as cc_emails
    into v_fac
    from public.factories f
   where f.id = v_po.factory_id;

  select count(*)::integer, coalesce(sum(l.qty), 0)
    into v_styles, v_units
    from public.po_lines l
   where l.po_header_id = v_po.id;

  -- Up to eight lines of the order itself, so the factory can check the email
  -- against the attachment without opening it.
  select coalesce(string_agg(t.line, E'\n'), '')
    into v_lines
    from (
      select '  ' || rpad(coalesce(nullif(btrim(l.title_snapshot), ''), coalesce(l.sku_snapshot, 'Item')), 42)
             || ' ' || to_char(coalesce(l.qty, 0), 'FM999G999G999') as line
        from public.po_lines l
       where l.po_header_id = v_po.id
       order by l.qty desc nulls last
       limit 8
    ) t;

  -- Other purchase orders still with this factory: what a buyer would mention.
  select coalesce(string_agg(t.line, E'\n'), '')
    into v_open
    from (
      select '  ' || h2.po_name || ' (' || h2.status || ')'
             || case when h2.expected_arrival_date is not null
                       then ', expected ' || to_char(h2.expected_arrival_date, 'DD Mon YYYY')
                     else '' end as line
        from public.po_headers h2
        join public.po_status_options o
          on o.company_entity_id = h2.company_entity_id
         and lower(o.name) = lower(h2.status)
       where h2.factory_id = v_po.factory_id
         and h2.company_entity_id = v_po.company_entity_id
         and h2.id <> v_po.id
         and o.is_open = true
       order by h2.order_date desc nulls last
       limit 4
    ) t;

  select s.legal_name, s.purchasing_contact_name, s.purchasing_contact_email, s.purchasing_contact_phone,
         s.po_email_greeting, s.po_email_signoff
    into v_set
    from public.company_settings s
   where s.company_entity_id = v_po.company_entity_id;

  select e.title into v_ent from public.entities e where e.id = v_po.company_entity_id;

  v_company := coalesce(nullif(btrim(coalesce(v_set.legal_name, '')), ''), nullif(btrim(coalesce(v_ent.title, '')), ''));
  v_contact := nullif(btrim(concat_ws(E'\n',
                 nullif(btrim(coalesce(v_set.purchasing_contact_name, '')), ''),
                 v_company,
                 nullif(btrim(coalesce(v_set.purchasing_contact_email, '')), ''),
                 nullif(btrim(coalesce(v_set.purchasing_contact_phone, '')), ''))), '');

  v_greeting := coalesce(nullif(btrim(coalesce(v_set.po_email_greeting, '')), ''),
                         'Hi' || coalesce(' ' || nullif(btrim(coalesce(v_fac.contact_name, '')), ''), '') || ',');
  v_signoff  := coalesce(nullif(btrim(coalesce(v_set.po_email_signoff, '')), ''), 'Thanks,');

  v_subject := concat_ws(' · ',
    nullif(btrim(concat_ws(' ', v_company, coalesce(v_po.po_name, 'Purchase order'))), ''),
    to_char(v_units, 'FM999G999G999') || ' units',
    case when v_po.req_ship_date is not null
           then 'ship by ' || to_char(v_po.req_ship_date, 'DD Mon YYYY') end);

  v_body := v_greeting || E'\n\n'
    || 'Please find attached purchase order ' || coalesce(v_po.po_name, '(unnamed)')
    || case when v_po.order_date is not null then ', dated ' || to_char(v_po.order_date, 'DD Mon YYYY') else '' end
    || '.'
    || case when v_po.is_new_product_po
              then ' This order contains new product, so it needs a pre-production sample before bulk.' else '' end
    || E'\n\n'
    || '  Styles           ' || v_styles::text || E'\n'
    || '  Total units      ' || to_char(v_units, 'FM999G999G999') || E'\n'
    || case when v_po.req_ship_date is not null
              then '  Requested ship   ' || to_char(v_po.req_ship_date, 'DD Mon YYYY') || E'\n' else '' end
    || case when v_po.expected_arrival_date is not null
              then '  Expected arrival ' || to_char(v_po.expected_arrival_date, 'DD Mon YYYY') || E'\n' else '' end
    || case when nullif(btrim(coalesce(v_fac.payment_terms, '')), '') is not null
              then '  Payment terms    ' || v_fac.payment_terms || E'\n' else '' end
    || case when nullif(btrim(coalesce(v_fac.shipping_terms, '')), '') is not null
              then '  Shipping terms   ' || v_fac.shipping_terms || E'\n' else '' end
    || case when v_lines <> '' then E'\n' || v_lines || E'\n' else '' end
    || case when v_open <> '' then E'\nStill open with you:\n' || v_open || E'\n' else '' end
    || case when nullif(btrim(coalesce(v_po.notes, '')), '') is not null
              then E'\n' || v_po.notes || E'\n' else '' end
    || E'\nPlease confirm receipt of this order, the unit prices and the ship date.\n\n'
    || v_signoff
    || case when v_contact is not null then E'\n' || v_contact else '' end;

  return jsonb_build_object(
    'po_header_id', v_po.id,
    'po_name', v_po.po_name,
    'factory_id', v_fac.id,
    'factory_name', v_fac.factory_name,
    'to_email', nullif(btrim(lower(coalesce(v_fac.contact_email, ''))), ''),
    -- Who else this factory's emails are copied to, as the FACTORY records
    -- it: a person can still change it on the email before queueing.
    'cc', to_jsonb(public.po_email_clean_cc(v_fac.cc_emails)),
    'subject', v_subject,
    'body', v_body,
    'styles', v_styles,
    'units', v_units,
    'attachment_filename', coalesce(nullif(btrim(coalesce(v_po.po_name, '')), ''), 'purchase-order') || '.pdf',
    'missing', (
      case when nullif(btrim(lower(coalesce(v_fac.contact_email, ''))), '') is null
             then jsonb_build_array('factory contact email') else '[]'::jsonb end
      || case when v_company is null then jsonb_build_array('company name') else '[]'::jsonb end
      || case when v_contact is null then jsonb_build_array('purchasing contact') else '[]'::jsonb end));
end;
$$;
comment on function public.po_vendor_email_draft(uuid) is
  'The drafted factory email for one purchase order, built from the PO''s own factors (dates, styles, units, new-product flag, notes), the factory''s terms, the other POs still open with that factory, and the company''s purchasing contact. SECURITY INVOKER, so it composes only from rows the caller may read. `missing` names what a person still has to fill in, and `cc` is the factory''s standing copy list. The page stores this text on the queued row: what the person saw and edited is what is handed over. 20261128050000, cc 20261203010000.';

revoke all on function public.po_vendor_email_draft(uuid) from public, anon;
grant execute on function public.po_vendor_email_draft(uuid) to authenticated;

-- -- 5. The claim hands the cc list over ------------------------------------
create or replace function public.silo_api_po_emails_to_send(
  p_limit integer default 10,
  p_idempotency_key text default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_grant   public.silo_api_grants;
  v_company uuid;
  v_user    uuid;
  v_app     text;
  v_key     text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_replay  boolean := false;
  v_used    integer;
  v_room    integer;
  v_limit   integer;
  v_e       record;
  v_raw     text;
  v_claimed jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_n       integer := 0;
  v_step    text;
begin
  v_grant   := public.silo_api_po_email_grant();
  v_company := v_grant.company_entity_id;
  v_user    := v_grant.user_id;
  v_app     := public.silo_api_app_name(v_grant.client_id, v_grant.app_key);
  v_step    := public.po_vendor_send_step(v_company);

  if length(coalesce(v_key, '')) > 100 then
    raise exception 'invalid_idempotency_key: keep it under 100 characters'
      using errcode = 'check_violation';
  end if;

  -- A retry with the same key is the same claim: the same emails come back,
  -- each with a fresh document link, and nothing more is taken.
  if v_key is not null then
    v_replay := exists (
      select 1 from public.po_vendor_emails e
       where e.claimed_by_grant_id = v_grant.id
         and e.idempotency_key = v_key
         and e.status = 'claimed');
  end if;

  if not v_replay then
    -- The cap, taken one call at a time (20261110160000).
    perform pg_advisory_xact_lock(hashtextextended('silo_api_writes:' || v_grant.id::text, 0));
    select count(*) into v_used
      from public.silo_api_writes w
     where w.grant_id = v_grant.id
       and w.created_at > now() - interval '1 day';
    v_room := public.silo_api_write_cap() - v_used;
    if v_room <= 0 then
      raise exception 'write_cap_reached: this connection has used its % writes for today', public.silo_api_write_cap()
        using errcode = 'check_violation';
    end if;
    v_limit := least(greatest(coalesce(p_limit, 10), 1), 10, v_room);
  else
    v_limit := 10;
  end if;

  for v_e in
    select e.id, e.po_header_id, e.to_email, coalesce(e.cc_emails, '{}'::text[]) as cc_emails,
           e.subject, e.body, e.factory_id
      from public.po_vendor_emails e
     where e.company_entity_id = v_company
       and case when v_replay
                  then e.claimed_by_grant_id = v_grant.id and e.idempotency_key = v_key and e.status = 'claimed'
                  else e.status = 'queued'
            end
     order by e.queued_at, e.id
     for update of e skip locked
  loop
    exit when v_n >= v_limit;
    begin
      -- The authority is the approving person's, and it is theirs TODAY: the
      -- same rule that decides whether they could move this PO in SILO.
      if not public.silo_api_may_set_po_status(v_user, v_company, v_e.po_header_id) then
        raise exception 'not_permitted: the person who approved this connection may not act on this purchase order in SILO';
      end if;

      v_raw := encode(extensions.gen_random_bytes(32), 'hex');

      update public.po_vendor_emails
         set status = 'claimed',
             claimed_at = now(),
             claimed_by_grant_id = v_grant.id,
             claimed_by_app = v_app,
             idempotency_key = coalesce(v_key, idempotency_key),
             doc_token_hash = encode(extensions.digest(v_raw, 'sha256'), 'hex'),
             doc_token_expires_at = now() + interval '24 hours',
             updated_at = now()
       where id = v_e.id;

      if not v_replay then
        insert into public.silo_api_writes
          (company_entity_id, grant_id, user_id, via, kind, target_id)
        values
          (v_company, v_grant.id, v_user, 'app', 'po_email_claim', v_e.id);
      end if;

      v_n := v_n + 1;
      v_claimed := v_claimed || jsonb_build_object(
        'draft_id', v_e.id,
        'po_header_id', v_e.po_header_id,
        'to', v_e.to_email,
        -- Everyone this email is copied to, decided by a PERSON in SILO.
        -- It is the whole allowed recipient list with 'to': an application
        -- adds nobody of its own, and mark_po_email_sent records these.
        'cc', to_jsonb(v_e.cc_emails),
        'subject', v_e.subject,
        'body', v_e.body,
        'attachment', jsonb_build_object(
          'filename', (select coalesce(nullif(btrim(coalesce(h.po_name, '')), ''), 'purchase-order') || '.pdf'
                         from public.po_headers h where h.id = v_e.po_header_id),
          'media_type', 'application/pdf',
          -- A path, not a URL: the project's own address belongs to whatever
          -- is serving the call (the MCP function makes it absolute), never
          -- to a literal in the database.
          'url_path', '/functions/v1/po-document?t=' || v_raw,
          'expires_at', now() + interval '24 hours',
          'note', 'The PDF itself comes back in content_base64 beside this link, so a sandbox that cannot reach SILO can still '
                  || 'attach it. The link is this claim''s own, is only this purchase order, and stops working in 24 hours.'));
    exception when others then
      if jsonb_array_length(v_skipped) < 10 then
        v_skipped := v_skipped || jsonb_build_object(
          'draft_id', v_e.id, 'reason', split_part(sqlerrm, ':', 1), 'detail', sqlerrm);
      end if;
    end;
  end loop;

  return json_build_object(
    'claimed', v_claimed,
    'skipped', v_skipped,
    'replayed', v_replay,
    'via', v_app,
    'note', case when v_n = 0 then
      'No purchase-order emails are waiting. A person queues them in SILO first, on the Factories page or in PO Report.' end,
    'next_step', case when v_n > 0 then
      'Attach the PDF -- it comes back with the email itself, base64 in attachment.content_base64, and at attachment.url if you '
      || 'would rather download it -- then send that email from the person''s own mailbox, exactly as written, to the "to" address, '
      || 'copying every address in "cc" and nobody else: no other recipients, no BCC, no follow-ups, no rewording. Then call '
      || 'mark_po_email_sent with its draft_id and the sent message''s id. An email you do not send stays claimed in SILO and a '
      || 'person can put it back.'
      end,
    'moves_po_to', v_step,
    'open_in_silo', '/v2/factories.html');
end;
$$;
comment on function public.silo_api_po_emails_to_send(integer, text) is
  'MCP / developer API tool (po_email:send): hands over up to 10 purchase-order emails a person queued in SILO -- recipient, the cc list that person put on it, subject, body and a link to that PO as a PDF (the MCP function also fetches those bytes and hands them back inline, so an application whose sandbox cannot reach SILO can still attach it) -- for the person''s own AI to send from their own mailbox. "to" plus "cc" is the whole allowed recipient list. Each one claimed is one write against silo_api_write_cap(); the same idempotency key returns the same emails with fresh links and spends nothing. It cannot queue, write or change an email, and SILO sends nothing. 20261128050000, cc 20261203010000.';

revoke all on function public.silo_api_po_emails_to_send(integer, text)
  from public, anon, authenticated, silo_revoked;
grant execute on function public.silo_api_po_emails_to_send(integer, text) to silo_integration;

-- -- 6. The send record keeps every recipient -------------------------------
create or replace function public.silo_api_mark_po_email_sent(
  p_draft_id uuid,
  p_evidence text)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_grant    public.silo_api_grants;
  v_company  uuid;
  v_user     uuid;
  v_app      text;
  v_evidence text := btrim(coalesce(p_evidence, ''));
  v_e        record;
  v_step     text;
  v_moved    boolean := false;
  v_why      text;
  v_rows     integer;
  v_recipients text[];
  v_to       text;
begin
  v_grant   := public.silo_api_po_email_grant();
  v_company := v_grant.company_entity_id;
  v_user    := v_grant.user_id;
  v_app     := public.silo_api_app_name(v_grant.client_id, v_grant.app_key);

  if v_evidence = '' then
    raise exception 'evidence_required: pass the sent message''s id (or another reference a person can look up)'
      using errcode = 'check_violation';
  end if;
  if length(v_evidence) > 500 then
    raise exception 'invalid_evidence: keep the evidence under 500 characters'
      using errcode = 'check_violation';
  end if;

  select e.* into v_e
    from public.po_vendor_emails e
   where e.id = p_draft_id
     and e.company_entity_id = v_company;
  if v_e.id is null then
    raise exception 'unknown_draft: no such queued purchase-order email in this company'
      using errcode = 'check_violation';
  end if;

  -- Calling it again for the same email is the same record, not a second one.
  if v_e.status = 'sent' then
    return json_build_object(
      'recorded', true, 'replayed', true,
      'draft_id', v_e.id, 'po_header_id', v_e.po_header_id,
      'sent_at', v_e.sent_at, 'evidence', v_e.sent_evidence, 'via', v_e.sent_via,
      'recipients', to_jsonb(coalesce(v_e.sent_recipients, '{}'::text[])));
  end if;

  if v_e.status <> 'claimed' or v_e.claimed_by_grant_id is distinct from v_grant.id then
    raise exception 'not_claimed: this connection did not take that email, so it cannot record it as sent'
      using errcode = 'insufficient_privilege';
  end if;

  -- WHO it went to is SILO's own list, never the application's word for it:
  -- the "to" address plus every cc a person put on the email. That is the
  -- list handed over, and the only list an application was allowed to use.
  --
  -- The factory's address leads it and is NOT passed back through the cleaner
  -- with the rest: po_email_clean_cc caps a list at ten, which is the cap on
  -- the CC list alone -- ten CCs plus a factory are eleven recipients, and
  -- running the eleven through it would drop whichever sorted last, silently,
  -- from the record of a send that really did go to all of them.
  v_to := btrim(lower(coalesce(v_e.to_email, '')));
  select array[v_to] || coalesce(array_agg(a order by a), '{}'::text[])
    into v_recipients
    from unnest(public.po_email_clean_cc(coalesce(v_e.cc_emails, '{}'::text[]))) a
   where a <> v_to;

  update public.po_vendor_emails
     set status = 'sent',
         sent_at = now(),
         sent_evidence = v_evidence,
         sent_via = v_app,
         sent_recipients = v_recipients,
         doc_token_hash = null,
         doc_token_expires_at = null,
         updated_at = now()
   where id = v_e.id
     and status = 'claimed';
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'draft_moved: that email changed while this was being recorded. Read it again before recording it.'
      using errcode = 'check_violation';
  end if;

  -- The PO moves on, when the company has a step for it, that step allows a
  -- connection to set it, and the approving person may move this PO. Each of
  -- those failing is reported, never silent: the email IS recorded either way.
  v_step := public.po_vendor_send_step(v_company);
  if v_step is null then
    v_why := 'This company has no step that means the factory has the order, so the PO was left where it is.';
  elsif not public.silo_api_may_set_po_status(v_user, v_company, v_e.po_header_id) then
    v_why := 'The person who approved this connection may not change this purchase order in SILO, so its step was left alone.';
  else
    update public.po_headers
       set status = v_step
     where id = v_e.po_header_id
       and company_entity_id = v_company
       and status is distinct from v_step;
    get diagnostics v_rows = row_count;
    v_moved := v_rows > 0;
    if not v_moved then
      v_why := 'The purchase order was already at that step.';
    end if;
  end if;

  return json_build_object(
    'recorded', true, 'replayed', false,
    'draft_id', v_e.id,
    'po_header_id', v_e.po_header_id,
    'sent_at', now(),
    'evidence', v_evidence,
    'via', v_app,
    'recipients', to_jsonb(v_recipients),
    'po_moved_to', case when v_moved then v_step end,
    'note', v_why,
    'open_in_silo', '/v2/factories.html');
end;
$$;
comment on function public.silo_api_mark_po_email_sent(uuid, text) is
  'MCP / developer API tool (po_email:send): records one claimed purchase-order email as sent by the person who approved the connection, with the sent message''s id as evidence and SILO''s own recipient list (to + cc) as who got it, retires its document link, and moves the PO to the company''s vendor-send step when that step allows it. Calling it again for the same email returns the first record. 20261128050000, recipients 20261203010000.';

revoke all on function public.silo_api_mark_po_email_sent(uuid, text)
  from public, anon, authenticated, silo_revoked;
grant execute on function public.silo_api_mark_po_email_sent(uuid, text) to silo_integration;
