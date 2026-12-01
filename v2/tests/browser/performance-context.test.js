/* Performance: one selection across Overview, Explorer and Ad Studio.
 *
 * Why this suite exists. Overview and Explorer became two tabs of one
 * destination, and the point of that is how quickly someone gets from "what
 * changed?" to the ad and an action. That only holds if:
 *
 *   1. nothing either page could do was lost in the move (the seven Overview
 *      tabs; Explorer's presets, typed dates, drill, filter, columns, compare
 *      and export);
 *   2. the selection survives: the date window, the platform and the campaign
 *      are still there after a refresh, after Back, and after switching tab;
 *   3. there is a next step on the row: Overview -> Explorer's drill, an ad
 *      -> Ad Studio on that ad, and Ad Studio -> back to that ad's result.
 *
 * Runs the REAL pages against a fake Supabase (v2/tests/lib/harness.js).
 *
 * Mutations (each must fail at least one assertion):
 *   PERF_CTX_MUTATION=no-carry        the strip stops carrying the selection between the two tabs
 *   PERF_CTX_MUTATION=no-url          Explorer stops writing its selection to the address bar
 *   PERF_CTX_MUTATION=no-back         Explorer ignores Back / Forward
 *   PERF_CTX_MUTATION=no-window       Overview ignores the window in the address bar
 *   PERF_CTX_MUTATION=no-tab          Overview forgets the open tab on refresh
 *   PERF_CTX_MUTATION=no-drill-link   Overview's rows lose their way into Explorer
 *   PERF_CTX_MUTATION=no-studio-link  an ad row loses its way into Ad Studio
 *   PERF_CTX_MUTATION=no-return       Ad Studio loses its way back to the result
 *   PERF_CTX_MUTATION=no-focus        Explorer no longer finds the ad a link points at
 *   PERF_CTX_MUTATION=range-ignored   Overview swaps a typed range for 30d
 *   PERF_CTX_MUTATION=range-unbounded Overview reads past the end of a typed range
 *   PERF_CTX_MUTATION=range-unnamed   Overview shows a typed range's numbers under a 30d label
 *   PERF_CTX_MUTATION=range-unshown   the shared control ignores a typed range in the address bar
 *   PERF_CTX_MUTATION=range-untyped   typing a date in the control changes nothing
 *   PERF_CTX_MUTATION=summary-forgotten  choosing Summary with a focus present is not written down
 *   PERF_CTX_MUTATION=summary-overridden an explicit Summary loses to the focus default on refresh
 *   PERF_CTX_MUTATION=href-bare       the strip link is the bare page URL (new-tab loses the selection)
 *   PERF_CTX_MUTATION=href-stale      the strip link is never refreshed as the selection changes
 *   PERF_CTX_MUTATION=foreign-campaign Overview filters Campaigns by another platform's campaign
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const assert = require('node:assert/strict');
const R = createReporter('performance-context');

const MUTATIONS = {
  'no-carry': ['/performance-suite.js', "if (!SHARES_CONTEXT.includes(active) || !SHARES_CONTEXT.includes(id)) return base;", 'return base;'],
  'no-url': ['/marketing-explorer.html', "    history[push ? 'pushState' : 'replaceState'](null, '', url);", ''],
  'no-back': ['/marketing-explorer.html', "      if (await readUrl()) runLoad(); else { settleDrill(); render(); }", ''],
  'no-window': ['/marketing-overview.html', "    RANGE = r.end === todayIso() ? { days: r.days, start: null, end: null } : { days: r.days, start: r.start, end: r.end };", '    RANGE = { days: 30, start: null, end: null };'],
  'no-tab': ['/marketing-overview.html', "      setUrlParams({ tab: tab.dataset.tab === 'overview' ? null : tab.dataset.tab });", ''],
  'no-drill-link': ['/marketing-overview.html', '    return `/v2/marketing-explorer.html?${q}`;', "    return '/v2/marketing-explorer.html';"],
  'no-studio-link': ['/marketing-explorer.html', '    const studioLink = (r) => r.adId', '    const studioLink = (r) => false'],
  'no-return': ['/ad-studio.html', 'href="/v2/marketing-explorer.html?ad=${encodeURIComponent(a.ad_id)}"', 'href="/v2/marketing-explorer.html"'],
  'no-focus': ['/marketing-explorer.html', '    if (state.focusAd && !d.adsetId){', '    if (false){'],
  'range-ignored': ['/marketing-overview.html', "    RANGE = r.end === todayIso() ? { days: r.days, start: null, end: null } : { days: r.days, start: r.start, end: r.end };", '    RANGE = { days: 30, start: null, end: null };'],
  'range-unbounded': ['/marketing-overview.html', "  const upTo = (q, col = 'day_date') => isFixedRange() ? q.lte(col, RANGE.end) : q;", "  const upTo = (q) => q;"],
  'range-unnamed': ['/marketing-overview.html', "  const windowLabel = () => isFixedRange() ? `${fmtDay(RANGE.start)} \u2013 ${fmtDay(RANGE.end)}` : `${WINDOW_DAYS}d`;", '  const windowLabel = () => `${WINDOW_DAYS}d`;'],
  'range-unshown': ['/silo-date-range.js', "      if (isDays(days)) return apply({ days });\n      if (isIsoDay(s) && isIsoDay(e) && s <= e) return apply({ start: s, end: e });", '      if (isDays(days)) return apply({ days });'],
  'range-untyped': ['/silo-date-range.js', "      startEl.addEventListener('change', onTyped);\n      endEl.addEventListener('change', onTyped);", ''],
  'summary-forgotten': ['/marketing-overview.html', "(hasFocus ? 'overview' : null)", "null"],
  'summary-overridden': ['/marketing-overview.html', "    if (TABS.includes(wantTab)){ if (wantTab !== 'overview')", "    if (TABS.includes(wantTab) && wantTab !== 'overview'){ if (true)"],
  'href-bare': ['/performance-suite.js', "      link.href = hrefWithContext(active, id, path, window.location?.search);", "      link.href = '/v2/' + path;"],
  'href-stale': ['/performance-suite.js', "      if (link.getAttribute('href') !== href) link.setAttribute('href', href);", ""],
  'foreign-campaign': ['/marketing-overview.html', "(!urlParam('platform') || urlParam('platform') === 'meta_ads') ? urlParam('campaign') : null", "urlParam('campaign')"],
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

const overviewReady = () => /rows loaded|Load failed/.test(document.getElementById('statusText')?.textContent || '');
const explorerReady = () => !!document.querySelector('#mainBody tr.mx-total, #mainBody .mx-empty') && !document.querySelector('#mainBody .mx-spinner');
const q = (page) => page.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));
const trail = (page) => page.locator('#trail').innerText();
const rowNames = (page) => page.$$eval('#mainBody tr[data-idx] .mx-name', (n) => n.map((x) => x.textContent.trim()));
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
      ['overview', 'campaigns', 'creatives', 'redo', 'funnel', 'channels', 'organic'], 'Overview tabs');
    R.eq(await page.$$eval('[data-panel]', (p) => [...new Set(p.map((x) => x.dataset.panel))].sort()),
      ['campaigns', 'channels', 'creatives', 'funnel', 'organic', 'overview', 'redo'], 'every tab still has its panel');
    R.eq(await picks(page), ['7d', '14d', '30d', '90d', '1y', 'YTD'], 'Overview quick picks');
    R.eq((await fields(page)).length, 2, 'and a start and end field, as Explorer has');
    const stripTabs = await page.$$eval('.perf-suite-text', (n) => n.map((x) => x.textContent));
    const pageTabs = await page.$$eval('.bcn-tab[data-tab]', (n) => n.map((x) => x.textContent.trim()));
    R.ok('no page tab repeats a strip tab’s name', !pageTabs.some((t) => stripTabs.includes(t)), `${stripTabs} / ${pageTabs}`);

    // ── 2. Overview: window and tab survive a refresh ────────────────────
    R.eq(await lit(page), ['14d'], 'the window in the address bar is the window shown');
    R.eq(await fields(page), [day(13), day(0)], 'and the fields name its days');
    const sinceSeen = await page.evaluate(() => window.__QUERIES__.find((x) => x.table === 'marketing_kpis_daily').filters.find((f) => f.op === 'gte').val);
    R.eq(sinceSeen, day(13), 'and the window queried');
    await page.click('.bcn-tab[data-tab="campaigns"]');
    R.eq((await q(page)).tab, 'campaigns', 'the open tab is in the address bar');
    await page.reload(); await page.waitForFunction(overviewReady);
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'campaigns', 'refresh keeps the tab');
    R.eq(await lit(page), ['14d'], 'refresh keeps the window');

    // ── 3. Overview -> Explorer, already drilled in ──────────────────────
    const campLink = page.locator('#campaignBody tr', { hasText: 'Holiday Prospecting' }).locator('a.mo-next');
    R.eq(await campLink.getAttribute('href'), '/v2/marketing-explorer.html?days=14&platform=meta_ads&campaign=c1', 'a campaign row links to its ads');
    await page.click('.bcn-tab[data-tab="overview"]');
    R.eq(await page.locator('#platformBody tr', { hasText: 'Google Ads' }).locator('a.mo-next').getAttribute('href'),
      '/v2/marketing-explorer.html?days=14&platform=google_ads', 'a platform row links to its campaigns');
    await page.click('.bcn-tab[data-tab="campaigns"]');
    await Promise.all([page.waitForURL(/marketing-explorer/), campLink.click()]);
    await page.waitForFunction(explorerReady);
    R.has(await trail(page), 'Holiday Prospecting', 'Explorer opens on the campaign');
    R.eq(await page.locator('#tableTitle').innerText(), 'Ad sets');
    R.eq((await fields(page))[0], day(13), 'with Overview’s 14-day window, though Explorer has no 14d button');
    R.eq((await q(page)).days, '14', 'still a rolling window, not two frozen dates');

    // ── 1b. Explorer kept its controls ───────────────────────────────────
    R.eq(await picks(page), ['7d', '30d', '90d', '1y', 'YTD', 'All'], 'Explorer presets');
    R.eq((await fields(page)).length, 2, 'Explorer keeps its typed start and end');
    for (const id of ['rowSearch', 'btnCols', 'cmpToggle', 'btnExport', 'dayDetails'])
      R.ok(`Explorer keeps #${id}`, await page.locator('#' + id).count() === 1);

    // ── 4. Explorer: drill, Back, refresh ────────────────────────────────
    await page.locator('#mainBody tr[data-idx]', { hasText: 'Broad 25-54' }).click();
    R.eq(await page.locator('#tableTitle').innerText(), 'Ads');
    R.eq((await q(page)).adset, 's1', 'the ad set is in the address bar');
    R.eq(await rowNames(page), ['Dad Hat UGC', 'Bundle Carousel']);
    await page.reload(); await page.waitForFunction(explorerReady);
    R.eq(await page.locator('#tableTitle').innerText(), 'Ads', 'refresh keeps the drill');
    R.has(await trail(page), 'Broad 25-54', 'and names it, though the link carries only ids');
    await page.goBack(); await page.waitForFunction(() => document.getElementById('tableTitle').textContent === 'Ad sets');
    R.ok('Back steps out one drill level, on the same page', /marketing-explorer/.test(page.url()));
    R.ok('and the ad set leaves the address bar', !(await q(page)).adset);
    await page.goForward(); await page.waitForFunction(() => document.getElementById('tableTitle').textContent === 'Ads');
    R.eq((await q(page)).adset, 's1', 'Forward steps back in');

    // ── 5. The next action: an ad -> Ad Studio ───────────────────────────
    const studio = page.locator('#mainBody tr[data-idx]', { hasText: 'Dad Hat UGC' }).locator('a.mx-act');
    R.eq(await studio.getAttribute('href'), '/v2/ad-studio.html?ad=a1', 'an ad row opens that ad in Ad Studio');
    R.eq(await page.locator('#mainBody a.mx-act').count(), 2, 'on every ad row');
    await page.goBack(); await page.waitForFunction(() => document.getElementById('tableTitle').textContent === 'Ad sets');
    R.eq(await page.locator('#mainBody a.mx-act').count(), 0, 'and only on ad rows');

    // ── 6. Switching tab keeps the selection ─────────────────────────────
    await Promise.all([page.waitForURL(/marketing-overview/), page.locator('.perf-suite-links a', { hasText: 'Overview' }).click()]);
    await page.waitForFunction(overviewReady);
    let params = await q(page);
    R.eq([params.days, params.platform, params.campaign], ['14', 'meta_ads', 'c1'], 'Overview receives the window and the campaign');
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'campaigns', 'and opens on that campaign');
    R.eq(await page.$$eval('#campaignBody tr', (r) => r.length), 1, 'filtered to it');
    R.has(await page.locator('#campaignBody').innerText(), 'Holiday Prospecting');
    R.eq(await page.locator('#campaignFocus').isHidden(), false, 'with the existing way to show all');
    await Promise.all([page.waitForURL(/marketing-explorer/), page.locator('.perf-suite-links a', { hasText: 'Explorer' }).click()]);
    await page.waitForFunction(explorerReady);
    R.has(await trail(page), 'Holiday Prospecting', 'and Explorer is still on the campaign on the way back');
    R.eq(await page.locator('.perf-suite-links a', { hasText: 'Overview' }).getAttribute('href'),
      '/v2/marketing-overview.html?days=14&platform=meta_ads&campaign=c1', 'the selection is in the real link, at rest');
    await page.close();

    // Opening the other view in a NEW TAB (middle-click, "Open link in new
    // tab") runs no click handler, so the selection has to be in the href
    // itself and stay current as the drill and the dates change.
    page = await suite.open(`/v2/marketing-explorer.html?start=${day(12)}&end=${day(8)}`, TABLES, { ready: explorerReady });
    const ovLink = page.locator('.perf-suite-links a', { hasText: 'Overview' });
    R.eq(await ovLink.getAttribute('href'), `/v2/marketing-overview.html?start=${day(12)}&end=${day(8)}`, 'the fixed range is in the link on load');
    await page.locator('#mainBody tr[data-idx]', { hasText: 'Meta Ads' }).click();
    await page.locator('#mainBody tr[data-idx]', { hasText: 'Holiday Prospecting' }).click();
    R.eq(await ovLink.getAttribute('href'), `/v2/marketing-overview.html?start=${day(12)}&end=${day(8)}&platform=meta_ads&campaign=c1`,
      'and follows the drill without the link being touched');
    await page.goBack(); await page.waitForFunction(() => document.getElementById('tableTitle').textContent === 'Campaigns');
    R.eq(await ovLink.getAttribute('href'), `/v2/marketing-overview.html?start=${day(12)}&end=${day(8)}&platform=meta_ads`, 'and follows Back');
    await page.goForward(); await page.waitForFunction(() => document.getElementById('tableTitle').textContent === 'Ad sets');
    const [fresh] = await Promise.all([suite.context.waitForEvent('page'), ovLink.click({ button: 'middle' })]);
    // The new tab is not opened through suite.open(), so it has no fixtures
    // and may not even get the fake client. What this step proves is the
    // address a native new-tab navigation lands on; what Overview does with
    // that address (the fixed range, the campaign's tab) is asserted above on
    // pages the harness opened.
    await fresh.waitForURL(/marketing-overview\.html/, { waitUntil: 'commit', timeout: 15000 });
    const np = Object.fromEntries(new URL(fresh.url()).searchParams);
    R.eq([np.start, np.end, np.platform, np.campaign], [day(12), day(8), 'meta_ads', 'c1'], 'a new tab opens with the same range and campaign');
    await fresh.close();
    await page.close();

    // Choosing Summary while a campaign is focused is a choice a refresh keeps.
    page = await suite.open('/v2/marketing-overview.html?days=30&platform=meta_ads&campaign=c1', TABLES, { ready: overviewReady });
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'campaigns', 'a focused campaign opens Campaigns by default');
    await page.click('.bcn-tab[data-tab="overview"]');
    R.eq((await q(page)).tab, 'overview', 'Summary is written down while a focus is present');
    await page.reload(); await page.waitForFunction(overviewReady);
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'overview', 'and a refresh stays on Summary');
    R.eq((await q(page)).campaign, 'c1', 'with the campaign still selected for Explorer');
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

    // A campaign on another platform is carried, not used as Overview's Meta filter.
    page = await suite.open('/v2/marketing-overview.html?days=30&platform=google_ads&campaign=g1', TABLES, { ready: overviewReady });
    R.eq(await page.locator('.bcn-tab--active').getAttribute('data-tab'), 'overview', 'a non-Meta campaign does not hijack the Campaigns tab');
    await page.click('.bcn-tab[data-tab="campaigns"]');
    R.eq(await page.$$eval('#campaignBody tr', (r) => r.length), 2, 'which still lists every Meta campaign');
    R.eq((await q(page)).campaign, 'g1', 'while the selection stays in the address bar for Explorer');
    await page.close();

    // A window Overview has no button for is shown and named, not swapped for 30d.
    page = await suite.open('/v2/marketing-overview.html?days=365', TABLES, { ready: overviewReady });
    R.eq(await lit(page), ['1y'], 'Explorer’s 1y is honoured on Overview');
    await page.click('.sdr-presets .bcn-btn[data-days="7"]');
    await page.waitForFunction(() => new URLSearchParams(location.search).get('days') === '7');
    R.ok('choosing a window updates the address bar', true);
    await page.close();

    // A typed range that ends before today is shown AS that range -- never
    // quietly replaced by 30d under numbers someone will read as the range.
    page = await suite.open(`/v2/marketing-overview.html?start=${day(12)}&end=${day(8)}&platform=meta_ads`, TABLES, { ready: overviewReady });
    const kq = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'marketing_kpis_daily')
      .map((x) => x.filters.filter((f) => f.col === 'day_date').map((f) => `${f.op}:${f.val}`).sort().join(',')));
    R.eq([...new Set(kq)], [`gte:${day(12)},lte:${day(8)}`], 'the KPI read is bounded on both sides');
    const fixedBounds = await page.evaluate(() => window.__QUERIES__
      .filter((x) => ['v_marketing_mer_daily', 'meta_ad_performance_daily', 'redo_marketing_daily_v', 'meta_custom_conversion_daily_v'].includes(x.table))
      .map((x) => [x.table, x.filters.some((f) => f.col === 'day_date' && f.op === 'lte')]));
    R.ok('every day-keyed read has the ceiling', fixedBounds.length >= 4 && fixedBounds.every(([, ok]) => ok), JSON.stringify(fixedBounds));
    // Only the day-10 rows fall in the range: 300 + 100 + 80.
    R.eq(await page.locator('#kpiSpend').innerText(), '$480', 'the numbers are the range’s, not 30 days’');
    R.eq(await fields(page), [day(12), day(8)], 'the fields show the range that was asked for');
    R.eq(await lit(page), [], 'and no rolling quick pick claims to be the window');
    const label = await page.locator('#kpiSpendDelta').innerText();
    R.ok('the KPI caption names the dates, not a bucket', /\d{4}\s–\s.*\d{4}/.test(label), label);
    R.not(await page.locator('#dailyTitle').innerText(), 'last', 'the daily table title does not say "last N days"');
    R.eq(await page.locator('#platformBody tr', { hasText: 'Meta Ads' }).locator('a.mo-next').getAttribute('href'),
      `/v2/marketing-explorer.html?start=${day(12)}&end=${day(8)}&platform=meta_ads`, 'links into Explorer keep the range');
    await page.click('.sdr-presets .bcn-btn[data-days="30"]');
    await page.waitForFunction(() => document.getElementById('kpiSpend').textContent === '$1,920');
    params = await q(page);
    R.eq([params.days, params.start, params.end], ['30', undefined, undefined], 'choosing a window returns to rolling');
    R.eq(await lit(page), ['30d'], 'and the quick pick is what is marked');
    const rolling = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'marketing_kpis_daily').pop()
      .filters.filter((f) => f.col === 'day_date').map((f) => f.op));
    R.eq(rolling, ['gte'], 'a rolling window keeps the query it always had');
    await page.close();

    // A range that is not real dates is not sent to the database: default window.
    page = await suite.open('/v2/marketing-overview.html?start=2026-02-31&end=2026-03-02', TABLES, { ready: overviewReady });
    R.eq(await lit(page), ['30d'], 'an impossible date falls back to the default, and says 30d');
    await page.close();
    page = await suite.open('/v2/marketing-explorer.html?start=2026-02-31&end=2026-03-02&platform=<img src=x onerror=window.__PWNED__=1>', TABLES, { ready: explorerReady });
    R.eq(await lit(page), ['30d'], 'Explorer likewise');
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
    const typedKq = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'marketing_kpis_daily').pop()
      .filters.filter((f) => f.col === 'day_date').map((f) => `${f.op}:${f.val}`).sort().join(','));
    R.eq(typedKq, `gte:${day(12)},lte:${day(8)}`, 'and it is what was read from the database');
    // A backwards pair is not a range: nothing loads and the fields go back.
    await typeRange(page, day(2), day(20));
    await page.waitForTimeout(120);
    R.eq(await fields(page), [day(12), day(8)], 'a backwards range is put back, not loaded');
    R.eq(await page.locator('#kpiSpend').innerText(), '$480', 'and the numbers do not move');
    await page.close();

    // Explorer types the same way, and its own range reaches the address bar.
    page = await suite.open('/v2/marketing-explorer.html?days=30', TABLES, { ready: explorerReady });
    await typeRange(page, day(12), day(8));
    await page.waitForFunction((d) => new URLSearchParams(location.search).get('start') === d, day(12));
    R.eq((await q(page)).end, day(8), 'Explorer writes the typed end too');
    R.eq(await lit(page), [], 'and clears the quick pick');
    await page.close();

    // ── 7. Ad Studio -> back to the result ───────────────────────────────
    page = await suite.open('/v2/ad-studio.html?ad=a1', { ad_ideas: [], ad_studio_ads: [STUDIO_AD] },
      { ready: () => !!document.querySelector('#detail .as-title') });
    R.has(await page.locator('#detail .as-title').innerText(), 'Dad Hat UGC', 'Ad Studio opens on the linked ad');
    const back = page.locator('#detail a', { hasText: 'See results in Explorer' });
    R.eq(await back.getAttribute('href'), '/v2/marketing-explorer.html?ad=a1', 'and links back to that ad’s result');
    await page.close();

    page = await suite.open('/v2/marketing-explorer.html?ad=a1', TABLES, { ready: explorerReady });
    R.eq(await page.locator('#tableTitle').innerText(), 'Ads', 'Explorer finds the ad’s ad set from the ad alone');
    R.has(await trail(page), 'Holiday Prospecting');
    R.has(await page.locator('#mainBody tr[data-focus-ad]').innerText(), 'Dad Hat UGC', 'and marks the ad');
    R.eq(await page.locator('#mainBody tr[data-focus-ad]').count(), 1);
    const [focusBg, otherBg] = await page.evaluate(() => [...document.querySelectorAll('#mainBody tr[data-idx]')]
      .sort((x) => (x.hasAttribute('data-focus-ad') ? -1 : 1)).map((tr) => getComputedStyle(tr.querySelector('.mx-c-name')).backgroundColor));
    R.ok('visibly, not only in the markup', focusBg !== otherBg, `${focusBg} vs ${otherBg}`);
    params = await q(page);
    R.eq([params.platform, params.campaign, params.adset, params.ad], ['meta_ads', 'c1', 's1', 'a1'], 'the address bar is the full selection');
    await page.close();

    page = await suite.open('/v2/marketing-explorer.html?ad=gone&days=7', TABLES, { ready: explorerReady });
    R.has(await page.locator('#caveat').innerText(), 'linked ad has no rows', 'an ad outside the range is explained, not silently dropped');
    R.eq(await page.locator('#tableTitle').innerText(), 'By platform');
    await page.close();
  } catch (err) {
    R.ok('suite ran to completion', false, err && err.stack ? err.stack : String(err));
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
