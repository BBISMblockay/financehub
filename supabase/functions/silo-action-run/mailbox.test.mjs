// The connector path, end to end, against a REAL MCP server over real HTTP
// and a test mailbox that records what it was asked to send.
//
// Everything else in this folder mocks the transport. This does not: node
// serves a Streamable-HTTP MCP endpoint on localhost, the runner's own client
// does initialize / notifications/initialized / tools/call against it, and the
// mailbox keeps the messages it accepted. The database is a small in-memory
// stand-in that enforces the three rules the real RPCs enforce: one attempt
// per (action, key) with a single winner, a claim that can be held once, and
// an email that can be marked sent once.
//
// What it proves, which is what review asked for on 2026-12-05:
//   1. exactly ONE email arrives in the mailbox
//   2. the purchase order is marked sent exactly once, with the provider's
//      own message id
//   3. pressing Send again sends NOTHING -- the second request never reaches
//      the mailbox
//   4. a mailbox that answers with a generic success, or with a draft, leaves
//      the PO alone and the mailbox holding nothing that was sent
//
// Test data only: a localhost server, fake addresses, no credential.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { createHandler } from './handler.mjs';
import { PDF_BASE64 } from './connections-lib.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const PO = '55555555-5555-4555-8555-555555555555';
const DRAFT = '66666666-6666-4666-8666-666666666666';
const ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

// ---- the test mailbox ----------------------------------------------------
// One MCP server with one tool. `reply` decides what it answers with, so the
// same mailbox can play a real send, a generic success and a saved draft.
function startMailbox(reply) {
  const sent = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const message = JSON.parse(raw || '{}');
      if (message.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's-1' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'test-mailbox', version: '1' } } }));
      }
      if (message.method === 'notifications/initialized') {
        res.writeHead(202, { 'content-type': 'application/json' });
        return res.end('{}');
      }
      if (message.method === 'tools/call') {
        const args = message.params?.arguments || {};
        const accepted = reply(args, sent.length);
        if (accepted.delivers !== false) sent.push(args);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: accepted.result }));
      }
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ sent, url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

// ---- the smallest database that keeps the rules --------------------------
function makeDatabase(serverUrl) {
  const state = {
    runs: new Map(),            // `${action}:${key}` -> { id, outcome, evidence }
    draft: { id: DRAFT, status: 'queued', claimed_by_app: null, key: null, sent_evidence: null },
    po: { id: PO, status: 'Draft' },
    marked: 0,
    calls: [],
  };
  const action = {
    id: ACTION, company_entity_id: COMPANY, capability: 'send_po_email', title: 'Send PO 341',
    detail: {
      tool_name: 'send_email',
      arguments: {
        to: 'orders@factory.test', cc: ['brett@buyer.test'], subject: 'PO 341', body: 'Attached.',
        attachments: [{ filename: '{{po_pdf_filename}}', content_base64: PDF_BASE64 }],
      },
    },
    target_id: PO, connection_id: CONNECTION, status: 'approved', approved_by: USER, attempts: 0,
  };
  const connection = {
    id: CONNECTION, label: 'Test mailbox', server_url: serverUrl, auth_kind: 'bearer',
    auth_token: 'test-token', tool_allowlist: ['send_email'], write_allowlist: ['send_email'],
    enabled: true, company_entity_id: COMPANY,
  };
  const rpc = async (name, args) => {
    state.calls.push(name);
    switch (name) {
      // The test workspace is switched on, exactly as a pilot workspace is.
      case 'silo_actions_enabled':
        return { data: true, error: null };
      case 'silo_action_approve':
        return { data: { id: ACTION, status: 'approved' }, error: null };
      case 'silo_action_po_email_claim': {
        if (state.draft.status === 'sent') return { data: null, error: { message: 'already sent' } };
        if (state.draft.status === 'claimed' && state.draft.key !== args.p_idempotency_key) {
          return { data: null, error: { message: 'claimed_already' } };
        }
        state.draft.status = 'claimed';
        state.draft.claimed_by_app = 'ask_silo';
        state.draft.key = args.p_idempotency_key;
        return {
          data: {
            draft_id: DRAFT, po_header_id: PO, to: 'orders@factory.test', cc: ['brett@buyer.test'],
            subject: 'PO 341', body: 'Attached.', replayed: false, moves_po_to: 'Sent to Factory',
            attachment: { filename: 'PO-341.pdf', url_path: '/functions/v1/po-document?t=raw' },
          },
          error: null,
        };
      }
      case 'silo_action_run_start': {
        const key = `${args.p_action_id}:${args.p_idempotency_key}`;
        const existing = state.runs.get(key);
        if (existing) return { data: { ...existing, acquired: false }, error: null };
        const row = { run_id: `run-${state.runs.size + 1}`, outcome: 'running', evidence: null };
        state.runs.set(key, row);
        return { data: { ...row, acquired: true }, error: null };
      }
      case 'silo_action_run_settle': {
        for (const [, row] of state.runs) {
          if (row.run_id === args.p_run_id) { row.outcome = args.p_outcome; row.evidence = args.p_evidence || null; }
        }
        return { data: { ok: true }, error: null };
      }
      case 'silo_action_po_email_mark_sent': {
        if (state.draft.status !== 'claimed') return { data: null, error: { message: 'not_claimed' } };
        state.draft.status = 'sent';
        state.draft.sent_evidence = args.p_evidence;
        state.po.status = 'Sent to Factory';
        state.marked += 1;
        return { data: { recorded: true, po_moved_to: 'Sent to Factory' }, error: null };
      }
      default:
        return { data: null, error: null };
    }
  };
  const client = () => ({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc,
    from: (table) => {
      const row = table === 'silo_action_requests' ? action : table === 'silo_mcp_connections' ? connection : null;
      const chain = {
        select: () => chain, eq: () => chain, order: () => chain, update: () => chain,
        insert: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'stored' }, error: null }) }) }),
        maybeSingle: async () => ({ data: row, error: null }),
      };
      return chain;
    },
  });
  return { state, makeClient: () => client() };
}

const fetchWithPdf = (realFetch) => async (url, init) => {
  if (String(url).includes('po-document')) {
    return {
      ok: true, status: 200,
      arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer,
      headers: { get: () => 'application/pdf' },
    };
  }
  return realFetch(url, init);
};

const press = (handle) => handle(new Request('https://fn/silo-action-run', {
  method: 'POST',
  headers: { Authorization: 'Bearer user.jwt', 'Content-Type': 'application/json' },
  body: JSON.stringify({ action_id: ACTION }),
}));

const PASS = { ok: true };
const run = (db, fetchImpl) => createHandler({
  makeClient: db.makeClient,
  env: (name) => ENV[name] || '',
  fetchImpl,
  now: () => new Date('2026-12-05T00:00:00Z'),
  checkIntegration: () => PASS,
  checkMfa: async () => PASS,
});

test('one email arrives, the PO is marked once, and pressing Send again sends nothing', async () => {
  const mailbox = await startMailbox(() => ({
    result: {
      content: [{ type: 'text', text: 'Sent.' }],
      structuredContent: { status: 'sent', message_id: '<18f2c9a@mail.test>', thread_id: 't-1' },
    },
  }));
  try {
    const db = makeDatabase(mailbox.url);
    const handle = run(db, fetchWithPdf(globalThis.fetch));

    const first = await press(handle);
    const body = await first.json();
    assert.equal(first.status, 200, body.message);
    assert.equal(body.ok, true);
    assert.equal(body.evidence, '<18f2c9a@mail.test>', 'the provider’s own id is what SILO records');

    // 1. exactly one email
    assert.equal(mailbox.sent.length, 1);
    assert.equal(mailbox.sent[0].to, 'orders@factory.test');
    assert.deepEqual(mailbox.sent[0].cc, ['brett@buyer.test']);
    assert.equal(mailbox.sent[0].attachments[0].filename, 'PO-341.pdf');
    assert.ok(mailbox.sent[0].attachments[0].content_base64.length > 0, 'the PDF travelled with it');
    assert.notEqual(mailbox.sent[0].attachments[0].content_base64, PDF_BASE64, 'the placeholder was filled');

    // 2. marked once, and the PO moved
    assert.equal(db.state.marked, 1);
    assert.equal(db.state.po.status, 'Sent to Factory');
    assert.equal(db.state.draft.sent_evidence, '<18f2c9a@mail.test>');

    // 3. a second press sends nothing at all
    const second = await press(handle);
    const again = await second.json();
    assert.ok(second.status >= 400, 'a second press is refused, whichever guard catches it first');
    assert.equal(mailbox.sent.length, 1, 'the mailbox was not asked a second time');
    assert.equal(db.state.marked, 1, 'and nothing was recorded twice');
    assert.ok(again.ok !== true, `a second press must not report a send: ${JSON.stringify(again)}`);
  } finally {
    await mailbox.close();
  }
});

test('a mailbox that only says "success" leaves the purchase order alone', async () => {
  // The message DID leave this server, which is exactly why this case is
  // dangerous: SILO cannot tell it from a saved draft, so it refuses to say
  // either way and the person is sent to the sent folder.
  const mailbox = await startMailbox(() => ({
    result: { content: [], structuredContent: { status: 'success', id: 'op-1' } },
  }));
  try {
    const db = makeDatabase(mailbox.url);
    const res = await press(run(db, fetchWithPdf(globalThis.fetch)));
    const body = await res.json();
    assert.equal(res.status, 502);
    assert.equal(body.outcome, 'unconfirmed');
    assert.equal(db.state.marked, 0, 'nothing may be marked sent on a generic success');
    assert.equal(db.state.po.status, 'Draft');
    assert.match(body.message, /did not confirm a send/);
  } finally {
    await mailbox.close();
  }
});

test('a mailbox that saved a draft is not a mailbox that sent', async () => {
  const mailbox = await startMailbox(() => ({
    delivers: false,
    result: { content: [], structuredContent: { id: 'd-1', labelIds: ['DRAFT'], status: 'draft' } },
  }));
  try {
    const db = makeDatabase(mailbox.url);
    const body = await (await press(run(db, fetchWithPdf(globalThis.fetch)))).json();
    assert.equal(body.outcome, 'unconfirmed');
    assert.equal(mailbox.sent.length, 0);
    assert.equal(db.state.marked, 0);
    assert.equal(db.state.po.status, 'Draft');
  } finally {
    await mailbox.close();
  }
});

test('a mailbox that queued the message has not sent it', async () => {
  // Queued is the ambiguous one that matters: the provider accepted the
  // request and may yet send, reject or drop it. SILO records nothing and
  // leaves the purchase order where it was.
  const mailbox = await startMailbox(() => ({
    result: { content: [], structuredContent: { status: 'queued', message_id: 'q-1', accepted_at: '2026-12-05T00:00:00Z' } },
  }));
  try {
    const db = makeDatabase(mailbox.url);
    const body = await (await press(run(db, fetchWithPdf(globalThis.fetch)))).json();
    assert.equal(body.outcome, 'unconfirmed');
    assert.match(body.message, /queued/);
    assert.equal(db.state.marked, 0);
    assert.equal(db.state.po.status, 'Draft');
  } finally {
    await mailbox.close();
  }
});

// A server that answers in PROSE ONLY, shaped exactly like Resend's hosted
// MCP: one text block, `Email sent successfully! {"id":"..."}`, and no
// structuredContent at all. Read from its source on 2026-12-05
// (resend/resend-mcp, src/tools/emails.ts: `Email sent successfully!
// ${JSON.stringify(response.data)}`, and the REST body is `{ id }`).
test('a prose-only receipt in Resend’s shape records the send once', async () => {
  const mailbox = await startMailbox(() => ({
    result: { content: [{ type: 'text', text: 'Email sent successfully! {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}' }] },
  }));
  try {
    const db = makeDatabase(mailbox.url);
    const handle = run(db, fetchWithPdf(globalThis.fetch));

    const body = await (await press(handle)).json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.evidence, '49a3999c-0ce1-4ea6-ab68-afcd6dc2e794', 'the id out of the provider’s own line');
    assert.equal(mailbox.sent.length, 1, 'exactly one email');
    assert.ok(mailbox.sent[0].attachments[0].content_base64.length > 0, 'the PO travelled with it');
    assert.equal(db.state.marked, 1, 'marked once');
    assert.equal(db.state.po.status, 'Sent to Factory');

    const second = await press(handle);
    assert.ok(second.status >= 400, 'a replay is refused');
    assert.equal(mailbox.sent.length, 1, 'and the mailbox is not asked again');
    assert.equal(db.state.marked, 1);
  } finally {
    await mailbox.close();
  }
});

test('a prose-only receipt that does not say it SENT leaves the PO alone', async () => {
  for (const text of [
    'Email failed to send: the domain is not verified',
    '1 email(s) queued. {"id":"q-1"}',
    'Draft saved. {"id":"d-1"}',
    'Email sent successfully!',
    'Email sent successfully! Scheduled for 2026-12-06. {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}',
    'Message sent to queue. {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}',
    'Email sent successfully, enqueued for delivery. {"id":"e-1"}',
  ]) {
    const mailbox = await startMailbox(() => ({ result: { content: [{ type: 'text', text }] } }));
    try {
      const db = makeDatabase(mailbox.url);
      const body = await (await press(run(db, fetchWithPdf(globalThis.fetch)))).json();
      assert.ok(body.ok !== true, `must not count as a send: ${text}`);
      assert.equal(db.state.marked, 0, `nothing marked for: ${text}`);
      assert.equal(db.state.po.status, 'Draft');
    } finally {
      await mailbox.close();
    }
  }
});
