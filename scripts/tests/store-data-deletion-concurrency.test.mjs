// Deleting a store's data while SILO is still using it, on two REAL PostgreSQL
// connections. PGlite is one connection and cannot reach this. All made up.
//
//   SILO_PG_CONN=postgresql://postgres@127.0.0.1:5432/postgres node scripts/tests/store-data-deletion-concurrency.test.mjs
// Mutations: STORE_DELETION_RACE=store-lock-late | install-unlocked
// SKIPS, loudly, when no server answers; SILO_PG_REQUIRED=1 makes that a failure.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { SCHEMA } from './store-data-deletion-schema.mjs';

const admin = process.env.SILO_PG_CONN || 'postgresql://postgres@/postgres';
const probe = spawnSync('psql', [admin, '-XtAc', 'select 1'], { encoding: 'utf8', timeout: 10000 });
if (probe.status !== 0) {
  const why = `no PostgreSQL answered: ${(probe.stderr || probe.error?.message || '').trim().split('\n')[0]}`;
  console.log(process.env.SILO_PG_REQUIRED === '1' ? `FAILED: ${why}` : `SKIP - ${why}`);
  process.exit(process.env.SILO_PG_REQUIRED === '1' ? 1 : 0);
}
let migration = await readFile(new URL('../../supabase/migrations/20261231220000_store_data_deletion.sql', import.meta.url), 'utf8');
const MUTATIONS = {
  'store-lock-late': "  perform pg_advisory_xact_lock(hashtextextended('shopify_redaction:' || r.shop_domain, 0));\n",
  'install-unlocked': '  perform 1 from shopify_store_installs where shop_domain = r.shop_domain and company_entity_id = r.company_entity_id for update;\n',
};
const MUT = process.env.STORE_DELETION_RACE || '';
if (MUT) { assert.ok(MUTATIONS[MUT] && migration.includes(MUTATIONS[MUT]), `mutation ${MUT}: pattern missing`); migration = migration.replace(MUTATIONS[MUT], ''); }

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
const approved = (connected) => psql(conn, `truncate shopify_orders, store_deletion_requests, shopify_store_installs, shopify_connections cascade;
  insert into shopify_connections (id, company_entity_id, shop_domain, is_active, created_at) values ('${CONN}','${CO}','${S}', false, now() - interval '90 days');
  insert into shopify_orders (company_entity_id, shop_domain, connection_id) select '${CO}','${S}','${CONN}' from generate_series(1, 10);
  ${connected ? '' : 'delete from shopify_connections;'} ${ME_IN}
  select set_config('t.id', store_deletion_open('${CO}','${S}', now() - interval '3 days')::text, false) \\g /dev/null
  select store_deletion_approve(current_setting('t.id')::uuid, (select jsonb_object_agg(table_name, 'delete') from store_deletion_scope() where handling = 'decide')) \\g /dev/null
  select current_setting('t.id');`);

psql(admin, `create database ${db}`);
try {
  // Roles belong to the server, which other suites share.
  psql(conn, SCHEMA.replace(/create role (\w+)( bypassrls)?;/g, "do 'begin create role $1$2; exception when duplicate_object then null; end';"));
  // The locks 20261230220000 takes: an erasure everything then the store, a writer the store, shared.
  psql(conn, `alter table shopify_orders add connection_id uuid references shopify_connections(id) on delete set null;
    create or replace function shopify_redact_shop_step(p_shop text, p_limit integer, p_company uuid) returns jsonb language plpgsql as $f$ begin
      perform pg_advisory_xact_lock(hashtext('shopify_privacy_redaction')); perform pg_advisory_xact_lock(hashtextextended('shopify_redaction:' || p_shop, 0));
      return '{"rows":0,"done":true}'; end $f$;
    create function guard() returns trigger language plpgsql as $f$ begin perform pg_advisory_xact_lock_shared(hashtextextended('shopify_redaction:' || new.shop_domain, 0)); return new; end $f$;
    create trigger guard before insert on shopify_orders for each row execute function guard();`);
  psql(conn, `begin;\n${migration}\ncommit;`);
  psql(conn, `insert into entities values ('${CO}'); insert into platform_admins values ('${ME}');`);
  const order = (c) => `insert into shopify_orders (company_entity_id, shop_domain, connection_id) values ('${CO}','${S}',${c});`;

  // A sync part way through its orders, each checked against the connection.
  let id = approved(true);
  let first = start(`begin; ${order('null')} select pg_sleep(1.2); ${order(`'${CONN}'`)} commit;`); await pause(500);
  const run = await start(`${ME_IN} select store_deletion_step('${id}', 20000);`); first = await first;
  assert.equal(first.err + run.err, '', 'neither the sync nor the deletion is refused');
  assert.equal(psql(conn, 'select count(*) from shopify_orders'), '0', 'what the sync added goes too');
  console.log('ok - a running sync and a deletion both finish');

  // The connection was removed, so there is no connection row to hold.
  id = approved(false);
  first = start(`${ME_IN} begin; select store_deletion_step('${id}', 1) \\g /dev/null\n select pg_sleep(1.2) \\g /dev/null\n select count(*) from shopify_connections; commit;`); await pause(500);
  const back = await start(`insert into shopify_connections (company_entity_id, shop_domain) values ('${CO}','${S}');`); first = await first;
  assert.equal(first.err + back.err, ''); assert.equal(first.out.trim(), '0', 'the store cannot come back in the middle of a batch');
  const left = psql(conn, 'select count(*) from shopify_orders');
  assert.match((await start(`${ME_IN} select store_deletion_step('${id}', 1);`)).err, /connected again/);
  assert.equal(psql(conn, 'select count(*) from shopify_orders'), left);
  console.log('ok - a store that comes back between batches stops the deletion');
} finally { psql(admin, `drop database if exists ${db} with (force)`); }
