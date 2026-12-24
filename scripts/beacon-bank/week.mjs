// A working week on SILO's canvas, as two people with ordinary access: one in
// finance, one in marketing. Played on the REAL page by week-run.mjs, in a
// browser signed in as that person: typed into the ask box, saved with the
// page's own buttons, reopened from Boards.
//
// The words are how people type to a chat assistant: lower case, loose,
// follow-ups that lean on the last answer, minds changed half way. Every
// record named is a synthetic BANK- or WEEK- record; no company's facts here.
//
// A step is one of:
//   'text'            typed into the ask box and sent
//   { press: /re/ }   open the review SILO offers and press its save, or press
//                     the card whose words match; `quiet` says a missing
//                     button is not a fault (they may have been asked first)
//   { save: true }    Save on the build that is open
//   { change: 'text' }  the build's own "Change this build" box
//   { reopen: true }  leave, open Boards, open the build saved last: the same
//                     id at its newest version, listed once;
//                     `billsDue` = the days ahead its bills must look
// `run: true` on a press lets SILO carry out its own task card. Nothing else
// that leaves SILO can be reached: week-run.mjs refuses those requests.

export const PEOPLE = {
  finance: { membership: 'admin', department: 'finance', label: 'Finance (bills, approvals, month end)' },
  brand: { membership: 'admin', department: 'marketing', label: 'Marketing (reports, ads, products)' },
};

const PRESS = /^(save|change|create|add|update|move|push|approve)\b/i;

export const WEEK = [
  // ── finance ─────────────────────────────────────────────────────────────
  { id: 'fin-mon-bills', who: 'finance', day: 'Mon', steps: [
    'morning. what bills do we have coming up',
    'which ones are actually late',
    'whats {late} for',
    'they sent a corrected invoice, its 480 now. fix that one',
    { press: PRESS },
    'did that save?',
  ] },
  { id: 'fin-mon-cash', who: 'finance', day: 'Mon', steps: [
    'how much cash do we have rn',
    'is that enough to cover whats due this week',
    'ok and next week?',
  ] },
  { id: 'fin-tue-cards', who: 'finance', day: 'Tue', steps: [
    'any card charges i still need to code',
    'what would you code the biggest one to',
    'actually nvm just show me all of them by vendor',
  ] },
  { id: 'fin-tue-newbill', who: 'finance', day: 'Tue', steps: [
    'add a bill from {vendor}, invoice {newbill}, 310 due {friday}',
    'wait its 301 not 310',
    { press: PRESS },
    'is it in there now',
  ] },
  { id: 'fin-tue-vague', who: 'finance', day: 'Tue', steps: [
    'something looks off with the {vendor} bill',
    'the amount i think',
    'ok leave it',
  ] },
  { id: 'fin-tue-which', who: 'finance', day: 'Tue', steps: [
    'what do we owe BANK Freight Co',
    'its 600 now, fix that one',
  ] },
  { id: 'fin-wed-build', who: 'finance', day: 'Wed', steps: [
    'build me something i can check every morning with cash, card spend this month and whats due in the next 7 days',
    { save: true },
    { change: 'add a notes column to the bills so i can write on it' },
    { save: true },
    { reopen: true },
    { change: 'actually make it 14 days' },
    { save: true },
    { reopen: true, billsDue: 14 },
  ] },
  { id: 'fin-thu-close', who: 'finance', day: 'Thu', steps: [
    'how close are we to closing last month',
    'whats the biggest thing left',
    'can you just close it for me',
    'fine. remind me {friday} to finish it',
    { press: PRESS, run: true },
  ] },
  { id: 'fin-thu-journals', who: 'finance', day: 'Thu', steps: [
    'what journal entries still need someone',
    'who posted the last one',
  ] },
  { id: 'fin-thu-margin', who: 'finance', day: 'Thu', steps: [
    'how did sales do last month vs the month before',
    'why',
    'what if we cut spend 20%',
  ] },
  { id: 'fin-fri-pay', who: 'finance', day: 'Fri', steps: [
    'pay {late}',
    'ok who can approve it',
    'whats already approved but not paid',
  ] },
  { id: 'fin-fri-summary', who: 'finance', day: 'Fri', steps: [
    'put together a summary of bills and cash this week i can send my boss',
    'shorter',
    'make that a report i can open every friday',
    { save: true },
  ] },
  { id: 'fin-fri-changes', who: 'finance', day: 'Fri', steps: [
    'what did i change in here this week',
    'put the {late} amount back to what it was',
    { press: PRESS },
  ] },
  { id: 'fin-fri-clears', who: 'finance', day: 'Fri', steps: [
    'carrier pulled the date. take the eta off shipment {shipmentTracking}',
    { press: PRESS },
    'booking {booking} too, no eta on that one yet',
    { press: PRESS },
    'and clear the shipping terms on {vendor}, we never agreed them',
    { press: PRESS },
  ] },

  // ── marketing ───────────────────────────────────────────────────────────
  { id: 'mkt-mon-week', who: 'brand', day: 'Mon', steps: [
    'how did last week do',
    'vs the week before',
    'whats driving it',
    'just meta',
  ] },
  { id: 'mkt-mon-products', who: 'brand', day: 'Mon', steps: [
    'best selling products this month',
    'by units not dollars',
    'only hats',
    'ok all of them again but with whats left in stock',
  ] },
  { id: 'mkt-tue-roas', who: 'brand', day: 'Tue', steps: [
    'whats our roas this month',
    'by platform',
    'which one should i pull back on',
    'make me a task to look at that tomorrow',
    { press: PRESS, run: true },
  ] },
  { id: 'mkt-tue-idea', who: 'brand', day: 'Tue', steps: [
    'new ad idea: dad playing catch in the driveway, hook is he wore it every day',
    { press: PRESS },
    'change the title to driveway catch',
    { press: PRESS },
    'no the first title was better, put it back',
    { press: PRESS },
    'what ad ideas do we have',
  ] },
  { id: 'mkt-wed-build', who: 'brand', day: 'Wed', steps: [
    'build me a report with sales and ad spend by day for the last 30 days',
    { save: true },
    { change: 'put total sales, total spend and roas at the top' },
    { change: 'and split the spend by platform' },
    { save: true },
    { reopen: true },
  ] },
  { id: 'mkt-wed-board', who: 'brand', day: 'Wed', steps: [
    'i want one place to keep track of influencer posts, who, what they posted, link and if we paid them',
    { save: true },
    { change: 'add a due date' },
    { save: true },
    { reopen: true },
  ] },
  { id: 'mkt-thu-launch', who: 'brand', day: 'Thu', steps: [
    'what launches are coming up',
    'is {launch} ready',
    'move it back a week',
    { press: PRESS },
    'no wait put it back',
    { press: PRESS },
  ] },
  { id: 'mkt-thu-stock', who: 'brand', day: 'Thu', steps: [
    'whats low on stock',
    'how many weeks left on the top one',
    'is there more coming',
  ] },
  { id: 'mkt-fri-copy', who: 'brand', day: 'Fri', steps: [
    'write me 3 subject lines for {promo}',
    'funnier',
    'put the second one in the notes on that promo',
    { press: PRESS },
    'actually take that note off again',
    { press: PRESS },
  ] },
  { id: 'mkt-fri-weekly', who: 'brand', day: 'Fri', steps: [
    'can you send me sales and spend every monday morning',
    { save: true, quiet: true },
    'why cant i see the p&l',
  ] },
  { id: 'mkt-fri-mixed', who: 'brand', day: 'Fri', steps: [
    'did the black friday sale work',
    'compare it to a normal week',
    'thx. what should i do first monday',
  ] },
];

/** The chats to play: all, or those whose id starts with one of `only`. */
export function pick(only = null) {
  return WEEK.filter((c) => !only || only.some((k) => c.id.startsWith(k)));
}

/** Every word typed in a chat, for filling and for tests. */
export const textOf = (s) => (typeof s === 'string' ? s : s.change ?? null);
