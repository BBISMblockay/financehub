// The no-model build: SILO's own draft onto whatever shape a connected
// server published, with nothing invented.
//
// Every test here is about a specific way a guess could send an email
// somewhere nobody chose, or claim to have attached a document it did not.
// The build refusing is a pass: the typed route, where a model reads the
// schema, is still there.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildToolArguments, capabilityFor, isFreeText, missingInputs, toolTakesSender,
  resolveLocalRef,
} from './action-registry.mjs';
import { checkRecipients, hasPlaceholder, PDF_BASE64, PDF_FILENAME } from './connections-lib.mjs';

// The schema a real hosted mail server publishes, trimmed to the shape that
// matters: recipients as an ARRAY, a sender as a string, an attachment whose
// bytes go in `content`, and a required free-text field SILO knows nothing
// about.
const MAIL_SCHEMA = {
  type: 'object',
  required: ['to', 'context'],
  properties: {
    to: { type: 'array', items: { type: 'string' } },
    cc: { type: 'array', items: { type: 'string' } },
    bcc: { type: 'array', items: { type: 'string' } },
    from: { type: 'string' },
    replyTo: { type: 'array', items: { type: 'string' } },
    subject: { type: 'string' },
    text: { type: 'string' },
    html: { type: 'string' },
    context: { type: 'string', description: 'Why you are calling this tool.' },
    attachments: {
      type: 'array',
      items: {
        anyOf: [
          { type: 'object', required: ['filename'], properties: { filename: { type: 'string' }, content: { type: 'string' }, url: { type: 'string' } } },
          { type: 'object', required: ['fileId'], properties: { fileId: { type: 'string', format: 'uuid' } } },
        ],
      },
    },
  },
};

const DRAFT = {
  to: 'orders@factory.example',
  cc: ['brett@buyer.example'],
  subject: 'PO 341',
  body: 'Please find attached purchase order PO 341.',
  sender: 'po@sender.example',
  attachment_filename: 'PO-341.pdf',
};

const PURPOSE = 'Sending a purchase order document to a supplier.';
const build = (schema, draft = DRAFT) => buildToolArguments({ schema, draft, purpose: PURPOSE });

test('a published schema is enough: the whole send is built with no model', () => {
  const out = build(MAIL_SCHEMA);
  assert.equal(out.ok, true);
  assert.deepEqual(out.arguments.to, ['orders@factory.example']);
  assert.deepEqual(out.arguments.cc, ['brett@buyer.example']);
  assert.equal(out.arguments.from, 'po@sender.example');
  assert.equal(out.arguments.subject, 'PO 341');
  assert.equal(out.arguments.text, DRAFT.body);
  // A required field SILO has no value for, filled with what SILO is doing
  // and nothing about the people involved.
  assert.equal(out.arguments.context, PURPOSE);
  assert.deepEqual(out.arguments.attachments, [{ filename: PDF_FILENAME, content: PDF_BASE64 }]);
  // And it satisfies the two rules the runner checks again at send time.
  assert.equal(checkRecipients(out.arguments, { to: DRAFT.to, cc: DRAFT.cc }).ok, true);
  assert.equal(hasPlaceholder(out.arguments), true);
});

test('nothing is put anywhere nobody chose: no bcc, no reply-to, no html', () => {
  const out = build(MAIL_SCHEMA);
  assert.equal(out.ok, true);
  assert.equal('bcc' in out.arguments, false);
  assert.equal('replyTo' in out.arguments, false);
  // A reply-to is a place the conversation can be taken, so SILO never adds
  // one itself -- and the recipient check would refuse it anyway.
  assert.equal('html' in out.arguments, false);
});

test('an empty cc list is left out rather than sent as nothing', () => {
  const out = build(MAIL_SCHEMA, { ...DRAFT, cc: [] });
  assert.equal(out.ok, true);
  assert.equal('cc' in out.arguments, false);
});

test('a near-miss key is not a recipient key', () => {
  // `reply_to`, `to_name` and `recipient_count` all contain a recipient word.
  // None of them is where a recipient goes, and a substring rule put a
  // purchase order's address in all three.
  const schema = {
    type: 'object',
    required: [],
    properties: {
      to: { type: 'string' },
      reply_to: { type: 'string' },
      to_name: { type: 'string' },
      recipient_count: { type: 'number' },
      subject: { type: 'string' },
      text: { type: 'string' },
      attachments: { type: 'array', items: { type: 'object', required: ['filename'], properties: { filename: { type: 'string' }, content: { type: 'string' } } } },
    },
  };
  const out = build(schema);
  assert.equal(out.ok, true);
  assert.equal(out.arguments.to, 'orders@factory.example');
  assert.equal('reply_to' in out.arguments, false);
  assert.equal('to_name' in out.arguments, false);
  assert.equal('recipient_count' in out.arguments, false);
});

test('a tool with no sender argument is not given one', () => {
  const { from, ...noSender } = MAIL_SCHEMA.properties;
  const out = build({ ...MAIL_SCHEMA, properties: noSender });
  assert.equal(out.ok, true);
  assert.equal('from' in out.arguments, false);
  assert.equal(toolTakesSender({ ...MAIL_SCHEMA, properties: noSender }), false);
  assert.equal(toolTakesSender(MAIL_SCHEMA), true);
});

test('a cc list cannot be squeezed into one string', () => {
  const schema = {
    type: 'object',
    required: [],
    properties: {
      to: { type: 'string' },
      cc: { type: 'string' },
      subject: { type: 'string' },
      text: { type: 'string' },
      attachments: { type: 'array', items: { type: 'object', required: ['filename'], properties: { filename: { type: 'string' }, content: { type: 'string' } } } },
    },
  };
  const two = build(schema, { ...DRAFT, cc: ['a@x.example', 'b@x.example'] });
  assert.equal(two.ok, false);
  assert.match(two.reason, /cc/);
  // One cc address does fit a string field, so that one is built.
  const one = build(schema, { ...DRAFT, cc: ['a@x.example'] });
  assert.equal(one.ok, true);
  assert.equal(one.arguments.cc, 'a@x.example');
});

test('a required field that is not free text stops the build instead of being guessed', () => {
  for (const [name, schema] of [
    ['templateId', { type: 'string', minLength: 1 }],
    ['audience_id', { type: 'string', format: 'uuid' }],
    ['mode', { type: 'string', enum: ['draft', 'send'] }],
    ['apiKey', { type: 'string' }],
  ]) {
    const out = build({
      ...MAIL_SCHEMA,
      required: ['to', name],
      properties: { ...MAIL_SCHEMA.properties, [name]: schema },
    });
    assert.equal(out.ok, false, `${name} should not be invented`);
    assert.match(out.reason, new RegExp(name));
    assert.equal(isFreeText(name, schema), false);
  }
});

test('a server that publishes no schema, or no attachment shape, is refused', () => {
  assert.equal(build({ type: 'object' }).ok, false);
  assert.equal(build(null).ok, false);
  const noInlineBytes = {
    ...MAIL_SCHEMA,
    properties: {
      ...MAIL_SCHEMA.properties,
      attachments: { type: 'array', items: { type: 'object', required: ['fileId'], properties: { fileId: { type: 'string' } } } },
    },
  };
  const out = build(noInlineBytes);
  assert.equal(out.ok, false);
  assert.match(out.reason, /attachment/);
});

test('a mail tool missing any of the four things a PO email needs is refused', () => {
  for (const drop of ['to', 'subject', 'text', 'attachments']) {
    const properties = { ...MAIL_SCHEMA.properties };
    delete properties[drop];
    const out = build({ ...MAIL_SCHEMA, required: [], properties });
    assert.equal(out.ok, false, `${drop} missing should refuse`);
  }
});

test('the document bytes are never in the built arguments', () => {
  const out = build(MAIL_SCHEMA);
  const json = JSON.stringify(out.arguments);
  assert.equal(json.includes(PDF_BASE64), true);
  // The placeholder, and nothing that looks like a payload: the runner fills
  // it from the single-use link at send time.
  assert.equal(/[A-Za-z0-9+/]{200,}={0,2}/.test(json), false);
});

// ---- the registry's own half -------------------------------------------

test('a missing input names the question and the record it is kept on', () => {
  const capability = capabilityFor('send_po_email');
  const missing = missingInputs(capability, {
    draft: { to: '', sender: '' },
    context: {
      tool_takes_sender: true,
      factory_id: 'f1', factory_name: 'Pilot Test Vendor',
      connection_id: 'c1', connection_label: 'Resend',
    },
    values: {},
  });
  assert.deepEqual(missing.map(m => m.key), ['to', 'sender']);
  assert.match(missing[0].question, /Pilot Test Vendor/);
  assert.deepEqual(missing[0].save_to, { record: 'factories', column: 'contact_email', label: 'Pilot Test Vendor' });
  assert.deepEqual(missing[1].save_to, { record: 'silo_mcp_connections', column: 'sender_address', label: 'Resend' });
});

test('an input the person just answered is not asked for again', () => {
  const capability = capabilityFor('send_po_email');
  const missing = missingInputs(capability, {
    draft: { to: '', sender: '' },
    context: { tool_takes_sender: true, factory_name: 'Vendor', connection_label: 'Resend' },
    values: { to: 'orders@factory.example', sender: 'po@sender.example' },
  });
  assert.deepEqual(missing, []);
});

test('a sender is not asked for when the tool takes none', () => {
  const capability = capabilityFor('send_po_email');
  const missing = missingInputs(capability, {
    draft: { to: 'orders@factory.example', sender: '' },
    context: { tool_takes_sender: false, connection_label: 'Gmail' },
    values: {},
  });
  assert.deepEqual(missing, []);
});

test('every registered input says where it is kept, or it cannot be saved', () => {
  for (const capability of Object.values({ send_po_email: capabilityFor('send_po_email') })) {
    for (const input of capability.inputs) {
      assert.ok(input.record.table, 'an input needs a record');
      assert.ok(input.record.column, 'an input needs a column');
      assert.ok(input.record.id_field, 'an input needs to say which row');
      assert.equal(typeof input.question, 'function');
    }
  }
});

// ---- a shape named by reference (live, 2026-12-08) -----------------------
// A mailbox server published its attachment as `items: {$ref: "#/$defs/..."}`.
// Read as shapeless, the whole tool was refused and a person was told no
// sending tool was switched on. The schema below is that server's shape with
// the descriptions removed; nothing in the builder names the server.
const REF_SCHEMA = {
  type: 'object',
  $defs: {
    Attachment: {
      type: 'object',
      required: ['content'],
      properties: {
        id: { type: 'string', readOnly: true },
        inline: { type: 'boolean' },
        content: { type: 'string', format: 'byte' },
        filename: { type: 'string' },
        mimeType: { type: 'string' },
      },
    },
  },
  properties: {
    to: { type: 'array', items: { type: 'string' } },
    cc: { type: 'array', items: { type: 'string' } },
    bcc: { type: 'array', items: { type: 'string' } },
    subject: { type: 'string' },
    body: { type: 'string' },
    htmlBody: { type: 'string' },
    attachments: { type: 'array', items: { $ref: '#/$defs/Attachment' } },
    includeSignature: { type: 'boolean' },
  },
};

test('an attachment shape named by $ref is followed, and the file says it is a PDF', () => {
  const out = build(REF_SCHEMA);
  assert.equal(out.ok, true, out.reason);
  assert.deepEqual(out.arguments.attachments, [{ filename: PDF_FILENAME, content: PDF_BASE64, mimeType: 'application/pdf' }]);
  assert.deepEqual(out.arguments.to, ['orders@factory.example']);
  assert.equal(out.arguments.bcc, undefined);
  assert.equal(out.arguments.htmlBody, undefined);
  assert.equal(out.arguments.includeSignature, undefined);
});

test('draft-07 definitions, a $ref on the property itself, and a $ref inside anyOf all resolve', () => {
  const draft07 = { ...REF_SCHEMA, $defs: undefined, definitions: REF_SCHEMA.$defs,
    properties: { ...REF_SCHEMA.properties, attachments: { type: 'array', items: { $ref: '#/definitions/Attachment' } } } };
  assert.equal(build(draft07).ok, true);
  const onProperty = { ...REF_SCHEMA, $defs: { ...REF_SCHEMA.$defs, Files: { type: 'array', items: { $ref: '#/$defs/Attachment' } } },
    properties: { ...REF_SCHEMA.properties, attachments: { $ref: '#/$defs/Files' } } };
  assert.equal(build(onProperty).ok, true);
  const inAnyOf = { ...REF_SCHEMA,
    properties: { ...REF_SCHEMA.properties, attachments: { type: 'array', items: { anyOf: [{ type: 'object', properties: { fileId: { type: 'string' } } }, { $ref: '#/$defs/Attachment' }] } } } };
  assert.equal(build(inAnyOf).ok, true);
});

test('a referenced item that itself offers several shapes has them all considered', () => {
  const schema = { ...REF_SCHEMA,
    $defs: { ...REF_SCHEMA.$defs, Either: { anyOf: [{ type: 'object', properties: { fileId: { type: 'string' } } }, { $ref: '#/$defs/Attachment' }] } },
    properties: { ...REF_SCHEMA.properties, attachments: { type: 'array', items: { $ref: '#/$defs/Either' } } } };
  assert.equal(build(schema).ok, true);
});

test('a reference SILO cannot follow is a refusal, never a guess or a hang', () => {
  const pointing = (ref, defs = REF_SCHEMA.$defs) => ({ ...REF_SCHEMA, $defs: defs,
    properties: { ...REF_SCHEMA.properties, attachments: { type: 'array', items: { $ref: ref } } } });
  for (const schema of [
    pointing('#/$defs/Missing'),
    pointing('https://example.test/schema.json#/Attachment'),
    pointing('#/$defs/Loop', { Loop: { $ref: '#/$defs/Loop' } }),
    pointing('#/$defs/__proto__'),
  ]) {
    const out = build(schema);
    assert.equal(out.ok, false);
    assert.match(out.reason, /attachment/);
  }
  assert.equal(resolveLocalRef({ $ref: '#/toString' }, {}), null, 'an inherited member is not a definition');
  assert.equal(resolveLocalRef({ $ref: '#/$defs/Loop' }, { $defs: { Loop: { $ref: '#/$defs/Loop' } } }), null, 'a loop ends unresolved');
  assert.equal(resolveLocalRef({ $ref: '#/a~1b/c~0d' }, { 'a/b': { 'c~d': { type: 'string' } } }).type, 'string');
});

test('a file type is only written where the shape takes a free one', () => {
  const withMime = (mime) => ({ ...REF_SCHEMA, $defs: { Attachment: { ...REF_SCHEMA.$defs.Attachment,
    properties: { ...REF_SCHEMA.$defs.Attachment.properties, mimeType: mime } } } });
  assert.equal(build(withMime({ type: 'string', enum: ['image/png'] })).arguments.attachments[0].mimeType, undefined);
  assert.equal(build(withMime({ type: 'string', enum: ['image/png', 'application/pdf'] })).arguments.attachments[0].mimeType, 'application/pdf');
  // The older schema in this file publishes no type field: nothing is added.
  assert.deepEqual(Object.keys(build(MAIL_SCHEMA).arguments.attachments[0]).sort(), ['content', 'filename']);
});
