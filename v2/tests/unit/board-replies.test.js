/* What counts as a vendor's answer, and which day it gives (v2/board-replies.mjs). */
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { arrivalIn, names, namesAnother, matchReply } = await import(pathToFileURL(path.join(__dirname, '../../board-replies.mjs')));
  const SENT = '2026-12-22T10:00:00Z';
  for (const [words, day] of [
    ['It will arrive Jan 19.', '2027-01-19'], ['ETA 2027-01-19', '2027-01-19'], ['PO-7 arriving 19 January', '2027-01-19'],
    ['We ship Jan 5. ETA is January 19th, 2027.', '2027-01-19'],
    ['Ships Jan 10, arrives Jan 19', null], ['Arrives 1/19', null], ['It will not arrive Jan 5', null],
    ['Arrives Jan 19. Delivery Jan 20.', null], ['We ship Jan 5.', null], ['Arrives Feb 30', null], ['Thanks!', null], ['It arrived 2026-11-01.', null],
  ]) assert.equal(arrivalIn(words, SENT), day, words);
  assert.ok(names('about PO-7, hi', 'PO-7'));
  for (const near of ['PO-70', 'PO-7-B', 'XPO-7']) assert.ok(!names(near, 'PO-7'), near);

  const w = { from: ['mia@harbor.example'], names: ['PO-7'], since: SENT };
  const m = (snippet, more) => ({ messages: [{ subject: 'Re: PO-7', snippet, sender: 'mia@harbor.example', date: '2026-12-23T10:00:00Z', ...more }] });
  assert.equal(matchReply([m('Arrives Jan 19'), m('Arrives Jan 25', { date: '2026-12-23T12:00:00Z' })], w).date, '2027-01-25', 'the newest');
  assert.equal(matchReply([m('ok. On Mon, Dec 21 Acme wrote: PO-7 arrives Jan 5')], w).words, 'ok.', 'what was quoted back is not the answer');
  assert.equal(matchReply([m('Arrives Jan 19', { viewUrl: 'javascript:alert(1)' })], w).url, '', 'only a link into the mailbox');
  assert.equal(matchReply([m('x', { sender: 'Mia mia@harbor.example.evil.test' })], w), null);
  assert.equal(matchReply([m('PO-70 arrives Jan 19')], w).date, null, 'another order in the same thread, wherever it is');
  assert.equal(matchReply([m('PO-7 arrives Jan 19')], w).date, '2027-01-19');
  for (const [words, own, known, other] of [
    ['Order 341 arrives', 'PO-7', [], true], ['PO #70 arrives', 'PO-7', [], true], ['PO 7 arrives', 'PO-7', [], false], ['order 7 arrives', 'PO-7', [], false],
    ['Your order arrives in 2 boxes', 'PO-7', [], false], ['Fall Tees arrives', 'Spring Caps', ['Fall Tees', 'Spring Caps'], true], ['Spring Caps arrives', 'Spring Caps', ['Fall Tees', 'Caps'], false],
    ['FW26-12 arrives', 'FW26-7', [], true]]) assert.equal(namesAnother(words, [own], known), other, words + ' for ' + own);
  // As Gmail gives a reply back: a signature, and the whole order quoted under it.
  const real = { from: ['mia.harbor@gmail.com'], names: ['FALL-001'], since: '2026-12-23T17:50:42.75+00:00' };
  const gave = (sender) => [{ messages: [{ sender: 'buyer@acme.example', date: '2026-12-23T17:50:41Z', subject: 'Acme FALL-001 · ship by 04 Jan 2027', snippet: 'Hi Mia, FALL-001 expected 23 Dec 2026' },
    { sender, date: '2026-12-23T17:52:09Z', subject: 'Re: Acme FALL-001 · 12 units · ship by 04 Jan 2027',
      snippet: 'Got it. FALL-001 will arrive January 8, 2027 Mia Harbor mia.harbor@gmail.com 555 010 9499 (cell) On Wed, Dec 23, 2026 at 9:50 AM Buyer &lt;buyer@acme.example&gt; wrote: Hi Mia, FALL-003 expected 30 Dec 2026' }] }];
  for (const sender of ['mia.harbor@gmail.com', 'miaharbor@gmail.com', 'Mia Harbor <Mia.Harbor@gmail.com>']) assert.equal((matchReply(gave(sender), real, ['FALL-002', 'FALL-003']) || {}).date, '2027-01-08', sender);
  assert.equal(matchReply(gave('mia.harbor2@gmail.com'), real), null);
  assert.equal(matchReply([m('Arrives Jan 19', { sender: 'm.ia@harbor.example' })], w), null, 'dots count everywhere else');
  assert.equal(matchReply(undefined, w), null);
  console.log('board-replies: ok');
})().catch((e) => { console.error(e); process.exit(1); });
