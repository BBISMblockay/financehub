// Three things Ask SILO can answer from its OWN records, with no model call:
//
//   1. "did it go?" / "I don't see it" / "try again" -- the state of the last
//      card this person raised is a row in silo_action_requests, not something
//      to reason about. Sent to the model it cost three rounds over a
//      97,000-token prompt (2026-12-07) and came back as "check the board
//      directly", because the model only holds a snapshot from the start of
//      the request.
//   2. a request that names a connected app SILO already knows needs signing
//      in. The model was called anyway, the tool failed, and the answer was a
//      paragraph telling the person to find whoever manages connections.
//   3. what state a finished answer ended in, so "it keeps blocking me" is a
//      number per workspace rather than an impression.
//
// Like action-intent-lib.mjs these are MATCHERS, not classifiers: closed lists,
// anchored to the whole message, and they answer only when there is nothing to
// judge. Everything else falls through to the ordinary answer, which is what
// happens today. No vendor and no company is named anywhere in this file.

// ---- 1. a question about the last card ------------------------------------

// The whole message, and nothing else. Each alternative is something a person
// types when they are looking for the result of what they just approved.
const ASK_STATUS = /^(?:so\s+|ok(?:ay)?\s+|and\s+|hey\s+|um\s+)?(?:did (?:it|that|this) (?:go|send|work|post|save|happen)(?: through| out)?|did (?:it|that|this) get (?:sent|created|posted|made|done)|(?:was|is) (?:it|that) (?:sent|done|created|posted)|has (?:it|that) (?:gone|sent|been sent|been created)(?: yet| through| out)?|i (?:do not|don'?t|cant|can'?t|cannot) see (?:it|that|anything|(?:the |a |my |any )?(?:card|button))|(?:where|wheres|where'?s|where is|where did) (?:it|that|the card|my card|the button)(?: go| gone)?|(?:there is|there'?s) no (?:card|button)|what happened(?: to (?:it|that|the card))?|nothing happened|it did ?n[o']?t (?:go|send|work)(?: through)?|still (?:waiting|nothing)|any update|status)(?:\s+yet)?\s*[?.!]*$/i;

// Asking for the same thing again, in as many words. Only ever re-raises a
// CARD -- a proposal a person still has to press -- so a false positive costs
// one "Not now".
const ASK_RETRY = /^(?:ok(?:ay)?\s+|please\s+|can you\s+|just\s+)?(?:try (?:it |that )?(?:again|now)|how about now|what about now|now try|retry(?: it| that)?|re-?send(?: it| that)?|do (?:it|that) again|send (?:it|that) again|one more time|again)(?:\s+please|\s+now)?\s*[?.!]*$/i;

export const STATUS_ASK_PATTERNS = { ASK_STATUS, ASK_RETRY };

export function matchStatusAsk(message) {
  const text = String(message || '').trim();
  // A one-line question. Anything longer has something else in it.
  if (!text || text.length > 60) return null;
  if (ASK_RETRY.test(text)) return { ask: 'retry' };
  if (ASK_STATUS.test(text)) return { ask: 'status' };
  return null;
}

// How long ago a card may have been raised and still be "it". Past this the
// question is about something else, and the ordinary answer takes it.
export const STATUS_WINDOW_MS = 2 * 60 * 60 * 1000;

const clock = (iso, timeZone) => {
  // No zone, no time: a clock time in the server's zone reads as the person's
  // own and is wrong by hours.
  if (!timeZone) return '';
  const at = new Date(iso || '');
  if (Number.isNaN(at.getTime())) return '';
  try {
    return at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
  } catch {
    return '';   // not a zone this runtime knows
  }
};

/** A run's stored error as one plain sentence. The stored text is the
 *  runner's own and already written for a person; this only makes sure it
 *  ends like a sentence and is not a wall. */
export function plainReason(error) {
  const text = String(error || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const short = text.length > 240 ? `${text.slice(0, 237).trimEnd()}...` : text;
  const sentence = short.charAt(0).toUpperCase() + short.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/**
 * What to say about the last card, from its row and its newest run. Pure, so
 * every state has a test: this is the answer a person gets instead of a model
 * guessing, and each sentence must be true of the row it was built from.
 *
 * Returns { answer, show, retry }:
 *   show  -- paint the card again (it is still waiting to be pressed)
 *   retry -- offer Try again (it ended without doing anything and its
 *            arguments are on the row)
 */
export function describeAction(row, run, { now = new Date(), timeZone = null, canRetry = false } = {}) {
  const what = String(row?.title || 'That').trim() || 'That';
  const status = String(row?.status || '');
  const expired = status === 'expired'
    || (status === 'proposed' && row?.expires_at && new Date(row.expires_at).getTime() <= now.getTime());
  const reason = plainReason(run?.error || row?.error);
  const when = clock(run?.finished_at || row?.settled_at || row?.updated_at, timeZone);
  const at = when ? ` at ${when}` : '';

  if (expired) {
    return {
      answer: `Nothing happened. "${what}" was never pressed and its card timed out.`,
      show: false,
      retry: canRetry,
    };
  }
  if (status === 'proposed') {
    return {
      answer: `Not yet. "${what}" is waiting on the card below, and nothing happens until you press it.`,
      show: true,
      retry: false,
    };
  }
  if (status === 'approved' || status === 'running') {
    return { answer: `"${what}" was approved and is still running. SILO will show the result on its card.`, show: false, retry: false };
  }
  if (status === 'done') {
    const link = typeof run?.evidence === 'string' && /^https?:\/\//i.test(run.evidence) ? ` ${run.evidence}` : '';
    return { answer: `Yes. "${what}" went through${at}.${link}`, show: false, retry: false };
  }
  if (status === 'partial') {
    return { answer: `Partly. "${what}" changed some of its records${at} and not others. The action history lists which.`, show: false, retry: false };
  }
  if (status === 'cancelled') {
    return { answer: `No. "${what}" was cancelled before it ran, so nothing changed.`, show: false, retry: canRetry };
  }
  if (status === 'unknown') {
    return {
      answer: `SILO cannot tell. "${what}" was sent${at} and the answer never came back${reason ? `: ${reason}` : '.'} Check the app before trying again, so it does not go twice.`,
      show: false,
      retry: false,
    };
  }
  if (status === 'failed') {
    return {
      answer: `No. "${what}" did not go through${at}${reason ? `: ${reason}` : '.'}`,
      show: false,
      retry: canRetry,
    };
  }
  return null;
}

/** Only a card whose whole ask is on its own row can be raised again without
 *  asking anybody anything: a call to a connected app's tool, which stores the
 *  tool and every argument. The others are rebuilt from a SILO record that may
 *  have moved since, and have their own ways back. */
export function canRetryAction(row, { now = new Date() } = {}) {
  const detail = row?.detail && typeof row.detail === 'object' ? row.detail : null;
  const wholeAsk = row?.capability === 'call_connected_tool'
    && detail?.kind === 'tool_call'
    && typeof detail.tool === 'string' && detail.tool.length > 0
    && !!detail.arguments && typeof detail.arguments === 'object';
  if (!wholeAsk) return false;
  const status = String(row?.status || '');
  if (['failed', 'expired', 'cancelled'].includes(status)) return true;
  // A card nobody pressed, past its deadline, that nothing has swept yet.
  return status === 'proposed' && !!row?.expires_at
    && new Date(row.expires_at).getTime() <= now.getTime();
}

/** The card as the page paints it, rebuilt from the row. Only for the kinds
 *  whose card is fully described by the row; null otherwise, and the answer is
 *  then words alone. */
export function cardFromRow(row, connectionLabel) {
  if (!row?.id) return null;
  const detail = row.detail && typeof row.detail === 'object' ? row.detail : {};
  if (row.capability === 'call_connected_tool' && detail.kind === 'tool_call') {
    return {
      id: row.id,
      capability: row.capability,
      title: String(row.title || '').slice(0, 200),
      tool: detail.tool,
      via: connectionLabel || 'the connected app',
      kind: 'tool_call',
      arguments: detail.arguments && typeof detail.arguments === 'object' ? detail.arguments : {},
      expires_at: row.expires_at ?? null,
    };
  }
  if (row.capability === 'send_po_email') {
    return {
      id: row.id,
      capability: row.capability,
      title: String(row.title || '').slice(0, 200),
      po_name: detail.po_name ?? null,
      to: detail.to ?? null,
      cc: Array.isArray(detail.cc) ? detail.cc : [],
      subject: detail.subject ?? null,
      via: detail.connection_label || connectionLabel || null,
      expires_at: row.expires_at ?? null,
    };
  }
  return null;
}

// ---- 2. a request that names an app which needs signing in ----------------

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Managing the connection itself is not a request to use it.
const ABOUT_THE_CONNECTION = /\b(remove|delete|disconnect|unlink|revoke|uninstall)\b/i;

// What Today adds under the person's own words (what is on the screen, the open
// board, or the open list). It can name anything and run past the length limit.
const SCREEN_CONTEXT = /\n\n(?:What the person sees on SILO's Today page|The person has the dashboard "|About:)/;

// Asking for the sign-in itself ("pull up the Gmail connector to reconnect"),
// with nothing else to do once it is back: one of these words, and nothing
// left when the app's name and the words around such an ask are taken away.
const SIGN_IN_ASK = /\b(?:re-?connect(?:ing|ed)?|connect(?:ing|ed|ion|ions|or|ors)?|sign(?:ing)?[ -]?in|log(?:ging)?[ -]?in|login|re-?auth\w*|authenticat\w*|authori[sz]e|re-?link)\b/gi;
const SIGN_IN_FILLER = /\b(?:please|pls|can|could|would|will|you|u|i|we|me|us|my|our|the|a|an|to|for|of|with|and|it|this|that|its|is|are|let|lets|want|need|needs|have|help|how|do|does|pull|bring|show|open|give|get|up|back|again|on|in|into|account|app|tool|integration|option|button|link|page|screen|so|now|just|go|ahead|silo|fix|refresh|renew|expired)\b/gi;
function onlyTheSignIn(text, label) {
  const rest = text.toLowerCase().replace(new RegExp(escapeRegExp(label.toLowerCase()), 'g'), ' ').replace(/['’]/g, '');
  const without = rest.replace(SIGN_IN_ASK, ' ');
  return without !== rest && !/[a-z0-9]/.test(without.replace(SIGN_IN_FILLER, ' '));
}

/**
 * The ONE connection this message names that SILO already knows cannot be
 * used until its owner signs in again. Null when the message names none, or
 * more than one, or one that works.
 *
 * `connections` are rows of silo_mcp_connections_v, which RLS has already cut
 * down to this person's own and the workspace's shared ones.
 *
 * A connection made on top of a native integration (`is_actions_only`) is
 * skipped: SILO's own synced data answers questions that name that app, and
 * holding "what were sales on <app> last week" behind a sign-in would be this
 * route blocking the very thing it exists to unblock. Asking for its sign-in
 * is the exception: that is what this route gives.
 *
 * `only` marks an ask that is the sign-in and nothing more, so the page has
 * nothing to ask again afterwards.
 */
export function matchSignInNeed(message, connections) {
  const text = String(message || '').split(SCREEN_CONTEXT, 1)[0];
  if (!text.trim() || text.length > 600) return null;
  if (ABOUT_THE_CONNECTION.test(text)) return null;
  const named = [];
  for (const row of Array.isArray(connections) ? connections : []) {
    const label = String(row?.label || '').trim();
    // A one- or two-letter label would match half the dictionary.
    if (label.length < 3 || row?.enabled === false) continue;
    if (row?.is_actions_only === true && !onlyTheSignIn(text, label)) continue;
    // The label as a whole word: not followed or preceded by a letter or digit.
    const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(label.toLowerCase())}($|[^a-z0-9])`, 'i');
    if (pattern.test(text.toLowerCase())) named.push(row);
  }
  // Two apps named is a request that needs both, and which to fix first is not
  // something to guess. The ordinary answer takes it.
  if (named.length !== 1) return null;
  const row = named[0];
  if (!(row.needs_reauth === true || row.has_token === false)) return null;
  const label = String(row.label).trim();
  return { connection_id: row.id, label, ...(onlyTheSignIn(text, label) ? { only: true } : {}) };
}

/** Whether an answer, or the connected app it could not read, says an app has
 *  to be signed in to again. */
export function speaksOfSignIn(...texts) {
  return texts.some((text) => SIGN_IN.test(String(text || '')));
}

/**
 * The sign-in an ANSWER ran into: a connection can lapse while it is being
 * read, or the answer can say so itself. The app whose read failed comes
 * first; otherwise the one lapsed app the answer names. `connections` are read
 * AFTER the answer, so a row that still works is never offered.
 */
export function matchLapsedInAnswer(answer, failedLabel, connections) {
  const rows = (Array.isArray(connections) ? connections : []).filter((row) =>
    row?.enabled !== false && String(row?.label || '').trim().length >= 3 && (row.needs_reauth === true || row.has_token === false));
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  let found = failedLabel ? rows.filter((row) => same(row.label, failedLabel)) : [];
  if (!found.length) {
    found = rows.filter((row) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(String(row.label).trim())}($|[^a-z0-9])`, 'i').test(String(answer || '')));
  }
  return found.length === 1 ? { connection_id: found[0].id, label: String(found[0].label).trim() } : null;
}

// ---- 3. what state an answer ended in --------------------------------------

// Wording that hands the work back to the person. Deliberately about the SHAPE
// of the sentence, not its subject: nothing here knows what was asked for.
const REFUSAL = /\b(?:i (?:can(?:'|’)?t|cannot|can not|am unable to|(?:'|’)?m unable to|am not able to|(?:'|’)?m not able to|do(?: not|n(?:'|’)?t) have (?:a way|access|the ability|any way|permission)|have no way)|i(?:'|’)?m unable to|there(?:'|’)?s no way for me|(?:that|this)(?: is not| isn(?:'|’)?t|(?:'|’)s not) something i(?: can|(?:'|’)m able to| am able to))\b/i;
const ASKS_FOR_ID = /\b(?:which|what(?:'|’)?s the|what is the|provide the|give me the|share the|need the)\b[^.?!]{0,40}\b(?:id|identifier)\b/i;
const GO_ELSEWHERE = /\b(?:ask (?:whoever|your admin|an admin|the admin|someone)|contact (?:your admin|an admin|support)|you(?:'|’)?ll (?:need|have) to (?:do (?:this|that|it) )?(?:yourself|manually|directly)|check (?:it |(?:the|your) [a-z. ]{1,30} )?directly|go to the [a-z ]{1,30} page)\b/i;
const SIGN_IN = /\b(?:sign(?:ing)? in again|re-?authenticat\w*|re-?connect(?:ed|ing)?\b|needs? (?:to be )?(?:re-?connected|signed in))/i;

/** An answer this short is read whole for refusal wording; a longer one only
 *  in its opening. */
export const WORDING_WHOLE_MAX = 400;
export const WORDING_LEAD = 240;

export const OUTCOME_STATES = ['answered', 'report', 'card', 'choice', 'fix', 'dead_end'];
export const DEAD_END_REASONS = ['needs_sign_in', 'tool_error', 'asked_for_id', 'go_elsewhere', 'cannot_do', 'refused_with_evidence'];

/**
 * One of six states for a finished answer, from what the request DID plus, for
 * the last one only, how the answer is worded.
 *
 * The order is the definition. A card, a choice or a fix is what it is
 * whatever the words around it say. After that, evidence wins: an answer that
 * ran a query or read a connected app and came back with something is an
 * answer, even if it also says there is something else it cannot do. Only an
 * answer with NOTHING behind it is tested for the wording of a dead end -- so
 * this can be wrong only by calling a thin answer "answered", never by filing
 * a ticket against an answer that had figures in it.
 */
export function classifyOutcome({
  answer = '',
  proposedActions = 0,
  choice = false,
  fix = false,
  successfulQueries = 0,
  reportsUsed = 0,
  connectedReads = { ok: 0, failed: 0 },
  lastToolFailure = null,
} = {}) {
  if (proposedActions > 0) return { state: 'card', reason: 'proposed' };
  if (choice) return { state: 'choice', reason: 'needs_pick' };
  if (fix) return { state: 'fix', reason: 'one_press' };
  const text = String(answer || '');
  const verdict = text.length <= WORDING_WHOLE_MAX ? text : text.slice(0, WORDING_LEAD);
  // EVIDENCE DOES NOT EXCUSE A REFUSAL THAT LEADS. Live 2026-12-18: "Here's the
  // data behind all four panels ... (I can't create the dashboard itself from
  // here, just the data)" was logged as a report, so the scoreboard never saw
  // the ask it turned away. Figures behind it, but the OPENING hands the work
  // back: that is a dead end. A limit mentioned further down stays an answer.
  // Only the FIRST sentence counts here: an evidenced answer that opens with
  // its figures and declines a side request later is still an answer.
  const opening = (text.slice(0, WORDING_LEAD).match(/^[\s\S]*?(?:[.!?](?=\s|$)|\n|$)/) || [''])[0];
  const ledByRefusal = GO_ELSEWHERE.test(opening) || REFUSAL.test(opening);
  if (reportsUsed > 0) return ledByRefusal ? { state: 'dead_end', reason: 'refused_with_evidence' } : { state: 'report', reason: 'silo_report' };
  if (successfulQueries > 0 || (connectedReads?.ok || 0) > 0) {
    return ledByRefusal ? { state: 'dead_end', reason: 'refused_with_evidence' } : { state: 'answered', reason: 'evidence' };
  }

  const failure = lastToolFailure && typeof lastToolFailure === 'object' ? lastToolFailure : null;
  const tool = failure?.tool ? { tool: String(failure.tool).slice(0, 120) } : {};
  const error = failure?.error ? { error: String(failure.error).slice(0, 500) } : {};
  if ((connectedReads?.failed || 0) > 0) {
    const signIn = SIGN_IN.test(String(failure?.error || '')) || SIGN_IN.test(text);
    return { state: 'dead_end', reason: signIn ? 'needs_sign_in' : 'tool_error', ...tool, ...error };
  }
  if (ASKS_FOR_ID.test(text)) return { state: 'dead_end', reason: 'asked_for_id' };
  // A REFUSAL IS WHAT THE ANSWER IS, NOT A PHRASE SOMEWHERE IN IT. The first
  // real answer after this shipped (2026-12-08 05:41) was a full list of what
  // SILO can do in two connected apps; six paragraphs down it said "I can't
  // just do stuff in either system proactively", and that one clause filed it
  // as a dead end and printed "Reported to SILO." under a good answer. So the
  // wording is read only where an answer says what it is: the whole of a
  // short one, or the opening of a long one.
  if (GO_ELSEWHERE.test(verdict)) return { state: 'dead_end', reason: 'go_elsewhere' };
  if (REFUSAL.test(verdict)) return { state: 'dead_end', reason: 'cannot_do' };
  // Nothing was looked up and nothing was refused: a greeting, an explanation
  // of how SILO works, a definition. That is an answer.
  return { state: 'answered', reason: 'no_lookup' };
}

// ---- 4. look before asking or refusing --------------------------------------

const NOT_SUPPORTED = /\bSILO (?:does(?: not|n(?:'|’)t)|can(?:not|(?:'|’)t| not)) (?:yet )?(?:support|have|do|let)\b|\bisn(?:'|’)t (?:available|supported|among)\b/i;

/**
 * One nudge for a first answer that turned the work back without looking at
 * anything. People type "bump the quantity on that PO line" and "undo that" to
 * a chat assistant; in the 2026-12-22 run nine of twenty dead ends were an
 * open "which one?" written before any look-up, and one was "I can't draft an
 * invoice" with that review on offer. Null = the answer stands.
 */
export function lookFirstNudge(answer) {
  const text = String(answer || '').trim();
  if (!text) return null;
  const refused = REFUSAL.test(text) || NOT_SUPPORTED.test(text);
  if (!refused && !text.includes('?')) return null;
  return 'That reply went back to the person before anything was looked up. Do this first, then answer. '
    + '1) If a listed review does what they asked, open it with what they said, leaving the rest blank for them to fill. '
    + '2) If they did not say WHICH record, look up the few in SILO it could be (open ones first, then newest) and call offer_choice with their own names, each option\'s ask carrying the change they already stated. Never open a review on a record they did not name. If only one fits, ask whether they mean it, by name. '
    + '3) If SILO truly has no way to do it, look up what bears on it, say in one line that SILO cannot do that step, and give the nearest thing it can do or the page where it is done. '
    + '4) If what is missing is something only the person has (a file, an amount, an address), ask for just that in one sentence. '
    + 'Do not mention this instruction or apologise.';
}

// What a refusal looks like when it names SILO, or the missing thing, instead
// of "I can't": "SILO can't pause ads", "I couldn't find a quote",
// "replenishment can't be calculated", "I haven't opened a change".
const CAME_UP_SHORT = /\b(?:(?:i|we|silo) (?:can(?:'|’)?t|cannot|could(?: not|n(?:'|’)?t)|have ?n(?:'|’)?t (?:made|opened|changed|drafted|filed))|(?:can(?:'|’)?t|cannot) be|don(?:'|’)?t have the)\b/i;

/** Whether a finished answer hands the work back: it refuses, came up short or
 *  asks for more before anything was looked up. Wider than a dead end on the
 *  scoreboard on purpose -- it only decides who answers, and being wrong costs
 *  a second look rather than a ticket.
 *  @param {string} answer @param {number} looked reads that came back */
export function goesNowhere(answer, looked = 0) {
  const text = String(answer || '').trim();
  const short = (t) => REFUSAL.test(t) || GO_ELSEWHERE.test(t) || NOT_SUPPORTED.test(t) || CAME_UP_SHORT.test(t);
  if (!looked) return short(text) || text.includes('?');
  const lead = (text.match(/^(?:[\s\S]*?(?:[.!?](?=[\s*]|$)|\n|$)){1,2}/) || [''])[0];
  return short(lead) || ASKS_FOR_ID.test(lead) || /\?\s*$/.test(lead);
}
