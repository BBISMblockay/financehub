// 20261220010000 on real PostgreSQL (PGlite): the canvas create review inserts
// one declared record as the person, only when their catalog says the row runs
// here, with a receipt in the same transaction; a retry returns the first one.
//
// Mutations (BEACON_CREATE_MUTATION=<name>; CI requires each to FAIL):
//   norun        the caller's catalog is not consulted
//   undeclared   a field the row does not declare is written
//   noreplay     a retried request creates a second record
//   anyparent    a linked record is taken from another workspace
//   noenum       a value outside the declared choices is written
//   norequired   a required field may be left empty
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { createForm } from '../../v2/beacon-record-create.mjs';

const MUT = process.env.BEACON_CREATE_MUTATION || '';
const MUTS = {
  norun: ["  if v_runnable is not true then\n    raise exception 'This action is not available", "  if false then\n    raise exception 'This action is not available"],
  undeclared: ["    if not (v_props ? v_key) then\n      raise exception 'That is not a field of this record.'", "    if false then\n      raise exception 'That is not a field of this record.'"],
  noreplay: ["   where r.actor_id = auth.uid() and r.request_id = p_request;", "   where false;"],
  anyparent: ["where t.id = $1 and t.company_entity_id = $2', v_spec", "where t.id = $1 and $2 is not null', v_spec"],
  noenum: ["    if v_prop ? 'enum' and not ((v_prop -> 'enum') ? v_text) then", "    if false then"],
  norequired: ["      if v_key = any (v_required) then", "      if false then"],
  // The people named (20261223210000): anyone here, or anyone where boards are on.
  anynamed: ["     and e.meta -> 'working_boards' ? auth.uid()::text\n", ''],
  anycompany: ['   where e.id = public.active_company_id()\n     and jsonb', '   where jsonb'],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';   // marketing member
const V = 'aaaaaaaa-0000-4000-8000-000000000002';   // catalog says not runnable
const LA = 'dddddddd-0000-4000-8000-00000000000a';  // launch in A
const LB = 'dddddddd-0000-4000-8000-00000000000b';  // launch in B
const R1 = 'eeeeeeee-0000-4000-8000-000000000001';
const R2 = 'eeeeeeee-0000-4000-8000-000000000002';
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)', ['test.uid', uid, 'test.company', company]);
  await db.exec('set role authenticated;');
};
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const create = 'select public.beacon_create_record($1, $2::jsonb, $3::uuid) as r';
const run = async (cap, values, req) => (await db.query(create, [cap, JSON.stringify(values), req])).rows[0].r;
const owner = async (sql, params = []) => { await db.exec('reset role;'); return (await db.query(sql, params)).rows; };

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.entities (id uuid primary key, meta jsonb);
insert into public.entities (id) values ('${A}'), ('${B}');
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select auth.uid() <> '${V}'::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table public.silo_action_capabilities (capability text primary key, service_kind text, service_ref text, catalog_state text,
  inputs jsonb not null default '{"type":"object"}', service_args jsonb not null default '{}', gate text, page_href text, exposure jsonb not null default '{"canvas":true,"mcp":true,"background":true}');
insert into public.silo_action_capabilities (capability, service_kind, service_ref, catalog_state, page_href) values
  ('create_ad_idea', 'record_write', 'ad_ideas', 'page', '/v2/ad-studio.html'),
  ('create_marketing_item', 'record_write', 'launch_channel_items', 'page', '/v2/marketing-ops.html'),
  ('create_launch', 'record_write', 'launch_calendar', 'page', '/v2/launch-calendar.html'),
  ('log_sample', 'record_write', 'product_samples', 'page', '/v2/products.html'),
  ('edit_launch', 'record_write', 'launch_calendar', 'canvas', '/v2/launch-calendar.html');
-- The caller's catalog, as silo_operation_catalog answers it: V is offered nothing.
create function public.silo_operation_catalog(p_surface text) returns table (capability text, runnable boolean)
language sql stable as $$ select c.capability, auth.uid() <> '${V}'::uuid from public.silo_action_capabilities c $$;
create table public.ad_ideas (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, title text not null,
  hook text, angle text, body_draft text, format text, objective text, destination_url text, notes text,
  status text not null default 'idea', source text not null default 'manual', approved_by uuid, created_by uuid default auth.uid(),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.launch_calendar (id uuid primary key default gen_random_uuid(), company_entity_id uuid, title text not null,
  launch_date date not null, launch_type text, details text, notes text, status text not null default 'planned',
  products_unknown_at timestamptz, created_by uuid, archived_at timestamptz);
insert into public.launch_calendar (id, company_entity_id, title, launch_date) values ('${LA}', '${A}', 'Spring Drop', '2027-03-01'), ('${LB}', '${B}', 'Other Drop', '2027-03-01');
create table public.launch_channel_items (id uuid primary key default gen_random_uuid(), company_entity_id uuid, launch_id uuid,
  channel text not null, item_title text not null, scheduled_date date, status text not null default 'planned', owner text, notes text, created_by uuid);
create table public.factories (id uuid primary key default gen_random_uuid(), company_entity_id uuid, factory_name text);
create table public.product_samples (id uuid primary key default gen_random_uuid(), company_entity_id uuid, product_title text not null,
  factory_id uuid, factory_name text, product_type text, collection text, bulk_eta date, notes text, sample_status text not null default 'received');
do $$ declare t text; begin
  foreach t in array array['ad_ideas','launch_calendar','launch_channel_items','factories','product_samples'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy own on public.%I for all to authenticated using (company_entity_id = public.active_company_id()) with check (company_entity_id = public.active_company_id())', t);
    execute format('grant select, insert on public.%I to authenticated', t);
  end loop;
end $$;
grant usage on schema public, auth to authenticated;
grant select on public.silo_action_capabilities to authenticated;
`);
const base = await readFile(new URL('../../supabase/migrations/20261219042000_beacon_field_receipts.sql', import.meta.url), 'utf8');
const fix = await readFile(new URL('../../supabase/migrations/20261219044000_beacon_reviewed_field_save.sql', import.meta.url), 'utf8');
let sql = await readFile(new URL('../../supabase/migrations/20261220010000_beacon_record_create.sql', import.meta.url), 'utf8');
const NAMED = ['anynamed', 'anycompany'].includes(MUT);
let people = await readFile(new URL('../../supabase/migrations/20261223210000_silo_actions_for_named_people.sql', import.meta.url), 'utf8');
if (NAMED) { assert.ok(people.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); people = people.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
else if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
await db.exec(base); await db.exec(fix); await db.exec(sql);
await db.exec(base); await db.exec(fix); await db.exec(sql); await db.exec(people); await db.exec(people);

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await check('pilot is closed by default, cannot be opened by a member, and checks workspace on every save', async () => {
  await as(U, A);
  assert.match(await fails(create, ['create_ad_idea', JSON.stringify({title:'Off'}), R1]) || '', /not available/);
  assert.match(await fails('insert into public.beacon_create_pilot(company_entity_id) values ($1)', [A]) || '', /permission denied/);
  await owner('insert into public.beacon_create_pilot(company_entity_id) values ($1)', [A]);
  await as(U, B);
  for (const cap of ["create_ad_idea","create_marketing_item","create_launch","log_sample"]) {
    assert.equal((await db.query('select public.beacon_create_pilot_' + cap + '() as allowed')).rows[0].allowed, false);
    assert.match(await fails(create, [cap, '{}', R1]) || '', /not available/);
  }
  await as(V, A);
  assert.equal((await db.query('select public.beacon_create_pilot_log_sample() as allowed')).rows[0].allowed, false);
});

await check('a workspace names people one by one: them only, there only, and each action keeps its own gate', async () => {
  const open = async (uid, co, cap = 'create_ad_idea') => { await as(uid, co); return (await db.query('select public.beacon_create_pilot_' + cap + '() as a')).rows[0].a; };
  const name = (meta) => owner('update public.entities set meta = $2 where id = $1', [B, JSON.stringify(meta)]);
  assert.equal(await open(U, B), false, 'nobody is named yet');
  await name({ working_boards: [U] });
  assert.equal(await open(U, B), true);
  assert.equal(await open(V, B), false, 'a colleague who is not named');
  await name({ working_boards: 'on' });
  assert.equal(await open(U, B), false, 'boards for everyone open no actions');
  await name({ working_boards: [V] });
  assert.equal(await open(V, B, 'log_sample'), false, "named, and the action's own gate still refuses");
  await owner("delete from public.beacon_create_pilot");
  assert.equal(await open(V, A), false, 'named in one workspace is nothing in another');
  await owner('insert into public.beacon_create_pilot(company_entity_id) values ($1)', [A]);
  await name({});
});

await check('the four creates are declared on the canvas; log_sample carries the purchasing gate', async () => {
  const rows = await owner(`select capability, catalog_state, gate, inputs ->> 'x-silo-create' c from public.silo_action_capabilities order by 1`);
  const by = Object.fromEntries(rows.map(r => [r.capability, r]));
  for (const cap of ['create_ad_idea', 'create_marketing_item', 'create_launch', 'log_sample']) {
    assert.equal(by[cap].catalog_state, 'canvas', cap); assert.equal(by[cap].c, 'true', cap);
  }
  assert.equal(by.log_sample.gate, 'beacon_create_pilot_log_sample');
  assert.equal(by.edit_launch.c, null);
  // The canvas builds each form from the same declaration the database checks.
  for (const r of await owner(`select capability, inputs from public.silo_action_capabilities where inputs ? 'x-silo-create'`)) {
    const form = createForm(r);
    assert.ok(form, r.capability);
    assert.deepEqual(form.filter(f => f.required).map(f => f.key).sort(), [...r.inputs.required].sort(), r.capability);
    assert.deepEqual(form.map(f => f.key), r.inputs['x-order'], r.capability + ' keeps its declared order');
  }
});

await check('an ad idea is created as the person, with only declared fields and the page\'s fixed values, and receipted', async () => {
  await as(U, A);
  const r = await run('create_ad_idea', { title: '  Dugout reveal  ', hook: 'Before first pitch', format: 'video' }, R1);
  assert.equal(r.created, true); assert.equal(r.title, 'Dugout reveal');
  const [row] = await owner('select company_entity_id, title, hook, format, status, source, created_by from public.ad_ideas where id = $1', [r.id]);
  assert.deepEqual(row, { company_entity_id: A, title: 'Dugout reveal', hook: 'Before first pitch', format: 'video', status: 'idea', source: 'ask_silo', created_by: U });
  const [rc] = await owner('select actor_id, operation, target_table, field, becomes, changes from public.beacon_field_receipts where target_id = $1', [r.id]);
  assert.equal(rc.actor_id, U); assert.equal(rc.operation, 'create_ad_idea'); assert.equal(rc.field, 'title'); assert.equal(rc.becomes, 'Dugout reveal');
  assert.deepEqual(rc.changes.format, { was: null, becomes: 'video' });
});

await check('the same request again returns the first record, not a second one', async () => {
  await as(U, A);
  const r = await run('create_ad_idea', { title: 'Dugout reveal' }, R1);
  assert.equal(r.created, false);
  assert.equal((await owner(`select count(*)::int n from public.ad_ideas`))[0].n, 1);
});

await check('a person whose catalog does not offer it here creates nothing', async () => {
  await as(V, A);
  assert.match(await fails(create, ['create_ad_idea', JSON.stringify({ title: 'Nope' }), R2]) || '', /not available/);
  assert.equal((await owner(`select count(*)::int n from public.ad_ideas where title = 'Nope'`))[0].n, 0);
});

await check('undeclared fields, bad choices, bad dates and missing required fields are refused', async () => {
  await as(U, A);
  const req = () => crypto.randomUUID();
  assert.match(await fails(create, ['create_ad_idea', JSON.stringify({ title: 'X', status: 'live' }), req()]) || '', /not a field/);
  assert.match(await fails(create, ['create_ad_idea', JSON.stringify({ title: 'X', created_by: V }), req()]) || '', /not a field/);
  assert.match(await fails(create, ['create_ad_idea', JSON.stringify({ title: 'X', format: 'billboard' }), req()]) || '', /listed values/);
  assert.match(await fails(create, ['create_ad_idea', JSON.stringify({ hook: 'no title' }), req()]) || '', /Title is required/);
  assert.match(await fails(create, ['create_launch', JSON.stringify({ title: 'L', launch_date: '2027-02-30', products: 'not_known' }), req()]) || '', /must be a date/);
  assert.match(await fails(create, ['create_ad_idea', JSON.stringify({ title: 'X', destination_url: 'javascript:alert(1)' }), req()]) || '', /expected form/);
  assert.match(await fails(create, ['edit_launch', JSON.stringify({ title: 'X' }), req()]) || '', /cannot create/);
  assert.equal((await owner(`select count(*)::int n from public.ad_ideas`))[0].n, 1);
});

await check('a launch asks how its sales will be measured, and "not known yet" is stamped', async () => {
  await as(U, A);
  assert.match(await fails(create, ['create_launch', JSON.stringify({ title: 'Fall Drop', launch_date: '2027-09-01' }), crypto.randomUUID()]) || '', /Products is required/);
  const r = await run('create_launch', { title: 'Fall Drop', launch_date: '2027-09-01', products: 'not_known' }, crypto.randomUUID());
  const [row] = await owner('select company_entity_id, launch_date::text d, products_unknown_at is not null unk, created_by from public.launch_calendar where id = $1', [r.id]);
  assert.deepEqual(row, { company_entity_id: A, d: '2027-09-01', unk: true, created_by: U });
  const r2 = await run('create_launch', { title: 'Winter Drop', launch_date: '2027-12-01', products: 'attach_later' }, crypto.randomUUID());
  assert.equal((await owner('select products_unknown_at from public.launch_calendar where id = $1', [r2.id]))[0].products_unknown_at, null);
});

await check('a marketing item links to a launch in this workspace only', async () => {
  await as(U, A);
  assert.match(await fails(create, ['create_marketing_item', JSON.stringify({ launch: LB, item_title: 'Email', channel: 'email' }), crypto.randomUUID()]) || '', /not in this workspace/);
  assert.match(await fails(create, ['create_marketing_item', JSON.stringify({ launch: 'Spring Drop', item_title: 'Email', channel: 'email' }), crypto.randomUUID()]) || '', /from the list/);
  const r = await run('create_marketing_item', { launch: LA, item_title: 'Launch email', channel: 'email', scheduled_date: '2027-03-01' }, crypto.randomUUID());
  const [row] = await owner('select launch_id, status, scheduled_date::text d from public.launch_channel_items where id = $1', [r.id]);
  assert.deepEqual(row, { launch_id: LA, status: 'planned', d: '2027-03-01' });
});

await check('a sample copies the chosen factory\'s name, as the page does', async () => {
  const [{ id: F }] = await owner(`insert into public.factories (company_entity_id, factory_name) values ($1, 'Acme Knits') returning id`, [A]);
  await as(U, A);
  const r = await run('log_sample', { product_title: 'Coop Hoodie', factory: F, bulk_eta: '2027-04-01' }, crypto.randomUUID());
  const [row] = await owner('select factory_id, factory_name, sample_status from public.product_samples where id = $1', [r.id]);
  assert.deepEqual(row, { factory_id: F, factory_name: 'Acme Knits', sample_status: 'received' });
});

await check('a direct insert of a create receipt without the record is refused', async () => {
  await as(U, A);
  assert.match(await fails(`insert into public.beacon_field_receipts (company_entity_id, actor_id, operation, target_table, target_id, field, becomes, request_id)
    values ($1, $2, 'create_launch', 'launch_calendar', $3, 'title', 'Spring Drop', $4)`, [A, U, LA, crypto.randomUUID()]) || '', /only with the change/);
});

console.log(`${passed} passed${MUT ? ` (mutation ${MUT} survived!)` : ''}`);
if (MUT) process.exit(1);
