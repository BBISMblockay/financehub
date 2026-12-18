// silo-action-run: a catalog operation (rpc / edge) drafted and run from its
// catalog row, with nothing in this file's subject knowing what it does.
//
// What it proves:
//   1. The service and the argument NAMES come from the catalog row; a card
//      edited to name another service or extra arguments cannot widen the call.
//   2. One claim before the call: a second press, a retry or a race calls
//      nothing and reports the first attempt.
//   3. A lost answer settles UNKNOWN (never re-run); a database refusal settles
//      failed; a success settles ok with a receipt.
//   4. An edge row's fixed arguments win over the card.
//   5. A draft asks for what is missing instead of guessing, and refuses a
//      record the caller cannot see.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler, operationArgs } from './handler.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const PRODUCT = '55555555-5555-4555-8555-555555555555';
const RUN = '77777777-7777-4777-8777-777777777777';
const ENV = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'service-key' };

const RPC_ROW = {
  capability: 'tag_products', label: 'Tag products', noun: 'product', target_table: 'products_master',
  record_write: null, needs_connection: false, service_kind: 'rpc', service_ref: 'tag_product', service_args: {},
  inputs: { type: 'object', properties: { p_tag: { type: 'string', title: 'Tag' }, p_count: { type: 'integer', title: 'How many' } }, required: ['p_tag'], target_arg: 'p_product' },
};
const EDGE_ROW = {
  capability: 'schedule_report', label: 'Email a report', noun: 'report', target_table: null,
  record_write: null, needs_connection: false, service_kind: 'edge', service_ref: 'report-email-deliver',
  service_args: { action: 'schedule' }, inputs: { type: 'object', properties: { to: { type: 'string', title: 'To' } }, required: ['to'] },
};
const card = (over = {}) => ({
  id: ACTION, company_entity_id: COMPANY, capability: 'tag_products', title: 'Tag products',
  detail: { kind: 'operation', service: 'rpc', args: { p_tag: 'Holiday' } },
  target_id: PRODUCT, connection_id: null, status: 'approved', approved_by: USER, attempts: 0, ...over,
});

function clients({ row = RPC_ROW, action = card(), runStart = { run_id: RUN, acquired: true, outcome: 'running' },
  serviceAnswer = { data: { tagged: 1 }, error: null }, record = { id: PRODUCT, company_entity_id: COMPANY }, settleError = null } = {}) {
  const calls = [];
  const inserts = [];
  const make = (isAdmin) => ({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name, args) => {
      calls.push({ client: isAdmin ? 'admin' : 'caller', name, args });
      if (name === 'silo_actions_enabled') return { data: true, error: null };
      if (name === 'silo_action_approve') return { data: { status: 'approved' }, error: null };
      if (name === 'silo_action_run_start') return { data: runStart, error: null };
      if (name === 'silo_action_run_settle') return { data: settleError ? null : { run_id: RUN }, error: settleError };
      if (name === 'active_company_id') return { data: COMPANY, error: null };
      if (name === row?.service_ref) return typeof serviceAnswer === 'function' ? serviceAnswer() : serviceAnswer;
      return { data: null, error: null };
    },
    from: (table) => {
      const rows = table === 'silo_action_capabilities' ? (row ? [row] : [])
        : table === 'silo_action_requests' ? (action ? [action] : [])
          : table === row?.target_table ? (record ? [record] : []) : [];
      const chain = {
        select: () => chain, eq: () => chain, in: () => chain, contains: () => chain, limit: () => chain,
        insert: (value) => { inserts.push({ table, value }); return { select: () => ({ maybeSingle: async () => ({ data: { id: ACTION, expires_at: null }, error: null }) }) }; },
        update: () => ({ eq: async () => ({ error: null }) }),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve) => Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return chain;
    },
  });
  const caller = make(false);
  const admin = make(true);
  return { calls, inserts, makeClient: (_u, key) => (key === ENV.SUPABASE_SERVICE_ROLE_KEY ? admin : caller) };
}

const request = (body) => new Request('https://fn/silo-action-run', {
  method: 'POST', headers: { Authorization: 'Bearer user.jwt', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const setup = (opts = {}, fetchImpl = async () => { throw new Error('no fetch expected'); }) => {
  const c = clients(opts);
  const handle = createHandler({ makeClient: c.makeClient, env: (n) => ENV[n] || '', fetchImpl,
    now: () => new Date('2026-12-19T00:00:00Z'), checkIntegration: () => ({ ok: true }), checkMfa: async () => ({ ok: true }) });
  return { ...c, handle };
};
const serviceCalls = (calls, ref) => calls.filter((c) => c.name === ref);
const settles = (calls) => calls.filter((c) => c.name === 'silo_action_run_settle');

test('an rpc row runs its own service as the caller, with only its declared names, once', async () => {
  const { handle, calls } = setup({ action: card({ detail: { kind: 'operation', args: { p_tag: 'Holiday', p_product: 'aaaaaaaa-0000-4000-8000-000000000000', p_admin: true }, service_ref: 'drop_everything' } }) });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.status, 'done');
  assert.equal(body.receipt.service, 'rpc:tag_product');
  const call = serviceCalls(calls, 'tag_product');
  assert.equal(call.length, 1);
  assert.equal(call[0].client, 'caller', 'run with the person\'s own token');
  assert.deepEqual(call[0].args, { p_tag: 'Holiday', p_product: PRODUCT }, 'card extras dropped; the record is the card\'s target');
  assert.equal(serviceCalls(calls, 'drop_everything').length, 0, 'the card cannot name the service');
  const start = calls.find((c) => c.name === 'silo_action_run_start');
  assert.equal(start.client, 'admin');
  assert.equal(start.args.p_idempotency_key, `action:${ACTION}`);
  assert.equal(settles(calls)[0].args.p_outcome, 'ok');
  assert.deepEqual(settles(calls)[0].args.p_result.answer, { tagged: 1 });
});

test('a second press calls nothing and reports the first attempt', async () => {
  for (const outcome of ['running', 'ok', 'unknown']) {
    const { handle, calls } = setup({ runStart: { run_id: RUN, acquired: false, outcome } });
    const res = await handle(request({ action_id: ACTION }));
    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.status, outcome === 'running' ? 'in_flight' : 'done_elsewhere');
    assert.equal(serviceCalls(calls, 'tag_product').length, 0, `no second call (${outcome})`);
    assert.equal(settles(calls).length, 0);
  }
});

test('a refusal settles failed; a lost answer settles unknown', async () => {
  let s = setup({ serviceAnswer: { data: null, error: { code: '42501', message: 'not permitted' } } });
  let res = await s.handle(request({ action_id: ACTION }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).status, 'failed');
  assert.equal(settles(s.calls)[0].args.p_outcome, 'error');

  s = setup({ serviceAnswer: { data: null, error: { message: 'TypeError: fetch failed' } } });
  res = await s.handle(request({ action_id: ACTION }));
  assert.equal((await res.json()).status, 'unknown');
  assert.equal(settles(s.calls)[0].args.p_outcome, 'unknown', 'no SQLSTATE: it may have committed');

  s = setup({ serviceAnswer: () => { throw new Error('socket hang up'); } });
  res = await s.handle(request({ action_id: ACTION }));
  assert.equal((await res.json()).status, 'unknown');
});

test('a call that ran but could not be recorded is never reported done, and is not run again', async () => {
  for (const answer of [{ data: { tagged: 1 }, error: null }, { data: null, error: { code: '42501', message: 'no' } }]) {
    const { handle, calls } = setup({ serviceAnswer: answer, settleError: { message: 'connection reset' } });
    const res = await handle(request({ action_id: ACTION }));
    const body = await res.json();
    assert.equal(res.status, 502);
    assert.equal(body.ok, false);
    assert.notEqual(body.status, 'done');
    assert.equal(body.receipt, undefined, 'no receipt that does not exist');
    assert.equal(body.status, answer.error ? 'unknown' : 'sent_not_recorded');
    assert.equal(serviceCalls(calls, 'tag_product').length, 1);
  }
});

test('a card missing what it was approved with runs nothing', async () => {
  const { handle, calls } = setup({ action: card({ detail: { kind: 'operation', args: {} } }) });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 422);
  assert.equal(calls.filter((c) => c.name === 'silo_action_run_start').length, 0);
  assert.equal(serviceCalls(calls, 'tag_product').length, 0);
});

test('an edge row posts as the caller, and its fixed arguments win over the card', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, id: 'job-1' }) }; };
  const { handle, calls } = setup({ row: EDGE_ROW, action: card({ capability: 'schedule_report', target_id: null,
    detail: { kind: 'operation', args: { to: 'ops@example.com', action: 'delete_all' } } }) }, fetchImpl);
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://proj.supabase.co/functions/v1/report-email-deliver');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer user.jwt');
  assert.deepEqual(JSON.parse(seen[0].init.body), { to: 'ops@example.com', action: 'schedule' });
  assert.equal(settles(calls)[0].args.p_outcome, 'ok');
});

test('an edge 5xx is unknown, a 4xx is a refusal, a 2xx error body is not success', async () => {
  const answer = (status, body) => async () => ({ ok: status < 300, status, json: async () => body });
  const run = async (f) => {
    const s = setup({ row: EDGE_ROW, action: card({ capability: 'schedule_report', target_id: null, detail: { args: { to: 'a@b.co' } } }) }, f);
    await s.handle(request({ action_id: ACTION }));
    return settles(s.calls)[0].args.p_outcome;
  };
  assert.equal(await run(answer(502, { error: 'upstream' })), 'unknown');
  assert.equal(await run(answer(403, { error: 'no' })), 'refused');
  assert.equal(await run(answer(400, { error: 'bad' })), 'error');
  assert.equal(await run(answer(200, { ok: false, error: 'not sent' })), 'error');
  assert.equal(await run(async () => { throw new Error('reset'); }), 'unknown');
});

test('a draft asks for what is missing, refuses an unseen record, and writes only declared names', async () => {
  let s = setup();
  let res = await s.handle(request({ mode: 'draft', capability: 'tag_products', target: PRODUCT, inputs: {} }));
  let body = await res.json();
  assert.deepEqual(body.needs_input.map((n) => n.key), ['p_tag']);
  assert.equal(s.inserts.length, 0);

  s = setup({ record: null });
  res = await s.handle(request({ mode: 'draft', capability: 'tag_products', target: PRODUCT, inputs: { p_tag: 'X' } }));
  assert.equal(res.status, 404);

  s = setup();
  res = await s.handle(request({ mode: 'draft', capability: 'tag_products', target: PRODUCT, inputs: { p_tag: 'Holiday', p_count: '3', p_admin: true } }));
  body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.action.kind, 'operation');
  const ins = s.inserts.find((i) => i.table === 'silo_action_requests').value;
  assert.deepEqual(ins.detail, { kind: 'operation', service: 'rpc', args: { p_tag: 'Holiday', p_count: 3, p_product: PRODUCT } });
  assert.equal(ins.target_id, PRODUCT);
  assert.equal(ins.company_entity_id, COMPANY);

  s = setup();
  res = await s.handle(request({ mode: 'draft', capability: 'tag_products', target: PRODUCT, inputs: { p_tag: 'Holiday', p_count: '2.5' } }));
  assert.equal(res.status, 422, 'a whole number is checked');
});

test('operationArgs: the target goes in only from the card, under the declared name', () => {
  const { args, missing } = operationArgs(RPC_ROW, { p_tag: 'x', p_product: 'forged' }, null);
  assert.equal('p_product' in args, false);
  assert.deepEqual(missing, []);
  assert.deepEqual(operationArgs(RPC_ROW, { p_tag: 'x' }, PRODUCT).args, { p_tag: 'x', p_product: PRODUCT });
  assert.throws(() => operationArgs(RPC_ROW, { p_tag: { a: 1 } }), /must be text/);
  // Defence in depth over the catalog trigger: a row that declared its target
  // as a typed input, or a name that is not an argument name, still cannot
  // let the card choose.
  const loose = { inputs: { properties: { p_tag: {}, p_product: {}, 'p-x; drop': {} }, target_arg: 'p_product' } };
  assert.deepEqual(operationArgs(loose, { p_tag: 'x', p_product: 'forged', 'p-x; drop': 'y' }, null).args, { p_tag: 'x' });
});

test('declared enum, max length, and numeric bounds are enforced on approved-card input', async () => {
  const row = { ...RPC_ROW, inputs: { ...RPC_ROW.inputs, properties: {
    p_tag: { type: 'string', title: 'Tag', enum: ['Seasonal'], maxLength: 8 },
    p_count: { type: 'integer', minimum: 1, maximum: 10 },
  } } };
  assert.throws(() => operationArgs(row, { p_tag: 'NotHere' }, PRODUCT), /allowed choices/);
  assert.throws(() => operationArgs(row, { p_tag: 'Seasonal extra' }, PRODUCT), /at most 8/);
  assert.throws(() => operationArgs(row, { p_tag: 'Seasonal', p_count: '11' }, PRODUCT), /allowed range/);
  assert.throws(() => operationArgs(row, { p_tag: 'Seasonal', p_count: '0x5' }, PRODUCT), /whole number/);
  assert.throws(() => operationArgs(row, { p_tag: 12 }, PRODUCT), /must be text/);
  const typed = operationArgs(row, { p_tag: 'Seasonal', p_count: ' 3 ' }, PRODUCT);
  assert.deepEqual(typed.args, { p_tag: 'Seasonal', p_count: 3, p_product: PRODUCT });
  assert.deepEqual(operationArgs(row, { p_tag: '   ' }, PRODUCT).missing, ['p_tag']);
  assert.deepEqual(operationArgs(row, Object.create({ p_tag: 'Seasonal' }), PRODUCT).missing, ['p_tag']);
});

test('an invalid approved value is refused before a run claim or service call', async () => {
  const row = { ...RPC_ROW, inputs: { ...RPC_ROW.inputs, properties: {
    ...RPC_ROW.inputs.properties, p_tag: { type: 'string', enum: ['Seasonal'] },
  } } };
  const { handle, calls } = setup({ row });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 422);
  assert.equal(calls.filter((c) => c.name === 'silo_action_run_start').length, 0);
  assert.equal(serviceCalls(calls, 'tag_product').length, 0);
});
