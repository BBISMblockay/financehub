/* From an email in a tracker to the bill or purchase order it is about, on
 * SILO's canvas (/v2/today.html?canvas=beacon).
 *
 * Plan and mockup: https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 * A record is only ever read, as the person looking, each time a row opens:
 * what SILO found is never stored. One is linked without asking only where its
 * whole number is in the email, a second sign agrees (who it is from, or the
 * exact amount) and no other record is left; all else is shown, none chosen.
 * A person's own choice stays on their row as `_pick`.
 *
 * Only this company's own switch turns it on: entities.meta.email_links = 'on'.
 */
import { splitMessage, rowSender } from './silo-build-core.mjs?v=11';

const NUMBERS_MOST = 24, FOUND_MOST = 60, SHOWN = 6;
const BILL = 'id,invoice_number,vendor_name,amount_due,due_date,workflow_status,completed,internal_po_number,melio_forwarded_at';
const PO = 'id,po_name,status,expected_arrival_date,factories(factory_name,contact_email,cc_emails)';

const text = (v) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v));
const flat = (v) => text(v).toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const cents = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : null; };
const upper = (v) => text(v).trim().toUpperCase();

/** What one row says: its source's own cells and the message itself, without
 *  the signature or the replies under it, and who sent it. */
export function saidBy(row, columns) {
  const m = row._full ? splitMessage(row._full, rowSender(row, columns)).body : '';
  const cells = (columns || []).filter((c) => c.field).map((c) => text(row[c.name])).filter(Boolean);
  return { words: [...cells, m].join('\n'), sender: rowSender(row, columns) };
}

const LEAD_BILL = /(?:\b(?:invoices?|inv|bills?)\b[\s.:#-]*(?:\b(?:no|nr|num|number|numbers)\b[\s.:#-]*)?|#\s*)$/i;
const LEAD_PO = /\b(?:p\.?\s?o\.?|purchase\s+orders?)[\s.:#-]*(?:\b(?:no|nr|num|number|numbers)\b[\s.:#-]*)?$/i;
const PREFIX = /^(?:INVOICE|INV|BILL)(?:[-_.#\s]+|(?=\d))(?=.*\d)/;
/** The numbers written in it, each whole: { at, raw, led: 'bill' | 'po' | '' }.
 *  Money, dates and links are not numbers of anything. */
export function numbersIn(words) {
  const w = text(words), out = [], seen = new Set();
  let was = null;
  for (const m of w.matchAll(/[\p{L}\p{N}](?:[\p{L}\p{N}]|[-_/.](?=[\p{L}\p{N}])|,(?=\d{3}(?!\d)))*/gu)) {
    const raw = m[0], at = m.index, before = w.slice(Math.max(0, at - 40), at), after = w[at + raw.length] || '';
    const here = !/\d/.test(raw) || raw.length > 40 ? null : { at, raw, led: '' };
    if (!here) { if (!/^(?:and|or|no|nos|number|numbers)$/i.test(raw)) was = null; continue; }
    if (/[$€£@\\]\s?$/.test(before) || after === '@' || /(?:https?:\/\/|www\.)\S*$/i.test(before) || /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$|^\d+\.\d{2}$/.test(raw)
      || /^\d{4}-\d{1,2}-\d{1,2}|^\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?$/.test(raw) || /^https?/i.test(raw)) { was = null; continue; }
    // "Invoices 1041, 1042 and 1043" leads all three.
    const joined = was && /^\s*(?:,|&|and|,\s*and|or)\s*#?\s*$/i.test(w.slice(was.at + was.raw.length, at)) ? was.led : '';
    here.led = LEAD_PO.test(before) || /^PO[-_#]?\d/i.test(raw) ? 'po' : LEAD_BILL.test(before) || PREFIX.test(upper(raw)) ? 'bill' : joined;
    was = here;
    // A bare short number, or a year, is only one where it is called one.
    if (!here.led && /^\d+$/.test(raw) && (raw.length < 4 || /^(?:19|20)\d\d$/.test(raw))) continue;
    if (seen.has(upper(raw) + here.led)) continue;
    seen.add(upper(raw) + here.led); out.push(here);
  }
  return out.sort((a, b) => !!b.led - !!a.led || a.at - b.at).slice(0, NUMBERS_MOST);
}
/** A number without what only says what it is, so INV-20418 is 20418. */
export const core = (n) => { let c = upper(n).replace(/^[#\s]+/, ''); while (PREFIX.test(c)) c = c.replace(PREFIX, ''); return c; };
const poCore = (n) => upper(n).replace(/^PO[-_#\s]*(?=\d)/, '');
// Every way of writing it that `core` calls the same, asked of the database at
// once: a number that also sits there as BILL-1042 is never taken for the only
// one. It may bring back more than that; `settle` compares again.
const oneOf = (list) => '(' + list.map((c) => c.replace(/[^\p{L}\p{N}]/gu, '\\$&')).join('|') + ')\\W*$';
const asBill = (cores) => '^(\\W|_)*((invoice|inv|bill)(\\W|_)*)*' + oneOf(cores), asPo = (cores) => '^\\W*(po(\\W|_)*)?' + oneOf(cores);
const cores = (numbers, not, of) => [...new Set(numbers.filter((n) => n.led !== not).map((n) => of(n.raw)))];

const SUFFIX = new Set(['inc', 'llc', 'ltd', 'co', 'corp', 'corporation', 'company', 'limited', 'the', 'gmbh', 'lp', 'llp', 'plc', 'sa', 'srl', 'bv']);
const nameOf = (v) => { const w = flat(v).split(' ').filter(Boolean); while (w.length > 1 && SUFFIX.has(w[w.length - 1])) w.pop(); while (w.length > 1 && w[0] === 'the') w.shift(); return w.join(' '); };
const PUBLIC = /^(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|aol|proton|protonmail|msn|qq|163|126)\./;
/** Whether it is from, or names, this company: its whole name, never a part. */
export function named(name, said) {
  const n = nameOf(name), letters = n.replace(/ /g, '');
  if (letters.length < 3) return false;
  // An address is no name: who it is from is asked of its own domain below.
  if ((' ' + flat(said.words.replace(/\S+@\S+/g, ' | ')) + ' ').includes(' ' + n + ' ')) return true;
  if (!said.sender) return false;
  if ((' ' + flat(said.sender.name) + ' ').includes(' ' + n + ' ')) return true;
  const host = said.sender.address.split('@')[1] || '';
  return !PUBLIC.test(host) && host.split('.').slice(0, -1).some((p) => p.replace(/[^\p{L}\p{N}]/gu, '') === letters);
}
/** Whether this exact amount is written in it as money. */
export function saysAmount(amount, words) {
  const c = cents(amount);
  if (!c) return false;
  for (const m of text(words).matchAll(/([$€£]|\b(?:USD|CAD|EUR|GBP)\b)?\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?(?![\d,.]*\d)\s?(USD|CAD|EUR|GBP)?/g)) {
    const before = text(words).slice(Math.max(0, m.index - 40), m.index), after = text(words).slice(m.index + m[0].length, m.index + m[0].length + 12);
    if (/[\d.,-]$/.test(before) && !m[1]) continue;
    // Money the other way, a credit or a refund, is no sign of a bill.
    if (/[-\u2212\u2013]$/.test(before) || (/\(\s*$/.test(before) && /^\s*\)/.test(after)) || /^\s?(?:-(?!\w)|cr\b|credit)/i.test(after) || /\b(?:credit(?:ed)?|refund(?:ed)?)\b[^.;\n]{0,24}$/i.test(before)) continue;
    if ((m[1] || m[3] || m[4]) && cents((m[2] + (m[3] || '')).replace(/,/g, '')) === c) return true;
  }
  return false;
}

/** What else in the email agrees with this bill, besides its number. */
const signs = (b, said) => [named(b.vendor_name, said) && 'vendor', saysAmount(b.amount_due, said.words) && 'amount'].filter(Boolean);
/** Which of these records it is about: { linked: [{ rec, by }], possible: [{ rec, by }] }.
 *  Each number is settled on its own; one whose list was cut short is not. */
export function settle(said, numbers, bills, pos, whole = true) {
  const linked = [], possible = [];
  const decide = (numbered, of, recs, led, by) => {
    const groups = new Map();
    for (const rec of recs) {
      const hits = numbered.filter((n) => of(n.raw) === of(led.number(rec)));
      if (hits.length) groups.set(of(led.number(rec)), [...(groups.get(of(led.number(rec))) || []), { rec, sure: hits.some((n) => n.led === led.kind || /\p{L}/u.test(of(n.raw))), by: by(rec) }]);
    }
    for (const g of groups.values()) {
      const agreed = g.filter((x) => x.sure && x.by.length);
      if (whole && agreed.length === 1) linked.push(agreed[0]); else possible.push(...g);
    }
  };
  decide(numbers.filter((n) => n.led !== 'po'), core, bills, { kind: 'bill', number: (b) => b.invoice_number },
    (b) => signs(b, said));
  decide(numbers.filter((n) => n.led !== 'bill'), poCore, pos, { kind: 'po', number: (p) => p.po_name }, (p) => {
    const f = p.factories || {}, from = said.sender && said.sender.address;
    const theirs = [f.contact_email, ...(Array.isArray(f.cc_emails) ? f.cc_emails : [])].map((x) => text(x).toLowerCase().trim());
    return named(f.factory_name, said) || (from && theirs.includes(from)) ? ['supplier'] : [];
  });
  return { linked, possible };
}

/** What a row is about once a person has chosen: theirs settles its own number,
 *  or, where the email does not say that number, everything of that kind. */
export function chose(found, chosen) {
  const num = (rec) => (typeOf(rec) === 'po' ? poCore(rec.po_name) : core(rec.invoice_number));
  const over = (x) => chosen.some((c) => typeOf(c.rec) === typeOf(x.rec) && (num(c.rec) === num(x.rec) || ![...found.linked, ...found.possible].some((f) => typeOf(f.rec) === typeOf(c.rec) && num(f.rec) === num(c.rec))));
  return { done: [...chosen, ...found.linked.filter((x) => !over(x))], possible: found.possible.filter((x) => !over(x)) };
}

export const typeOf = (rec) => ('po_name' in rec ? 'po' : 'bill');
export const keyOf = (rec) => (typeOf(rec) === 'po' ? rec.po_name : rec.id);
const wordsBy = { vendor: 'vendor', amount: 'amount', supplier: 'supplier' };
export function reason(x) {
  const n = typeOf(x.rec) === 'po' ? 'PO number' : 'Number', by = x.by.map((b) => wordsBy[b]);
  return by.length ? [n, ...by].join(', ').replace(/, ([^,]*)$/, ' and $1') + ' verified' : n + ' only';
}

/** How it stands, by its own status: one that is closed may be rejected or cancelled. */
const billState = (b) => { const w = text(b.workflow_status).replace(/_/g, ' ').trim() || (b.completed ? 'closed' : 'new'); return w[0].toUpperCase() + w.slice(1); };
const el = (tag, cls, words) => { const n = document.createElement(tag); if (cls) n.className = cls; if (words !== undefined && words !== null) n.textContent = String(words); return n; };
const btn = (label, cls, on) => { const b = el('button', 'bcn-btn ' + cls, label); b.type = 'button'; b.addEventListener('click', on); return b; };
const money = (v) => (cents(v) === null || v === null ? '' : Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(text(v)) ? new Date(text(v).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');

/** o = { db, companyId, record(host, rec, changed) -> bool, close(), steps? }. One per open build.
 *  `steps` is what comes after the email (bill-steps.mjs), where that is on. */
export function create(o) {
  // The open row's panel keeps its node while the build is drawn around it.
  let at = null, turn = 0;
  const read = async (q) => { const r = await q; if (r.error) throw Error(r.error.message || 'Could not be read'); return r.data || []; };
  const table = (t, cols) => o.db.from(t).select(cols).eq('company_entity_id', o.companyId);

  async function find(said) {
    const numbers = numbersIn(said.words), forBills = cores(numbers, 'po', core), forPos = cores(numbers, 'bill', poCore);
    const [bills, pos] = await Promise.all([
      forBills.length ? read(table('payment_requests', BILL).filter('invoice_number', 'imatch', asBill(forBills)).order('due_date', { ascending: false }).limit(FOUND_MOST)) : [],
      forPos.length ? read(table('po_headers', PO).filter('po_name', 'imatch', asPo(forPos)).limit(FOUND_MOST)) : [],
    ]);
    return settle(said, numbers, bills, pos, bills.length < FOUND_MOST && pos.length < FOUND_MOST);
  }
  /** The records a person chose, as they are now; one they cannot see is left out. */
  async function chosen(picks) {
    const ids = (t) => picks.filter((p) => p.type === t).map((p) => p.id);
    const [b, p] = await Promise.all([ids('bill').length ? read(table('payment_requests', BILL).in('id', ids('bill'))) : [], ids('po').length ? read(table('po_headers', PO).in('id', ids('po'))) : []]);
    return [...b, ...p].map((rec) => ({ rec, by: [], own: true }));
  }

  function line(x, act) {
    const r = x.rec, po = typeOf(r) === 'po', n = el('div', 'rl-rec'); n.setAttribute('data-link-record', typeOf(r) + '|' + r.id);
    const name = el('b', null, po ? r.po_name : r.vendor_name || 'No vendor');
    n.append(name, el('span', 'bcn-mono', po ? (r.factories || {}).factory_name : r.invoice_number), el('span', 'bcn-pill', po ? r.status : billState(r)),
      el('span', 'rl-facts', [po ? '' : money(r.amount_due), po ? day(r.expected_arrival_date) && 'arrives ' + day(r.expected_arrival_date) : day(r.due_date) && 'due ' + day(r.due_date)].filter(Boolean).join(' · ')), act);
    return n;
  }

  /** One bill read again, where it stands: what is open under it stays open.
   *  Only the last such read counts; one that fails leaves it as it was. */
  async function again(p, x, s) {
    const mine = s.reading = s.turn = (s.turn || 0) + 1;
    const [rec] = await read(table('payment_requests', BILL).eq('id', x.rec.id)).then(o.steps.withSent).catch(() => []);
    if (s.reading !== mine) return;
    const held = s.held; s.reading = 0; s.held = null;
    if (at !== p || !s.line.isConnected) return;
    if (!rec) { if (held) held(); return; }
    if (take(p, x, s, rec)) { const next = steps(p, x, s); s.steps.replaceWith(next); s.steps = next; }
  }
  /** What was just read of a bill, in its line and in what it was matched by,
   *  also where a person chose one that is found as well. One the email no
   *  longer agrees with is looked for again: false. */
  function take(p, x, s, rec) {
    const row = p.row(), by = row ? signs(rec, saidBy(row, p.columns())) : null;
    for (const f of [x, ...p.found.linked, ...p.found.possible]) if (typeOf(f.rec) === 'bill' && f.rec.id === rec.id) { f.rec = rec; if (by && !f.own) f.by = by; }
    if (!x.own && !x.by.length) { void load(p); return false; }
    if (!x.own) s.why.textContent = reason(x);
    const next = line(x, s.act); s.line.replaceWith(next); s.line = next;
    marked(p); tell(p); return true;
  }
  /** What its receipt read is the bill's too, and both are shown at once: not
   *  from one that has been drawn over since, and not ahead of a read that is
   *  still on its way. That read takes the receipt with it, unless it fails. */
  function steps(p, x, s) {
    const node = o.steps.line(x.rec, () => again(p, x, s), (rec, show) => {
      if (at !== p || s.steps !== node || !s.line.isConnected) return;
      const both = () => { if (take(p, x, s, { ...x.rec, ...rec })) show(); };
      if (s.reading) s.held = both; else both();
    });
    return node;
  }
  const stand = (p, x, act, why) => { const s = { act, why, line: line(x, act) }; s.steps = steps(p, x, s); s.changed = () => again(p, x, s); return s; };
  /** Not in SILO yet: added from the invoice a person chooses. With others it
   *  could be, only once they say it is none of them. */
  function adder(p, box, possible) {
    if (p.adding) { box.append(p.adding.node); return; }
    const row = p.row();
    if (!row || !o.steps.fits(saidBy(row, p.columns()))) return;
    if (possible.length && !p.none) { const none = btn('None of these', 'bcn-btn--ghost', () => { p.none = true; paint(p); }); none.setAttribute('data-bill-none', ''); box.append(none); return; }
    const add = btn('Add this bill', 'bcn-btn--primary', () => {
      p.adding = o.steps.add(({ id, filesComplete }) => {
        // The row was closed, or another opened, while it was on its way: it is
        // that row's bill all the same, and nothing that is open now moves.
        if (at !== p) {
          const row = p.row();
          if (row && !(row._pick || {}).bill) p.pick('bill', id);
          if (at && at.key === p.key) void load(at);
          return;
        }
        // Its file is not with it yet: the form stays, and says so.
        if (filesComplete) { p.adding.close(); p.adding = null; }
        pick(p, { id }, true);
      });
      paint(p); p.adding.node.scrollIntoView({ block: 'nearest' });
    });
    add.setAttribute('data-bill-add-open', ''); box.append(add);
  }
  function dropAdding() { if (at && at.adding) { at.adding.close(); at.adding = null; } }

  function paint(p) {
    if (at !== p) return;
    const box = p.box; box.replaceChildren(); marked(p);
    if (p.busy) { box.append(el('p', 'sb-muted', 'Looking for its bill or PO…')); if (p.adding) box.append(p.adding.node); return; }
    if (p.error) { const e = el('p', 'sb-error', 'Its bill or PO could not be read'); box.append(e, btn('Try again', 'bcn-btn--ghost', () => void load(p))); if (p.adding) box.append(p.adding.node); return; }
    const { done, possible } = chose(p.found, p.chosen);
    for (const x of done) {
      const holder = el('div', 'rl-open'), name = typeOf(x.rec) === 'po' ? 'PO' : 'bill';
      let s = null;
      const open = btn('Open ' + name, 'bcn-btn--primary', async () => {
        for (const h of box.querySelectorAll('.rl-open')) h.replaceChildren();
        open.disabled = true;
        const ok = await Promise.resolve(o.record(holder, { type: typeOf(x.rec), key: keyOf(x.rec), label: x.rec.po_name || x.rec.vendor_name }, () => { if (s) void s.changed(); })).catch(() => false);
        open.disabled = false;
        if (!ok && !holder.childNodes.length) holder.append(el('p', 'sb-error', 'This ' + name + ' could not be opened'));
      });
      open.setAttribute('data-link-open', '');
      const act = el('span', 'rl-act'); act.append(open);
      if (x.own && p.edit) { const un = btn('Not this one', 'bcn-btn--ghost', () => pick(p, x.rec, false)); un.setAttribute('data-link-unpick', ''); act.append(un); }
      const why = el('p', 'rl-why', x.own ? 'Chosen by you' : reason(x)); why.setAttribute('data-link-why', '');
      if (o.steps && name === 'bill') { s = stand(p, x, act, why); box.append(why, s.line, s.steps, holder); } else box.append(why, line(x, act), holder);
    }
    for (const [t, one, many] of [['bill', 'possible bill', 'possible bills'], ['po', 'possible PO', 'possible POs']]) {
      const list = possible.filter((x) => typeOf(x.rec) === t);
      if (!list.length) continue;
      const why = el('p', 'rl-why', list.length + ' ' + (list.length === 1 ? one : many) + ', none chosen'); why.setAttribute('data-link-possible', t); box.append(why);
      choices(p, box, list.slice(0, p.all ? undefined : SHOWN));
      if (list.length > SHOWN && !p.all) box.append(btn((list.length - SHOWN) + ' more', 'bcn-btn--ghost', () => { p.all = true; paint(p); }));
    }
    if (!box.childNodes.length && !p.adding) { const no = el('p', 'rl-why', 'No bill or PO matches'); no.setAttribute('data-link-none', ''); box.append(no); }
    if (p.edit) finder(p, box);
    if (o.steps && p.edit && (!o.adds || o.adds()) && (p.adding || !done.some((x) => typeOf(x.rec) === 'bill'))) adder(p, box, possible.filter((x) => typeOf(x.rec) === 'bill'));
  }
  /** The numbers and amounts these records were matched by, in the message. */
  function marked(p) {
    if (!p.text) return;
    const all = p.busy || p.error ? [] : [...p.found.linked, ...p.found.possible], words = p.text.textContent, cuts = [];
    for (const n of all.length ? numbersIn(words) : []) if (all.some((x) => (typeOf(x.rec) === 'po' ? n.led !== 'bill' && poCore(n.raw) === poCore(x.rec.po_name) : n.led !== 'po' && core(n.raw) === core(x.rec.invoice_number)))) cuts.push([n.at, n.raw.length]);
    for (const m of all.length ? words.matchAll(/[$€£]\s?\d[\d,]*(?:\.\d{2})?(?!\d)/g) : []) if (all.some((x) => x.by.includes('amount') && saysAmount(x.rec.amount_due, m[0]))) cuts.push([m.index, m[0].length]);
    const parts = []; let i = 0;
    for (const [from, len] of cuts.sort((a, b) => a[0] - b[0])) { if (from < i) continue; parts.push(words.slice(i, from), el('mark', null, words.slice(from, from + len))); i = from + len; }
    p.text.replaceChildren(...parts, words.slice(i));
  }
  function choices(p, box, list) {
    for (const x of list) {
      const act = el('span', 'rl-act');
      if (p.edit) { const use = btn('Use this one', 'bcn-btn--ghost', () => pick(p, x.rec, true)); use.setAttribute('data-link-pick', x.rec.id); act.append(use); }
      act.append(el('small', null, x.by ? reason(x) : ''));
      box.append(line(x, act));
    }
  }
  function finder(p, box) {
    const b = btn('Find one', 'bcn-btn--ghost', () => {
      const f = el('form', 'rl-find'), i = el('input', 'bcn-field'), go = btn('Find', 'bcn-btn--dark', () => {}), out = el('div');
      go.type = 'submit'; i.placeholder = 'Invoice number, vendor or PO'; i.setAttribute('aria-label', 'Invoice number, vendor or PO'); f.append(i, go);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const q = i.value.trim().replace(/[%_\\*,()"]/g, ' ').trim(); if (!q) return i.focus();
        const mine = p.finding = (p.finding || 0) + 1; out.replaceChildren(el('p', 'sb-muted', 'Looking…'));
        try {
          const like = '%' + q + '%';
          const [n, v, po] = await Promise.all([read(table('payment_requests', BILL).ilike('invoice_number', like).order('due_date', { ascending: false }).limit(SHOWN)),
            read(table('payment_requests', BILL).ilike('vendor_name', like).order('due_date', { ascending: false }).limit(SHOWN)), read(table('po_headers', PO).ilike('po_name', like).limit(SHOWN))]);
          if (mine !== p.finding || at !== p) return;
          const all = [...new Map([...n, ...v, ...po].map((r) => [typeOf(r) + r.id, { rec: r }])).values()];
          out.replaceChildren(); if (all.length) choices(p, out, all); else out.append(el('p', 'rl-why', 'Nothing found'));
        } catch { if (mine === p.finding) out.replaceChildren(el('p', 'sb-error', 'That could not be read')); }
      });
      b.replaceWith(f); f.after(out); i.focus();
    });
    b.setAttribute('data-link-find', ''); box.append(b);
  }
  /** Kept on the row, by id: one bill and one PO, never what it said. */
  function pick(p, rec, on) {
    o.close(); p.pick('po_name' in rec ? 'po' : 'bill', on ? rec.id : null);
    void load(p);
  }
  /** The bill it is about, as SILO has it now, or those it could be: what a
   *  payment is checked against. Not before the message itself has been read. */
  function tell(p) {
    if (p.error || !p.bill || !p.told) return;
    const { done, possible } = chose(p.found, p.chosen), bills = (l) => l.filter((x) => typeOf(x.rec) === 'bill'), own = bills(done);
    p.bill((own.length ? own : bills(possible)).map(({ rec }) => [rec.id, rec.vendor_name || '', rec.invoice_number || '', Number(rec.amount_due) || 0].join(' ')).sort().join('|'));
  }
  async function load(p) {
    const mine = p.turn = ++turn; p.finding = (p.finding || 0) + 1; p.busy = true; p.error = false; paint(p);
    const whole = !p.whole || p.whole(), row = p.row(), picks = row ? Object.entries(row._pick || {}).filter(([t, id]) => (t === 'bill' || t === 'po') && id).map(([type, id]) => ({ type, id })) : [];
    try {
      const [found, own] = await Promise.all([row ? find(saidBy(row, p.columns())) : { linked: [], possible: [] }, chosen(picks)]);
      if (o.steps) {
        const all = [...found.linked, ...found.possible, ...own].filter((x) => typeOf(x.rec) === 'bill'), sent = await o.steps.withSent(all.map((x) => x.rec));
        all.forEach((x, i) => { x.rec = sent[i]; });
      }
      if (p.turn !== mine) return;
      p.found = found; p.chosen = own;
    } catch { if (p.turn !== mine) return; p.error = true; }
    p.busy = false; paint(p);
    p.told = whole; tell(p);
  }

  return {
    /** The open row's records. The same node for as long as the row is open. */
    panel(key, words, args) {
      if (!at || at.key !== key) { o.close(); dropAdding(); at = { key, box: el('div', 'rl'), found: { linked: [], possible: [] }, chosen: [] }; at.box.setAttribute('data-row-links', ''); }
      Object.assign(at, args);
      // Read once per opening, and again when the message itself has come.
      if (at.words !== words) { at.words = words; void load(at); } else marked(at);
      return at.box;
    },
    left() { if (at) { o.close(); dropAdding(); at = null; } },
    /** What each row is about, for the table: Map(key -> { words } | { possible }).
     *  Rows are read together, and settled one by one. */
    async all(rows, columns) {
      const out = new Map(), said = rows.map((r) => ({ key: String(r._key), pick: r._pick || {}, said: saidBy(r, columns) })).map((x) => ({ ...x, numbers: numbersIn(x.said.words) }));
      const wanted = (not, of) => cores(said.flatMap((x) => x.numbers), not, of);
      const inLists = async (t, cols, by, as, values) => {
        const lists = []; for (let i = 0; i < values.length; i += 120) lists.push(values.slice(i, i + 120));
        const got = await Promise.all(lists.map((l) => read(table(t, cols).filter(by, 'imatch', as(l)).limit(500))));
        return { recs: [...new Map(got.flat().map((r) => [r.id, r])).values()], whole: got.every((g) => g.length < 500) };
      };
      const [bills, pos, own] = await Promise.all([inLists('payment_requests', BILL, 'invoice_number', asBill, wanted('po', core)), inLists('po_headers', PO, 'po_name', asPo, wanted('bill', poCore)),
        chosen(said.flatMap((x) => Object.entries(x.pick).map(([type, id]) => ({ type, id }))))]);
      for (const x of said) {
        const { done, possible } = chose(settle(x.said, x.numbers, bills.recs, pos.recs, bills.whole && pos.whole), own.filter((c) => x.pick[typeOf(c.rec)] === c.rec.id)), left = possible.length;
        if (done.length) out.set(x.key, { words: done.map((c) => c.rec.po_name || c.rec.invoice_number || c.rec.vendor_name).join(', ') });
        else if (left) out.set(x.key, { possible: left });
      }
      return out;
    },
  };
}

if (typeof window !== 'undefined') window.SiloRecordLinks = Object.freeze({ create });
