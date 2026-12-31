// What scripts/beacon-bank/proof.mjs takes for proof of a real mailbox and a
// second person, on made-up records. No database, no network. It says nothing
// about whether the two people have done it: that is the run on Test Company.
//
//   node --test scripts/tests/beacon-proof.test.mjs
//   BEACON_PROOF_MUTATION=<name> node scripts/tests/beacon-proof.test.mjs   (must fail)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WORKFLOWS } from '../../v2/workflows.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const MUTATIONS = {
  writes: ["  if (method !== 'GET' && method !== 'HEAD') throw", '  if (false) throw'],
  selfapproves: [' && approver.id !== bill.created_by', ''],
  bankapproves: ['approver?.real && approver.id', 'approver && approver.id'],
  bankraises: ['asker?.real', 'asker'],
  anymail: ['reads.some((r) => keys.includes(opened(r)))', 'keys.length > 0'],
  anythread: ['keys.includes(opened(r))', 'true'],
  anybox: ['c.owner_user_id && c.owner_user_id === bill.created_by', 'true'],
  latemail: [".lte('created_at', bill.created_at)", ''],
  anylink: ['r?._pick?.bill === billId', 'true'],
  typedrow: [' && !r._manual', ''],
  logonly: ["told.length === 1 ? person(told[0].actor_user_id) : null", "person(log.find((a) => a.new_value === 'approved')?.created_by)"],
  anysurface: [' && yes[0].message === APPROVED_ON_CANVAS', ''],
  twice: ['yes.length === 1 && ', ''],
  sent: ['!claims.length && ', ''],
  paid: [' && bill.completed !== true', ''],
  nofile: ['files.length > 0', 'true'],
  sameperson: ['p.id !== a.id && ', ''],
  noauthority: ['p.id !== a.id && p.approves', 'p.id !== a.id'],
  staleBox: [' && !c.needs_reauth', ''],
  elsewhere: [".select(cols).eq('company_entity_id', company)", '.select(cols)'],
  unguarded: ['  await guard(admin, args.company);\n', ''],
};
const mutation = process.env.BEACON_PROOF_MUTATION || '';
if (mutation && !MUTATIONS[mutation]) throw new Error(`unknown mutation ${mutation}`);
const file = join(mkdtempSync(join(tmpdir(), 'beacon-proof-')), 'proof.mjs');
let source = readFileSync(join(ROOT, 'scripts/beacon-bank/proof.mjs'), 'utf8');
if (mutation) {
  const [from, to] = MUTATIONS[mutation];
  assert.equal(source.split(from).length, 2, `mutation ${mutation} must match once`);
  source = source.replace(from, to);
}
writeFileSync(file, source.replace("'./run.mjs'", JSON.stringify(pathToFileURL(join(ROOT, 'scripts/beacon-bank/run.mjs')).href)));
const P = await import(pathToFileURL(file).href);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CO = id(1), OTHER = id(2), ASKER = id(11), SECOND = id(12), BANK = id(13), VIEWER = id(14), BILL = id(21), BOX = id(31), BOX2 = id(32);
const row = (x) => ({ company_entity_id: CO, ...x });
/** Everything done as it should be, by invented people. */
const world = () => ({
  entities: [{ id: CO, meta: Object.fromEntries(['scenario_bank', ...P.SWITCHES].map((k) => [k, k === 'scenario_bank' ? 'allowed' : 'on'])) }],
  entity_memberships: [[ASKER, 'owner_admin'], [SECOND, 'admin'], [BANK, 'admin'], [VIEWER, 'viewer']].map(([user_id, role]) => ({ entity_id: CO, user_id, role })),
  profiles: [[ASKER, 'one@week.example', 'finance'], [SECOND, 'two@week.example', null], [BANK, 'bank-brand@week.example', 'marketing'], [VIEWER, 'three@week.example', null]].map(([i, email, department]) => ({ id: i, email, department, is_active: true })),
  silo_mcp_connections: [[BOX, ASKER], [BOX2, SECOND]].map(([i, owner_user_id]) => row({ id: i, owner_user_id, catalog_slug: 'gmail', enabled: true, has_token: true, needs_reauth: false, is_actions_only: false, tool_allowlist: ['search_threads', 'get_thread'] })),
  payment_requests: [row({ id: BILL, created_by: ASKER, created_at: '2027-01-02T10:00:00Z', workflow_status: 'approved', completed: false, melio_forwarded_at: null })],
  silo_builds: [row({ id: id(41), created_by: ASKER, rows: [{ _key: 'thread-1', _pick: { bill: BILL } }, { _key: 'thread-2' }] })],
  silo_mcp_results: [row({ tool_name: 'get_thread', args_digest: '{"messageFormat":"PLAIN_TEXT","threadId":"thread-1"}', connection_id: BOX, created_by: ASKER, created_at: '2027-01-02T09:00:00Z' })],
  payment_request_files: [row({ id: id(51), payment_request_id: BILL })],
  silo_notifications: [row({ kind: 'payment_request.approved', source_table: 'payment_requests', source_id: BILL, target_user_id: ASKER, actor_user_id: SECOND })],
  payment_request_activity: [row({ payment_request_id: BILL, activity_type: 'status_changed', field_name: 'workflow_status', new_value: 'approved', message: 'Approved for payment in SILO', created_by: SECOND })],
  payment_request_forward_claims: [],
});
/** Reads those records the way the client does; a column not there is an error, a write has no method. */
const over = (w) => ({ from: (table) => {
  let rows = w[table]; if (!rows) throw new Error(`no table ${table}`);
  const q = { select: () => q, order: () => q, limit: (n) => { rows = rows.slice(0, n); return q; },
    eq: (k, v) => { rows = rows.filter((r) => { assert.ok(k in r, `${table}.${k}`); return r[k] === v; }); return q; },
    in: (k, vs) => { rows = rows.filter((r) => vs.includes(r[k])); return q; },
    lte: (k, v) => { rows = rows.filter((r) => r[k] <= v); return q; },
    maybeSingle: async () => ({ data: rows[0] || null, error: null }), then: (ok, no) => Promise.resolve({ data: rows, error: null }).then(ok, no) };
  return q;
} });
const failing = async (change = () => {}) => { const w = world(); change(w); return (await P.proven(over(w), CO, BILL)).filter((c) => !c.ok).map((c) => c.what); };
const unready = async (change = () => {}) => { const w = world(); change(w); return (await P.ready(over(w), CO)).filter((c) => !c.ok).map((c) => c.what); };

const RAISED = 'a real person raised it', LINKED = 'an email in their tracker is linked to it', MAILED = 'that email was opened in their own Gmail, before the bill was raised', FILED = 'its invoice file is on it';
const TOLD = 'it was approved once, and whoever raised it was told', OTHERS = 'a different real person approved it', PRESSED = 'they pressed Approve on the canvas, and nobody else approved it';
const STANDS = 'it stands at approved, not paid', UNSENT = 'nothing went to bill pay';

test('done by two real people from a real email, it is proven', async () => {
  assert.deepEqual(await failing(), []);
});
test('one person doing both is not: no notice is written, whatever the log says', async () => {
  assert.deepEqual(await failing((w) => { w.silo_notifications = []; w.payment_request_activity[0].created_by = ASKER; }), [TOLD, OTHERS, PRESSED]);
  assert.deepEqual(await failing((w) => { w.silo_notifications = []; }), [TOLD, OTHERS, PRESSED], 'a log naming the second person is not enough');
  assert.deepEqual(await failing((w) => { w.silo_notifications[0].actor_user_id = ASKER; w.payment_request_activity[0].created_by = ASKER; }), [OTHERS]);
});
test('nor is a bank test user, on either side', async () => {
  assert.deepEqual(await failing((w) => { w.silo_notifications[0].actor_user_id = BANK; w.payment_request_activity[0].created_by = BANK; }), [OTHERS]);
  assert.deepEqual(await failing((w) => { w.profiles[0].email = 'bank-finance@week.example'; }), [RAISED]);
});
test('an email nobody opened in Gmail is not a real one', async () => {
  assert.deepEqual(await failing((w) => { w.silo_mcp_results = []; }), [MAILED]);
  assert.deepEqual(await failing((w) => { w.silo_mcp_results[0].args_digest = '{"threadId":"thread-2"}'; }), [MAILED], 'another email');
  assert.deepEqual(await failing((w) => { w.silo_mcp_results[0].args_digest = '{"threadId":"thread-1'; }), [MAILED], 'a digest cut short');
  assert.deepEqual(await failing((w) => { w.silo_mcp_results[0].connection_id = BOX2; }), [MAILED], 'another mailbox');
  assert.deepEqual(await failing((w) => { w.silo_mcp_results[0].created_at = '2027-01-02T11:00:00Z'; }), [MAILED], 'after the bill');
  assert.deepEqual(await failing((w) => { delete w.silo_builds[0].rows[0]._pick; }), [LINKED, MAILED], 'not linked');
  assert.deepEqual(await failing((w) => { w.silo_builds[0].rows[0]._manual = true; }), [LINKED, MAILED], 'typed in');
});
test('approved elsewhere, or more than once, is not the canvas approval', async () => {
  assert.deepEqual(await failing((w) => { w.payment_request_activity[0].message = 'Status changed'; }), [PRESSED]);
  assert.deepEqual(await failing((w) => { w.payment_request_activity.push({ ...w.payment_request_activity[0], created_by: ASKER }); }), [PRESSED]);
  assert.deepEqual(await failing((w) => { w.silo_notifications.push({ ...w.silo_notifications[0] }); }), [TOLD, OTHERS, PRESSED]);
});
test('it has to stop before bill pay, with its file', async () => {
  assert.deepEqual(await failing((w) => { w.payment_requests[0].completed = true; }), [STANDS]);
  assert.deepEqual(await failing((w) => { w.payment_requests[0].workflow_status = 'paid'; }), [STANDS]);
  assert.deepEqual(await failing((w) => { w.payment_request_forward_claims.push(row({ payment_request_id: BILL, state: 'sending' })); }), [UNSENT]);
  assert.deepEqual(await failing((w) => { w.payment_requests[0].melio_forwarded_at = '2027-01-03'; }), [UNSENT]);
  assert.deepEqual(await failing((w) => { w.payment_request_activity.push(row({ payment_request_id: BILL, activity_type: 'forwarded_to_bill_pay', field_name: null, new_value: null, message: '', created_by: ASKER })); }), [UNSENT]);
  assert.deepEqual(await failing((w) => { w.payment_request_files = []; }), [FILED]);
});
test('another workspace\'s bill or records are not read as this one\'s', async () => {
  assert.deepEqual(await failing((w) => { w.payment_requests[0].company_entity_id = OTHER; }), ['the bill is in this workspace']);
  assert.deepEqual(await failing((w) => { w.silo_notifications[0].company_entity_id = OTHER; }), [TOLD, OTHERS, PRESSED]);
});
test('ready needs the switches, a mailbox and another person who may approve', async () => {
  assert.deepEqual(await unready(), []);
  assert.deepEqual(await unready((w) => { delete w.entities[0].meta.invoice_workflow; }), ['invoice_workflow is on']);
  const BOXED = 'a real person has their own Gmail connected, able to search and open', ANOTHER = 'another real person may approve bills';
  assert.deepEqual(await unready((w) => { for (const c of w.silo_mcp_connections) c.needs_reauth = true; }), [BOXED, ANOTHER]);
  assert.deepEqual(await unready((w) => { w.silo_mcp_connections.pop(); w.entity_memberships = w.entity_memberships.filter((m) => m.user_id !== SECOND); w.profiles = w.profiles.filter((p) => p.id !== SECOND); }), [ANOTHER], 'a viewer and a bank user do not count');
  assert.deepEqual(P.SWITCHES, WORKFLOWS.find((x) => x.key === 'vendor-invoices').needs);
  assert.deepEqual(P.MAIL_TOOLS, WORKFLOWS.find((x) => x.key === 'vendor-invoices').mail);
});
test('its client can only read, and it is only for a workspace that allows the bank', async () => {
  const sent = [], send = P.readOnly(async (u, i) => { sent.push(i?.method || 'GET'); return 'ok'; });
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'post']) await assert.rejects(send('https://x.example', { method }), /refused to send/);
  await assert.rejects(send({ url: 'https://x.example', method: 'DELETE' }), /refused to send/);
  await send('https://x.example'); await send('https://x.example', { method: 'HEAD' });
  assert.deepEqual(sent, ['GET', 'HEAD']);
  assert.match(source, /fetch: readOnly\(fetch\)/);
  assert.ok(source.indexOf('await guard(admin, args.company);') > 0 && source.indexOf('await guard(admin, args.company);') < source.indexOf('await proven(admin, args.company'));
  assert.throws(() => P.parseArgs([]), /--company is required/);
  assert.throws(() => P.parseArgs(['--company', CO, '--bill', 'WEEK-1']), /needs an id/);
});
test('the approval says what this looks for, and the workflow is by hand and passes ids as data', () => {
  const sql = readFileSync(join(ROOT, 'supabase/migrations/20261221010000_beacon_remaining_actions.sql'), 'utf8');
  assert.ok(sql.includes("'status_changed', 'workflow_status', 'approved', 'Approved for payment in SILO', auth.uid()"));
  const wf = readFileSync(join(ROOT, '.github/workflows/beacon-proof.yml'), 'utf8');
  assert.match(wf, /^on:\n  workflow_dispatch:/m); assert.doesNotMatch(wf, /schedule:|push:|pull_request/);
  assert.doesNotMatch(wf.slice(wf.indexOf('run: |')), /\$\{\{/);
});
