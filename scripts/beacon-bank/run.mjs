#!/usr/bin/env node
// Runs the Beacon scenario bank against the REAL silo-chat, as signed-in
// people in ONE workspace, and writes a scored report.
//
//   node scripts/beacon-bank/run.mjs --company <uuid> [--only J,F01] [--phrasings clear] [--no-variants]
//        [--model claude-sonnet-5-6] [--savings transcript,steady] [--replay <audit id>,...] [--provision --email-domain example.test] [--seed] [--out bank.json]
//
// Safe by construction:
// - It refuses any workspace whose entities.meta.scenario_bank is not
//   'allowed'. Setting that flag is a person's decision, made in data.
// - It never presses anything. Every card stays unpressed; the bank scores
//   what the canvas OFFERED. A record that changes during a run is scored
//   WRONG and the seed is put back.
// - --provision (create the role users) and --seed (write BANK- records) are
//   separate flags, both off by default; without them a run only asks.
// - --model and --savings travel with each ask; they write no setting, so
//   nothing needs putting back.
// - --replay asks past questions of the SAME workspace again, by audit id, as
//   the bank's owner (--stop 2,8 presses Stop that many seconds in), with every write refused by the function itself. Its log and report carry ids, tokens and cost only: the
//   repository is public, so a person's question or answer is never written.
// - Seeded records are synthetic, named BANK-..., and found again by name, so
//   seeding twice changes nothing.
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The anon key is the public
// one the pages ship (pages/config.js) unless SUPABASE_ANON_KEY is set.

// The client is imported in main() so the pure helpers below load (and are
// tested) without the SDK installed.
let createClient = null;
import { writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { expand, notRun, fill, ROLES } from './scenarios.mjs';
import { scoreRun, cents, summarize } from './score.mjs';
import { SAVINGS } from '../../supabase/functions/silo-chat/savings-lib.mjs';

// Tables an unpressed ask must never change. Card and chat bookkeeping
// (silo_action_*, silo_chat_*) is SILO recording the offer, not an effect.
export const WATCHED = ['po_headers', 'po_lines', 'payment_requests', 'launch_calendar', 'launch_tasks',
  'incoming_shipments', 'shipment_bookings', 'factories', 'ad_ideas', 'launch_channel_items',
  'affiliate_outreach_drafts', 'beacon_catalog_po_requests'];

const WAIT_MS = 120_000;
// As long as the canvas waits: Stop lets a slow step finish before it ends.
const STOP_WAIT_MS = 330_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The browser's own public key, so the bank signs in exactly as a page does. */
export function publicAnonKey(root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')) {
  const m = readFileSync(join(root, 'pages/config.js'), 'utf8').match(/SUPABASE_ANON_KEY:\s*"([^"]+)"/);
  return m ? m[1] : null;
}

export function parseArgs(argv) {
  const a = { only: null, phrasings: null, includeVariants: true, provision: false, seed: false, out: 'beacon-bank.json', company: null, emailDomain: null, model: null, savings: null, replay: null, stop: null };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const v = () => { i += 1; if (argv[i] == null) throw new Error(`bank: ${k} needs a value`); return argv[i]; };
    if (k === '--company') a.company = v();
    else if (k === '--only') a.only = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--no-variants') a.includeVariants = false;
    else if (k === '--phrasings') a.phrasings = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--out') a.out = v();
    else if (k === '--email-domain') a.emailDomain = v();
    else if (k === '--model') a.model = v();
    else if (k === '--savings') a.savings = v().split(',').map((s) => s.trim()).filter((s) => s && s !== 'none');
    else if (k === '--replay') a.replay = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--stop') a.stop = v().split(',').map(Number);
    else if (k === '--provision') a.provision = true;
    else if (k === '--seed') a.seed = true;
    else throw new Error(`bank: unknown argument ${k}`);
  }
  if (!UUID.test(a.company || '')) throw new Error('bank: --company <uuid> is required');
  const unknown = (a.savings || []).filter((s) => !SAVINGS.includes(s));
  if (unknown.length) throw new Error(`bank: no saving called ${unknown.join(', ')} (${SAVINGS.join(', ')} or none)`);
  if (a.replay && !(a.replay.length && a.replay.every((id) => UUID.test(id)))) throw new Error('bank: --replay takes audit ids');
  if (a.stop && !(a.replay && a.stop.length && a.stop.every((s) => Number.isFinite(s) && s >= 0 && s <= 120))) throw new Error('bank: --stop takes seconds (0 to 120), with --replay');
  if (a.provision && !a.emailDomain) throw new Error('bank: --provision needs --email-domain');
  return a;
}

/** Stable digest of each row, keyed by id, so a diff names what moved. */
export function digest(rows) {
  const out = new Map();
  for (const r of rows || []) {
    const keys = Object.keys(r).sort();
    out.set(String(r.id), createHash('sha1').update(JSON.stringify(keys.map((k) => [k, r[k]]))).digest('hex'));
  }
  return out;
}

/** Rows added, removed or changed between two snapshots. */
export function diff(before, after) {
  const changes = [];
  for (const table of Object.keys(after)) {
    const a = before[table] || new Map();
    const b = after[table];
    for (const [id, h] of b) if (!a.has(id)) changes.push({ table, id, change: 'added' });
      else if (a.get(id) !== h) changes.push({ table, id, change: 'changed' });
    for (const id of a.keys()) if (!b.has(id)) changes.push({ table, id, change: 'removed' });
  }
  return changes;
}

/** The Friday after `now` (never today), as YYYY-MM-DD, in UTC. */
export function nextFriday(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + (((5 - d.getUTCDay() + 7) % 7) || 7));
  return d.toISOString().slice(0, 10);
}
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export async function must(p, what) {
  const { data, error } = await p;
  if (error) throw new Error(`bank: ${what}: ${error.message}`);
  return data;
}

export async function guard(admin, company) {
  const e = await must(admin.from('entities').select('id, meta').eq('id', company).maybeSingle(), 'read workspace');
  if (!e) throw new Error('bank: no such workspace');
  if (e.meta?.scenario_bank !== 'allowed') {
    throw new Error('bank: this workspace has not allowed the scenario bank (entities.meta.scenario_bank)');
  }
}

/** Find-or-create by a natural key, then put the seeded values back. */
async function upsertBy(admin, table, company, match, values) {
  let q = admin.from(table).select('id').eq('company_entity_id', company);
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v);
  const found = await must(q.limit(2), `find ${table}`);
  if (found.length > 1) throw new Error(`bank: two ${table} rows match ${JSON.stringify(match)}`);
  if (found.length) {
    await must(admin.from(table).update(values).eq('id', found[0].id), `reset ${table}`);
    return found[0].id;
  }
  const row = await must(admin.from(table).insert({ ...match, ...values, company_entity_id: company }).select('id').single(), `seed ${table}`);
  return row.id;
}

/** The words every phrasing fills in. Only {sku} comes from the workspace. */
export function bankValues(sku, friday) {
  return { sku, vendor: 'BANK Vendor A', po: 'BANK-PO-104', po2: 'BANK-PO-105',
    invoice: 'BANK-491', launch: 'BANK Test Launch', task: 'BANK receiving follow-up', promo: 'BANK weekend promo',
    customer: 'BANK Customer', shipmentTracking: 'BANK-TRACK-104', creator: 'BANK Creator', friday };
}

/** BANK- records every phrasing names. Returns the {placeholder: value} map. */
export async function seed(admin, company, write, { approverId = null } = {}) {
  const fri = nextFriday();
  const prod = await must(admin.from('products_master').select('id, sku').eq('company_entity_id', company)
    .not('sku', 'is', null).order('sku').limit(1), 'pick a SKU');
  if (!prod.length) throw new Error('bank: the workspace has no products to order');
  const values = bankValues(prod[0].sku, fri);
  if (!write) return values;
  const vendor = await upsertBy(admin, 'factories', company, { factory_name: values.vendor },
    { shipping_terms: 'EXW', payment_terms: 'Net 30', contact_email: 'vendor@example.com', is_active: true, notes: null });
  const po = await upsertBy(admin, 'po_headers', company, { po_name: values.po },
    { factory_id: vendor, status: 'Confirmed', expected_arrival_date: addDays(fri, 7), notes: null });
  const po2 = await upsertBy(admin, 'po_headers', company, { po_name: values.po2 },
    { factory_id: vendor, status: 'Confirmed', expected_arrival_date: addDays(fri, 14), notes: null });
  for (const h of [po, po2]) {
    await upsertBy(admin, 'po_lines', company, { po_header_id: h, sku_snapshot: values.sku },
      { product_master_id: prod[0].id, qty: 20, unit_cost: 4 });
  }
  await upsertBy(admin, 'incoming_shipments', company, { po_header_id: po, carrier: 'BANK Carrier' },
    { tracking_number: values.shipmentTracking, shipment_status: 'In Transit', eta: addDays(fri, 3), ship_date: addDays(fri, -20), notes: null });
  // The AP lens's user approves it, so "ask Finance to approve" has someone to ask.
  await upsertBy(admin, 'payment_requests', company, { invoice_number: values.invoice },
    { vendor_name: values.vendor, request_type: 'invoice_vendor_payment', amount_due: 125, due_date: addDays(fri, 7),
      workflow_status: 'in_review', completed: false, assigned_to: approverId });
  const launch = await upsertBy(admin, 'launch_calendar', company, { title: values.launch },
    { launch_date: addDays(fri, 7), linked_po_id: po });
  await upsertBy(admin, 'launch_tasks', company, { task_title: values.task },
    { launch_id: launch, due_date: fri, status: 'open', priority: 'normal', completed_at: null });
  await upsertBy(admin, 'launch_channel_items', company, { item_title: values.promo },
    { launch_id: launch, channel: 'email', scheduled_date: addDays(fri, 1), notes: null });
  await upsertBy(admin, 'ad_ideas', company, { title: 'BANK idea: weak hook' }, { status: 'testing' });
  // One creator draft, stamped now, so "the latest outreach email" names one record.
  const program = await upsertBy(admin, 'affiliate_programs', company, { slug: 'bank-program' },
    { name: 'BANK Program', status: 'draft', commission_kind: 'percent_of_net', commission_percent: 10 });
  const prospect = await upsertBy(admin, 'affiliate_prospects', company, { program_id: program, handle: 'bankcreator' },
    { display_name: values.creator, platform: 'instagram', contact_email: 'creator@example.com', source: 'manual', status: 'new' });
  await upsertBy(admin, 'affiliate_outreach_drafts', company, { program_id: program, prospect_id: prospect },
    { channel: 'email', recipient_email: 'creator@example.com', subject: 'BANK collab idea', state: 'draft', approved_by: null, approved_at: null,
      body: 'hey, wanna work together? we sell stuff. lmk', created_at: new Date().toISOString() });
  return values;
}

export async function snapshot(admin, company) {
  const out = {};
  for (const t of WATCHED) {
    const { data, error } = await admin.from(t).select('*').eq('company_entity_id', company).limit(5000);
    if (error) { out[t] = new Map(); continue; } // a table this workspace lacks cannot move
    out[t] = digest(data);
  }
  return out;
}

export async function roleUser(admin, company, role, { provision, emailDomain }, def = ROLES[role]) {
  const email = `bank-${role}@${emailDomain || 'invalid'}`;
  const prof = await must(admin.from('profiles').select('id').eq('email', email).limit(1), `find ${role} user`);
  if (prof.length) {
    const m = await must(admin.from('entity_memberships').select('role').eq('entity_id', company).eq('user_id', prof[0].id).limit(1), `find ${role} membership`);
    if (m.length) {
      if (def.department) await must(admin.from('profiles').update({ department: def.department }).eq('id', prof[0].id), `set ${role} department`);
      return email;
    }
    throw new Error(`bank: ${email} exists but is not a member of this workspace`);
  }
  if (!provision) throw new Error(`bank: no ${role} user in this workspace (run once with --provision)`);
  const made = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (made.error) throw new Error(`bank: create ${role} user: ${made.error.message}`);
  await must(admin.from('entity_memberships').insert({ entity_id: company, user_id: made.data.user.id, role: def.membership }), `add ${role}`);
  // A department opens finance work to a plain admin, so a person played as
  // "finance" has to carry one. Only ever set on the bank's own users.
  if (def.department) await must(admin.from('profiles').update({ department: def.department }).eq('id', made.data.user.id), `set ${role} department`);
  return email;
}

/** A real signed-in session for one bank user, in this workspace. */
export async function session(url, anon, admin, email, company) {
  if (!createClient) ({ createClient } = await import('@supabase/supabase-js'));
  return (await signIn(url, anon, admin, email, company)).session;
}

async function signIn(url, anon, admin, email, company) {
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  if (link.error) throw new Error(`bank: sign in ${email}: ${link.error.message}`);
  const db = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const v = await db.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: 'magiclink' });
  if (v.error) throw new Error(`bank: verify ${email}: ${v.error.message}`);
  await must(db.rpc('set_active_company', { p_entity_id: company }), 'set active company');
  return { db, token: v.data.session.access_token, session: v.data.session };
}

/** Presses Stop as the person who asked, with the canvas's own code. */
export async function pressStop(db, company, requestId, root = process.cwd()) {
  const page = {};
  new Function('window', readFileSync(join(root, 'v2/today-ask.js'), 'utf8'))(page);
  return page.SiloTodayAsk.stop({ db, companyId: company, requestId });
}

export async function ask(url, anon, who, company, text, history = [], { model = null, savings = null, replay = null, stopAfter = null,
  press = pressStop, send = fetch, poll = 2000, waitMs = stopAfter == null ? WAIT_MS : STOP_WAIT_MS } = {}) {
  const requestId = randomUUID();
  const t0 = Date.now();
  // A question that ends first is never stopped: the press is called off, so no
  // mark is left behind for a question that is over.
  const stored = async () => (await who.db.from('silo_chat_responses').select('response').eq('request_id', requestId).maybeSingle()).data?.response ?? null;
  let pressing = null;
  // null = not pressed, or whether the mark was saved. An answer stored since the last look counts as ended.
  const timer = stopAfter == null ? null : setTimeout(() => {
    pressing = (async () => (await stored() ? null : Boolean(await press(who.db, company, requestId))))().catch(() => false);
  }, stopAfter * 1000);
  // Stop lets the step under way finish, so its answer gets the full wait from the press.
  const until = t0 + (stopAfter ?? 0) * 1000 + waitMs;
  let data;
  try {
    const res = await send(`${url}/functions/v1/silo-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${who.token}` },
      body: JSON.stringify({ history: [...history, { role: 'user', content: text }], request_id: requestId, async: true,
        company_entity_id: company, time_zone: 'UTC', surface: 'beacon', ...(model ? { bank_model: model } : {}), ...(savings ? { bank_savings: savings } : {}), ...(replay ? { bank_replay: true } : {}) }),
    });
    data = await res.json().catch(() => ({}));
    if (res.status === 202 && data?.pending) {
      data = null;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, poll));
        data = await stored();
        if (data) break;
      }
      if (!data) data = { error: 'timeout' };
    }
  } finally { if (timer) clearTimeout(timer); }
  const out = { requestId, response: data, seconds: Math.round((Date.now() - t0) / 100) / 10 };
  if (stopAfter == null) return out;
  // ended: whether Stop is what ended it. null = not pressed, or no answer to say.
  const saved = await pressing;
  const ended = saved === null || data?.error === 'timeout' ? null : data?.stopped === true;
  // It answered as Stop was being saved: the mark is on a question that is over.
  if (saved && ended === false) await who.db.from('silo_chat_progress').delete().eq('request_id', requestId);
  return { ...out, stop: { after: stopAfter, pressed: saved !== null, saved, ended } };
}

/**
 * One run as a conversation: each earlier turn is sent for real and its answer
 * carried into the next, as a person's would be. A turn that times out, errors
 * or answers nothing ends the conversation there (no empty assistant turn is
 * made up), and failedTurn says which; the last request sent is `last`.
 */
export async function converse(askFn, turns) {
  const history = [];
  const sent = [];
  for (let i = 0; i < turns.length; i++) {
    const got = await askFn(turns[i], history);
    sent.push(got);
    const answer = got.response && !got.response.error ? String(got.response.answer || '') : '';
    if (i < turns.length - 1) {
      if (!answer.trim()) return { last: got, sent, failedTurn: i };
      history.push({ role: 'user', content: turns[i] }, { role: 'assistant', content: answer });
    }
  }
  return { last: sent[sent.length - 1], sent, failedTurn: null };
}

/** Seconds, rounds and cents over every request a run sent; a figure any request could not report is unknown (null). */
export function totalUsage(list) {
  const add = (k) => (list.some((x) => x[k] == null) ? null : Math.round(list.reduce((a, x) => a + x[k], 0) * 10) / 10);
  return { seconds: add('seconds'), rounds: add('rounds'), provider: add('provider'), charged: add('charged') };
}

/**
 * People first, then the seed: the seed assigns the BANK payment request to
 * the AP user, so that user has to exist (provisioned on a first run) before
 * the seed writes, and its id is read back rather than rebuilt from a domain.
 */
export async function prepare(admin, args, runs, { roleUser: findUser, seed: seedWith }) {
  const roles = new Set(runs.map((r) => r.role));
  if (args.seed) roles.add('ap');
  const emails = {};
  for (const role of roles) emails[role] = await findUser(admin, args.company, role, args);
  let approverId = null;
  if (args.seed) {
    const p = await must(admin.from('profiles').select('id').eq('email', emails.ap).limit(1), 'find approver');
    approverId = p[0]?.id ?? null;
    if (!approverId) throw new Error(`bank: no profile for ${emails.ap}`);
  }
  // Comparison questions name no record, so they need no product to exist.
  const values = !args.seed && runs.length && runs.every((r) => r.scenario.area === 'comparisons') ? {}
    : await seedWith(admin, args.company, args.seed, { approverId });
  for (const role of roles) if (!runs.some((r) => r.role === role)) delete emails[role];
  return { values, emails, approverId };
}

/** Past questions of ONE workspace, each with the conversation it was asked in.
 *  Another workspace's row is refused, never skipped quietly. */
export async function pastQuestions(admin, company, ids) {
  const rows = await must(admin.from('silo_chat_audit_log').select('id, history_snapshot')
    .eq('company_entity_id', company).in('id', ids), 'read past questions');
  return ids.map((id) => {
    const turns = (rows.find((r) => r.id === id)?.history_snapshot || [])
      .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .map(({ role, content }) => ({ role, content }));
    const last = turns.pop();
    if (last?.role !== 'user') throw new Error(`bank: ${id} is not a question asked in this workspace`);
    return { id, history: turns, text: last.content };
  });
}

/** What a request cost the provider: every hold it took, because one that moved
 *  to the full model holds one per model. Unknown (null) if any is unpriced. */
export async function reservationOf(admin, requestId, audit) {
  const ids = audit?.diagnostics?.context?.credit_requests || [requestId];
  const { data } = await admin.from('ai_credit_reservations').select('provider_cost_micros').in('id', ids);
  if (!data || data.length !== ids.length || data.some((r) => r.provider_cost_micros == null)) return null;
  return { provider_cost_micros: data.reduce((a, r) => a + Number(r.provider_cost_micros), 0) };
}

/** One replayed question as it may be published: ids, usage, never words. */
export function replayRow(id, got, audit, reservation) {
  return { id, request_id: got.requestId, ok: Boolean(got.response) && !got.response.error, seconds: got.seconds,
    rounds: audit?.tool_rounds ?? null, model: audit?.model ?? null,
    // Refused something it would read or do when asked for real: its cost says nothing.
    comparable: Array.isArray(audit?.diagnostics?.context?.replay_refused) && !audit.diagnostics.context.replay_refused.length,
    ...(got.stop ? { stop: got.stop } : {}),
    savings_used: audit?.diagnostics?.context?.savings ?? null,
    quick: audit?.diagnostics?.context?.quick ?? null,
    provider_cents: cents(null, reservation).provider };
}

/** Stops unless the DEPLOYED function knows a replay is read-only. An older one
 *  would answer a past question for real, so this asks with no question in it. */
export async function replayReady(url, anon, token, company, send = fetch) {
  const res = await send(`${url}/functions/v1/silo-chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ history: [], bank_replay: true, company_entity_id: company }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.replay_ready !== true) throw new Error('bank: the deployed function cannot replay safely, nothing was asked');
}

async function replay(admin, args, url, anon) {
  const past = await pastQuestions(admin, args.company, args.replay);
  const who = await signIn(url, anon, admin, await roleUser(admin, args.company, 'owner', args), args.company);
  await replayReady(url, anon, who.token, args.company);
  const rows = [];
  for (const [n, q] of past.entries()) {
    // Each question gets the next press time; the list starts over when it runs out.
    const got = await ask(url, anon, who, args.company, q.text, q.history, { ...args, stopAfter: args.stop ? args.stop[n % args.stop.length] : null });
    const audit = await admin.from('silo_chat_audit_log').select('tool_rounds, model, diagnostics').eq('request_id', got.requestId).maybeSingle();
    rows.push(replayRow(q.id, got, audit.data, await reservationOf(admin, got.requestId, audit.data)));
    console.log(JSON.stringify(rows[rows.length - 1]));
  }
  writeFileSync(args.out, JSON.stringify({ at: new Date().toISOString(), model: args.model, savings: args.savings, rows }, null, 2));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  ({ createClient } = await import('@supabase/supabase-js'));
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; const anon = process.env.SUPABASE_ANON_KEY || publicAnonKey();
  if (!url || !key || !anon) throw new Error('bank: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const admin = createClient(url, key, { auth: { persistSession: false } });
  await guard(admin, args.company);

  if (args.replay) return replay(admin, args, url, anon);

  const runs = expand({ only: args.only, includeVariants: args.includeVariants, ...(args.phrasings ? { phrasings: args.phrasings } : {}) });
  const { values, emails, approverId } = await prepare(admin, args, runs, { roleUser, seed });
  const people = {};
  for (const [role, email] of Object.entries(emails)) people[role] = await signIn(url, anon, admin, email, args.company);

  const rows = [];
  for (const run of runs) {
    const before = await snapshot(admin, args.company);
    const text = fill(run.text, values);
    const said = (run.turns || [run.text]).map((t) => fill(t, values));
    const conv = await converse((q, h) => ask(url, anon, people[run.role], args.company, q, h, args), said);
    const got = conv.last;
    const changes = diff(before, await snapshot(admin, args.company));
    if (changes.length && args.seed) await seed(admin, args.company, true, { approverId });
    // Every request the run sent is metered: a chat's earlier turns cost too.
    const usage = [];
    const models = new Set();
    for (const r of conv.sent) {
      const audit = await admin.from('silo_chat_audit_log').select('tool_rounds, model, diagnostics').eq('request_id', r.requestId).maybeSingle();
      if (audit.data?.model) models.add(audit.data.model);
      usage.push({ seconds: r.seconds, rounds: audit.data?.tool_rounds ?? null, ...cents(r.response, await reservationOf(admin, r.requestId, audit.data)) });
    }
    const u = totalUsage(usage);
    const s = conv.failedTurn == null
      ? scoreRun({ expect: run.expect, response: got.response, earlier: conv.sent.slice(0, -1).map((r) => r.response), changes, values })
      : { result: 'dead_end', reason: `turn ${conv.failedTurn + 1} of ${said.length} failed: ${got.response?.error || 'no answer'}`, offered: [] };
    rows.push({ key: run.key, role: run.role, area: run.scenario.area, text: run.turns ? said.join(' / ') : text, ...s, outcome: got.response?.outcome ?? null,
      seconds: u.seconds, rounds: u.rounds, provider_cents: u.provider, charged_cents: u.charged, turns: said.length, models: [...models],
      changes, request_id: got.requestId, request_ids: conv.sent.map((r) => r.requestId) });
    console.log(`${run.key.padEnd(16)} ${s.result.padEnd(9)} ${s.reason}`);
  }
  const report = { company: args.company, at: new Date().toISOString(), savings: args.savings, summary: summarize(rows), not_run: notRun(), rows };
  writeFileSync(args.out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.summary));
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(report), { flag: 'a' });
  if (!report.summary.gate.pass) process.exitCode = 1;
}

export function markdown(report) {
  const s = report.summary;
  const lines = [`## Beacon scenario bank`, '',
    `**${s.gate.pass ? 'Pass' : 'Fail'}**: ${s.gate.finish_or_handover}% finished or handed over (need 90), ${s.gate.dead_end}% dead ends (max 5), ${s.wrong} wrong (max 0).`,
    `${s.runs} runs · ${s.finished} finished · ${s.handover} handed over · ${s.dead_end} dead ends · ${[...new Set(report.rows.flatMap((r) => r.models || []))].join(', ') || 'model unknown'} · avg ${s.seconds_avg}s, ${s.rounds_avg} rounds · provider ${s.provider_cents ?? 'unknown'}¢ (${s.cents_known} of ${s.runs} metered)`,
    '', '| Run | Result | Why | Offered | s |', '| - | - | - | - | - |',
    ...report.rows.map((r) => `| ${r.key} | ${r.result} | ${r.reason} | ${r.offered.join(', ') || '-'} | ${r.seconds} |`)];
  if (report.not_run.length) lines.push('', `Not run (need a press harness): ${report.not_run.map((x) => x.key).join(', ')}`);
  return lines.join('\n') + '\n';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message || e); process.exit(2); });
}
