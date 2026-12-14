// silo-action-run: an approved write that CREATES something somewhere else.
//
// The three things this file exists to prove, because they are the three ways
// this feature could hurt somebody:
//
//   1. A provider that creates the record and then loses the reply must leave
//      SILO saying OUTCOME UNKNOWN -- not done, not failed.
//   2. Pressing approve again after that must not make a second record. No
//      second call reaches the provider at all.
//   3. The record the provider did create must be findable again, by a marker
//      SILO itself wrote into it, through a READ -- and recovering it must be
//      the only way an unknown becomes done.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler, resolveSearchTool, resolveWriteTool, classifyCallFailure, savesDraftOnly } from './handler.mjs';
import { pickRecordProof } from './mcp-client.mjs';
import { buildToolArguments, newMarker, withMarker, WRITE_SHAPES } from './action-registry.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const TASK = '55555555-5555-4555-8555-555555555555';
const RUN = '77777777-7777-4777-8777-777777777777';
const MARKER = 'SILO-A1B2C3D4E5F6';

const ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

const ACTION_ROW = {
  id: ACTION,
  company_entity_id: COMPANY,
  capability: 'create_tracker_issue',
  title: 'Create "Pack samples" in Tracker',
  detail: {
    tool_name: 'create_issue',
    arguments: { title: 'Pack samples', description: `Pack the samples\n\nSILO ref ${MARKER}`, teamId: 'TEAM-1' },
    marker: MARKER,
    connection_label: 'Tracker',
    built_by: 'silo',
  },
  target_table: 'launch_tasks',
  target_id: TASK,
  connection_id: CONNECTION,
  status: 'approved',
  approved_by: USER,
  attempts: 0,
};

const CONNECTION_ROW = {
  id: CONNECTION,
  label: 'Tracker',
  server_url: 'https://mcp.example/mcp',
  auth_kind: 'bearer',
  auth_token: 'workspace-token',
  tool_allowlist: ['create_issue', 'search_issues'],
  write_allowlist: ['create_issue'],
  enabled: true,
  company_entity_id: COMPANY,
};

const CONNECTION_VIEW_ROW = {
  id: CONNECTION,
  label: 'Tracker',
  company_entity_id: COMPANY,
  tool_allowlist: ['create_issue', 'search_issues'],
  write_allowlist: ['create_issue'],
  enabled: true,
  last_error: null,
};

const TOOLS = [
  {
    name: 'create_issue',
    input_schema: {
      type: 'object',
      required: ['title', 'teamId'],
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        teamId: { type: 'string', description: 'which team the issue belongs to' },
      },
    },
  },
  {
    name: 'search_issues',
    input_schema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
  },
];

// A fake Supabase pair. Reads are answered per table so a test can change one
// row without rebuilding the world; every rpc is recorded, which is how these
// tests assert what was NOT written.
function clients({ actionRow = ACTION_ROW, connection = CONNECTION_ROW, approveError = null,
  runStart = { run_id: RUN, acquired: true, outcome: 'running' }, recoverError = null,
  toolDefaults = { create_issue: { teamId: 'TEAM-1' } }, externalRecords = [],
  recordExternalError = null } = {}) {
  const calls = [];
  const rowsFor = (table) => {
    if (table === 'silo_mcp_connections_v') return [CONNECTION_VIEW_ROW];
    if (table === 'silo_mcp_connection_senders_v') return [{ id: CONNECTION, sender_address: null }];
    if (table === 'silo_mcp_connection_defaults_v') return [{ id: CONNECTION, tool_defaults: toolDefaults }];
    if (table === 'silo_mcp_results') return [{ connection_id: CONNECTION, payload: { tools: TOOLS }, created_at: '2026-12-05T00:00:00Z' }];
    if (table === 'silo_action_requests') return actionRow ? [actionRow] : [];
    if (table === 'silo_action_external_records') return externalRecords;
    if (table === 'launch_tasks') return [{ id: TASK, task_title: 'Pack samples', notes: 'Pack the samples', company_entity_id: COMPANY }];
    if (table === 'silo_mcp_connections') return connection ? [connection] : [];
    return [];
  };
  const make = (isAdmin) => ({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name, args) => {
      calls.push({ client: isAdmin ? 'admin' : 'caller', name, args });
      if (name === 'silo_actions_enabled') return { data: true, error: null };
      if (name === 'silo_action_approve') return { data: { status: 'approved' }, error: approveError };
      if (name === 'silo_action_run_start') return { data: runStart, error: null };
      if (name === 'silo_action_run_settle') return { data: { run_id: RUN }, error: null };
      if (name === 'silo_action_record_external') return { data: { id: 'ext' }, error: recordExternalError };
      if (name === 'silo_action_recover_unknown') return { data: { status: 'done' }, error: recoverError };
      return { data: null, error: null };
    },
    from: (table) => {
      calls.push({ client: isAdmin ? 'admin' : 'caller', table });
      const rows = rowsFor(table);
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        ilike: () => chain,
        order: () => chain,
        limit: () => chain,
        insert: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: ACTION, expires_at: null }, error: null }) }) }),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve) => Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return chain;
    },
  });
  const caller = make(false);
  const admin = make(true);
  return { calls, makeClient: (_url, key) => (key === ENV.SUPABASE_SERVICE_ROLE_KEY ? admin : caller) };
}

// A provider. `created` is what it returns for a create; `lose` makes it
// behave like one that did the work and then dropped the reply.
function fetchStub({ created = null, found = null, lose = null, status = 200 } = {}) {
  const seen = [];
  const impl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ method: body.method, name: body.params?.name, args: body.params?.arguments });
    if (body.method === 'initialize') {
      return {
        ok: true, status: 200,
        headers: { get: (n) => (n === 'content-type' ? 'application/json' : null) },
        text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'fake' } } }),
      };
    }
    if (body.method === 'tools/call' && body.params?.name === 'create_issue' && lose) throw lose;
    const result = body.method === 'tools/call'
      ? (body.params?.name === 'search_issues' ? found : created)
      : {};
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n) => (n === 'content-type' ? 'application/json' : null) },
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }),
    };
  };
  impl.seen = seen;
  return impl;
}

const request = (body) => new Request('https://fn/silo-action-run', {
  method: 'POST',
  headers: { Authorization: 'Bearer user.jwt', 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const PASS = { ok: true };
const handler = (opts = {}) => {
  const { makeClient, calls } = clients(opts.clients || {});
  const fetchImpl = opts.fetchImpl || fetchStub({
    created: { content: [{ type: 'text', text: `Created ISSUE-7 https://tracker.example/ISSUE-7 (${MARKER})` }] },
  });
  return {
    calls,
    fetchImpl,
    handle: createHandler({
      makeClient,
      env: (name) => ENV[name] || '',
      fetchImpl,
      now: () => new Date('2026-12-05T00:00:00Z'),
      checkIntegration: () => PASS,
      checkMfa: async () => PASS,
    }),
  };
};

const creates = (fetchImpl) => fetchImpl.seen.filter((c) => c.method === 'tools/call' && c.name === 'create_issue');

// ---- 1. the happy path, for contrast ------------------------------------

test('a confirmed create records the link and settles ok', async () => {
  const { handle, calls, fetchImpl } = handler();
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.external_url, 'https://tracker.example/ISSUE-7');
  assert.equal(body.marker, MARKER);
  const settle = calls.find((c) => c.name === 'silo_action_run_settle');
  assert.equal(settle.args.p_outcome, 'ok');
  const recorded = calls.find((c) => c.name === 'silo_action_record_external');
  assert.equal(recorded.args.p_external_url, 'https://tracker.example/ISSUE-7');
  assert.equal(recorded.args.p_recovered, false);
  // The link is on the action BEFORE the run is settled, so an interrupted
  // request leaves the record findable rather than orphaned.
  const order = calls.filter((c) => c.name).map((c) => c.name);
  assert.ok(order.indexOf('silo_action_record_external') < order.indexOf('silo_action_run_settle'));
  assert.equal(creates(fetchImpl).length, 1);
});

test('the write carries exactly the arguments the person approved', async () => {
  const { handle, fetchImpl } = handler();
  await handle(request({ action_id: ACTION }));
  assert.deepEqual(creates(fetchImpl)[0].args, ACTION_ROW.detail.arguments);
});

// ---- 2. the provider creates it, then loses the reply -------------------

test('a reply lost after the call leaves the outcome UNKNOWN, not failed', async () => {
  // The shape of a provider that did the work and then broke off: the call
  // left SILO (phase 'call'), and the connection died afterwards.
  const lose = Object.assign(new Error('socket hang up'), { name: 'TypeError' });
  const { handle, calls, fetchImpl } = handler({ fetchImpl: fetchStub({ lose }) });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.outcome, 'unknown', 'the record must not say it failed');
  assert.equal(body.status, 'unknown');
  assert.equal(body.recoverable, true);
  assert.match(body.message, /cannot say whether/i);
  assert.match(body.message, new RegExp(MARKER), 'the marker is the way back, so it is in the message');
  const settle = calls.find((c) => c.name === 'silo_action_run_settle');
  assert.equal(settle.args.p_outcome, 'unknown');
  // NOTHING is recorded as created on an unknown.
  assert.ok(!calls.some((c) => c.name === 'silo_action_record_external'));
  assert.equal(creates(fetchImpl).length, 1, 'the call was made once');
});

test('a timeout is unknown too: the request may have been written before the clock ran out', async () => {
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const { handle, calls } = handler({ fetchImpl: fetchStub({ lose: abort }) });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.outcome, 'unknown');
  assert.equal(calls.find((c) => c.name === 'silo_action_run_settle').args.p_outcome, 'unknown');
});

test('a server that answers without an id is unknown, not done and not failed', async () => {
  const { handle, calls } = handler({
    fetchImpl: fetchStub({ created: { content: [{ type: 'text', text: 'ok' }] } }),
  });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.outcome, 'unknown');
  assert.equal(calls.find((c) => c.name === 'silo_action_run_settle').args.p_outcome, 'unknown');
  assert.ok(!calls.some((c) => c.name === 'silo_action_record_external'));
});

test('a server that says it refused IS a failure, and may be tried again', async () => {
  const { handle, calls } = handler({
    fetchImpl: fetchStub({ created: { content: [{ type: 'text', text: 'validation failed: title too long' }] } }),
  });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.outcome, 'error');
  assert.equal(body.status, 'failed');
  assert.equal(calls.find((c) => c.name === 'silo_action_run_settle').args.p_outcome, 'error');
});

test('an answer that does not carry SILO’s marker is not proof of THIS write', async () => {
  const { handle, calls } = handler({
    fetchImpl: fetchStub({ created: { content: [{ type: 'text', text: 'Created ISSUE-9 https://tracker.example/ISSUE-9' }] } }),
  });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.outcome, 'unknown', 'an id from an answer that never mentions the marker is somebody else’s record');
  assert.ok(!calls.some((c) => c.name === 'silo_action_record_external'));
});

// ---- 3. replay makes no second create ----------------------------------

test('approving again after an unknown makes NO second call to the provider', async () => {
  // What the database does: silo_action_approve refuses an action whose
  // outcome nobody knows, by name.
  const { handle, calls, fetchImpl } = handler({
    clients: {
      actionRow: { ...ACTION_ROW, status: 'unknown' },
      approveError: { message: 'outcome_unknown: SILO cannot say whether that action happened, so it will not be run again. Check the connected system first.' },
    },
  });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.match(body.error, /cannot say whether/i);
  assert.equal(creates(fetchImpl).length, 0, 'NOTHING may reach the provider on a replay');
  assert.ok(!calls.some((c) => c.name === 'silo_action_run_start'), 'no second attempt is even opened');
});

test('a second press while the first attempt is still running makes no second call', async () => {
  const { handle, fetchImpl } = handler({
    clients: { runStart: { run_id: RUN, acquired: false, outcome: 'running' } },
  });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.status, 'in_flight');
  assert.equal(creates(fetchImpl).length, 0);
});

test('a second press after an attempt that already settled reports it instead of repeating it', async () => {
  const { handle, fetchImpl } = handler({
    clients: { runStart: { run_id: RUN, acquired: false, outcome: 'unknown', evidence: null } },
  });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.status, 'done_elsewhere');
  assert.equal(body.outcome, 'unknown');
  assert.equal(creates(fetchImpl).length, 0);
});

// ---- 4. finding what the lost reply left behind ------------------------

test('recovery searches a READ tool for the marker and records the real link', async () => {
  const { handle, calls, fetchImpl } = handler({
    clients: { actionRow: { ...ACTION_ROW, status: 'unknown' } },
    fetchImpl: fetchStub({
      found: { content: [{ type: 'text', text: `ISSUE-7 Pack samples ${MARKER} https://tracker.example/ISSUE-7` }] },
    }),
  });
  const res = await handle(request({ mode: 'recover', action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.recovered, true);
  assert.equal(body.external_url, 'https://tracker.example/ISSUE-7');
  assert.equal(body.searched_with, 'search_issues');
  const recovered = calls.find((c) => c.name === 'silo_action_recover_unknown');
  assert.equal(recovered.args.p_marker, MARKER);
  assert.equal(recovered.args.p_external_url, 'https://tracker.example/ISSUE-7');
  // A recovery is a READ. Nothing was created, by anybody, at any point.
  assert.equal(creates(fetchImpl).length, 0);
  const searched = fetchImpl.seen.filter((c) => c.method === 'tools/call');
  assert.equal(searched.length, 1);
  assert.deepEqual(searched[0].args, { query: MARKER });
});

test('a search that finds nothing leaves the outcome unknown and changes nothing', async () => {
  const { handle, calls } = handler({
    clients: { actionRow: { ...ACTION_ROW, status: 'unknown' } },
    fetchImpl: fetchStub({ found: { content: [{ type: 'text', text: 'no results' }] } }),
  });
  const res = await handle(request({ mode: 'recover', action_id: ACTION }));
  const body = await res.json();
  assert.equal(res.status, 404);
  assert.equal(body.status, 'unknown');
  assert.match(body.message, /still unknown/i);
  assert.ok(!calls.some((c) => c.name === 'silo_action_recover_unknown'));
});

test('recovery is refused for an action that is not unknown', async () => {
  for (const status of ['done', 'failed', 'approved', 'proposed']) {
    const { handle, calls } = handler({ clients: { actionRow: { ...ACTION_ROW, status } } });
    const res = await handle(request({ mode: 'recover', action_id: ACTION }));
    assert.equal(res.status, 409, `${status} must not be recoverable`);
    assert.ok(!calls.some((c) => c.name === 'silo_action_recover_unknown'));
  }
});

test('recovery is refused for somebody who did not approve it', async () => {
  const { handle } = handler({
    clients: { actionRow: { ...ACTION_ROW, status: 'unknown', approved_by: '99999999-9999-4999-8999-999999999999' } },
  });
  const res = await handle(request({ mode: 'recover', action_id: ACTION }));
  assert.equal(res.status, 403);
});

test('recovery never searches with a tool that WRITES', () => {
  const picked = resolveSearchTool({
    tool_allowlist: ['create_issue', 'search_issues'],
    write_allowlist: ['create_issue'],
    tools: TOOLS,
  });
  assert.equal(picked.tool, 'search_issues');
  const onlyWrite = resolveSearchTool({
    // A tool whose NAME contains a search verb but which an admin marked as
    // writing. "get_or_create" is exactly this trap.
    tool_allowlist: ['get_or_create'],
    write_allowlist: ['get_or_create'],
    tools: [{ name: 'get_or_create', input_schema: { type: 'object', properties: { query: { type: 'string' } } } }],
  });
  assert.equal(onlyWrite.ok, false);
});

// ---- 5. the shape, and what it refuses to touch -------------------------

test('a record write never fills an attachment, even when the tool offers one', () => {
  const built = buildToolArguments({
    schema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        attachments: { type: 'array', items: { properties: { filename: { type: 'string' }, content: { type: 'string' } } } },
      },
    },
    draft: { subject: 'Pack samples', body: 'notes' },
    shape: WRITE_SHAPES.record,
    purpose: 'p',
  });
  assert.equal(built.ok, true);
  assert.ok(!('attachments' in built.arguments), 'a task is not a document to send');
});

test('a record write fills no recipient, even when the tool offers one', () => {
  const built = buildToolArguments({
    schema: {
      type: 'object',
      required: ['title'],
      properties: { title: { type: 'string' }, description: { type: 'string' }, to: { type: 'string' } },
    },
    draft: { subject: 'Pack samples', body: 'notes', to: 'someone@example.com' },
    shape: WRITE_SHAPES.record,
    purpose: 'p',
  });
  assert.equal(built.ok, true);
  assert.ok(!('to' in built.arguments), 'nothing about a task is addressed to anybody');
});

test('a required argument SILO cannot derive is a QUESTION, not a guess', () => {
  const built = buildToolArguments({
    schema: TOOLS[0].input_schema,
    draft: { subject: 'Pack samples', body: 'notes' },
    shape: WRITE_SHAPES.record,
    purpose: 'p',
  });
  assert.equal(built.ok, false);
  assert.equal(built.needs[0].property, 'teamId');
  assert.equal(built.needs[0].description, 'which team the issue belongs to');
  // And the answer, once stored, is used without asking again.
  const second = buildToolArguments({
    schema: TOOLS[0].input_schema,
    draft: { subject: 'Pack samples', body: 'notes' },
    shape: WRITE_SHAPES.record,
    defaults: { teamId: 'TEAM-1' },
    purpose: 'p',
  });
  assert.equal(second.ok, true);
  assert.equal(second.arguments.teamId, 'TEAM-1');
});

test('the email shape is unchanged: description is NOT a body it recognises', () => {
  const built = buildToolArguments({
    schema: {
      type: 'object',
      required: [],
      properties: { to: { type: 'string' }, subject: { type: 'string' }, description: { type: 'string' } },
    },
    draft: { to: 'a@b.com', cc: [], subject: 's', body: 'b' },
    purpose: 'p',
  });
  // The send shape wants a body and an attachment and finds neither, which is
  // the behaviour that shipped. `description` must not have become a body for
  // mail, because the recipient rail does not know it as text.
  assert.equal(built.ok, false);
  assert.match(built.reason, /no message argument|no attachments argument/);
});

test('a write tool the workspace did not allow is refused before anything is claimed', async () => {
  const { handle, calls, fetchImpl } = handler({
    clients: { connection: { ...CONNECTION_ROW, write_allowlist: [] } },
  });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 403);
  assert.equal(creates(fetchImpl).length, 0);
  assert.ok(!calls.some((c) => c.name === 'silo_action_run_start'));
});

test('a connection belonging to somebody else is refused', async () => {
  const { handle, fetchImpl } = handler({
    clients: { connection: { ...CONNECTION_ROW, owner_user_id: '99999999-9999-4999-8999-999999999999' } },
  });
  const res = await handle(request({ action_id: ACTION }));
  assert.equal(res.status, 403);
  assert.equal(creates(fetchImpl).length, 0);
});

test('the marker goes in the text SILO wrote, and nowhere else', () => {
  const marked = withMarker({ subject: 'Pack samples', body: 'notes' }, MARKER);
  assert.equal(marked.subject, 'Pack samples', 'never in the title');
  assert.ok(marked.body.includes(MARKER));
  // Marking twice does not append twice.
  assert.equal(withMarker(marked, MARKER).body, marked.body);
  assert.match(newMarker(), /^SILO-[0-9A-F]{12}$/);
});

test('classifyCallFailure: only a refusal or a call that never left is certain', () => {
  class Fake extends Error { constructor(kind, phase) { super('x'); this.kind = kind; this.phase = phase; } }
  // McpError is what the client throws; a plain error is treated as a call
  // that may have gone out, which is the fail-closed direction.
  assert.equal(classifyCallFailure(new Error('boom')).outcome, 'unknown');
  assert.equal(classifyCallFailure(new Fake('refused', 'call')).outcome, 'unknown',
    'an error that is not an McpError cannot be read as a refusal');
});

test('resolveWriteTool picks the tool whose schema fits the shape', () => {
  const connections = [{
    id: CONNECTION,
    label: 'Tracker',
    tool_allowlist: ['create_issue', 'send_email'],
    write_allowlist: ['create_issue', 'send_email'],
    tool_defaults: { create_issue: { teamId: 'TEAM-1' } },
    tools: [
      TOOLS[0],
      { name: 'send_email', input_schema: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } } } },
    ],
  }];
  const record = resolveWriteTool(connections, { shape: WRITE_SHAPES.record });
  assert.equal(record.ok, true);
  assert.equal(record.tool, 'create_issue', 'a mail tool cannot carry a task');
});

// Live, 2026-12-07: a workspace with a tracker on two connections and no
// mailbox was asked to send a purchase order and answered "more than one
// connected system could send this (Linear, monday.com). Say which one" --
// neither can send anything. Fit narrows the choice, and where nothing fits
// there is no choice to offer.
test('a tool that cannot carry the shape is never offered as a choice', () => {
  const trackerOnly = (label) => ({
    id: `${label}-id`,
    label,
    tool_allowlist: ['create_issue'],
    write_allowlist: ['create_issue'],
    tools: [TOOLS[0]],
  });
  const out = resolveWriteTool([trackerOnly('Tracker A'), trackerOnly('Tracker B')], { shape: WRITE_SHAPES.send });
  assert.equal(out.ok, false);
  assert.ok(!out.ambiguous, 'two systems that cannot send are not a choice between them');
  assert.ok(!out.choices, 'and no buttons are offered for a pick that does not exist');
  assert.match(out.reason, /no connected mailbox/i, 'the reason a person can act on is the one said');
});

test('one candidate that cannot carry the shape gets its own precise reason', () => {
  const out = resolveWriteTool([{
    id: CONNECTION,
    label: 'Tracker',
    tool_allowlist: ['create_issue'],
    write_allowlist: ['create_issue'],
    tools: [TOOLS[0]],
  }], { shape: WRITE_SHAPES.send });
  assert.equal(out.ok, false);
  assert.ok(out.reason.startsWith('Tracker cannot carry that:'), out.reason);
});

test('a real choice travels with the labels, so the page can offer buttons', () => {
  const mailbox = (label) => ({
    id: `${label}-id`,
    label,
    tool_allowlist: ['send_email'],
    write_allowlist: ['send_email'],
    tools: [{
      name: 'send_email',
      input_schema: {
        type: 'object',
        properties: {
          to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' },
          attachments: { type: 'array', items: { type: 'object', properties: { filename: { type: 'string' }, content: { type: 'string' } } } },
        },
      },
    }],
  });
  const out = resolveWriteTool([mailbox('Mail A'), mailbox('Mail B')], { shape: WRITE_SHAPES.send });
  assert.equal(out.ok, false);
  assert.equal(out.ambiguous, true);
  assert.deepEqual(out.choices, ['Mail A', 'Mail B']);
});

// Live, 2026-12-14: a mailbox allowing create_draft (first) and send_message
// sent an outreach email through create_draft, which saved a draft and was
// then refused as unconfirmed.
test('a sending shape never takes a tool that only saves a draft', () => {
  const props = { to: { type: 'array', items: { type: 'string' } }, subject: { type: 'string' }, body: { type: 'string' } };
  const mailbox = {
    id: CONNECTION,
    label: 'Mail',
    tool_allowlist: ['create_draft', 'forward', 'send_message'],
    write_allowlist: ['create_draft', 'forward', 'send_message'],
    tools: [
      { name: 'create_draft', annotations: { title: 'Create draft email' }, input_schema: { type: 'object', properties: props } },
      { name: 'forward', annotations: { title: 'Forward email' }, input_schema: { type: 'object', properties: { ...props, messageId: { type: 'string' } }, required: ['messageId'] } },
      { name: 'send_message', annotations: { title: 'Send email message' }, input_schema: { type: 'object', properties: props } },
    ],
  };
  for (const shape of [WRITE_SHAPES.message]) {
    const out = resolveWriteTool([mailbox], { shape });
    assert.equal(out.ok, true);
    assert.equal(out.tool, 'send_message', 'the send, not the draft and not a forward that needs a message id');
  }
  const draftOnly = { ...mailbox, tool_allowlist: ['create_draft'], write_allowlist: ['create_draft'] };
  const none = resolveWriteTool([draftOnly], { shape: WRITE_SHAPES.message });
  assert.equal(none.ok, false, 'a mailbox that can only save drafts cannot send');
  // A record shape is not a send: a tracker's "draft" tool stays usable there.
  assert.equal(savesDraftOnly({ name: 'send_draft' }), false, 'sending a draft is a send');
});

test('pickRecordProof requires the marker where there is one', () => {
  assert.equal(pickRecordProof({ text: `done ${MARKER} https://t/1` }, { marker: MARKER }).ok, true);
  assert.equal(pickRecordProof({ text: 'done https://t/1' }, { marker: MARKER }).ok, false);
  // No marker asked for, no marker required: a capability may not use one.
  assert.equal(pickRecordProof({ text: 'done https://t/1' }, {}).ok, true);
});


// ---- 5. asking AGAIN, which is the other door into a duplicate -----------
//
// Replaying the approval is covered above. This is a person -- or Ask SILO's
// own matcher -- simply asking for the same task again while the first attempt
// sits unknown. A fresh proposal here would put a Create button in front of
// them for a record that may already exist.

test('asking again while the outcome is unknown returns the original attempt, not a new card', async () => {
  const unknown = {
    ...ACTION_ROW,
    status: 'unknown',
    settled_at: '2026-12-05T00:00:00Z',
  };
  const { handle, calls, fetchImpl } = handler({
    clients: { actionRow: unknown },
  });
  const res = await handle(request({ mode: 'draft', capability: 'create_tracker_issue', target: TASK }));
  const body = await res.json();

  assert.equal(res.status, 409);
  assert.equal(body.status, 'unknown');
  assert.equal(body.action_id, ACTION, 'the ORIGINAL attempt, by id');
  assert.equal(body.marker, MARKER);
  assert.equal(body.recoverable, true, 'what is on offer is the read');
  assert.equal(body.recover_action_id, ACTION);
  assert.match(body.message, /cannot say whether it worked/);
  assert.match(body.message, new RegExp(MARKER));
  assert.ok(!('needs_input' in body), 'not a question either');

  // Nothing was proposed and nothing reached the provider.
  assert.equal(creates(fetchImpl).length, 0, 'no create call');
  assert.equal(fetchImpl.seen.filter((c) => c.method === 'tools/call').length, 0, 'no tool call at all');
  assert.ok(!calls.some((c) => c.name === 'silo_action_run_start'), 'no run was started');
});

test('asking again hands over the link a recovery already found', async () => {
  const unknown = { ...ACTION_ROW, status: 'unknown', settled_at: '2026-12-05T00:00:00Z' };
  const { handle } = handler({
    clients: {
      actionRow: unknown,
      externalRecords: [{
        external_id: 'ISSUE-7',
        external_url: 'https://tracker.example/ISSUE-7',
        marker: MARKER,
        recovered: true,
      }],
    },
  });
  const body = await (await handle(request({ mode: 'draft', capability: 'create_tracker_issue', target: TASK }))).json();
  assert.equal(body.external_url, 'https://tracker.example/ISSUE-7');
  assert.equal(body.external_id, 'ISSUE-7');
});

// ---- 6. the marker and the id must be the SAME record -------------------

test('a marker on one record and an id on another is not proof', async () => {
  // The server answers with the record it matched AND, separately, the one
  // carrying SILO's marker nowhere near it. Taking ISSUE-99's link while the
  // marker sits in a sibling would hand the person somebody else's record.
  const fetchImpl = fetchStub({
    created: {
      content: [{ type: 'text', text: 'Here are some issues' }],
      structuredContent: {
        issues: [
          { id: 'ISSUE-99', url: 'https://tracker.example/ISSUE-99', title: 'Something else' },
        ],
        note: `a request carrying ${MARKER} was seen`,
      },
    },
  });
  const { handle, calls } = handler({ fetchImpl });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();

  assert.equal(res.status, 502);
  assert.equal(body.status, 'unknown', 'unknown, because the record may exist');
  assert.match(body.message, /not on it/);
  assert.equal(body.recoverable, true);
  assert.equal(body.external_url, undefined);
  assert.ok(!calls.some((c) => c.name === 'silo_action_record_external'),
    'nothing is recorded as created');
  const settle = calls.find((c) => c.name === 'silo_action_run_settle');
  assert.equal(settle.args.p_outcome, 'unknown');
});

test('the marker on the record itself is proof, even among other records', async () => {
  const fetchImpl = fetchStub({
    created: {
      content: [{ type: 'text', text: 'Created' }],
      structuredContent: {
        related: [{ id: 'ISSUE-99', url: 'https://tracker.example/ISSUE-99' }],
        issue: {
          id: 'ISSUE-7',
          url: 'https://tracker.example/ISSUE-7',
          description: `Pack the samples\n\nSILO ref ${MARKER}`,
        },
      },
    },
  });
  const { handle, calls } = handler({ fetchImpl });
  const body = await (await handle(request({ action_id: ACTION }))).json();
  assert.equal(body.ok, true);
  assert.equal(body.external_id, 'ISSUE-7');
  assert.equal(body.external_url, 'https://tracker.example/ISSUE-7');
  const recorded = calls.find((c) => c.name === 'silo_action_record_external');
  assert.equal(recorded.args.p_external_id, 'ISSUE-7');
});

test('pickRecordProof attributes the marker to one record, not to the answer', async () => {
  const marker = 'SILO-DEADBEEF1234';
  const wrong = pickRecordProof({
    text: 'done',
    structured: { created: { id: 'A-1', url: 'https://x.example/A-1' }, log: `ref ${marker}` },
  }, { marker });
  assert.equal(wrong.ok, false);
  assert.match(wrong.reason, /not on it/);

  const right = pickRecordProof({
    text: 'done',
    structured: { created: { id: 'A-1', url: 'https://x.example/A-1', body: `ref ${marker}` } },
  }, { marker });
  assert.equal(right.ok, true);
  assert.equal(right.externalId, 'A-1');

  // Prose has no structure to attribute, so the same answer is all there is.
  const prose = pickRecordProof({ text: `Created ISSUE-7 https://t.example/ISSUE-7 (${marker})` }, { marker });
  assert.equal(prose.ok, true);
  assert.equal(prose.externalUrl, 'https://t.example/ISSUE-7');
});

// ---- 7. a confirmed create SILO could not record ------------------------

test('a create SILO cannot record is not reported as fully recorded, and is not offered again', async () => {
  const { handle, calls, fetchImpl } = handler({
    clients: { recordExternalError: { message: 'insert refused' } },
  });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.status, 'done', 'the create HAPPENED, so the action is settled and cannot be approved again');
  assert.equal(body.recorded, false, 'SILO does not claim its own copy landed');
  assert.match(body.message, /could not save that link/);
  assert.match(body.message, /will not create it again/);
  assert.equal(body.external_url, 'https://tracker.example/ISSUE-7', 'the link is handed over, since nothing in SILO holds it');
  // The run still settles ok: pretending it failed would invite a second one.
  const settle = calls.find((c) => c.name === 'silo_action_run_settle');
  assert.equal(settle.args.p_outcome, 'ok');
  assert.equal(creates(fetchImpl).length, 1, 'exactly one create');
});


// ---- 8. a record's own words are not a verdict --------------------------
//
// Review finding, cycle 1 (P1): proof searched the whole serialised payload
// for "error", "failed", "invalid" and friends -- text a record legitimately
// contains. A tracker that successfully creates "Fix login error" and echoes
// its own title would have been read as a CERTAIN failure, the action settled
// failed, and a later ask free to create a second one.

test('an issue whose own title says "error" is still created', async () => {
  const fetchImpl = fetchStub({
    created: {
      content: [{ type: 'text', text: 'Created issue "Fix login error"' }],
      structuredContent: {
        issue: {
          id: 'ISSUE-7',
          url: 'https://tracker.example/ISSUE-7',
          title: 'Fix login error',
          description: `Invalid tokens are rejected and the request failed\n\nSILO ref ${MARKER}`,
        },
      },
    },
  });
  const { handle, calls } = handler({ fetchImpl });
  const body = await (await handle(request({ action_id: ACTION }))).json();

  assert.equal(body.ok, true, 'the record exists and carries SILO’s marker');
  assert.equal(body.status, 'done');
  assert.equal(body.external_url, 'https://tracker.example/ISSUE-7');
  const settle = calls.find((c) => c.name === 'silo_action_run_settle');
  assert.equal(settle.args.p_outcome, 'ok', 'not failed -- which would have left a second create possible');
});

test('a denial has to be a field, and a field is believed', async () => {
  for (const structured of [
    { error: 'title too long' },
    { success: false, issue: { id: 'ISSUE-7', url: 'https://tracker.example/ISSUE-7' } },
    { status: 'rejected' },
    { data: { userErrors: [{ message: 'team not found' }] } },
  ]) {
    const fetchImpl = fetchStub({
      created: { content: [{ type: 'text', text: `Something happened (${MARKER})` }], structuredContent: structured },
    });
    const { handle, calls } = handler({ fetchImpl });
    const body = await (await handle(request({ action_id: ACTION }))).json();
    assert.equal(body.status, 'failed', `${JSON.stringify(structured)} is the server saying no`);
    assert.equal(body.outcome, 'error');
    assert.ok(!calls.some((c) => c.name === 'silo_action_record_external'),
      'a denied write records nothing, even where it names an id');
  }
});

test('pickRecordProof: words in a record, fields from a server', () => {
  const marker = 'SILO-DEADBEEF1234';
  // The record's own text, which is not a verdict on anything.
  const created = pickRecordProof({
    text: 'Created',
    structured: { issue: { id: 'A-1', url: 'https://x.example/A-1', title: `invalid login error ${marker}` } },
  }, { marker });
  assert.equal(created.ok, true);
  assert.equal(created.externalId, 'A-1');

  // The server's own field, which is.
  const refused = pickRecordProof({
    text: `ref ${marker}`,
    structured: { ok: false, issue: { id: 'A-1', url: 'https://x.example/A-1' } },
  }, { marker });
  assert.equal(refused.ok, false);
  assert.equal(refused.certain, true);

  // Prose with nothing to point at: a phrase about the operation still counts.
  const prose = pickRecordProof({ text: 'validation failed: title too long' }, { marker });
  assert.equal(prose.ok, false);
  assert.equal(prose.certain, true);

  // Prose that merely contains the word, with a marked record: not a denial.
  const echo = pickRecordProof({ text: `Created ISSUE-7 https://t.example/ISSUE-7 "fix error" (${marker})` }, { marker });
  assert.equal(echo.ok, true);
  assert.equal(echo.externalUrl, 'https://t.example/ISSUE-7');
});


// ---- 9. the same mistake, one step further out --------------------------
//
// Review finding, cycle 2 (P1): the prose rule still ran against the
// SERIALISED structured result, so a record named without SILO's marker whose
// own title read "Validation failed in auth flow" was a CERTAIN failure. The
// action settled failed, which is not an open state, so the next ask could
// create a duplicate. An answer that NAMES a record can never make
// non-creation certain -- the words belong to the record, not the operation.

test('a record named without the marker is unknown, whatever its title says', async () => {
  const fetchImpl = fetchStub({
    created: {
      content: [{ type: 'text', text: 'Done' }],
      structuredContent: { issue: { id: 'ISSUE-7', title: 'Validation failed in auth flow' } },
    },
  });
  const { handle, calls } = handler({ fetchImpl });
  const res = await handle(request({ action_id: ACTION }));
  const body = await res.json();

  assert.equal(body.status, 'unknown', 'it may well have been created: SILO must look, not retry');
  assert.equal(body.outcome, 'unknown');
  assert.equal(body.recoverable, true);
  assert.equal(calls.find((c) => c.name === 'silo_action_run_settle').args.p_outcome, 'unknown');
  assert.ok(!calls.some((c) => c.name === 'silo_action_record_external'));
});

test('pickRecordProof: prose cannot deny an answer that names a record', () => {
  const marker = 'SILO-DEADBEEF1234';
  // Structured, no marker, a damning title: unknown, not failed.
  const titled = pickRecordProof({
    text: 'Done',
    structured: { issue: { id: 'ISSUE-7', title: 'Validation failed in auth flow' } },
  }, { marker });
  assert.equal(titled.ok, false);
  assert.ok(!titled.certain, 'a named record is never a certain refusal');

  // The same in prose: an id and a URL, and the words beside them.
  const prose = pickRecordProof({
    text: 'Created ISSUE-7 https://t.example/ISSUE-7 — "could not create session" fixed',
  }, { marker });
  assert.equal(prose.ok, false);
  assert.ok(!prose.certain);

  // And with NO record anywhere, the same words are the operation's own.
  const empty = pickRecordProof({ text: 'could not create the issue' }, { marker });
  assert.equal(empty.ok, false);
  assert.equal(empty.certain, true);

  // Prose inside a STRUCTURED field is not the operation speaking either: a
  // server with fields to say so says so in them, and a free-text message is
  // not one of them. Unknown, so SILO looks instead of retrying.
  const message = pickRecordProof({
    text: 'Done',
    structured: { message: 'validation failed somewhere upstream' },
  }, { marker });
  assert.equal(message.ok, false);
  assert.ok(!message.certain, 'a message field is not a denial field');

  // A field still says so even where a record is named.
  const field = pickRecordProof({
    text: 'Done',
    structured: { success: false, issue: { id: 'ISSUE-7' } },
  }, { marker });
  assert.equal(field.certain, true);
});

// 10. A SERVER THAT REQUIRES MORE THAN ITS SCHEMA SAYS.
//
// `required` is what a server chooses to declare. Linear publishes `team` as
// an optional property of its issue create and then answers "team is required
// when creating an issue" -- so the write fails for a reason only the server
// knows and nothing in SILO can fix. That refusal has to become the question
// SILO already asks for a missing argument.

const OPTIONAL_TEAM_ROW = {
  ...ACTION_ROW,
  detail: {
    ...ACTION_ROW.detail,
    arguments: { title: 'Pack samples', description: `Pack the samples\n\nSILO ref ${MARKER}` },
    task_title: 'Pack samples',
    // What the server published for that tool, which is the only list a
    // refusal is ever read against.
    tool_properties: ['title', 'description', 'team', 'teamId', 'priority'],
  },
};

const refusedWith = (text) => fetchStub({
  created: { content: [{ type: 'text', text }], isError: true },
});

await test('10: a refusal that names the server\'s own argument is a question, not a dead end', async () => {
  const { handle, calls, fetchImpl } = handler({
    clients: { actionRow: OPTIONAL_TEAM_ROW },
    fetchImpl: refusedWith('Error: team is required when creating an issue'),
  });
  const res = await handle(request({ action_id: ACTION }));
  const out = await res.json();

  // Nothing was created, and the card says so.
  assert.equal(out.status, 'failed');
  assert.equal(out.outcome, 'refused');
  assert.equal(fetchImpl.seen.filter(c => c.method === 'tools/call').length, 1, 'exactly one create was attempted');
  assert.ok(!calls.some(c => c.name === 'silo_action_record_external'), 'nothing was recorded as created');

  // And the server's own field comes back as the question, under the server's
  // own property name, with somewhere to keep the answer.
  assert.ok(Array.isArray(out.needs_input) && out.needs_input.length === 1, 'one question');
  const ask = out.needs_input[0];
  assert.equal(ask.key, 'tool_default:team');
  assert.match(ask.question, /Tracker needs team/);
  assert.match(ask.question, /remember it for next time/);
  assert.equal(ask.save_to.record, 'silo_mcp_connections');
  assert.equal(ask.save_to.column, 'tool_defaults.team');
  // Enough for the page to ask and come back with the answer attached.
  assert.equal(out.capability, 'create_tracker_issue');
  assert.equal(out.target, TASK);
  assert.equal(out.what, 'Pack samples');
});

await test('10: an argument that WAS sent and still refused is not a question', async () => {
  // teamId is in the approved arguments, and the server publishes it. A
  // server complaining about it is saying the VALUE is wrong, and asking for
  // it again would be a loop.
  const { handle } = handler({
    clients: {
      actionRow: {
        ...ACTION_ROW,
        detail: { ...ACTION_ROW.detail, tool_properties: ['title', 'description', 'team', 'teamId'] },
      },
    },
    fetchImpl: refusedWith('Error: teamId is required and must be a valid team'),
  });
  const res = await handle(request({ action_id: ACTION }));
  const out = await res.json();
  assert.equal(out.status, 'failed');
  assert.ok(!out.needs_input, 'no question for an argument the call carried');
});

await test('10: a field name mentioned in passing is not a requirement', async () => {
  const { handle } = handler({
    clients: { actionRow: OPTIONAL_TEAM_ROW },
    fetchImpl: refusedWith('Error: your team does not have permission to create issues in this project'),
  });
  const res = await handle(request({ action_id: ACTION }));
  const out = await res.json();
  assert.equal(out.status, 'failed');
  assert.ok(!out.needs_input, 'a refusal about permission is not a missing input');
  assert.match(out.message, /Nothing was created/);
});

await test('10: a sentence about a field that WAS sent does not swallow the question', async () => {
  // Review cycle 1 on PR #1551, and it is the dangerous direction: the window
  // around `title` reached back across the full stop to "is required", so a
  // field that was sent looked demanded and vetoed the one question the person
  // could answer. The clause is the unit.
  const { handle } = handler({
    clients: { actionRow: OPTIONAL_TEAM_ROW },
    fetchImpl: refusedWith('Error: team is required. Title was provided.'),
  });
  const res = await handle(request({ action_id: ACTION }));
  const out = await res.json();
  assert.ok(Array.isArray(out.needs_input) && out.needs_input.length === 1,
    'the missing field is still asked for');
  assert.equal(out.needs_input[0].key, 'tool_default:team');
});

await test('10: a name SILO invented is never asked for', async () => {
  // The refusal names something the server never published for that tool.
  const { handle } = handler({
    clients: { actionRow: OPTIONAL_TEAM_ROW },
    fetchImpl: refusedWith('Error: workspaceSecret is required'),
  });
  const res = await handle(request({ action_id: ACTION }));
  const out = await res.json();
  assert.ok(!out.needs_input, 'only a property the server itself publishes');
});

await test('10: an answer already given is used wherever the server publishes the argument', async () => {
  const schema = {
    type: 'object',
    // `team` is NOT required here, which is the whole point.
    required: ['title'],
    properties: {
      title: { type: 'string' },
      description: { type: 'string' },
      team: { type: 'string' },
    },
  };
  const built = buildToolArguments({
    schema,
    draft: { subject: 'Pack samples', body: 'Pack the samples' },
    purpose: 'probe',
    shape: WRITE_SHAPES.record,
    defaults: { team: 'ENG' },
  });
  assert.equal(built.ok, true);
  assert.equal(built.arguments.team, 'ENG', 'the stored answer is sent');

  // Still nothing invented: a default for a property this server does not
  // publish is left out rather than guessed into the call.
  const other = buildToolArguments({
    schema,
    draft: { subject: 'Pack samples', body: 'Pack the samples' },
    purpose: 'probe',
    shape: WRITE_SHAPES.record,
    defaults: { team: 'ENG', projectId: 'PRJ-1' },
  });
  assert.equal(other.ok, true);
  assert.ok(!('projectId' in other.arguments), 'a property the server never published is not sent');
});
