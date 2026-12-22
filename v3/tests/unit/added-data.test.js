/* Columns from another report, and measures written as steps.
 *
 * Two reports that share a day are the classic way to count something twice:
 * join two sales rows to one ad row and the ad spend doubles. So these put
 * several rows on both sides and insist every total is the report's own. */
'use strict';
const { loadV3, PURE_MODULES } = require('../lib/load');
const { createReporter } = require('../lib/assert');

const R = createReporter('added data');
const { test, eq, truthy } = R;

function suite(g, { test: t = test } = {}) {
  const A = g.SiloAddedData; const M = g.SiloMetrics; const C = g.SiloChart; const S = g.SiloMeasureSteps; const F = g.SiloFormula;
  const same = (a, b) => eq(JSON.stringify(a), JSON.stringify(b));
  const rows = [
    { day: '2026-01-01', channel: 'Online', sales: 100 }, { day: '2026-01-01', channel: 'Store', sales: 300 },
    { day: '2026-01-02', channel: 'Online', sales: 200 }, { day: '2026-01-02', channel: 'Store', sales: 400 },
    { day: '2026-01-03', channel: 'Online', sales: 50 },
  ];
  const ads = [{ d: '2025-12-31T00:00:00+00:00', spend: '999' }, { d: '2026-01-01T00:00:00+00:00', spend: '40' }, { d: '2026-01-02T00:00:00+00:00', spend: '60' }];
  const set = { report_id: 'A', on: [{ base: 'day', theirs: 'd' }], columns: [{ from: 'spend', as: 'spend', label: 'Spend', semantic: 'currency' }], rows: ads };
  const sem = { day: 'date', channel: 'category', sales: 'currency', spend: 'currency' };
  const out = A.stack(rows, [set]);
  const sum = (list, f) => M.aggregate(list, f, sem[f], {}).value;
  const shape = (list, x, m) => C.shape(A.placeable(list, [x]), { x_field: x, measures: m, sort: 'x_asc' }, sem).points.map((p) => [p.label, ...m.map((k) => p.values[k])]);

  t('the added column totals what its report totals, and so does the tile\'s own', () => same([sum(out, 'spend'), sum(out, 'sales')], [100, 1050]));
  t('each day gets its own, and a day without any is blank, not zero', () => same(shape(out, 'day', ['sales', 'spend']), [['2026-01-01', 400, 40], ['2026-01-02', 600, 60], ['2026-01-03', 50, null]]));
  t('grouped by something the other report does not have, it adds no group', () => same(shape(out, 'channel', ['sales', 'spend']), [['Online', 350, null], ['Store', 700, null]]));
  t('a day the tile does not have is left out', () => truthy(!JSON.stringify(out).includes('999')));
  t('counts are the tile\'s own rows', () => {
    same([A.ownRows(out).length, M.aggregate(out, 'sales', 'currency', { aggregate: 'count' }).value], [5, 5]);
    same(M.aggregate(M.withMeasures(out, { n: { formula: 'count()' } }, { columns: C.profileColumns(out), semantics: sem }), 'n', 'number').value, 5);
  });
  t('the last row is the tile\'s own', () => same(M.aggregate(A.stack(rows.slice(0, 4), [set]), 'sales', 'currency', { aggregate: 'last' }).value, 400));
  t('one row a day puts it on that row', () => {
    const one = A.stack(rows.filter((r) => r.channel === 'Online'), [set]);
    same(one.map((r) => [r.day, r.spend]), [['2026-01-01', 40], ['2026-01-02', 60], ['2026-01-03', null]]);
    same(A.ownRows(one).length, 3);
  });
  t('a measure across both is total over total, in every group', () => {
    const m = M.withMeasures(out, { roas: { formula: 'sales / spend', semantic: 'number' } }, { columns: C.profileColumns(out), semantics: sem });
    same(M.aggregate(m, 'roas', 'number').value, 10.5);
    same(shape(m, 'day', ['roas']).map((p) => p[1]), [10, 10, null]);
  });
  t('two sets sit side by side', () => {
    const two = A.stack(rows, [set, { on: [{ base: 'channel', theirs: 'c' }], columns: [{ from: 'visits', as: 'visits' }], rows: [{ c: 'online', visits: 7 }, { c: 'Store', visits: 9 }] }]);
    same([sum(two, 'spend'), sum(two, 'visits'), sum(two, 'sales')], [100, 16, 1050]);
    same(shape(two, 'channel', ['visits']), [['Online', 7], ['Store', 9]]);
  });

  t('the query totals the report, and a trailing comment cannot swallow it', () => {
    const sql = A.totalSql('select * from ads -- all of them;', set);
    truthy(/sum\(nullif\("spend"::text, ''\)::numeric\) as "spend"/.test(sql) && /group by "d"/.test(sql) && /them;?\n\) as added/.test(sql), sql);
    truthy(A.totalSql('select 1;', { on: [{ theirs: 'a"b' }], columns: [{ from: 'x' }] }).includes('"a""b"'));
  });
  t('reports are lined up by what they hold, not what it is called', () => {
    const ways = A.waysToMatch(rows, ads, { across: 'day' });
    same(ways.map((w) => [w.on, w.hit, w.of]), [[[{ base: 'day', theirs: 'd' }], 2, 3]]);
    same(A.waysToMatch(rows, [{ size: 'XL', n: 1 }]), []);
    const both = A.waysToMatch(rows, rows.map((r) => ({ when: r.day, channel: r.channel, n: 1 })), { across: 'day' });
    same(both[0].on.map((p) => p.theirs), ['when', 'channel']);
  });
  t('only columns that add up are offered', () => same(A.addable([{ d: '2026-01-01', spend: 5, roas: 2.5, ctr: 0.1 }, { d: '2026-01-02', spend: 6, roas: 2, ctr: 0.2 }],
    { spend: { semantic: 'currency' }, roas: { semantic: 'number' }, ctr: { semantic: 'fraction' } }).map((c) => c.from).filter((n) => n !== 'roas'), ['spend']));
  t('a name the tile already uses is not taken', () => same(A.named([{ from: 'sales', label: 'Sales' }], ['day', 'Sales'], 'Ads').map((c) => [c.as, c.label]), [['sales_2', 'Sales (Ads)']]));

  // ── Steps ──
  t('steps and formula say the same thing both ways', () => {
    for (const f of ['net_sales / orders', '[Net sales] / total([Net sales])', 'sum(sales, channel = "Online") / sales', '((a + b) - c) * {{growth}}', 'average(x) * 12', 'max(x) - min(x)', 'total(sum(s, c = "O"))']) {
      const steps = S.fromFormula(f);
      truthy(steps, f);
      same(F.parse(S.toFormula(steps)).ast, F.parse(f).ast);
    }
  });
  t('what steps cannot say is left as a formula', () => {
    for (const f of ['if(a > 1, b, c)', 'a / (b + c)', 'sum(a, b = "x", c = "y")', 'sum(a, b > 2)', 'round(a / b, 1)', 'a * 5%']) same([f, S.fromFormula(f)], [f, null]);
  });
  t('an unfinished step writes nothing', () => same([S.toFormula([{ agg: 'sum', field: '' }]), S.toFormula([{ agg: 'sum', field: 'a' }, { op: '*', input: 'k', isNew: true, value: '' }])], ['', '']));
  t('steps are worked left to right', () => {
    const f = S.toFormula([{ agg: 'sum', field: 'a' }, { op: '+', agg: 'sum', field: 'b' }, { op: '*', number: 2 }]);
    same(M.aggregate(M.withMeasures([{ a: 1, b: 3 }], { m: { formula: f } }, { columns: C.profileColumns([{ a: 1, b: 3 }]), semantics: { a: 'count', b: 'count' } }), 'm', 'number').value, 8);
  });
  t('ready-made measures all parse, and read across reports first', () => {
    const list = S.readyMade({ main: 'sales', split: { field: 'channel', value: 'Online', label: 'Online' }, columns: [{ name: 'sales', label: 'Sales', semantic: 'currency', group: 'own' },
      { name: 'orders', label: 'Orders', semantic: 'count', group: 'own' }, { name: 'spend', label: 'Spend', semantic: 'currency', group: 'set0' }] });
    same(list.slice(0, 3).map((m) => m.label), ['Sales per $1 of Spend', 'Spend % of Sales', 'Sales per order']);
    for (const m of list) truthy(!F.parse(S.toFormula(m.steps)).error, m.label);
  });
  t('renaming follows a name, and nothing else', () => {
    same(F.rename('[Net margin] / sales + sum(x, c = "Net margin") * {{net}}', 'Net margin', 'Margin'), 'Margin / sales + sum(x, c = "Net margin") * {{net}}');
    same(F.rename('profit / net_profit - sum(PROFIT, c = "profit")', 'profit', 'Gross profit'), '[Gross profit] / net_profit - sum([Gross profit], c = "profit")');
    same(F.rename('sum(sum)', 'sum', 'Total'), 'sum([Total])'.replace('[Total]', F.nameIn('Total')));
  });
}
suite(loadV3(PURE_MODULES));

const MUTATIONS = [
  ['metrics.js', 'global.SiloAddedData.ownRows(rows) : rows).length', 'rows : rows).length', 'added rows counted'],
  ['added-data.js', 'if (!at) continue;', 'if (!at) { out.push({ [ADDED]: mark, [EXTRA]: true, day: r.d, spend: Number(r.spend) }); continue; }', 'days the tile does not have'],
  ['added-data.js', '|| fields.every((f) => !f || f in r)', '|| true', 'a blank group appears'],
  ['added-data.js', 'if (midnight) return midnight[1];', '', 'timestamps never match dates'],
  ['added-data.js', 'at.length === 1);', 'true);', 'extras folded on to one row'],
  ['added-data.js', "\\n) as added", ') as added', 'a comment swallows the query'],
  ['measure-steps.js', 'i > 1 ? `(${text})` : text', 'text', 'order of steps lost'],
  ['formula.js', '/"[^"]*"|\\{', '/\\{', 'quoted text renamed'],
];
for (const [file, from, to, why] of MUTATIONS) {
  test(`breaking it is noticed: ${why}`, () => {
    let hit = false; let caught = 0;
    const g = loadV3(PURE_MODULES, (src, f) => { if (f !== file || !src.includes(from)) return src; hit = true; return src.replace(from, () => to); });
    suite(g, { test: (_n, fn) => { try { fn(); } catch (e) { caught += 1; } } });
    truthy(hit, 'the mutation found its line');
    truthy(caught > 0, 'some check failed');
  });
}
process.exit(R.summary().fail ? 1 : 0);
