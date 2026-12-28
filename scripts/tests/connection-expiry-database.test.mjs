// 20261214220000_connection_expiry_flags.sql against real PostgreSQL (PGlite),
// read from disk. Proves:
//   - it applies twice
//   - reconnect_at is the REFRESH token's date where a table carries one, the
//     access token's date only where there is no refresh token, and nothing at
//     all for a refreshable token (the hour-long access token is not a flag)
//   - days_left rounds the way the two-step countdown rounds, and never goes
//     negative; state is ok / due / expired
//   - the workspace view answers for the ACTIVE workspace only
//   - the cross-tenant view answers a platform admin and nobody else
//   - no token VALUE is selectable through either view
//   - the watch bells every admin of that workspace and no member, once per
//     connection per threshold -- a second run the same day adds nothing
//   - a second crossing (30 -> 14) does bell again, and so does a RENEWED grant
//     on the same connection row -- the key carries the end date
//   - the verify fragment reads MISSING / ok / CRITICAL correctly
//
//   - 20261228073000: a Shopify login that renews itself is not flagged by either
//     view or the watch, one that has stopped renewing is, and the false bells
//     already sent are resolved without touching a genuine one
//
// Stand-ins: auth.uid(), active_company_id(), is_platform_admin(), silo_notify
// with its real dedup index, and silo_cron_define. The real connection tables
// are stood in with the columns these views read.
//
// Mutations: CONN_EXPIRY_MUTATION=access-token-flags | no-company-filter
//   | platform-open | no-threshold-key | member-bells | negative-days
//   | no-grant-generation | renewing-flagged | no-stuck-warning | sync-off-flagged
//   | no-credentials-check | resolves-all | key-kept
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.CONN_EXPIRY_MUTATION || '';
const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
}

const migration = (name) => readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
// The later file replaces both views and the watch, so each mutation is made to
// BOTH: cut from the first alone, the second would put the guard straight back.
const SPLIT = '\n-- ==== 20261228073000 ====\n';
let sql = await migration('20261214220000_connection_expiry_flags.sql') + SPLIT
  + await migration('20261228073000_self_renewing_shopify_not_a_reconnect.sql');
const original = sql;

// Each mutation removes exactly one guard the suite must then fail on.
if (MUT === 'access-token-flags') {
  sql = sql.replace(/case when c\.refresh_token is null then c\.token_expires_at end/g, 'c.token_expires_at');
  sql = sql.replace(/and c\.refresh_token is null and c\.token_expires_at is not null/g, 'and c.token_expires_at is not null');
}
if (MUT === 'no-company-filter') {
  sql = sql.replace(' where r.company_entity_id = public.active_company_id();', ';')
    .replace('where r.company_entity_id = public.active_company_id()\n   and', 'where');
}
if (MUT === 'platform-open') {
  sql = sql.replace(' where public.is_platform_admin();', ';')
    .replace('where public.is_platform_admin()\n   and', 'where');
}
if (MUT === 'no-threshold-key') {
  sql = sql.replaceAll("             || ':' || v_mark::text", '');
}
if (MUT === 'no-grant-generation') {
  sql = sql.replaceAll("             || ':' || (r_con.reconnect_at at time zone 'UTC')::date::text\n", '');
}
if (MUT === 'member-bells') {
  sql = sql.replaceAll("         and em.role in ('owner_admin', 'admin')\n", '');
}
if (MUT === 'negative-days') {
  sql = sql.replace(/greatest\(0, ceil\(extract\(epoch from \(r\.reconnect_at - now\(\)\)\) \/ 86400\.0\)\)::integer/g,
    'ceil(extract(epoch from (r.reconnect_at - now())) / 86400.0)::integer');
}

if (MUT === 'renewing-flagged') {
  sql = sql.replaceAll("when c.auth_method = 'client_credentials'", 'when false');
}
if (MUT === 'no-stuck-warning') {
  sql = sql.replaceAll("then case when c.sync_enabled and", 'then case when false and');
}
if (MUT === 'sync-off-flagged') {
  sql = sql.replaceAll('then case when c.sync_enabled and', 'then case when');
}
if (MUT === 'no-credentials-check') {
  sql = sql.replace(/\n\s+and exists \(select 1 from public\.shopify_client_credentials k where k\.connection_id = c\.id\)(?=\n\s+then)/g, '');
}
if (MUT === 'resolves-all') {
  sql = sql.replace("   and c.auth_method = 'client_credentials'\n", '')
    .replace(/   and exists \(select 1 from public\.shopify_client_credentials k where k\.connection_id = c\.id\)\n   and not \(.*\);/, ';');
}
if (MUT === 'key-kept') {
  sql = sql.replace("resolved_at = now(),\n       event_key = n.event_key || ':resolved:' || n.id::text", 'resolved_at = now()');
}
assert.ok(!MUT || sql !== original, `mutation ${MUT} changed nothing`);
const [firstSql, renewSql] = sql.split(SPLIT);

const verifyFragment = await readFile(new URL('../../supabase/verify_v2_schema.d/connection_expiry_flags.sql', import.meta.url), 'utf8');
const verify = async () => (await q(verifyFragment))[0].result;
const renewVerify = await readFile(new URL('../../supabase/verify_v2_schema.d/self_renewing_shopify_not_a_reconnect.sql', import.meta.url), 'utf8');

const CO_A = '10000000-0000-0000-0000-00000000000a';
const CO_B = '10000000-0000-0000-0000-00000000000b';
const ADMIN_A = '00000000-0000-0000-0000-0000000000a1';
const OWNER_A = '00000000-0000-0000-0000-0000000000a2';
const MEMBER_A = '00000000-0000-0000-0000-0000000000a3';
const ADMIN_B = '00000000-0000-0000-0000-0000000000b1';
const SUPER = '00000000-0000-0000-0000-0000000000f1';

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated, service_role;

  create table public.entities (id uuid primary key, title text);
  create table public.profiles (id uuid primary key, active_company_id uuid);
  create table public.entity_memberships (id uuid primary key default gen_random_uuid(),
    entity_id uuid not null, user_id uuid not null, role text not null default 'member');
  create table public.platform_admins (user_id uuid primary key);
  insert into public.entities values ('${CO_A}', 'Co A'), ('${CO_B}', 'Co B');
  insert into public.profiles values ('${ADMIN_A}', '${CO_A}'), ('${OWNER_A}', '${CO_A}'),
    ('${MEMBER_A}', '${CO_A}'), ('${ADMIN_B}', '${CO_B}'), ('${SUPER}', '${CO_A}');
  insert into public.entity_memberships (entity_id, user_id, role) values
    ('${CO_A}', '${ADMIN_A}', 'admin'), ('${CO_A}', '${OWNER_A}', 'owner_admin'),
    ('${CO_A}', '${MEMBER_A}', 'member'), ('${CO_B}', '${ADMIN_B}', 'admin');
  insert into public.platform_admins values ('${SUPER}');

  create function public.active_company_id() returns uuid language sql stable as $$
    select active_company_id from public.profiles where id = auth.uid() $$;
  create function public.is_platform_admin() returns boolean language sql stable as $$
    select exists (select 1 from public.platform_admins where user_id = auth.uid()) $$;

  -- The bell, with the real dedup index of 20261201230000.
  create table public.silo_notifications (
    id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null, kind text not null, source_table text, source_id uuid,
    title text not null, url text, severity text not null default 'info',
    target_user_id uuid, department text, actor_user_id uuid, event_key text, resolved_at timestamptz,
    created_at timestamptz not null default now());
  create unique index silo_notifications_event_uq on public.silo_notifications
    (company_entity_id, kind, coalesce(source_id, '00000000-0000-0000-0000-000000000000'::uuid),
     coalesce(target_user_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(event_key, ''));
  create function public.silo_notify(p_company uuid, p_kind text, p_title text, p_url text default null,
    p_source_table text default null, p_source_id uuid default null, p_target_user uuid default null,
    p_severity text default 'info', p_actor uuid default null, p_event_key text default null)
  returns uuid language plpgsql security definer set search_path = public, pg_temp as $fn$
  declare v_id uuid;
  begin
    insert into public.silo_notifications (company_entity_id, kind, title, url, source_table,
      source_id, target_user_id, severity, actor_user_id, event_key)
    values (p_company, p_kind, p_title, p_url, p_source_table, p_source_id, p_target_user,
      p_severity, p_actor, nullif(btrim(coalesce(p_event_key, '')), ''))
    on conflict do nothing returning id into v_id;
    return v_id;
  end $fn$;

  -- The cron manifest and the helper the migration calls.
  create table public.silo_cron_jobs (job_key text primary key, purpose text, schedule text,
    overdue_minutes integer, is_active boolean not null default true,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  create function public.silo_cron_define(p_job_key text, p_purpose text, p_schedule text,
    p_command text, p_overdue_minutes integer) returns void language plpgsql as $fn$
  begin
    insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes)
    values (p_job_key, p_purpose, p_schedule, p_overdue_minutes)
    on conflict (job_key) do update set schedule = excluded.schedule,
      overdue_minutes = excluded.overdue_minutes, updated_at = now();
  end $fn$;

  -- The connection tables, with the columns these views read.
  create table public.quickbooks_connections (id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null, realm_id text, is_active boolean default true,
    access_token text, refresh_token text, token_expires_at timestamptz,
    refresh_token_expires_at timestamptz);
  create table public.shopify_connections (id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null, shop_domain text, is_active boolean default true,
    sync_enabled boolean not null default false, auth_method text,
    access_token text, refresh_token text, token_expires_at timestamptz,
    refresh_token_expires_at timestamptz);
  create table public.shopify_client_credentials (connection_id uuid primary key,
    company_entity_id uuid not null, client_id text not null, client_secret text not null);
  create table public.ad_platform_connections (id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null, platform text not null, is_active boolean default true,
    access_token text, refresh_token text, token_expires_at timestamptz);
  create table public.klaviyo_connections (id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null, is_active boolean default true,
    access_token text, refresh_token text, token_expires_at timestamptz);
`);

const as = (user) => `set local request.jwt.claim.sub = '${user}';`;
const rowsAs = async (user, query) => {
  await db.exec('begin;');
  await db.exec(as(user));
  const rows = await q(query);
  await db.exec('commit;');
  return rows;
};

await test('the verify fragment reads MISSING before the migration', async () => {
  assert.match(await verify(), /not applied/);
});

await db.exec(firstSql);
await db.exec(firstSql);   // idempotent: applying twice must be a no-op

// The four live stores' shape, belled by the first rule as production was.
const RENEWS = '20000000-0000-0000-0000-000000000001';
const LAPSED = '20000000-0000-0000-0000-000000000003';
const DYING = '20000000-0000-0000-0000-000000000002';
await db.exec(`
  insert into public.shopify_connections (id, company_entity_id, shop_domain, sync_enabled, auth_method, access_token, token_expires_at)
  values ('${RENEWS}', '${CO_B}', 'renews.myshopify.com', true, 'client_credentials', 'SECRETCC', now() + interval '9 hours'),
         ('${LAPSED}', '${CO_B}', 'lapsed.myshopify.com', true, 'client_credentials', 'SECRETCC', now() - interval '1 day'),
         ('${DYING}', '${CO_B}', 'dying.myshopify.com', true, 'oauth', 'SECRETOLD', now() + interval '9 hours');
  insert into public.shopify_client_credentials values ('${RENEWS}', '${CO_B}', 'cid', 'SECRETCS'),
    ('${LAPSED}', '${CO_B}', 'cid', 'SECRETCS');
  select public.silo_connection_expiry_watch();`);
const open = async (id) => (await q(`select count(*)::int n from public.silo_notifications
  where source_id = '${id}' and resolved_at is null`))[0].n;

await test('before 20261228073000 the renewing store is belled, and verify says it is owed', async () => {
  assert.equal(await open(RENEWS), 1);
  assert.match((await q(renewVerify))[0].result, /MISSING/);
});

await db.exec(renewSql);
await db.exec(renewSql);

await test('it applies twice, and verify then reads ok', async () => {
  assert.equal(await verify(), 'ok applied');
  assert.equal((await q(renewVerify))[0].result, 'ok applied');
});

await test('the false bell is resolved and the genuine one is not', async () => {
  assert.equal(await open(RENEWS), 0);
  assert.equal(await open(DYING), 1);
});

await test('a lapse already belled as expired is warned about again once it is really stuck', async () => {
  // Same token, same end date, same threshold: the same event key. Time passing
  // is modelled by moving the date AND the date inside the stored key together,
  // so the resolved row is the one the old rule really left behind.
  const day = async () => (await q(`select (token_expires_at at time zone 'UTC')::date::text d
    from public.shopify_connections where id = '${LAPSED}'`))[0].d;
  assert.equal(await open(LAPSED), 0, 'resolved inside the grace period');
  const was = await day();
  await db.exec(`update public.shopify_connections set token_expires_at = token_expires_at - interval '3 days' where id = '${LAPSED}'`);
  const now = await day();
  await db.exec(`update public.silo_notifications set event_key = replace(event_key, '${was}', '${now}') where source_id = '${LAPSED}'`);
  await q('select public.silo_connection_expiry_watch()');
  assert.equal(await open(LAPSED), 1, 'one new bell, not swallowed by the resolved one');
  await q('select public.silo_connection_expiry_watch()');
  assert.equal(await open(LAPSED), 1, 'and only one');
  assert.equal((await q(`select count(*)::int n from public.silo_notifications where source_id = '${LAPSED}'`))[0].n, 2,
    'the resolved row is kept');
});

// What each of the three readers says about one store: they must agree.
const flagged = async (id) => {
  await db.exec(`delete from public.silo_notifications where source_id = '${id}';
                 select public.silo_connection_expiry_watch();`);
  const mine = await rowsAs(ADMIN_B, `select state from public.silo_connection_expiry_v where connection_id = '${id}'`);
  const all = await rowsAs(SUPER, `select state from public.silo_connection_expiry_all_v where connection_id = '${id}'`);
  return [mine[0]?.state ?? null, all[0]?.state ?? null, await open(id)];
};
const setToken = (id, when, extra = '') => db.exec(
  `update public.shopify_connections set token_expires_at = now() + interval '${when}' ${extra} where id = '${id}'`);

await test('a store that renews itself is never flagged, nor by a lapse of a day or two', async () => {
  for (const when of ['9 hours', '-1 hour', '-2 days']) {
    await setToken(RENEWS, when);
    assert.deepEqual(await flagged(RENEWS), [null, null, 0], when);
  }
});

await test('one that has stopped renewing is flagged everywhere', async () => {
  await setToken(RENEWS, '-4 days');
  assert.deepEqual(await flagged(RENEWS), ['expired', 'expired', 1]);
  await db.exec(renewSql);
  assert.equal(await open(RENEWS), 1, 'and re-running the migration does not clear that bell');
});

await test('but not when its sync is switched off, because then nobody renews it', async () => {
  await setToken(RENEWS, '-4 days', ', sync_enabled = false');
  assert.deepEqual(await flagged(RENEWS), [null, null, 0]);
});

await test('without stored credentials it cannot renew, so its own date counts', async () => {
  await setToken(RENEWS, '9 hours', ', sync_enabled = true');
  await db.exec(`delete from public.shopify_client_credentials;`);
  assert.deepEqual(await flagged(RENEWS), ['due', 'due', 1]);
});

await db.exec(`delete from public.shopify_connections; delete from public.silo_notifications;`);

// ---------------------------------------------------------------------------
// The fixtures. Every date is relative to now so the suite never goes stale.
await db.exec(`
  -- QuickBooks: the refresh token dies in 20 days; its access token in an hour.
  insert into public.quickbooks_connections
    (company_entity_id, realm_id, access_token, refresh_token, token_expires_at, refresh_token_expires_at)
  values ('${CO_A}', '91-QBO', 'SECRETQBO', 'SECRETQBOREFRESH', now() + interval '1 hour', now() + interval '20 days');
  -- Shopify: refreshable, and its refresh token is far out. Not a flag today.
  insert into public.shopify_connections
    (company_entity_id, shop_domain, access_token, refresh_token, token_expires_at, refresh_token_expires_at)
  values ('${CO_A}', 'a.myshopify.com', 'SECRETSHOP', 'SECRETSHOPREFRESH', now() + interval '1 hour', now() + interval '90 days');
  -- An ad platform with NO refresh token: its access token IS the grant.
  insert into public.ad_platform_connections
    (company_entity_id, platform, access_token, refresh_token, token_expires_at)
  values ('${CO_A}', 'meta_ads', 'SECRETMETA', null, now() + interval '2 days');
  -- The same platform, refreshable: never a flag.
  insert into public.ad_platform_connections
    (company_entity_id, platform, access_token, refresh_token, token_expires_at)
  values ('${CO_A}', 'google_ads', 'SECRETGOOG', 'SECRETGOOGREFRESH', now() + interval '55 minutes');
  -- Already dead, and a different workspace's problem.
  insert into public.klaviyo_connections
    (company_entity_id, access_token, refresh_token, token_expires_at)
  values ('${CO_B}', 'SECRETKLAV', null, now() - interval '3 days');
  -- Closed connections are nobody's flag.
  insert into public.quickbooks_connections
    (company_entity_id, realm_id, is_active, refresh_token_expires_at)
  values ('${CO_A}', '91-CLOSED', false, now() + interval '5 days');
`);

await test('the flag follows the REFRESH token, never the hour-long access token', async () => {
  const rows = await rowsAs(ADMIN_A,
    `select provider, days_left, state from public.silo_connection_expiry_v order by reconnect_at`);
  assert.deepEqual(rows.map((r) => r.provider), ['meta_ads', 'quickbooks', 'shopify'],
    'the refreshable ad platform and the closed connection are absent entirely; the three grants '
    + 'that end on a date a person must act on are carried, flagged or not');
  assert.deepEqual(rows.map((r) => r.state), ['due', 'due', 'ok'],
    'only the two inside thirty days are flagged; the 90-day one is carried as ok');
  assert.equal(rows[0].days_left, 2, 'the ad platform with no refresh token dies with its access token');
  assert.equal(rows[1].days_left, 20);
  assert.equal(rows[2].days_left, 90, 'Shopify is read from its refresh token, not its hour-long access token');
});

await test('days_left matches the two-step countdown, and a past date reads 0', async () => {
  await db.exec(`update public.quickbooks_connections set refresh_token_expires_at = now() + interval '47 hours'
                  where realm_id = '91-QBO';`);
  let rows = await rowsAs(ADMIN_A,
    `select days_left from public.silo_connection_expiry_v where provider = 'quickbooks'`);
  assert.equal(rows[0].days_left, 2, '47 hours reads as 2, the same as the two-step countdown');

  await db.exec(`update public.quickbooks_connections set refresh_token_expires_at = now() - interval '2 days'
                  where realm_id = '91-QBO';`);
  rows = await rowsAs(ADMIN_A,
    `select days_left, state from public.silo_connection_expiry_v where provider = 'quickbooks'`);
  assert.equal(rows[0].days_left, 0, 'a date already past is 0 days left');
  assert.equal(rows[0].state, 'expired');

  await db.exec(`update public.quickbooks_connections set refresh_token_expires_at = now() + interval '20 days'
                  where realm_id = '91-QBO';`);
});

await test('a far-off grant is carried as ok, so a page can show the date without a flag', async () => {
  await db.exec(`update public.shopify_connections set refresh_token_expires_at = now() + interval '200 days';`);
  const rows = await rowsAs(ADMIN_A,
    `select state, days_left from public.silo_connection_expiry_v where provider = 'shopify'`);
  assert.equal(rows[0].state, 'ok');
  assert.equal(rows[0].days_left, 200);
  await db.exec(`update public.shopify_connections set refresh_token_expires_at = now() + interval '90 days';`);
});

await test('the workspace view answers for the ACTIVE workspace only', async () => {
  const mine = await rowsAs(ADMIN_A, 'select company_entity_id from public.silo_connection_expiry_v');
  assert.ok(mine.length > 0);
  assert.deepEqual([...new Set(mine.map((r) => r.company_entity_id))], [CO_A]);
  const theirs = await rowsAs(ADMIN_B, 'select provider from public.silo_connection_expiry_v');
  assert.deepEqual(theirs.map((r) => r.provider), ['klaviyo'],
    "another workspace sees its own dead grant and none of A's");
});

await test('the cross-tenant list answers a platform admin and nobody else', async () => {
  const sup = await rowsAs(SUPER, 'select company_title, provider from public.silo_connection_expiry_all_v');
  assert.equal(new Set(sup.map((r) => r.company_title)).size, 2, 'a platform admin sees both workspaces');
  const adm = await rowsAs(ADMIN_A, 'select 1 from public.silo_connection_expiry_all_v');
  assert.deepEqual(adm, [], 'a workspace admin, however senior, sees nothing here');
});

await test('no token value can be read through either view', async () => {
  const defs = await q(`select pg_get_viewdef(c.oid) d from pg_class c join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'public' and c.relname in ('silo_connection_expiry_v','silo_connection_expiry_all_v')`);
  for (const { d } of defs) {
    assert.ok(!/SECRET/.test(d));
    assert.ok(!/\baccess_token\b/.test(d), 'no access token is selected');
    assert.ok(!/refresh_token(?!_expires_at)(?!\s+IS\s+NULL)/i.test(d.replace(/refresh_token IS NULL/gi, 'RT_NULL')),
      'a refresh token is read only as "is it there"');
  }
  const rows = await rowsAs(ADMIN_A, 'select * from public.silo_connection_expiry_v limit 1');
  assert.deepEqual(Object.keys(rows[0]).filter((k) => /token/.test(k)), []);
});

await test('the watch bells every ADMIN of that workspace, and no member', async () => {
  const out = await q('select public.silo_connection_expiry_watch() as r');
  assert.equal(out[0].r.expiring, 3, 'two of A\'s and one of B\'s are inside thirty days');
  const bells = await q(`select target_user_id, title, event_key, severity from public.silo_notifications
                          order by event_key, target_user_id`);
  const targets = new Set(bells.map((b) => b.target_user_id));
  assert.ok(targets.has(ADMIN_A) && targets.has(OWNER_A) && targets.has(ADMIN_B));
  assert.ok(!targets.has(MEMBER_A), 'a member is not asked to reconnect the workspace');
  assert.ok(bells.some((b) => /within 3 days/.test(b.title) && b.severity === 'warn'),
    'the two-day-old meta grant bells at the 3-day mark, as a warning');
  assert.ok(bells.some((b) => /QuickBooks/.test(b.title) && /91-QBO/.test(b.title)),
    'the bell names the account, so an admin with two of them knows which');
  assert.ok(bells.some((b) => /needs you to sign in again$/.test(b.title)),
    "B's dead grant reads as needing a person now, with no countdown");
});

await test('a second run the same day adds nothing', async () => {
  const before = (await q('select count(*)::int n from public.silo_notifications'))[0].n;
  await q('select public.silo_connection_expiry_watch()');
  assert.equal((await q('select count(*)::int n from public.silo_notifications'))[0].n, before);
});

await test('but the NEXT threshold does bell again', async () => {
  await db.exec(`update public.quickbooks_connections set refresh_token_expires_at = now() + interval '10 days'
                  where realm_id = '91-QBO';`);
  await q('select public.silo_connection_expiry_watch()');
  const keys = await q(`select event_key from public.silo_notifications
                         where title like 'QuickBooks%' and target_user_id = '${ADMIN_A}' order by event_key`);
  assert.deepEqual(keys.map((k) => k.event_key.split(':').pop()).sort(), ['14', '30'],
    'thirty days told once, fourteen told once, and nothing in between');
});

await test('a RENEWED grant is warned again, on the same connection row', async () => {
  // The first grant has already bustled through its thresholds above. A
  // reconnect updates the SAME row with a new expiry -- which is what Meta,
  // QuickBooks and Shopify reconnects all do.
  const before = (await q(`select count(*)::int n from public.silo_notifications
                            where title like 'QuickBooks%' and target_user_id = '${ADMIN_A}'`))[0].n;
  await db.exec(`update public.quickbooks_connections
                    set refresh_token_expires_at = now() + interval '29 days'
                  where realm_id = '91-QBO';`);
  await q('select public.silo_connection_expiry_watch()');
  const after = await q(`select event_key from public.silo_notifications
                          where title like 'QuickBooks%' and target_user_id = '${ADMIN_A}'
                          order by event_key`);
  assert.ok(after.length > before,
    'the new grant gets its own 30-day warning, not the old grant\'s silence');
  const gen = new Date(Date.now() + 29 * 86400000).toISOString().slice(0, 10);
  assert.ok(after.some((r) => r.event_key.split(':')[2] === gen),
    'the key carries the end date, so this grant has keys of its own');
  assert.ok(new Set(after.map((r) => r.event_key.split(':')[2])).size > 1,
    'and never shares them with the grant it replaced');

  // And the new grant still bells only once per threshold.
  const n1 = (await q('select count(*)::int n from public.silo_notifications'))[0].n;
  await q('select public.silo_connection_expiry_watch()');
  assert.equal((await q('select count(*)::int n from public.silo_notifications'))[0].n, n1,
    'a rerun inside the same threshold of the same grant adds nothing');
});

await test('anon can neither run the watch nor read either view', async () => {
  assert.equal((await q(`select has_function_privilege('anon', 'public.silo_connection_expiry_watch()', 'execute') p`))[0].p, false);
  for (const v of ['silo_connection_expiry_v', 'silo_connection_expiry_all_v']) {
    assert.equal((await q(`select has_table_privilege('anon', 'public.${v}', 'select') p`))[0].p, false, v);
  }
});

await test('the cron job is defined, with a window wider than a day', async () => {
  const row = (await q(`select schedule, overdue_minutes, is_active from public.silo_cron_jobs
                         where job_key = 'connection_expiry_watch'`))[0];
  assert.equal(row.is_active, true);
  assert.ok(row.overdue_minutes > 1440,
    'a daily job needs a window wider than its own widest gap, or it bells about itself');
});

await test('verify reads CRITICAL when a boundary is switched off', async () => {
  // A create-or-replace cannot change a view's columns, so the only way to
  // model the gate being dropped is to drop and rebuild it -- which is exactly
  // what a careless migration would do.
  await db.exec(`drop view public.silo_connection_expiry_all_v;
                 create view public.silo_connection_expiry_all_v
                   with (security_invoker = false) as select 1 as connection_id;`);
  assert.match(await verify(), /CRITICAL: silo_connection_expiry_all_v/);
});

await db.close();
console.log(`# pass ${passed}`);
