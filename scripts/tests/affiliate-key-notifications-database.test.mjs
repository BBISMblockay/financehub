// scripts/tests/affiliate-key-notifications-database.test.mjs
//
// 20261204190000_affiliate_key_notifications.sql on real PostgreSQL (PGlite),
// on top of the real bell (20261201230000 + 20261202003000), applied TWICE
// the way apply_all_post_merge.sql re-runs a migration. The affiliate tables
// are stubs carrying the live columns the triggers read (checked against
// production's information_schema 2026-12-04).
//
// What this proves:
//   A  a bell goes to the people who manage THAT program -- an all-programs
//      grant and a grant naming it -- and not to a manager of another program
//   B  a program nobody was given falls back to the workspace owners
//   C  joining bells once: accepting the terms does; a resume, a manager's own
//      add and an import do not
//   D  an order held as the rep's own bells once, whatever matched it
//   E  the Friday run bells when it finishes with something to say, and is
//      silent on an empty week
//   F  a refused / returned / unclaimed payment bells; sent and paid do not
//   G  each manager sees only their own row; company B sees nothing
//   H  fail-soft: a broken bell path never blocks the business write
//   I  the rep email claim hands each changed rep over once, says what they
//      were last told, and a rep paused before the migration is not a backlog
//   J  nothing here is executable by anon or authenticated; the claim is
//      service_role's
//   K  the verify check reads ok
//
// Mutations (CI runs each and requires the suite to FAIL):
//   AFFILIATE_BELL_MUTATION=anyprogram   a program-scoped manager hears about every program
//   AFFILIATE_BELL_MUTATION=noowners     an unmanaged program tells nobody
//   AFFILIATE_BELL_MUTATION=ownersalways owners are belled even when a manager exists
//   AFFILIATE_BELL_MUTATION=resumejoin   a resume counts as joining
//   AFFILIATE_BELL_MUTATION=importjoin   an imported rep counts as joining
//   AFFILIATE_BELL_MUTATION=anybasis     every credited order bells as "own order"
//   AFFILIATE_BELL_MUTATION=emptyweek    an empty Friday run bells
//   AFFILIATE_BELL_MUTATION=sentbell     an ordinary sent payment bells
//   AFFILIATE_BELL_MUTATION=hardfail     a trigger stops swallowing its errors
//   AFFILIATE_BELL_MUTATION=backlog      reps already paused are emailed on deploy day
//   AFFILIATE_BELL_MUTATION=noclaim      the claim does not mark the rep told
//   AFFILIATE_BELL_MUTATION=grantexec    the claim keeps the default client grant

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.AFFILIATE_BELL_MUTATION || '';
const MUTS = ['anyprogram', 'noowners', 'ownersalways', 'resumejoin', 'importjoin', 'anybasis', 'emptyweek', 'sentbell', 'hardfail', 'backlog', 'noclaim', 'grantexec'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);
const db = new PGlite();

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U = {
  owner: 'aaaaaaaa-0000-4000-8000-000000000001',   // owner_admin of A
  all: 'aaaaaaaa-0000-4000-8000-000000000002',     // manages every program of A
  p1: 'aaaaaaaa-0000-4000-8000-000000000003',      // manages P1 only
  p2: 'aaaaaaaa-0000-4000-8000-000000000004',      // manages P2 only
  gone: 'aaaaaaaa-0000-4000-8000-000000000005',    // manages P1, deactivated
  ownerB: 'aaaaaaaa-0000-4000-8000-000000000006',  // owner_admin of B
};
const P1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const P2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const P3 = 'bbbbbbbb-0000-4000-8000-000000000003'; // nobody was given this one
const PB = 'bbbbbbbb-0000-4000-8000-000000000004';

const asSuper = async () => { await db.exec('reset role;'); };
const as = async (uid, company = A) => {
  await db.exec('reset role;');
  await db.query(`select set_config('test.uid', $1, false), set_config('test.company', $2, false)`, [uid || '', company || '']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
// Who holds a bell of this kind for this source row.
const bellFor = async (kind, id) => (await rows(
  `select target_user_id as u from silo_notifications where kind = $1 and source_id = $2 order by 1`, [kind, id])).map((r) => r.u);
const titles = async (kind, id) => [...new Set((await rows(
  `select title from silo_notifications where kind = $1 and source_id = $2`, [kind, id])).map((r) => r.title))];

await db.exec(`
create role anon;
create role authenticated;
create role service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_exec_or_owner() returns boolean language sql stable as $$ select false $$;
create function public.is_admin_user() returns boolean language sql stable as $$ select true $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create function public.refresh_chat_schema_catalog() returns void language plpgsql as $$ begin return; end $$;

create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.profiles (id uuid primary key, department text, email text, name text, is_active boolean default true);
insert into public.profiles (id, is_active) values
  ('${U.owner}', true), ('${U.all}', true), ('${U.p1}', true), ('${U.p2}', true), ('${U.gone}', false), ('${U.ownerB}', true);
create table public.entity_memberships (id uuid primary key default gen_random_uuid(), entity_id uuid, user_id uuid, role text);
insert into public.entity_memberships (entity_id, user_id, role) values
  ('${A}', '${U.owner}', 'owner_admin'), ('${A}', '${U.all}', 'admin'), ('${A}', '${U.p1}', 'member'),
  ('${A}', '${U.p2}', 'member'), ('${B}', '${U.ownerB}', 'owner_admin');

-- The four tables the real bell hangs its own triggers on.
create table public.payment_requests (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  vendor_name text, vendor_name_manual text, amount_due numeric, workflow_status text default 'new', assigned_to uuid,
  created_by uuid, imported_at timestamptz, legacy_request_id text, updated_at timestamptz default now());
create table public.launch_tasks (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  task_title text, status text default 'open', due_date date, assigned_to_user_id uuid, updated_at timestamptz default now());
create table public.comp_adjustment_requests (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  status text default 'draft', created_by uuid, updated_at timestamptz default now());
create table public.on_deck_proposals (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  kind text, title text, status text default 'preparing', version integer not null default 1);

-- Affiliate Studio: the live columns these triggers read, and no more.
create table public.affiliate_programs (id uuid primary key, company_entity_id uuid not null, name text);
insert into public.affiliate_programs values ('${P1}', '${A}', 'Starters'), ('${P2}', '${A}', 'Creators'),
  ('${P3}', '${A}', 'Unmanaged'), ('${PB}', '${B}', 'Other brand');
create table public.affiliate_program_managers (company_entity_id uuid not null, user_id uuid not null, program_id uuid);
insert into public.affiliate_program_managers values ('${A}', '${U.all}', null), ('${A}', '${U.p1}', '${P1}'),
  ('${A}', '${U.p2}', '${P2}'), ('${A}', '${U.gone}', '${P1}');
create table public.affiliates (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, program_id uuid not null,
  display_name text, contact_email text, status text not null default 'invited', terms_accepted_at timestamptz, imported_at timestamptz,
  pause_on date, resume_on date);
create table public.affiliate_codes (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  affiliate_id uuid, status text not null default 'active');
create table public.affiliate_attributions (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  program_id uuid, affiliate_id uuid, order_id text not null, order_number text, basis text);
create table public.affiliate_autopay_runs (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  program_id uuid not null, finished_at timestamptz, approved integer default 0, over_ceiling integer default 0,
  errored integer default 0, approved_cents bigint default 0, currency text);
create table public.affiliate_payouts (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  program_id uuid, affiliate_id uuid);
create table public.affiliate_payout_sends (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  payout_id uuid, amount_cents bigint, currency text, state text not null default 'unknown');
create table public.affiliate_notifications (id uuid primary key default gen_random_uuid(), kind text not null,
  constraint affiliate_notifications_kind_check check (kind in ('signup_confirmation', 'portal_link', 'codes_and_links',
    'payout_status', 'link_renewal', 'signup_invite', 'seed_code', 'earnings')));

-- Reps who were ALREADY paused or ended when the migration lands.
insert into public.affiliates (id, company_entity_id, program_id, display_name, status, terms_accepted_at) values
  ('cccccccc-0000-4000-8000-000000000001', '${A}', '${P1}', 'Old Paused', 'paused', now()),
  ('cccccccc-0000-4000-8000-000000000002', '${A}', '${P1}', 'Old Ended', 'terminated', now()),
  ('cccccccc-0000-4000-8000-000000000003', '${A}', '${P1}', 'Old Active', 'active', now());
insert into public.affiliate_codes (company_entity_id, affiliate_id, status) values
  ('${A}', 'cccccccc-0000-4000-8000-000000000001', 'active'), ('${A}', 'cccccccc-0000-4000-8000-000000000002', 'retired'),
  ('${A}', 'cccccccc-0000-4000-8000-000000000003', 'active');
`);

const read = (f) => readFile(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8');
const bell = await read('20261201230000_notification_bell.sql');
const bellGrants = await read('20261202003000_notification_bell_trigger_grants.sql');
let sql = await read('20261204190000_affiliate_key_notifications.sql');

function mutate(from, to) {
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern not found`);
  sql = sql.split(from).join(to);
}
switch (MUT) {
  case 'anyprogram': mutate('       and (g.program_id is null or g.program_id = p_program)\n', ''); break;
  case 'noowners': mutate("     and em.role::text = 'owner_admin'\n", "     and em.role::text = 'owner_admin' and false\n"); break;
  case 'ownersalways': mutate('     and not exists (select 1 from mgr)\n', ''); break;
  case 'resumejoin': mutate("    elsif old.terms_accepted_at is not null and old.status not in ('invited', 'pending_terms') then", '    elsif false then'); break;
  case 'importjoin': mutate('      if new.imported_at is not null then', '      if false then'); break;
  case 'anybasis': mutate("    if new.basis is distinct from 'affiliate_own_order' or new.affiliate_id is null then", '    if new.affiliate_id is null then'); break;
  case 'emptyweek': mutate('    if coalesce(new.approved, 0) + coalesce(new.over_ceiling, 0) + coalesce(new.errored, 0) = 0 then', '    if false then'); break;
  case 'sentbell': mutate("    if new.state not in ('refused', 'returned', 'unclaimed') then", "    if new.state not in ('refused', 'returned', 'unclaimed', 'sent') then"); break;
  case 'hardfail': mutate("  exception when others then\n    null;   -- a bell must never block somebody joining\n", "  exception when division_by_zero then\n    null;\n"); break;
  case 'backlog': mutate("    update public.affiliates\n       set status_notice_state = status\n     where status in ('paused', 'terminated');\n", ''); break;
  case 'noclaim': mutate('     set status_notice_state = a.status\n    from due', '     set status_notice_state = a.status_notice_state\n    from due'); break;
  case 'grantexec': mutate('revoke all on function public.affiliate_claim_status_notices(integer) from public, anon, authenticated;', ''); break;
  default: break;
}

await db.exec(bell); await db.exec(bell);
await db.exec(bellGrants); await db.exec(bellGrants);
await db.exec(sql);
await db.exec(sql);   // apply_all_post_merge re-runs it

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) {
    if (MUT) { console.log(`mutation ${MUT} caught by: ${name}`); process.exit(1); }
    console.error(`FAILED: ${name}\n`, e); process.exit(1);
  }
}
const newRep = async (program, name, over = {}) => (await one(
  `insert into affiliates (company_entity_id, program_id, display_name, status, terms_accepted_at, imported_at)
   values ($1,$2,$3,$4,$5,$6) returning id`,
  [over.company || A, program, name, over.status || 'pending_terms', over.terms || null, over.imported || null])).id;
const join = (id) => db.query(`update affiliates set status = 'active', terms_accepted_at = now() where id = $1`, [id]);

await check('A a rep joining P1 bells the all-programs manager and the P1 manager, nobody else', async () => {
  await asSuper();
  const id = await newRep(P1, 'Pat Rep');
  assert.deepEqual(await bellFor('affiliate.joined', id), [], 'an invited rep is not news yet');
  await join(id);
  assert.deepEqual(await bellFor('affiliate.joined', id), [U.all, U.p1].sort(),
    'not the P2 manager, not the owner (the program has managers), not the deactivated manager');
  assert.deepEqual(await titles('affiliate.joined', id), ['Pat Rep joined Starters']);
  const r = await one(`select url, severity, department from silo_notifications where kind = 'affiliate.joined' and source_id = $1 limit 1`, [id]);
  assert.equal(r.url, `/v2/affiliates/index.html?program=${P1}`);
  assert.equal(r.department, null, 'a personal bell, not a department queue');
});

await check('B a program nobody was given tells the workspace owners', async () => {
  await asSuper();
  await db.query(`delete from affiliate_program_managers where user_id = $1`, [U.all]);
  const id = await newRep(P3, 'Sam Rep');
  await join(id);
  assert.deepEqual(await bellFor('affiliate.joined', id), [U.owner]);
  await db.query(`insert into affiliate_program_managers values ($1,$2,null)`, [A, U.all]);
});

await check('C joining bells once: a resume, a manager add and an import do not', async () => {
  await asSuper();
  const id = await newRep(P1, 'Kim Rep');
  await join(id);
  const before = (await bellFor('affiliate.joined', id)).length;
  await db.query(`update affiliates set status = 'paused' where id = $1`, [id]);
  await db.query(`update affiliates set status = 'active' where id = $1`, [id]);
  assert.equal((await bellFor('affiliate.joined', id)).length, before, 'pause and resume is not a second joining');
  // A rep who joined before this migration has no bell on file to collapse
  // onto: a resume must not announce them as new.
  await db.query(`update affiliates set status = 'paused' where id = 'cccccccc-0000-4000-8000-000000000003'`);
  await db.query(`update affiliates set status = 'active' where id = 'cccccccc-0000-4000-8000-000000000003'`);
  assert.deepEqual(await bellFor('affiliate.joined', 'cccccccc-0000-4000-8000-000000000003'), [], 'an old rep resuming is not new');
  const added = await newRep(P1, 'Added By Hand', { status: 'active' });
  assert.deepEqual(await bellFor('affiliate.joined', added), [], 'no terms accepted: the manager added them');
  const imported = await newRep(P1, 'Imported', { status: 'active', terms: new Date().toISOString(), imported: new Date().toISOString() });
  assert.deepEqual(await bellFor('affiliate.joined', imported), [], 'an import is the manager\'s own act');
  const direct = await newRep(P2, 'Signed Up', { status: 'active', terms: new Date().toISOString() });
  assert.deepEqual(await bellFor('affiliate.joined', direct), [U.all, U.p2].sort(), 'a signup inserted already active does bell');
});

await check('D an order held as the rep\'s own bells its managers once; other credit does not', async () => {
  await asSuper();
  const rep = await newRep(P2, 'Lee Rep', { status: 'active' });
  const other = (await one(`insert into affiliate_attributions (company_entity_id, program_id, affiliate_id, order_id, order_number, basis)
                            values ($1,$2,$3,'9001','#9001','affiliate_code') returning id`, [A, P2, rep])).id;
  assert.deepEqual(await bellFor('affiliate.own_order', other), [], 'an ordinary credited order is not a bell');
  const own = (await one(`insert into affiliate_attributions (company_entity_id, program_id, affiliate_id, order_id, order_number, basis)
                          values ($1,$2,$3,'9002','#9002','affiliate_own_order') returning id`, [A, P2, rep])).id;
  assert.deepEqual(await bellFor('affiliate.own_order', own), [U.all, U.p2].sort());
  assert.deepEqual(await titles('affiliate.own_order', own), ['Held for you to review: order #9002 is Lee Rep\'s own order, so it earned nothing']);
  // The nightly resolve re-states the row: still one bell each.
  await db.query(`update affiliate_attributions set basis = 'affiliate_own_order' where id = $1`, [own]);
  assert.equal((await bellFor('affiliate.own_order', own)).length, 2);
  // An order that BECOMES the rep's own on a later resolve.
  await db.query(`update affiliate_attributions set basis = 'affiliate_own_order' where id = $1`, [other]);
  assert.deepEqual(await bellFor('affiliate.own_order', other), [U.all, U.p2].sort());
});

await check('E the Friday run bells when it finishes with something to say, and is silent on an empty week', async () => {
  await asSuper();
  const run = async (v) => {
    const id = (await one(`insert into affiliate_autopay_runs (company_entity_id, program_id, currency) values ($1,$2,'USD') returning id`, [A, P1])).id;
    assert.deepEqual(await bellFor('affiliate.autopay', id), [], 'a run still going says nothing');
    await db.query(`update affiliate_autopay_runs set finished_at = now(), approved = $2, over_ceiling = $3, errored = $4, approved_cents = $5 where id = $1`,
      [id, v.approved || 0, v.over || 0, v.errored || 0, v.cents || 0]);
    return id;
  };
  const empty = await run({});
  assert.deepEqual(await bellFor('affiliate.autopay', empty), [], 'nobody was owed anything: silence');
  const paid = await run({ approved: 2, cents: 123456 });
  assert.deepEqual(await bellFor('affiliate.autopay', paid), [U.all, U.p1].sort());
  assert.deepEqual(await titles('affiliate.autopay', paid), ['Friday auto-pay for Starters: 2 payouts approved ($1,234.56) and being sent']);
  const mixed = await run({ approved: 1, cents: 500, over: 1, errored: 2 });
  assert.deepEqual(await titles('affiliate.autopay', mixed),
    ['Friday auto-pay for Starters: 1 payout approved ($5.00) and being sent, 1 over the limit, waiting for you, 2 could not be built']);
  assert.equal((await one(`select severity from silo_notifications where source_id = $1 limit 1`, [mixed])).severity, 'warn');
});

await check('F a refused, returned or unclaimed payment bells; sent and paid do not', async () => {
  await asSuper();
  const rep = await newRep(P1, 'Jo Rep', { status: 'active' });
  await db.query(`update affiliates set contact_email = 'jo@private.invalid' where id = $1`, [rep]);
  const po = (await one(`insert into affiliate_payouts (company_entity_id, program_id, affiliate_id) values ($1,$2,$3) returning id`, [A, P1, rep])).id;
  const send = (await one(`insert into affiliate_payout_sends (company_entity_id, payout_id, amount_cents, currency, state)
                           values ($1,$2,3575,'USD','unknown') returning id`, [A, po])).id;
  for (const s of ['sent', 'paid']) {
    await db.query(`update affiliate_payout_sends set state = $2 where id = $1`, [send, s]);
    assert.deepEqual(await bellFor('affiliate.payout', send), [], `${s} is the ordinary path`);
  }
  await db.query(`update affiliate_payout_sends set state = 'returned' where id = $1`, [send]);
  assert.deepEqual(await bellFor('affiliate.payout', send), [U.all, U.p1].sort());
  const t = await titles('affiliate.payout', send);
  assert.deepEqual(t, ['Payout of $35.75 to Jo Rep came back from PayPal. It is not paid']);
  assert.ok(!t[0].includes('@'), 'the address is never in a bell');
  assert.equal((await one(`select severity from silo_notifications where source_id = $1 limit 1`, [send])).severity, 'alert');
  const refused = (await one(`insert into affiliate_payout_sends (company_entity_id, payout_id, amount_cents, currency, state)
                              values ($1,$2,1000,'EUR','refused') returning id`, [A, po])).id;
  assert.deepEqual(await titles('affiliate.payout', refused), ['Payout of 10.00 EUR to Jo Rep was refused by PayPal. Nothing was sent']);
});

await check('G each manager reads only their own bells; another company reads none', async () => {
  await as(U.p2, A);
  const mine = await rows(`select kind, target_user_id from silo_notifications`);
  assert.ok(mine.length > 0 && mine.every((r) => r.target_user_id === U.p2), 'only rows addressed to them');
  const about = await rows(`select title from silo_notifications where title like '%Starters%'`);
  assert.equal(about.length, 0, 'the P2 manager hears nothing about P1');
  await as(U.ownerB, B);
  assert.equal((await rows(`select 1 from silo_notifications`)).length, 0);
  await asSuper();
});

await check('H a broken bell path never blocks the write it describes', async () => {
  await asSuper();
  await db.exec(`alter table public.silo_notifications rename to silo_notifications_gone;`);
  try {
    const id = await newRep(P1, 'Still Joins');
    await join(id);
    assert.equal((await one(`select status from affiliates where id = $1`, [id])).status, 'active');
    await db.query(`insert into affiliate_attributions (company_entity_id, program_id, affiliate_id, order_id, basis) values ($1,$2,$3,'9100','affiliate_own_order')`, [A, P1, id]);
    await db.query(`insert into affiliate_payout_sends (company_entity_id, payout_id, amount_cents, currency, state) values ($1, gen_random_uuid(), 1, 'USD', 'refused')`, [A]);
    const run = (await one(`insert into affiliate_autopay_runs (company_entity_id, program_id) values ($1,$2) returning id`, [A, P1])).id;
    await db.query(`update affiliate_autopay_runs set finished_at = now(), approved = 1 where id = $1`, [run]);
  } finally {
    await db.exec(`alter table public.silo_notifications_gone rename to silo_notifications;`);
  }
});

await check('I the rep email claim: each changed rep once, with what they were last told; no backlog on deploy day', async () => {
  await asSuper();
  await db.exec('set role service_role;');
  const claim = async () => rows(`select * from public.affiliate_claim_status_notices(200)`);
  const first = await claim();
  await asSuper();
  assert.deepEqual(first, [], 'reps paused or ended before the migration were taken as told; active reps have nothing to hear');
  assert.equal((await one(`select status_notice_state as s from affiliates where id = 'cccccccc-0000-4000-8000-000000000001'`)).s, 'paused');

  const rep = await newRep(P1, 'Ann Rep', { status: 'active', terms: new Date().toISOString() });
  await db.query(`insert into affiliate_codes (company_entity_id, affiliate_id, status) values ($1,$2,'active')`, [A, rep]);
  const bare = await newRep(P1, 'No Code', { status: 'active' });
  await db.query(`update affiliates set status = 'paused' where id in ($1,$2)`, [rep, bare]);
  await db.exec('set role service_role;');
  let got = await claim();
  assert.deepEqual(got.map((r) => [r.affiliate_id, r.was, r.now_state, r.has_code]).sort(),
    [[rep, null, 'paused', true], [bare, null, 'paused', false]].sort());
  assert.equal(got.find((r) => r.affiliate_id === rep).program_id, P1);
  assert.deepEqual(await claim(), [], 'claimed once: a second run sends nothing');
  await asSuper();
  await db.query(`update affiliates set status = 'active' where id = $1`, [rep]);
  await db.query(`update affiliates set status = 'active' where id = 'cccccccc-0000-4000-8000-000000000001'`);
  await db.exec('set role service_role;');
  got = await claim();
  assert.deepEqual(got.filter((r) => r.has_code).map((r) => [r.affiliate_id, r.was, r.now_state]).sort(),
    [[rep, 'paused', 'active'], ['cccccccc-0000-4000-8000-000000000001', 'paused', 'active']].sort(),
    'coming back is told to someone who had been told they were paused -- including one paused before the migration');
  await asSuper();
  await db.query(`update affiliates set status = 'terminated' where id = $1`, [rep]);
  await db.exec('set role service_role;');
  got = await claim();
  assert.deepEqual(got.map((r) => [r.affiliate_id, r.was, r.now_state]), [[rep, 'active', 'terminated']]);
  await asSuper();
  // The kind the email is logged under is allowed, and the older ones still are.
  await db.query(`insert into affiliate_notifications (kind) values ('code_status'), ('earnings')`);
  await assert.rejects(db.query(`insert into affiliate_notifications (kind) values ('nonsense')`));
});

await check('J nothing here is callable by a browser; the claim is the service role\'s', async () => {
  await asSuper();
  const fns = ['affiliate_bell_users(uuid, uuid)', 'affiliate_bell(uuid, uuid, text, text, text, uuid, text, text)',
    'affiliate_bell_money(bigint, text)', 'tg_bell_affiliate_joined()', 'tg_bell_affiliate_own_order()',
    'tg_bell_affiliate_autopay()', 'tg_bell_affiliate_payout_send()', 'affiliate_claim_status_notices(integer)'];
  for (const f of fns) {
    for (const role of ['anon', 'authenticated']) {
      const r = await one(`select has_function_privilege($1, $2, 'execute') as ok`, [role, `public.${f}`]);
      assert.equal(r.ok, false, `${role} cannot execute ${f}`);
    }
  }
  assert.equal((await one(`select has_function_privilege('service_role', 'public.affiliate_claim_status_notices(integer)', 'execute') as ok`)).ok, true);
});

await check('K verify_v2_schema.sql reads ok for the key notifications', async () => {
  await asSuper();
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const start = verify.indexOf(`select 'Affiliate key notifications' as check_name`);
  assert.ok(start > 0, 'the check exists');
  const end = verify.indexOf(';', verify.indexOf('end as status', start));
  const row = await one(verify.slice(start, end));
  assert.equal(row.status, 'ok', row.status);
});

console.log(`affiliate-key-notifications-database: ${passed} checks passed${MUT ? ` (mutation ${MUT} -- this should not happen)` : ''}`);
if (MUT) process.exit(0);
