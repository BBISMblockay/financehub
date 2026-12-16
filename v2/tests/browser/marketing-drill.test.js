/* The Campaigns drill on Marketing Performance — the fold of what used to be
 * /v2/marketing-explorer.html (2026-12-01).
 *
 * What it defends: the fold lost nothing. Every capability the Explorer page
 * had has to still be here, in the tab, on the real page:
 *
 *   1. platform → campaign → ad set → ad, with a breadcrumb back out;
 *   2. the selection in the address bar (platform / campaign / adset / ad), so
 *      a refresh, a shared link and the Back button all land on it -- the same
 *      keys the old page used, so its bookmarks still work;
 *   3. search, the column picker (all twelve measures, including the peak-day
 *      reach and frequency the old Campaigns table carried), the prior-period
 *      compare, day-by-day and Export CSV;
 *   4. the caveats that qualify the numbers: GA4 excluded, campaign being the
 *      deepest level off Meta, and the ad feed's shorter history;
 *   5. /v2/marketing-explorer.html still lands somewhere useful -- the tab,
 *      with the selection carried.
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('marketing-drill');

const CO = 'test-company';
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const EMPTY = {
  v_marketing_mer_daily: [], facebook_page_insights_daily: [], instagram_media_insights: [],
  instagram_account_profile: [], instagram_account_insights_daily: [], facebook_page_posts: [],
  redo_marketing_daily_v: [], launch_calendar: [], launch_system_links: [], launch_channel_items: [],
  launch_tasks: [], launch_assets: [], launch_comments: [], launch_product_readiness: [],
  product_tracker: [], profiles: [],
};
const kpi = (o) => Object.assign({
  company_entity_id: CO, account_name: 'Acct', impressions: 10000, clicks: 300, spend: 100,
  conversions: 5, conversion_value: 400, reach: 2500,
}, o);
const adrow = (o) => Object.assign({
  company_entity_id: CO, campaign_id: 'c1', campaign_name: 'Holiday Prospecting',
  impressions: 4000, clicks: 120, spend: 60, conversions: 3, conversion_value: 240, reach: 900,
}, o);

const KPIS = []; const ADPERF = [];
for (const d of [1, 2, 3]) {
  KPIS.push(kpi({ platform: 'meta_ads', day_date: day(d), campaign_id: 'c1', campaign_name: 'Holiday Prospecting', spend: 300, conversion_value: 1200 }));
  KPIS.push(kpi({ platform: 'meta_ads', day_date: day(d), campaign_id: 'c2', campaign_name: 'Retargeting', spend: 100, conversion_value: 700 }));
  KPIS.push(kpi({ platform: 'google_ads', day_date: day(d), campaign_id: 'g1', campaign_name: 'Brand Search', spend: 80, conversion_value: 560 }));
  // GA4 carries no spend: it must never appear as a platform row.
  KPIS.push(kpi({ platform: 'ga4', day_date: day(d), campaign_id: null, campaign_name: null, spend: 0, conversions: 0, conversion_value: 9999 }));
  ADPERF.push(adrow({ day_date: day(d), adset_id: 's1', adset_name: 'Broad 25-54', ad_id: 'a1', ad_name: 'Dad Hat UGC' }));
  ADPERF.push(adrow({ day_date: day(d), adset_id: 's1', adset_name: 'Broad 25-54', ad_id: 'a2', ad_name: 'Bundle Carousel' }));
  ADPERF.push(adrow({ day_date: day(d), adset_id: 's2', adset_name: 'Lookalike 1%', ad_id: 'a3', ad_name: 'Static Hoodie' }));
}
const CREATIVES = [
  { company_entity_id: CO, ad_id: 'a1', ad_name: 'Dad Hat UGC', thumbnail_url: null, title: null, effective_status: 'ACTIVE', preview_shareable_link: null, object_type: 'VIDEO' },
  { company_entity_id: CO, ad_id: 'a2', ad_name: 'Bundle Carousel', thumbnail_url: null, title: null, effective_status: 'PAUSED', preview_shareable_link: null, object_type: 'SHARE' },
  { company_entity_id: CO, ad_id: 'a3', ad_name: 'Static Hoodie', thumbnail_url: null, title: null, effective_status: 'ACTIVE', preview_shareable_link: null, object_type: 'PHOTO' },
];
const TABLES = Object.assign({}, EMPTY, {
  marketing_kpis_daily: KPIS, meta_ad_performance_daily: ADPERF, meta_ad_creatives: CREATIVES,
});

const ready = () => /\d[\d,]* rows|Load failed/.test(document.getElementById('statusText')?.textContent || '');
const names = (page) => page.$$eval('#mxBody tr[data-idx] .mx-name', (n) => n.map((x) => x.textContent.trim()));
const q = (page) => page.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));
const headers = (page) => page.$$eval('#mxHead th', (n) => n.map((x) => x.textContent.trim().replace(/[↓↑]\s*$/, '').trim()).filter(Boolean));
const trail = (page) => page.$eval('#mxTrail', (n) => n.textContent.replace(/\s+/g, ' ').trim());
const clickRow = async (page, name) => {
  await page.locator('#mxBody tr[data-idx]', { hasText: name }).first().click();
  await page.waitForTimeout(60);
};

(async () => {
  const suite = await startSuite();
  try {
    // ── 1. The whole drill, in the tab ───────────────────────────────────
    let page = await suite.open('/v2/marketing-overview.html?days=7&tab=campaigns', TABLES, { ready });
    await page.waitForFunction(() => document.querySelectorAll('#mxBody tr[data-idx]').length > 0);
    R.eq(await names(page), ['Meta Ads', 'Google Ads'], 'platforms, GA4 excluded');
    R.has(await page.$eval('#mxCaveat', (n) => n.textContent), 'GA4 is excluded', 'and the caveat says why');

    await clickRow(page, 'Meta Ads');
    R.eq(await names(page), ['Holiday Prospecting', 'Retargeting'], 'drilled to that platform’s campaigns');
    R.eq((await q(page)).platform, 'meta_ads', 'the platform is in the address bar');

    await clickRow(page, 'Holiday Prospecting');
    R.eq(await names(page), ['Broad 25-54', 'Lookalike 1%'], 'then to its ad sets');
    R.eq((await q(page)).campaign, 'c1', 'the campaign is in the address bar');

    await clickRow(page, 'Broad 25-54');
    R.eq(await names(page), ['Dad Hat UGC', 'Bundle Carousel'], 'then to the ads in that ad set');
    R.eq((await q(page)).adset, 's1', 'the ad set is in the address bar');
    R.eq(await page.$eval('#mxTableHint', (n) => n.textContent.trim()), 'deepest level', 'and the ad level says it is the deepest');
    R.has(await page.locator('#mxBody tr[data-idx]').first().innerHTML(), '/v2/ad-studio.html?ad=a1', 'an ad row still offers Ad Studio');

    // Back walks back out of the drill, one step at a time.
    await page.goBack(); await page.waitForTimeout(120);
    R.eq(await names(page), ['Broad 25-54', 'Lookalike 1%'], 'Back returns to the ad sets');
    await page.goBack(); await page.waitForTimeout(120);
    R.eq(await names(page), ['Holiday Prospecting', 'Retargeting'], 'and again to the campaigns');

    // The breadcrumb is the other way out.
    R.has(await trail(page), 'All platforms', 'the breadcrumb offers the way back');
    await page.locator('#mxTrail button', { hasText: 'All platforms' }).click();
    await page.waitForTimeout(60);
    R.eq(await names(page), ['Meta Ads', 'Google Ads'], 'and takes it');
    R.eq((await q(page)).platform, undefined, 'clearing the drill clears the address bar');
    await page.close();

    // ── 2. A deep link lands drilled in, on the right tab ────────────────
    page = await suite.open('/v2/marketing-overview.html?days=7&platform=meta_ads&campaign=c1&adset=s1', TABLES, { ready });
    await page.waitForFunction(() => document.querySelectorAll('#mxBody tr[data-idx]').length > 0);
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'campaigns',
      'a link with a drill in it opens the Campaigns tab');
    R.eq(await names(page), ['Dad Hat UGC', 'Bundle Carousel'], 'already at the ads');
    R.has(await trail(page), 'Holiday Prospecting', 'and the breadcrumb names where it is');
    await page.close();

    // An ?ad= link (from Ad Studio) settles onto that ad's own ad set.
    page = await suite.open('/v2/marketing-overview.html?days=7&ad=a3', TABLES, { ready });
    await page.waitForFunction(() => document.querySelectorAll('#mxBody tr[data-idx]').length > 0);
    R.has(await trail(page), 'Lookalike 1%', 'an ad link settles the whole drill from the ad');
    R.eq(await page.locator('#mxBody tr[data-focus-ad] .mx-name').innerText(), 'Static Hoodie', 'and marks the ad it came for');
    await page.close();

    // ── 3. Search, columns, compare, day-by-day, export ──────────────────
    page = await suite.open('/v2/marketing-overview.html?days=7&tab=campaigns&platform=meta_ads', TABLES, { ready });
    await page.waitForFunction(() => document.querySelectorAll('#mxBody tr[data-idx]').length > 0);
    R.eq(await headers(page), ['Campaign', 'Spend', 'Revenue', 'ROAS', 'CPA'], 'four key measures by default');

    await page.fill('#mxSearch', 'retarget');
    await page.waitForTimeout(260);
    R.eq(await names(page), ['Retargeting'], 'search filters the rows');
    await page.fill('#mxSearch', '');
    await page.waitForTimeout(260);

    await page.click('#mxBtnCols');
    const all = await headers(page);
    R.ok('All metrics shows every measure', all.length === 13, all.join(','));
    R.ok('including the peak-day reach and frequency the Campaigns table carried',
      all.includes('Peak reach') && all.includes('Freq.'), all.join(','));
    // Reach is the biggest single day, never the sum of the days.
    const reachCell = await page.$eval('#mxBody tr[data-idx]', (tr) => tr.cells[12].textContent.trim());
    R.eq(reachCell, '2,500', 'peak reach is one day, not three days summed');
    await page.click('#mxBtnCols');

    R.ok('the prior-period compare is on', await page.isChecked('#mxCmp'), '');
    R.has(await page.$eval('#mxSel', (n) => n.textContent), 'Attributed revenue', 'the selection strip carries the drilled numbers');
    await page.click('#mxCmp');
    await page.waitForFunction(() => !/▲|▼|no prior/.test(document.getElementById('mxSel').textContent));
    R.ok('turning compare off drops the deltas', true, '');

    await page.click('#mxDayDetails summary');
    await page.waitForTimeout(80);
    R.eq((await page.$$eval('#mxDayBody tr', (n) => n.length)), 3, 'day by day lists the days in the window');

    const download = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    await page.click('#mxExport');
    const dl = await download;
    R.ok('Export CSV downloads a file', !!dl, dl ? dl.suggestedFilename() : 'no download');
    if (dl) R.has(dl.suggestedFilename(), 'silo-marketing-campaigns', 'named for the level it exported');
    await page.close();

    // ── 4. The drill owns ?ad=, so Creatives follows it ──────────────────
    // Creatives filters to one ad from the same key the drill writes. Climbing
    // out of an ad has to release that filter, or Creatives goes on showing one
    // ad and reads as "this company has no others".
    page = await suite.open('/v2/marketing-overview.html?days=7&tab=campaigns&ad=a3', TABLES, { ready });
    await page.waitForFunction(() => document.querySelectorAll('#mxBody tr[data-idx]').length > 0);
    await page.click('.bcn-tab[data-tab="creatives"]');
    R.eq(await page.$$eval('#creativeBody tr', (n) => n.length), 1, 'Creatives opens filtered to the linked ad');
    R.ok('and says so', !(await page.$eval('#creativeFocus', (n) => n.hidden)), '');
    await page.click('.bcn-tab[data-tab="campaigns"]');
    await page.locator('#mxTrail button', { hasText: 'All platforms' }).click();
    await page.waitForTimeout(80);
    R.eq((await q(page)).ad, undefined, 'climbing out of the ad clears ?ad=');
    await page.click('.bcn-tab[data-tab="creatives"]');
    R.eq(await page.$$eval('#creativeBody tr', (n) => n.length), 3, 'and Creatives shows every ad again');
    R.ok('with the linked-creative notice gone', await page.$eval('#creativeFocus', (n) => n.hidden), '');
    await page.close();

    // ── 5. The old page's URL still lands on the drill ───────────────────
    page = await suite.open('/v2/marketing-explorer.html?days=7&platform=meta_ads&campaign=c1', TABLES, {
      ready: () => /\d[\d,]* rows|Load failed/.test(document.getElementById('statusText')?.textContent || ''),
    });
    await page.waitForURL(/marketing-overview\.html/, { timeout: 15000 });
    const params = await q(page);
    R.eq([params.tab, params.platform, params.campaign], ['campaigns', 'meta_ads', 'c1'],
      'the retired Explorer URL carries its selection onto the tab');
    await page.close();
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
