// Who reads the saved QuickBooks reports (20261223230000), in a real
// PostgreSQL (PGlite) with row security on and the real gate functions' rules.
//
// Run:  npm ci --prefix scripts/tests/finance-db && node scripts/tests/quickbooks-reports-access-database.test.mjs
// Mutations: QBO_ACCESS_MUTATION=<name> breaks one rule; the suite must fail.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const MUTATIONS = {
  everymember: ["\n    and ((select public.can_manage_journal_entries()) or (select public.is_exec_or_owner()))", ''],
  anycompany: ['company_entity_id = (select public.active_company_id())\n    and ', ''],
  noexec: [' or (select public.is_exec_or_owner())', ''],
  oldpolicystays: ['drop policy if exists quickbooks_report_runs_active_select on public.quickbooks_report_runs;', ''],
  notsaid: ["where relname = 'quickbooks_report_runs'", "where relname = 'no such table'"],
};
let sql = read('supabase/migrations/20261223230000_quickbooks_reports_finance_read.sql');
const wanted = process.env.QBO_ACCESS_MUTATION;
if (wanted) {
  const [from, to] = MUTATIONS[wanted] || [];
  if (!from || !sql.includes(from)) { console.log(`STALE mutation ${wanted}`); process.exit(0); }
  sql = sql.replace(from, to);
}
const original = read('supabase/migrations/20260827210000_quickbooks_reports.sql');
const openPolicy = original.match(/create policy quickbooks_report_runs_active_select[\s\S]*?;/)[0];

const db = new PGlite();
const CO = '00000000-0000-4000-a000-000000000001';
const CO2 = '00000000-0000-4000-a000-000000000002';
await db.exec(`
create role authenticated; create role anon;
create table people(id text primary key, company uuid, membership text, global_role text, department text);
create function me() returns people language sql stable security definer as $$ select p from people p where p.id = current_setting('test.me', true) $$;
create function active_company_id() returns uuid language sql stable as $$ select (me()).company $$;
create function can_manage_journal_entries() returns boolean language sql stable as $$
  select coalesce((me()).membership = 'owner_admin' or (me()).department in ('finance','exec'), false) $$;
create function is_exec_or_owner() returns boolean language sql stable as $$
  select coalesce((me()).membership = 'owner_admin' or (me()).global_role = 'executive', false) $$;
insert into people values
  ('finance','${CO}','admin','admin','finance'), ('executive','${CO}','admin','executive','retail'),
  ('owner','${CO}','owner_admin','user',null), ('marketing','${CO}','admin','admin','marketing'),
  ('member','${CO}','member','user',null), ('viewer','${CO}','viewer','user',null),
  ('elsewhere','${CO2}','owner_admin','executive','finance');
create table quickbooks_report_runs(id int primary key, company_entity_id uuid, report_name text);
alter table quickbooks_report_runs enable row level security;
grant select on quickbooks_report_runs to authenticated, anon;
${openPolicy}
insert into quickbooks_report_runs values (1,'${CO}','ProfitAndLoss'), (2,'${CO}','BalanceSheet'), (3,'${CO2}','ProfitAndLoss');
create table silo_chat_schema_catalog(relname text primary key, description text);
insert into silo_chat_schema_catalog values ('quickbooks_report_runs','Stored runs.'), ('tasks','Tasks.');
`);
const as = async (who, role = 'authenticated') => {
  await db.exec(`select set_config('test.me','${who}',false); set role ${role};`);
  try { return (await db.query('select id from quickbooks_report_runs order by id')).rows.map((r) => r.id); }
  finally { await db.exec('reset role'); }
};

assert.deepEqual(await as('marketing'), [1, 2], 'before: everyone in the company reads them');
const check = read('supabase/verify_v2_schema.d/quickbooks_reports_finance_read.sql');
const verdict = async () => (await db.query(check)).rows[0].quickbooks_reports_finance_read;
assert.match(await verdict(), /^CRITICAL/);

await db.exec(sql); await db.exec(sql); // re-runnable
for (const who of ['finance', 'executive', 'owner']) assert.deepEqual(await as(who), [1, 2], `${who} reads this company's reports`);
for (const who of ['marketing', 'member', 'viewer', 'nobody']) assert.deepEqual(await as(who), [], `${who} reads none`);
assert.deepEqual(await as('elsewhere'), [3], 'another company reads only its own');
assert.deepEqual(await as('finance', 'anon'), [], 'signed out reads none');
const said = (await db.query('select relname, description from silo_chat_schema_catalog order by 1')).rows;
assert.equal(said[0].description.split('Only finance, executives and owners can read').length, 2, 'said once');
assert.equal(said[1].description, 'Tasks.');
assert.equal(await verdict(), 'ok');

await db.exec(openPolicy); // the old policy put back beside it opens the table again
assert.match(await verdict(), /^CRITICAL/, 'the check notices');
console.log('quickbooks-reports-access: all checks passed');
