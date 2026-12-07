// What may skip the model, and -- far more important -- what may not.
//
// The matcher exists to make a plain send free. Every false positive here
// would answer a QUESTION with an action card, so the tests are mostly
// messages that must fall through to the ordinary answer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchActionIntent } from './action-intent-lib.mjs';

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
