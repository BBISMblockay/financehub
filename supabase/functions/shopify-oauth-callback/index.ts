import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { appCredentials, exchangeOAuthCode, normalizeShopDomain, verifyOAuthHmac } from './shopify-auth-lib.mjs';

const ENV = {
  SHOPIFY_PUBLIC_CLIENT_ID: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_ID'),
  SHOPIFY_PUBLIC_CLIENT_SECRET: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_SECRET'),
  SHOPIFY_CLIENT_ID: Deno.env.get('SHOPIFY_CLIENT_ID'),
  SHOPIFY_CLIENT_SECRET: Deno.env.get('SHOPIFY_CLIENT_SECRET'),
};
const SILO_APP_URL = Deno.env.get('SILO_APP_URL') ?? 'https://silo-baseballism.com';
const API_VERSION = '2025-01';

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const params = url.searchParams;

  const code  = params.get('code');
  const shop  = normalizeShopDomain(params.get('shop'));
  const state = params.get('state');
  const hmac  = params.get('hmac');

  const errorRedirect = (msg: string) =>
    Response.redirect(`${SILO_APP_URL}/v2/integrations.html?oauth_error=${encodeURIComponent(msg)}`, 302);

  if (!code || !shop || !state || !hmac) return errorRedirect('missing_params');

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  // The state row says which of SILO's two Shopify apps started this flow, and
  // so which secret signed the callback and must exchange the code. It is read
  // BEFORE the signature is checked only to choose the secret; nothing is
  // acted on until the signature verifies.
  const { data: stateRow, error: stateErr } = await supabase
    .from('shopify_oauth_states')
    .select('*')
    .eq('nonce', state)
    .gt('expires_at', new Date().toISOString())
    .single();

  if (stateErr || !stateRow) return errorRedirect('invalid_or_expired_state');

  const creds = appCredentials(ENV, stateRow.oauth_app);
  if (!creds) return errorRedirect('server_misconfigured');

  const valid = await verifyOAuthHmac(params, creds.clientSecret);
  if (!valid) return errorRedirect('invalid_hmac');

  await supabase.from('shopify_oauth_states').delete().eq('nonce', state);

  if (stateRow.shop_domain !== shop) return errorRedirect('shop_mismatch');

  // The PUBLIC app must ask for an expiring token: Shopify refuses Admin API
  // calls made with a non-expiring one from a new public app (20261130200000).
  // The LEGACY custom app is deliberately left on its non-expiring token --
  // it is what every current tenant's connection holds, it still works, and
  // changing it here would change their reconnect. Shopify's deadline for
  // those is 2027-04-01, with its own migration.
  const isPublicApp = creds.app === 'public';
  let accessToken = '';
  let tokenData: Record<string, unknown> = {};
  let minted: Awaited<ReturnType<typeof exchangeOAuthCode>> | null = null;

  if (isPublicApp) {
    try {
      minted = await exchangeOAuthCode({
        shop, clientId: creds.clientId, clientSecret: creds.clientSecret, code,
      });
    } catch {
      return errorRedirect('token_exchange_failed');
    }
    accessToken = minted.accessToken;
    tokenData = { scope: minted.scopes.join(',') };
  } else {
    const tokenRes = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: creds.clientId, client_secret: creds.clientSecret, code }),
    });

    if (!tokenRes.ok) return errorRedirect('token_exchange_failed');
    tokenData = await tokenRes.json();
    accessToken = (tokenData.access_token as string) ?? '';
    if (!accessToken) return errorRedirect('no_access_token');
  }

  const shopRes = await fetch(`https://${shop}/admin/api/${API_VERSION}/shop.json`, {
    headers: { 'X-Shopify-Access-Token': accessToken },
  });
  const shopJson = shopRes.ok ? await shopRes.json() : {};
  const shopInfo = shopJson.shop ?? {};

  const scopesGranted: string[] = String(tokenData.scope ?? '').split(',').filter(Boolean);

  // A RECONNECT (the store is already connected for this company -- e.g. to
  // grant write_discounts, 2026-11-17) keeps the store's sync switch and who
  // first connected it. A new or reopened store is switched on below, with
  // its first import.
  const { data: existing } = await supabase.from('shopify_connections').select('id, is_active')
    .eq('company_entity_id', stateRow.company_entity_id).eq('shop_domain', shop).maybeSingle();

  const { data: saved, error: upsertErr } = await supabase
    .from('shopify_connections')
    .upsert({
      company_entity_id: stateRow.company_entity_id,
      shop_domain: shop,
      access_token: accessToken,
      // A legacy-app OAuth token does not expire; clearing these also turns a
      // store that was on client credentials into a plain OAuth connection.
      // A public-app token expires in an hour and carries a refresh token,
      // which ensureShopifyAccessToken spends before each use.
      auth_method: 'oauth',
      oauth_app: creds.app,
      token_expires_at: minted?.expiresAt ?? null,
      refresh_token: minted?.refreshToken ?? null,
      refresh_token_expires_at: minted?.refreshTokenExpiresAt ?? null,
      shop_name: shopInfo.name ?? null,
      shop_currency: shopInfo.currency ?? null,
      scopes_granted: scopesGranted,
      scopes_missing: [],
      scopes_checked_at: new Date().toISOString(),
      last_tested_at: new Date().toISOString(),
      last_test_status: 'ok',
      last_test_success: true,
      is_active: true,
      ...(existing ? {} : { sync_enabled: false, created_by: stateRow.user_id }),
    }, { onConflict: 'company_entity_id,shop_domain' })
    .select('id').single();

  if (upsertErr) return errorRedirect(`save_failed: ${upsertErr.message}`);

  // Switches sync on and queues the import (20261229230000); the Integrations
  // page asks the worker to start it. The store IS connected if this fails, and
  // the page then offers "Start first import".
  const { error: importErr } = await supabase.rpc('shopify_start_first_import', {
    p_connection: saved.id,
    p_user: stateRow.user_id,
    p_reopened: !!existing && existing.is_active !== true,
  });
  if (importErr) console.error('first import not queued', importErr.message);

  return Response.redirect(`${SILO_APP_URL}/v2/integrations.html?oauth_connected=1`, 302);
});
