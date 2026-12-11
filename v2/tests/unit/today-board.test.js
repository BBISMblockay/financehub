'use strict';
// The board's own contracts, with no browser: the shape of what it will run,
// the shape of what it will draw, what the dock shows, and the one guard on a
// link that arrives from a table row. The browser suite runs the real page
// beside this.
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
const { REQUIRED, ORDER, HREF_OK, keeps, fill, shown, blocksOf, state } = api._internals;

// ------------------------------------------------------------- one job only
// Blake, 2026-12-11: "This page looks like just suite department lists."
// The four suites are gone from this file entirely -- not relabelled, not
// hidden behind a flag -- and the page draws a job's four kinds instead.
assert.equal(api._internals.SUITES, undefined, 'there are no suites left to switch between');
assert.equal(ORDER.join(','), 'decision,evidence,moved,quiet',
  'the decision leads, its evidence follows, then what moved, then the quiet line');

// --------------------------------------------------------- the kind contract
assert.equal(Object.keys(REQUIRED).sort().join(','), 'decision,evidence,moved,quiet');
// A block is drawn only when the first row carries every column its kind
// promises. A half-drawn block is how a board starts lying, so the test for
// this is "it is counted as broken", not "it renders blanks".
assert.equal(keeps('decision', []), false, 'no rows is not a block');
assert.equal(keeps('decision', [{ headline: 'a', tradeoff: 'b' }]), true);
assert.equal(keeps('decision', [{ headline: 'a' }]), false,
  'a decision with no trade-off is a fact, and a fact is not a decision');
assert.equal(keeps('evidence', [{ claim: 'a' }]), true);
assert.equal(keeps('evidence', [{ detail: 'a' }]), false, 'evidence with no claim');
assert.equal(keeps('evidence', [{ claim: 'a', detail: 'b', open_label: 'Open', open_href: '/v2/x.html' }]), true,
  'the way into the owning page is optional, because the claim is true without it');
assert.equal(keeps('moved', [{ label: 'a', value: '1' }]), true);
assert.equal(keeps('moved', [{ label: 'a' }]), false, 'what moved needs the number it moved by');
assert.equal(keeps('quiet', [{ label: 'a' }]), true);
// A null in a promised column is still an answer; a MISSING column is not.
assert.equal(keeps('decision', [{ headline: null, tradeoff: null }]), true);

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

// ------------------------------------------------------------------ the dock
// What the reader is shown is the query as the migration DECLARED it. The
// viewer's own company id adds nothing to a reader and putting it on the page
// invites somebody to copy it around.
assert.equal(shown('select 1 from t where c = {{company}}'),
  'select 1 from t where c = $company');
assert.ok(!shown('select {{company}}').includes('11111111'),
  'the dock never pastes the viewer\'s company id into the page');
assert.equal(shown('\n  select 1 where c = {{company}}\n'), 'select 1 where c = $company',
  'and it is trimmed, because a migration indents its SQL');

// --------------------------------------------------------------- the link
// open_href arrives from a table row, so it is matched rather than trusted.
for (const ok of ['/v2/request_manager.html', '/v2/launch-calendar.html',
  '/v2/inventory.html', '/v2/po-builder.html?po_id=abc-123']) {
  assert.equal(HREF_OK.test(ok), true, `${ok} is one of SILO's own pages`);
}
for (const no of ['javascript:alert(1)', 'https://example.com/v2/x.html',
  '//example.com/v2/x.html', '/v2/../pages/login.html', '/pages/login.html',
  '/v2/x.html"onmouseover="alert(1)', '/v2/x.html?a=<script>', 'data:text/html,x',
  ' /v2/x.html', '/v2/x.html ']) {
  assert.equal(HREF_OK.test(no), false, `${no} must not become a link`);
}

// -------------------------------------------------------- what the page reads
// Order is the page's, not the rows': a migration that ships a decision at
// slot 90 still draws it first, and a kind this page cannot draw never reaches
// it at all (so it is never counted as a check the page looked at either).
state.blocks = [
  { block_key: 'q', job_key: 'j', slot: 90, kind: 'quiet' },
  { block_key: 'e2', job_key: 'j', slot: 30, kind: 'evidence' },
  { block_key: 'd', job_key: 'j', slot: 99, kind: 'decision' },
  { block_key: 'e1', job_key: 'j', slot: 20, kind: 'evidence' },
  { block_key: 'm', job_key: 'j', slot: 10, kind: 'moved' },
  { block_key: 'old', job_key: 'j', slot: 5, kind: 'queue' },
  { block_key: 'other', job_key: 'other', slot: 10, kind: 'evidence' },
];
assert.equal(blocksOf('j').map((b) => b.block_key).join(','), 'd,e1,e2,m,q',
  'decision, evidence in slot order, what moved, then the quiet line');
assert.ok(!blocksOf('j').some((b) => b.kind === 'queue'),
  'a kind this page does not draw is never read');
assert.equal(blocksOf('other').map((b) => b.block_key).join(','), 'other',
  'and a block belongs to exactly one job');
state.blocks = null;

console.log('today-board unit checks passed');
