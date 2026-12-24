// The canvas review for every member action (20261220040000). The form is the
// catalog row's own declaration, generated from the table or function the
// page itself saves through, so a new page action is a row, not code here:
//   x-silo-record  create, edit or delete one record (beacon_save_record)
//   x-silo-call    run one SILO function (beacon_call)
//   x-silo-edge    call one edge function with the person's own session,
//                  after beacon_edge_request checks the row and the values
// Nothing changes until the person presses. A record save keeps its request
// id, so a lost answer is safe to press again.
import { createForm, stillNeeded } from './beacon-record-create.mjs?v=pick-explicit';
import { targetPicker } from './beacon-record-edit.mjs?v=pick-explicit';
import { reviewCard, changeRow, pressWords, kindOf } from './beacon-review-card.mjs?v=card';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const COL = /^[a-z_][a-z0-9_]{0,62}$/;
const NUM = /^-?\d+(\.\d+)?$/;

export function workKind(row) {
  const i = row?.inputs || {};
  if (i['x-silo-record'] === true && row.service_kind === 'record_write') return 'record';
  if (i['x-silo-call'] === true && row.service_kind === 'rpc') return 'call';
  if (i['x-silo-edge'] === true && row.service_kind === 'edge') return 'edge';
  return null;
}

// The declared fields, with each one's type (number, list, lines).
export function workForm(row) {
  const kind = workKind(row);
  if (!kind) return null;
  const inputs = row.inputs;
  const fields = createForm({ inputs: { ...inputs, 'x-silo-create': true } });
  if (!fields) return null;
  for (const f of fields) {
    const p = inputs.properties[f.key] || {};
    f.type = p.type === 'object' ? 'lines' : p.type === 'array' ? 'list' : p.type === 'number' || p.type === 'integer' ? 'number' : 'text';
    if (f.type === 'lines' || f.type === 'list') f.max = 20000;
    if (kind === 'call' && reviewedColumn(f.key) && f.kind !== 'record' && f.type !== 'lines') { f.hidden = true; f.required = false; }
  }
  const modes = kind === 'record' ? (Array.isArray(inputs['x-silo-modes']) ? inputs['x-silo-modes'] : [])
    .filter((m) => ['create', 'edit', 'delete'].includes(m)) : ['run'];
  if (!modes.length) return null;
  const t = inputs['x-target'] || {};
  const target = kind === 'record' && COL.test(t.find_by || '')
    ? { find_by: t.find_by, show: [], where: {}, order: COL.test(t.order || '') ? t.order : null } : null;
  if (kind === 'record' && !target) return null;
  return { kind, fields, modes, target };
}

/** How an action takes one record of `table`: the action works on the record
 *  itself, or it needs one such record in a field. Null when it does neither. */
export function takesRecord(row, table) {
  const form = table ? workForm(row) : null;
  if (!form) return null;
  if (form.kind === 'record' && row.service_ref === table) {
    const modes = form.modes.filter((m) => m !== 'create');
    return modes.length ? { modes, field: null, find_by: form.target.find_by } : null;
  }
  const f = form.fields.find((x) => x.kind === 'record' && x.required && x.record.table === table);
  // A line under the record can be added from it. Which one to change or take
  // away is a second pick, and that is the whole form's work.
  const modes = form.kind === 'record' ? form.modes.filter((m) => m === 'create') : form.modes;
  return f && modes.length ? { modes, field: f.key, find_by: f.record.find_by } : null;
}

// A function that edits one record names it p_<table>_id (a picked record)
// and takes what the person saw as p_reviewed_<column>: SILO fills that from
// the record itself, never the person. p_<column> beside it is the new value,
// shown with the record's current one.
export function reviewedColumn(key) { const m = /^p_reviewed_([a-z0-9_]+)$/.exec(key); return m ? m[1] : null; }
export function argColumn(key) { const m = /^p_([a-z0-9_]+)$/.exec(key); return m && !reviewedColumn(key) ? m[1] : null; }
const LONG = /(?:^|_)(?:notes?|detail|details|body|description|justification|comment|message|memo|rationale|text)$/;

// What is still missing or malformed, by title.
export function workNeeds(form, mode, values, chosen) {
  if (mode === 'delete') return chosen ? [] : ['the record'];
  const fields = (mode === 'edit' ? form.fields.map((f) => ({ ...f, required: false })) : form.fields).filter((f) => !f.hidden);
  const out = stillNeeded(fields.filter((f) => f.type === 'text'), values);
  for (const f of fields) {
    const v = String(values[f.key] ?? '').trim();
    if (f.type === 'number' && (v ? !NUM.test(v) : f.required)) out.push(f.title);
    if ((f.type === 'lines' || f.type === 'list') && (v ? parseValue(f, v) === undefined : f.required)) out.push(f.title);
  }
  if (mode === 'edit' && !chosen) out.unshift('the record');
  return out;
}

function parseValue(f, v) {
  if (f.type === 'lines') { try { const x = JSON.parse(v); return x && typeof x === 'object' ? x : undefined; } catch { return undefined; } }
  if (f.type === 'list') {
    if (v.startsWith('[')) { try { const x = JSON.parse(v); return Array.isArray(x) ? x : undefined; } catch { return undefined; } }
    return v.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return v;
}

// The values that go to the database: only what the person filled.
export function workPayload(form, values, only, current = null) {
  const out = {};
  for (const f of form.fields) {
    if (only && !only.has(f.key)) continue;
    const v = String(values[f.key] ?? '').trim();
    // A value still the record's own is not a change: it is not sent.
    if (current && !f.hidden && Object.hasOwn(current, f.key) && v === current[f.key]) continue;
    if (!v) { if (only) out[f.key] = null; continue; }
    out[f.key] = parseValue(f, v);
  }
  return out;
}

const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);
async function findRecords(ctx, record, term, id = '') {
  // An id-shaped search is that record, or else a name that looks like an id.
  const typed = String(term || '').trim();
  if (!id && ID.test(typed)) {
    const rows = await findRecords(ctx, record, '', typed);
    if (rows.length || record.find_by === 'id') return rows;
  }
  let q = ctx.db.from(record.table).select('id,' + record.find_by).eq('company_entity_id', ctx.companyId);
  const t = typed.slice(0, 160);
  if (id) q = q.eq('id', id);
  else if (t && record.find_by !== 'id') q = q.ilike(record.find_by, '%' + likeEscape(t) + '%');
  const { data, error } = await q.order(record.find_by, { ascending: true }).limit(25);
  if (error || !Array.isArray(data)) throw Error('Could not look that up.');
  return data.filter((r) => ID.test(r?.id || '')).map((r) => ({ id: r.id, name: String(r[record.find_by] ?? r.id) }));
}

// A few facts about a record for its card: its status first, then dates and
// amounts the page shows beside its name.
const FACT = [/(^|_)(workflow_)?status$/, /(^|_)state$/, /(^|_)stage$/, /_date$|_at$|^due/, /amount|total|qty/];
export function facts(rec) {
  if (!rec || typeof rec !== 'object') return [];
  const out = [];
  for (const re of FACT) {
    const k = Object.keys(rec).find((c) => re.test(c) && !/^(created|updated)_at$|_id$/.test(c) && rec[c] != null && rec[c] !== '' && typeof rec[c] !== 'object');
    if (k && !out.some(([x]) => x === k)) out.push([k, rec[k]]);
  }
  return out.slice(0, 3).map(([k, v], i) => i === 0 && /status|state|stage/.test(k) ? { text: String(v).replace(/_/g, ' '), status: true }
    : k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) + ' ' + String(v).slice(0, 24));
}

// A short line for what a function or edge call answered.
export function resultLine(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.length + (value.length === 1 ? ' row' : ' rows');
  if (typeof value !== 'object') return String(value).slice(0, 160);
  // What happened, in the function's own words, before its raw fields.
  if (typeof value.message === 'string' && value.message.trim()) return value.message.trim().slice(0, 200);
  return Object.entries(value).filter(([, v]) => v == null || typeof v !== 'object').slice(0, 4)
    .map(([k, v]) => k.replace(/_/g, ' ') + ' ' + v).join(' · ').slice(0, 200);
}

/** A database refusal in words a person can act on. Row-level security is
 *  the boundary, so its refusal means the person's own access does not allow
 *  this change (for example, a change that would hide the record from them). */
export function plainRefusal(message) {
  const m = typeof message === 'string' ? message.trim() : '';
  if (!m) return '';
  if (/row-level security|permission denied|42501/i.test(m)) {
    return 'Your access does not allow this change, so nothing was saved. A change that would hide the record from you (such as making someone else\'s task private) is refused.';
  }
  return m.slice(0, 300);
}

/** The server's own reason when a function refuses: the JSON body's `error`,
 *  not the client library's "Edge Function returned a non-2xx status code". */
export async function edgeRefusal(sent) {
  if (typeof sent?.data?.error === 'string' && sent.data.error.trim()) return sent.data.error.trim().slice(0, 300);
  const res = sent?.error?.context;
  if (res && typeof res.json === 'function') {
    try {
      const body = await (typeof res.clone === 'function' ? res.clone() : res).json();
      const said = body && (body.error || body.message);
      if (typeof said === 'string' && said.trim()) return said.trim().slice(0, 300);
    } catch { /* not JSON: fall through */ }
  }
  return 'Not confirmed. It may have gone through: check its history before running it again.';
}

export async function mountWorkReview(root, ctx, { capability, mode: askedMode, name, fields: said = {} } = {}) {
  const d = root.ownerDocument;
  const node = (tag, text = '', cls = '') => { const n = d.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
  const status = node('p', 'Opening…', 'tc-muted'); status.setAttribute('role', 'status');
  root.replaceChildren(status);
  const { data: row, error } = await ctx.db.from('silo_action_capabilities')
    .select('capability,label,inputs,service_kind,service_ref,page_href').eq('capability', capability).maybeSingle();
  const form = !error && row ? workForm(row) : null;
  if (!form || (form.kind === 'record' && !COL.test(row.service_ref || ''))) {
    status.textContent = 'This action is not available here. Nothing was changed.'; return;
  }
  // Opened from a record on screen (ctx.record, set by the page and never by
  // an answer): that record is the one, so there is nothing to pick.
  const taken = ctx.record ? takesRecord(row, ctx.record.table) : null;
  let on = null;
  if (ctx.record) {
    const got = taken && ID.test(ctx.record.id || '')
      ? await ctx.db.from(ctx.record.table).select('*').eq('id', ctx.record.id).eq('company_entity_id', ctx.companyId).maybeSingle() : null;
    if (!got || got.error || !got.data) { status.textContent = taken ? 'Could not read that record. Nothing was changed.' : 'This action is not available here. Nothing was changed.'; return; }
    on = got.data; form.modes = taken.modes;
  }
  let mode = form.modes.includes(askedMode) ? askedMode : form.modes[0];

  const recordField = form.fields.find((f) => f.kind === 'record');
  const card = reviewCard(d, { kind: kindOf(form.kind === 'record' ? row.service_ref : recordField?.record?.table), title: row.label });
  const panel = card.el;
  panel.setAttribute('data-native-work', 'record_work');
  const tabs = node('div', '', 'bcn-tabs'); tabs.setAttribute('role', 'tablist');
  const modeName = { create: 'New', edit: 'Edit', delete: 'Delete', run: 'Run' };
  if (form.modes.length > 1) for (const m of form.modes) {
    const b = node('button', modeName[m], 'bcn-btn bcn-btn--ghost'); b.type = 'button'; b.dataset.mode = m;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => { if (!busy) { mode = m; layout(); } });
    tabs.append(b);
  }
  let ready = false, loaded = false;
  const target = targetPicker({ node, ctx, table: row.service_ref, form, initial: name || '',
    onRows: (r) => { rows = r; }, onClear: () => { rows = []; if (ready) fill(false); } });
  const picker = target.picker;
  const grid = node('div', '', 'tc-review-rows');
  const values = {};
  const inputs = {};
  // What a function will do with the record picked, read before the press: the
  // catalog row's own read-only query, as this person. A newer pick wins.
  const FACTS = recordField && row.inputs && typeof row.inputs['x-facts'] === 'string' ? row.inputs['x-facts'] : '';
  const factList = node('dl', '', 'tc-review-facts'); factList.hidden = true;
  let factSeq = 0, unread = !!FACTS, expected = {};
  async function showFacts(id) {
    if (!FACTS) return;
    const mine = ++factSeq;
    factList.replaceChildren(); factList.hidden = true; expected = {};
    unread = true; refresh();
    if (!ID.test(id || '')) return;
    const query = FACTS.split('{{company}}').join("'" + ctx.companyId + "'::uuid").split('{{record}}').join("'" + id + "'::uuid");
    const got = await ctx.db.rpc('chat_run_readonly_query', { query, p_offset: 0 }).then((r) => r, () => null);
    if (mine !== factSeq) return;
    const list = got && !got.error && Array.isArray(got.data) && got.data.length ? got.data : null;
    factList.hidden = false;
    if (!list) {
      // Not read is not reviewed: the press stays closed until it is.
      const again = node('button', 'Try again', 'bcn-btn bcn-btn--ghost'); again.type = 'button';
      again.addEventListener('click', () => { void showFacts(id); });
      const dd = node('dd', 'Could not be read '); dd.append(again);
      factList.append(node('dt', 'Details'), dd);
      return;
    }
    for (const f of list) {
      factList.append(node('dt', String(f.label ?? '')), node('dd', String(f.value ?? '')));
      Object.assign(expected, f.expected);
    }
    unread = false; refresh();
  }
  const loaders = [];
  const pickers = [];
  for (const f of form.fields) {
    const given = typeof said[f.key] === 'string' ? said[f.key].slice(0, f.max) : '';
    let input;
    if (f.kind === 'choice') {
      input = node('select');
      for (const o of [{ value: '', label: 'Choose' }, ...f.options]) input.append(Object.assign(node('option', o.label), { value: o.value }));
      input.value = f.options.some((o) => o.value === given) ? given : '';
    } else if (f.kind === 'record') {
      input = node('select'); input.setAttribute('aria-label', f.title);
      const search = node('input'); search.type = 'search'; search.maxLength = 160;
      // The record that was named is looked up by that name, or by its id.
      const named = f === recordField && form.kind !== 'record' ? String(name || '').trim().slice(0, 160) : '';
      const givenId = ID.test(given) ? given : '';
      search.value = givenId ? named : given || named;
      search.setAttribute('aria-label', 'Find ' + f.title.toLowerCase());
      const find = node('button', 'Find', 'bcn-btn bcn-btn--ghost'); find.type = 'button';
      // The person always picks the record themselves: nothing is chosen for
      // them, a search they change clears what was picked, and a slower,
      // older answer never replaces a newer one.
      let seq = 0;
      const clear = (text) => {
        input.replaceChildren(Object.assign(node('option', text), { value: '' }));
        input.value = ''; values[f.key] = '';
        if (f === recordField) void showFacts('');
      };
      const load = async (first = false) => {
        const mine = ++seq;
        clear('Looking up…'); refresh();
        let rows;
        try {
          rows = await findRecords(ctx, f.record, search.value, first && !search.value ? givenId : '');
          // What was said fits no name: the record itself, then the whole list.
          if (first && !rows.length && givenId && search.value) rows = await findRecords(ctx, f.record, '', givenId);
          if (first && !rows.length && (givenId || named) && mine === seq) { search.value = ''; rows = await findRecords(ctx, f.record, ''); }
        }
        catch (e) { if (mine === seq) { clear(e.message); refresh(); } return; }
        if (mine !== seq) return;
        if (first && ID.test(search.value)) search.value = '';
        clear(rows.length ? 'Choose ' + f.title.toLowerCase() : 'No match');
        for (const r of rows) input.append(Object.assign(node('option', r.name), { value: r.id }));
        refresh();
      };
      search.addEventListener('input', () => { seq += 1; clear('Find ' + f.title.toLowerCase()); refresh(); });
      find.addEventListener('click', () => load());
      const pickBox = node('span', '', 'tc-review-pick'); pickBox.append(search, find);
      pickers.push([f.key, pickBox]);
      if (on && f.key === taken.field) {
        input.replaceChildren(Object.assign(node('option', String(ctx.record.name || '')), { value: on.id }));
        input.value = on.id;
      } else loaders.push(load);
    } else {
      const long = f.type === 'lines' || f.type === 'list' || (f.type === 'text' && f.max > 300 && LONG.test(f.key));
      input = node(long ? 'textarea' : 'input', '', f.type === 'number' ? 'bcn-field bcn-field--mono' : 'bcn-field');
      if (long) input.rows = f.type === 'lines' ? 6 : 2;
      else { input.type = f.kind === 'date' ? 'date' : 'text'; if (f.type === 'number') input.inputMode = 'decimal'; }
      if (f.type === 'text') input.maxLength = f.max;
      input.value = given || f.fallback || '';
    }
    input.name = f.key;
    values[f.key] = input.value;
    const sync = () => { values[f.key] = input.value; refresh(); };
    input.addEventListener('input', sync); input.addEventListener('change', sync);
    // A record to pick: find it and choose it on one line.
    const pb = pickers.find(([k]) => k === f.key);
    if (pb) pb[1].append(input);
    const line = changeRow(d, { label: f.title + (f.required && f.kind !== 'record' ? ' *' : ''), control: pb ? pb[1] : input,
      wide: input.tagName === 'TEXTAREA' || !!pb });
    const label = line.el;
    grid.append(label); inputs[f.key] = { input, label, line };
    if (f.hidden || (on && f.key === taken.field)) { label.hidden = true; if (label.style) label.style.display = 'none'; }
    if (f === recordField && FACTS) input.addEventListener('change', () => { void showFacts(input.value); });
    if (f.kind === 'record' && form.kind === 'call') input.addEventListener('change', () => { void picked(f, input.value); });
  }
  // What is missing shows in the card's note line.
  const needs = { set textContent(t) { card.setNote(t); }, get textContent() { return card.note.textContent; } };
  const press = node('button', '', 'bcn-btn bcn-btn--primary'); press.type = 'button';
  const open = node('a', 'Open page', 'bcn-btn bcn-btn--ghost');
  open.href = row.page_href || '#'; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.hidden = !row.page_href;
  card.actions.append(open, press);
  const result = node('p', '', 'tc-review-status'); result.setAttribute('role', 'status'); result.hidden = true;
  const head = node('p', '', 'tc-review-record'); head.hidden = true; head.setAttribute('data-record-head', '');
  if (tabs.children.length) card.body.append(tabs);
  card.body.append(target.el, grid, factList);
  card.head.querySelector?.('.tc-review-words')?.append(head);
  if (!card.head.querySelector) card.head.append(head);
  panel.append(result);
  root.replaceChildren(panel);

  let request = crypto.randomUUID();
  let rows = [], chosen = null, busy = false, done = false, current = null, baseWords = '', lastMoved = [], recordName = '';
  const titleNow = () => recordName || row.label;

  // A function that edits one record: once the person picks it, SILO reads
  // it as them, fills what they saw (hidden) and shows its current values in
  // the fields they can change. A newer pick wins over a slower older read.
  let pickSeq = 0;
  // The value the person asked for wins over the record's current one on the
  // FIRST pick; a later pick of another record shows that record's values.
  let saidKept = false;
  async function picked(f, id) {
    const mine = ++pickSeq;
    current = null; recordName = ''; head.hidden = true; head.textContent = ''; card.setRecord(null, []);
    for (const g of form.fields) {
      if (g.hidden) { values[g.key] = ''; inputs[g.key].input.value = ''; }
      else if (g.kind !== 'record') inputs[g.key].line.setWas(null);
    }
    refresh();
    if (!ID.test(id || '')) return;
    const { data, error } = await ctx.db.from(f.record.table).select('*').eq('id', id).eq('company_entity_id', ctx.companyId).maybeSingle();
    if (mine !== pickSeq) return;
    if (error || !data) { needs.textContent = 'Could not read that record.'; return; }
    const shown = (v) => v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    const keepSaid = !saidKept; saidKept = true;
    current = {};
    const bits = [];
    for (const g of form.fields) {
      const col = g.hidden ? reviewedColumn(g.key) : argColumn(g.key);
      if (!col || g.kind === 'record' || !Object.hasOwn(data, col)) continue;
      const v = shown(data[col]);
      const asked = !g.hidden && keepSaid && typeof said[g.key] === 'string' && said[g.key] !== '' ? said[g.key].slice(0, g.max) : null;
      inputs[g.key].input.value = asked ?? v; values[g.key] = asked ?? v;
      if (!g.hidden) { current[g.key] = v; inputs[g.key].line.setWas(v); if (v) bits.push(g.title + ' ' + v); }
    }
    const name = shown(data[f.record.find_by]);
    head.textContent = [name, ...bits.slice(0, 3)].filter(Boolean).join(' · ');
    head.hidden = true;
    recordName = name; card.setRecord(name || row.label, facts(data));
    refresh();
  }

  async function layout() {
    request = crypto.randomUUID(); done = false; result.textContent = ''; card.clearOutcome();
    for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    baseWords = modeName[mode] === 'New' ? 'Create' : mode === 'edit' ? 'Save change' : mode === 'delete' ? 'Delete'
      : form.fields.some((f) => f.hidden) ? 'Save change' : row.label;
    press.textContent = baseWords;
    press.className = 'bcn-btn ' + (mode === 'delete' ? 'bcn-btn--danger' : 'bcn-btn--primary');
    const ofOne = mode === 'edit' || mode === 'delete';
    target.el.hidden = !ofOne || !!on;
    // tc-row is a flex row, which outranks the hidden attribute.
    if (target.el.style) target.el.style.display = target.el.hidden ? 'none' : '';
    grid.hidden = mode === 'delete';
    if (ofOne && on) {
      rows = [on];
      picker.replaceChildren(Object.assign(node('option', String(ctx.record.name || '')), { value: on.id }));
      picker.value = on.id; fill(false);
    } else if (ofOne) {
      fill(false);
      if (!loaded) { loaded = true; await target.load(); }
    } else { chosen = null; refresh(); }
  }
  function fill(useSaid) {
    chosen = rows.find((r) => r.id === picker.value) || null;
    request = crypto.randomUUID(); done = false; result.textContent = ''; card.clearOutcome();
    card.setRecord(chosen ? String(chosen[form.target.find_by] ?? row.label) : row.label, chosen ? facts(chosen) : []);
    if (mode !== 'edit') { refresh(); return; }
    for (const f of form.fields) {
      const given = useSaid && typeof said[f.key] === 'string' ? said[f.key].slice(0, f.max) : null;
      const was = chosen?.[f.key];
      inputs[f.key].input.value = given ?? (was == null ? '' : typeof was === 'object' ? JSON.stringify(was) : String(was));
      inputs[f.key].input.disabled = !chosen;
      if (f.kind !== 'record') inputs[f.key].line.setWas(chosen ? (was == null ? '' : typeof was === 'object' ? JSON.stringify(was) : String(was)) : null);
      values[f.key] = inputs[f.key].input.value;
    }
    refresh();
  }
  const changed = () => chosen ? form.fields.filter((f) => {
    const was = chosen[f.key];
    return (was == null ? '' : typeof was === 'object' ? JSON.stringify(was) : String(was)) !== String(values[f.key] ?? '');
  }) : [];
  function refresh() {
    const missing = workNeeds(form, mode, values, chosen);
    const nothing = (mode === 'edit' && chosen && !changed().length)
      || (current && !form.fields.some((f) => Object.hasOwn(current, f.key) && String(values[f.key] ?? '').trim() !== current[f.key]));
    needs.textContent = missing.length ? 'Needs: ' + missing.join(', ') : nothing ? 'No changes yet' : '';
    press.disabled = busy || done || unread || missing.length > 0 || nothing;
    // A function over one record shows its fields once the record is picked.
    if (form.kind === 'call' && recordField) for (const f of form.fields) {
      if (f.hidden || f.kind === 'record') continue;
      const off = !inputs[recordField.key].input.value;
      inputs[f.key].label.hidden = off;
      if (inputs[f.key].label.style) inputs[f.key].label.style.display = off ? 'none' : '';
    }
    const moved = form.fields.filter((f) => !f.hidden && f.kind !== 'record' && inputs[f.key].line.mark())
      .map((f) => ({ title: f.title, from: inputs[f.key].line.was, to: String(values[f.key] ?? '').trim() }));
    if (!done) { lastMoved = moved; card.setEffect(moved.map((c) => c.title + ' ' + (c.from || '—') + ' → ' + (c.to || '—'))); }
    if (!busy && !done) press.textContent = mode === 'delete' && chosen
      ? 'Delete ' + String(chosen[form.target.find_by] ?? '') : pressWords(moved, baseWords);
  }
  // What was asked for fills in once the person has picked the record.
  let saidUsed = false;
  picker.addEventListener('change', () => {
    const use = !saidUsed && Boolean(picker.value);
    if (use) saidUsed = true;
    fill(use);
  });

  press.addEventListener('click', async () => {
    if (busy || done || workNeeds(form, mode, values, chosen).length) return;
    busy = true; refresh(); result.textContent = 'Saving…'; press.textContent = 'Saving…'; card.working(true);
    try {
      let res, line;
      if (form.kind === 'record') {
        const diff = mode === 'edit' ? changed() : [];
        if (mode === 'edit' && !diff.length) return;
        const expect = {};
        if (mode === 'edit') for (const f of diff) expect[f.key] = chosen[f.key] == null ? null : typeof chosen[f.key] === 'object' ? JSON.stringify(chosen[f.key]) : String(chosen[f.key]);
        if (mode === 'delete') expect[form.target.find_by] = chosen[form.target.find_by] ?? null;
        res = await ctx.db.rpc('beacon_save_record', { p_capability: capability, p_mode: mode, p_id: chosen?.id ?? null,
          p_values: mode === 'delete' ? null : workPayload(form, values, mode === 'edit' ? new Set(diff.map((f) => f.key)) : null),
          p_expect: mode === 'create' ? null : expect, p_request: request });
        if (root.isConnected === false) return;
        if (res.error) throw Error(res.error.message);
        if (res.data === null) { result.textContent = 'Not changed: it changed since you opened it, or you can’t change it.'; return; }
        line = ({ create: 'Created', edit: 'Saved', delete: 'Deleted' })[mode] + ' · ' + (res.data.title || row.label);
        if (mode === 'delete') rows = rows.filter((r) => r.id !== chosen.id);
        if (mode === 'edit') for (const f of diff) chosen[f.key] = values[f.key];
      } else if (form.kind === 'call') {
        res = await ctx.db.rpc('beacon_call', { p_capability: capability, p_args: workPayload(form, values, null, current), p_request: request });
        if (root.isConnected === false) return;
        if (res.error) throw Error(res.error.message);
        line = lastMoved.length && current
          ? (titleNow() + ': ' + lastMoved.map((c) => c.title.toLowerCase() + ' ' + (c.from || '—') + ' → ' + (c.to || '—')).join(', '))
          : ['Done', resultLine(res.data?.result)].filter(Boolean).join(' · ');
      } else {
        const ask = await ctx.db.rpc('beacon_edge_request', { p_capability: capability, p_args: workPayload(form, values), p_request: request });
        if (ask.error || !ask.data?.function) throw Error(ask.error?.message || 'Not available here. Nothing was changed.');
        const sent = await ctx.db.functions.invoke(ask.data.function, { body: FACTS ? { ...ask.data.body, expected } : ask.data.body });
        if (root.isConnected === false) return;
        if (sent.error || sent.data?.error) {
          // Refused, perhaps because it moved: what it would send is read again.
          if (FACTS) void showFacts(inputs[recordField.key].input.value);
          throw Error(await edgeRefusal(sent));
        }
        line = ['Done', resultLine(sent.data)].filter(Boolean).join(' · ');
      }
      done = true;
      result.textContent = line;
      card.done(line, [open.href && !open.hidden ? Object.assign(node('a', 'Open'), { href: open.href, target: '_blank', rel: 'noopener noreferrer' }) : null]);
    } catch (e) {
      // A record save keeps its request id, so pressing again cannot save
      // twice. A function or edge call may not be retry-safe: say so.
      result.textContent = plainRefusal(e && e.message) || (form.kind === 'record'
        ? 'Not confirmed. Press again: it will not save twice.' : 'Not confirmed. Check the page before running it again.');
    } finally {
      busy = false; card.working(false);
      if (result.textContent === 'Saving…') result.textContent = 'Not confirmed. Check the page before pressing again.';
      if (!done && result.textContent) card.problem(result.textContent);
      refresh();
    }
  });
  for (const load of loaders) void load(true);
  ready = true;
  await layout();
  if (on && taken.field) {
    if (form.kind === 'call') await picked(form.fields.find((f) => f.key === taken.field), on.id);
    else { recordName = String(ctx.record.name || ''); card.setRecord(recordName || row.label, facts(on)); }
    await showFacts(on.id);
  }
}
