// scripts/tests/affiliate-join-automation-database.test.mjs
//
// 20261207200000 on real PostgreSQL (PGlite), applied TWICE the way
// apply_all_post_merge.sql re-runs it. The prospect and affiliate tables and
// both function bodies are the real ones.
//
// Why real SQL: every interesting case here is a REFUSAL, and a refusal that
// does not happen looks exactly like a success in a mock. A public form is
// the caller behind affiliate_portal_auto_approve, so each guard below is the
// difference between "a brand's program approves its own applicants" and "a
// stranger can make themselves an approved partner of someone else's name".
//
// What this proves:
//   A  an application on a program that approves its own is approved, gets an
//      invited affiliate, a signup token stored only as its SHA-256, and a
//      raw token returned exactly once
//   B  the flag off, the program paused, or intake closed -> nothing happens
//   C  a prospect a SEARCH found is never auto-approved, even when an
//      applicant's address was written onto it by the apply path's
//      on-conflict branch
//   D  a prospect somebody already decided (rejected, approved, invited) is
//      left alone
//   E  a suppressed contact is refused, and an email that already has an
//      affiliate record in that program hands the row back to a person
//   F  the payout-detail ask claims each rep once: a second call returns
//      nobody, a rep with a payout email or on a hand-paying program is
//      never asked, and three days must have passed
//   G  both functions are service-role only
//   H  the production verify_v2_schema.sql predicates for this read clean
//
// Mutations (CI runs each and requires the suite to FAIL):
//   JOIN_DB_MUTATION=anysource     the 'applied' source guard is dropped
//   JOIN_DB_MUTATION=anystatus     an already-decided prospect is approved too
//   JOIN_DB_MUTATION=noflag        the program's switch is ignored
//   JOIN_DB_MUTATION=nosuppress    the do-not-contact list is not asked
//   JOIN_DB_MUTATION=dupaffiliate  an email with a record is invited again
//   JOIN_DB_MUTATION=noclaim       the payout ask is not claimed, so it repeats
//   JOIN_DB_MUTATION=opengate      the functions are granted to clients

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.JOIN_DB_MUTATION || '';
const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const PROG = 'aaaaaaaa-0000-4000-8000-000000000001';
const PROG_MANUAL = 'aaaaaaaa-0000-4000-8000-000000000002';

await db.exec(`
create role anon; create role authenticated; create role service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create function public.refresh_chat_schema_catalog() returns void language sql as $$ select null::void $$;

create table public.entities (id uuid primary key, title text);
create table public.profiles (id uuid primary key);
insert into public.entities (id, title) values ('${CO}', 'Test Brand');

create table public.affiliate_programs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  name text not null,
  slug text not null,
  status text not null default 'active',
  intake_mode text not null default 'invite_only' check (intake_mode in ('invite_only','open')),
  payout_method text not null default 'manual'
    check (payout_method in ('manual','stripe_connect_express','paypal_payouts')),
  seeding_enabled boolean not null default true,
  seed_discount_percent numeric not null default 50,
  changed_by uuid references public.profiles(id)
);
create table public.affiliates (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  display_name text not null,
  contact_email text,
  platform text,
  handle text,
  profile_url text,
  status text not null default 'invited'
    check (status in ('invited','pending_terms','active','paused','terminated')),
  from_prospect_id uuid,
  terms_accepted_at timestamptz,
  created_by uuid references public.profiles(id),
  changed_by uuid references public.profiles(id)
);
create table public.affiliate_prospects (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  display_name text,
  platform text,
  handle text,
  profile_url text,
  contact_email text,
  source text not null default 'search',
  status text not null default 'new'
    check (status in ('new','qualified','approved','invited','rejected','suppressed')),
  affiliate_id uuid references public.affiliates(id) on delete set null,
  evidence jsonb,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.affiliate_payout_accounts (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  affiliate_id uuid not null references public.affiliates(id) on delete cascade,
  provider text not null default 'paypal',
  payout_email text
);
-- Only its kind CHECK matters here; the migration widens it.
create table public.affiliate_notifications (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  kind text not null,
  constraint affiliate_notifications_kind_check
    check (kind in ('signup_confirmation', 'portal_link', 'codes_and_links', 'payout_status',
                    'link_renewal', 'signup_invite', 'seed_code', 'earnings', 'code_status'))
);
create table public.affiliate_access_tokens (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  purpose text not null,
  token_hash text not null,
  expires_at timestamptz not null,
  affiliate_id uuid,
  prospect_id uuid,
  created_by uuid
);
-- The real token minter and the real suppression gate are their own
-- migrations; these stand in for them with the same contract.
create function public.affiliate_issue_access_token(
  p_company_entity_id uuid, p_program_id uuid, p_purpose text, p_token_hash text,
  p_expires_at timestamptz, p_affiliate_id uuid, p_prospect_id uuid, p_created_by uuid)
returns uuid language sql as $$
  insert into public.affiliate_access_tokens
    (company_entity_id, program_id, purpose, token_hash, expires_at, affiliate_id, prospect_id, created_by)
  values (p_company_entity_id, p_program_id, p_purpose, p_token_hash, p_expires_at,
          p_affiliate_id, p_prospect_id, p_created_by)
  returning id
$$;
create table public.suppressed (email text primary key);
create function public.affiliate_outreach_can_contact(
  p_company_entity_id uuid, p_program_id uuid, p_email text, p_handle text, p_profile_url text)
returns boolean language sql as $$
  select not exists (select 1 from public.suppressed s where s.email = lower(coalesce(p_email,'')))
$$;

insert into public.affiliate_programs (id, company_entity_id, name, slug, status, intake_mode, payout_method)
values ('${PROG}', '${CO}', 'Starter', 'starter', 'active', 'open', 'paypal_payouts'),
       ('${PROG_MANUAL}', '${CO}', 'By hand', 'by-hand', 'active', 'open', 'manual');
`);

let sql = await readFile(new URL('../../supabase/migrations/20261207200000_affiliate_join_automation.sql', import.meta.url), 'utf8');
if (MUT === 'anysource') sql = sql.replace("if v_p.source <> 'applied' then", "if false then");
if (MUT === 'anystatus') sql = sql.replace("if v_p.status not in ('new', 'qualified') then", "if false then");
if (MUT === 'noflag') sql = sql.replace("or coalesce(v_prog.auto_approve_applications, false) is not true", "");
if (MUT === 'nosuppress') sql = sql.replace("if not public.affiliate_outreach_can_contact(", "if false and not public.affiliate_outreach_can_contact(");
if (MUT === 'dupaffiliate') sql = sql.replace("  if exists (\n    select 1 from public.affiliates a", "  if false and exists (\n    select 1 from public.affiliates a");
if (MUT === 'noclaim') sql = sql.replace("set payout_ask_at = now()", "set payout_ask_at = payout_ask_at");
if (MUT === 'opengate') sql = sql.replace(/revoke all on function public\.affiliate_(portal_auto_approve|claim_payout_detail_asks)[^;]*;/g, '');
assert.ok(sql.includes('affiliate_portal_auto_approve'), `mutation ${MUT} did not match the migration`);

// Applied twice, the way apply_all_post_merge.sql re-runs every migration.
await db.exec(sql);
await db.exec(sql);

const one = async (q, params = []) => (await db.query(q, params)).rows[0];
const rows = async (q, params = []) => (await db.query(q, params)).rows;
const turnOn = (prog = PROG, on = true) =>
  db.query('update public.affiliate_programs set auto_approve_applications = $2 where id = $1', [prog, on]);
let seq = 0;
async function prospect(fields = {}) {
  seq += 1;
  const f = {
    source: 'applied', status: 'new', display_name: `Person ${seq}`,
    contact_email: `person${seq}@example.com`, platform: 'instagram', handle: `@p${seq}`,
    profile_url: `https://instagram.com/p${seq}`, program_id: PROG, ...fields,
  };
  const r = await one(
    `insert into public.affiliate_prospects
       (company_entity_id, program_id, display_name, platform, handle, profile_url, contact_email, source, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id, contact_email`,
    [CO, f.program_id, f.display_name, f.platform, f.handle, f.profile_url, f.contact_email, f.source, f.status]);
  return r;
}
const approve = async (id) => (await one('select public.affiliate_portal_auto_approve($1, $2) as out', [CO, id])).out;

// ── A: the happy path ────────────────────────────────────────────────────
await turnOn();
{
  const p = await prospect();
  const out = await approve(p.id);
  assert.equal(out.approved, true, 'an application on an automatic program is approved');
  assert.equal(out.email, p.contact_email);
  assert.equal(out.brand, 'Test Brand');
  assert.match(String(out.signup_token), /^[0-9a-f]{64}$/, 'a 64-hex signup token comes back once');

  const aff = await one('select * from public.affiliates where from_prospect_id = $1', [p.id]);
  assert.equal(aff.status, 'invited', 'the affiliate record starts invited, not active');
  assert.equal(aff.contact_email, p.contact_email);
  const pr = await one('select status, affiliate_id, reviewed_at from public.affiliate_prospects where id = $1', [p.id]);
  assert.equal(pr.status, 'invited');
  assert.equal(pr.affiliate_id, aff.id);
  assert.ok(pr.reviewed_at, 'the prospect records when it was decided');

  const tok = await one('select purpose, token_hash, affiliate_id from public.affiliate_access_tokens where affiliate_id = $1', [aff.id]);
  assert.equal(tok.purpose, 'signup');
  assert.match(tok.token_hash, /^[0-9a-f]{64}$/);
  assert.ok(!tok.token_hash.includes(out.signup_token), 'the raw token is not what is stored');
  const again = await approve(p.id);
  assert.equal(again.approved, false, 'the same application is not approved twice');
  assert.equal(again.reason, 'already_decided');
}

// ── B: nothing automatic unless the program says so ──────────────────────
{
  await turnOn(PROG, false);
  const off = await approve((await prospect()).id);
  assert.equal(off.approved, false); assert.equal(off.reason, 'not_automatic');
  await turnOn();
  await db.query("update public.affiliate_programs set status = 'paused' where id = $1", [PROG]);
  const paused = await approve((await prospect()).id);
  assert.equal(paused.approved, false, 'a paused program approves nothing');
  await db.query("update public.affiliate_programs set status = 'active', intake_mode = 'invite_only' where id = $1", [PROG]);
  const closed = await approve((await prospect()).id);
  assert.equal(closed.approved, false, 'closed intake approves nothing');
  await db.query("update public.affiliate_programs set intake_mode = 'open' where id = $1", [PROG]);
  const none = await approve('aaaaaaaa-0000-4000-8000-00000000dead');
  assert.equal(none.approved, false); assert.equal(none.reason, 'no_prospect');
}

// ── C: a creator a search found is a person's decision ───────────────────
// This is the on-conflict case of affiliate_portal_apply: an applicant who
// submits a found creator's profile URL can get their own address onto that
// unreviewed row. Auto-approval must still not act on it.
{
  const found = await prospect({ source: 'search', contact_email: 'stranger@example.com' });
  const out = await approve(found.id);
  assert.equal(out.approved, false, 'a prospect a search found is never auto-approved');
  assert.equal(out.reason, 'not_an_application');
  assert.equal(await one('select count(*)::int as n from public.affiliates where from_prospect_id = $1', [found.id]).then((r) => r.n), 0);
}

// ── D: anything already decided ──────────────────────────────────────────
for (const status of ['rejected', 'suppressed', 'approved', 'invited']) {
  const p = await prospect({ status });
  const out = await approve(p.id);
  assert.equal(out.approved, false, `a ${status} prospect is left alone`);
  assert.equal(out.reason, 'already_decided');
}

// ── E: suppression, and an email that already has a record ───────────────
{
  await db.query("insert into public.suppressed (email) values ('no@example.com')");
  const sup = await prospect({ contact_email: 'no@example.com' });
  const out = await approve(sup.id);
  assert.equal(out.approved, false); assert.equal(out.reason, 'suppressed');

  await db.query(
    `insert into public.affiliates (company_entity_id, program_id, display_name, contact_email, status)
     values ($1, $2, 'Ended Partner', 'ended@example.com', 'terminated')`, [CO, PROG]);
  const dup = await prospect({ contact_email: 'Ended@example.com' });
  const dupOut = await approve(dup.id);
  assert.equal(dupOut.approved, false, 'an ended partner is not re-invited by a form');
  assert.equal(dupOut.reason, 'already_an_affiliate');
  const noEmail = await prospect({ contact_email: null });
  assert.equal((await approve(noEmail.id)).reason, 'no_email');
}

// ── F: the payout-detail ask, claimed once ───────────────────────────────
const joined = async (programId, email, days, payoutEmail = null) => {
  const a = await one(
    `insert into public.affiliates (company_entity_id, program_id, display_name, contact_email, status, terms_accepted_at)
     values ($1, $2, 'Rep', $3, 'active', now() - ($4 || ' days')::interval) returning id`,
    [CO, programId, email, String(days)]);
  if (payoutEmail) {
    await db.query('insert into public.affiliate_payout_accounts (company_entity_id, affiliate_id, payout_email) values ($1,$2,$3)',
      [CO, a.id, payoutEmail]);
  }
  return a.id;
};
{
  const due = await joined(PROG, 'due@example.com', 5);
  const tooNew = await joined(PROG, 'new@example.com', 1);
  const hasAccount = await joined(PROG, 'paid@example.com', 5, 'paid@paypal.com');
  const byHand = await joined(PROG_MANUAL, 'hand@example.com', 5);

  const first = await rows('select * from public.affiliate_claim_payout_detail_asks(50)');
  assert.deepEqual(first.map((r) => r.contact_email), ['due@example.com'],
    'only the rep who joined over three days ago, on a PayPal program, with no payout email');
  assert.equal(first[0].brand, 'Test Brand');
  assert.equal(first[0].program_name, 'Starter');
  const second = await rows('select * from public.affiliate_claim_payout_detail_asks(50)');
  assert.equal(second.length, 0, 'the ask is claimed, so a re-run asks nobody twice');
  assert.ok((await one('select payout_ask_at from public.affiliates where id = $1', [due])).payout_ask_at,
    'the claim is stamped on the rep');
  for (const [id, why] of [[tooNew, 'inside three days'], [hasAccount, 'already has a payout email'], [byHand, 'paid by hand']]) {
    assert.equal((await one('select payout_ask_at from public.affiliates where id = $1', [id])).payout_ask_at, null,
      `a rep ${why} is not asked`);
  }
  // A rep with an empty payout email row still owes one.
  const blank = await joined(PROG, 'blank@example.com', 9, null);
  await db.query('insert into public.affiliate_payout_accounts (company_entity_id, affiliate_id, payout_email) values ($1,$2,$3)',
    [CO, blank, '']);
  const third = await rows('select * from public.affiliate_claim_payout_detail_asks(50)');
  assert.deepEqual(third.map((r) => r.contact_email), ['blank@example.com'],
    'a payout account with no address on it is still missing');
}

// The mail kind the ask is recorded under exists now.
{
  await db.query("insert into public.affiliate_notifications (company_entity_id, kind) values ($1, 'payout_details_request')", [CO]);
  await assert.rejects(
    db.query("insert into public.affiliate_notifications (company_entity_id, kind) values ($1, 'something_else')", [CO]),
    'an unknown notification kind is still refused');
}

// ── G: service role only ─────────────────────────────────────────────────
for (const fn of ['public.affiliate_portal_auto_approve(uuid, uuid)', 'public.affiliate_claim_payout_detail_asks(integer)']) {
  for (const role of ['anon', 'authenticated']) {
    const r = await one('select has_function_privilege($1, $2, $3) as ok', [role, fn, 'execute']);
    assert.equal(r.ok, false, `${role} must not execute ${fn}`);
  }
  const svc = await one('select has_function_privilege($1, $2, $3) as ok', ['service_role', fn, 'execute']);
  assert.equal(svc.ok, true, `service_role executes ${fn}`);
}

// ── H: the production verify predicates, verbatim ────────────────────────
{
  // Base file PLUS the fragments (20261207210000 froze the base): reading only
  // the base file would never again hold a new check, so this would pass by
  // looking at the wrong text.
  const verify = readSharedText('verify');
  const block = verify.split('-- ── Affiliate joining without a person in the middle (20261207200000)')[1];
  assert.ok(block, 'the verify block for this migration is there');
  const stmt = `select${block.split('\nselect')[1].split(';')[0]};`;
  const out = await one(stmt);
  assert.equal(out.affiliate_join_automation, 'ok', `verify_v2_schema says: ${out.affiliate_join_automation}`);
}

console.log('affiliate-join-automation-database: all checks passed');
