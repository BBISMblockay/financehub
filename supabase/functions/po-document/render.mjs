/* A purchase order as a PDF — THE purchase order document, not a second one.
 *
 * WHY THIS EXISTS, AND WHY IT LOOKS LIKE THIS. SILO's purchase order was only
 * ever a browser print window: v2/po-builder.html built an HTML sheet and
 * called window.print(). That is fine for a person at a desk and useless to
 * anything else -- an AI sending the PO to the factory has nothing to attach.
 * The first version of this file drew a plain one-page summary instead, which
 * meant the factory got a DIFFERENT document depending on who sent it. Blake,
 * 2026-12-01, seeing the emailed one: "why not like other pdfs in po builder".
 *
 * So this renders the builder's own document -- the cover sheet, then one
 * detail page per product with UPC, product title, SKU, variant and quantity.
 *
 * WHICH ONE IS THE REFERENCE. v2/po-builder.html's own print sheet is, and it
 * is unchanged: people have printed it for months, and Blake, 2026-12-02:
 * "never asked you to change po builder pdf only match mcp to the po builder
 * pdf". This file MIRRORS that sheet. When the sheet changes, change this to
 * match -- never the other way round, and never "improve" on it here: a
 * prettier date or a tidier row is a document that no longer matches
 * (po-document.test.mjs pins the parts that were drifting).
 *
 * PURE. It takes the rows and returns bytes; it reads no database, no
 * environment and no clock it was not given. That is what makes it testable
 * under node as well as Deno (po-document.test.mjs runs it with fixtures).
 *
 * NOTHING COMPANY-SPECIFIC. Every word printed comes from the arguments. The
 * identity block follows the same rule as v2/po-document-identity.js: no legal
 * name falls back to the workspace title, and a missing block is simply
 * absent -- never a placeholder, never another tenant's details.
 *
 * FONTS. The browser sheet set Inter; the standard PDF fonts are Helvetica,
 * which is the nearest thing every reader can draw without embedding a font
 * file. Sizes and weights follow the sheet's CSS.
 */

// A4 LANDSCAPE. The sheet in po-builder.html was printed from a browser, and
// the people who print it do so in landscape: the five columns (UPC, title,
// SKU, variant, qty) are wide ones, and on a portrait page a title and a SKU
// both wrap two or three lines deep. Landscape is what Blake's users asked
// for, 2026-12-01. Swapping these two numbers is the whole change -- every
// position below is derived from them.
const A4 = { w: 841.89, h: 595.28 };
const M = 40;                       // page margin (the sheet printed at 14mm)
const INK = [0.09, 0.09, 0.09];
const MUTED = [0.45, 0.45, 0.45];
const RULE = [0.83, 0.83, 0.83];
const RULE_SOFT = [0.925, 0.925, 0.925];

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const num = (n) => Number(n || 0).toLocaleString('en-US');

/** A date exactly as the browser sheet printed it: the stored value, which
 *  is an ISO date (2026-10-27). It is deliberately NOT reformatted -- this
 *  document mirrors the sheet, and a prettier date is still a different
 *  document (Chris Clements, 2026-12-01: "weirder date fields"). */
export function poDate(value) {
  return clean(value).slice(0, 10);
}

/** The company block, by the same rules the browser PO uses. */
export function identity({ settings = {}, entity = {}, user = {} } = {}) {
  const name = clean(settings.legal_name) || clean(entity.title);
  const cityLine = [clean(settings.city), [clean(settings.region), clean(settings.postal_code)].filter(Boolean).join(' ')]
    .filter(Boolean).join(', ');
  const address = [clean(settings.address_line1), clean(settings.address_line2), cityLine, clean(settings.country)]
    .filter(Boolean);
  let contact = [clean(settings.purchasing_contact_name), clean(settings.purchasing_contact_phone),
                 clean(settings.purchasing_contact_email)].filter(Boolean);
  if (!contact.length) contact = [clean(user.name), clean(user.email)].filter(Boolean);
  return {
    name,
    shipTo: name ? [name, ...address] : address,
    contact,
    footer: name ? `${name} Purchase Order` : 'Purchase Order',
  };
}

/* ── ordering, carried over from po-builder.html ─────────────────────────── */

/** A variant's size as a sortable number, or null when it is not a size.
 *  Ported from parseSize in v2/po-builder.html so the pages come out in the
 *  order the builder printed them. */
export function parseSize(value) {
  const raw = clean(value);
  if (!raw) return null;
  const upper = raw.toUpperCase()
    .replace(/\b(MEN'?S|WOMEN'?S|YOUTH|ADULT|SIZE)\b/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const compact = upper.replace(/\s+/g, '');
  const ALPHA = {
    XXS: 10, XS: 20, S: 30, SMALL: 30, M: 40, MEDIUM: 40, L: 50, LARGE: 50,
    XL: 60, XXL: 70, '2XL': 70, XXXL: 80, '3XL': 80, XXXXL: 90, '4XL': 90,
  };
  if (Object.prototype.hasOwnProperty.call(ALPHA, compact)) return ALPHA[compact];
  const n = Number(compact.replace(/[^0-9.]/g, ''));
  if (compact && Number.isFinite(n) && /[0-9]/.test(compact)) return 1000 + n;
  return null;
}

const byText = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { numeric: true });

/** The PO's lines as the document prints them: one group per product title,
 *  groups in title order, lines within a group by size, then UPC, then SKU. */
export function groupLines(lines) {
  const groups = new Map();
  for (const l of Array.isArray(lines) ? lines : []) {
    const key = clean(l.title_snapshot) || 'Untitled Product';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  }
  return [...groups.entries()]
    .map(([title, rows]) => ({
      title,
      type: clean(rows[0] && rows[0].product_type_snapshot),
      qty: rows.reduce((n, r) => n + Number(r.qty || 0), 0),
      lines: rows.slice().sort((a, b) => {
        const as = parseSize(a.variant_title_snapshot);
        const bs = parseSize(b.variant_title_snapshot);
        if (as !== null && bs !== null && as !== bs) return as - bs;
        if (as !== null && bs === null) return -1;
        if (as === null && bs !== null) return 1;
        const au = clean(a.upc_snapshot);
        const bu = clean(b.upc_snapshot);
        if (au && bu && au !== bu) return byText(au, bu);
        return byText(a.sku_snapshot, b.sku_snapshot);
      }),
    }))
    .sort((a, b) => byText(a.title.toLowerCase(), b.title.toLowerCase()));
}

/* ── drawing ─────────────────────────────────────────────────────────────── */

/** Cut `text` to the widest run of characters that fits `width` at `size`. */
function fit(font, text, size, width) {
  let s = clean(text);
  if (!s) return '';
  while (s.length > 1 && font.widthOfTextAtSize(s, size) > width) s = s.slice(0, -1);
  return font.widthOfTextAtSize(s, size) > width ? '' : s;
}

/** Wrap `text` into lines no wider than `width`.
 *
 *  A single token wider than the column is BROKEN ACROSS LINES rather than
 *  cut: SKUs here have no spaces at all
 *  ("MLB-2XL-WS26GogglesTee(Brewers)-Mens") and a factory cannot act on half
 *  of one. The caller decides how many lines it has room for. */
export function wrap(font, text, size, width) {
  const words = clean(text).split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  const push = () => { if (line) { lines.push(line); line = ''; } };
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
    push();
    let rest = w;
    while (rest && font.widthOfTextAtSize(rest, size) > width) {
      const head = fit(font, rest, size, width);
      if (!head) { rest = ''; break; }          // the column cannot hold one character
      lines.push(head);
      rest = rest.slice(head.length);
    }
    line = rest;
  }
  push();
  return lines;
}

const COLS = [
  { k: 'upc', h: 'UPC CODE', w: 0.13 },
  { k: 'title', h: 'PRODUCT TITLE', w: 0.36 },
  { k: 'sku', h: 'SKU', w: 0.28 },
  { k: 'variant', h: 'VARIANT', w: 0.13 },
  { k: 'qty', h: 'QTY', w: 0.10, right: true },
];

/**
 * @param {object} data   { po, factory, lines, identity, logo }
 * @param {object} pdfLib { PDFDocument, StandardFonts, rgb }
 * @returns {Promise<Uint8Array>}
 */
export async function renderPurchaseOrder(data, pdfLib) {
  const { PDFDocument, StandardFonts, rgb } = pdfLib;
  const po = data.po || {};
  const factory = data.factory || {};
  const lines = Array.isArray(data.lines) ? data.lines : [];
  const id = data.identity || { name: '', shipTo: [], contact: [], footer: 'Purchase Order' };

  const doc = await PDFDocument.create();
  doc.setTitle(clean(po.po_name) || 'Purchase Order');
  doc.setProducer('SILO');
  doc.setCreator('SILO');

  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const reg = await doc.embedFont(StandardFonts.Helvetica);

  const products = groupLines(lines);
  const totalUnits = lines.reduce((n, l) => n + Number(l.qty || 0), 0);
  const totalStyles = products.length;
  const orderType = po.is_new_product_po ? 'New Product' : 'Restock';
  const inner = A4.w - M * 2;

  let page = null;
  let y = 0;
  const newPage = () => { page = doc.addPage([A4.w, A4.h]); y = A4.h - M; return page; };
  const at = (s, x, yy, size, font, color) =>
    page.drawText(String(s), { x, y: yy, size, font, color: rgb(...(color || INK)) });
  const rightAt = (s, xRight, yy, size, font, color) =>
    at(s, xRight - font.widthOfTextAtSize(String(s), size), yy, size, font, color);
  /** The sheet set .18em letter-spacing on its small-cap labels; pdf-lib has
   *  no letter-spacing, so the characters are placed one at a time. Returns
   *  the width drawn. */
  const atWide = (s0, x, yy, size, font, color, em) => {
    const track = size * (em == null ? 0.18 : em);
    let cx = x;
    for (const ch of String(s0)) {
      page.drawText(ch, { x: cx, y: yy, size, font, color: rgb(...(color || INK)) });
      cx += font.widthOfTextAtSize(ch, size) + track;
    }
    return cx - x - track;
  };
  const rule = (yy, color, thick) => page.drawLine({
    start: { x: M, y: yy }, end: { x: A4.w - M, y: yy },
    thickness: thick || 0.75, color: rgb(...(color || RULE)),
  });
  const ruleIn = (yy, x, w, color, thick) => page.drawLine({
    start: { x, y: yy }, end: { x: x + w, y: yy },
    thickness: thick || 0.6, color: rgb(...(color || RULE_SOFT)),
  });

  // ── cover ───────────────────────────────────────────────────────────────
  newPage();
  const metaW = 170;
  if (id.name) atWide(fit(bold, id.name.toUpperCase(), 8, (inner - metaW - 20) / 1.25), M, y - 8, 8, bold, MUTED, 0.24);
  at('Purchase Order', M, y - 40, 30, bold);
  atWide('PO NUMBER', A4.w - M - metaW, y - 8, 7.5, bold, MUTED);
  for (const [i, ln] of wrap(bold, clean(po.po_name) || '—', 18, metaW).slice(0, 2).entries()) {
    at(ln, A4.w - M - metaW, y - 28 - i * 20, 18, bold);
  }
  y -= 56;
  rule(y, INK, 1.5);
  y -= 26;

  const colW = (inner - 36) / 2;
  const right = M + colW + 36;
  const keyW = 92;

  /** A "key / value" table like the sheet's .info-table. */
  const infoTable = (x, startY, title, rows, keepEmpty) => {
    let yy = startY;
    atWide(title, x, yy, 7.5, bold, MUTED);
    yy -= 18;
    for (const [k, vals] of rows) {
      const list = (Array.isArray(vals) ? vals : [vals]).map(clean).filter(Boolean);
      // An empty row still prints its label: the sheet's Production
      // Requirements table showed "Tech Pack" with nothing beside it, and a
      // row that silently disappears is a different document.
      if (!list.length && !keepEmpty) continue;
      at(fit(reg, k, 9.5, keyW - 8), x, yy, 9.5, reg, MUTED);
      let vy = yy;
      if (!list.length) vy -= 12;
      for (const v of list) {
        for (const ln of wrap(bold, v, 10.5, colW - keyW)) { at(ln, x + keyW, vy, 10.5, bold); vy -= 14; }
      }
      yy = Math.min(yy - 16, vy - 4);
      ruleIn(yy + 8, x, colW);
    }
    return yy;
  };

  const leftY = infoTable(M, y, 'FACTORY & SHIPPING', [
    ['Factory', clean(factory.factory_name) || '—'],
    ['Ship To', id.shipTo],
    ['Buyer Contact', id.contact],
  ]);

  // right column: the summary grid, then production requirements
  let ry = y;
  atWide('PO SUMMARY', right, ry, 7.5, bold, MUTED);
  ry -= 20;
  const cellW = (colW - 18) / 2;
  const summary = [
    ['ORDER DATE', poDate(po.order_date) || '—'],
    ['REQ. SHIP DATE', poDate(po.req_ship_date) || '—'],
    ['TOTAL STYLES', num(totalStyles)],
    ['TOTAL UNITS', num(totalUnits)],
  ];
  summary.forEach(([k, v], i) => {
    const x = right + (i % 2) * (cellW + 18);
    const rowY = ry - Math.floor(i / 2) * 44;
    atWide(k, x, rowY, 7, bold, MUTED);
    at(fit(bold, v, 14, cellW), x, rowY - 18, 14, bold);
    ruleIn(rowY - 26, x, cellW);
  });
  ry -= 44 * Math.ceil(summary.length / 2) + 6;
  const reqY = infoTable(right, ry, 'PRODUCTION REQUIREMENTS', [
    ['Order Type', orderType],
    ['Tech Pack', ''],
  ], true);

  y = Math.min(leftY, reqY) - 10;

  const notes = clean(po.notes);
  if (notes) {
    rule(y); y -= 20;
    atWide('VENDOR NOTES', M, y, 7.5, bold, MUTED); y -= 14;
    for (const ln of wrap(reg, notes, 9.5, inner)) { at(ln, M, y, 9.5, reg); y -= 13; }
  }

  // ── one page per product ────────────────────────────────────────────────
  const tableHead = () => {
    let x = M;
    for (const c of COLS) {
      const w = inner * c.w;
      if (c.right) rightAt(c.h, x + w, y, 7, bold, MUTED);
      else atWide(fit(bold, c.h, 7, (w - 6) / 1.2), x, y, 7, bold, MUTED);
      x += w;
    }
    y -= 8;
    rule(y, RULE, 1.25);
    y -= 15;
  };

  for (const product of products) {
    newPage();
    atWide(fit(bold, (product.type || 'Product').toUpperCase(), 7.5, (inner - 180) / 1.2), M, y - 8, 7.5, bold, MUTED);
    let ty = y - 34;
    for (const ln of wrap(bold, product.title, 22, inner - 190).slice(0, 2)) { at(ln, M, ty, 22, bold); ty -= 24; }

    const meta = [
      ['PO#: ', clean(po.po_name) || '—'],
      ['Order Date: ', poDate(po.order_date) || '—'],
      ['Req. Ship Date: ', poDate(po.req_ship_date) || '—'],
      ['Total Units in style: ', num(product.qty)],
    ];
    meta.forEach(([k, v], i) => {
      const yy = y - 8 - i * 13;
      const vw = bold.widthOfTextAtSize(v, 8.5);
      rightAt(v, A4.w - M, yy, 8.5, bold);
      rightAt(k, A4.w - M - vw, yy, 8.5, reg, MUTED);
    });

    y = Math.min(ty + 10, y - 8 - meta.length * 13) - 12;
    rule(y, INK, 1.5);
    y -= 22;

    // the strip: order type, (the sheet leaves one slot for a tech pack), factory
    const stripW = inner / 3;
    [['ORDER TYPE', orderType], ['', ''], ['FACTORY', clean(factory.factory_name) || '—']]
      .forEach(([k, v], i) => {
        if (!k && !v) return;
        atWide(k, M + i * stripW, y, 7, bold, MUTED);
        at(fit(bold, v, 10, stripW - 12), M + i * stripW, y - 14, 10, bold);
      });
    y -= 26;
    rule(y);
    y -= 18;
    tableHead();

    for (const l of product.lines) {
      // Each cell WRAPS inside its column rather than being cut off: a SKU or
      // a product title the factory cannot read in full is the one thing this
      // document must not do, and these are long by nature
      // ("MLB-2XL-WS26GogglesTee(Brewers)-Mens").
      const w = (i) => inner * COLS[i].w - 8;
      const cell = {
        upc: { lines: [fit(reg, l.upc_snapshot, 8.5, w(0))], font: reg, size: 8.5, lead: 10 },
        title: { lines: wrap(bold, l.title_snapshot, 9, w(1)).slice(0, 3), font: bold, size: 9, lead: 11 },
        sku: { lines: wrap(bold, l.sku_snapshot, 7.5, w(2)).slice(0, 3), font: bold, size: 7.5, lead: 9 },
        variant: { lines: [fit(bold, clean(l.variant_title_snapshot).toUpperCase() || '—', 8.5, w(3))],
                   font: bold, size: 8.5, lead: 10 },
        qty: { lines: [num(l.qty)], font: bold, size: 9.5, lead: 11 },
      };
      // A "note" with neither a letter nor a digit is punctuation somebody
      // typed to fill the field, not something to print to a factory.
      const noteText = /[A-Za-z0-9]/.test(clean(l.line_notes)) ? clean(l.line_notes) : '';
      const noteLines = wrap(reg, noteText, 7.5, w(1));

      const bodyH = Math.max(...COLS.map((c) => cell[c.k].lines.length * cell[c.k].lead));
      const rowH = bodyH + noteLines.length * 9 + 15;   // the sheet padded rows 10px top and bottom
      if (y - rowH < M + 34) { newPage(); tableHead(); }

      let x = M;
      for (const [i, c] of COLS.entries()) {
        const colWidth = inner * c.w;
        const cl = cell[c.k];
        cl.lines.forEach((ln, n) => {
          if (!ln) return;
          if (c.right) rightAt(ln, x + colWidth, y - n * cl.lead, cl.size, cl.font);
          else at(ln, x, y - n * cl.lead, cl.size, cl.font);
        });
        x += colWidth;
        void i;
      }
      let ny = y - bodyH - 1;
      for (const ln of noteLines) { at(ln, M + inner * COLS[0].w, ny, 7.5, reg, MUTED); ny -= 9; }
      y -= rowH;
      rule(y + 6, RULE_SOFT);
    }
  }

  // ── footer on every page ────────────────────────────────────────────────
  // The company's own logo sits at the left of it, ahead of the wording, on
  // every page (Blake, 2026-12-01: "add logo from workspace settings in
  // footer"). It is whatever that workspace uploaded in Workspace Settings --
  // no logo, or one the renderer cannot embed, simply leaves the wording
  // where it already was.
  const LOGO_H = 20;
  let logo = null;
  if (data.logo && data.logo.bytes && data.logo.bytes.length) {
    try {
      const img = data.logo.kind === 'jpg' ? await doc.embedJpg(data.logo.bytes) : await doc.embedPng(data.logo.bytes);
      const scale = LOGO_H / (img.height || LOGO_H);
      const w = Math.min((img.width || LOGO_H) * scale, 110);
      logo = { img, w, h: LOGO_H };
    } catch {
      logo = null;     // a logo that will not embed is not worth losing the PO over
    }
  }

  const pages = doc.getPages();
  const poName = clean(po.po_name);
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: M - 12 }, end: { x: A4.w - M, y: M - 12 }, thickness: 0.75, color: rgb(...RULE) });
    let lx = M;
    if (logo) {
      p.drawImage(logo.img, { x: M, y: M - 30, width: logo.w, height: logo.h });
      lx += logo.w + 10;
    }
    const left = i === 0 ? clean(id.footer) : poName;
    const room = A4.w - M - lx - inner * 0.35;
    if (left && room > 40) p.drawText(fit(reg, left, 8, room), { x: lx, y: M - 24, size: 8, font: reg, color: rgb(...MUTED) });
    const label = i === 0 ? poName : `${poName} · Page ${i + 1}`;
    if (label) {
      const lw = reg.widthOfTextAtSize(label, 8);
      p.drawText(label, { x: A4.w - M - lw, y: M - 24, size: 8, font: reg, color: rgb(...MUTED) });
    }
  });

  return doc.save();
}
