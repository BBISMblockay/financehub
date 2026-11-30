// The pay gate, executed against the real migration as real roles.
//
// The ask was "7 day trial then monthly auto billing ... After 7 day trial can
// lock ui to then lock to billing on new clients going forward" (Blake
// 2026-11-29). What has to be true for that to be a gate rather than a
// decoration:
//
//   1. A NEW WORKSPACE IS GATED WITHOUT ANYONE REMEMBERING TO GATE IT. The
//      trial window is written by a trigger on `entities`, not by the one
//      signup function that exists today, so a second creation path cannot be
//      born free.
//   2. AN EXISTING WORKSPACE IS NOT. "New clients going forward" is held as
//      the ABSENCE of a gate row, so the eighteen companies that predate the
//      gate are open with no date and no company list in code.
//   3. EVERY ROLE SEES THE LOCK, including a member who cannot read
//      billing_subscriptions at all. If the entitlement function were invoker,
//      a member would read "unknown" and sail straight through the wall.
//   4. A TENANT CANNOT LIFT ITS OWN WALL. Not by writing the table (no write
//      policy at all), and not through the setter (is_platform_admin(), which
//      nearly every tenant admin fails -- is_admin_user() would pass them).
//   5. PAST_DUE DOES NOT LOCK. Stripe is still retrying a renewal; walling a
//      paying customer mid-dunning is a cancelled customer.
//   6. WAITING OUT THE TRIAL BUYS NO EXTRA FREE DAYS. Checkout reads an
//      absolute trial end, and it is null once the window has passed.
//
// Mutations (each must make a specific assertion fail):
//   PAY_GATE_MUTATION=no-trigger           (new companies get no trial window)
//   PAY_GATE_MUTATION=entitlement-invoker  (the entitlement function stops being definer)
//   PAY_GATE_MUTATION=setter-is-admin      (the setter accepts a tenant admin)
//   PAY_GATE_MUTATION=gate-client-writable (authenticated may write the gate table)
//   PAY_GATE_MUTATION=past-due-locks       (a failing renewal walls the workspace)
//   PAY_GATE_MUTATION=days-left-floor      (days_left floors, so the last day reads 0)
//   PAY_GATE_MUTATION=checkout-trial-unbounded (checkout hands Stripe an expired trial end)
//   PAY_GATE_MUTATION=ungated-defaults-required (no gate row is treated as "must pay")
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e && e.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const mutation = process.env.PAY_GATE_MUTATION || '';
assert.ok([
  '', 'no-trigger', 'entitlement-invoker', 'setter-is-admin', 'gate-client-writable',
  'past-due-locks', 'days-left-floor', 'checkout-trial-unbounded',
  'ungated-defaults-required',
].includes(mutation), `Unknown pay gate mutation: ${mutation}`);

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

// ── Cast ─────────────────────────────────────────────────────────────────────
const blake = randomUUID();     // platform admin, owner_admin of the trial company
const admin = randomUUID();     // membership admin of the trial company -- NOT platform
const member = randomUUID();    // membership member: cannot read billing_subscriptions
const rival = randomUUID();     // owner_admin of another tenant
const trialCo = randomUUID();   // created AFTER the gate exists
const oldCo = randomUUID();     // created BEFORE it
const rivalCo = randomUUID();

await db.exec(await readFile(new URL('./stripe-db-bootstrap.sql', import.meta.url), 'utf8'));

// The one gate the shared bootstrap does not carry. Same shape as production:
// a row in platform_admins, nothing to do with a tenant role.
await db.exec(`
  create table public.platform_admins (
    user_id uuid primary key,
    created_at timestamptz not null default now());
  create function public.is_platform_admin() returns boolean
    language sql stable security definer set search_path to 'public' as $fn$
    select exists (select 1 from public.platform_admins pa where pa.user_id = auth.uid());
  $fn$;`);

await q(`insert into auth.users(id,email) values
  ($1,'blake@example.test'),($2,'admin@example.test'),
  ($3,'member@example.test'),($4,'owner@rival.test')`, [blake, admin, member, rival]);
await q(`insert into public.entities(id,module,entity_type,entity_key,source,title) values
  ($1,'finance_hub','company','old-co','seed','Old Co'),
  ($2,'finance_hub','company','rival','seed','Rival Co')`, [oldCo, rivalCo]);
await q(`insert into public.profiles(id,email,role,department,active_company_id) values
  ($1,'blake@example.test','owner','exec',$5),
  ($2,'admin@example.test','admin','ops',$5),
  ($3,'member@example.test','user',null,$5),
  ($4,'owner@rival.test','owner','exec',$6)`,
  [blake, admin, member, rival, oldCo, rivalCo]);
await q(`insert into public.entity_memberships(entity_id,user_id,role) values
  ($1,$3,'owner_admin'),($1,$4,'admin'),($1,$5,'member'),($2,$6,'owner_admin')`,
  [oldCo, rivalCo, blake, admin, member, rival]);
await q('insert into public.platform_admins(user_id) values ($1)', [blake]);

// ── Apply the migrations under test ─────────────────────────────────────────
// The Stripe mirror first: billing_subscriptions is what the entitlement
// answer reads for "already paying".
await db.exec(await readFile(
  new URL('supabase/migrations/20260919120000_stripe_billing_and_connect.sql', root), 'utf8'));

const gateFile = new URL('supabase/migrations/20261129213000_pay_gate_trial.sql', root);
let sql = await readFile(gateFile, 'utf8');

if (mutation === 'no-trigger') {
  sql = sql.replace(
    /create trigger trg_billing_gate_for_new_company after insert on public\.entities\n\s*for each row execute function public\.billing_gate_for_new_company\(\);/,
    '');
}
if (mutation === 'entitlement-invoker') {
  // The tempting simplification: it only reads this company's own rows, so why
  // definer? Because a member cannot read billing_subscriptions.
  sql = sql.replace(
    /(create or replace function public\.billing_entitlement\(\)\nreturns jsonb\nlanguage plpgsql\nstable\n)security definer/,
    '$1security invoker');
}
if (mutation === 'setter-is-admin') {
  sql = sql.replace(
    'if not public.is_platform_admin() then',
    'if not public.is_admin_user() then');
}
if (mutation === 'gate-client-writable') {
  sql = sql.replace(
    'grant select on public.billing_company_gate to authenticated;',
    `grant select, insert, update on public.billing_company_gate to authenticated;
     create policy billing_company_gate_write on public.billing_company_gate
       for all to authenticated using (company_entity_id = public.active_company_id())
       with check (company_entity_id = public.active_company_id());`);
}
if (mutation === 'past-due-locks') {
  sql = sql.replace(
    /  elsif coalesce\(v_status, ''\) = 'past_due' then\n[\s\S]*?v_state := 'payment_issue';\n/,
    '');
}
if (mutation === 'days-left-floor') {
  sql = sql.replace('/ 86400.0)::integer)', '/ 86400.0)::integer)')
           .replace('ceil(extract(epoch from (v_ends - now())) / 86400.0)', 'floor(extract(epoch from (v_ends - now())) / 86400.0)');
}
if (mutation === 'checkout-trial-unbounded') {
  sql = sql.replace('     and g.trial_ends_at > now()', '');
}
if (mutation === 'ungated-defaults-required') {
  sql = sql.replace(
    "  elsif g.company_entity_id is null or not g.billing_required then\n    v_state := 'not_required';\n",
    '');
}

await db.exec(sql);

// A company founded AFTER the gate exists. Inserted exactly as
// redeem_platform_invite() does it -- the trigger is what gives it a trial.
await q(`insert into public.entities(id,module,entity_type,entity_key,source,title) values
  ($1,'finance_hub','company','trial-co','platform_invite','Trial Co')`, [trialCo]);
await q(`insert into public.entity_memberships(entity_id,user_id,role) values
  ($1,$2,'owner_admin'),($1,$3,'admin'),($1,$4,'member')`, [trialCo, blake, admin, member]);

const moveTo = (user, company) =>
  q('update public.profiles set active_company_id = $2 where id = $1', [user, company]);

// ── 1. A new workspace is gated without anyone remembering ──────────────────
await test('a company created after the gate gets a seven-day trial', async () => {
  const row = await one(
    `select billing_required, trial_started_at, trial_ends_at,
            round(extract(epoch from (trial_ends_at - trial_started_at)) / 86400.0) as days
       from public.billing_company_gate where company_entity_id = $1`, [trialCo]);
  assert.ok(row, 'the new company has no gate row at all');
  assert.equal(row.billing_required, true);
  assert.equal(Number(row.days), 7, 'the trial is not seven days long');
});

await test('the trial length and the new-signup switch are data, not code', async () => {
  // Turning the gate off for new signups must need no deploy.
  await q('update public.billing_gate_defaults set gate_new_companies = false, trial_days = 14');
  const free = randomUUID();
  await q(`insert into public.entities(id,module,entity_type,entity_key,source,title)
           values ($1,'finance_hub','company','free-co','seed','Free Co')`, [free]);
  assert.equal(
    (await q('select 1 from public.billing_company_gate where company_entity_id = $1', [free])).length,
    0, 'a company was gated while gate_new_companies was false');

  await q('update public.billing_gate_defaults set gate_new_companies = true');
  const long = randomUUID();
  await q(`insert into public.entities(id,module,entity_type,entity_key,source,title)
           values ($1,'finance_hub','company','long-co','seed','Long Co')`, [long]);
  const row = await one(
    `select round(extract(epoch from (trial_ends_at - trial_started_at)) / 86400.0) as days
       from public.billing_company_gate where company_entity_id = $1`, [long]);
  assert.equal(Number(row.days), 14, 'trial_days in the defaults row was not honoured');
  await q('update public.billing_gate_defaults set trial_days = 7');
});

await test('a non-company entity gets no gate row', async () => {
  const dept = randomUUID();
  await q(`insert into public.entities(id,module,entity_type,entity_key,source,title)
           values ($1,'finance_hub','department','ops','seed','Ops')`, [dept]);
  assert.equal(
    (await q('select 1 from public.billing_company_gate where company_entity_id = $1', [dept])).length,
    0, 'a department was given a subscription trial');
});

// ── 2. An existing workspace is not gated ───────────────────────────────────
await test('a company that predates the gate is not gated', async () => {
  assert.equal(
    (await q('select 1 from public.billing_company_gate where company_entity_id = $1', [oldCo])).length,
    0, 'the pre-existing company was given a gate row');
  const e = await as(blake, () => one('select public.billing_entitlement() as e'));
  assert.equal(e.e.state, 'not_required');
  assert.equal(e.e.locked, false);
  assert.equal(e.e.required, false);
});

// ── 3. Every role sees the same answer ──────────────────────────────────────
await moveTo(blake, trialCo);
await moveTo(admin, trialCo);
await moveTo(member, trialCo);

await test('a live trial reads as trialing, with the days left rounded up', async () => {
  for (const user of [blake, admin, member]) {
    const { e } = await as(user, () => one('select public.billing_entitlement() as e'));
    assert.equal(e.state, 'trialing', `wrong state for ${user}`);
    assert.equal(e.locked, false);
    assert.equal(e.required, true);
    assert.equal(e.days_left, 7, 'the banner would count the wrong number of days');
  }
});

await test('the last hours of a trial still read as one day left, not none', async () => {
  await q(`update public.billing_company_gate
              set trial_ends_at = now() + interval '20 hours' where company_entity_id = $1`, [trialCo]);
  const { e } = await as(member, () => one('select public.billing_entitlement() as e'));
  assert.equal(e.state, 'trialing');
  assert.equal(e.days_left, 1, '20 hours left must not read as 0 days');
});

await test('an expired trial locks the workspace for every role, member included', async () => {
  // Expiry as it actually happens: the window was opened a week ago.
  await q(`update public.billing_company_gate
              set trial_started_at = now() - interval '8 days',
                  trial_ends_at    = now() - interval '1 hour'
            where company_entity_id = $1`, [trialCo]);
  for (const user of [blake, admin, member]) {
    const { e } = await as(user, () => one('select public.billing_entitlement() as e'));
    assert.equal(e.state, 'locked', `the gate did not lock for ${user}`);
    assert.equal(e.locked, true);
    assert.equal(e.days_left, 0);
  }
});

await test('a member really cannot read the subscription mirror the answer came from', async () => {
  // Proves the definer above is load-bearing rather than belt and braces.
  const rows = await as(member, () =>
    q('select 1 from public.billing_subscriptions where company_entity_id = $1', [trialCo]));
  assert.equal(rows.length, 0, 'a member can read billing_subscriptions directly');
});

// ── 4. Paying, and failing to pay ───────────────────────────────────────────
await test('an active subscription unlocks a workspace whose trial has passed', async () => {
  await q(`insert into public.billing_subscriptions
             (company_entity_id, stripe_customer_id, stripe_subscription_id, plan_key, status)
           values ($1,'cus_trial','sub_trial',null,'active')`, [trialCo]);
  const { e } = await as(member, () => one('select public.billing_entitlement() as e'));
  assert.equal(e.state, 'subscribed');
  assert.equal(e.locked, false);
});

await test('a failing renewal shows a problem but does not wall the workspace', async () => {
  await q(`update public.billing_subscriptions
              set status = 'past_due', collection_issue = 'past_due'
            where company_entity_id = $1`, [trialCo]);
  const { e } = await as(admin, () => one('select public.billing_entitlement() as e'));
  assert.equal(e.state, 'payment_issue', 'past_due must not be reported as locked');
  assert.equal(e.locked, false);
  assert.equal(e.needs_attention, true);
});

await test('Stripe giving up locks the workspace', async () => {
  for (const status of ['unpaid', 'canceled', 'incomplete_expired']) {
    await q('update public.billing_subscriptions set status = $2 where company_entity_id = $1',
      [trialCo, status]);
    const { e } = await as(admin, () => one('select public.billing_entitlement() as e'));
    assert.equal(e.locked, true, `${status} left the workspace open`);
    assert.equal(e.subscription_status, status);
  }
  await q('delete from public.billing_subscriptions where company_entity_id = $1', [trialCo]);
});

// ── 5. A tenant cannot lift its own wall ────────────────────────────────────
await refused(
  () => as(admin, () => q(
    `insert into public.billing_company_gate (company_entity_id, billing_required)
     values ($1, false)`, [rivalCo])),
  /permission denied|violates row-level security/i,
  'a tenant admin writing the gate table directly');

await refused(
  () => as(admin, () => q(
    'update public.billing_company_gate set billing_required = false where company_entity_id = $1',
    [trialCo])),
  /permission denied|violates row-level security/i,
  'a tenant admin exempting their own workspace');

await refused(
  () => as(admin, () => q('select public.billing_set_company_gate($1, false, null, null)', [trialCo])),
  /platform admin/i,
  'a tenant admin calling the setter');

await test('is_admin_user() would have let that admin through', async () => {
  // The whole point of the narrower gate: this user passes the common one.
  const { ok } = await as(admin, () => one('select public.is_admin_user() as ok'));
  assert.equal(ok, true, 'the test cast no longer proves the gates differ');
});

await test('a platform admin can exempt a workspace, and extend a trial', async () => {
  await as(blake, () => q('select public.billing_set_company_gate($1, false, null, $2)',
    [trialCo, 'partner deal']));
  const { e } = await as(member, () => one('select public.billing_entitlement() as e'));
  assert.equal(e.state, 'not_required');
  assert.equal(e.locked, false);

  const future = new Date(Date.now() + 3 * 86400000).toISOString();
  await as(blake, () => q('select public.billing_set_company_gate($1, true, $2::timestamptz, null)',
    [trialCo, future]));
  const after = await as(member, () => one('select public.billing_entitlement() as e'));
  assert.equal(after.e.state, 'trialing');
  assert.equal(after.e.days_left, 3);
});

await test('the setter never rewrites when the trial started', async () => {
  const before = await one(
    'select trial_started_at, note from public.billing_company_gate where company_entity_id = $1',
    [trialCo]);
  await as(blake, () => q('select public.billing_set_company_gate($1, true, null, null)', [trialCo]));
  const after = await one(
    'select trial_started_at, note from public.billing_company_gate where company_entity_id = $1',
    [trialCo]);
  assert.deepEqual(after.trial_started_at, before.trial_started_at, 'the clock was restarted');
  assert.equal(after.note, before.note, 'the note was blanked by a call that did not name one');
});

await test('a company only reads its OWN gate row', async () => {
  const rows = await as(rival, () => q('select company_entity_id from public.billing_company_gate'));
  assert.deepEqual(rows, [], 'another tenant\'s trial dates are readable');
});

// ── 6. Checkout's trial end ─────────────────────────────────────────────────
await test('checkout is handed the remaining trial end, and nothing once it has passed', async () => {
  await q(`update public.billing_company_gate
              set billing_required = true, trial_ends_at = now() + interval '3 days'
            where company_entity_id = $1`, [trialCo]);
  const live = await one('select public.billing_trial_end_for_checkout($1) as t', [trialCo]);
  assert.ok(live.t, 'a company mid-trial would be charged immediately');

  await q(`update public.billing_company_gate
              set trial_started_at = now() - interval '8 days',
                  trial_ends_at    = now() - interval '1 day'
            where company_entity_id = $1`, [trialCo]);
  const past = await one('select public.billing_trial_end_for_checkout($1) as t', [trialCo]);
  assert.equal(past.t, null, 'an expired window would be handed to Stripe as a fresh trial');

  const none = await one('select public.billing_trial_end_for_checkout($1) as t', [oldCo]);
  assert.equal(none.t, null, 'an ungated company would be given a trial');
});

await test('the browser roles cannot reach the service-role functions', async () => {
  for (const role of ['anon', 'authenticated']) {
    const { ok } = await one(
      `select has_function_privilege($1, 'public.billing_trial_end_for_checkout(uuid)'::regprocedure, 'execute') as ok`,
      [role]);
    assert.equal(ok, false, `${role} can read a checkout trial end`);
  }
  const { ok } = await one(
    `select has_function_privilege('anon', 'public.billing_entitlement()'::regprocedure, 'execute') as ok`);
  assert.equal(ok, false, 'a signed-out role can ask about a company\'s trial');
});

await test('no browser role can read the defaults row', async () => {
  for (const role of ['anon', 'authenticated']) {
    const { ok } = await one(
      `select has_table_privilege($1, 'public.billing_gate_defaults', 'select') as ok`, [role]);
    assert.equal(ok, false, `${role} can read the gate defaults`);
  }
});

await test('a page with no active company is never walled', async () => {
  await q('update public.profiles set active_company_id = null where id = $1', [member]);
  const { e } = await as(member, () => one('select public.billing_entitlement() as e'));
  assert.equal(e.state, 'unknown');
  assert.equal(e.locked, false);
  await moveTo(member, trialCo);
});

console.log(`\n${passed} checks passed${mutation ? ` (mutation: ${mutation})` : ''}`);
await db.close();
