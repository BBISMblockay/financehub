// SILO builds: the pure core shared by silo-chat (drafting), silo-build-run
// (the schedule) and the canvas (v2/silo-build-core.mjs is a VERBATIM copy,
// pinned by scripts/tests/silo-build-core.test.mjs).
//
// A build's grid has typed columns. A column with `field` comes from the
// build's source and is refreshed by it; a column without one is the
// person's own and survives every refresh, matched row to row by `_key`.
//
// The person's own column may carry a `start` (what a new row begins with) or
// a `fill` (what SILO writes there from the row). A grid read from a connected
// app may carry a `detail`: a second read, by the row's key, for its full text.
// A row waiting for either carries `_due` ({ n: tries, cols? }); `_full` is
// that text, `_ai` what SILO wrote by column, `_miss` why it could not.

export const COLUMN_TYPES = ['text', 'money', 'number', 'percent', 'date', 'choice', 'person', 'checkbox', 'link', 'record'];
export const BLOCK_TYPES = ['kpi', 'line', 'bars', 'table', 'grid', 'checklist', 'notes', 'what_if'];
export const CADENCES = ['weekdays', 'daily', 'monday', 'month_first'];
export const SCHEDULE_MODES = ['refresh', 'append'];
export const ROWS_MAX = 2000;
export const COLUMNS_MAX = 24;
export const FULL_MAX = 6000;
export const FILL_LIMIT = 25;
export const TRIES_MAX = 3;
const BYTES_MAX = 850000;
const MARKS = ['_source', '_manual', '_link', '_full', '_ai', '_due', '_miss'];

const MAX_DEPTH = 6;
const ID_KEY = /^(?:id|uuid|key|identifier|threadId|thread_id|messageId|message_id|number|slug)$/;

const text = (v, n) => typeof v === 'string' ? Array.from(v.trim()).slice(0, n).join('') : '';

/** A dotted path into an object: "payload.headers.0.value"; `last` is a list's last. */
export function pick(obj, path) {
  if (!path || typeof path !== 'string') return undefined;
  let cur = obj;
  for (const part of path.split('.').slice(0, 8)) {
    if (cur == null || typeof cur !== 'object') return undefined;
    const at = part === 'last' && Array.isArray(cur) ? cur.length - 1 : part;
    if (!Object.hasOwn(cur, at)) return undefined;
    cur = cur[at];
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
 * A new row begins with its columns' starting values and, where the grid has
 * something for SILO to fill or read in full, waits for that.
 * Returns the rows and how many were new.
 */
export function mergeRows(current, incoming, columns, mode = 'refresh', detail = null) {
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
      adds.push(newRow(row, columns, detail)); added += 1;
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
    if (was) for (const k of ['_full', '_ai', '_due', '_miss']) if (k in was) row[k] = was[k];
    out.push(was ? row : newRow(row, columns, detail)); used.add(String(r._key));
  }
  for (const r of now) if (r._manual && !used.has(String(r._key))) out.push(r);
  return { rows: out.slice(0, ROWS_MAX), added };
}

const blank = (v) => v === undefined || v === null || v === '';

/** Whether a grid's rows have anything for SILO to read or write. */
export function needsFill(columns, detail) { return !!detail || (columns || []).some((c) => c.fill); }

/** A row as it begins: its columns' starting values, and what it waits for. */
export function newRow(row, columns, detail = null) {
  const out = { ...row };
  for (const c of columns || []) if (c.start !== undefined && blank(out[c.name])) out[c.name] = c.start;
  // Without a key of its own a row cannot be found again.
  if (needsFill(columns, detail) && !out._manual && !/^#\d+$/.test(String(out._key))) out._due = { n: 0 };
  return out;
}

/** Rows already there, asked to be filled: a starting value goes in now, a
 *  filled column waits for SILO. Only blank cells. Returns how many rows. */
export function askFill(rows, columns, names) {
  const want = (columns || []).filter((c) => (names || []).includes(c.name) && (c.fill || c.start !== undefined));
  let n = 0;
  const out = (rows || []).map((r) => {
    const cols = want.filter((c) => blank(r[c.name]));
    if (!cols.length) return r;
    n += 1;
    const row = { ...r };
    for (const c of cols) if (c.start !== undefined) row[c.name] = c.start;
    const fill = cols.filter((c) => c.fill).map((c) => c.name);
    if (!fill.length) return row;
    delete row._miss;
    // One still waiting for everything keeps waiting for everything.
    row._due = r._due && !r._due.cols ? { n: 0 } : { n: 0, cols: [...new Set([...((r._due && r._due.cols) || []), ...fill])] };
    return row;
  });
  return { rows: out, asked: n };
}

/** The rows waiting for SILO, fewest tries first so one bad row never holds up the rest. */
export function dueRows(rows, limit = FILL_LIMIT) {
  return (rows || []).filter((r) => r && r._due).sort((a, b) => (a._due.n || 0) - (b._due.n || 0)).slice(0, limit);
}

/** A value SILO may write in a column, or undefined when it is not one. */
export function fillValue(col, value) {
  if (value === null || value === undefined) return undefined;
  if (col.type === 'checkbox') return value === true || value === 'true' ? true : undefined;
  if (col.type === 'money' || col.type === 'number' || col.type === 'percent') {
    const n = typeof value === 'number' ? value : /^-?[\d,]*\.?\d+$/.test(String(value).trim()) ? Number(String(value).replace(/,/g, '')) : NaN;
    return Number.isFinite(n) ? n : undefined;
  }
  const said = text(String(value), 300);
  if (!said) return undefined;
  if (col.type === 'date') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(said);
    const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d && d.toISOString().slice(0, 10) === said ? said : undefined;
  }
  if (col.type === 'choice') return (col.options || []).find((o) => o.toLowerCase() === said.toLowerCase());
  if (col.type === 'link') return /^https:\/\/[^\s]+$/i.test(said) ? said : undefined;
  return said;
}

/** What one fill found, laid over the rows as they are now. It is matched by
 *  key, goes only in a cell still blank, and is remembered as SILO's. */
export function applyFill(rows, columns, patches) {
  const fills = (columns || []).filter((c) => c.fill);
  let filled = 0;
  const out = (rows || []).map((r) => {
    const p = r._due && patches && Object.hasOwn(patches, String(r._key)) ? patches[String(r._key)] : null;
    if (!p) return r;
    const row = { ...r };
    if (typeof p.full === 'string' && p.full) row._full = p.full.slice(0, FULL_MAX);
    let wrote = false;
    for (const c of fills) {
      if (r._due.cols && !r._due.cols.includes(c.name)) continue;
      const v = p.cells ? fillValue(c, p.cells[c.name]) : undefined;
      if (v === undefined || !blank(row[c.name])) continue;
      row[c.name] = v; row._ai = { ...row._ai, [c.name]: v }; wrote = true;
    }
    if (wrote) filled += 1;
    if (Number.isInteger(p.n) && p.n < TRIES_MAX) row._due = { ...row._due, n: p.n };
    else { delete row._due; if (Number.isInteger(p.n)) row._miss = text(p.why, 120) || 'Could not be read'; else delete row._miss; }
    return row;
  });
  return { rows: fitRows(out), filled };
}

/** Whether what a cell holds is still what SILO wrote there. */
export function siloWrote(row, name) { return !!(row && row._ai && !blank(row[name]) && row._ai[name] === row[name]); }

/** The stored rows stay under the size a build may hold: the oldest full texts
 *  go first, since they can be read again. */
export function fitRows(rows, max = BYTES_MAX) {
  const size = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
  let total = size(rows);
  if (total <= max) return rows;
  const out = rows.slice();
  for (let i = out.length - 1; i >= 0 && total > max; i--) {
    if (!out[i]._full) continue;
    total -= size(out[i]._full) + 9;
    const { _full, ...rest } = out[i]; out[i] = rest;
  }
  return out;
}

/** The rows' order on screen, as indexes: what is over sits last, blanks last
 *  within the rest, a choice in the order of its options. */
export function sortedIndexes(rows, columns, sort, over = () => false) {
  const all = (rows || []).map((_, i) => i);
  const col = sort && (columns || []).find((c) => c.name === sort.column);
  if (!col) return all;
  const value = (r) => {
    const v = r[col.name];
    if (blank(v)) return null;
    if (col.type === 'choice') { const at = (col.options || []).indexOf(v); return at < 0 ? 99 : at; }
    if (col.type === 'checkbox') return v === true || v === 'true' ? 1 : 0;
    if (col.type === 'money' || col.type === 'number' || col.type === 'percent') { const n = Number(v); return Number.isFinite(n) ? n : null; }
    if (/^\d{4}-\d{2}-\d{2}/.test(String(v))) return String(v);
    if (col.type === 'date') { const t = Date.parse(v); return Number.isNaN(t) ? null : new Date(t).toISOString(); }
    return String(v);
  };
  const by = all.map((i) => ({ i, v: value(rows[i]), done: over(rows[i]) ? 1 : 0 }));
  const way = sort.dir === 'desc' ? -1 : 1;
  by.sort((a, b) => a.done - b.done || (a.v === null) - (b.v === null) ||
    (a.v === null ? 0 : way * (typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { numeric: true, sensitivity: 'base' }))) || a.i - b.i);
  return by.map((x) => x.i);
}

export function cleanSort(raw, columns) {
  const column = text(raw?.column, 40);
  return (columns || []).some((c) => c.name === column) ? { column, dir: raw.dir === 'desc' ? 'desc' : 'asc' } : null;
}

/** The second read a grid may make for one row: a tool of the grid's own
 *  connection, the argument that takes the row's key, and where its text is. */
export function cleanDetail(raw) {
  const tool = text(raw?.tool, 120), argument = text(raw?.argument, 60), path = text(raw?.text, 120);
  if (!tool || !/^[A-Za-z_][\w-]*$/.test(argument) || !FIELD.test(path)) return null;
  const rest = raw.arguments && typeof raw.arguments === 'object' && !Array.isArray(raw.arguments) ? Object.fromEntries(Object.entries(raw.arguments).filter(([k]) => k !== argument)) : {};
  return { tool, argument, text: path, ...(Object.keys(rest).length && JSON.stringify(rest).length <= 2000 ? { arguments: rest } : {}) };
}

/** The arguments of one row's second read. */
export function detailArguments(detail, key) { return { ...(detail.arguments || {}), [detail.argument]: String(key) }; }

/** The full text in what a second read returned; '' when there is none. */
export function detailText(reply, detail) {
  let value = reply?.structured;
  if (value == null) { try { value = JSON.parse(reply?.text || 'null'); } catch { value = null; } }
  const v = pick(value, detail.text);
  return typeof v === 'string' ? readableText(v).slice(0, FULL_MAX) : '';
}

/** Text as a person reads it: a web page's markup goes, its lines stay. */
export function readableText(raw) {
  let t = String(raw || '').replace(/\r\n?/g, '\n');
  if (/<(?:html|body|div|p|br|table|span)\b[^>]*>/i.test(t)) {
    t = t.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(?:p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  }
  return t.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const SIGN_OFF = /^(?:best|thanks|thank you|many thanks|thanks again|regards|(?:kind|best|warm) regards|sincerely|cheers|sent from my .{1,40}|get outlook for .{1,20})[,.!]*$/i;
/** A message in three parts: what it says, its signature, and earlier replies.
 *  Nothing is dropped: with no words above a fold, the whole stays as it is. */
export function splitMessage(raw) {
  const lines = String(raw || '').split('\n');
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim(), pair = l + ' ' + (lines[i + 1] || '').trim();
    if (/^On .{5,240} wrote:$/.test(l) || (/^On /.test(l) && /^On .{5,240} wrote:$/.test(pair)) || /^-{2,}\s*(?:original|forwarded) message/i.test(l) || /^>/.test(l) ||
      (/^\*?From:\*? .+/.test(l) && lines.slice(i + 1, i + 5).some((x) => /^\*?(?:Sent|Date|To|Subject):/.test(x.trim())))) { end = i; break; }
  }
  if (!lines.slice(0, end).some((l) => l.trim())) end = lines.length;
  let sign = end;
  const said = lines.slice(0, end).map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  for (const i of said) if (/^--\s*$/.test(lines[i]) && i > said[0]) { sign = i; break; }
  if (sign === end) for (const i of said.slice(-10)) if (SIGN_OFF.test(lines[i].trim()) && i > said[0]) { sign = i; break; }
  const part = (a, b) => lines.slice(a, b).join('\n').trim();
  return { body: part(0, sign), signature: part(sign, end), earlier: part(end, lines.length) };
}

/** Keep values across a column rename (`from`) and drop removed columns' cells. */
export function reshapeRows(rows, columns) {
  const names = new Set((columns || []).map((c) => c.name));
  const now = (name) => { const c = (columns || []).find((x) => x.name === name) || (columns || []).find((x) => x.from === name); return c && c.name; };
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const out = { _key: r._key };
    for (const k of MARKS) if (k in r) out[k] = r[k];
    if (out._ai) { out._ai = Object.fromEntries(Object.entries(out._ai).map(([n, v]) => [now(n), v]).filter(([n]) => n)); if (!Object.keys(out._ai).length) delete out._ai; }
    if (out._due && out._due.cols) { const cols = out._due.cols.map(now).filter(Boolean); if (cols.length) out._due = { ...out._due, cols }; else delete out._due; }
    for (const c of columns || []) {
      if (c.name in r) out[c.name] = r[c.name];
      else if (c.from && c.from in r) out[c.name] = r[c.from];
      else out[c.name] = '';
    }
    for (const k of Object.keys(out)) if (!k.startsWith('_') && !names.has(k)) delete out[k];
    return out;
  });
}

const FIELD = /^[A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+){0,7}$/;
/** A column as stored: name, type, and its source field or choice options; on
 *  the person's own column, what a new row starts with or what SILO fills in. */
export function cleanColumn(raw) {
  const name = text(raw?.name, 40);
  if (!name || name.startsWith('_')) return null;
  // Choices make a choice column, whatever it was called ("dropdown", "text").
  const listed = Array.isArray(raw?.options) && raw.options.some((o) => text(o, 40));
  const type = listed && (raw.type === 'text' || !COLUMN_TYPES.includes(raw.type)) || /^(dropdown|select|status)$/i.test(raw?.type || '') ? 'choice'
    : COLUMN_TYPES.includes(raw?.type) ? raw.type : 'text';
  const col = { name, type };
  const field = text(raw?.field, 120);
  if (field && FIELD.test(field)) col.field = field;
  if (type === 'choice') {
    const opts = (Array.isArray(raw?.options) ? raw.options : []).map((o) => text(o, 40)).filter(Boolean);
    col.options = [...new Set(opts)].slice(0, 12);
    if (!col.options.length) col.options = ['Open', 'Done'];
  }
  const fill = col.field ? '' : text(raw?.fill, 300);
  if (fill) col.fill = fill;
  else if (!col.field) { const start = fillValue(col, raw?.start); if (start !== undefined) col.start = start; }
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
