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
import { takesRecord } from './beacon-work-review.mjs?v=facts';
import { findReplies } from './board-replies.mjs';
import { billFile, billFacts } from './bill-paper.mjs';

const MOST = 200;      // rows of one tile looked up
const BATCH = 100;     // keys one query is handed
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const LABEL = { amount_due: 'amount', due_date: 'due date', workflow_status: 'status', expected_arrival_date: 'arrival date' };
const NEED = { approve_payment_request: 'Approve…', set_bill_due_date: 'Set due date…', set_po_arrival: 'Set arrival date…' };
// What a person can do about something SILO is waiting on, by what it is.
const AGAIN = { reply: 'Ask again…', answer: 'Ask again…', paid: 'Create a task…', given: 'Take it back…' };
const ME = '@me';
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

/** o = { root, say(words, tone, ms), board() -> { refresh(), redraw(id), whatIf(fn), view(id, patch), filters(), filter(key, value) }, types(), run(sql), fill(sql), keys(list, cap), db, companyId, userId, isCurrent(),
 *        app(source) -> a read through one of this person's own connections, next(type) -> the watcher that brings the next ones, startNext(offer),
 *        card(type, key, row), steps(rec, actions, done, fresh), stories(), native(host, skill) } */
export function createWork(o) {
  const cards = new Map();     // 'type|key' -> card row, or null when nothing answers
  const aliases = new Map();   // 'type|label' -> key, or null
  const seen = new Map();      // widget id -> the arguments its table was last drawn with
  let open = null;             // { widget, type, key, node, row }
  const held = new Map();      // widget id -> the records its rows name: [{ type, key, row }]
  let closed = false, people = null, forWhom = '';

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
  async function table(widget, rows, body, meta, semantics) {
    seen.set(widget.id, [widget, rows, body, meta, semantics]);
    const holds = [];
    const types = o.types();
    const trs = [...body.querySelectorAll('tbody tr[data-row]')].slice(0, MOST);
    if (open && open.widget === widget.id) place(body);
    if (!rows.length) { held.set(widget.id, []); soon(); return; }
    const shows = (tr, col) => [...tr.children].find((c) => c.dataset.col === col);
    const drawn = (col) => (trs[0] && shows(trs[0], col) ? 1 : 0);
    // A key the tile hides (a bill's id) says what the whole row is, so it
    // gets the row's first words before a column that names something else.
    const marks = recordColumns(Object.keys(rows[0] || {}), meta, types)
      .sort((a, b) => drawn(a.col) - drawn(b.col));
    // A build's own grid names its rows; where each sits is beside that.
    const rowOf = (tr) => rows[Number(tr.dataset.at ?? tr.dataset.row)];
    const named = trs.map((tr) => ({ tr, row: rowOf(tr) })).filter((x) => x.row);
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
    void tidy(named);
    timeline(widget, body, marks.find((m) => (types[m.type].date_columns || []).some((c) => c in rows[0])), semantics || {}, rowOf);
    if (open && open.widget === widget.id) place(body);
    held.set(widget.id, holds);
    soon();
  }

  /** A list can carry its own buttons on every line. Where the line opens as a
   *  record that offers the same thing, once is enough. */
  async function tidy(named) {
    const twice = named.flatMap(({ tr }) => [...tr.querySelectorAll('[data-row-action]')].map((b) => ({ b, type: tr.querySelector('.tc-row-open')?.dataset.recordType })))
      .filter((x) => x.type);
    if (!twice.length) return;
    await catalog();
    for (const { b, type } of twice) if (offers(type, b.dataset.rowAction)) b.remove();
  }

  /** Put the open record back under its row, or first when the row is gone. */
  function place(body) {
    const b = [...body.querySelectorAll('.tc-row-open')].find((x) => x.dataset.recordType === open.type && x.dataset.recordKey === open.key);
    const tbody = body.querySelector('tbody');
    // Its row was the last one: the record and its receipt stay, above the tile's words.
    if (!tbody) { if (!body.contains(open.node)) body.prepend(open.node); return; }
    if (!open.tr) {
      open.tr = document.createElement('tr'); open.tr.className = 'tc-row-work';
      const td = document.createElement('td'); td.className = 'tc-row-cell'; open.tr.append(td);
    }
    if (open.node.parentNode !== open.tr.firstChild) open.tr.firstChild.append(open.node);
    open.tr.firstChild.colSpan = body.querySelectorAll('thead th').length || 1;
    if (b) { b.setAttribute('aria-expanded', 'true'); b.closest('tr').after(open.tr); } else tbody.prepend(open.tr);
    if (b && open.focus) { open.focus = false; b.focus({ preventScroll: true }); }
  }
  // The tile's own body: full screen lifts the tile out of the board.
  const bodyOf = (id) => seen.get(id)?.[2];

  function close(back) {
    if (!open) return;
    const { widget, type, key, tr, node, paper } = open;
    open = null; here(); if (paper) paper.dispose();
    if (tr) tr.remove();
    node.remove();
    const b = [...(bodyOf(widget)?.querySelectorAll('.tc-row-open') || [])].find((x) => x.dataset.recordType === type && x.dataset.recordKey === key);
    if (b) { b.setAttribute('aria-expanded', 'false'); if (back) b.focus(); }
  }

  /* -------------------------------------------- what needs you on this board */

  // Read again whenever a tile is, over the records the board holds: what each
  // type's needs_query answers, then what Today found about any of them.
  const strip = document.createElement('section');
  strip.className = 'bcn-card tc-onyou'; strip.setAttribute('data-board-needs', '');
  const asideKey = 'silo.board.aside.' + o.companyId + '.' + o.userId;
  const aside = () => { try { return JSON.parse(localStorage.getItem(asideKey) || '[]'); } catch { return []; } };
  let timer = 0, turn = 0, all = false, allWaits = false, needs = [], waits = [], finishedNow = [], unread = false;
  function soon() { clearTimeout(timer); timer = setTimeout(() => void speak(), 250); }
  async function speak() {
    const mine = ++turn, types = o.types(), where = new Map();
    for (const [widget, list] of held) for (const h of list) if (!where.has(h.type + '|' + h.key)) where.set(h.type + '|' + h.key, { ...h, widget });
    const found = [], waiting = [], done = [];
    const ask = async (type, query, take) => {
      const keys = [...where.values()].filter((h) => h.type === type).map((h) => h.key);
      for (let i = 0; query && i < keys.length; i += BATCH) {
        for (const r of await o.run(o.fill(query).split('{{keys}}').join(o.keys(keys.slice(i, i + BATCH), BATCH)))) {
          const at = where.get(type + '|' + r.key);
          if (at) take({ at, headline: text(r.headline), detail: text(r.detail), action: text(r.action), rank: Number(r.rank) || 9 }, r);
        }
      }
    };
    try {
      for (const [type, t] of Object.entries(types)) {
        await ask(type, t.needs_query, (n) => found.push(n));
      }
    } catch { /* not read is not "nothing": the last answer stays */ return; }
    // What is waited on is beside it: unread, it never hides what needs a person,
    // and says that it was not read.
    let missed = false;
    for (const [type, t] of Object.entries(types)) {
      try { await ask(type, t.waiting_query, (n, r) => (r.kind === 'done' ? done : waiting).push({ ...n, kind: text(r.kind), overdue: r.overdue === true, since: text(r.since), reply: r.reply })); } catch (e) { missed = true; console.warn('What is waited on could not be read.', type, e); }
    }
    if (waiting.some((w) => w.action && !does(w.at.type, w.action))) await catalog();
    if (closed || mine !== turn) return;
    found.sort((a, b) => a.rank - b.rank);
    const follow = [];
    for (const w of waiting) {
      const about = found.filter((n) => n.at === w.at);
      if (w.kind === 'given') {
        // Handed over: out of this person's list until it has sat too long, and
        // gone altogether once the record needs nobody.
        if (!about.length) continue;
        if (w.overdue) { about[0].detail = [about[0].detail, w.headline].filter(Boolean).join(' · '); continue; }
        for (const n of about) found.splice(found.indexOf(n), 1);
        follow.push({ ...w, detail: about[0].headline + ' ' + w.detail });
      } else if (w.overdue && !about.length) found.push({ ...w, back: true });
      else follow.push(w);
    }
    for (const s of o.stories()) {
      const at = s.records.map((r) => where.get(r.type + '|' + r.key)).find(Boolean);
      if (at && s.headline) found.push({ at, headline: s.headline, detail: s.detail, action: '' });
    }
    needs = found; waits = follow; finishedNow = done.slice(0, 4); unread = missed; paint(); markTiles();
    // An answer in the person's own mailbox arrives after the board is drawn.
    const asked = waiting.filter((w) => w.reply);
    if (!asked.length || !o.app) return;
    const got = await findReplies({ ...o, names: orderNames }, asked.map((w) => ({ id: w.at.type + '|' + w.at.key, since: w.since, ...w.reply })));
    if (closed || mine !== turn || !got.size) return;
    for (const w of asked) {
      const r = got.get(w.at.type + '|' + w.at.key); if (!r) continue;
      waits = waits.filter((x) => x.at !== w.at);
      // The answer stands for what it answers: the same record, the same step.
      needs = needs.filter((x) => !(x.at === w.at && (x.back || x.action === text(w.reply.action))));
      const name = (cards.get(w.at.type + '|' + w.at.key) || {}).name || w.at.key;
      needs.unshift({ at: w.at, headline: text(w.reply.who) + ' replied' + (r.date ? '. ' + name + ' arrives ' + dayWords(r.date) + '.' : ' about ' + name + '.'), detail: r.words, action: text(w.reply.action), hint: r });
    }
    paint();
  }
  async function orderNames() {
    const r = await o.db.from('po_headers').select('po_name').eq('company_entity_id', o.companyId).order('updated_at', { ascending: false }).limit(1000);
    if (r.error) throw Error(r.error.message);
    return (r.data || []).map((x) => text(x.po_name)).filter(Boolean);
  }
  const does = (type, action) => (o.types()[type].row_actions || []).includes(action);
  const again = (w) => (does(w.at.type, w.action) ? AGAIN[w.kind] : (moreFor(w.at.type).find((c) => c.capability === w.action) || {}).label) || 'Open';
  function paint() {
    const put = aside(), list = needs.filter((n) => !put.includes(n.at.key + '|' + n.headline)), hid = needs.length - list.length;
    if (!list.length && !waits.length && !finishedNow.length && !unread) { strip.remove(); return; }
    const make = (tag, cls, words) => { const n = document.createElement(tag); if (cls) n.className = cls; if (words) n.textContent = words; return n; };
    const press = (label, primary, fn) => { const b = make('button', 'bcn-btn' + (primary ? ' bcn-btn--primary' : ' bcn-btn--ghost'), label); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const keep = (list) => { try { localStorage.setItem(asideKey, JSON.stringify(list.slice(-200))); } catch { /* private window */ } paint(); };
    const line = (n, ...acts) => { const li = make('li'), words = make('div', 'tc-onyou-words'), box = make('div', 'tc-onyou-acts');
      // The amount its own words carry, set where amounts line up.
      const parts = text(n.detail).split(' · '), at = parts.findIndex((p) => /^-?\$[\d,]+(\.\d\d)?$/.test(p)), sum = at >= 0 ? parts.splice(at, 1)[0] : '';
      words.append(make('b', '', n.headline)); if (parts.join('')) words.append(make('span', '', parts.join(' · '))); box.append(...acts);
      const col = ((o.types()[n.at.type] || {}).date_columns || []).find((c) => n.at.row && c in n.at.row);
      const day = col && window.SiloCanvasPictures && window.SiloCanvasPictures.square(text(n.at.row[col]).slice(0, 10), today);
      if (day) li.append(day);
      li.append(words); if (sum) li.append(make('span', 'tc-onyou-sum', sum)); if (acts.length) li.append(box);
      li.dataset.key = n.at.type + '|' + n.at.key; return li; };
    const group = (title, name, lines, count) => { const ul = make('ul', 'tc-onyou-list'); ul.dataset.group = name; ul.append(...lines);
      const h = make('h2', 'tc-onyou-title', title); if (name !== 'done') h.append(make('span', 'bcn-num', String(count))); return [h, ul]; };
    strip.replaceChildren();
    if (list.length) {
      strip.append(...group('Needs you', 'needs', (all ? list : list.slice(0, 3)).map((n) => {
        const give = ['assign_bill', 'assign_po', 'create_silo_task'].find((a) => does(n.at.type, a));
        return line(n, press((n.back && again(n)) || (n.hint && n.hint.date && 'Update the date…') || (may(n.action) && NEED[n.action]) || 'Open', true, () => openOn(n.at, n.action, '', n.hint)),
          ...(give && n.action && give !== n.action ? [press('Give to…', false, () => openOn(n.at, give))] : []),
          press('Not now', false, () => keep([...aside(), n.at.key + '|' + n.headline])));
      }), list.length));
      if (list.length > 3) { const b = press(all ? 'Show fewer' : (list.length - 3) + ' more', false, () => { all = !all; paint(); }); b.classList.add('tc-onyou-more'); strip.append(b); }
    }
    if (waits.length) strip.append(...group('SILO is following up', 'waits', (allWaits ? waits : waits.slice(0, 6)).map((w) =>
      line(w, press(again(w), false, () => openOn(w.at, w.action, w.kind === 'given' ? ME : '')))), waits.length));
    if (waits.length > 6) { const b = press(allWaits ? 'Show fewer' : (waits.length - 6) + ' more', false, () => { allWaits = !allWaits; paint(); }); b.classList.add('tc-onyou-more'); strip.append(b); }
    if (unread) strip.append(make('p', 'tc-onyou-unread', 'Some of what SILO is following up could not be read.'));
    if (finishedNow.length) strip.append(...group('Done since yesterday', 'done', finishedNow.map((d) => line(d))));
    if (hid) { const b = press('Show ' + hid + ' set aside', false, () => { const gone = needs.map((n) => n.at.key + '|' + n.headline); keep(aside().filter((k) => !gone.includes(k))); }); b.classList.add('tc-onyou-more'); strip.append(b); }
    const before = o.root.querySelector('#canvas') || o.root.firstElementChild;
    if (before && before !== strip && strip.nextElementSibling !== before) before.before(strip);
    here();
  }
  /** The line whose record is open below says so. */
  function here() {
    let said = false;
    for (const li of strip.querySelectorAll('[data-group="needs"] > li')) {
      const b = li.querySelector('.bcn-btn--primary'), on = !said && !!open && open.widget !== null && li.dataset.key === open.type + '|' + open.key;
      b.dataset.says ||= b.textContent; b.textContent = on ? 'Reviewing below' : b.dataset.says; said ||= on;
    }
  }
  /** Open a record in its row, on one of its reviews. */
  function openOn(at, action, person, hint) {
    forWhom = person || '';
    if (!open || open.type !== at.type || open.key !== at.key) { if (open) close(false); toggle(at.widget, at.type, at.key, at.row, action, hint); }
    else { open.action = action; open.hint = hint; void show(open); }
  }

  function toggle(widget, type, key, row, action, hint) {
    const same = open && open.widget === widget && open.type === type && open.key === key;
    close(same);
    if (same) return;
    const node = document.createElement('div'); node.className = 'tc-row-detail';
    open = { widget, type, key, node, row, action, hint }; here();
    node.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } });
    place(bodyOf(widget));
    void show(open).then(() => node.scrollIntoView({ block: 'nearest' }));
  }

  /** One record outside a table: a story or a finding that names it. With an
   *  action, only that action's review is drawn, filled from `hint`; `guard`
   *  is asked again at the press, and `done(words, who, record)` hears what was
   *  saved. False when the record could not be read or cannot take the action. */
  async function openIn(host, rec, action, { hint, guard, done } = {}) {
    if (open) close(false);
    const node = document.createElement('div'); node.className = 'tc-row-detail';
    const at = open = { widget: null, type: rec.type, key: rec.key, node, row: null, hint, guard, told: done };
    host.replaceChildren(node);
    if (!action) { await show(at); return open === at && cards.get(at.type + '|' + at.key) != null; }
    at.solo = true;
    const work = document.createElement('div'); work.className = 'tc-row-review'; node.append(work);
    const T = o.types()[at.type];
    if (T) { cards.delete(at.type + '|' + at.key); await readCards(at.type, [at.key]); }
    const { bill, po } = await target(at);
    if (closed || open !== at) return true;
    const name = (cards.get(at.type + '|' + at.key) || {}).name || rec.label || rec.key;
    const offer = own({ rec: { type: at.type, key: at.key, name }, at, work }, bill, po)[action];
    const run = offer && offer();
    if (!run) { close(false); return false; }
    await run[1]();
    return true;
  }
  const target = async (at) => {
    const T = o.types()[at.type] || {};
    return { bill: at.type === 'bill' ? await one('payment_requests', 'id,invoice_number,vendor_name,amount_due,due_date,workflow_status,completed,assigned_to,internal_po_number,file_name,file_path,file_url', 'id', at.key) : null,
      po: T.target_table === 'po_headers' ? await one('po_headers', '*', 'po_name', at.key) : null };
  };
  // A build set to "no money actions" offers none on its records either.
  const may = (a) => !a || !(o.refuses && o.refuses(a));
  const own = (ctx, bill, po) => offered({
    approve_payment_request: () => bill && approvable(bill) && ['Approve…', () => approve(ctx, bill)],
    set_bill_due_date: () => bill && !bill.completed && ['Due date…', () => changeDate(ctx, bill, 'set_bill_due_date')],
    set_po_arrival: () => po && ['Arrival date…', () => changeDate(ctx, po, 'set_po_arrival')],
    note_payment_request: () => bill && ['Add a note…', () => note(ctx, bill)],
    assign_bill: () => bill && ['Give to…', () => give(ctx, bill, 'beacon_assign_bill')],
    assign_po: () => po && ['Give to…', () => give(ctx, po, 'beacon_assign_po')],
    create_silo_task: () => [o.handoffs && o.handoffs() ? 'Hand to a teammate…' : 'Create a task…', () => (o.handoffs && o.handoffs() ? hand(ctx) : task(ctx, bill))],
    receive_shipment: () => po && ['Receive…', () => receive(ctx, po)],
  }, ctx);
  // `doing` is what its form was opened for, asked about again at the press.
  const offered = (list, ctx) => Object.fromEntries(Object.entries(list).map(([k, f]) => [k, () => { const x = may(k) && f(); return x && [x[0], () => { ctx.doing = k; return x[1](); }]; }]));
  const stillMay = (skill) => { if (!may(skill)) throw Error('This build has no money actions.'); };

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
    const ctx = { rec, at, work, done: (r) => finished(at, r) };
    const { bill, po } = await target(at);
    const on = (bill || po || {}).assigned_to, who = on && (await team().catch(() => [])).find((p) => p.id === on);
    if (closed || open !== at) return;
    // The tile can be hours old. What it says differently is said here.
    const moved = receipt ? [] : changedSince(was.get(at.row) || at.row, bill || po);
    if (moved.length) { const p = document.createElement('p'); p.className = 'tc-row-moved'; p.textContent = 'Changed since this board was read: ' + moved.join(' · '); acts.before(p); }
    if (who) { const p = document.createElement('p'); p.className = 'tc-row-with'; p.textContent = 'With ' + (who.id === o.userId ? 'you' : who.name); acts.before(p); }
    void openTasks(at, bill, acts);
    if (bill) lay(at, bill, acts, work);
    const OFFER = own(ctx, bill, po);
    const mine = (type.row_actions || []).filter(may);
    // A step or an email is prepared and approved on SILO's own card, which
    // keeps its place here; its first press is in the list with the others.
    const steps = mine.filter((a) => !OFFER[a]);
    if (steps.length) {
      at.steps = (fresh) => o.steps(rec, steps, () => finished(at), fresh);
      at.stepsNode = at.steps(!receipt);
    }
    const stepOf = (a) => at.stepsNode && at.stepsNode.querySelector('[data-step="' + CSS.escape(a) + '"]');
    // One button: what this record is waiting for, or the usual first thing.
    // The rest is one press away.
    const due = [...needs, ...waits.filter((w) => w.kind === 'paid')].filter((n) => n.at.type === at.type && n.at.key === at.key && n.action).map((n) => n.action);
    const can = []; let main = null, pressed = false;
    const rest = document.createElement('div'); rest.className = 'tc-row-rest';
    const flip = document.createElement('button'); flip.type = 'button'; flip.className = 'bcn-btn'; flip.textContent = 'More'; flip.dataset.more = '';
    const menu = (on) => { rest.hidden = !on; flip.setAttribute('aria-expanded', String(on)); };
    flip.addEventListener('click', () => { menu(rest.hidden); if (!rest.hidden) rest.firstElementChild.focus({ preventScroll: true }); });
    menu(false);
    acts.after(rest);
    if (at.stepsNode) acts.append(at.stepsNode);
    const go = (c) => { pressed = true; menu(false); if (work.contains(flip)) acts.append(flip); work.replaceChildren(); void c.run(); };
    const press = (c, cls) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn ' + cls; b.textContent = c.label;
      b.addEventListener('click', () => go(c));
      return b;
    };
    const put = (list, all) => {
      for (const c of list) { c.node = press(c, 'bcn-btn--ghost'); can.push(c); rest.append(c.node); }
      // What it waits for may be an action still being read: then nothing
      // leads yet, so the button never changes under a hand.
      const next = due.map((a) => can.find((c) => c.action === a)).find(Boolean);
      if (!main && (next || all || !due.length)) {
        main = next || can[0];
        if (main) { main.node.remove(); acts.prepend(press(main, 'bcn-btn--primary')); }
      }
      if (!rest.childElementCount) flip.remove();
      else if (!flip.isConnected) acts.insertBefore(flip, at.stepsNode || null);
      // Asked for by name: its review opens, and nothing goes until the press.
      const want = !pressed && at.action && can.find((c) => c.action === at.action);
      if (want || all) at.action = '';
      if (want) go(want);
    };
    put(mine.map((a) => {
      const [label, run] = (OFFER[a] ? OFFER[a]() : stepOf(a) && [stepOf(a).textContent, () => { const b = stepOf(a); if (b) b.click(); }]) || [];
      return label && { action: a, label, run };
    }).filter(Boolean), false);
    // The record's own actions never wait for the catalog.
    await catalog();
    if (closed || open !== at || !acts.isConnected) return;
    put(moreFor(at.type).sort((a, b) => a.label.localeCompare(b.label))
      .map((c) => ({ action: c.capability, label: c.label, run: () => fromCatalog(ctx, type, bill || po, c) })), true);
  }

  /** A bill is its invoice, what it is for, and what is asked, side by side. */
  function lay(at, bill, acts, work) {
    // Read with the bill, every time: the file may have been replaced since.
    if (at.paper) at.paper.dispose();
    at.paper = billFile(o, bill);
    const box = document.createElement('div'); box.className = 'tc-bill'; box.classList.toggle('tc-bill--open', approvable(bill));
    const ask = document.createElement('div'); ask.className = 'tc-bill-ask';
    const label = document.createElement('p'), sum = document.createElement('strong');
    label.textContent = approvable(bill) ? 'You approve' : bill.completed ? 'Paid' : text(bill.workflow_status).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
    sum.textContent = bill.amount_due == null ? 'No amount' : money(bill.amount_due); sum.classList.toggle('is-long', sum.textContent.length > 10);
    ask.append(label, sum);
    const facts = billFacts(o, bill, today);
    for (const n of at.node.querySelectorAll(':scope > .tc-row-moved, :scope > .tc-row-with')) facts.append(n);
    at.node.querySelector(':scope > .tc-rec')?.remove();
    ask.append(work, acts); box.append(at.paper.el, facts, ask); at.node.append(box);
  }

  /* Everything else this person can do to the record. Which actions exist, who
   * may use them and what each asks for is SILO's one catalog; an action takes
   * a row here because its own form asks for a record of that table. A new one
   * needs nothing in this file. */
  let ops = null, known = [];
  function catalog() {
    ops ||= Promise.all([o.db.rpc('silo_operation_catalog', { p_surface: 'canvas' }),
      o.db.from('silo_action_capabilities').select('capability,label,inputs,service_kind,service_ref').eq('catalog_state', 'canvas')])
      .then(([may, rows]) => {
        if (may.error || rows.error || !Array.isArray(may.data)) throw Error('unread');
        const can = new Set(may.data.filter((r) => r.runnable === true).map((r) => r.capability));
        known = (rows.data || []).filter((r) => can.has(r.capability));
      }).catch(() => { ops = null; });
    return ops;
  }
  const moreFor = (type) => { const T = o.types()[type]; return known.filter((c) => may(c.capability) && !(T.row_actions || []).includes(c.capability) && takesRecord(c, T.target_table)); };
  const offers = (type, action) => (o.types()[type].row_actions || []).includes(action) || moreFor(type).some((c) => c.capability === action);
  async function fromCatalog(ctx, type, record, c) {
    const by = takesRecord(c, type.target_table).find_by;
    const row = record || (UUID.test(ctx.rec.key) ? { id: ctx.rec.key } : by && await one(type.target_table, 'id', by, ctx.rec.key));
    if (closed || open !== ctx.at) return;
    // A name two records share is not one of them: the form asks which.
    settle(ctx, o.native(ctx.work, { id: 'record_work', values: { capability: c.capability, ...(row ? {} : { name: ctx.rec.name.slice(0, 150) }) } },
      row && { table: type.target_table, id: row.id, name: ctx.rec.name }));
  }
  /** One of SILO's own reviews, opened in the row: once done, the row is read again. */
  function settle(ctx, root) {
    if (!root) return;
    const watch = new MutationObserver(() => {
      const card = ctx.work.querySelector('[data-review-state="done"]');
      if (card) { watch.disconnect(); void ctx.done(card); }
    });
    watch.observe(ctx.work, { attributes: true, subtree: true, attributeFilter: ['data-review-state'] });
  }

  async function one(tableName, columns, by, key) {
    let q = o.db.from(tableName).select(columns).eq('company_entity_id', o.companyId);
    q = by === 'id' && !UUID.test(key) ? null : q.eq(by, key).limit(2);
    const r = q && await q;
    return r && !r.error && r.data && r.data.length === 1 ? r.data[0] : null;
  }

  // Saved: the record and its tile are read again, and the receipt stays.
  async function finished(at, receipt) {
    if (closed || open !== at || at.solo) return;
    await show(at, receipt);
    if (at.told) at.told();
    at.focus = true;
    o.board().refresh();
  }

  // A saved record is drawn again: what follows from its receipt goes there.
  const workOf = (ctx) => ctx.at.node.querySelector('.tc-row-review') || ctx.work;
  /** One small review: fields, one press, the refusal in the database's words. */
  function review(ctx, { title, facts, fields = [], effect, go, save, undo, extra, next, quote, big }) {
    const card = reviewCard(document, { kind: labelOf(ctx.rec.type), title }), doing = ctx.doing;
    if (big) card.el.classList.add('tc-review--approve');
    if (facts) card.setChips(facts);
    if (effect) card.setEffect([effect]);
    if (quote && quote.words) {
      card.setNote('“' + quote.words + '”');
      if (quote.url) card.note.append(' ', Object.assign(document.createElement('a'), { href: quote.url, target: '_blank', rel: 'noopener', textContent: 'Open the email' }));
    }
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn bcn-btn--primary'; b.textContent = go;
    const rows = fields.map((f) => { const r = changeRow(document, { label: f.label, control: f.control, wide: f.wide }); if (f.was !== undefined) r.setWas(f.was); card.body.append(r.el); return r; });
    const sync = () => { rows.forEach((r) => r.mark()); b.disabled = !!busy || fields.some((f) => f.ready && !f.ready(f.control.value)); };
    let busy = false;
    fields.forEach((f) => { f.control.classList.add('bcn-field'); f.control.addEventListener('input', sync); f.control.addEventListener('change', sync); });
    b.addEventListener('click', async () => {
      if (busy || !o.isCurrent()) return;
      busy = true; sync(); card.working(true); card.clearOutcome();
      try {
        // The finding this came from may have moved while the form was open.
        if (ctx.at.guard) await ctx.at.guard();
        stillMay(doing);
        const line = await save();
        if (ctx.at.solo) { await ctx.at.told(line, ctx.at.who || ''); return; }
        card.done(line, [undo && undoButton(ctx, undo), next && nextButton(ctx)]);
        await ctx.done(card.el);
      } catch (e) { card.problem(String((e && e.message) || e)); }
      finally { busy = false; card.working(false); sync(); }
    });
    if (extra && !ctx.at.solo) card.actions.append(extra);
    card.actions.append(b);
    // Beside the press, not above it: everything else that can be done.
    const more = big && ctx.at.node.querySelector('.tc-bill-ask [data-more]'); if (more) card.actions.append(more);
    workOf(ctx).replaceChildren(card.el);
    sync();
    card.el.scrollIntoView({ block: 'nearest' });
    (fields[0] ? fields[0].control : b).focus({ preventScroll: true });
  }
  /** After the work: the watcher that brings the next ones like it. */
  function nextButton(ctx) {
    const offer = o.next && o.next(ctx.rec.type); if (!offer) return null;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn'; b.textContent = 'Get the next ones ready for me';
    b.addEventListener('click', () => review(ctx, { title: 'Get the next ones ready for me', facts: [offer.cadence], effect: offer.rule, go: 'Start',
      save: async () => { await o.startNext(offer); return 'SILO is watching for the next ones'; } }));
    return b;
  }
  /** Puts back what was there, as its own reviewed change. */
  function undoButton(ctx, undo) {
    const doing = ctx.doing;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn'; b.textContent = 'Undo';
    b.addEventListener('click', async () => {
      b.disabled = true;
      const card = reviewCard(document, {});
      try { stillMay(doing); card.done(await undo()); await ctx.done(card.el); }
      catch (e) { card.problem(String((e && e.message) || e)); workOf(ctx).replaceChildren(card.el); }
    });
    return b;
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
      next: true, big: true, go: 'Approve' + (bill.amount_due == null ? '' : ' ' + money(bill.amount_due)),
      save: async () => { await rpc('beacon_approve_payment_request', approveArgs(bill)); return (bill.vendor_name || 'The bill') + ' is approved for payment'; } });
  }
  // A record's one movable date: how it is read, and how it is saved.
  const DATES = {
    set_bill_due_date: { title: 'Change the due date', label: 'Due', go: 'Set due date', clear: true, col: 'due_date', word: 'due',
      read: (key) => one('payment_requests', 'id,due_date', 'id', key),
      save: (r, to) => rpc('beacon_set_bill_due_date', { p_id: r.id, p_reviewed_due: r.due_date, p_due: to }) },
    set_po_arrival: { title: 'Change the arrival date', label: 'Arrives', go: 'Set arrival date', clear: false, col: 'expected_arrival_date', word: 'arrives',
      read: (key) => one('po_headers', 'id,company_entity_id,po_name,expected_arrival_date', 'po_name', key),
      save: (r, to) => saveReviewedArrival({ db: o.db, companyId: o.companyId, userId: o.userId, po: r, next: to, reviewed: true }) },
  };
  function changeDate(ctx, record, action) {
    const D = DATES[action], from = record[D.col], hint = ctx.at.hint; ctx.at.hint = null;
    // A date tried on this board is the one this form opens on.
    const k = ctx.rec.type + '|' + ctx.rec.key, pushed = tried.get(k);
    const input = field('input', (hint && hint.date) || (pushed && pushed.to) || from || '', { type: 'date' });
    const say = (to) => ctx.rec.name + (to ? ' ' + (D.word === 'due' ? 'is due ' : 'arrives ') + dayWords(to) : ' has no ' + D.label.toLowerCase() + ' date');
    const attempt = document.createElement('button'); attempt.type = 'button'; attempt.className = 'bcn-btn'; attempt.textContent = 'Try it first';
    attempt.addEventListener('click', () => { if (!input.value || input.value === from) return; const at = ctx.at; close(false); stage(at.type, at.key, ctx.rec.name, from, input.value); });
    review(ctx, { title: D.title, go: D.go, extra: attempt, quote: hint, next: action === 'set_po_arrival',
      fields: [{ label: D.label, control: input, was: from || '', ready: (v) => v !== (from || '') && (D.clear || !!v) }],
      save: async () => { await D.save(record, input.value || null); if (tried.delete(k)) retry(); return say(input.value); },
      undo: from || D.clear ? async () => { await D.save({ ...record, [D.col]: input.value || null }, from); return say(from); } : null });
  }

  /* ------------------------------------------------ what if a date moved */

  // Dates tried, not saved: 'type|key' -> { type, key, name, from, to }. Every
  // tile whose rows ARE these records is drawn again with them; one whose SQL
  // did its own totals cannot follow, and says so.
  const tried = new Map(), follows = new Map(), was = new WeakMap();
  let drawnFor = new WeakMap();
  const bar = document.createElement('section'); bar.className = 'bcn-card tc-tried'; bar.setAttribute('data-what-if', ''); bar.setAttribute('aria-live', 'polite');
  function overlay(widget, rows, meta) {
    const kept = drawnFor.get(rows); if (kept) return kept;
    const cols = Object.keys(rows[0] || {}), types = o.types();
    let out = rows, mine = false;
    if (!/\bover\s*\(/i.test(widget.query_sql || '')) for (const m of recordColumns(cols, meta, types)) {
      const col = (types[m.type].date_columns || []).find((c) => cols.includes(c));
      if (!col) continue;
      mine = true;
      out = out.map((r) => {
        const key = m.alias ? aliases.get(m.type + '|' + text(r[m.col])) : text(r[m.col]);
        const t = tried.get(m.type + '|' + key);
        if (!t) return r;
        const next = { ...r, [col]: t.to }; was.set(next, was.get(r) || r); return next;
      });
    }
    follows.set(widget.id, mine);
    drawnFor.set(rows, out); drawnFor.set(out, out);
    return out;
  }
  function stage(type, key, name, from, to) {
    if (!may(o.types()[type].date_action)) { o.say('This build has no money actions.', 'neg', 6000); retry(); return; }
    const k = type + '|' + key, first = tried.get(k);
    const start = first ? first.from : (from || null);
    if (to === start) tried.delete(k); else tried.set(k, { type, key, name, from: start, to });
    retry();
  }
  /** A date tried before the build was set to "no money actions". */
  const shutTried = () => { for (const [k, t] of [...tried]) if (!may(o.types()[t.type].date_action)) tried.delete(k); };
  function retry() {
    drawnFor = new WeakMap(); follows.clear();
    o.board().whatIf(tried.size ? overlay : null);
    paintTried();
  }
  function markTiles() {
    for (const tile of o.root.querySelectorAll('.dw')) {
      const pill = tile.querySelector('.tc-notin'), out = tried.size > 0 && follows.get(tile.dataset.widgetId) === false;
      if (pill && !out) pill.remove();
      if (out && !pill) { const p = document.createElement('span'); p.className = 'bcn-pill tc-notin'; p.textContent = 'Not in this what-if'; (tile.querySelector('.dw-head-text') || tile).append(p); }
    }
  }
  function paintTried(receipt) {
    markTiles();
    if (!tried.size && !receipt) { bar.remove(); return; }
    bar.replaceChildren();
    const button = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn ' + cls; b.textContent = label; b.addEventListener('click', fn); return b; };
    if (receipt) bar.append(receipt);
    if (tried.size) {
      const words = document.createElement('div'); words.className = 'tc-tried-words';
      const b = document.createElement('b'); b.textContent = 'What if'; words.append(b);
      for (const t of tried.values()) { const s = document.createElement('span'); s.textContent = t.name + ' ' + (t.from ? dayWords(t.from) : 'no date') + ' → ' + dayWords(t.to); words.append(s); }
      const acts = document.createElement('div'); acts.className = 'tc-onyou-acts';
      acts.append(button(tried.size === 1 ? 'Save this date' : 'Save ' + tried.size + ' dates', 'bcn-btn--primary', () => void saveTried()),
        button('Drop it', 'bcn-btn--ghost', () => { tried.clear(); retry(); }));
      bar.append(words, acts);
    } else bar.append(button('Close', 'bcn-btn--ghost', () => bar.remove()));
    const before = strip.isConnected ? strip : o.root.querySelector('#canvas') || o.root.firstElementChild;
    if (before && before !== bar && !bar.isConnected) before.before(bar);
  }
  // Each record is read again first. Where it still says what this board said,
  // the press saves what the bar shows; where it moved, that is shown first.
  async function saveTried() {
    shutTried(); if (!tried.size) { retry(); return; }
    const card = reviewCard(document, { kind: 'What if', title: tried.size === 1 ? 'Save this date' : 'Save ' + tried.size + ' dates' });
    const lines = [];
    for (const t of tried.values()) lines.push({ t, D: DATES[o.types()[t.type].date_action], now: null });
    await Promise.all(lines.map(async (l) => { l.now = l.D && await l.D.read(l.t.key); }));
    if (closed) return;
    const ready = lines.filter((l) => l.now), same = ready.length === lines.length && lines.every((l) => (l.now[l.D.col] || null) === l.t.from);
    for (const l of lines) {
      const p = document.createElement('p'); p.className = 'tc-tried-line';
      p.textContent = l.now ? l.t.name + ': ' + dayWords(l.now[l.D.col]) + ' → ' + dayWords(l.t.to) : l.t.name + ' could not be read, so it is left as it is.';
      card.body.append(p);
    }
    const go = document.createElement('button'); go.type = 'button'; go.className = 'bcn-btn bcn-btn--primary';
    go.textContent = ready.length === 1 ? 'Save 1 date' : 'Save ' + ready.length + ' dates'; go.disabled = !ready.length;
    const back = document.createElement('button'); back.type = 'button'; back.className = 'bcn-btn bcn-btn--ghost'; back.textContent = 'Cancel';
    back.addEventListener('click', () => paintTried());
    const save = async () => {
      if (!o.isCurrent()) return;
      if (!ready.every((l) => may(o.types()[l.t.type].date_action))) { shutTried(); retry(); return; }
      go.disabled = back.disabled = true; card.working(true);
      const bad = [], did = []; let saved = 0;
      for (const l of ready) {
        try { await l.D.save(l.now, l.t.to); saved += 1; did.push(l); tried.delete(l.t.type + '|' + l.t.key); }
        catch (e) { bad.push(l.t.name + ': ' + String((e && e.message) || e)); }
      }
      card.working(false);
      const words = saved === 1 ? '1 date saved' : saved + ' dates saved';
      if (bad.length) card.problem((saved ? words + '. ' : '') + 'Not saved: ' + bad.join(' ')); else card.done(words, [did.every((l) => l.D.clear || l.now[l.D.col]) && undoAll(did)]);
      retry(); paintTried(card.el);
      if (saved) o.board().refresh();
    };
    if (same) { await save(); return; }
    go.addEventListener('click', () => void save());
    card.actions.append(back, go);
    bar.replaceChildren(card.el); go.focus();
  }
  /** Each date put back, against the one just saved. */
  function undoAll(lines) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn'; b.textContent = 'Undo';
    b.addEventListener('click', async () => {
      b.disabled = true;
      if (!lines.every((l) => may(o.types()[l.t.type].date_action))) { o.say('This build has no money actions.', 'neg', 6000); return; }
      const card = reviewCard(document, { kind: 'What if' }), bad = [];
      for (const l of lines) { try { await l.D.save({ ...l.now, [l.D.col]: l.t.to }, l.now[l.D.col]); } catch (e) { bad.push(l.t.name + ': ' + String((e && e.message) || e)); } }
      if (bad.length) card.problem('Not put back: ' + bad.join(' ')); else card.done('Put back');
      paintTried(card.el); o.board().refresh();
    });
    return b;
  }

  /* --------------------------------------------------- dates on a timeline */

  const lined = new Set();     // widgets shown as a timeline
  let today = null, keptDot = '';
  o.run('select public.silo_business_today()::text as day').then((r) => { if (r[0] && /^\d{4}-\d\d-\d\d$/.test(r[0].day)) today = r[0].day; }).catch(() => {});
  const num = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 864e5), iso = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  const short = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  /** A table of dated records, drawn along the days: drag one to try a date. */
  function timeline(widget, body, mark, semantics, rowOf) {
    const tools = body.querySelector('.dw-table-tools'), tableEl = body.querySelector('table');
    if (!mark || !tools || !tableEl || !DATES[o.types()[mark.type].date_action]) return;
    const on = lined.has(widget.id);
    const flip = document.createElement('button'); flip.type = 'button'; flip.className = 'bcn-btn bcn-btn--ghost dw-csv'; flip.setAttribute('data-timeline', '');
    flip.textContent = on ? 'Table' : 'Timeline';
    flip.addEventListener('click', (e) => { e.stopPropagation(); if (on) lined.delete(widget.id); else lined.add(widget.id); o.board().redraw(widget.id); });
    tools.querySelector('[data-timeline]')?.remove(); tools.append(flip);
    const first = body.querySelector('tbody tr[data-row]');
    if (!on || !first) return;
    const col = o.types()[mark.type].date_columns.find((c) => c in rowOf(first));
    const start = num(today || iso(Math.floor((Date.now() - new Date().getTimezoneOffset() * 6e4) / 864e5)));
    const lines = [...body.querySelectorAll('tbody tr[data-row]')].map((tr) => {
      const b = [...tr.querySelectorAll('.tc-row-open')].find((x) => x.dataset.recordType === mark.type);
      const row = rowOf(tr), day = text(row[col]).slice(0, 10) || null, orig = was.get(row);
      return { tr, b, row, day, from: orig ? text(orig[col]).slice(0, 10) || null : day };
    });
    const last = Math.max(...lines.map((l) => (l.day ? num(l.day) : 0)), ...lines.map((l) => (l.from ? num(l.from) : 0)));
    const span = Math.min(120, Math.max(28, last - start + 7));
    // No date, then past, then the days from today.
    const at = (d) => (!d ? 5 : num(d) < start ? 15 : 26 + 71 * Math.min(span, num(d) - start) / span);
    const amount = Object.keys(lines[0].row).find((c) => semantics[c] === 'currency' && [...lines[0].tr.children].some((t) => t.dataset.col === c));
    const cell = (tag, cls, node) => { const c = document.createElement(tag); c.className = cls; if (node) c.append(node); return c; };
    const div = (cls, words, left) => { const n = document.createElement('div'); n.className = cls; if (words) n.textContent = words; if (left !== undefined) n.style.left = left + '%'; return n; };
    const nameCol = lines.find((l) => l.b)?.b.closest('td').dataset.col || first.children[0].dataset.col;
    const keep = [nameCol, amount];
    const heads = [...tableEl.tHead.rows[0].cells];
    heads.forEach((h) => { const c = h.querySelector('[data-sort-col]')?.dataset.sortCol; if (!keep.includes(c)) h.remove(); });
    const ticks = div('tc-track tc-track--head');
    ticks.append(div('tc-day', 'No date', 5), div('tc-day', 'Past', 15));
    for (let i = 0; i <= 3; i += 1) ticks.append(div('tc-day', short(iso(start + Math.round(span * i / 4))), 26 + 71 * i / 4));
    tableEl.tHead.rows[0].append(cell('th', 'tc-track-cell', ticks));
    tableEl.tFoot?.remove(); tableEl.classList.add('tc-lined');
    for (const l of lines) {
      for (const td of [...l.tr.children]) if (!keep.includes(td.dataset.col)) td.remove();
      const track = div('tc-track');
      l.tr.append(cell('td', 'tc-track-cell', track));
      if (!l.b) continue;
      if (l.day !== l.from) track.append(div('tc-ghost', '', at(l.from)));
      const dot = document.createElement('button'); dot.type = 'button'; dot.className = 'tc-dot' + (l.day !== l.from ? ' tc-dot--tried' : l.day && num(l.day) < start ? ' tc-dot--past' : '');
      dot.dataset.key = l.b.dataset.recordKey; dot.style.left = at(l.day) + '%';
      dot.setAttribute('role', 'slider'); dot.setAttribute('aria-valuemin', '0'); dot.setAttribute('aria-valuemax', String(span));
      const label = div('tc-dot-day'); dot.append(label);
      const name = l.b.textContent.trim();
      let day = l.day;
      const show = (d) => { day = d; dot.style.left = at(d) + '%'; label.textContent = d ? short(d) : 'No date'; dot.setAttribute('aria-valuenow', String(d ? Math.max(0, num(d) - start) : 0)); dot.setAttribute('aria-valuetext', d ? dayWords(d) : 'No date'); };
      dot.setAttribute('aria-label', name + ' date'); show(l.day);
      const settle = () => { if (day !== l.day) stage(mark.type, dot.dataset.key, name, l.from, day); };
      dot.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        e.preventDefault(); e.stopPropagation(); dot.focus(); dot.setPointerCapture(e.pointerId); dot.classList.add('is-held');
        const box = track.getBoundingClientRect(), x0 = e.clientX;
        const move = (m) => { if (Math.abs(m.clientX - x0) < 3) return; const p = (m.clientX - box.left) / box.width * 100; show(iso(start + Math.max(0, Math.min(span, Math.round((p - 26) / 71 * span))))); };
        const up = (u) => { dot.removeEventListener('pointermove', move); dot.classList.remove('is-held'); if (u.type === 'pointerup') settle(); else show(l.day); };
        dot.addEventListener('pointermove', move); dot.addEventListener('pointerup', up, { once: true }); dot.addEventListener('pointercancel', up, { once: true });
      });
      dot.addEventListener('keydown', (e) => {
        const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 7, PageDown: -7 }[e.key];
        if (!by) return;
        e.preventDefault(); show(iso(Math.max(start, (day && num(day) >= start ? num(day) : start - 1) + by))); keptDot = widget.id + '|' + dot.dataset.key; settle();
      });
      dot.addEventListener('click', (e) => e.stopPropagation());
      track.append(dot);
    }
    if (amount) {
      const total = (key) => { const by = new Map(); for (const l of lines) if (l[key]) { const x = at(l[key]); by.set(x, (by.get(x) || 0) + (Number(l.row[amount]) || 0)); } let v = 0; return [...by].sort((a, b) => a[0] - b[0]).map(([x, n]) => [x, v += n]); };
      const now = total('day'), before = total('from'), top = Math.max(1, ...now.map((p) => p[1]), ...before.map((p) => p[1]));
      const path = (pts) => 'M10 38' + pts.map(([x, v]) => 'H' + x + 'V' + (38 - 34 * v / top)).join('') + 'H97';
      const line = (pts, cls) => `<path class="${cls}" d="${path(pts)}" fill="none" vector-effect="non-scaling-stroke"/>`;
      const track = div('tc-track tc-track--sum');
      track.innerHTML = `<svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">${lines.some((l) => l.day !== l.from) ? line(before, 'tc-sum-was') : ''}${line(now, 'tc-sum')}</svg>`;
      const tr = document.createElement('tr'); tr.className = 'tc-sum-row';
      const order = heads.filter((h) => h.isConnected).map((h) => h.querySelector('[data-sort-col]')?.dataset.sortCol);
      for (const c of order) { const td = cell('td', c === amount ? 'dw-num' : ''); td.textContent = c === amount ? money(now.length ? now[now.length - 1][1] : 0) : 'Running total'; tr.append(td); }
      tr.append(cell('td', 'tc-track-cell', track));
      tableEl.tBodies[0].prepend(tr);
    }
    if (keptDot.startsWith(widget.id + '|')) { const d = [...body.querySelectorAll('.tc-dot')].find((x) => widget.id + '|' + x.dataset.key === keptDot); keptDot = ''; if (d) d.focus({ preventScroll: true }); }
  }

  // The delivery's own review: its lines, and the units that arrived.
  function receive(ctx, po) {
    settle(ctx, o.native(ctx.work, { id: 'shipment_receive', values: { poName: po.po_name } }));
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
      const m = await o.db.from('entity_memberships').select('user_id,role').eq('entity_id', o.companyId);
      if (m.error) throw Error('The people here could not be read.');
      const p = await o.db.from('profiles').select('id,name,email,is_active').in('id', (m.data || []).map((x) => x.user_id));
      if (p.error) throw Error('The people here could not be read.');
      return (p.data || []).filter((x) => x.is_active !== false).map((x) => ({ id: x.id, name: x.name || x.email, admin: /admin$/.test(((m.data || []).find((y) => y.user_id === x.id) || {}).role || '') })).sort((a, b) => a.name.localeCompare(b.name));
    })().catch((e) => { people = null; throw e; });
    return people;
  }
  async function personPicker(ctx, current, none, can = () => true) {
    let list;
    try { list = (await team()).filter((p) => p.id === current || can(p)); } catch (e) { ctx.work.textContent = e.message; return null; }
    const s = field('select');
    if (none) s.append(new Option(none, ''));
    list.forEach((p) => s.append(new Option(p.id === o.userId ? p.name + ' (you)' : p.name, p.id)));
    // "Give it to Sam": the one person here that names.
    const mine = forWhom === ME && list.find((p) => p.id === o.userId);
    const said = mine ? [mine] : forWhom ? list.filter((p) => plain(p.name) === forWhom || plain(p.name).split(' ')[0] === forWhom) : [];
    forWhom = '';
    s.value = said.length === 1 ? said[0].id : current || (none ? '' : o.userId);
    return s;
  }
  // A bill or a PO. A PO goes to someone who can already open it; the database
  // refuses anyone else.
  async function give(ctx, record, fn) {
    const on = record.assigned_to || null;
    const s = await personPicker(ctx, on, 'Nobody', (p) => fn !== 'beacon_assign_po' || p.admin || p.id === record.created_by);
    if (!s) return;
    review(ctx, { title: 'Who is on ' + ctx.rec.name, go: 'Give it to them', fields: [{ label: 'Who', control: s, ready: (v) => v !== (on || '') }],
      save: async () => { await rpc(fn, { p_id: record.id, p_reviewed_to: on, p_to: s.value || null }); return s.value ? 'With ' + s.selectedOptions[0].text : 'With nobody now'; },
      undo: async () => { await rpc(fn, { p_id: record.id, p_reviewed_to: s.value || null, p_to: on }); return 'Put back'; } });
  }
  // What a task made here says it is about; two vendors can use one invoice number.
  const labelOf = (type) => (o.types()[type] || {}).label || type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ');
  const about = (type, name, bill) => labelOf(type) + ': ' + (bill ? [bill.vendor_name, bill.invoice_number].filter(Boolean).join(' ') || name : name);
  /** Tasks made about this record and still open, each with a way to finish it:
   *  what they were for may be what was just done. */
  /** One task that carries this record, to someone who can open it. The words
   *  are the person's own: nothing from an email goes along. */
  async function hand(ctx) {
    const s = await personPicker(ctx, '', 'Choose a teammate');
    if (!s) return;
    const H = o.handoffs(), id = crypto.randomUUID();
    const why = needs.find((n) => n.at.type === ctx.rec.type && n.at.key === ctx.rec.key && n.action && !n.hint);
    ctx.at.hint = null;
    const what = field('input', why ? why.headline.replace(/\.$/, '') : '', { maxLength: 200 }), due = field('input', '', { type: 'date' });
    const no = document.createElement('p'); no.className = 'tc-row-moved'; no.hidden = true; no.setAttribute('role', 'alert');
    let may = false;
    review(ctx, { title: 'Hand this to a teammate', go: 'Send',
      fields: [{ label: 'Who', control: s, ready: () => may }, { label: 'What you need', control: what, wide: true, ready: (v) => !!v.trim() }, { label: 'Due', control: due }],
      save: async () => {
        const who = s.selectedOptions[0].text;
        if (s.value === o.userId) {
          await allowed('create_silo_task');
          const r = await o.db.from('launch_tasks').insert({ company_entity_id: o.companyId, task_title: what.value.trim(), status: 'open', assigned_to_user_id: o.userId, due_date: due.value || null,
            created_by: o.userId, is_private: true, record_type: ctx.rec.type, record_key: ctx.rec.key, record_label: ctx.rec.name });
          if (r.error) throw Error('The task was not created. ' + r.error.message);
          ctx.at.who = 'you'; return 'Task created for you';
        }
        await rpc('silo_handoff_send', { p_id: id, p_to: s.value, p_ask: what.value.trim(), p_due: due.value || null, p_type: ctx.rec.type, p_key: ctx.rec.key, p_label: ctx.rec.name });
        ctx.at.who = who; H.load(); return 'Sent to ' + who;
      } });
    s.closest('.tc-review-body, form, .tc-row-review').after(no);
    await H.watchWho(s, ctx.rec, no, (ok) => { may = ok; s.dispatchEvent(new Event('input')); });
  }
  async function openTasks(at, bill, before) {
    const name = (cards.get(at.type + '|' + at.key) || {}).name || at.key;
    const all = (cols = 'id,task_title,assigned_to_user_id,status') => o.db.from('launch_tasks').select(cols).eq('company_entity_id', o.companyId).eq('status', 'open');
    const r = await all().in('notes', [about(at.type, name, bill)]).limit(3);
    if (o.handoffs && o.handoffs()) { const h = await all('id,task_title,assigned_to_user_id,status,handoff_rev').eq('record_type', at.type).eq('record_key', at.key).limit(3); if (!h.error) r.data = [...(r.data || []), ...(h.data || [])]; }
    if (r.error || !r.data?.length) return;
    const list = await team().catch(() => []);
    if (closed || open !== at || !before.isConnected) return;
    for (const t of r.data) {
      const p = document.createElement('p'); p.className = 'tc-row-with tc-row-task';
      const who = list.find((x) => x.id === t.assigned_to_user_id);
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bcn-btn bcn-btn--ghost'; b.textContent = 'Mark it done';
      b.addEventListener('click', async () => {
        if (!o.isCurrent()) return;
        b.disabled = true;
        try {
          // Handed over about this record: finished as it was read, or not at all.
          if (t.handoff_rev !== undefined) { await rpc('silo_handoff_change', { p_id: t.id, p_action: 'done', p_rev: t.handoff_rev, p_to: null }); H.load(); p.textContent = 'Task done: ' + t.task_title; return; }
          await allowed('field_task_complete');
          const done = await o.db.from('launch_tasks').update({ status: 'done', completed_at: new Date().toISOString(), completed_by: o.userId }).eq('id', t.id).eq('company_entity_id', o.companyId).eq('status', 'open').select('id');
          if (done.error || !done.data?.length) throw Error(done.error ? 'The task was not changed. ' + done.error.message : 'That task was changed by someone else.');
          p.textContent = 'Task done: ' + t.task_title;
        } catch (e) { b.disabled = false; o.say(String((e && e.message) || e), 'neg', 6000); }
      });
      p.append('Open task: ' + t.task_title + (who ? ' · ' + (who.id === o.userId ? 'you' : who.name) : ''));
      // Only the person who has a handed-over task finishes it.
      if (t.handoff_rev === undefined || t.assigned_to_user_id === o.userId) p.append(b);
      before.before(p);
    }
  }
  async function task(ctx, bill) {
    const s = await personPicker(ctx, o.userId);
    if (!s) return;
    // Why it is handed over, when the board says why.
    const why = needs.find((n) => n.at.type === ctx.rec.type && n.at.key === ctx.rec.key && n.action);
    const hint = ctx.at.hint || {}; ctx.at.hint = null;
    const title = field('input', hint.title || (why ? why.headline.replace(/\.$/, '') : 'Look into ' + ctx.rec.name), { maxLength: 200 });
    const due = field('input', hint.due || '', { type: 'date' });
    review(ctx, { title: 'Create a task', go: 'Create task',
      fields: [{ label: 'Task', control: title, wide: true, ready: (v) => !!v.trim() }, { label: 'For', control: s }, { label: 'Due', control: due }],
      save: async () => {
        await allowed('create_silo_task');
        const r = await o.db.from('launch_tasks').insert({ company_entity_id: o.companyId, task_title: title.value.trim(), status: 'open', assigned_to_user_id: s.value,
          due_date: due.value || null, notes: about(ctx.rec.type, ctx.rec.name, bill), created_by: o.userId });
        if (r.error) throw Error('The task was not created. ' + r.error.message);
        ctx.at.who = s.value === o.userId ? 'you' : s.selectedOptions[0].text;
        return 'Task created for ' + s.selectedOptions[0].text;
      } });
  }

  /* --------------------------------------- a small ask changes the board */

  const plain = (s) => text(s).toLowerCase().replace(/[_\s]+/g, ' ');
  const says = (t, name) => name.length > 2 && new RegExp('(^|[^\\w])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\w])', 'i').test(t);
  /** The records on this board an ask names, by the longest name it says. */
  function named(t, can) {
    const hits = new Map(); let long = 0;
    for (const [widget, list] of held) for (const h of list) {
      const T = o.types()[h.type]; if (!can(T)) continue;
      const names = [h.key, (cards.get(h.type + '|' + h.key) || {}).name, ...(T.alias_columns || []).map((c) => h.row[c]),
        ...Object.values(o.types()).flatMap((x) => (x.key_columns || []).map((c) => h.row[c]))].map(text).filter((n) => says(t, n));
      const n = Math.max(0, ...names.map((x) => x.length));
      if (n && n >= long) { if (n > long) hits.clear(); long = n; if (!hits.has(h.type + '|' + h.key)) hits.set(h.type + '|' + h.key, { ...h, widget }); }
    }
    if (hits.size) return [...hits.values()];
    // "003" for TEST-PILOT-003: a numbered part of a name, never the ask's own
    // days and dates. Two records with that part are two, and SILO is asked.
    const rest = t.replace(new RegExp('\\b(?:' + MONTHS + ')[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?\\b(?:,? \\d{4}\\b)?|\\b\\d{4}-\\d\\d-\\d\\d\\b|\\b\\d{1,2}/\\d{1,2}\\b|\\b\\d{1,3} (?:day|week|month)s?\\b', 'g'), ' ');
    const parts = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter((p) => /\d/.test(p)).map((p) => (/^\d+$/.test(p) ? String(Number(p)) : p));
    const want = parts(rest);
    if (want.length !== 1) return [];
    for (const [widget, list] of held) for (const h of list) {
      if (!can(o.types()[h.type]) || hits.has(h.type + '|' + h.key)) continue;
      const name = (cards.get(h.type + '|' + h.key) || {}).name || (UUID.test(h.key) ? '' : h.key);
      if (parts(name).includes(want[0])) hits.set(h.type + '|' + h.key, { ...h, widget });
    }
    return [...hits.values()];
  }
  const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec', DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const COUNT = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, six: 6 };
  /** The day an ask means, or null. "2 weeks" counts from the record's date. */
  function dayOf(t, base) {
    const now = today || iso(Math.floor(Date.now() / 864e5)); let m;
    const real = (y, mo, d) => { const s = y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0'); const x = new Date(s + 'T00:00:00Z'); return Number.isFinite(x.getTime()) && x.toISOString().slice(0, 10) === s ? s : null; };
    const next = (mo, d) => { const y = Number(now.slice(0, 4)), s = real(y, mo, d); return s && s >= now ? s : real(y + 1, mo, d); };
    if ((m = t.match(/\b(\d{4})-(\d\d)-(\d\d)\b/))) return real(m[1], m[2], m[3]);
    if ((m = t.match(new RegExp('\\b(' + MONTHS + ')[a-z]*\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?\\b')))) { const mo = MONTHS.split('|').indexOf(m[1]) + 1; return m[3] ? real(m[3], mo, m[2]) : next(mo, m[2]); }
    if ((m = t.match(/\b(\d{1,2})\/(\d{1,2})\b(?!\/)/))) return next(m[1], m[2]);
    if (/\btomorrow\b/.test(t)) return iso(num(now) + 1);
    if ((m = t.match(/\b(?:next )?((?:sun|mon|tues|wednes|thurs|fri|satur)day)\b/))) return iso(num(now) + ((DAYS.indexOf(m[1]) - new Date(now + 'T00:00:00Z').getUTCDay() + 7) % 7 || 7));
    if ((m = t.match(/\b(\d{1,3}|an?|one|two|three|four|six) (day|week)s?\b/))) {
      const from = /\bin (\d|a|one|two|three|four|six)/.test(t) || !base || base < now ? now : base;
      return iso(num(from) + (COUNT[m[1]] || Number(m[1])) * (m[2] === 'week' ? 7 : 1) * (/earlier|sooner|forward|up by/.test(t) ? -1 : 1));
    }
    return null;
  }
  /** The one table column an ask names: { widget, col }. */
  function columnOf(words) {
    const want = plain(words).replace(/^(the|by) /, ''), hits = [];
    for (const [id, [w, rows, body, meta]] of seen) {
      if (!body.isConnected || !rows.length) continue;
      const shown = new Set([...body.querySelectorAll('[data-sort-col]')].map((b) => b.dataset.sortCol));
      for (const col of Object.keys(rows[0])) {
        const label = plain((meta && meta[col] && meta[col].label) || col);
        const rank = label === want || plain(col) === want ? 2 : want.length > 2 && label.split(' ').includes(want) ? 1 : 0;
        if (rank) hits.push({ id, title: w.title || '', col, label, rank, shown });
      }
    }
    const best = hits.filter((h) => h.rank === Math.max(...hits.map((x) => x.rank)));
    return new Set(best.map((h) => h.id)).size === best.length ? best : [];
  }
  /** True when the ask was a change to this board, and it was made. */
  function command(q) {
    const t = text(q).toLowerCase().replace(/[.!]+$/, '').replace(/^(please|can you|could you) /, '');
    if (!t || t.length > 120 || document.body.classList.contains('is-editing-dashboard')) return false;
    let m;
    if (tried.size && /^(drop (it|that|them)|never ?mind|put (it|them) back)$/.test(t)) { tried.clear(); retry(); return true; }
    if (tried.size && /^(save (it|them|that|this|these)|make (it|them) real|do it)$/.test(t)) { void saveTried(); return true; }
    if (/^undo( (it|that))?$/.test(t)) { const b = o.root.querySelector('.tc-review-outcome:not([hidden]) button'); if (!b || b.textContent !== 'Undo') return false; b.click(); return true; }
    if ((m = t.match(/^sort (?:it |this |the table |them )?by (.+?)(?:,? (ascending|descending|asc|desc|(?:smallest|lowest|oldest|earliest)(?: first)?|(?:biggest|highest|largest|newest|latest)(?: first)?))?$/))) {
      const cols = columnOf(m[1]).filter((c) => c.shown.has(c.col)); if (!cols.length) return false;
      const up = m[2] ? /^(asc|small|low|old|earl)/.test(m[2]) : /date|name|vendor/.test(cols[0].label);
      for (const c of cols) o.board().view(c.id, { sortCol: c.col, sortDir: up ? 'asc' : 'desc' });
      o.say('Sorted by ' + cols[0].label + '.', 'pos', 4000); return true;
    }
    if ((m = t.match(/^(hide|remove|drop|add|show|bring in) (?:the |a )?(.+?) column$/)) || (m = t.match(/^(hide|remove|add) column (.+)$/))) {
      const on = /add|show|bring/.test(m[1]), cols = columnOf(m[2]).filter((c) => c.shown.has(c.col) !== on); if (!cols.length) return false;
      for (const c of cols) { const now = [...c.shown], next = on ? [...now, c.col] : now.filter((x) => x !== c.col); if (next.length) o.board().view(c.id, { columns: next }); }
      o.say((on ? 'Added ' : 'Hid ') + cols[0].label + ' for now. Edit the board to keep it.', 'pos', 5000); return true;
    }
    if (/^(show|clear|reset)( everything| all( rows)?| the (search|filters?))$/.test(t)) {
      for (const [id, [, , body]] of seen) if (body.querySelector('[data-role="table-search"]')?.value) o.board().view(id, { search: '' });
      for (const f of o.board().filters()) if (f.default !== undefined) void o.board().filter(f.key, f.default);
      return true;
    }
    if ((m = t.match(/^(?:show(?: me)? only|only show|only|filter (?:to|by|for)|just) (.+)$/))) {
      for (const f of o.board().filters()) {
        const pick = (f.options || []).map((x) => (x && typeof x === 'object' ? x.value : x)).find((x) => plain(x) === plain(m[1]));
        if (pick !== undefined) { void o.board().filter(f.key, pick); return true; }
      }
      const ids = [...seen].filter(([, [, rows, body]]) => body.isConnected && body.querySelector('[data-role="table-search"]') && rows.some((r) => Object.values(r).some((v) => text(v).toLowerCase().includes(m[1])))).map(([id]) => id);
      if (!ids.length) return false;
      ids.forEach((id) => o.board().view(id, { search: m[1] })); return true;
    }
    if (/^(show (?:me )?(?:a |the )?timeline|(?:show )?(?:it )?as a timeline)$/.test(t)) { const b = [...o.root.querySelectorAll('[data-timeline]')].filter((x) => x.textContent === 'Timeline'); b.forEach((x) => x.click()); return b.length > 0; }
    if (/^(what if|try|push|move|slip|delay|reschedule)\b/.test(t)) {
      const who = named(t, (T) => T.date_action && DATES[T.date_action]); if (who.length !== 1) return false;
      const r = who[0], T = o.types()[r.type], col = (T.date_columns || []).find((c) => c in r.row); if (!col) return false;
      const k = r.type + '|' + r.key, from = text((was.get(r.row) || r.row)[col]).slice(0, 10) || null, to = dayOf(t, tried.get(k)?.to || from); if (!to) return false;
      // "Push it a week" with no date to push from: the date is asked for here.
      if (!from && !tried.has(k) && /\b(\d{1,3}|an?|one|two|three|four|six) (day|week)s?\b/.test(t) && !/\bin (\d|a|one|two|three|four|six)/.test(t)) { openOn(r, T.date_action); o.say(((cards.get(k) || {}).name || r.key) + ' has no date yet. Set one here.', 'warn', 6000); return true; }
      stage(r.type, r.key, (cards.get(k) || {}).name || r.key, from, to); return true;
    }
    if ((m = t.match(/^(approve|open|give|assign|hand|set (?:the )?(?:due|arrival) date (?:for|on|of)|add a note (?:to|on|for))\b/))) {
      const verb = m[1].split(' ')[0], wants = { approve: ['approve_payment_request'], give: ['assign_bill', 'assign_po', 'create_silo_task'], assign: ['assign_bill', 'assign_po', 'create_silo_task'], hand: ['assign_bill', 'assign_po', 'create_silo_task'], set: ['set_bill_due_date', 'set_po_arrival'], add: ['note_payment_request'], open: [''] }[verb];
      const who = named(t, (T) => wants.some((a) => !a || (T.row_actions || []).includes(a))); if (who.length !== 1) return false;
      const action = wants.find((a) => !a || o.types()[who[0].type].row_actions.includes(a));
      const to = /^(give|assign|hand)/.test(verb) && t.match(/ to ([\w' -]+)$/);
      openOn(who[0], action, to ? to[1] : ''); return true;
    }
    return false;
  }

  return {
    table, close, command, openIn, team,
    /** A date being tried that is no longer allowed here is put away. */
    untry() { shutTried(); if (bar.isConnected) retry(); },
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
    again() { for (const a of [...seen.values()]) if (a[2].isConnected || o.root.contains(a[2])) void table(...a); },
    destroy() { closed = true; if (open && open.paper) open.paper.dispose(); open = null; clearTimeout(timer); strip.remove(); bar.remove(); },
  };
}

if (typeof window !== 'undefined') window.SiloBoardWork = Object.freeze({ createWork, recordColumns, reviewCard, changeRow });
