/* Has the vendor answered? (v2/board-work.mjs)
 *
 * Looks in the mailbox of the person reading the board, through their own
 * connection, and nobody else's: a search, never a change. An email counts
 * only when it came from an address SILO's went to, after it was sent, and
 * names the record. A date is taken from it only when it says one arrival
 * date and no other. Anything less is left as the person's words to read.
 */
const FRESH = 10 * 60 * 1000;   // a mailbox is not searched twice in this time
const MOST = 6;                 // emails looked for on one board, latest first
const kept = new Map();         // who|company|record|since -> { at, reply }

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

async function mailbox(o) {
  const r = await o.db.from('silo_mcp_connections_v').select('id,label,catalog_slug,is_mine,enabled,needs_reauth,is_actions_only,tool_allowlist').eq('company_entity_id', o.companyId);
  return ((r && !r.error && r.data) || []).find((c) => c.is_mine && c.enabled && !c.needs_reauth && !c.is_actions_only && c.catalog_slug === 'gmail' && (c.tool_allowlist || []).includes('search_threads')) || null;
}

/** waits: [{ id, since, from, names }] -> Map(id -> { words, date, url }). A
 *  mailbox that cannot be read is silence: the wait stays as it was. */
export async function findReplies(o, waits) {
  const out = new Map(), key = (w) => [o.userId, o.companyId, w.id, w.since].join('|');
  const some = waits.map((w) => ({ ...w, from: (w.from || []).filter((x) => /^[^\s()"]+@[^\s()"]+$/.test(x)) })).filter((w) => w.from.length && (w.names || []).length && Number.isFinite(Date.parse(w.since)))
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since)).slice(0, MOST);
  const ask = some.filter((w) => { const k = kept.get(key(w)); return !k || Date.now() - k.at > FRESH; });
  const box = ask.length ? await mailbox(o).catch(() => null) : null;
  let all = null;
  if (box) await Promise.all(ask.map(async (w) => {
    const quote = (s) => '"' + String(s).replace(/["\\]/g, ' ') + '"';
    const query = `from:(${w.from.join(' OR ')}) ${quote(w.names[0])} after:${Math.floor(Date.parse(w.since) / 1000)}`;
    // Kept before it is asked: the board is read again while this is out.
    const k = { at: Date.now(), reply: null, out: null }; kept.set(key(w), k);
    k.out = o.app({ connection: box.label, connection_id: box.id, tool: 'search_threads', arguments: { query, pageSize: 5 } })
      .then(async (read) => {
        const s = read.structured || JSON.parse(read.text || '{}');
        const reply = matchReply(s.threads, w, waits.flatMap((x) => x.names || []));
        // Every order this person can see, on this board or not. Not read: no date.
        if (reply && reply.date) { all ||= Promise.resolve(o.names()).catch(() => null); const known = await all; if (!known || namesAnother(reply.words, w.names, known)) reply.date = null; }
        k.reply = reply;
      })
      .catch(() => {});   // asked again when this one is no longer fresh
    await k.out;
  }));
  for (const w of some) { const k = kept.get(key(w)); if (k && k.out) await k.out; if (k && k.reply) out.set(w.id, k.reply); }
  return out;
}
