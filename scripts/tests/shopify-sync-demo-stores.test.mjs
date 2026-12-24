// Which store's failure turns a Shopify sync red, end to end: the real script
// and the real Supabase client against a PostgREST stand-in.
//
// The failure is the live one: a store whose token must be renewed where the
// public app's credentials are not set. It is refused before any request to
// Shopify, so nothing here leaves the machine.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { spawn } from 'node:child_process';

const REAL = '11111111-1111-1111-1111-111111111111';
const DEMO = '22222222-2222-2222-2222-222222222222';

const brokenStore = (company, name) => ({
  id: company, company_entity_id: company, shop_domain: `${name}.myshopify.com`,
  is_active: true, sync_enabled: true, access_token: 'old', scopes_granted: ['read_orders'], scopes_missing: [], meta: {},
  auth_method: 'oauth', oauth_app: 'public', refresh_token: 'r', token_expires_at: '2026-01-01T00:00:00Z',
});

async function runSync({ stores, demo = [DEMO], failSettings = false, env = {} }) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const table = url.pathname.replace('/rest/v1/', '');
    seen.push(table);
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (table === 'company_settings') {
      if (failSettings) return json(400, { code: '42501', message: 'permission denied' });
      return json(200, demo.map((company_entity_id) => ({ company_entity_id, is_demo: true })));
    }
    return json(200, table === 'shopify_connections' ? stores : []);
  });
  await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
  try {
    const child = spawn(process.execPath, ['scripts/shopify-sync.mjs'], {
      env: {
        PATH: process.env.PATH,
        SUPABASE_URL: `http://127.0.0.1:${server.address().port}`,
        SUPABASE_SERVICE_ROLE_KEY: 'test',
        SHOPIFY_RUN_KIND: 'schedule',
        SHOPIFY_SKIP_SUMMARY_REFRESH: 'true',
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const code = await new Promise((ok) => { child.on('close', ok); });
    return { code, out, seen };
  } finally {
    server.close();
  }
}

test("a demo store that cannot sign in warns by name, and the run is green", async () => {
  const { code, out } = await runSync({ stores: [brokenStore(DEMO, 'review')] });
  assert.equal(code, 0, out);
  assert.match(out, /::warning title=Demo workspace store failed::review\.myshopify\.com: .*needs refreshing/);
});

test('a real store failing the same way, beside the demo one, turns the run red', async () => {
  const { code, out } = await runSync({ stores: [brokenStore(DEMO, 'review'), brokenStore(REAL, 'shop')] });
  assert.equal(code, 1);
  assert.match(out, /\[error\] shop\.myshopify\.com: .*needs refreshing/);
  assert.match(out, /::warning title=Demo workspace store failed::review/);
});

test('the flag decides, not the store', async () => {
  const { code } = await runSync({ stores: [brokenStore(DEMO, 'review')], demo: [] });
  assert.equal(code, 1);
});

test('an unreadable flag ends red, names why, and excuses nobody', async () => {
  const { code, out, seen } = await runSync({ stores: [brokenStore(DEMO, 'review')], failSettings: true });
  assert.equal(code, 1);
  assert.match(out, /\[error\] demo workspaces could not be read, judging every store: permission denied/);
  assert.match(out, /\[error\] review\.myshopify\.com/);
  assert.ok(seen.includes('shopify_orders'), 'the stores are still attempted');
});

test('a run asked for by hand, or aimed at one store or company, reports a demo failure as a failure', async () => {
  for (const env of [
    { SHOPIFY_RUN_KIND: 'workflow_dispatch' },
    { SHOPIFY_ONLY_CONNECTION_ID: DEMO },
    { SHOPIFY_ONLY_COMPANY_ID: DEMO },
  ]) {
    const { code, out } = await runSync({ stores: [brokenStore(DEMO, 'review')], env });
    assert.equal(code, 1, `${JSON.stringify(env)}\n${out}`);
  }
});
