/* From what an AI describes to a dashboard SILO can draw.
 *
 * Everything here is pure: handler.mjs reads the kept queries, asks this file
 * what is wrong, and only then saves. Every problem is reported at once, tile
 * by tile, because the author is a model that can fix them all in one go.
 *
 * The database (20261222210000) holds what must be true whoever calls it. This
 * file holds what makes a dashboard good: columns that exist, a chart that can
 * draw what it is given, totals that mean something, dates that move.
 */
import { SiloFieldSemantics, SiloMetrics, SiloDashboardLayouts } from './dashboard-lib.mjs';

export const VISUALS = ['kpi', 'line', 'bar', 'combo', 'table', 'matrix', 'heatmap', 'donut', 'treemap', 'waterfall',
  'bubble', 'range', 'section', 'snapshot'];
const FORMATS = ['currency', 'count', 'number', 'percent', 'fraction', 'date', 'category', 'link', 'image'];
const NUMBER_FORMATS = new Set(['currency', 'count', 'number', 'percent', 'fraction']);
const RECORDS = ['po', 'product', 'vendor', 'launch', 'bill'];
const AGGREGATES = ['sum', 'avg', 'min', 'max', 'count', 'none', 'first', 'last'];
const SORTS = ['desc', 'asc', 'x_asc', 'x_desc', 'none'];
const RULE_OPS = ['gt', 'lt', 'gte', 'lte', 'lt_col', 'gt_col', 'between', 'negative', 'positive', 'empty', 'contains'];
const ID_COLUMNS = new Set(['payment_request_id', 'bill_id']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TILES = 40;

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ── Reading a query ────────────────────────────────────────────────────── */

/**
 * The SQL with comments gone and every quoted string replaced by a mark, plus
 * where the hand-typed VALUES lists are. Names and keywords can then be read
 * without a word inside a string being taken for one.
 */
export function readSql(sql) {
  const src = String(sql || '');
  const strings = [];
  let code = '';
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === '--') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue; }
    if (two === '/*') {
      let depth = 1; i += 2;
      while (i < src.length && depth) { const t = src.slice(i, i + 2); if (t === '/*') { depth += 1; i += 2; } else if (t === '*/') { depth -= 1; i += 2; } else i += 1; }
      code += ' ';
      continue;
    }
    if (src[i] === "'") {
      const escapes = /(^|[^\w$])e$/i.test(code);
      let s = ''; i += 1;
      while (i < src.length) {
        if (escapes && src[i] === '\\') { s += src.slice(i, i + 2); i += 2; } else if (src[i] === "'" && src[i + 1] === "'") { s += "'"; i += 2; } else if (src[i] === "'") break; else { s += src[i]; i += 1; }
      }
      i += 1;
      strings.push({ value: s, at: code.length });
      code += `'${strings.length - 1}'`;
      continue;
    }
    const dollar = /^\$(\w*)\$/.exec(src.slice(i, i + 64));
    if (dollar) {
      const e = src.indexOf(dollar[0], i + dollar[0].length);
      const end = e < 0 ? src.length : e;
      strings.push({ value: src.slice(i + dollar[0].length, end), at: code.length });
      code += `'${strings.length - 1}'`;
      i = end + dollar[0].length;
      continue;
    }
    code += src[i]; i += 1;
  }

  // values (…), (…), (…)
  const lists = [];
  for (const m of code.matchAll(/\bvalues\s*(?=\()/gi)) {
    let p = m.index + m[0].length;
    let rows = 0;
    while (code[p] === '(') {
      let depth = 0;
      do { if (code[p] === '(') depth += 1; if (code[p] === ')') depth -= 1; p += 1; } while (p < code.length && depth);
      rows += 1;
      const next = /^\s*,\s*(?=\()/.exec(code.slice(p));
      if (!next) break;
      p += next[0].length;
    }
    lists.push({ from: m.index, to: p, rows });
  }
  return { code, strings, lists };
}

const ROW_MAKERS = /^(generate_series|unnest|values|json_\w+|jsonb_\w+|regexp_\w+|string_to_table|string_to_array)$/;

/** The tables, views and functions a query reads its rows from. */
export function relationsIn(read) {
  let code = read.code.toLowerCase().replace(/"/g, '');
  const ctes = new Set();
  for (const m of code.matchAll(/(?:\bwith\s+(?:recursive\s+)?|,\s*)(\w+)\s*(?:\([^()]*\)\s*)?as\s*(?:(?:not\s+)?materialized\s*)?\(/g)) ctes.add(m[1]);
  // The FROMs that are not a FROM: extract(day from x), is distinct from y.
  code = code.replace(/\bdistinct\s+from\b/g, ' ');
  for (let was = ''; was !== code;) { was = code; code = code.replace(/\b(extract|substring|trim|overlay|position)\s*\(([^()]*?)\bfrom\b/g, '$1($2 '); }
  const out = new Set();
  for (const m of code.matchAll(/\b(?:from|join)\s+(?:lateral\s+|only\s+)?([a-z_][\w$]*(?:\s*\.\s*[a-z_][\w$]*)?)\s*(\()?/g)) {
    const name = m[1].replace(/\s/g, '').replace(/^public\./, '');
    if (['select', 'lateral'].includes(name) || (!m[2] && ctes.has(name)) || (m[2] && ROW_MAKERS.test(name))) continue;
    if (/^(pg_catalog|information_schema)\./.test(name) || /^pg_/.test(name)) continue;
    out.add(name);
  }
  // select public.some_report(…): SILO data too. Asking what day it is, is not.
  for (const m of code.matchAll(/\bpublic\s*\.\s*(\w+)\s*\(/g)) if (!/today|timezone|active_company/.test(m[1])) out.add(m[1]);
  return [...out];
}

/** Dates typed into the query itself, outside its hand-typed lists. */
export function typedDates(read) {
  const listed = (at) => read.lists.some((l) => at >= l.from && at < l.to);
  const out = [];
  for (const s of read.strings) {
    const m = /^\s*(\d{4}-\d{2}(?:-\d{2})?)(?:[T ][\d:.+\-Z ]*)?\s*$/.exec(s.value);
    if (m && !listed(s.at)) out.push(m[1]);
  }
  for (const m of read.code.matchAll(/\bmake_date\s*\(\s*(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})\s*\)/gi)) {
    if (!listed(m.index)) out.push(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
  }
  return [...new Set(out)].sort();
}

/** A year typed as a number: extract(year from day) = 2026. */
export const typedYears = (read) => [...new Set([...read.code.replace(/\bmake_date\s*\([^()]*\)/gi, '').matchAll(/(?:=|>|<|\bin\s*\(|\band)\s*(20[2-4]\d)\b/gi)].map((m) => m[1]))];

/* ── Which columns were typed ───────────────────────────────────────────── */

// A function over a literal is still that literal. Anything else a query calls
// (count, now, row_number, a report function) is an answer.
const PLAIN_FUNCTIONS = new Set(['round', 'floor', 'ceil', 'ceiling', 'trunc', 'abs', 'sign', 'mod', 'power', 'sqrt', 'exp', 'ln',
  'coalesce', 'greatest', 'least', 'nullif', 'sum', 'avg', 'min', 'max', 'any_value', 'cast', 'to_number', 'to_char', 'concat', 'format', 'upper', 'lower', 'initcap']);
const PLAIN_WORDS = new Set(['null', 'true', 'false', 'and', 'or', 'not', 'case', 'when', 'then', 'else', 'end', 'is', 'in', 'like', 'ilike',
  'between', 'select', 'distinct', 'from', 'all', 'any']);
const LIST_ENDS = new Set(['from', 'where', 'group', 'having', 'window', 'order', 'limit', 'offset', 'fetch', 'union', 'intersect', 'except']);
const SET_OPS = new Set(['union', 'intersect', 'except']);

/**
 * The columns a query returns whose every value was typed into it, such as
 * 1000000 in "select 1000000 as revenue from orders_v". Reading a SILO table
 * does not make a number SILO's: it has to come out of one.
 *
 * Follows a name through CTEs, subqueries and both sides of a union. Where it
 * cannot tell, a column counts as real, so a good query is never refused.
 */
export function typedColumns(read, names) {
  const toks = [];
  for (const m of read.code.toLowerCase().matchAll(/"((?:[^"]|"")+)"|('\d+')|\{\{\s*(\w+)\s*\}\}|(\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+)|([a-z_][\w$]*)|(::)|(\S)/g)) {
    if (m[1] !== undefined) toks.push({ t: 'name', v: m[1] });
    else if (m[2]) toks.push({ t: 'lit', v: m[2] });
    else if (m[3]) toks.push({ t: 'filter', v: m[3] });
    else if (m[4]) toks.push({ t: 'lit', v: m[4] });
    else if (m[5]) toks.push({ t: 'word', v: m[5] });
    else toks.push({ t: 'op', v: m[6] || m[7] });
  }
  const is = (i, v) => !!toks[i] && toks[i].t !== 'name' && toks[i].v === v;
  const isName = (i) => !!toks[i] && (toks[i].t === 'name' || toks[i].t === 'word');
  const close = new Map();
  const opened = [];
  toks.forEach((k, i) => { if (k.t !== 'op') return; if (k.v === '(') opened.push(i); else if (k.v === ')' && opened.length) close.set(opened.pop(), i); });
  if (opened.length) return new Set();
  const after = (i) => (is(i, '(') ? close.get(i) + 1 : i + 1);

  const ctes = new Set();
  const groups = [];

  // The one literal a stretch of tokens is, "null", or undefined.
  function literal(from, to) {
    let found;
    for (let i = from; i < to; i += 1) {
      if (is(i, '::')) { i += is(i + 1, 'double') ? 2 : 1; if (is(i + 1, '(')) i = close.get(i + 1); continue; }
      if (is(i, 'case')) { const c = caseAt(i); if (!c || c.value === undefined || found !== undefined) return undefined; found = c.value; i = c.end; continue; }
      if (is(i, '(') || is(i, ')') || is(i, '+')) continue;
      if (is(i, '-')) { if (found !== undefined) return undefined; continue; }
      const v = toks[i].t === 'lit' ? toks[i].v.replace(/^'(\d+)'$/, (_, n) => read.strings[n].value) : is(i, 'null') ? 'null' : undefined;
      if (v === undefined || found !== undefined) return undefined;
      found = v.trim() !== '' && Number.isFinite(Number(v)) ? String((is(i - 1, '-') ? -1 : 1) * Number(v)) : v;
    }
    return found;
  }

  // case … end, and its value when every way out of it is the same literal.
  // "then 5" with nothing else is 5 or blank, so 5. "then 1" is a flag, and
  // flags are counted.
  function caseAt(i) {
    const arms = [];
    let depth = 0;
    let from = -1;
    let hasElse = false;
    let end = i + 1;
    const armEnds = () => { if (from >= 0) arms.push(literal(from, end)); from = -1; };
    for (; end < toks.length; end = after(end)) {
      if (is(end, 'case')) depth += 1;
      else if (is(end, 'end')) { if (!depth) break; depth -= 1; }
      if (depth) continue;
      if (is(end, 'when') || is(end, 'else')) armEnds();
      if (is(end, 'then') || is(end, 'else')) from = end + 1;
      if (is(end, 'else')) hasElse = true;
    }
    if (end >= toks.length) return null;
    armEnds();
    const values = [...new Set(arms.filter((v) => v !== 'null'))];
    const open = !hasElse || arms.includes('null');
    return { end, value: values.length === 1 && !(open && values[0] === '1') ? values[0] : undefined };
  }

  // What an item is made of: the names it reads, and whether it is only typed.
  function item(from, to) {
    if (is(from, 'distinct') || is(from, 'all')) { from += 1; if (is(from, 'on')) from = after(from + 1); }
    if (is(to - 1, '*') && (to - from === 1 || is(to - 2, '.'))) return { star: true };
    const body = [];
    let depth = 0;
    let alias = null;
    for (let i = from; i < to; i += 1) {
      if (is(i, '(')) depth += 1;
      if (is(i, ')')) depth -= 1;
      if (is(i, '::') || (is(i, 'as') && depth)) {
        i += 1;
        if (is(i, 'double') || is(i, 'character')) i += 1;
        if (is(i + 1, '.')) i += 2;
        if (is(i + 1, '(')) i = close.get(i + 1);
        while (is(i + 1, '[') || is(i + 1, ']')) i += 1;
        continue;
      }
      if (is(i, 'as') && !depth) { alias = toks[i + 1] && toks[i + 1].v; break; }
      body.push(i);
    }
    const last = body[body.length - 1];
    if (alias === null && isName(last) && !PLAIN_WORDS.has(toks[last].v)) {
      const before = body[body.length - 2];
      alias = toks[last].v;
      if (before !== undefined && !is(before, '.') && (toks[before].t !== 'op' || is(before, ')'))) body.pop();
    }
    const reads = new Set();
    let data = false;
    let summed = -1;
    let skip = -1;
    for (const i of body) {
      if (i <= skip) continue;
      const k = toks[i];
      if (is(i, 'sum') && is(i + 1, '(')) summed = Math.max(summed, close.get(i + 1));
      // A sum over rows that match is a count of them, whatever each is worth.
      if (is(i, 'case') && i > summed) { const c = caseAt(i); if (c && c.value !== undefined) { skip = c.end; continue; } }
      if (is(i, 'coalesce') && is(i + 1, '(')) {
        let c = i + 2;
        while (c < close.get(i + 1) && !is(c, ',')) c = after(c);
        const v = literal(i + 2, c);
        if (v !== undefined && v !== 'null') { skip = close.get(i + 1); continue; }
      }
      // (select 5 from t) is 5.
      if (is(i, '(') && is(i + 1, 'select')) {
        const s = select(i + 2, close.get(i));
        skip = close.get(i);
        for (const x of s.items) { if (x.star || x.data || (s.real && x.reads.size)) data = true; for (const r of x.reads) reads.add(r); }
        continue;
      }
      if (k.t === 'filter') data = true;
      if (k.t !== 'name' && k.t !== 'word') continue;
      if (is(i + 1, '.')) continue;
      if (is(i + 1, '(') && !PLAIN_WORDS.has(k.v)) {
        // sum(1) counts rows.
        if (!PLAIN_FUNCTIONS.has(k.v) || (k.v === 'sum' && is(i + 2, '1') && is(i + 3, ')'))) data = true;
        continue;
      }
      if (k.t === 'word' && (PLAIN_WORDS.has(k.v) || (/^(date|time|timestamp|timestamptz|interval)$/.test(k.v) && toks[i + 1] && toks[i + 1].t === 'lit'))) continue;
      reads.add(k.v);
    }
    return { alias, reads, data };
  }

  // One select, and whether its FROM reads anything but this query's own parts.
  function select(i, end) {
    const items = [];
    let start = i;
    for (; i < end; i = after(i)) {
      if (is(i, ',')) { items.push(item(start, i)); start = i + 1; } else if (toks[i].t === 'word' && LIST_ENDS.has(toks[i].v) && !(is(i, 'from') && is(i - 1, 'distinct'))) break;
    }
    if (i > start) items.push(item(start, i));
    let real = false;
    if (is(i, 'from')) {
      let next = true;
      for (i += 1; i < end; i = after(i)) {
        if (toks[i].t === 'word' && LIST_ENDS.has(toks[i].v) && !(is(i, 'from') && is(i - 1, 'distinct'))) break;
        if (is(i, ',') || is(i, 'join')) { next = true; continue; }
        if (!next || is(i, 'lateral') || is(i, 'only')) continue;
        next = false;
        if (is(i, '(')) { if (is(i + 1, 'values')) real = true; } else if (!ctes.has(toks[i].v) || is(i + 1, '.')) real = true;
      }
    }
    while (i < end && !(toks[i].t === 'word' && SET_OPS.has(toks[i].v))) i = after(i);
    return { items, real, at: i };
  }

  function region(from, to, given, top) {
    const branches = [];
    for (let i = from; i < to;) {
      if (is(i, 'select')) { const s = select(i + 1, to); branches.push(s); i = s.at; } else i = after(i);
    }
    if (branches.length) groups.push({ branches, given, top });
    else if (given && is(from, 'values')) groups.push({ branches: [{ items: given.map(() => ({ data: true, reads: new Set() })), real: true }], given });
  }

  for (let i = 0; i < toks.length; i += 1) {
    if (!is(i, '(')) continue;
    let b = i - 1;
    if (is(b, 'materialized')) { b -= 1; if (is(b, 'not')) b -= 1; }
    if (!is(b, 'as')) continue;
    b -= 1;
    if (is(b, ')')) b = [...close].find(([, c]) => c === b)[0] - 1;
    if (isName(b) && (is(b - 1, 'with') || is(b - 1, 'recursive') || is(b - 1, ','))) ctes.add(toks[b].v);
  }
  region(0, toks.length, null, true);
  for (const [open, end] of close) {
    let b = open - 1;
    if (is(b, 'materialized')) { b -= 1; if (is(b, 'not')) b -= 1; }
    let given = null;
    if (is(b, 'as') && is(b - 1, ')')) {
      const o = [...close].find(([, c]) => c === b - 1)[0];
      given = toks.slice(o + 1, b - 1).filter((k) => k.v !== ',').map((k) => k.v);
    }
    region(open + 1, end, given, false);
  }

  // Every place a name is given a value inside the query.
  const defs = new Map();
  for (const g of groups) {
    if (g.top) continue;
    const first = g.branches[0].items;
    const stars = g.branches.some((s) => s.items.some((x) => x.star));
    first.forEach((x, n) => {
      const name = (g.given && g.given[n]) || x.alias;
      if (x.star || !name) return;
      const parts = stars ? [{ x, real: g.branches[0].real }] : g.branches.map((s) => ({ x: s.items[n], real: s.real }));
      if (!defs.has(name)) defs.set(name, []);
      defs.get(name).push(parts);
    });
  }
  const typed = new Set();
  const isTyped = ({ x, real }) => !!x && !x.star && !x.data && (x.reads.size === 0 || (!real && [...x.reads].every((r) => typed.has(r))));
  for (const [name, all] of defs) if (all.some((parts) => parts.every(({ x }) => x && !x.star && !x.data && !x.reads.size))) typed.add(name);
  for (let was = -1; was !== typed.size;) {
    was = typed.size;
    for (const name of [...typed]) if (!defs.get(name).every((parts) => parts.every(isTyped))) typed.delete(name);
  }

  const top = groups.find((g) => g.top);
  if (!top) return new Set();
  const stars = top.branches.some((s) => s.items.some((x) => x.star));
  return new Set(names.filter((given) => {
    const name = given.toLowerCase();
    const n = top.branches[0].items.findIndex((x) => x.alias === name);
    if (!stars) return n >= 0 && top.branches.every((s) => isTyped({ x: s.items[n], real: s.real }));
    return top.branches.every((s) => {
      const own = s.items.find((x) => x.alias === name);
      return own ? isTyped({ x: own, real: s.real }) : !s.real && typed.has(name);
    });
  }));
}

const tokensIn = (sql) => [...new Set([...String(sql).matchAll(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/gi)].map((m) => m[1].toLowerCase()))];

/* ── Checking that a filter does something ──────────────────────────────── */

const shiftDay = (iso, days) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

/** Another date for the same filter, clearly a different window. */
export function otherDate(value, today) {
  const v = String(value || '').trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return shiftDay(v, -35);
  const back = /^today(?:\s*-\s*(\d{1,5})d)?$/.exec(v);
  if (back) return `today-${Number(back[1] || 0) + 35}d`;
  if (/^prior_/.test(v)) return shiftDay(today, /_start$/.test(v) ? -430 : -395);
  return /_(start|end)$/.test(v) ? `prior_${v}` : null;
}

/**
 * The second set of dates to run a query with, or null when it has none.
 * `opening` is what the dashboard opens on where that is not the defaults.
 */
export function otherWindow(kept, opening = {}) {
  const used = tokensIn(kept.sql);
  const dates = (kept.parameters || []).filter((p) => p.type === 'date' && used.includes(p.key));
  if (!dates.length) return null;
  const out = {};
  for (const d of dates) { const v = otherDate(opening[d.key] ?? d.default, kept.today); if (v) out[d.key] = v; }
  if (!Object.keys(out).length) return null;
  // Only the dates change: everything else stays as the dashboard opens.
  for (const k of used) if (!(k in out) && opening[k] !== undefined) out[k] = opening[k];
  return out;
}

/** Has it run over two different windows, and did the rows change? */
export function windowEvidence(kept) {
  const used = tokensIn(kept.sql);
  const dates = (kept.parameters || []).filter((p) => p.type === 'date' && used.includes(p.key)).map((p) => p.key);
  const rest = (kept.parameters || []).filter((p) => used.includes(p.key) && !dates.includes(p.key)).map((p) => p.key);
  if (!dates.length) return 'none';
  const runs = kept.runs || [];
  let tried = false;
  for (const a of runs) for (const b of runs) {
    if (rest.some((k) => a.params[k] !== b.params[k]) || !dates.some((k) => a.params[k] !== b.params[k])) continue;
    tried = true;
    if (a.rows_hash !== b.rows_hash) return 'moves';
  }
  return tried ? 'still' : 'untried';
}

/* ── Building the board ─────────────────────────────────────────────────── */

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || 'measure';

/**
 * What a query returns, with the measures written on it. `find` resolves a name
 * the way a person means it: exact first, then without regard to case.
 */
function readQuery(kept, spec, fail) {
  const read = readSql(kept.sql);
  const columns = (kept.columns || []).map((c) => ({ name: c.name, type: c.type, ...(c.blank ? { blank: true } : {}) }));
  const label = text(spec.title) || 'Query';
  const say = (m) => fail(`Query "${label}": ${m}`);
  const meta = {};
  const records = {};

  if (!columns.length) say('it has not returned any rows, so SILO cannot tell what it holds. Run it over dates that have some.');
  const twice = (kept.columns || []).filter((c) => c.repeated).map((c) => c.name);
  if (twice.length) say(`two columns are called ${twice.join(', ')}. Give each its own name.`);

  const find = (n) => {
    const all = columns.concat(Object.keys(meta).filter((k) => meta[k].source === 'measure').map((k) => ({ name: k, type: 'number', measure: true, label: meta[k].label })));
    const want = text(n);
    return all.find((c) => c.name === want) || all.find((c) => c.name.toLowerCase() === want.toLowerCase())
      || all.find((c) => c.label && c.label.toLowerCase() === want.toLowerCase()) || null;
  };

  for (const [name, given] of Object.entries(spec.columns && typeof spec.columns === 'object' ? spec.columns : {})) {
    const c = find(name);
    const g = given && typeof given === 'object' ? given : { label: given };
    if (!c) { say(`it has no column ${name}. It returns ${columns.map((x) => x.name).join(', ')}.`); continue; }
    const m = { source: 'report' };
    if (g.format !== undefined) {
      if (!FORMATS.includes(g.format)) say(`the format of ${name} must be one of ${FORMATS.join(', ')}.`); else m.semantic = g.format;
      // Nothing in it yet, so what it is said to be is all there is to go on.
      if (c.blank && NUMBER_FORMATS.has(g.format)) c.type = 'number';
    }
    if (text(g.label)) m.label = text(g.label).slice(0, 80);
    if (g.record !== undefined) {
      if (!RECORDS.includes(g.record)) say(`the record of ${name} must be one of ${RECORDS.join(', ')}.`); else records[c.name] = g.record;
    }
    meta[c.name] = m;
  }

  // Said, or what the page will take a column of that name for.
  const semantics = () => Object.fromEntries(columns.map((c) => [c.name, SiloFieldSemantics.resolve(c.name, c.type, {}).semantic])
    .concat(Object.entries(meta).filter(([, m]) => m.semantic).map(([k, m]) => [k, m.semantic])));
  const defs = {};
  const measures = list(spec.measures);
  const inputs = (kept.parameters || []).filter((p) => p.type === 'number').map((p) => p.key);
  // Named first, checked after, so one measure can be written with another.
  for (const m of measures) {
    const name = text(m && m.name);
    if (!name || !text(m.formula)) { say('each measure needs a name and a formula.'); continue; }
    let key = slug(name);
    if (!/^[a-z]/.test(key)) key = `m_${key}`;
    while (columns.some((c) => c.name === key) || defs[key]) key += '_2';
    if (m.format !== undefined && !FORMATS.includes(m.format)) say(`the format of ${name} must be one of ${FORMATS.join(', ')}.`);
    defs[key] = { source: 'measure', label: name.slice(0, 80), formula: text(m.formula), semantic: FORMATS.includes(m.format) ? m.format : 'number' };
  }
  for (const [key, d] of Object.entries(defs)) {
    const r = SiloMetrics.checkFormula(d.formula, { key, columns, measures: defs, semantics: semantics(), inputs });
    const blank = r.error ? columns.filter((c) => c.blank && c.type !== 'number' && r.error.includes(c.name)).map((c) => c.name) : [];
    if (r.error) say(`the measure ${d.label} does not work: ${r.error}.${blank.length ? ` ${blank.join(', ')} was blank in every row. If it is a number, give it a format in columns.` : ''}`);
    meta[key] = d;
    d.adds = !r.error && r.addsUp;
  }
  const typed = typedColumns(read, columns.map((c) => c.name));
  const allTyped = columns.length > 0 && columns.every((c) => typed.has(c.name));
  // A measure over nothing but typed numbers is typed too.
  for (let was = -1; was !== typed.size;) {
    was = typed.size;
    for (const [key, d] of Object.entries(defs)) {
      const r = SiloMetrics.checkFormula(d.formula, { key, columns, measures: defs, semantics: semantics(), inputs });
      if (!r.error && !r.inputs.length && (r.names.length ? r.names.every((n) => typed.has(n)) : !/[a-z]/i.test(d.formula))) typed.add(key);
    }
  }

  // Dates and lists somebody typed.
  const basis = {};
  const dates = typedDates(read);
  const fixed = spec.fixed_dates && typeof spec.fixed_dates === 'object' ? spec.fixed_dates : null;
  const agreed = new Set(list(fixed && fixed.dates).map((d) => text(d)));
  const loose = dates.filter((d) => !agreed.has(d) && !agreed.has(d.slice(0, 7)));
  if (loose.length) {
    say(`${loose.slice(0, 6).join(', ')} ${loose.length === 1 ? 'is' : 'are'} typed into the SQL, so the numbers would stop moving. `
      + 'Make them a date filter ({{from}} with a default such as today-27d or month_start), or, for a period that is over, list them in fixed_dates with a label.');
  } else if (dates.length) {
    if (!text(fixed.label)) say('fixed_dates needs a label, such as "Nov 27–30".');
    basis.fixed = { label: text(fixed.label).slice(0, 60), dates };
  }
  const relations = relationsIn(read);
  if ((!relations.length || allTyped) && !fail.count(label)) {
    say(`${relations.length ? 'every value it returns is typed into the SQL.' : 'it reads nothing in SILO, so every number in it is typed.'} Join it to SILO data, or save it as a tile of type snapshot, which is dated.`);
  }
  if (read.lists.length && relations.length) {
    basis.lists = [{ name: (text(spec.typed_list) || 'Typed list').slice(0, 40), as_of: kept.today }];
  }

  const runs = kept.runs || [];
  const first = runs[0] || {};
  return {
    label, kept, columns, meta, records, find, basis, typed: allTyped ? new Set() : typed, relations, years: typedYears(read), semantics,
    rows: Math.max(0, ...runs.map((r) => r.row_count || 0)), full: runs.some((r) => r.has_more),
    ms: Math.max(0, ...runs.map((r) => r.ms || 0)), first,
    numbers: () => columns.filter((c) => c.type === 'number').map((c) => c.name).concat(Object.keys(defs)),
    dims: () => columns.filter((c) => !['number', 'json', 'url', 'image'].includes(c.type)).map((c) => c.name),
    // Can this column be added across rows, or pooled from its parts?
    adds: (n) => (defs[n] ? defs[n].adds : !SiloMetrics.isRatio(n, semantics()[n])),
    pools: (n) => { if (defs[n]) return true; const r = SiloMetrics.ratioFor(n); return !!r && [r.numerator, r.denominator].every((k) => columns.some((c) => c.name === k)); },
  };
}

/** One tile's visual_config, or problems. */
function configFor(tile, q, say) {
  const cfg = {};
  const type = tile.type;
  const returns = `${q.label} returns ${q.columns.map((c) => c.name).join(', ')}`;
  const col = (name, what, want) => {
    if (name === undefined || name === null || name === '') return undefined;
    const c = q.find(name);
    if (!c) { say(`${what}: no column ${name}. ${returns}.`); return undefined; }
    if (want === 'number' && !q.numbers().includes(c.name)) { say(`${what}: ${c.name} ${c.blank ? 'was blank in every row, so SILO cannot tell it is a number. Give it a format in columns, such as currency or count' : 'is not a number'}.`); return undefined; }
    if (want === 'dim' && !q.dims().includes(c.name)) { say(`${what}: ${c.name} is a ${c.type === 'number' ? 'number, so it cannot be grouped by. Cast it to text if it is a label' : c.type}.`); return undefined; }
    return c.name;
  };
  const cols = (v, what, want) => [...new Set(list(v).map((n) => col(n, what, want)).filter(Boolean))];
  const pick = (v, allowed, what) => {
    if (v === undefined || v === null) return undefined;
    if (!allowed.includes(v)) { say(`${what} must be one of ${allowed.join(', ')}.`); return undefined; }
    return v;
  };
  // A number shown as SILO's has to come out of SILO.
  const live = (v, what) => {
    const n = list(v).filter((c) => q.typed.has(c));
    if (n.length) say(`${what}: ${n.join(', ')} ${n.length === 1 ? 'is a number' : 'are numbers'} typed into the query, so ${n.length === 1 ? 'it' : 'they'} would never change. Read ${n.length === 1 ? 'it' : 'them'} from SILO, or put ${n.length === 1 ? 'it' : 'them'} in a tile of type snapshot, which is dated.`);
    return v;
  };
  const set = (k, v) => { if (v !== undefined && !(Array.isArray(v) && !v.length)) cfg[k] = v; };

  const values = cols(tile.values, 'values', type === 'table' ? undefined : 'number');
  if (type !== 'table') live(values, 'values');
  const across = type === 'table' ? undefined : col(tile.across, 'across', 'dim');
  const need = (n, what) => { if (values.length < n) say(`needs ${what} in values.`); };

  set('aggregate', pick(tile.aggregate, AGGREGATES, 'aggregate'));
  set('sort', pick(tile.sort, SORTS, 'sort'));
  if (tile.limit !== undefined) {
    if (!Number.isInteger(tile.limit) || tile.limit < 0 || tile.limit > 1000) say('limit must be a whole number up to 1000.'); else cfg.limit = tile.limit;
  }

  if (type === 'kpi') {
    if (values.length !== 1) say('a kpi shows one number: name one column in values.');
    set('y_field', values[0]);
    set('compare_field', live(col(tile.compare_to, 'compare_to', 'number'), 'compare_to'));
    if (text(tile.compare_label)) cfg.compare_label = text(tile.compare_label).slice(0, 60);
    if (tile.compare_previous === true) cfg.compare = 'previous_row';
    if (tile.trend === true) cfg.sparkline = true;
    const v = values[0];
    // Short form drops the decimals of a small number, which is all of a 2.4 return.
    cfg.abbreviate = typeof tile.abbreviate === 'boolean' ? tile.abbreviate : !!v && q.adds(v);
    if (v && q.rows > 1 && !q.adds(v) && !q.pools(v) && !['first', 'last', 'min', 'max', 'count'].includes(cfg.aggregate) && !cfg.compare) {
      say(`${v} is a rate over ${q.rows} rows, and rates do not add up. Write it as a measure (${'orders / sessions'}), or have the query return one row.`);
    }
  } else if (type === 'table') {
    const shown = cols(tile.columns && tile.columns.length ? tile.columns : tile.values, 'columns');
    if (shown.length) cfg.columns = shown;
    else if (q.columns.some((c) => ID_COLUMNS.has(c.name))) cfg.columns = q.columns.map((c) => c.name).filter((n) => !ID_COLUMNS.has(n)).concat(Object.keys(q.meta).filter((k) => q.meta[k].source === 'measure'));
    if (tile.sort && tile.sort_by === undefined && tile.sort !== 'none') say('sort needs sort_by, the column to sort on. Leave both out to keep the query\'s order.');
    set('y_field', col(tile.sort_by, 'sort_by'));
    if (!cfg.sort) cfg.sort = cfg.y_field ? 'desc' : 'none';
    if (tile.totals) cfg.totals = 'row';
    set('bar_columns', cols(tile.bars_in, 'bars_in', 'number'));
  } else if (type === 'matrix' || type === 'heatmap') {
    need(1, 'one number');
    set('row_field', col(tile.down, 'down', 'dim'));
    set('x_field', across); set('y_field', values[0]);
    if (!cfg.row_field || !cfg.x_field) say('needs down and across: one label column each.');
    else if (cfg.row_field === cfg.x_field) say('down and across are the same column.');
    if (tile.totals && type === 'matrix') cfg.totals = 'both';
  } else {
    set('x_field', across);
    if (!across && tile.across === undefined) say('needs across: the column to plot along.');
    const xType = (q.columns.find((c) => c.name === across) || {}).type;
    // Time runs left to right, and a list of labels keeps the query's order on
    // a line. Everything else ranks.
    if (!cfg.sort) cfg.sort = xType === 'date' ? 'x_asc' : ['line', 'combo'].includes(type) ? 'none' : 'desc';
    if (type === 'bubble') {
      need(2, 'two numbers, across then up, and a third for size');
      set('bubble_x', values[0]); set('bubble_y', values[1]); cfg.bubble_size = values[2] || '';
    } else if (type === 'range') {
      need(2, 'two numbers that measure the same thing, from then to');
      set('range_from', values[0]); set('range_to', values[1]);
      const kind = (n) => { const f = q.semantics()[n] || 'number'; return f === 'count' ? 'number' : f; };
      const other = values.slice(1).find((n) => kind(n) !== kind(values[0]));
      if (other) say(`${values[0]} is ${kind(values[0])} and ${other} is ${kind(other)}. A range compares one measure with itself, such as before and after. If they are the same kind, give both the same format in columns.`);
      cfg.range_mode = pick(tile.range_shows, ['gap', 'change', 'range'], 'range_shows') || (values[2] ? 'range' : 'gap');
      cfg.range_mid = values[2] || '';
    } else {
      need(1, 'at least one number');
      set('y_field', values[0]);
      if (values.length > 1) cfg.measures = values;
      if (type === 'combo') {
        need(2, 'two numbers, the bars then the line');
        const lines = cols(tile.lines, 'lines', 'number');
        cfg.line_measures = lines.length ? lines : values.slice(1);
      }
      if (['donut', 'treemap', 'waterfall'].includes(type) && values[0] && !q.adds(values[0])) say(`${values[0]} is a rate, and ${type} adds its parts up. Use a bar.`);
      if (type === 'treemap') set('group_field', col(tile.group, 'group', 'dim'));
      if (type === 'line' || type === 'bar') {
        if (tile.split === 'values') { if (values.length > 1) cfg.split = 'measures'; else say('split "values" needs more than one number.'); } else set('split', col(tile.split, 'split', 'dim'));
      }
      if (type === 'bar') {
        if (tile.stacked === true) cfg.stacked = true;
        set('target_field', col(tile.target, 'target', 'number'));
      }
      const grouped = cfg.split && cfg.split !== 'measures' ? cfg.split : cfg.group_field;
      if (values[0] && !grouped && !q.adds(values[0]) && !q.pools(values[0])) {
        // One row a label is fine; several would be averaged without their weights.
        cfg.aggregate = cfg.aggregate || 'none';
      }
    }
    if (tile.show_values === true) cfg.show_values = true;
  }

  if (tile.highlight !== undefined) {
    const rules = [];
    for (const r of list(tile.highlight)) {
      const c = col(r && r.column, 'highlight');
      const op = pick(r && r.when, RULE_OPS, 'highlight when');
      const tone = pick((r && r.as) || 'warn', ['good', 'bad', 'warn'], 'highlight as');
      if (c && op && tone) rules.push({ col: c, op, value: r.value ?? '', ...(r.value2 !== undefined ? { value2: r.value2 } : {}), tone: { good: 'pos', bad: 'neg', warn: 'warn' }[tone] });
    }
    if (rules.length) cfg.rules = rules;
  }
  if (text(tile.empty_message)) cfg.empty_message = text(tile.empty_message).slice(0, 200);

  if (type !== 'table' && q.full) say('the query returns 1,000 rows or more and a chart draws one page, so part of it would be missing. Total it in the SQL.');
  if (type !== 'table' && q.columns.some((c) => c.type === 'json')) say('the query returns a JSON column, which only a table can show.');
  if (Object.keys(q.basis).length) cfg.basis = q.basis;
  // A goal is somebody's to type. The tile says when they did.
  if (cfg.target_field && q.typed.has(cfg.target_field)) {
    cfg.basis = { ...cfg.basis, typed: [{ column: cfg.target_field, name: ((q.meta[cfg.target_field] || {}).label || cfg.target_field.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())).slice(0, 40), as_of: q.kept.today }] };
  }
  return cfg;
}

/**
 * Where everything goes: the AI's own positions, or one of SILO's layouts.
 * `widths` is how many columns each table draws.
 */
function place(tiles, layout, widths, say) {
  const own = tiles.filter((t) => t.position && typeof t.position === 'object');
  if (own.length === tiles.length && tiles.length) {
    return tiles.map((t) => {
      const p = t.position;
      const n = (k, lo, hi) => (Number.isInteger(p[k]) && p[k] >= lo && p[k] <= hi ? p[k] : null);
      const at = { x: n('x', 0, 11), y: n('y', 0, 1000), w: n('w', 1, 12), h: n('h', 1, 20) };
      if (Object.values(at).includes(null) || at.x + at.w > 12) { say(t, 'position is x 0–11, y, w up to 12 (x + w no more than 12) and h up to 20.'); return { x: 0, y: 0, w: 6, h: 4 }; }
      return at;
    });
  }
  if (own.length) say(null, `${plural(own.length, 'tile')} of ${tiles.length} ${own.length === 1 ? 'has' : 'have'} a position. Place every tile, or none and choose a layout.`);
  const widgets = tiles.map((t, i) => ({ id: i, visual_type: t.type === 'snapshot' ? 'answer' : t.type, visual_config: t.split ? { split: t.split } : {}, column_count: widths[i], sort_order: i, layout: { x: 0, y: i } }));
  const at = SiloDashboardLayouts.arrange(widgets, new Map(), layout);
  return tiles.map((t, i) => at.get(String(i)));
}

const LAYOUTS = ['lead', 'grid', 'story'];

/** What is wrong before anything is read: shapes and counts. */
export function checkRequest(args) {
  const problems = [];
  if (!text(args.name) || text(args.name).length > 120) problems.push('name must be 1 to 120 characters.');
  if (args.description !== undefined && (typeof args.description !== 'string' || args.description.length > 1000)) problems.push('description must be text up to 1000 characters.');
  if (args.layout !== undefined && !LAYOUTS.includes(args.layout)) problems.push(`layout must be one of ${LAYOUTS.join(', ')}.`);
  if (args.dashboard_id !== undefined && !UUID.test(text(args.dashboard_id))) problems.push('dashboard_id must be the id an earlier save returned.');
  if (args.idempotency_key !== undefined && (!text(args.idempotency_key) || args.idempotency_key.length > 100)) problems.push('idempotency_key must be text up to 100 characters.');
  if (args.filter_values !== undefined && (!args.filter_values || typeof args.filter_values !== 'object' || Array.isArray(args.filter_values)
    || Object.values(args.filter_values).some((v) => !['string', 'number'].includes(typeof v) || !String(v).trim() || String(v).length > 200))) problems.push('filter_values must be an object of filter keys and values.');
  const tiles = list(args.tiles);
  const shown = tiles.filter((t) => t && t.type !== 'section').length;
  if (!shown || shown > MAX_TILES || tiles.length > 60) problems.push(`a dashboard has 1 to ${MAX_TILES} tiles, sections aside.`);
  const queries = list(args.queries);
  const known = new Set();
  queries.forEach((q, i) => {
    if (!q || typeof q !== 'object' || !UUID.test(text(q.query_id))) { problems.push(`queries ${i + 1}: query_id must be the id the query tool returned.`); return; }
    if (!text(q.title) || text(q.title).length > 200) problems.push(`queries ${i + 1}: title must be 1 to 200 characters. It is the saved report's name.`);
    if (known.has(text(q.query_id).toLowerCase())) problems.push(`queries ${i + 1}: that query_id is listed twice.`);
    known.add(text(q.query_id).toLowerCase());
  });
  tiles.forEach((t, i) => {
    const name = `Tile ${i + 1}${t && text(t.title) ? ` "${text(t.title)}"` : ''}`;
    if (!t || typeof t !== 'object') { problems.push(`Tile ${i + 1}: must be an object.`); return; }
    if (!VISUALS.includes(t.type)) problems.push(`${name}: type must be one of ${VISUALS.join(', ')}.`);
    if (!text(t.title) || text(t.title).length > 200) problems.push(`${name}: title must be 1 to 200 characters.`);
    if (t.type === 'section') return;
    if (t.type === 'snapshot') { if (!text(t.text) || t.text.length > 20000) problems.push(`${name}: a snapshot needs text, in markdown, up to 20,000 characters.`); return; }
    if (!known.has(text(t.query_id).toLowerCase())) problems.push(`${name}: query_id must be one listed in queries.`);
  });
  return problems;
}

export const queryIds = (args) => list(args.queries).map((q) => text(q.query_id).toLowerCase());

/**
 * @param args  the tool's arguments, already through checkRequest
 * @param kept  silo_api_kept_queries' answer
 * @param again true once the opening filters were already checked
 * @returns {{problems: string[], dashboard, opening, suggestions: string[], notes: string[]}}
 */
export function buildDashboard(args, kept, again = false) {
  const today = (list(kept)[0] || {}).today || new Date().toISOString().slice(0, 10);
  const problems = [];
  const fail = (m) => problems.push(m);
  // A query whose rows were never seen is not also told its SQL reads nothing.
  fail.count = (label) => problems.filter((p) => p.startsWith(`Query "${label}": it has not`)).length;
  const byId = new Map(list(kept).map((k) => [String(k.id).toLowerCase(), k]));
  const queries = new Map();
  const reports = [];
  for (const spec of list(args.queries)) {
    const id = text(spec.query_id).toLowerCase();
    const k = byId.get(id);
    if (!k) { fail(`Query "${text(spec.title)}": SILO has no query with that id for this person. Queries are kept 7 days; run it again with the query tool.`); continue; }
    const q = readQuery(k, spec, fail);
    queries.set(id, { q, index: reports.length });
    const columns = Object.fromEntries(Object.entries(q.meta).map(([n, m]) => { const { adds, ...rest } = m; return [n, rest]; }));
    reports.push({ query_id: id, title: text(spec.title), ...(text(spec.description) ? { description: text(spec.description).slice(0, 2000) } : {}), columns, records: q.records });
  }

  // One control per filter across the board, so its queries must agree on it.
  // In tile order, as the page reads them: the first default is the board's.
  const filters = new Map();
  const ordered = [...new Set(list(args.tiles).map((t) => queries.get(text(t.query_id).toLowerCase())).filter(Boolean))];
  for (const { q } of ordered) {
    const used = tokensIn(q.kept.sql);
    for (const p of q.kept.parameters || []) {
      if (!used.includes(p.key)) continue;
      const was = filters.get(p.key);
      if (was && was.type !== p.type) fail(`Filter ${p.key} is a ${was.type} in one query and a ${p.type} in another. Give one another name.`);
      else if (was && p.type === 'enum') {
        // What every query so far can take, which is what the page offers.
        const shared = was.options.filter((o) => p.options.includes(o));
        if (!shared.length && was.options.length) fail(`Filter ${p.key} has no option its queries share.`);
        filters.set(p.key, { ...was, options: shared });
      } else if (!was) filters.set(p.key, p);
    }
  }

  // It opens on numbers the person has already been shown: every query has to
  // have run with exactly the filters the page will open it with.
  const asked = Object.fromEntries(Object.entries(args.filter_values || {}).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  for (const k of Object.keys(asked)) if (!filters.has(k)) fail(`filter_values: no query on the board has a filter ${k}.`);
  const opening = {};
  for (const [k, p] of filters) {
    opening[k] = asked[k] ?? String(p.default);
    if (p.type === 'enum' && p.options.length && !p.options.includes(opening[k])) fail(`Filter ${k} opens on ${opening[k]}, which not every query can take. Pass filter_values with one of ${p.options.slice(0, 12).join(', ')}.`);
  }
  if (!again) {
    for (const { q } of ordered) {
      const used = tokensIn(q.kept.sql).filter((k) => filters.has(k));
      const runs = q.kept.runs || [];
      if (!used.length || !runs.length || runs.some((r) => used.every((k) => String((r.params || {})[k] ?? '').trim() === opening[k]))) continue;
      const say = (o) => used.map((k) => `${k} = ${o[k]}`).join(', ');
      fail(`Query "${q.label}" has not run with what the dashboard opens on: ${say(opening)}. Run its query_id that way first, or pass filter_values to open on what you showed, such as ${say(runs[runs.length - 1].params || {})}.`);
    }
  }
  const state = Object.fromEntries(Object.entries(opening).filter(([k, v]) => ordered.some(({ q }) => (q.kept.parameters || []).some((p) => p.key === k && String(p.default) !== v))));

  const tiles = list(args.tiles);
  const widths = [];
  const arranged = tiles.some((t) => t.position) ? 'custom' : args.layout || 'lead';
  const used = new Set();
  const drawn = tiles.map((t, i) => {
    const say = (m) => fail(`Tile ${i + 1} "${text(t.title)}": ${m}`);
    if (t.type === 'section') return { report: null, visual_type: 'section', visual_config: { arranged, ...(text(t.note) ? { note: text(t.note).slice(0, 500) } : {}) } };
    if (t.type === 'snapshot') {
      reports.push({ title: text(t.title), answer: t.text.trim() });
      return { report: reports.length - 1, visual_type: 'answer', visual_config: { arranged, basis: { snapshot: today } } };
    }
    const found = queries.get(text(t.query_id).toLowerCase());
    if (!found) return null;
    used.add(found.index);
    const cfg = configFor(t, found.q, say);
    if (t.type === 'table') widths[i] = (cfg.columns || found.q.columns).length;
    return { report: found.index, visual_type: t.type, visual_config: { arranged, ...cfg } };
  });
  const at = place(tiles, args.layout || 'lead', widths, (t, m) => fail(t ? `Tile "${text(t.title)}": ${m}` : m));
  const out = drawn.map((d, i) => d && { title: text(tiles[i].title), layout: at[i], ...d });
  for (const { q, index } of queries.values()) if (!used.has(index)) fail(`Query "${q.label}" is listed but no tile uses it.`);
  if (reports.length > 40) fail('A dashboard can hold 40 queries and snapshots.');

  return {
    problems,
    opening,
    dashboard: { name: text(args.name), description: text(args.description), filter_state: state, reports, tiles: out },
    suggestions: problems.length ? [] : suggest(tiles, [...queries.values()].map((x) => x.q), filters, opening),
    notes: [...queries.values()].filter(({ q }) => q.ms > 8000).map(({ q }) => `"${q.label}" took ${Math.round(q.ms / 1000)} seconds. SILO keeps its last answer and shows when it was updated.`),
  };
}

/** What would make it a better board. Never stops the save. */
function suggest(tiles, queries, filters, opening) {
  const out = [];
  const shown = tiles.filter((t) => t.type !== 'section' && t.type !== 'snapshot');
  const kpis = shown.filter((t) => t.type === 'kpi');
  const charts = shown.filter((t) => !['kpi', 'table'].includes(t.type));
  if (shown.length && !kpis.length) out.push('It has no headline numbers. Lead with two to four kpi tiles.');
  // Per section, because a long board may lead each part with its own.
  let most = 0;
  let run = 0;
  for (const t of tiles) { run = t.type === 'section' ? 0 : run + (t.type === 'kpi' ? 1 : 0); most = Math.max(most, run); }
  if (most > 4) out.push(`${most} headline numbers together. Keep the two to four that matter most, and show the rest as a chart or as columns of the table.`);
  if (kpis.length && !kpis.some((t) => t.compare_to || t.compare_previous)) out.push('No headline number is compared with anything. Return the prior period or last year beside it and name it in compare_to.');
  if (shown.length > 1 && !charts.length) out.push('It is all tables. Show the trend as a line and what drives it as a bar, and keep the table for detail.');
  if (shown.length > 8 && !tiles.some((t) => t.type === 'section')) out.push(`${shown.length} tiles with no sections. Group them under two or three.`);
  if (queries.length && ![...filters.values()].some((f) => f.type === 'date')) out.push('It has no date filter, so nobody can look at another period.');
  const stuck = [...filters.values()].filter((f) => f.type === 'date' && /^\d{4}-/.test(opening[f.key])).map((f) => `${f.key} ${opening[f.key]}`);
  if (stuck.length) out.push(`It always opens on ${stuck.join(', ')}. A default such as today-27d or month_start keeps it current.`);
  for (const q of queries) if (q.years.length) out.push(`"${q.label}" compares with ${q.years.join(', ')} typed as a number. Next year it will still say ${q.years[q.years.length - 1]}.`);
  return out;
}

/* ── The tool, as a client sees it ──────────────────────────────────────── */

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const names = (description) => ({ type: 'array', items: { type: 'string' }, description });

export const SAVE_TOOL = {
  name: 'save_dashboard',
  title: 'Save a dashboard in SILO',
  description: 'Save what you built as a live dashboard in SILO, private to the person who connected until they share it. '
    + 'Every tile runs its SQL again when the page opens, so nothing on it goes stale. Run each query with the query tool first, '
    + 'with {{filters}} where a date or a choice should be changeable, and pass the query_id it returned: SILO has the exact SQL, so never send SQL here. '
    + 'Queries can join and calculate as much as they need. It saves all of it or none of it, and tells you what to fix tile by tile. '
    + 'Only when the person asked to save it. Needs the reports:write permission.',
  inputSchema: {
    type: 'object',
    properties: {
      name: s('The dashboard\'s name, up to 120 characters.'),
      description: s('One line on what it is for.'),
      queries: {
        type: 'array', description: 'Each query the tiles draw from. One query can feed several tiles.',
        items: {
          type: 'object',
          properties: {
            query_id: s('From the query tool. Kept 7 days.'),
            title: s('The saved report\'s name.'),
            description: s('What it counts and any caveat.'),
            columns: { type: 'object', description: 'By column name: {label, format, record}. format: currency, count, number, percent (0–100), fraction (0–1), date, category, link, image. record: po, product, vendor, launch or bill when the column names one.', additionalProperties: true },
            measures: {
              type: 'array', description: 'Numbers worked out over the rows, right at every level and total. Use one for every rate: "net_sales / orders", "sum(net_sales, channel = \\"Online\\") / net_sales".',
              items: { type: 'object', properties: { name: s('Its label. Use the name in tiles.'), formula: s('Columns, + - * /, sum avg min max count, if(), total(), {{number_filter}}.'), format: s('As columns.format.') }, required: ['name', 'formula'], additionalProperties: false },
            },
            fixed_dates: { type: 'object', description: 'Only for a period that is over: the dates typed in the SQL and the label the tile shows, such as {"label": "Nov 27–30", "dates": ["2026-11-27", "2026-11-30"]}.', properties: { label: s('Shown on the tile.'), dates: names('YYYY-MM-DD') }, additionalProperties: false },
            typed_list: s('When the SQL carries a list you typed (VALUES), what it is, such as "Tags". The tile says when it was typed.'),
          },
          required: ['query_id', 'title'], additionalProperties: false,
        },
      },
      tiles: {
        type: 'array', description: 'In reading order: two to four kpi tiles, then mostly charts and tables. Up to 40, plus sections.',
        items: {
          type: 'object',
          properties: {
            type: s('kpi one number, two to four on a board; line over time; bar ranking; combo bars and a line; table detail; matrix and heatmap two labels; donut and treemap parts of a whole; waterfall steps; bubble two or three numbers per item; range from and to; section a heading; snapshot dated text.', { enum: VISUALS }),
            title: s('What it shows.'),
            query_id: s('One of queries. Not for section or snapshot.'),
            across: s('Label or date column along the axis. The slices of a donut, the boxes of a treemap.'),
            down: s('matrix, heatmap: the row labels.'),
            values: names('Number columns or measures, main one first. combo: bars then line. bubble: across, up, size. range: from, to, middle.'),
            columns: names('table: which columns, in order. All when left out.'),
            compare_to: s('kpi: the column holding the earlier number.'),
            compare_label: s('kpi: such as "last year".'),
            compare_previous: { type: 'boolean', description: 'kpi: the last row against the one before it.' },
            trend: { type: 'boolean', description: 'kpi: a small line of the rows, in the query\'s order.' },
            abbreviate: { type: 'boolean', description: 'kpi: $1.2M rather than $1,203,411. On for totals.' },
            aggregate: s('How rows with the same label combine. Usually right when left out.', { enum: AGGREGATES }),
            sort: s('desc or asc by value; x_asc or x_desc by label; none for the query\'s order.', { enum: SORTS }),
            sort_by: s('table: the column to sort on.'),
            limit: { type: 'integer', minimum: 0, maximum: 1000, description: 'Keep the top N. 0 for all.' },
            split: s('line, bar: one small chart per value of this column, or "values" for one per number.'),
            group: s('treemap: the outer grouping.'),
            lines: names('combo: which values are lines.'),
            stacked: { type: 'boolean' },
            target: s('bar: a column with the target to mark.'),
            totals: { type: 'boolean', description: 'table, matrix: show totals.' },
            bars_in: names('table: number columns drawn with a bar behind them.'),
            show_values: { type: 'boolean' },
            range_shows: s('range', { enum: ['gap', 'change', 'range'] }),
            highlight: { type: 'array', items: { type: 'object', properties: { column: s(''), when: s('', { enum: RULE_OPS }), value: {}, value2: {}, as: s('', { enum: ['good', 'bad', 'warn'] }) }, required: ['column', 'when'], additionalProperties: false } },
            note: s('section: a line under the heading.'),
            text: s('snapshot: markdown. For takeaways and for figures SILO does not hold. The page dates it.'),
            empty_message: s('Shown when there are no rows.'),
            position: { type: 'object', description: '12 columns wide. Place every tile or none.', properties: { x: { type: 'integer' }, y: { type: 'integer' }, w: { type: 'integer' }, h: { type: 'integer' } }, additionalProperties: false },
          },
          required: ['type', 'title'], additionalProperties: false,
        },
      },
      layout: s('lead: headline numbers, then one large chart. grid: halves. story: full width, one after another.', { enum: LAYOUTS, default: 'lead' }),
      filter_values: { type: 'object', additionalProperties: true, description: 'What it opens on, by filter key, when that is not the defaults. Each query must have run with these values.' },
      dashboard_id: s('To replace one you saved before. If the person has edited or shared it since, yours is saved beside it instead.'),
      idempotency_key: s('Your own id for this save. Reuse it if you retry.'),
    },
    required: ['name', 'queries', 'tiles'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
