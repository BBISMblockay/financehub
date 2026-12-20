// The canvas create review. The form is the catalog row's own declaration
// (silo_action_capabilities.inputs with "x-silo-create", 20261220010000), so
// a new create is a row, not code here. Nothing is written until the person
// presses Create; beacon_create_record() inserts as them, checks what their
// catalog offers, keeps a receipt, and returns the first record again for a
// retried request, so a lost answer is safe to retry.
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const COL = /^[a-z_][a-z0-9_]{0,62}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function createForm(row) {
  const inputs = row?.inputs;
  const props = inputs && inputs['x-silo-create'] === true && inputs.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return null;
  const required = new Set(Array.isArray(inputs.required) ? inputs.required : []);
  const fields = [];
  // jsonb does not keep key order, so the row names it ("x-order").
  const order = Array.isArray(inputs['x-order']) ? inputs['x-order'] : [];
  const keys = Object.keys(props).sort((a, b) => (order.indexOf(a) + 1 || 1e3) - (order.indexOf(b) + 1 || 1e3));
  for (const key of keys) {
    const p = props[key];
    if (!COL.test(key) || !p || typeof p !== 'object') return null;
    const rec = p['x-record'];
    if (rec && !(COL.test(rec.table || '') && COL.test(rec.find_by || ''))) return null;
    const options = Array.isArray(p.enum) ? p.enum.map((value, i) => ({ value: String(value),
      label: String(Array.isArray(p['x-enumLabels']) && p['x-enumLabels'][i] || value) })) : null;
    fields.push({ key, title: String(p.title || key), required: required.has(key),
      kind: rec ? 'record' : options ? 'choice' : p.format === 'date' ? 'date' : 'text',
      max: Number.isInteger(p.maxLength) ? p.maxLength : 5000, options, record: rec || null,
      fallback: typeof p.default === 'string' ? p.default : '' });
  }
  return fields.length ? fields : null;
}

// What the person still has to give, in form order.
export function stillNeeded(fields, values) {
  return fields.filter((f) => {
    const v = String(values[f.key] ?? '').trim();
    if (!v) return f.required;
    if (f.kind === 'record') return !ID.test(v);
    if (f.kind === 'date') return !DAY.test(v);
    if (f.kind === 'choice') return !f.options.some((o) => o.value === v);
    return v.length > f.max;
  }).map((f) => f.title);
}

// Only declared, non-empty values go to the database.
export function createPayload(fields, values) {
  const out = {};
  for (const f of fields) {
    const v = String(values[f.key] ?? '').trim();
    if (v) out[f.key] = v;
  }
  return out;
}

const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

export async function findRecords(ctx, record, name) {
  let q = ctx.db.from(record.table).select('id,' + record.find_by).eq('company_entity_id', ctx.companyId);
  const term = String(name || '').trim().slice(0, 160);
  if (term) q = q.ilike(record.find_by, '%' + likeEscape(term) + '%');
  const { data, error } = await q.order(record.find_by, { ascending: true }).limit(25);
  if (error || !Array.isArray(data)) throw Error('Could not look that up.');
  return data.filter((r) => ID.test(r?.id || '')).map((r) => ({ id: r.id, name: String(r[record.find_by] ?? '') }));
}

export async function mountRecordCreate(root, ctx, { capability, fields: said = {} } = {}) {
  const d = root.ownerDocument;
  const node = (tag, text = '', cls = '') => { const n = d.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
  const status = node('p', 'Opening…', 'tc-muted'); status.setAttribute('role', 'status');
  root.replaceChildren(status);
  const { data: row, error } = await ctx.db.from('silo_action_capabilities')
    .select('capability,label,inputs,page_href').eq('capability', capability).maybeSingle();
  const fields = !error && row ? createForm(row) : null;
  if (!fields) { status.textContent = 'This create is not available here. Nothing was saved.'; return; }

  const panel = node('section', '', 'tc-sheet tc-native-work');
  panel.setAttribute('data-native-work', 'record_create');
  panel.append(node('h2', row.label, 'tc-headline'));
  const grid = node('div', '', 'tc-tracker-controls');
  const values = {};
  const controls = [];
  for (const f of fields) {
    const label = node('label', f.title + (f.required ? ' *' : ''));
    const given = typeof said[f.key] === 'string' ? said[f.key].slice(0, f.max) : '';
    let input;
    if (f.kind === 'choice') {
      input = node('select');
      input.append(Object.assign(node('option', 'Choose'), { value: '' }));
      for (const o of f.options) input.append(Object.assign(node('option', o.label), { value: o.value }));
      input.value = f.options.some((o) => o.value === given) ? given : '';
    } else if (f.kind === 'record') {
      input = node('select');
      input.setAttribute('aria-label', f.title);
      const search = node('input'); search.type = 'search'; search.maxLength = 160; search.value = given;
      search.setAttribute('aria-label', 'Find ' + f.title.toLowerCase());
      const find = node('button', 'Find', 'bcn-btn bcn-btn--ghost'); find.type = 'button';
      // The person always picks the linked record themselves: nothing is
      // chosen for them, a search they change clears what was picked, and an
      // older, slower answer never replaces a newer one.
      let seq = 0;
      const clear = (text) => {
        input.replaceChildren(Object.assign(node('option', text), { value: '' }));
        input.value = ''; values[f.key] = '';
      };
      const load = async () => {
        const mine = ++seq;
        clear('Looking up…'); refresh();
        let rows;
        try { rows = await findRecords(ctx, f.record, search.value); }
        catch (e) { if (mine === seq) { clear(e.message); refresh(); } return; }
        if (mine !== seq) return;
        clear(rows.length ? 'Choose ' + f.title.toLowerCase() : 'No match');
        for (const r of rows) input.append(Object.assign(node('option', r.name), { value: r.id }));
        refresh();
      };
      search.addEventListener('input', () => { seq += 1; clear('Find ' + f.title.toLowerCase()); refresh(); });
      find.addEventListener('click', load);
      label.append(search, find);
      controls.push(load);
    } else {
      input = node(f.max > 300 ? 'textarea' : 'input');
      if (f.kind === 'date') input.type = 'date';
      else if (input.tagName === 'INPUT') input.type = 'text';
      input.maxLength = f.max;
      input.value = given || f.fallback;
    }
    input.name = f.key;
    values[f.key] = input.value;
    const sync = () => { values[f.key] = input.value; refresh(); };
    input.addEventListener('input', sync); input.addEventListener('change', sync);
    label.append(input);
    grid.append(label);
  }
  const needs = node('p', '', 'tc-muted'); needs.setAttribute('aria-live', 'polite');
  const actions = node('div', '', 'tc-row');
  const create = node('button', 'Create', 'bcn-btn bcn-btn--primary'); create.type = 'button';
  const open = node('a', 'Open page', 'bcn-btn bcn-btn--ghost');
  open.href = row.page_href || '#'; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.hidden = !row.page_href;
  actions.append(create, open);
  const result = node('p', '', 'tc-muted'); result.setAttribute('role', 'status');
  panel.append(grid, needs, actions, result);
  root.replaceChildren(panel);

  let request = crypto.randomUUID();
  let busy = false, done = false;
  function refresh() {
    const missing = stillNeeded(fields, values);
    needs.textContent = missing.length ? 'Needs: ' + missing.join(', ') : '';
    create.disabled = busy || done || missing.length > 0;
  }
  create.addEventListener('click', async () => {
    if (busy || done || stillNeeded(fields, values).length) return;
    busy = true; refresh(); result.textContent = 'Creating…';
    try {
      const res = await ctx.db.rpc('beacon_create_record', { p_capability: capability,
        p_values: createPayload(fields, values), p_request: request });
      if (ctx.isCurrent && !ctx.isCurrent()) return;
      if (res.error || !res.data || !ID.test(res.data.id || '')) throw Error(res.error?.message || 'Not confirmed. Press Create again: it will not make a second one.');
      done = true;
      result.textContent = 'Created · ' + (res.data.title || row.label);
      for (const el of grid.querySelectorAll('input,select,textarea,button')) el.disabled = true;
    } catch (e) {
      // The same request id is kept, so pressing again cannot make a second record.
      result.textContent = e.message || 'Not confirmed. Press Create again: it will not make a second one.';
    } finally { busy = false; refresh(); }
  });
  refresh();
  for (const load of controls) void load();
}
