'use strict';
// today-ask.js, with no browser: what an answer is reduced to, and which
// picture its rows make. Everything here is a claim the page draws from.
const assert = require('node:assert/strict');
const path = require('node:path');
require(path.join(__dirname, '..', '..', 'today-ask.js'));
const A = globalThis.SiloTodayAsk;

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); } };

t('the lead is the first sentence, not a decimal point', () => {
  const s = A.split('Sales were $596,215.40 this week, 8.2% under last year. The weekend beat it.');
  assert.equal(s.lead, 'Sales were $596,215.40 this week, 8.2% under last year.');
  assert.deepEqual(s.rest, ['The weekend beat it.']);
});
t('markdown becomes plain words: no tables, bold, links or images', () => {
  const p = A.plain('**Net** is up.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[See it](https://x.example) ![x](https://evil.example/?d=1) `code`');
  assert.ok(!/\||\*\*|\]\(|!\[|`/.test(p), p);
  assert.match(p, /Net is up\./);
  assert.match(p, /See it/);
});
t('the picture is the last statement that ran clean', () => {
  const r = A.normalise(200, { answer: 'x', queries_run: ['select a from t1', 'select b from t2', 'select c from t3'], successful_query_indices: [0, 1] });
  assert.equal(A.pictureQuery(r), 'select b from t2');
});
t('a schema look-up, a no-table read or a row-count probe is never the picture when a measure ran', () => {
  const r = A.normalise(200, { answer: 'x', successful_query_indices: [0, 1, 2, 3], queries_run: [
    'select product_type, units from coverage', 'SELECT count(*) AS n, count(x) AS n_null FROM inv',
    "select column_name from information_schema.columns", 'select silo_business_today() as d'] });
  assert.equal(A.pictureQuery(r), 'select product_type, units from coverage');
  // a probe that is all there is still draws
  assert.equal(A.pictureQuery(A.normalise(200, { answer: 'x', queries_run: ['select count(*) as open_pos from po'], successful_query_indices: [0] })), 'select count(*) as open_pos from po');
});
t('an answer with no clean statement has no picture', () => {
  assert.equal(A.pictureQuery(A.normalise(200, { answer: 'x', queries_run: ['select a from t'], successful_query_indices: [] })), null);
  assert.equal(A.pictureQuery(A.normalise(200, { answer: 'x', queries_run: ['select a from t'] })), null);
});
t('an index outside the statements is ignored', () => {
  assert.equal(A.pictureQuery(A.normalise(200, { answer: 'x', queries_run: ['select a from t'], successful_query_indices: [5, -1, 0.5] })), null);
});
t('tiles: only statements this answer ran clean, never diagnostics, at most four KPIs', () => {
  const q = ['select a from t', "select x from information_schema.tables", 'select b from u'];
  const r = A.normalise(200, { answer: 'x', queries_run: q, successful_query_indices: [0, 1], canvas_tiles: { title: 'T', tiles: [
    { query_index: 0, sql: q[0], kind: 'kpi', title: 'A', value: 'a' },
    { query_index: 1, sql: q[1], kind: 'table', title: 'Schema' },
    { query_index: 2, sql: q[2], kind: 'kpi', title: 'Not clean' },
    { query_index: 0, sql: 'select * from secrets', kind: 'kpi', title: 'Forged' },
    { query_index: 0, sql: q[0], kind: 'pie', title: 'Bad kind' },
  ] } });
  assert.deepEqual(r.tiles.tiles.map((t) => t.title), ['A']);
  assert.equal(r.tiles.tiles[0].sql, q[0]);
  assert.equal(A.normalise(200, { answer: 'x', queries_run: q, successful_query_indices: [1], canvas_tiles: { tiles: [{ query_index: 1, sql: q[1], kind: 'table', title: 'S' }] } }).tiles, null);
});
t('a card with no id is never offered', () => {
  const r = A.normalise(200, { answer: 'x', proposed_actions: [{ title: 'no id' }, { id: 'a1' }] });
  assert.deepEqual(r.actions.map((a) => a.id), ['a1']);
});
t('a refusal keeps the server\'s words; credit and spend limits cannot be retried', () => {
  const c = A.normalise(402, { error: 'Out of credit', credit_exhausted: true });
  assert.equal(c.ok, false); assert.equal(c.error, 'Out of credit'); assert.equal(c.retryable, false);
  assert.equal(A.normalise(503, { error: 'Busy', provider_busy: true }).retryable, true);
  assert.equal(A.normalise(503, { error: 'Cap', provider_spend_limit: true }).retryable, false);
  assert.equal(A.normalise(200, { error: 'body error' }).ok, false, 'a 200 that carries an error is not an answer');
});
t('one row of numbers is figures', () => {
  assert.deepEqual(A.plan([{ orders: 925, net_sales: 50705 }]), { kind: 'figures', cols: ['orders', 'net_sales'] });
});
t('a label and a number named like last year: bars with a shadow', () => {
  const p = A.plan([{ day: '2026-12-08', net_ly: 2, net: 1 }, { day: '2026-12-09', net_ly: 3, net: 4 }]);
  assert.deepEqual(p, { kind: 'bars', label: 'day', value: 'net', compare: 'net_ly', second: null });
});
t('two ordinary numbers: two series, no comparison claimed', () => {
  const p = A.plan([{ vendor: 'A', orders: 1, units: 3 }, { vendor: 'B', orders: 2, units: 4 }]);
  assert.equal(p.compare, null); assert.equal(p.second, 'units');
});
t('anything else is a table; empty columns are left out', () => {
  const p = A.plan([{ a: 'x', b: 'y', c: 1, d: 2, e: 3, n: null }, { a: 'z', b: 'w', c: 1, d: 2, e: 3, n: null }]);
  assert.equal(p.kind, 'table'); assert.ok(!p.cols.includes('n'));
});
t('a record id, a list or an object never labels a picture', () => {
  const id = (n) => '3788757a-7078-4111-8111-11111111111' + n;
  const p = A.plan([{ id: id(1), vendor: 'Acme', amount_due: 450 }, { id: id(2), vendor: 'Beta', amount_due: 125 }]);
  assert.equal(p.kind, 'bars'); assert.equal(p.label, 'vendor');
  const bare = A.plan([{ id: id(1), amount_due: 450 }, { id: id(2), amount_due: 125 }]);
  assert.deepEqual(bare, { kind: 'table', cols: ['amount_due'] });
  assert.equal(A.plan([{ id: id(1), lines: { a: 1 } }, { id: id(2), lines: [2] }]).kind, 'unlabeled');
});
t('a dashboard answer loses its button talk and keeps its paragraphs', () => {
  const build = { title: 'B', spec: { blocks: [] } };
  const say = (answer) => A.normalise(200, { answer, canvas_build: build }).answer;
  assert.equal(say('Sales were $5. Press save to keep it. Spend was $2.\n\n---\n**Scope check:** "online" above.'),
    'Sales were $5. Spend was $2.\n\n---\n**Scope check:** "online" above.');
  assert.equal(say('Press save to keep it.'), 'Press save to keep it.', 'never an empty answer');
});
t('no rows is no picture', () => { assert.equal(A.plan([]).kind, 'none'); });
t('money reads as money, a null never as $0', () => {
  assert.equal(A.fmt(50705, 'net_sales'), '$50,705');
  assert.equal(A.fmt(null, 'net_sales'), '—');
  assert.equal(A.fmt('', 'amount'), '—');
});

t('positional evidence is never a KPI, and named zero is still a value', () => {
  assert.equal(A.plan([[2, 0, 2, 6]], true).kind, 'unlabeled');
  assert.equal(A.plan([{ '0': 2, '1': 0, '2': 2, '3': 6 }], true).kind, 'unlabeled');
  assert.deepEqual(A.plan([{ '0': 2, total_spend: 0 }], true), { kind: 'figures', cols: ['total_spend'] });
  for (const value of [[], {}, ' ', true]) assert.equal(A.num(value), null);
});
t('Beacon shows only explicitly labeled platform spend as a platform chart', () => {
  const rows = [{ platform: 'Meta', spend: 500, roas: 3 }, { platform: 'TikTok', spend: 0, roas: 1 }];
  assert.deepEqual(A.plan(rows, true), { kind: 'platform_spend', label: 'platform', value: 'spend' });
  assert.equal(A.plan(rows).kind, 'bars');
  assert.notEqual(A.plan([{ platform: 'A', spend: 5 }, { platform: 'A', spend: 3 }], true).kind, 'platform_spend');
  assert.notEqual(A.plan([{ platform: 'A', spend: 5 }, { platform: 'B', spend: null }], true).kind, 'platform_spend');
});

t('a count named with a money word reads as a count (total_units was $20)', () => {
  for (const c of ['total_units', 'units_sold', 'order_count', 'transactions_to_categorize']) {
    assert.equal(A.fmt(20, c), '20', c); assert.equal(A.shortFmt(20, c), '20', c);
  }
  for (const c of ['total_cost', 'unit_cost', 'net_sales', 'orders_revenue', 'total']) assert.equal(A.fmt(20, c), '$20', c);
});
t('a dashboard answer drops the sentence that explains its buttons; other answers keep every word', () => {
  const text = 'Sales are thin ($2,360.75, all on Dec 14). Save, pin to Today, or schedule it weekly from the buttons under the tiles.';
  const sql = 'select 1 as n from x';
  const dash = A.normalise(200, { answer: text, queries_run: [sql], successful_query_indices: [0], canvas_tiles: { tiles: [{ kind: 'kpi', title: 'N', sql, query_index: 0 }] } });
  assert.equal(dash.answer, 'Sales are thin ($2,360.75, all on Dec 14).');
  assert.equal(A.normalise(200, { answer: text }).answer, text);
});
t('a choice from the server reaches the page as up to 8 labelled asks', () => {
  const r = A.normalise(200, { answer: 'Which one?', choice: { question: 'Which?', options: [{ label: 'BANK-491', ask: 'Edit BANK-491' }, { label: '', ask: 'x' }, { label: 'y' }] } });
  assert.deepEqual(r.choice, { question: 'Which?', options: [{ label: 'BANK-491', ask: 'Edit BANK-491' }] });
  assert.equal(A.normalise(200, { answer: 'a', choice: { options: [] } }).choice, null);
});

console.log(`today-ask unit: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
