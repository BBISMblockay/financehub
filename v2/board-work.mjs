/* Working on a board's rows (/v2/today.html?canvas=beacon&board=<id>).
 *
 * A table row that names a bill, PO, product, vendor or launch opens under
 * itself: the record as SILO holds it NOW (a tile can be hours old), and what
 * this person can do to it. Which columns name a record and which actions it
 * offers are data (silo_record_types, 20261223020000); a value is only a
 * record once the type's own card answers for it as this person.
 *
 * Every change is one press on one record, against what was on screen, through
 * the same functions the pages use. Nothing here decides who may do what: the
 * database refuses, and the words of the refusal are shown.
 */
import { reviewCard, changeRow } from './beacon-review-card.mjs';
import { approvable, approveArgs } from './beacon-payment-approve.mjs';
import { saveReviewedArrival } from './beacon-po-arrival.js';

const MOST = 200;      // rows of one tile looked up
const BATCH = 100;     // keys one query is handed
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const LABEL = { amount_due: 'amount', due_date: 'due date', workflow_status: 'status', expected_arrival_date: 'arrival date' };
const NEED = { approve_payment_request: 'Approve…', set_bill_due_date: 'Set due date…', set_po_arrival: 'Set arrival date…' };
/** Where a drawn row and the record as it is now disagree, in words. */
export function changedSince(row, record) {
  const out = [];
  for (const [col, label] of Object.entries(LABEL)) {
    if (!row || !record || !(col in row) || !(col in record)) continue;
    const was = row[col], now = record[col];
    const same = col === 'amount_due' ? Number(was) === Number(now) && (was === null) === (now === null)
      : text(was).slice(0, /_date$/.test(col) ? 10 : undefined).toLowerCase() === text(now).toLowerCase();
    if (!same) out.push(label + ' is now ' + (col === 'amount_due' ? (now === null ? 'blank' : money(now)) : /_date$/.test(col) ? dayWords(now) : text(now).replace(/_/g, ' ') || 'blank'));
  }
  return out;
}

/** Which columns of a result name a record: [{ col, type, alias }]. The mark a
 *  report carries wins; otherwise the column's own name. One column a type. */
export function recordColumns(cols, meta, types) {
  const out = [];
  const taken = new Set();
  const add = (col, type, alias) => { if (types[type] && !taken.has(type)) { taken.add(type); out.push({ col, type, alias }); } };
  for (const c of cols) { const r = meta && meta[c] && meta[c].record; if (typeof r === 'string') add(c, r, false); }
  for (const alias of [false, true]) {
    for (const c of cols) {
      if (out.some((o) => o.col === c)) continue;
      for (const [type, t] of Object.entries(types)) {
        const names = alias ? t.alias_query && t.alias_columns : t.key_columns;
        if ((names || []).includes(c.toLowerCase())) add(c, type, alias);
      }
    }
  }
  return out;
}

const text = (v) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim());
const dayWords = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'No date');
const money = (n) => Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** o = { root, refresh(), types(), run(sql), fill(sql), keys(list, cap), db, companyId, userId, isCurrent(),
 *        card(type, key, row), steps(rec, actions, done, fresh), stories(), native(host, skill) } */
export function createWork(o) {
  const cards = new Map();     // 'type|key' -> card row, or null when nothing answers
  const aliases = new Map();   // 'type|label' -> key, or null
  const seen = new Map();      // widget id -> the arguments its table was last drawn with
  let open = null;             // { widget, type, key, node, row }
  const held = new Map();      // widget id -> the records its rows name: [{ type, key, row }]
  let closed = false, people = null;

  async function lookUp(type, values, store, make) {
    const want = [...new Set(values)].filter((v) => v && !store.has(type + '|' + v));
    for (let i = 0; i < want.length; i += BATCH) {
      const some = want.slice(i, i + BATCH);
      let rows = null;
      try { rows = await o.run(make(some)); } catch { rows = null; }
      if (closed || !rows) return;       // unread is not "no such record"
      for (const v of some) store.set(type + '|' + v, null);
      for (const r of rows) {
        if (r.label !== undefined && store === aliases) store.set(type + '|' + r.label, text(r.key));
        else if (r.key !== undefined) store.set(type + '|' + r.key, r);
      }
    }
  }
  const readCards = (type, keys) => lookUp(type, keys, cards, (some) => o.fill(o.types()[type].card_query).split('{{keys}}').join(o.keys(some, BATCH)));
  const readAliases = (type, labels) => lookUp(type, labels, aliases, (some) => o.fill(o.types()[type].alias_query).split('{{keys}}').join(o.keys(some, BATCH)));

  /** A table was drawn: make the cells that name a record openable. */
  async function table(widget, rows, body, meta) {
    seen.set(widget.id, [widget, rows, body, meta]);
    const holds = [];
    const types = o.types();
    const trs = [...body.querySelectorAll('tbody tr[data-row]')].slice(0, MOST);
    if (open && open.widget === widget.id) place(body);
    if (!rows.length) return;
    const shows = (tr, col) => [...tr.children].find((c) => c.dataset.col === col);
    const drawn = (col) => (trs[0] && shows(trs[0], col) ? 1 : 0);
    // A key the tile hides (a bill's id) says what the whole row is, so it
    // gets the row's first words before a column that names something else.
    const marks = recordColumns(Object.keys(rows[0] || {}), meta, types)
      .sort((a, b) => drawn(a.col) - drawn(b.col));
    const named = trs.map((tr) => ({ tr, row: rows[Number(tr.dataset.row)] })).filter((x) => x.row);
    for (const m of marks) {
      const all = [...new Set([...rows.slice(0, MOST), ...named.map((x) => x.row)])];
      const values = all.map((row) => text(row[m.col]));
      if (m.alias) await readAliases(m.type, values);
      const keyOf = (v) => (m.alias ? aliases.get(m.type + '|' + v) : v);
      await readCards(m.type, values.map(keyOf).filter(Boolean));
      if (closed) return;
      for (const row of all) { const key = keyOf(text(row[m.col])); if (key && cards.get(m.type + '|' + key)) holds.push({ type: m.type, key, row }); }
      for (const { tr, row } of named) {
        const key = keyOf(text(row[m.col]));
        if (!key || !cards.get(m.type + '|' + key) || !body.contains(tr)) continue;
        // An id the tile does not show opens from the row's first words.
        const td = shows(tr, m.col)
          || [...tr.children].find((c) => (types[m.type].alias_columns || []).includes(c.dataset.col) && c.dataset.value)
          || [...tr.children].find((c) => c.dataset.value && !c.querySelector('.tc-row-open'));
        if (!td || td.querySelector('.tc-row-open')) continue;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'tc-row-open'; b.dataset.recordType = m.type; b.dataset.recordKey = key;
        b.setAttribute('aria-expanded', 'false');
        b.append(...td.childNodes);
        b.addEventListener('click', (e) => {
          if (document.body.classList.contains('is-editing-dashboard')) return;
          e.stopPropagation(); toggle(widget.id, m.type, key, row);
        });
        td.append(b);
      }
    }
    if (open && open.widget === widget.id) place(body);
    held.set(widget.id, holds);
    soon();
  }

  /** Put the open record back under its row, or first when the row is gone. */
  function place(body) {
    const b = [...body.querySelectorAll('.tc-row-open')].find((x) => x.dataset.recordType === open.type && x.dataset.recordKey === open.key);
    const tbody = body.querySelector('tbody');
    if (!tbody) return;
    if (!open.tr) {
      open.tr = document.createElement('tr'); open.tr.className = 'tc-row-work';
      const td = document.createElement('td'); td.className = 'tc-row-cell'; td.append(open.node); open.tr.append(td);
    }
    open.tr.firstChild.colSpan = body.querySelectorAll('thead th').length || 1;
    if (b) { b.setAttribute('aria-expanded', 'true'); b.closest('tr').after(open.tr); } else tbody.prepend(open.tr);
    if (b && open.focus) { open.focus = false; b.focus({ preventScroll: true }); }
  }
  const bodyOf = (id) => o.root.querySelector('.dw[data-widget-id="' + CSS.escape(id) + '"] [data-role="body"]');

  function close(back) {
    if (!open) return;
    const { widget, type, key, tr } = open;
    open = null;
    if (tr) tr.remove();
    const b = [...(bodyOf(widget)?.querySelectorAll('.tc-row-open') || [])].find((x) => x.dataset.recordType === type && x.dataset.recordKey === key);
    if (b) { b.setAttribute('aria-expanded', 'false'); if (back) b.focus(); }
  }

  /* -------------------------------------------- what needs you on this board */

  // Read again whenever a tile is, over the records the board holds: what each
  // type's needs_query answers, then what Today found about any of them.
  const strip = document.createElement('section');
  strip.className = 'bcn-card tc-needs'; strip.setAttribute('data-board-needs', '');
  const asideKey = 'silo.board.aside.' + o.companyId + '.' + o.userId;
  const aside = () => { try { return JSON.parse(localStorage.getItem(asideKey) || '[]'); } catch { return []; } };
  let timer = 0, turn = 0, all = false, needs = [];
  function soon() { clearTimeout(timer); timer = setTimeout(() => void speak(), 250); }
  async function speak() {
    const mine = ++turn, types = o.types(), where = new Map();
    for (const [widget, list] of held) for (const h of list) if (!where.has(h.type + '|' + h.key)) where.set(h.type + '|' + h.key, { ...h, widget });
    const found = [];
    for (const [type, t] of Object.entries(types)) {
      const keys = [...where.values()].filter((h) => h.type === type).map((h) => h.key);
      for (let i = 0; t.needs_query && i < keys.length; i += BATCH) {
        try {
          for (const r of await o.run(o.fill(t.needs_query).split('{{keys}}').join(o.keys(keys.slice(i, i + BATCH), BATCH)))) {
            const at = where.get(type + '|' + r.key);
            if (at) found.push({ at, headline: text(r.headline), detail: text(r.detail), action: text(r.action), rank: Number(r.rank) || 9 });
          }
        } catch { /* not read is not "nothing": the last answer stays */ if (mine === turn) return; }
      }
    }
    if (closed || mine !== turn) return;
    found.sort((a, b) => a.rank - b.rank);
    for (const s of o.stories()) {
      const at = s.records.map((r) => where.get(r.type + '|' + r.key)).find(Boolean);
      if (at && s.headline) found.push({ at, headline: s.headline, detail: s.detail, action: '' });
    }
    needs = found; paint();
  }
  function paint() {
    const put = aside(), list = needs.filter((n) => !put.includes(n.at.key + '|' + n.headline));
    if (!list.length) { strip.remove(); return; }
    const make = (tag, cls, words) => { const n = document.createElement(tag); if (cls) n.className = cls; if (words) n.textContent = words; return n; };
    const press = (label, primary, fn) => { const b = make('button', 'bcn-btn' + (primary ? ' bcn-btn--primary' : ' bcn-btn--ghost'), label); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const head = make('h2', 'tc-needs-title', 'Needs you'); head.append(make('span', 'bcn-num', String(list.length)));
    const rows = make('ul', 'tc-needs-list');
    for (const n of all ? list : list.slice(0, 3)) {
      const li = make('li'), words = make('div', 'tc-needs-words'), acts = make('div', 'tc-needs-acts');
      words.append(make('b', '', n.headline)); if (n.detail) words.append(make('span', '', n.detail));
      const does = o.types()[n.at.type].row_actions || [];
      const give = does.includes('assign_bill') ? 'assign_bill' : does.includes('create_silo_task') ? 'create_silo_task' : '';
      acts.append(press(NEED[n.action] || 'Open', true, () => openOn(n.at, n.action)));
      if (give && n.action) acts.append(press('Give to…', false, () => openOn(n.at, give)));
      acts.append(press('Not now', false, () => { try { localStorage.setItem(asideKey, JSON.stringify([...aside(), n.at.key + '|' + n.headline].slice(-200))); } catch { /* private window */ } paint(); }));
      li.append(words, acts); rows.append(li);
    }
    strip.replaceChildren(head, rows);
    if (list.length > 3) { const b = press(all ? 'Show fewer' : (list.length - 3) + ' more', false, () => { all = !all; paint(); }); b.classList.add('tc-needs-more'); strip.append(b); }
    const before = o.root.querySelector('#canvas') || o.root.firstElementChild;
    if (before && before !== strip && strip.nextElementSibling !== before) before.before(strip);
  }
  /** Open a record in its row, on one of its reviews. */
  function openOn(at, action) {
    if (!open || open.type !== at.type || open.key !== at.key) { if (open) close(false); toggle(at.widget, at.type, at.key, at.row, action); }
    else { open.action = action; void show(open); }
  }

  function toggle(widget, type, key, row, action) {
    const same = open && open.widget === widget && open.type === type && open.key === key;
    close(same);
    if (same) return;
    const node = document.createElement('div'); node.className = 'tc-row-detail';
    open = { widget, type, key, node, row, action };
    node.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } });
    place(bodyOf(widget));
    void show(open).then(() => node.scrollIntoView({ block: 'nearest' }));
  }

  /** The record read again now, and what can be done to it. */
  async function show(at, receipt) {
    cards.delete(at.type + '|' + at.key);
    await readCards(at.type, [at.key]);
    if (closed || open !== at) return;
    const row = cards.get(at.type + '|' + at.key);
    const type = o.types()[at.type];
    const rec = { type: at.type, key: at.key, name: (row && row.name) || at.key };
    const acts = document.createElement('div'); acts.className = 'tc-row-acts';
    const work = document.createElement('div'); work.className = 'tc-row-review';
    at.node.replaceChildren();
    if (!row) { at.node.textContent = 'This record could not be read just now. Close it and try again.'; return; }
    at.node.append(o.card(at.type, at.key, row), acts, work);
    if (receipt) work.append(receipt);
    const press = (label, primary, fn) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn' + (primary ? ' bcn-btn--primary' : '');
      b.textContent = label;
      b.addEventListener('click', () => { work.replaceChildren(); void fn(); });
      acts.append(b);
    };
    const ctx = { rec, at, work, done: (r) => finished(at, r) };
    const bill = at.type === 'bill' ? await one('payment_requests', 'id,invoice_number,vendor_name,amount_due,due_date,workflow_status,completed,assigned_to', 'id', at.key) : null;
    const po = type.target_table === 'po_headers' ? await one('po_headers', 'id,company_entity_id,po_name,expected_arrival_date', 'po_name', at.key) : null;
    if (closed || open !== at) return;
    // The tile can be hours old. What it says differently is said here.
    const moved = receipt ? [] : changedSince(at.row, bill || po);
    if (moved.length) { const p = document.createElement('p'); p.className = 'tc-row-moved'; p.textContent = 'Changed since this board was read: ' + moved.join(' · '); acts.before(p); }
    const OFFER = {
      approve_payment_request: () => bill && approvable(bill) && ['Approve…', () => approve(ctx, bill)],
      set_bill_due_date: () => bill && !bill.completed && ['Due date…', () => dueDate(ctx, bill)],
      set_po_arrival: () => po && ['Arrival date…', () => arrival(ctx, po)],
      note_payment_request: () => bill && ['Add a note…', () => note(ctx, bill)],
      assign_bill: () => bill && ['Give to…', () => giveBill(ctx, bill)],
      create_silo_task: () => ['Create a task…', () => task(ctx)],
      receive_shipment: () => po && ['Receive…', () => receive(ctx, po)],
    };
    const offered = (type.row_actions || []).filter((a) => OFFER[a]).map((a) => OFFER[a]()).filter(Boolean);
    offered.forEach(([label, fn], i) => press(label, i === 0, fn));
    const want = at.action && OFFER[at.action] && (type.row_actions || []).includes(at.action) && OFFER[at.action]();
    at.action = '';
    if (want) { work.replaceChildren(); void want[1](); }
    // A step or an email is prepared and approved on SILO's own card.
    const steps = (type.row_actions || []).filter((a) => !OFFER[a]);
    if (steps.length) {
      at.steps = (fresh) => o.steps(rec, steps, () => finished(at), fresh);
      at.stepsNode = at.steps(!receipt); acts.append(at.stepsNode);
    }
  }

  async function one(tableName, columns, by, key) {
    let q = o.db.from(tableName).select(columns).eq('company_entity_id', o.companyId);
    q = by === 'id' && !UUID.test(key) ? null : q.eq(by, key).limit(2);
    const r = q && await q;
    return r && !r.error && r.data && r.data.length === 1 ? r.data[0] : null;
  }

  // Saved: the record and its tile are read again, and the receipt stays.
  async function finished(at, receipt) {
    if (closed || open !== at) return;
    await show(at, receipt);
    at.focus = true;
    o.refresh();
  }

  /** One small review: fields, one press, the refusal in the database's words. */
  function review(ctx, { title, facts, fields = [], effect, go, save, done }) {
    const card = reviewCard(document, { kind: o.types()[ctx.rec.type].label, title });
    if (facts) card.setChips(facts);
    if (effect) card.setEffect([effect]);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn bcn-btn--primary'; b.textContent = go;
    const rows = fields.map((f) => { const r = changeRow(document, { label: f.label, control: f.control, wide: f.wide }); if (f.was !== undefined) r.setWas(f.was); card.body.append(r.el); return r; });
    const sync = () => { rows.forEach((r) => r.mark()); b.disabled = !!busy || fields.some((f) => f.ready && !f.ready(f.control.value)); };
    let busy = false;
    fields.forEach((f) => { f.control.classList.add('bcn-field'); f.control.addEventListener('input', sync); f.control.addEventListener('change', sync); });
    b.addEventListener('click', async () => {
      if (busy || !o.isCurrent()) return;
      busy = true; sync(); card.working(true); card.clearOutcome();
      try {
        const line = await save();
        card.done(line || done);
        await ctx.done(card.el);
      } catch (e) { card.problem(String((e && e.message) || e)); }
      finally { busy = false; card.working(false); sync(); }
    });
    card.actions.append(b);
    ctx.work.replaceChildren(card.el);
    sync();
    card.el.scrollIntoView({ block: 'nearest' });
    (fields[0] ? fields[0].control : b).focus({ preventScroll: true });
  }
  const field = (tag, value, more = {}) => Object.assign(document.createElement(tag), more, value === undefined ? {} : { value });
  const rpc = async (name, args) => {
    const r = await o.db.rpc(name, args);
    if (r.error) throw Error(r.error.message || 'That was not saved.');
    return r.data;
  };

  function approve(ctx, bill) {
    review(ctx, { title: 'Approve ' + (bill.vendor_name || 'this bill'),
      facts: [bill.amount_due == null ? 'No amount' : money(bill.amount_due), bill.invoice_number || 'No invoice number', bill.due_date ? 'Due ' + dayWords(bill.due_date) : 'No due date'],
      effect: 'Nothing is paid yet. An approval cannot be undone here.',
      go: 'Approve' + (bill.amount_due == null ? '' : ' ' + money(bill.amount_due)),
      save: async () => { await rpc('beacon_approve_payment_request', approveArgs(bill)); return (bill.vendor_name || 'The bill') + ' is approved for payment'; } });
  }
  function dueDate(ctx, bill, next) {
    const input = field('input', next || bill.due_date || '', { type: 'date' });
    review(ctx, { title: 'Change the due date', go: 'Set due date',
      fields: [{ label: 'Due', control: input, was: bill.due_date || '', ready: (v) => v !== (bill.due_date || '') }],
      save: async () => { await rpc('beacon_set_bill_due_date', { p_id: bill.id, p_reviewed_due: bill.due_date, p_due: input.value || null }); return input.value ? 'Due ' + dayWords(input.value) : 'No due date now'; } });
  }
  function arrival(ctx, po, next) {
    const input = field('input', next || po.expected_arrival_date || '', { type: 'date' });
    review(ctx, { title: 'Change the arrival date', go: 'Set arrival date',
      fields: [{ label: 'Arrives', control: input, was: po.expected_arrival_date || '', ready: (v) => !!v && v !== po.expected_arrival_date }],
      save: async () => { await saveReviewedArrival({ db: o.db, companyId: o.companyId, userId: o.userId, po, next: input.value, reviewed: true }); return po.po_name + ' now arrives ' + dayWords(input.value); } });
  }
  // The delivery's own review: its lines, and the units that arrived.
  function receive(ctx, po) {
    const root = o.native(ctx.work, { id: 'shipment_receive', values: { poName: po.po_name } });
    if (!root) return;
    const watch = new MutationObserver(() => {
      const card = ctx.work.querySelector('[data-review-state="done"]');
      if (card) { watch.disconnect(); void ctx.done(card); }
    });
    watch.observe(ctx.work, { attributes: true, subtree: true, attributeFilter: ['data-review-state'] });
  }
  function note(ctx, bill) {
    const input = field('textarea', '', { rows: 2, maxLength: 5000 });
    review(ctx, { title: 'Add a note', go: 'Save note', fields: [{ label: 'Note', control: input, wide: true, ready: (v) => !!v.trim() }],
      save: async () => {
        await allowed('note_payment_request');
        const r = await o.db.from('payment_request_activity').insert({ company_entity_id: o.companyId, payment_request_id: bill.id, activity_type: 'note_added', message: input.value.trim(), created_by: o.userId });
        if (r.error) throw Error('The note was not saved. ' + r.error.message);
        return 'Note saved on ' + ctx.rec.name;
      } });
  }
  async function allowed(capability) {
    if (await rpc('silo_operation_on_for_me', { p_capability: capability }) !== true) throw Error('This is turned off for you in this workspace.');
  }
  async function team() {
    people ||= (async () => {
      const m = await o.db.from('entity_memberships').select('user_id').eq('entity_id', o.companyId);
      if (m.error) throw Error('The people here could not be read.');
      const p = await o.db.from('profiles').select('id,name,email,is_active').in('id', (m.data || []).map((x) => x.user_id));
      if (p.error) throw Error('The people here could not be read.');
      return (p.data || []).filter((x) => x.is_active !== false).map((x) => ({ id: x.id, name: x.name || x.email })).sort((a, b) => a.name.localeCompare(b.name));
    })().catch((e) => { people = null; throw e; });
    return people;
  }
  async function personPicker(ctx, current, none) {
    let list;
    try { list = await team(); } catch (e) { ctx.work.textContent = e.message; return null; }
    const s = field('select');
    if (none) s.append(new Option(none, ''));
    list.forEach((p) => s.append(new Option(p.id === o.userId ? p.name + ' (you)' : p.name, p.id)));
    s.value = current || (none ? '' : o.userId);
    return s;
  }
  async function giveBill(ctx, bill) {
    const s = await personPicker(ctx, bill.assigned_to, 'Nobody');
    if (!s) return;
    review(ctx, { title: 'Give this bill to someone', go: 'Give it to them', fields: [{ label: 'Who', control: s, ready: (v) => v !== (bill.assigned_to || '') }],
      save: async () => { await rpc('beacon_assign_bill', { p_id: bill.id, p_reviewed_to: bill.assigned_to, p_to: s.value || null }); return s.value ? 'With ' + s.selectedOptions[0].text : 'With nobody now'; } });
  }
  async function task(ctx) {
    const s = await personPicker(ctx, o.userId);
    if (!s) return;
    const title = field('input', 'Look into ' + ctx.rec.name, { maxLength: 200 });
    const due = field('input', '', { type: 'date' });
    review(ctx, { title: 'Create a task', go: 'Create task',
      fields: [{ label: 'Task', control: title, wide: true, ready: (v) => !!v.trim() }, { label: 'For', control: s }, { label: 'Due', control: due }],
      save: async () => {
        await allowed('create_silo_task');
        const r = await o.db.from('launch_tasks').insert({ company_entity_id: o.companyId, task_title: title.value.trim(), status: 'open', assigned_to_user_id: s.value,
          due_date: due.value || null, notes: o.types()[ctx.rec.type].label + ': ' + ctx.rec.name, created_by: o.userId });
        if (r.error) throw Error('The task was not created. ' + r.error.message);
        return 'Task created for ' + s.selectedOptions[0].text;
      } });
  }

  return {
    table, close,
    /** A step or email on the open record moved on its own card. */
    repaint() {
      const was = open && open.stepsNode;
      if (!was || !was.isConnected) return;
      const now = open.steps(false);
      if (now.textContent === was.textContent) return;
      const held = was.contains(document.activeElement);
      was.replaceWith(now); open.stepsNode = now;
      if (held) (now.querySelector('button') || open.node).focus();
    },
    /** What a record is was just read (again): look at the drawn tables. */
    again() { for (const a of [...seen.values()]) if (o.root.contains(a[2])) void table(...a); },
    destroy() { closed = true; open = null; clearTimeout(timer); strip.remove(); },
  };
}

if (typeof window !== 'undefined') window.SiloBoardWork = Object.freeze({ createWork, recordColumns });
