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
//
// A bare "and" is in that list, not just "and then": live on 2026-12-07 "mark
// PO 341 as sent and email the factory" is TWO instructions, and the matcher
// took the second one on its own -- a send card for a sentence whose first
// half nobody carried out.
const NEEDS_JUDGMENT = /\b(draft|compose|write|rewrite|edit|change|cancel|unsend|stop|should|why|how|what|which|who|when|where|compare|review|check|summar\w*|explain|list|report|status|instead|but|unless|if|and|also)\b/i;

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

// A CHANGE TO ONE OF SILO'S OWN RECORDS, said as a person says it: "mark PO
// 341 as sent", "set task PACK-12 to complete", "move payment request 12 to on
// hold". Nothing here knows what any of those nouns mean. The noun is carried
// as the person typed it and resolved against the capability rows, which
// declare the names a person calls that record by -- so a new kind of record
// is a row, not a change to this regex.
//
// The reference must carry a digit, for the same reason a purchase order's
// does above: it is what tells a name apart from the rest of the sentence.
const RECORD_WRITE = /^(?:mark|set|move)\s+([a-z][a-z ]{1,24}?)\s+([a-z0-9._#-]*[0-9][a-z0-9._#-]*)\s+(?:as|to)\s+([a-z][a-z0-9 _-]{1,40})$/i;

// THE SAME INSTRUCTION, ABOUT SEVERAL RECORDS: "mark POs 341, 342 and 344 as
// shipped". One verb, one value, and a list where the single shape has one
// reference.
//
// This is the one place a bare "and" does not mean a second instruction, and
// it is safe for a reason that is in the pattern rather than in a judgment:
// the whole message must match from start to end, every item in the list must
// be a reference carrying a digit, and the value may hold no conjunction. So
// "mark PO 341 and email the factory" cannot match it -- "email the factory"
// is not a reference -- and anything that does match is one verb applied to a
// list a person wrote out themselves.
const RECORD_WRITE_MANY = /^(?:mark|set|move)\s+([a-z][a-z ]{1,24}?)\s+((?:[a-z0-9._#-]*[0-9][a-z0-9._#-]*)(?:\s*,\s*|\s+and\s+)(?:[a-z0-9._#-]*[0-9][a-z0-9._#-]*)(?:(?:\s*,\s*|\s+and\s+)(?:[a-z0-9._#-]*[0-9][a-z0-9._#-]*))*)\s+(?:as|to)\s+([a-z][a-z0-9 _-]{1,40})$/i;

export function matchActionIntent(message) {
  const text = String(message || '').trim();
  // 160 characters is a one-line instruction. A list of records a person wrote
  // out themselves is the one shape that is longer and still one instruction,
  // so it gets its own, wider cap -- and only because it has to match from
  // start to end, with every item carrying a digit, to match at all.
  if (!text || text.length > 320) return null;
  // More than one sentence is more than one instruction as often as not.
  if ((text.match(/[.!?]\s+\S/g) || []).length > 0) return null;
  if (text.includes('@')) return null;
  // Several records, one instruction. Checked BEFORE the judgment words,
  // because the "and" between two purchase orders is the one that is part of
  // the ask -- and only a message that matches that shape start to end gets
  // past this line.
  const many = matchRecordWriteMany(text);
  if (many) return many;
  if (text.length > 160) return null;
  // The whole message, start to end, so it is checked before the judgment
  // words: "draft" is one of them, and here the card IS the draft.
  if (NEWEST_PO_SEND.test(text.replace(/[.!]+$/, '').trim())) return { capability: 'send_po_email', target: 'latest' };
  if (NEEDS_JUDGMENT.test(text)) return null;
  // An address in the message is a person choosing a recipient, which is a
  // judgment about who may receive a document. That goes to the full answer,
  // where the recipient rail explains itself.
  if (text.includes('@')) return null;

  const task = matchTaskPush(text);
  if (task) return task;
  const record = matchRecordWrite(text);
  if (record) return record;
  return matchPoSend(text);
}

// A plain title stays inside SILO; rich scheduling and assignment should
// never be inferred from title words in this first path.
export function matchNativeTask(message) {
  const text = String(message || '').trim().split(/\n\n(?:What the person sees on SILO's Today page|About:)/, 1)[0].trim();
  const hit = /^(?:please\s+)?(?:create|add|make)\s+(?:a\s+)?(?:new\s+)?task(?:\s+(?:that says|called|named|titled))?\s*:?\s+([^\r\n]{2,150})$/i.exec(text);
  if (!hit || /[?]|[.!]\s+\S/.test(text)) return null;
  const title = hit[1].trim().replace(/^[“"‘']|[”"’']$/g, '').replace(/\.$/, '').trim();
  if (!title || /\b(?:tracker|in|to|into|on)\s+(?:linear|jira|asana|monday|notion|trello|clickup|github|[a-z]+ tracker)\b/i.test(text)
    || /^(?:tracker|for|in|on|to|with)\b|\b(?:assigned? to|due (?:on|by|tomorrow|today)|and then)\b/i.test(title)) return null;
  // Preserve the existing named-destination matcher, including custom names.
  if (matchTaskPush(text)) return null;
  return { capability: 'create_silo_task', target: title };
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

function matchRecordWriteMany(text) {
  const hit = RECORD_WRITE_MANY.exec(text.replace(/[.!?]+$/, ''));
  if (!hit) return null;
  const noun = String(hit[1] || '').trim().toLowerCase().replace(/^the\s+/, '').replace(/s$/, '');
  const value = String(hit[3] || '').trim();
  if (!noun || !value) return null;
  // A value is never a list and never a sentence: that is the half of the
  // message this shape does NOT widen.
  if (/[,;]| or | and /i.test(value)) return null;
  const targets = String(hit[2] || '')
    .split(/\s*,\s*|\s+and\s+/i)
    .map(ref => ref.replace(/[.,;:#-]+$/, '').trim())
    .filter(Boolean);
  if (targets.length < 2) return null;
  if (new Set(targets.map(ref => ref.toLowerCase())).size !== targets.length) return null;
  // The database caps a card at 25 records; a longer list is a question for a
  // person, not a card.
  if (targets.length > 25) return null;
  return { capability: '', noun, targets, inputs: { value } };
}

function matchRecordWrite(text) {
  const hit = RECORD_WRITE.exec(text.replace(/[.!?]+$/, ''));
  if (!hit) return null;
  const noun = String(hit[1] || '').trim().toLowerCase().replace(/^the\s+/, '');
  const target = String(hit[2] || '').replace(/[.,;:#-]+$/, '').trim();
  const value = String(hit[3] || '').trim();
  if (!noun || !target || !value) return null;
  // Two things named is two instructions. "mark PO 341 as sent and email the
  // factory" is two, and a value is never a sentence.
  if (/[,;]| or | and /i.test(value)) return null;
  // No capability here: which record this is, and what it may be set to, are
  // the capability row's to say. The runner resolves the noun against the
  // rows and refuses one nothing declares, and this route then falls through
  // to the ordinary answer.
  return { capability: '', noun, target, inputs: { value } };
}

// "THE LATEST PO" names one as surely as a number does. Live, 2026-12-08:
// "Draft email for latest po" fell through to the model, which said the email
// had to be queued first. Matched only as the WHOLE message, so a sentence
// that merely mentions the latest PO is still a question for the model. The
// runner resolves the word to the newest purchase order the person can see.
const NEWEST_PO_SEND = /^(?:please\s+)?(?:send|email|e-?mail|resend|draft|queue|prepare)\s+(?:(?:an?|the)\s+)?(?:e-?mail\s+(?:for|of)\s+)?(?:the\s+|my\s+|our\s+)?(?:latest|newest|last|most\s+recent)\s+(?:po|purchase\s+order)(?:\s+e-?mail)?(?:\s+to\s+the\s+(?:factory|vendor|supplier))?$/i;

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
  create_silo_task: 'create a task called Follow up on samples',
  create_tracker_issue: 'create task PACK-12 in <connected system>',
  // One shape, whatever the record: the noun is the person's own word for it
  // and the capability rows say which words they are.
  record_write: 'mark PO 341 as sent',
  // The same instruction about several records, which is one card with one
  // confirm rather than six.
  record_write_many: 'mark POs 341, 342 and 344 as shipped',
};

// THE PERSON'S ANSWER TO A CARD THAT IS ALREADY WAITING.
//
// Why this exists: pressing a card costs nothing -- the browser calls the
// runner and no model is involved. TYPING the same thing cost 8c, because
// "approved" reached the model like any other question. Measured in a live
// thread on 2026-12-07 whose 21 rounds came to $1.99: one of them was the word
// "approved", and the model's only job was to say press the card.
//
// So this matcher reads a message that is NOTHING BUT a verdict on the card
// already in front of the person. It is as literal as the matchers above and
// for the same reason: a false positive here RUNS a write nobody asked for.
// Three things make it safe, none of them a judgment --
//   1. the whole message must be the verdict and nothing else,
//   2. the caller admits it only when exactly ONE card of this person's own is
//      waiting, so there is nothing to pick between, and
//   3. the database re-checks the approver inside silo_action_approve().
// Anything longer, anything with a second clause, anything naming a record
// falls through to the ordinary answer, which is what happens today.
const APPROVE = /^(?:ok(?:ay)?\s+)?(?:approved?|yes|yep|yeah|confirm(?:ed)?|do it|send it|go ahead|go for it|run it|looks good|lgtm|please do|go)(?:\s+please|\s+now|\s+thanks|\s+thank you)?[.!]?$/i;

// A decline only CANCELS the card. Nothing leaves SILO and the person can ask
// again, which is why it is admitted on the same terms as the approval.
const DECLINE = /^(?:no|nope|cancel(?:\s+it|\s+that)?|don'?t|do not|stop|never\s*mind|nevermind|discard|drop it|not now)(?:\s+please|\s+thanks|\s+thank you)?[.!]?$/i;

// BOTH patterns are anchored to the WHOLE message, and that anchoring is the
// guard -- not a list of words to look out for. "yes, and email the factory",
// "approved the budget yesterday what were sales", "yes orders@factory.example"
// are all refused because they do not match end to end, so a second clause, a
// second sentence, an address or a record name needs no rule of its own.
//
// The matchers above carry such rules because they match a SHAPE with a
// free-text slot in it; these two match a closed list of phrases. So the one
// thing that must never be relaxed is the anchoring, and
// action-intent.test.mjs asserts it on the pattern sources themselves: drop a
// `^` or a `$` here and that test fails.
export function matchCardVerdict(message) {
  const text = String(message || '').trim();
  if (!text) return null;
  if (APPROVE.test(text)) return { verdict: 'approve' };
  if (DECLINE.test(text)) return { verdict: 'cancel' };
  // A single word one typo away from one of the long verdicts (below).
  return matchTypedVerdict(text);
}

// Exported for that test, and for nothing else.
export const CARD_VERDICT_PATTERNS = { APPROVE, DECLINE };

// A TYPO IS STILL A VERDICT. Live, 2026-12-07, on the first real test of this
// route: Blake typed "approe". The anchored patterns refused it, the message
// went to the model, it cost a round, and the model answered with an apology
// about a button that does not exist. One slip of a finger should not do that.
//
// So a SINGLE WORD that is one edit away from one of these settles the card
// too. Three things keep that safe, and they are why this is a list rather
// than a looser pattern:
//   1. one word only, so "approve the other one" is untouched;
//   2. every word in the list is SIX letters or more, which is what keeps the
//      short verdicts exact: "go", "no", "ok" and "yes" have dozens of
//      ordinary words one edit away, so they are deliberately not here and a
//      test fails if anyone adds a short one;
//   3. no ORDINARY WORD is ever read as a typo (REAL_WORD_NEIGHBOURS below);
//   4. the caller still requires exactly ONE card of this person's own to be
//      waiting, and the database still re-checks the approver.
export const FUZZY_APPROVE = ['approve', 'approved', 'confirm', 'confirmed'];
export const FUZZY_DECLINE = ['cancel', 'cancelled', 'canceled', 'discard', 'nevermind'];

// GUARD 3, and it is the one that is not obvious. "conform" is one letter from
// "confirm", "discord" one from "discard", "cancer" one from "cancel" -- all
// ordinary words with nothing to do with settling a card, and a one-word
// message is exactly how someone asks about one. Review found it on this PR:
// without this list, typing "conform" would have approved a waiting card.
//
// This is NOT the usual unbounded word blacklist. The vocabulary above is
// CLOSED, so the set of strings one edit away from it is finite, and this is
// every member of that set that is an English word -- generated by applying
// the same four edit rules as oneEditApart() to the nine words above and
// intersecting the result with a 370,105-word list (dwyl/english-words,
// words_alpha.txt), then kept whole rather than filtered by meaning, because
// "approves" and "cancels" are no loss: they settle nothing and go to the
// model exactly as they did before.
//
// So it is complete FOR THAT VOCABULARY and for no other. Change either list
// above and this one must be regenerated; a test pins the vocabulary and fails
// if it moves, which is what makes that unmissable.
export const REAL_WORD_NEIGHBOURS = Object.freeze([
  'appreve', 'approver', 'approves',
  'canceler', 'canceller', 'cancels', 'cancer', 'cancered', 'canel', 'cannel', 'cantel',
  'carcel', 'chancel', 'chanceled', 'chancelled',
  'confirmee', 'confirmer', 'confirms', 'conform', 'conformed',
  'disard', 'discards', 'discord',
  'rancel', 'tancel',
]);
const REAL_WORDS = new Set(REAL_WORD_NEIGHBOURS);

// Distance of 2 or more is never a typo worth acting on, so this stops as soon
// as it knows -- and never allocates a matrix for a word it has already ruled
// out on length.
function oneEditApart(a, b) {
  if (a === b) return false;              // handled by the exact patterns
  // Two letters the wrong way round is the commonest typo of all ("confrim",
  // "cnacel"), and plain edit distance scores it as two, so it is checked on
  // its own rather than by loosening the distance to 2 -- which would admit
  // words that are nothing like a verdict.
  if (a.length === b.length) {
    for (let k = 0; k < a.length - 1; k += 1) {
      if (a[k] === b[k]) continue;
      const swapped = a.slice(0, k) + a[k + 1] + a[k] + a.slice(k + 2);
      return swapped === b || sameLengthOneSubstitution(a, b);
    }
  }
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (a.length === b.length) { i += 1; j += 1; }       // substitution
    else if (a.length > b.length) i += 1;                 // deletion from a
    else j += 1;                                          // insertion into a
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function sameLengthOneSubstitution(a, b) {
  let edits = 0;
  for (let k = 0; k < a.length; k += 1) {
    if (a[k] !== b[k] && (edits += 1) > 1) return false;
  }
  return edits === 1;
}

export function matchTypedVerdict(message) {
  const text = String(message || '').trim().replace(/[.!]+$/, '');
  // ONE WORD, and the whole message. "please aprove" is a sentence, and a
  // sentence can carry something else; the exact patterns above are what read
  // those, and they do not guess.
  if (!/^[a-z]{1,16}$/i.test(text)) return null;
  const word = text.toLowerCase();
  // An ordinary English word is a question or a topic, never a slip of the
  // finger, whatever its edit distance from a verdict.
  if (REAL_WORDS.has(word)) return null;
  if (FUZZY_APPROVE.some((w) => oneEditApart(word, w))) return { verdict: 'approve' };
  if (FUZZY_DECLINE.some((w) => oneEditApart(word, w))) return { verdict: 'cancel' };
  return null;
}
