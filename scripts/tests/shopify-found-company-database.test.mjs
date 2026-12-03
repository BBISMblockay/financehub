// 20261203220000 -- founding a workspace from a Shopify App Store install --
// against a REAL PostgreSQL (PGlite), with Supabase's default privileges in
// force.
//
// Why this exists: before it, /v2/shopify-install.html told a merchant with no
// workspace "you are not an admin of a SILO workspace" and stopped. The App
// Store path could not produce a customer. The risk in fixing that is the one
// the 2026-09-18 decision was about -- founding must not be something a caller
// can simply ask for -- so most of what is proved here is what the function
// REFUSES.
//
// What it proves:
//   1. The function is not client-callable: neither a member nor anon may
//      execute it. The claim hash is held by the edge function, never by a
//      browser, and that is only a boundary if the database enforces it.
//   2. A live claim founds: the company, an owner_admin membership, the
//      company's settings, and billing_source = 'shopify' in ONE transaction,
//      so the workspace never exists on the Stripe rail for an instant.
//   3. An EXPIRED or unknown claim founds nothing at all.
//   4. A disabled account cannot found.
//   5. The global profile fields are not rewritten for someone who already
//      belongs to another company -- the escalation 20260918120000 documents.
//   6. Two workspaces of the same name get different entity_keys.
//   7. The migration applies twice, and its verify_v2_schema.sql block reads ok.
//
// Run:  node scripts/tests/shopify-found-company-database.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations (each must fail an assertion):
//   SHOPIFY_FOUND_DB_MUTATION=exec-granted  (the function revoke is dropped)
//   SHOPIFY_FOUND_DB_MUTATION=any-claim     (an expired claim is accepted)
//   SHOPIFY_FOUND_DB_MUTATION=stripe-rail   (the rail is left at its default)
//   SHOPIFY_FOUND_DB_MUTATION=disabled-ok   (a disabled account may found)
//   SHOPIFY_FOUND_DB_MUTATION=global-role   (the global role is always rewritten)
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const mutation = process.env.SHOPIFY_FOUND_DB_MUTATION || '';
assert.ok(['', 'exec-granted', 'any-claim', 'stripe-rail', 'disabled-ok', 'global-role']
  .includes(mutation), `Unknown mutation ${mutation}`);

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const hash = (t) => createHash('sha256').update(t).digest('hex');
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`not ok - ${name}`); throw e; }
};
async function as(role, user, fn) {
  await db.exec(`set role ${role}`);
  await q("select set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
  try { return await fn(); }
  finally { await db.exec('reset role'); await q("select set_config('request.jwt.claim.sub', '', false)"); }
}
async function refused(fn, pattern, what) {
  let msg = null;
  try { await fn(); } catch (e) { msg = e.message; }
  assert.ok(msg !== null, `${what}: expected a refusal`);
  assert.match(msg, pattern, `${what}: ${msg}`);
}

await db.exec(await read('scripts/tests/seo-db-bootstrap.sql'));
// The columns and tables this migration writes that the bootstrap does not
// carry, each shaped as production has it.
await db.exec(`
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'silo_integration')
      then create role silo_integration; end if;
  end $$;
  alter table public.entities alter column id set default gen_random_uuid();
  alter table public.entities add column if not exists module text;
  alter table public.entities add column if not exists entity_type text default 'company';
  alter table public.entities add column if not exists entity_key text;
  alter table public.entities add column if not exists source text;
  alter table public.entities add column if not exists meta jsonb default '{}'::jsonb;
  alter table public.entities add column if not exists created_by uuid;
  create unique index if not exists entities_unique_key
    on public.entities (module, entity_type, entity_key);
  alter table public.company_settings add column if not exists default_currency text;
  alter table public.profiles add column if not exists updated_at timestamptz default now();
  create table public.supported_business_timezones (
    tz_name text primary key, is_supported boolean not null default false);
  insert into public.supported_business_timezones values ('America/Los_Angeles', true), ('Europe/Berlin', false);
  create table public.billing_company_gate (
    company_entity_id uuid primary key references public.entities(id),
    billing_required boolean not null default true,
    trial_started_at timestamptz, trial_ends_at timestamptz, note text,
    billing_source text not null default 'stripe',
    updated_by uuid, updated_at timestamptz default now());
  -- Production's own trigger: a new company already gets a gate row with the
  -- standard trial, so founding takes the UPDATE branch and must change the
  -- rail WITHOUT shortening or restarting that trial.
  create function public.billing_gate_for_new_company() returns trigger language plpgsql as $fn$
  begin
    if new.entity_type is distinct from 'company' then return new; end if;
    insert into public.billing_company_gate
      (company_entity_id, billing_required, trial_started_at, trial_ends_at)
    values (new.id, true, now(), now() + interval '7 days')
    on conflict (company_entity_id) do nothing;
    return new;
  end $fn$;
  create trigger trg_billing_gate_for_new_company after insert on public.entities
    for each row execute function public.billing_gate_for_new_company();
  create table public.shopify_pending_installs (
    claim_hash text primary key, shop_domain text not null unique,
    access_token text, shop_name text, shop_currency text,
    expires_at timestamptz not null);
`);

let migration = await read('supabase/migrations/20261203220000_shopify_install_founds_company.sql');
const cut = (from, to = '') => {
  assert.ok(migration.includes(from), `mutation anchor missing: ${from}`);
  migration = migration.replace(from, to);
};
if (mutation === 'exec-granted') {
  cut(`revoke all on function public.shopify_found_company_from_install(text, uuid, text, text, text)
  from public, anon, authenticated;`);
}
if (mutation === 'any-claim') cut('if not found or v_p.expires_at <= now() then', 'if false then');
if (mutation === 'stripe-rail') {
  // Both branches: production takes the UPDATE one (the new-company gate
  // trigger has already written the row), a bare deployment the INSERT.
  cut("'Founded from a Shopify App Store install', 'shopify', p_user)",
      "'Founded from a Shopify App Store install', 'stripe', p_user)");
  cut("set billing_source = 'shopify', updated_by = excluded.updated_by;",
      'set updated_by = excluded.updated_by;');
}
if (mutation === 'disabled-ok') cut('if v_is_active is not null and not v_is_active then', 'if false then');
if (mutation === 'global-role') {
  cut('set role = case when v_has_other_org then profiles.role else excluded.role end,',
      'set role = excluded.role,');
}
await db.exec(migration);
if (!mutation) await db.exec(migration);

const founder = randomUUID(), multi = randomUUID(), disabled = randomUUID(), otherCo = randomUUID();
await q('insert into auth.users (id) values ($1), ($2), ($3)', [founder, multi, disabled]);
await q(`insert into public.profiles (id, email, name, is_active) values
         ($1, 'founder@example.com', 'A Founder', true),
         ($2, 'multi@example.com', 'Multi Org', true),
         ($3, 'off@example.com', 'Disabled', false)`, [founder, multi, disabled]);
await q(`insert into public.entities (id, module, entity_type, entity_key, title)
         values ($1, 'finance_hub', 'company', 'other-co', 'Other Co')`, [otherCo]);
await q("insert into public.entity_memberships values ($1, $2, 'member')", [otherCo, multi]);
await q("update public.profiles set role = 'user', department = 'ops' where id = $1", [multi]);

const park = (token, shop, minutes) => q(
  `insert into public.shopify_pending_installs (claim_hash, shop_domain, shop_name, shop_currency, expires_at)
   values ($1, $2, 'Example Store', 'CAD', now() + ($3 || ' minutes')::interval)
   on conflict (shop_domain) do update set claim_hash = excluded.claim_hash, expires_at = excluded.expires_at`,
  [hash(token), shop, String(minutes)]);
const found = (token, user, name, tz = 'America/Los_Angeles', cur = 'USD') =>
  q('select public.shopify_found_company_from_install($1, $2, $3, $4, $5) as out',
    [hash(token), user, name, tz, cur]);

await test('the function is not client-callable, by a member or by anon', async () => {
  await park('t-priv', 'priv.myshopify.com', 60);
  for (const role of ['authenticated', 'anon']) {
    await refused(() => as(role, founder, () => found('t-priv', founder, 'Sneaky')),
      /permission denied/i, `${role} executing the founding function`);
  }
});

await test('a live claim founds the workspace, its membership, settings and the Shopify rail', async () => {
  await park('t-ok', 'example.myshopify.com', 60);
  const [row] = await as('service_role', null, () => found('t-ok', founder, 'Example Brand'));
  const out = row.out;
  assert.equal(out.ok, true);
  assert.equal(out.billing_source, 'shopify');
  assert.equal(out.shop_domain, 'example.myshopify.com');
  const id = out.entity_id;

  const [ent] = await q('select title, entity_key, source, meta from public.entities where id = $1', [id]);
  assert.equal(ent.title, 'Example Brand');
  assert.equal(ent.source, 'shopify_app_store');
  assert.equal(ent.meta.shop_domain, 'example.myshopify.com');

  const [mem] = await q('select role from public.entity_memberships where entity_id = $1 and user_id = $2', [id, founder]);
  assert.equal(mem?.role, 'owner_admin', 'the founder must own the workspace they just made');

  const [cs] = await q('select business_timezone, default_currency from public.company_settings where company_entity_id = $1', [id]);
  assert.equal(cs?.business_timezone, 'America/Los_Angeles');
  assert.equal(cs?.default_currency, 'USD');

  const [gate] = await q('select billing_source, billing_required, trial_ends_at from public.billing_company_gate where company_entity_id = $1', [id]);
  assert.ok(gate?.trial_ends_at, 'founding wiped the trial the new-company gate had just written');
  assert.equal(gate?.billing_source, 'shopify',
    'an App Store workspace billed by Stripe is exactly what Shopify paused the app over');
  assert.equal(gate?.billing_required, true);

  const [prof] = await q('select active_company_id from public.profiles where id = $1', [founder]);
  assert.equal(prof.active_company_id, id);
});

await test('an expired claim, and an unknown one, found nothing', async () => {
  const before = (await q('select count(*)::int as n from public.entities'))[0].n;
  await park('t-old', 'stale.myshopify.com', -5);
  await refused(() => as('service_role', null, () => found('t-old', founder, 'Too Late')),
    /expired|already been used/i, 'an expired claim');
  await refused(() => as('service_role', null, () => found('never-parked', founder, 'No Claim')),
    /expired|already been used/i, 'a claim that was never parked');
  const after = (await q('select count(*)::int as n from public.entities'))[0].n;
  assert.equal(after, before, 'a refused founding must leave no company behind');
});

await test('a disabled account cannot found a workspace', async () => {
  await park('t-off', 'off.myshopify.com', 60);
  await refused(() => as('service_role', null, () => found('t-off', disabled, 'Disabled Co')),
    /disabled/i, 'a disabled account founding');
});

await test('founding never rewrites the global role of someone who belongs elsewhere', async () => {
  // profiles.role and .department are PLATFORM-wide and several gates read
  // them, so founding here must not hand this person authority in Other Co.
  await park('t-multi', 'multi.myshopify.com', 60);
  await as('service_role', null, () => found('t-multi', multi, 'Second Brand'));
  const [p] = await q('select role::text as role, department from public.profiles where id = $1', [multi]);
  assert.equal(p.role, 'user', 'founding promoted a member of another company to owner');
  assert.equal(p.department, 'ops');
});

await test('a bad currency and an unsupported timezone are refused by name', async () => {
  await park('t-bad', 'bad.myshopify.com', 60);
  await refused(() => as('service_role', null, () => found('t-bad', founder, 'Bad Money', 'America/Los_Angeles', 'dollars')),
    /three-letter/i, 'a currency that is not a code');
  await refused(() => as('service_role', null, () => found('t-bad', founder, 'Bad Zone', 'Europe/Berlin', 'EUR')),
    /anchor daily reporting/i, 'a timezone SILO cannot anchor to');
  await refused(() => as('service_role', null, () => found('t-bad', founder, '   ', 'America/Los_Angeles', 'USD')),
    /name is required/i, 'an empty name');
});

await test('two workspaces of the same name get different keys', async () => {
  await park('t-dupe', 'dupe.myshopify.com', 60);
  const [a] = await as('service_role', null, () => found('t-dupe', founder, 'Example Brand'));
  const [k] = await q('select entity_key from public.entities where id = $1', [a.out.entity_id]);
  assert.notEqual(k.entity_key, 'example-brand', 'the key collided with the first Example Brand');
  assert.match(k.entity_key, /^example-brand-[0-9a-f]{6}$/);
});

await test('the verify_v2_schema.sql block for this migration reads ok', async () => {
  const verify = await read('supabase/verify_v2_schema.sql');
  const m = verify.match(/select 'Shopify App Store install founding'[\s\S]*?;\n/);
  assert.ok(m, 'verify_v2_schema.sql has no block for 20261203220000');
  const rows = await q(m[0]);
  for (const r of rows) {
    const status = Object.values(r).find((v) => typeof v === 'string' && /ok|MISSING|BROKEN/i.test(v));
    assert.ok(/ok/i.test(String(status)), `verify says ${JSON.stringify(r)}`);
  }
});

console.log(`\n${passed} passed`);
