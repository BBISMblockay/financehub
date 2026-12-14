-- An outreach email no longer closes itself while it is being sent.
--
-- Live, 2026-12-14 23:11 UTC: SILO prepared an outreach email for one creator,
-- and the card vanished from Outreach as "Joined" before the mailbox was even
-- called. affiliate_outreach_mint_signup() -- which every outreach message
-- that carries a sign-up link goes through -- creates the person's membership
-- as 'invited'. affiliate_outreach_close_when_joined() (20261124140000) reads
-- ANY live membership, 'invited' included, as "already an affiliate of this
-- brand" and closes that person's open drafts -- including the very message
-- the link was minted FOR. Claim then held a link on a closed draft, mark-sent
-- refused ("not_claimed") and release refused (not draft/approved), so a send
-- could neither be recorded nor retried. Every SILO-sent outreach email would
-- have vanished the same way.
--
-- The fix is exact: while the mint is creating the membership for one
-- prospect, it says so in a transaction-local setting, and the close rule
-- leaves THAT prospect's drafts alone. Everything else the rule closes is
-- unchanged -- the same person's drafts in other programs, a membership made
-- by hand, a join, an import.
--
-- Repair: the one draft this closed on production (no message sent, link
-- never used) is reopened as approved with its unused link revoked, so it can
-- be sent again. The repair matches only that exact signature, so on a
-- database without such a row it changes nothing.


-- ── 1. The close rule skips the prospect the mint is working for ──────────

create or replace function public.affiliate_outreach_close_when_joined()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_key text := public.affiliate_contact_key(new.contact_email);
  -- A program-scoped manager (20261121210000) may write a membership in their
  -- own program for somebody who also has an open draft in a program they
  -- were never given; see 20261124140000. A scoped caller closes the drafts
  -- in their own programs and leaves the rest as they were.
  v_scoped boolean := auth.uid() is not null and public.affiliate_manager_scoped();
  -- Set by affiliate_outreach_mint_signup() for the length of its own insert
  -- (20261214235000): the membership it is creating IS this prospect's
  -- outreach, so this prospect's drafts are not "already an affiliate".
  v_minting text := nullif(current_setting('silo.outreach_minting_prospect', true), '');
begin
  if new.status not in ('invited','pending_terms','active','paused') then
    return null;
  end if;
  update public.affiliate_outreach_drafts d
     set state = 'signed_up',
         outcome_note = coalesce(nullif(btrim(coalesce(d.outcome_note, '')), ''),
                                 'closed: already an affiliate of this brand'),
         updated_at = now()
   where d.company_entity_id = new.company_entity_id
     and d.state in ('draft','approved','exported')
     and (not v_scoped or public.affiliate_visible_program(d.program_id))
     and (v_minting is null or d.prospect_id::text <> v_minting)
     and (
       (new.from_prospect_id is not null and d.prospect_id = new.from_prospect_id)
       or (v_key is not null and public.affiliate_contact_key(d.recipient_email) = v_key)
       or (v_key is not null and exists (
             select 1 from public.affiliate_prospects p
              where p.id = d.prospect_id
                and p.company_entity_id = d.company_entity_id
                and public.affiliate_contact_key(p.contact_email) = v_key))
     );
  return null;
end;
$$;

revoke execute on function public.affiliate_outreach_close_when_joined() from public, anon, authenticated;

-- ── 2. The mint says which prospect it is minting for ────────────────────
-- Re-created from the production definition with two added statements: the
-- setting before the membership is written and its reset after.

create or replace function public.affiliate_outreach_mint_signup(
  p_company uuid, p_program uuid, p_prospect uuid, p_email text, p_actor uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p       public.affiliate_prospects;
  v_aff     uuid;
  v_status  text;
  v_accepted timestamptz;
  v_raw     text;
  v_token   uuid;
  v_expires timestamptz := now() + interval '14 days';
begin
  select * into v_p from public.affiliate_prospects x
   where x.id = p_prospect and x.company_entity_id = p_company and x.program_id = p_program;
  if v_p.id is null then
    raise exception 'unknown_prospect';
  end if;
  if v_p.status not in ('approved', 'invited') then
    raise exception 'prospect_not_approved: the prospect is %', v_p.status;
  end if;

  -- The affiliate record is this prospect's, or -- for a follow-up written
  -- against another prospect row -- the one this program already holds for
  -- the same email (affiliates_identity allows one per email per program).
  select a.id, a.status, a.terms_accepted_at into v_aff, v_status, v_accepted
    from public.affiliates a
   where a.company_entity_id = p_company and a.from_prospect_id = v_p.id
   limit 1;
  if v_aff is null then
    select a.id, a.status, a.terms_accepted_at into v_aff, v_status, v_accepted
      from public.affiliates a
     where a.company_entity_id = p_company and a.program_id = p_program
       and lower(btrim(a.contact_email)) = lower(btrim(p_email))
     limit 1;
  end if;
  if v_status in ('active', 'paused') then
    raise exception 'already_affiliate: this person is already an affiliate of this program';
  end if;

  -- This prospect's own message is what the membership below is for: the
  -- close rule must not shut it (20261214235000).
  perform set_config('silo.outreach_minting_prospect', v_p.id::text, true);

  -- An invite someone ended is reopened by a new approved message; an
  -- affiliate who joined and was then ended is not.
  if v_status = 'terminated' then
    if v_accepted is not null then
      raise exception 'ended_affiliate: this person was an affiliate of this program and was ended';
    end if;
    update public.affiliates set status = 'invited', updated_at = now(), changed_by = p_actor
     where id = v_aff and company_entity_id = p_company;
    v_status := 'invited';
  end if;
  if v_aff is null then
    insert into public.affiliates
      (company_entity_id, program_id, display_name, contact_email, platform, handle,
       profile_url, status, from_prospect_id, created_by)
    values
      (p_company, p_program, coalesce(nullif(btrim(v_p.display_name), ''), nullif(btrim(v_p.handle), ''), p_email),
       p_email, v_p.platform, v_p.handle, v_p.profile_url, 'invited', v_p.id, p_actor)
    returning id, status into v_aff, v_status;
  end if;

  perform set_config('silo.outreach_minting_prospect', '', true);

  if v_status = 'active' then
    raise exception 'already_affiliate: this person is already an active affiliate';
  end if;

  -- 64 hex characters from two CSPRNG uuids (pg_catalog.gen_random_uuid uses
  -- pg_strong_random): 244 random bits, inside the portal's token pattern.
  -- Only the SHA-256 is stored, exactly as the edge function stores it.
  v_raw := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_token := public.affiliate_issue_access_token(
    p_company, p_program, 'signup',
    encode(sha256(convert_to(v_raw, 'UTF8')), 'hex'),
    v_expires, v_aff, null, p_actor);

  update public.affiliate_prospects
     set status = 'invited', affiliate_id = v_aff, updated_at = now()
   where id = v_p.id and company_entity_id = p_company;

  return json_build_object(
    'token_id', v_token,
    'affiliate_id', v_aff,
    'url', 'https://get-silo.com/v2/affiliates/join.html?t=' || v_raw,
    'expires_at', v_expires);
end;
$$;

revoke all on function public.affiliate_outreach_mint_signup(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;

-- ── 3. Repair what it closed: a message never sent, a link never used ────
-- Exactly the signature of this bug: closed by the rule, an email that was
-- never marked sent, whose membership came from this very prospect and is
-- still only 'invited' with terms never accepted, and whose link was never
-- opened.
with hit as (
  select d.id, d.token_id
    from public.affiliate_outreach_drafts d
    join public.affiliates a
      on a.company_entity_id = d.company_entity_id and a.from_prospect_id = d.prospect_id
    join public.affiliate_access_tokens t
      on t.id = d.token_id and t.company_entity_id = d.company_entity_id
   where d.state = 'signed_up'
     and d.outcome_note = 'closed: already an affiliate of this brand'
     and d.channel = 'email'
     and d.sent_marked_at is null and d.sent_evidence is null
     and a.status = 'invited' and a.terms_accepted_at is null
     and t.first_used_at is null and t.revoked_at is null
     and d.updated_at >= timestamptz '2026-12-12 00:00:00+00'
), revoked as (
  update public.affiliate_access_tokens t
     set revoked_at = now()
    from hit where t.id = hit.token_id
  returning t.id
)
update public.affiliate_outreach_drafts d
   set state = 'approved', token_id = null, outcome_note = null, updated_at = now()
  from hit where d.id = hit.id;

