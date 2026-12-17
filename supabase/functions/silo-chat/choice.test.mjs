// Invoked by silo-chat-tests.yml; include the Gmail destination guard.
import './gmail-recipient.test.mjs';
// Setup is a pick (choice-lib.mjs). Run: node --test choice.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedValues, matchAllowed, fitToAllowed, argumentNoun, cleanChoice } from './choice-lib.mjs';

const SCHEMA = {
  properties: {
    team: { type: 'string', enum: ['SIL', 'Design', 'Design Ops'] },
    title: { type: 'string' },
    priority: { type: 'string', oneOf: [{ const: 'High' }, { const: 'Low' }] },
    workspace: { type: 'string', enum: ['Main'] },
    count: { type: 'number', enum: [1, 2] },
  },
  required: ['team', 'title', 'workspace'],
};

test('only a list of plain strings counts as the app limiting a value', () => {
  assert.deepEqual(allowedValues(SCHEMA.properties.team), ['SIL', 'Design', 'Design Ops']);
  assert.deepEqual(allowedValues(SCHEMA.properties.priority), ['High', 'Low']);
  assert.equal(allowedValues(SCHEMA.properties.title), null);
  assert.equal(allowedValues(SCHEMA.properties.count), null);
  assert.equal(allowedValues({ anyOf: [{ type: 'string' }, { type: 'null' }] }), null);
});

test('a value is matched to the one allowed value it can mean, and to none when it could mean two', () => {
  const teams = ['SIL', 'Design', 'Design Ops'];
  assert.equal(matchAllowed('SIL', teams), 'SIL');
  assert.equal(matchAllowed('sil', teams), 'SIL');
  assert.equal(matchAllowed('Silo', teams), 'SIL', 'the live failure: "Silo" for a team called SIL');
  assert.equal(matchAllowed('design-ops', teams), 'Design Ops');
  assert.equal(matchAllowed('Design', teams), 'Design', 'an exact value is never widened to a longer one');
  assert.equal(matchAllowed('des', teams), null, 'two fit');
  assert.equal(matchAllowed('Marketing', teams), null);
  assert.equal(matchAllowed('s', ['S1', 'S2']), null);
  assert.equal(matchAllowed('', teams), null);
});

test('a card goes out carrying the app\'s own spelling, and says what was changed', () => {
  const out = fitToAllowed({ team: 'Silo', title: 'Fix it' }, SCHEMA);
  assert.equal(out.choice, null);
  assert.deepEqual(out.arguments, { team: 'SIL', title: 'Fix it', workspace: 'Main' });
  assert.deepEqual(out.taken, [
    { argument: 'team', from: 'Silo', to: 'SIL', only: false },
    { argument: 'workspace', from: null, to: 'Main', only: true },
  ]);
});

test('a value the app will refuse, or a required one nobody gave, is a choice and not a card', () => {
  assert.deepEqual(fitToAllowed({ team: 'Marketing', title: 'x' }, SCHEMA).choice,
    { argument: 'team', given: 'Marketing', options: ['SIL', 'Design', 'Design Ops'] });
  assert.deepEqual(fitToAllowed({ title: 'x' }, SCHEMA).choice,
    { argument: 'team', given: null, options: ['SIL', 'Design', 'Design Ops'] });
});

test('an optional limited value that was not given is left alone, and free text is never touched', () => {
  const out = fitToAllowed({ team: 'SIL', title: 'design ops' }, SCHEMA);
  assert.deepEqual(out.arguments, { team: 'SIL', title: 'design ops', workspace: 'Main' });
  assert.equal('priority' in out.arguments, false);
  assert.deepEqual(fitToAllowed({ a: 1 }, null), { arguments: { a: 1 }, taken: [], choice: null });
  assert.deepEqual(fitToAllowed({ a: 1 }, { properties: {} }).arguments, { a: 1 });
});

test('the input is not changed in place', () => {
  const args = { team: 'Silo', title: 't' };
  fitToAllowed(args, SCHEMA);
  assert.deepEqual(args, { team: 'Silo', title: 't' });
});

test('an argument reads as a noun a person would use', () => {
  assert.equal(argumentNoun('team_id'), 'team');
  assert.equal(argumentNoun('boardId'), 'board');
  assert.equal(argumentNoun('label_ids'), 'label');
  assert.equal(argumentNoun('id'), 'option');
});

test('a choice is two to six distinct options with a question, or it is nothing', () => {
  assert.deepEqual(cleanChoice({ question: 'Which team?', options: ['SIL', 'Design', 'sil'] }),
    { question: 'Which team?', options: [{ label: 'SIL', ask: 'SIL' }, { label: 'Design', ask: 'Design' }] });
  assert.deepEqual(cleanChoice({ question: 'Which?', options: [{ label: 'A', ask: 'use A' }, { label: 'B' }] }).options,
    [{ label: 'A', ask: 'use A' }, { label: 'B', ask: 'B' }]);
  assert.equal(cleanChoice({ question: 'Which?', options: ['only'] }), null, 'one option is taken, not asked');
  assert.equal(cleanChoice({ question: 'Which?', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }), null);
  assert.equal(cleanChoice({ question: '', options: ['a', 'b'] }), null);
  assert.equal(cleanChoice({}), null);
  assert.equal(cleanChoice({ question: 'Q\u0000?', options: ['a\u001b', 'b'] }).question, 'Q ?');
});
