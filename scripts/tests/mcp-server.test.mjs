// SILO's MCP server (supabase/functions/mcp/, 20261030050000).
//
// What is worth asserting, and why:
//
//  1. The server holds NO authority of its own. It never touches the service
//     role, and every data call is PostgREST with the caller's token -- so the
//     database's gate, role, company and scope decide everything. If this file
//     were wrong, the database would still refuse; these tests pin that the
//     file cannot quietly become something that bypasses it.
//  2. Discovery works the way MCP clients actually connect: no token -> 401 with
//     WWW-Authenticate naming the metadata document -> that document names
//     Supabase's OAuth issuer. And the URL it advertises comes from
//     configuration, never from a Host header a caller chose.
//  3. A dead connection is told to sign in again (401 + invalid_token), not
//     handed a tool error it cannot act on -- that is what sends the person
//     back through SILO's consent screen.
//  4. A bad request inside a tool is a tool error the model can read and fix.
//
// Run: node --test scripts/tests/mcp-server.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createMcpHandler, checkShape, decodeRefusal, TOOLS, SUPPORTED_PROTOCOLS, fitRows, ROW_BUDGET_CHARS } from '../../supabase/functions/mcp/handler.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const BASE = 'https://ref.supabase.co';
const ANON = 'anon-key-value';
const RESOURCE = BASE + '/functions/v1/mcp';

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tok = (claims) => `Bearer ${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url(claims)}.sig`;
const USER = '11111111-1111-4111-8111-111111111111';
const INTEGRATION = tok({ sub: USER, role: 'silo_integration', aal: 'aal1', client_id: 'client-one' });
const REPORT = 'c3000000-0000-4000-a000-000000000004';
const CATALOG = { reports: [{ id: REPORT, title: 'Ads by Platform', parameters: [], query_count: 1 }],
  company_entity_id: 'co', timezone: 'America/Los_Angeles', generated_at: 'now' };

/** A fake PostgREST. `answer(fn, body, headers)` -> [status, json]. Records every call. */
function harness(answer = () => [200, CATALOG], env = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const fn = String(url).replace(BASE + '/rest/v1/rpc/', '');
    const body = JSON.parse(init.body || '{}');
    calls.push({ url: String(url), fn, body, headers: init.headers });
    const [status, data] = answer(fn, body, init.headers);
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };
  const handle = createMcpHandler({ env: { SUPABASE_URL: BASE, SUPABASE_ANON_KEY: ANON, ...env }, fetchImpl });
  return { handle, calls };
}
const post = (body, auth = INTEGRATION, host = 'ref.supabase.co') => new Request(`https://${host}/mcp`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });

// The gate's real refusal shape: a JSON-encoded message, raised as PGRST.
const gateRefusal = (code, message, hint = '') =>
  ({ code: 'PGRST', message: JSON.stringify({ code, message, hint }), details: null, hint: null });

// ── 1. discovery ───────────────────────────────────────────────────────────

test('the metadata document names Supabase\'s OAuth issuer and this resource', async () => {
  const { handle, calls } = harness();
  const res = await handle(new Request('https://ref.supabase.co/mcp/.well-known/oauth-protected-resource'));
  assert.equal(res.status, 200);
  const doc = await res.json();
  assert.equal(doc.resource, RESOURCE);
  assert.deepEqual(doc.authorization_servers, [BASE + '/auth/v1'],
    'the issuer Supabase itself publishes in /.well-known/oauth-authorization-server');
  assert.equal(calls.length, 0, 'discovery reads no data');
});

test('the advertised URL comes from configuration, not from the Host header', async () => {
  const { handle } = harness();
  const res = await handle(new Request('https://evil.example/mcp/.well-known/oauth-protected-resource'));
  const doc = await res.json();
  assert.equal(doc.resource, RESOURCE);
  assert.ok(!JSON.stringify(doc).includes('evil.example'));
  const r401 = await handle(post(rpc('initialize'), null, 'evil.example'));
  assert.ok(!r401.headers.get('WWW-Authenticate').includes('evil.example'),
    'a client must never be told to send its token to a host the caller picked');
});

test('a custom public URL is honoured when configured', async () => {
  const { handle } = harness(undefined, { SILO_MCP_PUBLIC_URL: 'https://mcp.get-silo.com/' });
  const doc = await (await handle(new Request('https://x/mcp/.well-known/oauth-protected-resource'))).json();
  assert.equal(doc.resource, 'https://mcp.get-silo.com');
});

test('on a custom domain the issuer stays on the project, where Supabase Auth keeps it', async () => {
  const cd = 'https://api.get-silo.com';
  const moved = harness(undefined, { SILO_MCP_PUBLIC_URL: cd + '/functions/v1/mcp' });
  const doc = await (await moved.handle(new Request('https://x/mcp/.well-known/oauth-protected-resource'))).json();
  assert.deepEqual(doc.authorization_servers, [BASE + '/auth/v1'],
    'Auth keeps its issuer on the project domain; a client that checks it would stop at discovery');
  assert.equal(doc.resource, cd + '/functions/v1/mcp');
  const pinned = harness(undefined, { SILO_MCP_PUBLIC_URL: cd + '/functions/v1/mcp', SILO_MCP_ISSUER: cd + '/auth/v1/' });
  const doc2 = await (await pinned.handle(new Request('https://x/mcp/.well-known/oauth-protected-resource'))).json();
  assert.deepEqual(doc2.authorization_servers, [cd + '/auth/v1'], 'an explicit issuer wins');
  // Data calls stay on the project URL, which keeps working after activation.
  await moved.handle(post(rpc('initialize')));
  assert.ok(moved.calls.length > 0);
  assert.ok(moved.calls.every((c) => c.url.startsWith(BASE + '/rest/v1/')));
});

test('no token: 401 that points at the metadata, without claiming the token was bad', async () => {
  const { handle, calls } = harness();
  const res = await handle(post(rpc('initialize'), null));
  assert.equal(res.status, 401);
  const h = res.headers.get('WWW-Authenticate');
  assert.equal(h, `Bearer resource_metadata="${RESOURCE}/.well-known/oauth-protected-resource"`);
  assert.equal(calls.length, 0);
  assert.match(res.headers.get('Access-Control-Expose-Headers'), /WWW-Authenticate/,
    'a browser-based client cannot read the header unless it is exposed');
});

// ── 2. who may connect ─────────────────────────────────────────────────────

test('anything that is not a third-party connection is refused before any data call', async () => {
  const cases = {
    'the anon key': tok({ role: 'anon', iss: 'supabase' }),
    'a dead-end token': tok({ sub: USER, role: 'silo_revoked', client_id: 'client-one' }),
    'a first-party SILO session': tok({ sub: USER, role: 'authenticated', aal: 'aal2' }),
    'not a JWT': 'Bearer abc',
    'no subject': tok({ role: 'silo_integration', client_id: 'c' }),
  };
  for (const [label, auth] of Object.entries(cases)) {
    const { handle, calls } = harness();
    const res = await handle(post(rpc('initialize'), auth));
    assert.equal(res.status, 401, label);
    assert.match(res.headers.get('WWW-Authenticate'), /error="invalid_token"/, label);
    assert.equal(calls.length, 0, `${label}: refused without asking the database`);
  }
});

test('a first-party session is refused: it has no grant, so nothing could ever expire or disconnect it', () => {
  const r = checkShape(tok({ sub: USER, role: 'authenticated', aal: 'aal2' }));
  assert.equal(r.ok, false);
  assert.match(r.message, /connector/);
});

// ── 3. initialize is the signature and grant check ─────────────────────────

test('initialize asks the database first, with the caller\'s own token and the public key', async () => {
  const { handle, calls } = harness();
  const res = await handle(post(rpc('initialize', { protocolVersion: '2025-03-26' })));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.protocolVersion, '2025-03-26', 'a supported version is echoed');
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: false } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, 'silo_api_connect', 'the handshake is logged as a connection, not as listing reports');
  assert.equal(calls[0].headers.Authorization, INTEGRATION, 'the caller\'s token, verbatim');
  assert.equal(calls[0].headers.apikey, ANON, 'the PUBLIC key, never the service role');
});

test('before 20261112030000 is applied, initialize falls back to the old probe and records nothing', async () => {
  for (const missing of [
    [404, { code: 'PGRST202', message: 'Could not find the function public.silo_api_connect', details: null, hint: null }],
    [403, gateRefusal('integration_not_allowed', 'This connection cannot use that feature.')],
  ]) {
    const { handle, calls } = harness((fn) => (fn === 'silo_api_connect' ? missing : [200, CATALOG]));
    const res = await handle(post(rpc('initialize', { protocolVersion: '2025-03-26' })));
    assert.equal(res.status, 200, missing[1].code || 'gate');
    assert.deepEqual(calls.map((c) => c.fn), ['silo_api_connect', 'silo_api_list_reports'],
      'connect, then the old probe; no failure row for a function that is not there yet');
  }
});

test('a dead connection at initialize is told to sign in again, and costs no extra request', async () => {
  const { handle, calls } = harness(() => [403, gateRefusal('integration_revoked', 'This connection is no longer authorized.')]);
  const res = await handle(post(rpc('initialize', { protocolVersion: '2025-03-26' })));
  assert.equal(res.status, 401);
  assert.deepEqual(calls.map((c) => c.fn), ['silo_api_connect']);
});

test('an unknown protocol version gets the newest one this server speaks', async () => {
  const { handle } = harness();
  const body = await (await handle(post(rpc('initialize', { protocolVersion: '1999-01-01' })))).json();
  assert.equal(body.result.protocolVersion, SUPPORTED_PROTOCOLS[0]);
});

test('a revoked, idle or expired connection is told to sign in again at connect time', async () => {
  const { handle } = harness(() => [403, gateRefusal('integration_revoked',
    'This connection is no longer authorized.', 'Reconnect the application in SILO to continue.')]);
  const res = await handle(post(rpc('initialize')));
  assert.equal(res.status, 401);
  assert.match(res.headers.get('WWW-Authenticate'), /error="invalid_token"/);
  assert.match(res.headers.get('WWW-Authenticate'), /resource_metadata=/,
    'and told where to sign in, which lands on SILO\'s consent screen');
});

test('a forged or expired token, which only PostgREST can detect, is also a 401', async () => {
  const { handle } = harness(() => [401, { code: 'PGRST301', message: 'JWSError JWSInvalidSignature' }]);
  const res = await handle(post(rpc('initialize')));
  assert.equal(res.status, 401);
});

// ── 4. tools ───────────────────────────────────────────────────────────────

test('the tool list shows what this connection may call, and nothing else', async () => {
  // Scopes are read per list. A client shows the person what the server
  // advertises, so a read-only connection that sees a write tool is told it
  // has a permission it does not (Claude's connector read "Write/delete tools
  // 1" for a grant with no work:write, live on 2026-11-04).
  const withScopes = (scopes) => harness((fn) =>
    fn === 'silo_api_scopes' ? [200, scopes] : [200, CATALOG]);

  const writer = withScopes(['reports:read', 'data:read', 'work:write']);
  const wrote = await (await writer.handle(post(rpc('tools/list')))).json();
  assert.deepEqual(wrote.result.tools.map((t) => t.name), ['list_connections', 'describe_connection', 'query_connection', 'list_reports', 'run_report', 'describe_tables', 'query', 'create_task', 'list_operations', 'how_to_use_silo']);
  assert.deepEqual(writer.calls.map((c) => c.fn), ['silo_api_scopes'],
    'listing reads the connection\'s own scopes and no data');

  // outreach:send is its own permission: the two outreach tools appear with
  // it, and never because a connection may open tasks.
  const sender = withScopes(['reports:read', 'data:read', 'outreach:send']);
  const sent = await (await sender.handle(post(rpc('tools/list')))).json();
  assert.deepEqual(sent.result.tools.map((t) => t.name), ['list_connections', 'describe_connection', 'query_connection', 'list_reports', 'run_report', 'describe_tables', 'query', 'claim_outreach_to_send', 'mark_outreach_sent', 'list_operations', 'how_to_use_silo']);
  assert.ok(!wrote.result.tools.some((t) => /outreach/.test(t.name)), 'work:write does not imply outreach:send');

  // codes:create is its own permission too: the two code tools appear with it
  // alone, and never because a connection may send outreach.
  const coder = withScopes(['reports:read', 'data:read', 'codes:create']);
  const coded = await (await coder.handle(post(rpc('tools/list')))).json();
  assert.deepEqual(coded.result.tools.map((t) => t.name), ['list_connections', 'describe_connection', 'query_connection', 'list_reports', 'run_report', 'describe_tables', 'query', 'affiliate_codes_to_create', 'mark_affiliate_code_created', 'list_operations', 'how_to_use_silo']);
  assert.ok(!sent.result.tools.some((t) => /code/.test(t.name)), 'outreach:send does not imply codes:create');

  // po_status:write is its own permission as well, and the one that CHANGES
  // something that exists: its three tools appear with it alone, and a
  // connection that may draft a delivery is not shown them.
  const stepper = withScopes(['reports:read', 'data:read', 'po_status:write']);
  const stepped = await (await stepper.handle(post(rpc('tools/list')))).json();
  assert.deepEqual(stepped.result.tools.map((t) => t.name), ['list_connections', 'describe_connection', 'query_connection', 'list_reports', 'run_report', 'describe_tables', 'query', 'po_status_options', 'purchase_orders_for_status', 'set_po_status', 'list_operations', 'how_to_use_silo']);
  const receiver = withScopes(['reports:read', 'data:read', 'receiving:write']);
  const received = await (await receiver.handle(post(rpc('tools/list')))).json();
  assert.ok(!received.result.tools.some((t) => t.name === 'set_po_status'),
    'receiving:write does not imply po_status:write');
  assert.ok(!stepped.result.tools.some((t) => t.name === 'record_shipment_receipt'),
    'and po_status:write does not imply receiving:write');

  const reader = withScopes(['reports:read', 'data:read']);
  const read1 = await (await reader.handle(post(rpc('tools/list')))).json();
  assert.ok(!read1.result.tools.some((t) => t.name === 'create_task'),
    'a read-only connection is not shown a tool it would be refused');
  assert.deepEqual(read1.result.tools.map((t) => t.name), ['list_connections', 'describe_connection', 'query_connection', 'list_reports', 'run_report', 'describe_tables', 'query', 'list_operations', 'how_to_use_silo'],
    'and every read tool is still there');

  // Fail closed: an unreadable scope list hides the write tool rather than
  // offering one that cannot be used. A missing tool is a reconnect; an
  // unexplained refusal is a mystery.
  for (const answer of [
    (fn) => fn === 'silo_api_scopes' ? [500, { message: 'boom' }] : [200, CATALOG],
    (fn) => { if (fn === 'silo_api_scopes') throw new Error('network'); return [200, CATALOG]; },
  ]) {
    const broken = harness(answer);
    const out = await (await broken.handle(post(rpc('tools/list')))).json();
    assert.ok(!out.result.tools.some((t) => t.name === 'create_task'),
      'a refusal AND a thrown request must both hide the write tool');
    assert.ok(out.result.tools.length > 1, 'but the reads still list');
  }
});

test('the write tools are exactly create_task and the two outreach tools', async () => {
  const { handle } = harness((fn) =>
    fn === 'silo_api_scopes' ? [200, ['reports:read', 'data:read', 'work:write', 'outreach:send']] : [200, CATALOG]);
  const body = await (await handle(post(rpc('tools/list')))).json();
  // Pinned as a list so another writer cannot arrive unremarked.
  const writers = body.result.tools.filter((t) => t.annotations.readOnlyHint !== true).map((t) => t.name);
  assert.deepEqual(writers, ['create_task', 'claim_outreach_to_send', 'mark_outreach_sent']);
  for (const t of TOOLS) {
    if (['create_task', 'claim_outreach_to_send', 'mark_outreach_sent', 'mark_affiliate_code_created',
      'record_shipment_receipt', 'set_po_status',
      // po_emails_to_send CLAIMS the queued emails it hands over -- it spends a
      // write and the rows do not come back a second time -- so it is a writer,
      // however much it reads like a list.
      'po_emails_to_send', 'mark_po_email_sent',
      // Makes a dashboard of the person's own, and replaces only one it made.
      'save_dashboard'].includes(t.name)) {
      assert.equal(t.annotations.readOnlyHint, false);
      assert.equal(t.annotations.destructiveHint, false, `${t.name} destroys nothing`);
      assert.equal(t.annotations.idempotentHint, true, `${t.name}: a retry returns the first result`);
    } else {
      assert.equal(t.annotations.readOnlyHint, true, t.name);
    }
  }
});

test('list_reports returns the catalog exactly as the database gave it', async () => {
  const { handle, calls } = harness();
  const body = await (await handle(post(rpc('tools/call', { name: 'list_reports', arguments: {} })))).json();
  assert.equal(body.result.isError, false);
  assert.deepEqual(body.result.structuredContent, CATALOG);
  assert.deepEqual(JSON.parse(body.result.content[0].text), CATALOG);
  assert.equal(calls[0].fn, 'silo_api_list_reports');
});

test('list_operations names the tools THIS connection can call and the SILO page for the rest', async () => {
  const OPS = [
    { capability: 'set_po_status', suite: 'Purchasing', label: 'Move a PO', verb: 'save', phrases: ['mark PO 3 sent'], press: 'person', catalog_state: 'card', money: false, page_href: '/v2/po-builder.html', mcp_aliases: ['set_po_status', 'po_status_options', 'purchase_orders_for_status'], safeguards: [] },
    { capability: 'approve_payment_request', suite: 'AP', label: 'Approve a bill', verb: 'approve', phrases: [], press: 'person_only', catalog_state: 'page', money: true, page_href: '/v2/request_manager.html', mcp_aliases: [], safeguards: ['atomic review'] },
  ];
  const { handle, calls } = harness((fn) => fn === 'silo_api_scopes' ? [200, ['reports:read']] : [200, OPS]);
  const body = await (await handle(post(rpc('tools/call', { name: 'list_operations', arguments: {} })))).json();
  assert.equal(body.result.isError, false);
  const ops = body.result.structuredContent.operations;
  assert.deepEqual(ops[0].usable_tools, [], 'no po_status:write, so no PO tool is offered as usable');
  assert.equal(ops[1].open_in_silo, 'https://get-silo.com/v2/request_manager.html');
  assert.equal(ops[1].press, 'person_only');
  assert.deepEqual(ops[1].safeguards, ['atomic review']);
  assert.ok(calls.some((c) => c.fn === 'silo_api_list_operations'));
  const scoped = harness((fn) => fn === 'silo_api_scopes' ? [200, ['po_status:write']] : [200, OPS]);
  const body2 = await (await scoped.handle(post(rpc('tools/call', { name: 'list_operations', arguments: { suite: 'purchasing' } })))).json();
  const only = body2.result.structuredContent.operations;
  assert.equal(only.length, 1, 'suite filter');
  assert.deepEqual(only[0].usable_tools, ['set_po_status', 'po_status_options', 'purchase_orders_for_status']);
});

// ── failures reach the call log (20261112030000) ──────────────────────────
// A failed tool call's own log row is rolled back with it, so the server
// records the failure in a second request. It must never change the answer.

test('a failed tool call is recorded with its tool and code, and the answer is unchanged', async () => {
  const timeout = [500, { code: '57014', message: 'canceling statement due to statement timeout', details: null, hint: null }];
  const answers = {};
  // Recorded; refused with a 500; and the record request itself throwing.
  for (const recordAnswer of [[200, null], [500, { message: 'boom' }], 'throw']) {
    const { handle, calls } = harness((fn) => {
      if (fn !== 'silo_api_record_failure') return timeout;
      if (recordAnswer === 'throw') throw new TypeError('fetch failed');
      return recordAnswer;
    });
    const body = await (await handle(post(rpc('tools/call', { name: 'query', arguments: { sql: 'select 1' } })))).json();
    assert.deepEqual(calls.map((c) => c.fn), ['silo_api_query', 'silo_api_record_failure']);
    assert.deepEqual(calls[1].body, { p_tool: 'silo_api_query', p_error_code: '57014' });
    assert.equal(calls[1].headers.Authorization, INTEGRATION, 'recorded as the caller, never with any other key');
    answers[recordAnswer === 'throw' ? 'throw' : recordAnswer[0]] = body;
  }
  assert.equal(answers[200].result.isError, true);
  assert.deepEqual(answers[500], answers[200], 'a refused record changes nothing the bot sees');
  assert.deepEqual(answers.throw, answers[200], 'nor does a record request that never arrives');
});

test('a failure with no code is recorded by its HTTP status', async () => {
  const { handle, calls } = harness((fn) => (fn === 'silo_api_record_failure' ? [200, null] : [502, {}]));
  await handle(post(rpc('tools/call', { name: 'run_report', arguments: { report_id: REPORT } })));
  assert.deepEqual(calls[1].body, { p_tool: 'silo_api_run_report', p_error_code: 'http_502' });
});

test('a refusal that needs a new sign-in, and the scope read, are not recorded', async () => {
  const dead = harness(() => [403, gateRefusal('integration_revoked', 'This connection is no longer authorized.')]);
  await dead.handle(post(rpc('tools/call', { name: 'query', arguments: { sql: 'select 1' } })));
  assert.deepEqual(dead.calls.map((c) => c.fn), ['silo_api_query'], 'the hook would refuse the record too');

  const scopes = harness(() => [500, { message: 'down' }]);
  await scopes.handle(post(rpc('tools/list')));
  assert.deepEqual(scopes.calls.map((c) => c.fn), ['silo_api_scopes'], 'listing tools is not a tool call');
});

test('a scope refusal IS recorded: it is the bot calling a tool it was not granted', async () => {
  const { handle, calls } = harness((fn) => (fn === 'silo_api_record_failure' ? [200, null]
    : [403, gateRefusal('insufficient_scope', 'This connection is not allowed to do that.')]));
  await handle(post(rpc('tools/call', { name: 'describe_tables', arguments: {} })));
  assert.deepEqual(calls[1].body, { p_tool: 'silo_api_describe_tables', p_error_code: 'insufficient_scope' });
});

test('a successful call costs exactly one request', async () => {
  const { handle, calls } = harness();
  await handle(post(rpc('tools/call', { name: 'list_reports', arguments: {} })));
  assert.equal(calls.length, 1);
});

test('list_reports kind "company" calls the saved-reports search overload, and needs a search', async () => {
  const { handle, calls } = harness(() => [200, { reports: [], total: 0 }]);
  const body = await (await handle(post(rpc('tools/call', {
    name: 'list_reports', arguments: { kind: 'company', search: ' restock ' } })))).json();
  assert.equal(body.result.isError, false);
  assert.equal(calls[0].fn, 'silo_api_list_reports');
  assert.deepEqual(calls[0].body, { p_search: 'restock' });
  for (const args of [{ kind: 'company' }, { kind: 'company', search: ' x ' }]) {
    const { handle: h2, calls: c2 } = harness(() => [200, { reports: [] }]);
    const b2 = await (await h2(post(rpc('tools/call', { name: 'list_reports', arguments: args })))).json();
    assert.equal(b2.result.isError, true, 'a company listing without a real search term was allowed');
    assert.equal(c2.length, 0, 'the database was called without a search term');
  }
  const { handle: h3, calls: c3 } = harness();
  await h3(post(rpc('tools/call', { name: 'list_reports', arguments: { kind: 'silo' } })));
  assert.deepEqual(c3[0].body, {}, 'the built-in catalog is the no-argument overload');
});

test('list_reports refuses a bad kind or search without reaching the database', async () => {
  for (const args of [{ kind: 'all' }, { kind: 'company', search: 5 }, { kind: 'company', search: '' }]) {
    const { handle, calls } = harness();
    const body = await (await handle(post(rpc('tools/call', { name: 'list_reports', arguments: args })))).json();
    assert.equal(body.result.isError, true, JSON.stringify(args));
    assert.equal(calls.length, 0, JSON.stringify(args));
  }
});

test('run_report passes exactly the four arguments the database function takes', async () => {
  const { handle, calls } = harness(() => [200, { rows: [{ a: 1 }], has_more: false }]);
  const params = { date_from: '2026-10-01', platform: 'meta_ads' };
  const body = await (await handle(post(rpc('tools/call', {
    name: 'run_report', arguments: { report_id: REPORT, params, query_index: 1, offset: 1000 } })))).json();
  assert.equal(body.result.isError, false);
  assert.equal(calls[0].fn, 'silo_api_run_report');
  assert.deepEqual(calls[0].body, { p_report_id: REPORT, p_params: params, p_query_index: 1, p_offset: 1000 });
});

test('run_report defaults to the first page of the first result set', async () => {
  const { handle, calls } = harness(() => [200, { rows: [] }]);
  await handle(post(rpc('tools/call', { name: 'run_report', arguments: { report_id: REPORT } })));
  assert.deepEqual(calls[0].body, { p_report_id: REPORT, p_params: {}, p_query_index: 0, p_offset: 0 });
});

test('malformed arguments are a tool error the model can read, and reach no database', async () => {
  const bad = [
    { report_id: 'Daily Sales' },
    { report_id: REPORT, params: ['x'] },
    { report_id: REPORT, params: 'date_from=2026-10-01' },
    { report_id: REPORT, query_index: -1 },
    { report_id: REPORT, offset: 1.5 },
  ];
  for (const args of bad) {
    const { handle, calls } = harness();
    const res = await handle(post(rpc('tools/call', { name: 'run_report', arguments: args })));
    assert.equal(res.status, 200, JSON.stringify(args));
    const body = await res.json();
    assert.equal(body.result.isError, true, JSON.stringify(args));
    assert.equal(calls.length, 0, JSON.stringify(args));
  }
});

test('a database refusal inside a tool is a readable tool error, not a protocol failure', async () => {
  const { handle } = harness(() => [400, { code: 'P0002', message: 'report_not_found: no approved report with that id' }]);
  const res = await handle(post(rpc('tools/call', { name: 'run_report', arguments: { report_id: REPORT } })));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.isError, true);
  assert.equal(body.result.content[0].text, 'no approved report with that id',
    'the database\'s words, without the machine prefix');
});

test('a connection revoked mid-session is a 401 even inside a tool call', async () => {
  const { handle } = harness(() => [403, gateRefusal('integration_revoked', 'This connection is no longer authorized.')]);
  const res = await handle(post(rpc('tools/call', { name: 'list_reports', arguments: {} })));
  assert.equal(res.status, 401);
});

test('an unknown tool is an invalid-params error', async () => {
  const { handle } = harness();
  const body = await (await handle(post(rpc('tools/call', { name: 'drop_tables' })))).json();
  assert.equal(body.error.code, -32602);
});

// ── 5. protocol edges ──────────────────────────────────────────────────────

test('protocol edges: notification, batch, garbage, unknown method, GET', async () => {
  const { handle } = harness();
  const note = await handle(post({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.equal(note.status, 202);
  assert.equal(await note.text(), '');
  assert.equal((await handle(post([rpc('ping')]))).status, 400);
  assert.equal((await (await handle(post('{not json'))).json()).error.code, -32700);
  assert.equal((await (await handle(post(rpc('resources/list')))).json()).error.code, -32601);
  assert.deepEqual((await (await handle(post(rpc('ping')))).json()).result, {});
  const get = await handle(new Request('https://ref.supabase.co/mcp', { headers: { authorization: INTEGRATION } }));
  assert.equal(get.status, 405);
  assert.equal((await handle(new Request('https://ref.supabase.co/mcp', { method: 'OPTIONS' }))).status, 200);
});

test('an internal failure never echoes its own text', async () => {
  const handle = createMcpHandler({
    env: { SUPABASE_URL: BASE, SUPABASE_ANON_KEY: ANON },
    fetchImpl: async () => { throw new Error('connect ECONNREFUSED https://secret.internal/?key=abc'); },
  });
  const orig = console.error; console.error = () => {};
  try {
    const body = await (await handle(post(rpc('tools/call', { name: 'list_reports' })))).json();
    assert.ok(!JSON.stringify(body).includes('secret.internal'));
    assert.equal(body.error.code, -32603);
  } finally { console.error = orig; }
});

test('decodeRefusal reads both the gate\'s JSON shape and a plain prefixed exception', () => {
  assert.deepEqual(decodeRefusal(gateRefusal('integration_revoked', 'No longer authorized.', 'Reconnect.')),
    { code: 'integration_revoked', reauth: true, message: 'No longer authorized. Reconnect.' });
  const plain = decodeRefusal({ code: 'P0002', message: 'report_not_found: no approved report with that id' });
  assert.equal(plain.reauth, false);
  assert.equal(plain.message, 'no approved report with that id');
  assert.equal(decodeRefusal({ code: '23514', message: 'no_active_company: not scoped' }).reauth, true);
  assert.equal(decodeRefusal(null).reauth, false);
});

// ── 5b. the one write ──────────────────────────────────────────────────────

test('create_task passes exactly what the person asked for, and nothing it invented', async () => {
  const { handle, calls } = harness();
  const body = await (await handle(post(rpc('tools/call', {
    name: 'create_task',
    arguments: {
      title: '  Chase the Scheels short-ship  ',
      notes: 'Two cartons missing on PO 4821.',
      assignee_email: 'Sammie@baseballism.com',
      due_date: '2026-11-30',
      priority: 'high',
      idempotency_key: 'chat-91f2',
    },
  })))).json();
  assert.equal(body.result.isError, false);
  assert.equal(calls[0].fn, 'silo_api_create_task');
  assert.deepEqual(calls[0].body, {
    p_title: 'Chase the Scheels short-ship',
    p_notes: 'Two cartons missing on PO 4821.',
    p_assignee_email: 'Sammie@baseballism.com',
    p_due_date: '2026-11-30',
    p_priority: 'high',
    p_idempotency_key: 'chat-91f2',
  }, 'no status, no company, no actor: the database reads those off the grant');
});

test('create_task refuses a shape the database would have to guess at', async () => {
  const { handle, calls } = harness();
  const cases = [
    [{}, /title must say/],
    [{ title: '   ' }, /title must say/],
    [{ title: 'x'.repeat(201) }, /under 200 characters/],
    [{ title: 'ok', notes: 12 }, /notes must be text/],
    [{ title: 'ok', assignee_email: 'sammie' }, /email address/],
    [{ title: 'ok', due_date: '30/11/2026' }, /2026-11-30/],
    [{ title: 'ok', launch_id: 'not-a-uuid' }, /launch id/],
    [{ title: 'ok', priority: 'urgent' }, /low, normal or high/],
    [{ title: 'ok', idempotency_key: 'k'.repeat(101) }, /up to 100 characters/],
  ];
  for (const [args, expected] of cases) {
    const body = await (await handle(post(rpc('tools/call', { name: 'create_task', arguments: args })))).json();
    assert.equal(body.result.isError, true, JSON.stringify(args));
    assert.match(body.result.content[0].text, expected);
  }
  assert.equal(calls.length, 0, 'a refused shape never reaches the database');
});

test('the outreach tools pass only what the bot was handed, and refuse anything else', async () => {
  const D = '11111111-2222-4333-8444-555555555555';
  const { handle, calls } = harness();
  let body = await (await handle(post(rpc('tools/call', {
    name: 'claim_outreach_to_send', arguments: { limit: 5, idempotency_key: ' run-7 ' } })))).json();
  assert.equal(body.result.isError, false);
  assert.equal(calls[0].fn, 'silo_api_claim_outreach');
  assert.deepEqual(calls[0].body, { p_limit: 5, p_idempotency_key: 'run-7' },
    'no company, no recipients, no message text: the database decides what is approved');
  body = await (await handle(post(rpc('tools/call', {
    name: 'mark_outreach_sent', arguments: { draft_id: D, evidence: ' gmail:18c2f0a9 ' } })))).json();
  assert.equal(body.result.isError, false);
  assert.equal(calls[1].fn, 'silo_api_mark_outreach_sent');
  assert.deepEqual(calls[1].body, { p_draft_id: D, p_evidence: 'gmail:18c2f0a9' });

  const before = calls.length;
  const cases = [
    ['claim_outreach_to_send', { limit: 0 }, /1 to 25/],
    ['claim_outreach_to_send', { limit: 26 }, /1 to 25/],
    ['claim_outreach_to_send', { limit: 2.5 }, /1 to 25/],
    ['claim_outreach_to_send', { program_id: 'nope' }, /program id/],
    ['claim_outreach_to_send', { idempotency_key: 'k'.repeat(101) }, /up to 100 characters/],
    ['mark_outreach_sent', { evidence: 'x' }, /draft_id/],
    ['mark_outreach_sent', { draft_id: D }, /sent message id/],
    ['mark_outreach_sent', { draft_id: D, evidence: '   ' }, /sent message id/],
    ['mark_outreach_sent', { draft_id: D, evidence: 'e'.repeat(501) }, /under 500/],
  ];
  for (const [name, args, expected] of cases) {
    const out = await (await handle(post(rpc('tools/call', { name, arguments: args })))).json();
    assert.equal(out.result.isError, true, `${name} ${JSON.stringify(args)}`);
    assert.match(out.result.content[0].text, expected);
  }
  assert.equal(calls.length, before, 'a refused shape never reaches the database');
});

test('the code tools pass an id, a Shopify discount id and the store, and refuse anything else', async () => {
  const C = '11111111-2222-4333-8444-666666666666';
  const { handle, calls } = harness();
  let body = await (await handle(post(rpc('tools/call', { name: 'affiliate_codes_to_create', arguments: { limit: 10 } })))).json();
  assert.equal(body.result.isError, false);
  assert.equal(calls[0].fn, 'silo_api_codes_to_create');
  assert.deepEqual(calls[0].body, { p_limit: 10 });
  body = await (await handle(post(rpc('tools/call', { name: 'mark_affiliate_code_created',
    arguments: { code_id: C, shopify_discount_id: ' gid://shopify/DiscountCodeNode/1631384698950 ' } })))).json();
  assert.equal(body.result.isError, false);
  assert.equal(calls[1].fn, 'silo_api_mark_code_created');
  // No store named: null, which the database accepts only for a program with
  // exactly one store (20261204010000).
  assert.deepEqual(calls[1].body, { p_code_id: C, p_shopify_discount_id: 'gid://shopify/DiscountCodeNode/1631384698950', p_shop_domain: null });
  body = await (await handle(post(rpc('tools/call', { name: 'mark_affiliate_code_created',
    arguments: { code_id: C, shopify_discount_id: '1631384698950', shop_domain: ' Retail.myshopify.com ' } })))).json();
  assert.equal(body.result.isError, false);
  assert.deepEqual(calls[2].body, { p_code_id: C, p_shopify_discount_id: '1631384698950', p_shop_domain: 'retail.myshopify.com' }, 'the store, folded');
  const before = calls.length;
  for (const [name, args, expected] of [
    ['affiliate_codes_to_create', { limit: 0 }, /1 to 50/],
    ['affiliate_codes_to_create', { limit: 51 }, /1 to 50/],
    ['mark_affiliate_code_created', { shopify_discount_id: '1' }, /code_id/],
    ['mark_affiliate_code_created', { code_id: C }, /Shopify discount id/],
    ['mark_affiliate_code_created', { code_id: C, shopify_discount_id: 'gid://shopify/PriceRule/1' }, /Shopify discount id/],
    ['mark_affiliate_code_created', { code_id: C, shopify_discount_id: '1', shop_domain: 'https://brand.myshopify.com/admin' }, /one of the stores/],
  ]) {
    const out = await (await handle(post(rpc('tools/call', { name, arguments: args })))).json();
    assert.equal(out.result.isError, true, `${name} ${JSON.stringify(args)}`);
    assert.match(out.result.content[0].text, expected);
  }
  assert.equal(calls.length, before, 'a refused shape never reaches the database');
});

test('the outreach tools tell the bot that it sends, from the person\'s mailbox, and SILO does not', () => {
  const src = read('supabase/functions/mcp/handler.mjs');
  assert.match(src, /SILO itself sends nothing/);
  const claim = TOOLS.find((t) => t.name === 'claim_outreach_to_send');
  assert.match(claim.description, /ALREADY APPROVED/);
  assert.match(claim.description, /own mailbox/);
  assert.match(claim.description, /no extra recipients, no BCC/);
  assert.match(claim.description, /REUSE IT if you retry/);
  const mark = TOOLS.find((t) => t.name === 'mark_outreach_sent');
  assert.match(mark.description, /Only for a message you actually sent/);
});

test('create_task is declared in the instructions as the only thing that changes anything', () => {
  const src = read('supabase/functions/mcp/handler.mjs');
  const rules = read('supabase/functions/mcp/guide.mjs');
  assert.match(src, /only where they granted work:write/);
  assert.ok(!/This connection only reads\./.test(rules),
    'the old "only reads" line is false once a write tool exists');
  assert.match(rules, /create_task/);
  // Blake, 2026-11-04: a bot asked for "an open AR report, tasked to Brett"
  // should recognise that SILO already answers it and deliver the report. The
  // database hands matching reports back with the task; the model has to be
  // told to use them.
  assert.match(rules, /A task is not an answer/);
  const notes = rules.match(/create_task:[\s\S]*?',\n/)[0];
  assert.match(notes, /already reports/, 'the tool note says to check for a report first');
  // Blake, 2026-11-04 23:33: "if the create task flow found the answer, why
  // create the task instead of just give [it to] the creator". So the tool's
  // own description has to tell the model that nothing was created and what
  // to do instead, or it will read created false as a failure and retry.
  assert.match(src, /creates NOTHING/, 'the description says a strong match creates nothing');
  assert.match(src, /confirm true/, 'and how to open the task anyway');
  assert.match(notes, /created false/, 'the tool note says what created false means');
});

test('confirm is a boolean the server checks and passes on, and is never sent by default', async () => {
  const { handle, calls } = harness(() => [200, { created: true, task_id: 'cafe' }]);

  let body = await (await handle(post(rpc('tools/call',
    { name: 'create_task', arguments: { title: 'Do a thing' } })))).json();
  assert.equal(body.result.isError, false, JSON.stringify(body));
  assert.ok(!('p_confirm' in calls[0].body), 'a first attempt never confirms');

  await handle(post(rpc('tools/call',
    { name: 'create_task', arguments: { title: 'Do a thing', confirm: true } })));
  assert.equal(calls[1].body.p_confirm, true, 'an explicit confirm is passed on');

  body = await (await handle(post(rpc('tools/call',
    { name: 'create_task', arguments: { title: 'Do a thing', confirm: 'yes' } })))).json();
  assert.equal(body.result.isError, true, 'a non-boolean confirm is refused');
  assert.equal(calls.length, 2, 'and never reaches the database');
});

// ── 6. the server holds no authority of its own ────────────────────────────

test('the function never reaches for the database service role; live access adds only a scoped resolver RPC', () => {
  for (const f of ['handler.mjs', 'index.ts']) {
    const src = read(`supabase/functions/mcp/${f}`);
    assert.ok(!/SERVICE_ROLE|service_role|serviceRole/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')),
      `${f} must not use the service role`);
    assert.ok(!/createClient\(/.test(src), `${f} builds no Supabase client`);
  }
  const src = read('supabase/functions/mcp/handler.mjs');
  const rpcs = [...src.matchAll(/(?:callRpc|rawRpc)\(authorization, '([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(rpcs)].sort(),
    ['silo_api_claim_outreach', 'silo_api_codes_to_create', 'silo_api_connect', 'silo_api_create_task', 'silo_api_describe_tables', 'silo_api_kept_queries', 'silo_api_list_operations', 'silo_api_list_reports',
     'silo_api_mark_code_created', 'silo_api_mark_outreach_sent', 'silo_api_mark_po_email_sent',
     'silo_api_po_emails_to_send', 'silo_api_po_lines_for_receiving',
     'silo_api_po_status_options', 'silo_api_pos_awaiting_receipt', 'silo_api_pos_for_status',
     'silo_api_query', 'silo_api_record_failure', 'silo_api_record_shipment_receipt',
     'silo_api_run_report', 'silo_api_save_dashboard', 'silo_api_scopes', 'silo_api_set_po_status', 'silo_api_windsor_connections']);
  // Every PostgREST request goes through rawRpc, so that pin is the whole list.
  assert.equal([...src.matchAll(/fetchImpl\(base \+ '\/rest\/v1\/rpc\/'/g)].length, 1);
});

test('the claims reader is the shared gate, byte for byte', () => {
  assert.equal(read('supabase/functions/mcp/integration-gate.mjs'), read('scripts/lib/integration-gate.mjs'),
    're-copy scripts/lib/integration-gate.mjs into mcp/');
});

test('it deploys public: a client\'s first request carries no token, by design', () => {
  const list = /NO_JWT_FUNCTIONS="([^"]*)"/.exec(read('.github/workflows/deploy-edge-function.yml'))[1].split(/\s+/);
  assert.ok(list.includes('mcp'));
});

test('the database allows exactly the two paths this server calls', () => {
  const mig = read('supabase/migrations/20261030050000_developer_api_report_catalog.sql');
  assert.match(mig, /in \(\s*'\/rpc\/silo_api_run_report',\s*'\/rpc\/silo_api_list_reports'\)/);
});

test('index.ts parses and wires only configuration and fetch', () => {
  const idx = read('supabase/functions/mcp/index.ts');
  assert.doesNotThrow(() => stripTypeScriptTypes(idx, { mode: 'strip' }));
  assert.match(idx, /createMcpHandler\(\{/);
  assert.match(idx, /SUPABASE_ANON_KEY: Deno\.env\.get\('SUPABASE_ANON_KEY'\)/);
  assert.match(idx, /fetchImpl: fetch/);
});

// ── 7. SILO's mark, not the host's ─────────────────────────────────────────

test('initialize announces SILO\'s icon, as a URL and inline', async () => {
  const { handle } = harness();
  const body = await (await handle(post(rpc('initialize')))).json();
  const icons = body.result.serverInfo.icons;
  assert.equal(icons.length, 2);
  assert.equal(icons[0].src, RESOURCE + '/icon.png', 'a URL under this resource, not the Host header');
  assert.match(icons[1].src, /^data:image\/png;base64,iVBORw0KGgo/, 'an inline PNG');
  for (const i of icons) { assert.equal(i.mimeType, 'image/png'); assert.deepEqual(i.sizes, ['256x256']); }
  assert.equal(body.result.serverInfo.title, 'SILO');
});

test('the discovery document carries the logo too', async () => {
  const { handle } = harness();
  const doc = await (await handle(new Request('https://ref.supabase.co/mcp/.well-known/oauth-protected-resource'))).json();
  assert.equal(doc.logo_uri, RESOURCE + '/icon.png');
});

test('the icon is served publicly as a real 256x256 PNG', async () => {
  const { handle, calls } = harness();
  const res = await handle(new Request('https://ref.supabase.co/mcp/icon.png'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/png');
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(1, 4).toString(), 'PNG');
  assert.equal(buf.readUInt32BE(16), 256);
  assert.equal(buf.readUInt32BE(20), 256);
  assert.equal(calls.length, 0, 'no token and no data read');
  assert.equal((await handle(new Request('https://ref.supabase.co/mcp/icon.png', { method: 'POST' }))).status, 405);
});

// ── data:read: describe_tables and query (20261030110000) ─────────────────

test('describe_tables passes only the arguments given, and checks them first', async () => {
  const { handle, calls } = harness(() => [200, { tables: [] }]);
  await handle(post(rpc('tools/call', { name: 'describe_tables', arguments: {} })));
  await handle(post(rpc('tools/call', { name: 'describe_tables', arguments: { tables: [' launch_tasks ', 'po_lines'] } })));
  await handle(post(rpc('tools/call', { name: 'describe_tables', arguments: { search: ' launch ' } })));
  await handle(post(rpc('tools/call', { name: 'describe_tables', arguments: { notes: true } })));
  assert.deepEqual(calls.map((c) => [c.fn, c.body]), [
    ['silo_api_describe_tables', {}],
    ['silo_api_describe_tables', { p_tables: ['launch_tasks', 'po_lines'] }],
    ['silo_api_describe_tables', { p_search: 'launch' }],
    ['silo_api_describe_tables', { p_notes: true }],
  ]);
  for (const args of [{ tables: [] }, { tables: Array(11).fill('t') }, { tables: [5] }, { search: 'x' }, { notes: 'yes' }]) {
    const h = harness();
    const b = await (await h.handle(post(rpc('tools/call', { name: 'describe_tables', arguments: args })))).json();
    assert.equal(b.result.isError, true, JSON.stringify(args));
    assert.equal(h.calls.length, 0, JSON.stringify(args));
  }
});

test('query sends the SQL and offset to silo_api_query, and refuses an empty one locally', async () => {
  const page = { offset: 0, page_size: 1000, row_count: 1, has_more: false, rows: [{ n: 1 }] };
  const { handle, calls } = harness(() => [200, page]);
  const body = await (await handle(post(rpc('tools/call', { name: 'query', arguments: { sql: ' select 1 as n ', offset: 0 } })))).json();
  assert.equal(body.result.isError, false);
  assert.deepEqual(calls[0], { ...calls[0], fn: 'silo_api_query', body: { p_sql: 'select 1 as n', p_offset: 0 } });
  assert.equal(body.result.structuredContent.next_offset, null);
  for (const args of [{ sql: '' }, { sql: 5 }, { sql: 'select 1', offset: -1 }]) {
    const h = harness();
    const b = await (await h.handle(post(rpc('tools/call', { name: 'query', arguments: args })))).json();
    assert.equal(b.result.isError, true, JSON.stringify(args));
    assert.equal(h.calls.length, 0);
  }
});

test('a database refusal of a query reaches the model as a readable tool error', async () => {
  const { handle } = harness(() => [400, { code: 'P0001', message: 'query_not_allowed: plaid_accounts is not available to connections; describe_tables lists what is' }]);
  const body = await (await handle(post(rpc('tools/call', { name: 'query', arguments: { sql: 'select * from plaid_accounts' } })))).json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /plaid_accounts is not available/);
});

test('a connection approved before data:read is told to reconnect, not sent round an OAuth loop', async () => {
  const { handle } = harness(() => [403, gateRefusal('insufficient_scope', 'This connection is not allowed to do that.', 'Reconnect the application in SILO and approve the access it needs.')]);
  for (const call of [{ name: 'query', arguments: { sql: 'select 1' } }, { name: 'describe_tables', arguments: {} }]) {
    const res = await handle(post(rpc('tools/call', call)));
    assert.equal(res.status, 200, 'a scope refusal must not be a 401');
    const body = await res.json();
    assert.equal(body.result.isError, true);
    assert.match(body.result.content[0].text, /approved before SILO allowed data queries/);
  }
});

test('a page too large for the AI app is cut, never skipped, and says where to resume', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ i, pad: 'x'.repeat(100) }));
  const { handle } = harness(() => [200, { offset: 2000, page_size: 1000, row_count: 1000, has_more: true, rows }]);
  const body = await (await handle(post(rpc('tools/call', { name: 'query', arguments: { sql: 'select 1', offset: 2000 } })))).json();
  const out = body.result.structuredContent;
  assert.ok(body.result.content[0].text.length <= ROW_BUDGET_CHARS, 'still over the budget');
  assert.ok(out.rows.length > 0 && out.rows.length < 1000);
  assert.equal(out.rows[0].i, 0, 'the page starts where it was asked to');
  assert.equal(out.row_count, out.rows.length);
  assert.equal(out.has_more, true);
  assert.equal(out.next_offset, 2000 + out.rows.length);
  assert.match(out.truncated, /offset \d+/);
});

test('run_report pages are cut the same way, and a small page is left alone', () => {
  const small = { offset: 0, page_size: 1000, row_count: 2, has_more: false, rows: [{ a: 1 }, { a: 2 }] };
  assert.deepEqual(fitRows(small), { ...small, next_offset: null });
  const full = { offset: 1000, page_size: 1000, row_count: 1000, has_more: true, rows: Array(1000).fill({ a: 1 }) };
  assert.equal(fitRows(full).next_offset, 2000, 'an uncut full page resumes at the next page');
  const one = { offset: 0, has_more: false, rows: [{ huge: 'y'.repeat(50000) }] };
  assert.equal(fitRows(one).rows.length, 1, 'a single huge row still moves the caller on');
  assert.equal(fitRows(one).next_offset, 1);
  assert.equal(fitRows({ reports: [] }).reports.length, 0, 'not a page of rows: untouched');
});


// ── 7. receiving:write: drafting a delivery (20261117220000) ───────────────

const PO = 'd0000000-0000-4000-a000-000000000001';
const LINE = 'd0000000-0000-4000-a000-000000000002';
const DRAFT_OK = { draft_id: 'd0000000-0000-4000-a000-000000000003', state: 'pending' };
const recvScopes = (fn, body) => fn === 'silo_api_scopes'
  ? [200, ['reports:read', 'data:read', 'receiving:write']]
  : [200, fn === 'silo_api_record_shipment_receipt' ? DRAFT_OK : CATALOG];
const callRecv = async (handle, args, name = 'record_shipment_receipt') =>
  (await (await handle(post(rpc('tools/call', { name, arguments: args })))).json());

test('the receiving tools appear only with receiving:write, and the draft tool is the only writer among them', async () => {
  const withScope = harness(recvScopes);
  const listed = (await (await withScope.handle(post(rpc('tools/list')))).json()).result.tools.map((t) => t.name);
  for (const n of ['pos_awaiting_receipt', 'po_lines_for_receiving', 'record_shipment_receipt']) {
    assert.ok(listed.includes(n), `${n} is listed for a connection that was granted the scope`);
  }
  const without = harness((fn) => fn === 'silo_api_scopes' ? [200, ['reports:read', 'data:read']] : [200, CATALOG]);
  const plain = (await (await without.handle(post(rpc('tools/list')))).json()).result.tools.map((t) => t.name);
  for (const n of ['pos_awaiting_receipt', 'po_lines_for_receiving', 'record_shipment_receipt']) {
    assert.ok(!plain.includes(n), `${n} is not advertised to a connection without the scope`);
  }
  const t = TOOLS.find((x) => x.name === 'record_shipment_receipt');
  assert.equal(t.annotations.readOnlyHint, false);
  assert.equal(t.annotations.idempotentHint, true);
  assert.ok(/draft/i.test(t.description) && /confirm/i.test(t.description),
    'the description says a person confirms it, because that is the whole design');
  for (const n of ['pos_awaiting_receipt', 'po_lines_for_receiving']) {
    assert.equal(TOOLS.find((x) => x.name === n).annotations.readOnlyHint, true);
  }
});

test('a drafted receipt is passed to the database as the person\'s own call, with the lines rebuilt', async () => {
  const { handle, calls } = harness(recvScopes);
  const body = await callRecv(handle, {
    po_header_id: PO,
    lines: [{ po_line_id: LINE, qty: 180, source_text: 'BB-YS-Hoodie', notes: 'carton 3' }],
    idempotency_key: 'slack-1700000000',
    shipment_status: 'Delivered',
    qty_basis: 'expected',
    received_date: '2026-11-16',
    container_ref: 'KCMTAR-38/39/42',
    set_po_status: 'Received',
    source_label: 'Slack #receiving',
    source_url: 'https://example.slack.com/archives/C1/p1700000000',
  });
  assert.equal(body.result.isError, false);
  assert.deepEqual(body.result.structuredContent, DRAFT_OK);
  const call = calls.find((c) => c.fn === 'silo_api_record_shipment_receipt');
  assert.ok(call, 'it reaches the database RPC');
  assert.equal(call.headers.Authorization, INTEGRATION, 'with the caller\'s own token, never a service role');
  assert.equal(call.body.p_po_header_id, PO);
  assert.equal(call.body.p_idempotency_key, 'slack-1700000000');
  assert.equal(call.body.p_set_po_status, 'Received');
  assert.equal(call.body.p_source_url, 'https://example.slack.com/archives/C1/p1700000000');
  // Each line is rebuilt field by field, so nothing a model invents is forwarded.
  assert.deepEqual(call.body.p_lines, [{ po_line_id: LINE, qty: 180, source_text: 'BB-YS-Hoodie', notes: 'carton 3' }]);
});

test('a receipt the model got wrong is a tool error, and never reaches the database', async () => {
  const bad = [
    [{ lines: [{ po_line_id: LINE }], idempotency_key: 'k' }, 'no PO'],
    [{ po_header_id: 'PO-1', lines: [{ po_line_id: LINE }], idempotency_key: 'k' }, 'a PO name instead of an id'],
    [{ po_header_id: PO, lines: [], idempotency_key: 'k' }, 'no lines'],
    [{ po_header_id: PO, lines: [{ po_line_id: 'BB-YS-Hoodie' }], idempotency_key: 'k' }, 'a SKU instead of a line id'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: 0 }], idempotency_key: 'k' }, 'a zero quantity'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: '180' }], idempotency_key: 'k' }, 'a quantity as text'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: 1 }] }, 'no idempotency key'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: 1 }], idempotency_key: 'k', shipment_status: 'Arrived' }, 'an invented shipment status'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: 1 }], idempotency_key: 'k', set_po_status: 'Closed' }, 'a PO status that is not a receipt\'s to set'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: 1 }], idempotency_key: 'k', qty_basis: 'guessed' }, 'an invented quantity basis'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: 1 }], idempotency_key: 'k', received_date: '11/16/2026' }, 'a date in another format'],
    [{ po_header_id: PO, lines: [{ po_line_id: LINE, qty: 1 }], idempotency_key: 'k', source_url: 'http://example.com/x' }, 'a link that is not https'],
  ];
  for (const [args, why] of bad) {
    const { handle, calls } = harness(recvScopes);
    const body = await callRecv(handle, args);
    assert.equal(body.result.isError, true, why);
    assert.equal(calls.filter((c) => c.fn === 'silo_api_record_shipment_receipt').length, 0, `${why}: never reaches the database`);
  }
});

test('the read side forwards a PO id and a search, and refuses anything else', async () => {
  const { handle, calls } = harness(recvScopes);
  const lines = await callRecv(handle, { po_header_id: PO }, 'po_lines_for_receiving');
  assert.equal(lines.result.isError, false);
  assert.equal(calls.at(-1).body.p_po_header_id, PO);
  const list = await callRecv(handle, { search: 'Factory', limit: 10 }, 'pos_awaiting_receipt');
  assert.equal(list.result.isError, false);
  assert.equal(calls.at(-1).body.p_search, 'Factory');
  assert.equal(calls.at(-1).body.p_limit, 10);
  const bad = await callRecv(handle, { po_header_id: 'PO-1' }, 'po_lines_for_receiving');
  assert.equal(bad.result.isError, true);
  const badLimit = await callRecv(handle, { limit: 0 }, 'pos_awaiting_receipt');
  assert.equal(badLimit.result.isError, true);
});

// ── 7b. po_status:write: moving a PO's step (20261125234500) ───────────────

const STEP_OK = { applied: true, changed: true, po_name: 'Incotexco-900',
  old_status: 'Draft', new_status: 'Sent to Factory' };
const stepScopes = (fn) => fn === 'silo_api_scopes'
  ? [200, ['reports:read', 'data:read', 'po_status:write']]
  : [200, fn === 'silo_api_set_po_status' ? STEP_OK : CATALOG];
const callStep = async (handle, args, name = 'set_po_status') =>
  (await (await handle(post(rpc('tools/call', { name, arguments: args })))).json());

test('set_po_status says plainly that it applies, and is the only writer of the three', async () => {
  const t = TOOLS.find((x) => x.name === 'set_po_status');
  assert.equal(t.annotations.readOnlyHint, false);
  assert.equal(t.annotations.idempotentHint, true);
  assert.match(t.description, /APPLIED IMMEDIATELY/,
    'a tool with no confirmation behind it must say so where the model reads it');
  assert.ok(/record_shipment_receipt/.test(t.description),
    'and point arrivals at the receipt tool instead');
  for (const n of ['po_status_options', 'purchase_orders_for_status']) {
    assert.equal(TOOLS.find((x) => x.name === n).annotations.readOnlyHint, true);
  }
});

test('a step change reaches the database as the person\'s own call, with nothing invented forwarded', async () => {
  const { handle, calls } = harness(stepScopes);
  const body = await callStep(handle, {
    po_header_id: PO,
    status: 'Sent to Factory',
    idempotency_key: 'mail-1700000000',
    reason: 'Factory confirmed the order',
    source_label: 'Factory email',
    source_url: 'https://example.mail.com/t/9',
    nonsense: 'ignored by the schema',
  });
  assert.equal(body.result.isError, false);
  assert.deepEqual(body.result.structuredContent, STEP_OK);
  const call = calls.find((c) => c.fn === 'silo_api_set_po_status');
  assert.ok(call, 'it reaches the database RPC');
  assert.equal(call.headers.Authorization, INTEGRATION, 'with the caller\'s own token, never a service role');
  assert.deepEqual(call.body, {
    p_po_header_id: PO, p_status: 'Sent to Factory', p_idempotency_key: 'mail-1700000000',
    p_reason: 'Factory confirmed the order', p_source_label: 'Factory email',
    p_source_url: 'https://example.mail.com/t/9',
  });
});

test('a step change the model got wrong is a tool error, and never reaches the database', async () => {
  const bad = [
    [{ status: 'Sent to Factory', idempotency_key: 'k' }, 'no PO'],
    [{ po_header_id: 'Incotexco-900', status: 'Sent to Factory', idempotency_key: 'k' }, 'a PO name instead of an id'],
    [{ po_header_id: PO, idempotency_key: 'k' }, 'no step'],
    [{ po_header_id: PO, status: '   ', idempotency_key: 'k' }, 'a blank step'],
    [{ po_header_id: PO, status: 'Sent to Factory' }, 'no idempotency key'],
    [{ po_header_id: PO, status: 'Sent to Factory', idempotency_key: 'k', source_url: 'http://example.com/x' }, 'a link that is not https'],
  ];
  for (const [args, why] of bad) {
    const { handle, calls } = harness(stepScopes);
    const body = await callStep(handle, args);
    assert.equal(body.result.isError, true, why);
    assert.equal(calls.filter((c) => c.fn === 'silo_api_set_po_status').length, 0, `${why}: never reaches the database`);
  }
  // The step NAMES are company data, so the server forwards an unknown one and
  // lets the database say which steps this company has -- it cannot know.
  const { handle, calls } = harness((fn) => fn === 'silo_api_scopes'
    ? [200, ['reports:read', 'data:read', 'po_status:write']]
    : fn === 'silo_api_set_po_status'
      ? [400, { code: 'P0001', message: 'unknown_status: "At the moon" is not one of this company\'s purchase-order steps.' }]
      : [200, CATALOG]);
  const body = await callStep(handle, { po_header_id: PO, status: 'At the moon', idempotency_key: 'k' });
  assert.equal(body.result.isError, true);
  assert.equal(calls.filter((c) => c.fn === 'silo_api_set_po_status').length, 1,
    'the allowed steps are not knowable in the server, so the database decides');
  assert.match(body.result.content[0].text, /not one of this company's purchase-order steps/);
});

test('the step read side forwards a search and a limit, and refuses anything else', async () => {
  const { handle, calls } = harness(stepScopes);
  const opts = await callStep(handle, {}, 'po_status_options');
  assert.equal(opts.result.isError, false);
  assert.equal(calls.at(-1).fn, 'silo_api_po_status_options');
  const list = await callStep(handle, { search: 'Incotexco', limit: 10 }, 'purchase_orders_for_status');
  assert.equal(list.result.isError, false);
  assert.equal(calls.at(-1).fn, 'silo_api_pos_for_status');
  assert.equal(calls.at(-1).body.p_search, 'Incotexco');
  assert.equal(calls.at(-1).body.p_limit, 10);
  const badLimit = await callStep(handle, { limit: 500 }, 'purchase_orders_for_status');
  assert.equal(badLimit.result.isError, true);
});

test('a database refusal of a receipt is a tool error the model can act on, not a dead connection', async () => {
  const { handle } = harness((fn) => fn === 'silo_api_scopes'
    ? [200, ['reports:read', 'data:read', 'receiving:write']]
    : fn === 'silo_api_record_shipment_receipt'
      ? [400, { code: 'P0001', message: 'unknown_po_line: 1 of 2 lines are not lines of this purchase order' }]
      : [200, CATALOG]);
  const body = await callRecv(handle, {
    po_header_id: PO, lines: [{ po_line_id: LINE, qty: 1 }], idempotency_key: 'k',
  });
  assert.equal(body.result.isError, true);
  // decodeRefusal strips the error's own code prefix, so the model gets the sentence.
  assert.match(body.result.content[0].text, /are not lines of this purchase order/);
});

// ── the PO email handoff carries the PDF itself (2026-12-03) ──────────────
// A link is no use to an application whose sandbox cannot reach SILO's host,
// which is how a real send failed on 2026-12-02: the model could not download
// the PO, so the email went out without it. The bytes now come back with the
// email, fetched here where the network is ours, and the link stays as a
// fallback. Bounded twice, because these bytes travel through a context.

const PDF = (n) => {
  const b = new Uint8Array(n);
  b.set(new TextEncoder().encode('%PDF-1.7\n'), 0);
  for (let i = 9; i < n; i += 1) b[i] = 65 + (i % 26);
  return b;
};
/** A claim of `n` emails, each with a PDF of `size` bytes behind its link. */
function poEmailHarness({ n = 1, size = 2048, pdf = null, status = 200, type = 'application/pdf', throwOn = null, declareLength = true } = {}) {
  const claimed = [];
  for (let i = 0; i < n; i += 1) {
    claimed.push({
      draft_id: `d${i}`, po_header_id: `p${i}`, to: `ana${i}@factory.test`,
      cc: ['chris@example.test', 'jay@example.test'],
      subject: `A-11${i}`, body: 'body text',
      attachment: { filename: `A-11${i}.pdf`, media_type: 'application/pdf', url_path: `/functions/v1/po-document?t=tok${i}` },
    });
  }
  const docFetches = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes('/functions/v1/po-document')) {
      docFetches.push({ url: u, headers: init && init.headers });
      if (throwOn && u.includes(throwOn)) throw new TypeError('fetch failed');
      const bytes = pdf || PDF(size);
      return new Response(status === 200 ? bytes : 'no', {
        status,
        headers: { 'content-type': type, ...(declareLength ? { 'content-length': String(bytes.length) } : {}) },
      });
    }
    return new Response(JSON.stringify({ claimed, skipped: [], replayed: false, via: 'an application' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const handle = createMcpHandler({ env: { SUPABASE_URL: BASE, SUPABASE_ANON_KEY: ANON }, fetchImpl });
  return { handle, docFetches };
}
const claim = async (handle, args = {}) => (await (await handle(post(rpc('tools/call',
  { name: 'po_emails_to_send', arguments: args })))).json()).result;

test('a claimed PO email comes back with the PDF inline, and with its link', async () => {
  const bytes = PDF(2048);
  const { handle, docFetches } = poEmailHarness({ pdf: bytes });
  const r = await claim(handle, { limit: 1, idempotency_key: 'k' });
  assert.equal(r.isError, false);
  const att = r.structuredContent.claimed[0].attachment;
  assert.equal(att.url, BASE + '/functions/v1/po-document?t=tok0', 'the link is absolute');
  assert.equal(att.url_path, undefined, 'and the path it was built from is gone');
  assert.equal(att.byte_length, bytes.length);
  assert.deepEqual(new Uint8Array(Buffer.from(att.content_base64, 'base64')), bytes,
    'the bytes a model attaches are the bytes SILO rendered');
  assert.equal(docFetches.length, 1, 'fetched once, from the claim\'s own link');
  assert.equal(docFetches[0].headers.accept, 'application/pdf');
  assert.equal(att.inline_error, undefined);
  assert.deepEqual(r.structuredContent.claimed[0].cc, ['chris@example.test', 'jay@example.test'],
    'the cc list a person set is handed over with the email');
});

test('inline_pdf false asks SILO for nothing, and still hands over the email', async () => {
  const { handle, docFetches } = poEmailHarness();
  const r = await claim(handle, { inline_pdf: false });
  const att = r.structuredContent.claimed[0].attachment;
  assert.equal(att.content_base64, undefined);
  assert.equal(att.url, BASE + '/functions/v1/po-document?t=tok0', 'the link is still there');
  assert.equal(docFetches.length, 0, 'nothing was downloaded');
  const bad = await claim(poEmailHarness().handle, { inline_pdf: 'yes' });
  assert.equal(bad.isError, true, 'a non-boolean is a tool error the model can fix');
});

test('a PDF that cannot be carried is reported, and the email is handed over anyway', async () => {
  for (const [label, opts] of [
    ['too big', { size: 500_000 }],
    ['too big, and it did not say so', { size: 500_000, declareLength: false }],
    ['refused', { status: 503 }],
    ['not a PDF', { type: 'text/html' }],
    ['never arrived', { throwOn: 'tok0' }],
  ]) {
    const r = await claim(poEmailHarness(opts).handle, {});
    const att = r.structuredContent.claimed[0].attachment;
    assert.equal(r.isError, false, `${label}: the claim still succeeded`);
    assert.equal(att.content_base64, undefined, label);
    assert.ok(att.inline_error && att.inline_error.includes('link'), `${label}: it says to use the link`);
    assert.equal(att.url, BASE + '/functions/v1/po-document?t=tok0', `${label}: the link survives`);
    assert.equal(r.structuredContent.claimed[0].subject, 'A-110', `${label}: so does the email`);
  }
});

test('one call carries only so many bytes, and says where to come back for the rest', async () => {
  const { handle, docFetches } = poEmailHarness({ n: 3, size: 300_000 });
  const r = await claim(handle, {});
  const atts = r.structuredContent.claimed.map((c) => c.attachment);
  assert.ok(atts[0].content_base64, 'the first one came inline');
  for (const att of atts.slice(1)) {
    assert.equal(att.content_base64, undefined, 'the rest did not fit');
    assert.equal(att.inline_error, undefined, 'and a full budget is not a failure to report');
    assert.ok(att.inline_skipped.includes('limit 1'), 'it says how to get it: take that one on its own');
  }
  assert.equal(atts[2].url, BASE + '/functions/v1/po-document?t=tok2', 'with its link meanwhile');
  assert.equal(docFetches.length, 2, 'nothing was downloaded that could not be carried');

  // Two that do fit both come inline.
  const small = poEmailHarness({ n: 2, size: 120_000 });
  const two = await claim(small.handle, {});
  assert.ok(two.structuredContent.claimed.every((c) => c.attachment.content_base64), 'both fitted');

  // Each one is a document SILO renders on demand, so a call renders only a
  // few: ten in one answer is a request that times out rather than a handoff.
  const many = poEmailHarness({ n: 5, size: 20_000 });
  const five = await claim(many.handle, {});
  const inlined = five.structuredContent.claimed.filter((c) => c.attachment.content_base64);
  assert.equal(inlined.length, 3, 'three came inline');
  assert.equal(many.docFetches.length, 3, 'and only three documents were asked for');
  assert.ok(five.structuredContent.claimed[4].attachment.inline_skipped.includes('limit 1'),
    'the rest say how to come back for them');
});

test('the PO email tools say what they hand over and who may be copied', async () => {
  const claimTool = TOOLS.find((t) => t.name === 'po_emails_to_send');
  const markTool = TOOLS.find((t) => t.name === 'mark_po_email_sent');
  assert.ok(claimTool.description.includes('content_base64'), 'the PDF comes with the email');
  assert.ok(claimTool.description.includes('"cc"'), 'and the cc list');
  assert.ok(/copying\s+every address in "cc" and nobody else/.test(claimTool.description),
    'the rule is still: these recipients and no others');
  assert.equal(claimTool.inputSchema.properties.inline_pdf.type, 'boolean');
  assert.ok(markTool.description.includes('every recipient'), 'the record keeps all of them');
});
