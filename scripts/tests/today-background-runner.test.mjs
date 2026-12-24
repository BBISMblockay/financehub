// silo-today-background/handler.mjs, end to end against a fake database and a
// scripted model: two different kinds of changed fact go through the SAME
// path, every read is silo_delegate_read (never a table read by the runner),
// a stopped grant ends a look without storing anything, and a run with nothing
// claimed asks no model.
//
// Mutations (TODAY_BG_RUNNER_MUTATION=<name>, CI requires a FAIL each):
//   runnerreads   the runner reads the record's table itself
//   keepsonstop   a stopped grant mid-look still stores what was found
//   nokeycheck    the scheduler key is not checked
//   unboundreads  the model may keep reading past the limit
//   leaked        tool-call markup in an answer is stored
//   madeup        a number nobody read is stored in the reason
//   anyoption     a step that was not offered is stored
//   lostread      a check that failed is never released
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFile, mkdir, copyFile } from 'node:fs/promises';

const SRC = new URL('../../supabase/functions/silo-today-background/handler.mjs', import.meta.url);
const MUT = process.env.TODAY_BG_RUNNER_MUTATION || '';
const MUTATIONS = {
  runnerreads: ["const r = await db.rpc('silo_delegate_read', { p_grant: row.grant_id, p_event: row.event_id, p_tool: String(u.input?.tool || '') });",
    "const r = await db.from(row.table_name).select('*').eq('id', row.record_id);"],
  keepsonstop: ["if (/stopped/i.test(r.error.message || '')) { outcome = 'stopped'; throw Object.assign(new Error('stopped'), { stopped: true }); }", ''],
  nokeycheck: ["if (!sameSecret(req.headers.get('x-silo-cron-key'), secret)) return json({ error_code: 'scheduler_key_rejected' }, 401);", ''],
  leaked: ["if (!t || /<", "if (!t || /(?!)<", 'findings.mjs'],
  madeup: ['p_why: why && lasts(why) && numbersHold(why, seen) ? why : null', 'p_why: why', 'findings.mjs'],
  goesstale: ['why && lasts(why) && ', 'why && ', 'findings.mjs'],
  anyoption: ['if (!o || picked', 'if (!o) { picked.push(s); continue; } if (picked', 'findings.mjs'],
  lostread: ["await db.rpc('silo_check_release', { p_run: row.run_id, p_token: row.token, p_error: stopped", "void ({ p_run: row.run_id, p_token: row.token, p_error: stopped", 'findings.mjs'],
  unboundreads: ['const force = reads >= MAX_READS || turn === MAX_TURNS - 1;', 'const force = turn === MAX_TURNS - 1;'],
};
if (MUT && !MUTATIONS[MUT]) throw new Error(`unknown mutation ${MUT}`);

// Load the handler from a temp copy (with the mutation applied), next to copies of its two imports.
const dir = join(tmpdir(), `bgrun-${process.pid}`);
await mkdir(join(dir, 'silo-today-background'), { recursive: true });
await mkdir(join(dir, 'silo-chat'), { recursive: true });
for (const f of ['ai-credit-lib.mjs', 'provider-lib.mjs', 'model-request-lib.mjs']) await copyFile(new URL(`../../supabase/functions/silo-chat/${f}`, import.meta.url), join(dir, 'silo-chat', f));
for (const file of ['handler.mjs', 'findings.mjs']) {
  let src = await readFile(new URL(file, SRC), 'utf8');
  const [a, b, where = 'handler.mjs'] = MUTATIONS[MUT] || [];
  if (a && where === file) { if (!src.includes(a)) throw new Error(`mutation ${MUT} could not find its target`); src = src.split(a).join(b); }
  await writeFile(join(dir, 'silo-today-background', file), src);
}
const H = await import(pathToFileURL(join(dir, 'silo-today-background', 'handler.mjs')).href);

const KEY = 'cron-secret';
const TOOLS = [
  { tool_key: 'po_detail', record_kind: 'po', label: 'The purchase order', description: 'The PO itself.' },
  { tool_key: 'po_vendor_record', record_kind: 'po', label: 'The vendor\'s other open POs', description: 'Other open POs.' },
  { tool_key: 'task_detail', record_kind: 'task', label: 'The task and its launch', description: 'The task itself.' },
  { tool_key: 'task_launch_pos', record_kind: 'task', label: 'POs behind that launch', description: 'POs behind it.' },
];
const ROWS = {
  po_detail: [{ po_name: 'K-1', status: 'Sent to Factory', days_past_ship_date: 16 }],
  po_vendor_record: [{ po_name: 'K-2', past_ship_date: true }],
  task_detail: [{ task_title: 'Book photos', due_date: '2026-12-12', launch: 'Spring drop' }],
  task_launch_pos: [{ po_name: 'K-2', arrives_after_launch: true }],
};

function fakeDb({ queue, stopAfterReads = Infinity, checks = [], findings = [], fail = {} }) {
  const calls = [];
  let reads = 0;
  const rpc = async (name, args) => {
    calls.push({ name, args });
    if (fail[name]) return { data: null, error: { message: fail[name] } };
    if (name === 'silo_check_claim') return { data: checks.length ? [checks.shift()] : [], error: null };
    if (name === 'silo_check_read') return { data: { rows: [{ headline: 'h' }], allowed: ['create_silo_task'] }, error: null };
    if (name === 'silo_check_keep') return { data: { outcome: 'ok' }, error: null };
    if (name === 'silo_finding_claim') return { data: findings.shift() || null, error: null };
    if (name === 'silo_finding_read') return { data: [{ key: 'PO-8', units: 500 }], error: null };
    if (name === 'silo_finding_looked') return { data: 'prepared', error: null };
    if (name === 'silo_check_release' || name === 'silo_finding_unlook') return { data: null, error: null };
    if (name === 'silo_bg_claim') return { data: queue.length ? [queue.shift()] : [], error: null };
    if (name === 'silo_delegate_tools_for') return { data: TOOLS, error: null };
    if (name === 'silo_delegate_read') {
      reads += 1;
      if (reads > stopAfterReads) return { data: null, error: { message: 'Access was stopped' } };
      return { data: ROWS[args.p_tool] || [], error: null };
    }
    if (name === 'silo_bg_prepare') return { data: 'prepared', error: null };
    if (name === 'silo_bg_release') return { data: null, error: null };
    if (name.startsWith('ai_credit_')) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    return { data: null, error: { message: 'unexpected rpc ' + name } };
  };
  const from = (table) => {
    calls.push({ name: 'from:' + table });
    const q = { select: () => q, eq: () => q, then: (ok) => ok(table === 'silo_action_capabilities'
      ? { data: [{ capability: table === 'x' ? '' : 'set_po_status', noun: 'purchase-order step' }], error: null }
      : { data: [{ leaked: true }], error: null }) };
    return q;
  };
  return { rpc, from, calls };
}

// A scripted model: read twice, then prepare. Records every request it got.
function model(script) {
  const sent = [];
  let i = 0;
  const fetchImpl = async (url, init) => {
    sent.push(JSON.parse(init.body));
    const step = script[Math.min(i++, script.length - 1)];
    return new Response(JSON.stringify({ content: step, stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
  };
  return { fetchImpl, sent };
}
const read = (id, tool) => [{ type: 'tool_use', id, name: 'read', input: { tool } }];
const prep = (input) => [{ type: 'tool_use', id: 'p', name: 'prepare', input }];
const run = (db, m, key = KEY) => H.createBackgroundHandler({ env: (n) => ({ SILO_CRON_KEY: KEY, ANTHROPIC_API_KEY: 'k' })[n] || '', createDb: () => db, fetchImpl: m.fetchImpl })(
  new Request('https://x/functions/v1/silo-today-background', { method: 'POST', headers: { 'x-silo-cron-key': key }, body: '{}' }));

const PO = { event_id: 'e1', company_entity_id: 'co', source_key: 'po', table_name: 'po_headers', record_kind: 'po', area_key: 'purchasing', label: 'Purchase order', watched: ['status', 'req_ship_date'], record_id: 'r1', grant_id: 'g1', user_id: 'u1', tools: TOOLS.map((t) => t.tool_key) };
const TASK = { ...PO, event_id: 'e2', source_key: 'task', table_name: 'launch_tasks', record_kind: 'task', area_key: 'launches', label: 'Task', watched: ['status', 'due_date'], record_id: 'r2' };

test('a PO change and a task change take the same path: declared reads as the person, then prepare', async () => {
  const db = fakeDb({ queue: [PO, TASK] });
  const m = model([read('a', 'po_detail'), read('b', 'po_vendor_record'), prep({ headline: 'K-1 is 16 days past its ship date.', quiet: false, move: { capability: 'set_po_status', value: 'In Production', title: 'Mark K-1 In Production' } }),
    read('c', 'task_detail'), read('d', 'task_launch_pos'), prep({ headline: 'Book photos is late and K-2 lands after Spring drop.', quiet: false })]);
  const res = await (await run(db, m)).json();
  assert.deepEqual(res.outcomes, ['prepared', 'prepared']);
  const reads = db.calls.filter((c) => c.name === 'silo_delegate_read');
  assert.deepEqual(reads.map((c) => c.args.p_tool), ['po_detail', 'po_vendor_record', 'task_detail', 'task_launch_pos']);
  assert.ok(reads.every((c) => c.args.p_grant === 'g1'), 'every read under the person\'s grant');
  assert.equal(db.calls.filter((c) => c.name.startsWith('from:') && c.name !== 'from:silo_action_capabilities').length, 0, 'the runner reads no business table');
  const preps = db.calls.filter((c) => c.name === 'silo_bg_prepare');
  assert.equal(preps.length, 2);
  assert.equal(preps[0].args.p_action.capability, 'set_po_status');
  assert.deepEqual(preps[0].args.p_evidence.map((e) => e.tool), ['po_detail', 'po_vendor_record']);
  assert.equal(preps[0].args.p_evidence[0].rows[0].po_name, 'K-1');
  const toolEnum = m.sent[0].tools.find((t) => t.name === 'read').input_schema.properties.tool.enum;
  assert.deepEqual(toolEnum, ['po_detail', 'po_vendor_record'], 'the model may only pick this record kind\'s tools from the grant');
  assert.ok(!JSON.stringify(m.sent[0]).match(/select\s/i), 'no SQL is ever shown to the model');
});

test('access stopped mid-look: nothing is stored', async () => {
  const db = fakeDb({ queue: [PO], stopAfterReads: 1 });
  const m = model([read('a', 'po_detail'), read('b', 'po_vendor_record'), prep({ headline: 'x', quiet: false })]);
  const res = await (await run(db, m)).json();
  assert.deepEqual(res.outcomes, ['stopped']);
  assert.equal(db.calls.filter((c) => c.name === 'silo_bg_prepare').length, 0);
});

test('reads are capped; then the model must prepare', async () => {
  const db = fakeDb({ queue: [PO] });
  const m = model([read('a', 'po_detail'), read('b', 'po_detail'), read('c', 'po_detail'), read('d', 'po_detail'), read('e', 'po_detail'), prep({ headline: 'x', quiet: true })]);
  await run(db, m);
  assert.equal(db.calls.filter((c) => c.name === 'silo_delegate_read').length, H.MAX_READS);
  const last = m.sent[H.MAX_READS];
  assert.equal(last.model, 'claude-sonnet-5-6', 'the model Ask SILO answers on');
  assert.equal(last.tool_choice, undefined, 'which refuses a forced tool');
  assert.deepEqual(last.tools.map((t) => t.name), ['prepare'], 'so prepare is the only one left');
  assert.match(JSON.stringify(last.messages.at(-1)), /call to the prepare tool/);
});

test('nothing claimed (a replay, or no one has it on): no model call', async () => {
  const db = fakeDb({ queue: [] });
  const m = model([]);
  const res = await (await run(db, m)).json();
  assert.equal(res.looked, 0);
  assert.equal(m.sent.length, 0);
});

test('only the scheduler starts a run', async () => {
  const db = fakeDb({ queue: [PO] });
  const m = model([prep({ headline: 'x', quiet: true })]);
  assert.equal((await run(db, m, 'wrong')).status, 401);
  assert.equal(db.calls.length, 0);
});

test('scheduler cannot turn model-supplied scopes or a draft into a write', async () => {
  const db = fakeDb({ queue: [PO, { ...PO, event_id: 'e3' }] });
  const m = model([
    read('a', 'task_detail'),
    [{ type: 'tool_use', id: 'b', name: 'silo_action_approve', input: { action_id: 'arbitrary' } }],
    prep({ headline: 'Looked at the PO.', quiet: false, move: { capability: 'send_email', title: 'Send it' } }),
    [{ type: 'tool_use', id: 'c', name: 'read', input: { tool: 'po_detail', p_grant: 'wrong-grant', p_event: 'wrong-event' } }],
    prep({ headline: 'Suggested a PO step.', quiet: false,
      move: { capability: 'set_po_status', title: 'Mark in production', value: 'In Production',
        target_id: 'wrong-record', company_entity_id: 'wrong-company', user_id: 'wrong-user', approved: true },
    }),
  ]);
  assert.deepEqual((await (await run(db, m)).json()).outcomes, ['prepared', 'prepared']);
  const reads = db.calls.filter((c) => c.name === 'silo_delegate_read');
  assert.deepEqual(reads.map((c) => c.args), [{ p_grant: PO.grant_id, p_event: 'e3', p_tool: 'po_detail' }]);
  const drafts = db.calls.filter((c) => c.name === 'silo_bg_prepare');
  assert.deepEqual(drafts.map((c) => c.args.p_event), ['e1', 'e3']);
  assert.ok(drafts.every((c) => c.args.p_grant === PO.grant_id));
  assert.equal(drafts[0].args.p_action, null);
  assert.deepEqual(drafts[1].args.p_action, { capability: 'set_po_status', title: 'Mark in production', value: 'In Production' });
  assert.ok(db.calls.every((c) => /^(?:silo_bg_(?:claim|prepare)|silo_check_claim|silo_finding_claim|silo_delegate_(?:read|tools_for)|from:silo_action_capabilities|ai_credit_\w+)$/.test(c.name)));
});

const CHECK = { run_id: 'c1', token: 't1', check_key: 'purchasing.runs_out', company_entity_id: 'co', user_id: 'u1' };
const FINDING = {
  id: 'f1', token: 'ft', version: 3, grant_id: 'g1', company_entity_id: 'co', user_id: 'u1', tools: TOOLS,
  source: { headline: 'Fan Cap sells out Dec 29, 14 days before PO-8 lands', why: 'About $2,800 of sales.', stake: 2800, facts: [{ label: 'On hand', value: '60 units', kind: 'verified' }] },
  also: {}, records: [{ type: 'product', key: 'Fan Cap' }, { type: 'po', key: 'PO-8', id: 'r8' }],
  options: [{ key: 's1', capability: 'send_po_email', label: 'Ask Cincor to ship part early', fields: { subject: 'x' }, tradeoff: 'More freight' }, { key: 's2', capability: 'create_silo_task', label: 'Assign someone' }],
};
const looked = (db) => db.calls.find((c) => c.name === 'silo_finding_looked')?.args;

test('checks: read as the person, then kept; a failed read is released and the run goes on', async () => {
  const db = fakeDb({ queue: [PO], checks: [CHECK, { ...CHECK, run_id: 'c2' }] });
  const res = await (await run(db, model([prep({ headline: 'x', quiet: true })]))).json();
  assert.deepEqual(res.checks, ['ok', 'ok']);
  const kept = db.calls.filter((c) => c.name === 'silo_check_keep').map((c) => c.args);
  assert.deepEqual(kept[0], { p_run: 'c1', p_token: 't1', p_rows: [{ headline: 'h' }], p_allowed: ['create_silo_task'] });
  const bad = fakeDb({ queue: [PO], checks: [CHECK], fail: { silo_check_read: 'canceling statement due to statement timeout' } });
  const r2 = await (await run(bad, model([prep({ headline: 'x', quiet: true })]))).json();
  assert.deepEqual([r2.checks, r2.outcomes], [['error'], ['prepared']]);
  assert.equal(bad.calls.filter((c) => c.name === 'silo_check_keep').length, 0, 'a read that broke never says "nothing found"');
  assert.match(bad.calls.find((c) => c.name === 'silo_check_release').args.p_error, /timeout/);
});

test('before the migration is there, row changes are still looked at', async () => {
  const db = fakeDb({ queue: [PO], fail: { silo_check_claim: 'Could not find the function', silo_finding_claim: 'Could not find the function' } });
  assert.deepEqual((await (await run(db, model([prep({ headline: 'x', quiet: true })]))).json()).outcomes, ['prepared']);
});

test('a look: reads the item\'s own records, recommends one offered step, keeps its filled-in fields', async () => {
  const db = fakeDb({ queue: [], findings: [FINDING] });
  const m = model([[{ type: 'tool_use', id: 'a', name: 'read', input: { key: 'po_detail_1' } }],
    prep({ why: 'About $2,800 of sales has no stock behind it, and 500 units are on PO-8.', steps: [{ key: 's2' }, { key: 'nope' }, { key: 's1', tradeoff: 'Costs 900 more' }] })]);
  assert.deepEqual((await (await run(db, m)).json()).findings, ['prepared']);
  assert.deepEqual(db.calls.find((c) => c.name === 'silo_finding_read').args, { p_finding: 'f1', p_token: 'ft', p_tool: 'po_detail', p_record: 1 });
  const a = looked(db);
  assert.equal(a.p_version, 3);
  assert.match(a.p_why, /500 units/);
  assert.deepEqual(a.p_steps.map((s) => [s.key, s.recommended, s.tradeoff]), [['s2', true, undefined], ['s1', false, 'More freight']]);
  assert.deepEqual(a.p_steps[1].fields, { subject: 'x' }, 'the step is the declared one, never the model\'s');
  assert.deepEqual(a.p_evidence, [{ label: 'The purchase order: PO-8', count: 1 }]);
  assert.ok(!/select\s/i.test(JSON.stringify(m.sent[0])));
});

test('a made-up number, leaked tool text or a word that will be wrong tomorrow never reaches the item', async () => {
  for (const why of ['About $9,999 of sales is at risk.', 'It matters.</why><parameter name="steps">', 'It is due today and nobody has approved it.']) {
    const db = fakeDb({ queue: [], findings: [FINDING] });
    await run(db, model([prep({ why, steps: [{ key: 's1' }] })]));
    assert.equal(looked(db).p_why, null, 'the check\'s own sentence stands');
  }
  const db = fakeDb({ queue: [PO] });
  assert.deepEqual((await (await run(db, model([prep({ headline: 'K-1 is late <invoke name="x">', quiet: false })]))).json()).outcomes, ['failed']);
  assert.equal(db.calls.filter((c) => c.name === 'silo_bg_prepare').length, 0);
});

test('access stopped mid-look, or no answer: released, nothing kept', async () => {
  const db = fakeDb({ queue: [], findings: [FINDING], fail: { silo_finding_read: 'Access was stopped' } });
  assert.deepEqual((await (await run(db, model([[{ type: 'tool_use', id: 'a', name: 'read', input: { key: 'card_0' } }]]))).json()).findings, ['stopped']);
  assert.equal(looked(db), undefined);
  const mute = fakeDb({ queue: [], findings: [FINDING] });
  const m = model([[{ type: 'text', text: 'Hm.' }]]);
  assert.deepEqual((await (await run(mute, m)).json()).findings, ['failed']);
  assert.equal(looked(mute), undefined);
  assert.ok(m.sent.length <= 5);
  assert.ok(mute.calls.some((c) => c.name === 'silo_finding_unlook'));
});
