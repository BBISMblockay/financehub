// THE FIGURES AND WEEKDAYS IN AN ANSWER, CHECKED AGAINST WHAT WAS LOOKED UP.
//
// Measured live 2026-12-29: a report returned one row a day and no total, the
// small model added seven numbers in its head, and was out by exactly 1,000.
// Nothing compared the answer with the rows: evidence-scope.mjs checks what a
// figure is CALLED, never the figure.
//
// Two halves. columnTotals sends the sums with the rows, so there is nothing to
// add up. unmatchedFigures then looks for each large figure an answer states
// among what was read and the plain sums and differences of it.
//
// WHAT THIS IS NOT. It cannot tell that a figure sits beside the wrong label,
// it does not read percentages or figures under 1,000, and in a long result a
// wrong figure can match some difference by chance. A clean answer has passed
// this check and nothing more.

/** Columns whose sum means nothing. */
const NOT_ADDED = /(?:^|_)(?:id|ids|year|month|week|day|dow|hour|quarter|rank|position|rate|pct|percent|percentage|ratio|share|avg|average|mean|median|aov|roas|ctr|cpc|cpa|cpm|price|min|max|number|no|per|margin|running|cumulative|balance|unit_cost|weeks|days|lat|lng|lon)(?:_|$)/i;
const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const num = (v) => (typeof v === 'number' ? (Number.isFinite(v) ? v : null)
  : typeof v === 'string' && NUMERIC.test(v) && !/^-?0\d/.test(v) ? Number(v) : null);
const isRow = (r) => Boolean(r) && typeof r === 'object' && !Array.isArray(r);
const sum = (a) => a.reduce((x, y) => x + y, 0);

/** @param {any[]} rows @param {(v: unknown) => number | null} read */
function numericColumns(rows, read) {
  const keys = new Set(rows.flatMap((r) => Object.keys(r)));
  return [...keys].flatMap((key) => {
    const values = rows.map((r) => (r[key] == null || r[key] === '' ? undefined : read(r[key])));
    const has = values.filter((v) => v !== undefined);
    return has.length && has.every((v) => v !== null) ? [{ key, values: values.map((v) => v ?? 0) }] : [];
  });
}

/** The sum of each column that can be added, or null where there is nothing to
 *  add or the rows are only part of the result.
 *  @param {unknown} rows @param {number} cap a result this long was cut off
 *  @returns {Record<string, number> | null} */
export function columnTotals(rows, cap = Infinity) {
  if (!Array.isArray(rows) || rows.length < 2 || rows.length >= cap || !rows.every(isRow)) return null;
  const out = {};
  // JSON numbers only: text made of digits is a code, not a quantity.
  for (const { key, values } of numericColumns(rows, (v) => (typeof v === 'number' ? v : null))) {
    if (!NOT_ADDED.test(key)) out[key] = Math.round(sum(values) * 100) / 100;
  }
  return Object.keys(out).length ? out : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b\\.?';
const DAY = '\\b(Sun(?:day)?|Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?)\\b\\.?,?\\s+(?:the\\s+)?';
const NTH = '(\\d{1,2})(?:st|nd|rd|th)?\\b';
const DAY_FIRST = new RegExp(`${DAY}${NTH}(?:\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4}))?)?`, 'g');
const MONTH_FIRST = new RegExp(`${DAY}${MONTH}\\s+${NTH}(?:,?\\s+(\\d{4}))?`, 'g');
/** The month or year a range gives once, at its end. */
const LATER = new RegExp(`^[^.;\\n]{0,24}?${NTH}\\s+${MONTH}(?:,?\\s+(\\d{4}))?`);
const LATER_YEAR = /^\s*(?:-|–|—|to|through)[^.;\n]{0,24}?\b(\d{4})\b/;

/** Dates an answer puts on the wrong weekday, said as the right one.
 *  @param {string} text @param {number} thisYear @returns {string[]} */
export function wrongWeekdays(text, thisYear) {
  const out = new Set();
  const check = (name, date, month, year, rest) => {
    let m = month; let y = year;
    if (!m) { const l = LATER.exec(rest); if (!l) return; m = l[2]; y = l[3]; }
    if (!y) y = LATER_YEAR.exec(rest)?.[1];
    const mi = MONTHS.indexOf(m.slice(0, 3).toLowerCase());
    const said = DAYS.findIndex((d) => d.startsWith(name.slice(0, 3)));
    // No year said: right in any year it could mean is right.
    const days = (y ? [Number(y)] : [thisYear, thisYear - 1, thisYear + 1]).map((yr) => new Date(Date.UTC(yr, mi, Number(date))));
    if (days.some((d) => d.getUTCMonth() !== mi || d.getUTCDay() === said)) return;
    out.add(`${Number(date)} ${m} ${days[0].getUTCFullYear()} was a ${DAYS[days[0].getUTCDay()]}, not a ${DAYS[said]}`);
  };
  for (const m of text.matchAll(DAY_FIRST)) check(m[1], m[2], m[3], m[4], text.slice(m.index + m[0].length));
  for (const m of text.matchAll(MONTH_FIRST)) check(m[1], m[3], m[2], m[4], text.slice(m.index + m[0].length));
  return [...out];
}

// $1,234.50, 1,234, $12.3k, $1.2M. A bare 1234 may be a year, a PO or a SKU.
const STATED = /(?<![\w.,-])(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(k|K|M|million|thousand|B|billion)\b)?(?![\w%]|,\d|\.\d)/g;
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };
const A_LIMIT = /\b(?:over|under|above|below|(?:more|less|fewer) than|at least|at most|up to|between)\s+(?:about\s+)?$/i;

/** The large figures an answer states, each with how far off a match may be.
 *  @param {string} text @returns {{ said: string, value: number, slack: number }[]} */
export function statedFigures(text) {
  const prose = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  return [...prose.matchAll(STATED)].flatMap((m) => {
    const [said, dollar, whole, part = '', unit] = m;
    if (!dollar && !unit && !whole.includes(',')) return [];
    if (A_LIMIT.test(prose.slice(0, m.index))) return [];
    const scale = unit ? SCALE[unit.toLowerCase()] : 1;
    const value = Number(whole.replace(/,/g, '') + part) * scale;
    if (value < 1000) return [];
    const zeros = part || unit ? 0 : /0*$/.exec(whole.replace(/,/g, ''))[0].length;
    const slack = unit ? 0.55 * scale * 10 ** -Math.max(0, part.length - 1)
      // "$78,000" is a rounding; "$78,412" is not, and may be out by the
      // rounding of its parts.
      : zeros >= 2 ? Math.min(0.5 * 10 ** zeros, value * 0.025) : part ? 0.05 : 1;
    return [{ said: said.trim(), value, slack }];
  });
}

/** Rows of up to this many are read for spans and differences too. Longer, and
 *  there are so many of them that nearly any figure would match one. */
const SHORT = 31;

/** The rows of the tables in what was said earlier. @param {string} text */
function tablesIn(text) {
  const tables = []; let now = null;
  for (const line of String(text).split('\n')) {
    if (!/^\s*\|/.test(line)) { now = null; continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.replace(/[*$+,\s]/g, ''));
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (!now) { now = []; tables.push(now); continue; }
    now.push(Object.fromEntries(cells.map((c, i) => [`c${i}`, c])));
  }
  return tables.filter((t) => t.length);
}

/** Every value the answer could fairly have taken from this.
 *  @param {{ results?: unknown[], texts?: string[] }} o results are rows as
 *    returned; texts are whatever else the model was shown, figures and all */
function knownValues({ results = [], texts = [] }) {
  const known = [];
  const add = (v) => { if (Number.isFinite(v)) known.push(Math.abs(v)); };
  const totals = []; const pools = new Map();
  for (const t of texts) for (const m of String(t).matchAll(/\d[\d,]*(?:\.\d+)?/g)) add(Number(m[0].replace(/,/g, '')));
  const tables = [...results, ...texts.flatMap(tablesIn)];
  for (const raw of tables) {
    const rows = Array.isArray(raw) ? raw.filter(isRow) : isRow(raw) ? [raw] : [];
    const cols = numericColumns(rows, num);
    const labels = rows.length > 1 ? [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !cols.some((c) => c.key === k)) : [];
    for (const { key, values } of cols) {
      const total = sum(values);
      const headline = [total];
      values.forEach(add); add(total); add(total / rows.length); add(rows.length);
      let head = 0;
      for (const v of values) { head += v; add(head); add(total - head); add(total - v); }
      for (const label of labels) {
        const groups = new Map();
        rows.forEach((r, i) => groups.set(String(r[label]), (groups.get(String(r[label])) ?? 0) + values[i]));
        if (groups.size < rows.length && groups.size <= SHORT) for (const g of groups.values()) { add(g); headline.push(g); }
      }
      if (rows.length <= SHORT) {
        headline.push(...values);
        for (let i = 0; i < values.length; i += 1) for (let j = i, s = 0; j < values.length; j += 1) { s += values[j]; add(s); }
      }
      totals.push(total);
      pools.set(key, [...(pools.get(key) ?? []), ...headline]);
    }
    // Net of a refund, a price less its cost: two columns of one row.
    if (rows.length <= 200 && cols.length <= 12) for (let i = 0; i < cols.length; i += 1) for (let j = i + 1; j < cols.length; j += 1) {
      rows.forEach((_, r) => { add(cols[i].values[r] - cols[j].values[r]); add(cols[i].values[r] + cols[j].values[r]); });
    }
  }
  for (const list of [totals, ...pools.values()]) {
    const some = list.slice(0, 120);
    for (let i = 0; i < some.length; i += 1) for (let j = i + 1; j < some.length; j += 1) { add(some[i] - some[j]); add(some[i] + some[j]); }
  }
  return known.sort((a, b) => a - b);
}

/** The large figures an answer states that nothing it was given supports.
 *  @param {string} text @param {{ results?: unknown[], texts?: string[] }} given
 *  @returns {string[]} */
export function unmatchedFigures(text, given) {
  const stated = statedFigures(text);
  if (!stated.length) return [];
  const known = knownValues(given);
  const near = ({ value, slack }) => {
    let lo = 0; let hi = known.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (known[mid] < value - slack) lo = mid + 1; else hi = mid; }
    return lo < known.length && known[lo] <= value + slack;
  };
  return [...new Set(stated.filter((s) => !near(s)).map((s) => s.said))];
}

/** What to tell the model that wrote it. The draft itself is not shown again,
 *  so there is nothing for it to take back in front of the person.
 *  @param {string[]} figures @param {string[]} days */
export const redoNote = (figures, days) => `Your answer was not sent. ${[
  ...(figures.length ? [`${figures.slice(0, 8).join(', ')}: not in any result here, nor a plain sum or difference of one.`] : []),
  ...days.slice(0, 8).map((d) => `${d}.`),
].join(' ')} Write the whole answer again. Take each figure from a result or its column_totals, and where a figure needs working out any other way, run a query that returns it. The person has seen nothing yet, so say nothing about this note, a check or an earlier draft.`;

/** The line under an answer that could not be written again. @param {string[]} figures */
export const unconfirmedNote = (figures) => (figures.length
  ? `\n\n**Not confirmed:** ${figures.slice(0, 8).join(', ')} could not be matched to the data. Check before using.` : '');
