// Ask SILO's half of a connected MCP server: what the model is told about it,
// which tools it may ask SILO to call, and which it may only PROPOSE.
//
// The split is the whole point. A tool an admin marked as changing something
// outside SILO is never called during a question -- it can only be proposed,
// and a person approves it on the card. Everything else is a read SILO
// performs itself, with the workspace's own credential, and stores.
//
// Nothing here knows a vendor. The tool names, their schemas and their
// arguments are the server's own; SILO carries them, checks them against the
// allowlist, and keeps what came back.

export const CONNECTION_TOOLS = [
  {
    name: 'call_connected_tool',
    description: 'Read something from one of this workspace\'s connected systems, through the MCP server it connected. SILO makes the call itself with the workspace\'s own credential -- the connected system sees the customer, not SILO. Only tools listed as readable under "Connected systems" can be called; a tool listed as "changes something" is refused here and must go through propose_connected_write (or propose_po_email_send for a purchase-order email) instead. What comes back is stored in SILO with its source and the time it was true, so prefer asking again here over re-fetching the same thing twice in one answer. SILO\'s own data is the system of record: where the two disagree, say so rather than overwriting SILO\'s figure with a connected system\'s.',
    input_schema: {
      type: 'object',
      properties: {
        connection: { type: 'string', description: 'The connection\'s label, exactly as it appears under "Connected systems".' },
        tool: { type: 'string', description: 'The tool name on that server, exactly as listed.' },
        arguments: { type: 'object', description: 'Arguments in that tool\'s own schema, as listed. Omit for a tool that takes none.' },
      },
      required: ['connection', 'tool'],
    },
  },
  {
    name: 'propose_po_email_send',
    description: 'Propose sending ONE purchase-order email through the workspace\'s own connected mailbox. This does NOT send it: it puts a card under your answer that the person approves, and SILO sends it only then, with the PO as a PDF. Name the purchase order and SILO does the rest: where an email is already queued for it, that is what is sent; where none is, SILO DRAFTS one from the purchase order and the factory\'s contact on file and queues it. So never say an email has to be queued first. To adjust the draft -- who it goes to, who is copied, the subject, the wording -- pass `changes` with only what the person asked to change; SILO saves them to the queued email and raises a fresh card showing the result. When changing the wording, send the WHOLE new message in `changes.body`.',
    input_schema: {
      type: 'object',
      properties: {
        po: { type: 'string', description: 'The purchase order, by its po_name as a person would say it (e.g. "PO 341"), by po_headers.id, or "latest" for the newest one.' },
        connection: { type: 'string', description: 'The mailbox connection to send through, by label. Omit when only one can send.' },
        changes: {
          type: 'object',
          description: 'Only what the person asked to change about the email. Omit entirely to send it as it stands.',
          properties: {
            to: { type: 'string', description: 'The new recipient address.' },
            cc: { type: 'array', items: { type: 'string' }, description: 'The whole new cc list.' },
            subject: { type: 'string' },
            body: { type: 'string', description: 'The whole new message, not a fragment.' },
          },
        },
        note: { type: 'string', description: 'One short line for the person, if there is anything they should know before approving.' },
      },
      required: ['po'],
    },
  },
  {
    // ONE propose tool for every other write. Live on 2026-12-07 the model was
    // asked to add something to a connected tracker, said a card was on its
    // way, and no card existed -- because the only propose tool it had was the
    // purchase-order one. A tool marked "changes something" is now proposable
    // whatever it is, through this.
    name: 'propose_connected_write',
    description: 'Propose ONE call to a tool that CHANGES something in a connected system, on the connection and tool the person named. This does NOT do it: it writes a card the person approves in the chat, and SILO makes the call only then, with the workspace\'s own credential. Use it for any tool listed as "changes something" that is not a purchase-order email (that one has its own tool). Build `arguments` in the tool\'s own published schema, using ONLY values the person gave you or that are already in SILO: never invent a name, a title, an id or a body. Leave out an argument you do not have -- SILO asks the person for it and remembers the answer. There is nothing in SILO behind this card, so say plainly that nothing has happened yet and the card is waiting on them.',
    input_schema: {
      type: 'object',
      properties: {
        connection: { type: 'string', description: 'The connection\'s label, exactly as it appears under "Connected systems".' },
        tool: { type: 'string', description: 'The tool on that server, which must be one listed as changing something.' },
        arguments: { type: 'object', description: 'Arguments in that tool\'s own schema, as listed. Only values the person gave or SILO holds.' },
        note: { type: 'string', description: 'One short line for the person, if there is anything they should know before approving.' },
      },
      required: ['connection', 'tool'],
    },
  },
  {
    // A PICK, NOT A PARAGRAPH. Live, 2026-12-07: "Which board should this go
    // on?" was asked in prose, three messages running. When several of the
    // app's own values fit, the person gets them as buttons.
    name: 'offer_choice',
    description: 'Put two to six options under your answer as buttons, when something a connected tool needs could be several of that system\'s own values and you cannot tell which the person means. Use the values a read tool returned, never invented ones. Pressing a button sends that option as their next message. With exactly ONE possible value, do not ask: use it and say which on the card\'s note.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'What they are picking, in a few words: "Which board?"' },
        options: {
          type: 'array',
          description: 'Two to six options, each the name a person would recognise.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'The button text.' },
              ask: { type: 'string', description: 'Optional: the message pressing it sends, if different from the label.' },
            },
            required: ['label'],
          },
        },
      },
      required: ['question', 'options'],
    },
  },
];

// The prompt section. Only the allowlisted tools are described, because a
// tool SILO will not call has no business being offered, and a schema the
// model cannot use is just tokens.
export function buildConnectionsSection(connections) {
  const usable = (connections || []).filter(c => c.enabled && (c.tool_allowlist || []).length);
  if (!usable.length) return '';
  const lines = ['## Connected systems',
    'Systems this workspace connected itself. SILO calls them with the workspace\'s own credential, as the customer.',
    'A tool marked "changes something" is never called while answering: propose it with propose_connected_write, and a person approves it in the chat. YOU CANNOT MAKE A CARD ANY OTHER WAY -- if you did not call a propose tool, there is no card, so never say one is coming.',
    'SILO\'s own reconciled data is the system of record. A connected system is a source with a time on it, never the authority.'];
  for (const connection of usable) {
    const writes = new Set(connection.write_allowlist || []);
    const schemas = new Map((connection.tools || []).map(t => [t.name, t]));
    lines.push('', `### ${connection.label}`);
    if (connection.last_error) {
      lines.push(`Last check failed: ${String(connection.last_error).slice(0, 200)}. A call may well fail; say so plainly rather than guessing.`);
    }
    for (const name of connection.tool_allowlist || []) {
      const schema = schemas.get(name);
      const kind = writes.has(name) ? ' -- CHANGES SOMETHING: propose only'
        : (linearNeedsApproval(connection, name) || gmailNeedsApproval(connection, name)) ? ' -- DISABLED: mark it as changing something in Tools before proposing' : '';
      const description = schema?.description ? ` ${String(schema.description).replace(/\s+/g, ' ').slice(0, 300)}` : '';
      lines.push(`- \`${name}\`${kind}.${description}`);
      const properties = schema?.input_schema?.properties;
      if (properties && typeof properties === 'object') {
        const required = new Set(Array.isArray(schema.input_schema.required) ? schema.input_schema.required : []);
        const fields = Object.entries(properties).slice(0, 25).map(([key, value]) => {
          const type = value && typeof value === 'object' && typeof value.type === 'string' ? value.type : 'any';
          // THE APP'S OWN ALLOWED VALUES, where it publishes a short list.
          // Without them the model guessed "Silo" for a team called "SIL".
          const allowed = value && typeof value === 'object' && Array.isArray(value.enum)
            && value.enum.length && value.enum.length <= 12 && value.enum.every((v) => typeof v === 'string' && v.length <= 40)
            ? ` one of ${value.enum.map((v) => JSON.stringify(v)).join(' | ')}`
            : '';
          return `${key}${required.has(key) ? '*' : ''}: ${type}${allowed}`;
        });
        if (fields.length) lines.push(`  arguments: { ${fields.join(', ')} }  (* = required)`);
      } else if (schema && !schema.input_schema) {
        lines.push('  arguments: not published by the server -- ask the person what it needs rather than guessing.');
      }
    }
    if (!(connection.tools || []).length) {
      lines.push('(SILO has not read this server\'s tool list yet. An admin can check the connection in Integrations.)');
    }
  }
  return lines.join('\n');
}

export function resolveConnection(connections, label) {
  const wanted = String(label || '').trim().toLowerCase();
  if (!wanted) return null;
  const usable = (connections || []).filter(c => c.enabled);
  return usable.find(c => String(c.label).toLowerCase() === wanted)
    || usable.find(c => String(c.label).toLowerCase().includes(wanted))
    || null;
}

// The official Linear server combines creates and updates in save_* tools.
// A mislabeled tool must never mutate Linear through the chat read path.
export function linearNeedsApproval(connection, tool) {
  let linear = connection.catalog_slug === 'linear';
  try { linear ||= new URL(connection.server_url).hostname === 'mcp.linear.app'; } catch { /* no URL */ }
  return linear && !/^(?:list|get|search)_/i.test(String(tool || '').trim());
}

// Catalog Gmail tools must be known reads or explicitly approved writes.
export function gmailNeedsApproval(connection, tool) {
  return connection.catalog_slug === 'gmail'
    && !['search_threads','get_thread','get_message'].includes(String(tool || '').trim());
}

// Allowed to be CALLED while answering: in the allowlist, and not one of the
// tools an admin marked as changing something.
export function mayCall(connection, tool) {
  const name = String(tool || '').trim();
  if (!name) return { ok: false, reason: 'no tool was named' };
  if (!(connection.tool_allowlist || []).includes(name)) {
    return { ok: false, reason: `${name} is not one of the tools ${connection.label} is allowed to be asked for. The allowlist is set by an admin in Integrations.` };
  }
  if ((connection.write_allowlist || []).includes(name)) {
    return { ok: false, reason: `${name} changes something outside SILO, so it cannot be called while answering. Propose it instead and let the person approve it.` };
  }
  if (gmailNeedsApproval(connection, name)) {
    return { ok: false, reason: `${name} may change Gmail. Mark it “changes something” in Tools before proposing it for approval.` };
  }
  if (linearNeedsApproval(connection, name)) {
    return { ok: false, reason: `${name} changes or may change Linear. It cannot run here. Mark it “changes something” in Tools before proposing it for approval.` };
  }
  return { ok: true };
}

// Allowed to be PROPOSED: in the allowlist, and marked as changing something.
// A read tool proposed as a write would put a pointless card in front of a
// person, so it is refused in that direction too.
export function mayPropose(connection, tool) {
  const name = String(tool || '').trim();
  if (!name) return { ok: false, reason: 'no tool was named' };
  if (!(connection.tool_allowlist || []).includes(name)) {
    return { ok: false, reason: `${name} is not one of the tools ${connection.label} is allowed to be asked for.` };
  }
  if (!(connection.write_allowlist || []).includes(name)) {
    return { ok: false, reason: (linearNeedsApproval(connection, name) || gmailNeedsApproval(connection, name))
      ? `${name} must be marked “changes something” in Tools before it can be proposed for approval.`
      : `${name} is not marked as changing anything on ${connection.label}, so it is a read: call it instead of proposing it.` };
  }
  return { ok: true };
}

// Keeping a result: how SILO records WHEN a payload was true. The server's own
// as_of is preferred; absent, it stays null rather than being coalesced to
// now, because "the server did not say" is not the same as "true now".
export function resultAsOf(structured) {
  const keys = ['as_of', 'asOf', 'as_of_date', 'updated_at', 'updatedAt', 'retrieved_at', 'timestamp'];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 3) return null;
    for (const key of keys) {
      const value = node[key];
      if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        const hit = walk(value, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(structured, 0);
}

// ---- What a draft is allowed to say -------------------------------------
// Shared by Ask SILO (which checks a proposal before a person ever sees it)
// and by the runner (which checks it again against SILO's own record before
// sending). Two checks of the same rule on purpose: the first is a better
// error message, the second is the one that matters.

export const PDF_BASE64 = '{{po_pdf_base64}}';
export const PDF_FILENAME = '{{po_pdf_filename}}';

export function emailsIn(value, found = []) {
  if (typeof value === 'string') {
    for (const hit of value.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []) found.push(hit.toLowerCase());
  } else if (Array.isArray(value)) {
    for (const item of value) emailsIn(item, found);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) emailsIn(item, found);
  }
  return found;
}

// WHOSE address is the sender's. A mailbox tool needs to be told which
// account the message leaves from, and Resend REFUSES a send without one, so
// a draft that names no sender cannot be sent at all. The sender is not a
// recipient: nothing is delivered to it, and it has to be an address the
// provider has already verified for that account, which is not something a
// purchase order in SILO would ever carry. So the value under one of these
// keys is left out of the recipient check -- and ONLY that value.
//
// `reply_to` is deliberately NOT here. A reply-to address receives what the
// vendor writes back, which is a place a conversation can be taken to, so it
// stays inside the allowed list like any other recipient.
//
// Found live on 2026-12-05, the first real send: every address in the draft
// was judged, the from address among them, so the proposal was refused with
// "nobody put that on this purchase order" and no PO email could be sent
// through a provider that requires a sender.
const SENDER_KEYS = new Set(['from', 'sender', 'from_email', 'fromemail', 'sender_email', 'senderemail', 'from_address', 'fromaddress']);

// Every address the draft would REACH: the same walk as emailsIn, minus the
// value of a sender key. The key is matched on its own name wherever it sits,
// because a provider may nest it ({ message: { from } }), and the skip covers
// that value and its children, so a sender object with a name and an address
// is skipped whole.
export function recipientEmailsIn(value, found = []) {
  if (typeof value === 'string') {
    for (const hit of value.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []) found.push(hit.toLowerCase());
  } else if (Array.isArray(value)) {
    for (const item of value) recipientEmailsIn(item, found);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (SENDER_KEYS.has(String(key).toLowerCase())) continue;
      recipientEmailsIn(item, found);
    }
  }
  return found;
}

// A key that DELIVERS: the fields a provider actually sends to. Matched on a
// normalised name (to_email, toEmail and to-email are one key), because these
// are judged more strictly than anything else in the draft and a spelling must
// not be a way past that.
// The TO field alone, which is the one that has to carry the vendor: the same
// names action-registry.mjs maps SILO's recipient onto, so a key the builder
// filled is a key this recognises.
const TO_KEYS = new Set([
  'to', 'toemail', 'toemails', 'toaddress', 'toaddresses', 'recipient', 'recipients',
  'emailto', 'sendto',
]);

const DELIVERY_KEYS = new Set([
  ...TO_KEYS,
  'cc', 'ccemail', 'ccemails', 'ccaddress', 'ccaddresses', 'carboncopy',
  'bcc', 'bccemail', 'bccemails', 'bccaddress', 'bccaddresses', 'blindcopy',
  'replyto', 'replytoemail', 'replytoaddress', 'replyaddress',
]);

// A key that carries TEXT: the message itself, its subject, an attachment.
// An address here is being written, not addressed.
const TEXT_KEYS = new Set([
  'subject', 'subjectline', 'title',
  'text', 'body', 'message', 'plaintext', 'textbody', 'bodytext', 'messagebody',
  'content', 'plaintextbody', 'html', 'htmlbody', 'htmlcontent', 'markdown',
  'note', 'notes', 'comment', 'comments',
  'attachments', 'attachment', 'files', 'documents', 'filename', 'contentbase64', 'data',
]);

// Every address the draft would DELIVER to.
//
// Fail CLOSED on a name it does not know. A provider is free to call its
// recipient field whatever it likes, and listing the names SILO has seen would
// mean an unknown one (`destination`, say) got the message-text allowance and
// could be delivered to. So an address counts UNLESS it sits under a key that
// carries text, and the known delivery names only make the judgment stricter:
// inside one of those, even a sender key counts, because `to: { from: ... }`
// is an address under `to` and not a sender at all.
//
// The sender itself is exempt anywhere else, as it must be -- it is the
// address the mailbox sends from, not somebody being written to.
export function deliveryEmailsIn(value, found = [], mode = 'delivery') {
  if (typeof value === 'string') {
    if (mode !== 'text') {
      for (const hit of value.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []) found.push(hit.toLowerCase());
    }
  } else if (Array.isArray(value)) {
    for (const item of value) deliveryEmailsIn(item, found, mode);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const name = String(key).toLowerCase();
      const plain = name.replace(/[^a-z0-9]/g, '');
      if (mode !== 'addressed' && SENDER_KEYS.has(name)) continue;
      const next = DELIVERY_KEYS.has(plain) ? 'addressed'
        : mode === 'addressed' ? 'addressed'
        : TEXT_KEYS.has(plain) ? 'text'
        : mode;
      deliveryEmailsIn(item, found, next);
    }
  }
  return found;
}

// The addresses in the TO field, and nowhere else. Separate from the walk
// above because the two questions are opposite in direction: refusing an extra
// recipient should count every field it cannot rule out, while PROVING the
// vendor is being written to must count only the field that writes to them.
// A text key, a cc, a bcc, a reply-to and a name this does not know are all
// "not proof".
export function toFieldEmailsIn(value, found = [], inside = false) {
  if (typeof value === 'string') {
    if (inside) for (const hit of value.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []) found.push(hit.toLowerCase());
  } else if (Array.isArray(value)) {
    for (const item of value) toFieldEmailsIn(item, found, inside);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const name = String(key).toLowerCase();
      if (!inside && SENDER_KEYS.has(name)) continue;
      toFieldEmailsIn(item, found, inside || TO_KEYS.has(name.replace(/[^a-z0-9]/g, '')));
    }
  }
  return found;
}

// The arguments may address the recipient a person queued and the cc list
// they chose, and nobody else. An argument set that reaches nobody is refused
// too: a "sent" email addressed to no one would settle as done having gone
// nowhere.
//
// TWO checks, because the message and the envelope are not the same thing.
//
// `body` is the MESSAGE SILO stored for this purchase order -- what a person
// wrote or edited on the Factories page, or what po_vendor_email_draft
// composed from the company's own settings. Its addresses may APPEAR in the
// draft, because they are already in the email a person approved: the
// company's purchasing contact is signed at the bottom of every one of these
// messages, and judging that signature refuses the send outright. It is the
// STORED body that is read, never a body the arguments assert, so this widens
// what may appear by exactly the text SILO already holds and nothing a model
// can introduce.
//
// But appearing in the text is not permission to be DELIVERED to. A signature
// address moved into bcc or reply_to would receive the purchase order, or
// collect the vendor's reply, with nobody having chosen it. So a delivery
// field is judged against the queued recipient and cc list ALONE, and the body
// allowance does not reach it.
export function checkRecipients(args, { to, cc, body }) {
  const queued = new Set([
    String(to || '').toLowerCase(),
    ...(cc || []).map(x => String(x).toLowerCase()),
  ].filter(Boolean));
  const allowed = new Set([...queued, ...emailsIn(String(body || ''))].filter(Boolean));
  const used = new Set(recipientEmailsIn(args));
  const extra = [...used].filter(address => !allowed.has(address));
  if (extra.length) {
    return { ok: false, reason: `the draft would reach ${extra.join(', ')}, which nobody put on this purchase order in SILO` };
  }
  const delivered = [...new Set(deliveryEmailsIn(args))].filter(address => !queued.has(address));
  if (delivered.length) {
    return { ok: false, reason: `the draft would deliver to ${delivered.join(', ')}, which nobody put on this purchase order in SILO` };
  }
  // And the vendor must be in the TO FIELD. Reading this off every address in
  // the draft counted their address appearing in the MESSAGE TEXT as proof they
  // were being written to -- so an email that left them out of `to` altogether,
  // or carried them only as a cc, passed this check (found by Blake reviewing
  // 0c308c6). The one field that writes to them is the one that counts.
  if (!toFieldEmailsIn(args).includes(String(to || '').toLowerCase())) {
    return { ok: false, reason: 'the draft does not address the recipient this purchase order was queued to' };
  }
  return { ok: true };
}

// The bytes are never stored in a proposal: it carries a placeholder, and the
// runner fills it from the single-use link SILO mints at send time.
export function hasPlaceholder(value) {
  if (typeof value === 'string') return value === PDF_BASE64;
  if (Array.isArray(value)) return value.some(hasPlaceholder);
  if (value && typeof value === 'object') return Object.values(value).some(hasPlaceholder);
  return false;
}

export function fillPlaceholders(value, { base64, filename }) {
  if (typeof value === 'string') {
    if (value === PDF_BASE64) return base64;
    if (value === PDF_FILENAME) return filename;
    return value;
  }
  if (Array.isArray(value)) return value.map(item => fillPlaceholders(item, { base64, filename }));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillPlaceholders(v, { base64, filename })]));
  }
  return value;
}

// Gmail's "me" identifies the authenticated mailbox in resource paths; it
// isn't a destination. Never substitute a SILO login for the connected mailbox.
export function gmailNeedsRecipient(connection, tool, args) {
  if (String(connection || '').trim().toLowerCase() !== 'gmail' || tool !== 'send_message') return false;
  const values = Array.isArray(args?.to) ? args.to : [args?.to];
  // Gmail accepts bare addresses and RFC-style display names. This is not a
  // general email parser: only reject a missing To or the known self aliases.
  return !values.length || values.every((v) => v == null || (typeof v === 'string' && !v.trim()))
    || values.some((v) => typeof v === 'string' && /^(me|myself|self)$/i.test(v.trim()));
}
