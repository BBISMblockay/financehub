// A sync and a customer erasure at the same moment, on two REAL PostgreSQL
// connections. The sync has already fetched the person: whichever commits
// first, their details must be gone at the end. PGlite is one connection and
// cannot reach this. Every person here is made up.
//
//   SILO_PG_CONN=postgresql://postgres@127.0.0.1:5432/postgres node scripts/tests/shopify-privacy-concurrency.test.mjs
// Mutations: SHOPIFY_PRIVACY_RACE=<name in MUTATIONS>; each must fail.
// SKIPS, loudly, when no server answers; SILO_PG_REQUIRED=1 makes that a failure.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { SCHEMA } from './shopify-privacy-schema.mjs';

const read = (p) => readFile(new URL(`../../${p}`, import.meta.url), 'utf8');
const admin = process.env.SILO_PG_CONN || 'postgresql://postgres@/postgres';
const probe = spawnSync('psql', [admin, '-XtAc', 'select 1'], { encoding: 'utf8', timeout: 10000 });
if (probe.status !== 0) {
  const why = `no PostgreSQL answered: ${(probe.stderr || probe.error?.message || '').trim().split('\n')[0]}`;
  console.log(process.env.SILO_PG_REQUIRED === '1' ? `FAILED: ${why}` : `SKIP - ${why}`);
  process.exit(process.env.SILO_PG_REQUIRED === '1' ? 1 : 0);
}
const LOCK = '  perform shopify_redaction_lock();\n', SHARED = "  perform pg_advisory_xact_lock_shared(hashtext('shopify_privacy_redaction'));\n";
let migration = await read('supabase/migrations/20261230220000_shopify_privacy_redaction.sql');
// Each takes one lock out: [the function it is in, the lock].
const MUTATIONS = {
  'writer-lock-removed': ['public.shopify_redaction_writer()', SHARED], 'scan-lock-removed': ['public.shopify_redaction_copy_guard()', SHARED],
  'refresh-lock-removed': ['public.refresh_company_customer_profiles(', SHARED], 'erasure-lock-removed': ['public.shopify_redact_customer(', LOCK],
  'shop-lock-removed': ['public.shopify_redact_shop_step(', LOCK],
};
if (process.argv.includes('--list')) { console.log(Object.keys(MUTATIONS).join('\n')); process.exit(0); }
const MUT = process.env.SHOPIFY_PRIVACY_RACE || '';
if (MUT) {
  const [fn, lock] = MUTATIONS[MUT]; const from = migration.indexOf(`create or replace function ${fn}`); const at = migration.indexOf(lock, from);
  assert.ok(from > 0 && at > from && at < migration.indexOf('end $$;', from), `mutation ${MUT}: pattern missing`);
  migration = migration.slice(0, at) + migration.slice(at + lock.length);
}

const db = `silo_privacy_${randomUUID().slice(0, 8)}`;
const conn = admin.replace(/\/[^/?]*(\?|$)/, `/${db}$1`);
const psql = (c, sql) => {
  const r = spawnSync('psql', [c, '-XtA', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim();
};
/** Runs sql in its own connection; resolves with the output when it is done. */
const start = (sql) => {
  const p = spawn('psql', [conn, '-XtA', '-v', 'ON_ERROR_STOP=1']); let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.stdin.end(sql);
  return new Promise((ok, no) => p.on('exit', (c) => (c === 0 ? ok(out) : no(new Error(err)))));
};
const S = 'one.myshopify.com', CO = randomUUID();
const write = `insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_id, customer_email, customer_name, shopify_created_at)
  values ('${CO}','${S}','1','7','ann@example.com','Ann Lee', now() - interval '1 day')
  on conflict (shop_domain, order_id, company_entity_id) do update set customer_id = excluded.customer_id, customer_email = excluded.customer_email, customer_name = excluded.customer_name;
  insert into shopify_customers (company_entity_id, shop_domain, customer_id, email, customer_name, shopify_created_at) values ('${CO}','${S}','7','ann@example.com','Ann Lee', now() - interval '1 day')
  on conflict (company_entity_id, shop_domain, customer_id) do update set email = excluded.email;
  insert into redo_returns (company_entity_id, redo_return_id, shopify_order_id, customer_email, redo_created_at) values ('${CO}','r','1','ann@example.com', now() - interval '1 day')
  on conflict (company_entity_id, redo_return_id) do update set customer_email = excluded.customer_email;`;
const ERASE = { customer: `select shopify_redact_customer('${S}', '7', 'ann@example.com');`, store: `select shopify_redact_shop_step('${S}', 500);` };
// The first one holds its transaction open while the second arrives.
const held = (sql) => `begin; ${sql} select pg_sleep(1.2); commit;`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

psql(admin, `create database ${db}`);
try {
  // Roles belong to the server, which other suites share.
  psql(conn, SCHEMA.replace(/create role (\w+)( bypassrls)?;/g, "do 'begin create role $1$2; exception when duplicate_object then null; end';"));
  psql(conn, `create table shopify_app_subscriptions(company_entity_id uuid);`);
  psql(conn, migration);
  psql(conn, `insert into entities values ('${CO}')`);
  for (const [what, erase] of Object.entries(ERASE)) {
    for (const [name, first, second] of [['the sync commits first', write, erase], ['the erasure commits first', erase, write]]) {
      for (const had of [false, true]) {
        psql(conn, `truncate redo_returns, redo_return_items, shopify_orders, shopify_customers, shopify_redaction_fences, shopify_connections cascade;
          insert into shopify_connections (company_entity_id, shop_domain, is_active) values ('${CO}','${S}', false); ${had ? write : ''}`);
        const a = start(held(first)); await pause(500); await Promise.all([a, start(second)]);
        const left = psql(conn, `select (select count(*) from shopify_orders), (select count(*) from shopify_orders where customer_id is not null or customer_email is not null or customer_name is not null), (select count(*) from shopify_customers), (select count(*) from redo_returns)`);
        assert.equal(left, '1|0|0|0', `${what}, ${name}, ${had ? 'known' : 'new'} person: orders | still named | customers | returns`);
        console.log(`ok - ${what}: ${name}, ${had ? 'known' : 'new'} person`);
      }
    }
  }
  // Copies made from the orders: the nightly refresh, and a customer scan.
  const count = (t) => psql(conn, `select count(*) from ${t}`);
  const seed = `truncate redo_returns, redo_return_items, shopify_orders, shopify_customers, shopify_redaction_fences, shopify_connections, company_customer_profiles, affiliate_customer_social cascade;
    insert into shopify_connections (company_entity_id, shop_domain, is_active) values ('${CO}','${S}', false); ${write}`;
  const refresh = `select refresh_company_customer_profiles('${CO}', now() - interval '30 days');`;
  const scan = `insert into affiliate_customer_social (company_entity_id, customer_key, display_name) values ('${CO}','ann@example.com','Ann Lee');`;
  for (const [what, erase] of Object.entries(ERASE)) {
    for (const [name, writer, table] of [['the profile refresh', refresh, 'company_customer_profiles'], ['a customer scan', scan, 'affiliate_customer_social']]) {
      for (const [order, first, second] of [['first', writer, erase], ['second', erase, writer]]) {
        psql(conn, seed + (writer === scan ? refresh : ''));
        const a = start(held(first)); await pause(500); await Promise.all([a, start(second)]);
        assert.equal(count(table), '0', `${what}, ${name} commits ${order}: still named in ${table}`);
        console.log(`ok - ${what}: ${name} commits ${order}`);
      }
    }
  }
  // Neither side may be thrown out as a deadlock. A sync that writes a sale
  // with no customer before one with, and a person pressing Remove.
  const link = `update shopify_orders set connection_id = (select id from shopify_connections);`;
  const slow = `begin; insert into shopify_orders (company_entity_id, shop_domain, order_id) values ('${CO}','${S}','1') on conflict (shop_domain, order_id, company_entity_id) do update set total_price = 5;
    select pg_sleep(1.2); ${write} commit;`;
  for (const [name, writer] of [['a sync part way through', slow], ['Remove', `begin; delete from shopify_connections; select pg_sleep(1.2); commit;`]]) {
    psql(conn, `${seed} ${link}`);
    const a = start(writer); await pause(500); await Promise.all([a, start(ERASE.store)]);
    assert.equal(psql(conn, `select count(*) from shopify_orders where customer_email is not null`), '0', `${name}: still named`);
    console.log(`ok - store: ${name} and the erasure both finish`);
  }
} finally { psql(admin, `drop database if exists ${db} with (force)`); }
