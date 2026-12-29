// SILO canvas and proactive usage (20261228230000), through the real wiring:
// the real credit migrations on Postgres, the real meter, and the real
// silo-today-background handler with only the model and business reads faked.
//
//   1. Each request is one ledger row, whatever is retried, polled or replayed.
//   2. Failed work, and work that asks no model, charges nothing.
//   3. Past rows are not rewritten; On Deck's past charges still add up.
//   4. The price, the invoice line and the daily limits do not move.
//   5. One company never sees another's usage.
//
// Mutations (CANVAS_AI_USAGE_MUTATION=<name>, each must fail the suite):
//   history-under-ask  earlier investigations stay on the Ask SILO line
//   on-deck-refused    the feature check loses On Deck, so its past rows are refused
//   failures-cost      a failed investigation is shown with a cost
//   every-company      the investigations table is not held to one company
//   summary-any-company the period usage is not held to one company
//   asks-as-looks      a canvas question is counted as an investigation
//   replay-refuses     replaying the older feature check refuses the new rows
//   runner-as-ask      the runner still files its work under Ask SILO
//   client-label       a browser may call the helper behind the lines
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e && e.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const NEW = 'supabase/migrations/20261228230000_canvas_ai_usage.sql';
const OLD_CHECK = 'supabase/migrations/20261110100000_affiliate_ai_research.sql';
const BG = 'supabase/functions/silo-today-background/';
const MUTATIONS = {
  'history-under-ask': [NEW, "case when p_feature = 'ask_silo' and p_source_ref is not null then 'silo_proactive' else p_feature end", 'p_feature'],
  'on-deck-refused': [NEW, "array['ask_silo', 'on_deck', 'card_coding'", "array['ask_silo', 'card_coding'"],
  'failures-cost': [NEW, "case when r.status = 'settled' and r.outcome = 'succeeded'\n", 'case when true\n'],
  'every-company': [NEW, 'where r.company_entity_id = v_co and', 'where'],
  'summary-any-company': [NEW, 'where company_entity_id = v_co and enforced = v_enforced\n', 'where enforced = v_enforced\n'],
  'asks-as-looks': [NEW, "(r.feature, r.source_ref) = 'silo_proactive'", "(r.feature, r.source_ref) in ('silo_proactive', 'silo_canvas')"],
  'replay-refuses': [OLD_CHECK, "and pg_get_constraintdef(oid) like '%affiliate_research%'", 'and false'],
  'runner-as-ask': [BG + 'findings.mjs', "feature: 'silo_proactive'", "feature: 'ask_silo'"],
  'client-label': [NEW, 'revoke all on function public.ai_credit_usage_feature(text, text) from public, anon, authenticated;', ''],
};
const mutation = process.env.CANVAS_AI_USAGE_MUTATION || '';
assert.ok(!mutation || MUTATIONS[mutation], `Unknown mutation ${mutation}`);
const root = new URL('../../', import.meta.url);
const read = async (p) => {
  const text = await readFile(new URL(p, root), 'utf8');
  const [file, from, to] = MUTATIONS[mutation] || [];
  if (file !== p) return text;
  if (!text.includes(from)) { console.error(`mutation ${mutation} is stale`); process.exit(1); }
  return text.split(from).join(to);
};

const db = new PGlite({ extensions: { pgcrypto } });
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };
async function as(user, fn, role = 'authenticated') {
  await db.exec('set role ' + role);
  await q("select set_config('request.jwt.claim.sub',$1,false)", [user || '']);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
// The service client the functions hold, on the real database.
const service = {
  rpc: async (name, args) => {
    const keys = Object.keys(args);
    try {
      const r = await as(null, () => one(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map((k) => args[k])), 'service_role');
      return { data: r.r, error: null };
    } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
  },
};

const owner = randomUUID(), member = randomUUID(), rival = randomUUID(), A = randomUUID(), B = randomUUID();
await db.exec(await read('scripts/tests/stripe-db-bootstrap.sql'));
await q(`insert into auth.users(id,email) values ($1,'o@a.test'),($2,'m@a.test'),($3,'r@b.test')`, [owner, member, rival]);
await q(`insert into public.entities(id,module,entity_type,entity_key,title) values ($1,'finance_hub','company','a','A'),($2,'finance_hub','company','b','B')`, [A, B]);
await q(`insert into public.profiles(id,email,role,is_active,active_company_id) values
  ($1,'o@a.test','owner',true,$4),($2,'m@a.test','user',true,$4),($3,'r@b.test','owner',true,$5)`, [owner, member, rival, A, B]);
await q(`insert into public.entity_memberships(entity_id,user_id,role) values ($1,$3,'owner_admin'),($1,$4,'member'),($2,$5,'owner_admin')`, [A, B, owner, member, rival]);
await db.exec(await read('supabase/migrations/20260919120000_stripe_billing_and_connect.sql'));
await db.exec(`
  alter table public.silo_chat_schema_catalog add column if not exists relkind text;
  alter table public.silo_chat_schema_catalog add column if not exists columns jsonb not null default '[]'::jsonb;
  create or replace function public.refresh_chat_schema_catalog() returns void language sql as $f$ select $f$;
  alter table public.entities add column if not exists meta jsonb;
  alter table public.profiles add column if not exists name text;
  create or replace function public.silo_company_timezone(p_company uuid default null) returns text language sql stable as $f$ select 'UTC'::text $f$;
  create or replace function public.is_platform_admin() returns boolean language sql stable as $f$ select false $f$;
  create function public.silo_findings_on(p_company uuid, p_user uuid) returns boolean language sql stable as $f$ select true $f$;
  create function public.silo_bg_person_cap(p_company uuid) returns integer language sql stable as $f$ select (meta ->> 'today_background_per_person_day')::int from public.entities where id = p_company $f$;
  create function public.silo_bg_budget_left(p_company uuid) returns integer language sql stable as $f$ select 150 $f$;
  create function public.silo_minimum_usd(p_company uuid) returns numeric language sql stable as $f$ select 250::numeric $f$;
  create table public.affiliate_prospects (source text);`);
await db.exec(await read('supabase/migrations/20261001120000_ai_credit_billing.sql'));
await db.exec(await read(OLD_CHECK));
await db.exec(await read('supabase/migrations/20261130043000_billing_usage_invoicing.sql'));
await db.exec(`
  create or replace function public.billing_source_for_company(p_company uuid) returns text language sql stable as $f$ select 'stripe'::text $f$;
  create table if not exists public.shopify_app_subscriptions (company_entity_id uuid primary key, cycle_start_at timestamptz, cycle_end_at timestamptz);`);
await db.exec(await read('supabase/migrations/20261203234500_ai_credit_and_ceiling_follow_the_rail.sql'));

const MODEL = 'claude-test';
await q(`insert into public.ai_provider_rates(model,effective_from,input_micros_per_token,output_micros_per_token,cache_read_micros_per_token,
  cache_write_5m_micros_per_token,cache_write_1h_micros_per_token,web_search_micros_per_request) values ($1, now()-interval '1 day', 2, 10, 0.2, 2.5, 4, 10000)`, [MODEL]);
await q(`insert into public.ai_billing_settings(id,mode,customer_multiplier_bps) values (true,'shadow',15000)`);
await q(`update public.entities set meta = '{"today_background_per_person_day": 15, "today_background_per_day": 150}' where id = $1`, [A]);

// The functions as they ship, from a copy that carries any mutation.
const dir = join(tmpdir(), `canvas-usage-${process.pid}`);
for (const p of ['silo-chat/ai-credit-lib.mjs', 'silo-chat/provider-lib.mjs', 'silo-chat/model-request-lib.mjs', 'silo-today-background/handler.mjs', 'silo-today-background/findings.mjs']) {
  await mkdir(join(dir, p, '..'), { recursive: true });
  await writeFile(join(dir, p), await read('supabase/functions/' + p));
}
const { createCreditMeter } = await import(pathToFileURL(join(dir, 'silo-chat/ai-credit-lib.mjs')).href);
const { createBackgroundHandler } = await import(pathToFileURL(join(dir, 'silo-today-background/handler.mjs')).href);

const USE = { input: 1000, output: 100 };
const PRICE = 4500; // (1000*2 + 100*10) * 1.5
async function metered(feature, { id = randomUUID(), company = A, user = owner, ref = null, outcome = 'succeeded', usage = USE } = {}) {
  const m = createCreditMeter({ db: service, requestId: id, companyId: company, userId: user, feature, model: MODEL, sourceRef: ref });
  const opened = await m.open({ estInput: 1000, maxOutput: 1000 });
  if (opened.ok) await m.settle({ usage, outcome });
  return opened;
}
const summary = (who = owner) => as(who, async () => (await one('select public.ai_credit_summary() r')).r);
const lines = async (who) => Object.fromEntries((await summary(who)).usage_by_feature.map((f) => [f.feature, f]));
const looks = (who = owner) => as(who, async () => (await one('select public.silo_background_usage() r')).r);
const count = async (where = 'true') => Number((await one(`select count(*) n from public.ai_credit_reservations where ${where}`)).n);
const invoiced = async (company = A) => Number((await one(`select public.billing_usage_day_micros($1, (now() at time zone 'UTC')::date, 'ai') n`, [company])).n);

// ── What the ledger held before: an ask, two investigations (one failed), On Deck.
await metered('ask_silo');
await metered('ask_silo', { ref: randomUUID() });
await metered('ask_silo', { ref: randomUUID(), outcome: 'failed' });
await metered('on_deck', { ref: 'launch' });
await metered('ask_silo', { company: B, user: rival });
await metered('ask_silo', { company: B, user: rival, ref: randomUUID() });
const before = await q('select * from public.ai_credit_reservations order by id');
const invoicedBefore = await invoiced();

await db.exec(await read(NEW));
await db.exec(await read(NEW)); // idempotent

await test('no past row is rewritten, and the invoice figure does not move', async () => {
  assert.deepEqual(await q('select * from public.ai_credit_reservations order by id'), before);
  assert.equal(await invoiced(), invoicedBefore);
  assert.equal(invoicedBefore, 3 * PRICE);
});

await test('earlier investigations read as investigations; On Deck keeps its charges; the lines add up', async () => {
  const f = await lines();
  assert.deepEqual([f.ask_silo.succeeded, f.ask_silo.charged_micros], [1, PRICE]);
  assert.deepEqual([f.silo_proactive.succeeded, f.silo_proactive.charged_micros, f.silo_proactive.free_failures], [1, PRICE, 1]);
  assert.deepEqual([f.on_deck.succeeded, f.on_deck.charged_micros], [1, PRICE]);
  const s = await summary();
  assert.equal(s.used_this_period_micros, s.usage_by_feature.reduce((t, x) => t + x.charged_micros, 0));
  assert.equal('on_deck' in s, false, 'On Deck is not a live setting');
});

await test('a canvas question is one row and one charge; the same request again is refused', async () => {
  const id = randomUUID();
  assert.equal((await metered('silo_canvas', { id })).ok, true);
  assert.equal((await metered('silo_canvas', { id })).reason, 'duplicate');
  assert.equal((await metered('ask_silo', { id })).reason, 'duplicate', 'nor counted again as an Ask SILO question');
  assert.equal(await count(`id = '${id}'`), 1);
  const f = await lines();
  assert.deepEqual([f.silo_canvas.succeeded, f.silo_canvas.charged_micros, f.ask_silo.succeeded], [1, PRICE, 1]);
});

await test('a canvas question that fails is free, and asking again is its own single charge', async () => {
  for (const outcome of ['failed', 'timed_out']) await metered('silo_canvas', { outcome });
  await metered('silo_canvas');
  const f = (await lines()).silo_canvas;
  assert.deepEqual([f.succeeded, f.free_failures, f.charged_micros], [2, 2, 2 * PRICE]);
});

// ── The runner itself ───────────────────────────────────────────────────────
const KEY = 'k'.repeat(20);
const finding = () => ({ id: randomUUID(), token: 't', version: 1, company_entity_id: A, user_id: owner, tools: [], source: { headline: 'h' }, records: [], options: [] });
const event = () => ({ event_id: randomUUID(), company_entity_id: A, table_name: 'po_headers', record_kind: 'po', label: 'Purchase order', watched: ['status'], record_id: 'r', grant_id: 'g', user_id: owner, tools: ['po_detail'] });
async function runBackground({ findings = [], events = [], replies }) {
  let models = 0;
  const base = { silo_check_claim: () => [], silo_finding_claim: () => findings.shift() || null, silo_finding_looked: () => 'prepared', silo_finding_unlook: () => null,
    silo_bg_claim: () => (events.length ? [events.shift()] : []), silo_bg_prepare: () => 'prepared', silo_bg_release: () => null,
    silo_delegate_tools_for: () => [{ tool_key: 'po_detail', record_kind: 'po', label: 'PO', description: 'PO' }] };
  const none = { select: () => none, eq: () => none, then: (ok) => ok({ data: [], error: null }) };
  const handler = createBackgroundHandler({
    env: (n) => ({ SILO_CRON_KEY: KEY, ANTHROPIC_API_KEY: 'x', TODAY_BACKGROUND_MODEL: MODEL })[n],
    createDb: () => ({ from: () => none, rpc: async (n, a) => (n.startsWith('ai_credit_') ? service.rpc(n, a) : { data: base[n](a), error: null }) }),
    fetchImpl: async () => {
      const r = replies[models++] ?? replies.at(-1);
      if (r.status) return new Response(JSON.stringify({ error: { type: r.type } }), { status: r.status, headers: { 'retry-after': '0' } });
      return new Response(JSON.stringify({ content: r, usage: { input_tokens: 1000, output_tokens: 100 } }), { status: 200 });
    },
  });
  const res = await handler(new Request('https://x/f', { method: 'POST', headers: { 'x-silo-cron-key': KEY } }));
  return { body: await res.json(), models };
}
const PREPARE = [{ type: 'tool_use', id: 'p', name: 'prepare', input: { why: 'It blocks the order.', headline: 'The order is late.', quiet: false } }];

await test('a run with nothing to look into asks no model and writes no row', async () => {
  const n = await count();
  const r = await runBackground({ replies: [PREPARE] });
  assert.equal(r.models, 0); assert.equal(await count(), n);
});

await test('each investigation is one row at the measured price, for the person and company it ran for', async () => {
  const f = finding(), e = event();
  const r = await runBackground({ findings: [f], events: [e], replies: [PREPARE] });
  assert.deepEqual([r.body.findings, r.body.outcomes, r.models], [['prepared'], ['prepared'], 2]);
  for (const ref of [f.id, e.event_id]) {
    const rows = await q('select feature, outcome, company_entity_id co, user_id, computed_charge_micros::int charge, usage from public.ai_credit_reservations where source_ref = $1', [ref]);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].feature, rows[0].outcome, rows[0].co, rows[0].user_id, rows[0].charge], ['silo_proactive', 'succeeded', A, owner, PRICE]);
    assert.equal(rows[0].usage.input, 1000);
  }
});

await test('a provider retry inside one investigation is still one charge', async () => {
  const f = finding();
  const r = await runBackground({ findings: [f], replies: [{ status: 529, type: 'overloaded_error' }, PREPARE] });
  assert.equal(r.models, 2); assert.deepEqual(r.body.findings, ['prepared']);
  assert.deepEqual((await q('select computed_charge_micros::int c from public.ai_credit_reservations where source_ref = $1', [f.id])).map((x) => x.c), [PRICE]);
});

await test('a failed investigation is free in both places; the look that follows is its own charge', async () => {
  const was = (await lines()).silo_proactive, wasLooks = (await looks()).rows[0];
  const f = finding();
  assert.deepEqual((await runBackground({ findings: [f], replies: [{ status: 400, type: 'invalid_request_error' }] })).body.findings, ['failed']);
  assert.deepEqual((await runBackground({ findings: [f], replies: [[{ type: 'text', text: 'Hm.' }]] })).body.findings, ['failed']);
  let now = (await lines()).silo_proactive;
  assert.deepEqual([now.charged_micros, now.free_failures], [was.charged_micros, was.free_failures + 2]);
  assert.equal((await looks()).rows[0].charge_micros, wasLooks.charge_micros);
  await runBackground({ findings: [f], replies: [PREPARE] });
  now = (await lines()).silo_proactive;
  assert.equal(now.charged_micros, was.charged_micros + PRICE);
});

await test('the investigations table and the usage line agree, and the limits are as set', async () => {
  const u = await looks(), line = (await lines()).silo_proactive;
  assert.equal(u.rows.reduce((t, r) => t + r.charge_micros, 0), line.charged_micros);
  assert.equal(u.rows.reduce((t, r) => t + r.looks, 0), line.succeeded + line.free_failures);
  assert.deepEqual([u.per_person, u.per_company], [15, 150]);
  assert.equal(u.rows.some((r) => r.cost_micros != null), false, 'what SILO pays is not shown');
});

await test('each company sees its own usage only; a member sees no detail; a stranger sees nothing', async () => {
  const b = await lines(rival);
  assert.deepEqual(Object.keys(b).sort(), ['ask_silo', 'silo_proactive']);
  assert.deepEqual([b.ask_silo.succeeded, b.silo_proactive.succeeded], [1, 1]);
  assert.equal((await looks(rival)).rows.reduce((t, r) => t + r.looks, 0), 1);
  assert.equal((await metered('silo_canvas', { company: B, user: owner })).reason, 'not_a_member');
  assert.equal((await summary(member)).usage_by_feature, undefined);
  await assert.rejects(() => looks(member), /admin/);
  await assert.rejects(() => as(null, () => one('select public.silo_background_usage()'), 'anon'), /permission denied/);
  await assert.rejects(() => as(owner, () => one("select public.ai_credit_usage_feature('ask_silo', 'x')")), /permission denied/);
});

await test('both new lines go on the one AI invoice line, once each', async () => {
  const total = (await lines());
  const all = Object.values(total).reduce((t, f) => t + f.charged_micros, 0);
  assert.equal(await invoiced(), all);
  assert.equal(Number((await one(`select public.billing_usage_day_micros($1, (now() at time zone 'UTC')::date, 'affiliate_studio') n`, [A])).n), 0);
});

await test('with credit enforced: a hold, one charge inside it, and no credit means no row', async () => {
  await q(`update public.ai_billing_settings set mode = 'enforce'`);
  assert.equal((await metered('silo_canvas')).reason, 'insufficient_credit');
  await q(`insert into public.ai_credit_accounts(company_entity_id, purchased_micros) values ($1, 1000000)
    on conflict (company_entity_id) do update set purchased_micros = 1000000`, [A]);
  const n = await count('enforced');
  await metered('silo_canvas'); await metered('silo_proactive', { ref: randomUUID(), outcome: 'failed' });
  assert.equal(await count('enforced'), n + 2);
  assert.equal(Number((await one('select purchased_micros n from public.ai_credit_accounts where company_entity_id = $1', [A])).n), 1000000 - PRICE);
  await q(`update public.ai_billing_settings set mode = 'shadow'`);
});

await test('replaying the older feature check keeps the new rows', async () => {
  await db.exec(await read(OLD_CHECK));
  assert.equal((await metered('silo_canvas')).ok, true);
  await db.exec(await read(NEW));
});

await test('the verify check reads ok', async () => {
  const rows = await q(await read('supabase/verify_v2_schema.d/canvas_ai_usage.sql'));
  assert.deepEqual(rows.map((r) => Object.values(r).at(-1)), ['ok']);
});

console.log(`\n${passed} assertions passed${mutation ? ` (mutation ${mutation})` : ''}`);
