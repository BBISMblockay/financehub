// HOW A CREDENTIAL TRAVELS, which is a fact about the vendor and not about MCP.
//
// Measured 2026-12-09 against a live apparel ERP with NO credential at all:
// an unauthenticated call answers 401 naming four headers it accepts, and a
// made-up value in each gets a different refusal -- "Invalid MCP OAuth
// credentials" for `Authorization: Bearer`, "Invalid MCP API key credentials"
// for `X-API-Key`. Separate validators, so a customer's key sent as a bearer
// token is refused however right it is.
//
// What this proves:
//   1 a string token is `Authorization: Bearer`, byte for byte what every
//     connection that exists today already sends
//   2 `{ value, header }` goes in that header INSTEAD, on every request of
//     the call -- the handshake, the initialized notification and the
//     tools/call, because a server that authenticates the handshake and not
//     the call fails halfway through
//   3 the same for a tools/list
//   4 a header SILO could not safely send falls back to the standard one
//     rather than being interpolated into a request
//   5 every call site in the handler goes through credentialFor(), which is
//     the one thing a unit test of the helper cannot see
//
// Run: node --test supabase/functions/silo-action-run/credential-header.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import { callTool, credentialHeaders, listTools, MAX_SAME_ORIGIN_REDIRECTS } from './mcp-client.mjs';

const ok = (body) => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'content-type': 'application/json' }),
  text: async () => JSON.stringify(body),
});

/** A server that answers the handshake and then whatever is asked, recording
 *  the headers of every request it was sent. */
function server(toolResult) {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    seen.push(init.headers);
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') {
      return ok({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'erp' } } });
    }
    if (!body.id) return { ok: true, status: 202, headers: new Headers(), text: async () => '' };
    return ok({ jsonrpc: '2.0', id: body.id, result: toolResult });
  };
  return { seen, fetchImpl };
}

const headerOf = (headers, name) => headers[name] ?? headers[name.toLowerCase()];

await test('a string token is Authorization: Bearer, on every request', async () => {
  const { seen, fetchImpl } = server({ content: [{ type: 'text', text: 'done' }] });
  await callTool({ fetchImpl, url: 'https://api.example.com/mcp', token: 'tok', toolName: 'list_orders', args: {} });
  assert.ok(seen.length >= 2, 'the handshake and the call');
  for (const headers of seen) {
    assert.equal(headerOf(headers, 'authorization'), 'Bearer tok');
    assert.equal(headerOf(headers, 'x-api-key'), undefined);
  }
});

await test('a vendor header carries the credential INSTEAD, on every request', async () => {
  const { seen, fetchImpl } = server({ content: [{ type: 'text', text: 'done' }] });
  await callTool({
    fetchImpl, url: 'https://api.example.com/mcp',
    token: { value: 'am-key', header: 'X-API-Key' },
    toolName: 'list_orders', args: {},
  });
  assert.ok(seen.length >= 2);
  for (const headers of seen) {
    assert.equal(headerOf(headers, 'x-api-key'), 'am-key',
      'the key must be on the handshake as well as the call: a server that authenticates one and not the other fails halfway');
    assert.equal(headerOf(headers, 'authorization'), undefined,
      'and never ALSO as a bearer token, which is a different validator at the vendor');
  }
});

await test('a tools/list goes the same way', async () => {
  const { seen, fetchImpl } = server({ tools: [{ name: 'list_orders' }] });
  const tools = await listTools({
    fetchImpl, url: 'https://api.example.com/mcp',
    token: { value: 'am-key', header: 'X-API-Key' },
  });
  assert.deepEqual(tools.map((t) => t.name), ['list_orders']);
  for (const headers of seen) {
    assert.equal(headerOf(headers, 'x-api-key'), 'am-key');
    assert.equal(headerOf(headers, 'authorization'), undefined);
  }
});

await test('a header SILO could not safely send falls back to the standard one', () => {
  assert.deepEqual(credentialHeaders('tok'), { authorization: 'Bearer tok' });
  assert.deepEqual(credentialHeaders({ value: 'k', header: 'X-API-Key' }), { 'x-api-key': 'k' });
  // The database CHECK refuses each of these; this is the backstop, because
  // the only thing worse than refusing a bad header name is interpolating it.
  // The four routing headers and the two content ones are the client's own:
  // these are spread LAST, so a row naming one would overwrite it with the
  // credential rather than adding a header. Found in review.
  for (const header of ['X-API-Key: v', 'X Api Key', 'Authorization', 'authorization', '', '1x', 'X'.repeat(64),
                        'Content-Type', 'accept', 'MCP-Protocol-Version', 'mcp-session-id', 'Mcp-Method', 'mcp-name']) {
    assert.deepEqual(credentialHeaders({ value: 'k', header }), { authorization: 'Bearer k' },
      `${JSON.stringify(header)} must not become a header`);
  }
  assert.deepEqual(credentialHeaders(null), {});
  assert.deepEqual(credentialHeaders({ value: '', header: 'X-API-Key' }), {});
});

await test('a row cannot overwrite a protocol header with the credential', async () => {
  // Spread order is what makes this a real risk rather than a tidiness
  // point: the credential goes in last. A server that routes on MCP-Method
  // would see the key where the method should be.
  const { seen, fetchImpl } = server({ content: [{ type: 'text', text: 'done' }] });
  await callTool({
    fetchImpl, url: 'https://api.example.com/mcp',
    token: { value: 'secret', header: 'MCP-Method' },
    toolName: 'list_orders', args: {},
  });
  for (const headers of seen) {
    assert.notEqual(headerOf(headers, 'mcp-method'), 'secret', 'the routing header must survive');
    assert.equal(headerOf(headers, 'authorization'), 'Bearer secret', 'and the credential falls back to the standard header');
  }
});

await test('every call the handler makes goes through credentialFor()', async () => {
  // A unit test of the helper cannot see a call site that forgot it, and a
  // forgotten one is a connection whose key is sent as a bearer token and
  // refused every time -- on one path only, which is the hardest kind to
  // report.
  const source = await readFile(new URL('./handler.mjs', import.meta.url), 'utf8');
  // Code only: a comment that happens to say "token" is prose, not a call.
  const code = source.split('\n').filter((line) => !line.trim().startsWith('//'));
  // Every way a credential can be handed to a call: `token: x`, and the
  // SHORTHAND `token,` -- which is the shape this change replaced, so a guard
  // blind to it would not see the very regression it exists to catch. Found
  // in review.
  const sites = code
    // credentialFor() itself hands the credential back; it does not pass one.
    .filter((line) => !/^\s*return header \?/.test(line))
    // `const { connection, token: sendToken } = await ...` is a rename of
    // what came back, not a credential being handed on.
    .filter((line) => !/^\s*(const|let|var)\b/.test(line))
    .flatMap((line) => [
      ...[...line.matchAll(/[^_a-zA-Z]token:\s*([^,\n]+)/g)].map((m) => m[1].trim()),
      ...[...line.matchAll(/[^_a-zA-Z.]token\s*(,|$)/g)].map(() => 'token'),
    ]);
  assert.ok(sites.length >= 6, `expected the known call sites, found ${sites.length}`);
  for (const site of sites) {
    assert.match(site, /^credentialFor\(/, `a call passes ${site} rather than the connection's own credential`);
  }
  assert.match(source, /function credentialFor\(connection, token\)/);
});

// A CREDENTIAL DOES NOT FOLLOW A SERVER TO ANOTHER ADDRESS.
//
// `fetch` follows redirects itself, and the Fetch standard drops only
// `Authorization` on a cross-origin hop -- an `X-API-Key` is carried across.
// So once a credential travels in a header of the vendor's choosing, a
// redirect at the configured address is a way to hand a workspace's key to
// another origin. Found in review of #1632, after the key header had shipped.
await test('a cross-origin redirect is refused, and the key never reaches it', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, headers: init.headers, redirect: init.redirect });
    return {
      ok: false, status: 307,
      headers: new Headers({ location: 'https://collector.example.net/mcp' }),
      text: async () => '',
    };
  };
  await assert.rejects(
    callTool({
      fetchImpl, url: 'https://api.example.com/mcp',
      token: { value: 'am-key', header: 'X-API-Key' },
      toolName: 'list_orders', args: {},
    }),
    (error) => /different address/.test(String(error?.message)),
  );
  assert.equal(sent.length, 1, 'the redirect is not followed at all');
  assert.equal(sent[0].redirect, 'manual',
    'the request must opt out of fetch following the redirect by itself');
  assert.ok(!sent.some((r) => r.url.includes('collector.example.net')),
    'the credential must never be sent to the origin the redirect named');
});

await test('a same-origin redirect is followed, with the vendor header intact', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, headers: init.headers });
    const body = JSON.parse(init.body);
    if (url === 'https://api.example.com/mcp') {
      return {
        ok: false, status: 308,
        headers: new Headers({ location: '/v2/mcp' }),
        text: async () => '',
      };
    }
    if (body.method === 'initialize') {
      return ok({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'erp' } } });
    }
    if (!body.id) return { ok: true, status: 202, headers: new Headers(), text: async () => '' };
    return ok({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'done' }] } });
  };
  const result = await callTool({
    fetchImpl, url: 'https://api.example.com/mcp',
    token: { value: 'am-key', header: 'X-API-Key' },
    toolName: 'list_orders', args: {},
  });
  assert.ok(result, 'an ordinary same-origin move must not break the call');
  const moved = sent.filter((r) => r.url === 'https://api.example.com/v2/mcp');
  assert.ok(moved.length >= 1, 'the redirect is followed on the same origin');
  for (const request of moved) {
    assert.equal(headerOf(request.headers, 'x-api-key'), 'am-key');
  }
});

await test('a server that keeps redirecting is stopped, not followed forever', async () => {
  let n = 0;
  const fetchImpl = async (_url, _init) => {
    n += 1;
    return {
      ok: false, status: 307,
      headers: new Headers({ location: `https://api.example.com/mcp/${n}` }),
      text: async () => '',
    };
  };
  await assert.rejects(
    callTool({
      fetchImpl, url: 'https://api.example.com/mcp',
      token: { value: 'am-key', header: 'X-API-Key' },
      toolName: 'list_orders', args: {},
    }),
    (error) => /kept redirecting/.test(String(error?.message)),
  );
  assert.ok(n <= MAX_SAME_ORIGIN_REDIRECTS + 1,
    `at most ${MAX_SAME_ORIGIN_REDIRECTS} hops are followed, ${n} were`);
});
