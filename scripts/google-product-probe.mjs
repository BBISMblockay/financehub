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
  // Spend by id SHAPE, not just a count of ids. A shape that carries 1% of the
  // money is a rounding note; one that carries a third of it decides the build.
  const shapeOf = (id) => (/^shopify_[a-z]{2}_\d+_\d+$/i.test(id) ? 'shopify_CC_pid_vid'
    : /^\d{15,}$/.test(id) ? 'bare_digits_15plus'
    : /^\d+$/.test(id) ? 'bare_digits_short' : 'other');
  const byShape = {};
  for (const r of prod) {
    const id = r.segments?.productItemId;
    if (!id) continue;
    const k = shapeOf(id);
    byShape[k] ??= { ids: new Set(), spend: 0, campaigns: new Set() };
    byShape[k].ids.add(id);
    byShape[k].spend += money(r);
    byShape[k].campaigns.add(r.campaign?.name ?? '?');
  }
  console.log('ID SHAPES', JSON.stringify(Object.fromEntries(
    Object.entries(byShape).map(([k, v]) => [k, {
      distinct_ids: v.ids.size, spend: Number(v.spend.toFixed(2)),
      campaigns: [...v.campaigns].slice(0, 6),
      sample_ids: [...v.ids].slice(0, 4),
    }]),
  ), null, 2));

  // one-day volume at the grain a sync would use
  const oneDay = await gaql('one day, item x day grain', `
    SELECT segments.date, segments.product_item_id, campaign.id, metrics.cost_micros
    FROM shopping_performance_view WHERE segments.date = '${END}'`);
  if (oneDay) console.log('one-day spend', sum(oneDay, money).toFixed(2));

  // 3. Map ids to SILO's catalogue, PER SHAPE, and report the unmatched money.
  const parse = (id) => {
    const m = /^shopify_([a-z]{2})_(\d+)_(\d+)$/i.exec(id);
    if (m) return { country: m[1], productId: m[2], variantId: m[3] };
    return { country: null, productId: null, variantId: /^\d+$/.test(id) ? id : null };
  };
  const catalogue = async (column, values) => {
    if (!values.length) return null;
    const out = new Map();
    for (let i = 0; i < values.length; i += 400) {
      const { data, error: err } = await db.from('shopify_product_skus')
        .select('shopify_variant_id, shopify_product_id, sku, product_title, shop_domain')
        .eq('company_entity_id', conn.company_entity_id).in(column, values.slice(i, i + 400));
      if (err) throw new Error(`shopify_product_skus by ${column}: ${err.message}`);
      for (const row of data ?? []) if (!out.has(row[column])) out.set(row[column], row);
    }
    return out;
  };

  const allIds = [...new Set(prod.map((r) => r.segments?.productItemId).filter(Boolean))];
  const productIds = [...new Set(allIds.map((i) => parse(i).productId).filter(Boolean))];
  const variantIds = [...new Set(allIds.map((i) => parse(i).variantId).filter(Boolean))];
  const pMap = await catalogue('shopify_product_id', productIds);
  const vMap = await catalogue('shopify_variant_id', variantIds);
  console.log(`CATALOGUE: productIds asked ${productIds.length} → matched ${pMap ? pMap.size : 'n/a'}`);
  console.log(`CATALOGUE: variantIds asked ${variantIds.length} → matched ${vMap ? vMap.size : 'n/a'}`);

  // What a build would actually key on, and what it would lose. The matched
  // catalogue row is carried out with the key: an id matched through the
  // VARIANT map resolves to a product id that was never asked of pMap, so
  // reading the title from pMap alone would print null for it.
  const resolve = (id) => {
    const q = parse(id);
    if (q.productId && pMap?.has(q.productId)) {
      return { how: 'product_id', key: q.productId, row: pMap.get(q.productId) };
    }
    if (q.variantId && vMap?.has(q.variantId)) {
      const row = vMap.get(q.variantId);
      return { how: 'variant_id', key: row.shopify_product_id, row };
    }
    return { how: 'unmatched', key: null, row: null };
  };
  const route = {};
  const products = new Set();
  const unmatched = new Map();
  for (const r of prod) {
    const id = r.segments?.productItemId;
    if (!id) continue;
    const got = resolve(id);
    const k = `${shapeOf(id)} → ${got.how}`;
    route[k] ??= { spend: 0, ids: new Set() };
    route[k].spend += money(r);
    route[k].ids.add(id);
    if (got.key) { products.add(got.key); continue; }
    // Aggregate per ID, not per row: the query is campaign x item x day, so one
    // id arrives many times. Ranking the ROWS would let a single $100 day
    // outrank an id with $20 on ten days, and let one id fill several slots.
    const u = unmatched.get(id) ?? { id, title: r.segments?.productTitle, campaigns: new Set(), spend: 0, rows: 0 };
    u.spend += money(r);
    u.rows += 1;
    u.campaigns.add(r.campaign?.name ?? '?');
    if (!u.title && r.segments?.productTitle) u.title = r.segments.productTitle;
    unmatched.set(id, u);
  }
  console.log('ROUTE (how each shape resolves, with its money)', JSON.stringify(Object.fromEntries(
    Object.entries(route).map(([k, v]) => [k, { spend: Number(v.spend.toFixed(2)), distinct_ids: v.ids.size }]),
  ), null, 2));
  console.log('DISTINCT PRODUCTS a Products tab would list:', products.size);
  // Top products as a Products tab would rank them, spend rolled to the
  // PRODUCT. Spend only: the first version of this joined sales_by_day here and
  // `canceling statement due to statement timeout` killed the whole run after
  // every Google finding had been computed -- an `in (400 skus)` over a 30-day
  // window on that table is too much for one statement, and a probe has no
  // business holding the answer hostage to it. The sales half is one SQL join
  // away for whoever reads this, and the shipped RPC does it inside Postgres.
  const perProduct = new Map();
  for (const r of prod) {
    const id = r.segments?.productItemId;
    if (!id) continue;
    const got = resolve(id);
    if (!got.key) continue;
    const row = perProduct.get(got.key) ?? { product_id: got.key, title: got.row?.product_title ?? null, spend: 0, clicks: 0, impressions: 0, feedItems: new Set(), claim: 0, conv: 0 };
    if (!row.title && got.row?.product_title) row.title = got.row.product_title;
    row.spend += money(r);
    row.clicks += Number(r.metrics?.clicks ?? 0);
    row.impressions += Number(r.metrics?.impressions ?? 0);
    row.claim += Number(r.metrics?.conversionsValue ?? 0);
    row.conv += Number(r.metrics?.conversions ?? 0);
    row.feedItems.add(id);
    perProduct.set(got.key, row);
  }
  const top = [...perProduct.values()].sort((a, b) => b.spend - a.spend).slice(0, 25);
  // Titles come from the catalogue row resolve() already matched. No second
  // query: an optional lookup made after the findings are computed can only
  // ever throw them away, which is the fault this change exists to remove.
  console.log('TOP 25 PRODUCTS BY GOOGLE SPEND', JSON.stringify(top.map((t) => ({
    product_id: t.product_id,
    title: t.title,
    google_spend: Number(t.spend.toFixed(2)),
    google_claim: Number(t.claim.toFixed(2)),
    google_conversions: Number(t.conv.toFixed(2)),
    clicks: t.clicks,
    impressions: t.impressions,
    feed_items: t.feedItems.size,
  })), null, 2));

  const unmatchedRows = [...unmatched.values()];
  const unmatchedSpend = unmatchedRows.reduce((a, u) => a + u.spend, 0);
  console.log(`UNMATCHED: ${unmatched.size} ids, $${unmatchedSpend.toFixed(2)}`);
  console.log('UNMATCHED TOP 12 BY SPEND', JSON.stringify(
    unmatchedRows.sort((a, b) => b.spend - a.spend).slice(0, 12).map((u) => ({
      id: u.id, title: u.title ?? null, rows: u.rows,
      campaigns: [...u.campaigns].slice(0, 3), spend: u.spend.toFixed(2),
    })), null, 2));
}

// 4. Is product_item_id available straight off campaign? (a cheaper shape if
// it is). Optional on purpose: a refusal here IS the answer -- it means the
// segment is not valid on that resource, which is what the probe asks.
await gaql('segments.product_item_id FROM campaign', `
  SELECT campaign.id, segments.product_item_id, metrics.cost_micros
  FROM campaign WHERE segments.date = '${END}' LIMIT 20`, { optional: true });
