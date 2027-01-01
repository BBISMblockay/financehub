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

const DAY = 86400, HOUR = 3600;
// Mail is searchable a little after it arrives, so a stretch begins a little early.
export const OVERLAP = HOUR;
export const LEFT_MAX = 30;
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
  if (!raw.left.every((w) => w && second(w.from) && second(w.to) && w.from < w.to && (w.token === undefined || typeof w.token === 'string'))) return null;
  return { of: raw.of, to: raw.to, left: raw.left.map(({ from, to, token }) => ({ from, to, ...(token ? { token } : {}) })) };
}

/**
 * Read the new stretch, then the unfinished ones, `pages` pages of each at most.
 * @param readPage (args) => { rows, next } rows already keyed
 * @param room     () => is there time for another page
 * @returns { rows, trouble, place(has) } `trouble`: why it stopped early, where
 *   something failed after the first page. `place(has)`: what to store, given
 *   which keys are in the tracker.
 */
export async function readOn({ stretch, saved, now, readPage, room = () => true }) {
  const was = cleanPlace(saved), same = !!was && was.of === stretch.of;
  const start = now - stretch.days * DAY;
  // Another mailbox or another search: its own pages, over every stretch still owed.
  const first = { from: !was ? start : Math.min(was.to - OVERLAP, same ? now - 1 : start), to: now };
  const taken = new Map();
  const page = async (w, token) => {
    const got = await readPage(stretch.args(w, token));
    taken.set(w, [...(taken.get(w) || []), { token, next: got.next || '', rows: got.rows }]);
    return got.next || '';
  };
  let trouble = null, at = null;
  const onward = async (w, next, n) => { while (next && n < stretch.pages && room()) { next = await page(w, next); n += 1; } return n; };

  // Nothing at all could be read: that is the run's own failure, not a part read.
  const next = await page(first, '');
  let left = (was ? was.left : []).map((w) => (same ? w : { from: w.from, to: w.to }));
  try {
    await onward(first, next, 1);
    for (let n = 0, i = 0; i < left.length && n < stretch.pages && room(); i += 1) {
      let w = left[i], token = w.token || '', then;
      at = w;
      try { then = await page(w, token); } catch (error) {
        if (!token) throw error;
        // Its page is not handed out any more. In two halves, each from its
        // beginning, so a long one still gets shorter; and only once one of them
        // reads, or a mailbox that is down would lose its place.
        const mid = Math.floor((w.from + w.to) / 2);
        const halves = w.to - w.from > 120 ? [{ from: mid, to: w.to }, { from: w.from, to: mid }] : [{ from: w.from, to: w.to }];
        then = await page(halves[0], '');
        left.splice(i, 1, ...halves); w = at = halves[0]; n += 1;
      }
      n = await onward(w, then, n + 1);
    }
  } catch (error) {
    trouble = error;
    // One that cannot be read waits behind the others, never in front of them.
    if (at) left = [...left.filter((w) => w !== at), at];
  }

  const seen = new Set(), rows = [];
  for (const r of [...taken.values()].flat().flatMap((p) => p.rows)) if (!seen.has(r._key)) { seen.add(r._key); rows.push(r); }

  /** The first page of a stretch not wholly in the tracker: its token, '' for
   *  the beginning, or null where all of it is. */
  const stopped = (w, has) => {
    const pages = taken.get(w);
    if (!pages) return w.token || '';
    const gap = pages.find((p) => !p.rows.every((r) => has(r._key)));
    return gap ? gap.token : pages[pages.length - 1].next || null;
  };
  const place = (has) => {
    const open = [], begun = stopped(first, has);
    for (const w of left) { const t = stopped(w, has); if (t !== null) open.push({ from: w.from, to: w.to, ...(t ? { token: t } : {}) }); }
    if (begun) open.push({ ...first, token: begun });
    // Too many to keep apart: the last two become one, read from its beginning,
    // and the ones in front keep their place and get finished.
    while (open.length > LEFT_MAX) { const [a, b] = open.splice(-2); open.push({ from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) }); }
    // Not one page of the new stretch is in: the next run begins it again.
    return { of: stretch.of, to: begun === '' ? first.from + OVERLAP : now, left: open };
  };
  return { rows, trouble, place };
}
