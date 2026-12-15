// 20261215060000_silo_today_drill.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// WHY THIS FILE EXISTS. A drill is SQL that runs on somebody's Today page when
// they press one part of a picture, and its rows decide which bills a finance
// person is offered to APPROVE FOR PAYMENT or FORWARD TO BILL PAY. So two
// things are proved: only one self-scoping SELECT can be stored, and the
// shipped Money owed drill offers an action only where it is honest --
// never on a paid bill, never a second forward, never an approval of a bill
// already forwarded, never to a reader who may not manage payment requests,
// never a forward with no bill-pay inbox, never another workspace's bills.
//
// What this proves:
//   A  the migration applies, twice, and only money.bills_due carries a drill
//   B  the drill shape CHECK refuses anything but one SELECT with
//      {{company}} and {{key}}, and a drill_by without a drill_query
//   C  the shipped drill: the day's open bills of THIS workspace, the status
//      each one is in, the actions each one may take, the batch per reader
//   D  the page knows how to run every action the drill can name
//   E  the verify fragment runs, says ok, and reads no row of the table
//
// Run: node --test scripts/tests/silo-today-drill-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const CANVAS = new URL('../../supabase/migrations/20261213090000_silo_today_canvas.sql', import.meta.url);
const MIGRATION = new URL('../../supabase/migrations/20261215060000_silo_today_drill.sql', import.meta.url);
const MIGRATION2 = new URL('../../supabase/migrations/20261215080000_silo_today_forward_approved_only.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_drill.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_DRILL_MUTATION || '';
const MUTS = ['unconfirmedgreen', 'forwardunapproved', 'claimunapproved', 'claimclosed', 'claimforwarded', 'claimco', 'claimgrant', 'approvenolog', 'approveanystate', 'approvenogate', 'approveanyco', 'claimwrite', 'claimanyco', 'unconfirmedoffered', 'nullby', 'nokey', 'drillwrite', 'drillco', 'nogate', 'forwardagain', 'approveforwarded', 'paidopen', 'noinbox', 'nullamount'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'approvenolog') swap("  values (p_id, 'status_changed', 'workflow_status', 'approved', 'Approved for payment from Today', auth.uid(), v_co);", "  select p_id, 'status_changed', 'workflow_status', 'approved', 'x', auth.uid(), v_co where false;");
  if (MUT === 'approveanystate') swap("     and coalesce(p.workflow_status, 'new') in ('new', 'in_review', 'needs_info')\n     and coalesce(p.completed, false) = false\n  returning", "  returning");
  if (MUT === 'approvenogate') swap("  if not coalesce(public.current_user_can_manage_payment_requests(), false) then", "  if false then");
  if (MUT === 'approveanyco') swap("     and p.company_entity_id = public.active_company_id()\n     and coalesce(p.workflow_status", "     and coalesce(p.workflow_status");
  if (MUT === 'claimwrite') swap('revoke insert, update, delete on table public.payment_request_forward_claims from authenticated;', 'grant insert on table public.payment_request_forward_claims to authenticated;');
  if (MUT === 'claimanyco') swap('  using (company_entity_id = public.active_company_id());\nrevoke all on table public.payment_request_forward_claims', '  using (true);\nrevoke all on table public.payment_request_forward_claims');
  if (MUT === 'unconfirmedoffered') swap('b.sending_at is null and b.amount_due is not null and s.provider', 'b.amount_due is not null and s.provider');
  if (MUT === 'claimclosed') swap("  if v.st in ('paid', 'cancelled', 'rejected') or v.done then return 'closed'; end if;\n", '');
  if (MUT === 'claimforwarded') swap("  if v.melio_forwarded_at is not null or exists (", "  if false and exists (");
  if (MUT === 'claimco') swap('   where p.id = p_id and p.company_entity_id = p_company\n   for update;', '   where p.id = p_id\n   for update;');
  if (MUT === 'claimgrant') swap('revoke all on function public.payment_request_claim_forward(uuid, uuid, uuid) from public, anon, authenticated;', 'grant execute on function public.payment_request_claim_forward(uuid, uuid, uuid) to authenticated;');
  if (MUT === 'forwardunapproved') swap("'case when b.state = ''approved'' and b.forwarded_at", "'case when b.forwarded_at");
  if (MUT === 'claimunapproved') swap("  if v.st <> 'approved' then return 'unapproved'; end if;\n", '');
  if (MUT === 'unconfirmedgreen') swap("'case when b.sending_at is not null and b.forwarded_at is null then ''un'' when ", "'case when ");
  if (MUT === 'nullby') swap('    drill_by is not null and drill_query is not null\n    and drill_by', '    drill_by');
  if (MUT === 'nokey') swap("    and position('{{key}}' in drill_query) > 0\n", '');
  if (MUT === 'drillwrite') swap("    and drill_query !~* '\\y(insert|update|delete|", "    and drill_query !~* '\\y(");
  if (MUT === 'drillco') swap('   where p.company_entity_id = {{company}}\n', '   where true\n');
  if (MUT === 'nogate') swap('       case when m.may then', '       case when true then');
  if (MUT === 'forwardagain') swap('b.forwarded_at is null and b.sending_at is null and b.amount_due is not null and s.provider', 'b.sending_at is null and b.amount_due is not null and s.provider');
  if (MUT === 'approveforwarded') swap("         case when b.forwarded_at is null and b.sending_at is null and b.state in ('new', 'in_review', 'needs_info')",
    "         case when b.sending_at is null and b.state in ('new', 'in_review', 'needs_info')");
  if (MUT === 'paidopen') swap("     and coalesce(p.workflow_status, '') not in ('paid', 'cancelled', 'rejected')\n", '');
  if (MUT === 'noinbox') swap("         || case when s.provider is not null and s.inbox is not null\n", "         || case when true\n");
  if (MUT === 'nullamount') swap("and b.amount_due is not null\n              then 'approve_for_payment' end", "\n              then 'approve_for_payment' end");
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const DAY = '2026-12-16';

const as = async (uid, company, may) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false), set_config($5,$6,false)',
    ['test.uid', uid || '', 'test.company', company || '', 'test.may', may ? 'on' : '']);
  await db.exec(uid === 'anon' ? 'set role anon;' : 'set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];

await db.exec(`
create role anon;
create role authenticated;
create role service_role;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(nullif(current_setting('test.uid', true), ''), 'anon')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.current_user_can_manage_payment_requests() returns boolean language sql stable as
  $$ select coalesce(current_setting('test.may', true), '') = 'on' $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.silo_action_requests (id uuid primary key default gen_random_uuid());
create table public.company_settings (company_entity_id uuid primary key, bill_pay_provider text, bill_pay_forward_email text);
create table public.payment_requests (
  id uuid primary key, company_entity_id uuid not null, vendor_name text, vendor_name_manual text,
  invoice_number text, amount_due numeric, due_date date, workflow_status text, completed boolean,
  melio_forwarded_at timestamptz);
create table public.payment_request_activity (
  id bigserial primary key, payment_request_id uuid, company_entity_id uuid, activity_type text,
  field_name text, new_value text, message text, created_by uuid,
  created_at timestamptz default now());
grant select on public.company_settings, public.payment_requests, public.payment_request_activity to authenticated;
grant update on public.payment_requests to authenticated;
grant insert on public.payment_request_activity to authenticated;
grant usage on sequence public.payment_request_activity_id_seq to authenticated;
`);

const P = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
await db.exec(`
insert into public.company_settings values ('${A}', 'melio', 'pay@inbox.test'), ('${B}', 'melio', 'b@inbox.test');
insert into public.payment_requests (id, company_entity_id, vendor_name, vendor_name_manual, invoice_number, amount_due, due_date, workflow_status, completed, melio_forwarded_at) values
  ('${P(1)}', '${A}', 'Vend', null, 'INV-1', 1000, '${DAY}', 'new', false, null),
  ('${P(2)}', '${A}', 'Vend', 'Vendor Two', 'INV-2', 500, '${DAY}', 'approved', false, null),
  ('${P(3)}', '${A}', 'Vend', null, 'INV-3', 400, '${DAY}', 'new', false, null),
  ('${P(4)}', '${A}', 'Vend', null, 'INV-4', 300, '${DAY}', 'in_review', false, '2026-12-14T10:00:00Z'),
  ('${P(5)}', '${A}', 'Vend', null, 'INV-5', 900, '${DAY}', 'paid', false, null),
  ('${P(6)}', '${A}', 'Vend', null, 'INV-6', 800, '2026-12-17', 'new', false, null),
  ('${P(7)}', '${B}', 'Vend', null, 'INV-7', 99999, '${DAY}', 'new', false, null),
  ('${P(8)}', '${A}', 'Vend', null, 'INV-8', null, '${DAY}', 'needs_info', false, null),
  ('${P(9)}', '${A}', 'Vend', null, 'INV-9', 200, '${DAY}', null, true, null);
insert into public.payment_request_activity (payment_request_id, company_entity_id, activity_type)
  values ('${P(3)}', '${A}', 'forwarded_to_bill_pay');
`);

const canvasSql = await readFile(CANVAS, 'utf8');
// Both files as one replay, so a mutation reaches the shipped drill whichever file states it.
const migrationSql = mutate((await readFile(MIGRATION, 'utf8')) + '\n' + (await readFile(MIGRATION2, 'utf8')));

// The page's fill: {{company}} as a uuid literal, {{key}} as a quoted text
// literal with every quote doubled (v2/today-canvas.js companyLiteral, keyLit).
const keyLit = (v) => "'" + String(v).slice(0, 200).split("'").join("''") + "'";
async function drill(company, key) {
  const c = await one(`select drill_query from public.silo_today_checks where check_key = 'money.bills_due'`);
  const q = c.drill_query.split('{{company}}').join(`'${company}'::uuid`).split('{{key}}').join(keyLit(key));
  return rows(q);
}

test('A  the migration applies, twice, and only Money owed drills', async () => {
  await db.exec('reset role;');
  await db.exec(canvasSql);
  await db.exec(migrationSql);
  await db.exec(migrationSql);
  const d = await rows(`select check_key, drill_by from public.silo_today_checks where drill_query is not null`);
  assert.deepEqual(d, [{ check_key: 'money.bills_due', drill_by: 'day' }]);
  const check = await one(`select query from public.silo_today_checks where check_key = 'money.bills_due'`);
  assert.match(check.query, /\bas day\b/, 'the check\'s own rows carry the column the drill is keyed by');
});

test('B  the drill shape CHECK refuses anything but one self-scoping SELECT on the pressed part', async () => {
  await db.exec('reset role;');
  const put = (by, q) => db.query(`update public.silo_today_checks set drill_by = $1, drill_query = $2 where check_key = 'sales.stores'`, [by, q]);
  const refused = (by, q, why) => assert.rejects(() => put(by, q), /silo_today_checks_drill_shape/, why);
  await refused('day', "select 1 as record_id from t where c = {{company}}", 'a drill that ignores the pressed part');
  await refused('day', "select 1 as record_id from t where k = {{key}}", 'a drill that does not scope itself');
  await refused('day', "select 1 as record_id from t where c = {{company}} and k = {{key}}; drop table t", 'a second statement');
  await refused('day', "select 1 as record_id from t where c = {{company}} and k = {{key}} and (delete from t)", 'a write word');
  await refused('Day; x', "select 1 as record_id from t where c = {{company}} and k = {{key}}", 'a drill_by that is not a column name');
  await refused('day', null, 'a drill_by with nothing to run');
  await refused(null, "select 1 as record_id from t where c = {{company}} and k = {{key}}", 'a drill_query with no part to key it');
  await put('day', "select 1 as record_id from t where c = {{company}} and k = {{key}}");
  await put(null, null);
});

test('C  the shipped drill: this workspace\'s open bills that day, honest status, honest actions', async () => {
  await as(UA, A, true);
  const r = await drill(A, DAY);
  const by = Object.fromEntries(r.map((x) => [x.detail, x]));
  assert.deepEqual(Object.keys(by).sort(), ['INV-1', 'INV-2', 'INV-3', 'INV-4', 'INV-8'],
    'open bills due that day, here: not paid (5), not another day (6), not another workspace (7), not completed (9)');
  assert.equal(r[0].detail, 'INV-1', 'biggest first');
  assert.equal(by['INV-2'].label, 'Vendor Two', 'the name a person typed wins');
  assert.deepEqual([by['INV-1'].status, by['INV-1'].status_tone], ['not confirmed', 'un']);
  assert.deepEqual([by['INV-2'].status, by['INV-2'].status_tone], ['approved', 'ok']);
  assert.deepEqual([by['INV-3'].status, by['INV-3'].status_tone], ['forwarded', 'ok'], 'forwarded = the activity the forward writes');
  assert.equal(by['INV-4'].status, 'forwarded', 'or the older Melio stamp');
  assert.equal(by['INV-8'].status, 'needs info');
  assert.deepEqual(by['INV-1'].can, ['approve_for_payment'], 'a bill no person has approved is never offered to bill pay');
  assert.deepEqual(by['INV-2'].can, ['forward_to_bill_pay'], 'an approved bill is not approved twice, and may now be forwarded');
  assert.deepEqual(by['INV-3'].can, [], 'a forwarded bill is never forwarded again, nor approved here');
  assert.deepEqual(by['INV-4'].can, [], 'the Melio stamp counts as forwarded too');
  assert.deepEqual(by['INV-8'].can, [], 'a bill with no amount takes no action');
  assert.deepEqual(r[0].batch, [
    { action: 'approve_for_payment', label: 'Approve for payment', done: 'approved' },
    { action: 'forward_to_bill_pay', label: 'Forward to Melio', done: 'forwarded' },
  ]);
  assert.equal(r[0].noun, 'bills');

  await as(UA, A, false);
  for (const x of await drill(A, DAY)) assert.deepEqual(x.batch, [], 'a reader who may not manage payment requests gets no action');

  await db.exec('reset role;');
  await db.exec(`update public.company_settings set bill_pay_forward_email = null where company_entity_id = '${A}'`);
  await as(UA, A, true);
  const noInbox = await drill(A, DAY);
  assert.deepEqual(noInbox[0].batch.map((b) => b.action), ['approve_for_payment'], 'no bill-pay inbox, no forward');
  assert.deepEqual(noInbox.find((x) => x.detail === 'INV-2').can, [], 'an approved bill with no inbox cannot be forwarded');
  await db.exec('reset role;');
  await db.exec(`update public.company_settings set bill_pay_forward_email = 'pay@inbox.test', bill_pay_provider = 'bill' where company_entity_id = '${A}'`);
  await as(UA, A, true);
  assert.equal((await drill(A, DAY))[0].batch[1].label, 'Forward to BILL', 'named for the company\'s own provider');

  await assert.rejects(() => drill(A, "2026-12-16' or true or '"), /date|invalid/i, 'a hostile part is a value, never SQL');
  await db.exec('reset role;');
});

test('F  approve for payment: one call, guarded, logged, all or nothing', async () => {
  await db.exec('reset role;');
  assert.equal((await one(`select has_function_privilege('anon', 'public.silo_today_approve_payment_request(uuid)', 'execute') as ok`)).ok, false, 'anon may not call it');
  assert.equal((await one(`select prosecdef from pg_proc where proname = 'silo_today_approve_payment_request'`)).prosecdef, false, 'INVOKER: the table\'s own RLS decides');
  await as(UA, A, true);
  assert.equal((await one(`select public.silo_today_approve_payment_request($1) as s`, [P(1)])).s, 'approved');
  await db.exec('reset role;');
  assert.equal((await one(`select workflow_status from public.payment_requests where id = $1`, [P(1)])).workflow_status, 'approved');
  const log = await rows(`select activity_type, field_name, new_value, created_by::text from public.payment_request_activity where payment_request_id = $1`, [P(1)]);
  assert.deepEqual(log, [{ activity_type: 'status_changed', field_name: 'workflow_status', new_value: 'approved', created_by: UA }], 'logged on the bill, as the person');
  await as(UA, A, true);
  await assert.rejects(() => db.query(`select public.silo_today_approve_payment_request($1)`, [P(1)]), /not changed/, 'an approved bill is not approved twice');
  await assert.rejects(() => db.query(`select public.silo_today_approve_payment_request($1)`, [P(5)]), /not changed/, 'a paid bill is never pulled back');
  await assert.rejects(() => db.query(`select public.silo_today_approve_payment_request($1)`, [P(7)]), /not changed/, "another workspace's bill is never touched");
  await as(UA, A, false);
  await assert.rejects(() => db.query(`select public.silo_today_approve_payment_request($1)`, [P(3)]), /may not approve/, 'a reader who may not manage payment requests is refused');
  // The log fails: the move must not stand without it.
  await db.exec('reset role;');
  await db.exec(`create function public.t_refuse() returns trigger language plpgsql as $$ begin raise exception 'log refused'; end $$;
    create trigger t_refuse before insert on public.payment_request_activity for each row when (new.payment_request_id = '${P(8)}') execute function public.t_refuse();`);
  await as(UA, A, true);
  await assert.rejects(() => db.query(`select public.silo_today_approve_payment_request($1)`, [P(8)]), /log refused/);
  await db.exec('reset role;');
  assert.equal((await one(`select workflow_status from public.payment_requests where id = $1`, [P(8)])).workflow_status, 'needs_info', 'no approval without its trail');
  await db.exec('drop trigger t_refuse on public.payment_request_activity;');
  assert.equal((await one(`select count(*)::int as n from public.payment_request_activity where payment_request_id <> $1 and activity_type = 'status_changed'`, [P(1)])).n, 0);
});

test('G  a claimed forward is never offered again, and only the function writes a claim', async () => {
  await db.exec('reset role;');
  for (const priv of ['insert', 'update', 'delete']) {
    assert.equal((await one(`select has_table_privilege('authenticated', 'public.payment_request_forward_claims', $1) as ok`, [priv])).ok, false, `authenticated must not ${priv} a claim`);
  }
  assert.equal((await one(`select has_table_privilege('anon', 'public.payment_request_forward_claims', 'select') as ok`)).ok, false);
  assert.equal((await one(`select relrowsecurity as r from pg_class where oid = 'public.payment_request_forward_claims'::regclass`)).r, true);
  await db.exec(`update public.payment_requests set workflow_status = 'approved' where id = '${P(1)}';
    insert into public.payment_request_forward_claims (payment_request_id, company_entity_id, state) values ('${P(2)}', '${A}', 'sending');
    insert into public.payment_request_forward_claims (payment_request_id, company_entity_id, state, sent_at) values ('${P(1)}', '${A}', 'sent', now());
    insert into public.payment_request_forward_claims (payment_request_id, company_entity_id, state) values ('${P(7)}', '${B}', 'sending');`);
  await as(UA, A, true);
  assert.deepEqual((await rows('select payment_request_id::text as id from public.payment_request_forward_claims order by 1')).map((r) => r.id), [P(1), P(2)], "a reader sees only their workspace's claims");
  const by = Object.fromEntries((await drill(A, DAY)).map((x) => [x.detail, x]));
  assert.deepEqual([by['INV-2'].status, by['INV-2'].status_tone, by['INV-2'].can], ['forward unconfirmed', 'un', []],
    'an approved bill whose send may have gone out is said so, and not offered again');
  assert.deepEqual([by['INV-1'].status, by['INV-1'].status_tone, by['INV-1'].can], ['forwarded', 'ok', []], 'a sent claim is forwarded');
  await db.exec('reset role;');
});

test('H  the forward claim is taken against the live request, once', async () => {
  await db.exec('reset role;');
  for (const r of ['anon', 'authenticated']) {
    assert.equal((await one(`select has_function_privilege($1, 'public.payment_request_claim_forward(uuid, uuid, uuid)', 'execute') as ok`, [r])).ok, false, `${r} may not claim: only the forward function does`);
  }
  await db.exec(`delete from public.payment_request_forward_claims`);
  await db.exec(`update public.payment_requests set workflow_status = 'new' where id = '${P(1)}'`);
  const claim = async (id, co) => (await one('select public.payment_request_claim_forward($1, $2, $3) as c', [id, co, UA])).c;
  assert.equal(await claim(P(5), A), 'closed', 'a paid bill is refused at the claim, whatever the caller read before');
  assert.equal(await claim(P(9), A), 'closed', 'and a completed one');
  assert.equal(await claim(P(3), A), 'forwarded', 'a bill already forwarded is refused');
  assert.equal(await claim(P(4), A), 'forwarded', 'by the Melio stamp too');
  assert.equal(await claim(P(7), A), 'missing', "another workspace's bill is never claimed under this one");
  assert.equal(await claim(P(1), A), 'unapproved', 'a bill no person approved is refused at the claim');
  assert.equal(await claim(P(2), A), 'claimed', 'an approved bill is claimed');
  assert.equal(await claim(P(2), A), 'taken', 'a second press on the same bill is refused');
  assert.equal((await one(`select count(*)::int as n from public.payment_request_forward_claims`)).n, 1);
  await db.exec(`delete from public.payment_request_forward_claims`);
});

test('D  the page knows how to run every action the drill can name', async () => {
  await db.exec('reset role;');
  const c = await one(`select drill_query from public.silo_today_checks where check_key = 'money.bills_due'`);
  const page = await readFile(new URL('../../v2/today-canvas.js', import.meta.url), 'utf8');
  const named = [...new Set([...c.drill_query.matchAll(/'(approve_for_payment|forward_to_bill_pay|[a-z]+_[a-z_]+)' end/g)].map((m) => m[1]))];
  assert.ok(named.length >= 2, 'the drill names its actions');
  for (const a of named) assert.match(page, new RegExp(`\\b${a}: (async )?function`), `v2/today-canvas.js runs ${a}`);
  assert.doesNotMatch(c.drill_query, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'names no workspace');
});

test('E  the verify fragment runs and reads no row of the table', async () => {
  await db.exec('reset role;');
  const text = await readFile(VERIFY, 'utf8');
  assert.doesNotMatch(text, /from\s+public\.silo_today_checks\b/i, 'a plain table reference aborts the verify file before apply');
  for (const stmt of splitSqlStatements(text)) {
    if (!stmt.text.trim()) continue;
    for (const row of await rows(stmt.text)) assert.equal(row.silo_today_drill, 'ok', row.silo_today_drill);
  }
});
