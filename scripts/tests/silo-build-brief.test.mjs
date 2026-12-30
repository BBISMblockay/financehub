// A build's filters, brief, action buttons, "no money actions" and the checks
// before a payment (supabase/functions/_shared/silo-build-brief.mjs) and its
// verbatim browser copy. SILO_BUILD_BRIEF_MUTATION=<name> breaks one rule; the
// suite must fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SHARED = new URL('../../supabase/functions/_shared/silo-build-brief.mjs', import.meta.url);
const MUT = process.env.SILO_BUILD_BRIEF_MUTATION || '';
const MUTS = {
  // A line stands though none of its rows is there.
  groundless: ['if (t && rows.length) out.push', 'if (t) out.push'],
  // A row the brief was not given counts as its ground.
  anyrow: ['.filter((k) => !keys || keys.has(k))', ''],
  // Rows changed under a brief and it does not say so.
  neverold: ["? 'now' : 'old'", "? 'now' : 'now'"],
  // A row in another order is a change, and is paid for again.
  orderchange: [".sort().join('\\n')", ".join('\\n')"],
  // What is ticked on a row is taken for a change to it.
  ticksmark: ["const names = (columns || []).map((c) => c.name).sort();", "const names = [...(columns || []).map((c) => c.name), '_checks'].sort();"],
  // The three the catalog does not mark go through.
  unmarked: ['MONEY_TOO.test(String(skill)) || ', ''],
  // One the catalog says nothing about goes through.
  unknownok: ['|| !entry || entry.money !== false', '|| !!(entry && entry.money)'],
  // Two of three read as verified.
  nearly: ['verified: CHECKS.every(', 'verified: CHECKS.some('],
  // A tick with nobody behind it counts.
  nobody: ['t.by && t.at)', 'true)'],
  // Ticks from before the bank details changed still count.
  staleticks: ['isTick(held[k]) && held[k].of === of', 'isTick(held[k])'],
  // A message read after a brief was written changes nothing.
  textunsaid: [" && !mine.some((r) => r._full && without.has(nick(r)))", ''],
  // One whose letters another shares is never current.
  twinsold: [".filter((n) => !held.has(n))", ''],
  // A text let go for room is taken for a change, and paid for on every run.
  textlost: ["!mine.some((r) => r._full && without.has(nick(r)))", "mine.every((r) => !!r._full !== without.has(nick(r)))"],
  // Only what a source gave is a detail.
  typedloose: ["(!['date', 'checkbox'].includes(c.type) && !NOTES.test(c.name) && !STATUS_NAME.test(plain(c.name)))", "c.type === 'money'"],
  // Details that changed and changed back are still checked.
  otherbill: ["if (row._pick?.bill) said['r:bill'] = String(row._pick.bill);", ''],
  tickback: [' && t.of === detailsOf(r, grid.pay, grid.columns)', ''],
  // Changed bank details show nothing where the row is of another kind.
  hidden: ['if (!changed && (blank(', 'if ((blank('],
  // Ticking changes more of the row than the tick.
  writesmore: ['const out = { ...row }; delete out._checks;', "const out = { ...row, Status: 'Done' }; delete out._checks;"],
  // A finished row is past due.
  donelate: ["if (v === 'past' && over(r)) return false;", ''],
  // A filter on a column that is gone hides every row.
  gonehides: [".filter(([c, v]) => c && v !== undefined && v !== null)", ".filter(([, v]) => v !== undefined && v !== null).map(([c, v]) => [c || { name: '?', type: 'text' }, v])"],
};
if (MUT && !MUTS[MUT]) { console.error('unknown mutation ' + MUT); process.exit(3); }
let source = await readFile(SHARED, 'utf8');
for (const [name, [from]] of Object.entries(MUTS)) if (!source.includes(from)) { console.error(`mutation ${name}: pattern missing`); process.exit(3); }
if (MUT) source = source.replace(MUTS[MUT][0], () => MUTS[MUT][1]);
source = source.replace("'./silo-build-views.mjs'", JSON.stringify(pathToFileURL(fileURLToPath(new URL('./silo-build-views.mjs', SHARED))).href));
const file = join(await mkdtemp(join(tmpdir(), 'brief-')), 'brief.mjs');
await writeFile(file, source);
const B = await import(pathToFileURL(file));

const COLS = [{ name: 'Item', type: 'text' }, { name: 'From', type: 'text' }, { name: 'Kind', type: 'choice', options: ['Reply', 'Bill', 'Info'] }, { name: 'Amount', type: 'money' },
  { name: 'Due', type: 'date' }, { name: 'Bank changed', type: 'checkbox' }, { name: 'Status', type: 'choice', options: ['New', 'Done'] }];
const ROWS = [
  { _key: 'a', Item: 'Lease', From: 'Harbor', Kind: 'Reply', Amount: '', Due: '2026-12-31', 'Bank changed': false, Status: 'New' },
  { _key: 'b', Item: 'Invoice', From: 'Mill', Kind: 'Bill', Amount: 1200, Due: '2026-12-20', 'Bank changed': false, Status: 'New' },
  { _key: 'c', Item: 'Old invoice', From: 'mill', Kind: 'Bill', Amount: 300, Due: '2026-11-20', 'Bank changed': false, Status: 'Done' },
  { _key: 'd', Item: 'New account number', From: 'Mill', Kind: 'Info', Amount: '', Due: '', 'Bank changed': true, Status: 'New' }];
const O = { over: (r) => r.Status === 'Done', today: '2026-12-30' };
const keys = (l) => l.map((r) => r._key).join('');

test('the canvas copy is byte-for-byte the shared file', async () => {
  assert.equal(await readFile(new URL('../../v2/silo-build-brief.mjs', import.meta.url), 'utf8'), await readFile(SHARED, 'utf8'), 'cp supabase/functions/_shared/silo-build-brief.mjs v2/silo-build-brief.mjs');
});

test('a filter bar offers columns the grid has, and every pick must hold', () => {
  assert.deepEqual(B.cleanFilters({ columns: ['Kind', 'Due', 'Kind'] }, COLS), { columns: ['Kind', 'Due'] });
  assert.match(B.cleanFilters({ columns: ['Gone'] }, COLS).why, /no column "Gone"/);
  assert.match(B.cleanFilters({ columns: ['Amount'] }, COLS).why, /is money/);
  assert.match(B.cleanFilters({}, COLS).why, /1 to 4/);
  const n = (picks) => keys(B.narrowed(ROWS, COLS, picks, O));
  assert.deepEqual([n({}), n({ Kind: 'bill' }), n({ Kind: 'Bill', Due: 'past' }), n({ Due: 'past' }), n({ Due: '7' }), n({ Due: 'none' }), n({ 'Bank changed': 'yes' }), n({ From: 'MILL' }), n({ Gone: 'x' }), n({ Kind: null })],
    ['abcd', 'bc', 'b', 'b', 'a', 'd', 'd', 'bcd', 'abcd', 'abcd']);
  assert.deepEqual(B.choicesOf('Kind', ROWS, COLS, O), [['Reply', 'Reply', 1], ['Bill', 'Bill', 2], ['Info', 'Info', 1]]);
  assert.deepEqual(B.choicesOf('From', ROWS, COLS, O), [['Mill', 'Mill', 3], ['Harbor', 'Harbor', 1]], 'one name written two ways is one choice');
  assert.deepEqual(B.choicesOf('Due', ROWS, COLS, O).map((x) => x[2]), [1, 1, 1, 1]);
});

test('each line of a brief stands on rows it was given', () => {
  const given = new Set(['a', 'b']);
  assert.deepEqual(B.briefLines([{ t: ' Mill wants\n$1,200. ', rows: ['b', 'b', 'zz'] }, { t: 'All is well.', rows: [] }, { t: 'Made up.', rows: ['zz'] }, { t: '', rows: ['a'] }, 'x', { t: 'Lease ends.', rows: ['a'] }], given),
    [{ t: 'Mill wants $1,200.', rows: ['b'] }, { t: 'Lease ends.', rows: ['a'] }]);
  assert.equal(B.briefLines(Array.from({ length: 20 }, () => ({ t: 'x', rows: ['a'] })), given).length, B.LINES_MAX);
  assert.match(B.cleanBrief({ view: { where: [{ column: 'Gone', is: ['x'] }] } }, COLS).why, /no column/);
  assert.deepEqual(B.cleanBrief({ view: { open: true }, lines: [{ t: 'x', rows: ['a'] }] }, COLS), { view: { open: true } }, 'words with no mark of what they came from are written again');
});

test('a brief is written again only where what it was written from changed', () => {
  const b = { view: { open: true } }, state = (rows, block = b) => B.briefState(block, rows, COLS, O);
  assert.equal(state([]), 'none'); assert.equal(state([ROWS[2]]), 'none'); assert.equal(state(ROWS), 'due');
  const done = { ...b, lines: [{ t: 'x', rows: ['a'] }], of: B.briefMark(B.briefRows(b, ROWS, COLS, O), COLS) };
  assert.equal(state(ROWS, done), 'now');
  assert.equal(state([...ROWS].reverse(), done), 'now', 'another order is no change');
  assert.equal(state(ROWS.map((r) => ({ ...r, _ai: { x: 1 }, _checks: { bill: 1 } })), done), 'now', 'nor are the ticks and marks on a row');
  assert.equal(state([...ROWS, { ...ROWS[2], _key: 'e' }], done), 'now', 'nor a finished row it is not about');
  assert.equal(state(ROWS.map((r) => (r._key === 'b' ? { ...r, Amount: 1300 } : r)), done), 'old');
  assert.equal(state(ROWS.map((r) => (r._key === 'b' ? { ...r, Status: 'Done' } : r)), done), 'old');
  // What each message says is not in the cells: a brief knows which it lacked.
  const as = (more) => ROWS.map((r) => (r._key === 'b' ? { ...r, ...more } : r)), read = { _full: 'Pay the new account.' };
  const from = (rows, detail = { tool: 'x' }) => ({ ...done, of: B.cleanBrief({ ...done, of: B.briefOf(B.briefRows(b, rows, COLS, O), COLS, detail) }, COLS).of });
  assert.equal(state(as(read), from(as({ _due: { n: 0 } }))), 'old', 'read since');
  assert.equal(state(as(read), from(as({ _miss: 'Could not be read' }))), 'old', 'read on another try');
  assert.equal(state(as(read), from(ROWS)), 'old', 'let go for room before it was written, and opened again');
  assert.equal(state(as({ _miss: 'Could not be read' }), from(as({ _due: { n: 2 } }))), 'now', 'given up on is still unread');
  assert.equal(state(ROWS, from(as(read))), 'now', 'let go for room after');
  assert.equal(state(as(read), from(as(read))), 'now');
  assert.equal(B.briefOf(ROWS, COLS, null), B.briefMark(ROWS, COLS), 'where no message is read, there is none to lack');
  // Two keys that go by the same four letters.
  const twins = [{ _key: '18f000000000f778', Status: 'New' }, { _key: '18f0000000020ddf', Status: 'New', _full: 'Read.' }];
  assert.equal(B.briefState({ view: {}, of: B.briefOf(twins, COLS, {}) }, twins, COLS, O), 'now', 'written now, it is current');
  const many = Array.from({ length: 200 }, (_, i) => ({ _key: 'mail-' + i, Status: 'New' })), of = B.briefOf(many, COLS, {});
  assert.equal(B.cleanBrief({ view: {}, of }, COLS).of, of, 'kept whole'); assert.ok(of.length < 300);
});

test('"no money actions" refuses what is marked, what is known, and what is not', () => {
  const free = { money: false };
  assert.equal(B.moneyAction('create_task', free), false);
  assert.equal(B.moneyAction('approve_payment_request', { money: true }), true);
  for (const s of ['file_invoice_as_payment_request', 'set_payment_request_state', 'call_connected_tool', 'attach_payment_request_file', 'capture_landed_cost_bill']) assert.equal(B.moneyAction(s, free), true, s);
  assert.equal(B.moneyAction('edit_billing_address_payee', free), false, 'a word inside another is not that word');
  assert.equal(B.moneyAction('something_new', undefined), true); assert.equal(B.moneyAction('something_new', {}), true);
  assert.deepEqual([B.noMoney({ money: 'off' }), B.noMoney({}), B.noMoney(null)], [true, false, false]);
  assert.deepEqual(B.cleanActions([{ skill: 'create_task' }, { skill: 'create_task', label: 'Again' }, { skill: 'nope' }, { skill: 'DROP x' }, null], new Set(['create_task'])), [{ skill: 'create_task', label: 'Create task' }]);
});

test('before it is paid: three ticks, each somebody\'s, and nothing else moves', () => {
  const pay = B.cleanPay({ column: 'Kind', is: ['Bill'], changed: 'Bank changed' }, COLS);
  assert.deepEqual(pay, { column: 'Kind', is: ['Bill'], changed: 'Bank changed' });
  assert.equal(B.cleanPay({ column: 'Gone', is: ['x'] }, COLS), null); assert.equal(B.cleanPay({ column: 'Kind' }, COLS), null);
  assert.deepEqual(B.cleanPay({ column: 'Kind', is: ['Bill'], changed: 'Item' }, COLS), { column: 'Kind', is: ['Bill'] });
  const [a, b, , d] = ROWS, look = (r) => B.checksOf(r, pay, COLS);
  assert.equal(look(a), null); assert.equal(B.checksOf(b, null), null);
  assert.deepEqual(look(b), { changed: false, done: { bill: false, sender: false, number: false }, verified: false });
  assert.equal(look(d).changed, true, 'changed bank details always show them');
  let r = b; for (const k of ['bill', 'sender']) r = B.ticking(r, pay, k, true, 'u1', '2026-12-30T10:00:00Z', COLS);
  assert.equal(look(r).verified, false);
  r = B.ticking(r, pay, 'number', true, 'u1', '2026-12-30T10:00:00Z', COLS);
  assert.equal(look(r).verified, true);
  const { _checks, ...rest } = r; assert.deepEqual(rest, b, 'nothing on the row moved but the ticks'); assert.deepEqual(Object.keys(_checks), ['bill', 'sender', 'number']);
  assert.equal(look({ ...r, _pick: { bill: 'b9' } }).verified, false, 'another bill chosen is not the one that was checked'); assert.equal(look({ ...r, _pick: { po: 'p1' } }).verified, true);
  assert.equal(look({ ...r, 'Bank changed': true }).verified, false, 'the details changed since, so nothing is confirmed');
  assert.deepEqual(B.ticking(B.ticking(b, pay, 'bill', true, 'u1', 'x', COLS), pay, 'bill', false, '', '', COLS), b);
  assert.deepEqual(look({ ...b, _checks: { bill: true, sender: {}, number: { by: 'u1' } } }).done, { bill: false, sender: false, number: false }, 'a tick nobody made is none');
  const own = B.ticking(b, pay, 'bill', true, 'u1', 'x', COLS); assert.equal(look({ ...b, _checks: { bill: { ...own._checks.bill, by: '' } } }).done.bill, false);
  assert.equal(B.ticking(b, pay, 'paid', true, 'u1', 'x'), b); assert.equal(B.ticking(a, pay, 'bill', true, 'u1', 'x'), a);
});

test('a check is about the details it was made on, and one that changed back is not', () => {
  const cols = COLS.map((c) => (['Item', 'From'].includes(c.name) ? { ...c, field: c.name.toLowerCase() } : c)), pay = { column: 'Kind', is: ['Bill'], changed: 'Bank changed' }, g = { pay, columns: cols };
  let r = ROWS[1]; for (const [k] of B.CHECKS) r = B.ticking(r, pay, k, true, 'u1', 'now', cols);
  const ok = (x) => !!(B.checksOf(x, pay, cols) || {}).verified;
  assert.equal(ok(r), true); assert.equal(ok({ ...r, Status: 'Done', Due: '2027-01-01' }), true, 'a status or a date typed is not a detail');
  for (const over of [{ Amount: 99000 }, { From: 'Other Vendor' }, { 'Bank changed': true }]) {
    assert.equal(ok({ ...r, ...over }), false);
    const [left] = B.heldChecks([{ ...r, ...over }], g); assert.ok(!('_checks' in left));
    assert.equal(ok({ ...left, Amount: r.Amount, From: r.From, 'Bank changed': false }), false, 'changed back, nobody has checked it again');
  }
  // A list typed by hand has no source: who is paid, and the account, count there too.
  const own = [{ name: 'Vendor', type: 'text' }, { name: 'Account', type: 'text' }, { name: 'Notes', type: 'text' }, { name: 'Kind', type: 'choice', options: ['Bill'] }, { name: 'Amount', type: 'money' }], p2 = { column: 'Kind', is: ['Bill'] };
  let t = { _key: 'x', Vendor: 'Mill', Account: '12', Notes: '', Kind: 'Bill', Amount: 5 }; for (const [k] of B.CHECKS) t = B.ticking(t, p2, k, true, 'u1', 'now', own);
  const okay = (x, cols2 = own) => B.checksOf(x, p2, cols2).verified;
  assert.deepEqual([okay(t), okay({ ...t, Notes: 'Called them' }), okay({ ...t, Vendor: 'Other' }), okay({ ...t, Account: '999' })], [true, true, false, false]);
  for (const type of ['choice', 'record', 'link', 'person', 'percent']) { const c2 = [...own, { name: 'Payee', type }, { name: 'Status', type: 'choice' }], x = B.CHECKS.reduce((r2, [k]) => B.ticking(r2, p2, k, true, 'u1', 'now', c2), { ...t, Payee: '1', Status: 'New' }); assert.deepEqual([okay(x, c2), okay({ ...x, Status: 'Done' }, c2), okay({ ...x, Payee: '2' }, c2)], [true, true, false], type); }
  assert.equal(okay({ ...t, Tax: '' }, [...own, { name: 'Tax', type: 'money' }]), true, 'a new empty column says nothing');
  const renamed = cols.map((c) => (c.name === 'From' ? { ...c, name: 'Sender' } : c)); assert.equal(B.checksOf({ ...r, Sender: r.From, From: undefined }, pay, renamed).verified, true, 'the same source under another name');
  assert.equal(B.heldChecks([r], g)[0], r, 'and nothing else is touched'); assert.ok(!('_checks' in B.heldChecks([r], { columns: cols })[0]));
});

test('two tabs: "no money actions" and each check go by who changed it', async () => {
  const { laidOver } = await import('../../v2/silo-builds.mjs');
  const real = await import('../../v2/silo-build-brief.mjs'), pay = { column: 'Kind', is: ['Bill'], changed: 'Bank changed' };
  const tick = (row, ks) => ks.reduce((x, k) => real.ticking(x, pay, k, true, 'u1', 'now', COLS), row);
  const S = (o = {}) => ({ title: 't', rows: [o.row || ROWS[1]], spec: { kind: 'tracker', sources: [], ...(o.money ? { money: o.money } : {}), blocks: [{ type: 'grid', id: 'b1', title: 'G', columns: COLS, pay }, ...(o.note ? [{ type: 'notes', id: 'b2', title: 'N', text: o.note }] : [])] } });
  const money = (a, m, n) => laidOver(S({ money: a }), S({ money: m }), S({ money: n, note: 'theirs' })).spec.money;
  assert.deepEqual([money(null, 'off', null), money(null, null, 'off'), money('off', null, 'off'), money('off', 'off', 'off'), money(null, null, null)], ['off', 'off', undefined, 'off', undefined]);
  const all = tick(ROWS[1], ['bill', 'sender', 'number']), less = (k) => real.ticking(all, pay, k, false, '', '', COLS);
  const out = laidOver(S({ row: all }), S({ row: less('sender') }), S({ row: less('number') })).rows[0];
  assert.deepEqual(Object.keys(out._checks), ['bill'], 'what was taken back in either stays back');
  const other = laidOver(S(), S({ row: all }), S({ row: { ...ROWS[1], Amount: 99000 } })).rows[0];
  assert.deepEqual([other.Amount, other._checks], [99000, undefined], 'checked here, another amount there');
});

test('a brief nothing came of is not asked for again until its rows change', () => {
  const rows = ROWS.slice(0, 2), mark = B.briefMark(B.briefRows({ view: { open: true } }, rows, COLS, O), COLS), b = B.cleanBrief({ view: { open: true }, lines: [], of: mark }, COLS);
  assert.deepEqual([b.of, 'lines' in b, B.briefState(b, rows, COLS, O)], [mark, false, 'now']);
  assert.equal(B.briefState(b, [{ ...rows[0], Item: 'x' }], COLS, O), 'old');
});
