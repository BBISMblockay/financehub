'use strict';
// The board's own contracts, with no browser: the shape of what it will run,
// the shape of what it will draw, and the one guard on a link that arrives
// from a table row. The browser suite runs the real page beside this.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
vm.runInNewContext(
  fs.readFileSync(path.resolve(__dirname, '../../today-board.js'), 'utf8'),
  { window, document: { createElement: () => ({ style: {}, classList: { add() {} }, appendChild() {}, addEventListener() {}, setAttribute() {} }) } });

const api = window.SiloTodayBoard;
assert.ok(api && api.boot, 'the page needs a boot');
const { SUITES, REQUIRED, HREF_OK, keeps, fill, state } = api._internals;

// ---------------------------------------------------------------- the suites
// Joined rather than deepEqual: these values cross a vm context, so their
// Array is a different Array and a strict deep compare of two identical lists
// fails for a reason that has nothing to do with the board.
assert.equal(SUITES.map((s) => s.key).join(','), 'owner,marketing,finance,purchasing',
  'exactly the four suites the migration CHECK allows');
// Blake, 2026-12-11: "If all same just call it more suite orn department and
// say hello Jenny." So the switcher names the DEPARTMENT, and 'finance' reads
// as the thing the people in it actually do.
assert.equal(SUITES.find((s) => s.key === 'finance').label, 'Accounts payable');
SUITES.forEach((s) => assert.ok(/^[A-Z]/.test(s.label), 'a suite label is a name, not a key'));

// --------------------------------------------------------- the kind contract
assert.equal(Object.keys(REQUIRED).sort().join(','), 'bars,lead,numbers,queue,quiet');
// A block is drawn only when the first row carries every column its kind
// promises. A half-drawn block is how a board starts lying, so the test for
// this is "it is skipped", not "it renders blanks".
assert.equal(keeps('lead', []), false, 'no rows is not a block');
assert.equal(keeps('lead', [{ headline: 'a', detail: 'b' }]), true);
assert.equal(keeps('lead', [{ headline: 'a' }]), false, 'a lead with no detail is skipped');
// A queue row must be able to open the record it belongs to: that is the
// claim that this board is a second door and not a second version of the
// truth. A row with no way in is not a row this page may draw.
assert.equal(keeps('queue', [{ title: 'a', detail: 'b', record: 'c', open_label: 'Open', open_href: '/v2/x.html' }]), true);
assert.equal(keeps('queue', [{ title: 'a', detail: 'b' }]), false, 'no record and no way in');
assert.equal(keeps('queue', [{ title: 'a', detail: 'b', record: 'c', open_label: 'Open' }]), false, 'a label with no href');
assert.equal(keeps('queue', [{ title: 'a' }]), false);
assert.equal(REQUIRED.queue.join(',').includes('open_href'), true,
  'the contract the comments promise is the contract that is enforced');
assert.equal(keeps('numbers', [{ label: 'a', value: '1' }]), true);
assert.equal(keeps('bars', [{ label: 'a', value: '1' }]), false, 'a bar needs its percentage');
assert.equal(keeps('bars', [{ label: 'a', value: '1', pct: 10 }]), true);
assert.equal(keeps('quiet', [{ label: 'a' }]), true);
// A null in a promised column is still an answer; a MISSING column is not.
assert.equal(keeps('lead', [{ headline: null, detail: null }]), true);
assert.equal(keeps('nosuchkind', [{ label: 'a' }]), true,
  'an unknown kind has no columns to promise; drawBlock is what refuses it');

// ------------------------------------------------------ the one substitution
// {{company}} is the ONLY thing the page puts into a declared query, and it
// will not put a value there that is not a uuid: a board that scoped itself
// to something a caller chose would not be scoped at all.
state.company = { id: '11111111-1111-1111-1111-111111111111' };
assert.equal(fill('select 1 from t where c = {{company}}'),
  "select 1 from t where c = '11111111-1111-1111-1111-111111111111'::uuid");
assert.equal(fill('select {{company}}, {{company}}').match(/::uuid/g).length, 2,
  'every occurrence is filled, not just the first');
for (const bad of [null, '', 'not-a-uuid', "11111111-1111-1111-1111-111111111111' or '1'='1",
  '11111111-1111-1111-1111-11111111111']) {
  state.company = bad === null ? null : { id: bad };
  assert.throws(() => fill('select 1 where c = {{company}}'), /active company/i,
    `a company id of ${JSON.stringify(bad)} must not reach a query`);
}
state.company = { id: '11111111-1111-1111-1111-111111111111' };

// --------------------------------------------------------------- the link
// open_href arrives from a table row, so it is matched rather than trusted.
for (const ok of ['/v2/request_manager.html', '/v2/launch-calendar.html',
  '/v2/po-builder.html?po_id=abc-123', '/v2/today.html?suite=finance']) {
  assert.equal(HREF_OK.test(ok), true, `${ok} is one of SILO's own pages`);
}
for (const no of ['javascript:alert(1)', 'https://example.com/v2/x.html',
  '//example.com/v2/x.html', '/v2/../pages/login.html', '/pages/login.html',
  '/v2/x.html"onmouseover="alert(1)', '/v2/x.html?a=<script>', 'data:text/html,x',
  ' /v2/x.html', '/v2/x.html ']) {
  assert.equal(HREF_OK.test(no), false, `${no} must not become a link`);
}

console.log('today-board unit checks passed');
