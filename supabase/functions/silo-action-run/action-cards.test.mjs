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
import { createHandler, isReadBlip } from './handler.mjs';
import { McpError } from './mcp-client.mjs';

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
  record_write: { ask: 'Set the step to', column: 'status', names: ['po', 'purchase order'], find_by: 'po_name', options_from: { table: 'po_status_options', value_column: 'status_name' } },
};
// A typed row (20261219040000): a date with no list of values.
const SET_PO_ARRIVAL = {
  capability: 'set_po_expected_arrival',
  noun: 'purchase order',
  target_table: 'po_headers',
  needs_connection: false,
  record_write: { ask: 'Expected arrival', column: 'expected_arrival_date', names: ['po arrival'], find_by: 'po_name', value_type: 'date' },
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
  targetsError = null,
  tools = TOOLS,
  actionRow = null,
  // Several open cards for one tool, which is legal: the index keys on the
  // arguments too. Used to prove the collision is matched, not guessed.
  actionRows = null,
  // What the database answers when asked to file a ticket.
  fileFailure = { data: true, error: null },
  // A database the dialect migration has not reached: the two columns do not
  // exist, so naming either is an error, exactly as PostgREST answers.
  dialectColumnMissing = false,
  // What silo_action_record_write_value_ok answers for a typed row.
  valueOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v),
} = {}) {
  const calls = [];
  const inserted = [];
  const rowsFor = (table) => {
    if (table === 'silo_action_capabilities') return capabilities;
    if (table === 'po_headers') return records;
    if (table === 'silo_mcp_connections_v') return connectionViews;
    if (table === 'silo_mcp_connection_senders_v') return connectionViews.map(row => ({ id: row.id, sender_address: null }));
    if (table === 'silo_mcp_connection_defaults_v') return connectionViews.map(row => ({ id: row.id, tool_defaults: toolDefaults }));
    if (table === 'silo_mcp_results') return connectionViews.map(row => ({ connection_id: row.id, payload: { tools }, created_at: '2026-12-07T00:00:00Z' }));
    if (table === 'silo_action_requests') return actionRows || (actionRow ? [actionRow] : []);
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
      if (name === 'silo_action_record_write_value_ok') return { data: valueOk(args.p_value), error: null };
      if (name === 'silo_action_apply_record_write') return { data: applyResult, error: applyError };
      if (name === 'silo_action_run_start') return { data: { run_id: RUN, acquired: true }, error: null };
      if (name === 'silo_action_run_settle') return { data: { run_id: RUN }, error: null };
      if (name === 'silo_chat_file_failure') return fileFailure;
      return { data: null, error: null };
    },
    from: (table) => {
      calls.push({ client: isAdmin ? 'admin' : 'caller', table });
      let rows = rowsFor(table);
      // The stub filters on eq, because the behaviour under test READS a
      // declaration by name: a stub that hands back the first row whatever was
      // asked for would prove the dispatch that is the point of the test.
      let missing = false;
      const chain = {
        select: (columns) => {
          if (dialectColumnMissing && table === 'silo_mcp_connections' && /protocol_dialect/.test(String(columns || ''))) missing = true;
          return chain;
        },
        eq: (column, value) => {
          // A JSON-path filter is what the live client sends for the tool on a
          // card (`detail->>tool`), and a stub that ignored it would answer a
          // question about ONE tool with every card in the workspace -- which
          // is how a guard gets pinned by a test that never exercised it.
          if (column === 'detail->>tool') {
            rows = rows.filter(row => String(row?.detail?.tool ?? '') === String(value));
            return chain;
          }
          rows = rows.filter(row => !(column in row) || row[column] === value);
          return chain;
        },
        in: (column, values) => {
          if (Array.isArray(values)) {
            rows = rows.filter(row => !(column in row) || values.includes(row[column]));
          }
          return chain;
        },
        // The word a person used, matched against what a capability declares
        // it is called -- the same containment the live client does, because a
        // stub that matched anything would not exercise the dispatch at all.
        contains: (column, value) => {
          const wanted = (value?.names || []).map(String);
          rows = rows.filter(row => wanted.every(name => ((row?.[column]?.names) || []).includes(name)));
          return chain;
        },
        ilike: (column, pattern) => {
          const needle = String(pattern).replace(/%/g, '').toLowerCase();
          rows = rows.filter(row => String(row?.[column] ?? '').toLowerCase().includes(needle));
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        insert: (payload) => {
          inserted.push({ table, payload });
          const failed = table === 'silo_action_request_targets' ? targetsError : insertError;
          const answer = { data: failed ? null : { id: ACTION, expires_at: null }, error: failed ? { message: failed } : null };
          return {
            select: () => ({ maybeSingle: async () => answer }),
            // An insert with no select is awaited directly, which is how the
            // target rows are written.
            then: (resolve) => Promise.resolve({ error: answer.error }).then(resolve),
          };
        },
        update: (payload) => {
          const updates = { table, payload, updated: true };
          inserted.push(updates);
          calls.push({ client: isAdmin ? 'admin' : 'caller', table, update: payload });
          if (dialectColumnMissing && table === 'silo_mcp_connections' && 'protocol_dialect' in payload) {
            throw new Error('column "protocol_dialect" does not exist');
          }
          // Any number of filters, then awaited: marking a connection as
          // needing a sign-in filters on the id AND the token it judged.
          const updated = {
            eq: () => updated,
            then: (resolve) => Promise.resolve({ error: null }).then(resolve),
          };
          return updated;
        },
        maybeSingle: async () => (missing
          ? { data: null, error: { message: 'column silo_mcp_connections.protocol_dialect does not exist' } }
          : { data: rows[0] ?? null, error: null }),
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
  const { makeClient, calls, inserted } = clients({ ...(opts.clients || {}), ...(opts.tools ? { tools: opts.tools } : {}) });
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

test('a typed row: a real date becomes a card with that date, checked by the database, with no list read', async () => {
  const h = handler({ clients: { capabilities: [SET_PO_ARRIVAL, CALL_TOOL], records: [{ id: PO, po_name: 'PO-9', expected_arrival_date: '2026-12-20', company_entity_id: COMPANY }] } });
  const out = await (await h.handle(draft({ capability: 'set_po_expected_arrival', target: 'PO-9', inputs: { value: '2026-12-25' } }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.action.value, '2026-12-25');
  const card = h.inserted.find(row => row.table === 'silo_action_requests').payload;
  assert.equal(card.detail.field, 'expected_arrival_date');
  assert.equal(card.detail.becomes, '2026-12-25');
  assert.ok(h.calls.some(c => c.name === 'silo_action_record_write_value_ok' && c.args.p_value === '2026-12-25'));
  assert.ok(!h.calls.some(c => c.name === 'silo_action_record_write_options'));
});

test('a typed row: a value that is not its type is refused and nothing is proposed', async () => {
  const h = handler({ clients: { capabilities: [SET_PO_ARRIVAL, CALL_TOOL], records: [{ id: PO, po_name: 'PO-9', expected_arrival_date: '2026-12-20', company_entity_id: COMPANY }] } });
  const res = await h.handle(draft({ capability: 'set_po_expected_arrival', target: 'PO-9', inputs: { value: 'next friday' } }));
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /not a date/);
  assert.equal(h.inserted.length, 0);
});

test('a typed row with no value asks for one of its type', async () => {
  const h = handler({ clients: { capabilities: [SET_PO_ARRIVAL, CALL_TOOL], records: [{ id: PO, po_name: 'PO-9', expected_arrival_date: '2026-12-20', company_entity_id: COMPANY }] } });
  const out = await (await h.handle(draft({ capability: 'set_po_expected_arrival', target: 'PO-9' }))).json();
  assert.equal(out.needs_input[0].kind, 'date');
  assert.equal(h.inserted.length, 0);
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

// ---- a dead card must not block a live ask, and a live one must be SHOWN --
//
// Found live 2026-12-08: a card carries a 30-minute deadline and approve
// refuses an expired one, but nothing ever moved an expired card off
// `proposed`. Both one-open-card indexes count a card as open by status alone
// and are scoped to the COMPANY, so a card that died hours ago blocked the
// identical ask for everyone, forever. Blake: "Idk why it feels so locked
// down. It's not being helpful it's more blockful."

const BLOCKING_CARD = {
  id: '66666666-6666-4666-8666-666666666666',
  company_entity_id: COMPANY,
  capability: 'call_connected_tool',
  title: 'Create item on Tracker',
  detail: { kind: 'tool_call', tool: 'create_item', arguments: { name: 'Pack samples' } },
  connection_id: CONNECTION,
  status: 'proposed',
  expires_at: '2026-12-08T03:00:00Z',
};

const DRAFT_ITEM = {
  capability: 'call_connected_tool',
  inputs: { connection: 'Tracker', tool: 'create_item', 'tool_default:name': 'Pack samples' },
};

test('stale cards are closed before anything is drafted', async () => {
  const h = handler();
  await h.handle(draft(DRAFT_ITEM));
  const sweep = h.calls.filter(c => c.name === 'silo_action_expire_overdue');
  assert.equal(sweep.length, 1, 'the sweep did not run, so a dead card still holds the slot');
  assert.equal(sweep[0].client, 'caller', 'the sweep must go through the caller, not the service role');
  // BEFORE the insert, not after: afterwards is too late, the insert has
  // already collided with the card that should have been closed.
  const sweepAt = h.calls.findIndex(c => c.name === 'silo_action_expire_overdue');
  const insertAt = h.calls.findIndex(c => c.table === 'silo_action_requests');
  assert.ok(sweepAt >= 0 && insertAt >= 0 && sweepAt < insertAt, 'the sweep ran after the insert');
});

test('a card that is genuinely waiting comes BACK, instead of a sentence about it', async () => {
  // Told "that is already waiting on a card", with no card on screen and no
  // way to settle one, the model invented somewhere to look. The same card is
  // handed back -- its own id -- so approving what comes back settles the one
  // in the way.
  const h = handler({ clients: {
    insertError: 'duplicate key value violates unique constraint "silo_action_requests_one_open_per_tool"',
    actionRow: BLOCKING_CARD,
  } });
  const res = await h.handle(draft(DRAFT_ITEM));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.ok, true);
  assert.equal(out.already_waiting, true, 'the caller cannot tell this from a new card');
  assert.equal(out.action.id, BLOCKING_CARD.id, 'a different card came back');
  assert.deepEqual(out.action.arguments, { name: 'Pack samples' });
  assert.equal(out.action.via, 'Tracker');
});

test('the card handed back is the one that COLLIDED, not the newest for that tool', async () => {
  // REVIEW FINDING, cycle 1 on #1601, and it was right. The index keys on the
  // arguments digest as well as the tool, so two live cards for one tool are
  // legal -- and the first version took the newest open row, which would hand
  // somebody asking for "Pack samples" a button that creates "Ship pallets".
  const other = {
    ...BLOCKING_CARD,
    id: '66666666-6666-4666-8666-666666666667',
    title: 'Create item on Tracker',
    detail: { kind: 'tool_call', tool: 'create_item', arguments: { name: 'Ship pallets' } },
  };
  const h = handler({ clients: {
    insertError: 'duplicate key value violates unique constraint "silo_action_requests_one_open_per_tool"',
    // Newest first, the way the read orders them: the WRONG one is first.
    actionRows: [other, BLOCKING_CARD],
  } });
  const out = await (await h.handle(draft(DRAFT_ITEM))).json();
  assert.equal(out.already_waiting, true);
  assert.equal(out.action.id, BLOCKING_CARD.id, 'a card for a different ask came back, with a button on it');
  assert.deepEqual(out.action.arguments, { name: 'Pack samples' });
});

test('key order is not a different ask', async () => {
  // The index digests Postgres's own JSON text, which is not what
  // JSON.stringify writes here, so the match is made on a canonical form.
  const h = handler({ clients: {
    insertError: 'duplicate key value violates unique constraint "silo_action_requests_one_open_per_tool"',
    actionRows: [{
      ...BLOCKING_CARD,
      detail: { kind: 'tool_call', tool: 'create_item', arguments: { board: 'Ops', name: 'Pack samples' } },
    }],
  } });
  const res = await h.handle(draft({
    capability: 'call_connected_tool',
    inputs: { connection: 'Tracker', tool: 'create_item', 'tool_default:name': 'Pack samples', 'tool_default:board': 'Ops' },
  }));
  const out = await res.json();
  assert.equal(out.already_waiting, true, 'the same ask written in another order was read as a different one');
  assert.equal(out.action.id, BLOCKING_CARD.id);
});

test('a collision with a card ALREADY UNDER WAY offers no button', async () => {
  // An approved card's outcome is the runner's to write. Painting it as a
  // card to press would offer a second approval for work already going.
  const h = handler({ clients: {
    insertError: 'duplicate key value violates unique constraint "silo_action_requests_one_open_per_tool"',
    actionRows: [{ ...BLOCKING_CARD, status: 'running' }],
  } });
  const res = await h.handle(draft(DRAFT_ITEM));
  assert.equal(res.status, 409);
  const out = await res.json();
  assert.match(out.error, /already under way/);
  assert.ok(!out.action, 'a card in flight was handed back as something to approve');
});

test('both paths judge "the same ask" by the same rule', async () => {
  // silo-chat decides whether to PAINT a waiting card; this function decides
  // WHICH card the database refused. They are separate implementations (one
  // typed), so a drift between them means one paints a card the other would
  // not. Both must sort the keys before comparing, because the index digests
  // Postgres's own JSON text and neither side's stringify reproduces it.
  const { readFile } = await import('node:fs/promises');
  for (const rel of ['./handler.mjs', '../silo-chat/index.ts']) {
    const src = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /function sameArguments/, `${rel} has no sameArguments`);
    assert.match(src, /Object\.keys\([\s\S]{0,80}\)\s*\.sort\(\)/,
      `${rel} compares arguments without sorting the keys, so the two paths can disagree`);
    assert.match(src, /typeof value === 'string'\) return value\.trim\(\)/,
      `${rel} compares untrimmed text, and every supplied value is trimmed before it is stored`);
  }
  // The two paths ask DIFFERENT questions on purpose, and that asymmetry is
  // the cycle-2 finding: this file recovers the row the index refused, which
  // is an exact match, while silo-chat decides whether what the model asked
  // for FITS a card whose stored arguments may carry the connection's saved
  // defaults. Equality there suppressed the card for the very same ask.
  const chat = await readFile(new URL('../silo-chat/index.ts', import.meta.url), 'utf8');
  assert.match(chat, /function askFitsCard/,
    'silo-chat compares the model arguments for equality again, so a saved default reads as a different ask');
});

test('a refusal that is NOT the duplicate still refuses', async () => {
  const h = handler({ clients: { insertError: 'permission denied for table silo_action_requests' } });
  const res = await h.handle(draft(DRAFT_ITEM));
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /could not be put in front of you/);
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

// ---------------------------------------------------------------------------
// One card for several records (20261207180000)
// ---------------------------------------------------------------------------
// A card of one is a batch of one, so what these prove is that the SECOND and
// later records are treated exactly like the first: resolved before anything
// is proposed, written down as rows, and reported per record.

const PO_TWO = '55555555-5555-4555-8555-555555555556';
const PO_THREE = '55555555-5555-4555-8555-555555555557';
const THREE_POS = [
  { id: PO, po_name: 'PO-9', status: 'Draft', company_entity_id: COMPANY },
  { id: PO_TWO, po_name: 'PO-10', status: 'Draft', company_entity_id: COMPANY },
  { id: PO_THREE, po_name: 'PO-11', status: 'Sent to Factory', company_entity_id: COMPANY },
];

await test('a card for several records writes one row per record', async () => {
  const h = handler({ clients: { records: THREE_POS } });
  const res = await h.handle(request({
    mode: 'draft', noun: 'po', targets: ['PO-9', 'PO-10'], inputs: { value: 'Sent to Factory' },
  }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.action.kind, 'record_write');
  assert.equal(out.action.records.length, 2, 'every record is on the card');
  assert.deepEqual(out.action.records.map(r => r.record), ['PO-9', 'PO-10']);
  assert.ok(out.action.records.every(r => r.now === 'Draft'), 'with what each one holds now');

  const card = h.inserted.find(row => row.table === 'silo_action_requests');
  assert.equal(card.payload.target_id, null, 'a card of several carries no single target');
  assert.equal(card.payload.detail.becomes, 'Sent to Factory');
  const targets = h.inserted.find(row => row.table === 'silo_action_request_targets');
  assert.ok(targets, 'the records are rows');
  assert.equal(targets.payload.length, 2);
  assert.deepEqual(targets.payload.map(row => row.target_id), [PO, PO_TWO]);
  assert.ok(targets.payload.every(row => !('was' in row) && !('becomes' in row)),
    'and the page writes neither the earlier value nor the new one');
});

await test('a card of ONE record still writes its row, and keeps its own target', async () => {
  const h = handler({ clients: { records: THREE_POS } });
  const res = await h.handle(request({
    mode: 'draft', noun: 'po', target: 'PO-9', inputs: { value: 'Sent to Factory' },
  }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  const card = h.inserted.find(row => row.table === 'silo_action_requests');
  assert.equal(card.payload.target_id, PO, 'one record keeps the target every link reads');
  const targets = h.inserted.find(row => row.table === 'silo_action_request_targets');
  assert.equal(targets.payload.length, 1, 'and is a batch of one, through the same path');
});

await test('a record already at that value is left off the card, not refused', async () => {
  const h = handler({ clients: { records: THREE_POS } });
  const res = await h.handle(request({
    mode: 'draft', noun: 'po', targets: ['PO-9', 'PO-11'], inputs: { value: 'Sent to Factory' },
  }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.action.records.length, 1, 'PO-11 is already there');
  assert.equal(out.action.records[0].record, 'PO-9');
  assert.equal(out.action.already, 1, 'and the reply says how many were already');

  // ALL of them already there is the refusal, because there is nothing to do.
  const both = handler({ clients: { records: THREE_POS } });
  const none = await both.handle(request({
    mode: 'draft', noun: 'po', targets: ['PO-11'], inputs: { value: 'Sent to Factory' },
  }));
  assert.equal(none.status, 409);
  assert.match((await none.json()).error, /already/);
});

await test('the same record twice, and more than 25, are refused before anything is proposed', async () => {
  const twice = handler({ clients: { records: THREE_POS } });
  const dup = await twice.handle(request({
    mode: 'draft', noun: 'po', targets: ['PO-9', 'PO-9'], inputs: { value: 'Sent to Factory' },
  }));
  assert.equal(dup.status, 409);
  assert.match((await dup.json()).error, /same record twice/);
  assert.equal(twice.inserted.length, 0, 'and no card is written');

  const many = handler({ clients: { records: THREE_POS } });
  const capped = await many.handle(request({
    mode: 'draft', noun: 'po', targets: Array.from({ length: 26 }, (_, i) => `PO-${i}`), inputs: { value: 'Sent to Factory' },
  }));
  assert.equal(capped.status, 409);
  assert.match((await capped.json()).error, /at most 25/);
  assert.equal(many.inserted.length, 0);
});

await test('a record already waiting on another card takes the whole card down', async () => {
  // The database refuses the row (one open card per record). A card left
  // standing with the rest of them would be a different ask from the one the
  // person made, so it is withdrawn and said plainly.
  const h = handler({ clients: { records: THREE_POS, targetsError: 'duplicate key value violates unique constraint "silo_action_request_targets_one_open"' } });
  const res = await h.handle(request({
    mode: 'draft', noun: 'po', targets: ['PO-9', 'PO-10'], inputs: { value: 'Sent to Factory' },
  }));
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /already waiting on another card/);
  const cancelled = h.inserted.find(row => row.updated && row.table === 'silo_action_requests');
  assert.ok(cancelled, 'and the half-built card is withdrawn');
  assert.equal(cancelled.payload.status, 'cancelled');
});

await test('running a card of several reports what happened to EACH record', async () => {
  const h = handler({
    clients: {
      actionRow: {
        id: ACTION, company_entity_id: COMPANY, capability: 'set_po_status', title: 'Move 2',
        detail: { kind: 'record_write', becomes: 'Sent to Factory', becomes_label: 'Sent to Factory', record: '2 purchase orders' },
        target_id: null, connection_id: null, status: 'approved', approved_by: USER, attempts: 0,
      },
      applyResult: {
        changed: false,
        records: 2,
        written: 1,
        rows: [{ record: 'PO-9', value: 'Sent to Factory', rows: 1 }, { record: 'PO-10', value: 'Sent to Factory', rows: 0 }],
      },
    },
  });
  const res = await h.handle(request({ action_id: ACTION }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.status, 'partial', 'some is its own outcome');
  assert.equal(out.changed_records, 1);
  assert.equal(out.records, 2);
  assert.deepEqual(out.per_record.map(r => [r.record, r.changed]), [['PO-9', true], ['PO-10', false]]);
  assert.match(out.message, /1 of 2/);

  const apply = h.calls.find(call => call.name === 'silo_action_apply_record_write');
  assert.equal(apply.args.p_value, 'Sent to Factory', 'the value is the one on the card');
});

await test('an undo card passes NO value: each record goes back to its own', async () => {
  const h = handler({
    clients: {
      actionRow: {
        id: ACTION, company_entity_id: COMPANY, capability: 'set_po_status', title: 'Undo: put 2 records back',
        detail: { kind: 'record_write', undoes: '99999999-9999-4999-8999-999999999999', record: '2 purchase orders' },
        target_id: null, connection_id: null, status: 'approved', approved_by: USER, attempts: 0,
      },
      applyResult: { changed: true, records: 2, written: 2, rows: [{ record: 'PO-9', value: 'Draft', rows: 1 }, { record: 'PO-10', value: 'Draft', rows: 1 }] },
    },
  });
  const res = await h.handle(request({ action_id: ACTION }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  const apply = h.calls.find(call => call.name === 'silo_action_apply_record_write');
  assert.equal(apply.args.p_value, null,
    'a card with a value per record takes none from the caller -- the database refuses one');
  assert.equal(out.status, 'done');
});

await test('a tool card is titled in words, not in the tool its server named', async () => {
  const h = handler({
    clients: {
      connectionViews: [{ ...CONNECTION_VIEW, label: 'Gmail', tool_allowlist: ['forward'], write_allowlist: ['forward'] }],
    },
    tools: [{ name: 'forward', input_schema: { type: 'object', required: ['to'], properties: { to: { type: 'string' } } } }],
  });
  const res = await h.handle(request({
    mode: 'draft', capability: 'call_connected_tool',
    inputs: { connection: 'Gmail', tool: 'forward', arguments: { to: 'someone@example.com' } },
  }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  // Blake, 2026-12-07, on a card that read "forward on Gmail": a tool's name
  // is a function name and a person should not have to read one.
  assert.equal(out.action.title, 'Forward on Gmail');
  assert.equal(out.action.what, 'Forward');
  assert.equal(out.action.tool, 'forward', 'and the tool itself is still named for the runner');
});

// ---------------------------------------------------------------------------
// Try again, one retry for a read, and a failed run as a ticket (2026-12-08)
// ---------------------------------------------------------------------------
// Three ways Ask SILO stopped handing work back to the person. Each test is a
// way one of them could hurt: a card raised again for something that may have
// already gone out, a write sent twice in the name of a retry, a ticket filed
// with something the caller said rather than something the record holds.

const FAILED_CARD = {
  id: ACTION, company_entity_id: COMPANY, capability: 'call_connected_tool',
  title: 'Create item on Tracker',
  detail: { kind: 'tool_call', tool: 'create_item', arguments: { name: 'Pack samples', board: 'Ops' }, tool_properties: ['name', 'board'] },
  target_id: null, connection_id: CONNECTION, status: 'failed', requested_by: USER, expires_at: '2026-12-06T23:00:00Z',
};
const redraft = (id = ACTION) => request({ mode: 'redraft', action_id: id });

await test('try again raises a NEW card from the old one, with its own arguments and nothing retyped', async () => {
  const h = handler({ clients: { actionRow: FAILED_CARD } });
  const res = await h.handle(redraft());
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.action.kind, 'tool_call');
  assert.deepEqual(out.action.arguments, { name: 'Pack samples', board: 'Ops' });
  assert.equal(out.action.via, 'Tracker');
  const made = h.inserted.find(row => row.table === 'silo_action_requests' && !row.updated);
  assert.ok(made, 'no card was proposed');
  assert.equal(made.payload.detail.tool, 'create_item');
  assert.equal(made.payload.requested_by, USER);
  // It is a proposal. Nothing was sent to the connected app.
  assert.equal(h.fetchImpl.seen.filter(c => c.method === 'tools/call').length, 0);
});

await test('a card whose outcome is unknown, done, running or still waiting is never raised again', async () => {
  for (const status of ['unknown', 'done', 'running', 'approved', 'partial']) {
    const h = handler({ clients: { actionRow: { ...FAILED_CARD, status } } });
    const res = await h.handle(redraft());
    assert.equal(res.status, 409, `a ${status} card was raised again`);
    assert.equal(h.inserted.filter(row => row.table === 'silo_action_requests' && !row.updated).length, 0);
  }
  // Waiting and still inside its deadline: there is already a card to press.
  const live = handler({ clients: { actionRow: { ...FAILED_CARD, status: 'proposed', expires_at: '2026-12-07T00:20:00Z' } } });
  assert.equal((await live.handle(redraft())).status, 409);
  // Waiting but past its deadline is a dead card, and may be raised again.
  const lapsed = handler({ clients: { actionRow: { ...FAILED_CARD, status: 'proposed', expires_at: '2026-12-06T23:00:00Z' } } });
  assert.equal((await lapsed.handle(redraft())).status, 200);
});

await test('somebody else’s card, a card rebuilt from a SILO record, and a missing one are refused', async () => {
  const theirs = handler({ clients: { actionRow: { ...FAILED_CARD, requested_by: '99999999-9999-4999-8999-999999999999' } } });
  assert.equal((await theirs.handle(redraft())).status, 403);
  const record = handler({ clients: { actionRow: { ...FAILED_CARD, capability: 'send_po_email', detail: { po_name: 'PO-9' } } } });
  const refused = await record.handle(redraft());
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /ask for it again/);
  // A record card that happens to carry tool-shaped detail is still a record
  // card: what it is comes from its capability, not from what its detail holds.
  const dressed = handler({ clients: { actionRow: { ...FAILED_CARD, capability: 'set_po_status' } } });
  assert.equal((await dressed.handle(redraft())).status, 409);
  const none = handler();
  assert.equal((await none.handle(redraft())).status, 404);
  assert.equal((await none.handle(request({ mode: 'redraft', action_id: 'nope' }))).status, 400);
});

await test('try again goes back through the gates as they are NOW', async () => {
  // The tool was switched off for writing since the card was raised.
  const off = handler({ clients: { actionRow: FAILED_CARD, connectionViews: [{ ...CONNECTION_VIEW, write_allowlist: [] }] } });
  const res = await off.handle(redraft());
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /not one of the tools/);
  // The connection is gone, or no longer this person's to see.
  const gone = handler({ clients: { actionRow: FAILED_CARD, connectionViews: [] } });
  const goneRes = await gone.handle(redraft());
  assert.equal(goneRes.status, 409);
  assert.match((await goneRes.json()).error, /no longer connected/);
});

await test('try again goes back to the SAME app, even where another one holds that tool', async () => {
  const two = [CONNECTION_VIEW, { ...CONNECTION_VIEW, id: SECOND, label: 'Second tracker' }];
  const h = handler({ clients: { actionRow: { ...FAILED_CARD, connection_id: SECOND }, connectionViews: two } });
  const res = await h.handle(redraft());
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.action.via, 'Second tracker');
  const made = h.inserted.find(row => row.table === 'silo_action_requests' && !row.updated);
  assert.equal(made.payload.connection_id, SECOND);
});

// A server that drops the first tool call and answers the second.
function blipOnce({ status = null } = {}) {
  let toolCalls = 0;
  const impl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'tools/call') {
      toolCalls += 1;
      impl.toolCalls = toolCalls;
      if (toolCalls === 1) {
        if (status === null) throw new Error('socket hang up');
        return { ok: false, status, headers: { get: () => 'text/plain' }, text: async () => 'upstream unavailable' };
      }
    }
    const result = body.method === 'initialize'
      ? { protocolVersion: '2025-06-18', serverInfo: { name: 'fake' } }
      : { content: [{ type: 'text', text: '3 items' }] };
    return {
      ok: true, status: 200,
      headers: { get: (n) => (n === 'content-type' ? 'application/json' : null) },
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }),
    };
  };
  impl.toolCalls = 0;
  return impl;
}
const read = () => request({ mode: 'call', connection: 'Tracker', tool: 'get_items', arguments: { q: 'open' } });

await test('a read that hits a dropped connection is asked once more, and the person hears nothing', async () => {
  for (const status of [null, 502, 503, 504]) {
    const fetchImpl = blipOnce({ status });
    const h = handler({ fetchImpl });
    const res = await h.handle(read());
    const out = await res.json();
    assert.equal(res.status, 200, `status ${status}: ${JSON.stringify(out)}`);
    assert.equal(out.text, '3 items');
    assert.equal(fetchImpl.toolCalls, 2);
  }
});

// A server SILO has spoken to before, in the dialect it spoke. Without this a
// read asks in the newest dialect first and the handshake second, which is
// its own behaviour with its own tests below.
const knownLegacy = () => [{ ...CONNECTION_VIEW, protocol_dialect: 'legacy', protocol_dialect_at: new Date().toISOString() }];
const dialectWrites = (h) => h.calls.filter((c) => c.table === 'silo_mcp_connections' && c.update && 'protocol_dialect' in c.update);

await test('a refusal is an answer, not a blip: it is asked once', async () => {
  for (const status of [400, 401, 403, 404, 429]) {
    const fetchImpl = blipOnce({ status });
    const h = handler({ fetchImpl, clients: { connectionViews: knownLegacy() } });
    const res = await h.handle(read());
    assert.equal(res.status, 502, `status ${status}`);
    assert.equal(fetchImpl.toolCalls, 1, `a ${status} was retried`);
  }
});

// ── the dialect a server speaks, learned once and used for reads ──────────
// A server in the two shapes that exist: one that keeps a session and refuses
// a request with none, and one that keeps none and reads its client's
// capabilities off every request -- withholding content from a client that
// did not send them, which is what the live mail server did to every search.
function dialectServer({ stateless, refuseWith = 400 }) {
  const seen = [];
  const answer = (body, result) => ({
    ok: true, status: 200,
    headers: { get: (n) => (n === 'content-type' ? 'application/json' : n === 'mcp-session-id' ? 's1' : null) },
    text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }),
  });
  const impl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const modern = init.headers['mcp-protocol-version'] >= '2026-07-28';
    seen.push({ method: body.method, modern, session: init.headers['mcp-session-id'] || null });
    if (body.method === 'initialize') return answer(body, { protocolVersion: '2025-06-18', serverInfo: { name: 'fake' } });
    if (body.method !== 'tools/call') return answer(body, {});
    if (stateless) {
      const told = body.params?._meta?.['io.modelcontextprotocol/clientCapabilities'];
      return answer(body, { content: [{ type: 'text', text: told ? '3 items' : 'withheld' }] });
    }
    if (modern || !init.headers['mcp-session-id']) {
      return { ok: false, status: refuseWith, headers: { get: () => 'text/plain' }, text: async () => 'no session' };
    }
    return answer(body, { content: [{ type: 'text', text: '3 items' }] });
  };
  impl.seen = seen;
  return impl;
}

await test('a read to a server nobody has a note on asks in the newest dialect first, and remembers', async () => {
  const fetchImpl = dialectServer({ stateless: true });
  const h = handler({ fetchImpl });
  const res = await h.handle(read());
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.text, '3 items', 'the server was told what this client can do, so it withheld nothing');
  assert.deepEqual(fetchImpl.seen.map((r) => r.method), ['tools/call'], 'no handshake was needed');
  assert.deepEqual(dialectWrites(h).map((c) => c.update.protocol_dialect), ['modern']);
});

await test('a server that keeps sessions refuses the newest dialect, is asked the old way, and that is remembered', async () => {
  const fetchImpl = dialectServer({ stateless: false });
  const h = handler({ fetchImpl });
  const res = await h.handle(read());
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.text, '3 items');
  assert.deepEqual(fetchImpl.seen.filter((r) => r.method === 'tools/call').map((r) => r.modern), [true, false]);
  assert.deepEqual(dialectWrites(h).map((c) => c.update.protocol_dialect), ['legacy']);
});

await test('a server that answers the newest dialect with 401 is not taken at its word: the sign-in is left alone', async () => {
  // A server that keeps sessions may answer a request carrying none however
  // it likes. Believing a 401 here would mark a healthy sign-in as expired.
  for (const refuseWith of [401, 403, 404, 405]) {
    const fetchImpl = dialectServer({ stateless: false, refuseWith });
    const h = handler({ fetchImpl });
    const res = await h.handle(read());
    assert.equal(res.status, 200, `status ${refuseWith}`);
    const marked = h.calls.filter((c) => c.table === 'silo_mcp_connections' && c.update && !('protocol_dialect' in c.update)
      && (c.update.needs_reauth === true || c.update.last_error));
    assert.equal(marked.length, 0, `a ${refuseWith} to the probe was recorded against the connection`);
  }
});

await test('"too many requests" is an answer in any dialect: it is not asked again', async () => {
  const fetchImpl = dialectServer({ stateless: false, refuseWith: 429 });
  const h = handler({ fetchImpl });
  const res = await h.handle(read());
  assert.equal(res.status, 502);
  assert.equal(fetchImpl.seen.filter((r) => r.method === 'tools/call').length, 1);
});

await test('a remembered dialect is used straight away, with nothing asked twice and nothing written', async () => {
  const legacy = dialectServer({ stateless: false });
  const hl = handler({ fetchImpl: legacy, clients: { connectionViews: knownLegacy() } });
  assert.equal((await hl.handle(read())).status, 200);
  assert.deepEqual(legacy.seen.filter((r) => r.method === 'tools/call').map((r) => r.modern), [false]);
  assert.equal(dialectWrites(hl).length, 0);

  const modern = dialectServer({ stateless: true });
  const hm = handler({ fetchImpl: modern, clients: { connectionViews: [{ ...CONNECTION_VIEW, protocol_dialect: 'modern', protocol_dialect_at: '2026-01-01T00:00:00Z' }] } });
  assert.equal((await (await hm.handle(read())).json()).text, '3 items');
  assert.deepEqual(modern.seen.map((r) => r.method), ['tools/call']);
  assert.equal(dialectWrites(hm).length, 0);
});

await test('an old note that a server speaks the old dialect is checked again, so a vendor that moved on is picked up', async () => {
  const fetchImpl = dialectServer({ stateless: true });
  const stale = [{ ...CONNECTION_VIEW, protocol_dialect: 'legacy', protocol_dialect_at: '2026-01-01T00:00:00Z' }];
  const h = handler({ fetchImpl, clients: { connectionViews: stale } });
  assert.equal((await (await h.handle(read())).json()).text, '3 items');
  assert.deepEqual(dialectWrites(h).map((c) => c.update.protocol_dialect), ['modern']);
});

await test('a remembered newest dialect the server no longer speaks falls back once and is corrected', async () => {
  const fetchImpl = dialectServer({ stateless: false });
  const wrong = [{ ...CONNECTION_VIEW, protocol_dialect: 'modern', protocol_dialect_at: new Date().toISOString() }];
  const h = handler({ fetchImpl, clients: { connectionViews: wrong } });
  assert.equal((await (await h.handle(read())).json()).text, '3 items');
  assert.deepEqual(dialectWrites(h).map((c) => c.update.protocol_dialect), ['legacy']);
});

await test('a database without the dialect columns costs nothing: the read still answers', async () => {
  const fetchImpl = dialectServer({ stateless: false });
  const h = handler({ fetchImpl, clients: { dialectColumnMissing: true } });
  const res = await h.handle(read());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).text, '3 items');
});

await test('only an unanswered or briefly-unavailable request counts as a blip', () => {
  assert.equal(isReadBlip(new McpError('could not reach the server', { kind: 'error' })), true);
  assert.equal(isReadBlip(new McpError('503', { kind: 'error', status: 503 })), true);
  assert.equal(isReadBlip(new McpError('500', { kind: 'error', status: 500 })), false, 'a 500 is the server failing, not being away');
  assert.equal(isReadBlip(new McpError('slow', { kind: 'timeout' })), false, 'a timeout has already cost the person twenty seconds');
  assert.equal(isReadBlip(new McpError('no', { kind: 'refused', status: 403 })), false);
  assert.equal(isReadBlip(new Error('socket hang up')), false, 'only the client’s own classification is trusted');
});

await test('a WRITE is never sent twice in the name of a retry', async () => {
  const fetchImpl = blipOnce();
  const h = handler({ clients: { actionRow: TOOL_ACTION }, fetchImpl });
  const res = await h.handle(request({ action_id: ACTION }));
  assert.notEqual(res.status, 200);
  assert.equal(fetchImpl.toolCalls, 1, 'an approved write was sent a second time');
});

await test('a WRITE to a server nobody has a note on never tries the newest dialect first', async () => {
  // The fallback re-sends, and a server SILO has never spoken to may do
  // anything with a shape it does not know. A read may find out; a write waits.
  const fetchImpl = dialectServer({ stateless: false });
  const h = handler({ clients: { actionRow: TOOL_ACTION }, fetchImpl });
  await h.handle(request({ action_id: ACTION }));
  assert.deepEqual(fetchImpl.seen.filter((r) => r.method === 'tools/call').map((r) => r.modern), [false]);
  assert.equal(dialectWrites(h).length, 0, 'a write that learned nothing writes no note');
});

await test('a WRITE on a connection known to speak the newest dialect goes out that way, once', async () => {
  const fetchImpl = dialectServer({ stateless: true });
  const known = [{ ...CONNECTION_VIEW, protocol_dialect: 'modern', protocol_dialect_at: '2026-01-01T00:00:00Z' }];
  const h = handler({ clients: { actionRow: TOOL_ACTION, connectionViews: known }, fetchImpl });
  await h.handle(request({ action_id: ACTION }));
  assert.deepEqual(fetchImpl.seen.map((r) => [r.method, r.modern]), [['tools/call', true]]);
});

await test('a WRITE on a remembered newest dialect is never sent twice on a bare 400', async () => {
  // Review cycle 1 of #1614, P1. A status alone does not prove the tool did
  // nothing: a mailbox can accept the message and a later step still answer
  // 400. Falling back to the handshake would call the tool a second time.
  for (const [status, body] of [[400, 'Bad Request'], [400, JSON.stringify({ error: { code: -32602, message: 'bad arguments' } })], [404, 'gone'], [500, 'oops']]) {
    const seen = [];
    const fetchImpl = async (_url, init) => {
      const sent = JSON.parse(init.body);
      seen.push(sent.method);
      if (sent.method === 'tools/call' && seen.filter((m) => m === 'tools/call').length === 1) {
        return { ok: false, status, headers: { get: () => 'application/json' }, text: async () => body };
      }
      const result = sent.method === 'initialize' ? { protocolVersion: '2025-06-18' } : { content: [{ type: 'text', text: 'Sent. id: 18f2abc' }] };
      return { ok: true, status: 200, headers: { get: (n) => (n === 'content-type' ? 'application/json' : null) },
        text: async () => JSON.stringify({ jsonrpc: '2.0', id: sent.id, result }) };
    };
    const known = [{ ...CONNECTION_VIEW, protocol_dialect: 'modern', protocol_dialect_at: '2026-12-01T00:00:00Z' }];
    const h = handler({ clients: { actionRow: TOOL_ACTION, connectionViews: known }, fetchImpl });
    const res = await h.handle(request({ action_id: ACTION }));
    assert.notEqual(res.status, 200, `status ${status}`);
    assert.deepEqual(seen, ['tools/call'], `a ${status} (${body.slice(0, 20)}) sent the approved write again`);
  }
});

await test('...but a server that says it could not make sense of the request is asked the old way', async () => {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    const sent = JSON.parse(init.body);
    const modern = init.headers['mcp-protocol-version'] >= '2026-07-28';
    seen.push([sent.method, modern]);
    if (modern) {
      return { ok: false, status: 400, headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ jsonrpc: '2.0', id: sent.id, error: { code: -32600, message: 'Invalid Request: no session' } }) };
    }
    const result = sent.method === 'initialize' ? { protocolVersion: '2025-06-18' } : { content: [{ type: 'text', text: 'Created. id: 18f2abc' }] };
    return { ok: true, status: 200, headers: { get: (n) => (n === 'content-type' ? 'application/json' : n === 'mcp-session-id' ? 's1' : null) },
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: sent.id, result }) };
  };
  const known = [{ ...CONNECTION_VIEW, protocol_dialect: 'modern', protocol_dialect_at: '2026-12-01T00:00:00Z' }];
  const h = handler({ clients: { actionRow: TOOL_ACTION, connectionViews: known }, fetchImpl });
  await h.handle(request({ action_id: ACTION }));
  assert.deepEqual(seen.filter(([m]) => m === 'tools/call'), [['tools/call', true], ['tools/call', false]]);
  assert.deepEqual(dialectWrites(h).map((c) => c.update.protocol_dialect), ['legacy']);
});

await test('a run that failed is reported with the card’s id and nothing else', async () => {
  const h = handler({ clients: { actionRow: TOOL_ACTION }, fetchImpl: fetchStub({ refuse: true }) });
  const res = await h.handle(request({ action_id: ACTION }));
  const out = await res.json();
  assert.equal(res.status, 502, 'the run’s own status is kept');
  assert.equal(out.status, 'failed');
  assert.equal(out.reported, true);
  const filed = h.calls.filter(c => c.name === 'silo_chat_file_failure');
  assert.equal(filed.length, 1);
  assert.equal(filed[0].client, 'caller', 'filed as the person, so the database can check the card is theirs');
  assert.deepEqual(filed[0].args, { p_kind: 'card_failed', p_action_id: ACTION });
});

await test('a run that worked files nothing, and a ticket that could not be filed changes nothing', async () => {
  const fine = handler({ clients: { actionRow: TOOL_ACTION } });
  const ok = await (await fine.handle(request({ action_id: ACTION }))).json();
  assert.equal(ok.ok, true);
  assert.ok(!('reported' in ok));
  assert.equal(fine.calls.filter(c => c.name === 'silo_chat_file_failure').length, 0);

  for (const fileFailure of [{ data: false, error: null }, { data: null, error: { message: 'permission denied' } }]) {
    const h = handler({ clients: { actionRow: TOOL_ACTION, fileFailure }, fetchImpl: fetchStub({ refuse: true }) });
    const res = await h.handle(request({ action_id: ACTION }));
    const out = await res.json();
    assert.equal(res.status, 502);
    assert.equal(out.status, 'failed');
    assert.ok(!('reported' in out), 'the card would say it was reported when it was not');
  }
});
