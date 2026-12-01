// scripts/tests/po-document.test.mjs
//
// The po-document edge function: ONE purchase order as a PDF. It exists because
// SILO's PO had only ever been a browser print window, so an AI sending a PO to
// its factory had nothing to attach (Blake, 2026-11-28: "it would attach said
// pos with drafted copy based on po factors etc").
//
// Two callers, and they are the whole security story:
//   1. ?t=<token>  -- the single-use key minted when a connection claimed that
//      PO's queued email. It must be live, unexpired, and open exactly one PO.
//   2. Authorization: Bearer -- a person's own session. The PO is read with
//      THAT token, so RLS decides; this function has no opinion about who may
//      read a PO and must not be talked into one.
//
// pdf-lib is a Deno/esm.sh import and cannot be loaded here, so the renderer is
// exercised with a RECORDING stand-in: it proves what the document says and in
// what order, which is the part that can silently go wrong. Deno's own type
// check covers the import.
//
// Run: node scripts/tests/po-document.test.mjs
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createPoDocumentHandler } from '../../supabase/functions/po-document/handler.mjs';
import { renderPurchaseOrder, identity, poDate, wrap } from '../../supabase/functions/po-document/render.mjs';

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); process.exit(1); }
}

// ── a pdf-lib stand-in that records what was asked of it ──────────────────
function fakePdfLib() {
  const drawn = [];
  const font = (tag) => ({
    tag,
    widthOfTextAtSize: (s, size) => String(s).length * size * 0.5,
  });
  const page = () => ({
    drawText: (s, o) => drawn.push({ kind: 'text', s: String(s), ...o }),
    drawLine: (o) => drawn.push({ kind: 'line', ...o }),
  });
  const pages = [];
  const doc = {
    meta: {},
    setTitle: (t) => { doc.meta.title = t; },
    setProducer: (t) => { doc.meta.producer = t; },
    setCreator: (t) => { doc.meta.creator = t; },
    embedFont: async (tag) => font(tag),
    addPage: (size) => { const p = page(); p.size = size; pages.push(p); return p; },
    getPages: () => pages,
    save: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]),   // "%PDF"
  };
  return {
    drawn, pages, doc,
    lib: {
      PDFDocument: { create: async () => doc },
      StandardFonts: { Helvetica: 'reg', HelveticaBold: 'bold' },
      rgb: (r, g, b) => ({ r, g, b }),
    },
  };
}

/** The sheet letter-spaced its small-cap labels, and pdf-lib has no
 *  letter-spacing, so the renderer places those characters one at a time.
 *  Runs of single characters on the SAME line, left to right, are glued back
 *  into the word they spell -- which is what a reader sees. A new line, or a
 *  jump back to the left or a gap of more than a character (the next column's
 *  heading) ends the run, so two labels side by side do not run into each
 *  other. */
function words(draws) {
  const out = [];
  let run = '';
  let prev = null;
  const flush = () => { if (run) out.push(run); run = ''; };
  for (const d of draws) {
    const lone = String(d.s).length === 1;
    // Next to the one before it: same line, to its right, and no more than a
    // character away -- a column apart is a different label, not a word.
    const joins = lone && prev && prev.y === d.y
      && d.x >= prev.x && d.x - prev.x <= prev.size * 1.5;
    if (!lone || !joins) flush();
    if (lone) { run += d.s; prev = d; continue; }
    out.push(String(d.s));
    prev = d;
  }
  flush();
  return out;
}

const PO = {
  id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  po_name: 'A-1150',
  factory_id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
  order_date: '2026-11-25',
  req_ship_date: '2027-01-22',
  expected_arrival_date: '2027-03-08',
  status: 'Draft',
  notes: 'Use the new neck label.',
  is_new_product_po: true,
  company_entity_id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
};
const FACTORY = { factory_name: 'Incotexco', contact_name: 'Ana', contact_email: 'ana@incotexco.test',
                  payment_terms: '30/70', shipping_terms: 'FOB Cartagena' };
const LINES = [
  { title_snapshot: 'Vintage Tee', sku_snapshot: 'VT-NVY-M', variant_title_snapshot: 'M', qty: 500,
    upc_snapshot: '0001', product_type_snapshot: 'Tees', line_notes: 'Use the new neck label.' },
  { title_snapshot: 'Vintage Tee', sku_snapshot: 'VT-NVY-S', variant_title_snapshot: 'S', qty: 400,
    upc_snapshot: '0002', product_type_snapshot: 'Tees', line_notes: '--' },
  { title_snapshot: 'Field Hoodie', sku_snapshot: 'FH-CHR', variant_title_snapshot: 'L', qty: 650,
    upc_snapshot: '0003', product_type_snapshot: 'Fleece' },
];

// ── the renderer ──────────────────────────────────────────────────────────
await check('a date is printed exactly as the browser sheet printed it', () => {
  // The sheet printed the stored value. Reformatting it makes a document that
  // is not the one people already print (Chris Clements, 2026-12-01).
  assert.equal(poDate('2026-11-25'), '2026-11-25');
  assert.equal(poDate('2026-11-25T23:00:00Z'), '2026-11-25');   // not the 26th anywhere
  assert.equal(poDate(''), '');
  assert.equal(poDate(null), '');
});

await check('a word too long for the column is broken across lines, never cut off', () => {
  const font = { widthOfTextAtSize: (s, size) => s.length * size };
  assert.deepEqual(wrap(font, 'aa bb cc', 1, 5), ['aa bb', 'cc']);
  // A SKU has no spaces, and half a SKU is not something a factory can act on.
  const long = wrap(font, 'MLB-2XL-WS26GogglesTee(Brewers)-Mens', 1, 10);
  assert.ok(long.length > 1, 'it wraps rather than truncating');
  assert.equal(long.join(''), 'MLB-2XL-WS26GogglesTee(Brewers)-Mens', 'every character survives');
  assert.ok(long.every((l) => l.length <= 10), 'and each line fits the column');
});

await check('the identity block falls back the way the browser PO does', () => {
  const full = identity({ settings: { legal_name: 'Company A Inc.', city: 'Phoenix', region: 'AZ', postal_code: '85004',
                                      purchasing_contact_name: 'Blake', purchasing_contact_email: 'p@a.test' },
                          entity: { title: 'Company A' } });
  assert.equal(full.name, 'Company A Inc.');
  assert.ok(full.shipTo.includes('Phoenix, AZ 85004'));
  assert.deepEqual(full.contact, ['Blake', 'p@a.test']);
  assert.equal(full.footer, 'Company A Inc. Purchase Order');

  const bare = identity({ settings: {}, entity: { title: 'Company A' }, user: { email: 'me@a.test' } });
  assert.equal(bare.name, 'Company A', 'no legal name falls back to the workspace title');
  assert.deepEqual(bare.contact, ['me@a.test'], 'no purchasing contact falls back to the person');

  const nothing = identity({});
  assert.equal(nothing.name, '');
  assert.deepEqual(nothing.shipTo, [], 'never a placeholder, never another tenant');
  assert.equal(nothing.footer, 'Purchase Order');
});

await check('the cover sheet is the builder\'s cover sheet', async () => {
  const fake = fakePdfLib();
  const bytes = await renderPurchaseOrder(
    { po: PO, factory: FACTORY, lines: LINES, identity: identity({ settings: { legal_name: 'Company A Inc.' } }) },
    fake.lib);
  assert.ok(bytes instanceof Uint8Array && bytes.length > 0, 'it returns bytes');
  const said = words(fake.drawn.filter((d) => d.kind === 'text'));
  const all = said.join(' | ');

  // The same blocks, in the same words, as the sheet v2/po-builder.html printed.
  assert.ok(said.includes('Purchase Order') && said.includes('PO NUMBER'), 'the masthead');
  assert.ok(said.includes('COMPANY A INC.'), 'whose purchase order it is');
  assert.ok(said.includes('A-1150'), 'the PO name');
  assert.ok(said.includes('FACTORY & SHIPPING') && all.includes('Incotexco'), 'who it is for');
  assert.ok(said.includes('PO SUMMARY'), 'the summary block');
  assert.ok(all.includes('2026-11-25') && all.includes('2027-01-22'), 'its dates');
  assert.ok(said.includes('TOTAL STYLES') && said.includes('2'), 'two styles');
  assert.ok(said.includes('TOTAL UNITS') && said.includes('1,550'), 'and the units, grouped');
  assert.ok(said.includes('PRODUCTION REQUIREMENTS') && all.includes('New Product'), 'what kind of order');
  assert.ok(said.includes('VENDOR NOTES') && all.includes('Use the new neck label.'), 'its notes');
  // LANDSCAPE. This is what the people printing it asked for, and a portrait
  // page makes every title and SKU wrap two or three lines deep.
  for (const pg of fake.pages) {
    assert.ok(pg.size[0] > pg.size[1], `a page is not landscape: ${pg.size.join(' x ')}`);
  }
  assert.equal(fake.doc.meta.title, 'A-1150');
  assert.equal(fake.doc.meta.producer, 'SILO');
});

await check('one detail page per product, its lines in size order', async () => {
  const fake = fakePdfLib();
  await renderPurchaseOrder(
    { po: PO, factory: FACTORY, lines: LINES, identity: identity({}) }, fake.lib);
  assert.equal(fake.pages.length, 3, 'a cover and one page per product');
  const said = words(fake.drawn.filter((d) => d.kind === 'text'));

  // Products in title order, so the hoodie's page comes before the tee's.
  assert.ok(said.indexOf('Field Hoodie') < said.indexOf('Vintage Tee'), 'products in title order');
  assert.ok(said.includes('FLEECE') && said.includes('TEES'), 'each page is kickered with its product type');
  for (const h of ['UPC CODE', 'PRODUCT TITLE', 'SKU', 'VARIANT', 'QTY']) {
    assert.equal(said.filter((s) => s === h).length, 2, `${h} must head both detail pages`);
  }
  for (const l of LINES) assert.ok(said.includes(l.sku_snapshot), `${l.sku_snapshot} was lost`);
  // S before M: the sheet sorted a style's lines by size, not by SKU.
  assert.ok(said.indexOf('VT-NVY-S') < said.indexOf('VT-NVY-M'), 'sizes in order');
  assert.ok(said.includes('Total Units in style: ') && said.includes('900'), 'the style total');
  assert.ok(said.includes('Use the new neck label.'), 'a line note is printed under its line');
  assert.ok(!said.includes('--'), 'a note with neither letter nor digit is not printed to a factory');
});

await check('a PO with no factory, no notes and no lines still renders', async () => {
  const fake = fakePdfLib();
  const bytes = await renderPurchaseOrder(
    { po: { po_name: 'A-2' }, factory: {}, lines: [], identity: identity({}) }, fake.lib);
  assert.ok(bytes.length > 0);
  assert.equal(fake.pages.length, 1, 'the cover on its own');
  const all = words(fake.drawn.filter((d) => d.kind === 'text')).join(' | ');
  assert.ok(all.includes('A-2'));
  assert.ok(all.includes('0'), 'nought units, not a blank');
  assert.ok(!all.includes('undefined') && !all.includes('null'), `a missing value was printed: ${all}`);
});

await check('a style with more lines than a page holds carries on, headed and numbered', async () => {
  const fake = fakePdfLib();
  const many = Array.from({ length: 120 }, (_, i) => ({
    title_snapshot: 'One Big Style', sku_snapshot: `SKU-${i}`, variant_title_snapshot: 'M', qty: 10,
  }));
  await renderPurchaseOrder({ po: PO, factory: FACTORY, lines: many, identity: identity({}) }, fake.lib);
  assert.ok(fake.pages.length > 2, 'it paginated within the style');
  const said = words(fake.drawn.filter((d) => d.kind === 'text'));
  assert.ok(said.filter((s) => s === 'PRODUCT TITLE').length === fake.pages.length - 1,
    'the table header must repeat on every detail page, or a later page is a wall of unlabelled columns');
  for (let i = 2; i <= fake.pages.length; i += 1) {
    assert.ok(said.includes(`A-1150 · Page ${i}`), `page ${i} has no number`);
  }
  for (const l of many) assert.ok(said.includes(l.sku_snapshot), `${l.sku_snapshot} was lost`);
});

// ── the handler ───────────────────────────────────────────────────────────
const ENV = {
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

/** A PostgREST stand-in. `rowsFor(path)` answers; every call is recorded. */
function fakeFetch(rowsFor) {
  const calls = [];
  const impl = async (url, opts) => {
    const path = String(url).replace(`${ENV.SUPABASE_URL}/rest/v1/`, '');
    calls.push({ path, auth: opts.headers.authorization, apikey: opts.headers.apikey });
    const out = rowsFor(path, calls);
    if (out && out.status) {
      return { ok: false, status: out.status, text: async () => out.body || '{}' };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(out || []) };
  };
  impl.calls = calls;
  return impl;
}

const TOKEN = 'a'.repeat(64);
async function tokenHash(t) {
  const d = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const HASH = await tokenHash(TOKEN);

const liveQueue = (over = {}) => [{
  po_header_id: PO.id, status: 'claimed',
  doc_token_expires_at: new Date(Date.now() + 3600e3).toISOString(), ...over,
}];

function rowsFor(path) {
  if (path.startsWith('po_vendor_emails')) return path.includes(HASH) ? liveQueue() : [];
  if (path.startsWith('po_headers')) return path.includes(PO.id) ? [PO] : [];
  if (path.startsWith('po_lines')) return LINES;
  if (path.startsWith('factories')) return [FACTORY];
  if (path.startsWith('company_settings')) return [{ legal_name: 'Company A Inc.' }];
  if (path.startsWith('entities')) return [{ title: 'Company A' }];
  return [];
}

function make(rows = rowsFor) {
  const fake = fakePdfLib();
  const fetchImpl = fakeFetch(rows);
  const handle = createPoDocumentHandler({
    env: ENV, fetchImpl, pdfLib: fake.lib, renderPurchaseOrder, identity, cryptoImpl: webcrypto,
  });
  return { handle, fetchImpl, fake };
}
const get = (q, headers = {}) => new Request(`https://fn.example.test/po-document${q}`, { headers });

await check('a live token hands over that one PO as a PDF attachment', async () => {
  const { handle, fetchImpl } = make();
  const res = await handle(get(`?t=${TOKEN}`));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="A-1150.pdf"');
  assert.equal(res.headers.get('cache-control'), 'no-store');

  const lookup = fetchImpl.calls[0];
  assert.ok(lookup.path.includes(`doc_token_hash=eq.${HASH}`), 'it looks the token up by its HASH');
  assert.ok(!lookup.path.includes(TOKEN), 'the raw token must never be sent to the database');
});

// Production, 2026-12-01: the lookup went out as the PUBLIC key in `apikey`
// beside the service-role bearer. The Data API answered 401 before anything
// reached Postgres, and every document link came back 502 lookup_failed.
await check('every read pairs its apikey with its bearer', async () => {
  const { handle, fetchImpl } = make();
  assert.equal((await handle(get(`?t=${TOKEN}`))).status, 200);
  assert.ok(fetchImpl.calls.length > 1);
  for (const c of fetchImpl.calls) {
    assert.equal(c.auth, `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}`, `${c.path} bearer`);
    assert.equal(c.apikey, ENV.SUPABASE_SERVICE_ROLE_KEY,
      `${c.path} sent apikey ${c.apikey} with a service-role bearer -- the Data API refuses that pair`);
  }

  const person = make();
  assert.equal((await person.handle(get(`?po=${PO.id}`, { authorization: 'Bearer person-jwt' }))).status, 200);
  assert.ok(person.fetchImpl.calls.length > 1);
  for (const c of person.fetchImpl.calls) {
    assert.equal(c.apikey, ENV.SUPABASE_ANON_KEY,
      `${c.path} must carry the public key with a person's own session, as the browser does`);
  }
});

await check('a refused lookup is reported as a configuration fault, not a bad link', async () => {
  const { handle } = make((p) => (p.startsWith('po_vendor_emails') ? { status: 401, body: '{}' } : rowsFor(p)));
  const res = await handle(get(`?t=${TOKEN}`));
  assert.equal(res.status, 500, 'a 401 from the Data API is this service failing, not the person\'s link');
  assert.equal((await res.json()).error, 'not_configured');
});

await check('a token that is not live, or has expired, opens nothing', async () => {
  for (const [over, status] of [[{ status: 'sent' }, 404], [{ status: 'queued' }, 404],
                                [{ doc_token_expires_at: new Date(Date.now() - 1000).toISOString() }, 410]]) {
    const { handle } = make((p) => (p.startsWith('po_vendor_emails') ? liveQueue(over) : rowsFor(p)));
    const res = await handle(get(`?t=${TOKEN}`));
    assert.equal(res.status, status, `${JSON.stringify(over)} should be ${status}`);
  }
  const { handle } = make();
  assert.equal((await handle(get('?t=' + 'b'.repeat(64)))).status, 404, 'an unknown token opens nothing');
  assert.equal((await handle(get('?t=not-a-token'))).status, 400, 'a malformed token is refused before any read');
});

await check('without a token and without a session, nothing is read at all', async () => {
  const { handle, fetchImpl } = make();
  const res = await handle(get(`?po=${PO.id}`));
  assert.equal(res.status, 401);
  assert.equal(fetchImpl.calls.length, 0, 'it must not touch the database for an unauthenticated caller');
});

await check('a signed-in caller reads the PO with their OWN token, so RLS decides', async () => {
  const { handle, fetchImpl } = make();
  const res = await handle(get(`?po=${PO.id}`, { authorization: 'Bearer person-jwt' }));
  assert.equal(res.status, 200);
  assert.ok(fetchImpl.calls.length > 0);
  for (const c of fetchImpl.calls) {
    assert.equal(c.auth, 'Bearer person-jwt',
      `${c.path} was read with ${c.auth} -- the service role must not stand in for the person`);
  }
});

await check('a PO RLS does not return is "not yours", not a crash', async () => {
  const { handle } = make((p) => (p.startsWith('po_headers') ? [] : rowsFor(p)));
  const res = await handle(get(`?po=${PO.id}`, { authorization: 'Bearer person-jwt' }));
  assert.equal(res.status, 404);
  assert.ok(String((await res.json()).message).includes('not yours'));
});

await check('a dead session is reported as a sign-in problem', async () => {
  const { handle } = make((p) => (p.startsWith('po_headers') ? { status: 401, body: '{}' } : rowsFor(p)));
  const res = await handle(get(`?po=${PO.id}`, { authorization: 'Bearer stale' }));
  assert.equal(res.status, 401);
});

await check('one failed detail read does not lose the document', async () => {
  const { handle } = make((p) => (p.startsWith('po_lines') ? { status: 500, body: 'boom' } : rowsFor(p)));
  const res = await handle(get(`?t=${TOKEN}`));
  assert.equal(res.status, 200, 'the PO still renders without its line reads');
});

await check('only GET, and a browser may ask first', async () => {
  const { handle } = make();
  assert.equal((await handle(new Request('https://fn.example.test/po-document', { method: 'OPTIONS' }))).status, 200);
  const post = await handle(new Request('https://fn.example.test/po-document', { method: 'POST' }));
  assert.equal(post.status, 405);
});

await check('a filename cannot be smuggled through the PO name', async () => {
  const nasty = { ...PO, po_name: '../../etc/passwd"; rm -rf /' };
  const { handle } = make((p) => (p.startsWith('po_headers') ? [nasty] : rowsFor(p)));
  const res = await handle(get(`?t=${TOKEN}`));
  const cd = res.headers.get('content-disposition');
  assert.ok(/^attachment; filename="[A-Za-z0-9._-]+\.pdf"$/.test(cd), `unsafe filename: ${cd}`);
  assert.ok(!cd.includes('/') && !cd.includes('"; '), `unsafe filename: ${cd}`);
});

console.log(`\n${passed} checks passed`);
