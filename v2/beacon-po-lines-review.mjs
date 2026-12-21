// Two canvas reviews over one PO's lines (20261221010000):
//   costs   -- PO Builder's line cost save (beacon_save_po_line_costs)
//   qty     -- PO Builder's line quantity save (beacon_save_po_line_qty,
//              20261221030000), then the page's own Pipeline sync
//   receive -- Shipments' receive: status, received date and each line's units
//              (beacon_receive_shipment)
// The person finds the PO by its exact number, sees every line with what it
// holds now, checks the numbers SILO filled in from what they said, and
// presses. Each save compares against what they saw, all or nothing.

import { reviewCard } from './beacon-review-card.mjs?v=card';
import { facts } from './beacon-work-review.mjs?v=card';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function day(value) {
  if (typeof value !== 'string' || !DAY.test(value)) return null;
  const d = new Date(value + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : null;
}

export function amount(value) {
  const s = String(value ?? '').trim().replace(/^\$/, '');
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= 1e6 ? n : null;
}

// What the person said, by SKU (any case), onto the PO's own lines. A SKU the
// PO does not carry is returned as unmatched, so the review can say so.
export function prefill(lines, said) {
  const by = new Map();
  for (const [k, v] of Object.entries(said && typeof said === 'object' ? said : {})) by.set(String(k).trim().toLowerCase(), v);
  const out = {};
  for (const l of lines) {
    const key = String(l.sku_snapshot ?? '').trim().toLowerCase();
    if (key && by.has(key)) { out[l.id] = String(by.get(key)); by.delete(key); }
  }
  // One line and one number said for it under another name: the person still
  // sees and checks it before saving.
  if (lines.length === 1 && by.size === 1 && !Object.keys(out).length) { out[lines[0].id] = String([...by.values()][0]); by.clear(); }
  return { values: out, unmatched: [...by.keys()] };
}

// The lines that change, in each function's own shape. null = a value that
// is not a valid number (the save stays off).
export function costChanges(lines, values) {
  const out = [];
  for (const l of lines) {
    const raw = values[l.id];
    if (raw == null || String(raw).trim() === '') continue;
    const to = amount(raw);
    if (to == null) return null;
    const from = l.unit_cost == null ? null : Number(l.unit_cost);
    if (from !== to) out.push({ id: l.id, from, to });
  }
  return out;
}

export function qtyChanges(lines, values) {
  const out = [];
  for (const l of lines) {
    const raw = values[l.id];
    if (raw == null || String(raw).trim() === '') continue;
    const to = amount(String(raw).replace(/,/g, ''));
    if (to == null || !Number.isInteger(to)) return null;
    const from = l.qty == null ? null : Number(l.qty);
    if (from !== to) out.push({ id: l.id, from, to });
  }
  return out;
}

// PO Builder runs its Pipeline sync after every line save
// (v2/po-pipeline-sync.js): the PO's product totals feed expected units. The
// canvas runs the same sync, loading the page's own script when it is absent.
function pipeline(d) {
  const w = d.defaultView;
  if (w?.SiloPoPipeline?.sync) return Promise.resolve(w.SiloPoPipeline);
  return new Promise((resolve, reject) => {
    const s = d.createElement('script');
    s.src = '/v2/po-pipeline-sync.js';
    s.onload = () => (w?.SiloPoPipeline?.sync ? resolve(w.SiloPoPipeline) : reject(Error('no pipeline')));
    s.onerror = () => reject(Error('no pipeline'));
    d.head.append(s);
  });
}

export function receiveChanges(lines, held, values) {
  const out = [];
  for (const l of lines) {
    const raw = values[l.id];
    if (raw == null || String(raw).trim() === '') continue;
    const to = amount(raw);
    if (to == null || !Number.isInteger(to)) return null;
    // held: the line is on the shipment (its units may be NULL = full quantity).
    const on = held.has(l.id);
    const from = on ? held.get(l.id) : null;
    out.push({ po_line_id: l.id, held: on, from: from == null ? null : Number(from), to });
  }
  return out;
}

function today() { return new Date().toISOString().slice(0, 10); }

export function mountPoLines(root, ctx, intent = {}, mode = 'costs') {
  const receive = mode === 'receive';
  const qty = mode === 'qty';
  const d = root.ownerDocument;
  const node = (tag, text = '', cls = '') => { const n = d.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; };
  const heading = receive ? 'Receive a shipment' : qty ? 'Change PO line quantities' : 'Change PO line costs';
  const card = reviewCard(d, { kind: 'Purchase order', title: heading });
  const panel = card.el;
  panel.setAttribute('data-native-work', receive ? 'shipment_receive' : qty ? 'po_line_qty' : 'po_line_costs');
  const title = { set textContent(t) { card.setTitle(t); } };
  const top = node('div', '', 'tc-review-rows');
  const field = (caption, control) => { const l = node('label', '', 'tc-review-row tc-review-row--wide'); l.append(node('span', caption, 'tc-review-label'), control); top.append(l); return control; };
  const pickBox = node('span', '', 'tc-review-pick');
  const poName = node('input', '', 'bcn-field'); poName.maxLength = 100; poName.required = true; poName.value = intent.poName || '';
  poName.setAttribute('aria-label', 'PO number');
  const find = node('button', 'Find PO', 'bcn-btn bcn-btn--ghost'); find.type = 'button';
  pickBox.append(poName, find); field('PO number', pickBox);
  const shipPick = receive ? field('Shipment', node('select')) : null;
  const received = receive ? field('Received on', node('input')) : null;
  if (received) { received.type = 'date'; received.value = day(intent.date) || today(); }
  const table = node('table', '', 'bcn-table');
  const note = node('p', '', 'tc-muted'); note.setAttribute('aria-live', 'polite');
  const save = node('button', receive ? 'Receive' : qty ? 'Save quantities' : 'Save costs', 'bcn-btn bcn-btn--primary'); save.type = 'button'; save.disabled = true;
  const open = node('a', receive ? 'Open Shipments' : 'Open PO Builder', 'bcn-btn bcn-btn--ghost');
  open.href = receive ? '/v2/shipments.html' : '/v2/po-builder.html'; open.target = '_blank'; open.rel = 'noopener noreferrer';
  card.actions.append(open, save);
  const status = node('p', 'Nothing changed yet.', 'tc-review-status'); status.setAttribute('role', 'status');
  card.body.append(top, table, note);
  panel.append(status);
  root.replaceChildren(panel);

  let po = null, lines = [], ships = [], ship = null, held = new Map(), values = {}, busy = false, seq = 0, said = intent.lines || {};

  function changes() { return receive ? receiveChanges(lines, held, values) : qty ? qtyChanges(lines, values) : costChanges(lines, values); }
  function redraw() {
    const c = changes();
    const okDate = !receive || day(received.value);
    save.disabled = busy || !po || (receive && !ship) || !okDate || !c || !c.length;
    if (po && c === null) note.textContent = receive || qty ? 'Units must be whole numbers.' : 'Costs must be numbers.';
    const n = c?.length || 0;
    if (!busy) save.textContent = !n ? (receive ? 'Receive' : qty ? 'Save quantities' : 'Save costs')
      : receive ? 'Receive ' + c.reduce((t, x) => t + x.to, 0) + ' units' : 'Save ' + n + (n === 1 ? ' line' : ' lines');
    card.setEffect(effect(c));
  }
  // What the change does to the PO as a whole.
  function effect(c) {
    if (!po || !c?.length) return [];
    if (receive) return ['Units arriving ' + c.reduce((t, x) => t + x.to, 0), ship?.shipment_status ? 'Shipment ' + ship.shipment_status + ' → Received' : ''];
    const by = new Map(c.map((x) => [x.id, x.to]));
    const units = (q) => lines.reduce((t, l) => t + Number(q(l) || 0), 0);
    const cost = (q, u) => lines.reduce((t, l) => t + Number(q(l) || 0) * Number(u(l) || 0), 0);
    const money = (v) => '$' + Math.round(v).toLocaleString('en-US');
    const newQty = (l) => (qty && by.has(l.id) ? by.get(l.id) : l.qty);
    const newCost = (l) => (!qty && by.has(l.id) ? by.get(l.id) : l.unit_cost);
    const out = [];
    if (qty) out.push('Units ' + units((l) => l.qty).toLocaleString('en-US') + ' → ' + units(newQty).toLocaleString('en-US'));
    out.push('PO cost ' + money(cost((l) => l.qty, (l) => l.unit_cost)) + ' → ' + money(cost(newQty, newCost)));
    if (qty) out.push('Pipeline updates');
    return out;
  }
  function drawLines() {
    table.replaceChildren();
    if (!po) return;
    const head = node('tr');
    for (const h of receive ? ['SKU', 'Ordered', 'On shipment', 'Arrived'] : qty ? ['SKU', 'Unit cost', 'Qty', 'New qty'] : ['SKU', 'Qty', 'Unit cost', 'New cost']) head.append(node('th', h));
    const thead = node('thead'); thead.append(head);
    const body = node('tbody');
    for (const l of lines) {
      const tr = node('tr');
      const cost = l.unit_cost == null ? '—' : String(l.unit_cost);
      const now = receive ? (held.has(l.id) ? String(held.get(l.id) ?? '') : '—') : qty ? String(l.qty ?? '—') : cost;
      tr.append(node('td', String(l.sku_snapshot || 'Line'), 'bcn-mono'), node('td', qty ? cost : String(l.qty ?? '—'), 'bcn-num'), node('td', now, 'bcn-num'));
      const cell = node('td');
      const input = node('input', '', 'bcn-field bcn-field--mono'); input.inputMode = qty ? 'numeric' : 'decimal'; input.value = values[l.id] ?? '';
      input.setAttribute('aria-label', (receive ? 'Units arrived for ' : qty ? 'New quantity for ' : 'New cost for ') + (l.sku_snapshot || 'line'));
      input.disabled = receive && !ship;
      input.addEventListener('input', () => { values[l.id] = input.value; redraw(); });
      cell.append(input); tr.append(cell); body.append(tr);
    }
    table.append(thead, body);
  }
  async function loadHeld() {
    held = new Map();
    if (!ship) return;
    const r = await ctx.db.from('incoming_shipment_lines').select('po_line_id,qty').eq('shipment_id', ship.id);
    if (r.error) throw Error('Could not read this shipment\'s lines.');
    for (const x of r.data || []) held.set(x.po_line_id, x.qty);
  }
  function pickShipment() {
    ship = ships.find((s) => s.id === shipPick.value) || null;
    values = ship ? { ...fill } : {};
    status.textContent = 'Nothing changed yet.';
    return loadHeld().then(() => { drawLines(); redraw(); }).catch((e) => { status.textContent = e.message; ship = null; drawLines(); redraw(); });
  }
  let fill = {};
  async function lookup() {
    const name = poName.value.trim();
    if (!name || busy || !ctx.db || !ctx.companyId) return;
    const mine = ++seq;
    po = null; lines = []; ships = []; ship = null; values = {}; note.textContent = ''; drawLines(); redraw();
    status.textContent = 'Looking up…';
    try {
      const h = await ctx.db.from('po_headers').select('*').eq('company_entity_id', ctx.companyId).eq('po_name', name).limit(2);
      if (mine !== seq) return;
      if (h.error) throw Error('Could not look up that PO.');
      if (h.data?.length !== 1) throw Error('No single PO has that exact number.');
      const found = h.data[0];
      const l = await ctx.db.from('po_lines').select('id,sku_snapshot,qty,unit_cost').eq('po_header_id', found.id)
        .eq('company_entity_id', ctx.companyId).order('sku_snapshot', { ascending: true }).limit(200);
      if (mine !== seq) return;
      if (l.error || !Array.isArray(l.data)) throw Error('Could not read this PO\'s lines.');
      if (!l.data.length) throw Error('This PO has no lines.');
      po = found; lines = l.data;
      card.setRecord(po.po_name, [...facts(po), lines.length + (lines.length === 1 ? ' line' : ' lines')]);
      const p = prefill(lines, said);
      fill = p.values; said = {};
      note.textContent = p.unmatched.length ? 'Not on this PO: ' + p.unmatched.join(', ') : '';
      if (receive) {
        const s = await ctx.db.from('incoming_shipments').select('id,tracking_number,shipment_status,received_date,carrier')
          .eq('po_header_id', po.id).eq('company_entity_id', ctx.companyId).order('created_at', { ascending: true }).limit(25);
        if (mine !== seq) return;
        if (s.error) throw Error('Could not read this PO\'s shipments.');
        ships = s.data || [];
        shipPick.replaceChildren(Object.assign(node('option', ships.length ? 'Choose' : 'No shipment on this PO'), { value: '' }));
        for (const x of ships) {
          shipPick.append(Object.assign(node('option', [x.tracking_number || x.carrier || 'Shipment', x.shipment_status, x.received_date].filter(Boolean).join(' · ')), { value: x.id }));
        }
        // One shipment is the one; with several the person picks.
        if (ships.length === 1) { shipPick.value = ships[0].id; await pickShipment(); }
        else { drawLines(); redraw(); }
        status.textContent = ships.length ? 'Check the units that arrived before receiving.' : 'Add the shipment on Shipments first.';
      } else {
        values = { ...fill };
        drawLines(); redraw();
        status.textContent = qty ? 'Check the new quantities before saving.' : 'Check the new costs before saving.';
      }
    } catch (e) { if (mine === seq) { status.textContent = e.message; po = null; drawLines(); redraw(); } }
  }
  poName.addEventListener('input', () => { seq += 1; po = null; lines = []; ship = null; values = {}; drawLines(); redraw(); });
  find.addEventListener('click', lookup);
  if (shipPick) shipPick.addEventListener('change', pickShipment);
  if (received) received.addEventListener('input', redraw);
  save.addEventListener('click', async () => {
    const c = changes();
    if (busy || save.disabled || !c?.length) return;
    busy = true; redraw(); save.textContent = 'Saving…';
    try {
      const r = receive
        ? await ctx.db.rpc('beacon_receive_shipment', { p_shipment: ship.id, p_from_status: ship.shipment_status ?? null,
            p_from_received: ship.received_date ?? null, p_received: received.value, p_lines: c })
        : qty ? await ctx.db.rpc('beacon_save_po_line_qty', { p_po: po.id, p_lines: c })
        : await ctx.db.rpc('beacon_save_po_line_costs', { p_po: po.id, p_lines: c });
      if (r.error) {
        const m = String(r.error.message || '');
        throw Error(/turned off/i.test(m) ? 'This action is turned off for you in this workspace.'
          : /changed since/i.test(m) ? m : 'Nothing was saved. ' + (m.length < 160 ? m : ''));
      }
      top.remove(); note.textContent = '';
      status.textContent = receive
        ? po.po_name + ': ' + c.map((x) => (lines.find((l) => l.id === x.po_line_id)?.sku_snapshot || 'line') + ' ' + x.to).join(', ') + ' received ' + received.value + '.'
        : po.po_name + ': ' + c.map((x) => (lines.find((l) => l.id === x.id)?.sku_snapshot || 'line') + ' ' + x.to).join(', ') + '.';
      if (qty) {
        // The save stands either way; a Pipeline that did not follow is said.
        try {
          const h = await ctx.db.from('po_headers').select('*').eq('id', po.id).eq('company_entity_id', ctx.companyId).maybeSingle();
          if (h.error || !h.data) throw Error('read');
          const P = await pipeline(d);
          const res = await P.sync(ctx.db, { po: h.data, companyId: ctx.companyId, create: !!h.data.is_new_product_po });
          if (res?.errors?.length) throw Error('sync');
        } catch { status.textContent += ' Pipeline not updated: open the PO in PO Builder to sync it.'; }
      }
      card.done(status.textContent, [Object.assign(node('a', receive ? 'Open Shipments' : 'Open PO'), { href: open.href, target: '_blank', rel: 'noopener noreferrer' })]);
    } catch (e) { status.textContent = e.message; card.problem(e.message); }
    finally { busy = false; redraw(); }
  });
  if (poName.value) void lookup();
}
