// A build's filters, brief, action buttons, money setting and the checks before
// a payment. Pure, and shared by the answer that makes them, the run that
// writes a brief and the canvas that draws them (v2/silo-build-brief.mjs is a
// VERBATIM copy, pinned by scripts/tests/silo-build-brief.test.mjs).
import { cleanView, rowsIn, dayOf } from './silo-build-views.mjs';

const text = (v, n) => typeof v === 'string' ? Array.from(v.replace(/\s+/g, ' ').trim()).slice(0, n).join('') : '';
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const said = (v) => String(v).trim().toLowerCase();
const named = (cols, n) => { const t = text(n, 40); return t ? (cols || []).find((c) => c.name === t) || (cols || []).find((c) => c.from === t) : null; };

/* ----------------------------------------------------------- finished rows */
export const STATUS_NAME = /\b(status|stage)\b/i;
const PAID_NAME = /^(date paid|paid|paid (on|at|date)|payment date)$/i;
const SETTLED = /^(paid|paid in full|cancell?ed|void|voided|rejected|closed|done|completed?|resolved|dismissed|archived|ignored?|not an issue|not needed|no action( needed)?)$/i;
export const plain = (v) => String(v ?? '').trim().replace(/_/g, ' ');
/** The row itself says it is over, so its due date no longer runs. A status
 *  decides, and where there are several they must all say so; only without
 *  one does a payment date speak for it. */
export function settled(row, cols) {
  const said = cols.filter((c) => STATUS_NAME.test(plain(c.name)) && plain(row[c.name]));
  if (said.length) return said.every((c) => SETTLED.test(plain(row[c.name])));
  return cols.some((c) => PAID_NAME.test(plain(c.name)) && (row[c.name] === true || /^(true|yes|\d{4}-\d{2}-\d{2}.*)$/i.test(plain(row[c.name]))));
}

/* ---------------------------------------------------------------- filters */
export const FILTERS_MAX = 4;
export const PICKS_MAX = 20;
/** What a date column can be narrowed to. */
export const WHEN = [['past', 'Past due'], ['7', 'Next 7 days'], ['30', 'Next 30 days'], ['none', 'No date']];
/** The columns a filter bar offers: { columns } or { why }. */
export function cleanFilters(raw, columns) {
  const list = (Array.isArray(raw?.columns) ? raw.columns : []).slice(0, FILTERS_MAX);
  const out = [];
  for (const n of list) {
    const c = named(columns, n);
    if (!c) return { why: `the grid has no column "${text(n, 40)}"` };
    if (!['choice', 'checkbox', 'date', 'text'].includes(c.type)) return { why: `"${c.name}" is ${c.type}: filter by a choice, checkbox, date or short text column` };
    if (!out.includes(c.name)) out.push(c.name);
  }
  return out.length ? { columns: out } : { why: 'filters needs 1 to 4 columns' };
}
/** What one filter offers now: [value, label, how many rows]. */
export function choicesOf(name, rows, columns, o = {}) {
  const c = (columns || []).find((x) => x.name === name); if (!c) return [];
  const count = (v) => narrowed(rows, columns, { [name]: v }, o).length;
  if (c.type === 'date') return WHEN.map(([v, l]) => [v, l, count(v)]);
  if (c.type === 'checkbox') return [['yes', 'Yes', count('yes')], ['no', 'No', count('no')]];
  const held = new Map((c.options || []).map((x) => [said(x), x]));
  for (const r of rows || []) if (!blank(r[name]) && !held.has(said(r[name]))) held.set(said(r[name]), String(r[name]).trim());
  const all = [...held.values()].map((v) => [v, v, count(v)]);
  if ((rows || []).some((r) => blank(r[name]))) all.push(['', 'Not set', count('')]);
  // The most held first, where the column has no order of its own.
  return (c.type === 'choice' ? all : all.sort((a, b) => b[2] - a[2])).slice(0, PICKS_MAX);
}
/** The rows left by what is picked: { column: value }. A column that is gone
 *  narrows nothing. A settled row is never past due. */
export function narrowed(rows, columns, picks, { over = () => false, today = undefined } = {}) {
  const on = Object.entries(picks || {}).map(([n, v]) => [(columns || []).find((c) => c.name === n), v]).filter(([c, v]) => c && v !== undefined && v !== null);
  if (!on.length) return rows || [];
  const opts = today ? { today } : {};
  return (rows || []).filter((r) => on.every(([c, v]) => {
    const cell = r[c.name];
    if (c.type === 'date') {
      if (v === 'none') return !dayOf(cell);
      if (v === 'past' && over(r)) return false;
      return rowsIn([r], { where: [{ column: c.name, due: v === 'past' ? 'past' : Number(v) }] }, columns, opts).rows.length === 1;
    }
    if (c.type === 'checkbox') return (cell === true || said(cell) === 'true') === (v === 'yes');
    return v === '' ? blank(cell) : !blank(cell) && said(cell) === said(v);
  }));
}

/* ------------------------------------------------------------------ brief */
export const LINES_MAX = 8;
export const LINE_ROWS_MAX = 12;
export const LINE_CHARS = 240;
/** How many rows one brief is written from, in the order they are shown. */
export const BRIEF_ROWS = 60;
/** A brief as stored: { view, lines?, of? } or { why }. */
export function cleanBrief(raw, columns) {
  const v = cleanView({ view: raw?.view && typeof raw.view === 'object' ? raw.view : {} }, columns, 'cards');
  if (!v.view) return v;
  const lines = briefLines(raw?.lines, null), of = text(raw?.of, 40 + 4 * BRIEF_ROWS);
  return { view: v.view, ...(of ? { ...(lines.length ? { lines } : {}), of } : {}) };
}
/** Lines that stand on rows. With `keys`, a row it was not given is no ground,
 *  and a line left with none is not kept. */
export function briefLines(raw, keys) {
  const out = [];
  for (const l of Array.isArray(raw) ? raw : []) {
    const t = text(l?.t, LINE_CHARS), rows = [...new Set((Array.isArray(l?.rows) ? l.rows : []).filter((k) => ['string', 'number'].includes(typeof k)).map(String))].filter((k) => !keys || keys.has(k)).slice(0, LINE_ROWS_MAX);
    if (t && rows.length) out.push({ t, rows });
    if (out.length >= LINES_MAX) break;
  }
  return out;
}
/** The rows a brief is about, in the order they are held. */
export const briefRows = (block, rows, columns, o) => rowsIn(rows, block.view || {}, columns, o).rows;
/** A mark of what a brief was written from: which rows, and what their cells
 *  say. SILO's own notes on a row, its ticks and the order are not part of it. */
export function briefMark(rows, columns) {
  const names = (columns || []).map((c) => c.name).sort();
  const all = (rows || []).map((r) => JSON.stringify([String(r._key), ...names.map((n) => [n, blank(r[n]) ? '' : String(r[n]).trim()])])).sort().join('\n');
  // Two of FNV-1a, so an unlucky change is not taken for none.
  let a = 0x811c9dc5, b = 0x9dc5811c;
  for (let i = 0; i < all.length; i += 1) { const c = all.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ (c + i % 251), 0x01000193) >>> 0; }
  return `${(rows || []).length}-${a.toString(36)}${b.toString(36)}`;
}
// Four letters for a row, enough to tell the few a brief lacked from the rest.
const nick = (r) => { let h = 0x811c9dc5; for (const c of String(r._key)) h = Math.imul(h ^ c.codePointAt(0), 0x01000193) >>> 0; return (h % 1679616).toString(36).padStart(4, '0'); };
/** What a brief is stored with: that mark, then the rows whose message it was
 *  written without. One read since makes it out of date; one that was in it and
 *  let go for room does not. `rows` as they were given to it, in that order. */
export function briefOf(rows, columns, detail) {
  // Four letters a row that has its message goes by too would never read as current.
  const held = new Set(rows.filter((r) => r._full).map(nick));
  const lacked = detail ? rows.slice(0, BRIEF_ROWS).filter((r) => !r._full && !r._manual).map(nick).filter((n) => !held.has(n)).join('') : '';
  return briefMark(rows, columns) + (lacked && '.' + lacked);
}
/** 'none' nothing to say, 'due' to be written, 'old' its rows changed, 'now'. */
export function briefState(block, rows, columns, o) {
  const mine = briefRows(block, rows, columns, o);
  if (!mine.length) return 'none';
  // Written from these rows and nothing came of it: not asked, and paid for, again.
  if (!block.of) return 'due';
  const [of, lacked = ''] = String(block.of).split('.'), without = new Set(lacked.match(/.{4}/g));
  return of === briefMark(mine, columns) && !mine.some((r) => r._full && without.has(nick(r))) ? 'now' : 'old';
}

/* ---------------------------------------------------------------- actions */
export const ACTIONS_MAX = 4;
// Work on a bill, an invoice or a payment, or that leaves SILO, which the
// catalog does not all mark as money.
const MONEY_TOO = /^call_connected_tool$|(^|_)(bills?|invoices?|pay|payments?|payouts?|refunds?|deposits?)(_|$)/;
/** Whether a build set to "no money actions" refuses this one. What the
 *  catalog says nothing about is refused too. entry = { money } or undefined. */
export const moneyAction = (skill, entry) => MONEY_TOO.test(String(skill)) || !entry || entry.money !== false;
export const noMoney = (spec) => spec?.money === 'off';
/** The buttons a build shows: [{ skill, label }]. */
export function cleanActions(raw, skills) {
  const out = [];
  for (const a of Array.isArray(raw) ? raw : []) {
    const skill = text(a?.skill, 80);
    if (!/^[a-z][a-z0-9_]*$/.test(skill) || (skills && !skills.has(skill)) || out.some((x) => x.skill === skill)) continue;
    out.push({ skill, label: text(a.label, 40) || skill.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) });
    if (out.length >= ACTIONS_MAX) break;
  }
  return out;
}

/* ------------------------------------------------------ before it is paid */
export const CHECKS = [['bill', 'Matches a bill in SILO'], ['sender', 'Sender matches the vendor on file'], ['number', 'Confirmed using a number already on file']];
/** Which rows are about a payment: { column, is, changed? }, or null. */
export function cleanPay(raw, columns) {
  const c = named(columns, raw?.column), is = [...new Set((Array.isArray(raw?.is) ? raw.is : []).filter((x) => ['string', 'boolean'].includes(typeof x)).map((x) => String(x).trim().slice(0, 120)).filter(Boolean))].slice(0, 20);
  if (!c || !is.length) return null;
  const changed = named(columns, raw.changed);
  return { column: c.name, is, ...(changed && changed.type === 'checkbox' ? { changed: changed.name } : {}) };
}
const ticked = (v) => v === true || said(v ?? '') === 'true';
/** The details a tick is about: what the row was read as, whatever else
 *  was typed or picked in it, and whether its bank details changed. A status, a date
 *  somebody set and a column of notes are not. An empty cell says nothing, so a
 *  column added or renamed over the same source changes nothing. */
const NOTES = /^(my |our )?(notes?|comments?)$/i;
const detailsOf = (row, pay, columns) => {
  const on = (columns || []).filter((c) => c.field || c.name === pay.changed || c.name === pay.column || (!['date', 'checkbox'].includes(c.type) && !NOTES.test(c.name) && !STATUS_NAME.test(plain(c.name))));
  const said = Object.fromEntries(on.filter((c) => !blank(row[c.name]) && row[c.name] !== false).map((c) => [c.field ? 'f:' + c.field : 'c:' + c.name, row[c.name]]));
  if (row._pick?.bill) said['r:bill'] = String(row._pick.bill);   // the bill a person chose for it
  return briefMark([{ ...said, _key: '' }], Object.keys(said).map((name) => ({ name })));
};
const isTick = (t) => !!(t && typeof t === 'object' && t.by && t.at);
/** null where a row is not about a payment; else what is ticked. `verified`
 *  only with all three, each ticked by somebody, on the details as they are. */
export function checksOf(row, pay, columns) {
  if (!pay) return null;
  const changed = !!pay.changed && ticked(row[pay.changed]);
  if (!changed && (blank(row[pay.column]) || !pay.is.some((x) => said(x) === said(row[pay.column])))) return null;
  const held = row._checks && typeof row._checks === 'object' && !Array.isArray(row._checks) ? row._checks : {};
  const of = detailsOf(row, pay, columns), done = Object.fromEntries(CHECKS.map(([k]) => [k, isTick(held[k]) && held[k].of === of]));
  return { changed, done, verified: CHECKS.every(([k]) => done[k]) };
}
/** The row with one check ticked or not. It writes that, and nothing else. */
export function ticking(row, pay, key, on, by, at, columns) {
  const now = checksOf(row, pay, columns);
  if (!now || !CHECKS.some(([k]) => k === key)) return row;
  const held = Object.fromEntries(CHECKS.flatMap(([k]) => (now.done[k] ? [[k, row._checks[k]]] : [])));
  delete held[key];
  if (on && by && at) held[key] = { by: String(by), at: String(at), of: detailsOf(row, pay, columns) };
  const out = { ...row }; delete out._checks;
  return Object.keys(held).length ? { ...out, _checks: held } : out;
}
/** The rows without the ticks whose details have changed since. Run wherever
 *  rows change, so details that change back find nothing ticked. */
export function heldChecks(rows, grid) {
  return (rows || []).map((r) => {
    if (!r._checks) return r;
    const kept = grid?.pay ? Object.entries(r._checks).filter(([k, t]) => CHECKS.some(([n]) => n === k) && isTick(t) && t.of === detailsOf(r, grid.pay, grid.columns)) : [];
    if (kept.length === Object.keys(r._checks).length) return r;
    const { _checks, ...row } = r;
    return kept.length ? { ...row, _checks: Object.fromEntries(kept) } : row;
  });
}
