// WHICH QUESTIONS THE SMALL MODEL ANSWERS, AND WHEN IT HANDS ONE OVER.
//
// Measured 2026-12-29 on the same past questions: the small model answers a
// look-up as well as the full one for about a tenth of the price, and is weak
// at everything else -- changes, builds, and saying what it could not find.
// So it only ever READS. A request that asks for anything more starts on the
// full model, and one that turns out to need more moves there mid-request,
// before any tool that writes has run, keeping what was already looked up.
//
// On per workspace (entities.meta.ask_silo_quick_model = 'on'). Off, nothing
// here changes a request.

import { goesNowhere } from './next-step-lib.mjs';

export const DEFAULT_QUICK_MODEL = 'claude-haiku-5-5';
/** What a scenario-bank ask sends as bank_model to be answered this way. */
export const BANK_QUICK = 'quick';

/** Whether a workspace, or a bank ask in one that allows the bank, has it on.
 *  A bank ask that names a model gets that model and nothing else.
 *  @param {unknown} asked the request's bank_model
 *  @param {unknown} meta the active workspace's entities.meta
 *  @param {boolean} bankOk whether that workspace allows the bank */
export function quickModelOn(asked, meta, bankOk) {
  if (bankOk && asked) return asked === BANK_QUICK;
  return Boolean(meta) && typeof meta === 'object'
    && /** @type {Record<string, unknown>} */ (meta).ask_silo_quick_model === 'on';
}

/** The reads the small model may run. Anything else it reaches for is a reason
 *  to hand over, so a tool added later is the full model's until named here. */
export const QUICK_READS = new Set(['run_sql', 'run_silo_report', 'describe_relations', 'find_relations']);

export const HAND_OVER_TOOL = Object.freeze({
  name: 'hand_over',
  description: 'Pass this request to the colleague who makes changes and works through hard cases. Call it alone, as soon as you see that the person wants something created, changed, sent, saved or built; that the answer needs a connected app, a file or the web; or that you would otherwise say you cannot do it, cannot find it, or need to ask which record they mean. The colleague sees everything you have looked up.',
  input_schema: { type: 'object', properties: {} },
});

/** The tools the small model is sent. The provider runs its own tools (a web
 *  search) before SILO sees the call, so those are never offered to it; the
 *  rest stay so that reaching for one hands over.
 *  @param {Array<Record<string, any>>} tools */
export const quickTools = (tools) => [...tools.filter((t) => t.input_schema), HAND_OVER_TOOL];

export const QUICK_RULE = `YOU ANSWER QUESTIONS FROM SILO'S DATA. You make no changes, open no reviews and build nothing: for any of those, or when you would end up saying you cannot help, call hand_over instead of replying.
- Answer the period that was asked. "Last year" is the whole previous calendar year, "last month" the whole previous month; a year-to-date or same-dates comparison is a different figure and is never the answer to it.
- Before you give a figure for a period, compare the first and last dates the data really has with the period. If the data starts late, stops early or has a gap inside it, say so with the date in the same sentence as the figure.
- Never add rows up yourself. column_totals beside a result has the sum of each column SILO knows can be added; for a column not in it, or any other sum, average, daily rate or multiple, have the query return it.
- Before you call a figure the highest, lowest, best or worst, compare it with every row you have and every other figure in your answer.
- Name weekdays only from the dates themselves: the same date falls on another weekday a year earlier. A week "ends yesterday" only if its last day is the yesterday given above.
- Never offer a reason for a change, or one for doubting it, that no result here shows. A note about another period or product line is not evidence for this one.
- If two figures in a result cannot both be right, say which one you would not rely on.
- Say nothing about how your earlier answers were made: the look-ups behind them are left out here only to save room. Never write that an earlier answer was wrong, unchecked or unsupported, and never add a correction to one. If what you find now shows that one was wrong, or the person doubts one or asks where a figure came from, call hand_over instead of replying. Keep any estimate or doubt an earlier answer stated.
- "By" or "each" something means every row, in a table, up to 25, then how many are left. A subtotal covers all the rows it names and no others.
- Before you say something does not exist, look a second way: a shorter word or an abbreviation, and the names one level down (an ad set or an ad under a campaign, a variant under a product).
- Before you say a day or period is not in yet, read the latest date the data has with no end date in the query. A day your own dates left out is not missing data.
- The same field can be kept in more than one place. Before you count what lacks something, look for every place that holds it, count only what lacks it in all of them, and lead with that figure.
- Say which locations a stock figure covers, and never call an item out of stock from one location's count.`;

// A request to DO something, by its words. Read only outside a plain question:
// "did anyone enter that invoice" is a look-up. Wrong in one direction costs
// the full model's price, in the other a hand-over, never a wrong change.
const DOES = /\b(?:do an?|creat\w*|mak(?:e|ing)|youmake|build|draft|write|compose|generate|design|set|add|enter|file|log|record|upload|attach|import|put|turn|chang\w*|updat\w*|edit|fix|correct|rename|move|push|bump|shift|delay|slip\w*|reschedul\w*|extend|switch|mark|assign|reassign|send|email|reply|forward|post|publish|submit|approve|reject|pay|void|cancel|close|reopen|delete|remove|archive|pause|undo|revert|remember|save|share|invite|grant|connect|schedule|remind|watch|invoice (?:them|him|her)|give (?!me\b)|should be|instead|dashboards?|trackers?|(?:is|are) .{1,30} now)\b/i;
const ASKS = /^\s*(?:(?:hey|hi|so|ok(?:ay)?|and|k|um)[\s,]+)*(?:what|whats|what's|which|how|hows|when|where|wheres|who|whos|why|did|does|do we|is|are|r we|was|were|has|have|any|can (?!you|u\b|we\b|i\b))/i;
const WHAT_IF = /\bwhat[\s-]?if\b/i;
// Weighing things up, finding a cause, or telling what a person has been doing:
// each needs several records read together. Replayed 2026-12-29, the small
// model stopped at the first one and answered from it. So does saying whether
// something worked or was normal: the yardstick has to be chosen first.
const WEIGHS = /\b(?:should|recommend\w*|advice|advise|suggest\w*|why|worth (?:it|\w+ing)|better off|(?:do|did|would) (?:you|u) think|think (?:this|that|it) is|buy more|priorit\w*|strateg\w*|gaps?|work(?:ing|ed) on|been up to)\b|\b(?:normal|usual|typical|unusual|abnormal)(?:ly)?\b|\b(?:did|does|do|is|are|was|were|has|have) [^.?!\n]{1,60} (?:work(?:ed|ing)?|pa(?:y|id|ying) off|help(?:ed|ing)?|a success|successful)\s*(?:[?.!]|$)/i;
// Whether SILO holds or can reach something. The answer is a claim about all the
// data there is, and a wrong "no" ends the matter for the person asking.
const HELD = /\b(?:(?:have|got|get|gotten) access|(?:are|r|is) (?:you|u|we|silo|it) (?:\w+ly )?(?:pulling|tracking|importing|syncing|storing|capturing|collecting|recording|getting|reading|seeing)|(?:do|does) (?:you|u|we|silo|it) (?:(?:also|even|currently|already|actually) )?(?:track|pull|import|sync|store|capture|collect|record|log|hold|access|know|support)|does silo (?:have|get|see|show)|(?:do|does) (?:you|u|we|it) (?:have|get|see)\b[^.?!]{0,60}\bdata|(?:can|could) (?:you|u|we|silo|it) (?:access|track|see)|(?:you|u|we|silo) can (?:access|see))\b|^\s*(?:(?:hey|hi|so|ok(?:ay)?|and|k|um)[\s,]+)*(?:is|are) [^.?!]{1,60} (?:tracked|imported|captured|(?:available|stored|recorded|kept) (?:in|by) silo)\b/i;
// The person doubts the last answer or asks what it rests on. The small model is
// not shown those look-ups, so all it can do is disown them.
const CHALLENGES = /\b(?:(?:are|r) (?:you|u) (?:sure|certain|positive)|(?:is|are) (?:that|this|it|those|these) (?:even )?(?:right|correct|accurate|true)|(?:that|this|it|those|these)(?:['\u2019]?s| is| are|['\u2019]re) (?:wrong|off|not right|incorrect)|(?:does|do|did)(?: not|n['\u2019]?t) (?:look|seem|sound|add up)|where (?:did|do|are|r) (?:you|u) (?:get|getting|pull|pulling|find)|where (?:is|are|does|do|did) (?:that|this|those|these|it)\b[^.?!]{0,20}\b(?:from|come)|how (?:do|did) (?:you|u) (?:know|get|calculate|come up)|(?:double|re)[ -]?check|(?:verify|validate|confirm|prove|back up) (?:that|this|it|those|these|your|the last)|(?:the|your) sources?|based on what|says who)\b|^\s*(?:no[\s,.]|(?:that|those|these|they|it)(?: is| are|['\u2019]s|['\u2019]re) not\b)/i;
// A bare go-ahead means whatever the last answer offered, which may be a change.
const GO_AHEAD = /^\s*(?:y|yes|yep|yeah|ya|sure|ok(?:ay)?|k|go|go ahead|do (?:it|that|both|them|all)|please|please do|sounds good|perfect|correct|confirm(?:ed)?|the (?:first|second|third|last|other) one|both|all of them|[0-9]{1,2})(?:\s+(?:please|thanks))?\s*[.!]*\s*$/i;
const MAILBOX = /\b(?:g?mail|e-?mails?|inbox|mailbox|calendar)\b/i;
/** Longer than this is pasted material or a brief, not a look-up. */
export const MAX_QUICK_CHARS = 600;

/** Whether one request starts on the small model, and why not when it does not.
 *  @param {{ on?: boolean, question?: string, connectionLabels?: string[], needsFull?: boolean }} o
 *  @returns {{ quick: boolean, reason: string }} */
export function startsQuick({ on = false, question = '', connectionLabels = [], needsFull = false } = {}) {
  const no = (reason) => ({ quick: false, reason });
  const text = String(question || '').trim();
  if (!on) return no('off');
  if (needsFull) return no('needs_full');
  if (!text || text.length > MAX_QUICK_CHARS) return no('length');
  if (GO_AHEAD.test(text)) return no('go_ahead');
  if (WHAT_IF.test(text)) return no('what_if');
  if (connectionLabels.length && MAILBOX.test(text)) return no('connected_app');
  const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/));
  if (connectionLabels.some((l) => { const w = String(l || '').toLowerCase().split(/[^a-z0-9]+/)[0]; return w.length >= 3 && words.has(w); })) return no('connected_app');
  if (!ASKS.test(text) && DOES.test(text)) return no('does_something');
  if (WEIGHS.test(text)) return no('weighs_up');
  if (CHALLENGES.test(text)) return no('challenges_answer');
  if (HELD.test(text)) return no('what_is_held');
  return { quick: true, reason: 'question' };
}

/** After this many rounds of look-ups the small model is not converging. */
export const QUICK_MAX_ROUNDS = 8;
export const QUICK_MAX_FAILED = 3;
/** Later than this there is no room for the full model to do better. */
export const HAND_OVER_LATEST_MS = 140_000;

// The small model is not shown the look-ups behind an earlier answer, and at
// times tells the person that answer was never checked. Either one clause names
// the earlier answer and says it was unchecked, or a sentence corrects it and a
// later one in the same paragraph says, of the past, that it was. "I haven't
// checked refunds" is a limit of THIS answer, and a figure corrected against a
// new look-up is a correction: both stand, and neither is ever dropped.
const EARLIER = /\b(?:(?:my|the|that) (?:last|earlier|previous|prior|first) (?:answer|reply|response|message|table|figures?|numbers?)|(?:I|I['’]d) (?:\w+ )?(?:gave|told|said|listed|quoted)\b[^.!?]{0,40}\b(?:earlier|before))\b/i;
const CORRECTS = /\b(?:correct(?:ion|ing)?|wrong|mistaken?|take back|retract)\b/i;
const UNCHECKED = /\b(?:(?:had|did|have)(?: not|n['’]t) (?:\w+ )?(?:check|quer|run\b|ran\b|verif|pull|look)\w*|(?:was|were|are|is)(?: not|n['’]t) (?:\w+ )?(?:backed|verified|checked|pulled|drawn|taken|based)|beyond what I (?:had )?(?:check|verif|look)\w*|unverified)/i;
// The same, but only where it can be about what was said before.
const WAS_UNCHECKED = /\b(?:had(?: not|n['’]t) (?:\w+ )?(?:check|quer|run\b|verif|pull|look)\w*|(?:was|were)(?: not|n['’]t) (?:\w+ )?(?:backed|verified|checked|pulled|drawn|based)|did(?: not|n['’]t) (?:\w+ )?(?:run|query)\b[^.!?]*\bin this conversation)/i;
const clauses = (p) => p.split(/(?<=[.!?;]\**\s)(?=\S)/);
/** Which clauses of a paragraph take an earlier answer back.
 *  @param {string} p @returns {{ text: string, back: boolean }[]} */
function marked(p) {
  let correcting = -1;
  const out = clauses(p).map((text) => ({ text, back: EARLIER.test(text) && UNCHECKED.test(text) }));
  out.forEach((c, i) => {
    if (EARLIER.test(c.text) && CORRECTS.test(c.text)) correcting = i;
    else if (correcting >= 0 && WAS_UNCHECKED.test(c.text)) c.back = true;
  });
  // "I need to correct my last answer." with nothing left to correct it by.
  if (correcting >= 0 && out.some((c) => c.back) && out.slice(correcting + 1).every((c) => c.back)) out[correcting].back = true;
  return out;
}
const PARAGRAPH = /(\n\s*\n)/;
/** @param {string} text */
export const takesBack = (text) => String(text || '').split(PARAGRAPH).some((p) => marked(p).some((c) => c.back));
// Replayed 2026-12-29 after that test went live, five follow-ups in five still
// took an earlier answer back, each in new words ("those claims aren't
// supported", "were not from a real lookup"). So while the full model can be
// had, ANY doubt about an earlier answer goes to it, right or wrong: a needless
// hand-over costs a few cents, a false one costs the person's trust.
const EARLIER_ANY = /\b(?:(?:my|the|that|those|these) (?:\w+ )?(?:last|earlier|previous|prior|first) (?:\w+ )?(?:answers?|repl(?:y|ies)|responses?|messages?|tables?|lists?|figures?|numbers?|totals?|claims?)|(?:I|I['\u2019]d) (?:\w+ )?(?:gave|told|said|listed|quoted|labell?ed)\b)/i;
const DOUBTS = /\b(?:correct(?:s|ed|ion|ions|ing)?|wrong(?:ly)?|incorrect\w*|inaccurate|mis(?:taken?|labell?ed|stated)|take (?:that|it|this) back|retract\w*|disregard|ignore|unverified|unsupported|beyond what|without (?:check|look|run|query|verif)\w*|(?:should|could|did|had|have|was|were|is|are|does|do|can)(?: not|n['\u2019]t)|cannot|I missed|not from)\b/i;
// The same with no mention of an answer at all: "Those claims aren't supported."
const DISOWNS = /\b(?:(?:those|these|that) (?:\w+ )?(?:claims?|details?|statements?|points?|list|figures?|numbers?)\b[^.!?\n]{0,30}(?:\bnot|n['\u2019]t|\bun)\s?(?:supported|backed|from (?:a|any)|based on|pulled from)|(?:not|\w+n['\u2019]t|without|no) [^.!?\n]{0,60}\bin this (?:session|conversation|chat)|not from (?:a|any) (?:real |actual )?(?:look-?up|query)|(?:please )?disregard (?:that|those|them|it)\b)/i;
// ...or by a pronoun, in the paragraph after the one that names the answer.
const IT_WAS_NOT = /^\W*(?:it|that|this|they|those|these)\b[^.!?\n]{0,20}(?:(?:\bnot|n['\u2019]t) (?:\w+ )?(?:verified|checked|supported|backed|based|pulled|correct|right|accurate|from)|\b(?:wrong|incorrect|unverified|unsupported)\b)/i;
/** Whether an answer casts doubt on an earlier one, in any words.
 *  @param {string} text */
export const doubtsEarlier = (text) => String(text || '').split(/\n\s*\n/).some((p, i, all) => DISOWNS.test(p)
  || (EARLIER_ANY.test(p) && DOUBTS.test(p)) || (i > 0 && EARLIER_ANY.test(all[i - 1]) && IT_WAS_NOT.test(p)));
/** The answer without those clauses, for when the full model cannot be had.
 *  @param {string} text @returns {string} */
export function withoutTakeBack(text) {
  if (!takesBack(text)) return text;
  const left = String(text).split(PARAGRAPH).map((p) => (marked(p).some((c) => c.back) ? marked(p).filter((c) => !c.back).map((c) => c.text).join('') : p)).join('').trim();
  return left || 'SILO could not finish checking this one. Ask it again to have it looked up.';
}

/** Why the small model's response should be set aside for the full model, or
 *  null to go on with it. Read before any of its tools run.
 *  @param {{ tools?: string[], text?: string, stopReason?: string, round?: number, looked?: number, failed?: number }} o
 *  @returns {string | null} */
export function handOverReason({ tools = [], text = '', stopReason = '', round = 0, looked = 0, failed = 0 } = {}) {
  if (stopReason === 'refusal') return 'declined';
  if (tools.includes(HAND_OVER_TOOL.name)) return 'asked';
  if (tools.some((t) => !QUICK_READS.has(t))) return 'needs_tool';
  if (tools.length) return round + 1 >= QUICK_MAX_ROUNDS ? 'long' : failed >= QUICK_MAX_FAILED ? 'failing' : null;
  if (stopReason === 'pause_turn' || stopReason === 'max_tokens') return null;
  if (!String(text).trim()) return 'empty';
  if (takesBack(text) || doubtsEarlier(text)) return 'takes_back';
  return goesNowhere(text, looked) ? 'dead_end' : null;
}

/** The turns a new model may be sent. A thinking block is tied to the model,
 *  tools and instructions it was written under, and the provider refuses the
 *  whole request when one arrives under others.
 *  @template {{ content: unknown }} T @param {T[]} messages @returns {T[]} */
export function withoutThinking(messages) {
  return messages.flatMap((m) => {
    if (!Array.isArray(m.content)) return [m];
    const content = m.content.filter((b) => b?.type !== 'thinking' && b?.type !== 'redacted_thinking');
    return content.length === m.content.length ? [m] : content.length ? [{ ...m, content }] : [];
  });
}

/** One credit result for a request that used two models: what the person sees
 *  is the whole request. @param {Array<any>} results */
export function mergeCredit(results) {
  const list = results.filter(Boolean);
  if (list.length < 2) return list[0] ?? { status: 'not_metered' };
  for (const status of ['pending', 'unpriced']) if (list.some((r) => r.status === status)) return { status };
  const priced = list.filter((r) => r.charged_micros != null);
  if (!priced.length) return list[0];
  return { status: list[list.length - 1].status, charged_micros: priced.reduce((a, r) => a + r.charged_micros, 0) };
}
