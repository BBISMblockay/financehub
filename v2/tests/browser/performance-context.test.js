/* Performance: one selection across Marketing Performance and Ad Studio.
 *
 * Why this suite exists. Overview and Explorer became two tabs of one
 * destination, and on 2026-12-01 Explorer became a TAB of Overview itself (its
 * drill is marketing-explorer-panel.js, mounted in Campaigns). The point of
 * that is how quickly someone gets from "what changed?" to the ad and an
 * action. That only holds if:
 *
 *   1. nothing either page could do was lost in the move (the seven Overview
 *      tabs; the drill's presets, typed dates, filter, columns, compare and
 *      export -- the drill's own capabilities are covered end to end by
 *      marketing-drill.test.js);
 *   2. the selection survives: the date window, the platform and the campaign
 *      are still there after a refresh, after Back, and after switching tab;
 *   3. there is a next step on the row: the platform table -> the drill, an ad
 *      -> Ad Studio on that ad, and Ad Studio -> back to that ad's result.
 *
 * Runs the REAL pages against a fake Supabase (v2/tests/lib/harness.js).
 *
 * Mutations (each must fail at least one assertion):
 *   PERF_CTX_MUTATION=no-url          the drill stops writing its selection to the address bar
 *   PERF_CTX_MUTATION=no-back         the page ignores Back / Forward
 *   PERF_CTX_MUTATION=no-window       Overview ignores the window in the address bar
 *   PERF_CTX_MUTATION=no-tab          Overview forgets the open tab on refresh
 *   PERF_CTX_MUTATION=no-drill-link   Overview's rows lose their way into Explorer
 *   PERF_CTX_MUTATION=no-studio-link  an ad row loses its way into Ad Studio
 *   PERF_CTX_MUTATION=no-return       Ad Studio loses its way back to the result
 *   PERF_CTX_MUTATION=no-focus        the drill no longer finds the ad a link points at
 *   PERF_CTX_MUTATION=range-ignored   Overview swaps a typed range for 30d
 *   PERF_CTX_MUTATION=range-unbounded Overview reads past the end of a typed range
 *   PERF_CTX_MUTATION=range-unnamed   Overview shows a typed range's numbers under a 30d label
 *   PERF_CTX_MUTATION=range-unshown   the shared control ignores a typed range in the address bar
 *   PERF_CTX_MUTATION=range-untyped   typing a date in the control changes nothing
 *   PERF_CTX_MUTATION=summary-forgotten  choosing Summary with a focus present is not written down
 *   PERF_CTX_MUTATION=summary-overridden an explicit Summary loses to the focus default on refresh
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const assert = require('node:assert/strict');
const R = createReporter('performance-context');

const MUTATIONS = {
  'no-url': ['/marketing-overview.html', "      if (url.href !== location.href) history.pushState(null, '', url);", ''],
  'no-back': ['/marketing-overview.html', "    drill.applyUrl();\n    if (before !== `${RANGE.start}|${RANGE.end}|${WINDOW_DAYS}`) { runLoad(); return; }\n    drill.rerender();", ''],
  'no-window': ['/marketing-overview.html', "    RANGE = r.end === todayIso() ? { days: r.days, start: null, end: null } : { days: r.days, start: r.start, end: r.end };", '    RANGE = { days: 30, start: null, end: null };'],
  'no-tab': ['/marketing-overview.html', "      setUrlParams({ tab: tab.dataset.tab === 'overview' ? (hasFocus ? 'overview' : null) : tab.dataset.tab });", ''],
  'no-drill-link': ['/marketing-overview.html', '    return `/v2/marketing-overview.html?${q}`;', "    return '/v2/marketing-overview.html';"],
  'no-studio-link': ['/marketing-explorer-panel.js', '      const studioLink = (r) => r.adId', '      const studioLink = (r) => false'],
  'no-return': ['/ad-studio.html', 'href="/v2/marketing-overview.html?tab=campaigns&ad=${encodeURIComponent(a.ad_id)}"', 'href="/v2/marketing-overview.html"'],
  'no-focus': ['/marketing-explorer-panel.js', '      if (state.focusAd && !d.adsetId) {', '      if (false) {'],
  'range-ignored': ['/marketing-overview.html', "    RANGE = r.end === todayIso() ? { days: r.days, start: null, end: null } : { days: r.days, start: r.start, end: r.end };", '    RANGE = { days: 30, start: null, end: null };'],
  'range-unbounded': ['/marketing-overview.html', "  const upTo = (q, col = 'day_date') => isFixedRange() ? q.lte(col, RANGE.end) : q;", "  const upTo = (q) => q;"],
  'range-unnamed': ['/marketing-overview.html', "  const windowLabel = () => isFixedRange() ? `${fmtDay(RANGE.start)} \u2013 ${fmtDay(RANGE.end)}` : `${WINDOW_DAYS}d`;", '  const windowLabel = () => `${WINDOW_DAYS}d`;'],
  'range-unshown': ['/silo-date-range.js', "      if (isDays(days)) return apply({ days });\n      if (isIsoDay(s) && isIsoDay(e) && s <= e) return apply({ start: s, end: e });", '      if (isDays(days)) return apply({ days });'],
  'range-untyped': ['/silo-date-range.js', "      startEl.addEventListener('change', onTyped);\n      endEl.addEventListener('change', onTyped);", ''],
  'summary-forgotten': ['/marketing-overview.html', "(hasFocus ? 'overview' : null)", "null"],
  'summary-overridden': ['/marketing-overview.html', "    if (TABS.includes(wantTab)){ if (wantTab !== 'overview')", "    if (TABS.includes(wantTab) && wantTab !== 'overview'){ if (true)"],
};
const MUT = process.env.PERF_CTX_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const transform = (rel, source) => {
  if (!MUT) return source;
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  assert.ok(source.includes(from), `mutation ${MUT}: pattern missing`);
  return source.split(from).join(to);
};

// Fixture days are relative to today: both pages' windows end today.
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const CO = 'test-company';
const kpi = (o) => Object.assign({ company_entity_id: CO, account_name: 'Acct', impressions: 1000, clicks: 50, spend: 100,
  conversions: 4, conversion_value: 400, sessions: 0, view_content: 0, add_to_cart: 0, initiate_checkout: 0, reach: 500 }, o);
const KPIS = [];
for (const d of [1, 3, 10, 20]) {
  KPIS.push(kpi({ platform: 'meta_ads', day_date: day(d), campaign_id: 'c1', campaign_name: 'Holiday Prospecting', spend: 300, conversion_value: 600 }));
  KPIS.push(kpi({ platform: 'meta_ads', day_date: day(d), campaign_id: 'c2', campaign_name: 'Retargeting', spend: 100, conversion_value: 700 }));
  KPIS.push(kpi({ platform: 'google_ads', day_date: day(d), campaign_id: 'g1', campaign_name: 'Brand Search', spend: 80, conversion_value: 560 }));
}
const adrow = (o) => Object.assign({ company_entity_id: CO, campaign_id: 'c1', campaign_name: 'Holiday Prospecting',
  impressions: 500, clicks: 20, spend: 50, conversions: 2, conversion_value: 100 }, o);
const ADPERF = [];
for (const d of [1, 3, 10, 20]) {
  ADPERF.push(adrow({ day_date: day(d), adset_id: 's1', adset_name: 'Broad 25-54', ad_id: 'a1', ad_name: 'Dad Hat UGC', conversion_value: 400 }));
  ADPERF.push(adrow({ day_date: day(d), adset_id: 's1', adset_name: 'Broad 25-54', ad_id: 'a2', ad_name: 'Bundle Carousel' }));
  ADPERF.push(adrow({ day_date: day(d), adset_id: 's2', adset_name: 'Lookalike 1%', ad_id: 'a3', ad_name: 'Static Hoodie' }));
}
const CREATIVES = [
  { company_entity_id: CO, ad_id: 'a1', ad_name: 'Dad Hat UGC', thumbnail_url: null, title: null, effective_status: 'ACTIVE', preview_shareable_link: null, object_type: 'VIDEO' },
  { company_entity_id: CO, ad_id: 'a2', ad_name: 'Bundle Carousel', thumbnail_url: null, title: null, effective_status: 'PAUSED', preview_shareable_link: null, object_type: 'SHARE' },
  { company_entity_id: CO, ad_id: 'a3', ad_name: 'Static Hoodie', thumbnail_url: null, title: null, effective_status: 'ACTIVE', preview_shareable_link: null, object_type: 'PHOTO' },
];
const TABLES = { marketing_kpis_daily: KPIS, meta_ad_performance_daily: ADPERF, meta_ad_creatives: CREATIVES };

const STUDIO_AD = {
  ad_id: 'a1', ad_name: 'Dad Hat UGC', campaign_name: 'Holiday Prospecting', adset_name: 'Broad 25-54', objective: 'purchase',
  first_day: day(40), last_day: day(1), days_with_spend: 30, spend: 10000, impressions: 1000000, clicks: 15000,
  conversions: 400, conversion_value: 60000, thruplays: null, leads: null, add_to_cart: 900,
  recent_spend: 1400, recent_impressions: 140000, recent_clicks: 2100, recent_conversions: 50, recent_conversion_value: 4500,
  early_impressions: 140000, early_clicks: 2200, effective_status: 'ACTIVE', object_type: 'VIDEO', body: 'Dad hats.', title: null,
  link_url: null, link_url_source: null, link_path: null, preview_shareable_link: null, thumbnail_url: null,
  image_path: null, image_width: null, image_height: null, image_shared_by: null, window_start: day(365), data_through: day(1),
};

const overviewReady = () => /\d[\d,]* rows|Load failed/.test(document.getElementById('statusText')?.textContent || '');
// The drill inside the Campaigns tab (marketing-explorer-panel.js).
const drillReady = () => !!document.querySelector('#mxBody tr.mx-total, #mxBody .mx-empty') && !document.querySelector('#mxBody .mx-spinner');
const drillLevel = (page) => page.$eval('#mxTableTitle', (n) => n.textContent.trim());
const q = (page) => page.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));
const trail = (page) => page.locator('#mxTrail').innerText();
const rowNames = (page) => page.$$eval('#mxBody tr[data-idx] .mx-name', (n) => n.map((x) => x.textContent.trim()));
// The date control is shared (v2/silo-date-range.js): two fields, then the
// rolling quick picks. A typed range lights no quick pick -- the fields are
// where it is read -- so the tests below check the fields, not a button.
const picks = (page) => page.$$eval('.sdr-presets .bcn-btn', (b) => b.map((x) => x.textContent));
const lit = (page) => page.$$eval('.sdr-presets .bcn-btn.is-active', (b) => b.map((x) => x.textContent));
const fields = (page) => page.$$eval('.sdr-range input', (i) => i.map((x) => x.value));
// Type a calendar range the way a person does: both fields, then change.
const typeRange = (page, start, end) => page.evaluate(([s, e]) => {
  const i = document.querySelectorAll('.sdr-range input');
  i[0].value = s; i[1].value = e;
  i[1].dispatchEvent(new Event('change'));
}, [start, end]);

(async () => {
  const suite = await startSuite({ transform });
  try {
    // ── 1. Nothing was lost ──────────────────────────────────────────────
    let page = await suite.open('/v2/marketing-overview.html?days=14', TABLES, { ready: overviewReady });
    R.eq(await page.$$eval('.bcn-tab[data-tab]', (t) => t.map((x) => x.dataset.tab)),
      ['overview', 'campaigns', 'creatives', 'products', 'redo', 'funnel', 'channels', 'organic'], 'Overview tabs');
    R.eq(await page.$$eval('[data-panel]', (p) => [...new Set(p.map((x) => x.dataset.panel))].sort()),
      ['campaigns', 'channels', 'creatives', 'funnel', 'organic', 'overview', 'products', 'redo'], 'every tab still has its panel');
    // Explorer's quick picks were 7d/30d/90d/1y/YTD/All; Overview's had no All
    // until the fold, and keeping it is the point of folding rather than
    // deleting (2026-12-01).
    R.eq(await picks(page), ['7d', '14d', '30d', '90d', '1y', 'YTD', 'All'], 'every quick pick either page had');
    R.eq((await fields(page)).length, 2, 'and a start and end field, as Explorer had');
    const stripTabs = await page.$$eval('.perf-suite-text', (n) => n.map((x) => x.textContent));
    R.ok('Explorer is no longer a tab of the strip', !stripTabs.includes('Explorer'), stripTabs.join(','));
    const pageTabs = await page.$$eval('.bcn-tab[data-tab]', (n) => n.map((x) => x.textContent.trim()));
    R.ok('no page tab repeats a strip tab\u2019s name', !pageTabs.some((t) => stripTabs.includes(t)), `${stripTabs} / ${pageTabs}`);

    // ── 2. The window and the tab survive a refresh ──────────────────────
    R.eq(await lit(page), ['14d'], 'the window in the address bar is the window shown');
    R.eq(await fields(page), [day(13), day(0)], 'and the fields name its days');
    const sinceSeen = await page.evaluate(() => window.__QUERIES__.find((x) => x.table === 'marketing_kpis_daily').filters.find((f) => f.op === 'gte').val);
    R.eq(sinceSeen, day(13), 'and the window queried');
    await page.click('.bcn-tab[data-tab="campaigns"]');
    R.eq((await q(page)).tab, 'campaigns', 'the open tab is in the address bar');
    await page.reload(); await page.waitForFunction(overviewReady);
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'campaigns', 'refresh keeps the tab');
    R.eq(await lit(page), ['14d'], 'refresh keeps the window');

    // ── 3. A row\u2019s next step is the drill, on the same page ───────────────
    await page.click('.bcn-tab[data-tab="overview"]');
    R.eq(await page.locator('#platformBody tr', { hasText: 'Google Ads' }).locator('a.mo-next').getAttribute('href'),
      '/v2/marketing-overview.html?days=14&tab=campaigns&platform=google_ads', 'a platform row links into the drill, with the window');
    await page.waitForFunction(drillReady);
    R.eq(await drillLevel(page), 'By platform', 'the drill starts at the platforms');
    await page.click('.bcn-tab[data-tab="campaigns"]');
    await page.locator('#mxBody tr[data-idx]', { hasText: 'Meta Ads' }).click();
    await page.locator('#mxBody tr[data-idx]', { hasText: 'Holiday Prospecting' }).click();
    R.eq(await drillLevel(page), 'Ad sets', 'and drills to the campaign\u2019s ad sets without leaving the page');
    R.eq((await q(page)).campaign, 'c1', 'the campaign is in the address bar');
    R.eq((await q(page)).days, '14', 'still a rolling window, not two frozen dates');

    // ── 1b. The drill kept every control Explorer had ────────────────────
    for (const id of ['mxSearch', 'mxBtnCols', 'mxCmp', 'mxExport', 'mxDayDetails'])
      R.ok(`the drill keeps #${id}`, await page.locator('#' + id).count() === 1);

    // ── 4. Drill, Back, refresh ──────────────────────────────────────────
    await page.locator('#mxBody tr[data-idx]', { hasText: 'Broad 25-54' }).click();
    R.eq(await drillLevel(page), 'Ads');
    R.eq((await q(page)).adset, 's1', 'the ad set is in the address bar');
    R.eq(await rowNames(page), ['Dad Hat UGC', 'Bundle Carousel']);
    await page.reload(); await page.waitForFunction(drillReady);
    R.eq(await drillLevel(page), 'Ads', 'refresh keeps the drill');
    R.has(await trail(page), 'Broad 25-54', 'and names it, though the link carries only ids');
    await page.goBack(); await page.waitForFunction(() => document.getElementById('mxTableTitle').textContent === 'Ad sets');
    R.ok('Back steps out one drill level, on the same page', /marketing-overview/.test(page.url()));
    R.ok('and the ad set leaves the address bar', !(await q(page)).adset);
    await page.goForward(); await page.waitForFunction(() => document.getElementById('mxTableTitle').textContent === 'Ads');
    R.eq((await q(page)).adset, 's1', 'Forward steps back in');

    // ── 5. The next action: an ad -> Ad Studio ───────────────────────────
    const studio = page.locator('#mxBody tr[data-idx]', { hasText: 'Dad Hat UGC' }).locator('a.mx-act');
    R.eq(await studio.getAttribute('href'), '/v2/ad-studio.html?ad=a1', 'an ad row opens that ad in Ad Studio');
    R.eq(await page.locator('#mxBody a.mx-act').count(), 2, 'on every ad row');
    await page.goBack(); await page.waitForFunction(() => document.getElementById('mxTableTitle').textContent === 'Ad sets');
    R.eq(await page.locator('#mxBody a.mx-act').count(), 0, 'and only on ad rows');

    // ── 6. Switching tab keeps the drill ─────────────────────────────────
    await page.click('.bcn-tab[data-tab="overview"]');
    R.eq((await q(page)).campaign, 'c1', 'leaving the tab keeps the selection in the address bar');
    await page.click('.bcn-tab[data-tab="campaigns"]');
    R.has(await trail(page), 'Holiday Prospecting', 'and coming back is still on the campaign');
    R.eq(await drillLevel(page), 'Ad sets', 'at the level it was left at');
    await page.close();

    // Choosing Summary while a campaign is focused is a choice a refresh keeps.
    page = await suite.open('/v2/marketing-overview.html?days=30&platform=meta_ads&campaign=c1', TABLES, { ready: overviewReady });
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'campaigns', 'a focused campaign opens Campaigns by default');
    await page.click('.bcn-tab[data-tab="overview"]');
    R.eq((await q(page)).tab, 'overview', 'Summary is written down while a focus is present');
    await page.reload(); await page.waitForFunction(overviewReady);
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'overview', 'and a refresh stays on Summary');
    R.eq((await q(page)).campaign, 'c1', 'with the campaign still selected for the drill');
    await page.close();
    page = await suite.open('/v2/marketing-overview.html?days=30&ad=a1', TABLES, { ready: overviewReady });
    await page.click('.bcn-tab[data-tab="overview"]');
    await page.reload(); await page.waitForFunction(overviewReady);
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'overview', 'the same for a focused ad');
    await page.click('.bcn-tab[data-tab="funnel"]'); await page.click('.bcn-tab[data-tab="overview"]');
    await page.close();
    page = await suite.open('/v2/marketing-overview.html?days=30', TABLES, { ready: overviewReady });
    await page.click('.bcn-tab[data-tab="funnel"]'); await page.click('.bcn-tab[data-tab="overview"]');
    R.ok('with no focus, Summary stays the absence of tab', !(await q(page)).tab);
    await page.close();

    // A campaign on another platform is a real selection now: the drill goes
    // to it, where the old Campaigns table (Meta only) could only ignore it.
    page = await suite.open('/v2/marketing-overview.html?days=30&platform=google_ads&campaign=g1', TABLES, { ready: overviewReady });
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'campaigns', 'a non-Meta campaign opens the drill');
    await page.waitForFunction(drillReady);
    R.has(await trail(page), 'Brand Search', 'on that campaign');
    // Google has no ad-set feed, so the level below it is empty and says so
    // rather than showing Meta's rows under a Google campaign.
    R.has(await page.locator('#mxBody').innerText(), 'No Meta ad-level rows', 'with nothing borrowed from another platform below it');
    await page.locator('#mxTrail button', { hasText: 'Google Ads' }).click();
    R.has(await page.locator('#mxCaveat').innerText(), 'deepest level here', 'and campaign is named as deep as Google goes');
    R.eq((await q(page)).platform, 'google_ads', 'stepping out of it keeps the platform in the address bar');
    R.ok('and drops the campaign it stepped out of', !(await q(page)).campaign);
    await page.close();

    // A window Overview has no button for is shown and named, not swapped for 30d.
    page = await suite.open('/v2/marketing-overview.html?days=365', TABLES, { ready: overviewReady });
    R.eq(await lit(page), ['1y'], 'a 1y window is honoured');
    await page.click('.sdr-presets .bcn-btn[data-days="7"]');
    await page.waitForFunction(() => new URLSearchParams(location.search).get('days') === '7');
    R.ok('choosing a window updates the address bar', true);
    await page.close();

    // A typed range that ends before today is shown AS that range -- never
    // quietly replaced by 30d under numbers someone will read as the range.
    page = await suite.open(`/v2/marketing-overview.html?start=${day(12)}&end=${day(8)}&platform=meta_ads`, TABLES, { ready: overviewReady });
    const kq = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'marketing_kpis_daily')
      .map((x) => x.filters.filter((f) => f.col === 'day_date').map((f) => `${f.op}:${f.val}`).sort().join(',')));
    // Every KPI read is bounded on both sides. The drill makes a second one
    // for the prior period of the same length -- that is the compare, and it
    // is bounded too.
    R.ok('every KPI read is bounded on both sides', [...new Set(kq)].every((f) => /^gte:.*,lte:/.test(f)), kq.join(' | '));
    R.ok('including the range that was asked for', kq.includes(`gte:${day(12)},lte:${day(8)}`), kq.join(' | '));
    R.eq([...new Set(kq)].length, 2, 'and the only other one is the prior period');
    // Every read of a date WINDOW is bounded at both ends. The drill's probe
    // for the first day it holds any ad row is not a window -- it asks for one
    // row, oldest first -- so it has no floor and needs no ceiling.
    const fixedBounds = await page.evaluate(() => window.__QUERIES__
      .filter((x) => ['v_marketing_mer_daily', 'meta_ad_performance_daily', 'redo_marketing_daily_v', 'meta_custom_conversion_daily_v'].includes(x.table))
      .filter((x) => x.filters.some((f) => f.col === 'day_date' && f.op === 'gte'))
      .map((x) => [x.table, x.filters.some((f) => f.col === 'day_date' && f.op === 'lte')]));
    R.ok('every day-keyed window read has the ceiling', fixedBounds.length >= 4 && fixedBounds.every(([, ok]) => ok), JSON.stringify(fixedBounds));
    // Only the day-10 rows fall in the range: 300 + 100 + 80.
    R.eq(await page.locator('#kpiSpend').innerText(), '$480', 'the numbers are the range’s, not 30 days’');
    R.eq(await fields(page), [day(12), day(8)], 'the fields show the range that was asked for');
    R.eq(await lit(page), [], 'and no rolling quick pick claims to be the window');
    const label = await page.locator('#kpiSpendDelta').innerText();
    R.ok('the KPI caption names the dates, not a bucket', /\d{4}\s–\s.*\d{4}/.test(label), label);
    R.not(await page.locator('#dailyTitle').innerText(), 'last', 'the daily table title does not say "last N days"');
    R.eq(await page.locator('#platformBody tr', { hasText: 'Meta Ads' }).locator('a.mo-next').getAttribute('href'),
      `/v2/marketing-overview.html?start=${day(12)}&end=${day(8)}&tab=campaigns&platform=meta_ads`, 'links into the drill keep the range');
    await page.click('.sdr-presets .bcn-btn[data-days="30"]');
    await page.waitForFunction(() => document.getElementById('kpiSpend').textContent === '$1,920');
    let params = await q(page);
    R.eq([params.days, params.start, params.end], ['30', undefined, undefined], 'choosing a window returns to rolling');
    R.eq(await lit(page), ['30d'], 'and the quick pick is what is marked');
    // The page's own read of a rolling window keeps the query it always had:
    // a floor and no ceiling. (The drill resolves "last N days" to real dates
    // before reading, because its prior-period compare needs a span, so its
    // reads carry both.)
    const rolling = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'marketing_kpis_daily')
      .map((x) => x.filters.filter((f) => f.col === 'day_date').map((f) => f.op).join(',')));
    R.ok('a rolling window keeps the query it always had', rolling.includes('gte'), rolling.join(' | '));
    await page.close();

    // A range that is not real dates is not sent to the database: default window.
    page = await suite.open('/v2/marketing-overview.html?start=2026-02-31&end=2026-03-02', TABLES, { ready: overviewReady });
    R.eq(await lit(page), ['30d'], 'an impossible date falls back to the default, and says 30d');
    await page.close();
    page = await suite.open('/v2/marketing-overview.html?tab=campaigns&start=2026-02-31&end=2026-03-02&platform=<img src=x onerror=window.__PWNED__=1>', TABLES, { ready: overviewReady });
    R.eq(await lit(page), ['30d'], 'with the drill open likewise');
    R.ok('a hostile platform value is text, not HTML', (await page.evaluate(() => window.__PWNED__)) === undefined);
    await page.close();

    // Typing a calendar range is the point of the shared control: Marketing
    // used to be readable only in 7/14/30/90-day buckets, and only Explorer
    // could be asked for a start and an end (2026-11-20).
    page = await suite.open('/v2/marketing-overview.html?days=30', TABLES, { ready: overviewReady });
    R.eq(await page.locator('#kpiSpend').innerText(), '$1,920', '30 days to start with');
    await typeRange(page, day(12), day(8));
    await page.waitForFunction(() => document.getElementById('kpiSpend').textContent === '$480');
    params = await q(page);
    R.eq([params.start, params.end, params.days], [day(12), day(8), undefined], 'a typed range goes in the address bar as dates');
    R.eq(await lit(page), [], 'and no quick pick is marked');
    // The last read may be the drill's prior-period compare, so look for the
    // typed range among the reads rather than at whichever one came last.
    const typedKq = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'marketing_kpis_daily')
      .map((x) => x.filters.filter((f) => f.col === 'day_date').map((f) => `${f.op}:${f.val}`).sort().join(',')));
    R.ok('and it is what was read from the database', typedKq.includes(`gte:${day(12)},lte:${day(8)}`), typedKq.join(' | '));
    // A backwards pair is not a range: nothing loads and the fields go back.
    await typeRange(page, day(2), day(20));
    await page.waitForTimeout(120);
    R.eq(await fields(page), [day(12), day(8)], 'a backwards range is put back, not loaded');
    R.eq(await page.locator('#kpiSpend').innerText(), '$480', 'and the numbers do not move');
    await page.close();

    // A typed range reaches the drill too: one control, one window, both tabs.
    page = await suite.open('/v2/marketing-overview.html?tab=campaigns&days=30', TABLES, { ready: overviewReady });
    await page.waitForFunction(drillReady);
    await typeRange(page, day(12), day(8));
    await page.waitForFunction((d) => new URLSearchParams(location.search).get('start') === d, day(12));
    R.eq((await q(page)).end, day(8), 'the typed end is written down');
    R.eq(await lit(page), [], 'and clears the quick pick');
    // Day by day is the drill's daily series (it has no chart since
    // 2026-12-01), so the typed window shows up as the days it lists.
    // The fixture has days 1, 3, 10 and 20, so a window of day 12 to day 8
    // holds exactly one of them: anything else means the drill kept its own.
    await page.click('#mxDayDetails summary');
    await page.waitForFunction((d) => {
      const t = document.getElementById('mxDayBody')?.textContent || '';
      return t.includes(d);
    }, day(10));
    const drillDays = await page.$$eval('#mxDayBody tr .mx-c-name', (n) => n.map((x) => x.textContent.trim()));
    R.eq(drillDays, [day(10)], 'and the drill reloaded on that range');
    await page.close();

    // ── 7. Ad Studio -> back to the result ───────────────────────────────
    page = await suite.open('/v2/ad-studio.html?ad=a1', { ad_ideas: [], ad_studio_ads: [STUDIO_AD] },
      { ready: () => !!document.querySelector('#detail .as-title') });
    R.has(await page.locator('#detail .as-title').innerText(), 'Dad Hat UGC', 'Ad Studio opens on the linked ad');
    const back = page.locator('#detail a', { hasText: 'See results in Marketing' });
    R.eq(await back.getAttribute('href'), '/v2/marketing-overview.html?tab=campaigns&ad=a1', 'and links back to that ad’s result');
    await page.close();

    page = await suite.open('/v2/marketing-overview.html?tab=campaigns&ad=a1', TABLES, { ready: overviewReady });
    await page.waitForFunction(drillReady);
    R.eq(await drillLevel(page), 'Ads', 'the drill finds the ad’s ad set from the ad alone');
    R.has(await trail(page), 'Holiday Prospecting');
    R.has(await page.locator('#mxBody tr[data-focus-ad]').innerText(), 'Dad Hat UGC', 'and marks the ad');
    R.eq(await page.locator('#mxBody tr[data-focus-ad]').count(), 1);
    const [focusBg, otherBg] = await page.evaluate(() => [...document.querySelectorAll('#mxBody tr[data-idx]')]
      .sort((x) => (x.hasAttribute('data-focus-ad') ? -1 : 1)).map((tr) => getComputedStyle(tr.querySelector('.mx-c-name')).backgroundColor));
    R.ok('visibly, not only in the markup', focusBg !== otherBg, `${focusBg} vs ${otherBg}`);
    params = await q(page);
    R.eq([params.platform, params.campaign, params.adset, params.ad], ['meta_ads', 'c1', 's1', 'a1'], 'the address bar is the full selection');
    await page.close();

    page = await suite.open('/v2/marketing-overview.html?tab=campaigns&ad=gone&days=7', TABLES, { ready: overviewReady });
    await page.waitForFunction(drillReady);
    R.has(await page.locator('#mxCaveat').innerText(), 'linked ad has no rows', 'an ad outside the range is explained, not silently dropped');
    R.eq(await drillLevel(page), 'By platform');
    await page.close();
  } catch (err) {
    R.ok('suite ran to completion', false, err && err.stack ? err.stack : String(err));
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
