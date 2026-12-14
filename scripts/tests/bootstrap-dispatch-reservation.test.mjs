// scripts/tests/bootstrap-dispatch-reservation.test.mjs -- what a connect is
// allowed to START, executed on real PostgreSQL (PGlite).
//
// WHY THIS EXISTS. reserve_bootstrap_dispatch() is the only thing standing
// between a browser asking for a first import and a GitHub Actions runner
// being spent. Until 2026-12-04 it said `j.integration = 'meta_ads'` in SQL,
// so every other provider's queued first sync waited for the */15 cron --
// measured on production, Baseballism's Amazon Ads connect waited 2h14m. The
// replacement reserves for ANY integration, and the question this suite
// answers is whether generalising it also widened it. It must not have:
//
//   * a job for a connection that does not exist, belongs to another company,
//     is inactive, or has its sync switched off reserves NOTHING -- the
//     drainer would cancel such a job on sight, so a dispatch for it is a
//     runner spent on nothing;
//   * a job that is not `pending` reserves nothing;
//   * a second attempt inside two minutes reserves nothing (one connect,
//     two tabs, or a retried request must not each spend a runner);
//   * Meta still answers on exactly its former terms, including its lease.
//
// Mutations confirmed to fail this suite:
//   BOOTSTRAP_DISPATCH_MUTATION=anyjob     the connection checks are dropped
//   BOOTSTRAP_DISPATCH_MUTATION=throttle   the two-minute throttle is dropped
//   BOOTSTRAP_DISPATCH_MUTATION=syncoff    sync_enabled is no longer required
//   BOOTSTRAP_DISPATCH_MUTATION=grant      the function stays client-callable

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BOOTSTRAP_DISPATCH_MUTATION || '';

// The integrations are READ from the plans, so a new provider cannot be added
// to the queue without this suite demanding that it can also start.
const { BOOTSTRAP_PLANS } = await import('../lib/integration-bootstrap-core.mjs');
// Which of them live in ad_platform_connections: everything that is not one of
// the three with a table of its own. Stated as the complement so a new ad
// platform needs no edit here either.
const OWN_TABLE = ['shopify', 'redo', 'klaviyo'];
const AD_INTEGRATIONS = Object.keys(BOOTSTRAP_PLANS).filter((k) => !OWN_TABLE.includes(k));
const db = new PGlite();

const CO = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;

-- Only the columns this function reads, in the shapes production has: one row
-- per connection for Shopify and the ad platforms, one row per company for
-- Redo and Klaviyo, and no sync_enabled column on redo_connections at all.
create table integration_bootstrap_jobs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  integration text not null,
  connection_id uuid,
  status text not null default 'pending',
  dispatch_requested_at timestamptz
);
create table shopify_connections (
  id uuid primary key, company_entity_id uuid, is_active boolean, sync_enabled boolean);
create table ad_platform_connections (
  id uuid primary key, company_entity_id uuid, platform text, is_active boolean, sync_enabled boolean);
create table redo_connections (
  id uuid primary key, company_entity_id uuid, is_active boolean);
create table klaviyo_connections (
  id uuid primary key, company_entity_id uuid, is_active boolean, sync_enabled boolean);
create table ad_sync_leases (
  connection_id uuid, company_entity_id uuid, lease_until timestamptz);

alter default privileges in schema public grant execute on functions to anon, authenticated;
`);

// 20261204143000 generalised the function from Meta to every integration and
// 20261214250000 replaced its hardcoded list of ad platforms with the join
// that was always doing the work. Both are applied, in order, because what
// production runs is the LAST definition -- and the mutations below are
// applied to that last one for the same reason.
let base = await readFile(
  new URL('../../supabase/migrations/20261204143000_bootstrap_progress_and_any_provider_dispatch.sql', import.meta.url),
  'utf8',
);
// The progress column belongs to the real table, which this harness stubs
// without it; the reservation is what is under test here.
base = base.replace(/alter table public\.integration_bootstrap_jobs[\s\S]*?;\n/, '');
base = base.replace(/comment on column[\s\S]*?;\n/, '');

let migration = await readFile(
  new URL('../../supabase/migrations/20261214250000_bootstrap_dispatch_any_ad_platform.sql', import.meta.url),
  'utf8',
);
// Applied to BOTH files. The later one is the definition production runs, so
// a body mutation has to reach it; but a revoke in the earlier one still
// stands on its own, so `grant` has to reach both or the mutation proves
// nothing.
function mutate(sql) {
  if (MUT === 'anyjob') {
    sql = sql.replace(/\s+and \(\n\s+-- Shopify[\s\S]*?\n       \)\n/, '\n');
  }
  if (MUT === 'throttle') {
    sql = sql.replace(
      /and \(j\.dispatch_requested_at is null\n\s+or j\.dispatch_requested_at < now\(\) - interval '2 minutes'\)/,
      '',
    );
  }
  if (MUT === 'syncoff') sql = sql.replaceAll('and c.sync_enabled = true', '');
  if (MUT === 'grant') {
    sql = sql.replace(
      'revoke all on function public.reserve_bootstrap_dispatch(uuid) from authenticated;', '',
    );
  }
  return sql;
}
base = mutate(base);
migration = mutate(migration);

// Twice: a migration that is not idempotent breaks apply_all_post_merge.sql.
await db.exec(base);
await db.exec(base);
await db.exec(migration);
await db.exec(migration);

let count = 0;
let failures = 0;
async function test(name, fn) {
  count += 1;
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures += 1; console.error(`  FAIL ${name}\n       ${err.message}`); }
}

const reserve = async (jobId) => {
  const { rows } = await db.query('select public.reserve_bootstrap_dispatch($1) as ok', [jobId]);
  return rows[0].ok;
};

/** Seed one live connection per integration, for CO, and a job for each. */
async function seed() {
  await db.exec('delete from integration_bootstrap_jobs; delete from shopify_connections;'
    + ' delete from ad_platform_connections; delete from redo_connections;'
    + ' delete from klaviyo_connections; delete from ad_sync_leases;');
  const jobs = {};
  const shop = '33333333-3333-4333-8333-333333333333';
  await db.query('insert into shopify_connections values ($1,$2,true,true)', [shop, CO]);
  jobs.shopify = (await db.query(
    "insert into integration_bootstrap_jobs (company_entity_id, integration, connection_id) values ($1,'shopify',$2) returning id",
    [CO, shop],
  )).rows[0].id;
  let n = 0;
  for (const platform of AD_INTEGRATIONS) {
    n += 1;
    const id = `4444444${n}-4444-4444-8444-444444444444`;
    await db.query('insert into ad_platform_connections values ($1,$2,$3,true,true)', [id, CO, platform]);
    jobs[platform] = (await db.query(
      'insert into integration_bootstrap_jobs (company_entity_id, integration, connection_id) values ($1,$2,$3) returning id',
      [CO, platform, id],
    )).rows[0].id;
  }
  await db.query('insert into redo_connections values ($1,$2,true)', ['55555555-5555-4555-8555-555555555555', CO]);
  jobs.redo = (await db.query(
    "insert into integration_bootstrap_jobs (company_entity_id, integration) values ($1,'redo') returning id", [CO],
  )).rows[0].id;
  await db.query('insert into klaviyo_connections values ($1,$2,true,true)', ['66666666-6666-4666-8666-666666666666', CO]);
  jobs.klaviyo = (await db.query(
    "insert into integration_bootstrap_jobs (company_entity_id, integration) values ($1,'klaviyo') returning id", [CO],
  )).rows[0].id;
  return jobs;
}

await test('every integration SILO queues can start its first import now', async () => {
  const jobs = await seed();
  // The whole point of the change: before it, eight of these reserved nothing
  // and waited for a cron.
  for (const [integration, id] of Object.entries(jobs)) {
    assert.equal(await reserve(id), true, `${integration} must be able to reserve a dispatch`);
  }
  // Derived, never a number written here. A hardcoded 9 is what let Snapchat
  // be queued with no way to reserve: the plan was added, the count was not
  // re-checked, and this suite stayed green while the connect silently waited
  // for the */15 cron.
  assert.deepEqual(
    Object.keys(jobs).sort(), Object.keys(BOOTSTRAP_PLANS).sort(),
    'every integration with a bootstrap plan must be seeded and reservable here',
  );
});

await test('a second request inside two minutes reserves nothing', async () => {
  const jobs = await seed();
  assert.equal(await reserve(jobs.amazon_ads), true);
  assert.equal(await reserve(jobs.amazon_ads), false, 'two tabs must not spend two runners');
  // And it is a throttle, not a one-shot: the cron is the recovery path, but
  // a connect retried after the window must be able to start the run.
  await db.query("update integration_bootstrap_jobs set dispatch_requested_at = now() - interval '3 minutes' where id = $1", [jobs.amazon_ads]);
  assert.equal(await reserve(jobs.amazon_ads), true);
});

await test('a job whose connection is switched off, inactive or gone reserves nothing', async () => {
  for (const [table, patch] of [
    ['shopify_connections', 'sync_enabled = false'],
    ['shopify_connections', 'is_active = false'],
  ]) {
    const jobs = await seed();
    await db.query(`update ${table} set ${patch} where company_entity_id = '${CO}'`);
    assert.equal(await reserve(jobs.shopify), false, patch);
  }
  // The ad platforms, same two switches.
  for (const patch of ['sync_enabled = false', 'is_active = false']) {
    const jobs = await seed();
    await db.query(`update ad_platform_connections set ${patch} where platform = 'amazon_ads'`);
    assert.equal(await reserve(jobs.amazon_ads), false, patch);
  }
  // Klaviyo's sync switch, and Redo's only switch.
  let jobs = await seed();
  await db.exec('update klaviyo_connections set sync_enabled = false');
  assert.equal(await reserve(jobs.klaviyo), false);
  jobs = await seed();
  await db.exec('update redo_connections set is_active = false');
  assert.equal(await reserve(jobs.redo), false);
  // Deleted outright.
  jobs = await seed();
  await db.exec('delete from ad_platform_connections where platform = \'ga4\'');
  assert.equal(await reserve(jobs.ga4), false);
});

await test('a job may not start another company connection, however well-formed its id', async () => {
  const jobs = await seed();
  await db.query('update integration_bootstrap_jobs set company_entity_id = $1 where id = $2', [OTHER, jobs.shopify]);
  assert.equal(await reserve(jobs.shopify), false);
  await db.query('update integration_bootstrap_jobs set company_entity_id = $1 where id = $2', [OTHER, jobs.meta_ads]);
  assert.equal(await reserve(jobs.meta_ads), false);
});

await test('a connection of the wrong platform is not the integration the job names', async () => {
  const jobs = await seed();
  await db.exec("update ad_platform_connections set platform = 'google_ads' where platform = 'amazon_ads'");
  assert.equal(await reserve(jobs.amazon_ads), false);
});

await test('only a pending job reserves', async () => {
  for (const status of ['running', 'done', 'partial', 'error', 'cancelled']) {
    const jobs = await seed();
    await db.query('update integration_bootstrap_jobs set status = $1 where id = $2', [status, jobs.klaviyo]);
    assert.equal(await reserve(jobs.klaviyo), false, status);
  }
});

await test('Meta still answers on exactly its old terms, lease included', async () => {
  let jobs = await seed();
  assert.equal(await reserve(jobs.meta_ads), true);
  jobs = await seed();
  // A live ad_sync_lease means a Meta sync already holds this connection, and
  // claim_integration_bootstrap_job() would refuse the job: dispatching is a
  // runner spent waiting.
  await db.query(
    "insert into ad_sync_leases values ($1, $2, now() + interval '5 minutes')",
    ['44444443-4444-4444-8444-444444444444', CO],
  );
  assert.equal(await reserve(jobs.meta_ads), false);
  // An EXPIRED lease is not a reason to refuse.
  await db.exec("update ad_sync_leases set lease_until = now() - interval '1 minute'");
  assert.equal(await reserve(jobs.meta_ads), true);
  // And another provider is not held back by Meta's lease.
  jobs = await seed();
  await db.query("insert into ad_sync_leases values ($1, $2, now() + interval '5 minutes')", ['44444443-4444-4444-8444-444444444444', CO]);
  assert.equal(await reserve(jobs.amazon_ads), true);
});

await test('a nonexistent job reserves nothing and raises nothing', async () => {
  assert.equal(await reserve('99999999-9999-4999-8999-999999999999'), false);
});

await test('the verify fragment runs here, and catches a reappearing platform list', async () => {
  const { readSharedText } = await import('../lib/shared-file-fragments.mjs');
  const composed = readSharedText('verify');
  assert.ok(composed.includes('reserve_bootstrap_dispatch no longer matches a connection by its own platform'),
    'the new fragment has to be reachable through the composed verify text');

  const fragment = await readFile(
    new URL('../../supabase/verify_v2_schema.d/bootstrap_dispatch_any_ad_platform.sql', import.meta.url),
    'utf8',
  );
  // Executed, not just read: a verify fragment that does not parse aborts the
  // whole file between a merge and its apply.
  const ok = await db.query(fragment);
  assert.match(Object.values(ok.rows[0])[0], /^ok: /, 'the fragment should pass against the applied function');

  // And it is not a check that always says ok. The previous definition --
  // 20261204143000, read from disk at the top of this file -- is exactly the
  // regression it looks for, so re-applying it must turn the answer CRITICAL.
  // Restored immediately: every later assertion here reads the real one.
  await db.exec(base);
  const listed = await db.query(fragment);
  assert.match(Object.values(listed.rows[0])[0], /^CRITICAL: /,
    'the fragment passed with a platform list in the function body');
  await db.exec(migration);
  const back = await db.query(fragment);
  assert.match(Object.values(back.rows[0])[0], /^ok: /);
});

await test('the function is not callable by a browser', async () => {
  for (const role of ['anon', 'authenticated']) {
    const { rows } = await db.query(
      'select has_function_privilege($1, \'public.reserve_bootstrap_dispatch(uuid)\', \'execute\') as granted',
      [role],
    );
    assert.equal(rows[0].granted, false, `${role} must not be able to spend a GitHub runner`);
  }
  const { rows } = await db.query(
    "select has_function_privilege('service_role', 'public.reserve_bootstrap_dispatch(uuid)', 'execute') as granted",
  );
  assert.equal(rows[0].granted, true);
});

console.log(`bootstrap-dispatch-reservation: ${count - failures}/${count} passed`);
if (failures) process.exit(1);
