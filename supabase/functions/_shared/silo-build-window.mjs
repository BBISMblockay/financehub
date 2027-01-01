// Where a scheduled tracker got to in a mailbox.
//
// A list asked for as "the last two days" (`newer_than:2d`), read a few pages a
// run, loses whatever was past those pages once the two days move on. So a run
// reads exact stretches of time instead, and keeps its place:
//   * the new stretch: from where the last run ended to now;
//   * then the ones not finished, each from its beginning.
// A page mark is never kept for the next run: mail deleted or answered between
// two runs moves what is behind it, and the next page would begin past some. So
// a stretch is done only once one run has read it to its end, and one too long
// for a run is cut in two.
// The place is stored with the rows, in one save, and never moves past a
// stretch whose rows are not all in the tracker. Anything uncertain is read again: a row
// already there is known by its key. Pure: the caller reads and stores.
//
// A connection can be signed in again to another account and keep its id. So the
// place keeps the ids of the last new mail it read (`mark`) and asks for them
// first: a mailbox that does not have them is another one.

const DAY = 86400, HOUR = 3600;
// Mail is searchable a little after it arrives, so a stretch begins a little early.
export const OVERLAP = HOUR;
export const LEFT_MAX = 30;
// Pages a run reads of what is owed, where there is time.
export const OWED_PAGES = 20;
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
  if (!raw.left.every((w) => w && second(w.from) && second(w.to) && w.from < w.to)) return null;
  const m = raw.mark, mark = m && second(m.from) && second(m.to) && m.from < m.to && Array.isArray(m.ids) && m.ids.length ? { from: m.from, to: m.to, ids: m.ids.map(String) } : null;
  return { of: raw.of, to: raw.to, left: raw.left.map(({ from, to }) => ({ from, to })), mark };
}

/** The place of a tracker that has read nothing yet. */
export const beginning = (stretch, now) => ({ of: stretch.of, to: now - stretch.days * DAY + OVERLAP, left: [] });

/**
 * Read the new stretch, `pages` pages at most, then the unfinished ones, OWED_PAGES in all.
 * @param readPage (args) => { rows, next } rows already keyed
 * @param room     () => is there time for another page
 * @returns { rows, trouble, place(has) } `trouble`: why it stopped early, where
 *   something failed after the first page. `place(has)`: what to store, given
 *   which keys are in the tracker.
 */
export async function readOn({ stretch, saved, now, readPage, room = () => true }) {
  const was = cleanPlace(saved);
  const start = now - stretch.days * DAY;
  // `same`: it may be this mailbox. `sure`: it is, and so is how far it was read.
  let same = !!was && was.of === stretch.of, sure = false;
  if (same && was.mark) {
    try {
      const got = await readPage(stretch.args(was.mark)), ids = new Set(got.rows.map((r) => String(r._key)));
      sure = was.mark.ids.filter((k) => ids.has(k)).length * 2 >= was.mark.ids.length;
      if (!sure && (ids.size || !got.next)) same = false;
    } catch { /* not known either way: read the recent days again, and keep what it is known by */ }
  }
  // Another mailbox or another search: its own recent days, and every stretch still owed.
  let first = { from: !was ? start : Math.min(was.to - OVERLAP, sure ? now - 1 : start), to: now };
  const taken = new Map();
  const page = async (w, token) => {
    const got = await readPage(stretch.args(w, token));
    taken.set(w, [...(taken.get(w) || []), { token, next: got.next || '', rows: got.rows }]);
    return got.next || '';
  };
  let trouble = null, at = null;
  const onward = async (w, next, n, most) => { while (next && n < most && room()) { next = await page(w, next); n += 1; } return n; };
  const halves = (w) => { const mid = Math.floor((w.from + w.to) / 2); return w.to - w.from > 1 ? [{ from: mid, to: w.to }, { from: w.from, to: mid }] : [w]; };
  const ended = (w) => { const pages = taken.get(w); return !!pages && !pages[pages.length - 1].next; };

  let left = was ? was.left : [], next;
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
    await onward(first, next, 1, stretch.pages);
    for (let n = 0, i = 0; i < left.length && n < OWED_PAGES && room(); i += 1) {
      at = left[i];
      n = await onward(at, await page(at, ''), n + 1, OWED_PAGES);
    }
    at = left[0];
  } catch (error) { trouble = error; }
  // What had its turn and did not get to its end, for its length or for what is
  // wrong in it, is cut in two and waits behind the others: each turn is
  // shorter, so it ends, and one bad email ends up alone.
  if (at && !ended(at) && (trouble || taken.has(at))) left = [...left.filter((w) => w !== at), ...halves(at)];

  const seen = new Set(), rows = [];
  for (const r of [...taken.values()].flat().flatMap((p) => p.rows)) if (!seen.has(r._key)) { seen.add(r._key); rows.push(r); }

  /** Read to its end in this run, and every row of it in the tracker. */
  const done = (w, has) => ended(w) && taken.get(w).every((p) => p.rows.every((r) => has(r._key)));
  const place = (has) => {
    const open = left.filter((w) => !done(w, has)).map(({ from, to }) => ({ from, to }));
    // Not one page of the new stretch is in: the next run begins it again.
    const again = !done(first, has) && !taken.get(first)[0].rows.every((r) => has(r._key));
    if (!again && !done(first, has)) open.push({ ...first });
    // Too many to keep apart: the last two become one, and those in front get finished.
    while (open.length > LEFT_MAX) { const [a, b] = open.splice(-2); open.push({ from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) }); }
    const ids = taken.get(first)[0].rows.map((r) => String(r._key)).filter((k) => !k.startsWith('unread:')).slice(0, 50);
    const mark = ids.length ? { from: first.from, to: first.to, ids } : same ? was.mark : null;
    return { of: stretch.of, to: again ? first.from + OVERLAP : now, left: open, ...(mark ? { mark } : {}) };
  };
  return { rows, trouble, place };
}
