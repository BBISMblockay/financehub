/* /v2/today.html — a part of a picture opens its records IN PLACE, and the
 * records can carry one batch action whose receipt is read back.
 *
 * Blake, 2026-12-15: "bring the work into Today, not the whole v2 page… tap
 * the Dec 16 bar -> show the bills behind that bar in place… prepare the
 * eligible batch, review the exact bills and total, then show the receipt
 * after explicit approval and verified execution"; "forward to melio would
 * make sense"; "iframe veto". Mockup:
 * https://claude.ai/artifact/AzeA5WcDxXjhoUxBb1g72N
 *
 * What this suite holds:
 *   1. a check that declares a drill makes each bar a press; nothing else is
 *   2. the drill runs as the reader with {{company}} and the pressed value as
 *      a quoted literal (a quote in it doubled)
 *   3. its records show in the work panel with their status, and the status
 *      chips narrow the same list
 *   4. what to do is asked: every action this reader may run, with how many
 *      rows it can take ("Approve for payment", "Forward to Melio")
 *   5. choosing one shows ONLY the rows it can take, the exact count and
 *      total, and calls nothing; a second press runs one call a record
 *   6. the receipt counts a record done only when the drill READ BACK shows
 *      that action's own status: a failed call says why, an ok reply that did
 *      not land is not done
 *   7. approving moves only an open bill, and logs it like Request Manager
 *   8. a reader the drill offers no action gets no press
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-drill');

const MUTATIONS = {
  // A bill with no amount shown as $0.00.
  nullzero: ['/today-canvas.js', "function amt(v) { return v === null || v === undefined || v === '' ? null : num(v); }", 'function amt(v) { return num(v); }'],
  // A pressed value pasted into the drill without its quote doubled.
  keyraw: ['/today-canvas.js', `function keyLit(v) { return "'" + String(v).slice(0, 200).split("'").join("''") + "'"; }`,
    `function keyLit(v) { return "'" + String(v).slice(0, 200) + "'"; }`],
  // The drill run without the company filled in.
  drillnoco: ['/today-canvas.js', "var q = fill(dr.drill_query).split('{{key}}')", "var q = String(dr.drill_query).split('{{key}}')"],
  // The receipt trusts the call's reply instead of reading the records back.
  trustreply: ['/today-canvas.js', "      if (r && String(r.status) === String(act.done) && !errors[id]) { ok++; okSum += num(r.amount) || 0; }",
    "      if (!errors[id]) { ok++; okSum += num(r && r.amount) || 0; }"],
  // A row the action cannot take offered in its batch.
  ineligible: ['/today-canvas.js', "        if (canDo(r, choose)) {\n          var cb = el('input');", "        if (true) {\n          var cb = el('input');"],
  // Choosing an action sends at once, with no review step.
  noreview: ['/today-canvas.js', "          d.action = x.action; d.phase = 'batch'; d.sel = {};", "          runBatch(d, x, rows.filter(function (r) { return canDo(r, x.action); })); return;"],
  // An action offered that the drill did not give this reader.
  nogate: ['/today-canvas.js', "    var b = rows.length && Array.isArray(rows[0].batch) ? rows[0].batch : [];",
    "    var b = [{ action: 'approve_for_payment', label: 'Approve for payment', done: 'approved' }];"],
  // The batch starts with every eligible row ticked, past the cap.
  capdrop: ['/today-canvas.js', "          rows.filter(function (r) { return canDo(r, x.action); }).slice(0, BATCH_CAP)\n", "          rows.filter(function (r) { return canDo(r, x.action); })\n"],
  // The cap not held when ticking.
  capopen: ['/today-canvas.js', "          if (!cb.checked && Object.keys(d.sel).filter(function (k) { return d.sel[k]; }).length >= BATCH_CAP) cb.disabled = true;", ""],
  // The forward sent without its claim (two presses could email twice).
  noonce: ['/today-canvas.js', "{ payment_request_id: id, once: true }", "{ payment_request_id: id }"],
  // Approve as two writes, not the one all-or-nothing call.
  tworites: ['/today-canvas.js', "      var r = await S.db.rpc('silo_today_approve_payment_request', { p_id: id });",
    "      var r = await S.db.from('payment_requests').update({ workflow_status: 'approved' }).eq('id', id).select('id');"],
  // Bars drawn but not pressable.
  nopress: ['/today-canvas.js', "      if (pic) { ev.appendChild(pic); wireDrill(entry, pic); }", "      if (pic) { ev.appendChild(pic); }"],
  // The function's own reason lost: only the client's generic message shown.
  nowhy: ['/today-canvas.js', "if (!r.ok) throw new Error(String((r.out && r.out.error) || 'Forward failed (' + r.status + ')'));", "if (!r.ok) throw new Error('Forward failed (' + r.status + ')');"],
};
const MUT = process.env.TODAY_DRILL_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(spec[0]) && !source.includes(spec[1])) stale(name, rel);
    }
    return source;
  }
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };

const TABLES = {
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [
    { check_key: 'money.bills_due', area_key: 'ap', title: 'Bills falling due', slot: 50, origin: 'shipped', active: true,
      query: `select 'BILLDAYS' as m from t where company_entity_id = {{company}}`,
      drill_by: 'day', drill_query: `select 'DRILL' as m, {{key}} as k from t where company_entity_id = {{company}}` },
  ],
  silo_board_areas: [{ area_key: 'ap', label: 'Money owed', slot: 110, open_href: '/v2/request_manager.html', active: true }],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
};

// Serialised into the page: closes over nothing.
const ANSWERS = (args) => {
  const s = String((args && args.query) || '');
  if (s.includes('BILLDAYS')) {
    const days = ['2026-12-15', '2026-12-16', "2026-12-17'x", '2026-12-18'];
    return days.map((d, i) => ({ headline: '$300,000 of bills fall due in the next two weeks.', stake_usd: 300000,
      stake_label: '$300,000 in 14 days', forecast: null, as_of: new Date().toISOString(), records: [], watch: 'w',
      open_href: '/v2/request_manager.html', day: d, amount: [50000, 94256, 30000, 12000][i] }));
  }
  if (s.includes('DRILL')) {
    const qs = window.__QUERIES__ || [];
    const sent = (window.__EDGE_CALLS__ || []).map((c) => c.body && c.body.payment_request_id);
    const approvedIds = qs.filter((x) => x.table === 'rpc:silo_today_approve_payment_request').map((x) => x.args && x.args.p_id);
    // b4's approval and its forward never land; b3's forward fails.
    const fwd = (id) => id === 'b1' || (sent.indexOf(id) >= 0 && id !== 'b4' && id !== 'b3');
    const appr = (id) => id === 'b1' || (approvedIds.indexOf(id) >= 0 && id !== 'b4');
    const reader = !s.includes("'2026-12-18'");
    const batch = reader ? [{ action: 'approve_for_payment', label: 'Approve for payment', done: 'approved' },
      { action: 'forward_to_bill_pay', label: 'Forward to Melio', done: 'forwarded' }] : [];
    const row = (id, inv, amt) => ({
      record_id: id, label: 'MTAR LLC', detail: inv, day: '2026-12-16', amount: amt,
      status: fwd(id) ? 'forwarded' : appr(id) ? 'approved' : 'not confirmed',
      status_tone: fwd(id) || appr(id) ? 'ok' : 'un', status_at: fwd(id) ? '2026-12-15T05:00:00Z' : null,
      can: amt === null ? [] : [].concat(appr(id) ? [] : ['approve_for_payment'], fwd(id) ? [] : ['forward_to_bill_pay']),
      batch: batch, noun: 'bills', noun_one: 'bill' });
    if (s.includes("'2026-12-15'")) {
      return Array.from({ length: 27 }, (_, i) => row('m' + i, 'M-' + i, 100 + i));
    }
    return [row('b1', '19523700', 1000), row('b2', '19523709', 39684.32),
      row('b3', '19523744', 22902.39), row('b4', '19523742', 21923.79), row('b5', '19523748', null)];
  }
  return [];
};

const RPC = { chat_run_readonly_query: ANSWERS, silo_today_approve_payment_request: () => 'approved' };

const EDGE = {
  'payment-request-forward-melio': [
    { body: { ok: true, provider: 'Melio' } },
    { status: 400, body: { error: 'No submitted document on this request to forward' } },
    { body: { ok: true, provider: 'Melio' } },
  ],
};

const READY = () => {
  const c = document.querySelector('[data-clock]');
  return !!c && /^Read /.test(c.textContent) && !document.querySelector('.tc-live--busy');
};
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);
const drillQs = (page) => page.evaluate(() => (window.__QUERIES__ || [])
  .filter((x) => x.table === 'rpc:chat_run_readonly_query' && String(x.args.query).includes('DRILL')).map((x) => x.args.query));
const calls = (page) => page.evaluate(() => (window.__EDGE_CALLS__ || []).map((c) => c.body && c.body.payment_request_id));
// TODAY_DRILL_SHOTS=<dir> also writes the states a person sees (no assertion rides on it).
const shot = async (page, name) => { if (process.env.TODAY_DRILL_SHOTS) await page.screenshot({ path: require('path').join(process.env.TODAY_DRILL_SHOTS, `drill-${name}.png`) }); };
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 4000 });

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform });
  try {
    const page = await suite.open('/v2/today.html', TABLES,
      { cachedCompany: CO, ready: READY, rpc: RPC, edge: EDGE });
    await until(page, () => !!document.querySelector('[data-head] svg.tc-viz'));

    R.test('a check that declares a drill makes each bar a press', async () => {});
    R.eq(await page.locator('[data-head] svg.tc-viz rect.tc-part').count(), 4, 'one press a bar');
    R.eq((await drillQs(page)).length, 0, 'nothing drilled before a press');

    R.test('the drill runs as the reader, the pressed value quoted', async () => {});
    await press(page, '[data-head] rect.tc-part[data-part="2026-12-16"]');
    await until(page, () => !!document.querySelector('[data-drill="2026-12-16"] table'));
    let qs = await drillQs(page);
    R.eq(qs.length, 1, 'one read for the part');
    R.ok('its company filled in, its key a literal', qs[0].includes(`'${CO.id}'::uuid`) && qs[0].includes("'2026-12-16' as k")
      && !qs[0].includes('{{'), qs[0]);
    R.has(await text(page, '[data-drill] .tc-ctx'), 'Money owed · Wed, Dec 16');
    R.eq(await page.$eval('[data-drill] .tc-headline', (e) => e.firstChild.textContent), '5 bills, $85,510.50, Wed, Dec 16, all MTAR LLC.', 'the day, its count and exact total');
    R.eq(await page.locator('[data-drill] tbody tr').count(), 5, 'every record of that day, in place');
    R.eq(await page.locator('iframe').count(), 0, 'no page is framed in');
    R.has(await text(page, '[data-drill] tr[data-record="b5"]'), 'no amount', 'a bill with no amount is never $0.00');
    R.has(await text(page, '[data-drill] .tc-trade'), '1 with no amount, not in the total.', 'and the total says what it leaves out');
    await shot(page, 'list');

    R.test('the status chips narrow the same list', async () => {});
    R.eq(await text(page, '[data-filter="forwarded"]'), 'forwarded · 1');
    R.eq(await text(page, '[data-filter="not confirmed"]'), 'not confirmed · 4', 'not confirmed, never "unpaid"');
    await press(page, '[data-filter="not confirmed"]');
    await until(page, () => document.querySelectorAll('[data-drill] tbody tr').length === 4);
    R.ok('narrowed to four', true);
    await press(page, '[data-filter="not confirmed"]');
    await until(page, () => document.querySelectorAll('[data-drill] tbody tr').length === 5);

    R.test('what to do is asked: each action, with how many it can take', async () => {});
    R.eq(await text(page, '[data-drill] [data-batch="approve_for_payment"]'), 'Approve for payment · 3↵', 'the first is the press');
    R.eq(await text(page, '[data-drill] [data-batch="forward_to_bill_pay"]'), 'Forward to Melio · 3', 'the other sits beside it');

    R.test('approving shows only the bills it can take, and changes nothing yet', async () => {});
    await press(page, '[data-drill] [data-batch="approve_for_payment"]');
    await until(page, () => /Approve for payment: 3 of 5/.test((document.querySelector('[data-drill] .tc-headline') || {}).textContent || ''));
    R.eq(await page.locator('[data-drill] tbody input[type=checkbox]').count(), 3, 'an approved bill and one with no amount cannot be picked');
    R.has(await text(page, '[data-drill] [data-primary]'), 'Approve for payment · 3 · $84,510.50');
    const writes = () => page.evaluate(() => (window.__QUERIES__ || []).filter((x) => x._op === 'update' || x._op === 'insert')
      .map((x) => x._op + ':' + x.table));
    R.eq((await writes()).length, 0, 'a review step, not a write');
    await shot(page, 'review');
    await press(page, '[data-drill] tr[data-record="b2"] input');
    await until(page, () => /· 2 ·/.test(document.querySelector('[data-drill] [data-primary]').textContent));
    R.has(await text(page, '[data-drill] [data-primary]'), '· 2 · $44,826.18', 'untick one: the count and total follow');
    await press(page, '[data-drill] tr[data-record="b2"] input');
    await until(page, () => /· 3 ·/.test(document.querySelector('[data-drill] [data-primary]').textContent));

    R.test('approve: one write a bill, only from an open state, logged, then read back', async () => {});
    await press(page, '[data-drill] [data-primary]');
    await until(page, () => /done/.test((document.querySelector('[data-drill] .tc-headline') || {}).textContent || ''));
    const ups = await page.evaluate(() => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:silo_today_approve_payment_request')
      .map((x) => x.args && x.args.p_id));
    R.eq(ups.join(','), 'b2,b3,b4', 'exactly the picked bills, one all-or-nothing call each');
    R.eq((await writes()).length, 0, 'no direct write: the move and its log commit together in the database');
    R.has(await text(page, '[data-drill] .tc-headline'), 'Approve for payment: 2 of 3 done, $62,586.71.', 'only what came back approved counts');
    R.has(await text(page, '[data-drill] tr[data-record="b4"]'), 'not done: not approved when read back');
    R.eq((await calls(page)).length, 0, 'approving forwards nothing');
    await shot(page, 'receipt');

    R.test('forward: one call a bill, then the receipt is read back', async () => {});
    await press(page, '[data-drill] .tc-row .tc-gh');
    await until(page, () => !!document.querySelector('[data-drill] [data-batch="forward_to_bill_pay"]'));
    R.eq(await text(page, '[data-drill] [data-batch="approve_for_payment"]'), 'Approve for payment · 1↵', 'what is left to approve');
    await press(page, '[data-drill] [data-batch="forward_to_bill_pay"]');
    await until(page, () => /Forward to Melio: 3 of 5/.test((document.querySelector('[data-drill] .tc-headline') || {}).textContent || ''));
    R.eq((await calls(page)).length, 0, 'nothing sent before the second press');
    await press(page, '[data-drill] [data-primary]');
    await until(page, () => /done/.test((document.querySelector('[data-drill] .tc-headline') || {}).textContent || ''));
    R.eq(JSON.stringify(await calls(page)), '["b2","b3","b4"]', 'exactly the picked bills, one call each');
    R.ok('each forward asks the function to claim it first', await page.evaluate(() => (window.__EDGE_CALLS__ || []).every((c) => c.body && c.body.once === true)));
    R.has(await text(page, '[data-drill] .tc-headline'), 'Forward to Melio: 1 of 3 done, $39,684.32.', 'only what came back stamped counts');
    R.has(await text(page, '[data-drill] tr[data-record="b3"]'), 'not done: No submitted document on this request to forward', 'a failed call says why');
    R.has(await text(page, '[data-drill] tr[data-record="b4"]'), 'not done: not forwarded when read back', 'an ok reply that did not land is not done');

    R.test('no batch action, no batch press', async () => {});
    await press(page, '[data-drill] .tc-row .tc-gh');
    await until(page, () => !!document.querySelector('[data-drill] [data-filter]') && !/done/.test(document.querySelector('[data-drill] .tc-headline').textContent));
    await press(page, '[data-drill] [data-drill-back]');
    await until(page, () => !document.querySelector('[data-drill]') && !!document.querySelector('[data-head] rect.tc-part'));
    await press(page, '[data-head] rect.tc-part[data-part="2026-12-18"]');
    await until(page, () => !!document.querySelector('[data-drill="2026-12-18"] table'));
    R.eq(await page.locator('[data-drill] [data-batch]').count(), 0, 'a reader who may not act is offered nothing to press');

    R.test('a batch holds 25 at a time: what is ticked is what is sent', async () => {});
    await press(page, '[data-drill] [data-drill-back]');
    await until(page, () => !document.querySelector('[data-drill]') && !!document.querySelector('[data-head] rect.tc-part'));
    await press(page, '[data-head] rect.tc-part[data-part="2026-12-15"]');
    await until(page, () => document.querySelectorAll('[data-drill="2026-12-15"] tbody tr').length === 27);
    await press(page, '[data-drill] [data-batch="approve_for_payment"]');
    await until(page, () => !!document.querySelector('[data-drill] [data-primary]'));
    R.eq(await page.locator('[data-drill] tbody input:checked').count(), 25, 'the first 25 ticked');
    R.eq(await page.locator('[data-drill] tbody input:not(:checked):disabled').count(), 2, 'the rest shown unticked and waiting, never ticked-but-dropped');
    R.has(await text(page, '[data-drill] [data-primary]'), '· 25 ·');
    R.has(await text(page, '[data-drill] .tc-trade'), '25 at a time');
    await press(page, '[data-drill] tr[data-record="m0"] input');
    await until(page, () => document.querySelectorAll('[data-drill] tbody input:disabled').length === 0);
    R.ok('untick one, and one waiting row can be ticked', true);
    await press(page, '[data-drill] tr[data-record="m26"] input');
    await until(page, () => / · 25 · /.test(document.querySelector('[data-drill] [data-primary]').textContent));
    const before = await page.evaluate(() => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:silo_today_approve_payment_request').length);
    await press(page, '[data-drill] [data-primary]');
    await until(page, () => /done/.test((document.querySelector('[data-drill] .tc-headline') || {}).textContent || ''));
    const sentIds = await page.evaluate((n) => (window.__QUERIES__ || []).filter((x) => x.table === 'rpc:silo_today_approve_payment_request').slice(n).map((x) => x.args.p_id), before);
    R.eq(sentIds.length, 25, 'exactly the 25 ticked');
    R.ok('the ticked late row sent, the unticked first row not', sentIds.includes('m26') && !sentIds.includes('m0'), sentIds.join(','));
    await press(page, '[data-drill] .tc-row .tc-gh');
    await until(page, () => !!document.querySelector('[data-drill] [data-drill-back]'));

    R.test('a quote in a pressed value is doubled', async () => {});
    await press(page, '[data-drill] [data-drill-back]');
    await until(page, () => !document.querySelector('[data-drill]') && !!document.querySelector('[data-head] rect.tc-part'));
    await page.evaluate(() => document.querySelector('[data-head] rect.tc-part[data-i="2"]').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await until(page, () => (window.__QUERIES__ || []).filter((x) => String(x.args && x.args.query).includes('DRILL')).length >= 4);
    qs = await drillQs(page);
    R.ok("the value stays one literal", qs[qs.length - 1].includes("'2026-12-17''x' as k"), qs[qs.length - 1]);
    await page.close();
  } catch (err) {
    R.ok('suite ran without throwing', false, err && err.stack);
  } finally {
    await suite.close();
  }
  const out = R.summary();
  process.exit(out.fail ? 1 : 0);
})();
