// compose_silo_build: what the model asks for is kept only where it stands on
// what ran in this answer (build-lib.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BUILD_TOOL, buildToolFor, viewsOn, briefsOn, BUILD_RULE, RECORD_KEYS, cleanBuild, cleanBuildContext, boundRead, buildContextMessage, revisionOf, buildResultText, buildToolResult, scheduledBuildIntent } from './build-lib.mjs';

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
  assert.deepEqual(ctx.spec.sources, [{ id: 'S1', kind: 'sql', sql: SALES }], 'under its own name, so this answer\'s R1 is another read');
  const b = cleanBuild({ title: 'Cash', blocks: [{ type: 'kpi', title: 'Sales', source: 'S1' }] }, { context: ctx });
  assert.deepEqual(b.spec.sources, [{ id: 'S1', kind: 'sql', sql: SALES }]);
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

test('the tool publishes the calculation\'s shape, and a block that is not made is named with its reason', () => {
  const calc = BUILD_TOOL.input_schema.properties.blocks.items.properties.calculation;
  assert.deepEqual(Object.keys(calc.properties).sort(), ['inputs', 'outputs', 'steps']);
  assert.ok(calc.properties.steps.items.properties.op.enum.includes('subtract'));
  const leftOut = [];
  const b = cleanBuild({ title: 'Margin', blocks: [
    { type: 'notes', title: 'Assumptions', text: 'Freight unknown' },
    { type: 'what_if', title: 'Freight calculator', calculation: { inputs: [], steps: [], outputs: [] } },
    { type: 'kpi', title: 'Sales', source: 'R2' },
  ] }, { queryLog: log, queriesRun: run, leftOut });
  assert.deepEqual(b.spec.blocks.map((x) => x.type), ['notes']);
  assert.deepEqual(leftOut.map((x) => x.title), ['Freight calculator', 'Sales']);
  const told = JSON.parse(buildToolResult(b, leftOut));
  assert.match(told.not_made[0], /Freight calculator \(what_if\): inputs must be a list/);
  assert.match(told.next_step, /WITHOUT .*Call compose_silo_build again/);
  assert.match(JSON.parse(buildToolResult(b, leftOut, false)).next_step, /Do not call it again/);
  assert.match(JSON.parse(buildToolResult(null, leftOut, false)).next_step, /Do not call it again/);
  assert.match(buildResultText(b, null, leftOut), /Not included: Freight calculator, Sales\.$/);
  assert.doesNotMatch(buildResultText(b, null), /Not included/);
});

test('every block asked for is either made or named: over the limit, empty, or of a type there is none of', () => {
  const notes = (n) => Array.from({ length: n }, (_, i) => ({ type: 'notes', title: 'Note ' + (i + 1), text: 'x' }));
  const made = (blocks) => { const leftOut = []; const b = cleanBuild({ title: 'Plan', blocks }, { leftOut }); return { b, leftOut }; };
  const over = made(notes(18));
  assert.equal(over.b.spec.blocks.length, 10);
  assert.deepEqual(over.leftOut.map((x) => x.title), notes(18).slice(10).map((x) => x.title));
  assert.match(over.leftOut[0].why, /at most 10 blocks/);
  assert.match(buildResultText(over.b, null, over.leftOut), /Not included: Note 11, Note 12, Note 13, Note 14 and 4 more\.$/);
  assert.equal(BUILD_TOOL.input_schema.properties.blocks.maxItems, 10);
  assert.deepEqual(made([...notes(1), { type: 'checklist', title: 'Steps', items: [] }, { type: 'notes', title: 'Blank', text: ' ' }, { type: 'map', title: 'Stores' }]).leftOut.map((x) => x.title),
    ['Steps', 'Blank', 'Stores']);
});

test('a row that is a record carries the column the canvas opens it by', () => {
  const sql = readFileSync(new URL('../../migrations/20261223020000_work_on_board_rows.sql', import.meta.url), 'utf8');
  for (const [kind, col] of Object.entries(RECORD_KEYS)) {
    assert.ok(sql.includes(`'${col}'`), `${col} is a key column`);
    assert.ok(BUILD_TOOL.description.includes(`${kind}: ${col}`), kind);
  }
});

test('a change keeps the rows it was shown: their keys, their unsaid cells, and a new row never takes one', () => {
  const context = cleanBuildContext({ title: 'Steps', mode: 'revise', spec: { sources: [], blocks: [{ type: 'grid', columns: [{ name: 'Step' }, { name: 'Notes' }] }] },
    rows: [{ _key: 'r1', Step: 'One', Notes: 'typed' }, { _key: 'r2', Step: 'Two', Notes: '' }] });
  const b = cleanBuild({ title: 'Steps', blocks: [{ type: 'grid', columns: [{ name: 'Step' }, { name: 'Notes' }], remove_rows: ['r2', 'never-shown'],
    rows: [{ Step: 'New' }, { Step: 'One' }, { _key: 'r2', Step: 'Two', Notes: '' }] }] }, { context });
  assert.ok(!['r1', 'r2'].includes(b.rows[0]._key));
  assert.deepEqual(b.rows.slice(1).map((r) => [r._key, r.Notes]), [['r1', 'typed'], ['r2', '']]);
  assert.deepEqual(b.removed_rows, ['r2']);
});

test('the same app read keeps the key its rows are known by, while it still names each row once', () => {
  const context = (key) => cleanBuildContext({ title: 'Mail', mode: 'revise', rows: [], spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: {} }], blocks: [{ type: 'grid', source: 'C1', key, columns: [{ name: 'Subject', field: 'subject' }] }] } });
  const ask = (ctx) => cleanBuild({ title: 'Mail', blocks: [{ type: 'grid', source: 'C1', key: 'subject', columns: [{ name: 'Subject', field: 'subject' }] }] }, { appReads: [gmail], context: ctx });
  assert.deepEqual(ask(context('id')).rows.map((r) => r._key), ['t1', 't2']);
  assert.equal(ask(context('id')).spec.blocks[0].key, 'id');
  assert.equal(ask(context('snippet')).spec.blocks[0].key, 'subject', 'one row has no snippet');
});

test('an answer says which saved build it changed; the model is not sent the ids', () => {
  const id = '0c95a77f-a1ce-41e0-b324-33bcde467fe3';
  const ctx = cleanBuildContext({ title: 'Mail', mode: 'revise', id, version: 4, spec: { asks: ['r-1'], sources: [], blocks: [] }, rows: [] });
  assert.deepEqual(revisionOf(ctx), { revision: 'revise', build_id: id, build_version: 4 });
  assert.ok(!/0c95a77f|r-1/.test(buildContextMessage(ctx, 'tracker')));
  assert.deepEqual(revisionOf(cleanBuildContext({ title: 'Mail', spec: {}, id: 'not-an-id' })), { revision: 'revise' });
  assert.deepEqual(revisionOf(null), {});
});

// ── Trackers that fill themselves ─────────────────────────────────────────
const FULL = { connection: 'Gmail', tool: 'get_message', arguments: { id: 't1', format: 'full' }, structured: { payload: { body: 'Please ship by Friday' } } };
const MAILGRID = (over = {}) => ({ title: 'Mail', blocks: [{ type: 'grid', source: 'C1', key: 'id', columns: [{ name: 'Subject', field: 'subject' },
  { name: 'Action', fill: 'What to do' }, { name: 'Status', type: 'choice', options: ['New', 'Done'], start: 'New' }], ...over }] });

test('a new build\'s rows start with their values and wait for what SILO fills; the order is kept', () => {
  const b = cleanBuild(MAILGRID({ sort: { column: 'Status' } }), { appReads: [gmail] });
  assert.deepEqual(b.spec.blocks[0].columns, [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Action', type: 'text', fill: 'What to do' }, { name: 'Status', type: 'choice', options: ['New', 'Done'], start: 'New' }]);
  assert.deepEqual([b.rows[0].Status, b.rows[0]._due], ['New', { n: 0 }]);
  assert.deepEqual(b.spec.blocks[0].sort, { column: 'Status', dir: 'asc' });
  assert.equal(cleanBuild(MAILGRID({ sort: { column: 'Nope' } }), { appReads: [gmail] }).spec.blocks[0].sort, undefined);
});

test('a second read is kept only when that tool answered here with text at that path', () => {
  const detail = { tool: 'get_message', argument: 'id', text: 'payload.body' };
  const of = (d, reads) => { const left = []; const b = cleanBuild(MAILGRID({ detail: d }), { appReads: reads, leftOut: left }); return [b.spec.blocks[0].detail, left.length]; };
  assert.deepEqual(of(detail, [gmail, FULL]), [{ ...detail, arguments: { format: 'full' } }, 0]);
  for (const [d, reads] of [[detail, [gmail]], [{ ...detail, text: 'snippet' }, [gmail, FULL]], [detail, [gmail, { ...FULL, connection: 'Other' }]], [{ ...detail, argument: 'q' }, [gmail, FULL]]]) assert.deepEqual(of(d, reads), [undefined, 1]);
});

test('a change says nothing of a start, a fill, an order or the second read: they stay; an empty one goes', () => {
  const was = { title: 'Mail', mode: 'revise', id: 'aaaaaaaa-0000-4000-8000-000000000001', version: 2, rows: [{ _key: 't1', Subject: 'A', Action: 'Pay', _full: 'secret body', _ai: { Action: 'Pay' }, _due: { n: 0 } }],
    spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: {} }], blocks: [{ type: 'grid', source: 'C1', key: 'id', sort: { column: 'Status', dir: 'desc' }, detail: { tool: 'get_message', argument: 'id', text: 'payload.body' },
      columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Action', type: 'text', fill: 'What to do' }, { name: 'Status', type: 'choice', options: ['New', 'Done'], start: 'New' }] }] } };
  const context = cleanBuildContext(was);
  assert.deepEqual(context.rows, [{ _key: 't1', Subject: 'A', Action: 'Pay' }], 'the full text and SILO\'s marks are not sent along');
  assert.equal(context.spec.blocks[0].source, 'S1');
  const cols = (a, s) => [{ name: 'Subject', field: 'subject' }, { name: 'To do', from: 'Action', ...a }, { name: 'Status', type: 'choice', options: ['New', 'Done'], ...s }];
  const g = (columns, over = {}) => cleanBuild({ title: 'Mail', blocks: [{ type: 'grid', source: 'S1', key: 'id', columns, ...over }] }, { context });
  const kept = g(cols({}, {})).spec.blocks[0];
  assert.deepEqual([kept.columns[1].fill, kept.columns[2].start, kept.sort, kept.detail.tool], ['What to do', 'New', { column: 'Status', dir: 'desc' }, 'get_message']);
  const off = g(cols({ fill: '' }, { start: '' })).spec.blocks[0];
  assert.deepEqual([off.columns[1].fill, off.columns[2].start], [undefined, undefined]);
  assert.deepEqual(g(cols({}, {}), { fill_blank: ['To do', 'Subject', 'Nope'] }).fill_blank, ['To do'], 'only a column that fills or starts');
  assert.equal(g(cols({}, {})).fill_blank, undefined, 'rows already there are left alone unless asked');
});

test('a grid with no source has nothing for SILO to fill from', () => {
  const left = [];
  const b = cleanBuild({ title: 'Steps', blocks: [{ type: 'grid', columns: [{ name: 'Step' }, { name: 'A', fill: 'x' }, { name: 'S', type: 'choice', options: ['New'], start: 'New' }], rows: [{ Step: 'Call' }] }] }, { leftOut: left });
  assert.deepEqual([b.spec.blocks[0].columns[1].fill, b.rows[0].S, b.rows[0]._due, left.length], [undefined, 'New', undefined, 1]);
});

test('the person\'s own instructions: sent as the change, kept out of the design, and what is not done is said', () => {
  const raw = { title: 'Mail', mode: 'revise', id: 'aaaaaaaa-0000-4000-8000-000000000001', version: 2, instructions: { reads: 'Brett\'s mail', order: 'Soonest first', nope: 'x' }, edited: { reads: 'Dana\'s mail', runs: 'Never' }, rows: [],
    spec: { words: { purpose: { t: 'SECRET' } }, sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: {} }], blocks: [{ type: 'grid', source: 'C1', key: 'id', columns: [{ name: 'Subject', type: 'text', field: 'subject' }] }] } };
  const context = cleanBuildContext(raw);
  assert.deepEqual([context.instructions, context.edited, context.spec.words], [{ reads: 'Brett\'s mail', order: 'Soonest first' }, { reads: 'Dana\'s mail', runs: 'Never' }, undefined]);
  const asked = buildContextMessage(context);
  assert.ok(asked.includes(JSON.stringify(context.edited)) && asked.includes('undone'));
  assert.ok(!buildContextMessage(cleanBuildContext({ ...raw, edited: undefined })).includes('undone'));
  assert.equal(cleanBuildContext({ ...raw, mode: 'fork' }).edited, undefined);
  const input = { title: 'Mail', blocks: [{ type: 'grid', source: 'S1', key: 'id', columns: [{ name: 'Subject', field: 'subject' }] }], schedule: { off: true },
    instructions: { reads: 'Dana\'s mail', shows: 'Subject' }, undone: [{ line: 'reads', why: 'Gmail was not read.' }, { line: 'order', why: 'never asked' }] };
  const b = cleanBuild(input, { context });
  assert.deepEqual([b.spec.words.shows, b.edited, b.undone, b.schedule], [{ t: 'Subject' }, context.edited, [{ line: 'reads', why: 'Gmail was not read.' }], null]);
  const fresh = cleanBuild({ ...input, blocks: [{ type: 'grid', columns: [{ name: 'Step' }] }] }, {});
  assert.deepEqual([fresh.edited, fresh.undone, fresh.schedule], [undefined, undefined, undefined]);
});

test('only a read that answered as expected says so: an empty list does, a missing or wrong path does not', () => {
  const grid = (path) => ({ title: 'Mail', blocks: [{ type: 'grid', source: 'C1', key: 'id', ...(path ? { rows_path: path } : {}), columns: [{ name: 'Subject', field: 'subject' }] }] });
  const of = (structured, path) => { const b = cleanBuild(grid(path), { appReads: [{ ...gmail, structured }] }); return [b.rows.length, b.rows_read === true]; };
  assert.deepEqual(of(gmail.structured, 'threads'), [2, true]);
  assert.deepEqual(of({ threads: [] }, 'threads'), [0, true]);
  assert.deepEqual(of({}, null), [0, true], 'Gmail says no matches with {}');
  assert.deepEqual(of({ messages: [{ id: 'm1', subject: 'x' }] }, 'threads'), [0, false]);
  assert.deepEqual(of({ error: 'try later' }, null), [0, false]);
  assert.deepEqual(of({ ...gmail.structured, nextPageToken: 'p2' }, 'threads'), [2, false], 'one page of several is not all of it');
  assert.deepEqual(of({ threads: gmail.structured.threads, page_info: { has_next_page: true } }, 'threads'), [2, false]);
  assert.deepEqual(of({ ...gmail.structured, nextPageToken: '' }, 'threads'), [2, true]);
  assert.deepEqual(of({ threads: [{ id: 't1', title: 'x' }] }, 'threads'), [1, false], 'rows without the fields asked for');
});

// ── Replies about each row ────────────────────────────────────────────────
test('a grid looks for replies only through a mailbox search that ran here; a change keeps it, renames and all', () => {
  const reads = [{ id: 'C1', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'x' }, structured: {} }, { id: 'C2', connection: 'Drive', tool: 'list_files', arguments: {}, structured: {} }];
  const ask = { source: 'C1', to: 'Sent to', name: 'PO', since: 'Sent', words: 'Vendor said', date: 'New date' };
  const cols = [{ name: 'PO', field: 'po_name' }, { name: 'Sent to', field: 'sent_to' }, { name: 'Sent', type: 'date', field: 'sent_at' }, { name: 'Vendor said' }, { name: 'New date', type: 'date' }];
  const of = (replies, appReads = reads, columns = cols, more = {}) => { const left = []; const b = cleanBuild({ title: 'Late', blocks: [{ type: 'grid', source: more.context ? 'S1' : 'R1', ...('key' in more ? {} : { key: 'po_name' }), columns, ...(replies === undefined ? {} : { replies }) }] },
    { queryLog: [{ result_id: 'R1', ok: true }], queriesRun: ['select po_name, sent_to, sent_at from late_pos'], appReads, leftOut: left, ...more }); return [b.spec, left.length]; };
  const [spec, none] = of(ask);
  const { source: _s, ...names } = ask;
  assert.deepEqual([spec.blocks[0].replies, none], [{ connection: 'Gmail', ...names }, 0]);
  assert.deepEqual(spec.sources.map((s) => s.kind), ['sql'], 'the search itself is not one of its sources');
  for (const bad of [{ ...ask, source: 'C2' }, { ...ask, source: 'C9' }, { ...ask, words: 'PO' }, { ...ask, to: 'Vendor said' }]) { const [x, left] = of(bad); assert.deepEqual([x.blocks[0].replies, left], [undefined, 1]); }
  assert.deepEqual([of(ask, reads, cols, { key: undefined })].map(([x, n]) => [x.blocks[0].replies, n]), [[undefined, 1]], 'without a key its rows cannot be told apart');
  const context = cleanBuildContext({ title: 'Late', mode: 'revise', id: 'aaaaaaaa-0000-4000-8000-000000000001', version: 2, spec, rows: [] });
  const renamed = cols.map((c) => c.name === 'Vendor said' ? { name: 'They said', from: 'Vendor said' } : c);
  assert.equal(of(undefined, [], renamed, { context })[0].blocks[0].replies.words, 'They said');
  assert.deepEqual([of({ off: true }, [], cols, { context })[0].blocks[0].replies], [undefined]);
  assert.deepEqual([of(undefined, [], cols.filter((c) => c.name !== 'Sent'), { context })].map(([x, n]) => [x.blocks[0].replies, n]), [[undefined, 1]]);
});

/* Blocks made from the tracker's own rows, where the workspace has them on. */
const WATCH = (blocks, over = {}) => ({ title: 'Executive watch', blocks: [...blocks, { type: 'grid', source: 'C1', key: 'id', columns: [{ name: 'Subject', field: 'subject' },
  { name: 'Amount', type: 'money', fill: 'The amount asked for' }, { name: 'Due', type: 'date', fill: 'When' }, { name: 'Kind', type: 'choice', options: ['Reply', 'Bill'], fill: 'Which' }], ...over }] });
const VIEWED = [{ type: 'kpi', title: 'Amount stated', view: { of: 'sum', column: 'Amount', open: true, once: ['Subject', 'Amount'] } }, { type: 'bars', title: 'By kind', view: { by: 'Kind' } },
  { type: 'cards', title: 'Needs a reply', view: { where: [{ column: 'Kind', is: ['Reply'] }] }, show: ['Due', 'Amount', 'Nope'] }];

test('off, the tool is as it was: no cards, no view, and none made', () => {
  assert.equal(viewsOn({}, null), false); assert.equal(viewsOn({ tracker_views: 'on' }, null), true);
  assert.equal(viewsOn(null, { spec: { blocks: [{ type: 'kpi', view: { of: 'count' } }] } }), true, 'a build that has them can be changed');
  assert.equal(buildToolFor(false), BUILD_TOOL);
  assert.ok(!/cards|`view`/.test(JSON.stringify(BUILD_TOOL)), 'offered while off');
  const item = buildToolFor(true).input_schema.properties.blocks.items.properties;
  assert.ok(item.type.enum.includes('cards') && item.view && item.show && /`view`/.test(buildToolFor(true).description));
  const leftOut = [];
  const b = cleanBuild(WATCH(VIEWED), { appReads: [gmail], leftOut });
  assert.deepEqual([b.spec.blocks.map((x) => x.type), leftOut.length], [['grid'], 3]);
  assert.ok(leftOut.every((x) => !/cards/.test(x.why.replace(/^.*Needs a reply/, ''))), 'and it is not named as a choice');
});

test('on, figures, charts and cards stand on the grid\'s columns wherever the grid comes', () => {
  const leftOut = [];
  const b = cleanBuild(WATCH(VIEWED), { appReads: [gmail], leftOut, views: true });
  assert.deepEqual(b.spec.blocks.map((x) => [x.type, x.id]), [['kpi', 'b1'], ['bars', 'b2'], ['cards', 'b3'], ['grid', 'b4']]);
  assert.deepEqual(b.spec.blocks[0].view, { of: 'sum', column: 'Amount', open: true, once: ['Subject', 'Amount'] });
  assert.deepEqual([b.spec.blocks[2].show, b.spec.blocks[0].source, leftOut], [['Due', 'Amount'], undefined, []]);
  // A SILO statement still makes a figure beside them.
  assert.equal(cleanBuild(WATCH([{ type: 'kpi', title: 'Sales', source: 'R1' }]), { queryLog: log, queriesRun: run, appReads: [gmail], views: true }).spec.blocks[0].source, 'R1');
});

test('one that cannot be worked out is left out with the reason', () => {
  const why = (blocks, input) => { const leftOut = []; cleanBuild(input || WATCH(blocks), { appReads: [gmail], leftOut, views: true }); return leftOut.map((x) => x.why).join(' | '); };
  assert.match(why([{ type: 'kpi', title: 'Total', view: { of: 'sum', column: 'Subject' } }]), /cannot be added up/);
  assert.match(why([{ type: 'bars', title: 'By owner', view: { by: 'Owner' } }]), /no column "Owner"/);
  assert.match(why(null, { title: 'x', blocks: [{ type: 'cards', title: 'All' }, { type: 'notes', text: 'x' }] }), /this build has none/);
  assert.match(why([1, 2, 3, 4, 5].map((n) => ({ type: 'kpi', title: 'K' + n, view: { of: 'count' } }))), /at most 4 kpi/);
});

test('a change keeps each block\'s id and rule; a new one never takes the id of one that left', () => {
  const made = cleanBuild(WATCH(VIEWED), { appReads: [gmail], views: true });
  const context = cleanBuildContext({ title: made.title, mode: 'revise', spec: made.spec, rows: [] });
  const again = cleanBuild({ title: 'Executive watch', blocks: [
    // Renamed by its id; its rule not said again.
    { type: 'kpi', id: 'b1', title: 'Asked for' }, { type: 'kpi', title: 'Open', view: { of: 'count', open: true } }, { type: 'cards', title: 'Needs a reply' },
    { type: 'grid', source: 'S1', key: 'id', columns: [{ name: 'Subject', field: 'subject' }, { name: 'Total', from: 'Amount', type: 'money' }, { name: 'Due', type: 'date' }, { name: 'Kind', type: 'choice', options: ['Reply', 'Bill'] }] }] }, { context, views: true });
  assert.deepEqual(again.spec.blocks.map((x) => [x.type, x.title, x.id]), [['kpi', 'Asked for', 'b1'], ['kpi', 'Open', 'b5'], ['cards', 'Needs a reply', 'b3'], ['grid', 'Executive watch', 'b4']]);
  assert.deepEqual([again.spec.blocks[0].view.column, again.spec.blocks[2].show], ['Total', ['Due', 'Total']], 'under the column\'s new name');
});

test('a change keeps every block where the person put it, and never tells the model where that is', () => {
  const spec = { sources: [{ id: 'R1', kind: 'sql', sql: 'select store, net from sales' }], blocks: [
    { type: 'kpi', id: 'b2', title: 'Total net', source: 'R1', value: 'net', sum: true, at: { x: 0, y: 0, w: 4, h: 2 } },
    { type: 'notes', id: 'b1', title: 'Notes', text: 'x', at: { x: 9, y: 0, w: 9, h: 2 } }] };
  const context = cleanBuildContext({ title: 'Stores', mode: 'revise', spec, rows: [] });
  assert.ok(!/"at"/.test(buildContextMessage(context)), 'the model is not shown places');
  const made = cleanBuild({ title: 'Stores', blocks: [{ type: 'kpi', id: 'b2', title: 'All net', source: 'S1', value: 'net', at: { x: 8, y: 8, w: 4, h: 4 } }, { type: 'notes', id: 'b1', title: 'Notes', text: 'y' }, { type: 'checklist', title: 'Next', items: [{ text: 'Call' }], at: { x: 0, y: 0, w: 12, h: 9 } }] }, { context });
  const by = Object.fromEntries(made.spec.blocks.map((b) => [b.title, b]));
  assert.deepEqual([by['All net'].at, by['All net'].sum], [{ x: 0, y: 0, w: 4, h: 2 }, true], 'renamed, it stays, and stays a total');
  assert.equal(by.Notes.at, undefined, 'a place off the grid is none'); assert.equal(by.Next.at, undefined, 'a new block has no place of its own');
});

const WITH = (blocks, more = {}, grid = {}) => ({ title: 'Executive watch', ...more, blocks: [...blocks, { type: 'grid', title: 'Messages', source: 'C1', key: 'id',
  columns: [{ name: 'Subject', field: 'subject' }, { name: 'Kind', type: 'choice', options: ['Reply', 'Bill'] }, { name: 'Due', type: 'date' }, { name: 'Changed', type: 'checkbox', fill: 'bank details changed' }], ...grid }] });
const PARTS = [{ type: 'filters', filter_by: ['Kind', 'Due'] }, { type: 'brief', title: 'Today' }, { type: 'actions', title: 'Do', actions: [{ skill: 'create_task', label: 'Create a task' }, { skill: 'made_up' }] }];

test('off, filters, a brief and buttons are not offered or made', () => {
  assert.equal(briefsOn({}, null), false); assert.equal(briefsOn({ build_briefs: 'on' }, null), true);
  assert.equal(briefsOn({}, { spec: { blocks: [{ type: 'brief' }] } }), true, 'a build that has some is still changed whole');
  for (const views of [false, true]) { const said = JSON.stringify(buildToolFor(views)); assert.ok(!/filter_by|no_money|"brief"|"filters"/.test(said.replace('"kind"', '')) || /enum/.test(said)); assert.ok(!buildToolFor(views).input_schema.properties.blocks.items.properties.type.enum.includes('brief')); }
  const leftOut = []; const b = cleanBuild(WITH(PARTS, { no_money: true }, { pay: { column: 'Kind', is: ['Bill'] } }), { appReads: [gmail], leftOut, views: true, skills: new Set(['create_task']) });
  assert.deepEqual(b.spec.blocks.map((x) => x.type), ['grid']); assert.equal(leftOut.length, 3); assert.equal(b.spec.money, undefined); assert.equal(b.spec.blocks[0].pay, undefined);
});

test('on, they stand on the grid, and SILO never hands over a brief\'s words', () => {
  const leftOut = [];
  const b = cleanBuild(WITH([PARTS[0], { ...PARTS[1], lines: [{ t: 'All paid.', rows: ['1'] }], of: 'x' }, PARTS[2]], { no_money: true }, { pay: { column: 'Kind', is: ['Bill'], changed: 'Changed' } }), { appReads: [gmail], leftOut, briefs: true, skills: new Set(['create_task']) });
  const by = Object.fromEntries(b.spec.blocks.map((x) => [x.type, x]));
  assert.deepEqual([leftOut, by.filters.columns, by.brief.view, by.brief.lines, by.actions.items, by.grid.pay, b.spec.money],
    [[], ['Kind', 'Due'], { open: true }, undefined, [{ skill: 'create_task', label: 'Create a task' }], { column: 'Kind', is: ['Bill'], changed: 'Changed' }, 'off']);
  const why = (blocks) => { const out = []; cleanBuild(WITH(blocks), { appReads: [gmail], leftOut: out, briefs: true }); return out.map((x) => x.why).join(' | '); };
  assert.match(why([{ type: 'filters', filter_by: ['Owner'] }]), /no column "Owner"/); assert.match(why([PARTS[2]]), /listed review skills/);
  assert.ok(buildToolFor(true, true).input_schema.properties.blocks.items.properties.type.enum.includes('brief'));
  assert.ok(JSON.stringify(buildToolFor(true, true)).includes('never call one verified'));
});

test('a change keeps the brief\'s words, the checks and "no money actions", which only a person lifts', () => {
  const made = cleanBuild(WITH(PARTS, { no_money: true }, { pay: { column: 'Kind', is: ['Bill'] } }), { appReads: [gmail], briefs: true, skills: new Set(['create_task']) });
  Object.assign(made.spec.blocks.find((x) => x.type === 'brief'), { lines: [{ t: 'Mill asks for a reply.', rows: ['1'] }], of: '1-abc' });
  const context = cleanBuildContext({ title: made.title, mode: 'revise', spec: made.spec, rows: [{ _key: '1', _checks: { bill: { by: 'u' } } }] });
  const shown = buildContextMessage(context); assert.ok(!/Mill asks|1-abc|_checks/.test(shown), 'neither the words nor the ticks are shown to the model');
  const again = cleanBuild({ title: 'Executive watch', no_money: false, blocks: [{ type: 'brief', title: 'Today' }, { type: 'filters' }, { type: 'grid', source: 'S1', key: 'id', columns: [{ name: 'Subject', field: 'subject' }, { name: 'Sort', from: 'Kind', type: 'choice', options: ['Reply', 'Bill'] }, { name: 'Due', type: 'date' }] }] }, { context, briefs: true });
  const by = Object.fromEntries(again.spec.blocks.map((x) => [x.type, x]));
  assert.deepEqual([again.spec.money, by.brief.lines, by.brief.of, by.filters.columns, by.grid.pay], ['off', [{ t: 'Mill asks for a reply.', rows: ['1'] }], '1-abc', ['Sort', 'Due'], { column: 'Sort', is: ['Bill'] }]);
  const other = cleanBuild({ title: 'Executive watch', blocks: [{ type: 'brief', title: 'Today', view: { where: [{ column: 'Kind', is: ['Bill'] }] } }, { type: 'grid', source: 'S1', key: 'id', columns: made.spec.blocks.find((x) => x.type === 'grid').columns }] }, { context, briefs: true });
  assert.equal(other.spec.blocks.find((x) => x.type === 'brief').lines, undefined, 'about other rows, it is written again');
});

test('a build bound to one mailbox: read from that one under whatever name it has, the model never shown which', () => {
  const MINE = 'c1c1c1c1-0000-4000-8000-000000000001', SHARED = 'c1c1c1c1-0000-4000-8000-000000000002';
  const columns = [{ name: 'PO', type: 'text', field: 'po' }, { name: 'Sent to', type: 'text', field: 'to' }, { name: 'Sent', type: 'date', field: 'sent' }, { name: 'They said', type: 'text' }];
  const replies = { connection: 'Gmail', connection_id: MINE, to: 'Sent to', name: 'PO', since: 'Sent', words: 'They said' };
  const context = cleanBuildContext({ title: 'Late', spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', connection_id: MINE, tool: 'search_threads' }], blocks: [{ type: 'grid', title: 'Orders', source: 'C1', key: 'po', columns, replies }] } });
  assert.ok(!buildContextMessage(context, 'tracker').includes(MINE));
  assert.equal(boundRead(context, [{ id: SHARED, label: 'Gmail' }, { id: MINE, label: 'Gmail' }], 'gmail'), MINE);
  assert.equal(boundRead(context, [{ id: SHARED, label: 'Gmail' }], 'Gmail'), MINE, 'gone, it is asked for and refused, not swapped');
  assert.equal(boundRead(context, [{ id: MINE, label: 'Work mail' }], 'Work mail'), MINE, 'renamed');
  assert.equal(boundRead(context, [{ id: SHARED, label: 'Linear' }], 'Linear'), null, 'another app is read by its name');
  assert.equal(boundRead(null, [{ id: MINE, label: 'Gmail' }], 'Gmail'), null);
  // Not read again: it stands as it was, bound.
  const b = cleanBuild({ title: 'Late', blocks: [{ type: 'grid', title: 'Orders', source: 'S1', key: 'po', columns }] }, { context });
  assert.deepEqual([b.spec.sources[0].connection_id, b.spec.blocks[0].replies.connection_id], [MINE, MINE]);
  // Said again by the model, with an id of its own making.
  const said = cleanBuild({ title: 'Late', blocks: [{ type: 'grid', title: 'Orders', source: 'S1', key: 'po', columns, replies: { ...replies, connection_id: SHARED } }] }, { context });
  assert.equal(said.spec.blocks[0].replies.connection_id, MINE);
});
