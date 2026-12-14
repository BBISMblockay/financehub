import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { describeGoogleAdsError } from './google-ads-errors.mjs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const GOOGLE_CLIENT_ID = Deno.env.get('GOOGLE_CLIENT_ID') ?? '';
const GOOGLE_CLIENT_SECRET = Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '';
const GOOGLE_ADS_DEVELOPER_TOKEN = Deno.env.get('GOOGLE_ADS_DEVELOPER_TOKEN') ?? '';
// Google retires Ads API majors ~12 months after release (monthly releases
// since 2026) — a sunset version 404s with an HTML error page. Keep in sync
// with GOOGLE_ADS_API_VERSION in scripts/lib/ad-platforms-sync-core.mjs.
const GOOGLE_ADS_API_VERSION = 'v24';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

async function refreshGoogleToken(refreshToken: string) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });
  if (!res.ok) throw new Error(`Google token refresh failed: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return {
    access_token: data.access_token as string,
    expires_at: new Date(Date.now() + (Number(data.expires_in) || 3600) * 1000).toISOString(),
  };
}

async function testGoogleAds(conn: Record<string, unknown>, accessToken: string) {
  if (!GOOGLE_ADS_DEVELOPER_TOKEN) throw new Error('GOOGLE_ADS_DEVELOPER_TOKEN not configured');
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'developer-token': GOOGLE_ADS_DEVELOPER_TOKEN,
  };
  if (conn.google_login_customer_id) {
    headers['login-customer-id'] = String(conn.google_login_customer_id).replace(/-/g, '');
  }
  // No customer id configured yet → just list accessible customers so the
  // admin can pick one; with an id, run a trivial GAQL query as a real probe.
  if (!conn.google_customer_id) {
    const res = await fetch(
      `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers:listAccessibleCustomers`,
      { headers },
    );
    if (!res.ok) throw new Error(describeGoogleAdsError('listAccessibleCustomers', res.status, await res.text()));
    const data = await res.json();
    return { accessible_customers: data.resourceNames ?? [] };
  }
  const cid = String(conn.google_customer_id).replace(/-/g, '');
  const res = await fetch(
    `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers/${cid}/googleAds:search`,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'SELECT customer.id, customer.descriptive_name FROM customer LIMIT 1' }),
    },
  );
  if (!res.ok) throw new Error(describeGoogleAdsError('Google Ads search', res.status, await res.text()));
  const data = await res.json();
  const customer = data.results?.[0]?.customer ?? {};
  return { customer_id: customer.id, customer_name: customer.descriptiveName };
}

async function testGa4(conn: Record<string, unknown>, accessToken: string) {
  const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };
  if (!conn.ga4_property_id) {
    const res = await fetch(
      'https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=50',
      { headers },
    );
    if (!res.ok) throw new Error(`GA4 accountSummaries ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const properties = (data.accountSummaries ?? []).flatMap((a: Record<string, unknown>) =>
      ((a.propertySummaries as Record<string, unknown>[]) ?? []).map((p) => ({
        property: p.property, display_name: p.displayName, account: a.displayName,
      })),
    );
    return { properties };
  }
  const prop = String(conn.ga4_property_id).replace(/^properties\//, '');
  const res = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${prop}:runReport`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        dateRanges: [{ startDate: 'yesterday', endDate: 'yesterday' }],
        metrics: [{ name: 'sessions' }],
      }),
    },
  );
  if (!res.ok) throw new Error(`GA4 runReport ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return { property_id: prop };
}

/** Search Console. With no site configured, returns the VERIFIED PROPERTY
 * LIST — which is the answer to "is www.baseballism.com actually verified",
 * and in which form. Search Console has two property kinds that are not
 * interchangeable: a URL prefix ('https://www.baseballism.com/') covers one
 * scheme+host+path, a domain property ('sc-domain:baseballism.com') covers
 * every subdomain and both schemes. They report different traffic, so the
 * identifier is offered verbatim rather than normalised.
 *
 * permissionLevel comes back per site; siteUnverifiedUser means the account
 * can see the property exists but cannot read its data, which would otherwise
 * surface later as an empty report rather than a permissions problem. */
async function testSearchConsole(conn: Record<string, unknown>, accessToken: string) {
  const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };
  if (!conn.search_console_site_url) {
    const res = await fetch('https://www.googleapis.com/webmasters/v3/sites', { headers });
    if (!res.ok) throw new Error(`Search Console sites.list ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const sites = (data.siteEntry ?? []).map((s: Record<string, unknown>) => ({
      site_url: s.siteUrl,
      permission_level: s.permissionLevel,
      readable: s.permissionLevel !== 'siteUnverifiedUser',
    }));
    return { sites };
  }
  const site = encodeURIComponent(String(conn.search_console_site_url));
  // A 3-day window ending 3 days ago: Search Console lags real time, so
  // "yesterday" can legitimately return zero rows on a healthy property and
  // would make a working connection look broken. Zero rows is not a failure
  // here either way — the test is that the API accepts the property and the
  // scope, which a 200 establishes.
  const end = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
  const start = new Date(Date.now() - 6 * 86400_000).toISOString().slice(0, 10);
  const res = await fetch(
    `https://www.googleapis.com/webmasters/v3/sites/${site}/searchAnalytics/query`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ startDate: start, endDate: end, dimensions: ['date'], rowLimit: 5 }),
    },
  );
  if (!res.ok) throw new Error(`Search Console searchAnalytics ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return {
    site_url: conn.search_console_site_url,
    days_with_data_in_probe_window: (data.rows ?? []).length,
    probe_window: `${start}..${end}`,
  };
}

/** Best-effort: list Pages the token can manage, with each Page's linked
 * Instagram business account, so the Facebook Page ID / Instagram Business
 * Account ID fields can be filled from a real list instead of Graph API
 * Explorer. Returns [] rather than throwing when the token lacks
 * pages_read_engagement/instagram_basic (expected until that's granted) —
 * this is a nice-to-have on top of the ad-account test, never the reason
 * Test fails. */
async function discoverMetaPages(token: string): Promise<Array<Record<string, unknown>>> {
  try {
    const res = await fetch(
      `https://graph.facebook.com/v25.0/me/accounts?` + new URLSearchParams({
        fields: 'id,name,instagram_business_account{id,username}',
        limit: '50',
        access_token: token,
      }).toString(),
    );
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data ?? []).map((p: Record<string, unknown>) => ({
      page_id: p.id,
      page_name: p.name,
      instagram_business_account_id: (p.instagram_business_account as Record<string, unknown>)?.id ?? null,
      instagram_username: (p.instagram_business_account as Record<string, unknown>)?.username ?? null,
    }));
  } catch {
    return [];
  }
}

async function testMetaAds(conn: Record<string, unknown>) {
  const token = String(conn.access_token || '');
  if (!token) throw new Error('No access token stored — paste a System User token first');
  const pages = await discoverMetaPages(token);
  const pagesExtra = pages.length ? { pages } : {};

  if (!conn.meta_ad_account_id) {
    const res = await fetch(
      `https://graph.facebook.com/v25.0/me/adaccounts?fields=id,name,currency&limit=50&access_token=${encodeURIComponent(token)}`,
    );
    if (!res.ok) throw new Error(`Meta adaccounts ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    return { ad_accounts: data.data ?? [], ...pagesExtra };
  }
  const acct = String(conn.meta_ad_account_id);
  const res = await fetch(
    `https://graph.facebook.com/v25.0/${acct}?fields=id,name,currency,account_status&access_token=${encodeURIComponent(token)}`,
  );
  if (!res.ok) throw new Error(`Meta account ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return { account_id: data.id, account_name: data.name, currency: data.currency, ...pagesExtra };
}

/** The ad accounts this grant can read, with their names.
 *
 * TikTok's token response carries bare ids, so the picker used to offer 19
 * digits and nothing else. /oauth2/advertiser/get/ is the list TikTok's own
 * docs call authoritative: the token goes in the Access-Token HEADER while
 * app_id and secret are query parameters. Returns null when the app's
 * credentials are not configured or TikTok refuses, so the caller can fall
 * back to the ids captured at OAuth time rather than show nothing.
 */
async function tiktokAdvertisers(token: string) {
  const appId = Deno.env.get('TIKTOK_APP_ID') ?? '';
  const secret = Deno.env.get('TIKTOK_APP_SECRET') ?? '';
  if (!appId || !secret) return null;
  try {
    const res = await fetch(
      'https://business-api.tiktok.com/open_api/v1.3/oauth2/advertiser/get/?'
        + new URLSearchParams({ app_id: appId, secret }),
      { headers: { 'Access-Token': token } },
    );
    const json = await res.json();
    if (json?.code !== 0 || !Array.isArray(json?.data?.list)) return null;
    return json.data.list
      .map((a: Record<string, unknown>) => ({
        advertiser_id: String(a.advertiser_id ?? ''),
        advertiser_name: a.advertiser_name == null ? null : String(a.advertiser_name),
      }))
      .filter((a: { advertiser_id: string }) => a.advertiser_id);
  } catch (_err) {
    return null;
  }
}

// ── Amazon Ads ──────────────────────────────────────────────────────────────
// Amazon is tested WITHOUT asking for a report. Every Amazon figure comes
// from an asynchronous report that takes minutes to build, so a report-based
// test could only ever time out; /v2/profiles is the cheap, synchronous probe
// that proves the same three things a test needs to prove -- the token works,
// the client id is accepted, and the chosen profile is still reachable.

const AMAZON_ADS_HOSTS: Record<string, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

async function refreshAmazonToken(refreshToken: string) {
  const clientId = Deno.env.get('AMAZON_ADS_CLIENT_ID') ?? '';
  const clientSecret = Deno.env.get('AMAZON_ADS_CLIENT_SECRET') ?? '';
  if (!clientId || !clientSecret) throw new Error('AMAZON_ADS_CLIENT_ID / AMAZON_ADS_CLIENT_SECRET not configured');
  const res = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  if (!res.ok) throw new Error(`Amazon token refresh failed: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  if (!data.access_token) throw new Error('Amazon token refresh: no access_token in response');
  return {
    access_token: data.access_token as string,
    expires_at: new Date(Date.now() + (Number(data.expires_in) || 3600) * 1000).toISOString(),
    client_id: clientId,
  };
}

type AmazonProfile = {
  profile_id: string;
  region: string;
  country_code: string | null;
  currency_code: string | null;
  timezone: string | null;
  account_name: string | null;
  account_type: string | null;
};

function amazonProfileRows(list: unknown, region: string): AmazonProfile[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p: Record<string, unknown>) => p?.profileId != null)
    .map((p: Record<string, unknown>) => {
      const info = (p.accountInfo ?? {}) as Record<string, unknown>;
      return {
        profile_id: String(p.profileId),
        region,
        country_code: p.countryCode == null ? null : String(p.countryCode),
        currency_code: p.currencyCode == null ? null : String(p.currencyCode),
        timezone: p.timezone == null ? null : String(p.timezone),
        account_name: info.name == null ? null : String(info.name),
        account_type: info.type == null ? null : String(info.type),
      };
    });
}

/** Profiles across every region, for the picker. A region that refuses is
 * skipped, not fatal: an advertiser with no European accounts is answered
 * with a 401 by the EU host, and that is an answer. */
async function amazonProfiles(accessToken: string, clientId: string, onlyRegion?: string) {
  const hosts = onlyRegion && AMAZON_ADS_HOSTS[onlyRegion]
    ? { [onlyRegion]: AMAZON_ADS_HOSTS[onlyRegion] }
    : AMAZON_ADS_HOSTS;
  const profiles: AmazonProfile[] = [];
  const errors: string[] = [];
  for (const [region, host] of Object.entries(hosts)) {
    try {
      const res = await fetch(`${host}/v2/profiles`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'Amazon-Advertising-API-ClientId': clientId },
      });
      if (!res.ok) { errors.push(`${region} ${res.status}`); continue; }
      profiles.push(...amazonProfileRows(await res.json(), region));
    } catch (err) {
      errors.push(`${region} ${String((err as Error)?.message ?? err).slice(0, 80)}`);
    }
  }
  return { profiles, errors };
}

async function testAmazonAds(conn: Record<string, unknown>, accessToken: string, clientId: string) {
  const profileId = conn.amazon_profile_id ? String(conn.amazon_profile_id) : '';
  const region = conn.amazon_region ? String(conn.amazon_region).toUpperCase() : '';

  if (!profileId) {
    const { profiles, errors } = await amazonProfiles(accessToken, clientId);
    if (!profiles.length) {
      throw new Error(
        `This Amazon authorization reaches no advertising profile${errors.length ? ` (${errors.join(', ')})` : ''}`,
      );
    }
    return { amazon_profiles: profiles, note: 'choose the Amazon advertising account this company advertises from' };
  }

  // A profile WITH a region is checked against that region only, because a
  // profile that answers in one region and not another is the exact failure
  // this stores the region to prevent -- asking all three would hide it.
  if (!region) throw new Error('amazon_region is not set on this connection — choose the profile again');
  const { profiles, errors } = await amazonProfiles(accessToken, clientId, region);
  const found = profiles.find((p) => p.profile_id === profileId);
  // `found` is typed, so account_name/country_code below are strings or null,
  // never unknown out of a JSON body.
  if (!found) {
    throw new Error(
      `Amazon profile ${profileId} was not returned by the ${region} endpoint${errors.length ? ` (${errors.join(', ')})` : ''}`,
    );
  }
  return {
    amazon_profile_id: profileId,
    amazon_region: region,
    account_name: found.account_name,
    country_code: found.country_code,
    currency_code: found.currency_code,
  };
}

async function testTiktokAds(conn: Record<string, unknown>) {
  const token = String(conn.access_token || '');
  if (!token) throw new Error('No access token stored — reconnect via OAuth');
  if (!conn.tiktok_advertiser_id) {
    const live = await tiktokAdvertisers(token);
    if (live && live.length) {
      return { advertisers: live, advertiser_ids: live.map((a: { advertiser_id: string }) => a.advertiser_id),
        note: 'choose the advertiser this company advertises from' };
    }
    // Falls back to what the grant named at OAuth time: a list with no names
    // still beats asking somebody to find the id in TikTok Ads Manager.
    const meta = (conn.meta ?? {}) as Record<string, unknown>;
    const stored = Array.isArray(meta.advertisers) ? meta.advertisers : null;
    const ids = meta.advertiser_ids ?? [];
    return { ...(stored ? { advertisers: stored } : {}), advertiser_ids: ids,
      note: 'set tiktok_advertiser_id to one of these' };
  }
  const res = await fetch(
    `https://business-api.tiktok.com/open_api/v1.3/advertiser/info/?` +
      new URLSearchParams({ advertiser_ids: JSON.stringify([String(conn.tiktok_advertiser_id)]) }),
    { headers: { 'Access-Token': token } },
  );
  if (!res.ok) throw new Error(`TikTok advertiser/info ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  if (data.code !== 0) throw new Error(`TikTok advertiser/info: ${data.message}`);
  const info = data.data?.list?.[0] ?? {};
  return { advertiser_id: info.advertiser_id, advertiser_name: info.name };
}

/** Snapchat's token refresh. Snap MAY rotate the refresh token, so the new
 * one is handed back for the caller to store; the stored one still stands
 * when Snap sends none. */
/** Store Snapchat's refreshed tokens, and refuse to lose a ROTATED refresh
 * token quietly.
 *
 * The two credentials fail differently. The access token lasts an hour and
 * every caller mints its own, so a lost write costs one extra refresh. The
 * REFRESH token is the connection's only durable credential and Snap may
 * replace it on any refresh: if that write is lost, this test still passes on
 * the access token it already holds and reports a healthy connection, while
 * the row keeps a token Snap may no longer honour -- and the next nightly
 * cannot refresh at all. So a rotation is retried, and if it cannot be
 * confirmed the error is thrown: the catch below records this test as failed,
 * which is the state the person needs to see.
 *
 * Mirrors saveRefreshedToken in scripts/lib/ad-platforms-sync-core.mjs, which
 * this function cannot import (it is a Deno function with its own tree).
 */
async function saveSnapchatTokens(
  service: ReturnType<typeof createClient>,
  connectionId: string,
  fresh: { access_token: string; expires_at: string; refresh_token?: string | null },
  tries = 3,
) {
  const rotated = fresh.refresh_token || null;
  let lastError: { message?: string } | null = null;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    const { error } = await service.from('ad_platform_connections').update({
      access_token: fresh.access_token,
      token_expires_at: fresh.expires_at,
      // Never a null over a stored refresh token: that would destroy the
      // connection's only durable credential.
      ...(rotated ? { refresh_token: rotated } : {}),
      updated_at: new Date().toISOString(),
    }).eq('id', connectionId);
    if (!error) return;
    lastError = error;
    if (!rotated) break;
    if (attempt < tries) await new Promise((r) => setTimeout(r, 250 * attempt));
  }
  const message = lastError?.message ?? String(lastError);
  if (rotated) throw new Error(`Could not save the rotated Snapchat refresh token: ${message}`);
  console.error(`[warn] could not save the refreshed Snapchat access token: ${message}`);
}

async function refreshSnapchatToken(refreshToken: string) {
  const clientId = Deno.env.get('SNAPCHAT_CLIENT_ID') ?? '';
  const clientSecret = Deno.env.get('SNAPCHAT_CLIENT_SECRET') ?? '';
  if (!clientId || !clientSecret) throw new Error('SNAPCHAT_CLIENT_ID / SNAPCHAT_CLIENT_SECRET not configured');
  const res = await fetch('https://accounts.snapchat.com/login/oauth2/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  if (!res.ok) throw new Error(`Snapchat token refresh ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  if (!data.access_token) throw new Error('Snapchat token refresh returned no access_token');
  return {
    access_token: String(data.access_token),
    expires_at: new Date(Date.now() + (Number(data.expires_in) || 3600) * 1000).toISOString(),
    refresh_token: data.refresh_token ? String(data.refresh_token) : null,
  };
}

/** Every ad account this grant reaches. Snap nests them under organizations,
 * so one call with with_ad_accounts answers the whole question. Kept in step
 * with listAdAccounts in snapchat-oauth-callback, which reads the same shape
 * for the same picker. */
async function snapchatAdAccounts(accessToken: string) {
  const res = await fetch('https://adsapi.snapchat.com/v1/me/organizations?with_ad_accounts=true', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Snapchat organizations ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  const out: Array<Record<string, unknown>> = [];
  for (const entry of (body?.organizations ?? [])) {
    const org = (entry?.organization ?? {}) as Record<string, unknown>;
    for (const a of ((org.ad_accounts ?? []) as Array<Record<string, unknown>>)) {
      if (a?.id == null) continue;
      out.push({
        id: String(a.id),
        name: a.name == null ? null : String(a.name),
        currency: a.currency == null ? null : String(a.currency),
        timezone: a.timezone == null ? null : String(a.timezone),
        status: a.status == null ? null : String(a.status),
        organization_id: org.id == null ? null : String(org.id),
        organization_name: org.name == null ? null : String(org.name),
      });
    }
  }
  return out;
}

async function testSnapchatAds(conn: Record<string, unknown>, accessToken: string) {
  if (!conn.snapchat_ad_account_id) {
    const live = await snapchatAdAccounts(accessToken);
    if (live.length) {
      return { snapchat_ad_accounts: live, note: 'choose the ad account this company advertises from' };
    }
    // Falls back to what the grant named at OAuth time, the same way TikTok
    // does: a stored list still beats asking somebody to find a UUID in Ads
    // Manager.
    const meta = (conn.meta ?? {}) as Record<string, unknown>;
    const stored = Array.isArray(meta.snapchat_ad_accounts) ? meta.snapchat_ad_accounts : [];
    return { snapchat_ad_accounts: stored, note: 'set snapchat_ad_account_id to one of these' };
  }
  const id = String(conn.snapchat_ad_account_id);
  const res = await fetch(`https://adsapi.snapchat.com/v1/adaccounts/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Snapchat adaccount ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  const account = (body?.adaccounts ?? [])[0]?.adaccount ?? null;
  if (!account) throw new Error('Snapchat returned no ad account for this id — choose the account again');
  // The TIMEZONE is reported because it is not cosmetic: the nightly aligns
  // every day-granularity request to midnight in it, and a connection storing
  // the wrong one imports the wrong days without failing.
  return {
    snapchat_ad_account_id: String(account.id ?? id),
    ad_account_name: account.name ?? null,
    currency: account.currency ?? null,
    timezone: account.timezone ?? null,
    status: account.status ?? null,
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const authHeader = req.headers.get('Authorization') ?? '';
  const service = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const { data: { user }, error: authErr } = await service.auth.getUser(
    authHeader.replace('Bearer ', ''),
  );
  if (authErr || !user) return json({ error: 'Unauthorized' }, 401);

  // list_accounts: return what this authorization can reach (the pickable
  // properties / accounts / sites) whatever the row has configured, so
  // Integrations can offer a picker right after connecting and a Change on a
  // configured row. It is not a test of the configured account, so the
  // row's last-test result is left as it was.
  const { connection_id, list_accounts } = await req.json();
  const listMode = list_accounts === true;
  if (!connection_id) return json({ error: 'connection_id required' }, 400);

  // RLS-scoped read via the caller's JWT proves the caller can see this
  // connection (active-company check); the token columns themselves are read
  // with service role below.
  const rlsClient = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  );
  const { data: visible } = await rlsClient
    .from('ad_platform_connections')
    .select('id')
    .eq('id', connection_id)
    .maybeSingle();
  if (!visible) return json({ error: 'Connection not found' }, 404);

  const { data: conn, error: connErr } = await service
    .from('ad_platform_connections')
    .select('*')
    .eq('id', connection_id)
    .single();
  if (connErr || !conn) return json({ error: 'Connection not found' }, 404);

  // Each tester lists when its account field is empty; list mode empties it.
  const ACCOUNT_FIELD: Record<string, string> = {
    google_ads: 'google_customer_id', ga4: 'ga4_property_id', search_console: 'search_console_site_url',
    meta_ads: 'meta_ad_account_id', tiktok_ads: 'tiktok_advertiser_id',
    amazon_ads: 'amazon_profile_id', snapchat_ads: 'snapchat_ad_account_id',
  };
  const probe = listMode && ACCOUNT_FIELD[conn.platform] ? { ...conn, [ACCOUNT_FIELD[conn.platform]]: null } : conn;

  let result: Record<string, unknown> = {};
  let ok = true;
  let errMsg: string | null = null;

  try {
    if (conn.platform === 'google_ads' || conn.platform === 'ga4' || conn.platform === 'search_console') {
      if (!conn.refresh_token) throw new Error('No refresh token stored — reconnect via OAuth');
      const fresh = await refreshGoogleToken(conn.refresh_token);
      await service.from('ad_platform_connections').update({
        access_token: fresh.access_token,
        token_expires_at: fresh.expires_at,
        updated_at: new Date().toISOString(),
      }).eq('id', conn.id);
      if (conn.platform === 'google_ads') result = await testGoogleAds(probe, fresh.access_token);
      else if (conn.platform === 'ga4') result = await testGa4(probe, fresh.access_token);
      else result = await testSearchConsole(probe, fresh.access_token);
    } else if (conn.platform === 'meta_ads') {
      result = await testMetaAds(probe);
    } else if (conn.platform === 'tiktok_ads') {
      result = await testTiktokAds(probe);
    } else if (conn.platform === 'amazon_ads') {
      if (!conn.refresh_token) throw new Error('No refresh token stored — reconnect via OAuth');
      const fresh = await refreshAmazonToken(String(conn.refresh_token));
      // Store the fresh token, exactly as the Google branch does: the nightly
      // sync mints its own, but leaving a known-stale one on the row makes
      // every later read of it a lie.
      await service.from('ad_platform_connections').update({
        access_token: fresh.access_token,
        token_expires_at: fresh.expires_at,
        updated_at: new Date().toISOString(),
      }).eq('id', conn.id);
      result = await testAmazonAds(probe, fresh.access_token, fresh.client_id);
    } else if (conn.platform === 'snapchat_ads') {
      if (!conn.refresh_token) throw new Error('No refresh token stored — reconnect via OAuth');
      const fresh = await refreshSnapchatToken(String(conn.refresh_token));
      // Store the fresh token, exactly as the Google and Amazon branches do:
      // the nightly sync mints its own, but leaving a known-stale one on the
      // row makes every later read of it a lie. A ROTATED refresh token is
      // written too, and only when Snap sent one -- overwriting it with a null
      // would destroy the connection's only durable credential.
      await saveSnapchatTokens(service, String(conn.id), fresh);
      result = await testSnapchatAds(probe, fresh.access_token);
    } else {
      throw new Error(`Unknown platform: ${conn.platform}`);
    }
  } catch (err) {
    ok = false;
    errMsg = String((err as Error)?.message ?? err).slice(0, 500);
  }

  if (!listMode) await service.from('ad_platform_connections').update({
    last_tested_at: new Date().toISOString(),
    last_test_status: ok ? 'ok' : 'error',
    last_test_success: ok,
    last_test_error: errMsg,
    updated_at: new Date().toISOString(),
  }).eq('id', conn.id);

  return json({ ok, error: errMsg, ...result });
});
