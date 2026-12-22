/* /v2/today.html — what SILO prepared while Today was closed.
 *
 * Proactive Today, checkpoint 1 (Blake via Finn 2026-12-17). What this holds:
 *
 *   1. on the first open after SILO prepared something, the newest leads:
 *      the change, what SILO read (as the person), the rows, and the move
 *      only when SILO has one; the record opens in a new tab
 *   2. a quiet Today offers one or two of them as next steps, each opening
 *      its evidence here -- never a grid of shortcuts, never a write on tap
 *   3. seen once, it no longer takes over the page
 *   4. the person turns it on and off for themselves; off, nothing prepared
 *      is shown
 *   5. stories on the page: what was prepared waits in the foot
 *   6. before the migration there is no switch and no error
 *   7. nothing prepared, but a launch coming up with POs still to place:
 *      one step from that record, and pressing it asks SILO here (no write,
 *      no page change); a workspace with no such record gets no filler
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-prep');

const MUTATIONS = {
  // Prepared-work chips sit under whatever is open (an answer, a build), not only the stories.
  chipseverywhere: ['/today-canvas.js', "    var pc = /^(beacon-home|story:|area:)/.test(id) && prepChips();", "    var pc = id !== 'empty' && prepChips();"],
  // Prepared work never leads, even unseen.
  nolead: ['/today-canvas.js', "    if (fresh && !S.preview && S.mode === 'story' && !S.cur) go('prep', fresh.id);\n", ''],
  // It leads on every visit.
  alwayslead: ['/today-canvas.js', "return new Date(w.created_at).getTime() > seen; })[0];", "return true; })[0];"],
  // The quiet page offers nothing.
  nonext: ['/today-canvas.js', "      if (nx) node.appendChild(nx);\n", ''],
  // A move is drawn whatever was stored.
  anymove: ['/today-canvas.js', "    if (w.action && w.action.capability) box.appendChild(prepMove(w));", "    w.action = w.action || { capability: 'set_po_status' }; box.appendChild(prepMove(w));"],
  // SILO's move does not go to the card path when pressed.
  prepnorun: ['/today-canvas.js', "    var start = function (inputs) { prepare(offer, inputs).then(render); };", "    var start = function () {};"],
  // Prepare also approves: the person never sees the card before it runs.
  prepautorun: ['/today-canvas.js', "    var start = function (inputs) { prepare(offer, inputs).then(render); };", "    var start = function (inputs) { prepare(offer, inputs).then(function () { return approve(offer); }).then(render); };"],
  // The move is prepared without the value SILO proposed.
  // A move that may have run is offered again.
  prepretry: ['/today-canvas.js', "    if (d && d.state === 'failed' && d.action) {", "    if (false) {"],
  prepnovalue: ['/today-canvas.js', "start(w.action.value ? { value: w.action.value } : {});", "start({});"],
  // The switch does not reach the database.
  switchlocal: ['/today-canvas.js', "    var r = on ? await S.db.rpc('silo_delegate_grant_start', { p_days: 14 }) : await S.db.rpc('silo_delegate_grant_stop');", "    var r = null;"],
  // What SILO read is not shown.
  notrace: ['/today-canvas.js', "      box.appendChild(tr);\n      var first", "      var first"],
  // A quiet day with nothing prepared offers nothing from the records.
  nosteps: ['/today-canvas.js', "    if (!S.prep.length && !S.steps.length) return null;", "    if (!S.prep.length) return null;"],
  // A step is offered whether or not its read found anything.
  stepfiller: ['/today-canvas.js', "        return row && row.title && row.question ?", "        row = row || { title: 'Check purchasing', question: 'Anything?' };\n        return row && row.title && row.question ?"],
  // Pressing a step opens a page instead of asking here.
  steplinks: ['/today-canvas.js', "      b.addEventListener('click', function () { ask(x.question); });", "      b.addEventListener('click', function () { location.href = '/v2/launch-calendar.html'; });"],
};
const MUT = process.env.TODAY_PREP_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => { console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`); process.exit(3); };
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) if (rel.endsWith(spec[0]) && !source.includes(spec[1])) stale(name, rel);
    return source;
  }
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const USER = '00000000-0000-0000-0000-0000000000aa';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const PO = 'cccccccc-0000-4000-8000-000000000001';
const TASK = 'eeeeeeee-0000-4000-8000-000000000001';
const FAR = new Date(Date.now() + 10 * 864e5).toISOString();
const BASE = () => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [
    { check_key: 'cost.costed_share', area_key: 'cost', title: 'Sales without a cost', slot: 10, origin: 'shipped', active: true,
      query: "select 'COSTCHK' as m from t where company_entity_id = {{company}}" },
  ],
  silo_board_areas: [
    { area_key: 'purchasing', label: 'Purchasing', slot: 20, open_href: '/v2/po-builder.html', active: true },
    { area_key: 'cost', label: 'Product cost', slot: 120, open_href: '/v2/product-margin.html', active: true },
  ],
  silo_today_watch_offers: [],
  silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [],
  silo_today_next_steps: [
    { step_key: 'launch.pos_to_place', company_entity_id: null, area_key: 'launches', slot: 10, active: true,
      query: "select 'NEXTLAUNCH' as m from launch_stock_readiness_v where company_entity_id = {{company}}" },
    { step_key: 'po.past_ship_date', company_entity_id: null, area_key: 'purchasing', slot: 20, active: true,
      query: "select 'NEXTPO' as m from po_headers where company_entity_id = {{company}}" },
  ],
  silo_delegate_grants: [{ id: 'g1', expires_at: FAR, revoked_at: null, created_at: new Date().toISOString() }],
  silo_bg_sources: [
    { source_key: 'po', label: 'Purchase order', open_href: '/v2/po-builder.html?po_id={{id}}' },
    { source_key: 'task', label: 'Task', open_href: '/v2/tasks.html?task={{id}}' },
  ],
  silo_bg_work: [
    { id: 'w-po', source_key: 'po', record_id: PO, status: 'ready', headline: 'K-1 is 16 days past its ship date and feeds Spring drop on Jan 10.',
      answer: 'Cincor has one other open PO, also past its date.', created_at: new Date(Date.now() - 60e3).toISOString(),
      evidence: [{ tool: 'po_detail', label: 'The purchase order', count: 1, rows: [{ po_name: 'K-1', status: 'Sent to Factory', days_past_ship_date: 16 }] },
        { tool: 'po_launches', label: 'Launches this PO feeds', count: 1, rows: [{ title: 'Spring drop', launch_date: '2027-01-10' }] }],
      action: { capability: 'set_po_status', target_id: PO, value: 'In Production', title: 'Mark K-1 In Production' } },
    { id: 'w-task', source_key: 'task', record_id: TASK, status: 'ready', headline: 'Book photos is 5 days late and its launch has no PO arriving in time.',
      answer: null, created_at: new Date(Date.now() - 120e3).toISOString(),
      evidence: [{ tool: 'task_detail', label: 'The task and its launch', count: 1, rows: [{ task_title: 'Book photos', days_overdue: 5 }] }],
      action: null },
  ],
});

// Serialised into the page: these close over nothing.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  if (s.includes('COSTCHK') && window.__COST_LOUD__) {
    return [{ sku: 'BAG-1', net_sales: 18453, headline: 'SILO has a cost for 60% of last week\'s sales.', stake_usd: 226998,
      stake_label: '$226,998 without a cost', as_of: new Date().toISOString(), records: [], watch: '1282|60', open_href: '/v2/product-margin.html' }];
  }
  if (s.includes('NEXTLAUNCH') && window.__LAUNCH_SOON__) {
    return [{ title: 'Open Spring drop and check which POs still need placing',
      question: 'For the launch "Spring drop" on Jan 10 (launch id L-1): which of its products still have no placed PO, and which should be placed first?', record_id: 'L-1' }];
  }
  return [];
};
const STOP = () => {
  const t = window.__FIXTURE_TABLES__;
  t.silo_delegate_grants = [];
  // RLS: work is shown only while the grant is live.
  t.silo_bg_work = [];
  return 1;
};
const START = (args) => {
  window.__FIXTURE_TABLES__.silo_delegate_grants = [{ id: 'g2', expires_at: new Date(Date.now() + args.p_days * 864e5).toISOString(), revoked_at: null, created_at: new Date().toISOString() }];
  return { id: 'g2' };
};
const RPC = { chat_run_readonly_query: ANSWERS, silo_delegate_grant_stop: STOP, silo_delegate_grant_start: START };

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy');
};
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const calls = (page, name) => page.evaluate((n) => (window.__QUERIES__ || []).filter((q) => q.table === 'rpc:' + n).map((q) => q.args), name);
const shot = async (page, name) => { if (process.env.TODAY_PREP_SHOTS) {
  await page.waitForTimeout(1500);
  await page.screenshot({ path: require('path').join(process.env.TODAY_PREP_SHOTS, `prep-${name}.png`) }); } };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    // ── 1: first open leads with the newest prepared ────────────────
    R.test('the first open after SILO prepared something leads with it: change, what it read, rows, the move', async () => {});
    const page = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    await until(page, () => !!document.querySelector('[data-prep-focus]'));
    R.eq(await page.$eval('[data-prep-focus]', (e) => e.getAttribute('data-prep-focus')), 'w-po', 'the newest');
    R.has(await text(page, '[data-prep-focus] .tc-headline'), 'K-1 is 16 days past its ship date');
    R.has(await text(page, '[data-prep-focus]'), 'Cincor has one other open PO');
    const trace = await text(page, '[data-prep-trace]');
    R.has(trace, 'read The purchase order · 1 row');
    R.has(trace, 'read Launches this PO feeds · 1 row');
    R.has(await text(page, '[data-prep-focus] table'), 'Sent to Factory', 'the rows themselves');
    R.eq(await page.locator('[data-prep-move="set_po_status"]').count(), 1, 'the move SILO has');
    R.has(await text(page, '[data-prep-move]'), 'In Production');
    const href = await page.$eval('[data-prep-focus] a[data-primary]', (a) => a.getAttribute('href'));
    R.eq(href, '/v2/po-builder.html?po_id=' + PO, 'the record, by id');
    R.eq(await page.$eval('[data-prep-focus] a[data-primary]', (a) => a.target), '_blank', 'in a new tab; the work stays here');
    R.eq((await page.evaluate(() => (window.__QUERIES__ || []).filter((q) => ['insert','update','upsert','delete'].includes(q._op) || /^rpc:silo_(delegate|bg)_/.test(q.table)))).length, 0, 'nothing written on open');
    await shot(page, 'lead');

    // ── 1b: SILO's move runs on the card path, pressed by the person ──
    R.test("SILO's move: Prepare asks for a card, Approve runs it as the person; nothing runs on its own", async () => {});
    const pm = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: {
      'silo-action-run': [
        { body: { ok: true, action: { id: 'act-p', title: 'Move to In Production: K-1', kind: 'record_write', value: 'In Production', value_label: 'In Production' } } },
        { body: { ok: true, status: 'done', message: 'K-1 is now In Production' } },
      ] } });
    // Seen once already (above), so it is opened from the quiet page's step.
    await until(pm, () => !!document.querySelector('[data-prep-next] [data-prep-key="w-po"]'));
    await press(pm, '[data-prep-next] [data-prep-key="w-po"]');
    await until(pm, () => !!document.querySelector('[data-prep-prepare]'));
    const edgeCalls = () => pm.evaluate(() => (window.__EDGE_CALLS__ || []).map((c) => c.body));
    R.eq((await edgeCalls()).length, 0, 'nothing asked on open');
    await press(pm, '[data-prep-prepare]');
    await until(pm, () => !!document.querySelector('[data-prep-approve]'));
    let moveCalls = await edgeCalls();
    R.eq(moveCalls.length, 1, 'Prepare drafts and stops: the person sees the card first');
    R.eq(JSON.stringify(moveCalls[0]), JSON.stringify({ mode: 'draft', capability: 'set_po_status', target: PO, inputs: { value: 'In Production' } }), 'the same draft call every card makes');
    await press(pm, '[data-prep-approve]');
    await until(pm, () => !!document.querySelector('[data-prep-move] .tc-done-state'));
    moveCalls = await edgeCalls();
    R.eq(JSON.stringify(moveCalls[1]), JSON.stringify({ action_id: 'act-p' }), 'Approve runs THAT card');
    R.has(await text(pm, '[data-prep-move] .tc-done-state'), 'K-1 is now In Production');
    R.eq(await pm.locator('[data-prep-move] .tc-reopened--bad').count(), 0, 'no "Not done" for a move that ran');
    await pm.close();

    R.test("a move whose run SILO could not confirm is never offered again", async () => {});
    const pu = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: {
      'silo-action-run': [
        { body: { ok: true, action: { id: 'act-u', title: 'Move to In Production: K-1', kind: 'record_write', value: 'In Production' } } },
        { status: 502, body: { ok: false, status: 'sent_not_recorded', message: 'It ran, but SILO could not record it.' } },
      ] } });
    await until(pu, () => !!document.querySelector('[data-prep-next] [data-prep-key="w-po"]'));
    await press(pu, '[data-prep-next] [data-prep-key="w-po"]');
    await until(pu, () => !!document.querySelector('[data-prep-prepare]'));
    await press(pu, '[data-prep-prepare]');
    await until(pu, () => !!document.querySelector('[data-prep-approve]'));
    await press(pu, '[data-prep-approve]');
    await until(pu, () => !!document.querySelector('[data-prep-move] .tc-reopened--bad'));
    R.has(await text(pu, '[data-prep-move] .tc-reopened--bad'), 'could not record');
    R.eq(await pu.locator('[data-prep-prepare]').count(), 0, 'no second Prepare for a move that may have run');
    await pu.close();

    // ── 2: a quiet Today offers next steps ──────────────────────────
    R.test('back on a quiet Today: one or two next steps, each opening its evidence here', async () => {});
    await press(page, '[data-prep-focus] .tc-back');
    await until(page, () => !!document.querySelector('[data-prep-next]'));
    R.eq(await page.locator('[data-prep-next] .tc-prep-step').count(), 2);
    R.has(await text(page, '[data-prep-next]'), 'Book photos is 5 days late');
    await shot(page, 'quiet');
    await press(page, '[data-prep-next] [data-prep-key="w-task"]');
    await until(page, () => (document.querySelector('[data-prep-focus]') || {}).getAttribute && document.querySelector('[data-prep-focus]').getAttribute('data-prep-focus') === 'w-task');
    R.eq(await page.locator('[data-prep-move]').count(), 0, 'no move where SILO has none');
    R.eq(await page.$eval('[data-prep-focus] a[data-primary]', (a) => a.getAttribute('href')), '/v2/tasks.html?task=' + TASK);
    await page.close();

    // ── 3: seen once ─────────────────────────────────────────────────
    R.test('seen once, it no longer takes over the page', async () => {});
    const p3 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    await until(p3, () => !!document.querySelector('[data-prep-next]'));
    R.eq(await p3.locator('[data-prep-focus]').count(), 0);
    await p3.close();

    // ── 4: on and off ───────────────────────────────────────────────
    R.test('the person turns it off and on for themselves; off, nothing prepared is shown', async () => {});
    const p4 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    await until(p4, () => { const t = document.querySelector('[data-bg-toggle]'); return t && !t.hidden; });
    R.has(await p4.$eval('[data-bg-toggle]', (t) => t.getAttribute('aria-label')), 'Working while you\'re away');
    R.eq(await p4.$eval('[data-bg-toggle]', (t) => t.getAttribute('aria-pressed')), 'true');
    await press(p4, '[data-bg-toggle]');
    await until(p4, () => /Work while I'm away/.test(document.querySelector('[data-bg-toggle]').getAttribute('aria-label')));
    R.eq((await calls(p4, 'silo_delegate_grant_stop')).length, 1);
    R.eq(await p4.locator('[data-prep-next]').count(), 0, 'nothing prepared is shown once it is off');
    await press(p4, '[data-bg-toggle]');
    await until(p4, () => /Working while you're away/.test(document.querySelector('[data-bg-toggle]').getAttribute('aria-label')));
    R.eq((await calls(p4, 'silo_delegate_grant_start'))[0].p_days, 14, 'two weeks, then it ends on its own');
    await p4.close();

    // ── 5: with stories on the page ─────────────────────────────────
    R.test('with stories on the page, what was prepared waits in the foot', async () => {});
    const p5 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    await p5.addInitScript(() => { window.__COST_LOUD__ = true; });
    await p5.reload();
    await until(p5, () => !!document.querySelector('[data-head] [data-check]'));
    await until(p5, () => !!document.querySelector('[data-prep-chips]'));
    R.eq(await p5.locator('[data-prep-chips] [data-prep-key]').count(), 2);
    await press(p5, '[data-prep-chips] [data-prep-key="w-po"]');
    await until(p5, () => !!document.querySelector('[data-prep-focus]'));
    R.ok('a press brings it to the centre', true);
    R.eq(await p5.locator('[data-prep-chips]').count(), 0, 'and the chips stay with the stories, not under what is open');
    await p5.close();

    // ── 6: before the migration ─────────────────────────────────────
    R.test('before the migration there is no switch and no error', async () => {});
    const p6 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC });
    await p6.addInitScript(() => { window.__FIXTURE_BROKEN__ = ['silo_delegate_grants']; });
    await p6.reload();
    await until(p6, READY);
    await p6.waitForTimeout(400);
    R.eq(await p6.$eval('[data-bg-toggle]', (t) => t.hidden), true);
    R.eq(await p6.locator('[data-prep-next], [data-prep-focus]').count(), 0);
    await p6.close();

    // ── 7: nothing prepared; a step from the records ─────────────────
    R.test('nothing prepared, a launch coming up: one step from it, and pressing it asks SILO here', async () => {});
    const none = BASE(); none.silo_bg_work = [];
    const p7 = await suite.open('/v2/today.html', none, { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: { answer: 'Two products on Spring drop have no PO yet.' } } } });
    await p7.addInitScript(() => { window.__LAUNCH_SOON__ = true; });
    await p7.reload();
    await until(p7, () => !!document.querySelector('[data-prep-next]'));
    R.eq(await p7.locator('[data-prep-next] [data-next-step]').count(), 1, 'one step: only the read that found a row');
    R.has(await text(p7, '[data-next-step="launch.pos_to_place"]'), 'Open Spring drop and check which POs still need placing');
    await shot(p7, 'quiet-context');
    const navs = [];
    p7.on('request', (r) => { if (r.isNavigationRequest() && r.frame() === p7.mainFrame()) navs.push(r.url()); });
    await press(p7, '[data-next-step="launch.pos_to_place"]');
    await until(p7, () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-chat'));
    const sent = await p7.evaluate(() => { const c = window.__EDGE_CALLS__.filter((x) => x.name === 'silo-chat')[0]; return c.body.history[c.body.history.length - 1].content; });
    R.has(sent, 'For the launch "Spring drop" on Jan 10 (launch id L-1)', 'the question carries the launch');
    await until(p7, () => !!document.querySelector('[data-ask]'));
    R.eq(navs.length, 0, 'the page stays');
    R.eq((await p7.evaluate(() => (window.__QUERIES__ || []).filter((q) => ['insert','update','upsert','delete'].includes(q._op)))).length, 0, 'nothing written on the press');
    await p7.close();

    R.test('nothing prepared and no such record: no step, no filler', async () => {});
    const p8 = await suite.open('/v2/today.html', none, { cachedCompany: CO, ready: READY, rpc: RPC });
    await until(p8, READY);
    await p8.waitForTimeout(400);
    R.eq(await p8.locator('[data-prep-next]').count(), 0);
    await p8.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String((e && e.stack) || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
