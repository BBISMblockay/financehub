/* The nightly tie-outs' log, step summary and annotations are public, so they
 * carry names, statuses and counts and never a value. This runs the REAL
 * script as a child process against a fake Management API whose every answer
 * is laced with marked amounts, then looks for them in all it wrote.
 * TIEOUT_LOG_MUTATION breaks one sink in a temporary copy; the suite must fail.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MUTATIONS = {
  log: ['lib/report-tieouts-nightly.mjs', 'log(`    ${x.verdict}  ${x.report} :: ${x.check}`)', 'log(`    ${x.verdict}  ${x.report} :: ${x.check} ${JSON.stringify(c.results)}`)'],
  summary: ['lib/report-tieouts-nightly.mjs', "return lines.join('\\n') + '\\n';", "return lines.join('\\n') + JSON.stringify(companies);"],
  companyerror: ['lib/report-tieouts-nightly.mjs', "reason: c.public_reason || ''", "reason: c.reason || ''"],
  uncatalogued: ['lib/report-tieouts-nightly.mjs', "check: x.uncatalogued ? 'not in the catalog' : oneLine(x.check_name)", 'check: oneLine(x.check_name)'],
  annotation: ['report-tieouts-nightly.mjs', 'for (const line of annotations(result)) console.log(line);', 'for (const c of result.companies) for (const x of c.results) console.log(`::error::${x.left_value} ${x.right_value}`);'],
  fatal: ['report-tieouts-nightly.mjs', 'publicFailure(error)', 'error.message'],
  uncaught: ['report-tieouts-nightly.mjs', /\.catch\(\(error\) => \{[\s\S]*?\n\}\);/, ';'],
  exit: ['report-tieouts-nightly.mjs', /(expected|disagree\.`\);\n)  process\.exit\(1\);/, '$1'],
};

const dir = mkdtempSync(join(tmpdir(), 'tieout-log-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, 'lib'));
const source = fileURLToPath(new URL('..', import.meta.url));
for (const f of ['report-tieouts-nightly.mjs', 'lib/report-tieouts-nightly.mjs', 'lib/management-api.mjs']) cpSync(join(source, f), join(dir, f));
const mutation = process.env.TIEOUT_LOG_MUTATION;
if (mutation) {
  const [file, from, to] = MUTATIONS[mutation];
  const before = readFileSync(join(dir, file), 'utf8');
  const after = before.replace(from, to);
  // Exit 3, not 1: a stale mutation must not look like a caught one.
  if (after === before) { console.error(`mutation ${mutation} matched nothing`); process.exit(3); }
  writeFileSync(join(dir, file), after);
}

const C = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const L = (n) => `Company ${createHash('sha256').update(C(n)).digest('hex').slice(0, 8)}`;
const U = (n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const SECRETS = ['8675309.42', '8675111.42', '7654321.09', '6543210.98', '5432109.87', '4321098.76', 'Zebra Tenant', 'Yak Tenant', C(1), C(2), C(3), U(1)];

function run(scenario) {
  const stub = join(dir, 'stub.mjs');
  writeFileSync(stub, `const s = ${JSON.stringify(scenario)};
globalThis.fetch = async (_url, { body }) => {
  const sql = JSON.parse(body).query;
  const uid = (sql.match(/"sub":\\s*"([0-9a-f-]{36})"/) || [])[1];
  const a = uid ? s.runs[uid] : sql.startsWith('with pins') ? s.catalog : s.runners;
  if (a.throw) throw new Error(a.throw);
  return { ok: !a.status, status: a.status || 200, headers: new Map(), text: async () => a.raw ?? JSON.stringify(a.rows) };
};`);
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  const r = spawnSync(process.execPath, ['--import', stub, join(dir, 'report-tieouts-nightly.mjs')], { encoding: 'utf8', timeout: 60000,
    env: { PATH: process.env.PATH, SUPABASE_ACCESS_TOKEN: 'fake', GITHUB_STEP_SUMMARY: summary } });
  const out = { code: r.status, log: r.stdout + r.stderr, summary: readFileSync(summary, 'utf8') };
  // The printed alias, read back as the company it stands for.
  for (const sink of ['log', 'summary']) for (const n of [1, 2, 3, 4]) out[sink] = out[sink].replaceAll(L(n), `Company ${n}`);
  for (const sink of ['log', 'summary']) for (const v of SECRETS) assert.ok(!out[sink].includes(v), `the ${sink} carries ${v}`);
  return out;
}

const catalog = { rows: ['Paid spend agrees', 'Net agrees', 'Errors out', 'Count'].map((check_name) => ({ report_title: 'Synthetic Report', check_name, tolerance: '0.01', pins: 0, stale: false })) };
const row = (check_name, left_value, right_value, verdict, company_id = C(1)) => ({ company_id, report_title: 'Synthetic Report', check_name, left_value, right_value, verdict });
const runners = { rows: [1, 2, 3, 4].map((n) => ({ company_id: C(n), title: n === 1 ? 'Zebra Tenant' : 'Yak Tenant', user_id: U(n), membership_role: 'admin' })) };

// Every failure at once: a mismatch, a check that raised, an unknown row, a database
// error, a run that landed on the wrong company and an answer that is not JSON.
const bad = run({ catalog, runners, runs: {
  [U(1)]: { rows: [
    row('Paid spend agrees', '8675309.42', '8675111.42', 'MISMATCH'),
    row('Net agrees', '7654321.09', '7654321.09', 'OK'),
    row('Errors out', null, null, 'ERROR: invalid input syntax for type integer: "6543210.98"'),
    row('Count', null, null, 'NO DATA'),
    row('Stray 5432109.87', '1', '1', 'OK'),
  ] },
  [U(2)]: { status: 400, raw: '{"message":"value 4321098.76 is out of range"}' },
  [U(3)]: { rows: [row('Net agrees', '7654321.09', '7654321.09', 'OK', C(2))] },
  [U(4)]: { raw: 'not json 4321098.76' },
} });
assert.equal(bad.code, 1, 'a mismatch still turns the run red');
assert.match(bad.log, /- Company 1: failing: 1 OK, 1 NO DATA, 1 MISMATCH, 1 ERROR, 1 UNEXPECTED\n {4}MISMATCH {2}Synthetic Report :: Paid spend agrees\n/);
assert.match(bad.log, /::error::Company 1: MISMATCH — Synthetic Report :: Paid spend agrees\n/);
assert.match(bad.log, /::error::Company 1: UNEXPECTED — not in the catalog :: not in the catalog\n/);
assert.match(bad.log, /::error::Company 2: could not run, HTTP 400\n/);
assert.match(bad.log, /::error::Company 3: ran under the wrong company, not graded\n/);
assert.match(bad.log, /::error::Company 4: could not run, no usable answer\n/);
assert.match(bad.log, /\n6 failing result\(s\)\./);
assert.match(bad.summary, /\*\*6 failing check result\(s\)\.\*\*/);
assert.match(bad.summary, /\| Company 1 \| failing \| 1 \| 1 \| 1 \| 0 \| 1 \| 0 \| 1 \|/);
assert.match(bad.summary, /\| Company 1 \| MISMATCH \| Synthetic Report \| Paid spend agrees \|\n/);

// Failures that stop the run before any company.
const none = { rows: [] };
for (const [scenario, says] of [
  [{ catalog: { status: 500, raw: 'boom 8675309.42' }, runners, runs: {} }, /::error::could not read the tie-out catalog \(HTTP 500\)\n/],
  [{ catalog, runners: { status: 403, raw: 'no 8675309.42' }, runs: {} }, /::error::could not list companies \(HTTP 403\)\n/],
  [{ catalog: none, runners, runs: {} }, /::error::the tie-out catalog is empty/],
  [{ catalog: { throw: 'socket closed 8675309.42' }, runners, runs: {} }, /::error::the run stopped on an unexpected failure\n/],
]) {
  const r = run(scenario);
  assert.equal(r.code, 1);
  assert.match(r.log, says);
}

const clean = run({ catalog: { rows: catalog.rows.slice(1, 2) }, runners: { rows: runners.rows.slice(0, 1) }, runs: { [U(1)]: { rows: [row('Net agrees', '7654321.09', '7654321.09', 'OK')] } } });
assert.equal(clean.code, 0);
assert.match(clean.log, /- Company 1: ok: 1 OK\n[\s\S]*All checked companies pass\./);
console.log('report tie-outs public log: ok');
