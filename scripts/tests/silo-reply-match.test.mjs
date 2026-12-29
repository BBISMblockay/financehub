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
const asked = (r) => ({ ...r, _look: { of: R.askedOf(r, CFG), at: 1 } });
// What a look that found this, for this row, hands over.
const look = (r, got) => ({ found: new Map(got === undefined ? [] : [[r._key, got]]), tried: new Map([[r._key, R.askedOf(r, CFG)]]), at: 2 });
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
  const { rows: out, fresh } = R.applyReplies(rows, CFG, got);
  assert.equal(fresh, 2);
  assert.deepEqual(out.map((r) => [r['Vendor said'], r['New date'], r.Email]), [['PO-7 arrives Jan 19', '2027-01-19', 'https://mail.google.com/x'], ['PO-8 is late. PO-7 arrives Jan 19', '', 'https://mail.google.com/x']]);
  assert.deepEqual(out[0]._ai, { 'Vendor said': 'PO-7 arrives Jan 19', 'New date': '2027-01-19', Email: 'https://mail.google.com/x' });
  assert.equal(R.applyReplies(out, CFG, got).fresh, 0, 'the same answer is not news twice');
});

test('a newer answer takes the old one\'s place, date and all; what a person typed stays', () => {
  const ai = { 'Vendor said': 'arrives Jan 19', 'New date': '2027-01-19' };
  const was = asked(row('PO-7', { ...ai, _ai: ai })), now = look(was, { words: 'It slipped again', date: null, url: '' });
  const [r] = R.applyReplies([was], CFG, now).rows;
  assert.deepEqual([r['Vendor said'], r['New date'], r._ai, r._look.at], ['It slipped again', '', { 'Vendor said': 'It slipped again' }, 2]);
  const [mine] = R.applyReplies([{ ...was, 'New date': '2027-02-01' }], CFG, now).rows;
  assert.deepEqual([mine['Vendor said'], mine['New date']], ['It slipped again', '2027-02-01']);
  const [none] = R.applyReplies([was], CFG, look(was, null)).rows;
  assert.deepEqual([none['Vendor said'], none['New date'], none._ai], ['', '', undefined], 'no answer since the last email');
  assert.equal(R.applyReplies([was], CFG).rows[0], was, 'not looked for: as it was');
  assert.equal(R.applyReplies([was], CFG, look(was)).rows[0], was, 'the mailbox could not be searched: as it was');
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
  assert.deepEqual([seen.length, got.unread, got.waiting], [R.REPLIES_MOST, 0, 5]);
  assert.equal(R.repliesWords(got, 'Gmail'), '5 rows searched next time.');
  assert.match(seen[0], /"PO-44"/);
  const late = await R.lookForReplies({ rows, replies: CFG, room: () => false, read: async () => assert.fail('out of time') });
  assert.equal(late.unread, 45);
});

test('a list longer than one look is all looked for over the next, failed searches included', async () => {
  let rows = Array.from({ length: 45 }, (_, i) => row('PO-' + i, { Sent: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() }));
  for (const read of [async () => ({ structured: {} }), async () => { throw new Error('down'); }]) {
    const looks = [];
    for (const at of [10, 20]) {
      const seen = [];
      const got = await R.lookForReplies({ rows, replies: CFG, at, read: (t, a) => { seen.push(/"(PO-\d+)"/.exec(a.query)[1]); return read(t, a); } });
      rows = R.applyReplies(rows, CFG, got).rows; looks.push(seen);
    }
    assert.deepEqual(looks[1].slice(0, 5).sort(), ['PO-0', 'PO-1', 'PO-2', 'PO-3', 'PO-4']);
    rows = rows.map(({ _look, ...r }) => r);
  }
  // Out of time part of the way: the ones not reached come first next time.
  let n = 0;
  const cut = await R.lookForReplies({ rows, replies: CFG, at: 30, room: () => n < 10, read: async () => { n += 1; return { structured: {} }; } });
  rows = R.applyReplies(rows, CFG, cut).rows;
  assert.equal(cut.waiting, 45 - cut.tried.size);
  assert.ok(R.repliesAsked(rows, CFG).slice(0, cut.waiting).every((w) => !cut.tried.has(w.key)));
});

test('an answer stays only while the row asks the same: sent again, not sent, or another mailbox, it goes', () => {
  const ai = { 'Vendor said': 'arrives Jan 19', 'New date': '2027-01-19' }, was = asked(row('PO-7', { ...ai, _ai: ai }));
  for (const [r, cfg] of [[{ ...was, Sent: '' }, CFG], [{ ...was, Sent: '2026-12-26T10:00:00Z' }, CFG], [{ ...was, 'Sent to': 'sam@harbor.example' }, CFG], [{ ...was, PO: 'PO-8' }, CFG], [was, { ...CFG, connection: 'Other' }]]) {
    // Nobody looked, and a look that could not search, come to the same.
    for (const looked of [null, { found: new Map(), tried: new Map([['PO-7', R.askedOf(r, cfg)]]), at: 2 }]) {
      const [out] = R.applyReplies([r], cfg, looked).rows;
      assert.deepEqual([out['Vendor said'], out['New date'], out._ai], ['', '', undefined], JSON.stringify([r.Sent, r['Sent to'], r.PO, cfg.connection]));
    }
    assert.equal(R.applyReplies([{ ...r, 'New date': '2027-02-01' }], cfg).rows[0]['New date'], '2027-02-01', 'what a person typed stays');
  }
  // The same moment written another way is the same email.
  assert.equal(R.applyReplies([{ ...was, Sent: '2026-12-20T10:00:00+00:00', 'Sent to': 'MIA@harbor.example' }], CFG).rows[0]['New date'], '2027-01-19');
  // An answer to what the row asked before the look came back is not laid in.
  const late = R.applyReplies([{ ...was, Sent: '2026-12-26T10:00:00Z' }], CFG, look(was, { words: 'old news', date: null, url: '' })).rows[0];
  assert.deepEqual([late['Vendor said'], late._look], ['', undefined]);
});

test('a row known only by its place in the list is never looked for, and keeps no answer', async () => {
  const rows = [row('#0', { PO: 'PO-7' })];
  const got = await R.lookForReplies({ rows, replies: CFG, read: async () => assert.fail('searched') });
  assert.equal(got.unread, 1);
  const ai = { 'Vendor said': 'arrives Jan 19' };
  assert.equal(R.applyReplies([{ ...rows[0], ...ai, _ai: ai }], CFG, got).rows[0]['Vendor said'], '');
});

test('an answer a person took out stays out until there is another', () => {
  const ai = { 'Vendor said': 'arrives Jan 19', 'New date': '2027-01-19' }, was = asked(row('PO-7', { ...ai, 'New date': '', _ai: ai }));
  const same = { words: 'arrives Jan 19', date: '2027-01-19', url: '' };
  assert.equal(R.applyReplies([was], CFG, look(was, same)).rows[0]['New date'], '');
  assert.equal(R.applyReplies([was], CFG, look(was, { ...same, date: '2027-02-02' })).rows[0]['New date'], '2027-02-02');
});

test('two saves of one row: whichever looked last is kept, and what a person did goes over both', () => {
  const said = (words, at, over = {}) => ({ ...asked(row('PO-7', { 'Vendor said': words, ...(words ? { _ai: { 'Vendor said': words } } : {}), ...over })), _look: { of: R.askedOf(row('PO-7', over), CFG), at } });
  const base = said('first', 1), of = (theirs, mine, b = base) => { const r = R.laterReplies(theirs, mine, b, CFG); return [r['Vendor said'], (r._ai || {})['Vendor said'], r._look && r._look.at]; };
  assert.deepEqual(of(base, said('later', 5)), ['later', 'later', 5]);
  assert.deepEqual(of(said('later', 5), said('older', 3)), ['later', 'later', 5]);
  assert.deepEqual(of(base, said('', 5)), ['', undefined, 5], 'a later look that found none');
  // The turn alone counts, on a row with no answer.
  assert.deepEqual(of(row('PO-7'), said('', 5), row('PO-7')), ['', undefined, 5]);
  // An answer to another email than the stored row asks about is not taken.
  const resent = row('PO-7', { Sent: '2026-12-26T10:00:00Z' });
  assert.deepEqual(of(resent, said('later', 5)), ['', undefined, undefined]);
  // Taken out or typed over by a person, here or there.
  assert.deepEqual(of(base, { ...base, 'Vendor said': '' }), ['', 'first', 1]);
  assert.deepEqual(of(base, { ...base, 'Vendor said': 'I rang' })[0], 'I rang');
  assert.deepEqual(of({ ...base, 'Vendor said': 'I rang' }, said('later', 5))[0], 'I rang');
  assert.deepEqual(of({ ...base, 'Vendor said': '' }, said('later', 5))[0], '');
  const typed = row('PO-7', { 'Vendor said': 'I rang' });
  assert.deepEqual(of(typed, row('PO-7'), typed)[0], '');
});

test('the sender\'s own signature is left out of what they said; anything else they wrote stays', async () => {
  const of = async (snippet, sender = 'mia.stone@harbor.example', over = {}) => {
    const got = await R.lookForReplies({ rows: [row('PO-7', { 'Sent to': 'mia.stone@harbor.example' })], replies: CFG, read: async () => ({ structured: { threads: [mail(snippet, { sender, ...over })] } }) });
    return got.found.get('PO-7');
  };
  const said = 'Got it. PO-7 will arrive January 19, 2027';
  const sign = ' Mia Stone mia.stone@harbor.example';
  assert.deepEqual([(await of(said + sign + ' 555 010 9499 (cell) On Tue, Dec 22, 2026 at 9:50 AM A B <a@acme.example> wrote: Hi')).words, (await of(said + sign)).date], [said, '2027-01-19']);
  assert.equal((await of(said + ' Thanks, Mia Stone | mia.stone@harbor.example www.harbor.example')).words, said);
  // Named by the source, when the address does not spell the name.
  assert.equal(R.withoutSignature(said + ' Mia Stone ms@harbor.example', 'ms@harbor.example', 'Mia Stone'), said);
  assert.equal((await of(said + ' Mia S. mia.stone@harbor.example', undefined, { addressDisplayNames: [{ displayName: 'Mia S.', emailAddress: 'mia.stone@harbor.example' }] })).words, said);
  assert.equal((await of(said + ' Mia S. mia.stone@harbor.example', 'Mia S. <mia.stone@harbor.example>')).words, said);
  for (const lead of ['PO-7 paperwork: use', 'PO-7 paperwork recipient', 'PO-7 is late, new contact is on Jan 19', 'Here is the contact for PO-7.', 'PO-7 goes with', 'PO-7 paperwork: the authorized approver is listed below.', 'PO-7 is waiting on one signature.', 'The approver for PO-7 until Jan 19']) assert.equal((await of(lead + sign)).words, lead + sign);
  assert.equal((await of('PO-7 ships late, sorry. It lands Jan 19.' + sign)).words, 'PO-7 ships late, sorry. It lands Jan 19.');
  for (const kept of ['PO-7: send the label to Mia Stone mia.stone@harbor.example', 'PO-7 label goes here: Mia Stone mia.stone@harbor.example', said + ' Mia Stone mia.stone@harbor.example needs the label first',
    said + ' Sam Reed sam.reed@harbor.example', said + ' write mia.stone@harbor.example', 'Mia Stone mia.stone@harbor.example PO-7 lands Jan 19']) assert.equal((await of(kept)).words, kept);
});
