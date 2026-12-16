// Affiliate outreach sent from the person's own mailbox (20261212010000).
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
import { createHandler, carriesSignupLink, fillSignupLink, SIGNUP_LINK } from './handler.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const MSG = '55555555-5555-4555-8555-555555555555';
const ENV = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' };
const PASS = { ok: true };
const URL_MINTED = 'https://get-silo.com/v2/affiliates/join.html?t=abc123';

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
  id: MSG, company_entity_id: COMPANY, program_id: 'p1', channel: 'email', state: 'approved',
  recipient_email: 'Ada@Creator.example', subject: 'Partner with us?', body: 'Hi Ada, join here: {signup_link}', token_id: null,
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
  affiliate_outreach_drafts: [MESSAGE_ROW],
  silo_action_requests: (s) => (s.op === 'insert' ? [{ id: ACTION, expires_at: null }] : []),
};

// ---- the placeholder helpers ---------------------------------------------
test('the link fills every place the placeholder stands, and only there', () => {
  const args = { to: ['a@x.example'], body: `Hi ${SIGNUP_LINK} and again ${SIGNUP_LINK}`, nested: [{ t: 'none' }] };
  assert.equal(carriesSignupLink(args), true);
  assert.equal(carriesSignupLink({ body: 'no link' }), false);
  const out = fillSignupLink(args, URL_MINTED);
  assert.equal(out.body, `Hi ${URL_MINTED} and again ${URL_MINTED}`);
  assert.deepEqual(out.to, ['a@x.example']);
});

// ---- the sender probe -----------------------------------------------------
test('Studio is told which mailbox would send, and why none would', async () => {
  const ok = await (await handlerFor(fakeDb({ tables: TABLES }))(request({ mode: 'outreach_sender' }))).json();
  assert.deepEqual([ok.via, ok.blocked], ['Gmail', null]);
  const none = await (await handlerFor(fakeDb({ tables: { ...TABLES, silo_mcp_connections_v: [{ ...CONNECTION_ROW, write_allowlist: [] }] } }))(request({ mode: 'outreach_sender' }))).json();
  assert.equal(none.via, null);
  assert.match(none.blocked, /no connected mailbox/);
});

// ---- the mailbox strip (20261213010000) -------------------------------------
const CATALOG = [
  { slug: 'mailco', name: 'MailCo', sign_in_route: 'own_client', icon_file: 'mailco.svg', offers: ['send_email'], active: true, native_provider: null, sort: 1 },
  { slug: 'nat', name: 'Native', sign_in_route: 'discover', icon_file: null, offers: ['send_email'], active: true, native_provider: 'shopify', sort: 2 },
  { slug: 'listed', name: 'Listed', sign_in_route: 'not_available', icon_file: null, offers: ['send_email'], active: true, native_provider: null, sort: 3 },
  { slug: 'open', name: 'OpenMail', sign_in_route: 'discover', icon_file: null, offers: ['send_email'], active: true, native_provider: null, sort: 4 },
];
const NO_SENDER = { ...TABLES, silo_mcp_connections_v: [{ ...CONNECTION_ROW, write_allowlist: [] }], silo_mcp_catalog: CATALOG };
const probe = async (tables) => (await handlerFor(fakeDb({ tables }))(request({ mode: 'outreach_sender' }))).json();

test('a connected mailbox says which connection; a signed-out one is never a way to send', async () => {
  const fine = await probe(TABLES);
  assert.deepEqual([fine.via, fine.connection_id, fine.lapsed, fine.connect], ['Gmail', CONNECTION, [], []]);
  // Signed out: not the sender, listed to sign in to again, nothing to connect.
  const lapsed = await probe({ ...TABLES, silo_mcp_connections_v: [{ ...CONNECTION_ROW, needs_reauth: true }], silo_mcp_catalog: CATALOG });
  assert.equal(lapsed.via, null);
  assert.deepEqual(lapsed.lapsed, [{ connection_id: CONNECTION, label: 'Gmail' }]);
  assert.deepEqual(lapsed.connect, []);
});

test('one mailbox fine and one signed out: send from the fine one, list the other (review of #1668)', async () => {
  const WORK = '99999999-0000-4000-8000-0000000000ff';
  const mixed = await probe({ ...TABLES,
    silo_mcp_connections_v: [{ ...CONNECTION_ROW, needs_reauth: true }, { ...CONNECTION_ROW, id: WORK, label: 'Work mail', needs_reauth: false }],
    silo_mcp_results: [{ connection_id: CONNECTION, payload: { tools: [GMAIL_SEND] }, created_at: '2026-12-12T00:00:00Z' },
      { connection_id: WORK, payload: { tools: [GMAIL_SEND] }, created_at: '2026-12-12T00:00:00Z' }] });
  assert.equal(mixed.via, 'Work mail');
  assert.equal(mixed.choices, null);
  assert.equal(mixed.connection_id, WORK);
  assert.deepEqual(mixed.lapsed, [{ connection_id: CONNECTION, label: 'Gmail' }]);
});

test('with no mailbox, the vendors that send email are offered from catalog data', async () => {
  const none = await probe(NO_SENDER);
  assert.equal(none.via, null);
  // A native-integration row and a listed-only row are never a Connect button.
  assert.deepEqual(none.connect.map((v) => [v.slug, v.ready]), [['mailco', false], ['open', true]]);
  const saved = await probe({ ...NO_SENDER, silo_mcp_workspace_clients_v: [{ catalog_slug: 'mailco' }] });
  assert.deepEqual(saved.connect.map((v) => [v.slug, v.ready]), [['mailco', true], ['open', true]]);
});

// Two mailboxes may share a label (an owned and a shared "Gmail"): each is
// named by its connection id, and the card is raised for that exact one
// (review of #1668, cycle 2).
const TWIN = '99999999-0000-4000-8000-0000000000ee';
const twins = (lapsedTwin) => ({ ...TABLES,
  silo_mcp_connections_v: [{ ...CONNECTION_ROW, needs_reauth: false }, { ...CONNECTION_ROW, id: TWIN, needs_reauth: lapsedTwin }],
  silo_mcp_results: [{ connection_id: CONNECTION, payload: { tools: [GMAIL_SEND] }, created_at: '2026-12-12T00:00:00Z' },
    { connection_id: TWIN, payload: { tools: [GMAIL_SEND] }, created_at: '2026-12-12T00:00:00Z' }] });
const draftOn = async (tables, inputs) => {
  const db = fakeDb({ tables });
  const res = await handlerFor(db)(request({ mode: 'draft', capability: 'send_affiliate_outreach', target: MSG, inputs }));
  const made = db.writes.find((w) => w.kind === 'insert' && w.table === 'silo_action_requests');
  return { status: res.status, body: await res.json(), connection: made?.payload?.connection_id ?? null };
};

test('same label, one signed out: Studio is told the healthy one by id, and the draft uses exactly it', async () => {
  const p = await probe(twins(true));
  assert.deepEqual(p.senders, [{ connection_id: CONNECTION, label: 'Gmail' }]);
  assert.deepEqual(p.lapsed, [{ connection_id: TWIN, label: 'Gmail' }]);
  assert.equal(p.connection_id, CONNECTION);
  const ok = await draftOn(twins(true), { connection_id: CONNECTION });
  assert.equal(ok.connection, CONNECTION);
  // Asked for the signed-out one by id: refused, nothing proposed.
  const no = await draftOn(twins(true), { connection_id: TWIN });
  assert.equal(no.status, 409);
  assert.match(no.body.error, /sign in again/);
  assert.equal(no.connection, null);
});

test('same label, both healthy: the card is raised for the one pressed, not the first match', async () => {
  const p = await probe(twins(false));
  assert.deepEqual(p.senders.map((c) => c.connection_id), [CONNECTION, TWIN]);
  const second = await draftOn(twins(false), { connection_id: TWIN });
  assert.equal(second.connection, TWIN);
});

test('a catalog that cannot be read offers nothing, and still answers', async () => {
  const broken = await probe({ ...NO_SENDER, silo_mcp_catalog: () => { throw new Error('boom'); } });
  assert.equal(broken.ok, true);
  assert.deepEqual(broken.connect, []);
});

// ---- the card ------------------------------------------------------------
test('the card is the message a person wrote, to its one recipient, with the link still a placeholder', async () => {
  const db = fakeDb({ tables: TABLES });
  const res = await handlerFor(db)(request({ mode: 'draft', capability: 'send_affiliate_outreach', target: MSG }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.action.via, 'Gmail');
  const card = db.writes.find((w) => w.kind === 'insert' && w.table === 'silo_action_requests').payload;
  assert.equal(card.capability, 'send_affiliate_outreach');
  assert.equal(card.target_table, 'affiliate_outreach_drafts');
  assert.equal(card.target_id, MSG);
  assert.deepEqual(card.detail.arguments.to, ['ada@creator.example']);
  assert.equal(card.detail.arguments.body, 'Hi Ada, join here: {signup_link}');
  assert.ok(!('attachments' in card.detail.arguments), 'an outreach email carries no document');
  assert.ok(!('cc' in card.detail.arguments) && !('bcc' in card.detail.arguments), 'and copies nobody');
  assert.equal(db.writes.filter((w) => w.kind === 'rpc' && /claim|mint/.test(w.name)).length, 0, 'drafting mints no link');
});
test('a message whose placeholder was edited out still carries their link', async () => {
  const db = fakeDb({ tables: { ...TABLES, affiliate_outreach_drafts: [{ ...MESSAGE_ROW, body: 'Hi Ada' }] } });
  await handlerFor(db)(request({ mode: 'draft', capability: 'send_affiliate_outreach', target: MSG }));
  const card = db.writes.find((w) => w.kind === 'insert' && w.table === 'silo_action_requests').payload;
  assert.equal(card.detail.arguments.body, 'Hi Ada\n\n{signup_link}');
});
test('a DM, a sent message, or one already carrying a link raises no card', async () => {
  for (const [patch, re] of [
    [{ channel: 'dm', recipient_email: null }, /no email address/],
    [{ state: 'sent' }, /already sent/],
    [{ token_id: 'tok-1' }, /already carries a sign-up link/],
  ]) {
    const db = fakeDb({ tables: { ...TABLES, affiliate_outreach_drafts: [{ ...MESSAGE_ROW, ...patch }] } });
    const out = await (await handlerFor(db)(request({ mode: 'draft', capability: 'send_affiliate_outreach', target: MSG }))).json();
    assert.match(out.error, re);
    assert.equal(db.writes.filter((w) => w.kind === 'insert').length, 0);
  }
});
test('no connected mailbox raises no card, and says why', async () => {
  const db = fakeDb({ tables: { ...TABLES, silo_mcp_connections_v: [] } });
  const out = await (await handlerFor(db)(request({ mode: 'draft', capability: 'send_affiliate_outreach', target: MSG }))).json();
  assert.match(out.error, /no connected mailbox/);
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

function sendWorld(serverUrl, { claimError = null, releaseError = null, catalog = null } = {}) {
  const state = { runs: new Map(), token: null, minted: 0, released: 0, marked: 0, evidence: null, calls: [] };
  const action = {
    id: ACTION, company_entity_id: COMPANY, capability: 'send_affiliate_outreach', title: 'Send outreach',
    detail: { tool_name: 'send_message', arguments: { to: ['ada@creator.example'], subject: 'Partner with us?', body: 'Hi Ada, join here: {signup_link}' } },
    target_id: MSG, connection_id: CONNECTION, status: 'approved', approved_by: USER, attempts: 0,
  };
  const connection = {
    id: CONNECTION, label: 'Gmail', server_url: serverUrl, auth_kind: 'bearer', auth_token: 'test-token',
    tool_allowlist: ['send_message'], write_allowlist: ['send_message'], enabled: true, company_entity_id: COMPANY, owner_user_id: USER,
    catalog_slug: catalog ? catalog.slug : null,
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
      case 'silo_action_outreach_claim':
        if (claimError) return { data: null, error: { message: claimError } };
        if (state.token) return { data: null, error: { message: 'already_has_link: that message already carries a sign-up link' } };
        state.minted += 1;
        state.token = `tok-${state.minted}`;
        return { data: { draft_id: MSG, to: 'ada@creator.example', subject: 'Partner with us?', body: 'Hi Ada, join here: {signup_link}', token_id: state.token, signup_url: URL_MINTED }, error: null };
      case 'silo_action_outreach_release':
        if (releaseError) return { data: null, error: { message: releaseError } };
        if (args.p_token_id === state.token) { state.token = null; state.released += 1; return { data: 1, error: null }; }
        return { data: 0, error: null };
      case 'silo_action_outreach_mark_sent':
        if (!state.token) return { data: null, error: { message: 'not_claimed' } };
        state.marked += 1; state.evidence = args.p_evidence;
        return { data: { state: 'sent' }, error: null };
      default: return { data: null, error: null };
    }
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc,
    from: (table) => {
      const row = table === 'silo_action_requests' ? action : table === 'silo_mcp_connections' ? connection : table === 'silo_mcp_catalog' ? catalog : null;
      const c = { select: () => c, eq: () => c, order: () => c, update: () => c, maybeSingle: async () => ({ data: row, error: null }),
        insert: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'x' }, error: null }) }) }) };
      return c;
    },
  };
  return { state, makeClient: () => client };
}
const press = (handle) => handle(request({ action_id: ACTION }));

test('one email with their real link arrives, it is marked once, and a second press sends nothing', async () => {
  const mailbox = await startMailbox(() => ({ result: { content: [{ type: 'text', text: 'Sent.' }], structuredContent: { status: 'sent', id: '1a25457049462862', threadId: 't1' } } }));
  try {
    const w = sendWorld(mailbox.url);
    const handle = handlerFor(w, globalThis.fetch);
    const first = await press(handle);
    const body = await first.json();
    assert.equal(first.status, 200, JSON.stringify(body));
    assert.equal(body.evidence, '1a25457049462862');
    assert.equal(mailbox.sent.length, 1);
    assert.deepEqual(mailbox.sent[0].to, ['ada@creator.example']);
    assert.equal(mailbox.sent[0].body, `Hi Ada, join here: ${URL_MINTED}`, 'their own link, never the placeholder');
    assert.equal(w.state.marked, 1);
    assert.equal(w.state.minted, 1);
    assert.ok(w.state.calls.indexOf('silo_action_run_start') < w.state.calls.indexOf('silo_action_outreach_claim'), 'the run is taken before a link is minted');

    const again = await press(handle);
    assert.ok(again.status >= 400);
    assert.equal(mailbox.sent.length, 1, 'the mailbox is not asked again');
    assert.equal(w.state.minted, 1, 'and no second link is minted');
  } finally { await mailbox.close(); }
});

test('a mailbox that refuses sends nothing, and the unsent link is handed back', async () => {
  const mailbox = await startMailbox(() => ({ delivers: false, result: { isError: true, content: [{ type: 'text', text: 'Invalid To header' }] } }));
  try {
    const w = sendWorld(mailbox.url);
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.notEqual(body.ok, true);
    assert.equal(w.state.marked, 0);
    assert.equal(body.status, 'failed', JSON.stringify(body));
    assert.equal(w.state.released, 1, 'a certain refusal hands the link back');
  } finally { await mailbox.close(); }
});

test('a mailbox that only says "success" is not a send: nothing marked, and the link is kept', async () => {
  const mailbox = await startMailbox(() => ({ result: { content: [], structuredContent: { status: 'success' } } }));
  try {
    const w = sendWorld(mailbox.url);
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.outcome, 'unconfirmed');
    assert.equal(w.state.marked, 0);
    assert.equal(w.state.released, 0, 'it may be in their inbox with that link');
  } finally { await mailbox.close(); }
});

// Gmail's send_message answers { id, threadId } and no label. Its catalog row
// says that tool returns an id only once the message is sent (sent_on_id), so
// the id is the proof and SILO stamps the row itself (Blake 2026-12-16: Jon
// connected Gmail, sent, and still had to mark it by hand).
const GMAIL = { slug: 'gmail', sent_on_id: ['send_message'] };
test('a vendor whose send tool returns an id only once sent: that id marks it sent', async () => {
  const mailbox = await startMailbox(() => ({ result: { content: [{ type: 'text', text: '{"id":"19b2c","threadId":"19b2c"}' }], structuredContent: { id: '19b2c', threadId: '19b2c', viewUrl: 'https://mail.google.com/x' } } }));
  try {
    const w = sendWorld(mailbox.url, { catalog: GMAIL });
    const res = await press(handlerFor(w, globalThis.fetch));
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.evidence, '19b2c');
    assert.equal(w.state.marked, 1, 'stamped by SILO, nobody marks it by hand');
  } finally { await mailbox.close(); }
});

test('the same bare id from a vendor that promises nothing stays unconfirmed', async () => {
  const mailbox = await startMailbox(() => ({ result: { content: [], structuredContent: { id: '19b2c', threadId: '19b2c' } } }));
  try {
    const w = sendWorld(mailbox.url, { catalog: { slug: 'mailco', sent_on_id: [] } });
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.outcome, 'unconfirmed');
    assert.equal(w.state.marked, 0);
  } finally { await mailbox.close(); }
});

test('a vendor promise never lifts a denial: a saved draft with an id is still not a send', async () => {
  const mailbox = await startMailbox(() => ({ result: { content: [], structuredContent: { id: 'd1', labelIds: ['DRAFT'] } } }));
  try {
    const w = sendWorld(mailbox.url, { catalog: GMAIL });
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.outcome, 'unconfirmed');
    assert.equal(w.state.marked, 0);
  } finally { await mailbox.close(); }
});

test('a claim the database refuses sends nothing and settles the run', async () => {
  const mailbox = await startMailbox(() => ({ result: { structuredContent: { status: 'sent', id: 'x' } } }));
  try {
    const w = sendWorld(mailbox.url, { claimError: 'suppressed: this person asked not to be contacted' });
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.status, 'failed');
    assert.match(body.message, /asked not to be contacted/);
    assert.equal(mailbox.sent.length, 0);
    assert.equal([...w.state.runs.values()][0].outcome, 'error', 'the run does not hang as running');
  } finally { await mailbox.close(); }
});

test('a refused send whose link could not be taken back says so, and how to recover', async () => {
  const mailbox = await startMailbox(() => ({ delivers: false, result: { isError: true, content: [{ type: 'text', text: 'Invalid To header' }] } }));
  try {
    const w = sendWorld(mailbox.url, { releaseError: 'permission denied' });
    const body = await (await press(handlerFor(w, globalThis.fetch))).json();
    assert.equal(body.status, 'failed');
    assert.equal(body.link_kept, true);
    assert.match(body.message, /Copy a new link/);
    assert.equal(w.state.marked, 0);
  } finally { await mailbox.close(); }
});
