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

// ---- Proof that something was actually SENT ------------------------------
// Evidence above is for a READ: anything a person could look up. It is not
// enough to mark a purchase-order email sent, because an id, a url or a line
// of prose is also what a server returns for a draft it saved, a message it
// queued, or a row it created. Marking a PO sent on that is a lie SILO would
// tell with a straight face.
//
// So a send is only confirmed by a PROVIDER MESSAGE ID -- the identifier a
// mail provider mints for a message it has accepted -- under a result that
// does not itself say the send did not happen. Everything else, including a
// server that answers "ok" with no id, is left UNCONFIRMED: the attempt
// stands, the PO stays where it was, and a person is told to check the
// mailbox. Ambiguity is not failure and it is certainly not success.
const MESSAGE_ID_KEYS = [
  'message_id', 'messageId', 'messageID',
  'provider_message_id', 'providerMessageId',
  'rfc822_message_id', 'rfc822MessageId',
  'internet_message_id', 'internetMessageId',
  'sent_message_id', 'sentMessageId',
  'email_id', 'emailId', 'mail_id', 'mailId',
];
// A value that says the far side did NOT send, whatever else it returned.
const NOT_SENT_STATES = ['draft', 'drafted', 'queued', 'queueing', 'pending', 'scheduled',
  'scheduling', 'not_sent', 'notsent', 'failed', 'failure', 'error', 'rejected', 'bounced',
  'cancelled', 'canceled', 'simulated', 'dry_run'];
const DENIES_SEND = (node) => {
  for (const key of ['sent', 'delivered', 'success', 'ok', 'accepted']) {
    if (node[key] === false) return `the server reported ${key} = false`;
  }
  for (const key of ['status', 'state', 'result', 'disposition']) {
    const value = node[key];
    if (typeof value === 'string' && NOT_SENT_STATES.includes(value.trim().toLowerCase())) {
      return `the server reported ${key} = "${value.trim()}"`;
    }
  }
  return null;
};

// The server saying, in its own words, that the message went out. A tool
// NAME is not this: "send_message" is what was asked for, not what happened.
const SENT_STATES = ['sent', 'delivered', 'accepted', 'ok', 'success', 'succeeded', 'complete', 'completed'];
const AFFIRMS_SEND = (node) => {
  for (const key of ['sent', 'delivered', 'accepted']) {
    if (node[key] === true) return `${key} = true`;
  }
  for (const key of ['status', 'state', 'disposition', 'result']) {
    const value = node[key];
    if (typeof value === 'string' && SENT_STATES.includes(value.trim().toLowerCase())) {
      return `${key} = "${value.trim()}"`;
    }
  }
  // Gmail and Outlook answer with the message's own folder labels.
  for (const key of ['labelIds', 'label_ids', 'labels', 'folders']) {
    const value = node[key];
    if (!Array.isArray(value)) continue;
    const names = value.filter(v => typeof v === 'string').map(v => v.trim().toUpperCase());
    if (names.includes('DRAFT')) continue;
    if (names.includes('SENT') || names.includes('SENTITEMS') || names.includes('SENT ITEMS')) {
      return `${key} contains SENT`;
    }
  }
  return null;
};

export function pickSendProof({ structured } = {}) {
  if (!structured || typeof structured !== 'object') {
    return { ok: false, reason: 'the server returned no structured result, only prose' };
  }
  let messageId = null;      // from a key that names a message identifier
  let anyId = null;          // a plain id, which only counts beside an affirmation
  let affirmed = null;       // the server saying, in its own words, that it sent
  let denial = null;
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (!Array.isArray(node)) {
      denial = denial || DENIES_SEND(node);
      affirmed = affirmed || AFFIRMS_SEND(node);
      for (const key of MESSAGE_ID_KEYS) {
        const value = node[key];
        if (!messageId && typeof value === 'string' && value.trim()) messageId = value.trim();
        if (!messageId && typeof value === 'number' && Number.isFinite(value)) messageId = String(value);
      }
      if (!anyId && typeof node.id === 'string' && node.id.trim()) anyId = node.id.trim();
      if (!anyId && typeof node.id === 'number' && Number.isFinite(node.id)) anyId = String(node.id);
    }
    for (const value of Array.isArray(node) ? node : Object.values(node)) {
      if (value && typeof value === 'object') walk(value, depth + 1);
    }
  };
  walk(structured, 0);
  // A denial wins over any id: a saved draft has an id too.
  if (denial) return { ok: false, reason: denial };
  const id = messageId || anyId;
  if (!affirmed && !id) {
    return { ok: false, reason: 'the server neither said it sent anything nor returned a message id' };
  }
  if (!affirmed) {
    return { ok: false, reason: 'the server returned an id but never said the message was sent, and an id is also what a saved draft has' };
  }
  if (!id) {
    return { ok: false, reason: 'the server said it sent the message but returned no message id to look it up by' };
  }
  return { ok: true, messageId: id.slice(0, 500), affirmed };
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
  return { ...summary, evidence: pickEvidence(summary), proof: pickSendProof(summary) };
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
