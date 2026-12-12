// 20261211090000_silo_board_blocks.sql and 20261211120000_silo_board_business_date.sql
// on real PostgreSQL (PGlite), applied IN ORDER and then applied AGAIN, the
// way apply_all_post_merge.sql re-runs every file. Both, because the second
// re-ships every block under the same key: testing the first alone would hold
// text that nothing on production runs any more.
//
// WHY THIS FILE EXISTS. Two things in this migration are load-bearing in a way
// a fixture in v2/tests cannot see.
//
// First, silo_board_blocks holds SQL that runs on somebody's board. The whole
// safety argument is that only a migration can put a row there and that every
// row is one self-scoping SELECT. So the CHECK is tested the way a CHECK has
// to be: by trying to insert the things it must refuse, and by proving the
// thirteen rows that SHIP satisfy it. The verify fragment deliberately reads
// no row of this table (a plain table reference resolves at plan time and
// would abort the whole verify file between a merge and its apply), so this
// file is the only place the shipped rows are held to their own rule.
//
// Second, launch_stock_readiness_v exists because of a specific production
// fault: a launch went live against a purchase order reading "Received" with
// no inventory row under any of its product titles. "Received" is not sellable
// stock, and a board that reads the status instead of the snapshot would have
// said that launch was fine. The fixture stages exactly that row, so the lie
// has somewhere to be caught.
//
// What this proves:
//   A  the migration APPLIES, twice, and the view is security_invoker with no
//      anon grant
//   B  silo_board_blocks has RLS on, no write policy, no write grant to
//      authenticated, no read grant to anon, and its read policy is scoped to
//      the active company
//   C  the shape CHECK refuses a semicolon, a write statement, a query with no
//      {{company}}, one that does not start select/with, and one too short --
//      and ACCEPTS a query containing created_at and updated_at, which is what
//      the word boundaries in the blacklist are for
//   D  all thirteen shipped blocks satisfy the shape, carry a known kind, and
//      belong to one of the four suites
//   E  every shipped query RUNS with {{company}} filled in, and returns the
//      columns its kind promises v2/today-board.js
//   F  a purchase order marked received with an empty stock row is NOT
//      sellable, and a product with no stock row at all is reported as unknown
//      rather than as zero
//   G  another workspace's launch, blocks and rows reach none of it, and with
//      no active company the board reads nothing
//   H  silo_day_count says "1 day", never "1 days"
//   I  the verify fragment answers ok, and every statement in it RUNS
//   J  the column contracts in v2/today-board.js are the ones the blocks
//      actually return
//   K  a dated launch with NO products reaches the owner's lead -- it cannot
//      come out of the readiness view, which inner-joins products, and a
//      launch nobody has linked a product to is the one most likely to be in
//      trouble
//   M  a request raised late in the company's afternoon is "raised 0 days
//      ago", not yesterday: a timestamptz cast to date goes through the
//      SESSION's zone unless it is converted first
//   L  every date on the board is the COMPANY's date, not the session's: with
//      the company a day ahead of the database, a launch dated tomorrow reads
//      "goes live today" and tomorrow's window includes it
//
// Mutations (CI runs each and requires the suite to FAIL):
//   SILO_BOARD_MUTATION=noshape        the query-shape CHECK is dropped, so a block could carry anything
//   SILO_BOARD_MUTATION=writepolicy    an insert policy is added, so a browser could choose the SQL a board runs
//   SILO_BOARD_MUTATION=writegrant     authenticated is granted insert, the same hole by another route
//   SILO_BOARD_MUTATION=noboundary     the write-word blacklist loses its word boundaries, so created_at is refused
//   SILO_BOARD_MUTATION=nocompanytoken the shape CHECK stops requiring {{company}}
//   SILO_BOARD_MUTATION=blockanycompany the read policy drops its company condition, so one workspace sees another's blocks
//   SILO_BOARD_MUTATION=sellablestatus is_sellable comes from the PO status instead of the stock snapshot
//   SILO_BOARD_MUTATION=unknowniszero  unknown_to_stock always reads false, so "never heard of it" looks like "sold out"
//   SILO_BOARD_MUTATION=definerview    the view stops being security_invoker
//   SILO_BOARD_MUTATION=readmatview    the view reads the matview, which authenticated cannot read
//   SILO_BOARD_MUTATION=daysplural     silo_day_count always says "days"
//   SILO_BOARD_MUTATION=sessiondate    the board goes back to current_date, the database session's day
//   SILO_BOARD_MUTATION=leadfromview   the owner lead reads the readiness view again, so an empty launch vanishes
//   SILO_BOARD_MUTATION=sessionstamp   created_at is cast to a date through the session's zone, not the company's
//
// Run: node --test scripts/tests/silo-board-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.SILO_BOARD_MUTATION || '';
const MUTS = ['noshape', 'writepolicy', 'writegrant', 'noboundary', 'nocompanytoken',
  'blockanycompany', 'sellablestatus', 'unknowniszero', 'definerview', 'readmatview',
  'daysplural', 'apnewonly', 'rawtitle', 'exactstatus', 'closedunlessopen',
  'leadbytitle', 'shortwindow', 'noplural',
  'nulltitle', 'nullstatus', 'optionfanout',
  'sessiondate', 'leadfromview', 'sessionstamp',
  // PR 2, the job board.
  'jobwritegrant', 'jobanycompany', 'nextlaunchdefiner', 'emptydecision',
  'suitestillon', 'offsitehref', 'mirrorsubtract', 'pickanylaunch',
  'poolshared', 'creditiscash', 'nullcash', 'nullamount',
  // PR 3, the follow-up strip and the dock note.
  'followoffsite', 'followunlinked', 'nodocknote', 'barecount',
  // PR 4, the circuit: the hand-offs between the checks.
  'linkoffring', 'linkbadstate', 'linkmarkless', 'linkalwaysbroken',
  'costanywhere', 'giveawayanywhere',
  // PR 5, the audience, the second loop and the coverage lens.
  'areawritegrant', 'areaanycompany', 'areaoffsitehref', 'oneaudience',
  'coverageblind', 'coverageloose', 'coverageaskanycompany', 'coverageaskforever',
  'moneyalwaysflow', 'moneynoamountok', 'coveragewiredalways', 'coveragewiredprefix',
  'coveragecountssummary', 'coverageunknownarea',
  'matchnosku', 'matchanyage', 'matchanygarment', 'matchnocolour', 'matchtieconfirmable',
  'confirmdefiner', 'confirmnocount', 'confirmanylisting', 'stockbylaunchname',
  'unlinkedcannotsell', 'unlinkedbreaks', 'absentaszero', 'absentnorelink',
  'moneyquotesmirror', 'moneydollarminus', 'coveragecountspastes'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const n = (v) => Number(v);

// ---------------------------------------------------------------------------
// The world this migration lands in. Every table here exists on production
// with these columns; what is modelled rather than copied is RLS, which is the
// point of the view being security_invoker, and inventory_on_hand_current_v,
// which on production is a DEFINER wrapper filtered on active_company_id() --
// a table with that same policy behaves identically from the view's side.
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UB}');
grant usage on schema auth to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create function public.refresh_chat_schema_catalog() returns void language plpgsql as $$ begin return; end $$;
-- On production this is (now() at time zone the company's own zone)::date.
-- Here it is settable, which is the only way to stage the hours when the
-- company's day and the session's day are different days.
create function public.silo_business_today() returns date language sql stable as
  $$ select coalesce(nullif(current_setting('test.today', true), '')::date, current_date) $$;
-- The company's zone. A timestamptz cast to date goes through the SESSION's
-- zone unless it is converted first, and the session here is UTC, as it is on
-- production.
create function public.silo_business_timezone() returns text language sql stable as
  $$ select coalesce(nullif(current_setting('test.tz', true), ''), 'America/Los_Angeles') $$;

create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');

create table public.launch_calendar (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  title text, launch_date date, status text, archived_at timestamptz,
  updated_at timestamptz default now());
create table public.launch_product_readiness (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  launch_id uuid, product_title text, po_number text, vendor_name text,
  expected_units integer, readiness_status text, website_status text,
  product_shot_status text, copy_status text, updated_at timestamptz default now());
create table public.launch_channel_items (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  launch_id uuid, channel text, item_title text, scheduled_date date,
  status text, owner text, assigned_to uuid, created_by uuid);
create table public.po_headers (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  po_name text, status text, expected_arrival_date date, factory_id uuid,
  created_by uuid, updated_at timestamptz default now());
create table public.po_status_options (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  name text, sort_order integer, is_open boolean, needs_receipt boolean,
  is_final boolean, is_active boolean);
create table public.factories (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  factory_name text);
create table public.payment_requests (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  vendor_name text, vendor_name_manual text, invoice_number text,
  amount_due numeric, due_date date, workflow_status text,
  assigned_to uuid, created_by uuid, created_at timestamptz default now());
create table public.inventory_on_hand_current_v (
  company_entity_id uuid, product_title text, variant_sku text,
  total_available_quantity numeric, snapshot_at timestamptz);
-- The tables the job's own evidence reads. Every column here exists on
-- production with this name; what is modelled rather than copied is RLS.
create table public.plaid_accounts (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  name text, mask text, type text, current_balance numeric,
  available_balance numeric, balance_updated_at timestamptz);
create table public.card_transactions (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  plaid_account_id uuid, amount numeric, txn_date date, provider_status text);
create table public.products_master (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  product_title text, unit_cost numeric);
create table public.shopify_orders (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  total_price numeric, created_at timestamptz default now());
-- The matview itself, unreadable to a client role, exactly as 20260708060000
-- leaves it. The readmatview mutation points the view at this on purpose.
create table public.inventory_on_hand_current_mv (
  company_entity_id uuid, product_title text, variant_sku text,
  total_available_quantity numeric, snapshot_at timestamptz);

grant select on all tables in schema public to authenticated;
revoke all on public.inventory_on_hand_current_mv from authenticated, anon;
-- Production: launch_product_readiness_active_write, an ALL policy on the
-- active company, and Supabase's default table grants.
grant update on public.launch_product_readiness to authenticated;
`);

// RLS, so "security_invoker" means something here. These are the policies the
// real tables carry: read what belongs to the active company.
for (const t of ['launch_calendar', 'launch_product_readiness', 'launch_channel_items',
  'po_headers', 'po_status_options', 'factories', 'payment_requests',
  'inventory_on_hand_current_v', 'plaid_accounts', 'card_transactions',
  'products_master', 'shopify_orders']) {
  await db.exec(`
    alter table public.${t} enable row level security;
    create policy ${t}_sel on public.${t} for select to authenticated
      using (company_entity_id = public.active_company_id());`);
}
await db.exec(`
  create policy launch_product_readiness_wr on public.launch_product_readiness for update to authenticated
    using (company_entity_id = public.active_company_id())
    with check (company_entity_id = public.active_company_id());`);

// ---------------------------------------------------------------------------
// THE FIXTURE. Workspace A holds the production shape that made this view
// necessary, with the three cases side by side:
//   Sellable      a PO still with the factory, 120 units in the snapshot
//   Received      a PO reading Received, a stock row of ZERO units
//   Never made    no PO at all, and NO stock row of any kind
await db.exec(`
insert into public.po_status_options (company_entity_id, name, sort_order, is_open, needs_receipt, is_final, is_active) values
  ('${A}', 'Draft', 1, false, false, false, true),
  ('${A}', 'Sent to Factory', 2, true, false, false, true),
  ('${A}', 'Partially Received', 3, true, true, false, true),
  ('${A}', 'Received', 4, false, true, true, true),
  -- The SAME step again, differing only in case and a trailing space. The
  -- table's uniqueness is case-sensitive, so this is a row a workspace can
  -- really hold; matched on lower(btrim(...)) it would join twice and the
  -- count above the list would disagree with the list.
  ('${A}', 'received ', 5, false, true, true, true),
  ('${A}', 'sent to factory', 6, true, false, false, false),
  ('${B}', 'Sent to Factory', 2, true, false, false, true);

insert into public.factories (id, company_entity_id, factory_name) values
  ('cccccccc-0000-4000-8000-000000000001', '${A}', 'Acme Mills');

insert into public.po_headers (id, company_entity_id, po_name, status, expected_arrival_date, factory_id, created_by) values
  ('dddddddd-0000-4000-8000-000000000001', '${A}', 'PO-1', 'Sent to Factory', current_date - 3, 'cccccccc-0000-4000-8000-000000000001', '${UA}'),
  -- The same step, typed in another case with a trailing space. An exact
  -- match drops this order out of the join and the board reports it as not
  -- late, which is a confident reassurance about an order nobody is chasing.
  ('dddddddd-0000-4000-8000-000000000005', '${A}', 'PO-5', 'sent to factory ', current_date - 7, null, '${UB}'),
  -- A status this workspace no longer offers (renamed, deactivated, or typed
  -- before the options were seeded). Unknown must count as STILL OWED.
  ('dddddddd-0000-4000-8000-000000000006', '${A}', 'PO-6', 'Vanished Step', current_date - 5, null, '${UB}'),
  -- A CLOSED step typed in lower case. This order arrived; calling it still
  -- owed sends a buyer to chase a factory that already shipped.
  ('dddddddd-0000-4000-8000-000000000007', '${A}', 'PO-7', 'received', current_date - 50, null, '${UB}'),
  ('dddddddd-0000-4000-8000-000000000002', '${A}', 'PO-2', 'Received', current_date - 200, null, '${UB}'),
  ('dddddddd-0000-4000-8000-000000000003', '${A}', 'PO-3', 'Partially Received', current_date - 100, null, '${UB}'),
  ('dddddddd-0000-4000-8000-000000000004', '${A}', 'PO-4', 'Sent to Factory', current_date + 30, null, '${UB}'),
  ('dddddddd-0000-4000-8000-000000000009', '${B}', 'PO-B1', 'Sent to Factory', current_date - 9, null, '${UB}');

insert into public.launch_calendar (id, company_entity_id, title, launch_date, status, archived_at) values
  ('eeeeeeee-0000-4000-8000-000000000001', '${A}', 'Drop One', current_date + 2, 'planned', null),
  -- The SAME title on the SAME date. Grouping the lead by title merges the
  -- two and reports one launch's products as the other's.
  ('eeeeeeee-0000-4000-8000-000000000003', '${A}', 'Drop One', current_date + 2, 'planned', null),
  -- 40 days out: inside the 45-day window every launch block now uses, and
  -- outside the 30-day one the lead and the tile used to use on their own.
  ('eeeeeeee-0000-4000-8000-000000000004', '${A}', 'Far Drop', current_date + 40, 'planned', null),
  -- No title. launch_calendar.title is nullable, and a null concatenates to
  -- null: the board's one big sentence then renders as an empty element.
  ('eeeeeeee-0000-4000-8000-000000000005', '${A}', null, current_date + 3, 'planned', null),
  ('eeeeeeee-0000-4000-8000-000000000002', '${A}', 'Gone Drop', current_date - 2, 'planned', now()),
  ('eeeeeeee-0000-4000-8000-000000000009', '${B}', 'Other Drop', current_date + 1, 'planned', null);

insert into public.launch_product_readiness (company_entity_id, launch_id, product_title, po_number, readiness_status, website_status, expected_units) values
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'Sellable Tee', 'PO-1', 'approved', 'live', 500),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'Received Tee', 'PO-2', 'not_reviewed', 'not_started', 500),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'Never Made Tee', null, 'not_reviewed', 'not_started', 500),
  -- Typed with a leading and trailing space, and held in stock under another
  -- case. This product HAS 90 units; an exact title match calls it unknown.
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', ' Case Tee ', 'PO-1', 'approved', 'live', 100),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000003', 'Twin Tee', 'PO-1', 'approved', 'live', 10),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000004', 'Far Tee', 'PO-4', 'not_reviewed', 'not_started', 10),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000005', 'Nameless Tee', null, 'not_reviewed', 'not_started', 10),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000002', 'Archived Tee', 'PO-1', 'approved', 'live', 10),
  ('${B}', 'eeeeeeee-0000-4000-8000-000000000009', 'Other Tee', 'PO-B1', 'approved', 'live', 10);

insert into public.inventory_on_hand_current_v (company_entity_id, product_title, variant_sku, total_available_quantity, snapshot_at) values
  ('${A}', 'Sellable Tee', 'S-1', 70, now()),
  ('${A}', 'Sellable Tee', 'S-2', 50, now()),
  ('${A}', 'Received Tee', 'R-1', 0, now()),
  ('${A}', 'case tee', 'C-1', 90, now()),
  ('${A}', 'Twin Tee', 'T-1', 10, now()),
  ('${B}', 'Other Tee', 'O-1', 999, now());

insert into public.launch_channel_items (company_entity_id, launch_id, channel, item_title, scheduled_date, status, owner, assigned_to, created_by) values
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'email', 'Teaser One', current_date - 1, 'planned', 'Mike', null, '${UA}'),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'organic', 'Launch Post', current_date + 3, 'planned', 'Mike', '${UB}', '${UB}'),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'email', 'Old Post', current_date - 2, 'done', null, null, '${UA}'),
  ('${B}', 'eeeeeeee-0000-4000-8000-000000000009', 'email', 'Other Teaser', current_date, 'planned', null, null, '${UB}');

insert into public.payment_requests (company_entity_id, vendor_name, vendor_name_manual, invoice_number, amount_due, due_date, workflow_status, assigned_to, created_by, created_at) values
  ('${A}', 'Late Vendor', null, 'INV-1', 1000, current_date - 30, 'new', '${UA}', '${UB}', now() - interval '40 days'),
  ('${A}', 'Soon Vendor', null, 'INV-2', 2000, current_date + 5, 'new', null, '${UA}', now() - interval '3 days'),
  ('${A}', null, 'Typed Vendor', null, 500, null, 'new', null, '${UB}', now() - interval '1 day'),
  -- Open AP is not workflow_status = 'new'. A bill somebody asked a question
  -- about, and one an approver moved on, are both still unpaid and both still
  -- overdue; filtering on 'new' makes them vanish from the board.
  ('${A}', 'Info Vendor', null, 'INV-3', 300, current_date - 10, 'needs_info', null, '${UB}', now() - interval '12 days'),
  ('${A}', 'Approved Vendor', null, 'INV-4', 400, current_date - 2, 'approved', null, '${UB}', now() - interval '5 days'),
  -- No status at all. A plain NOT IN is NULL for this row, i.e. EXCLUDED, so
  -- an unpaid request with no status would vanish from every AP count -- the
  -- same disappearance the allowlist fix was about, by another route.
  ('${A}', 'Status Free Vendor', null, 'INV-5', 600, current_date - 20, null, null, '${UB}', now() - interval '21 days'),
  ('${A}', 'Paid Vendor', null, 'INV-9', 9999, current_date - 90, 'paid', null, '${UB}', now() - interval '99 days'),
  ('${B}', 'Other Vendor', null, 'INV-B', 777, current_date - 1, 'new', null, '${UB}', now());
`);

// The rows the JOB's own evidence reads (migration 20261211200000). Three
// faults are staged on purpose, because each one is a sentence the board must
// get right rather than a number it can print:
//   * a bank balance that is the EXACT mirror of the day's pending rows, which
//     is what a sync artefact looks like and is not cash
//   * a giveaway listing sharing its SKU with a product the shop sells, so one
//     pool of units is promised twice
//   * unit cost set on almost nothing, so margin cannot be quoted at all
await db.exec(`
insert into public.plaid_accounts (id, company_entity_id, name, mask, type, current_balance, available_balance, balance_updated_at) values
  ('ffffffff-0000-4000-8000-000000000001', '${A}', 'Operating', '2588', 'depository', -500, -500, now()),
  ('ffffffff-0000-4000-8000-000000000002', '${A}', 'Savings', '9001', 'depository', 1000, 1000, now()),
  -- A credit card is not cash. It must not be summed into a cash sentence.
  ('ffffffff-0000-4000-8000-000000000003', '${A}', 'Card', '4036', 'credit', 25000, 0, now()),
  ('ffffffff-0000-4000-8000-000000000009', '${B}', 'Their Bank', '7777', 'depository', 42, 42, now()),
  -- A depository account that has reported NO balance: freshly connected, or
  -- a sync that did not come back. Read as zero it is silently left out of a
  -- total that still reads like the whole of cash.
  ('ffffffff-0000-4000-8000-00000000000b', '${B}', 'Just Connected', '8888', 'depository', null, null, null);

insert into public.card_transactions (company_entity_id, plaid_account_id, amount, txn_date, provider_status) values
  ('${A}', 'ffffffff-0000-4000-8000-000000000001', 300, current_date, 'pending'),
  ('${A}', 'ffffffff-0000-4000-8000-000000000001', 200, current_date, 'pending'),
  -- A posted row is not pending, and a removed one is not a transaction at
  -- all: 275 removed rows totalling $4.03M sat in 30 days of production.
  ('${A}', 'ffffffff-0000-4000-8000-000000000001', 7000, current_date - 1, 'posted'),
  ('${A}', 'ffffffff-0000-4000-8000-000000000001', 9000, current_date - 1, 'removed'),
  ('${B}', 'ffffffff-0000-4000-8000-000000000009', 11, current_date, 'pending');

insert into public.products_master (company_entity_id, product_title, unit_cost) values
  ('${A}', 'Sellable Tee', 10), ('${A}', 'Received Tee', null),
  ('${A}', 'Never Made Tee', 0), ('${A}', 'Twin Tee', null),
  -- In the catalogue and on no launch: the launch's own hand-offs must not
  -- answer for it, and the workspace-wide evidence block still must.
  ('${A}', 'Catalogue Only Tee', null),
  ('${B}', 'Other Tee', 5);

-- Anchored to the COMPANY's day, never to now(). An order stamped now() is
-- today in UTC and YESTERDAY in California for the eight hours after UTC
-- midnight, so a fixture built from now() makes this suite fail between 00:00
-- and 08:00 UTC and pass the rest of the day -- which is how it went red at
-- 00:07 UTC on a PR that had not touched it.
insert into public.shopify_orders (company_entity_id, total_price, created_at) values
  ('${A}', 100, (((select public.silo_business_today()) - 1) + time '00:30')
                at time zone (select public.silo_business_timezone())),
  ('${A}', 50,  (((select public.silo_business_today()) - 1) + time '02:00')
                at time zone (select public.silo_business_timezone())),
  ('${A}', 999, ((select public.silo_business_today()) + time '00:05')
                at time zone (select public.silo_business_timezone())),
  ('${B}', 7,   (((select public.silo_business_today()) - 1) + time '09:00')
                at time zone (select public.silo_business_timezone()));

-- A giveaway listing and a product the shop sells, under ONE SKU. Production
-- holds 49 of these pairs with units in stock.
insert into public.inventory_on_hand_current_v (company_entity_id, product_title, variant_sku, total_available_quantity, snapshot_at) values
  ('${A}', 'Flag Socks', 'FS-1', 100, now()),
  ('${A}', 'Flag Socks (Free With Purchase)', 'FS-1', 100, now()),
  -- A pair with nothing left: a promise nobody can take up either way, and
  -- not worth a sentence.
  ('${A}', 'Gone Pin', 'GP-1', 0, now()),
  ('${A}', 'Gone Pin (Free with Purchase)', 'GP-1', 0, now()),
  -- TWO LISTINGS, NEITHER FREE. One SKU listed twice is ordinary -- a colour
  -- way, a bundle, a re-listing -- and saying it gives away stock is a false
  -- alarm on a page somebody decides from.
  ('${A}', 'Twin Listing A', 'TL-1', 40, now()),
  ('${A}', 'Twin Listing B', 'TL-1', 40, now());
`);

// ---------------------------------------------------------------------------
// The questions the coverage lens counts, and the RLS that decides how many of
// them a reader can see at all. On production silo_chat_audit_log is readable
// row by row -- your own, or everybody's if you are an exec or the owner -- so
// the ask figure is the demand THE READER CAN SEE. Modelled here, because a
// lens that silently showed one person's questions as the workspace's demand
// would be wrong in the direction nobody checks.
await db.exec(`
create function public.is_exec_or_owner() returns boolean language sql stable as
  $$ select coalesce(nullif(current_setting('test.exec', true), '')::boolean, false) $$;
create table public.silo_chat_audit_log (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  created_by uuid, question text, status text,
  created_at timestamptz default now());
alter table public.silo_chat_audit_log enable row level security;
create policy chat_read on public.silo_chat_audit_log for select to authenticated
  using (company_entity_id = public.active_company_id()
         and (created_by = auth.uid() or public.is_exec_or_owner()));
grant select on public.silo_chat_audit_log to authenticated;
insert into public.silo_chat_audit_log (company_entity_id, created_by, question, created_at) values
  ('${A}', '${UA}', 'what stock is on hand for the new drop', now() - interval '2 days'),
  ('${A}', '${UA}', 'which purchase order is late', now() - interval '3 days'),
  ('${A}', '${UB}', 'how much is past due in payment requests', now() - interval '4 days'),
  ('${A}', '${UB}', 'which vendor has the most open purchase orders', now() - interval '5 days'),
  -- A pasted report naming every area at once. Over 400 characters, so it is
  -- not an ask about any one of them.
  ('${A}', '${UA}', 'Summarise this: ' || repeat('purchase order vendor stock launch payment request ', 12), now() - interval '1 day'),
  -- Outside the 120-day window, so it counts for nothing.
  ('${A}', '${UA}', 'what is our return rate', now() - interval '200 days'),
  -- Another workspace's question, which must never land in this one's demand.
  ('${B}', '${UB}', 'how much is past due in payment requests', now() - interval '2 days');
`);

const MIGRATION = new URL('../../supabase/migrations/20261211090000_silo_board_blocks.sql',
  import.meta.url);
const MIGRATION2 = new URL('../../supabase/migrations/20261211120000_silo_board_business_date.sql',
  import.meta.url);
// PR 2: the suite tabs become ONE JOB. Applied here too, because the board
// production runs is all three files in order: the 13 suite blocks are
// switched OFF by this file, and the nine job blocks are what a person reads.
const MIGRATION3 = new URL('../../supabase/migrations/20261211200000_silo_board_jobs.sql',
  import.meta.url);
// PR 3: the page gets the mockup's layout and motion. Two pieces of that are
// DATA -- the follow-up strip, and the line under an opened query saying what
// the rows are not -- so they are here.
const MIGRATION4 = new URL('../../supabase/migrations/20261211230000_silo_board_followups.sql',
  import.meta.url);
// A chip reads 21,596, not 21596: every other number on this board is grouped,
// and one that is not reads as a different kind of number.
const MIGRATION5 = new URL('../../supabase/migrations/20261212000000_silo_board_followup_counts.sql',
  import.meta.url);
// PR 4: Today stops being a list and becomes the loop, with the break in it.
// The hand-offs between the checks are DATA, one declared query, so they are
// here with the rest.
const MIGRATION6 = new URL('../../supabase/migrations/20261212020000_silo_board_circuit.sql',
  import.meta.url);

// PR 5: the board gets an AUDIENCE, a second loop, and a lens that says what
// nothing is watching. Blake, 2026-12-12: "Should be owner executive cant just
// be one person?" and "Def cool how to ensure all be captured".
const MIGRATION7 = new URL('../../supabase/migrations/20261212080000_silo_board_audiences.sql',
  import.meta.url);

// The gap closer: a launch product that sells under another name is a LINK
// gap. Blake, 2026-12-12, on Tech Travel: "reads as false claims cause is
// ready technically".
const MIGRATION8 = new URL('../../supabase/migrations/20261212100000_launch_listing_match.sql',
  import.meta.url);

function mutate(sql) {
  if (!MUT) return sql;
  const swap = (from, to) => {
    assert.ok(sql.includes(from), `mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'noshape') swap('constraint silo_board_blocks_query_shape check (', 'constraint silo_board_blocks_query_shape check (true or ');
  if (MUT === 'nocompanytoken') swap("and position('{{company}}' in query) > 0", 'and true');
  if (MUT === 'noboundary') {
    // Both boundaries have to go: the TRAILING one alone still saves
    // created_at, which is why removing only the leading one was not a
    // mutation this suite could see.
    swap("'\\y(insert|update|delete", "'(insert|update|delete");
    swap("|lo_import|lo_export)\\y'", "|lo_import|lo_export)'");
  }
  if (MUT === 'writepolicy') {
    // Idempotent, so the migration still applies TWICE and the fault shows
    // up where it belongs -- in the policy check -- rather than as an apply
    // error that would have hidden it.
    swap('revoke all on table public.silo_board_blocks from anon;',
      `drop policy if exists silo_board_blocks_ins on public.silo_board_blocks;
       create policy silo_board_blocks_ins on public.silo_board_blocks
         for insert to authenticated with check (true);
       revoke all on table public.silo_board_blocks from anon;`);
  }
  if (MUT === 'writegrant') {
    swap('revoke insert, update, delete on table public.silo_board_blocks from authenticated;',
      'grant insert, update, delete on table public.silo_board_blocks to authenticated;');
  }
  if (MUT === 'blockanycompany') {
    swap('using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));',
      'using (active);');
  }
  if (MUT === 'sellablestatus') {
    swap('(coalesce(s.on_hand_units, 0) > 0)          as is_sellable',
      "(coalesce(p.status, '') in ('Received', 'Partially Received')) as is_sellable");
  }
  if (MUT === 'unknowniszero') swap('(s.stock_as_of is null)                     as unknown_to_stock', 'false as unknown_to_stock');
  if (MUT === 'definerview') swap("alter view public.launch_stock_readiness_v set (security_invoker = true);", 'select 1');
  if (MUT === 'readmatview') swap('public.inventory_on_hand_current_v i', 'public.inventory_on_hand_current_mv i');
  if (MUT === 'daysplural') swap("case when abs(coalesce(n, 0)) = 1 then ' day' else ' days' end", "' days'");
  // Review cycle 1's findings, each as a mutation, so the fix is pinned.
  if (MUT === 'apnewonly') {
    sql = sql.split("coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')")
      .join("workflow_status = 'new'");
    assert.ok(!sql.includes('not in (\'paid\''), 'the apnewonly mutation found nothing to change');
  }
  if (MUT === 'rawtitle') {
    swap('where lower(btrim(i.product_title)) = lower(btrim(r.product_title))',
      'where i.product_title = r.product_title');
    // The view 20261212100000 redeclares reads under the confirmed listing;
    // the raw compare has to reach that one too, or the shipped view keeps
    // the fix and the mutation tests nothing.
    swap("where lower(btrim(i.product_title))\n         = lower(btrim(coalesce(nullif(btrim(r.listing_title), ''), r.product_title)))",
      "where i.product_title\n         = coalesce(nullif(btrim(r.listing_title), ''), r.product_title)");
  }
  if (MUT === 'exactstatus') {
    sql = sql.split('lower(btrim(o.name)) = lower(btrim(p.status))').join('o.name = p.status');
  }
  if (MUT === 'closedunlessopen') {
    // An unknown status counts as closed instead of open -- the inner-join
    // behaviour, by another route.
    sql = sql.split('coalesce(o.is_open, true)').join('coalesce(o.is_open, false)');
  }
  if (MUT === 'leadbytitle') {
    // The lead joins its products on launch_id. Joining on the TITLE instead
    // folds a twin launch's products into both sentences, which is the fault
    // grouping by title used to cause, by the route the rewritten lead has.
    swap(`      on r.launch_id = cal.launch_id
     and r.company_entity_id = {{company}}`,
      `      on r.launch_title = cal.launch_title
     and r.company_entity_id = {{company}}`);
  }
  if (MUT === 'shortwindow') {
    // Every launch block reads the same 45-day window. Shortening one of them
    // puts a number over a list it disagrees with.
    swap('   and not is_sellable\n   and launch_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 45',
      '   and not is_sellable\n   and launch_date between (select public.silo_business_today()) - 14 and (select public.silo_business_today()) + 30');
  }
  // Review cycle 2.
  if (MUT === 'nulltitle') {
    swap("coalesce(nullif(btrim(c.title), ''), 'An untitled launch') as launch_title",
      'c.title as launch_title');
    swap("select coalesce(nullif(btrim(launch_title), ''), 'Untitled launch') as title",
      'select launch_title as title');
  }
  if (MUT === 'nullstatus') {
    sql = sql.split("coalesce(workflow_status, '') not in").join('workflow_status not in');
  }
  if (MUT === 'optionfanout') {
    // Back to a plain join, so two option rows for one status count the order
    // twice.
    sql = sql.split(`left join lateral (
    select o.is_open, o.needs_receipt
      from public.po_status_options o
     where o.company_entity_id = p.company_entity_id
       and lower(btrim(o.name)) = lower(btrim(p.status))
     order by o.is_active desc, o.sort_order
     limit 1
  ) o on true`).join(`left join public.po_status_options o
    on o.company_entity_id = p.company_entity_id
   and lower(btrim(o.name)) = lower(btrim(p.status))`);
  }
  if (MUT === 'sessiondate') {
    // Back to the database session's day. On a workspace west of it, that is
    // tomorrow's board for most of the working day.
    const before = sql;
    sql = sql.split('(select public.silo_business_today())').join('current_date');
    assert.notEqual(sql, before, `mutation ${MUT} could not find its target`);
  }
  if (MUT === 'sessionstamp') {
    // created_at cast straight to date, through the session's zone.
    const before = sql;
    sql = sql.split('(created_at at time zone (select public.silo_business_timezone()))::date')
      .join('created_at::date');
    assert.notEqual(sql, before, `mutation ${MUT} could not find its target`);
  }
  if (MUT === 'leadfromview') {
    // An inner join to the readiness view is what made a launch with no
    // products unreachable in the first place.
    swap(`    left join public.launch_stock_readiness_v r
      on r.launch_id = cal.launch_id`,
      `    join public.launch_stock_readiness_v r
      on r.launch_id = cal.launch_id`);
  }
  // ---- PR 2 -------------------------------------------------------------
  if (MUT === 'jobwritegrant') {
    swap('revoke insert, update, delete on table public.silo_board_jobs from authenticated;',
      'grant insert, update, delete on table public.silo_board_jobs to authenticated;');
  }
  if (MUT === 'jobanycompany') {
    swap(`      using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));
  end if;
end $$;

revoke all on table public.silo_board_jobs from anon;`,
      `      using (active);
  end if;
end $$;

revoke all on table public.silo_board_jobs from anon;`);
  }
  if (MUT === 'nextlaunchdefiner') {
    swap('alter view public.silo_next_launch_v set (security_invoker = true);', 'select 1');
  }
  if (MUT === 'emptydecision') {
    // The decision reads the picked launch through a LEFT join from a one-row
    // source, so a workspace with no launch in the window still gets a
    // sentence. An inner join gives it NO ROW, the page skips the block, and
    // a blank page reads as an all-clear.
    swap(`  from (select 1 as one) z
  left join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$),

('job.launch.ev.record'`,
      `  from (select 1 as one) z
  join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$),

('job.launch.ev.record'`);
    // ...and the same join in the decision 20261212100000 re-declares, which
    // is the one that ships.
    swap(`  left join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$
 where block_key = 'job.launch.decision';`,
      `  join public.silo_next_launch_v n on n.company_entity_id = {{company}}
$q$
 where block_key = 'job.launch.decision';`);
  }
  if (MUT === 'suitestillon') {
    // The department lists Blake rejected, left switched on underneath the job.
    swap('update public.silo_board_blocks set active = false where job_key is null;', 'select 1');
  }
  if (MUT === 'offsitehref') {
    swap("'/v2/request_manager.html' as open_href", "'https://example.com/request_manager.html' as open_href");
  }
  if (MUT === 'mirrorsubtract') {
    // Netting the day's pending rows off the balance, and no longer noticing
    // that the two are the same figure. On production that reports an
    // operating account of -$233,713.25 against 17 pending rows of exactly
    // $233,713.25 as $0 of cash, which is a number nobody can act on.
    swap(`(coalesce(p.n, 0) > 0 and d.balance is not null
          and abs(d.balance + coalesce(p.pending, 0)) < 1) as mirrors`,
      'false as mirrors');
    swap("else 'Cash reads $' || to_char((select sum(balance) from m), 'FM999,999,999')",
      "else 'Cash reads $' || to_char((select sum(balance + pending_sum) from m), 'FM999,999,999')");
  }
  if (MUT === 'pickanylaunch') {
    // The picker drops "a launch that cannot sell first", so whichever is
    // nearest leads and the one in trouble is not the one you read about.
    swap(`order by c.company_entity_id,
         (coalesce(s.blocked, 0) > 0) desc,
         (coalesce(s.products, 0) = 0) desc,`,
      `order by c.company_entity_id,`);
  }
  if (MUT === 'poolshared') {
    // The giveaway check stops requiring a listing that says free, so every
    // SKU sold under two titles is reported as a giveaway.
    swap(`  having count(*) filter (where t.is_free) > 0
     and count(*) filter (where not t.is_free) > 0
     and max(t.units) > 0)`,
      `  having count(*) > 1
     and max(t.units) > 0)`);
  }
  if (MUT === 'nullamount') {
    // A request with no amount summed as zero, and not named either. The
    // figure then reads like the whole of what is owed while leaving a bill
    // out of it. Latent on the workspace this was built against -- all 225
    // open requests carry an amount today -- which is the kind a test has to
    // hold.
    swap(`                 || case when z.no_amount = 0 then ''
                         when z.no_amount = 1 then ' One of them carries no amount, so it is not in that figure.'
                         else ' ' || z.no_amount || ' of them carry no amount, so they are not in that figure.' end end as claim,`,
      '                 end as claim,');
  }
  if (MUT === 'nullcash') {
    // An unreported balance read as zero. The total then reads like the whole
    // of cash while silently leaving an unknown amount out of it.
    swap('select a.id, a.name, a.mask, a.current_balance as balance, a.balance_updated_at',
      'select a.id, a.name, a.mask, coalesce(a.current_balance, 0) as balance, a.balance_updated_at');
    swap(`            when (select count(*) from m where balance is null) > 0`,
      '            when false');
  }
  if (MUT === 'creditiscash') {
    // A credit card balance summed into a cash sentence.
    swap("where a.company_entity_id = {{company}} and a.type = 'depository')",
      'where a.company_entity_id = {{company}})');
  }
  if (MUT === 'barecount') {
    swap(`       to_char((select count(*) from public.products_master
         where company_entity_id = {{company}} and coalesce(unit_cost, 0) = 0)::bigint, 'FM999,999,999')`,
      `       (select count(*) from public.products_master
         where company_entity_id = {{company}} and coalesce(unit_cost, 0) = 0)`);
  }
  if (MUT === 'followoffsite') {
    // A chip is a link built from a table row. One that leaves SILO is a chip
    // the page must refuse, and the page's own guard is asserted against
    // these very rows.
    swap("       '/v2/launch-calendar.html' as open_href", "       'https://example.com/launches' as open_href");
  }
  if (MUT === 'followunlinked') {
    // The chip and the quiet line count the same thing. A chip that counts
    // every launch in the window reads like a disaster that is not there.
    // Both copies: 20261212000000 re-declares the block, so changing only the
    // first file changes text nothing reads.
    swap(`           and not exists (select 1 from public.launch_product_readiness r
                            where r.launch_id = c.id and r.company_entity_id = c.company_entity_id))`,
      '           )');
  }
  if (MUT === 'nodocknote') {
    swap(`update public.silo_board_blocks set subtitle = 'Counted across every location the snapshot holds, not the web store alone.'
 where block_key = 'job.launch.ev.stock';`, '');
  }
  if (MUT === 'linkoffring') {
    // A wire to a block that is not on the ring.
    swap("'job.launch.ev.record' as from_key", "'job.launch.ev.ghost' as from_key");
  }
  if (MUT === 'linkbadstate') {
    swap("when (select priced from m) < (select total from m) then 'weak' else 'flow' end",
      "when (select priced from m) < (select total from m) then 'catastrophe' else 'flow' end");
  }
  if (MUT === 'linkmarkless') {
    // A break with nothing written on it: the ring then says something is
    // wrong without saying what.
    swap("then (select 'cost on ' || to_char(priced, 'FM999,999,999') || ' of '\n|| to_char(total, 'FM999,999,999') || ' of its products' from m) else null end",
      "then null else null end");
  }
  if (MUT === 'costanywhere') {
    // The cost hand-off measuring the WHOLE catalogue again: one unpriced
    // product anywhere in the workspace then pins this launch's wire to weak.
    swap("from public.products_master pm where pm.company_entity_id = {{company}}\nand lower(btrim(pm.product_title)) in (select title from p))",
      'from public.products_master pm where pm.company_entity_id = {{company}})');
  }
  if (MUT === 'giveawayanywhere') {
    // The giveaway hand-off measuring every SKU in the workspace, so a promo
    // on something this launch does not name lights a wire on its ring.
    swap("where free_title is not null and sold_title is not null and units > 0\nand lower(btrim(sold_title)) in (select title from p)),",
      'where free_title is not null and sold_title is not null and units > 0),');
  }
  if (MUT === 'linkalwaysbroken') {
    // A state asserted rather than measured.
    swap("case when (select total from m) = 0 then 'weak'\nwhen (select priced from m) < (select total from m) then 'weak' else 'flow' end",
      "case when true then 'weak' else 'flow' end");
  }
  if (MUT === 'areawritegrant') {
    // A browser able to write an area could file every check under an area of
    // its own and the lens would report full coverage.
    swap('grant select on public.silo_board_areas to authenticated;',
      'grant select, insert, update on public.silo_board_areas to authenticated;');
  }
  if (MUT === 'areaanycompany') {
    swap("using (active and (company_entity_id is null or company_entity_id = public.active_company_id()));",
      'using (active);');
  }
  if (MUT === 'areaoffsitehref') {
    swap("check (open_href is null\n           or (open_href ~ '^/v2/[A-Za-z0-9._/-]+\\.html$' and position('..' in open_href) = 0))",
      'check (open_href is null or true)');
  }
  if (MUT === 'oneaudience') {
    // Both loops under one audience: the switcher then has nothing to switch.
    swap("values ('job.money', null, 'Is the money moving?', 20, 'executive', 'Executive')",
      "values ('job.money', null, 'Is the money moving?', 20, 'owner', 'Owner')");
  }
  if (MUT === 'coverageblind') {
    // Every area reads watched, so an area nothing is watching looks covered.
    swap("case when checks = 0 then 'nothing is watching it'\nwhen wired = 0 then 'watched, not on a loop'\nelse 'watched' end as state",
      "'watched' as state");
  }
  if (MUT === 'matchnosku') {
    // Only the title is searched for the colourway, so a colour the listing
    // writes differently in its name is never found.
    swap("(position(u.colour in t.skus) > 0\n          or position(u.colour in lower(regexp_replace(t.product_title, '[^A-Za-z0-9]', '', 'g'))) > 0)",
      "(position(u.colour in lower(regexp_replace(t.product_title, '[^A-Za-z0-9]', '', 'g'))) > 0)");
  }
  if (MUT === 'matchanyage') {
    swap("and (t.product_title ~* '\\y(youth|kids?|toddler|infant)\\y') = u.young\n", '');
  }
  if (MUT === 'matchanygarment') {
    swap("and lower(t.product_title) ~ ('\\y' || u.garment)\n", '');
  }
  if (MUT === 'matchnocolour') {
    // A name with no colourway is matched on the garment alone.
    swap("     and u.colour <> ''\n", '');
  }
  if (MUT === 'matchtieconfirmable') {
    // A tie stops being shown as one.
    swap("(count(*) over (partition by s.readiness_id, s.score_n) - 1)::int", '0');
  }
  if (MUT === 'confirmdefiner') {
    swap("returns integer\nlanguage plpgsql\nsecurity invoker", "returns integer\nlanguage plpgsql\nsecurity definer");
  }
  if (MUT === 'confirmnocount') {
    // A refused row (zero changed) is taken as done.
    swap("    if v_changed <> 1 then", "    if false then");
  }
  if (MUT === 'confirmanylisting') {
    swap("    if v_listing is not null and not exists (", "    if false and not exists (");
  }
  if (MUT === 'stockbylaunchname') {
    // Stock is read under the launch's own name even after a listing is
    // confirmed, so confirming changes nothing.
    swap("         = lower(btrim(coalesce(nullif(btrim(r.listing_title), ''), r.product_title)))",
      "         = lower(btrim(r.product_title))");
  }
  if (MUT === 'unlinkedcannotsell') {
    // A product the snapshot does not know by name is counted as one with no
    // units -- the exact false claim on Tech Travel.
    swap("when n.blocked - n.missing = n.products then", "when n.blocked = n.products then");
    swap("when n.blocked - n.missing = 1 then 'One of '", "when n.blocked = 1 then 'One of '");
    swap("when n.blocked - n.missing > 0 then (n.blocked - n.missing) || ' of '",
      "when n.blocked > 0 then n.blocked || ' of '");
  }
  if (MUT === 'absentaszero') {
    // A confirmed listing missing from the snapshot is read as zero units --
    // a renamed, still-stocked listing becomes a false "no units".
    swap("  (s.stock_as_of is null)                     as unknown_to_stock,",
      "  (s.stock_as_of is null and nullif(btrim(r.listing_title), '') is null) as unknown_to_stock,");
  }
  if (MUT === 'absentnorelink') {
    // The relink is offered but never says the confirmed listing is gone.
    swap("case when r.listing_absent then r.listing_title end", "null::text");
  }
  if (MUT === 'unlinkedbreaks') {
    swap("when coalesce((select max(missing) from n), 0) > 0 then 'weak' else 'flow' end",
      "when coalesce((select max(missing) from n), 0) > 0 then 'break' else 'flow' end");
  }
  if (MUT === 'coverageunknownarea') {
    // Only a NULL area counts as unfiled, so a typo'd or switched-off area's
    // checks are in no figure at all.
    swap('where area_key is null or area_key not in (select area_key from ar))', 'where area_key is null)');
  }
  if (MUT === 'coverageloose') {
    // The checks filed under no area stop being counted anywhere.
    swap("from u where loose > 0) z", 'from u where false) z');
  }
  if (MUT === 'coveragewiredalways') {
    // Every check reads as being on a loop, so a check no hand-off names is
    // counted as wired in.
    swap('position(chr(39) || block_key || chr(39) in (select txt from w)) > 0 as wired', 'true as wired');
  }
  if (MUT === 'coveragewiredprefix') {
    // The bare key, unquoted: a key that is the PREFIX of a key a hand-off
    // names reads as named itself.
    swap('position(chr(39) || block_key || chr(39) in (select txt from w)) > 0 as wired',
      'position(block_key in (select txt from w)) > 0 as wired');
  }
  if (MUT === 'coveragecountssummary') {
    // Summary lines count as checks, so an area with only a quiet line on it
    // reads as watched.
    swap("from b where kind = 'evidence'),", "from b where kind in ('decision', 'evidence', 'moved', 'quiet', 'followup')),");
  }
  if (MUT === 'coveragecountspastes') {
    swap("and length(coalesce(q.question, '')) <= 400\n", '');
  }
  if (MUT === 'coverageaskanycompany') {
    // The ask count stops being scoped to the workspace.
    swap('on q.company_entity_id = {{company}}\nand (q.created_at at time zone', 'on true\nand (q.created_at at time zone');
  }
  if (MUT === 'coverageaskforever') {
    // The window disappears, so a question from last year reads as demand now.
    swap('>= (select public.silo_business_today()) - 119',
      '>= (select public.silo_business_today()) - 99999');
  }
  if (MUT === 'moneyquotesmirror') {
    // The decision quoting a balance its own bank check refuses to state --
    // exactly what the first run on production did.
    swap("         when (select mirrors from a) > 0\n           then '$' || to_char((select amount from r), 'FM999,999,999') || ' is owed and the bank balance cannot be stated today, so nothing here says it can be covered.'\n",
      '');
  }
  if (MUT === 'moneydollarminus') {
    swap("(select case when stated < 0 then '-$' else '$' end || to_char(abs(stated), 'FM999,999,999') from a)",
      "('$' || (select to_char(stated, 'FM999,999,999') from a))");
  }
  if (MUT === 'moneyalwaysflow') {
    // The money loop asserts the first hand-off instead of measuring it.
    swap("case when (select open_n from r) = 0 then 'flow'\nwhen (select accounts from a) = 0 or (select unreported from a) > 0\nor (select mirrors from a) > 0 then 'break'\nwhen (select stated from a) < (select amount from r) then 'break'\nwhen (select past from r) > 0 then 'weak' else 'flow' end as state",
      "'flow' as state");
  }
  if (MUT === 'moneynoamountok') {
    // A request carrying no amount stops breaking the loop, so the figure the
    // first hand-off compares is short and nothing says so.
    swap("select 'job.money.ev.cost', 'job.money.ev.owed',\ncase when (select no_amount from r) > 0 then 'break' else 'flow' end",
      "select 'job.money.ev.cost', 'job.money.ev.owed',\n'flow'");
  }
  if (MUT === 'noplural') {
    swap("when awaiting_receipt = 1 then ' · one is waiting on a receipt being recorded'",
      "when false then ''");
  }
  return sql;
}

// One string, so a mutation that targets text appearing in both files changes
// both. Where only one file carries the pattern, mutate() asserts it found it.
const migrationSql = mutate(
  `${await readFile(MIGRATION, 'utf8')}\n${await readFile(MIGRATION2, 'utf8')}`
  + `\n${await readFile(MIGRATION3, 'utf8')}`
  + `\n${await readFile(MIGRATION4, 'utf8')}`
  + `\n${await readFile(MIGRATION5, 'utf8')}`
  + `\n${await readFile(MIGRATION6, 'utf8')}`
  + `\n${await readFile(MIGRATION7, 'utf8')}`
  + `\n${await readFile(MIGRATION8, 'utf8')}`);

test('A  the migration applies, twice, and the view is invoker-scoped', async () => {
  await db.exec('reset role;');
  await db.exec(migrationSql);
  // apply_all_post_merge.sql replays every file, so a second run has to be a
  // no-op rather than an error.
  await db.exec(migrationSql);

  const v = await one(`select c.reloptions from pg_class c where c.oid = 'public.launch_stock_readiness_v'::regclass`);
  assert.ok((v.reloptions || []).includes('security_invoker=true'),
    'launch_stock_readiness_v must be security_invoker');
  assert.equal(
    await one(`select has_table_privilege('anon', 'public.launch_stock_readiness_v', 'select') as ok`)
      .then((r) => r.ok), false, 'anon must not read the view');
  assert.equal(
    await one(`select has_table_privilege('authenticated', 'public.launch_stock_readiness_v', 'select') as ok`)
      .then((r) => r.ok), true);
});

test('B  nobody but a migration can write a board block', async () => {
  await db.exec('reset role;');
  const t = await one(`select c.relrowsecurity as rls from pg_class c
    where c.oid = 'public.silo_board_blocks'::regclass`);
  assert.equal(t.rls, true, 'RLS must be on');

  for (const priv of ['insert', 'update', 'delete']) {
    const r = await one(
      `select has_table_privilege('authenticated', 'public.silo_board_blocks', $1) as ok`, [priv]);
    assert.equal(r.ok, false, `authenticated must not ${priv} a block`);
  }
  assert.equal(
    (await one(`select has_table_privilege('anon', 'public.silo_board_blocks', 'select') as ok`)).ok,
    false, 'anon must not read blocks');

  const write = await rows(`select p.polcmd from pg_policy p
    where p.polrelid = 'public.silo_board_blocks'::regclass and p.polcmd <> 'r'`);
  assert.equal(write.length, 0, 'a write policy would let a browser choose the SQL a board runs');

  const read = await one(`select pg_get_expr(p.polqual, p.polrelid) as q from pg_policy p
    where p.polrelid = 'public.silo_board_blocks'::regclass and p.polcmd = 'r'`);
  assert.match(read.q, /active_company_id/, 'the read policy must be scoped to the active company');
});

test('C  the shape CHECK refuses anything but one self-scoping SELECT', async () => {
  await db.exec('reset role;');
  const put = (query) => db.query(
    `insert into public.silo_board_blocks (block_key, suite, kind, title, query)
     values ('test.' || gen_random_uuid()::text, 'owner', 'quiet', 'Test', $1)`, [query]);

  const refused = async (query, why) => {
    await assert.rejects(() => put(query), /silo_board_blocks_query_shape/, why);
  };
  await refused("select 'a' as label from t where company_entity_id = {{company}}; drop table t",
    'a second statement must be refused');
  await refused("select 'a' as label from t where company_entity_id = {{company}} and (delete from t)",
    'a write word must be refused');
  await refused("select 'a' as label from public.t where company_entity_id = 'x'::uuid",
    'a query that does not scope itself must be refused');
  await refused("explain select 'a' as label from t where company_entity_id = {{company}}",
    'a statement that is not a select must be refused');
  await refused('select {{company}}', 'a query under 20 characters must be refused');

  // The word boundaries are the reason created_at and updated_at survive a
  // blacklist that contains "create" and "update". Without them every block
  // that orders by a timestamp is refused, which is the noboundary mutation.
  await put(`select 'ok' as label from public.payment_requests
    where company_entity_id = {{company}} order by created_at, updated_at limit 1`);
  await db.exec(`delete from public.silo_board_blocks where block_key like 'test.%'`);
});

test('D  every shipped block satisfies its own rule', async () => {
  await db.exec('reset role;');
  const all = await rows('select * from public.silo_board_blocks order by coalesce(suite, job_key), slot');
  // Thirteen suite blocks, eleven on the launch loop, seven on the money loop
  // (20261212080000) and the one coverage block that belongs to no loop.
  // And the launch loop's match block (20261212100000), which offers the
  // listing an unlinked product likely sells under.
  assert.equal(all.length, 33, 'thirteen suite blocks, nineteen job blocks and one coverage block');
  const suites = new Set(['owner', 'marketing', 'finance', 'purchasing']);
  const kinds = new Set(['lead', 'queue', 'numbers', 'bars', 'quiet', 'decision', 'evidence',
    'moved', 'followup', 'link', 'coverage', 'match']);
  for (const b of all) {
    assert.ok(b.suite !== null || b.job_key !== null || b.kind === 'coverage',
      `${b.block_key} belongs to neither a suite nor a job`);
    if (b.suite !== null) assert.ok(suites.has(b.suite), `${b.block_key} has an unknown suite`);
    assert.ok(kinds.has(b.kind), `${b.block_key} has an unknown kind`);
    assert.equal(b.company_entity_id, null, `${b.block_key} must ship to every workspace`);
    assert.ok(b.query.includes('{{company}}'), `${b.block_key} does not scope itself`);
    assert.equal(b.query.includes(';'), false, `${b.block_key} carries a semicolon`);
    assert.match(b.query, /^\s*(select|with)\s/i, `${b.block_key} is not a SELECT`);
    // No block may name a company, an entity key or a uuid of its own: a
    // workspace-specific block is a ROW with a company_entity_id.
    assert.doesNotMatch(b.query, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
      `${b.block_key} hard-codes a uuid`);
  }

  // Blake, 2026-12-11: "This page looks like just suite department lists."
  // The thirteen are kept in the table -- a workspace may have its own row
  // pointing at one, and a migration that deletes rows deletes somebody's --
  // but every one of them is OFF, so nothing draws a department list.
  for (const b of all.filter((x) => x.job_key === null && x.kind !== 'coverage')) {
    assert.equal(b.active, false, `${b.block_key} is a suite block and must ship switched off`);
  }
  const cov = all.filter((x) => x.kind === 'coverage');
  assert.equal(cov.length, 1, 'one coverage block, or the lens has two answers');
  assert.equal(cov[0].active, true, 'the coverage block ships on');
  assert.equal(cov[0].job_key, null, 'coverage is about every loop, so it belongs to none');
  for (const b of all.filter((x) => x.job_key !== null)) {
    assert.equal(b.active, true, `${b.block_key} is a job block and must ship on`);
  }
  for (const suite of suites) {
    assert.ok(all.some((b) => b.suite === suite), `${suite} has no blocks`);
  }
});

test('E  every shipped query runs and returns what its kind promises', async () => {
  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  // The contracts are read out of the PAGE, so a column renamed in one place
  // and not the other fails here rather than on somebody's screen.
  const contracts = {};
  const block = page.split('var REQUIRED = {')[1].split('};')[0];
  for (const line of block.split('\n')) {
    const m = line.match(/^\s*(\w+):\s*\[(.*)\]/);
    if (m) contracts[m[1]] = (m[2].match(/'[a-z_]+'/g) || []).map((s) => s.replace(/'/g, ''));
  }
  assert.ok(Object.keys(contracts).length === 8,
    'eight kinds are declared in v2/today-board.js: decision, evidence, moved, quiet, followup, link, coverage, match');

  // The list is read as the owner, because the suite blocks ship switched off
  // and the read policy only returns an active one. Every query is then RUN as
  // authenticated, which is the half that has to be true on somebody's board.
  await db.exec('reset role;');
  const all = await rows(
    'select * from public.silo_board_blocks order by coalesce(suite, job_key), slot');
  await as(UA, A);
  const seen = {};
  for (const b of all) {
    const sql = b.query.split('{{company}}').join(`'${A}'::uuid`);
    let out;
    try {
      out = await rows(sql);
    } catch (err) {
      assert.fail(`${b.block_key} did not run: ${err.message}`);
    }
    // A match block answering nothing is the GOOD case -- nothing on the
    // launch is unlinked -- and the page draws nothing for it. Its rows are
    // staged and asserted in AC, where the shape that needs it exists.
    if (b.kind !== 'match') assert.ok(out.length >= 1, `${b.block_key} returned nothing against the fixture`);
    assert.ok(out.length < 1000, `${b.block_key} has lost its limit`);
    // The suite blocks still RUN -- they are kept, switched off -- but their
    // kinds are not ones this page draws any more, so only the job's kinds
    // are held to the page's column contracts.
    for (const col of (out.length ? contracts[b.kind] || [] : [])) {
      assert.ok(Object.prototype.hasOwnProperty.call(out[0], col),
        `${b.block_key} (${b.kind}) does not return ${col}`);
    }
    seen[b.block_key] = out;
  }

  // The sentences themselves, on the staged production shape.
  const lead = seen['owner.lead.launch_at_risk'][0];
  // FOUR products on Drop One, not three: ' Case Tee ' is held in stock as
  // 'case tee', and the titles are matched on lower(btrim(...)). And it names
  // ONE launch: the second 'Drop One' on the same date is its own launch_id
  // and is not merged into this sentence.
  assert.equal(lead.headline, '2 of 4 products on Drop One cannot sell.');
  assert.match(lead.detail, /Goes live in 2 days/);
  assert.match(lead.detail, /one of them is not in the stock snapshot at all/);

  const nums = seen['owner.numbers.three'];
  // Drop One's two, plus Far Tee 40 days out. The tile and the list below it
  // read the SAME window, so a reader cannot see "2" over a list of three.
  assert.equal(nums.find((r) => /cannot sell/.test(r.label)).value, '4');
  const queueTotal = seen['owner.queue.launches']
    .reduce((t, r) => t + Number(String(r.detail).match(/^(?:One|Its one|(\d+))/)[1] || 1), 0);
  assert.equal(queueTotal, 4, 'the number above the list is the list');
  // FOUR orders are still owed past their arrival date: PO-1 and PO-3, plus
  // PO-5 whose status is the same step typed in another case with a trailing
  // space, plus PO-6 whose status this workspace no longer offers at all.
  // PO-2 is past its date too but is Received, which this workspace marks not
  // open; PO-4 is open and not yet due. Every one of those judgements comes
  // from the workspace's own po_status_options, never a status name in code.
  assert.equal(nums.find((r) => /arrival date/.test(r.label)).value, '4');
  // Open AP: the 'new' rows plus needs_info plus approved. All five are
  // unpaid; three of them are past their due date.
  assert.equal(nums.find((r) => /waiting to be paid/i.test(r.label)).value, '$4,800');

  const buyLead = seen['buy.lead.late_orders'][0];
  assert.equal(buyLead.headline, '4 open orders are past the date they were due to arrive.');
  // Exactly, not an alternation: a permissive pattern here is how "1 are
  // waiting on a receipt" survived its own review.
  assert.equal(buyLead.detail,
    'The oldest was due 100 days ago · one is waiting on a receipt being recorded');

  const finQueue = seen['fin.queue.oldest'];
  assert.equal(finQueue.length, 6, 'every unpaid request, not only the new ones');
  assert.ok(finQueue.some((r) => r.title === 'Status Free Vendor'),
    'a request with no status at all is still owed, and NOT IN would have dropped it');
  assert.ok(finQueue.some((r) => r.title === 'Info Vendor'),
    'a request somebody asked a question about is still owed');
  assert.ok(finQueue.some((r) => r.title === 'Approved Vendor'),
    'and so is one an approver has moved on');
  assert.ok(!finQueue.some((r) => /Paid Vendor/.test(r.title)), 'a paid request is not a queue');
  assert.equal(finQueue[0].title, 'Late Vendor');
  assert.match(finQueue[0].detail, /past its due date by 30 days/);
  assert.equal(finQueue[0].is_mine, true, 'the record names this person');
  assert.equal(finQueue[0].record, 'invoice INV-1');
  const typed = finQueue.find((r) => r.title === 'Typed Vendor');
  assert.ok(typed, 'a hand-typed vendor name is used when there is no matched one');
  assert.match(typed.record, /^request /, 'a request with no invoice number names itself');
  assert.match(typed.detail, /no due date/);

  const mktq = seen['mktg.queue.channel_items'];
  assert.equal(mktq.length, 2, 'the finished item is not work');
  assert.equal(mktq[0].title, 'Teaser One');
  assert.equal(mktq[0].is_mine, true);
  assert.equal(mktq.find((r) => r.title === 'Launch Post').is_mine, false,
    'an item assigned to somebody else is not yours');

  const buyQueue = seen['buy.queue.late_orders'];
  // FOUR, not six: this workspace holds 'Received' and 'received ' as two
  // option rows, and 'Sent to Factory' twice as well. Matching on
  // lower(btrim(...)) with a plain join counts those orders twice, so the
  // number above this list would disagree with the list.
  assert.equal(buyQueue.length, 4);
  assert.equal(buyQueue[0].title, 'PO-3', 'the oldest first');
  assert.equal(buyQueue[0].tone, 'neg');
  assert.ok(buyQueue.some((r) => r.title === 'PO-5'), 'a status typed in another case is still a status');
  assert.ok(buyQueue.some((r) => r.title === 'PO-6'), 'and an unknown status is still owed, not quietly fine');
  assert.ok(!buyQueue.some((r) => r.title === 'PO-7'),
    'a CLOSED step typed in lower case is still closed -- nobody chases an order that arrived');
  assert.equal(buyQueue.find((r) => r.title === 'PO-1').record, 'Acme Mills');
  assert.equal(buyQueue.find((r) => r.title === 'PO-1').is_mine, true);

  const ownerQueue = seen['owner.queue.launches'];
  assert.equal(ownerQueue.length, 3, 'the archived launch is not on the board; the far one is');
  // launch_calendar.title is nullable, and a null concatenates to null: the
  // headline would render as an empty element rather than as a sentence.
  assert.ok(ownerQueue.some((r) => r.title === 'Untitled launch'),
    'a launch with no title still has a row that says so');
  assert.equal(ownerQueue[0].title, 'Drop One', 'soonest first');
  assert.match(ownerQueue[0].detail, /2 of 4 products have no stock/);
  assert.match(ownerQueue[0].detail, /one never reached the stock snapshot/);
  assert.equal(ownerQueue[2].title, 'Far Drop');
  assert.equal(ownerQueue[2].detail,
    'Its one product has no stock · one never reached the stock snapshot',
    'never "1 of 1 products have no stock", and never "1 never reached"');
  assert.match(ownerQueue[0].open_href, /^\/v2\/[a-z-]+\.html$/);
});

test('F  a received purchase order is not sellable stock', async () => {
  await as(UA, A);
  const r = await rows(`select product_title, po_status, on_hand_units, is_sellable, unknown_to_stock
    from public.launch_stock_readiness_v order by product_title`);
  assert.equal(r.length, 7, 'every product on the four live launches, and none from the archived one');

  // The title is matched on lower(btrim(...)). This row is typed with spaces
  // around it and held in stock under another case; an exact match reports it
  // as a product the snapshot has never heard of, and the board then says a
  // launch cannot sell a product that has ninety units.
  const cased = r.find((x) => x.product_title === ' Case Tee ');
  assert.ok(cased, 'the readiness row keeps the title as it was typed');
  assert.equal(n(cased.on_hand_units), 90, 'stock found under a different case');
  assert.equal(cased.is_sellable, true);
  assert.equal(cased.unknown_to_stock, false);

  const sellable = r.find((x) => x.product_title === 'Sellable Tee');
  assert.equal(n(sellable.on_hand_units), 120, 'both stock rows for the title are summed');
  assert.equal(sellable.is_sellable, true);
  assert.equal(sellable.unknown_to_stock, false);

  // THE FAULT THIS VIEW EXISTS FOR. The purchase order says Received. The
  // snapshot holds a row for the title with zero units. A board reading the
  // status would have called this launch ready.
  const received = r.find((x) => x.product_title === 'Received Tee');
  assert.equal(received.po_status, 'Received');
  assert.equal(n(received.on_hand_units), 0);
  assert.equal(received.is_sellable, false, 'Received is not sellable stock');
  assert.equal(received.unknown_to_stock, false, 'the snapshot does hold this title');

  // And the other half of the distinction: a product the snapshot has never
  // heard of is NOT the same statement as a product that sold out.
  const never = r.find((x) => x.product_title === 'Never Made Tee');
  assert.equal(never.po_status, null);
  assert.equal(n(never.on_hand_units), 0);
  assert.equal(never.is_sellable, false);
  assert.equal(never.unknown_to_stock, true, 'no stock row at all is "unknown", not "zero"');
});

test('F2 the launch blocks all measure the same window, and the lead names one launch', async () => {
  await as(UA, A);
  // Every launch block reads the company's own today - 14 .. + 45. The number
  // in one block and the list in the next are then the same set by
  // construction, which is the only way a board of several queries cannot
  // disagree with itself in front of somebody.
  await db.exec('reset role;');
  const windows = (await rows(`select block_key, job_key, query from public.silo_board_blocks
    where query like '%launch_date between%' order by block_key`));
  assert.ok(windows.length >= 3, 'the launch blocks are still the ones being checked');
  // And NO shipped block reads the database session's date: that is the
  // company's business date, through silo_business_today(), every time.
  for (const b of await rows('select block_key, query from public.silo_board_blocks')) {
    assert.doesNotMatch(b.query, /\bcurrent_date\b/,
      `${b.block_key} reads the session's date instead of the company's`);
  }
  const viewdef = (await one(
    `select pg_get_viewdef('public.launch_stock_readiness_v'::regclass) as d`)).d;
  assert.doesNotMatch(viewdef, /\bcurrent_date\b/,
    "launch_stock_readiness_v counts days from the session's date");
  // TWO boards now, each with ONE window: the suite blocks PR 1 shipped read
  // 14..45, and the job reads 7..21 -- the same window its own picker view
  // reads, which is what stops the quiet line counting launches the decision
  // could never have been about.
  const JOB_WINDOW = '7..21';
  const SUITE_WINDOW = '14..45';
  // pg_get_viewdef re-prints a scalar subquery as "( SELECT
  // silo_business_today() AS silo_business_today)", so the date is normalised
  // by pattern rather than by string, in both the stored block text and the
  // printed view definition.
  const norm = (q) => q
    .replace(/\(\s*select\s+(?:public\.)?silo_business_today\(\)[^)]*\)/gi, 'TODAY')
    .split('t.d').join('TODAY');
  for (const b of windows) {
    // Written two ways -- as a scalar subquery, and as a one-row CTE joined in
    // where a block needs the date more than twice -- so both are normalised
    // before the window itself is compared.
    const want = b.job_key ? JOB_WINDOW : SUITE_WINDOW;
    const found = [...norm(b.query).matchAll(/launch_date between TODAY - (\d+) and TODAY \+ (\d+)/g)]
      .map((m) => m[1] + '..' + m[2]);
    assert.ok(found.length >= 1, `${b.block_key} no longer states its window`);
    for (const w of found) {
      assert.equal(w, want, `${b.block_key} measures ${w} while its board measures ${want}`);
    }
  }
  // And the view the job's decision reads measures the same window as the
  // job's own blocks, or the sentence and the count behind it disagree.
  const nextdef = norm((await one(
    `select pg_get_viewdef('public.silo_next_launch_v'::regclass) as d`)).d);
  const viewWindow = nextdef.match(/launch_date >= \(TODAY - (\d+)\)[\s\S]*?launch_date <= \(TODAY \+ (\d+)\)/i)
    || nextdef.match(/launch_date between TODAY - (\d+) and TODAY \+ (\d+)/i)
    || nextdef.match(/launch_date >= \(TODAY - '(\d+) days'::interval\)[\s\S]*?launch_date <= \(TODAY \+ '(\d+) days'::interval\)/i);
  assert.ok(viewWindow, `silo_next_launch_v no longer states its window: ${nextdef}`);
  assert.equal(viewWindow[1] + '..' + viewWindow[2], JOB_WINDOW,
    'the picker and the job blocks must measure the same days');

  // Two launches share a title and a date. The lead groups by launch_id, so
  // it reports one of them, not the two added together.
  const lead = (await rows((await one(
    `select query from public.silo_board_blocks where block_key = 'owner.lead.launch_at_risk'`))
    .query.split('{{company}}').join(`'${A}'::uuid`)))[0];
  assert.equal(lead.headline, '2 of 4 products on Drop One cannot sell.',
    'the twin launch of the same name is not folded in');
  // And a launch with no title at all is named, not left blank.
  const nameless = (await rows((await one(
    `select query from public.silo_board_blocks where block_key = 'owner.queue.launches'`))
    .query.split('{{company}}').join(`'${A}'::uuid`)))
    .find((x) => x.title === 'Untitled launch');
  assert.ok(nameless, 'a launch with no title is still named on the board');
  const twin = await rows(`select count(*) as c from public.launch_stock_readiness_v
    where launch_title = 'Drop One'`);
  assert.equal(n(twin[0].c), 5, 'both launches of that name are in the view; only the grouping separates them');
});

test('G  another workspace reaches none of it', async () => {
  await as(UB, B);
  const theirs = await rows('select product_title from public.launch_stock_readiness_v');
  assert.deepEqual(theirs.map((r) => r.product_title), ['Other Tee'],
    'workspace B sees only its own launch');

  // Ten, not twenty-three: a block with no company ships to every workspace,
  // and the read policy returns the ACTIVE ones -- which is the job's ten,
  // because the thirteen department blocks ship switched off.
  // Nineteen since 20261212080000: the money loop's seven and the coverage
  // block joined the launch loop's eleven.
  const blocks = await rows('select block_key, kind, job_key from public.silo_board_blocks');
  assert.equal(blocks.length, 20, 'the job blocks ship to every workspace');
  assert.ok(blocks.every((b) => b.job_key !== null || b.kind === 'coverage'),
    'and a client role is served the jobs and the lens, never a department list');

  // A company's own block belongs to that company alone. Inserted as the
  // migration would, because no client role can write this table.
  await db.exec('reset role;');
  await db.exec(`insert into public.silo_board_blocks (block_key, company_entity_id, suite, kind, title, query)
    values ('test.only_a', '${A}', 'owner', 'quiet',
      'A only', $q$select 'a' as label from public.po_headers where company_entity_id = {{company}} limit 1$q$)`);
  await as(UB, B);
  assert.equal(
    (await rows(`select 1 from public.silo_board_blocks where block_key = 'test.only_a'`)).length,
    0, "workspace B must not see workspace A's own block");
  await as(UA, A);
  assert.equal(
    (await rows(`select 1 from public.silo_board_blocks where block_key = 'test.only_a'`)).length,
    1, 'workspace A sees its own block');
  await db.exec('reset role;');
  await db.exec(`delete from public.silo_board_blocks where block_key = 'test.only_a'`);

  // No active company: a bookmarked tab that never resolved one. The board
  // reads nothing rather than reading everything.
  await as(UA, '');
  assert.equal((await rows('select 1 from public.launch_stock_readiness_v')).length, 0);
  assert.equal((await rows('select 1 from public.silo_board_blocks')).length, 20,
    'the blocks themselves are not company data; their ROWS are');
  // Same for the areas: SILO's vocabulary, shipped to every workspace.
  assert.equal((await rows('select 1 from public.silo_board_areas')).length, 14,
    'the areas are not company data either');
});

test('H  silo_day_count says "1 day", never "1 days"', async () => {
  await as(UA, A);
  const say = async (v) => (await one('select public.silo_day_count($1) as s', [v])).s;
  assert.equal(await say(1), '1 day');
  assert.equal(await say(-1), '1 day', 'the sign is the sentence\'s job, not the count\'s');
  assert.equal(await say(2), '2 days');
  assert.equal(await say(0), '0 days');
  assert.equal(await say(null), '0 days');
});

test('I  the verify fragment runs and answers ok', async () => {
  const composed = readSharedText('verify');
  assert.ok(composed.includes('silo_board_blocks') && composed.includes('launch_stock_readiness_v'),
    'the new fragment has to be reachable through the composed verify text');
  // It must not READ a row of the table it checks: a plain table reference
  // resolves at PLAN time, so one SELECT against a table this migration
  // creates would abort the whole verify file between a merge and its apply.
  const text = await readFile(
    new URL('../../supabase/verify_v2_schema.d/silo_board_blocks.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /from\s+public\.silo_board_blocks/i,
    'the verify fragment must not read a row of the new table');
  assert.doesNotMatch(text, /from\s+public\.launch_stock_readiness_v/i,
    'the verify fragment must not read a row of the new view');

  await db.exec('reset role;');
  // The business-date fragment DOES read rows of silo_board_blocks, and may:
  // the table is created by the earlier migration, which was applied before
  // that fragment shipped, so nothing in it resolves against an object that
  // might not exist yet.
  const dateText = await readFile(
    new URL('../../supabase/verify_v2_schema.d/silo_board_business_date.sql', import.meta.url),
    'utf8');
  assert.ok(readSharedText('verify').includes('silo_board_business_date'),
    'the business-date fragment has to be reachable through the composed verify text');

  // The job fragment, same rule, one level on: it may read ROWS of
  // silo_board_blocks (that table predates it) but NOT of silo_board_jobs,
  // which its own migration creates -- and not its new job_key COLUMN either,
  // because a column reference resolves at plan time too. to_jsonb(b) is how
  // it reads that column without naming it.
  const jobText = await readFile(
    new URL('../../supabase/verify_v2_schema.d/silo_board_jobs.sql', import.meta.url), 'utf8');
  assert.ok(readSharedText('verify').includes('silo_board_jobs'),
    'the job fragment has to be reachable through the composed verify text');
  assert.doesNotMatch(jobText, /from\s+public\.silo_board_jobs/i,
    'the job fragment must not read a row of the table its own migration creates');
  assert.doesNotMatch(jobText, /from\s+public\.silo_next_launch_v/i,
    'nor of the view it creates');
  assert.doesNotMatch(jobText, /\bb\.job_key\b/,
    'nor name the column its own migration adds -- that resolves at plan time');

  // The follow-up fragment, same rule again: it reads the kind and job_key
  // COLUMNS through to_jsonb(b), never by name.
  const followText = await readFile(
    new URL('../../supabase/verify_v2_schema.d/silo_board_followups.sql', import.meta.url), 'utf8');
  assert.ok(readSharedText('verify').includes('silo_board_followups'),
    'the follow-up fragment has to be reachable through the composed verify text');
  assert.doesNotMatch(followText, /\bb\.kind\b/,
    'the follow-up fragment must not name a column by hand -- that resolves at plan time');

  // The circuit and audience fragments, run too. The circuit one was
  // reachable but never RUN here, so a fault in it would have waited for the
  // daily drift check to say so.
  const circuitText = await readFile(
    new URL('../../supabase/verify_v2_schema.d/silo_board_circuit.sql', import.meta.url), 'utf8');
  const audText = await readFile(
    new URL('../../supabase/verify_v2_schema.d/silo_board_audiences.sql', import.meta.url), 'utf8');
  // The listing match (20261212100000): it names no new column or view
  // directly, because those resolve at plan time and the file must answer
  // between the merge and the apply.
  const matchText = await readFile(
    new URL('../../supabase/verify_v2_schema.d/launch_listing_match.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(matchText, /from\s+public\.silo_launch_listing_candidates/i,
    'the listing fragment must not call the function its own migration creates');
  assert.doesNotMatch(matchText, /\b[a-z]\.listing_title\b/,
    'nor name the column its own migration adds');
  assert.ok(readSharedText('verify').includes('silo_board_audiences'),
    'the audience fragment has to be reachable through the composed verify text');
  assert.doesNotMatch(audText, /from\s+public\.silo_board_areas/i,
    'the audience fragment must not read a row of the table its own migration creates');
  assert.doesNotMatch(audText, /\b[bj]\.(audience|area_key)\b/,
    'nor name a column its own migration adds -- that resolves at plan time');

  const statements = [...splitSqlStatements(text), ...splitSqlStatements(dateText),
    ...splitSqlStatements(jobText), ...splitSqlStatements(followText),
    ...splitSqlStatements(circuitText), ...splitSqlStatements(audText),
    ...splitSqlStatements(matchText)];
  assert.ok(statements.length >= 5, 'the fragments have to contain every check');
  for (const statement of statements) {
    const answer = await rows(statement.text);
    assert.equal(answer.length, 1, 'each check answers with one row');
    const value = String(Object.values(answer[0])[0] || '');
    assert.equal(value, 'ok', `the fragment said: ${value}`);
  }
  await as(UA, A);
});

test('J  the page and the blocks agree on every kind', async () => {
  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  // The four suites are gone from the page entirely: not relabelled, not
  // hidden behind a flag. A department switcher was the thing Blake rejected.
  assert.ok(!page.includes('var SUITES = ['), 'the page must not keep a suite switcher');
  assert.doesNotMatch(page, /data-suite/, 'nor anything that draws one');
  const order = page.match(/var ORDER = \[([^\]]*)\]/);
  assert.ok(order, 'the page declares the order it draws a job in');
  assert.equal((order[1].match(/'[a-z]+'/g) || []).join(',').replace(/'/g, ''),
    'decision,match,evidence,moved,quiet,followup,link');

  await as(UA, A);
  const kinds = (await rows(
    'select distinct kind from public.silo_board_blocks where active and job_key is not null'))
    .map((r) => r.kind);
  for (const kind of kinds) {
    // A kind the page neither draws nor consumes is skipped in silence, which
    // is how a board starts leaving something out without saying so. 'link' is
    // consumed rather than drawn: it is what the ring is made of.
    assert.ok(page.includes(`kind === '${kind}'`),
      `v2/today-board.js cannot draw a '${kind}' block, so it would be skipped silently`);
  }

  // The href guard: a block's open_href arrives from a table row, so the page
  // checks it rather than trusting it.
  const guard = page.match(/var HREF_OK = (\/.*\/);/);
  assert.ok(guard, 'the page must keep its open_href guard');
  const re = new RegExp(guard[1].slice(1, -1));
  // The pattern allows a folder since 20261212080000 (Affiliate Studio lives
  // one level down), and a dot is a legal file-name character, so the dot-dot
  // refusal is a SECOND condition in hrefOk -- held here as the page wrote it.
  const fn = page.match(/function hrefOk\(href\) \{([\s\S]*?)\n  \}/);
  assert.ok(fn, 'the page must route every href through hrefOk');
  assert.match(fn[1], /HREF_OK\.test\(href\)/, 'hrefOk must use the pattern');
  assert.match(fn[1], /href\.indexOf\('\.\.'\) < 0/, 'hrefOk must refuse a dot-dot path');
  const ok = (h) => re.test(h) && h.indexOf('..') < 0;
  assert.equal(ok('/v2/request_manager.html'), true);
  assert.equal(ok('/v2/po-builder.html?po_id=1'), true);
  assert.equal(ok('/v2/affiliates/index.html'), true);
  assert.equal(ok('javascript:alert(1)'), false);
  assert.equal(ok('https://example.com/v2/x.html'), false);
  assert.equal(ok('/v2/../pages/login.html'), false);
  assert.equal(ok('/v2/a/../../pages/login.html'), false);
  assert.equal(ok('//evil.example/v2/x.html'), false);
  // Nothing but hrefOk may test an href: a second, older test elsewhere in the
  // file would be a door the dot-dot rule does not guard.
  assert.equal((page.match(/HREF_OK\.test\(/g) || []).length, 1,
    'every href goes through hrefOk and nothing else');

  // Coverage is found by its kind, not drawn in a job, so it is held here
  // rather than by the loop above.
  assert.match(page, /var COVERAGE = 'coverage'/, 'the page must know the coverage kind');
});

// ---------------------------------------------------------------------------
const blockQuery = async (key) => {
  // Read as the OWNER, then hand the role back: the read policy only returns
  // an ACTIVE block, and the thirteen suite blocks ship switched off, so a
  // client role cannot see the ones these checks are about. The query is then
  // RUN as authenticated, which is the part that matters.
  await db.exec('reset role;');
  const row = await one(`select query from public.silo_board_blocks where block_key = $1`, [key]);
  await db.exec('set role authenticated;');
  assert.ok(row, `no block named ${key}`);
  return row.query.split('{{company}}').join(`'${A}'::uuid`);
};

test('K  a launch with no products is counted, and leads when nothing is blocked', async () => {
  await as(UA, A);
  await db.exec('begin');
  try {
    // Staged as the owner: `authenticated` has no insert grant on these
    // fixture tables, which is the production shape too.
    await db.exec('reset role;');
    await db.exec(`insert into public.launch_calendar
        (id, company_entity_id, title, launch_date, status, archived_at)
      values ('eeeeeeee-0000-4000-8000-00000000000e', '${A}', 'Bare Drop',
              current_date + 1, 'planned', null)`);
    await db.exec('set role authenticated;');

    // It does NOT take the lead off a launch that cannot sell what it names.
    // On the workspace this was built against, 21 of 27 launches in the window
    // have no product linked -- a promo or a send is a launch row too -- so an
    // empty launch leading would bury the real one.
    const lead = (await rows(await blockQuery('owner.lead.launch_at_risk')))[0];
    assert.equal(lead.headline, '2 of 4 products on Drop One cannot sell.',
      'a blocked launch outranks an empty one');

    // But it is COUNTED, in the line whose job is what was looked at.
    const quiet = (await rows(await blockQuery('owner.quiet.checked')))[0].label;
    const empty = Number(quiet.match(/(\d+) of the launches in that window have no product/)[1]);
    assert.ok(empty >= 1, `the quiet line does not count the empty launch: ${quiet}`);

    // And with nothing blocked, the empty launch IS the lead -- the sentence
    // that could not be reached at all while the lead read only the readiness
    // view, which inner-joins products.
    await db.exec('reset role;');
    await db.exec(`delete from public.launch_product_readiness where company_entity_id = '${A}'`);
    await db.exec('set role authenticated;');
    const bare = (await rows(await blockQuery('owner.lead.launch_at_risk')))[0];
    assert.equal(bare.headline, 'Bare Drop has nothing on it yet.',
      'a dated launch nobody has linked a product to is reported, not omitted');
    assert.match(bare.detail, /no product is named on it/);
    // And it does not claim to have measured anything against stock.
    assert.doesNotMatch(bare.detail, /measured against stock/);
  } finally {
    await db.exec('rollback');
  }
  await as(UA, A);
});

test('L  every date is the company\'s day, not the database session\'s', async () => {
  await as(UA, A);
  const say = async () => (await rows(await blockQuery('owner.lead.launch_at_risk')))[0].detail;
  assert.match(await say(), /Goes live in 2 days/, 'the fixture launch is two days out');

  // The company is a day ahead of the session -- the hours between a Pacific
  // midnight and a UTC one, by the other sign.
  await db.query('select set_config($1,$2,false)', ['test.today', 'tomorrow']);
  try {
    assert.match(await say(), /Goes live in 1 day/,
      'with the company a day ahead, the same launch is one day out');

    // And a window edge moves with it: an order due the session's today is
    // not late today, and is late once the company's day has turned.
    await db.exec('begin');
    try {
      await db.exec('reset role;');
      await db.exec(`insert into public.po_headers
          (id, company_entity_id, po_name, status, expected_arrival_date, factory_id, created_by)
        values ('dddddddd-0000-4000-8000-00000000000e', '${A}', 'PO-EDGE',
                'Sent to Factory', current_date, null, '${UB}')`);
      await db.exec('set role authenticated;');
      const late = await rows(await blockQuery('buy.queue.late_orders'));
      assert.ok(late.some((r) => r.title === 'PO-EDGE'),
        'an order due the company\'s yesterday is in the late queue');
      await db.query('select set_config($1,$2,false)', ['test.today', '']);
      const lateToday = await rows(await blockQuery('buy.queue.late_orders'));
      assert.ok(!lateToday.some((r) => r.title === 'PO-EDGE'),
        'and an order due the company\'s own today is not');
    } finally {
      await db.exec('rollback');
    }
  } finally {
    await db.query('select set_config($1,$2,false)', ['test.today', '']);
    await as(UA, A);
  }
});

test('M  a request is aged by the company\'s day, not the session\'s', async () => {
  await as(UA, A);
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    // 01:00 UTC tomorrow is 17:00 today in California: raised today, and
    // already carrying tomorrow's date in the session's zone.
    await db.exec(`insert into public.payment_requests
        (company_entity_id, vendor_name, invoice_number,
         amount_due, due_date, workflow_status, assigned_to, created_by, created_at)
      values ('${A}', 'Late Afternoon Vendor', 'INV-TZ', 4242, null, 'new',
              null, '${UB}', date_trunc('day', now()) + interval '25 hours')`);
    await db.exec('set role authenticated;');

    const row = (await rows(await blockQuery('fin.queue.oldest')))
      .find((r) => /Late Afternoon Vendor/.test(String(r.title)));
    assert.ok(row, 'the staged request is on the finance queue');
    assert.match(String(row.detail), /raised 0 days ago/,
      `a request raised this afternoon was not raised yesterday: ${row.detail}`);
  } finally {
    await db.exec('rollback');
  }
  await as(UA, A);
});

// ---------------------------------------------------------------------------
// PR 2: the job board. Blake, 2026-12-11: "This page looks like just suite
// department lists. Not great. Or even close to our plan."

const jobQuery = async (key) => {
  await db.exec('reset role;');
  const row = await one(`select query from public.silo_board_blocks where block_key = $1`, [key]);
  await db.exec('set role authenticated;');
  assert.ok(row, `no block named ${key}`);
  return row.query.split('{{company}}').join(`'${A}'::uuid`);
};
const jobRows = async (key) => rows(await jobQuery(key));

test('N  a job is data too, and nobody but a migration can write one', async () => {
  await db.exec('reset role;');
  assert.equal((await one(`select c.relrowsecurity as rls from pg_class c
    where c.oid = 'public.silo_board_jobs'::regclass`)).rls, true, 'RLS must be on');
  for (const priv of ['insert', 'update', 'delete']) {
    assert.equal((await one(
      `select has_table_privilege('authenticated', 'public.silo_board_jobs', $1) as ok`, [priv])).ok,
      false, `authenticated must not ${priv} a job`);
  }
  assert.equal((await one(
    `select has_table_privilege('anon', 'public.silo_board_jobs', 'select') as ok`)).ok, false,
    'anon must not read a job');
  assert.equal((await rows(`select p.polcmd from pg_policy p
    where p.polrelid = 'public.silo_board_jobs'::regclass and p.polcmd <> 'r'`)).length, 0,
    'a write policy would let a browser choose the question the board answers');
  assert.match((await one(`select pg_get_expr(p.polqual, p.polrelid) as q from pg_policy p
    where p.polrelid = 'public.silo_board_jobs'::regclass and p.polcmd = 'r'`)).q,
    /active_company_id/, 'a job belongs to every workspace or to one, like a block');

  await as(UA, A);
  const jobs = await rows('select * from public.silo_board_jobs order by slot');
  // One job shipped first, by Blake's rule: prove it on one real cross-team
  // job. Two ship since 20261212080000, one per AUDIENCE -- his call on
  // 2026-12-12: "Should be owner executive cant just be one person?"
  assert.deepEqual(jobs.map((j) => j.job_key), ['job.launch', 'job.money']);
  // The question is the words a person asks it in, which is the whole premise:
  // nobody should have to decide whether it is a marketing, buying or finance
  // question before they can read the answer.
  assert.match(jobs[0].question, /^Can we still run the next launch\?$/);
  assert.match(jobs[1].question, /^Is the money moving\?$/);
  for (const j of jobs) assert.equal(j.company_entity_id, null, `${j.job_key} ships to every workspace`);
  // Another workspace reads the same shipped jobs and none of its rows.
  await as(UB, B);
  assert.equal((await rows('select job_key from public.silo_board_jobs')).length, 2);
  await as(UA, A);
});

test('O  the job draws one decision, six pieces of evidence, what moved and a quiet line',
  async () => {
    await as(UA, A);
    const blocks = await rows(`select block_key, kind, slot, title from public.silo_board_blocks
      where job_key = 'job.launch' order by slot`);
    assert.equal(blocks.length, 12);
    assert.equal(blocks.filter((b) => b.kind === 'followup').length, 1,
      'one strip of follow-ups, each row a count and the page that owns it');
    assert.equal(blocks.filter((b) => b.kind === 'decision').length, 1,
      'exactly one decision -- two decisions is a list of options, which is what this replaced');
    assert.equal(blocks.filter((b) => b.kind === 'evidence').length, 6);
    assert.equal(blocks.filter((b) => b.kind === 'moved').length, 1);
    assert.equal(blocks.filter((b) => b.kind === 'quiet').length, 1);
    assert.equal(blocks[0].kind, 'decision', 'the decision is the first thing on the page');
    for (const b of blocks.filter((x) => x.kind === 'evidence')) {
      assert.ok(b.title && b.title.length >= 2, `${b.block_key} needs a label a reader can scan`);
    }

    // The decision itself, on the staged production shape: Drop One is two
    // days out; ONE of its 4 products is in the snapshot with no units and one
    // more is not in it by name at all -- which is a naming gap, not a product
    // that cannot sell (Blake, 2026-12-12: "reads as false claims cause is
    // ready technically"). The twin launch of the same name is NOT folded in.
    const decision = (await jobRows('job.launch.decision'))[0];
    assert.equal(decision.headline, 'One of 4 products on Drop One has no units to sell.');
    assert.match(decision.tradeoff, /One more is not linked to the listing it sells under, so its units are not counted yet\./,
      'the unlinked product is named as a link gap beside the real one, in the singular');
    assert.match(decision.tradeoff, /Pull those products off the launch, or run it short/,
      'a decision carries what it costs either way, or it is only a fact');
    assert.match(decision.tradeoff, /not from the purchase order status/,
      'and says what it measured, because "Received" is not sellable stock');
    assert.equal(decision.open_href, '/v2/launch-calendar.html',
      'v4 is a second door: the decision opens the page that owns the record');

    const record = (await jobRows('job.launch.ev.record'))[0];
    assert.match(record.claim, /The record reads planned/);
    assert.match(record.claim, /4 products and 3 scheduled items/,
      'the record is quoted as it stands: three items, two of them still open (see P)');
    assert.match(record.detail, /Mike/, 'and it names who owns the items');

    const stock = (await jobRows('job.launch.ev.stock'))[0];
    assert.match(stock.claim, /^1 of its 4 products has no units in the snapshot/);
    assert.match(stock.claim, /and one more is not linked to the listing it sells under\.$/,
      'never "1 more", and never "are not" about one product');

    const moved = await jobRows('job.launch.moved');
    assert.equal(moved.length, 4, 'four things moved: requests, orders, orders touched, the snapshot');
    const orders = moved.find((r) => /Orders yesterday/.test(r.label));
    // Two, at any hour of any day: the fixture stamps its orders against the
    // company's own day rather than now(), so this cannot pass in the
    // afternoon and fail at 00:07 UTC.
    assert.equal(orders.value, '2', 'yesterday in the COMPANY\'s zone, not the session\'s');
    assert.match(orders.note, /\$150$/);
    assert.equal(moved.find((r) => /Stock snapshot/.test(r.label)).value.length, 5,
      'the snapshot is quoted as a clock time in the company\'s own zone');

    const quiet = (await jobRows('job.launch.quiet'))[0].label;
    assert.match(quiet, /Also checked and not raised here/);
    assert.match(quiet, /runs as whoever opens it/,
      'and says plainly that what you can read is what you could query yourself');
  });

test('P  the picker names the launch in trouble, one per workspace', async () => {
  await db.exec('reset role;');
  const v = await one(`select c.reloptions from pg_class c
    where c.oid = 'public.silo_next_launch_v'::regclass`);
  assert.ok((v.reloptions || []).includes('security_invoker=true'),
    'silo_next_launch_v must be security_invoker, or it reads past RLS');
  assert.equal((await one(
    `select has_table_privilege('anon', 'public.silo_next_launch_v', 'select') as ok`)).ok, false);

  await as(UA, A);
  const picked = await rows('select * from public.silo_next_launch_v');
  assert.equal(picked.length, 1, 'one launch per workspace, so a block reads it instead of copying the picker');
  assert.equal(picked[0].launch_title, 'Drop One');
  assert.equal(n(picked[0].products), 4);
  assert.equal(n(picked[0].blocked), 2);
  assert.equal(n(picked[0].missing), 1);
  assert.equal(n(picked[0].items), 3);
  assert.equal(n(picked[0].items_open), 2, 'a finished item is not open work');
  assert.equal(picked[0].item_owner, 'Mike');

  // A launch that cannot sell what it names outranks one that is merely
  // nearer. On the workspace this was built against, 21 of 27 launches in the
  // window have nothing linked at all, so "nearest" would have led with a
  // record nobody finished instead of the launch in trouble.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`insert into public.launch_calendar
        (id, company_entity_id, title, launch_date, status, archived_at)
      values ('eeeeeeee-0000-4000-8000-00000000000a', '${A}', 'Tomorrow Drop',
              (select public.silo_business_today()) + 1, 'planned', null)`);
    await db.exec('set role authenticated;');
    const still = await rows('select launch_title from public.silo_next_launch_v');
    assert.equal(still[0].launch_title, 'Drop One',
      'a launch that cannot sell outranks a nearer one with nothing linked');

    // With nothing blocked, the EMPTY launch is what the job is about -- and
    // the decision says it is a record nobody carried through, which is
    // Blake's own correction: "employees didn't flow the launch container all
    // the way through. So it may be live in reality."
    await db.exec('reset role;');
    await db.exec(`delete from public.launch_product_readiness where company_entity_id = '${A}'`);
    await db.exec('set role authenticated;');
    const bare = (await jobRows('job.launch.decision'))[0];
    assert.match(bare.headline, /with nothing linked to it\.$/);
    assert.match(bare.tradeoff, /a record nobody finished rather than proof the launch is off/,
      'an unlinked launch is a data gap, not a launch that cannot sell');
    const bareRecord = (await jobRows('job.launch.ev.record'))[0];
    assert.match(bareRecord.detail, /a container nobody carried through/);
    const bareStock = (await jobRows('job.launch.ev.stock'))[0];
    assert.match(bareStock.claim, /nothing to measure against stock/,
      'and it does not claim to have measured stock it could not measure');
  } finally {
    await db.exec('rollback');
  }
  await as(UA, A);

  // Another workspace's launch reaches none of it.
  await as(UB, B);
  const theirs = await rows('select launch_title from public.silo_next_launch_v');
  assert.deepEqual(theirs.map((r) => r.launch_title), ['Other Drop']);
  await as(UA, A);
});

test('R  a workspace with no launch in the window still gets a sentence', async () => {
  await as(UA, A);
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`delete from public.launch_calendar where company_entity_id = '${A}'`);
    await db.exec('set role authenticated;');
    assert.equal((await rows('select 1 from public.silo_next_launch_v')).length, 0,
      'nothing is in the window');

    // A BLOCK THAT RETURNS NO ROW IS SKIPPED BY THE PAGE, and a page with no
    // decision on it reads as an all-clear. So the three blocks that are
    // about the launch answer from a one-row source and say there is nothing
    // in the window, which is a different sentence from "you are fine".
    for (const key of ['job.launch.decision', 'job.launch.ev.record', 'job.launch.ev.stock']) {
      const out = await jobRows(key);
      assert.equal(out.length, 1, `${key} answered with no row, so the page would skip it`);
    }
    const decision = (await jobRows('job.launch.decision'))[0];
    assert.equal(decision.headline, 'No launch is dated in the next three weeks.');
    assert.match(decision.tradeoff, /an absence of launches, not an all clear on the rest/,
      'and it does not let an empty window read as a clean bill of health');
    assert.equal(decision.open_href, null, 'with no launch there is no record to open');

    // The money evidence does not depend on a launch at all, so it still
    // answers: the job is cross-team by construction.
    assert.match((await jobRows('job.launch.ev.ap'))[0].claim, /waiting to be paid/);
    assert.match((await jobRows('job.launch.ev.cost'))[0].claim, /margin is not quoted/);
  } finally {
    await db.exec('rollback');
  }
  await as(UA, A);
});

test('Q  every way out of the job is one of SILO\'s own pages', async () => {
  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  const guard = page.match(/var HREF_OK = (\/.*\/);/);
  assert.ok(guard, 'the page must keep its open_href guard');
  const re = new RegExp(guard[1].slice(1, -1));

  await as(UA, A);
  const blocks = await rows(`select block_key, kind from public.silo_board_blocks
    where job_key = 'job.launch' and kind in ('decision', 'evidence') order by slot`);
  let linked = 0;
  for (const b of blocks) {
    for (const row of await jobRows(b.block_key)) {
      if (row.open_href === null || row.open_href === undefined) continue;
      linked += 1;
      assert.ok(re.test(String(row.open_href)),
        `${b.block_key} offers ${row.open_href}, which the page will refuse to draw`);
      assert.ok(String(row.open_label || '').length >= 2,
        `${b.block_key} has a link with nothing to press`);
    }
  }
  assert.ok(linked >= 6, `only ${linked} blocks name the page that owns their work`);
});

test('S  the money evidence refuses what it cannot stand behind', async () => {
  await as(UA, A);

  // THE BANK FEED, NOT THE BANK. The operating account reads -500 and its two
  // pending rows today sum to +500 -- the exact mirror, which is what a sync
  // artefact looks like. On production that was -$233,713.25 against 17
  // pending rows of $233,713.25 to the cent. A board that nets pending off
  // the balance reports that as $0 and calls it cash.
  const cash = (await jobRows('job.launch.ev.cash'))[0];
  assert.match(cash.claim, /exact mirror of its pending rows, so cash cannot be stated/);
  assert.doesNotMatch(cash.claim, /Cash reads/, 'it must not state a figure it cannot stand behind');
  assert.match(cash.detail, /Account 2588 reads \$-500\.00 against 2 pending rows of \$500\.00/);
  assert.match(cash.detail, /never subtracted from it/);
  // The credit card is not cash, and its 25,000 must not reach the sentence.
  assert.doesNotMatch(cash.claim, /25,000/);
  assert.doesNotMatch(cash.detail, /4036/);
  assert.match(cash.detail, /read across 2 cash accounts/,
    'the two depository accounts, and not the credit card');

  // ONE POOL, PROMISED TWICE. A giveaway listing sharing a SKU with a product
  // the shop sells. The pair with nothing left is not a sentence: a promise
  // nobody can take up either way.
  const give = (await jobRows('job.launch.ev.giveaway'))[0];
  assert.match(give.claim, /^One giveaway listing shares its SKU with a product you sell/);
  assert.match(give.detail, /Flag Socks \(Free With Purchase\) and Flag Socks · 100 units in one pool/);
  assert.doesNotMatch(give.detail, /Gone Pin/, 'a pair with no units left is not worth a sentence');
  assert.doesNotMatch(give.detail, /Twin Listing/,
    'and one SKU under two listings that both SELL is not a giveaway at all');

  // MARGIN IS NOT QUOTED. Unit cost is set on one of four products, so the
  // board says so instead of quoting a margin it cannot source. On production
  // it is 2 of 21,598.
  const cost = (await jobRows('job.launch.ev.cost'))[0];
  assert.equal(cost.claim, 'Unit cost is set on 1 of 5 products, so margin is not quoted here.');
  assert.match(cost.detail, /SILO says what it cannot stand behind/);

  // AN AMOUNT NOBODY FILLED IN IS NOT ZERO EITHER. Staged rather than left in
  // the fixture, because every other check counts these rows: all 225 open
  // requests on the workspace this was built against carry an amount today, so
  // this fault is latent there, which is exactly the kind a test has to hold.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`insert into public.payment_requests
        (company_entity_id, vendor_name, invoice_number, amount_due, due_date,
         workflow_status, assigned_to, created_by, created_at)
      values ('${A}', 'No Amount Vendor', 'INV-NA', null, null, 'new', null, '${UB}', now())`);
    await db.exec('set role authenticated;');
    const withNull = (await jobRows('job.launch.ev.ap'))[0];
    assert.match(withNull.claim, /across 7 requests/);
    assert.match(withNull.claim, /One of them carries no amount, so it is not in that figure\.$/,
      'a bill with no amount is named, not silently summed as nothing');
  } finally {
    await db.exec('rollback');
  }
  await as(UA, A);

  // AN UNREPORTED BALANCE IS NOT ZERO. Workspace B holds one account that
  // reads 42 and one freshly connected account that has reported nothing.
  // Coalesced to zero, the board states "Cash reads $42 across the connected
  // accounts" -- a total that reads like all of their cash while leaving an
  // unknown amount out of it.
  await as(UB, B);
  const theirCash = (await rows((await (async () => {
    await db.exec('reset role;');
    const row = await one(
      `select query from public.silo_board_blocks where block_key = 'job.launch.ev.cash'`);
    await db.exec('set role authenticated;');
    return row.query.split('{{company}}').join(`'${B}'::uuid`);
  })())))[0];
  assert.equal(theirCash.claim,
    'One connected account has not reported a balance, so cash cannot be stated today.');
  assert.doesNotMatch(theirCash.claim, /Cash reads/,
    'a figure that excludes an unknown amount is not a figure to put in front of somebody');
  assert.match(theirCash.detail, /read across 2 cash accounts · 1 of them have reported no balance at all/);
  await as(UA, A);

  // AND THE MONEY WAITING. Every unpaid request, not only the new ones.
  const ap = (await jobRows('job.launch.ev.ap'))[0];
  // Six, not three: a request somebody asked a question about, one an
  // approver moved on, and one with NO status at all are all still unpaid --
  // and a plain NOT IN is NULL for that last one, which EXCLUDES it.
  assert.match(ap.claim, /^\$4,800 is waiting to be paid across 6 requests, 4 of them past their due date\.$/);
  assert.equal(ap.open_href, '/v2/request_manager.html', 'and it opens the page that owns them');
});

test('U  the follow-up strip is a live count and the page that owns it', async () => {
  // In the mockup these are questions. There is no model on this page, so a
  // question that only navigates is a promise it cannot keep: a follow-up is
  // a number this workspace can read right now, and the page that owns the
  // work behind it.
  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  const guard = page.match(/var HREF_OK = (\/.*\/);/);
  assert.ok(guard, 'the page must keep its open_href guard');
  const re = new RegExp(guard[1].slice(1, -1));
  assert.match(page, /followup: \['label', 'open_href'\]/,
    'the page draws a chip only from a row carrying both');

  await as(UA, A);
  const chips = await jobRows('job.launch.followup');
  assert.equal(chips.length, 4, 'four ways on, and every one of them drawn');
  for (const chip of chips) {
    assert.ok(re.test(String(chip.open_href)),
      `a chip to ${chip.open_href} is one the page will refuse to draw`);
    assert.match(String(chip.label), /^\d/, 'a chip leads with the count it read');
    // Every other number this board says is grouped. A bare run of four digits
    // is one chip disagreeing with the page it sits on.
    assert.doesNotMatch(String(chip.label), /\d{4}/,
      `${chip.label} carries an ungrouped number`);
    assert.ok(String(chip.label).length >= 12, 'and says what the count is of');
  }
  // Every count goes through to_char. Asserted on the query itself, because a
  // fixture whose counts fit in three digits would never show the fault in a
  // label -- which is exactly how it reached production.
  const followSql = (await one(
    `select query from public.silo_board_blocks where block_key = 'job.launch.followup'`)).query;
  assert.equal((followSql.match(/to_char\(/g) || []).length, chips.length,
    'every chip count is grouped, as every other number on this board is');

  // Ordered by the query, not by the planner: the first chip is the one the
  // decision is about.
  assert.match(chips[0].label, /launches in the window with nothing linked$/);
  assert.equal(chips[0].open_href, '/v2/launch-calendar.html');

  // The chip and the quiet line count the SAME thing. Two numbers for one
  // fact on one page is how a board stops being believed.
  const quiet = (await jobRows('job.launch.quiet'))[0].label;
  const inQuiet = quiet.match(/of which (\d+) have nothing linked/);
  assert.ok(inQuiet, 'the quiet line still carries the count it is compared with');
  assert.equal(chips[0].label.match(/^([\d,]+)/)[1].replace(/,/g, ''), inQuiet[1],
    'the chip and the quiet line disagree, so one of them is wrong');

  // And each chip is read from this workspace's rows: another workspace gets
  // its own counts, from the same declared query.
  await as(UB, B);
  const theirs = await rows((await one(
    `select query from public.silo_board_blocks where block_key = 'job.launch.followup'`,
  )).query.split('{{company}}').join(`'${B}'::uuid`));
  assert.equal(theirs.length, 4);
  assert.notDeepEqual(theirs.map((r) => r.label), chips.map((r) => r.label),
    'two workspaces must not be handed the same numbers');
  await as(UA, A);
});

test('V  every claim that opens carries the line saying what its rows are not', async () => {
  await as(UA, A);
  // EVERY job's evidence, not one job's. A second loop shipped with no
  // provenance line at all and this test, scoped to the first, said nothing.
  const evidence = await rows(`select block_key, subtitle from public.silo_board_blocks
    where job_key is not null and kind = 'evidence' order by job_key, slot`);
  assert.ok(evidence.length >= 10, 'the board has lost evidence blocks');
  for (const b of evidence) {
    assert.ok(b.subtitle && b.subtitle.trim().length >= 30,
      `${b.block_key} opens a query with no line saying what those rows are not`);
    assert.match(b.subtitle, /\.$/, `${b.block_key} note is not a sentence`);
    assert.ok(b.subtitle.trim().length <= 80,
      `${b.block_key} note is long enough to be the how-it-works copy the UI rule forbids`);
  }
  // The page draws it, or the column is decoration.
  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  assert.match(page, /entry\.block\.subtitle/, 'the dock must draw the note it is given');
});

test('W  the circuit draws only hand-offs it measured, between checks that are on it', async () => {
  // Blake, 2026-12-11: "you still in list mode." The numbered findings became
  // a ring, and the thing that makes a ring honest rather than decorative is
  // that every wire on it is a MEASUREMENT: a declared query says which two
  // checks a hand-off runs between and what state it is in right now. These
  // are the four ways that could quietly stop being true.
  await db.exec('reset role;');
  const kind = await one(`select pg_get_constraintdef(c.oid) as def from pg_constraint c
     where c.conrelid = 'public.silo_board_blocks'::regclass
       and c.conname = 'silo_board_blocks_kind_check'`);
  assert.match(kind.def, /'link'/, 'a kind the page can draw has to be a kind the table allows');

  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  assert.match(page, /link: *\['from_key', 'to_key', 'state'\]/,
    'the page counts a link block broken unless it names both ends and the state');

  await as(UA, A);
  const links = await jobRows('job.launch.links');
  assert.ok(links.length >= 3, 'fewer than three hand-offs is not a loop');

  await db.exec('reset role;');
  const known = new Set((await rows(
    `select block_key from public.silo_board_blocks where job_key = 'job.launch' and kind = 'evidence'`))
    .map((r) => r.block_key));
  await db.exec('set role authenticated;');

  for (const link of links) {
    // A wire to a block that is not on the ring is a hand-off drawn between
    // two things the reader cannot see. The page drops it; the board should
    // not be declaring it in the first place.
    assert.ok(known.has(String(link.from_key)), `${link.from_key} is not a check on this board`);
    assert.ok(known.has(String(link.to_key)), `${link.to_key} is not a check on this board`);
    assert.notEqual(String(link.from_key), String(link.to_key), 'a hand-off runs between two checks');
    // Three states and no more. An unknown word is drawn as an ordinary
    // hand-off, so a typo here would quietly ERASE a fault rather than show
    // one -- which is the direction that matters.
    assert.ok(['flow', 'weak', 'break'].includes(String(link.state)),
      `${link.state} is not a state the page can draw`);
    // Something wrong, with nothing written on it, is a ring that says there
    // is a problem and refuses to say what.
    if (link.state !== 'flow') {
      assert.ok(String(link.mark || '').trim().length > 0, `${link.from_key} breaks with nothing written on it`);
      assert.ok(String(link.mark).length <= 60, 'a mark has to sit on the wire it is drawn on');
    }
  }

  // Every ring position is reachable: the hand-offs form ONE loop rather than
  // a handful of unconnected pairs. Walked, not asserted -- the first version
  // of this check compared a key against the list it came from, so it could
  // never fail.
  const adj = new Map();
  const edge = (a, b) => { if (!adj.has(a)) adj.set(a, new Set()); adj.get(a).add(b); };
  for (const l of links) { edge(String(l.from_key), String(l.to_key)); edge(String(l.to_key), String(l.from_key)); }
  const seen = new Set([String(links[0].from_key)]);
  const queue = [String(links[0].from_key)];
  while (queue.length) {
    for (const next of adj.get(queue.pop()) || []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  }
  assert.equal(seen.size, adj.size, 'the hand-offs are one loop, not unconnected pairs');

  // LAUNCH-SCOPED. Blake, 2026-12-12: "Keep workspace-wide AP and cash
  // warnings out of the launch verdict unless they actually affect it." Money
  // owed across the workspace and a bank feed that cannot state cash are both
  // true, and both stay on the page as evidence -- but neither is a hand-off
  // in THIS launch, so neither may be a node on its ring.
  const named = new Set(links.flatMap((l) => [String(l.from_key), String(l.to_key)]));
  for (const wide of ['job.launch.ev.ap', 'job.launch.ev.cash']) {
    assert.ok(!named.has(wide), `${wide} is workspace-wide and must not be on the launch ring`);
  }

  // The same rule inside a wire, not only in which blocks are nodes. The
  // workspace holds a giveaway listing sharing a SKU with something sold
  // (Flag Socks), and this launch names none of them -- so the giveaway
  // hand-off on ITS ring is an ordinary one, while the evidence block still
  // reports the pair. A warning that does not touch the launch is not a
  // warning about the launch.
  const giveWire = links.find((l) => String(l.from_key) === 'job.launch.ev.giveaway');
  assert.ok(giveWire, 'the giveaway hand-off is on the ring');
  assert.equal(String(giveWire.state), 'flow',
    'a promo on something this launch does not name is not a fault on its ring');
  const givenAnyway = (await jobRows('job.launch.ev.giveaway'))[0];
  assert.match(String(givenAnyway.claim), /shares its SKU/,
    'and the workspace-wide pair is still reported as evidence');

  // A mark says what was MEASURED. A product that is not in the stock snapshot
  // is a product whose stock could not be verified, which is a different claim
  // from "it cannot sell" -- the two were being used interchangeably, and that
  // is what Blake caught.
  const stockWire = links.find((l) => String(l.to_key) === 'job.launch.ev.giveaway');
  if (stockWire && stockWire.mark) {
    assert.doesNotMatch(String(stockWire.mark), /cannot sell/i,
      'the stock hand-off reports what it measured, not a verdict it did not');
  }

  // And the states are MEASURED, not asserted. Take away the thing a wire is
  // reporting and the wire has to go quiet.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    // Only the products THIS LAUNCH names: 'Catalogue Only Tee' stays
    // unpriced, and the wire has to go quiet anyway.
    await db.exec(`update public.products_master set unit_cost = 1
                    where company_entity_id = '${A}'
                      and product_title <> 'Catalogue Only Tee'`);
    await as(UA, A);
    const quiet = (await jobRows('job.launch.links'))
      .find((l) => String(l.from_key) === 'job.launch.ev.cost');
    assert.ok(quiet, 'the cost hand-off is on the ring');
    assert.equal(String(quiet.state), 'flow',
      'with every product priced, that hand-off is an ordinary one');
    assert.ok(!quiet.mark, 'and it carries nothing written on it');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }
});

// ---------------------------------------------------------------------------
// PR 5: an AUDIENCE, a second loop, and the lens that says what nothing is
// watching. Blake, 2026-12-12: "Should be owner executive cant just be one
// person?" and "Def cool how to ensure all be captured".

const covRows = async () => rows(await jobQuery('board.coverage'));

test('X  an audience is a view, and more than one of them ships', async () => {
  await db.exec('reset role;');
  const def = (await one(`select pg_get_constraintdef(c.oid) as def from pg_constraint c
     where c.conrelid = 'public.silo_board_jobs'::regclass
       and c.conname = 'silo_board_jobs_audience_shape'`));
  assert.ok(def, 'the audience has no shape rule at all');

  await as(UA, A);
  const jobs = await rows(`select job_key, audience, audience_label, slot
                             from public.silo_board_jobs order by slot`);
  const auds = [...new Set(jobs.map((j) => String(j.audience)))];
  // One audience is a page with a switcher that switches nothing, which is
  // the suite menu this board replaced wearing a different control.
  assert.ok(auds.length >= 2, `only ${auds.length} audience ships, so the switcher has nothing to do`);
  assert.equal(String(jobs.find((j) => j.job_key === 'job.launch').audience), 'owner',
    'the launch loop is what an owner opens');
  for (const j of jobs) {
    assert.ok(String(j.audience_label || '').trim().length >= 2,
      `${j.job_key} has no word for its switcher`);
  }

  // An audience may not be a permission. Every block still runs through
  // chat_run_readonly_query as the reader, so the page must not be filtering
  // by audience in SQL or gating a read on one.
  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  assert.match(page, /audience is a VIEW|VIEW and never a permission/,
    'the page must say in its own file that an audience is not a permission');
  assert.equal(/\baudience\b[^\n]*\.eq\(/.test(page), false,
    'an audience must never become a filter on a read');
});

test('Y  the areas are data, readable and writable by nobody from a browser', async () => {
  await db.exec('reset role;');
  assert.equal((await one(`select c.relrowsecurity as rls from pg_class c
    where c.oid = 'public.silo_board_areas'::regclass`)).rls, true, 'RLS must be on');
  for (const priv of ['insert', 'update', 'delete']) {
    assert.equal((await one(
      `select has_table_privilege('authenticated', 'public.silo_board_areas', $1) as ok`, [priv])).ok,
      false, `authenticated must not ${priv} an area`);
  }
  assert.equal((await one(
    `select has_table_privilege('anon', 'public.silo_board_areas', 'select') as ok`)).ok, false,
    'anon must not read an area');
  assert.equal((await rows(`select p.polcmd from pg_policy p
    where p.polrelid = 'public.silo_board_areas'::regclass and p.polcmd <> 'r'`)).length, 0,
    'a write policy would let a browser decide what counts as covered');
  assert.match((await one(`select pg_get_expr(p.polqual, p.polrelid) as q from pg_policy p
    where p.polrelid = 'public.silo_board_areas'::regclass and p.polcmd = 'r'`)).q,
    /active_company_id/, 'an area belongs to every workspace or to one, like a block');

  // The link an area carries is followed by the page, so the table refuses one
  // that leaves SILO -- and refuses a dot-dot path, which the pattern alone
  // would allow because a dot is a legal character in a file name.
  for (const href of ['https://example.com/x.html', '/v2/../secrets.html', 'javascript:x']) {
    await assert.rejects(
      db.query(`insert into public.silo_board_areas (area_key, label, ask_pattern, open_href)
                values ('probe', 'Probe', 'probe', $1)`, [href]),
      `an area accepted ${href}`);
  }
  // And accepts the two shapes SILO actually ships: a page, and a page one
  // folder down.
  await db.exec('begin');
  try {
    for (const href of ['/v2/tasks.html', '/v2/affiliates/index.html']) {
      await db.query(`insert into public.silo_board_areas (area_key, label, ask_pattern, open_href)
                      values ($2, 'Probe', 'probe', $1)`, [href, `probe${href.length}`]);
    }
  } finally { await db.exec('rollback'); }

  await as(UA, A);
  const mine = await rows(`select area_key, label, open_href from public.silo_board_areas order by slot`);
  assert.ok(mine.length >= 10, 'a coverage lens over a handful of areas is not coverage');
  const page = await readFile(new URL('../../v2/today-board.js', import.meta.url), 'utf8');
  for (const a of mine) {
    if (!a.open_href) continue;
    // The page checks the href before it follows it; an area whose href the
    // page would refuse is an area with a dead button.
    assert.match(String(a.open_href), /^\/v2\/[A-Za-z0-9._/-]+\.html$/,
      `${a.area_key} points somewhere the page will not follow`);
  }
  assert.match(page, /hrefOk\(href\)/, 'the page must run every href through one check');
});

test('Z  the lens says what nothing is watching, and counts only what you can read', async () => {
  await as(UA, A);
  const r = await covRows();
  assert.ok(r.length >= 10, 'the lens has almost nothing to report');
  for (const need of ['area', 'checks', 'wired', 'asks', 'state']) {
    assert.ok(Object.prototype.hasOwnProperty.call(r[0], need),
      `the coverage block does not return ${need}, which the page requires`);
  }

  // The point of the whole lens: an area with no check must SAY it is unread.
  // Returns ships as an area and no check on this board watches it.
  const blind = r.filter((x) => String(x.state) === 'nothing is watching it');
  assert.ok(blind.length > 0, 'every area reads as watched, so the lens cannot report a blind spot');
  for (const b of blind) assert.equal(String(b.checks), '0', `${b.area} is blind with checks on it`);

  // A check a hand-off NAMES is on a loop; one nothing names is not. That is
  // the ring's own rule, and coverage has to count it the same way or the two
  // views disagree about the same board.
  const ap = r.find((x) => String(x.area) === 'Money owed');
  assert.ok(ap, 'money owed is not an area');
  assert.ok(Number(String(ap.wired).replace(/,/g, '')) > 0,
    'the money checks are on a loop and the lens does not know it');
  const cust = r.find((x) => String(x.area) === 'Customers');
  assert.ok(cust && Number(String(cust.wired).replace(/,/g, '')) === 0,
    'an area with no check cannot be on a loop');
  // Only EVIDENCE is a check. A decision, what moved, a quiet line or a
  // follow-up filed under an area measures nothing about it, so an area
  // holding only those is still blind (review cycle 1 of #1665: the money
  // loop's quiet line once made "Accounting close" read watched).
  for (const x of r) {
    if (String(x.state) === 'in none of the figures above') continue;
    const n = Number(String(x.checks).replace(/,/g, ''));
    const shipped = Number((await one(`select count(*)::int as n from public.silo_board_blocks b
       join public.silo_board_areas a on a.area_key = b.area_key
      where b.active and b.kind = 'evidence' and a.label = $1`, [String(x.area)])).n);
    assert.equal(n, shipped, `${x.area} counts ${n} checks, but ${shipped} evidence blocks are filed under it`);
  }
  // Partly wired: the money loop's owed check is named by a hand-off, the
  // launch's AP check is filed under the same area and nothing names it.
  const owedRow = r.find((x) => String(x.area) === 'Money owed');
  assert.ok(Number(owedRow.wired) > 0 && Number(owedRow.wired) < Number(owedRow.checks),
    `money owed reads ${owedRow.wired} of ${owedRow.checks} on a loop`);
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    // A summary line alone leaves an area blind; one evidence check that no
    // hand-off names makes it watched and off every loop.
    await db.exec(`insert into public.silo_board_blocks
                     (block_key, job_key, slot, kind, title, area_key, query)
                   values ('probe.quiet', 'job.money', 98, 'quiet', null, 'returns',
                           'select ''probe'' as label where {{company}} is not null'),
                          ('probe.ev', 'job.money', 97, 'evidence', 'Probe', 'team',
                           'select ''probe'' as claim where {{company}} is not null')`);
    await as(UA, A);
    const now = await covRows();
    const ret = now.find((x) => String(x.area) === 'Returns');
    assert.equal(String(ret.checks), '0', 'a quiet line counted as a check on returns');
    assert.equal(String(ret.state), 'nothing is watching it',
      'an area with only a summary line on it reads as watched');
    const team = now.find((x) => String(x.area) === 'Team and tasks');
    assert.equal(String(team.checks), '1');
    assert.equal(String(team.state), 'watched, not on a loop',
      'a watched area off every loop has to say so, not read as fully watched');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }

  // A check whose key is the PREFIX of a key a hand-off names is not named by
  // it. Matching the bare key would read it as wired; the quoted key does not.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`insert into public.silo_board_blocks
                     (block_key, job_key, slot, kind, title, area_key, query)
                   values ('job.money.ev.co', 'job.money', 99, 'evidence', 'Prefix probe', 'customers',
                           'select ''probe'' as claim where {{company}} is not null')`);
    await as(UA, A);
    const probe = (await covRows()).find((x) => String(x.area) === 'Customers');
    assert.equal(String(probe.checks), '1', 'the probe is filed under customers');
    assert.equal(String(probe.wired), '0',
      'a key that is only the prefix of a named key is not on a loop');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }

  // A check filed under no area is in none of the figures above it, so it is
  // counted in a row of its own rather than rounded away.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`update public.silo_board_blocks set area_key = null
                    where block_key = 'job.launch.ev.stock'`);
    await as(UA, A);
    const loose = (await covRows()).find((x) => String(x.state) === 'in none of the figures above');
    assert.ok(loose, 'a check filed under no area vanished from the lens');
    assert.equal(String(loose.checks), '1', 'the uncounted checks are counted');
    // area_key is free text with no foreign key: a check filed under a key the
    // board does not list (a typo, a renamed area) or under an area switched
    // off joins no row above, so it must land here too (review cycle 2).
    await db.exec('reset role;');
    await db.exec(`update public.silo_board_blocks set area_key = 'inventory'
                    where block_key = 'job.launch.ev.giveaway'`);
    await db.exec(`update public.silo_board_areas set active = false where area_key = 'cost'`);
    await as(UA, A);
    const after = await covRows();
    const loose2 = after.find((x) => String(x.state) === 'in none of the figures above');
    const costEv = Number((await one(`select count(*)::int as n from public.silo_board_blocks
       where active and kind = 'evidence' and area_key = 'cost'`)).n);
    assert.ok(costEv > 0, 'no cost evidence to switch off');
    assert.equal(String(loose2.checks), String(2 + costEv),
      'a check under an unknown or switched-off area vanished from the lens');
    assert.ok(!after.find((x) => String(x.area) === 'Product cost and margin'), 'a switched-off area still drew');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }

  // The ask figure is the demand THE READER CAN SEE. UA can read its own two
  // questions; as an exec it can read all four in the window, and never the
  // other workspace's, and never the one outside the window.
  const asksFor = async (area, list) => {
    const row = list.find((x) => String(x.area) === area);
    return Number(String((row || {}).asks || '0').replace(/,/g, ''));
  };
  assert.equal(await asksFor('Purchasing and orders', r), 1,
    'a reader must see their own questions and no more');
  await db.query('select set_config($1,$2,false)', ['test.exec', 'true']);
  const execRows = await covRows();
  assert.equal(await asksFor('Purchasing and orders', execRows), 2,
    'an exec reads the workspace, and only this workspace');
  assert.equal(await asksFor('Returns', execRows), 0,
    'a question outside the window is not demand now');
  await db.query('select set_config($1,$2,false)', ['test.exec', '']);

  // The query scopes ITSELF, and does not lean on the chat log's policy to do
  // it: run where RLS does not apply -- the owner, a service role, a future
  // definer wrapper -- the other workspace's question still must not count.
  await db.exec('reset role;');
  const sql = (await one(`select query from public.silo_board_blocks
                           where block_key = 'board.coverage'`)).query
    .split('{{company}}').join(`'${A}'::uuid`);
  const unscoped = await rows(sql);
  assert.equal(await asksFor('Money owed', unscoped), 1,
    'the ask count reached into another workspace once RLS was out of the way');
  await as(UA, A);
});

test('AA the money loop measures its own hand-offs, and the short figure says so', async () => {
  await as(UA, A);
  const links = await jobRows('job.money.links');
  assert.equal(links.length, 4, 'the money loop is four hand-offs');
  await db.exec('reset role;');
  const known = new Set((await rows(
    `select block_key from public.silo_board_blocks where job_key = 'job.money' and kind = 'evidence'`))
    .map((r) => r.block_key));
  await db.exec('set role authenticated;');
  for (const l of links) {
    assert.ok(known.has(String(l.from_key)) && known.has(String(l.to_key)),
      `${l.from_key} -> ${l.to_key} runs between checks that are not on this loop`);
    assert.ok(['flow', 'weak', 'break'].includes(String(l.state)), `${l.state} is not a drawable state`);
    if (l.state !== 'flow') {
      assert.ok(String(l.mark || '').trim().length > 0, `${l.from_key} breaks with nothing written on it`);
      assert.ok(String(l.mark).length <= 60, 'a mark has to sit on the wire it is drawn on');
    }
  }

  // The hand-off that keeps the first one honest. A request carrying no amount
  // is missing from the figure the first hand-off compares, so the loop breaks
  // on it rather than reading a short total as good news. Latent on a
  // workspace where every request carries an amount, which is why it is here.
  const noAmount = links.find((l) => String(l.from_key) === 'job.money.ev.cost');
  assert.ok(noAmount, 'the cost hand-off is on the loop');
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`insert into public.payment_requests
                     (company_entity_id, vendor_name, amount_due, workflow_status, created_by)
                   values ('${A}', 'No Amount Co', null, 'new', '${UA}')`);
    await as(UA, A);
    const after = (await jobRows('job.money.links'))
      .find((l) => String(l.from_key) === 'job.money.ev.cost');
    assert.equal(String(after.state), 'break',
      'a request with no amount leaves the figure short and nothing says so');
    assert.match(String(after.mark), /carry no amount/, 'and the wire has to say which');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }

  // Cash that cannot be stated is not cash. With a connected account that has
  // reported no balance, the first hand-off BREAKS rather than comparing what
  // is owed against a total that silently reads a null as zero.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`update public.plaid_accounts set current_balance = null
                    where company_entity_id = '${A}' and type = 'depository'`);
    await as(UA, A);
    const owed = (await jobRows('job.money.links'))
      .find((l) => String(l.from_key) === 'job.money.ev.owed');
    assert.equal(String(owed.state), 'break', 'a balance nobody reported must not read as cover');
    assert.match(String(owed.mark), /nobody reported|no account/, 'and the wire says why');
    const decision = (await jobRows('job.money.decision'))[0];
    assert.match(String(decision.headline), /nothing here says it can be covered/,
      'the decision must not claim cover it cannot state');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }

  // A balance that is the exact mirror of its own pending rows cannot be
  // stated -- the bank check says so -- and the decision must not quote it
  // anyway. On production the first run said "owed against $-233,713 the bank
  // has stated" beside a bank check refusing to state that very figure.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    const acct = await one(`select id, current_balance from public.plaid_accounts
                             where company_entity_id = '${A}' and type = 'depository' limit 1`);
    await db.exec(`delete from public.card_transactions where plaid_account_id = '${acct.id}'`);
    await db.query(`insert into public.card_transactions (company_entity_id, plaid_account_id, amount, provider_status)
                    values ($1, $2, $3, 'pending')`, [A, acct.id, -Number(acct.current_balance)]);
    await as(UA, A);
    const dec = (await jobRows('job.money.decision'))[0];
    assert.match(String(dec.headline), /cannot be stated today/,
      'the decision refuses the figure its own bank check refuses');
    assert.doesNotMatch(String(dec.headline), /the bank has stated|the bank states/,
      'and never quotes it anyway');
    const cashEv = (await jobRows('job.money.ev.cash'))[0];
    assert.match(String(cashEv.claim), /exact mirror/, 'the bank check says why');
    const w1 = (await jobRows('job.money.links')).find((l) => String(l.from_key) === 'job.money.ev.owed');
    assert.equal(String(w1.state), 'break', 'and the hand-off from owed to cash breaks on it');
    assert.match(String(w1.mark), /cannot be stated/, 'saying so on the wire');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }

  // An overdrawn account is written -$233,713, never $-233,713.
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`delete from public.card_transactions where company_entity_id = '${A}'`);
    // One account overdrawn, the other empty: the sum is the overdraft.
    await db.exec(`update public.plaid_accounts set current_balance = -233713
                    where id = 'ffffffff-0000-4000-8000-000000000001'`);
    await db.exec(`update public.plaid_accounts set current_balance = 0
                    where id = 'ffffffff-0000-4000-8000-000000000002'`);
    await as(UA, A);
    const dec = (await jobRows('job.money.decision'))[0];
    assert.doesNotMatch(String(dec.headline), /\$-/, 'a negative figure never reads $-');
    assert.match(String(dec.headline), /-\$233,713/, 'it reads -$233,713');
  } finally {
    await db.exec('reset role;');
    await db.exec('rollback');
    await as(UA, A);
  }

  // One account is one account.
  const cashOne = (await jobRows('job.money.ev.cash'))[0];
  assert.doesNotMatch(`${cashOne.claim} ${cashOne.detail}`, /\b1 (cash )?accounts\b/,
    'never "1 accounts"');

  // Every one of its own blocks answers with the columns its kind promises.
  for (const key of ['job.money.decision', 'job.money.ev.owed', 'job.money.ev.cash',
    'job.money.ev.orders', 'job.money.ev.cost', 'job.money.quiet']) {
    const got = await jobRows(key);
    assert.ok(got.length > 0, `${key} answered with no row, and the page skips a block with no row`);
    for (const v of Object.values(got[0])) {
      assert.notEqual(v, null, `${key} returned a null in a sentence, which draws as nothing at all`);
    }
  }
});

test('T2 CI runs this suite when a board file changes, every board file', async () => {
  // Three board migrations shipped before anyone noticed the path filter
  // still named only the first. A suite that does not RUN on the file it
  // guards is a suite that has stopped guarding it.
  const yml = await readFile(new URL('../../.github/workflows/sync-tests.yml', import.meta.url), 'utf8');
  // The BOARD's own filter block alone: every other suite's patterns are in
  // the same file, and one of them is broad enough to make any check against
  // the whole file pass whatever this one says.
  const from = yml.indexOf("- 'scripts/tests/silo-board-database.test.mjs'");
  assert.ok(from > 0, 'the board suite is not in the path filter at all');
  const block = yml.slice(from).split(/\n\s+# /)[0];
  const globs = [...block.matchAll(/- '([^']+)'/g)].map((m) => m[1]);
  const covers = (path) => globs.some((g) => new RegExp('^' + g.split('*').map((x) =>
    x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$').test(path));
  const { readdir } = await import('node:fs/promises');
  const owed = [];
  for (const [dir, pick] of [['../../supabase/migrations', (f) => f.includes('silo_board')],
    ['../../supabase/verify_v2_schema.d', (f) => f.startsWith('silo_board')]]) {
    const here = dir.split('../../')[1];
    for (const f of await readdir(new URL(dir, import.meta.url))) {
      if (pick(f) && !covers(`${here}/${f}`)) owed.push(`${here}/${f}`);
    }
  }
  for (const f of ['v2/today-board.js', 'v2/today-circuit.js']) if (!covers(f)) owed.push(f);
  assert.deepEqual(owed, [], 'these board files change without running the board suite');
});

test('T  CI runs every mutation, because it reads the list out of the suite', async () => {
  // Cycle 2 of #1650 claimed the loop had been extended to 21 names; it still
  // listed 18, and the three guards that cycle had just added were run by
  // nothing. A list with two homes drifts, so neither workflow may carry one.
  const checks = [
    ['../../.github/workflows/sync-tests.yml',
      'silo-board-database.test.mjs', "const MUTS = ["],
    ['../../.github/workflows/v2-inventory-tests.yml',
      'browser/today-board.test.js', 'const MUTATIONS = {'],
  ];
  for (const [rel, runs, marker] of checks) {
    const yml = await readFile(new URL(rel, import.meta.url), 'utf8');
    // Only the board's own step, because other suites in the same workflow
    // keep their own loops and some share a mutation NAME with this one.
    const steps = yml.split('- name:').filter((step) => step.includes(runs));
    assert.ok(steps.length >= 1, `${rel} no longer runs ${runs}`);
    const mine = steps.join('\n');
    assert.ok(mine.includes(marker),
      `${rel} must read the board's mutation names out of the suite, not list them`);
    for (const name of MUTS) {
      assert.ok(!new RegExp(`for m in [^\n]*\\b${name}\\b`).test(mine),
        `${rel} hard-codes mutation ${name} -- that list is how the newest guards go unrun`);
    }
  }
});

// ---------------------------------------------------------------------------
// AC. A launch product that sells under another name is a LINK gap, and the
// board offers the listing, a person confirms it, and stock is read under it.
// Blake, 2026-12-12, on Tech Travel: "shopify has different names so this
// reads as false claims cause is ready technically". Staged on Drop One inside
// a transaction, so every other test keeps its fixture.
test('AC a product sold under another name is offered its listing, and confirming it counts the units', async () => {
  const DROP = 'eeeeeeee-0000-4000-8000-000000000001';
  await db.exec('begin');
  try {
    await db.exec('reset role;');
    await db.exec(`
      insert into public.launch_product_readiness (company_entity_id, launch_id, product_title, readiness_status, website_status)
      values ('${A}', '${DROP}', 'Flag Tech Travel Hoodie - Washed Black', 'not_reviewed', 'not_started'),
             ('${A}', '${DROP}', 'Flag Tech Travel Youth Hoodie - HT Grey', 'not_reviewed', 'not_started'),
             ('${A}', '${DROP}', 'Plain Tech Hoodie', 'not_reviewed', 'not_started'),
             ('${A}', '${DROP}', 'Twin Tech Jacket - Navy', 'not_reviewed', 'not_started');
      insert into public.inventory_on_hand_current_v (company_entity_id, product_title, variant_sku, total_available_quantity, snapshot_at) values
        -- the right one: same garment, adult, colourway in SKU and name
        ('${A}', 'Game Day Hoodie - Washed Black', 'M-TTHoodie(WashedBlack)-Mens', 70, now()),
        ('${A}', 'Game Day Hoodie - Washed Black', 'L-TTHoodie(WashedBlack)-Mens', 44, now()),
        -- decoys: youth of the same colour, adult of another colour, another garment
        ('${A}', 'Game Day Youth Hoodie - Washed Black', 'YL-TTHoodie(WashedBlack)-Y', 204, now()),
        ('${A}', 'Game Day Hoodie - Heather Grey', 'M-TTHoodie(HTGrey)-Mens', 48, now()),
        ('${A}', 'Game Day Sweatpants - Washed Black', 'M-TTSweats(WashedBlack)-Mens', 121, now()),
        -- the youth one: its colour is only in the SKU ("HT Grey" -> htgrey)
        ('${A}', 'Game Day Youth Hoodie - Heather Grey', 'YL-TTHoodie(HTGrey)-Y', 125, now()),
        -- a tie: two jackets in navy that score the same
        ('${A}', 'Coach Jacket - Navy', 'CJ-Navy', 5, now()),
        ('${A}', 'Bench Jacket - Navy', 'BJ-Navy', 6, now()),
        -- the other workspace holds a perfect match by name; A must never see it
        ('${B}', 'Other Game Day Hoodie - Washed Black', 'O-TTHoodie(WashedBlack)', 999, now());`);
    await as(UA, A);

    const offers = await jobRows('job.launch.match');
    const by = (p) => offers.find((r) => r.product === p);
    const hood = by('Flag Tech Travel Hoodie - Washed Black');
    assert.ok(hood, 'an unlinked product with a likely listing is offered it');
    assert.equal(hood.listing, 'Game Day Hoodie - Washed Black',
      'same garment, adult, and its colourway -- not the youth one, not grey, not sweatpants');
    assert.equal(hood.units, '114');
    assert.match(hood.reason, /Washed Black in its SKU and its name/);
    assert.equal(Number(hood.others), 0);
    const youth = by('Flag Tech Travel Youth Hoodie - HT Grey');
    assert.equal(youth.listing, 'Game Day Youth Hoodie - Heather Grey',
      'a colourway written differently in the name is still found in the SKU');
    assert.match(youth.reason, /HT Grey in its SKU$/);
    assert.equal(by('Plain Tech Hoodie'), undefined,
      'a name with no colourway gets no offer rather than a guess from the garment alone');
    const tie = by('Twin Tech Jacket - Navy');
    assert.ok(tie && Number(tie.others) === 1, 'two listings that score the same are shown as a tie');
    assert.match(tie.reason, /1 other listing scores the same/);
    assert.ok(!offers.some((r) => /^Other /.test(r.listing)), 'another workspace\'s stock is never offered');

    // With every product that IS in the snapshot holding units, all that is
    // left is a naming gap: the decision says NOT LINKED, never "cannot sell",
    // its move is on this page (no button of its own), and the stock hand-off
    // is weak, not broken. Received Tee is given units for this one reading.
    await db.exec('reset role;');
    await db.exec(`update public.inventory_on_hand_current_v set total_available_quantity = 5
                    where company_entity_id = '${A}' and product_title = 'Received Tee'`);
    await as(UA, A);
    const gapOnly = (await jobRows('job.launch.decision'))[0];
    assert.equal(gapOnly.headline, '5 of 8 products on Drop One are not linked to the listing they sell under.');
    assert.match(gapOnly.tradeoff, /naming gap, not proof they cannot sell/);
    assert.equal(gapOnly.open_href, null, 'the move is the Confirm press under it, not another page');
    const weak = (await jobRows('job.launch.links')).find((w) => w.from_key === 'job.launch.ev.stock');
    assert.equal(weak.state, 'weak', 'a naming gap is not a red node');
    assert.equal(weak.mark, '5 of 8 not linked to a listing');
    const gapStock = (await jobRows('job.launch.ev.stock'))[0];
    assert.equal(gapStock.claim,
      '5 of its 8 products are not linked to the listing they sell under, so their units are not counted.');

    // And with Received Tee back at zero units, THAT is a real break.
    await db.exec('reset role;');
    await db.exec(`update public.inventory_on_hand_current_v set total_available_quantity = 0
                    where company_entity_id = '${A}' and product_title = 'Received Tee'`);
    await as(UA, A);
    const before = (await jobRows('job.launch.decision'))[0];
    assert.equal(before.headline, 'One of 8 products on Drop One has no units to sell.');
    const stockWire = (await jobRows('job.launch.links')).find((w) => w.from_key === 'job.launch.ev.stock');
    assert.equal(stockWire.state, 'break', 'a product in the snapshot with NO units is a real break');
    assert.equal(stockWire.mark, '1 of 8 show no units');

    // Confirm the two right ones in one call.
    const ids = await rows(`select id, product_title from public.launch_product_readiness
      where launch_id = '${DROP}' and product_title like 'Flag Tech%' order by product_title`);
    const pairs = ids.map((r) => ({ readiness_id: r.id,
      listing_title: r.product_title.includes('Youth') ? 'Game Day Youth Hoodie - Heather Grey'
        : 'Game Day Hoodie - Washed Black' }));
    await db.query('select set_config($1,$2,false)', ['test.uid', UA]);
    const linked = await one('select public.silo_confirm_launch_listings($1::jsonb) as n', [JSON.stringify(pairs)]);
    assert.equal(Number(linked.n), 2);
    const after = await rows(`select product_title, on_hand_units, unknown_to_stock, stock_read_by
      from public.launch_stock_readiness_v where launch_id = '${DROP}' and product_title like 'Flag Tech%'
      order by product_title`);
    assert.deepEqual(after.map((r) => [Number(r.on_hand_units), r.unknown_to_stock, r.stock_read_by]),
      [[114, false, 'confirmed listing'], [125, false, 'confirmed listing']],
      'once confirmed, the launch is read under the listing name and counts its units');
    assert.ok(!(await jobRows('job.launch.match')).some((r) => r.product.startsWith('Flag Tech')),
      'a confirmed product is no longer offered');
    const stock = (await jobRows('job.launch.ev.stock'))[0];
    assert.match(stock.detail, /2 read through a confirmed listing/);

    // A CONFIRMED listing that leaves the snapshot was most likely RENAMED in
    // the store, still stocked under its new title. Absence of a title is not
    // zero units: it reads as not linked, never "no units", and the renamed
    // listing is offered with the reason saying the old one is gone.
    await db.exec('reset role;');
    await db.exec(`update public.inventory_on_hand_current_v set product_title = 'Game Day Comfort Hoodie - Washed Black'
                    where company_entity_id = '${A}' and product_title = 'Game Day Hoodie - Washed Black'`);
    await as(UA, A);
    const gone = await one(`select on_hand_units, unknown_to_stock, listing_absent, stock_read_by
      from public.launch_stock_readiness_v where launch_id = '${DROP}' and listing_title = 'Game Day Hoodie - Washed Black'`);
    assert.deepEqual([gone.unknown_to_stock, gone.listing_absent, gone.stock_read_by],
      [true, true, 'confirmed listing'], 'a confirmed listing gone from the snapshot is a link gap, flagged as one');
    const relink = (await jobRows('job.launch.match')).find((r) => r.product === 'Flag Tech Travel Hoodie - Washed Black');
    assert.ok(relink, 'it is offered a listing again');
    assert.equal(relink.listing, 'Game Day Comfort Hoodie - Washed Black', 'the renamed listing, with its units');
    assert.equal(relink.units, '114');
    assert.match(relink.reason, /^Its confirmed listing "Game Day Hoodie - Washed Black" is no longer in the snapshot · Same hoodie/);
    const goneDec = (await jobRows('job.launch.decision'))[0];
    assert.equal(goneDec.headline, 'One of 8 products on Drop One has no units to sell.',
      'only Received Tee has no units; the renamed listing is not counted as a stock break');
    const goneStock = (await jobRows('job.launch.ev.stock'))[0];
    assert.match(goneStock.detail, / · 1 read through a confirmed listing · 1 confirmed listing is no longer in the snapshot$/);
    await db.query('select set_config($1,$2,false)', ['test.uid', UA]);

    // A listing the reader's snapshot does not hold -- here, B's -- is refused.
    await assert.rejects(
      one('select public.silo_confirm_launch_listings($1::jsonb)', [JSON.stringify([
        { readiness_id: ids[0].id, listing_title: 'Other Game Day Hoodie - Washed Black' }])]),
      /no listing called/, 'a listing only another workspace holds cannot be linked');
  } finally {
    // Rollback FIRST: in an aborted transaction even a reset role fails, and
    // that second error would hide the first.
    await db.exec('rollback');
    await as(UA, A);
  }
});

test('AD confirming is all or nothing, and only what RLS lets you change', async () => {
  await db.exec('reset role;');
  const mine = await one(`select id from public.launch_product_readiness where company_entity_id = '${A}'
    and product_title = 'Never Made Tee'`);
  const theirs = await one(`select id from public.launch_product_readiness where company_entity_id = '${B}' limit 1`);
  await as(UA, A);
  await db.query('select set_config($1,$2,false)', ['test.uid', UA]);
  // One good pair and one row RLS will not let A touch: the whole batch fails,
  // and the good pair is NOT left half-applied.
  await assert.rejects(
    one('select public.silo_confirm_launch_listings($1::jsonb)', [JSON.stringify([
      { readiness_id: mine.id, listing_title: 'Sellable Tee' },
      { readiness_id: theirs.id, listing_title: 'Sellable Tee' }])]),
    /could not be changed/, 'a row RLS refuses changes zero rows, and that is a failure, not a success');
  await db.exec('reset role;');
  const still = await one(`select listing_title from public.launch_product_readiness where id = '${mine.id}'`);
  assert.equal(still.listing_title, null, 'nothing from the failed batch was kept');
  await as(UA, A);
  await db.query('select set_config($1,$2,false)', ['test.uid', UA]);
  for (const bad of ['[]', '{}', JSON.stringify([{ readiness_id: 'not-a-uuid', listing_title: 'Sellable Tee' }])]) {
    await assert.rejects(one('select public.silo_confirm_launch_listings($1::jsonb)', [bad]),
      `the call refuses ${bad}`);
  }
  // Signed out: refused before anything is read.
  await db.query('select set_config($1,$2,false)', ['test.uid', '']);
  await assert.rejects(one('select public.silo_confirm_launch_listings($1::jsonb)', [JSON.stringify([
    { readiness_id: mine.id, listing_title: 'Sellable Tee' }])]), /Sign in/);
  await db.query('select set_config($1,$2,false)', ['test.uid', UA]);
  await db.exec('reset role;');
  assert.equal((await one(`select has_function_privilege('anon',
    'public.silo_confirm_launch_listings(jsonb)', 'execute') as ok`)).ok, false, 'anon cannot call it');
  const fn = await one(`select prosecdef from pg_proc where proname = 'silo_confirm_launch_listings'`);
  assert.equal(fn.prosecdef, false, 'INVOKER: the readiness table\'s RLS is the boundary');
  const cand = await one(`select prosecdef from pg_proc where proname = 'silo_launch_listing_candidates'`);
  assert.equal(cand.prosecdef, false, 'the candidates read as the caller, so RLS scopes the stock they search');
  assert.equal((await one(`select has_function_privilege('anon',
    'public.silo_launch_listing_candidates(uuid)', 'execute') as ok`)).ok, false);
  await as(UA, A);
});

test.after(async () => { await db.close(); });
