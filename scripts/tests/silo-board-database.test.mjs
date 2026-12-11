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
  'sessiondate', 'leadfromview', 'sessionstamp'];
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
  title text, launch_date date, status text, archived_at timestamptz);
create table public.launch_product_readiness (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  launch_id uuid, product_title text, po_number text, vendor_name text,
  expected_units integer, readiness_status text, website_status text,
  product_shot_status text, copy_status text);
create table public.launch_channel_items (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  launch_id uuid, channel text, item_title text, scheduled_date date,
  status text, assigned_to uuid, created_by uuid);
create table public.po_headers (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  po_name text, status text, expected_arrival_date date, factory_id uuid,
  created_by uuid);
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
-- The matview itself, unreadable to a client role, exactly as 20260708060000
-- leaves it. The readmatview mutation points the view at this on purpose.
create table public.inventory_on_hand_current_mv (
  company_entity_id uuid, product_title text, variant_sku text,
  total_available_quantity numeric, snapshot_at timestamptz);

grant select on all tables in schema public to authenticated;
revoke all on public.inventory_on_hand_current_mv from authenticated, anon;
`);

// RLS, so "security_invoker" means something here. These are the policies the
// real tables carry: read what belongs to the active company.
for (const t of ['launch_calendar', 'launch_product_readiness', 'launch_channel_items',
  'po_headers', 'po_status_options', 'factories', 'payment_requests',
  'inventory_on_hand_current_v']) {
  await db.exec(`
    alter table public.${t} enable row level security;
    create policy ${t}_sel on public.${t} for select to authenticated
      using (company_entity_id = public.active_company_id());`);
}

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

insert into public.launch_channel_items (company_entity_id, launch_id, channel, item_title, scheduled_date, status, assigned_to, created_by) values
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'email', 'Teaser One', current_date - 1, 'planned', null, '${UA}'),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'organic', 'Launch Post', current_date + 3, 'planned', '${UB}', '${UB}'),
  ('${A}', 'eeeeeeee-0000-4000-8000-000000000001', 'email', 'Old Post', current_date - 2, 'done', null, '${UA}'),
  ('${B}', 'eeeeeeee-0000-4000-8000-000000000009', 'email', 'Other Teaser', current_date, 'planned', null, '${UB}');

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

// ---------------------------------------------------------------------------
const MIGRATION = new URL('../../supabase/migrations/20261211090000_silo_board_blocks.sql',
  import.meta.url);
const MIGRATION2 = new URL('../../supabase/migrations/20261211120000_silo_board_business_date.sql',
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
  if (MUT === 'noplural') {
    swap("when awaiting_receipt = 1 then ' · one is waiting on a receipt being recorded'",
      "when false then ''");
  }
  return sql;
}

// One string, so a mutation that targets text appearing in both files changes
// both. Where only one file carries the pattern, mutate() asserts it found it.
const migrationSql = mutate(
  `${await readFile(MIGRATION, 'utf8')}\n${await readFile(MIGRATION2, 'utf8')}`);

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

test('D  the thirteen shipped blocks satisfy their own rule', async () => {
  await db.exec('reset role;');
  const all = await rows('select * from public.silo_board_blocks order by suite, slot');
  assert.equal(all.length, 13, 'thirteen blocks ship');
  const suites = new Set(['owner', 'marketing', 'finance', 'purchasing']);
  const kinds = new Set(['lead', 'queue', 'numbers', 'bars', 'quiet']);
  for (const b of all) {
    assert.ok(suites.has(b.suite), `${b.block_key} has an unknown suite`);
    assert.ok(kinds.has(b.kind), `${b.block_key} has an unknown kind`);
    assert.equal(b.company_entity_id, null, `${b.block_key} must ship to every workspace`);
    assert.ok(b.active, `${b.block_key} must ship active`);
    assert.ok(b.query.includes('{{company}}'), `${b.block_key} does not scope itself`);
    assert.equal(b.query.includes(';'), false, `${b.block_key} carries a semicolon`);
    assert.match(b.query, /^\s*(select|with)\s/i, `${b.block_key} is not a SELECT`);
    // No block may name a company, an entity key or a uuid of its own: a
    // workspace-specific block is a ROW with a company_entity_id.
    assert.doesNotMatch(b.query, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
      `${b.block_key} hard-codes a uuid`);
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
  assert.ok(Object.keys(contracts).length === 5, 'five kinds are declared in v2/today-board.js');

  await as(UA, A);
  const all = await rows('select * from public.silo_board_blocks order by suite, slot');
  const seen = {};
  for (const b of all) {
    const sql = b.query.split('{{company}}').join(`'${A}'::uuid`);
    let out;
    try {
      out = await rows(sql);
    } catch (err) {
      assert.fail(`${b.block_key} did not run: ${err.message}`);
    }
    assert.ok(out.length >= 1, `${b.block_key} returned nothing against the fixture`);
    assert.ok(out.length < 1000, `${b.block_key} has lost its limit`);
    for (const col of contracts[b.kind]) {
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
  const windows = (await rows(`select block_key, query from public.silo_board_blocks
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
  for (const b of windows) {
    // Written two ways -- as a scalar subquery, and as a one-row CTE joined in
    // where a block needs the date more than twice -- so both are normalised
    // before the window itself is compared.
    const text = b.query.split('(select public.silo_business_today())').join('TODAY')
      .split('t.d').join('TODAY');
    const found = [...text.matchAll(/launch_date between TODAY - (\d+) and TODAY \+ (\d+)/g)]
      .map((m) => m[1] + '..' + m[2]);
    assert.ok(found.length >= 1, `${b.block_key} no longer states its window`);
    for (const w of found) {
      assert.equal(w, '14..45', `${b.block_key} measures ${w} while the others measure 14..45`);
    }
  }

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

  const blocks = await rows('select block_key from public.silo_board_blocks');
  assert.equal(blocks.length, 13, 'a block with no company ships to every workspace');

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
  assert.equal((await rows('select 1 from public.silo_board_blocks')).length, 13,
    'the blocks themselves are not company data; their ROWS are');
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
  const statements = [...splitSqlStatements(text), ...splitSqlStatements(dateText)];
  assert.ok(statements.length >= 3, 'the fragments have to contain all three checks');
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
  const suites = (page.split('var SUITES = [')[1].split('];')[0].match(/key: '(\w+)'/g) || [])
    .map((s) => s.replace(/key: '|'/g, ''));
  assert.deepEqual(suites.slice().sort(), ['finance', 'marketing', 'owner', 'purchasing'],
    'the page draws exactly the suites the CHECK allows');

  await as(UA, A);
  const kinds = (await rows('select distinct kind from public.silo_board_blocks')).map((r) => r.kind);
  for (const kind of kinds) {
    assert.ok(page.includes(`block.kind === '${kind}'`),
      `v2/today-board.js cannot draw a '${kind}' block, so it would be skipped silently`);
  }

  // The href guard: a block's open_href arrives from a table row, so the page
  // checks it rather than trusting it.
  const guard = page.match(/var HREF_OK = (\/.*\/);/);
  assert.ok(guard, 'the page must keep its open_href guard');
  const re = new RegExp(guard[1].slice(1, -1));
  assert.equal(re.test('/v2/request_manager.html'), true);
  assert.equal(re.test('/v2/po-builder.html?po_id=1'), true);
  assert.equal(re.test('javascript:alert(1)'), false);
  assert.equal(re.test('https://example.com/v2/x.html'), false);
  assert.equal(re.test('/v2/../pages/login.html'), false);
});

// ---------------------------------------------------------------------------
const blockQuery = async (key) => (await one(
  `select query from public.silo_board_blocks where block_key = $1`, [key])).query
  .split('{{company}}').join(`'${A}'::uuid`);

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

test.after(async () => { await db.close(); });
