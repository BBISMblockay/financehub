// Figures, charts and cards made from a tracker's own rows
// (supabase/functions/_shared/silo-build-views.mjs) and its verbatim browser
// copy. SILO_BUILD_VIEWS_MUTATION=<name> breaks one rule; the suite must fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SHARED = new URL('../../supabase/functions/_shared/silo-build-views.mjs', import.meta.url);
const MUT = process.env.SILO_BUILD_VIEWS_MUTATION || '';
const MUTS = {
  // Words are added up as if they were amounts.
  wordssum: ["if (!NUMBERS.has(c.type)) return { why: `\"${c.name}\" holds", "if (false) return { why: `\"${c.name}\" holds"],
  // A condition on a column that is gone is dropped, and the figure means more.
  dropscondition: ['if (!c) return gone(w?.column);', 'if (!c) continue;'],
  // A forwarded copy counts twice.
  countstwice: ['if (seen.has(k)) { repeats += 1; continue; }', ''],
  // Two rows with nothing in them are taken for one.
  blanksalike: ['if (view.once && !view.once.some((c) => blank(r[c])))', 'if (view.once)'],
  // Invoice 00123 is taken for invoice 123.
  idsalike: ['numeric.has(c) ? numberOf(r[c]) : null', 'numberOf(r[c])'],
  // What came before the line's window goes unsaid.
  earliergone: ['g.name < all[0].name', 'false'],
  // Finished rows are counted as open.
  countsdone: ['(view.open && over(r)) || ', ''],
  // A total does not say what gave it one.
  unsaid: ["view.of !== 'count' && whole.gave < mine.length", 'false'],
  // "about $600" is read as 600.
  reads: ["return /^-?\\$?(?:\\d{1,3}(?:,\\d{3})+|\\d+)?(?:\\.\\d+)?$/.test(t) && /\\d/.test(t) ? Number(t.replace(/[$,]/g, '')) : null;", "return /\\d/.test(t) ? Number(t.replace(/[^\\d.-]/g, '')) : null;"],
  // The groups past the last one shown vanish.
  loses: ["[...list.slice(0, GROUPS_MAX - 1), {", "list.slice(0, GROUPS_MAX) || [...list.slice(0, GROUPS_MAX - 1), {"],
  // Two blocks share an id.
  sameid: ['&& !taken.has(b.id); if (ok)', '; if (ok)'],
  // Due today is past due.
  todaylate: ["d >= today : d < today", "d > today : d < today"],
  // A day nothing happened on is left out of a line.
  gaps: ['all.unshift(by2.get(at) || { name: at, rows: [] })', 'by2.get(at) && all.unshift(by2.get(at))'],
};
if (MUT && !MUTS[MUT]) { console.error('unknown mutation ' + MUT); process.exit(3); }
let source = await readFile(SHARED, 'utf8');
for (const [name, [from]] of Object.entries(MUTS)) if (!source.includes(from)) { console.error(`mutation ${name}: pattern missing`); process.exit(3); }
if (MUT) source = source.replace(MUTS[MUT][0], () => MUTS[MUT][1]);
const file = join(await mkdtemp(join(tmpdir(), 'views-')), 'views.mjs');
await writeFile(file, source);
const V = await import(pathToFileURL(file));

const COLS = [{ name: 'Item', type: 'text' }, { name: 'From', type: 'text' }, { name: 'Amount', type: 'money' }, { name: 'Said', type: 'text' }, { name: 'Due', type: 'date' }, { name: 'Rate', type: 'percent' }, { name: 'Status', type: 'choice' }];
const ROWS = [
  { _key: 'a', Item: 'Invoice', From: 'Mill', Amount: 1200, Due: '2026-12-28', Status: 'New' },
  { _key: 'b', Item: 'Fwd: Invoice', From: 'mill ', Amount: '1,200', Due: '2026-12-29', Status: 'New' },
  { _key: 'c', Item: 'Quote', From: 'Slate', Amount: '$850.50', Due: '2027-01-05', Status: 'New' },
  { _key: 'd', Item: 'Note', From: 'Priya', Amount: '', Due: '', Status: 'New' }, { _key: 'e', Item: 'Note 2', From: 'Priya', Amount: '', Due: '', Status: 'New' },
  { _key: 'f', Item: 'Old', From: 'Slate', Amount: 'about $600', Due: '2026-11-01', Status: 'Done' }];
const O = { over: (r) => r.Status === 'Done', today: '2026-12-29' };
const of = (type, view, more = {}, rows = ROWS) => { const made = V.cleanView({ view, ...more }, COLS, type); assert.ok(made.view, made.why); return V.figureOf({ type, ...made }, rows, COLS, O); };

test('the canvas copy is byte-for-byte the shared file', async () => {
  assert.equal(await readFile(new URL('../../v2/silo-build-views.mjs', import.meta.url), 'utf8'), await readFile(SHARED, 'utf8'), 'cp supabase/functions/_shared/silo-build-views.mjs v2/silo-build-views.mjs');
});

test('a total adds what is a number, once each where asked, and says what it leaves out', () => {
  const all = of('kpi', { of: 'sum', column: 'Amount', open: true });
  assert.deepEqual([all.rows, all.note], [[{ Amount: 3250.5 }], 'From 3 of 5 rows']);
  const once = of('kpi', { of: 'sum', column: 'Amount', open: true, once: ['From', 'Amount'] });
  assert.deepEqual([once.rows[0].Amount, once.note, once.keys], [2050.5, 'From 2 of 4 rows · 1 repeat left out', ['a', 'c', 'd', 'e']]);
  assert.deepEqual(of('kpi', { of: 'sum', column: 'Amount' }).rows[0].Amount, 3250.5, 'words with a number in them are not that number');
  assert.deepEqual(of('kpi', { of: 'count' }).rows, [{ Rows: 6 }]);
  assert.equal(of('kpi', { of: 'sum', column: 'Amount' }, {}, [ROWS[3]]).rows[0].Amount, null, 'no amount is not zero');
});

test('what cannot be worked out is refused with the reason, never drawn as something else', () => {
  const why = (type, view) => V.cleanView({ view }, COLS, type).why || '';
  assert.match(why('kpi', { of: 'sum', column: 'Said' }), /holds words, so it cannot be added up/);
  assert.match(why('kpi', { of: 'sum', column: 'Rate' }), /average it/);
  assert.match(why('kpi', { of: 'sum', column: 'Gone' }), /no column "Gone"/);
  assert.match(why('kpi', { of: 'count', where: [{ column: 'Gone', is: ['x'] }] }), /no column "Gone"/);
  assert.match(why('kpi', { where: [{ column: 'Status' }] }), /says nothing/);
  assert.match(why('line', { by: 'Status' }), /needs a date column/);
  assert.match(why('bars', {}), /needs `by`/);
  assert.match(why('grid', {}), /a view is one of/);
});

test('conditions: values, blanks, days and amounts', () => {
  const keys = (where) => of('kpi', { of: 'count', where }).keys.join('');
  assert.equal(keys([{ column: 'Status', is: ['done'] }]), 'f');
  assert.equal(keys([{ column: 'From', not: ['Priya', 'Mill'] }]), 'cf');
  assert.equal(keys([{ column: 'Due', blank: true }]), 'de');
  assert.equal(keys([{ column: 'Due', due: 'past' }]), 'af', 'due today is not late');
  assert.equal(keys([{ column: 'Due', due: 7 }]), 'bc');
  assert.equal(keys([{ column: 'Amount', min: 1000 }]), 'ab');
  assert.equal(keys([{ column: 'Due', due: 7 }, { column: 'Amount', max: 900 }]), 'c');
});

test('groups: one name written two ways is one, the rest is kept, and each knows its rows', () => {
  const by = of('bars', { by: 'From' });
  assert.deepEqual(by.rows.map((r) => [r.From, r.Rows]), [['Mill', 2], ['Priya', 2], ['Slate', 2]]);
  assert.deepEqual(by.groups.get('Mill'), ['a', 'b']);
  assert.deepEqual(of('bars', { by: 'Said' }).rows, [{ Said: 'Not set', Rows: 6 }]);
  const many = Array.from({ length: 20 }, (_, i) => ({ _key: 'k' + i, From: 'V' + i }));
  const r = of('bars', { by: 'From' }, {}, many);
  assert.deepEqual([r.rows.length, r.rows.at(-1), [...r.groups.values()].flat().length], [12, { From: 'Other', Rows: 9 }, 20]);
});

test('a line has every day between, and says what had no date', () => {
  const r = of('line', { by: 'Due', open: true });
  assert.deepEqual([r.rows.length, r.rows[0], r.rows[2], r.rows.at(-1).Due, r.note], [9, { Due: '2026-12-28', Rows: 1 }, { Due: '2026-12-30', Rows: 0 }, '2027-01-05', '2 with no date']);
  assert.deepEqual(of('line', { by: 'Due', per: 'week', open: true }).rows.map((x) => x.Due), ['2026-12-28', '2027-01-04']);
  assert.deepEqual(of('line', { by: 'Due', per: 'month' }).rows.map((x) => x.Rows), [1, 2, 1]);
});

test('a line over many years ends at the latest day and says what came before', () => {
  const rows = [{ _key: 'a', Due: '2010-01-01' }, { _key: 'b', Due: '2026-12-29' }];
  const r = of('line', { by: 'Due' }, {}, rows);
  assert.deepEqual([r.rows.length, r.rows.at(-1), r.note], [60, { Due: '2026-12-29', Rows: 1 }, '1 earlier']);
  const m = of('line', { by: 'Due', per: 'month' }, {}, [{ _key: 'a', Due: '2026-11-30' }, { _key: 'b', Due: '2027-01-31' }]);
  assert.deepEqual(m.rows.map((x) => x.Due), ['2026-11-01', '2026-12-01', '2027-01-01']);
});

test('once: an identifier is its own text, an amount is its value', () => {
  const rows = [{ _key: 'a', Item: '00123', Amount: 100 }, { _key: 'b', Item: '123', Amount: 250 }, { _key: 'c', Item: '123 ', Amount: '$250.00' }];
  assert.deepEqual([of('kpi', { of: 'sum', column: 'Amount', once: ['Item'] }, {}, rows).rows[0].Amount, of('kpi', { of: 'sum', column: 'Amount', once: ['Item', 'Amount'] }, {}, rows).rows[0].Amount], [350, 350]);
});

test('ids stay with their blocks, and two never share one', () => {
  assert.deepEqual(V.withIds([{ id: 'b3' }, {}, { id: 'b3' }, { id: 'x' }, { id: 'b1' }]).map((b) => b.id), ['b3', 'b2', 'b4', 'b5', 'b1']);
});

test('a column\'s new name goes through the whole rule', () => {
  const b = { type: 'cards', view: { column: 'Amount', by: 'Amount', once: ['From', 'Amount'], where: [{ column: 'Amount', min: 1 }] }, show: ['Amount'] };
  const n = V.renamed(b, 'Amount', 'Total');
  assert.deepEqual(V.columnsOf(n).filter((c) => c === 'Amount'), []);
  assert.deepEqual(V.cleanView({ view: { of: 'sum', column: 'Amount' } }, [{ name: 'Total', from: 'Amount', type: 'money' }], 'kpi').view, { of: 'sum', column: 'Total' });
});
