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
import * as C from './silo-build-core.mjs?v=11';
import { saidBy } from './record-links.mjs?v=5';
import * as V from './silo-build-views.mjs?v=3';
import * as B from './silo-build-brief.mjs?v=4';
import * as R from './silo-reply-match.mjs?v=5';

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
  return JSON.stringify(sorted({ sources: n.spec.sources, source: g.source || null, key: g.key || null, path: g.rows_path || null, fields: (g.columns || []).filter((c) => c.field).map((c) => [c.field, c.type || null]), ...(g.replies ? { replies: g.replies } : {}), mode: (b.schedule && b.schedule.mode) || 'refresh' }));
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
  if (out.unsearched) return { ok: false, words: out.unsearched };
  const g = build.spec.blocks.find((b) => b.type === 'grid');
  if (!g || !g.source) return { ok: true, words: '' };
  // When a row was last looked for is no change in it.
  const of = (rows) => new Map((rows || []).map(({ _look, ...r }) => [String(r._key), JSON.stringify(r)])), was = of(before), now = of(build.rows);
  const fresh = [...now.keys()].filter((k) => !was.has(k)).length, gone = [...was.keys()].filter((k) => !now.has(k)).length;
  const changed = [...now].filter(([k, r]) => was.has(k) && was.get(k) !== r).length;
  const said = [fresh && fresh + (fresh === 1 ? ' new row' : ' new rows'), changed && changed + ' changed', gone && gone + ' gone'].filter(Boolean);
  return { ok: true, words: [said.join(', ') || 'nothing new', out.waiting].filter(Boolean).join(', ') };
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
// Typing on a saved build saves itself this long after the last of it. A save
// on its way is waited for before that build is read again on this page.
export const KEEP_AFTER_MS = 800;
const keeping = new Map();
const str = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
const clone = (v) => JSON.parse(JSON.stringify(v));

/* ------------------------------------------------------------ the model */

/** A block of a kind this page does not know yet. */
const newer = (b) => typeof b.type === 'string' && !!b.type && b.type.length <= 40 && !C.BLOCK_TYPES.includes(b.type);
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
  // The tracker's columns, which a block made from its rows has to stand on.
  const cols = ((spec.blocks.find((b) => b && b.type === 'grid' && Array.isArray(b.columns)) || {}).columns || []).map(C.cleanColumn).filter(Boolean).slice(0, C.COLUMNS_MAX);
  const blocks = V.withIds(spec.blocks.filter((b) => {
    if (!b || typeof b !== 'object') return false;
    // Made by a newer page than this one: kept as it is, so a save here never loses it.
    if (!C.BLOCK_TYPES.includes(b.type)) return newer(b);
    if (b.type !== 'brief' && (b.view || b.type === 'cards')) {
      const made = V.cleanView(b, cols, b.type);
      if (!made.view) return false;
      b.view = made.view; if (made.show) b.show = made.show;
      delete b.source;
      return true;
    }
    if (CHART[b.type]) return ids.has(b.source) && sources.find((s) => s.id === b.source).kind === 'sql';
    if (b.type === 'grid') {
      if (grid || !Array.isArray(b.columns) || (b.source && !ids.has(b.source))) return false;
      grid = true;
      b.columns = b.columns.map(C.cleanColumn).filter(Boolean).slice(0, C.COLUMNS_MAX);
      for (const [k, v] of [['pay', B.cleanPay(b.pay, b.columns)], ['sort', C.cleanSort(b.sort, b.columns)], ['detail', C.cleanDetail(b.detail)], ['replies', C.cleanReplies(b.replies, b.columns)]]) if (v) b[k] = v; else delete b[k];
      return b.columns.length > 0;
    }
    if (b.type === 'filters') { const made = B.cleanFilters(b, cols); if (made.columns) b.columns = made.columns; return !!made.columns; }
    if (b.type === 'brief') { const made = B.cleanBrief(b, cols); if (!made.view) return false; delete b.lines; delete b.of; delete b.source; Object.assign(b, made); return true; }
    if (b.type === 'actions') { b.items = B.cleanActions(b.items); return b.items.length > 0; }
    if (b.type === 'checklist') return Array.isArray(b.items);
    if (b.type === 'notes') return typeof b.text === 'string';
    if (b.type === 'what_if') return !!(b.calculation && global().SiloBeaconTrackers?.cleanCalculation?.(b.calculation));
    return false;
  }).slice(0, 12).filter((b, i, all) => !(b.view || b.type === 'filters') || newer(b) || all.some((x) => x.type === 'grid')));
  for (const b of blocks) if ('at' in b) { const at = V.cleanAt(b.at); if (at) b.at = at; else delete b.at; }
  if (!blocks.some((b) => !newer(b))) return null;
  const out = {
    title: raw.title.trim().slice(0, 100),
    spec: { ...(typeof spec.kind === 'string' ? { kind: spec.kind } : {}), ...askIds(spec.asks), ...(Object.keys(C.cleanWords(spec.words)).length ? { words: C.cleanWords(spec.words) } : {}), sources, blocks,
      ...(spec.money === 'off' ? { money: 'off' } : {}),
      ...(Array.isArray(spec.next) ? { next: spec.next.filter((n) => n && str(n.label, 40) && str(n.ask, 300)).slice(0, 4) } : {}) },
    rows: (Array.isArray(raw.rows) ? raw.rows : []).filter((r) => r && typeof r === 'object' && r._key != null).slice(0, C.ROWS_MAX),
    // Left undefined when the answer said nothing about it, so a revision
    // keeps the build's schedule (applyRevision); null only when cleared.
    schedule: raw.schedule === undefined ? undefined : C.cleanSchedule(raw.schedule),
  };
  for (const k of ['id', 'version', 'shared', 'created_by', 'forked_from', 'last_run_at', 'last_run_outcome', 'last_run_note', 'last_run_added', 'updated_at', 'next_run_at']) {
    if (raw[k] !== undefined && raw[k] !== null) out[k] = raw[k];
  }
  if (Array.isArray(raw.removed_rows)) out.removed_rows = raw.removed_rows.map(String).slice(0, 60);
  if (Array.isArray(raw.fill_blank)) out.fill_blank = raw.fill_blank.map(String).slice(0, C.COLUMNS_MAX);
  if (raw.edited) out.edited = Object.fromEntries(Object.entries(C.cleanWords(raw.edited)).map(([k, w]) => [k, w.t]));
  if (Array.isArray(raw.undone)) out.undone = raw.undone.filter((u) => u && C.LINES.some(([k]) => k === u.line)).map((u) => ({ line: u.line, why: str(u.why, 200) }));
  // Reading and finding nothing is not the same as an answer that could not be read.
  if (raw.revision === 'revise' && raw.rows_read === true && Array.isArray(raw.rows)) out.read_rows = true;
  if (raw.revision === 'revise' || raw.revision === 'fork') out.revision = raw.revision;
  return C.stampWords(out);
}
/* The answers a build came from (their request ids), kept in it: an answer
 * read back from an earlier chat is found as the build it was saved as. */
const askIds = (v) => { const ids = (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x && x.length <= 64).slice(-20); return ids.length ? { asks: ids } : {}; };
export function cameFrom(build, requestId) {
  if (build && requestId) Object.assign(build.spec, askIds([...(build.spec.asks || []).filter((x) => x !== requestId), requestId]));
  return build;
}
/** What an answer from an earlier chat is now: { saved } the build it was
 *  saved as; { base } the saved build it is an unsaved change of; { moved }
 *  that build, saved again since; or nothing, where it was never saved. */
export async function reopened(o, made, requestId) {
  await Promise.all(keeping.values());
  if (requestId) {
    const r = await o.db.from('silo_builds').select('*').eq('company_entity_id', o.companyId).contains('spec', { asks: [requestId] })
      .order('updated_at', { ascending: false }).limit(1);
    if (r.error) throw new Error(r.error.message);
    const saved = r.data && r.data[0] && normalise(r.data[0]);
    if (saved) return { saved };
  }
  if (!made || made.revision !== 'revise' || !made.build_id) return {};
  const r = await o.db.from('silo_builds').select('*').eq('id', made.build_id).maybeSingle();
  if (r.error) throw new Error(r.error.message);
  const base = r.data && normalise(r.data);
  if (!base) return {};
  if (base.version === made.build_version) return { base };
  // Only typed in since, the change still fits it; one that takes rows out
  // could take what was typed in them. Every change to its design keeps the version before it.
  const g = base.spec.blocks.find((b) => b.type === 'grid'), written = g && !g.source && (made.rows || []).length;
  if ((made.removed_rows || []).length || written || !Number.isInteger(made.build_version)) return { moved: base };
  const v = await o.db.from('silo_build_versions').select('version, title, spec').eq('build_id', base.id).gte('version', made.build_version).limit(50);
  if (v.error) throw new Error(v.error.message);
  const same = (x) => x.title === base.title && shapeOf(x.spec) === shapeOf(r.data.spec);
  return (v.data || []).length < 50 && (v.data || []).every(same) ? { base } : { moved: base };
}
/* A version kept before blocks had ids is the same design as one with them. */
const shapeOf = (spec) => JSON.stringify(sorted({ ...spec, blocks: Array.isArray(spec && spec.blocks) ? V.withIds(spec.blocks.filter((b) => b && typeof b === 'object')) : [] }));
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
  // A line that spoke of this read still does: the dates are the same question.
  const said = C.linesOf(build).filter((l) => l.own && l.key !== 'purpose').map((l) => l.key);
  for (const s of build.spec.sources) {
    if (s.kind !== 'sql') continue;
    try {
      const r = F.forAutoSave([s.sql], question || '');
      if (!r || !r.plan || !r.plan.queries) continue;
      const out = P.substitute(r.plan.queries[0], r.plan.parameters, {});
      if (out && typeof out.sql === 'string' && !out.error) s.sql = out.sql;
    } catch { /* stays as written */ }
  }
  for (const k of said) delete build.spec.words[k].of;
  return C.stampWords(build);
}

const typed = (v) => v !== undefined && v !== null && v !== '' && v !== false;
/** What a person put in a cell: not what the row began with, nor what SILO wrote. */
const theirs = (r, c) => !c.field && typed(r[c.name]) && r[c.name] !== c.start && !C.siloWrote(r, c.name);
const typedIn = (r, columns) => columns.some((c) => theirs(r, c));
/** One read, whatever its id: an answer numbers its own reads from C1 again. */
const readOf = (build, grid) => {
  const s = build.spec.sources.find((x) => x.id === (grid && grid.source));
  return s ? JSON.stringify(sorted(s.kind === 'sql' ? { sql: s.sql } : { connection: s.connection, tool: s.tool, arguments: s.arguments || {} })) : null;
};

/** Whether two builds of one name can know each other's rows: both written by
 *  hand, or both from exactly the same read, keyed by the same field. A record
 *  numbered 42 in one read is not the 42 of another. */
export function sameRows(a, b) {
  const of = (x) => {
    const g = x.spec.blocks.find((n) => n.type === 'grid');
    const s = g && x.spec.sources.find((n) => n.id === g.source);
    if (!g) return null;
    if (!s) return 'written';
    const { id: _id, title: _title, ...read } = s;
    return g.key ? JSON.stringify(sorted({ ...read, arguments: read.arguments || {}, key: g.key })) : NaN;
  };
  const x = of(a), y = of(b);
  return x === null || y === null || x === y;
}

/* A column the person typed in never becomes the source's: the source would
 * write over it on the next refresh. What they typed keeps its column, and the
 * source's comes in beside it. */
function keepTyped(was, rows, columns) {
  const out = [];
  for (const c of columns) {
    const old = was.columns.find((x) => x.name === c.name) || was.columns.find((x) => x.name === c.from);
    if (!c.field || !old || old.field || !rows.some((r) => theirs(r, old))) { out.push(c); continue; }
    if (c.name !== old.name) {
      // Its new name is free, so only what was typed needs its own column back.
      if (!columns.some((x) => x.name === old.name)) out.push({ ...old });
      out.push({ ...c, from: undefined });
      continue;
    }
    const taken = (n) => [...columns, ...was.columns, ...out].some((x) => x.name.toLowerCase() === n.toLowerCase());
    let name = c.name.slice(0, 28) + ' (source)';
    for (let n = 2; taken(name); n++) name = c.name.slice(0, 26) + ' (source ' + n + ')';
    out.push({ ...old }, { ...c, name, from: undefined, moved: c.name });
  }
  return out.slice(0, C.COLUMNS_MAX);
}

/* The rows of a changed build: the person's rows, reshaped to the new columns,
 * with what the change read laid in by row. The answer holds only what one read
 * found, or the rows the model wrote, never all that was there: a row goes when
 * the change named it (removed_rows), or when a build that refreshes now reads
 * something else and nobody typed in that row. */
function revisedRows(base, result, was, now, schedule) {
  const gone = new Set(result.removed_rows || []);
  const held = (base.rows || []).filter((r) => !gone.has(String(r._key)));
  now.columns = keepTyped(was, held, now.columns);
  const kept = C.reshapeRows(held, now.columns);
  const fresh = (result.rows || []).filter((r) => !gone.has(String(r._key))).map((r) => {
    const row = { ...r };
    for (const c of now.columns) if (c.moved) { row[c.name] = r[c.moved]; delete row[c.moved]; }
    return row;
  });
  now.columns.forEach((c) => { delete c.moved; });
  if (!fresh.length) return kept;
  const append = [schedule, base.schedule].some((s) => s && s.mode === 'append');
  const merged = B.heldChecks(now.source ? C.mergeRows(kept, fresh, now.columns, append ? 'append' : 'refresh', now.detail || null).rows
    : fresh.map((r) => ({ ...kept.find((k) => String(k._key) === String(r._key)), ...r })), now);
  const have = new Set(merged.map((r) => String(r._key)));
  const same = !now.source || readOf(base, was) === readOf(result, now);
  return [...merged, ...kept.filter((r) => !have.has(String(r._key)) && (same || typedIn(r, now.columns)))].slice(0, C.ROWS_MAX);
}

const replyGrid = (b) => b.spec.blocks.find((x) => x.type === 'grid' && x.replies);
function sameBox(base, out) {
  for (const s of out.spec.sources) {
    if (s.kind !== 'app' || s.connection_id) continue;
    const was = base.spec.sources.find((x) => x.kind === 'app' && x.connection === s.connection && x.tool === s.tool);
    if (was) for (const k of ['connection_id', 'pages']) if (was[k] !== undefined) s[k] = was[k];
  }
  const a = replyGrid(base), b = replyGrid(out);
  if (a && b && a.replies.connection_id && !b.replies.connection_id && a.replies.connection === b.replies.connection) b.replies.connection_id = a.replies.connection_id;
}
/** Someone else's build is read with this person's own apps, so by name. */
function anyBox(build) {
  for (const s of build.spec.sources) delete s.connection_id;
  const g = replyGrid(build); if (g) delete g.replies.connection_id;
  return build;
}
/* What a revision brings back, laid over the build it changed. */
export function applyRevision(base, result, mode) {
  if (!result) return base;
  const out = clone(result);
  sameIds(base, out);
  delete out.revision; delete out.removed_rows; delete out.fill_blank; delete out.did; delete out.edited; delete out.undone; delete out.read_rows;
  const gone = [...new Set([...((mode !== 'fork' && base && base.removed_rows) || []), ...(result.removed_rows || [])])];
  if (gone.length && base && mode !== 'fork') { out.removed_rows = gone; result = { ...result, removed_rows: gone }; }
  if (!base) return out;
  // SILO did not see what this page cannot draw, so it was not asked to go.
  for (const b of base.spec.blocks) if (newer(b) && !out.spec.blocks.some((x) => x.id === b.id && x.type === b.type)) out.spec.blocks.push(clone(b));
  out.spec.blocks = V.withIds(out.spec.blocks);
  // What SILO is not shown stays as it was: whose mailbox it reads, and how far.
  sameBox(base, out);
  // Only a person allows money actions again.
  if (base.spec.money === 'off') out.spec.money = 'off';
  // A change by SILO leaves every block where the person put it.
  for (const b of out.spec.blocks) {
    delete b.at;
    const old = base.spec.blocks.find((x) => x.id === b.id && x.type === b.type);
    if (old && old.at) b.at = { ...old.at };
    if (old && old.sum && old.value === b.value && b.source) b.sum = true;
  }
  if (mode === 'fork') {
    for (const k of ['id', 'version', 'shared', 'created_by', 'last_run_at', 'last_run_outcome', 'last_run_note', 'last_run_added', 'updated_at', 'next_run_at']) delete out[k];
    if (base.id) out.forked_from = base.id;
    delete out.spec.asks;
  } else {
    for (const k of ['id', 'version', 'shared', 'created_by', 'forked_from']) if (base[k] !== undefined) out[k] = base[k];
    delete out.spec.asks; Object.assign(out.spec, askIds(base.spec.asks));
  }
  const was = (base.spec.blocks || []).find((b) => b.type === 'grid');
  const now = (out.spec.blocks || []).find((b) => b.type === 'grid');
  if (was && now && mode !== 'fork') {
    // The same rows are found again by the same key.
    const src = now.source && out.spec.sources.find((x) => x.id === now.source);
    if (!now.key && was.key && src && src.kind === 'sql' && new RegExp('\\b' + was.key.replace(/[^\w]/g, '\\$&') + '\\b').test(src.sql)) now.key = was.key;
    out.rows = revisedRows(base, result, was, now, result.schedule);
  } else if (was && now && ((was.source || null) === (now.source || null) && (base.rows || []).length > 30 || !(result.rows || []).length)) {
    out.rows = C.reshapeRows(base.rows || [], now.columns);
  }
  if (was && now && mode !== 'fork' && result.fill_blank) out.rows = C.askFill(out.rows || [], now.columns, result.fill_blank).rows;
  const names = new Map(((now && now.columns) || []).filter((c) => c.from).map((c) => [c.from, c.name]));
  if (now) now.columns = now.columns.map((c) => { const k = { ...c }; delete k.from; return k; });
  if (mode !== 'fork' && result.schedule === undefined && base.schedule) out.schedule = base.schedule;
  if (mode === 'fork') return C.stampWords(out);
  const edited = result.edited || {}, undone = result.undone || [];
  C.wordsAfter(base, out, { edited, undone: undone.map((u) => u.line) });
  out.did = whatChanged(base, out, names, edited, undone);
  // A list that adds rows keeps the ones its new read does not find, and says so.
  if (was && now && now.source && [out.schedule, base.schedule].some((s) => s && s.mode === 'append') && readOf(base, was) !== readOf(result, (result.spec.blocks || []).find((b) => b.type === 'grid')) && result.read_rows) {
    const found = new Set((result.rows || []).map((r) => String(r._key)));
    const over = (out.rows || []).filter((r) => !r._manual && !found.has(String(r._key)));
    if (over.length) out.did.unmatched = { rows: over.map((r) => String(r._key)) };
  }
  return out;
}

/* An answer names the build's own reads its own way (S1): one that reads the
 * same goes by the name the build has for it. */
function sameIds(base, out) {
  if (!base) return;
  const reads = (s) => { const { id: _id, ...rest } = s; return JSON.stringify(sorted(rest)); };
  for (const s of out.spec.sources) {
    const old = base.spec.sources.find((x) => reads(x) === reads(s));
    if (!old || old.id === s.id || out.spec.sources.some((x) => x.id === old.id)) continue;
    for (const b of out.spec.blocks) if (b.source === s.id) b.source = old.id;
    for (const r of out.rows || []) if (r._source === s.id) r._source = old.id;
    s.id = old.id;
  }
}

const rowsSaid = (n) => n + (n === 1 ? ' row' : ' rows');
const listed = (a) => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
/** What a change did, read from the build before and after it, never from what
 *  the answer claims: { said: [...], rows, typed, lost, offer }. */
export function whatChanged(base, made, names = new Map(), edited = {}, undone = []) {
  const gridOf = (x) => x.spec.blocks.find((b) => b.type === 'grid');
  const was = gridOf(base), now = gridOf(made), said = [];
  const out = { said, rows: '', typed: '', lost: '', offer: [] };
  if (was && now) {
    const nameNow = (n) => names.get(n) || n;
    const before = new Map(was.columns.map((c) => [nameNow(c.name), c]));
    const added = now.columns.filter((c) => !before.has(c.name)), gone = was.columns.filter((c) => !now.columns.some((x) => x.name === nameNow(c.name)));
    if (added.length) said.push(listed(added.map((c) => c.name)) + ' added');
    if (gone.length) said.push(listed(gone.map((c) => c.name)) + ' removed');
    for (const c of now.columns) {
      const old = before.get(c.name);
      if (old && old.name !== c.name) said.push(old.name + ' is now ' + c.name);
      if (old && (old.type !== c.type || JSON.stringify(old.options) !== JSON.stringify(c.options))) said.push(c.name + (old.type === c.type ? ' has new choices' : ' is now ' + (c.type === 'choice' ? 'a dropdown' : TYPE_LABEL[c.type].toLowerCase())));
      if (c.start !== undefined && (!old || old.start !== c.start)) said.push('New rows start with ' + c.name + ' ' + (c.start === true ? 'ticked' : c.start));
      if (old && old.start !== undefined && c.start === undefined) said.push('New rows start with ' + c.name + ' blank');
      if (c.fill && (!old || old.fill !== c.fill)) said.push('SILO fills ' + c.name + ' on new rows');
      if (old && old.fill && !c.fill) said.push('SILO no longer fills ' + c.name);
      if (c.fill && (!old || !old.fill)) out.offer.push(c.name);
    }
    if (now.sort && JSON.stringify(now.sort) !== JSON.stringify(was.sort)) said.push('In order of ' + now.sort.column);
    if (now.detail && JSON.stringify(now.detail) !== JSON.stringify(was.detail)) said.push('Each new row is read in full');
    if (now.replies && JSON.stringify(now.replies) !== JSON.stringify(was.replies)) said.push('Looks for replies in ' + now.replies.connection);
    if (was.replies && !now.replies) said.push('No longer looks for replies');
    const rows = base.rows || [], has = new Map((made.rows || []).map((r) => [String(r._key), r]));
    const kept = rows.filter((r) => has.has(String(r._key))).length, fresh = (made.rows || []).length - kept;
    if (rows.length) out.rows = kept === rows.length ? (kept === 1 ? 'The row kept' : 'All ' + kept + ' rows kept') : kept + ' of ' + rows.length + ' rows kept';
    if (fresh > 0) out.rows += (out.rows ? ', ' : '') + fresh + ' new';
    const typedCells = rows.flatMap((r) => was.columns.filter((c) => theirs(r, c)).map((c) => ({ r, c })));
    const lost = typedCells.filter(({ r, c }) => { const n = has.get(String(r._key)); return !n || String(n[nameNow(c.name)] ?? '') !== String(r[c.name]); });
    if (lost.length) out.lost = 'What you typed in ' + listed([...new Set(lost.map((x) => x.c.name))]) + ' goes, on ' + rowsSaid(new Set(lost.map((x) => String(x.r._key))).size);
    else if (typedCells.length) out.typed = 'Nothing you typed changed';
  }
  const others = (x) => x.spec.blocks.filter((b) => b.type !== 'grid' || !(was && now));
  const label = (b) => b.title || b.type.replace(/_/g, ' ');
  const a = others(base), b = others(made);
  // The same block is the one with its id; a build from before ids goes by its name.
  const like = (x, y) => y.type === x.type && (y.id && y.id === x.id || label(y) === label(x));
  const plus = b.filter((x) => !a.some((y) => like(x, y))), minus = a.filter((x) => !b.some((y) => like(x, y)));
  for (const x of b) {
    const y = a.find((n) => n.type === x.type && n.id && n.id === x.id);
    // What this page does not know it does not read, only carries.
    if (!y || newer(x)) continue;
    if (label(y) !== label(x)) said.push(label(y) + ' is now ' + label(x));
    // A column's new name in a rule is not a change to what it counts.
    const rule = (n) => JSON.stringify(sorted({ view: n.view || null, show: n.show || null }));
    if (y.view && x.view && rule([...names].reduce((n, [was2, now2]) => V.renamed(n, was2, now2), y)) !== rule(x)) said.push(label(x) + ' counts differently');
  }
  if (plus.length) said.push(listed(plus.slice(0, 3).map(label)) + ' added');
  if (minus.length) said.push(listed(minus.slice(0, 3).map(label)) + ' removed');
  if (base.title !== made.title) said.push('Renamed to ' + made.title);
  if (JSON.stringify(base.schedule || null) !== JSON.stringify(made.schedule || null)) said.push(made.schedule ? C.scheduleLabel(made.schedule) : 'Schedule off');
  if (C.partOf(base, 'reads') !== C.partOf(made, 'reads')) said.push('Reads changed');
  // The person's own words: a line rewritten with nothing else changed says that.
  const label2 = (k) => C.LINES.find(([x]) => x === k)[1];
  if (Object.keys(edited).length) {
    out.lines = Object.fromEntries(Object.keys(edited).map((k) => [k, (C.linesOf(base).find((l) => l.key === k) || {}).text || '']));
    if (edited.purpose && !undone.some((u) => u.line === 'purpose')) said.unshift('Purpose changed');
    const only = Object.keys(edited).filter((k) => k !== 'purpose' && !undone.some((u) => u.line === k) && C.partOf(base, k) === C.partOf(made, k));
    if (only.length) said.push('Only the words of ' + listed(only.map(label2)) + ' changed');
    out.undone = undone.map((u) => label2(u.line) + ' is not done as you wrote it' + (u.why ? ': ' + u.why.replace(/[.\s]+$/, '') : ''));
  }
  if (!said.length) said.push(JSON.stringify(base.spec.sources) !== JSON.stringify(made.spec.sources) ? 'It reads something else now' : 'Updated');
  return out;
}

/* A line typed to SILO with a build open: 'change' when it is about the
 * build's own shape, 'maybe' when it names one of its columns but could as well
 * be about the record, '' when it is a question like any other. */
const CHANGE = /^(?:(?:please|can you|could you|now|also|and|then) )*(?:add|change|edit|update|revise|replace|remove|delete|drop|adjust|rename|set|include|make|put|move|sort|order|hide|turn|fill|split|group|show|start)\b/;
const SHAPE = /\b(?:columns?|rows?|drop ?-?downs?|tracker|build|table|charts?|cards?|figures?|header|checklist|fields?|on top|at the top)\b/;
// "Make a tracker of open POs" may well be a new build.
const ANOTHER = /\b(?:(?:make|show|start|set|put)\b.*\b(?:a|an|new|another) (?:(?!(?:this|the|to|in|on|of)\b)[\w-]+ ){0,3}(?:tracker|build|table|chart|card|figure|checklist)|add (?:a|another) (?:new )?(?:tracker|build))\b/;
// "Have SILO fill…" is told to SILO as much as "fill…" is.
const TOLD = /^((?:(?:please|can you|could you|now|also|and|then) )*)(?:(?:have|get|let|make|tell|ask) silo (?:to )?|silo (?:should|can|could|to|must) )/;
const plainly = (q) => String(q || '').toLowerCase().replace(/\s+/g, ' ').trim().replace(TOLD, '$1');
/** Whether a line could be a change at all, before the build it is about is read. */
export const mayChange = (q) => { const said = plainly(q); return !/\?$/.test(said) && (CHANGE.test(said) || /^(?:(?:please|can you|could you|now|also|and|then) )*write\b/.test(said)); };
export function changeOf(q, build) {
  const said = plainly(q);
  if (/\?$/.test(said)) return '';
  // Filling in, or starting, one of its columns by name is about nothing else.
  // "Write a status update" may well be words the person wants.
  const cols = ((build.spec.blocks.find((x) => x.type === 'grid') || {}).columns || []).map((c) => c.name.toLowerCase().replace(/\s+/g, ' '));
  const asked = /^(?:(?:please|can you|could you|now|also|and|then) )*(?:(fill|write)(?: in| out| up)?|start) (?:the |every |each |a )?(.*)$/.exec(said);
  if (asked && cols.some((n) => asked[2].startsWith(n) && (asked[1] ? !/^[\p{L}\p{N}]/u.test(asked[2].slice(n.length)) : /^ (?:as|with|at|on|blank|empty)\b/.test(asked[2].slice(n.length))))) return asked[1] === 'write' ? 'maybe' : 'change';
  if (!CHANGE.test(said)) return '';
  if (SHAPE.test(said)) return ANOTHER.test(said) ? 'maybe' : 'change';
  const g = build.spec.blocks.find((x) => x.type === 'grid');
  const names = g ? g.columns.flatMap((c) => c.name.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length > 3) : [];
  return names.some((n) => said.split(/[^\p{L}\p{N}]+/u).some((w) => w === n || w === n + 's')) || /\b(?:this|it|them|each)\b/.test(said) ? 'maybe' : '';
}
// What SILO last wrote in a brief comes from the rows, and is no part of it.
const designOf = (x) => ({ title: x.title, words: x.spec.words || null, money: x.spec.money || null, blocks: x.spec.blocks.map((b) => { if (b.type !== 'brief') return b; const { lines: _l, of: _o, ...rest } = b; return rest; }), sources: x.spec.sources, schedule: x.schedule || null });
/** Whether a change left the build exactly as it was. */
export function sameBuild(a, b) {
  const words = !!(b.did && b.did.lines);
  const of = (x) => JSON.stringify(sorted({ ...designOf(x), words: words ? C.linesOf(x) : null, rows: rowOf(x).rows }));
  return of(a) === of(b);
}
/** What a fill was asked of: another source, second read or instruction is
 *  another question, and an answer to the old one is not laid in. */
const readAsk = (b, g) => ({ source: b.spec.sources.find((x) => x.id === g.source) || null, key: g.key || null, rows_path: g.rows_path || null });
const fillAsk = (b) => {
  const g = b && b.spec.blocks.find((x) => x.type === 'grid');
  return JSON.stringify(g ? sorted({ ...readAsk(b, g), purpose: (b.spec.words && b.spec.words.purpose && b.spec.words.purpose.t) || '', detail: g.detail || null,
    fills: g.columns.filter((c) => c.fill).map((c) => [c.name, c.type, c.options || null, c.fill]) }) : null);
};
/** A block's rule over the rows as it is kept: a brief picks rows as cards do. */
const ruleOf = (b, cols) => { const made = V.cleanView(b, cols, b.type === 'brief' ? 'cards' : b.type); if (b.type === 'brief') delete made.show; return made; };
/** The blocks this person moved, added or took away since `base`, over what
 *  somebody else has saved since. What the other changed or added stays; an
 *  added block that can't go in is named in `lost`. */
function placesOver(base, mine, now, lost) {
  const bare = ({ at: _at, ...b }) => JSON.stringify(sorted(b)), kind = ({ id: _id, ...b }) => bare(b), at = (b) => JSON.stringify(b.at ? sorted(b.at) : null);
  const placed = (l) => JSON.stringify(l.map((b) => [b.id, at(b)]).sort()), free = ({ at: _at, ...b }) => b;
  if (placed(base.spec.blocks) === placed(mine.spec.blocks)) return now.spec.blocks;
  const was = new Map(base.spec.blocks.map((b) => [b.id, b])), here = new Map(mine.spec.blocks.map((b) => [b.id, b])), cols = (now.spec.blocks.find((b) => b.type === 'grid') || {}).columns || [];
  // Handed back to SILO, or placed where the other has no places: all of it.
  const reset = V.isArranged(base) && !V.isArranged(mine), whole = !V.isArranged(now), theirs = now.spec.blocks.filter((b) => !was.has(b.id)).map(kind);
  const out = now.spec.blocks.filter((b) => here.has(b.id) || !was.has(b.id) || b.type === 'grid' || bare(b) !== bare(was.get(b.id))).map((b) => {
    if (reset) return free(b);
    const m = was.has(b.id) && here.get(b.id); if (!m || m.type !== b.type || (!whole && at(m) === at(was.get(b.id)))) return b;
    return m.at ? { ...free(b), at: { ...m.at } } : free(b);
  });
  let n = Math.max(0, ...[...out, ...mine.spec.blocks].map((b) => Number(String(b.id).slice(1)) || 0));
  for (const b of mine.spec.blocks) {
    if (was.has(b.id) || theirs.includes(kind(b))) continue;
    if (out.length >= BLOCKS_MOST || (b.type === 'kpi' && out.filter((x) => x.type === 'kpi').length >= KPIS_MOST)
      || (b.view && !ruleOf(b, cols).view) || (b.source && !now.spec.sources.some((x) => x.id === b.source))) { lost.push(b.title || b.type); continue; }
    out.push({ ...clone(b), id: out.some((x) => x.id === b.id) ? 'b' + (n += 1) : b.id });
  }
  return out.length ? out : now.spec.blocks;
}
/** What this person typed since `base`, laid over what is saved now: by row and
 *  column where both still have them, with rows they added or took away. */
export function laidOver(base, mine, now, lost = []) {
  const out = clone(now), g = out.spec.blocks.find((b) => b.type === 'grid');
  if (base && JSON.stringify(sorted(designOf(base))) === JSON.stringify(sorted(designOf(now)))) out.spec = clone(mine.spec);
  else if (base) {
    out.spec.blocks = placesOver(base, mine, out, lost);
    // Turned off, or allowed again, here: that stands. So does the other's.
    if (B.noMoney(mine.spec) !== B.noMoney(base.spec)) { if (B.noMoney(mine.spec)) out.spec.money = 'off'; else delete out.spec.money; }
  }
  if (!g) return out;
  // A brief written there since, where none was written here.
  for (const b of out.spec.blocks) if (b.type === 'brief') {
    const same = (x) => x && x.id === b.id && x.type === 'brief', there = now.spec.blocks.find(same), here = mine.spec.blocks.find(same), then = base && base.spec.blocks.find(same);
    const by = here && here.of && here.of !== (then && then.of) ? here : there; if (!by) continue;
    delete b.lines; delete b.of; if (by.of) { b.of = by.of; if (by.lines) b.lines = clone(by.lines); }
  }
  const was = new Map(((base && base.rows) || []).map((r) => [String(r._key), r])), here = new Map((mine.rows || []).map((r) => [String(r._key), r]));
  const own = g.columns.filter((c) => !c.field).map((c) => c.name);
  const mg = mine.spec.blocks.find((b) => b.type === 'grid') || {};
  const answer = (n) => !!g.replies && [g.replies.words, g.replies.date, g.replies.link].includes(n);
  const sameReplies = !!g.replies && JSON.stringify(sorted(mg.replies || null)) === JSON.stringify(sorted(g.replies));
  const sameAsk = fillAsk(mine) === fillAsk(now), same = (a, b) => JSON.stringify(sorted(a ?? null)) === JSON.stringify(sorted(b ?? null));
  out.rows = (out.rows || []).filter((r) => here.has(String(r._key)) || !was.has(String(r._key))).map((r) => {
    const m = here.get(String(r._key)), w = was.get(String(r._key)) || C.newRow({ _key: r._key }, g.columns, g.detail || null);
    if (!m) return r;
    // Reply cells go by which side looked last, not by which was typed in.
    const row = sameReplies ? R.laterReplies(r, m, w, g.replies) : { ...r };
    for (const n of own) if (!(sameReplies && answer(n)) && n in m && String(m[n] ?? '') !== String(w[n] ?? '')) {
      if (!C.siloWrote(m, n)) { row[n] = m[n]; continue; }
      if (answer(n)) continue;
      // What SILO wrote goes only where a fill may: a cell still blank, for the same instruction.
      if (sameAsk && (row[n] ?? '') === '') { row[n] = m[n]; row._ai = { ...row._ai, [n]: m[n] }; }
    }
    if (sameAsk && m._full && !row._full) row._full = m._full;
    // Each check on its own: one taken back there stays back.
    const ticks = { ...r._checks }, hereT = m._checks || {}, thenT = w._checks || {};
    const tick = (t) => (t ? [t.by, t.at, t.of] : null);   // the bill it was made beside is no change of the person's
    for (const [k] of B.CHECKS) if (!same(tick(hereT[k]), tick(thenT[k]))) { if (hereT[k]) ticks[k] = hereT[k]; else delete ticks[k]; }
    for (const [k, t] of Object.entries(ticks)) if (t.about === undefined && hereT[k] && hereT[k].about !== undefined && same(tick(t), tick(hereT[k]))) ticks[k] = { ...t, about: hereT[k].about };
    if (Object.keys(ticks).length) row._checks = ticks; else delete row._checks;
    // The record a person chose here, over what the row held when it was read.
    // The bill and the PO each by itself: another tab may have chosen the other.
    if (!same(m._pick, w._pick)) {
      const next = { ...r._pick };
      for (const t of ['bill', 'po']) if (!same((m._pick || {})[t], (w._pick || {})[t])) { if ((m._pick || {})[t]) next[t] = m._pick[t]; else delete next[t]; }
      if (Object.keys(next).length) row._pick = next; else delete row._pick;
    }
    // A wait that ended or began here, unless the row's own changed there too.
    if (sameAsk && !same(m._due, w._due) && same(r._due, w._due)) for (const k of ['_due', '_miss']) { if (k in m) row[k] = m[k]; else delete row[k]; }
    return row;
  });
  const there = new Set(out.rows.map((r) => String(r._key)));
  const sameRead = JSON.stringify(sorted(readAsk(mine, mg))) === JSON.stringify(sorted(readAsk(now, g)));
  // A row found here comes along where the same thing is still read; what SILO
  // wrote in it for another instruction does not, and it waits for the new one.
  const added = (mine.rows || []).filter((r) => !was.has(String(r._key)) && !there.has(String(r._key)) && (r._manual || sameRead)).map((r) => {
    if (r._manual || sameAsk) return r;
    const { _ai, _full, _due, _miss, _look, ...row } = r;
    for (const n of Object.keys(_ai || {})) if (C.siloWrote(r, n)) row[n] = '';
    return C.newRow(row, g.columns, g.detail || null);
  });
  out.rows = C.reshapeRows([...added.filter((r) => !r._manual), ...out.rows, ...added.filter((r) => r._manual)], g.columns).slice(0, C.ROWS_MAX);
  out.rows = B.heldChecks(out.rows, g);
  return out;
}
/** The same version of one build but for what was typed in rows a source fills:
 *  a change can go on top. A written list's own rows come back in the change,
 *  so there it would write over what was typed. */
export function sameDesign(a, b) {
  const g = a.spec.blocks.find((x) => x.type === 'grid');
  return !!(g && g.source) && a.version === b.version && JSON.stringify(sorted(designOf(a))) === JSON.stringify(sorted(designOf(b)));
}

/* What is sent when the person asks for a change: the build as data. */
export function contextOf(build, mode, edited) {
  const { asks: _asks, words: _words, ...spec } = anyBox(clone(build)).spec;
  const instructions = Object.fromEntries(C.linesOf(build).filter((l) => l.text).map((l) => [l.key, l.text]));
  return { title: build.title, mode: mode === 'fork' ? 'fork' : 'revise', instructions, ...(edited ? { edited } : {}), spec, rows: (build.rows || []).slice(0, 30).map(({ _full, _ai, _due, _miss, _look, _pick, _checks, ...r }) => r), ...(mode !== 'fork' && build.id ? { id: build.id, version: build.version } : {}) };
}

/* What is stored. */
export function rowOf(build) {
  const grid = build.spec.blocks.find((b) => b.type === 'grid');
  const rows = grid ? B.heldChecks(C.reshapeRows(build.rows || [], grid.columns), grid) : [];
  C.stampWords(build);
  return { title: build.title, spec: build.spec, rows, schedule: build.schedule || null };
}

/* ------------------------------------------------------------ reading */

async function readSql(o, sql) {
  const r = await o.readOnly(sql);
  return C.requireRowArray(r);
}
async function post(o, body, failed) {
  const s = await o.db.auth.getSession();
  const token = s && s.data && s.data.session && s.data.session.access_token;
  if (!token) throw new Error('Your sign-in has expired. Reload the page.');
  const res = await fetch(o.functionsUrl + '/silo-action-run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: o.anonKey || '', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  });
  const read = await res.json().catch(() => ({}));
  if (!res.ok || read.ok === false) throw new Error(read.error || failed);
  return read;
}
export const readApp = (o, source) => post(o, { mode: 'call', connection: source.connection, connection_id: source.connection_id, tool: source.tool, arguments: source.arguments || {} }, source.connection + ' could not be read.');
/** The rows waiting for SILO, read in full and filled in as this person. */
function briefFor(o, build, b, rows) {
  return post(o, { mode: 'brief', build_id: build.id, today: V.dayOf(new Date().toISOString()), title: b.title || '', columns: build.spec.blocks.find((x) => x.type === 'grid').columns, ...(build.spec.words && build.spec.words.purpose ? { purpose: build.spec.words.purpose.t } : {}), rows: rows.slice(0, B.BRIEF_ROWS).map(({ _checks, _ai, ...r }) => r) });
}
function fillFor(o, build, grid, source, due) {
  return post(o, { mode: 'fill', ...(source.kind === 'app' ? { connection: source.connection, connection_id: source.connection_id, detail: grid.detail } : {}), columns: grid.columns, ...(build.spec.words && build.spec.words.purpose ? { purpose: build.spec.words.purpose.t } : {}), rows: due, ...(build.id ? { build_id: build.id } : {}) }, 'The new rows could not be filled in.');
}

/* Every SQL block re-read as the person; the grid's app source read through
 * their own connection when `withApps`. Returns how many grid rows were new.
 * A `draft` is a change nobody has saved yet: a row someone typed in stays
 * though the read no longer finds it, and a row the change removed stays out. */
export async function refresh(build, o, { withApps = false, grid: withGrid = true, draft = false, replies = withApps } = {}) {
  const data = {};
  await Promise.all(build.spec.sources.filter((s) => s.kind === 'sql').map((s) =>
    readSql(o, s.sql).then((rows) => { data[s.id] = { rows }; }, (e) => { data[s.id] = { error: String(e && e.message || e) }; })));
  const grid = build.spec.blocks.find((b) => b.type === 'grid');
  const src = grid && grid.source ? build.spec.sources.find((s) => s.id === grid.source) : null;
  let added = 0, gridError = null, unsearched = '', waiting = '';
  if (withGrid && src && (src.kind === 'sql' || withApps)) {
    try {
      const incoming = src.kind === 'sql'
        ? C.rowsFromSource(data[src.id] && data[src.id].rows, { columns: grid.columns, key: grid.key || null, source: src.id })
        : C.rowsFromSource((await C.readPages(src, (args) => readApp(o, { ...src, arguments: args }), (got) => C.appResultRows(got, grid.rows_path || src.rows_path || null, grid, { allowEmpty: (build.schedule && build.schedule.mode) === 'append' })).then((x) => { if (x.more) unsearched = 'More than ' + x.rows.length + ' matched, not all were read'; return x; })).rows, { columns: grid.columns, key: grid.key || null, source: src.id });
      if (src.kind === 'sql' && data[src.id] && data[src.id].error) throw new Error(data[src.id].error);
      const gone = new Set(draft ? build.removed_rows || [] : []);
      const merged = C.mergeRows(build.rows || [], incoming.filter((r) => !gone.has(r._key)), grid.columns, (build.schedule && build.schedule.mode) || 'refresh', grid.detail || null);
      if (draft) {
        const have = new Set(merged.rows.map((r) => String(r._key)));
        merged.rows.push(...(build.rows || []).filter((r) => !have.has(String(r._key)) && typedIn(r, grid.columns)));
      }
      build.rows = B.heldChecks(merged.rows, grid).slice(0, C.ROWS_MAX);
      added = merged.added;
      if (grid.replies) {
        // Its owner's mailbox and nobody else's: what is found is stored for all who open it.
        const looked = replies && (!build.created_by || build.created_by === o.userId)
          ? await R.lookForReplies({ rows: build.rows, replies: grid.replies, read: (tool, args) => readApp(o, { connection: grid.replies.connection, connection_id: grid.replies.connection_id, tool, arguments: args }) }) : null;
        build.rows = R.applyReplies(build.rows, grid.replies, looked).rows;
        const said = (x) => R.repliesWords(x, grid.replies.connection).replace(/\.$/, '');
        if (looked && looked.unread) unsearched = said({ unread: looked.unread });
        else if (looked && looked.waiting) waiting = said({ waiting: looked.waiting });
      }
    } catch (e) { gridError = String(e && e.message || e); }
  }
  return { data, added, gridError, ...(unsearched ? { unsearched } : {}), ...(waiting ? { waiting } : {}) };
}

/* ------------------------------------------------------------ drawing */

function sourcePills(build) {
  const names = [];
  for (const s of build.spec.sources) {
    const n = s.kind === 'sql' ? 'SILO' : s.connection;
    if (!names.includes(n)) names.push(n);
  }
  const g = build.spec.blocks.find((b) => b.type === 'grid');
  if (g && g.replies && !names.includes(g.replies.connection)) names.push(g.replies.connection);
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

const STATUS_NAME = B.STATUS_NAME, plain = B.plain;
export const settled = B.settled;
/** A status as a person reads it: "in_review" is "In review". */
export function statusWords(name, value) {
  const v = String(value ?? '').trim();
  return STATUS_NAME.test(plain(name)) && /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(v) ? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ') : v;
}

function cellInput(col, value, onChange, readOnly, over, long = !!col.fill) {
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
    // A value the choices do not have (typed before they were set) still shows.
    const has = col.options || [], held = value == null || has.includes(value) ? '' : String(value);
    for (const o of ['', ...has, ...(held ? [held] : [])]) { const op = el('option', null, o || '—'); op.value = o; n.appendChild(op); }
    n.value = held || value || '';
  } else if (col.type === 'checkbox') {
    n = el('input', 'sb-check'); n.type = 'checkbox'; n.checked = value === true || value === 'true'; n.setAttribute('aria-label', col.name);
    n.addEventListener('change', () => onChange(n.checked));
    return n;
  } else if (long && col.type === 'text') {
    n = el('textarea', 'bcn-field sb-cell sb-filled'); n.rows = Math.min(5, Math.max(1, Math.ceil(String(value || '').length / 34))); n.value = value == null ? '' : String(value);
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

/** A press that cannot be taken back is asked once, in its own place. */
function askOnce(label, question, yes, act, { key, cls = '', name } = {}) {
  const box = el('span', 'sb-once');
  const rest = () => {
    const d = btn(label, 'bcn-btn--ghost' + cls, ask);
    d.setAttribute('data-build-' + key, ''); if (name) d.setAttribute('aria-label', name);
    box.replaceChildren(d);
  };
  const ask = () => {
    const go = btn(yes, 'bcn-btn--danger', async () => { go.disabled = true; if (await act() === false) rest(); });
    go.setAttribute('data-build-' + key + '-yes', '');
    const keep = btn('Keep', 'bcn-btn--ghost', () => { rest(); box.firstChild.focus(); });
    keep.setAttribute('data-build-' + key + '-no', '');
    box.replaceChildren(el('span', 'sb-muted', question), go, keep);
    keep.focus();
  };
  rest();
  return box;
}
function deleteButton(b, o, done, cls) {
  return askOnce('Delete', b.schedule ? 'Delete it, its rows and its schedule?' : 'Delete it and its rows?', 'Delete', async () => {
    const failed = (m) => { o.setStatus('Not deleted: ' + m, 'error', 6000); return false; };
    try {
      const r = await o.db.from('silo_builds').delete().eq('id', b.id).select('id');
      if (r.error) return failed(r.error.message);
      if (!(r.data || []).length) return failed('it is no longer there, or it is not yours.');
    } catch (e) { return failed(String(e && e.message || e)); }
    o.setStatus('Deleted “' + b.title + '”' + (b.schedule ? '. It no longer runs.' : '.'), 'pos', 5000);
    done();
  }, { key: 'delete', cls, name: 'Delete ' + b.title });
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
  const start = el('input', 'bcn-field'); start.placeholder = 'New rows start as'; start.value = col.start === undefined ? '' : String(col.start); start.setAttribute('aria-label', 'New rows start as');
  const fill = el('input', 'bcn-field sb-fill-ask'); fill.placeholder = 'What SILO fills in'; fill.value = col.fill || ''; fill.maxLength = 300; fill.setAttribute('aria-label', 'What SILO fills in');
  const apply = btn('Apply', 'bcn-btn--primary', () => {
    ctl.editColumn(i, { name: name.value, type: type.value, options: opts.value.split(',').map((x) => x.trim()).filter(Boolean), start: start.value.trim(), fill: fill.value.trim() });
  });
  apply.setAttribute('data-col-apply', '');
  const drop = btn('Remove', 'bcn-btn--danger', () => ctl.removeColumn(i));
  drop.setAttribute('data-col-remove', '');
  const cancel = btn('Cancel', 'bcn-btn--ghost', () => ctl.pickColumn(null));
  box.append(name, type, opts);
  if (!col.field) { box.append(start); if (ctl.fills()) box.append(fill); }
  box.append(apply, drop, cancel);
  if (col.field) box.appendChild(el('span', 'sb-muted', 'From ' + col.field));
  return box;
}

/** What `ctl.bill` holds where nothing in SILO could be the bill. */
const NO_BILL = B.briefMark([{ _key: '', found: '' }], [{ name: 'found' }]);
/** What a person ticks before a payment, on the details as they are now. */
function drawChecks(row, grid, ctl) {
  if (!B.checksOf(row, grid.pay, grid.columns)) return null;
  const f = el('fieldset'); f.appendChild(el('legend'));
  for (const [k, label] of B.CHECKS) {
    const l = el('label'), t = el('input'); t.type = 'checkbox'; t.setAttribute('data-check', k);
    t.addEventListener('change', () => ctl.tick(row._key, k, t.checked));
    l.append(t, el('span', null, label)); f.appendChild(l);
  }
  sayChecks(f, row, grid, ctl);
  return f;
}
/** The same checks as the row is now. They stay the same boxes, so a press that
 *  is what ended an edit still lands. */
function sayChecks(f, row, grid, ctl) {
  const pay = B.checksOf(row, grid.pay, grid.columns), unread = ctl.unread(row), none = ctl.billless(row);
  if (!pay) { f.remove(); return; }
  // Its message is what links a bill: until it is read, nothing was compared.
  if (unread || none) pay.verified = false;
  f.className = 'sb-pay' + (pay.changed ? ' is-changed' : ''); f.setAttribute('data-row-checks', pay.verified ? 'verified' : 'open');
  f.querySelector('legend').textContent = pay.verified ? 'Verified' : (pay.changed ? 'Bank details changed. ' : '') + 'Verify before paying';
  // Nor can it be ticked: a tick made now would count once the message comes.
  for (const t of f.querySelectorAll('[data-check]')) { t.checked = pay.done[t.getAttribute('data-check')]; t.disabled = !ctl.mine() || ((unread || (none && t.getAttribute('data-check') === 'bill')) && !t.checked); }
}
/** One row in full, beside the grid: what its source gave, then its words with
 *  the signature and earlier replies folded. */
function drawSide(row, grid, ctl) {
  const box = el('aside', 'sb-side');
  box.setAttribute('data-row-side', String(row._key)); box.setAttribute('aria-live', 'polite');
  const first = grid.columns[0], head = el('div', 'sb-side-head');
  head.appendChild(el('h3', null, String(row[first.name] || 'Row')));
  const x = btn('×', 'bcn-btn--ghost sb-x', () => ctl.openRow(null)); x.setAttribute('aria-label', 'Close'); x.setAttribute('data-side-close', '');
  head.appendChild(x); box.appendChild(head);
  const dl = el('dl');
  // Only a build that reads its rows in full has more to show than their cells.
  const cellsOnly = !grid.detail || row._manual;
  // The source's short preview is the start of the text below it.
  const plain = (v) => String(v).replace(/&#?\w+;/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''), full = plain(row._full || '');
  const preview = (v) => full && plain(v).length > 3 && full.startsWith(plain(v));
  grid.columns.slice(1).filter((c) => (c.field || cellsOnly) && !preview(row[c.name] ?? '') && (cellsOnly || !C.siloWrote(row, c.name)) && row[c.name] !== '' && row[c.name] != null).slice(0, cellsOnly ? 12 : 6).forEach((c) => {
    const d = el('div'); d.append(el('dt', null, c.name)); const dd = el('dd'); dd.appendChild(cellInput(c, row[c.name], null, true, true)); d.appendChild(dd); dl.appendChild(d);
  });
  if (dl.children.length) box.appendChild(dl);
  const checks = drawChecks(row, grid, ctl); if (checks) box.appendChild(checks);
  const read = ctl.reading(row);
  if (cellsOnly) { const l = ctl.links(row, null); if (l) box.appendChild(l); return box; }
  if (row._full) {
    const m = C.splitMessage(row._full, C.rowSender(row, grid.columns));
    const body = el('div', 'sb-side-text', m.body); body.setAttribute('data-row-full', ''); box.appendChild(body);
    for (const [k, label] of [['signature', 'Signature'], ['earlier', 'Earlier replies']]) if (m[k]) {
      const d = el('details'); d.setAttribute('data-row-' + k, ''); d.append(el('summary', null, label), el('div', 'sb-side-text', m[k])); box.appendChild(d);
    }
  } else if (read === 'now') box.appendChild(el('p', 'sb-muted', 'Reading…'));
  else {
    const p = el('p', 'sb-error', read || row._miss || 'Not read yet'); box.appendChild(p);
    const again = btn('Try again', 'bcn-btn--ghost', () => ctl.readRow(row._key)); again.setAttribute('data-row-again', ''); box.appendChild(again);
  }
  const about = read !== 'now' && ctl.links(row, box.querySelector('[data-row-full]')); if (about) box.appendChild(about);
  return box;
}

function saysAbout(td, x) { td.replaceChildren(...(x ? [x.words ? el('span', 'bcn-mono', x.words) : el('span', 'bcn-pill', x.possible + ' possible')] : [])); }
function drawGrid(host, build, ctl, canEdit, readError, editing, open, filter) {
  const grid = build.spec.blocks.find((b) => b.type === 'grid');
  const card = el('section', 'bcn-card sb-grid');
  card.setAttribute('data-build-grid', '');
  const head = el('div', 'bcn-card-header sb-grid-head');
  head.appendChild(el('h3', null, grid.title || build.title));
  const side = el('div', 'sb-row');
  if (filter && filter.label) {
    const x = btn(filter.label + ' ×', 'bcn-btn--ghost sv-filter', () => ctl.pick(null)); x.setAttribute('data-build-filter', ''); x.setAttribute('aria-label', 'Show every row, not only ' + filter.label);
    side.appendChild(x);
  }
  side.appendChild(el('span', 'bcn-pill bcn-mono', (filter ? filter.keys.size + ' of ' : '') + rowsSaid((build.rows || []).length)));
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
    // Room for what it holds: past that the table scrolls, it never squeezes.
    const w = NUMERIC.has(c.type) ? 104 : c.type === 'checkbox' ? 84 : c.type === 'choice' ? 124 : c.type === 'date' ? 138 : c.fill || !i ? 190 : 164;
    th.style.width = w + 'px';
    const way = grid.sort && grid.sort.column === c.name ? (grid.sort.dir === 'desc' ? 'descending' : 'ascending') : 'none';
    th.setAttribute('aria-sort', way);
    const arrow = way === 'none' ? '' : way === 'descending' ? ' ↓' : ' ↑';
    if (canEdit) {
      const o = el('button', 'sb-col-name', c.name + arrow); o.type = 'button'; o.setAttribute('data-col-sort', c.name);
      o.addEventListener('click', () => ctl.sortBy(c.name));
      const b = el('button', 'sb-col-more' + (editing === i ? ' is-on' : ''), '⋯'); b.type = 'button'; b.setAttribute('aria-label', 'Change ' + c.name);
      b.setAttribute('data-col-edit', ''); b.setAttribute('aria-pressed', String(editing === i));
      b.addEventListener('click', () => ctl.pickColumn(editing === i ? null : i));
      th.append(o, b);
    } else th.textContent = c.name + arrow;
    hr.appendChild(th);
  });
  const actions = (grid.actions || []).filter((a) => !ctl.refuses(a.skill));
  const rows = build.rows || [];
  // The bill or PO each email is about; an open row says it beside the table.
  const about = open == null && ctl.about();
  if (about) { const th = el('th', 'bcn-th-left rl-col', about.failed ? 'Record, not read' : 'Record'); th.style.width = '150px'; hr.appendChild(th); }
  // The last column holds row actions and a manual row's remove: only drawn
  // when a row has one, so an empty or read-only grid has no blank column.
  const actCol = rows.length > 0 && (actions.length > 0 || (canEdit && rows.some((r) => r._manual)));
  if (actCol) { const th = el('th', 'sb-th-act'); th.style.width = '120px'; hr.appendChild(th); }
  thead.appendChild(hr); table.appendChild(thead);
  const tb = el('tbody');
  const order = C.sortedIndexes(rows, grid.columns, grid.sort, (r) => settled(r, grid.columns)).filter((i) => !filter || filter.keys.has(String(rows[i]._key)));
  order.slice(0, 500).forEach((ri) => {
    const r = rows[ri];
    const over = settled(r, grid.columns);
    const tr = el('tr', [over ? 'sb-over' : '', open === String(r._key) ? 'is-open' : ''].filter(Boolean).join(' ') || null);
    tr.setAttribute('data-row', String(r._key));
    tr.dataset.at = String(ri);
    const pay = B.checksOf(r, grid.pay, grid.columns), opens = (grid.detail && !r._manual) || !!pay;
    if (opens) tr.addEventListener('click', (e) => { if (!e.target.closest('button, a, input, select, textarea')) ctl.openRow(r._key); });
    grid.columns.forEach((c, ci) => {
      const td = el('td');
      // A value from the source can name a record; the person's own cells are theirs to type in.
      if (c.field) { td.dataset.col = c.field; td.dataset.value = String(r[c.name] ?? ''); }
      // Numbers line up under their right-aligned header.
      if (NUMERIC.has(c.type)) td.style.textAlign = 'right';
      const by = C.siloWrote(r, c.name) ? el('span', 'sb-silo', 'SILO') : null;
      let cell = cellInput(c, r[c.name], (v) => { ctl.setCell(r._key, c.name, v); if (by) by.hidden = !C.siloWrote({ ...r, [c.name]: v }, c.name); }, !canEdit || !!c.field, over, !!c.fill || !!(grid.replies && grid.replies.words === c.name));
      // The email a reply came in opens from its row; its dots change it.
      if (by && canEdit && grid.replies && grid.replies.link === c.name) {
        const field = cell, b = el('button', 'sb-col-more', '⋯');
        b.type = 'button'; b.setAttribute('aria-label', 'Change ' + c.name); b.setAttribute('data-link-change', '');
        cell = el('span'); cell.append(cellInput(c, r[c.name], null, true), b);
        b.addEventListener('click', () => { cell.replaceWith(field); field.focus(); });
      }
      if (opens && !ci && c.field && !cell.querySelector('a') && cell.tagName !== 'A') {
        const b = el('button', 'sb-row-open'); b.type = 'button'; b.setAttribute('data-row-open', ''); b.setAttribute('aria-expanded', String(open === String(r._key)));
        b.appendChild(cell); b.addEventListener('click', () => ctl.openRow(open === String(r._key) ? null : r._key)); cell = b;
      }
      if (by) { const w = el('span', 'sb-by-silo'); by.setAttribute('data-by-silo', ''); w.append(cell, by); cell = w; }
      td.appendChild(cell);
      if (!ci && pay && pay.changed && !pay.verified) { const m = el('span', 'bcn-pill bcn-pill--neg', 'Bank details changed'); m.setAttribute('data-row-changed', ''); td.appendChild(m); }
      if (!ci && r._miss) { const m = el('span', 'bcn-pill sb-bad', r._miss); m.setAttribute('data-row-miss', ''); td.appendChild(m); }
      tr.appendChild(td);
    });
    if (about) {
      const td = el('td', 'rl-col'); td.setAttribute('data-row-about', ''); td.dataset.key = String(r._key);
      saysAbout(td, about.get(String(r._key))); tr.appendChild(td);
    }
    if (actCol) {
      const td = el('td', 'sb-td-act');
      actions.forEach((a) => {
        const b = btn(a.label || 'Open', 'bcn-btn--ghost', () => ctl.openReview(a, r));
        b.setAttribute('data-row-action', a.skill);
        td.appendChild(b);
      });
      if (canEdit && r._manual) {
        const x = btn('×', 'bcn-btn--ghost sb-x', () => ctl.removeRow(r._key));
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
  table.appendChild(tb); scroll.appendChild(table);
  const shown = open != null && rows.find((r) => String(r._key) === open);
  if (shown) { const two = el('div', 'sb-grid-two'); two.append(scroll, drawSide(shown, grid, ctl)); card.appendChild(two); }
  else card.appendChild(scroll);
  if (order.length > 500) card.appendChild(el('p', 'sb-muted', 'First 500 of ' + order.length));
  if (canEdit) {
    const foot = el('div', 'bcn-card-foot');
    const add = btn('+ Row', 'bcn-btn--ghost', () => ctl.addRow());
    add.setAttribute('data-row-add', '');
    foot.appendChild(add); card.appendChild(foot);
  }
  host.appendChild(card);
}

/** A block made from the tracker's rows, as they are now: silo-build-views.mjs
 *  figureOf, with how it reads. */
export function figure(build, b) {
  const cols = (build.spec.blocks.find((x) => x.type === 'grid') || {}).columns || [];
  return { ...V.figureOf(b, build.rows || [], cols, { over: (r) => settled(r, cols) }), format: V.formatOf(b, cols) };
}
const CARDS_SHOWN = 24, BLOCKS_MOST = 10, KPIS_MOST = 4;   // as many as SILO itself puts in one (silo-chat/build-lib.mjs)
/** A cell as its words alone, the way the table draws it. */
const cellWords = (c, v) => { const n = cellInput(c, v, null, true, true); return n.textContent; };
function drawCards(host, build, b, ctl, only, open) {
  const grid = build.spec.blocks.find((x) => x.type === 'grid'), cols = grid.columns, at = (n) => cols.find((c) => c.name === n);
  const over = (r) => settled(r, cols), keep = new Set(figure(build, b).keys), all = build.rows || [];
  const rows = C.sortedIndexes(all, cols, grid.sort, over).map((i) => all[i]).filter((r) => keep.has(String(r._key)) && (!only || only.has(String(r._key))));
  const card = el('section', 'bcn-card sv-cards'); card.setAttribute('data-build-cards', b.id);
  const head = el('div', 'bcn-card-header sb-grid-head');
  head.append(el('h3', null, b.title || 'Cards'), el('span', 'bcn-pill bcn-mono', String(rows.length)));
  const list = el('div', 'sv-list');
  for (const r of rows.slice(0, CARDS_SHOWN)) {
    const x = el('button', 'sv-card' + (open === String(r._key) ? ' is-open' : '')); x.type = 'button';
    x.setAttribute('data-card-row', String(r._key)); x.setAttribute('aria-expanded', String(open === String(r._key)));
    x.append(el('b', null, cellWords(cols[0], r[cols[0].name])));
    const facts = el('span', 'sv-facts');
    for (const c of (b.show || []).map(at).filter(Boolean)) {
      if ((r[c.name] ?? '') === '') continue;
      const n = el('span', NUMERIC.has(c.type) || c.type === 'date' ? 'bcn-mono' : null, cellWords(c, r[c.name])); n.title = c.name;
      if (!over(r) && pastDue(c.name, r[c.name])) n.classList.add('is-late');
      facts.append(n);
    }
    if (facts.children.length) x.append(facts);
    x.addEventListener('click', () => ctl.openRow(open === String(r._key) ? null : r._key));
    list.append(x);
  }
  if (!rows.length) list.append(el('p', 'sb-muted', 'No rows'));
  card.append(head, list);
  if (rows.length > CARDS_SHOWN) card.append(el('p', 'sb-muted sv-more', (rows.length - CARDS_SHOWN) + ' more in the table'));
  host.appendChild(card);
}
/** What narrows every block at once. What is picked is the reader's own, and
 *  not part of the build. */
function drawFilters(host, build, b, ctl) {
  const card = el('section', 'bcn-card sb-filters'), bar = el('div', 'bcn-filter-bar'), cols = (build.spec.blocks.find((x) => x.type === 'grid') || {}).columns || [], on = ctl.picks();
  card.setAttribute('data-build-filters', b.id);
  for (const name of b.columns) {
    const l = el('label', 'sb-filter'), s = el('select', 'bcn-field'); s.setAttribute('data-filter', name);
    const all = el('option', null, 'All'); all.value = 'all'; s.appendChild(all);
    const list = B.choicesOf(name, build.rows || [], cols, { over: (r) => settled(r, cols) });
    if (name in on && !list.some(([v]) => v === on[name])) list.push([on[name], on[name] || 'Not set', 0]);
    for (const [v, label, n] of list) { const x = el('option', null, statusWords(name, label) + ' (' + n + ')'); x.value = '=' + v; s.appendChild(x); }
    s.value = name in on ? '=' + on[name] : 'all';
    s.addEventListener('change', () => ctl.narrow(name, s.value === 'all' ? null : s.value.slice(1)));
    l.append(el('span', null, name), s); bar.appendChild(l);
  }
  if (Object.keys(on).length) { const x = btn('Clear', 'bcn-btn--ghost', () => ctl.narrow(null)); x.setAttribute('data-filter-clear', ''); bar.appendChild(x); }
  card.appendChild(bar); host.appendChild(card);
}
/** What SILO wrote over the rows, each line with the rows it stands on. */
function drawBrief(host, build, b, ctl, canEdit, seen) {
  const grid = build.spec.blocks.find((x) => x.type === 'grid'), cols = grid ? grid.columns : [], card = el('section', 'bcn-card sb-brief'); card.setAttribute('data-build-brief', b.id);
  const state = B.briefState(b, build.rows || [], cols, { over: (r) => settled(r, cols) }), busy = ctl.writing(b.id);
  const head = el('div', 'bcn-card-header sb-grid-head'), side = el('div', 'sb-row'); head.append(el('h3', null, b.title || 'Brief'), side);
  if (state === 'old') { const p = el('span', 'bcn-pill bcn-pill--warn', 'Rows changed since'); p.setAttribute('data-brief-old', ''); side.appendChild(p); }
  if (canEdit && ctl.writes() && (busy || state === 'old' || state === 'due' || (state === 'now' && !(b.lines || []).length))) { const w = btn(busy ? 'Writing…' : state !== 'old' ? 'Write it' : 'Update', 'bcn-btn--ghost', () => ctl.write(b.id)); w.disabled = busy; w.setAttribute('data-brief-write', ''); side.appendChild(w); }
  card.appendChild(head);
  // A line stands on rows that are here, and in what the filters leave.
  const at = new Map((seen || build).rows.map((r) => [String(r._key), r])), list = el('div', 'sb-brief-lines');
  (state === 'none' ? [] : b.lines || []).forEach((l, i) => {
    const rows = l.rows.filter((k) => at.has(k)); if (!rows.length) return;
    const p = el('div', 'sb-brief-line'); p.appendChild(el('p', null, l.t));
    const to = el('div', 'sb-row');
    for (const k of rows.slice(0, 3)) { const x = btn(cellWords(cols[0], at.get(k)[cols[0].name]) || 'Row', 'bcn-btn--ghost sb-brief-row', () => ctl.openRow(k)); x.setAttribute('data-brief-row', k); to.appendChild(x); }
    if (rows.length > 3) { const x = btn('All ' + rows.length, 'bcn-btn--ghost sb-brief-row', () => ctl.pick(b.id, i)); x.setAttribute('data-brief-all', String(i)); to.appendChild(x); }
    p.appendChild(to); list.appendChild(p);
  });
  if (!list.children.length) list.appendChild(el('p', 'sb-muted', state === 'none' || (b.lines || []).length ? 'No rows' : 'Not written yet'));
  card.appendChild(list); host.appendChild(card);
}
/** SILO's own reviews, opened from a button. */
function drawActions(host, b, ctl) {
  const items = b.items.filter((a) => !ctl.refuses(a.skill));
  const card = el('section', 'bcn-card sb-acts'); card.setAttribute('data-build-actions', b.id);
  if (b.title) card.appendChild(el('div', 'bcn-card-header')).appendChild(el('h3', null, b.title));
  const row = el('div', 'sb-row');
  for (const a of items) { const x = btn(a.label, 'bcn-btn--ghost', () => ctl.openReview(a, null)); x.setAttribute('data-build-action', a.skill); row.appendChild(x); }
  if (!items.length) row.appendChild(el('span', 'sb-muted', ctl.knows() ? 'No actions' : '…'));
  card.appendChild(row); host.appendChild(card);
}
/** A block made on a newer page: it is there, and this page cannot draw it. */
function drawNewer(host, b) {
  const card = el('section', 'bcn-card'); card.setAttribute('data-build-newer', b.type);
  const head = el('div', 'bcn-card-header');
  head.append(el('h3', null, str(b.title, 80) || 'New block'), btn('Reload to see it', 'bcn-btn--ghost', () => global().location.reload()));
  card.append(head); host.appendChild(card);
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
  const st = { build: clone(build), data: {}, dirty: !build.id || o.changed === true, reading: false, readError: null, panel: null, versions: null, saving: false, editing: null, touched: false, problem: '', question: null, draft: o.changed === true,
    // `wait`: something here is only kept by Save. Without it, what is typed saves itself.
    wait: !build.id || o.changed === true, saved: null, seq: 0, timer: 0, open: null, reads: {}, bills: {}, filling: 0, filled: null, turn: null, pick: null, picks: {}, writing: null, briefTurn: null, lines: { ...(o.lines || {}) }, more: false, arranging: false, phone: false, moved: false, auto: false, before: null, away: [], toBlock: null, did: build.did || null, base: o.base && build.did ? clone(o.base) : null };
  delete st.build.did; delete st.build.edited; delete st.build.undone;
  // A change made from the instructions is shown where it was written, and
  // words whose change did not come back are still there to try again.
  if ((st.did && st.did.lines) || Object.keys(st.lines).length) st.panel = 'lines';
  if (st.build.created_by && st.build.created_by !== o.userId) anyBox(st.build);
  if (build.id && !st.wait) st.saved = clone(st.build);
  const root = el('section', 'sb-build');
  const records = o.records ? o.records() : null;
  root.setAttribute('data-silo-build', st.build.id || 'new');
  host.appendChild(root);
  const mine = () => !st.build.id || !st.build.created_by || st.build.created_by === o.userId;
  const say = (m, t) => { if (o.setStatus) o.setStatus(m, t || 'info', 4000); };
  const grid = () => st.build.spec.blocks.find((b) => b.type === 'grid');
  const touch = () => { st.dirty = st.touched = st.wait = true; st.seq++; draw(); };
  /** Typing: kept by itself on a build already saved. */
  const typedNow = (redraw) => { markDirty(); if (redraw) draw(); soon(); };

  /** Where its columns are still there to hold them, a grid goes on looking for replies. */
  function keepReplies(g, was, name) {
    const next = C.cleanReplies(Object.fromEntries(Object.entries(g.replies).map(([k, v]) => [k, k !== 'connection' && v === was ? name : v])), g.columns);
    if (next) g.replies = next; else delete g.replies;
  }

  /** Blocks made from the rows, after a column of theirs changed. */
  function keepViews(next) {
    const cols = grid().columns, lost = [];
    st.build.spec.blocks = st.build.spec.blocks.flatMap((b) => {
      if (b.type === 'filters') { const kept = b.columns.flatMap((x) => (B.cleanFilters({ columns: [x] }, cols).columns || [])); return kept.length ? [{ ...b, columns: kept }] : []; }
      if (!b.view || newer(b)) return [b];
      const n = next(b), made = ruleOf(n, cols);
      if (!made.view) { lost.push(b.title || 'Cards'); return []; }
      return [{ ...n, ...made }];
    });
    const g = grid(); if (g.pay) { const pay = B.cleanPay(g.pay, cols); if (pay) g.pay = pay; else { delete g.pay; lost.push('Verify before paying'); } }
    for (const k of Object.keys(st.picks)) if (!cols.some((c) => c.name === k)) delete st.picks[k];
    if (lost.length) { say(listed(lost) + ' stood on that column and went with it. Discard brings ' + (lost.length === 1 ? 'it' : 'them') + ' back.', 'error'); }
    showFigures();
  }
  /** The build with the rows its filters leave. */
  function shown(build = st.build) {
    const g = build.spec.blocks.find((b) => b.type === 'grid');
    if (!g || !Object.keys(st.picks).length || !build.spec.blocks.some((b) => b.type === 'filters')) return build;
    return { ...build, rows: B.narrowed(build.rows || [], g.columns, st.picks, { over: (r) => settled(r, g.columns) }) };
  }
  /** What the rows below are narrowed to: { label, keys }, or null. */
  function filterNow() {
    const p = st.pick, b = p && st.build.spec.blocks.find((x) => x.id === p.id && x.view);
    const line = b && b.type === 'brief' ? (b.lines || [])[p.value] : null, now = shown(), f = b && !line && figure(now, b), keys = line ? line.rows : f && (p.value === null ? f.keys : f.groups.get(String(p.value)));
    if (!keys) { st.pick = null; return now === st.build ? null : { label: '', keys: new Set(now.rows.map((r) => String(r._key))) }; }
    if (line) { const left = new Set(now.rows.map((r) => String(r._key))); return { label: b.title || 'Brief', keys: new Set(keys.filter((k) => left.has(k))) }; }
    const when = p.value !== null && b.view.per && readableTime(p.value);
    return { label: b.title + (p.value === null ? '' : ': ' + (when || p.value)), keys: new Set(keys) };
  }
  const members = () => { const f = (st.pick || Object.keys(st.picks).length) && filterNow(); return f ? JSON.stringify([f.label, [...f.keys]]) : ''; };
  /** A typed cell moved its row in or out of what is picked. The table is left
   *  alone while someone is in it, or a press is under way, then drawn again. */
  function refilter() {
    clearTimeout(st.refilter);
    st.refilter = setTimeout(() => {
      if (!root.isConnected) return;
      const at = document.activeElement;
      if (root.matches(':active') || (at && root.contains(at) && at.matches('input, select, textarea') && at.closest('[data-build-grid]'))) { refilter(); return; }
      drawRows();
    }, 200);
  }
  /** Whether the rows are here for this reader: someone else's are not shared. */
  const rowsHere = () => (st.build.rows || []).length > 0 || !st.reading && !st.readError && (mine() || !fromApp(st.build));

  /** What the catalog says of each action, read once for a build that has some. */
  let catalog = null, asking = null;
  const learn = () => (asking ||= (async () => {
    try { const r = await o.db.from('silo_action_capabilities').select('capability, money').limit(2000); if (r.error) throw r.error; catalog = new Map((r.data || []).map((x) => [x.capability, x])); } catch (_) { asking = null; return; }
    if (root.isConnected && B.noMoney(st.build.spec)) quietDraw();
  })());
  /** Details that changed, or another bill, are not what was checked: the ticks go, and the open row says so. */
  function recheck(row) {
    const g = grid(); if (row._checks && !B.heldChecks([row], g)[0]._checks) delete row._checks;
    const box = g.pay && root.querySelector('[data-row-side="' + CSS.escape(String(row._key)) + '"] [data-row-checks]');
    if (box) sayChecks(box, row, g, ctl);
  }
  const refuses = (skill) => { if (!B.noMoney(st.build.spec)) return false; if (!catalog) { void learn(); return true; } return B.moneyAction(skill, catalog.get(skill)); };

  const ctl = {
    mine, refuses, knows: () => !B.noMoney(st.build.spec) || !!catalog, picks: () => st.picks, writes: () => !!(o.briefs && o.briefs()) && !!st.build.id, writing: (id) => st.writing === id,
    write(id) { void writeBrief(id); },
    narrow(name, value) {
      if (name === null) st.picks = {}; else if (value === null) delete st.picks[name]; else st.picks[name] = value;
      drawRows(); if (figures) figures.tiles.rows(st.build); freshBriefs();
      const at = root.querySelector('[data-filter' + (name === null ? '' : '="' + CSS.escape(name) + '"') + ']'); if (at) at.focus({ preventScroll: true });
    },
    tick(key, check, on) {
      const g = grid(), about = st.bills[key]; st.build.rows = st.build.rows.map((r) => {
        if (String(r._key) !== String(key)) return r;
        const t = B.ticking(r, g.pay, check, on, o.userId, new Date().toISOString(), g.columns);
        if (on && about !== undefined && t._checks && t._checks[check]) t._checks[check].about = about;
        return t;
      }); typedNow(true);
      const at = root.querySelector('[data-check="' + check + '"]'); if (at) at.focus({ preventScroll: true });
    },
    pick(id, value = null) {
      st.pick = id === null || (st.pick && st.pick.id === id && st.pick.value === value) ? null : { id, value };
      drawRows();
    },
    setCell(key, name, v) {
      const g = grid(), row = (st.build.rows || []).find((x) => String(x._key) === String(key)); if (!row || row[name] === v) return;
      const over = settled(row, g.columns), among = members();
      row[name] = v;
      const c = g.columns.find((x) => x.name === name) || {}, pick = c.type === 'choice' || c.type === 'checkbox';
      // A pick can move the row; a typed cell is left alone while it is typed in.
      const moved = among !== members();
      if (moved && !pick) refilter();
      recheck(row);
      typedNow(pick && (moved || (g.pay && [g.pay.changed, g.pay.column].includes(name)) || over !== settled(row, g.columns) || (g.sort && g.sort.column === name)));
      if (pick && !root.contains(document.activeElement)) { const at = root.querySelector('tr[data-row="' + CSS.escape(String(row._key)) + '"] [aria-label="' + CSS.escape(name) + '"]'); if (at) at.focus({ preventScroll: true }); }
    },
    fills: () => !!(grid() || {}).source,
    sortBy(name) {
      const g = grid(), was = g.sort && g.sort.column === name ? g.sort.dir : '';
      g.sort = { column: name, dir: was === 'asc' ? 'desc' : 'asc' }; typedNow(true);
      const at = root.querySelector('[data-col-sort="' + CSS.escape(name) + '"]'); if (at) at.focus();
    },
    openRow(key) {
      st.open = key == null ? null : String(key); draw();
      const row = st.open != null && (st.build.rows || []).find((r) => String(r._key) === st.open);
      // Under a long table, or on a phone, it opens below what is on screen.
      const side = root.querySelector('[data-row-side]'); if (side) side.scrollIntoView({ block: 'nearest' });
      if (row && !row._full && !row._miss) void ctl.readRow(key);
    },
    reading: (row) => st.reads[String(row._key)],
    // Tried and given up on is not read either.
    unread: (row) => fromApp(st.build) && !!grid().detail && !row._manual && !row._full,
    // Looked for, and SILO has none it could be.
    billless: (row) => st.bills[String(row._key)] === NO_BILL,
    /** The bill or PO an email is about: only for rows read from a connected app. */
    links(row, body) {
      const g = grid();
      if (!records || !fromApp(st.build) || row._manual) return null;
      const key = String(row._key), now = () => (st.build.rows || []).find((r) => String(r._key) === key);
      return records.panel(key, saidBy(row, g.columns).words, { text: body, edit: mine(), row: now, columns: () => grid().columns,
        /** The bill as it is now: ticks made about another one, or another amount, go. */
        whole: () => { const r = now(); return !r || !grid().detail || !!r._full; },
        bill(found) {
          const about = B.briefMark([{ _key: '', found }], [{ name: 'found' }]);
          const r = now(); st.bills[key] = about; if (!r) return;
          // Nothing to match: that tick says what is not so.
          const wrong = about === NO_BILL && mine() && !!(r._checks && r._checks.bill); if (wrong) { delete r._checks.bill; if (!Object.keys(r._checks).length) delete r._checks; }
          const held = r._checks && Object.values(r._checks);
          if (!held || !mine() || held.every((t) => t.about === about)) { recheck(r); if (wrong) typedNow(false); return; }
          if (held.some((t) => t.about !== undefined && t.about !== about)) delete r._checks; else for (const t of held) t.about = about;
          recheck(r); typedNow(false);
        },
        pick(type, id) {
          const r = now(); if (!r) return;
          const next = { ...r._pick }; if (id) next[type] = id; else delete next[type];
          if (Object.keys(next).length) r._pick = next; else delete r._pick;
          delete st.bills[key]; recheck(r);
          typedNow(false);
        } });
    },
    about() {
      if (!records || !fromApp(st.build)) return null;
      const list = (st.build.rows || []).filter((r) => !r._manual).slice(0, 200), sig = JSON.stringify(list.map((r) => [r._key, (r._full || '').length, r._pick]));
      if (st.aboutSig !== sig) {
        const run = st.aboutRun = {}; st.aboutSig = sig;
        records.all(list, grid().columns).catch(() => Object.assign(new Map(), { failed: true })).then((m) => {
          if (st.aboutRun !== run) return;
          st.about = m;
          // The column that is there says what was read now, also where that is
          // nothing or could not be; a new one waits until nobody is typing.
          const cells = [...root.querySelectorAll('[data-row-about]')], th = root.querySelector('th.rl-col');
          cells.forEach((td) => saysAbout(td, m.get(td.dataset.key)));
          if (th) th.textContent = m.failed ? 'Record, not read' : 'Record';
          else if ((m.size || m.failed) && st.open == null && !root.contains(document.activeElement)) draw();
        });
      }
      return st.about && (st.about.size || st.about.failed) ? st.about : null;
    },
    async readRow(key) {
      const k = String(key), g = grid(), src = g && st.build.spec.sources.find((s) => s.id === g.source);
      if (!src || !g.detail || st.reads[k] === 'now') return;
      const reads = st.reads, asked = fillAsk(st.build);
      reads[k] = 'now'; draw();
      try {
        const full = C.detailText(await readApp(o, { connection: src.connection, connection_id: src.connection_id, tool: g.detail.tool, arguments: C.detailArguments(g.detail, k) }), g.detail);
        if (!full) throw new Error('Could not be read');
        if (st.reads !== reads) return;
        const row = asked === fillAsk(st.build) && st.build.rows.find((r) => String(r._key) === k);
        if (row) { row._full = full; delete row._miss; }
        delete reads[k];
      } catch (e) { if (st.reads !== reads) return; reads[k] = String(e && e.message || e); }
      draw();
    },
    addRow() {
      const g = grid(); const r = { _key: 'm' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), _manual: true };
      g.columns.forEach((c) => { r[c.name] = ''; }); st.pick = null;
      st.build.rows = [...(st.build.rows || []), C.newRow(r, g.columns)]; typedNow(true);
    },
    removeRow(key) { st.build.rows = st.build.rows.filter((x) => String(x._key) !== String(key)); typedNow(true); },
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
      const col = C.cleanColumn({ ...was, name, type: next.type, options: next.options, start: next.start, fill: next.fill, from: was.name });
      if (col.fill && col.fill !== was.fill) st.offer = [...new Set([...(st.offer || []).filter((n) => n !== was.name), col.name])];
      if (g.sort && g.sort.column === was.name) g.sort.column = col.name;
      g.columns[i] = col;
      if (g.replies) keepReplies(g, was.name, col.name);
      // What stands on this column goes by its new name (`from`, until below);
      // where its new type cannot hold it up, it goes, and says so.
      keepViews((b) => b);
      st.build.rows = C.reshapeRows(st.build.rows || [], g.columns);
      delete col.from; st.editing = null; touch();
    },
    removeColumn(i) {
      const g = grid(); if (g.columns.length <= 1) { say('A table keeps at least one column.', 'error'); return; }
      const [gone] = g.columns.splice(i, 1); if (g.sort && g.sort.column === gone.name) delete g.sort;
      if (g.replies) keepReplies(g);
      keepViews((b) => (b.show && b.show.includes(gone.name) ? { ...b, show: b.show.filter((n) => n !== gone.name) } : b));
      st.build.rows = C.reshapeRows(st.build.rows || [], g.columns); st.editing = null; touch();
    },
    setItem(bi, i, done) { st.build.spec.blocks[bi].items[i].done = done; typedNow(true); },
    setNotes(bi, text) { st.build.spec.blocks[bi].text = text.slice(0, 4000); typedNow(); },
    setCalculation(bi, calc) { st.build.spec.blocks[bi].calculation = calc; typedNow(); },
    openReview(a, r) {
      if (refuses(a.skill)) { say('This build has no money actions.', 'error'); return; }
      // SILO's own task has a card here, so it can say which build it is from.
      if (a.skill === 'create_silo_task') { newTask(a, r); return; }
      if (o.openReview) o.openReview(a.skill, r ? String(r[a.name_column] ?? '').slice(0, 150) : '');
    },
  };

  /** What went wrong with a save stays on the build until one goes through. */
  const notSaved = (m) => { st.problem = m; say(m, 'error'); };
  const whySaved = (e) => (/row-level security|permission|42501/i.test(String(e && e.message)) ? 'Not saved: your access does not allow this change.' : 'Not saved: ' + String(e && e.message || e));
  const kept = (row) => { st.saved = clone({ ...st.build, ...row }); delete st.saved.did; };
  /** What a save writes. Its clock goes along only where it was changed here: a
   *  copy opened before it was stopped in another tab must not start it again. */
  const sameClock = (a, b) => JSON.stringify(sorted(a || null)) === JSON.stringify(sorted(b || null));
  const patchOf = (row) => { const was = st.saved || st.base || o.base; if (!was || !sameClock(was.schedule, row.schedule)) return row; const { schedule: _s, ...rest } = row; return rest; };
  /** The clock as it is there now, where the save did not say. */
  const clockIs = (patch, row, there) => {
    if ('schedule' in patch || there.schedule === undefined) return row;
    const now = there.schedule ? C.cleanSchedule(there.schedule) : null;
    if (sameClock(st.build.schedule, row.schedule)) st.build.schedule = now;
    return { ...row, schedule: now };
  };
  /** Being placed, with something in it that Done or Cancel has yet to save. */
  const waiting = () => !!st.arranging && !!(st.moved || st.dirty);
  const itself = () => !st.wait && !!st.build.id && mine() && !!o.companyId;
  function soon() {
    clearTimeout(st.timer);
    if (itself() && st.dirty) st.timer = setTimeout(() => { void keep(); }, KEEP_AFTER_MS);
  }
  /** What was typed on a saved build, saved; not while blocks are being placed,
   *  which is no build yet. Where the build was saved again
   *  meanwhile (a run, another tab), it is laid over that. */
  function keep() {
    clearTimeout(st.timer);
    // Left with nothing placed, and a row read for it has come in since.
    if (st.arranging && !st.moved && st.dirty && !root.isConnected) void placedNow(false);
    if (!itself() || !st.dirty || st.saving || st.arranging) return keeping.get(st.build.id) || Promise.resolve();
    const id = st.build.id, going = keepNow().finally(() => { if (keeping.get(id) === going) keeping.delete(id); });
    keeping.set(id, going);
    return going;
  }
  async function keepNow() {
    // A redraw only where something on it changed: nobody's typing is interrupted.
    let over = !!st.problem, redrawn = false;
    st.lost = [];
    st.saving = true; st.problem = ''; flagHead();
    try {
      for (let tries = 0; ; tries++) {
        const seq = st.seq, row = rowOf(st.build), patch = patchOf(row);
        let q = o.db.from('silo_builds').update(patch).eq('id', st.build.id);
        if (Number.isInteger(st.build.version)) q = q.eq('version', st.build.version);
        const r = await q.select('id, version, updated_at, schedule, next_run_at').maybeSingle();
        if (r.error) throw new Error(r.error.message);
        if (r.data) {
          Object.assign(st.build, { version: r.data.version, updated_at: r.data.updated_at, next_run_at: r.data.next_run_at });
          const clock = JSON.stringify(row.schedule || null); kept(clockIs(patch, row, r.data)); if (JSON.stringify(st.saved.schedule || null) !== clock) over = true; st.versions = null;
          if (st.seq === seq && !st.wait) st.dirty = st.touched = false;
          break;
        }
        const now = await o.db.from('silo_builds').select('*').eq('id', st.build.id).maybeSingle();
        if (now.error) throw new Error(now.error.message);
        const there = now.data && normalise(now.data);
        if (!there) { st.wait = true; for (const k of ['id', 'version', 'shared', 'created_by', 'updated_at', 'next_run_at']) delete st.build[k]; root.setAttribute('data-silo-build', 'new'); over = true; throw new Error('this build was deleted. Save again to keep it as a new one.'); }
        if (tries >= 3) throw new Error('it keeps changing. Try again.');
        // Whatever is half typed counts as typed.
        const at = document.activeElement; if (at && root.contains(at) && at.blur) at.blur();
        const drawn = JSON.stringify(st.build.spec);
        st.build = laidOver(st.saved, st.build, there, st.lost); st.saved = clone(there); over = true;
        if (JSON.stringify(st.build.spec) !== drawn) redrawn = true;
      }
      if (o.onSaved) o.onSaved(clone(st.build));
    } catch (e) { notSaved(whySaved(e)); over = true; } finally {
      st.saving = false; if (over) draw(); else flagHead();
      if (redrawn) showFigures();
      if (st.dirty && !st.problem) soon();
    }
  }
  async function save(asNew) {
    clearTimeout(st.timer);
    if (st.saving) { if (!keeping.has(st.build.id)) return; await keeping.get(st.build.id); if (!st.dirty) return; }
    if (!o.companyId) { notSaved('Not saved: choose a workspace first.'); return; }
    st.problem = ''; st.question = null;
    st.saving = true; paintHead();
    const seq = st.seq;
    try {
      if (!st.build.id && asNew !== true) {
        // A second build of one name is only ever the person's choice.
        const same = await o.db.from('silo_builds').select('*').eq('company_entity_id', o.companyId).eq('title', st.build.title).order('updated_at', { ascending: false }).limit(1);
        if (same.error) throw new Error(same.error.message);
        const there = (same.data || [])[0] && normalise(same.data[0]);
        if (there) {
          const held = o.heldBuild && o.heldBuild(there.id);
          const update = ['Update it', 'update', () => {
            const mine = st.build; st.question = null;
            const fresh = { ...clone(mine), schedule: mine.schedule || undefined };
            const g = fresh.spec.blocks.find((b) => b.type === 'grid');
            // Written rows are numbered r1, r2 in every build: these are other rows.
            if (!g || !g.source) fresh.rows = (fresh.rows || []).map((r) => ({ ...r, _key: 'm' + crypto.randomUUID().slice(0, 13) }));
            letGo(); st.build = applyRevision(there, fresh, 'revise'); st.saved = clone(there); delete st.build.did;
            for (const x of mine.spec.asks || []) cameFrom(st.build, x);
            st.dirty = st.draft = true; draw(); void save();
          }];
          st.question = { words: 'Not saved yet. You already have “' + there.title + '”' + (held ? ', with changes not saved.' : '.'), options: [
            ...(!held && sameRows(there, st.build) ? [update] : []), ['Save as new', 'new', () => { void save(true); }]] };
          return;
        }
      }
      const row = rowOf(st.build);
      let r, patch = row;
      if (st.build.id && mine()) {
        patch = patchOf(row);
        let q = o.db.from('silo_builds').update(patch).eq('id', st.build.id);
        if (Number.isInteger(st.build.version)) q = q.eq('version', st.build.version);
        r = await q.select('id, version, shared, created_by, forked_from, updated_at, schedule, next_run_at, last_run_at, last_run_outcome, last_run_note, rows').maybeSingle();
        if (!r.error && !r.data) {
          // Changed since it was opened (a scheduled run, another tab): read
          // what is there now; the person's edit is not written over it.
          const now = await o.db.from('silo_builds').select('*').eq('id', st.build.id).maybeSingle();
          if (!now.data && !now.error) {
            for (const k of ['id', 'version', 'shared', 'created_by', 'updated_at', 'next_run_at']) delete st.build[k];
            root.setAttribute('data-silo-build', 'new');
            notSaved('Not saved: this build was deleted. Save again to keep it as a new one.');
            return;
          }
          if (now.data) { letGo(); st.build = normalise(now.data) || st.build; st.dirty = st.wait = st.draft = false; st.did = st.base = null; kept(); draw(); }
          notSaved('Not saved: this build changed since you opened it. Showing the latest; make your change again.');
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
      if (st.did && st.did.lines && st.panel === 'lines' && !Object.keys(st.lines).length) st.panel = null;
      st.wait = st.draft = false; st.versions = null; st.did = st.base = st.filled = st.offer = null; delete st.build.removed_rows;
      kept(clockIs(patch, row, r.data));
      // Typed while it was saving: that saves itself next.
      st.dirty = st.touched = st.seq !== seq;
      if (o.onSaved) o.onSaved(clone(st.build));
    } catch (e) {
      notSaved(whySaved(e));
    } finally { st.saving = false; draw(); soon(); }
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
    const out = await refresh(read, o, { withApps: true, draft: st.draft });
    // A newer saved one took its place meanwhile: what was read is not it.
    if (st.build !== read) return run(pressed);
    st.data = out.data; st.readError = out.gridError; st.reading = false;
    showFigures();
    if (st.build.id && JSON.stringify(st.build.rows || []) !== before) { st.dirty = true; st.seq++; }
    st.aboutSig = null; st.aboutRun = null; st.about = null;
    const got = readWords(rows, out, st.build);
    st.checked = { at: new Date(), ...got };
    if (got.ok && st.build.id && st.build.created_by === o.userId && reads && reads === whatItReads(st.build)) { try { global().localStorage.setItem(checkedKey(st.build.id), JSON.stringify({ at: st.checked.at.toISOString(), reads })); } catch { /* this device keeps nothing */ } }
    draw();
    if (pressed) say(checkedWords(st.checked), got.ok ? 'pos' : 'neg');
    await fillNew(); soon();
  }

  /** A redraw that waits for the cell being typed in. */
  function quietDraw() {
    if (st.arranging) return;   // drawn when that is over
    const at = document.activeElement;
    if (!at || !root.contains(at) || !at.matches('.sb-cell, textarea, .sb-revise input, .sb-col-menu input')) { draw(); return; }
    at.addEventListener('blur', () => setTimeout(() => { if (root.isConnected) quietDraw(); }, 250), { once: true });
  }
  /** The cell being typed in, if any. */
  const typing = () => { const at = document.activeElement; return at && root.contains(at) && at.matches('.sb-body input, .sb-body textarea, .sb-body select, .sb-body [contenteditable]') ? at : null; };
  /** Another build takes this one's place: what is still being read for it goes nowhere. */
  const letGo = () => { st.turn = null; st.filling = 0; st.filled = null; st.reads = {}; };
  /** The rows waiting for SILO, a run's worth at a time. */
  async function fillNew() {
    const g = grid(), src = g && g.source && st.build.spec.sources.find((s) => s.id === g.source);
    if (!src || !mine() || st.filling || !C.needsFill(g.columns, g.detail)) return;
    const due = C.dueRows(st.build.rows || []);
    if (!due.length) return;
    const turn = st.turn = {}, asked = fillAsk(st.build), waited = new Map(due.map((r) => [String(r._key), JSON.stringify(r._due)]));
    st.filling = due.length; st.filled = null; quietDraw();
    try {
      const got = await fillFor(o, st.build, g, src, due);
      if (st.turn !== turn) return;
      // Asked something else meanwhile: that is asked instead.
      if (asked !== fillAsk(st.build)) { letGo(); return fillNew(); }
      // A row asked again meanwhile keeps waiting for that.
      const was = st.build.rows || [], still = new Set(was.filter((r) => waited.get(String(r._key)) === JSON.stringify(r._due)).map((r) => String(r._key)));
      const now = grid(), laid = C.applyFill(was, now ? now.columns : [], Object.fromEntries(Object.entries(got.patches || {}).filter(([k]) => still.has(k))));
      if (laid.rows.some((r, i) => r !== was[i])) { st.build.rows = laid.rows; st.dirty = true; st.seq++; }
      st.filled = { n: laid.filled, empty: laid.empty, of: due.length, unread: got.unread || 0, stopped: got.stopped, writes: !!now && now.columns.some((c) => c.fill) };
    } catch (e) { if (st.turn !== turn) return; st.filled = { error: String(e && e.message || e) }; }
    st.filling = 0; quietDraw(); soon();
  }
  const blankFor = (names) => (st.build.rows || []).filter((r) => !r._manual && !r._due && names.some((n) => (r[n] ?? '') === '')).length;

  /** One line above the build: what the change did, and what SILO filled in. */
  function changeLine() {
    const d = st.did, f = st.filled, g = grid();
    const offer = ((d && d.offer) || []).concat(st.offer || []).filter((n, i, a) => a.indexOf(n) === i && g && g.source && g.columns.some((c) => c.name === n && c.fill));
    const n = offer.length && !st.filling ? blankFor(offer) : 0, left = g && !st.filling ? C.dueRows(st.build.rows || [], Infinity).length : 0;
    if (!d && !st.filling && !f && !n) return null;
    const box = el('div', 'sb-change'); box.setAttribute('data-build-change', ''); box.setAttribute('role', 'status');
    const say1 = (t, cls, key) => { const x = el('span', cls, t); if (key) x.setAttribute(key, ''); box.appendChild(x); };
    if (d) {
      const b = el('b', null, d.said[0]); b.setAttribute('data-change-did', ''); box.appendChild(b);
      d.said.slice(1, 4).forEach((t) => say1(t));
      if (d.said.length > 4) say1(d.said.length - 4 + ' more');
      if (d.rows) say1(d.rows, null, 'data-change-rows');
      (d.undone || []).forEach((t) => say1(t, 'sb-bad', 'data-change-undone'));
      if (d.unmatched) {
        // Who typed in which is read now, and again at the press: a row can be
        // typed in while the offer stands. Then the offer is made again.
        const rows = d.unmatched.rows, ours = () => (st.build.rows || []).filter((r) => rows.includes(String(r._key)) && typedIn(r, g.columns)).map((r) => String(r._key)), own = ours();
        const away = (keys) => () => { if (String(ours()) !== String(own)) { draw(); return; } const gone = new Set(keys); st.build.rows = st.build.rows.filter((r) => !gone.has(String(r._key))); d.unmatched = null; d.rows = ''; st.dirty = true; st.seq++; draw(); };
        say1(rowsSaid(rows.length) + ' not in what it reads now' + (own.length ? ', ' + own.length + ' with your typing' : ''), null, 'data-change-unmatched');
        const bare = rows.filter((k) => !own.includes(k));
        const drop = (label, keys) => { const x = btn(label, 'bcn-btn--ghost', away(keys)); x.setAttribute('data-change-drop', String(keys.length)); box.appendChild(x); };
        if (bare.length && own.length) drop('Remove the ' + bare.length + ' you have not typed in', bare);
        drop(own.length ? 'Remove all ' + rows.length : 'Remove ' + (rows.length === 1 ? 'it' : 'them'), rows);
      }
      if (d.lost) say1(d.lost, 'sb-bad', 'data-change-lost'); else if (d.typed) say1(d.typed, null, 'data-change-typed');
    }
    if (st.filling) say1('Reading ' + rowsSaid(st.filling) + '…', 'sb-muted', 'data-build-filling');
    else if (f) {
      if (f.error) say1(f.error, 'sb-bad', 'data-build-filled');
      else {
        const words = !f.writes ? 'Read ' + (f.of - f.unread) + ' of ' + rowsSaid(f.of) : f.n ? 'Filled on ' + f.n + ' of ' + rowsSaid(f.of) : '';
        if (words) say1(words, null, 'data-build-filled');
        // Read and left blank is not the same as not read.
        if (f.writes && f.empty) say1((words ? f.empty : rowsSaid(f.empty)) + ' read, nothing to fill in', null, words ? 'data-build-empty' : 'data-build-filled');
        else if (!words && !f.unread) say1('Nothing filled in yet', null, 'data-build-filled');
      }
      if (f.unread) say1(f.unread + ' could not be read', 'sb-bad');
      if (f.stopped === 'credit') say1('AI credit is used up', 'sb-bad');
    }
    const more = (label, on) => { const x = btn(label, 'bcn-btn--ghost', on); x.setAttribute('data-build-fill', ''); box.appendChild(x); };
    if (n && mine()) more('Fill the ' + rowsSaid(n) + ' already here', () => {
      st.build.rows = C.askFill(st.build.rows, g.columns, offer).rows; st.offer = null; if (d) d.offer = [];
      st.dirty = true; st.seq++; void fillNew();
    });
    else if (left && mine() && f) more('Fill ' + Math.min(left, C.FILL_LIMIT) + ' more', () => void fillNew());
    if (d && mine()) {
      const ends = el('span', 'sb-change-ends'); box.appendChild(ends);
      const sv = btn(st.saving ? 'Saving…' : 'Save', 'bcn-btn--primary', () => { void save(); }); sv.setAttribute('data-build-save', ''); sv.disabled = st.saving; ends.appendChild(sv);
      if (st.base) {
        const drop = btn('Discard', 'bcn-btn--ghost', () => {
          if (st.touched && drop.textContent === 'Discard') { drop.textContent = 'Discard your edits too'; return; }
          const back = st.base, held = o.baseDirty === true || !back.id;
          letGo(); st.build = back; st.did = st.base = st.offer = null; st.draft = false; st.touched = held; st.problem = ''; st.panel = null; st.open = null;
          st.dirty = st.wait = held; st.seq++;
          if (!held) { kept(); if (o.onSaved) o.onSaved(clone(back)); }
          draw(); void readFigures(); say('The change is gone', 'pos');
        });
        drop.setAttribute('data-build-discard-change', ''); ends.appendChild(drop);
      }
    }
    return box;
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

  /** A task from this build, or one of its rows: private to the person, with
   *  the way back to the build in its notes. */
  function newTask(a, r) {
    if (!st.build.id) { say('Save the build first.', 'error'); return; }
    const about = r ? String(r[a.name_column] ?? '').replace(/\s+/g, ' ').trim() : '', from = document.activeElement;
    const box = el('div', 'bcn-card sb-panel sb-new-task'); box.setAttribute('data-build-task', ''); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'New task');
    const title = el('input', 'bcn-field'), due = el('input', 'bcn-field');
    title.maxLength = 200; title.value = about.slice(0, 200); title.setAttribute('aria-label', 'Task'); title.placeholder = 'Task'; due.type = 'date'; due.setAttribute('aria-label', 'Due');
    const shut = () => { st.panel = st.task = null; draw(); if (from && from.isConnected) from.focus(); };
    const go = btn('Create task', 'bcn-btn--primary', async () => {
      const name = title.value.trim(); if (!name || go.disabled) return;
      go.disabled = true;
      try {
        const may = await o.db.rpc('silo_operation_on_for_me', { p_capability: 'create_silo_task' });
        if (may.error || may.data !== true) throw new Error('This is turned off for you in this workspace.');
        const notes = 'Build: ' + (st.build.title || 'Build') + (about ? ' · ' + about : '') + '\n' + location.origin + '/v2/today.html?canvas=beacon&build=' + st.build.id;
        const made = await o.db.from('launch_tasks').insert({ company_entity_id: o.companyId, task_title: name, status: 'open', assigned_to_user_id: o.userId, due_date: due.value || null, notes, created_by: o.userId, is_private: true }).select('id').single();
        if (made.error) throw new Error('The task was not created. ' + made.error.message);
        const open = el('a', 'bcn-btn bcn-btn--ghost', 'Open task'); open.href = '/v2/tasks.html?task=' + encodeURIComponent(made.data.id); open.setAttribute('data-task-open', '');
        const x = btn('Close', 'bcn-btn--ghost', shut);
        box.replaceChildren(el('span', null, 'Task created: ' + name), open, x); x.focus(); say('Task created', 'pos');
      } catch (e) { go.disabled = false; say(String((e && e.message) || e), 'error'); }
    });
    go.setAttribute('data-task-create', '');
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });
    box.append(title, due, go, btn('Cancel', 'bcn-btn--ghost', shut));
    st.panel = 'task'; st.task = box; draw(); title.focus();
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

  /** What the build is told to do, a line for each thing. */
  function linesPanel() {
    const box = el('div', 'bcn-card sb-panel sb-lines'), was = (st.did && st.did.lines) || {};
    box.setAttribute('data-build-lines', '');
    const lines = C.linesOf(st.build), now = {};
    const edits = () => Object.fromEntries(Object.entries(st.lines).filter(([k, t]) => t && lines.some((l) => l.key === k && l.text !== t)));
    let go, undo;
    const flag = () => { const n = Object.keys(edits()).length; if (go) { go.disabled = !n; undo.disabled = !n; } };
    const fit = (t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
    for (const l of lines) {
      const row = el('div', 'sb-line'), id = 'sb-line-' + l.key;
      const name = el('label', null, l.label); name.htmlFor = id;
      const cell = el('div'), t = el('textarea', 'bcn-field'); t.id = id; t.rows = 1; t.maxLength = C.LINE_MAX; t.setAttribute('data-build-line', l.key);
      t.value = st.lines[l.key] ?? l.text; t.readOnly = !mine() || !o.revise;
      if (l.key === 'purpose') t.placeholder = 'What is this for?';
      const old = el('s'); old.setAttribute('data-line-was', l.key);
      const show = () => { const v = t.value.trim(), before = v !== l.text ? l.text : l.key in was ? was[l.key] : ''; const ch = v !== l.text || (l.key in was && was[l.key] !== l.text); row.classList.toggle('is-changed', ch); old.textContent = before; old.hidden = !ch || !before; };
      t.addEventListener('input', () => { st.lines[l.key] = t.value.trim(); fit(t); show(); flag(); });
      // A line is what the build does, so it is never blank.
      t.addEventListener('change', () => { if (t.value.trim()) return; delete st.lines[l.key]; t.value = l.text; fit(t); show(); flag(); });
      cell.append(t, old); row.append(name, cell); box.appendChild(row); show(); now[l.key] = t;
    }
    requestAnimationFrame(() => Object.values(now).forEach(fit));
    if (mine() && o.revise) {
      const acts = el('div', 'sb-line-acts');
      go = btn('Preview changes', 'bcn-btn--primary', () => { const e = edits(); void change(Object.entries(e).map(([k, t]) => lines.find((l) => l.key === k).label + ': ' + t).join('\n'), e); });
      go.setAttribute('data-lines-preview', '');
      undo = btn('Undo edits', 'bcn-btn--ghost', () => { st.lines = {}; draw(); });
      undo.setAttribute('data-lines-undo', '');
      acts.append(go, undo); box.appendChild(acts); flag();
    }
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
        letGo(); Object.assign(st.build, { title: old.title, spec: { ...old.spec, ...askIds(st.build.spec.asks) }, rows: old.rows }); st.panel = null; touch(); void readFigures();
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
  const body = el('div', 'sb-body'), page = body;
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
    if (!B || !arranged() && !st.build.spec.blocks.some((b) => CHART[b.type])) { if (figures) { figures.tiles.destroy(); figures.node.remove(); figures = null; } return; }
    const fresh = !figures;
    if (!figures) {
      const node = el('div', 'sb-charts');
      node.setAttribute('data-build-figures', '');
      figures = { node, tiles: B.tiles(node, { db: o.db, setStatus: say, onTable: o.rowWork && onRows, onPoint: o.onPoint, look: o.look,
        own: (id) => slots.get(id), fixed: (id) => (st.build.spec.blocks.find((b) => b.id === id) || {}).type === 'grid',
        figure: (b, block) => (rowsHere() ? figure(shown(b), block) : null), onPick: (id, value) => ctl.pick(id, value) }) };
    }
    // The tracker stands in one of these tiles, so nothing is drawn over a cell
    // that is being typed in.
    const at = !fresh && !st.arranging && arranged() && typing();
    if (at) { if (!st.figuresLater) { st.figuresLater = true; at.addEventListener('blur', () => setTimeout(() => { if (st.figuresLater && root.isConnected) { st.figuresLater = false; showFigures(); } }, 250), { once: true }); } return; }
    figures.node.classList.toggle('sb-phone', !!st.phone);
    figures.tiles.arrange(st.arranging && !st.phone ? placing : null);
    figures.tiles.show(clone(st.build), st.data).then(() => { if (st.toBlock) { const b = root.querySelector('.dw[data-widget-id="' + st.toBlock + '"]'); st.toBlock = null; if (b) { b.scrollIntoView({ block: 'nearest' }); const m = b.querySelector('[data-tile-do="move"]'); if (m) m.focus({ preventScroll: true }); } } }).catch((e) => { figures.node.replaceChildren(el('p', 'sb-error', String(e && e.message || e))); });
  }

  /* ---------------------------------------------- its blocks, placed by hand */
  const arranged = () => V.isArranged(st.build);
  /** What this page draws itself, a holder for each block: in its tile once the
   *  tiles are drawn, and under them until then. */
  const slots = new Map();
  const blocksNow = () => st.build.spec.blocks;
  /** Where SILO puts everything when nobody has placed it. */
  function automatic() {
    const bare = blocksNow().map(({ at: _at, ...b }) => b), B = global().SiloBoards;
    const drawn = B.widgetsOf({ ...st.build, spec: { ...st.build.spec, blocks: bare } }, st.data, (b) => (rowsHere() ? figure(st.build, b) : null));
    // A total drawn over a chart is a block like any other from here on.
    let n = Math.max(0, ...bare.map((b) => Number(b.id.slice(1)) || 0));
    for (const w of drawn) {
      const own = bare.find((b) => b.id === w.id);
      if (own) { own.at = w.layout; continue; }
      const src = st.build.spec.sources.find((s) => s.sql === w.query_sql);
      if (src && bare.length >= BLOCKS_MOST) say(w.title + ' is left out: a build holds ' + BLOCKS_MOST + ' blocks.', 'warn');
      else if (src) bare.push({ type: 'kpi', id: 'b' + (n += 1), title: w.title, source: src.id, value: w.visual_config.y_field, sum: true, at: w.layout });
    }
    const order = { cards: 0, grid: 1 }, at = V.placed([...bare].sort((a, b) => (order[a.type] ?? 0.5) - (order[b.type] ?? 0.5)));
    return bare.map((b) => ({ ...b, at: at.get(b.id) }));
  }
  const placing = {
    moved(at) {
      for (const b of blocksNow()) { const now = at.get(b.id); if (now && JSON.stringify(now) !== JSON.stringify(b.at)) { b.at = V.cleanAt(now) || b.at; st.moved = true; st.auto = false; } }
    },
    said(id, at) { const b = blocksNow().find((x) => x.id === id); if (b && voice) voice.textContent = (b.title || b.type) + ': column ' + (at.x + 1) + ', row ' + (at.y + 1) + ', ' + at.w + ' wide, ' + at.h + ' high'; },
    act(what, id) {
      const b = blocksNow().find((x) => x.id === id); if (!b) return;
      if (what === 'remove') {
        if (blocksNow().length < 2) { say('A build keeps at least one block.', 'error'); return; }
        st.build.spec.blocks = blocksNow().filter((x) => x !== b); st.away.push(b);
        if (st.pick && st.pick.id === id) st.pick = null;
        say((b.title || 'Block') + ' removed', 'info');
        redrawPlaces();
      } else addBlock({ ...clone(b), title: ((b.title || b.type.replace(/_/g, ' ')) + ' copy').slice(0, 80) });
    },
  };
  function redrawPlaces(to) { st.moved = true; st.auto = false; st.toBlock = to || null; draw(); showFigures(); }
  function addBlock(b) {
    const all = blocksNow();
    if (all.length >= BLOCKS_MOST) { say('A build holds ' + BLOCKS_MOST + ' blocks. Remove one first.', 'error'); return; }
    if (b.type === 'kpi' && all.filter((x) => x.type === 'kpi').length >= KPIS_MOST) { say('A build holds ' + KPIS_MOST + ' figures. Remove one first.', 'error'); return; }
    const back = st.away.indexOf(b); if (back >= 0) st.away.splice(back, 1);
    const { at: was, ...made } = clone(b), most = Math.max(0, ...[...all, ...st.away].map((x) => Number(String(x.id).slice(1)) || 0));
    if (back < 0) made.id = 'b' + (most + 1);
    const at = V.placed([...all, made]).get(made.id);
    made.at = was ? { ...at, w: was.w, h: was.h, x: Math.min(at.x, 12 - was.w) } : at;
    st.build.spec.blocks = [...all, made];
    say((made.title || 'Block') + (back < 0 ? ' added' : ' is back'), 'info');
    redrawPlaces(made.id);
  }
  /** What can be added without asking SILO: [label, block]. */
  function addable() {
    const g = grid(), has = (b) => blocksNow().some((x) => x.type === b.type && JSON.stringify(x.view || null) === JSON.stringify(b.view || null));
    const cols = g ? g.columns : [], title = (n, x) => (x + ' ' + n.toLowerCase()).slice(0, 80);
    const views = !g ? [] : [['Open rows', { type: 'kpi', title: 'Open', view: { of: 'count', open: true } }],
      ...cols.filter((c) => c.type === 'money').map((c) => ['Total ' + c.name, { type: 'kpi', title: title(c.name, 'Open'), view: { of: 'sum', column: c.name, open: true } }]),
      ...cols.filter((c) => ['choice', 'person'].includes(c.type)).map((c) => ['By ' + c.name, { type: 'bars', title: title(c.name, 'By'), view: { of: 'count', by: c.name } }]),
      ['Cards', { type: 'cards', title: 'Open', view: { open: true }, show: cols.slice(1, 4).map((c) => c.name) }]];
    const made = views.flatMap(([l, b]) => { const v = V.cleanView(b, cols, b.type); return v.view && !has({ ...b, view: v.view }) ? [[l, { ...b, view: v.view, ...(v.show ? { show: v.show } : {}) }]] : []; });
    const one = (t) => blocksNow().some((x) => x.type === t), by = cols.filter((c) => ['choice', 'checkbox', 'date'].includes(c.type)).slice(0, B.FILTERS_MAX).map((c) => c.name);
    if (g && o.briefs && o.briefs()) {
      if (by.length && !one('filters')) made.push(['Filters', { type: 'filters', title: 'Filters', columns: by }]);
      if (!one('brief')) made.push(['Brief', { type: 'brief', title: 'Brief', view: { open: true } }]);
      if (!one('actions')) made.push(['Create a task', { type: 'actions', title: 'Actions', items: [{ skill: 'create_silo_task', label: 'Create a task' }] }]);
    }
    return [...st.away.map((b) => ['Put back ' + (b.title || b.type), b]), ...made, ['Notes', { type: 'notes', title: 'Notes', text: '' }], ['Checklist', { type: 'checklist', title: 'Checklist', items: [] }]];
  }
  async function arrange() {
    // What was just typed is saved first, on its own.
    if (itself() && (st.dirty || st.saving)) { await keep(); if (st.problem) return; }
    if (!global().SiloBoards) return;
    await global().SiloBoards.parts();
    if (st.arranging) return;
    if (st.reading || st.saving || st.writing) { say('Still ' + (st.reading ? 'reading' : st.saving ? 'saving' : 'writing') + '. Try again.', 'info'); return; }
    if (!arranged()) {
      const out = blocksNow().find((b) => CHART[b.type] && b.source && !((st.data || {})[b.source] || {}).rows);
      if (out) { say((out.title || 'A figure') + ' could not be read. Refresh, then arrange.', 'error'); return; }
    }
    st.before = clone(blocksNow()); st.away = []; st.moved = st.phone = false; st.panel = null; st.question = null; st.open = null;
    if (!arranged()) st.build.spec.blocks = automatic();
    st.arranging = true; draw(); showFigures();
    const d = root.querySelector('[data-arrange-done]'); if (d) d.focus();
  }
  /** Kept as placed, or put back as it was. */
  async function placedNow(keepIt) {
    if (!st.arranging) return;
    const moved = keepIt && st.moved;
    st.arranging = st.phone = false; if (!moved) st.build.spec.blocks = st.before;
    // Reset and left at that: SILO places it again, and what comes later too.
    else if (st.auto) st.build.spec.blocks = blocksNow().map(({ at: _at, ...b }) => b);
    st.before = null; st.away = []; st.auto = false;
    if (moved) { st.dirty = st.touched = true; st.seq++; }
    st.moved = false; draw(); showFigures();
    const a = root.querySelector('[data-build-arrange]'); if (a) a.focus();
    if (!moved) { soon(); return; }
    if (!itself()) { say('Save to keep it', 'info'); return; }
    await keep();
    if (st.problem) return;
    if (st.lost && st.lost.length) say('Saved without ' + st.lost.join(', ') + ': this build was changed elsewhere.', 'warn'); else say('Arrangement saved', 'pos');
  }
  function placingBar(acts) {
    const done = btn('Done', 'bcn-btn--primary', () => { void placedNow(true); }); done.setAttribute('data-arrange-done', '');
    const add = el('select', 'bcn-field'); add.setAttribute('aria-label', 'Add a block'); add.setAttribute('data-arrange-add', '');
    const list = addable(); add.append(el('option', null, '+ Add block'), ...list.map(([l], i) => { const op = el('option', null, l); op.value = String(i); return op; }));
    add.firstChild.value = '';
    add.addEventListener('change', () => { const b = list[Number(add.value)]; add.value = ''; if (b) addBlock(b[1]); });
    const reset = btn('Reset', 'bcn-btn--ghost', () => { st.build.spec.blocks = automatic(); redrawPlaces(); st.auto = true; }); reset.setAttribute('data-arrange-reset', '');
    const ph = btn('Phone', 'bcn-btn--ghost', () => { st.phone = !st.phone; draw(); showFigures(); }); ph.setAttribute('data-arrange-phone', ''); ph.setAttribute('aria-pressed', String(!!st.phone));
    const back = btn('Cancel', 'bcn-btn--ghost', () => { void placedNow(false); }); back.setAttribute('data-arrange-cancel', '');
    add.disabled = reset.disabled = !!st.phone;
    voice = el('span', 'sb-voice'); voice.setAttribute('role', 'status');
    acts.append(done, add, reset, ph, back, voice);
  }

  let headEl = null, voice = null;
  // An edit marks the build unsaved IN PLACE: a cell's change fires on blur,
  // which is the mousedown of whatever is pressed next, so rebuilding the
  // header there swallowed that press (edit a cell, then Refresh: nothing).
  function markDirty() {
    st.dirty = st.touched = true; st.seq++;
    if (figures) figures.tiles.rows(st.build);
    freshCards(); freshBriefs();
    flagHead();
  }
  /** The cards as the rows are now, where a cell edit does not redraw the rest. */
  function freshCards() {
    for (const n of root.querySelectorAll('[data-build-cards]')) {
      const b = st.build.spec.blocks.find((x) => x.id === n.getAttribute('data-build-cards')), filter = b && filterNow();
      if (!b) continue;
      const at = document.createDocumentFragment(); drawCards(at, st.build, b, ctl, filter && filter.keys, st.open);
      n.replaceWith(at);
    }
  }
  /** The filter bar as the rows are now. */
  function freshBriefs() {
    for (const n of root.querySelectorAll('[data-build-filters], [data-build-brief]')) {
      const id = n.getAttribute('data-build-filters') || n.getAttribute('data-build-brief'), b = st.build.spec.blocks.find((x) => x.id === id);
      if (!b) continue;
      const held = n.contains(document.activeElement), col = held && document.activeElement.getAttribute('data-filter');
      const at = document.createDocumentFragment(); if (b.type === 'filters') drawFilters(at, st.build, b, ctl); else drawBrief(at, st.build, b, ctl, mine(), shown());
      const next = at.firstElementChild; n.replaceWith(at);
      const to = held && ((col && next.querySelector('[data-filter="' + CSS.escape(col) + '"]')) || next.querySelector('button:not(:disabled)')); if (to) to.focus({ preventScroll: true });
    }
  }
  /** One brief written over the rows as they are now. */
  async function writeBrief(id) {
    const b = st.build.spec.blocks.find((x) => x.id === id); if (!b || st.writing) return;
    const g = grid(), cols = g.columns, rows = B.briefRows(b, st.build.rows || [], cols, { over: (r) => settled(r, cols) }), given = C.sortedIndexes(rows, cols, g.sort, (r) => settled(r, cols)).map((i) => rows[i]), of = B.briefOf(given, cols, g.detail), turn = st.briefTurn = {};
    st.writing = id; freshBriefs();
    let failed = '';
    try {
      const got = await briefFor(o, st.build, b, given);
      if (st.briefTurn !== turn) return;
      const lines = B.briefLines(got && got.lines, new Set(rows.map((r) => String(r._key)))), now = st.build.spec.blocks.find((x) => x.id === id && x.type === 'brief');
      if (!lines.length) throw new Error(got && got.stopped === 'credit' ? 'AI credit is used up' : 'nothing came back');
      // The mark is of the rows it read, so a row changed meanwhile shows.
      if (now) { now.lines = lines; now.of = of; markDirty(); soon(); }
    } catch (e) { if (st.briefTurn !== turn) return; failed = String(e && e.message || e); }
    st.writing = null; freshBriefs();
    if (failed) say('Not written: ' + failed, 'error');
  }
  /** Not saved and nothing is about to save it. */
  const loose = () => st.dirty && (!itself() || !!st.problem);
  const saveWords = () => (st.saving || (st.dirty && !loose()) ? 'Saving…' : !st.dirty && st.build.id ? '✓ Saved' : 'Save');
  function flagHead() {
    const flag = headEl && headEl.querySelector('[data-build-unsaved]');
    if (flag) flag.hidden = !loose();
    const drop = headEl && headEl.querySelector('[data-build-dropped]');
    if (drop) drop.hidden = !loose();
    const sv = root.querySelector('[data-build-save]');
    if (sv) { sv.textContent = saveWords(); sv.disabled = saveWords() !== 'Save'; } else paintHead();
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
        const done = () => { const v = str(inp.value, 100); if (v && v !== b.title) { b.title = v; st.dirty = st.wait = true; st.seq++; } paintHead(); };
        inp.addEventListener('blur', done);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = b.title; inp.blur(); } });
      });
    }
    top.appendChild(title);
    const pills = el('div', 'sb-pills');
    if (mine()) { const p = el('span', 'bcn-pill sb-unsaved', 'Not saved'); p.setAttribute('data-build-unsaved', ''); p.hidden = !loose(); pills.appendChild(p); }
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
    if (st.arranging) { placingBar(acts); headEl.appendChild(acts); return; }
    if (mine()) {
      if (!st.did) {
        const sv = btn(saveWords(), 'bcn-btn--primary', () => { void save(); });
        sv.setAttribute('data-build-save', ''); sv.disabled = saveWords() !== 'Save';
        acts.appendChild(sv);
      }
      if (b.id && !st.did) {
        const back = askOnce('Discard', 'Go back to the saved one?', 'Discard', async () => {
          const r = await o.db.from('silo_builds').select('*').eq('id', b.id).maybeSingle();
          const was = !r.error && r.data && normalise(r.data);
          if (!was) { say('The saved one could not be read.', 'error'); return false; }
          letGo(); st.build = was; st.dirty = st.touched = st.draft = st.wait = false; st.offer = null; kept(); st.problem = ''; st.panel = null; st.versions = null;
          if (o.onSaved) o.onSaved(clone(was));
          draw(); void readFigures(); say('Back to the saved one', 'pos');
        }, { key: 'discard' });
        back.setAttribute('data-build-dropped', ''); back.hidden = !loose(); acts.appendChild(back);
      }
    }
    if (b.spec.sources.length) {
      const rn = btn(st.reading ? 'Reading…' : 'Refresh', 'bcn-btn--ghost', () => run(true));
      rn.setAttribute('data-build-run', ''); rn.disabled = st.reading; acts.appendChild(rn);
    }
    const ls = btn('Instructions', 'bcn-btn--ghost', () => { st.panel = st.panel === 'lines' ? null : 'lines'; draw(); });
    ls.setAttribute('data-build-instructions', ''); ls.setAttribute('aria-expanded', String(st.panel === 'lines')); acts.appendChild(ls);
    if (mine()) {
      const sc = btn(b.schedule ? 'Schedule ✓' : 'Schedule', 'bcn-btn--ghost', () => { st.panel = st.panel === 'schedule' ? null : 'schedule'; draw(); });
      sc.setAttribute('data-build-schedule', ''); acts.appendChild(sc);
      if (o.arrange && o.arrange() && global().SiloBoards) { const ar = btn('Arrange', 'bcn-btn--ghost sb-arrange', () => { void arrange(); }); ar.setAttribute('data-build-arrange', ''); acts.appendChild(ar); }
    }
    // What is pressed now and then, behind one button.
    let less = acts;
    if (b.id && mine()) {
      const more = el('div', 'sb-more'), menu = el('div', 'bcn-card sb-more-menu');
      menu.hidden = !st.more; less = menu;
      const open = btn('More', 'bcn-btn--ghost', () => { st.more = !st.more; menu.hidden = !st.more; open.setAttribute('aria-expanded', String(st.more)); if (st.more) menu.querySelector('button').focus(); });
      open.setAttribute('data-build-more', ''); open.setAttribute('aria-expanded', String(!!st.more));
      const shut = () => { st.more = false; menu.hidden = true; open.setAttribute('aria-expanded', 'false'); };
      more.addEventListener('keydown', (e) => { if (e.key === 'Escape' && st.more) { e.stopPropagation(); shut(); open.focus(); } });
      more.addEventListener('focusout', (e) => { if (e.relatedTarget && !more.contains(e.relatedTarget)) shut(); });
      const sh = btn(b.shared ? 'Unshare' : 'Share', 'bcn-btn--ghost', () => { shut(); void setShared(!b.shared); });
      sh.setAttribute('data-build-share', '');
      const vs = btn('Versions', 'bcn-btn--ghost', () => { shut(); st.panel = st.panel === 'versions' ? null : 'versions'; draw(); if (st.panel && !st.versions) loadVersions(); });
      vs.setAttribute('data-build-versions', '');
      const mo = btn(b.spec.money === 'off' ? 'Allow money actions' : 'No money actions', 'bcn-btn--ghost', () => { shut(); if (st.build.spec.money === 'off') delete st.build.spec.money; else st.build.spec.money = 'off'; typedNow(true); say(st.build.spec.money === 'off' ? 'Money actions are off in this build' : 'Money actions are allowed in this build', 'info'); });
      mo.setAttribute('data-build-money', ''); if (o.briefs && o.briefs()) menu.append(sh, vs, mo); else menu.append(sh, vs); more.append(open, menu); acts.appendChild(more);
    }
    if (b.id) {
      const fk = btn('Copy', 'bcn-btn--ghost', () => {
        const copy = clone(st.build);
        for (const k of ['id', 'version', 'shared', 'created_by', 'last_run_at', 'last_run_outcome', 'last_run_note', 'last_run_added', 'updated_at', 'next_run_at']) delete copy[k];
        delete copy.spec.asks; delete copy.removed_rows;
        copy.forked_from = st.build.id; copy.title = (st.build.title + ' copy').slice(0, 100);
        if (o.openBuild) o.openBuild(copy);
      });
      fk.setAttribute('data-build-copy', ''); less.appendChild(fk);
    }
    if (b.id && mine() && o.onDeleted) less.appendChild(deleteButton(b, { db: o.db, setStatus: (m, t) => say(m, t) }, () => o.onDeleted(b.id)));
    headEl.appendChild(acts);
  }

  async function change(t, edited) {
    if (st.arranging) await placedNow(true);
    // What was just typed is saved first, so the change starts from it.
    if (itself() && st.dirty) await keep();
    const mode = mine() ? 'revise' : 'fork';
    if (o.revise) o.revise(t, contextOf(st.build, mode, mode === 'revise' ? edited : null), mode, clone(st.build), st.dirty);
  }
  /** A line typed to SILO while this build is open. True where it is taken. */
  function asked(q, elsewhere) {
    const kind = o.revise ? changeOf(q, st.build) : '';
    if (kind === 'change') { change(q); return true; }
    if (kind !== 'maybe') return false;
    st.question = { words: '“' + q + '”', options: [['Change this build', 'change', () => { st.question = null; change(q); }],
      ['Ask SILO', 'ask', () => { st.question = null; draw(); elsewhere(); }]] };
    draw();
    root.querySelector('[data-build-question] button').focus();
    return true;
  }

  /** Where a list was scrolled to, put back once it is drawn again. */
  function scrolled(node) {
    const at = ['.sb-grid-scroll', '.sv-list', '.sb-side'].map((q) => { const n = node.querySelector(q); return n && (n.scrollTop || n.scrollLeft) ? [q, n.scrollTop, n.scrollLeft] : null; }).filter(Boolean);
    return () => at.forEach(([q, top, left]) => { const n = node.querySelector(q); if (n) { n.scrollTop = top; n.scrollLeft = left; } });
  }
  /** The rows and cards alone, for a changed filter: what is being typed
   *  anywhere else in the build is not touched. */
  function drawRows() {
    clearTimeout(st.refilter);
    const was = root.querySelector('[data-build-grid]'); if (!was) { draw(); return; }
    const filter = filterNow(), at = document.createDocumentFragment();
    if (figures) figures.tiles.pick(st.pick);
    drawGrid(at, st.build, ctl, mine(), st.readError, st.editing, st.open, filter);
    was.replaceWith(at);
    freshCards(); wireGrid();
  }
  /** What the page hangs on the table once it is drawn. */
  function wireGrid() {
    const g = grid(), node = root.querySelector('[data-build-grid]');
    if (o.onGrid && g) o.onGrid({ id: 'grid', title: g.title || st.build.title, byPlace: pairedByPlace(st.build) }, st.build.rows || [], g.columns, node);
    // The rows the notice this was opened from is about.
    const fresh = o.freshRows && st.build.id ? o.freshRows(st.build.id) : null;
    if (fresh && node) node.querySelectorAll('tr[data-row]').forEach((tr) => { if (fresh.has(tr.dataset.row) && tr.firstElementChild) tr.firstElementChild.appendChild(el('span', 'bcn-pill bcn-pill--accent ci-new', 'New')); });
    if (g && g.source && node) void onRows({ id: 'grid', title: g.title || '' }, gridRows(g), node, null);
  }

  function draw() {
    clearTimeout(st.refilter);
    // Turned off here or in another tab: what is open under it closes.
    const off = B.noMoney(st.build.spec);
    // At once. What is money among the dates being tried waits for the catalog.
    if (off && !st.moneyOff && o.onMoney) { o.onMoney(false); void learn().then(() => { if (catalog && B.noMoney(st.build.spec)) o.onMoney(true); }); }
    if (off !== !!st.moneyOff && records) records.left();
    st.moneyOff = off;
    root.textContent = '';
    headEl = el('header', 'sb-head');
    root.appendChild(headEl);
    paintHead();
    if (st.problem) { const p = el('p', 'sb-error', st.problem); p.setAttribute('role', 'alert'); p.setAttribute('data-build-problem', ''); root.appendChild(p); }
    if (st.question) {
      const card = el('div', 'bcn-card sb-ask'); card.setAttribute('data-build-question', ''); card.setAttribute('role', 'group');
      card.appendChild(el('span', null, st.question.words));
      st.question.options.forEach(([label, key, on], i) => { const x = btn(label, i ? 'bcn-btn--ghost' : 'bcn-btn--primary', on); x.setAttribute('data-build-answer', key); card.appendChild(x); });
      root.appendChild(card);
    }
    const line = changeLine();
    if (line) root.appendChild(line);
    if (st.panel === 'schedule') root.appendChild(schedulePanel());
    if (st.panel === 'task' && st.task) root.appendChild(st.task);
    if (st.panel === 'lines') root.appendChild(linesPanel());
    if (st.panel === 'versions') root.appendChild(versionsPanel());
    const told = mine() && o.noticeLine && o.noticeLine(st.build);
    if (told) root.appendChild(told);
    root.appendChild(body);
    // What SILO says about these rows stays put while they are drawn again.
    for (const n of [...body.children]) if (!n.matches('[data-board-needs], .tc-tried')) n.remove();
    // The figures keep their node: a cell edit redraws the build around them.
    if (figures) body.appendChild(figures.node);
    const canEdit = mine(), filter = filterNow();
    if (figures) { figures.tiles.pick(st.pick); figures.tiles.rows(st.build); }
    if (st.build.spec.blocks.some((b) => b.view && !newer(b)) && !st.reading && !rowsHere()) { const p = el('p', 'sb-muted', 'Its figures need rows only its owner can see'); p.setAttribute('data-build-unshown', ''); body.appendChild(p); }
    const inPlaces = arranged();
    body.classList.toggle('sb-arranged', inPlaces); root.classList.toggle('is-arranging', !!st.arranging);
    for (const id of [...slots.keys()]) if (!inPlaces || !st.build.spec.blocks.some((b) => b.id === id && !CHART[b.type])) { slots.get(id).remove(); slots.delete(id); }
    st.build.spec.blocks.forEach((b, bi) => {
      let body = page;
      if (inPlaces && !CHART[b.type]) {
        const was = slots.get(b.id), slot = was || el('div', 'sb-slot'), at = scrolled(slot);
        body = slot; slot.textContent = ''; slot.inert = !!st.arranging; slots.set(b.id, slot);
        if (!figures || !figures.node.contains(slot)) page.appendChild(slot);
        queueMicrotask(at);
      }
      if (b.type === 'grid') drawGrid(body, st.build, ctl, canEdit, st.readError, st.editing, st.open, filter);
      else if (b.type === 'cards') { if (rowsHere()) drawCards(body, st.build, b, ctl, filter && filter.keys, st.open); }
      else if (newer(b)) drawNewer(body, b);
      else if (b.type === 'filters') { if (rowsHere()) drawFilters(body, st.build, b, ctl); }
      else if (b.type === 'brief') drawBrief(body, st.build, b, ctl, canEdit, shown());
      else if (b.type === 'actions') drawActions(body, b, ctl);
      else if (b.type === 'checklist') drawChecklist(body, b, bi, ctl, canEdit);
      else if (b.type === 'notes') drawNotes(body, b, bi, ctl, canEdit);
      else if (b.type === 'what_if') drawWhatIf(body, b, bi, ctl);
    });
    if (records && !root.querySelector('[data-row-links]') && st.open == null) records.left();
    wireGrid();
    // The cell the figures waited for went with this redraw.
    if (st.figuresLater && !typing()) setTimeout(() => { if (st.figuresLater && root.isConnected) { st.figuresLater = false; showFigures(); } }, 250);
    if (st.arranging) return;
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
      change(t);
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
    const out = await refresh(st.build, o, { withApps: false, draft: st.draft, replies: st.draft || !st.build.id });
    st.data = out.data; st.readError = out.gridError; st.reading = false;
    showFigures();
    if (root.isConnected || !host.isConnected) draw();
    // Only what nobody has saved yet: opening a saved one reads nothing new.
    if (st.draft || !st.build.id) await fillNew();
  }
  return { root, get build() { return clone(st.build); }, get dirty() { return st.dirty; },
    /** Edited here, or a change to a saved build: not to be lost by leaving. */
    get unsaved() { return mine() && (loose() && (!!st.build.id || st.touched) || waiting()); },
    get placing() { return waiting(); }, refuses,
    /** Typed and on its way to being saved by itself; `settle` does it now. */
    get saving() { return st.dirty && !loose() && !st.arranging; }, settle: keep, asked, save, refresh: run,
    /** One figure as drawn, for a question about something on it. */
    tile: (id) => (figures ? figures.tiles.tile(id) : null),
    /** An email not opened yet, read in full. */
    async full(key) {
      const row = (st.build.rows || []).find((r) => String(r._key) === String(key));
      if (row && !row._full && grid() && grid().detail && !row._manual) await ctl.readRow(key);
    },
    /** This build as it stands now, read again as this person: { build, data },
     *  or null where it is no longer there for them. What nobody has saved yet
     *  is only here, so it is taken from here. */
    async again() {
      let now = clone(st.build);
      // What is on the page as this read begins. Whatever is typed, saved or
      // read after that is newer than what this read brings back.
      const turn = st.asking = {};   // its own: a fill under way keeps going
      let seq = st.seq, at = st.build, version = at.version, shown = st.data;
      const still = () => st.asking === turn && st.seq === seq && st.build === at && at.version === version;
      if (now.id) {
        const saved = await stored(o, now.id);
        if (!saved) return null;
        if (mine() && !st.dirty && !st.wait) {
          const full = new Map((now.rows || []).filter((r) => r._full).map((r) => [String(r._key), r._full])), was = now.version;
          now = saved;
          (now.rows || []).forEach((r) => { if (!r._full && full.has(String(r._key))) r._full = full.get(String(r._key)); });
          // Saved again since it was opened, with nothing typed here: the page
          // shows what the question is about, not what it was.
          if (now.version !== was && still() && !st.arranging && !st.saving && !st.reading && !root.contains(document.activeElement)) {
            letGo(); st.build = clone(now); st.did = st.base = st.offer = null; kept();
            const typed = root.querySelector('.sb-revise input').value; draw(); root.querySelector('.sb-revise input').value = typed;
            seq = st.seq; at = st.build; version = at.version; shown = st.data;
          }
        }
      }
      const saved = now.rows || [], out = await refresh(now, o, { draft: st.draft });
      const byPlace = pairedByPlace(now);
      if (byPlace) now.rows = saved;
      // What moved since is shown beside the answer, never the old figure. A
      // read that failed leaves its own figure as it was, and says so.
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      if (st.asking === turn && st.data === shown && same(now.spec.sources, st.build.spec.sources)) {
        const had = st.data || {}, failed = Object.keys(out.data).filter((k) => out.data[k].error);
        const next = { ...out.data, ...Object.fromEntries(failed.filter((k) => had[k]).map((k) => [k, had[k]])) };
        if (Object.keys(next).some((k) => !same(next[k], had[k]))) { st.data = next; if (!st.arranging) showFigures(); }
        const old = now.spec.blocks.filter((b) => CHART[b.type] && failed.includes(b.source) && (had[b.source] || {}).rows).map((b) => b.title);
        if (out.gridError && (st.build.rows || []).length) old.push(grid().title || st.build.title);
        if (old.length) say(old.filter(Boolean).join(', ') + ' could not be read just now and may be out of date.', 'warn');
      }
      // Rows known by their place could take another's note, and a change nobody
      // has saved (a version put back) holds the rows it is of: both stay.
      if (still() && now.version === version && !out.gridError && !byPlace && !st.wait && !st.saving && !st.reading && !root.contains(document.activeElement)) {
        // An email read in full meanwhile stays read.
        const full = new Map((st.build.rows || []).filter((r) => r._full).map((r) => [String(r._key), r._full]));
        const rows = clone(now.rows || []).map((r) => (full.has(String(r._key)) ? { ...r, _full: full.get(String(r._key)) } : r));
        if (!same(rows, st.build.rows || [])) { st.build.rows = rows; if (figures) figures.tiles.rows(st.build); drawRows(); }
      }
      return { build: now, asSaved: byPlace || fromApp(now), data: out.data, gridError: out.gridError };
    },
    /** Drawn again where nobody is typing. */
    redraw() { if (!st.arranging && !root.contains(document.activeElement)) draw(); },
    schedule() { st.panel = 'schedule'; draw(); },
    /** Its clock was changed elsewhere on this page: what is saved from here says the same. */
    clock(schedule, next) { for (const b of [st.build, st.saved, st.base]) if (b) { b.schedule = schedule || null; b.next_run_at = next || null; } if (!st.arranging) paintHead(); },
    /** The header again, once a switch it depends on is known. */
    head() { if (!st.arranging) paintHead(); freshBriefs(); } };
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
  ['Board', 'Reads', 'Schedule', 'Last run', 'Updated', ''].forEach((h) => hr.appendChild(el('th', null, h)));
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
    if (b.resume) name.appendChild(el('span', 'bcn-pill sb-unsaved', 'Not saved'));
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
    tr.appendChild(el('td', 'bcn-mono', b.updated_at ? new Date(b.updated_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'));
    const end = el('td', 'sb-td-act');
    // A dashboard is deleted where it is edited; someone else's build is theirs.
    if (b.id && !b.dashboard && b.created_by === o.userId && o.onDeleted) end.appendChild(deleteButton(b, o, () => { tr.remove(); o.onDeleted(b.id); }, ' sb-x'));
    tr.appendChild(end);
    tb.appendChild(tr);
  });
  t.appendChild(tb); box.appendChild(t);
}

const gridOf = (b) => b.spec.blocks.find((x) => x.type === 'grid');
const sourceOf = (b) => { const g = gridOf(b); return g && b.spec.sources.find((s) => s.id === g.source); };
const fromApp = (b) => (sourceOf(b) || {}).kind === 'app';
/** A report's rows with no id, and columns typed beside them: read again, a
 *  typed value goes with the place in the list, not with the row. So these
 *  cannot be asked about one at a time, and are taken as they were saved. */
export const pairedByPlace = (b) => (sourceOf(b) || {}).kind === 'sql' && gridOf(b).columns.some((c) => !c.field) && (b.rows || []).some((r) => !r._manual && /^#\d+$/.test(String(r._key)));

/** The saved build as it is now: null where it is gone or not this person's to
 *  read. A read that failed says so, so it is never taken for "gone". */
async function stored(o, id) {
  await keeping.get(id);
  const r = await o.db.from('silo_builds').select('*').eq('id', id).maybeSingle();
  if (r.error) throw new Error(r.error.message || 'It could not be read just now.');
  if (r.data) return normalise(r.data);
  const sh = await o.db.rpc('silo_builds_shared', { p_id: id });
  if (sh.error) throw new Error(sh.error.message || 'It could not be read just now.');
  return Array.isArray(sh.data) && sh.data[0] ? normalise({ ...sh.data[0], rows: [] }) : null;
}

export async function load(o, id) {
  await keeping.get(id);
  const r = await o.db.from('silo_builds').select('*').eq('id', id).maybeSingle();
  if (!r.error && r.data) return normalise(r.data);
  // Someone else's shared build: its design, filled by this reader's own reads.
  const sh = await o.db.rpc('silo_builds_shared', { p_id: id });
  const row = !sh.error && Array.isArray(sh.data) ? sh.data[0] : null;
  return row ? normalise({ ...row, rows: [] }) : null;
}

if (typeof window !== 'undefined') {
  window.SiloBuilds = Object.freeze({ missedRun, runTrouble, normalise, fromTiles, fromAnswer, liveDates, cameFrom, reopened, changeOf, mayChange, sameBuild, sameDesign, applyRevision, contextOf, rowOf, refresh, readApp, mount, list, load, whatChanged, laidOver, figure, namedIn, pickNamed, findNamed, core: C });
}
