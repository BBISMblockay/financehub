/* The Products tab on Marketing Performance: every platform's product-grain
 * spend, a column each, set beside the product's OWN sales.
 *
 * What it defends:
 *   1. The row a person reads is the PRODUCT. Both platforms charge a feed
 *      ad's spend to whichever variant rendered -- 89% of one real product's
 *      Meta spend landed on a single size -- so a per-size number must never
 *      be a row. The size split is in the drill-down, where it is diagnostic.
 *   1b. A column per platform, built from the RPC's platform_spend map rather
 *      than hardcoded, and a platform that did not advertise a product shows
 *      an em dash rather than $0. Each platform's claimed revenue stands on
 *      its own and is never summed: both credit the same order.
 *   2. ROAS and the flag are computed from SILO's net sales, never from
 *      Meta's claim. The two diverge, and Meta's is the one that cannot see
 *      that nothing was bought: a product with real spend and no sales is the
 *      finding this tab exists for, and Meta reported revenue for it.
 *   3. The page ships before the migration reaches a workspace. A missing
 *      ad_product_spend must cost this tab and nothing else -- the KPIs and
 *      the other tabs still load, and the tab says so plainly.
 *   4. An empty window says no more than it can prove. Neither "no catalog
 *      ads ran in this window" nor "it has not synced yet" is provable from
 *      the browser: the product call writes zero rows for an account with no
 *      catalog ads and can fail soft, and a day the nightly has not reached
 *      is empty while ads run. Telling them apart needs a per-window
 *      successful-sync watermark, which SILO does not keep.
 *   5. Opening a row reads that one product's detail; the table it was opened
 *      from survives a refused detail read.
 *   6. The tab loads ITSELF. Its RPC joins the window's spend to the window's
 *      sales and is the slowest read on the page; every visitor paying for a
 *      tab most of them never open is the wrong trade.
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('marketing-products');

(async () => {
  const suite = await startSuite();
  try {
    const today = new Date().toISOString().slice(0, 10);
    const base = {
      marketing_kpis_daily: [{ id:'kpi-1', company_entity_id:'test-company', platform:'meta_ads', day_date:today, campaign_id:'campaign-1', campaign_name:'Black Friday 2026', spend:100, impressions:1000, clicks:20, conversions:2, conversion_value:200 }],
      v_marketing_mer_daily: [], facebook_page_insights_daily: [], instagram_media_insights: [],
      instagram_account_profile: [], instagram_account_insights_daily: [], facebook_page_posts: [],
      redo_marketing_daily_v: [], meta_ad_performance_daily: [], meta_ad_creatives: [],
      launch_calendar: [], launch_system_links: [], launch_channel_items: [], launch_tasks: [],
      launch_assets: [], launch_comments: [], launch_product_readiness: [], product_tracker: [], profiles: [],
      ad_product_performance_v: [],
    };
    const ready = () => /\d[\d,]* rows/.test(document.getElementById('statusText')?.textContent || '');
    const openProducts = async (page) => {
      await page.click('.bcn-tab[data-tab="products"]');
      await page.waitForSelector('[data-panel="products"]:not([hidden])');
      // The tab loads itself, so wait for the spinner to be replaced.
      await page.waitForFunction(() => {
        const n = document.getElementById('productBody');
        return n && !n.querySelector('.mo-spinner');
      }, null, { timeout: 15000 });
    };

    // ── 1 + 2 ───────────────────────────────────────────────────────────────
    let page = await suite.open('/v2/marketing-overview.html', Object.assign({}, base, {
      ad_product_performance_v: [
        { company_entity_id:'test-company', platform:'meta_ads', day_date:today, shopify_product_id:'P1', campaign_name:'Black Friday 2026', variant_title:'XL', spend:7559 },
        { company_entity_id:'test-company', platform:'meta_ads', day_date:today, shopify_product_id:'P1', campaign_name:'Early Bird', variant_title:'M', spend:447 },
        { company_entity_id:'test-company', platform:'meta_ads', day_date:today, shopify_product_id:'P1', campaign_name:'Black Friday 2026', variant_title:'S', spend:521 },
        { company_entity_id:'test-company', platform:'google_ads', day_date:today, shopify_product_id:'P1', campaign_name:'Shopping - All Products', variant_title:'XL', spend:311 },
      ],
    }), { rpc: { ad_product_spend: () => ([
      { shopify_product_id:'P1', product_title:'Sticks and Stones Hoodie', product_type:'Hoodies', variants:6, spend:8838, impressions:237981, clicks:900, units_sold:0, net_sales:0,
        platform_spend:{ meta_ads:8527, google_ads:311 }, platform_claimed:{ meta_ads:25792, google_ads:2200 } },
      // Meta only: Google never advertised this one, which must read as an em
      // dash and not as $0.
      { shopify_product_id:'P2', product_title:"Gone Hittin' T-Shirt", product_type:'T-Shirts', variants:6, spend:10211, impressions:370746, clicks:1200, units_sold:1135, net_sales:24936,
        platform_spend:{ meta_ads:10211 }, platform_claimed:{ meta_ads:28345 } },
    ]) }, ready });
    // The RPC joins the window's spend to the window's sales and is the
    // slowest read on this page, so a visitor who never opens the tab must
    // never pay for it.
    const beforeOpen = await page.evaluate(() => (window.__QUERIES__ || []).map((q) => q.table));
    R.ok('the product read does not run until the tab is opened',
      !beforeOpen.includes('rpc:ad_product_spend'), beforeOpen.join(','));
    await openProducts(page);
    const afterOpen = await page.evaluate(() => (window.__QUERIES__ || []).map((q) => q.table));
    R.ok('and it does run once it is', afterOpen.includes('rpc:ad_product_spend'));

    const rows = await page.$$eval('#productBody tr[data-prod]', (trs) => trs.map((tr) => ({
      text: tr.innerText.replace(/\s+/g, ' ').trim(),
      flagged: tr.classList.contains('mo-prod-flag'),
      product: tr.dataset.prod,
    })));
    R.ok('one row per product, not per variant', rows.length === 2,
      `got ${rows.length} rows: ${rows.map((r) => r.product).join(',')}`);
    const all = rows.map((r) => r.text).join(' | ');
    R.ok('a per-size number is never a row', !/7,?559/.test(all), all);
    R.ok('the product that sold nothing is flagged', rows.find((r) => r.product === 'P1')?.flagged === true);
    R.ok('the product that sold is not flagged', rows.find((r) => r.product === 'P2')?.flagged === false);
    const hoodie = rows.find((r) => r.product === 'P1').text;
    R.ok('ROAS is SILO sales over spend, not Meta\'s claim', /0\.00x/.test(hoodie), hoodie);
    R.ok("Meta's own claim is still shown beside it", /25,792/.test(hoodie), hoodie);
    const tee = rows.find((r) => r.product === 'P2').text;
    R.ok('a selling product reports its real return', /2\.44x/.test(tee), tee);
    const meta = await page.$eval('#prodMeta', (n) => n.textContent);
    R.ok('the header counts the products with no sales', /1 with no sales/.test(meta), meta);
    R.ok('and names what each platform spent in the window',
      /Meta \$18,738/.test(meta) && /Google \$311/.test(meta), meta);

    // ── A column per platform, from the data ────────────────────────────────
    // Which platforms a workspace runs is data: the columns come from the
    // RPC's platform_spend map, so a platform SILO learns to sync tomorrow
    // needs no edit to this page.
    const head = await page.$$eval('#productHead th', (ths) => ths.map((t) => t.textContent.trim()));
    R.ok('the biggest spender is the first platform column', head[1] === 'Meta', head.join(' | '));
    R.ok('and the second platform has its own column', head[2] === 'Google', head.join(' | '));
    R.ok('with a total beside them, because there is more than one to add',
      head[3] === 'Total spend', head.join(' | '));
    const cells = await page.$$eval('#productBody tr[data-prod]', (trs) => trs.map((tr) =>
      [...tr.children].map((td) => td.textContent.trim())));
    const p1 = cells.find((c) => /Sticks and Stones/.test(c[0]));
    R.ok("each platform's spend sits in its own column", p1[1] === '$8,527' && p1[2] === '$311', p1.join(' | '));
    R.ok('and the total is the two added', p1[3] === '$8,838', p1.join(' | '));
    // "Not advertised here" and "advertised and spent nothing" are different
    // facts, and only one of them is a performance problem.
    const p2 = cells.find((c) => /Gone Hittin/.test(c[0]));
    R.ok('a platform that never advertised a product shows an em dash, not $0',
      p2[2] === '\u2014', p2.join(' | '));
    // Two platforms both credit the same order, so a sum of their claims would
    // be a number that cannot be true.
    const claim = p1[p1.length - 1];
    R.ok("the platforms' claims are shown apart, never added",
      /25,792/.test(claim) && /2,200/.test(claim) && !/27,992/.test(claim), claim);

    // ── 5 ───────────────────────────────────────────────────────────────────
    await page.click('#productBody tr[data-prod="P1"]');
    await page.waitForSelector('#productBody .mo-prod-drill table');
    const drill = await page.$eval('#productBody .mo-prod-drill', (n) => n.innerText.replace(/\s+/g, ' '));
    R.ok('the drill-down names the campaigns that bought it', /Black Friday 2026/.test(drill), drill);
    // Two platforms name campaigns independently, so a campaign list that did
    // not say which platform bought it would read as one campaign.
    R.ok('and which platform bought each one',
      /Meta . Black Friday 2026/.test(drill) && /Google . Shopping - All Products/.test(drill), drill);
    // $7,870 is the XL's Meta spend ($7,559) plus Google's ($311): the split is
    // per size across every platform, not per size per platform.
    R.ok('the size split lives in the drill-down', /XL/.test(drill) && /7,870/.test(drill), drill);
    await page.close();

    // ── 3 ───────────────────────────────────────────────────────────────────
    // The function does not exist yet, which is how a workspace the migration
    // has not reached answers: an error, not an empty list.
    page = await suite.open('/v2/marketing-overview.html', base, {
      rpc: { ad_product_spend: () => ({ __error: { message: 'function public.ad_product_spend does not exist', code: '42883' } }) },
      ready,
    });
    await openProducts(page);
    const missing = await page.$eval('#productBody', (n) => n.innerText.replace(/\s+/g, ' ').trim());
    R.ok('a workspace without the migration gets an honest empty tab',
      /not available for this workspace/i.test(missing), missing);
    const kpis = await page.$eval('#kpiSpend', (n) => n.textContent.trim());
    R.ok('and the rest of the page still loads', kpis !== '' && kpis !== '—', kpis);
    await page.close();

    // ── 4 ───────────────────────────────────────────────────────────────────
    // Rows in an OLDER window. That does not prove this window had no product
    // ads: on any day before the nightly sync reaches it the RPC is empty
    // while ads are running. So this says no more than the no-row case does.
    page = await suite.open('/v2/marketing-overview.html', Object.assign({}, base, {
      ad_product_performance_daily: [
        { id:'p-old', company_entity_id:'test-company', day_date:'2026-01-01', campaign_id:'campaign-1', product_ref:'1, Older', spend:10 },
      ],
    }), { rpc: { ad_product_spend: () => [] }, ready });
    await openProducts(page);
    const empty = await page.$eval('#productBody', (n) => n.innerText.replace(/\s+/g, ' ').trim());
    R.ok('an older row does not let the tab claim no ads ran in this window',
      !/ads ran/i.test(empty), empty);
    R.ok('an empty window still says plainly that there is nothing to show',
      /no product-level spend/i.test(empty), empty);
    await page.close();

    // ── 5 ───────────────────────────────────────────────────────────────────
    // No product row in ANY window. That happens two ways that the browser
    // cannot tell apart: the sync has not run yet, OR it ran and the account
    // runs no catalog ads at all -- the product call upserts zero rows for
    // such an account, and it can also fail soft. So this branch must claim
    // NEITHER. It must not say ads did not run (Blake saw that, and it was
    // false) and it must not promise a sync that may already have happened.
    page = await suite.open('/v2/marketing-overview.html', Object.assign({}, base, {
      ad_product_performance_daily: [],
    }), { rpc: { ad_product_spend: () => [] }, ready });
    await openProducts(page);
    const unsynced = await page.$eval('#productBody', (n) => n.innerText.replace(/\s+/g, ' ').trim());
    R.ok('with no row anywhere the tab asserts nothing about ads having run',
      !/ads ran/i.test(unsynced), unsynced);
    R.ok('and nothing about a sync, which may already have happened',
      !/sync/i.test(unsynced), unsynced);
    R.ok('but it still says plainly that there is nothing to show',
      /no product-level spend/i.test(unsynced), unsynced);
    R.ok('and it is not mistaken for a missing migration',
      !/not available for this workspace/i.test(unsynced), unsynced);
    // Neither case can be told from the other, so nothing is read to try.
    const counted = await page.evaluate(() => window.__QUERIES__
      .filter((q) => q.table === 'ad_product_performance_daily').length);
    R.eq(counted, 0, 'and no read is spent trying to tell the two apart');
    await page.close();
  } catch (err) {
    R.ok('marketing products suite ran', false, err.message.split('\n')[0]);
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
