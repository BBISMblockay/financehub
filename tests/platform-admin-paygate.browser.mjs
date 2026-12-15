// Silo Admin's pay gate control, driven in a real browser against the real
// page, with an in-memory stand-in for the SDK. No network, no Supabase.
//
// The gate (20261129213000) decides whether a workspace's members can use SILO
// at all, so the three ways this control could wall somebody by accident are
// what this file is for:
//
//   1. SAVING AN UNGATED WORKSPACE MUST NOT LOCK IT. A company created before
//      the gate has no gate row. Requiring billing with no trial end writes a
//      row that billing_entitlement() reads as 'locked' -- immediately, for
//      every member. One careless Save on a grandfathered tenant.
//   2. EDITING THE NOTE MUST NOT MOVE THE DEADLINE. The box holds a calendar
//      day; the column holds an instant. Resending an untouched box extends a
//      trial that ends at noon to the end of that day.
//   3. CLEARING THE NOTE MUST CLEAR IT. billing_set_company_gate() coalesces a
//      null onto the stored note, so null means "leave it", not "empty it".
//
// The database half -- who may call the setter at all -- is
// scripts/tests/workspace-settings-database.test.mjs.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const screenshots = fileURLToPath(new URL('./screenshots/', import.meta.url));
await mkdir(screenshots, { recursive: true });

const GATED = '11111111-1111-4111-8111-111111111111';
const UNGATED = '22222222-2222-4222-8222-222222222222';

// The gated one ends at NOON, which is the whole point of check 2: a date box
// cannot hold that, so an untouched box must not be sent back.
//
// RELATIVE TO TODAY, never a literal. It was '2026-12-07T20:00:00Z', and when
// that instant passed the pill stopped reading "trial 5d" and every PR in the
// repository went red on a page nobody had touched. 20:00Z is noon Pacific,
// so the minute is kept: check 2 still asserts the stored instant to the
// minute, and a date box still cannot hold it.
const TRIAL_ENDS_AT = `${new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)}T20:00:00Z`;
// The day the admin types in the date-edit check below. It must never be the
// day the fixture already holds: the page deliberately sends only a date that
// CHANGED, so typing the stored day sends nothing at all. A hardcoded
// 2026-12-20 was exactly five days ahead on 2026-12-15, so main went red when
// the UTC date rolled -- with the setter never called and `new Date(undefined)`
// reading as 1970, a long way from the thing that broke.
const NEW_TRIAL_DAY = new Date(Date.now() + 23 * 86400000).toISOString().slice(0, 10);

const COMPANIES = [
  { entity_id: GATED, title: 'Review Workspace', entity_key: 'review-workspace',
    created_at: '2026-11-30T19:32:56Z', member_count: 2, active_member_count: 2, owner_admin_count: 1,
    business_timezone: 'America/Los_Angeles', default_currency: 'USD',
    subscription_status: null, plan_key: null, last_sync_at: '2026-11-30T20:35:05Z',
    gate_has_row: true, gate_required: true, gate_trial_ends_at: TRIAL_ENDS_AT,
    gate_note: 'first note' },
  { entity_id: UNGATED, title: 'Older Tenant', entity_key: 'older-tenant',
    created_at: '2026-01-02T00:00:00Z', member_count: 20, active_member_count: 18, owner_admin_count: 1,
    business_timezone: 'America/Los_Angeles', default_currency: 'USD',
    subscription_status: 'active', plan_key: 'silo', last_sync_at: '2026-11-30T12:00:00Z',
    gate_has_row: false, gate_required: null, gate_trial_ends_at: null, gate_note: null },
];

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
const failures = [];
const checks = [];
const pass = (name) => { checks.push(name); console.log('PASS ' + name); };

const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
await context.addInitScript((companies) => {
  const state = globalThis.__gateFixture = { companies, calls: [] };
  globalThis.__fixtureCreateClient = () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'fixture-admin' } } } }) },
    rpc: async (name, args) => {
      state.calls.push({ name, args });
      if (name === 'is_platform_admin') return { data: true, error: null };
      if (name === 'platform_list_companies') return { data: state.companies, error: null };
      if (name === 'billing_set_company_gate') {
        // The real function's coalesce, so the fixture cannot pass a bug the
        // database would keep: null means "leave what is stored".
        const co = state.companies.find((c) => c.entity_id === args.p_company);
        co.gate_has_row = true;
        co.gate_required = args.p_required;
        if (args.p_trial_ends_at != null) co.gate_trial_ends_at = args.p_trial_ends_at;
        if (args.p_note != null) co.gate_note = args.p_note;
        return { data: {}, error: null };
      }
      return { data: [], error: null };
    },
    from() {
      const b = {
        select: () => b, eq: () => b, order: () => b, update: () => b,
        range: async () => ({ data: [], error: null }),
        maybeSingle: async () => ({ data: { email: 'admin@example.test', role: 'owner' }, error: null }),
      };
      return b;
    },
  });
}, COMPANIES);

await context.route('**/*', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() !== 'GET') { failures.push('Unexpected network write: ' + request.method()); return route.abort(); }
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname === '/npm/@supabase/supabase-js@2') {
    return route.fulfill({ contentType: 'text/javascript', body: 'window.supabase = {createClient: globalThis.__fixtureCreateClient};' });
  }
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    return route.fulfill({ contentType: 'text/css', body: '' });
  }
  if (url.hostname !== 'get-silo.com') { failures.push('Unexpected host: ' + url.hostname); return route.abort(); }
  if (url.pathname === '/pages/config.js') {
    return route.fulfill({ contentType: 'text/javascript', body:
      'window.__SILO_CONFIG__={SUPABASE_URL:"https://fixture.invalid",SUPABASE_ANON_KEY:"inert",ensureActiveCompany:async()=>{}};' });
  }
  if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
  if (['/v2/v2-shell.js', '/v2/nav-config.js', '/v2/avatar.js', '/v2/silo-chrome.js'].includes(url.pathname)) {
    return route.fulfill({ contentType: 'text/javascript', body: 'window.SiloChrome = {mount(){}};' });
  }
  const allowed = ['v2/platform-admin.html', 'v2/beacon.css', 'v2/silo-brand.css', 'v2/workspace-settings.css',
    'v2/platform-admin.css', 'v2/beacon-mirrors-unified.css', 'v2/v2-mobile.css'];
  const relative = url.pathname.slice(1);
  if (!allowed.includes(relative)) { failures.push('Unexpected file: ' + relative); return route.abort(); }
  return route.fulfill({ contentType: relative.endsWith('.css') ? 'text/css' : 'text/html',
    body: await readFile(path.join(root, relative)) });
});

const page = await context.newPage();
page.on('pageerror', (error) => failures.push(error.message));

const panelFor = (id) => `[data-gate-panel="${id}"]`;
const setterCalls = () => page.evaluate(() =>
  globalThis.__gateFixture.calls.filter((c) => c.name === 'billing_set_company_gate'));
const openGate = async (id) => {
  await page.click(`[data-gate-open="${id}"]`);
  await page.waitForSelector(`${panelFor(id)}:not([hidden])`);
};

try {
  await page.goto('https://get-silo.com/v2/platform-admin.html');
  await page.click('#tabBtnCompanies');
  await page.waitForSelector('[data-gate-open]');

  // ── The pills say which of the three states each workspace is in ──────────
  const cells = await page.$$eval('.plat-co-end', (ns) => ns.map((n) => n.textContent.replace(/\s+/g, ' ').trim()));
  assert.match(cells[0], /trial \d+d/, 'a gated workspace shows how long it has left');
  assert.match(cells[1], /ungated/, 'a workspace created before the gate reads "ungated", not "exempt"');
  pass('the Companies tab shows each workspace\'s pay gate');

  // ── 1. Saving an ungated workspace must not wall it ───────────────────────
  await openGate(UNGATED);
  assert.equal(await page.isChecked(`${panelFor(UNGATED)} [data-gate-required]`), false,
    'Billing required must NOT be pre-ticked for a workspace with no gate row');
  pass('an ungated workspace does not open with billing pre-required');

  await page.check(`${panelFor(UNGATED)} [data-gate-required]`);
  await page.click(`${panelFor(UNGATED)} [data-gate-save]`);
  assert.deepEqual(await setterCalls(), [],
    'requiring billing with no trial end must be refused in the page, not written');
  assert.match(await page.textContent('#status'), /trial end date/i,
    'and the admin must be told what would have happened');
  pass('requiring billing with no end date is refused instead of locking everyone out');

  // ── 2. Editing the note must not move the deadline ────────────────────────
  await openGate(GATED);
  await page.fill(`${panelFor(GATED)} [data-gate-note]`, 'second note');
  await page.click(`${panelFor(GATED)} [data-gate-save]`);
  await page.waitForFunction(() =>
    globalThis.__gateFixture.calls.some((c) => c.name === 'billing_set_company_gate'));
  let calls = await setterCalls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.p_trial_ends_at, null,
    'an untouched date box must send null, or every note edit extends the trial');
  assert.equal(calls[0].args.p_note, 'second note');
  const kept = await page.evaluate((id) =>
    globalThis.__gateFixture.companies.find((c) => c.entity_id === id).gate_trial_ends_at, GATED);
  assert.equal(kept, TRIAL_ENDS_AT, 'the stored instant, to the minute, is untouched');
  pass('editing the note leaves the trial deadline exactly where it was');

  // ── 3. Clearing the note must clear it ────────────────────────────────────
  await openGate(GATED);
  await page.fill(`${panelFor(GATED)} [data-gate-note]`, '');
  await page.click(`${panelFor(GATED)} [data-gate-save]`);
  await page.waitForFunction(() =>
    globalThis.__gateFixture.calls.filter((c) => c.name === 'billing_set_company_gate').length === 2);
  calls = await setterCalls();
  assert.equal(calls[1].args.p_note, '',
    'a cleared note must be sent as empty, since the setter coalesces null onto the old text');
  pass('clearing the note actually clears it');

  // ── A real date edit still goes through, as end of that day ───────────────
  await openGate(GATED);
  assert.notEqual(NEW_TRIAL_DAY, TRIAL_ENDS_AT.slice(0, 10),
    'this check only means anything if the typed day differs from the stored one');
  await page.fill(`${panelFor(GATED)} [data-gate-trial]`, NEW_TRIAL_DAY);
  await page.click(`${panelFor(GATED)} [data-gate-save]`);
  await page.waitForFunction(() =>
    globalThis.__gateFixture.calls.filter((c) => c.name === 'billing_set_company_gate').length === 3);
  calls = await setterCalls();
  assert.ok(calls[2].args.p_trial_ends_at,
    'a changed date must actually be sent, or the edit silently does nothing');
  const moved = new Date(calls[2].args.p_trial_ends_at);
  const [y, m, d] = NEW_TRIAL_DAY.split('-').map(Number);
  // The page ends the trial at 23:59:59 of the chosen day in the BROWSER's
  // zone, and the browser Playwright launches inherits this process's, so the
  // instant is predictable to the second.
  assert.equal(moved.getTime(), new Date(y, m - 1, d, 23, 59, 59).getTime(),
    'the chosen day is still a trial day, to its last second');
  assert.ok(moved.getTime() > new Date(y, m - 1, d, 0, 0, 0).getTime(),
    'and the deadline never lands before the day the admin chose');
  pass('changing the date moves the deadline to the end of the chosen day');

  // ── And the exemption, which is what this control exists for ──────────────
  await openGate(GATED);
  await page.uncheck(`${panelFor(GATED)} [data-gate-required]`);
  await page.click(`${panelFor(GATED)} [data-gate-save]`);
  await page.waitForSelector('.plat-co-end .bcn-pill--pos');
  calls = await setterCalls();
  assert.equal(calls.at(-1).args.p_required, false);
  assert.match(await page.textContent('#status'), /exempt/i);
  pass('a workspace can be exempted, and the list says so');

  await page.screenshot({ path: path.join(screenshots, 'platform-admin-paygate.png') });
} catch (error) {
  failures.push(error.message);
}

await browser.close();
if (failures.length) {
  console.error('\nFAILED:\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log(`\n${checks.length} browser checks passed.`);
