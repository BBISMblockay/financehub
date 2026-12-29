/* /v2/today.html — SILO's read on a story.
 *
 * Blake, 2026-12-16: "not great consultant?", "needs to be more alive", then
 * "yes go … agentifying this page, not just dashboarding" on
 * https://claude.ai/artifact/2KpuETitWWsz6q8d8M4apE. What this suite holds:
 *
 *   1. the lead is read on its own on the first open: one claim for THIS
 *      story's value, one question to Ask SILO's engine about it, and the
 *      read drawn in the focus -- what it read, the cause, the one move
 *   2. the move runs only on a press, by its id, and is remembered for the
 *      next day
 *   3. a saved read opens free: no question to the engine
 *   4. past the workspace's cap, it says so and asks nothing
 *   5. any other story is read only when its press is pressed
 *   6. a read the engine could not finish says so and can be tried again
 *   7. the next day opens with the move taken, what the story said then and
 *      what it says now; closed once, it stays closed
 *   8. before the migration there is no read and no error
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-read');

const MUTATIONS = {
  // A story read on the canvas is not counted as one.
  nolabel: ['/today-ask.js', " : o.canvas ? { asked_from: 'canvas' } : {}) })", ' : {}) })'],
  // The lead waits for a press like every other story.
  noauto: ['/today-canvas.js', "    if (st.state === 'idle' && list[0] === entry && !S.autoRead) { S.autoRead = true; startRead(entry, k); }\n", ''],
  // Every story is read on its own, not just the lead.
  autoall: ['/today-canvas.js', "if (st.state === 'idle' && list[0] === entry && !S.autoRead) { S.autoRead = true;", "if (st.state === 'idle') { S.autoRead = true;"],
  // A saved read asks the engine again (pays again).
  savedasks: ['/today-canvas.js', "    if (c.state === 'saved') { st.saved = true; return finishRead(st, c.id); }\n", ''],
  // Past the cap it asks anyway.
  capignored: ['/today-canvas.js', "    if (c.state === 'capped') { st.state = 'capped'; st.cap = c.cap; render(); return; }\n", ''],
  // The move is not remembered for tomorrow.
  noacted: ['/today-canvas.js', "      await noteMove(st);\n", ''],
  // A failed note is taken as kept: tomorrow's follow-up silently never comes.
  notedanyway: ['/today-canvas.js', "      if (n && !n.error) { st.act.unnoted = false; return true; }", "      st.act.unnoted = false; return true;"],
  // The next day does not say what happened.
  nofollow: ['/today-canvas.js', "    if (list[0] === entry) { var fu = followPart(); if (fu) box.appendChild(fu); }\n", ''],
  // Closing the follow-up does not stay closed.
  followsticky: ['/today-canvas.js', "try { localStorage.setItem('silo.today.follow.v1', f.id); } catch (err) { /* this visit */ } ", ''],
  // The question does not carry the story.
  nostory: ['/today-read.js', "'\" says: ' + clip(s.headline, 300)", "'\"'"],
};
const MUT = process.env.TODAY_READ_MUTATION || '';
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
const BASE = () => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [
    { check_key: 'cost.costed_share', area_key: 'cost', title: 'Sales without a cost', slot: 10, origin: 'shipped', active: true,
      query: "select 'COSTCHK' as m from t where company_entity_id = {{company}}" },
    { check_key: 'purchasing.late', area_key: 'purchasing', title: 'Late purchase orders', slot: 20, origin: 'shipped', active: true,
      query: "select 'POCHK' as m from t where company_entity_id = {{company}}" },
  ],
  silo_board_areas: [
    { area_key: 'purchasing', label: 'Purchasing', slot: 20, open_href: '/v2/po-builder.html', active: true },
    { area_key: 'cost', label: 'Product cost', slot: 120, open_href: '/v2/product-margin.html', active: true },
  ],
  silo_today_watch_offers: [],
  silo_today_watch_mutes: [],
  silo_today_reads: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [],
  silo_chat_responses: [],
});

// Serialised into the page: these close over nothing.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  if (s.includes('COSTCHK')) {
    if (window.__COST_QUIET__) return [];
    return [{ sku: 'BAG-1', net_sales: 18453, headline: 'SILO has a cost for 60% of last week\'s $569,869 of sales.', stake_usd: 226998,
      stake_label: '$226,998 without a cost', as_of: new Date().toISOString(), records: [], watch: '1282|60', open_href: '/v2/product-margin.html' },
    { sku: 'BAG-2', net_sales: 9583, headline: 'x', stake_usd: 226998, stake_label: 'x', as_of: null, records: [], watch: '1282|60', open_href: null }];
  }
  if (s.includes('POCHK')) {
    return [{ po: 'Cincor-K3', days_late: 40, headline: '86 of 177 open purchase orders are past their expected date.', stake_usd: 50000,
      stake_label: '86 late', as_of: new Date().toISOString(), records: [], watch: '86|177', open_href: '/v2/po-builder.html' }];
  }
  return [];
};
const CLAIM = (args) => {
  const mode = window.__READ_MODE__ || 'go';
  const t = window.__FIXTURE_TABLES__.silo_today_reads;
  if (mode === 'missing') return { __error: { code: 'PGRST202', message: 'Could not find the function public.silo_today_read_claim' } };
  if (mode === 'capped') return { state: 'capped', cap: 10 };
  const have = t.filter((r) => r.check_key === args.p_check && r.digest === args.p_digest && r.status === 'done')[0];
  if (have) return { state: 'saved', id: have.id };
  const id = 'r-' + (t.length + 1);
  t.push({ id, check_key: args.p_check, digest: args.p_digest, headline: args.p_headline, status: 'pending', answer: null,
    queries: [], actions: [], created_at: new Date().toISOString(), acted_at: null });
  return { state: 'go', id };
};
const FINISH = (args) => {
  const r = window.__FIXTURE_TABLES__.silo_today_reads.filter((x) => x.id === args.p_id)[0];
  if (window.__READ_FAIL__) { r.status = 'failed'; r.error = 'Your workspace is out of AI credit.'; return 'failed'; }
  r.status = 'done';
  r.answer = 'Four leather bags on PO Cincor-K3 have no unit cost, and they are $38,818 of last week\'s sales. Fill those 4 costs today and 67% of sales is costed.';
  r.queries = ['select sku, sum(total_net_sales) from public.sales_by_day s join public.v_product_cost v on v.sku = s.sku group by 1',
    'select l.sku_snapshot from public.po_lines l join public.po_headers h on h.id = l.po_header_id'];
  r.actions = [{ id: 'act-1', title: 'Fill 4 costs on Cincor-K3', kind: 'record_write', summary: 'Set unit cost on 4 lines' }];
  return 'done';
};
const ACTED = (args) => {
  if (window.__ACTED_FAIL__ > 0) { window.__ACTED_FAIL__--; return { __error: { code: '57014', message: 'canceling statement due to statement timeout' } }; }
  const r = window.__FIXTURE_TABLES__.silo_today_reads.filter((x) => x.id === args.p_id)[0];
  if (r && !r.acted_at) { r.acted_at = new Date().toISOString(); r.acted_label = args.p_label; }
  return null;
};
const RPC = { chat_run_readonly_query: ANSWERS, silo_today_read_claim: CLAIM, silo_today_read_finish: FINISH, silo_today_read_acted: ACTED };
const ENGINE = { 'silo-chat': { body: { answer: 'ignored: the page reads the stored answer', queries_run: [], successful_query_indices: [] } },
  'silo-action-run': { body: { ok: true, message: 'Unit cost set on 4 lines of Cincor-K3.' } } };

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy');
};
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const calls = (page, name) => page.evaluate((n) => (window.__QUERIES__ || []).filter((q) => q.table === 'rpc:' + n).map((q) => q.args), name);
const engine = (page) => page.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-chat'));
const lead = (page) => page.evaluate(() => { const n = document.querySelector('[data-head] [data-check]'); return n ? n.getAttribute('data-check') : null; });
const shot = async (page, name) => { if (process.env.TODAY_READ_SHOTS) {
  await page.waitForTimeout(3500);
  await page.screenshot({ path: require('path').join(process.env.TODAY_READ_SHOTS, `read-${name}.png`) }); } };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    // ── 1-2: the lead, read on its own ────────────────────────────────
    const page = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await until(page, () => !!document.querySelector('[data-read="done"] .tc-read-card'));
    R.test('the lead is read on its own: one claim for this story\'s value, one question to the engine', async () => {});
    R.eq(await lead(page), 'cost.costed_share');
    const cl = await calls(page, 'silo_today_read_claim');
    R.eq(cl.length, 1, 'one claim, for the lead only');
    R.eq(cl[0].p_check, 'cost.costed_share');
    R.ok('keyed by a digest of the story\'s value, never the value', /^[0-9a-f]{16}$/.test(cl[0].p_digest) && cl[0].p_digest !== '1282|60', cl[0].p_digest);
    const asked = await engine(page);
    R.eq(asked.length, 1, 'one question to Ask SILO\'s engine');
    const q = asked[0].body.history[asked[0].body.history.length - 1].content;
    R.has(q, 'SILO has a cost for 60% of last week');
    R.has(q, 'Find the CAUSE in the data with at most 4 read-only queries');
    R.has(q, 'BAG-1', 'its top rows go with it');
    R.eq(asked[0].body.company_entity_id, CO.id, 'for this workspace');
    R.ok('asked as the reader, async, like any Ask', asked[0].body.async === true);
    R.ok('Today is not the canvas: nothing says it was asked there', !('asked_from' in asked[0].body) && !('surface' in asked[0].body));
    const onCanvas = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await onCanvas.click('text=SILO has a cost for 60%');
    await until(onCanvas, () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-chat'));
    const fromCanvas = await engine(onCanvas);
    R.eq(fromCanvas.length, 1, 'the same one read on the canvas');
    R.eq(fromCanvas[0].body.asked_from, 'canvas', 'counted as a canvas question');
    R.ok('and answered by the same prompt as before', !('surface' in fromCanvas[0].body));
    await onCanvas.close();
    R.eq((await calls(page, 'silo_today_read_finish'))[0].p_request, asked[0].body.request_id, 'finished from the engine\'s answer to THAT request');

    R.test('the read is drawn in the focus: what it read, the cause, the one move', async () => {});
    const trace = await text(page, '[data-read] .tc-trace');
    R.has(trace, 'read sales_by_day, v_product_cost');
    R.has(trace, 'read po_lines, po_headers');
    R.ok('never the SQL itself', !/select|group by/i.test(trace), trace);
    R.has(await text(page, '[data-read] .tc-read-card'), 'Four leather bags on PO Cincor-K3 have no unit cost');
    R.has(await text(page, '[data-read] .tc-read-src'), '2 reads · as you');
    R.eq(await page.locator('[data-read] [data-read-move]').count(), 1, 'the move, ready to press');
    R.eq((await page.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-action-run'))).length, 0, 'and nothing has run');
    await shot(page, 'lead');

    R.test('the move runs on a press, by its id, and is remembered for tomorrow', async () => {});
    await press(page, '[data-read] [data-read-move]');
    await until(page, () => /Unit cost set on 4 lines/.test((document.querySelector('[data-read]') || {}).textContent || ''));
    const ran = await page.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-action-run'));
    R.eq(ran.length, 1);
    R.eq(JSON.stringify(ran[0].body), JSON.stringify({ action_id: 'act-1' }), 'the card\'s id and nothing else');
    const acted = await calls(page, 'silo_today_read_acted');
    R.eq(acted.length, 1);
    R.eq(acted[0].p_label, 'Fill 4 costs on Cincor-K3');

    R.test('any other story is read only when its press is pressed', async () => {});
    await press(page, '[data-head] .tc-nav [aria-label="Next"]');
    await until(page, () => document.querySelector('[data-head] [data-check]').getAttribute('data-check') === 'purchasing.late');
    R.eq(await page.locator('[data-head] [data-read="idle"] [data-read-go]').count(), 1, 'offered, not run');
    R.eq((await calls(page, 'silo_today_read_claim')).length, 1, 'still one claim');
    await press(page, '[data-head] [data-read-go]');
    await until(page, () => !!document.querySelector('[data-read="done"]'));
    R.eq((await engine(page)).length, 2, 'read on the press');
    await page.close();

    // ── 3: saved ──────────────────────────────────────────────────────
    R.test('a saved read opens free: no question to the engine', async () => {});
    const t3 = BASE();
    const p0 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await until(p0, () => !!document.querySelector('[data-read="done"]'));
    const saved = await p0.evaluate(() => window.__FIXTURE_TABLES__.silo_today_reads.map((r) => Object.assign({}, r)));
    await p0.close();
    t3.silo_today_reads = saved;
    const p3 = await suite.open('/v2/today.html', t3, { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await until(p3, () => !!document.querySelector('[data-read="done"]'));
    R.eq((await engine(p3)).length, 0, 'nothing asked');
    R.has(await text(p3, '[data-read] .tc-read-src'), 'saved');
    await p3.close();

    // ── 4: capped ─────────────────────────────────────────────────────
    R.test('past the workspace\'s cap it says so and asks nothing', async () => {});
    const p4 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await p4.addInitScript(() => { window.__READ_MODE__ = 'capped'; });
    await p4.reload();
    await until(p4, () => !!document.querySelector('[data-read="capped"]') || !!document.querySelector('[data-read="done"]'));
    R.has(await text(p4, '[data-read]'), 'SILO has read 10 stories here today');
    R.eq((await engine(p4)).length, 0);
    await p4.close();

    // ── 6: failed ─────────────────────────────────────────────────────
    R.test('a read the engine could not finish says so, and can be tried again', async () => {});
    const p6 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await p6.addInitScript(() => { window.__READ_FAIL__ = true; });
    await p6.reload();
    await until(p6, () => !!document.querySelector('[data-read="failed"]'));
    R.has(await text(p6, '[data-read]'), 'out of AI credit');
    await p6.evaluate(() => { window.__READ_FAIL__ = false; });
    await press(p6, '[data-read] [data-read-go]');
    await until(p6, () => !!document.querySelector('[data-read="done"]'));
    R.ok('read on the second try', true);
    await p6.close();

    // ── 6b: the move ran, its note for tomorrow did not save ──────────
    R.test('a move whose follow-up note cannot be saved stays done, says so, and keeps it on a press without running again', async () => {});
    const p6b = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await p6b.addInitScript(() => { window.__ACTED_FAIL__ = 2; });
    await p6b.reload();
    await until(p6b, () => !!document.querySelector('[data-read="done"] [data-read-move]'));
    await press(p6b, '[data-read] [data-read-move]');
    await until(p6b, () => !!document.querySelector('[data-read] [data-read-note]'));
    R.has(await text(p6b, '[data-read]'), 'Unit cost set on 4 lines', 'the move is still done');
    R.has(await text(p6b, '[data-read]'), 'Not kept for tomorrow');
    R.eq((await calls(p6b, 'silo_today_read_acted')).length, 2, 'tried twice on its own');
    await press(p6b, '[data-read] [data-read-note]');
    await until(p6b, () => !document.querySelector('[data-read] [data-read-note]'));
    R.eq((await calls(p6b, 'silo_today_read_acted')).length, 3, 'kept on the press');
    R.ok('remembered for tomorrow', !!(await p6b.evaluate(() => window.__FIXTURE_TABLES__.silo_today_reads.filter((r) => r.acted_at)[0])));
    R.eq((await p6b.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-action-run'))).length, 1, 'the move ran once, never again');
    await p6b.close();

    // ── 7: the next day ───────────────────────────────────────────────
    R.test('the next day opens with the move taken, then and now', async () => {});
    const t7 = BASE();
    const yday = new Date(Date.now() - 864e5); yday.setHours(15, 0, 0, 0);
    t7.silo_today_reads = [{ id: 'old-1', check_key: 'cost.costed_share', digest: '0000000000000000', status: 'done',
      headline: 'SILO has a cost for 52% of last week\'s $540,000 of sales.', acted_at: yday.toISOString(), acted_label: 'Fill 4 costs on Cincor-K3',
      answer: 'old', queries: [], actions: [], created_at: yday.toISOString() }];
    const p7 = await suite.open('/v2/today.html', t7, { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await until(p7, () => !!document.querySelector('[data-follow]'));
    const fu = await text(p7, '[data-follow]');
    R.has(fu, 'YOUR LAST MOVE');
    R.has(fu, 'Fill 4 costs on Cincor-K3');
    R.has(fu, 'Then: SILO has a cost for 52%');
    R.has(fu, 'Now: SILO has a cost for 60%');
    await shot(p7, 'follow');
    await press(p7, '[data-follow] .tc-banner-x');
    await until(p7, () => !document.querySelector('[data-follow]'));
    await p7.reload();
    await until(p7, () => !!document.querySelector('[data-head] [data-check]'));
    await p7.waitForTimeout(400);
    R.eq(await p7.locator('[data-follow]').count(), 0, 'closed once, it stays closed');
    await p7.close();

    R.test('a story gone quiet since the move says so', async () => {});
    const t7b = BASE();
    t7b.silo_today_reads = t7.silo_today_reads.map((r) => Object.assign({}, r, { id: 'old-2' }));
    const p7b = await suite.open('/v2/today.html', t7b, { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await p7b.addInitScript(() => { window.__COST_QUIET__ = true; });
    await p7b.reload();
    await until(p7b, () => !!document.querySelector('[data-head] [data-check]'));
    R.eq(await lead(p7b), 'purchasing.late');
    await until(p7b, () => !!document.querySelector('[data-follow]'));
    R.has(await text(p7b, '[data-follow]'), 'Now: quiet, nothing to raise');
    await p7b.close();

    // ── 8: before the migration ───────────────────────────────────────
    R.test('before the migration there is no read and no error', async () => {});
    const p8 = await suite.open('/v2/today.html', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: ENGINE });
    await p8.addInitScript(() => { window.__READ_MODE__ = 'missing'; });
    await p8.reload();
    await until(p8, () => !!document.querySelector('[data-head] [data-check]'));
    await p8.waitForTimeout(500);
    R.eq(await p8.locator('[data-read]').count(), 0);
    R.eq((await engine(p8)).length, 0);
    await p8.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String((e && e.stack) || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
