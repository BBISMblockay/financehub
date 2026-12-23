import assert from 'node:assert/strict';
import test from 'node:test';
import { createSourceLedger, labelMap, MAX_SOURCES } from './source-ledger.mjs';

const at = () => new Date('2026-12-23T23:21:00Z');
const plain = (l) => l.list().map((x) => [x.label, x.state, x.empty === true]);

test('a source is listed only once a read of it is sent, and says what came back', () => {
  const l = createSourceLedger({ now: at });
  assert.deepEqual(l.list(), []);
  const done = l.start(['Purchase orders', 'Purchase orders', '', null]);
  assert.deepEqual(plain(l), [['Purchase orders', 'checking', false]]);
  assert.equal('read_at' in l.list()[0], false, 'no time before it was read');
  done({ ok: true, rows: 3 });
  assert.deepEqual(l.list(), [{ label: 'Purchase orders', state: 'read', read_at: '2026-12-23T23:21:00.000Z' }]);
});

test('failed, partly read, empty and re-read are told apart', () => {
  const l = createSourceLedger({ now: at });
  l.start(['Gmail'])({ ok: false });
  l.start(['Inventory'])({ ok: true, rows: 2 }); l.start(['Inventory'])({ ok: false });
  l.start(['Orders'])({ ok: true, rows: 0 });
  l.start(['Bills'])({ ok: false }); l.start(['Bills'])({ ok: true, rows: 1 });
  assert.deepEqual(plain(l), [['Gmail', 'unavailable', false], ['Inventory', 'partial', false], ['Orders', 'read', true], ['Bills', 'read', false]]);
  assert.equal('read_at' in l.list()[0], false);
});

test('two reads at once: still checking until both are back, and a second settle counts for nothing', () => {
  const l = createSourceLedger({ now: at });
  const a = l.start(['Orders']), b = l.start(['Orders']);
  a({ ok: true, rows: 1 }); a({ ok: false });
  assert.equal(l.list()[0].state, 'checking');
  b({ ok: true, rows: 0 });
  assert.deepEqual(plain(l), [['Orders', 'read', false]]);
});

test('it is told one write at a time, the newest list last, and a refused write never throws', async () => {
  const sent = []; let open = 0, most = 0;
  const l = createSourceLedger({ now: at, publish: async (s) => {
    open += 1; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 5)); open -= 1; sent.push(s.map((x) => x.state).join()); throw new Error('refused');
  } });
  const a = l.start(['A']); const b = l.start(['B']); a({ ok: true }); b({ ok: false });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(most, 1);
  assert.equal(sent.at(-1), 'read,unavailable');
  await l.close(); const n = sent.length;
  l.start(['C']);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sent.length, n, 'nothing after it is closed');
});

test('it is bounded, and labels are one clean line', () => {
  const l = createSourceLedger();
  l.start(Array.from({ length: 90 }, (_, i) => 'S' + i));
  assert.equal(l.list().length, MAX_SOURCES);
  assert.deepEqual([...labelMap([{ relname: 'a', label: ' Bills\n due ' }, { relname: 'b', label: null }, { relname: 'c' }, null])], [['a', 'Bills due']]);
  assert.equal(labelMap(null).size, 0);
});
