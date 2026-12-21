// 20261221030000 on real PostgreSQL (PGlite): changing the quantity on a PO's
// lines from the SILO canvas (Blake 2026-12-21: "Change the qty on PO line X
// to 200" was sent to PO Builder). PO Builder's line save as the person:
// qty and retail_value = qty * retail_price, compared with the quantity the
// person reviewed, all or nothing; the row edit_po_lines behind the pilot.
//
// Mutations (BEACON_QTY_MUTATION=<name>; CI requires each to FAIL):
//   nocompare  a line whose quantity moved since review is overwritten
//   noretail   retail_value is left stale
//   noswitch   the workspace off switch is not asked
//   nowhole    a fractional quantity is saved
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_QTY_MUTATION || '';
const MUTS = {
  nocompare: ['       and l.qty is not distinct from v_from\n', '\n'],
  noretail: ['       set qty = v_to, retail_value = v_to * coalesce(l.retail_price, 0)', '       set qty = v_to'],
  noswitch: ["  if not public.silo_operation_on_for_me('edit_po_lines') then", '  if false then'],
  nowhole: ['       or v_to <> trunc(v_to) or v_to is not distinct from v_from then', '       or v_to is not distinct from v_from then'],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const U = 'aaaaaaaa-0000-4000-8000-000000000001';
const PO = 'bbbbbbbb-0000-4000-8000-000000000001';
const POB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const L1 = 'cccccccc-0000-4000-8000-000000000001';
const L2 = 'cccccccc-0000-4000-8000-000000000002';
const as = async (uid, company, off = '') => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false), set_config($5, $6, false)',
    ['test.uid', uid, 'test.company', company, 'test.off', off]);
  await db.exec('set role authenticated;');
};
const owner = async (sql, params = []) => { await db.exec('reset role;'); return (await db.query(sql, params)).rows; };
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };
const SAVE = 'select public.beacon_save_po_line_qty($1::uuid, $2::jsonb) as r';

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select auth.uid() is not null $$;
create function public.beacon_create_pilot_gate(p text) returns boolean language sql stable as $$ select true $$;
create function public.silo_operation_on_for_me(p text) returns boolean language sql stable as $$
  select not (p = any (string_to_array(coalesce(current_setting('test.off', true), ''), ','))) $$;
create table public.silo_action_capabilities (capability text primary key, label text, service_kind text, service_ref text,
  catalog_state text, safeguards text[] not null default '{}', service_args jsonb not null default '{}', gate text);
create function public.silo_operation_gate_valid() returns trigger language plpgsql as $t$
begin
  if new.gate is not null and to_regprocedure('public.' || quote_ident(new.gate) || '()') is null then
    raise exception 'gate % is not a function public.%()', new.gate, new.gate;
  end if;
  return new;
end $t$;
create trigger silo_operation_gate_valid before insert or update of gate on public.silo_action_capabilities
  for each row execute function public.silo_operation_gate_valid();
insert into public.silo_action_capabilities (capability, label, service_kind, service_ref, catalog_state, gate) values
  ('edit_po_lines', 'Change a PO''s lines, quantities or costs', 'record_write', 'po_lines', 'page', null);
create table public.po_headers (id uuid primary key, company_entity_id uuid not null, po_name text);
create table public.po_lines (id uuid primary key, company_entity_id uuid not null, po_header_id uuid not null, sku_snapshot text,
  qty numeric, unit_cost numeric, retail_price numeric, retail_value numeric);
insert into public.po_headers values ('${PO}', '${A}', 'PO-1'), ('${POB}', '${B}', 'PO-B');
insert into public.po_lines values ('${L1}', '${A}', '${PO}', 'SKU-A', 20, 4, 30, 600), ('${L2}', '${A}', '${PO}', 'SKU-B', 10, 6, null, 0);
alter table public.po_lines enable row level security;
create policy co on public.po_lines for all to authenticated using (company_entity_id = public.active_company_id());
alter table public.po_headers enable row level security;
create policy co on public.po_headers for all to authenticated using (company_entity_id = public.active_company_id());
grant usage on schema public, auth to authenticated;
grant select, update on public.po_lines to authenticated;
grant select on public.po_headers, public.silo_action_capabilities to authenticated;
`);
let sql = await readFile(new URL('../../supabase/migrations/20261221030000_beacon_po_line_qty.sql', import.meta.url), 'utf8');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
for (let i = 0; i < 2; i++) await db.exec(sql);

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await check('edit_po_lines joins the canvas behind the pilot, keeping PO Builder\'s gate', async () => {
  const [r] = await owner("select catalog_state, gate, service_args->>'beacon_pilot_previous_gate' prev, label from public.silo_action_capabilities where capability = 'edit_po_lines'");
  assert.deepEqual(r, { catalog_state: 'canvas', gate: 'beacon_create_pilot_edit_po_lines', prev: 'po_builder_can_write', label: "Change quantities on a PO's lines" });
});

await check('a quantity saves as the person with its retail value, compared with what they saw', async () => {
  await as(U, A);
  const r = (await db.query(SAVE, [PO, JSON.stringify([{ id: L1, from: 20, to: 200 }])])).rows[0].r;
  assert.deepEqual([r.po_name, r.changed], ['PO-1', 1]);
  const [l] = await owner('select qty::int q, retail_value::int v from public.po_lines where id = $1', [L1]);
  assert.deepEqual(l, { q: 200, v: 6000 });
});

await check('a line that moved since review keeps nothing from the review', async () => {
  await as(U, A);
  assert.match(await fails(SAVE, [PO, JSON.stringify([{ id: L2, from: 10, to: 12 }, { id: L1, from: 20, to: 25 }])]) || '', /changed since you reviewed/);
  const rows = await owner('select qty::int q from public.po_lines where po_header_id = $1 order by sku_snapshot', [PO]);
  assert.deepEqual(rows.map((x) => x.q), [200, 10], 'all or nothing');
});

await check('it refuses a fraction, a negative, another workspace\'s PO and the off switch', async () => {
  await as(U, A);
  assert.match(await fails(SAVE, [PO, JSON.stringify([{ id: L2, from: 10, to: 10.5 }])]) || '', /whole quantity/);
  assert.match(await fails(SAVE, [PO, JSON.stringify([{ id: L2, from: 10, to: -1 }])]) || '', /whole quantity/);
  assert.match(await fails(SAVE, [POB, JSON.stringify([{ id: L2, from: 10, to: 11 }])]) || '', /not in this workspace/);
  await as(U, A, 'edit_po_lines');
  assert.match(await fails(SAVE, [PO, JSON.stringify([{ id: L2, from: 10, to: 11 }])]) || '', /turned off/);
  assert.equal((await owner('select qty::int q from public.po_lines where id = $1', [L2]))[0].q, 10);
});

await check('signed out callers cannot run it', async () => {
  const [r] = await owner("select has_function_privilege('anon', 'public.beacon_save_po_line_qty(uuid,jsonb)', 'execute') a, has_function_privilege('authenticated', 'public.beacon_save_po_line_qty(uuid,jsonb)', 'execute') u");
  assert.deepEqual(r, { a: false, u: true });
});

console.log(`\n${passed} passed${MUT ? ` (mutation ${MUT} NOT caught)` : ''}`);
if (MUT) process.exit(1);
