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
// A grid may also look for `replies`: an answer by email about each row
// (silo-reply-match.mjs), written in columns of its own and marked in `_ai`.
// A row waiting for either carries `_due` ({ n: tries, cols? }); `_full` is
// that text, `_ai` what SILO wrote by column, `_miss` why it could not, and
// `_look` which email a row's reply was last looked for by, and when. `_pick`
// is the bill or PO a person chose for a row, by id (v2/record-links.mjs), and
// `_checks` what they ticked before a payment (silo-build-brief.mjs).

export const COLUMN_TYPES = ['text', 'money', 'number', 'percent', 'date', 'choice', 'person', 'checkbox', 'link', 'record'];
export const BLOCK_TYPES = ['kpi', 'line', 'bars', 'table', 'grid', 'cards', 'checklist', 'notes', 'what_if', 'filters', 'brief', 'actions'];
export const CADENCES = ['weekdays', 'daily', 'monday', 'month_first'];
export const SCHEDULE_MODES = ['refresh', 'append'];
export const ROWS_MAX = 2000;
export const COLUMNS_MAX = 24;
export const FULL_MAX = 6000;
export const FILL_LIMIT = 25;
export const TRIES_MAX = 3;
const BYTES_MAX = 850000;
const MARKS = ['_source', '_manual', '_link', '_full', '_ai', '_due', '_miss', '_look', '_pick', '_checks'];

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
/** An app's list, page after page where the source asks for it (`pages`) and
 *  the app hands on a `nextPageToken`. `more`: it had more than that. */
export const PAGES_MAX = 5;
const saidBy = (got) => { if (got?.structured != null) return got.structured; try { return JSON.parse(got?.text || 'null'); } catch { return null; } };
export const nextPage = (got) => text(saidBy(got)?.nextPageToken, 2000);
export async function readPages(source, read, rowsOf) {
  const most = Number.isInteger(source.pages) ? Math.min(Math.max(source.pages, 1), PAGES_MAX) : 1, rows = [];
  let args = source.arguments || {};
  for (let page = 1; ; page++) {
    const got = await read(args);
    rows.push(...rowsOf(got));
    const next = most > 1 ? nextPage(got) : '';
    if (!next || page >= most) return { rows, more: !!next };
    args = { ...args, pageToken: next };
  }
}
export function appResultRows(reply, path, { columns = [], key = null } = {}, { allowEmpty = false, loose = false } = {}) {
  const validate = (rows) => {
    if (loose) return rows;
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
  if (path) {
    // Gmail leaves the list out where a page holds none: `{}`, with the next
    // page's token where there is one. Nothing else beside it, or it is not that.
    const list = pick(value, path);
    if (list === undefined && allowEmpty && rowObject(value) && Object.entries(value).every(([k, v]) => k === 'nextPageToken' ? typeof v === 'string' : Array.isArray(v) && !v.length)) return [];
    return validate(list);
  }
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

/** Could not be read: what its row says where its subject would be. */
export const UNREAD = 'Could not be read';
/**
 * A list's rows, one at a time: one bad entry never holds up the others.
 *   * without something the grid shows: its row, with that cell blank (`short`);
 *   * without the key it is known by, or no row at all: a row that says so
 *     (`unread`), known by its own content, so it is there once.
 * A whole page (5 or more) bad the same way is the app's answer changing shape,
 * and is refused as it always was.
 */
export function looseRows(list, { columns = [], key = null, source = null } = {}) {
  if (!Array.isArray(list)) return requireRowArray(null);
  const fields = columns.filter((c) => c?.field), known = (r) => rowObject(r) && !blank(pick(r, key));
  const lacks = (r, c) => pick(r, c.field) === undefined;
  if (list.length >= 5 && (!list.some(known) || fields.some((c) => list.every((r) => !rowObject(r) || lacks(r, c))))) {
    throw shapeError('The source did not return the expected grid fields; existing rows were kept.');
  }
  const rows = [], short = new Set(), unread = new Set();
  for (const r of list) {
    const ok = known(r);
    if (ok && fields.some((c) => lacks(r, c))) short.add(String(pick(r, key)).slice(0, 200));
    const [row] = rowsFromSource([rowObject(r) ? r : {}], { columns, key, source });
    if (!ok) {
      let h = 0xcbf29ce484222325n;
      for (const c of JSON.stringify(r) ?? '') h = BigInt.asUintN(64, (h ^ BigInt(c.codePointAt(0))) * 0x100000001b3n);
      row._key = 'unread:' + h.toString(16); unread.add(row._key);
      const at = fields.find((c) => c.type === 'text' && blank(row[c.name]));
      if (at) row[at.name] = UNREAD;
    }
    if (!rows.some((x) => x._key === row._key)) rows.push(row);
  }
  return { rows, short, unread };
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
 *            A full tracker drops nothing to make room: what does not fit is
 *            not added, and `held` says how many.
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
    // Full texts are not counted: they make room themselves (fitRows).
    const size = ({ _full, ...r }) => new TextEncoder().encode(JSON.stringify(r)).length + 1;
    let held = 0, bytes = null;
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
      const made = newRow(row, columns, detail), takes = size(made);
      bytes ??= now.reduce((n, x) => n + size(x), 2);
      if (held || now.length + adds.length >= ROWS_MAX || bytes + takes > BYTES_MAX) { held += 1; continue; }
      bytes += takes;
      adds.push(made); added += 1;
    }
    return { rows: [...adds, ...now.map((r) => filled.get(r) || r)], added, held };
  }
  const out = [];
  const used = new Set();
  for (const r of fresh) {
    const was = byKey.get(String(r._key));
    if (!was) added += 1;
    const row = { ...r };
    for (const n of own) row[n] = was && n in was ? was[n] : (row[n] ?? '');
    if (was) for (const k of ['_full', '_ai', '_due', '_miss', '_look', '_pick', '_checks']) if (k in was) row[k] = was[k];
    out.push(was ? row : newRow(row, columns, detail)); used.add(String(r._key));
  }
  for (const r of now) if (r._manual && !used.has(String(r._key))) out.push(r);
  return { rows: out.slice(0, ROWS_MAX), added };
}

const blank = (v) => v === undefined || v === null || v === '';

/** What a full tracker says about what it could not take. */
export const heldWords = (n) => `Full: ${n} not added. Remove rows you are done with to go on.`;
/** Those words out of a run's note, where they are in it. */
export const heldIn = (note) => (/Full: \d+ not added/.exec(note || '') || [''])[0];

/** Whether a grid's rows have anything for SILO to read or write. */
export function needsFill(columns, detail) { return !!detail || (columns || []).some((c) => c.fill); }

/** A row as it begins: its columns' starting values, and what it waits for. */
export function newRow(row, columns, detail = null) {
  const out = { ...row };
  for (const c of columns || []) if (c.start !== undefined && blank(out[c.name])) out[c.name] = c.start;
  // Without a key of its own a row cannot be found again.
  if (needsFill(columns, detail) && !out._manual && !/^(#\d+$|unread:)/.test(String(out._key))) out._due = { n: 0 };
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
  let filled = 0, empty = 0;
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
    // Read, and it holds nothing any of these columns asks for.
    else if (p.cells && !Number.isInteger(p.n) && fills.some((c) => blank(row[c.name]) && (!r._due.cols || r._due.cols.includes(c.name)))) empty += 1;
    if (Number.isInteger(p.n) && p.n < TRIES_MAX) row._due = { ...row._due, n: p.n };
    else { delete row._due; if (Number.isInteger(p.n)) row._miss = text(p.why, 120) || 'Could not be read'; else delete row._miss; }
    return row;
  });
  return { rows: fitRows(out), filled, empty };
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

/** Where a grid's rows look for an answer: whose mailbox, the source columns
 *  that say who was written to, by what name and when, and the columns SILO
 *  writes what came back in. */
export function cleanReplies(raw, columns) {
  const col = (n, ok) => (columns || []).find((c) => c.name === text(n, 40) && ok(c))?.name;
  const from = (c) => !!c.field, free = (type) => (c) => !c.field && !c.fill && c.start === undefined && c.type === type;
  const connection = text(raw?.connection, 80), to = col(raw?.to, from), name = col(raw?.name, from), since = col(raw?.since, from), words = col(raw?.words, free('text'));
  if (!connection || !to || !name || !since || !words) return null;
  const date = col(raw.date, free('date')), link = col(raw.link, free('link'));
  const id = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.connection_id || '') ? { connection_id: raw.connection_id } : {};
  return { connection, ...id, to, name, since, words, ...(date ? { date } : {}), ...(link ? { link } : {}) };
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
const ADDRESS = /[^\s<>()\[\]:;,"']+@[^\s<>()\[\]:;,"']+\.[a-z]{2,}/i;
const isAddress = (v) => ADDRESS.exec(v)?.[0] === v;
/** Who sent a row, as { address, name }: a source column whose own path says it
 *  is the sender's (whatever the person calls the column) and whose whole value
 *  is "a@b.co" or "Name <a@b.co>". null when the source does not say. */
export function rowSender(row, columns) {
  for (const c of columns || []) {
    if (!c.field || typeof row?.[c.name] !== 'string' || !c.field.split('.').slice(-2).some((p) => /^(?:from|sender|author)(?:_?(?:e?mail|address))?$/i.test(p))) continue;
    const m = /^(?:"?([^<>"@]{0,80}?)"?\s*<([^\s<>]+)>|([^\s<>]+))$/.exec(row[c.name].trim()), address = m && (m[2] || m[3]);
    if (address && isAddress(address)) return { address: address.toLowerCase(), name: (m[1] || '').trim() };
  }
  return null;
}

const PHONE = /^(?:[a-z]{1,10}[.:]?\s*)?\+?\(?\d[\d\s().-]{6,}\d(?:\s*(?:x|ext\.?)\s*\d+)?(?:\s*\(?[a-z]{1,10}\)?)?$/i;
const LINK = /^(?:https?:\/\/|www\.)\S+$/i;
const letters = (v) => String(v).toLowerCase().replace(/[^\p{L}]+/gu, '');
/** Where an unmarked signature starts, or -1. It is the message's last
 *  paragraph's last lines, only contact details, with the sender's address
 *  among them. Under the sender's own whole name all of them fold; with no such
 *  name, only an address that ends it. Kept words cost a line, lost ones a task. */
function contactStart(lines, end, sender) {
  const at = (i) => (lines[i] || '').trim();
  const bare = (l) => l.replace(/\s*<mailto:[^>]*>$/i, '').replace(/^(?:e-?mail|e|m)[.:]\s*/i, '').replace(/^<|>$/g, '');
  let last = end - 1, own = -1;
  while (last >= 0 && !at(last)) last--;
  let top = last + 1;
  for (let i = last; i >= 0; i--) {
    const l = at(i), address = bare(l);
    if (isAddress(address)) { if (address.toLowerCase() !== sender.address) return -1; own = i; }
    else if (!PHONE.test(l) && !LINK.test(l)) break;
    top = i;
  }
  if (own < 0) return -1;
  // The whole name the source gives; without one, the name the address spells.
  const whole = letters(sender.name) || letters(sender.address.split('@')[0]);
  const named = (l) => !!whole && letters(l) === whole && l.length <= 60 && !/[.:;?!\d]$/.test(l);
  const title = (l) => l.length <= 60 && l.split(/\s+/).length <= 5 && l.split(/\s+/).every((w) => /^(?:\p{Lu}[\p{L}.'’-]*,?|of|and|the|for|&|[|·-])$/u.test(w));
  const start = named(at(top - 1)) ? top - 1 : title(at(top - 1)) && named(at(top - 2)) ? top - 2 : own === last ? own : -1;
  if (start < 0) return -1;
  // Details a line leads into ("Send it to:") are what the message says.
  let above = start - 1;
  while (above >= 0 && !at(above)) above--;
  return above < 0 || /[:,]$/.test(at(above)) ? -1 : start;
}

/** A message in three parts: what it says, its signature, and earlier replies.
 *  `sender` is the row's (rowSender), for a signature with nothing marking it.
 *  Nothing is dropped: with no words above a fold, the whole stays as it is. */
export function splitMessage(raw, sender = null) {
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
  if (sign === end && sender) { const i = contactStart(lines, end, sender); if (i > 0) sign = i; }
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

/* ------------------------------------------------------- instructions
 * A build in its owner's own words, a line for each thing it does
 * (`spec.words`: { reads: { t, of } }). A line stands while the part of the
 * design it was written for (`of`) is still that; where the part was changed
 * another way since, the line says what the part is now. So the words never say
 * one thing while the build does another. The purpose describes no part: it is
 * what the build is for, and SILO reads it whenever it fills or changes it. */
export const LINES = [['purpose', 'Purpose'], ['reads', 'Reads'], ['shows', 'Shows'], ['writes', 'SILO writes'], ['order', 'Order'], ['runs', 'Runs']];
// Room for every filled column's own instruction in one line, so what is
// drawn, edited and sent is never cut.
export const LINE_MAX = 8400;
const inOrder = (v) => Array.isArray(v) ? v.map(inOrder) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, inOrder(v[k])])) : v;
const list = (a) => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const upper = (t) => t ? t[0].toUpperCase() + t.slice(1) : '';
/** A search as a mailbox takes it, in words; one it does not wholly know stays as written. */
const sought = (q) => {
  const words = [], put = (t) => { words.push(t); return ' '; };
  const left = q.replace(/(^|\s)(from|to|subject):("[^"]+"|[^\s"():]+)(?=\s|$)/gi, (_, _s, k, v) => put({ from: 'from ', to: 'to ', subject: 'about ' }[k.toLowerCase()] + v))
    .replace(/(^|\s)newer_than:(\d+)([dmy])(?=\s|$)/gi, (_, _s, n, u) => put('the last ' + (n === '1' ? '' : n + ' ') + { d: 'day', m: 'month', y: 'year' }[u.toLowerCase()] + (n === '1' ? '' : 's')))
    .replace(/(^|\s)is:unread(?=\s|$)/gi, () => put('unread')).replace(/(^|\s)in:inbox(?=\s|$)/gi, () => put('in the inbox'));
  return words.length && !left.trim() ? words.join(', ') : q;
};
const gridIn = (b) => ((b && b.spec && b.spec.blocks) || []).find((x) => x && x.type === 'grid') || null;

/** The part of a build one line is about, as a short mark that changes with it. */
export function partOf(build, line) {
  const g = gridIn(build), sources = (build.spec.sources || []), cols = (g && g.columns) || [];
  const part = {
    reads: () => sources.map((s) => s.kind === 'sql' ? { sql: s.sql } : { connection: s.connection, tool: s.tool, arguments: s.arguments || {} }).concat(g && g.replies ? [{ replies: g.replies }] : []),
    shows: () => [(build.spec.blocks || []).filter((b) => b.type !== 'grid').map((b) => [b.type, b.title || '', ...(b.view ? [b.view, b.show || []] : [])]), cols.map((c) => [c.name, c.type, c.options || null])],
    writes: () => cols.filter((c) => c.fill).map((c) => [c.name, c.fill]),
    // A choice is sorted by where it stands in its list, so the list is part of the order.
    order: () => { const c = g && g.sort && cols.find((x) => x.name === g.sort.column); return c ? [g.sort, c.type, c.options || null] : null; },
    runs: () => [build.schedule || null, cols.filter((c) => c.start !== undefined).map((c) => [c.name, c.start])],
  }[line];
  if (!part) return '';
  let h = 5381;
  for (const ch of JSON.stringify(inOrder(part()))) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  return h.toString(36);
}

/** What one part of a build does, said plainly from the design alone. */
export function lineFor(build, line) {
  const g = gridIn(build), cols = (g && g.columns) || [];
  if (line === 'reads') {
    const reads = (build.spec.sources || []).map((s) => {
      if (s.kind === 'app') {
        const said = Object.entries(s.arguments || {}).filter(([k, v]) => typeof v === 'string' && v.trim() && !/token|cursor/i.test(k)).map(([, v]) => sought(v.trim()));
        return s.connection + (said.length ? ': ' + said.join(', ').slice(0, 200) : '');
      }
      const names = [...String(s.sql || '').matchAll(/\b(?:from|join)\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi)].map((m) => m[1]);
      const made = new Set([...String(s.sql || '').matchAll(/\b([a-z_][a-z0-9_]*)\s+as\s+(?:not\s+)?(?:materialized\s*)?\(/gi)].map((m) => m[1]));
      const from = [...new Set(names.filter((n) => !made.has(n)))].map((n) => n.replace(/^silo_/, '').replace(/_v\d*$/, '').replace(/_/g, ' '));
      return from.length ? 'SILO: ' + list(from) : 'SILO';
    });
    if (g && g.replies) reads.push(g.replies.connection + ': replies about each ' + g.replies.name);
    return [...new Set(reads)].map((t) => t + '.').join(' ');
  }
  if (line === 'shows') {
    const blocks = (build.spec.blocks || []).filter((b) => b.type !== 'grid').map((b) => b.title || b.type.replace(/_/g, ' '));
    return [blocks.length ? list(blocks) + '.' : '', cols.length ? (blocks.length ? 'Then a table of ' : '') + list(cols.map((c) => c.name)) + '.' : ''].filter(Boolean).join(' ');
  }
  if (line === 'writes') return cols.filter((c) => c.fill).map((c) => c.name + ': ' + c.fill.replace(/[.\s]+$/, '') + '.').join(' ');
  if (line === 'order') {
    const c = g && g.sort && cols.find((x) => x.name === g.sort.column);
    if (!c) return '';
    const down = g.sort.dir === 'desc', n = ['money', 'number', 'percent'].includes(c.type);
    return `${c.name}, ${c.type === 'date' ? (down ? 'latest' : 'earliest') : n ? (down ? 'largest' : 'smallest') : c.type === 'choice' ? (down ? 'last choice' : 'first choice') : (down ? 'Z to A' : 'A to Z')}${c.type === 'date' || n || c.type === 'choice' ? ' on top' : ''}. Finished rows last.`;
  }
  if (line === 'runs') {
    const s = build.schedule, starts = cols.filter((c) => c.start !== undefined).map((c) => c.name + ' ' + (c.start === true ? 'ticked' : c.start));
    return [s ? scheduleLabel(s).split(' · ')[0].replace(/ (\d)/, ' at $1') + (s.mode === 'append' ? '. Adds new rows.' : '. Refreshes.') : (build.spec.sources || []).length ? 'When you press Refresh.' : '',
      starts.length ? 'New rows start with ' + list(starts) + '.' : ''].filter(Boolean).join(' ');
  }
  return '';
}

/** The words a build may hold. */
export function cleanWords(raw) {
  const out = {};
  for (const [k] of LINES) {
    const w = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw[k] : null, t = text(typeof w === 'string' ? w : w?.t, LINE_MAX);
    if (t) out[k] = { t, ...(typeof w?.of === 'string' && /^[0-9a-z]{1,8}$/.test(w.of) ? { of: w.of } : {}) };
  }
  return out;
}

/** The lines as they read now: [{ key, label, text, own }]. */
export function linesOf(build) {
  const words = cleanWords(build.spec.words), g = gridIn(build);
  return LINES.filter(([k]) => k === 'purpose' || k === 'shows' || (k === 'writes' || k === 'order' ? !!g && (k === 'order' || !!g.source) : (build.spec.sources || []).length || lineFor(build, k))).map(([key, label]) => {
    const w = words[key], own = !!w && (key === 'purpose' || !w.of || w.of === partOf(build, key));
    return { key, label, text: own ? w.t : lineFor(build, key), own };
  });
}

/** Each line kept for the part it was written for. */
export function stampWords(build) {
  const words = cleanWords(build.spec.words);
  for (const k of Object.keys(words)) if (k !== 'purpose' && !words[k].of) words[k].of = partOf(build, k);
  if (Object.keys(words).length) build.spec.words = words; else delete build.spec.words;
  return build;
}

/** The words of a changed build. A line the person rewrote is kept as they
 *  wrote it, unless it could not be done; any other keeps its words while its
 *  part is the same, and takes the change's words where it is not. */
export function wordsAfter(base, made, { edited = {}, undone = [] } = {}) {
  const was = cleanWords(base.spec.words), said = cleanWords(made.spec.words), mine = cleanWords(edited), out = {};
  for (const [k] of LINES) {
    if (mine[k] && !undone.includes(k)) out[k] = { t: mine[k].t };
    else if (k === 'purpose') { const w = was[k] || (undone.includes(k) ? null : said[k]); if (w) out[k] = { t: w.t }; }
    else if (partOf(base, k) === partOf(made, k)) { if (was[k]) out[k] = was[k]; }
    else if (said[k] && !undone.includes(k)) out[k] = { t: said[k].t };
  }
  made.spec.words = out;
  return stampWords(made);
}
