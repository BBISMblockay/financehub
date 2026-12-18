import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNativeCapabilitySection, listNativeCapabilityGuidance } from './native-capability-catalog.mjs';

test('purchase order draft and actual email are different, and neither claims success', () => {
  const po = buildNativeCapabilitySection('Can you create a draft PO from that?');
  assert.match(po, /po-builder\.html/);
  assert.match(po, /not the approval card/);
  assert.doesNotMatch(po, /\n- Email an existing purchase order/);
  const mail = buildNativeCapabilitySection('Email PO 341');
  assert.match(mail, /\n- Email an existing purchase order/);
  assert.doesNotMatch(mail, /\n- Create or edit/);
});

test('money operations only point to their existing native review screens', () => {
  assert.match(buildNativeCapabilitySection('Forward this to Melio'), /request_manager\.html/);
  assert.match(buildNativeCapabilitySection('Draft a customer invoice'), /invoicing\.html/);
  assert.match(buildNativeCapabilitySection('Send a customer invoice'), /recipient and sending readiness/);
  assert.equal(buildNativeCapabilitySection('Draft a vendor invoice'), '');
  assert.equal(buildNativeCapabilitySection('Pay this bill right now'), '');
});

test('generic requests and incidental Today monitoring context do not add prompt weight', () => {
  assert.equal(buildNativeCapabilitySection('What were online sales last week?'), '');
  assert.equal(buildNativeCapabilitySection("Why?\n\nWhat the person sees on SILO's Today page: create a PO draft"), '');
  assert.equal(buildNativeCapabilitySection(null), '');
});

test('help and chat share stable, non-authorizing entries across suites', () => {
  const rows = listNativeCapabilityGuidance();
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
  assert.ok(rows.length >= 8);
  assert.ok(rows.every(row => /^https:\/\/get-silo\.com\/v[23]\//.test(row.href) && !('match' in row)));
  rows[0].href = 'https://example.test';
  assert.notEqual(listNativeCapabilityGuidance()[0].href, rows[0].href);
  assert.match(buildNativeCapabilitySection('Schedule this report weekly'), /distinct from a private build/);
});
