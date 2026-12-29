// Is this email an answer about this record? Pure, and shared by the board
// (v2/board-replies.mjs), a build on the canvas and a build's scheduled run
// (v2/silo-reply-match.mjs is a VERBATIM copy of the one in
// supabase/functions/_shared, pinned by scripts/tests/silo-reply-match.test.mjs).
//
// An email counts only when it came from an address the first one went to,
// after it was sent, and names the record. A date is taken from it only when
// it says one arrival date and no other. Anything less is left as the
// person's words to read.

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const pad = (n) => String(n).padStart(2, '0');
const real = (y, m, d) => { const s = `${y}-${pad(m)}-${pad(d)}`, x = new Date(s + 'T00:00:00Z'); return Number.isFinite(x.getTime()) && x.toISOString().slice(0, 10) === s ? s : null; };
const safe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** PO-7 is named by "PO-7," and not by "PO-70" or "PO-7-B". */
export const names = (text, name) => new RegExp('(^|[^\\w-])' + safe(name) + '(?![\\w]|-\\w)', 'i').test(text);

/** The one day an email says something arrives, or null. `sent` is its date. */
export function arrivalIn(text, sent) {
  const days = new Set(), day = String(sent).slice(0, 10), year = Number(day.slice(0, 4));
  for (const part of String(text).split(/(?<=[.!?;])\s+|\n+/)) {
    const found = [];
    const next = (m, d) => { const s = real(year, m, d); return s && s >= day ? s : real(year + 1, m, d); };
    for (const m of part.matchAll(/\b(\d{4})-(\d\d)-(\d\d)\b/g)) found.push(real(m[1], m[2], m[3]));
    for (const m of part.matchAll(new RegExp(`\\b(${MONTHS})[a-z]*\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (\\d{4})\\b)?`, 'gi'))) { const mo = MONTHS.split('|').indexOf(m[1].toLowerCase()) + 1; found.push(m[3] ? real(m[3], mo, m[2]) : next(mo, m[2])); }
    for (const m of part.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? (${MONTHS})[a-z]*\\b(?:,? (\\d{4})\\b)?`, 'gi'))) { const mo = MONTHS.split('|').indexOf(m[2].toLowerCase()) + 1; found.push(m[3] ? real(m[3], mo, m[1]) : next(mo, m[1])); }
    // 5/1 is May or January depending on who wrote it: not a date SILO knows.
    if (/\b\d{1,2}[/.]\d{1,2}\b/.test(part)) found.push(null);
    if (!found.length) continue;
    const arrives = /\b(arriv\w*|eta|deliver\w*|lands?|landing)\b/i.test(part), other = /\b(not|n't|instead|was|were|from|ship\w*|leav\w*|sail\w*|unless|if)\b/i.test(part);
    if (arrives) { if (other || found.length > 1) return null; days.add(found[0]); }
  }
  const [only] = days;
  return days.size === 1 && only && only >= day ? only : null;
}

/** Do these words name an order that is not this one? By a name SILO holds, or
 *  by its shape: "PO-70" beside PO-7, "order 341" beside PO-7. */
export function namesAnother(words, own, known = []) {
  let rest = words;
  for (const n of own) rest = rest.replace(new RegExp('(^|[^\\w-])' + safe(n) + '(?![\\w]|-\\w)', 'gi'), '$1 ');
  if (known.some((n) => !own.includes(n) && names(rest, n))) return true;
  if (own.some((n) => /\d/.test(n) && new RegExp('(^|[^\\w])' + safe(n).replace(/\d+/g, '\\d+') + '(?!\\w)', 'i').test(rest))) return true;
  const bare = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return [...rest.matchAll(/\b(?:p\.?o\.?s?|orders?)[\s#-]*(?:no\.?|number)?[\s#-]*([a-z-]*\d[\w-]*)/gi)].some((m) => !own.some((n) => bare(n) === bare(m[0]) || bare(n) === bare(m[1]) || bare(n) === 'po' + bare(m[1])));
}

/** One mailbox, written one way: Gmail ignores dots, and may hand the address back without them. */
const address = (s) => { const [who, at] = String(s).trim().toLowerCase().split('@'); return at === 'gmail.com' || at === 'googlemail.com' ? who.replace(/\./g, '') + '@gmail.com' : who + '@' + at; };

/** The newest answer among what the mailbox gave back, or null. */
export function matchReply(threads, w, others = []) {
  const from = new Set((w.from || []).map(address)), since = Date.parse(w.since);
  let best = null;
  for (const t of threads || []) for (const m of t.messages || []) {
    const sender = (String(m.sender || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/) || [''])[0], at = Date.parse(m.date);
    const said = String(m.subject || '') + '\n' + String(m.snippet || '');
    if (!from.has(address(sender)) || !(at > since) || !(w.names || []).some((n) => names(said, n))) continue;
    if (!best || at > best.at) best = { at, m };
  }
  if (!best) return null;
  const words = decode(best.m.snippet).split(/\bOn .{5,80} wrote:|\bFrom: /)[0].trim(), url = String(best.m.viewUrl || '');
  // Another order named in the same words: the date could be that one's.
  const both = namesAnother(words, w.names || [], others);
  return { words: words.length > 160 ? words.slice(0, 157).trimEnd() + '…' : words, date: both ? null : arrivalIn(words, best.m.date), url: /^https:\/\/mail\.google\.com\//.test(url) ? url : '' };
}
const decode = (s) => String(s || '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

export const REPLY_TOOL = 'search_threads';
export const REPLIES_MOST = 40;
const READS_AT_ONCE = 5;
const plain = (x) => /^[^\s()"]+@[^\s()"]+$/.test(x);

/** The search for one record's answer. `from` holds only plain addresses. */
export function replySearch(w) {
  const quote = (s) => '"' + String(s).replace(/["\\]/g, ' ') + '"';
  return { query: `from:(${w.from.join(' OR ')}) ${quote(w.names[0])} after:${Math.floor(Date.parse(w.since) / 1000)}`, pageSize: 5 };
}

/** Which of a grid's rows can be asked about: who was written to, by what name, and when. */
export function repliesAsked(rows, replies) {
  return (rows || []).filter((r) => r && r._key != null).map((r) => ({
    key: String(r._key), from: [...new Set(String(r[replies.to] || '').split(/[\s,;<>]+/).filter(plain))], names: [String(r[replies.name] || '').trim()].filter(Boolean), since: String(r[replies.since] || ''),
  })).filter((w) => w.from.length && w.names.length && Number.isFinite(Date.parse(w.since)))
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
}

/**
 * Look for each row's answer, newest first. Searches only, through `read`.
 * @returns { found: Map(key -> reply | null), unread, why } a row not reached is not in `found`
 */
export async function lookForReplies({ rows, replies, read, room = () => true, most = REPLIES_MOST }) {
  const all = repliesAsked(rows, replies), queue = all.slice(0, most), known = [...new Set((rows || []).map((r) => String(r[replies.name] || '').trim()).filter(Boolean))];
  const found = new Map();
  let why = '';
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, queue.length) }, async () => {
    while (queue.length) {
      const w = queue.shift();
      if (!room()) continue;
      try {
        const got = await read(REPLY_TOOL, replySearch(w));
        if (!got || got.ok === false) throw new Error((got && got.error) || 'no answer');
        const said = got.structured || JSON.parse(got.text || 'null');
        if (!said || typeof said !== 'object' || (said.threads !== undefined && !Array.isArray(said.threads))) throw new Error('not a search answer');
        found.set(w.key, matchReply(said.threads, w, known));
      } catch (e) { why = why || String((e && e.message) || e); }
    }
  }));
  return { found, unread: all.length - found.size, why };
}

/** What was found, laid in the grid's reply columns. What a person typed there
 *  stays; what SILO wrote follows the newest answer, or goes when there is none
 *  since the last email. Returns how many rows have an answer they had not. */
export function applyReplies(rows, replies, found) {
  let fresh = 0;
  const out = (rows || []).map((r) => {
    if (!found.has(String(r._key))) return r;
    const got = found.get(String(r._key)), said = { [replies.words]: got ? got.words : '', ...(replies.date ? { [replies.date]: (got && got.date) || '' } : {}), ...(replies.link ? { [replies.link]: (got && got.url) || '' } : {}) };
    let row = r;
    for (const [n, v] of Object.entries(said)) {
      const was = r[n] ?? '', ai = r._ai && r._ai[n];
      if (was === v || (was !== '' && ai !== was)) continue;
      if (row === r) row = { ...r, _ai: { ...r._ai } };
      row[n] = v;
      if (v === '') delete row._ai[n]; else row._ai[n] = v;
      if (n === replies.words && v !== '') fresh += 1;
    }
    if (row !== r && !Object.keys(row._ai).length) delete row._ai;
    return row;
  });
  return { rows: out, fresh };
}

/** What a look came to, in a few words; '' when it found nothing new. */
export function repliesWords({ fresh = 0, unread = 0 } = {}, connection) {
  return [fresh ? `${fresh} new ${fresh === 1 ? 'reply' : 'replies'}.` : '', unread ? `${connection} could not be searched for ${unread} ${unread === 1 ? 'row' : 'rows'}.` : ''].filter(Boolean).join(' ');
}
