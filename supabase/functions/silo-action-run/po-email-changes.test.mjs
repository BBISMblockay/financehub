// node --test po-email-changes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanDraftChanges, meansNewest, CHANGE_BODY_MAX } from './po-email-changes.mjs';

test('nothing asked for is no change, not an error', () => {
  assert.deepEqual(cleanDraftChanges(undefined), { ok: true, changes: null });
  assert.deepEqual(cleanDraftChanges({}), { ok: true, changes: null });
  assert.deepEqual(cleanDraftChanges({ to: null }), { ok: true, changes: null });
});

test('each field is normalised the way the queue holds it', () => {
  assert.deepEqual(cleanDraftChanges({
    to: ' Buyer@Example.com ', cc: ['A@x.co', 'a@x.co', ''], subject: ' PO 12\nrevised ', body: 'Hello\r\nthere ',
  }), { ok: true, changes: { to: 'buyer@example.com', cc: ['a@x.co'], subject: 'PO 12 revised', body: 'Hello\nthere' } });
  assert.deepEqual(cleanDraftChanges({ cc: [] }).changes, { cc: [] }, 'clearing the cc list is a change');
  assert.deepEqual(cleanDraftChanges({ cc: 'one@x.co' }).changes, { cc: ['one@x.co'] });
});

test('a field that is present and unusable refuses the whole change', () => {
  for (const bad of [
    { to: 'not an address' }, { to: 'a@b' }, { to: 'a@x.co, b@x.co' }, { cc: ['fine@x.co', 'nope'] },
    { subject: '   ' }, { body: '' }, { body: 'x'.repeat(CHANGE_BODY_MAX + 1) }, { subject: 's'.repeat(201) },
    { cc: Array.from({ length: 11 }, (_v, i) => `p${i}@x.co`) }, 'a string', ['a'],
  ]) {
    const out = cleanDraftChanges(bad);
    assert.equal(out.ok, false, JSON.stringify(bad).slice(0, 60));
    assert.ok(out.reason);
  }
});

test('"the latest one" is recognised, a name that merely contains the word is not', () => {
  for (const ref of ['latest', 'the latest PO', 'newest purchase order', 'last one', 'Most Recent PO', 'my last po']) assert.equal(meansNewest(ref), true, ref);
  for (const ref of ['PO 341', 'Latest Drop 12', 'last summer restock', '', null]) assert.equal(meansNewest(ref), false, String(ref));
});
