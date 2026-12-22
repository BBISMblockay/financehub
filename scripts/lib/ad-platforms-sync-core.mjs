// Direct ad-platform APIs → marketing_kpis_daily sync logic.
// Called by scripts/ad-platforms-sync.mjs (nightly GHA orchestrator).
// Replaces the Supermetrics middleman (scripts/lib/supermetrics-sync-core.mjs,
// removed) with one fetcher per platform:
//   google_ads — Google Ads API GAQL search (OAuth refresh token per
//     connection + shared GOOGLE_ADS_DEVELOPER_TOKEN env)
//   meta_ads   — Meta Marketing API insights (long-lived System User token
//     stored on the connection)
//   tiktok_ads — TikTok Marketing API integrated report (OAuth token stored
//     on the connection)
//   ga4        — GA4 Data API runReport (OAuth refresh token; channel group
//     fills the campaign slot so row identity stays day × property × channel)
//
// Ad platforms restate metrics after the fact (conversions trickle in for up
// to ~28 days), so each night re-pulls a trailing window and upserts on
// row_hash. The hash covers row IDENTITY only (company/platform/account/
// campaign/day) — never metric values — so restated numbers update in place.

import {
  fetchWithRetry,
  hashRow,
  isoDateOnly,
  addDays,
  upsertInChunks,
  sleep,
} from './shopify-sync-core.mjs';

// Both platforms retire API versions on a schedule (Google Ads majors ~12
// months, Meta Graph ~2 years) — a sunset version fails with an HTML 404
// (Google) or an explicit version error (Meta). Bump these when tests start
// failing that way; keep GOOGLE_ADS_API_VERSION in sync with the copy in
// supabase/functions/test-ad-platform-connection/index.ts.
export const GOOGLE_ADS_API_VERSION = 'v24';
export const META_API_VERSION = 'v25.0';
export const TIKTOK_API_BASE = 'https://business-api.tiktok.com/open_api/v1.3';

/** The business day is PACIFIC, not UTC, and the difference is not cosmetic.
 * isoDateOnly() is UTC, so between 5pm and midnight Pacific (00:00-07:00 UTC
 * the next day) a UTC "today" is already tomorrow -- and the window would then
 * treat the still-running Pacific day as a finished past day and write it as
 * complete. That is exactly how 2026-08-30 was recorded: a self-heal run at
 * 01:1x UTC on 08-31 (6:1x pm Pacific on the 30th) wrote the 30th as closed
 * with six hours of selling still to go, and nothing corrected it until the
 * next morning.
 *
 * check-sales-freshness.mjs already reasons in Pacific and says so in its own
 * comments; this is the sync finally agreeing with the alarm about what day it
 * is. With the [startDate, endDate) clamp in fetchFacebookPageInsights, an
 * endDate of Pacific-today means the newest day written is always Pacific
 * YESTERDAY -- a genuinely complete day -- no matter what hour the run fires.
 * That is what makes a late or extra cron harmless instead of corrupting.
 *
 * Pacific is also the WESTERNMOST timezone SILO supports (20260924130000; pinned by
 * scripts/tests/business-timezone-westmost.test.mjs), so for a company in any other
 * supported zone this boundary is conservative, never wrong: a window
 * ending on Pacific today never writes a day an account in an eastern zone has
 * not finished; at worst it waits a few hours longer to include one. */
export function pacificDateOnly(d = new Date()) {
  // en-CA formats as YYYY-MM-DD, which is the shape every day_date uses.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

export function computeWindow(now, daysBack) {
  const endDate = pacificDateOnly(new Date(now));
  return {
    startDate: isoDateOnly(addDays(new Date(`${endDate}T00:00:00Z`), -Number(daysBack || 30))),
    endDate,
  };
}

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[,$\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

function kpiRow(connection, platform, { accountId, accountName, day, campaignId, campaignName,
  impressions = 0, clicks = 0, spend = 0, conversions = 0, conversionValue = 0, sessions = null,
  viewContent = null, addToCart = null, initiateCheckout = null,
  thruplays = null, leads = null, reach = null, frequency = null,
}, { syncedAt, batchId, source }) {
  return {
    company_entity_id: connection.company_entity_id,
    connection_id: connection.id,
    platform,
    ds_id: platform, // legacy Supermetrics data-source column; not null, so platform stands in
    account_id: accountId != null ? String(accountId) : null,
    account_name: accountName ?? null,
    day_date: day,
    campaign_id: campaignId != null ? String(campaignId) : null,
    campaign_name: campaignName != null ? String(campaignName) : null,
    impressions: Math.round(num(impressions)),
    clicks: Math.round(num(clicks)),
    spend: num(spend),
    conversions: num(conversions),
    conversion_value: num(conversionValue),
    sessions: sessions == null ? null : Math.round(num(sessions)),
    view_content: viewContent == null ? null : Math.round(num(viewContent)),
    add_to_cart: addToCart == null ? null : Math.round(num(addToCart)),
    initiate_checkout: initiateCheckout == null ? null : Math.round(num(initiateCheckout)),
    // Preserve the null/0 distinction all the way to the column: null means
    // the platform did not report the metric, 0 means it reported zero.
    // Google rows never carry these and stay null.
    thruplays: thruplays == null ? null : Math.round(num(thruplays)),
    leads: leads == null ? null : Math.round(num(leads)),
    // Unique people and a ratio. Null-preserving for the same reason, and
    // never summed or averaged downstream -- see metaReach/metaFrequency.
    reach: reach == null ? null : Math.round(num(reach)),
    frequency: frequency == null ? null : num(frequency),
    // Identity only — metrics stay out so restated numbers upsert in place.
    row_hash: hashRow([
      connection.company_entity_id, platform, platform,
      accountId, campaignId ?? campaignName, day,
    ]),
    source,
    synced_at: syncedAt,
    sync_batch_id: batchId || null,
  };
}

async function fetchJsonOrThrow(url, opts, label) {
  const res = await fetchWithRetry(url, opts);
  const text = await res.text();
  if (!res.ok) throw new Error(`${label} → ${res.status}: ${text.slice(0, 500)}`);
  try { return JSON.parse(text); } catch {
    throw new Error(`${label}: non-JSON response: ${text.slice(0, 200)}`);
  }
}

// Meta returns errors as a 200-range-adjacent HTTP status (403/500/400) with
// a JSON body describing the failure, not a bare 429 — fetchWithRetry's 429
// handling never sees these, so they were surfacing as hard failures on
// every occurrence (hit live: code 4 "Application request limit reached" and
// code 1 "reduce the amount of data" — sometimes with error_subcode 99,
// sometimes without it — on 2026-08-11 through 08-14, and code 2 "Service
// temporarily unavailable" on 2026-08-14). Meta's own `is_transient` flag is
// NOT a reliable signal — the code 2 case above shipped with
// is_transient:false despite the message describing a transient condition —
// so retry on the specific codes we've observed being retry-worthy in
// practice rather than trusting that flag alone.
const META_RETRY_DELAYS_MS = [30_000, 90_000, 180_000];
const META_RETRYABLE_CODES = new Set([1, 2, 4, 17]);

function isMetaTransientError(bodyText) {
  try {
    const err = JSON.parse(bodyText)?.error;
    if (!err) return false;
    return Boolean(err.is_transient) || META_RETRYABLE_CODES.has(err.code);
  } catch {
    return false;
  }
}

export async function fetchMetaJsonOrThrow(url, opts, label) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchWithRetry(url, opts);
    const text = await res.text();
    if (res.ok) {
      try { return JSON.parse(text); } catch {
        throw new Error(`${label}: non-JSON response: ${text.slice(0, 200)}`);
      }
    }
    if (attempt < META_RETRY_DELAYS_MS.length && isMetaTransientError(text)) {
      await sleep(META_RETRY_DELAYS_MS[attempt]);
      continue;
    }
    throw new Error(`${label} → ${res.status}: ${text.slice(0, 500)}`);
  }
}

// ── Google OAuth ────────────────────────────────────────────────────────────

export async function refreshGoogleAccessToken(env, refreshToken) {
  const data = await fetchJsonOrThrow('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  }, 'Google token refresh');
  if (!data.access_token) throw new Error('Google token refresh: no access_token in response');
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + (Number(data.expires_in) || 3600) * 1000).toISOString(),
  };
}

// ── Google Ads ──────────────────────────────────────────────────────────────

export async function fetchGoogleAdsRows(env, connection, accessToken, window) {
  if (!env.GOOGLE_ADS_DEVELOPER_TOKEN) throw new Error('GOOGLE_ADS_DEVELOPER_TOKEN not set');
  if (!connection.google_customer_id) throw new Error('google_customer_id not configured on connection');

  const cid = String(connection.google_customer_id).replace(/-/g, '');
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
    'Content-Type': 'application/json',
  };
  if (connection.google_login_customer_id) {
    headers['login-customer-id'] = String(connection.google_login_customer_id).replace(/-/g, '');
  }

  const query = `
    SELECT
      customer.id, customer.descriptive_name,
      campaign.id, campaign.name,
      segments.date,
      metrics.impressions, metrics.clicks, metrics.cost_micros,
      metrics.conversions, metrics.conversions_value
    FROM campaign
    WHERE segments.date BETWEEN '${window.startDate}' AND '${window.endDate}'
  `;

  const rows = [];
  let pageToken = null;
  do {
    const body = { query, ...(pageToken ? { pageToken } : {}) };
    const data = await fetchJsonOrThrow(
      `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers/${cid}/googleAds:search`,
      { method: 'POST', headers, body: JSON.stringify(body) },
      'Google Ads search',
    );
    for (const r of data.results ?? []) {
      rows.push({
        accountId: r.customer?.id ?? cid,
        accountName: r.customer?.descriptiveName ?? null,
        day: r.segments?.date,
        campaignId: r.campaign?.id,
        campaignName: r.campaign?.name,
        impressions: r.metrics?.impressions,
        clicks: r.metrics?.clicks,
        spend: Number(r.metrics?.costMicros ?? 0) / 1e6,
        conversions: r.metrics?.conversions,
        conversionValue: r.metrics?.conversionsValue,
      });
    }
    pageToken = data.nextPageToken ?? null;
  } while (pageToken);
  return rows;
}

/** Google's Merchant Center item id → the Shopify ids inside it.
 *
 * MEASURED on a live account (customer 7373491765, 30 days, read-only probe):
 * 3,232 of 3,771 distinct item ids are `shopify_<cc>_<productId>_<variantId>`
 * -- e.g. `shopify_us_8234567890123_45678901234567` -- and they carry
 * $65,667 of $68,396 product-grain spend (96%). Every one of the 833 product
 * ids parsed out of them matched `shopify_product_skus`: a 100% hit rate,
 * cleaner than Meta's comma-split string.
 *
 * The remaining 539 ids are bare 15-20 digit numbers carrying $2,729 (4%).
 * They are returned with BOTH ids null and keep their label, like Meta's
 * collection tile cards: money that could not be matched must not vanish.
 *
 * It is deliberately NOT guessed at from the title. Every sampled unmatched
 * title exists in SILO under up to eleven different product ids across as many
 * shop domains, so a title fallback would charge one shop's spend to another
 * shop's product -- silently, and in a number people act on. */
export function parseGoogleProductItemId(raw) {
  const text = String(raw ?? '').trim();
  const m = /^shopify_[A-Za-z]{2}_(\d+)_(\d+)$/.exec(text);
  if (m) return { productId: m[1], variantId: m[2] };
  return { productId: null, variantId: null };
}

/** Daily Google Ads spend at PRODUCT grain, from `shopping_performance_view`.
 *
 * THREE decisions, each measured before it was written:
 *
 * 1. A SEPARATE query, never a segment on the campaign one.
 *    `segments.product_item_id` on the `campaign` resource is REFUSED outright
 *    -- `PROHIBITED_SEGMENT_IN_SELECT_OR_WHERE_CLAUSE` -- so there is no
 *    cheaper shape to fold it into. It is a third call, exactly as Meta's is.
 * 2. It covers only part of the account, by construction. Of $194,609 of
 *    account spend, $68,396 (35%) carries a product: Shopping $41,636,
 *    Performance Max $23,015, Demand Gen $3,844. SEARCH's $93,424 returns
 *    nothing under this view and never will. So this can never replace the
 *    campaign-level KPI sync, and the two must not be added together.
 * 3. One query for the whole window, not a day at a time. 30 days is 14,510
 *    rows over 2 pages in 2.2s -- Google pages server-side and does not
 *    multiply rows per campaign the way Meta's breakdown does, so there is
 *    nothing to chunk.
 *
 * `segments.product_title` is requested because it is the only label an
 * unmatched item will ever have, and dropped on a refusal rather than losing
 * the whole query: a label is worth less than the spend it sits beside. */
export async function fetchGoogleProductLevelRows(env, connection, accessToken, window) {
  if (!env.GOOGLE_ADS_DEVELOPER_TOKEN) throw new Error('GOOGLE_ADS_DEVELOPER_TOKEN not set');
  if (!connection.google_customer_id) throw new Error('google_customer_id not configured on connection');

  const cid = String(connection.google_customer_id).replace(/-/g, '');
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN,
    'Content-Type': 'application/json',
  };
  if (connection.google_login_customer_id) {
    headers['login-customer-id'] = String(connection.google_login_customer_id).replace(/-/g, '');
  }

  const buildQuery = (withTitle) => `
    SELECT
      customer.id,
      campaign.id, campaign.name,
      segments.date, segments.product_item_id${withTitle ? ', segments.product_title' : ''},
      metrics.impressions, metrics.clicks, metrics.cost_micros,
      metrics.conversions, metrics.conversions_value
    FROM shopping_performance_view
    WHERE segments.date BETWEEN '${window.startDate}' AND '${window.endDate}'
  `;

  const run = async (withTitle) => {
    // Identity exactly as the ad_product_performance_daily row_hash covers it:
    // one row per campaign × item × day. Built per attempt, so a retry without
    // the title starts from nothing instead of merging two field sets.
    const collected = createDailyRowDeduper(
      (r) => [r.accountId, r.campaignId, r.productRef, r.day].join('|'),
      'Google Ads (product level)',
    );
    let pageToken = null;
    do {
      const body = { query: buildQuery(withTitle), ...(pageToken ? { pageToken } : {}) };
      const data = await fetchJsonOrThrow(
        `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers/${cid}/googleAds:search`,
        { method: 'POST', headers, body: JSON.stringify(body) },
        'Google Ads shopping performance',
      );
      for (const r of data.results ?? []) {
        const itemId = r.segments?.productItemId;
        if (!itemId) continue;
        const { productId, variantId } = parseGoogleProductItemId(itemId);
        collected.add({
          accountId: r.customer?.id ?? cid,
          day: r.segments?.date,
          campaignId: r.campaign?.id,
          campaignName: r.campaign?.name,
          productRef: String(itemId),
          productId,
          productVariantId: variantId,
          productLabel: r.segments?.productTitle ?? null,
          impressions: r.metrics?.impressions,
          clicks: r.metrics?.clicks,
          spend: Number(r.metrics?.costMicros ?? 0) / 1e6,
          conversions: r.metrics?.conversions,
          conversionValue: r.metrics?.conversionsValue,
        }, { inRange: String(r.segments?.date ?? '') >= window.startDate
          && String(r.segments?.date ?? '') <= window.endDate });
      }
      pageToken = data.nextPageToken ?? null;
    } while (pageToken);
    return collected.rows().filter((r) => r.productRef);
  };

  try {
    return await run(true);
  } catch (err) {
    // The title is optional; the spend is not. Retry once without it rather
    // than let one refused segment cost the whole product grain.
    console.warn('[warn] Google product titles refused, retrying without them:', err?.message || err);
    return await run(false);
  }
}

// ── Meta Ads ────────────────────────────────────────────────────────────────

// Meta's `actions` array mixes every event type an ad triggered (clicks,
// video views, add-to-carts, purchases, ...). omni_* covers on+offsite
// events (the convention already used for purchase); falls back to the bare
// event name for accounts where omni_* isn't populated.
function pickAction(actions, eventName) {
  return (actions ?? []).find((a) => a.action_type === `omni_${eventName}`)
    ?? (actions ?? []).find((a) => a.action_type === eventName);
}

/** Sum an actions[] entry across several possible action_type spellings.
 * Meta reports the same conceptual event under different names depending on
 * how the campaign was built -- a lead is `lead` on some campaigns and
 * `onsite_conversion.lead_grouped` on others -- and picking only one name
 * silently returns 0 for the campaigns using the other. Takes the largest
 * single match rather than summing, since the variants overlap and adding
 * them would double count. */
function pickActionAny(actions, names) {
  let best = null;
  for (const n of names) {
    const hit = pickAction(actions, n);
    const v = hit == null ? null : Number(hit.value);
    if (v != null && Number.isFinite(v) && (best == null || v > best)) best = v;
  }
  return best;
}

const LEAD_ACTION_TYPES = [
  'lead',
  'onsite_conversion.lead_grouped',
  'offsite_conversion.fb_pixel_lead',
  'onsite_web_lead',
  'leadgen_grouped',
];

/** Custom conversions and custom pixel events, which the named-event readers
 * above cannot see.
 *
 * Meta reports a custom conversion as `offsite_conversion.custom.<numeric id>`
 * and a custom pixel event as `offsite_conversion.fb_pixel_custom.<event>` --
 * names that are defined by the advertiser, created at will, and therefore
 * impossible to enumerate in code. pickAction() matches fixed names, so every
 * one of these has been read out of the response and dropped on the floor on
 * every run since the sync was written. This keeps them, verbatim, in
 * long format: one entry per action_type, with the matching action_values
 * entry when the conversion carries money.
 *
 * It takes what the request ALREADY returns. No new insights field is asked
 * for, which matters because Meta rejects an entire insights request on one
 * bad field name -- so this cannot take spend, purchases or ROAS down with it,
 * no matter what a future account's events are called.
 *
 * Deliberately not summed into `conversions`: a custom conversion overlaps
 * purchases (a sign-up and the purchase it leads to are both reported), and
 * adding them would inflate the number every report and every bot reads. */
const CUSTOM_ACTION_RE = /^(?:offsite|onsite)_conversion\.(?:custom|fb_pixel_custom)\./;

export function collectCustomConversions(row) {
  const actions = Array.isArray(row?.actions) ? row.actions : [];
  if (!actions.length) return [];
  const values = Array.isArray(row?.action_values) ? row.action_values : [];
  const out = [];
  const seen = new Set();
  for (const a of actions) {
    const type = String(a?.action_type ?? '');
    if (!CUSTOM_ACTION_RE.test(type)) continue;
    // Meta has been seen to repeat an action_type inside one row; the first
    // entry wins rather than summing, which would double count it.
    if (seen.has(type)) continue;
    seen.add(type);
    const count = Number(a?.value);
    const valueHit = values.find((v) => String(v?.action_type ?? '') === type);
    const amount = Number(valueHit?.value);
    // The id only exists for a custom CONVERSION; a custom pixel event is
    // named by its event name, and inventing an id for it would join it to
    // the wrong name row.
    const idMatch = /^(?:offsite|onsite)_conversion\.custom\.(\d+)$/.exec(type);
    out.push({
      actionType: type,
      customConversionId: idMatch ? idMatch[1] : null,
      conversions: Number.isFinite(count) ? count : 0,
      conversionValue: Number.isFinite(amount) ? amount : 0,
    });
  }
  return out;
}

/** Thruplays. Meta exposes these as their own top-level insights field
 * (`video_thruplay_watched_actions`), shaped like actions[]. Some campaigns
 * also surface a thruplay entry inside actions[], so fall back to that before
 * giving up -- but return null, never 0, when neither is present: a campaign
 * that does not report thruplays has not scored zero thruplays. */
function pickThruplays(row) {
  const field = row?.video_thruplay_watched_actions;
  if (Array.isArray(field) && field.length) {
    const total = field.reduce((n, a) => n + (Number(a.value) || 0), 0);
    if (Number.isFinite(total)) return total;
  }
  return pickActionAny(row?.actions, ['video_thruplay_watched', 'thruplay']);
}

/** Meta rejects an ENTIRE insights request if any requested field name is
 * invalid -- so adding a field is not a free action: get the name wrong and
 * the nightly marketing sync stops returning anything at all, not just the
 * new column. `video_thruplay_watched_actions` is documented, but it is not
 * verifiable from here, so callers request it behind a flag that the fetch
 * loop clears and retries without on a field-name rejection. Degrading to
 * "no thruplays" beats taking down spend and ROAS with it. */
function metaInsightFields(base, includeThruplays, includeReachFrequency = false) {
  let fields = base;
  if (includeReachFrequency) fields += ',reach,frequency';
  if (includeThruplays) fields += ',video_thruplay_watched_actions';
  return fields;
}

/** Reach and frequency, requested together because frequency IS
 * impressions / reach and one without the other cannot be recomputed.
 *
 * Both are core, long-standing insights fields, but they go behind the same
 * all-or-nothing guard as thruplays rather than being trusted: Meta rejects an
 * entire insights request on one unrecognised field name, so an account or an
 * API version that refuses them must cost the frequency column and nothing
 * else. The retry ladder drops thruplays first, then reach/frequency, so
 * whichever name Meta objects to is eventually gone and spend still lands.
 *
 * FREQUENCY IS A RATIO AND REACH IS UNIQUE PEOPLE. Neither can be summed
 * across days, campaigns or ads: the same person reached on Monday and Tuesday
 * is one person, not two, and averaging two days' frequency weights a day with
 * 10 impressions like a day with 10,000. Any roll-up recomputes frequency as
 * total impressions / reach of the widest row it has, and says so. Stored
 * null, never 0, when Meta does not report them -- an ad with no reach figure
 * has not reached nobody. */
function metaReach(row) {
  const n = Number(row?.reach);
  return Number.isFinite(n) ? Math.round(n) : null;
}
function metaFrequency(row) {
  const n = Number(row?.frequency);
  return Number.isFinite(n) ? n : null;
}

// ── One row per identity, per fetch ─────────────────────────────────────────
// Meta does NOT keep its insights rows inside the time_range it was asked for.
// An account whose timezone observes DST gets an EXTRA TRAILING DAY on any
// window whose `until` is the spring-forward day: that local day is 23 hours
// long, so Meta's 24-hour step walks past local midnight and emits the next
// day as well. Measured live on act_290068470557765 (America/Los_Angeles) on
// 2026-11-17: `since=2026-03-08&until=2026-03-08` returned BOTH 2026-03-08 and
// 2026-03-09, at campaign level and at ad level, and the 7-day chunk
// 2026-03-02..2026-03-08 returned eight extra 2026-03-09 campaign rows.
//
// Because the fetchers walk a long window in chunks, the next chunk
// (2026-03-09..) returns that same day again, so one in-memory batch carries
// two rows for the same campaign/ad and day -- the same row_hash twice. Postgres
// refuses that outright: "ON CONFLICT DO UPDATE command cannot affect row a
// second time", which failed Süti's first 365-day import three times on
// 2026-11-17 and cost 227 days of history (2026-03-05..2026-10-17).
//
// The two copies measured identical on every metric (impressions, clicks,
// spend and the whole actions array), which is what you would expect of one
// day read twice. They are collapsed rather than dropped, and the copy kept is
// the one from the chunk whose range CONTAINS the day -- the request that
// meant to ask for it -- falling back to the last copy seen so the result is
// deterministic either way. A collapse where the two copies DISAGREE is the
// case this must never hide, so it is counted and warned about by itself.
export function createDailyRowDeduper(keyOf, label) {
  const byKey = new Map();
  let duplicates = 0;
  let conflicting = 0;
  return {
    add(row, { inRange = true } = {}) {
      const key = keyOf(row);
      const prev = byKey.get(key);
      if (prev === undefined) {
        byKey.set(key, { row, inRange });
        return;
      }
      duplicates += 1;
      if (JSON.stringify(prev.row) !== JSON.stringify(row)) conflicting += 1;
      // In-range wins; between two of the same kind, the last one seen wins.
      if (inRange || !prev.inRange) byKey.set(key, { row, inRange });
    },
    rows() {
      if (duplicates) {
        console.warn(
          `[warn] ${label}: collapsed ${duplicates} duplicate row(s) on the same identity`
          + (conflicting
            ? ` -- ${conflicting} of them reported DIFFERENT metrics; kept the copy from the window that contains the day`
            : ' (identical metrics on every copy)'),
        );
      }
      return [...byKey.values()].map((v) => v.row);
    },
    stats() { return { duplicates, conflicting }; },
  };
}

/** Last line before an upsert: at most one row per conflict key, whatever
 * built the batch. The fetchers above already collapse on row IDENTITY, so
 * this normally changes nothing; it exists so that a future duplicate source
 * costs a warning and the LAST row of each key, never the whole write. */
export function dedupeOnConflictKey(rows, key, label) {
  const byKey = new Map();
  let dropped = 0;
  for (const row of rows) {
    if (byKey.has(row[key])) dropped += 1;
    byKey.set(row[key], row);
  }
  if (!dropped) return rows;
  console.warn(`[warn] ${label}: ${dropped} row(s) shared a ${key}; kept the last of each (one upsert cannot touch a row twice)`);
  return [...byKey.values()];
}

/** Does this Meta error look like the API rejecting a field NAME, rather than
 * a transient failure worth retrying as-is? Matching the message is ugly, but
 * Meta returns the same generic code (100) for several unrelated problems, so
 * the message is the only thing that distinguishes them. */
function isMetaUnknownFieldError(err) {
  const m = String(err?.message || err || '');
  return /(\(#100\)|param.*fields|Unsupported get request|Tried accessing nonexisting field|Syntax error)/i.test(m)
    && /field|fields/i.test(m);
}

/** Campaign-level daily Meta insights for the standard nightly sync. Chunked
 * into short windows internally for the same reason as fetchMetaAdLevelRows
 * below: a wide time_increment=1 window trips Meta's "reduce the amount of
 * data" error (code 1 / subcode 99) once the account has enough campaigns --
 * hit live on the plain 30-day default window starting 2026-08-11. */
export async function fetchMetaAdsRows(connection, window, { chunkDays = 7, signal } = {}) {
  const token = connection.access_token;
  if (!token) throw new Error('No access token stored on connection');
  if (!connection.meta_ad_account_id) throw new Error('meta_ad_account_id not configured on connection');

  const acct = String(connection.meta_ad_account_id);
  // Identity exactly as kpiRow() hashes it (company and platform are constant
  // across one fetch), so a collapse here is a collapse of one row_hash.
  const collected = createDailyRowDeduper(
    (r) => [r.accountId, r.campaignId ?? r.campaignName, r.day].join('|'),
    'Meta insights (campaign level)',
  );
  const endAll = new Date(`${window.endDate}T00:00:00Z`);
  // Cleared for the rest of the run the first time Meta rejects the field.
  let withThruplays = true;
  // Dropped independently of thruplays: whichever name Meta refuses, the other
  // metric survives.
  let withReachFrequency = true;

  for (let s = new Date(`${window.startDate}T00:00:00Z`); s <= endAll;) {
    const e = new Date(Math.min(s.getTime() + (chunkDays - 1) * 86400000, endAll.getTime()));
    const since = isoDateOnly(s);
    const until = isoDateOnly(e);
    const buildUrl = () => `https://graph.facebook.com/${META_API_VERSION}/${acct}/insights?` + new URLSearchParams({
      level: 'campaign',
      time_increment: '1',
      time_range: JSON.stringify({ since, until }),
      fields: metaInsightFields(
        'account_id,account_name,campaign_id,campaign_name,impressions,clicks,spend,actions,action_values',
        withThruplays, withReachFrequency,
      ),
      limit: '500',
      access_token: token,
    }).toString();
    let url = buildUrl();

    while (url) {
      let data;
      try {
        data = await fetchMetaJsonOrThrow(url, { signal }, 'Meta insights');
      } catch (err) {
        // Drop the optional field and retry once. Losing thruplays costs a
        // column; losing the request costs spend and ROAS with it.
        if (withThruplays && isMetaUnknownFieldError(err)) {
          console.warn('[warn] Meta rejected video_thruplay_watched_actions, retrying without it:', err.message);
          withThruplays = false;
          url = buildUrl();
          continue;
        }
        if (withReachFrequency && isMetaUnknownFieldError(err)) {
          console.warn('[warn] Meta rejected reach/frequency, retrying without them:', err.message);
          withReachFrequency = false;
          url = buildUrl();
          continue;
        }
        throw err;
      }
      for (const r of data.data ?? []) {
        // "Conversions" for a store = purchases — the bottom of the funnel;
        // view_content/add_to_cart/initiate_checkout are the stages above it.
        const purchases = pickAction(r.actions, 'purchase');
        const purchaseValue = pickAction(r.action_values, 'purchase');
        collected.add({
          accountId: r.account_id,
          accountName: r.account_name,
          day: r.date_start,
          campaignId: r.campaign_id,
          campaignName: r.campaign_name,
          impressions: r.impressions,
          clicks: r.clicks,
          spend: r.spend,
          conversions: purchases?.value ?? 0,
          conversionValue: purchaseValue?.value ?? 0,
          viewContent: pickAction(r.actions, 'view_content')?.value ?? 0,
          addToCart: pickAction(r.actions, 'add_to_cart')?.value ?? 0,
          initiateCheckout: pickAction(r.actions, 'initiate_checkout')?.value ?? 0,
          // null, not 0 -- a campaign that does not report the metric has not
          // scored zero on it.
          thruplays: pickThruplays(r),
          leads: pickActionAny(r.actions, LEAD_ACTION_TYPES),
          reach: metaReach(r),
          frequency: metaFrequency(r),
          // Rides along on the response already fetched. Consumers that do
          // not know about it ignore the key; marketing_kpis_daily has no
          // column for it and never sees it.
          customConversions: collectCustomConversions(r),
        }, { inRange: r.date_start >= since && r.date_start <= until });
      }
      url = data.paging?.next ?? null;
    }
    s = new Date(e.getTime() + 86400000);
  }
  return collected.rows();
}

/** Ad-level Meta insights (level=ad) for the creative report. Chunked into
 * short windows internally: ad-grain requests are much bigger than campaign
 * grain (many ads per campaign) and even a 3-day window still tripped Meta's
 * "reduce the amount of data" error live on 2026-08-14 (chunkDays=7 failed
 * 2026-08-11 through 08-13 before that). Day-by-day is the smallest window
 * the API supports, so this is the floor short of dropping fields/date
 * granularity — if this still trips the error, the retry-with-backoff in
 * fetchMetaJsonOrThrow is the remaining backstop, not a smaller chunk. */
export async function fetchMetaAdLevelRows(connection, window, { chunkDays = 1 } = {}) {
  const token = connection.access_token;
  if (!token) throw new Error('No access token stored on connection');
  if (!connection.meta_ad_account_id) throw new Error('meta_ad_account_id not configured on connection');

  const acct = String(connection.meta_ad_account_id);
  // Identity exactly as the meta_ad_performance_daily row_hash covers it.
  const collected = createDailyRowDeduper(
    (r) => [r.accountId, r.adId, r.day].join('|'),
    'Meta insights (ad level)',
  );
  const endAll = new Date(`${window.endDate}T00:00:00Z`);
  // Ad level now DOES request thruplays. The old comment here said it
  // deliberately did not, because the table had no column and the creative
  // card was purchase-only -- both stopped being true when the card grew a
  // Thruplays/Subscribers/Followers split, which cannot judge a video buy on
  // a metric nobody fetched. Leads need no new field at all: they come out of
  // the `actions` array this request already asks for.
  //
  // Same guard as campaign level: Meta rejects the ENTIRE insights request on
  // one bad field name, so this is dropped and retried once rather than taking
  // ad-level spend down with it.
  let withThruplays = true;
  let withReachFrequency = true;

  for (let s = new Date(`${window.startDate}T00:00:00Z`); s <= endAll;) {
    const e = new Date(Math.min(s.getTime() + (chunkDays - 1) * 86400000, endAll.getTime()));
    const since = isoDateOnly(s);
    const until = isoDateOnly(e);
    const buildUrl = () => `https://graph.facebook.com/${META_API_VERSION}/${acct}/insights?` + new URLSearchParams({
      level: 'ad',
      time_increment: '1',
      time_range: JSON.stringify({ since, until }),
      fields: metaInsightFields(
        'account_id,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,impressions,clicks,spend,actions,action_values',
        withThruplays, withReachFrequency,
      ),
      limit: '500',
      access_token: token,
    }).toString();
    let url = buildUrl();
    while (url) {
      let data;
      try {
        data = await fetchMetaJsonOrThrow(url, {}, 'Meta ad-level insights');
      } catch (err) {
        if (withThruplays && isMetaUnknownFieldError(err)) {
          console.warn('[warn] Meta rejected video_thruplay_watched_actions at ad level, retrying without it:', err.message);
          withThruplays = false;
          url = buildUrl();
          continue;
        }
        if (withReachFrequency && isMetaUnknownFieldError(err)) {
          console.warn('[warn] Meta rejected reach/frequency at ad level, retrying without them:', err.message);
          withReachFrequency = false;
          url = buildUrl();
          continue;
        }
        throw err;
      }
      for (const r of data.data ?? []) {
        const purchases = pickAction(r.actions, 'purchase');
        const purchaseValue = pickAction(r.action_values, 'purchase');
        collected.add({
          accountId: r.account_id,
          day: r.date_start,
          campaignId: r.campaign_id, campaignName: r.campaign_name,
          adsetId: r.adset_id, adsetName: r.adset_name,
          adId: r.ad_id, adName: r.ad_name,
          impressions: r.impressions, clicks: r.clicks, spend: r.spend,
          conversions: purchases?.value ?? 0,
          conversionValue: purchaseValue?.value ?? 0,
          viewContent: pickAction(r.actions, 'view_content')?.value ?? 0,
          addToCart: pickAction(r.actions, 'add_to_cart')?.value ?? 0,
          initiateCheckout: pickAction(r.actions, 'initiate_checkout')?.value ?? 0,
          // null, never 0, exactly as at campaign level: an ad that does not
          // report the metric has not scored zero on it, and 0 would make a
          // video ad look like it failed at the thing it was bought for.
          thruplays: pickThruplays(r),
          leads: pickActionAny(r.actions, LEAD_ACTION_TYPES),
          reach: metaReach(r),
          frequency: metaFrequency(r),
          customConversions: collectCustomConversions(r),
        }, { inRange: r.date_start >= since && r.date_start <= until });
      }
      url = data.paging?.next ?? null;
    }
    s = new Date(e.getTime() + 86400000);
  }
  return collected.rows();
}

/** Meta's product_id, split.
 *
 * Meta returns ONE string: "<shopify variant id>, <product title>" -- e.g.
 * "12418843213894, Hercules". Measured on a live account 2026-12-21, 118 of
 * 120 sampled ids were a Shopify variant id that joined straight to
 * shopify_product_skus, so nothing has to read the catalogue feed (which this
 * app is not approved to read anyway).
 *
 * The rest are COLLECTION ads' tile cards, whose id is a hex digest or a short
 * alphanumeric like "83bfFLHSS61". Those get variantId null and keep their
 * label: under 1% of spend, but money that must not vanish because it could
 * not be matched.
 *
 * Only a run of digits counts as a variant id. A title containing a comma is
 * safe, because the split is on the FIRST comma alone. */
export function parseMetaProductId(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { variantId: null, label: null };
  const comma = text.indexOf(',');
  const head = (comma === -1 ? text : text.slice(0, comma)).trim();
  const label = comma === -1 ? null : text.slice(comma + 1).trim() || null;
  return { variantId: /^\d+$/.test(head) ? head : null, label };
}

/** Write product-grain rows for ANY platform into ad_product_performance_daily.
 *
 * One mapping, one row_hash shape, one table -- which is the whole reason that
 * table has a `platform` column instead of one table per platform. Meta and
 * Google differ only in what their fetcher could parse out of the platform's
 * own product id: Google supplies both Shopify ids, Meta only the variant, and
 * an unmatched feed item supplies neither.
 *
 * The caller wraps this FAIL-SOFT. It is a side-write on top of a sync whose
 * spend has already landed, and an account that runs no shopping ads at all is
 * normal, not an error.
 *
 * `sourceKey` is the platform's `PLATFORM_SOURCES` value, so a row still says
 * which API it came from; `platform` is the key itself, which is what the
 * table, the view and the report group by. */
export async function writeAdProductRows(supabase, connection, platform, rawRows, {
  syncedAt, batchId, source,
} = {}) {
  const num = (v) => Number(String(v ?? '').replace(/[,$\s]/g, '')) || 0;
  const rows = (rawRows ?? [])
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.day ?? '')) && r.productRef)
    .map((r) => ({
      company_entity_id: connection.company_entity_id,
      connection_id: connection.id,
      platform,
      account_id: r.accountId != null ? String(r.accountId) : null,
      day_date: r.day,
      campaign_id: r.campaignId != null ? String(r.campaignId) : null,
      campaign_name: r.campaignName ?? null,
      product_ref: String(r.productRef),
      product_id: r.productId ?? null,
      product_variant_id: r.productVariantId ?? null,
      product_label: r.productLabel ?? null,
      impressions: Math.round(num(r.impressions)),
      clicks: Math.round(num(r.clicks)),
      spend: num(r.spend),
      conversions: num(r.conversions),
      conversion_value: num(r.conversionValue),
      // Identity only, like every other table here -- a platform's restated
      // numbers upsert in place. Keyed on product_ref, NOT the parsed ids:
      // two unmatched feed items in one campaign on one day are two rows, and
      // both are real money.
      row_hash: hashRow([
        connection.company_entity_id, `${platform}_product`,
        r.accountId, r.campaignId, r.productRef, r.day,
      ]),
      source: source ?? PLATFORM_SOURCES[platform] ?? platform,
      synced_at: syncedAt,
      sync_batch_id: batchId || null,
    }));
  return upsertInChunks(
    supabase, 'ad_product_performance_daily',
    dedupeOnConflictKey(rows, 'row_hash', 'ad_product_performance_daily'),
    'row_hash',
  );
}

/** Campaign-level daily Meta insights broken down by product
 * (breakdowns=product_id), for catalog / PLA ads.
 *
 * THREE decisions worth keeping:
 *
 * 1. A SEPARATE request, never a parameter on the ad-level one. Only ads tied
 *    to a product catalog return anything under this breakdown -- 58% of one
 *    real account's spend, measured. Folding it in would silently undercount
 *    the other 42%.
 * 2. CAMPAIGN grain, not ad grain. Both were measured on the same day and tie
 *    out to the cent; campaign grain is under half the rows (1,469 vs 3,334 a
 *    day), and "which campaigns push this product" is the question being
 *    asked.
 * 3. `actions` is NOT requested. Under this breakdown Meta answered a request
 *    carrying it with "Service temporarily unavailable" -- a 400, repeatably,
 *    while the same request without it returned 3,196 rows. `action_values`
 *    (the purchase value) is fine and is what the product report shows.
 *
 * Day-by-day like the ad-level fetcher, for the same reason: it is the
 * smallest window the API supports, and this breakdown multiplies rows per
 * campaign by the products in it. */
export async function fetchMetaProductLevelRows(connection, window, { chunkDays = 1 } = {}) {
  const token = connection.access_token;
  if (!token) throw new Error('No access token stored on connection');
  if (!connection.meta_ad_account_id) throw new Error('meta_ad_account_id not configured on connection');

  const acct = String(connection.meta_ad_account_id);
  // Identity exactly as the meta_product_performance_daily row_hash covers it.
  const collected = createDailyRowDeduper(
    (r) => [r.accountId, r.campaignId, r.productRef, r.day].join('|'),
    'Meta insights (product level)',
  );
  const endAll = new Date(`${window.endDate}T00:00:00Z`);

  for (let s = new Date(`${window.startDate}T00:00:00Z`); s <= endAll;) {
    const e = new Date(Math.min(s.getTime() + (chunkDays - 1) * 86400000, endAll.getTime()));
    const since = isoDateOnly(s);
    const until = isoDateOnly(e);
    let url = `https://graph.facebook.com/${META_API_VERSION}/${acct}/insights?` + new URLSearchParams({
      level: 'campaign',
      breakdowns: 'product_id',
      time_increment: '1',
      time_range: JSON.stringify({ since, until }),
      fields: 'account_id,campaign_id,campaign_name,impressions,clicks,spend,action_values',
      // 500 is what this breakdown answers at without `actions`; it was 200
      // only while that field was still in the list. At ~1,500 product rows a
      // day this is three requests a day rather than eight.
      limit: '500',
      access_token: token,
    }).toString();
    while (url) {
      const data = await fetchMetaJsonOrThrow(url, {}, 'Meta product-level insights');
      for (const r of data.data ?? []) {
        const { variantId, label } = parseMetaProductId(r.product_id);
        const purchaseValue = pickAction(r.action_values, 'purchase');
        collected.add({
          accountId: r.account_id,
          day: r.date_start,
          campaignId: r.campaign_id, campaignName: r.campaign_name,
          productRef: String(r.product_id ?? ''),
          productVariantId: variantId,
          productLabel: label,
          impressions: r.impressions, clicks: r.clicks, spend: r.spend,
          // Purchases themselves ride in `actions`, which this request cannot
          // ask for (see 3 above), so conversions stay 0 here and the value is
          // what Meta claims the ad earned for this product.
          conversions: 0,
          conversionValue: purchaseValue?.value ?? 0,
        }, { inRange: r.date_start >= since && r.date_start <= until });
      }
      url = data.paging?.next ?? null;
    }
    s = new Date(e.getTime() + 86400000);
  }
  return collected.rows().filter((r) => r.productRef);
}

/** The optional creative fields, as an ACTIVE SET that loses exactly what Meta
 * refuses -- not a fixed ladder.
 *
 * Two versions of this were wrong, in the same way, and the second claimed to
 * fix the first.
 *
 *   v1 requested all of these as ONE tier with an all-or-nothing downgrade.
 *   Production: `0/126 resolved (none) — link fields REFUSED`. One unacceptable
 *   field cost every other, including asset_feed_spec -- which measurement
 *   later showed supplies EVERY resolved destination on this account.
 *
 *   v2 replaced that with a fixed six-step ladder that always dropped
 *   asset_feed_spec first. It parsed the field Meta named and used it ONLY for
 *   logging. So if the account accepts asset_feed_spec and refuses object_url:
 *   step 1 drops asset_feed_spec and retries the same bad field, step 2 finally
 *   drops object_url -- and a Dynamic Creative ad whose only destination is
 *   asset_feed_spec.link_urls now stores null against a field Meta was happy to
 *   serve. Exactly the "one bad field costs another" the change said it removed.
 *
 * So: Meta names the field in its error, and that is the field that goes. The
 * ordered list below is the fallback for a refusal that names NOTHING, and only
 * then.
 *
 * MEASURED ON THE LIVE ACCOUNT, 2026-09-16, and it inverted the guess this file
 * used to encode. The run log:
 *
 *   [warn] Meta refused creative field effective_object_url per item
 *   [meta] creative links: 82/126 resolved (asset_feed=82)
 *          [asked: object_url,url_tags,asset_feed_spec, refused: effective_object_url]
 *
 *   - effective_object_url is REFUSED by this account as an unknown field, so
 *     it can never resolve anything. It is no longer requested at all. It was
 *     described here as "the only source a page-post ad has"; that was wrong.
 *     All 82 resolved ads ARE object_type SHARE and every one came from
 *     asset_feed_spec. To reinstate it (a different account, a later API
 *     version) add it back to CREATIVE_OPTIONAL_FIELDS, CREATIVE_DROP_ORDER
 *     and resolveCreativeLink's candidate list.
 *   - asset_feed_spec supplies 100% of resolved links. It used to be dropped
 *     FIRST as "the riskiest"; on an unnamed refusal that would have discarded
 *     every destination this account has.
 *
 * The drop order is therefore least-costly-to-lose first: url_tags is UTM
 * metadata, object_url is a destination candidate that currently resolves
 * nothing, asset_feed_spec is everything. */
/* The page-post read. NARROW is what shipped and what has always worked;
 * WIDE adds the attachment carrying a catalog ad's real destination. The
 * request tries WIDE and falls back to NARROW for the rest of the run on any
 * refusal -- see the post pass in fetchMetaAdCreatives for why that direction
 * matters. */
const POST_FIELDS_NARROW = 'message';
const POST_FIELDS_WIDE = 'message,attachments{unshimmed_url}';

/* preview_shareable_link is an AD field, not a creative one -- Meta's
 * shareable fb.me link to the ad as it actually runs, readable by anyone with
 * the link and no Ads Manager login. It rides the same refusal handling as the
 * creative fields (a refused field is dropped and the run goes on), and it is
 * dropped FIRST on an unnamed refusal: losing it costs only itself, while the
 * fields after it are what every destination comes from.
 *
 * MEASURED 2026-09-23 with meta-creative-probe.mjs on the live account: 10 of
 * 10 ads returned one -- PHOTO, VIDEO, SHARE, PAGE, POST_DELETED, from 2018 to
 * this week -- and the account refused nothing. */
const AD_LEVEL_OPTIONAL_FIELDS = ['preview_shareable_link'];
const CREATIVE_OPTIONAL_FIELDS = ['preview_shareable_link', 'object_url', 'url_tags', 'asset_feed_spec'];
const CREATIVE_DROP_ORDER = ['preview_shareable_link', 'url_tags', 'object_url', 'asset_feed_spec'];
/** Fields whose Graph selection is not just the field name. */
const CREATIVE_FIELD_SELECTION = { asset_feed_spec: 'asset_feed_spec{link_urls}' };
/** A refusal can name the SUBfield; map it back to the field that carries it. */
const CREATIVE_FIELD_ALIASES = { link_urls: 'asset_feed_spec' };

function metaCreativeFields(active) {
  const optional = CREATIVE_OPTIONAL_FIELDS
    .filter((f) => active.has(f) && !AD_LEVEL_OPTIONAL_FIELDS.includes(f))
    .map((f) => CREATIVE_FIELD_SELECTION[f] || f);
  const adLevel = AD_LEVEL_OPTIONAL_FIELDS.filter((f) => active.has(f));
  const sub = 'id,thumbnail_url,body,title,object_type,'
    + 'effective_object_story_id,object_story_spec'
    + (optional.length ? `,${optional.join(',')}` : '');
  return encodeURIComponent(
    `id,name,effective_status,campaign_id,adset_id${adLevel.length ? `,${adLevel.join(',')}` : ''},creative{${sub}}`);
}

/** The optional field a refusal message names, or null.
 *
 * Normalised, because Meta writes it as it was SENT: a nested selection comes
 * back as `asset_feed_spec{link_urls}` or as the bare subfield. Anything that
 * does not resolve to one of our optional fields returns null, which is the
 * signal to fall back to CREATIVE_DROP_ORDER rather than to guess. */
function normalizeRefusedField(named) {
  if (!named) return null;
  const k = String(named).trim().toLowerCase().replace(/[{(].*$/, '').trim();
  if (CREATIVE_FIELD_ALIASES[k]) return CREATIVE_FIELD_ALIASES[k];
  return CREATIVE_OPTIONAL_FIELDS.includes(k) ? k : null;
}

/** Remove the named field; fall back to the riskiest remaining one only when
 * the refusal named nothing we recognise. Returns what was dropped, or null
 * when there is nothing left to drop. */
function dropRefusedField(active, named) {
  const key = normalizeRefusedField(named);
  if (key && active.has(key)) { active.delete(key); return key; }
  const next = CREATIVE_DROP_ORDER.find((f) => active.has(f));
  if (next) { active.delete(next); return next; }
  return null;
}

/** True when a batch response carries a per-item error that names a field.
 *
 * Deliberately not "any item failed": a single deleted ad or a permission
 * error on one creative is normal and must not narrow the field set for
 * the whole run. An unknown-field error is deterministic across every item,
 * so seeing one is enough to conclude a field is not accepted. */
function metaBatchRejectedFields(data) {
  if (!Array.isArray(data)) return false;
  return data.some((item) => {
    if (!item || item.code === 200) return false;
    let msg = item.body || '';
    try { msg = JSON.parse(item.body)?.error?.message || msg; } catch { /* keep raw */ }
    return isMetaUnknownFieldError(new Error(String(msg)));
  });
}

/** Every item in a batch failed. For the POST read this is the refusal signal
 * rather than the error text -- see the post pass for why the wording cannot
 * be trusted there. An empty batch is not a failure. */
function allItemsFailed(data) {
  return Array.isArray(data) && data.length > 0
    && data.every((item) => !item || item.code !== 200);
}

/** Every item in a batch failed, and every failure is a PERMISSION refusal
 * (code 10, 190 or 200-299, or the message says so) rather than a missing ad.
 *
 * The case metaBatchRejectedFields() cannot see: a token allowed to read the
 * ad but not one of its fields answers per item with a permission error, not
 * an unknown-field one, so nothing is narrowed and the parse loop skips every
 * item -- names, copy, destinations and previews all stop refreshing behind a
 * clean log line. A batch of deleted ads (404 / "does not exist") is ordinary
 * and is deliberately not matched. */
function allItemsPermissionDenied(data) {
  if (!allItemsFailed(data)) return false;
  return data.every((item) => {
    if (!item) return false;
    let err = null;
    try { err = JSON.parse(item.body)?.error || null; } catch { /* unparseable */ }
    const code = Number(err?.code);
    const msg = String(err?.message || item.body || '');
    return code === 10 || code === 190 || (code >= 200 && code < 300)
      || /permission/i.test(msg);
  });
}

/** The field name out of a Meta error message, for dropping and for the log. */
function metaFieldNameFromMessage(msg) {
  const named = /nonexisting field \(([^)]+)\)|field ([\w{}]+)/i.exec(String(msg || ''));
  return named ? (named[1] || named[2]) : null;
}

/** The field name Meta named in a per-item error.
 *
 * Without it a refusal says only that SOMETHING was refused, and the next
 * person re-guesses which -- which is how a three-field tier shipped with its
 * failing member never identified. */
function metaRejectedFieldName(data) {
  if (!Array.isArray(data)) return null;
  for (const item of data) {
    if (!item || item.code === 200) continue;
    let msg = item.body || '';
    try { msg = JSON.parse(item.body)?.error?.message || msg; } catch { /* keep raw */ }
    const named = metaFieldNameFromMessage(msg);
    if (named) return named;
  }
  return null;
}

/** Where an ad's destination URL comes from, most specific first.
 *
 * Order is the whole design. link_data/video_data hold the destination the
 * ADVERTISER typed on this ad, so they win wherever they exist. asset_feed_spec
 * (Dynamic Creative) and object_url come after, being the creative's resolved
 * destination rather than one typed on the ad.
 *
 * The source is recorded because a resolved destination is not automatically a
 * landing page: on a page-post ad Meta can resolve one to the POST. Measured
 * 2026-09-16, none did -- all 82 were baseballism.com -- but "none did on this
 * run" is not "none can", so every reader still shows the HOST. A facebook.com
 * host visible on screen is the reader finding that out; a bare
 * "/collections/new" that was never on the site is not.
 *
 * Every entry returns a string or null. The first non-null wins, and its key
 * is stored as link_url_source. */
/** A stored destination, or null. ONE definition, used by both the creative
 * and the page-post path, so the two cannot drift apart.
 *
 * Only http(s) and no whitespace -- the same single gate v3 puts between a
 * stored value and an href. A destination that is not a web URL (an app deep
 * link, a messenger thread) is not a landing page, and storing it would put a
 * value in front of a reader the UI must then refuse to render anyway.
 *
 * It also rejects Facebook's LINK SHIM. A post attachment's `url`/`target.url`
 * are `https://l.facebook.com/l.php?u=<escaped real url>&h=<hmac>` -- valid
 * https, so the gate above passes them happily, and storing one would put
 * facebook.com in link_url for an ad that goes to baseballism.com. The post
 * path reads `unshimmed_url` for exactly this reason; this is the backstop
 * for the day a post returns no unshimmed_url and someone reaches for the
 * neighbouring field. Caught by the probe, not in review. */
function usableDestination(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  if (!/^https?:\/\/[^\s<>"']+$/i.test(v)) return null;
  if (/^https?:\/\/(?:[a-z0-9-]+\.)*(?:l|lm)\.facebook\.com\//i.test(v)) return null;
  return v;
}

/** Meta's shareable preview link, or null. Same http(s)/no-whitespace gate as
 * a destination -- it is put in an href -- but NOT the shim rejection: a
 * preview is a facebook link by definition (fb.me), and that is the point. */
function usablePreview(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return /^https?:\/\/[^\s<>"']+$/i.test(v) ? v : null;
}

function resolveCreativeLink(creative) {
  const spec = creative?.object_story_spec || {};
  const ctaLink = (d) => d?.call_to_action?.value?.link ?? null;
  const firstCard = (spec.link_data?.child_attachments || [])
    .find((c) => c && typeof c.link === 'string' && c.link.trim());
  // A CATALOG / Dynamic Product Ad puts its destination in template_data, not
  // link_data. Measured by the probe on 2026-09-17 over the 14 highest-spend
  // unresolved ads: 10 of 14 carried object_story_spec.template_data.link,
  // every one a real baseballism.com collection or the site root, and 2 of
  // those also carried per-card child_attachments. This is the field whose
  // absence left $2,346,434 of SHARE spend with no destination -- the ads
  // were never refused and were never destination-less, the resolver was
  // looking only at link_data/video_data/photo_data.
  const firstTemplateCard = (spec.template_data?.child_attachments || [])
    .find((c) => c && typeof c.link === 'string' && c.link.trim());
  const feedUrl = (creative?.asset_feed_spec?.link_urls || [])
    .find((u) => u && typeof u.website_url === 'string' && u.website_url.trim());
  const candidates = [
    ['link_data', spec.link_data?.link],
    // Ranked with link_data, not after it: for a catalog ad this IS the
    // advertiser's own link. A creative carries one or the other, never both
    // (measured: every template_data ad had no link_data), so the order
    // between these two is not load-bearing -- it is written this way so a
    // creative that somehow had both would still prefer the typed link.
    ['template_data', spec.template_data?.link],
    ['video_cta', ctaLink(spec.video_data)],
    ['link_data_cta', ctaLink(spec.link_data)],
    // Below the parent link, matching carousel_card's existing rank: a card
    // is one tile's destination, the parent link is the ad's.
    ['carousel_card', firstCard?.link],
    ['template_card', firstTemplateCard?.link],
    ['photo_cta', ctaLink(spec.photo_data)],
    ['asset_feed', feedUrl?.website_url],
    // effective_object_url is deliberately absent: this account refuses it as
    // an unknown field, so it is not requested and could never arrive. Reading
    // a field nothing asks for is dead code that reads like coverage -- and
    // this one read like the page-post ads' lifeline while supplying nothing.
    ['object_url', creative?.object_url],
  ];
  for (const [source, raw] of candidates) {
    const v = usableDestination(raw);
    if (!v) continue;
    return { url: v, source };
  }
  return { url: null, source: null };
}

/** Creative metadata (thumbnail, copy, format, status) for a specific set of
 * ad ids — the ads that actually have performance rows in the window. The
 * account-wide /ads listing spans the account's ENTIRE ad history and trips
 * Meta's request-size limits (observed live), and the lighter ?ids= syntax is
 * deprecated, so this uses the Graph batch API: 50 GETs per POST.
 *
 * COPY COMES FROM THREE PLACES, and creative.body alone misses most of it.
 * Measured over ads that spent since 2026-06-01:
 *
 *   VIDEO    39 ads, $127,185 spend -- 39 of 39 have creative.body
 *   PHOTO     1 ad                  --  1 of 1
 *   SHARE   271 ads, $1,630,566     -- only 32 of 271. $1,159,168 of spend
 *                                      with no readable copy.
 *
 * A SHARE creative is an ad pointing at an EXISTING PAGE POST rather than
 * carrying its own creative, so creative.body is legitimately empty -- the
 * words live on the post. (This is not the Dynamic-Creative/asset_feed_spec
 * case an earlier comment here guessed at: 100% coverage on VIDEO and PHOTO is
 * not what dynamic-creative fragmentation looks like.)
 *
 * So we ask for object_story_spec too -- which carries the message inline for
 * ads built in place -- and effective_object_story_id, which is the handle for
 * the SHARE case. Posts are then fetched in one extra batch and matched back.
 * bodySource records which path produced the text, so a future reader can see
 * whether the post lookup is earning its request rather than guessing again. */
export async function fetchMetaAdCreatives(connection, adIds) {
  const token = connection.access_token;
  if (!token) throw new Error('No access token stored on connection');
  const ids = [...new Set((adIds || []).map(String))];
  const out = [];
  // ad ids still needing copy, keyed by the post that holds it
  const needPost = new Map();
  // The optional fields still being asked for. It only ever SHRINKS, and it
  // shrinks by exactly what Meta refuses, so an accepted field is never lost
  // to a neighbour's rejection. Recorded, with what was dropped, so the caller
  // can say "no links because field X was refused" rather than "no links
  // because the ads have none" -- two states that produce an identical table
  // of nulls.
  const activeFields = new Set(CREATIVE_OPTIONAL_FIELDS);
  const refusedFields = [];

  const postBatch = async (slice, active) => {
    const fields = metaCreativeFields(active);
    const batch = slice.map((id) => ({
      method: 'GET', relative_url: `${META_API_VERSION}/${id}?fields=${fields}`,
    }));
    return fetchMetaJsonOrThrow(`https://graph.facebook.com/${META_API_VERSION}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: token, batch: JSON.stringify(batch) }).toString(),
    }, 'Meta ads batch');
  };

  for (let i = 0; i < ids.length; i += 50) {
    const slice = ids.slice(i, i + 50);
    let data;
    // Drop exactly what Meta refuses, then retry. The loop terminates because
    // every iteration removes one field from a finite set and stops when there
    // is nothing left to remove.
    for (;;) {
      try {
        data = await postBatch(slice, activeFields);
      } catch (err) {
        // The outer POST throwing on a field name is the less likely of the
        // two failure modes (batch normally reports per item) but it is the
        // one that would take the whole creative sync down, copy included.
        if (!activeFields.size || !isMetaUnknownFieldError(err)) throw err;
        const dropped = dropRefusedField(activeFields, metaFieldNameFromMessage(err.message));
        if (!dropped) throw err;
        refusedFields.push(dropped);
        console.warn(`[warn] Meta refused creative field ${dropped}, retrying without it:`, err.message);
        continue;
      }
      // The mode that matters: 200 outside, every item failed inside. The
      // parse loop below skips a non-200 item silently, so without this the
      // run writes a full set of creative rows with no copy and no links and
      // warns about nothing.
      if (activeFields.size && metaBatchRejectedFields(data)) {
        const named = metaRejectedFieldName(data);
        const dropped = dropRefusedField(activeFields, named);
        // Nothing recognisable left to drop: keep what came back rather than
        // spinning. Those items stay unparsed, exactly as before this feature.
        if (!dropped) break;
        refusedFields.push(dropped);
        console.warn(`[warn] Meta refused creative field ${dropped} per item`
          + `${named && normalizeRefusedField(named) !== dropped ? ` (named: ${named}, unrecognised)` : ''}`
          + ', retrying without it');
        continue;
      }
      // Every item refused on PERMISSION. The preview is the one field a
      // token scope might plausibly withhold, so it goes first, once, without
      // waiting to be named. If the narrower read is refused just the same,
      // the token cannot read these ads at all: say so rather than return
      // nothing and let the caller log a successful zero.
      if (allItemsPermissionDenied(data)) {
        if (activeFields.delete('preview_shareable_link')) {
          refusedFields.push('preview_shareable_link');
          console.warn('[warn] Meta refused every ad in a batch on permission;'
            + ' retrying without preview_shareable_link');
          continue;
        }
        throw new Error(`Meta ads batch: every ad refused on permission (${slice.length} ads)`
          + ` -- the token cannot read these creatives`);
      }
      break;
    }
    if (!Array.isArray(data)) throw new Error(`Meta ads batch: unexpected response shape`);
    for (const item of data) {
      if (!item || item.code !== 200 || !item.body) continue;
      let a;
      try { a = JSON.parse(item.body); } catch { continue; }
      if (!a?.id) continue;
      // Inline copy, wherever Meta put it for this ad format. link_data covers
      // link/carousel ads, video_data a video ad, photo_data a photo ad.
      const spec = a.creative?.object_story_spec || {};
      const inline = spec.link_data?.message
        ?? spec.video_data?.message
        ?? spec.photo_data?.caption
        ?? null;
      const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

      const link = resolveCreativeLink(a.creative);

      const row = {
        adId: a.id,
        adName: a.name ?? null,
        campaignId: a.campaign_id ?? null,
        adsetId: a.adset_id ?? null,
        effectiveStatus: a.effective_status ?? null,
        creativeId: a.creative?.id ?? null,
        thumbnailUrl: a.creative?.thumbnail_url ?? null,
        body: clean(a.creative?.body) ?? clean(inline),
        title: a.creative?.title ?? null,
        objectType: a.creative?.object_type ?? null,
        bodySource: clean(a.creative?.body) ? 'creative_body'
                  : clean(inline) ? 'object_story_spec' : null,
        // Null or non-null TOGETHER, always. A source with no url describes
        // nothing, and a url with no source cannot be judged -- the whole
        // point of recording the source is that a resolved destination may be
        // the page post rather than the site. resolveCreativeLink returns
        // them as one object so they cannot drift apart here; the database
        // asserts the same invariant.
        linkUrl: link.url,
        linkUrlSource: link.source,
        // The UTM string as Meta stores it, unparsed. Whoever needs the
        // campaign tag can split it; guessing at a canonical parse here
        // would bake one reading of a free-text field into the table.
        linkUrlTags: clean(a.creative?.url_tags),
        // Meta's shareable preview of the ad itself. Null when Meta returned
        // none OR the field was refused this run -- which is why the writers
        // only ever write a non-null one, never a null over a stored link.
        previewUrl: usablePreview(a.preview_shareable_link),
      };
      out.push(row);

      // The ad names a post, and we are missing SOMETHING the post can
      // supply. Gated on body ALONE until 2026-09-17, which is why 409 ads
      // carrying $2,346,434 never had their post read at all: they had copy
      // (body_source 'creative_body') and no link, so this test was false and
      // the one place their destination existed was never fetched.
      const storyId = a.creative?.effective_object_story_id;
      if ((!row.body || !row.linkUrl) && storyId) {
        if (!needPost.has(storyId)) needPost.set(storyId, []);
        needPost.get(storyId).push(row);
      }
    }
  }

  // One extra batched pass for the SHARE case. Skipped entirely when nothing
  // needs it, so an account whose ads all carry inline copy pays nothing.
  const storyIds = [...needPost.keys()];
  // A PAGE token, not the ad-account token. A page post is a Page node, and
  // reading one authenticates as the Page -- the same reason Facebook Page
  // insights derive a token here rather than reusing connection.access_token.
  // The first cut of this pass used the ad token, every per-item read came
  // back non-200, and because those were skipped silently it looked like the
  // posts simply had no message: 113 SHARE ads, all still blank, no warning.
  const postToken = storyIds.length
    ? ((await fetchFacebookPageAccessToken(connection)) || token)
    : token;
  // The wide form is ATTEMPTED, never assumed -- see the request below.
  let postFields = POST_FIELDS_WIDE;
  let postLinksAvailable = true;
  let postItemErr = 0;
  for (let i = 0; i < storyIds.length; i += 50) {
    const slice = storyIds.slice(i, i + 50);
    // `message` plus the attachment's UNSHIMMED url. Widening this request is
    // the exact thing that broke it once: adding `description` alongside
    // `message` returned "(#12) deprecate_post_aggregated_fields_for_
    // attachement is deprecated for versions v3.3 and higher" and dropped
    // `message` WITH it, so 100 of 113 reads came back 400. So the wide form
    // is attempted and never assumed -- one refusal drops the rest of this
    // run back to `message` alone, and copy recovery continues exactly as it
    // did before links were ever asked for. Losing the new field is a far
    // smaller failure than losing the old one, so that is the way it fails.
    //
    // `unshimmed_url` specifically, never `url` or `target.url`: those are
    // Facebook's l.facebook.com redirector wrapping the real destination, and
    // storing one would put facebook.com in link_url for an ad that goes to
    // baseballism.com.
    const buildBatch = (fields) => slice.map((id) => ({
      method: 'GET', relative_url: `${META_API_VERSION}/${id}?fields=${fields}`,
    }));
    const postBatch = (fields) => fetchMetaJsonOrThrow(
      `https://graph.facebook.com/${META_API_VERSION}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          access_token: postToken, batch: JSON.stringify(buildBatch(fields)),
        }).toString(),
      }, 'Meta post copy batch');

    let data;
    try {
      data = await postBatch(postFields);
    } catch (err) {
      // Copy is an enrichment, not the point of this sync. A page-post read
      // that fails on scope or a deleted post must not lose the creative rows
      // already collected -- those ads simply keep a null body, exactly as
      // before this pass existed.
      console.warn(`[warn] meta post copy batch: ${err.message || err}`);
      break;
    }

    /* The refusal this guards against does NOT look like an unknown field.
     * The one that actually broke this request returned "(#12) deprecate_post_
     * aggregated_fields_for_attachement is deprecated for versions v3.3 and
     * higher" -- 200 on the POST, an error inside every item, `message` gone
     * with it. isMetaUnknownFieldError() does not match that text and should
     * not be taught to: it is not an unknown field, it is a deprecation.
     *
     * So the signal here is EVERY item failing, not the wording. A refused
     * field set fails all of them deterministically; one deleted post fails
     * one. And the fallback is only believed once the narrow retry SUCCEEDS
     * on something -- otherwise all-items-failed meant the token or the posts,
     * the field was never the problem, and permanently dropping the attachment
     * would be the wrong lesson to learn from it. */
    if (postFields !== POST_FIELDS_NARROW && allItemsFailed(data)) {
      let narrow = null;
      try { narrow = await postBatch(POST_FIELDS_NARROW); } catch { /* keep the wide result */ }
      if (narrow && !allItemsFailed(narrow)) {
        console.warn('[warn] meta post: the attachment field was refused, falling back to'
          + ' message only -- post links are unavailable for the rest of this run');
        postFields = POST_FIELDS_NARROW;
        postLinksAvailable = false;
        data = narrow;
      }
    }
    if (!Array.isArray(data)) break;
    if (i + 50 >= storyIds.length && postItemErr) {
      console.warn(`[warn] meta post copy: ${postItemErr} of ${storyIds.length} post reads failed`);
    }
    slice.forEach((storyId, n) => {
      const item = data[n];
      // Surface the FIRST per-item failure. Skipping these silently is what
      // made a wrong token look like posts with no text -- a batch call can
      // return 200 while every request inside it failed.
      if (!item || item.code !== 200) {
        if (postItemErr++ === 0) {
          let why = item?.body || '(no body)';
          try { why = JSON.parse(item.body)?.error?.message || why; } catch { /* keep raw */ }
          console.warn(`[warn] meta post copy: ${item?.code ?? '?'} on ${storyId} — ${String(why).slice(0, 200)}`);
        }
        return;
      }
      if (!item.body) return;
      let post;
      try { post = JSON.parse(item.body); } catch { return; }
      const msg = typeof post?.message === 'string' && post.message.trim()
        ? post.message.trim()
        : null;
      // unshimmed_url ONLY. The sibling `url`/`target.url` are the
      // l.facebook.com redirector; usableDestination() rejects those too, but
      // the right fix is not reading them in the first place.
      const attachment = (post?.attachments?.data || [])
        .map((a) => usableDestination(a?.unshimmed_url))
        .find(Boolean) || null;
      if (!msg && !attachment) return;
      for (const r of needPost.get(storyId) || []) {
        // Each half is applied ONLY where that half is missing. This list now
        // holds rows enqueued for a missing LINK as well as a missing body, so
        // an unguarded assignment would overwrite copy the creative already
        // carried -- which is most of the ads that brought us here.
        if (!r.body && msg) {
          r.body = msg;
          r.bodySource = 'page_post';
        }
        if (!r.linkUrl && attachment) {
          r.linkUrl = attachment;
          // The one source that is genuinely the POST rather than the ad. It
          // is the unshimmed target, so in practice the advertiser's own site
          // -- but a reader still shows the HOST rather than trusting that.
          r.linkUrlSource = 'page_post';
        }
      }
    });
  }

  // The coverage line, and it earned its place on day one: the first
  // production run printed "0/126 resolved (none)" with REFUSED beside it,
  // which is how the all-or-nothing tier was caught at all. It now also
  // prints the tier the run settled on and the field Meta named, so the
  // NEXT refusal is diagnosable from the log instead of re-guessed.
  //
  // A drop to zero after a Meta API version bump reads here as a changed
  // field list rather than as an account that stopped linking anywhere, and
  // the tier separates "refused" from "absent".
  const withLink = out.filter((r) => r.linkUrl).length;
  const bySource = out.reduce((acc, r) => {
    if (r.linkUrlSource) acc[r.linkUrlSource] = (acc[r.linkUrlSource] || 0) + 1;
    return acc;
  }, {});
  const sourceSummary = Object.entries(bySource)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k}=${n}`)
    .join(' ') || 'none';
  const withPreview = out.filter((r) => r.previewUrl).length;
  console.log(`[meta] creative previews: ${withPreview}/${out.length}`
    + `${activeFields.has('preview_shareable_link') ? '' : ' [preview_shareable_link REFUSED]'}`);
  console.log(`[meta] creative links: ${withLink}/${out.length} resolved (${sourceSummary})`
    + ` [asked: ${[...activeFields].join(',') || 'none'}`
    + `${refusedFields.length ? `, refused: ${refusedFields.join(',')}` : ''}`
    // Without this, a run where the POST refused the attachment field and a
    // run where the posts genuinely carried no link print the same line and
    // the same count. They are different facts and only one of them is worth
    // re-running.
    + `${storyIds.length && !postLinksAvailable ? ', post links: REFUSED' : ''}]`);

  return out;
}

/** Sync Meta ad-level performance + creatives for one connection. Separate
 * from runConnectionSync so a failure here (bigger, chattier pull) never
 * fails the campaign-level KPI sync. */
export async function runMetaAdLevelSync(supabase, connection, {
  batchId,
  now = new Date(),
  daysBackOverride = null,
} = {}) {
  const window = computeWindow(now, daysBackOverride ?? connection.days_back ?? 30);
  const syncedAt = new Date().toISOString();

  const raw = await fetchMetaAdLevelRows(connection, window);
  const perfRows = raw
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.day ?? '')))
    .map((r) => ({
      company_entity_id: connection.company_entity_id,
      connection_id: connection.id,
      account_id: r.accountId != null ? String(r.accountId) : null,
      day_date: r.day,
      campaign_id: r.campaignId != null ? String(r.campaignId) : null,
      campaign_name: r.campaignName ?? null,
      adset_id: r.adsetId != null ? String(r.adsetId) : null,
      adset_name: r.adsetName ?? null,
      ad_id: String(r.adId),
      ad_name: r.adName ?? null,
      impressions: Math.round(Number(String(r.impressions ?? '').replace(/[,$\s]/g, '')) || 0),
      clicks: Math.round(Number(String(r.clicks ?? '').replace(/[,$\s]/g, '')) || 0),
      spend: Number(String(r.spend ?? '').replace(/[,$\s]/g, '')) || 0,
      conversions: Number(String(r.conversions ?? '').replace(/[,$\s]/g, '')) || 0,
      conversion_value: Number(String(r.conversionValue ?? '').replace(/[,$\s]/g, '')) || 0,
      view_content: Math.round(Number(String(r.viewContent ?? '').replace(/[,$\s]/g, '')) || 0),
      add_to_cart: Math.round(Number(String(r.addToCart ?? '').replace(/[,$\s]/g, '')) || 0),
      initiate_checkout: Math.round(Number(String(r.initiateCheckout ?? '').replace(/[,$\s]/g, '')) || 0),
      // Null-preserving, unlike the three above: those default to 0 because
      // every ad can report them, whereas a video buy that reports no leads
      // and a lead buy that reports no thruplays are both "not measured here",
      // and 0 would rank them as the worst performer on a metric they were
      // never bought on.
      thruplays: r.thruplays == null ? null
        : Math.round(Number(String(r.thruplays).replace(/[,$\s]/g, '')) || 0),
      leads: r.leads == null ? null
        : Math.round(Number(String(r.leads).replace(/[,$\s]/g, '')) || 0),
      reach: r.reach == null ? null : Math.round(Number(r.reach) || 0),
      frequency: r.frequency == null ? null : Number(r.frequency) || 0,
      // Identity only, like marketing_kpis_daily — restatements upsert in place.
      row_hash: hashRow([connection.company_entity_id, 'meta_ads_ad', r.accountId, r.adId, r.day]),
      source: PLATFORM_SOURCES.meta_ads,
      synced_at: syncedAt,
      sync_batch_id: batchId || null,
    }));
  const perfUpserted = await upsertAllowingMissingColumns(
    supabase, 'meta_ad_performance_daily',
    dedupeOnConflictKey(perfRows, 'row_hash', 'meta_ad_performance_daily'),
    'row_hash', ['reach', 'frequency'],
  );

  // Product grain, for catalog / PLA ads. FAIL-SOFT on purpose, and the only
  // write in this function that is: it is a THIRD request against the same
  // window, an account may run no catalog ads at all, and an ad account's
  // spend and creatives must never be lost because the product breakdown was
  // refused or the table has not been migrated yet.
  let productUpserted = 0;
  let productRowsFetched = 0;
  let productError = null;
  try {
    const productRaw = await fetchMetaProductLevelRows(connection, window);
    productRowsFetched = productRaw.length;
    productUpserted = await writeAdProductRows(supabase, connection, 'meta_ads', productRaw, {
      syncedAt, batchId, source: PLATFORM_SOURCES.meta_ads,
    });
  } catch (err) {
    productError = err?.message || String(err);
    console.warn('[warn] Meta product-level insights skipped:', productError);
  }

  // Ad-grain custom conversions. The names were already refreshed by the
  // campaign pass in the same run, so this pass skips the lookup request
  // (withNames: false) rather than paying for it twice.
  const customConversions = await writeMetaCustomConversions(supabase, connection, raw, {
    level: 'ad', syncedAt, batchId, withNames: false,
  });

  const creatives = await fetchMetaAdCreatives(connection, raw.map((r) => r.adId));
  const creativeRows = creatives.map((c) => ({
    company_entity_id: connection.company_entity_id,
    ad_id: String(c.adId),
    account_id: connection.meta_ad_account_id ?? null,
    ad_name: c.adName,
    campaign_id: c.campaignId != null ? String(c.campaignId) : null,
    adset_id: c.adsetId != null ? String(c.adsetId) : null,
    effective_status: c.effectiveStatus,
    creative_id: c.creativeId != null ? String(c.creativeId) : null,
    thumbnail_url: c.thumbnailUrl,
    body: c.body,
    body_source: c.bodySource ?? null,
    link_url: c.linkUrl ?? null,
    link_url_source: c.linkUrlSource ?? null,
    link_url_tags: c.linkUrlTags ?? null,
    title: c.title,
    object_type: c.objectType,
    synced_at: syncedAt,
  }));
  const creativesUpserted = await upsertInChunks(
    supabase, 'meta_ad_creatives', creativeRows, 'company_entity_id,ad_id',
  );
  // The preview link is written SEPARATELY and only where Meta returned one.
  // It is kept out of the full-row upsert above on purpose: that write sets
  // every column it names, so carrying preview_shareable_link there would
  // write NULL over a stored link on any run where Meta refused the field or
  // omitted it for one ad. A preview never goes from known to unknown here.
  const previewRows = creatives
    .filter((c) => c.previewUrl)
    .map((c) => ({
      company_entity_id: connection.company_entity_id,
      ad_id: String(c.adId),
      preview_shareable_link: c.previewUrl,
    }));
  const previewsUpserted = previewRows.length
    ? await upsertInChunks(supabase, 'meta_ad_creatives', previewRows, 'company_entity_id,ad_id')
    : 0;

  return {
    window,
    custom_conversions: customConversions,
    ad_rows_fetched: raw.length,
    ad_rows_upserted: perfUpserted,
    product_rows_fetched: productRowsFetched,
    product_rows_upserted: productUpserted,
    product_error: productError,
    creatives_upserted: creativesUpserted,
    previews_upserted: previewsUpserted,
    // Which ads' creatives were fetched this run: the orchestrator archives
    // their images (creative-image-archive.mjs) after this returns.
    creative_ad_ids: creatives.map((c) => String(c.adId)),
    synced_at: syncedAt,
  };
}

// ── Meta organic (Instagram + Facebook Page) ────────────────────────────────
// Separate from the paid-ads tables above: organic content has no spend or
// attribution, just reach/engagement. Rides the same meta_ads connection's
// access_token — no new OAuth flow — but that token needs pages_read_
// engagement/instagram_basic/instagram_manage_insights scopes AND the token's
// System User assigned as an admin/analyst on the Page in Business Manager;
// neither exists yet, so these fetchers no-op gracefully (return empty) until
// instagram_business_account_id/facebook_page_id are set on the connection.

/** Per-post/reel lifetime snapshot (Meta's own media insights are cumulative
 * counters, not a daily series). `views` unifies what used to be separate
 * impressions/video_views metrics — Meta deprecated per-type impressions on
 * IG media insights in 2024. */
/** `max` is the TOTAL number of posts to walk back through; `pageSize` is how
 * many the media list returns per request. These were one number before, which
 * silently made the nightly cap (50) double as the page size -- so asking for a
 * year of history would also have asked Meta for a single page of that size,
 * which it caps anyway. Instagram history is NOT bounded by days_back: media
 * insights are lifetime cumulative counters with no date window, so reaching
 * further back means walking more posts, not widening a date range. Each post
 * costs one extra insights request, so the nightly default stays at 50 and a
 * deeper walk is opt-in via ADS_IG_POST_LIMIT. */
export async function fetchInstagramMediaInsights(connection, { max = 50, pageSize = 50 } = {}) {
  const token = connection.access_token;
  const igId = connection.instagram_business_account_id;
  if (!token || !igId) return [];

  const out = [];
  let url = `https://graph.facebook.com/${META_API_VERSION}/${igId}/media?` + new URLSearchParams({
    fields: 'id,media_type,caption,permalink,thumbnail_url,timestamp,like_count,comments_count',
    limit: String(Math.min(pageSize, 100)),
    access_token: token,
  }).toString();

  while (url && out.length < max) {
    const data = await fetchJsonOrThrow(url, {}, 'Instagram media list');
    for (const m of data.data ?? []) {
      // Stop mid-page rather than finishing it: every post costs its own
      // insights request, so overshooting the cap by up to a page is real
      // wasted API budget against a rate limit this account already trips.
      if (out.length >= max) break;
      let insights = {};
      try {
        const insData = await fetchJsonOrThrow(
          `https://graph.facebook.com/${META_API_VERSION}/${m.id}/insights?` + new URLSearchParams({
            metric: 'views,reach,shares,saved',
            access_token: token,
          }).toString(),
          {}, 'Instagram media insights',
        );
        for (const row of insData.data ?? []) {
          insights[row.name] = row.values?.[0]?.value ?? row.total_value?.value ?? null;
        }
      } catch {
        // Per-post insights can 400 on some media types (e.g. carousels
        // pre-API-version); skip metrics for this post rather than the sync.
      }
      out.push({
        mediaId: m.id,
        mediaType: m.media_type ?? null,
        caption: m.caption ?? null,
        permalink: m.permalink ?? null,
        thumbnailUrl: m.thumbnail_url ?? null,
        postedAt: m.timestamp ?? null,
        views: insights.views ?? null,
        reach: insights.reach ?? null,
        likes: m.like_count ?? null,
        comments: m.comments_count ?? null,
        shares: insights.shares ?? null,
        saved: insights.saved ?? null,
      });
    }
    url = out.length < max ? (data.paging?.next ?? null) : null;
  }
  return out;
}

/** Meta retires Page Insights metrics between Graph versions, and the error
 * it returns — "(#100) The value must be a valid insights metric" — does NOT
 * name the offending metric. Requesting all four in one call therefore means
 * one retired name costs every Page metric: that is exactly what happened on
 * 2026-08-28, the first run after facebook_page_id was set, which logged this
 * error and wrote 0 rows while Instagram in the same run wrote 50. So probe
 * individually on that specific error, keep whatever this version still
 * serves, and report what was dropped rather than failing the half. */
// Meta's own deprecation table maps the retired names to replacements, so
// these are the documented successors rather than guesses:
//   page_impressions        (retired 2025-11-15) → page_media_view
//   page_impressions_unique (retired 2025-06-15) → page_total_media_view_unique
//   page_engaged_users      (retired 2024-03-14) → NOTHING. No replacement is
//     listed, so page_engaged_users is simply not requested any more and its
//     column stays null; it is omitted from the row payload rather than
//     written as 0, because "Meta stopped measuring this" is not zero.
// A media view is not the same measurement as an impression, and a unique
// media view is not the same as reach -- these start a NEW series rather than
// continuing the old one. Nothing here has old values to be confused with
// (the table was empty until 2026-08-28), but do not splice them onto
// historical impression/reach numbers from any other source.
const PAGE_INSIGHT_METRICS = [
  { metric: 'page_media_view', field: 'impressions' },
  { metric: 'page_total_media_view_unique', field: 'reach' },
  { metric: 'page_post_engagements', field: 'postEngagements' },
];

function isMetaInvalidMetricError(err) {
  const msg = String(err?.message || '');
  return msg.includes('(#100)') && /valid insights metric/i.test(msg);
}

function pageInsightsUrl(pageId, token, metrics, window) {
  return `https://graph.facebook.com/${META_API_VERSION}/${pageId}/insights?` + new URLSearchParams({
    metric: metrics.join(','),
    period: 'day',
    since: window.startDate,
    until: window.endDate,
    access_token: token,
  }).toString();
}

/** One metric-set request, chunked and paged.
 *
 * Both halves matter for a backfill and neither did anything at 30 days, which
 * is why their absence went unnoticed: a single un-paged request returns only
 * the first page, so a long window would have come back QUIETLY TRUNCATED --
 * fewer days than asked for, with no error to notice. Chunking keeps each
 * request inside the range Meta will serve; following paging.next collects the
 * whole of each chunk. */
async function fetchPageInsightSeries(pageId, token, metrics, window, chunkDays) {
  const series = [];
  const endAll = new Date(`${window.endDate}T00:00:00Z`);
  for (let start = new Date(`${window.startDate}T00:00:00Z`); start <= endAll;) {
    const end = new Date(Math.min(start.getTime() + chunkDays * 86400000, endAll.getTime()));
    const chunkUntil = isoDateOnly(end);
    let url = pageInsightsUrl(pageId, token, metrics,
      { startDate: isoDateOnly(start), endDate: chunkUntil });
    while (url) {
      const data = await fetchJsonOrThrow(url, {}, `Facebook Page insights (${metrics.join(',')})`);
      const page = data.data ?? [];
      series.push(...page);
      // paging.next on Page Insights walks the time window FORWARD rather than
      // ending at the `until` that was asked for, so following it blindly keeps
      // marching past the window into buckets that have not happened yet. On
      // 2026-08-28 that wrote 90 future-dated rows (08-29..11-26) full of
      // ZEROES -- which is worse than missing data, because a zero reads as a
      // measured value and would have dragged every average down. Stop as soon
      // as a page reaches past the end of this chunk.
      const overshot = page.some((sv) => (sv.values ?? []).some(
        (pt) => String(pt.end_time || '').slice(0, 10) > chunkUntil));
      url = overshot ? null : (data.paging?.next ?? null);
    }
    if (end >= endAll) break;
    start = new Date(end.getTime() + 86400000);
  }
  return series;
}

/** Page Insights will not accept the System User token the ads pull uses:
 * it answers "(#190) This method must be called with a Page Access Token".
 * A Page token is derived from the user token by reading it off the Page node
 * itself, and is only issued when the System User actually has the Page
 * assigned as an asset (Business settings → System Users → Assign Assets) —
 * so a null here means the asset assignment is missing, not that the metric
 * or the token is wrong. Instagram is unaffected: media insights authenticate
 * as the IG business account and work with the user token directly, which is
 * why Instagram was landing 50 rows while Page insights returned nothing. */
export async function fetchFacebookPageAccessToken(connection) {
  const token = connection.access_token;
  const pageId = connection.facebook_page_id;
  if (!token || !pageId) return null;
  try {
    const data = await fetchJsonOrThrow(
      `https://graph.facebook.com/${META_API_VERSION}/${pageId}?` + new URLSearchParams({
        fields: 'access_token', access_token: token,
      }).toString(), {}, 'Facebook Page access token',
    );
    return data?.access_token || null;
  } catch (err) {
    console.warn('[warn] Could not derive a Page access token — is the System User assigned to the Page?', err.message);
    return null;
  }
}

/** Page-level daily rollup — a genuine time series, unlike media insights.
 * Returns { days, droppedMetrics } so the caller can record which metrics
 * this Graph version no longer serves instead of silently reporting nulls. */
export async function fetchFacebookPageInsights(connection, window, { chunkDays = 90 } = {}) {
  const pageId = connection.facebook_page_id;
  if (!connection.access_token || !pageId) return { days: [], droppedMetrics: [] };

  // Fall back to the user token rather than bailing: if Meta ever stops
  // requiring the exchange, the pull keeps working unchanged.
  const token = (await fetchFacebookPageAccessToken(connection)) || connection.access_token;

  const series = [];
  const droppedMetrics = [];

  try {
    series.push(...await fetchPageInsightSeries(
      pageId, token, PAGE_INSIGHT_METRICS.map((m) => m.metric), window, chunkDays));
  } catch (err) {
    if (!isMetaInvalidMetricError(err)) throw err;
    console.warn('[warn] Facebook Page insights rejected the metric set — probing each metric individually');
    for (const { metric } of PAGE_INSIGHT_METRICS) {
      try {
        series.push(...await fetchPageInsightSeries(pageId, token, [metric], window, chunkDays));
      } catch (metricErr) {
        if (!isMetaInvalidMetricError(metricErr)) {
          // Carry what the probe already established out with the error —
          // otherwise a later metric failing for an unrelated reason (a token
          // problem, say) discards the record of which earlier metrics are
          // genuinely retired, and the next run has to rediscover it.
          metricErr.droppedMetrics = [...droppedMetrics];
          throw metricErr;
        }
        droppedMetrics.push(metric);
      }
    }
    if (droppedMetrics.length) {
      console.warn(`[warn] Facebook Page insights: Graph ${META_API_VERSION} no longer serves ${droppedMetrics.join(', ')} — skipped`);
    }
  }

  const byDay = new Map();
  for (const s of series) {
    for (const point of s.values ?? []) {
      // Meta's day-period end_time is the END of the bucket -- midnight at the
      // START of the next day in the Page's timezone -- so each value
      // describes the day BEFORE its end_time. Labelling rows with end_time's
      // own date shifts the entire series one day late.
      //
      // Confirmed structurally on 2026-08-28: a request for since=2026-07-29
      // until=2026-08-28 came back with 30 buckets stamped 07-30..08-28. The
      // first is 07-30, not the 07-29 that was asked for, which only happens
      // if the stamp marks the end of each bucket. It also explains why the
      // newest row held the highest media views of the window rather than the
      // fraction of a day it would hold if it really were today.
      const endDay = String(point.end_time || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(endDay)) continue;
      const day = isoDateOnly(addDays(new Date(`${endDay}T00:00:00Z`), -1));
      if (!day) continue;
      // Belt to the paging guard's braces: keep only days the caller actually
      // asked for. The upper bound is EXCLUSIVE of endDate because endDate is
      // today and today is still in progress -- a bucket stamped endDate would
      // shift to endDate-1, so [startDate, endDate) is exactly the set of
      // COMPLETE days in the window. Guarding here as well as at the paging
      // loop means a stray datapoint can never become a row again, whatever
      // Meta returns.
      if (day < window.startDate || day >= window.endDate) continue;
      if (!byDay.has(day)) byDay.set(day, { day });
      byDay.get(day)[s.name] = point.value;
    }
  }
  const days = [...byDay.values()].map((d) => {
    const out = { day: d.day };
    for (const { metric, field } of PAGE_INSIGHT_METRICS) out[field] = d[metric] ?? null;
    return out;
  });
  return { days, droppedMetrics };
}

/** Follower count lives on the Page node, not the insights edge — which is
 * why facebook_page_insights_daily.page_fan_count existed since the table was
 * created and was never written by anything. It is a CURRENT snapshot, not a
 * series, so the caller stamps it on the newest day only; older days keep a
 * null we cannot honestly backfill, and each nightly run adds one more day. */
export async function fetchFacebookPageFanCount(connection) {
  const token = connection.access_token;
  const pageId = connection.facebook_page_id;
  if (!token || !pageId) return null;
  try {
    const data = await fetchJsonOrThrow(
      `https://graph.facebook.com/${META_API_VERSION}/${pageId}?` + new URLSearchParams({
        fields: 'fan_count', access_token: token,
      }).toString(), {}, 'Facebook Page fan_count',
    );
    return data?.fan_count == null ? null : Math.round(num(data.fan_count));
  } catch (err) {
    // A follower count is the least important thing here — never let it cost
    // the daily series that did come back.
    console.warn('[warn] Facebook Page fan_count unavailable:', err.message);
    return null;
  }
}

/* ── Instagram account, Facebook Page content ────────────────────────────────
 * The three reads below were added 2026-10-26. Everything above them reports
 * on individual POSTS; none of it ever read the account that posts them, the
 * account-level measurements that cannot be summed from per-post rows, or the
 * Page's own published content. Meta's App Review rejected instagram_basic,
 * instagram_manage_insights and pages_read_engagement for precisely those
 * three absences.
 *
 * Every one of them fails SOFT: a null or an empty array, never a throw. They
 * are additions to a nightly job that already fills the marketing reports, and
 * a new read must not be able to cost the rows that do come back -- the lesson
 * of 2026-08-28, where one retired Page metric erased a successful Instagram
 * pull from the summary. */

/** Instagram ACCOUNT fields. `biography` and `name` are optional in practice:
 * a professional account may have neither, and Meta then returns the key
 * absent rather than null. */
const IG_PROFILE_FIELDS = ['username', 'name', 'biography', 'followers_count', 'media_count'];

/** The bare field name Meta named in a refusal, as a plain lowercase key:
 * `likes.summary(true)` and `likes{summary}` both normalise to `likes`, so a
 * refusal can be matched against a field list that carries sub-selections. */
function bareFieldName(named) {
  return String(named || '').trim().toLowerCase().replace(/[.{(].*$/, '').trim();
}

/** Drop the field Meta named from `active`, or, when the refusal named nothing
 * recognisable, the last field of `order` still present -- so each round of
 * negotiation is guaranteed to remove exactly one field and the loop around it
 * cannot spin. Returns what was dropped, or null when nothing is left. */
function dropNamedField(active, order, named) {
  const key = bareFieldName(named);
  for (const f of active) {
    if (bareFieldName(f) === key) { active.delete(f); return f; }
  }
  for (let i = order.length - 1; i >= 0; i -= 1) {
    if (active.has(order[i])) { active.delete(order[i]); return order[i]; }
  }
  return null;
}

/** The Instagram account itself: @handle, name, bio, followers, post count.
 *
 * A CURRENT snapshot, not a series -- the same reason the Page's fan_count is
 * stamped on the day it was read and never backfilled.
 *
 * One unknown field name refuses the WHOLE request (scripts/CLAUDE.md), so the
 * field set is negotiated down rather than fixed: a profile that comes back
 * without `biography` is still worth storing, because the reporting header
 * needs the handle and the follower count, not the bio. */
export async function fetchInstagramAccountProfile(connection) {
  const token = connection.access_token;
  const igId = connection.instagram_business_account_id;
  if (!token || !igId) return null;

  const active = new Set(IG_PROFILE_FIELDS);
  const dropped = [];
  while (active.size) {
    try {
      const data = await fetchJsonOrThrow(
        `https://graph.facebook.com/${META_API_VERSION}/${igId}?` + new URLSearchParams({
          fields: ['id', ...active].join(','), access_token: token,
        }).toString(), {}, 'Instagram account profile',
      );
      if (dropped.length) {
        console.warn(`[warn] Instagram account profile: Graph ${META_API_VERSION} refused ${dropped.join(', ')} — stored without`);
      }
      return {
        igUserId: String(data.id ?? igId),
        username: data.username ?? null,
        name: data.name ?? null,
        biography: data.biography ?? null,
        followersCount: data.followers_count == null ? null : Math.round(num(data.followers_count)),
        mediaCount: data.media_count == null ? null : Math.round(num(data.media_count)),
        droppedFields: [...dropped],
      };
    } catch (err) {
      if (!isMetaUnknownFieldError(err)) {
        console.warn('[warn] Instagram account profile unavailable:', err.message);
        return null;
      }
      const gone = dropNamedField(active, IG_PROFILE_FIELDS, metaFieldNameFromMessage(err.message));
      if (!gone) {
        console.warn('[warn] Instagram account profile unavailable:', err.message);
        return null;
      }
      dropped.push(gone);
    }
  }
  return null;
}

/** Account-level Instagram insights.
 *
 * Two shapes, not one, because Meta serves them differently
 * (https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights):
 *   * `reach` is the ONLY account metric still available as a time series
 *     (metric_type=time_series, period=day), so it is the only one that can
 *     honestly become a daily row.
 *   * `views`, `accounts_engaged` and `total_interactions` are total_value
 *     ONLY -- one number for the whole window. They are returned as window
 *     totals with the window they cover, and stored on the profile row. A
 *     window total written into a daily table would read as a daily value.
 *   * `impressions` is deprecated (v22.0+, and all versions since
 *     2025-04-21). It is deliberately not requested; `views` replaced it.
 *   * `follows_and_unfollows` and the demographics metrics need 100+
 *     followers/engagements and are not requested at all: a metric that
 *     vanishes below a threshold would read as a measured zero.
 *
 * Each half has its own try/catch: a refused totals call must not cost the
 * daily series, or the reverse. */
export async function fetchInstagramAccountInsights(connection, window) {
  const token = connection.access_token;
  const igId = connection.instagram_business_account_id;
  if (!token || !igId) return { days: [], totals: null };

  const days = [];
  try {
    const data = await fetchJsonOrThrow(
      `https://graph.facebook.com/${META_API_VERSION}/${igId}/insights?` + new URLSearchParams({
        metric: 'reach', metric_type: 'time_series', period: 'day',
        since: window.startDate, until: window.endDate, access_token: token,
      }).toString(), {}, 'Instagram account insights (reach)',
    );
    for (const series of data.data ?? []) {
      for (const point of series.values ?? []) {
        // Meta stamps a day bucket with the END of the bucket -- midnight at
        // the start of the following day -- exactly as the Page insights edge
        // does, so each value describes the day BEFORE its end_time. Labelling
        // rows with end_time's own date shifts the whole series one day late.
        // The clamp is [startDate, endDate): endDate is today, today is still
        // in progress, and a bucket stamped endDate shifts to endDate-1, so
        // this is precisely the set of COMPLETE days asked for -- and no
        // future-dated zero row can be written, which is the failure that put
        // 87 zero-filled future rows in facebook_page_insights_daily.
        const endDay = String(point.end_time || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(endDay)) continue;
        const day = isoDateOnly(addDays(new Date(`${endDay}T00:00:00Z`), -1));
        if (!day || day < window.startDate || day >= window.endDate) continue;
        days.push({ day, reach: point.value == null ? null : Math.round(num(point.value)) });
      }
    }
  } catch (err) {
    console.warn('[warn] Instagram account reach unavailable:', err.message);
  }

  let totals = null;
  try {
    const data = await fetchJsonOrThrow(
      `https://graph.facebook.com/${META_API_VERSION}/${igId}/insights?` + new URLSearchParams({
        metric: 'views,accounts_engaged,total_interactions', metric_type: 'total_value', period: 'day',
        since: window.startDate, until: window.endDate, access_token: token,
      }).toString(), {}, 'Instagram account insights (totals)',
    );
    const by = {};
    for (const series of data.data ?? []) {
      const v = series.total_value?.value ?? series.values?.[0]?.value ?? null;
      by[series.name] = v == null ? null : Math.round(num(v));
    }
    // Only a reply that actually carried a metric counts as totals: an empty
    // `data` array would otherwise store three nulls over a real window, which
    // reads as "measured, and zero" rather than "not returned".
    if (Object.keys(by).length) {
      totals = {
        views: by.views ?? null,
        accountsEngaged: by.accounts_engaged ?? null,
        totalInteractions: by.total_interactions ?? null,
        windowStart: window.startDate,
        windowEnd: window.endDate,
      };
    }
  } catch (err) {
    console.warn('[warn] Instagram account totals unavailable:', err.message);
  }

  return { days, totals };
}

/** Page post fields. `shares` is an object ({count}), `likes`/`comments` are
 * edges summarised to a count; the rest are scalars. */
const PAGE_POST_FIELDS = [
  'message', 'permalink_url', 'created_time', 'full_picture', 'shares',
];

/** The Page's OWN published posts.
 *
 * /{page}/published_posts, not /{page}/feed: feed also returns posts made BY
 * VISITORS, which needs pages_read_user_content -- a permission SILO neither
 * holds nor wants. published_posts is covered by pages_read_engagement, whose
 * reference states it "allows your app to read content (posts, photos, videos,
 * events) posted by the Page".
 *
 * NO likes.summary(true) / comments.summary(true), proven live 2026-10-27.
 * Likes and comments are content OTHER PEOPLE wrote, so they need
 * pages_read_user_content too -- and asking for them here does not merely drop
 * those two values, it makes Meta refuse the WHOLE request with
 * "(#10) This endpoint requires the 'pages_read_engagement' permission or the
 * 'Page Public Content Access' feature". The error names the EDGE, not the
 * offending field, which is why this read returned nothing from 2026-10-26
 * until the field list was bisected in the Graph API Explorer: the same Page
 * token that refused the full list returned the posts without those two.
 * `shares` is a plain scalar count and is fine (verified the same way).
 * So: when Meta refuses an edge, suspect the FIELD LIST before the permission.
 * facebook_page_posts.likes/comments are consequently never written.
 *
 * Needs the PAGE token, like Page insights: the System User token answers
 * "(#190) This method must be called with a Page Access Token". A null token
 * therefore means the System User is not assigned to the Page in Business
 * settings, not that the edge or the permission is wrong.
 *
 * `max` is a total count, not a page size, for the same reason as the
 * Instagram media walk: overshooting costs real API budget. Meta caps `limit`
 * at 100 on this edge and serves roughly 600 ranked posts per year. */
export async function fetchFacebookPagePosts(connection, pageToken, { max = 25, pageSize = 25 } = {}) {
  const pageId = connection.facebook_page_id;
  if (!pageToken || !pageId) return [];

  const active = new Set(PAGE_POST_FIELDS);
  const dropped = [];
  const out = [];
  // A narrowed retry restarts from page one (see below), so a post already
  // collected under a wider field set could otherwise be pushed twice and
  // spend the `max` budget on a duplicate. The upsert key would dedupe the
  // write, but the walk would stop short of the posts it was asked for.
  const seen = new Set();

  const firstUrl = () => `https://graph.facebook.com/${META_API_VERSION}/${pageId}/published_posts?` + new URLSearchParams({
    fields: ['id', ...active].join(','),
    limit: String(Math.min(pageSize, 100)),
    access_token: pageToken,
  }).toString();

  let url = firstUrl();
  while (url && out.length < max) {
    let data;
    try {
      data = await fetchJsonOrThrow(url, {}, 'Facebook Page published posts');
    } catch (err) {
      if (!isMetaUnknownFieldError(err)) {
        console.warn('[warn] Facebook Page posts unavailable:', err.message);
        break;
      }
      const gone = dropNamedField(active, PAGE_POST_FIELDS, metaFieldNameFromMessage(err.message));
      if (!gone) {
        console.warn('[warn] Facebook Page posts unavailable:', err.message);
        break;
      }
      dropped.push(gone);
      // Restart from the first page: a narrowed field set invalidates the
      // paging cursor, which encodes the request it was issued for. Anything
      // already collected came back under a WIDER field set, so it is kept.
      url = firstUrl();
      continue;
    }
    for (const p of data.data ?? []) {
      if (out.length >= max) break;
      if (seen.has(String(p.id))) continue;
      seen.add(String(p.id));
      out.push({
        postId: String(p.id),
        pageId: String(pageId),
        message: p.message ?? null,
        permalink: p.permalink_url ?? null,
        fullPicture: p.full_picture ?? null,
        postedAt: p.created_time ?? null,
        // Never requested (see above), so never returned: reported as null, the
        // same as any other metric Meta did not send.
        likes: null,
        comments: null,
        // shares is absent entirely on a post with none -- not zero, but Meta
        // simply omits the object. Absent is reported as null, the same as
        // every other unreturned metric in this file.
        shares: p.shares?.count == null ? null : Math.round(num(p.shares.count)),
      });
    }
    url = out.length < max ? (data.paging?.next ?? null) : null;
  }
  if (dropped.length) {
    console.warn(`[warn] Facebook Page posts: Graph ${META_API_VERSION} refused ${dropped.join(', ')} — stored without`);
  }
  return out;
}

/** Sync organic Instagram + Facebook data for one meta_ads connection.
 * Called from the orchestrator alongside the ad-level sync, non-fatally —
 * returns a no-op summary until instagram_business_account_id/
 * facebook_page_id are configured (nothing to fetch, not an error). */
export async function runMetaOrganicSync(supabase, connection, {
  now = new Date(),
  daysBackOverride = null,
  igPostLimit = null,
  pagePostLimit = null,
} = {}) {
  const window = computeWindow(now, daysBackOverride ?? connection.days_back ?? 30);
  const syncedAt = new Date().toISOString();

  const media = await fetchInstagramMediaInsights(connection,
    igPostLimit ? { max: Number(igPostLimit) } : {});
  const mediaRows = media.map((m) => ({
    company_entity_id: connection.company_entity_id,
    media_id: String(m.mediaId),
    media_type: m.mediaType,
    caption: m.caption,
    permalink: m.permalink,
    thumbnail_url: m.thumbnailUrl,
    posted_at: m.postedAt,
    views: m.views == null ? null : Math.round(num(m.views)),
    reach: m.reach == null ? null : Math.round(num(m.reach)),
    likes: m.likes == null ? null : Math.round(num(m.likes)),
    comments: m.comments == null ? null : Math.round(num(m.comments)),
    shares: m.shares == null ? null : Math.round(num(m.shares)),
    saved: m.saved == null ? null : Math.round(num(m.saved)),
    synced_at: syncedAt,
  }));
  const mediaUpserted = mediaRows.length
    ? await upsertInChunks(supabase, 'instagram_media_insights', mediaRows, 'company_entity_id,media_id')
    : 0;

  // The Instagram ACCOUNT, in its own try/catch for the same reason the
  // Facebook half has one: a failure here must not erase the media rows that
  // were just written two statements above.
  let igProfileUpserted = 0;
  let igAccountDaysUpserted = 0;
  let igAccountError = null;
  let igProfile = null;
  try {
    igProfile = await fetchInstagramAccountProfile(connection);
    const { days: igDays, totals } = await fetchInstagramAccountInsights(connection, window);

    if (igProfile) {
      // The window totals are written only when the totals call returned
      // something. Omitting the keys leaves whatever the last run stored
      // rather than blanking a real reading with a null -- the same rule the
      // Page fan_count stamp follows, and the "backfills ONLY ADD" rule in
      // scripts/CLAUDE.md.
      const { error } = await supabase.from('instagram_account_profile').upsert({
        company_entity_id: connection.company_entity_id,
        ig_user_id: igProfile.igUserId,
        username: igProfile.username,
        name: igProfile.name,
        biography: igProfile.biography,
        followers_count: igProfile.followersCount,
        media_count: igProfile.mediaCount,
        ...(totals ? {
          views_window: totals.views,
          accounts_engaged_window: totals.accountsEngaged,
          total_interactions_window: totals.totalInteractions,
          window_start: totals.windowStart,
          window_end: totals.windowEnd,
        } : {}),
        synced_at: syncedAt,
      }, { onConflict: 'company_entity_id,ig_user_id' });
      if (error) {
        igAccountError = error.message;
        console.warn('[warn] Instagram account profile not stored:', error.message);
      } else {
        igProfileUpserted = 1;
      }
    }

    const igRows = igDays.map((d) => ({
      company_entity_id: connection.company_entity_id,
      day_date: d.day,
      reach: d.reach,
      row_hash: hashRow([connection.company_entity_id, 'instagram_account', d.day]),
      synced_at: syncedAt,
    }));
    igAccountDaysUpserted = igRows.length
      ? await upsertInChunks(supabase, 'instagram_account_insights_daily', igRows, 'row_hash')
      : 0;
  } catch (err) {
    igAccountError = String(err?.message || err);
  }

  // The Facebook half gets its own try/catch so its failure cannot erase the
  // Instagram result: on 2026-08-28 a Page-metric error propagated out of
  // here and the whole organic summary became {error: ...}, hiding the 50
  // Instagram rows that had already been written two statements above.
  let pageUpserted = 0;
  let pageError = null;
  let droppedMetrics = [];
  let fanCount = null;
  try {
    const { days: pageDays, droppedMetrics: dropped } = await fetchFacebookPageInsights(connection, window);
    droppedMetrics = dropped;

    // page_fan_count is deliberately NOT a column on these rows. It is a
    // current snapshot, not a series, so it only belongs on the newest day —
    // and since each night re-upserts a trailing window, carrying the column
    // here at all would rewrite every previously-stamped day back to null and
    // the series could never accumulate. Omitting the key entirely leaves
    // whatever an earlier run stored intact (PostgREST only updates the
    // columns actually present in the payload); the newest day is then
    // stamped by the targeted update below.
    const pageRows = pageDays.map((d) => ({
      company_entity_id: connection.company_entity_id,
      day_date: d.day,
      page_impressions: d.impressions == null ? null : Math.round(num(d.impressions)),
      page_reach: d.reach == null ? null : Math.round(num(d.reach)),
      page_post_engagements: d.postEngagements == null ? null : Math.round(num(d.postEngagements)),
      row_hash: hashRow([connection.company_entity_id, 'facebook_page', d.day]),
      synced_at: syncedAt,
    }));
    pageUpserted = pageRows.length
      ? await upsertInChunks(supabase, 'facebook_page_insights_daily', pageRows, 'row_hash')
      : 0;

    fanCount = await fetchFacebookPageFanCount(connection);
    if (fanCount != null) {
      // Followers are a snapshot read just now, so they belong on the day
      // currently IN PROGRESS -- one past the last complete day Meta reports --
      // not on the newest finished day, which would date today's count to
      // yesterday. Tomorrow's run fills that same row's engagement columns, so
      // the row converges rather than staying a followers-only orphan.
      const latestDay = pageDays.reduce((mx, d) => (d.day > mx ? d.day : mx), '');
      const fanDay = latestDay
        ? isoDateOnly(addDays(new Date(`${latestDay}T00:00:00Z`), 1))
        : isoDateOnly(new Date());
      // Upsert rather than update: on the first run of a day that row does not
      // exist yet, and an update would silently match nothing. Neither payload
      // carries the other's columns, so the two writes cannot blank each other.
      const { error } = await supabase.from('facebook_page_insights_daily').upsert({
        company_entity_id: connection.company_entity_id,
        day_date: fanDay,
        page_fan_count: fanCount,
        row_hash: hashRow([connection.company_entity_id, 'facebook_page', fanDay]),
        synced_at: syncedAt,
      }, { onConflict: 'row_hash' });
      if (error) console.warn('[warn] Facebook Page fan_count not stamped:', error.message);
    }
  } catch (err) {
    pageError = String(err?.message || err);
    if (Array.isArray(err?.droppedMetrics)) droppedMetrics = err.droppedMetrics;
  }

  // Page POSTS, separately again: the Page's own published content, which the
  // insights series above says nothing about. It needs the Page token, so a
  // missing asset assignment leaves posts empty while the daily series (which
  // falls back to the user token) may still have landed.
  let pagePostsUpserted = 0;
  let pagePostsError = null;
  try {
    // A second Page-node read for the token, rather than threading it out of
    // fetchFacebookPageInsights: that function derives its own and falls back
    // to the user token, and posts cannot use that fallback. One extra request
    // a night is cheaper than changing a signature the Page series depends on.
    const pageToken = connection.facebook_page_id ? await fetchFacebookPageAccessToken(connection) : null;
    const posts = pageToken ? await fetchFacebookPagePosts(connection, pageToken,
      pagePostLimit ? { max: Number(pagePostLimit) } : {}) : [];
    const postRows = posts.map((p) => ({
      company_entity_id: connection.company_entity_id,
      post_id: p.postId,
      page_id: p.pageId,
      message: p.message,
      permalink: p.permalink,
      full_picture: p.fullPicture,
      posted_at: p.postedAt,
      likes: p.likes,
      comments: p.comments,
      shares: p.shares,
      synced_at: syncedAt,
    }));
    pagePostsUpserted = postRows.length
      ? await upsertInChunks(supabase, 'facebook_page_posts', postRows, 'company_entity_id,post_id')
      : 0;
  } catch (err) {
    pagePostsError = String(err?.message || err);
  }

  return {
    configured: Boolean(connection.instagram_business_account_id || connection.facebook_page_id),
    media_fetched: media.length,
    media_upserted: mediaUpserted,
    page_days_upserted: pageUpserted,
    ig_profile_upserted: igProfileUpserted,
    ig_account_days_upserted: igAccountDaysUpserted,
    page_posts_upserted: pagePostsUpserted,
    // Present only when there is something to say, so a clean run's summary
    // stays as small as it was before.
    ...(pageError ? { page_error: pageError } : {}),
    ...(igAccountError ? { ig_account_error: igAccountError } : {}),
    ...(pagePostsError ? { page_posts_error: pagePostsError } : {}),
    ...(igProfile?.username ? { ig_username: igProfile.username } : {}),
    ...(droppedMetrics.length ? { page_metrics_dropped: droppedMetrics } : {}),
    ...(fanCount == null ? {} : { page_fan_count: fanCount }),
    synced_at: syncedAt,
  };
}

// ── TikTok Ads ──────────────────────────────────────────────────────────────

/** TikTok daily campaign rows, chunked and paged.
 *
 * chunkDays is 30 because that is TikTok's own hard cap: a synchronous
 * integrated report whose `dimensions` include `stat_time_day` refuses a date
 * range wider than 30 days (365 is the cap only WITHOUT the day dimension).
 * The nightly asks for 30 and so never met it, but the first-connect
 * bootstrap asks for 730 (BOOTSTRAP_DEFAULTS.adsDaysBack, widened from 90 on
 * 2026-11-11) -- that request would have come back as a TikTok error and
 * imported nothing, so a new customer's TikTok card would have sat empty with
 * no row to explain why. The depth is what the chunking makes gettable: the
 * 30 days is a limit on each RANGE, not on how far back TikTok will go.
 * Chunking also keeps each page under the 20,000-ad synchronous-report limit.
 */
export async function fetchTiktokAdsRows(connection, window, { chunkDays = 30 } = {}) {
  const token = connection.access_token;
  if (!token) throw new Error('No access token stored on connection');
  if (!connection.tiktok_advertiser_id) throw new Error('tiktok_advertiser_id not configured on connection');

  const advertiserId = String(connection.tiktok_advertiser_id);
  const rows = [];
  const endAll = new Date(`${window.endDate}T00:00:00Z`);

  for (let s = new Date(`${window.startDate}T00:00:00Z`); s <= endAll;) {
    const e = new Date(Math.min(s.getTime() + (chunkDays - 1) * 86400000, endAll.getTime()));
    let page = 1;
    let totalPages = 1;

    while (page <= totalPages) {
      const params = new URLSearchParams({
        advertiser_id: advertiserId,
        report_type: 'BASIC',
        data_level: 'AUCTION_CAMPAIGN',
        dimensions: JSON.stringify(['campaign_id', 'stat_time_day']),
        metrics: JSON.stringify([
          'campaign_name', 'impressions', 'clicks', 'spend',
          'complete_payment', 'total_complete_payment_rate',
        ]),
        start_date: isoDateOnly(s),
        end_date: isoDateOnly(e),
        page: String(page),
        page_size: '1000',
      });
      const data = await fetchJsonOrThrow(
        `${TIKTOK_API_BASE}/report/integrated/get/?${params}`,
        { headers: { 'Access-Token': token } },
        'TikTok report',
      );
      if (data.code !== 0) throw new Error(`TikTok report: ${data.message}`);
      for (const r of data.data?.list ?? []) {
        const d = r.dimensions ?? {};
        const m = r.metrics ?? {};
        rows.push({
          accountId: advertiserId,
          accountName: connection.display_name ?? null,
          day: String(d.stat_time_day ?? '').slice(0, 10),
          campaignId: d.campaign_id,
          campaignName: m.campaign_name,
          impressions: m.impressions,
          clicks: m.clicks,
          spend: m.spend,
          // complete_payment = website purchase COUNT. total_complete_payment_rate
          // is TikTok's (badly named) metric for website purchase VALUE in the ad
          // account's currency -- not a rate and not a ROAS, which are
          // complete_payment_rate and complete_payment_roas. Confirmed against
          // TikTok's v1.3 supported-metrics table ("Purchase value (website)").
          // Never divide it by anything.
          conversions: m.complete_payment,
          conversionValue: m.total_complete_payment_rate,
        });
      }
      const pageInfo = data.data?.page_info ?? {};
      totalPages = Number(pageInfo.total_page ?? 1);
      page += 1;
    }
    s = new Date(e.getTime() + 86400000);
  }
  return rows;
}

// ── Amazon Ads ──────────────────────────────────────────────────────────────
//
// Amazon is the first ad platform here whose reporting is ASYNCHRONOUS: you
// POST a report request, poll until it is COMPLETED, then download a
// pre-signed, gzipped JSON file. Nothing about that is optional -- there is no
// synchronous campaign report in the Ads API v3 -- so a run is create, poll,
// download, parse, per ad product, per window chunk.
//
// Three facts below are Amazon's and none of them is visible from the call
// site. All three come from Amazon's own OpenAPI spec for the Offline Report
// 3.0 resource (read 2026-11-20 from
// d1y2lf8k3vrkfu.cloudfront.net/openapi/en-us/dest/OfflineReport_prod_3p.json,
// the spec Amazon's own ads-advanced-tools-docs repo downloads):
//
//   1. HISTORY STOPS AT 95 DAYS. The spec says the lookback window depends on
//      the report type and that "most report types support 95 days". A
//      startDate older than that is an error, not an empty answer -- so
//      Amazon is the ONE source where the project's "ask for more than the
//      source holds" rule does not hold, and the window is clamped instead.
//      That is why a first connect gets ~3 months of Amazon and two years of
//      Shopify, and it is a property of Amazon, not a setting to raise.
//   2. ONE CAMPAIGN BELONGS TO ONE AD PRODUCT. Sponsored Products, Brands and
//      Display are three separate reportTypeIds with three different column
//      sets, fetched separately and concatenated. A campaign id appearing
//      under two of them would mean two rows sharing this table's identity
//      (company/platform/account/campaign/day) and one upsert silently
//      keeping the last -- so the collision is detected and thrown rather
//      than dropped. Amazon's model forbids it; this says so out loud.
//   3. THE CONVERSION COLUMNS ARE NOT THE SAME SHAPE ACROSS PRODUCTS.
//      Sponsored Products reports attribution-windowed columns only
//      (purchases1d/7d/14d/30d, sales1d/7d/14d/30d) and has NO bare
//      `purchases`; Brands and Display report bare `purchases` and `sales`.
//      SILO stores the 7-day window for Sponsored Products, which is what
//      Amazon's own console shows by default, and says so in the row's
//      source. Mixing windows between products would make the platform's
//      total an average of two different questions.
//
// Spend: `cost` is the column every product has (Sponsored Products also
// offers `spend` as a newer alias), so `cost` is the one asked for.

export const AMAZON_ADS_HOSTS = Object.freeze({
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
});

/** Login with Amazon. Amazon's LwA docs state applications are NOT
 * region-specific -- "you can create, verify, and refresh tokens using any
 * regional LWA endpoint" -- so one token host serves all three API regions.
 * The API host is regional; the token host is not. */
export const AMAZON_LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

export const AMAZON_ADS_LOOKBACK_DAYS = 95;
// Under Amazon's documented per-request span, with room to spare: the nightly
// 30-day window is one request and a 95-day first import is four.
export const AMAZON_ADS_CHUNK_DAYS = 30;

/** The three Sponsored Ads products, as report requests.
 *
 * `columns` is deliberately the minimum this table stores plus the identity
 * Amazon needs to give it: asking for a column a report type does not support
 * is a 422 that refuses the WHOLE report, so a wide speculative column list
 * is how one unsupported field costs a company its entire Amazon spend. Every
 * name below is taken from the example request Amazon ships for that exact
 * reportTypeId in the spec named above. */
export const AMAZON_ADS_REPORTS = Object.freeze([
  {
    key: 'sponsored_products',
    adProduct: 'SPONSORED_PRODUCTS',
    reportTypeId: 'spCampaigns',
    columns: ['date', 'campaignId', 'campaignName', 'impressions', 'clicks', 'cost', 'purchases7d', 'sales7d'],
    conversionsColumn: 'purchases7d',
    conversionValueColumn: 'sales7d',
  },
  {
    key: 'sponsored_brands',
    adProduct: 'SPONSORED_BRANDS',
    reportTypeId: 'sbCampaigns',
    columns: ['date', 'campaignId', 'campaignName', 'impressions', 'clicks', 'cost', 'purchases', 'sales'],
    conversionsColumn: 'purchases',
    conversionValueColumn: 'sales',
  },
  {
    key: 'sponsored_display',
    adProduct: 'SPONSORED_DISPLAY',
    reportTypeId: 'sdCampaigns',
    columns: ['date', 'campaignId', 'campaignName', 'impressions', 'clicks', 'cost', 'purchases', 'sales'],
    conversionsColumn: 'purchases',
    conversionValueColumn: 'sales',
  },
]);

export function amazonAdsHost(region) {
  const host = AMAZON_ADS_HOSTS[String(region || '').toUpperCase()];
  if (!host) throw new Error(`amazon_region must be NA, EU or FE (got ${JSON.stringify(region)})`);
  return host;
}

/** Exchange a stored LwA refresh token for an access token. Amazon's access
 * tokens last sixty minutes, so this runs on every sync rather than being
 * cached on the row. */
export async function refreshAmazonAccessToken(env, refreshToken) {
  if (!env?.AMAZON_ADS_CLIENT_ID || !env?.AMAZON_ADS_CLIENT_SECRET) {
    throw new Error('AMAZON_ADS_CLIENT_ID / AMAZON_ADS_CLIENT_SECRET not set');
  }
  const data = await fetchJsonOrThrow(AMAZON_LWA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: env.AMAZON_ADS_CLIENT_ID,
      client_secret: env.AMAZON_ADS_CLIENT_SECRET,
    }).toString(),
  }, 'Amazon token refresh');
  if (!data.access_token) throw new Error('Amazon token refresh: no access_token in response');
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + (Number(data.expires_in) || 3600) * 1000).toISOString(),
  };
}

function amazonHeaders({ accessToken, clientId, profileId }) {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Amazon-Advertising-API-ClientId': clientId,
    'Amazon-Advertising-API-Scope': String(profileId),
  };
}

/** The report id of the in-flight request a 425 is a duplicate of.
 *
 * Amazon answers a repeated identical report request with 425 Too Early and
 * names the original in `detail`. A retry -- which is exactly what a resumed
 * or re-run sync is -- would otherwise fail on a report that is ALREADY
 * BUILDING, so the id is pulled out and polled instead of starting again. */
export function amazonDuplicateReportId(detail) {
  const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(String(detail || ''));
  return m ? m[1] : null;
}

async function createAmazonReport(host, headers, spec, startDate, endDate) {
  const res = await fetchWithRetry(`${host}/reporting/reports`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/vnd.createasyncreportrequest.v3+json',
      Accept: 'application/vnd.createasyncreportresponse.v3+json',
    },
    body: JSON.stringify({
      name: `SILO ${spec.reportTypeId} ${startDate}..${endDate}`,
      startDate,
      endDate,
      configuration: {
        adProduct: spec.adProduct,
        groupBy: ['campaign'],
        columns: spec.columns,
        reportTypeId: spec.reportTypeId,
        timeUnit: 'DAILY',
        format: 'GZIP_JSON',
      },
    }),
  });
  const text = await res.text();
  if (res.status === 425) {
    const existing = amazonDuplicateReportId((() => {
      try { return JSON.parse(text)?.detail; } catch { return text; }
    })());
    if (existing) return existing;
    throw new Error(`Amazon ${spec.reportTypeId} create → 425 duplicate with no report id: ${text.slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`Amazon ${spec.reportTypeId} create → ${res.status}: ${text.slice(0, 500)}`);
  let body;
  try { body = JSON.parse(text); } catch {
    throw new Error(`Amazon ${spec.reportTypeId} create: non-JSON response: ${text.slice(0, 200)}`);
  }
  if (!body.reportId) throw new Error(`Amazon ${spec.reportTypeId} create: no reportId in response`);
  return String(body.reportId);
}

/** Ask Amazon for the status of one report. */
async function amazonReportStatus(host, headers, reportId, label) {
  return fetchJsonOrThrow(
    `${host}/reporting/reports/${encodeURIComponent(reportId)}`,
    { headers: { ...headers, Accept: 'application/vnd.getasyncreportresponse.v3+json' } },
    `Amazon ${label} status`,
  );
}

/** Poll a WHOLE BATCH of reports to completion, together.
 *
 * Together, not one after another, and that is the difference between a sync
 * that finishes and one that does not. Amazon builds a report in roughly two
 * to ten minutes and builds requested reports concurrently at its end, so
 * polling report 1 to completion before creating report 2 would make a first
 * import -- three ad products across four 30-day chunks, twelve reports --
 * take twelve build times in series, hours rather than minutes, and well past
 * any job timeout. Every report is therefore created first (by the caller)
 * and this loop asks after all of the outstanding ones each pass, so the
 * batch costs about ONE build time.
 *
 * Reports still PENDING or PROCESSING when the attempts run out are returned
 * as `pending`, NOT as failures: Amazon keeps building them, and the next run
 * collapses onto the same report through the 425 duplicate path. Saying
 * "pending" is what keeps a partial import distinguishable from a complete
 * one; calling it a failure would make a slow Amazon look like a broken one.
 */
export async function pollAmazonReports(host, headers, jobs, {
  attempts = 40, intervalMs = 15_000, sleepFn = sleep,
} = {}) {
  const done = [];
  const failed = [];
  let outstanding = [...jobs];

  for (let i = 0; i < attempts && outstanding.length; i += 1) {
    // Every pass but the first waits BEFORE asking: a report created
    // milliseconds ago is never ready, but asking once immediately costs one
    // request and saves a whole interval when Amazon has a cached report.
    if (i > 0) await sleepFn(intervalMs);
    const stillWaiting = [];
    for (const job of outstanding) {
      let data;
      try {
        data = await amazonReportStatus(host, headers, job.reportId, job.label);
      } catch (err) {
        // A status call that fails is not a failed report. Keep waiting: a
        // 429 or a blip here would otherwise discard a report that Amazon is
        // still building and has already been paid for.
        stillWaiting.push(job);
        job.lastStatusError = err.message;
        continue;
      }
      if (data.status === 'COMPLETED') {
        if (!data.url) {
          failed.push({ ...job, error: `report ${job.reportId} completed with no download url` });
          continue;
        }
        done.push({ ...job, url: data.url });
      } else if (data.status === 'FAILED') {
        failed.push({ ...job, error: `report ${job.reportId} failed: ${data.failureReason || 'no reason given'}` });
      } else {
        stillWaiting.push(job);
      }
    }
    outstanding = stillWaiting;
  }

  return { done, failed, pending: outstanding };
}

/** Download and parse one finished report.
 *
 * The body is gzip whatever the headers say -- `format: GZIP_JSON` is the only
 * format the API offers -- and the pre-signed URL carries no credentials of
 * ours, so it is fetched WITHOUT the Amazon auth headers. Sending them would
 * be sending our bearer token to a storage URL that never asked for it.
 * DecompressionStream is used rather than node:zlib because this module is
 * also bundled into a Deno edge function; both runtimes have it. */
export async function downloadAmazonReport(url, label = 'report') {
  const res = await fetchWithRetry(url, {});
  if (!res.ok) throw new Error(`Amazon ${label} download → ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // A gzip member always starts 1f 8b. Anything else is decoded as text, so a
  // plain-JSON answer, or an error page, is reported by the parse below
  // rather than failing as a corrupt stream.
  const text = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? await new Response(
      new Response(bytes).body.pipeThrough(new DecompressionStream('gzip')),
    ).text()
    : new TextDecoder().decode(bytes);
  let rows;
  try { rows = JSON.parse(text); } catch {
    throw new Error(`Amazon ${label}: report body was not JSON: ${text.slice(0, 200)}`);
  }
  if (!Array.isArray(rows)) throw new Error(`Amazon ${label}: report body was not an array of rows`);
  return rows;
}

/** [startDate, endDate] chunks of at most chunkDays, clamped to Amazon's
 * lookback. Returns an empty list when the whole window is older than the
 * lookback, which is a window with nothing left to ask for rather than an
 * error. */
export function amazonAdsWindows(window, { now = new Date(), chunkDays = AMAZON_ADS_CHUNK_DAYS,
  lookbackDays = AMAZON_ADS_LOOKBACK_DAYS } = {}) {
  const earliest = isoDateOnly(addDays(new Date(`${pacificDateOnly(now)}T00:00:00Z`), -(lookbackDays - 1)));
  const startDate = window.startDate < earliest ? earliest : window.startDate;
  if (startDate > window.endDate) return [];
  const out = [];
  const endAll = new Date(`${window.endDate}T00:00:00Z`);
  for (let s = new Date(`${startDate}T00:00:00Z`); s <= endAll;) {
    const e = new Date(Math.min(s.getTime() + (chunkDays - 1) * 86400000, endAll.getTime()));
    out.push({ startDate: isoDateOnly(s), endDate: isoDateOnly(e) });
    s = new Date(e.getTime() + 86400000);
  }
  return out;
}

/** Daily campaign rows for every Sponsored Ads product on one profile.
 *
 * A product the advertiser does not run is not a failure: a seller with no
 * Sponsored Brands campaigns is an ordinary account, and one refusal from a
 * product it never used must not cost it the Sponsored Products spend it does
 * have. So per-product failures are collected and returned, and this throws
 * only when EVERY product failed -- which is what a bad token, the wrong
 * region or a revoked profile looks like.
 *
 * Returns { rows, errors?, pending?, windows } rather than a bare array,
 * because "no rows" has two very different meanings here -- an advertiser who
 * spent nothing, and a report Amazon has not finished building -- and the
 * caller has to be able to tell them apart. */
export async function fetchAmazonAdsRows(connection, env, window, {
  reports = AMAZON_ADS_REPORTS, now = new Date(), sleepFn = sleep,
  pollAttempts, pollIntervalMs,
} = {}) {
  const accessToken = connection.access_token;
  if (!accessToken) throw new Error('No access token stored on connection');
  if (!connection.amazon_profile_id) throw new Error('amazon_profile_id not configured on connection');
  const clientId = env?.AMAZON_ADS_CLIENT_ID;
  if (!clientId) throw new Error('AMAZON_ADS_CLIENT_ID not set');

  const host = amazonAdsHost(connection.amazon_region);
  const headers = amazonHeaders({ accessToken, clientId, profileId: connection.amazon_profile_id });
  const chunks = amazonAdsWindows(window, { now });

  // Phase 1 — create every report. A product whose FIRST chunk is refused is
  // not asked for the rest: an unsupported reportTypeId or a product the
  // account cannot use refuses every chunk identically, and asking three more
  // times only spends rate limit to learn the same thing.
  const jobs = [];
  const errors = new Map();
  for (const spec of reports) {
    for (const chunk of chunks) {
      try {
        const reportId = await createAmazonReport(host, headers, spec, chunk.startDate, chunk.endDate);
        jobs.push({ spec, chunk, reportId, label: spec.reportTypeId });
      } catch (err) {
        if (!errors.has(spec.key)) errors.set(spec.key, `${spec.reportTypeId}: ${err.message}`);
        break;
      }
    }
  }

  // Phase 2 — wait for all of them at once.
  const { done, failed, pending } = await pollAmazonReports(host, headers, jobs, {
    sleepFn,
    ...(pollAttempts ? { attempts: pollAttempts } : {}),
    ...(pollIntervalMs ? { intervalMs: pollIntervalMs } : {}),
  });
  for (const f of failed) {
    if (!errors.has(f.spec.key)) errors.set(f.spec.key, `${f.spec.reportTypeId}: ${f.error}`);
  }

  // Phase 3 — download, parse, map.
  const rows = [];
  const claimedBy = new Map(); // campaignId|day -> the ad product that reported it
  for (const job of done) {
    const { spec } = job;
    let reportRows;
    try {
      reportRows = await downloadAmazonReport(job.url, spec.reportTypeId);
    } catch (err) {
      if (!errors.has(spec.key)) errors.set(spec.key, `${spec.reportTypeId}: ${err.message}`);
      continue;
    }
    for (const r of reportRows) {
      const day = String(r.date ?? '').slice(0, 10);
      const campaignId = r.campaignId == null ? null : String(r.campaignId);
      const identity = `${campaignId}|${day}`;
      const claimed = claimedBy.get(identity);
      if (claimed && claimed !== spec.adProduct) {
        // See note 2 at the top of this section: two ad products reporting one
        // campaign on one day would collapse into a single stored row and
        // lose one product's spend. Amazon's model forbids it, so if it ever
        // happens it is a contract change worth failing on, not deduplicating.
        throw new Error(
          `Amazon campaign ${campaignId} on ${day} was reported by both ${claimed} and ${spec.adProduct}`,
        );
      }
      claimedBy.set(identity, spec.adProduct);
      rows.push({
        accountId: String(connection.amazon_profile_id),
        accountName: connection.display_name ?? null,
        day,
        campaignId,
        campaignName: r.campaignName,
        impressions: r.impressions,
        clicks: r.clicks,
        spend: r.cost,
        conversions: r[spec.conversionsColumn],
        conversionValue: r[spec.conversionValueColumn],
      });
    }
  }

  if (errors.size === reports.length) {
    throw new Error(`Amazon Ads: every ad product failed — ${[...errors.values()].join('; ')}`);
  }
  return {
    rows,
    ...(errors.size ? { errors: [...errors.values()] } : {}),
    ...(pending.length
      ? { pending: pending.map((p) => `${p.label} ${p.chunk.startDate}..${p.chunk.endDate}`) }
      : {}),
    windows: chunks.length,
  };
}

// ── GA4 ─────────────────────────────────────────────────────────────────────

export async function fetchGa4Rows(connection, accessToken, window) {
  if (!connection.ga4_property_id) throw new Error('ga4_property_id not configured on connection');
  const prop = String(connection.ga4_property_id).replace(/^properties\//, '');

  const rows = [];
  let offset = 0;
  const limit = 10000;
  let total = Infinity;

  while (offset < total) {
    const data = await fetchJsonOrThrow(
      `https://analyticsdata.googleapis.com/v1beta/properties/${prop}:runReport`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dateRanges: [{ startDate: window.startDate, endDate: window.endDate }],
          dimensions: [{ name: 'date' }, { name: 'sessionDefaultChannelGroup' }],
          metrics: [{ name: 'sessions' }, { name: 'keyEvents' }, { name: 'totalRevenue' }],
          limit: String(limit),
          offset: String(offset),
        }),
      },
      'GA4 runReport',
    );
    total = Number(data.rowCount ?? 0);
    for (const r of data.rows ?? []) {
      const dims = (r.dimensionValues ?? []).map((d) => d.value);
      const mets = (r.metricValues ?? []).map((m) => m.value);
      const raw = String(dims[0] ?? ''); // YYYYMMDD
      const day = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
      rows.push({
        accountId: prop,
        accountName: connection.display_name ?? null,
        day,
        campaignId: null,
        // GA4 has no campaigns in this cut — channel group fills the campaign
        // slot so the row identity stays day × property × channel.
        campaignName: dims[1] ?? null,
        sessions: mets[0],
        conversions: mets[1],
        conversionValue: mets[2],
      });
    }
    offset += limit;
    if (!(data.rows ?? []).length) break;
  }
  return rows;
}

/** Upsert that survives a database where the OPTIONAL columns do not exist yet.
 *
 * The gap this closes is real and routine here: code merges, and the migration
 * is applied afterwards. In between, a payload naming `reach` is rejected by
 * PostgREST for the WHOLE batch ("Could not find the 'reach' column ... in the
 * schema cache"), which would stop the nightly marketing sync writing spend at
 * all -- a new column taking down the feed it was supposed to enrich.
 *
 * So: try with them, and exactly once, on an error that names one of those
 * columns, strip them and write the row that the old schema does accept. Any
 * other failure is rethrown untouched -- this must not swallow a real write
 * error. */
async function upsertAllowingMissingColumns(supabase, table, rows, onConflict, optionalCols) {
  try {
    return await upsertInChunks(supabase, table, rows, onConflict);
  } catch (err) {
    const msg = String(err?.message || '');
    const missing = optionalCols.filter((c) => new RegExp(`['"\\b]${c}['"\\b]`).test(msg));
    const looksLikeMissingColumn = /column|schema cache|PGRST204|42703/i.test(msg);
    if (!missing.length || !looksLikeMissingColumn) throw err;
    console.warn(`[warn] ${table}: writing without ${missing.join(', ')} (migration not applied yet):`, msg);
    const stripped = rows.map((r) => {
      const copy = { ...r };
      for (const c of optionalCols) delete copy[c];
      return copy;
    });
    return upsertInChunks(supabase, table, stripped, onConflict);
  }
}

// ── Meta custom conversions (additive side-table) ───────────────────────────
//
// Everything below writes ONLY meta_custom_conversion_daily and
// meta_custom_conversions. It never touches marketing_kpis_daily or
// meta_ad_performance_daily, and every call site wraps it so a failure here
// cannot fail a sync: the worst case is that custom conversions are missing
// for a night, which is exactly where SILO stood before this existed.

/** Long-format rows for one pass's raw insights. `level` says which pass they
 * came from -- campaign-grain and ad-grain rows describe the SAME conversions
 * over the same spend, so a consumer picks one level and never sums both. */
export function customConversionRows(connection, rawRows, { level, syncedAt, batchId }) {
  const out = [];
  for (const r of rawRows ?? []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r?.day ?? ''))) continue;
    const objectId = level === 'ad' ? r.adId : (r.campaignId ?? r.campaignName);
    if (objectId == null) continue;
    for (const c of r.customConversions ?? []) {
      // Every entry Meta RETURNED is written, including an explicit zero.
      // "Not reported" is already expressed by the action_type being absent
      // from actions[] -- collectCustomConversions only emits what came back
      // -- so there is nothing left here to filter. An explicit zero is a
      // restatement: Meta re-reporting a day it had credited with 5 as 0 must
      // overwrite that 5 under the same identity hash, and dropping the zero
      // would leave the stale 5 on the page and in every report forever.
      out.push({
        company_entity_id: connection.company_entity_id,
        connection_id: connection.id,
        account_id: r.accountId != null ? String(r.accountId) : null,
        day_date: r.day,
        level,
        campaign_id: r.campaignId != null ? String(r.campaignId) : null,
        campaign_name: r.campaignName ?? null,
        adset_id: r.adsetId != null ? String(r.adsetId) : null,
        adset_name: r.adsetName ?? null,
        ad_id: level === 'ad' ? String(r.adId) : null,
        ad_name: level === 'ad' ? (r.adName ?? null) : null,
        action_type: c.actionType,
        custom_conversion_id: c.customConversionId,
        conversions: num(c.conversions),
        conversion_value: num(c.conversionValue),
        // Identity only, like every other table here: company x level x
        // account x object x day x action_type. Meta restates these numbers
        // for weeks, so a restatement must update in place.
        row_hash: hashRow([
          connection.company_entity_id, 'meta_custom_conv', level,
          r.accountId, objectId, r.day, c.actionType,
        ]),
        source: PLATFORM_SOURCES.meta_ads,
        synced_at: syncedAt,
        sync_batch_id: batchId || null,
      });
    }
  }
  return out;
}

/** The id -> name lookup. Separate request, separate failure: a token without
 * ads_read, an account that refuses the edge, or a Meta outage leaves the
 * names table untouched and the view falls back to showing the id. */
export async function fetchMetaCustomConversionNames(connection) {
  const token = connection.access_token;
  const acct = connection.meta_ad_account_id;
  if (!token || !acct) return [];
  const rows = [];
  let url = `https://graph.facebook.com/${META_API_VERSION}/${String(acct)}/customconversions?` + new URLSearchParams({
    fields: 'id,name,custom_event_type,is_archived',
    limit: '200',
    access_token: token,
  }).toString();
  while (url) {
    const data = await fetchMetaJsonOrThrow(url, {}, 'Meta custom conversions');
    for (const c of data.data ?? []) {
      if (c?.id == null) continue;
      rows.push({
        customConversionId: String(c.id),
        name: c.name ?? null,
        customEventType: c.custom_event_type ?? null,
        isArchived: c.is_archived === true,
      });
    }
    url = data.paging?.next ?? null;
  }
  return rows;
}

/** Write one pass's custom conversions and (best effort) their names.
 *
 * Returns a report rather than throwing. The caller logs it; nothing upstream
 * branches on it, so an older database without the migration applied, a
 * permission error, or a Meta refusal all degrade to zero rows written and a
 * warning, leaving spend/purchases/ROAS untouched. */
export async function writeMetaCustomConversions(supabase, connection, rawRows, {
  level, syncedAt, batchId, withNames = true,
} = {}) {
  const report = { level, rows: 0, names: 0, warning: null };
  try {
    const rows = customConversionRows(connection, rawRows, { level, syncedAt, batchId });
    if (rows.length) {
      report.rows = await upsertInChunks(
        supabase, 'meta_custom_conversion_daily',
        dedupeOnConflictKey(rows, 'row_hash', `meta_custom_conversion_daily (${level})`),
        'row_hash',
      );
    }
  } catch (err) {
    report.warning = `custom conversions not stored: ${err.message}`;
    console.warn('[warn] Meta custom conversions not stored:', err.message);
  }
  if (!withNames) return report;
  try {
    const names = await fetchMetaCustomConversionNames(connection);
    if (names.length) {
      report.names = await upsertInChunks(supabase, 'meta_custom_conversions', names.map((n) => ({
        company_entity_id: connection.company_entity_id,
        custom_conversion_id: n.customConversionId,
        connection_id: connection.id,
        account_id: connection.meta_ad_account_id != null ? String(connection.meta_ad_account_id) : null,
        name: n.name,
        custom_event_type: n.customEventType,
        is_archived: n.isArchived,
        synced_at: syncedAt,
      })), 'company_entity_id,custom_conversion_id');
    }
  } catch (err) {
    // Names are a label, not the measurement. Losing them leaves the numbers
    // readable as "Custom conversion <id>".
    const msg = `custom conversion names not refreshed: ${err.message}`;
    report.warning = report.warning ? `${report.warning}; ${msg}` : msg;
    console.warn('[warn] Meta custom conversion names not refreshed:', err.message);
  }
  return report;
}

// ── Snapchat Ads ────────────────────────────────────────────────────────────
//
// Snap's Marketing API is synchronous like TikTok's and token-refreshed like
// Google's and Amazon's: an access token lasts sixty minutes, so a fresh one
// is minted from the stored refresh token on every run.
//
// FOUR FACTS BELOW ARE SNAP'S, and none of them is visible from the call
// site. All four come from Snap's own Ads API reference (developers.snap.com,
// read 2026-12-14):
//
//   1. MONEY COMES BACK IN MICRO-CURRENCY. `spend` and
//      `conversion_purchases_value` are integers where 1,000,000 is one unit
//      of the ad account's currency. Storing them unconverted would report a
//      $1,000 day as a billion dollars -- it would not look like a rounding
//      error, it would look like a working connector with numbers nobody can
//      explain. Every other platform here reports currency directly (Google's
//      cost_micros is the one other exception, and it is divided at the same
//      place), so the division belongs in the fetcher, once.
//   2. A DAY-GRANULARITY REQUEST MUST FALL INSIDE 31 DAYS. That is the
//      documented cap on the synchronous stats resources (HOUR is 7 days).
//      The nightly asks for 30 and so never meets it, but the first-connect
//      bootstrap asks for BOOTSTRAP_DEFAULTS.adsDaysBack (730) -- that
//      request would come back as a Snap error and import nothing, which is
//      exactly how TikTok's card sat empty before chunking (see
//      fetchTiktokAdsRows). The 31 days is a limit on each RANGE, not on how
//      far back Snap will go.
//   3. start_time MUST BE MIDNIGHT IN THE AD ACCOUNT'S OWN TIMEZONE. Snap
//      refuses a DAY request whose bounds are not aligned to that day
//      boundary, and "midnight UTC" is not it for any account outside UTC.
//      So the offset is computed for the ad account's zone on each boundary
//      date -- which is also why the zone is a column on the connection and
//      not a key in `meta`: the sync needs it to make a single call. A row
//      that predates the picker writing it is self-healed by asking Snap for
//      the ad account, rather than guessing a zone and silently fetching the
//      wrong days.
//   4. STATS CARRY IDS, NEVER NAMES. The campaign name is on the campaign
//      object, so it is fetched separately and joined. A failed name lookup
//      is NOT a failed sync: the numbers are real and the campaign is still
//      identified by its id, the same rule TikTok's advertiser names follow.
//
// Rate limits are 20 requests/second per app and 10 per access token, so the
// chunk loop paces itself; a nightly's handful of requests is never near it,
// but a 730-day first import is 24 chunks plus paging.

export const SNAPCHAT_API_BASE = 'https://adsapi.snapchat.com/v1';
export const SNAPCHAT_TOKEN_URL = 'https://accounts.snapchat.com/login/oauth2/access_token';

/** Days per stats request. Snap documents the cap on a DAY-granularity
 * request as "within 31 days", and `end_time` is EXCLUSIVE -- so a chunk of 31
 * sends end_time exactly 31 days after start_time and sits on the boundary,
 * passing or failing on whether Snap's own check reads `<= 31 days` or
 * `< 31 days`. Which it is cannot be read off the documentation, and getting
 * it wrong fails a first import outright rather than degrading, so the chunk
 * stays one day under the cap: 30 is safe under either reading. The cost is
 * one extra request per month of history (25 instead of 24 for two years),
 * which is nothing against the 20/second the app is allowed. */
export const SNAPCHAT_DAY_CHUNK_DAYS = 30;

/** The metrics asked for, richest first.
 *
 * Snap serves conversion metrics only where the account has a configured
 * conversion source (a Snap Pixel or an app). An account without one answers
 * the conversion fields with an error rather than with zeroes, which would
 * take SPEND down with it -- and spend is the number SILO cannot do without.
 * So the richer set is tried first and the narrower one is the fallback, with
 * the fall recorded as a warning rather than passed off as a complete import.
 */
export const SNAPCHAT_FIELD_SETS = Object.freeze([
  'impressions,swipes,spend,conversion_purchases,conversion_purchases_value',
  'impressions,swipes,spend',
]);

/** Is this error Snap REFUSING THE CONVERSION FIELDS, and nothing else?
 *
 * The fallback below drops to a field set without purchases, which is only
 * ever the right answer to one question. Without this test ANY stats error
 * took the fall: one 503 on page two, a token that aged out mid-import, a
 * non-JSON body. And because the fall is sticky for the rest of the run, every
 * remaining row would then be written with the `not null default 0` conversion
 * columns at zero, UPSERTING OVER the real purchase figures already stored for
 * that window -- a single transient 503 zeroing a month of Snapchat ROAS and
 * reporting success. fetchWithRetry retries 429s and network faults and
 * nothing else, so those errors do reach here.
 *
 * Discriminated by message, the way isMetaUnknownFieldError does it for Meta's
 * own field fallback in this file: a 4xx that is not an auth or rate refusal
 * AND names one of the conversion fields.
 */
export function snapchatFieldRefusal(err) {
  const msg = String(err?.message || err || '');
  const status = Number(/\u2192\s*(\d{3})\b/.exec(msg)?.[1] || 0);
  if (status < 400 || status >= 500) return false;
  // 401/403 mean reconnect and 429 means slow down. Neither is answered by
  // asking for fewer metrics, and treating one as such hides a dead
  // connection behind a cheerful "imported without purchases".
  if (status === 401 || status === 403 || status === 429) return false;
  return /conversion_purchases/i.test(msg);
}

/** Micro-currency to currency. Snap sends an integer where 1e6 is one unit. */
export function snapchatMicros(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n / 1e6 : 0;
}

/** The zone's UTC offset in MINUTES at the instant `at`. */
function zoneOffsetMinutes(at, timeZone) {
  // en-CA gives YYYY-MM-DD and a 24-hour clock, so the wall clock parses back
  // as a plain timestamp. Reading that AS IF it were UTC and subtracting the
  // real instant is the offset -- the only way Intl exposes it for an
  // arbitrary moment.
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second),
  );
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** `YYYY-MM-DDT00:00:00±HH:MM` -- midnight on `date` in `timeZone`.
 *
 * Fact 3 above, and the offset has to be the one in force AT THAT LOCAL
 * MIDNIGHT, not the one in force at some arbitrary hour of that date. Sampling
 * it at noon UTC is wrong on every transition date: for America/Los_Angeles,
 * noon UTC on 2026-03-08 is already PDT, so noon's -07:00 written against
 * 00:00 names 23:00 on the 7th, and the window silently covers the wrong days.
 * Verified against real zone data, not reasoned about -- the transition dates
 * are in the tests.
 *
 * So the instant is SOLVED for, the standard two-pass way: guess with the
 * offset at UTC midnight, correct with the offset at the guessed instant. The
 * second pass is what lands on the right side of a transition, and a third
 * would change nothing, because a zone shifts at most once in a day.
 */
export function snapchatDayBoundary(date, timeZone) {
  const day = String(date).slice(0, 10);
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  let offset = zoneOffsetMinutes(new Date(utcMidnight), timeZone);
  offset = zoneOffsetMinutes(new Date(utcMidnight - offset * 60000), timeZone);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${day}T00:00:00${sign}${hh}:${mm}`;
}

/** Exchange a stored refresh token for an access token (sixty minutes). */
export async function refreshSnapchatAccessToken(env, refreshToken) {
  if (!env?.SNAPCHAT_CLIENT_ID || !env?.SNAPCHAT_CLIENT_SECRET) {
    throw new Error('SNAPCHAT_CLIENT_ID / SNAPCHAT_CLIENT_SECRET not set');
  }
  const data = await fetchJsonOrThrow(SNAPCHAT_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: env.SNAPCHAT_CLIENT_ID,
      client_secret: env.SNAPCHAT_CLIENT_SECRET,
    }).toString(),
  }, 'Snapchat token refresh');
  if (!data.access_token) throw new Error('Snapchat token refresh: no access_token in response');
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + (Number(data.expires_in) || 3600) * 1000).toISOString(),
    // Snap MAY rotate the refresh token on a refresh. When it sends a new one
    // the old one is not guaranteed to keep working, so it is handed back for
    // the caller to persist; when it sends none the stored one still stands.
    refreshToken: data.refresh_token || null,
  };
}

/** The ad account's own record -- used for its timezone (fact 3). */
export async function fetchSnapchatAdAccount(accessToken, adAccountId) {
  const data = await fetchJsonOrThrow(
    `${SNAPCHAT_API_BASE}/adaccounts/${encodeURIComponent(adAccountId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    'Snapchat ad account',
  );
  const row = (data?.adaccounts ?? [])[0]?.adaccount ?? null;
  return row;
}

/** id → name for every campaign in the account, or null if Snap refused.
 *
 * Fact 4: a name is a label, never the measurement, so this returns null
 * instead of throwing and the rows keep their campaign ids.
 */
export async function fetchSnapchatCampaignNames(accessToken, adAccountId, { maxPages = 100 } = {}) {
  const names = new Map();
  let url = `${SNAPCHAT_API_BASE}/adaccounts/${encodeURIComponent(adAccountId)}/campaigns?limit=200`;
  try {
    for (let page = 0; url && page < maxPages; page++) {
      const data = await fetchJsonOrThrow(
        url, { headers: { Authorization: `Bearer ${accessToken}` } }, 'Snapchat campaigns',
      );
      for (const entry of data?.campaigns ?? []) {
        const c = entry?.campaign ?? {};
        if (c.id) names.set(String(c.id), c.name == null ? null : String(c.name));
      }
      url = data?.paging?.next_link || null;
    }
  } catch (err) {
    console.warn(`[warn] Snapchat campaign names not read, rows keep their ids: ${err.message || err}`);
    return null;
  }
  return names;
}

/** Snapchat daily campaign rows: chunked, paged, micros converted.
 *
 * Returns `{ rows, warning }` rather than bare rows, because a conversion
 * field set Snap refused is a PARTIAL import that must be distinguishable
 * from a complete one -- the same shape fetchAmazonAdsRows uses, and for the
 * same reason.
 */
export async function fetchSnapchatAdsRows(connection, window, {
  chunkDays = SNAPCHAT_DAY_CHUNK_DAYS, pauseMs = 120, onTimezoneResolved = null,
} = {}) {
  const token = connection.access_token;
  if (!token) throw new Error('No access token stored on connection');
  const adAccountId = connection.snapchat_ad_account_id;
  if (!adAccountId) throw new Error('snapchat_ad_account_id not configured on connection');

  // Fact 3. The column is the cache; asking Snap is the self-heal for a row
  // written before the picker stored it.
  let timeZone = connection.snapchat_timezone || null;
  if (!timeZone) {
    const account = await fetchSnapchatAdAccount(token, adAccountId);
    timeZone = account?.timezone || null;
    if (!timeZone) {
      throw new Error('Snapchat ad account reports no timezone — a DAY request cannot be aligned without it');
    }
    // Write it back, so this is a heal and not an extra request on every run
    // for the rest of the connection's life. A caller that cannot persist
    // passes no callback and simply pays the lookup.
    if (onTimezoneResolved) await onTimezoneResolved(timeZone);
  }

  const names = await fetchSnapchatCampaignNames(token, adAccountId);
  const rows = [];
  const warnings = [];
  // Which field set is in force. Once Snap has refused the conversion fields
  // for this account it refuses them for every chunk, so the fall is sticky:
  // re-asking 24 times during a first import would cost 24 refusals to learn
  // the same thing.
  let fieldSetIndex = 0;
  const endAll = new Date(`${window.endDate}T00:00:00Z`);

  for (let s = new Date(`${window.startDate}T00:00:00Z`); s <= endAll;) {
    // Snap's end_time is EXCLUSIVE, so a chunk covering N days ends on the
    // boundary of day N+1. The inclusive last day is one less, which is what
    // the next chunk starts after.
    const lastDay = new Date(Math.min(s.getTime() + (chunkDays - 1) * 86400000, endAll.getTime()));
    const startTime = snapchatDayBoundary(isoDateOnly(s), timeZone);
    const endTime = snapchatDayBoundary(isoDateOnly(addDays(lastDay, 1)), timeZone);

    // Built from the parameters, never patched as text: after a refusal the
    // chunk restarts from its FIRST page with the narrower field set, rather
    // than rewriting `fields=` inside whatever URL was in hand. That URL may
    // be a `paging.next_link` SNAP built, with its own escaping, where a
    // string replace would silently no-op -- the same rich request would be
    // retried, its second refusal would find no set left, and a recoverable
    // partial import would become a hard sync failure.
    const statsUrl = (fieldSet) => `${SNAPCHAT_API_BASE}/adaccounts/${encodeURIComponent(adAccountId)}/stats?`
      + new URLSearchParams({
        granularity: 'DAY',
        breakdown: 'campaign',
        fields: fieldSet,
        start_time: startTime,
        end_time: endTime,
        limit: '200',
      }).toString();

    let url = statsUrl(SNAPCHAT_FIELD_SETS[fieldSetIndex]);
    // The breakdown's rows and the ad account's own rows are kept APART for
    // the whole chunk and only one set is kept, because the fallback below is
    // decided per PAGE while the answer is paged (limit 200). An account with
    // more than 200 campaigns can answer page 1 with real per-campaign days
    // and a later page with 200 campaigns that had no delivery; a per-page
    // fallback then adds the ACCOUNT's own daily totals beside page 1's
    // per-campaign rows for the same days, under a different row_hash, and
    // anything summing marketing_kpis_daily by account and day counts the
    // spend twice. So: if ANY breakdown entity in this chunk had days, the
    // account series is dropped.
    const fromBreakdown = [];
    const fromAccount = [];

    while (url) {
      let data;
      try {
        data = await fetchJsonOrThrow(
          url, { headers: { Authorization: `Bearer ${token}` } }, 'Snapchat stats',
        );
      } catch (err) {
        // Only the conversion fields are optional, and only the FIRST set has
        // them: a refusal on the narrow set is a real failure and is thrown.
        // And ONLY a refusal OF THOSE FIELDS is answered by asking for fewer
        // of them -- see snapchatFieldRefusal. Anything else (a 500, a token
        // that aged out mid-import, a non-JSON body) is thrown, because
        // falling would write this account's conversions as zero for the rest
        // of the run and upsert those zeros over figures already stored.
        if (fieldSetIndex + 1 < SNAPCHAT_FIELD_SETS.length && snapchatFieldRefusal(err)) {
          warnings.push('conversion metrics not available for this ad account,'
            + ' spend and delivery imported without purchases'
            + ` (${String(err.message || err).slice(0, 160)})`);
          fieldSetIndex += 1;
          // Back to page 1 of this chunk -- and the pages already read under
          // the RICH set are dropped first. They carry real purchase figures
          // for days the narrow re-read will report again without any, and
          // dedupeOnConflictKey keeps the LAST row for a conflict key, so
          // leaving them in hands the upsert the zeros. Dropping them means
          // the whole chunk is stored from one field set, consistently. The
          // chunk's rows are still in the two sinks below, not in `rows`, so
          // emptying the sinks is what drops them.
          fromBreakdown.length = 0;
          fromAccount.length = 0;
          url = statsUrl(SNAPCHAT_FIELD_SETS[fieldSetIndex]);
          continue;
        }
        throw err;
      }

      // SNAP SAYS "ERROR" WITH HTTP 200.
      //
      // `request_status` and the per-entry `sub_request_status` are Snap's own
      // verdict on the request, and they are not the HTTP code:
      // fetchJsonOrThrow has nothing to throw on. Left unread, a refused
      // request parsed as an answer with no days in it and the orchestrator
      // stamped the connection `ok: true` with no warning -- the same silent
      // zero this function was just fixed for, by a second route. A refusal is
      // thrown, so it reaches the sync as a failure that names itself, and a
      // refusal of the conversion fields still falls to the narrower set
      // through the catch above.
      const requestStatus = String(data?.request_status ?? '').toUpperCase();
      if (requestStatus && requestStatus !== 'SUCCESS') {
        // "200" on purpose: this IS the HTTP code Snap sent, and the field
        // fallback only answers a 4xx, so a refusal arriving this way fails
        // the sync loudly with Snap's own wording rather than being guessed at
        // as a conversion-field refusal we have never actually seen.
        const why = String(data?.debug_message ?? '');
        // A conversion-field refusal delivered THIS way still falls to the
        // narrower set rather than failing the account outright. The 4xx shape
        // is the only one we have seen, and snapchatFieldRefusal cannot answer
        // a 200 -- so without this, the first account Snap answers that way
        // would go from importing spend and delivery without purchases to
        // importing nothing at all.
        if (fieldSetIndex + 1 < SNAPCHAT_FIELD_SETS.length
          && /conversion_purchases/.test(why)) {
          warnings.push('conversion metrics not available for this ad account,'
            + ' spend and delivery imported without purchases'
            + ` (${why.slice(0, 160)})`);
          fieldSetIndex += 1;
          fromBreakdown.length = 0;
          fromAccount.length = 0;
          url = statsUrl(SNAPCHAT_FIELD_SETS[fieldSetIndex]);
          continue;
        }
        throw new Error(`Snapchat stats \u2192 200: request_status ${requestStatus}`
          + `${why ? ` ${why}` : ''}`);
      }

      for (const entry of data?.timeseries_stats ?? []) {
        const subStatus = String(entry?.sub_request_status ?? '').toUpperCase();
        if (subStatus && subStatus !== 'SUCCESS') {
          // Thrown, not warned, and that discards the chunks already read:
          // this function returns `rows` only after the last chunk, so a
          // refusal on the last chunk of a long import costs the whole import.
          // That is the deliberate side the whole fix is on -- a partial
          // import that reports success is the fault being closed here, and
          // the nightly tries again -- but it is the reason to prefer a short
          // window when re-running by hand after one.
          throw new Error(`Snapchat stats \u2192 200: sub_request_status ${subStatus}`
            + `${entry?.debug_message ? ` ${entry.debug_message}` : ''}`);
        }
        const stat = entry?.timeseries_stat ?? {};
        // WHERE THE DAYS ARE WHEN A BREAKDOWN IS ASKED FOR.
        //
        // `breakdown=campaign` does NOT put each campaign in its own
        // `timeseries_stats` entry. Snap answers with ONE entry for the ad
        // ACCOUNT whose `timeseries_stat` carries no `timeseries` of its own,
        // and hangs the per-campaign series off
        // `timeseries_stat.breakdown_stats.campaign[]`, each with its own `id`
        // and `timeseries` (developers.snap.com, Measurement). Reading
        // `stat.timeseries` alone therefore found nothing on every page while
        // `request_status` said SUCCESS -- a live account imported as zero
        // rows and reported as a finished sync, which is what Blake saw on
        // 2026-12-15 against real Snapchat spend.
        //
        // Both shapes are read, because the breakdown is a PARAMETER: a future
        // caller asking without one gets the account's own `timeseries`, and
        // the entity id is then the account's. Any breakdown key is walked
        // rather than `campaign` alone, so a different breakdown still yields
        // its days -- but the entity id is written to `campaign_id` and looked
        // up in the campaign-name map, so asking by ad squad would store squad
        // ids under that name. The request asks for `campaign`; anything else
        // needs that column decided first.
        const series = [];
        const breakdowns = stat.breakdown_stats;
        if (breakdowns && typeof breakdowns === 'object') {
          for (const group of Object.values(breakdowns)) {
            for (const item of Array.isArray(group) ? group : []) {
              series.push({ id: item?.id, points: item?.timeseries });
            }
          }
        }
        // Keyed on POINTS, not on whether a breakdown key was present: a
        // breakdown that answers with entities carrying no `timeseries` would
        // otherwise count as "the breakdown shape was found", skip the
        // account's own series, and yield nothing -- the same invisible
        // failure, one level down. Both sets are collected; which one is kept
        // is settled once, at the end of the chunk.
        if (!series.some((x) => (x.points?.length ?? 0) > 0)) {
          series.push({ id: stat.id, points: stat.timeseries, account: true });
        }

        for (const { id: entityId, points, account } of series) {
        const sink = account ? fromAccount : fromBreakdown;
        const campaignId = entityId == null ? null : String(entityId);
        for (const point of points ?? []) {
          const m = point?.stats ?? {};
          sink.push({
            accountId: String(adAccountId),
            accountName: connection.display_name ?? null,
            // start_time already carries the account's own offset, so its
            // date portion IS the account's business day. Reading it as a
            // Date and formatting in UTC would shift a Pacific day back one.
            day: String(point?.start_time ?? '').slice(0, 10),
            campaignId,
            campaignName: names?.get(campaignId) ?? null,
            impressions: m.impressions,
            // A swipe up IS Snap's click: it is the metric Snap's own
            // reporting labels Swipe Ups and the one every CPC here is built
            // on. There is no separate `clicks` field on this resource.
            clicks: m.swipes,
            spend: snapchatMicros(m.spend),
            // When the conversion fields were never asked for these are
             // absent, and marketing_kpis_daily.conversions is `not null
            // default 0` -- so the row stores 0 and a reader cannot tell
            // "Snap refused to report purchases" from "this account converted
            // nothing". The column cannot carry that distinction, so the
            // WARNING must: it rides out on the sync result and the
            // orchestrator stamps it on the connection as
            // meta.last_sync.warning, which is what Integrations renders.
            conversions: m.conversion_purchases,
            conversionValue: snapchatMicros(m.conversion_purchases_value),
          });
        }
        }
      }

      url = data?.paging?.next_link || null;
      if (url && pauseMs) await sleep(pauseMs);
    }

    // One at a time, not a spread: this split exists for accounts with more
    // than 200 campaigns, and 30 days of a few thousand campaigns is 10^5+
    // entries in one sink -- which as call arguments is a RangeError and a
    // failed sync. The code this replaced pushed per row for the same reason.
    for (const r of (fromBreakdown.length ? fromBreakdown : fromAccount)) rows.push(r);

    s = new Date(lastDay.getTime() + 86400000);
    if (s <= endAll && pauseMs) await sleep(pauseMs);
  }

  return { rows, warning: warnings.length ? warnings.join('; ') : null };
}

/** Write a refreshed token back to the connection, and refuse to lose a
 * ROTATED refresh token quietly.
 *
 * The two kinds of credential here fail differently, which is why this is not
 * one fire-and-forget update:
 *
 *   * The ACCESS token is minted fresh by every run. A failed write costs the
 *     next run one extra refresh call and nothing else, so it is logged and
 *     the sync carries on -- failing the whole import over it would be worse
 *     than the fault.
 *   * A ROTATED REFRESH token is the connection's only durable credential, and
 *     Snapchat may replace it on any refresh. If Snap has rotated it and the
 *     write is lost, the row keeps a token Snap may no longer honour: this run
 *     finishes happily on the access token it already holds, reports success,
 *     and the NEXT run cannot refresh at all -- the customer is asked to
 *     reconnect for a fault nobody recorded. So the write is retried, and if
 *     it still cannot be confirmed the error is thrown: the caller marks this
 *     connection's sync failed, which is the honest state.
 *
 * Never writes a null over a stored refresh token; Google, Meta, TikTok and
 * Amazon rotate nothing and take the first path only.
 */
export async function saveRefreshedToken(supabase, connectionId, {
  accessToken, expiresAt, rotatedRefreshToken = null, tries = 3, pauseMs = 250, sleep = null,
} = {}) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let lastError = null;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    const { error } = await supabase
      .from('ad_platform_connections')
      .update({
        access_token: accessToken,
        token_expires_at: expiresAt,
        ...(rotatedRefreshToken ? { refresh_token: rotatedRefreshToken } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', connectionId);
    if (!error) return { saved: true, attempts: attempt };
    lastError = error;
    // Only a rotation is worth waiting for; an access-token write that failed
    // once is not worth three round trips on a nightly.
    if (!rotatedRefreshToken) break;
    if (attempt < tries) await wait(pauseMs * attempt);
  }
  const message = lastError?.message || String(lastError);
  if (rotatedRefreshToken) {
    throw new Error(`Could not save the rotated refresh token: ${message}`);
  }
  console.error(`[warn] could not save the refreshed access token: ${message}`);
  return { saved: false, attempts: tries, error: message };
}

// ── Orchestration entry ─────────────────────────────────────────────────────

export const PLATFORM_SOURCES = {
  google_ads: 'google_ads_api',
  meta_ads: 'meta_ads_api',
  tiktok_ads: 'tiktok_ads_api',
  ga4: 'ga4_api',
  amazon_ads: 'amazon_ads_api',
  snapchat_ads: 'snapchat_ads_api',
};

/** Sync one connection. `env` carries the GOOGLE_*, AMAZON_ADS_* and
 * SNAPCHAT_* secrets; `onTokenRefresh` lets the orchestrator persist a
 * rotated access token back to the row (Google, Amazon and Snapchat all mint
 * a short-lived one per run). Snapchat may also hand back a ROTATED REFRESH
 * token, which arrives as the third argument and must be stored or the next
 * run has no durable credential. */
export async function runConnectionSync(supabase, env, connection, {
  batchId,
  now = new Date(),
  daysBackOverride = null,
  onTokenRefresh = null,
  onTimezoneResolved = null,
  signal,
} = {}) {
  const window = computeWindow(now, daysBackOverride ?? connection.days_back ?? 30);
  const syncedAt = new Date().toISOString();
  const platform = connection.platform;

  let raw;
  let amazonWarning = null;
  let snapchatWarning = null;
  // Held for the product-grain side-write below: a Google access token lasts an
  // hour and refreshing a second time would mint a token the row never stores.
  let googleAccessToken = null;
  if (platform === 'google_ads' || platform === 'ga4') {
    if (!connection.refresh_token) throw new Error('No refresh token — reconnect via OAuth');
    const { accessToken, expiresAt } = await refreshGoogleAccessToken(env, connection.refresh_token);
    if (onTokenRefresh) await onTokenRefresh(accessToken, expiresAt);
    googleAccessToken = accessToken;
    raw = platform === 'google_ads'
      ? await fetchGoogleAdsRows(env, connection, accessToken, window)
      : await fetchGa4Rows(connection, accessToken, window);
  } else if (platform === 'meta_ads') {
    raw = await fetchMetaAdsRows(connection, window, { signal });
  } else if (platform === 'tiktok_ads') {
    raw = await fetchTiktokAdsRows(connection, window);
  } else if (platform === 'amazon_ads') {
    if (!connection.refresh_token) throw new Error('No refresh token — reconnect via OAuth');
    const { accessToken, expiresAt } = await refreshAmazonAccessToken(env, connection.refresh_token);
    if (onTokenRefresh) await onTokenRefresh(accessToken, expiresAt);
    // Amazon reports per ad product, so it answers with the rows AND what it
    // could not read: a product that failed and a window still building. Both
    // ride out on the sync's report instead of being thrown away, because a
    // partial Amazon import must be distinguishable from a complete one.
    const amazon = await fetchAmazonAdsRows(
      { ...connection, access_token: accessToken }, env, window, { now },
    );
    raw = amazon.rows;
    if (amazon.errors) amazonWarning = `ad products not read: ${amazon.errors.join('; ')}`;
    if (amazon.pending) {
      const stillBuilding = `still building at Amazon, will land on the next run: ${amazon.pending.join('; ')}`;
      amazonWarning = amazonWarning ? `${amazonWarning}; ${stillBuilding}` : stillBuilding;
    }
  } else if (platform === 'snapchat_ads') {
    if (!connection.refresh_token) throw new Error('No refresh token — reconnect via OAuth');
    const refreshed = await refreshSnapchatAccessToken(env, connection.refresh_token);
    if (onTokenRefresh) {
      await onTokenRefresh(refreshed.accessToken, refreshed.expiresAt, refreshed.refreshToken);
    }
    // Snapchat answers with the rows AND what it could not read, so a field
    // set it refused rides out on the sync's report rather than being thrown
    // away -- a partial import must be distinguishable from a complete one.
    const snap = await fetchSnapchatAdsRows(
      { ...connection, access_token: refreshed.accessToken }, window,
      { onTimezoneResolved },
    );
    raw = snap.rows;
    if (snap.warning) snapchatWarning = snap.warning;
  } else {
    throw new Error(`Unknown platform: ${platform}`);
  }

  const source = PLATFORM_SOURCES[platform];
  const kpiRows = raw
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.day ?? '')))
    .map((r) => kpiRow(connection, platform, r, { syncedAt, batchId, source }));

  const upserted = await upsertAllowingMissingColumns(
    supabase, 'marketing_kpis_daily',
    dedupeOnConflictKey(kpiRows, 'row_hash', `marketing_kpis_daily (${platform})`),
    'row_hash', ['reach', 'frequency'],
  );

  // Additive side-write, Meta only, AFTER the KPI upsert has already
  // succeeded: custom conversions are a bonus on top of the sync, never a
  // reason for it to fail. writeMetaCustomConversions() returns its own
  // errors instead of throwing, so this cannot change what the sync reports
  // for spend, purchases or ROAS.
  const customConversions = platform === 'meta_ads'
    ? await writeMetaCustomConversions(supabase, connection, raw, {
      level: 'campaign', syncedAt, batchId,
    })
    : null;

  // Product grain, Google only, and FAIL-SOFT for the same reasons Meta's is
  // (runMetaAdLevelSync): it is a THIRD request against the same window, an
  // account may run no shopping or Performance Max campaigns at all, and an
  // account's spend must never be lost because `shopping_performance_view`
  // was refused or the table has not been migrated yet. It runs AFTER the KPI
  // upsert has already succeeded, so it can only add.
  let googleProducts = null;
  if (platform === 'google_ads' && googleAccessToken) {
    try {
      const productRaw = await fetchGoogleProductLevelRows(env, connection, googleAccessToken, window);
      const upsertedProducts = await writeAdProductRows(supabase, connection, 'google_ads', productRaw, {
        syncedAt, batchId, source: PLATFORM_SOURCES.google_ads,
      });
      googleProducts = { rows_fetched: productRaw.length, rows_upserted: upsertedProducts };
    } catch (err) {
      const message = err?.message || String(err);
      console.warn('[warn] Google product-level spend skipped:', message);
      googleProducts = { rows_fetched: 0, rows_upserted: 0, error: message };
    }
  }

  return {
    platform,
    window,
    custom_conversions: customConversions,
    ...(googleProducts ? { product_level: googleProducts } : {}),
    ...(amazonWarning || snapchatWarning ? { warning: amazonWarning || snapchatWarning } : {}),
    rows_fetched: raw.length,
    kpi_rows_upserted: upserted,
    synced_at: syncedAt,
  };
}

// ── Meta creative destination backfill ──────────────────────────────────────
// The nightly (runMetaAdLevelSync) fetches creatives only for ad ids that have
// INSIGHTS ROWS IN ITS WINDOW -- `connection.days_back ?? 30`. That is the
// right scope for a nightly and it is why destination coverage looked thin:
// measured 2026-09-16, 126 of 4,079 stored creatives had been asked about at
// all, 82 resolved, and $5.3M of SHARE spend sat on ads nobody had ever asked
// Meta about. Those ads were not REFUSED, they were never requested.
//
// A destination is a property of the CREATIVE, not of a date, so an old ad can
// be asked about at any time -- as long as it still exists. Some never will:
// POST_DELETED and PRIVACY_CHECK_FAIL creatives are gone at Meta's end, and
// the batch API reports those per item, which fetchMetaAdCreatives already
// skips without narrowing the field set for everyone else.
//
// THREE WRITE RULES, and each exists because the obvious version loses data:
//
//   1. A resolved link is only ever written, never a null over a non-null one.
//      Re-asking about an ad whose asset_feed_spec was refused mid-run would
//      otherwise DESTROY a destination the nightly had already resolved. A
//      null here keeps its established meaning -- "not resolved" -- and never
//      becomes "asked and has none". The preview link (preview_shareable_link)
//      follows the same rule, as 1b below, and so does the nightly.
//   2. `body` is written only when it came back non-null. The page-post pass
//      degrades gracefully (a missing scope, a deleted post) and a blanket
//      full-row upsert would blank the copy that pass had already recovered.
//   3. An ad with no row yet gets the FULL row, because there is nothing to
//      clobber and a partial insert would leave ad_name/object_type null
//      forever -- the nightly would never revisit it either.
//
// Chunks are written before the next is fetched, so a failure keeps what
// landed and the caller can say which ads were covered. Re-running is an
// idempotent upsert on the nightly's own identity (company_entity_id,ad_id).

/** Every ad id the account has, newest first, via a paginated ID-ONLY listing.
 *
 * The account-wide /ads listing is noted above (fetchMetaAdCreatives) as
 * tripping Meta's request-size limits -- that was with full creative fields
 * selected. `fields=id` alone is a different request: it is what pagination is
 * for, and it is the only way to reach ads that never landed in our tables.
 *
 * Returns null (rather than throwing) when the listing fails, so discovery is
 * strictly additive: the caller falls back to the ids it already has instead
 * of losing a backfill to an optional widening step. */
export async function fetchMetaAccountAdIds(connection, { pageSize = 500, maxPages = 200 } = {}) {
  const token = connection.access_token;
  const accountId = connection.meta_ad_account_id;
  if (!token || !accountId) return null;
  const act = String(accountId).startsWith('act_') ? String(accountId) : `act_${accountId}`;
  const ids = [];
  let url = `https://graph.facebook.com/${META_API_VERSION}/${act}/ads`
    + `?fields=id&limit=${pageSize}&access_token=${encodeURIComponent(token)}`;
  let page = 0;
  try {
    for (; url && page < maxPages; page++) {
      const data = await fetchMetaJsonOrThrow(url, {}, 'Meta account ads listing');
      for (const r of data?.data ?? []) if (r?.id) ids.push(String(r.id));
      // paging.next carries its own access_token; absent means the last page.
      url = data?.paging?.next || null;
    }
    // Hitting the page ceiling with a next link still in hand means the walk
    // stopped short. Say so: a QUIETLY truncated listing is how a backfill
    // reports success over a fraction of the account, and this repo has been
    // bitten by exactly that shape before (Page Insights paging, and the
    // 25k-row Search Console pages). Not an error -- the ids collected are
    // real and worth backfilling -- but never silent.
    if (url) {
      console.warn(`[warn] Meta account ad listing stopped at the ${maxPages}-page ceiling`
        + ` (${ids.length} ids); ads beyond it were not enumerated`);
    }
  } catch (err) {
    console.warn(`[warn] Meta account ad listing failed, backfilling stored ids only: ${err.message || err}`);
    return null;
  }
  return [...new Set(ids)];
}

/** Backfill creative destinations for a set of ad ids, chunk by chunk.
 *
 * `knownIds` is the set of ad ids that already have a meta_ad_creatives row;
 * it decides full-row insert vs. partial update per rule 3 above. `onChunk`
 * reports after each chunk is WRITTEN, never before, so a log line means the
 * rows are durable. */
export async function runMetaCreativeBackfill(supabase, connection, {
  adIds,
  knownIds = new Set(),
  chunkSize = 300,
  onChunk = null,
  pauseMs = 0,
} = {}) {
  // No batchId here on purpose: meta_ad_creatives has no sync_batch_id column
  // (that one is on meta_ad_performance_daily), so accepting one would imply a
  // per-row traceability that does not exist. The driver records the batch on
  // the sync_jobs row instead, which is where a run is actually traceable.
  const ids = [...new Set((adIds || []).map(String))];
  const chunksPlanned = Math.ceil(ids.length / chunkSize);
  const result = {
    ads_requested: ids.length,
    chunks_planned: chunksPlanned,
    chunks_completed: 0,
    ads_returned: 0,
    links_resolved: 0,
    link_rows_written: 0,
    body_rows_written: 0,
    preview_rows_written: 0,
    previews_returned: 0,
    new_creative_rows: 0,
    failed: null,
  };

  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const chunkNo = Math.floor(i / chunkSize) + 1;
    try {
      const creatives = await fetchMetaAdCreatives(connection, chunk);
      const syncedAt = new Date().toISOString();

      // Rule 3: never seen before -> full row, nothing to clobber.
      const newRows = creatives
        .filter((c) => !knownIds.has(String(c.adId)))
        .map((c) => ({
          company_entity_id: connection.company_entity_id,
          ad_id: String(c.adId),
          account_id: connection.meta_ad_account_id ?? null,
          ad_name: c.adName,
          campaign_id: c.campaignId != null ? String(c.campaignId) : null,
          adset_id: c.adsetId != null ? String(c.adsetId) : null,
          effective_status: c.effectiveStatus,
          creative_id: c.creativeId != null ? String(c.creativeId) : null,
          thumbnail_url: c.thumbnailUrl,
          body: c.body,
          body_source: c.bodySource ?? null,
          link_url: c.linkUrl ?? null,
          link_url_source: c.linkUrlSource ?? null,
          link_url_tags: c.linkUrlTags ?? null,
          preview_shareable_link: c.previewUrl ?? null,
          title: c.title,
          object_type: c.objectType,
          synced_at: syncedAt,
        }));

      // Rule 1: only RESOLVED links are written back onto an existing row.
      const linkRows = creatives
        .filter((c) => knownIds.has(String(c.adId)) && c.linkUrl)
        .map((c) => ({
          company_entity_id: connection.company_entity_id,
          ad_id: String(c.adId),
          link_url: c.linkUrl,
          link_url_source: c.linkUrlSource,
          link_url_tags: c.linkUrlTags ?? null,
          synced_at: syncedAt,
        }));

      // Rule 1b: only a RETURNED preview link is written back, same as a link.
      const previewRows = creatives
        .filter((c) => knownIds.has(String(c.adId)) && c.previewUrl)
        .map((c) => ({
          company_entity_id: connection.company_entity_id,
          ad_id: String(c.adId),
          preview_shareable_link: c.previewUrl,
        }));

      // Rule 2: only recovered copy is written back.
      const bodyRows = creatives
        .filter((c) => knownIds.has(String(c.adId)) && c.body)
        .map((c) => ({
          company_entity_id: connection.company_entity_id,
          ad_id: String(c.adId),
          body: c.body,
          body_source: c.bodySource ?? null,
        }));

      if (newRows.length) {
        result.new_creative_rows += await upsertInChunks(
          supabase, 'meta_ad_creatives', newRows, 'company_entity_id,ad_id');
      }
      if (linkRows.length) {
        result.link_rows_written += await upsertInChunks(
          supabase, 'meta_ad_creatives', linkRows, 'company_entity_id,ad_id');
      }
      if (bodyRows.length) {
        result.body_rows_written += await upsertInChunks(
          supabase, 'meta_ad_creatives', bodyRows, 'company_entity_id,ad_id');
      }
      if (previewRows.length) {
        result.preview_rows_written += await upsertInChunks(
          supabase, 'meta_ad_creatives', previewRows, 'company_entity_id,ad_id');
      }

      // Counted from what Meta returned, not from what was written: a new row
      // carrying a link is a resolved link too, and it lands in newRows.
      const resolvedHere = creatives.filter((c) => c.linkUrl).length;
      result.ads_returned += creatives.length;
      result.links_resolved += resolvedHere;
      result.previews_returned += creatives.filter((c) => c.previewUrl).length;
      result.chunks_completed += 1;
      if (onChunk) {
        onChunk({
          chunk: chunkNo,
          of: chunksPlanned,
          requested: chunk.length,
          returned: creatives.length,
          resolved: resolvedHere,
          new_rows: newRows.length,
          link_rows: linkRows.length,
          body_rows: bodyRows.length,
          preview_rows: previewRows.length,
        });
      }
      if (pauseMs) await sleep(pauseMs);
    } catch (err) {
      // Everything already written stays written; the caller reports how far
      // it got and exits non-zero. Resuming is just re-running -- the default
      // candidate set excludes ads that now have a link.
      result.failed = { chunk: chunkNo, error: String(err?.message || err).slice(0, 500) };
      break;
    }
  }
  return result;
}

/**
 * The durable record of a connection's LAST sync attempt, for
 * `ad_platform_connections.meta.last_sync`.
 *
 * `sync_jobs` already audits every run, but it carries no connection id --
 * only company and job_type -- so with two Google Ads accounts in one company
 * nothing can say which of them failed. The page needs that, because a failed
 * NIGHTLY sync was invisible everywhere in SILO: the bootstrap band covers
 * only the FIRST import, Test only proves the credential, and the run itself
 * is red in GitHub Actions where no customer looks. A client's feed could go
 * quiet for weeks with Integrations showing nothing wrong.
 *
 * Both writers (the nightly script and ad-platform-sync-run, Sync now) stamp
 * this on success AND on failure, so it always describes the most recent
 * attempt rather than the most recent SUCCESS.
 *
 * The message is scrubbed because it is rendered in the browser: a provider's
 * error text can quote the request it refused, and that request carries the
 * access token.
 */
export function syncOutcome({ at, ok, error = null, clientBlock = null, warning = null, rowsWritten = null }) {
  const stamp = { at, ok: !!ok };
  /* A SUCCESSFUL RUN THAT WROTE NOTHING SAYS SO ON THE CARD.
   *
   * This is not a failure -- the run reached the vendor and was told nothing --
   * but a healthy card over an account with real spend is how a broken import
   * stays invisible: no error, no warning, no "Needs attention", and the only
   * other signal is a toast that lasts fifteen seconds and only on the manual
   * Sync now. Snapchat imported a live account as zero rows for a day that way
   * (2026-12-15). It is stamped as a WARNING, not an error, because an account
   * with no delivery in the window really does return nothing: the card says
   * which two things it can be, and a retry stays on offer.
   *
   * Platform-agnostic on purpose. Nothing about zero rows is Snapchat's. */
  if (ok && rowsWritten != null && Number(rowsWritten) === 0) {
    const zero = 'no daily rows were returned for this window — either no delivery in those days,'
      + ' or an import that needs looking at';
    // PREPENDED, not appended: scrubSyncError ends in a 300-character slice,
    // and the Snapchat conversion-refusal warning alone runs to about 262 of
    // them (it quotes up to 160 characters of the provider's error). Appended,
    // the case most worth reading -- an account that both refuses conversion
    // fields AND returned nothing -- would store this notice cut off
    // mid-sentence, or lose it entirely behind a long Amazon ad-product list.
    warning = warning ? `${zero}; ${warning}` : zero;
  }
  // A run can SUCCEED and still have imported less than it was asked for: an
  // Amazon ad product that failed, a Snapchat account that refuses conversion
  // metrics. marketing_kpis_daily cannot carry that distinction -- conversions
  // is `not null default 0`, so a refused purchase column stores a zero
  // indistinguishable from a real one -- so the warning is stamped here, where
  // Integrations renders it beside the row. Scrubbed like an error, because it
  // quotes the provider.
  if (warning) stamp.warning = scrubSyncError(warning);
  if (!ok) {
    stamp.error = scrubSyncError(error);
    // The client's to fix (their account cancelled, access revoked), so the
    // page offers reconnecting rather than a retry that can only fail again.
    stamp.client_block = clientBlock || null;
  }
  return stamp;
}

/** Strip anything token-shaped from a provider error before it is stored. */
export function scrubSyncError(err) {
  return String(err?.message || err || 'unknown error')
    .replace(/access_token=[^&\s"']+/gi, 'access_token=[redacted]')
    .replace(/(EAA[A-Za-z0-9]{20,})/g, '[redacted]')
    .replace(/"?(access_token|refresh_token|Access-Token)"?\s*[:=]\s*"?[A-Za-z0-9._\-]{12,}"?/gi, '$1=[redacted]')
    .slice(0, 300);
}
