/* Action history, and one card for many records, in the real page.
 *
 * Blake signed off the plan on 2026-12-07 ("follow your lead."): one list of
 * everything that ran, undo only where it is honest, and "mark these six POs
 * shipped" as one card with one confirm.
 *
 * What this asserts, because these are the ways the two could mislead:
 *
 *   - the list offers Undo ONLY for a row the database called reversible, and
 *     says in words why not for each of the others. An Undo that cannot put
 *     anything back is worse than no button.
 *   - pressing Undo PROPOSES. Nothing is put back by pressing it: a card
 *     arrives and the ordinary approve path does the rest.
 *   - the default window is the last 30 days, asked of the database, not
 *     filtered in the page over whatever it happened to fetch.
 *   - a batch card shows EVERY record and both of its values before the
 *     press, so a count is never shown without the records behind it.
 *   - a card of six that moved five settles as neither done nor failed, and
 *     names the row that did not move.
 *
 * Mutations (each must fail this suite):
 *   ASK_SILO_HISTORY_MUTATION=undoanyway   Undo is offered whatever the state
 *   ASK_SILO_HISTORY_MUTATION=undoclaims   Undo says it put the records back
 *   ASK_SILO_HISTORY_MUTATION=nolines      the per-record lines are dropped
 *   ASK_SILO_HISTORY_MUTATION=partialdone  a partial outcome reads as done
 *   ASK_SILO_HISTORY_MUTATION=wholehistory the 30-day window is not asked for
 *   ASK_SILO_HISTORY_MUTATION=minefilter   "Only mine" filters nothing
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  undoanyway: ['/silo-chat-workspace.js', "const act = r.undo_state === 'reversible'", 'const act = true'],
  undoclaims: ['/silo-chat-workspace.js', 'content: `Nothing is put back yet. ${data.records}',
    'content: `Put back. ${data.records}'],
  nolines: ['/silo-chat-workspace.js', 'const lines = Array.isArray(r.rows) ? r.rows : [];', 'const lines = [];'],
  partialdone: ['/silo-chat-workspace.js', "if (ok && out?.ok && out?.status === 'partial') {", 'if (false) {'],
  wholehistory: ['/silo-chat-workspace.js',
    "    const since = _histFilter.days\n      ? new Date(Date.now() - _histFilter.days * 86400000).toISOString()\n      : null;",
    '    const since = null;'],
  minefilter: ['/silo-chat-workspace.js', 'if (_histFilter.mine && r.approved_by !== mine) return false;', ''],
};
const MUT = process.env.ASK_SILO_HISTORY_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, [file, from]] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(file) && !source.includes(from)) stale(name, rel);
    }
    return source;
  }
  if (!rel.endsWith(MUTATIONS[MUT][0])) return source;
  const [, from, to] = MUTATIONS[MUT];
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const BATCH = '77777777-7777-4777-8777-777777777771';
const UNDO_CARD = '77777777-7777-4777-8777-77777777777a';

// What silo_action_history() answers. Every value here is one the database
// computes: the page decides none of it, which is the point of the undo_state
// column being a word rather than a flag.
const HISTORY = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    capability: 'set_po_status', noun: 'purchase orders', title: 'Move PO-341 to Sent to Factory',
    status: 'done', kind: 'record_write', what: 'PO-341', via: 'SILO', field: 'status',
    approved_by: 'test-user', approved_at: '2026-12-07T09:42:00Z', settled_at: '2026-12-07T09:42:03Z',
    records: 1, records_changed: 1,
    rows: [{ record: 'PO-341', was: 'Draft', becomes: 'Sent to Factory', now: 'Sent to Factory', status: 'done' }],
    undoes: null, undo_state: 'reversible', undo_records: 1,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    capability: 'call_connected_tool', noun: null, title: 'create_item on Tracker',
    status: 'done', kind: 'tool_call', what: 'create_item', via: 'Tracker', field: null,
    approved_by: 'test-user', approved_at: '2026-12-07T09:31:00Z', settled_at: '2026-12-07T09:31:04Z',
    records: 0, records_changed: 0, rows: [], undoes: null, undo_state: 'outside', undo_records: 0,
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    capability: 'set_po_status', noun: 'purchase orders', title: 'Move PO-338 to Approved',
    status: 'failed', kind: 'record_write', what: 'PO-338', via: 'SILO', field: 'status',
    approved_by: 'someone-else', approved_at: '2026-12-07T08:58:00Z', settled_at: '2026-12-07T08:58:02Z',
    records: 1, records_changed: 0,
    rows: [{ record: 'PO-338', was: 'Draft', becomes: 'Approved', now: 'Draft', status: 'failed' }],
    undoes: null, undo_state: 'nothing', undo_records: 0,
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    capability: 'set_task_stage', noun: 'tasks', title: 'Move Sampling pack to Done',
    status: 'done', kind: 'record_write', what: 'Sampling pack', via: 'SILO', field: 'stage',
    approved_by: 'someone-else', approved_at: '2026-12-07T07:14:00Z', settled_at: '2026-12-07T07:14:01Z',
    records: 1, records_changed: 1,
    rows: [{ record: 'Sampling pack', was: 'In progress', becomes: 'Done', now: 'Shipped', status: 'done' }],
    undoes: null, undo_state: 'changed_since', undo_records: 0,
  },
  {
    id: '55555555-5555-4555-8555-555555555556',
    capability: 'file_invoice_as_payment_request', noun: null, title: 'Filed an invoice as a payment request',
    status: 'done', kind: null, what: 'Invoice 88', via: null, field: null,
    approved_by: 'test-user', approved_at: '2026-12-06T18:00:00Z', settled_at: '2026-12-06T18:00:02Z',
    records: 0, records_changed: 0, rows: [], undoes: null, undo_state: 'local', undo_records: 0,
  },
];

// The batch card the chat raises: one capability, one value, six records.
const BATCH_RECORDS = [
  { record: 'PO 341 · Incotexco', now: 'Sent to Factory' },
  { record: 'PO 342 · Incotexco', now: 'Sent to Factory' },
  { record: 'PO 344 · Hangzhou Tex', now: 'Sent to Factory' },
  { record: 'PO 345 · Hangzhou Tex', now: 'In Production' },
  { record: 'PO 347 · Vista Mills', now: 'In Production' },
  { record: 'PO 349 · Vista Mills', now: 'Sent to Factory' },
];

const r = createReporter('ask-silo-history-batches');

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 1000 }, secureContext: true, transform });

  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      answer: 'Nothing has changed yet. 6 purchase orders are on the card below.',
      proposed_actions: [{
        id: BATCH,
        capability: 'set_po_status',
        kind: 'record_write',
        title: 'Move 6 purchase orders to Shipped',
        what: '6 purchase orders',
        via: 'SILO',
        value: 'Shipped',
        value_label: 'Shipped',
        records: BATCH_RECORDS,
      }],
      queries_run: [],
      route: 'action',
    }),
  }));

  // Five of six move; the sixth is one this person may not change, which the
  // database reported as a row count of zero and the runner as `partial`.
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (!body.action_id) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, waiting: [], blocked: null }) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        status: 'partial',
        action_id: body.action_id,
        outcome: 'partial',
        records: 6,
        changed_records: 5,
        message: '5 of 6 changed. The rest are not yours to change in SILO.',
        per_record: BATCH_RECORDS.map((row, i) => ({ record: row.record, value: 'Shipped', changed: i < 5 })),
      }),
    });
  });

  const page = await suite.open('/v2/silo-chat.html', {
    // The reversing card the database writes, read back by the page.
    silo_action_requests: [{
      id: UNDO_CARD, capability: 'set_po_status', status: 'proposed',
      title: 'Undo: put PO-341 back to Draft',
      detail: { kind: 'record_write', undoes: HISTORY[0].id, record: 'PO-341', field: 'status' },
    }],
    silo_action_request_targets: [{
      action_id: UNDO_CARD, label: 'PO-341', becomes: 'Draft',
      target_id: '55555555-5555-4555-8555-555555555555',
    }],
  }, {
    rpc: {
      silo_actions_enabled: () => true,
      silo_action_history: () => window.__HISTORY__,
      silo_action_undo: (args) => {
        (window.__UNDO_CALLS__ = window.__UNDO_CALLS__ || []).push(args);
        return { action_id: '77777777-7777-4777-8777-77777777777a', records: 1, skipped: 0 };
      },
    },
    ready: () => !!document.getElementById('input'),
  });
  await page.evaluate((rows) => { window.__HISTORY__ = rows; }, HISTORY);

  // ── 1. the way in ──────────────────────────────────────────────────────
  r.ok('History is a header action', await page.$('#btnHistory') !== null);
  r.ok('...shown because this workspace has actions on', await page.$eval('#btnHistory', (el) => el.hidden) === false);
  r.ok('nothing is read before it is opened', await page.evaluate(() => (window.__QUERIES__ || [])
    .every((q) => q.table !== 'rpc:silo_action_history')));

  await page.click('#btnHistory');
  await page.waitForTimeout(500);

  // ── 2. the default window is asked of the database ─────────────────────
  const call = await page.evaluate(() => (window.__QUERIES__ || [])
    .filter((q) => q.table === 'rpc:silo_action_history').pop() || null);
  r.ok('the list is read through the history function', !!call);
  r.ok('...for the last 30 days, by the database', !!call && typeof call.args?.p_since === 'string');
  const days = call && call.args?.p_since
    ? Math.round((Date.now() - new Date(call.args.p_since).getTime()) / 86400000) : null;
  r.test('...which is 30 days back', () => r.eq(days, 30));

  // ── 3. one row per action, and the last column is honest ───────────────
  const rows = await page.$$eval('[data-hist-row]', (els) => els.map((el) => ({
    id: el.dataset.histRow,
    text: el.textContent.replace(/\s+/g, ' ').trim(),
    undo: !!el.querySelector('[data-hist-undo]'),
  })));
  r.test('every action that settled is listed', () => r.eq(rows.length, HISTORY.length));
  const by = (id) => rows.find((row) => row.id === id) || { text: '', undo: false };
  r.ok('the reversible one offers Undo', by(HISTORY[0].id).undo);
  r.ok('...and names the record, with both of its values',
    /PO-341/.test(by(HISTORY[0].id).text) && /Draft/.test(by(HISTORY[0].id).text) && /Sent to Factory/.test(by(HISTORY[0].id).text));
  r.ok('what left SILO offers none', !by(HISTORY[1].id).undo);
  r.ok('...and says so in words', /cannot be undone/i.test(by(HISTORY[1].id).text));
  r.ok('the refused one offers none', !by(HISTORY[2].id).undo);
  r.ok('...and says nothing changed', /nothing changed/i.test(by(HISTORY[2].id).text));
  r.ok('...and is marked refused, not done', /refused/i.test(by(HISTORY[2].id).text));
  r.ok('the one somebody moved since offers none', !by(HISTORY[3].id).undo);
  r.ok('...and says that is why', /changed since/i.test(by(HISTORY[3].id).text));
  r.ok('a device-local draft says nothing in SILO changed', /nothing in SILO changed/i.test(by(HISTORY[4].id).text));

  // ── 4. the filters ─────────────────────────────────────────────────────
  await page.click('[data-hist-toggle="mine"]');
  await page.waitForTimeout(200);
  const mineIds = await page.$$eval('[data-hist-row]', (els) => els.map((el) => el.dataset.histRow));
  r.test('"Only mine" keeps the ones this person approved', () => r.eq(mineIds.length, 3));
  r.ok('...and drops the others', !mineIds.includes(HISTORY[3].id));
  await page.click('[data-hist-clear]');
  await page.waitForTimeout(200);
  await page.click('[data-hist-toggle="failed"]');
  await page.waitForTimeout(200);
  const failedIds = await page.$$eval('[data-hist-row]', (els) => els.map((el) => el.dataset.histRow));
  r.test('"Failed" keeps only what did not fully work', () => r.eq(failedIds.length, 1));
  r.ok('...which is the refused one', failedIds[0] === HISTORY[2].id);
  await page.click('[data-hist-clear]');
  await page.waitForTimeout(200);
  r.ok('a filter for the connected app this workspace used', await page.$('[data-hist-app="Tracker"]') !== null);

  // ── 5. Undo PROPOSES; it does not put anything back ────────────────────
  await page.click(`[data-hist-row="${HISTORY[0].id}"] [data-hist-undo]`);
  await page.waitForTimeout(700);
  const undoCalls = await page.evaluate(() => window.__UNDO_CALLS__ || []);
  r.test('the press asks the database to propose one', () => r.eq(undoCalls.length, 1));
  r.test('...for the action it was pressed on', () => r.eq(undoCalls[0]?.p_action_id, HISTORY[0].id));
  const log = await page.textContent('#log');
  r.ok('and it says nothing is put back yet', /nothing is put back yet/i.test(log));
  const undoCard = await page.$(`[data-action-card="${UNDO_CARD}"]`);
  r.ok('the reversing card is on screen', undoCard !== null);
  const undoText = undoCard ? (await undoCard.textContent()).replace(/\s+/g, ' ') : '';
  r.ok('...carrying the value SILO recorded, not one the page chose', /Draft/.test(undoText));
  r.ok('...and it still has to be approved', await page.$(`[data-action-card="${UNDO_CARD}"] [data-approve]`) !== null);

  // ── 6. a batch card: every record, both values, one press ──────────────
  await page.fill('#input', 'mark POs 341, 342, 344, 345, 347 and 349 as shipped');
  await page.click('#btnSend');
  await page.waitForTimeout(800);
  const batchText = (await page.textContent(`[data-action-card="${BATCH}"]`)).replace(/\s+/g, ' ');
  r.ok('the card says how many it moves', /6 purchase orders/.test(batchText));
  const lines = await page.$$eval(`[data-action-card="${BATCH}"] .ac-records li`, (els) => els.length);
  r.test('one line per record, with none hidden behind the count', () => r.eq(lines, 6));
  r.ok('each line says what the record holds and what it becomes',
    /PO 345 · Hangzhou Tex In Production → Shipped/.test(batchText));
  const presses = await page.$$eval(`[data-action-card="${BATCH}"] [data-approve]`, (els) => els.length);
  r.test('one press, not six', () => r.eq(presses, 1));

  // ── 7. five of six is its own outcome ──────────────────────────────────
  await page.click(`[data-action-card="${BATCH}"] [data-approve]`);
  await page.waitForTimeout(800);
  const settled = (await page.textContent(`[data-action-card="${BATCH}"]`)).replace(/\s+/g, ' ');
  r.ok('the settled card says five of six', /5 of 6/.test(settled));
  r.ok('...and names the row that did not move', /not changed\s*PO 349 · Vista Mills/.test(settled));
  r.ok('...and does not call the other five unchanged', (settled.match(/not changed/g) || []).length === 1);
  const classes = await page.$eval(`[data-action-card="${BATCH}"]`, (el) => el.className);
  r.ok('...and reads as neither done nor failed', /ac-action--partial/.test(classes));
  r.ok('...so it is not painted done', !/ac-action--done/.test(classes));

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
