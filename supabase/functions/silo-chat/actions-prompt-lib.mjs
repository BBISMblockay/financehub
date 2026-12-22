// WHAT SILO CAN DO OUTSIDE ITSELF, AND WHAT IT ALREADY DID -- told to the
// model, because otherwise it denies both.
//
// Blake, 2026-12-06, after the first live tracker issue: "Arguing with ask
// silo about it's write capabilities. It's saying it didn't create something
// but it created card allowed me to approve and sent to linear but it's
// claiming it did not."
//
// He is right, and the chat was behaving exactly as instructed. Two facts
// about this product that the prompt did not carry:
//
//   1. The action route does not go through the model. A plainly-worded
//      request is matched deterministically (action-intent-lib.mjs), the
//      arguments are built from the connected server's own published schema
//      (action-registry.mjs), and SILO makes the call once a person approves
//      the card. That is why an outside write costs no model time at all --
//      and why the model has no memory of one happening.
//   2. The core prompt said, flatly, that it cannot change anything outside
//      this conversation. True of the MODEL. False of SILO since actions
//      shipped. So the model denied a capability the workspace has, and then
//      denied a write it could see in front of it.
//
// Both sections here are DATA: the capability rows this workspace has, and
// SILO's own record of what it carried out. Nothing in this file knows a
// vendor or a company, and a new capability is a row plus an example phrase
// next to the matcher that reads it -- not a change here.

/** How long back the record of carried-out actions reaches. Long enough to
 *  cover "did you create that earlier?" across a reload and a lunch break,
 *  short enough that it stays a handful of lines. */
export const RECENT_ACTION_HOURS = 168;

/** At most this many lines. Newest first, so the ones a person is most likely
 *  to be asking about survive the cut. */
export const RECENT_ACTION_LIMIT = 8;

const clean = (value, max = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** How SILO's own record reads, per status. The wording matters: "unknown" is
 *  a settled outcome of its own here (the call went out and the reply was
 *  lost), and a model that rounds it to either "done" or "did not happen"
 *  turns a careful state into a false statement. */
const STATUS_LINE = {
  done: 'DONE -- this happened',
  failed: 'FAILED -- nothing was created or sent',
  unknown: 'OUTCOME UNKNOWN -- the call went out and SILO never got a reply, so nobody knows; do not assert either way',
  cancelled: 'CANCELLED by the person before anything went out',
  pending: 'WAITING for a person to approve it on the card -- nothing has happened yet',
  approved: 'APPROVED and running now -- not finished',
  running: 'RUNNING now -- not finished',
};

/** The two action sections of one request's system prompt, or '' where this
 *  workspace has no outside actions at all.
 *
 *  @param {{
 *    capabilities?: Array<{ capability?: string, noun?: string|null, needs_connection?: boolean|null }>,
 *    recent?: Array<{ capability?: string, title?: string|null, status?: string|null,
 *                     settled_at?: string|null, requested_at?: string|null,
 *                     via?: string|null, external_url?: string|null }>,
 *    examples?: Record<string, string>,
 *    connectionLabels?: string[],
 *    canPropose?: boolean,   // the model holds a propose tool in this request
 *    beaconUnboundHistory?: boolean, // action receipts cannot be bound to this chat
 *  }} [input]
 *  @returns {string} */
export function buildActionsSection({ capabilities = [], recent = [], examples = {}, connectionLabels = [], canPropose = false, beaconUnboundHistory = false } = {}) {
  const live = (Array.isArray(capabilities) ? capabilities : [])
    .filter((row) => row && row.capability && row.active !== false);
  if (!live.length) return '';

  const lines = [
    '## What SILO can do outside itself in this workspace',
    'These are real and switched on. SILO performs each one on a card a person approves; the call itself is made',
    'by SILO, NOT by you, and nothing outside this chat changes without that approval.',
    'Never tell someone SILO cannot do one of these.',
    'A plainly worded request is matched before you are called and its card is raised without you. So when a',
    'request for one of these reaches YOU, no card exists yet, and it is yours to carry forward:',
    ...(canPropose ? [
      '1. A change in a connected system: get what the tool needs from what the person said, from "Found earlier in',
      '   this conversation", or with a read tool, then call the propose tool. That is what raises the card. Do it',
      '   in this answer; do not describe doing it.',
      '2. Something the tool requires is still missing after you looked. Exactly one value fits: use it and say',
      '   which on the card\'s note. Several of the system\'s own values fit: call offer_choice with them, which',
      '   puts buttons under your answer. Only for what no tool can tell you, ask for that one thing in one line.',
      '   Never ask for an id, and never ask for what a list call can tell you.',
      '3. A change that "Stays inside SILO" has no propose tool: say nothing has happened yet and give the wording',
      '   shown beside it below, which SILO matches directly.',
    ] : [
      'You hold no tool that raises a card in this workspace. Say plainly that nothing has happened yet, and give',
      'the wording shown beside the action below, which SILO matches directly -- it is the phrasing, never the person.',
    ]),
    'A CARD EXISTS ONLY IF A PROPOSE TOOL RETURNED ONE IN THIS ANSWER. Then say, in one line, that it is waiting',
    'on the card. Otherwise NEVER say that a card will appear, is appearing or is being set up, or that you are',
    'creating or sending anything: a person told to expect a card that cannot come looks for something that is',
    'not there. Live, 2026-12-07: "a card for this should now appear for you to approve" was said about a card',
    'nothing had raised.',
    ...(beaconUnboundHistory ? [
      'Here only the person’s explicit action card can approve, cancel, or report that specific action.',
      'Do not treat earlier conversation prose as evidence a card is waiting, dispatched, or complete.',
    ] : [
    'HOW A WAITING CARD IS SETTLED, and both ways work without you: the person presses the button on the card, or',
    'they type a plain verdict in the chat ("approved", "yes", "do it" / "no", "cancel"), which SILO carries out',
    'itself BEFORE you are called. So never say you cannot approve a card. NEVER NAME A BUTTON: each card\'s',
    'button carries that action\'s own verb -- "Do it", "Send it", "Change it" -- and there is no button called',
    'Approve anywhere in SILO; say "on the card" and nothing more specific.',
    'If a message that looks like a verdict reaches you, the card it meant is not the only one waiting, or it has',
    'expired, or the words carried something else as well. Say the card is still waiting, and that typing just',
    '"approved" or just "no" -- nothing else in the message -- settles the one card waiting on them.',
    ]),
  ];
  for (const row of live) {
    const noun = clean(row.noun, 60) || clean(row.capability, 60);
    const example = typeof examples[row.capability] === 'string' && examples[row.capability]
      ? ` A person asks for it like this: "${clean(examples[row.capability], 90)}".`
      : '';
    const needs = row.needs_connection === true
      ? ' Needs one of this workspace\'s connected systems, named in the request.'
      : ' Stays inside SILO.';
    lines.push(`- ${noun}.${needs}${example}`);
  }
  if (connectionLabels.length) {
    lines.push(`Connected systems a person can name: ${connectionLabels.map((l) => clean(l, 40)).filter(Boolean).join(', ')}.`);
  }

  if (beaconUnboundHistory) {
    lines.push('', 'This chat does not expose a verified action history. Do not attach another conversation’s result to it.');
    return lines.join('\n');
  }
  const record = (Array.isArray(recent) ? recent : []).slice(0, RECENT_ACTION_LIMIT);
  lines.push('', '## What SILO has already carried out for this person');
  if (!record.length) {
    lines.push('SILO has no record of an outside action for them in the last week.',
      'If they say one happened, do not contradict them and do not confirm it either: say you have no record of it,',
      'and point them at the card in the chat it was approved from.');
  } else {
    lines.push('SILO\'s OWN RECORD, newest first. These are facts, and they are the only evidence you have about what',
      'happened -- the route that performs them bypasses you, so your memory of this conversation is NOT evidence.',
      'Asked whether something was created, sent or filed: answer from these lines, name the link where there is one,',
      'and if it is not here say you have no record of it rather than that SILO cannot do it.');
    for (const row of record) {
      const when = clean(row.settled_at || row.requested_at, 25).replace('T', ' ').slice(0, 16);
      const status = STATUS_LINE[clean(row.status, 20)] || `status ${clean(row.status, 20) || 'unrecorded'}`;
      const via = clean(row.via, 40) ? ` via ${clean(row.via, 40)}` : '';
      const link = clean(row.external_url, 300) ? ` -- ${clean(row.external_url, 300)}` : '';
      lines.push(`- ${status}. ${clean(row.title, 120) || clean(row.capability, 60)}${via}${when ? ` (${when} UTC)` : ''}${link}`);
    }
  }
  return lines.join('\n');
}

/** The person's SILO skills, from the operation catalog (silo_operation_catalog,
 *  20261219010000, read as the caller each turn): every operation they may do,
 *  grouped by suite, saying where it is done. "here" runs in this canvas with
 *  the person's review (a card, an in-place handler or a read); "on <page>" is
 *  done on that SILO page, so Beacon prepares what it can and gives the page,
 *  never "SILO cannot". A row whose gate the person does not pass is left out.
 *  Adding a capability is adding a row: nothing here names one.
 *
 *  @param {Array<{ suite?: string, label?: string, verb?: string, press?: string,
 *    page_href?: string|null, allowed?: boolean, runnable?: boolean,
 *    service_kind?: string, catalog_state?: string, safeguards?: string[]|null }>} rows
 *  @returns {string} */
export function buildOperationsSection(rows = []) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.allowed === true && clean(r.label, 80));
  // Said without naming them: a row may be kept from this person on purpose.
  const leftOut = (Array.isArray(rows) ? rows : []).some((r) => r && r.allowed === false)
    ? 'Some SILO skills are not open to this person in this workspace and are left out of what you are told. Asked for a '
      + 'change that is not listed, never say SILO has no way to do it: say it is not open to them here, that a workspace '
      + 'owner or admin can say who may, and give what you can prepare for that person (the record, the amounts, the wording).'
    : '';
  if (!list.length) return leftOut && `## Your SILO skills (this person, this workspace)\n${leftOut}`;
  const bySuite = new Map();
  for (const r of list) {
    const suite = clean(r.suite, 40) || 'Other';
    if (!bySuite.has(suite)) bySuite.set(suite, { here: [], pages: new Map(), later: [] });
    const g = bySuite.get(suite);
    const label = clean(r.label, 80) + (r.press === 'person_only' ? '*' : '');
    // A typed field handler ships with the canvas itself, whatever release
    // state the catalog row is in (staggered deploys).
    const here = r.runnable === true || (r.service_kind === 'reviewed_field' && r.catalog_state !== 'new');
    const page = clean(r.page_href, 200);
    if (here) g.here.push(label);
    else if (page) { if (!g.pages.has(page)) g.pages.set(page, []); g.pages.get(page).push(label); }
    else g.later.push(label);
  }
  const lines = [
    '## Your SILO skills (this person, this workspace)',
    '"here" = do it in this canvas: find the record, show what changes, the person approves. "on <page>" = done on that',
    'SILO page: prepare what you can from the data, say nothing has changed, give the page. * = only the person presses',
    '(money, people, the books): prepare it, never claim it was done. "not yet" = SILO has no way yet; say so plainly.',
    'Never say SILO cannot do something listed here. You are SILO: never call yourself or this page anything else.',
  ];
  for (const [suite, g] of bySuite) {
    const parts = [];
    if (g.here.length) parts.push(`here: ${g.here.join('; ')}`);
    for (const [page, items] of g.pages) parts.push(`on ${page}: ${items.join('; ')}`);
    if (g.later.length) parts.push(`not yet: ${g.later.join('; ')}`);
    lines.push(`${suite} | ${parts.join(' | ')}`);
  }
  if (leftOut) lines.push(leftOut);
  return lines.join('\n');
}
