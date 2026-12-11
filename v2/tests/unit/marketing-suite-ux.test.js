/* Marketing suite UX (2026-12-11): compare control, Attribution product filters,
 * and view tabs that sit above KPIs (so they stop jumping between tabs). */
'use strict';

const fs = require('fs');
const path = require('path');
const { createReporter } = require('../lib/assert');
const { REPO_ROOT } = require('../lib/load');

const r = createReporter('marketing-suite-ux');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, 'v2', rel), 'utf8');

r.test('Attribution chrome: compare + product filters + tabs above KPIs', () => {
  const html = read('silo-attribution.html');
  if (!html.includes('id="compare"')) throw new Error('compare select missing');
  if (!html.includes('id="product"')) throw new Error('product title search missing');
  if (!html.includes('id="category"')) throw new Error('category select missing');
  if (!html.includes('attr-view-tabs')) throw new Error('sticky view-tabs class missing');
  const tabsAt = html.indexOf('attr-view-tabs');
  const kpisAt = html.indexOf('attr-kpis');
  const resultsAt = html.indexOf('id="results"');
  if (!(tabsAt > 0 && tabsAt < kpisAt)) throw new Error('view tabs must precede the KPI band');
  if (!(tabsAt < resultsAt)) throw new Error('view tabs must sit outside #results');
});

r.test('Marketing Overview: compare control + sticky tabs above KPIs', () => {
  const html = read('marketing-overview.html');
  if (!html.includes('id="compare"')) throw new Error('compare select missing');
  if (!html.includes('mo-view-tabs')) throw new Error('sticky view-tabs class missing');
  const tabsAt = html.indexOf('class="bcn-tabs mo-view-tabs"');
  const kpisAt = html.indexOf('<div class="bcn-kpi-band">');
  if (!(tabsAt > 0 && tabsAt < kpisAt)) throw new Error('view tabs must precede the KPI band');
  if (!html.includes('silo-period-compare.js')) throw new Error('period compare import missing');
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

const out = r.summary();
process.exit(out.fail ? 1 : 0);
