// 20261220030000 on real PostgreSQL (PGlite): the canvas edit review changes
// declared columns of one record as the person, only where their catalog
// offers the row, only if the record still holds what they reviewed and still
// meets the row's conditions (a draft is still a draft), with a receipt.
//
// Mutations (BEACON_EDIT_MUTATION=<name>; CI requires each to FAIL):
//   norun        the caller's catalog is not consulted
//   undeclared   a field the row does not declare is changed
//   noexpect     a record changed since review is overwritten
//   nowhere      a record that no longer meets the row's conditions is changed
//   noreplay     a retried request saves twice
//   norls        a refused update is reported as saved
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { editForm } from '../../v2/beacon-record-edit.mjs';

const MUT = process.env.BEACON_EDIT_MUTATION || '';
const MUTS = {
  norun: ["  if v_runnable is not true then\n    raise exception 'This action is not available", "  if false then\n    raise exception 'This action is not available"],
  undeclared: ["    if not (v_props ? v_key) then\n      raise exception 'That is not a field of this record.'", "    if false then\n      raise exception 'That is not a field of this record.'"],
  noexpect: ["    if (v_old -> v_key) is distinct from (p_expect -> v_key) then return null; end if;", "    null;"],
  nowhere: ["    v_where := v_where || format(' and t.%I::text = %L', v_set.key, v_set.value);", "    null;"],
  noreplay: ["   where r.actor_id = auth.uid() and r.request_id = p_request;\n  if found then\n    if v_prior.operation is distinct from p_capability or v_prior.target_id", "   where false;\n  if found then\n    if v_prior.operation is distinct from p_capability or v_prior.target_id"],
  norls: ["  if v_new is null then return null; end if;", "  if v_new is null then return jsonb_build_object('saved', true); end if;"],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';   // manages the program
const R = 'aaaaaaaa-0000-4000-8000-000000000002';   // reads only (RLS refuses the update)
const V = 'aaaaaaaa-0000-4000-8000-000000000003';   // catalog offers nothing
const D1 = 'dddddddd-0000-4000-8000-000000000001';
const D2 = 'dddddddd-0000-4000-8000-000000000002';  // already exported
const DB_ = 'dddddddd-0000-4000-8000-00000000000b'; // other workspace
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)', ['test.uid', uid, 'test.company', company]);
  await db.exec('set role authenticated;');
};
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const edit = 'select public.beacon_edit_record($1, $2::uuid, $3::jsonb, $4::jsonb, $5::uuid) as r';
const run = async (id, values, expect, req = crypto.randomUUID()) =>
  (await db.query(edit, ['rewrite_outreach_draft', id, JSON.stringify(values), JSON.stringify(expect), req])).rows[0].r;
const owner = async (sql, params = []) => { await db.exec('reset role;'); return (await db.query(sql, params)).rows; };
const body = async (id) => (await owner('select body from public.affiliate_outreach_drafts where id = $1', [id]))[0].body;

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select true $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table public.silo_action_capabilities (capability text primary key, suite text, label text, service_kind text, service_ref text,
  catalog_state text, active boolean not null default false, mcp_aliases text[] not null default '{}',
  inputs jsonb not null default '{"type":"object"}', service_args jsonb not null default '{}', gate text, page_href text,
  exposure jsonb not null default '{"canvas":true,"mcp":true,"background":true}');
insert into public.silo_action_capabilities (capability, suite, label, service_kind, service_ref, catalog_state, page_href, mcp_aliases) values
  ('edit_outreach_draft', 'affiliates', 'Create, edit or delete an outreach batch or draft', 'record_write', 'affiliate_outreach_drafts', 'page', '/v2/affiliates/index.html', '{edit_draft}'),
  ('create_ad_idea', 'marketing', 'Create an ad idea', 'record_write', 'ad_ideas', 'page', '/v2/ad-studio.html', '{}'),
  ('create_marketing_item', 'marketing', 'x', 'record_write', 'launch_channel_items', 'page', null, '{}'),
  ('create_launch', 'marketing', 'x', 'record_write', 'launch_calendar', 'page', null, '{}'),
  ('log_sample', 'purchasing', 'x', 'record_write', 'product_samples', 'page', null, '{}');
create function public.silo_operation_catalog(p_surface text) returns table (capability text, runnable boolean)
language plpgsql stable as $$ begin return query select c.capability, auth.uid() <> '${V}'::uuid and (c.gate is null or c.gate not like 'beacon_create_pilot_%' or public.beacon_create_pilot_for_me()) from public.silo_action_capabilities c; end $$;
create table public.affiliate_outreach_drafts (id uuid primary key, company_entity_id uuid not null, subject text, body text,
  recipient_email text, recipient_handle text, state text not null default 'draft', changed_by uuid, updated_at timestamptz not null default now());
insert into public.affiliate_outreach_drafts (id, company_entity_id, subject, body, recipient_email, state) values
  ('${D1}', '${A}', 'Partner with us', 'Hi {name}, long rambling note.', 'c@example.com', 'draft'),
  ('${D2}', '${A}', 'Old note', 'Sent already.', 'd@example.com', 'exported'),
  ('${DB_}', '${B}', 'Other co', 'Theirs.', 'e@example.com', 'draft');
alter table public.affiliate_outreach_drafts enable row level security;
create policy read_own on public.affiliate_outreach_drafts for select to authenticated using (company_entity_id = public.active_company_id());
create policy manage on public.affiliate_outreach_drafts for update to authenticated
  using (company_entity_id = public.active_company_id() and auth.uid() <> '${R}'::uuid)
  with check (company_entity_id = public.active_company_id());
create table public.ad_ideas (id uuid primary key default gen_random_uuid(), company_entity_id uuid);
create table public.launch_channel_items (id uuid primary key default gen_random_uuid(), company_entity_id uuid);
create table public.launch_calendar (id uuid primary key default gen_random_uuid(), company_entity_id uuid);
create table public.product_samples (id uuid primary key default gen_random_uuid(), company_entity_id uuid);
grant usage on schema public, auth to authenticated;
grant select, update on public.affiliate_outreach_drafts to authenticated;
grant select on public.silo_action_capabilities to authenticated;
`);
const read = (f) => readFile(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8');
const base = await read('20261219042000_beacon_field_receipts.sql');
const fix = await read('20261219044000_beacon_reviewed_field_save.sql');
const create = await read('20261220010000_beacon_record_create.sql');
let sql = await read('20261220030000_beacon_record_edit.sql');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
for (let i = 0; i < 2; i++) { await db.exec(base); await db.exec(fix); await db.exec(create); await db.exec(sql); }
await owner('insert into public.beacon_create_pilot (company_entity_id) values ($1)', [A]);

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };
const seen = { subject: 'Partner with us', body: 'Hi {name}, long rambling note.' };

await check('the rewrite row is its own canvas row, off the MCP, gated by the pilot; the broad page row is untouched', async () => {
  const rows = await owner(`select capability, catalog_state, gate, exposure, mcp_aliases, inputs from public.silo_action_capabilities where capability in ('rewrite_outreach_draft', 'edit_outreach_draft') order by 1`);
  const [page, rw] = rows;
  assert.equal(page.catalog_state, 'page');
  assert.deepEqual([rw.catalog_state, rw.gate, rw.exposure.mcp, rw.mcp_aliases], ['canvas', 'beacon_create_pilot_rewrite_outreach_draft', false, []]);
  const form = editForm(rw);
  assert.deepEqual(form.fields.map(f => f.key), ['subject', 'body']);
  assert.equal(form.target.find_by, 'subject');
});

await check('a rewrite saves subject and message as the person, stamps who changed it, and keeps a receipt of before and after', async () => {
  await as(U, A);
  const r = await run(D1, { subject: 'Quick idea', body: 'Hi {name}, short note.' }, seen);
  assert.equal(r.saved, true);
  const [row] = await owner('select subject, body, state, changed_by from public.affiliate_outreach_drafts where id = $1', [D1]);
  assert.deepEqual(row, { subject: 'Quick idea', body: 'Hi {name}, short note.', state: 'draft', changed_by: U });
  const [rc] = await owner('select operation, field, was, becomes, changes from public.beacon_field_receipts where target_id = $1', [D1]);
  assert.deepEqual([rc.operation, rc.field, rc.was, rc.becomes], ['rewrite_outreach_draft', 'subject', 'Partner with us', 'Quick idea']);
  assert.deepEqual(rc.changes.body, { was: 'Hi {name}, long rambling note.', becomes: 'Hi {name}, short note.' });
});

await check('a record changed since review is left alone', async () => {
  await as(U, A);
  assert.equal(await run(D1, { body: 'Overwrite' }, { body: 'Hi {name}, long rambling note.' }), null);
  assert.equal(await body(D1), 'Hi {name}, short note.');
});

await check('a draft that is no longer a draft, or in another workspace, is never changed', async () => {
  await as(U, A);
  assert.equal(await run(D2, { body: 'Rewrite' }, { body: 'Sent already.' }), null);
  assert.equal(await body(D2), 'Sent already.');
  assert.equal(await run(DB_, { body: 'Rewrite' }, { body: 'Theirs.' }), null);
  assert.equal(await body(DB_), 'Theirs.');
});

await check('a member the table refuses gets nothing saved and no receipt', async () => {
  await as(R, A);
  assert.equal(await run(D1, { body: 'Mine now' }, { body: 'Hi {name}, short note.' }), null);
  assert.equal(await body(D1), 'Hi {name}, short note.');
});

await check('a person the catalog does not offer it to, or outside the pilot, saves nothing', async () => {
  await as(V, A);
  assert.match(await fails(edit, ['rewrite_outreach_draft', D1, '{"body":"x"}', '{"body":"Hi {name}, short note."}', crypto.randomUUID()]) || '', /not available/);
  await as(U, B);
  assert.match(await fails(edit, ['rewrite_outreach_draft', DB_, '{"body":"x"}', '{"body":"Theirs."}', crypto.randomUUID()]) || '', /not available/);
  assert.equal(await body(D1), 'Hi {name}, short note.');
});

await check('only declared fields, each checked; the state, recipient or company can never be set', async () => {
  await as(U, A);
  const cur = { body: 'Hi {name}, short note.' };
  for (const [values, expect] of [[{ state: 'approved' }, {}], [{ body: 'x', recipient_email: 'evil@example.com' }, cur], [{ body: 'x' }, { body: cur.body, state: 'draft' }]])
    assert.match(await fails(edit, ['rewrite_outreach_draft', D1, JSON.stringify(values), JSON.stringify(expect), crypto.randomUUID()]) || '', /not a field/);
  assert.match(await fails(edit, ['rewrite_outreach_draft', D1, '{"body":"  "}', JSON.stringify(cur), crypto.randomUUID()]) || '', /Message is required/);
  assert.match(await fails(edit, ['rewrite_outreach_draft', D1, '{"body":"x"}', '{}', crypto.randomUUID()]) || '', /Review the record/);
  assert.match(await fails(edit, ['rewrite_outreach_draft', D1, JSON.stringify({ body: 'x'.repeat(20001) }), JSON.stringify(cur), crypto.randomUUID()]) || '', /too long/);
  assert.match(await fails(edit, ['create_ad_idea', D1, '{"title":"x"}', '{"title":null}', crypto.randomUUID()]) || '', /cannot edit/);
});

await check('the same request again returns its first answer and saves nothing more', async () => {
  await as(U, A);
  const req = crypto.randomUUID();
  const r1 = await run(D1, { body: 'Second pass.' }, { body: 'Hi {name}, short note.' }, req);
  assert.equal(r1.saved, true);
  const r2 = await run(D1, { body: 'Third pass.' }, { body: 'Second pass.' }, req);
  assert.equal(r2.saved, false);
  assert.equal(await body(D1), 'Second pass.');
});

console.log(`${passed} passed${MUT ? ` (mutation ${MUT} survived!)` : ''}`);
if (MUT) process.exit(1);
