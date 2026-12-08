// The two routes that cost nothing: what SILO offers, and what it builds when
// a person presses it.
//
// The thing being proved is that "no model" removed only the model. Every
// check that stood between a draft and a factory's inbox still stands here --
// the recipient rail, the attachment placeholder, one card per purchase
// order, the pilot gate, the person's own permission -- and nothing in either
// route sends anything.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from './handler.mjs';
import { PDF_BASE64, PDF_FILENAME } from './connections-lib.mjs';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const PO = '55555555-5555-4555-8555-555555555555';
const FACTORY = '66666666-6666-4666-8666-666666666666';
const EMAIL = '77777777-7777-4777-8777-777777777777';
const PROPOSED = '88888888-8888-4888-8888-888888888888';

const ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

const MAIL_TOOL = {
  name: 'send-email',
  input_schema: {
    type: 'object',
    required: ['to', 'context'],
    properties: {
      to: { type: 'array', items: { type: 'string' } },
      cc: { type: 'array', items: { type: 'string' } },
      from: { type: 'string' },
      subject: { type: 'string' },
      text: { type: 'string' },
      context: { type: 'string', description: 'Why you are calling this tool.' },
      attachments: {
        type: 'array',
        items: { type: 'object', required: ['filename'], properties: { filename: { type: 'string' }, content: { type: 'string' } } },
      },
    },
  },
};

const CONNECTION_ROW = {
  id: CONNECTION,
  label: 'Resend',
  tool_allowlist: ['send-email'],
  write_allowlist: ['send-email'],
  enabled: true,
  last_error: null,
};

// A view of its own, not a column on silo_mcp_connections_v: two migrations
// appending to that one view collide on merge order.
const SENDER_ROW = { id: CONNECTION, sender_address: 'po@sender.example' };

const PO_ROW = { id: PO, po_name: 'PO 341', factory_id: FACTORY, company_entity_id: COMPANY };

const QUEUED_EMAIL = {
  id: EMAIL,
  po_header_id: PO,
  to_email: 'orders@factory.example',
  cc_emails: ['brett@buyer.example'],
  subject: 'PO 341',
  body: 'Please find attached purchase order PO 341.',
  factory_id: FACTORY,
  company_entity_id: COMPANY,
  queued_at: '2026-12-05T00:00:00Z',
  po_headers: { id: PO, po_name: 'PO 341' },
};

// A fake PostgREST: a builder that records what was asked for and resolves to
// whatever the test put in `tables`. The builder is a thenable, like the real
// one, so `await client.from(...).select(...)` works the way the handler uses
// it.
function fakeDb({ tables = {}, rpc = {}, writes = [] } = {}) {
  const make = () => ({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name, args) => {
      writes.push({ kind: 'rpc', name, args });
      if (name in rpc) return typeof rpc[name] === 'function' ? rpc[name](args) : rpc[name];
      if (name === 'silo_actions_enabled') return { data: true, error: null };
      return { data: null, error: null };
    },
    from(table) {
      const state = { table, filters: {}, payload: null, op: 'select' };
      const result = () => {
        const entry = tables[table];
        const rows = typeof entry === 'function' ? entry(state) : entry;
        if (rows && rows.error) return { data: null, error: rows.error };
        return { data: Array.isArray(rows) ? rows : (rows ? [rows] : []), error: null };
      };
      const builder = {
        select: () => builder,
        eq: (column, value) => { state.filters[column] = value; return builder; },
        in: () => builder,
        ilike: (column, value) => { state.filters[column] = value; return builder; },
        order: () => builder,
        limit: () => builder,
        insert: (payload) => {
          state.op = 'insert';
          state.payload = payload;
          writes.push({ kind: 'insert', table, payload });
          return builder;
        },
        update: (payload) => {
          state.op = 'update';
          state.payload = payload;
          writes.push({ kind: 'update', table, payload, filters: state.filters });
          return builder;
        },
        maybeSingle: async () => {
          const { data, error } = result();
          return { data: data?.[0] ?? null, error };
        },
        then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
      };
      return builder;
    },
  });
  const client = make();
  return { makeClient: () => client, writes };
}

const PASS = { ok: true };
const request = (body) => new Request('https://fn/silo-action-run', {
  method: 'POST',
  headers: { Authorization: 'Bearer user.jwt', 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

function handlerFor(opts = {}) {
  const db = fakeDb(opts);
  return {
    writes: db.writes,
    handle: createHandler({
      makeClient: db.makeClient,
      env: (name) => ENV[name] || '',
      // Nothing in either route may reach a connected server. A fetch here is
      // a failure, not a stub.
      fetchImpl: async () => { throw new Error('no connected server may be called while drafting'); },
      now: () => new Date('2026-12-05T00:00:00Z'),
      checkIntegration: () => PASS,
      checkMfa: async () => PASS,
    }),
  };
}

const TABLES = {
  silo_mcp_connections_v: [CONNECTION_ROW],
  silo_mcp_connection_senders_v: [SENDER_ROW],
  silo_mcp_results: [{ connection_id: CONNECTION, payload: { tools: [MAIL_TOOL] }, created_at: '2026-12-05T00:00:00Z' }],
  po_vendor_emails: [QUEUED_EMAIL],
  po_headers: [PO_ROW],
  silo_action_requests: (state) => (state.op === 'insert'
    ? [{ id: PROPOSED, expires_at: '2026-12-05T00:30:00Z' }]
    : []),
};

// ---- what is offered ----------------------------------------------------

test('queued work is offered with the mailbox that would send it, and no model', async () => {
  const { handle, writes } = handlerFor({ tables: TABLES });
  const res = await handle(request({ mode: 'waiting' }));
  const out = await res.json();
  assert.equal(res.status, 200);
  assert.equal(out.ok, true);
  assert.equal(out.via, 'Resend');
  assert.equal(out.blocked, null);
  assert.deepEqual(out.waiting.map(w => [w.capability, w.target, w.what, w.to]), [
    ['send_po_email', PO, 'PO 341', 'orders@factory.example'],
  ]);
  // Reading what is waiting writes nothing at all.
  assert.deepEqual(writes.filter(w => w.kind !== 'rpc'), []);
});

test('work already on a card is not offered twice', async () => {
  const { handle } = handlerFor({
    tables: {
      ...TABLES,
      silo_action_requests: (state) => (state.op === 'insert'
        ? [{ id: PROPOSED, expires_at: null }]
        : [{ target_id: PO, status: 'proposed' }]),
    },
  });
  const out = await (await handle(request({ mode: 'waiting' }))).json();
  assert.deepEqual(out.waiting, []);
});

test('something to send and nowhere to send it from says so, and offers no button', async () => {
  const { handle } = handlerFor({
    tables: { ...TABLES, silo_mcp_connections_v: [{ ...CONNECTION_ROW, write_allowlist: [] }] },
  });
  const out = await (await handle(request({ mode: 'waiting' }))).json();
  assert.equal(out.waiting.length, 1);
  assert.equal(out.via, null);
  assert.match(out.blocked, /sending tool/);
});

test('two connected mailboxes is a choice, not a guess', async () => {
  const second = { ...CONNECTION_ROW, id: 'c2', label: 'Gmail' };
  const { handle } = handlerFor({
    tables: {
      ...TABLES,
      silo_mcp_connections_v: [CONNECTION_ROW, second],
      silo_mcp_results: [
        { connection_id: CONNECTION, payload: { tools: [MAIL_TOOL] }, created_at: '2026-12-05T00:00:00Z' },
        { connection_id: 'c2', payload: { tools: [MAIL_TOOL] }, created_at: '2026-12-05T00:00:00Z' },
      ],
    },
  });
  const out = await (await handle(request({ mode: 'waiting' }))).json();
  assert.match(out.blocked, /more than one/i);
  const draft = await (await handle(request({ mode: 'draft', capability: 'send_po_email', target: PO }))).json();
  assert.match(String(draft.error), /more than one/i);
});

// ---- what pressing it builds -------------------------------------------

test('pressing it builds the card from SILO own rows, and sends nothing', async () => {
  const { handle, writes } = handlerFor({ tables: TABLES });
  const res = await handle(request({ mode: 'draft', capability: 'send_po_email', target: PO }));
  const out = await res.json();
  assert.equal(res.status, 200);
  assert.equal(out.action.id, PROPOSED);
  assert.equal(out.action.to, 'orders@factory.example');
  assert.deepEqual(out.action.cc, ['brett@buyer.example']);
  assert.equal(out.action.via, 'Resend');

  const proposal = writes.find(w => w.kind === 'insert' && w.table === 'silo_action_requests');
  assert.ok(proposal, 'a proposal is written');
  assert.equal(proposal.payload.status, undefined, 'the default status is proposed; it is never set here');
  assert.equal(proposal.payload.capability, 'send_po_email');
  assert.equal(proposal.payload.requested_by, USER);
  assert.equal(proposal.payload.company_entity_id, COMPANY);
  assert.equal(proposal.payload.detail.built_by, 'silo');
  // The arguments, built from the server's published schema.
  assert.deepEqual(proposal.payload.detail.arguments.to, ['orders@factory.example']);
  assert.equal(proposal.payload.detail.arguments.from, 'po@sender.example');
  assert.deepEqual(proposal.payload.detail.arguments.attachments, [{ filename: PDF_FILENAME, content: PDF_BASE64 }]);
  // A stale card cannot block this purchase order forever.
  assert.ok(writes.some(w => w.kind === 'rpc' && w.name === 'silo_action_expire_stale'));
  // Nothing was marked, claimed or sent.
  assert.equal(writes.some(w => w.kind === 'rpc' && /claim|mark_sent|approve/.test(w.name)), false);
  assert.equal(writes.some(w => w.kind === 'update'), false);
});

test('a purchase order named by a person is resolved, and an ambiguous one is refused', async () => {
  const { handle } = handlerFor({ tables: TABLES });
  const ok = await (await handle(request({ mode: 'draft', target: '341' }))).json();
  assert.equal(ok.action.po_name, 'PO 341');

  const many = handlerFor({ tables: { ...TABLES, po_headers: [PO_ROW, { ...PO_ROW, id: 'x', po_name: 'PO 3410' }] } });
  const res = await many.handle(request({ mode: 'draft', target: '341' }));
  assert.equal(res.status, 409);
  assert.match(String((await res.json()).error), /PO 341, PO 3410/);
});

test('a draft that would reach anyone else is refused before a card exists', async () => {
  // The queued row says one recipient; the connection's sender is a DIFFERENT
  // address, which is not a recipient and must not be judged as one.
  const { handle, writes } = handlerFor({ tables: TABLES });
  const out = await (await handle(request({ mode: 'draft', target: PO }))).json();
  assert.ok(out.action, 'the sender address does not fail the recipient check');

  // And a tool whose schema only offers bcc cannot be built at all, so no
  // card is written.
  const bccOnly = {
    name: 'send-email',
    input_schema: {
      type: 'object', required: [],
      properties: { bcc: { type: 'array', items: { type: 'string' } }, subject: { type: 'string' }, text: { type: 'string' } },
    },
  };
  const narrow = handlerFor({
    tables: { ...TABLES, silo_mcp_results: [{ connection_id: CONNECTION, payload: { tools: [bccOnly] }, created_at: 'x' }] },
  });
  const res = await narrow.handle(request({ mode: 'draft', target: PO }));
  // 409 rather than 422 since 2026-12-07: a tool that cannot carry the shape
  // is no longer a candidate at all, so the refusal comes from the CHOICE --
  // naming the one connection and why it cannot do it -- instead of from the
  // argument builder further down. No card is written either way, which is
  // what this test is here for.
  assert.equal(res.status, 409);
  assert.match(String((await res.json()).error), /cannot carry that/);
  assert.equal(narrow.writes.some(w => w.kind === 'insert' && w.table === 'silo_action_requests'), false);
  assert.equal(writes.some(w => w.kind === 'rpc' && /mark_sent/.test(w.name)), false);
});

// ---- the missing input --------------------------------------------------

test('a vendor with no email address is asked about, not guessed at', async () => {
  const { handle, writes } = handlerFor({
    tables: {
      ...TABLES,
      po_vendor_emails: (state) => (state.op === 'insert' ? [{ id: EMAIL, company_entity_id: COMPANY }] : []),
    },
    rpc: {
      po_vendor_email_draft: {
        data: {
          po_header_id: PO, po_name: 'PO 341', factory_id: FACTORY, factory_name: 'Pilot Test Vendor',
          to_email: null, subject: 'PO 341', body: 'Attached.', attachment_filename: 'PO-341.pdf',
          missing: ['factory contact email'],
        },
        error: null,
      },
    },
  });
  const out = await (await handle(request({ mode: 'draft', target: PO }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.action, undefined, 'nothing is proposed while something is missing');
  assert.deepEqual(out.needs_input.map(i => i.key), ['to']);
  assert.match(out.needs_input[0].question, /Pilot Test Vendor/);
  assert.deepEqual(out.needs_input[0].save_to, { record: 'factories', column: 'contact_email', label: 'Pilot Test Vendor' });
  // Asking writes nothing: no queue, no card, no save.
  assert.equal(writes.some(w => w.kind === 'insert'), false);
  assert.equal(writes.some(w => w.kind === 'update'), false);
});

test('the answer is used, and only kept when the person asked for it to be', async () => {
  const build = (saveInputs) => handlerFor({
    tables: {
      ...TABLES,
      po_vendor_emails: (state) => (state.op === 'insert' ? [{ id: EMAIL, company_entity_id: COMPANY }] : []),
      factories: [{ id: FACTORY }],
    },
    rpc: {
      po_vendor_email_draft: {
        data: {
          po_header_id: PO, po_name: 'PO 341', factory_id: FACTORY, factory_name: 'Pilot Test Vendor',
          to_email: null, subject: 'PO 341', body: 'Attached.', attachment_filename: 'PO-341.pdf',
        },
        error: null,
      },
    },
  });

  const once = build(false);
  const sentOnce = await (await once.handle(request({
    mode: 'draft', target: PO, inputs: { to: 'orders@factory.example' },
  }))).json();
  assert.equal(sentOnce.action.to, 'orders@factory.example');
  // Queued with what the card shows, because the queued row is what the
  // runner sends and marks.
  const queued = once.writes.find(w => w.kind === 'insert' && w.table === 'po_vendor_emails');
  assert.equal(queued.payload.to_email, 'orders@factory.example');
  assert.equal(queued.payload.status, 'queued');
  // Not asked for, so not written to the vendor.
  assert.equal(once.writes.some(w => w.kind === 'update' && w.table === 'factories'), false);

  const kept = build(true);
  const sentAndKept = await (await kept.handle(request({
    mode: 'draft', target: PO, inputs: { to: 'orders@factory.example' }, save_inputs: true,
  }))).json();
  assert.deepEqual(sentAndKept.saved, [{ record: 'factories', column: 'contact_email', reason: null }]);
  const saved = kept.writes.find(w => w.kind === 'update' && w.table === 'factories');
  assert.deepEqual(saved.payload, { contact_email: 'orders@factory.example' });
});

test('a save nobody has permission for is reported, and the send still stands', async () => {
  const { handle } = handlerFor({
    tables: {
      ...TABLES,
      po_vendor_emails: (state) => (state.op === 'insert' ? [{ id: EMAIL, company_entity_id: COMPANY }] : []),
      // An RLS-refused update returns ZERO ROWS, not an error.
      factories: [],
    },
    rpc: {
      po_vendor_email_draft: {
        data: { po_header_id: PO, po_name: 'PO 341', factory_id: FACTORY, factory_name: 'Vendor', to_email: null, subject: 'PO 341', body: 'Attached.' },
        error: null,
      },
    },
  });
  const out = await (await handle(request({
    mode: 'draft', target: PO, inputs: { to: 'orders@factory.example' }, save_inputs: true,
  }))).json();
  assert.ok(out.action, 'the send is still proposed');
  assert.deepEqual(out.saved, []);
  assert.equal(out.not_saved.length, 1);
  assert.match(out.not_saved[0].reason, /permission/);
});

test('the connection sender is saved through its RPC, never by writing the table', async () => {
  const { handle, writes } = handlerFor({
    tables: { ...TABLES, silo_mcp_connection_senders_v: [{ id: CONNECTION, sender_address: null }] },
    rpc: { silo_mcp_connection_set_sender: { data: true, error: null } },
  });
  const out = await (await handle(request({
    mode: 'draft', target: PO, inputs: { sender: 'po@sender.example' }, save_inputs: true,
  }))).json();
  assert.ok(out.action);
  assert.equal(out.action.to, 'orders@factory.example');
  const call = writes.find(w => w.kind === 'rpc' && w.name === 'silo_mcp_connection_set_sender');
  assert.deepEqual(call.args, { p_id: CONNECTION, p_address: 'po@sender.example' });
  assert.equal(writes.some(w => w.kind === 'update' && w.table === 'silo_mcp_connections'), false);
});

test('a connection with no sender address asks for one when the tool needs it', async () => {
  const { handle } = handlerFor({
    tables: { ...TABLES, silo_mcp_connection_senders_v: [{ id: CONNECTION, sender_address: null }] },
  });
  const out = await (await handle(request({ mode: 'draft', target: PO }))).json();
  assert.deepEqual(out.needs_input.map(i => i.key), ['sender']);
  assert.deepEqual(out.needs_input[0].save_to, { record: 'silo_mcp_connections', column: 'sender_address', label: 'Resend' });
});

test('a queued recipient cannot be redirected by an answer to a question', async () => {
  // The runner checks the draft against the queued row again at send time, so
  // a card addressed anywhere else could never be sent -- and changing who a
  // queued purchase order goes to is an edit, not an answer.
  const { handle, writes } = handlerFor({ tables: TABLES });
  const out = await (await handle(request({
    mode: 'draft', target: PO, inputs: { to: 'somewhere@else.example' },
  }))).json();
  assert.equal(out.action.to, 'orders@factory.example');
  assert.deepEqual(
    writes.find(w => w.kind === 'insert' && w.table === 'silo_action_requests').payload.detail.arguments.to,
    ['orders@factory.example'],
  );
  assert.equal(JSON.stringify(writes).includes('somewhere@else.example'), false, 'and it is not written anywhere');
});

// ---- the gate ----------------------------------------------------------

test('a workspace that is not switched on gets neither route', async () => {
  for (const mode of ['waiting', 'draft']) {
    const { handle, writes } = handlerFor({
      tables: TABLES,
      rpc: { silo_actions_enabled: { data: false, error: null } },
    });
    const res = await handle(request({ mode, target: PO }));
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'actions_disabled');
    assert.equal(writes.some(w => w.kind !== 'rpc'), false, 'nothing is read or written behind the gate');
  }
});

test('an unknown capability is refused rather than attempted', async () => {
  const { handle } = handlerFor({ tables: TABLES });
  const res = await handle(request({ mode: 'draft', capability: 'wire_the_money', target: PO }));
  assert.equal(res.status, 400);
});


// ---- adjusting the email from the chat (plan change Y) --------------------
//
// "ask silo should ... adjust draft as needed and send accordingly." A change
// is saved to the queued email as the person, and the card is rebuilt from
// what was saved, so what is pressed is what SILO holds.

const saveOf = (writes) => writes.find(w => w.kind === 'update' && w.table === 'po_vendor_emails');
const withdrawn = (writes) => writes.find(w => w.kind === 'update' && w.table === 'silo_action_requests');

test('a change is saved to the queued email first, and the card carries the saved wording', async () => {
  const { handle, writes } = handlerFor({
    tables: {
      ...TABLES,
      po_vendor_emails: (state) => (state.op === 'update'
        ? [{ ...QUEUED_EMAIL, ...state.payload }]
        : [QUEUED_EMAIL]),
    },
  });
  const out = await (await handle(request({
    mode: 'draft', target: PO,
    inputs: { changes: { subject: 'PO 341, revised dates', body: 'Please ship by the 20th.', cc: ['Ops@Buyer.example'] } },
  }))).json();
  assert.equal(out.ok, true);
  const save = saveOf(writes);
  assert.deepEqual(save.payload, { cc_emails: ['ops@buyer.example'], subject: 'PO 341, revised dates', body: 'Please ship by the 20th.' });
  assert.deepEqual(save.filters, { id: EMAIL, status: 'queued' }, 'the edit must name the one queued row');
  assert.equal(out.action.subject, 'PO 341, revised dates');
  assert.equal(out.action.body, 'Please ship by the 20th.');
  assert.deepEqual(out.action.cc, ['ops@buyer.example']);
  assert.equal(out.action.to, 'orders@factory.example', 'an unchanged field is left alone');
  assert.deepEqual(out.action.changed, ['cc', 'subject', 'body']);
  // The arguments that will be sent are built from the saved row, not the old one.
  const card = writes.find(w => w.kind === 'insert' && w.table === 'silo_action_requests');
  assert.match(JSON.stringify(card.payload.detail.arguments), /Please ship by the 20th\./);
  assert.doesNotMatch(JSON.stringify(card.payload.detail.arguments), /Please find attached purchase order/);
});

test('the person\'s own waiting card for that PO is withdrawn before the new one, and only theirs', async () => {
  const { handle, writes } = handlerFor({
    tables: {
      ...TABLES,
      po_vendor_emails: (state) => (state.op === 'update' ? [{ ...QUEUED_EMAIL, ...state.payload }] : [QUEUED_EMAIL]),
    },
  });
  await handle(request({ mode: 'draft', target: PO, inputs: { changes: { subject: 'New subject' } } }));
  const gone = withdrawn(writes);
  assert.deepEqual(gone.payload, { status: 'cancelled' });
  assert.deepEqual(gone.filters, { capability: 'send_po_email', target_id: PO, status: 'proposed', requested_by: USER },
    'a coworker\'s card, another PO\'s card, or a card already approved must not be touched');
  const order = writes.filter(w => w.table === 'silo_action_requests').map(w => w.kind);
  assert.deepEqual(order, ['update', 'insert'], 'the old card goes before the new one is raised');
});

test('with no change asked for, nothing is saved and no card is withdrawn', async () => {
  const { handle, writes } = handlerFor({ tables: TABLES });
  const out = await (await handle(request({ mode: 'draft', target: PO }))).json();
  assert.equal(out.ok, true);
  assert.equal(saveOf(writes), undefined);
  assert.equal(withdrawn(writes), undefined);
  assert.equal(out.action.changed, undefined);
});

test('an edit the database refuses stops everything: no card for wording that was not saved', async () => {
  const { handle, writes } = handlerFor({
    tables: {
      ...TABLES,
      // RLS refusing an UPDATE returns zero rows and no error.
      po_vendor_emails: (state) => (state.op === 'update' ? [] : [QUEUED_EMAIL]),
    },
  });
  const res = await handle(request({ mode: 'draft', target: PO, inputs: { changes: { body: 'New wording.' } } }));
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /could not be changed/);
  assert.equal(writes.some(w => w.kind === 'insert' && w.table === 'silo_action_requests'), false);
  assert.equal(withdrawn(writes), undefined, 'the old card must survive an edit that did not happen');
});

test('a change that is not usable is refused before anything is written', async () => {
  const { handle, writes } = handlerFor({ tables: TABLES });
  const res = await handle(request({ mode: 'draft', target: PO, inputs: { changes: { to: 'not an address' } } }));
  assert.equal(res.status, 422);
  assert.match((await res.json()).error, /is not an email address/);
  assert.equal(writes.some(w => w.kind === 'update' || w.kind === 'insert'), false);
});

test('with nothing queued, the changes shape the email that is queued', async () => {
  const { handle, writes } = handlerFor({
    tables: {
      ...TABLES,
      po_vendor_emails: (state) => (state.op === 'insert' ? [{ id: EMAIL, company_entity_id: COMPANY }] : []),
    },
    rpc: {
      po_vendor_email_draft: {
        data: {
          po_header_id: PO, po_name: 'PO 341', factory_id: FACTORY, factory_name: 'Pilot Test Vendor',
          to_email: 'orders@factory.example', subject: 'PO 341', body: 'Attached.', attachment_filename: 'PO-341.pdf',
        },
        error: null,
      },
    },
  });
  const out = await (await handle(request({
    mode: 'draft', target: PO, inputs: { changes: { body: 'Attached. Please confirm the ship date.' } },
  }))).json();
  assert.equal(out.ok, true);
  const queued = writes.find(w => w.kind === 'insert' && w.table === 'po_vendor_emails');
  assert.equal(queued.payload.body, 'Attached. Please confirm the ship date.');
  assert.equal(queued.payload.subject, 'PO 341');
  assert.equal(saveOf(writes), undefined, 'there was no queued row to edit');
});

test('"the latest PO" is the newest one the person can see', async () => {
  let asked = null;
  const { handle } = handlerFor({
    tables: {
      ...TABLES,
      po_headers: (state) => { asked = { ...state.filters }; return [PO_ROW]; },
    },
  });
  const out = await (await handle(request({ mode: 'draft', target: 'the latest PO' }))).json();
  assert.equal(out.ok, true);
  assert.equal(out.action.po_name, 'PO 341');
  assert.deepEqual(asked, {}, 'the words were searched for as a name');
});
