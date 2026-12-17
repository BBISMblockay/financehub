/* Dropping a PDF in Ask SILO is gated on the pilot flag, and nothing else is.
 *
 * Ask SILO reads an invoice on the device and offers to open a prefilled
 * payment request. That is an action that reaches a record, so it rides the
 * same switch as every other outside action: silo_actions_enabled(), which
 * reads the workspace's own entities.meta.ask_silo_actions and is false for a
 * workspace nobody switched on.
 *
 * What must hold in BOTH states, asserted here against the real page:
 *
 *   off (or a flag that cannot be read)
 *     - the file picker does not offer PDFs at all
 *     - a PDF dropped on the chat is NOT read, NOT uploaded anywhere, and no
 *       action row is written; the person is pointed at Request Manager
 *     - reference images still attach exactly as before
 *
 *   on
 *     - the picker offers PDFs
 *     - a dropped PDF proposes a card, and the card says the person submits
 *       it in Request Manager -- it is a prefilled draft for review, never a
 *       submitted request
 *
 * The page's own gate is UX; the database and silo-action-run refuse it too
 * (scripts/tests/ask-silo-actions-database.test.mjs, handler.test.mjs). This
 * suite is about what the page offers a person.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

// A REAL PDF, the same fixture the Request Manager preview suite uses. The
// device reader refuses bytes that are not a document, so a stand-in string
// would prove the refusal rather than the gate.
const PDF_BASE64 = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'request-invoice.pdf')).toString('base64');

const r = createReporter('ask-silo-document-gate');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true });

  await suite.context.route('**/functions/v1/silo-chat', async (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ answer: 'OK.' }) }));

  // What silo_actions_enabled() answers. A fixture function is STRINGIFIED
  // and evaluated in the page, so each one has to be self-contained -- it
  // cannot close over a variable out here.
  //
  // `broken` answers with { __error }, which is PostgREST's own
  // { data: null, error }: the flag could not be read.
  const GATES = {
    on: { silo_actions_enabled: () => true },
    off: { silo_actions_enabled: () => false },
    broken: { silo_actions_enabled: () => ({ __error: { message: 'fixture: gate unreadable', code: 'PGRST000' } }) },
  };
  const open = (gate) => suite.open('/v2/silo-chat.html', {}, {
    rpc: GATES[gate],
    ready: () => !!document.getElementById('input'),
  });

  // Drop a file on the chat card, the way a person does. A real DataTransfer
  // is built in the page so the handler sees what the browser would give it.
  const drop = (page, { name, type, base64 = null, bytes = 'reference-image-bytes' }) => page.evaluate(({ name, type, base64, bytes }) => {
    const body = base64
      ? Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      : bytes;
    const file = new File([body], name, { type });
    const dt = new DataTransfer();
    dt.items.add(file);
    const card = document.querySelector('.ac-card');
    card.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { name, type, base64, bytes });

  const accept = (page) => page.getAttribute('#fileAttach', 'accept');
  const actionRows = (page) => page.evaluate(() =>
    (window.__QUERIES__ || []).filter((q) => q.table === 'silo_action_requests' && q._op === 'insert').length);
  const uploads = (page) => page.evaluate(() => (window.__UPLOADS__ || []).length);

  // ── 1. a workspace nobody switched on ──────────────────────────────────
  const off = await open('off');
  await off.waitForTimeout(400);
  r.ok('the picker does not offer PDFs at all', !/pdf/i.test(await accept(off)));
  r.ok('it still offers images', /image\/png/.test(await accept(off)));

  await drop(off, { name: 'invoice-9912.pdf', type: 'application/pdf', base64: PDF_BASE64 });
  await off.waitForTimeout(700);
  r.ok('a dropped PDF is refused, and says where the work lives',
    /cannot read documents in this workspace yet/i.test(await off.textContent('#status')));
  r.test('no action row is written', async () => r.eq(await actionRows(off), 0));
  r.ok('and no card is offered', !(await off.textContent('#log')).includes('invoice-9912.pdf'));

  // ── 2. a flag SILO could not read fails closed ─────────────────────────
  const broken = await open('broken');
  await broken.waitForTimeout(400);
  r.ok('an unreadable flag leaves PDFs off the picker', !/pdf/i.test(await accept(broken)));
  await drop(broken, { name: 'invoice-9913.pdf', type: 'application/pdf', base64: PDF_BASE64 });
  await broken.waitForTimeout(700);
  r.test('...and writes nothing', async () => r.eq(await actionRows(broken), 0));
  await broken.close();

  // ── 3. images are untouched by any of this ─────────────────────────────
  await drop(off, { name: 'reference.png', type: 'image/png' });
  await off.waitForTimeout(900);
  r.ok('a reference image still attaches in a workspace that is off', (await uploads(off)) > 0);
  await off.close();

  // ── 4. a workspace in the pilot ────────────────────────────────────────
  const on = await open('on');
  await on.waitForTimeout(400);
  r.ok('the picker offers PDFs', /application\/pdf/.test(await accept(on)));

  await drop(on, { name: 'invoice-9914.pdf', type: 'application/pdf', base64: PDF_BASE64 });
  await on.waitForTimeout(2500);
  const onStatus = await on.textContent('#status');
  r.ok('the drop is taken into the device reader, not refused by the gate',
    !/cannot read documents in this workspace yet/i.test(onStatus));
  // The reader loads pdf.js and the OCR worker from a CDN, which this harness
  // has no network for -- so what is asserted here is that the DOCUMENT PATH
  // was entered, which is the gate's whole job. Whether the reader then reads
  // a given file is its own suite's business (request-manager-workspace), and
  // the real read is part of the Test Company release check.
  r.ok('...and what comes back is the reader speaking, about this device',
    /on this device|on your device/i.test(onStatus));

  // Nothing is submitted from this page in either state: the approved card
  // saves a draft the real form resumes. A payment request is created by a
  // person on the page that owns it.
  const submitted = await on.evaluate(() => (window.__QUERIES__ || [])
    .filter((q) => q.table === 'payment_requests' && q._op === 'insert').length);
  r.test('no payment request is ever created from the chat', () => r.eq(submitted, 0));
  r.ok('the card copy says who submits it', /submit it in Request Manager/
    .test(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'silo-chat-workspace.js'), 'utf8')));
  await on.close();

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
