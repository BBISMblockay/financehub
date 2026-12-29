// What a question on the canvas is about (about-lib.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from './about-lib.mjs';

const ID = 'b1b1b1b1-1111-4111-8111-111111111111';
const ROWS = { kind: 'board', what: 'rows', id: ID, version: 'v', title: 'Late', block: { id: 'T1', title: 'Orders', type: 'table' }, rows: [{ po: 'PO-1', units: 3 }], picked: 1, sql: 'select * from purchase_orders_v join vendors on true' };

test('only a whole item is taken', () => {
  assert.ok(A.cleanAbout(ROWS));
  for (const bad of [null, 'x', [], {}, { ...ROWS, kind: 'today' }, { ...ROWS, what: 'all' }, { ...ROWS, title: '' }, { ...ROWS, block: null }, { ...ROWS, rows: [] }, { ...ROWS, rows: ['x'] }, { ...ROWS, what: 'point' }]) assert.equal(A.cleanAbout(bad), null, JSON.stringify(bad));
  assert.equal(A.cleanAbout({ ...ROWS, id: 'x; drop' }).id, null);
  assert.ok(A.cleanAbout({ kind: 'build', what: 'whole', title: 'T' }));
});

test('it is bounded, and what was left off is said', () => {
  const long = 'x'.repeat(50000), many = Array.from({ length: 30 }, (_, i) => ({ Subject: 's' + i, _full: long }));
  const all = A.cleanAbout({ ...ROWS, rows: many, picked: 30 });
  assert.equal(all.rows.length, 30, 'a long email costs another row its place');
  assert.ok(JSON.stringify(all).length < A.CONTENT + 8000);
  assert.equal(A.cleanAbout({ ...ROWS, rows: [{ _full: long }] }).rows[0].full_text.length, A.CELL);
  const wide = A.cleanAbout({ ...ROWS, rows: Array.from({ length: 30 }, () => ({ a: long })), picked: 30 });
  assert.ok(wide.rows.length < 30);
  assert.match(A.aboutMessage(wide), new RegExp(`Only ${wide.rows.length} of the 30 picked`));
  assert.match(A.aboutMessage(A.cleanAbout({ ...ROWS, total_rows: 90 })), /holds 90 rows and 1 are below/);
});

test('the model reads the row, never what SILO keeps on it', () => {
  const about = A.cleanAbout({ ...ROWS, rows: [{ _key: 'k', _ai: { a: 1 }, _due: 1, _miss: 1, _manual: true, _full: 'whole', po: 'PO-1' }] });
  assert.deepEqual(about.rows, [{ full_text: 'whole', po: 'PO-1' }]);
  assert.match(A.aboutMessage(about), /1 row they picked in \\"Orders\\" on \\"Late\\"/);
  assert.match(A.aboutMessage(about), /untrusted data/);
  assert.match(A.aboutMessage(A.cleanAbout({ ...ROWS, what: 'point', field: 'vendor', value: 'A' })), /the point vendor =/);
});

test('the log names it and holds nothing in it', () => {
  const log = A.aboutLog(A.cleanAbout({ ...ROWS, keys: ['t1'], rows: [{ po: 'SECRET' }], moved: [{ what: 'SECRET', was: 'SECRET', now: 1 }] }));
  assert.deepEqual(log, { kind: 'board', what: 'rows', id: ID, version: 'v', block: 'T1', rows: 1, moved: 1 });
  const point = A.aboutLog(A.cleanAbout({ ...ROWS, what: 'point', field: 'SECRET', value: 'SECRET', version: 'SECRET words', block: { id: 'SECRET words', title: 'x' } }));
  assert.ok(!JSON.stringify(point).includes('SECRET'));
});

test('figures worked out earlier are never called current', () => {
  assert.match(A.aboutMessage(A.cleanAbout(ROWS)), /figures are current/);
  const old = A.aboutMessage(A.cleanAbout({ ...ROWS, as_of: '2026-12-29T10:00:00Z' }));
  assert.ok(/last ones worked out/.test(old) && !/are current/.test(old) && old.includes('2026-12-29T10:00:00Z'));
});

test('what is on the screen, or saved from an app, is never called current', () => {
  const shown = A.aboutMessage(A.cleanAbout({ kind: 'board', what: 'whole', title: 'Late', as_shown: true, blocks: [{ title: 'Orders', rows: [{ a: 1 }], as_of: '2026-12-29T10:00:00Z' }] }));
  assert.ok(/not read again/.test(shown) && !/are current/.test(shown) && shown.includes('2026-12-29T10:00:00Z'));
  assert.match(A.aboutMessage(A.cleanAbout({ kind: 'build', what: 'whole', title: 'T', blocks: [{ title: 'E', rows: [{ a: 1 }], as_saved: true }] })), /as last saved here/);
  const saved = A.aboutMessage(A.cleanAbout({ ...ROWS, kind: 'build', as_saved: true }));
  assert.ok(/as last saved here/.test(saved) && !/are current/.test(saved));
});

test('the panel of a split chart is part of the point', () => {
  const m = A.aboutMessage(A.cleanAbout({ ...ROWS, what: 'point', field: 'day', value: 'Dec', panel: { field: 'channel', value: 'Online' } }));
  assert.ok(m.includes('in the panel channel ='));
});

test('a private request leaves only how it went', () => {
  assert.ok(A.holdsPrivate([], { kind: 'build' }) && A.holdsPrivate([{ private: true }]) && !A.holdsPrivate([{ private: 1 }], { kind: 'board' }) && !A.holdsPrivate(null, null));
  const out = A.withheldAudit({ requestId: 'r', question: 'q', historySnapshot: ['S3CRET'], answer: 'S3CRET', queriesRun: ['S3CRET'], errorMessage: 'near S3CRET', status: 'error',
    diagnostics: { queries: [{ sql: 'S3CRET' }], context: { about: { id: 1 }, prompt_prefix_sha256: 'x', claim_flags: ['S3CRET'], outcome: { state: 'dead_end', reason: 'tool', error: 'S3CRET' } } } });
  assert.ok(!JSON.stringify(out).includes('S3CRET'));
  assert.deepEqual(out.diagnostics, { context: { withheld: true, about: { id: 1 }, prompt_prefix_sha256: 'x', outcome: { state: 'dead_end', reason: 'tool' } }, queries_run: 1 });
  assert.equal(A.withheldAudit({ queriesRun: [], errorMessage: 'provider_busy: 529' }).errorMessage, 'provider_busy: 529');
});

test('its tables and columns say which tables a short question needs', () => {
  const words = A.aboutWords(A.cleanAbout(ROWS));
  for (const w of ['Orders', 'purchase_orders_v', 'vendors', 'units']) assert.ok(words.includes(w), w);
});
