#!/usr/bin/env node
// Did two real people take one real email to an approved bill? Read from what
// SILO recorded, after they did it. The plays in live/ do the same steps with
// invented emails and a bank test user as the approver; this is for the part
// no test user can stand in for (docs/ops/beacon-two-person-proof.md).
//
//   node scripts/beacon-bank/proof.mjs --company <uuid>                 can it be tried now?
//   node scripts/beacon-bank/proof.mjs --company <uuid> --bill <uuid>   was it done?
//
// It only reads: its client refuses to send anything but GET and HEAD. It
// presses nothing, signs in as nobody and mails nothing. The console gets the
// names of the checks, never a name, an address or a word of an email.
// Exit 0: every check passed. 1: not proven. 2: it could not be read.
import { guard, must } from './run.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** What the steps stand on: `needs` of vendor-invoices in v2/workflows.mjs. */
export const SWITCHES = ['ask_silo_actions', 'email_links', 'invoice_workflow', 'bill_approved_notice'];
export const MAIL_TOOLS = ['search_threads', 'get_thread'];
const SENDS = ['forwarded_to_bill_pay', 'forwarded_to_melio'];
const APPROVED_ON_CANVAS = 'Approved for payment in SILO';

export function parseArgs(argv) {
  const a = { company: null, bill: null };
  for (let i = 0; i < argv.length; i += 2) {
    const k = { '--company': 'company', '--bill': 'bill' }[argv[i]];
    if (!k) throw new Error(`proof: unknown argument ${argv[i]}`);
    if (!ID.test(argv[i + 1] || '')) throw new Error(`proof: ${argv[i]} needs an id`);
    a[k] = argv[i + 1];
  }
  if (!a.company) throw new Error('proof: --company is required');
  return a;
}

/** A fetch that can only read. */
export const readOnly = (send) => async (url, init = {}) => {
  const method = String(init.method || (typeof url === 'object' && url.method) || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') throw new Error(`proof: refused to send ${method}`);
  return send(url, init);
};

/** The workspace's members. `real` is anyone the bank did not make. */
async function members(admin, company) {
  const of = await must(admin.from('entity_memberships').select('user_id, role').eq('entity_id', company).limit(1000), 'read the members');
  if (!of.length) return [];
  const who = await must(admin.from('profiles').select('id, email, department, is_active').in('id', of.map((m) => m.user_id)).limit(1000), 'read the people');
  return who.map((p) => ({ id: p.id, real: !!p.email && !/^bank-/i.test(p.email), active: p.is_active === true,
    // current_user_can_manage_payment_requests(), as it judges a member.
    approves: p.is_active === true && (['owner_admin', 'admin'].includes(of.find((m) => m.user_id === p.id).role) || ['finance', 'admin', 'exec'].includes(p.department)) }));
}
const mailboxes = (admin, company) => must(admin.from('silo_mcp_connections').select('id, owner_user_id, enabled, has_token, needs_reauth, is_actions_only, tool_allowlist')
  .eq('company_entity_id', company).eq('catalog_slug', 'gmail').limit(200), 'read the mailboxes');
const usable = (c) => c.enabled && c.has_token && !c.needs_reauth && !c.is_actions_only && MAIL_TOOLS.every((t) => (c.tool_allowlist || []).includes(t));

export async function ready(admin, company) {
  const e = await must(admin.from('entities').select('id, meta').eq('id', company).maybeSingle(), 'read the workspace');
  const people = (await members(admin, company)).filter((p) => p.real && p.active), boxes = (await mailboxes(admin, company)).filter(usable);
  const askers = people.filter((p) => boxes.some((c) => c.owner_user_id === p.id));
  return [
    ...SWITCHES.map((k) => ({ what: `${k} is on`, ok: e?.meta?.[k] === 'on' })),
    { what: 'a real person has their own Gmail connected, able to search and open', ok: askers.length > 0 },
    { what: 'another real person may approve bills', ok: askers.some((a) => people.some((p) => p.id !== a.id && p.approves)) },
  ];
}

export async function proven(admin, company, billId) {
  const of = (table, cols) => admin.from(table).select(cols).eq('company_entity_id', company);
  const bill = await must(of('payment_requests', 'id, created_by, created_at, workflow_status, completed, melio_forwarded_at').eq('id', billId).maybeSingle(), 'read the bill');
  if (!bill) return [{ what: 'the bill is in this workspace', ok: false }];
  const people = await members(admin, company), person = (id) => people.find((p) => p.id === id);
  const asker = person(bill.created_by), out = [];
  const check = (what, ok) => out.push({ what, ok: !!ok });
  check('the bill is in this workspace', true);
  check('a real person raised it', asker?.real);

  // The mailbox. A row SILO or a test wrote has no recorded read of its own
  // message; one that came from Gmail does, by its thread, before the bill.
  const builds = bill.created_by ? await must(of('silo_builds', 'id, rows').eq('created_by', bill.created_by).limit(500), 'read their trackers') : [];
  const keys = builds.flatMap((b) => b.rows || []).filter((r) => r?._pick?.bill === billId && !r._manual && r._key != null).map((r) => String(r._key));
  check('an email in their tracker is linked to it', keys.length > 0);
  const boxes = (await mailboxes(admin, company)).filter((c) => c.owner_user_id && c.owner_user_id === bill.created_by);
  const reads = boxes.length ? await must(of('silo_mcp_results', 'args_digest, connection_id, created_by, created_at').eq('tool_name', 'get_thread').eq('created_by', bill.created_by)
    .in('connection_id', boxes.map((c) => c.id)).lte('created_at', bill.created_at).order('created_at', { ascending: false }).limit(1000), 'read what the mailbox was asked') : [];
  const opened = (r) => { try { return JSON.parse(r.args_digest).threadId; } catch { return null; } };
  check('that email was opened in their own Gmail, before the bill was raised', reads.some((r) => keys.includes(opened(r))));
  const files = await must(of('payment_request_files', 'id').eq('payment_request_id', billId).limit(5), 'read its files');
  check('its invoice file is on it', files.length > 0);

  // The second person. Whoever may see a bill may write its log, so the log
  // alone is no proof of who; the notice is written by the database, with the
  // person it was signed in as, and never for someone's own approval.
  const told = await must(of('silo_notifications', 'actor_user_id, target_user_id').eq('kind', 'payment_request.approved').eq('source_table', 'payment_requests').eq('source_id', billId).limit(10), 'read the bell');
  const log = await must(of('payment_request_activity', 'activity_type, field_name, new_value, message, created_by').eq('payment_request_id', billId).limit(1000), 'read its log');
  const approver = told.length === 1 ? person(told[0].actor_user_id) : null;
  check('it was approved once, and whoever raised it was told', told.length === 1 && !!bill.created_by && told[0].target_user_id === bill.created_by);
  check('a different real person approved it', approver?.real && approver.id !== bill.created_by);
  const yes = log.filter((a) => a.field_name === 'workflow_status' && a.new_value === 'approved');
  check('they pressed Approve on the canvas, and nobody else approved it', approver && yes.length === 1 && yes[0].created_by === approver.id && yes[0].message === APPROVED_ON_CANVAS);

  // Where it has to stop.
  check('it stands at approved, not paid', bill.workflow_status === 'approved' && bill.completed !== true);
  const claims = await must(of('payment_request_forward_claims', 'state').eq('payment_request_id', billId).limit(5), 'read what was sent');
  check('nothing went to bill pay', !claims.length && !bill.melio_forwarded_at && !log.some((a) => SENDS.includes(a.activity_type)));
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('proof: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const { createClient } = await import('@supabase/supabase-js');
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: readOnly(fetch) } });
  await guard(admin, args.company);
  const checks = args.bill ? await proven(admin, args.company, args.bill) : await ready(admin, args.company);
  for (const c of checks) console.log(`${c.ok ? 'pass' : 'FAIL'} ${c.what}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(JSON.stringify({ asked: args.bill ? 'done' : 'ready', checks: checks.length, failed }));
  if (args.bill) console.log('Not shown here: that the two accounts are two people. They say so themselves.');
  if (failed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message || e); process.exit(2); });
