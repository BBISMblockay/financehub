// WHICH REQUESTS DO NOT NEED THE DATABASE IN FRONT OF THEM.
//
// Measured 2026-12-07, from the audit row of one real request: "Create a
// Linear issue titled 'Typed approval test' in our SILO board" cost 92c, and
// 73c of that was ONE cache write of 97,447 tokens -- the schema map of 434
// relations, in front of a request that never touched a table. Blake: "doesn't
// this cost feel way insane? ha for nothing."
//
// A request routed to `action` is answered WITHOUT the schema map and on the
// small model. Nothing else about it changes: same core prompt, same action
// capabilities, same cards, same approvals, same database checks when the card
// runs. What it loses is the ability to query SILO -- so the whole job of this
// file is to be SURE, and to send everything it is not sure about to `full`.
//
// THE BAR, and every clause of it is there because the replay below failed
// without it:
//   1. the workspace has something connected AND the prompt is offering it
//      (the caller passes the labels only when the connections section was
//      built, so this is the same authorization gate the tools use -- no
//      wording can reach a system the full path would not have offered);
//   2. the message names an outward verb AND something to do it to -- one of
//      THIS workspace's own connected systems (passed in, never hardcoded: the
//      vendor list is data) or a generic word for a thing in one;
//   3. the message names nothing SILO keeps (a PO, an invoice, a report) and
//      nothing that is a question about the business, because either needs the
//      map that this mode does not send;
//   4. it is not question-shaped, and it is short. A long pasted message is an
//      analysis, never a one-line instruction, and that one cheap length test
//      excludes every message in the measured corpus that mattered.
//
// REPLAYED OVER 60 DAYS BEFORE IT WAS WRITTEN (539 requests, 6 workspaces):
// 7 route to `action`, and **not one of the 7 ever ran a SQL statement**, so
// none would have lost anything. The excluded near-misses are the instructive
// part: "send PO TEST-PILOT-001 through Resend" DID run SQL -- it had to find
// the PO in SILO first -- which is why clause 3 lists SILO's own record words
// and why a PO send is not an action-mode request even though it is plainly an
// action. (It is also already free: the deterministic matcher takes it before
// any model sees it.)

/** Words for the THING an outward action acts on, when the vendor itself is
 *  not named. Deliberately generic: a vendor name in this file would be a
 *  company fact in code, and vendors arrive as data (silo_mcp_catalog). */
export const ACTION_OBJECTS = [
  'issue', 'ticket', 'task', 'card', 'board', 'item', 'thread', 'message', 'email', 'mail',
];

/** The verb has to be an instruction to DO something outside SILO. */
const OUTWARD_VERB = /\b(create|make|add|open|file|log|send|forward|post|draft|queue|assign)\b/i;

/** Anything SILO itself keeps. Naming one means the answer has to look it up,
 *  which is exactly what this mode cannot do. */
const SILO_RECORD = /\b(po|pos|purchase order|invoice|invoices|payment request|journal|ledger|report|reports|launch|launches|affiliate|affiliates|shipment|receipt|concept|dashboard)\b/i;

/** A question about the business. Any of these and the request needs the map. */
const BUSINESS_DATA = /\b(sales|revenue|orders?|inventory|stock|margin|cost|costs|spend|roas|units|sku|skus|aov|sessions|traffic|top|best|worst|trend|compare|projection|forecast|budget|how many|how much|last (week|month|year|quarter)|this (week|month|year|quarter)|yesterday)\b/i;

/** A QUANTIFIER OVER RECORDS NOBODY HAS NAMED. "create a task for each
 *  pending return" is one instruction and names a target, but the list it
 *  acts on has to be FOUND first, and finding it is exactly what this mode
 *  gave up. Review finding on #1599, and it was real: the earlier version
 *  excluded "for every SKU below reorder point" and "for each product that is
 *  out of stock" only because those happen to name business words, which is
 *  an accident, not a rule. The quantifier IS the rule. */
const ENUMERATES = /\b(each|every|all|any|both)\b/i;

/** A STATEMENT ABOUT WHAT HAPPENED, not an instruction to do something.
 *  From the replay: "To be clear you did create and I approved card to send
 *  that to linear" and "You can see in our shopify API that the products are
 *  in there just in draft mode" both carry an outward verb and a target, and
 *  neither asks for anything. Answering either well needs the map (or the
 *  action record), so both belong on the full path. Two cheap shapes cover
 *  them: an opening subject pronoun, and a past auxiliary anywhere. Both only
 *  ever move a request to full mode, which is the safe direction. */
const STATEMENT_SHAPE = /^\s*(i|we|you|they|he|she|it|that|this|there|these|those)\b|\b(did|was|were|have|has|had)\b/i;

/** Question shape. A question mark anywhere, or an interrogative opening. */
const QUESTION_SHAPE = /\?|^\s*(what|which|how|why|when|where|who|can|do|does|did|is|are|should|could|would)\b/i;

/** Longer than this and it is an analysis, a pasted table or a conversation,
 *  never a one-line instruction. Measured: every action request in 60 days of
 *  real traffic is under 80 characters; every analytical message that mentions
 *  a connected system is far over this. */
export const MAX_ACTION_CHARS = 200;

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does the message name one of THIS workspace's connected systems, or a
 *  generic word for something in one?
 *  @param {string} text @param {string[]} labels */
function namesATarget(text, labels) {
  // An address is a target in itself: "draft a forward of these to
  // someone@example.com" names no system and needs none -- the only thing it
  // could mean is the mailbox this person connected. (It is also how the
  // first replay got this one RIGHT by accident: the address happened to
  // contain a vendor's name, which is not a signal, so it is spelled out
  // here as one.)
  if (/@[\w.-]+\.[a-z]{2,}/i.test(text)) return true;
  for (const label of labels) {
    const word = String(label || '').trim();
    // Labels are free text from the catalog ("monday.com", "Google Drive").
    // Match the first word of each, which is the part a person types.
    const first = word.split(/[\s.]+/)[0];
    if (first.length >= 4 && new RegExp(`\\b${escapeRe(first)}\\b`, 'i').test(text)) return true;
  }
  return ACTION_OBJECTS.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(text));
}

/**
 * @param {{ question?: string, connectionLabels?: string[],
 *           workflow?: unknown, conceptsEnabled?: boolean }} input
 * @returns {{ mode: 'action'|'full', reason: string }}
 */
export function classifyRequestMode({
  question = '', connectionLabels = [],
  workflow = null, conceptsEnabled = false,
} = {}) {
  const text = String(question || '').trim();
  const no = (reason) => ({ mode: 'full', reason });
  // A workflow or concept mode carries its own guidance and its own tools, and
  // neither is a one-line outward instruction.
  if (workflow) return no('workflow');
  if (conceptsEnabled) return no('concepts');
  if (!Array.isArray(connectionLabels) || !connectionLabels.length) return no('no_connections');
  if (!text) return no('empty');
  if (text.length > MAX_ACTION_CHARS) return no('too_long');
  if (QUESTION_SHAPE.test(text)) return no('question');
  if (ENUMERATES.test(text)) return no('enumerates');
  if (STATEMENT_SHAPE.test(text)) return no('statement');
  if (SILO_RECORD.test(text)) return no('silo_record');
  if (BUSINESS_DATA.test(text)) return no('business_data');
  if (!OUTWARD_VERB.test(text)) return no('no_verb');
  if (!namesATarget(text, connectionLabels)) return no('no_target');
  return { mode: 'action', reason: 'outward_instruction' };
}
