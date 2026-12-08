// Which requests may skip the database map, and -- more important -- which
// may not. Every "full" case here is a request that would have been answered
// worse, not just differently, without the map in front of it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { classifyRequestMode, MAX_ACTION_CHARS } from './request-mode-lib.mjs';

const LABELS = ['Linear', 'monday.com', 'Gmail'];
const ask = (question, over = {}) => classifyRequestMode({
  question, connectionLabels: LABELS, ...over,
});

test('a one-line outward instruction skips the map', () => {
  for (const q of [
    'Create a Linear issue titled "Typed approval test" in our SILO board',
    'create task PILOT-TRACKER-001 in Linear',
    'okay send to monday as task',
    'draft a forward of these to blake@example.com',
    'add a ticket for the broken export',
    // No system named and none needed: an address is the target.
    'forward that to blake@example.com',
  ]) {
    assert.equal(ask(q).mode, 'action', q);
  }
});

test('anything about the business keeps the map', () => {
  // Each of these ran SQL in the measured corpus, or plainly would.
  for (const q of [
    'What were sales last week?',
    'Top 5 products by revenue this month?',
    'send PO TEST-PILOT-001 through Resend from po@get-silo.com',
    'Ask SILO to forward that Dec 7 FedEx invoice to blake@example.com',
    'create a task for every SKU below reorder point',
    'add up the spend for last month and send it to monday',
    'file a ticket for each product that is out of stock',
    'make a report of open tasks',
  ]) {
    assert.equal(ask(q).mode, 'full', q);
  }
});

test('a quantifier over records nobody has named keeps the map', () => {
  // REVIEW FINDING on #1599, and it was real. The earlier version excluded
  // "for every SKU below reorder point" and "for each product that is out of
  // stock" only because those happen to name business words -- an accident.
  // The list has to be FOUND before anything can be created from it, and
  // finding it is exactly what this mode gave up.
  for (const q of [
    'create a task for each pending return in SILO',
    'create a ticket for every broken export',
    'file an issue for all the failed syncs',
    'send a message to each person on the launch',
  ]) {
    assert.equal(ask(q).mode, 'full', q);
    assert.equal(ask(q).reason, 'enumerates', q);
  }
});

test('a statement about what happened is not an instruction', () => {
  // Both of these are real messages from the replay. Each carries an outward
  // verb and a target and asks for nothing; answering either well needs the
  // map or the action record.
  for (const q of [
    'To be clear you did create and I approved card to send that to linear.',
    'You can see in our shopify API that the products are in there just in draft mode',
    'we already sent that to monday',
  ]) {
    assert.equal(ask(q).mode, 'full', q);
    assert.equal(ask(q).reason, 'statement', q);
  }
});

test('a question is never an instruction', () => {
  for (const q of [
    'Can find existing tasks?',
    'What can you do with mcp',
    'how do i create a task in Linear',
    'should I file an issue for this',
  ]) {
    assert.equal(ask(q).mode, 'full', q);
  }
});

test('a long message is an analysis, whatever words it contains', () => {
  const long = `create a task about this ${'x'.repeat(MAX_ACTION_CHARS)}`;
  assert.ok(long.length > MAX_ACTION_CHARS);
  assert.equal(ask(long).mode, 'full');
  assert.equal(ask(long).reason, 'too_long');
});

test('the mode is off unless the workspace can actually act', () => {
  const q = 'create task PILOT-TRACKER-001 in Linear';
  // The caller passes labels only when the prompt is offering those
  // connections, so an empty list IS "this workspace cannot act".
  assert.equal(classifyRequestMode({ question: q, connectionLabels: [] }).mode, 'full');
  assert.equal(ask(q, { workflow: { kind: 'product_concept' } }).mode, 'full');
  assert.equal(ask(q, { conceptsEnabled: true }).mode, 'full');
});

test('the vendor list is DATA, never a name in this file', () => {
  // A workspace that connected something else entirely routes on ITS labels.
  const labels = ['Height', 'Shortcut'];
  assert.equal(classifyRequestMode({
    question: 'create a Height item for the broken export', connectionLabels: labels,
  }).mode, 'action');
  // And a workspace that has not connected Linear does not route on the word
  // "Linear" alone -- but "task" is a generic object, so this one still
  // routes. The point of the test is that nothing in the source knows the
  // name of any vendor: grep it and see.
  const source = readSource();
  for (const vendor of ['linear', 'monday', 'gmail', 'jira', 'asana', 'slack', 'notion', 'shopify']) {
    assert.ok(!new RegExp(`['"\`]?\\b${vendor}\\b`, 'i').test(stripComments(source)),
      `${vendor} is named in the code, not taken from the workspace's data`);
  }
});

function readSource() {
  return readFileSync(new URL('./request-mode-lib.mjs', import.meta.url), 'utf8');
}

function stripComments(src) {
  return src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}
