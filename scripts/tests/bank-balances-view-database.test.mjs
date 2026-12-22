/* bank_account_balances_v (20261222090000): Ask SILO's only way to read a
 * bank balance. plaid_accounts stays hidden from the model (it carries the
 * sync cursor and lease), so the view must:
 *   1. be security_invoker, so plaid_accounts' finance/exec policy is the
 *      boundary (a definer view would show every company's balances);
 *   2. expose no sync plumbing (cursor, lease, provider ids);
 *   3. be in the catalog, unhidden, findable by "cash";
 *   4. count only depository accounts of a still-connected bank as cash (a
 *      card balance is owed; a disconnected bank's balance is only last known);
 *   5. tell the model to total per currency, never across currencies.
 * Applied twice, as the post-merge rebuild re-runs it. Each guard has a
 * mutation below.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATIONS = ['20261222090000_bank_balances_view.sql', '20261222200000_bank_balances_last_known.sql'];
const MUTATIONS = ['', 'definer', 'leakcursor', 'nocatalog', 'cardiscash', 'disconnectediscash', 'mixcurrency', 'cardislastknown', 'oneaccount', 'newestdate'];
const MUT = process.env.BANK_BALANCES_MUTATION || '';
assert.ok(MUTATIONS.includes(MUT), `Unknown mutation ${MUT}`);

// Both files, in order: 20261222200000 re-creates the view, so a mutation
// must reach EVERY copy or it would test one that no longer runs.
// Each file is applied twice before the next (rerun-safe), as the rebuild runs them in order.
let sql = (await Promise.all(MIGRATIONS.map((m) => readFile(new URL(`../../supabase/migrations/${m}`, import.meta.url), 'utf8')))).map((s) => s + '\n' + s).join('\n');
const swap = (from, to) => { assert.ok(sql.includes(from), `mutation ${MUT} pattern is stale`); sql = sql.split(from).join(to); };
if (MUT === 'definer') swap('with (security_invoker = true)', 'with (security_invoker = false)');
if (MUT === 'leakcursor') swap('  coalesce(a.last_error_code, c.last_error_code) as last_error_code\nfrom', '  coalesce(a.last_error_code, c.last_error_code) as last_error_code,\n  a.cursor\nfrom');
if (MUT === 'nocatalog') swap('  if to_regclass(\'public.silo_chat_schema_catalog\') is null then\n    return;', '  if true then\n    return;');
if (MUT === 'cardiscash') swap("case when a.type = 'depository' and", "case when a.type in ('depository', 'credit') and");
if (MUT === 'disconnectediscash') swap("case when a.type = 'depository' and c.status is distinct from 'disconnected' then", "case when a.type = 'depository' then");
if (MUT === 'cardislastknown') swap("case when a.type = 'depository' then a.current_balance end as last_known_cash_balance", "a.current_balance as last_known_cash_balance");
if (MUT === 'oneaccount') swap("the headline is LAST KNOWN CASH = sum(last_known_cash_balance) per currency, labelled last known, never one account's balance alone;", "the headline is the largest account's balance;");
if (MUT === 'newestdate') swap('a total of several accounts carries the OLDEST balance_updated_at among them (or the range, oldest to newest), never only the newest, and is called stale when that oldest date', 'a total carries the latest balance_updated_at, and is called stale when that date');
if (MUT === 'mixcurrency') swap('CASH ON HAND = sum(cash_balance) GROUPED BY currency -- never add two currencies into one figure; show one total per currency.', 'CASH ON HAND = sum(cash_balance).');

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const FIN = 'aaaaaaaa-0000-4000-8000-000000000001'; // finance, company A
const MEM = 'aaaaaaaa-0000-4000-8000-000000000002'; // plain member, company A
const FINB = 'aaaaaaaa-0000-4000-8000-000000000003'; // finance, company B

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
create table public.profiles (id uuid primary key, active_company_id uuid, finance boolean);
insert into public.profiles values ('${FIN}', '${A}', true), ('${MEM}', '${A}', false), ('${FINB}', '${B}', true);
create function public.active_company_id() returns uuid language sql stable security definer set search_path = '' as $$ select p.active_company_id from public.profiles p where p.id = auth.uid() $$;
create function public.can_manage_journal_entries() returns boolean language sql stable security definer set search_path = '' as $$ select coalesce((select p.finance from public.profiles p where p.id = auth.uid()), false) $$;
create function public.is_exec_or_owner() returns boolean language sql stable as $$ select false $$;
grant execute on function auth.uid(), public.active_company_id(), public.can_manage_journal_entries(), public.is_exec_or_owner() to authenticated, anon;
create table public.plaid_connections (id uuid primary key, company_entity_id uuid not null, institution_name text, status text not null, last_error_code text, unique (id, company_entity_id));
alter table public.plaid_connections enable row level security;
create policy plaid_connections_finance_read on public.plaid_connections for select to authenticated
  using ((company_entity_id = public.active_company_id()) and (public.can_manage_journal_entries() or public.is_exec_or_owner()));
grant select on public.plaid_connections to authenticated;
insert into public.plaid_connections values
  ('c0000000-0000-4000-8000-00000000000a', '${A}', 'Bank A', 'active', null),
  ('c0000000-0000-4000-8000-00000000000d', '${A}', 'Old bank', 'disconnected', null),
  ('c0000000-0000-4000-8000-00000000000b', '${B}', 'Bank B', 'active', null);
create table public.plaid_accounts (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, connection_id uuid, provider_account_id text,
  name text, official_name text, mask text, type text, subtype text, iso_currency_code text,
  current_balance numeric(18,2), available_balance numeric(18,2), balance_updated_at timestamptz,
  source_id uuid, cursor text, sync_lease_id uuid, sync_lease_expires_at timestamptz, last_synced_at timestamptz,
  last_error_code text, created_at timestamptz default now(), updated_at timestamptz default now());
alter table public.plaid_accounts enable row level security;
create policy plaid_accounts_finance_read on public.plaid_accounts for select to authenticated
  using ((company_entity_id = public.active_company_id()) and (public.can_manage_journal_entries() or public.is_exec_or_owner()));
grant select on public.plaid_accounts to authenticated;
insert into public.plaid_accounts (company_entity_id, connection_id, name, type, subtype, iso_currency_code, current_balance, cursor, balance_updated_at) values
  ('${A}', 'c0000000-0000-4000-8000-00000000000a', 'Money Market', 'depository', 'money market', 'USD', 43200, 'secret-cursor', now()),
  ('${A}', 'c0000000-0000-4000-8000-00000000000a', 'Checking', 'depository', 'checking', 'USD', 110, 'secret-cursor', now()),
  ('${A}', 'c0000000-0000-4000-8000-00000000000a', 'Saving', 'depository', 'savings', 'USD', 210, 'secret-cursor', now()),
  ('${A}', 'c0000000-0000-4000-8000-00000000000a', 'Credit Card', 'credit', 'credit card', 'USD', 410, 'secret-cursor', now()),
  ('${A}', 'c0000000-0000-4000-8000-00000000000a', 'CAD Savings', 'depository', 'savings', 'CAD', 5000, 'secret-cursor', now()),
  ('${A}', 'c0000000-0000-4000-8000-00000000000d', 'Closed Checking', 'depository', 'checking', 'USD', 40000, 'secret-cursor', now() - interval '90 days'),
  ('${B}', 'c0000000-0000-4000-8000-00000000000b', 'Other co checking', 'depository', 'checking', 'USD', 999999, 'secret-cursor', now());
create table public.silo_chat_schema_catalog (
  relname text primary key, relkind text not null, columns jsonb not null default '[]'::jsonb, description text, keywords text[],
  is_hidden boolean not null default false, reportable boolean not null default false, report_priority smallint not null default 0,
  auto_refreshed_at timestamptz, updated_at timestamptz not null default now());
insert into public.silo_chat_schema_catalog (relname, relkind, is_hidden) values ('plaid_accounts', 'table', true);
`);

// Statement by statement, as the rebuild and the SQL editor do.
for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text);

await test('a finance user sees only their own company; cash on hand is connected depository, per currency', async () => {
  await as(FIN);
  const rows = await all('select account_name, cash_balance, owed_balance from public.bank_account_balances_v order by account_name');
  assert.equal(rows.length, 6);
  const totals = await all('select currency, sum(cash_balance)::numeric cash, sum(owed_balance)::numeric owed from public.bank_account_balances_v group by currency order by currency');
  assert.deepEqual(totals.map((r) => [r.currency, Number(r.cash), r.owed === null ? null : Number(r.owed)]), [['CAD', 5000, null], ['USD', 43520, 410]]);
});

await test('a disconnected bank keeps its last balance but is not cash on hand', async () => {
  await as(FIN);
  const [r] = await all("select connection_status, is_cash, cash_balance, current_balance from public.bank_account_balances_v where account_name = 'Closed Checking'");
  assert.equal(r.connection_status, 'disconnected');
  assert.equal(r.is_cash, false);
  assert.equal(r.cash_balance, null);
  assert.equal(Number(r.current_balance), 40000);
});

await test('a member without finance authority and another company see none of it', async () => {
  await as(MEM);
  assert.equal((await all('select 1 from public.bank_account_balances_v')).length, 0);
  await as(FINB);
  const rows = await all('select cash_balance from public.bank_account_balances_v');
  assert.deepEqual(rows.map((r) => Number(r.cash_balance)), [999999]);
});

await test('anon cannot read the view', async () => {
  await as(null);
  await assert.rejects(db.query('select 1 from public.bank_account_balances_v'), /permission denied/);
});

await test('no sync plumbing is exposed', async () => {
  await db.exec('reset role;');
  const cols = (await all("select column_name from information_schema.columns where table_schema='public' and table_name='bank_account_balances_v'")).map((r) => r.column_name);
  for (const bad of ['cursor', 'sync_lease_id', 'sync_lease_expires_at', 'provider_account_id', 'connection_id', 'source_id']) {
    assert.ok(!cols.includes(bad), `${bad} is exposed`);
  }
});

await test('the catalog lists it, unhidden and findable by cash, while plaid_accounts stays hidden', async () => {
  await db.exec('reset role;');
  const rows = await all("select relname, is_hidden, keywords, description from public.silo_chat_schema_catalog order by relname");
  const v = rows.find((r) => r.relname === 'bank_account_balances_v');
  assert.ok(v, 'view missing from the catalog');
  assert.equal(v.is_hidden, false);
  assert.ok(v.keywords.includes('cash on hand'));
  assert.match(v.description, /CASH ON HAND = sum\(cash_balance\) GROUPED BY currency/);
  assert.match(v.description, /never add two currencies/);
  assert.match(v.description, /disconnected/);
  assert.equal(rows.find((r) => r.relname === 'plaid_accounts').is_hidden, true);
});

await test('with no connected cash, last known cash is every deposit account, never a card, and each figure carries its date', async () => {
  await as(FIN);
  const rows = await all("select currency, sum(last_known_cash_balance)::numeric k from public.bank_account_balances_v group by currency order by currency");
  assert.deepEqual(rows.map((r) => [r.currency, Number(r.k)]), [['CAD', 5000], ['USD', 83520]]);
  await db.exec('reset role;');
  const [v] = await all("select description from public.silo_chat_schema_catalog where relname = 'bank_account_balances_v'");
  assert.match(v.description, /LAST KNOWN CASH = sum\(last_known_cash_balance\) per currency/);
  assert.match(v.description, /never one account's balance alone/);
  assert.match(v.description, /EVERY balance figure carries "as of"/);
  // Mixed ages: a $43k balance from 90 days ago and $110 from today must not read "as of today".
  assert.match(v.description, /a total of several accounts carries the OLDEST balance_updated_at among them/);
  assert.match(v.description, /never only the newest, and is called stale when that oldest date/);
});

console.log(`bank balances view: ${passed} passed${MUT ? ` (mutation ${MUT})` : ''}`);
