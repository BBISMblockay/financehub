// Next steps as buttons (next-chips-lib.mjs). Run: node --test next-chips.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { takeNextSteps, NEXT_STEPS_RULE, NEXT_LABEL_MAX, NEXT_ONLY_ANSWER, NOTHING_TO_SAY } from './next-chips-lib.mjs';

const block = (...lines) => ['```silo-next', ...lines, '```'].join('\n');

test('the block leaves the answer and becomes at most two steps', () => {
  const out = takeNextSteps(`Not yet. Resend sends purchase-order emails here.\n\n${block(
    'Schedule a report email | schedule the weekly sales report to email me every Monday',
    'Send a queued PO | send the queued PO email',
    'A third | a third thing',
  )}`);
  assert.equal(out.text, 'Not yet. Resend sends purchase-order emails here.');
  assert.deepEqual(out.steps, [
    { label: 'Schedule a report email', ask: 'schedule the weekly sales report to email me every Monday' },
    { label: 'Send a queued PO', ask: 'send the queued PO email' },
  ]);
});

test('an answer with no block is untouched', () => {
  const text = 'Sales were $55,463.\n\n```sql\nselect 1\n```';
  assert.deepEqual(takeNextSteps(text), { text, steps: [] });
});

test('a step that sends the person somewhere, or hands them a link, is dropped', () => {
  for (const line of [
    'Open Integrations | go to the Integrations page and reconnect',
    'Reconnect | sign in to Gmail again',
    'See it | https://example.com/thing',
    'Ask your admin | ask your admin to enable it',
    'Paste the id | paste the message id here',
  ]) {
    assert.deepEqual(takeNextSteps(`No.\n${block(line)}`).steps, [], line);
  }
});

test('a label too long to be a button, an empty line and a repeat are dropped', () => {
  const out = takeNextSteps(`Ok.\n${block(
    `${'x'.repeat(NEXT_LABEL_MAX + 1)} | do the thing`,
    '',
    '- Forward it | forward the Dec 7 invoice to me',
    'Forward again | Forward the Dec 7 invoice to me',
    ' | ',
  )}`);
  assert.deepEqual(out.steps, [{ label: 'Forward it', ask: 'forward the Dec 7 invoice to me' }]);
});

test('a line with no bar is both the label and the request', () => {
  assert.deepEqual(takeNextSteps(`Ok.\n${block('Show last week by channel')}`).steps,
    [{ label: 'Show last week by channel', ask: 'Show last week by channel' }]);
});

test('a workspace it is off for gets the block stripped and no buttons', () => {
  const out = takeNextSteps(`Ok.\n${block('Do it | do it')}`, { allow: false });
  assert.deepEqual(out, { text: 'Ok.', steps: [] });
});

test('control characters cannot ride a label, and an unclosed block still leaves the answer', () => {
  const out = takeNextSteps('Ok.\n```silo-next\nDo\u0000 it\u001b[31m | do it');
  assert.equal(out.text, 'Ok.');
  assert.deepEqual(out.steps, [{ label: 'Do it [31m', ask: 'do it' }]);
});

// Review, cycle 1: the block-only path stripped the fences and showed the raw
// `label | request` line as the answer, with no button.
test('an answer that is nothing but a block never shows the block: the buttons stay, under one plain line', () => {
  const out = takeNextSteps(block('Send a queued PO | send the queued PO email'));
  assert.equal(out.text, NEXT_ONLY_ANSWER);
  assert.deepEqual(out.steps, [{ label: 'Send a queued PO', ask: 'send the queued PO email' }]);
  for (const result of [
    out,
    takeNextSteps(block('Send a queued PO | send the queued PO email'), { allow: false }),
    takeNextSteps(block('Open settings | go to the Integrations page')),
    takeNextSteps('```silo-next\nDo it | do it'),
  ]) {
    assert.doesNotMatch(result.text, /silo-next|```|\|/, 'the block reached the person as text');
    assert.ok(result.text.trim(), 'an empty bubble');
  }
  assert.equal(takeNextSteps(block('Open settings | go to the Integrations page')).text, NOTHING_TO_SAY);
  assert.deepEqual(takeNextSteps(block('Do it | do it'), { allow: false }), { text: NOTHING_TO_SAY, steps: [] });
});

test('the rule tells the model the exact form this file reads', () => {
  assert.match(NEXT_STEPS_RULE, /```silo-next/);
  assert.match(NEXT_STEPS_RULE, /up to two/);
  const written = NEXT_STEPS_RULE.split('\n').slice(5, 8).join('\n');
  assert.equal(takeNextSteps(`Ok.\n${written}`).steps.length, 1, 'the example in the rule does not parse');
});
