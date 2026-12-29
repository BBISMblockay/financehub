/* Has the vendor answered? (v2/board-work.mjs)
 *
 * Looks in the mailbox of the person reading the board, through their own
 * connection, and nobody else's: a search, never a change. An email counts
 * only when it came from an address SILO's went to, after it was sent, and
 * names the record. A date is taken from it only when it says one arrival
 * date and no other. Anything less is left as the person's words to read.
 */
import { names, namesAnother, arrivalIn, matchReply, replySearch } from './silo-reply-match.mjs';
export { names, namesAnother, arrivalIn, matchReply };

const FRESH = 10 * 60 * 1000;   // a mailbox is not searched twice in this time
const MOST = 6;                 // emails looked for on one board, latest first
const kept = new Map();         // who|company|record|since -> { at, reply }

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
    // Kept before it is asked: the board is read again while this is out.
    const k = { at: Date.now(), reply: null, out: null }; kept.set(key(w), k);
    k.out = o.app({ connection: box.label, connection_id: box.id, tool: 'search_threads', arguments: replySearch(w) })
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
