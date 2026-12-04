-- A merchant who installs SILO from the Shopify App Store can FOUND the
-- workspace the store belongs to, instead of being told to find an admin.
--
-- The dead end this removes: /v2/shopify-install.html offered a chooser of the
-- workspaces the signed-in person administers, and a brand-new merchant
-- administers none -- so the page said "you are not an admin of a SILO
-- workspace" and the install went nowhere. The App Store path could not
-- produce a customer at all.
--
-- WHY A NEW FUNCTION RATHER THAN A FLAG ON SIGNUP. Creating an account has not
-- founded a company since 20260918120000, and that is deliberate: `signUp` is
-- a public endpoint and the anon key is published by design, so anything
-- posted there is caller-controlled input rather than a decision SILO made.
-- Founding runs through something SILO issued and can verify. Until now that
-- was a platform invite. A live `shopify_pending_installs` row is the second
-- such thing: it exists only because this browser completed an OAuth install
-- of that store with Shopify, and it is single-use, hashed and short-lived.
-- So the claim authorizes founding exactly as an invite does.
--
-- WHAT IT DOES NOT DO. It does not connect the store. The caller
-- (shopify-install-claim) founds, then claims through the existing
-- shopify_claim_pending_install(), which is what consumes the row. Splitting
-- them keeps one writer for connections, and a founding whose claim then fails
-- leaves a usable workspace and a still-valid claim rather than a half-written
-- connection: the person retries the connect, not the signup.
--
-- The guards about GLOBAL profile fields are copied from
-- redeem_platform_invite deliberately, not referenced: `profiles.role`,
-- `department` and `is_active` are platform-wide, and several gates still read
-- them, so founding a workspace must never write authority into a company the
-- founder already belongs to. See 20260918120000 for the incidents behind each.

create or replace function public.shopify_found_company_from_install(
  p_claim_hash text,
  p_user       uuid,
  p_company    text,
  p_timezone   text,
  p_currency   text
) returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_p         public.shopify_pending_installs;
  v_email     text;
  v_name      text;
  v_company   text;
  v_tz        text;
  v_currency  text;
  v_key       text;
  v_entity    uuid;
  v_supported boolean;
  v_has_other_org boolean;
  v_is_active boolean;
begin
  if p_user is null then
    raise exception 'not authenticated';
  end if;

  -- The claim is the authorization. Locked for the same reason the invite is:
  -- the read and the writes below are otherwise a time-of-check/time-of-use
  -- pair with the claim being consumed by a concurrent connect.
  select * into v_p from public.shopify_pending_installs p
   where p.claim_hash = p_claim_hash for update;
  if not found or v_p.expires_at <= now() then
    raise exception 'this install link has expired or was already used'
      using errcode = '22023';
  end if;

  select lower(email), name into v_email, v_name from public.profiles where id = p_user;
  if v_email is null then
    raise exception 'profile not found';
  end if;

  select is_active into v_is_active from public.profiles where id = p_user for update;
  if v_is_active is not null and not v_is_active then
    raise exception 'This account is disabled. An administrator has to reactivate it before it can create a workspace.';
  end if;

  v_company := nullif(trim(coalesce(p_company, '')), '');
  if v_company is null then
    raise exception 'workspace name is required';
  end if;

  v_currency := upper(nullif(trim(coalesce(p_currency, '')), ''));
  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency must be a three-letter code, e.g. USD';
  end if;

  -- The same refusal as onboarding, for the same reason: a stored timezone
  -- that nothing honours is a setting that lies. See 20260918120000.
  v_tz := nullif(trim(coalesce(p_timezone, '')), '');
  if v_tz is null then
    raise exception 'business timezone is required';
  end if;
  select is_supported into v_supported
    from public.supported_business_timezones where tz_name = v_tz;
  if v_supported is null or not v_supported then
    raise exception 'SILO cannot yet anchor daily reporting to %. Pick Pacific for now.', v_tz;
  end if;

  -- entity_key: slug, de-collided. The look-up is advisory -- entities_unique_key
  -- is UNIQUE -- so the violation is caught and retried with a random suffix
  -- rather than surfacing a raw 23505 in the middle of a signup.
  v_key := trim(both '-' from regexp_replace(lower(v_company), '[^a-z0-9]+', '-', 'g'));
  if v_key = '' then v_key := 'org'; end if;
  if exists (select 1 from public.entities e
              where e.entity_type = 'company' and e.entity_key = v_key) then
    v_key := v_key || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  end if;

  begin
    insert into public.entities (module, entity_type, entity_key, source, title, meta, created_by)
    values ('finance_hub', 'company', v_key, 'shopify_app_store', v_company,
            jsonb_build_object('shopify_app_store', true, 'shop_domain', v_p.shop_domain), p_user)
    returning id into v_entity;
  exception when unique_violation then
    v_key := v_key || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
    insert into public.entities (module, entity_type, entity_key, source, title, meta, created_by)
    values ('finance_hub', 'company', v_key, 'shopify_app_store', v_company,
            jsonb_build_object('shopify_app_store', true, 'shop_domain', v_p.shop_domain), p_user)
    returning id into v_entity;
  end;

  -- Asked before the new membership exists, so any row here is another org.
  select exists (
    select 1 from public.entity_memberships em where em.user_id = p_user
  ) into v_has_other_org;

  insert into public.profiles (id, email, name, role, department, is_active, active_company_id)
  values (p_user, v_email, v_name, 'owner'::app_role, 'exec', true, v_entity)
  on conflict (id) do update
    set role = case when v_has_other_org then profiles.role else excluded.role end,
        department = case when v_has_other_org then profiles.department
                          else coalesce(profiles.department, excluded.department) end,
        is_active = case when v_has_other_org then profiles.is_active else true end,
        active_company_id = excluded.active_company_id,
        updated_at = now();

  insert into public.entity_memberships (entity_id, user_id, role)
  values (v_entity, p_user, 'owner_admin')
  on conflict (entity_id, user_id) do update set role = excluded.role;

  insert into public.company_settings (company_entity_id, business_timezone, default_currency)
  values (v_entity, v_tz, v_currency)
  on conflict (company_entity_id) do nothing;

  -- THE RAIL, decided here and only here. A workspace founded from an App
  -- Store install is billed by Shopify App Pricing: App Store requirement
  -- 1.2.1 does not let SILO charge it any other way. Every other workspace
  -- keeps the 'stripe' default, so this is the one automatic assignment in
  -- the system -- and because it is written in the same transaction that
  -- creates the workspace, there is no window in which the workspace exists
  -- on the wrong rail and could be shown a Stripe payment surface.
  --
  -- In production the UPDATE branch is the live one: the entities insert
  -- above already fired trg_billing_gate_for_new_company, which writes this
  -- row with the standard trial from billing_gate_defaults. So only the rail
  -- is changed here -- trial_started_at / trial_ends_at are left exactly as
  -- the gate set them, and an App Store workspace gets the same trial as any
  -- other. The INSERT branch is the fallback for a deployment where that
  -- trigger is off (it is gated by billing_gate_defaults.gate_new_companies
  -- and swallows its own failures by design).
  insert into public.billing_company_gate
    (company_entity_id, billing_required, trial_started_at, note, billing_source, updated_by)
  values (v_entity, true, now(), 'Founded from a Shopify App Store install', 'shopify', p_user)
  on conflict (company_entity_id) do update
    set billing_source = 'shopify', updated_by = excluded.updated_by;

  return json_build_object(
    'ok', true,
    'entity_id', v_entity,
    'entity_key', v_key,
    'company', v_company,
    'shop_domain', v_p.shop_domain,
    'billing_source', 'shopify'
  );
end;
$$;

comment on function public.shopify_found_company_from_install(text, uuid, text, text, text) is
  'Found the workspace for a Shopify App Store install, authorized by a live '
  'single-use install claim rather than by a platform invite. Sets '
  'billing_source = shopify in the same transaction, so an App Store workspace '
  'is never shown a Stripe payment surface. Does NOT connect the store: the '
  'caller then calls shopify_claim_pending_install(). 20261203220000.';

-- Service role only: the caller is shopify-install-claim, which already holds
-- the claim hash and has checked the session. Never client-callable -- a
-- browser holding a claim must go through that function's checks.
revoke all on function public.shopify_found_company_from_install(text, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.shopify_found_company_from_install(text, uuid, text, text, text)
  to service_role;
