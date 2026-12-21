// READ-ONLY probe: does Google Ads return product-level (item id) spend, and
// how does the item id map to SILO's Shopify catalogue? Writes nothing.
// Temporary; not part of the shipped sync.
import { createClient } from '@supabase/supabase-js';

const API = 'v24';
const CONNECTION_ID = process.env.PROBE_CONNECTION_ID;
const DAYS = Number(process.env.PROBE_DAYS || 30);

// Fail at load rather than against the wrong tenant's account.
if (!CONNECTION_ID) throw new Error('PROBE_CONNECTION_ID is required (ad_platform_connections.id of the google_ads connection to probe)');
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required to redeem the refresh token');
if (!process.env.GOOGLE_ADS_DEVELOPER_TOKEN) throw new Error('GOOGLE_ADS_DEVELOPER_TOKEN is required');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

function ymd(d) { return d.toISOString().slice(0, 10); }
const end = new Date(Date.now() - 86400000);
const start = new Date(end.getTime() - (DAYS - 1) * 86400000);
const START = ymd(start), END = ymd(end);

const { data: conn, error } = await db.from('ad_platform_connections')
  .select('id, company_entity_id, google_customer_id, google_login_customer_id, refresh_token')
  .eq('id', CONNECTION_ID).single();
if (error) throw error;

const tok = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh_token: conn.refresh_token,
    grant_type: 'refresh_token',
  }).toString(),
});
if (!tok.ok) throw new Error('token refresh ' + tok.status + ' ' + (await tok.text()).slice(0, 300));
const accessToken = (await tok.json()).access_token;

const cid = String(conn.google_customer_id).replace(/-/g, '');
const headers = {
  Authorization: `Bearer ${accessToken}`,
  'developer-token': process.env.GOOGLE_ADS_DEVELOPER_TOKEN,
  'Content-Type': 'application/json',
};
if (conn.google_login_customer_id) headers['login-customer-id'] = String(conn.google_login_customer_id).replace(/-/g, '');

// A refused query must FAIL the run. A probe that answers none of its
// questions and still exits 0 is reported as a successful diagnostic, which is
// worse than no probe: `if (rows)` quietly skips every finding below it.
// `optional: true` is only for an experiment whose refusal is itself an answer.
async function gaql(label, query, { optional = false } = {}) {
  const rows = []; let pageToken = null; let pages = 0;
  const t0 = Date.now();
  do {
    const res = await fetch(`https://googleads.googleapis.com/${API}/customers/${cid}/googleAds:search`, {
      method: 'POST', headers, body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }),
    });
    const text = await res.text();
    if (!res.ok) {
      console.log(`\n### ${label} → ${optional ? 'REFUSED (optional)' : 'FAILED'} ${res.status}\n${text.slice(0, 1200)}`);
      if (optional) return null;
      throw new Error(`${label} failed with ${res.status}`);
    }
    const data = JSON.parse(text);
    for (const r of data.results ?? []) rows.push(r);
    pageToken = data.nextPageToken ?? null; pages++;
  } while (pageToken);
  console.log(`\n### ${label}: ${rows.length} rows / ${pages} pages / ${Date.now() - t0}ms`);
  return rows;
}

const money = (r) => Number(r.metrics?.costMicros ?? 0) / 1e6;
const sum = (rs, f) => rs.reduce((a, r) => a + (f(r) || 0), 0);
console.log(`window ${START}..${END}  customer ${cid}  company ${conn.company_entity_id}`);

// 1. Campaign mix
const mix = await gaql('campaign mix by channel type', `
  SELECT campaign.advertising_channel_type, metrics.cost_micros
  FROM campaign WHERE segments.date BETWEEN '${START}' AND '${END}'`);
if (mix) {
  const by = {};
  for (const r of mix) {
    const k = r.campaign?.advertisingChannelType ?? '?';
    by[k] = (by[k] || 0) + money(r);
  }
  console.log(JSON.stringify(by, null, 2));
  console.log('TOTAL CAMPAIGN SPEND', sum(mix, money).toFixed(2));
}

// 2. shopping_performance_view at product grain
const prod = await gaql('shopping_performance_view by item id', `
  SELECT segments.product_item_id, segments.product_title, segments.product_type_l1,
         segments.product_brand, campaign.id, campaign.name, campaign.advertising_channel_type,
         metrics.cost_micros, metrics.impressions, metrics.clicks,
         metrics.conversions, metrics.conversions_value
  FROM shopping_performance_view
  WHERE segments.date BETWEEN '${START}' AND '${END}'`);
if (prod) {
  console.log('PRODUCT-GRAIN SPEND', sum(prod, money).toFixed(2));
  const chan = {};
  for (const r of prod) {
    const k = r.campaign?.advertisingChannelType ?? '?';
    chan[k] = (chan[k] || 0) + money(r);
  }
  console.log('by channel type', JSON.stringify(chan, null, 2));
  const ids = [...new Set(prod.map((r) => r.segments?.productItemId).filter(Boolean))];
  console.log('distinct item ids', ids.length);
  console.log('SAMPLE 25', JSON.stringify(prod.slice(0, 25).map((r) => ({
    id: r.segments?.productItemId, title: r.segments?.productTitle,
    l1: r.segments?.productTypeL1, brand: r.segments?.productBrand,
    camp: r.campaign?.name, spend: money(r).toFixed(2),
  })), null, 2));
  // id shape census
  const shape = {};
  for (const id of ids) {
    const k = /^shopify_[a-z]{2}_\d+_\d+$/i.test(id) ? 'shopify_CC_pid_vid'
      : /^\d{10,}$/.test(id) ? 'bare_long_digits'
      : /^\d+$/.test(id) ? 'bare_digits' : 'other';
    shape[k] = (shape[k] || 0) + 1;
  }
  console.log('ID SHAPES', JSON.stringify(shape, null, 2));
  console.log('OTHER SAMPLES', JSON.stringify(ids.filter((i) => !/^shopify_[a-z]{2}_\d+_\d+$/i.test(i) && !/^\d+$/.test(i)).slice(0, 15)));

  // one-day volume at the grain a sync would use
  const oneDay = await gaql('one day, item x day grain', `
    SELECT segments.date, segments.product_item_id, campaign.id, metrics.cost_micros
    FROM shopping_performance_view WHERE segments.date = '${END}'`);
  if (oneDay) console.log('one-day spend', sum(oneDay, money).toFixed(2));

  // 3. map ids to SILO catalogue
  const parsed = ids.map((id) => {
    const m = /^shopify_([a-z]{2})_(\d+)_(\d+)$/i.exec(id);
    return m ? { id, productId: m[2], variantId: m[3] } : { id, productId: null, variantId: /^\d{10,}$/.test(id) ? id : null };
  });
  const variantIds = [...new Set(parsed.map((p) => p.variantId).filter(Boolean))].slice(0, 400);
  const productIds = [...new Set(parsed.map((p) => p.productId).filter(Boolean))].slice(0, 400);
  // A refused catalogue read must not print as `matched 0` -- that reads as
  // "the ids do not map", which is the opposite of "we could not measure it".
  const catalogue = async (column, values) => {
    if (!values.length) return null;
    const { data, error: err } = await db.from('shopify_product_skus')
      .select('shopify_variant_id, shopify_product_id, sku, product_title, shop_domain')
      .eq('company_entity_id', conn.company_entity_id).in(column, values);
    if (err) throw new Error(`shopify_product_skus by ${column}: ${err.message}`);
    return data ?? [];
  };
  const byVariant = await catalogue('shopify_variant_id', variantIds);
  const byProduct = await catalogue('shopify_product_id', productIds);
  const matched = (rows, column) => (rows === null ? 'not sampled (no ids of this shape)'
    : String(new Set(rows.map((r) => r[column])).size));
  console.log(`MAPPING: sampled variantIds ${variantIds.length} → matched ${matched(byVariant, 'shopify_variant_id')}`);
  console.log(`MAPPING: sampled productIds ${productIds.length} → matched ${matched(byProduct, 'shopify_product_id')}`);
  console.log('variant match sample', JSON.stringify((byVariant || []).slice(0, 8), null, 2));
  console.log('product match sample', JSON.stringify((byProduct || []).slice(0, 8), null, 2));
}

// 4. Is product_item_id available straight off campaign? (a cheaper shape if
// it is). Optional on purpose: a refusal here IS the answer -- it means the
// segment is not valid on that resource, which is what the probe asks.
await gaql('segments.product_item_id FROM campaign', `
  SELECT campaign.id, segments.product_item_id, metrics.cost_micros
  FROM campaign WHERE segments.date = '${END}' LIMIT 20`, { optional: true });
