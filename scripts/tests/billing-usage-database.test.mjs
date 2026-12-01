// Usage billed monthly on the card, executed against the real migration as
// real roles.
//
// The ask was "auto charge on Ai usage amount monthly" (Blake 2026-11-29).
// Usage was already being priced and recorded; what is new is that it reaches
// the card. Three things have to be true for that to be billing rather than
// arithmetic that happens to run:
//
//   1. A DAY CANNOT BE BILLED TWICE. The night will be retried -- by the
//      workflow, by a re-run, by a double invoke. (company, usage_date, line)
//      is the key and the recording insert never updates, so every one of
//      those lands on the row that is already there.
//   2. NOT ONE MICRO IS LOST OR INVENTED. Usage is metered in micros and
//      billed in cents, so most days do not divide. What does not divide
//      carries to the next day, held by a CHECK rather than by the code that
//      writes it: micros + carried = cents * 10000 + remainder. Over a month of
//      days that is the difference between billing what was used and billing
//      what was convenient to compute.
//   3. THE CALLER DECIDES NOTHING ABOUT MONEY. The posting function is handed a
//      Stripe invoice-item id and works every figure out again itself, from the
//      same closed day. A function that recorded the amount it was told could
//      bill $900 and write down $9.
//
// And two that are about trust rather than arithmetic: a workspace cannot bill
// or unbill itself (no write policy, and the night's functions are service-role
// only), and a ceiling makes charges WAIT, never disappear.
//
// Mutations (each must make a specific assertion fail):
//   BILLING_USAGE_MUTATION=no-carry             (cents per day, remainder dropped)
//   BILLING_USAGE_MUTATION=today-billable       (an open day is billed)
//   BILLING_USAGE_MUTATION=replay-updates       (a replay rewrites the row)
//   BILLING_USAGE_MUTATION=record-trusts-caller (the recorded amount comes from the caller)
//   BILLING_USAGE_MUTATION=ceiling-forgives     (a held day's usage is dropped)
//   BILLING_USAGE_MUTATION=postings-client-writable
//   BILLING_USAGE_MUTATION=due-ignores-subscription (bills a workspace with no invoice)
//   BILLING_USAGE_MUTATION=one-line             (Affiliate Studio folded into AI usage)
//   BILLING_USAGE_MUTATION=out-of-order         (any day may be recorded, skipping the rest)
//   BILLING_USAGE_MUTATION=trust-caller-status  (the caller decides whether a day is charged)
//   BILLING_USAGE_MUTATION=attempt-creeps       (first_attempt_at moves on every retry)
//   BILLING_USAGE_MUTATION=attempt-survives-record (the attempt row outlives the posting)
//   BILLING_USAGE_MUTATION=attempts-client-writable
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e && e.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const MUTATIONS = [
  '', 'no-carry', 'today-billable', 'replay-updates', 'record-trusts-caller',
  'ceiling-forgives', 'postings-client-writable', 'due-ignores-subscription', 'one-line',
  'out-of-order', 'trust-caller-status', 'attempt-creeps', 'attempt-survives-record',
  'attempts-client-writable',
];
const mutation = process.env.BILLING_USAGE_MUTATION || '';
assert.ok(MUTATIONS.includes(mutation), `Unknown billing usage mutation: ${mutation}`);

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };
const refused = async (fn, pattern, what) => {
  await assert.rejects(fn, pattern, what);
  passed += 1; console.log(`ok ${passed} - refused: ${what}`);
};

async function as(user, fn, role = 'authenticated') {
  await db.exec('set role ' + role);
  await q("select set_config('request.jwt.claim.sub',$1,false)", [user || '']);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const svc = (fn) => as('', fn, 'service_role');

// ── Cast ─────────────────────────────────────────────────────────────────────
const owner = randomUUID();     // owner_admin of the billed workspace
const member = randomUUID();    // member of it: may look, may not change
const rival = randomUUID();     // owner_admin of another tenant
const co = randomUUID();        // the billed workspace
const rivalCo = randomUUID();

await db.exec(await readFile(new URL('./stripe-db-bootstrap.sql', import.meta.url), 'utf8'));

// Two things the shared bootstrap does not carry. The timezone function is what
// decides when a day is OVER, which is the whole eligibility rule; a fixed zone
// keeps the arithmetic in this suite exact.
await db.exec(`
  create function public.silo_company_timezone(p_company_entity_id uuid)
    returns text language sql stable as $fn$ select 'UTC'::text $fn$;

  -- The metering half, as 20261001120000 leaves it: these are the columns the
  -- billing functions read, and nothing else about credits matters here.
  create table public.ai_credit_reservations (
    id uuid primary key default gen_random_uuid(),
    company_entity_id uuid not null references public.entities(id) on delete cascade,
    feature text not null,
    status text not null,
    outcome text,
    enforced boolean not null default false,
    charged_micros bigint not null default 0,
    computed_charge_micros bigint,
    settled_at timestamptz);`);

await q(`insert into auth.users(id,email) values
  ($1,'owner@example.test'),($2,'member@example.test'),($3,'owner@rival.test')`,
  [owner, member, rival]);
await q(`insert into public.entities(id,module,entity_type,entity_key,source,title) values
  ($1,'finance_hub','company','billed','seed','Billed Co'),
  ($2,'finance_hub','company','rival','seed','Rival Co')`, [co, rivalCo]);
await q(`insert into public.profiles(id,email,role,department,active_company_id) values
  ($1,'owner@example.test','owner','exec',$4),
  ($2,'member@example.test','user',null,$4),
  ($3,'owner@rival.test','owner','exec',$5)`, [owner, member, rival, co, rivalCo]);
await q(`insert into public.entity_memberships(entity_id,user_id,role) values
  ($1,$3,'owner_admin'),($1,$4,'member'),($2,$5,'owner_admin')`,
  [co, rivalCo, owner, member, rival]);

// ── Apply the migrations under test ─────────────────────────────────────────
await db.exec(await readFile(
  new URL('supabase/migrations/20260919120000_stripe_billing_and_connect.sql', root), 'utf8'));

const file = new URL('supabase/migrations/20261130043000_billing_usage_invoicing.sql', root);
let sql = await readFile(file, 'utf8');
const bend = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${mutation}: pattern missing`);
  sql = sql.split(from).join(to);
};

if (mutation === 'attempt-creeps') {
  // first_attempt_at moved forward on every retry: the far edge of the Stripe
  // search creeps up until the orphan is behind it.
  bend(`    set attempts        = billing_usage_attempts.attempts + 1,
        last_attempt_at = excluded.last_attempt_at,`,
       `    set attempts         = billing_usage_attempts.attempts + 1,
        first_attempt_at = excluded.first_attempt_at,
        last_attempt_at  = excluded.last_attempt_at,`);
}
if (mutation === 'attempt-survives-record') {
  // The attempt row left behind after the day is recorded: every later night
  // would search Stripe for a day that is already settled.
  bend(`  -- Same transaction as the posting: the attempt row and the posting row are
  -- never both present and never both absent after a run that got this far.
  delete from public.billing_usage_attempts
   where company_entity_id = p_company and usage_date = p_day and line = p_line;
`, '');
}
if (mutation === 'attempts-client-writable') {
  bend('grant select, insert, update, delete on public.billing_usage_attempts to service_role;',
       'grant select, insert, update, delete on public.billing_usage_attempts to authenticated;');
}
if (mutation === 'no-carry') {
  // The tempting simplification: just bill each day's own usage. It silently
  // keeps every sub-cent fraction, for ever.
  // One place works money out, so there is one place to break.
  bend('v_total  := v_micros + v_carried;\n  v_cents  := v_total / 10000;',
       'v_total  := v_micros;\n  v_cents  := v_micros / 10000;');
}
if (mutation === 'today-billable') {
  // Let the day that is still collecting usage be billable.
  bend("and (x.settled_at at time zone v_zone)::date < v_today;",
       "and (x.settled_at at time zone v_zone)::date <= v_today;");
  bend('return case when v_from < v_today then v_from else null end;',
       'return case when v_from <= v_today then v_from else null end;');
}
if (mutation === 'replay-updates') {
  // Both halves of the protection: the short circuit that answers "already
  // done", and the insert that refuses to rewrite.
  bend(`if found then
    -- The day is written down, so any attempt row for it is spent.
    delete from public.billing_usage_attempts
     where company_entity_id = p_company and usage_date = p_day and line = p_line;
    return jsonb_build_object('recorded', false, 'repeated', true,
                              'cents', v_last.cents, 'status', v_last.status,
                              'stripe_invoice_item_id', v_last.stripe_invoice_item_id);
  end if;`, '');
  bend('on conflict (company_entity_id, usage_date, line) do nothing;',
       `on conflict (company_entity_id, usage_date, line) do update set
          cents = excluded.cents, micros = excluded.micros,
          carried_micros = excluded.carried_micros,
          remainder_micros = excluded.remainder_micros,
          stripe_invoice_item_id = excluded.stripe_invoice_item_id;`);
}
if (mutation === 'record-trusts-caller') {
  // Take the amount from the caller instead of the plan. The signature keeps
  // its shape: the note carries the cents, as a careless refactor might read it.
  bend("  v_cents   := (v_plan->>'cents')::bigint;",
       "  v_cents   := coalesce(p_note::bigint, (v_plan->>'cents')::bigint);");
}
if (mutation === 'trust-caller-status') {
  // Believe the caller about whether the day is charged. A 'posted' on a day
  // the ceiling holds is then a charge the workspace said it did not want.
  bend(`  if p_status <> (v_plan->>'status') then
    raise exception 'billing_usage_record: % on % is %, not %',
      p_line, p_day, v_plan->>'status', p_status using errcode = '22023';
  end if;`, '');
}
if (mutation === 'ceiling-forgives') {
  // Drop what the ceiling held instead of carrying it: the bill stops growing
  // and the usage is never charged.
  bend("      v_status := 'held';\n      v_cents  := 0;",
       "      v_status := 'held';\n      v_cents  := 0;\n      v_total := 0; v_micros := 0;");
}
if (mutation === 'postings-client-writable') {
  bend('grant select on public.billing_usage_postings to authenticated;',
       `grant select, insert, update, delete on public.billing_usage_postings to authenticated;
        create policy billing_usage_postings_write on public.billing_usage_postings
          for all to authenticated using (company_entity_id = public.active_company_id())
          with check (company_entity_id = public.active_company_id());`);
}
if (mutation === 'due-ignores-subscription') {
  // Keep the "no row at all" guard, drop the one about the subscription being
  // live: a cancelled workspace has no open invoice for a line to ride.
  bend(`or coalesce(v_sub.status, '') not in ('active','trialing','past_due') then
    return jsonb_build_object('company', p_company, 'eligible', false,
                              'reason', 'no_live_subscription', 'due', '[]'::jsonb);`,
       `then
    return jsonb_build_object('company', p_company, 'eligible', false,
                              'reason', 'no_live_subscription', 'due', '[]'::jsonb);`);
}
if (mutation === 'out-of-order') {
  // Record whatever day the caller names. Everything between it and the last
  // row is then never billed, because the night only walks forward.
  bend(`if v_plan is null or (v_plan->>'usage_date')::date <> p_day then
    raise exception 'billing_usage_record: % is not the next day % has to bill (that is %)',
      p_day, p_line, coalesce(v_plan->>'usage_date', 'nothing') using errcode = '22023';
  end if;`, "if v_plan is null then raise exception 'no plan'; end if;");
}
if (mutation === 'one-line') {
  bend("case when x.feature = 'affiliate_research' then 'affiliate_studio' else 'ai' end) = p_line",
       "'ai') = p_line");
}
await db.exec(sql);

// ── Usage to bill ────────────────────────────────────────────────────────────
// Deliberately awkward figures. 15,000 micros is 1.5 cents: the half cent is
// exactly what a day-at-a-time calculation throws away.
const usage = async (day, feature, micros) => q(
  `insert into public.ai_credit_reservations
     (company_entity_id, feature, status, outcome, computed_charge_micros, settled_at)
   values ($1,$2,'settled','succeeded',$3,$4::timestamptz)`,
  [co, feature, micros, `${day}T12:00:00Z`]);

const NOW = '2026-11-20T10:00:00Z';   // "today" for every call below
const due = (asOf = NOW) => svc(() =>
  one('select public.billing_usage_next_due($1,$2::timestamptz) as d', [co, asOf]));
const record = (day, line, status, item = null, note = null, asOf = NOW) => svc(() =>
  one('select public.billing_usage_record($1,$2::date,$3,$4,$5,$6,$7::timestamptz) as r',
      [co, day, line, status, item, note, asOf]));

await usage('2026-11-10', 'ask_silo', 15000);          // 1.5 cents
await usage('2026-11-11', 'ask_silo', 6000);           // 0.6 cents  (+0.5 carried = 1.1)
await usage('2026-11-12', 'ask_silo', 400);            // 0.04 cents (+0.1 carried = 0.14)
// Nothing on the 13th to the 18th: empty days are skipped, not written down.
await usage('2026-11-19', 'ask_silo', 7000);           // 0.7 cents (+0.14 carried = 0.84)
await usage('2026-11-20', 'ask_silo', 9000000);        // today: $9, must not be billed
await usage('2026-11-10', 'affiliate_research', 82731031);   // Studio, $82.73

// ── 1. The switch ────────────────────────────────────────────────────────────
await test('a workspace nobody switched on is not billed', async () => {
  const d = (await due()).d;
  assert.equal(d.eligible, false);
  assert.equal(d.reason, 'not_switched_on');
  assert.deepEqual(d.due, []);
});

await as(owner, () => q('select public.billing_usage_set(true, null)'));

await test('switched on, but with no invoice to add a line to, it still bills nothing', async () => {
  const d = (await due()).d;
  assert.equal(d.eligible, false);
  assert.equal(d.reason, 'no_live_subscription',
    'a workspace with no live subscription has no open invoice; a line would be lost');
});

await q(`insert into public.billing_subscriptions
  (company_entity_id, stripe_customer_id, stripe_subscription_id, status, currency,
   current_period_start, current_period_end)
  values ($1,'cus_test','sub_test','active','usd',
          '2026-11-01T00:00:00Z','2026-12-01T00:00:00Z')`, [co]);

// ── 2. The arithmetic ────────────────────────────────────────────────────────
await test('the oldest closed day is what comes next, and today is not in it', async () => {
  const d = (await due()).d;
  assert.equal(d.eligible, true);
  assert.equal(d.stripe_customer_id, 'cus_test');
  const ai = d.due.find((x) => x.line === 'ai');
  assert.equal(ai.usage_date, '2026-11-10');
  assert.equal(Number(ai.micros), 15000);
  assert.equal(Number(ai.cents), 1, '1.5 cents bills 1 cent');
  assert.equal(Number(ai.remainder_micros), 5000, 'and half a cent carries');
  assert.equal(ai.status, 'posted');
  assert.ok(!d.due.some((x) => String(x.usage_date) >= '2026-11-20'),
    'an open day would bill usage that is still arriving');
});

await test('Affiliate Studio is its own line, not folded into AI usage', async () => {
  const d = (await due()).d;
  const studio = d.due.find((x) => x.line === 'affiliate_studio');
  assert.ok(studio, 'Affiliate Studio must read as one thing of its own');
  assert.equal(Number(studio.micros), 82731031);
  assert.equal(Number(studio.cents), 8273);
  const ai = d.due.find((x) => x.line === 'ai');
  assert.equal(Number(ai.micros), 15000, 'Studio usage must not land on the AI line');
});

await test('the half cent nobody bills carries into the next day, and the next', async () => {
  // The note carries a number the caller would like to be the charge. A
  // recorder that trusted its caller would bill $9 for a cent and a half.
  await record('2026-11-10', 'ai', 'posted', 'ii_1', '900');
  assert.equal(Number((await one(`select cents from public.billing_usage_postings
      where company_entity_id = $1 and usage_date = '2026-11-10' and line = 'ai'`, [co])).cents), 1,
    'the recorded charge comes from the usage, never from the caller');
  let r = (await due()).d.due.find((x) => x.line === 'ai');
  assert.equal(r.usage_date, '2026-11-11');
  assert.equal(Number(r.carried_micros), 5000, 'yesterday’s half cent arrives');
  assert.equal(Number(r.cents), 1, '0.6 + 0.5 = 1.1 cents');
  assert.equal(Number(r.remainder_micros), 1000);

  await record('2026-11-11', 'ai', 'posted', 'ii_2');
  r = (await due()).d.due.find((x) => x.line === 'ai');
  assert.equal(r.usage_date, '2026-11-12');
  assert.equal(Number(r.cents), 0, '0.04 + 0.1 cents is not a cent yet');
  assert.equal(r.status, 'nothing_to_post');
  assert.equal(Number(r.remainder_micros), 1400, 'so all of it waits');
});

await test('every micro that came in was either billed or is still carried', async () => {
  await record('2026-11-12', 'ai', 'nothing_to_post');
  const t = await one(`select sum(micros) as came_in, sum(cents) * 10000 as billed,
                              (select remainder_micros from public.billing_usage_postings
                                where company_entity_id = $1 and line = 'ai'
                                order by usage_date desc limit 1) as carried
                         from public.billing_usage_postings
                        where company_entity_id = $1 and line = 'ai'`, [co]);
  assert.equal(Number(t.came_in), 21400, '15000 + 6000 + 400');
  assert.equal(Number(t.billed) + Number(t.carried), Number(t.came_in),
    'the difference between billing what was used and billing what divided neatly');
});

await test('a line that has caught up to today has nothing due, and waits', async () => {
  // The 12th left 0.14 of a cent owed, which is not worth billing on its own,
  // so it rides the 19th -- the next day that has usage at all. Nothing is
  // written down for the 13th to the 18th.
  const next = (await due()).d.due.find((x) => x.line === 'ai');
  assert.equal(next.usage_date, '2026-11-19', 'empty days are skipped, not billed');
  assert.equal(Number(next.carried_micros), 1400, 'and the fraction rides along');
  await record('2026-11-19', 'ai', 'nothing_to_post');   // 0.7 + 0.14 = 0.84 -> 0 cents
  const ai = (await due()).d.due.find((x) => x.line === 'ai');
  assert.equal(ai, undefined,
    'today is still collecting usage; billing it would charge for a part of a day');
  assert.equal(await svc(async () => (await one(
    "select public.billing_usage_next_day($1,'ai',$2::timestamptz) as d", [co, NOW])).d), null);
});

// ── 3. A night that runs twice ───────────────────────────────────────────────
await test('a replayed night lands on the row already there and bills nothing again', async () => {
  const again = (await record('2026-11-10', 'ai', 'posted', 'ii_REPLAY')).r;
  assert.equal(again.recorded, false);
  assert.equal(again.repeated, true);
  assert.equal(again.stripe_invoice_item_id, 'ii_1', 'the first posting stands');
  const n = await one(`select count(*) as rows, sum(cents) as cents
                         from public.billing_usage_postings
                        where company_entity_id = $1 and usage_date = '2026-11-10' and line = 'ai'`, [co]);
  assert.equal(Number(n.rows), 1);
  assert.equal(Number(n.cents), 1, 'a second cent here is a double charge');
});

await refused(() => record('2026-11-20', 'ai', 'posted', 'ii_today'),
  /is not over yet/, 'recording a day that is still running');

await test('a replay cannot restate the amount or the invoice item', async () => {
  // A replay with a different invoice item and a different figure: the row
  // that is there stands, down to the item id Stripe actually created.
  const r = (await record('2026-11-11', 'ai', 'posted', 'ii_LIE', '900')).r;
  assert.equal(Number(r.cents), 1, 'the caller’s number must not become the charge');
  const row = await one(`select cents, stripe_invoice_item_id from public.billing_usage_postings
                          where company_entity_id = $1 and usage_date = '2026-11-11' and line = 'ai'`, [co]);
  assert.equal(Number(row.cents), 1);
  assert.equal(row.stripe_invoice_item_id, 'ii_2', 'and the first posting stands');
});

await refused(() => record('2026-11-19', 'affiliate_studio', 'nothing_to_post'),
  /is not the next day affiliate_studio has to bill \(that is 2026-11-10\)/,
  'billing a day out of order, which skips the days between for good');

// ── 4. The ceiling ───────────────────────────────────────────────────────────
await test('over the ceiling a day is held, and every micro of it waits', async () => {
  await as(owner, () => q('select public.billing_usage_set(true, $1)', [0.01]));  // 1 cent
  const studio = (await due()).d.due.find((x) => x.line === 'affiliate_studio');
  assert.equal(studio.status, 'held', '$82.73 against a 1 cent ceiling');
  assert.equal(Number(studio.cents), 0);
  assert.equal(Number(studio.remainder_micros), 82731031,
    'a ceiling paces the bill; it does not forgive it');

  await record('2026-11-10', 'affiliate_studio', 'held', null, 'over the monthly ceiling');
  const row = await one(`select cents, remainder_micros, status from public.billing_usage_postings
                          where company_entity_id = $1 and usage_date = '2026-11-10'
                            and line = 'affiliate_studio'`, [co]);
  assert.equal(row.status, 'held');
  assert.equal(Number(row.cents), 0);
  assert.equal(Number(row.remainder_micros), 82731031);
});

await refused(() => record('2026-11-11', 'affiliate_studio', 'posted', 'ii_FORCED'),
  /affiliate_studio on 2026-11-11 is held, not posted/,
  'a caller claiming a day is charged when the ceiling holds it');

await test('raising the ceiling lets what was waiting through', async () => {
  await as(owner, () => q('select public.billing_usage_set(true, $1)', [500]));
  const studio = (await due()).d.due.find((x) => x.line === 'affiliate_studio');
  assert.equal(studio.usage_date, '2026-11-11');
  assert.equal(Number(studio.carried_micros), 82731031, 'the held amount arrives intact');
  assert.equal(Number(studio.cents), 8273);
  assert.equal(studio.status, 'posted');
});

await test('a workspace whose subscription has gone bills nothing more', async () => {
  await q("update public.billing_subscriptions set status = 'canceled' where company_entity_id = $1", [co]);
  const d = (await due()).d;
  assert.equal(d.eligible, false);
  assert.equal(d.reason, 'no_live_subscription',
    'there is no open invoice left for a usage line to ride');
  assert.deepEqual(d.due, []);
  await q("update public.billing_subscriptions set status = 'active' where company_entity_id = $1", [co]);
});

// ── 5. Who may do what ───────────────────────────────────────────────────────
await test('the workspace can see its own bill', async () => {
  const rows = await as(owner, () => q(
    'select usage_date, line, cents from public.billing_usage_postings order by usage_date, line'));
  assert.ok(rows.length >= 4);
  const s = await as(owner, () => one('select public.billing_usage_summary() as s'));
  assert.equal(s.s.ok, true);
  assert.equal(s.s.enabled, true);
  assert.equal(Number(s.s.billed_cents.ai), 2, 'two cents on the invoice so far');
  assert.ok(Number(s.s.unbilled_micros.ai) >= 9000000, 'today’s $9 is metered, not billed');
});

await test('another tenant sees none of it', async () => {
  const rows = await as(rival, () => q('select * from public.billing_usage_postings'));
  assert.equal(rows.length, 0);
  const settings = await as(rival, () => q('select * from public.billing_usage_settings'));
  assert.equal(settings.length, 0);
});

await refused(() => as(member, () => q('select public.billing_usage_set(false, null)')),
  /owner or admin/, 'a member switching usage billing off');

for (const [who, user] of [['an owner', owner], ['a member', member]]) {
  await refused(
    () => as(user, () => q(`insert into public.billing_usage_postings
        (company_entity_id, usage_date, line, micros, cents, remainder_micros, status,
         stripe_invoice_item_id)
        values ($1,'2026-11-10','ai',0,0,0,'posted','ii_forged')`, [co])),
    /permission denied|violates row-level security/,
    `${who} writing a posting, which would let a workspace bill itself $0`);
}

for (const [fn, args] of [
  ['billing_usage_next_due', '$1, now()'],
  ['billing_usage_record', "$1, '2026-11-01'::date, 'ai', 'nothing_to_post'"],
  ['billing_usage_day_micros', "$1, '2026-11-01'::date, 'ai'"],
  ['billing_usage_companies', ''],
]) {
  await refused(
    () => as(owner, () => q(`select public.${fn}(${args})`, args ? [co] : [])),
    /permission denied/, `${fn}() from a browser`);
}

// ── 5b. The attempt record ───────────────────────────────────────────────────
// The row that says a run reached Stripe. Its whole job is to outlive the
// failure that made it, so the two things that matter are that recording the
// day clears it, and that a retry never moves its first_attempt_at forward --
// that timestamp is how far back the Stripe search reaches, and moving it is
// exactly how an orphan would age out of the search.
// Affiliate Studio has one more day of usage waiting behind the held one, so
// this section has a day that genuinely has to be WRITTEN, not replayed.
await usage('2026-11-13', 'affiliate_research', 4000);

await test('a retry does not move the attempt’s first timestamp', async () => {
  const first = await svc(() => one(
    `select public.billing_usage_attempt_note($1,'2026-11-13','affiliate_studio',400,
       '2026-11-14T09:40:00Z'::timestamptz) as at`, [co]));
  const again = await svc(() => one(
    `select public.billing_usage_attempt_note($1,'2026-11-13','affiliate_studio',400,
       '2026-11-20T09:40:00Z'::timestamptz) as at`, [co]));
  assert.equal(new Date(first.at).toISOString(), '2026-11-14T09:40:00.000Z');
  assert.equal(new Date(again.at).toISOString(), '2026-11-14T09:40:00.000Z',
    'the far edge of the Stripe search must not creep forward with every retry');
  const row = await svc(() => one(`select attempts, last_attempt_at
    from public.billing_usage_attempts
    where company_entity_id = $1 and usage_date = '2026-11-13'
      and line = 'affiliate_studio'`, [co]));
  assert.equal(Number(row.attempts), 2, 'it does count the tries');
  assert.equal(new Date(row.last_attempt_at).toISOString(), '2026-11-20T09:40:00.000Z');
  const seen = await svc(() => one(
    "select public.billing_usage_attempt_seen($1,'2026-11-13','affiliate_studio') as at", [co]));
  assert.equal(new Date(seen.at).toISOString(), '2026-11-14T09:40:00.000Z');
});

await test('writing the day down clears the attempt, so the next night asks Stripe nothing', async () => {
  // Whatever day Studio is actually up to, taken from the night's own list so
  // this is the WRITE path and not the replay one.
  const plan = (await due()).d.due.find((l) => l.line === 'affiliate_studio');
  assert.ok(plan, 'Studio still has a day due');
  await svc(() => q(
    `select public.billing_usage_attempt_note($1,$2::date,'affiliate_studio',$3,
       '2026-11-14T09:40:00Z'::timestamptz)`, [co, plan.usage_date, plan.cents]));

  const r = (await record(plan.usage_date, 'affiliate_studio', plan.status,
    plan.status === 'posted' ? 'ii_studio_next' : null)).r;
  assert.equal(r.recorded, true, 'this has to be the write path, not a replay');

  const left = await svc(() => q(`select * from public.billing_usage_attempts
    where company_entity_id = $1 and usage_date = $2::date
      and line = 'affiliate_studio'`, [co, plan.usage_date]));
  assert.equal(left.length, 0, 'an attempt row left behind would mean a Stripe search every night');
  const seen = await svc(() => one(
    'select public.billing_usage_attempt_seen($1,$2::date,$3) as at',
    [co, plan.usage_date, 'affiliate_studio']));
  assert.equal(seen.at, null);
});

// The same two predicates verify_v2_schema.sql uses on production, checked here
// against the real definitions so a reworded function cannot leave that check
// passing on nothing.
await test('verify_v2_schema’s attempt-record predicates match the real functions', async () => {
  const r = await one(`select
    pg_get_functiondef('public.billing_usage_record(uuid,date,text,text,text,text,timestamptz)'::regprocedure)
      like '%delete from public.billing_usage_attempts%' as clears,
    pg_get_functiondef('public.billing_usage_attempt_note(uuid,date,text,bigint,timestamptz)'::regprocedure)
      like '%first_attempt_at =%' as moves`);
  assert.equal(r.clears, true, 'the recorder must be seen to clear the attempt row');
  assert.equal(r.moves, false, 'nothing may assign first_attempt_at after the first attempt');
});

for (const [who, user] of [['an owner', owner], ['a member', member]]) {
  await refused(
    () => as(user, () => q('select * from public.billing_usage_attempts')),
    /permission denied/, `${who} reading the attempt table`);
  await refused(
    () => as(user, () => q(`insert into public.billing_usage_attempts
        (company_entity_id, usage_date, line) values ($1,'2026-11-10','ai')`, [co])),
    /permission denied/,
    `${who} writing an attempt, which would send the night searching the wrong window`);
}

for (const [fn, args] of [
  ['billing_usage_attempt_seen', "$1, '2026-11-01'::date, 'ai'"],
  ['billing_usage_attempt_note', "$1, '2026-11-01'::date, 'ai', 1, now()"],
]) {
  await refused(
    () => as(owner, () => q(`select public.${fn}(${args})`, [co])),
    /permission denied/, `${fn}() from a browser`);
}

// ── 6. The invariant is in the schema, not in the code ───────────────────────
await refused(() => svc(() => q(`insert into public.billing_usage_postings
    (company_entity_id, usage_date, line, micros, carried_micros, cents, remainder_micros, status,
     stripe_invoice_item_id)
    values ($1,'2026-10-01','ai',15000,0,1,0,'posted','ii_bad')`, [co])),
  /billing_usage_nothing_lost/, 'a row that bills 1 cent of 1.5 and loses the rest');

await refused(() => svc(() => q(`insert into public.billing_usage_postings
    (company_entity_id, usage_date, line, micros, carried_micros, cents, remainder_micros, status)
    values ($1,'2026-10-02','ai',0,0,0,0,'posted')`, [co])),
  /billing_usage_posted_has_item/, 'a posted day with no Stripe invoice item');

await refused(() => svc(() => q(`insert into public.billing_usage_postings
    (company_entity_id, usage_date, line, micros, carried_micros, cents, remainder_micros, status)
    values ($1,'2026-10-03','ai',50000,0,0,50000,'nothing_to_post')`, [co])),
  /billing_usage_remainder_bounded/, 'calling five cents "nothing to post"');

// ── 7. The night's list ──────────────────────────────────────────────────────
await test('the night visits only workspaces that are switched on and have an invoice', async () => {
  const rows = await svc(() => q('select * from public.billing_usage_companies()'));
  assert.deepEqual(rows.map((r) => r.billing_usage_companies), [co]);
  await as(owner, () => q('select public.billing_usage_set(false, null)'));
  const off = await svc(() => q('select * from public.billing_usage_companies()'));
  assert.equal(off.length, 0, 'switched off, and the night stops visiting');
});

console.log(`\n${passed} billing usage checks passed`);
await db.close();
