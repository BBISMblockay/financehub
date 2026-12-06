process.on('uncaughtException', (error) => { console.error('\nFAILED:', error.message); process.exit(1); });
process.on('unhandledRejection', (error) => { console.error('\nFAILED:', error?.message || error); process.exit(1); });

// 20261206083000_landed_cost_drafted_splits.sql against a real PostgreSQL.
//
// The bank (20261128040000) made freight a set of bills spent across POs and
// containers, and left the spending to a person. Measured on production
// 2026-12-06: 31 bills worth $198,973.46, $40,958.23 allocated, and 22 bills
// worth $158,015.23 never placed at all. Most of those SAY where they belong --
// 11 of them, worth $90,952.33, name a purchase order in the payment request's
// own text, and all 25 names found resolve to a real PO.
//
// So SILO drafts and a person confirms. What this suite pins:
//   - the strongest rung answers alone; a weaker one never joins it
//   - a bill that names a PO is matched to THAT PO, with the name read as a
//     whole token, not as a substring of a longer name
//   - a carrier reference matches the container that carries it, punctuation
//     and case ignored, and the target is the container -- not the whole PO
//   - products give CANDIDATES, capped, and are reported as needing a choice
//   - a bill with any allocation is never drafted
//   - the split basis falls back to units when a PO has an uncosted line
//   - a draft WRITES NOTHING, and the function is SECURITY INVOKER
//   - no draft ever crosses a company
//
// Run: node scripts/tests/landed-cost-drafts-database.test.mjs
// (needs `npm ci --prefix scripts/tests/finance-db --ignore-scripts`)
//
// Mutations (each must fail a check):
//   DRAFT_MUTATION=substring     a PO name matches inside a longer word
//   DRAFT_MUTATION=fallthrough   a weaker rung is offered alongside a stronger
//   DRAFT_MUTATION=redraft       a bill that is already allocated is drafted
//   DRAFT_MUTATION=valuealways   the basis is value even with an uncosted line
//   DRAFT_MUTATION=crosstenant   a draft may reach another company's PO
//   DRAFT_MUTATION=nocap         the candidate list is unbounded
//   DRAFT_MUTATION=wholepo       a container match drafts the whole PO instead
//   DRAFT_MUTATION=poweightforship a container target is weighed on the whole PO
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const root = new URL('../../', import.meta.url);
const BANK = 'supabase/migrations/20261128040000_landed_cost_bill_bank.sql';
const DRAFTS = 'supabase/migrations/20261206083000_landed_cost_drafted_splits.sql';
const bank = await readFile(new URL(BANK, root), 'utf8');
let drafts = await readFile(new URL(DRAFTS, root), 'utf8');

const mutation = process.env.DRAFT_MUTATION || '';
const mutate = (from, to) => {
  assert.ok(drafts.includes(from), `mutation anchor not found: ${from.slice(0, 70)}`);
  drafts = drafts.replace(from, to);
};
if (mutation === 'substring') {
  mutate("and bl.txt ~* ('(^|[^A-Za-z0-9])' || public.landed_cost_regex_literal(ph.po_name) || '([^0-9A-Za-z]|$)')",
         "and bl.txt ilike '%' || ph.po_name || '%'");
}
if (mutation === 'fallthrough') {
  mutate('  where not exists (select 1 from by_name n where n.bill_id = bl.id)\n    and length(regexp_replace(upper(t)',
         '  where true\n    and length(regexp_replace(upper(t)');
}
if (mutation === 'redraft') {
  mutate('    and not exists (select 1 from public.landed_cost_allocations a where a.bill_id = b.id)\n', '');
}
if (mutation === 'valuealways') {
  mutate("case when sum(top.uncosted_lines) > 0 or sum(top.line_value) <= 0\n         then 'units' else 'value' end as basis",
         "'value'::text as basis");
}
if (mutation === 'crosstenant') {
  mutate('    on ph.company_entity_id = bl.company_entity_id\n', '    on true\n');
}
if (mutation === 'nocap') {
  mutate('  where rn <= 8', '  where rn <= 100000');
}
if (mutation === 'poweightforship') {
  mutate('coalesce(case when t.shipment_id is null then w.units else sw.units end, 0)::numeric',
         'coalesce(w.units, 0)::numeric');
}
if (mutation === 'wholepo') {
  mutate("  select bill_id, 'ship_ref', po_header_id, po_name, shipment_id, shipment_label, reason, match_strength",
         "  select bill_id, 'ship_ref', po_header_id, po_name, null::uuid, null::text, reason, match_strength");
}

const db = new PGlite();
let checks = 0;
const test = async (name, fn) => { await fn(); checks += 1; console.log(`ok ${checks} - ${name}`); };
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const all = async (sql, params) => (await db.query(sql, params)).rows;
const n = (v) => (v == null ? null : Number(v));

const CO_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const CO_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const ALICE = '11111111-1111-4111-8111-111111111111';
const BRUNO = '22222222-2222-4222-8222-222222222222';

await db.exec(`
  create schema if not exists auth;
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table auth.users(id uuid primary key);
  insert into auth.users values ('${ALICE}'), ('${BRUNO}');
  do $$ begin
    if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  end $$;

  create table public.entities(id uuid primary key, name text);
  insert into public.entities values ('${CO_A}','Company A'), ('${CO_B}','Company B');

  create table public.profiles(id uuid primary key, active_company_id uuid, can_cost boolean default true);
  insert into public.profiles values ('${ALICE}','${CO_A}', true), ('${BRUNO}','${CO_B}', true);

  create function public.active_company_id() returns uuid language sql stable security definer as
    $$ select active_company_id from public.profiles where id = auth.uid() $$;
  create function public.po_costing_can_write() returns boolean language sql stable security definer as
    $$ select coalesce((select can_cost from public.profiles where id = auth.uid()), false) $$;
  create function public.set_updated_at() returns trigger language plpgsql as
    $$ begin new.updated_at = now(); return new; end $$;
  create function public.stamp_company_entity_id() returns trigger language plpgsql as
    $$ begin
         if new.company_entity_id is null then new.company_entity_id := public.active_company_id(); end if;
         return new;
       end $$;
  create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as
    $$ begin null; end $$;
  create function public.refresh_chat_schema_catalog() returns void language plpgsql as
    $$ begin null; end $$;

  create table public.po_headers(id uuid primary key default gen_random_uuid(), po_name text,
    status text default 'Draft', internal_notes text,
    company_entity_id uuid references public.entities(id), created_at timestamptz default now());
  create table public.po_lines(id uuid primary key default gen_random_uuid(),
    po_header_id uuid not null references public.po_headers(id) on delete cascade,
    sku_snapshot text, title_snapshot text, variant_title_snapshot text,
    unit_cost numeric, qty numeric, retail_price numeric, line_notes text,
    company_entity_id uuid, created_at timestamptz default now());
  create table public.incoming_shipments(id uuid primary key default gen_random_uuid(),
    po_header_id uuid references public.po_headers(id) on delete cascade,
    shipment_status text, ship_date date, eta date, received_date date, container_ref text,
    tracking_number text, carrier text, company_entity_id uuid, created_at timestamptz default now());
  create table public.incoming_shipment_lines(id uuid primary key default gen_random_uuid(),
    shipment_id uuid references public.incoming_shipments(id) on delete cascade,
    po_line_id uuid references public.po_lines(id) on delete cascade, qty numeric,
    company_entity_id uuid);
  create table public.payment_requests(id uuid primary key default gen_random_uuid(),
    vendor_name text, vendor_name_manual text, request_type text not null,
    invoice_number text, internal_po_number text, amount_due numeric not null,
    notes_comments text, internal_notes text, payment_detail text, file_name text,
    due_date date, date_completed date, submitted_at timestamptz not null default now(),
    created_at timestamptz not null default now(), created_by uuid,
    company_entity_id uuid references public.entities(id));
  create table public.po_costing(id uuid primary key default gen_random_uuid(),
    po_header_id uuid unique references public.po_headers(id) on delete cascade,
    phase text default 'fob', freight_amount numeric(14,2) default 0, duty_pct numeric(8,4) default 0,
    misc_amount numeric(14,2) default 0, alloc_method text default 'proportional',
    freight_invoice_ref text, freight_carrier text, fob_total numeric, duty_amount numeric,
    landed_total numeric, shipped_at timestamptz, company_entity_id uuid,
    updated_at timestamptz default now());
  create table public.po_costing_lines(id uuid primary key default gen_random_uuid(),
    po_costing_id uuid references public.po_costing(id) on delete cascade,
    po_line_id uuid unique references public.po_lines(id) on delete cascade,
    fob_unit numeric, freight_alloc numeric, duty_alloc numeric, misc_alloc numeric,
    landed_unit numeric, landed_ext numeric, updated_at timestamptz default now(),
    company_entity_id uuid);
`);

// ── The production shapes, by name ─────────────────────────────────────────
// CapCo-90/95/96      a bill naming three POs in prose (rung 1)
// CapCo-9             exists to prove "CapCo-9" is not read inside "CapCo-95"
// ShipCo-1/ShipCo-2   two POs whose containers share one carrier reference (rung 2)
// WearCo-1/2/3        POs whose product titles appear on a bill (rung 3)
// NoCost-1            a PO with an uncosted line, so the basis must fall to units
// OtherCo-1           company B, which no draft of company A may reach
const PO = {
  c90: 'c0000000-0000-4000-8000-000000000090',
  c95: 'c0000000-0000-4000-8000-000000000095',
  c96: 'c0000000-0000-4000-8000-000000000096',
  c9:  'c0000000-0000-4000-8000-000000000009',
  s1:  'c0000000-0000-4000-8000-0000000000a1',
  s2:  'c0000000-0000-4000-8000-0000000000a2',
  w1:  'c0000000-0000-4000-8000-0000000000b1',
  w2:  'c0000000-0000-4000-8000-0000000000b2',
  w3:  'c0000000-0000-4000-8000-0000000000b3',
  nc:  'c0000000-0000-4000-8000-0000000000c1',
  other: 'd0000000-0000-4000-8000-00000000000b',
};
// Ten POs carrying one title, so the candidate ceiling has something to stop.
const MANY = Array.from({ length: 10 }, (_, i) =>
  `c0000000-0000-4000-8000-0000000000e${i}`);
const SH = {
  s1a: '22220000-0000-4000-8000-0000000000a1',
  s2a: '22220000-0000-4000-8000-0000000000a2',
};

await db.exec(`
  insert into public.po_headers(id, po_name, company_entity_id) values
    ('${PO.c90}','CapCo-90','${CO_A}'), ('${PO.c95}','CapCo-95','${CO_A}'),
    ('${PO.c96}','CapCo-96','${CO_A}'), ('${PO.c9}','CapCo-9','${CO_A}'),
    ('${PO.s1}','ShipCo-1','${CO_A}'), ('${PO.s2}','ShipCo-2','${CO_A}'),
    ('${PO.w1}','WearCo-1','${CO_A}'), ('${PO.w2}','WearCo-2','${CO_A}'),
    ('${PO.w3}','WearCo-3','${CO_A}'), ('${PO.nc}','NoCost-1','${CO_A}'),
    ('${PO.other}','CapCo-90','${CO_B}'),
    ${MANY.map((id, i) => `('${id}','ManyCo-${i}','${CO_A}')`).join(', ')};

  insert into public.po_lines(po_header_id, title_snapshot, unit_cost, qty, company_entity_id) values
    ('${PO.c90}','Plain Cap', 5, 1000, '${CO_A}'),
    ('${PO.c95}','Plain Cap', 5, 2000, '${CO_A}'),
    ('${PO.c96}','Plain Cap', 5, 3000, '${CO_A}'),
    ('${PO.c9}', 'Plain Cap', 5, 10,   '${CO_A}'),
    ('${PO.s1}', 'Shipped Thing', 2, 500, '${CO_A}'),
    ('${PO.s2}', 'Shipped Thing', 2, 500, '${CO_A}'),
    ('${PO.w1}', 'Duck Camo Diamond Pro Mesh Shorts - Youth', 4, 100, '${CO_A}'),
    ('${PO.w2}', 'Duck Camo Diamond Pro Mesh Shorts', 4, 100, '${CO_A}'),
    ('${PO.w3}', 'Sour Sluggers Diamond Pro Mesh Shorts - Youth', 4, 100, '${CO_A}'),
    ('${PO.nc}', 'Plain Cap', null, 100, '${CO_A}'),
    ('${PO.other}','Plain Cap', 5, 1000, '${CO_B}'),
    ${MANY.map((id) => `('${id}','Common Widget Thing', 1, 10, '${CO_A}')`).join(', ')};

  -- One carrier reference, two POs, one container each: the multi-shipment case.
  insert into public.incoming_shipments(id, po_header_id, shipment_status, container_ref, tracking_number, company_entity_id) values
    ('${SH.s1a}','${PO.s1}','In Transit','FCVX577', null, '${CO_A}'),
    ('${SH.s2a}','${PO.s2}','In Transit','FCVX577', null, '${CO_A}');

  -- What actually travelled in each container. ShipCo-1 sent 100 of its 500
  -- units; ShipCo-2's line has qty null, which means the whole line. A draft
  -- weighed on the PO instead would call these two equal.
  insert into public.incoming_shipment_lines(shipment_id, po_line_id, qty, company_entity_id)
  select '${SH.s1a}'::uuid, pl.id, 100, '${CO_A}'::uuid from public.po_lines pl where pl.po_header_id = '${PO.s1}'
  union all
  select '${SH.s2a}'::uuid, pl.id, null, '${CO_A}'::uuid from public.po_lines pl where pl.po_header_id = '${PO.s2}';

  insert into public.payment_requests(request_type, invoice_number, vendor_name, amount_due, notes_comments, company_entity_id) values
    ('inventory_freight','INV-NAMES','Forwarder', 1000.00,
     'Air Freight: CapCo-90, CapCo-95, CapCo-96', '${CO_A}'),
    ('inventory_freight','INV-REF','Forwarder', 600.00,
     'Air Freight: DHL- FCVX-577 (assorted)', '${CO_A}'),
    ('inventory_freight','INV-PRODUCTS','Forwarder', 300.00,
     'Air Freight: Duck Camo Youth Mesh Shorts, Sour Sluggers Youth Mesh Shorts', '${CO_A}'),
    ('inventory_freight','INV-UNCOSTED','Forwarder', 200.00,
     'Air Freight: CapCo-90, NoCost-1', '${CO_A}'),
    ('inventory_freight','INV-SILENT','Forwarder', 50.00,
     'Air Freight: paid', '${CO_A}'),
    ('inventory_freight','INV-TAKEN','Forwarder', 400.00,
     'Air Freight: CapCo-96', '${CO_A}'),
    -- Both at once, which is the ordinary production shape: a bill that names a
    -- purchase order AND carries the container reference it travelled in.
    ('inventory_freight','INV-BOTH','Forwarder', 500.00,
     'Air Freight: FCVX577 for CapCo-90', '${CO_A}'),
    ('inventory_freight','INV-MANY','Forwarder', 900.00,
     'Air Freight: Common Widget Thing', '${CO_A}');
`);

await db.exec(bank);
await db.exec(drafts);

const billId = async (ref) =>
  (await one(`select id from public.landed_cost_bills where bill_ref = $1`, [ref])).id;

// One bill is already allocated by a person, which must put it out of reach.
await db.exec(`
  insert into public.landed_cost_allocations(company_entity_id, bill_id, po_header_id, amount, method)
  values ('${CO_A}', (select id from public.landed_cost_bills where bill_ref = 'INV-TAKEN'),
          '${PO.c96}', 400.00, 'value');
`);

const draftFor = async (ref) => all(
  `select * from public.landed_cost_draft_targets($1) order by match_strength desc, po_name`,
  [await billId(ref)]);

// ───────────────────────────────────────────────────────────────────────────

await test('a bill that names its POs is drafted onto exactly those POs', async () => {
  const rows = await draftFor('INV-NAMES');
  assert.deepEqual(rows.map((r) => r.po_name), ['CapCo-90', 'CapCo-95', 'CapCo-96']);
  assert.ok(rows.every((r) => r.rung === 'po_name'), 'all on the strongest rung');
  assert.ok(rows.every((r) => r.reason === 'named on the bill'));
  assert.ok(rows.every((r) => r.shipment_id === null), 'a named PO is the whole PO');
});

await test('a PO name is a whole token, not a substring of a longer name', async () => {
  // "CapCo-9" is inside "CapCo-95". Reading it as a match would put freight on
  // a purchase order the bill never mentions -- and nothing downstream would
  // ever say so, because a wrong landed cost looks exactly like a right one.
  const rows = await draftFor('INV-NAMES');
  assert.ok(!rows.some((r) => r.po_name === 'CapCo-9'), 'CapCo-9 is not CapCo-95');
});

await test('a carrier reference reaches the container, punctuation and case ignored', async () => {
  // The bill writes "DHL- FCVX-577" for a container recorded as "FCVX577".
  const rows = await draftFor('INV-REF');
  assert.deepEqual(rows.map((r) => r.po_name), ['ShipCo-1', 'ShipCo-2']);
  assert.ok(rows.every((r) => r.rung === 'ship_ref'));
  assert.deepEqual(rows.map((r) => r.shipment_id).sort(), [SH.s1a, SH.s2a].sort(),
    'the target is the container, so the freight lands on the units that travelled');
  assert.ok(rows.every((r) => r.shipment_label === 'FCVX577'));
});

await test('a container target is weighed on what travelled in it, not on the whole PO', async () => {
  // ShipCo-1 and ShipCo-2 each hold 500 units; 100 of ShipCo-1's travelled in
  // this container and all of ShipCo-2's did. Weighed on the purchase orders
  // the two look equal, and the freight card would promise a half share that
  // the allocation dialog -- which reads the container's own lines -- then
  // pre-fills as a sixth. The card and the dialog must weigh the same units.
  const rows = await draftFor('INV-REF');
  const byPo = Object.fromEntries(rows.map((r) => [r.po_name, r]));
  assert.equal(n(byPo['ShipCo-1'].units), 100, 'only what was in the container');
  assert.equal(n(byPo['ShipCo-2'].units), 500, 'qty null on a shipment line means the whole line');
  assert.equal(n(byPo['ShipCo-1'].line_value), 200, '100 units at $2');
  assert.equal(n(byPo['ShipCo-2'].line_value), 1000);
});

await test('the strongest rung answers alone', async () => {
  // INV-BOTH names CapCo-90 and also carries container FCVX577, which belongs
  // to two OTHER purchase orders. Offering all three would put this bill's
  // freight on POs the bill never mentions -- mixing a weaker match into an
  // exact one is how a draft stops being worth confirming.
  const rows = await draftFor('INV-BOTH');
  assert.deepEqual(rows.map((r) => r.po_name), ['CapCo-90']);
  assert.equal(new Set(rows.map((r) => r.rung)).size, 1);
  assert.equal(rows[0].rung, 'po_name');
  const named = await draftFor('INV-NAMES');
  assert.equal(new Set(named.map((r) => r.rung)).size, 1);
  const ref = await draftFor('INV-REF');
  assert.equal(new Set(ref.map((r) => r.rung)).size, 1);
});

await test('products give candidates, reported as needing a choice', async () => {
  const rows = await draftFor('INV-PRODUCTS');
  assert.ok(rows.length >= 2, 'the products are on more than one PO');
  assert.ok(rows.every((r) => r.rung === 'product'));
  assert.ok(rows.map((r) => r.po_name).includes('WearCo-1'));
  assert.ok(rows.map((r) => r.po_name).includes('WearCo-3'));
  const [s] = await all(`select * from public.landed_cost_draft_summary() where bill_id = $1`,
    [await billId('INV-PRODUCTS')]);
  assert.equal(s.state, 'needs_choice', 'a candidate is never presented as settled');
});

await test('a bill somebody has already placed is never drafted', async () => {
  const rows = await draftFor('INV-TAKEN');
  assert.equal(rows.length, 0, 'the decision is already made; SILO does not re-open it');
  const summary = await all(`select * from public.landed_cost_draft_summary() where bill_id = $1`,
    [await billId('INV-TAKEN')]);
  assert.equal(summary.length, 0);
});

await test('a bill with nothing to go on says nothing, rather than guessing', async () => {
  const rows = await draftFor('INV-SILENT');
  assert.equal(rows.length, 0);
});

await test('the basis falls back to units when a PO in the set has an uncosted line', async () => {
  // A value split weighs a PO by what its lines cost. A PO whose lines have no
  // cost weighs nothing, so a value split would hand its freight to the others
  // and nobody would see it happen.
  const [uncosted] = await all(`select * from public.landed_cost_draft_summary() where bill_id = $1`,
    [await billId('INV-UNCOSTED')]);
  assert.equal(uncosted.basis, 'units');
  assert.equal(uncosted.state, 'drafted');
  const [named] = await all(`select * from public.landed_cost_draft_summary() where bill_id = $1`,
    [await billId('INV-NAMES')]);
  assert.equal(named.basis, 'value', 'fully costed POs split by what was bought');
});

await test('the weights a split needs come back with the draft', async () => {
  const rows = await draftFor('INV-NAMES');
  const byName = Object.fromEntries(rows.map((r) => [r.po_name, r]));
  assert.equal(n(byName['CapCo-95'].units), 2000);
  assert.equal(n(byName['CapCo-95'].line_value), 10000);
  assert.equal(n(byName['CapCo-96'].line_value), 15000);
  assert.equal(byName['CapCo-90'].uncosted_lines, 0);
});

await test('a draft never reaches another company', async () => {
  // Company B has a purchase order called CapCo-90 as well. Company A's bill
  // names CapCo-90 and must find exactly one.
  const rows = await draftFor('INV-NAMES');
  const ids = rows.map((r) => r.po_header_id);
  assert.ok(ids.includes(PO.c90));
  assert.ok(!ids.includes(PO.other), "another company's identically named PO is not a target");
  const everything = await all(`select distinct po_header_id from public.landed_cost_draft_targets(null)`);
  assert.ok(!everything.map((r) => r.po_header_id).includes(PO.other));
});

await test('the candidate list is capped', async () => {
  // Ten purchase orders carry the title INV-MANY lists. A draft offering all
  // ten is not a draft, it is the search results.
  const rows = await draftFor('INV-MANY');
  assert.ok(rows.every((r) => r.rung === 'product'));
  assert.equal(rows.length, 8, `offered ${rows.length} candidates`);
  const [{ worst }] = await all(`
    select max(c)::int as worst from (
      select bill_id, count(*) as c from public.landed_cost_draft_targets(null)
      where rung = 'product' group by bill_id
    ) x`);
  assert.ok(worst <= 8, `product candidates per bill: ${worst}`);
});

await test('a draft writes nothing', async () => {
  const before = n((await one(`select count(*)::int as c from public.landed_cost_allocations`)).c);
  await all(`select * from public.landed_cost_draft_targets(null)`);
  await all(`select * from public.landed_cost_draft_summary()`);
  const after = n((await one(`select count(*)::int as c from public.landed_cost_allocations`)).c);
  assert.equal(after, before, 'reading a draft changed an allocation');
});

await test('the draft functions run as the caller, so RLS decides what they see', async () => {
  const rows = await all(`
    select proname, prosecdef from pg_proc
    where proname in ('landed_cost_draft_targets','landed_cost_draft_summary','landed_cost_bill_text')
    order by proname`);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.prosecdef === false),
    'a definer here would hand every company every other company\'s bills');
});

await test('anon holds no grant on any of it', async () => {
  const rows = await all(`
    select p.proname from pg_proc p
    where p.proname like 'landed_cost_draft%'
      and has_function_privilege('anon', p.oid, 'execute')`);
  assert.deepEqual(rows, []);
});

await test('a purchase order named with regular-expression characters is matched, not executed', async () => {
  // po_name is free text somebody typed. Unescaped, "(" is a syntax error that
  // takes the whole draft down, and "." would match every bill there is.
  await db.exec(`
    insert into public.po_headers(id, po_name, company_entity_id)
      values ('c0000000-0000-4000-8000-0000000000d1','A+B (2)','${CO_A}');
    insert into public.po_lines(po_header_id, title_snapshot, unit_cost, qty, company_entity_id)
      values ('c0000000-0000-4000-8000-0000000000d1','Thing', 1, 10, '${CO_A}');
    insert into public.payment_requests(request_type, invoice_number, vendor_name, amount_due, notes_comments, company_entity_id)
      values ('inventory_freight','INV-REGEX','Forwarder', 77.00, 'Air Freight: A+B (2)', '${CO_A}');
  `);
  const rows = await draftFor('INV-REGEX');
  assert.deepEqual(rows.map((r) => r.po_name), ['A+B (2)']);
});

await test('every unallocated bill SILO can place appears exactly once in the summary', async () => {
  const rows = await all(`select bill_id, count(*)::int as c from public.landed_cost_draft_summary() group by bill_id having count(*) > 1`);
  assert.deepEqual(rows, [], 'a bill with two summary rows would show two states at once');
  const states = await all(`select state, count(*)::int as c from public.landed_cost_draft_summary() group by state order by state`);
  assert.deepEqual(states.map((r) => r.state), ['drafted', 'needs_choice']);
});

console.log(`\n  landed-cost-drafts: ${checks} checks passed`);
