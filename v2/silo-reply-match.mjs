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

const ABOUT_WHOM = /\b(?:us(?:e|ing)|contacts?|recipient|consignee|attn|attention|send|ship to|label|address|e?mail|call|phone|reach|write|ask|tell|cc|copy|forward|via|person|approver|owner|below|following|details?)\b/i;
/** The words without the sender's own name and address after them (the search
 *  hands a message over as one line, so a signature runs straight on). Only when
 *  nothing but contact details follows and the words before it are finished. */
export function withoutSignature(words, sender, called = '') {
  const own = address(sender), spelt = String(sender).split('@')[0].split(/[._-]+/).filter(Boolean);
  for (const m of words.matchAll(/[^\s<>()"',;]+@[^\s<>()"',;]+/g)) {
    if (address(m[0].replace(/[.:]+$/, '')) !== own) continue;
    const after = words.slice(m.index + m[0].length).replace(/[^\s<>()"',;]+@[^\s<>()"',;]+|(?:https?:\/\/|www\.)\S+|\+?\(?\d[\d\s().-]{6,}\d/gi, ' ').replace(/\b(?:cell|mobile|phone|office|direct|tel|fax|ext|e?mail|[cdfmoptw])\b/gi, ' ');
    if (/[\p{L}\p{N}]/u.test(after)) continue;
    const before = words.slice(0, m.index).replace(/(?:\be?mail:?|[<|\s·-])*$/i, '');
    for (const name of [String(called).trim().split(/\s+/).filter(Boolean), spelt.length > 1 ? spelt : []]) {
      if (!name.length) continue;
      const at = before.search(new RegExp('(?:^|\\s)' + name.map(safe).join('\\s+') + '$', 'i'));
      if (at < 1) continue;
      const told = before.slice(0, at).trim(), said = told.replace(/(?:^|\s)(?:best|thanks|thank you|many thanks|regards|(?:kind|best|warm) regards|sincerely|cheers)[,.!]*$/i, '').trim();
      if (!said) continue;
      // A name with an address can be what they are telling you ("use Mia Stone
      // mia@..."). It is a signature only after a sign-off, or after
      // words that end on a date and say nothing about whom to use or write to.
      const done = new RegExp(`\\b(?:${MONTHS})[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?[.!]?$|\\b\\d{4}-\\d\\d-\\d\\d[.!]?$`, 'i').test(said);
      if (said !== told || (done && !ABOUT_WHOM.test(said.split(/(?<=[.!?])\s+/).pop()))) return said;
    }
  }
  return words;
}

/** The newest answer among what the mailbox gave back, or null. */
export function matchReply(threads, w, others = []) {
  const from = new Set((w.from || []).map(address)), since = Date.parse(w.since);
  let best = null;
  for (const t of threads || []) for (const m of t.messages || []) {
    const sender = (String(m.sender || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/) || [''])[0], at = Date.parse(m.date);
    const said = String(m.subject || '') + '\n' + String(m.snippet || '');
    if (!from.has(address(sender)) || !(at > since) || !(w.names || []).some((n) => names(said, n))) continue;
    if (!best || at > best.at) best = { at, m, sender };
  }
  if (!best) return null;
  const words = decode(best.m.snippet).split(/\bOn .{5,80} wrote:|\bFrom: /)[0].trim(), url = String(best.m.viewUrl || '');
  // Another order named in the same words: the date could be that one's.
  const both = namesAnother(words, w.names || [], others);
  const called = ((best.m.addressDisplayNames || []).find((n) => n && address(n.emailAddress || '') === address(best.sender)) || {}).displayName || (String(best.m.sender).match(/^\s*"?([^"<>@]+?)"?\s*</) || [])[1];
  const said = withoutSignature(words, best.sender, called);
  return { id: String(best.m.id || best.m.messageId || '') || `${best.m.date} ${address(best.sender)}`, words: said.length > 160 ? said.slice(0, 157).trimEnd() + '…' : said, date: both ? null : arrivalIn(words, best.m.date), url: /^https:\/\/mail\.google\.com\//.test(url) ? url : '' };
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

/** What a row asks the mailbox: who was written to, by what name, and when.
 *  null when it has not all three. */
function askOf(r, replies) {
  const from = [...new Set(String(r[replies.to] || '').split(/[\s,;<>]+/).filter(plain))], name = String(r[replies.name] || '').trim(), since = String(r[replies.since] || '');
  if (!from.length || !name || !Number.isFinite(Date.parse(since))) return null;
  return { from, names: [name], since };
}
/** The same, in one string: an answer belongs to a row only while this holds. */
export function askedOf(r, replies) {
  const w = askOf(r, replies);
  return w && JSON.stringify([replies.connection, [...new Set(w.from.map(address))].sort(), w.names[0], Date.parse(w.since)]);
}
// A row known only by its place in the list is another row once the list moves.
const PLACE = /^#\d+$/;

/** The rows to look for, longest since the last look first, then the newest. */
export function repliesAsked(rows, replies) {
  return (rows || []).flatMap((r) => {
    const w = r && r._key != null && askOf(r, replies);
    if (!w) return [];
    const of = askedOf(r, replies);
    return [{ key: String(r._key), of, last: r._look && r._look.of === of ? Number(r._look.at) || 0 : 0, ...w }];
  }).sort((a, b) => a.last - b.last || Date.parse(b.since) - Date.parse(a.since));
}

/**
 * Look for the rows' answers. Searches only, through `read`; at most `most` a
 * look, and a row tried now (answered or not) goes behind the ones that were not.
 * @returns { found: Map(key -> reply | null), tried: Map(key -> what was asked),
 *   at, unread, waiting, why }  unread: could not be searched; waiting: next time
 */
export async function lookForReplies({ rows, replies, read, room = () => true, most = REPLIES_MOST, at = Date.now() }) {
  const all = repliesAsked(rows, replies), able = all.filter((w) => !PLACE.test(w.key)), queue = able.slice(0, most), known = [...new Set((rows || []).map((r) => String(r[replies.name] || '').trim()).filter(Boolean))];
  const found = new Map(), tried = new Map();
  let why = '';
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, queue.length) }, async () => {
    while (queue.length) {
      const w = queue.shift();
      if (!room()) continue;
      tried.set(w.key, w.of);
      try {
        const got = await read(REPLY_TOOL, replySearch(w));
        if (!got || got.ok === false) throw new Error((got && got.error) || 'no answer');
        const said = got.structured || JSON.parse(got.text || 'null');
        if (!said || typeof said !== 'object' || (said.threads !== undefined && !Array.isArray(said.threads))) throw new Error('not a search answer');
        found.set(w.key, matchReply(said.threads, w, known));
      } catch (e) { why = why || String((e && e.message) || e); }
    }
  }));
  // Not one search in the time there was is a look that failed, not a queue.
  const waiting = tried.size ? able.length - tried.size : 0;
  return { found, tried, at, unread: all.length - waiting - found.size, waiting, why };
}

/** What was found, laid in the grid's reply columns. What a person typed there
 *  stays; what SILO wrote follows the newest answer, or goes when there is none
 *  since the last email, or when the row now asks something else (sent again,
 *  not sent, another mailbox): with or without a look, an answer to another
 *  email is never left standing. Returns how many rows have a new answer. */
export function applyReplies(rows, replies, looked = null) {
  let fresh = 0;
  const { found = new Map(), tried = new Map(), at = 0, waiting = 0 } = looked || {};
  const out = (rows || []).map((r) => {
    const key = String(r._key), of = PLACE.test(key) ? null : askedOf(r, replies);
    const lay = (row, said) => {
      const next = { ...row, _ai: { ...row._ai } };
      let moved = false;
      for (const [n, v] of Object.entries(said)) {
        const was = row[n] ?? '', ai = row._ai && row._ai[n];
        if (was !== '' && (was === v || ai !== was)) continue;
        // Blank where SILO had written this very answer: somebody took it out.
        if (was === '' && (ai === undefined ? v === '' : ai === v)) continue;
        next[n] = v; moved = true;
        if (v === '') delete next._ai[n]; else next._ai[n] = v;
        if (n === replies.words && v !== '') fresh += 1;
      }
      if (!Object.keys(next._ai).length) delete next._ai;
      return moved ? next : row;
    };
    const said = (got) => ({ [replies.words]: got ? got.words : '', ...(replies.date ? { [replies.date]: (got && got.date) || '' } : {}), ...(replies.link ? { [replies.link]: (got && got.url) || '' } : {}) });
    let row = r;
    if (!of || (r._look && r._look.of) !== of) { const { _look, ...rest } = lay(row, said(null)); row = rest; }
    if (of && tried.get(key) === of) {
      if (found.has(key)) row = lay(row, said(found.get(key)));
      // The turn matters only where some had to wait: a look that reached
      // every row and found nothing new leaves them exactly as they were.
      // Which message it was goes with it: the same words can come twice.
      const id = (found.has(key) ? (found.get(key) || {}).id : (row._look || {}).id) || '';
      if (waiting || !row._look || row !== r || (row._look.id || '') !== id) row = { ...row, _look: { of, at, ...(id ? { id } : {}) } };
    }
    return row;
  });
  return { rows: out, fresh };
}

/** Two saves of one row, `theirs` stored and `mine` not yet: the reply cells and
 *  the turn come from whichever looked last, for what the stored row asks. What
 *  a person typed or took out since `base` goes over both. */
export function laterReplies(theirs, mine, base, replies) {
  const row = { ...theirs, _ai: { ...theirs._ai } }, of = askedOf(theirs, replies);
  const at = (r) => (of && r && r._look && r._look.of === of ? Number(r._look.at) || 0 : -1);
  const later = at(mine) > at(theirs), blank = (v) => (v ?? '') === '';
  // Its own mark says whether SILO holds a cell; a mark over a blank is a person's clearing.
  const held = (r, n) => { const ai = r && r._ai && r._ai[n]; return blank(r && r[n]) ? ai !== undefined : ai !== r[n]; };
  for (const n of [replies.words, replies.date, replies.link].filter(Boolean)) {
    // Blank with no mark, over what a person had typed: SILO never does that.
    const person = held(mine, n) || (blank(mine[n]) && !blank(base && base[n]) && held(base, n));
    if (person && (mine[n] ?? '') !== ((base && base[n]) ?? '')) { row[n] = mine[n] ?? ''; continue; }
    if (!later || held(theirs, n)) continue;
    row[n] = mine[n] ?? '';
    if (blank(mine[n]) || held(mine, n)) delete row._ai[n]; else row._ai[n] = mine[n];
  }
  if (later) row._look = mine._look;
  if (!Object.keys(row._ai).length) delete row._ai;
  return row;
}

/** What a look or a read left on a grid's rows, without what people typed: the
 *  same string means nobody read them again meanwhile. */
export function readState(rows, columns, replies) {
  const from = (columns || []).filter((c) => c.field).map((c) => c.name), to = [replies.words, replies.date, replies.link].filter(Boolean);
  return JSON.stringify((rows || []).filter((r) => r && !r._manual).map((r) => [String(r._key), from.map((n) => r[n] ?? ''), to.map((n) => (r._ai && r._ai[n]) ?? ''), r._look ? [r._look.of, r._look.at] : null]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/** What a look came to, in a few words; '' when it found nothing new. */
export function repliesWords({ fresh = 0, unread = 0, waiting = 0 } = {}, connection) {
  const n = (x) => `${x} ${x === 1 ? 'row' : 'rows'}`;
  return [fresh ? `${fresh} new ${fresh === 1 ? 'reply' : 'replies'}.` : '', unread ? `${connection} could not be searched for ${n(unread)}.` : '', waiting ? `${n(waiting)} searched next time.` : ''].filter(Boolean).join(' ');
}
