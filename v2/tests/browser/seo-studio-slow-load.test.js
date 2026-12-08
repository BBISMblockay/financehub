/* /v2/seo-studio.html against a database that is having a bad moment.
 *
 * The recommendations query took about 4.6 s of the 8 s a browser statement
 * is allowed on production, so a slow moment pushed it over: the page showed
 * nothing at all and a reader had to press Refresh themselves, sometimes more
 * than once. One retry, and a queue that goes up before Shopify's names and
 * photos are read, are what this suite pins -- plus the cache the page now
 * asks the database to refresh before it reads (20261208043000), which has to
 * come FIRST and must never be able to stop the page loading. */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('seo-studio-slow-load');

const CO = 'test-company';
const SITE = 'https://www.baseballism.com';
const rec = (handle, i) => ({
  company_entity_id: CO, opportunity_class: 'page_one_not_top3', class_label: 'Page one, not top 3',
  keyword_id: null, keyword_cluster: null, provider: 'dataforseo', location_name: 'United States',
  keyword: `baseball ${handle}`, device: 'desktop', our_position: 4, our_url: `${SITE}/collections/${handle}`,
  our_page_type: 'collection', competitor_domain: 'bl101.com', competitor_url: 'https://www.bl101.com/x',
  competitor_position: 1, competitor_page_type: 'collection', sc_clicks_28d: 10, sc_impressions_28d: 1000,
  score: 1000 - i, evidence_strength: 'moderate', search_console_avg_position_28d: 6.7,
  observation_runs: 1, movement: null, is_at_risk: false, observed_single_run: true,
  suggested_action: 'Page one but not top 3 for this keyword.', paa_questions: null,
  refreshed_at: '2026-12-07T04:31:00+00:00',
});
const HANDLES = ['backpacks', 'gloves', 'socks'];
const tables = {
  seo_recommendations_v: HANDLES.map(rec),
  seo_keyword_landscape_v: [], search_console_site_daily: [], search_console_page_daily: [],
  seo_tasks: [], seo_task_publications: [], page_inspections: [], seo_projects: [],
  shopify_collections: HANDLES.map((h, i) => ({
    company_entity_id: CO, shopify_collection_id: `gid://shopify/Collection/${i}`, handle: h,
    title: h === 'backpacks' ? 'Ball Backpacks' : h, description: '', seo_title_override: null,
    seo_description_override: null, products_count: 5, missing_since: null, updated_at: '2026-09-26',
  })),
  shopify_collection_products: [], products_master: [],
};

(async () => {
  const suite = await startSuite();
  try {
    // ── 1. A timed-out recommendations read is tried once more ──────────
    const ready = () => !!document.querySelector('#queue [data-key]');
    const page = await suite.open('/v2/seo-studio.html', tables, {
      ready, failOnce: { seo_recommendations_v: 'canceling statement due to statement timeout' },
    });
    R.eq(JSON.stringify(await page.evaluate(() => window.__TIMED_OUT__)), JSON.stringify(['seo_recommendations_v']),
      'the first read really did time out');
    R.eq(await page.locator('#queue [data-key]').count(), 3, 'and the page loaded anyway, without the reader pressing Refresh');
    R.not(await page.locator('#status').innerText(), 'longer than the 8 s limit', 'a retry that worked is not reported as a failure');
    R.eq(await page.evaluate(() => window.__QUERIES__.filter(q => q.table === 'seo_recommendations_v').length), 2,
      'exactly one retry, not a loop');

    // ── 2. The queue does not wait for Shopify's names and photos ───────
    // The Shopify read is held open: with the queue on screen while it hangs,
    // the page cannot have been waiting for it. Those are two more round
    // trips on a page whose first read already takes seconds.
    const held = await suite.open('/v2/seo-studio.html', tables, { ready, gateTables: ['shopify_collections'] });
    R.eq(await held.locator('#queue [data-key]').count(), 3, 'the queue is drawn while Shopify is still being read');
    R.eq(JSON.stringify(await held.locator('#queue .ss-card-title').allInnerTexts()), JSON.stringify(['Backpacks', 'Gloves', 'Socks']),
      'with the name its path gives, until Shopify answers');
    await held.evaluate(() => window.__RELEASE_TABLE__('shopify_collections'));
    await held.waitForFunction(() => [...document.querySelectorAll('#queue .ss-card-title')].some(e => e.textContent.trim() === 'Ball Backpacks'), null, { timeout: 8000 });
    R.has(await held.locator('#queue').innerText(), 'Ball Backpacks', 'Shopify\'s own title lands when its read returns');

    // ── 3. The cache is refreshed BEFORE the list is read ───────────────
    // seo_recommendations_v is served from a cache the first reader after a
    // sync rebuilds (20261208043000). If the page read the list first and
    // refreshed after, it would show the previous sync's list every time.
    const order = await page.evaluate(() => window.__QUERIES__
      .filter(q => q.table === 'rpc:refresh_seo_recommendations_cache' || q.table === 'seo_recommendations_v')
      .map(q => q.table));
    R.eq(order[0], 'rpc:refresh_seo_recommendations_cache', 'the refresh is asked for before the list is read');
    R.eq(order.filter(t => t.startsWith('rpc:')).length, 1, 'asked once per load, not once per read');
    // And the reader is told the list is as of a sync, not of this moment.
    R.has((await page.locator('#queueCount').innerText()).toLowerCase(), 'as of dec 7', 'the queue says when the list was computed');

    // ── 4. A refresh that fails does not stop the page ──────────────────
    // The refresh can raise for reasons a reader cannot act on (its own 60 s
    // cap on a first build, a lock). Whatever happened, the cache still holds
    // the previous sync's list, and showing that beats showing nothing.
    const refused = await suite.open('/v2/seo-studio.html', tables, {
      ready, rpc: { refresh_seo_recommendations_cache: () => ({ __error: { code: '57014', message: 'canceling statement due to statement timeout' } }) },
    });
    R.eq(await refused.locator('#queue [data-key]').count(), 3, 'the queue is served from the cache even when the refresh failed');
    R.not(await refused.locator('#status').innerText(), 'refresh', 'a failed refresh is not reported to the reader as an error');

    // ── 5. An empty list says which empty it is ─────────────────────────
    // supabase-js RESOLVES with { error }, so the page has to read the result
    // rather than wrap the call in a try/catch: without that it cannot tell
    // "no opportunities" from "never computed", and it used to send a reader
    // after a rank check they already have.
    const empty = { ...tables, seo_recommendations_v: [] };
    const broke = await suite.open('/v2/seo-studio.html', empty, {
      ready: () => !!document.querySelector('#queue .ss-empty'),
      rpc: { refresh_seo_recommendations_cache: () => ({ __error: { code: '57014', message: 'canceling statement due to statement timeout' } }) },
    });
    R.has(await broke.locator('#queue').innerText(), 'could not be rebuilt', 'a failed rebuild is not reported as "nothing to work on"');
    R.not(await broke.locator('#queue').innerText(), 'rank check', 'and the reader is not sent after a rank check they already have');
    const genuine = await suite.open('/v2/seo-studio.html', empty, { ready: () => !!document.querySelector('#queue .ss-empty') });
    R.has(await genuine.locator('#queue').innerText(), 'Nothing to work on yet', 'a genuinely empty list still reads as empty');
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
