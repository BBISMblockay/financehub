// Email to a CURRENT affiliate from the person's own mailbox (20261214230000).
//
// The draft half runs against a fake PostgREST with a Gmail-shaped sending
// tool (its published schema, trimmed). The send half runs against a REAL MCP
// server over localhost HTTP and a stand-in database that keeps the rules the
// migration's functions keep: one run per card, a link minted once, a send
// recorded once, and a link handed back only when nothing went out.
//
// Test data only: localhost, fake addresses, no credential.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { createHandler } from './handler.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const MSG = '55555555-5555-4555-8555-555555555555';
const ENV = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' };
const PASS = { ok: true };

// Gmail's send_message, as its server publishes it (trimmed to the slots).
const GMAIL_SEND = {
  name: 'send_message',
  input_schema: {
    type: 'object',
    properties: {
      to: { type: 'array', items: { type: 'string' } },
      cc: { type: 'array', items: { type: 'string' } },
      bcc: { type: 'array', items: { type: 'string' } },
      subject: { type: 'string' },
      body: { type: 'string' },
      htmlBody: { type: 'string' },
      attachments: { type: 'array', items: { type: 'object', properties: { filename: { type: 'string' }, content: { type: 'string' } } } },
    },
  },
};
const CONNECTION_ROW = { id: CONNECTION, label: 'Gmail', tool_allowlist: ['send_message'], write_allowlist: ['send_message'], enabled: true, last_error: null };
const MESSAGE_ROW = {
  id: MSG, company_entity_id: COMPANY, program_id: 'p1', affiliate_id: 'a1', state: 'queued',
  recipient_email: 'ada@creator.example', subject: 'Drop Friday', body: 'Hi Ada, your code ADA10 works on it.',
};

function fakeDb({ tables = {}, rpc = {}, writes = [] } = {}) {
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name, args) => {
      writes.push({ kind: 'rpc', name, args });
      if (name in rpc) return typeof rpc[name] === 'function' ? rpc[name](args) : rpc[name];
      if (name === 'silo_actions_enabled') return { data: true, error: null };
      return { data: null, error: null };
    },
    from(table) {
      const state = { table, op: 'select', payload: null };
      const result = () => {
        const entry = tables[table];
        const rows = typeof entry === 'function' ? entry(state) : entry;
        return { data: Array.isArray(rows) ? rows : (rows ? [rows] : []), error: null };
      };
      const b = {
        select: () => b, eq: () => b, in: () => b, order: () => b, limit: () => b, contains: () => b,
        insert: (payload) => { state.op = 'insert'; state.payload = payload; writes.push({ kind: 'insert', table, payload }); return b; },
        update: (payload) => { state.op = 'update'; writes.push({ kind: 'update', table, payload }); return b; },
        maybeSingle: async () => { const r = result(); return { data: r.data[0] ?? null, error: null }; },
        then: (res, rej) => Promise.resolve(result()).then(res, rej),
      };
      return b;
    },
  };
  return { makeClient: () => client, writes };
}
const request = (body) => new Request('https://fn/silo-action-run', {
  method: 'POST', headers: { Authorization: 'Bearer user.jwt', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const handlerFor = (db, fetchImpl = async () => { throw new Error('nothing may be called while drafting'); }) => createHandler({
  makeClient: db.makeClient, env: (n) => ENV[n] || '', fetchImpl,
  now: () => new Date('2026-12-12T00:00:00Z'), checkIntegration: () => PASS, checkMfa: async () => PASS,
});
const TABLES = {
  silo_mcp_connections_v: [CONNECTION_ROW],
  silo_mcp_results: [{ connection_id: CONNECTION, payload: { tools: [GMAIL_SEND] }, created_at: '2026-12-12T00:00:00Z' }],
  affiliate_messages: [MESSAGE_ROW],
  silo_action_requests: (s) => (s.op === 'insert' ? [{ id: ACTION, expires_at: null }] : []),
};


const draft = (db, extra = {}) => handlerFor(db)(request({ mode: 'draft', capability: 'send_affiliate_message', target: MSG, ...extra }));

test('the card is the message as written, to the one address SILO holds, copying nobody', async () => {
  const db = fakeDb({ tables: TABLES });
  const res = await draft(db);
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.action.via, 'Gmail');
  const card = db.writes.find((w) => w.kind === 'insert' && w.table === 'silo_action_requests').payload;
  assert.equal(card.capability, 'send_affiliate_message');
  assert.equal(card.target_table, 'affiliate_messages');
  assert.equal(card.target_id, MSG);
  assert.deepEqual(card.detail.arguments.to, ['ada@creator.example']);
  assert.equal(card.detail.arguments.body, 'Hi Ada, your code ADA10 works on it.');
  assert.ok(!('cc' in card.detail.arguments) && !('bcc' in card.detail.arguments), 'one person per email');
  assert.equal(db.writes.filter((w) => w.kind === 'rpc' && /claim/.test(w.name)).length, 0, 'drafting claims nothing');
});
test('a failed row may be raised again; sent, sending or unknown may not', async () => {
  const again = fakeDb({ tables: { ...TABLES, affiliate_messages: [{ ...MESSAGE_ROW, state: 'failed' }] } });
  assert.equal((await draft(again)).status, 200);
  for (const [state, re] of [['sent', /already sent/], ['sending', /cannot tell/], ['unknown', /cannot tell/]]) {
    const db = fakeDb({ tables: { ...TABLES, affiliate_messages: [{ ...MESSAGE_ROW, state }] } });
    const out = await (await draft(db)).json();
    assert.match(out.error, re);
    assert.equal(db.writes.filter((w) => w.kind === 'insert').length, 0);
  }
});
test('the mailbox pressed is the one used, by id; a signed-out one raises no card', async () => {
  const WORK = '99999999-0000-4000-8000-0000000000ff';
  const tables = { ...TABLES,
    silo_mcp_connections_v: [CONNECTION_ROW, { ...CONNECTION_ROW, id: WORK, label: 'Gmail' }],
    silo_mcp_results: [{ connection_id: CONNECTION, payload: { tools: [GMAIL_SEND] }, created_at: '2026-12-12T00:00:00Z' },
      { connection_id: WORK, payload: { tools: [GMAIL_SEND] }, created_at: '2026-12-12T00:00:00Z' }] };
  const db = fakeDb({ tables });
  await draft(db, { inputs: { connection_id: WORK } });
  assert.equal(db.writes.find((w) => w.kind === 'insert' && w.table === 'silo_action_requests').payload.connection_id, WORK);
  const lapsed = fakeDb({ tables: { ...TABLES, silo_mcp_connections_v: [{ ...CONNECTION_ROW, needs_reauth: true }] } });
  const out = await (await draft(lapsed, { inputs: { connection_id: CONNECTION } })).json();
  assert.match(out.error, /sign in again/);
});

// ---- the send, against a real MCP server ----------------------------------
function startMailbox(reply) {
  const sent = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const m = JSON.parse(raw || '{}');
      if (m.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's-1' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'mailbox', version: '1' } } }));
      }
      if (m.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
      if (m.method === 'tools/call') {
        const args = m.params?.arguments || {};
        const r = reply(args);
        if (r.delivers !== false) sent.push(args);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(r.error ? { error: r.error } : { result: r.result }) }));
      }
      res.writeHead(400); res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ sent, url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise((r) => server.close(r)) });
  }));
}

function sendWorld(serverUrl, { claimError = null, claimTo = 'ada@creator.example', connectionPatch = {} } = {}) {
  const state = { runs: new Map(), row: 'queued', evidence: null, settles: [], calls: [] };
  const action = {
    id: ACTION, company_entity_id: COMPANY, capability: 'send_affiliate_message', title: 'Email',
    detail: { tool_name: 'send_message', arguments: { to: ['ada@creator.example'], subject: 'Drop Friday', body: 'Hi Ada, your code ADA10 works on it.' } },
    target_id: MSG, connection_id: CONNECTION, status: 'approved', approved_by: USER, attempts: 0,
  };
  const connection = {
    id: CONNECTION, label: 'Gmail', server_url: serverUrl, auth_kind: 'bearer', auth_token: 'test-token',
    tool_allowlist: ['send_message'], write_allowlist: ['send_message'], enabled: true, company_entity_id: COMPANY, owner_user_id: USER,
    ...connectionPatch,
  };
  const rpc = async (name, args) => {
    state.calls.push(name);
    switch (name) {
      case 'silo_actions_enabled': return { data: true, error: null };
      case 'silo_action_approve': return { data: { id: ACTION, status: 'approved' }, error: null };
      case 'silo_action_run_start': {
        const key = `${args.p_action_id}:${args.p_idempotency_key}`;
        if (state.runs.has(key)) return { data: { ...state.runs.get(key), acquired: false }, error: null };
        const row = { run_id: `run-${state.runs.size + 1}`, outcome: 'running' };
        state.runs.set(key, row);
        return { data: { ...row, acquired: true }, error: null };
      }
      case 'silo_action_run_settle':
        for (const [, row] of state.runs) if (row.run_id === args.p_run_id) row.outcome = args.p_outcome;
        return { data: { ok: true }, error: null };
      case 'silo_action_affiliate_message_claim':
        if (claimError) return { data: null, error: { message: claimError } };
        if (!['queued', 'failed'].includes(state.row)) return { data: null, error: { message: `not_waiting: that message is already ${state.row}` } };
        state.row = 'sending';
        return { data: { message_id: MSG, to: claimTo, subject: 'Drop Friday', body: 'Hi Ada, your code ADA10 works on it.' }, error: null };
      case 'silo_action_affiliate_message_settle':
        if (state.row !== 'sending') return { data: null, error: { message: 'not_claimed' } };
        if (args.p_outcome === 'sent' && !args.p_evidence) return { data: null, error: { message: 'evidence_required' } };
        state.row = args.p_outcome; state.evidence = args.p_evidence; state.settles.push(args.p_outcome);
        return { data: { state: args.p_outcome }, error: null };
      case 'silo_action_release_unstarted':
        state.released = (state.released || []).concat(args);
        return { data: true, error: null };
      default: return { data: null, error: null };
    }
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc,
    from: (table) => {
      const row = table === 'silo_action_requests' ? action : table === 'silo_mcp_connections' ? connection : null;
      const c = { select: () => c, eq: () => c, order: () => c, update: () => c, maybeSingle: async () => ({ data: row, error: null }),
        insert: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'x' }, error: null }) }) }) };
      return c;
    },
  };
  return { state, makeClient: () => client };
}
const press = (handle) => handle(request({ action_id: ACTION }));
const SENT = () => ({ result: { content: [{ type: 'text', text: 'Sent.' }], structuredContent: { status: 'sent', id: '1a25457049462862', threadId: 't1' } } });

test('one email arrives, the row is settled sent with the mailbox id, and a second press sends nothing', async () => {
  const mailbox = await startMailbox(SENT);
  try {
    const w = sendWorld(mailbox.url);
    const handle = handlerFor(w, globalThis.fetch);
    const first = await press(handle);
    const body = await first.json();
    assert.equal(first.status, 200, JSON.stringify(body));
    assert.equal(mailbox.sent.length, 1);
    assert.deepEqual(mailbox.sent[0].to, ['ada@creator.example']);
    assert.deepEqual([w.state.row, w.state.evidence], ['sent', '1a25457049462862']);
    assert.ok(w.state.calls.indexOf('silo_action_run_start') < w.state.calls.indexOf('silo_action_affiliate_message_claim'), 'the run is taken before the claim');
    const again = await press(handle);
    assert.ok(again.status >= 400);
    assert.equal(mailbox.sent.length, 1, 'the mailbox is not asked again');
  } finally { await mailbox.close(); }
});
test('a refused send is certain: the row is failed, so it can be tried again', async () => {
  const mailbox = await startMailbox(() => ({ delivers: false, result: { isError: true, content: [{ type: 'text', text: 'Invalid To header' }] } }));
  try {
    const w = sendWorld(mailbox.url);
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.status, 'failed', JSON.stringify(body));
    assert.equal(w.state.row, 'failed');
  } finally { await mailbox.close(); }
});
test('a mailbox that only says "success" is not a send: the row is unknown, never failed', async () => {
  const mailbox = await startMailbox(() => ({ result: { content: [], structuredContent: { status: 'success' } } }));
  try {
    const w = sendWorld(mailbox.url);
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.outcome, 'unconfirmed');
    assert.equal(w.state.row, 'unknown', 'it may be in their inbox, so it is never offered again');
  } finally { await mailbox.close(); }
});
test('the approved arguments must still reach the row\'s address, or nothing is sent', async () => {
  const mailbox = await startMailbox(SENT);
  try {
    const w = sendWorld(mailbox.url, { claimTo: 'ada.new@creator.example' });
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.status, 'failed');
    assert.equal(mailbox.sent.length, 0);
    assert.equal(w.state.row, 'failed');
  } finally { await mailbox.close(); }
});
test('a claim the database refuses sends nothing and settles the run', async () => {
  const mailbox = await startMailbox(SENT);
  try {
    const w = sendWorld(mailbox.url, { claimError: 'address_changed: that affiliate\'s email changed since this was written' });
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.status, 'failed');
    assert.match(body.message, /email changed/);
    assert.equal(mailbox.sent.length, 0);
    assert.equal([...w.state.runs.values()][0].outcome, 'error');
  } finally { await mailbox.close(); }
});

// Live 2026-12-17 00:03: a press refused before any run started left the card
// 'approved', and the one-open-per-target index then refused every retry.
test('a send refused before anything started releases its card, and nothing is sent', async () => {
  const mailbox = await startMailbox(SENT);
  try {
    const w = sendWorld(mailbox.url, { connectionPatch: { auth_token: null } });
    const res = await press(handlerFor(w, globalThis.fetch));
    const body = await res.json();
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.match(body.error, /signing in again/);
    assert.equal(mailbox.sent.length, 0);
    assert.equal(w.state.runs.size, 0, 'no run was started');
    assert.equal(w.state.released?.length, 1, 'the card is released so the next Send can raise a new one');
    assert.equal(w.state.released[0].p_action_id, ACTION);
    assert.match(w.state.released[0].p_error, /signing in again/);
  } finally { await mailbox.close(); }
});
test('a send that did go out never asks for a release', async () => {
  const mailbox = await startMailbox(SENT);
  try {
    const w = sendWorld(mailbox.url);
    await press(handlerFor(w, globalThis.fetch));
    assert.equal(mailbox.sent.length, 1);
    assert.equal(w.state.released, undefined);
  } finally { await mailbox.close(); }
});
test('a card already waiting for the same message is said in plain words, never the database text', async () => {
  const db = fakeDb({ tables: { ...TABLES, silo_action_requests: (st) => (st.op === 'insert' ? [] : []) } });
  const client = db.makeClient();
  const from = client.from.bind(client);
  client.from = (table) => {
    const b = from(table);
    if (table !== 'silo_action_requests') return b;
    const ins = b.insert;
    b.insert = (payload) => { ins(payload); return { select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "silo_action_requests_one_open_per_target"' } }) }) }; };
    return b;
  };
  const res = await draft({ makeClient: () => client, writes: db.writes });
  const out = await res.json();
  assert.equal(res.status, 409);
  assert.doesNotMatch(out.error, /duplicate key|constraint|one_open/);
  assert.match(out.error, /already waiting/);
});
