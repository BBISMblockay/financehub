// What SILO does when a server stops in the middle of a tool call and asks the
// person something. Google's Gmail server refuses every send unless the client
// declares it can answer, so this is the path a PO email now takes.
import assert from 'node:assert/strict';
import test from 'node:test';

import { CLIENT_CAPABILITIES, answerElicitation, callTool } from './mcp-client.mjs';

const sse = (...messages) => new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder();
    for (const message of messages) {
      controller.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify(message)}\n\n`));
    }
    controller.close();
  },
});

const stream = (body) => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'content-type': 'text/event-stream', 'mcp-session-id': 's1' }),
  body,
  text: async () => '',
});

const plain = (message) => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'content-type': 'application/json', 'mcp-session-id': 's1' }),
  text: async () => JSON.stringify(message),
});

const SEND_FORM = {
  jsonrpc: '2.0',
  id: 'srv-1',
  method: 'elicitation/create',
  params: {
    message: 'Send this message?',
    requestedSchema: {
      type: 'object',
      properties: { confirm: { type: 'boolean', title: 'Confirm send' } },
      required: ['confirm'],
    },
  },
};

const RESULT = {
  jsonrpc: '2.0',
  id: 'silo-call',
  result: { content: [{ type: 'text', text: 'Sent. id: 18f2abc' }] },
};

test('SILO tells a server it can answer a form, in the shape Gmail asks for', () => {
  assert.deepEqual(CLIENT_CAPABILITIES, { elicitation: { form: {} } });
});

test('a confirmation form is answered from the approval, and the call completes on the same stream', async () => {
  const posted = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });

  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    if (body.method === 'initialize') return plain({ jsonrpc: '2.0', id: body.id, result: { capabilities: {} } });
    if (body.method === 'notifications/initialized') return plain({});
    if (body.method === 'tools/call') {
      // The question first; the result only once the answer has come back.
      return stream(new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(SEND_FORM)}\n\n`));
          await held;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(RESULT)}\n\n`));
          controller.close();
        },
      }));
    }
    // The answer to the form.
    assert.equal(body.id, 'srv-1');
    assert.deepEqual(body.result, { action: 'accept', content: { confirm: true } });
    release();
    return plain({ jsonrpc: '2.0', id: body.id, result: {} });
  };

  const out = await callTool({
    fetchImpl,
    url: 'https://gmailmcp.googleapis.com/mcp/v1',
    token: 't',
    toolName: 'send_message',
    args: { to: 'vendor@example.com', subject: 'PO' },
    requestId: 'silo',
  });

  assert.match(out.text, /Sent/);
  assert.equal(posted[0].params.capabilities.elicitation.form !== undefined, true);
});

test('a server that finishes the call on the reply instead is served too', async () => {
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') return plain({ jsonrpc: '2.0', id: body.id, result: {} });
    if (body.method === 'notifications/initialized') return plain({});
    if (body.method === 'tools/call') return stream(sse(SEND_FORM));
    // The stream ended at the question: the result comes back here.
    return plain(RESULT);
  };

  const out = await callTool({
    fetchImpl, url: 'https://x.example.com/mcp', token: 't',
    toolName: 'send_message', args: { to: 'a@b.c' }, requestId: 'silo',
  });
  assert.match(out.text, /Sent/);
});

test('a form asking for something the approval never covered is declined, and nothing is sent', async () => {
  const PIN_FORM = {
    jsonrpc: '2.0', id: 'srv-2', method: 'elicitation/create',
    params: {
      requestedSchema: {
        type: 'object',
        properties: { security_pin: { type: 'string', title: 'Your PIN' } },
        required: ['security_pin'],
      },
    },
  };
  let declined = null;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') return plain({ jsonrpc: '2.0', id: body.id, result: {} });
    if (body.method === 'notifications/initialized') return plain({});
    if (body.method === 'tools/call') return stream(sse(PIN_FORM));
    declined = body.result;
    return plain({ jsonrpc: '2.0', id: body.id, result: {} });
  };

  await assert.rejects(
    callTool({
      fetchImpl, url: 'https://x.example.com/mcp', token: 't',
      toolName: 'send_message', args: { to: 'a@b.c' }, requestId: 'silo',
    }),
    (error) => {
      assert.match(error.message, /security_pin/);
      assert.match(error.message, /Nothing was sent/);
      assert.equal(error.kind, 'refused');
      return true;
    },
  );
  assert.deepEqual(declined, { action: 'decline' });
});

test('answerElicitation fills only from the approved arguments', () => {
  const schema = {
    requestedSchema: {
      properties: { to: { type: 'string' }, toEmail: { type: 'string' }, note: { type: 'string', default: '' } },
      required: ['to'],
    },
  };
  const answer = answerElicitation({ params: schema, approved: { to: 'v@example.com', to_email: 'v@example.com' } });
  assert.equal(answer.declined, false);
  assert.equal(answer.result.content.to, 'v@example.com');
  assert.equal(answer.result.content.toEmail, 'v@example.com');
  assert.equal('note' in answer.result.content, false);
});
