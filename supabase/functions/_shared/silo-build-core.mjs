// SILO builds: the pure core shared by silo-chat (drafting), silo-build-run
// (the schedule) and the canvas (v2/silo-build-core.mjs is a VERBATIM copy,
// pinned by scripts/tests/silo-build-core.test.mjs).
//
// A build's grid has typed columns. A column with `field` comes from the
// build's source and is refreshed by it; a column without one is the
// person's own and survives every refresh, matched row to row by `_key`.

export const COLUMN_TYPES = ['text', 'money', 'number', 'percent', 'date', 'choice', 'person', 'checkbox', 'link', 'record'];
export const BLOCK_TYPES = ['kpi', 'line', 'bars', 'table', 'grid', 'checklist', 'notes', 'what_if'];
export const CADENCES = ['weekdays', 'daily', 'monday', 'month_first'];
export const SCHEDULE_MODES = ['refresh', 'append'];
export const ROWS_MAX = 2000;
export const COLUMNS_MAX = 24;

const MAX_DEPTH = 6;
const ID_KEY = /^(?:id|uuid|key|identifier|threadId|thread_id|messageId|message_id|number|slug)$/;

const text = (v, n) => typeof v === 'string' ? Array.from(v.trim()).slice(0, n).join('') : '';

/** A dotted path into an object: "payload.headers.0.value". */
export function pick(obj, path) {
  if (!path || typeof path !== 'string') return undefined;
  let cur = obj;
  for (const part of path.split('.').slice(0, 8)) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (!Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/** A cell as the grid stores it: scalars only, text capped. */
export function cell(value) {
  if (value == null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 2000 ? value.slice(0, 2000) : value;
  if (Array.isArray(value)) return value.map(cell).filter((v) => v !== '').join(', ').slice(0, 2000);
  if (typeof value === 'object') {
    for (const k of ['name', 'title', 'label', 'value', 'email', 'text']) if (typeof value[k] === 'string') return cell(value[k]);
    return '';
  }
  return '';
}

/** The first array of objects in a result, breadth first, or the one at `path`. */
export function findRows(structured, path) {
  if (path) {
    const at = pick(structured, path);
    return Array.isArray(at) ? at.filter((r) => r && typeof r === 'object' && !Array.isArray(r)) : [];
  }
  if (Array.isArray(structured)) return structured.filter((r) => r && typeof r === 'object' && !Array.isArray(r));
  const queue = [[structured, 0]];
  while (queue.length) {
    const [node, depth] = queue.shift();
    if (!node || typeof node !== 'object' || depth > MAX_DEPTH) continue;
    for (const value of Object.values(node)) {
      if (Array.isArray(value) && value.some((r) => r && typeof r === 'object' && !Array.isArray(r))) {
        return value.filter((r) => r && typeof r === 'object' && !Array.isArray(r));
      }
      if (value && typeof value === 'object') queue.push([value, depth + 1]);
    }
  }
  return [];
}

// Reads which replace existing data must distinguish a real empty collection
// from an unreadable or ambiguous result. Draft previews may still use findRows.
// A refusal of the answer's shape, worded for the person; the runner records
// its message as the run's note.
const shapeError = (message) => Object.assign(new Error(message), { silo_build_core: true });
const rowObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
export function requireRowArray(value) {
  if (!Array.isArray(value) || !value.every(rowObject)) {
    throw shapeError('The source did not return a recognizable row collection; existing rows were kept.');
  }
  return value;
}

// allowEmpty: the caller only ADDS rows (a build in append mode), so an answer
// that is plainly empty -- Gmail's `{}` for "no matches" -- is zero new rows
// rather than a failure. Anything else without rows still fails, and
// replacing reads keep failing closed on `{}` too.
export function appResultRows(reply, path, { columns = [], key = null } = {}, { allowEmpty = false } = {}) {
  const validate = (rows) => {
    const valid = requireRowArray(rows);
    const fields = columns.filter((column) => column?.field).map((column) => column.field);
    if (valid.length && ((fields.length && !valid.every(row => fields.every(field => pick(row, field) !== undefined))) ||
        (key && valid.some(row => { const v = pick(row, key); return v == null || v === ''; })))) {
      throw shapeError('The source did not return the expected grid fields; existing rows were kept.');
    }
    return valid;
  };
  let value = reply?.structured;
  if (value == null) {
    try { value = JSON.parse(reply?.text || 'null'); }
    catch { value = null; }
  }
  if (path) return validate(pick(value, path));
  if (Array.isArray(value)) return validate(value);
  // Match the draft's breadth-first discovery, but an unaddressed empty
  // nested array does not establish which collection is empty.
  const queue = [[value, 0]];
  while (queue.length) {
    const [node, depth] = queue.shift();
    if (!node || typeof node !== 'object' || depth > MAX_DEPTH) continue;
    for (const item of Object.values(node)) {
      if (Array.isArray(item) && item.some(rowObject)) return validate(item);
      if (item && typeof item === 'object') queue.push([item, depth + 1]);
    }
  }
  // Only an answer that is unambiguously empty: `{}`, or nothing but empty
  // lists ({ threads: [] }). Any other value means the shape is wrong.
  if (allowEmpty && rowObject(value) && Object.values(value).every((v) => Array.isArray(v) && v.length === 0)) return [];
  return requireRowArray(null);
}

function keyOf(obj, key) {
  const explicit = key ? pick(obj, key) : undefined;
  if (explicit != null && explicit !== '') return String(explicit).slice(0, 200);
  for (const [k, v] of Object.entries(obj)) {
    if (ID_KEY.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v) !== '') return String(v).slice(0, 200);
  }
  return null;
}

/**
 * Grid rows from a source's rows (an app result's objects, or SQL rows).
 * Rows with no key get a positional one, so a refresh still lines them up.
 */
export function rowsFromSource(sourceRows, { columns = [], key = null, source = null } = {}) {
  const out = [];
  const seen = new Set();
  for (const [i, obj] of (Array.isArray(sourceRows) ? sourceRows : []).entries()) {
    if (!obj || typeof obj !== 'object') continue;
    if (out.length >= ROWS_MAX) break;
    let k = keyOf(obj, key) ?? ('#' + i);
    if (seen.has(k)) continue;
    seen.add(k);
    const row = { _key: k, ...(source ? { _source: source } : {}) };
    for (const c of columns) if (c.field) row[c.name] = cell(pick(obj, c.field));
    out.push(row);
  }
  return out;
}

/**
 * Put a source's fresh rows into the grid.
 *   refresh: the source's rows in its order; the person's own columns stay
 *            on the row with the same key; rows the person added stay last.
 *   append:  everything already there stays as it is; only keys never seen
 *            are added, at the top (newest first). A source cell still empty
 *            on a row the source returns (a column added since) is filled.
 * Returns the rows and how many were new.
 */
export function mergeRows(current, incoming, columns, mode = 'refresh') {
  const now = Array.isArray(current) ? current.filter((r) => r && typeof r === 'object') : [];
  const fresh = Array.isArray(incoming) ? incoming : [];
  const byKey = new Map(now.filter((r) => r._key != null).map((r) => [String(r._key), r]));
  const own = (columns || []).filter((c) => !c.field).map((c) => c.name);
  let added = 0;
  if (mode === 'append') {
    const adds = [];
    const sourced = (columns || []).filter((c) => c.field).map((c) => c.name);
    const filled = new Map();
    for (const r of fresh) {
      const was = byKey.get(String(r._key));
      if (was) {
        const blank = sourced.filter((n) => (was[n] ?? '') === '' && (r[n] ?? '') !== '');
        if (blank.length) filled.set(was, { ...was, ...Object.fromEntries(blank.map((n) => [n, r[n]])) });
        continue;
      }
      const row = { ...r };
      for (const n of own) if (!(n in row)) row[n] = '';
      adds.push(row); added += 1;
    }
    return { rows: [...adds, ...now.map((r) => filled.get(r) || r)].slice(0, ROWS_MAX), added };
  }
  const out = [];
  const used = new Set();
  for (const r of fresh) {
    const was = byKey.get(String(r._key));
    if (!was) added += 1;
    const row = { ...r };
    for (const n of own) row[n] = was && n in was ? was[n] : (row[n] ?? '');
    out.push(row); used.add(String(r._key));
  }
  for (const r of now) if (r._manual && !used.has(String(r._key))) out.push(r);
  return { rows: out.slice(0, ROWS_MAX), added };
}

/** Keep values across a column rename (`from`) and drop removed columns' cells. */
export function reshapeRows(rows, columns) {
  const names = new Set((columns || []).map((c) => c.name));
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const out = { _key: r._key };
    for (const k of ['_source', '_manual', '_link']) if (k in r) out[k] = r[k];
    for (const c of columns || []) {
      if (c.name in r) out[c.name] = r[c.name];
      else if (c.from && c.from in r) out[c.name] = r[c.from];
      else out[c.name] = '';
    }
    for (const k of Object.keys(out)) if (!k.startsWith('_') && !names.has(k)) delete out[k];
    return out;
  });
}

/** A column as stored: name, type, and its source field or choice options. */
export function cleanColumn(raw) {
  const name = text(raw?.name, 40);
  if (!name || name.startsWith('_')) return null;
  // Choices make a choice column, whatever it was called ("dropdown", "text").
  const listed = Array.isArray(raw?.options) && raw.options.some((o) => text(o, 40));
  const type = listed && (raw.type === 'text' || !COLUMN_TYPES.includes(raw.type)) || /^(dropdown|select|status)$/i.test(raw?.type || '') ? 'choice'
    : COLUMN_TYPES.includes(raw?.type) ? raw.type : 'text';
  const col = { name, type };
  const field = text(raw?.field, 120);
  if (field && /^[A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+){0,7}$/.test(field)) col.field = field;
  if (type === 'choice') {
    const opts = (Array.isArray(raw?.options) ? raw.options : []).map((o) => text(o, 40)).filter(Boolean);
    col.options = [...new Set(opts)].slice(0, 12);
    if (!col.options.length) col.options = ['Open', 'Done'];
  }
  const from = text(raw?.from, 40);
  if (from && from !== name) col.from = from;
  return col;
}

export function cleanSchedule(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!CADENCES.includes(raw.cadence)) return null;
  const at = typeof raw.at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.at) ? raw.at : '07:00';
  return { cadence: raw.cadence, at, mode: SCHEDULE_MODES.includes(raw.mode) ? raw.mode : 'refresh' };
}

/** "Every weekday 7:00 AM · adds new rows" */
export function scheduleLabel(s) {
  if (!s) return '';
  const when = { weekdays: 'Every weekday', daily: 'Every day', monday: 'Every Monday', month_first: 'The 1st of each month' }[s.cadence] || 'Scheduled';
  const [h, m] = String(s.at || '07:00').split(':').map(Number);
  const t = ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM');
  return when + ' ' + t + (s.mode === 'append' ? ' · adds new rows' : ' · refreshes');
}
