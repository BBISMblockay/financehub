// next-step-lib.mjs: the three things Ask SILO answers from its own records.
//
// Every fixture here is written for this file. The shapes come from real
// chats (2026-12-06 to 2026-12-08), but this repository is public, so no
// message, name, address or id from a workspace appears in it.
//
// Run: node --test supabase/functions/silo-chat/next-step.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  DEAD_END_REASONS, OUTCOME_STATES, STATUS_ASK_PATTERNS, canRetryAction, cardFromRow, classifyOutcome,
  describeAction, lookFirstNudge, matchLapsedInAnswer, matchSignInNeed, matchStatusAsk, plainReason,
  speaksOfSignIn,
} from './next-step-lib.mjs';
import { matchActionIntent, matchCardVerdict } from './action-intent-lib.mjs';

const NOW = new Date('2026-12-08T03:00:00Z');

// ---- the question about the last card --------------------------------------

test('what a person types when they are looking for the result is a status ask', () => {
  for (const said of [
    'did it go?', 'Did it go through', 'did that send?', 'did it work', 'was it sent?', 'has it gone yet?',
    "I don't see it", 'i dont see it', "I don't see card", "I don't see the card", "i can't see a button",
    'where is the card', "where's the card?", 'where did it go', 'what happened?', 'what happened to it',
    'nothing happened', "it didn't go through", 'still waiting', 'any update?', 'status',
  ]) {
    assert.deepEqual(matchStatusAsk(said), { ask: 'status' }, said);
  }
});

test('asking for the same thing again is a retry', () => {
  for (const said of ['try again', 'Try again.', 'retry', 'please try again', 'try it again', 'resend it',
    'do it again', 'one more time', 'how about now', 'try now', 'again']) {
    assert.deepEqual(matchStatusAsk(said), { ask: 'retry' }, said);
  }
});

test('anything with a second thing in it is an ordinary question', () => {
  for (const said of [
    'did it go to the right address?', 'did the December invoice go out', 'did sales go up last week?',
    "I don't see the returns report", 'where is the card for PO 341', 'what happened to sales yesterday',
    'try again with the other board', 'try again and cc the factory', 'status of PO 341', 'status report',
    'what is the status of my orders', 'did it', 'see it', '', '   ',
    'again, what were sales last week', 'I do not see why margin fell',
    `did it go ${'really '.repeat(12)}through`,
  ]) {
    assert.equal(matchStatusAsk(said), null, said);
  }
});

test('both patterns are anchored to the whole message', () => {
  for (const [name, pattern] of Object.entries(STATUS_ASK_PATTERNS)) {
    assert.ok(pattern.source.startsWith('^'), `${name} is not anchored at the start`);
    assert.ok(pattern.source.endsWith('$'), `${name} is not anchored at the end`);
  }
});

test('a status ask is never also a verdict or an instruction', () => {
  // The three matchers run one after another on the same message. One message
  // answering to two of them would make which route runs an accident of order.
  for (const said of ['did it go?', "I don't see it", 'try again', 'retry', 'status', 'again', 'how about now']) {
    assert.equal(matchCardVerdict(said), null, `${said} also settles a card`);
    assert.equal(matchActionIntent(said), null, `${said} also raises an action`);
  }
  for (const said of ['approved', 'yes', 'go', 'no', 'cancel', 'do it', 'send it']) {
    assert.equal(matchStatusAsk(said), null, `${said} is a verdict, not a status ask`);
  }
});

// ---- what to say about the card --------------------------------------------

const CARD = {
  id: 'c1', capability: 'call_connected_tool', title: 'Forward email on Mailbox',
  detail: { kind: 'tool_call', tool: 'forward', arguments: { to: 'someone@example.com', messageId: 'abc123' } },
  status: 'failed', expires_at: '2026-12-08T02:30:00Z', connection_id: 'k1',
};
const say = (row, run, opts = {}) => describeAction(row, run, { now: NOW, ...opts });

test('each state of a card has a true sentence, and only a dead one offers Try again', () => {
  const failed = say(CARD, { error: 'the server refused the call: header mismatch', finished_at: '2026-12-08T02:10:00Z' }, { canRetry: true });
  assert.match(failed.answer, /^No\. "Forward email on Mailbox" did not go through: The server refused the call: header mismatch\.$/);
  assert.deepEqual([failed.show, failed.retry], [false, true]);

  const waiting = say({ ...CARD, status: 'proposed', expires_at: '2026-12-08T03:20:00Z' }, null, { canRetry: true });
  assert.match(waiting.answer, /^Not yet\./);
  assert.deepEqual([waiting.show, waiting.retry], [true, false], 'a live card is shown, not raised again');

  const lapsed = say({ ...CARD, status: 'proposed', expires_at: '2026-12-08T02:30:00Z' }, null, { canRetry: true });
  assert.match(lapsed.answer, /never pressed/);
  assert.deepEqual([lapsed.show, lapsed.retry], [false, true], 'a card past its deadline is not offered to press');

  const done = say({ ...CARD, status: 'done' }, { evidence: 'https://tracker.example/item/9' });
  assert.match(done.answer, /^Yes\. .* went through\. https:\/\/tracker\.example\/item\/9$/);
  assert.equal(done.retry, false);

  const unknown = say({ ...CARD, status: 'unknown' }, { error: 'the server did not answer in time' }, { canRetry: true });
  assert.match(unknown.answer, /cannot tell/);
  assert.match(unknown.answer, /so it does not go twice/);
  assert.equal(unknown.retry, false, 'an unknown outcome must never be offered again: it may have gone out');

  for (const status of ['approved', 'running']) {
    assert.equal(say({ ...CARD, status }, null, { canRetry: true }).retry, false);
  }
  assert.match(say({ ...CARD, status: 'cancelled' }).answer, /cancelled/);
  assert.match(say({ ...CARD, status: 'partial' }).answer, /^Partly\./);
  assert.equal(say({ ...CARD, status: 'something-new' }), null, 'a state this file does not know is the model\'s to answer');
});

test('a link is only ever a link, and a time is only given in the person\'s own zone', () => {
  const sneaky = say({ ...CARD, status: 'done' }, { evidence: 'javascript:alert(1)' });
  assert.ok(!sneaky.answer.includes('javascript:'));
  const run = { finished_at: '2026-12-08T03:09:00Z' };
  assert.ok(!/ at \d/.test(say({ ...CARD, status: 'done' }, run).answer), 'no zone given, so no clock time');
  assert.match(say({ ...CARD, status: 'done' }, run, { timeZone: 'America/Los_Angeles' }).answer, /at 7:09 PM/);
  assert.ok(!/ at /.test(say({ ...CARD, status: 'done' }, run, { timeZone: 'Not/AZone' }).answer));
});

test('a stored error becomes one sentence, never a wall', () => {
  assert.equal(plainReason('  sign in again\n to reconnect  '), 'Sign in again to reconnect.');
  assert.equal(plainReason('Already a sentence.'), 'Already a sentence.');
  assert.equal(plainReason(''), '');
  assert.ok(plainReason('x'.repeat(900)).length <= 241);
});

test('only a card that holds its whole ask can be raised again', () => {
  assert.equal(canRetryAction(CARD, { now: NOW }), true);
  assert.equal(canRetryAction({ ...CARD, status: 'expired' }, { now: NOW }), true);
  assert.equal(canRetryAction({ ...CARD, status: 'cancelled' }, { now: NOW }), true);
  assert.equal(canRetryAction({ ...CARD, status: 'proposed', expires_at: '2026-12-08T02:00:00Z' }, { now: NOW }), true);
  assert.equal(canRetryAction({ ...CARD, status: 'proposed', expires_at: '2026-12-08T04:00:00Z' }, { now: NOW }), false);
  for (const status of ['unknown', 'done', 'running', 'approved', 'partial']) {
    assert.equal(canRetryAction({ ...CARD, status }, { now: NOW }), false, status);
  }
  assert.equal(canRetryAction({ ...CARD, capability: 'send_po_email' }, { now: NOW }), false);
  assert.equal(canRetryAction({ ...CARD, capability: 'set_po_status' }, { now: NOW }), false);
  assert.equal(canRetryAction({ ...CARD, detail: { kind: 'tool_call', tool: 'forward' } }, { now: NOW }), false);
  assert.equal(canRetryAction({ ...CARD, detail: null }, { now: NOW }), false);
  assert.equal(canRetryAction(null), false);
});

test('a card is redrawn from its row, and only for a kind the row fully describes', () => {
  const card = cardFromRow({ ...CARD, status: 'proposed' }, 'Mailbox');
  assert.deepEqual(card, {
    id: 'c1', capability: 'call_connected_tool', title: 'Forward email on Mailbox', tool: 'forward',
    via: 'Mailbox', kind: 'tool_call', arguments: { to: 'someone@example.com', messageId: 'abc123' },
    expires_at: '2026-12-08T02:30:00Z',
  });
  const po = cardFromRow({ id: 'c2', capability: 'send_po_email', title: 'Send PO-9',
    detail: { po_name: 'PO-9', to: 'factory@example.com', cc: ['ops@example.com'], subject: 'PO-9', connection_label: 'Mailbox' } }, null);
  assert.equal(po.via, 'Mailbox');
  assert.deepEqual(po.cc, ['ops@example.com']);
  assert.equal(cardFromRow({ id: 'c3', capability: 'set_po_status', detail: { becomes: 'Sent' } }, null), null);
  assert.equal(cardFromRow(null, 'x'), null);
});

// ---- an app that needs signing in ------------------------------------------

const APPS = [
  { id: 'k1', label: 'Mailbox', enabled: true, needs_reauth: true, has_token: true },
  { id: 'k2', label: 'Tracker', enabled: true, needs_reauth: false, has_token: true },
  { id: 'k3', label: 'board.app', enabled: true, needs_reauth: false, has_token: false },
  { id: 'k4', label: 'Storefront', enabled: true, needs_reauth: true, has_token: true, is_actions_only: true },
];

test('a request naming one app that needs signing in gets the sign-in', () => {
  assert.deepEqual(matchSignInNeed('check invoices in my mailbox and find the recent carrier ones', APPS),
    { connection_id: 'k1', label: 'Mailbox' });
  assert.deepEqual(matchSignInNeed('Search MAILBOX, then forward it', APPS), { connection_id: 'k1', label: 'Mailbox' });
  // Never signed in at all is the same fix.
  assert.deepEqual(matchSignInNeed('add a task on board.app', APPS), { connection_id: 'k3', label: 'board.app' });
});

test('it stays out of the way everywhere else', () => {
  assert.equal(matchSignInNeed('create a task in Tracker', APPS), null, 'a working app is not held back');
  assert.equal(matchSignInNeed('what were sales last week?', APPS), null);
  assert.equal(matchSignInNeed('move the mailboxes report to Monday', APPS), null, 'a label inside another word');
  assert.equal(matchSignInNeed('add it to the board', APPS), null, 'half a label');
  assert.equal(matchSignInNeed('forward it from Mailbox and add a task on board.app', APPS), null, 'two apps is not one fix');
  assert.equal(matchSignInNeed('find it in Mailbox and file it in Tracker', APPS), null);
  assert.equal(matchSignInNeed('what were Storefront sales last week', APPS), null,
    'an app SILO already holds the data for answers from SILO, signed in or not');
  assert.equal(matchSignInNeed('remove the Mailbox connection', APPS), null);
  assert.equal(matchSignInNeed('disconnect Mailbox', APPS), null);
  assert.equal(matchSignInNeed('check Mailbox', [{ ...APPS[0], enabled: false }]), null);
  assert.equal(matchSignInNeed('ask ai about it', [{ id: 'z', label: 'AI', needs_reauth: true }]), null, 'a two-letter label');
  assert.equal(matchSignInNeed('check Mailbox', null), null);
  assert.equal(matchSignInNeed('', APPS), null);
});

test('a label is matched as written, whatever characters it holds', () => {
  const odd = [{ id: 'q', label: 'C++ (beta)', needs_reauth: true }];
  assert.deepEqual(matchSignInNeed('post it to c++ (beta) please', odd), { connection_id: 'q', label: 'C++ (beta)' });
  assert.equal(matchSignInNeed('post it to c please', odd), null);
});

test('asking for the sign-in itself is marked, so nothing is asked again after it', () => {
  for (const said of ['Pull up Mailbox connector to reconnect', 'reconnect Mailbox', 'sign in to mailbox again please',
    'can you help me re-authenticate Mailbox?', "Mailbox isn't connected".replace("isn't connected", 'login'), 'connect my Mailbox account']) {
    assert.deepEqual(matchSignInNeed(said, APPS), { connection_id: 'k1', label: 'Mailbox', only: true }, said);
  }
  // Something to do once it is back.
  for (const said of ['reconnect Mailbox and find the carrier invoices', 'check Mailbox', 'open Mailbox', 'sign in to Mailbox then forward the PO']) {
    assert.deepEqual(matchSignInNeed(said, APPS), { connection_id: 'k1', label: 'Mailbox' }, said);
  }
  // An app SILO has its own data for is held back only for its sign-in.
  assert.deepEqual(matchSignInNeed('reconnect Storefront', [{ id: 's', label: 'Storefront', needs_reauth: true, is_actions_only: true }]),
    { connection_id: 's', label: 'Storefront', only: true });
  assert.equal(matchSignInNeed('reconnect Tracker', APPS), null, 'a working app');
});

test('what Today adds under the question neither hides an app nor names one', () => {
  const screen = `\n\nWhat the person sees on SILO's Today page (visible monitoring results only):\n${'Money owed: 12. '.repeat(60)}`;
  assert.deepEqual(matchSignInNeed(`Pull up Mailbox connector to reconnect${screen}`, APPS), { connection_id: 'k1', label: 'Mailbox', only: true });
  assert.equal(matchSignInNeed(`what is late?${screen} Mailbox`, APPS), null);
  // As silo-boards.mjs describe() writes it.
  const board = (row) => `\n\nThe person has the dashboard "Work" open.\nIts tiles, with the first rows each one shows this person:\n- Tasks (table): ${row}`;
  assert.deepEqual(matchSignInNeed(`Reconnect Mailbox${board('x'.repeat(900))}`, APPS), { connection_id: 'k1', label: 'Mailbox', only: true });
  assert.equal(matchSignInNeed(`what is late?${board('Mailbox cleanup')}`, APPS), null);
  assert.equal(matchSignInNeed('what is late?\n\nAbout: tasks (2: Mailbox cleanup; Other)', APPS), null);
});

test('an answer that ran into a lapsed sign-in finds the one app it was', () => {
  assert.ok(speaksOfSignIn('', 'Mailbox needs signing in again.'));
  assert.ok(!speaksOfSignIn('Net sales were 12.', undefined));
  assert.deepEqual(matchLapsedInAnswer('I could not read your email.', 'mailbox', APPS), { connection_id: 'k1', label: 'Mailbox' });
  assert.deepEqual(matchLapsedInAnswer('Mailbox needs to be reconnected.', '', APPS), { connection_id: 'k1', label: 'Mailbox' });
  assert.equal(matchLapsedInAnswer('Tracker needs to be reconnected.', 'Tracker', APPS), null, 'a working app is never offered');
  assert.equal(matchLapsedInAnswer('Mailbox and board.app need to be reconnected.', '', APPS), null, 'two is not one press');
  assert.equal(matchLapsedInAnswer('It needs to be reconnected.', '', APPS), null);
  assert.equal(matchLapsedInAnswer('Mailbox needs to be reconnected.', '', null), null);
});

// ---- what state an answer ended in -----------------------------------------

const outcome = (o) => classifyOutcome(o).state;

test('what the request did decides the state before any wording is read', () => {
  assert.equal(outcome({ answer: "I can't do the rest.", proposedActions: 1 }), 'card');
  assert.equal(outcome({ answer: 'Which one?', choice: true }), 'choice');
  assert.equal(outcome({ answer: 'Sign in.', fix: true }), 'fix');
  assert.equal(outcome({ answer: 'Per the report...', reportsUsed: 1, successfulQueries: 1 }), 'report');
  assert.equal(outcome({ answer: 'Net sales were 12.', successfulQueries: 2 }), 'answered');
  assert.equal(outcome({ answer: 'Three threads matched.', connectedReads: { ok: 1, failed: 0 } }), 'answered');
});

test('an answer with figures in it is never a dead end, whatever else it says it cannot do', () => {
  const mixed = 'Net sales were 12,400 last week. I can\'t produce that as a file, and you\'ll have to do that yourself.';
  assert.deepEqual(classifyOutcome({ answer: mixed, successfulQueries: 1 }), { state: 'answered', reason: 'evidence' });
  // One read failed and another came back: the person got something.
  assert.equal(outcome({ answer: 'Found two.', connectedReads: { ok: 1, failed: 1 }, lastToolFailure: { tool: 't', error: 'x' } }), 'answered');
});

test('the dead ends from real chats are each recognised, with their reason', () => {
  const cases = [
    ['needs_sign_in', {
      answer: 'The mailbox connection needs to be reconnected. Nothing was searched. Ask whoever manages this workspace\'s connections to re-authenticate it.',
      connectedReads: { ok: 0, failed: 1 }, lastToolFailure: { tool: 'search_threads', error: 'Mailbox: Sign in again to reconnect this app.' },
    }],
    ['tool_error', {
      answer: 'The tracker connection is failing right now, so nothing has been created.',
      connectedReads: { ok: 0, failed: 1 }, lastToolFailure: { tool: 'list_teams', error: 'Tracker: the server answered 400: header mismatch' },
    }],
    ['asked_for_id', { answer: 'Which message ID should I use for that invoice email? I don\'t have it captured from earlier in this conversation.' }],
    ['go_elsewhere', { answer: 'There is already a card for this. Please check your mailbox connection directly for a pending card.' }],
    ['go_elsewhere', { answer: 'Ask whoever manages this workspace to turn that on.' }],
    ['cannot_do', { answer: 'I can\'t approve the card on your behalf.' }],
    ['cannot_do', { answer: 'I don\'t have a way to pull a fresh confirmation in this turn.' }],
    ['cannot_do', { answer: 'Typing that does not trigger it either. I have no way to approve the card myself.' }],
    ['cannot_do', { answer: 'I’m unable to see the board from here.' }],
  ];
  for (const [reason, input] of cases) {
    const got = classifyOutcome(input);
    assert.equal(got.state, 'dead_end', input.answer);
    assert.equal(got.reason, reason, input.answer);
    assert.ok(DEAD_END_REASONS.includes(got.reason));
  }
  const withTool = classifyOutcome(cases[0][1]);
  assert.equal(withTool.tool, 'search_threads');
  assert.match(withTool.error, /Sign in again/);
});

test('a long answer that mentions a limit in passing is an answer', () => {
  // The shape of the first live false alarm: a capability list, with one
  // clause about what does not happen without a press, far below the opening.
  const capabilities = [
    'Here is what is available in the two connected apps right now.',
    '',
    '**Tracker**',
    '- Look up issues, projects, teams, cycles and comments',
    '- Create or update an issue, as a card you approve in the chat',
    '',
    '**Board**',
    '- Look up workspaces, boards, items and updates',
    '- Create an item, proposed as a card for you to approve',
    '',
    'A few things worth being direct about:',
    "- Nothing happens until you approve the card. I can't just do things in either system on my own.",
    '- If no card shows up, tell me exactly what you want and you\'ll have to do that part directly.',
    '',
    'What would you like to do?',
  ].join('\n');
  assert.ok(capabilities.length > 400);
  assert.deepEqual(classifyOutcome({ answer: capabilities }), { state: 'answered', reason: 'no_lookup' });
  // The same limit as the OPENING of a long answer is still a dead end.
  const refusal = `I can't do that from here. ${'It would need a connection this workspace does not have. '.repeat(10)}`;
  assert.ok(refusal.length > 400);
  assert.deepEqual(classifyOutcome({ answer: refusal }), { state: 'dead_end', reason: 'cannot_do' });
  // Seen in the replay: a long answer whose first words are the refusal.
  const opens = `No, that's not something I'm able to do. ${'Two separate limits are at play here. '.repeat(12)}`;
  assert.deepEqual(classifyOutcome({ answer: opens }), { state: 'dead_end', reason: 'cannot_do' });
  const elsewhere = `Ask whoever manages this workspace to turn that on. ${'Then come back and ask again. '.repeat(20)}`;
  assert.equal(classifyOutcome({ answer: elsewhere }).reason, 'go_elsewhere');
});

test('a refusal that leads is a dead end even with figures behind it', () => {
  // Live 2026-12-18 23:44: the four-panel dashboard ask.
  const live = "Here's the data behind all four panels — each is ready to save as a report/dashboard widget from the button below this answer (I can't create the dashboard itself from here, just the data).\n\n" + '**1. Daily sales trend** ran $18K-$60K/day. '.repeat(20);
  assert.deepEqual(classifyOutcome({ answer: live, reportsUsed: 2, successfulQueries: 6 }), { state: 'dead_end', reason: 'refused_with_evidence' });
  assert.deepEqual(classifyOutcome({ answer: 'I cannot change that, but here are the numbers: 4.', successfulQueries: 1 }), { state: 'dead_end', reason: 'refused_with_evidence' });
  // A limit far below the opening of an evidenced answer stays an answer.
  const fine = 'Net sales were $343k this week, up 17%. ' + 'Detail line. '.repeat(40) + "I can't change ad budgets from here.";
  assert.deepEqual(classifyOutcome({ answer: fine, successfulQueries: 1 }), { state: 'answered', reason: 'evidence' });
  assert.deepEqual(classifyOutcome({ answer: fine, reportsUsed: 1 }), { state: 'report', reason: 'silo_report' });
});

test('an answer that simply needed no lookup is an answer', () => {
  for (const answer of [
    'Net sales means sales after discounts and returns.',
    'Yes. Ask me for a report by name and I will run it.',
    'Who would you like it forwarded to?',
    'The card is waiting for you above. Nothing has been sent yet.',
  ]) {
    assert.deepEqual(classifyOutcome({ answer }), { state: 'answered', reason: 'no_lookup' }, answer);
  }
});

test('every state and reason it can return is one of the declared ones', () => {
  const seen = [
    classifyOutcome({ proposedActions: 1 }), classifyOutcome({ choice: true }), classifyOutcome({ fix: true }),
    classifyOutcome({ reportsUsed: 1 }), classifyOutcome({ successfulQueries: 1 }), classifyOutcome({}),
    classifyOutcome({ answer: 'I cannot.' }), classifyOutcome({ connectedReads: { failed: 1 } }),
  ];
  for (const o of seen) assert.ok(OUTCOME_STATES.includes(o.state), o.state);
  // The classifier's error text is bounded: it lands on a ticket.
  const long = classifyOutcome({ connectedReads: { failed: 1 }, lastToolFailure: { tool: 't'.repeat(500), error: 'e'.repeat(5000) } });
  assert.ok(long.tool.length <= 120 && long.error.length <= 500);
});

// ---- the wiring in index.ts -------------------------------------------------
// index.ts cannot be executed under node, so what is pinned here is what the
// tests above cannot see: that the routes exist, in an order that matters, and
// that the two writes they lead to go through the gates.

const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
const at = (needle) => { const i = index.indexOf(needle); assert.ok(i >= 0, `missing from index.ts: ${needle}`); return i; };

test('the routes run after the company is verified and before any model call', () => {
  const company = at('const companyAtStart = await readActiveCompany();');
  const artifact = at('const trackerRequest = !!artifactKind;');
  const verdict = at('const cardVerdict = activeWorkflow || trackerRequest ? null : matchCardVerdict(question);');
  const status = at('const statusAsk = activeWorkflow || trackerRequest ? null : matchStatusAsk(question);');
  const signIn = at('const need = appError ? null : matchSignInNeed(question, appRows ?? []);');
  const nativeTask = at('const nativeTask = activeWorkflow || trackerRequest ? null : matchNativeTask(question);');
  const intent = at('const actionIntent = nativeTask || (activeWorkflow || trackerRequest ? null : matchActionIntent(question));');
  assert.ok(company < artifact && artifact < verdict && verdict < status && status < signIn && signIn < nativeTask && nativeTask < intent,
    'company, then artifact isolation, verdict, status, sign-in, and native task before the general matcher');
  const credit = index.indexOf('ai_credit_open');
  assert.ok(credit < 0 || signIn < index.indexOf('ai_credit_open', signIn), 'a $0 route must come before the meter opens');
});

test('the status route reads only this person\'s own recent cards, in a total order', () => {
  const block = index.slice(at('const statusAsk = activeWorkflow'), at('// ---- An app that needs signing in'));
  assert.match(block, /\.eq\('requested_by', userData\.user\.id\)/);
  assert.match(block, /\.gt\('created_at', new Date\(Date\.now\(\) - STATUS_WINDOW_MS\)\.toISOString\(\)\)/);
  assert.match(block, /\.order\('created_at', \{ ascending: false \}\)\s*\.order\('id', \{ ascending: true \}\)/);
  assert.match(block, /await actionsOnOnce\(\)/, 'a workspace that is not switched on gets the ordinary answer');
  // It raises a card through the runner and writes nothing itself.
  assert.match(block, /mode: 'redraft', action_id: last\.id/);
  assert.ok(!/\.(insert|update|delete)\(/.test(block), 'the status route writes to the database itself');
});

test('the sign-in route can be skipped by the person, and only by the person', () => {
  const block = index.slice(at('// ---- An app that needs signing in'), at('// ---- The free route'));
  assert.match(block, /!activeWorkflow && !trackerRequest && body\?\.skip_sign_in !== true/);
  assert.match(block, /await actionsOnOnce\(\)/);
  assert.match(block, /route: 'fix'/);
  assert.ok(!/\.(insert|update|delete)\(/.test(block));
});

test('a dead end is filed with a pointer and nothing else, and never without its log row', () => {
  const block = index.slice(at('// A DEAD END IS A TICKET BACK TO THE SILO TEAM.'), at('// Which request this was'));
  assert.match(block, /outcome\.state === 'dead_end' && audited && requestId/);
  assert.match(block, /rpc\('silo_chat_file_failure', \{\s*p_kind: 'dead_end',\s*p_request_id: requestId,\s*\}\)/);
  assert.ok(!/p_note|p_reason|p_action_id/.test(block), 'the chat must not describe the failure itself');
  // The state is on the log row under the path the database reads it from.
  assert.match(index, /\.\.\.contextLog\(\),\s*outcome,/);
});

test('a first reply that only asks or refuses is sent back to look; an answer is not', () => {
  assert.match(lookFirstNudge('Which vendor do you mean?'), /offer_choice/);
  assert.match(lookFirstNudge("I can't draft an invoice from here."), /nearest thing it can do/);
  assert.equal(lookFirstNudge('Open orders are listed on the purchasing page.'), null);
  assert.equal(lookFirstNudge('  '), null);
});
