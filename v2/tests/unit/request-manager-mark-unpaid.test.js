/* Request Manager: "Mark unpaid" puts a request back where it was.
 *
 * Why this exists. Until 2026-12-04 a request marked paid by mistake could only
 * be put right in the database -- four Baseballism bills needed exactly that
 * when the payments were pulled back out of Melio. The drawer now has the
 * action, and these are the parts of it a pattern can check: the prior status
 * it restores, and the fields the write must clear so the row does not keep
 * claiming it was paid.
 *
 * priorStatusBeforePaid is lifted out of the HTML and run here, the way
 * request-manager-completion-sync.test.js runs syncCompletionFields. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createReporter } = require('../lib/assert');
const { REPO_ROOT } = require('../lib/load');

const r = createReporter('request-manager-mark-unpaid');
const html = fs.readFileSync(path.join(REPO_ROOT, 'v2', 'request_manager.html'), 'utf8');

const grab = (startMarker, endMarker) => {
  const i = html.indexOf(startMarker);
  if (i < 0) throw new Error(`${startMarker} not found in v2/request_manager.html`);
  const j = html.indexOf(endMarker, i);
  if (j <= i) throw new Error(`${endMarker} not found after ${startMarker}`);
  return html.slice(i, j);
};

const openStatuses = grab('const OPEN_STATUSES =', '\n');
const helpers = grab('    function statusText(status) {', '    async function markUnpaid() {');

const ctx = { module: {}, state: { activityRows: [] } };
vm.createContext(ctx);
vm.runInContext(
  `${openStatuses}\n${helpers}\nmodule.exports = { statusText, priorStatusBeforePaid, OPEN_STATUSES };`,
  ctx
);
const { statusText, priorStatusBeforePaid, OPEN_STATUSES } = ctx.module.exports;

const statusChange = (requestId, oldValue, createdAt) => ({
  payment_request_id: requestId,
  activity_type: 'status_changed',
  field_name: 'workflow_status',
  old_value: oldValue,
  new_value: 'paid',
  created_at: createdAt
});

// ── 1. The status the request actually came from is the one restored ───────
r.test('restores the status the request held before it was marked paid', () => {
  for (const status of OPEN_STATUSES) {
    ctx.state.activityRows = [statusChange('a', status, '2026-12-04T18:00:00Z')];
    r.eq(priorStatusBeforePaid('a'), status, `${status} must be restored`);
  }
});

r.test('reads the most recent trip to paid, not the first', () => {
  ctx.state.activityRows = [
    statusChange('a', 'processing', '2026-12-04T18:00:00Z'),
    statusChange('a', 'new', '2026-10-01T09:00:00Z')
  ];
  r.eq(priorStatusBeforePaid('a'), 'processing');

  // Order in the array must not decide it; the timestamp does.
  ctx.state.activityRows.reverse();
  r.eq(priorStatusBeforePaid('a'), 'processing');
});

r.test('reads only this request’s own history', () => {
  ctx.state.activityRows = [statusChange('other', 'processing', '2026-12-04T18:00:00Z')];
  r.eq(priorStatusBeforePaid('a'), 'approved', 'another request’s history must not leak in');
});

// ── 2. A terminal status cannot stand on an open request ───────────────────
// The database trigger payment_request_sync_completion enforces the same rule,
// so restoring one would be silently rewritten anyway.
r.test('never restores a terminal status, and falls back to approved', () => {
  for (const status of ['paid', 'rejected', 'cancelled', '', 'nonsense']) {
    ctx.state.activityRows = [statusChange('a', status, '2026-12-04T18:00:00Z')];
    r.eq(priorStatusBeforePaid('a'), 'approved', `${status || 'empty'} must fall back`);
  }
});

r.test('falls back to approved when the request has no status history', () => {
  ctx.state.activityRows = [];
  r.eq(priorStatusBeforePaid('a'), 'approved');
  ctx.state.activityRows = [{ payment_request_id: 'a', activity_type: 'file_uploaded' }];
  r.eq(priorStatusBeforePaid('a'), 'approved');
});

r.test('statusText reads as words in the confirm prompt', () => {
  r.eq(statusText('in_review'), 'in review');
  r.eq(statusText(''), 'open');
  r.eq(statusText(null), 'open');
});

// ── 3. The write clears every paid marker, and logs what it did ────────────
r.test('the write clears completion and the paid notification stamps', () => {
  const src = grab('    async function markUnpaid() {', '    async function saveRow(');
  r.has(src, 'completed: false');
  r.has(src, 'date_completed: null');
  r.has(src, 'paid_notification_sent_at: null',
    'a cleared stamp is what lets the real payment notify the requester again');
  r.has(src, 'paid_notification_sent_by: null');
  r.has(src, 'workflow_status: priorStatus');
  r.has(src, 'updatePaymentRequestOrThrow(row.id, payload, { expect })',
    'the same RLS-gated write path as mark paid, and only on the row it read');
  r.has(src, '{ workflow_status: "paid", updated_at: row.updated_at }',
    'the row version is what rejects a paid -> unpaid -> paid interleaving');
  r.has(src, 'row.updated_at\n          ? ', 'a row with no updated_at must still be reversible');
  r.has(src, 'window.confirm(', 'reverting a payment must be confirmed');
  r.has(src, 'activityType: "status_changed"');
  r.has(src, 'activityType: "completed_changed"');
  r.not(src, 'notifyRequester(', 'marking unpaid must not email the requester');
});

// ── 4. The action is offered on paid requests only ─────────────────────────
r.test('the drawer shows mark unpaid only while the request is paid', () => {
  const src = grab('    function renderPaidActions(row) {', '    function renderNotifyRequesterRow(');
  r.has(src, 'row?.workflow_status === "paid"');
  r.has(src, 'els.markPaidBtn.hidden = isPaid');
  r.has(src, 'els.markUnpaidBtn.hidden = !isPaid');
  r.has(html, 'renderPaidActions(row);', 'opening the drawer must set the pair');
  r.has(html, 'els.markUnpaidBtn.addEventListener("click", () => markUnpaid());');
  r.has(html, 'id="markUnpaidBtn"');
});

// ── 5. The write refuses a row another tab has already moved on ───────────
// The reversal is sent as "update this row WHILE it is still paid", so a
// second tab that has already changed the request matches nothing and is not
// overwritten. Run against a stub client that records what PostgREST is sent.
const writeCtx = { module: {}, supabaseClient: null };
vm.createContext(writeCtx);
vm.runInContext(
  grab('    async function updatePaymentRequestOrThrow(id, payload', '    function statusText(') +
  '\nmodule.exports = { updatePaymentRequestOrThrow };',
  writeCtx
);
const { updatePaymentRequestOrThrow } = writeCtx.module.exports;

const stubClient = (matched) => {
  const seen = { filters: [], patch: null, table: null };
  const chain = {
    eq: (col, val) => { seen.filters.push([col, val]); return chain; },
    select: () => chain,
    maybeSingle: async () => ({ data: matched ? { id: 'request-paid' } : null, error: null }),
  };
  writeCtx.supabaseClient = {
    from: (table) => ({ update: (patch) => { seen.table = table; seen.patch = patch; return chain; } }),
  };
  return seen;
};

(async () => {
  const sent = stubClient(true);
  await updatePaymentRequestOrThrow('request-paid', { completed: false }, { expect: { workflow_status: 'paid' } });
  r.ok('the reversal filters on the id AND the status it expects',
    JSON.stringify(sent.filters) === JSON.stringify([['id', 'request-paid'], ['workflow_status', 'paid']]),
    `sent ${JSON.stringify(sent.filters)}`);

  stubClient(false);
  let message = '';
  try {
    await updatePaymentRequestOrThrow('request-paid', { completed: false }, { expect: { workflow_status: 'paid' } });
  } catch (err) { message = err.message; }
  r.ok('a row that no longer matches is reported as a conflict, not as a write',
    /changed in another tab/i.test(message) && /Nothing was written/i.test(message), `got "${message}"`);

  const plain = stubClient(false);
  message = '';
  try { await updatePaymentRequestOrThrow('request-paid', { completed: false }); } catch (err) { message = err.message; }
  r.ok('without an expectation the existing RLS message is unchanged',
    /RLS\/auth blocked/.test(message), `got "${message}"`);
  r.ok('an unconditional write still filters on the id alone',
    JSON.stringify(plain.filters) === JSON.stringify([['id', 'request-paid']]),
    `sent ${JSON.stringify(plain.filters)}`);

  const out = r.summary();
  if (out.fail) process.exitCode = 1;
})();
