/* Search performance (/v2/seo-overview.html): the "Top search results" table —
 * its column headers, and the search / minimum / sort controls added 2026-12-07.
 *
 * Why this suite exists. Two faults were live here and are easy to bring back:
 *
 *   1. "More columns" is meant to hide the EXTRA columns (Prior, Days). The CSS
 *      selector was `.seo-table-adv th.num`, without `.adv`, so it hid EVERY
 *      numeric header while its cells stayed — Clicks, Change, Impr., CTR and
 *      Pos. read as five unlabelled columns of numbers.
 *   2. The Queries table's Prior and Days CELLS carried no `.adv`, so they
 *      showed while their headers did not, putting every value one column off.
 *
 *   3. Filtering and sorting are over the 25 rows the RPCs already returned.
 *      A filter that re-queried would change what "top 25" means underneath
 *      the reader.
 *
 * Runs the REAL page against a fake Supabase.
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('seo-search-performance-tops');

const overview = (args) => {
  const dd = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const back = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
  const final = dd(3);
  const end = args.p_end || final;
  const start = back(end, (args.p_days || 28) - 1);
  return {
    freshness: { max_day: final, min_day: dd(400), days_ingested: 397, lag_days: 3, property_count: 1, last_synced_at: null, site_url: 'https://example.com' },
    window: { start, end, days_requested: args.p_days, days_present: args.p_days, prior_start: back(start, args.p_days), prior_end: back(start, 1) },
    current: { clicks: 1120, impressions: 92000, ctr: 0.0122, position: 14.2, days_present: args.p_days, query_5000_row_days: 0, unmeasured_days: 0, truncated_days: 0, page_attributed_share: 0.81, unattributed_query_click_share: 0.34 },
    prior: { clicks: 990, impressions: 88000, ctr: 0.0112, position: 15.0 },
    series: [{ day: start, clicks: 10, impressions: 800, ctr: 0.0125, position: 14, query_5000_rows: false }],
  };
};
// Clicks descend with the list, impressions ascend against it, and position
// ascends too, so every sort gives a different order and none of them can
// pass by accident.
const topPages = () => [
  ['/collections/backpacks', 220, 9, 4000, 0.011, 12.0],
  ['/collections/caps', 150, -20, 8000, 0.021, 7.5],
  ['/products/ronin-backpack', 40, 31, 12000, 0.031, 3.2],
  // No row in the prior window: the RPC returns null, and the page renders
  // it as "not returned" — absent, not a flat zero.
  ['/collections/new-drop', 30, null, 900, 0.004, 22.0],
].map(([p, clicks, change, impressions, ctr, position]) => ({
  page: 'https://example.com' + p, page_path: p, clicks, prior_clicks: change == null ? null : clicks - change,
  clicks_change: change, clicks_change_pct: change == null ? null : change / 100, impressions, ctr, position, days_present: 28,
}));
const topQueries = () => [
  ['baseball backpacks', 210, 1000],
  ['caps for dads', 90, 5000],
].map(([query, clicks, impressions]) => ({
  query, clicks, prior_clicks: null, clicks_change: 0, clicks_change_pct: null,
  impressions, ctr: 0.02, position: 9, days_present: 28,
}));

const ready = () => /days loaded|Load failed/.test(document.getElementById('status')?.textContent || '');
const shown = (page, sel) => page.$$eval(sel, (els) => els.filter(e => e.getBoundingClientRect().width > 0).map(e => e.textContent.trim()));

(async () => {
  const suite = await startSuite();
  try {
    const rpc = { search_console_overview: overview, search_console_top_pages: topPages, search_console_top_queries: topQueries };
    const page = await suite.open('/v2/seo-overview.html', {}, { rpc, ready });

    // ── 1. Every column shown carries a header ──────────────────────────
    R.eq(await shown(page, '#pagesTable thead th'), ['Page', 'Clicks', 'Change', 'Impr.', 'CTR', 'Pos.'],
      'the default columns are all labelled');
    R.eq((await shown(page, '#pagesTable tbody tr:first-child td')).length, 6, 'and the row has exactly those cells');

    await page.click('#btnTableAdv');
    R.eq(await shown(page, '#pagesTable thead th'), ['Page', 'Clicks', 'Prior', 'Change', 'Impr.', 'CTR', 'Pos.', 'Days'],
      'More columns adds Prior and Days, with their headers');
    R.eq((await shown(page, '#pagesTable tbody tr:first-child td')).length, 8);

    await page.click('[data-tops="queries"]');
    R.eq(await shown(page, '#queriesTable thead th'), ['Query', 'Clicks', 'Prior', 'Change', 'Impr.', 'CTR', 'Pos.', 'Days'],
      'the queries table matches it');
    R.eq((await shown(page, '#queriesTable tbody tr:first-child td')).length, 8, 'with no cell left over from a hidden header');
    await page.click('#btnTableAdv');
    R.eq((await shown(page, '#queriesTable tbody tr:first-child td')).length, 6, 'and none left over the other way');
    await page.click('[data-tops="pages"]');

    // ── 2. Search, minimum and sort ─────────────────────────────────────
    const rpcs = () => page.evaluate(() => window.__QUERIES__.filter(q => String(q.table).startsWith('rpc:')).length);
    const before = await rpcs();
    const paths = () => page.$$eval('#pagesTable tbody td.path', (t) => t.map(x => x.textContent));
    const queries = () => page.$$eval('#queriesTable tbody td.q', (t) => t.map(x => x.textContent));

    R.eq(await paths(), ['/collections/backpacks', '/collections/caps', '/products/ronin-backpack', '/collections/new-drop'], 'clicks, highest first, by default');
    R.has(await page.locator('#pagesBody').innerText(), 'not returned', 'a page absent from the prior window says so');

    await page.fill('#topsSearch', 'backpack');
    R.eq(await paths(), ['/collections/backpacks', '/products/ronin-backpack'], 'search matches the page path');
    R.eq(await queries(), ['baseball backpacks'], 'and the query text on the other tab');
    await page.fill('#topsSearch', 'zzz');
    R.eq(await paths(), [], 'nothing matches');
    R.has(await page.locator('#pagesBody').innerText(), 'No page matches these filters', 'and the table says the filters did it');
    await page.fill('#topsSearch', '');

    await page.selectOption('#topsMinClicks', '100');
    R.eq(await paths(), ['/collections/backpacks', '/collections/caps'], 'minimum clicks');
    await page.selectOption('#topsMinClicks', '0');

    await page.selectOption('#topsSort', 'impressions');
    R.eq(await paths(), ['/products/ronin-backpack', '/collections/caps', '/collections/backpacks', '/collections/new-drop'], 'sort: impressions');
    await page.selectOption('#topsSort', 'ctr');
    R.eq(await paths(), ['/products/ronin-backpack', '/collections/caps', '/collections/backpacks', '/collections/new-drop'], 'sort: CTR');
    await page.selectOption('#topsSort', 'position');
    R.eq(await paths(), ['/products/ronin-backpack', '/collections/caps', '/collections/backpacks', '/collections/new-drop'], 'sort: position, best first');
    await page.selectOption('#topsSort', 'change');
    R.eq(await paths(), ['/products/ronin-backpack', '/collections/backpacks', '/collections/caps', '/collections/new-drop'],
      'sort: change — a fall sorts below a rise, and "not returned" below both, never among the zeroes');
    await page.selectOption('#topsSort', 'clicks');
    R.eq(await paths(), ['/collections/backpacks', '/collections/caps', '/products/ronin-backpack', '/collections/new-drop'], 'back to clicks');

    R.eq(await rpcs(), before, 'none of it asked the database for anything');

    // ── 3. The foot line is facts about this window, not an explainer ───
    const foot = await page.locator('#topsFoot').innerText();
    // The sort reorders the top 25 by clicks; it does not fetch a different
    // top, so the line has to keep saying which 25 these are.
    R.has(foot, 'Top 4 pages by clicks');
    // Prior and Change are a comparison, so the line names what they compare
    // against; without it nothing on the table says.
    R.ok('the foot names the prior window the Change column measures against', / against \w+ \d+ → \w+ \d+/.test(foot));
    const headTitles = await page.evaluate(() => [...document.querySelectorAll('#pagesBody')]
      .flatMap(b => [...b.closest('table').querySelectorAll('thead th')].map(th => `${th.textContent.trim()}:${th.title}`)));
    R.ok('and the Prior and Change columns themselves say what they hold',
      headTitles.includes('Prior:Clicks in the period before this one')
      && headTitles.includes('Change:Clicks against the period before this one'));
    await page.fill('#topsSearch', 'backpack');
    R.has(await page.locator('#topsFoot').innerText(), '2 of the top 4 pages by clicks');
    await page.fill('#topsSearch', 'zzz');
    R.eq((await page.locator('#topsFoot').innerText()).trim(), '', 'a table emptied by a filter carries no foot');
    await page.fill('#topsSearch', '');
    await page.selectOption('#topsSort', 'change');
    R.eq(await paths(), ['/products/ronin-backpack', '/collections/backpacks', '/collections/caps', '/collections/new-drop'], 'sort: change again');
    await page.selectOption('#topsSort', 'clicks');
    R.not(foot, 'does not prove');
    R.not(foot, 'the API does not guarantee');
    R.eq(await page.locator('#topsFoot').evaluate(e => e.tagName), 'DIV', 'and it is not tucked behind a disclosure');
    R.eq(await page.locator('.seo-content details').count(), 0, 'no card explains itself behind a Details');
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
