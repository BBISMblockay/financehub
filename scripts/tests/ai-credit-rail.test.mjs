// The AI credit gate and the usage ceiling follow the BILLING RAIL.
//
// A shopify-rail workspace is billed by Shopify App Pricing for what it uses.
// It has no Stripe subscription, so it is granted no included credit, and it
// cannot top up -- a card charge is the off-platform charge Shopify's
// requirement 1.2.1 refuses. Two functions had not been told:
//
//   ai_credit_open()        refused 'insufficient_credit' once AI billing is
//                           in 'enforce' mode, so every AI request from a
//                           PAYING Shopify merchant would be turned away.
//   billing_usage_day_plan() measured the monthly ceiling from the Stripe
//                           period, which is null on this rail -- so the sum
//                           covered every posting ever made and the monthly
//                           ceiling silently became a lifetime one.
//
// Both only bite in 'enforce' mode, which production is not in yet. That is
// exactly why they are pinned here rather than noticed later.
//
// What is checked:
//   1. Enforce + stripe rail + no credit  -> refused. The gate still works.
//   2. Enforce + shopify rail + no credit -> allowed, PRICED, not enforced.
//   3. And the price is still billed: billing_usage_day_micros() reads an
//      unenforced reservation from computed_charge_micros, which is the figure
//      billing-usage-post sends to Shopify. Not enforcing is not "free".
//   4. No hold is taken and no balance moves on the shopify rail.
//   5. The ceiling is read against the SHOPIFY cycle, so a posting from the
//      previous cycle does not count against this month's ceiling.
//
// Mutations (each must fail an assertion):
//   AI_CREDIT_RAIL_MUTATION=rail-blind        the rail is ignored; credit gates everyone
//   AI_CREDIT_RAIL_MUTATION=shopify-unpriced  shopify reservations carry no price (nothing to bill)
//   AI_CREDIT_RAIL_MUTATION=lifetime-ceiling  the ceiling window falls back to "all time"
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e && e.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const MUTATIONS = {
  'rail-blind': [`  v_enforce := (s.mode = 'enforce'
                and public.billing_source_for_company(p_company) is distinct from 'shopify');`,
    `  v_enforce := (s.mode = 'enforce');`],
  'shopify-unpriced': [`  if not v_enforce then
    insert into public.ai_credit_reservations
      (id, company_entity_id, user_id, feature, source_ref, model, enforced, rate_id, multiplier_bps)
    values (p_request, p_company, p_user, p_feature, p_source_ref, p_model, false,
            rate.id, s.customer_multiplier_bps);`,
    `  if not v_enforce then
    insert into public.ai_credit_reservations
      (id, company_entity_id, user_id, feature, source_ref, model, enforced)
    values (p_request, p_company, p_user, p_feature, p_source_ref, p_model, false);`],
  'lifetime-ceiling': [`    if v_period_start is null then
      select a.cycle_start_at into v_period_start
        from public.shopify_app_subscriptions a
       where a.company_entity_id = p_company;
    end if;`, ''],
};
const mutation = process.env.AI_CREDIT_RAIL_MUTATION || '';
assert.ok(mutation === '' || mutation in MUTATIONS, `Unknown mutation ${mutation}`);

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

async function as(user, fn, role = 'authenticated') {
  await db.exec('set role ' + role);
  await q("select set_config('request.jwt.claim.sub',$1,false)", [user || '']);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const svc = (fn) => as(null, fn, 'service_role');
const call = async (fn, args) => (await one(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) r`, args)).r;

// ── Cast: one Stripe-rail company, one Shopify-rail company ────────────────
const owner = randomUUID(), shopOwner = randomUUID();
const STRIPE_CO = randomUUID(), SHOP_CO = randomUUID();
await db.exec(await read('scripts/tests/stripe-db-bootstrap.sql'));
await q(`insert into auth.users(id,email) values ($1,'o@a.test'),($2,'o@s.test')`, [owner, shopOwner]);
await q(`insert into public.entities(id,module,entity_type,entity_key,title) values
  ($1,'finance_hub','company','a','A'),($2,'finance_hub','company','s','S')`, [STRIPE_CO, SHOP_CO]);
await q(`insert into public.profiles(id,email,role,is_active,active_company_id) values
  ($1,'o@a.test','owner',true,$3),($2,'o@s.test','owner',true,$4)`, [owner, shopOwner, STRIPE_CO, SHOP_CO]);
await q(`insert into public.entity_memberships(entity_id,user_id,role) values
  ($1,$3,'owner_admin'),($2,$4,'owner_admin')`, [STRIPE_CO, SHOP_CO, owner, shopOwner]);

await db.exec(await read('supabase/migrations/20260919120000_stripe_billing_and_connect.sql'));
await db.exec(`
  alter table public.silo_chat_schema_catalog add column if not exists relkind text;
  alter table public.silo_chat_schema_catalog add column if not exists columns jsonb not null default '[]'::jsonb;
  update public.silo_chat_schema_catalog set relkind = 'r' where relkind is null;
  alter table public.silo_chat_schema_catalog alter column relkind set not null;
  create or replace function public.refresh_chat_schema_catalog() returns void language plpgsql as $f$
  begin
    insert into public.silo_chat_schema_catalog (relname, relkind)
    select c.relname, c.relkind::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r','v','m')
    on conflict (relname) do nothing;
  end $f$;`);
await db.exec(await read('supabase/migrations/20261001120000_ai_credit_billing.sql'));
// Company timezone: a later migration in production, a stub here. The usage
// day is bounded in the company's own zone, so the function has to exist.
await db.exec(`
  create or replace function public.silo_company_timezone(p_company uuid default null)
  returns text language sql stable as $f$ select 'UTC'::text $f$;`);
await db.exec(await read('supabase/migrations/20261130043000_billing_usage_invoicing.sql'));

// The rail itself, and the Shopify mirror the new ceiling window reads. Both
// are production tables from later migrations; only the columns under test.
await db.exec(`
  create table if not exists public.billing_company_gate (
    company_entity_id uuid primary key references public.entities(id) on delete cascade,
    billing_required boolean not null default true,
    billing_source text not null default 'stripe');
  create or replace function public.billing_source_for_company(p_company uuid)
  returns text language sql stable security definer set search_path to 'public' as $f$
    select coalesce((select g.billing_source from public.billing_company_gate g
                      where g.company_entity_id = p_company), 'stripe')
  $f$;
  create table if not exists public.shopify_app_subscriptions (
    company_entity_id uuid primary key references public.entities(id) on delete cascade,
    shop_domain text, status text, cycle_start_at timestamptz, cycle_end_at timestamptz);`);

let sql = await read('supabase/migrations/20261203234500_ai_credit_and_ceiling_follow_the_rail.sql');
if (mutation) {
  const [from, to] = MUTATIONS[mutation];
  assert.ok(sql.includes(from), `mutation ${mutation}: pattern missing`);
  sql = sql.split(from).join(to);
}
await db.exec(sql);
await db.exec(sql); // idempotent

const MODEL = 'claude-test';
await q(`insert into public.billing_plans(plan_key,title,stripe_price_id,unit_amount_cents,included_ai_credit_micros)
  values ('silo','Silo Plan','price_silo',50000,30000000)`);
await q(`insert into public.ai_provider_rates(model,effective_from,input_micros_per_token,output_micros_per_token,
  cache_read_micros_per_token,cache_write_5m_micros_per_token,cache_write_1h_micros_per_token,web_search_micros_per_request)
  values ($1, now()-interval '1 day', 2, 10, 0.2, 2.5, 4, 10000)`, [MODEL]);
await q(`insert into public.ai_billing_settings(id,mode,customer_multiplier_bps) values (true,'enforce',15000)
  on conflict (id) do update set mode = excluded.mode`);
await q(`insert into public.billing_company_gate(company_entity_id,billing_source) values ($1,'shopify')`, [SHOP_CO]);

const open = (req, company, user) =>
  svc(() => call('ai_credit_open', [req, company, user, 'ask_silo', MODEL, 1000, 1000, 0, 1, null]));
const settle = (req, usage) => svc(() => call('ai_credit_settle', [req, usage, 'succeeded', null]));
const USAGE = { input: 1000, output: 500 };

// ── 1. The gate still works where credit is the gate ───────────────────────
await test('enforce + stripe rail + no credit: refused, exactly as before', async () => {
  const r = await open(randomUUID(), STRIPE_CO, owner);
  assert.equal(r.ok, false, 'a Stripe workspace with no credit must still be refused');
  assert.equal(r.reason, 'insufficient_credit');
});

// ── 2. The Shopify rail is not gated by a balance it cannot have ───────────
await test('enforce + shopify rail + no credit: allowed, because Shopify bills the usage', async () => {
  const r = await open(randomUUID(), SHOP_CO, shopOwner);
  assert.equal(r.ok, true,
    'a paying Shopify merchant was refused AI over a credit balance that cannot exist on their rail');
  assert.equal(r.priced, true, 'unpriced usage is usage Shopify is never billed for');
});

// ── 3. Not enforced is not free ────────────────────────────────────────────
await test('the usage is still priced and still reaches the Shopify bill', async () => {
  const req = randomUUID();
  await open(req, SHOP_CO, shopOwner);
  const s = await settle(req, USAGE);
  assert.equal(s.ok, true);
  assert.equal(s.enforced, false, 'no balance is deducted on this rail');
  assert.ok(Number(s.customer_cost_micros) > 0, 'the call was never priced, so Shopify bills nothing');
  const row = await one('select * from public.ai_credit_reservations where id = $1', [req]);
  assert.ok(Number(row.computed_charge_micros) > 0,
    'billing_usage_day_micros bills an unenforced day from computed_charge_micros');
  const day = await svc(() => one(
    `select public.billing_usage_day_micros($1, (select (settled_at at time zone 'UTC')::date
       from public.ai_credit_reservations where id = $2), 'ai') m`, [SHOP_CO, req]));
  assert.ok(Number(day.m) > 0, 'the day Shopify would be billed for came to nothing');
});

// ── 4. Nothing is held and no balance moves ────────────────────────────────
await test('no hold is taken and no credit account is drawn down', async () => {
  const acct = await one('select * from public.ai_credit_accounts where company_entity_id=$1', [SHOP_CO]);
  if (acct) {
    assert.equal(Number(acct.held_micros), 0, 'a hold was placed against a balance that does not exist');
    assert.equal(Number(acct.included_micros), 0);
    assert.equal(Number(acct.purchased_micros), 0);
  }
});

// ── 5. A monthly ceiling is monthly, not lifetime ──────────────────────────
await test('the ceiling is read against the Shopify cycle, not every posting ever made', async () => {
  await svc(() => q(`insert into public.shopify_app_subscriptions
    (company_entity_id, shop_domain, status, cycle_start_at, cycle_end_at)
    values ($1,'s.myshopify.com','ACTIVE', now() - interval '3 days', now() + interval '27 days')`, [SHOP_CO]));
  await svc(() => q(`insert into public.billing_usage_settings(company_entity_id, enabled, monthly_ceiling_micros)
    values ($1, true, 10000000)
    on conflict (company_entity_id) do update set enabled = true, monthly_ceiling_micros = 10000000`, [SHOP_CO]));
  // A posting from the PREVIOUS cycle, already at the ceiling.
  await svc(() => q(`insert into public.billing_usage_postings
    (company_entity_id, usage_date, line, micros, carried_micros, cents, remainder_micros, status,
     stripe_invoice_item_id, posted_at)
    values ($1, (now() - interval '40 days')::date, 'ai', 10000000, 0, 1000, 0, 'posted',
            'shopify_event_prev_cycle', now() - interval '40 days')`,
    [SHOP_CO]));
  // A closed day inside the current cycle. Today is still collecting, so it is
  // never billable: the day under test has to be in the past.
  const req = randomUUID();
  await open(req, SHOP_CO, shopOwner);
  await settle(req, USAGE);
  await svc(() => q(`update public.ai_credit_reservations
     set settled_at = now() - interval '1 day' where id = $1`, [req]));
  const plan = await svc(() => call('billing_usage_day_plan', [SHOP_CO, 'ai', new Date().toISOString()]));
  assert.ok(plan, 'there was nothing to plan');
  assert.equal(plan.status, 'posted',
    'last cycle\'s spend was counted against this cycle\'s ceiling, so a monthly ceiling became a lifetime one');
  assert.ok(Number(plan.cents) > 0, 'the day was held, so nothing reaches the Shopify bill');
});

console.log(`\n${passed} checks passed`);
