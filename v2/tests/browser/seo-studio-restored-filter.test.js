/* A browser restores what a page's form controls held, so a reload of
 * /v2/seo-studio.html starts with its filters already filled in. The queue
 * then has to be the FILTERED list from the first render -- count, rows and
 * photos -- not the whole queue behind a search box that says otherwise.
 *
 * The restoration is served, not typed: the suite's transform puts the value
 * on the input the way the browser would, before any of the page's own
 * script runs. */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('seo-studio-restored-filter');

const CO = 'test-company';
const SITE = 'https://www.baseballism.com';
// 30 pages, with the two matches last. The page reads photos for the first
// 24 of the queue at load whatever the filters say, so a match has to sit
// past those 24 for a blank thumbnail to be possible at all.
const HANDLES = ['backpacks', 'gloves', 'socks', 'hoodies', 'jackets', 'tees', 'hats', 'belts',
  'bats', 'bags', 'shorts', 'pants', 'jerseys', 'cleats', 'wristbands', 'batting-gloves',
  'sliders', 'jogger', 'crewneck', 'flannel', 'pullover', 'henley', 'tank', 'polo',
  'windbreaker', 'vest', 'beanie', 'visor', 'ball-caps', 'sun-caps'];
// Two matches, both past the twelfth row: the first opens in the detail pane
// (which loads its own photo), so the SECOND is what proves the QUEUE asked
// for the rows a restored filter put on screen.
const MATCH = 'ball-caps';
const MATCH2 = 'sun-caps';

const rec = (handle, i) => ({
  company_entity_id: CO, opportunity_class: 'page_one_not_top3', class_label: 'Page one, not top 3',
  keyword_id: null, keyword_cluster: null, provider: 'dataforseo', location_name: 'United States',
  keyword: `baseball ${handle}`, device: 'desktop', our_position: 4, our_url: `${SITE}/collections/${handle}`,
  our_page_type: 'collection', competitor_domain: 'bl101.com', competitor_url: 'https://www.bl101.com/x',
  competitor_position: 1, competitor_page_type: 'collection', sc_clicks_28d: 10, sc_impressions_28d: 1000,
  score: 1000 - i, evidence_strength: 'moderate', search_console_avg_position_28d: 6.7,
  observation_runs: 1, movement: null, is_at_risk: false, observed_single_run: true,
  suggested_action: 'Page one but not top 3 for this keyword.', paa_questions: null,
});

const tables = {
  seo_recommendations_v: HANDLES.map(rec),
  seo_keyword_landscape_v: [], search_console_site_daily: [], search_console_page_daily: [],
  seo_tasks: [], seo_task_publications: [], page_inspections: [], seo_projects: [],
  shopify_collections: HANDLES.map((h, i) => ({
    company_entity_id: CO, shopify_collection_id: `gid://shopify/Collection/${i}`, handle: h,
    title: h === MATCH ? 'Ball Caps' : (h === MATCH2 ? 'Sun Caps' : h), description: '', seo_title_override: null,
    seo_description_override: null, products_count: 5, missing_since: null, updated_at: '2026-09-26',
  })),
  shopify_collection_products: [
    { company_entity_id: CO, shopify_collection_id: `gid://shopify/Collection/${HANDLES.indexOf(MATCH)}`, shopify_product_id: 'p1', position: 1, missing_since: null },
    { company_entity_id: CO, shopify_collection_id: `gid://shopify/Collection/${HANDLES.indexOf(MATCH2)}`, shopify_product_id: 'p2', position: 1, missing_since: null },
  ],
  products_master: [
    { company_entity_id: CO, shopify_product_id: 'p1', product_title: 'Cactus Rope Cap', image_url: 'https://cdn.shopify.com/cap.jpg', shopify_status: 'active', online_published_at: '2026-09-10T00:00:00Z' },
    { company_entity_id: CO, shopify_product_id: 'p2', product_title: 'Sun Cap', image_url: 'https://cdn.shopify.com/sun-cap.jpg', shopify_status: 'active', online_published_at: '2026-09-10T00:00:00Z' },
  ],
};

(async () => {
  // What a reload looks like: the search box comes back with its value.
  const suite = await startSuite({
    transform: (rel, src) => (rel === '/v2/seo-studio.html'
      ? src.replace('id="fSearch" class="bcn-field" type="search"', 'id="fSearch" class="bcn-field" type="search" value="caps"')
      : src),
  });
  try {
    const ready = () => !!document.querySelector('.ss-detail .ss-rec, .ss-detail .ss-empty');
    const page = await suite.open('/v2/seo-studio.html', tables, { ready });
    await page.waitForFunction(() => document.querySelectorAll('#queue [data-key]').length === 2, null, { timeout: 8000 });

    R.eq(await page.locator('#fSearch').inputValue(), 'caps', 'the browser restored the search box');
    R.eq(JSON.stringify(await page.locator('#queue .ss-card-title').allInnerTexts()), JSON.stringify(['Ball Caps', 'Sun Caps']),
      'and the first render is the filtered list, not the whole queue');
    R.eq((await page.locator('#queueCount').innerText()).toLowerCase(), '2 of 30', 'the count says so too');
    R.eq(await page.locator('#btnClearFilters').isVisible(), true, 'and Clear is offered without touching a control');
    // Both matches are past the 24th page, so an unfiltered load would
    // never have asked for either photo; the second is not the open page, so
    // only the queue's own load can fill it.
    await page.waitForFunction(() => document.querySelectorAll('#queue img').length === 2, null, { timeout: 8000 });
    R.eq(JSON.stringify(await page.locator('#queue img').evaluateAll(els => els.map(e => e.getAttribute('src')))),
      JSON.stringify(['https://cdn.shopify.com/cap.jpg', 'https://cdn.shopify.com/sun-cap.jpg']),
      'every row a restored filter brings into view gets its photo, not only the one that opens');

    await page.click('#btnClearFilters');
    await page.waitForFunction(() => document.querySelectorAll('#queue [data-key]').length === 12, null, { timeout: 8000 });
    R.eq((await page.locator('#queueCount').innerText()).toLowerCase(), '30 pages', 'Clear puts the whole queue back');
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
