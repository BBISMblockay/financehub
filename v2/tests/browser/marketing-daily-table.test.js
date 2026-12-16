/* The daily table on Marketing Performance's Summary tab (2026-12-01, where a
 * line chart used to be).
 *
 * What it defends:
 *   1. ONE revenue source names the column and fills every row. Shopify, GA4
 *      and platform-attributed value are three different numbers; mixing them
 *      under one heading makes the column and its total meaningless.
 *   2. A day the chosen source has no row for reads "—" and stays out of the
 *      total. A day it reports as ZERO reads $0 -- a day with no sales is not
 *      a day with no data, and must never be filled in from another source.
 *   3. Platform-attributed value ÷ spend is ROAS, not MER. With no ledger
 *      revenue connected the KPI band leaves MER blank, and this column must
 *      not contradict it.
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('marketing-daily-table');

const CO = 'test-company';
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const EMPTY = {
  v_marketing_mer_daily: [], facebook_page_insights_daily: [], instagram_media_insights: [],
  instagram_account_profile: [], instagram_account_insights_daily: [], facebook_page_posts: [],
  redo_marketing_daily_v: [], meta_ad_performance_daily: [], meta_ad_creatives: [],
  launch_calendar: [], launch_system_links: [], launch_channel_items: [], launch_tasks: [],
  launch_assets: [], launch_comments: [], launch_product_readiness: [], product_tracker: [], profiles: [],
};
const kpi = (o) => Object.assign({
  company_entity_id: CO, account_name: 'Acct', platform: 'meta_ads', campaign_id: 'c1',
  campaign_name: 'Holiday', impressions: 1000, clicks: 50, spend: 100, conversions: 4,
  conversion_value: 400, reach: 500,
}, o);
const ready = () => /\d[\d,]* rows|Load failed/.test(document.getElementById('statusText')?.textContent || '');
// Rows are newest first; the last row is the window total.
// innerText would come back upper-cased: the header is styled text-transform.
const head = (page, id) => page.$eval(`#${id}`, (n) => n.textContent.trim());
const title = (page, id) => page.$eval(`#${id}`, (n) => n.getAttribute('title') || '');
const grid = (page) => page.$$eval('#dailyBody tr', (tr) => tr.map((r) => [...r.cells].map((c) => c.textContent.trim())));

(async () => {
  const suite = await startSuite();
  try {
    // ── 1. Shopify is connected: every row is Shopify, including a $0 day ──
    // day(2) has a Shopify row reading zero; day(3) has none at all. GA4 has
    // revenue on both -- which must appear nowhere in this column.
    let page = await suite.open('/v2/marketing-overview.html?days=7', Object.assign({}, EMPTY, {
      marketing_kpis_daily: [
        kpi({ day_date: day(1), spend: 100, conversion_value: 900 }),
        kpi({ day_date: day(2), spend: 200, conversion_value: 900 }),
        kpi({ day_date: day(3), spend: 300, conversion_value: 900 }),
        kpi({ platform: 'ga4', day_date: day(2), spend: 0, conversions: 0, conversion_value: 5000 }),
        kpi({ platform: 'ga4', day_date: day(3), spend: 0, conversions: 0, conversion_value: 7000 }),
      ],
      v_marketing_mer_daily: [
        { company_entity_id: CO, day_date: day(1), online_net_sales: 1000, ad_spend: 100 },
        { company_entity_id: CO, day_date: day(2), online_net_sales: 0, ad_spend: 200 },
      ],
    }), { ready });
    R.eq(await head(page, 'dailyValueHead'), 'Net sales', 'the column names Shopify net sales');
    R.eq(await head(page, 'dailyRatioHead'), 'MER', 'and the ratio is MER');
    let rows = await grid(page);
    R.eq(rows.map((r) => r[4]), ['$1,000', '$0', '—', '$1,000'],
      'the zero day is $0, the day with no Shopify row is "—", and GA4 revenue is nowhere in the column');
    R.eq(rows.at(-1)[5], '3.33x', 'the total ratio is taken over the days Shopify covers (1000 ÷ 300)');
    // The MER hover names the source the figure actually came from. It used to be fixed text in
    // the markup, so a GA4-only workspace was told its MER was Shopify's (case 2 below).
    R.ok(/^Shopify online net sales ÷ ad spend/.test(await title(page, 'kpiMerDelta')),
      'the MER hover says Shopify, because Shopify is what it divided');
    await page.close();

    // ── 2. No Shopify at all: GA4 names the column, its own days only ──
    page = await suite.open('/v2/marketing-overview.html?days=7', Object.assign({}, EMPTY, {
      marketing_kpis_daily: [
        kpi({ day_date: day(1), spend: 100, conversion_value: 900 }),
        kpi({ day_date: day(2), spend: 200, conversion_value: 900 }),
        kpi({ platform: 'ga4', day_date: day(1), spend: 0, conversions: 0, conversion_value: 800 }),
      ],
    }), { ready });
    R.eq(await head(page, 'dailyValueHead'), 'GA4 revenue', 'GA4 names the column');
    R.eq(await head(page, 'dailyRatioHead'), 'MER', 'GA4 site revenue ÷ spend is still MER');
    rows = await grid(page);
    R.eq(rows.map((r) => r[4]), ['$800', '—', '$800'],
      'the GA4-less day is "—", never the platform-attributed $900');
    R.eq(await title(page, 'kpiMerDelta'), 'GA4 revenue ÷ ad spend',
      'and the MER hover says GA4, matching the figure and the subtitle under it');
    await page.close();

    // ── 3. Platform-attributed only: that ratio is ROAS, not MER ──
    page = await suite.open('/v2/marketing-overview.html?days=7', Object.assign({}, EMPTY, {
      marketing_kpis_daily: [
        kpi({ day_date: day(1), spend: 100, conversion_value: 400 }),
        kpi({ day_date: day(2), spend: 200, conversion_value: 400 }),
      ],
    }), { ready });
    R.eq(await head(page, 'dailyValueHead'), 'Attrib. value',
      'the column says the value is platform-attributed');
    R.eq(await head(page, 'dailyRatioHead'), 'ROAS', 'and calls the ratio ROAS, not MER');
    R.eq(await page.locator('#kpiMer').innerText(), '—', 'which is what the KPI band says too');
    R.eq(await title(page, 'kpiMerDelta'), 'No day in this period has both net sales and ad spend',
      'and with nothing computed the hover names no source at all');
    rows = await grid(page);
    R.eq(rows.at(-1)[5], '2.67x', 'the total is attributed value ÷ spend (800 ÷ 300)');
    await page.close();

  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
