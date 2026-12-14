// 20261214100000_silo_area_loops.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. silo_area_loops holds SQL that runs on somebody's page,
// so the safety argument is the one the checks carry: only a migration writes
// a row, and every row is one self-scoping SELECT. And each shipped loop draws
// a business's work as stages, so the shipped queries are RUN against a
// fixture that holds the ugly cases a real workspace has: a PO whose status
// matches no step, two option rows that differ only in case, a request with no
// amount and no invoice number, a launch whose status says one thing and its
// evidence another, and a second workspace whose rows must never appear.
//
// What this proves:
//   A  the migration applies, twice
//   B  RLS on, no write policy or grant, no anon read, read scoped to company
//   C  the shape CHECKs refuse anything but one self-scoping SELECT
//   D  purchasing: stages are the company's own steps; every PO is counted
//      once; late = an open step past its date; items worst first, 8 a stage
//   E  money owed: states in use, completed last; late = not completed and
//      past due; a request with no invoice number has no record to act on
//   F  launches: placed by evidence, never by the status field
//   G  the bill record type answers with the columns a card reads
//   H  the verify fragment runs, says ok, and reads no row of the table
//   I  CI runs this suite and every mutation in it
//
// Run: node --test scripts/tests/silo-area-loops-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const CANVAS = new URL('../../supabase/migrations/20261213090000_silo_today_canvas.sql', import.meta.url);
const MIGRATION = new URL('../../supabase/migrations/20261214100000_silo_area_loops.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_area_loops.sql', import.meta.url);

const MUT = process.env.SILO_AREA_LOOPS_MUTATION || '';
const MUTS = ['noshape', 'writegrant', 'anycompany', 'nomatchless', 'lateanystep', 'latecompleted',
  'bystatus', 'nocap', 'invoicekey', 'ponamekey', 'launchacts'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'noshape') swap("    and position('{{company}}' in items_query) > 0\n", '');
  if (MUT === 'writegrant') {
    swap('revoke insert, update, delete on table public.silo_area_loops from authenticated;',
      'grant insert on table public.silo_area_loops to authenticated;');
  }
  if (MUT === 'anycompany') {
    swap('  using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));',
      '  using (active);');
  }
  if (MUT === 'nomatchless') {
    // Drop the row that counts POs whose status matches no step.
    swap("union all\nselect 'No matching step', 100000, count(*)::int, 0, false, null::numeric\n  from h\n where not exists (select 1 from o where lower(btrim(o.name)) = h.s)\nhaving count(*) > 0\n", '');
  }
  if (MUT === 'lateanystep') swap('(count(h.s) filter (where o.is_open and h.eta < d.today))::int as late',
    '(count(h.s) filter (where h.eta < d.today))::int as late');
  if (MUT === 'latecompleted') swap('(count(*) filter (where not r.c and r.due_date < d.today))::int as late',
    '(count(*) filter (where r.due_date < d.today))::int as late');
  if (MUT === 'bystatus') {
    // Placing launches by what the status field claims.
    swap("  select case when selling then 4 when matched then 3 when linked then 2 else 1 end as k, launch_date from l",
      "  select case when selling then 4 when matched then 3 when linked then 2 else 1 end as k, launch_date from l where false\n  union all select 4, c.launch_date from public.launch_calendar c where c.company_entity_id = {{company}} and c.status = 'live'");
  }
  if (MUT === 'nocap') swap(' where x.rn <= 8\n order by x.stage, x.rn\n$q$),\n(\'ap\'', ' order by x.stage, x.rn\n$q$),\n(\'ap\'');
  if (MUT === 'invoicekey') swap("select x.stage, 'bill' as record_type, x.id::text as record_key,",
    "select x.stage, 'bill' as record_type, nullif(btrim(x.invoice_number), '') as record_key,");
  if (MUT === 'ponamekey') swap("select x.stage, 'po' as record_type, x.id::text as record_key, x.po_name as title,",
    "select x.stage, 'po' as record_type, x.po_name as record_key, x.po_name as title,");
  if (MUT === 'launchacts') swap("select x.stage, null::text as record_type, null::text as record_key, x.title as title,",
    "select x.stage, 'launch' as record_type, x.title as record_key, x.title as title,");
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';
const TODAY = '2026-12-13';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec(uid === 'anon' ? 'set role anon;' : 'set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fill = (q, company) => q.split('{{company}}').join(`'${company}'::uuid`);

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
-- The company's day, pinned, so "late" never depends on when CI runs.
create function public.silo_business_today() returns date language sql stable as $$ select '${TODAY}'::date $$;
create function public.silo_day_count(n integer) returns text language sql immutable as
  $$ select n || case when n = 1 then ' day' else ' days' end $$;
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.silo_action_requests (id uuid primary key default gen_random_uuid());

create table public.factories (id uuid primary key, factory_name text);
create table public.po_status_options (id uuid primary key default gen_random_uuid(), company_entity_id uuid, name text,
  sort_order int, is_open boolean, is_final boolean, is_active boolean default true);
create table public.po_headers (id uuid primary key default gen_random_uuid(), company_entity_id uuid, po_name text,
  status text, expected_arrival_date date, factory_id uuid);
create table public.payment_requests (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  vendor_name text, invoice_number text, amount_due numeric, due_date date, workflow_status text,
  completed boolean, created_at timestamptz default now(), updated_at timestamptz default now());
create table public.launch_calendar (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  title text, launch_date date, status text, archived_at timestamptz);
create table public.launch_stock_readiness_v (launch_id uuid, readiness_id uuid, unknown_to_stock boolean, is_sellable boolean);
grant select on all tables in schema public to authenticated;
`);

// --- fixture: workspace A, with the ugly cases, and workspace B, which must never appear in A's loops
await db.exec(`
insert into public.factories values ('f0000000-0000-4000-8000-000000000001', 'Acme Mill');
insert into public.po_status_options (company_entity_id, name, sort_order, is_open, is_final) values
  ('${A}', 'Draft', 10, false, false), ('${A}', 'Sent', 20, true, false), ('${A}', 'sent ', 21, true, false),
  ('${A}', 'Confirmed', 30, true, false), ('${A}', 'Received', 90, false, true),
  ('${B}', 'Placed', 10, true, false);
insert into public.po_headers (company_entity_id, po_name, status, expected_arrival_date, factory_id) values
  ('${A}', 'D-1', 'Draft', '2026-11-01', null),                       -- past its date, but a closed step: not late
  ('${A}', 'S-1', 'Sent', '2026-12-01', 'f0000000-0000-4000-8000-000000000001'),
  ('${A}', 'S-2', 'SENT', '2026-10-01', null),                        -- case differs: still Sent, and the worst
  ('${A}', 'S-3', 'Sent', '2026-12-20', null),                        -- not yet due
  ('${A}', null, 'Sent', '2026-09-01', null),                         -- no name: counted, never listed
  ('${A}', 'R-1', 'Received', '2026-11-01', null),
  ('${A}', 'X-1', 'On hold', '2026-11-01', null),                     -- matches no step
  ('${B}', 'B-1', 'Placed', '2026-01-01', null);
insert into public.po_headers (company_entity_id, po_name, status, expected_arrival_date)
  select '${A}', 'Bulk-' || g, 'Confirmed', date '2026-11-01' + g from generate_series(1, 11) g;

insert into public.payment_requests (company_entity_id, vendor_name, invoice_number, amount_due, due_date, workflow_status, completed, created_at) values
  ('${A}', 'Big Vendor', 'INV-1', 5000, '2026-12-01', 'new', false, now() - interval '5 days'),
  ('${A}', null, null, null, '2026-11-01', 'new', false, now() - interval '9 days'),   -- no vendor, amount or invoice
  ('${A}', 'Later', 'INV-2', 900, '2026-12-30', 'new', false, now() - interval '2 days'),
  ('${A}', 'Asks', 'INV-3', 50, '2026-10-01', 'needs_info', false, now() - interval '60 days'),
  ('${A}', 'Paid Co', 'INV-4', 700, '2026-10-01', 'paid', true, now() - interval '90 days'),
  ('${A}', 'Odd', 'INV-5', 10, '2026-10-01', '', false, now() - interval '1 day'),
  ('${A}', 'Ten', 'INV-10', 20, '2026-11-15', 'needs_info', false, now() - interval '30 days'),  -- INV-1 is a prefix of it
  ('${A}', 'Twin', 'INV-1', 30, '2026-11-20', 'needs_info', false, now() - interval '30 days'),  -- the same number twice
  ('${B}', 'B vendor', 'B-INV', 99999, '2026-01-01', 'new', false, now());

insert into public.launch_calendar (id, company_entity_id, title, launch_date, status) values
  ('10000000-0000-4000-8000-000000000001', '${A}', 'Nothing Here', '2026-12-10', 'live'),   -- status claims live
  ('10000000-0000-4000-8000-000000000002', '${A}', 'Linked Only', '2026-12-20', 'planned'),
  ('10000000-0000-4000-8000-000000000003', '${A}', 'Matched', '2026-12-01', 'planned'),
  ('10000000-0000-4000-8000-000000000004', '${A}', 'Selling Now', '2026-12-05', 'planned'),
  ('10000000-0000-4000-8000-000000000005', '${A}', 'Long Ago', '2026-01-05', 'planned'),    -- outside the window
  ('10000000-0000-4000-8000-000000000006', '${B}', 'B launch', '2026-12-10', 'planned');
insert into public.launch_calendar (company_entity_id, title, launch_date, status, archived_at)
  values ('${A}', 'Archived', '2026-12-10', 'planned', now());
insert into public.launch_stock_readiness_v values
  ('10000000-0000-4000-8000-000000000002', gen_random_uuid(), true, false),
  ('10000000-0000-4000-8000-000000000003', gen_random_uuid(), false, false),
  ('10000000-0000-4000-8000-000000000004', gen_random_uuid(), false, true),
  ('10000000-0000-4000-8000-000000000006', gen_random_uuid(), false, true);
`);

const canvasSql = await readFile(CANVAS, 'utf8');
const migrationSql = mutate(await readFile(MIGRATION, 'utf8'));
await db.exec(canvasSql);

const loop = async (area) => one('select * from public.silo_area_loops where area_key = $1 and company_entity_id is null', [area]);
const stagesOf = async (area, company = A) => rows(fill((await loop(area)).stages_query, company));
const itemsOf = async (area, company = A) => rows(fill((await loop(area)).items_query, company));

test('A  the migration applies, twice', async () => {
  await db.exec('reset role;');
  await db.exec(migrationSql);
  await db.exec(migrationSql);
  const n = await rows('select area_key from public.silo_area_loops order by area_key');
  assert.equal(n.map((r) => r.area_key).join(','), 'ap,launches,purchasing', 'a replay re-ships the same three loops');
  const t = await rows(`select record_type from public.silo_record_types where record_type = 'bill'`);
  assert.equal(t.length, 1, 'and one bill record type');
});

test('B  only a migration writes a loop, and a workspace reads only its own', async () => {
  await db.exec('reset role;');
  const t = await one(`select relrowsecurity as rls from pg_class where oid = 'public.silo_area_loops'::regclass`);
  assert.equal(t.rls, true, 'RLS must be on');
  for (const priv of ['insert', 'update', 'delete']) {
    const r = await one(`select has_table_privilege('authenticated', 'public.silo_area_loops', $1) as ok`, [priv]);
    assert.equal(r.ok, false, `authenticated must not ${priv}: a loop query runs on every reader's page`);
  }
  assert.equal((await one(`select has_table_privilege('anon', 'public.silo_area_loops', 'select') as ok`)).ok, false);
  const write = await rows(`select polcmd from pg_policy where polrelid = 'public.silo_area_loops'::regclass and polcmd <> 'r'`);
  assert.equal(write.length, 0, 'a write policy would let a browser choose the SQL a page runs');
  await db.exec(`insert into public.silo_area_loops (area_key, company_entity_id, stages_query, items_query)
    values ('purchasing', '${B}', 'select 1 as n from t where c = {{company}}', 'select 1 as n from t where c = {{company}}')`);
  await as(UA, A);
  assert.equal((await rows(`select 1 from public.silo_area_loops where company_entity_id is not null`)).length, 0,
    "one workspace never reads another's loop");
  assert.equal((await rows('select 1 from public.silo_area_loops')).length, 3, 'and reads every shipped one');
  await as(UB, B);
  assert.equal((await rows(`select 1 from public.silo_area_loops where company_entity_id = '${B}'`)).length, 1);
  await db.exec('reset role;');
  await db.exec(`delete from public.silo_area_loops where company_entity_id is not null`);
});

test('C  the shape CHECKs refuse anything but one self-scoping SELECT', async () => {
  await db.exec('reset role;');
  const ok = 'select 1 as n from t where c = {{company}} order by updated_at, created_at';
  const put = (stages, items) => db.query(
    `insert into public.silo_area_loops (area_key, company_entity_id, stages_query, items_query) values ('t' || substr(md5(random()::text), 1, 6), '${A}', $1, $2)`,
    [stages, items]);
  await assert.rejects(() => put(ok + '; drop table t', ok), /silo_area_loops_stages_shape/, 'a second statement');
  await assert.rejects(() => put(ok, "select 1 from t where c = 'x'::uuid"), /silo_area_loops_items_shape/, 'items that do not scope themselves');
  await assert.rejects(() => put(ok, 'select 1 from t where c = {{company}} and (delete from t)'), /silo_area_loops_items_shape/, 'a write word');
  await assert.rejects(() => put('explain ' + ok, ok), /silo_area_loops_stages_shape/, 'not a select');
  await put(ok, ok);
  await db.exec(`delete from public.silo_area_loops where company_entity_id = '${A}'`);
});

test('D  purchasing draws the company\'s own steps and counts every PO once', async () => {
  await db.exec('reset role;');
  const st = await stagesOf('purchasing');
  assert.equal(st.map((s) => s.stage).join('|'), 'Draft|Sent|Confirmed|Received|No matching step',
    'the company\'s steps in its own order; two option rows differing only in case are one step');
  const by = Object.fromEntries(st.map((s) => [s.stage, s]));
  assert.equal(st.reduce((t, s) => t + s.n, 0), 18, 'every one of A\'s 18 POs is somewhere on the loop');
  assert.equal(by.Sent.n, 4, 'status matched case- and space-insensitively, the unnamed PO counted');
  assert.equal(by.Sent.late, 3, 'late = past its date on an open step');
  assert.equal(by.Draft.late, 0, 'a closed step is never late');
  assert.equal(by['No matching step'].n, 1, 'a status that matches no step is counted, not dropped');
  assert.equal(by.Received.done, true);
  assert.equal(by.Sent.done, false);
  assert.equal(by.Confirmed.late, 11);

  const it = await itemsOf('purchasing');
  const sent = it.filter((x) => x.stage === 'Sent');
  assert.equal(sent.map((x) => x.title).join(','), 'S-2,S-1', 'worst first; the unnamed PO is not listed');
  const poIds = Object.fromEntries((await rows(`select po_name, id::text from public.po_headers where company_entity_id = '${A}' and po_name is not null`)).map((r) => [r.po_name, r.id]));
  assert.equal(sent[0].record_key, poIds['S-2'], 'acted on by its id, never by a name another PO could contain');
  assert.equal(sent[0].record_type, 'po');
  assert.match(sent[0].value_label, /^73 days late$/);
  assert.match(sent[1].detail, /^Acme Mill · due Dec 1$/);
  assert.match(sent[0].detail, /^No factory on the PO/);
  assert.equal(it.filter((x) => x.stage === 'Confirmed').length, 8, 'at most 8 a stage');
  assert.ok(!it.some((x) => x.stage === 'Draft'), 'a closed step lists nothing');
  const b = await stagesOf('purchasing', B);
  assert.equal(b.map((s) => s.stage).join('|'), 'Placed', "B's loop is B's steps");
  assert.ok(!(await itemsOf('purchasing')).some((x) => x.title === 'B-1'), "B's PO never reaches A");
});

test('E  money owed: the states in use, completed last, late only when still owed', async () => {
  await db.exec('reset role;');
  const st = await stagesOf('ap');
  const names = st.map((s) => s.stage);
  assert.equal(names[names.length - 1], 'paid', 'a state whose rows are all completed comes last');
  assert.ok(names.includes('No state'), 'a blank state is named, not dropped');
  const by = Object.fromEntries(st.map((s) => [s.stage, s]));
  assert.equal(by.new.n, 3);
  assert.equal(by.new.late, 2, 'past due and not completed');
  assert.equal(by.paid.late, 0, 'a completed request is never late, however old its due date');
  assert.equal(by.paid.done, true);
  assert.equal(Number(by.new.amount), 5900, 'a request with no amount adds nothing, and says so on its row');
  assert.equal(st.reduce((t, s) => t + s.n, 0), 8, "B's request is not in A's loop");

  const it = await itemsOf('ap');
  const neu = it.filter((x) => x.stage === 'new');
  assert.equal(neu[0].title, 'Big Vendor', 'largest amount first');
  assert.equal(neu[0].record_type, 'bill');
  const ids = Object.fromEntries((await rows(`select coalesce(invoice_number, '-') || '|' || coalesce(vendor_name, '-') as k, id::text from public.payment_requests where company_entity_id = '${A}'`)).map((r) => [r.k, r.id]));
  assert.equal(neu[0].record_key, ids['INV-1|Big Vendor'],
    'acted on by its id: the resolver matches a name with ILIKE, so "INV-1" would also find "INV-10"');
  const asks = it.filter((x) => x.stage === 'needs_info');
  assert.equal(new Set(asks.map((x) => x.record_key)).size, asks.length, 'two bills sharing an invoice number are two records');
  assert.ok(asks.some((x) => x.record_key === ids['INV-1|Twin']) && asks.some((x) => x.record_key === ids['INV-10|Ten']));
  const bare = neu.find((x) => x.title === 'No vendor named');
  assert.ok(bare, 'a request with no invoice number is still listed');
  assert.equal(bare.record_key, ids['-|-'], '... and still acted on, by its id');
  assert.match(bare.detail, /no amount stated · no invoice number/);
  assert.equal(bare.title, 'No vendor named');
  assert.ok(!it.some((x) => x.title === 'Later'), 'not yet due is not stuck');
});

test('F  launches are placed by evidence, never by what the status says', async () => {
  await db.exec('reset role;');
  const st = await stagesOf('launches');
  assert.equal(st.map((s) => s.stage).join('|'), 'Nothing linked|Products linked|Stock matched|Selling');
  const by = Object.fromEntries(st.map((s) => [s.stage, s]));
  assert.equal(by['Nothing linked'].n, 1, '"live" on the record, nothing linked in the data');
  assert.equal(by.Selling.n, 1);
  assert.equal(by['Products linked'].n, 1);
  assert.equal(by['Stock matched'].n, 1);
  assert.equal(by['Nothing linked'].late, 1, 'its date has passed and it is not selling');
  assert.equal(by['Products linked'].late, 0, 'a launch still ahead is not late');
  assert.equal(by.Selling.late, 0);
  assert.equal(st.reduce((t, s) => t + s.n, 0), 4, 'archived, out-of-window and other-workspace launches are not drawn');
  const it = await itemsOf('launches');
  const nothing = it.find((x) => x.title === 'Nothing Here');
  assert.equal(nothing.stage, 'Nothing linked');
  assert.ok(it.every((x) => x.record_type === null && x.record_key === null),
    'no launch item offers an action: its stage is evidence, and the only launch write sets a status that cannot move it');
  assert.match(nothing.detail, /no products linked/);
  const linked = it.find((x) => x.title === 'Linked Only');
  assert.match(linked.detail, /1 product, 0 matched to stock/, 'one product, not "1 products"');
  assert.match(linked.value_label, /^in 7 days$/);
});

test('G  the bill card answers with the columns a card reads', async () => {
  await db.exec('reset role;');
  const t = await one(`select * from public.silo_record_types where record_type = 'bill'`);
  assert.equal(t.target_table, 'payment_requests', 'set_payment_request_state acts on this table');
  const all = await rows(`select id::text, invoice_number, company_entity_id::text as co from public.payment_requests`);
  const pick = (inv, co) => all.find((r) => r.invoice_number === inv && r.co === co).id;
  const keys = [pick('INV-3', A), pick('B-INV', B), all.find((r) => r.invoice_number === 'INV-1' && r.co === A).id];
  const q = fill(t.card_query, A).split('{{keys}}').join(`array['${keys.join("','")}']::text[]`);
  const out = await rows(q);
  assert.equal(out.length, 2, "B's bill is not in A's cards");
  for (const col of ['key', 'name', 'image_url', 'facts', 'as_of', 'open_href']) assert.ok(col in out[0], `bill card answers with ${col}`);
  const inv1 = out.find((r) => r.key === keys[2]);
  assert.ok(inv1.facts.some((f) => f.text === '12 days past due' && f.tone === 'neg'));
  assert.ok(inv1.facts.some((f) => f.tone === 'claim' && /^Reads new$/.test(f.text)), 'the state is shown as a claim');
  assert.match(inv1.open_href, /^\/v2\/[a-z_-]+\.html$/);
});

test('H  the verify fragment runs, says ok, and reads no row of the table', async () => {
  await db.exec('reset role;');
  const text = await readFile(VERIFY, 'utf8');
  assert.doesNotMatch(text, /from\s+public\.silo_area_loops\b/i,
    'a plain reference to a table this migration creates aborts the whole verify file before it applies');
  for (const stmt of splitSqlStatements(text)) {
    if (!stmt.text.trim()) continue;
    for (const row of await rows(stmt.text)) assert.equal(row.silo_area_loops, 'ok', row.silo_area_loops);
  }
  const shipped = await rows('select stages_query || items_query as q from public.silo_area_loops');
  for (const s of shipped) {
    assert.doesNotMatch(s.q, /current_date|now\(\)::date/i, 'the company\'s day, never the session\'s');
    assert.doesNotMatch(s.q, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'no workspace named in a shipped loop');
  }
});

test('I  CI runs this suite and every mutation in it', async () => {
  const wf = await readFile(new URL('../../.github/workflows/sync-tests.yml', import.meta.url), 'utf8');
  assert.match(wf, /node --test scripts\/tests\/silo-area-loops-database\.test\.mjs/);
  assert.match(wf, /silo-area-loops-database\.test\.mjs','utf8'\);const b=s\.split\('const MUTS = \['\)/,
    'the mutation loop reads its names out of this file');
  assert.match(wf, /- 'supabase\/migrations\/20261214100000_silo_area_loops\.sql'/, 'and runs when the migration changes');
});
