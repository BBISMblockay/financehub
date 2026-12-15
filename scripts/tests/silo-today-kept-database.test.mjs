// 20261215100000_silo_today_kept.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// A kept answer is a PERSONAL row: "keep this on my Today". So it is proved
// that a reader sees, adds and removes only their own, only in the active
// company, only for a saved report of that company, that nobody rewrites one,
// that anon reads nothing, and that the verify fragment says ok.
//
// (A delete reaches only rows the read policy shows, so the read policy alone
// already keeps another person's rows out of reach; no separate mutation.)
//
// Run: node --test scripts/tests/silo-today-kept-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MIGRATION = new URL('../../supabase/migrations/20261215100000_silo_today_kept.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_kept.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_KEPT_MUTATION || '';
const MUTS = ['readall', 'readanyco', 'addother', 'addanyreport', 'updatable', 'anonread', 'twice', 'nocap'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'readall') swap("  using (company_entity_id = public.active_company_id() and created_by = auth.uid());\n\n-- Only", "  using (company_entity_id = public.active_company_id());\n\n-- Only");
  if (MUT === 'readanyco') swap("  for select to authenticated\n  using (company_entity_id = public.active_company_id() and created_by", "  for select to authenticated\n  using (true and created_by");
  if (MUT === 'addother') swap("    and created_by = auth.uid()\n    and exists", "    and exists");
  if (MUT === 'addanyreport') swap("where r.id = report_id and r.company_entity_id = public.active_company_id())", "where r.id = report_id)");
  if (MUT === 'updatable') swap('revoke update on table public.silo_today_kept from authenticated;\ngrant select, insert, delete', 'grant update on table public.silo_today_kept to authenticated;\ngrant select, insert, delete');
  if (MUT === 'anonread') swap('revoke all on table public.silo_today_kept from anon;', 'grant select on table public.silo_today_kept to anon;');
  if (MUT === 'twice') swap('  constraint silo_today_kept_once unique (created_by, report_id)\n', '  constraint silo_today_kept_once check (true)\n');
  if (MUT === 'nocap') swap("          where k.company_entity_id = public.active_company_id() and k.created_by = auth.uid()) < 24", "          where k.company_entity_id = public.active_company_id() and k.created_by = auth.uid()) < 1000000");
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const RA = 'bbbbbbbb-0000-4000-8000-00000000000a';
const RA2 = 'bbbbbbbb-0000-4000-8000-00000000000c';
const RB = 'bbbbbbbb-0000-4000-8000-00000000000b';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec(uid === 'anon' ? 'set role anon;' : 'set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const refused = async (sql, params = []) => {
  try { await db.query(sql, params); return false; } catch (e) { return true; }
};

await db.exec(`
create role anon;
create role authenticated;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(nullif(current_setting('test.uid', true), ''), 'anon')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.silo_chat_saved_reports (id uuid primary key, company_entity_id uuid not null, created_by uuid);
-- saved reports' own RLS is out of scope here: readable to the test reader
grant select on public.silo_chat_saved_reports to authenticated;
insert into public.silo_chat_saved_reports values ('${RA}', '${A}', '${U1}'), ('${RA2}', '${A}', '${U2}'), ('${RB}', '${B}', '${U1}');
`);

const sql = mutate(await readFile(MIGRATION, 'utf8'));
for (let i = 0; i < 2; i++) for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text);

test('applies twice and RLS is on', async () => {
  await db.exec('reset role;');
  const r = await rows("select relrowsecurity from pg_class where oid = 'public.silo_today_kept'::regclass");
  assert.equal(r[0].relrowsecurity, true);
});

test('a person keeps an answer of their own company, once', async () => {
  await as(U1, A);
  await db.query('insert into public.silo_today_kept (company_entity_id, report_id, area_key, title) values ($1,$2,$3,$4)', [A, RA, 'sales', 'Sales this week']);
  assert.equal((await rows('select * from public.silo_today_kept')).length, 1);
  assert.ok(await refused('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)', [A, RA, 'again']),
    'the same report is kept once per person');
});

test('a person cannot keep a row for someone else', async () => {
  await as(U1, A);
  assert.ok(await refused('insert into public.silo_today_kept (company_entity_id, created_by, report_id, title) values ($1,$2,$3,$4)', [A, U2, RA2, 'x']));
});

test('a report of another company cannot be kept', async () => {
  await as(U1, A);
  assert.ok(await refused('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)', [A, RB, 'x']));
  assert.ok(await refused('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)', [B, RB, 'x']),
    'not the active company');
});

test('another person in the same company sees and removes nothing of mine', async () => {
  await as(U2, A);
  await db.query('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)', [A, RA2, 'Mine']);
  const seen = await rows('select title from public.silo_today_kept');
  assert.deepEqual(seen.map((r) => r.title), ['Mine']);
  await db.query('delete from public.silo_today_kept where title = $1', ['Sales this week']);
  await db.exec('reset role;');
  assert.equal((await rows("select 1 from public.silo_today_kept where title = 'Sales this week'")).length, 1);
});

test('switching company hides my kept answers', async () => {
  await as(U1, B);
  assert.equal((await rows('select * from public.silo_today_kept')).length, 0);
});

test('nobody rewrites one; anon reads nothing', async () => {
  await as(U1, A);
  assert.ok(await refused("update public.silo_today_kept set title = 'x'"));
  await as('anon', A);
  assert.ok(await refused('select * from public.silo_today_kept'));
});

test('a person removes their own', async () => {
  await as(U1, A);
  const r = await rows('delete from public.silo_today_kept returning id');
  assert.equal(r.length, 1);
});

test('bad title or area is refused', async () => {
  await as(U1, A);
  assert.ok(await refused('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)', [A, RA, '  ']));
  assert.ok(await refused('insert into public.silo_today_kept (company_entity_id, report_id, area_key, title) values ($1,$2,$3,$4)', [A, RA, 'Sales; drop', 't']));
});

test('a person keeps at most 24 in a company: Today loads 24, so a 25th would never show', async () => {
  await db.exec('reset role;');
  await db.exec(`insert into public.silo_chat_saved_reports
    select ('cccccccc-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, '${A}', '${U1}' from generate_series(1, 25) g`);
  await as(U1, A);
  for (let g = 1; g <= 24; g++) {
    await db.query('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)',
      [A, `cccccccc-0000-4000-8000-${String(g).padStart(12, '0')}`, `k${g}`]);
  }
  assert.ok(await refused('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)',
    [A, 'cccccccc-0000-4000-8000-000000000025', 'k25']), 'the 25th is refused');
  await as(U2, A);
  await db.query('delete from public.silo_today_kept');
  await db.query('insert into public.silo_today_kept (company_entity_id, report_id, title) values ($1,$2,$3)', [A, RA2, 'U2 own count']);
  assert.equal((await rows('select * from public.silo_today_kept')).length, 1, "another person's 24 do not count against me");
});

test('verify fragment says ok', async () => {
  await db.exec('reset role;');
  const v = await readFile(VERIFY, 'utf8');
  const r = await rows(v);
  assert.equal(r[0].silo_today_kept, 'ok');
});
