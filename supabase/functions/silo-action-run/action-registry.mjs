// What SILO can be asked to do outside itself, and what each of those needs
// before it can be done. This is the file a new capability is added to.
//
// Three things live here, and nothing else does:
//
//   * the REGISTRY -- per capability: the work waiting in SILO, the required
//     inputs, and WHERE each input is kept (the record and the column), so a
//     missing one can be asked for once and then saved on the thing that owns
//     it rather than asked for again;
//   * the DRAFT -- SILO's own canonical shape for the message (who it reaches,
//     what it says, what is attached), read from SILO's own rows;
//   * the ARGUMENT BUILDER -- that canonical draft mapped onto whatever shape
//     the connected server published, with no model in the path.
//
// The builder is the reason this can be free. A send used to need a model
// because only a model knew that this vendor calls the recipient `to` and an
// array, and that one `sender`. But the server publishes its own schema, and
// SILO stores it, so the mapping is a lookup: match the published property
// names against SILO's canonical slots, coerce to the type the schema asks
// for, and refuse plainly when a REQUIRED property cannot be satisfied. A
// refusal is the safe direction -- the typed route, where a model does read
// the schema, is still there for a server this cannot shape.
//
// Nothing here names a vendor, a company or a field of theirs. The slots are
// SILO's; the names on the right-hand side are the ordinary English spellings
// that MCP servers use, not one server's.

import { PDF_BASE64, PDF_FILENAME } from './connections-lib.mjs';

// ---- canonical slots ----------------------------------------------------
// A property on the server's schema belongs to a slot when its name, with
// case and separators removed, is one of these. Exact match only: a
// substring rule put `reply_to` in the recipient slot and `from_name` in the
// sender's, and a near-miss here is a message going somewhere nobody chose.
const SLOT_NAMES = {
  to: ['to', 'toemail', 'toemails', 'toaddress', 'toaddresses', 'recipient', 'recipients', 'emailto', 'sendto'],
  cc: ['cc', 'ccemails', 'ccemail', 'ccaddress', 'ccaddresses', 'carboncopy'],
  subject: ['subject', 'subjectline', 'title'],
  body: ['text', 'body', 'message', 'plaintext', 'textbody', 'bodytext', 'messagebody', 'content', 'plaintextbody'],
  sender: ['from', 'sender', 'fromemail', 'senderemail', 'fromaddress', 'senderaddress'],
  attachments: ['attachments', 'attachment', 'files', 'documents'],
};

const FILENAME_NAMES = ['filename', 'name', 'filetitle'];
const CONTENT_NAMES = ['content', 'data', 'base64', 'contentbase64', 'bytes', 'body'];

export const normalizeKey = (key) => String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// A capability may add names for ITS OWN slots, and only for its own build. A
// tracker calls the description `description`; a mail server does not, and
// adding that name to the shared list would hand a purchase order's body to a
// mail property the recipient rail does not know as text -- which is exactly
// the near-miss the comment above warns about. So extra names are passed in,
// never merged into SLOT_NAMES.
function slotFor(key, extra) {
  const normalized = normalizeKey(key);
  if (extra) {
    for (const [slot, names] of Object.entries(extra)) {
      if (names.includes(normalized)) return slot;
    }
  }
  for (const [slot, names] of Object.entries(SLOT_NAMES)) {
    if (names.includes(normalized)) return slot;
  }
  return null;
}

// A required property SILO has no value for. A free-text field (a reason, a
// note, an analytics label) can be filled with what SILO is actually doing.
// Anything that looks like an identifier, a credential, a template or a
// constrained value cannot be invented, so the build refuses instead.
const IDENTIFIER_SUFFIX = /(id|ids|key|keys|token|secret|url|uri|href|slug|code|version|template|templates|address|email|phone)$/;

export function isFreeText(name, schema) {
  if (!schema || schema.type !== 'string') return false;
  // A constrained string is not free text: a value SILO invents would be
  // refused by the server at best, and wrong at worst.
  if (schema.enum || schema.pattern || schema.format || schema.const) return false;
  if (typeof schema.maxLength === 'number' && schema.maxLength < 40) return false;
  return !IDENTIFIER_SUFFIX.test(normalizeKey(name));
}

function coerce(value, schema) {
  const type = schema && typeof schema.type === 'string' ? schema.type : null;
  if (type === 'array') return Array.isArray(value) ? value : [value];
  if (Array.isArray(value)) {
    if (value.length !== 1) return null;   // a list cannot be squeezed into one string
    return String(value[0]);
  }
  if (type === 'string' || type === null) return String(value);
  return null;
}

const MIME_NAMES = ['mimetype', 'contenttype', 'mediatype'];

// A schema may name a shape instead of spelling it out: `{"$ref":
// "#/$defs/Attachment"}` with the shape under `$defs` (JSON Schema 2019-09+)
// or `definitions` (draft-07). Live, 2026-12-08: a mailbox server published
// its attachment exactly this way, SILO read the item as shapeless and told a
// person no sending tool was switched on. Only a pointer INTO THE SAME schema
// is followed (`#/...`), a few hops at most, so a schema that points at itself
// or at a URL is left unresolved rather than chased.
export function resolveLocalRef(node, root) {
  let current = node;
  for (let hop = 0; hop < 5; hop += 1) {
    const ref = current && typeof current === 'object' && typeof current.$ref === 'string' ? current.$ref : null;
    if (!ref) return current;
    if (!ref.startsWith('#/') || !root || typeof root !== 'object') return null;
    let target = root;
    for (const raw of ref.slice(2).split('/')) {
      const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      if (!target || typeof target !== 'object' || !Object.prototype.hasOwnProperty.call(target, key)) return null;
      target = target[key];
    }
    current = target;
  }
  return null;
}

function buildAttachment(schema, root) {
  const property = resolveLocalRef(schema, root);
  const rawItem = property?.items && typeof property.items === 'object' ? property.items : null;
  const item = rawItem ? resolveLocalRef(rawItem, root) : null;
  // A schema may offer several shapes for one attachment (bytes inline, a
  // hosted URL, an uploaded file id). SILO holds the bytes, so it takes the
  // first shape that accepts a filename AND inline content, and leaves the
  // others alone.
  const shapes = item
    ? [item, ...(Array.isArray(item.anyOf) ? item.anyOf : []), ...(Array.isArray(item.oneOf) ? item.oneOf : [])]
        .map(entry => resolveLocalRef(entry, root))
    : [];
  for (const shape of shapes) {
    const properties = shape?.properties;
    if (!properties || typeof properties !== 'object') continue;
    const nameKey = Object.keys(properties).find(k => FILENAME_NAMES.includes(normalizeKey(k)));
    const contentKey = Object.keys(properties).find(k => CONTENT_NAMES.includes(normalizeKey(k)));
    if (!nameKey || !contentKey) continue;
    // The bytes are NEVER stored in a proposal: both are placeholders the
    // runner fills from the single-use link it mints at send time.
    // Where the shape has a place to say what the file IS, say it: a server
    // that is not told falls back to "unknown binary", and the recipient gets
    // a file their mail client will not preview. A constrained field (an enum
    // that does not list a PDF) is left alone rather than given a value the
    // server would refuse.
    const mimeKey = Object.keys(properties).find(k => MIME_NAMES.includes(normalizeKey(k)) && k !== nameKey && k !== contentKey);
    const mimeSchema = mimeKey ? properties[mimeKey] : null;
    const mimeOk = mimeSchema && mimeSchema.type === 'string'
      && (!Array.isArray(mimeSchema.enum) || mimeSchema.enum.includes('application/pdf')) && mimeSchema.const === undefined;
    return { ok: true, value: [{ [nameKey]: PDF_FILENAME, [contentKey]: PDF_BASE64, ...(mimeOk ? { [mimeKey]: 'application/pdf' } : {}) }] };
  }
  return { ok: false, reason: 'the sending tool does not publish an attachment shape SILO can put the purchase order into' };
}

// What a capability's write looks like, as slots rather than field names.
// The email shape is what shipped; a record shape is the same machinery with
// a different list, which is the whole point of the slots existing.
export const WRITE_SHAPES = {
  // A message that leaves the business: recipient, subject, body, document.
  send: {
    tool_noun: 'sending tool',
    require: ['to', 'subject', 'body', 'attachments'],
    values: (draft) => ({
      to: draft.to ? [draft.to] : null,
      cc: (draft.cc || []).length ? draft.cc : null,
      subject: draft.subject || null,
      body: draft.body || null,
      sender: draft.sender || null,
    }),
  },
  // A message with no document: an affiliate outreach email. The send shape
  // without the attachment, so a mailbox whose send tool takes attachments
  // still fits -- it is simply handed none.
  message: {
    tool_noun: 'sending tool',
    require: ['to', 'subject', 'body'],
    values: (draft) => ({
      to: draft.to ? [draft.to] : null,
      subject: draft.subject || null,
      body: draft.body || null,
      sender: draft.sender || null,
    }),
  },
  // A record created in somebody else's system: a name and a description, and
  // nothing else. No attachment, no recipient -- a tool that publishes an
  // attachment property is left alone rather than handed a document nobody
  // asked to send.
  record: {
    tool_noun: 'tool',
    require: ['subject', 'body'],
    // A tracker's description is not called `body`. These names apply to THIS
    // shape only; see slotFor.
    extra_slot_names: { body: ['description', 'details', 'descriptionmarkdown', 'bodymarkdown'] },
    values: (draft) => ({
      subject: draft.subject || null,
      body: draft.body || null,
    }),
  },
};

// The whole no-model step: SILO's draft, the server's published schema, one
// set of arguments. `purpose` is the only free text SILO writes, and it says
// what SILO is doing rather than anything about the people involved.
//
// `shape` says which slots this capability's write needs (default: the email
// shape, unchanged). `defaults` is what a person already answered for this
// tool on this connection, so a required argument SILO cannot derive is asked
// once and never again. Anything still required and unfillable comes back in
// `needs`, so the caller can ask rather than guess.
export function buildToolArguments({ schema, draft, purpose, shape = WRITE_SHAPES.send, defaults = null }) {
  const properties = schema?.properties;
  const noun = shape.tool_noun || 'tool';
  if (!properties || typeof properties !== 'object') {
    return { ok: false, reason: `the ${noun} does not publish what arguments it takes, so SILO cannot build the send without the AI` };
  }
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const extra = shape.extra_slot_names || null;
  const wantsAttachment = (shape.require || []).includes('attachments');
  const values = shape.values(draft);

  const args = {};
  const filled = new Set();
  for (const [key, propertySchema] of Object.entries(properties)) {
    const slot = slotFor(key, extra);
    if (!slot) continue;
    if (slot === 'attachments') {
      // Only where this capability's write actually carries a document.
      if (!wantsAttachment) continue;
      const built = buildAttachment(propertySchema, schema);
      if (!built.ok) return built;
      args[key] = built.value;
      filled.add(slot);
      continue;
    }
    const value = values[slot];
    if (value === null || value === undefined) continue;
    const coerced = coerce(value, propertySchema);
    if (coerced === null) {
      return { ok: false, reason: `the ${noun} wants ${key} in a shape SILO cannot build without the AI` };
    }
    args[key] = coerced;
    filled.add(slot);
  }

  for (const slot of shape.require || []) {
    if (!filled.has(slot)) {
      return { ok: false, reason: `the ${noun} publishes no ${slot === 'body' ? 'message' : slot} argument SILO recognises, so SILO cannot build the send without the AI` };
    }
  }
  // A tool that publishes no sender argument needs none: the credential's own
  // account is the sender. So an unfilled sender slot is not a failure.

  // Whatever else the server insists on. Free text gets what SILO is doing; a
  // value a person already supplied for this tool is used; anything else stops
  // the build, because a guessed identifier is a write nobody asked for.
  const needs = [];
  for (const name of required) {
    if (name in args) continue;
    const propertySchema = properties[name];
    const stored = defaults && typeof defaults === 'object' ? defaults[name] : undefined;
    if (typeof stored === 'string' && stored.trim()) {
      const coerced = coerce(stored.trim(), propertySchema);
      if (coerced === null) {
        return { ok: false, reason: `the ${noun} wants ${name} in a shape SILO cannot build without the AI` };
      }
      args[name] = coerced;
      continue;
    }
    if (isFreeText(name, propertySchema)) {
      args[name] = purpose;
      continue;
    }
    needs.push({
      property: name,
      // The server's own words for it, where it published any. SILO never
      // invents a description for somebody else's field.
      description: typeof propertySchema?.description === 'string'
        ? propertySchema.description.slice(0, 300) : null,
      enum: Array.isArray(propertySchema?.enum) ? propertySchema.enum.slice(0, 20) : null,
    });
  }
  if (needs.length) {
    // The message is unchanged for the first unfillable argument, because that
    // is what the page and the tests already say; `needs` is additional.
    return { ok: false, reason: `the ${noun} requires ${needs[0].property}, which SILO has no value for`, needs };
  }

  // AN ANSWER A PERSON ALREADY GAVE IS USED WHEREVER THE SERVER PUBLISHES THE
  // ARGUMENT, not only where it marks it required. A server's `required` list
  // is what it chooses to declare, and plenty of them declare nothing and
  // refuse the call instead -- Linear's issue create publishes `team` as an
  // optional property and then answers "team is required when creating an
  // issue". A stored default is this person's own answer for this tool on this
  // connection, so sending it is doing what they said; leaving it out because
  // the schema was quiet is how a write fails for a reason nobody can fix.
  // SILO still invents nothing: only a property the server itself publishes,
  // and only a value a person supplied.
  if (defaults && typeof defaults === 'object') {
    for (const [name, stored] of Object.entries(defaults)) {
      if (name in args) continue;
      const propertySchema = properties[name];
      if (!propertySchema) continue;
      if (typeof stored !== 'string' || !stored.trim()) continue;
      const coerced = coerce(stored.trim(), propertySchema);
      if (coerced === null) continue;
      args[name] = coerced;
    }
  }

  return { ok: true, arguments: args };
}

// Put SILO's own marker into the write, so the record it creates can be found
// again by reading if the reply is lost. It goes in the TEXT the capability
// already sends -- never in an identifier, a recipient or a subject, and never
// in a field SILO did not itself fill.
export function withMarker(draft, marker) {
  if (!marker) return draft;
  const body = String(draft.body || '');
  if (body.includes(marker)) return draft;
  return { ...draft, body: `${body}${body ? '\n\n' : ''}SILO ref ${marker}` };
}

// A marker a person can read out and SILO can search for. Random, not derived
// from the action id: the id is in URLs and logs, and a marker is a thing SILO
// writes into somebody else's system.
export function newMarker(randomBytes) {
  const bytes = randomBytes || ((n) => crypto.getRandomValues(new Uint8Array(n)));
  return `SILO-${[...bytes(6)].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

// ---- the registry -------------------------------------------------------
// One entry per capability. `inputs` is the generic half of "ask once, then
// keep": each input says what it is called, how to tell whether it is
// missing, where it is kept, and how it is saved. The chat asks for exactly
// the missing ones and offers to write each back to the record named here.

export const CAPABILITY_REGISTRY = {
  send_po_email: {
    capability: 'send_po_email',
    // What the person pressed, in their words, for the card and the chat.
    noun: 'purchase-order email',
    verb: 'Send',
    // A tool that CHANGES something, so it is only ever proposed.
    needs_write_tool: true,
    inputs: [
      {
        key: 'to',
        // Asked when the record that should carry it is blank.
        question: (ctx) => `${ctx.record_label || 'That vendor'} has no email address in SILO. Who should this purchase order go to?`,
        kind: 'email',
        record: {
          // Saving writes the plain column, as the Factories page does, under
          // the person's own permission -- so somebody who cannot edit
          // vendors is asked but not offered the save.
          table: 'factories',
          column: 'contact_email',
          id_field: 'factory_id',
          label_field: 'factory_name',
        },
      },
      {
        key: 'sender',
        question: () => 'Which address should SILO send this from? It has to be one your mail provider has already verified for this account.',
        kind: 'email',
        // Only asked when the sending tool publishes a sender argument.
        needed_when: (ctx) => ctx.tool_takes_sender === true,
        record: {
          // The connection's own table is never writable from a browser, so
          // this one is saved through its RPC rather than an update.
          table: 'silo_mcp_connections',
          column: 'sender_address',
          rpc: 'silo_mcp_connection_set_sender',
          id_field: 'connection_id',
          label_field: 'connection_label',
        },
      },
    ],
  },

  // An affiliate outreach email, sent from the person's own mailbox. The same
  // send path as the purchase order's with no document, and the one thing it
  // carries that the record does not: the person's own sign-up link, minted
  // at send time in place of {signup_link}.
  send_affiliate_outreach: {
    capability: 'send_affiliate_outreach',
    noun: 'affiliate outreach email',
    verb: 'Send',
    needs_write_tool: true,
    shape: WRITE_SHAPES.message,
    target: { table: 'affiliate_outreach_drafts' },
    inputs: [],
  },

  // An email to an affiliate already in the program, written once in Studio
  // and filled in per person there. The row holds the message as it is sent;
  // nothing is minted or attached.
  send_affiliate_message: {
    capability: 'send_affiliate_message',
    noun: 'email to an affiliate',
    verb: 'Send',
    needs_write_tool: true,
    shape: WRITE_SHAPES.message,
    target: { table: 'affiliate_messages' },
    inputs: [],
  },

  // The second kind of write, and the test of whether any of this is generic:
  // a SILO task pushed into whatever tracker the workspace connected. There is
  // no vendor here and no workflow of its own -- it declares a shape, a target
  // and where an unfillable argument is kept, and the shared path does the
  // rest.
  create_tracker_issue: {
    capability: 'create_tracker_issue',
    noun: 'task in a connected tracker',
    verb: 'Create',
    needs_write_tool: true,
    // A record, not a message: no recipient, no document, no sender.
    shape: WRITE_SHAPES.record,
    // The write carries a SILO marker, so a lost reply is recoverable.
    marks_with_marker: true,
    target: { table: 'launch_tasks' },
    inputs: [],
    // Where an argument the server requires and SILO cannot derive is kept,
    // once a person has answered it. Generic: the property name comes from the
    // server's own schema, never from here.
    default_record: {
      table: 'silo_mcp_connections',
      column: 'tool_defaults',
      rpc: 'silo_mcp_connection_set_tool_default',
      id_field: 'connection_id',
      label_field: 'connection_label',
    },
  },
};

// A required argument the server insists on, as a question for the chat. The
// property name and any description are the SERVER's words; SILO adds only the
// sentence saying it will remember the answer.
export function needsAsInputs(capability, needs, context) {
  const record = capability.default_record;
  if (!record) return [];
  return (needs || []).map(need => ({
    key: `tool_default:${need.property}`,
    kind: 'text',
    question: `${context?.connection_label || 'That connected system'} needs ${need.property} for every ${capability.noun}`
      + `${need.description ? ` (${need.description})` : ''}`
      + `${need.enum ? `. One of: ${need.enum.join(', ')}` : ''}`
      + '. What should SILO use? It will remember it for next time.',
    save_to: {
      record: record.table,
      column: `${record.column}.${need.property}`,
      label: context?.[record.label_field] || null,
    },
  }));
}

// A SERVER THAT REFUSES A CALL NAMING AN ARGUMENT IT NEVER MARKED REQUIRED.
//
// `required` is what a server chooses to declare, and plenty declare nothing
// and enforce at call time instead. When that happens the person is told the
// write failed for a reason only the server knows, and nothing in SILO can
// fix it -- so the refusal becomes the same question SILO already asks for a
// missing argument, and the answer is kept the same way.
//
// Two rules keep this honest. The name must be one the server PUBLISHES for
// that tool (SILO never invents a field out of an error message), and the
// approved call must not already have carried it (a value that was sent and
// still refused is not a missing input). The phrase has to sit next to the
// name, so "the title is required" does not turn an unrelated word elsewhere
// in the sentence into a question.
const REQUIRED_PHRASE = /(is|are) required|required (when|for|to)|requires|must be (provided|specified|set|given)|missing( required)?|not (provided|specified|set)|please (provide|specify)|no .{0,24} (provided|specified|given)/;

export function missingArgumentFromRefusal({ message, properties, args }) {
  const text = String(message || '').toLowerCase();
  if (!text) return null;
  const names = (Array.isArray(properties) ? properties : [])
    .map(name => String(name || '').trim())
    .filter(name => name.length > 1);
  const sent = args && typeof args === 'object' ? args : {};
  // THE CLAUSE IS THE UNIT, not a span of characters either side of the name.
  // A window of 48 characters reached across a full stop, so
  // "team is required. Title was provided." read as a demand for `title` --
  // and since `title` WAS sent, the veto below then threw away the one
  // question the person could actually answer (review cycle 1 on PR #1551).
  // A requirement counts only where the name and the words sit in the SAME
  // clause.
  const clauses = text.split(/[.;!?\n]+|\bbut\b/).map(part => part.trim()).filter(Boolean);
  const demanded = (name) => {
    const normalized = name.toLowerCase();
    const boundary = new RegExp(`(^|[^a-z0-9_])${normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9_])`);
    return clauses.some(clause => boundary.test(clause) && REQUIRED_PHRASE.test(clause));
  };
  // AN ARGUMENT THE CALL CARRIED, named in the refusal, settles it: the server
  // is objecting to a VALUE, and asking for a different field would send the
  // person round a loop with a question that was never the problem. This runs
  // first on purpose -- "teamId is required and must be a valid team" names
  // both the field that was sent and, in passing, one that was not.
  for (const name of names) if (name in sent && demanded(name)) return null;
  for (const name of names) if (!(name in sent) && demanded(name)) return name;
  return null;
}

export const capabilityFor = (name) => CAPABILITY_REGISTRY[String(name || '').trim()] || null;

// Does this tool's schema take a sender at all? Asked before the sender is
// treated as a missing input, so a provider that needs none is never asked
// for one.
export function toolTakesSender(schema) {
  const properties = schema?.properties;
  if (!properties || typeof properties !== 'object') return false;
  return Object.keys(properties).some(key => slotFor(key) === 'sender');
}

// Which of a capability's inputs this draft is still missing, in the order
// the registry declares them. `values` is what the caller has supplied on
// this request, which is what makes "ask, then send" one round trip.
export function missingInputs(capability, { draft, context, values }) {
  const supplied = values && typeof values === 'object' ? values : {};
  const out = [];
  for (const input of capability.inputs || []) {
    if (typeof input.needed_when === 'function' && !input.needed_when(context || {})) continue;
    const have = String(supplied[input.key] ?? draft?.[input.key] ?? '').trim();
    if (have) continue;
    out.push({
      key: input.key,
      kind: input.kind || 'text',
      question: input.question({ ...(context || {}), record_label: context?.[input.record.label_field] }),
      save_to: {
        record: input.record.table,
        column: input.record.column,
        label: context?.[input.record.label_field] || null,
      },
    });
  }
  return out;
}
