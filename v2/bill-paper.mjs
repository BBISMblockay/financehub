/* A bill opened in its row (v2/board-work.mjs): the invoice it came with, what
 * it is for, and what is asked of the person, side by side.
 *
 * Reads only, as the person: the file through the bucket's own policy, and the
 * order through its own table. A file that cannot be drawn says so and still
 * opens; an order that cannot be read is simply not shown. Nothing here
 * approves, and nothing here is sent anywhere.
 */
import { createPdfPreview } from './payment-request2-preview.js';
import { loadPdfLibrary } from './payment-request2-reader-browser.js';

const BUCKET = 'payment-request-files';
const MOST_BYTES = 25 * 1024 * 1024;
const IMG_OK = /^https:\/\/[A-Za-z0-9.-]+\/[^\s"'<>]*$/;
const text = (v) => String(v ?? '').trim();
const lower = (v) => text(v).toLowerCase();
const outside = (f) => [f.file_url, f.file_path].map(text).find((u) => /^https:\/\//i.test(u)) || '';

/** What a file really is, by its first bytes: a stored name or type can lie. */
export function fileType(buffer) {
  const hex = [...new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.startsWith('25504446')) return 'application/pdf';
  if (hex.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('47494638')) return 'image/gif';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57454250') return 'image/webp';
  return null;
}

const dayAt = (d) => new Date(d + 'T12:00:00');
const SETTLED = new Set(['paid', 'cancelled', 'canceled', 'rejected', 'void', 'voided']);
/** "Dec 29, tomorrow", and whether that is past. One that is settled is only its day. */
export function dueWords(due, today, settled) {
  const day = text(due).slice(0, 10);
  if (!day) return { words: 'No due date', past: false };
  const away = today ? Math.round((dayAt(day) - dayAt(today)) / 864e5) : null;
  const short = dayAt(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(today && today.slice(0, 4) === day.slice(0, 4) ? {} : { year: 'numeric' }) });
  const near = settled || away === null || away > 14 ? '' : away === 0 ? ', today' : away === 1 ? ', tomorrow' : away > 1 ? ', in ' + away + ' days' : away === -1 ? ', 1 day past' : ', ' + -away + ' days past';
  return { words: short + near, past: !settled && away !== null && away < 0 };
}

const node = (tag, cls, words) => { const n = document.createElement(tag); if (cls) n.className = cls; if (words) n.textContent = words; return n; };

/** The invoice itself, first page. -> { el, dispose() } */
export function billFile(o, bill) {
  const el = node('div', 'tc-bill-paper'); el.dataset.state = 'reading';
  let gone = false, url = '', pdf = null;
  const say = (words, file) => {
    el.dataset.state = 'words';
    const at = file && outside(file);
    const a = at || url ? Object.assign(node('a', 'bcn-btn', 'Open the file'), { href: at || url, target: '_blank', rel: 'noopener noreferrer' }) : null;
    el.replaceChildren(node('p', '', words), ...(a ? [a] : []));
  };
  const show = (what, name) => {
    el.dataset.state = 'drawn';
    const a = Object.assign(node('a', 'tc-bill-page'), { href: url, target: '_blank', rel: 'noopener noreferrer' });
    a.setAttribute('aria-label', 'Open ' + (name || 'the invoice'));
    a.append(what); el.replaceChildren(a);
  };
  (async () => {
    const r = await o.db.from('payment_request_files').select('id,file_name,file_path,file_url,file_size,sort_order,created_at')
      .eq('company_entity_id', o.companyId).eq('payment_request_id', bill.id).order('sort_order', { ascending: true }).order('created_at', { ascending: true }).limit(20);
    if (gone) return;
    if (r.error) throw r.error;
    const all = [...(r.data || []), { file_name: bill.file_name, file_path: bill.file_path, file_url: bill.file_url }];
    // Proof of payment is a file of the request too, and not the invoice.
    const file = all.find((f) => (text(f.file_path) || text(f.file_url)) && !text(f.file_path).includes('/confirmation/'));
    if (!file) { say('No invoice attached'); return; }
    if (outside(file) || !text(file.file_path)) { say(text(file.file_name) || 'Invoice', file); return; }
    if (Number(file.file_size) > MOST_BYTES) { say(text(file.file_name) + ' is too large to show here'); return; }
    const got = await o.db.storage.from(BUCKET).download(text(file.file_path));
    if (gone) return;
    if (got.error || !got.data) throw got.error || Error('unread');
    const buffer = await got.data.arrayBuffer(), type = fileType(buffer);
    if (gone) return;
    if (!type) { say((text(file.file_name) || 'The file') + ' cannot be shown here'); return; }
    const blob = new Blob([buffer], { type });
    url = URL.createObjectURL(blob);
    if (type !== 'application/pdf') { const img = node('img'); img.src = url; img.alt = ''; show(img, file.file_name); return; }
    pdf = createPdfPreview(blob, { loadPdf: loadPdfLibrary, createCanvas: () => document.createElement('canvas'), width: () => 320, pixelRatio: () => window.devicePixelRatio,
      status: (words) => { if (/unavailable/i.test(words)) say(text(file.file_name) || 'Invoice'); },
      present: (canvas) => show(canvas, file.file_name) });
  })().catch(() => { if (!gone) say('The invoice could not be read'); });
  return { el, dispose() { gone = true; if (pdf) pdf.dispose(); if (url) URL.revokeObjectURL(url); } };
}

/** The order a bill is for: what is on it, and whether it is here yet. */
async function orderOf(o, name) {
  const mine = (table, cols) => o.db.from(table).select(cols).eq('company_entity_id', o.companyId);
  const h = await mine('po_headers', 'id,po_name,status,expected_arrival_date').eq('po_name', name).limit(2);
  if (h.error || (h.data || []).length !== 1) return null;
  const po = h.data[0];
  const [l, s] = await Promise.all([mine('po_lines', 'title_snapshot,qty,product_master_id').eq('po_header_id', po.id).limit(1000),
    mine('po_status_options', 'name,is_open,needs_receipt').limit(200)]);
  const lines = (!l.error && l.data) || [], step = ((!s.error && s.data) || []).find((x) => lower(x.name) === lower(po.status));
  const units = lines.reduce((n, x) => n + (Number(x.qty) || 0), 0);
  const by = new Map();
  for (const x of lines) if (text(x.title_snapshot)) by.set(text(x.title_snapshot), (by.get(text(x.title_snapshot)) || 0) + (Number(x.qty) || 0));
  const titles = [...by].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  const main = lines.find((x) => text(x.title_snapshot) === titles[0] && x.product_master_id);
  const p = main ? await mine('products_master', 'image_url').eq('id', main.product_master_id).limit(1) : null;
  const image = p && !p.error && p.data && p.data[0] && text(p.data[0].image_url);
  return { name: po.po_name, status: text(po.status), eta: text(po.expected_arrival_date).slice(0, 10), units, titles, image: IMG_OK.test(image || '') ? image : '',
    waiting: !!step && step.is_open === true && step.needs_receipt !== true };
}

/** Who it is from, its number, when it is due, and the order it is for. */
export function billFacts(o, bill, today) {
  const el = node('div', 'tc-bill-facts');
  const facts = node('dl', 'tc-bill-dl');
  const put = (label, words, cls) => { const d = node('div'); d.append(node('dt', '', label), node('dd', cls || '', words)); facts.append(d); };
  const settled = bill.completed === true || SETTLED.has(lower(bill.workflow_status));
  const due = dueWords(bill.due_date, today, settled);
  put('Invoice', text(bill.invoice_number) || 'No number');
  put('Due', due.words, due.past || (!bill.due_date && !settled) ? 'is-neg' : '');
  el.append(node('h3', '', text(bill.vendor_name) || 'No vendor'), facts);
  const name = text(bill.internal_po_number);
  if (name) void orderOf(o, name).then((po) => {
    if (!po) { put('PO', name); return; }
    const box = node('div', 'tc-bill-order'), words = node('div');
    if (po.image) { const i = node('img'); i.alt = ''; i.referrerPolicy = 'no-referrer'; i.src = po.image; i.addEventListener('error', () => i.remove()); box.append(i); }
    const n = po.units.toLocaleString('en-US') + (po.units === 1 ? ' unit' : ' units');
    words.append(node('b', '', po.titles.length ? po.titles[0] + (po.titles.length > 1 ? ' and ' + (po.titles.length - 1) + ' more' : '') + ', ' + n : n));
    const line = node('span', '', po.name + ' ');
    const at = po.eta && dayAt(po.eta).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const late = !!(at && today && po.eta < today);
    if (po.waiting) line.append(node('em', late ? 'is-neg' : '', (at ? (late ? 'was due ' : 'lands ') + at + ', ' : '') + 'not received yet'));
    else if (po.status) line.append(po.status);
    words.append(line); box.append(words); el.append(box);
  }).catch(() => put('PO', name));
  return el;
}
