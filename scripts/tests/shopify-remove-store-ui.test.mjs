// scripts/tests/shopify-remove-store-ui.test.mjs
//
// What the Remove button on v2/integrations.html SAYS. The database side is
// scripts/tests/shopify-remove-store-database.test.mjs; this pins the two
// things a merchant reads.
//
// Run:  node scripts/tests/shopify-remove-store-ui.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const html = await readFile(new URL('../../v2/integrations.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('async function removeConnection('),
  html.indexOf('async function removeConnection(') + 3200);
assert.ok(body.startsWith('async function removeConnection('), 'removeConnection not found');

test('the confirm says what happens to the imported sales', () => {
  // "cannot be undone" with nothing said about the data reads as a threat to
  // it, and the data is exactly what the fix preserves.
  assert.match(body, /already imported stay/i,
    'the confirm must say the imported sales stay');
  assert.match(body, /cannot be undone/i,
    'and must still say the removal itself cannot be undone');
});

test('the confirm names the attribution evidence the press does take', () => {
  // The press cascades shopify_attribution_days and shopify_attribution_orders,
  // which are keyed on the connection and cannot be kept (docs/ops/bugs.md).
  // It must not take them silently.
  assert.match(body, /shopify_attribution_days/,
    'the press must count the attribution days before asking');
  assert.match(body, /attribution evidence go with it and cannot be restored/,
    'and say how many go, in the confirm');
  // A count that cannot be read is UNKNOWN, not zero: the delete cascades
  // either way, so silence there would read as "there is none".
  assert.match(body, /let evidence = null;/,
    'an unread count must start unknown, not zero');
  assert.match(body, /Any attribution evidence for this store goes with it/,
    'and an unknown count must still warn');
  assert.match(body, /if \(!countErr && typeof count === 'number'\)/,
    'a Supabase error result must not be read as a count of zero');
  assert.ok(!/\bevidence = 0\b/.test(body),
    'nothing may quietly settle the count at zero');
});

test('a refusal that names a database constraint is not shown raw', () => {
  assert.match(body, /foreign key constraint/i,
    'the failure branch must recognise the refusal this fix is about');
  assert.ok(!/setStatus\('Delete failed: ' \+ error\.message, 'neg'\);\s*return;/.test(body),
    'a constraint name is not something a merchant can act on');
});

test('removing a store reports that the data is still there', () => {
  assert.match(body, /Store removed\./,
    'the press must report its own outcome');
});
