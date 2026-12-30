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

import { QUERY_ROW_CAP, denoise } from './evidence-scope.mjs';

/** Columns whose sum means nothing, whatever else the name says. */
const NOT_ADDED = /(?:^|_)(?:id|ids|year|month|week|day|dow|hour|quarter|rank|position|rate|pct|percent|percentage|ratio|share|avg|average|mean|median|aov|roas|ctr|cpc|cpa|cpm|price|min|max|number|no|per|margin|running|cumulative|cum|ytd|mtd|rolling|prior|previous|balance|unit_cost|weeks|days|unique|distinct)(?:_|$)/;
/** Amounts that add across any rows that do not repeat each other. */
const ADDED = /(?:^|_)(?:sales|revenue|units|unit|quantity|qty|pieces|spend|refunds?|returns?|discounts?|tax|taxes|shipping|amounts?|costs?|fees?|cogs|profit|debits?|credits?|clicks|impressions|conversions?|sold|net|gross|paid|due|payable)(?:_|$)/;
/** One order, signup or visit is counted once a day but again under each product
 *  or page, so these add down days and nothing else. */
const ADDED_BY_DAY = /(?:^|_)(?:orders|transactions|leads|registrations|sessions)(?:_|$)/;
/** A statement that puts a total on every row, stacks sets of rows, adds
 *  subtotal rows or counts each thing once: its rows may overlap. */
const MAY_OVERLAP = /\bover\s*(?:\(|\w)|\bunion\b|\brollup\b|\bcube\b|\bgrouping\s+sets\b|\bdistinct\b(?!\s+from\b)/i;
const A_TOTAL = /^\s*(?:grand |sub-?)?(?:totals?|all|overall|combined)\b/i;
const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const num = (v) => (typeof v === 'number' ? (Number.isFinite(v) ? v : null)
  : typeof v === 'string' && NUMERIC.test(v) && !/^-?0\d/.test(v) ? Number(v) : null);
const isRow = (r) => Boolean(r) && typeof r === 'object' && !Array.isArray(r);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const close = (a, b) => Math.abs(a - b) <= 0.011 + Math.abs(b) * 1e-9;

/** @param {any[]} rows @param {(v: unknown) => number | null} read */
function numericColumns(rows, read) {
  const keys = new Set(rows.flatMap((r) => Object.keys(r)));
  return [...keys].flatMap((key) => {
    const values = rows.map((r) => (r[key] == null || r[key] === '' ? undefined : read(r[key])));
    const has = values.filter((v) => v !== undefined);
    return has.length && has.every((v) => v !== null) ? [{ key, values: values.map((v) => v ?? 0) }] : [];
  });
}
const labelsOf = (rows, cols) => [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !cols.some((c) => c.key === k));

/** What each output name in a statement is worked out from: every SELECT list,
 *  the inner ones too, as name -> expressions. @param {string} text denoised */
function definitions(text) {
  const out = new Map();
  for (const m of text.matchAll(/\bselect\b/g)) {
    let depth = 0; let item = ''; const items = [];
    for (let i = m.index + 6; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '(') depth += 1;
      if (ch === ')' && (depth -= 1) < 0) break;
      if (depth === 0 && (ch === ';' || (/\W/.test(text[i - 1]) && /^(?:from|where|group|order|limit)\b/.test(text.slice(i, i + 6))))) break;
      if (depth === 0 && ch === ',') { items.push(item); item = ''; } else item += ch;
    }
    for (const it of [...items, item]) {
      const named = /(?:"([^"]+)"|([a-z_]\w*))\s*$/.exec(it);
      const name = named ? named[1] ?? named[2] : it.trim();
      const from = named && it.slice(0, named.index).replace(/\bas\s*$/, '').trim();
      // "t.net_sales" is that column and nothing more.
      out.set(name, [...(out.get(name) ?? []), !from || /^[\w"]+\.$/.test(from) ? '' : from]);
    }
  }
  return out;
}
/** A largest, an average, a ratio or another query's answer: its rows have no
 *  sum, whatever it was named. */
const NOT_A_SUM = /\b(?:max|min|avg|median|mode|percentile\w*|stddev\w*|variance|var_\w+|greatest|least|any_value|first_value|last_value|array_agg|select)\b|\//;
/** Whether a column is, as far down as the statement shows, an amount added up
 *  or read as it is. @param {Map<string, string[]>} defs @param {string} name
 *  @param {Set<string>} [seen] */
function isAdded(defs, name, seen = new Set()) {
  if (seen.has(name)) return true;
  seen.add(name);
  return (defs.get(name) ?? []).every((e) => !NOT_A_SUM.test(e)
    && (e.match(/[a-z_]\w*/g) ?? []).every((ref) => isAdded(defs, ref, seen)));
}

/** Which columns may be added down these rows. Yes only where the column is an
 *  amount AND nothing suggests one row already counts another; in doubt the
 *  total is left for the query to return.
 *  @param {any[]} rows @param {{ key: string, values: number[] }[]} cols
 *  @param {string} sql '' for a table in an earlier answer
 *  @param {(key: string) => boolean} [money] columns known to be money
 *  @returns {Set<string>} */
function additive(rows, cols, sql, money = () => false) {
  const { text } = denoise(sql);
  // A result as long as the cap is a first page: its sum is a sum of nothing.
  if (rows.length < 2 || rows.length >= QUERY_ROW_CAP || MAY_OVERLAP.test(text)) return new Set();
  const defs = definitions(text);
  const everything = !text.trim() || [...defs.keys()].some((k) => /(?:^|\.)\*$/.test(k));
  const labels = labelsOf(rows, cols);
  // A row with no name of its own, or one that calls itself a total.
  if (labels.some((k) => rows.some((r) => r[k] == null || r[k] === '' || A_TOTAL.test(String(r[k]))))) return new Set();
  const seen = new Set(rows.map((r) => JSON.stringify(labels.map((k) => r[k]))));
  if (labels.length && seen.size < rows.length) return new Set();
  const byDay = labels.length === 1 && rows.every((r) => /^\d{4}-\d{2}-\d{2}/.test(String(r[labels[0]])));
  return new Set(cols.filter(({ key, values }) => {
    const name = key.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    if (!(everything || defs.has(key.toLowerCase())) || !isAdded(defs, key.toLowerCase())) return false;
    if (NOT_ADDED.test(name) || !(ADDED.test(name) || money(key) || (byDay && ADDED_BY_DAY.test(name)))) return false;
    // The same figure on every row, or on every row of a group, is that
    // group's total written out again.
    if (values[0] !== 0 && values.every((v) => v === values[0])) return false;
    const total = sum(values);
    if (rows.length > 2 && values.some((v) => v !== 0 && close(v, total - v))) return false;
    return !labels.some((k) => {
      const groups = new Map();
      rows.forEach((r, i) => groups.set(String(r[k]), [...(groups.get(String(r[k])) ?? []), values[i]]));
      const repeats = [...groups.values()].filter((g) => g.length > 1);
      return repeats.some((g) => g[0] !== 0) && repeats.every((g) => g.every((v) => v === g[0]));
    });
  }).map((c) => c.key));
}

/** The sum of each column that can be added, or null where there is none or the
 *  rows are only part of the result.
 *  @param {string} sql @param {unknown} rows
 *  @returns {Record<string, number> | null} */
export function columnTotals(sql, rows) {
  if (!Array.isArray(rows) || rows.length < 2 || !rows.every(isRow)) return null;
  // JSON numbers only: text made of digits is a code, not a quantity.
  const cols = numericColumns(rows, (v) => (typeof v === 'number' ? v : null));
  const adds = additive(rows, cols, sql);
  const out = Object.fromEntries(cols.filter((c) => adds.has(c.key)).map((c) => [c.key, Math.round(sum(c.values) * 100) / 100]));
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

// $1,234.50, 1,234, $12.3k, $1.2M, and a bare 1234 where it counts something.
const STATED = /(?<![\w.,-])(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(k|K|M|million|thousand|B|billion)\b)?(?![\w%]|,\d|\.\d)/g;
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };
const COUNTED = '(?:units?|orders?|pieces|items|sales|sold|customers|sessions|visits|visitors|clicks|impressions|conversions|registrations|sign-?ups|leads|refunds|returns|transactions|shipped|received|ordered|on hand|in stock)';
const COUNTED_NEXT = new RegExp(`^[*\\s]{0,4}(?:\\w+ )?${COUNTED}\\b`, 'i');
const COUNTED_NEAR = new RegExp(`\\b${COUNTED}\\b`, 'i');
const A_NAME = /(?:#|\b(?:PO|SKU|order|invoice|bill|id|no|number|ref|style|item))[\s#:.]*$/i;
/** Whether digits with no comma or sign state a quantity. An id read off a
 *  result is found there by its digits, so only years and names need leaving out.
 *  @param {string} prose @param {number} at @param {string} digits */
function countsSomething(prose, at, digits) {
  const before = prose.slice(Math.max(0, at - 60), at).split(/[.;!?\n](?=\s|$)/).pop();
  const after = prose.slice(at + digits.length, at + digits.length + 40).split(/[.;!?\n](?=\s|$)/)[0];
  if (A_NAME.test(before.replace(/\*/g, ''))) return false;
  if (/^(?:19|20)\d\d$/.test(digits)) return COUNTED_NEXT.test(after) && !/\b(?:in|since|during|for|of|from|to|by|vs|than|[A-Z][a-z]{2,8}\.?|\d{1,2},?)\s+$/.test(before);
  const line = prose.slice(prose.lastIndexOf('\n', at) + 1, at);
  return /^\s*\|/.test(line) || COUNTED_NEAR.test(before) || COUNTED_NEAR.test(after);
}
const A_LIMIT = /\b(?:over|under|above|below|(?:more|less|fewer) than|at least|at most|up to|between)\s+(?:about\s+)?$/i;

/** The large figures an answer states, each with how far off a match may be.
 *  @param {string} text @returns {{ said: string, value: number, slack: number }[]} */
export function statedFigures(text) {
  const prose = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  return [...prose.matchAll(STATED)].flatMap((m) => {
    const [said, dollar, whole, part = '', unit] = m;
    if (!dollar && !unit && !whole.includes(',') && !(whole.length > 3 && countsSomething(prose, m.index, whole))) return [];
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
    const raw = line.trim().replace(/^\||\|$/g, '').split('|');
    const cells = raw.map((c) => c.replace(/[*$+,]/g, '').trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (!now) { now = { names: cells.map((c, i) => `${c.replace(/\W+/g, '_') || 'c'}_${i}`), rows: [], money: new Set() }; tables.push(now); continue; }
    now.rows.push(Object.fromEntries(cells.map((c, i) => [now.names[i] || `c${i}`, c])));
    raw.forEach((c, i) => { if (/\$/.test(c)) now.money.add(now.names[i] || `c${i}`); });
  }
  return tables.filter((t) => t.rows.length);
}

/** Every value the answer could fairly have taken from this.
 *  @param {{ results?: { sql?: string, rows: unknown }[], texts?: string[] }} o results
 *    are rows as returned and what was asked; texts are whatever else the model was shown, figures and all */
function knownValues({ results = [], texts = [] }) {
  const known = [];
  const add = (v) => { if (Number.isFinite(v)) known.push(Math.abs(v)); };
  const totals = []; const pools = new Map();
  for (const t of texts) for (const m of String(t).matchAll(/\d[\d,]*(?:\.\d+)?/g)) add(Number(m[0].replace(/,/g, '')));
  const tables = [...results, ...texts.flatMap(tablesIn).map((t) => ({ sql: '', ...t }))];
  for (const { sql = '', rows: raw, money } of tables) {
    const rows = Array.isArray(raw) ? raw.filter(isRow) : isRow(raw) ? [raw] : [];
    const cols = numericColumns(rows, num);
    const labels = labelsOf(rows, cols);
    const adds = additive(rows, cols, sql, (k) => Boolean(money?.has(k)));
    for (const { key, values } of cols) {
      const total = sum(values);
      values.forEach(add); if (rows.length < QUERY_ROW_CAP) { add(total / rows.length); add(rows.length); }
      const pool = pools.get(key) ?? { adds: true, values: [] };
      pools.set(key, pool);
      if (rows.length <= SHORT) pool.values.push(...values);
      // Sums only of what adds; a difference between two rows is always fair.
      if (!adds.has(key)) { if (rows.length > 1) pool.adds = false; continue; }
      const headline = [total];
      add(total);
      let head = 0;
      for (const v of values) { head += v; add(head); add(total - head); add(total - v); }
      for (const label of labels) {
        const groups = new Map();
        rows.forEach((r, i) => groups.set(String(r[label]), (groups.get(String(r[label])) ?? 0) + values[i]));
        if (groups.size < rows.length && groups.size <= SHORT) for (const g of groups.values()) { add(g); headline.push(g); }
      }
      if (rows.length <= SHORT) {
        for (let i = 0; i < values.length; i += 1) for (let j = i, s = 0; j < values.length; j += 1) { s += values[j]; add(s); }
      }
      totals.push(total);
      pool.values.push(...headline);
    }
    // Net of a refund, a price less its cost: two columns of one row.
    if (rows.length <= 200 && cols.length <= 12) for (let i = 0; i < cols.length; i += 1) for (let j = i + 1; j < cols.length; j += 1) {
      rows.forEach((_, r) => { add(cols[i].values[r] - cols[j].values[r]); if (ADDED.test(cols[i].key) && ADDED.test(cols[j].key)) add(cols[i].values[r] + cols[j].values[r]); });
    }
  }
  for (const { adds, values } of [{ adds: true, values: totals }, ...pools.values()]) {
    const some = values.slice(0, 120);
    for (let i = 0; i < some.length; i += 1) for (let j = i + 1; j < some.length; j += 1) { add(some[i] - some[j]); if (adds) add(some[i] + some[j]); }
  }
  return known.sort((a, b) => a - b);
}

/** The large figures an answer states that nothing it was given supports.
 *  @param {string} text @param {{ results?: { sql?: string, rows: unknown }[], texts?: string[] }} given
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

// "$1,594", "28", "2.4x", "-$1.2M", "16%", with what kind of number it is.
const QTY = '(-?\\$?\\s?\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?\\s?(?:%|x\\b|(?:k|K|M|million|thousand|B|billion)\\b)?)';
const FELL = 'fell|falls?|falling|dropp?(?:ed|ing|s)?|declin(?:ed?|es|ing)|decreas(?:ed?|es|ing)|slipp?(?:ed|ing|s)?|down|shr[aiu]nk|collapsed|plunged|sank|tumbled|eased';
const ROSE = 'rose|rises?|rising|risen|grew|grows?|growing|increas(?:ed?|es|ing)|climb(?:ed|s|ing)?|jump(?:ed|s|ing)?|up|gain(?:ed|s)?|surged|soared|doubled|tripled';
const BETWEEN = new RegExp(`\\bfrom ${QTY}([^.;!?\\d\\n]{0,40}?) to ${QTY}(?!\\d|[.,]\\d|\\s?(?:of\\s)?(?:st|nd|rd|th|am|pm|[-–]|(?:${MONTHS.join('|')})))`, 'gi');
const LAST_WAY = new RegExp(`.*\\b(?:(${FELL})|(${ROSE}))\\b`, 'is');
/** As far from its verb as a pair of figures is still that verb's. */
const NEAR_VERB = /^[^\u2013\u2014;:()\d$]{0,60}(?:\d[\d.,]*%,?\s*)?$/;
/** A verb with no direction, or a turn to something else, ends the last one. */
const NO_WAY = /\b(?:went|goes|going|moved?|rang\w+|chang\w+|swung|shift\w*|ran|was|were|is|are|while|but|whereas|though|although|against|rank\w*|position|place|than|not)\b|n['’]t\b/i;
/** @param {string} raw @returns {{ value: number, kind: string } | null} */
function quantity(raw) {
  const m = /^(-?)(\$?)\s?([\d,]+(?:\.\d+)?)\s?(\D*)$/.exec(raw.trim());
  if (!m) return null;
  const unit = m[4].trim().toLowerCase();
  if (!m[2] && !unit && /^(?:19|20)\d\d$/.test(m[3])) return null;
  return { value: Number(m[3].replace(/,/g, '')) * (SCALE[unit] ?? 1) * (m[1] ? -1 : 1), kind: m[2] || (unit in SCALE ? '' : unit) };
}

/** Changes an answer says went one way whose own two figures go the other.
 *  Needs nothing but the sentence, so there is nothing to be unsure of; a
 *  sentence it cannot read is left alone.
 *  @param {string} text @returns {string[]} */
export function wrongDirections(text) {
  const out = new Set();
  const check = (fell, a, b, said) => {
    const from = quantity(a); const to = quantity(b);
    if (!from || !to || from.kind !== to.kind || from.value === to.value || (to.value < from.value) === fell) return;
    out.add(`"${said.replace(/\s+/g, ' ').trim()}" is a ${fell ? 'rise' : 'fall'}, not a ${fell ? 'fall' : 'rise'}`);
  };
  for (const line of String(text || '').replace(/\*/g, '').split(/\n|(?<=[.!?;])\s/)) {
    let way = null; let at = 0;
    for (const m of line.matchAll(BETWEEN)) {
      const lead = line.slice(at, m.index);
      const w = LAST_WAY.exec(lead);
      if (w) way = !NEAR_VERB.test(lead.slice(w[0].length)) || NO_WAY.test(lead.slice(w[0].length)) || /\b(?:rank\w*|position|place|not|never)\b|n['’]t\b/i.test(lead) ? null : Boolean(w[1]);
      // "fell from 28 to 22, and value from 5 to 3": the verb carries over a
      // plain "and", and over nothing else.
      else if (!/^[^,]{0,30},?\s*(?:and\s)?[^,\d]{0,40}$/.test(lead) || NO_WAY.test(lead)) way = null;
      if (way !== null) check(way, m[1], m[3], `${way ? 'fell' : 'rose'} ${m[0]}`);
      at = m.index + m[0].length;
    }
  }
  return [...out];
}

/** What to tell the model that wrote it. The draft itself is not shown again,
 *  so there is nothing for it to take back in front of the person.
 *  @param {string[]} figures @param {string[]} days */
export const redoNote = (figures, days) => `Your answer was not sent. ${[
  ...(figures.length ? [`${figures.slice(0, 8).join(', ')}: not in any result here, nor a plain sum or difference of one.`] : []),
  ...days.slice(0, 8).map((d) => `${d}.`),
].join(' ')} Write the whole answer again. Take each figure from a result or its column_totals, and where a figure needs working out any other way, run a query that returns it. The person has seen nothing yet, so say nothing about this note, a check or an earlier draft.`;

/** The line under an answer that could not be written again.
 *  @param {string[]} figures @param {string[]} days */
export const unconfirmedNote = (figures, days = []) => (figures.length || days.length ? `\n\n**Not confirmed:** ${[
  ...(figures.length ? [`${figures.slice(0, 8).join(', ')} could not be matched to the data. Check before using.`] : []),
  ...days.slice(0, 8).map((d) => `${d}.`),
].join(' ')}` : '');
