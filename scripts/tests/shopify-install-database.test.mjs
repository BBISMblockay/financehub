// 20261007120000 (Shopify-initiated install) against a REAL PostgreSQL
// (PGlite), with Supabase's default privileges in force.
//
// What it proves:
//   1. Both install tables are closed to clients: a parked token is never
//      readable, writable or countable by a member or by anon.
//   2. The claim and purge functions are not client-callable.
//   3. Claiming: a new store is connected with sync ON and its import queued; a second claim of the
//      same token finds nothing (single use); a reinstall through the same
//      public app refreshes the token and KEEPS sync; a workspace that
//      connects the store another way is refused, nothing changes, and the
//      claim stays usable for another workspace; a closed connection of
//      another kind is reopened as the public app with its old secret removed;
//      an expired claim is refused.
//   4. The purge removes only expired rows.
//   5. The migration applies twice and its verify_v2_schema.sql block reads ok.
//
// Run:  node scripts/tests/shopify-install-database.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations (each must fail an assertion):
//   SHOPIFY_INSTALL_DB_MUTATION=grant-back     (the table revoke is dropped)
//   SHOPIFY_INSTALL_DB_MUTATION=exec-granted   (the function revoke is dropped)
//   SHOPIFY_INSTALL_DB_MUTATION=overwrite      (the other-way refusal is dropped)
//   SHOPIFY_INSTALL_DB_MUTATION=multi-park     (two parked tokens per store allowed)
//   SHOPIFY_INSTALL_DB_MUTATION=no-actor       (the claiming admin is not recorded)
//   SHOPIFY_INSTALL_DB_MUTATION=no-start       (a new store queues no import)
//   SHOPIFY_INSTALL_DB_MUTATION=no-reopen-start (a reinstalled store queues no import)
//   SHOPIFY_INSTALL_DB_MUTATION=ignore-pause   (a store a person paused is switched on)
//   SHOPIFY_INSTALL_DB_MUTATION=ignore-history (a live, imported store is imported again)
//   SHOPIFY_INSTALL_DB_MUTATION=snapshot-counts ("Sync now" passes for a first import)
//   SHOPIFY_INSTALL_DB_MUTATION=spent-job      (a job out of attempts blocks the reconnect)
//   SHOPIFY_INSTALL_DB_MUTATION=failed-counts  (an import that failed passes for one that landed)
//   SHOPIFY_INSTALL_DB_MUTATION=reuse-attempts (an old worker can write over the new run)
//   SHOPIFY_INSTALL_DB_MUTATION=no-first-days  (a new store shows nothing until a worker is free)
//   SHOPIFY_INSTALL_DB_MUTATION=resume-old-plan (an import cut short stops at its old last day)
//   SHOPIFY_INSTALL_DB_MUTATION=old-import-counts (an import from before the store closed covers the gap)
//   SHOPIFY_INSTALL_DB_MUTATION=keep-cooldown  (a reconnect still waits out the last failure)
//   SHOPIFY_INSTALL_DB_MUTATION=queue-fails-claim (a refused queue write undoes the connection)
//   SHOPIFY_INSTALL_DB_MUTATION=start-granted  (a client may start an import)
//   SHOPIFY_INSTALL_DB_MUTATION=keep-stamp     (a reinstalled store never registers its webhooks again)
//   SHOPIFY_INSTALL_DB_MUTATION=reopen-only    (a store whose uninstall SILO missed keeps its stamp)
//   SHOPIFY_INSTALL_DB_MUTATION=any-token      (every hourly token renewal clears the stamp)
//   SHOPIFY_INSTALL_DB_MUTATION=any-check      (every Re-test clears the stamp)
//   SHOPIFY_INSTALL_DB_MUTATION=late-stamp     (a sync from before the reconnect stamps after it)
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const mutation = process.env.SHOPIFY_INSTALL_DB_MUTATION || '';
assert.ok(['', 'grant-back', 'exec-granted', 'overwrite', 'multi-park', 'no-actor',
  'drop-refresh', 'no-start', 'no-reopen-start', 'ignore-pause', 'ignore-history', 'snapshot-counts',
  'failed-counts', 'spent-job', 'reuse-attempts', 'no-first-days', 'resume-old-plan', 'old-import-counts', 'keep-cooldown', 'queue-fails-claim', 'start-granted',
  'keep-stamp', 'reopen-only', 'any-token', 'any-check', 'late-stamp'].includes(mutation), `Unknown mutation ${mutation}`);

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const coA = randomUUID(), coB = randomUUID(), member = randomUUID();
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
await db.exec(`
  create or replace function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
  create table public.shopify_connections (
    id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null references public.entities(id),
    shop_domain text not null, access_token text, is_active boolean default true,
    sync_enabled boolean not null default false, shop_name text, shop_currency text,
    scopes_granted jsonb not null default '[]', scopes_missing jsonb not null default '[]',
    scopes_checked_at timestamptz,
    created_by uuid, updated_by uuid, created_at timestamptz default now(),
    meta jsonb not null default '{}',
    unique (company_entity_id, shop_domain));
  alter table public.shopify_connections enable row level security;
  -- Production's own update trigger (pg_get_functiondef, 2026-10-07): it
  -- stamps updated_by from auth.uid() on every update.
  create function public.set_shopify_connections_updated_at() returns trigger language plpgsql as $$
  begin new.updated_by = auth.uid(); return new; end; $$;
  create trigger trg_shopify_connections_updated_at before update on public.shopify_connections
    for each row execute function public.set_shopify_connections_updated_at();
  create policy shopify_connections_select on public.shopify_connections for select to authenticated
    using (company_entity_id = public.active_company_id());
  create table public.shopify_oauth_states (nonce text primary key, company_entity_id uuid, shop_domain text);
  alter table public.shopify_oauth_states enable row level security;
  alter table public.sync_jobs add column if not exists connection_id uuid, add column if not exists status text,
    add column if not exists created_at timestamptz not null default now();
  alter table public.sync_jobs drop constraint sync_jobs_job_type_check;
`);
await q('insert into public.entities (id, title) values ($1, $2), ($3, $4)', [coA, 'Bat Nutz', coB, 'Other Co']);
await q('insert into auth.users (id) values ($1)', [member]);
await q("insert into public.profiles (id, is_active, active_company_id) values ($1, true, $2)", [member, coA]);
await db.exec(await read('supabase/migrations/20260928120000_shopify_client_credentials.sql'));

let migration = await read('supabase/migrations/20261007120000_shopify_app_install.sql');
const cut = (from, to = '') => { assert.ok(migration.includes(from), `mutation anchor missing: ${from}`); migration = migration.replace(from, to); };
if (mutation === 'grant-back') cut('revoke all on public.shopify_pending_installs from anon, authenticated;');
if (mutation === 'exec-granted') cut('revoke all on function public.shopify_claim_pending_install(text, uuid, uuid) from public, anon, authenticated;');
if (mutation === 'overwrite') cut('if found and v_c.is_active is true\n     and not', 'if false and not');
if (mutation === 'multi-park') cut('  shop_domain    text not null unique,', '  shop_domain    text not null,');
if (mutation === 'no-actor') cut("  perform set_config('request.jwt.claim.sub', p_user::text, true);\n", '');
await db.exec(migration);
await db.exec(migration);

// 20261130200000 carries the refresh token the public app now mints onto the
// connection, and replaces shopify_claim_pending_install() to do it. It is
// part of this install path, so the fixture must hold it or the verify check
// below reads MISSING -- which is what it did between PR #1437 and this fix.
let expiring = await read('supabase/migrations/20261130200000_shopify_expiring_offline_tokens.sql');
// The company stamp the migration closes with: a no-op here, with its own test.
await db.exec(`create or replace function public.attach_stamp_company_entity_id_triggers()
               returns void language sql as $stamp$ select $stamp$;`);
// 20261130200000 CREATE OR REPLACEs shopify_claim_pending_install(), so a
// mutation of that function's body in 20261007120000 would be repaired here
// and the suite would pass with the guard untested. Every mutation that
// touches the function body has to be applied to both files.
const cutBoth = (from, to = '') => {
  assert.ok(expiring.includes(from), `mutation anchor missing from 20261130200000: ${from}`);
  expiring = expiring.replace(from, to);
};
if (mutation === 'overwrite') cutBoth('if found and v_c.is_active is true\n     and not', 'if false and not');
if (mutation === 'no-actor') cutBoth("  perform set_config('request.jwt.claim.sub', p_user::text, true);\n", '');
if (mutation === 'drop-refresh') {
  // The token the claim carries over. Without it a claimed store holds an
  // access token that dies in an hour and nothing to renew it with.
  cutBoth('      refresh_token            = v_p.refresh_token,\n');
}
await db.exec(expiring);
if (!mutation) await db.exec(expiring);

// The real queue, then 20261229230000: connecting starts the first import.
await db.exec(await read('supabase/migrations/20261013060000_integration_bootstrap_jobs.sql'));
// The real minute queue and its claim, which bring the newest days in at once.
{
  const live = await read('supabase/migrations/20261214100000_shopify_order_webhooks.sql');
  const from = live.indexOf('create table if not exists public.shopify_live_refresh_days (');
  await db.exec(live.slice(from, live.indexOf('comment on table public.shopify_live_refresh_days', from)));
  const horizon = await read('supabase/migrations/20261214170000_shopify_live_claim_horizon.sql');
  const fn = horizon.indexOf('create or replace function public.shopify_claim_live_refresh');
  await db.exec(horizon.slice(fn, horizon.indexOf('$$;', fn) + 3));
}
// The real claim, whose attempts column is what tells two workers apart.
await db.exec(`create table if not exists public.ad_sync_leases (connection_id uuid, company_entity_id uuid, lease_until timestamptz);`);
{
  const leases = await read('supabase/migrations/20261113220322_immediate_meta_import_leases.sql');
  const from = leases.indexOf('alter table public.integration_bootstrap_jobs add column if not exists deferrals');
  await db.exec(leases.slice(from, leases.indexOf('alter table public.integration_bootstrap_jobs add column if not exists dispatch_requested_at')));
}
let starts = await read('supabase/migrations/20261229230000_shopify_connect_starts_import.sql');
const cutStart = (from, to = '') => {
  assert.ok(starts.includes(from), `mutation anchor missing from 20261229230000: ${from}`);
  starts = starts.replace(from, to);
};
if (mutation === 'exec-granted') cutStart('revoke all on function public.shopify_claim_pending_install(text, uuid, uuid) from public, anon, authenticated;');
if (mutation === 'overwrite') cutStart('if found and v_c.is_active is true\n     and not', 'if false and not');
if (mutation === 'no-actor') cutStart("  perform set_config('request.jwt.claim.sub', p_user::text, true);\n");
if (mutation === 'drop-refresh') cutStart('      refresh_token            = v_p.refresh_token,\n');
if (mutation === 'no-start') cutStart("  perform public.shopify_try_first_import(v_id, p_user);\n  return query select 'connected'", "  return query select 'connected'");
if (mutation === 'no-reopen-start') cutStart('    perform public.shopify_try_first_import(v_id, p_user);\n    return query select (case', '    return query select (case');
if (mutation === 'ignore-pause') cutStart(" or v_c.meta->>'sync_paused_at' is not null");
if (mutation === 'ignore-history') cutStart('  if exists (\n    select 1 from public.sync_jobs', '  if false and exists (\n    select 1 from public.sync_jobs');
if (mutation === 'snapshot-counts') cutStart("s.job_type = 'history_import' and ", '');
if (mutation === 'failed-counts') cutStart(" and s.status = 'success'");
if (mutation === 'spent-job') cutStart("case when j.status = 'pending' then j.attempts else j.deferrals end", 'j.deferrals');
if (mutation === 'old-import-counts') cutStart("\n       and s.created_at > coalesce(v_c.reopened_at, '-infinity'::timestamptz)");
if (mutation === 'keep-cooldown') cutStart("    lease_until = case when j.status = 'pending' then null else j.lease_until end,\n");
if (mutation === 'resume-old-plan') cutStart("    new.meta := new.meta - 'history_backfill';\n", '    null;\n');
if (mutation === 'no-first-days') cutStart('(values (0, 3), (1, 2), (-1, 1))', '(select 0 as a, 0 as b where false)');
if (mutation === 'reuse-attempts') cutStart("    deferrals = case when j.status = 'pending' then j.attempts else j.deferrals end,", '    attempts = 0, deferrals = 0,');
if (mutation === 'queue-fails-claim') cutStart("exception when others then\n  raise warning 'first import not queued for connection %: %', p_connection, sqlerrm;\n  return null;\n");
if (mutation === 'start-granted') cutStart('revoke all on function public.shopify_start_first_import(uuid, uuid) from public, anon, authenticated;');
await db.exec(starts);
if (!mutation) await db.exec(starts);
let hooks = await read('supabase/migrations/20261230090000_shopify_reconnect_registers_webhooks.sql');
const cutHooks = (from, to = '') => { const n = hooks.replace(from, to); assert.notEqual(n, hooks, `mutation ${mutation} no longer applies`); hooks = n; };
if (mutation === 'keep-stamp') cutHooks('set webhooks_registered_at = null, webhooks_dropped_at = excluded', 'set webhooks_dropped_at = excluded');
if (mutation === 'reopen-only') cutHooks('old.access_token is distinct from new.access_token', 'false');
if (mutation === 'any-token') cutHooks('\n         and old.scopes_checked_at is distinct from new.scopes_checked_at');
if (mutation === 'any-check') cutHooks('old.access_token is distinct from new.access_token\n         and ');
if (mutation === 'late-stamp') cutHooks('when (new.webhooks_registered_at <= new.webhooks_dropped_at)', 'when (false)');
await db.exec(`create table public.shopify_live_state (connection_id uuid primary key references public.shopify_connections(id) on delete cascade,
  company_entity_id uuid not null, webhooks_registered_at timestamptz);`);
const stamp = (id, at = 'now()') => q(`insert into public.shopify_live_state (connection_id, company_entity_id, webhooks_registered_at)
  values ($1, $2, ${at}) on conflict (connection_id) do update set webhooks_registered_at = excluded.webhooks_registered_at`, [id, coA]);
const stamped = async (id) => (await q('select webhooks_registered_at at from public.shopify_live_state where connection_id = $1', [id]))[0]?.at != null;
const earlier = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, is_active, reopened_at)
  values ($1, 'before.myshopify.com', true, now()), ($1, 'after.myshopify.com', true, now() - interval '2 days'), ($1, 'never.myshopify.com', true, null)
  returning id, shop_domain`, [coA]);
for (const c of earlier) await stamp(c.id, "now() - interval '1 day'");
await db.exec(hooks);
if (!mutation) await db.exec(hooks);
const backfilled = {};
for (const c of earlier) backfilled[c.shop_domain.split('.')[0]] = await stamped(c.id);
await q("delete from public.shopify_connections where shop_domain in ('before.myshopify.com', 'after.myshopify.com', 'never.myshopify.com')");

const park = async (token, shop, { expired = false } = {}) => q(
  `insert into public.shopify_pending_installs (claim_hash, shop_domain, access_token, scopes_granted, shop_name, expires_at,
                                                refresh_token, token_expires_at, refresh_token_expires_at)
   values ($1, $2, $3, '["read_orders"]', 'Bat Nutz', now() + ($4 || ' minutes')::interval,
           $5, now() + interval '1 hour', now() + interval '90 days')
   on conflict (shop_domain) do update set claim_hash = excluded.claim_hash, access_token = excluded.access_token,
     refresh_token = excluded.refresh_token, token_expires_at = excluded.token_expires_at,
     refresh_token_expires_at = excluded.refresh_token_expires_at,
     created_at = now(), expires_at = excluded.expires_at`,
  [hash(token), shop, `tok-${token}`, expired ? '-1' : '60', `rt-${token}`]);
const claim = async (token, company) => (await q('select * from public.shopify_claim_pending_install($1, $2, $3)',
  [hash(token), company, member]))[0];
const conn = async (company, shop) => (await q(
  'select * from public.shopify_connections where company_entity_id = $1 and shop_domain = $2', [company, shop]))[0];

const jobs = (connectionId) => q(
  'select * from public.integration_bootstrap_jobs where connection_id = $1 order by created_at', [connectionId]);

await test('the migration applies twice', async () => {
  assert.equal((await q(`select count(*)::int n from pg_class where relname in ('shopify_install_states','shopify_pending_installs')`))[0].n, 2);
});

await park('t1', 'bat-nutz.myshopify.com');
await q("insert into public.shopify_install_states (nonce, shop_domain) values ('n1', 'bat-nutz.myshopify.com')");

await test('members and anon can never read, write or count a parked token', async () => {
  for (const [role, user] of [['authenticated', member], ['anon', null]]) {
    await as(role, user, async () => {
      await refused(() => q('select access_token from public.shopify_pending_installs'), /permission denied/, `${role} select pending`);
      await refused(() => q('select count(*) from public.shopify_pending_installs'), /permission denied/, `${role} count pending`);
      await refused(() => q(`insert into public.shopify_pending_installs (claim_hash, shop_domain, access_token)
        values ($1, 'x.myshopify.com', 'y')`, ['a'.repeat(64)]), /permission denied/, `${role} insert pending`);
      await refused(() => q('select * from public.shopify_install_states'), /permission denied/, `${role} select states`);
    });
  }
});

await test('the claim and purge functions are not client-callable', async () => {
  await as('authenticated', member, async () => {
    await refused(() => q('select * from public.shopify_claim_pending_install($1, $2, $3)', [hash('t1'), coA, member]),
      /permission denied/, 'authenticated claim');
    await refused(() => q('select public.shopify_try_first_import($1, $2)', [randomUUID(), member]), /permission denied/, 'try import');
    await refused(() => q('select public.shopify_start_first_import($1, $2)', [randomUUID(), member]),
      /permission denied/, 'authenticated import start');
    await refused(() => q('select public.shopify_purge_expired_installs()'), /permission denied/, 'authenticated purge');
  });
  await as('anon', null, async () => {
    await refused(() => q('select * from public.shopify_claim_pending_install($1, $2, $3)', [hash('t1'), coA, member]),
      /permission denied/, 'anon claim');
  });
});

await test('a new store is connected with its import queued, and the claim is single use', async () => {
  const r = await claim('t1', coA);
  assert.equal(r.outcome, 'connected');
  const c = await conn(coA, 'bat-nutz.myshopify.com');
  assert.equal(c.access_token, 'tok-t1');
  assert.equal(c.auth_method, 'oauth');
  assert.equal(c.oauth_app, 'public');
  assert.equal(c.sync_enabled, true, 'nobody has to switch sync on');
  const queued = await jobs(c.id);
  assert.equal(queued.length, 1, 'connecting queues exactly one import');
  assert.equal(queued[0].status, 'pending');
  assert.equal(queued[0].integration, 'shopify');
  assert.equal(queued[0].company_entity_id, coA);
  assert.equal(queued[0].requested_by, member);
  assert.equal(c.created_by, member);
  assert.deepEqual(c.scopes_granted, ['read_orders']);
  // The expiring-token half (20261130200000): a public-app access token lasts
  // an hour, so a claim that drops the refresh token hands the workspace a
  // store that dies at the top of the hour and can only be reinstalled.
  assert.equal(c.refresh_token, 'rt-t1', 'the refresh token is carried onto the connection');
  assert.ok(c.token_expires_at, 'and the access token has a recorded expiry');
  assert.ok(c.refresh_token_expires_at, 'and so does the refresh token');
  assert.equal((await claim('t1', coB)).outcome, 'expired', 'a used claim finds nothing');
  assert.equal(await conn(coB, 'bat-nutz.myshopify.com'), undefined);
});

await test('a reinstall through the same public app refreshes the token and keeps sync', async () => {
  await q("update public.shopify_connections set sync_enabled = true where company_entity_id = $1", [coA]);
  const { id: liveId } = await conn(coA, 'bat-nutz.myshopify.com');
  await q("update public.integration_bootstrap_jobs set status = 'done' where connection_id = $1", [liveId]);
  await q("insert into public.sync_jobs (connection_id, job_type, status) values ($1, 'history_import', 'success')", [liveId]);
  await park('t2', 'bat-nutz.myshopify.com');
  // Out of order: install A, reinstall B (newest wins), claim B, then the old
  // A tab tries to claim. A must find nothing, or it would write a revoked
  // token over B's.
  await park('t2a', 'bat-nutz.myshopify.com');
  await park('t2', 'bat-nutz.myshopify.com');
  assert.equal((await q("select count(*)::int n from public.shopify_pending_installs where shop_domain = 'bat-nutz.myshopify.com'"))[0].n, 1);
  assert.equal((await claim('t2', coA)).outcome, 'refreshed');
  assert.equal((await claim('t2a', coA)).outcome, 'expired', 'the superseded claim link is dead');
  const c = await conn(coA, 'bat-nutz.myshopify.com');
  assert.equal(c.access_token, 'tok-t2');
  assert.equal(c.refresh_token, 'rt-t2', 'a reinstall replaces the refresh token too, not just the access token');
  assert.equal(c.sync_enabled, true, 'a reinstall must not switch sync off');
  assert.equal(c.updated_by, member, 'the admin who claimed the reinstall is recorded, not erased');
  assert.equal((await jobs(liveId)).length, 1, 'a live store that has been imported is not imported again');
  assert.equal((await q('select count(*)::int n from public.shopify_connections'))[0].n, 1);
});

await test('a store connected another way is never overwritten, and the claim stays usable', async () => {
  await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, sync_enabled)
    values ($1, 'legacy.myshopify.com', 'legacy-token', 'client_credentials', true)`, [coA]);
  await park('t3', 'legacy.myshopify.com');
  const r = await claim('t3', coA);
  assert.equal(r.outcome, 'connected_other_way');
  const c = await conn(coA, 'legacy.myshopify.com');
  assert.equal(c.access_token, 'legacy-token');
  assert.equal(c.auth_method, 'client_credentials');
  assert.equal((await claim('t3', coB)).outcome, 'connected', 'the same claim may still go to a workspace that can take it');
});

await test('a closed connection of another kind is reopened as the public app, its old secret removed, and imported again', async () => {
  const [{ id }] = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, is_active, sync_enabled, meta)
    values ($1, 'closed.myshopify.com', null, 'client_credentials', false, true,
      '{"history_backfill":{"status":"running","range_end":"2026-01-01"},"keep":1}') returning id`, [coA]);
  await q(`insert into public.shopify_client_credentials (connection_id, company_entity_id, client_id, client_secret)
    values ($1, $2, 'cid', 'SECRET')`, [id, coA]);
  await q("insert into public.sync_jobs (connection_id, job_type, status) values ($1, 'history_import', 'success')", [id]);
  await park('t4', 'closed.myshopify.com');
  assert.equal((await claim('t4', coA)).outcome, 'connected');
  const c = await conn(coA, 'closed.myshopify.com');
  assert.equal(c.id, id, 'the same row is reused');
  assert.equal(c.meta.history_backfill, undefined, 'an import cut short is planned again, up to today');
  assert.equal(c.meta.keep, 1);
  assert.equal(c.oauth_app, 'public');
  assert.equal(c.is_active, true);
  assert.equal(c.sync_enabled, true);
  const again = await jobs(id);
  assert.equal(again.length, 1);
  assert.equal((await q('select count(*)::int n from public.shopify_client_credentials where connection_id = $1', [id]))[0].n, 0);
});

await test('a live store that has only taken a stock snapshot still gets its first import', async () => {
  const [{ id }] = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, oauth_app, is_active, sync_enabled)
    values ($1, 'snap.myshopify.com', 'old', 'oauth', 'public', true, false) returning id`, [coA]);
  for (const type of ['test_connection', 'inventory_snapshot', 'live_day_refresh', 'catalog_sync']) {
    await q("insert into public.sync_jobs (connection_id, job_type, status) values ($1, $2, 'success')", [id, type]);
  }
  await park('t7', 'snap.myshopify.com');
  assert.equal((await claim('t7', coA)).outcome, 'refreshed');
  assert.equal((await conn(coA, 'snap.myshopify.com')).sync_enabled, true);
  const [job] = await jobs(id);
  assert.equal(job?.status, 'pending');

  // The import then ran out of attempts on a dead token. Connecting again is
  // what fixes the token, so the same job must be runnable again.
  await q('update public.integration_bootstrap_jobs set attempts = 5, deferrals = 1 where id = $1', [job.id]);
  await park('t8', 'snap.myshopify.com');
  assert.equal((await claim('t8', coA)).outcome, 'refreshed');
  const after = await jobs(id);
  assert.equal(after.length, 1, 'the open job is reused, never doubled');
  assert.equal(after[0].attempts, 5, 'attempts is the ownership check, so it never goes back');
  assert.equal(after[0].deferrals, 5, 'the failure budget is what starts again');

  // A running job's attempts are its worker's ownership check: untouched.
  await q("update public.integration_bootstrap_jobs set attempts = 2, status = 'running' where id = $1", [job.id]);
  await park('t9', 'snap.myshopify.com');
  await claim('t9', coA);
  assert.equal((await jobs(id))[0].attempts, 2);
});

await test('an expired worker cannot write over the run that follows a reconnect', async () => {
  const [{ id }] = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, oauth_app, is_active, sync_enabled)
    values ($1, 'fence.myshopify.com', 'old', 'oauth', 'public', true, false) returning id`, [coA]);
  await park('f1', 'fence.myshopify.com');
  await claim('f1', coA);
  const [job] = await jobs(id);
  const take = async () => (await q('select * from public.claim_integration_bootstrap_job($1)', [job.id]))[0];
  const write = (attempts) => q(`update public.integration_bootstrap_jobs set status = 'done'
    where id = $1 and attempts = $2 and status = 'running' and lease_until > now() returning id`, [job.id, attempts]);
  const a = await take();                              // worker A, then it stalls
  await q("update public.integration_bootstrap_jobs set lease_until = now() - interval '1 minute' where id = $1", [job.id]);
  await take();                                        // worker B, which fails and settles to pending
  await q("update public.integration_bootstrap_jobs set status = 'pending', lease_until = now() + interval '15 minutes' where id = $1", [job.id]);
  assert.equal(await take(), undefined, 'a failed run waits before its next try');
  await park('f2', 'fence.myshopify.com');
  await claim('f2', coA);                              // reconnect
  const c = await take();
  assert.ok(c.attempts > a.attempts, `the new run must hold a new number (${a.attempts} -> ${c.attempts})`);
  assert.equal((await write(a.attempts)).length, 0, 'worker A must not settle the new run');
  assert.equal((await write(c.attempts)).length, 1);
});

await test('a first import that failed is queued again; one that landed is not', async () => {
  const [{ id }] = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, oauth_app, is_active, sync_enabled)
    values ($1, 'failed.myshopify.com', 'old', 'oauth', 'public', true, true) returning id`, [coA]);
  await q("insert into public.sync_jobs (connection_id, job_type, status) values ($1, 'history_import', 'error'), ($1, 'catalog_sync', 'success')", [id]);
  await q("insert into public.integration_bootstrap_jobs (company_entity_id, integration, connection_id, status) values ($1, 'shopify', $2, 'error')", [coA, id]);
  await park('g1', 'failed.myshopify.com');
  await claim('g1', coA);
  assert.deepEqual((await jobs(id)).map((j) => j.status).sort(), ['error', 'pending']);
  await q("update public.integration_bootstrap_jobs set status = 'done' where connection_id = $1", [id]);
  await q("insert into public.sync_jobs (connection_id, job_type, status) values ($1, 'history_import', 'success')", [id]);
  await park('g2', 'failed.myshopify.com');
  await claim('g2', coA);
  assert.equal((await jobs(id)).length, 2);
});

await test('a queue that refuses the import does not cost the merchant the connection', async () => {
  await db.exec(`create function public.refuse_job() returns trigger language plpgsql as $$ begin raise exception 'queue is down'; end $$;
    create trigger refuse_job before insert on public.integration_bootstrap_jobs for each row execute function public.refuse_job();`);
  try {
    await park('q1', 'queue-down.myshopify.com');
    assert.equal((await claim('q1', coA)).outcome, 'connected');
    const row = await conn(coA, 'queue-down.myshopify.com');
    assert.equal(row.is_active, true);
    assert.equal(row.sync_enabled, false, 'sync is not left on with no import behind it');
    assert.equal((await jobs(row.id)).length, 0);
    assert.equal((await q("select count(*)::int n from public.shopify_pending_installs where shop_domain = 'queue-down.myshopify.com'"))[0].n, 0);
    // A store that was imported, uninstalled and installed again. The import
    // from before cannot stand in for the gap once the queue is back.
    await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, oauth_app, is_active, sync_enabled)
      values ($1, 'gap.myshopify.com', 'old', 'oauth', 'public', false, false)`, [coA]);
    await q(`insert into public.sync_jobs (connection_id, job_type, status, created_at)
      select id, 'history_import', 'success', now() - interval '9 days' from public.shopify_connections where shop_domain = 'gap.myshopify.com'`);
    await stamp((await conn(coA, 'gap.myshopify.com')).id);
    await park('q2', 'gap.myshopify.com');
    assert.equal((await claim('q2', coA)).outcome, 'connected');
    assert.equal((await jobs((await conn(coA, 'gap.myshopify.com')).id)).length, 0);
    assert.equal(await stamped((await conn(coA, 'gap.myshopify.com')).id), false, 'its webhooks are due although nothing was queued');
  } finally {
    await db.exec('drop trigger refuse_job on public.integration_bootstrap_jobs; drop function public.refuse_job();');
  }
  await park('q3', 'gap.myshopify.com');
  assert.equal((await claim('q3', coA)).outcome, 'refreshed');
  const gap = await conn(coA, 'gap.myshopify.com');
  assert.equal((await jobs(gap.id)).length, 1, 'the next connect imports the gap');
  assert.equal(gap.sync_enabled, true);
});

await test('a store already reconnected on an old webhook stamp is due again, no other is', async () => {
  assert.deepEqual(backfilled, { before: false, after: true, never: true });
});

await test('every reconnect registers the order webhooks again', async () => {
  const [{ id: other }] = await q("insert into public.shopify_connections (company_entity_id, shop_domain) values ($1, 'hooks-other.myshopify.com') returning id", [coA]);
  await stamp(other);
  // closed: SILO heard the uninstall. live: it did not, and the store was imported. paused: nothing is imported.
  for (const [shop, active, meta] of [['hooks-closed.myshopify.com', false, {}], ['hooks-live.myshopify.com', true, {}],
    ['hooks-paused.myshopify.com', true, { sync_paused_at: '2026-12-01T00:00:00Z' }]]) {
    const [{ id }] = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, oauth_app, is_active, sync_enabled, meta)
      values ($1, $2, 'old', 'oauth', 'public', $3, $3, $4) returning id`, [coA, shop, active, JSON.stringify(meta)]);
    await q("insert into public.sync_jobs (connection_id, job_type, status) values ($1, 'history_import', 'success')", [id]);
    // a worker's clock can run a little ahead of the database's
    await stamp(id, "now() + interval '5 seconds'");
    await park(`h-${shop}`, shop);
    await claim(`h-${shop}`, coA);
    assert.equal(await stamped(id), false, shop);
  }
  assert.equal(await stamped(other), true, 'another store keeps its stamp');
});

await test('renewing a token or re-testing a store is not a reconnect', async () => {
  const { id } = await conn(coA, 'hooks-live.myshopify.com');
  await stamp(id, 'clock_timestamp()');
  await q("update public.shopify_connections set access_token = 'renewed', refresh_token = 'r2' where id = $1", [id]);
  assert.equal(await stamped(id), true, 'token renewal');
  await q("update public.shopify_connections set scopes_checked_at = now() + interval '1 minute' where id = $1", [id]);
  assert.equal(await stamped(id), true, 're-test');
});

await test('a sync from before the reconnect cannot stamp after it', async () => {
  for (const shop of ['late-known.myshopify.com', 'late-first.myshopify.com']) {
    const [{ id }] = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, oauth_app, is_active)
      values ($1, $2, 'old', 'oauth', 'public', true) returning id`, [coA, shop]);
    if (shop.startsWith('late-known')) await stamp(id, "now() - interval '8 days'");
    const [{ at: began }] = await q('select clock_timestamp() at');
    await q("update public.shopify_connections set is_active = false where id = $1", [id]);
    await park(shop, shop);
    await claim(shop, coA);
    await stamp(id, `'${new Date(began).toISOString()}'`);
    assert.equal(await stamped(id), false, `${shop}: the old registration`);
    await stamp(id, 'clock_timestamp()');
    assert.equal(await stamped(id), true, `${shop}: the next sync's`);
  }
});

await test('a store a person paused stays paused through a reinstall', async () => {
  for (const [shop, active] of [['paused-live.myshopify.com', true], ['paused-closed.myshopify.com', false]]) {
    const [{ id }] = await q(`insert into public.shopify_connections (company_entity_id, shop_domain, access_token, auth_method, oauth_app, is_active, sync_enabled, meta)
      values ($1, $2, 'old', 'oauth', 'public', $3, false, '{"sync_paused_at":"2026-12-01T00:00:00Z"}') returning id`, [coA, shop, active]);
    await park(`p-${active}`, shop);
    await claim(`p-${active}`, coA);
    assert.equal((await conn(coA, shop)).sync_enabled, false, shop);
    assert.equal((await jobs(id)).length, 0, shop);
  }
});

await test("a new store's newest orders do not wait for the worker", async () => {
  await q('delete from public.shopify_live_refresh_days');
  await park('d1', 'first-days.myshopify.com');
  await claim('d1', coA);
  const order = [];
  for (let i = 0; i < 4; i += 1) {
    const [row] = await q(`select (day_date - current_date) as d from public.shopify_claim_live_refresh('t', 420, 1)`);
    if (row) order.push(row.d);
  }
  assert.deepEqual(order, [0, 1, -1], 'today first, then the days a shop elsewhere may call today');
});

await test('an expired claim is refused and the purge removes only expired rows', async () => {
  await park('t5', 'late.myshopify.com', { expired: true });
  await park('t6', 'live.myshopify.com');
  assert.equal((await claim('t5', coA)).outcome, 'expired');
  await q("insert into public.shopify_install_states (nonce, shop_domain, expires_at) values ('old', 'x.myshopify.com', now() - interval '1 minute')");
  const removed = (await q('select public.shopify_purge_expired_installs() n'))[0].n;
  assert.equal(removed, 2, 'one expired state + one expired pending install');
  assert.equal((await q("select count(*)::int n from public.shopify_pending_installs where shop_domain = 'live.myshopify.com'"))[0].n, 1);
});

await test("the migration's verify_v2_schema.sql check reads ok", async () => {
  const verify = await read('supabase/verify_v2_schema.sql');
  const start = verify.indexOf('-- ── Shopify-initiated install of the public app (20261007120000)');
  const end = verify.indexOf('as shopify_app_install;', start);
  assert.ok(start > 0 && end > start, 'verify block not found');
  const [row] = await q(verify.slice(start, end + 'as shopify_app_install'.length));
  assert.equal(row.shopify_app_install, 'ok');
});

await test("the new migration's verify fragment reads ok", async () => {
  assert.equal((await q(await read('supabase/verify_v2_schema.d/shopify_reconnect_registers_webhooks.sql')))[0].result, 'ok applied');
  const [row] = await q(await read('supabase/verify_v2_schema.d/shopify_connect_starts_import.sql'));
  assert.equal(row.result, 'ok applied');
});

console.log(`\n${passed} passed`);
