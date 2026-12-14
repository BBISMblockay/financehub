// snapchat-oauth-callback -- Snapchat redirects the browser here with an
// authorization code; this exchanges it, finds which ad accounts the grant can
// reach, and inserts the connection row.
//
// NO JWT: Snapchat redirects the BROWSER here, so this must be in
// NO_JWT_FUNCTIONS in deploy-edge-function.yml. The CSRF state consumed below
// is what authorizes the write, exactly as in amazon-oauth-callback.
//
// WHAT IS DIFFERENT FROM EVERY OTHER AD PLATFORM: Snap's ad accounts are not
// listed directly. They hang off ORGANIZATIONS, so the walk is
// /v1/me/organizations?with_ad_accounts=true -- one call that answers with
// every organization this grant reaches and the ad accounts under each. Each
// account carries its own TIMEZONE, which is the value the nightly sync needs
// to align a day-granularity stats request (see snapchat_timezone in
// 20261214210000); it is collected here so the picker can store it with the
// account rather than discovering it on the first sync.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CLIENT_ID = Deno.env.get('SNAPCHAT_CLIENT_ID') ?? '';
const CLIENT_SECRET = Deno.env.get('SNAPCHAT_CLIENT_SECRET') ?? '';
const SILO_APP_URL = Deno.env.get('SILO_APP_URL') ?? 'https://bbismblockay.github.io/financehub';
const CALLBACK_URL = 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/snapchat-oauth-callback';

const TOKEN_URL = 'https://accounts.snapchat.com/login/oauth2/access_token';
const API_BASE = 'https://adsapi.snapchat.com/v1';

type AdAccount = {
  id: string;
  name: string | null;
  currency: string | null;
  timezone: string | null;
  status: string | null;
  organization_id: string | null;
  organization_name: string | null;
};

/** Every ad account this access token can reach, across every organization.
 *
 * Snap nests its answers twice -- `organizations[].organization` and, inside
 * it, `ad_accounts[]` -- and the shape is read defensively because an
 * organization with no ad accounts is normal (a brand that has an org but has
 * never run ads) and must not take the connection down with it.
 */
async function listAdAccounts(accessToken: string): Promise<{ accounts: AdAccount[]; error: string | null }> {
  const res = await fetch(`${API_BASE}/me/organizations?with_ad_accounts=true`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    return { accounts: [], error: `organizations ${res.status}` };
  }
  let body: Record<string, unknown>;
  try {
    body = await res.json();
  } catch (_err) {
    return { accounts: [], error: 'organizations: non-JSON response' };
  }
  const accounts: AdAccount[] = [];
  for (const entry of (body?.organizations as Array<Record<string, unknown>> ?? [])) {
    const org = (entry?.organization ?? {}) as Record<string, unknown>;
    const orgId = org.id == null ? null : String(org.id);
    const orgName = org.name == null ? null : String(org.name);
    for (const a of (org.ad_accounts as Array<Record<string, unknown>> ?? [])) {
      if (a?.id == null) continue;
      accounts.push({
        id: String(a.id),
        name: a.name == null ? null : String(a.name),
        currency: a.currency == null ? null : String(a.currency),
        timezone: a.timezone == null ? null : String(a.timezone),
        status: a.status == null ? null : String(a.status),
        organization_id: orgId,
        organization_name: orgName,
      });
    }
  }
  return { accounts, error: null };
}

Deno.serve(async (req) => {
  const params = new URL(req.url).searchParams;
  const code = params.get('code');
  const state = params.get('state');

  const errorRedirect = (msg: string) =>
    Response.redirect(`${SILO_APP_URL}/v2/integrations.html?oauth_error=${encodeURIComponent(msg)}`, 302);

  // Snap reports a declined consent screen as error/error_description and
  // sends no code. Saying "declined" beats "missing_params", which reads like
  // a SILO bug for something the person chose.
  if (params.get('error')) return errorRedirect(`snapchat_declined: ${params.get('error')}`);
  if (!code || !state) return errorRedirect('missing_params');
  if (!CLIENT_ID || !CLIENT_SECRET) return errorRedirect('server_misconfigured');

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  // Consume the state in ONE statement, scoped to this platform: a read-then-
  // delete lets two callbacks race on one nonce, and an unscoped read would
  // accept a Google, Meta, TikTok or Amazon state here.
  const { data: consumed, error: stateErr } = await supabase
    .from('ad_platform_oauth_states')
    .delete()
    .eq('nonce', state)
    .eq('platform', 'snapchat_ads')
    .gt('expires_at', new Date().toISOString())
    .select('*');

  if (stateErr || !Array.isArray(consumed) || consumed.length !== 1) {
    return errorRedirect('invalid_or_expired_state');
  }
  const stateRow = consumed[0];

  // redirect_uri is required on the exchange and must match the authorize
  // request byte for byte, or Snap refuses it.
  const tokenRes = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: CALLBACK_URL,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    }).toString(),
  });
  if (!tokenRes.ok) return errorRedirect('token_exchange_failed');
  const tokenJson = await tokenRes.json();
  const accessToken: string = tokenJson?.access_token;
  const refreshToken: string = tokenJson?.refresh_token;
  if (!accessToken) return errorRedirect('no_access_token');
  // The refresh token is the durable credential -- Snap's access tokens last
  // sixty minutes, and every sync mints a fresh one from the refresh token. A
  // grant that returns none would test fine today and stop syncing within the
  // hour, so it is refused here, where it can still be explained, rather than
  // silently.
  if (!refreshToken) return errorRedirect('no_refresh_token');

  const { accounts, error: listError } = await listAdAccounts(accessToken);
  if (!accounts.length) {
    // The grant is real but reaches no ad account. That is a fact about the
    // Snapchat organization, not a SILO failure, and the person needs to hear
    // which thing to fix.
    return errorRedirect(`no_snapchat_ad_accounts${listError ? `: ${listError}` : ''}`);
  }

  const only = accounts.length === 1 ? accounts[0] : null;

  const { data: inserted, error: insertErr } = await supabase.from('ad_platform_connections').insert({
    company_entity_id: stateRow.company_entity_id,
    platform: 'snapchat_ads',
    display_name: only?.name || 'Snapchat Ads account',
    access_token: accessToken,
    refresh_token: refreshToken,
    token_expires_at: new Date(Date.now() + (Number(tokenJson?.expires_in) || 3600) * 1000).toISOString(),
    // The ad account is NOT chosen here, even when the grant names exactly
    // one. Integrations' account picker makes that choice on the way back, and
    // choosing is what switches the nightly sync on and queues the first
    // import. A row that arrived with its account already filled in would skip
    // both and sit there testing OK while importing nothing.
    snapchat_ad_account_id: null,
    snapchat_timezone: null,
    is_active: true,
    sync_enabled: false,
    created_by: stateRow.user_id,
    meta: {
      snapchat_ad_accounts: accounts,
      ...(listError ? { ad_account_list_error: listError } : {}),
      scope: tokenJson?.scope ?? null,
    },
  }).select('id').single();

  if (insertErr || !inserted) return errorRedirect(`save_failed: ${insertErr?.message ?? 'no row'}`);

  // The id lets Integrations act on exactly this row, never on another
  // Snapchat row of whichever workspace the tab has open now.
  return Response.redirect(
    `${SILO_APP_URL}/v2/integrations.html?oauth_connected=1&platform=snapchat_ads&connection_id=${encodeURIComponent(inserted.id)}`,
    302,
  );
});
