// The canvas edit review: the create review's twin for an existing record.
// The form and how to pick the record are the catalog row's own declaration
// (inputs with "x-silo-edit" and "x-target", 20261220030000). The person picks
// the record, sees what it holds, checks the suggested text and presses Save;
// beacon_edit_record() saves only if the record still holds what they saw.
import { createForm, stillNeeded } from './beacon-record-create.mjs?v=pick-explicit';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const COL = /^[a-z_][a-z0-9_]{0,62}$/;

export function editForm(row) {
  const inputs = row?.inputs;
  const t = inputs && inputs['x-silo-edit'] === true && inputs['x-target'];
  if (!t || typeof t !== 'object' || !COL.test(t.find_by || '') || (t.order && !COL.test(t.order))) return null;
  const show = Array.isArray(t.show) ? t.show.filter((c) => COL.test(c)) : [];
  const where = t.where && typeof t.where === 'object' && !Array.isArray(t.where) ? t.where : {};
  if (Object.keys(where).some((k) => !COL.test(k))) return null;
  // Same property reader as the create form; an edit never links records.
  const fields = createForm({ inputs: { ...inputs, 'x-silo-create': true } });
  if (!fields || fields.some((f) => f.kind === 'record')) return null;
  return { fields, target: { find_by: t.find_by, show, where, order: t.order || null } };
}

const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

// The newest 25 records, or, with a search, the 25 whose name holds it: the
// database filters, so an older record is found by its name.
export async function listTargets(ctx, table, form, term = '') {
  const cols = ['id', form.target.find_by, ...form.target.show, ...form.fields.map((f) => f.key)];
  let q = ctx.db.from(table).select([...new Set(cols)].join(',')).eq('company_entity_id', ctx.companyId);
  for (const [k, v] of Object.entries(form.target.where)) q = q.eq(k, v);
  const t = String(term || '').trim().slice(0, 160);
  if (t && form.target.find_by !== 'id') q = q.ilike(form.target.find_by, '%' + likeEscape(t) + '%');
  if (form.target.order) q = q.order(form.target.order, { ascending: false });
  const { data, error } = await q.limit(25);
  if (error || !Array.isArray(data)) throw Error('Could not load these records.');
  return data.filter((r) => ID.test(r?.id || ''));
}

// Rows the person named come first; the person always picks one themselves.
export function orderTargets(rows, form, name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return rows.slice();
  const named = (r) => String(r[form.target.find_by] ?? '').toLowerCase().includes(n);
  return [...rows.filter(named), ...rows.filter((r) => !named(r))];
}

// The record picker of the edit and delete reviews. The person searches and
// picks; nothing is picked for them, a changed search clears the pick, and an
// older lookup never replaces a newer one. onRows(rows) gets each newest
// answer; onClear() runs whenever the pick is dropped.
export function targetPicker({ node, ctx, table, form, initial = '', label = 'Record', onRows, onClear }) {
  const search = node('input'); search.type = 'search'; search.maxLength = 160; search.value = initial;
  search.setAttribute('aria-label', 'Find ' + label.toLowerCase());
  const find = node('button', 'Find', 'bcn-btn bcn-btn--ghost'); find.type = 'button';
  const picker = node('select'); picker.setAttribute('aria-label', label);
  const wrap = node('div', '', 'tc-row'); wrap.append(search, find, picker);
  let seq = 0;
  const clear = (text) => { picker.replaceChildren(Object.assign(node('option', text), { value: '' })); picker.value = ''; onClear(); };
  const load = async () => {
    const mine = ++seq;
    clear('Looking up…');
    let rows;
    try { rows = await listTargets(ctx, table, form, search.value); }
    catch (e) { if (mine === seq) clear(e.message); return; }
    if (mine !== seq) return;
    clear(rows.length ? 'Choose' : 'No match');
    for (const r of orderTargets(rows, form, search.value)) {
      const extra = form.target.show.map((c) => r[c]).filter(Boolean).join(' · ');
      picker.append(Object.assign(node('option', String(r[form.target.find_by] ?? 'Untitled') + (extra ? ' · ' + extra : '')), { value: r.id }));
    }
    onRows(rows);
  };
  search.addEventListener('input', () => { seq += 1; clear('Find ' + label.toLowerCase()); });
  find.addEventListener('click', load);
  return { el: wrap, picker, load };
}

export async function mountRecordEdit(root, ctx, { capability, name, fields: said = {} } = {}) {
  const d = root.ownerDocument;
  const node = (tag, text = '', cls = '') => { const n = d.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
  const status = node('p', 'Opening…', 'tc-muted'); status.setAttribute('role', 'status');
  root.replaceChildren(status);
  const { data: row, error } = await ctx.db.from('silo_action_capabilities')
    .select('capability,label,inputs,service_ref,page_href').eq('capability', capability).maybeSingle();
  const form = !error && row && COL.test(row.service_ref || '') ? editForm(row) : null;
  if (!form) { status.textContent = 'This edit is not available here. Nothing was saved.'; return; }
  let rows = [];

  const panel = node('section', '', 'tc-sheet tc-native-work');
  panel.setAttribute('data-native-work', 'record_edit');
  panel.append(node('h2', row.label, 'tc-headline'));
  let ready = false;
  const target = targetPicker({ node, ctx, table: row.service_ref, form, initial: name || '',
    onRows: (r) => { rows = r; }, onClear: () => { rows = []; if (ready) fill(false); } });
  const picker = target.picker;
  const grid = node('div', '', 'tc-tracker-controls');
  const values = {};
  const inputs = {};
  for (const f of form.fields) {
    const label = node('label', f.title + (f.required ? ' *' : ''));
    const input = node(f.max > 300 ? 'textarea' : f.kind === 'choice' ? 'select' : 'input');
    if (f.kind === 'choice') for (const o of [{ value: '', label: 'Choose' }, ...f.options]) input.append(Object.assign(node('option', o.label), { value: o.value }));
    else if (input.tagName === 'INPUT') input.type = f.kind === 'date' ? 'date' : 'text';
    if (input.tagName === 'TEXTAREA') input.rows = 8;
    if (f.kind !== 'choice') input.maxLength = f.max;
    input.name = f.key;
    const sync = () => { values[f.key] = input.value; refresh(); };
    input.addEventListener('input', sync); input.addEventListener('change', sync);
    label.append(input); grid.append(label); inputs[f.key] = input;
  }
  const needs = node('p', '', 'tc-muted'); needs.setAttribute('aria-live', 'polite');
  const save = node('button', 'Save', 'bcn-btn bcn-btn--primary'); save.type = 'button';
  const open = node('a', 'Open page', 'bcn-btn bcn-btn--ghost');
  open.href = row.page_href || '#'; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.hidden = !row.page_href;
  const actions = node('div', '', 'tc-row'); actions.append(save, open);
  const result = node('p', '', 'tc-muted'); result.setAttribute('role', 'status');
  panel.append(target.el, grid, needs, actions, result);
  root.replaceChildren(panel);

  let request = crypto.randomUUID();
  let chosen = null, busy = false, done = false;
  function fill(useSaid) {
    chosen = rows.find((r) => r.id === picker.value) || null;
    request = crypto.randomUUID(); done = false; result.textContent = '';
    for (const f of form.fields) {
      const given = useSaid && typeof said[f.key] === 'string' ? said[f.key].slice(0, f.max) : null;
      inputs[f.key].value = given ?? String(chosen?.[f.key] ?? '');
      inputs[f.key].disabled = !chosen;
      values[f.key] = inputs[f.key].value;
    }
    refresh();
  }
  function changed() { return chosen ? form.fields.filter((f) => String(chosen[f.key] ?? '') !== values[f.key]) : []; }
  function refresh() {
    const missing = chosen ? stillNeeded(form.fields, values) : ['the record'];
    needs.textContent = missing.length ? 'Needs: ' + missing.join(', ') : changed().length ? '' : 'No changes yet';
    save.disabled = busy || done || missing.length > 0 || !changed().length;
  }
  // What was asked for fills in once the person has picked the record.
  let saidUsed = false;
  picker.addEventListener('change', () => {
    const use = !saidUsed && Boolean(picker.value);
    if (use) saidUsed = true;
    fill(use);
  });
  save.addEventListener('click', async () => {
    const diff = changed();
    if (busy || done || !chosen || !diff.length || stillNeeded(form.fields, values).length) return;
    const patch = {}, expect = {};
    for (const f of diff) { patch[f.key] = values[f.key]; expect[f.key] = chosen[f.key] ?? null; }
    busy = true; refresh(); result.textContent = 'Saving…';
    try {
      const res = await ctx.db.rpc('beacon_edit_record', { p_capability: capability, p_id: chosen.id,
        p_values: patch, p_expect: expect, p_request: request });
      if (ctx.isCurrent && !ctx.isCurrent()) return;
      if (res.error) throw Error(res.error.message || 'Not confirmed. Press Save again: it will not save twice.');
      if (res.data === null) { result.textContent = 'Not saved: it changed since you opened it, or you can’t edit it.'; return; }
      done = true;
      result.textContent = 'Saved · ' + (res.data.title || row.label);
      for (const f of diff) chosen[f.key] = values[f.key];
    } catch (e) {
      result.textContent = e.message || 'Not confirmed. Press Save again: it will not save twice.';
    } finally { busy = false; refresh(); }
  });
  ready = true;
  fill(false);
  await target.load();
}
