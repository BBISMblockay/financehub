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

function slotFor(key) {
  const normalized = normalizeKey(key);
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

function buildAttachment(schema) {
  const item = schema?.items && typeof schema.items === 'object' ? schema.items : null;
  // A schema may offer several shapes for one attachment (bytes inline, a
  // hosted URL, an uploaded file id). SILO holds the bytes, so it takes the
  // first shape that accepts a filename AND inline content, and leaves the
  // others alone.
  const shapes = item
    ? [item, ...(Array.isArray(item.anyOf) ? item.anyOf : []), ...(Array.isArray(item.oneOf) ? item.oneOf : [])]
    : [];
  for (const shape of shapes) {
    const properties = shape?.properties;
    if (!properties || typeof properties !== 'object') continue;
    const nameKey = Object.keys(properties).find(k => FILENAME_NAMES.includes(normalizeKey(k)));
    const contentKey = Object.keys(properties).find(k => CONTENT_NAMES.includes(normalizeKey(k)));
    if (!nameKey || !contentKey) continue;
    // The bytes are NEVER stored in a proposal: both are placeholders the
    // runner fills from the single-use link it mints at send time.
    return { ok: true, value: [{ [nameKey]: PDF_FILENAME, [contentKey]: PDF_BASE64 }] };
  }
  return { ok: false, reason: 'the sending tool does not publish an attachment shape SILO can put the purchase order into' };
}

// The whole no-model step: SILO's draft, the server's published schema, one
// set of arguments. `purpose` is the only free text SILO writes, and it says
// what SILO is doing rather than anything about the people involved.
export function buildToolArguments({ schema, draft, purpose }) {
  const properties = schema?.properties;
  if (!properties || typeof properties !== 'object') {
    return { ok: false, reason: 'the sending tool does not publish what arguments it takes, so SILO cannot build the send without the AI' };
  }
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const values = {
    to: draft.to ? [draft.to] : null,
    cc: (draft.cc || []).length ? draft.cc : null,
    subject: draft.subject || null,
    body: draft.body || null,
    sender: draft.sender || null,
  };

  const args = {};
  const filled = new Set();
  for (const [key, propertySchema] of Object.entries(properties)) {
    const slot = slotFor(key);
    if (!slot) continue;
    if (slot === 'attachments') {
      const built = buildAttachment(propertySchema);
      if (!built.ok) return built;
      args[key] = built.value;
      filled.add(slot);
      continue;
    }
    const value = values[slot];
    if (value === null || value === undefined) continue;
    const coerced = coerce(value, propertySchema);
    if (coerced === null) {
      return { ok: false, reason: `the sending tool wants ${key} in a shape SILO cannot build without the AI` };
    }
    args[key] = coerced;
    filled.add(slot);
  }

  for (const slot of ['to', 'subject', 'body', 'attachments']) {
    if (!filled.has(slot)) {
      return { ok: false, reason: `the sending tool publishes no ${slot === 'body' ? 'message' : slot} argument SILO recognises, so SILO cannot build the send without the AI` };
    }
  }
  // A tool that publishes no sender argument needs none: the credential's own
  // account is the sender. So an unfilled sender slot is not a failure.

  // Whatever else the server insists on. Free text gets what SILO is doing;
  // anything else stops the build, because a guessed identifier is a send
  // nobody asked for.
  for (const name of required) {
    if (name in args) continue;
    const propertySchema = properties[name];
    if (isFreeText(name, propertySchema)) {
      args[name] = purpose;
      continue;
    }
    return { ok: false, reason: `the sending tool requires ${name}, which SILO has no value for` };
  }

  return { ok: true, arguments: args };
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
};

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
