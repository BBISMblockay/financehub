// scripts/tests/affiliate-autopay-database.test.mjs
//
// 20261203080000 on real PostgreSQL (PGlite), applied TWICE the way
// apply_all_post_merge.sql re-runs it. The money tables, their CHECK
// constraints and the two live function bodies are the real ones.
//
// Running the real SQL is the point. The first version of this migration
// approved payouts with approved_by = null and approved_at = now(), which
// affiliate_payouts_approval -- `(approved_at is null) = (approved_by is
// null)`, live since 20261110085000 -- refuses outright. Every Friday run
// would have thrown, for every affiliate. No amount of mocking finds that.
//
// What this proves:
//   A  the Friday run approves at or under the ceiling, leaves a draft above
//      it, and records nobody as the approver
//   B  it claims a Friday once: a second call is a no-op, not a second payout
//   C  it pays the Friday just gone for three days and then stops, so a
//      missed run catches up and switching the mode on mid-week does not
//   D  paused affiliates are paid what they already earned; terminated,
//      invited and pending_terms are not
//   E  the refund hold and the program minimum still decide payability, and
//      each outcome is distinguishable on the run row
//   F  a repeated manual adjustment is refused inside 7 days; a different
//      memo, a different amount and an accrual are not
//   F2 the check is serialized per affiliate for the length of the insert,
//      so two concurrent inserts cannot both pass it, and an accrual takes
//      no lock at all
//   G  the _for work functions are service-role only, and the public
//      wrappers keep their own gates
//   H  the production verify_v2_schema.sql predicates for all of this read
//      clean -- run verbatim, so a predicate that cannot be true is caught
//      here rather than by turning the nightly drift check red
//
// Mutations (CI runs each and requires the suite to FAIL):
//   AUTOPAY_DB_MUTATION=nocheck      the approval check is left as it was
//   AUTOPAY_DB_MUTATION=noclaim      the Friday is not claimed
//   AUTOPAY_DB_MUTATION=nobound      the three-day catch-up bound is removed
//   AUTOPAY_DB_MUTATION=activeonly   paused affiliates are left unpaid
//   AUTOPAY_DB_MUTATION=noceiling    the ceiling is ignored and all approved
//   AUTOPAY_DB_MUTATION=nolock       the duplicate check is no longer serialized
//   AUTOPAY_DB_MUTATION=nodup        the duplicate-adjustment guard is dropped
//   AUTOPAY_DB_MUTATION=opengate     the work functions are granted to clients

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.AUTOPAY_DB_MUTATION || '';
const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';
const PROG = 'aaaaaaaa-0000-4000-8000-000000000001';
const PROG_B = 'bbbbbbbb-0000-4000-8000-000000000001';
const UID = '99999999-9999-4999-8999-999999999999';

// The money tables, copied from 20261110084000 / 20261110085000 with their
// CHECK constraints intact -- those constraints are the subject here -- plus
// affiliate_payouts' two later changes (paypal_payouts as a method,
// 20261113040000/50000).
await db.exec(`
create role anon; create role authenticated; create role service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.can_manage_affiliate_programs() returns boolean language sql as $$ select coalesce(current_setting('test.manage', true), 'yes') = 'yes' $$;
create function public.can_approve_affiliate_commissions() returns boolean language sql as $$ select coalesce(current_setting('test.money', true), 'yes') = 'yes' $$;
create function public.silo_company_timezone(p uuid) returns text language sql as $$ select 'America/Los_Angeles' $$;
create function public.affiliate_lock_program_money(p uuid) returns void language sql as $$ select null::void $$;
-- The real sweep is a no-op here: these tables are created with the column.
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select null::void $$;
create function public.refresh_chat_schema_catalog() returns void language sql as $$ select null::void $$;

create table public.entities (id uuid primary key);
create table public.profiles (id uuid primary key);
insert into public.entities (id) values ('${CO}'), ('${CO_B}');
insert into public.profiles (id) values ('${UID}');

create table public.affiliate_programs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  name text not null,
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  refund_hold_days integer not null default 30 check (refund_hold_days between 0 and 365),
  payout_minimum_cents integer not null default 0 check (payout_minimum_cents >= 0),
  payout_method text not null default 'manual'
    check (payout_method in ('manual','stripe_connect_express','paypal_payouts')),
  status text not null default 'active',
  changed_by uuid references public.profiles(id)
);
create table public.affiliates (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  display_name text not null,
  status text not null default 'invited'
    check (status in ('invited','pending_terms','active','paused','terminated'))
);
create table public.affiliate_commission_periods (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  period_start date not null, period_end date not null,
  status text not null default 'open' check (status in ('open','under_review','approved','paid','void'))
);
create table public.affiliate_commission_ledger (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  affiliate_id uuid not null references public.affiliates(id) on delete restrict,
  period_id uuid references public.affiliate_commission_periods(id) on delete set null,
  kind text not null check (kind in ('accrual','refund_adjustment','manual_adjustment')),
  amount_cents bigint not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  order_id text, order_day date,
  source text not null default 'resolver' check (source in ('resolver','manual')),
  memo text,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id),
  constraint affiliate_commission_ledger_manual_has_memo check (
    kind <> 'manual_adjustment' or btrim(coalesce(memo,'')) <> ''),
  constraint affiliate_commission_ledger_nonzero check (amount_cents <> 0)
);
create table public.affiliate_payouts (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  affiliate_id uuid not null references public.affiliates(id) on delete restrict,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount_cents bigint not null check (amount_cents > 0),
  method text not null default 'manual'
    check (method in ('manual','stripe_connect_express','paypal_payouts')),
  status text not null default 'draft'
    check (status in ('draft','approved','exported','marked_paid','void')),
  approved_by uuid references public.profiles(id), approved_at timestamptz,
  marked_paid_by uuid references public.profiles(id), marked_paid_at timestamptz,
  external_reference text, paid_evidence text, void_reason text, note text,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id),
  constraint affiliate_payouts_approval check ((approved_at is null) = (approved_by is null)),
  constraint affiliate_payouts_states_in_order check (
    status not in ('approved','exported','marked_paid') or approved_at is not null),
  constraint affiliate_payouts_void_has_reason check (
    status <> 'void' or btrim(coalesce(void_reason,'')) <> '')
);
create table public.affiliate_payout_items (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  payout_id uuid not null references public.affiliate_payouts(id) on delete cascade,
  ledger_entry_id uuid not null references public.affiliate_commission_ledger(id) on delete restrict,
  amount_cents bigint not null,
  created_at timestamptz not null default now()
);
create unique index affiliate_payout_items_entry_once on public.affiliate_payout_items (ledger_entry_id);

insert into public.affiliate_programs (id, company_entity_id, name, refund_hold_days, payout_method)
values ('${PROG}', '${CO}', 'Starting Lineup', 30, 'paypal_payouts'),
       ('${PROG_B}', '${CO_B}', 'Another company', 30, 'paypal_payouts');
`);

let sql = await readFile(new URL('../../supabase/migrations/20261203080000_affiliate_autopay_and_adjustment_guard.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern not found`);
  sql = sql.split(from).join(to);
};
switch (MUT) {
  case '': break;
  case 'nocheck':
    mutate(`  check (approved_by is null or approved_at is not null);`,
      `  check ((approved_at is null) = (approved_by is null));`);
    break;
  case 'noclaim':
    // The day is still recorded, but no longer claimed, so a second call
    // builds a second set of payouts.
    mutate('      values (r_prog.company_entity_id, r_prog.id, v_friday, r_prog.currency)',
      '      values (r_prog.company_entity_id, r_prog.id, v_friday + (random() * 1000)::int, r_prog.currency)');
    break;
  case 'nobound':
    mutate('    if v_today - v_friday > 3 then', '    if false then');
    break;
  case 'activeonly':
    mutate("         and a.status in ('active', 'paused')", "         and a.status = 'active'");
    break;
  case 'noceiling':
    mutate('        if v_amount <= r_prog.auto_pay_ceiling_cents then', '        if true then');
    break;
  case 'classcode':
    mutate("      using errcode = '55002';", "      using errcode = '55000';");
    mutate("        when sqlstate '55002' then", "        when sqlstate '55000' then");
    break;
  case 'nolock':
    // The check is left exactly as it was, minus the serialization: the
    // window between its SELECT and the INSERT is reopened.
    mutate(`  perform pg_advisory_xact_lock(hashtextextended(
    'affiliate_adjustment:' || new.company_entity_id::text || ':' || new.affiliate_id::text, 0));`, '');
    break;
  case 'nodup':
    mutate('create trigger affiliate_ledger_refuse_duplicate_adjustment_trg', 'create trigger unused_affiliate_ledger_refuse_duplicate_adjustment_trg');
    sql = sql.replace(/before insert on public\.affiliate_commission_ledger\n  for each row execute function public\.affiliate_ledger_refuse_duplicate_adjustment\(\);/,
      'before insert on public.affiliate_commission_ledger\n  for each row when (false) execute function public.affiliate_ledger_refuse_duplicate_adjustment();');
    break;
  case 'opengate':
    mutate(`revoke all on function public.affiliate_build_payout_for(uuid, uuid, date, uuid)
  from public, anon, authenticated;`, '');
    break;
  default: throw new Error(`unknown mutation ${MUT}`);
}

// auto-apply-migrations.yml wraps the file in ONE transaction and refuses a
// file that commits itself.
assert.ok(!/^\s*(begin|commit)\s*;/im.test(sql), 'no transaction control of its own');
await db.exec(sql);
// apply_all_post_merge.sql re-runs it. Idempotent or it breaks a rebuild.
await db.exec(sql);

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
}
const q = async (text) => (await db.query(text)).rows;
const refused = async (text) => { try { await db.exec(text); return null; } catch (e) { return e.message || 'refused'; } };
let seq = 0;
const affiliate = async (status = 'active') => {
  seq += 1;
  const id = `cccccccc-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  await db.exec(`insert into public.affiliates (id, company_entity_id, program_id, display_name, status)
    values ('${id}', '${CO}', '${PROG}', 'Rep ${seq}', '${status}')`);
  return id;
};
// An accrual far enough back that the 30-day refund hold has expired.
const earn = async (aff, cents, { day = '2026-09-01', kind = 'accrual' } = {}) => {
  await db.exec(`insert into public.affiliate_commission_ledger
    (company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, order_day, memo)
    values ('${CO}', '${PROG}', '${aff}', '${kind}', ${cents}, 'USD', '${day}',
            ${kind === 'manual_adjustment' ? "'seeded'" : 'null'})`);
};
// Called the way the scheduled function calls it: ONE program per call, so
// only that workspace's money lock is held. A null program still means every
// program, which is what a hand-dispatch does.
const run = (day, program = PROG) => db.query(
  `select public.affiliate_autopay_run('${day}'::date, ${program ? `'${program}'::uuid` : 'null'}) as r`);
const autoOn = (ceiling = 100000) => db.exec(
  `update public.affiliate_programs set payout_mode = 'auto_friday', auto_pay_ceiling_cents = ${ceiling} where id = '${PROG}'`);

await test('A: at or under the ceiling it approves, above it leaves a draft, and nobody is recorded as the approver', async () => {
  await autoOn(50000);                                  // $500 ceiling
  const small = await affiliate(); await earn(small, 12345);
  const big = await affiliate(); await earn(big, 90000);
  await run('2026-12-04');                              // a Friday
  const rows = await q(`select affiliate_id, amount_cents, status, approved_by, approved_at, approved_automatically, method
                          from public.affiliate_payouts order by amount_cents`);
  assert.equal(rows.length, 2);
  const [a, b] = rows;
  assert.deepEqual([Number(a.amount_cents), a.status, a.approved_by, a.approved_automatically],
    [12345, 'approved', null, true], 'under the ceiling');
  // The whole reason this migration touches the constraint.
  assert.ok(a.approved_at, 'an approved payout still carries the time it was approved');
  assert.equal(a.method, 'paypal_payouts', "the program's own method, not a literal");
  assert.deepEqual([Number(b.amount_cents), b.status, b.approved_by, b.approved_automatically],
    [90000, 'draft', null, false], 'above the ceiling: built, left for a person');
  const [log] = await q(`select * from public.affiliate_autopay_runs where ran_for_date = '2026-12-04'`);
  assert.deepEqual([log.considered, log.built, log.approved, log.over_ceiling, Number(log.approved_cents)],
    [2, 2, 1, 1, 12345]);
  assert.ok(log.finished_at, 'the run row is closed');
});

await test('B: the same Friday asked for twice builds nothing the second time', async () => {
  const before = (await q('select count(*)::int n from public.affiliate_payouts'))[0].n;
  const { rows } = await run('2026-12-04');
  const after = (await q('select count(*)::int n from public.affiliate_payouts'))[0].n;
  assert.equal(after, before, 'no second set of payouts');
  assert.equal(rows[0].r.programs.find((p) => p.program_id === PROG).skipped, 'already_ran');
  assert.equal((await q(`select count(*)::int n from public.affiliate_autopay_runs where ran_for_date = '2026-12-04'`))[0].n, 1);
});

await test('C: a missed Friday is caught up for three days, and no longer', async () => {
  // Saturday, Sunday and Monday all mean the Friday just gone -- and that
  // Friday is already claimed above, so each is a no-op rather than a new
  // week's payout.
  for (const day of ['2026-12-05', '2026-12-06', '2026-12-07']) {
    const { rows } = await run(day);
    const mine = rows[0].r.programs.find((p) => p.program_id === PROG);
    assert.equal(mine.ran_for_date, '2026-12-04', day);
    assert.equal(mine.skipped, 'already_ran', day);
  }
  // Tuesday onward: last week is closed. Nothing is claimed and nothing runs,
  // which is also what stops switching the mode on mid-week from paying out.
  for (const day of ['2026-12-08', '2026-12-09', '2026-12-10']) {
    const { rows } = await run(day);
    assert.equal(rows[0].r.programs.find((p) => p.program_id === PROG).skipped, 'not_due', day);
  }
  assert.equal((await q('select count(*)::int n from public.affiliate_autopay_runs'))[0].n, 1);
});

await test('D: paused affiliates are paid what they earned; invited, pending and terminated are not', async () => {
  const paused = await affiliate('paused'); await earn(paused, 2500);
  const gone = await affiliate('terminated'); await earn(gone, 2500);
  const invited = await affiliate('invited'); await earn(invited, 2500);
  const pending = await affiliate('pending_terms'); await earn(pending, 2500);
  await run('2026-12-11');                              // the next Friday
  const paid = await q(`select affiliate_id from public.affiliate_payouts where created_at > now() - interval '1 minute'`);
  const ids = await q(`select affiliate_id from public.affiliate_payouts where affiliate_id in ('${paused}','${gone}','${invited}','${pending}')`);
  assert.deepEqual(ids.map((r) => r.affiliate_id), [paused], 'only the paused one');
  const [log] = await q(`select * from public.affiliate_autopay_runs where ran_for_date = '2026-12-11'`);
  assert.equal(log.considered, 1 + 1 + 1, 'the two from test A are still active, plus the paused one');
  assert.ok(paid.length >= 1);
});

await test('E: the refund hold and the minimum decide payability, and each outcome is countable', async () => {
  await db.exec(`update public.affiliate_programs set payout_minimum_cents = 5000 where id = '${PROG}'`);
  // Earned yesterday: inside a 30-day hold, so not payable yet.
  const fresh = await affiliate(); await earn(fresh, 20000, { day: '2026-12-17' });
  // Over the hold but under the minimum.
  const tiny = await affiliate(); await earn(tiny, 100);
  await run('2026-12-18');
  const [log] = await q(`select * from public.affiliate_autopay_runs where ran_for_date = '2026-12-18'`);
  // Distinguishable, which is the whole reason the errcodes were added:
  // "nothing owed" and "too small to send" are different weeks.
    // At least the one still inside its refund hold. Everyone paid in the
  // earlier weeks is also counted here, which is the point of the column:
  // a Friday where most people are simply square is a normal Friday.
  assert.ok(log.nothing_payable >= 1, `nothing_payable was ${log.nothing_payable}`);
  assert.equal(log.below_minimum, 1, 'the one under the program minimum');
  assert.equal(log.errored, 0, 'neither is an error');
  // 55000 would have caught 55001 too -- PostgreSQL reads a SQLSTATE ending
  // 000 as its whole class -- so the two outcomes would have been one number
  // and a lock failure would have been reported as a quiet week. This is the
  // check that says they are three different things.
  assert.ok(log.below_minimum + log.nothing_payable + log.errored === log.considered - log.built,
    'every affiliate not built is counted under exactly one reason');
  assert.equal((await q(`select count(*)::int n from public.affiliate_payouts where affiliate_id in ('${fresh}','${tiny}')`))[0].n, 0);
  await db.exec(`update public.affiliate_programs set payout_minimum_cents = 0 where id = '${PROG}'`);
});

await test('F: the same manual adjustment twice is refused; a different memo, amount or kind is not', async () => {
  const aff = await affiliate();
  const insert = (amount, memo, kind = 'manual_adjustment') => `insert into public.affiliate_commission_ledger
    (company_entity_id, program_id, affiliate_id, kind, source, amount_cents, currency, memo)
    values ('${CO}', '${PROG}', '${aff}', '${kind}', 'manual', ${amount}, 'USD', '${memo}')`;
  await db.exec(insert(5000, 'Bonus for the launch'));
  const again = await refused(insert(5000, 'Bonus for the launch'));
  assert.ok(again, 'the identical repeat is refused');
  // Case and spacing are not a different adjustment.
  assert.ok(await refused(insert(5000, '  bonus for the LAUNCH ')), 'case and whitespace do not make it new');
  // The escape hatch, and it leaves the reason on the record.
  await db.exec(insert(5000, 'Bonus for the launch (second half, agreed 2026-12-18)'));
  await db.exec(insert(5001, 'Bonus for the launch'));
  // An accrual is delta-computed and cannot repeat itself; the guard leaves
  // it alone, or a legitimate second order of the same value would be lost.
  await earn(aff, 5000, { day: '2026-09-02' });
  await earn(aff, 5000, { day: '2026-09-02' });
  assert.equal((await q(`select count(*)::int n from public.affiliate_commission_ledger where affiliate_id = '${aff}'`))[0].n, 5);
});

await test("F2: the duplicate check holds a lock for the affiliate until the insert commits, and takes none for an accrual", async () => {
  // PGlite is a single backend, so the race itself cannot be RUN here: two
  // sessions do not exist. What is asserted instead is the mechanism that
  // decides it -- that the insert is serialized on the affiliate before the
  // check reads, and stays serialized until it commits. Without the lock,
  // check-then-insert is a read-then-write race and two concurrent tabs both
  // pass it, which is how the same manual amount enters the payout ledger
  // twice.
  const aff = await affiliate();
  const held = async () => (await q(`
    with k as (select hashtextextended('affiliate_adjustment:${CO}:${aff}', 0) as key)
    select count(*)::int n
      from pg_locks l, k
     where l.locktype = 'advisory'
       and (l.classid::bigint::numeric * 4294967296 + l.objid::bigint::numeric)
           = case when k.key < 0 then k.key::numeric + 18446744073709551616 else k.key::numeric end`))[0].n;

  assert.equal(await held(), 0, 'nothing is locked before the insert');
  await db.exec('begin');
  await db.exec(`insert into public.affiliate_commission_ledger
    (company_entity_id, program_id, affiliate_id, kind, source, amount_cents, currency, memo)
    values ('${CO}', '${PROG}', '${aff}', 'manual_adjustment', 'manual', 7700, 'USD', 'Lock check')`);
  assert.equal(await held(), 1, 'the affiliate is locked for the rest of the transaction');
  await db.exec('rollback');
  // A transaction lock needs nobody to remember to release it.
  assert.equal(await held(), 0, 'the lock goes with the transaction');

  // And it is taken ONLY for a manual adjustment: accruals are the
  // high-volume path and must not queue behind one another.
  await db.exec('begin');
  await db.exec(`insert into public.affiliate_commission_ledger
    (company_entity_id, program_id, affiliate_id, kind, source, amount_cents, currency, memo)
    values ('${CO}', '${PROG}', '${aff}', 'accrual', 'resolver', 100, 'USD', 'An order')`);
  assert.equal(await held(), 0, 'an accrual takes no lock');
  await db.exec('rollback');
});

await test('G: the work functions are service-role only, and the public wrappers keep their gates', async () => {
  for (const f of ['affiliate_build_payout_for(uuid, uuid, date, uuid)',
    'affiliate_approve_payout_for(uuid, uuid, uuid)', 'affiliate_autopay_run(date, uuid)']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await q(`select has_function_privilege('${role}', 'public.${f}', 'execute') x`))[0].x,
        false, `${role} must not execute ${f}`);
    }
    assert.equal((await q(`select has_function_privilege('service_role', 'public.${f}', 'execute') x`))[0].x,
      true, `service_role executes ${f}`);
  }
  // The browser's entry points are unchanged in signature and still gated.
  assert.equal((await q(`select has_function_privilege('authenticated', 'public.affiliate_build_payout(uuid, date)', 'execute') x`))[0].x, true);
  assert.equal((await q(`select has_function_privilege('anon', 'public.affiliate_build_payout(uuid, date)', 'execute') x`))[0].x, false);

  const aff = await affiliate(); await earn(aff, 7777, { day: '2026-09-03' });
  // The wrong company is refused even with every gate open.
  await db.exec(`set test.uid = '${UID}'; set test.company = '${CO_B}';`);
  assert.ok(await refused(`select public.affiliate_build_payout('${aff}'::uuid, '2026-12-18'::date)`), 'another company');
  // The manager gate, not the money gate, builds.
  await db.exec(`set test.company = '${CO}'; set test.manage = 'no';`);
  assert.ok(await refused(`select public.affiliate_build_payout('${aff}'::uuid, '2026-12-18'::date)`), 'no manager rights');
  await db.exec(`set test.manage = 'yes';`);
  const built = (await q(`select public.affiliate_build_payout('${aff}'::uuid, '2026-12-18'::date) as id`))[0].id;
  // Approving needs the money gate, and a person's approval is recorded as
  // a person's -- approved_automatically stays false.
  await db.exec(`set test.money = 'no';`);
  assert.ok(await refused(`select public.affiliate_approve_payout('${built}'::uuid)`), 'no money rights');
  await db.exec(`set test.money = 'yes';`);
  await db.exec(`select public.affiliate_approve_payout('${built}'::uuid)`);
  const [row] = await q(`select approved_by, approved_automatically from public.affiliate_payouts where id = '${built}'`);
  assert.equal(row.approved_by, UID);
  assert.equal(row.approved_automatically, false);
  await db.exec('reset test.uid; reset test.company; reset test.manage; reset test.money;');
});

await test('H: the production verify predicates read clean', async () => {
  // The real block from verify_v2_schema.sql, run verbatim. Several of these
  // predicates match on how PostgreSQL RENDERS a constraint or a function
  // body, which is exactly the kind of thing that is wrong until it is run.
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const start = verify.indexOf("select 'affiliate auto-pay' as check_name,");
  assert.ok(start > 0, 'the auto-pay block is in verify_v2_schema.sql');
  const end = verify.indexOf('end as status;', start);
  assert.ok(end > start);
  const block = verify.slice(start, end + 'end as status;'.length);
  const [row] = await q(block);
  assert.equal(row.status, 'ok', row.status);
  // And it is not vacuously ok: with the claim gone it must say so.
  await db.exec('drop index public.affiliate_autopay_runs_once');
  assert.match((await q(block))[0].status, /affiliate_autopay_runs_once/);
  await db.exec('create unique index affiliate_autopay_runs_once on public.affiliate_autopay_runs (program_id, ran_for_date)');
  assert.equal((await q(block))[0].status, 'ok');
});

console.log(`# affiliate auto-pay database: ${passed} checks passed`);
