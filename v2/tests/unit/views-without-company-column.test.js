/* Some views carry no company_entity_id: they are security_invoker and RLS on
 * the tables under them does the scoping. A page that still adds
 * .eq('company_entity_id', ...) to one gets a 400 on every load, and because
 * these reads are fail-soft the numbers simply go missing.
 *
 * The browser harness cannot catch that: it skips a filter on a column no
 * fixture row carries, which is right for tenancy and blind to this. So this
 * reads the source. Column lists were read from production on 2026-12-22. */
'use strict';

const fs = require('fs');
const path = require('path');
const { createReporter } = require('../lib/assert');

const R = createReporter('views without a company column');
const ROOT = path.join(__dirname, '..', '..', '..');

// relation -> filter columns it does NOT have.
const MISSING = {
  payment_requests_v: ['company_entity_id'],
  payment_request_activity_v: ['company_entity_id'],
  v_po_incoming_summary: ['company_entity_id'],
  v_po_incoming_lines: ['company_entity_id'],
  v_po_header_summary: ['company_entity_id'],
  v_po_costing_summary: ['company_entity_id'],
  v_open_pos: ['company_entity_id'],
  sales_velocity_by_sku_location_v: ['company_entity_id'],
  sales_monthly_product_type_rollup_v: ['company_entity_id'],
  affiliate_code_shops: ['program_id'],
};

// studio.js's by() adds company_entity_id AND program_id, so naming a relation
// through it is the same mistake with the column out of sight.
const VIA_BY = ['company_entity_id', 'program_id'];

// The query is the call and everything chained to it, up to the end of the
// statement; a filter added on the next line (`if (_co?.id) q = q.eq(...)`)
// belongs to it too, so the statement after a `let` is included.
function offences(source) {
  const found = [];
  for (const m of source.matchAll(/\b(from|safeCount|countRows|by)\(\s*['"`](\w+)['"`]/g)) {
    const missing = MISSING[m[2]];
    if (!missing) continue;
    if (m[1] === 'by') {
      if (missing.some((c) => VIA_BY.includes(c))) found.push(`${m[2]} through by()`);
      continue;
    }
    const rest = source.slice(m.index);
    const seg = rest.match(/^[^\n]*(?:\n\s*(?:\.|if \(_?co\b)[^\n]*)*/i)[0];
    for (const c of missing) {
      if (new RegExp(`['"\`]${c}['"\`]`).test(seg)) found.push(`${m[2]} filtered on ${c}`);
    }
  }
  return found;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'tests' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(html|js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

// The guard has to see the shapes the two pages actually shipped.
R.eq(offences("safeCount('payment_requests_v', q => { let _q = q.eq('completed', false); if (_co?.id) _q = _q.eq('company_entity_id', _co.id); return _q; }),"),
  ['payment_requests_v filtered on company_entity_id'], 'sees the filter inside a safeCount callback');
R.eq(offences("let _q = db.from('v_po_incoming_summary').select('id').limit(2000);\n        if (_co?.id) _q = _q.eq('company_entity_id', _co.id);"),
  ['v_po_incoming_summary filtered on company_entity_id'], 'sees the filter added on the next line');
R.eq(offences("codeShops: by('affiliate_code_shops'),"), ['affiliate_code_shops through by()'], 'sees the filter hidden inside by()');
R.eq(offences("db.from('affiliate_code_shops').select('*').eq('company_entity_id', CO)"), [], 'leaves a column that exists alone');

const bad = [];
for (const dir of ['v2', 'v3', 'pages']) {
  for (const file of walk(path.join(ROOT, dir))) {
    for (const o of offences(fs.readFileSync(file, 'utf8'))) bad.push(`${path.relative(ROOT, file)}: ${o}`);
  }
}
R.eq(bad, [], 'no page filters a view on a column it does not have');

const s = R.summary();
process.exit(s.fail ? 1 : 0);
