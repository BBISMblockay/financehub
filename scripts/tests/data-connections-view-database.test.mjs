/* data_connections_v (20261222190000): Ask SILO's one read of whether each
 * data source is connected. The connection tables stay out of the catalog
 * (tokens, secrets), so the view must:
 *   1. be security_invoker, so each source's own policy is the boundary;
 *   2. select no token, secret or credential column (a column grant that
 *      withholds access_token would otherwise fail the whole view for users);
 *   3. be in the catalog, unhidden;
 *   4. call a disconnected bank, a failing test, missing permissions and an
 *      expired sign-in what they are, never "connected".
 * Applied twice, as the post-merge rebuild re-runs it. Each guard has a
 * mutation below.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MIGRATION = '20261222190000_data_connections_view.sql';
const MUTATIONS = ['', 'definer', 'leaktoken', 'nocatalog', 'disconnectedok', 'scopesok', 'expiredok', 'partialok'];
const MUT = process.env.DATA_CONNECTIONS_MUTATION || '';
assert.ok(MUTATIONS.includes(MUT), `Unknown mutation ${MUT}`);

let sql = await readFile(new URL(`../../supabase/migrations/${MIGRATION}`, import.meta.url), 'utf8');
const swap = (from, to) => { assert.ok(sql.includes(from), `mutation ${MUT} pattern is stale`); sql = sql.replace(from, to); };
if (MUT === 'definer') swap('with (security_invoker = true)', 'with (security_invoker = false)');
if (MUT === 'leaktoken') swap('       s.last_tested_at as last_checked_at\nfrom', '       s.last_tested_at as last_checked_at, s.access_token\nfrom');
if (MUT === 'nocatalog') swap("  if to_regclass('public.silo_chat_schema_catalog') is null then\n    return;", '  if true then\n    return;');
if (MUT === 'disconnectedok') swap("case when p.status = 'disconnected' then 'disconnected'", "case when false then 'disconnected'");
if (MUT === 'scopesok') swap("            when jsonb_typeof(s.scopes_missing) = 'array' and jsonb_array_length(s.scopes_missing) > 0 then 'needs attention'\n", '');
if (MUT === 'partialok') swap("in ('error', 'unsupported', 'partial')", "in ('error', 'unsupported')");
if (MUT === 'expiredok') swap("            when q.refresh_token_expires_at < now() then 'needs attention'\n", '');

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const ADM = 'aaaaaaaa-0000-4000-8000-000000000001'; // admin + finance, company A
const MEM = 'aaaaaaaa-0000-4000-8000-000000000002'; // plain member, company A

const as = async (uid) => {
  await db.exec('reset role;');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid || '']);
  await db.exec(uid ? 'set role authenticated;' : 'set role anon;');
};
const all = async (q, p = []) => (await db.query(q, p)).rows;
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await db.exec(`
create role anon; create role authenticated;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table public.profiles (id uuid primary key, active_company_id uuid, admin boolean);
insert into public.profiles values ('${ADM}', '${A}', true), ('${MEM}', '${A}', false);
create function public.active_company_id() returns uuid language sql stable security definer set search_path = '' as $$ select p.active_company_id from public.profiles p where p.id = auth.uid() $$;
create function public.is_admin_user() returns boolean language sql stable security definer set search_path = '' as $$ select coalesce((select p.admin from public.profiles p where p.id = auth.uid()), false) $$;
create function public.can_manage_journal_entries() returns boolean language sql stable security definer set search_path = '' as $$ select coalesce((select p.admin from public.profiles p where p.id = auth.uid()), false) $$;
create function public.is_exec_or_owner() returns boolean language sql stable as $$ select false $$;
grant execute on function auth.uid(), public.active_company_id(), public.is_admin_user(), public.can_manage_journal_entries(), public.is_exec_or_owner() to authenticated, anon;

create table public.shopify_connections (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, shop_domain text, shop_name text, display_name text,
  is_active boolean, sync_enabled boolean, last_test_success boolean, last_test_error text, last_tested_at timestamptz, scopes_missing jsonb, access_token text);
alter table public.shopify_connections enable row level security;
create policy s_sel on public.shopify_connections for select to authenticated using (company_entity_id = public.active_company_id());
grant select (id, company_entity_id, shop_domain, shop_name, display_name, is_active, sync_enabled, last_test_success, last_test_error, last_tested_at, scopes_missing) on public.shopify_connections to authenticated;

create table public.ad_platform_connections (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, platform text, display_name text,
  is_active boolean, sync_enabled boolean, last_test_success boolean, last_test_status text, last_test_error text, last_tested_at timestamptz, access_token text, refresh_token text);
alter table public.ad_platform_connections enable row level security;
create policy a_sel on public.ad_platform_connections for select to authenticated using (company_entity_id = public.active_company_id() and public.is_admin_user());
grant select (id, company_entity_id, platform, display_name, is_active, sync_enabled, last_test_success, last_test_status, last_test_error, last_tested_at) on public.ad_platform_connections to authenticated;

create table public.quickbooks_connections (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, company_name text, is_active boolean,
  last_test_success boolean, last_test_error text, last_tested_at timestamptz, accounts_synced_at timestamptz, refresh_token_expires_at timestamptz, access_token text, refresh_token text);
alter table public.quickbooks_connections enable row level security;
create policy q_sel on public.quickbooks_connections for select to authenticated using (company_entity_id = public.active_company_id() and public.is_admin_user());
grant select (id, company_entity_id, company_name, is_active, last_test_success, last_test_error, last_tested_at, accounts_synced_at, refresh_token_expires_at) on public.quickbooks_connections to authenticated;

create table public.plaid_connections (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, item_id text, institution_name text, status text, last_error_code text, updated_at timestamptz default now());
alter table public.plaid_connections enable row level security;
create policy p_sel on public.plaid_connections for select to authenticated using (company_entity_id = public.active_company_id() and (public.can_manage_journal_entries() or public.is_exec_or_owner()));
grant select on public.plaid_connections to authenticated;

create table public.redo_connections (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, display_name text, is_active boolean, api_secret text, webhook_secret text, last_event_at timestamptz);
alter table public.redo_connections enable row level security;
create policy r_sel on public.redo_connections for select to authenticated using (company_entity_id = public.active_company_id() and public.is_admin_user());
grant select on public.redo_connections to authenticated;

create table public.windsor_linked_accounts (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, ds_id text, account_id text, account_name text,
  sync_enabled boolean, last_sync_status text, last_sync_error text, last_synced_at timestamptz);
alter table public.windsor_linked_accounts enable row level security;
create policy w_sel on public.windsor_linked_accounts for select to authenticated using (company_entity_id = public.active_company_id() and public.is_admin_user());
grant select on public.windsor_linked_accounts to authenticated;

create table public.silo_chat_schema_catalog (relname text primary key, relkind text, columns jsonb, description text, keywords text[], is_hidden boolean default false, updated_at timestamptz);

insert into public.shopify_connections (company_entity_id, shop_domain, shop_name, is_active, sync_enabled, last_test_success, scopes_missing, access_token) values
  ('${A}', 'a.myshopify.com', 'Store A', true, true, true, '[]', 'shpat_secret'),
  ('${A}', 'a2.myshopify.com', 'Store A2', true, true, true, '["read_orders"]', 'shpat_secret2'),
  ('${B}', 'b.myshopify.com', 'Store B', true, true, true, '[]', 'shpat_b');
insert into public.ad_platform_connections (company_entity_id, platform, display_name, is_active, sync_enabled, last_test_success, last_test_status, last_test_error, access_token) values
  ('${A}', 'meta_ads', 'Meta A', true, true, false, 'error', 'token expired', 'EAAB');
insert into public.quickbooks_connections (company_entity_id, company_name, is_active, last_test_success, refresh_token_expires_at, access_token) values
  ('${A}', 'Books A', true, true, now() - interval '1 day', 'qb');
insert into public.plaid_connections (company_entity_id, item_id, institution_name, status) values ('${A}', 'item-a', 'Bank A', 'disconnected');
insert into public.redo_connections (company_entity_id, display_name, is_active, api_secret) values ('${A}', 'Redo A', true, 'redo_secret');
insert into public.windsor_linked_accounts (company_entity_id, ds_id, account_id, account_name, sync_enabled, last_sync_status) values ('${A}', 'google_ads', 'g1', 'Google A', true, 'partial'), ('${A}', 'tiktok', 't1', 'TikTok A', true, null);
`);

for (let i = 0; i < 2; i++) await db.exec(sql);

const rowsFor = async (uid) => { await as(uid); const r = await all('select * from public.data_connections_v order by source, account_name'); await as(null); await db.exec('reset role;'); return r; };

await test('the view is security_invoker: no other company, and each source keeps its own access', async () => {
  const adm = await rowsFor(ADM);
  assert.ok(adm.length === 8 && adm.every((r) => r.company_entity_id === A), `admin rows: ${JSON.stringify(adm.map((r) => [r.source, r.company_entity_id]))}`);
  const mem = await rowsFor(MEM);
  assert.deepEqual(mem.map((r) => r.source), ['shopify', 'shopify'], `member sees only Shopify: ${mem.map((r) => r.source)}`);
});

await test('no token, secret or credential leaves the view, and column grants do not break it', async () => {
  const cols = (await all("select column_name from information_schema.columns where table_name = 'data_connections_v'")).map((r) => r.column_name);
  assert.ok(!cols.some((c) => /token|secret|credential|item_id/.test(c)), `leaked: ${cols}`);
  const text = JSON.stringify(await rowsFor(ADM));
  assert.ok(!/shpat|EAAB|redo_secret|item-a/.test(text), 'a secret value reached the view');
});

await test('a broken source is never called connected', async () => {
  const by = Object.fromEntries((await rowsFor(ADM)).map((r) => [r.account_name, r]));
  assert.equal(by['Bank A'].status, 'disconnected');
  assert.equal(by['Meta A'].status, 'needs attention');
  assert.equal(by['Meta A'].detail, 'token expired');
  assert.equal(by['Store A2'].status, 'needs attention');
  assert.match(by['Store A2'].detail, /read_orders/);
  assert.equal(by['Books A'].status, 'needs attention');
  assert.equal(by['Store A'].status, 'connected');
  assert.equal(by['TikTok A'].status, 'not checked yet');
  assert.equal(by['Google A'].status, 'needs attention', 'a partial Windsor sync is incomplete data');
});

await test('anon reads nothing', async () => {
  await as(null);
  await assert.rejects(db.query('select * from public.data_connections_v'));
  await db.exec('reset role;');
});

await test('the catalog row is unhidden and findable by "connected"', async () => {
  const [row] = await all("select is_hidden, keywords from public.silo_chat_schema_catalog where relname = 'data_connections_v'");
  assert.ok(row && row.is_hidden === false && row.keywords.includes('connected'), JSON.stringify(row));
});

console.log(`${passed} passed${MUT ? ` (mutation ${MUT})` : ''}`);
