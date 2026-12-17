import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gmailNeedsRecipient } from './connections-lib.mjs';

test('Gmail proposed send asks for an address before creating a self-addressed card', () => {
  for (const to of ['me', ' myself ', ['ME'], ['ops@example.com', 'self'], [], null, '']) {
    assert.equal(gmailNeedsRecipient('Gmail', 'send_message', { to }), true, JSON.stringify(to));
  }
  assert.equal(gmailNeedsRecipient('gmail', 'send_message', { to: ['Blake <ops@example.com>'] }), false);
  assert.equal(gmailNeedsRecipient('Gmail', 'send_message', { to: ['ops@example.com'] }), false);
  assert.equal(gmailNeedsRecipient('Slack', 'send_message', { to: 'me' }), false);
  assert.equal(gmailNeedsRecipient('Gmail', 'get_message', { userId: 'me' }), false);
});
