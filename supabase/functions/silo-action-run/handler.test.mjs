// silo-action-run: the rules that decide whether something leaves SILO.
//
// Every test here is a thing that must NOT happen: a send to an address nobody
// chose, a send whose confirmation never came recorded as done, a write tool
// nobody allowed, an approval by someone who is not the approver. The happy
// path is one test; the refusals are the point.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from './handler.mjs';
import { checkRecipients, fillPlaceholders, hasPlaceholder, PDF_BASE64 } from './connections-lib.mjs';
import { parseRpcBody, pickEvidence, pickSendProof, resultSummary } from './mcp-client.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const PO = '55555555-5555-4555-8555-555555555555';
const DRAFT = '66666666-6666-4666-8666-666666666666';
const RUN = '77777777-7777-4777-8777-777777777777';

const ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

const ACTION_ROW = {
  id: ACTION,
  company_entity_id: COMPANY,
  capability: 'send_po_email',
  title: 'Send PO 341',
  detail: {
    tool_name: 'send_email',
    arguments: {
      to: 'orders@factory.example',
      cc: ['brett@buyer.example'],
      subject: 'PO 341',
      body: 'Attached.',
      attachments: [{ filename: '{{po_pdf_filename}}', content_base64: PDF_BASE64 }],
    },
  },
  target_id: PO,
  connection_id: CONNECTION,
  status: 'approved',
  approved_by: USER,
  attempts: 0,
};

const CONNECTION_ROW = {
  id: CONNECTION,
  label: 'Gmail',
  server_url: 'https://mcp.example/mcp',
  auth_kind: 'bearer',
  auth_token: 'workspace-token',
  tool_allowlist: ['send_email', 'search_messages'],
  write_allowlist: ['send_email'],
  enabled: true,
  company_entity_id: COMPANY,
};

const CLAIM = {
  draft_id: DRAFT,
  po_header_id: PO,
  to: 'orders@factory.example',
  cc: ['brett@buyer.example'],
  subject: 'PO 341',
  body: 'Attached.',
  attachment: { filename: 'PO-341.pdf', url_path: '/functions/v1/po-document?t=raw' },
};

// A fake Supabase client pair. The caller's reads come from `callerRows`; the
// service role's from `adminRows`. Every rpc is recorded, which is how the
// tests assert what was and was not written.
function clients({ actionRow = ACTION_ROW, connection = CONNECTION_ROW, claim = CLAIM, rpc = {}, approveError = null, runStart = { run_id: RUN, acquired: true, outcome: 'running' }, actionsEnabled = true, gateError = null, updateError = null } = {}) {
  const calls = [];
  const make = (isAdmin) => ({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name, args) => {
      calls.push({ client: isAdmin ? 'admin' : 'caller', name, args });
      if (name === 'silo_actions_enabled') return { data: actionsEnabled, error: gateError };
      if (name === 'silo_action_approve') return { data: { status: 'approved' }, error: approveError };
      if (name === 'silo_action_po_email_claim') return rpc.claim ? rpc.claim(args) : { data: claim, error: null };
      if (name === 'silo_action_run_start') return { data: runStart, error: null };
      if (name === 'silo_action_run_settle') return { data: { run_id: RUN }, error: null };
      if (name === 'silo_action_po_email_mark_sent') {
        return rpc.markSent ? rpc.markSent(args) : { data: { po_moved_to: 'Sent to Factory' }, error: null };
      }
      return { data: null, error: null };
    },
    from: (table) => {
      const row = table === 'silo_action_requests' ? actionRow
        : table === 'silo_mcp_connections' ? connection
          : table === 'silo_mcp_connections_v' ? connection
            : null;
      const chain = {
        // The connections VIEW is read as a list and awaited directly, the way
        // PostgREST answers one. Everything else keeps the old shape.
        ...(table === 'silo_mcp_connections_v'
          ? { then: (resolve) => Promise.resolve({ data: row ? [row] : [], error: null }).then(resolve) }
          : {}),
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        insert: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'stored' }, error: null }) }) }),
        // An update is awaited directly, so it has to answer like PostgREST
        // does. updateError lets a test make one fail, which is how a mark
        // that does not land can be driven.
        update: (patch) => {
          calls.push({ client: isAdmin ? 'admin' : 'caller', table, update: patch });
          return updateError
            ? { eq: function eq() { return this; }, select: function select() { return this; },
                then: (resolve) => Promise.resolve({ data: null, error: updateError }).then(resolve) }
            : chain;
        },
        maybeSingle: async () => ({ data: row, error: null }),
      };
      if (table !== 'silo_mcp_connections_v') chain.then = undefined;
      calls.push({ client: isAdmin ? 'admin' : 'caller', table });
      return chain;
    },
  });
  const caller = make(false);
  const admin = make(true);
  return {
    calls,
    makeClient: (_url, key) => (key === ENV.SUPABASE_SERVICE_ROLE_KEY ? admin : caller),
  };
}

function fetchStub({ toolResult, status = 200, pdf = true, throws = null } = {}) {
  return async (url, init) => {
    if (String(url).includes('po-document')) {
      return pdf
        ? { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer, headers: { get: () => 'application/pdf' } }
        : { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => null } };
    }
    if (throws) throw throws;
    const body = JSON.parse(init.body);
    const result = body.method === 'initialize'
      ? { protocolVersion: '2025-06-18', serverInfo: { name: 'fake' } }
      : body.method === 'tools/call'
        ? toolResult
        : {};
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => (name === 'content-type' ? 'application/json' : null) },
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }),
    };
  };
}

const request = (body, auth = 'Bearer user.jwt') => new Request('https://fn/silo-action-run', {
  method: 'POST',
  headers: { Authorization: auth, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const PASS = { ok: true };
const handler = (opts = {}, { checkIntegration = () => PASS, checkMfa = async () => PASS } = {}) => {
  const { makeClient, calls } = clients(opts.clients || {});
  return {
    calls,
    handle: createHandler({
      makeClient,
      env: (name) => ENV[name] || '',
      fetchImpl: opts.fetchImpl || fetchStub({ toolResult: { content: [{ type: 'text', text: 'sent' }], structuredContent: { status: 'sent', message_id: 'msg-1', labelIds: ['SENT'] } } }),
      now: () => new Date('2026-12-05T00:00:00Z'),
      checkIntegration,
      checkMfa,
    }),
  };
};

test('a confirmed send is recorded, with the message id as evidence', async () => {
  const { handle, calls } = handler();
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.evidence, 'msg-1');
  const settle = calls.find((c) => c.name === 'silo_action_run_settle');
  assert.equal(settle.args.p_outcome, 'ok');
  assert.equal(settle.args.p_evidence, 'msg-1');
  // Marked sent only AFTER the server confirmed.
  const order = calls.filter((c) => c.name).map((c) => c.name);
  assert.ok(order.indexOf('silo_action_po_email_mark_sent') < order.indexOf('silo_action_run_settle'));
});

test('the approval is recorded as the CALLER, before the service role appears', async () => {
  const { handle, calls } = handler();
  await handle(request({ action_id: ACTION }));
  const approve = calls.find((c) => c.name === 'silo_action_approve');
  assert.equal(approve.client, 'caller', 'the approval must carry the person’s own token');
  const firstAdmin = calls.findIndex((c) => c.client === 'admin');
  assert.ok(calls.indexOf(approve) < firstAdmin, 'the service role must not run before the approval');
});

test('a timeout before the session opened is NOT a send: nothing left SILO', async () => {
  // This stub throws on EVERY request, so the failure lands in the connect
  // phase: the tools/call was never sent. That is the one case where a
  // timeout is certain, and it keeps its own name in the record.
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const { handle, calls } = handler({ fetchImpl: fetchStub({ throws: abort }) });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.outcome, 'timeout');
  assert.match(body.message, /cannot say whether/i);
  assert.equal(calls.find((c) => c.name === 'silo_action_run_settle').args.p_outcome, 'timeout');
  assert.ok(!calls.some((c) => c.name === 'silo_action_po_email_mark_sent'), 'nothing is marked sent');
});

test('a send the server did not confirm is left waiting, never recorded as sent', async () => {
  const { handle, calls } = handler({
    fetchImpl: fetchStub({ toolResult: { content: [] } }),
  });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(body.outcome, 'unconfirmed');
  assert.ok(!calls.some((c) => c.name === 'silo_action_po_email_mark_sent'));
});

test('a send that went out but could not be recorded says so, and does not invite a resend', async () => {
  const { handle } = handler({
    clients: { rpc: { markSent: () => ({ data: null, error: { message: 'draft_moved' } }) } },
  });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.outcome, 'sent_not_recorded');
  assert.match(body.message, /Do not send it again/);
  assert.equal(body.evidence, 'msg-1');
});

test('an extra recipient stops the send, and the PO is never marked', async () => {
  const sneaky = structuredClone(ACTION_ROW);
  sneaky.detail.arguments.bcc = ['someone@else.example'];
  const { handle, calls } = handler({ clients: { actionRow: sneaky } });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 422);
  assert.match((await res.json()).error, /someone@else\.example/);
  assert.ok(!calls.some((c) => c.name === 'silo_action_run_start'), 'no attempt is even opened');
});

test('a tool nobody marked as sending is refused, however the action asks', async () => {
  const action = structuredClone(ACTION_ROW);
  action.detail.tool_name = 'search_messages';
  const { handle } = handler({ clients: { actionRow: action } });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /not one of the tools/);
});

test('a switched-off connection, and one with no sign-in, both refuse', async () => {
  for (const [patch, expected] of [[{ enabled: false }, /switched off/], [{ auth_token: null }, /signing in again/]]) {
    const { handle } = handler({ clients: { connection: { ...CONNECTION_ROW, ...patch } } });
    const res = await handle(request({ action_id: ACTION }));
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, expected);
  }
});

test('only the person who approved it may run it', async () => {
  const { handle } = handler({ clients: { actionRow: { ...ACTION_ROW, approved_by: 'someone-else' } } });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /approved an action/);
});

test('a draft with nowhere to attach the PO is refused', async () => {
  const action = structuredClone(ACTION_ROW);
  action.detail.arguments.attachments = [{ filename: 'PO.pdf', content_base64: 'hand-written' }];
  const { handle } = handler({ clients: { actionRow: action } });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 422);
  assert.match((await res.json()).error, /nowhere to attach/);
});

test('an already-done action is a replay, not a second send', async () => {
  const { handle, calls } = handler({ clients: { actionRow: { ...ACTION_ROW, status: 'done' } } });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.deepEqual([body.ok, body.replayed], [true, true]);
  assert.ok(!calls.some((c) => c.name === 'silo_action_po_email_claim'));
});

test('both gates refuse before anything is read', async () => {
  for (const gates of [
    { checkIntegration: () => ({ ok: false, status: 403, code: 'integration_not_allowed', message: 'no' }) },
    { checkMfa: async () => ({ ok: false, status: 403, code: 'mfa_required', message: 'code' }) },
  ]) {
    const { handle, calls } = handler({}, { checkIntegration: () => PASS, checkMfa: async () => PASS, ...gates });
    const res = await handle(request({ action_id: ACTION }));
    assert.equal(res.status, 403);
    assert.ok(!calls.some((c) => c.client === 'admin'), 'nothing reads the connection token');
  }
});

test('an unwired gate refuses rather than passing', async () => {
  const { makeClient } = clients();
  const handle = createHandler({ makeClient, env: (n) => ENV[n] || '', fetchImpl: fetchStub({}) });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 503);
});

test('a read goes through the allowlist, and a write tool cannot be read-called', async () => {
  const rows = [{ ...CONNECTION_ROW }];
  const makeClient = (_url, key) => ({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name) => ({ data: name === 'silo_actions_enabled' ? true : null, error: null }),
    from: () => ({
      select: function () { return this; },
      eq: function () { return this; },
      order: function () { return this; },
      insert: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'stored' }, error: null }) }) }),
      update: function () { return this; },
      maybeSingle: async () => ({ data: key === ENV.SUPABASE_SERVICE_ROLE_KEY ? CONNECTION_ROW : rows[0], error: null }),
      then: (resolve) => resolve({ data: rows, error: null }),
    }),
  });
  const handle = createHandler({
    makeClient,
    env: (n) => ENV[n] || '',
    fetchImpl: fetchStub({ toolResult: { content: [{ type: 'text', text: 'two messages' }], structuredContent: { as_of: '2026-12-04T10:00:00Z' } } }),
    now: () => new Date('2026-12-05T00:00:00Z'),
    checkIntegration: () => PASS,
    checkMfa: async () => PASS,
  });

  const refused = await handle(request({ mode: 'call', connection: 'Gmail', tool: 'send_email' }));
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /changes something outside SILO/);

  const allowed = await handle(request({ mode: 'call', connection: 'Gmail', tool: 'search_messages', arguments: { q: 'invoice' } }));
  const body = await allowed.json();
  assert.equal(allowed.status, 200);
  // The server's own as_of is kept, not the time of the call.
  assert.equal(body.as_of, '2026-12-04T10:00:00.000Z');

  // A mislabeled, enabled Linear write must fail at the server boundary.
  rows[0] = { ...rows[0], label: 'Team work', server_url: 'https://mcp.linear.app/mcp',
    catalog_slug: null, tool_allowlist: ['save_issue', 'list_issues'], write_allowlist: [] };
  const linear = await handle(request({ mode: 'call', connection: 'Team work', tool: 'save_issue' }));
  assert.equal(linear.status, 403);
  assert.match((await linear.json()).error, /before proposing it for approval/);
});

// ---- Filling the new rows of a person's own build -----------------------

test('fill reads each row through the caller\'s own connection, read tools only, and returns values without storing any', async () => {
  const columns = [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Action', type: 'text', fill: 'What to do' }];
  const detail = { tool: 'search_messages', argument: 'id', text: 'body' };
  const rpcs = [], models = [];
  const makeClient = (_url, key) => ({
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
    rpc: async (name, args) => { rpcs.push([name, args]); return { data: name === 'active_company_id' ? 'co-1' : name.startsWith('ai_credit') ? { ok: true, mode: 'shadow', outcome: 'succeeded' } : true, error: null }; },
    from: () => ({ select() { return this; }, eq() { return this; }, insert() { return this; }, update() { return this; },
      maybeSingle: async () => ({ data: key === ENV.SUPABASE_SERVICE_ROLE_KEY ? CONNECTION_ROW : null, error: null }),
      then: (resolve) => resolve({ data: [{ id: CONNECTION, label: 'Gmail', company_entity_id: CONNECTION_ROW.company_entity_id, server_url: CONNECTION_ROW.server_url,
        tool_allowlist: ['search_messages', 'send_email'], write_allowlist: ['send_email'], enabled: true }], error: null }) }) });
  const app = fetchStub({ toolResult: { content: [{ type: 'text', text: '' }], structuredContent: { body: 'Please ship by Friday' } } });
  const handle = createHandler({ makeClient, env: (n) => (n === 'ANTHROPIC_API_KEY' ? 'k' : ENV[n] || ''), now: () => new Date('2026-12-05T00:00:00Z'), checkIntegration: () => PASS, checkMfa: async () => PASS,
    fetchImpl: async (url, init) => { if (!String(url).includes('api.anthropic.com')) return app(url, init);
      models.push(JSON.parse(init.body)); return new Response(JSON.stringify({ stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 5 }, content: [{ type: 'tool_use', name: 'fill_rows', input: { rows: [{ row: 1, c1: 'Ship by Friday' }] } }] }), { status: 200 }); } });
  const ask = async (over = {}) => (await handle(request({ mode: 'fill', connection: 'Gmail', detail, columns, rows: [{ _key: 'm1', Subject: 'Tags', _due: { n: 0 } }], build_id: 'not-an-id', ...over }))).json();
  assert.deepEqual(await ask(), { ok: true, patches: { m1: { full: 'Please ship by Friday', cells: { Action: 'Ship by Friday' } } }, unread: 0, stopped: null });
  const open = rpcs.find(([n]) => n === 'ai_credit_open')[1];
  assert.deepEqual([open.p_company, open.p_user, open.p_source_ref], ['co-1', 'user-1', null], 'the workspace and person are the signed-in ones');
  assert.ok(JSON.stringify(models[0].messages).includes('ship by Friday'));
  // A tool that changes something is never the second read.
  const writes = await ask({ detail: { ...detail, tool: 'send_email' } });
  assert.deepEqual([writes.unread, writes.patches.m1.n, models.length], [1, 1, 1]);
  assert.deepEqual(await ask({ rows: [] }), { ok: true, patches: {}, unread: 0, stopped: null });
  // Bound to a mailbox that is gone, another of its name is not read.
  const gone = await ask({ connection_id: '99999999-9999-4999-8999-999999999999' });
  assert.deepEqual([gone.unread, gone.patches.m1.full, models.length], [1, undefined, 1]);
});

test('a brief is written only for the owner of a saved build, where briefs are on', async () => {
  const BUILD = '35dfb229-0000-4000-8000-000000000001', asked = [];
  const ask = async ({ owner = 'user-1', meta = { build_briefs: 'on' }, body = {}, found = true } = {}) => {
    const makeClient = () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
      rpc: async (name) => ({ data: name === 'active_company_id' ? 'co-1' : name.startsWith('ai_credit') ? { ok: true, mode: 'shadow', outcome: 'succeeded' } : true, error: null }),
      from: (t) => { const f = {}; const q = { select: () => q, eq: (c, v) => { f[c] = v; return q; }, maybeSingle: async () => ({ data: t === 'silo_builds' ? (found && f.company_entity_id === 'co-1' ? { id: f.id, created_by: owner } : null) : t === 'entities' ? { meta } : null, error: null }), then: (ok) => ok({ data: [], error: null }) }; return q; } });
    const handle = createHandler({ makeClient, env: (n) => (n === 'ANTHROPIC_API_KEY' ? 'k' : ENV[n] || ''), now: () => new Date('2026-12-05T00:00:00Z'), checkIntegration: () => PASS, checkMfa: async () => PASS,
      fetchImpl: async (_u, init) => { asked.push(JSON.parse(init.body)); return new Response(JSON.stringify({ stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 5 }, content: [{ type: 'tool_use', name: 'write_brief', input: { lines: [{ says: 'One bill is due.', rows: [1] }] } }] })); } });
    const r = await handle(request({ mode: 'brief', build_id: BUILD, title: 'Today', columns: [{ name: 'Item', type: 'text' }], rows: [{ _key: 'm1', Item: 'Lease' }], ...body }));
    return [r.status, await r.json()];
  };
  assert.deepEqual(await ask(), [200, { ok: true, lines: [{ t: 'One bill is due.', rows: ['m1'] }], stopped: null }]);
  assert.deepEqual([(await ask({ owner: 'user-2' }))[0], (await ask({ found: false }))[0], (await ask({ meta: {} }))[0], (await ask({ body: { build_id: 'x' } }))[0]], [403, 403, 403, 400]);
  assert.equal(asked.length, 1, 'refused, nothing is asked');
});

// ---- The pure rules, directly -------------------------------------------

test('checkRecipients allows exactly the queued recipient and its cc list', () => {
  const recipients = { to: 'a@x.example', cc: ['b@y.example'] };
  assert.equal(checkRecipients({ to: 'a@x.example', cc: ['b@y.example'] }, recipients).ok, true);
  assert.equal(checkRecipients({ to: 'a@x.example' }, recipients).ok, true, 'dropping a cc is allowed');
  assert.equal(checkRecipients({ to: 'c@z.example' }, recipients).ok, false);
  assert.equal(checkRecipients({ subject: 'hi' }, recipients).ok, false, 'addressed to nobody');
  assert.equal(checkRecipients({ to: 'A@X.example' }, recipients).ok, true, 'case does not smuggle an address');
  // An address hidden in a nested structure is still an address.
  assert.equal(checkRecipients({ headers: { deep: [{ x: 'd@q.example' }] }, to: 'a@x.example' }, recipients).ok, false);
});

// The sender is not a recipient. Found on the first real send, 2026-12-05:
// Resend refuses a send with no `from`, and every address in the draft was
// being judged, so naming the sender made the proposal "reach somebody nobody
// put on this purchase order" and no PO could go out through it at all.
test('the sender address is not judged as a recipient', () => {
  const recipients = { to: 'a@x.example', cc: ['b@y.example'] };
  const ok = (args) => checkRecipients(args, recipients).ok;

  assert.equal(ok({ from: 'po@sender.example', to: 'a@x.example' }), true);
  assert.equal(ok({ sender: 'po@sender.example', to: 'a@x.example' }), true, 'whatever the provider calls it');
  assert.equal(ok({ from_email: 'po@sender.example', to: 'a@x.example' }), true);
  assert.equal(ok({ FROM: 'po@sender.example', to: 'a@x.example' }), true, 'case of the key does not matter');
  // A provider that nests the sender as an object: name and address both skipped.
  assert.equal(ok({ message: { from: { name: 'SILO', email: 'po@sender.example' } }, to: 'a@x.example' }), true);

  // Everything else is exactly as strict as before.
  assert.equal(ok({ from: 'po@sender.example', to: 'a@x.example', bcc: 'z@q.example' }), false, 'a bcc is still a recipient');
  assert.equal(ok({ from: 'po@sender.example', to: 'a@x.example', reply_to: 'z@q.example' }),
    false, 'a reply-to takes the conversation somewhere, so it stays judged');
  assert.equal(ok({ from: 'po@sender.example' }), false, 'a sender alone addresses nobody');
  assert.equal(ok({ from: 'po@sender.example', to: 'c@z.example' }), false, 'the wrong recipient is still refused');
  // The skip is the VALUE of that key, not the whole object it sits in.
  assert.equal(ok({ envelope: { from: 'po@sender.example', bcc: 'z@q.example' }, to: 'a@x.example' }),
    false, 'a sibling of the sender key is still judged');
});

// The message SILO stored is part of the email a person approved. Every one
// of these messages is signed with the company's own purchasing contact, so
// judging the signature as a recipient refused the send outright -- and SILO's
// own composed copy was the thing being refused.
test('an address in the message SILO stored is allowed; one from nowhere is not', () => {
  const body = 'Please confirm receipt.\n\nThanks,\nBrett Buyer\nbrett@buyer.example\n+1 555 0100';
  const recipients = { to: 'a@x.example', cc: [], body };
  const ok = (args) => checkRecipients(args, recipients).ok;

  assert.equal(ok({ to: 'a@x.example', text: body }), true, 'the stored signature is not a recipient');
  // The allowance is the STORED body, not whatever the arguments say: a draft
  // that writes its own text cannot thereby allow an address.
  assert.equal(ok({ to: 'a@x.example', text: 'write to z@q.example' }), false);
  // Appearing in the message is NOT permission to be delivered to. The same
  // signature address moved into a delivery field would receive the purchase
  // order, or collect the vendor's reply, with nobody having chosen it.
  for (const field of ['cc', 'bcc', 'reply_to', 'replyTo', 'to']) {
    assert.equal(ok({ to: 'a@x.example', [field]: 'brett@buyer.example', text: body }), false,
      `an address from the message must not be delivered to through ${field}`);
  }
  assert.equal(ok({ to: 'a@x.example', recipients: ['brett@buyer.example'], text: body }), false,
    'nor under another name for the same thing');
  // A sender key is skipped -- but not INSIDE a delivery field, where it is
  // not a sender at all and the skip would carry the address past the check.
  assert.equal(ok({ to: { address: 'a@x.example', from: 'brett@buyer.example' }, text: body }), false,
    'nor by hiding under a sender key inside a delivery field');
  // The real sender is still exempt, as it must be: it is not a recipient.
  assert.equal(ok({ to: 'a@x.example', from: 'orders@sender.example', text: body }), true,
    'the address the mailbox sends from is not judged as a recipient');
  // And it fails CLOSED on a field name SILO has never seen: a provider is
  // free to call its recipient field anything, and an unknown name must not
  // inherit the message-text allowance.
  assert.equal(ok({ to: 'a@x.example', destination: 'brett@buyer.example', text: body }), false,
    'an unknown field is treated as delivering, not as text');
  assert.equal(ok({ to: 'a@x.example', envelope: { rcpt: ['brett@buyer.example'] }, text: body }), false,
    'however deeply it is nested');
  // While the fields that really do carry text keep the allowance.
  for (const field of ['text', 'html', 'subject', 'body', 'message']) {
    assert.equal(ok({ to: 'a@x.example', [field]: body }), true,
      `an address in ${field} is being written, not addressed`);
  }
  assert.equal(ok({ to: 'a@x.example', text: body, attachments: [{ filename: 'PO-341.pdf', content: 'QUJD' }] }), true,
    'and an attachment is not a recipient');
  // What a person DID queue is deliverable, in a delivery field, as always.
  assert.equal(checkRecipients({ to: 'a@x.example', cc: ['b@y.example'], text: body },
    { to: 'a@x.example', cc: ['b@y.example'], body }).ok, true);
  // Without the stored body nothing changes: this is the behaviour every
  // other caller gets.
  assert.equal(checkRecipients({ to: 'a@x.example', text: body }, { to: 'a@x.example', cc: [] }).ok, false);
});

test('the vendor must be in the TO field, not merely mentioned in the message', () => {
  // A purchase-order message often names the vendor's own address in its
  // text. Reading the recipient off every address in the draft therefore
  // counted that mention as proof the vendor was being written to, so an
  // email that left them out of `to` -- or carried them only as a cc --
  // passed. Found by Blake reviewing 0c308c6.
  const vendor = 'orders@factory.example';
  const body = `Please confirm this order.\n\nReply to ${vendor} if anything is wrong.`;
  const queued = { to: vendor, cc: [], body };
  const ok = (args) => checkRecipients(args, queued).ok;

  assert.equal(ok({ text: body }), false, 'named in the message only is not addressed');
  assert.equal(ok({ subject: `For ${vendor}`, text: body }), false, 'nor in the subject');
  assert.equal(ok({ cc: [vendor], text: body }), false, 'nor as a cc');
  assert.equal(ok({ bcc: vendor, text: body }), false, 'nor as a bcc');
  assert.equal(ok({ reply_to: vendor, text: body }), false, 'nor as a reply-to');
  assert.equal(ok({ destination: vendor, text: body }), false,
    'nor under a field name SILO cannot read as a To');

  // The shapes a real provider takes for its To field all count.
  assert.equal(ok({ to: vendor, text: body }), true);
  assert.equal(ok({ to: [vendor], text: body }), true);
  assert.equal(ok({ to: { email: vendor, name: 'Factory' }, text: body }), true);
  assert.equal(ok({ to_email: vendor, text: body }), true);
  assert.equal(ok({ recipients: [{ email: vendor }], text: body }), true);
  assert.equal(ok({ message: { to: vendor, text: body } }), true, 'nested under the provider\'s own envelope');
});

test('placeholders are filled in place and never stored', () => {
  const args = { attachments: [{ filename: '{{po_pdf_filename}}', content_base64: PDF_BASE64 }] };
  assert.equal(hasPlaceholder(args), true);
  const filled = fillPlaceholders(args, { base64: 'QUJD', filename: 'PO-341.pdf' });
  assert.deepEqual(filled.attachments[0], { filename: 'PO-341.pdf', content_base64: 'QUJD' });
  assert.equal(args.attachments[0].content_base64, PDF_BASE64, 'the proposal itself is unchanged');
  assert.equal(hasPlaceholder({ content_base64: 'something else' }), false);
});

test('an SSE body is read, and only the answer to our own id', () => {
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/x"}\n\n'
    + 'event: message\ndata: {"jsonrpc":"2.0","id":"a-call","result":{"content":[{"type":"text","text":"ok"}]}}\n\n';
  const message = parseRpcBody(sse, 'text/event-stream', 'a-call');
  assert.equal(message.result.content[0].text, 'ok');
  assert.equal(parseRpcBody('{"jsonrpc":"2.0","id":"a-call","result":{}}', 'application/json', 'a-call').id, 'a-call');
});

test('evidence prefers a structured id over prose, in a fixed order', () => {
  assert.equal(pickEvidence(resultSummary({ content: [{ type: 'text', text: 'Sent!' }], structuredContent: { id: 'x', message_id: 'm' } })), 'm');
  assert.equal(pickEvidence(resultSummary({ content: [{ type: 'text', text: 'Sent as 12345' }] })), 'Sent as 12345');
  assert.equal(pickEvidence(resultSummary({ content: [] })), '', 'nothing to look up is empty, never invented');
});

// ---- What counts as proof that an email actually went out ----------------
// The rule, after review on 2026-12-05: an answer is not a send. A server
// returns an id for a draft it saved and for a message it queued, so SILO
// marks a purchase order sent only when the server BOTH says it sent and
// hands back an id to look the message up by. Everything else is left
// unconfirmed -- the attempt stands, the PO does not move, and the person is
// asked to check the mailbox.
const proofOf = (structured) => pickSendProof(resultSummary({ content: [], structuredContent: structured }));

test('a real mailbox answer is proof: the send is affirmed and carries an id', () => {
  // Gmail's own shape: the message id is the generic `id`, and SENT is a label.
  assert.deepEqual(proofOf({ id: '18f2c9a', threadId: 't1', labelIds: ['SENT'] }),
    { ok: true, messageId: '18f2c9a', affirmed: 'labelIds contains SENT' });
  // A server that names the field and states the status.
  assert.equal(proofOf({ status: 'sent', message_id: '<abc@mail>' }).messageId, '<abc@mail>');
  assert.equal(proofOf({ result: { sent: true, providerMessageId: 'pm-9' } }).ok, true);
});

test('a generic success is not a send, however cheerful it is', () => {
  // Review, 2026-12-05: "ok", "success" and "completed" are what a server
  // says when it SAVED something. Only a send-specific confirmation counts.
  for (const shape of [
    { status: 'ok', message_id: 'm-1' },
    { status: 'success', id: 'x-1' },
    { status: 'completed', message_id: 'm-2' },
    { result: 'success', id: 'y-1' },
    { ok: true, message_id: 'm-3' },
    { success: true, id: 'z-1' },
  ]) {
    assert.equal(proofOf(shape).ok, false, JSON.stringify(shape));
  }
});

test('the id has to come from the result that said it sent', () => {
  // An id in an unrelated corner of the payload proves nothing about THIS
  // send: the confirmation and the identifier travel together or not at all.
  assert.equal(proofOf({ draft: { id: 'd-9' }, delivery: { status: 'sent' } }).ok, false);
  assert.equal(proofOf({ delivery: { status: 'sent', message_id: 'm-9' } }).messageId, 'm-9');
  assert.equal(proofOf({ sent: true, message: { id: 'm-10' } }).messageId, 'm-10',
    'inside the confirming result counts');
});

test('an id with no send is NOT proof, because a draft has an id too', () => {
  for (const [shape, why] of [
    [{ id: 'r-1' }, 'a bare row id'],
    [{ id: 'd-1', labelIds: ['DRAFT'] }, 'a saved draft'],
    [{ message_id: 'm-1' }, 'a message id with nothing said about sending'],
    [{ url: 'https://mail.example.com/x' }, 'a link'],
    [{ ok: true }, 'a cheerful flag with no id'],
  ]) {
    const proof = proofOf(shape);
    assert.equal(proof.ok, false, why);
    assert.ok(proof.reason, 'an unconfirmed attempt says what was missing');
  }
  assert.equal(pickSendProof(resultSummary({ content: [{ type: 'text', text: 'Sent! id 18f2c9a' }] })).ok, false,
    'a confident-sounding line with no explicit send phrase is not proof');
});

// A server that answers in PROSE ONLY. Resend's hosted MCP is the live case:
// its send-email returns `Email sent successfully! {"id":"..."}` and sets no
// structuredContent. The rule is unchanged -- the same result must say it sent
// AND carry the id -- but prose has no field names, so any denying word
// anywhere in it refuses the whole answer.
const textProof = (text) => pickSendProof(resultSummary({ content: [{ type: 'text', text }] }));

test('a text-only receipt that says it sent AND carries an id is proof', () => {
  const proof = textProof('Email sent successfully! {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}');
  assert.equal(proof.ok, true, 'Resend\u2019s own receipt must be recognisable');
  assert.equal(proof.messageId, '49a3999c-0ce1-4ea6-ab68-afcd6dc2e794');
  // An RFC822 id in prose counts as the id too.
  assert.equal(textProof('Message sent. <CA+9fa@mail.example>').messageId, '<CA+9fa@mail.example>');
  // "accepted for delivery" is a send, and must not be caught by the queue
  // words added for the review finding above.
  assert.equal(textProof('Message sent and accepted for delivery. {"id":"a-9"}').ok, true);
});

test('a text-only receipt is refused for the same reasons a structured one is', () => {
  for (const [text, why] of [
    ['Email failed to send: the domain is not verified', 'a failure, which contains the word send'],
    ['Email sent successfully!', 'sent, but nothing to look it up by'],
    ['Draft saved. {"id":"d-1"}', 'a saved draft with an id'],
    ['1 email(s) queued. {"id":"q-1"}', 'queued is not sent'],
    ['Scheduled for tomorrow. {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}', 'scheduled is not sent'],
    ['{"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}', 'an id and no claim at all'],
    ['Done. {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}', 'a generic success in prose'],
    // Affirms AND denies in one line. Prose has no clause boundaries SILO can
    // trust, so a denying word anywhere refuses the whole answer.
    ['Email sent successfully! Scheduled for 2026-12-06. {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}',
      'a send phrase next to a word that denies it'],
    ['Email sent successfully, but delivery failed. {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}',
      'sent, then failed, in one breath'],
    // A queue is not a send, however the provider spells it (review, cycle 1).
    ['Message sent to queue. {"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}', 'sent TO QUEUE'],
    ['Email sent successfully, enqueued for delivery. {"id":"e-1"}', 'enqueued'],
    ['Sent successfully; queuing now. {"id":"q-2"}', 'queuing'],
    ['Message sent, awaiting delivery. {"id":"a-1"}', 'awaiting delivery'],
    ['Email sent successfully. It will be sent at 09:00. {"id":"w-1"}', 'it has not gone yet'],
    ['', 'nothing at all'],
  ]) {
    const proof = textProof(text);
    assert.equal(proof.ok, false, why);
    assert.ok(proof.reason, 'and it says what was missing');
  }
});

test('a structured result still decides on its own terms when there is one', () => {
  // Prose never rescues a structured answer: a server that returned a payload
  // is judged on that payload, so cheerful text beside a queued status cannot
  // turn it into a send.
  const proof = pickSendProof(resultSummary({
    content: [{ type: 'text', text: 'Email sent successfully! {"id":"x"}' }],
    structuredContent: { status: 'queued', message_id: 'm-1' },
  }));
  assert.equal(proof.ok, false, 'the structured denial wins');
});

test('a result that denies the send is refused even when it carries an id', () => {
  for (const shape of [
    { status: 'queued', message_id: 'm-1' },
    { status: 'draft', id: 'd-1' },
    { sent: false, message_id: 'm-1' },
    { result: { status: 'failed', id: 'x' } },
    { status: 'scheduled', message_id: 'm-2' },
  ]) {
    assert.equal(proofOf(shape).ok, false, JSON.stringify(shape));
  }
});

test('an unconfirmed answer leaves the PO alone and says what was missing', async () => {
  const { handle, calls } = handler({
    fetchImpl: fetchStub({ toolResult: { content: [{ type: 'text', text: 'ok' }], structuredContent: { id: 'draft-9' } } }),
  });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.outcome, 'unconfirmed');
  assert.match(body.message, /did not confirm a send/);
  assert.ok(!calls.some((c) => c.name === 'silo_action_po_email_mark_sent'),
    'nothing may be marked sent on an answer that is not proof');
  const settle = calls.find((c) => c.name === 'silo_action_run_settle');
  assert.equal(settle.args.p_outcome, 'error');
  assert.equal(settle.args.p_evidence, null, 'an unconfirmed attempt records no evidence');
});

test('a queued message is not a sent message', async () => {
  const { handle, calls } = handler({
    fetchImpl: fetchStub({ toolResult: { content: [], structuredContent: { status: 'queued', message_id: 'q-1' } } }),
  });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.outcome, 'unconfirmed');
  assert.match(body.message, /queued/);
  assert.ok(!calls.some((c) => c.name === 'silo_action_po_email_mark_sent'));
});

test('two people pressing Send once: only the attempt-holder calls the mailbox', async () => {
  // The loser of the race is told what the winner's attempt is doing. It must
  // not call the server: one attempt is one email, and a JSON-RPC request id
  // is not a vendor idempotency key.
  const inFlight = handler({ clients: { runStart: { run_id: RUN, acquired: false, outcome: 'running' } } });
  const res = await inFlight.handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.outcome, 'in_flight');
  assert.match(body.message, /did not send a second one/);
  assert.ok(!inFlight.calls.some((c) => c.name === 'silo_action_po_email_mark_sent'));
  assert.ok(!inFlight.calls.some((c) => c.name === 'silo_action_run_settle'),
    'the loser settles nothing: the attempt is not its to settle');

  const done = handler({ clients: { runStart: { run_id: RUN, acquired: false, outcome: 'ok', evidence: 'msg-1' } } });
  const second = await (await done.handle(request({ action_id: ACTION }))).json();
  assert.equal(second.outcome, 'ok');
  assert.match(second.message, /did not send it again/);
});

// The pilot gate. Ask SILO acting outside SILO is off for every workspace
// until that workspace's own row switches it on, and the gate is the server's,
// not the page's: a workspace that is off is refused whichever mode it sends,
// before the request body is even read.
test('a workspace that is not switched on is refused, whatever it asks for', async () => {
  for (const body of [
    { action_id: ACTION },
    { mode: 'probe', connection_id: CONNECTION },
    { mode: 'call', connection_id: CONNECTION, tool: 'search_messages', arguments: {} },
  ]) {
    const { handle, calls } = handler({ clients: { actionsEnabled: false } });
    const res = await handle(request(body));
    const out = await res.json();
    assert.equal(res.status, 403, `${body.mode || 'send'} must be refused`);
    assert.equal(out.code, 'actions_disabled');
    assert.ok(!calls.some((c) => c.client === 'admin'),
      'nothing may touch the service role in a workspace that is off');
    assert.ok(!calls.some((c) => c.name === 'silo_action_approve'),
      'and nothing may be approved either');
  }
});

test('a gate SILO cannot read is a refusal, not a yes', async () => {
  for (const clientOpts of [{ actionsEnabled: null }, { gateError: { message: 'boom' } }]) {
    const { handle, calls } = handler({ clients: clientOpts });
    const res = await handle(request({ action_id: ACTION }));
    assert.ok(res.status === 403 || res.status === 503, 'an unreadable gate fails closed');
    assert.ok(!calls.some((c) => c.client === 'admin'), 'and nothing is attempted');
  }
});


// A connection the server itself rejects is marked so the page stops showing
// it as healthy. When that mark cannot be written, nothing else will correct
// it -- so the person has to be told in the same breath as the failure.
// Found reviewing the correction to #1540's refresh handling.
test('a 401 whose mark could not be recorded tells the person to sign in again', async () => {
  const { handle } = handler({
    clients: { updateError: { message: 'fixture: transient', code: 'PGRST000' } },
    fetchImpl: fetchStub({ status: 401 }),
  });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.match(body.message, /could not record that the sign-in needs renewing/i);
  assert.match(body.message, /sign in to .* again/i);
});

test('a 401 whose mark DID land does not add that sentence', async () => {
  const { handle } = handler({ fetchImpl: fetchStub({ status: 401 }) });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.ok(!/could not record that the sign-in needs renewing/i.test(body.message));
});


// WHICH failure means "sign in again". A server that answers 401 or 403 to a
// call made with a token IT issued has judged that credential, and that is the
// one failure the person can act on -- it has to reach the page as a state,
// not as a red line under a row still labelled Connected. Anything else leaves
// the sign-in alone: the same asymmetry the refresh path keeps, where a false
// "dead" costs a reconnect nobody needed and a false "transient" costs one
// failed call.
//
// Found live: monday.com was reached at the wrong address -- its WEB LOGIN,
// which knows nothing about bearer tokens -- and answered 401. The row went on
// saying Connected for a connection that could never work.
test('a server that refuses the credential puts the connection into "sign in again"', async () => {
  const { handle, calls } = handler({ fetchImpl: fetchStub({ status: 401 }) });
  await handle(request({ mode: 'call', connection_id: CONNECTION, tool: 'search_messages', arguments: {} }));
  const marks = calls.filter((c) => c.table === 'silo_mcp_connections' && c.update);
  assert.ok(marks.some((c) => c.update.needs_reauth === true),
    'a refusal must mark the connection, or the page keeps calling it healthy');
});

test('a failure that is not a verdict on the credential leaves the sign-in alone', async () => {
  for (const status of [404, 429, 500, 503]) {
    const { handle, calls } = handler({ fetchImpl: fetchStub({ status }) });
    await handle(request({ mode: 'call', connection_id: CONNECTION, tool: 'search_messages', arguments: {} }));
    const marks = calls.filter((c) => c.table === 'silo_mcp_connections' && c.update);
    assert.ok(marks.length, `${status}: the failure is still recorded`);
    assert.ok(marks.every((c) => c.update.needs_reauth !== true),
      `${status} is not the server judging this credential, so it must not demand a new sign-in`);
    assert.ok(marks.some((c) => typeof c.update.last_error === 'string' && c.update.last_error),
      `${status}: what went wrong is recorded`);
  }
});

test('the refusal is one plain line, with no developer punctuation', async () => {
  const { handle, calls } = handler({ fetchImpl: fetchStub({ status: 403 }) });
  const body = await (await handle(request({
    mode: 'call', connection_id: CONNECTION, tool: 'search_messages', arguments: {},
  }))).json();
  const said = String(body.error || body.message || '');
  assert.ok(!said.includes(' -- '), `no "--" in what a person reads: ${said}`);
  assert.ok(!/credential/i.test(said), `"credential" is our word, not theirs: ${said}`);
  assert.match(said, /sign in again/i, 'and it says the one thing they can do');
  const mark = calls.filter((c) => c.table === 'silo_mcp_connections' && c.update)
    .find((c) => c.update.needs_reauth === true);
  assert.ok(mark, '403 is a verdict too');
  assert.ok(!String(mark.update.last_error).includes(' -- '),
    'the line stored on the row is the same plain line the page shows');
});
