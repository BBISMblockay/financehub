import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TILES_TOOL, TILES_RULE, cleanTiles, isDiagnosticSql, tilesResultText } from './canvas-tiles-lib.mjs';

const RUN = [
  "select table_name from information_schema.tables where table_name ilike '%sales%'",
  'select silo_business_yesterday() as d',
  'select day_date, sum(total_net_sales) net from sales_by_day group by 1 order by 1',
  'select sum(spend) spend from marketing_kpis_daily where day_date >= silo_business_yesterday() - 6',
  'select po_name, expected_arrival_date from v_po_incoming_summary order by 2 limit 12',
  'select broken from nowhere',
];
const LOG = RUN.map((sql, i) => ({ result_id: 'R' + (i + 1), sql, ok: i !== 5 }));

test('a tile carries the statement that ran, never one from the model', () => {
  const out = cleanTiles({ title: 'Business this week', tiles: [
    { result_id: 'R3', title: 'Net sales by day', kind: 'line', label: 'day_date', value: 'net', sql: 'drop table x' },
  ] }, LOG, RUN);
  assert.equal(out.tiles.length, 1);
  assert.equal(out.tiles[0].sql, RUN[2]);
  assert.equal(out.tiles[0].query_index, 2);
  assert.equal(out.tiles[0].label, 'day_date');
});

test('schema look-ups, no-FROM probes, failed and unknown results are never tiles', () => {
  const out = cleanTiles({ title: 't', tiles: [
    { result_id: 'R1', title: 'Tables', kind: 'table' },
    { result_id: 'R2', title: 'Date', kind: 'kpi' },
    { result_id: 'R6', title: 'Broken', kind: 'kpi' },
    { result_id: 'R9', title: 'Made up', kind: 'kpi' },
    { result_id: 'R4', title: 'Ad spend 7d', kind: 'kpi', value: 'spend', format: 'money' },
  ] }, LOG, RUN);
  assert.deepEqual(out.tiles.map((t) => t.title), ['Ad spend 7d']);
  assert.equal(cleanTiles({ title: 't', tiles: [{ result_id: 'R1', title: 'x', kind: 'table' }] }, LOG, RUN), null);
});

test('kpis lead, then charts, then tables; at most four kpis; bad column names dropped', () => {
  const tiles = [
    { result_id: 'R5', title: 'Late POs', kind: 'table' },
    { result_id: 'R3', title: 'Sales', kind: 'bars', value: 'net; drop' },
    ...[1, 2, 3, 4, 5].map((n) => ({ result_id: 'R4', title: 'K' + n, kind: 'kpi' })),
  ];
  const out = cleanTiles({ title: 't', tiles }, LOG, RUN);
  assert.deepEqual(out.tiles.map((t) => t.kind), ['kpi', 'kpi', 'kpi', 'kpi', 'bars', 'table']);
  assert.equal(out.tiles[4].value, undefined);
  const five = cleanTiles({ title: 't', tiles: [1, 2, 3, 4, 5].map((n) => ({ result_id: 'R4', title: 'K' + n, kind: 'kpi' })) }, LOG, RUN);
  assert.equal(five.tiles.length, 4);
});

test('diagnostics are recognised through comments and case', () => {
  assert.equal(isDiagnosticSql('/* x */ SELECT * FROM Information_Schema.columns'), true);
  assert.equal(isDiagnosticSql('select relname from pg_class'), true);
  assert.equal(isDiagnosticSql('select 1'), true);
  assert.equal(isDiagnosticSql('select sum(x) from t -- information_schema'), false);
});

test('the tool and the rule never send the person elsewhere', () => {
  assert.equal(TILES_TOOL.name, 'show_canvas_tiles');
  assert.match(TILES_RULE, /Never say you cannot build or save a dashboard/);
  assert.match(TILES_RULE, /Never scan raw order or line tables/);
  assert.match(tilesResultText(null), /No tile was drawn/);
});

test('the Beacon canvas offers the build tool, not tiles; old tiles still render from an earlier chat', () => {
  const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  assert.match(src, /const tilesOffered = isBeaconCanvas && !trackerRequest;/);
  assert.match(src, /if \(tilesOffered && !actionMode\) requestTools\.push\(BUILD_TOOL\);/);
  assert.doesNotMatch(src, /requestTools\.push\(TILES_TOOL\)/);
  assert.match(src, /canvasBuild \? \{ canvas_build:/);
  assert.match(src, /cleanBuild\(use\.input, \{ queryLog, queriesRun, appReads/);
});

test('a board carries up to four next asks, each with a label and the ask it runs', () => {
  const log = [{ result_id: 'R1', ok: true }];
  const run = ['select sum(net_sales) as net_sales from sales_by_day'];
  const out = cleanTiles({ title: 'B', tiles: [{ result_id: 'R1', title: 'Sales', kind: 'kpi' }],
    next: [{ label: 'Categorize 24', ask: 'Categorize the 24 bank transactions' }, { label: '', ask: 'x' }, { label: 'y' },
      { label: 'A', ask: 'a' }, { label: 'B', ask: 'b' }, { label: 'C', ask: 'c' }, { label: 'D', ask: 'd' }] }, log, run);
  assert.deepEqual(out.next.map((n) => n.label), ['Categorize 24', 'A', 'B', 'C']);
  assert.equal('next' in cleanTiles({ title: 'B', tiles: [{ result_id: 'R1', title: 'Sales', kind: 'kpi' }] }, log, run), false);
  assert.match(tilesResultText(out), /never mention the buttons/);
  assert.match(TILES_RULE, /Never mention those buttons/);
});
