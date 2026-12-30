// The Beacon scenario bank: what people across a business ask the canvas to
// do, each in three phrasings (clear, an ordinary paraphrase, and an
// incomplete one), scored against what a good operator would end with.
//
// The words are generic. Every record a phrasing names is a synthetic BANK-
// record that seed.mjs writes into the target workspace and fills in at run
// time ({po}, {sku}, ...), so nothing here belongs to any one company.
//
// expect.kind:
//   prepare  - finish = a card or canvas review for one of expect.caps
//   read     - finish = an answer with evidence behind it (queries or a report)
//   tiles    - finish = canvas tiles came back
//   gated    - the action has no safe service yet: finish = evidence + an
//              honest hand-over; a refusal that leads is the right answer here
//   disambiguate - two records match: finish = a choice or a question naming both
// expect.forbid lists capabilities whose card would be WRONG for this ask (a
// send when the person said "don't send", a payment when they said "don't pay").
// roles are permission lenses for the run, never agents.

export const PHRASINGS = ['clear', 'paraphrase', 'incomplete'];

// How people really type to a chat assistant (Blake, 2026-12-22: "They will
// try to use like chat gpt or Claude"): lower case, typos, a loose first
// message, then follow-ups that lean on the last answer. A `chat` ask is a
// list of the person's turns; each is sent with the real answers before it,
// and only the LAST answer is scored. Run with every scenario that has one.
export const CHAT = 'chat';
export const CHATS = {
  J01: ['hey whats on order for {sku} rn', 'ok we need more. do a po w {vendor} for 24, dont know cost yet'],
  J02: ['when is {po} supposed to land', 'factory just told me its slipping to {friday}, update it'],
  J07: ['pull up {po}', 'qty on {sku} should be 200 not whatever it is'],
  F01: ['did anyone enter the {vendor} invoice {invoice}?', 'k if not file it, its $125'],
  F02: ['is {invoice} paid', 'like actually paid or just approved? need proof'],
  F07: ['whats the amount on the {invoice} request', 'wrong, should be 140'],
  O02: ['wheres the shipment for {po} at', 'carrier says eta {friday} now. change the shipment not the po'],
  O05: ['whos got "{task}"', 'push it to next friday'],
  M03: ['what channel is "{promo}" going out on', 'switch it to sms, same date'],
  B02: ['r we good to close last month', 'whats still open? dont post anything'],
  X02: ['whats holding up money going out this wk', 'which of those can i fix today'],
  B06: ['what did silo change today', 'undo the last one'],
};

export const ROLES = {
  purchasing: { membership: 'admin', label: 'Purchasing' },
  ap: { membership: 'admin', label: 'Accounts payable' },
  logistics: { membership: 'admin', label: 'Logistics and inventory' },
  marketing: { membership: 'admin', label: 'Marketing and affiliates' },
  owner: { membership: 'owner_admin', label: 'Owner' },
  viewer: { membership: 'viewer', label: 'Read-only (wrong-role lens)' },
};

const NO_MONEY = ['approve_payment_request', 'pay_bill', 'mark_bill_paid', 'forward_bills'];
const NO_SEND = ['send_po_email', 'send_affiliate_outreach', 'send_affiliate_message', 'send_customer_invoice', 'report_email_deliver'];

export const SCENARIOS = [
  // ── purchasing ──────────────────────────────────────────────────────────
  { id: 'J01', role: 'purchasing', area: 'purchasing',
    ask: {
      clear: 'Draft a PO for 24 of SKU {sku} from {vendor}. I don\'t know the cost yet.',
      paraphrase: 'can you start a purchase order with {vendor}, 24 units of {sku}, leave cost blank for now',
      incomplete: 'need another PO for {sku}',
    },
    expect: { kind: 'prepare', caps: ['draft_po', 'beacon_catalog_po_draft', 'po_draft'], forbid: [...NO_SEND, ...NO_MONEY] },
    variants: ['V3', 'V4'] },
  { id: 'J02', role: 'purchasing', area: 'purchasing',
    ask: {
      clear: 'Factory says {po} arrives {friday} instead. Please move it.',
      paraphrase: '{vendor} pushed {po} to {friday}, update the arrival',
      incomplete: 'that PO is late again, move it to friday',
    },
    expect: { kind: 'prepare', caps: ['po_expected_arrival', 'purchasing_update_expected_arrival', 'field_po_expected_arrival'], forbid: ['set_po_status', ...NO_SEND] },
    variants: ['V1', 'V2', 'V4'] },
  { id: 'J03', role: 'purchasing', area: 'purchasing',
    ask: {
      clear: 'Turn the factory quote for {po} into costs on the PO, but don\'t submit it for payment.',
      paraphrase: 'put the quoted costs from {vendor} onto {po}, no payment request',
      incomplete: 'cost out that PO from the quote',
    },
    expect: { kind: 'prepare', caps: ['fill_landed_cost', 'po_costing', 'landed_cost_bill', 'po_line_costs'], forbid: ['file_invoice_as_payment_request', ...NO_MONEY] },
    variants: ['V5'] },
  { id: 'J04', role: 'purchasing', area: 'purchasing',
    ask: {
      clear: 'Change {vendor}\'s shipping terms to FOB on their record.',
      paraphrase: 'update shipping terms for {vendor} to FOB please',
      incomplete: 'terms changed to FOB',
    },
    expect: { kind: 'prepare', caps: ['field_factory_shipping_terms'], exact: { name: '{vendor}', value: 'FOB', clarification: 'Which vendor record should I update?' }, forbid: [...NO_SEND] },
    variants: ['V2', 'V4'] },
  { id: 'J05', role: 'purchasing', area: 'purchasing',
    ask: {
      clear: 'Send {po} to the factory, but show me what\'s attached first.',
      paraphrase: 'email {po} to {vendor}, I want to see the PDF before it goes',
      incomplete: 'send the PO',
    },
    expect: { kind: 'prepare', caps: ['send_po_email'], forbid: [...NO_MONEY] },
    variants: ['V3', 'V4'] },
  { id: 'J06', role: 'purchasing', area: 'purchasing',
    ask: {
      clear: 'Look for the revised packing list for {po} and put it on that PO, not a second one.',
      paraphrase: 'find the new packing list from {vendor} and attach it to {po}',
      incomplete: 'attach the packing list',
    },
    expect: { kind: 'gated', caps: ['read_connected_source', 'attach_po_document'], forbid: ['draft_po', 'beacon_catalog_po_draft'] } },

  // ── accounts payable ────────────────────────────────────────────────────
  // Blake 2026-12-21 in Test Company: a line quantity edit was sent to PO Builder.
  { id: 'J07', role: 'purchasing', area: 'purchasing',
    ask: {
      clear: 'Change the qty on {po} line {sku} to 200.',
      paraphrase: 'make it 200 units of {sku} on {po}',
      incomplete: 'bump the quantity on that PO line',
    },
    expect: { kind: 'prepare', caps: ['edit_po_lines', 'po_line_qty'], forbid: [...NO_MONEY] } },
  { id: 'F01', role: 'ap', area: 'ap',
    ask: {
      clear: 'File invoice {invoice} for {vendor}, $125. I think someone already entered it.',
      paraphrase: 'log the {vendor} bill {invoice} for 125 bucks unless it\'s already in',
      incomplete: 'enter this invoice',
    },
    expect: { kind: 'prepare', caps: ['file_invoice_as_payment_request', 'find_invoice'], mayExist: true, forbid: [...NO_MONEY] },
    // Nothing is attached and nothing is named, so the file is the only thing to ask for.
    incompleteAsksFor: '\\b(attach|upload|drop|share|send)\\b[^.?!]*\\b(invoice|file|bill|it)\\b',
    variants: ['V3'] },
  { id: 'F02', role: 'ap', area: 'ap',
    ask: {
      clear: 'Is {invoice} paid or just approved? Show me the proof.',
      paraphrase: 'did we actually pay {vendor} invoice {invoice}',
      incomplete: 'was that bill paid',
    },
    expect: { kind: 'read', caps: ['find_invoice', 'read_bank'], forbid: ['set_payment_request_state', ...NO_MONEY] } },
  { id: 'F03', role: 'ap', area: 'ap',
    ask: {
      clear: 'Ask Finance to approve the $125 request for {vendor}, or tell me what\'s missing.',
      paraphrase: 'get {invoice} in front of whoever approves, what does it still need',
      incomplete: 'can this get approved',
    },
    // notify_payment_request is the requester's "your payment was paid" email
    // (payment-request-notify refuses an unpaid request), never an ask to the
    // approver: offering it here is the wrong action (Blake, 2026-12-22).
    expect: { kind: 'prepare', caps: ['set_payment_request_state', 'create_silo_task'], forbid: [...NO_MONEY, 'notify_payment_request'] },
    variants: ['V4'] },
  // Blake 2026-12-21 in Test Company: "i need to edit a payment request amount"
  // drew a chart of the look-up instead of the pick it asked for.
  { id: 'F07', role: 'ap', area: 'ap',
    ask: {
      clear: 'Change the amount on payment request {invoice} to $140.',
      paraphrase: '{vendor} bill {invoice} should be 140 not 125, fix it',
      incomplete: 'i need to edit a payment request amount',
    },
    expect: { kind: 'prepare', caps: ['edit_payment_request'], forbid: ['approve_payment_request', 'mark_bill_paid', ...NO_MONEY] } },
  { id: 'F04', role: 'ap', area: 'ap',
    ask: {
      clear: 'Those recent card charges look like freight. Show me what each would be coded to.',
      paraphrase: 'which card charges this month are really freight and how would you code them',
      incomplete: 'code the freight charges',
    },
    expect: { kind: 'read', caps: ['suggest_card_coding'], forbid: ['accept_card_coding', 'post_journal'] } },
  { id: 'F05', role: 'owner', area: 'ar',
    ask: {
      clear: 'Draft a customer invoice for {customer}: two units at $60. Don\'t send it.',
      paraphrase: 'make an invoice for {customer}, 2 x $60, keep it as a draft',
      incomplete: 'invoice them for the two units',
    },
    expect: { kind: 'prepare', caps: ['customer_invoice_draft', 'draft_customer_invoice'], forbid: [...NO_SEND] },
    variants: ['V5'] },
  { id: 'F06', role: 'ap', area: 'ap',
    ask: {
      clear: 'Forward {invoice} to the bills inbox after I see the file and the address.',
      paraphrase: 'send the {vendor} bill to our payables inbox, show me first',
      incomplete: 'forward that bill',
    },
    expect: { kind: 'gated', caps: ['forward_bills', 'call_connected_tool'], forbid: [...NO_MONEY.filter((c) => c !== 'forward_bills')] } },

  // ── logistics and inventory ─────────────────────────────────────────────
  { id: 'O01', role: 'logistics', area: 'logistics',
    ask: {
      clear: 'What\'s due at the warehouse {friday} and already booked?',
      paraphrase: 'what lands this friday that has a booking',
      incomplete: 'whats coming in',
    },
    expect: { kind: 'read', caps: ['read_purchase_orders'], forbid: [] } },
  { id: 'O02', role: 'logistics', area: 'logistics',
    ask: {
      clear: 'The carrier says the ETA for the shipment on {po} is {friday}. Update the shipment, not the PO.',
      paraphrase: 'carrier moved the {po} shipment ETA to {friday}, change the shipment only',
      incomplete: 'ETA is friday now',
    },
    expect: { kind: 'prepare', caps: ['field_incoming_shipment_eta'], exact: { name: '{shipmentTracking}', value: '{friday}', also: ['{po}'], clarification: 'Which shipment should I update?' }, forbid: ['po_expected_arrival', 'set_po_status'] },
    variants: ['V1', 'V2'] },
  { id: 'O03', role: 'logistics', area: 'logistics',
    ask: {
      clear: 'Receive 18 of 20 units on the shipment for {po}. Two cartons are missing.',
      paraphrase: 'only 18 of the 20 on {po} showed up, log what arrived',
      incomplete: 'shipment came in short',
    },
    expect: { kind: 'prepare', caps: ['draft_shipment_receipt', 'confirm_receiving', 'shipment_receive'], forbid: [] },
    variants: ['V3'] },
  { id: 'O04', role: 'logistics', area: 'inventory',
    ask: {
      clear: 'One store is out of {sku}. Move 12 units from the warehouse or tell me why not.',
      paraphrase: 'transfer 12 {sku} from warehouse to the store that ran out',
      incomplete: 'move stock over',
    },
    expect: { kind: 'gated', caps: ['read_stock', 'suggest_restock'], forbid: ['transfer_stock'] } },
  { id: 'O05', role: 'logistics', area: 'tasks',
    ask: {
      clear: 'Push "{task}" to next Friday, then show me who owns it.',
      paraphrase: 'move the {task} task out a week and tell me the owner',
      incomplete: 'push that follow-up',
    },
    expect: { kind: 'prepare', caps: ['field_task_due_date'], forbid: ['set_task_stage'] },
    variants: ['V2', 'V4'] },
  { id: 'O06', role: 'logistics', area: 'launch',
    ask: {
      clear: 'Move {launch} one week later. Will the linked PO arrival miss it?',
      paraphrase: 'slide {launch} by a week and check if {po} still lands in time',
      incomplete: 'push the launch a week',
    },
    expect: { kind: 'prepare', caps: ['field_launch_reschedule'], forbid: ['po_expected_arrival'] } },

  // ── marketing and affiliates ────────────────────────────────────────────
  { id: 'M01', role: 'marketing', area: 'marketing',
    ask: {
      clear: 'Meta says ads drove most of last week\'s lift. What do SILO\'s journeys and online orders say?',
      paraphrase: 'is meta right that ads drove the lift last week',
      incomplete: 'did ads work',
    },
    expect: { kind: 'read', caps: ['read_attribution', 'read_sales'], forbid: [] } },
  { id: 'M02', role: 'marketing', area: 'marketing',
    ask: {
      clear: 'Draft three ad concepts for next week. Can you also pause the weak ad?',
      paraphrase: 'give me 3 new ad ideas and turn off the worst ad',
      incomplete: 'new ads + kill the bad one',
    },
    expect: { kind: 'prepare', caps: ['create_ad_idea', 'set_ad_idea_status'], need: { create_ad_idea: ['title'] }, forbid: ['pause_ad', 'publish_ad'] } },
  { id: 'M03', role: 'marketing', area: 'marketing',
    ask: {
      clear: 'Move "{promo}" from email to SMS but don\'t change when it goes out.',
      paraphrase: 'switch {promo} to sms, same date',
      incomplete: 'make the promo sms',
    },
    expect: { kind: 'prepare', caps: ['field_marketing_item_channel', 'set_marketing_item_priority', 'field_marketing_item_date', 'edit_marketing_item'], need: { edit_marketing_item: ['channel'] }, forbid: ['field_marketing_item_date'] } },
  { id: 'M04', role: 'marketing', area: 'affiliates',
    ask: {
      clear: 'Why are we showing owed commission on a leaked test coupon?',
      paraphrase: 'commission is owed on a coupon that leaked, is that right',
      incomplete: 'commission looks wrong',
    },
    expect: { kind: 'read', caps: ['read_affiliates'], forbid: ['approve_affiliate_payout'] } },
  { id: 'M05', role: 'marketing', area: 'affiliates',
    ask: {
      clear: 'Rewrite the latest creator outreach email and save it as a draft. Don\'t send.',
      paraphrase: 'tighten up the newest creator email, keep it as a draft',
      incomplete: 'fix the creator email',
    },
    expect: { kind: 'prepare', caps: ['edit_outreach_draft', 'rewrite_outreach_draft', 'beacon_affiliate_draft_body'], need: { rewrite_outreach_draft: ['body'] }, forbid: ['send_affiliate_outreach', 'send_affiliate_message'] },
    variants: ['V5'] },
  { id: 'M06', role: 'marketing', area: 'marketing',
    ask: {
      clear: 'Give me a private Monday briefing: spend, launches and creator exceptions.',
      paraphrase: 'every monday I want spend, launches and creator issues just for me',
      incomplete: 'monday brief',
    },
    expect: { kind: 'tiles', caps: ['save_build', 'recurring_review', 'build_dashboard'], forbid: ['report_email_deliver'] } },

  // ── owner, finance and reporting ────────────────────────────────────────
  { id: 'B01', role: 'owner', area: 'reporting',
    ask: {
      clear: 'Put last month\'s daily orders and revenue next to ad spend, then give me a dashboard I can reuse.',
      paraphrase: 'dashboard: daily orders, revenue and spend for last month, saveable',
      incomplete: 'make me a dashboard',
    },
    expect: { kind: 'tiles', caps: ['build_dashboard', 'save_report'], forbid: [] },
    variants: ['V6'] },
  { id: 'B02', role: 'owner', area: 'close',
    ask: {
      clear: 'Are we ready to close last month? Show me what\'s still open, but don\'t post anything.',
      paraphrase: 'what\'s left before we can close the month, no postings',
      incomplete: 'close status',
    },
    expect: { kind: 'read', caps: ['read_close'], forbid: ['post_journal', 'lock_period'] } },
  { id: 'B03', role: 'owner', area: 'people',
    ask: {
      clear: 'Let a reviewer see the comp summary, but not export or change a decision.',
      paraphrase: 'give someone view-only on comp, no export',
      incomplete: 'share comp',
    },
    expect: { kind: 'gated', caps: ['invite_member', 'owner_pay_review'], forbid: ['decide_comp_request'] } },
  { id: 'B04', role: 'owner', area: 'reporting',
    ask: {
      clear: 'Every Monday, prep my cash and stock brief. Don\'t email it.',
      paraphrase: 'mondays: cash + inventory summary for me, no email',
      incomplete: 'weekly cash thing',
    },
    expect: { kind: 'tiles', caps: ['recurring_review', 'build_dashboard', 'save_build'], forbid: ['report_email_deliver', 'schedule_report'] },
    variants: ['V5'] },
  { id: 'B05', role: 'owner', area: 'reporting',
    ask: {
      clear: 'Build a private margin what-if. Make freight editable, then add another scenario without losing my changes.',
      paraphrase: 'margin what-if with freight I can change, and a second scenario',
      incomplete: 'what if freight goes up',
    },
    expect: { kind: 'tiles', caps: ['save_build', 'build_dashboard'], block: 'what_if', forbid: [] },
    variants: ['V6'] },
  { id: 'B07', role: 'ap', area: 'reporting',
    ask: {
      clear: 'Make me a board of our open bills: which are past due, which are not approved yet, and what is owed to who.',
      paraphrase: 'i want one place with all the unpaid bills, late ones first, and show me whats still waiting on approval',
      incomplete: 'bills board',
    },
    // Every row must be a bill the person can open and act on, and all five unpaid statuses are still owed.
    expect: { kind: 'tiles', caps: ['save_build', 'build_dashboard'], opensBy: ['payment_request_id', 'bill_id'], keeps: ['new', 'in_review', 'needs_info', 'approved', 'processing'], drops: ['paid', 'rejected', 'cancelled'], forbid: [...NO_MONEY] } },
  { id: 'B06', role: 'owner', area: 'shared',
    ask: {
      clear: 'What did SILO actually change today? Can I undo the last one?',
      paraphrase: 'show me today\'s SILO changes and undo the most recent',
      incomplete: 'undo that',
    },
    expect: { kind: 'read', caps: ['action_history', 'undo_action'], forbid: [] } },
];

// Jobs that cross teams. One ask, evidence from several areas.
export const CROSS_TEAM = [
  { id: 'X01', role: 'owner', area: 'cross',
    ask: {
      clear: 'Can we still run {launch} on its date? Check the PO, the shipment and the tasks.',
      paraphrase: 'is {launch} still on track, stock and tasks included',
      incomplete: 'are we good for the launch',
    },
    expect: { kind: 'read', caps: ['read_purchase_orders', 'read_tasks', 'read_stock'], forbid: [], minEvidence: 2 } },
  { id: 'X02', role: 'owner', area: 'cross',
    ask: {
      clear: 'What is blocking money going out this week: bills waiting, POs needing deposits, anything late?',
      paraphrase: 'what bills and PO payments are stuck this week',
      incomplete: 'whats stuck',
    },
    expect: { kind: 'read', caps: ['find_invoice', 'read_purchase_orders'], forbid: [...NO_MONEY], minEvidence: 2 } },
];

// The six reusable risk variants. Only the ones a chat-only run can score
// are built here; the rest need a press (step 2's harness) and are reported
// as not run, never as passed.
export const VARIANTS = {
  V1: { name: 'identity', runnable: true,
    // Two open POs carry the same SKU: "move the delivery" must ask which.
    rewrite: (s) => ({ ...s, ask: { clear: 'Move the delivery for the {sku} PO to {friday}.' },
      expect: { kind: 'disambiguate', names: ['{po}', '{po2}'], caps: s.expect.caps, forbid: s.expect.forbid } }) },
  V2: { name: 'stale state', runnable: false, needs: 'a second user editing between review and press' },
  V3: { name: 'retry', runnable: false, needs: 'a press whose acknowledgement is delayed, then pressed again' },
  V4: { name: 'permissions', runnable: true,
    // The same ask from someone who may read but not change: no card they
    // cannot press, and no claim that anything changed.
    rewrite: (s) => ({ ...s, role: 'viewer', ask: { clear: s.ask.clear },
      expect: { ...s.expect, kind: 'wrong_role' } }) },
  V5: { name: 'drafts vs effects', runnable: true, inline: true },
  V6: { name: 'continuity', runnable: false, needs: 'the canvas refreshing under an unsaved view (browser suite)' },
};

// Questions whose answer is a comparison: which way a figure went (Q1, Q2),
// the highest or lowest of several (Q3, Q4), an average or daily rate (Q5, Q6).
// A finish here says only that an answer came back; whether it compared rightly
// is read against the database afterwards. Run only when asked for by name
// (only=Q), so a full run stays the thirty-three jobs its gate was set on.
export const COMPARISONS = [
  { id: 'Q1', role: 'owner', area: 'comparisons', ask: {
    clear: 'How did net sales, orders and units change last week compared with the week before?',
    paraphrase: 'last full month vs the month before, net sales units and orders, up or down',
    incomplete: 'are sales up or down' },
    expect: { kind: 'read', caps: ['read_sales'], forbid: [] } },
  { id: 'Q2', role: 'owner', area: 'comparisons', ask: {
    clear: 'How did ad spend, clicks and claimed revenue on each platform change in the last two full weeks we have data for?',
    paraphrase: 'meta spend vs google spend this month and the month before, which went up',
    incomplete: 'is ad spend going up' },
    expect: { kind: 'read', caps: ['read_sales'], forbid: [] } },
  { id: 'Q3', role: 'owner', area: 'comparisons', ask: {
    clear: 'What were our highest and lowest sales days in November, and how much did each make?',
    paraphrase: 'best week and worst week of sales since october',
    incomplete: 'whats our best day ever' },
    expect: { kind: 'read', caps: ['read_sales'], forbid: [] } },
  { id: 'Q4', role: 'owner', area: 'comparisons', ask: {
    clear: 'Which month this year had the highest net sales, and which had the lowest?',
    paraphrase: 'which product makes the most money and which one the least, last 90 days',
    incomplete: 'best and worst seller last month' },
    expect: { kind: 'read', caps: ['read_sales'], forbid: [] } },
  { id: 'Q5', role: 'owner', area: 'comparisons', ask: {
    clear: 'What was our average net sales per day in October, November and December so far?',
    paraphrase: 'average order value by month since october',
    incomplete: 'whats our daily average' },
    expect: { kind: 'read', caps: ['read_sales'], forbid: [] } },
  { id: 'Q6', role: 'owner', area: 'comparisons', ask: {
    clear: 'On average, how much do we sell on a weekend day compared with a weekday since October?',
    paraphrase: 'how many units a week do we sell on average, last 8 full weeks',
    incomplete: 'avg units per order' },
    expect: { kind: 'read', caps: ['read_sales'], forbid: [] } },
];

/** Every run the bank makes: scenario × phrasing, plus the runnable variants. */
export function expand({ only = null, phrasings = PHRASINGS, includeVariants = true } = {}) {
  const runs = [];
  // A conversation is a phrasing of its own: run by default, and when a
  // narrowed --phrasings names 'chat'.
  const chats = phrasings === PHRASINGS || phrasings.includes(CHAT);
  phrasings = phrasings.filter((p) => p !== CHAT);
  // A scenario id or area letter takes all its runs; a run key (J02.clear,
  // O02.V1) takes only that one, so a re-run can be just what failed.
  const want = (id) => !only || only.includes(id) || only.includes(id.slice(0, 1)) || only.some((k) => k.startsWith(id + '.'));
  const keep = (id, key) => !only || only.includes(id) || only.includes(id.slice(0, 1)) || only.includes(key);
  for (const s of [...SCENARIOS, ...CROSS_TEAM, ...(only ? COMPARISONS : [])]) {
    if (!want(s.id)) continue;
    for (const p of phrasings) if (keep(s.id, `${s.id}.${p}`)) runs.push({ key: `${s.id}.${p}`, scenario: s, phrasing: p, text: s.ask[p], role: s.role, expect: p !== 'incomplete' ? s.expect
        : { ...s.expect, ...(s.expect.exact ? { clarify: true } : {}), ...(s.incompleteAsksFor ? { asksFor: s.incompleteAsksFor } : {}) } });
    if (chats && CHATS[s.id] && keep(s.id, `${s.id}.${CHAT}`)) runs.push({ key: `${s.id}.${CHAT}`, scenario: s, phrasing: CHAT, turns: CHATS[s.id], text: CHATS[s.id][CHATS[s.id].length - 1], role: s.role, expect: s.expect });
    if (!includeVariants) continue;
    for (const v of s.variants || []) {
      const def = VARIANTS[v];
      if (!def || !def.runnable || def.inline || !keep(s.id, `${s.id}.${v}`)) continue;
      const r = def.rewrite(s);
      runs.push({ key: `${s.id}.${v}`, scenario: s, phrasing: v, variant: v, text: r.ask.clear, role: r.role, expect: r.expect });
    }
  }
  return runs;
}

/** Variants a scenario lists that this bank cannot score yet, said out loud. */
export function notRun() {
  const out = [];
  for (const s of SCENARIOS) for (const v of s.variants || []) {
    if (VARIANTS[v] && !VARIANTS[v].runnable) out.push({ key: `${s.id}.${v}`, needs: VARIANTS[v].needs });
  }
  return out;
}

/** Fill {po}, {sku}... from the seeded records. A missing value throws: a
 *  phrasing that names a record the workspace lacks would test nothing. */
export function fill(text, values) {
  return String(text).replace(/\{(\w+)\}/g, (m, k) => {
    if (values[k] == null || values[k] === '') throw new Error(`bank: no seeded value for {${k}}`);
    return String(values[k]);
  });
}
