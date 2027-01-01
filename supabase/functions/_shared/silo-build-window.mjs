// Where a scheduled tracker got to in a mailbox.
//
// A list asked for as "the last two days" (`newer_than:2d`), read a few pages a
// run, loses whatever was past those pages once the two days move on. So a run
// reads exact stretches of time instead, and keeps its place:
//   * the new stretch: from where the last run ended to now;
//   * then the ones not finished, oldest first, from the page they stopped at.
// The place is stored with the rows, in one save, and never moves past a page
// whose rows are not all in the tracker. Anything uncertain is read again: a row
// already there is known by its key. Pure: the caller reads and stores.
//
// A connection can be signed in again to another account and keep its id. So the
// place keeps the ids of the last new mail it read (`mark`) and asks for them
// first: a mailbox that does not have them is another one.
//
// A page mark may be a place in a list, and mail deleted since moves the list up
// past it. So a stretch goes on from the last page it READ, not the next one:
// while that page still holds what was on it (`ids`), nothing came between.

const DAY = 86400, HOUR = 3600;
// Mail is searchable a little after it arrives, so a stretch begins a little early.
export const OVERLAP = HOUR;
export const LEFT_MAX = 30;
// Enough of a page to know it by.
const KNOWN = 20;
const keys = (rows) => rows.map((r) => String(r._key)).filter((k) => !k.startsWith('unread:'));
/** Whether at least half of what it was known by is still there. */
const still = (ids, rows) => { const on = new Set(keys(rows)); return ids.filter((k) => on.has(k)).length * 2 >= ids.length; };
const SINCE = /(^|\s)newer_than:(\d{1,3})([dmy])(?=\s|$)/g, SPAN = { d: 1, m: 31, y: 366 };
/** A search without its quotes and groups: what stands on its own in it. */
const alone = (q) => { let s = q.replace(/"[^"]*"/g, ' "" '), was; do { was = s; s = s.replace(/\([^(){}]*\)|\{[^(){}]*\}/g, ' '); } while (s !== was); return s; };

/** What this source reads and how far back it starts, or null where it is not a
 *  list of recent mail read page after page (it is then read as it always was).
 *  Read from the query itself, so a tracker made before this needs no change. */
export function stretchOf(source, grid, mode, pagesMax = 5) {
  const query = source?.arguments?.query;
  if (source?.kind !== 'app' || mode !== 'append' || !grid?.key || !Number.isInteger(source.pages) || source.pages < 2 || typeof query !== 'string') return null;
  const at = [...query.matchAll(SINCE)];
  // Only one plain condition of its own: not inside a group or a quote, nor one side of an OR.
  if (at.length !== 1 || !Number(at[0][2]) || /(^|[\s({-])(after|before|older|newer|older_than):/.test(query)) return null;
  const top = alone(query);
  if (top.match(SINCE)?.length !== 1 || /\bOR\b|[(){}]/.test(top)) return null;
  const { pageToken: _, ...rest } = source.arguments;
  return { days: Number(at[0][2]) * SPAN[at[0][3]], pages: Math.min(source.pages, pagesMax),
    of: JSON.stringify([source.connection_id || source.connection, source.tool, rest]),
    args: (w, token) => ({ ...rest, query: query.replace(SINCE, `$1after:${w.from} before:${w.to}`), ...(token ? { pageToken: token } : {}) }) };
}

const second = (v) => Number.isSafeInteger(v) && v > 0;
/** The stored place, or null: what cannot be understood is never half used. */
export function cleanPlace(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.of !== 'string' || !second(raw.to) || !Array.isArray(raw.left)) return null;
  if (!raw.left.every((w) => w && second(w.from) && second(w.to) && w.from < w.to && (w.token === undefined || (typeof w.token === 'string' && Array.isArray(w.ids) && w.ids.length)))) return null;
  const m = raw.mark, mark = m && second(m.from) && second(m.to) && m.from < m.to && Array.isArray(m.ids) && m.ids.length ? { from: m.from, to: m.to, ids: m.ids.map(String) } : null;
  return { of: raw.of, to: raw.to, left: raw.left.map(({ from, to, token, ids }) => ({ from, to, ...(token ? { token, ids: ids.map(String) } : {}) })), mark };
}

/** The place of a tracker that has read nothing yet. */
export const beginning = (stretch, now) => ({ of: stretch.of, to: now - stretch.days * DAY + OVERLAP, left: [] });

/**
 * Read the new stretch, then the unfinished ones, `pages` pages of each at most.
 * @param readPage (args) => { rows, next } rows already keyed
 * @param room     () => is there time for another page
 * @returns { rows, trouble, place(has) } `trouble`: why it stopped early, where
 *   something failed after the first page. `place(has)`: what to store, given
 *   which keys are in the tracker.
 */
export async function readOn({ stretch, saved, now, readPage, room = () => true }) {
  const was = cleanPlace(saved);
  const start = now - stretch.days * DAY;
  // `same`: its page marks are this mailbox's. `sure`: so is how far it was read.
  let same = !!was && was.of === stretch.of, sure = false;
  if (same && was.mark) {
    try {
      const got = await readPage(stretch.args(was.mark));
      sure = still(was.mark.ids, got.rows);
      if (!sure && (got.rows.length || !got.next)) same = false;
    } catch { /* not known either way: read the recent days again, and keep the marks */ }
  }
  // Another mailbox or another search: its own pages, over every stretch still owed.
  let first = { from: !was ? start : Math.min(was.to - OVERLAP, sure ? now - 1 : start), to: now };
  const taken = new Map();
  const page = async (w, token) => {
    const got = await readPage(stretch.args(w, token));
    taken.set(w, [...(taken.get(w) || []), { token, next: got.next || '', rows: got.rows }]);
    return got.next || '';
  };
  let trouble = null, at = null;
  const moved = [];
  const onward = async (w, next, n) => { while (next && n < stretch.pages && room()) { next = await page(w, next); n += 1; } return n; };

  let left = (was ? was.left : []).map((w) => (same ? w : { from: w.from, to: w.to })), next;
  // Nothing at all could be read: that is the run's own failure, not a part read.
  // But one bad stretch, longer ago than a first run looks, is not all of it:
  // the recent days go on, and it is owed.
  try { next = await page(first, ''); } catch (error) {
    if (first.from >= start) throw error;
    const older = { from: first.from, to: start + OVERLAP };
    first = { from: start, to: now };
    next = await page(first, '');
    left = [...left, older];
  }
  try {
    await onward(first, next, 1);
    for (let n = 0, i = 0; i < left.length && n < stretch.pages && room(); i += 1) {
      let w = left[i], token = w.token || '', then;
      at = w;
      let refused = null;
      try { then = await page(w, token); } catch (error) { refused = error; }
      if (refused && !token) throw refused;
      if (token && (refused || !still(w.ids, taken.get(w)[0].rows))) {
        // Its page is not handed out any more, or is not the one it was: what it
        // holds is kept, and it is no place to go on from. In two halves, each from
        // its beginning, so a long one still gets shorter; and only once one of
        // them reads, or a mailbox that is down would lose its place.
        if (!refused) { moved.push(taken.get(w)[0]); taken.delete(w); }
        const mid = Math.floor((w.from + w.to) / 2);
        const halves = w.to - w.from > 120 ? [{ from: mid, to: w.to }, { from: w.from, to: mid }] : [{ from: w.from, to: w.to }];
        then = await page(halves[0], '');
        left.splice(i, 1, ...halves); w = at = halves[0]; n += 1;
      }
      // The page it is known by was read before: it is not one of this run's.
      n = await onward(w, then, w.token ? n : n + 1);
    }
  } catch (error) {
    trouble = error;
    // One that cannot be read waits behind the others, never in front of them.
    // Read from its beginning, it is cut in two, so that what is wrong in it
    // ends up alone and the rest of it is read.
    if (at) {
      const mid = Math.floor((at.from + at.to) / 2), cut = !at.token && !taken.has(at) && at.to - at.from > 1;
      left = [...left.filter((w) => w !== at), ...(cut ? [{ from: mid, to: at.to }, { from: at.from, to: mid }] : [at])];
    }
  }

  const seen = new Set(), rows = [];
  for (const r of [...[...taken.values()].flat(), ...moved].flatMap((p) => p.rows)) if (!seen.has(r._key)) { seen.add(r._key); rows.push(r); }

  /** Where a stretch goes on: the last page of it wholly in the tracker, with
   *  what it is known by; {} for the beginning, or null where all of it is in.
   *  `cut`: page after page of nothing, so it goes on in two halves. */
  const stopped = (w, has) => {
    const pages = taken.get(w), from = w.token ? { token: w.token, ids: w.ids } : {};
    if (!pages) return from;
    const gap = pages.findIndex((p) => !p.rows.every((r) => has(r._key)));
    if (gap < 0 && !pages[pages.length - 1].next) return null;
    const last = (gap < 0 ? pages : pages.slice(0, gap)).filter((p) => p.token && keys(p.rows).length).pop();
    if (gap < 0 && pages.length > 1 && (!last || last.token === w.token)) return { cut: true };
    return last ? { token: last.token, ids: keys(last.rows).slice(-KNOWN) } : from;
  };
  const place = (has) => {
    const open = [], begun = stopped(first, has), none = !!begun && !taken.get(first)[0].rows.every((r) => has(r._key));
    const owe = ({ from, to }, { cut, ...t }) => {
      const mid = Math.floor((from + to) / 2);
      open.push(...(cut && mid > from ? [{ from: mid, to }, { from, to: mid }] : [{ from, to, ...t }]));
    };
    for (const w of left) { const t = stopped(w, has); if (t !== null) owe(w, t); }
    if (begun && !none) owe(first, begun);
    // Too many to keep apart: the last two become one, read from its beginning,
    // and the ones in front keep their place and get finished.
    while (open.length > LEFT_MAX) { const [a, b] = open.splice(-2); open.push({ from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) }); }
    // Not one page of the new stretch is in: the next run begins it again.
    const ids = keys(taken.get(first)[0].rows).slice(0, KNOWN);
    const mark = ids.length ? { from: first.from, to: first.to, ids } : same ? was.mark : null;
    return { of: stretch.of, to: none ? first.from + OVERLAP : now, left: open, ...(mark ? { mark } : {}) };
  };
  return { rows, trouble, place };
}
