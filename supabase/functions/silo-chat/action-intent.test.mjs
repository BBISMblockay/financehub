// What may skip the model, and -- far more important -- what may not.
//
// The matcher exists to make a plain send free. Every false positive here
// would answer a QUESTION with an action card, so the tests are mostly
// messages that must fall through to the ordinary answer.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchActionIntent, matchNativeTask, matchCardVerdict, CARD_VERDICT_PATTERNS, FUZZY_APPROVE, FUZZY_DECLINE,
  REAL_WORD_NEIGHBOURS,
} from './action-intent-lib.mjs';

test('a plain send of one purchase order is matched', () => {
  for (const message of [
    'send PO 341',
    'Send PO 341',
    'send po-341',
    'send PO#341',
    'email PO 341',
    'send PO TEST-PILOT-001',
    'resend PO 341',
    'send PO 341 to the factory',
  ]) {
    assert.deepEqual(matchActionIntent(message), { capability: 'send_po_email', target: message.toLowerCase().includes('test-pilot') ? 'test-pilot-001' : '341' }, message);
  }
});

test('a question is never an action, however it is phrased', () => {
  for (const message of [
    'what happened when we sent PO 341?',
    'why was PO 341 not sent?',
    'should I send PO 341 now?',
    'which POs still need sending?',
    'list the POs waiting to be emailed',
    'check whether PO 341 was sent',
    'summarise what we sent this week',
    'compare PO 341 and PO 342 before sending',
  ]) {
    assert.equal(matchActionIntent(message), null, message);
  }
});

test('anything that would need a judgment falls through', () => {
  for (const message of [
    'draft the email for PO 341',          // drafting is not sending
    'send PO 341 but change the subject',  // an edit
    'cancel the email for PO 341',
    'send PO 341 and PO 342',              // two things
    'send PO 341 to orders@factory.example', // a recipient of their own
    'send PO 341. then mark it received',  // two instructions
    'send the PO to the factory',          // no purchase order named
    'send po email',
    'send it',
  ]) {
    assert.equal(matchActionIntent(message), null, message);
  }
});

test('a message with no send in it is not an action', () => {
  assert.equal(matchActionIntent('PO 341'), null);
  assert.equal(matchActionIntent('units on PO 341'), null);
  assert.equal(matchActionIntent(''), null);
  assert.equal(matchActionIntent(null), null);
});

test('a long message is not a one-line instruction', () => {
  const long = `send PO 341 ${'because '.repeat(30)}`;
  assert.equal(matchActionIntent(long), null);
});

// Several records, ONE instruction. This is the only shape where a bare "and"
// is part of the ask rather than a second instruction, and it is safe because
// of the pattern and not a judgment: the whole message must match start to
// end, every item in the list must carry a digit, and the value may hold no
// conjunction of its own.
test('one verb over a list of records is one instruction', () => {
  assert.deepEqual(matchActionIntent('mark POs 341, 342 and 344 as shipped'), {
    capability: '',
    noun: 'po',
    targets: ['341', '342', '344'],
    inputs: { value: 'shipped' },
  });
  assert.deepEqual(matchActionIntent('move purchase orders 341 and 342 to shipped'), {
    capability: '',
    noun: 'purchase order',
    targets: ['341', '342'],
    inputs: { value: 'shipped' },
  });
});

test('a second instruction beside the list is not matched', () => {
  assert.equal(matchActionIntent('mark POs 341 and 342 as shipped and tell the factory'), null);
  assert.equal(matchActionIntent('mark PO 341 as sent and email the factory'), null);
});

// The list may be long, because a person wrote it out; prose may not.
test('the wider cap is for the list and nothing else', () => {
  const refs = (n) => Array.from({ length: n }, (_, i) => `TP-${1000 + i}`).join(', ');
  const many = `mark POs ${refs(25)} as shipped`;
  assert.ok(many.length > 160, 'the fixture has to be past the one-line cap');
  assert.equal(matchActionIntent(many)?.targets.length, 25);
  assert.equal(matchActionIntent(`mark POs ${refs(26)} as shipped`), null,
    'past the cap of 25 records it is a question, not a card');
  const prose = `send PO 341 ${'because '.repeat(30)}`;
  assert.ok(prose.length > 160 && prose.length < 320);
  assert.equal(matchActionIntent(prose), null, 'a long single instruction is still not one');
});

// ── the verdict on a card that is already waiting ──────────────────────────
//
// A false positive here RUNS a write nobody asked for, so these tests are
// mostly messages that must NOT be read as a verdict. The caller adds the
// other two guards: exactly one card of this person's own waiting, and the
// database re-checking the approver.

test('a message that is nothing but a yes is an approval', () => {
  for (const message of [
    'approved', 'Approved', 'approve', 'yes', 'Yes!', 'yep', 'yeah',
    'confirm', 'confirmed', 'do it', 'do it now', 'send it', 'go ahead',
    'go for it', 'run it', 'looks good', 'lgtm', 'please do', 'go', 'Go.',
    'ok approve', 'okay approved', 'yes please', 'approved thanks',
  ]) {
    assert.deepEqual(matchCardVerdict(message), { verdict: 'approve' }, message);
  }
});

test('a message that is nothing but a no cancels', () => {
  for (const message of [
    'no', 'No.', 'nope', 'cancel', 'cancel it', 'cancel that', "don't",
    'do not', 'stop', 'never mind', 'nevermind', 'discard', 'drop it',
    'not now', 'no thanks',
  ]) {
    assert.deepEqual(matchCardVerdict(message), { verdict: 'cancel' }, message);
  }
});

test('a verdict with a second purpose in it is not a verdict', () => {
  for (const message of [
    'yes and email the factory',
    'yes, send it to the factory',
    'approved but change the quantity first',
    'yes then mark it sent',
    'approved; also send PO 342',
    'no, use the other vendor',
  ]) {
    assert.equal(matchCardVerdict(message), null, message);
  }
});

test('a message that merely CONTAINS a yes is not a verdict', () => {
  for (const message of [
    'approved the budget yesterday what were sales last week',
    'which ever is available',
    'is this approved?',
    'who approved it',
    'yes it looks like the totals are wrong on the margin report',
    'send PO 341',
    'mark PO 341 as sent',
    'go to the attribution page',
  ]) {
    assert.equal(matchCardVerdict(message), null, message);
  }
});

test('an address in the message is never a bare verdict', () => {
  assert.equal(matchCardVerdict('yes orders@factory.example'), null);
});

test('nothing at all is not a verdict', () => {
  for (const message of ['', '   ', null, undefined]) {
    assert.equal(matchCardVerdict(message), null, String(message));
  }
});

// The whole safety of this matcher is that it matches the ENTIRE message. A
// pattern that can match part of one would read "approved the budget
// yesterday, what were sales?" as an approval and run a write.
test('each verdict pattern must match the whole message', () => {
  for (const [name, re] of Object.entries(CARD_VERDICT_PATTERNS)) {
    const src = re.source;
    assert.ok(src.startsWith('^'), `${name} is not anchored at the start`);
    assert.ok(src.endsWith('$'), `${name} is not anchored at the end`);
  }
});

// A TYPO IS STILL A VERDICT -- live, 2026-12-07: "approe" went to the model,
// cost a round, and came back with an apology about a button that does not
// exist. Only a single word, only five letters or more, and only one edit (or
// one transposition) away, so the SHORT verdicts stay exact.
test('a single word one typo away from a long verdict still settles the card', () => {
  for (const message of ['approe', 'aprove', 'approvee', 'aprpove', 'Approed', 'confrim', 'confirmd']) {
    assert.deepEqual(matchCardVerdict(message), { verdict: 'approve' }, message);
  }
  for (const message of ['cancl', 'cancell', 'cnacel', 'canccel', 'discrd', 'nevermnd']) {
    assert.deepEqual(matchCardVerdict(message), { verdict: 'cancel' }, message);
  }
});

test('the short verdicts are never matched loosely', () => {
  // "go", "no", "ok" and "yes" have dozens of ordinary words one edit away, so
  // a typo of one of them is NOT a verdict -- it goes to the model, which is
  // what happens today and costs a round, not a write.
  for (const message of ['got', 'not', 'gos', 'nos', 'yess', 'oks', 'yeo', 'noe']) {
    assert.equal(matchCardVerdict(message), null, message);
  }
});

// THE GUARD THAT MAKES THE LOOSE MATCH SAFE: every word it forgives a typo in
// is six letters or more. "go", "no", "ok" and "yes" have dozens of ordinary
// words one edit away -- "got", "not", "oks", "yes"/"yet" -- so a short word
// must never be added to those lists, and this is what says so.
test('nothing short is ever matched loosely', () => {
  for (const word of [...FUZZY_APPROVE, ...FUZZY_DECLINE]) {
    assert.ok(word.length >= 6, `${word} is too short to forgive a typo in`);
  }
});

test('an ordinary word is not a typo of a verdict', () => {
  for (const message of [
    'please', 'thanks', 'update', 'delete', 'remove', 'change', 'create', 'sales',
    'report', 'status', 'invoice', 'refresh', 'tomorrow', 'whatever', 'candle', 'console',
    // TWO edits away, which is never a typo worth RUNNING A WRITE for: a
    // person asking about "approval" or whether something "conforms" is
    // asking a question, not settling the card in front of them.
    'approval', 'conforms', 'discount',
  ]) {
    assert.equal(matchCardVerdict(message), null, message);
  }
});

// REVIEW FINDING, cycle 1 of PR #1595, and it was real: "conform" is one
// letter from "confirm", so the loose path approved a waiting card for anyone
// who typed an ordinary word. These three tests are the fix's whole guarantee.
test('an ordinary English word one edit from a verdict settles nothing', () => {
  for (const message of REAL_WORD_NEIGHBOURS) {
    assert.equal(matchCardVerdict(message), null, message);
  }
  // Named individually too, so deleting an entry from the generated list
  // cannot quietly delete its test with it.
  for (const message of ['conform', 'conformed', 'cancer', 'discord', 'chancel', 'approver']) {
    assert.equal(matchCardVerdict(message), null, message);
    assert.equal(matchCardVerdict(message.toUpperCase()), null, message);
  }
});

test('the refusal list is complete only for THIS vocabulary', () => {
  // REAL_WORD_NEIGHBOURS was generated from these exact nine words. If this
  // assertion fails, the vocabulary changed and the list must be regenerated
  // (the recipe is in the comment above it) -- a new word brings its own
  // ordinary-English neighbours with it.
  assert.deepEqual(
    [...FUZZY_APPROVE, ...FUZZY_DECLINE].slice().sort(),
    ['approve', 'approved', 'cancel', 'canceled', 'cancelled', 'confirm', 'confirmed',
      'discard', 'nevermind'],
  );
  for (const word of REAL_WORD_NEIGHBOURS) {
    assert.ok(!FUZZY_APPROVE.includes(word) && !FUZZY_DECLINE.includes(word), word);
  }
});

test('a real typo is still forgiven', () => {
  // The point of the route. Each of these is a misspelling, not a word.
  for (const message of ['approe', 'aprove', 'approvee', 'aprpove', 'confrim', 'cnfirm']) {
    assert.deepEqual(matchCardVerdict(message), { verdict: 'approve' }, message);
  }
  for (const message of ['cancl', 'cnacel', 'discrd', 'nevermnd']) {
    assert.deepEqual(matchCardVerdict(message), { verdict: 'cancel' }, message);
  }
});

test('a typo inside a longer message is still not a verdict', () => {
  for (const message of [
    'approe the other one', 'cancl that and send PO 341', 'did you aprove it?',
    'please aprove', 'i think approe', 'aprove it',
  ]) {
    assert.equal(matchCardVerdict(message), null, message);
  }
});

// "the latest PO" (2026-12-08). The card IS the draft: nothing goes out
// until it is pressed, so drafting and sending raise the same card.
test('the newest purchase order can be asked for by that word, as the whole message only', () => {
  for (const message of [
    'Draft email for latest po',
    'send the latest PO',
    'email the newest purchase order to the factory',
    'please send our most recent PO.',
    'queue the last PO email',
  ]) {
    assert.deepEqual(matchActionIntent(message), { capability: 'send_po_email', target: 'latest' }, message);
  }
  for (const message of [
    'what was in the latest PO?',
    'did we send the latest PO?',
    'send the latest PO and mark it shipped',
    'send the latest PO to orders@factory.example',
    'draft the latest PO but change the subject',
    'the latest PO',
    'send the latest report',
  ]) {
    assert.equal(matchActionIntent(message), null, message);
  }
});

test('plain tasks stay in SILO, not a connected tracker', () => {
  const q = "create a task that says test from silo beacon.";
  assert.deepEqual(matchNativeTask(q + "\n\nWhat the person sees on SILO's Today page (visible context):"), { capability: 'create_silo_task', target: 'test from silo beacon' });
  assert.equal(matchNativeTask('create a task Follow up in Linear'), null);
  assert.equal(matchNativeTask('create task Follow up in Our Custom Tracker'), null);
  assert.equal(matchNativeTask('create a task tracker for launches'), null);
  assert.equal(matchNativeTask('create a task called follow up assigned to Brett'), null);
  assert.equal(matchNativeTask('what has Brett been working on?'), null);
});
