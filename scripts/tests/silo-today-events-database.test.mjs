// 20261214070000_silo_today_events.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. The migration puts a trigger on SYNC tables (orders,
// stock) and publishes what it writes to every member of a workspace. So the
// three things that must hold are tested by doing the writes:
//   A  the migration applies, twice, and attaches to watched tables that exist
//   B  one write statement = one event per company, counting its rows, and
//      it knows a signed-in person from a sync
//   C  an update that changes nothing but bookkeeping stamps is no event
//   D  an event that cannot be written never fails the write that caused it
//   E  events: RLS on, read only in the active company, no write for
//      authenticated, nothing for anon, no record content
//   F  the verify fragment runs and says ok
//
// Run: node --test scripts/tests/silo-today-events-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MIGRATION = new URL('../../supabase/migrations/20261214070000_silo_today_events.sql', import.meta.url);
const MIGRATION2 = new URL('../../supabase/migrations/20261214090000_silo_today_events_run_stamps.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_events.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_EVENTS_MUTATION || '';
const MUTS = ['noexcept', 'noopcounts', 'anycompany', 'writegrant', 'rowlevel', 'personless', 'stampslist'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'noexcept') {
    swap("  exception when others then\n    raise warning 'silo_today_record_event on %: %', tg_table_name, sqlerrm;\n", '');
  }
  if (MUT === 'noopcounts') {
    swap("          except all\n          select to_jsonb(y) - 'updated_at' - 'synced_at' - 'last_synced_at' - 'last_seen_at' from silo_today_old y\n", '');
  }
  if (MUT === 'anycompany') {
    swap('  using (company_entity_id = public.active_company_id());', '  using (true);');
  }
  if (MUT === 'writegrant') {
    swap('revoke insert, update, delete, truncate on table public.silo_today_events from authenticated;',
      'grant insert on table public.silo_today_events to authenticated;');
  }
  if (MUT === 'rowlevel') {
    // Grouping dropped: one event per ROW, which floods a sync.
    swap("       where n.company_entity_id is not null\n       group by 1;",
      "       where n.company_entity_id is not null\n       group by 1, n;");
  }
  if (MUT === 'personless') swap('  v_person boolean := auth.uid() is not null;', '  v_person boolean := false;');
  return sql;
}
// The second file replaces the trigger body; a mutation of the body lands in
// whichever file now defines it. stampslist puts back the four-name list.
function mutate2(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'stampslist') {
    swap("     and e.key !~ '_(checked|synced|seen|refreshed|fetched|ingested|imported|polled)_at$'\n     and e.key !~ '(^|_)(batch|run)_id$'\n", '');
  }
  if (['noexcept', 'noopcounts', 'rowlevel', 'personless'].includes(MUT)) {
    const keep = MUT;
    sql = mutate(sql.replaceAll('public.silo_today_strip_stamps(to_jsonb(x))', "to_jsonb(x) - 'updated_at' - 'synced_at' - 'last_synced_at' - 'last_seen_at'")
      .replaceAll('public.silo_today_strip_stamps(to_jsonb(y))', "to_jsonb(y) - 'updated_at' - 'synced_at' - 'last_synced_at' - 'last_seen_at'"));
    void keep;
  }
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  if (uid === 'anon') await db.exec('set role anon;');
  else if (uid) await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const events = async () => {
  await db.exec('reset role;');
  return rows(`select company_entity_id::text as co, table_name, op, row_count, by_person
                 from public.silo_today_events order by id`);
};
const clear = async () => { await db.exec('reset role; delete from public.silo_today_events;'); };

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
-- Two watched tables that exist here, one (po_headers) with no company column.
create table public.payment_requests (id serial primary key, company_entity_id uuid, workflow_status text,
  vendor_name text, updated_at timestamptz default now(), sync_batch_id uuid, paid_at_checked_at timestamptz);
create table public.po_headers (id serial primary key, po_name text);
-- A second watched table whose company column sits elsewhere in the row.
create table public.launch_tasks (title text, id serial primary key, extra jsonb, company_entity_id uuid);
grant insert, update on public.payment_requests to authenticated;
grant usage on sequence public.payment_requests_id_seq to authenticated;
`);

const migrationSql = mutate(await readFile(MIGRATION, 'utf8'));
const migration2Sql = mutate2(await readFile(MIGRATION2, 'utf8'));

test('A  applies twice and attaches only where it can', async () => {
  await db.exec('reset role;');
  await db.exec(migrationSql);
  await db.exec(migration2Sql);
  await db.exec(migrationSql);
  await db.exec(migration2Sql);
  assert.equal((await one('select count(*)::int as n from public.silo_today_event_sources')).n, 10, 'a replay re-ships the same sources');
  const t = await rows(`select tgname from pg_trigger where tgrelid = 'public.payment_requests'::regclass and not tgisinternal order by 1`);
  assert.deepEqual(t.map((r) => r.tgname).join(','), 'silo_today_event_ins,silo_today_event_upd', 'payment_requests is watched, once');
  const p = await rows(`select tgname from pg_trigger where tgrelid = 'public.po_headers'::regclass and not tgisinternal`);
  assert.equal(p.length, 0, 'a table with no company column is skipped, not broken');
});

test('A2  one trigger function serves tables of different shapes', async () => {
  await clear();
  await db.exec(`insert into public.payment_requests (company_entity_id, workflow_status) values ('${B}', 'n')`);
  await db.exec(`insert into public.launch_tasks (title, company_entity_id) values ('t1', '${A}'), ('t2', '${A}')`);
  await db.exec(`insert into public.payment_requests (company_entity_id, workflow_status) values ('${B}', 'n')`);
  const e = await events();
  assert.deepEqual(e.map((x) => x.table_name + ':' + x.row_count).join(','),
    'payment_requests:1,launch_tasks:2,payment_requests:1');
  await db.exec(`delete from public.payment_requests`);
});

test('B  one statement is one event per company, counting its rows', async () => {
  await clear();
  await db.exec(`insert into public.payment_requests (company_entity_id, workflow_status, vendor_name)
    values ('${A}', 'new', 'V1'), ('${A}', 'new', 'V2'), ('${A}', 'new', 'V3'), ('${B}', 'new', 'W1')`);
  const e = await events();
  assert.equal(e.length, 2, JSON.stringify(e));
  const a = e.find((x) => x.co === A);
  assert.equal(a.row_count, 3);
  assert.equal(a.op, 'insert');
  assert.equal(a.by_person, false, 'no signed-in user: a sync wrote it');
  assert.equal(e.find((x) => x.co === B).row_count, 1);
  await clear();
  await as(UA, A);
  await db.exec(`insert into public.payment_requests (company_entity_id, workflow_status, vendor_name) values ('${A}', 'new', 'V9')`);
  const p = await events();
  assert.equal(p.length, 1);
  assert.equal(p[0].by_person, true, 'a signed-in person wrote it');
});

test('C  an update counts only rows whose content moved', async () => {
  await clear();
  await db.exec(`update public.payment_requests set updated_at = now() + interval '1 hour' where company_entity_id = '${A}'`);
  assert.equal((await events()).length, 0, 'a stamp-only upsert is no event');
  // What the order sync does on production every run.
  await db.exec(`update public.payment_requests set sync_batch_id = gen_random_uuid(), paid_at_checked_at = now() where company_entity_id = '${A}'`);
  assert.equal((await events()).length, 0, 'a new batch id and a re-check stamp are no event');
  await db.exec(`update public.payment_requests set workflow_status = case when vendor_name in ('V1','V2') then 'approved' else workflow_status end, updated_at = now()
    where company_entity_id = '${A}'`);
  const e = await events();
  assert.equal(e.length, 1, JSON.stringify(e));
  assert.equal(e[0].op, 'update');
  assert.equal(e[0].row_count, 2, 'two rows changed, however many the statement touched');
});

test('D  an event that cannot be written never fails the write', async () => {
  await clear();
  await db.exec(`alter table public.silo_today_events add constraint t_refuse check (row_count < 0) not valid`);
  try {
    await db.exec(`insert into public.payment_requests (company_entity_id, workflow_status) values ('${A}', 'new')`);
    assert.equal((await one(`select count(*)::int as n from public.payment_requests where company_entity_id = '${A}'`)).n, 5,
      'the write landed');
    assert.equal((await events()).length, 0);
  } finally {
    await db.exec('reset role; alter table public.silo_today_events drop constraint t_refuse');
  }
});

test('E  events are read only in the active company, written only by the trigger', async () => {
  await clear();
  await db.exec(`insert into public.payment_requests (company_entity_id, workflow_status) values ('${A}', 'x'), ('${B}', 'y')`);
  await as(UA, A);
  const seen = await rows('select company_entity_id::text as co from public.silo_today_events');
  assert.deepEqual(seen.map((r) => r.co), [A], 'another workspace\'s events are not read');
  await assert.rejects(db.exec(`insert into public.silo_today_events (company_entity_id, table_name, op, row_count, by_person)
    values ('${A}', 'payment_requests', 'insert', 1, true)`), 'a browser cannot forge an event');
  await as('anon', null);
  await assert.rejects(db.exec('select 1 from public.silo_today_events'), 'anon reads nothing');
  await db.exec('reset role;');
  const cols = await rows(`select attname from pg_attribute where attrelid = 'public.silo_today_events'::regclass and attnum > 0 and not attisdropped order by attnum`);
  assert.equal(cols.map((c) => c.attname).join(','), 'id,company_entity_id,table_name,area_key,op,row_count,by_person,created_at',
    'no record content: every member of the workspace reads every event');
  for (const fn of ['silo_today_attach_event_triggers()', 'silo_today_record_event()']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege($1, $2, 'execute') as ok`, [role, `public.${fn}`])).ok, false, `${role} must not execute ${fn}`);
    }
  }
});

test('F  the verify fragment says ok', async () => {
  await db.exec('reset role;');
  const sql = await readFile(VERIFY, 'utf8');
  const r = await one(sql);
  assert.equal(r.silo_today_events, 'ok');
});
