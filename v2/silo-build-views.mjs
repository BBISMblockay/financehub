// A build's figures, charts and cards made from its own tracker rows. Pure,
// and shared by the answer that makes them (silo-chat/build-lib.mjs) and the
// canvas that draws them (v2/silo-build-views.mjs is a VERBATIM copy, pinned
// by scripts/tests/silo-build-views.test.mjs).
//
// A block with a `view` holds no numbers of its own: it is a rule over the
// grid's rows, worked out from the rows on screen whenever they change. So a
// figure is always the rows under it, and a status changed in the table moves
// every block that counts it.
//
//   of      count (the rows), sum or average (of a number column)
//   by      one column to group by; per  a date column's day, week or month
//   open    only rows that are not finished
//   once    columns: rows holding the same values in all of them count once
//   where   conditions, all of which must hold

export const VIEW_TYPES = ['kpi', 'bars', 'line', 'table', 'cards'];
export const GROUPS_MAX = 12;
export const POINTS_MAX = 60;
export const NONE = 'Not set';
const REST = 'Other';
const ID = /^b[1-9]\d{0,3}$/;
const NUMBERS = new Set(['money', 'number', 'percent']);

const text = (v, n) => typeof v === 'string' ? Array.from(v.trim()).slice(0, n).join('') : '';
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const said = (v) => String(v).trim().toLowerCase();
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A cell as a number, or null where it is not one ("about $600" is not). */
export function numberOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = typeof v === 'string' ? v.trim() : '';
  return /^-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/.test(t) && /\d/.test(t) ? Number(t.replace(/[$,]/g, '')) : null;
}
/** The day a cell holds as YYYY-MM-DD, in the reader's own time zone, or null. */
export function dayOf(v) {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!/\d{4}/.test(t)) return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (day) { const d = new Date(+day[1], +day[2] - 1, +day[3]); return iso(d) === t ? t : null; }
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : iso(d);
}
const plus = (day, n) => { const [y, m, d] = day.split('-').map(Number); return iso(new Date(y, m - 1, d + n)); };

/** Every block has an id of its own that stays with it: { id: 'b3' }. */
export function withIds(blocks) {
  const taken = new Set();
  const keep = blocks.map((b) => { const ok = typeof b.id === 'string' && ID.test(b.id) && !taken.has(b.id); if (ok) taken.add(b.id); return ok; });
  let n = 0;
  return blocks.map((b, i) => {
    if (keep[i]) return b;
    do n += 1; while (taken.has('b' + n));
    taken.add('b' + n);
    return { ...b, id: 'b' + n };
  });
}

/** A block's place on the build's grid of twelve, or null: { x, y, w, h }. */
export function cleanAt(at) {
  const n = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
  const x = n(at?.x, 0, 11), y = n(at?.y, 0, 999), w = n(at?.w, 1, 12), h = n(at?.h, 1, 30);
  return x === null || y === null || !w || !h || x + w > 12 ? null : { x, y, w, h };
}
/** How big a block starts out. */
export const SIZES = { kpi: [3, 2], line: [6, 4], bars: [6, 4], table: [12, 4], cards: [12, 5], grid: [12, 7], checklist: [6, 4], notes: [6, 3], what_if: [12, 5], filters: [12, 2], brief: [6, 4], actions: [6, 2] };
/** Where every block stands: its own place, and for one that has none the next
 *  free line below the rest, in order. */
export function placed(blocks) {
  const out = new Map();
  for (const b of blocks) { const at = cleanAt(b.at); if (at) out.set(b.id, at); }
  let y = Math.max(0, ...[...out.values()].map((a) => a.y + a.h)), x = 0, tall = 0;
  for (const b of blocks) {
    if (out.has(b.id)) continue;
    const [w, h] = SIZES[b.type] || [12, 3];
    if (x + w > 12) { y += tall; x = tall = 0; }
    out.set(b.id, { x, y, w, h });
    x += w; tall = Math.max(tall, h);
  }
  return out;
}
export const isArranged = (build) => (build.spec.blocks || []).some((b) => !!b.at);

/** A block's rule as stored: { view, show? }, or { why } it cannot be drawn. A
 *  column may be named as it was before a rename. */
export function cleanView(raw, columns, type) {
  const v = raw?.view, cols = columns || [];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { why: 'view must say what it counts' };
  if (!VIEW_TYPES.includes(type)) return { why: `a view is one of ${VIEW_TYPES.join(', ')}` };
  const col = (n) => { const name = text(n, 40); return name ? cols.find((c) => c.name === name) || cols.find((c) => c.from === name) : null; };
  const gone = (n) => ({ why: `the grid has no column "${text(n, 40)}"` });
  const out = {};
  if (type !== 'cards') {
    out.of = ['count', 'sum', 'average'].includes(v.of) ? v.of : 'count';
    if (out.of !== 'count') {
      const c = col(v.column);
      if (!c) return blank(v.column) ? { why: `${out.of} needs the column it adds up` } : gone(v.column);
      if (!NUMBERS.has(c.type)) return { why: `"${c.name}" holds ${c.type === 'text' ? 'words' : c.type + ' values'}, so it cannot be added up: make it (or a new column, with a fill) money or number first` };
      if (out.of === 'sum' && c.type === 'percent') return { why: `"${c.name}" is a percent: average it, a sum means nothing` };
      out.column = c.name;
    }
    if (type !== 'kpi') {
      const c = col(v.by);
      if (!c) return blank(v.by) ? { why: 'it needs `by`, the column its bars, points or lines stand for' } : gone(v.by);
      out.by = c.name;
      if (type === 'line' || (c.type === 'date' && type !== 'table')) {
        if (c.type !== 'date') return { why: `a line needs a date column in \`by\`; "${c.name}" is ${c.type}` };
        out.per = ['day', 'week', 'month'].includes(v.per) ? v.per : 'day';
      } else if (c.type === 'date' && ['day', 'week', 'month'].includes(v.per)) out.per = v.per;
    }
  }
  if (v.open === true) out.open = true;
  if (Array.isArray(v.once) && v.once.length) {
    const named = v.once.slice(0, 4).map(col);
    if (named.some((c) => !c)) return gone(v.once[named.findIndex((c) => !c)]);
    out.once = [...new Set(named.map((c) => c.name))];
  }
  const where = [];
  // A condition that cannot be kept would change what the figure means, so the
  // block is refused rather than drawn without it.
  for (const w of Array.isArray(v.where) ? v.where.slice(0, 6) : []) {
    const c = col(w?.column);
    if (!c) return gone(w?.column);
    const list = (x) => [...new Set((Array.isArray(x) ? x : [x]).filter((s) => ['string', 'number', 'boolean'].includes(typeof s)).map((s) => String(s).trim().slice(0, 120)).filter(Boolean))].slice(0, 20);
    const one = { column: c.name }, is = list(w.is), not = list(w.not);
    if (is.length) one.is = is;
    if (not.length) one.not = not;
    if (typeof w.blank === 'boolean') one.blank = w.blank;
    if (w.due !== undefined) {
      if (c.type !== 'date') return { why: `due needs a date column; "${c.name}" is ${c.type}` };
      if (w.due === 'past') one.due = 'past';
      else if (Number.isInteger(w.due) && w.due >= 0 && w.due <= 366) one.due = w.due;
      else return { why: 'due is "past" or a number of days from today' };
    }
    for (const k of ['min', 'max']) if (typeof w[k] === 'number' && Number.isFinite(w[k])) {
      if (!NUMBERS.has(c.type)) return { why: `${k} needs a number column; "${c.name}" is ${c.type}` };
      one[k] = w[k];
    }
    if (Object.keys(one).length < 2) return { why: `the condition on "${c.name}" says nothing` };
    where.push(one);
  }
  if (where.length) out.where = where;
  if (type !== 'cards') return { view: out };
  const show = (Array.isArray(raw.show) ? raw.show : []).map(col).filter((c) => c && c.name !== cols[0].name).map((c) => c.name);
  return { view: out, show: [...new Set(show)].slice(0, 4) };
}

/** The columns a block's rule stands on. */
export const columnsOf = (b) => [b.view?.column, b.view?.by, ...(b.view?.once || []), ...(b.view?.where || []).map((w) => w.column), ...(b.show || [])].filter(Boolean);
/** The rule with a column's new name in it. */
export function renamed(b, was, name) {
  const to = (n) => n === was ? name : n, v = b.view;
  return { ...b, ...(b.show ? { show: b.show.map(to) } : {}), view: { ...v, ...(v.column ? { column: to(v.column) } : {}), ...(v.by ? { by: to(v.by) } : {}),
    ...(v.once ? { once: v.once.map(to) } : {}), ...(v.where ? { where: v.where.map((w) => ({ ...w, column: to(w.column) })) } : {}) } };
}

function holds(row, w, today) {
  const v = row[w.column], none = blank(v);
  if (w.blank !== undefined && w.blank !== none) return false;
  // A tick box left alone is not ticked.
  const s = none ? '' : v === true ? 'true' : said(v);
  if (w.is && !w.is.some((x) => said(x) === s || (none && said(x) === 'false'))) return false;
  if (w.not && w.not.some((x) => said(x) === s)) return false;
  if (w.due !== undefined) {
    const d = dayOf(v);
    if (!d || (w.due === 'past' ? d >= today : d < today || d > plus(today, w.due))) return false;
  }
  if (w.min !== undefined || w.max !== undefined) {
    const n = numberOf(v);
    if (n === null || (w.min !== undefined && n < w.min) || (w.max !== undefined && n > w.max)) return false;
  }
  return true;
}

/** The rows a rule is about: { rows, repeats } with rows that say the same
 *  thing again left out. A row with nothing in one of those columns is never
 *  taken for another. A number is known by its value, anything else by what it
 *  says: invoice 00123 is not invoice 123. o = { over(row), today: 'YYYY-MM-DD' }. */
export function rowsIn(rows, view, columns, { over = () => false, today = iso(new Date()) } = {}) {
  const seen = new Set(), out = [], numeric = new Set((columns || []).filter((c) => NUMBERS.has(c.type)).map((c) => c.name));
  let repeats = 0;
  for (const r of rows || []) {
    if ((view.open && over(r)) || !(view.where || []).every((w) => holds(r, w, today))) continue;
    if (view.once && !view.once.some((c) => blank(r[c]))) {
      const k = JSON.stringify(view.once.map((c) => { const n = numeric.has(c) ? numberOf(r[c]) : null; return n === null ? said(r[c]) : n; }));
      if (seen.has(k)) { repeats += 1; continue; }
      seen.add(k);
    }
    out.push(r);
  }
  return { rows: out, repeats };
}

function measure(rows, view) {
  if (view.of === 'count') return { value: rows.length, gave: rows.length };
  const nums = rows.map((r) => numberOf(r[view.column])).filter((n) => n !== null);
  if (!nums.length) return { value: null, gave: 0 };
  const total = nums.reduce((t, n) => t + n, 0);
  return { value: Math.round((view.of === 'sum' ? total : total / nums.length) * 1e6) / 1e6, gave: nums.length };
}
const start = (day, per) => {
  if (per === 'month') return day.slice(0, 7) + '-01';
  if (per !== 'week') return day;
  const [y, m, d] = day.split('-').map(Number);
  return plus(day, -((new Date(y, m - 1, d).getDay() + 6) % 7));
};
const before = (at, per) => {
  if (per !== 'month') return plus(at, per === 'week' ? -7 : -1);
  const [y, m] = at.split('-').map(Number);
  return iso(new Date(y, m - 2, 1));
};

/** What a block shows now: { rows: [{ [label]: …, [value]: … }], label, value,
 *  groups: Map(name -> [row keys]), keys, note }. `note` says what the figure
 *  leaves out, so a total never passes for more rows than gave it one. */
export function figureOf(block, rows, columns, o = {}) {
  const view = block.view, col = (n) => (columns || []).find((c) => c.name === n) || {};
  const { rows: mine, repeats } = rowsIn(rows, view, columns, o);
  const key = (r) => String(r._key), value = view.of === 'count' ? 'Rows' : view.column;
  const groups = new Map(), whole = measure(mine, view);
  let undated = 0, earlier = 0, out;
  const label = view.by ? (['Rows', value].includes(view.by) ? view.by + ' ' : view.by) : null;
  if (!view.by) out = [{ [value]: whole.value }];
  else {
    const by = col(view.by), held = new Map();
    for (const r of mine) {
      const v = r[view.by];
      let name = by.type === 'checkbox' ? (v === true || v === 'true' ? 'Yes' : 'No') : blank(v) ? NONE : String(v).trim();
      if (view.per) { const d = dayOf(v); if (!d) { undated += 1; continue; } name = start(d, view.per); }
      // One name written two ways is one group, called what it was called first.
      const at = said(name);
      if (!held.has(at)) held.set(at, { name, rows: [] });
      held.get(at).rows.push(r);
    }
    let list = [...held.values()];
    if (view.per) {
      list.sort((a, b) => a.name < b.name ? -1 : 1);
      if (list.length) {
        const by2 = new Map(list.map((g) => [g.name, g])), first = list[0].name, all = [];
        // Back from the latest. A day nothing happened on is a day with none, not a day left out.
        for (let at = list[list.length - 1].name; at >= first && all.length < POINTS_MAX; at = before(at, view.per)) all.unshift(by2.get(at) || { name: at, rows: [] });
        earlier = list.filter((g) => g.name < all[0].name).reduce((n, g) => n + g.rows.length, 0);
        list = all;
      }
    } else {
      const size = (g) => measure(g.rows, view).value ?? -Infinity;
      list.sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name));
      if (list.length > GROUPS_MAX) list = [...list.slice(0, GROUPS_MAX - 1), { name: held.has('other') ? 'All others' : REST, rows: list.slice(GROUPS_MAX - 1).flatMap((g) => g.rows) }];
    }
    out = list.map((g) => {
      groups.set(g.name, g.rows.map(key));
      const m = measure(g.rows, view).value;
      return { [label]: g.name, ...(block.type === 'table' && view.of !== 'count' ? { Rows: g.rows.length } : {}), [value]: m === null && !g.rows.length && view.of === 'sum' ? 0 : m };
    });
  }
  const note = [view.of !== 'count' && whole.gave < mine.length ? `From ${whole.gave} of ${mine.length} rows` : '', repeats ? `${repeats} repeat${repeats === 1 ? '' : 's'} left out` : '',
    undated ? `${undated} with no date` : '', earlier ? `${earlier} earlier` : ''].filter(Boolean).join(' · ');
  return { rows: out, label, value, groups, keys: mine.map(key), note };
}

/** How a block's figure reads: what its column holds, or a plain count. */
export const formatOf = (block, columns) => block.view.of === 'count' ? 'number' : (columns.find((c) => c.name === block.view.column) || {}).type || 'number';
