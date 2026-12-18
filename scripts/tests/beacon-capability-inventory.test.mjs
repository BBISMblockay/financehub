import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const doc = JSON.parse(readFileSync(new URL('../../docs/ops/beacon-capability-inventory.json', import.meta.url), 'utf8'));
const mcp = readFileSync(new URL('../../supabase/functions/mcp/handler.mjs', import.meta.url), 'utf8');
const shippedTools = new Set(Array.from(mcp.matchAll(/^\s+name:\s*'([^']+)'/gm), hit => hit[1]));
const rows = new Map(doc.operations.map(row => [row.id, row]));
const tally = field => Object.fromEntries(
  Object.entries(doc.operations.reduce((counts, row) => {
    counts[row[field]] = (counts[row[field]] || 0) + 1;
    return counts;
  }, {})).sort()
);

test('action IDs, baseline reconciliation and per-surface totals agree', () => {
  assert.equal(rows.size, doc.operations.length);
  assert.equal(doc.counts.canonical, rows.size);
  assert.equal(doc.counts.baseline_covered, doc.baseline.original_row_count);
  assert.deepEqual([...new Set(doc.operations.map(row => row.baseline_row))].sort((a, b) => a-b),
    Array.from({ length: doc.baseline.original_row_count }, (_, i) => i+1));
  for (const [counter, field] of Object.entries({
    beacon:'beacon_status', native:'native_status', silo_mcp:'silo_mcp_status',
    saved_schedule:'saved_schedule_status', standing_background:'standing_background_status', proof:'proof_level',
  })) assert.deepEqual(doc.counts[counter], tally(field));
});

test('actual MCP names, isolated proof plans, and live claims have evidence', () => {
  for (const row of rows.values()) {
    assert.match(row.safe_proof_test, /Test Company|Mock|fixture|Stripe test mode/i, row.id);
    for (const tool of row.silo_mcp_tools) assert.ok(shippedTools.has(tool), tool);
    if (row.proof_level === 'live_test_company_verified') assert.ok(row.proof_reference, row.id);
    if (row.beacon_status === 'draft_pr_not_deployed') assert.equal(row.proof_level, 'draft_code_only');
  }
});

test('money, save and send, and recurring credentials stay separate', () => {
  assert.equal(rows.get('ap_submit_payment_request').proof_level, 'live_test_company_verified');
  assert.equal(rows.get('purchasing_save_po_draft').beacon_status, 'draft_pr_not_deployed');
  assert.equal(rows.get('ar_create_invoice').beacon_status, 'draft_pr_not_deployed');
  for (const id of ['ar_finalize','ar_send','ar_void']) assert.equal(rows.get(id).beacon_status,'not_declared');
  for (const id of ['mail_gmail_attachment_stage','mail_gmail_batch_intake']) assert.equal(rows.get(id).beacon_status,'planned_not_shipped');
  assert.equal(rows.get('artifacts_save_private_review_schedule').standing_background_status,'not_a_standing_execution_grant');
  assert.equal(rows.get('reporting_save_email_schedule').standing_background_status,'scoped_recurring_delivery_not_general_grant');
});
