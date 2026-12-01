-- A rep gets into their portal whether or not the program takes applications.
--
-- Two gates sat on the PROGRAM's status and shut the door on people the brand
-- had already taken on:
--
--  1. affiliate_portal_accept_terms refused unless the program was 'active',
--     so a rep holding an invite the brand itself issued could not finish
--     signing up once that program was paused or closed. The join page showed
--     "this program is not taking new partners", which reads as "applications
--     are closed" -- and the person was not an applicant.
--  2. affiliate_portal_signin_subjects answered only for 'active' and
--     'paused' affiliates, so somebody still 'invited' (or 'pending_terms')
--     who typed their address into the sign-in box got silence: no portal
--     link, and no way back to the signup link if the invite never reached
--     them. Their only route in was a manager re-issuing it by hand.
--
-- After this, who may come in is decided by the LINK and the PERSON's own
-- record, never by whether the program is taking applications:
--
--  * accept_terms keeps every other gate -- a valid, unexpired, unrevoked
--    signup token, an affiliate record on it, the terms version the page
--    actually showed, and a record that is not 'paused' or 'terminated'. A
--    signup token is the brand's own act (only a manager of that program can
--    mint one, and it dies after 14 days), so the program's status adds
--    nothing to it.
--  * signin_subjects now also returns an affiliate who has not accepted yet,
--    flagged needs_signup, so the caller mails them their SIGNUP link instead
--    of a portal link. 'terminated' is still never returned.
--
-- Applications themselves are untouched: affiliate_portal_apply and the apply
-- page's program_info still require an ACTIVE program with OPEN intake, so a
-- closed program takes no new applicants. That is the only thing "closed"
-- should mean.
--
-- Idempotent. Apply, then deploy affiliate-portal.

-- ---------------------------------------------------------------------------
-- 1. Finishing a signup no longer depends on the program's status
-- ---------------------------------------------------------------------------
create or replace function public.affiliate_portal_accept_terms(
  p_token_hash text,
  p_signed_name text,
  p_terms_version integer,
  p_acceptance jsonb default '{}'::jsonb,
  p_contact_name text default null,
  p_payout_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tok    record;
  v_prog   record;
  v_aff    public.affiliates;
begin
  if btrim(coalesce(p_signed_name,'')) = '' then
    raise exception 'affiliate_portal_accept_terms: a signed name is required';
  end if;

  select t.* into v_tok
    from public.affiliate_access_tokens t
   where t.token_hash = p_token_hash
     and t.revoked_at is null
     and t.expires_at > now();
  if not found then
    raise exception 'affiliate_portal_accept_terms: link is not valid' using errcode = '42501';
  end if;
  if v_tok.affiliate_id is null then
    raise exception 'affiliate_portal_accept_terms: this link has no affiliate record yet';
  end if;

  select * into v_prog from public.affiliate_programs where id = v_tok.program_id;

  -- The program's status is deliberately NOT a gate here. Whether the program
  -- takes APPLICATIONS is settled before a signup link exists; this person
  -- already has one, so closing intake must not strand them. The person's own
  -- record below is the gate.

  -- The version the page SHOWED must be the version still current. A program
  -- whose terms were revised while the page was open would otherwise record an
  -- acceptance of text the person never read.
  if p_terms_version is distinct from v_prog.terms_version then
    raise exception 'affiliate_portal_accept_terms: these terms have been updated (version % is now %). Reload and read them again.',
      p_terms_version, v_prog.terms_version
      using errcode = '40001';
  end if;

  select * into v_aff from public.affiliates where id = v_tok.affiliate_id;
  if v_aff.status in ('paused','terminated') then
    raise exception 'affiliate_portal_accept_terms: this affiliation is %', v_aff.status
      using errcode = '42501';
  end if;

  -- Already accepted THIS version: idempotent, so a double-submit or a
  -- reloaded confirmation does not re-stamp the acceptance time.
  if v_aff.terms_version_accepted = v_prog.terms_version and v_aff.terms_accepted_at is not null then
    return jsonb_build_object('status', v_aff.status, 'already_accepted', true,
                              'terms_version', v_aff.terms_version_accepted);
  end if;

  update public.affiliates
     set status = 'active',
         terms_version_accepted = v_prog.terms_version,
         terms_accepted_at = now(),
         -- What was accepted, and the circumstances the edge function
         -- observed (IP, user agent, the terms hash it rendered). Never
         -- trusted as authorization -- it is a record, not a credential.
         terms_acceptance = jsonb_strip_nulls(
           coalesce(p_acceptance, '{}'::jsonb)
           || jsonb_build_object('signed_name', btrim(p_signed_name),
                                 'accepted_at', now(),
                                 'terms_version', v_prog.terms_version)),
         contact_name = coalesce(nullif(btrim(coalesce(p_contact_name,'')), ''), contact_name),
         note = coalesce(nullif(btrim(coalesce(p_payout_note,'')), ''), note),
         updated_at = now()
   where id = v_aff.id;

  -- The signup link has done its job. Leaving it live is a second path into a
  -- record that is now active.
  update public.affiliate_access_tokens
     set revoked_at = now()
   where id = v_tok.id and purpose = 'signup';

  if v_aff.from_prospect_id is not null then
    update public.affiliate_prospects
       set status = 'signed_up', updated_at = now()
     where id = v_aff.from_prospect_id
       and company_entity_id = v_tok.company_entity_id;

    update public.affiliate_outreach_drafts
       set state = 'signed_up', updated_at = now()
     where company_entity_id = v_tok.company_entity_id
       and prospect_id = v_aff.from_prospect_id
       and state in ('exported','sent','replied');
  end if;

  return jsonb_build_object('status', 'active', 'already_accepted', false,
                            'terms_version', v_prog.terms_version);
end;
$$;

comment on function public.affiliate_portal_accept_terms(text, text, integer, jsonb, text, text) is
  'Signs a signup link''s affiliate up: records the signature against the terms version the page showed, activates the record and revokes the link. Gated by the token, the terms version and the affiliate''s own status (paused or terminated refused) -- NOT by the program''s status, so closing applications never strands somebody the brand already invited. Service role only.';

revoke all on function public.affiliate_portal_accept_terms(text, text, integer, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.affiliate_portal_accept_terms(text, text, integer, jsonb, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Sign-in by email also answers for a rep who has not signed yet
-- ---------------------------------------------------------------------------
-- The return type gains needs_signup, so the old function is dropped first.
drop function if exists public.affiliate_portal_signin_subjects(text);
create or replace function public.affiliate_portal_signin_subjects(p_email text)
returns table (
  company_entity_id uuid, program_id uuid, affiliate_id uuid,
  contact_email text, display_name text, needs_signup boolean
)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_hash text;
begin
  if position('@' in v_email) < 2 then return; end if;
  -- Anyone the brand has taken on and not ended: 'active' and 'paused' get a
  -- portal link, 'invited' and 'pending_terms' get their signup link back.
  if not exists (select 1 from public.affiliates a
                  where lower(btrim(a.contact_email)) = v_email
                    and a.status in ('invited','pending_terms','active','paused')) then
    return;
  end if;
  -- An affiliate email carrying a link from any path (Studio, an invite, a
  -- renewal) in the last 10 minutes. Includes signup_invite, so this box
  -- cannot be used to flood an invited person's inbox either.
  if exists (select 1 from public.affiliate_notifications n
              where lower(n.to_email) = v_email
                and n.kind in ('portal_link','link_renewal','signup_invite')
                and n.created_at > now() - interval '10 minutes') then
    return;
  end if;

  v_hash := encode(sha256(convert_to(v_email, 'UTF8')), 'hex');
  insert into public.affiliate_portal_signin_throttle as t (email_hash, sent_at)
  values (v_hash, now())
  on conflict (email_hash) do update set sent_at = excluded.sent_at
    where t.sent_at <= now() - interval '10 minutes';
  if not found then return; end if;   -- another request holds this address's turn

  delete from public.affiliate_portal_signin_throttle where sent_at < now() - interval '1 day';

  return query
    select a.company_entity_id, a.program_id, a.id, a.contact_email, a.display_name,
           (a.status in ('invited','pending_terms') or a.terms_accepted_at is null)
      from public.affiliates a
     where lower(btrim(a.contact_email)) = v_email
       and a.status in ('invited','pending_terms','active','paused')
     order by a.created_at
     limit 10;
end;
$$;
comment on function public.affiliate_portal_signin_subjects(text) is
  'For the portal''s sign-in box: the affiliate records whose address on file is this email and that the brand has not ended (at most 10), each to be mailed a link at that address -- a portal link, or, where needs_signup is true, the signup link they never finished. Reserves the address for 10 minutes before returning anything, so concurrent requests mail once; returns nothing while reserved or when an affiliate link went there in the last 10 minutes. Service role only; the caller answers the same whether or not anything was returned.';

revoke all on function public.affiliate_portal_signin_subjects(text) from public, anon, authenticated;
grant execute on function public.affiliate_portal_signin_subjects(text) to service_role;
