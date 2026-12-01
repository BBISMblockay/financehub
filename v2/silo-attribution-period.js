/* Date presets for the Attribution filter bar.

   Pure string arithmetic on YYYY-MM-DD, deliberately: the page already slices
   ISO dates, and going through a local Date would shift a boundary by a day for
   anyone west of UTC. Date.parse of a bare date is UTC midnight, so adding
   whole days to it is exact.

   Every preset is anchored on the newest day the sync has actually COLLECTED,
   not on today. Anchoring on today would open the report on a day that has no
   data yet and read as a crash in sales. */
export const shiftDay = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const firstOfMonth = (day) => day.slice(0, 8) + '01';

/* The presets offered, and the ONLY ones. loadRows() in silo-attribution-report.js rejects any
   inclusive period outside 1-31 days, and its day-at-a-time loader is sized for that, so a
   longer preset would compute a range the report can never serve: cycle 1 of the review caught
   a 'Last 90 days' option that deterministically answered "Choose an inclusive period of 1-31
   days". Lifting that limit is a separate change that has to prove the longer load first.
   silo-attribution-period.test.mjs asserts this list against QUICK_PICKS (the buttons the page
   actually builds) and against the loader's guard, so none of the three can drift. */
export const PERIODS = ['7', '30', 'mtd', 'lastmonth', 'custom'];

/* The same presets as quick-pick buttons for the shared date control
   (v2/silo-date-range.js), in the order they are shown. 'custom' is not a
   button: the start and end fields are always on screen now, so typing a range
   IS the custom case and needs nothing to switch into. A day-count pick is
   handed to the control as `days` so it rolls; a month pick is a named preset
   the control asks this module to resolve.
   silo-attribution-period.test.mjs asserts this list against PERIODS and
   against the loader's 1-31 day guard, so the buttons cannot drift from either. */
export const QUICK_PICKS = [
  { days: 7, label: '7d', title: 'Last 7 collected days' },
  { days: 30, label: '30d', title: 'Last 30 collected days' },
  { preset: 'mtd', label: 'MTD', title: 'This month so far' },
  { preset: 'lastmonth', label: 'Last mo', title: 'The whole of last month' },
];

/* The longest report the loader will serve, in inclusive days. One fact, read
   by the date control's bounds, by the coverage line and by loadRows(). */
export const MAX_PERIOD_DAYS = 31;

/* How much history a store actually has, as the one sentence the filter bar
   shows. Takes what the coverage query returned for the SELECTED store; a
   store with nothing collected says so instead of printing an empty range. */
export function coverageNote(coverage, { maxDays = MAX_PERIOD_DAYS, format = (d) => d } = {}) {
  const first = coverage?.first_day, last = coverage?.last_day;
  const days = Number(coverage?.days_collected || 0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(first || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(last || '')) || !days) {
    return 'No days collected for this store yet.';
  }
  const span = Math.round((Date.parse(last) - Date.parse(first)) / 86400000) + 1;
  const gaps = span > days ? ` (${(span - days).toLocaleString()} day${span - days === 1 ? '' : 's'} missing)` : '';
  return `${days.toLocaleString()} day${days === 1 ? '' : 's'} available: ${format(first)} – ${format(last)}${gaps}. Up to ${maxDays} days per report.`;
}

/* Returns {start, end} for a preset, or null for 'custom' and anything
   unrecognised -- a null means "leave the dates alone", which is what keeps a
   URL carrying explicit dates from being overwritten by a preset. */
export function periodRange(preset, anchorDay) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(anchorDay || ''))) return null;
  const days = { 7: 7, 30: 30 }[preset];
  if (days) return { start: shiftDay(anchorDay, -(days - 1)), end: anchorDay };
  if (preset === 'mtd') return { start: firstOfMonth(anchorDay), end: anchorDay };
  if (preset === 'lastmonth') {
    const end = shiftDay(firstOfMonth(anchorDay), -1);
    return { start: firstOfMonth(end), end };
  }
  return null;
}

/* Which preset a given range IS, so the control reflects dates that arrived
   from a URL or from typing instead of silently claiming the default. */
export function matchPeriod(start, end, anchorDay) {
  for (const preset of PERIODS) {
    const range = periodRange(preset, anchorDay);
    if (range && range.start === start && range.end === end) return preset;
  }
  return 'custom';
}
