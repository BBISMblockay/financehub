// The Shopify App Pricing rail, executed against the real migration as real
// roles (20261203050000).
//
// Shopify paused the app on 2026-12-02 (reference 156519) because an App Store
// app may not charge for itself off platform. The answer is a SECOND rail
// beside Stripe, chosen by the path that created the workspace. What has to be
// true for that to be safe rather than merely present:
//
//   1. A WORKSPACE NOBODY MOVED IS A STRIPE WORKSPACE. The rail is a column
//      with a default and a function with a default, so the eighteen companies
//      that predate this -- and every one of them has no gate row at all --
//      keep the behaviour they have. This is the whole "do not ruin current
//      users" requirement, and it is held by data, not by a list in code.
//   2. ONLY A LIVE, CONFIRMED SUBSCRIPTION ENTITLES. ACTIVE entitles; PENDING,
//      DECLINED, FROZEN, CANCELLED and absent all lock to Shopify's own plan
//      page, which is what makes a decline and a reinstall ask again with no
//      stored flag of ours.
//   3. A SUBSCRIPTION NOBODY COULD CONFIRM IS NOT EVIDENCE OF ANYTHING -- in
//      EITHER direction. A stale mirror never locks a merchant out (the gate
//      reports `unknown`), and it never bills one either (the night holds the
//      day). Review finding on #1482 cycle 1: the first version of this rule
//      exempted a last known ACTIVE, which meant a merchant who cancelled
//      while the webhook was missed and the Partner API unreachable stayed
//      reported as subscribed for ever, and kept being billed for usage.
//   4. A TENANT CANNOT MOVE ITS OWN RAIL, or write its own subscription. The
//      mirror has one read policy and no write policy, the writer is service
//      role only, and the rail is set by billing_set_company_gate(), which is
//      platform-admin only.
//   5. THE TWO RAILS BILL THE SAME MONEY. Every figure is worked out by
//      billing_usage_day_plan() either way; the rail decides only which id
//      column the posting is written down under.
//
// Mutations (each must make a specific assertion fail):
//   APP_PRICING_DB_MUTATION=stale-active-trusted  (a stale ACTIVE still entitles and still bills)
//   APP_PRICING_DB_MUTATION=any-status-entitles   (PENDING entitles)
//   APP_PRICING_DB_MUTATION=rail-defaults-shopify (an unmoved workspace is read as shopify)
//   APP_PRICING_DB_MUTATION=trial-billed          (usage is billed during the free trial)
//   APP_PRICING_DB_MUTATION=mirror-client-writable
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', (e && e.message) || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const MUTATIONS = ['', 'stale-active-trusted', 'any-status-entitles', 'rail-defaults-shopify',
  'trial-billed', 'mirror-client-writable'];
const mutation = process.env.APP_PRICING_DB_MUTATION || '';
assert.ok(MUTATIONS.includes(mutation), `Unknown App Pricing db mutation: ${mutation}`);

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };
const refused = async (fn, pattern, what) => {
  await assert.rejects(fn, pattern, what);
  passed += 1; console.log(`ok ${passed} - refused: ${what}`);
};
async function as(user, fn, role = 'authenticated') {
  await db.exec('set role ' + role);
  await q("select set_config('request.jwt.claim.sub',$1,false)", [user || '']);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const svc = (fn) => as('', fn, 'service_role');

// ── Cast ─────────────────────────────────────────────────────────────────────
const owner = randomUUID();      // owner_admin of the Shopify-billed workspace
const stripeOwner = randomUUID();// owner_admin of a workspace that predates all this
const platform = randomUUID();   // platform admin: the only one who moves a rail
const shopCo = randomUUID();     // installed from the Shopify App Store
const stripeCo = randomUUID();   // signed up on get-silo.com
const SHOP = 'cool-shop.myshopify.com';

await db.exec(await readFile(new URL('./stripe-db-bootstrap.sql', import.meta.url), 'utf8'));

// What the shared bootstrap does not carry. A fixed zone keeps the day
// arithmetic in this suite exact, and the rest are the objects this migration
// reads or re-creates, in the shape production has them.
await db.exec(`
  create function public.silo_company_timezone(p_company_entity_id uuid)
    returns text language sql stable as $fn$ select 'UTC'::text $fn$;

  create table public.ai_credit_reservations (
    id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null references public.entities(id) on delete cascade,
    feature text not null,
    status text not null,
    outcome text,
    enforced boolean not null default false,
    charged_micros bigint not null default 0,
    computed_charge_micros bigint,
    settled_at timestamptz);

  -- The install's own record. oauth_app = 'public' is what makes a shop OURS to
  -- bill through Shopify; a store's own custom app is not an App Store install.
  create table public.shopify_connections (
    id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null references public.entities(id) on delete cascade,
    shop_domain text not null,
    oauth_app text,
    auth_method text,
    is_active boolean not null default true);

  create table public.company_settings (
    company_entity_id uuid primary key references public.entities(id) on delete cascade,
    business_timezone text, default_currency text);
  create table public.sync_jobs (
    id bigserial primary key, company_entity_id uuid, status text, finished_at timestamptz);

  create table public.platform_admins (user_id uuid primary key);
  create function public.is_platform_admin() returns boolean
    language sql stable security definer set search_path to 'public' as $fn$
    select exists (select 1 from public.platform_admins pa where pa.user_id = auth.uid());
  $fn$;

  -- attach_stamp_company_entity_id_triggers() and refresh_chat_schema_catalog(),
  -- which this migration calls at the end, come from the shared bootstrap.`);

await q(`insert into auth.users(id,email) values
  ($1,'owner@shop.test'),($2,'owner@stripe.test'),($3,'platform@silo.test')`,
  [owner, stripeOwner, platform]);
await q(`insert into public.entities(id,module,entity_type,entity_key,source,title) values
  ($1,'finance_hub','company','shop-co','seed','Shop Co'),
  ($2,'finance_hub','company','stripe-co','seed','Stripe Co')`, [shopCo, stripeCo]);
await q(`insert into public.profiles(id,email,role,department,active_company_id) values
  ($1,'owner@shop.test','owner','exec',$4),
  ($2,'owner@stripe.test','owner','exec',$5),
  ($3,'platform@silo.test','owner','exec',$4)`,
  [owner, stripeOwner, platform, shopCo, stripeCo]);
await q(`insert into public.entity_memberships(entity_id,user_id,role) values
  ($1,$3,'owner_admin'),($1,$5,'owner_admin'),($2,$4,'owner_admin')`,
  [shopCo, stripeCo, owner, stripeOwner, platform]);
await q('insert into public.platform_admins(user_id) values ($1)', [platform]);
await q(`insert into public.shopify_connections(company_entity_id,shop_domain,oauth_app,is_active)
  values ($1,$2,'public',true)`, [shopCo, SHOP]);
await q("update public.shopify_connections set auth_method = 'oauth'");

// ── Apply the migrations under test ─────────────────────────────────────────
for (const f of ['20260919120000_stripe_billing_and_connect.sql',
  '20261129213000_pay_gate_trial.sql',
  '20261130043000_billing_usage_invoicing.sql']) {
  await db.exec(await readFile(new URL('supabase/migrations/' + f, root), 'utf8'));
}

const file = new URL('supabase/migrations/20261203050000_shopify_app_pricing_rail.sql', root);
let sql = await readFile(file, 'utf8');
const bend = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${mutation}: pattern missing`);
  sql = sql.split(from).join(to);
};

if (mutation === 'stale-active-trusted') {
  // The shape this started as: staleness only questioned a status that was not
  // already ACTIVE, and the night billed on an ACTIVE of any age.
  bend(`    if v_sh.company_entity_id is not null
       and v_sh.synced_at < now() - public.shopify_billing_staleness() then`,
  `    if v_sh.company_entity_id is not null
       and coalesce(v_sh.status, 'none') <> 'ACTIVE'
       and v_sh.synced_at < now() - public.shopify_billing_staleness() then`);
  bend(`     and sh.synced_at > now() - public.shopify_billing_staleness()
`, '');
  bend(`    if v_sh.synced_at < p_as_of - public.shopify_billing_staleness() then
      return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                                'reason', 'subscription_stale', 'due', '[]'::jsonb);
    end if;
`, '');
}
if (mutation === 'any-status-entitles') {
  bend("if coalesce(v_sh.status, 'none') = 'ACTIVE' then", 'if true then');
}
if (mutation === 'rail-defaults-shopify') {
  // The default that keeps every pre-existing workspace on Stripe, flipped.
  bend(`      where g.company_entity_id = p_company),
    'stripe')`, `      where g.company_entity_id = p_company),
    'shopify')`);
}
if (mutation === 'trial-billed') {
  bend(`    if v_sh.trial_ends_at is not null and v_sh.trial_ends_at > p_as_of then
      return jsonb_build_object('company', p_company, 'eligible', false, 'rail', v_source,
                                'reason', 'shopify_trial_not_billable', 'due', '[]'::jsonb);
    end if;
`, '');
  bend(`     and (sh.trial_ends_at is null or sh.trial_ends_at <= now())
`, '');
}
if (mutation === 'mirror-client-writable') {
  bend('grant select on public.shopify_app_subscriptions to authenticated;',
    `grant select, insert, update on public.shopify_app_subscriptions to authenticated;
     create policy shopify_app_subscriptions_write on public.shopify_app_subscriptions
       for all to authenticated using (company_entity_id = public.active_company_id())
       with check (company_entity_id = public.active_company_id());`);
}
await db.exec(sql);

// Usage billing switched on for both workspaces, and a Stripe customer for the
// Stripe one, so the only difference between them is the rail.
await q(`insert into public.billing_usage_settings(company_entity_id, enabled)
  values ($1,true),($2,true)`, [shopCo, stripeCo]);
await q(`insert into public.billing_subscriptions(company_entity_id, stripe_customer_id, status)
  values ($1,'cus_live','active')`, [stripeCo]);

const mirror = async (over = {}) => {
  const row = {
    status: 'ACTIVE', shop_gid: 'gid://shopify/Shop/99', trial_ends_at: null,
    synced_at: new Date().toISOString(), ...over,
  };
  await q(`insert into public.shopify_app_subscriptions
    (company_entity_id, shop_domain, shop_gid, status, trial_ends_at, cycle_start_at,
     cycle_end_at, price_amount, price_currency, synced_at)
    values ($1,$2,$3,$4,$5, now() - interval '3 days', now() + interval '27 days', 299, 'USD', $6)
    on conflict (company_entity_id) do update set
      status = excluded.status, trial_ends_at = excluded.trial_ends_at,
      shop_gid = excluded.shop_gid, synced_at = excluded.synced_at`,
  [shopCo, SHOP, row.shop_gid, row.status, row.trial_ends_at, row.synced_at]);
};
const ent = (user, company) => as(user, async () => {
  await q('select public.set_active_company($1)', [company]).catch(() => {});
  return (await one('select public.billing_entitlement() as e')).e;
});
const rail = async (company) => (await one('select public.billing_source_for_company($1) as r', [company])).r;
const toShopify = () => as(platform, () => q(
  'select public.billing_set_company_gate($1, true, null, null, $2)', [shopCo, 'shopify']));

// ── 1. A workspace nobody moved is a Stripe workspace ───────────────────────
await test('a workspace with no gate row at all is on the Stripe rail', async () => {
  assert.equal(await rail(stripeCo), 'stripe');
  assert.equal(await rail(randomUUID()), 'stripe', 'even one that does not exist');
  const e = await ent(stripeOwner, stripeCo);
  assert.equal(e.source, 'stripe');
  assert.equal(e.state, 'subscribed', 'its Stripe subscription still decides, unchanged');
});

await test('moving a rail is a platform admin write, and only the one workspace moves', async () => {
  await toShopify();
  assert.equal(await rail(shopCo), 'shopify');
  assert.equal(await rail(stripeCo), 'stripe', 'the other rail is untouched');
});

await refused(() => as(owner, () => q(
  'select public.billing_set_company_gate($1, true, null, null, $2)', [shopCo, 'stripe'])),
/platform admin/i, 'a tenant owner-admin cannot move its own workspace off the Shopify rail');

await refused(() => q("update public.billing_company_gate set billing_source = 'nonsense' where company_entity_id = $1", [shopCo]),
  /billing_company_gate_source|check constraint/i, 'a rail that is neither stripe nor shopify');

// ── 2. Only a live, confirmed subscription entitles ─────────────────────────
await test('ACTIVE entitles, and a Shopify trial is a kind of subscribed', async () => {
  await mirror();
  let e = await ent(owner, shopCo);
  assert.equal(e.source, 'shopify');
  assert.equal(e.state, 'subscribed');
  assert.equal(e.locked, false);

  await mirror({ trial_ends_at: new Date(Date.now() + 3 * 86400000).toISOString() });
  e = await ent(owner, shopCo);
  assert.equal(e.state, 'trialing', 'Shopify is already holding the approved charge');
  assert.equal(e.locked, false);
  assert.equal(e.days_left, 3);
});

await test('every other Shopify word locks, which is what makes a reinstall ask again', async () => {
  for (const status of ['PENDING', 'DECLINED', 'FROZEN', 'EXPIRED', 'CANCELLED', 'none']) {
    await mirror({ status });
    const e = await ent(owner, shopCo);
    assert.equal(e.state, 'locked', `${status} must lock`);
    assert.equal(e.locked, true, `${status} must lock`);
    assert.equal(e.subscription_status, status, 'and say which word it was');
  }
});

// ── 3. A subscription nobody could confirm is not evidence, either way ──────
await test('a stale mirror locks NOBODY -- whatever it last said', async () => {
  const old = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
  for (const status of ['ACTIVE', 'CANCELLED', 'none']) {
    await mirror({ status, synced_at: old });
    const e = await ent(owner, shopCo);
    assert.equal(e.state, 'unknown', `${status}: an unverifiable subscription is not a decision`);
    assert.equal(e.locked, false, 'the gate fails open; Shopify being unreachable is not a cancellation');
    assert.equal(e.needs_attention, true, 'but it is reported');
  }
});

await test('a stale ACTIVE is not billed for usage either, and the day is not forgiven', async () => {
  await mirror({ status: 'ACTIVE', synced_at: new Date(Date.now() - 30 * 3600 * 1000).toISOString() });
  const list = await svc(() => q('select * from public.billing_usage_companies() as c'));
  assert.equal(list.some((r) => Object.values(r)[0] === shopCo), false,
    'a subscription nobody confirmed is not something to charge against');
  const due = await svc(async () => (await one(
    'select public.billing_usage_next_due($1) as d', [shopCo])).d);
  assert.equal(due.eligible, false);
  assert.equal(due.reason, 'subscription_stale');
  assert.equal(due.rail, 'shopify');
  // Nothing was written down, so the day comes back when the mirror is fresh.
  assert.equal((await q('select 1 from public.billing_usage_postings where company_entity_id = $1', [shopCo])).length, 0);

  await mirror();
  const after = await svc(() => q('select * from public.billing_usage_companies() as c'));
  assert.equal(after.some((r) => Object.values(r)[0] === shopCo), true,
    'one fresh read is all it takes for the held days to be billable again');
});

await test('usage is not billed during the Shopify free trial', async () => {
  await mirror({ trial_ends_at: new Date(Date.now() + 2 * 86400000).toISOString() });
  const due = await svc(async () => (await one(
    'select public.billing_usage_next_due($1) as d', [shopCo])).d);
  assert.equal(due.eligible, false);
  assert.equal(due.reason, 'shopify_trial_not_billable',
    'Shopify rejects an event sent in a trial (PERIOD_CLOSED) with no error to notice');
  const list = await svc(() => q('select * from public.billing_usage_companies() as c'));
  assert.equal(list.some((r) => Object.values(r)[0] === shopCo), false);
  await mirror();
});

await test('a shop id we never learned is named, not guessed at', async () => {
  await mirror({ shop_gid: null });
  const due = await svc(async () => (await one(
    'select public.billing_usage_next_due($1) as d', [shopCo])).d);
  assert.equal(due.eligible, false);
  assert.equal(due.reason, 'shop_id_unknown');
  await mirror();
});

// ── 4. A tenant cannot write its own subscription ───────────────────────────
await refused(() => as(owner, () => q(
  "update public.shopify_app_subscriptions set status = 'ACTIVE' where company_entity_id = $1", [shopCo])),
/denied|policy|permission/i, 'a workspace writing its own Shopify subscription');

await test('a tenant reads its own mirror and no other tenant\'s', async () => {
  const mine = await as(owner, async () => {
    await q('select public.set_active_company($1)', [shopCo]).catch(() => {});
    return q('select company_entity_id from public.shopify_app_subscriptions');
  });
  assert.equal(mine.length, 1);
  const theirs = await as(stripeOwner, async () => {
    await q('select public.set_active_company($1)', [stripeCo]).catch(() => {});
    return q('select company_entity_id from public.shopify_app_subscriptions');
  });
  assert.equal(theirs.length, 0, 'another tenant sees no row at all');
});

await test('the mirror writer refuses to guess which workspace a shop belongs to', async () => {
  const unknown = await svc(async () => (await one(
    "select public.shopify_app_subscription_upsert('nobody.myshopify.com','ACTIVE') as r")).r);
  assert.equal(unknown.applied, false);
  assert.equal(unknown.reason, 'no_public_app_connection');

  // Two workspaces claiming one shop through the public app is a data problem,
  // not something to resolve by picking one and billing it.
  await q(`insert into public.shopify_connections(company_entity_id,shop_domain,oauth_app,auth_method,is_active)
    values ($1,$2,'public','oauth',true)`, [stripeCo, SHOP]);
  const ambiguous = await svc(async () => (await one(
    'select public.shopify_app_subscription_upsert($1,$2) as r', [SHOP, 'ACTIVE'])).r);
  assert.equal(ambiguous.applied, false);
  assert.equal(ambiguous.reason, 'ambiguous_shop');
  await q('delete from public.shopify_connections where company_entity_id = $1', [stripeCo]);
});

// ── 5. The two rails bill the same money ───────────────────────────────────
await test('one day of identical usage is the same money on both rails', async () => {
  const day = (await one("select (now() - interval '1 day')::date as d")).d;
  const seed = async (company) => q(`insert into public.ai_credit_reservations
    (company_entity_id, feature, status, outcome, enforced, charged_micros, settled_at)
    values ($1,'ask_silo','settled','succeeded',true,123456,$2::date + interval '4 hours')`,
  [company, day]);
  await seed(shopCo); await seed(stripeCo);
  await mirror();

  const plan = async (company) => (await one(
    "select public.billing_usage_day_plan($1,'ai') as p", [company])).p;
  const [a, b] = [await svc(() => plan(shopCo)), await svc(() => plan(stripeCo))];
  assert.equal(a.cents, b.cents, 'the money is worked out once, by the same function');
  assert.ok(a.cents > 0, 'and it is a real figure');
  assert.equal(a.status, b.status);

  // The rail decides only which id column the posting is written down under.
  await svc(() => q("select public.billing_usage_record($1,$2,'ai',$3,'evt_shopify')",
    [shopCo, a.usage_date, a.status]));
  await svc(() => q("select public.billing_usage_record($1,$2,'ai',$3,'ii_stripe')",
    [stripeCo, b.usage_date, b.status]));
  const rows = await q(`select company_entity_id, cents, status,
      stripe_invoice_item_id, external_item_id
      from public.billing_usage_postings where usage_date = $1 order by company_entity_id`, [a.usage_date]);
  const sh = rows.find((r) => r.company_entity_id === shopCo);
  const st = rows.find((r) => r.company_entity_id === stripeCo);
  assert.equal(Number(sh.cents), Number(st.cents), 'the same day, the same cents');
  assert.equal(sh.external_item_id, 'evt_shopify');
  assert.equal(sh.stripe_invoice_item_id, null, 'a Shopify day has no Stripe item, by construction');
  assert.equal(st.stripe_invoice_item_id, 'ii_stripe');
  assert.equal(st.external_item_id, null);
});

await test('a platform admin can see which rail bills each workspace', async () => {
  const rows = await as(platform, () => q('select * from public.platform_list_companies()'));
  const shop = rows.find((r) => r.entity_id === shopCo);
  const stripe = rows.find((r) => r.entity_id === stripeCo);
  assert.equal(shop.gate_source, 'shopify');
  assert.equal(shop.shopify_subscription_status, 'ACTIVE');
  assert.equal(stripe.gate_source, 'stripe', 'and a workspace with no gate row reads as stripe');
  assert.equal(stripe.shopify_subscription_status, null);
});

console.log(`\n${passed} Shopify App Pricing database checks passed`);
await db.close();
