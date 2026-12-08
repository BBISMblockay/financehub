/* /v2/seo-keywords.html: the filters added to the Keyword set and Observed
 * rankings tables (2026-12-07), and the rule under them — every row is
 * already loaded, so narrowing the list must not ask the database for
 * anything. It also pins the two headers' alignment fix, because Beacon's
 * default is right-aligned and these tables' word columns are not.
 *
 * Runs the REAL page against a fake Supabase.
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('seo-keywords-filters');

const CO = 'test-company';
// Four keywords: two active, one paused, one from another source; three
// observed, one never.
const SET = [
  ['k1', 'baseball backpacks', 'manual', true],
  ['k2', 'baseball caps', 'search_console_clicks', true],
  ['k3', 'vintage tee', 'manual', false],
  ['k4', 'dad hats', 'collection', true],
];
const tables = {
  seo_keyword_set: SET.map(([id, keyword, source, is_active]) => ({
    id, company_entity_id: CO, keyword, keyword_norm: keyword, source, is_active, priority: 1, created_at: '2026-09-26',
  })),
  seo_keyword_landscape_v: SET.map(([id, keyword, , is_active], i) => ({
    id: 'l' + id, company_entity_id: CO, keyword_id: id, keyword, device: 'desktop', provider: 'dataforseo', is_active,
    our_serp_position: i + 2, latest_observed_on: i === 3 ? null : '2026-12-01', latest_run_id: i === 3 ? null : 'r1',
    results_in_latest_run: i === 3 ? null : 18, search_console_avg_position_28d: 6 + i, search_console_clicks_28d: 30,
    search_console_window_start: '2026-11-01', search_console_window_end: '2026-11-28', movement: null,
    latest_top_results: [{ position: 1, domain: 'rival.com', url: 'https://rival.com/a', title: 'Rival' }],
  })),
  seo_serp_features_v: [], seo_competitor_domains: [], seo_competitor_share_v: [], seo_competitor_page_types_v: [],
  seo_serp_schedules: [], seo_serp_runs: [], seo_serp_provider_tasks: [],
  seo_projects: [], seo_tasks: [], seo_recommendations_v: [],
};

(async () => {
  const suite = await startSuite();
  try {
    const page = await suite.open('/v2/seo-keywords.html', tables, {
      rpc: { can_approve_seo_tasks: true },
      ready: () => !!document.querySelector('#kwBody tr[data-id]'),
    });
    const reads = () => page.evaluate(() => window.__QUERIES__.length);
    const before = await reads();
    const kws = () => page.$$eval('#kwBody td.kw', (t) => t.map(x => x.textContent.trim()));
    const count = () => page.locator('#kwCount').innerText();

    // ── Keyword set ─────────────────────────────────────────────────────
    R.eq(await kws(), ['baseball backpacks', 'baseball caps', 'vintage tee', 'dad hats'], 'the whole set by default');
    R.eq(await count(), '(4)');

    await page.fill('#kwSearch', 'baseball');
    R.eq(await kws(), ['baseball backpacks', 'baseball caps'], 'search');
    R.eq(await count(), '(2 of 4)', 'the count says how much is hidden');
    await page.fill('#kwSearch', '');

    await page.selectOption('#kwStatus', 'paused');
    R.eq(await kws(), ['vintage tee'], 'status: paused');
    await page.selectOption('#kwStatus', 'active');
    R.eq(await kws(), ['baseball backpacks', 'baseball caps', 'dad hats'], 'status: active');
    await page.selectOption('#kwStatus', '');

    // The source list is built from the rows themselves, with SILO's own
    // labels, never raw column values.
    R.eq(await page.$$eval('#kwSource option', (o) => o.map(x => x.textContent)),
      ['All sources', 'Collection', 'Added by hand', 'Search Console: clicks'], 'one option per source present');
    await page.selectOption('#kwSource', 'manual');
    R.eq(await kws(), ['baseball backpacks', 'vintage tee'], 'source');
    await page.selectOption('#kwSource', '');

    await page.fill('#kwSearch', 'zzz');
    R.has(await page.locator('#kwBody').innerText(), 'No keyword matches these filters', 'and an empty list says the filters did it');
    R.not(await page.locator('#kwBody').innerText(), 'No keywords yet', 'never "you have none"');
    await page.fill('#kwSearch', '');

    // ── Observed rankings ───────────────────────────────────────────────
    await page.click('[data-pane="rankings"]');
    const rk = () => page.$$eval('#rkBody tr.sk-kwrow td.kw', (t) => t.map(x => x.textContent.trim().replace(/^▸\s*/, '')));
    R.eq((await rk()).length, 4, 'every keyword on this device and source');
    await page.selectOption('#rkState', 'observed');
    R.eq((await rk()).length, 3, 'observed only');
    await page.selectOption('#rkState', 'unobserved');
    R.eq(await rk(), ['dad hats'], 'never observed only');
    await page.selectOption('#rkState', '');
    await page.fill('#rkSearch', 'caps');
    R.eq(await rk(), ['baseball caps'], 'search');
    await page.fill('#rkSearch', 'zzz');
    R.has(await page.locator('#rkBody').innerText(), 'No keyword matches these filters');
    await page.fill('#rkSearch', '');

    R.eq(await reads(), before, 'none of the filtering read anything');

    // ── Headers sit over their columns ──────────────────────────────────
    const align = (sel) => page.$$eval(sel, (th) => th.map(x => [x.textContent.trim(), getComputedStyle(x).textAlign]));
    R.eq(await align('.sk-pane[data-pane="rankings"] thead th'),
      [['Keyword', 'left'], ['Our position', 'left'], ['Movement', 'left'], ['SC avg pos (28d)', 'right'],
        ['SC clicks (28d)', 'right'], ['Top of page', 'left'], ['On the page', 'left'], ['Results', 'right'], ['Observed', 'left']],
      'word headers left, numbers right');

    // ── The page does not explain itself ────────────────────────────────
    const text = await page.locator('.silo-main').innerText();
    R.not(text, 'A keyword being here says nothing about rankings');
    R.not(text, 'Curated by SEO approvers');
    R.not(text, 'Depth counts every slot');

    // ── The schedule line matches the workflow ──────────────────────────
    // .github/workflows/seo-serp-sync.yml is cron "37 8-23/3 * * 1".
    // The tracking card sits on another pane, so read the DOM, not what is
    // on screen.
    const allText = await page.evaluate(() => document.querySelector('.silo-main').textContent);
    R.has(allText, 'Runs Mondays from 08:37 UTC');
    R.not(allText, '09:15');
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
