// Deleting a store's data within 30 days: 20261231220000 applied twice to a
// REAL PostgreSQL (PGlite). Every store, person and company here is made up.
//
// Run:  node scripts/tests/store-data-deletion-database.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations: STORE_DELETION_MUTATION=<name in MUTATIONS>; each must fail.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const read = (p) => readFile(new URL(`../../${p}`, import.meta.url), 'utf8');
const MUTATIONS = {
  'unapproved-runs': ["if r.id is null or r.status <> 'approved' then", 'if r.id is null then'],
  'connected-runs': ['and (c.is_active is true or ', 'and (false or '],
  'came-back-runs': [' or greatest(c.created_at, c.reopened_at, c.authorized_at) > r.asked_at)) then\n    raise', ')) then\n    raise'],
  'undecided-passes': ['if v_missing is not null then', 'if false then'],
  'unknown-passes': ['if v_unknown is not null then', 'if false then'],
  'half-an-order': ["if (p_decisions ->> 'shopify_orders' = 'delete') <> (p_decisions ->> 'shopify_order_lines' = 'delete') then", 'if false then'],
  'kept-is-deleted': ["(x.handling = 'decide' and r.decisions ->> x.table_name = 'delete')\n              order by", "x.handling = 'decide'\n              order by"],
  'other-company': ["else format('company_entity_id = $1 and %I = $2', p_key)", "else format('$1 is not null and %I = $2', p_key)"],
  'other-store': ["else format('company_entity_id = $1 and %I = $2', p_key)", "else format('company_entity_id = $1 and $2 is not null and %I is not null', p_key)"],
  'connection-first': ["(90, 'shopify_connections'", "(1, 'shopify_connections'"],
  'job-approves': ['if auth.uid() is null or not is_platform_admin() then\n    raise exception \'store_deletion: a platform admin must approve\'', 'if not store_deletion_allowed() then\n    raise exception \'store_deletion: a platform admin must approve\''],
  'anyone-runs': ["select coalesce(auth.role() = 'service_role', false) or public.is_platform_admin()", 'select true'],
  'unverified-done': ['if v_remaining > 0 then', 'if false then'],
  'no-customer-step': ["v_step := shopify_redact_shop_step(r.shop_domain, least(v_left, 5000), r.company_entity_id);", `v_step := '{"rows":0,"done":true}';`],
  'customers-everywhere': ['5000), r.company_entity_id)', '5000), (select max(id::text)::uuid from entities where id <> r.company_entity_id))'],
  'late-due-date': ["values (p_company, p_shop, p_via, p_asked_at, p_asked_at + interval '30 days') returning id into v_id;\n    return v_id;\n  end if;\n  if p_asked_at >", "values (p_company, p_shop, p_via, p_asked_at, now() + interval '30 days') returning id into v_id;\n    return v_id;\n  end if;\n  if p_asked_at >"],
  'webhook-date': ["new.received_at - interval '48 hours'", 'new.received_at'],
  'delivery-date': ["least(new.uninstalled_by, new.received_at - interval '48 hours')", "new.received_at - interval '48 hours'"],
  'new-grant-runs': ['c.reopened_at, c.authorized_at) > r.asked_at)) then\n    raise', 'c.reopened_at) > r.asked_at)) then\n    raise'],
  'new-grant-same-request': ['c.reopened_at, c.authorized_at) > r.asked_at) then\n', 'c.reopened_at) > r.asked_at) then\n'],
  'ledger-unchecked': ['perform store_deletion_check_ledger(r.company_entity_id, r.shop_domain, p_decisions);', ''],
  'ledger-unchecked-later': ['perform store_deletion_check_ledger(r.company_entity_id, r.shop_domain, r.decisions);', ''],
  'owners-by-order-only': ["x.handling <> 'keep' and x.match = 'shop' loop", "x.table_name in ('shopify_connections', 'shopify_orders') loop"],
  'evidence-rewritten': ["set status = 'superseded', finished_at = now() where", "set status = 'superseded', finished_at = now(), decisions = null, approved_by = null where"],
  'applies-first': ["raise exception '20261231220000 needs", "raise notice '20261231220000 needs"],
  'live-store-opened': ["and c.is_active is true);", 'and false);'],
  'table-left-out': ["    (17, 'shopify_sessions_daily',          'shop', 'shop_domain', 'delete', 'visit figures'),\n", ''],
  'grants-open': ['public.store_deletion_step(uuid, integer) from public, anon;', 'public.store_deletion_step(uuid, integer) from public;'],
};
const MUT = process.env.STORE_DELETION_MUTATION || '';
if (process.argv.includes('--list')) { console.log(Object.keys(MUTATIONS).join('\n')); process.exit(0); }
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
let migration = await read('supabase/migrations/20261231220000_store_data_deletion.sql');
if (MUT) {
  const [from, to] = MUTATIONS[MUT];
  assert.ok(migration.includes(from), `mutation ${MUT}: pattern missing`);
  migration = migration.replace(from, to);
}

const pg = new PGlite();
const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
const one = async (sql, p) => Object.values((await q(sql, p))[0])[0];

// Names and keys as in production (pg_attribute / pg_constraint, 2026-12-31).
const BY_SHOP = ['affiliate_attributions', 'affiliate_code_shops', 'inventory_on_hand', 'products_master', 'sales_by_day', 'shopify_app_subscriptions',
  'shopify_collection_products', 'shopify_collection_sync_runs', 'shopify_collections', 'shopify_customer_metrics_daily', 'shopify_customers',
  'shopify_discount_codes_daily', 'shopify_draft_orders', 'shopify_landing_pages_daily', 'shopify_oauth_states', 'shopify_order_lines', 'shopify_orders',
  'shopify_payouts', 'shopify_product_skus', 'shopify_sessions_daily', 'shopify_shop_domains', 'silo_orders_day'];
const BY_CONNECTION = ['shopify_attribution_components', 'shopify_attribution_coverage', 'shopify_attribution_days', 'shopify_attribution_orders',
  'shopify_attribution_orders_staged', 'shopify_client_credentials', 'shopify_live_refresh_days', 'shopify_live_state', 'shopify_location_mappings', 'sync_jobs'];
await pg.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('test.role', true), '') $$;
grant usage on schema auth to anon, authenticated, service_role;
create table platform_admins(user_id uuid primary key);
create function is_platform_admin() returns boolean language sql stable security definer as $$ select exists (select 1 from public.platform_admins where user_id = auth.uid()) $$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table entities(id uuid primary key);
create table shopify_connections(id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, shop_domain text not null, is_active boolean not null default true,
  created_at timestamptz not null default now(), reopened_at timestamptz, authorized_at timestamptz);
create table shopify_compliance_requests(id uuid primary key default gen_random_uuid(), received_at timestamptz not null default now(), topic text not null, shop_domain text, company_entity_id uuid, uninstalled_by timestamptz);
create table shopify_install_states(shop_domain text); create table shopify_pending_installs(shop_domain text);
create table product_cost_cache(company_entity_id uuid not null, sku text, shopify_shop_domain text);
create table shopify_webhook_events(company_entity_id uuid, shop_domain text, connection_id uuid references shopify_connections(id) on delete cascade);
create table affiliate_commission_ledger(id bigint generated always as identity primary key, attribution_id bigint);
create function affiliate_ledger_append_only() returns trigger language plpgsql as $$ begin raise exception 'append-only'; end $$;
create trigger affiliate_ledger_append_only_trg before update or delete on affiliate_commission_ledger for each row execute function affiliate_ledger_append_only();
${BY_SHOP.map((t) => `create table ${t}(id bigint generated always as identity primary key, company_entity_id uuid not null, shop_domain text not null${t === 'sales_by_day' ? ", source text default 'shopify_api'" : ''});`).join('\n')}
alter table affiliate_commission_ledger add foreign key (attribution_id) references affiliate_attributions(id) on delete set null;
${BY_CONNECTION.map((t) => `create table ${t}(connection_id uuid references shopify_connections(id) on delete ${t === 'sync_jobs' ? 'set null' : 'cascade'});`).join('\n')}
create table company_customer_profiles(company_entity_id uuid);
-- Stands in for 20261230220000, whose own test proves the erasure.
create function shopify_redact_shop_step(p_shop text, p_limit integer, p_company uuid) returns jsonb language plpgsql as $$
declare n integer; begin
  delete from company_customer_profiles p where p.company_entity_id = p_company;
  delete from shopify_customers where id in (select id from shopify_customers where company_entity_id = p_company and shop_domain = p_shop limit p_limit);
  get diagnostics n = row_count; return jsonb_build_object('rows', n, 'done', n < p_limit); end $$;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
`);
await pg.exec('alter function shopify_redact_shop_step(text, integer, uuid) rename to parked');
await assert.rejects(pg.exec(migration), /needs 20261230220000/, 'refuses to apply before the migration it is built on');
await pg.exec('alter function parked(text, integer, uuid) rename to shopify_redact_shop_step');
await pg.exec(migration); await pg.exec(migration);

const CO = randomUUID(), CO2 = randomUUID(), ADMIN = randomUUID(), MEMBER = randomUUID();
await q('insert into entities values ($1),($2)', [CO, CO2]); await q('insert into platform_admins values ($1)', [ADMIN]);
const S1 = 'one.myshopify.com', S2 = 'two.myshopify.com';
const as = async (uid, role = 'authenticated') => { await q(`select set_config('test.uid', $1, false), set_config('test.role', $2, false)`, [uid ?? '', role ?? '']); };
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const DECIDE = (await q(`select table_name t from store_deletion_scope() where handling = 'decide'`)).map((r) => r.t);
const all = (v, o = {}) => JSON.stringify({ ...Object.fromEntries(DECIDE.map((t) => [t, v])), ...o });

const seed = async (co, shop, rows = 3) => {
  const c = await one(`insert into shopify_connections (company_entity_id, shop_domain, is_active, created_at) values ($1,$2,false,$3) returning id`, [co, shop, ago(5000)]);
  for (const t of BY_SHOP) await q(`insert into ${t} (company_entity_id, shop_domain) select $1, $2 from generate_series(1, ${rows})`, [co, shop]);
  for (const t of BY_CONNECTION) await q(`insert into ${t} select $1 from generate_series(1, ${rows})`, [c]);
  await q('insert into shopify_webhook_events values ($1,$2,$3)', [co, shop, c]);
  await q('insert into product_cost_cache values ($1,$2,$3)', [co, 'x', shop]);
  await q('insert into company_customer_profiles values ($1)', [co]);
  return c;
};
const total = async (co, shop) => Object.values(await one('select store_deletion_counts($1,$2)', [co, shop])).reduce((a, b) => a + b, 0);
const open = (co = CO, shop = S1, at = ago(100)) => one('select store_deletion_open($1,$2,$3)', [co, shop, at]);
const approve = (id, d) => one('select store_deletion_approve($1,$2::jsonb)', [id, d]);
const step = (id, n = 2000) => one('select store_deletion_step($1,$2)', [id, n]);
const runAll = async (id, n) => { for (let i = 1; i < 500; i += 1) { const r = await step(id, n); if (r.done) return { ...r, steps: i }; } throw new Error('never finishes'); };
const request = async (id) => (await q('select * from store_deletion_requests where id=$1', [id]))[0];

let passed = 0;
const test = async (name, fn) => {
  await pg.exec(`truncate ${[...BY_SHOP, ...BY_CONNECTION, 'shopify_webhook_events', 'product_cost_cache', 'company_customer_profiles', 'shopify_compliance_requests', 'store_deletion_requests', 'affiliate_commission_ledger', 'shopify_connections'].join(',')} cascade`);
  await as(ADMIN); await fn(); passed += 1; console.log(`ok ${passed} - ${name}`);
};

await test('the preview counts what is there and changes nothing', async () => {
  await seed(CO, S1); const before = await total(CO, S1);
  const rows = await q('select * from store_deletion_preview($1,$2)', [CO, S1]);
  assert.equal(rows.find((r) => r.table_name === 'shopify_orders').row_count, 3);
  assert.equal(rows.reduce((a, r) => a + Number(r.row_count), 0), before);
  assert.equal(await total(CO, S1), before); assert.equal(await one('select count(*)::int from store_deletion_requests'), 0);
});
await test('due 30 days after it was asked; asked again, the earlier date stands', async () => {
  const at = ago(240); const id = await open(CO, ' ONE.myshopify.com ', at);
  assert.equal((await request(id)).due_at.getTime(), Date.parse(at) + 30 * 86400e3); assert.equal((await request(id)).shop_domain, S1);
  assert.equal(await open(CO, S1, ago(10)), id); assert.equal((await request(id)).asked_at.toISOString(), at);
  assert.equal(await open(CO, S1, ago(300)), id); assert.ok((await request(id)).asked_at < new Date(at));
  await assert.rejects(open(CO, S1, new Date(Date.now() + 1e7).toISOString()), /past date/);
});
await test('nothing is deleted before approval', async () => {
  await seed(CO, S1); const before = await total(CO, S1); const id = await open();
  await assert.rejects(step(id), /not approved/); assert.equal(await total(CO, S1), before);
});
await test('approval needs an answer for every table that is a decision, and only those', async () => {
  const id = await open();
  await assert.rejects(approve(id, '{}'), /not decided: shopify_order_lines, shopify_orders/);
  await assert.rejects(approve(id, all('delete', { shopify_payouts: '  ' })), /not decided: shopify_payouts/);
  await assert.rejects(approve(id, all('delete', { shopify_customers: 'keep them' })), /not a table to decide: shopify_customers/);
  await assert.rejects(approve(id, all('delete', { shopify_orders: 'made-up reason' })), /together/);
  assert.equal((await request(id)).status, 'open');
});
await test('everything is deleted, in batches, and the record proves it', async () => {
  await seed(CO, S1); await seed(CO, S2); await seed(CO2, S1);
  const other = await total(CO, S2), other2 = await total(CO2, S1);
  const id = await open(); await approve(id, all('delete'));
  const r = await runAll(id, 5);
  assert.ok(r.steps > 5); assert.equal(await total(CO, S1), 0);
  assert.equal(await one('select count(*)::int from shopify_connections where company_entity_id=$1 and shop_domain=$2', [CO, S1]), 0);
  assert.equal(await one('select count(*)::int from sync_jobs where connection_id is null'), 0, 'the sync log goes before the connection it hangs from');
  assert.equal(await total(CO, S2), other, 'another store of the company');
  assert.equal(await total(CO2, S1), other2, 'the same store in another company');
  const x = await request(id);
  assert.equal(x.status, 'done'); assert.ok(x.finished_at); assert.equal(x.approved_by, ADMIN);
  assert.equal(x.counts_before.shopify_orders, 3); assert.equal(x.deleted.shopify_orders, 3); assert.equal(x.deleted.customer_details, 3);
  assert.ok(Object.values(x.counts_after).every((n) => n === 0));
  await assert.rejects(step(id), /not approved/, 'finished');
});
await test('what is kept for a stated reason stays, and the reason is on the record', async () => {
  await seed(CO, S1);
  const id = await open(); await approve(id, all('made-up legal reason', { sales_by_day: 'delete' })); await runAll(id);
  for (const t of ['shopify_orders', 'shopify_order_lines', 'shopify_payouts', 'products_master']) assert.equal(await one(`select count(*)::int from ${t}`), 3, t);
  for (const t of ['sales_by_day', 'shopify_customers', 'shopify_draft_orders', 'inventory_on_hand', 'shopify_attribution_orders']) assert.equal(await one(`select count(*)::int from ${t}`), 0, t);
  const x = await request(id); assert.equal(x.decisions.shopify_payouts, 'made-up legal reason'); assert.equal(x.counts_after.shopify_payouts, 3);
});
await test('customers and their copies go even with every decision set to keep', async () => {
  await seed(CO, S1); const id = await open(); await approve(id, all('reason')); await runAll(id);
  assert.equal(await one('select count(*)::int from company_customer_profiles'), 0);
});
await test('a store that is connected, or came back after asking, is refused', async () => {
  const c = await seed(CO, S1); const id = await open(); await approve(id, all('delete')); const before = await total(CO, S1);
  await q('update shopify_connections set is_active = true where id=$1', [c]);
  await assert.rejects(step(id), /connected/);
  await q('update shopify_connections set is_active = false, reopened_at = $2 where id=$1', [c, ago(50)]);
  await assert.rejects(step(id), /connected again/); assert.equal(await total(CO, S1), before);
  // Asked again after it left for good: a new request. The old approval cannot run.
  const next = await open(CO, S1, ago(5)); assert.notEqual(next, id);
  await assert.rejects(step(id), /not approved/); await assert.rejects(approve(id, all('delete')), /no open request/); await assert.rejects(step(next), /not approved/);
  await approve(next, all('delete')); await runAll(next); assert.equal(await total(CO, S1), 0);
});
await test('a store authorized again on the same row, then gone, needs a new decision', async () => {
  const c = await seed(CO, S1); const id = await open(); await approve(id, all('delete')); await step(id, 5);
  const before = await request(id); assert.ok(Object.keys(before.deleted).length > 0);
  // Its uninstall was never heard, so the row was never closed or reopened.
  await q('update shopify_connections set authorized_at = $2 where id = $1', [c, ago(50)]);
  await assert.rejects(step(id), /connected again/);
  const next = await open(CO, S1, ago(5)); assert.notEqual(next, id);
  const old = await request(id);
  assert.equal(old.status, 'superseded'); for (const k of ['decisions', 'approved_by', 'counts_before', 'deleted']) assert.deepEqual(old[k], before[k], k);
  const x = await request(next); assert.equal(x.status, 'open'); assert.deepEqual(x.deleted, {}); assert.equal(x.decisions, null);
});
await test('credits behind recorded commissions cannot be deleted, and it says so before anything goes', async () => {
  await seed(CO, S1); const before = await total(CO, S1); const id = await open();
  const cite = () => q('insert into affiliate_commission_ledger (attribution_id) select min(id) from affiliate_attributions');
  await approve(id, all('delete')); await cite();
  await assert.rejects(step(id), /1 affiliate credit/); assert.equal(await total(CO, S1), before);
  await q('select store_deletion_cancel($1)', [id]); const again = await open();
  await assert.rejects(approve(again, all('delete')), /1 affiliate credit/);
  await approve(again, all('delete', { affiliate_attributions: 'made-up reason' })); await runAll(again);
  assert.equal(await one('select count(*)::int from affiliate_commission_ledger where attribution_id is not null'), 1);
});
await test('a table still being written to is not reported as done', async () => {
  await seed(CO, S1); const id = await open(); await approve(id, all('delete'));
  await pg.exec(`create function put_back() returns trigger language plpgsql as $$ begin insert into shopify_payouts (company_entity_id, shop_domain) values (old.company_entity_id, old.shop_domain); return null; end $$;
    create trigger put_back after delete on shopify_payouts for each row execute function put_back()`);
  try { assert.equal((await step(id)).done, false); assert.equal((await request(id)).status, 'approved'); }
  finally { await pg.exec('drop trigger put_back on shopify_payouts; drop function put_back()'); }
  await runAll(id); assert.equal((await request(id)).status, 'done');
});
await test('shop/redact opens a request dated from the uninstall, for each company that left, and deletes nothing', async () => {
  await seed(CO, S1); const live = await seed(CO2, S1); await q('update shopify_connections set is_active = true where id=$1', [live]);
  const before = await total(CO, S1); const at = ago(1);
  await q(`insert into shopify_compliance_requests (topic, shop_domain, received_at) values ('shop/redact',$1,$2), ('customers/redact',$1,$2)`, [S1, at]);
  await q(`insert into shopify_compliance_requests (topic, shop_domain, received_at) values ('shop/redact',$1,$2)`, [S1, ago(0)]);
  const rows = await q('select * from store_deletion_requests');
  assert.equal(rows.length, 1, 'one open request, whatever Shopify repeats, and none for the store still connected');
  assert.equal(rows[0].company_entity_id, CO); assert.equal(rows[0].asked_via, 'shopify'); assert.equal(rows[0].status, 'open');
  assert.equal(rows[0].asked_at.getTime(), Date.parse(at) - 48 * 3600e3); assert.equal(await total(CO, S1), before);
});
await test('a notice delivered late is still due 30 days from the uninstall', async () => {
  await seed(CO, S1); const left = ago(24 * 5);
  await q(`insert into shopify_compliance_requests (topic, shop_domain, uninstalled_by) values ('shop/redact',$1,$2)`, [S1, left]);
  assert.equal(await one('select due_at from store_deletion_requests').then((d) => d.getTime()), Date.parse(left) + 30 * 86400e3);
});
await test('a company with no connection and no orders left, only payouts, still gets a request', async () => {
  await q('insert into shopify_payouts (company_entity_id, shop_domain) values ($1,$2)', [CO, S1]); await q('insert into shopify_payouts (company_entity_id, shop_domain) values ($1,$2)', [CO2, S2]);
  await q(`insert into shopify_compliance_requests (topic, shop_domain) values ('shop/redact',$1)`, [S1]);
  assert.deepEqual((await q('select company_entity_id c from store_deletion_requests')).map((r) => r.c), [CO]);
});
await test('only a platform admin approves; a job may only run what was approved', async () => {
  await seed(CO, S1); const id = await open();
  for (const [u, r] of [[MEMBER, 'authenticated'], [null, 'anon']]) {
    await as(u, r);
    await assert.rejects(approve(id, all('delete')), /platform admin/); await assert.rejects(step(id), /platform admins only/);
    await assert.rejects(open(), /platform admins only/); await assert.rejects(q('select * from store_deletion_preview($1,$2)', [CO, S1]), /platform admins only/);
    await assert.rejects(q('select store_deletion_cancel($1)', [id]), /platform admins only/);
  }
  await as(null, 'service_role'); await assert.rejects(approve(id, all('delete')), /platform admin must approve/);
  await as(ADMIN); await approve(id, all('delete'));
  await as(null, 'service_role'); await runAll(id); assert.equal(await total(CO, S1), 0);
});
await test('a cancelled request does not run', async () => {
  await seed(CO, S1); const id = await open(); await approve(id, all('delete')); await q('select store_deletion_cancel($1)', [id]);
  await assert.rejects(step(id), /not approved/); assert.ok(await total(CO, S1) > 0);
});
await test('members cannot read or write requests, and the verify check catches a store table left out', async () => {
  await open();
  const seen = async (u) => { await as(u); await pg.exec('set role authenticated'); try { return (await q('select id from store_deletion_requests')).length; } finally { await pg.exec('reset role'); } };
  assert.equal(await seen(MEMBER), 0); assert.equal(await seen(ADMIN), 1);
  const verify = await read('supabase/verify_v2_schema.d/store_data_deletion.sql');
  assert.equal((await q(verify))[0].result, 'ok applied');
  await pg.exec('create table shopify_new_thing(shop_domain text)');
  try { assert.match((await q(verify))[0].result, /INCOMPLETE/); } finally { await pg.exec('drop table shopify_new_thing'); }
});
console.log(`\n${passed} passed`);
