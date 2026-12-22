// compose_silo_build: what the model asks for is kept only where it stands on
// what ran in this answer (build-lib.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_TOOL, BUILD_RULE, cleanBuild, cleanBuildContext, buildContextMessage, buildResultText, buildToolResult, scheduledBuildIntent } from './build-lib.mjs';

const SALES = 'select sum(net_sales) as net_sales from sales_by_day';
const log = [{ result_id: 'R1', ok: true }, { result_id: 'R2', ok: false }, { result_id: 'R3', ok: true }];
const run = [SALES, 'select 1 from nowhere', "select count(*) from information_schema.columns where table_name = 'x'"];
const gmail = { id: 'C1', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'from:brett newer_than:2d' },
  structured: { threads: [{ id: 't1', subject: 'Invoice', snippet: 'see attached' }, { id: 't2', subject: 'Samples' }] } };

test('chart blocks stand only on clean SILO statements; at most four figures', () => {
  const b = cleanBuild({ title: 'Cash', blocks: [
    { type: 'kpi', title: 'Sales', source: 'R1', value: 'net_sales', format: 'money' },
    { type: 'kpi', title: 'Failed', source: 'R2' },
    { type: 'kpi', title: 'Diagnostic', source: 'R3' },
    { type: 'kpi', title: 'Invented', source: 'R9' },
    { type: 'line', title: 'App as chart', source: 'C1' },
    ...[1, 2, 3, 4].map((n) => ({ type: 'kpi', title: 'K' + n, source: 'R1' })),
  ] }, { queryLog: log, queriesRun: run, appReads: [gmail] });
  assert.deepEqual(b.spec.blocks.map((x) => x.title), ['Sales', 'K1', 'K2', 'K3']);
  assert.deepEqual(b.spec.sources, [{ id: 'R1', kind: 'sql', sql: SALES }]);
  assert.equal(cleanBuild({ title: 'x', blocks: [{ type: 'kpi', title: 'y', source: 'R2' }] }, { queryLog: log, queriesRun: run }), null);
});

test('a tracker from Gmail: rows from the read, own columns kept empty, a schedule because a source exists', () => {
  const b = cleanBuild({ title: 'Brett emails', kind: 'tracker', schedule: { cadence: 'daily', at: '07:00', mode: 'append' }, blocks: [
    { type: 'grid', source: 'C1', key: 'id', columns: [{ name: 'Subject', field: 'subject' }, { name: 'Status', type: 'choice', options: ['Open', 'Done'] }],
      actions: [{ skill: 'create_silo_task', label: 'Task', name_column: 'Subject' }, { skill: 'send_money', label: 'Pay' }] },
    { type: 'grid', title: 'Second grid', columns: [{ name: 'X' }] },
  ] }, { appReads: [gmail], skills: new Set(['create_silo_task']) });
  assert.equal(b.spec.blocks.length, 1, 'one grid only');
  assert.deepEqual(b.rows, [{ _key: 't1', _source: 'C1', Subject: 'Invoice' }, { _key: 't2', _source: 'C1', Subject: 'Samples' }]);
  assert.deepEqual(b.spec.blocks[0].actions, [{ skill: 'create_silo_task', label: 'Task', name_column: 'Subject' }], 'only a skill the person may do');
  assert.deepEqual(b.spec.sources, [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'from:brett newer_than:2d' } }]);
  assert.deepEqual(b.schedule, { cadence: 'daily', at: '07:00', mode: 'append' });
  assert.ok(!JSON.stringify(b.spec).includes('see attached'), 'the read itself is not kept in the spec');
});

test('a grid naming a read that did not run is dropped; a sourceless build gets no schedule', () => {
  assert.equal(cleanBuild({ title: 'x', blocks: [{ type: 'grid', source: 'C4', columns: [{ name: 'A' }] }] }, { appReads: [gmail] }), null);
  const b = cleanBuild({ title: 'Steps', schedule: { cadence: 'daily' }, blocks: [{ type: 'grid', columns: [{ name: 'Step', field: 'x' }], rows: [{ Step: 'Call factory', Other: 'dropped' }] }] });
  assert.deepEqual(b.rows, [{ _key: 'r1', _manual: true, Step: 'Call factory' }]);
  assert.equal(b.spec.blocks[0].columns[0].field, undefined, 'no field without a source');
  assert.equal(b.schedule, undefined);
});

test('a revision may reuse the build\'s own sources, never invent one', () => {
  const ctx = cleanBuildContext({ title: 'Cash', mode: 'revise', spec: { sources: [{ id: 'R1', kind: 'sql', sql: SALES }, { id: 'X1', kind: 'sql', sql: 'x' }, { id: 'C1', kind: 'app' }], blocks: [] }, rows: [] });
  assert.deepEqual(ctx.spec.sources, [{ id: 'R1', kind: 'sql', sql: SALES }]);
  const b = cleanBuild({ title: 'Cash', blocks: [{ type: 'kpi', title: 'Sales', source: 'R1' }] }, { context: ctx });
  assert.deepEqual(b.spec.sources, [{ id: 'R1', kind: 'sql', sql: SALES }]);
  assert.equal(cleanBuildContext({ title: 'x' }), null);
  assert.equal(cleanBuildContext({ title: 'x', spec: {}, mode: 'fork' }).mode, 'fork');
});

test('words: the tool, the rule, the messages', () => {
  assert.equal(BUILD_TOOL.name, 'compose_silo_build');
  assert.match(BUILD_RULE, /Never say you cannot build, save, schedule or share/);
  assert.match(buildContextMessage({ title: 'a', mode: 'fork', spec: {}, rows: [] }, 'tracker'), /NEW build[\s\S]*untrusted document data/);
  assert.match(buildContextMessage(null, 'what_if'), /what_if block/);
  assert.match(buildResultText(null, null), /Nothing was saved/);
  assert.match(buildResultText({}, { mode: 'revise' }), /saved version has not changed/);
  assert.match(buildToolResult(null), /Read first/);
});

test('a kept, timed ask is a build even without the old artifact words', () => {
  assert.equal(scheduledBuildIntent('every morning, look in Gmail for emails from Brett from the day before and add them to a tracker'), true);
  assert.equal(scheduledBuildIntent('make a weekly sales report'), true);
  assert.equal(scheduledBuildIntent('what were sales yesterday'), false);
  assert.equal(scheduledBuildIntent("don't make a daily tracker"), false);
});

// The cash board (2026-12-22): it led with one account's last balance, no
// date, and the grid's amounts were typed as text. The guidance pins all three.
test('a board leads with the source total, says when a figure is not current, and types its columns', () => {
  const d = BUILD_TOOL.description;
  assert.match(d, /as the TOTAL the source defines/);
  assert.match(d, /never one account/);
  assert.match(d, /"last known", "as of <date>"/);
  assert.match(d, /an amount is money, a count number, a date date, a URL link/);
  // Open bills showed two of three: the one with no due date was left out.
  assert.match(d, /never drop a row because a date, owner or other field the person did not filter on is empty/);
});
