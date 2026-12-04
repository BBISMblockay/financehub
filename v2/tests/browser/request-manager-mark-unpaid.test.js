/* Request Manager: the drawer can take a request back out of paid.
 *
 * Runs the real page against fixtures: the button only exists on a paid
 * request, the confirm must be accepted, and the write that goes out clears
 * every marker that said the bill was paid. */
'use strict';
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');

(async () => {
  const suite = await startSuite({ secureContext: true });
  let passed = 0;
  const check = async (name, fn) => { await fn(); console.log(`  PASS ${name}`); passed++; };

  const paidRow = {
    id: 'request-paid', effective_vendor_name: 'Northline Supply',
    request_type: 'invoice_vendor_payment', workflow_status: 'paid', priority: 'normal',
    completed: true, date_completed: '2026-12-04', amount_due: 55708.64,
    submitted_at: '2026-09-25T12:00:00Z', due_date: '2026-10-07', invoice_number: 'INV-2239',
    internal_po_number: 'PO-1', requester_email: 'requester@example.test', assigned_to: null,
    paid_notification_sent_at: '2026-12-04T18:26:33Z',
  };
  const openRow = {
    id: 'request-open', effective_vendor_name: 'Harbor Freight',
    request_type: 'invoice_vendor_payment', workflow_status: 'approved', priority: 'normal',
    completed: false, amount_due: 1200, submitted_at: '2026-09-25T12:00:00Z',
    due_date: '2026-10-07', invoice_number: 'INV-7', requester_email: 'requester@example.test',
    assigned_to: null,
  };
  const rows = [paidRow, openRow];
  const fixture = {
    profiles: [{ id: 'test-user', name: 'Test Owner', email: 'owner@example.test', role: 'owner', department: 'exec', is_active: true }],
    payment_requests_v: rows,
    payment_requests: rows,
    payment_request_files: [],
    payment_request_activity_v: [
      { id: 'activity-1', payment_request_id: 'request-paid', activity_type: 'status_changed',
        field_name: 'workflow_status', old_value: 'processing', new_value: 'paid',
        created_at: '2026-12-04T18:26:28Z' },
    ],
  };

  try {
    const page = await suite.open('/v2/request_manager.html', fixture, {
      ready: () => /\d/.test(document.getElementById('rowCount')?.textContent || ''),
    });
    const errors = []; page.on('pageerror', e => errors.push(e.message));

    await check('an open request offers Mark paid and not its undo', async () => {
      await page.getByRole('button', { name: 'Review Harbor Freight', exact: true }).click();
      assert.equal(await page.locator('#markPaidBtn').isVisible(), true);
      assert.equal(await page.locator('#markUnpaidBtn').isVisible(), false);
    });

    await check('a paid request offers Mark unpaid in its place', async () => {
      await page.locator('.rm-queue-more summary').click();
      await page.locator('.queue-card[data-queue="paid"]').click();
      await page.getByRole('button', { name: 'Review Northline Supply', exact: true }).click();
      assert.equal(await page.locator('#markUnpaidBtn').isVisible(), true);
      assert.equal(await page.locator('#markPaidBtn').isVisible(), false);
    });

    await check('dismissing the confirm writes nothing', async () => {
      await page.evaluate(() => { window.__QUERIES__.length = 0; });
      page.once('dialog', d => d.dismiss());
      await page.locator('#markUnpaidBtn').click();
      const writes = await page.evaluate(() => window.__QUERIES__.filter(q => q._op === 'update'));
      assert.equal(writes.length, 0);
    });

    let patch;
    await check('confirming clears the paid markers and restores the prior status', async () => {
      await page.evaluate(() => { window.__QUERIES__.length = 0; });
      const messages = [];
      page.once('dialog', d => { messages.push(d.message()); d.accept(); });
      await page.locator('#markUnpaidBtn').click();
      await page.waitForFunction(() => window.__QUERIES__.some(q => q._op === 'update' && q.table === 'payment_requests'));
      assert.match(messages[0], /not paid/i);
      assert.match(messages[0], /processing/,
        'the confirm names the status the request goes back to');
      patch = await page.evaluate(() =>
        window.__QUERIES__.find(q => q._op === 'update' && q.table === 'payment_requests').patch);
      assert.equal(patch.workflow_status, 'processing');
      assert.equal(patch.completed, false);
      assert.equal(patch.date_completed, null);
      assert.equal(patch.paid_notification_sent_at, null);
      assert.equal(patch.paid_notification_sent_by, null);
    });

    await check('the write is conditional on the request still being paid', async () => {
      const filters = await page.evaluate(() =>
        window.__QUERIES__.find(q => q._op === 'update' && q.table === 'payment_requests').filters
          .map(f => [f.op, f.col, f.val]));
      assert.deepEqual(filters, [['eq', 'id', 'request-paid'], ['eq', 'workflow_status', 'paid']],
        'a row another tab has moved on must match nothing rather than be overwritten');
    });

    await check('the revert is written to the activity trail', async () => {
      await page.waitForFunction(() => window.__QUERIES__.some(q =>
        q._op === 'insert' && q.table === 'payment_request_activity'));
      const logged = await page.evaluate(() => window.__QUERIES__
        .filter(q => q._op === 'insert' && q.table === 'payment_request_activity')
        .map(q => q.rows));
      const types = logged.map(r => r.activity_type);
      assert.ok(types.includes('status_changed'), 'the status change must be recorded');
      assert.ok(types.includes('completed_changed'), 'reopening must be recorded');
      const status = logged.find(r => r.activity_type === 'status_changed');
      assert.equal(status.old_value, 'paid');
      assert.equal(status.new_value, 'processing');
    });

    await check('no page errors', async () => {
      assert.deepEqual(errors, []);
    });

    console.log(`  request-manager-mark-unpaid: ${passed}/7 passed`);
  } finally {
    await suite.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
