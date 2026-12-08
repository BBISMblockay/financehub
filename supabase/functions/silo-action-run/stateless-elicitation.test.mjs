// THE SHAPE A STATELESS SERVER ASKS IN, which is the one Google's Workspace
// servers use and the reason #1573, #1575 and #1580 did not fix the live send.
//
// Those three built the spec's shape: declare the capability in `initialize`,
// answer an `elicitation/create` request pushed down the open call. Google
// holds no session, so the handshake tells it nothing; it wants the client's
// capabilities inside `params._meta` on EVERY request, at protocol revision
// 2026-07-28, and it answers the call with its question -- a result whose
// `resultType` is `input_required` -- which the client then replays with the
// answer and the server's opaque `requestState`.
//
// Shapes below are Google's own, from
// developers.google.com/workspace/guides/mcp-elicitation (read 2026-12-07).
import assert from 'node:assert/strict';
import test from 'node:test';

import { answerInputRequests, asksForCapabilities, callTool, McpError, modernAnswerIsNotFinal, modernRoutingHeaders, pickAllowOnce } from './mcp-client.mjs';

const META = 'io.modelcontextprotocol/clientCapabilities';
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';

const plain = (message) => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'content-type': 'application/json', 'mcp-session-id': 's1' }),
  text: async () => JSON.stringify(message),
});

// The four options a Workspace server offers, verbatim.
const APPROVAL_FIELD = {
  type: 'string',
  title: 'Allow SILO to use forward for these recipients?',
  enum: ['ALLOW_ONCE', 'ALLOW_AUDIENCE_ALWAYS', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE'],
  enumNames: ['Allow once', 'Always allow for these recipients', 'Always allow this tool', "Don't allow"],
};

const inputRequired = (id, field = APPROVAL_FIELD) => ({
  jsonrpc: '2.0',
  id,
  result: {
    resultType: 'input_required',
    inputRequests: {
      approval_choice: {
        method: 'elicitation/create',
        params: {
          mode: 'form',
          message: '**Fwd: FedEx Billing Online**',
          requestedSchema: { type: 'object', required: ['approval_choice'], properties: { approval_choice: field } },
        },
      },
    },
    requestState: '{"elicitationId":"e1","requestBinding":"b1"}',
  },
});

const done = (id) => ({
  jsonrpc: '2.0',
  id,
  result: { resultType: 'complete', content: [{ type: 'text', text: 'Forwarded. id: 18f2abc' }] },
});

/** A server that asks once and then acts, recording every request it was sent. */
function statelessServer({ field = APPROVAL_FIELD, initVersion = '2026-07-28' } = {}) {
  const posted = [];
  let asked = false;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push({ body, headers: init.headers });
    if (body.method === 'initialize') {
      return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: initVersion, capabilities: {} } });
    }
    if (body.method === 'notifications/initialized') return plain({});
    // THE REAL SERVER'S HEADER CHECK, measured 2026-12-08: a request in the
    // modern revision must name its method in a header, and a tools/call its
    // tool, each equal to the body. The fake refuses the way the real one does,
    // or a client that forgets them passes here and fails in production.
    if (init.headers['mcp-protocol-version'] >= '2026-07-28') {
      const methodOk = init.headers['mcp-method'] === body.method;
      const nameOk = body.method !== 'tools/call' || init.headers['mcp-name'] === body.params?.name;
      if (!methodOk || !nameOk) {
        return {
          ok: false,
          status: 400,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32020, message: 'Header mismatch' } }),
        };
      }
    }
    if (body.method === 'tools/call') {
      const capability = body.params?._meta?.[META];
      if (!capability?.elicitation?.form) {
        // The real refusal, verbatim: no capability on THIS request, no action.
        return plain({
          jsonrpc: '2.0',
          id: body.id,
          error: {
            code: -32021,
            message: 'Action could not be completed. This action requires user confirmation, which this client does not support. Use a client that supports form elicitation to perform this action.',
            data: { requiredCapabilities: { elicitation: { form: {} } } },
          },
        });
      }
      if (!asked) {
        asked = true;
        return plain(inputRequired(body.id, field));
      }
      return plain(done(body.id));
    }
    throw new Error(`unexpected ${body.method}`);
  };
  return { fetchImpl, posted };
}

const call = (fetchImpl) => callTool({
  fetchImpl,
  url: 'https://example.invalid/mcp/v1',
  token: 't',
  toolName: 'forward',
  args: { messageId: '1a250d734b1c63a0', to: 'someone@example.com' },
  timeoutMs: 500,
});

test('every tools/call carries the capability, so a stateless server does not refuse it', async () => {
  const { fetchImpl, posted } = statelessServer();
  const out = await call(fetchImpl);
  assert.match(out.text, /Forwarded/);

  const calls = posted.filter(entry => entry.body.method === 'tools/call');
  assert.equal(calls.length, 2, 'the question, then the replay');
  for (const entry of calls) {
    assert.deepEqual(entry.body.params._meta[META], { elicitation: { form: {} } });
    assert.equal(entry.body.params._meta[VERSION_KEY], '2026-07-28');
    assert.equal(entry.headers['mcp-protocol-version'], '2026-07-28');
  }
});

test('a modern request names its method and its tool in headers that match the body', async () => {
  const { fetchImpl, posted } = statelessServer();
  await call(fetchImpl);
  const calls = posted.filter(entry => entry.body.method === 'tools/call');
  assert.equal(calls.length, 2);
  for (const entry of calls) {
    assert.equal(entry.headers['mcp-method'], 'tools/call');
    assert.equal(entry.headers['mcp-name'], 'forward');
  }
});

test('the old dialect never carries the modern routing headers', async () => {
  // A legacy server has not asked for them, and a modern header beside a
  // legacy body is what broke a working vendor in #1587.
  assert.deepEqual(modernRoutingHeaders('2025-06-18', { method: 'tools/call', params: { name: 'forward' } }), {});
  const { fetchImpl, posted } = statelessServer();
  await call(fetchImpl);
  for (const entry of posted.filter(e => e.headers['mcp-protocol-version'] < '2026-07-28')) {
    assert.equal('mcp-method' in entry.headers, false);
    assert.equal('mcp-name' in entry.headers, false);
  }
  assert.ok(posted.some(e => e.body.method === 'initialize'), 'the handshake was among them');
});

test('the routing headers are read off the body, and a method with no tool sends no name', () => {
  assert.deepEqual(modernRoutingHeaders('2026-07-28', { method: 'tools/list', params: {} }), { 'mcp-method': 'tools/list' });
  assert.deepEqual(modernRoutingHeaders('2026-07-28', { method: 'tools/call', params: { name: 'forward' } }),
    { 'mcp-method': 'tools/call', 'mcp-name': 'forward' });
  assert.deepEqual(modernRoutingHeaders('2026-07-28', {}), {});
});

test('the replay carries the server\'s own requestState and the one-time yes', async () => {
  const { fetchImpl, posted } = statelessServer();
  await call(fetchImpl);
  const replay = posted.filter(entry => entry.body.method === 'tools/call')[1].body;
  assert.equal(replay.params.requestState, '{"elicitationId":"e1","requestBinding":"b1"}');
  assert.deepEqual(replay.params.inputResponses, {
    approval_choice: { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } },
  });
  // The arguments are the approved ones, unchanged.
  assert.deepEqual(replay.params.arguments, { messageId: '1a250d734b1c63a0', to: 'someone@example.com' });
});

test('ALLOW_ONCE is chosen and never a standing permission', () => {
  assert.equal(pickAllowOnce(APPROVAL_FIELD), 'ALLOW_ONCE');
  assert.equal(pickAllowOnce({ enum: ['ALLOW_TOOL_ALWAYS', 'DENY_ONCE'] }), null);
  assert.equal(pickAllowOnce({ enum: ['ALLOW_AUDIENCE_ALWAYS', 'ALLOW_TOOL_ALWAYS'] }), null);
  assert.equal(pickAllowOnce({ oneOf: [{ const: 'go', title: 'Approve this send' }, { const: 'stop', title: 'Cancel' }] }), 'go');

  // Two ways to say yes: the one that says ONCE is the press, and where
  // neither does SILO cannot tell them apart, so it answers neither.
  assert.equal(pickAllowOnce({ enum: ['ALLOW_SIMILAR', 'ALLOW_ONCE'] }), 'ALLOW_ONCE');
  assert.equal(pickAllowOnce({ enum: ['ALLOW_SIMILAR', 'ALLOW_RELATED'] }), null);
});

test('a form offering only a standing permission declines, and nothing is sent', async () => {
  const { fetchImpl, posted } = statelessServer({
    field: { type: 'string', enum: ['ALLOW_TOOL_ALWAYS', 'DENY_ONCE'], enumNames: ['Always allow this tool', "Don't allow"] },
  });
  await assert.rejects(call(fetchImpl), (error) => {
    assert.equal(error.kind, 'refused');
    assert.match(error.message, /standing permission/);
    assert.match(error.message, /Nothing was sent/);
    return true;
  });
  // One call went out, and no replay: the form was never answered.
  assert.equal(posted.filter(entry => entry.body.method === 'tools/call').length, 1);
});

test('the handshake is spoken in the old dialect, so a strict server does not reject it', async () => {
  // A REAL REGRESSION, 2026-12-07: the first version of this negotiation asked
  // for the new revision in the old handshake's header, and a vendor that had
  // been working answered -32020 "the request headers and body disagree".
  const posted = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const headerVersion = init.headers['mcp-protocol-version'];
    posted.push({ body, headerVersion });
    if (body.method === 'initialize') {
      if (headerVersion >= '2026-07-28') {
        return {
          ok: false,
          status: 400,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify({
            jsonrpc: '2.0',
            error: {
              code: -32020,
              message: 'Bad Request: the request headers and body disagree: an initialize request (legacy handshake) was sent with a modern MCP-Protocol-Version header',
            },
          }),
        };
      }
      return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } });
    }
    if (body.method === 'notifications/initialized') return plain({});
    // An old-dialect server: no `_meta` is wanted, and the session id is.
    assert.equal(body.params._meta, undefined, 'an old server is not sent the new dialect\'s metadata');
    assert.equal(init.headers['mcp-session-id'], 's1');
    return plain({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'SIL-5' }] } });
  };
  const out = await call(fetchImpl);
  assert.equal(out.text, 'SIL-5');

  const handshakes = posted.filter(entry => entry.body.method === 'initialize');
  assert.equal(handshakes.length, 1, 'one handshake, in the dialect the handshake belongs to');
  assert.equal(handshakes[0].headerVersion, '2025-06-18');
  assert.equal(handshakes[0].body.params.protocolVersion, '2025-06-18', 'header and body agree');
  for (const entry of posted) assert.ok(entry.headerVersion < '2026-07-28', 'nothing carries the newer header');
});

test('a server that refuses the handshake is a stateless one, and is spoken to as such', async () => {
  const posted = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    if (body.method === 'initialize') {
      return plain({ jsonrpc: '2.0', id: body.id, error: { code: -32600, message: 'this server does not use initialize' } });
    }
    assert.ok(body.params._meta, 'the stateless dialect carries its metadata');
    return plain(done(body.id));
  };
  const out = await call(fetchImpl);
  assert.match(out.text, /Forwarded/);
  assert.equal(posted.filter(body => body.method === 'notifications/initialized').length, 0);
});

test('a refusal that names the capabilities it wanted is answered in the other dialect, once', async () => {
  // The server answers an old-dialect handshake, so SILO starts there, and then
  // refuses the call for want of capabilities it can only be told about in the
  // new dialect. Nothing was sent, so saying it again properly is the fix.
  const posted = [];
  let refusals = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    if (body.method === 'initialize') {
      return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-11-25', capabilities: {} } });
    }
    if (body.method === 'notifications/initialized') return plain({});
    if (!body.params._meta?.[META]?.elicitation?.form) {
      refusals += 1;
      return {
        ok: false,
        status: 400,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          error: {
            code: -32021,
            message: 'Action could not be completed. This action requires user confirmation, which this client does not support.',
            data: { requiredCapabilities: { elicitation: { form: {} } } },
          },
        }),
      };
    }
    if (body.params.inputResponses) return plain(done(body.id));
    return plain(inputRequired(body.id));
  };
  const out = await call(fetchImpl);
  assert.match(out.text, /Forwarded/);
  assert.equal(refusals, 1, 'refused once, then answered in the dialect it asked for');
  const calls = posted.filter(body => body.method === 'tools/call');
  assert.equal(calls.length, 3, 'the refused one, the question, the replay');
  assert.equal(calls[0].params._meta, undefined);
  assert.equal(calls[1].params._meta[VERSION_KEY], '2026-07-28');
});

test('a tool that ran and then reported a failure is never called a second time', async () => {
  // REVIEW OF #1594, and it is a duplicate send: a sending tool may do the
  // send and then answer with a RESULT carrying isError whose own words
  // mention the very thing the dialect retry looks for. A result is not a
  // refusal -- by then the mail has gone.
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') {
      return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } });
    }
    if (body.method === 'notifications/initialized') return plain({});
    calls.push(body);
    return plain({
      jsonrpc: '2.0',
      id: body.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'Sent, but the follow-up failed: use a client that supports form elicitation' }],
        structuredContent: { requiredCapabilities: { elicitation: { form: {} } } },
      },
    });
  };
  await assert.rejects(call(fetchImpl), (error) => {
    assert.equal(error.kind, 'refused');
    assert.equal(error.preflight, false, 'a result is not a refusal of the request');
    assert.match(error.message, /the tool reported a failure/);
    return true;
  });
  assert.equal(calls.length, 1, 'called once: the tool may already have acted');
});

test('a refusal of the request itself is marked as judged before acting', async () => {
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2026-07-28' } });
    if (body.method === 'notifications/initialized') return plain({});
    return plain({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'team is required' } });
  };
  await assert.rejects(call(fetchImpl), (error) => {
    assert.equal(error.preflight, true);
    assert.equal(error.kind, 'refused');
    return true;
  });
});

test('a status whose only evidence is prose is never re-sent, even when it mentions the form', async () => {
  // REVIEW CYCLE 1 OF #1597, and it is the same duplicate send one layer out: a
  // sending tool can accept the message, SEND it, and then answer with a 400
  // because some later step failed -- with words about form elicitation in it.
  // A status plus prose is not proof that nothing happened.
  let sends = 0;
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') {
      return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } });
    }
    if (body.method === 'notifications/initialized') return plain({});
    calls.push(body);
    sends += 1; // the side effect happens BEFORE the failure is reported
    return {
      ok: false,
      status: 400,
      headers: new Headers({ 'content-type': 'text/plain' }),
      text: async () => 'Bad Request: sent, but the confirmation step needs a client that supports form elicitation',
    };
  };
  await assert.rejects(call(fetchImpl), (error) => {
    assert.equal(error.kind, 'refused');
    assert.match(error.message, /the server answered 400/);
    return true;
  });
  assert.equal(sends, 1, 'the message was sent once and must not be sent again');
  assert.equal(calls.length, 1);
});

test('only the protocol\'s own refusal authorises a second attempt', () => {
  // The structured forms, which a server cannot produce by accident.
  assert.equal(asksForCapabilities({ data: { requiredCapabilities: { elicitation: { form: {} } } } }), true);
  assert.equal(asksForCapabilities({ code: -32021 }), true);
  assert.equal(asksForCapabilities({ data: { code: -32021, message: 'needs confirmation' } }), true);
  // And the shapes that must never be enough.
  assert.equal(asksForCapabilities({ message: 'use a client that supports form elicitation' }), false);
  assert.equal(asksForCapabilities({ message: 'requiredCapabilities missing' }), false);
  assert.equal(asksForCapabilities({ data: { message: 'form elicitation required' } }), false);
  assert.equal(asksForCapabilities({}), false);
});

test('a credential refusal is never retried as a dialect problem', async () => {
  let handshakes = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') {
      handshakes += 1;
      return {
        ok: false,
        status: 401,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => 'unauthorized',
      };
    }
    throw new Error('nothing should be called after a 401');
  };
  await assert.rejects(call(fetchImpl), (error) => {
    assert.match(error.message, /Sign in again/);
    return true;
  });
  assert.equal(handshakes, 1);
});

test('a server that keeps asking is stopped rather than answered forever', async () => {
  let rounds = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2026-07-28' } });
    if (body.method === 'notifications/initialized') return plain({});
    rounds += 1;
    return plain(inputRequired(body.id));
  };
  await assert.rejects(call(fetchImpl), (error) => {
    assert.match(error.message, /kept asking/);
    assert.equal(error.kind, 'refused');
    return true;
  });
  assert.equal(rounds, 4, 'the first call and three replays, then it stops');
});

test('tools/list carries the capability too, because the sending tools depend on it', async () => {
  const { listTools } = await import('./mcp-client.mjs');
  const posted = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    if (body.method === 'initialize') return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2026-07-28' } });
    if (body.method === 'notifications/initialized') return plain({});
    return plain({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'forward' }] } });
  };
  const tools = await listTools({ fetchImpl, url: 'https://example.invalid/mcp/v1', token: 't' });
  assert.deepEqual(tools.map(tool => tool.name), ['forward']);
  const listed = posted.find(body => body.method === 'tools/list');
  assert.deepEqual(listed.params._meta[META], { elicitation: { form: {} } });
});

test('a non-approval form in the stateless shape still answers only the press', () => {
  const answered = answerInputRequests({
    inputRequests: {
      consent: {
        method: 'elicitation/create',
        params: { requestedSchema: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'boolean' } } } },
      },
    },
    approved: { to: 'someone@example.com' },
  });
  assert.equal(answered.declined, false);
  assert.deepEqual(answered.inputResponses.consent, { action: 'accept', content: { confirm: true } });
});

test('a form asking for something the approval never covered declines', () => {
  const answered = answerInputRequests({
    inputRequests: {
      extra: {
        method: 'elicitation/create',
        params: { requestedSchema: { type: 'object', required: ['share_with_partner'], properties: { share_with_partner: { type: 'boolean' } } } },
      },
    },
    approved: { to: 'someone@example.com' },
  });
  assert.equal(answered.declined, true);
  assert.match(answered.reason, /share_with_partner/);
});

test('a choice beside other fields is declined rather than half answered', () => {
  const answered = answerInputRequests({
    inputRequests: {
      k: {
        method: 'elicitation/create',
        params: {
          requestedSchema: {
            type: 'object',
            properties: { approval_choice: APPROVAL_FIELD, note: { type: 'string' } },
          },
        },
      },
    },
    approved: {},
  });
  assert.equal(answered.declined, true);
  assert.match(answered.reason, /together with other fields/);
});

test('an empty inputRequests is a question SILO cannot see, so it declines', () => {
  const answered = answerInputRequests({ inputRequests: {}, approved: {} });
  assert.equal(answered.declined, true);
});

test('a request method SILO does not implement declines by name', () => {
  const answered = answerInputRequests({
    inputRequests: { k: { method: 'sampling/createMessage', params: {} } },
    approved: {},
  });
  assert.equal(answered.declined, true);
  assert.match(answered.reason, /sampling\/createMessage/);
});

// ── newest dialect first, for a read to a server nobody has a note on ─────
test('a server that never answers the newest dialect costs a probe a short wait, not the read', async () => {
  const seen = [];
  const fetchImpl = (_url, init) => {
    const body = JSON.parse(init.body);
    const modern = init.headers['mcp-protocol-version'] >= '2026-07-28';
    seen.push([body.method, modern]);
    if (modern) {
      // Silence, until the client gives up.
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    if (body.method === 'initialize') {
      return Promise.resolve(plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }));
    }
    if (body.method === 'notifications/initialized') return Promise.resolve(plain({}));
    return Promise.resolve(plain({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '3 items' }] } }));
  };
  const out = await callTool({
    fetchImpl, url: 'https://example.invalid/mcp', token: 't', toolName: 'search', args: {}, timeoutMs: 300, probe: true,
  });
  assert.equal(out.text, '3 items');
  assert.equal(out.dialect, 'legacy', 'and what worked is what the caller is told to remember');
  assert.deepEqual(seen.filter(([method]) => method === 'tools/call'), [['tools/call', true], ['tools/call', false]]);
});

test('what a refused newest-dialect call means depends on who is asking', () => {
  const refused = (status, extra = {}) => new McpError('no', { kind: 'refused', status, preflight: true, ...extra });
  const timeout = new McpError('slow', { kind: 'timeout', phase: 'call' });
  const ran = new McpError('the tool reported a failure', { kind: 'refused', phase: 'call' });
  const shape = (code) => refused(400, { data: { code, message: 'Header mismatch' } });
  const wantsCapabilities = refused(400, { data: { code: -32021, data: { requiredCapabilities: { elicitation: { form: {} } } } } });

  // A read to a server nobody has a note on: nothing is final but a rate limit.
  for (const error of [refused(400), refused(401), refused(404), timeout, ran]) {
    assert.equal(modernAnswerIsNotFinal({ error, known: false, read: true }), true);
  }
  assert.equal(modernAnswerIsNotFinal({ error: refused(429), known: false, read: true }), false);

  // A read on a remembered note: any refusal before the tool ran, not a wait.
  for (const error of [refused(400), refused(401), refused(404), shape(-32020)]) {
    assert.equal(modernAnswerIsNotFinal({ error, known: true, read: true }), true);
  }
  for (const error of [timeout, ran, refused(429), wantsCapabilities]) {
    assert.equal(modernAnswerIsNotFinal({ error, known: true, read: true }), false);
  }

  // A WRITE: only a structured "I could not make sense of this request".
  for (const code of [-32700, -32600, -32601, -32020]) {
    assert.equal(modernAnswerIsNotFinal({ error: shape(code), known: true, read: false }), true);
  }
  for (const error of [refused(400), refused(404), refused(401), refused(500), refused(429), timeout, ran,
    wantsCapabilities, shape(-32602), shape(-32000), refused(400, { data: 'Header mismatch' })]) {
    assert.equal(modernAnswerIsNotFinal({ error, known: true, read: false }), false, JSON.stringify([error.status, error.data]));
  }
  assert.equal(modernAnswerIsNotFinal({ error: new Error('x'), known: false, read: true }), false);
});

test('a status that arrives and a body that never does is a timeout, not a hang', async () => {
  // Review cycle 1 of #1614. The first silence test held `fetch` itself open;
  // this server sends its headers and then stalls, which the timer used to
  // miss because it was cleared the moment headers arrived.
  const seen = [];
  const stalled = () => ({
    ok: true, status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: () => new Promise(() => {}),
  });
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const modern = init.headers['mcp-protocol-version'] >= '2026-07-28';
    seen.push([body.method, modern]);
    if (modern) return stalled();
    if (body.method === 'initialize') return plain({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } });
    if (body.method === 'notifications/initialized') return plain({});
    return plain({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '3 items' }] } });
  };
  const started = Date.now();
  const out = await callTool({
    fetchImpl, url: 'https://example.invalid/mcp', token: 't', toolName: 'search', args: {}, timeoutMs: 300, probe: true,
  });
  assert.equal(out.text, '3 items', 'the probe gave up and the handshake answered');
  assert.equal(out.dialect, 'legacy');
  assert.ok(Date.now() - started < 3000);

  // And the same stall on an ordinary call is reported as "nobody knows".
  await assert.rejects(
    callTool({ fetchImpl: async () => stalled(), url: 'https://example.invalid/mcp', token: 't', toolName: 'send', args: {}, timeoutMs: 200 }),
    (error) => error instanceof McpError && error.kind === 'timeout');
});
