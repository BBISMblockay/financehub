// Does this message plainly ask SILO to DO one thing it already has waiting?
//
// Why this exists: the first real send through a connected mailbox cost 19.7c
// of model time, and 93% of that was context -- the schema catalog, the saved
// reports, the company's notes -- none of which a send needs. The message
// "send PO 341" carries everything the action needs; a model was reading a
// map of the database to find it out.
//
// So this is a MATCHER, not a classifier. It is deliberately narrow and
// deliberately literal: it answers only when the message says one action, one
// thing to act on, and nothing else that would need judgment. Anything with a
// question in it, a second purpose, a recipient of its own, or two things
// named, falls through to the ordinary answer -- which is the behaviour SILO
// has today and is never made worse by this file.
//
// It knows nothing about any vendor or any company. The nouns it matches are
// SILO's own ("PO"), and the capability it names is a key in the action
// registry.

// A send, said as a person says it. Not "draft", not "queue", not "prepare":
// those are the steps BEFORE a send and have their own places in SILO.
const SEND_VERB = /\b(send|sends|sending|email|emails|emailing|e-?mail|resend|re-?send|fire off)\b/i;

// Any of these means the message wants something worked out, not something
// done. One of them and the match is abandoned, because a wrong guess here
// answers a question with an action card.
const NEEDS_JUDGMENT = /\b(draft|compose|write|rewrite|edit|change|cancel|unsend|stop|should|why|how|what|which|who|when|where|compare|review|check|summar\w*|explain|list|report|status|instead|but|unless|if|and then|also)\b/i;

// What is being acted on. SILO's own name for it, as a person types it:
// "PO 341", "po-341", "PO#341", "TEST-PILOT-001" after the word PO.
const PO_REF = /\bpo\s*[-#:]?\s*([a-z0-9][a-z0-9._-]{0,40})\b/gi;

// A SILO task pushed into a connected tracker, said as a person says it. The
// destination is REQUIRED and named: "create task PACK-12 in Linear". Without
// it this would collide with opening a task inside SILO, which is a different
// thing the chat already does -- and the destination is what makes the match
// checkable, because the runner refuses a label no connection answers to and
// the route then falls through to the ordinary answer.
const TASK_PUSH = /^(?:create|add|open|raise|file|make|push)\s+(?:a\s+)?task\s+(.{2,80}?)\s+(?:in|on|to|into)\s+([a-z0-9][a-z0-9 .&_-]{1,40})$/i;

export function matchActionIntent(message) {
  const text = String(message || '').trim();
  if (!text || text.length > 160) return null;
  // More than one sentence is more than one instruction as often as not.
  if ((text.match(/[.!?]\s+\S/g) || []).length > 0) return null;
  if (NEEDS_JUDGMENT.test(text)) return null;
  // An address in the message is a person choosing a recipient, which is a
  // judgment about who may receive a document. That goes to the full answer,
  // where the recipient rail explains itself.
  if (text.includes('@')) return null;

  const task = matchTaskPush(text);
  if (task) return task;
  return matchPoSend(text);
}

function matchTaskPush(text) {
  const hit = TASK_PUSH.exec(text.replace(/[.!?]+$/, ''));
  if (!hit) return null;
  const target = String(hit[1] || '').trim().replace(/^["'“‘]|["'”’]$/g, '').trim();
  const connection = String(hit[2] || '').trim();
  if (!target || !connection) return null;
  // Two things named is two instructions. A comma or an "or" in the title is
  // the commonest way that happens.
  if (/[,;]| or /i.test(target)) return null;
  return { capability: 'create_tracker_issue', target, connection };
}

function matchPoSend(text) {
  if (!SEND_VERB.test(text)) return null;

  const refs = [];
  for (const hit of text.matchAll(PO_REF)) {
    const ref = String(hit[1] || '').replace(/[.,;:]+$/, '');
    // "send po email", "send po to factory" -- the word after PO is not a
    // reference to one.
    if (/^(email|emails|to|for|out|it|now|please|off|the|this|that)$/i.test(ref)) continue;
    if (!/[0-9]/.test(ref)) continue;   // a purchase order's name carries digits
    if (!refs.includes(ref.toLowerCase())) refs.push(ref.toLowerCase());
  }
  if (refs.length !== 1) return null;

  return { capability: 'send_po_email', target: refs[0] };
}

// WHAT A PERSON HAS TO TYPE for this matcher to answer -- one example per
// shape above, kept HERE rather than in the prompt, because the wording that
// works is a property of these regexes and nothing else. The prompt quotes
// them (actions-prompt-lib.mjs) so the chat can tell someone how to ask
// instead of telling them SILO cannot do it. A new shape adds its example in
// the same commit as its regex, or the chat describes a door that is not
// there.
export const ACTION_INTENT_EXAMPLES = {
  send_po_email: 'send PO 341',
  create_tracker_issue: 'create task PACK-12 in <connected system>',
};
