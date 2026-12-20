// 20261220040000 on real PostgreSQL (PGlite): every page action of a
// workspace member runs from SILO's canvas after the person's review, as that
// person (RLS, grants and the function's own checks decide), and nothing
// beyond a member's own actions ever gets in.
//
// Mutations (BEACON_EVERY_MUTATION=<name>; CI requires each to FAIL):
//   norun         the caller's catalog is not consulted by the run review
//   platform      a function that checks platform admin is declared and runs
//   secret        a function taking a token is declared
//   internal      a SILO internal table can be saved
//   notworkspace  a picked record from another workspace is accepted
//   noexpect      an edit overwrites a record changed since review
//   noclear       an edit that empties a field leaves it as it was
//   delname       a delete removes a record whose name changed since review
//   norls         an RLS-refused edit is reported as saved
//   noreplay      a retried create saves twice
//   pilot         a new canvas row is not put behind the Test Company pilot
//   allcolumns    a record review offers every writable column, not the page's fields
//   nowhere       a delete ignores the page's condition (a draft PO is still a draft)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_EVERY_MUTATION || '';
const MUTS = {
  norun: ["    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';\n  end if;\n  select c.* into v_cap from public.silo_action_capabilities c where c.capability = p_capability;\n  if v_cap.service_kind is distinct from 'rpc'",
          "    null;\n  end if;\n  select c.* into v_cap from public.silo_action_capabilities c where c.capability = p_capability;\n  if v_cap.service_kind is distinct from 'rpc'"],
  platform: ["    if v_fn.prosrc ~* 'platform_admin' then return 'a platform action'; end if;", "    null;"],
  secret: ["      return 'takes a secret';", "      null;"],
  internal: ["    return 'a SILO internal';\n  end if;\n  if p_kind = 'rpc' then", "    null;\n  end if;\n  if p_kind = 'rpc' then"],
  notworkspace: ["      if not v_found then\n        raise exception 'That % is not in this workspace.'", "      if false then\n        raise exception 'That % is not in this workspace.'"],
  noexpect: ["      if (v_old ->> v_key) is distinct from (p_expect ->> v_key) then return null; end if;", "      null;"],
  delname: ["and t.%I::text is not distinct from ($3 ->> %L)%s returning to_jsonb(t)',\n                   v_table, v_name, v_name, v_where)", "and %L = %L%s returning to_jsonb(t)',\n                   v_table, v_name, v_name, v_where)"],
  norls: ["    -- An RLS-refused UPDATE changes zero rows and raises nothing.\n    if v_new is null then return null; end if;", "    if v_new is null then return jsonb_build_object('saved', true); end if;"],
  noreplay: ["   where r.actor_id = auth.uid() and r.request_id = p_request;\n  if found then\n    if v_prior.operation is distinct from p_capability or (p_mode", "   where false;\n  if found then\n    if v_prior.operation is distinct from p_capability or (p_mode"],
  pilot: ["     set service_args = c.service_args || jsonb_build_object('beacon_pilot_previous_gate', c.gate), gate = v_fn\n   where c.capability = p_cap", "     set service_args = c.service_args\n   where c.capability = p_cap"],
  allcolumns: ["      continue when not (v_form -> 'properties' ? v_key);\n      v_props := v_props || jsonb_build_object(v_key, v_form #> array['properties', v_key]);", "      null;\n    end loop;\n    v_props := v_form -> 'properties';\n    for v_key in select 1 where false loop"],
  noclear: ["      if v_val is not null and p_inputs -> 'x-clear' = 'true'::jsonb then", "      if false then"],
  nowhere: ["    v_where := v_where || format(' and t.%I::text = %L', v_set.key, v_set.value);\n  end loop;\n\n  if p_mode = 'delete' then", "    null;\n  end loop;\n\n  if p_mode = 'delete' then"],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';   // the pilot workspace
const B = '22222222-2222-4222-8222-222222222222';   // not in the pilot
const U = 'aaaaaaaa-0000-4000-8000-000000000001';   // member who manages products
const R = 'aaaaaaaa-0000-4000-8000-000000000002';   // reads only (RLS refuses writes)
const V = 'aaaaaaaa-0000-4000-8000-000000000003';   // catalog offers nothing
const L1 = 'cccccccc-0000-4000-8000-000000000001';
const LB = 'cccccccc-0000-4000-8000-00000000000b';  // other workspace
const P1 = 'dddddddd-0000-4000-8000-000000000001';  // a draft PO
const P2 = 'dddddddd-0000-4000-8000-000000000002';  // an approved PO
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)', ['test.uid', uid, 'test.company', company]);
  await db.exec('set role authenticated;');
};
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const owner = async (sql, params = []) => { await db.exec('reset role;'); return (await db.query(sql, params)).rows; };
const SAVE = 'select public.beacon_save_record($1, $2, $3::uuid, $4::jsonb, $5::jsonb, $6::uuid) as r';
const save = async (cap, mode, id, values, expect, req = crypto.randomUUID()) =>
  (await db.query(SAVE, [cap, mode, id, values == null ? null : JSON.stringify(values), expect == null ? null : JSON.stringify(expect), req])).rows[0].r;
const CALL = 'select public.beacon_call($1, $2::jsonb, $3::uuid) as r';
const call = async (cap, args, req = null) => (await db.query(CALL, [cap, JSON.stringify(args), req])).rows[0].r;

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select auth.uid() <> '${R}'::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table public.silo_action_capabilities (capability text primary key, suite text, label text, service_kind text, service_ref text,
  catalog_state text, active boolean not null default false, mcp_aliases text[] not null default '{}', safeguards text[] not null default '{}',
  inputs jsonb not null default '{"type":"object"}', service_args jsonb not null default '{}', gate text, page_href text,
  exposure jsonb not null default '{"canvas":true,"mcp":true,"background":true}');
create function public.silo_operation_catalog(p_surface text) returns table (capability text, runnable boolean)
language plpgsql stable as $$
declare r record; ok boolean;
begin
  for r in select * from public.silo_action_capabilities loop
    ok := true;
    if r.gate is not null then execute format('select coalesce(public.%I(), false)', r.gate) into ok; end if;
    capability := r.capability;
    runnable := ok and auth.uid() <> '${V}'::uuid and r.catalog_state = 'canvas' and cardinality(r.safeguards) = 0;
    return next;
  end loop;
end $$;

-- Workspace tables, with RLS as their pages rely on.
create table public.launch_calendar (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, title text);
insert into public.launch_calendar values ('${L1}', '${A}', 'Spring drop'), ('${LB}', '${B}', 'Theirs');
create table public.product_tracker (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  product_title text not null, notes text, launch_id uuid references public.launch_calendar(id), expected_units integer, is_live boolean default false,
  cost_override numeric, access_token text, created_by uuid, updated_at timestamptz not null default now(), created_at timestamptz not null default now());
create table public.po_headers (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, po_name text, status text);
insert into public.po_headers values ('${P1}', '${A}', 'PO-1', 'Draft'), ('${P2}', '${A}', 'PO-2', 'Approved');
create table public.ad_ideas (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, title text not null,
  hook text, notes text, status text default 'idea', live_ad_ids text[]);
do $t$ declare t text; begin
  foreach t in array array['product_tracker', 'po_headers', 'ad_ideas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy rd on public.%I for select to authenticated using (company_entity_id = public.active_company_id())', t);
    execute format('create policy ins on public.%I for insert to authenticated with check (company_entity_id = public.active_company_id() and auth.uid() <> %L::uuid)', t, '${R}');
    execute format('create policy upd on public.%I for update to authenticated using (company_entity_id = public.active_company_id() and auth.uid() <> %L::uuid)', t, '${R}');
    execute format('create policy del on public.%I for delete to authenticated using (company_entity_id = public.active_company_id() and auth.uid() <> %L::uuid)', t, '${R}');
  end loop; end $t$;
create table public.entity_memberships (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, role text);
alter table public.entity_memberships enable row level security;
create policy anyone on public.entity_memberships for all to authenticated using (true) with check (true);
create table public.platform_plans (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, name text);
create function public.is_platform_admin() returns boolean language sql stable as $$ select false $$;
alter table public.platform_plans enable row level security;
create policy pa on public.platform_plans for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create table public.payment_requests (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, title text);

-- Functions, as pages call them.
create function public.affiliate_content_decide(p_ids uuid[], p_decision text) returns jsonb language sql
  as $$ select jsonb_build_object('n', cardinality(p_ids), 'decision', p_decision, 'by', auth.uid()) $$;
create function public.beacon_save_po_draft_lines(p_company_id uuid, p_request_id uuid, p_lines jsonb, p_notes text default null) returns jsonb
  language sql as $$ select jsonb_build_object('company', p_company_id, 'request', p_request_id, 'lines', p_lines, 'notes', p_notes) $$;
create function public.delete_launch_if_empty(p_launch_id uuid) returns json language plpgsql
  as $$ begin perform 1 from public.launch_calendar l where l.id = p_launch_id; return json_build_object('deleted', p_launch_id); end $$;
create function public.platform_set_plan(p_plan text) returns void language plpgsql
  as $$ begin if not public.is_platform_admin() then raise exception 'no'; end if; end $$;
create function public.silo_mcp_connection_save(p_label text, p_auth_token text) returns uuid language sql as $$ select gen_random_uuid() $$;
create function public.connect_thing(p_label text, p_auth_token text) returns uuid language sql as $$ select gen_random_uuid() $$;
create function public.po_status_options_ensure() returns void language sql as $$ select $$;
create function public.po_status_options_ensure(p_company uuid) returns void language sql as $$ select $$;
revoke all on function public.po_status_options_ensure(uuid) from public;

insert into public.silo_action_capabilities (capability, suite, label, service_kind, service_ref, catalog_state, gate, safeguards) values
  ('edit_product_tracker', 'Product', 'Create, edit or delete a product tracker row', 'record_write', 'product_tracker', 'page', null, '{}'),
  ('delete_draft_po', 'Purchasing', 'Delete a draft PO', 'record_write', 'po_headers', 'page', null, '{}'),
  ('edit_ad_idea', 'Marketing', 'Edit an ad idea', 'record_write', 'ad_ideas', 'page', null, '{}'),
  ('link_ad_idea_live_ads', 'Marketing', 'Link an ad idea to its live ads', 'record_write', 'ad_ideas', 'page', null, '{}'),
  ('log_sample', 'Purchasing', 'Log a sample', 'record_write', 'product_tracker', 'page', null, '{}'),
  ('edit_member', 'Admin', 'Edit a member', 'record_write', 'entity_memberships', 'page', null, '{}'),
  ('edit_plan', 'Admin', 'Edit a plan', 'record_write', 'platform_plans', 'page', null, '{}'),
  ('decide_affiliate_content', 'Affiliates', 'Decide content', 'rpc', 'affiliate_content_decide', 'page', null, '{}'),
  ('draft_pos_from_demand', 'Purchasing', 'Draft POs', 'rpc', 'beacon_save_po_draft_lines', 'page', 'po_builder_can_write', '{}'),
  ('delete_empty_launch', 'Launch', 'Delete an empty launch', 'rpc', 'delete_launch_if_empty', 'page', null, '{}'),
  ('set_plan', 'Admin', 'Set the plan', 'rpc', 'platform_set_plan', 'page', null, '{}'),
  ('connect_app', 'Admin', 'Connect an app', 'rpc', 'silo_mcp_connection_save', 'page', null, '{}'),
  ('connect_thing', 'Admin', 'Connect a thing', 'rpc', 'connect_thing', 'page', null, '{}'),
  ('setup_po_steps', 'Purchasing', 'Set up PO steps', 'rpc', 'po_status_options_ensure', 'page', null, '{}'),
  ('confirm_receiving', 'Purchasing', 'Confirm receiving', 'rpc', 'delete_launch_if_empty', 'page', null, '{reviewed draft re-check}'),
  ('work_while_away', 'Today', 'Work while away', 'rpc', 'delete_launch_if_empty', 'page', null, '{}'),
  ('notify_payment_request', 'AP', 'Tell the approver', 'edge', 'payment-request-notify', 'page', null, '{}'),
  ('send_customer_invoice', 'AR', 'Send an invoice', 'edge', 'stripe-invoice', 'page', null, '{}');
grant usage on schema public, auth to authenticated;
grant select on public.silo_action_capabilities, public.launch_calendar, public.payment_requests to authenticated;
grant select, insert, update, delete on public.product_tracker, public.po_headers, public.ad_ideas, public.entity_memberships, public.platform_plans to authenticated;
revoke insert (access_token), update (access_token) on public.product_tracker from authenticated;
`);
const read = (f) => readFile(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8');
const pre = [await read('20261219042000_beacon_field_receipts.sql'), await read('20261219044000_beacon_reviewed_field_save.sql'),
  await read('20261220010000_beacon_record_create.sql'), await read('20261220030000_beacon_record_edit.sql')];
let sql = await read('20261220040000_beacon_every_action.sql');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
for (const f of pre) await db.exec(f);
for (let i = 0; i < 2; i++) await db.exec(sql);
await owner('insert into public.beacon_create_pilot (company_entity_id) values ($1)', [A]);
const row = async (cap) => (await owner('select * from public.silo_action_capabilities where capability = $1', [cap]))[0];

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await check('member actions are declared from their page\'s own save or function; platform, internal, secret, owed and undeclared rows stay pages', async () => {
  const states = Object.fromEntries((await owner('select capability, catalog_state from public.silo_action_capabilities')).map((r) => [r.capability, r.catalog_state]));
  for (const c of ['edit_product_tracker', 'delete_draft_po', 'edit_ad_idea', 'decide_affiliate_content', 'draft_pos_from_demand', 'delete_empty_launch',
                   'setup_po_steps', 'notify_payment_request', 'send_customer_invoice']) assert.equal(states[c], 'canvas', c);
  for (const c of ['edit_member', 'edit_plan', 'set_plan', 'connect_app', 'connect_thing', 'confirm_receiving', 'work_while_away', 'link_ad_idea_live_ads'])
    assert.equal(states[c], 'page', c);
  const pt = await row('edit_product_tracker');
  assert.deepEqual(pt.inputs['x-silo-modes'], ['create', 'edit', 'delete']);
  assert.deepEqual(pt.inputs['x-order'], ['product_title', 'expected_units', 'launch_id', 'is_live', 'notes'], 'only the page\'s fields, in its order');
  assert.equal('cost_override' in pt.inputs.properties, false, 'a column the page never saves is not offered');
  assert.deepEqual(pt.inputs.properties.launch_id['x-record'], { table: 'launch_calendar', find_by: 'title', column: 'launch_id' });
  assert.deepEqual(pt.inputs.required, ['product_title']);
  const idea = await row('edit_ad_idea');
  assert.deepEqual(Object.keys(idea.inputs.properties).sort(), ['hook', 'notes', 'title'], 'an idea\'s status (going live needs its ads) is not offered');
  const po = await row('draft_pos_from_demand');
  assert.deepEqual(po.inputs['x-auto'], { p_company_id: 'company', p_request_id: 'request' });
  assert.deepEqual(Object.keys(po.inputs.properties).sort(), ['p_lines', 'p_notes']);
  assert.equal((await row('delete_empty_launch')).inputs.properties.p_launch_id['x-record'].table, 'launch_calendar');
});

await check('every new canvas row is behind the Test Company pilot, chained to its own gate', async () => {
  for (const c of ['edit_product_tracker', 'delete_draft_po', 'decide_affiliate_content', 'notify_payment_request']) {
    const r = await row(c);
    assert.equal(r.gate, 'beacon_create_pilot_' + c, c);
  }
  assert.equal((await row('draft_pos_from_demand')).service_args.beacon_pilot_previous_gate, 'po_builder_can_write');
  await as(U, B);
  assert.match(await fails(CALL, ['delete_empty_launch', JSON.stringify({ p_launch_id: LB }), null]) || '', /not available/);
  assert.match(await fails(SAVE, ['edit_product_tracker', 'create', null, '{"product_title":"x"}', null, crypto.randomUUID()]) || '', /not available/);
  assert.match(await fails('select public.beacon_edge_request($1, $2::jsonb)', ['send_customer_invoice', '{"invoice_id":"in_1"}']) || '', /not available/);
  await as(R, A);
  assert.match(await fails(CALL, ['draft_pos_from_demand', JSON.stringify({ p_lines: [] }), null]) || '', /not available/, 'the row\'s own gate still applies');
});

await check('a person runs a SILO function as themselves, with arrays and lines passed as reviewed and the workspace filled by SILO', async () => {
  await as(U, A);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  assert.deepEqual((await call('decide_affiliate_content', { p_ids: ids, p_decision: 'approve' })).result, { n: 2, decision: 'approve', by: U });
  const req = crypto.randomUUID();
  const out = (await call('draft_pos_from_demand', { p_lines: [{ sku: 'X', qty: 4 }] }, req)).result;
  assert.deepEqual(out, { company: A, request: req, lines: [{ sku: 'X', qty: 4 }], notes: null });
  assert.match(await fails(CALL, ['draft_pos_from_demand', JSON.stringify({ p_company_id: B, p_lines: [] }), null]) || '', /not a field/);
  assert.equal((await call('setup_po_steps', {})).result, null);
});

await check('a picked record must be in the person\'s workspace', async () => {
  await as(U, A);
  assert.deepEqual((await call('delete_empty_launch', { p_launch_id: L1 })).result, { deleted: L1 });
  assert.match(await fails(CALL, ['delete_empty_launch', JSON.stringify({ p_launch_id: LB }), null]) || '', /not in this workspace/);
});

await check('the run review refuses whatever the catalog does not offer, and every page-only, platform or internal row', async () => {
  await as(V, A);
  assert.match(await fails(CALL, ['delete_empty_launch', JSON.stringify({ p_launch_id: L1 }), null]) || '', /not available/);
  await as(U, A);
  for (const c of ['set_plan', 'connect_app', 'connect_thing', 'confirm_receiving', 'work_while_away'])
    assert.match(await fails(CALL, [c, '{}', null]) || '', /not available|cannot run/, c);
  // Even a row switched to canvas by hand cannot run a platform function or take a secret.
  await owner(`update public.silo_action_capabilities set catalog_state = 'canvas', inputs = '{"x-silo-call":true,"properties":{"p_plan":{"type":"string"}}}' where capability = 'set_plan'`);
  await owner(`update public.silo_action_capabilities set catalog_state = 'canvas', inputs = '{"x-silo-call":true,"properties":{"p_label":{"type":"string"}}}' where capability = 'connect_thing'`);
  await as(U, A);
  assert.match(await fails(CALL, ['set_plan', '{"p_plan":"free"}', null]) || '', /cannot run/);
  assert.match(await fails(CALL, ['connect_thing', '{"p_label":"x"}', null]) || '', /cannot run/);
});

let made;
await check('a create saves the page\'s fields as the person, in their workspace, stamped as the page stamps it, with a receipt; a retry returns the first record', async () => {
  await owner(`update public.silo_action_capabilities set inputs = inputs || '{"x-fixed":{"create":{"created_by":"$me"}}}' where capability = 'edit_product_tracker'`);
  await as(U, A);
  const req = crypto.randomUUID();
  made = await save('edit_product_tracker', 'create', null, { product_title: 'Bundle hats', expected_units: '250', launch_id: L1, is_live: 'false' }, null, req);
  assert.equal(made.saved, true);
  const [r] = await owner('select company_entity_id, product_title, expected_units, launch_id, is_live, created_by from public.product_tracker where id = $1', [made.id]);
  assert.deepEqual([r.company_entity_id, r.product_title, r.expected_units, r.launch_id, r.is_live, r.created_by], [A, 'Bundle hats', 250, L1, false, U]);
  const again = await save('edit_product_tracker', 'create', null, { product_title: 'Bundle hats' }, null, req);
  assert.equal(again.saved, false);
  assert.equal((await owner('select count(*)::int n from public.product_tracker'))[0].n, 1);
  assert.equal((await owner('select count(*)::int n from public.beacon_field_receipts where target_id = $1', [made.id]))[0].n, 1);
});

await check('only the page\'s fields; required, numbers and linked records checked', async () => {
  await as(U, A);
  for (const [values, re] of [[{ product_title: 'x', access_token: 'leak' }, /not a field/], [{ product_title: 'x', company_entity_id: B }, /not a field/],
                              [{ product_title: 'x', cost_override: '1' }, /not a field/], [{ product_title: 'x', created_by: V }, /not a field/],
                              [{ notes: 'no title' }, /Product Title is required/], [{ product_title: 'x', expected_units: 'lots' }, /must be a number/],
                              [{ product_title: 'x', launch_id: LB }, /not in this workspace/]])
    assert.match(await fails(SAVE, ['edit_product_tracker', 'create', null, JSON.stringify(values), null, crypto.randomUUID()]) || '', re, JSON.stringify(values));
});

await check('an edit changes only what the person reviewed, and only if the record still holds it', async () => {
  await as(U, A);
  const r = await save('edit_product_tracker', 'edit', made.id, { notes: 'Lead with the cap' }, { notes: null });
  assert.equal(r.saved, true);
  assert.equal(await save('edit_product_tracker', 'edit', made.id, { notes: 'Overwrite' }, { notes: 'stale' }), null);
  assert.equal((await owner('select notes from public.product_tracker where id = $1', [made.id]))[0].notes, 'Lead with the cap');
  assert.match(await fails(SAVE, ['edit_product_tracker', 'edit', made.id, '{"notes":"x"}', '{}', crypto.randomUUID()]) || '', /Review the record/);
  // Clearing a field the person emptied: alone, and alongside another edit.
  const notes = async () => (await owner('select notes, expected_units from public.product_tracker where id = $1', [made.id]))[0];
  assert.equal((await save('edit_product_tracker', 'edit', made.id, { notes: null }, { notes: 'Lead with the cap' })).saved, true);
  assert.equal((await notes()).notes, null, 'an emptied field is cleared, not dropped');
  await save('edit_product_tracker', 'edit', made.id, { notes: 'Back' }, { notes: null });
  const units = (await notes()).expected_units;
  const both = await save('edit_product_tracker', 'edit', made.id, { notes: '', expected_units: '40' }, { notes: 'Back', expected_units: units == null ? null : String(units) });
  assert.equal(both.saved, true);
  assert.deepEqual(await notes(), { notes: null, expected_units: 40 }, 'cleared alongside another edit');
  await save('edit_product_tracker', 'edit', made.id, { notes: 'Lead with the cap' }, { notes: null });
  // A create or a call never turns an empty value into a null write.
  assert.match(await fails(SAVE, ['edit_product_tracker', 'create', null, '{"product_title":null}', null, crypto.randomUUID()]) || '', /required/);
});

await check('a member the table refuses saves nothing, and is told so', async () => {
  await as(R, A);
  assert.equal(await save('edit_product_tracker', 'edit', made.id, { notes: 'mine' }, { notes: 'Lead with the cap' }), null);
  assert.match(await fails(SAVE, ['edit_product_tracker', 'create', null, '{"product_title":"mine"}', null, crypto.randomUUID()]) || '', /row-level security/);
  assert.equal((await owner('select notes from public.product_tracker where id = $1', [made.id]))[0].notes, 'Lead with the cap');
});

await check('a delete removes only the record by the name the person saw, only in a mode the row offers, only while the page\'s condition holds', async () => {
  await as(U, A);
  assert.match(await fails(SAVE, ['delete_draft_po', 'edit', P1, '{"po_name":"x"}', '{"po_name":"PO-1"}', crypto.randomUUID()]) || '', /cannot save/);
  assert.equal(await save('delete_draft_po', 'delete', P2, null, { po_name: 'PO-2' }), null, 'an approved PO is not a draft');
  assert.equal(await save('delete_draft_po', 'delete', P1, null, { po_name: 'Renamed' }), null);
  assert.equal((await save('delete_draft_po', 'delete', P1, null, { po_name: 'PO-1' })).saved, true);
  assert.deepEqual((await owner('select po_name from public.po_headers order by 1')).map((r) => r.po_name), ['PO-2']);
  assert.equal((await save('edit_product_tracker', 'delete', made.id, null, { product_title: 'Bundle hats' })).saved, true);
});

await check('a SILO internal or platform table cannot be saved, even if a row points at it', async () => {
  await owner(`update public.silo_action_capabilities set catalog_state = 'canvas', inputs = '{"x-silo-record":true,"x-silo-modes":["create"],"properties":{"role":{"type":"string"}},"x-target":{"find_by":"role"}}' where capability in ('edit_member', 'edit_plan')`);
  await as(U, A);
  for (const c of ['edit_member', 'edit_plan'])
    assert.match(await fails(SAVE, [c, 'create', null, '{"role":"owner_admin"}', null, crypto.randomUUID()]) || '', /cannot save/, c);
  assert.equal((await owner('select count(*)::int n from public.entity_memberships'))[0].n, 0);
});

await check('an edge action returns the page\'s own body for the person\'s session, with the page\'s fixed values winning', async () => {
  await owner(`insert into public.payment_requests values ('eeeeeeee-0000-4000-8000-000000000001', '${A}', 'Freight bill')`);
  await as(U, A);
  const r = (await db.query('select public.beacon_edge_request($1, $2::jsonb) as r', ['send_customer_invoice', '{"invoice_id":"in_123"}'])).rows[0].r;
  assert.deepEqual(r.body, { invoice_id: 'in_123', action: 'send' });
  assert.equal(r.function, 'stripe-invoice');
  assert.match(await fails('select public.beacon_edge_request($1, $2::jsonb)', ['send_customer_invoice', '{"invoice_id":"in_1","action":"void"}']) || '', /not a field/);
  await as(V, A);
  assert.match(await fails('select public.beacon_edge_request($1, $2::jsonb)', ['notify_payment_request', '{"payment_request_id":"eeeeeeee-0000-4000-8000-000000000001"}']) || '', /not available/);
});

console.log(`${passed} passed${MUT ? ` (mutation ${MUT} survived!)` : ''}`);
if (MUT) process.exit(1);
