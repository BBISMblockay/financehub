/* SILO builds on the canvas (/v2/today.html?canvas=beacon).
 *
 * Blake, 2026-12-22: "our trackers / custom builds need to merge together";
 * "ability to add to, generate off of etc like we do with artifacts in claude
 * or sites in openai"; go: "yeah but not half ass or piece by piece". Plan:
 * https://claude.ai/artifact/FABMGxgk6v1zQrbzUjuj7q
 *
 * One thing, a build: sources (SILO statements, connected-app reads), blocks
 * (figures, charts, an editable typed grid, checklist, notes, what-if), an
 * optional schedule, and versions. Saved in silo_builds (RLS: the owner
 * only; a shared build's design reaches the workspace through
 * silo_builds_shared, never its rows). Every figure is read here, as the
 * person looking, never trusted from the answer.
 *
 * The merge rule (what a refresh keeps) is silo-build-core.mjs, the same file
 * the schedule runs (a verbatim copy, pinned by a test).
 */
import * as C from './silo-build-core.mjs';

const CHART = { kpi: 1, line: 1, bars: 1, table: 1 };
const SOURCE_ID = /^[RCS][1-9]\d{0,2}$/;
const TYPE_LABEL = { text: 'Text', money: 'Money', number: 'Number', percent: 'Percent', date: 'Date', choice: 'Choice',
  person: 'Person', checkbox: 'Check', link: 'Link', record: 'Record' };
const NUMERIC = new Set(['number', 'money', 'percent']);
// A saved, scheduled build whose slot passed without the runner moving it
// (the runner claims every 5 minutes and moves the slot as it claims): the
// run did not happen. Returns the missed slot, or null.
export const MISSED_AFTER_MS = 20 * 60 * 1000;
export function missedRun(b, now = Date.now()) {
  if (!b || !b.id || !b.schedule || !b.next_run_at) return null;
  const at = new Date(b.next_run_at);
  return Number.isFinite(at.getTime()) && now - at.getTime() > MISSED_AFTER_MS ? at : null;
}
// A read this person pressed for, kept on this device: a schedule that failed
// before it is not how things stand now. The next slot speaks for itself.
// It is the owner's own read of the build as SAVED: what a schedule runs. A
// version being tried, or someone else reading a shared one, proves neither.
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
function whatItReads(b) {
  const n = b && b.spec ? normalise({ ...b, rows: [] }) : null;
  if (!n) return null;
  const g = n.spec.blocks.find((x) => x.type === 'grid') || {};
  return JSON.stringify(sorted({ sources: n.spec.sources, source: g.source || null, key: g.key || null, path: g.rows_path || null, fields: (g.columns || []).filter((c) => c.field).map((c) => [c.field, c.type || null]), mode: (b.schedule && b.schedule.mode) || 'refresh' }));
}
const checkedKey = (id) => 'silo-build-checked:' + id;
function checkedAt(b) {
  try {
    const kept = JSON.parse(global().localStorage.getItem(checkedKey(b.id)) || 'null'), t = new Date((kept && kept.at) || '');
    return kept && kept.reads && kept.reads === whatItReads(b) && Number.isFinite(t.getTime()) ? t : null;
  } catch { return null; }
}
/** What still stands against its schedule: { failed, missed }, or null. */
export function runTrouble(b) {
  const missed = missedRun(b), failed = !!b && b.last_run_outcome === 'failed';
  if (!missed && !failed) return null;
  const at = b.id && checkedAt(b);
  return at && at > new Date(b.last_run_at || 0) && (!missed || at > missed) ? null : { failed, missed };
}
/** What a press on Refresh came to, in a few words. */
export function readWords(before, out, build) {
  const errors = Object.values(out.data).filter((d) => d.error).length + (out.gridError && !Object.values(out.data).some((d) => d.error) ? 1 : 0);
  if (errors) return { ok: false, words: errors < build.spec.sources.length ? 'Some of it could not be read' : 'Could not be read' };
  const g = build.spec.blocks.find((b) => b.type === 'grid');
  if (!g || !g.source) return { ok: true, words: '' };
  const was = new Map(before.map((r) => [String(r._key), JSON.stringify(r)])), now = new Map((build.rows || []).map((r) => [String(r._key), JSON.stringify(r)]));
  const fresh = [...now.keys()].filter((k) => !was.has(k)).length, gone = [...was.keys()].filter((k) => !now.has(k)).length;
  const changed = [...now].filter(([k, r]) => was.has(k) && was.get(k) !== r).length;
  const said = [fresh && fresh + (fresh === 1 ? ' new row' : ' new rows'), changed && changed + ' changed', gone && gone + ' gone'].filter(Boolean);
  return { ok: true, words: said.join(', ') || 'nothing new' };
}
const CADENCE_LABEL = { weekdays: 'Weekdays', daily: 'Every day', monday: 'Mondays', month_first: '1st of month' };
const KIND_LABEL = { tracker: 'Tracker', tech_pack: 'Tech pack', brief: 'Brief', plan: 'Plan', comparison: 'Comparison',
  workspace: 'Workspace', what_if: 'What-if' };

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}
function btn(label, cls, on) {
  const b = el('button', 'bcn-btn ' + (cls || 'bcn-btn--ghost'), label);
  b.type = 'button';
  if (on) b.addEventListener('click', on);
  return b;
}
const str = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
const clone = (v) => JSON.parse(JSON.stringify(v));

/* ------------------------------------------------------------ the model */

/* A build as the page holds it, from the answer or a saved row. What does not
 * fit the shape is left out, never guessed: a block whose source is not one of
 * the build's own is not drawn. */
export function normalise(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.title !== 'string' || !raw.title.trim()) return null;
  const spec = raw.spec && typeof raw.spec === 'object' && !Array.isArray(raw.spec) ? raw.spec : null;
  if (!spec || !Array.isArray(spec.blocks)) return null;
  const sources = (Array.isArray(spec.sources) ? spec.sources : []).filter((s) => s && SOURCE_ID.test(s.id || '') &&
    ((s.kind === 'sql' && typeof s.sql === 'string' && s.sql.length <= 20000) ||
     (s.kind === 'app' && typeof s.connection === 'string' && typeof s.tool === 'string'))).slice(0, 12);
  const ids = new Set(sources.map((s) => s.id));
  let grid = false;
  const blocks = spec.blocks.filter((b) => {
    if (!b || typeof b !== 'object' || !C.BLOCK_TYPES.includes(b.type)) return false;
    if (CHART[b.type]) return ids.has(b.source) && sources.find((s) => s.id === b.source).kind === 'sql';
    if (b.type === 'grid') {
      if (grid || !Array.isArray(b.columns) || (b.source && !ids.has(b.source))) return false;
      grid = true;
      b.columns = b.columns.map(C.cleanColumn).filter(Boolean).slice(0, C.COLUMNS_MAX);
      return b.columns.length > 0;
    }
    if (b.type === 'checklist') return Array.isArray(b.items);
    if (b.type === 'notes') return typeof b.text === 'string';
    if (b.type === 'what_if') return !!(b.calculation && global().SiloBeaconTrackers?.cleanCalculation?.(b.calculation));
    return false;
  }).slice(0, 12);
  if (!blocks.length) return null;
  const out = {
    title: raw.title.trim().slice(0, 100),
    spec: { ...(typeof spec.kind === 'string' ? { kind: spec.kind } : {}), sources, blocks,
      ...(Array.isArray(spec.next) ? { next: spec.next.filter((n) => n && str(n.label, 40) && str(n.ask, 300)).slice(0, 4) } : {}) },
    rows: (Array.isArray(raw.rows) ? raw.rows : []).filter((r) => r && typeof r === 'object' && r._key != null).slice(0, C.ROWS_MAX),
    // Left undefined when the answer said nothing about it, so a revision
    // keeps the build's schedule (applyRevision); null only when cleared.
    schedule: raw.schedule === undefined ? undefined : C.cleanSchedule(raw.schedule),
  };
  for (const k of ['id', 'version', 'shared', 'created_by', 'forked_from', 'last_run_at', 'last_run_outcome', 'last_run_note', 'last_run_added', 'updated_at', 'next_run_at']) {
    if (raw[k] !== undefined && raw[k] !== null) out[k] = raw[k];
  }
  if (raw.revision === 'revise' || raw.revision === 'fork') out.revision = raw.revision;
  return out;
}
function global() { return typeof window !== 'undefined' ? window : globalThis; }

/* An answer from before builds (dashboard tiles), as a build. */
export function fromTiles(tiles) {
  if (!tiles || !Array.isArray(tiles.tiles) || !tiles.tiles.length) return null;
  const sources = [], blocks = [];
  tiles.tiles.forEach((x) => {
    const t = x.tile || x;
    if (!t || !CHART[t.kind] || typeof t.sql !== 'string') return;
    let s = sources.find((o) => o.sql === t.sql);
    if (!s) { s = { id: 'R' + (sources.length + 1), kind: 'sql', sql: t.sql }; sources.push(s); }
    const b = { type: t.kind, title: t.title, source: s.id };
    for (const k of ['value', 'compare', 'label', 'format']) if (t[k]) b[k] = t[k];
    blocks.push(b);
  });
  return blocks.length ? normalise({ title: tiles.title || 'Dashboard', spec: { sources, blocks, ...(tiles.next ? { next: tiles.next } : {}) } }) : null;
}
/* A single answer's picture (the statement it ran), as a build. */
export function fromAnswer(title, sql, kind) {
  if (typeof sql !== 'string' || !sql.trim()) return null;
  const type = kind === 'line' || kind === 'bars' || kind === 'kpi' ? kind : 'table';
  return normalise({ title: str(title, 100) || 'Report', spec: { sources: [{ id: 'R1', kind: 'sql', sql }], blocks: [{ type, title: str(title, 80) || 'Report', source: 'R1' }] } });
}

/* A statement asked about a relative window ("the past 7 days") but written
 * with literal dates would report that week for ever: it is rewritten to the
 * company's own today, exactly as a saved report is (report-date-freeze.js,
 * report-params.js). A statement whose window is not unambiguous stays as
 * written. */
export function liveDates(build, question) {
  const F = global().SiloReportDateFreeze, P = global().SiloReportParams;
  if (!build || !F || !P || !F.forAutoSave || !P.substitute) return build;
  for (const s of build.spec.sources) {
    if (s.kind !== 'sql') continue;
    try {
      const r = F.forAutoSave([s.sql], question || '');
      if (!r || !r.plan || !r.plan.queries) continue;
      const out = P.substitute(r.plan.queries[0], r.plan.parameters, {});
      if (out && typeof out.sql === 'string' && !out.error) s.sql = out.sql;
    } catch { /* stays as written */ }
  }
  return build;
}

/* What a revision brings back, laid over the build it changed. The model saw
 * at most 30 rows, so a longer grid keeps its own rows (renamed columns carry
 * their values); a new source brings its own rows. */
export function applyRevision(base, result, mode) {
  if (!result) return base;
  const out = clone(result);
  delete out.revision;
  if (!base) return out;
  if (mode === 'fork') {
    for (const k of ['id', 'version', 'shared', 'created_by', 'last_run_at', 'last_run_outcome', 'last_run_note', 'last_run_added', 'updated_at', 'next_run_at']) delete out[k];
    if (base.id) out.forked_from = base.id;
  } else {
    for (const k of ['id', 'version', 'shared', 'created_by', 'forked_from']) if (base[k] !== undefined) out[k] = base[k];
  }
  const was = (base.spec.blocks || []).find((b) => b.type === 'grid');
  const now = (out.spec.blocks || []).find((b) => b.type === 'grid');
  if (was && now && (was.source || null) === (now.source || null) && (base.rows || []).length > 30) {
    out.rows = C.reshapeRows(base.rows, now.columns);
  } else if (was && now && !(Array.isArray(result.rows) && result.rows.length)) {
    // No rows came back (normalise turns "none sent" into []): a change to
    // the build keeps the person's rows, reshaped to the new columns.
    out.rows = C.reshapeRows(base.rows || [], now.columns);
  }
  if (now) now.columns = now.columns.map((c) => { const k = { ...c }; delete k.from; return k; });
  if (mode !== 'fork' && result.schedule === undefined && base.schedule) out.schedule = base.schedule;
  return out;
}

/* What is sent when the person asks for a change: the build as data. */
export function contextOf(build, mode) {
  return { title: build.title, mode: mode === 'fork' ? 'fork' : 'revise', spec: clone(build.spec), rows: (build.rows || []).slice(0, 30) };
}

/* What is stored. */
export function rowOf(build) {
  const grid = build.spec.blocks.find((b) => b.type === 'grid');
  const rows = grid ? C.reshapeRows(build.rows || [], grid.columns) : [];
  return { title: build.title, spec: build.spec, rows, schedule: build.schedule || null };
}

/* ------------------------------------------------------------ reading */

async function readSql(o, sql) {
  const r = await o.readOnly(sql);
  return C.requireRowArray(r);
}
export async function readApp(o, source) {
  const s = await o.db.auth.getSession();
  const token = s && s.data && s.data.session && s.data.session.access_token;
  if (!token) throw new Error('Your sign-in has expired. Reload the page.');
  const res = await fetch(o.functionsUrl + '/silo-action-run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: o.anonKey || '', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ mode: 'call', connection: source.connection, connection_id: source.connection_id, tool: source.tool, arguments: source.arguments || {} }),
  });
  const read = await res.json().catch(() => ({}));
  if (!res.ok || read.ok === false) throw new Error(read.error || (source.connection + ' could not be read.'));
  return read;
}

/* Every SQL block re-read as the person; the grid's app source read through
 * their own connection when `withApps`. Returns how many grid rows were new. */
export async function refresh(build, o, { withApps = false, grid: withGrid = true } = {}) {
  const data = {};
  await Promise.all(build.spec.sources.filter((s) => s.kind === 'sql').map((s) =>
    readSql(o, s.sql).then((rows) => { data[s.id] = { rows }; }, (e) => { data[s.id] = { error: String(e && e.message || e) }; })));
  const grid = build.spec.blocks.find((b) => b.type === 'grid');
  const src = grid && grid.source ? build.spec.sources.find((s) => s.id === grid.source) : null;
  let added = 0, gridError = null;
  if (withGrid && src && (src.kind === 'sql' || withApps)) {
    try {
      const incoming = src.kind === 'sql'
        ? C.rowsFromSource(data[src.id] && data[src.id].rows, { columns: grid.columns, key: grid.key || null, source: src.id })
        : C.rowsFromSource(C.appResultRows(await readApp(o, src), grid.rows_path || src.rows_path || null, grid, { allowEmpty: (build.schedule && build.schedule.mode) === 'append' }), { columns: grid.columns, key: grid.key || null, source: src.id });
      if (src.kind === 'sql' && data[src.id] && data[src.id].error) throw new Error(data[src.id].error);
      const merged = C.mergeRows(build.rows || [], incoming, grid.columns, (build.schedule && build.schedule.mode) || 'refresh');
      build.rows = merged.rows;
      added = merged.added;
    } catch (e) { gridError = String(e && e.message || e); }
  }
  return { data, added, gridError };
}

/* ------------------------------------------------------------ drawing */

function sourcePills(build) {
  const names = [];
  for (const s of build.spec.sources) {
    const n = s.kind === 'sql' ? 'SILO' : s.connection;
    if (!names.includes(n)) names.push(n);
  }
  return names;
}

/** An ISO date ("2026-12-22") or time ("2026-12-22T18:28:55Z") as a person
 *  reads it, in their own time zone; null for anything else. */
export function readableTime(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(String(raw || ''));
  if (!m) return null;
  if (!m[4]) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** A number as a person reads it: money with its sign and separators, other
 *  numbers with separators (a percent's scale is the source's, so no mark is
 *  guessed); anything that is not a number is left as it came. */
export function readableNumber(type, value) {
  if (value === '' || value == null) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  if (type === 'money') {
    const cents = !Number.isInteger(n);
    return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
  }
  // A count or rate keeps every digit the source gave (0.004 is not 0.00).
  return n.toLocaleString('en-US', { maximumFractionDigits: 20 });
}

/** A due date (a column named for one) that is already behind today. */
export function pastDue(name, raw, now = new Date()) {
  if (!/\bdue\b/i.test(String(name || ''))) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw || ''));
  if (!m) return false;
  const due = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return due < today;
}

const STATUS_NAME = /\b(status|stage)\b/i, PAID_NAME = /^(date paid|paid|paid (on|at|date)|payment date)$/i;
const SETTLED = /^(paid|paid in full|cancell?ed|void|voided|rejected|closed|done|completed?)$/i;
const plain = (v) => String(v ?? '').trim().replace(/_/g, ' ');
/** The row itself says it is over, so its due date no longer runs. A status
 *  decides, and where there are several they must all say so; only without
 *  one does a payment date speak for it. */
export function settled(row, cols) {
  const said = cols.filter((c) => STATUS_NAME.test(plain(c.name)) && plain(row[c.name]));
  if (said.length) return said.every((c) => SETTLED.test(plain(row[c.name])));
  return cols.some((c) => PAID_NAME.test(plain(c.name)) && (row[c.name] === true || /^(true|yes|\d{4}-\d{2}-\d{2}.*)$/i.test(plain(row[c.name]))));
}
/** A status as a person reads it: "in_review" is "In review". */
export function statusWords(name, value) {
  const v = String(value ?? '').trim();
  return STATUS_NAME.test(plain(name)) && /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(v) ? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ') : v;
}

function cellInput(col, value, onChange, readOnly, over) {
  if (readOnly) {
    // A source's address and time are drawn for a person, whatever type the
    // column was given: a web address is a link named by its site, an ISO
    // time is the person's local date and time.
    const raw = String(value ?? '');
    if (/^https?:\/\/[^\s]+$/i.test(raw)) {
      let label = raw;
      try { label = new URL(raw).hostname.replace(/^www\./, ''); } catch (_) { label = raw.slice(0, 40); }
      const a = el('a', 'sb-link', label);
      a.href = raw; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = raw;
      return a;
    }
    const when = readableTime(raw);
    if (when) {
      const t = el('span', 'bcn-mono', when); t.title = raw;
      if (over || !pastDue(col.name, raw)) return t;
      const w = el('span'); w.appendChild(t); w.appendChild(document.createTextNode(' '));
      const pill = el('span', 'bcn-pill bcn-pill--neg', 'Past due'); pill.setAttribute('data-past-due', '');
      w.appendChild(pill);
      return w;
    }
    if (NUMERIC.has(col.type)) return el('span', 'bcn-num', readableNumber(col.type, value));
    return el('span', null, value === '' || value == null ? '—' : statusWords(col.name, value));
  }
  let n;
  if (col.type === 'choice') {
    n = el('select', 'bcn-field sb-cell');
    for (const o of ['', ...(col.options || [])]) { const op = el('option', null, o || '—'); op.value = o; n.appendChild(op); }
    n.value = (col.options || []).includes(value) ? value : '';
  } else if (col.type === 'checkbox') {
    n = el('input', 'sb-check'); n.type = 'checkbox'; n.checked = value === true || value === 'true';
    n.addEventListener('change', () => onChange(n.checked));
    return n;
  } else {
    n = el('input', 'bcn-field sb-cell');
    n.type = col.type === 'date' ? 'date' : col.type === 'number' || col.type === 'money' || col.type === 'percent' ? 'number' : col.type === 'link' ? 'url' : 'text';
    if (n.type === 'number') n.step = 'any';
    n.value = value == null ? '' : String(value);
  }
  n.setAttribute('aria-label', col.name);
  n.addEventListener('change', () => {
    const v = n.type === 'number' ? (n.value === '' ? '' : Number(n.value)) : n.value;
    onChange(v);
  });
  return n;
}

function columnBar(col, i, ctl) {
  const box = el('div', 'sb-col-menu');
  box.setAttribute('data-col-menu', col.name);
  const name = el('input', 'bcn-field'); name.value = col.name; name.setAttribute('aria-label', 'Column name');
  const type = el('select', 'bcn-field'); type.setAttribute('aria-label', 'Column type');
  for (const t of C.COLUMN_TYPES) { const o = el('option', null, TYPE_LABEL[t] || t); o.value = t; type.appendChild(o); }
  type.value = col.type;
  const opts = el('input', 'bcn-field'); opts.placeholder = 'Open, Done'; opts.value = (col.options || []).join(', ');
  opts.setAttribute('aria-label', 'Choices'); opts.hidden = col.type !== 'choice';
  type.addEventListener('change', () => { opts.hidden = type.value !== 'choice'; });
  const apply = btn('Apply', 'bcn-btn--primary', () => {
    ctl.editColumn(i, { name: name.value, type: type.value, options: opts.value.split(',').map((x) => x.trim()).filter(Boolean) });
  });
  apply.setAttribute('data-col-apply', '');
  const drop = btn('Remove', 'bcn-btn--danger', () => ctl.removeColumn(i));
  drop.setAttribute('data-col-remove', '');
  const cancel = btn('Cancel', 'bcn-btn--ghost', () => ctl.pickColumn(null));
  box.append(name, type, opts, apply, drop, cancel);
  if (col.field) box.appendChild(el('span', 'sb-muted', 'From ' + col.field));
  return box;
}

function drawGrid(host, build, ctl, canEdit, readError, editing) {
  const grid = build.spec.blocks.find((b) => b.type === 'grid');
  const card = el('section', 'bcn-card sb-grid');
  card.setAttribute('data-build-grid', '');
  const head = el('div', 'bcn-card-header sb-grid-head');
  head.appendChild(el('h3', null, grid.title || build.title));
  const side = el('div', 'sb-row');
  side.appendChild(el('span', 'bcn-pill bcn-mono', (build.rows || []).length + ' rows'));
  if (canEdit && grid.columns.length < C.COLUMNS_MAX) {
    const add = btn('+ Column', 'bcn-btn--ghost', () => ctl.addColumn());
    add.setAttribute('data-col-add', '');
    side.appendChild(add);
  }
  head.appendChild(side);
  card.appendChild(head);
  if (readError) card.appendChild(el('p', 'sb-error', readError));
  if (canEdit && editing != null && grid.columns[editing]) card.appendChild(columnBar(grid.columns[editing], editing, ctl));
  const scroll = el('div', 'sb-grid-scroll');
  const table = el('table', 'bcn-table sb-table');
  const thead = el('thead'); const hr = el('tr');
  grid.columns.forEach((c, i) => {
    const th = el('th', NUMERIC.has(c.type) ? null : 'bcn-th-left');
    th.setAttribute('data-col', c.name);
    if (canEdit) {
      const b = el('button', 'sb-col-name' + (editing === i ? ' is-on' : ''), c.name); b.type = 'button';
      b.setAttribute('data-col-edit', ''); b.setAttribute('aria-pressed', String(editing === i));
      b.addEventListener('click', () => ctl.pickColumn(editing === i ? null : i));
      th.appendChild(b);
    } else th.textContent = c.name;
    hr.appendChild(th);
  });
  const actions = grid.actions || [];
  const rows = build.rows || [];
  // The last column holds row actions and a manual row's remove: only drawn
  // when a row has one, so an empty or read-only grid has no blank column.
  const actCol = rows.length > 0 && (actions.length > 0 || (canEdit && rows.some((r) => r._manual)));
  if (actCol) hr.appendChild(el('th', 'sb-th-act'));
  thead.appendChild(hr); table.appendChild(thead);
  const tb = el('tbody');
  rows.slice(0, 500).forEach((r, ri) => {
    const over = settled(r, grid.columns);
    const tr = el('tr');
    tr.setAttribute('data-row', String(r._key));
    tr.dataset.at = String(ri);
    grid.columns.forEach((c) => {
      const td = el('td');
      // A value from the source can name a record; the person's own cells are theirs to type in.
      if (c.field) { td.dataset.col = c.field; td.dataset.value = String(r[c.name] ?? ''); }
      // Numbers line up under their right-aligned header.
      if (NUMERIC.has(c.type)) td.style.textAlign = 'right';
      td.appendChild(cellInput(c, r[c.name], (v) => ctl.setCell(ri, c.name, v), !canEdit || !!c.field, over));
      tr.appendChild(td);
    });
    if (actCol) {
      const td = el('td', 'sb-td-act');
      actions.forEach((a) => {
        const b = btn(a.label || 'Open', 'bcn-btn--ghost', () => ctl.openReview(a, r));
        b.setAttribute('data-row-action', a.skill);
        td.appendChild(b);
      });
      if (canEdit && r._manual) {
        const x = btn('×', 'bcn-btn--ghost sb-x', () => ctl.removeRow(ri));
        x.setAttribute('aria-label', 'Remove row'); x.setAttribute('data-row-remove', '');
        td.appendChild(x);
      }
      tr.appendChild(td);
    }
    tb.appendChild(tr);
  });
  if (!rows.length) {
    const tr = el('tr'); const td = el('td', 'sb-empty', grid.source ? 'No rows yet' : 'No rows');
    td.colSpan = grid.columns.length; tr.appendChild(td); tb.appendChild(tr);
  }
  table.appendChild(tb); scroll.appendChild(table); card.appendChild(scroll);
  if (rows.length > 500) card.appendChild(el('p', 'sb-muted', 'First 500 of ' + rows.length));
  if (canEdit) {
    const foot = el('div', 'bcn-card-foot');
    const add = btn('+ Row', 'bcn-btn--ghost', () => ctl.addRow());
    add.setAttribute('data-row-add', '');
    foot.appendChild(add); card.appendChild(foot);
  }
  host.appendChild(card);
}

function drawChecklist(host, b, bi, ctl, canEdit) {
  const card = el('section', 'bcn-card sb-check-card');
  card.setAttribute('data-build-checklist', '');
  card.appendChild(el('div', 'bcn-card-header')).appendChild(el('h3', null, b.title || 'Checklist'));
  const ul = el('ul', 'sb-checklist');
  b.items.forEach((it, i) => {
    const li = el('li'); const lab = el('label');
    const box = el('input'); box.type = 'checkbox'; box.checked = !!it.done; box.disabled = !canEdit;
    box.addEventListener('change', () => ctl.setItem(bi, i, box.checked));
    lab.append(box, el('span', it.done ? 'sb-done' : null, it.text));
    li.appendChild(lab); ul.appendChild(li);
  });
  card.appendChild(ul);
  host.appendChild(card);
}

function drawNotes(host, b, bi, ctl, canEdit) {
  const card = el('section', 'bcn-card sb-notes');
  card.setAttribute('data-build-notes', '');
  card.appendChild(el('div', 'bcn-card-header')).appendChild(el('h3', null, b.title || 'Notes'));
  const t = el('textarea', 'bcn-field sb-notes-text');
  t.value = b.text; t.readOnly = !canEdit; t.rows = Math.min(12, Math.max(3, b.text.split('\n').length + 1));
  t.setAttribute('aria-label', b.title || 'Notes');
  t.addEventListener('change', () => ctl.setNotes(bi, t.value));
  card.appendChild(t);
  host.appendChild(card);
}

function drawWhatIf(host, b, bi, ctl) {
  const T = global().SiloBeaconTrackers;
  const spec = T && T.cleanCalculation ? T.cleanCalculation(b.calculation) : null;
  if (!spec || !T.editCalculation) return;
  const card = el('section', 'bcn-card sb-whatif');
  card.setAttribute('data-build-whatif', '');
  card.appendChild(el('div', 'bcn-card-header')).appendChild(el('h3', null, b.title || 'What if'));
  const ed = T.editCalculation(spec);
  ed.node.addEventListener('change', () => { if (ed.valid()) ctl.setCalculation(bi, ed.read()); });
  card.appendChild(ed.node);
  host.appendChild(card);
}

/* ------------------------------------------------------------ the build */

/**
 * Draw a build and keep it: o = { db, companyId, userId, functionsUrl, anonKey,
 * readOnly(sql) -> rows, setStatus(msg, type), revise(text, context, mode),
 * openReview(skill, name), onSaved(build), ask(text) }. `changed` says this is a
 * saved build carrying a change that has not been saved, so Save is offered.
 */
export function mount(host, build, o) {
  const st = { build: clone(build), data: {}, dirty: !build.id || o.changed === true, reading: false, readError: null, panel: null, versions: null, saving: false, editing: null };
  const root = el('section', 'sb-build');
  root.setAttribute('data-silo-build', st.build.id || 'new');
  host.appendChild(root);
  const mine = () => !st.build.id || !st.build.created_by || st.build.created_by === o.userId;
  const say = (m, t) => { if (o.setStatus) o.setStatus(m, t || 'info', 4000); };
  const grid = () => st.build.spec.blocks.find((b) => b.type === 'grid');
  const touch = () => { st.dirty = true; draw(); };

  const ctl = {
    setCell(ri, name, v) { if (st.build.rows[ri]) { st.build.rows[ri][name] = v; markDirty(); } },
    addRow() {
      const g = grid(); const r = { _key: 'm' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), _manual: true };
      g.columns.forEach((c) => { r[c.name] = ''; });
      st.build.rows = [...(st.build.rows || []), r]; touch();
    },
    removeRow(ri) { st.build.rows.splice(ri, 1); touch(); },
    addColumn() {
      const g = grid(); let n = g.columns.length + 1;
      while (g.columns.some((c) => c.name === 'Column ' + n)) n++;
      g.columns.push({ name: 'Column ' + n, type: 'text' }); st.editing = g.columns.length - 1; touch();
    },
    pickColumn(i) { st.editing = i; draw(); },
    editColumn(i, next) {
      const g = grid(); const was = g.columns[i];
      const name = str(next.name, 40);
      if (!name || name.startsWith('_') || g.columns.some((c, j) => j !== i && c.name.toLowerCase() === name.toLowerCase())) { say('Give the column a name no other column has.', 'error'); return; }
      const col = C.cleanColumn({ ...was, name, type: next.type, options: next.options, from: was.name });
      g.columns[i] = col;
      st.build.rows = C.reshapeRows(st.build.rows || [], g.columns);
      delete col.from; st.editing = null; touch();
    },
    removeColumn(i) {
      const g = grid(); if (g.columns.length <= 1) { say('A table keeps at least one column.', 'error'); return; }
      g.columns.splice(i, 1); st.build.rows = C.reshapeRows(st.build.rows || [], g.columns); st.editing = null; touch();
    },
    setItem(bi, i, done) { st.build.spec.blocks[bi].items[i].done = done; touch(); },
    setNotes(bi, text) { st.build.spec.blocks[bi].text = text.slice(0, 4000); markDirty(); },
    setCalculation(bi, calc) { st.build.spec.blocks[bi].calculation = calc; markDirty(); },
    openReview(a, r) { if (o.openReview) o.openReview(a.skill, String(r[a.name_column] ?? '').slice(0, 150)); },
  };

  async function save() {
    if (st.saving) return;
    if (!o.companyId) { say('Choose a workspace first.', 'error'); return; }
    st.saving = true; paintHead();
    try {
      const row = rowOf(st.build);
      let r;
      if (st.build.id && mine()) {
        let q = o.db.from('silo_builds').update(row).eq('id', st.build.id);
        if (Number.isInteger(st.build.version)) q = q.eq('version', st.build.version);
        r = await q.select('id, version, shared, created_by, forked_from, updated_at, next_run_at, last_run_at, last_run_outcome, last_run_note, rows').maybeSingle();
        if (!r.error && !r.data) {
          // Changed since it was opened (a scheduled run, another tab): read
          // what is there now; the person's edit is not written over it.
          const now = await o.db.from('silo_builds').select('*').eq('id', st.build.id).maybeSingle();
          if (now.data) { st.build = normalise(now.data) || st.build; st.dirty = false; draw(); }
          say('This build changed since you opened it. Showing the latest; make your change again.', 'warn');
          return;
        }
      } else {
        r = await o.db.from('silo_builds').insert({ company_entity_id: o.companyId, ...row, ...(st.build.forked_from ? { forked_from: st.build.forked_from } : {}) })
          .select('id, version, shared, created_by, forked_from, updated_at, next_run_at').single();
      }
      if (r.error) throw new Error(r.error.message);
      Object.assign(st.build, { id: r.data.id, version: r.data.version, shared: r.data.shared, created_by: r.data.created_by,
        forked_from: r.data.forked_from || undefined, updated_at: r.data.updated_at, next_run_at: r.data.next_run_at });
      root.setAttribute('data-silo-build', st.build.id);
      st.dirty = false; st.versions = null;
      if (o.onSaved) o.onSaved(clone(st.build));
    } catch (e) {
      say(/row-level security|permission|42501/i.test(String(e && e.message)) ? 'Your access does not allow this change, so nothing was saved.' : 'Not saved: ' + String(e && e.message || e), 'error');
    } finally { st.saving = false; draw(); }
  }

  async function setShared(on) {
    const r = await o.db.from('silo_builds').update({ shared: on }).eq('id', st.build.id).select('version, shared').maybeSingle();
    if (r.error || !r.data) { say('Sharing was not changed.', 'error'); return; }
    st.build.shared = r.data.shared; st.build.version = r.data.version; draw();
  }

  async function loadVersions() {
    const r = await o.db.from('silo_build_versions').select('version, title, spec, rows, created_at').eq('build_id', st.build.id).order('version', { ascending: false }).limit(20);
    st.versions = r.error ? [] : (r.data || []);
    draw();
  }

  async function run(pressed) {
    st.reading = true; paintHead();
    const read = st.build, reads = whatItReads(read), rows = clone(read.rows || []), before = JSON.stringify(rows);
    const out = await refresh(read, o, { withApps: true });
    // A newer saved one took its place meanwhile: what was read is not it.
    if (st.build !== read) return run(pressed);
    st.data = out.data; st.readError = out.gridError; st.reading = false;
    showFigures();
    if (st.build.id && JSON.stringify(st.build.rows || []) !== before) st.dirty = true;
    const got = readWords(rows, out, st.build);
    st.checked = { at: new Date(), ...got };
    if (got.ok && st.build.id && st.build.created_by === o.userId && reads && reads === whatItReads(st.build)) { try { global().localStorage.setItem(checkedKey(st.build.id), JSON.stringify({ at: st.checked.at.toISOString(), reads })); } catch { /* this device keeps nothing */ } }
    draw();
    if (pressed) say(checkedWords(st.checked), got.ok ? 'pos' : 'neg');
  }

  const checkedWords = (c) => c.ok ? 'Checked ' + c.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + (c.words ? ', ' + c.words : '')
    : c.words + ' at ' + c.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  async function readFigures() {
    st.reading = true; paintHead();
    const out = await refresh(st.build, o, { grid: false });
    st.data = out.data; st.reading = false;
    showFigures();
    draw();
  }

  function schedulePanel() {
    const box = el('div', 'bcn-card sb-panel');
    box.setAttribute('data-build-schedule-panel', '');
    const s = st.build.schedule || { cadence: 'weekdays', at: '07:00', mode: 'refresh' };
    const cad = el('select', 'bcn-field'); cad.setAttribute('aria-label', 'When');
    for (const k of C.CADENCES) { const op = el('option', null, CADENCE_LABEL[k]); op.value = k; cad.appendChild(op); }
    cad.value = s.cadence;
    const at = el('input', 'bcn-field'); at.type = 'time'; at.value = s.at; at.setAttribute('aria-label', 'Time');
    const mode = el('select', 'bcn-field'); mode.setAttribute('aria-label', 'What happens');
    [['refresh', 'Refresh'], ['append', 'Add new rows']].forEach(([v, l]) => { const op = el('option', null, l); op.value = v; mode.appendChild(op); });
    mode.value = s.mode;
    const set = btn('Set', 'bcn-btn--primary', () => {
      st.build.schedule = C.cleanSchedule({ cadence: cad.value, at: at.value, mode: mode.value }); st.panel = null; touch();
    });
    set.setAttribute('data-schedule-set', '');
    const off = btn('Off', 'bcn-btn--ghost', () => { st.build.schedule = null; st.panel = null; touch(); });
    off.setAttribute('data-schedule-off', '');
    box.append(cad, at, mode, set, off);
    if (!st.build.spec.sources.length) { set.disabled = true; box.appendChild(el('span', 'sb-muted', 'Nothing here reads data')); }
    return box;
  }

  function versionsPanel() {
    const box = el('div', 'bcn-card sb-panel sb-versions');
    box.setAttribute('data-build-versions-panel', '');
    if (!st.versions) { box.appendChild(el('span', 'sb-muted', 'Reading…')); return box; }
    if (!st.versions.length) { box.appendChild(el('span', 'sb-muted', 'No earlier versions')); return box; }
    const t = el('table', 'bcn-table');
    const tb = el('tbody');
    st.versions.forEach((v) => {
      const tr = el('tr');
      tr.appendChild(el('td', 'bcn-mono', 'v' + v.version));
      tr.appendChild(el('td', null, v.title));
      tr.appendChild(el('td', 'bcn-mono', new Date(v.created_at).toLocaleString()));
      const td = el('td');
      const back = btn('Restore', 'bcn-btn--ghost', () => {
        const old = normalise({ ...st.build, title: v.title, spec: v.spec, rows: v.rows });
        if (!old) { say('That version could not be read.', 'error'); return; }
        // The version's own rows, as saved: figures re-read, the grid untouched.
        Object.assign(st.build, { title: old.title, spec: old.spec, rows: old.rows }); st.panel = null; touch(); void readFigures();
        say('Version ' + v.version + ' is back. Save to keep it.', 'pos');
      });
      back.setAttribute('data-version-restore', String(v.version));
      td.appendChild(back); tr.appendChild(td); tb.appendChild(tr);
    });
    t.appendChild(tb); box.appendChild(t);
    return box;
  }

  /** The grid's rows by the source's own column names, with the one that says
   *  which record a row is. */
  const gridRows = (g) => (st.build.rows || []).map((r) => ({
    ...Object.fromEntries(g.columns.filter((c) => c.field).map((c) => [c.field, r[c.name]])), ...(g.key && !r._manual ? { [g.key]: r._key } : {}) }));
  // Rows are worked on in one place for the whole build, tiles and grid alike.
  const body = el('div', 'sb-body');
  let figures = null, work = null;
  const still = { refresh() {}, redraw() {}, whatIf() {}, view() {}, filters: () => [], filter() {} };
  const hasGrid = () => { const g = grid(); return !!(g && g.source); };
  const onRows = (...table) => {
    if (!o.rowWork) return undefined;
    // Its grid is only as new as the last read, so a change reads it all again.
    work ||= o.rowWork(body, () => { const f = figures ? figures.tiles : still; return hasGrid() ? { ...f, refresh: () => void run() } : f; });
    return work(...table);
  };
  /** Figures are dashboard tiles (silo-boards.mjs), drawn from what was just
   *  read as this person. */
  function showFigures() {
    const B = global().SiloBoards;
    if (!B || !st.build.spec.blocks.some((b) => CHART[b.type])) return;
    if (!figures) {
      const node = el('div', 'sb-charts');
      node.setAttribute('data-build-figures', '');
      figures = { node, tiles: B.tiles(node, { db: o.db, setStatus: say, onTable: o.rowWork && onRows, look: o.look }) };
    }
    figures.tiles.show(clone(st.build), st.data).catch((e) => { figures.node.replaceChildren(el('p', 'sb-error', String(e && e.message || e))); });
  }

  let headEl = null;
  // An edit marks the build unsaved IN PLACE: a cell's change fires on blur,
  // which is the mousedown of whatever is pressed next, so rebuilding the
  // header there swallowed that press (edit a cell, then Refresh: nothing).
  function markDirty() {
    st.dirty = true;
    const sv = headEl && headEl.querySelector('[data-build-save]');
    if (sv) { sv.textContent = st.saving ? 'Saving…' : 'Save'; sv.disabled = st.saving; } else paintHead();
  }
  function paintHead() {
    if (!headEl) return;
    const b = st.build;
    headEl.textContent = '';
    const top = el('div', 'sb-head-top');
    const title = el('h2', 'sb-title', b.title);
    title.setAttribute('data-build-title', '');
    if (mine()) {
      title.tabIndex = 0; title.title = 'Rename';
      title.addEventListener('click', () => {
        const inp = el('input', 'bcn-field sb-title-input'); inp.value = b.title; inp.setAttribute('aria-label', 'Build name');
        title.replaceWith(inp); inp.focus(); inp.select();
        const done = () => { const v = str(inp.value, 100); if (v && v !== b.title) { b.title = v; st.dirty = true; } paintHead(); };
        inp.addEventListener('blur', done);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = b.title; inp.blur(); } });
      });
    }
    top.appendChild(title);
    const pills = el('div', 'sb-pills');
    if (b.spec.kind && KIND_LABEL[b.spec.kind] && b.spec.kind !== 'tracker') pills.appendChild(el('span', 'bcn-pill', KIND_LABEL[b.spec.kind]));
    sourcePills(b).forEach((n) => { const p = el('span', 'bcn-pill sb-src', n); p.setAttribute('data-build-source', n); pills.appendChild(p); });
    // A schedule runs only on a saved build: until then the pill says so.
    if (b.schedule) { const p = el('span', 'bcn-pill bcn-mono sb-sched', C.scheduleLabel(b.schedule) + (b.id ? '' : ' · starts when saved')); p.setAttribute('data-build-schedule-label', ''); if (!b.id) p.setAttribute('data-build-schedule-pending', ''); pills.appendChild(p); }
    if (b.shared) pills.appendChild(el('span', 'bcn-pill', 'Shared'));
    const trouble = runTrouble(b), missed = trouble && trouble.missed, over = !trouble && (b.last_run_outcome === 'failed' || !!missedRun(b));
    if (missed) { const p = el('span', 'bcn-pill bcn-mono sb-bad', 'Missed ' + missed.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })); p.setAttribute('data-build-missed', ''); pills.appendChild(p); }
    if (b.last_run_at && !over) { const p = el('span', 'bcn-pill bcn-mono' + (b.last_run_outcome === 'failed' ? ' sb-bad' : ''),
      'Ran ' + new Date(b.last_run_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) +
      (b.last_run_outcome && b.last_run_outcome !== 'ok' ? ' · ' + b.last_run_outcome : ''));
      if (b.last_run_note) p.title = b.last_run_note;
      pills.appendChild(p); }
    const last = st.checked || (over ? { ok: true, at: checkedAt(b), words: '' } : null);
    if (last) { const p = el('span', 'bcn-pill bcn-mono' + (last.ok ? '' : ' sb-bad'), checkedWords(last)); p.setAttribute('data-build-checked', ''); p.title = last.at.toLocaleString(); pills.appendChild(p); }
    top.appendChild(pills);
    headEl.appendChild(top);
    const acts = el('div', 'sb-actions');
    if (mine()) {
      const sv = btn(st.saving ? 'Saving…' : !st.dirty && b.id ? '✓ Saved' : 'Save', 'bcn-btn--primary', save);
      sv.setAttribute('data-build-save', ''); sv.disabled = st.saving || (!st.dirty && !!b.id);
      acts.appendChild(sv);
      const sc = btn(b.schedule ? 'Schedule ✓' : 'Schedule', 'bcn-btn--ghost', () => { st.panel = st.panel === 'schedule' ? null : 'schedule'; draw(); });
      sc.setAttribute('data-build-schedule', ''); acts.appendChild(sc);
      if (b.id) {
        const sh = btn(b.shared ? 'Unshare' : 'Share', 'bcn-btn--ghost', () => setShared(!b.shared));
        sh.setAttribute('data-build-share', ''); acts.appendChild(sh);
        const vs = btn('Versions', 'bcn-btn--ghost', () => { st.panel = st.panel === 'versions' ? null : 'versions'; draw(); if (st.panel && !st.versions) loadVersions(); });
        vs.setAttribute('data-build-versions', ''); acts.appendChild(vs);
      }
    }
    if (b.id) {
      const fk = btn('Copy', 'bcn-btn--ghost', () => {
        const copy = clone(st.build);
        for (const k of ['id', 'version', 'shared', 'created_by', 'last_run_at', 'last_run_outcome', 'last_run_note', 'last_run_added', 'updated_at', 'next_run_at']) delete copy[k];
        copy.forked_from = st.build.id; copy.title = (st.build.title + ' copy').slice(0, 100);
        if (o.openBuild) o.openBuild(copy);
      });
      fk.setAttribute('data-build-copy', ''); acts.appendChild(fk);
    }
    if (b.spec.sources.length) {
      const rn = btn(st.reading ? 'Reading…' : 'Refresh', 'bcn-btn--ghost', () => run(true));
      rn.setAttribute('data-build-run', ''); rn.disabled = st.reading; acts.appendChild(rn);
    }
    headEl.appendChild(acts);
  }

  function draw() {
    root.textContent = '';
    headEl = el('header', 'sb-head');
    root.appendChild(headEl);
    paintHead();
    if (st.panel === 'schedule') root.appendChild(schedulePanel());
    if (st.panel === 'versions') root.appendChild(versionsPanel());
    root.appendChild(body);
    // What SILO says about these rows stays put while they are drawn again.
    for (const n of [...body.children]) if (!n.matches('[data-board-needs], .tc-tried')) n.remove();
    // The figures keep their node: a cell edit redraws the build around them.
    if (figures) body.appendChild(figures.node);
    const canEdit = mine();
    st.build.spec.blocks.forEach((b, bi) => {
      if (b.type === 'grid') drawGrid(body, st.build, ctl, canEdit, st.readError, st.editing);
      else if (b.type === 'checklist') drawChecklist(body, b, bi, ctl, canEdit);
      else if (b.type === 'notes') drawNotes(body, b, bi, ctl, canEdit);
      else if (b.type === 'what_if') drawWhatIf(body, b, bi, ctl);
    });
    const g = grid(), table = g && g.source && body.querySelector('[data-build-grid]');
    if (table) void onRows({ id: 'grid', title: g.title || '' }, gridRows(g), table, null);
    const next = st.build.spec.next || [];
    const form = el('form', 'sb-revise');
    form.setAttribute('data-build-revise', '');
    const inp = el('input', 'bcn-field'); inp.placeholder = mine() ? 'Change this build' : 'Make your own from this';
    inp.setAttribute('aria-label', mine() ? 'Change this build' : 'Make your own from this');
    const go = btn(mine() ? 'Update' : 'Make mine', 'bcn-btn--dark'); go.type = 'submit';
    const ask = () => { inp.focus(); say('Say what to change first', 'info'); };
    form.append(inp, go);
    if (mine()) {
      const gen = btn('New from this', 'bcn-btn--ghost', () => { const t = inp.value.trim(); if (!t) return ask(); if (o.revise) o.revise(t, contextOf(st.build, 'fork'), 'fork', clone(st.build)); });
      gen.setAttribute('data-build-fork', ''); form.appendChild(gen);
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const t = inp.value.trim(); if (!t) return ask(); if (!o.revise) return;
      const mode = mine() ? 'revise' : 'fork';
      o.revise(t, contextOf(st.build, mode), mode, clone(st.build), st.dirty);
    });
    root.appendChild(form);
    if (next.length && o.ask) {
      const row = el('div', 'sb-next');
      next.forEach((n) => { const b = btn(n.label, 'bcn-btn--ghost', () => o.ask(n.ask)); b.setAttribute('data-build-next', ''); row.appendChild(b); });
      root.appendChild(row);
    }
  }

  draw();
  void run_initial();
  async function run_initial() {
    st.reading = true; paintHead();
    const out = await refresh(st.build, o, { withApps: false });
    st.data = out.data; st.readError = out.gridError; st.reading = false;
    showFigures();
    if (root.isConnected || !host.isConnected) draw();
  }
  return { root, get build() { return clone(st.build); }, get dirty() { return st.dirty; }, save, refresh: run,
    schedule() { st.panel = 'schedule'; draw(); } };
}

/* ------------------------------------------------------------ the list */

/* The saved board a message asks to have opened, by the name it was saved
 * under; '' when it asks for anything else. "Show me", "view" and "get" are
 * also how a question starts, so they need the word board (or its like). */
const KIND = '(?:board|dashboard|build|tracker)';
const plainName = (v) => String(v || '').toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const bareName = (v) => v.replace(new RegExp(`(?:^| )${KIND}$`), '').trim();
export function namedIn(message) {
  const said = String(message || '').trim();
  if (!said || said.length > 200 || /\n/.test(said)) return '';
  const m = said.match(/^(?:(?:hey|ok|okay|silo|please|can you|could you|would you)[, ]+)*(open|re-?open|pull up|bring up|go to|take me to|show|view|see|get|load)(?: me)?(?: up)? (.+?)(?:,? (?:please|for me|again|now))*[.!?]*$/i);
  if (!m) return '';
  const name = plainName(m[2]).replace(/^(?:(?:the|my|our|that|this|saved) )+/, '');
  if (/^(?:show|view|see|get|load)$/i.test(m[1]) && !new RegExp(`\\b${KIND}$`).test(name)) return '';
  return bareName(name) ? name : '';
}
/** The boards a name fits: its whole name first, then either one without the word board. */
export function pickNamed(name, rows) {
  const bare = bareName(name);
  for (const fits of [(t) => t === name, (t) => t === bare, (t) => bareName(t) === name, (t) => bareName(t) === bare]) {
    const found = rows.filter((x) => { const t = plainName(x.title); return t && fits(t); });
    if (found.length) return found;
  }
  return [];
}
export async function findNamed(o, name) {
  const [r, sh, d] = await Promise.all([
    o.db.from('silo_builds').select('id, title').eq('company_entity_id', o.companyId).order('updated_at', { ascending: false }).limit(500),
    o.db.rpc('silo_builds_shared', {}),
    o.db.from('dashboards_v').select('id, name').order('updated_at', { ascending: false }).limit(500),
  ]);
  // One list missing, and what is left may be the wrong board of that name.
  const bad = [r, sh, d].find((x) => x.error);
  if (bad) throw bad.error;
  const rows = [...(r.data || []), ...(sh.data || [])].map((x) => ({ id: x.id, title: x.title }))
    .concat((d.data || []).map((x) => ({ id: x.id, title: x.name, dashboard: true })));
  return pickNamed(name, rows);
}

/* Every board the person can open: dashboards, their builds, and the builds
 * shared with them, last changed first. `o.find` ({ name, rows }) opens on the
 * boards a name fits; typing in the box searches the whole list. */
export async function list(host, o) {
  const box = el('section', 'sb-list');
  box.setAttribute('data-build-list', '');
  host.appendChild(box);
  // Yours from the table; the workspace's shared ones as their design only
  // (silo_builds_shared never returns the rows its owner's reads produced).
  // A dashboard is read through its view, so RLS decides which are offered.
  const mine = () => o.db.from('silo_builds')
    .select('id, title, spec, schedule, shared, created_by, updated_at, next_run_at, last_run_at, last_run_outcome')
    .eq('company_entity_id', o.companyId);
  const [r, sh, d] = await Promise.all([
    mine().order('updated_at', { ascending: false }).limit(100),
    o.db.rpc('silo_builds_shared', {}),
    o.db.from('dashboards_v').select('id, name, source, visibility, created_by, updated_at').order('updated_at', { ascending: false }).limit(500),
  ]);
  const fits = new Set(((o.find && o.find.rows) || []).map((x) => (x.dashboard ? 'd:' : 'b:') + x.id));
  // A build it names may be older than the ones listed.
  const listed = new Set([...(r.data || []), ...((sh && sh.data) || [])].map((x) => x.id));
  const older = ((o.find && o.find.rows) || []).filter((x) => !x.dashboard && !listed.has(x.id)).map((x) => x.id);
  if (older.length && !r.error) {
    const more = await mine().in('id', older);
    if (more.error) r.error = more.error; else r.data = [...r.data, ...(more.data || [])];
  }
  const rows = [...(r.data || []), ...(sh && !sh.error && Array.isArray(sh.data) ? sh.data : []),
    ...(d.data || []).map((x) => ({ id: x.id, title: x.name, dashboard: true, created_by: x.created_by, silo: x.source === 'system',
      shared: x.visibility !== 'private', updated_at: x.updated_at }))]
    .sort((x, y) => String(y.updated_at).localeCompare(String(x.updated_at)));
  const has = new Set(rows.map((x) => (x.dashboard ? 'd:' : 'b:') + x.id));
  const bad = [r.error && 'builds', sh.error && 'shared boards', d.error && 'dashboards'].filter(Boolean).join(', ');
  const failed = bad ? bad[0].toUpperCase() + bad.slice(1) : [...fits].some((k) => !has.has(k)) ? 'A board of that name' : '';
  if (failed) {
    const line = el('p', 'sb-error', failed + ' could not be read. ');
    const again = el('button', 'bcn-btn bcn-btn--ghost', 'Try again'); again.type = 'button';
    again.addEventListener('click', () => { box.remove(); void list(host, o); });
    line.appendChild(again); box.appendChild(line);
  }
  // Edits still on this page lead, and open as they were left.
  for (const u of o.unsaved || []) {
    const at = rows.findIndex((x) => x.id === u.build.id && !x.dashboard);
    rows.unshift({ ...(at < 0 ? {} : rows.splice(at, 1)[0]), ...u.build, resume: u.open });
  }
  if (!rows.length) { if (!failed) box.appendChild(el('p', 'sb-muted', 'No boards yet')); return; }
  const find = el('input', 'bcn-field sb-find');
  find.type = 'search'; find.placeholder = 'Find a board'; find.setAttribute('aria-label', 'Find a board');
  find.addEventListener('input', () => {
    const q = find.value.trim().toLowerCase();
    box.querySelectorAll('tbody tr').forEach((tr) => { tr.hidden = !tr.querySelector('.sb-open').textContent.toLowerCase().includes(q); });
  });
  if (o.find) find.value = o.find.name;
  box.appendChild(find);
  const t = el('table', 'bcn-table sb-list-table');
  const th = el('thead'); const hr = el('tr');
  ['Board', 'Reads', 'Schedule', 'Last run', 'Updated'].forEach((h) => hr.appendChild(el('th', null, h)));
  th.appendChild(hr); t.appendChild(th);
  const tb = el('tbody');
  rows.forEach((b) => {
    const tr = el('tr');
    tr.setAttribute(b.dashboard ? 'data-board-row' : 'data-build-row', b.id || 'new');
    tr.hidden = fits.size > 0 && !fits.has((b.dashboard ? 'd:' : 'b:') + b.id);
    const name = el('td');
    const open = el('button', 'sb-open', b.title); open.type = 'button';
    open.addEventListener('click', () => { if (b.resume) b.resume(); else if (b.dashboard) o.openBoard(b.id); else if (o.open) o.open(b.id); });
    name.appendChild(open);
    if (b.resume) name.appendChild(el('span', 'bcn-pill bcn-pill--dark', 'Not saved'));
    else if (b.silo) name.appendChild(el('span', 'bcn-pill bcn-pill--accent', 'SILO'));
    else if (b.created_by !== o.userId) name.appendChild(el('span', 'bcn-pill', 'Shared with you'));
    else if (b.shared) name.appendChild(el('span', 'bcn-pill', 'Shared'));
    tr.appendChild(name);
    const kinds = b.dashboard ? ['SILO'] : [...new Set(((b.spec && b.spec.sources) || []).map((s) => s.kind === 'sql' ? 'SILO' : s.connection))];
    tr.appendChild(el('td', null, kinds.join(', ') || '—'));
    tr.appendChild(el('td', 'bcn-mono', b.schedule ? C.scheduleLabel(C.cleanSchedule(b.schedule)) : '—'));
    const trouble = runTrouble(b), missedAt = trouble && trouble.missed, since = !trouble && (b.last_run_outcome === 'failed' || missedRun(b)) && checkedAt(b);
    tr.appendChild(el('td', 'bcn-mono' + (trouble ? ' sb-bad' : ''), missedAt ? 'Missed ' + missedAt.toLocaleDateString() : since ? since.toLocaleDateString()
      : b.last_run_at ? new Date(b.last_run_at).toLocaleDateString() + (b.last_run_outcome && b.last_run_outcome !== 'ok' ? ' · ' + b.last_run_outcome : '') : '—'));
    tr.appendChild(el('td', 'bcn-mono', b.updated_at ? new Date(b.updated_at).toLocaleDateString() : '—'));
    tb.appendChild(tr);
  });
  t.appendChild(tb); box.appendChild(t);
}

export async function load(o, id) {
  const r = await o.db.from('silo_builds').select('*').eq('id', id).maybeSingle();
  if (!r.error && r.data) return normalise(r.data);
  // Someone else's shared build: its design, filled by this reader's own reads.
  const sh = await o.db.rpc('silo_builds_shared', { p_id: id });
  const row = !sh.error && Array.isArray(sh.data) ? sh.data[0] : null;
  return row ? normalise({ ...row, rows: [] }) : null;
}

if (typeof window !== 'undefined') {
  window.SiloBuilds = Object.freeze({ missedRun, runTrouble, normalise, fromTiles, fromAnswer, liveDates, applyRevision, contextOf, rowOf, refresh, readApp, mount, list, load, namedIn, pickNamed, findNamed, core: C });
}
