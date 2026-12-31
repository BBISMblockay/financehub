// Deleting a store's data within 30 days: 20261231220000 applied twice to a
// REAL PostgreSQL (PGlite). Every store, person and company here is made up.
//
// Run:  node scripts/tests/store-data-deletion-database.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations: STORE_DELETION_MUTATION=<name in MUTATIONS>; each must fail.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BY_SHOP, BY_CONNECTION, KEPT_LINKS, SCHEMA } from './store-data-deletion-schema.mjs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const read = (p) => readFile(new URL(`../../${p}`, import.meta.url), 'utf8');
const MUTATIONS = {
  'early-notice-stuck': ['then i.uninstalled_at else least(', 'then new.uninstalled_by else least('],
  'early-notice-older-raise': ["\n                  and i.uninstalled_at <= new.uninstalled_by + interval '48 hours'", ''],
  'early-notice-older-uninstall': [' and i.uninstalled_at >= i.last_granted_at\n', ' and i.uninstalled_at is not null\n'],
  'early-notice-guessed-time': ['begin\n  perform store_deletion_record(i.', "begin\n  new.uninstalled_by := coalesce(new.uninstalled_by, new.received_at - interval '48 hours');\n  perform store_deletion_record(i."],
  'uninstall-older-than-grant': [' and i.last_granted_at <= p_uninstalled_at\n', '\n'],
  'uninstall-not-recorded': ['set uninstalled_at = greatest(i.uninstalled_at, p_uninstalled_at)', 'set uninstalled_at = i.uninstalled_at'],
  'uninstall-while-connected': ["\n     and not exists (select 1 from shopify_connections c\n                      where c.company_entity_id = i.company_entity_id and c.shop_domain = p_shop and c.is_active is true)", ''],
  'uninstall-other-app': [" and c.oauth_app = 'public')\n     and not exists", ")\n     and not exists"],
  'unapproved-runs': ["if r.id is null or r.status <> 'approved' then", 'if r.id is null then'],
  'connected-runs': ['c.shop_domain = r.shop_domain and c.is_active is true)\n     or', 'false)\n     or'],
  'came-back-runs': ['i.last_granted_at > r.asked_at) then', 'false) then'],
  'late-due-date': ["p_asked_at + interval '30 days') returning id into v_id;\n    return v_id;\n  end if;\n  if r.asked_at <", "now() + interval '30 days') returning id into v_id;\n    return v_id;\n  end if;\n  if r.asked_at <"],
  'old-request-runs-on': ['if r.asked_at < v_granted and p_asked_at >= v_granted then', 'if false then'],
  'late-notice-moves-date': [' and (r.asked_at < v_granted or p_asked_at >= v_granted) then', ' then'],
  'grant-not-kept': ['set last_granted_at = greatest(i.last_granted_at, excluded.last_granted_at);\n  return null', 'set shop_domain = i.shop_domain;\n  return null'],
  'past-owners-missed': ["for s in select * from public.store_deletion_scope() x where x.handling <> 'keep' and x.match = 'shop' loop\n    execute format('insert", "for s in select * from public.store_deletion_scope() x where false loop\n    execute format('insert"],
  'unknown-passes': ['if v_unknown is not null then', 'if false then'],
  'half-an-order': ["if (p_decisions ->> 'shopify_orders' = 'delete') <> (p_decisions ->> 'shopify_order_lines' = 'delete') then", 'if false then'],
  'other-company': ["else format('company_entity_id = $1 and %I = $2', p_key)", "else format('$1 is not null and %I = $2', p_key)"],
  'other-store': ["else format('company_entity_id = $1 and %I = $2', p_key)", "else format('company_entity_id = $1 and $2 is not null and %I is not null', p_key)"],
  'connection-first': ["(90, 'shopify_connections'", "(1, 'shopify_connections'"],
  'job-approves': ['if auth.uid() is null or not is_platform_admin() then\n    raise exception \'store_deletion: a platform admin must approve\'', 'if not store_deletion_allowed() then\n    raise exception \'store_deletion: a platform admin must approve\''],
  'anyone-runs': ["select coalesce(auth.role() = 'service_role', false) or public.is_platform_admin()", 'select true'],
  'unverified-done': ['if v_remaining > 0 then', 'if false then'],
  'no-customer-step': ["v_step := shopify_redact_shop_step(r.shop_domain, least(v_left, 5000), r.company_entity_id);", `v_step := '{"rows":0,"done":true}';`],
  'blank-reason-passes': ['if v_blank is not null then', 'if false then'],
  'unnamed-is-kept': ["jsonb_object_agg(s.table_name, 'delete') || p_decisions", "jsonb_object_agg(s.table_name, 'kept') || p_decisions"],
  'ledger-credit-deleted': [" and not exists (select 1 from public.affiliate_commission_ledger l where l.attribution_id = affiliate_attributions.id)'", " and true'"],
  'kept-credit-never-done': ['v_remaining := v_remaining - v_kept;', ''],
  'kept-credit-unrecorded': ["deleted = r.deleted, counts_after", 'counts_after'],
  'kept-is-deleted': ["(x.handling = 'decide' and r.decisions ->> x.table_name = 'delete')\n                order by", "x.handling = 'decide'\n                order by"],
  'done-at-first-empty': ["    if r.clean_since is null then\n", '    if false then\n'],
  'no-day-between': ["  if r.counts_after is null and r.clean_since > now() - interval '24 hours' then", '  if false then'],
  'late-rows-keep-clock': ['set deleted = v_deleted, clean_since = null where', 'set deleted = v_deleted where'],
  'count-once-for-all': ["    exit when clock_timestamp() - v_from > interval '5 seconds';\n", ''],
  'runs-half-counted': ["then return jsonb_build_object('done', false, 'counting', true); end if;", 'then null; end if;'],
  'rebuilt-figures-deleted': ["if p_decisions ->> 'shopify_orders' <> 'delete' and", 'if false and'],
  'shared-product-deleted': ["if s.table_name = 'products_master' then", 'if false then'],
  'unlink-unbounded': ["if s.table_name = 'shopify_connections' then", 'if false then'],
  'past-notices-missed': ['    perform public.store_deletion_from_notice(q.shop_domain, q.at);', '    null;'],
  'past-notices-again': ["              and not exists (select 1 from public.store_deletion_requests d where d.shop_domain = n.shop_domain)\n", ''],
  'grant-not-backfilled': ['max(greatest(created_at, reopened_at, authorized_at)) from public.shopify_connections', "'-infinity'::timestamptz from public.shopify_connections"],
  'customers-everywhere': ['5000), r.company_entity_id)', '5000), (select max(id::text)::uuid from entities where id <> r.company_entity_id))'],
  'webhook-date': ["new.received_at - interval '48 hours'", 'new.received_at'],
  'delivery-date': ["least(new.uninstalled_by, new.received_at - interval '48 hours')", "new.received_at - interval '48 hours'"],
  'evidence-rewritten': ["set status = 'superseded', finished_at = now() where", "set status = 'superseded', finished_at = now(), decisions = null, approved_by = null where"],
  'applies-first': ["raise exception '20261231220000 needs", "raise notice '20261231220000 needs"],
  'live-store-opened': ['c.shop_domain = new.shop_domain and c.is_active is true)', 'false)'],
  'table-left-out': ["    (17, 'shopify_sessions_daily',          'shop', 'shop_domain', 'delete', 'visit figures'),\n", ''],
  'grants-open': ['public.store_deletion_step(uuid, integer) from public, anon;', 'public.store_deletion_step(uuid, integer) from public;'],
};
const MUT = process.env.STORE_DELETION_MUTATION || '';
if (process.argv.includes('--list')) { console.log(Object.keys(MUTATIONS).join('\n')); process.exit(0); }
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
// The second one replaces a function of the first.
let migration = `${await read('supabase/migrations/20261231220000_store_data_deletion.sql')}\n${await read('supabase/migrations/20261231230000_store_deletion_early_notice.sql')}`;
if (MUT) {
  const [from, to] = MUTATIONS[MUT];
  assert.ok(migration.includes(from), `mutation ${MUT}: pattern missing`);
  migration = migration.replaceAll(from, () => to); // both copies of a replaced function
}

const pg = new PGlite();
const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
const one = async (sql, p) => Object.values((await q(sql, p))[0])[0];

await pg.exec(SCHEMA);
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
  for (const t of [...BY_CONNECTION, 'integration_bootstrap_jobs', 'integration_feed_health']) await q(`insert into ${t} (connection_id) select $1 from generate_series(1, ${rows})`, [c]);
  for (const t of KEPT_LINKS) await q(`update ${t} set connection_id = $1 where company_entity_id = $2 and shop_domain = $3`, [c, co, shop]);
  await q('insert into shopify_webhook_events values ($1,$2,$3)', [co, shop, c]);
  await q('insert into product_cost_cache values ($1,$2,$3)', [co, 'x', shop]);
  await q('insert into company_customer_profiles values ($1)', [co]);
  return c;
};
const total = async (co, shop) => Object.values(await one('select store_deletion_counts($1,$2)', [co, shop])).reduce((a, b) => a + b, 0);
const open = (co = CO, shop = S1, at = ago(100)) => one('select store_deletion_open($1,$2,$3)', [co, shop, at]);
const approve = (id, d) => one('select store_deletion_approve($1,$2::jsonb)', [id, d]);
const step = (id, n = 2000) => one('select store_deletion_step($1,$2)', [id, n]);
const aDayLater = (id) => q(`update store_deletion_requests set clean_since = clean_since - interval '25 hours' where id = $1`, [id]);
const runAll = async (id, n) => { for (let i = 1; i < 500; i += 1) { const r = await step(id, n); if (r.done) return { ...r, steps: i }; if (r.waiting_until) await aDayLater(id); } throw new Error('never finishes'); };
const request = async (id) => (await q('select * from store_deletion_requests where id=$1', [id]))[0];

let passed = 0;
const test = async (name, fn) => {
  await pg.exec(`truncate ${[...BY_SHOP, ...BY_CONNECTION, 'integration_bootstrap_jobs', 'integration_feed_health', 'shopify_webhook_events', 'product_cost_cache', 'company_customer_profiles', 'shopify_compliance_requests', 'store_deletion_requests', 'affiliate_commission_ledger', 'shopify_store_installs', 'shopify_connections'].join(',')} cascade`);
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
await test('approving deletes everything unless a reason to keep it is written', async () => {
  const id = await open();
  await assert.rejects(approve(id, JSON.stringify({ shopify_payouts: '  ' })), /say why it is kept: shopify_payouts/);
  await assert.rejects(approve(id, JSON.stringify({ shopify_payouts: null })), /say why it is kept/);
  await assert.rejects(approve(id, all('delete', { shopify_customers: 'keep them' })), /not a table to decide: shopify_customers/);
  await assert.rejects(approve(id, JSON.stringify({ shopify_orders: 'made-up reason' })), /together/);
  assert.equal((await request(id)).status, 'open');
  await seed(CO, S1); await q('select store_deletion_approve($1)', [id]);
  assert.deepEqual((await request(id)).decisions, JSON.parse(all('delete')), 'and the record spells it out');
  await runAll(id); assert.equal(await total(CO, S1), 0);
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
await test('rows a sync writes after the first empty pass are caught before it says done', async () => {
  await seed(CO, S1); const id = await open(); await approve(id, all('delete'));
  let r = await step(id); assert.equal(r.done, false); r = await step(id); assert.ok(r.waiting_until, 'nothing left, not yet done');
  await q('insert into sales_by_day (company_entity_id, shop_domain) values ($1,$2)', [CO, S1]);
  assert.ok((await step(id)).waiting_until, 'nothing runs while it waits'); assert.equal(await total(CO, S1), 1);
  await aDayLater(id); r = await step(id); assert.equal(r.waiting_until, undefined); assert.equal(await total(CO, S1), 0);
  r = await step(id); assert.ok(r.waiting_until, 'and a new day starts'); assert.ok(Date.parse(r.waiting_until) > Date.now() + 23 * 3600e3);
  await aDayLater(id); assert.equal((await step(id)).done, true); assert.equal((await request(id)).deleted.sales_by_day, 4);
});
await test('figures rebuilt from the orders cannot be deleted while the orders stay', async () => {
  const id = await open();
  for (const t of ['silo_orders_day', 'affiliate_attributions']) await assert.rejects(approve(id, all('reason', { [t]: 'delete' })), /rebuilt from the orders/, t);
  await approve(id, all('delete', { silo_orders_day: 'reason', affiliate_attributions: 'reason' }));
});
await test('a product another store of the company sells moves to that store', async () => {
  await seed(CO, S1, 0); await q(`insert into products_master (company_entity_id, shop_domain, sku, notes) values ($1,$2,'BOTH','typed by hand'), ($1,$2,'ONLY','')`, [CO, S1]);
  await q(`insert into shopify_product_skus (company_entity_id, shop_domain, sku) values ($1,$2,'BOTH'), ($1,$2,'ONLY'), ($1,$3,'BOTH')`, [CO, S1, S2]);
  await q(`insert into shopify_product_skus (company_entity_id, shop_domain, sku) values ($1,'three.myshopify.com','ONLY')`, [CO2]);
  const id = await open(); await approve(id, all('delete')); await runAll(id);
  assert.deepEqual(await q('select sku, shop_domain, notes from products_master'), [{ sku: 'BOTH', shop_domain: S2, notes: 'typed by hand' }]);
  assert.equal((await request(id)).deleted.products_moved_to_another_store, 1);
});
await test('kept orders let go of the connection in batches, not all at once', async () => {
  await seed(CO, S1, 12); const id = await open(); await approve(id, all('reason'));
  const linked = () => one('select count(*)::int from shopify_orders where connection_id is not null');
  let last = await linked(), most = 0;
  for (let i = 0; i < 200; i += 1) { const r = await step(id, 5); const now = await linked(); most = Math.max(most, last - now); last = now; if (r.waiting_until) break; }
  assert.equal(last, 0); assert.ok(most <= 5, `${most} orders changed in one batch of 5`);
  assert.equal(await one('select count(*)::int from shopify_orders'), 12); assert.equal(await one('select count(*)::int from shopify_connections'), 0);
});
await test('a store too large to count in one call is counted over several, before anything goes', async () => {
  await seed(CO, S1); const before = await total(CO, S1); const id = await open(); await approve(id, all('delete'));
  const slow = migration.match(/create or replace function public\.store_deletion_count_more[\s\S]*?end \$\$;/)[0];
  await pg.exec(slow.replace("interval '5 seconds'", "interval '-1 second'"));
  try {
    let calls = 0; while ((await step(id)).counting) { calls += 1; assert.equal(await total(CO, S1), before); assert.ok(calls < 100); }
    assert.ok(calls > 20);
    // A row that lands while the last count is under way starts the day again.
    while (!(await request(id)).counts_after) { if ((await step(id)).waiting_until) await aDayLater(id); }
    await q('insert into products_master (company_entity_id, shop_domain) values ($1,$2)', [CO, S1]);
    let r; do { r = await step(id); } while (r.counting);
    assert.equal(r.done, false); assert.equal((await request(id)).clean_since, null); await runAll(id);
  } finally { await pg.exec(slow); }
  const x = await request(id); assert.equal(x.counts_before.shopify_orders, 3); assert.ok(Object.values(x.counts_after).every((n) => n === 0));
  assert.equal(Object.keys(x.counts_before).length, Object.keys(x.counts_after).length);
});
await test('a notice that came before this existed gets its request, once', async () => {
  const c = await seed(CO, S1); const at = ago(240);
  await pg.exec('alter table shopify_compliance_requests disable trigger store_deletion_from_shopify; alter table shopify_connections disable trigger store_deletion_note_install; truncate shopify_store_installs');
  await q('update shopify_connections set authorized_at = $2 where id = $1', [c, ago(2000)]);
  await q(`insert into shopify_compliance_requests (topic, shop_domain, received_at) values ('shop/redact',$1,$2)`, [S1, at]);
  await pg.exec(migration);
  assert.equal(await one('select last_granted_at from shopify_store_installs').then((d) => d.toISOString().slice(0, 13)), ago(2000).slice(0, 13), 'the last grant is known too');
  const [x] = await q('select * from store_deletion_requests'); assert.equal(x.status, 'open'); assert.equal(x.asked_at.getTime(), Date.parse(at) - 48 * 3600e3);
  await approve(x.id, all('delete')); await runAll(x.id); await pg.exec(migration);
  assert.equal(await one('select count(*)::int from store_deletion_requests'), 1);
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
await test('a credit behind a recorded commission stays with the ledger, and the rest go', async () => {
  await seed(CO, S1); const id = await open(); await q('select store_deletion_approve($1)', [id]);
  await q('insert into affiliate_commission_ledger (attribution_id) select min(id) from affiliate_attributions'); await runAll(id);
  assert.equal(await one('select count(*)::int from affiliate_commission_ledger where attribution_id is not null'), 1);
  assert.equal(await total(CO, S1), 1); assert.equal(await one('select count(*)::int from affiliate_attributions'), 1);
  const x = await request(id); assert.equal(x.status, 'done'); assert.equal(x.deleted.credits_kept_with_the_commission_ledger, 1); assert.equal(x.counts_after.affiliate_attributions, 1);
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
await test('companies whose connection was removed before this existed each get a request, whatever is left', async () => {
  // Two owners of one store. One has only payouts; the other only sales, which no orders rollup knows.
  await q('insert into shopify_payouts (company_entity_id, shop_domain) values ($1,$2)', [CO, S1]);
  await q('insert into sales_by_day (company_entity_id, shop_domain) values ($1,$2)', [CO2, S1]);
  await pg.exec(migration);
  await q(`insert into shopify_compliance_requests (topic, shop_domain) values ('shop/redact',$1)`, [S1]);
  assert.deepEqual((await q('select company_entity_id c from store_deletion_requests')).map((r) => r.c).sort(), [CO, CO2].sort());
});
await test('authorized again and then removed: the old approval still cannot run', async () => {
  const c = await seed(CO, S1); const id = await open(); await approve(id, all('delete'));
  await q('update shopify_connections set authorized_at = $2 where id = $1', [c, ago(50)]);
  await q('delete from shopify_connections where id = $1', [c]); const before = await total(CO, S1);
  await assert.rejects(step(id), /connected again/); assert.equal(await total(CO, S1), before);
  const next = await open(CO, S1, ago(5)); await approve(next, all('delete')); await runAll(next); assert.equal(await total(CO, S1), 0);
});
const notice = (raised, shop = S1) => q(`insert into shopify_compliance_requests (topic, shop_domain, uninstalled_by) values ('shop/redact',$1,$2)`, [shop, new Date(Date.parse(raised) - 48 * 3600e3).toISOString()]);
const grant = (c, at, app = 'public') => q('update shopify_connections set authorized_at = $2, oauth_app = $3 where id = $1', [c, at, app]);
// What the billing webhook does: closes what was connected by then, then records the time.
const left = async (at) => { await q(`select shopify_close_uninstalled($1,'public',$2)`, [S1, at]); await q('select store_deletion_note_uninstall($1,$2)', [S1, at]); };
const leftAt = async (co = CO) => (await one('select uninstalled_at from shopify_store_installs where company_entity_id = $1 and shop_domain = $2', [co, S1]))?.toISOString() ?? null;
await test('a notice minutes after the uninstall is dated from the uninstall and can be carried out', async () => {
  const c = await seed(CO, S1); const out = ago(1); await grant(c, ago(2)); await left(out); await notice(ago(0.8));
  const [x] = await q('select * from store_deletion_requests'); assert.equal(x.asked_at.toISOString(), out); assert.equal(x.due_at.getTime(), Date.parse(out) + 30 * 86400e3);
  await approve(x.id, all('delete')); await runAll(x.id); assert.equal(await total(CO, S1), 0);
});
await test('an old notice never becomes one about a later install, on apply or delivered again', async () => {
  // Asked on day 30, came back on day 20, gone again on day 15.
  const c = await seed(CO, S1); await grant(c, ago(24 * 40)); await notice(ago(24 * 30)); await grant(c, ago(24 * 20)); await left(ago(24 * 15));
  const [x] = await q('select * from store_deletion_requests'); await pg.exec(migration); await notice(ago(24 * 30));
  const rows = await q('select * from store_deletion_requests'); assert.equal(rows.length, 1); assert.deepEqual(rows[0].asked_at, x.asked_at);
  await approve(x.id, all('delete')); const before = await total(CO, S1); await assert.rejects(step(x.id), /connected again/); assert.equal(await total(CO, S1), before);
});
await test('a notice whose time Shopify did not give is never moved to a later uninstall', async () => {
  const c = await seed(CO, S1); await grant(c, ago(2)); await left(ago(1));
  await q(`insert into shopify_compliance_requests (topic, shop_domain) values ('shop/redact',$1)`, [S1]);
  assert.ok((await one('select asked_at from store_deletion_requests')) < new Date(ago(47)));
});
await test('without a recorded uninstall it stays blocked, approved or not, until a person opens one with a date', async () => {
  const c = await seed(CO, S1); await grant(c, ago(2)); await notice(ago(0.8));
  const [x] = await q('select * from store_deletion_requests'); await approve(x.id, all('delete')); await pg.exec(migration);
  await assert.rejects(step(x.id), /connected again/);
  const id = await open(CO, S1, ago(1)); assert.notEqual(id, x.id); const old = await request(x.id);
  assert.equal(old.status, 'superseded'); assert.equal(old.approved_by, ADMIN); assert.deepEqual(old.asked_at, x.asked_at); assert.equal((await request(id)).status, 'open');
  await assert.rejects(step(id), /not approved/); await approve(id, all('delete')); await runAll(id); assert.equal(await total(CO, S1), 0);
});
await test('the uninstall is recorded only for a company that left through the public app, after it last connected', async () => {
  const c = await seed(CO, S1); await grant(c, ago(5)); await left(ago(9)); assert.equal(await leftAt(), null);
  // CO2 has two connections to the store: one through the public app, one of its own still connected.
  const pub = await seed(CO2, S1); await grant(pub, ago(9)); const own = await one(`insert into shopify_connections (company_entity_id, shop_domain, is_active, created_at, authorized_at, oauth_app) values ($1,$2,true,$3,$3,'legacy') returning id`, [CO2, S1, ago(9)]);
  const at = ago(3); await left(at); assert.equal(await leftAt(), at); assert.equal(await leftAt(CO2), null, 'still connected');
  await left(ago(4)); assert.equal(await leftAt(), at, 'an older one delivered late');
  await q('delete from shopify_connections where id = $1', [pub]); await q('update shopify_connections set is_active = false where id = $1', [own]); await left(ago(2)); assert.equal(await leftAt(CO2), null, 'another app');
  // Back, then a notice: the earlier uninstall is not evidence about this install.
  await grant(c, ago(1)); await notice(ago(0.5)); assert.ok((await one('select asked_at from store_deletion_requests where company_entity_id = $1', [CO])) < new Date(ago(48)));
});
await test('a late notice about an earlier install does not touch a later request', async () => {
  const c = await seed(CO, S1); await q('update shopify_connections set authorized_at = $2 where id = $1', [c, ago(50)]);
  const at = ago(5); const id = await open(CO, S1, at); await approve(id, all('delete'));
  await q(`insert into shopify_compliance_requests (topic, shop_domain, uninstalled_by) values ('shop/redact',$1,$2)`, [S1, ago(100)]);
  const x = await request(id); assert.equal(x.asked_at.toISOString(), at); assert.equal(x.status, 'approved');
  await runAll(id); assert.equal(await total(CO, S1), 0);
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
