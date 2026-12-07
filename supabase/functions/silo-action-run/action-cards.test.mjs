// silo-action-run: a card for ANY tool a workspace switched on, and a card
// that changes one of SILO's OWN records.
//
// What this file exists to prove, because these are the ways the two new card
// kinds could hurt somebody:
//
//   1. A value nobody offered is never proposed, and never written. The
//      choices come from the workspace's own data, so a step an admin took
//      off the list cannot be reached from chat.
//   2. A tool nobody switched on for WRITING is never proposed, and two
//      connections that both hold it is a question rather than a pick.
//   3. SILO's own write reports the ROW COUNT, so an RLS refusal -- which
//      changes nothing and raises nothing -- can never read as done.
//   4. The arguments on the card are the server's own published ones. SILO
//      invents no property and fills no value nobody gave it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from './handler.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const OTHER_COMPANY = '1111111a-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const SECOND = '44444444-4444-4444-8444-44444444444b';
const PO = '55555555-5555-4555-8555-555555555555';
const RUN = '77777777-7777-4777-8777-777777777777';

const ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

// The capability rows, exactly as the migration declares them: the behaviour
// is the DECLARATION, so a test that hardcodes a table or a column would be
// testing something the database does not say.
const SET_PO_STATUS = {
  capability: 'set_po_status',
  noun: 'purchase order',
  target_table: 'po_headers',
  needs_connection: false,
  record_write: { ask: 'Set the step to', column: 'status', find_by: 'po_name', options_from: { table: 'po_status_options', value_column: 'status_name' } },
};
const CALL_TOOL = {
  capability: 'call_connected_tool',
  noun: 'tool call',
  target_table: null,
  needs_connection: true,
  record_write: null,
};

const TOOLS = [
  {
    name: 'create_item',
    input_schema: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' }, board: { type: 'string', description: 'which board' } },
    },
  },
  { name: 'get_items', input_schema: { type: 'object', properties: { q: { type: 'string' } } } },
];

const CONNECTION_VIEW = {
  id: CONNECTION,
  company_entity_id: COMPANY,
  label: 'Tracker',
  tool_allowlist: ['create_item', 'get_items'],
  write_allowlist: ['create_item'],
  enabled: true,
  last_error: null,
};

function clients({
  capabilities = [SET_PO_STATUS, CALL_TOOL],
  records = [{ id: PO, po_name: 'PO-9', status: 'Draft', company_entity_id: COMPANY }],
  options = [{ value: 'Sent to Factory', label: 'Sent to Factory' }, { value: 'In Production', label: 'In Production' }],
  connectionViews = [CONNECTION_VIEW],
  toolDefaults = {},
  applyResult = { changed: true },
  applyError = null,
  insertError = null,
  actionRow = null,
} = {}) {
  const calls = [];
  const inserted = [];
  const rowsFor = (table) => {
    if (table === 'silo_action_capabilities') return capabilities;
    if (table === 'po_headers') return records;
    if (table === 'silo_mcp_connections_v') return connectionViews;
    if (table === 'silo_mcp_connection_senders_v') return connectionViews.map(row => ({ id: row.id, sender_address: null }));
    if (table === 'silo_mcp_connection_defaults_v') return connectionViews.map(row => ({ id: row.id, tool_defaults: toolDefaults }));
    if (table === 'silo_mcp_results') return connectionViews.map(row => ({ connection_id: row.id, payload: { tools: TOOLS }, created_at: '2026-12-07T00:00:00Z' }));
    if (table === 'silo_action_requests') return actionRow ? [actionRow] : [];
    if (table === 'silo_mcp_connections') {
      return connectionViews.map(row => ({
        ...row,
        server_url: 'https://mcp.example/mcp',
        auth_kind: 'bearer',
        auth_token: 'workspace-token',
        refresh_token: null,
        token_expires_at: null,
        owner_user_id: null,
        is_actions_only: false,
      }));
    }
    return [];
  };
  const make = (isAdmin) => ({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name, args) => {
      calls.push({ client: isAdmin ? 'admin' : 'caller', name, args });
      if (name === 'silo_actions_enabled') return { data: true, error: null };
      if (name === 'silo_action_approve') return { data: { status: 'approved' }, error: null };
      if (name === 'silo_action_record_write_options') return { data: options, error: null };
      if (name === 'silo_action_apply_record_write') return { data: applyResult, error: applyError };
      if (name === 'silo_action_run_start') return { data: { run_id: RUN, acquired: true }, error: null };
      if (name === 'silo_action_run_settle') return { data: { run_id: RUN }, error: null };
      return { data: null, error: null };
    },
    from: (table) => {
      calls.push({ client: isAdmin ? 'admin' : 'caller', table });
      let rows = rowsFor(table);
      // The stub filters on eq, because the behaviour under test READS a
      // declaration by name: a stub that hands back the first row whatever was
      // asked for would prove the dispatch that is the point of the test.
      const chain = {
        select: () => chain,
        eq: (column, value) => {
          rows = rows.filter(row => !(column in row) || row[column] === value);
          return chain;
        },
        in: () => chain,
        ilike: () => chain,
        order: () => chain,
        limit: () => chain,
        insert: (payload) => {
          inserted.push({ table, payload });
          return {
            select: () => ({
              maybeSingle: async () => (insertError
                ? { data: null, error: { message: insertError } }
                : { data: { id: ACTION, expires_at: null }, error: null }),
            }),
          };
        },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve) => Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return chain;
    },
  });
  const caller = make(false);
  const admin = make(true);
  return { calls, inserted, makeClient: (_url, key) => (key === ENV.SUPABASE_SERVICE_ROLE_KEY ? admin : caller) };
}

function fetchStub({ reply = { content: [{ type: 'text', text: 'Added.' }] }, refuse = false } = {}) {
  const seen = [];
  const impl = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ method: body.method, name: body.params?.name, args: body.params?.arguments });
    const result = body.method === 'initialize'
      ? { protocolVersion: '2025-06-18', serverInfo: { name: 'fake' } }
      : (refuse ? { isError: true, content: [{ type: 'text', text: 'could not create that' }] } : reply);
    return {
      ok: true,
      status: 200,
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
  const { makeClient, calls, inserted } = clients(opts.clients || {});
  const fetchImpl = opts.fetchImpl || fetchStub();
  return {
    calls,
    inserted,
    fetchImpl,
    handle: createHandler({
      makeClient,
      env: (name) => ENV[name] || '',
      fetchImpl,
      now: () => new Date('2026-12-07T00:00:00Z'),
      checkIntegration: () => PASS,
      checkMfa: async () => PASS,
    }),
  };
};

const draft = (body) => request({ mode: 'draft', ...body });

// ---- a card that changes one of SILO's own records ----------------------

test('the card offers the steps the WORKSPACE allows, read from its own data', async () => {
  const h = handler();
  const out = await (await h.handle(draft({ capability: 'set_po_status', target: 'PO-9' }))).json();
  assert.equal(out.ok, true);
  const ask = out.needs_input[0];
  assert.equal(ask.kind, 'choice');
  assert.deepEqual(ask.choices.map(c => c.value), ['Sent to Factory', 'In Production']);
  // The options came from the database, not from anything in the function.
  assert.ok(h.calls.some(c => c.name === 'silo_action_record_write_options'));
});

test('a value the workspace does not offer is never proposed', async () => {
  const h = handler();
  const res = await h.handle(draft({ capability: 'set_po_status', target: 'PO-9', inputs: { value: 'Cancelled' } }));
  assert.equal(res.status, 409);
  const out = await res.json();
  assert.match(out.error, /not one SILO may set/);
  assert.equal(h.inserted.length, 0);
});

test('a chosen step becomes a card carrying the record, the column and both values', async () => {
  const h = handler();
  const out = await (await h.handle(draft({
    capability: 'set_po_status', target: 'PO-9', inputs: { value: 'Sent to Factory' },
  }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.action.kind, 'record_write');
  assert.equal(out.action.value, 'Sent to Factory');
  assert.equal(out.action.was, 'Draft');
  const card = h.inserted.find(row => row.table === 'silo_action_requests').payload;
  assert.equal(card.capability, 'set_po_status');
  assert.equal(card.target_table, 'po_headers');
  assert.equal(card.target_id, PO);
  assert.equal(card.detail.field, 'status');
  assert.equal(card.detail.becomes, 'Sent to Factory');
  // The company of the RECORD, explicitly, so a workspace switch mid-request
  // is refused by the insert policy rather than stamped by the trigger.
  assert.equal(card.company_entity_id, COMPANY);
});

test('a record already on that step is told so rather than proposed again', async () => {
  const h = handler({ clients: { records: [{ id: PO, po_name: 'PO-9', status: 'In Production', company_entity_id: COMPANY }] } });
  const res = await h.handle(draft({ capability: 'set_po_status', target: 'PO-9', inputs: { value: 'In Production' } }));
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /already/);
  assert.equal(h.inserted.length, 0);
});

test('two records matching what the person typed is a question, not a pick', async () => {
  const h = handler({ clients: { records: [
    { id: PO, po_name: 'PO-9', status: 'Draft', company_entity_id: COMPANY },
    { id: SECOND, po_name: 'PO-90', status: 'Draft', company_entity_id: COMPANY },
  ] } });
  const res = await h.handle(draft({ capability: 'set_po_status', target: 'PO-9' }));
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /PO-9, PO-90\. Say which one/);
});

test('a workspace with nothing SILO may set is told that, not shown an empty card', async () => {
  const h = handler({ clients: { options: [] } });
  const res = await h.handle(draft({ capability: 'set_po_status', target: 'PO-9' }));
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /nothing SILO may set/);
});

test('the press reports the ROW COUNT: an RLS refusal changes nothing and is NOT done', async () => {
  const h = handler({ clients: {
    applyResult: { changed: false },
    actionRow: {
      id: ACTION, company_entity_id: COMPANY, capability: 'set_po_status',
      title: 'Set the step to Sent to Factory: PO-9',
      detail: { kind: 'record_write', record: 'PO-9', field: 'status', becomes: 'Sent to Factory' },
      target_id: PO, connection_id: null, status: 'approved', approved_by: USER, attempts: 0,
    },
  } });
  const res = await h.handle(request({ action_id: ACTION }));
  assert.equal(res.status, 409);
  const out = await res.json();
  assert.equal(out.ok, false);
  assert.equal(out.status, 'failed');
  assert.match(out.message, /Nothing was changed/);
});

test('a confirmed change says what it changed, and calls no connected system', async () => {
  const h = handler({ clients: {
    actionRow: {
      id: ACTION, company_entity_id: COMPANY, capability: 'set_po_status',
      title: 'Set the step to Sent to Factory: PO-9',
      detail: { kind: 'record_write', record: 'PO-9', field: 'status', becomes: 'Sent to Factory', becomes_label: 'Sent to Factory' },
      target_id: PO, connection_id: null, status: 'approved', approved_by: USER, attempts: 0,
    },
  } });
  const out = await (await h.handle(request({ action_id: ACTION }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.status, 'done');
  assert.match(out.message, /PO-9 is now Sent to Factory/);
  assert.equal(h.fetchImpl.seen.length, 0);
  // Under the CALLER's token, so RLS is the boundary.
  const apply = h.calls.find(c => c.name === 'silo_action_apply_record_write');
  assert.equal(apply.client, 'caller');
});

// ---- a card for ANY tool a workspace switched on ------------------------

test('a tool nobody allowed for writing is refused, and names who switches it on', async () => {
  const h = handler();
  const res = await h.handle(draft({ capability: 'call_connected_tool', inputs: { connection: 'Tracker', tool: 'get_items' } }));
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /not one of the tools .* allowed to change anything with/);
  assert.equal(h.inserted.length, 0);
});

test('a required argument the server publishes is a question, in the server’s own words', async () => {
  const h = handler();
  const out = await (await h.handle(draft({
    capability: 'call_connected_tool', inputs: { connection: 'Tracker', tool: 'create_item' },
  }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.needs_input[0].key, 'tool_default:name');
  assert.equal(h.inserted.length, 0);
});

test('the card carries the arguments the person gave, under the server’s own names', async () => {
  const h = handler();
  const out = await (await h.handle(draft({
    capability: 'call_connected_tool',
    inputs: { connection: 'Tracker', tool: 'create_item', 'tool_default:name': 'Pack samples' },
  }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.action.kind, 'tool_call');
  assert.deepEqual(out.action.arguments, { name: 'Pack samples' });
  const card = h.inserted.find(row => row.table === 'silo_action_requests').payload;
  assert.equal(card.detail.tool, 'create_item');
  assert.equal(card.connection_id, CONNECTION);
  assert.equal(card.company_entity_id, COMPANY);
  // Nothing in SILO behind it, on purpose.
  assert.equal(card.target_table, undefined);
});

test('two connections holding the same write tool is a choice, with the labels', async () => {
  const h = handler({ clients: { connectionViews: [
    CONNECTION_VIEW,
    { ...CONNECTION_VIEW, id: SECOND, label: 'Second tracker' },
  ] } });
  const res = await h.handle(draft({
    capability: 'call_connected_tool', inputs: { tool: 'create_item', 'tool_default:name': 'x' },
  }));
  assert.equal(res.status, 409);
  const out = await res.json();
  assert.deepEqual(out.choices, ['Tracker', 'Second tracker']);
  assert.equal(h.inserted.length, 0);
});

test('a label no connection answers to is refused rather than resolved to another', async () => {
  const h = handler();
  const res = await h.handle(draft({ capability: 'call_connected_tool', inputs: { connection: 'Mailbox', tool: 'create_item' } }));
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /No connected system/);
});

const TOOL_ACTION = {
  id: ACTION, company_entity_id: COMPANY, capability: 'call_connected_tool',
  title: 'create_item on Tracker',
  detail: { kind: 'tool_call', tool: 'create_item', arguments: { name: 'Pack samples' }, tool_properties: ['name', 'board'] },
  target_id: null, connection_id: CONNECTION, status: 'approved', approved_by: USER, attempts: 0,
};

test('a write that creates nothing is DONE on the server accepting it, not on an id it never returns', async () => {
  const h = handler({ clients: { actionRow: TOOL_ACTION } });
  const out = await (await h.handle(request({ action_id: ACTION }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.status, 'done');
  const settle = h.calls.filter(c => c.name === 'silo_action_run_settle').at(-1);
  assert.equal(settle.args.p_outcome, 'ok');
  // Exactly the arguments that were on the card.
  const call = h.fetchImpl.seen.find(c => c.method === 'tools/call');
  assert.deepEqual(call.args, { name: 'Pack samples' });
});

test('a server that says it refused is a FAILURE, and nothing is claimed as done', async () => {
  const h = handler({ clients: { actionRow: TOOL_ACTION }, fetchImpl: fetchStub({ refuse: true }) });
  const res = await h.handle(request({ action_id: ACTION }));
  assert.equal(res.status, 502);
  const out = await res.json();
  assert.equal(out.status, 'failed');
  assert.match(out.message, /Nothing was done/);
});
