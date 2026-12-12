'use strict';
// The board's own contracts, with no browser: the shape of what it will run,
// the shape of what it will draw, what the dock shows, and the one guard on a
// link that arrives from a table row. The browser suite runs the real page
// beside this.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// A localStorage the page can actually use: "what moved since you last
// looked" is remembered per browser, so the test needs a store to remember in.
const store = new Map();
const window = {
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  },
};
vm.runInNewContext(
  fs.readFileSync(path.resolve(__dirname, '../../today-board.js'), 'utf8'),
  { window, document: { createElement: () => ({ style: {}, classList: { add() {} }, appendChild() {}, addEventListener() {}, setAttribute() {} }) } });

const api = window.SiloTodayBoard;
assert.ok(api && api.boot, 'the page needs a boot');
const { REQUIRED, ORDER, HREF_OK, hrefOk, keeps, fill, shown, blocksOf, state } = api._internals;

// ------------------------------------------------------------- one job only
// Blake, 2026-12-11: "This page looks like just suite department lists."
// The four suites are gone from this file entirely -- not relabelled, not
// hidden behind a flag -- and the page draws a job's four kinds instead.
assert.equal(api._internals.SUITES, undefined, 'there are no suites left to switch between');
assert.equal(ORDER.join(','), 'decision,match,evidence,moved,quiet,followup,link',
  'the decision leads, the listings it asks you to confirm under it, its evidence follows, then what moved, the quiet line, where to go next, and last the hand-offs between them');

// --------------------------------------------------------- the kind contract
assert.equal(Object.keys(REQUIRED).sort().join(','), 'coverage,decision,evidence,followup,link,match,moved,quiet');
// Coverage is a contract like the others, and is NOT in the order a job is
// drawn in: it belongs to no job, so a job can never draw it by accident.
assert.equal(REQUIRED.coverage.join(','), 'area,checks,wired,asks,state');
assert.ok(!ORDER.includes('coverage'), 'coverage is found by its kind, never drawn inside a job');
assert.equal(keeps('coverage', [{ area: 'a', checks: '0', wired: '0', asks: '3', state: 'nothing is watching it' }]), true);
assert.equal(keeps('coverage', [{ area: 'a', checks: '0', wired: '0', state: 'x' }]), false,
  'a coverage row with no ask figure is a lens with a column renamed under it');
// A hand-off names the two checks it runs between and the state measured on
// it. A link row missing any of the three is a wire drawn between things the
// reader cannot see, so the block is counted broken rather than half-drawn.
assert.equal(REQUIRED.link.join(','), 'from_key,to_key,state');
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
assert.equal(keeps('followup', [{ label: 'a', open_href: '/v2/x.html' }]), true);
assert.equal(keeps('followup', [{ label: 'a' }]), false,
  'a follow-up with nowhere to go is not a follow-up');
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
// Every href goes through hrefOk: the pattern allows one folder down (Affiliate
// Studio lives at /v2/affiliates/index.html), and because a dot is a legal
// file-name character the dot-dot refusal is a second condition beside it.
for (const ok of ['/v2/request_manager.html', '/v2/launch-calendar.html',
  '/v2/inventory.html', '/v2/po-builder.html?po_id=abc-123', '/v2/affiliates/index.html']) {
  assert.equal(hrefOk(ok), true, `${ok} is one of SILO's own pages`);
}
for (const no of ['javascript:alert(1)', 'https://example.com/v2/x.html',
  '//example.com/v2/x.html', '/v2/../pages/login.html', '/v2/a/../../pages/login.html',
  '/v2/../../etc/x.html', '/pages/login.html', '/v2//x.html',
  '/v2/x.html"onmouseover="alert(1)', '/v2/x.html?a=<script>', 'data:text/html,x',
  ' /v2/x.html', '/v2/x.html ']) {
  assert.equal(hrefOk(no), false, `${no} must not become a link`);
}
assert.equal(HREF_OK.test('/v2/../pages/login.html'), true,
  'the pattern alone allows a dot-dot path -- which is exactly why hrefOk refuses it separately');

// -------------------------------------------------------------- audiences
// Blake, 2026-12-12: "Should be owner executive cant just be one person?" An
// audience is read off the jobs, in the order their first job sits, and a job
// with no audience reads as the owner's.
const { audiences, audienceOf, jobsOf, coverageBlock } = api._internals;
state.jobs = [
  { job_key: 'a', slot: 10, audience: 'owner', audience_label: 'Owner' },
  { job_key: 'b', slot: 20, audience: 'executive', audience_label: 'Executive' },
  { job_key: 'c', slot: 30, audience: 'owner', audience_label: 'Owner' },
  { job_key: 'd', slot: 40, audience: 'buying', audience_label: null },
  { job_key: 'e', slot: 50 },
];
assert.equal(audiences().map((a) => a.key + ':' + a.label).join(','),
  'owner:Owner,executive:Executive,buying:buying',
  'one pill per audience, in slot order, and an unlabelled one is shown under its own key rather than hidden');
assert.equal(audienceOf({}), 'owner', 'a job carrying no audience is the owner\'s');
assert.equal(jobsOf('owner').map((j) => j.job_key).join(','), 'a,c,e');
assert.equal(jobsOf('nobody').length, 0);
state.jobs = null;

// The coverage block is found by its KIND with no job on it -- a coverage row
// filed under a job is a job's block, not the lens.
state.blocks = [
  { block_key: 'x', job_key: 'j', kind: 'coverage' },
  { block_key: 'y', job_key: null, kind: 'evidence' },
  { block_key: 'z', job_key: null, kind: 'coverage' },
];
assert.equal(coverageBlock().block_key, 'z');
state.blocks = [{ block_key: 'x', job_key: 'j', kind: 'coverage' }];
assert.equal(coverageBlock(), null, 'no job-less coverage block, no lens');
state.blocks = null;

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
  { block_key: 'f', job_key: 'j', slot: 1, kind: 'followup' },
  { block_key: 'other', job_key: 'other', slot: 10, kind: 'evidence' },
];
assert.equal(blocksOf('j').map((b) => b.block_key).join(','), 'd,e1,e2,m,q,f',
  'decision, evidence in slot order, what moved, the quiet line, then the follow-ups');
assert.ok(!blocksOf('j').some((b) => b.kind === 'queue'),
  'a kind this page does not draw is never read');
assert.equal(blocksOf('other').map((b) => b.block_key).join(','), 'other',
  'and a block belongs to exactly one job');
state.blocks = null;

// ------------------------------------------------- what moved since you last
// The page remembers the ANSWER each check gave, per workspace, and lights a
// check whose answer is no longer the same. This is the end of the thing v4
// exists to kill: a board that reads identically every morning.
const { rowSig, noteAnswer, clockText, SEEN_KEY, RELOOK_MS } = api._internals;
store.clear();
state.moved = {};
state.lastLook = {};
const entry = (rows, key) => ({ block: { block_key: key || 'b1' }, rows, moved: false });

// An older shape of this file wrote the ANSWERS here. They are cleared, not
// left behind, the first time this one reads the store.
store.set('silo.today.seen.v1', '{"x|y":{"sig":"[{\\"claim\\":\\"$52,710.85 at 2588\\"}]"}}');

const first = entry([{ claim: 'two of eight cannot sell' }]);
noteAnswer(first);
assert.equal(first.moved, false, 'the first time this browser reads a check, nothing has moved');
assert.equal(store.has('silo.today.seen.v1'), false,
  'and anything an older shape of this file left in storage is cleared');

// WHAT IS REMEMBERED IS A DIGEST, NEVER THE ANSWER. localStorage outlives a
// sign-out and belongs to the browser, not the session, and these blocks
// answer with bank balances and the last four of an account -- which the next
// person at a shared machine could read, where RLS would refuse the live
// query. The comparison only needs equality.
const money = entry([{ claim: 'Account 2588 reads $52,710.85', detail: 'across 17 pending rows' }], 'cash');
noteAnswer(money);
const held = store.get(SEEN_KEY);
for (const leak of ['2588', '52,710.85', 'claim', 'pending', 'two of eight']) {
  assert.ok(!held.includes(leak), `the store must not hold ${leak} -- that is the answer, not a digest`);
}
assert.match(SEEN_KEY, /v2$/, 'and the key is versioned, so an old raw entry is never read as one');
assert.match(rowSig([{ a: 1 }]), /^[0-9a-f]{16}$/, 'a digest, of fixed length');

const same = entry([{ claim: 'two of eight cannot sell' }]);
noteAnswer(same);
assert.equal(same.moved, false, 'the same answer is not a change');

const changed = entry([{ claim: 'three of eight cannot sell' }]);
noteAnswer(changed);
assert.equal(changed.moved, true, 'a different answer is a check that moved');

// And it stays lit while you are reading, including through a later look that
// finds it unchanged -- otherwise a 5-minute auto re-look erases what you came
// back to see.
const later = entry([{ claim: 'three of eight cannot sell' }]);
noteAnswer(later);
assert.equal(later.moved, true, 'a check that moved stays lit for the session');

// The memory is per workspace: switching company must not read another
// workspace's answers as a change in this one.
state.company = { id: '22222222-2222-2222-2222-222222222222' };
state.moved = {};
const otherCo = entry([{ claim: 'something else entirely' }]);
noteAnswer(otherCo);
assert.equal(otherCo.moved, false, 'another workspace is a first look, not a change');
state.company = { id: '11111111-1111-1111-1111-111111111111' };

assert.equal(rowSig([{ a: 1 }]), rowSig([{ a: 1 }]), 'the signature is stable');
assert.notEqual(rowSig([{ a: 1 }]), rowSig([{ a: 2 }]));
assert.notEqual(rowSig([{ a: '1' }]), rowSig([{ a: 1 }]), 'and it is of the rows, not of their shape');

// ------------------------------------------------------------- the read clock
state.job = 'j';
state.loading = { j: true };
assert.equal(clockText('j'), 'looking now');
state.loading = {};
state.readAt = {};
assert.equal(clockText('j'), 'not looked yet',
  'a board that has not looked never says it has');
state.readAt = { j: new Date(Date.now() - 1000) };
assert.equal(clockText('j'), 'looked just now');
state.readAt = { j: new Date(Date.now() - 61 * 1000) };
assert.equal(clockText('j'), 'looked 1 min ago');
state.readAt = { j: new Date(Date.now() - 7 * 60 * 1000) };
assert.equal(clockText('j'), 'looked 7 min ago');
state.readAt = { j: new Date(Date.now() - 90 * 60 * 1000) };
assert.equal(clockText('j'), 'looked 1 hour ago');
assert.ok(RELOOK_MS >= 60 * 1000 && RELOOK_MS <= 30 * 60 * 1000,
  'it looks again on a human interval, not a hammering one');

// The ask bar is drawn from text: a thousands separator must not shrink it, and
// something unreadable draws an EMPTY bar, never a full one.
const { askCount } = api._internals;
assert.equal(askCount('1,442'), 1442);
assert.equal(askCount('220'), 220);
assert.equal(askCount(null), 0);
assert.equal(askCount('n/a'), 0);
assert.equal(askCount('-4'), 0);

// A match block with nothing to offer is the GOOD case -- nothing on the
// launch is unlinked -- and is not counted as a check that could not be read.
// Every other kind with no row still is.
assert.equal(keeps('match', []), true);
assert.equal(keeps('evidence', []), false);
assert.equal(keeps('match', [{ readiness_id: 'r', product: 'p', listing: 'l', units: '1' }]), false,
  'a match row without its reason broke the contract');
const { confirmable } = api._internals;
assert.equal(confirmable({ readiness_id: 'r', listing: 'l', others: 0 }), true);
assert.equal(confirmable({ readiness_id: 'r', listing: 'l', others: 1 }), false, 'a tie is a question for a person');
assert.equal(confirmable({ readiness_id: 'r', listing: '', others: 0 }), false);

console.log('today-board unit checks passed');
