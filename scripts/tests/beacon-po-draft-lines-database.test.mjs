// 20261219041000 on real PostgreSQL (PGlite): a purchase order with its lines
// saved from Beacon by PO Builder's rules, once, whatever the retries.
//
// Mutations (BEACON_PO_LINES_MUTATION=<name>; CI requires each to FAIL):
//   norole       the PO Builder role is not checked
//   otherco      a factory from another workspace is accepted
//   nodedupe     the same catalog item twice is accepted
//   retrytwice   a retry of the same request makes a second PO
//   anyfinger    a retry with different lines returns the first PO as if it matched
//   costneeded   a line with no cost yet is refused (PO Builder allows it)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BEACON_PO_LINES_MUTATION || '';
const MUTS = {
  norole: ['or not coalesce(public.po_builder_can_write(), false) then\n    raise exception \'Purchasing access in this company is required\' using errcode = \'42501\';\n  end if;\n  if p_request_id is null or p_factory_id is null or jsonb_typeof',
           'or false then\n    raise exception \'Purchasing access in this company is required\' using errcode = \'42501\';\n  end if;\n  if p_request_id is null or p_factory_id is null or jsonb_typeof'],
  otherco: ["if not exists (select 1 from public.factories where id = p_factory_id and company_entity_id = p_company_id and is_active) then\n    raise exception 'Select an active factory in this company' using errcode = '22023';\n  end if;\n  if exists (select 1 from unnest(seen)",
            "if false then\n    raise exception 'Select an active factory in this company' using errcode = '22023';\n  end if;\n  if exists (select 1 from unnest(seen)"],
  nodedupe: ['    if pid = any(seen) then', '    if false then'],
  retrytwice: ["  if found then\n    if prior_fingerprint is distinct from request_fingerprint then\n      raise exception 'This request already belongs to different draft details' using errcode = '22023';\n    end if;\n    select * into existing from public.po_headers\n      where id = p_request_id and company_entity_id = p_company_id and created_by = actor;\n    if not found then\n      raise exception 'This request already saved a purchase order that is no longer accessible' using errcode = '22023';\n    end if;\n    return jsonb_build_object('po_header_id', existing.id, 'po_name', existing.po_name, 'status', existing.status,\n      'lines',",
               "  if false then\n    if prior_fingerprint is distinct from request_fingerprint then\n      raise exception 'This request already belongs to different draft details' using errcode = '22023';\n    end if;\n    select * into existing from public.po_headers\n      where id = p_request_id and company_entity_id = p_company_id and created_by = actor;\n    if not found then\n      raise exception 'This request already saved a purchase order that is no longer accessible' using errcode = '22023';\n    end if;\n    return jsonb_build_object('po_header_id', existing.id, 'po_name', existing.po_name, 'status', existing.status,\n      'lines',"],
  anyfinger: ["    if prior_fingerprint is distinct from request_fingerprint then\n      raise exception 'This request already belongs to different draft details' using errcode = '22023';\n    end if;\n    select * into existing from public.po_headers\n      where id = p_request_id and company_entity_id = p_company_id and created_by = actor;\n    if not found then\n      raise exception 'This request already saved a purchase order that is no longer accessible' using errcode = '22023';\n    end if;\n    return jsonb_build_object('po_header_id', existing.id, 'po_name', existing.po_name, 'status', existing.status,\n      'lines',",
              "    if false then\n      raise exception 'This request already belongs to different draft details' using errcode = '22023';\n    end if;\n    select * into existing from public.po_headers\n      where id = p_request_id and company_entity_id = p_company_id and created_by = actor;\n    if not found then\n      raise exception 'This request already saved a purchase order that is no longer accessible' using errcode = '22023';\n    end if;\n    return jsonb_build_object('po_header_id', existing.id, 'po_name', existing.po_name, 'status', existing.status,\n      'lines',"],
  costneeded: ["    cost := case when jsonb_typeof(line->'unit_cost') = 'number' then (line->>'unit_cost')::numeric end;",
               "    cost := case when jsonb_typeof(line->'unit_cost') = 'number' then (line->>'unit_cost')::numeric end;\n    if cost is null then raise exception 'cost'; end if;"],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';  // purchasing in A
const UV = 'aaaaaaaa-0000-4000-8000-000000000002';  // member of A without the PO Builder role
const FA = 'ffffffff-0000-4000-8000-00000000000a';
const FB = 'ffffffff-0000-4000-8000-00000000000b';
const P1 = 'dddddddd-0000-4000-8000-000000000001';
const P2 = 'dddddddd-0000-4000-8000-000000000002';
const PB = 'dddddddd-0000-4000-8000-00000000000b';
const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)', ['test.uid', uid, 'test.company', company]);
  await db.exec('set role authenticated;');
};
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const fails = async (sql, params = []) => { try { await db.query(sql, params); return null; } catch (e) { return String(e.message || e); } };

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.entities (id uuid primary key);
insert into public.entities values ('${A}'), ('${B}');
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.po_builder_can_write() returns boolean language sql stable as $$ select auth.uid() = '${UA}'::uuid $$;
create function public.silo_business_today() returns date language sql stable as $$ select date '2026-12-19' $$;
create table public.factories (id uuid primary key, company_entity_id uuid, factory_name text, is_active boolean default true);
insert into public.factories values ('${FA}', '${A}', 'Vendor A', true), ('${FB}', '${B}', 'Vendor B', true);
create sequence po_seq;
create function public.generate_next_po_name(p_factory_id uuid) returns text language sql as $$ select 'VA-' || nextval('public.po_seq') $$;
create table public.products_master (id uuid primary key, company_entity_id uuid, sku text, product_type text, product_title text,
  variant_title text, upc text, barcode text, msrp numeric);
insert into public.products_master values ('${P1}', '${A}', 'TEE-XL', 'Tee', 'Tee', 'XL', null, null, 30),
  ('${P2}', '${A}', 'TEE-L', 'Tee', 'Tee', 'L', null, null, 30), ('${PB}', '${B}', 'B-1', 'X', 'X', null, null, null, 1);
create table public.po_headers (id uuid primary key, company_entity_id uuid, po_name text, factory_id uuid, order_date date,
  status text, is_new_product_po boolean, wholesale_triggered boolean, notes text, created_by uuid);
create unique index on public.po_headers (lower(po_name)) where po_name is not null and btrim(po_name) <> '';
create table public.po_lines (id serial primary key, company_entity_id uuid, po_header_id uuid, product_master_id uuid,
  product_type_snapshot text, title_snapshot text, variant_title_snapshot text, sku_snapshot text, upc_snapshot text,
  barcode_snapshot text, retail_price numeric, unit_cost numeric, qty integer, retail_value numeric);
grant usage on schema public, auth to authenticated;
grant select, insert on public.po_headers, public.po_lines to authenticated;
grant select on public.factories, public.products_master to authenticated;
grant usage on sequence po_seq, po_lines_id_seq to authenticated;
`);
await db.exec(await readFile(new URL('../../supabase/migrations/20261218091000_beacon_save_catalog_po_draft.sql', import.meta.url), 'utf8'));
let sql = await readFile(new URL('../../supabase/migrations/20261219041000_beacon_po_draft_lines.sql', import.meta.url), 'utf8');
if (MUT) { assert.ok(sql.includes(MUTS[MUT][0]), `mutation ${MUT} is stale`); sql = sql.split(MUTS[MUT][0]).join(MUTS[MUT][1]); }
await db.exec(sql); await db.exec(sql);

let n = 0;
const test = async (name, fn) => { await fn(); n += 1; console.log(`ok ${n} - ${name}`); };
const save = (req, factory, lines, notes = null) => one(
  'select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb, $5) as r', [A, req, factory, JSON.stringify(lines), notes]);
const R1 = 'eeeeeeee-0000-4000-8000-000000000001';

await test('purchasing saves a PO with two lines, one with no cost yet, in one go', async () => {
  await as(UA, A);
  const { r } = await save(R1, FA, [{ product_id: P1, quantity: 24 }, { product_id: P2, quantity: 12, unit_cost: 4.5 }]);
  assert.equal(r.repeated, false); assert.equal(r.lines, 2); assert.equal(r.status, 'Draft');
  assert.match(r.po_name, /^VA-/);
  const lines = (await db.query('select sku_snapshot, qty, unit_cost::text as c from public.po_lines where po_header_id = $1 order by sku_snapshot', [R1])).rows;
  assert.deepEqual(lines, [{ sku_snapshot: 'TEE-L', qty: 12, c: '4.5' }, { sku_snapshot: 'TEE-XL', qty: 24, c: null }]);
});
await test('the same request again returns the first PO and writes nothing', async () => {
  await as(UA, A);
  const { r } = await save(R1, FA, [{ product_id: P1, quantity: 24 }, { product_id: P2, quantity: 12, unit_cost: 4.5 }]);
  assert.equal(r.repeated, true); assert.equal(r.po_header_id, R1);
  assert.equal((await one('select count(*)::int as n from public.po_headers')).n, 1);
  assert.equal((await one('select count(*)::int as n from public.po_lines')).n, 2);
});
await test('the same request with different lines is refused, not merged', async () => {
  await as(UA, A);
  const e = await fails('select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb)', [A, R1, FA, JSON.stringify([{ product_id: P1, quantity: 25 }])]);
  assert.match(String(e), /different draft details/);
});
await test('without the PO Builder role nothing is saved', async () => {
  await as(UV, A);
  const e = await fails('select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb)', [A, 'eeeeeeee-0000-4000-8000-000000000002', FA, JSON.stringify([{ product_id: P1, quantity: 1 }])]);
  assert.match(String(e), /Purchasing access/);
});
await test("another workspace's factory or SKU is refused", async () => {
  await as(UA, A);
  const f = await fails('select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb)', [A, 'eeeeeeee-0000-4000-8000-000000000003', FB, JSON.stringify([{ product_id: P1, quantity: 1 }])]);
  assert.match(String(f), /active factory/);
  const p = await fails('select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb)', [A, 'eeeeeeee-0000-4000-8000-000000000004', FA, JSON.stringify([{ product_id: PB, quantity: 1 }])]);
  assert.match(String(p), /catalog SKUs/);
  const c = await fails('select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb)', [B, 'eeeeeeee-0000-4000-8000-000000000005', FA, JSON.stringify([{ product_id: P1, quantity: 1 }])]);
  assert.match(String(c), /Purchasing access/);
});
await test('bad lines are refused before anything is written', async () => {
  await as(UA, A);
  for (const lines of [[], [{ product_id: P1, quantity: 0 }], [{ product_id: P1, quantity: 1 }, { product_id: P1, quantity: 2 }],
    [{ product_id: P1, quantity: 1, unit_cost: '4' }], [{ product_id: P1, quantity: 1, sku: 'x' }], [{ product_id: 'nope', quantity: 1 }]]) {
    const e = await fails('select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb)', [A, 'eeeeeeee-0000-4000-8000-000000000006', FA, JSON.stringify(lines)]);
    assert.ok(e, JSON.stringify(lines));
  }
  assert.equal((await one('select count(*)::int as n from public.po_headers')).n, 1);
});
await test('anon may not call it', async () => {
  await db.exec('reset role; set role anon;');
  const e = await fails('select public.beacon_save_po_draft_lines($1, $2, $3, $4::jsonb)', [A, 'eeeeeeee-0000-4000-8000-000000000007', FA, '[]']);
  assert.match(String(e), /permission denied/);
});
console.log(`1..${n}`);
