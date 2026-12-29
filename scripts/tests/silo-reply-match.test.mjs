// Looking for an answer by email about each row of a grid
// (supabase/functions/_shared/silo-reply-match.mjs) and its verbatim browser
// copy. What counts as an answer is pinned by v2/tests/unit/board-replies.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as R from '../../supabase/functions/_shared/silo-reply-match.mjs';
import { cleanReplies } from '../../supabase/functions/_shared/silo-build-core.mjs';

const CFG = { connection: 'Gmail', to: 'Sent to', name: 'PO', since: 'Sent', words: 'Vendor said', date: 'New date', link: 'Email' };
const COLS = [{ name: 'PO', type: 'text', field: 'po' }, { name: 'Sent to', type: 'text', field: 'to' }, { name: 'Sent', type: 'date', field: 'sent' },
  { name: 'Vendor said', type: 'text' }, { name: 'New date', type: 'date' }, { name: 'Email', type: 'link' }, { name: 'Status', type: 'choice', options: ['Open'], start: 'Open' }];
const row = (k, over = {}) => ({ _key: k, PO: k, 'Sent to': 'mia@harbor.example', Sent: '2026-12-20T10:00:00Z', 'Vendor said': '', 'New date': '', Email: '', ...over });
const mail = (snippet, over = {}) => ({ messages: [{ subject: 'Re: order', snippet, sender: 'Mia <mia@harbor.example>', date: '2026-12-22T10:00:00Z', viewUrl: 'https://mail.google.com/x', ...over }] });

test('the canvas copy is byte-for-byte the shared one', async () => {
  const at = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  assert.equal(await at('../../v2/silo-reply-match.mjs'), await at('../../supabase/functions/_shared/silo-reply-match.mjs'));
});

test('a grid looks for replies only by its source columns, and writes only in columns that are SILO\'s to write', () => {
  assert.deepEqual(cleanReplies(CFG, COLS), CFG);
  assert.deepEqual(cleanReplies({ ...CFG, date: 'Status', link: '' }, COLS), { connection: 'Gmail', to: 'Sent to', name: 'PO', since: 'Sent', words: 'Vendor said' });
  for (const bad of [{ connection: '' }, { to: 'Vendor said' }, { name: 'Nope' }, { since: '' }, { words: 'PO' }, { words: 'Status' }]) assert.equal(cleanReplies({ ...CFG, ...bad }, COLS), null, JSON.stringify(bad));
  assert.equal(cleanReplies(undefined, COLS), null);
});

test('each row is searched for by who was written to, its own name and when; a row without them is not', async () => {
  const asked = [];
  const got = await R.lookForReplies({ rows: [row('PO-7', { 'Sent to': 'Mia <mia@harbor.example>, sam@harbor.example' }), row('PO-8', { 'Sent to': '' }), row('PO-9', { Sent: 'soon' })], replies: CFG,
    read: async (tool, args) => { asked.push([tool, args]); return { ok: true, structured: {} }; } });
  assert.deepEqual(asked, [['search_threads', { query: `from:(mia@harbor.example OR sam@harbor.example) "PO-7" after:${Date.parse('2026-12-20T10:00:00Z') / 1000}`, pageSize: 5 }]]);
  assert.deepEqual([[...got.found], got.unread], [[['PO-7', null]], 0]);
});

test('an address cannot widen the search', () => {
  const of = (to) => R.repliesAsked([row('PO-7', { 'Sent to': to })], CFG).map((w) => w.from);
  assert.deepEqual(of('mia@harbor.example (OR from:(ceo@acme.example "x"@y'), [['mia@harbor.example']]);
  assert.deepEqual(of('(mia@harbor.example)'), []);
});

test('an answer goes in its own row; a date only when it is that order\'s', async () => {
  const rows = [row('PO-7'), row('PO-8')];
  const got = await R.lookForReplies({ rows, replies: CFG, read: async (_t, { query }) => ({ structured: { threads: [query.includes('"PO-7"') ? mail('PO-7 arrives Jan 19') : mail('PO-8 is late. PO-7 arrives Jan 19')] } }) });
  const { rows: out, fresh } = R.applyReplies(rows, CFG, got.found);
  assert.equal(fresh, 2);
  assert.deepEqual(out.map((r) => [r['Vendor said'], r['New date'], r.Email]), [['PO-7 arrives Jan 19', '2027-01-19', 'https://mail.google.com/x'], ['PO-8 is late. PO-7 arrives Jan 19', '', 'https://mail.google.com/x']]);
  assert.deepEqual(out[0]._ai, { 'Vendor said': 'PO-7 arrives Jan 19', 'New date': '2027-01-19', Email: 'https://mail.google.com/x' });
  assert.equal(R.applyReplies(out, CFG, got.found).fresh, 0, 'the same answer is not news twice');
});

test('a newer answer takes the old one\'s place, date and all; what a person typed stays', () => {
  const ai = { 'Vendor said': 'arrives Jan 19', 'New date': '2027-01-19' };
  const was = row('PO-7', { ...ai, _ai: ai }), now = new Map([['PO-7', { words: 'It slipped again', date: null, url: '' }]]);
  const [r] = R.applyReplies([was], CFG, now).rows;
  assert.deepEqual([r['Vendor said'], r['New date'], r._ai], ['It slipped again', '', { 'Vendor said': 'It slipped again' }]);
  const [mine] = R.applyReplies([{ ...was, 'New date': '2027-02-01' }], CFG, now).rows;
  assert.deepEqual([mine['Vendor said'], mine['New date']], ['It slipped again', '2027-02-01']);
  const [none] = R.applyReplies([was], CFG, new Map([['PO-7', null]])).rows;
  assert.deepEqual([none['Vendor said'], none['New date'], none._ai], ['', '', undefined], 'no answer since the last email');
  assert.equal(R.applyReplies([was], CFG, new Map()).rows[0], was, 'not looked for: as it was');
});

test('a mailbox that does not answer is said, never taken for no reply', async () => {
  for (const read of [async () => ({ ok: false, error: 'Gmail needs signing in again' }), async () => { throw new Error('Gmail needs signing in again'); }, async () => ({ text: 'oops' }), async () => ({ structured: { threads: 'x' } })]) {
    const got = await R.lookForReplies({ rows: [row('PO-7')], replies: CFG, read });
    assert.deepEqual([got.found.size, got.unread], [0, 1]);
    assert.ok(got.why);
  }
  assert.equal(R.repliesWords({ fresh: 0, unread: 1 }, 'Gmail'), 'Gmail could not be searched for 1 row.');
  assert.equal(R.repliesWords({ fresh: 2, unread: 0 }, 'Gmail'), '2 new replies.');
  assert.equal(R.repliesWords({}, 'Gmail'), '');
});

test('the newest are looked for first, only so many at once, and the rest are counted', async () => {
  const rows = Array.from({ length: 45 }, (_, i) => row('PO-' + i, { Sent: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() }));
  const seen = [];
  const got = await R.lookForReplies({ rows, replies: CFG, read: async (_t, a) => { seen.push(a.query); return { structured: {} }; } });
  assert.deepEqual([seen.length, got.unread], [R.REPLIES_MOST, 5]);
  assert.match(seen[0], /"PO-44"/);
  const late = await R.lookForReplies({ rows, replies: CFG, room: () => false, read: async () => assert.fail('out of time') });
  assert.equal(late.unread, 45);
});
