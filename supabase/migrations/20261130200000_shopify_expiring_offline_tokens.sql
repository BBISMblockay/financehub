-- Shopify expiring offline tokens.
--
-- Shopify stopped accepting non-expiring Admin API access tokens from new
-- public apps. Measured live 2026-11-30 on the public app's first install:
-- the install succeeded, and the first Admin API call came back
--   "[API] Non-expiring access tokens are no longer accepted for the Admin
--    API. Start using expiring offline tokens"
-- The fix is to pass `expiring=1` on the token exchange, which returns a
-- 1-hour access token plus a 90-day refresh token, and to trade that refresh
-- token for a new access token before each use (scripts/lib/shopify-auth-lib.mjs:
-- exchangeOAuthCode, refreshOAuthToken, ensureShopifyAccessToken).
--
-- ADDITIVE AND SAFE FOR EXISTING STORES. Every connection made before this
-- has no refresh token, and `tokenNeedsRefresh` keys off the refresh token
-- rather than off `auth_method` precisely so those stores keep using the
-- tokens they already hold, unchanged. Migrating them is separate work with
-- its own deadline (Shopify refuses non-expiring tokens from 2027-04-01).

alter table public.shopify_connections
  add column if not exists refresh_token text,
  add column if not exists refresh_token_expires_at timestamptz;

alter table public.shopify_pending_installs
  add column if not exists refresh_token text,
  add column if not exists token_expires_at timestamptz,
  add column if not exists refresh_token_expires_at timestamptz;

comment on column public.shopify_connections.refresh_token is
  'Shopify offline refresh token (public app installs only). Rotated on every '
  'refresh, so the value from the refresh response must replace this one. NULL '
  'on every connection made before expiring tokens, which is what keeps those '
  'connections on their existing non-expiring tokens.';
comment on column public.shopify_connections.refresh_token_expires_at is
  'When the refresh token itself dies (90 days from issue). Past it, only a '
  'reinstall can restore the connection.';

-- shopify_claim_pending_install: carry the refresh token from the parked
-- install onto the connection.
--
-- Unchanged from the previous definition apart from the three token columns
-- and the `token_expires_at` that used to be hardcoded to null -- which was
-- right when the token never expired and is now the bug it would become.
create or replace function public.shopify_claim_pending_install(p_claim_hash text, p_company uuid, p_user uuid)
returns table(outcome text, connection_id uuid, shop_domain text)
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_p  public.shopify_pending_installs;
  v_c  public.shopify_connections;
  v_id uuid;
begin
  select * into v_p from public.shopify_pending_installs p
   where p.claim_hash = p_claim_hash for update;
  if not found or v_p.expires_at <= now() then
    return query select 'expired'::text, null::uuid, null::text;
    return;
  end if;

  -- The existing shopify_connections update trigger stamps updated_by from
  -- auth.uid(), which is null for this service-role call. Name the admin who
  -- claimed the install for the rest of THIS transaction only (is_local).
  -- Before the lookup below: PERFORM resets FOUND.
  perform set_config('request.jwt.claim.sub', p_user::text, true);

  select * into v_c from public.shopify_connections c
   where c.company_entity_id = p_company and c.shop_domain = v_p.shop_domain
   for update;

  if found and v_c.is_active is true
     and not (v_c.auth_method is not distinct from 'oauth' and v_c.oauth_app is not distinct from 'public') then
    return query select 'connected_other_way'::text, v_c.id, v_p.shop_domain;
    return;
  end if;

  if found then
    -- A closed connection of another kind may still hold its app's secret.
    delete from public.shopify_client_credentials cc where cc.connection_id = v_c.id;
    update public.shopify_connections c set
      access_token             = v_p.access_token,
      auth_method              = 'oauth',
      oauth_app                = 'public',
      token_expires_at         = v_p.token_expires_at,
      refresh_token            = v_p.refresh_token,
      refresh_token_expires_at = v_p.refresh_token_expires_at,
      shop_name         = coalesce(v_p.shop_name, c.shop_name),
      shop_currency     = coalesce(v_p.shop_currency, c.shop_currency),
      scopes_granted    = v_p.scopes_granted,
      scopes_missing    = '[]',
      scopes_checked_at = now(),
      is_active         = true,
      updated_by        = p_user,
      -- a reinstall of the same app keeps the workspace's sync choice; a
      -- connection reopened from closed starts with sync off
      sync_enabled      = case when v_c.is_active is true then c.sync_enabled else false end
    where c.id = v_c.id
    returning c.id into v_id;
    delete from public.shopify_pending_installs p where p.id = v_p.id;
    return query select (case when v_c.is_active is true then 'refreshed' else 'connected' end)::text,
                        v_id, v_p.shop_domain;
    return;
  end if;

  insert into public.shopify_connections (
    company_entity_id, shop_domain, access_token, auth_method, oauth_app, token_expires_at,
    refresh_token, refresh_token_expires_at,
    shop_name, shop_currency, scopes_granted, scopes_missing, scopes_checked_at,
    is_active, sync_enabled, created_by)
  values (
    p_company, v_p.shop_domain, v_p.access_token, 'oauth', 'public', v_p.token_expires_at,
    v_p.refresh_token, v_p.refresh_token_expires_at,
    v_p.shop_name, v_p.shop_currency, v_p.scopes_granted, '[]', now(),
    true, false, p_user)
  returning id into v_id;
  delete from public.shopify_pending_installs p where p.id = v_p.id;
  return query select 'connected'::text, v_id, v_p.shop_domain;
end;
$function$;

select public.attach_stamp_company_entity_id_triggers();
