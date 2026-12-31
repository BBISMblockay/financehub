// Deleting a store's data while SILO is still using it, on two REAL PostgreSQL
// connections. PGlite is one connection and cannot reach this. All made up.
//
//   SILO_PG_CONN=postgresql://postgres@127.0.0.1:5432/postgres node scripts/tests/store-data-deletion-concurrency.test.mjs
// Mutations: STORE_DELETION_RACE=<name in MUTATIONS>; each must fail.
// SKIPS, loudly, when no server answers; SILO_PG_REQUIRED=1 makes that a failure.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { SCHEMA } from './store-data-deletion-schema.mjs';

let migration = (await Promise.all(['20261231220000_store_data_deletion', '20261231230000_store_deletion_early_notice']
  .map((m) => readFile(new URL(`../../supabase/migrations/${m}.sql`, import.meta.url), 'utf8')))).join('\n');
const MUTATIONS = {
  'lock-late': '  perform shopify_redaction_lock();\n',
  'install-unlocked': '  perform 1 from shopify_store_installs where shop_domain = r.shop_domain and company_entity_id = r.company_entity_id for update;\n',
  'writers-unlocked': "    execute format('create trigger shopify_redaction_writer before insert or update on %s for each statement execute function public.shopify_redaction_writer()', t);\n",
  'notices-unlocked': "  perform pg_advisory_xact_lock(hashtext('store_deletion:' || p_company || p_shop));\n",
};
if (process.argv.includes('--list')) { console.log(Object.keys(MUTATIONS).join('\n')); process.exit(0); }
const MUT = process.env.STORE_DELETION_RACE || '';
if (MUT) { assert.ok(MUTATIONS[MUT] && migration.includes(MUTATIONS[MUT]), `mutation ${MUT}: pattern missing`); migration = migration.replaceAll(MUTATIONS[MUT], ''); }

const admin = process.env.SILO_PG_CONN || 'postgresql://postgres@/postgres';
const probe = spawnSync('psql', [admin, '-XtAc', 'select 1'], { encoding: 'utf8', timeout: 10000 });
if (probe.status !== 0) {
  const why = `no PostgreSQL answered: ${(probe.stderr || probe.error?.message || '').trim().split('\n')[0]}`;
  console.log(process.env.SILO_PG_REQUIRED === '1' ? `FAILED: ${why}` : `SKIP - ${why}`);
  process.exit(process.env.SILO_PG_REQUIRED === '1' ? 1 : 0);
}
const db = `silo_deletion_${randomUUID().slice(0, 8)}`;
const conn = admin.replace(/\/[^/?]*(\?|$)/, `/${db}$1`);
const psql = (c, sql) => {
  const r = spawnSync('psql', [c, '-XtAq', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim();
};
/** Runs sql in its own connection; resolves with {out} or {err} when it is done. */
const start = (sql) => {
  const p = spawn('psql', [conn, '-XtAq', '-v', 'ON_ERROR_STOP=1']); let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.stdin.end(sql);
  return new Promise((ok) => p.on('exit', () => ok({ out, err })));
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const S = 'one.myshopify.com', CO = randomUUID(), ME = randomUUID(), CONN = randomUUID();
const ME_IN = `set test.uid = '${ME}'; set test.role = 'authenticated';`;
/** An approved request for a store with ten orders. Returns its id. */
const approved = (connected) => psql(conn, `truncate shopify_orders, shopify_payouts, shopify_compliance_requests, store_deletion_requests, shopify_store_installs, shopify_connections cascade;
  insert into shopify_connections (id, company_entity_id, shop_domain, is_active, created_at) values ('${CONN}','${CO}','${S}', false, now() - interval '90 days');
  insert into shopify_orders (company_entity_id, shop_domain, connection_id) select '${CO}','${S}','${CONN}' from generate_series(1, 10);
  insert into shopify_payouts (company_entity_id, shop_domain, connection_id) values ('${CO}','${S}','${CONN}');
  ${connected ? '' : 'delete from shopify_connections;'} ${ME_IN}
  select set_config('t.id', store_deletion_open('${CO}','${S}', now() - interval '3 days')::text, false) \\g /dev/null
  select store_deletion_approve(current_setting('t.id')::uuid, (select jsonb_object_agg(table_name, 'delete') from store_deletion_scope() where handling = 'decide')) \\g /dev/null
  select current_setting('t.id');`);

psql(admin, `create database ${db}`);
try {
  // Roles belong to the server, which other suites share.
  psql(conn, SCHEMA.replace(/create role (\w+)( bypassrls)?;/g, "do 'begin create role $1$2; exception when duplicate_object then null; end';"));
  // As 20261230220000 has them: the erasure takes the lock again, and Remove shares it.
  psql(conn, `create or replace function shopify_redact_shop_step(p_shop text, p_limit integer, p_company uuid) returns jsonb language plpgsql as $f$ begin
      perform shopify_redaction_lock(); return '{"rows":0,"done":true}'; end $f$;
    create trigger shopify_redaction_writer before delete on shopify_connections for each statement execute function shopify_redaction_writer();`);
  psql(conn, `begin;\n${migration}\ncommit;`);
  psql(conn, `insert into entities values ('${CO}'); insert into platform_admins values ('${ME}');`);
  const order = (c) => `insert into shopify_orders (company_entity_id, shop_domain, connection_id) values ('${CO}','${S}',${c});`;

  // Each part way through its transaction when the deletion starts.
  let id, first;
  const payout = `insert into shopify_payouts (id, company_entity_id, shop_domain, connection_id) overriding system value`;
  for (const [name, one, two] of [
    ['a sync of orders', order('null'), order(`'${CONN}'`)],
    ['a sync of payouts', `update shopify_payouts set shop_domain = shop_domain;`, `${payout} values (99,'${CO}','${S}','${CONN}');`],
    ['Remove', 'delete from shopify_connections;', 'select 1;'],
  ]) {
    id = approved(true);
    first = start(`begin; ${one} select pg_sleep(1.2); ${two} commit;`); await pause(500);
    const run = await start(`${ME_IN} select store_deletion_step('${id}', 20000);`); first = await first;
    assert.equal(first.err + run.err, '', `neither ${name} nor the deletion is refused`);
    assert.equal(psql(conn, 'select (select count(*) from shopify_orders) + (select count(*) from shopify_payouts)'), '0', 'what it added goes too');
    console.log(`ok - ${name} and a deletion both finish`);
  }

  // The connection was removed, so there is no connection row to hold.
  id = approved(false);
  first = start(`${ME_IN} begin; select store_deletion_step('${id}', 1) \\g /dev/null\n select pg_sleep(1.2) \\g /dev/null\n select count(*) from shopify_connections; commit;`); await pause(500);
  const back = await start(`insert into shopify_connections (company_entity_id, shop_domain) values ('${CO}','${S}');`); first = await first;
  assert.equal(first.err + back.err, ''); assert.equal(first.out.trim(), '0', 'the store cannot come back in the middle of a batch');
  const left = psql(conn, 'select count(*) from shopify_orders');
  assert.match((await start(`${ME_IN} select store_deletion_step('${id}', 1);`)).err, /connected again/);
  assert.equal(psql(conn, 'select count(*) from shopify_orders'), left);
  console.log('ok - a store that comes back between batches stops the deletion');

  // Shopify sends the same notice twice at once.
  approved(true); psql(conn, 'delete from store_deletion_requests');
  const notice = `insert into shopify_compliance_requests (topic, shop_domain) values ('shop/redact','${S}');`;
  first = start(`begin; ${notice} select pg_sleep(1.2); commit;`); await pause(500);
  const again = await start(notice); first = await first;
  assert.equal(first.err + again.err, '', 'neither notice fails'); assert.equal(psql(conn, 'select count(*) from store_deletion_requests'), '1');
  console.log('ok - the same notice twice at once opens one request');
} finally { psql(admin, `drop database if exists ${db} with (force)`); }
