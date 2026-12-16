/* Marketing suite UX (2026-12-11): compare control, Attribution product filters,
 * and view tabs that sit above KPIs (so they stop jumping between tabs). */
'use strict';

const fs = require('fs');
const path = require('path');
const { createReporter } = require('../lib/assert');
const { REPO_ROOT } = require('../lib/load');

const r = createReporter('marketing-suite-ux');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, 'v2', rel), 'utf8');

r.test('Attribution chrome: compare + product filters + tabs above KPIs inside #results', () => {
  const html = read('silo-attribution.html');
  if (!html.includes('id="compare"')) throw new Error('compare select missing');
  if (!html.includes('id="product"')) throw new Error('product title search missing');
  if (!html.includes('id="category"')) throw new Error('category select missing');
  if (!html.includes('attr-view-tabs')) throw new Error('sticky view-tabs class missing');
  const tabsAt = html.indexOf('attr-view-tabs');
  const kpisAt = html.indexOf('attr-kpis');
  const resultsAt = html.indexOf('id="results"');
  const resultsClose = html.indexOf('</div>', html.indexOf('id="v-orders"'));
  if (!(tabsAt > 0 && tabsAt < kpisAt)) throw new Error('view tabs must precede the KPI band');
  if (!(resultsAt > 0 && resultsAt < tabsAt && tabsAt < resultsClose)) {
    throw new Error('view tabs must sit inside #results (Blake #8)');
  }
  // Tie-out / product-scope verification sits with report chrome, not the page title.
  const titleAt = html.indexOf('<h1>Attribution</h1>');
  const titleBlockEnd = html.indexOf('</header>', titleAt);
  const tieoutAt = html.indexOf('id="tieout"');
  const filterBarAt = html.indexOf('attr-controls');
  const stickyAt = html.indexOf('class="attr-sticky-chrome"');
  const tabsAtInSticky = html.indexOf('attr-view-tabs', stickyAt);
  if (/bcn-header-title[\s\S]*id="tieout"/.test(html.slice(titleAt, titleBlockEnd + 1))) {
    throw new Error('tieout must not sit in the page headline');
  }
  if (!(filterBarAt > 0 && tieoutAt > filterBarAt)) {
    throw new Error('tieout must sit after the filter bar');
  }
  if (!html.includes('attr-filter-meta')) throw new Error('filter-meta row missing for tieout + scope chips');
  if (!(stickyAt > 0 && stickyAt < tieoutAt && tieoutAt < tabsAtInSticky)) {
    throw new Error('tieout must stick with the view tabs (above them) so scroll cannot cover it');
  }
  {
    const css = read('silo-attribution.css');
    if (!/\.attr-sticky-chrome\{[^}]*position:\s*sticky/.test(css)) {
      throw new Error('attr-sticky-chrome must be position:sticky');
    }
    if (/\.attr-view-tabs\.bcn-tabs\{[^}]*position:\s*sticky/.test(css)) {
      throw new Error('view tabs must not stick alone (covers #tieout)');
    }
  }
  // Channels: scorecard / cool breakout above AI summary (not peer-level above it).
  const overviewAt = html.indexOf('id="overview"');
  const aiAt = html.indexOf('id="aisummary"');
  if (!(overviewAt > 0 && aiAt > overviewAt)) {
    throw new Error('AI summary must sit below the Channels scorecard');
  }
});

r.test('Overview drops the false LIVE pill and compares by platform', () => {
  const html = read('marketing-overview.html');
  if (html.includes('id="dataModePill"') || html.includes("'LIVE'") || html.includes('"LIVE"')) {
    throw new Error('dataModePill / LIVE pill must be removed');
  }
  if (!html.includes('renderPlatformTable(rows, priorRows)')) {
    throw new Error('platform table must receive prior rows for compare');
  }
  if (!html.includes('cellDelta')) {
    throw new Error('platform table must render vs-prior deltas');
  }
});

r.test('Overview heatmap precedes folded what-to-check-next', () => {
  const src = read('silo-attribution-journey-map-ui.js');
  const handoffs = src.indexOf("card('Channel handoffs'");
  const checks = src.indexOf('+checksCard()');
  const flow = src.indexOf("foldedCard('Where orders start and close'");
  if (!(handoffs > 0 && checks > handoffs && flow > checks)) {
    throw new Error('draw order must be handoffs → checks → flow');
  }
  if (!src.includes('id="checksfold"')) {
    throw new Error('what to check next must use a folded details');
  }
});

r.test('Marketing Overview: compare defaults off + sticky tabs above KPIs', () => {
  const html = read('marketing-overview.html');
  if (!html.includes('id="compare"')) throw new Error('compare select missing');
  if (!html.includes('mo-view-tabs')) throw new Error('sticky view-tabs class missing');
  const tabsAt = html.indexOf('class="bcn-tabs mo-view-tabs"');
  const kpisAt = html.indexOf('<div class="bcn-kpi-band">');
  if (!(tabsAt > 0 && tabsAt < kpisAt)) throw new Error('view tabs must precede the KPI band');
  if (!html.includes('silo-period-compare.js')) throw new Error('period compare import missing');
  if (!/option value="off" selected/.test(html)) {
    throw new Error('Overview compare must default to off (Blake #5)');
  }
  if (!html.includes('Promise.allSettled([loadRows(compareRange)')) {
    throw new Error('Overview prior loads must use allSettled (Blake #5)');
  }
});

r.test('Shared helpers exist', () => {
  if (!fs.existsSync(path.join(REPO_ROOT, 'v2', 'silo-period-compare.js'))) {
    throw new Error('silo-period-compare.js missing');
  }
  if (!fs.existsSync(path.join(REPO_ROOT, 'v2', 'silo-attribution-product-scope.js'))) {
    throw new Error('silo-attribution-product-scope.js missing');
  }
});

// Review cycle 1: Shared toggle must not show a last-click vs-prior arrow next to Shared sales.
r.test('Channels vs-prior is n/a under Shared credit', () => {
  const src = read('silo-attribution-overview-ui.js');
  if (!src.includes("credit==='shared'")) throw new Error('Shared guard missing from salesDelta');
  if (!src.includes('vs prior is last-click only')) throw new Error('Shared vs-prior label missing');
  if (!/salesDelta\(r\.channel,\s*v\)/.test(src)) {
    throw new Error('salesDelta must receive the displayed sales value, not raw net_cents');
  }
  if (/salesDelta\(r\.channel,\s*r\.net_cents\)/.test(src)) {
    throw new Error('salesDelta still hard-codes last-click net_cents');
  }
});

// Review cycle 1: a failed prior product match must not fall back to the unscoped prior.
r.test('Prior product-scope failure leaves priorReport unset', () => {
  const src = read('silo-attribution-report.js');
  if (/catch\{priorReport=prior;\}/.test(src) || /catch\{\s*priorReport\s*=\s*prior\s*;\s*\}/.test(src)) {
    throw new Error('prior-scope catch still assigns the unscoped prior');
  }
  if (!src.includes('priorUnavailable=true')) throw new Error('priorUnavailable flag missing');
  if (!src.includes('prior unavailable')) throw new Error('prior unavailable label missing');
});

// Blake findings 1–4, 8 (post cycle-2 authorized batch).
r.test('Category list is the control\'s own data, and the match takes a period', () => {
  const report = read('silo-attribution-report.js');
  const scope = read('silo-attribution-product-scope.js');
  const page = read('silo-attribution-page.js');
  // The browser suite proves a whole load reads it zero times; this keeps the shape that makes
  // that true, so the two cannot drift apart.
  const refresh = report.slice(report.indexOf('async function refresh()'), report.indexOf('if($(\'load\'))'));
  if (/listProductTypes/.test(refresh)) {
    throw new Error('refresh() must not read the category list (Blake #1)');
  }
  if (!/addEventListener\('pointerdown',ensureProductTypes\)/.test(report)) {
    throw new Error('the category list must be read when the control is opened');
  }
  if (!scope.includes('export function productTypesQuery(companyId, connectionId)')) {
    throw new Error('productTypesQuery takes the company AND the store whose lines it reads');
  }
  // 2026-12-15: it used to come from products_master, which on Blake's store offers "T-Shirt"
  // while every line that sells one says "T-Shirts" -- a control that cannot match, and 2.5s
  // to 8s spent finding that out. It comes from the lines, as a loose index scan, never a
  // distinct over them (2.6M rows, 8.4s).
  const types = scope.slice(scope.indexOf('export function productTypesQuery'), scope.indexOf('export function matchingOrdersQuery'));
  if (!/from public\.shopify_order_lines/.test(types) || /products_master/.test(types)) {
    throw new Error('the category list comes from the order lines the filter matches');
  }
  if (!/with recursive walk/.test(types) || /select distinct/.test(types)) {
    throw new Error('the category list is a loose index scan, not a distinct over every line');
  }
  // A category belongs to the store whose lines it was read from, so switching store drops the
  // list AND the choice -- the page reloads at once, and a word the new store's lines may not
  // carry would filter the report to nothing (review cycle 1).
  if (!/\$\('store'\)\.addEventListener\('change',\(\)=>\{\s*typesFor=null/.test(report)) {
    throw new Error('switching store must drop the category list it read for the old one');
  }
  if (!/sel\.value='all';fillCategoryOptions\(\[\]\);/.test(report)) {
    throw new Error('switching store must drop the chosen category too');
  }
  // The list read is the slow one on this page and the store can change while it is in flight.
  // Answering with the store it was ASKED for puts one store's categories in front of another
  // store's report -- the unmatchable option again, from the other side (review cycle 2).
  if (!/if\(\(\$\('store'\)\?\.value\|\|''\)!==connectionId\)return;/.test(report)) {
    throw new Error('a category list that arrives after the store changed must be dropped');
  }
  // Static files deploy on merge before the migration applies, and the module imports carry no
  // cache-buster, so a new page can pair with a cached older report.js that calls this hook
  // with no argument. It must still name a store rather than throwing into a silent catch.
  if (!/listProductTypes:args=>withCompany\(\(\)=>loadProductTypes\(db,company\.id,args\?\.connectionId\|\|/.test(page)) {
    throw new Error('listProductTypes must tolerate a caller that passes no store');
  }
  // A match that found nothing is not a match that found too many: both come back with no id
  // array, so the COUNT decides (review cycle 1).
  if (!/if \(matched === 0\) return \{ active: true/.test(scope)) {
    throw new Error('an empty product match must not be reported as "too many"');
  }
  // The match reads the period inside the query; a list of order ids is what made it 172 calls.
  if (/matchProducts\(\{[^}]*orderIds/.test(report) || /loadProductMatches\([^)]*orderIds/.test(page)) {
    throw new Error('no order id list is sent to the matcher (Blake #1)');
  }
  if (!/matchProducts\(\{[^}]*start:/.test(report)) {
    throw new Error('the matcher is given the period instead');
  }
  if (!scope.includes("jsonb_array_elements(d.ledger)") || /unnest/.test(scope)) {
    throw new Error('the matcher scopes by the day ledger, not an id array');
  }
});
r.test('Product match tooMany refuses without throwing away the report', () => {
  const scope = read('silo-attribution-product-scope.js');
  const report = read('silo-attribution-report.js');
  if (!scope.includes('tooMany: true')) throw new Error('loadProductMatches must return tooMany instead of throw');
  if (/if \(data\.length >= 1000\) throw/.test(scope)) {
    throw new Error('>=1000 must not throw from loadProductMatches (Blake #2)');
  }
  if (!report.includes('matched.tooMany')) {
    throw new Error('refresh must handle matched.tooMany without discarding the ledger');
  }
  // The end-of-try status('') wipe must not be the only home for the notice.
  if (!report.includes('scopeNotice')) {
    throw new Error('refused/failed product filter must park a scopeNotice on the chip row');
  }
  if (!report.includes("if(!active&&!scopeNotice)")) {
    throw new Error('drawScopeChips must show when scopeNotice is set even if unscoped');
  }
  if (/if\(matched\.tooMany\)status\(/.test(report) || /scopeNotice[\s\S]*status\([^)]*too many/i.test(report)) {
    throw new Error('tooMany must not rely on #status (cleared by trailing status(\'\'))');
  }
  const clearIdx = report.lastIndexOf("status('')");
  const noticeIdx = report.indexOf("scopeNotice='Matched too many");
  if (!(noticeIdx > 0 && clearIdx > noticeIdx)) {
    throw new Error('tooMany scopeNotice must be set before the end-of-load status clear');
  }
});

r.test('Scorecard and order-table CSS use classes not brittle nth-child', () => {
  const css = read('silo-attribution.css');
  const ui = read('silo-attribution-overview-ui.js');
  if (!ui.includes('attr-share-cell')) throw new Error('share cell class missing from scorecard');
  if (!css.includes('td.attr-share-cell')) throw new Error('share cell CSS missing');
  if (/attr-scorecard td:nth-child\(5\)/.test(css)) {
    throw new Error('scorecard still styles nth-child(5) (Blake #3)');
  }
  if (/attr-order-table th:nth-child\(5\)/.test(css) || /attr-order-table th:nth-child\(6\)/.test(css)) {
    throw new Error('order-table mobile hide still uses nth-child (Blake #4)');
  }
  if (!css.includes('th.attr-assists') || !css.includes('th.attr-open')) {
    throw new Error('order-table mobile hide must target assist/open classes');
  }
});

r.test('Every big Attribution read retries a CANCEL instead of losing the whole panel', () => {
  const pool = read('silo-attribution-pool.js');
  if (!/export async function retrying\(/.test(pool)) throw new Error('retrying() missing from the pool module');
  if (!pool.includes("e?.code==='57014'")) throw new Error('a CANCEL must be recognised by its SQLSTATE');
  if (!/0\.5\+random\(\)/.test(pool)) throw new Error('the backoff must carry jitter: six runners time out together');

  const overview = read('silo-attribution-overview.js');
  if (!/const data=await retrying\(/.test(overview)) throw new Error('the journeys batch must go through retrying()');
  if (!/export const JOURNEY_BATCH=1000;/.test(overview)) throw new Error('a journeys batch is 1,000 orders (2,000 sat at the 8s cap)');
  if (/i\+=2000/.test(overview)) throw new Error('the 2,000-order batch is gone');

  const report = read('silo-attribution-report.js');
  if (!/const data=await retrying\(/.test(report)) throw new Error('the ledger day read must go through retrying()');

  const scope = read('silo-attribution-product-scope.js');
  if (!/const data = await retrying\(/.test(scope)) throw new Error('the product match must go through retrying()');
  if (!/\{ attempts: 2 \}/.test(scope)) throw new Error('the product match gets ONE retry: its cancel can be deterministic');
  if (!/stop\?\.\(\)/.test(pool)) throw new Error('a runner in a backoff must ask the window whether the read has failed');
  if (!/budget&&!budget\.take\(\)/.test(pool)) throw new Error('the retries must be bounded per READ, not per request');
  if (!/const budget=retryBudget\(\);/.test(overview) || !/const budget=retryBudget\(\);/.test(report)) throw new Error('both pooled reads need one budget for the whole read');
  if (!/\{stop:stopped,budget\}/.test(overview) || !/\{stop:stopped,budget\}/.test(report)) throw new Error('both pooled reads must pass the window stop hook');
});

r.test('Category plus title is one index-only scan, not a probe per order', () => {
  const scope = read('silo-attribution-product-scope.js');
  if (/where exists \(/.test(scope)) throw new Error('the per-order title probe is back (8,704ms measured)');
  if (!/and \$\{categoryPredicate\}\$\{titlePredicate \? `/.test(scope)) {
    throw new Error('the title must be checked inside the lines cte, beside the category');
  }
  const migration = fs.readFileSync(path.join(REPO_ROOT, 'supabase', 'migrations', '20261215220000_order_lines_title_in_index.sql'), 'utf8');
  if (!/include \(title\)/.test(migration)) throw new Error('title must ride in the index');
  if (!/drop index if exists public\.shopify_order_lines_co_conn_type_order_idx/.test(migration)) {
    throw new Error('the superseded index must go, or every synced line pays for both');
  }
});

const out = r.summary();
process.exit(out.fail ? 1 : 0);
