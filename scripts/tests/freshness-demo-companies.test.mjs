// The freshness alarm end to end: the real script and the real Supabase
// client against a PostgREST stand-in.
//
// One stale company makes the workflow re-sync EVERY store inline, so which
// companies are judged decides whether a full sync runs. On 2026-12-22 a
// workspace kept for a vendor's app review started one beside the scheduled
// sync, and the two collided on the largest store.

import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REAL = '11111111-1111-1111-1111-111111111111';
const DEMO = '22222222-2222-2222-2222-222222222222';

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const shop = (company) => ({ company_entity_id: company, sync_enabled: true, is_active: true, access_token: 'x', meta: {} });
const ad = (company) => ({ ...shop(company), platform: 'meta' });
const STALE = daysAgo(9);
// Tomorrow's date, captured now: fresh whatever hour or timezone this runs in,
// with no row for yesterday to be judged partial.
const FRESH = daysAgo(-1);

async function runCheck({ rows, failSettings = false, env = {} }) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const table = url.pathname.replace('/rest/v1/', '');
    seen.push({ table, company: (url.searchParams.get('company_entity_id') || '').replace(/^eq\./, ''), query: url.search });
    if (table === 'company_settings' && failSettings) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: '42501', message: 'permission denied' }));
      return;
    }
    const match = (rows[table] || []).filter((row) => [...url.searchParams].every(([k, v]) =>
      !v.startsWith('eq.') || String(row[k]) === v.slice(3)));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(match));
  });
  await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
  const dir = mkdtempSync(join(tmpdir(), 'freshness-'));
  const outputs = join(dir, 'out');
  writeFileSync(outputs, '');
  try {
    const child = spawn(process.execPath, ['scripts/check-sales-freshness.mjs'], {
      env: {
        PATH: process.env.PATH,
        SUPABASE_URL: `http://127.0.0.1:${server.address().port}`,
        SUPABASE_SERVICE_ROLE_KEY: 'test',
        GITHUB_OUTPUT: outputs,
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const code = await new Promise((ok) => { child.on('close', ok); });
    return { code, out, seen, outputs: readFileSync(outputs, 'utf8') };
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const settings = (demo) => [
  { company_entity_id: REAL, is_demo: false },
  { company_entity_id: DEMO, is_demo: demo },
];

test('a stale demo workspace starts no re-sync, in either feed', async () => {
  const { code, out, seen, outputs } = await runCheck({ rows: {
    company_settings: settings(true),
    shopify_connections: [shop(REAL), shop(DEMO)],
    ad_platform_connections: [ad(REAL), ad(DEMO)],
    sales_by_day: [{ company_entity_id: REAL, day_date: FRESH }, { company_entity_id: DEMO, day_date: STALE }],
    marketing_kpis_daily: [{ company_entity_id: REAL, day_date: FRESH }, { company_entity_id: DEMO, day_date: STALE }],
  } });
  assert.equal(code, 0, out);
  assert.match(outputs, /^sales_stale=false$/m);
  assert.match(outputs, /^marketing_stale=false$/m);
  assert.equal(seen.filter((s) => s.company === DEMO).length, 0, 'a demo workspace costs no probe');
  assert.equal(out.match(new RegExp(`${DEMO}  not judged \\(company_settings\\.is_demo\\)`, 'g'))?.length, 2, 'the skip is named, per feed');
  assert.match(out, /all 2 feed\/company pair\(s\)/, 'the real company is still judged in both feeds');
});

test('a stale real company beside a demo one still alarms and re-syncs', async () => {
  const { code, out, outputs } = await runCheck({ rows: {
    company_settings: settings(true),
    shopify_connections: [shop(REAL), shop(DEMO)],
    sales_by_day: [{ company_entity_id: REAL, day_date: STALE }, { company_entity_id: DEMO, day_date: STALE }],
  } });
  assert.equal(code, 1);
  assert.match(outputs, /^sales_stale=true$/m);
  assert.match(out, new RegExp(`\\[sales\\] ${REAL}: latest`));
  assert.doesNotMatch(out, new RegExp(`\\[sales\\] ${DEMO}: latest`));
});

test('the same company unflagged is judged: the flag decides, not the company', async () => {
  const { code, outputs } = await runCheck({ rows: {
    company_settings: settings(false),
    shopify_connections: [shop(DEMO)],
    sales_by_day: [{ company_entity_id: DEMO, day_date: STALE }],
  } });
  assert.equal(code, 1);
  assert.match(outputs, /^sales_stale=true$/m);
});

test('an unreadable flag judges everyone rather than blocking the heal', async () => {
  const { code, out, outputs } = await runCheck({
    failSettings: true,
    env: { FAIL_ON_STALE: 'false' },
    rows: { shopify_connections: [shop(REAL)], sales_by_day: [{ company_entity_id: REAL, day_date: STALE }] },
  });
  assert.equal(code, 0, 'the deciding pass must complete, or the re-sync never runs');
  assert.match(outputs, /^sales_stale=true$/m);
  assert.match(out, /::warning title=Demo workspaces could not be read::/);
});
