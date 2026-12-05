// A minimal MCP client over Streamable HTTP, for calling ONE allowlisted tool
// on a server the workspace connected.
//
// SILO is the client here, acting with the workspace's own credential: the
// vendor sees the customer, not us. That is the whole point of the design, and
// it is why nothing in this file knows a vendor's name.
//
// Why hand-rolled rather than an SDK: this runs in Deno on an edge function
// where every import is bundled, and it needs exactly three calls --
// initialize, initialized, tools/call. The SDK's transport abstractions,
// reconnect logic and server-push handling are all weight for a path that
// must be auditable line by line, because it sends a customer's email.
//
// Two shapes of response are accepted, because both are legal and servers
// differ: a plain JSON body, and an SSE stream whose `data:` lines carry the
// JSON-RPC messages.

const PROTOCOL_VERSION = '2025-06-18';
const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

export class McpError extends Error {
  constructor(message, { kind = 'error', status = null, data = null } = {}) {
    super(message);
    this.name = 'McpError';
    // 'refused' -- the server said no (auth, unknown tool, bad arguments).
    // 'timeout' -- we do not know whether it acted. Never retried silently.
    // 'error'   -- everything else.
    this.kind = kind;
    this.status = status;
    this.data = data;
  }
}

// An SSE body can carry several messages; the one we want is the response to
// our id. Anything else (notifications, pings) is ignored rather than treated
// as an answer.
export function parseRpcBody(text, contentType, id) {
  const bodies = [];
  if (/text\/event-stream/i.test(contentType || '')) {
    for (const chunk of String(text).split(/\n\n+/)) {
      const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
      if (data) bodies.push(data);
    }
  } else if (String(text).trim()) {
    bodies.push(String(text));
  }
  let last = null;
  for (const body of bodies) {
    let parsed;
    try { parsed = JSON.parse(body); } catch { continue; }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!message || typeof message !== 'object') continue;
      if (message.id === id) return message;
      if (message.id !== undefined && message.id !== null) last = message;
    }
  }
  return last;
}

// The text a tool result carries, for evidence and for the model. Structured
// content is preferred when the server sends it, because an id in a field is
// worth more than an id inside a sentence.
export function resultSummary(result) {
  if (!result || typeof result !== 'object') return { text: '', structured: null };
  const parts = [];
  for (const block of Array.isArray(result.content) ? result.content : []) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  const structured = result.structuredContent && typeof result.structuredContent === 'object'
    ? result.structuredContent
    : null;
  return { text: parts.join('\n').slice(0, 4000), structured };
}

// The first thing in a tool result that a person could look up: a message id,
// a thread id, a row id. Checked in a fixed order so the same server always
// yields the same evidence.
const EVIDENCE_KEYS = ['message_id', 'messageId', 'id', 'thread_id', 'threadId', 'uri', 'url', 'reference'];
export function pickEvidence({ text, structured }) {
  const seen = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    for (const key of EVIDENCE_KEYS) {
      const value = node[key];
      if (typeof value === 'string' && value.trim()) seen.push([key, value.trim()]);
      if (typeof value === 'number' && Number.isFinite(value)) seen.push([key, String(value)]);
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value, depth + 1);
  };
  walk(structured, 0);
  for (const key of EVIDENCE_KEYS) {
    const hit = seen.find(([k]) => k === key);
    if (hit) return hit[1].slice(0, 500);
  }
  // Fall back to the text, trimmed. Evidence is required by the database, and
  // "what the server said" is still something a person can compare against
  // their own sent folder -- better than inventing an id.
  const line = String(text || '').split('\n').map(l => l.trim()).find(Boolean);
  return line ? line.slice(0, 500) : '';
}

async function rpc({ fetchImpl, url, token, body, timeoutMs, sessionId }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        ...JSON_HEADERS,
        'mcp-protocol-version': PROTOCOL_VERSION,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted = (error && (error.name === 'AbortError' || error.name === 'TimeoutError'));
    throw new McpError(
      aborted
        ? 'the server did not answer in time, so SILO does not know whether it acted'
        : `could not reach the server: ${String(error?.message || error)}`,
      { kind: aborted ? 'timeout' : 'error' });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    // 401/403 is the workspace's credential, not ours, and it is the one
    // failure the person can actually fix.
    throw new McpError(
      response.status === 401 || response.status === 403
        ? 'the connected server refused this workspace\'s credential -- it may need signing in again'
        : `the server answered ${response.status}: ${text.slice(0, 300)}`,
      { kind: response.status >= 400 && response.status < 500 ? 'refused' : 'error', status: response.status });
  }

  const message = parseRpcBody(text, response.headers?.get?.('content-type') || '', body.id);
  return { message, sessionId: response.headers?.get?.('mcp-session-id') || sessionId || null };
}

// Calls one tool, once. No retries in here on purpose: a retry is a decision
// about whether a send may have landed, and that belongs to the caller with
// the idempotency key, not to the transport.
export async function callTool({
  fetchImpl,
  url,
  token,
  toolName,
  args,
  timeoutMs = 20000,
  requestId = 'silo',
}) {
  const init = await rpc({
    fetchImpl, url, token, timeoutMs,
    body: {
      jsonrpc: '2.0', id: `${requestId}-init`, method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'SILO', version: '1' },
      },
    },
  });
  if (init.message?.error) {
    throw new McpError(`the server refused the connection: ${init.message.error.message || 'no reason given'}`,
      { kind: 'refused', data: init.message.error });
  }

  // Best effort: a server that does not want the notification simply ignores
  // it, and a failure here must not look like a failed send.
  try {
    await rpc({
      fetchImpl, url, token, timeoutMs: Math.min(timeoutMs, 5000), sessionId: init.sessionId,
      body: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    });
  } catch { /* ignored on purpose -- see above */ }

  const call = await rpc({
    fetchImpl, url, token, timeoutMs, sessionId: init.sessionId,
    body: {
      jsonrpc: '2.0', id: `${requestId}-call`, method: 'tools/call',
      params: { name: toolName, arguments: args },
    },
  });

  if (call.message?.error) {
    throw new McpError(`the server refused the call: ${call.message.error.message || 'no reason given'}`,
      { kind: 'refused', data: call.message.error });
  }
  const result = call.message?.result;
  if (!result) {
    throw new McpError('the server answered without a result, so SILO cannot say what happened',
      { kind: 'error' });
  }
  const summary = resultSummary(result);
  if (result.isError) {
    throw new McpError(`the tool reported a failure: ${summary.text.slice(0, 300) || 'no detail given'}`,
      { kind: 'refused', data: summary.structured });
  }
  return { ...summary, evidence: pickEvidence(summary) };
}

// The server's own catalogue. Fetched when a connection is saved or checked,
// stored in SILO, and read from there afterwards: a question must not wait on
// a third party's round trip, and a tool list that changed under us must not
// silently widen what SILO is willing to call. The allowlist stays the gate;
// this is only the schemas, so a draft can be built in the server's own shape.
export async function listTools({ fetchImpl, url, token, timeoutMs = 15000, requestId = 'silo' }) {
  const init = await rpc({
    fetchImpl, url, token, timeoutMs,
    body: {
      jsonrpc: '2.0', id: `${requestId}-init`, method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'SILO', version: '1' } },
    },
  });
  if (init.message?.error) {
    throw new McpError(`the server refused the connection: ${init.message.error.message || 'no reason given'}`,
      { kind: 'refused', data: init.message.error });
  }
  try {
    await rpc({
      fetchImpl, url, token, timeoutMs: Math.min(timeoutMs, 5000), sessionId: init.sessionId,
      body: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    });
  } catch { /* ignored: a server that does not want it still answers tools/list */ }

  const listed = await rpc({
    fetchImpl, url, token, timeoutMs, sessionId: init.sessionId,
    body: { jsonrpc: '2.0', id: `${requestId}-list`, method: 'tools/list', params: {} },
  });
  if (listed.message?.error) {
    throw new McpError(`the server would not list its tools: ${listed.message.error.message || 'no reason given'}`,
      { kind: 'refused', data: listed.message.error });
  }
  const tools = Array.isArray(listed.message?.result?.tools) ? listed.message.result.tools : [];
  return tools.map(tool => ({
    name: String(tool?.name || '').slice(0, 120),
    description: String(tool?.description || '').slice(0, 1200),
    input_schema: tool?.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : null,
  })).filter(tool => tool.name);
}
