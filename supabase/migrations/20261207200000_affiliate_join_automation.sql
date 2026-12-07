-- Affiliate Studio: joining without a person in the middle.
--
-- Blake, 2026-12-07: "need more auto queued if signed up via invite or UI
-- directions on what does what", then "yes go without adding a bunch of user
-- needed steps". Two things, and deliberately only two:
--
--   1. A program may approve its own applications. An application through the
--      program's public page is the one path that stopped dead until somebody
--      pressed Approve; with the flag on, the applicant is approved and mailed
--      their personal signup link in the same request. OFF by default: who
--      joins a program is the brand's call, never a deploy's.
--   2. A rep who joined without payout details is asked once, three days
--      later, and only where the program actually pays over the PayPal rail.
--
-- Everything else a joining already does (the code in the brand's Shopify, the
-- welcome mail, the code-and-links mail, the owner's bell from 20261204190000)
-- stays exactly as it is. No new switch for any of it.

-- ── 1. The one switch ─────────────────────────────────────────────────────
alter table public.affiliate_programs
  add column if not exists auto_approve_applications boolean not null default false;

comment on column public.affiliate_programs.auto_approve_applications is
  'An application through this program''s public page is approved and mailed its personal signup link without a person, when the program is active with open intake. Never applies to a prospect a search found. 20261207200000.';

-- ── 2. The payout-details ask, claimed once per rep ───────────────────────
alter table public.affiliates
  add column if not exists payout_ask_at timestamptz;

comment on column public.affiliates.payout_ask_at is
  'When this rep was asked for their payout details. Set by affiliate_claim_payout_detail_asks BEFORE the mail is sent, so a re-run never asks twice. 20261207200000.';

alter table public.affiliate_notifications drop constraint if exists affiliate_notifications_kind_check;
alter table public.affiliate_notifications add constraint affiliate_notifications_kind_check
  check (kind in ('signup_confirmation', 'portal_link', 'codes_and_links', 'payout_status', 'link_renewal',
                  'signup_invite', 'seed_code', 'earnings', 'code_status', 'payout_details_request'));

-- ── 3. Auto-approving one application ─────────────────────────────────────
-- Called by affiliate-portal with the service role, straight after a
-- successful affiliate_portal_apply, with the prospect id that call returned.
-- It mints the raw signup token here and returns it ONCE (only its SHA-256 is
-- stored), because the page that sends the mail is the one that knows which
-- host the link must point at.
--
-- The guards are the point of this function, and each one is a case where a
-- person reviewing would have caught something:
--   * source must be 'applied'. A prospect a SEARCH found, whose row an
--     applicant can reach through the on-conflict branch of
--     affiliate_portal_apply by submitting that profile URL, is never
--     auto-approved: that branch may put the applicant's address on a creator
--     the brand meant to recruit, and only a person should square that.
--   * status must still be undecided. An application landing on a rejected,
--     suppressed, approved or invited row changes nothing.
--   * the suppression list is asked again, as the apply path asks it.
--   * any affiliate record already existing for that email in that program
--     hands the row back to a person -- an ended partner is not re-invited by
--     a form, and an active one needs a portal link, not a signup link.
create or replace function public.affiliate_portal_auto_approve(
  p_company_entity_id uuid,
  p_prospect_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_p       public.affiliate_prospects;
  v_prog    public.affiliate_programs;
  v_co      text;
  v_aff     uuid;
  v_raw     text;
  v_expires timestamptz := now() + interval '14 days';
begin
  if p_company_entity_id is null or p_prospect_id is null then
    return jsonb_build_object('approved', false, 'reason', 'no_prospect');
  end if;

  select * into v_p from public.affiliate_prospects x
   where x.id = p_prospect_id and x.company_entity_id = p_company_entity_id;
  if v_p.id is null then
    return jsonb_build_object('approved', false, 'reason', 'no_prospect');
  end if;
  if v_p.source <> 'applied' then
    return jsonb_build_object('approved', false, 'reason', 'not_an_application');
  end if;
  if v_p.status not in ('new', 'qualified') then
    return jsonb_build_object('approved', false, 'reason', 'already_decided');
  end if;
  if coalesce(position('@' in coalesce(v_p.contact_email, '')), 0) < 2 then
    return jsonb_build_object('approved', false, 'reason', 'no_email');
  end if;

  select * into v_prog from public.affiliate_programs p
   where p.id = v_p.program_id and p.company_entity_id = p_company_entity_id;
  if v_prog.id is null or v_prog.status <> 'active' or v_prog.intake_mode <> 'open'
     or coalesce(v_prog.auto_approve_applications, false) is not true then
    return jsonb_build_object('approved', false, 'reason', 'not_automatic');
  end if;

  if not public.affiliate_outreach_can_contact(
       p_company_entity_id, v_prog.id, v_p.contact_email, v_p.handle, v_p.profile_url) then
    return jsonb_build_object('approved', false, 'reason', 'suppressed');
  end if;

  -- One affiliate record per email per program: anything already there is a
  -- person's decision to revisit, not a form's.
  if exists (
    select 1 from public.affiliates a
     where a.company_entity_id = p_company_entity_id
       and a.program_id = v_prog.id
       and (a.from_prospect_id = v_p.id or lower(a.contact_email) = lower(v_p.contact_email))
  ) then
    return jsonb_build_object('approved', false, 'reason', 'already_an_affiliate');
  end if;

  insert into public.affiliates
    (company_entity_id, program_id, display_name, contact_email, platform, handle,
     profile_url, status, from_prospect_id)
  values
    (p_company_entity_id, v_prog.id,
     coalesce(nullif(btrim(v_p.display_name), ''), nullif(btrim(v_p.handle), ''), v_p.contact_email),
     lower(v_p.contact_email), v_p.platform, v_p.handle, v_p.profile_url, 'invited', v_p.id)
  returning id into v_aff;

  -- 64 hex characters from two CSPRNG uuids, inside the portal's token
  -- pattern, stored only as its SHA-256 -- exactly as the edge function and
  -- affiliate_outreach_mint_signup do it.
  v_raw := replace(pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, '-', '');
  perform public.affiliate_issue_access_token(
    p_company_entity_id, v_prog.id, 'signup',
    encode(pg_catalog.sha256(pg_catalog.convert_to(v_raw, 'UTF8')), 'hex'),
    v_expires, v_aff, null, null);

  update public.affiliate_prospects
     set status = 'invited', affiliate_id = v_aff, reviewed_at = now(), updated_at = now()
   where id = v_p.id and company_entity_id = p_company_entity_id;

  select e.title into v_co from public.entities e where e.id = p_company_entity_id;

  return jsonb_build_object(
    'approved', true,
    'affiliate_id', v_aff,
    'program_id', v_prog.id,
    'program_name', v_prog.name,
    'brand', coalesce(v_co, 'Affiliate program'),
    'display_name', coalesce(nullif(btrim(v_p.display_name), ''), nullif(btrim(v_p.handle), ''), 'there'),
    'email', lower(v_p.contact_email),
    'signup_token', v_raw,
    'expires_at', v_expires);
end;
$$;

comment on function public.affiliate_portal_auto_approve(uuid, uuid) is
  'Approves ONE application on a program that approves its own, creates the invited affiliate and returns a raw 14-day signup token once, for affiliate-portal to mail. Refuses a prospect a search found, one already decided, a suppressed contact and any email that already has an affiliate record in that program. 20261207200000.';
revoke all on function public.affiliate_portal_auto_approve(uuid, uuid) from public, anon, authenticated;
grant execute on function public.affiliate_portal_auto_approve(uuid, uuid) to service_role;

-- ── 4. Who still owes payout details ──────────────────────────────────────
-- Claim-then-send, the same shape as affiliate_claim_status_notices: the mark
-- is written inside this statement, so a second run -- or a second worker --
-- gets nobody back. A mail that then fails is not retried, which is the right
-- way round for an email nobody is waiting on.
create or replace function public.affiliate_claim_payout_detail_asks(p_limit integer default 50)
returns table (
  affiliate_id uuid,
  company_entity_id uuid,
  program_id uuid,
  display_name text,
  contact_email text,
  program_name text,
  brand text)
language sql
volatile
security definer
set search_path = ''
as $$
  with due as (
    select a.id
      from public.affiliates a
      join public.affiliate_programs p
        on p.id = a.program_id and p.company_entity_id = a.company_entity_id
     where a.status = 'active'
       and a.payout_ask_at is null
       and a.terms_accepted_at is not null
       and a.terms_accepted_at < now() - interval '3 days'
       and coalesce(position('@' in coalesce(a.contact_email, '')), 0) > 1
       and p.payout_method = 'paypal_payouts'
       and not exists (
         select 1 from public.affiliate_payout_accounts x
          where x.company_entity_id = a.company_entity_id
            and x.affiliate_id = a.id
            and coalesce(position('@' in coalesce(x.payout_email, '')), 0) > 1)
     order by a.terms_accepted_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update of a skip locked
  ), claimed as (
    update public.affiliates a
       set payout_ask_at = now()
     where a.id in (select id from due)
    returning a.id, a.company_entity_id, a.program_id, a.display_name, a.contact_email
  )
  select c.id, c.company_entity_id, c.program_id,
         coalesce(nullif(btrim(c.display_name), ''), 'there'),
         lower(c.contact_email), p.name, coalesce(e.title, 'Affiliate program')
    from claimed c
    join public.affiliate_programs p
      on p.id = c.program_id and p.company_entity_id = c.company_entity_id
    left join public.entities e on e.id = c.company_entity_id;
$$;

comment on function public.affiliate_claim_payout_detail_asks(integer) is
  'Claims the active reps who joined over three days ago on a PayPal-paying program with no payout email, stamping affiliates.payout_ask_at so nobody is asked twice, and returns them for affiliate-invite to mail. 20261207200000.';
revoke all on function public.affiliate_claim_payout_detail_asks(integer) from public, anon, authenticated;
grant execute on function public.affiliate_claim_payout_detail_asks(integer) to service_role;

select public.refresh_chat_schema_catalog();
