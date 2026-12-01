-- Close the gaps the nightly deployment-drift check reports, and record a
-- PayPal payout that came back after it had already succeeded.
--
-- Six separate things, each small, each the same shape of mistake: a default
-- Supabase grant nobody revoked, an allowlist that a later migration made
-- stale, or a rule written once and then quietly outgrown. Every step checks
-- before it changes, so the file is safe to re-run.

-- ── 1. Usage billing is not writable from a browser ──────────────────────────
-- 20261130043000 granted SELECT and revoked anon, but `authenticated` already
-- held INSERT/UPDATE/DELETE from Supabase's default privileges for new tables
-- in `public` -- a GRANT does not take anything away. A workspace could write
-- its own bill. The policies were SELECT-only all along, so RLS refused the
-- write; this removes the privilege as well, which is what the drift check
-- asks for and what makes it true whatever happens to a policy later.
-- Named one at a time, and only where the table is there: this file is also
-- executed by test fixtures that build a subset of the schema, and a revoke on
-- a table that does not exist would take the whole transaction with it.
do $$
declare t text;
begin
  foreach t in array array['billing_usage_postings', 'billing_usage_settings'] loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('revoke insert, update, delete on public.%I from authenticated', t);
      execute format('revoke insert, update, delete on public.%I from anon', t);
    end if;
  end loop;
end $$;
-- Those two are also `billing_%` tables, so the Stripe mirror check was red
-- for the same reason. Nothing else under stripe_% / billing_% keeps a write
-- grant: asserted in verify_v2_schema.sql.

-- ── 2. The freight correction record is read-only to a browser ───────────────
-- Same default-privilege story on landed_cost_backfill_log (20261128040000):
-- it is the record of what the correction changed, and nothing in the app
-- writes it.
do $$
begin
  if to_regclass('public.landed_cost_backfill_log') is not null then
    revoke insert, update, delete on public.landed_cost_backfill_log from authenticated;
    revoke all on public.landed_cost_backfill_log from anon;
  end if;
end $$;

-- ── 3. The integration role holds no grant outside its API surface ───────────
-- po_vendor_send_step(uuid) is a helper the PO-email RPCs call INSIDE their
-- own definer bodies, so they do not need the caller to hold it, and it is not
-- on silo_api_path_allowed() -- PostgREST never offers it. The grant to
-- silo_integration was therefore a privilege with no use, which is exactly
-- what that check is for. `authenticated` keeps it: the page reads the step.
do $$
begin
  if to_regprocedure('public.po_vendor_send_step(uuid)') is not null
     and exists (select 1 from pg_roles where rolname = 'silo_integration') then
    revoke execute on function public.po_vendor_send_step(uuid) from silo_integration;
  end if;
end $$;

-- ── 4. A trigger function is not a client entry point ────────────────────────
-- billing_gate_for_new_company() returns trigger, so EXECUTE means nothing to
-- a caller, but leaving the default grant in place means the anon-reachable
-- SECURITY DEFINER check has to carry its name for ever. Revoke it instead;
-- the trigger fires regardless of the invoking role's privileges.
do $$
begin
  if to_regprocedure('public.billing_gate_for_new_company()') is not null then
    revoke all on function public.billing_gate_for_new_company() from public, anon, authenticated;
  end if;
end $$;

-- ── 5. Every shopify_connections column except a live credential ─────────────
-- 20261130200000 added refresh_token and refresh_token_expires_at without
-- re-running the grant block, so Integrations fails the moment it names
-- either. The EXPIRY is ordinary metadata and is granted. The refresh token
-- itself is a live credential -- it mints Admin API tokens -- so it stays
-- withheld by column privilege exactly like access_token, and
-- verify_v2_schema.sql now asserts that rather than reporting it as a gap.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'shopify_connections'
                and column_name = 'refresh_token_expires_at') then
    grant select (refresh_token_expires_at) on public.shopify_connections to authenticated;
  end if;
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'shopify_connections'
                and column_name = 'refresh_token') then
    revoke select (refresh_token) on public.shopify_connections from authenticated, anon;
  end if;
end $$;

-- ── 6. A SET NULL reference's twin must not say NO ACTION ────────────────────
-- attach_affiliate_same_company_twins() adds, for every single-column
-- affiliate reference, a composite (col, company_entity_id) twin so a row
-- cannot point at another company's parent. It always added it with NO ACTION.
--
-- Beside a CASCADE or a RESTRICT sibling that is harmless: the row is deleted
-- either way, or the delete is refused either way. Beside a SET NULL sibling
-- it is not. 20261124210000 made affiliate_customer_social.program_id and
-- affiliate_customer_scans.program_id ON DELETE SET NULL precisely so that
-- deleting a program KEEPS what SILO learned about the company's customers;
-- 20261125233000 then re-ran the twin function and put a NO ACTION twin beside
-- each. The delete still works today -- but only because the SET NULL trigger
-- happens to have been created first, so it fires first and leaves a NULL that
-- a MATCH SIMPLE composite tolerates. Built in the other order the same pair
-- REFUSES the delete outright (measured on PostgreSQL 16, 2026-12-01). A
-- guarantee resting on trigger creation order is not a guarantee.
--
-- So: a SET NULL reference's twin is rebuilt to set the same column null, and
-- a twin added from here on inherits its sibling's action. Nothing else is
-- touched -- the CASCADE and RESTRICT twins stay exactly as they are, and
-- rewriting fifty-odd constraints to no effect is not worth the locks. The
-- eighteen that are rebuilt are on tables of a few thousand rows at most, and
-- their rows already satisfy the constraint, so revalidation cannot fail.
create or replace function public.attach_affiliate_same_company_twins()
returns void
language plpgsql
as $fn$
declare
  r record;
  v_uq text;
  v_fk text;
  v_act text;
begin
  for r in
    select c.conrelid, c.confrelid, cl.relname as child, pl.relname as parent, ca.attname as col,
           c.confdeltype
      from pg_constraint c
      join pg_class cl on cl.oid = c.conrelid
      join pg_namespace n on n.oid = cl.relnamespace
      join pg_class pl on pl.oid = c.confrelid
      join pg_attribute ca on ca.attrelid = c.conrelid and ca.attnum = c.conkey[1]
      join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
     where c.contype = 'f'
       and n.nspname = 'public'
       and array_length(c.conkey, 1) = 1
       and pa.attname = 'id'
       and (cl.relname = 'affiliates' or cl.relname like 'affiliate\_%')
       and (pl.relname = 'affiliates' or pl.relname like 'affiliate\_%')
       and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid
                    and a.attname = 'company_entity_id' and not a.attisdropped)
       and exists (select 1 from pg_attribute a where a.attrelid = c.confrelid
                    and a.attname = 'company_entity_id' and not a.attisdropped)
     order by 3, 5
  loop
    v_uq := left(r.parent, 48) || '_id_company_key';
    if not exists (select 1 from pg_constraint where conrelid = r.confrelid and conname = v_uq) then
      execute format('alter table public.%I add constraint %I unique (id, company_entity_id)', r.parent, v_uq);
    end if;
    -- Only the referencing column is ever nulled: company_entity_id is NOT
    -- NULL on every one of these tables, and a twin that tried to null it
    -- would fail at delete time rather than here. CASCADE is taken as it is
    -- found; anything else stays NO ACTION, as before.
    v_act := case r.confdeltype
               when 'n' then format(' on delete set null (%I)', r.col)
               when 'd' then format(' on delete set default (%I)', r.col)
               when 'c' then ' on delete cascade'
               when 'r' then ' on delete restrict'
               else '' end;   -- 'a' = NO ACTION, the default and the old behaviour
    v_fk := left(r.child, 30) || '_' || left(r.col, 20) || '_same_co';
    if not exists (select 1 from pg_constraint where conrelid = r.conrelid and conname = v_fk) then
      execute format('alter table public.%I add constraint %I foreign key (%I, company_entity_id) references public.%I (id, company_entity_id)%s',
                     r.child, v_fk, r.col, r.parent, v_act);
    elsif r.confdeltype = 'n'
      and (select confdeltype from pg_constraint where conrelid = r.conrelid and conname = v_fk) <> 'n' then
      -- The twin is there and would REFUSE a delete its sibling is meant to
      -- survive. Replace it; the rows already satisfy it, so revalidation
      -- cannot fail on data. Only this case: see the note above.
      execute format('alter table public.%I drop constraint %I', r.child, v_fk);
      execute format('alter table public.%I add constraint %I foreign key (%I, company_entity_id) references public.%I (id, company_entity_id)%s',
                     r.child, v_fk, r.col, r.parent, v_act);
    end if;
  end loop;
end $fn$;

revoke all on function public.attach_affiliate_same_company_twins() from public, anon, authenticated;

select public.attach_affiliate_same_company_twins();
-- (The function itself reads the catalog, so it is a no-op where no affiliate
-- reference exists yet.)

-- ── 7. A payment that came back after it succeeded ───────────────────────────
-- affiliate_payout_send_record() treats paid / returned / refused as terminal,
-- which is right for a STALE poll: a PENDING arriving after a SUCCESS must not
-- reopen a settled attempt. But PayPal genuinely moves an item out of SUCCESS
-- -- an unclaimed payment is returned after 30 days, and a payment can be
-- reversed -- and that is new information, not a stale read. Until now the
-- refresh raised 55006 and gave up, so SILO went on showing the affiliate as
-- paid while the money was back in the sender's PayPal balance, and the
-- affiliate's balance stayed extinguished.
--
-- So one transition out of `paid` is allowed, and only one: paid -> returned.
-- Everything else is refused exactly as before. When it happens and the payout
-- was marked paid BY THIS ATTEMPT, the payout goes back to `approved`: its
-- claim stands (the commission is still spoken for, not double-payable) but it
-- is no longer paid, it is payable again, and `note` says what happened and
-- when. A payout marked paid by a different attempt, or by a person, is left
-- alone -- this attempt coming back says nothing about that payment.
create or replace function public.affiliate_payout_send_record(
  p_send uuid, p_state text, p_provider_batch_id text default null,
  p_provider_item_id text default null, p_provider_status text default null,
  p_error_code text default null, p_error_message text default null,
  p_fee_cents bigint default null, p_actor uuid default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_send   public.affiliate_payout_sends;
  v_payout public.affiliate_payouts;
  v_ref    text;
  v_came_back boolean := false;
begin
  if p_state not in ('unknown','sent','unclaimed','paid','returned','refused') then
    raise exception 'affiliate_payout_send_record: unknown state %', p_state;
  end if;

  -- FOR UPDATE, and the terminal check below reads the row this lock holds
  -- (review cycle 1, finding 4). Two polls of the same attempt can overlap --
  -- a page refresh and the immediate re-read after a send -- and without the
  -- lock both read `sent`, the newer SUCCESS commits `paid`, and the older
  -- PENDING then rewrites it back to `sent`: the attempt returns to the open
  -- queue while its payout stands marked paid.
  select * into v_send from public.affiliate_payout_sends where id = p_send for update;
  if not found then raise exception 'affiliate_payout_send_record: no such send'; end if;

  -- A terminal state is a fact, not a draft. Once PayPal has said an item
  -- succeeded, was refused or came back, a later poll must not quietly rewrite
  -- it -- that is how a paid payout becomes unpaid in the record. The ONE
  -- exception is the provider telling us the money came back: that is the next
  -- fact, not a re-reading of the last one.
  if v_send.state in ('paid','returned','refused') and p_state <> v_send.state then
    if v_send.state = 'paid' and p_state = 'returned' then
      v_came_back := true;
    else
      raise exception 'affiliate_payout_send_record: attempt is already % and cannot become %',
        v_send.state, p_state using errcode = '55006';
    end if;
  end if;

  update public.affiliate_payout_sends
     set state             = p_state,
         provider_batch_id = coalesce(p_provider_batch_id, provider_batch_id),
         provider_item_id  = coalesce(p_provider_item_id, provider_item_id),
         provider_status   = coalesce(p_provider_status, provider_status),
         error_code        = p_error_code,
         error_message     = p_error_message,
         fee_cents         = coalesce(p_fee_cents, fee_cents),
         sent_at           = case when p_state in ('sent','unclaimed','paid') and sent_at is null
                                  then now() else sent_at end,
         settled_at        = case when p_state in ('paid','returned','refused') then now() else settled_at end,
         checked_at        = now(),
         updated_at        = now()
   where id = p_send;

  -- The money came back. Take the payout off paid, and only this attempt's.
  if v_came_back then
    select * into v_payout from public.affiliate_payouts where id = v_send.payout_id;
    if v_payout.status = 'marked_paid'
       and position(v_send.sender_batch_id in coalesce(v_payout.paid_evidence, '')) > 0 then
      update public.affiliate_payouts
         set status             = 'approved',
             marked_paid_by     = null,
             marked_paid_at     = null,
             external_reference = null,
             paid_evidence      = null,
             note = left(concat_ws(
               ' ',
               nullif(btrim(coalesce(note, '')), ''),
               format('PayPal returned this payment on %s (%s, item %s, sender_batch_id %s). It is approved and payable again; the affiliate was not paid.',
                      to_char(now(), 'YYYY-MM-DD HH24:MI UTC'),
                      coalesce(p_provider_status, 'returned'),
                      coalesce(p_provider_item_id, v_send.provider_item_id, '-'),
                      v_send.sender_batch_id)), 4000)
       where id = v_send.payout_id;
      -- The affiliate was told they had been paid. Clear that, so paying them
      -- again tells them again (20261117040000 added these; a database built
      -- before it simply has no notice to clear).
      if exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'affiliate_payouts'
                    and column_name = 'paid_notice_claimed_at') then
        execute 'update public.affiliate_payouts
                    set paid_notice_claimed_at = null, paid_notice_done_at = null
                  where id = $1' using v_send.payout_id;
      end if;
    end if;
    return;
  end if;

  if p_state <> 'paid' then
    return;
  end if;

  -- A SANDBOX PAYMENT SETTLES NOTHING (review cycle 1, finding 3). PayPal's
  -- sandbox simulates the whole flow and moves no money, so recording a real
  -- commission as paid from one would extinguish an obligation the affiliate
  -- is still owed -- and the connect screen defaults to sandbox, so this is
  -- the ordinary first thing anybody does. The attempt keeps its `paid` state,
  -- which is the truth about the rehearsal, and the payout stays approved and
  -- sendable for real (the claim does not let a sandbox attempt block a live
  -- one).
  if v_send.environment <> 'live' then
    return;
  end if;

  -- THE ONLY PATH THAT MARKS AN AFFILIATE PAYOUT PAID WITHOUT A PERSON SAYING
  -- SO. It exists because here SILO did make the payment and PayPal confirmed
  -- it, which is precisely the thing affiliate_mark_payout_paid() refuses to
  -- take anybody's word for. The evidence is the provider's own ids.
  select * into v_payout from public.affiliate_payouts where id = v_send.payout_id;
  if v_payout.status = 'marked_paid' then
    return;
  end if;
  if v_payout.status not in ('approved','exported') then
    raise exception 'affiliate_payout_send_record: payout is % and cannot be recorded as paid', v_payout.status
      using errcode = '55006';
  end if;

  v_ref := coalesce(p_provider_item_id, v_send.provider_item_id, v_send.request_id);

  update public.affiliate_payouts
     set status             = 'marked_paid',
         marked_paid_by     = coalesce(p_actor, v_send.created_by, marked_paid_by, approved_by),
         marked_paid_at     = now(),
         external_reference = v_ref,
         paid_evidence      = format(
           'PayPal Payouts (%s): item %s in batch %s, sender_batch_id %s, confirmed by the provider.',
           v_send.environment, v_ref,
           coalesce(p_provider_batch_id, v_send.provider_batch_id, '-'),
           v_send.sender_batch_id)
   where id = v_send.payout_id;
end;
$function$;

-- It writes money rows as definer. Only the service role calls it (the
-- affiliate-payouts function, after its own money gate), and Supabase
-- re-grants EXECUTE to the browser roles on every create-or-replace of a new
-- function, so both are revoked by name.
revoke all on function public.affiliate_payout_send_record(uuid, text, text, text, text, text, text, bigint, uuid)
  from public, anon, authenticated;
grant execute on function public.affiliate_payout_send_record(uuid, text, text, text, text, text, text, bigint, uuid)
  to service_role;

comment on function public.affiliate_payout_send_record(uuid, text, text, text, text, text, text, bigint, uuid) is
  'Records what PayPal said about one payout attempt. States are terminal, with one exception: paid -> returned, because a returned or reversed payment is new information. That takes the payout back off paid (to approved, payable again) when this attempt is the one that paid it, and says so in its note.';

do $$
begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
