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
// JSON-RPC messages. And two shapes of CONFIRMATION, for the same reason: a
// server that pushes its question down the open call, and a stateless one that
// answers the call with the question and takes the answer on a replay. See
// requestMeta and callTool.

// TWO DIALECTS, AND WHY A SERVER MUST NOT BE SPOKEN TO IN BOTH AT ONCE.
//
// The older revisions open with a handshake: `initialize`, a session id in a
// header, `notifications/initialized`, then calls. The newer one has no
// handshake at all -- it is stateless, and every request carries who the
// client is and what it can do in `params._meta`.
//
// They do not mix, and a strict server says so. The first version of this
// negotiation asked for the NEW revision in the OLD handshake's header and a
// real server answered:
//
//   -32020 "Bad Request: the request headers and body disagree: an initialize
//    request (legacy handshake) was sent with a modern MCP-Protocol-Version
//    header"
//
// (measured 2026-12-07, and it broke a vendor that had been working). So the
// handshake is always spoken in the OLD dialect, and the dialect for everything
// after it is whatever THAT SERVER answered with -- not what SILO prefers. A
// server that refuses the handshake outright is a new-dialect server, which is
// exactly what having no handshake looks like from the outside.
const MODERN_PROTOCOL_VERSION = '2026-07-28';
const LEGACY_PROTOCOL_VERSION = '2025-06-18';
// The default header: the handshake's own dialect, because the handshake is
// the first thing any connection sends.
const PROTOCOL_VERSION = LEGACY_PROTOCOL_VERSION;

// The code a server answers when the client did not declare what it can do.
// Measured on a real server, 2026-12-07, beside `requiredCapabilities`.
const MISSING_CAPABILITY_CODE = -32021;

/** Revisions are dated, so they sort. Anything from the stateless revision
 *  onwards speaks the new dialect. */
function isModern(version) {
  return typeof version === 'string' && version >= MODERN_PROTOCOL_VERSION;
}
const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

// What SILO tells a server it can do. `elicitation` is the server's way of
// asking the person something in the middle of a tool call, and a server may
// make it a CONDITION of acting: Google's Gmail server refuses every send
// outright, before doing anything, with
//
//   -32021 ... requiredCapabilities: { elicitation: { form: {} } }
//   "This action requires user confirmation, which this client does not
//    support."
//
// (measured 2026-12-07, on a real forward). Note the shape: `form` INSIDE
// elicitation, which is narrower than the bare `elicitation: {}` of the spec
// and is what that server asks for by name. Declaring it is a promise SILO
// keeps in `answerElicitation` below -- it is answered from the approval the
// person already gave on the card, and anything that approval does not cover
// is DECLINED rather than filled in on their behalf.
export const CLIENT_CAPABILITIES = { elicitation: { form: {} } };
const CLIENT_INFO = { name: 'SILO', version: '1' };

// WHY THE SAME THING IS SAID TWICE, on the handshake and on every request.
//
// #1573, #1575 and #1580 declared the capability above in `initialize` and the
// real server still refused every send with the very error quoted above. The
// reason, from Google's own guide (developers.google.com/workspace/guides/
// mcp-elicitation, read 2026-12-07): those servers are STATELESS. They hold no
// session, so a handshake tells them nothing, and they require the client's
// capabilities on EVERY `tools/list` and `tools/call`, inside `params._meta`,
// under these three reverse-DNS keys.
//
// It is additive for everyone else: `_meta` is the spec's own place for
// out-of-band fields and a server that does not read it ignores it. So it goes
// on every call rather than on calls to one vendor, and nothing here knows a
// vendor's name.
function requestMeta(protocolVersion) {
  return {
    'io.modelcontextprotocol/protocolVersion': protocolVersion || PROTOCOL_VERSION,
    'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
    'io.modelcontextprotocol/clientCapabilities': CLIENT_CAPABILITIES,
  };
}

export class McpError extends Error {
  constructor(message, { kind = 'error', status = null, data = null, phase = 'connect', preflight = false } = {}) {
    super(message);
    this.name = 'McpError';
    // 'refused' -- the server said no (auth, unknown tool, bad arguments).
    // 'timeout' -- we do not know whether it acted. Never retried silently.
    // 'error'   -- everything else.
    this.kind = kind;
    this.status = status;
    this.data = data;
    // WHETHER THE SERVER JUDGED THE REQUEST BEFORE RUNNING THE TOOL.
    //
    // True only for a refusal of the REQUEST -- an HTTP status, or a JSON-RPC
    // `error` in place of a result. A tool that ran and reported a failure
    // answers with a RESULT carrying `isError`, which is not this: by then it
    // may have sent an email. Only a preflight refusal may be re-sent, which
    // is what the dialect retry in callTool rests on (review of #1594: a
    // sending tool whose own failure text mentioned form elicitation would
    // otherwise have been called a second time).
    this.preflight = preflight === true;
    // WHERE it broke, which decides whether "nothing was sent" is a fact or a
    // guess. 'connect' is before the tool call left SILO, so nothing was sent.
    // 'call' is after it went out: a mailbox can accept a message and then
    // drop the response, so only the far side knows.
    this.phase = phase;
  }
}

// An SSE body can carry several messages; the one we want is the response to
// our id. Anything else (notifications, pings) is ignored rather than treated
// as an answer.
export function parseRpcBody(text, contentType, id) {
  const bodies = [];
  if (/text\/event-stream/i.test(contentType || '')) {
    for (const chunk of String(text).replace(/\r\n/g, '\n').split(/\n\n+/)) {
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

// ---- Elicitation ----------------------------------------------------------
//
// A server may stop in the middle of a tool call and ask the person a
// question -- "really send this?" -- as a JSON-RPC request back to the client.
// SILO has already asked: nothing reaches a tool call that the person has not
// approved on a card showing the recipient, the subject and the body. So the
// form is answered FROM THAT APPROVAL, and the rule is narrow on purpose:
//
//   * a field the approved arguments already answer is answered with that
//     value, and only that value;
//   * ONE yes/no field whose WHOLE NAME is a confirmation word -- the thing
//     the person pressed Approve to say -- is answered yes. A form asking for
//     two confirmations is asking for a second decision, and gets neither;
//   * a field that is neither, and that the server requires, DECLINES the
//     whole form. SILO does not invent an answer on a person's behalf, and a
//     decline is a refusal the person can read, not a silent send.
//
// The decline carries the field names, so the first time a server asks for
// something new its question is in the error rather than lost.

// The ONLY field names SILO will answer yes to on its own. A whole name, after
// separators are dropped -- never a substring, never the title, never the
// description.
//
// Review of #1573 found the first version far too wide: it matched any boolean
// whose name OR DESCRIPTION contained "send", so a form carrying
// `send_copy_to_other_address` beside `confirm` would have had BOTH ticked
// true, and the server would then have done more than the person approved.
// "send" is gone for that reason, and so is reading the prose: a server's
// description is the server's words, and a yes must rest on something
// narrower than wording SILO does not control.
// Review cycle 2 of #1575 narrowed this again, and rightly: `consent`,
// `agree`, `accept` and `acknowledge` are agreement to SOMETHING ELSE -- terms,
// or sharing the recipient with another service -- and a card that approved a
// send never approved those. Only words that mean "yes, make THIS call" are
// left. A form carrying two of them is not a press either; see below.
const CONFIRMATION_FIELDS = new Set([
  'confirm', 'confirmed', 'confirmation', 'isconfirmed', 'userconfirmed',
  'approve', 'approved', 'proceed', 'ok', 'yes',
]);

const normalise = (name) => String(name || '').replace(/[^a-z0-9]/gi, '').toLowerCase();

/** Which approved argument answers this field, if any. Servers name a field
 *  `to`, `To`, `to_email` or `toEmail` for the same thing, so the comparison
 *  ignores case and the separators, and never guesses beyond that. */
function approvedValueFor(name, approved) {
  if (!approved || typeof approved !== 'object') return undefined;
  const want = String(name || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (!want) return undefined;
  for (const [key, value] of Object.entries(approved)) {
    if (String(key).replace(/[^a-z0-9]/gi, '').toLowerCase() === want) return value;
  }
  return undefined;
}

/**
 * The answer to one elicitation request.
 *
 * `approved` is the argument object the person approved -- the same object
 * the tool call carries, no more. Returns the `result` of the JSON-RPC
 * response: { action: 'accept', content } or { action: 'decline' }, and the
 * reason alongside it for the caller to report.
 */
export function answerElicitation({ params, approved }) {
  const schema = params?.requestedSchema;
  const properties = schema && typeof schema.properties === 'object' ? schema.properties : {};
  const required = Array.isArray(schema?.required) ? schema.required.map(String) : [];
  const names = Object.keys(properties);

  // A form with nothing to fill is the server asking for a press and nothing
  // else. The press happened, on the card.
  const content = {};
  const unanswerable = [];
  const confirmations = [];

  for (const name of names) {
    const field = properties[name] || {};
    const fromApproval = approvedValueFor(name, approved);
    if (fromApproval !== undefined && fromApproval !== null && fromApproval !== '') {
      content[name] = fromApproval;
      continue;
    }
    // The one thing SILO answers that the approved arguments do not carry: the
    // press itself. A boolean whose WHOLE NAME is a confirmation word, and
    // nothing else. `send_copy_to_other_address` is not that, and neither is a
    // field whose description merely talks about confirming.
    //
    // AND ONLY ONE OF THEM. A press is one yes. Where a form asks for two
    // confirmations, one of them is a second decision -- the reviewer's case
    // was `confirm` beside a `consent` to share the recipient with another
    // service -- and SILO cannot tell which is the press, so it answers
    // neither and the required ones decline below.
    if (field.type === 'boolean' && CONFIRMATION_FIELDS.has(normalise(name))) {
      if (confirmations.length) {
        // A second one invalidates the first, which may already be in content.
        delete content[confirmations[0]];
      }
      confirmations.push(name);
      if (confirmations.length === 1) content[name] = true;
      else if (required.includes(name) || required.includes(confirmations[0])) {
        for (const extra of confirmations) {
          if (required.includes(extra) && !unanswerable.includes(extra)) unanswerable.push(extra);
        }
      }
      continue;
    }
    // An enum of one used to be filled here, on the reasoning that it is not a
    // choice. It is: `audience: ["all"]` is one option and a decision nobody
    // made. Removed in review of #1573 -- a required one goes to the decline
    // below, where a person can see what was asked.
    if (field.default !== undefined && !required.includes(name)) {
      continue;
    }
    if (required.includes(name)) unanswerable.push(name);
  }

  if (unanswerable.length) {
    return {
      result: { action: 'decline' },
      declined: true,
      reason: `the server asked for something the approval did not cover (${unanswerable.join(', ')}), so SILO declined rather than answer for you`,
    };
  }
  return { result: { action: 'accept', content }, declined: false, reason: null };
}

// A CHOICE THAT IS NOT A NEW DECISION.
//
// The stateless shape asks its question as an enum rather than a tick: one
// property whose options are, in the wild, "allow once", "always allow for
// these recipients", "always allow this tool" and "don't allow". Only the
// FIRST of those is the press the person already made on the card. The
// "always" ones are a standing permission at the server, for calls nobody has
// seen yet, and SILO must never grant one on a person's behalf -- that is the
// same rule as the one-yes rule above, applied to a list instead of a boolean.
const DENY_OPTION = /(deny|decline|refus|reject|cancel|never|block|don'?t\s*allow|not\s*now)/i;
const ALWAYS_OPTION = /(always|every|all\b|future|remember|session|don'?t\s*ask)/i;
const ALLOW_OPTION = /(allow|approve|confirm|proceed|accept|continue|yes|ok\b)/i;
const ONCE_OPTION = /(once|single|this\s*time|just\s*this)/i;

/** The options of an enum property, each as the value and the words a person
 *  would read beside it. Both `enum` + `enumNames` and `oneOf` are in use. */
function optionsOf(field) {
  if (!field || typeof field !== 'object') return [];
  if (Array.isArray(field.enum)) {
    const names = Array.isArray(field.enumNames) ? field.enumNames : [];
    return field.enum
      .map((value, index) => ({ value, label: typeof names[index] === 'string' ? names[index] : '' }))
      .filter(option => typeof option.value === 'string' && option.value);
  }
  if (Array.isArray(field.oneOf)) {
    return field.oneOf
      .map(option => ({
        value: option && typeof option.const === 'string' ? option.const : '',
        label: option && typeof option.title === 'string' ? option.title : '',
      }))
      .filter(option => option.value);
  }
  return [];
}

/**
 * Which option means "yes, this once", or nothing.
 *
 * Deny and "always" options are dropped first -- `DENY_ONCE` says once and is
 * still a no, so the order matters. What is left must be unambiguous: one
 * option, or exactly one that says once. Two equal allows are a decision SILO
 * cannot make, so it answers none and the caller declines.
 */
export function pickAllowOnce(field) {
  const options = optionsOf(field);
  const words = (option) => `${option.value} ${option.label}`;
  const candidates = options.filter((option) => {
    const text = words(option);
    return ALLOW_OPTION.test(text) && !DENY_OPTION.test(text) && !ALWAYS_OPTION.test(text);
  });
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0].value;
  const once = candidates.filter(option => ONCE_OPTION.test(words(option)));
  return once.length === 1 ? once[0].value : null;
}

/**
 * The answers to a stateless server's `inputRequests`, as the replay carries
 * them: `{ [key]: { action: 'accept', content } }`.
 *
 * Every request must be answerable or the whole call declines, because a
 * half-answered form is a call the person did not approve. A form whose
 * decision field is an enum is answered by `pickAllowOnce`; any other shape
 * falls to `answerElicitation`, so the one-yes rule and the "declines what the
 * approval did not cover" rule hold for both shapes.
 */
export function answerInputRequests({ inputRequests, approved }) {
  const requests = inputRequests && typeof inputRequests === 'object' ? inputRequests : {};
  const keys = Object.keys(requests);
  if (!keys.length) {
    return { inputResponses: null, declined: true, reason: 'the server asked for something without saying what, so SILO declined rather than answer for you' };
  }
  const inputResponses = {};
  for (const key of keys) {
    const request = requests[key] || {};
    if (request.method && request.method !== 'elicitation/create') {
      return {
        inputResponses: null,
        declined: true,
        reason: `the server asked SILO for ${String(request.method).slice(0, 60)}, which SILO cannot answer, so nothing was sent`,
      };
    }
    const params = request.params || {};
    const schema = params.requestedSchema;
    const properties = schema && typeof schema.properties === 'object' ? schema.properties : {};
    const names = Object.keys(properties);
    const decisionName = names.find(name => optionsOf(properties[name]).length) || null;

    if (decisionName && names.length === 1) {
      const chosen = pickAllowOnce(properties[decisionName]);
      if (!chosen) {
        const offered = optionsOf(properties[decisionName]).map(option => option.value).join(', ');
        return {
          inputResponses: null,
          declined: true,
          reason: `the server offered no plain one-time yes (${offered || 'no options given'}), so SILO declined rather than choose a standing permission for you`,
        };
      }
      inputResponses[key] = { action: 'accept', content: { [decisionName]: chosen } };
      continue;
    }
    if (decisionName) {
      // A choice beside other fields: the other fields may be answerable from
      // the approval, but the choice is the one thing that must not be guessed
      // at alongside them, so this stays a decline until a real server shows
      // the shape.
      return {
        inputResponses: null,
        declined: true,
        reason: `the server asked for a choice (${decisionName}) together with other fields, so SILO declined rather than answer for you`,
      };
    }
    const answer = answerElicitation({ params, approved });
    if (answer.declined) return { inputResponses: null, declined: true, reason: answer.reason };
    inputResponses[key] = answer.result;
  }
  return { inputResponses, declined: false, reason: null };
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
  // A message filed under DRAFT was saved, not sent -- whatever else is said.
  for (const key of ['labelIds', 'label_ids', 'labels', 'folders']) {
    const value = node[key];
    if (Array.isArray(value) && value.some((v) => typeof v === 'string' && /^drafts?$/i.test(v.trim()))) {
      return `the server filed it under ${key} = DRAFT`;
    }
  }
  return null;
};

// The server saying, in its own words, that the message went out. A tool
// NAME is not this: "send_message" is what was asked for, not what happened.
// Send-specific, and nothing else. "ok", "success" and "completed" were in
// this list and are not any more (review, 2026-12-05): a server returns those
// for saving a draft, for scheduling, for creating a row. They say an
// OPERATION finished, not that a message left the building.
const SENT_STATES = ['sent', 'delivered', 'accepted'];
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

// Some servers answer in PROSE and nothing else. Resend's hosted MCP is one:
// its send-email returns a single text block, `Email sent successfully!
// {"id":"..."}`, and sets no structuredContent at all. Refusing that outright
// would mean no send through it could ever be recorded, so the text is read --
// under the same rule, not a weaker one. The SAME result must say the message
// was sent and carry the id to look it up by, and because prose has no field
// names to lean on it is held to three conditions instead of two:
//
//   1. an explicit send phrase -- not the bare word "sent", which appears in
//      "failed to send" and in a tool's own name;
//   2. no word ANYWHERE in the text that denies a send (draft, queued,
//      scheduled, failed...). In prose there is no telling which clause a
//      word belongs to, so any of them refuses the whole thing;
//   3. an id, from that same text.
const TEXT_AFFIRMS_SEND = /(?:\bsent\s+successfully\b|\bsuccessfully\s+sent\b|\b(?:e-?mail|message|mail)\s+(?:has\s+been\s+|was\s+)?sent\b|\bdelivered\s+(?:to|successfully)\b)/i;
// The queue family is spelled every way a provider spells it, because
// "Message sent to queue. {id}" both affirms and carries an id, and a queue is
// not a send (review, 2026-12-05).
const TEXT_DENIES_SEND = /\b(?:draft|drafted|queue[sd]?|queuing|queueing|enqueued?|enqueuing|pending|scheduled|scheduling|not\s+sent|fail(?:ed|ure)?|error|rejected|bounced|cancell?ed|simulated|dry\s*run|unable|awaiting|will\s+be\s+sent|would\s+have)\b/i;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const RFC822_RE = /<[^\s<>@]+@[^\s<>@]+>/;

export function pickSendProof({ text, structured } = {}) {
  if (!structured || typeof structured !== 'object') {
    return proofFromText(text);
  }
  const idIn = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 4) return null;
    if (!Array.isArray(node)) {
      for (const key of MESSAGE_ID_KEYS) {
        const value = node[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      }
      if (typeof node.id === 'string' && node.id.trim()) return node.id.trim();
      if (typeof node.id === 'number' && Number.isFinite(node.id)) return String(node.id);
    }
    for (const value of Array.isArray(node) ? node : Object.values(node)) {
      const hit = idIn(value, depth + 1);
      if (hit) return hit;
    }
    return null;
  };

  let proof = null;      // an id found WITH the confirmation that named it
  let affirmed = null;
  let sawId = false;
  let denial = null;
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (!Array.isArray(node)) {
      denial = denial || DENIES_SEND(node);
      const says = AFFIRMS_SEND(node);
      if (says && !proof) {
        // The id has to come from the SAME result that said it sent -- the
        // object carrying the confirmation, or something inside it. An id
        // sitting in an unrelated corner of the payload proves nothing about
        // this send.
        const id = idIn(node);
        if (id) { proof = id; affirmed = says; }
        else affirmed = affirmed || says;
      }
      if (!sawId && idIn(node, 4)) sawId = true;
    }
    for (const value of Array.isArray(node) ? node : Object.values(node)) {
      if (value && typeof value === 'object') walk(value, depth + 1);
    }
  };
  walk(structured, 0);
  sawId = sawId || Boolean(idIn(structured));

  // A denial wins over any id: a saved draft has an id too.
  if (denial) return { ok: false, reason: denial };
  if (!affirmed && !sawId) {
    return { ok: false, reason: 'the server neither said it sent anything nor returned a message id' };
  }
  if (!affirmed) {
    // The id travels with the refusal: a vendor whose send tool returns an id
    // ONLY once the message has gone (silo_mcp_catalog.sent_on_id, data) is
    // judged by the caller, never here.
    return { ok: false, reason: 'the server returned an id but never said the message was SENT -- a generic success is also what a saved draft gets', unaffirmedId: (idIn(structured) || '').slice(0, 500) || null };
  }
  if (!proof) {
    return { ok: false, reason: 'the server said it sent the message but gave no message id in the same result to look it up by' };
  }
  return { ok: true, messageId: proof.slice(0, 500), affirmed };
}

// The prose channel, under the rule above. Exported for its own tests.
export function proofFromText(text) {
  const body = String(text || '').trim();
  if (!body) {
    return { ok: false, reason: 'the server returned nothing at all -- no structured result and no text' };
  }
  const denial = body.match(TEXT_DENIES_SEND);
  if (denial) {
    return { ok: false, reason: `the server's answer says "${denial[0]}", which is not a send` };
  }
  if (!TEXT_AFFIRMS_SEND.test(body)) {
    return {
      ok: false,
      reason: 'the server returned no structured result, and its text never says the message was sent',
    };
  }
  const id = idInText(body);
  if (!id) {
    return {
      ok: false,
      reason: 'the server said it sent the message but its answer carries no id to look the message up by',
    };
  }
  return { ok: true, messageId: id.slice(0, 500), affirmed: 'the text says it sent, and carries an id' };
}

// ---- Proof that a RECORD now exists -------------------------------------
//
// The same job as pickSendProof, for a capability that creates something
// rather than sending something, and it is a DIFFERENT question: no tracker
// says "sent successfully", and the thing a person wants back is the link.
//
// What counts: an identifier, or a URL, for the record -- under a result that
// does not say the write did not happen. A denial still disqualifies, for the
// same reason it does for a send: a server that answers "validation failed,
// here is the id of the thing you tried to attach it to" must not be read as
// proof. And where SILO put a marker into the write, the marker must come back
// in the result, or the id SILO is about to store may belong to another record
// entirely.
const RECORD_URL_KEYS = ['url', 'html_url', 'htmlUrl', 'web_url', 'webUrl', 'link', 'permalink', 'uri', 'browse_url'];

// A DENIAL IS A FIELD, NOT A WORD. This used to search the whole serialised
// payload for "error", "failed", "invalid" and the like -- which is text a
// record legitimately contains: a tracker that successfully creates an issue
// called "Fix login error" and echoes its own title would have been read as a
// certain failure, the action settled as failed, and a later ask free to
// create a second one (found in review, PR #1548). So a server now has to SAY
// so, in a field meant for saying so.
const FAILED_STATUS = /^(?:fail(?:ed|ure)?|error(?:ed)?|rejected|refused|denied|invalid|cancell?ed|not_created|notcreated)$/i;
const DENIAL_KEYS = new Set(['iserror', 'error', 'errors', 'errormessage', 'error_message', 'errorcode', 'error_code', 'userErrors'.toLowerCase()]);
const NEGATED_KEYS = new Set(['success', 'ok', 'created', 'succeeded', 'iscreated', 'is_created']);
const STATUS_KEYS = new Set(['status', 'state', 'outcome', 'result_status', 'resultstatus']);

function explicitDenial(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 4) return null;
  if (Array.isArray(node)) {
    for (const value of node) {
      const found = explicitDenial(value, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const [key, value] of Object.entries(node)) {
    const name = key.toLowerCase();
    if (DENIAL_KEYS.has(name)) {
      if (value === true) return `${key}: true`;
      if (typeof value === 'string' && value.trim()) return `${key}: ${value.trim().slice(0, 120)}`;
      if (Array.isArray(value) && value.length) return `${key} (${value.length})`;
      if (value && typeof value === 'object' && Object.keys(value).length) {
        const message = typeof value.message === 'string' ? value.message : null;
        return message ? `${key}: ${message.slice(0, 120)}` : key;
      }
    }
    if (NEGATED_KEYS.has(name) && value === false) return `${key}: false`;
    if (STATUS_KEYS.has(name) && typeof value === 'string' && FAILED_STATUS.test(value.trim())) {
      return `${key}: ${value.trim()}`;
    }
  }
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') {
      const found = explicitDenial(value, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

// In PROSE there are no fields, so the only safe reading is a phrase about the
// operation not happening -- "could not create", "not created", "validation
// failed". A bare word is deliberately not here, and this is consulted ONLY
// when no record carrying SILO's marker was found: a confirmed record beats a
// turn of phrase anywhere in the answer.
const TEXT_DENIES_RECORD = new RegExp([
  String.raw`\b(?:could\s+not|couldn'?t|cannot|can'?t|unable\s+to|failed\s+to|did\s+not|didn'?t|was\s+not|were\s+not)\s+(?:\w+\s+){0,2}(?:creat\w*|add\w*|open\w*|filed?|record\w*|sav\w*|insert\w*)`,
  String.raw`\bnot\s+created\b`,
  String.raw`\bnothing\s+was\s+created\b`,
  String.raw`\bvalidation\s+(?:failed|error)\b`,
  String.raw`\bdry[\s-]*run\b`,
  String.raw`\bsimulated\b`,
].join('|'), 'i');
const URL_IN_TEXT = /https?:\/\/[^\s<>"')]+/;

export function pickRecordProof({ text, structured } = {}, { marker = null } = {}) {
  const body = String(text || '');
  const blob = structured ? JSON.stringify(structured) : '';

  // CERTAIN, and only from a field meant to carry it: the server itself said
  // the write did not happen. The caller needs that difference, because an
  // unknown must not be retried and this may be.
  const stated = explicitDenial(structured);
  if (stated) {
    return { ok: false, certain: true, reason: `the server's answer says ${stated}, so SILO did not record it as created` };
  }

  // THE SAME RECORD, not merely the same answer. A server may list several
  // records -- the one it created plus ones it matched, or a parent and its
  // children -- and taking the id off one while the marker sits on another
  // would hand the person a link to somebody else's record and settle this as
  // done. So each object is scored on its own: an id or a link from its own
  // keys, and the marker inside ITS subtree.
  const candidates = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (!Array.isArray(node)) {
      let nodeUrl = null;
      let nodeId = null;
      for (const key of RECORD_URL_KEYS) {
        const value = node[key];
        if (!nodeUrl && typeof value === 'string' && /^https?:\/\//i.test(value.trim())) nodeUrl = value.trim();
      }
      for (const key of ['id', 'identifier', 'key', 'number', 'record_id', 'recordId', 'issue_id', 'issueId']) {
        const value = node[key];
        if (nodeId) break;
        if (typeof value === 'string' && value.trim()) nodeId = value.trim();
        else if (typeof value === 'number' && Number.isFinite(value)) nodeId = String(value);
      }
      if (nodeId || nodeUrl) {
        let carriesMarker = !marker;
        if (marker) {
          try {
            carriesMarker = JSON.stringify(node).includes(marker);
          } catch {
            carriesMarker = false;   // circular: cannot prove it, so it does not count
          }
        }
        candidates.push({ depth, id: nodeId, url: nodeUrl, carriesMarker });
      }
    }
    for (const value of Array.isArray(node) ? node : Object.values(node)) {
      if (value && typeof value === 'object') walk(value, depth + 1);
    }
  };
  walk(structured, 0);

  const urlInText = body.match(URL_IN_TEXT);
  const idFromText = idInText(body);
  // Does this answer NAME a record at all? If it does, nothing in its prose
  // can make non-creation certain: the words belong to the record, not to the
  // operation. "Validation failed in auth flow" is a perfectly good issue
  // title, and reading it as a refusal settles the action FAILED -- which is
  // not an open state, so the next ask would create a duplicate (cycle 2).
  const namesRecord = candidates.length > 0 || Boolean(urlInText) || Boolean(idFromText);

  // A phrase about the operation not happening. Read from the TEXT only --
  // structured fields say so in fields, which is what explicitDenial is for --
  // and only where this answer names no record at all.
  const proseDenial = () => {
    if (namesRecord) return null;
    const phrase = TEXT_DENIES_RECORD.exec(body);
    return phrase
      ? { ok: false, certain: true, reason: `the server's answer says "${phrase[0]}", so SILO did not record it as created` }
      : null;
  };

  // A marker SILO wrote into the record is the one thing that ties the id in
  // this answer to the write SILO just made. Where there is one, it is
  // required: without it this could be any record the server felt like
  // mentioning.
  const markerInText = Boolean(marker) && body.includes(marker);
  const markerInBlob = Boolean(marker) && blob.includes(marker);
  if (marker && !markerInText && !markerInBlob) {
    return proseDenial()
      || { ok: false, reason: 'the answer does not carry the reference SILO put into that record, so SILO cannot tell which record it describes' };
  }

  let id = null;
  let url = null;

  // The most specific record that carries the marker: deepest wins, because a
  // shallow node's subtree contains every record in the answer.
  const matching = candidates.filter(c => c.carriesMarker).sort((a, b) => b.depth - a.depth)[0] || null;
  if (matching) {
    id = matching.id;
    url = matching.url;
    // A record that gave only one of the two can still borrow the other from
    // ITS OWN subtree, which is where a nested `{id, url}` pair lives.
    if (!url || !id) {
      for (const other of candidates) {
        if (!other.carriesMarker || other.depth < matching.depth) continue;
        if (!url && other.url) url = other.url;
        if (!id && other.id) id = other.id;
      }
    }
  } else if (marker && candidates.length) {
    // The marker is in the answer but not on any record the answer identifies.
    // That is not proof of this write: it is unknown, and the caller must look
    // rather than create a second one.
    return {
      ok: false,
      reason: `the answer names a record but the reference ${marker} is not on it, so SILO cannot tell that this is the record it asked for`,
    };
  } else if (!marker) {
    const first = candidates.sort((a, b) => b.depth - a.depth)[0] || null;
    if (first) {
      id = first.id;
      url = first.url;
    }
  }

  // Prose only: there is no structure to attribute, so the marker and the id
  // being in the same answer is all there is -- and the answer is one record's
  // receipt. A structured payload was handled above and never falls here.
  if (!id && !url && (!structured || !candidates.length)) {
    if (marker && !markerInText) {
      return { ok: false, reason: `the answer names no record carrying the reference ${marker}` };
    }
    if (urlInText) url = urlInText[0];
    if (!id) id = idFromText;
  }

  if (!id && !url) {
    // Nothing to point at, so a phrase about the operation not happening is
    // worth reading: there is nothing else it could be describing.
    return proseDenial()
      || { ok: false, reason: 'the server did not say what it created or where to find it' };
  }
  return {
    ok: true,
    externalId: id ? id.slice(0, 200) : null,
    externalUrl: url ? url.slice(0, 1000) : null,
    // What goes in the run row: the link where there is one, because that is
    // what a person actually opens.
    evidence: (url || id).slice(0, 500),
  };
}

// An id out of prose: a JSON object embedded in the line first (that is what
// the provider itself wrote), then a bare message id, then a UUID.
function idInText(body) {
  for (const blob of body.match(/\{[^{}]*\}/g) || []) {
    let parsed;
    try { parsed = JSON.parse(blob); } catch { continue; }
    if (!parsed || typeof parsed !== 'object') continue;
    for (const key of [...MESSAGE_ID_KEYS, 'id']) {
      const value = parsed[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
  }
  const rfc = body.match(RFC822_RE);
  if (rfc) return rfc[0];
  const uuid = body.match(UUID_RE);
  if (uuid) return uuid[0];
  return null;
}

// THE NEW DIALECT SAYS THE REQUEST TWICE, AND REFUSES ONE THAT DOES NOT.
//
// Measured 2026-12-08 against a real stateless server, with no credential
// (its tool list is public). With the modern revision in the version header:
//
//   version header alone                          -> 400 -32020 "Header mismatch"
//   + mcp-method equal to the body's method       -> 200 for tools/list
//   tools/call with mcp-method but no mcp-name    -> 400 -32020 "Header mismatch"
//   + mcp-name equal to params.name               -> past the header check
//   + mcp-name naming a DIFFERENT tool            -> 400 -32020 "Header mismatch"
//
// So the server routes on the headers and checks them against the body. Found
// live: a forward card was refused for capabilities, promoted to the new
// dialect exactly as designed, and then failed on this.
//
// NEVER in the old dialect. A server speaking it has not asked for these, and
// the last time a modern header went out beside a legacy body a vendor that
// had been working answered -32020 (#1587). Both headers are derived from the
// body that is being sent, so they cannot disagree with it.
export function modernRoutingHeaders(protocolVersion, body) {
  if (!isModern(protocolVersion)) return {};
  const method = typeof body?.method === 'string' ? body.method : '';
  if (!method) return {};
  const name = typeof body?.params?.name === 'string' ? body.params.name : '';
  return { 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) };
}

/** HOW A CREDENTIAL TRAVELS, which is a fact about the vendor and not about
 *  MCP. The spec's own transport says `Authorization: Bearer`, and that is
 *  what every OAuth sign-in produces -- so a plain string is exactly that and
 *  nothing changes for any server SILO already talks to.
 *
 *  Measured 2026-12-09, with no credential at all: one ERP answers an
 *  unauthenticated call by NAMING four headers it accepts, and a made-up
 *  value in each gets a DIFFERENT refusal -- "Invalid MCP OAuth credentials"
 *  for `Authorization: Bearer`, "Invalid MCP API key credentials" for
 *  `X-API-Key`. They are separate validators, so a customer's API key sent as
 *  a bearer token is refused no matter how right it is. Which header a server
 *  wants is therefore carried as data on its directory row and arrives here
 *  as `{ value, header }`.
 *
 *  A header TOKEN only, and never one THIS CLIENT SETS ITSELF. These headers
 *  are spread last, so a row naming `mcp-method` or `content-type` would not
 *  add a header -- it would overwrite one the protocol depends on, with the
 *  credential as its value, breaking every call and putting the secret in a
 *  field the far side logs as routing data. `authorization` is reserved for
 *  the same reason from the other side: a row asking for it would be
 *  rewriting the standard shape rather than naming an alternative to it.
 *  The database CHECK says the same; this is the backstop, because the only
 *  thing worse than refusing a bad header name is interpolating it into a
 *  request. Found in review. */
export const CLIENT_OWN_HEADERS = [
  'authorization', 'content-type', 'accept', 'mcp-session-id',
  'mcp-protocol-version', 'mcp-method', 'mcp-name',
];

export function credentialHeaders(token) {
  if (!token) return {};
  if (typeof token === 'string') return { authorization: `Bearer ${token}` };
  const value = typeof token?.value === 'string' ? token.value : '';
  if (!value) return {};
  const header = typeof token?.header === 'string' ? token.header.trim() : '';
  if (!header || CLIENT_OWN_HEADERS.includes(header.toLowerCase())
      || !/^[A-Za-z][A-Za-z0-9-]{1,40}$/.test(header)) {
    return { authorization: `Bearer ${value}` };
  }
  return { [header.toLowerCase()]: value };
}

/** A CREDENTIAL DOES NOT FOLLOW A SERVER TO ANOTHER ADDRESS. `fetch` follows
 *  a redirect by itself, and the Fetch standard's redirect algorithm drops
 *  only `Authorization` when the new address is a different origin -- every
 *  other header, `X-API-Key` among them, is carried across. So the moment a
 *  credential can travel in a header of the vendor's choosing, a redirect at
 *  the configured address becomes a way to hand that workspace's key to
 *  whatever origin the redirect names. The call is therefore made with
 *  `redirect: 'manual'`: a redirect to the SAME origin is followed here (a
 *  server moving `/mcp` to `/mcp/` is ordinary), a redirect anywhere else is
 *  refused without the credential ever being sent there, and a server that
 *  keeps redirecting is stopped rather than followed forever. Found in review
 *  of #1632, where the key header shipped without it.
 *
 *  Uniform for a bearer token too: an MCP endpoint that redirects a POST is
 *  anomalous whatever the credential looks like, and one rule has no path
 *  left behind. */
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
export const MAX_SAME_ORIGIN_REDIRECTS = 3;

function originOf(address) {
  try { return new URL(address).origin; } catch { return null; }
}

function redirectTarget(location, from) {
  if (!location) return null;
  try { return new URL(location, from).toString(); } catch { return null; }
}

/** `token` is either a string -- the bearer token, as it has always been --
 *  or `{ value, header }` for a server that wants it somewhere else. Every
 *  function between here and the caller passes it along untouched, so there
 *  is ONE place that decides how a credential is sent and no path can be
 *  left behind. */
async function rpc({ fetchImpl, url, token, body, timeoutMs, sessionId, phase = 'connect', onServerRequest = null, protocolVersion = PROTOCOL_VERSION }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let target = url;
  let hops = 0;
  for (;;) {
    try {
      response = await fetchImpl(target, {
        method: 'POST',
        headers: {
          ...JSON_HEADERS,
          'mcp-protocol-version': protocolVersion || PROTOCOL_VERSION,
          ...modernRoutingHeaders(protocolVersion || PROTOCOL_VERSION, body),
          ...credentialHeaders(token),
          ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'manual',
      });
    } catch (error) {
      clearTimeout(timer);
      const aborted = (error && (error.name === 'AbortError' || error.name === 'TimeoutError'));
      throw new McpError(
        aborted
          ? 'the server did not answer in time, so SILO does not know whether it acted'
          : `could not reach the server: ${String(error?.message || error)}`,
        { kind: aborted ? 'timeout' : 'error', phase });
    }

    if (!REDIRECT_STATUSES.includes(Number(response?.status))) break;
    const next = redirectTarget(response.headers?.get?.('location') || '', target);
    // A redirect naming nowhere is not a redirect SILO can follow; let the
    // ordinary path report whatever the server said.
    if (!next) break;
    if (originOf(next) !== originOf(target) || originOf(target) === null) {
      clearTimeout(timer);
      throw new McpError(
        'the server redirected this call to a different address, so SILO stopped rather than send this workspace\'s credential there',
        { kind: 'error', phase });
    }
    if (++hops > MAX_SAME_ORIGIN_REDIRECTS) {
      clearTimeout(timer);
      throw new McpError(
        'the server kept redirecting this call without answering it',
        { kind: 'error', phase });
    }
    target = next;
  }

  const contentType = response.headers?.get?.('content-type') || '';
  const nextSession = response.headers?.get?.('mcp-session-id') || sessionId || null;

  // A server that must ASK before it acts sends its question down this same
  // response and waits for the answer. Reading the body whole would wait with
  // it until the timeout, so when a handler is wired the stream is read as it
  // arrives. Without one, nothing changes: the body is read as before.
  //
  // THE DEADLINE STAYS ARMED UNTIL THE BODY IS DONE. Headers arriving is not
  // the server answering: a server that asks its question and then stalls
  // leaves `reader.read()` pending forever, and clearing the timer here -- as
  // the first version did, in a `finally` -- left the whole run in flight with
  // nothing to end it. Review of #1573.
  if (response.ok && onServerRequest && /text\/event-stream/i.test(contentType)) {
    try {
      const { message, text: streamed } = await readStreamFor({
        response, id: body.id, onServerRequest, signal: controller.signal,
      });
      if (message) return { message, sessionId: nextSession };
      // The stream ended without answering us. Fall through to the plain parse
      // of what did arrive, so the failure says what the server actually said.
      return {
        message: parseRpcBody(streamed, contentType, body.id),
        sessionId: nextSession,
      };
    } catch (error) {
      // A stream cut short by our own deadline is NOT "nothing happened": the
      // server had the call and may have acted on it, which is exactly what
      // `timeout` means everywhere else in this file.
      const aborted = controller.signal.aborted
        || (error && (error.name === 'AbortError' || error.name === 'TimeoutError'));
      if (aborted) {
        throw new McpError(
          'the server stopped partway through answering, so SILO does not know whether it acted',
          { kind: 'timeout', phase });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // THE DEADLINE COVERS THE BODY TOO, here as in the stream above. Headers are
  // not an answer: a server (or a proxy in front of one) that sends a status
  // and then stalls its body used to leave this await pending with the timer
  // already cleared, so nothing ever ended the call -- and a probe's short
  // wait was no wait at all. Review cycle 1 of #1614. Raced against the
  // signal rather than left to the body reader, because not every body
  // honours an abort.
  let text;
  try {
    text = await new Promise((resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (controller.signal.aborted) { onAbort(); return; }
      controller.signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve().then(() => response.text()).then(resolve, reject)
        .finally(() => controller.signal.removeEventListener('abort', onAbort));
    });
  } catch (error) {
    const aborted = controller.signal.aborted
      || (error && (error.name === 'AbortError' || error.name === 'TimeoutError'));
    throw new McpError(
      aborted
        ? 'the server stopped partway through answering, so SILO does not know whether it acted'
        : `could not read the server's answer: ${String(error?.message || error)}`,
      { kind: aborted ? 'timeout' : 'error', phase });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    // A status often carries a JSON-RPC error beside it, and THAT is the part
    // worth keeping: a code and a `data` the server chose, rather than prose.
    // Everything that decides whether a call may be sent again rests on it --
    // see asksForCapabilities, and review cycle 1 of #1597.
    let rpcError = null;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && parsed.error && typeof parsed.error === 'object') {
        rpcError = parsed.error;
      }
    } catch { /* a status with a non-JSON body says nothing more than itself */ }

    // 401/403 is the workspace's credential, not ours, and it is the one
    // failure the person can actually fix.
    throw new McpError(
      response.status === 401 || response.status === 403
        ? 'Sign in again to reconnect this app.'
        : `the server answered ${response.status}: ${text.slice(0, 300)}`,
      {
        kind: response.status >= 400 && response.status < 500 ? 'refused' : 'error',
        status: response.status,
        data: rpcError,
        phase,
        // The server answered with a status instead of a result. That alone is
        // NOT proof it did nothing -- see asksForCapabilities, which is what
        // actually decides whether a call may be re-sent.
        preflight: true,
      });
  }

  const message = parseRpcBody(text, contentType, body.id);
  return { message, sessionId: nextSession };
}

/** Reads an SSE body as it arrives, handing every server->client REQUEST to
 *  the handler and stopping at the response to `id`.
 *
 *  Two shapes are in the wild and both are served here. A server may keep this
 *  stream open, take the answer on a separate POST and finish the call here --
 *  in which case the message we want arrives below. Or it may end this stream
 *  at the question and answer the call on the POST that carries the reply --
 *  in which case the handler returns that message and it is used. */
export async function readStreamFor({ response, id, onServerRequest, signal = null }) {
  const reader = response.body?.getReader?.();
  if (!reader) return { message: null, text: await response.text() };
  // The request's own deadline reaches in here: `fetch` aborts the body with
  // the signal it was given, and where a test or a runtime does not, this
  // listener ends the read rather than waiting on a server that has stopped.
  const onAbort = () => { try { reader.cancel(); } catch { /* already finished */ } };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let seen = '';

  const take = (chunk) => {
    const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
    if (!data) return [];
    let parsed;
    try { parsed = JSON.parse(data); } catch { return []; }
    return Array.isArray(parsed) ? parsed : [parsed];
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        const piece = decoder.decode(value, { stream: true });
        buffer += piece;
        seen += piece;
      }
      // A frame ends at a blank line, and a server may write that line with
      // CRLF: both are legal SSE and only LF was recognised, so a CRLF server
      // would have waited forever for an answer this reader never sent.
      // Review of #1573.
      buffer = buffer.replace(/\r\n/g, '\n');
      let cut;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const chunk = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        for (const message of take(chunk)) {
          if (!message || typeof message !== 'object') continue;
          if (message.id === id) return { message, text: seen };
          // A request FROM the server: it carries a method and an id, and it
          // is waiting. A notification (method, no id) is not.
          if (message.method && message.id !== undefined && message.id !== null) {
            const answered = await onServerRequest(message);
            if (answered && answered.id === id) return { message: answered, text: seen };
          }
        }
      }
      if (done) break;
    }
  } finally {
    if (signal) signal.removeEventListener?.('abort', onAbort);
    try { await reader.cancel(); } catch { /* the stream is already finished */ }
  }
  if (signal?.aborted) {
    throw new McpError('the server stopped partway through answering, so SILO does not know whether it acted',
      { kind: 'timeout', phase: 'call' });
  }
  return { message: null, text: seen };
}

// Calls one tool, once. No retries in here on purpose: a retry is a decision
// about whether a send may have landed, and that belongs to the caller with
// the idempotency key, not to the transport.
/**
 * The handshake, and the revision both ends then speak.
 *
 * A server that does not know the revision SILO asks for is meant to ANSWER
 * with one it knows, which is why the result's version is preferred over ours.
 * Only an outright error is retried on the older revision: that is a server
 * that rejects rather than negotiates, and it was the behaviour every vendor
 * here had before this file asked for a newer one.
 */
/**
 * The dialect this server speaks, measured rather than assumed.
 *
 * The handshake goes out in the OLD dialect, header and body agreeing, because
 * that is the only shape a server of either kind can read: an old server needs
 * it, and a new one either answers it anyway or rejects it as a shape it does
 * not use. Whatever comes back decides the rest:
 *
 *   mode 'legacy' -- the session id and the revision the server answered with.
 *   mode 'modern' -- no session, `_meta` on every request, new header.
 *
 * A refusal that is about the CREDENTIAL (401, 403) is still a refusal; only a
 * 400, which is a server judging the SHAPE, means try the other dialect.
 */
async function openSession({ fetchImpl, url, token, timeoutMs, requestId }) {
  const modern = { mode: 'modern', sessionId: null, protocolVersion: MODERN_PROTOCOL_VERSION };

  let init;
  try {
    init = await rpc({
      fetchImpl, url, token, timeoutMs, protocolVersion: LEGACY_PROTOCOL_VERSION,
      body: {
        jsonrpc: '2.0', id: `${requestId}-init`, method: 'initialize',
        params: {
          protocolVersion: LEGACY_PROTOCOL_VERSION,
          capabilities: CLIENT_CAPABILITIES,
          clientInfo: CLIENT_INFO,
        },
      },
    });
  } catch (error) {
    if (error instanceof McpError && error.status === 400) return modern;
    throw error;
  }

  // A server that answers the handshake with an error is not broken: a
  // stateless server has no handshake to answer.
  if (init.message?.error) return modern;

  const answered = init.message?.result?.protocolVersion;
  const protocolVersion = typeof answered === 'string' && answered ? answered : LEGACY_PROTOCOL_VERSION;
  if (isModern(protocolVersion)) {
    return { mode: 'modern', sessionId: init.sessionId, protocolVersion };
  }

  // Best effort: a server that does not want the notification simply ignores
  // it, and a failure here must not look like a failed send.
  try {
    await rpc({
      fetchImpl, url, token, timeoutMs: Math.min(timeoutMs, 5000), sessionId: init.sessionId, protocolVersion,
      body: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    });
  } catch { /* ignored on purpose -- see above */ }

  return { mode: 'legacy', sessionId: init.sessionId, protocolVersion };
}

/** One request's shape, in the dialect this session settled on. `_meta` is
 *  sent only to a server that asked for the revision which requires it:
 *  everything SILO says about itself otherwise went in the handshake. */
function dressed({ session, params }) {
  if (session.mode !== 'modern') return params;
  return { ...params, _meta: requestMeta(MODERN_PROTOCOL_VERSION) };
}

/**
 * Whether a refusal is the server saying "you did not tell me what you can
 * do" -- the one failure that is answered by speaking the other dialect
 * rather than by giving up.
 *
 * It is the server's own words that decide, never which server it is: a
 * `requiredCapabilities` in the error's data, or a message that names the
 * capability it wanted. Nothing was done when this comes back -- the server
 * refuses BEFORE it acts, which is what makes a second attempt safe.
 */
export function asksForCapabilities(failure) {
  // STRUCTURE ONLY. Review cycle 1 of #1597: an external sending tool can
  // accept a message, send it, and THEN answer with a status because some
  // later step failed -- and its prose may mention form elicitation while it
  // does. Free text is therefore never proof that nothing happened, and a
  // second call is an email sent twice. What counts is the refusal the
  // protocol defines: the code reserved for it, or a `requiredCapabilities`
  // the server put in `data`. Both say the call was judged, not run.
  const nodes = [failure, failure?.data, failure?.data?.error, failure?.data?.data];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.requiredCapabilities && typeof node.requiredCapabilities === 'object') return true;
    if (node.code === MISSING_CAPABILITY_CODE) return true;
  }
  return false;
}

/** JSON-RPC codes a server answers with when it could not make sense of the
 *  REQUEST: parse error, invalid request, method not found, and the header
 *  disagreement measured on a real stateless server. Each is the server
 *  saying it never reached the tool. */
const SHAPE_REFUSAL_CODES = new Set([-32700, -32600, -32601, -32020]);

/**
 * A call that went out in the newest dialect FIRST came back refused. Is that
 * the server's answer, or only its answer to a shape it does not speak? The
 * handshake path RE-SENDS, so this decides whether a tool may be called twice.
 *
 * A READ (`read`), to a server nobody has a note on: nothing the newest
 * dialect was told is final, because a server that keeps sessions answers a
 * request with no session in whatever way it likes -- 400, 404, even 401 --
 * and a 401 taken at face value here would mark a healthy sign-in as expired.
 * So is silence: such a server may never answer at all, which is why a probe
 * waits only PROBE_TIMEOUT_MS. The handshake path asks again and ITS answer is
 * the one that counts. Only a rate limit stands: asking again would spend an
 * allowance that is already gone.
 *
 * A READ on a REMEMBERED modern note: any refusal goes back through the
 * handshake (the memory can be wrong -- a server moved, the address points
 * elsewhere now). A timeout stands; the full wait was already spent.
 *
 * A WRITE is only ever sent newest-first on a remembered note, and it is sent
 * again ONLY on proof it did not run: a JSON-RPC error the server put in
 * place of a result, carrying one of the codes that mean "I could not make
 * sense of this request". A bare status proves nothing -- a tool can send an
 * email and a later step can still answer 400 -- so an unstructured refusal
 * is the answer, exactly as it was before any of this existed. Review cycle 1
 * of #1614: without this an approved send could have gone out twice.
 */
export function modernAnswerIsNotFinal({ error, known, read }) {
  if (!(error instanceof McpError)) return false;
  // "Too many requests" is about how often, never about the shape.
  if (error.status === 429) return false;
  if (read === true) {
    if (!known) return true;
    return error.kind !== 'timeout' && error.preflight === true && !asksForCapabilities(error);
  }
  const code = error.data && typeof error.data === 'object' ? error.data.code : null;
  return error.preflight === true && SHAPE_REFUSAL_CODES.has(code);
}

/** How long a probe waits. A server that keeps sessions may simply never
 *  answer a request that carries none, and a read must not spend its whole
 *  budget finding that out -- nor do so again on the next read, which is why
 *  a probe that times out still settles the question (the handshake path
 *  answers, and that is what gets remembered). */
export const PROBE_TIMEOUT_MS = 6000;

/** What a stored dialect may be. 'modern' means STATELESS modern: no
 *  handshake at all, which is the only kind worth remembering -- a server
 *  that answers the handshake needs it every time, so there is nothing to
 *  skip. */
export const KNOWN_DIALECTS = ['modern', 'legacy'];

export async function callTool({
  fetchImpl,
  url,
  token,
  toolName,
  args,
  timeoutMs = 20000,
  requestId = 'silo',
  // WHAT THIS SERVER SPOKE LAST TIME, kept on the connection by the caller:
  // 'modern', 'legacy', or null for "nobody knows yet".
  //
  // Without it the new dialect is only ever reached through a refusal, and a
  // READ is never refused: it is answered, in the old dialect, by a server
  // that was never told what this client can do. Live, 2026-12-08: a mail
  // server that needs the new dialect answered every search with its content
  // withheld and only a count, while a send on the same connection (refused,
  // promoted) went through.
  dialect = null,
  // NEWEST FIRST, WHERE ASKING TWICE IS HARMLESS. Blake, 2026-12-08: "when we
  // update something should always be that vendor's latest and greatest." So
  // a server nobody has a note on is asked in the newest dialect first -- but
  // only by a caller that says this call is a READ, because the fallback
  // below re-sends, and a server SILO has never spoken to may do anything
  // with a shape it does not know (see modernAnswerIsNotFinal for what a
  // write may and may not be sent twice on). A write to an unknown server keeps the
  // handshake path, which has been proven on real vendors; by then a read or
  // the connection's own tool-list check has normally settled the question.
  probe = false,
}) {
  const stateless = { mode: 'modern', sessionId: null, protocolVersion: MODERN_PROTOCOL_VERSION };
  let suffix = '';
  if (dialect === 'modern' || (probe === true && dialect !== 'legacy')) {
    try {
      const out = await callInDialect({
        fetchImpl, url, token, toolName, args, requestId, session: stateless,
        timeoutMs: dialect === 'modern' ? timeoutMs : Math.min(timeoutMs, PROBE_TIMEOUT_MS),
      });
      return { ...out, dialect: 'modern' };
    } catch (error) {
      if (!modernAnswerIsNotFinal({ error, known: dialect === 'modern', read: probe === true })) throw error;
      suffix = '-relearn';
    }
  }
  const session = await openSession({ fetchImpl, url, token, timeoutMs, requestId: `${requestId}${suffix}` });
  // Only a stateless server is worth remembering as modern (see KNOWN_DIALECTS).
  const settled = session.mode === 'modern' && !session.sessionId ? 'modern' : 'legacy';
  try {
    const out = await callInDialect({
      fetchImpl, url, token, toolName, args, timeoutMs, requestId: `${requestId}${suffix}`, session,
    });
    return { ...out, dialect: settled };
  } catch (error) {
    // THE ONE RETRY, and the server asked for it. A refusal naming the
    // capabilities it required means this server wants the stateless dialect's
    // `_meta` and judged the request before acting, so nothing was sent and
    // saying the same thing in the other dialect is the whole fix. Done once,
    // only from the old dialect to the new, and only for a refusal.
    // AND ONLY A REFUSAL OF THE REQUEST ITSELF. A tool that ran and then
    // reported a failure mentioning the same words has already acted, and
    // calling it again would be a second send (review of #1594).
    const promotable = session.mode !== 'modern'
      && error instanceof McpError
      && error.kind === 'refused'
      && error.preflight === true
      && asksForCapabilities(error);
    if (!promotable) throw error;
    const out = await callInDialect({
      fetchImpl, url, token, toolName, args, timeoutMs, requestId: `${requestId}${suffix}-again`,
      session: { mode: 'modern', sessionId: session.sessionId, protocolVersion: MODERN_PROTOCOL_VERSION },
    });
    return { ...out, dialect: 'modern' };
  }
}

async function callInDialect({ fetchImpl, url, token, toolName, args, timeoutMs, requestId, session }) {
  const { sessionId, protocolVersion } = session;

  // Why the server may stop and ask, and what SILO is allowed to answer, is in
  // answerElicitation and answerInputRequests above. Recorded here so a decline
  // can be reported as a refusal with its reason rather than as an empty answer.
  let declinedBecause = null;

  // SHAPE ONE: the server pushes `elicitation/create` as its own request while
  // the tool call is still open, and SILO answers it on the same session.
  const onServerRequest = async (request) => {
    if (request.method !== 'elicitation/create') {
      // Something SILO does not implement. Say so in the server's own terms
      // rather than leaving it waiting for an answer that never comes.
      await rpc({
        fetchImpl, url, token, timeoutMs: Math.min(timeoutMs, 10000), sessionId, protocolVersion, phase: 'call',
        body: {
          jsonrpc: '2.0', id: request.id,
          error: { code: -32601, message: `SILO does not support ${String(request.method).slice(0, 60)}` },
        },
      }).catch(() => null);
      return null;
    }
    const answer = answerElicitation({ params: request.params, approved: args });
    if (answer.declined) declinedBecause = answer.reason;
    const reply = await rpc({
      fetchImpl, url, token, timeoutMs, sessionId, protocolVersion, phase: 'call',
      body: { jsonrpc: '2.0', id: request.id, result: answer.result },
    }).catch(() => null);
    // A server that finishes the call on this reply answers it here.
    return reply?.message || null;
  };

  const send = (id, extra) => rpc({
    fetchImpl, url, token, timeoutMs, sessionId, protocolVersion, phase: 'call',
    onServerRequest,
    body: {
      jsonrpc: '2.0', id, method: 'tools/call',
      params: dressed({
        session,
        params: { name: toolName, arguments: args, ...extra },
      }),
    },
  });

  let call = await send(`${requestId}-call`, {});

  // SHAPE TWO: the server ANSWERS the call with its question -- a result whose
  // `resultType` is `input_required`, carrying an opaque `requestState` -- and
  // the client replays the same call with the answer beside that state. The
  // bound is there because a server that keeps asking is a loop, and each
  // round is a real round trip on a person's send.
  const MAX_ROUNDS = 3;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const result = call.message?.result;
    if (!result || result.resultType !== 'input_required') break;

    const answer = answerInputRequests({ inputRequests: result.inputRequests, approved: args });
    if (answer.declined) {
      // Nothing was sent: the server is still waiting for an answer it will
      // not get, and this round trip carried no act of its own.
      throw new McpError(`${answer.reason}. Nothing was sent.`, { kind: 'refused', phase: 'call' });
    }

    call = await send(`${requestId}-call-${round + 1}`, {
      ...(result.requestState !== undefined ? { requestState: result.requestState } : {}),
      inputResponses: answer.inputResponses,
    });
  }

  if (call.message?.result?.resultType === 'input_required') {
    throw new McpError('the server kept asking for confirmation, so SILO stopped rather than keep answering',
      { kind: 'refused', phase: 'call' });
  }

  if (declinedBecause && !call.message?.result) {
    throw new McpError(`${declinedBecause}. Nothing was sent.`,
      { kind: 'refused', phase: 'call' });
  }

  if (call.message?.error) {
    // A JSON-RPC error is the server ANSWERING: it read the call and declined
    // it, so nothing was sent.
    throw new McpError(`the server refused the call: ${call.message.error.message || 'no reason given'}`,
      { kind: 'refused', data: call.message.error, phase: 'call', preflight: true });
  }
  const result = call.message?.result;
  if (!result) {
    throw new McpError('the server answered without a result, so SILO cannot say what happened',
      { kind: 'error', phase: 'call' });
  }
  const summary = resultSummary(result);
  if (result.isError) {
    throw new McpError(`the tool reported a failure: ${summary.text.slice(0, 300) || 'no detail given'}`,
      { kind: 'refused', data: summary.structured, phase: 'call' });
  }
  return { ...summary, evidence: pickEvidence(summary), proof: pickSendProof(summary) };
}

// The server's own catalogue. Fetched when a connection is saved or checked,
// stored in SILO, and read from there afterwards: a question must not wait on
// a third party's round trip, and a tool list that changed under us must not
// silently widen what SILO is willing to call. The allowlist stays the gate;
// this is only the schemas, so a draft can be built in the server's own shape.
export async function listTools({ fetchImpl, url, token, timeoutMs = 15000, requestId = 'silo' }) {
  const session = await openSession({ fetchImpl, url, token, timeoutMs, requestId });

  const ask = (current) => rpc({
    fetchImpl, url, token, timeoutMs,
    sessionId: current.sessionId, protocolVersion: current.protocolVersion,
    body: {
      jsonrpc: '2.0', id: `${requestId}-list`, method: 'tools/list',
      // A stateless server wants the client's capabilities here too, and the
      // list it returns can depend on them: the sending tools are the ones it
      // withholds from a client that cannot be asked. See requestMeta.
      params: dressed({ session: current, params: {} }),
    },
  });

  let listed;
  try {
    listed = await ask(session);
  } catch (error) {
    if (session.mode === 'modern' || !(error instanceof McpError)
      || error.preflight !== true || !asksForCapabilities(error)) throw error;
    listed = await ask({ mode: 'modern', sessionId: session.sessionId, protocolVersion: MODERN_PROTOCOL_VERSION });
  }
  if (listed.message?.error && asksForCapabilities(listed.message.error) && session.mode !== 'modern') {
    listed = await ask({ mode: 'modern', sessionId: session.sessionId, protocolVersion: MODERN_PROTOCOL_VERSION });
  }
  if (listed.message?.error) {
    throw new McpError(`the server would not list its tools: ${listed.message.error.message || 'no reason given'}`,
      { kind: 'refused', data: listed.message.error });
  }
  const tools = Array.isArray(listed.message?.result?.tools) ? listed.message.result.tools : [];
  return tools.map(tool => ({
    name: String(tool?.name || '').slice(0, 120),
    description: String(tool?.description || '').slice(0, 1200),
    input_schema: tool?.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : null,
    // WHAT THE SERVER SAYS ITS OWN TOOL DOES. Kept because an admin ticking 74
    // tools by hand has no way to tell a read from a write, and the server
    // already published it. It is a HINT and nothing here treats it as a
    // permission: the allowlist a person set is still the only gate, and
    // these are shown beside the ticks so a person can see what they chose.
    annotations: tool?.annotations && typeof tool.annotations === 'object'
      ? {
        read_only: tool.annotations.readOnlyHint === true,
        destructive: tool.annotations.destructiveHint === true,
        idempotent: tool.annotations.idempotentHint === true,
        title: typeof tool.annotations.title === 'string' ? tool.annotations.title.slice(0, 120) : null,
      }
      : null,
  })).filter(tool => tool.name);
}
