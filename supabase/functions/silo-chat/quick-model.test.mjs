// Which questions the small model answers, and when it hands one over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Q from './quick-model-lib.mjs';
import { goesNowhere } from './next-step-lib.mjs';

const start = (question, o = {}) => Q.startsQuick({ on: true, question, ...o });

test('look-ups start on the small model', () => {
  for (const q of ['What were my top 5 products last week?', 'sales last year', 'open requests', 'show me the invoice', 'okay and the week before last?',
    'is INV-1 paid', 'did anyone enter the invoice from Vendor A?', 'can this get approved', 'give me sales by month', 'r we good to close last month',
    'whats holding up money going out this wk', 'pull up PO 104', 'Which POs are due to ship now?']) assert.equal(start(q).quick, true, q);
});

test('changes, builds, go-aheads and what-ifs do not', () => {
  for (const [q, reason] of [['Push 003 po a week more', 'does_something'], ['can you make a po tracker with dates', 'does_something'], ['can youmake a tracker', 'does_something'],
    ['dashboard of open POs', 'does_something'], ['do a po w Vendor A for 24', 'does_something'], ['terms changed to FOB', 'does_something'], ['ETA is friday now', 'does_something'],
    ['wrong, should be 140', 'does_something'], ['undo that', 'does_something'], ['invoice them for the two units', 'does_something'], ['give Sam view-only', 'does_something'],
    ['yes', 'go_ahead'], ['go ahead please', 'go_ahead'], ['2', 'go_ahead'], ['what if freight goes up', 'what_if'], ['', 'length'], ['x'.repeat(601), 'length']]) {
    assert.deepEqual(start(q), { quick: false, reason }, q);
  }
  for (const q of ['what has Sam been working on?', 'What products should I buy more of for spring? Where are the gaps?', 'why did sales fall last week', 'do you think this is right',
    'Which products should be reordered this spring?', 'How many units of the cap should be ordered?', 'Which invoices should be paid first?',
    'is it worth reordering the cap', 'did the spring sale work', 'is the new bundle working?', 'did the email help', 'compare it to a normal week', 'any unusual refunds today', 'what would you recommend for the slow sellers']) assert.deepEqual(start(q), { quick: false, reason: 'weighs_up' }, q);
  for (const q of ['how many POs are open', 'sales yesterday by location', 'who is working today', 'what is on hand for the cap', 'compare last week to the week before', 'what work orders are open']) assert.equal(start(q).quick, true, q);
  assert.equal(start('sales last week', { needsFull: true }).reason, 'needs_full');
  assert.equal(start('sales last week', { on: false }).reason, 'off');
});

test('whether SILO holds something is the full model to answer; asking for the figures is not', () => {
  for (const q of ['do you have access to the products in our catalog campaigns', 'are you pulling in one day cost per result', 'does SILO track return reasons', 'do you have any frequency data',
    'you can see what credit each channel gets right', 'can you see the click data', 'is it syncing refunds',
    'Can you access return reasons?', 'Do you track return reasons?', 'do we store gift notes', 'could you see the ad comments', 'are return reasons tracked', 'Are return reasons available in SILO?', 'ok so is click data stored in silo', 'do you already sync payouts']) assert.deepEqual(start(q), { quick: false, reason: 'what_is_held' }, q);
  for (const q of ['how many hoodies do we have', 'do we have any open POs', 'can you pull sales yesterday', 'can you show me open POs with no cost', 'what data came in yesterday', 'do you have the total for March', 'how many products have zero cost',
    'How many return reasons were recorded?', 'which orders were imported yesterday', 'How many orders are currently imported daily?', 'are hoodies available in Texas', 'do we have more hoodies than tees', 'can you get me sales by store']) assert.equal(start(q).quick, true, q);
});

test('a question for a connected app starts on the full model, by the workspace own labels', () => {
  const connectionLabels = ['Linear', 'monday.com'];
  for (const q of ['what is open in linear?', 'which items are late on Monday.com', 'any new emails from the factory?']) assert.equal(start(q, { connectionLabels }).reason, 'connected_app', q);
  assert.equal(start('what is open in linear?').quick, true, 'nothing is connected, so there is nothing to read');
});

test('the small model is told not to disown an earlier answer for want of its look-up, to list every row, and to look twice', () => {
  for (const words of [/look-ups behind them are left out here only to save room/, /never add a correction to one/, /Keep any estimate or doubt an earlier answer stated/, /asks where a figure came from, call hand_over/, /means every row, in a table/, /look a second way/, /never call an item out of stock from one location/, /A day your own dates left out is not missing data/, /count only what lacks it in all of them/, /average, daily rate or multiple, have the query return it/, /highest, lowest, best or worst, compare it with every row/]) assert.match(Q.QUICK_RULE, words);
});

test('on by the workspace, or by a bank ask that says so', () => {
  const on = { ask_silo_quick_model: 'on' };
  assert.equal(Q.quickModelOn(undefined, on, false), true);
  assert.equal(Q.quickModelOn('claude-sonnet-5-6', on, true), false, 'a named model is that model');
  assert.equal(Q.quickModelOn('claude-sonnet-5-6', on, false), true, 'a caller elsewhere cannot choose');
  assert.equal(Q.quickModelOn(Q.BANK_QUICK, {}, true), true);
  for (const meta of [null, undefined, 'on', {}, { ask_silo_quick_model: true }]) assert.equal(Q.quickModelOn(Q.BANK_QUICK, meta, false), false);
});

test('what makes it hand over', () => {
  const why = (o) => Q.handOverReason(o);
  assert.equal(why({ tools: ['run_sql', 'describe_relations'] }), null);
  assert.equal(why({ tools: ['run_sql', 'a_tool_added_later'] }), 'needs_tool', 'an unnamed tool belongs to the full model');
  assert.equal(why({ tools: ['hand_over', 'save_note'] }), 'asked');
  assert.equal(why({ tools: ['run_sql'], round: Q.QUICK_MAX_ROUNDS - 1 }), 'long');
  assert.equal(why({ tools: ['run_sql'], failed: Q.QUICK_MAX_FAILED }), 'failing');
  assert.equal(why({ text: 'Net sales were $10.', looked: 1 }), null);
  assert.equal(why({ text: "I can't tell which bill you mean.", looked: 1 }), 'dead_end');
  assert.equal(why({ text: '', stopReason: 'end_turn' }), 'empty');
  assert.equal(why({ stopReason: 'refusal' }), 'declined');
  for (const stopReason of ['pause_turn', 'max_tokens']) assert.equal(why({ text: "I can't", stopReason }), null, 'an unfinished turn is not an answer');
});

test('an earlier answer called unchecked is set aside; a real correction and a stated limit are not', () => {
  for (const t of ["I need to correct my last answer. I also said nothing was stuck, which I hadn't checked.\n\nHere is the list.",
    'Four things are open.\n\nMy earlier answer went beyond what I had checked. I hadn’t queried the dates, so the split was not verified.',
    'There are 12.\n\nI also need to correct my last reply. The rates were not pulled from the data, so do not rely on them.',
    'My last answer of $1,250.50 was not verified.', 'What I told you earlier was not verified.', 'The figure I gave before was not backed by a look-up.',
    'I also need to correct my last answer. The 8 open orders were not backed by a query I can show you.']) {
    assert.equal(Q.takesBack(t), true, t);
    assert.equal(Q.handOverReason({ text: t, looked: 2 }), 'takes_back', t);
  }
  for (const t of ["There are 12 open. I haven't checked QuickBooks.", 'My earlier figure of 5 was wrong: the same match returns 7, so use 7.', 'I labelled my last table with the wrong day; yesterday was the 28th.',
    "My last answer covered November; December is 40.\n\nI didn't check the 30-day window.", 'These are claims, not verified sales.', 'BANK-1 was not checked in before Friday.',
    "My last answer covered November; December is 40. I haven't checked the 30-day window.", "My last answer covered November; I haven't checked December.",
    "My last answer was wrong: the new query shows 7. December sales were $40. I haven't checked refunds, so December is gross."]) assert.equal(Q.takesBack(t), false, t);
});

test('a question that doubts the last answer starts on the full model', () => {
  const why = (question) => Q.startsQuick({ on: true, question }).reason;
  for (const t of ['are you sure', 'r u sure?', 'is that right?', "that's wrong, there are three", "that doesn't look right", 'where did you get that number', 'where are you getting these', 'where is that from', 'how do you know', 'can you double check', 'Can you verify that number?', 'whats the source for that', 'confirm those totals', 'No what sold fast', 'Those are not fast sellers'])
    assert.equal(why(t), 'challenges_answer', t);
  for (const t of ['where is PO 1009', 'which of those are open', 'how many are on hand in Chicago', 'where are those shipping to', 'what is the correct unit cost for BANK-1'])
    assert.equal(why(t), 'question', t);
});

test('any doubt about an earlier answer is the full model\'s, right or wrong', () => {
  for (const t of [
    "Two can be fixed today, and I need to correct my last answer. The open list has three requests, not two.",
    "I need to correct my earlier answer. I didn't check the account connections in this session, so those claims aren't supported.",
    "I need to correct my earlier answer. I said May was the month to close. The reports I just ran don't show any of that, so please disregard it.",
    "There are two.\n\nI also need to correct my earlier replies. I have no connection to that app, so that list was not from a real lookup.",
    "**Correction to my previous answer:** that table covered the wrong days.",
    'My earlier figure of 5 was wrong: the same match returns 7, so use 7.',
    'I labelled that table with the wrong day.',
    "Net sales were $10. That covers June.\n\nThose claims aren't supported by a real lookup.",
    "There are 24.\n\nThe list of five was not from a real look-up.", "There are 24.\n\nThose details are unsupported.",
    "There are 24.\n\nI didn't check the account connections in this session.", "There are 24.\n\nI can't confirm the dates, so please disregard them.",
    'My earlier answer gave the March number.\n\nIt was not verified. April net sales were $10.', 'My last answer gave March.\n\nThat was wrong. April was $10.',
  ]) assert.equal(Q.handOverReason({ text: t, looked: 2 }), 'takes_back', t);
  for (const t of ["There are 12 open. I haven't checked QuickBooks.", "BANK-1 is still open, as in my last answer.\n\nNo refunds are in this figure, and I haven't checked them.",
    'The correct total is 7.', 'Orders were wrong-sized twice in May.', 'The previous month was $40, so this is up 4%.',
    "My last answer gave March; April net sales were $10.\n\nI haven't checked refunds, so April is gross.", 'As in my last answer, two are open.\n\nThey are not paid.',
    'These figures cover May and are not final.', 'Those two bills are not approved.', 'The earlier figures cover May; June is $40.']) assert.equal(Q.handOverReason({ text: t, looked: 2 }), null, t);
});

test('with no full model to be had, only the take-back goes', () => {
  assert.equal(Q.withoutTakeBack("Four are open, $1,250.50 in all. My last answer was not verified. Two are late."), 'Four are open, $1,250.50 in all. Two are late.');
  assert.equal(Q.withoutTakeBack("Four are open.\n\nI need to correct my last answer. It listed two, and there are three. I hadn't checked the rest.\n\n- One\n- Two"), 'Four are open.\n\nI need to correct my last answer. It listed two, and there are three. \n\n- One\n- Two');
  assert.equal(Q.withoutTakeBack("Four are open.\n\nI need to correct my last answer. The rates were not pulled from the data."), 'Four are open.');
  const caveat = "My last answer was wrong: the new query shows 7. December sales were $40.50. I haven't checked refunds, so December is gross.";
  assert.equal(Q.withoutTakeBack(caveat), caveat);
  assert.match(Q.withoutTakeBack('My earlier answer was not verified.'), /could not finish checking/);
  const plain = "Net sales were $9.\n\nI haven't checked refunds.";
  assert.equal(Q.withoutTakeBack(plain), plain);
});

test('an answer that hands the work back, and one that only finds nothing', () => {
  for (const t of ["SILO can't transfer stock between locations.", "I couldn't find a quote to copy from.", "**Replenishment can't be calculated** because nothing sold.",
    "I haven't made the change yet.", 'Two factories are on file. Which one should change?']) assert.equal(goesNowhere(t, 2), true, t);
  for (const t of ['No purchase orders are overdue.', 'There are no sales for that store in November.', 'No, INV-1 is not paid. It is in review.',
    "Net sales were $10. That is up 4%. I can't see refunds after Friday."]) assert.equal(goesNowhere(t, 2), false, t);
  assert.equal(goesNowhere('Which one do you mean?', 0), true);
  assert.equal(goesNowhere('You are welcome.', 0), false);
});

test('one total for a request that used two models', () => {
  const c = (n) => ({ status: 'charged', charged_micros: n });
  assert.deepEqual(Q.mergeCredit([c(1), c(2)]), c(3));
  assert.deepEqual(Q.mergeCredit([c(1), { status: 'pending' }]), { status: 'pending' });
  assert.deepEqual(Q.mergeCredit([c(1)]), c(1));
  assert.deepEqual(Q.mergeCredit([]), { status: 'not_metered' });
});
