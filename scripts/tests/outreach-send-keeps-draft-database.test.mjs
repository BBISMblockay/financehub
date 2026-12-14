// scripts/tests/outreach-send-keeps-draft-database.test.mjs
//
// 20261214235000 on real PostgreSQL (PGlite): the membership the sign-up mint
// creates for an outreach message no longer closes THAT message as "already
// an affiliate" (live 2026-12-14: a SILO outreach email vanished as Joined
// before the mailbox was called), while every other close still happens; and
// the one draft the bug closed is reopened only when nothing was sent and the
// link was never used.
//
// The migration runs verbatim, twice (the post-merge rebuild re-runs it). The
// tables are a fixture with the live columns the two functions touch.
//
// Mutations (CI runs each and requires the suite to FAIL):
//   OUTREACH_CLOSE_MUTATION=noskip      the close rule ignores the mint's prospect
//   OUTREACH_CLOSE_MUTATION=noflag      the mint never says which prospect
//   OUTREACH_CLOSE_MUTATION=noreset     the mint leaves its flag set
//   OUTREACH_CLOSE_MUTATION=repairused  the repair reopens a draft whose link was used
//
// Run:  (cd scripts/tests/finance-db && npm install) && node scripts/tests/outreach-send-keeps-draft-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.OUTREACH_CLOSE_MUTATION || '';
const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); throw err; }
}

const CO = '00000000-0000-0000-0000-00000000000a';
const P1 = '20000000-0000-0000-0000-000000000001';
const P2 = '20000000-0000-0000-0000-000000000002';
const X = (n) => `30000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`; // prospects
const D = (n) => `40000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`; // drafts
const T = (n) => `50000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`; // tokens

await db.exec(`
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create function affiliate_contact_key(e text) returns text language sql immutable as $$ select nullif(lower(btrim(coalesce(e, ''))), '') $$;
create function affiliate_manager_scoped() returns boolean language sql as $$ select false $$;
create function affiliate_visible_program(p uuid) returns boolean language sql as $$ select true $$;

create table affiliate_prospects(id uuid primary key, company_entity_id uuid, program_id uuid, display_name text,
  handle text, platform text, profile_url text, contact_email text, status text, affiliate_id uuid, updated_at timestamptz);
create table affiliates(id uuid primary key default gen_random_uuid(), company_entity_id uuid, program_id uuid,
  display_name text, contact_email text, platform text, handle text, profile_url text, status text,
  from_prospect_id uuid, created_by uuid, changed_by uuid, terms_accepted_at timestamptz, updated_at timestamptz);
create table affiliate_access_tokens(id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  first_used_at timestamptz, revoked_at timestamptz);
create function affiliate_issue_access_token(c uuid, p uuid, k text, h text, e timestamptz, a uuid, x uuid, actor uuid)
  returns uuid language sql as $$ insert into public.affiliate_access_tokens(company_entity_id) values (c) returning id $$;
create table affiliate_outreach_drafts(id uuid primary key, company_entity_id uuid, program_id uuid, prospect_id uuid,
  channel text, recipient_email text, state text, outcome_note text, token_id uuid,
  sent_marked_at timestamptz, sent_evidence text, updated_at timestamptz default now());

-- The live close rule (20261124140000) and its trigger: the bug as shipped.
create function affiliate_outreach_close_when_joined() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_key text := public.affiliate_contact_key(new.contact_email);
begin
  if new.status not in ('invited','pending_terms','active','paused') then return null; end if;
  update public.affiliate_outreach_drafts d set state = 'signed_up',
         outcome_note = coalesce(nullif(btrim(coalesce(d.outcome_note, '')), ''), 'closed: already an affiliate of this brand'), updated_at = now()
   where d.company_entity_id = new.company_entity_id and d.state in ('draft','approved','exported')
     and ((new.from_prospect_id is not null and d.prospect_id = new.from_prospect_id)
       or (v_key is not null and public.affiliate_contact_key(d.recipient_email) = v_key));
  return null;
end $$;
create trigger affiliate_outreach_close_when_joined_trg after insert or update of status, contact_email, from_prospect_id
  on affiliates for each row execute function affiliate_outreach_close_when_joined();

-- What the bug left on production: closed while being sent, link unused.
insert into affiliate_prospects(id, company_entity_id, program_id, display_name, contact_email, status)
  values ('${X(9)}', '${CO}', '${P1}', 'Hit', 'hit@x.invalid', 'invited'),
         ('${X(8)}', '${CO}', '${P1}', 'Used', 'used@x.invalid', 'invited');
insert into affiliates(company_entity_id, program_id, contact_email, status, from_prospect_id)
  values ('${CO}', '${P1}', 'other@x.invalid', 'invited', null);
insert into affiliate_access_tokens(id, company_entity_id, first_used_at) values ('${T(9)}', '${CO}', null), ('${T(8)}', '${CO}', now());
insert into affiliate_outreach_drafts(id, company_entity_id, program_id, prospect_id, channel, recipient_email, state, outcome_note, token_id, updated_at)
  values ('${D(9)}', '${CO}', '${P1}', '${X(9)}', 'email', 'hit@x.invalid', 'signed_up', 'closed: already an affiliate of this brand', '${T(9)}', now()),
         ('${D(8)}', '${CO}', '${P1}', '${X(8)}', 'email', 'used@x.invalid', 'signed_up', 'closed: already an affiliate of this brand', '${T(8)}', now());
alter table affiliates disable trigger affiliate_outreach_close_when_joined_trg;
insert into affiliates(company_entity_id, program_id, contact_email, status, from_prospect_id)
  values ('${CO}', '${P1}', 'hit@x.invalid', 'invited', '${X(9)}'), ('${CO}', '${P1}', 'used@x.invalid', 'invited', '${X(8)}');
alter table affiliates enable trigger affiliate_outreach_close_when_joined_trg;
`);

let sql = await readFile(new URL('../../supabase/migrations/20261214235000_outreach_send_keeps_its_draft.sql', import.meta.url), 'utf8');
const MUTS = {
  noskip: ["     and (v_minting is null or d.prospect_id::text <> v_minting)\n", ''],
  noflag: ["  perform set_config('silo.outreach_minting_prospect', v_p.id::text, true);\n", ''],
  noreset: ["  perform set_config('silo.outreach_minting_prospect', '', true);\n", ''],
  repairused: ["     and t.first_used_at is null and t.revoked_at is null\n", "     and t.revoked_at is null\n"],
};
if (MUT) {
  const m = MUTS[MUT];
  if (!m) { console.error(`unknown mutation ${MUT}`); process.exit(2); }
  if (!sql.includes(m[0])) { console.error(`mutation ${MUT}: pattern missing -- stale, not caught`); process.exit(2); }
  sql = sql.replace(m[0], m[1]);
}
await db.exec(sql);

const one = async (q, p = []) => (await db.query(q, p)).rows[0];

await check('the repair reopens the draft the bug closed and revokes its unused link', async () => {
  const d = await one(`select state, token_id, outcome_note from affiliate_outreach_drafts where id = $1`, [D(9)]);
  assert.deepEqual([d.state, d.token_id, d.outcome_note], ['approved', null, null]);
  const t = await one(`select revoked_at from affiliate_access_tokens where id = $1`, [T(9)]);
  assert.ok(t.revoked_at, 'the old link can no longer be used');
});

await check('a draft whose link was already used stays closed', async () => {
  const d = await one(`select state from affiliate_outreach_drafts where id = $1`, [D(8)]);
  assert.equal(d.state, 'signed_up');
});

await db.exec(sql); // the post-merge rebuild runs it again

await check('applying twice changes nothing more', async () => {
  const d = await one(`select state from affiliate_outreach_drafts where id = $1`, [D(9)]);
  assert.equal(d.state, 'approved');
});

// Fresh people for the rule itself.
await db.exec(`
insert into affiliate_prospects(id, company_entity_id, program_id, display_name, contact_email, status) values
  ('${X(1)}', '${CO}', '${P1}', 'Rosa', 'rosa@x.invalid', 'approved'),
  ('${X(2)}', '${CO}', '${P2}', 'Rosa', 'rosa@x.invalid', 'approved'),
  ('${X(3)}', '${CO}', '${P1}', 'Lee',  'lee@x.invalid',  'approved'),
  ('${X(4)}', '${CO}', '${P1}', 'Mia',  'mia@x.invalid',  'approved');
insert into affiliate_outreach_drafts(id, company_entity_id, program_id, prospect_id, channel, recipient_email, state) values
  ('${D(1)}', '${CO}', '${P1}', '${X(1)}', 'email', 'rosa@x.invalid', 'approved'),
  ('${D(2)}', '${CO}', '${P2}', '${X(2)}', 'email', 'rosa@x.invalid', 'approved'),
  ('${D(3)}', '${CO}', '${P1}', '${X(3)}', 'email', 'lee@x.invalid',  'approved'),
  ('${D(4)}', '${CO}', '${P1}', '${X(4)}', 'email', 'mia@x.invalid',  'approved');
`);

await check('minting a link for a message leaves that message open', async () => {
  await db.query(`select public.affiliate_outreach_mint_signup($1, $2, $3, $4, null)`, [CO, P1, X(1), 'rosa@x.invalid']);
  const d = await one(`select state from affiliate_outreach_drafts where id = $1`, [D(1)]);
  assert.equal(d.state, 'approved', 'the message being sent is not "already an affiliate"');
  const a = await one(`select status from affiliates where from_prospect_id = $1`, [X(1)]);
  assert.equal(a.status, 'invited', 'and the membership is still made');
});

await check('the same person’s message in another program still closes', async () => {
  const d = await one(`select state, outcome_note from affiliate_outreach_drafts where id = $1`, [D(2)]);
  assert.equal(d.state, 'signed_up');
});

await check('a membership made by hand still closes that prospect’s message', async () => {
  await db.query(`insert into affiliates(company_entity_id, program_id, contact_email, status, from_prospect_id) values ($1, $2, 'lee@x.invalid', 'invited', $3)`, [CO, P1, X(3)]);
  const d = await one(`select state from affiliate_outreach_drafts where id = $1`, [D(3)]);
  assert.equal(d.state, 'signed_up');
});

await check('the mint’s exemption ends with the mint, inside the same transaction', async () => {
  await db.exec('begin');
  await db.query(`select public.affiliate_outreach_mint_signup($1, $2, $3, $4, null)`, [CO, P1, X(4)/* fresh */, 'mia@x.invalid']);
  // Mia then joins in the same transaction: now she IS an affiliate, so her
  // open message closes.
  await db.query(`update affiliates set status = 'active' where from_prospect_id = $1`, [X(4)]);
  const d = await one(`select state from affiliate_outreach_drafts where id = $1`, [D(4)]);
  await db.exec('commit');
  assert.equal(d.state, 'signed_up');
});

console.log(`\noutreach-send-keeps-draft: ${passed} passed`);
