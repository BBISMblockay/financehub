// scripts/tests/affiliate-studio-database.test.mjs
//
// Affiliate Studio's database (20261110083000, 084000, 085000, 086000, 190000) on real
// PostgreSQL (PGlite). Every migration is EXECUTED verbatim, twice, because
// apply_all_post_merge.sql re-runs them. Supabase's default grants are
// emulated BEFORE the migrations run, so every revoke they rely on is tested
// rather than assumed.
//
// What this proves, by section:
//   A  tenant isolation: company A never reads or writes company B's rows
//   B  authority: read / manage / money are three different gates
//   C  link tokens are invisible to every client role, and the portal
//      functions are service-role only
//   D  suppression outranks outreach approval, with one normalisation
//   E  outreach "sent" cannot be recorded without a person and evidence
//   F  one code cannot earn for two affiliates over overlapping dates
//   G  attribution: precedence, windows, grace, currency, unmeasured refunds,
//      cancelled orders, case folding, zero-decimal currency, business-day
//      timezone, idempotence, and no cross-program takeover
//   H  accrual: percent and fixed, idempotent, refund adjustments (including
//      after payout), inactive affiliates, unknown bases, append-only ledger
//   I  period approval is the money gate, enforced by trigger
//   J  payouts: refund hold, review gate, single claim per entry, manual-only
//      payment recording, void releases claims, negative balances
//   P  pay on links: off by default, the visit names the rep, a code outranks
//      a link, one commission per order, the tie rule, and turning it off
//   K  the affiliate portal: unknown/expired tokens, stale terms, idempotent
//      acceptance, statement contains no order ids, open vs invite-only
//      intake, suppression on applications, cross-company token minting
//
// Mutations (CI runs each and requires the suite to FAIL):
//   AFFILIATE_DB_MUTATION=anyemail      the brand menu matches records on any email, not the one on file
//   AFFILIATE_DB_MUTATION=mailedonly    the brand menu answers a portal token its requester holds
//   AFFILIATE_DB_MUTATION=boundaddress  a mailed token follows a later edit of its affiliate's address
//   AFFILIATE_DB_MUTATION=rls           RLS left off affiliate_attributions
//   AFFILIATE_DB_MUTATION=pausedclaim   a paused affiliate can claim a launch
//   AFFILIATE_DB_MUTATION=anylaunch     an affiliate can claim another program's launch
//   AFFILIATE_DB_MUTATION=anyorders     the order list is the program's, not the affiliate's
//   AFFILIATE_DB_MUTATION=autoshareflag a launch is shared into a program that turned sharing off
//   AFFILIATE_DB_MUTATION=autosharepast a launch that already happened is shared
//   AFFILIATE_DB_MUTATION=autosharecrossco a launch is shared into another company's program
//   AFFILIATE_DB_MUTATION=autoshareagain editing a launch brings back one that was unshared
//   AFFILIATE_DB_MUTATION=autoshareproduct adding a product to an unshared launch shares it again
//   AFFILIATE_DB_MUTATION=autosharefails a failed share fails the launch save
//   AFFILIATE_DB_MUTATION=addproggate  anyone in the company can add an affiliate to another program
//   AFFILIATE_DB_MUTATION=addprogco    add to program takes a person from another company
//   AFFILIATE_DB_MUTATION=seedgate      anyone in the company can approve a product request
//   AFFILIATE_DB_MUTATION=seedcountsseed the seed order counts toward its own goal
//   AFFILIATE_DB_MUTATION=seedrefund    a sale counts before its refund window has passed
//   AFFILIATE_DB_MUTATION=seedanyproduct sales of other products count toward the goal
//   AFFILIATE_DB_MUTATION=seedotheraff  another affiliate's sales count toward the goal
//   AFFILIATE_DB_MUTATION=seedtwice     the payback can be written twice
//   AFFILIATE_DB_MUTATION=seedprorate   an order's refund is prorated across its products
//   AFFILIATE_DB_MUTATION=seedrefunded  a refunded or cancelled seed order still pays back
//   AFFILIATE_DB_MUTATION=seedpaystored the payback ignores a partial refund of the seed order
//   AFFILIATE_DB_MUTATION=seednullrefund a seed order whose refunds were never measured is paid back
//   AFFILIATE_DB_MUTATION=seedmixedguess a refund on a mixed cart is read as this product's refund
//   AFFILIATE_DB_MUTATION=seedlaunchok  a launch's products can be claimed at the seeding price
//   AFFILIATE_DB_MUTATION=seednopathok  a product with no store path can be claimed, and its code never made
//   AFFILIATE_DB_MUTATION=company       programs select policy without the company filter
//   AFFILIATE_DB_MUTATION=gate          can_manage_affiliate_programs() is true for anyone
//   AFFILIATE_DB_MUTATION=closedprogrampays a closed or paused program accrues a new commission
//   AFFILIATE_DB_MUTATION=closedkeepsorder  a program that cannot pay keeps an order a live program could credit
//   AFFILIATE_DB_MUTATION=takeoverpaid      a row with money on it changes program
//   AFFILIATE_DB_MUTATION=closednoreversal  a refund on a closed program's order is never taken back
//   AFFILIATE_DB_MUTATION=anyagerate    an old order's refund is re-priced at today's rate
//   AFFILIATE_DB_MUTATION=anyageup      re-reading a credited order can add commission
//   AFFILIATE_DB_MUTATION=anyageactive  a refund on a retired code's order is never taken back
//   AFFILIATE_DB_MUTATION=sendrecheck   a refund after approval does not stop a PayPal send
//   AFFILIATE_DB_MUTATION=retryrecheck  Retry posts an unconfirmed attempt after a refund landed
//   AFFILIATE_DB_MUTATION=exportrecheck a refund after approval does not keep a payout out of an export
//   AFFILIATE_DB_MUTATION=portalrevoke  a new portal link kills the one just handed out
//   AFFILIATE_DB_MUTATION=termsfilebump a new agreement file is not a new terms version
//   AFFILIATE_DB_MUTATION=termsfilegate anyone in the company may upload an agreement
//   AFFILIATE_DB_MUTATION=moneygate     period approval accepts the manager gate
//   AFFILIATE_DB_MUTATION=uniqueorder   attributions are not unique per order
//   AFFILIATE_DB_MUTATION=crossprogram  a second program's run takes over an order
//   AFFILIATE_DB_MUTATION=appendonly    the ledger append-only trigger is gone
//   AFFILIATE_DB_MUTATION=evidence      "sent" no longer needs evidence
//   AFFILIATE_DB_MUTATION=suppression   suppressed recipients can be approved
//   AFFILIATE_DB_MUTATION=emailscope   a program-scoped manager may move a creator through programs they were not given
//   AFFILIATE_DB_MUTATION=stopblocked  recording "they asked to stop" is refused by the list it just wrote to
//   AFFILIATE_DB_MUTATION=tokenread     authenticated may read token hashes
//   AFFILIATE_DB_MUTATION=clamp         a refund larger than the subtotal goes negative
//   AFFILIATE_DB_MUTATION=hold          positive entries are payable inside the refund hold
//   AFFILIATE_DB_MUTATION=manualonly    a non-manual payout can be recorded as paid
//   AFFILIATE_DB_MUTATION=minor         zero-decimal currencies are multiplied by 100
//   AFFILIATE_DB_MUTATION=overlap       one code may earn for two affiliates at once
//   AFFILIATE_DB_MUTATION=staleterms    acceptance of a superseded terms version
//   AFFILIATE_DB_MUTATION=portalgrant   authenticated may execute a portal function
//   AFFILIATE_DB_MUTATION=periodguard   a manager may approve a period with a plain UPDATE
//   AFFILIATE_DB_MUTATION=claimonce     one ledger entry may be claimed by two payouts
//   AFFILIATE_DB_MUTATION=termsbump     editing the terms text keeps the old version number
//   AFFILIATE_DB_MUTATION=normalize     a suppression is stored exactly as typed
//   Review cycle 1 of #1177:
//   AFFILIATE_DB_MUTATION=cancelreverse cancelled orders are skipped again, so no reversal
//   AFFILIATE_DB_MUTATION=cancelretired a cancelled order whose code was retired keeps its commission
//   AFFILIATE_DB_MUTATION=inactiveneg   a paused affiliate's refunds are skipped
//   AFFILIATE_DB_MUTATION=stalepayout   a draft built before a refund can be approved
//   AFFILIATE_DB_MUTATION=periodinsert  a period may be inserted already approved
//   AFFILIATE_DB_MUTATION=periodreopen  an approved period may be reopened
//   AFFILIATE_DB_MUTATION=samecompany   references are not tied to one company
//   AFFILIATE_DB_MUTATION=applyoverwrite an application replaces a reviewed email
//   AFFILIATE_DB_MUTATION=exportconfirm the export confirms payouts that are no longer approved
//   AFFILIATE_DB_MUTATION=managedco     the staff gate returns the company without judging it
//   AFFILIATE_DB_MUTATION=moneylock     accrual takes no program lock
//   PayPal payouts (20261113050000):
//   AFFILIATE_DB_MUTATION=connread      a client role may read the company's PayPal credentials
//   AFFILIATE_DB_MUTATION=payoutsecret  the status view discloses client_secret
//   AFFILIATE_DB_MUTATION=sendinflight  a payout already in flight may be sent again
//   AFFILIATE_DB_MUTATION=sendunknown   an attempt that never answered may be retried blind
//   AFFILIATE_DB_MUTATION=unclaimedpaid an unclaimed payment is recorded as paid
//   AFFILIATE_DB_MUTATION=terminalrewrite a later poll may rewrite a terminal attempt
//   AFFILIATE_DB_MUTATION=sendtenant    a payout belonging to another company may be sent
//   AFFILIATE_DB_MUTATION=sendgrant     authenticated may execute the send functions
//   AFFILIATE_DB_MUTATION=linkalways    link credit ignores the program's setting
//   AFFILIATE_DB_MUTATION=linktakescode the link pass overwrites a coded order's row
//   AFFILIATE_DB_MUTATION=linknowindow  a visit of any age earns on the order
//   AFFILIATE_DB_MUTATION=linktie       two reps' links are no longer refusable
//   AFFILIATE_DB_MUTATION=linkanyprogram another program's code earns in this one
//   AFFILIATE_DB_MUTATION=linknosweep   the refund sweeps never see a link credit
//   AFFILIATE_DB_MUTATION=linkanyutm    any campaign of that name earns, whatever
//                                       source or medium carried the visit
//   AFFILIATE_DB_MUTATION=linkselfpay   a rep earns on their own purchase
//   AFFILIATE_DB_MUTATION=linkindexdrift the index no longer matches the filter,
//                                       so the pass reads every order again
//   AFFILIATE_DB_MUTATION=linkhardfail  a broken link pass takes code
//                                       commissions down with it
//   AFFILIATE_DB_MUTATION=voidinflight a payout with an attempt in flight may still be voided
//   AFFILIATE_DB_MUTATION=voidlock    voiding does not serialise against the send claim
//   AFFILIATE_DB_MUTATION=sandboxpaid a sandbox result marks a real payout paid
//   AFFILIATE_DB_MUTATION=sandboxblock a sandbox attempt blocks the real payment
//   AFFILIATE_DB_MUTATION=recordlock  the attempt is judged without being locked
//   AFFILIATE_DB_MUTATION=joinopen    a recruiting draft stays open for somebody who joined
//   AFFILIATE_DB_MUTATION=joinemail   only the prospect the membership came from is matched
//   AFFILIATE_DB_MUTATION=joinended   only a terminated membership closes outreach
//   AFFILIATE_DB_MUTATION=joinguard   closing a draft is treated as a decision to contact them
//   AFFILIATE_DB_MUTATION=joinscope   the close reaches a program the caller was never given
//   AFFILIATE_DB_MUTATION=joincast    the drift check throws instead of naming the migration to run
//   The 2026-12-04 audit fixes (20261204090000):
//   AFFILIATE_DB_MUTATION=autopaid     a payout the Friday run approved cannot be recorded as paid
//   AFFILIATE_DB_MUTATION=autopaygate  a program manager may switch automatic payouts on
//   AFFILIATE_DB_MUTATION=ratelock     editing a rate re-prices orders already credited
//   AFFILIATE_DB_MUTATION=pausewindow  orders placed during a pause are paid after the resume
//   AFFILIATE_DB_MUTATION=pausewrite   the pause record can be written by hand
//   AFFILIATE_DB_MUTATION=ledgerowner  a refund is charged to the rep the order moved to (accrual)
//   AFFILIATE_DB_MUTATION=ledgerownerrefresh  the same, on the nightly re-read of older orders

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.AFFILIATE_DB_MUTATION || '';
// A mutation may also break verify_v2_schema.sql itself: readVerify() applies
// it, so a check that is supposed to diagnose a missing migration can be
// proved to do that and not to throw.
let verifyPatch = null;
const readVerify = async () => {
  const text = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  return verifyPatch ? text.split(verifyPatch[0]).join(verifyPatch[1]) : text;
};
const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (err) {
    console.error(`FAIL ${name}\n  ${err?.message || err}`);
    throw err;
  }
}

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const U = {
  ownerA:  '10000000-0000-0000-0000-000000000001',
  mgrA:    '10000000-0000-0000-0000-000000000002',
  memberA: '10000000-0000-0000-0000-000000000003',
  finA:    '10000000-0000-0000-0000-000000000004',
  ownerB:  '10000000-0000-0000-0000-000000000005',
  mgrAB:   '10000000-0000-0000-0000-000000000006',
};

// ── Fixture: only auth/company plumbing and shopify_orders. Everything
// Affiliate Studio comes from the repository SQL. ─────────────────────────
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
-- The MCP/API role. Production has it, and the verify blocks ask whether it
-- can call a portal function, so it must exist here or the check errors.
create role silo_integration;
create schema auth;
-- Storage as Supabase has it, for the agreement bucket's policies (20261119010000).
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as
  $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
-- The resolver reads auth.role() to tell a cron run from a person's run
-- (20261117040000). Postgres has no such function; Supabase's GUC does, so
-- the stub reads the same place, and the tests act as a person throughout.
create function auth.role() returns text language sql stable as
  $$ select coalesce(nullif(current_setting('test.role', true), ''), 'authenticated') $$;
create function gen_random_uuid() returns uuid language sql as
  $$ select md5(random()::text || clock_timestamp()::text)::uuid $$;
create table entities(id uuid primary key, title text);
create table profiles(id uuid primary key, email text, is_active boolean not null default true,
  role text, department text, active_company_id uuid);
create table entity_memberships(entity_id uuid, user_id uuid, role text);
create function active_company_id() returns uuid language sql stable security definer as
  $$ select active_company_id from profiles where id = auth.uid() $$;
create function is_exec_or_owner() returns boolean language sql stable security definer as $$
  select exists (select 1 from profiles p
    left join entity_memberships em on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid() and p.is_active
      and (case when em.role is not null then em.role = 'owner_admin' else p.role = 'owner' end))
$$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
-- Where a program's links open. The real one (20261117030000) prefers the
-- program's own store and needs columns three store migrations add, and those
-- pull in the whole API-grant subsystem; the portal feed only needs an answer,
-- and which store it is belongs to that migration's own tests.
create function affiliate_program_store_url(p_company uuid, p_program uuid) returns text
  language sql stable security definer as $$
  select 'https://fixture.example' where p_company is not null and p_program is not null $$;
create function refresh_chat_schema_catalog() returns void language sql as $$ select $$;
create table company_settings(company_entity_id uuid primary key, business_timezone text);
create function silo_company_timezone(p uuid) returns text language sql stable security definer as
  $$ select coalesce((select business_timezone from company_settings where company_entity_id = p), 'America/Los_Angeles') $$;
create table shopify_orders (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null, connection_id uuid, shop_domain text not null,
  order_id text not null, order_number text, source_name text, financial_status text,
  fulfillment_status text, cancelled_at timestamptz, cancel_reason text,
  customer_id text, customer_email text, customer_name text, currency text,
  subtotal_price numeric not null default 0, total_discounts numeric not null default 0,
  total_tax numeric not null default 0, total_shipping numeric not null default 0,
  total_price numeric not null default 0, tags text, location_id text,
  line_item_count integer not null default 0, shopify_created_at timestamptz,
  shopify_processed_at timestamptz, shopify_updated_at timestamptz,
  synced_at timestamptz, sync_batch_id text, created_at timestamptz not null default now(),
  unique (shop_domain, order_id)
);
alter table shopify_orders enable row level security;
create policy shopify_orders_active_select on shopify_orders for select to authenticated
  using (company_entity_id = active_company_id());
-- The live job-type constraint, spelled as production spells it: an ARRAY of
-- literals, which is what the migration's append parses.
create table sync_jobs (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  job_type text not null, status text,
  constraint sync_jobs_job_type_check check (job_type = any (array['shopify'::text, 'klaviyo'::text])));
-- The store the portal builds an affiliate's links against. Only the four
-- columns affiliate_portal_feed() reads.
create table shopify_connections (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  shop_domain text not null, is_active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table shopify_connections enable row level security;
-- The attribution evidence the Attribution module collects (20261007014722),
-- only the columns the link-credit pass reads (20261204040000). The journey
-- itself is Shopify's, stored verbatim.
create table shopify_attribution_orders (
  company_entity_id uuid not null, connection_id uuid not null,
  order_id text not null, evidence jsonb not null,
  fetched_at timestamptz not null default now(),
  primary key (connection_id, order_id)
);
alter table shopify_attribution_orders enable row level security;
-- The launch calendar and a launch's products, only the columns the
-- auto-share triggers read (20261113080000). Any member of the company may
-- save a launch, which is the point: sharing must not need affiliate rights.
create table launch_calendar (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  title text, launch_date date, launch_image_url text, landing_page_url text
);
alter table launch_calendar enable row level security;
create policy launch_calendar_rw on launch_calendar for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());
create table launch_product_readiness (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  launch_id uuid not null references launch_calendar(id) on delete cascade, product_title text
);
alter table launch_product_readiness enable row level security;
-- An order's lines, only the columns product seeding reads (20261113093000).
create table shopify_order_lines (
  id bigint generated by default as identity primary key, company_entity_id uuid not null,
  shop_domain text, order_id text not null, title text, quantity integer not null default 1,
  price numeric not null default 0, discount_allocated numeric
);
create policy launch_product_readiness_rw on launch_product_readiness for all to authenticated
  using (company_entity_id = active_company_id()) with check (company_entity_id = active_company_id());
-- Supabase's own defaults: every client role is granted everything on every
-- table. The migrations must revoke what they mean to withhold.
grant all on all tables in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
`);

// ── The migrations, with this run's mutation applied ──────────────────────
const files = {
  orders: '20261110083000_shopify_order_discount_codes.sql',
  core: '20261110084000_affiliate_studio.sql',
  ledger: '20261110085000_affiliate_studio_ledger.sql',
  portal: '20261110086000_affiliate_portal.sql',
  feed: '20261110150000_affiliate_portal_feed.sql',
  brands: '20261110190000_affiliate_portal_brands.sql',
  photo: '20261111020000_affiliate_rep_photo_outreach_message.sql',
  // Last, like production: it reads pg_constraint and attaches the composite
  // twins to whatever single-column affiliate references exist by then, so it
  // has to see every table above. affiliate_feed_items (feed, above) is the
  // one 20261110086000's DO block never covered, which is why this exists.
  twins: '20261111181000_affiliate_same_company_twins_function.sql',
  // The partial index the order -> code match depends on (20261112220000).
  // It is in this list because check N1 runs the production "Affiliate
  // Studio" verify block against this schema, and that block fails MISSING
  // without the index -- which is the point: a database without it cannot
  // match an affiliate order inside the 8s statement timeout.
  matchindex: '20261112220000_affiliate_order_match_index.sql',
  // The first payout rail that actually sends money (20261113050000).
  paypal: '20261113050000_affiliate_paypal_payouts.sql',
  // Affiliates claim a launch, and read their own orders (20261113070000).
  // Last, as in production: its tail CALLS attach_affiliate_same_company_twins(),
  // so the function 20261111181000 creates has to exist first.
  claims: '20261113070000_affiliate_launch_claims_and_orders.sql',
  // A launch shares itself (20261113080000). After claims: it writes the
  // parent_source_id column claims adds, and its tail calls the twins function.
  autoshare: '20261113080000_affiliate_auto_share_launches.sql',
  // Product seeding (20261113093000).
  seeding: '20261113093000_affiliate_product_seeding.sql',
  // The sweep, corrected on review (20261113220000): refunds per product,
  // the seed order re-read before the payback.
  seedsweep: '20261113220000_affiliate_seed_sweep_refunds.sql',
  // A shared launch follows a date change (20261117200000). Only its trigger
  // function is applied here; the rest of that file is tested elsewhere.
  follow: '20261117200000_affiliate_creator_codes.sql',
  // One affiliate per company, added to more programs (20261118010000).
  addprog: '20261118010000_affiliate_add_to_program.sql',
  // The agreement as a PDF (20261119010000).
  termsfile: '20261119010000_affiliate_terms_file.sql',
  // Portal links stay live; only sign-up links are one-at-a-time (20261119020000).
  portallinks: '20261119020000_affiliate_portal_links_stay_live.sql',
  // A refund after approval stops the send and the export (20261119030000).
  recheck: '20261119030000_affiliate_payout_recheck_reductions.sql',
  // Refunds on credited orders of any age, and on retired codes (20261119040000).
  anyage: '20261119040000_affiliate_refunds_any_age.sql',
  // Where turning an ended code off in Shopify is recorded (20261119050000).
  shopifyend: '20261119050000_affiliate_codes_shopify_end.sql',
  // Why an order's earnings are pending, approved or paid (20261119060000).
  orderstate: '20261119060000_affiliate_portal_order_state.sql',
  // Earnings, payouts and PayPal addresses are finance-only reads (20261119070000).
  financereads: '20261119070000_affiliate_finance_reads.sql',
  // A product the company shared is seeded without a second approval (20261120030000).
  sharedseed: '20261120030000_affiliate_seed_shared_auto.sql',
  // Creators submit the posts they made (20261117050000); the scope migration
  // narrows its read, so its table has to exist here.
  content: '20261117050000_affiliate_content.sql',
  // Staff scoped to one program, and a share named for some creators (20261121210000).
  scope: '20261121210000_affiliate_program_scoped_access.sql',
  // One person, one payout address, one email (20261121230000).
  oneperson: '20261121230000_affiliate_one_person_one_paypal.sql',
  // The review fixes that followed both of those (20261124000000): the email
  // cascade asks whether the editor may make it, and recording an outcome is
  // no longer treated as a decision to contact.
  reviewfixes: '20261124000000_affiliate_scope_and_outreach_fixes.sql',
  // A live membership closes that person's open outreach (20261124140000).
  closejoin: '20261124140000_affiliate_outreach_close_when_joined.sql',
  // Drift gaps, and a PayPal payment that came back AFTER it succeeded
  // (20261201214000). It redefines affiliate_payout_send_record, so it is the
  // live body: every mutation of that function has to reach this file too.
  returns: '20261201214000_close_drift_gaps_and_payout_returns.sql',
  // Importing reps a brand already runs, with the codes those reps already
  // use (20261203030000): the column that says a code was TAKEN OVER rather
  // than made, the imported prospect source and its one-per-email index, and
  // the read-only history of what a code already took.
  repimport: '20261203030000_affiliate_rep_import.sql',
  // The three later definitions of affiliate_resolve_attributions, so the
  // resolver this suite runs is the one production runs: the loop's own
  // changes (20261110180000), per-program stores (20261117030000) and the
  // refund-after-payment notice (20261117040000). Without them the file
  // above would replace the FIRST version with a body built from the LAST,
  // and the adoption-instant rule would be tested against a resolver nobody
  // has. They come before repimport in the list below, which is where the
  // replacement belongs: last wins, exactly as in production.
  loop: '20261110180000_affiliate_loop.sql',
  progstores: '20261117030000_affiliate_program_stores.sql',
  refundnotice: '20261117040000_affiliate_store_refunds_paid_notice.sql',
  // Friday auto-pay (20261203080000): approved_automatically and the two
  // program columns the audit fixes below are about. Its own suite is
  // affiliate-autopay-database.test.mjs; here it is the schema underneath.
  autopay: '20261203080000_affiliate_autopay_and_adjustment_guard.sql',
  // The 2026-12-04 audit fixes (20261204090000). It re-states
  // affiliate_accrue_commissions, so it is that function's LIVE body and a
  // mutation of accrual has to reach this file. It PATCHES
  // affiliate_refresh_credited_orders in place, on top of whatever is there,
  // so a mutation of 20261119040000's body survives it.
  auditfixes: '20261204090000_affiliate_audit_fixes.sql',
  // Pay on links (20261204040000): the fifth and LAST definition of
  // affiliate_resolve_attributions, so it goes last in EXEC_ORDER below and
  // every mutation of the resolver body has to reach it.
  linkcredit: '20261204040000_affiliate_link_credit.sql',
  linkspeed: '20261204170000_affiliate_link_credit_speed.sql',
  // A program that is not active reverses but never accrues (20261210190000).
  // The SIXTH and last definition of affiliate_accrue_commissions, so it goes
  // last in EXEC_ORDER and every mutation of accrual has to reach it.
  closedreversals: '20261210190000_affiliate_closed_program_reversals.sql',
  // Seeding comes from the shared side of products only (20261210220000): it
  // patches affiliate_portal_seed_request in place, so it must run after
  // `sharedseed`, which carries that function's live body.
  seedsharedonly: '20261210220000_affiliate_seed_shared_products_only.sql',
};
const sql = {};
for (const [k, f] of Object.entries(files)) {
  sql[k] = await readFile(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8');
}
// Production's affiliate_autopay_runs carries the three program-scope
// triggers and its same-company twins (read live 2026-12-04; 20261204050000
// and a later sweep attached them). Here both
// sweeps run straight after the file, so the schema matches.
sql.autopay += '\nselect public.attach_affiliate_program_scope_triggers();\nselect public.attach_affiliate_same_company_twins();\n';
sql.follow = sql.follow.slice(sql.follow.indexOf('create or replace function public.affiliate_autoshare_launch_trg()'));
// A later migration that redefines the same function carries the live body,
// so a mutation must reach it too or it tests a body production never runs.
// The order the migrations are APPLIED in below, so `mutate` can reach a
// later file that re-states the same function.
const EXEC_ORDER = ['orders', 'core', 'ledger', 'portal', 'feed', 'brands', 'photo', 'loop', 'progstores', 'refundnotice', 'twins', 'matchindex', 'paypal', 'claims', 'autoshare', 'seeding', 'seedsweep', 'content', 'follow', 'addprog', 'termsfile', 'portallinks', 'recheck', 'anyage', 'shopifyend', 'orderstate', 'financereads', 'sharedseed', 'scope', 'oneperson', 'reviewfixes', 'closejoin', 'returns', 'repimport', 'autopay', 'linkcredit', 'linkspeed', 'auditfixes', 'closedreversals', 'seedsharedonly'];
function mutateLive(keys, from, to) {
  for (const k of keys) mutate(k, from, to);
}
// Every (from -> to) this run has already made somewhere. A mutation that
// names several files is then free to find its text already replaced by the
// propagation below, while a pattern that was never found anywhere still
// fails loudly -- which is the protection this assertion exists for.
const mutated = new Set();
function mutate(key, from, to) {
  if (!sql[key].includes(from)) {
    assert.ok(mutated.has(`${from}\u0000${to}`), `mutation ${MUT}: pattern not found in ${files[key]}`);
    return;
  }
  sql[key] = sql[key].split(from).join(to);
  mutated.add(`${from}\u0000${to}`);
  // A LATER file that carries the same text has the last word -- the applied
  // schema is the last definition, so mutating only the first file leaves the
  // guard intact and the mutation passes for the wrong reason. That is a real
  // trap here: 20261203030000 re-states affiliate_resolve_attributions() to
  // add the adoption-instant bound, so every mutation of that function's body
  // has to reach it too (the same rule the `returns` file carries for
  // affiliate_payout_send_record). Applied to each later file that holds it,
  // rather than listed by hand, so a new re-statement cannot be forgotten.
  for (const k of EXEC_ORDER.slice(EXEC_ORDER.indexOf(key) + 1)) {
    if (sql[k] && sql[k].includes(from)) sql[k] = sql[k].split(from).join(to);
  }
}
switch (MUT) {
  case '': break;
  // ── 20261204090000: the 2026-12-04 audit fixes ──
  case 'autopaid': mutate('auditfixes', '    or ((marked_paid_by is not null or approved_automatically)', '    or ((marked_paid_by is not null)'); break;
  case 'autopaygate': mutate('auditfixes', '  if v_changed and auth.uid() is not null\n', '  if false and auth.uid() is not null\n'); break;
  case 'ratelock': mutate('auditfixes', '        v_kind := v_first.rate_kind;\n        v_rate := v_first.rate_value;\n', ''); break;
  case 'pausewindow': mutate('auditfixes', '      if v_placed is not null and v_owner.not_earning_ranges @> v_placed then', '      if false then'); break;
  case 'pausewrite': mutate('auditfixes', '  new.not_earning_ranges := old.not_earning_ranges;\n  new.not_earning_since := old.not_earning_since;\n', ''); break;
  // ── 20261210190000: recording a closed program must not pay it ──
  case 'closedprogrampays': mutate('closedreversals', "    if coalesce(v_prog.status, 'closed') <> 'active' and v_delta > 0 then", '    if false then'); break;
  case 'closedkeepsorder': mutate('closedreversals', "    || ' or (v_prog.status = ''active'''", "    || ' or (v_prog.status = ''never-happens'''"); break;
  case 'takeoverpaid': mutate('closedreversals', "    || ' and l.attribution_id = affiliate_attributions.id)))';", "    || ' and false)))';"); break;
  case 'closednoreversal': mutate('closedreversals', "    if coalesce(v_prog.status, 'closed') <> 'active' and v_delta > 0 then", "    if coalesce(v_prog.status, 'closed') <> 'active' then"); break;
  case 'ledgerowner': mutate('auditfixes', '      v_aff := v_first.affiliate_id;\n', ''); break;
  // ── 20261210220000: seeding from the shared side of products only ──
  case 'seedlaunchok': mutate('seedsharedonly', "    || E'\\n       and f.parent_source_id is null'\n", ''); break;
  case 'seednopathok': mutate('seedsharedonly', "    || E'\\n       and f.product_path is not null;';", "    || E'\\n       and 1 = 1;';"); break;
  case 'ledgerownerrefresh': mutate('auditfixes', 'coalesce(v_rate.affiliate_id, r.affiliate_id), v_period, r.id,', 'r.affiliate_id, v_period, r.id,'); break;
  // ── 20261121210000: staff scoped to one program, a share named for some ──
  // Scope is the whole point: a visible-program answer of "yes, always" is
  // the gap this migration closes.
  case 'scopeopen': mutate('scope', "  select not public.affiliate_manager_scoped()\n      or exists (", "  select true\n      or exists ("); break;
  case 'scopewrite': mutate('scope', "  select public.can_manage_affiliate_programs()\n     and public.affiliate_visible_program(p_program);", "  select public.can_manage_affiliate_programs();"); break;
  case 'scopeexec': mutate('scope', "  select not public.is_exec_or_owner()\n     and exists (", "  select exists ("); break;
  case 'scopenull': mutate('scope', "     and not exists (\n       select 1 from public.affiliate_program_managers g\n       where g.user_id = auth.uid()\n         and g.company_entity_id = public.active_company_id()\n         and g.program_id is null);", "     ;"); break;
  // Every later call of the function too, for the same reason as
  // `samecompany` below: 20261201214000 ends by calling it again, so dropping
  // only this migration's call leaves that one to attach the twins anyway.
  case 'scopeprogco': mutateLive(['scope', 'returns'], 'select public.attach_affiliate_same_company_twins();', ''); break;
  case 'scopeonegrant': mutate('scope', 'drop index if exists public.affiliate_program_managers_identity;', ''); break;
  case 'audall': mutate('scope', "  select not exists (select 1 from public.affiliate_feed_audience x where x.feed_item_id = p_item)", "  select true"); break;
  case 'audfeed': mutate('scope', "       and public.affiliate_feed_item_for(f.id, v_tok.affiliate_id)", ''); break;
  // A policy is not the boundary for a SECURITY DEFINER function.
  // The cascade runs SECURITY DEFINER across every program the person is in;
  // without this check a manager given one program moves the rest.
  case 'emailscope': mutate('reviewfixes', "  if auth.uid() is not null and public.affiliate_manager_scoped() then", '  if false then'); break;
  // Recording "they asked to stop" is not a decision to contact anyone, and
  // the first half of that action is what puts them on the list.
  // 20261124140000 re-creates this guard, so the mutation has to reach the
  // LAST definition too or it tests a body production never runs.
  case 'stopblocked':
    mutate('reviewfixes', "  if new.state in ('approved','exported','sent','signed_up')", "  if new.state in ('approved','exported','sent','signed_up','declined','bounced','replied')");
    mutate('closejoin', "  if new.state in ('approved','exported','sent')", "  if new.state in ('approved','exported','sent','declined','bounced','replied')");
    break;
  case 'scoperpc': mutate('scope', "  if v_any then\n    raise exception 'affiliate_program_scope: % on %.% touches a program this user was not given',\n      tg_op, tg_table_schema, tg_table_name using errcode = '42501';\n  end if;", ''); break;
  case 'scopeattach': mutate('scope', "       and (c.relname = 'affiliates' or c.relname like 'affiliate\\_%')\n       and exists (select 1 from pg_attribute a\n                    where a.attrelid = c.oid and a.attname = 'program_id' and not a.attisdropped)\n     order by 1", '       and false\n     order by 1'); break;
  // Replacing an audience is one transaction, gated, and validated.
  case 'audrpcgate': mutate('scope', "  if not public.can_manage_affiliate_program(v_item.program_id) then\n    raise exception 'affiliate_feed_set_audience: not allowed' using errcode = '42501';\n  end if;", ''); break;
  case 'audrpcprog': mutate('scope', "          and a.program_id = v_item.program_id\n", ''); break;
  // Setting an audience never removes anybody, so a creator taken off the
  // list stays on it. The statement gained its scope line, so the old text
  // matched nothing and this tested NOTHING until 2026-12-03.
  case 'audrpcnodelete': mutate('scope', "  delete from public.affiliate_feed_audience\n   where feed_item_id = p_item and company_entity_id = v_company\n     and (v_scope is null or affiliate_id = any (v_scope));", ''); break;
  case 'addprogsrc': mutate('scope', "  if not public.can_manage_affiliate_program(v_src.program_id) then\n    raise exception 'affiliate_add_to_program: not allowed' using errcode = '42501';\n  end if;", ''); break;
  case 'audrpcscopedel': mutate('scope', "     and (v_scope is null or affiliate_id = any (v_scope));", ";"); break;
  case 'ppmirror': mutate('oneperson', "create trigger affiliate_payout_accounts_mirror\n  after insert or update of payout_email on public.affiliate_payout_accounts\n  for each row execute function public.affiliate_payout_account_mirror();", "select 1;"); break;
  case 'ppmirrorprovider': mutate('oneperson', "  if new.provider <> 'paypal' then\n    return null;\n  end if;", ''); break;
  case 'ppmirrorkey': mutate('oneperson', "     and public.affiliate_contact_key(a.contact_email) = v_key\n  on conflict", "     and true\n  on conflict"); break;
  // Both the original definition and the one 20261124000000 replaces it with,
  // or the later file restores the guard the mutation removed and the mutant
  // run passes -- which the sweep reads as an untested guard.
  case 'emailfollow': mutateLive(['oneperson', 'reviewfixes'], "  update public.affiliates a\n     set contact_email = new.contact_email\n   where a.company_entity_id = new.company_entity_id\n     and a.id <> new.id\n     and public.affiliate_contact_key(a.contact_email) = v_old;", ''); break;
  case 'emailrevoke': mutateLive(['oneperson', 'reviewfixes'], "  update public.affiliate_access_tokens t\n     set revoked_at = now()\n   where t.company_entity_id = new.company_entity_id\n     and t.mailed_to_hash = v_old\n     and t.purpose = 'portal'\n     and t.revoked_at is null;", ''); break;
  case 'audrpcscopenamed': mutate('scope', "  if v_scope is not null and exists (\n    select 1 from unnest(v_want) as w(id) where not (w.id = any (v_scope))) then\n    raise exception 'affiliate_feed_set_audience: a creator named was not among those offered' using errcode = '22023';\n  end if;", ''); break;
  case 'audpush': mutate('scope', "                     and public.affiliate_feed_item_for(g.id, v_tok.affiliate_id)) end)", '                     ) end)'); break;
  case 'audprog': mutate('scope', "                        and a.program_id = f.program_id\n", ''); break;
  case 'financeopen': mutate('financereads', "             and (public.can_manage_affiliate_programs() or public.can_approve_affiliate_commissions()))", "             )"); break;
  case 'anyageunknown': mutate('anyage', "              or (a.basis = 'refunds_not_measured'", "              or (false"); break;
  case 'orderhold': mutate('orderstate', "(max(l.order_day) + max(p.refund_hold_days)) as payable_from", "max(l.order_day) as payable_from"); break;
  case 'orderapproved': mutate('orderstate', "po.status in ('approved', 'exported')", "po.status in ('exported')"); break;
  case 'anyagerate': mutate('anyage', "      when 'percent_of_net' then round(r.commissionable_cents * coalesce(v_rate.rate_value, 0) / 100.0)::bigint", "      when 'percent_of_net' then round(r.commissionable_cents * coalesce(v_prog.commission_percent, 0) / 100.0)::bigint"); break;
  case 'anyageup': mutate('anyage', '    if v_delta >= 0 then continue; end if;', '    if v_delta = 0 then continue; end if;'); break;
  // Only an ACTIVE code is swept, which is the behaviour 20261119040000
  // exists to end: a refund on a retired code must still come back. The
  // predicate gained a leading paren and an or-branch, so the old text
  // matched nothing and this tested NOTHING until 2026-12-03; the condition
  // now goes after the whole group, where the parens stay balanced.
  case 'anyageactive': mutate('anyage', "                                 and l0.kind = 'accrual')))\n", "                                 and l0.kind = 'accrual')))\n         and exists (select 1 from public.affiliate_codes c where c.id = a.affiliate_code_id and c.status = 'active')\n"); break;
  case 'sendrecheck': mutate('recheck', '  if v_newer < 0 then\n    raise exception \'affiliate_payout_send_claim:', '  if false then\n    raise exception \'affiliate_payout_send_claim:'); break;
  case 'retryrecheck': mutate('recheck', "  v_newer := public.affiliate_payout_has_new_reductions(v_payout.id);\n  if v_newer < 0 then", "  v_newer := 0;\n  if v_newer < 0 then"); break;
  case 'exportrecheck': mutate('recheck', '\n       and public.affiliate_payout_has_new_reductions(id) = 0;', ';'); break;
  case 'portalrevoke': mutate('portallinks', "  if p_purpose = 'signup' then\n", "  if true then\n"); mutate('portallinks', "       and purpose = 'signup'\n", "       and purpose = p_purpose\n"); break;
  case 'termsfilebump': mutate('termsfile', "\n     or new.terms_file_sha256 is distinct from old.terms_file_sha256 then", ' then'); break;
  case 'termsfilegate': mutate('termsfile', `    and public.can_manage_affiliate_programs()
    and exists`, `    and exists`); break;
  // 20261121210000 re-creates affiliate_add_to_program (it has to require the
  // SOURCE program too), so these have to reach the live body as well or they
  // test a function production no longer runs.
  // ── 20261124140000: joining the program closes the recruiting message ──
  case 'joinopen': mutate('closejoin', "  update public.affiliate_outreach_drafts d\n     set state = 'signed_up',", "  update public.affiliate_outreach_drafts d\n     set state = d.state,"); break;
  case 'joinemail': mutate('closejoin', `       or (v_key is not null and public.affiliate_contact_key(d.recipient_email) = v_key)
       or (v_key is not null and exists (
             select 1 from public.affiliate_prospects p
              where p.id = d.prospect_id
                and p.company_entity_id = d.company_entity_id
                and public.affiliate_contact_key(p.contact_email) = v_key))`, ''); break;
  case 'joinended': mutate('closejoin', "  if new.status not in ('invited','pending_terms','active','paused') then", "  if new.status not in ('terminated') then"); break;
  case 'joincast': verifyPatch = [
    "coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_outreach_close_when_joined()')), '')",
    "pg_get_functiondef('public.affiliate_outreach_close_when_joined()'::regprocedure)"]; break;
  case 'joinscope': mutate('closejoin', "     and (not v_scoped or public.affiliate_visible_program(d.program_id))\n", ''); break;
  case 'joinguard': mutate('closejoin', "  if new.state in ('approved','exported','sent')\n     and (tg_op = 'INSERT'", "  if new.state in ('approved','exported','sent','signed_up')\n     and (tg_op = 'INSERT'"); break;
  case 'addproggate': mutateLive(['addprog', 'scope'], "if v_company is null or not public.can_manage_affiliate_programs() then", "if v_company is null then"); break;
  case 'addprogco': mutateLive(['addprog', 'scope'], "   where id = p_affiliate and company_entity_id = v_company;", "   where id = p_affiliate;"); break;
  case 'rls': mutate('ledger', 'alter table public.affiliate_attributions enable row level security;', ''); break;
  // ── 20261203030000: rep import ──
  // History shown as sales a code made, with cancelled orders counted.
  case 'histcancelled': mutate('repimport', '   and o.cancelled_at is null\n', ''); break;
  // Only the folded spelling counts, so a hand-written lower-case row reads
  // as a code that never sold anything.
  case 'histfold': mutate('repimport', `   and (o.discount_codes @> jsonb_build_array(w.code)
        or o.discount_codes @> jsonb_build_array(lower(w.code)))`, '   and o.discount_codes @> jsonb_build_array(w.code)'); break;
  // The history runs as its definer, so one brand sees another's orders.
  case 'histdefiner': mutate('repimport', 'security invoker', 'security definer'); break;
  // An order whose refunds were never measured is summed as if nothing was
  // refunded, which is a number nobody took.
  case 'histcoalesce': mutate('repimport', 'sum(o.subtotal_price - o.refunded_subtotal) as net_subtotal_sum', 'sum(o.subtotal_price - coalesce(o.refunded_subtotal, 0)) as net_subtotal_sum'); break;
  // One rep can be imported twice: two records and two signup links.
  // The identifiable constraint stops accepting an email, so a rep with no
  // channel cannot be imported at all.
  case 'impnoemailid': mutate('repimport', "      or btrim(coalesce(contact_email, '')) <> ''", '      or false'); break;
  case 'impidx': mutate('repimport', 'create unique index if not exists affiliate_prospects_imported_identity', 'create index if not exists affiliate_prospects_imported_identity'); break;
  // anon can read a store's order history.
  // The adoption instant is what keeps a settled morning order from being
  // paid twice; dropping it leaves only the day rule.
  case 'impadoptinstant': mutate('repimport', '       and (ac.earns_from is null or e.ord_at >= ac.earns_from)\n', ''); break;
  case 'impadoptwindowcols': mutate('repimport', 'add column if not exists adopted_ends_at timestamptz', 'add column if not exists adopted_ends_at_unused timestamptz'); break;
  case 'impearnscol': mutate('repimport', 'add column if not exists earns_from timestamptz', 'add column if not exists earns_from_unused timestamptz'); break;
  case 'histanon': mutate('repimport', 'revoke all on function public.affiliate_code_order_history(text[]) from public, anon;', ''); break;
  // A paused affiliate may read their portal but must not raise a hand: the
  // brand's launch page would then name someone who is not earning.
  case 'pausedclaim':
    mutate('claims', `     and a.status = 'active';
  if not found then
    raise exception 'affiliate_portal_claim: link is not valid'`, `     and a.status in ('active', 'paused');
  if not found then
    raise exception 'affiliate_portal_claim: link is not valid'`); break;
  // The claim must be checked against the token's OWN program, or one
  // company's affiliate claims another's launch.
  case 'anylaunch':
    mutate('claims', `     and f.company_entity_id = v_tok.company_entity_id
     and f.program_id = v_tok.program_id
     and f.kind = 'launch';`, `     and f.kind = 'launch';`); break;
  // The order list is one affiliate's own, not the program's.
  case 'anyorders':
    mutateLive(['claims', 'orderstate'], `               where l.company_entity_id = v_tok.company_entity_id
                 and l.affiliate_id = v_tok.affiliate_id
                 and l.order_id is not null`, `               where l.company_entity_id = v_tok.company_entity_id
                 and l.order_id is not null`); break;
  // Auto-share (20261113080000).
  case 'autoshareflag': mutate('autoshare', '     and p.auto_share_launches\n', '\n'); break;
  case 'autosharepast': mutate('autoshare', '     and l.launch_date >= current_date\n', '\n'); break;
  case 'autosharecrossco': mutate('autoshare', '      on p.company_entity_id = l.company_entity_id\n', '      on true\n'); break;
  case 'autoshareagain': mutate('autoshare', `  if tg_op = 'UPDATE' and old.launch_date is not null then
    return null;
  end if;`, ''); mutate('follow', `    end if;
    return null;
  end if;`, `    end if;
  end if;`); break;
  case 'autosharenofollow': mutate('follow', 'set event_on = new.launch_date', 'set event_on = old.launch_date'); break;
  case 'autosharefollowany': mutate('follow', "           and f.source_id = new.id::text;", "           and true;"); break;
  case 'autoshareproduct': mutate('autoshare', '    perform public.affiliate_autoshare_launch_products(new.launch_id);', '    perform public.affiliate_autoshare_launch(new.launch_id);'); break;
  // Product seeding (20261113093000).
  case 'seedgate': mutate('seeding', `  if v_company is null or not public.can_manage_affiliate_programs() then
    raise exception 'affiliate_seed_decide:`, `  if v_company is null then
    raise exception 'affiliate_seed_decide:`); break;
  case 'seedcountsseed': mutate('seedsweep', '       and at.order_id <> v_c.seed_order_id\n', '\n'); break;
  case 'seedrefund': mutate('seedsweep', 'least(v_today - v_c.refund_days, v_c.goal_by)', 'v_c.goal_by'); break;
  case 'seedanyproduct': mutate('seedsweep', `           and upper(o.currency) = v_c.currency
           and lower(btrim(l.title)) = lower(btrim(v_c.product_title))
         group by`, `           and upper(o.currency) = v_c.currency
         group by`); break;
  case 'seedotheraff': mutate('seedsweep', '       and at.affiliate_id = v_c.affiliate_id\n', '\n'); break;
  case 'seedwholeorder': mutate('seedsweep', `     where l.company_entity_id = v_prog.company_entity_id and l.order_id = v_o.order_id
       and lower(btrim(l.title)) = lower(btrim(v_c.product_title));`, `     where l.company_entity_id = v_prog.company_entity_id and l.order_id = v_o.order_id;`); break;
  case 'seedprorate': mutate('seedsweep', 'greatest(0, x.product_net - x.refunded)', 'x.product_net * (1 - x.refunded / 400.0)'); break;
  case 'seedrefunded': mutate('seedsweep', 'if v_seen and v_kept is not null and v_kept <= 0 then', 'if false then'); break;
  case 'seednullrefund': mutate('seedsweep', 'when x.refunded is null then null', 'when x.refunded is null then v_c.seed_paid_cents'); break;
  case 'seedmixedguess': mutate('seedsweep', '                when x.all_net - x.prod_net > 0 then null\n', ''); break;
  case 'seedpaystored': mutate('seedsweep', "'manual_adjustment', v_kept,", "'manual_adjustment', v_c.seed_paid_cents,"); break;
  case 'seedtwice': mutate('seedsweep', `       and c.state = 'purchased'
     for update`, `       and c.state in ('purchased', 'earned')
     for update`); break;
  case 'autosharefails': mutate('autoshare', `  exception when others then
    raise warning 'affiliate_autoshare_launch skipped for launch %: %', new.id, sqlerrm;`, `  exception when division_by_zero then
    null;`); mutate('follow', `  exception when others then
    raise warning 'affiliate_autoshare_launch skipped for launch %: %', new.id, sqlerrm;`, `  exception when division_by_zero then
    null;`); break;
  case 'company':
    mutate('core', `create policy affiliate_programs_select on public.affiliate_programs
  for select to authenticated
  using (company_entity_id = public.active_company_id());`, `create policy affiliate_programs_select on public.affiliate_programs
  for select to authenticated
  using (true);`);
    // 20261121210000 recreates that policy, so the mutation has to reach the
    // live definition as well or it tests a policy production never has.
    mutate('scope', `create policy affiliate_programs_select on public.affiliate_programs for select to authenticated
  using (company_entity_id = public.active_company_id() and public.affiliate_visible_program(id));`,
      `create policy affiliate_programs_select on public.affiliate_programs for select to authenticated
  using (true);`); break;
  case 'gate':
    mutate('core', `  select public.is_exec_or_owner()
      or exists (`, `  select true or exists (`); break;
  case 'moneygate':
    mutate('ledger', `     or not public.can_approve_affiliate_commissions() then
    raise exception 'affiliate_approve_period: approving`, `     or not public.can_manage_affiliate_programs() then
    raise exception 'affiliate_approve_period: approving`); break;
  case 'uniqueorder':
    mutate('ledger', `create unique index if not exists affiliate_attributions_order_identity
  on public.affiliate_attributions (company_entity_id, shop_domain, order_id);`,
    `create unique index if not exists affiliate_attributions_order_identity
  on public.affiliate_attributions (company_entity_id, shop_domain, order_id, program_id);`);
    mutate('ledger', 'on conflict (company_entity_id, shop_domain, order_id) do update',
      'on conflict (company_entity_id, shop_domain, order_id, program_id) do update'); break;
  case 'crossprogram':
    mutate('ledger', '      where affiliate_attributions.program_id = excluded.program_id\n', '\n'); break;
  case 'appendonly':
    mutate('ledger', `create trigger affiliate_ledger_append_only_trg
  before update or delete on public.affiliate_commission_ledger
  for each row execute function public.affiliate_ledger_append_only();`, ''); break;
  case 'evidence':
    mutate('core', `    state not in ('sent','replied','declined','bounced')
    or (sent_marked_by is not null and sent_marked_at is not null
        and btrim(coalesce(sent_evidence,'')) <> '')`, '    true'); break;
  case 'suppression':
    mutate('core', `  return not exists (
    select 1
    from public.affiliate_suppressions s`, `  return true or not exists (
    select 1
    from public.affiliate_suppressions s`); break;
  case 'tokenread':
    mutate('core', 'revoke all on public.affiliate_access_tokens from anon, authenticated;',
      'revoke all on public.affiliate_access_tokens from anon;'); break;
  case 'clamp':
    mutate('ledger', 'then greatest(round((s.subtotal_price - s.refunded_subtotal) * s.minor)::bigint, 0)',
      'then round((s.subtotal_price - s.refunded_subtotal) * s.minor)::bigint'); break;
  case 'hold':
    mutate('ledger', '       or (l.order_day + v_prog.refund_hold_days) <= v_through', '       or true'); break;
  case 'manualonly':
    mutate('ledger', "  if v_method <> 'manual' then", '  if false then'); break;
  case 'minor':
    mutate('ledger', "  select case when upper(coalesce(p_currency, '')) in (", "  select case when false and upper(coalesce(p_currency, '')) in ("); break;
  case 'overlap':
    mutate('core', `  if new.status = 'active' and exists (`, `  if false and exists (`); break;
  case 'staleterms':
    mutate('portal', '  if p_terms_version is distinct from v_prog.terms_version then', '  if false then'); break;
  // The switch stops asking whether the source token was mailed, and whose
  // address it was mailed to -- the cycle-1 hole, in the function that hands
  // out the new session.
  case 'mailedonly':
    mutate('brands', 'select t.mailed_to_hash as key, a.id as affiliate_id',
      'select public.affiliate_contact_key(a.contact_email) as key, a.id as affiliate_id');
    mutate('brands', '     and t.mailed_to_hash is not null\n     and t.revoked_at is null',
      '     and t.revoked_at is null');
    mutate('brands', '     and public.affiliate_contact_key(a.contact_email) = t.mailed_to_hash;', ';'); break;
  // The menu identifies the rep by today's contact_email instead of the
  // address its token was mailed to -- the cycle-2 hole, which a manager
  // opens by editing that field after the link was sent.
  case 'boundaddress':
    mutate('brands', 'select a.id as affiliate_id, t.mailed_to_hash as key',
      'select a.id as affiliate_id, public.affiliate_contact_key(a.contact_email) as key');
    mutate('brands', '       and public.affiliate_contact_key(a.contact_email) = t.mailed_to_hash\n  )', '  )'); break;
  case 'anyemail':
    // The join the guard is about moved to affiliate_contact_key()
    // (20261121230000 normalized addresses), so the old text matched nothing
    // and this mutation tested NOTHING until 2026-12-03.
    mutate('brands', 'on public.affiliate_contact_key(a.contact_email) = me.key', 'on true'); break;
  case 'portalgrant':
    mutate('portal', 'revoke all on function public.affiliate_portal_resolve(text) from public, anon, authenticated;',
      'revoke all on function public.affiliate_portal_resolve(text) from anon;'); break;
  case 'periodguard':
    mutate('ledger', `create trigger affiliate_periods_guard_trg
  before insert or update on public.affiliate_commission_periods
  for each row execute function public.affiliate_periods_guard();`, ''); break;
  case 'claimonce':
    mutate('ledger', `create unique index if not exists affiliate_payout_items_entry_once
  on public.affiliate_payout_items (ledger_entry_id);`, '');
    mutate('ledger', `     and not exists (
       select 1 from public.affiliate_payout_items i where i.ledger_entry_id = l.id
     )`, '     and true'); break;
  case 'termsbump':
    mutate('core', `create trigger affiliate_programs_terms_guard_trg
  before update on public.affiliate_programs
  for each row execute function public.affiliate_programs_terms_guard();`, ''); break;
  case 'normalize':
    mutate('core', `create trigger affiliate_suppressions_normalize_trg
  before insert on public.affiliate_suppressions
  for each row execute function public.affiliate_suppressions_normalize();`, ''); break;
  case 'cancelreverse':
    mutate('ledger', `      and jsonb_array_length(o.discount_codes) > 0
`, `      and jsonb_array_length(o.discount_codes) > 0
      and o.cancelled_at is null
`);
    mutate('ledger', '     and o.cancelled_at is not null;', '     and false;'); break;
  case 'cancelretired':
    mutate('ledger', '     and o.cancelled_at is not null;', '     and false;'); break;
  case 'inactiveneg':
    mutate('ledger', "    if r.affiliate_status <> 'active' and v_delta > 0 then", "    if r.affiliate_status <> 'active' then");
    // 20261204090000 re-states accrual and judges the rep who HOLDS the
    // credit, so the live line reads differently and is mutated by name.
    mutate('auditfixes', "    if coalesce(v_owner.status, 'terminated') <> 'active' and v_delta > 0 then", "    if coalesce(v_owner.status, 'terminated') <> 'active' then"); break;
  case 'stalepayout':
    mutate('ledger', '  if v_newer < 0 then', '  if false then'); break;
  case 'periodinsert':
    mutate('ledger', "    if new.status <> 'open' or new.approved_by is not null or new.approved_at is not null\n       or new.submitted_by is not null or new.submitted_at is not null then", "    if false then"); break;
  case 'periodreopen':
    mutate('ledger', "  if old.status in ('approved','paid')\n     and (", "  if false\n     and ("); break;
  case 'samecompany':
    // EVERY attachment path, or the mutation tests nothing: 20261111181000
    // moved the same loop into a function that runs after the portal
    // migration, and 20261201214000 redefines that function AND calls it
    // again, so neutering only the earlier copies leaves the last one to put
    // every twin back -- which is exactly what happened between those two
    // dates, and the mutation went green while the guard was untested. A
    // migration that redefines this loop has to be added here too. Its
    // closing assertion goes too, so the suite fails on the cross-company
    // rejection this mutation is about rather than on the migration refusing
    // to apply.
    // One call: `mutate` carries it to every LATER file holding the same loop
    // (20261111181000 moved it into a function, 20261201214000 redefines that
    // function and calls it again), which is what the paragraph above is
    // about -- neutering only the first copy left the last one to put every
    // twin back, and the mutation went green while the guard was untested.
    mutate('portal', "       and (cl.relname = 'affiliates' or cl.relname like 'affiliate\\_%')\n       and (pl.relname", "       and false\n       and (pl.relname");
    mutate('twins', "  if to_regclass('public.affiliate_feed_items') is not null", '  if false'); break;
  case 'applyoverwrite':
    mutate('portal', `       contact_email = case
         when affiliate_prospects.status in ('new','qualified')
           then coalesce(affiliate_prospects.contact_email, excluded.contact_email)
         else affiliate_prospects.contact_email end,`, `       contact_email = coalesce(excluded.contact_email, affiliate_prospects.contact_email),`); break;
  case 'exportconfirm':
    mutate('ledger', `       and program_id = p_program
       and status = 'approved';`, `       and program_id = p_program
       and status in ('approved', 'void');`);
    // 20261119030000 redefines the export claim, so the live body is there too.
    mutate('recheck', `       and status = 'approved'
       and public.affiliate_payout_has_new_reductions(id) = 0;`, `       and status in ('approved', 'void')
       and public.affiliate_payout_has_new_reductions(id) = 0;`);
    mutate('ledger', `     and p.export_batch_id = v_batch
     and p.status = 'exported';`, `     and p.export_batch_id = v_batch;`); break;
  case 'managedco':
    mutate('core', `   where c.id is not null
     and public.can_manage_affiliate_programs()`, `   where c.id is not null`); break;
  case 'moneylock':
    mutate('ledger', `  perform public.affiliate_lock_program_money(p_program);

  if p_period is not null then`, `
  if p_period is not null then`); break;
  case 'photohttp': mutate('photo', "photo_url ~ '^https://[^[:space:]\"''<>()\\\\]+$'", "true"); break;
  case 'nolink': mutate('photo', " and position('{signup_link}' in outreach_body) > 0", ''); break;
  // Without the partial index the order -> code match detoasts every order in
  // its window and is cancelled at 8s, so no affiliate order can ever reach
  // Studio -- and nothing else goes red. The verify block (check N1) is what
  // makes that visible on production.
  // The identifier is replaced EVERYWHERE in that migration, its
  // `comment on index` target included: renaming only the `create index`
  // left the comment pointing at an index that no longer exists, so setup
  // threw before check N1 ran and the mutation passed for the wrong reason --
  // which the CI wrapper (any nonzero exit, output suppressed) cannot tell
  // apart. Review cycle 1, P2.
  case 'nomatchindex':
    mutate('matchindex', 'shopify_orders_co_created_coded_idx', 'shopify_orders_unused_idx'); break;
  // PayPal payouts (20261113050000):
  case 'connread':
    mutate('paypal', 'revoke all on public.affiliate_payout_connections from anon, authenticated;',
      'grant select on public.affiliate_payout_connections to authenticated;'); break;
  case 'payoutsecret':
    mutate('paypal', `    (btrim(coalesce(c.client_id, '')) <> '' and btrim(coalesce(c.client_secret, '')) <> '') as credentials_set`,
      `    c.client_secret,
    (btrim(coalesce(c.client_id, '')) <> '' and btrim(coalesce(c.client_secret, '')) <> '') as credentials_set`); break;
  case 'sendinflight':
    mutateLive(['paypal', 'recheck'], `     and state in ('unknown','sent','unclaimed','paid')`,
      `     and state in ('definitely-not-a-state')`); break;
  case 'sendunknown':
    mutateLive(['paypal', 'recheck'], `     and state in ('unknown','sent','unclaimed','paid')`,
      `     and state in ('sent','unclaimed','paid')`); break;
  case 'unclaimedpaid':
    mutateLive(['paypal', 'returns'], `  if p_state <> 'paid' then`, `  if p_state not in ('paid','unclaimed') then`); break;
  case 'terminalrewrite':
    mutateLive(['paypal', 'returns'], `  if v_send.state in ('paid','returned','refused') and p_state <> v_send.state then`,
      '  if false then'); break;
  case 'sendtenant':
    mutateLive(['paypal', 'recheck'], `  if p_company is null or v_payout.company_entity_id is distinct from p_company then
    raise exception 'affiliate_payout_send_claim: that payout belongs to another company'
      using errcode = '42501';
  end if;`, '  -- tenant check removed'); break;
  case 'voidlock':
    mutate('paypal', `  perform public.affiliate_lock_program_money(
    (select program_id from public.affiliate_payouts where id = p_payout));`, '  -- lock removed'); break;
  case 'sandboxpaid':
    mutateLive(['paypal', 'returns'], `  if v_send.environment <> 'live' then
    return;
  end if;`, '  -- sandbox settles too'); break;
  case 'sandboxblock':
    mutateLive(['paypal', 'recheck'], "     and (environment = 'live' or environment = p_environment)", '     and true'); break;
  case 'recordlock':
    mutateLive(['paypal', 'returns'], 'where id = p_send for update;', 'where id = p_send;'); break;
  // ── 20261201214000: a payment that came back after it succeeded ─────────
  // The attempt is paid and PayPal now says RETURNED. Refusing that (what the
  // function did before) leaves SILO showing an affiliate as paid with the
  // money back in the sender's balance.
  case 'returnedstuck':
    mutate('returns', `    if v_send.state = 'paid' and p_state = 'returned' then
      v_came_back := true;
    else`, '    if false then\n      v_came_back := true;\n    else'); break;
  // A return says something about THIS attempt's payment and nothing about a
  // payment somebody else made on the same payout.
  case 'returnedunpaysany':
    mutate('returns', `       and position(v_send.sender_batch_id in coalesce(v_payout.paid_evidence, '')) > 0`, ''); break;
  case 'voidinflight':
    // The in-flight check gained the 'paid' state and the environment
    // condition (sandbox rehearsals), so the old block matched nothing and
    // this tested NOTHING until 2026-12-03. Breaking the state list alone is
    // enough and survives a further edit of the surrounding lines: the
    // select then finds no attempt and a second send goes out over one
    // already in flight.
    mutate('paypal', "     and state in ('unknown','sent','unclaimed','paid')\n", '     and false\n'); break;
  case 'sendgrant':
    // The signature gained an environment parameter, so the old 4-argument
    // text matched nothing and this tested NOTHING until 2026-12-03.
    mutate('paypal', 'grant execute on function public.affiliate_payout_send_claim(uuid, uuid, text, uuid, text) to service_role;',
      'grant execute on function public.affiliate_payout_send_claim(uuid, uuid, text, uuid, text) to service_role, authenticated;'); break;
  // ── 20261204040000: pay on links ───────────────────────────────────────
  // The setting is the whole point: credit nobody asked for is money out the
  // door for every other company on the platform.
  case 'linkalways':
    mutate('linkcredit', "  if coalesce(v_prog.credit_link_visits, false) and coalesce(array_length(v_camps, 1), 0) > 0 then",
      '  if coalesce(array_length(v_camps, 1), 0) > 0 then'); break;
  // A coded order -- earning or refused -- is never turned into a link
  // payment, and another program's row is never taken over.
  case 'linktakescode':
    // Two guards hold this, and breaking one leaves the other: the pass does
    // not even LOOK at an order a code already claimed, and the upsert
    // refuses to write one. A mutation has to take both.
    mutate('linkcredit', `        and not exists (
          select 1 from public.affiliate_attributions pa
           where pa.company_entity_id = v_company
             and pa.shop_domain = o.shop_domain
             and pa.order_id = o.order_id
             and (pa.credit_source = 'code' or pa.program_id <> p_program))`, '');
    mutate('linkcredit', `        where affiliate_attributions.program_id = excluded.program_id
          and affiliate_attributions.credit_source = 'link_visit'`,
      '        where true'); break;
  // A click window is a window. Without the lower bound a visit from last
  // year earns on today's order.
  case 'linknowindow':
    mutate('linkcredit', "        and v.visit_at >= v.ord_at - make_interval(days => v_prog.link_credit_window_days)", ''); break;
  // Refusing an ambiguous order is an answer a company can choose.
  case 'linktie':
    mutate('linkcredit', `          when v_prog.link_credit_tie = 'refuse' and p.affiliates > 1
            then 'ambiguous_multiple_affiliate_links'`,
      "          when false then 'ambiguous_multiple_affiliate_links'"); break;
  // The sweeps that read "a credited order" have to know the new basis, or a
  // refund on a link credit is never taken back.
  case 'linknosweep':
    mutate('linkcredit', "  if position('affiliate_link_visit' in d) = 0 then", '  if false then'); break;
  // A campaign names a rep IN THIS PROGRAM. Matching any program's code
  // pays this program's money to somebody else's rep.
  case 'linkanyprogram':
    // Program scope is enforced twice, as it should be: in the campaign list
    // the pass filters visits by, and again in the match itself.
    mutate('linkcredit', `    select lower(ac.code) as c
      from public.affiliate_codes ac
     where ac.company_entity_id = v_company and ac.program_id = p_program
       and ac.status = 'active'`, `    select lower(ac.code) as c
      from public.affiliate_codes ac
     where ac.company_entity_id = v_company
       and ac.status = 'active'`);
    mutate('linkcredit', `         where ac.company_entity_id = v_company
             and ac.program_id = p_program
             and ac.status = 'active'
             and lower(ac.code) = v.camp`, `         where ac.company_entity_id = v_company
             and ac.status = 'active'
             and lower(ac.code) = v.camp`); break;
  // Review cycle 1, P1. The campaign is just text an ad platform can carry
  // too; the source and medium are what say the visit came through SILO's own
  // affiliate link. Dropping either check pays a rep for somebody else's ad.
  case 'linkanyutm':
    mutate('linkcredit', "             and v.src = 'affiliate' and v.med = 'affiliate'", '');
    mutate('linkcredit', `             and v.src = lower(coalesce(nullif(btrim(al.utm_source), ''), 'affiliate'))
             and v.med = lower(coalesce(nullif(btrim(al.utm_medium), ''), 'affiliate'))`, ''); break;
  // Audit thread, 2026-12-04. Without this the rep opens their own link,
  // checks out with no code, and pays themselves.
  case 'linkselfpay':
    mutate('linkcredit', "          when p.cust_email is not null and p.win_affiliate is not null", '          when false'); break;
  // The index predicate and the resolver's filter must stay identical; drift
  // means the planner stops using it and the pass reads every order again.
  case 'linkindexdrift':
    mutate('linkspeed', `or evidence @> '{"order":{"customerJourneySummary":{"firstVisit":{"utmParameters":{"medium":"affiliate"}}}}}'::jsonb)`,
      `or evidence @> '{"order":{"customerJourneySummary":{"firstVisit":{"utmParameters":{"medium":"partner"}}}}}'::jsonb)`); break;
  // Link credit is an addition to commissions, never a condition of them.
  case 'linkhardfail':
    mutate('linkspeed', `   exception
     when query_canceled then raise;
     when others then
       v_link_error := left(sqlerrm, 300);
       v_links := 0;
   end;`, '   end;'); break;
  default: throw new Error(`unknown mutation ${MUT}`);
}

// Each is applied TWICE, which is what pins every migration here as
// idempotent -- `create index if not exists` included.
for (const k of EXEC_ORDER) {
  await db.exec(sql[k]);
  await db.exec(sql[k]);
}

// ── Identities ────────────────────────────────────────────────────────────
await db.exec(`
insert into entities values ('${A}','Brand A'),('${B}','Brand B');
insert into company_settings values ('${A}','America/Los_Angeles'),('${B}','Asia/Tokyo');
insert into auth.users values ${Object.values(U).map((u) => `('${u}')`).join(',')};
insert into profiles(id,email,role,department,active_company_id) values
  ('${U.ownerA}','owner@a.test','owner',null,'${A}'),
  ('${U.mgrA}','mgr@a.test','member',null,'${A}'),
  ('${U.memberA}','member@a.test','member',null,'${A}'),
  ('${U.finA}','fin@a.test','member','finance','${A}'),
  ('${U.ownerB}','owner@b.test','owner',null,'${B}'),
  ('${U.mgrAB}','both@ab.test','member',null,'${A}');
insert into entity_memberships values
  ('${A}','${U.ownerA}','owner_admin'), ('${A}','${U.mgrA}','admin'),
  ('${A}','${U.memberA}','member'), ('${A}','${U.finA}','admin'),
  ('${B}','${U.ownerB}','owner_admin'), ('${A}','${U.mgrAB}','admin'), ('${B}','${U.mgrAB}','admin');
`);

async function as(user, company) {
  await db.exec('reset role');
  if (user) {
    await db.query('update profiles set active_company_id = $1 where id = $2', [company, user]);
    await db.exec(`set role authenticated; select set_config('test.uid', '${user}', false);`);
  } else {
    await db.exec(`set role service_role; select set_config('test.uid', '', false);`);
  }
}
async function asSuper() {
  await db.exec(`reset role; select set_config('test.uid', '', false);`);
}
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;

// Seed both companies with a program as their own owners.
async function seedProgram(user, company, slug, extra = {}) {
  await as(user, company);
  const cols = { name: `${slug} program`, slug, status: 'active', commission_percent: 10, currency: 'USD', ...extra };
  const keys = Object.keys(cols);
  const row = await one(
    `insert into affiliate_programs(company_entity_id, ${keys.join(',')}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(',')}) returning id`,
    [company, ...keys.map((k) => cols[k])]);
  return row.id;
}

// ── A + B: tenant isolation and authority ─────────────────────────────────
const progA = await seedProgram(U.ownerA, A, 'creators', { terms_markdown: 'Be nice.', terms_version: 1 });
const progB = await seedProgram(U.ownerB, B, 'creators', { currency: 'JPY' });

await check('A1 the same program slug in two companies is two programs', async () => {
  assert.notEqual(progA, progB);
});

await check('A2 a company reads only its own programs', async () => {
  await as(U.memberA, A);
  const rows = await all('select id, company_entity_id from affiliate_programs');
  assert.deepEqual(rows.map((r) => r.id), [progA]);
  await as(U.ownerB, B);
  assert.deepEqual((await all('select id from affiliate_programs')).map((r) => r.id), [progB]);
});

await check('A3 a company cannot write into another company', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query(
    `insert into affiliate_programs(company_entity_id,name,slug,commission_percent) values ($1,'x','hostile',5)`, [B]));
  const upd = await db.query(`update affiliate_programs set name = 'pwned' where id = $1`, [progB]);
  assert.equal(upd.affectedRows, 0, 'an UPDATE across companies must touch zero rows');
});

await check('B1 a plain member reads but cannot manage', async () => {
  await as(U.memberA, A);
  assert.equal((await one('select public.can_manage_affiliate_programs() as v')).v, false);
  await assert.rejects(db.query(
    `insert into affiliate_programs(company_entity_id,name,slug,commission_percent) values ($1,'x','member-made',5)`, [A]));
});

await check('B2 an explicit manager grant confers management, for that company only', async () => {
  await as(U.ownerA, A);
  await db.query('insert into affiliate_program_managers(company_entity_id,user_id) values ($1,$2),($1,$3)', [A, U.mgrA, U.mgrAB]);
  await as(U.mgrA, A);
  assert.equal((await one('select public.can_manage_affiliate_programs() as v')).v, true);
  await as(U.mgrAB, B);
  assert.equal((await one('select public.can_manage_affiliate_programs() as v')).v, false,
    'a grant at company A must not make anyone a manager at company B');
});

await check('B3 management and money are different authorities', async () => {
  await as(U.mgrA, A);
  assert.equal((await one('select public.can_approve_affiliate_commissions() as v')).v, false);
  await as(U.finA, A);
  assert.equal((await one('select public.can_approve_affiliate_commissions() as v')).v, true);
  assert.equal((await one('select public.can_manage_affiliate_programs() as v')).v, false);
});

await check('B4 a commission must be configured for its kind', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query(
    `insert into affiliate_programs(company_entity_id,name,slug,commission_kind) values ($1,'x','nofee','fixed_per_order')`, [A]));
});

// ── Affiliates, prospects, outreach ───────────────────────────────────────
await as(U.mgrA, A);
const prospect = (await one(
  `insert into affiliate_prospects(company_entity_id, program_id, display_name, platform, handle, profile_url, source, source_url, evidence, confidence, confidence_basis)
   values ($1,$2,'Coach Pat','youtube','@coachpat','https://youtube.com/@coachpat','serp','https://search.example/q', '{"title":"Coach Pat"}', 0.6, 'title and snippet name the niche')
   returning id`, [A, progA])).id;

await check('D0 a confidence score cannot be stored without a basis', async () => {
  await assert.rejects(db.query(
    `insert into affiliate_prospects(company_entity_id, program_id, handle, confidence) values ($1,$2,'@x',0.9)`, [A, progA]));
});

await check('D0b the same creator found twice is one prospect', async () => {
  await assert.rejects(db.query(
    `insert into affiliate_prospects(company_entity_id, program_id, handle, profile_url) values ($1,$2,'@other','HTTPS://YouTube.com/@CoachPat ')`,
    [A, progA]), /duplicate|unique/i);
});

await check('D1 a suppressed address cannot be approved for outreach, however it is spelled', async () => {
  await as(U.memberA, A);
  // Any member may record an opt-out.
  await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized, reason) values ($1,'email','optout@creator.test','opted_out')`, [A]);
  await as(U.mgrA, A);
  await db.query(`insert into affiliate_outreach_drafts(company_entity_id, program_id, prospect_id, recipient_email, subject, body)
                  values ($1,$2,$3,'  OptOut@Creator.test ','Hi','Body')`, [A, progA, prospect]);
  await assert.rejects(db.query(
    `update affiliate_outreach_drafts set state = 'approved', approved_by = $1, approved_at = now() where prospect_id = $2`,
    [U.mgrA, prospect]), /suppression/);
});

await check('D2 a suppressed domain blocks every address at it; nothing supplied is not permission', async () => {
  await as(U.mgrA, A);
  await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized) values ($1,'domain','blocked.test')`, [A]);
  assert.equal((await one(`select public.affiliate_outreach_can_contact($1,$2,'anyone@BLOCKED.test') as v`, [A, progA])).v, false);
  assert.equal((await one(`select public.affiliate_outreach_can_contact($1,$2,'fine@ok.test') as v`, [A, progA])).v, true);
  assert.equal((await one(`select public.affiliate_outreach_can_contact($1,$2) as v`, [A, progA])).v, false);
});

await check('D2b an opt-out typed loosely still matches: the value is normalised on the way in', async () => {
  await as(U.memberA, A);
  await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized) values ($1,'handle','  @Loud_Creator ')`, [A]);
  await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized) values ($1,'profile_url','https://www.TikTok.com/@Loud_Creator/')`, [A]);
  assert.equal((await one(`select value_normalized v from affiliate_suppressions where kind = 'handle' and company_entity_id = $1`, [A])).v, 'loud_creator');
  assert.equal((await one(`select public.affiliate_outreach_can_contact($1,$2,null,'loud_creator') as v`, [A, progA])).v, false);
  assert.equal((await one(`select public.affiliate_outreach_can_contact($1,$2,null,null,'tiktok.com/@loud_creator') as v`, [A, progA])).v, false);
  await assert.rejects(db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized) values ($1,'email','   ')`, [A]));
});

await check('D3 a member cannot ask about another company\'s suppression list', async () => {
  await as(U.memberA, A);
  await assert.rejects(db.query(`select public.affiliate_outreach_can_contact($1,$2,'x@y.test')`, [B, progB]), /not a member/);
});

await check('D4 only a manager may remove a suppression, and nobody may edit one', async () => {
  await as(U.memberA, A);
  const del = await db.query(`delete from affiliate_suppressions where company_entity_id = $1`, [A]);
  assert.equal(del.affectedRows, 0, 'a member must not be able to remove an opt-out');
  await assert.rejects(db.query(`update affiliate_suppressions set value_normalized = 'x' where company_entity_id = $1`, [A]));
});

await check('E1 "sent" cannot be recorded without a person and evidence', async () => {
  await as(U.mgrA, A);
  await db.query(`update affiliate_outreach_drafts set recipient_email = 'pat@coach.test' where prospect_id = $1`, [prospect]);
  await db.query(`update affiliate_outreach_drafts set state = 'approved', approved_by = $1, approved_at = now() where prospect_id = $2`, [U.mgrA, prospect]);
  await assert.rejects(db.query(`update affiliate_outreach_drafts set state = 'exported' where prospect_id = $1`, [prospect]),
    'exported needs a batch');
  const batch = (await one(`insert into affiliate_outreach_batches(company_entity_id, program_id, row_count) values ($1,$2,1) returning id`, [A, progA])).id;
  await db.query(`update affiliate_outreach_drafts set state = 'exported', batch_id = $1, exported_at = now() where prospect_id = $2`, [batch, prospect]);
  await assert.rejects(db.query(`update affiliate_outreach_drafts set state = 'sent' where prospect_id = $1`, [prospect]),
    'sent with no evidence must be refused');
  await db.query(`update affiliate_outreach_drafts set state = 'sent', sent_marked_by = $1, sent_marked_at = now(), sent_evidence = 'Gmail, sent folder 2026-11-10' where prospect_id = $2`, [U.mgrA, prospect]);
});

await check('E2 "they asked to stop" records the outcome on a message already sent', async () => {
  // The Studio button adds the person to the do-not-contact list and then
  // marks their sent message declined. Blocking the second step (the guard
  // re-reading the list the first step just wrote to) left the opt-out saved
  // and the message stuck on 'sent', with a permission error on screen.
  await as(U.memberA, A);
  await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized, reason) values ($1,'email','pat@coach.test','opted_out')`, [A]);
  await as(U.mgrA, A);
  await db.query(`update affiliate_outreach_drafts set state = 'declined', outcome_note = 'asked not to be contacted' where prospect_id = $1`, [prospect]);
  assert.equal((await one('select state from affiliate_outreach_drafts where prospect_id = $1', [prospect])).state, 'declined');
  // And the list still decides who may be CONTACTED: approving them again is
  // refused, which is the rule this does not loosen.
  await assert.rejects(db.query(`update affiliate_outreach_drafts set state = 'approved', approved_by = $1, approved_at = now() where prospect_id = $2`,
    [U.mgrA, prospect]), /suppression/);
  await db.query(`delete from affiliate_suppressions where company_entity_id = $1 and value_normalized = 'pat@coach.test'`, [A]);
});

// Affiliates for attribution.
await as(U.mgrA, A);
const newAff = async (name, email, extra = '') => (await one(
  `insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at${extra ? ',' + extra.split('=')[0] : ''})
   values ($1,$2,$3,$4,'active',1,now()${extra ? ',' + extra.split('=')[1] : ''}) returning id`, [A, progA, name, email])).id;
const affPat = await newAff('Pat', 'pat@coach.test');
const affSam = await newAff('Sam', 'sam@creator.test');
const affFix = (await one(
  `insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at, commission_kind, commission_fixed_cents)
   values ($1,$2,'Flat Fee','flat@creator.test','active',1,now(),'fixed_per_order',700) returning id`, [A, progA])).id;
const affPaused = (await one(
  `insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
   values ($1,$2,'Paused','paused@creator.test','paused',1,now()) returning id`, [A, progA])).id;

await check('C00 a joined affiliate is added to another program once, active, with its own rate and their PayPal email', async () => {
  const prog2 = await seedProgram(U.ownerA, A, 'wholesale', { terms_version: 3 });
  await as(U.mgrA, A);
  const affPat = await newAff('Multi', 'multi@coach.test');
  await asSuper();
  await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email) values ($1,$2,'paypal','pat@pay.test')`, [A, affPat]);
  await as(U.memberA, A);
  await assert.rejects(db.query('select affiliate_add_to_program($1,$2)', [affPat, prog2]), /not allowed/, 'a member cannot');
  await as(U.ownerB, B);
  await assert.rejects(db.query('select affiliate_add_to_program($1,$2)', [affPat, progB]), /no such affiliate/, 'another company cannot take the person');
  await as(U.mgrA, A);
  await assert.rejects(db.query('select affiliate_add_to_program($1,$2)', [affPat, progB]), /no such program/, 'nor add them to another company\'s program');
  const r = (await one(`select affiliate_add_to_program($1,$2,'percent_of_net',15,null) as r`, [affPat, prog2])).r;
  assert.equal(r.added, true);
  const row = await one('select program_id, status, contact_email, commission_kind, commission_percent, terms_version_accepted, terms_acceptance from affiliates where id = $1', [r.affiliate_id]);
  assert.equal(row.program_id, prog2); assert.equal(row.status, 'active'); assert.equal(row.contact_email, 'multi@coach.test');
  assert.equal(row.commission_kind, 'percent_of_net'); assert.equal(Number(row.commission_percent), 15);
  assert.equal(row.terms_version_accepted, 3);
  assert.equal(row.terms_acceptance.carried_from, affPat, 'the acceptance is recorded as carried, not invented');
  assert.equal((await one('select payout_email from affiliate_payout_accounts where affiliate_id = $1', [r.affiliate_id])).payout_email, 'pat@pay.test');
  const again = (await one('select affiliate_add_to_program($1,$2) as r', [affPat, prog2])).r;
  assert.deepEqual(again, { affiliate_id: r.affiliate_id, added: false }, 'twice is once');
  const invited = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status) values ($1,$2,'Inv','inv@creator.test','invited') returning id`, [A, progA])).id;
  await assert.rejects(db.query('select affiliate_add_to_program($1,$2)', [invited, prog2]), /only someone who has joined/);
  await asSuper();
  assert.equal((await one(`select has_function_privilege('anon','public.affiliate_add_to_program(uuid,uuid,text,numeric,integer)','execute') as x`)).x, false);
  await as(U.mgrA, A);
});

await check('C0 an affiliate cannot be active without an accepted terms version', async () => {
  await assert.rejects(db.query(
    `insert into affiliates(company_entity_id, program_id, display_name, contact_email, status) values ($1,$2,'x','x@x.test','active')`, [A, progA]));
});

// ── F: codes ──────────────────────────────────────────────────────────────
await check('F1 codes are folded, and one code cannot earn for two affiliates at once', async () => {
  await as(U.mgrA, A);
  const c = await one(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,' pat10 ','2026-10-01') returning code`, [A, progA, affPat]);
  assert.equal(c.code, 'PAT10');
  await assert.rejects(db.query(
    `insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, ends_on) values ($1,$2,$3,'PAT10','2026-10-15','2026-12-31')`,
    [A, progA, affSam]), /already assigned/);
});
await as(U.mgrA, A);
await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, ends_on) values
  ($1,$2,$3,'SAM15','2026-10-01','2026-10-31'),
  ($1,$2,$4,'FLAT','2026-10-01',null),
  ($1,$2,$5,'PAUSED','2026-10-01',null),
  ($1,$2,$3,'SAMALT','2026-10-01',null)`, [A, progA, affSam, affFix, affPaused]);

// ── G: attribution ────────────────────────────────────────────────────────
// Orders are written as the sync writes them (service role). Times are UTC;
// company A's business day is Pacific.
await asSuper();
const order = (id, created, codes, subtotal, refunded, currency = 'USD', extra = {}) => ({
  id, created, codes, subtotal, refunded, currency, ...extra,
});
const orders = [
  order('1001', '2026-11-01T18:00:00Z', ['PAT10'], 50, 0),               // single code
  order('1002', '2026-11-01T18:00:00Z', ['WELCOME', 'pat10'], 80, 0),    // first_affiliate_code, case folded
  order('1003', '2026-11-01T18:00:00Z', ['PAT10', 'SAMALT'], 60, 0),     // two affiliates -> ambiguous
  order('1004', '2026-11-03T18:00:00Z', ['SAM15'], 40, 0),               // SAM15 ended 10-31 -> outside window
  order('1005', '2026-11-01T18:00:00Z', ['PAT10'], 30, 0, 'CAD'),        // currency mismatch
  order('1006', '2026-11-01T18:00:00Z', ['PAT10'], 30, null),            // refunds not measured
  order('1007', '2026-11-01T18:00:00Z', null, 99, 0),                    // codes not measured at all
  order('1008', '2026-11-01T18:00:00Z', ['PAT10'], 70, 0, 'USD', { cancelled: true }),
  order('1009', '2026-11-02T05:00:00Z', ['PAT10'], 20, 0),               // 21:00 Pacific on Nov 1
  order('1010', '2026-11-01T18:00:00Z', ['FLAT'], 25, 0),                // fixed fee
  order('1011', '2026-11-01T18:00:00Z', ['PAUSED'], 25, 0),              // paused affiliate
  order('1012', '2026-11-01T18:00:00Z', ['PAT10'], 10, 15),              // refund > subtotal
];
for (const o of orders) {
  await db.query(
    `insert into shopify_orders(company_entity_id, shop_domain, order_id, order_number, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at, cancelled_at)
     values ($1,'a.myshopify.com',$2,$3,$4,$5,$6,$7,$8,$9)`,
    [A, o.id, `#${o.id}`, o.currency, o.subtotal, o.refunded, o.codes ? JSON.stringify(o.codes) : null, o.created, o.cancelled ? o.created : null]);
}
// Company B: a JPY order with a code that collides with A's code text.
await db.query(
  `insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
   values ($1,'b.myshopify.com','2001','JPY',5000,0,'["PAT10"]','2026-11-01T03:00:00Z')`, [B]);

await check('G0 the order-code view keeps NULL and [] apart and never invents a row', async () => {
  await as(U.memberA, A);
  const ids = (await all(`select distinct order_id from shopify_order_discount_codes_v`)).map((r) => r.order_id);
  assert.ok(!ids.includes('1007'), 'an order whose codes were never measured has no code rows');
  assert.ok(!ids.includes('2001'), 'company B\'s order is invisible to company A');
  const refundUnknown = await one(`select net_subtotal from shopify_order_discount_codes_v where order_id = '1006'`);
  assert.equal(refundUnknown.net_subtotal, null, 'an unmeasured refund makes the base unknown, not the subtotal');
});

await check('G1 nobody but a manager of the program\'s company may resolve', async () => {
  await as(U.memberA, A);
  await assert.rejects(db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]), /not permitted/);
  await as(U.ownerB, B);
  await assert.rejects(db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]), /not permitted/);
});

let resolved;
await check('G2 precedence, windows, currency and unmeasured refunds', async () => {
  await as(U.mgrA, A);
  resolved = (await one(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05') as r`, [progA])).r;
  const rows = Object.fromEntries((await all(`select * from affiliate_attributions where company_entity_id = $1`, [A])).map((r) => [r.order_id, r]));
  assert.equal(rows['1001'].basis, 'single_affiliate_code');
  assert.equal(rows['1001'].affiliate_id, affPat);
  assert.equal(Number(rows['1001'].commissionable_cents), 5000);
  assert.equal(rows['1002'].basis, 'first_affiliate_code', 'a lower-case code on the order still matches');
  assert.equal(rows['1002'].matched_code, 'PAT10');
  assert.equal(rows['1003'].basis, 'ambiguous_multiple_affiliate_codes');
  assert.equal(rows['1003'].affiliate_id, null);
  assert.equal(rows['1004'].basis, 'code_outside_window');
  assert.equal(rows['1005'].basis, 'currency_mismatch');
  assert.equal(rows['1005'].commissionable_cents, null);
  assert.equal(rows['1006'].basis, 'refunds_not_measured');
  assert.equal(rows['1006'].commissionable_cents, null);
  assert.ok(!rows['1007'], 'unmeasured codes are not attributed');
  assert.equal(rows['1008'].basis, 'order_cancelled', 'a cancelled order is recorded as a known zero, not skipped');
  assert.equal(Number(rows['1008'].commissionable_cents), 0);
  assert.equal(rows['1009'].order_day instanceof Date ? rows['1009'].order_day.toISOString().slice(0, 10) : String(rows['1009'].order_day).slice(0, 10),
    '2026-11-01', '21:00 Pacific belongs to the Pacific business day, not the UTC one');
  assert.equal(Number(rows['1012'].commissionable_cents), 0, 'a refund larger than the subtotal clamps at zero');
  assert.ok(!Object.values(rows).some((r) => r.company_entity_id !== A));
});

await check('G3 the grace window extends a code past its end date', async () => {
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set attribution_window_days = 5 where id = $1`, [progA]);
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]);
  const r = await one(`select basis, affiliate_id from affiliate_attributions where order_id = '1004'`);
  assert.equal(r.basis, 'single_affiliate_code');
  assert.equal(r.affiliate_id, affSam);
});

await check('G4 re-resolving is idempotent: one row per order, ever', async () => {
  await as(U.mgrA, A);
  const before = Number((await one(`select count(*) as n from affiliate_attributions`)).n);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]);
  const after = Number((await one(`select count(*) as n from affiliate_attributions`)).n);
  assert.equal(after, before);
  const dupes = await all(`select order_id, count(*) from affiliate_attributions group by 1 having count(*) > 1`);
  assert.equal(dupes.length, 0);
});

await check('G5 a second program cannot take over an order another program owns', async () => {
  await as(U.ownerA, A);
  const prog2 = (await one(`insert into affiliate_programs(company_entity_id,name,slug,status,commission_percent) values ($1,'Second','second','active',50) returning id`, [A])).id;
  const aff2 = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                           values ($1,$2,'Poacher','poach@x.test','active',1,now()) returning id`, [A, prog2])).id;
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,'WELCOME','2026-10-01')`, [A, prog2, aff2]);
  const r = (await one(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05') as r`, [prog2])).r;
  assert.ok(r.conflict_other_program >= 1, 'the takeover must be counted');
  const owner = await one(`select program_id, affiliate_id from affiliate_attributions where order_id = '1002'`);
  assert.equal(owner.program_id, progA, 'order 1002 stays with the program that first attributed it');
  assert.equal(owner.affiliate_id, affPat);
  await db.query(`update affiliate_codes set status = 'retired' where program_id = $1`, [prog2]);
  await db.query(`update affiliate_programs set status = 'closed' where id = $1`, [prog2]);
});

await check('G6 a zero-decimal currency is not multiplied by 100', async () => {
  await as(U.ownerB, B);
  const affB = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                           values ($1,$2,'Ken','ken@b.test','active',1,now()) returning id`, [B, progB])).id;
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,'PAT10','2026-10-01')`, [B, progB, affB]);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-10-25','2026-11-05')`, [progB]);
  const r = await one(`select commissionable_cents, company_entity_id, order_day from affiliate_attributions where order_id = '2001'`);
  assert.equal(Number(r.commissionable_cents), 5000, '¥5000 is 5000 minor units');
  assert.equal(r.company_entity_id, B);
  assert.equal(String(r.order_day instanceof Date ? r.order_day.toISOString() : r.order_day).slice(0, 10), '2026-11-01',
    '03:00 UTC is noon in Tokyo -- each company\'s own business day');
});

await check('G7 codes seen on a real order are stamped verified', async () => {
  await as(U.memberA, A);
  const pat = await one(`select verified_at, first_seen_order_id from affiliate_codes where code = 'PAT10' and company_entity_id = $1`, [A]);
  assert.ok(pat.verified_at, 'PAT10 was seen');
  const never = await one(`select verified_at from affiliate_codes where code = 'SAMALT'`);
  assert.equal(never.verified_at, null, 'SAMALT only appeared on an ambiguous order, so it was never credited');
});

await check('G8 attributions are client-unwritable', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query(`update affiliate_attributions set commissionable_cents = 999999`));
  await assert.rejects(db.query(`delete from affiliate_attributions`));
});

// ── H: accrual ────────────────────────────────────────────────────────────
let accrual;
await check('H1 accrual: percent and fixed, unknown bases and inactive affiliates skipped', async () => {
  await as(U.mgrA, A);
  accrual = (await one(`select public.affiliate_accrue_commissions($1,'2026-11-01','2026-11-05') as r`, [progA])).r;
  const byOrder = Object.fromEntries((await all(`select order_id, amount_cents, kind from affiliate_commission_ledger where company_entity_id = $1`, [A]))
    .map((r) => [r.order_id, r]));
  assert.equal(Number(byOrder['1001'].amount_cents), 500, '10% of $50.00');
  assert.equal(Number(byOrder['1002'].amount_cents), 800);
  assert.equal(Number(byOrder['1010'].amount_cents), 700, 'flat fee override');
  assert.ok(!byOrder['1011'], 'a paused affiliate earns nothing new');
  assert.ok(!byOrder['1005'] && !byOrder['1006'], 'an unknown base accrues nothing');
  assert.ok(!byOrder['1012'], 'a zero base accrues nothing');
  assert.ok(accrual.skipped_inactive_affiliate >= 1);
  assert.ok(accrual.skipped_unknown_base >= 2);
});

await check('H2 accruing again appends nothing', async () => {
  await as(U.mgrA, A);
  const before = Number((await one(`select count(*) as n from affiliate_commission_ledger`)).n);
  const r = (await one(`select public.affiliate_accrue_commissions($1,'2026-11-01','2026-11-05') as r`, [progA])).r;
  assert.equal(r.entries_accrued + r.entries_reduced, 0);
  assert.equal(Number((await one(`select count(*) as n from affiliate_commission_ledger`)).n), before);
});

await check('H3 the ledger cannot be edited or deleted by anyone, the service role included', async () => {
  await as(null, null);
  await assert.rejects(db.query(`update affiliate_commission_ledger set amount_cents = 1`), /append-only/);
  await assert.rejects(db.query(`delete from affiliate_commission_ledger`), /append-only/);
});

await check('H4 a manual adjustment needs the money gate and a memo', async () => {
  await as(U.mgrA, A);
  await assert.rejects(db.query(
    `insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, source, memo)
     values ($1,$2,$3,'manual_adjustment',100,'USD','manual','bonus')`, [A, progA, affPat]));
  await as(U.finA, A);
  await assert.rejects(db.query(
    `insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, source)
     values ($1,$2,$3,'manual_adjustment',100,'USD','manual')`, [A, progA, affPat]));
  await assert.rejects(db.query(
    `insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, source, memo)
     values ($1,$2,$3,'accrual',100,'USD','manual','x')`, [A, progA, affPat]), 'a client may not forge an accrual');
});

// ── J (part 1): refund hold and payouts ───────────────────────────────────
await check('J1 nothing is payable inside the refund hold', async () => {
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set refund_hold_days = 30 where id = $1`, [progA]);
  await as(U.mgrA, A);
  await assert.rejects(db.query(`select public.affiliate_build_payout($1, '2026-11-10')`, [affPat]), /nothing payable/);
});

let payout1;
await check('J2 build after the hold; approval is the money gate and checks the total', async () => {
  await as(U.mgrA, A);
  payout1 = (await one(`select public.affiliate_build_payout($1, '2026-12-15') as id`, [affPat])).id;
  const p = await one(`select amount_cents, status, method from affiliate_payouts where id = $1`, [payout1]);
  assert.equal(p.status, 'draft');
  assert.equal(p.method, 'manual');
  assert.equal(Number(p.amount_cents), 500 + 800 + 200, 'orders 1001, 1002 and 1009');
  await assert.rejects(db.query(`select public.affiliate_approve_payout($1)`, [payout1]), /can_approve/);
  await assert.rejects(db.query(`insert into affiliate_payouts(company_entity_id, program_id, affiliate_id, currency, amount_cents) values ($1,$2,$3,'USD',1)`,
    [A, progA, affPat]), 'a client cannot create a payout row directly');
});

await check('J3 one ledger entry can be claimed by one payout', async () => {
  await as(U.mgrA, A);
  await assert.rejects(db.query(`select public.affiliate_build_payout($1, '2026-12-15')`, [affPat]), /nothing payable/);
});

await check('J4 a non-manual payout cannot be recorded as paid; manual needs reference and evidence', async () => {
  await as(U.finA, A);
  await db.query(`select public.affiliate_approve_payout($1)`, [payout1]);
  await asSuper();
  await db.query(`update affiliate_payouts set method = 'stripe_connect_express' where id = $1`, [payout1]);
  await as(U.finA, A);
  await assert.rejects(db.query(`select public.affiliate_mark_payout_paid($1,'tr_123','stripe dashboard')`, [payout1]), /not implemented/);
  await asSuper();
  await db.query(`update affiliate_payouts set method = 'manual' where id = $1`, [payout1]);
  await as(U.finA, A);
  await assert.rejects(db.query(`select public.affiliate_mark_payout_paid($1,'','')`, [payout1]), /reference AND evidence/);
  await as(U.mgrA, A);
  await assert.rejects(db.query(`select public.affiliate_mark_payout_paid($1,'ACH-1','bank statement')`, [payout1]), /can_approve/);
  await as(U.finA, A);
  await db.query(`select public.affiliate_mark_payout_paid($1,'ACH-1','bank statement line 2026-12-16')`, [payout1]);
});

await check('H5/J5 a refund after payout appends a negative entry and a negative balance', async () => {
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 50 where order_id = '1001'`);
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]);
  const r = (await one(`select public.affiliate_accrue_commissions($1,'2026-11-01','2026-11-05') as r`, [progA])).r;
  assert.equal(r.entries_reduced, 1);
  const neg = await one(`select amount_cents, kind from affiliate_commission_ledger where order_id = '1001' and amount_cents < 0`);
  assert.equal(Number(neg.amount_cents), -500);
  assert.equal(neg.kind, 'refund_adjustment');
  const orig = await one(`select amount_cents from affiliate_commission_ledger where order_id = '1001' and amount_cents > 0`);
  assert.equal(Number(orig.amount_cents), 500, 'the original accrual is untouched');
  const bal = await one(`select earned_cents, paid_cents, unclaimed_cents from affiliate_balances_v where affiliate_id = $1`, [affPat]);
  assert.equal(Number(bal.paid_cents), 1500);
  assert.equal(Number(bal.unclaimed_cents), -500, 'a refund after payout is money owed back, shown as such');
});

await check('H6 a fully refunded order takes back a flat fee', async () => {
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 25 where order_id = '1010'`);
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]);
  await db.query(`select public.affiliate_accrue_commissions($1,'2026-11-01','2026-11-05')`, [progA]);
  const sum = await one(`select sum(amount_cents) as s from affiliate_commission_ledger where order_id = '1010'`);
  assert.equal(Number(sum.s), 0);
});

// ── I: periods ────────────────────────────────────────────────────────────
let period;
await check('I1 a manager may open and submit a period but not approve it', async () => {
  await as(U.mgrA, A);
  period = (await one(`insert into affiliate_commission_periods(company_entity_id, program_id, period_start, period_end) values ($1,$2,'2026-11-06','2026-11-30') returning id`, [A, progA])).id;
  await db.query(`select public.affiliate_submit_period($1)`, [period]);
  await assert.rejects(db.query(`update affiliate_commission_periods set status = 'approved', approved_by = $1, approved_at = now() where id = $2`, [U.mgrA, period]),
    /approve through/);
  await assert.rejects(db.query(`select public.affiliate_approve_period($1)`, [period]), /can_approve/);
});

await check('J6 an entry in an unapproved period is not payable; approval releases it', async () => {
  await asSuper();
  await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
                  values ($1,'a.myshopify.com','1020','USD',100,0,'["SAM15"]','2026-11-07T18:00:00Z')`, [A]);
  await as(U.ownerA, A);
  await db.query(`update affiliate_codes set ends_on = null where code = 'SAM15'`);
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-06','2026-11-30')`, [progA]);
  await db.query(`select public.affiliate_accrue_commissions($1,'2026-11-06','2026-11-30')`, [progA]);
  const e = await one(`select period_id from affiliate_commission_ledger where order_id = '1020'`);
  assert.equal(e.period_id, period, 'the entry lands in the period containing its order day');
  // Sam's 1004 entry (no period) is payable after the hold; 1020 is not until approval.
  const p = (await one(`select public.affiliate_build_payout($1, '2027-01-31') as id`, [affSam])).id;
  const amt = Number((await one(`select amount_cents from affiliate_payouts where id = $1`, [p])).amount_cents);
  assert.equal(amt, 400, 'only order 1004 -- 1020 waits for its period');
  await as(U.finA, A);
  await db.query(`select public.affiliate_void_payout($1,'rebuild after period approval')`, [p]);
  await db.query(`select public.affiliate_approve_period($1,'reviewed')`, [period]);
  await as(U.mgrA, A);
  const p2 = (await one(`select public.affiliate_build_payout($1, '2027-01-31') as id`, [affSam])).id;
  assert.equal(Number((await one(`select amount_cents from affiliate_payouts where id = $1`, [p2])).amount_cents), 1400,
    'voiding released 1004 and approval released 1020');
  await assert.rejects(db.query(`select public.affiliate_accrue_commissions($1,'2026-11-06','2026-11-30',$2)`, [progA, period]),
    /already approved/, 'an approved period takes no new entries');
});

// ── C + K: tokens and the portal ──────────────────────────────────────────
await check('C1 no client role can read a token hash; the state view hides it', async () => {
  await as(null, null);
  await db.query(`select public.affiliate_issue_access_token($1,$2,'portal','hash-pat',now() + interval '30 days',$3)`, [A, progA, affPat]);
  await as(U.ownerA, A);
  await assert.rejects(db.query(`select token_hash from affiliate_access_tokens`));
  const cols = (await all(`select column_name from information_schema.columns where table_name = 'affiliate_access_token_state_v'`)).map((r) => r.column_name);
  assert.ok(!cols.includes('token_hash'));
  assert.equal((await all(`select * from affiliate_access_token_state_v`)).length, 1);
  await as(U.ownerB, B);
  assert.equal((await all(`select * from affiliate_access_token_state_v`)).length, 0, 'the definer view filters by company');
});

await check('C2 the portal functions are service-role only', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query(`select * from public.affiliate_portal_resolve('hash-pat')`), /permission denied/);
  await assert.rejects(db.query(`select public.affiliate_portal_statement('hash-pat')`), /permission denied/);
  await assert.rejects(db.query(`select public.affiliate_issue_access_token($1,$2,'portal','x',now() + interval '1 day',$3)`, [A, progA, affPat]), /permission denied/);
});

// Shared by K9..K9d: the rep's record at the OTHER company, and a
// look-alike address that must never match it.
let patB; let evil;
await check('K9 the brand menu is this email\'s records only, and a signup link gets none', async () => {
  await asSuper();
  // The same person, same address, on a SECOND company -- which is what
  // "reps two brands" is -- plus a look-alike address that must not match.
  const progB = (await one(`insert into affiliate_programs(company_entity_id,name,slug,status,commission_percent)
                            values ($1,'Creators','creators-b','active',10) returning id`, [B])).id;
  patB = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                     values ($1,$2,'Sam','  SAM@Creator.test ','active',1,now()) returning id`, [B, progB])).id;
  // Terminated, and in a program of its own because one address can hold only
  // one record per program.
  const progBOld = (await one(`insert into affiliate_programs(company_entity_id,name,slug,status,commission_percent)
                               values ($1,'Retired','retired-b','active',10) returning id`, [B])).id;
  const gone = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status)
                           values ($1,$2,'Sam Old','sam@creator.test','terminated') returning id`, [B, progBOld])).id;
  evil = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                           values ($1,$2,'Someone Else','sam@creator.test.evil','active',1,now()) returning id`, [B, progBOld])).id;
  // The rep's own session: minted the way sign-in mints, so the database
  // knows the raw token went only to the address on file.
  await db.query(`select public.affiliate_portal_issue_mailed_token($1,$2,$3,'hash-sam-portal', now() + interval '1 day','sam@creator.test')`, [A, progA, affSam]);
  // Opened, so the next mint for this affiliate cannot revoke it: a refusal
  // below must come from mailed_only, never from a revoked link.
  await db.query(`update affiliate_access_tokens set first_used_at = now() where token_hash = 'hash-sam-portal'`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
                  values ($1,$2,$3,'signup','hash-sam-signup', now() + interval '1 day')`, [A, progA, affSam]);

  const rows = await all(`select * from public.affiliate_portal_brands('hash-sam-portal')`);
  assert.deepEqual(rows.map((r) => r.affiliate_id).sort(), [affSam, patB].sort());
  assert.equal(rows.find((r) => r.affiliate_id === affSam).is_current, true);
  assert.equal(rows.find((r) => r.affiliate_id === patB).is_current, false);
  assert.ok(!rows.some((r) => r.affiliate_id === gone), 'a terminated record is not a brand to switch to');
  assert.ok(!rows.some((r) => r.affiliate_id === evil), 'a look-alike address is not the same address');

  // A signup link is part-way through accepting ONE brand: no session, no menu.
  assert.equal((await all(`select * from public.affiliate_portal_brands('hash-sam-signup')`)).length, 0);
  assert.equal((await all(`select * from public.affiliate_portal_brands('nope')`)).length, 0);
});

await check('K9b a portal token its requester holds, not the mailbox, gets no brands', async () => {
  await asSuper();
  // Exactly what affiliate-invite's staff `portal_link` mints: a manager of
  // THIS company holds the raw URL (mailing it is optional), and what signup
  // acceptance hands back has the same shape. Either would otherwise carry a
  // manager of one company into another company's portal.
  await db.query(`select public.affiliate_issue_access_token($1,$2,'portal','hash-staff-issued', now() + interval '1 day',$3,null,$4)`,
    [A, progA, affSam, U.mgrA]);
  await db.query(`update affiliate_access_tokens set first_used_at = now() where token_hash = 'hash-staff-issued'`);
  await db.query(`select public.affiliate_issue_access_token($1,$2,'portal','hash-accept-returned', now() + interval '1 day',$3)`,
    [A, progA, affSam]);
  for (const h of ['hash-staff-issued', 'hash-accept-returned']) {
    assert.equal((await all(`select * from public.affiliate_portal_brands($1)`, [h])).length, 0,
      `${h} must not enumerate another company`);
    await assert.rejects(db.query(`select public.affiliate_portal_switch_token($1,$2,'hash-new', now() + interval '1 day')`, [h, patB]),
      /cannot switch brands/);
  }
  // The binding is the whole difference, and nothing sets it by default.
  assert.deepEqual(await all(`select token_hash, mailed_to_hash is not null as bound from affiliate_access_tokens
                               where token_hash in ('hash-sam-portal','hash-staff-issued','hash-accept-returned')
                               order by token_hash`), [
    { token_hash: 'hash-accept-returned', bound: false },
    { token_hash: 'hash-sam-portal', bound: true },
    { token_hash: 'hash-staff-issued', bound: false },
  ]);
  // A mint cannot bind a token to an address that is not the affiliate's, so
  // an edit racing the mint aborts it instead of binding the wrong recipient.
  await assert.rejects(db.query(`select public.affiliate_portal_issue_mailed_token($1,$2,$3,'hash-wrong', now() + interval '1 day','someone@else.test')`,
    [A, progA, affSam]), /not the address on this affiliate/);
});

await check('K9c changing the address AFTER the link was mailed closes the door', async () => {
  await asSuper();
  // The sequence review cycle 2 named: a manager of company A holds a
  // genuinely mailed link for an affiliate whose address they control, then
  // edits that affiliate's address to a victim who reps company B. The token
  // is still a real mailed token -- but it is bound to the address it was
  // mailed to, which this affiliate no longer carries, so it fails closed.
  // In a program of its own, which is what the attack would choose: one
  // address can hold only one record per program.
  const progA2 = (await one(`insert into affiliate_programs(company_entity_id,name,slug,status,commission_percent)
                             values ($1,'Side','side-a','active',10) returning id`, [A])).id;
  const mine = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                           values ($1,$2,'Mine','manager@a.test','active',1,now()) returning id`, [A, progA2])).id;
  await db.query(`select public.affiliate_portal_issue_mailed_token($1,$2,$3,'hash-mine', now() + interval '1 day','manager@a.test')`, [A, progA2, mine]);
  assert.deepEqual((await all(`select affiliate_id from public.affiliate_portal_brands('hash-mine')`)).map((r) => r.affiliate_id), [mine],
    'before the edit it sees only its own record');

  await as(U.mgrA, A);
  const { rowCount } = await db.query(`update affiliates set contact_email = 'sam@creator.test' where id = $1`, [mine]);
  assert.equal(rowCount, 1, 'a manager really can rewrite the address on their own company');
  await asSuper();

  assert.equal((await all(`select * from public.affiliate_portal_brands('hash-mine')`)).length, 0,
    'the mailed link does not follow the field into another company');
  await assert.rejects(db.query(`select public.affiliate_portal_switch_token('hash-mine',$1,'hash-stolen', now() + interval '1 day')`, [patB]),
    /cannot switch brands/, 'and it cannot switch to the victim\'s record either');
  assert.equal((await all(`select * from affiliate_access_tokens where token_hash = 'hash-stolen'`)).length, 0, 'nothing was minted');
});

await check('K9d a switch moves only to a record on the same mailed address', async () => {
  await asSuper();
  const before = await all(`select id from affiliate_access_tokens where token_hash = 'hash-sam-portal'`);
  assert.equal(before.length, 1);
  // The rep's own record is not a destination, and neither is a stranger's.
  for (const target of [affSam, evil]) {
    await assert.rejects(db.query(`select public.affiliate_portal_switch_token('hash-sam-portal',$1,'hash-no', now() + interval '1 day')`, [target]),
      /not on this account/);
  }
  // The sibling is, and the new token inherits the same binding.
  await db.query(`select public.affiliate_portal_switch_token('hash-sam-portal',$1,'hash-switched', now() + interval '1 day')`, [patB]);
  const t = await one(`select affiliate_id, company_entity_id, purpose, mailed_to_hash from affiliate_access_tokens where token_hash = 'hash-switched'`);
  assert.equal(t.affiliate_id, patB);
  assert.equal(t.company_entity_id, B, 'the new session belongs to the other company, and only to it');
  assert.equal(t.purpose, 'portal');
  assert.equal(t.mailed_to_hash, (await one(`select public.affiliate_contact_key('SAM@Creator.test ') as k`)).k,
    'bound to the same address, normalized, so a second switch works');
});

await check('K10 the brand menu is service-role only', async () => {
  await as(U.ownerA, A);
  // Said once more as a privilege, because the signed-in role above is only
  // one of the two client roles the browser can reach the database as.
  await asSuper();
  const granted = await all(`select r as role, f as fn
                               from unnest(array['anon','authenticated']) r,
                                    unnest(array['public.affiliate_portal_brands(text)',
                                                 'public.affiliate_portal_issue_mailed_token(uuid,uuid,uuid,text,timestamptz,text)',
                                                 'public.affiliate_portal_switch_token(text,uuid,text,timestamptz)']) f
                              where has_function_privilege(r, f, 'execute')`);
  assert.deepEqual(granted, []);
});

await check('K1 unknown, expired and revoked links resolve to no row', async () => {
  await as(null, null);
  assert.equal((await all(`select * from public.affiliate_portal_resolve('nope')`)).length, 0);
  await asSuper();
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
                  values ($1,$2,$3,'portal','hash-old', now() - interval '1 minute')`, [A, progA, affPat]);
  await as(null, null);
  assert.equal((await all(`select * from public.affiliate_portal_resolve('hash-old')`)).length, 0);
  const live = await all(`select * from public.affiliate_portal_resolve('hash-pat')`);
  assert.equal(live.length, 1);
  assert.equal(live[0].company_title, 'Brand A');
});

await check('K2 a link cannot be minted for another company\'s affiliate', async () => {
  await as(null, null);
  await assert.rejects(db.query(`select public.affiliate_issue_access_token($1,$2,'portal','hash-x',now() + interval '1 day',$3)`, [B, progB, affPat]),
    /does not belong/);
});

await check('K3 stale terms are refused; current terms activate; acceptance is idempotent', async () => {
  await as(U.mgrA, A);
  const invitee = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, from_prospect_id)
                              values ($1,$2,'Coach Pat 2','pat2@coach.test','invited',$3) returning id`, [A, progA, prospect])).id;
  await as(null, null);
  await db.query(`select public.affiliate_issue_access_token($1,$2,'signup','hash-signup',now() + interval '7 days',$3)`, [A, progA, invitee]);
  await as(U.ownerA, A);
  const before = (await one(`select terms_version from affiliate_programs where id = $1`, [progA])).terms_version;
  // A version number alone does not move; the text moving moves it.
  await db.query(`update affiliate_programs set terms_version = terms_version + 5 where id = $1`, [progA]);
  assert.equal((await one(`select terms_version from affiliate_programs where id = $1`, [progA])).terms_version, before);
  await db.query(`update affiliate_programs set terms_markdown = 'Be nicer.' where id = $1`, [progA]);
  const bumped = await one(`select terms_version, terms_updated_at from affiliate_programs where id = $1`, [progA]);
  assert.equal(bumped.terms_version, before + 1, 'editing the terms text must bump the version');
  assert.ok(bumped.terms_updated_at);
  assert.equal(before + 1, 2);
  await as(null, null);
  await assert.rejects(db.query(`select public.affiliate_portal_accept_terms('hash-signup','Pat',1)`), /updated/);
  const r = (await one(`select public.affiliate_portal_accept_terms('hash-signup','Pat',2,'{"ip":"203.0.113.9"}') as r`)).r;
  assert.equal(r.status, 'active');
  const a = await one(`select status, terms_version_accepted from affiliates where id = $1`, [invitee]);
  assert.equal(a.status, 'active');
  assert.equal(a.terms_version_accepted, 2);
  assert.equal((await all(`select * from public.affiliate_portal_resolve('hash-signup')`)).length, 0, 'the signup link is spent');
  const p = await one(`select status from affiliate_prospects where id = $1`, [prospect]);
  assert.equal(p.status, 'signed_up');
});

await check('K4 the statement shows earnings but no order ids', async () => {
  await as(null, null);
  const s = (await one(`select public.affiliate_portal_statement('hash-pat') as s`)).s;
  assert.equal(s.currency, 'USD');
  assert.ok(Number(s.totals.earned_cents) > 0);
  assert.ok(Array.isArray(s.codes) && s.codes.some((c) => c.code === 'PAT10'));
  const text = JSON.stringify(s);
  for (const id of ['1001', '1002', '1009', '#1001']) assert.ok(!text.includes(`"${id}"`), `order ${id} leaked into the statement`);
  assert.ok(!text.includes('customer'), 'no customer data');
});

await check('K5 invite-only refuses applications; open intake creates a prospect, never an affiliate', async () => {
  await as(null, null);
  await assert.rejects(db.query(`select public.affiliate_portal_apply($1,'creators','new@c.test','New Person')`, [A]), /not accepting/);
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set intake_mode = 'open' where id = $1`, [progA]);
  await as(null, null);
  const before = Number((await one(`select count(*) as n from affiliates where company_entity_id = $1`, [A])).n);
  const r = (await one(`select public.affiliate_portal_apply($1,'creators','New@C.test','New Person','instagram','@newperson') as r`, [A])).r;
  assert.ok(r.prospect_id);
  assert.equal(Number((await one(`select count(*) as n from affiliates where company_entity_id = $1`, [A])).n), before);
  const p = await one(`select source, status, contact_email from affiliate_prospects where id = $1`, [r.prospect_id]);
  assert.deepEqual([p.source, p.status, p.contact_email], ['applied', 'new', 'new@c.test']);
  await assert.rejects(db.query(`select public.affiliate_portal_apply($1,'creators','someone@blocked.test','Blocked','web','@blocked')`, [A]),
    /cannot be added/, 'a suppressed domain cannot re-enter the pipeline through the form');
  await assert.rejects(db.query(`select public.affiliate_portal_apply($1,'creators','x@y.test','X')`, [B]), /not accepting/,
    'company B has no open program by that slug');
  const unknown = await db.query(`select public.affiliate_portal_apply($1,'no-such-slug','x@y.test','X')`, [A]).catch((e) => e);
  const closed = await db.query(`select public.affiliate_portal_apply($1,'creators','x@y.test','X')`, [B]).catch((e) => e);
  assert.equal(unknown.message, closed.message, 'an unknown slug and a closed program must be indistinguishable');
  assert.equal(unknown.code, closed.code);
  await assert.rejects(db.query(`select public.affiliate_portal_apply($1,'creators','js@c.test','JS','web',null,'javascript:alert(1)')`, [A]), /https/,
    'a script URL cannot be submitted as a profile link');
  await asSuper();
  await assert.rejects(db.query(`insert into affiliate_prospects(company_entity_id, program_id, handle, profile_url) values ($1,$2,'@js','javascript:alert(1)')`, [A, progA]),
    /check/i, 'no writer, the service role included, can store a script URL');
});

// ── M: discovery bookkeeping ───────────────────────────────────────────────
await check('M1 sync_jobs learns affiliate_discovery without losing what it had', async () => {
  await as(null, null);
  for (const t of ['shopify', 'klaviyo', 'affiliate_discovery']) {
    await db.query(`insert into sync_jobs(company_entity_id, job_type, status) values ($1,$2,'ok')`, [A, t]);
  }
  await assert.rejects(db.query(`insert into sync_jobs(company_entity_id, job_type, status) values ($1,'nonsense','ok')`, [A]));
});

await check('M2 discovery run rows are a measurement: no client may write one', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query(
    `insert into affiliate_discovery_runs(company_entity_id, program_id, run_id, provider, results_returned) values ($1,$2,gen_random_uuid(),'dataforseo',999)`,
    [A, progA]));
  await as(null, null);
  await db.query(`insert into affiliate_discovery_runs(company_entity_id, program_id, run_id, provider, status) values ($1,$2,gen_random_uuid(),'dataforseo','ok')`, [A, progA]);
  await as(U.ownerB, B);
  assert.equal((await all(`select * from affiliate_discovery_runs`)).length, 0);
});

// ── L: views keep tenants apart ───────────────────────────────────────────
await check('L1 every reading view is tenant-scoped', async () => {
  await as(U.ownerB, B);
  for (const v of ['affiliate_balances_v', 'affiliate_performance_v', 'affiliate_program_health_v', 'shopify_order_discount_codes_v']) {
    const rows = await all(`select company_entity_id from ${v}`);
    assert.ok(rows.every((r) => r.company_entity_id === B), `${v} leaked company A into company B`);
  }
  const reloptions = await all(`select c.relname, c.reloptions from pg_class c where c.relname in
    ('affiliate_balances_v','affiliate_performance_v','affiliate_program_health_v','shopify_order_discount_codes_v')`);
  for (const r of reloptions) assert.ok(String(r.reloptions).includes('security_invoker=true'), `${r.relname} must be security_invoker`);
});

// ── R: review cycle 1 regressions ────────────────────────────────────────
// Each check below is a defect the first independent review found, pinned so
// it cannot come back.
const orderA = async (id, day, code, subtotal, refunded = 0) => {
  await asSuper();
  await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
                  values ($1,'a.myshopify.com',$2,'USD',$3,$4,$5,$6)`, [A, id, subtotal, refunded, JSON.stringify([code]), `${day}T18:00:00Z`]);
};
const settle = async () => {
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-01','2026-11-05')`, [progA]);
  return (await one(`select public.affiliate_accrue_commissions($1,'2026-11-01','2026-11-05') as r`, [progA])).r;
};
const ledgerSum = async (orderId) => Number((await one(`select coalesce(sum(amount_cents),0) as s from affiliate_commission_ledger where order_id = $1`, [orderId])).s);
const newActive = async (name, code) => {
  await as(U.mgrA, A);
  const id = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
    values ($1,$2,$3,$4,'active',1,now()) returning id`, [A, progA, name, `${name.toLowerCase()}@creator.test`])).id;
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,$4,'2026-10-01')`, [A, progA, id, code]);
  return id;
};

await check('R1 an order cancelled AFTER its commission accrued is reversed', async () => {
  await newActive('Cleo', 'CLEO');
  await orderA('1030', '2026-11-02', 'CLEO', 40);
  await settle();
  assert.equal(await ledgerSum('1030'), 400);
  await asSuper();
  await db.query(`update shopify_orders set cancelled_at = now() where order_id = '1030'`);
  const r = await settle();
  assert.ok(r.entries_reduced >= 1);
  assert.equal(await ledgerSum('1030'), 0, 'the cancellation takes the commission back');
  const a = await one(`select basis, commissionable_cents from affiliate_attributions where order_id = '1030'`);
  assert.deepEqual([a.basis, Number(a.commissionable_cents)], ['order_cancelled', 0]);
});

await check('R1b a cancelled order is reversed even after its code was retired', async () => {
  await newActive('Ivo', 'IVO');
  await orderA('1036', '2026-11-02', 'IVO', 30);
  await settle();
  assert.equal(await ledgerSum('1036'), 300);
  await as(U.mgrA, A);
  await db.query(`update affiliate_codes set status = 'retired' where code = 'IVO' and company_entity_id = $1`, [A]);
  await asSuper();
  await db.query(`update shopify_orders set cancelled_at = now() where order_id = '1036'`);
  await settle();
  assert.equal(await ledgerSum('1036'), 0, 'retiring the code does not keep a cancelled sale payable');
  const a = await one(`select basis, commissionable_cents, affiliate_id is not null as has_aff from affiliate_attributions where order_id = '1036'`);
  assert.deepEqual([a.basis, Number(a.commissionable_cents), a.has_aff], ['order_cancelled', 0, true]);
});

await check('R2 a refund still reverses commission for an affiliate who was paused since', async () => {
  const rae = await newActive('Rae', 'RAE');
  await orderA('1031', '2026-11-02', 'RAE', 60);
  await settle();
  assert.equal(await ledgerSum('1031'), 600);
  await as(U.mgrA, A);
  await db.query(`update affiliates set status = 'paused' where id = $1`, [rae]);
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 60 where order_id = '1031'`);
  await settle();
  assert.equal(await ledgerSum('1031'), 0, 'paused means no NEW earnings, not keeping refunded ones');
  // And paused still earns nothing new.
  await orderA('1032', '2026-11-03', 'RAE', 50);
  await settle();
  assert.equal(await ledgerSum('1032'), 0);
});

await check('R3 a refund that lands between building and approving a payout blocks the approval', async () => {
  const quinn = await newActive('Quinn', 'QUINN');
  await orderA('1033', '2026-11-02', 'QUINN', 100);
  await settle();
  await as(U.mgrA, A);
  const draft = (await one(`select public.affiliate_build_payout($1, '2027-02-01') as id`, [quinn])).id;
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 100 where order_id = '1033'`);
  await settle();
  await as(U.finA, A);
  await assert.rejects(db.query(`select public.affiliate_approve_payout($1)`, [draft]), /arrived after this draft was built/);
  assert.equal((await one(`select status from affiliate_payouts where id = $1`, [draft])).status, 'draft');
});

await check('R4 a period cannot be born approved, and an approved one cannot be reopened', async () => {
  await as(U.mgrA, A);
  await assert.rejects(db.query(`insert into affiliate_commission_periods(company_entity_id, program_id, period_start, period_end, status, approved_by, approved_at)
    values ($1,$2,'2027-01-01','2027-01-31','approved',$3,now())`, [A, progA, U.mgrA]), /starts open/);
  await assert.rejects(db.query(`update affiliate_commission_periods set status = 'open' where id = $1`, [period]), /cannot be reopened/);
  await assert.rejects(db.query(`update affiliate_commission_periods set period_end = '2026-12-31' where id = $1`, [period]), /cannot be reopened/);
  await assert.rejects(db.query(`update affiliate_commission_periods set approved_at = now() where id = $1`, [period]), /approve through/);
  await db.query(`update affiliate_commission_periods set note = 'reviewed twice' where id = $1`, [period]);
});

await check('R5 a row cannot point at another company\'s program, affiliate or prospect', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email) values ($1,$2,'x','x@cross.test')`, [A, progB]),
    /same_co|violates foreign key/);
  await asSuper();
  await assert.rejects(db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email) values ($1,$2,'x','x@cross.test')`, [A, progB]),
    /same_co|violates foreign key/, 'not even the service role can store the inconsistent pair');
  const n = Number((await one(`select count(*) as n from pg_constraint where contype = 'f' and conname like '%\_same\_co'`)).n);
  assert.ok(n >= 15, `every affiliate-to-affiliate reference has a company twin (found ${n})`);
});

await check('R6 an anonymous application never replaces a reviewed prospect\'s email', async () => {
  await asSuper();
  await db.query(`update affiliate_prospects set status = 'approved', contact_email = 'pat@coach.test' where id = $1`, [prospect]);
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set intake_mode = 'open' where id = $1`, [progA]);
  await as(null, null);
  await db.query(`select public.affiliate_portal_apply($1,'creators','evil@attacker.test','Not Pat','youtube','@coachpat','https://youtube.com/@coachpat')`, [A]);
  const p = await one(`select contact_email, display_name, status, evidence from affiliate_prospects where id = $1`, [prospect]);
  assert.equal(p.contact_email, 'pat@coach.test');
  assert.equal(p.display_name, 'Coach Pat');
  assert.equal(p.status, 'approved');
  assert.equal(p.evidence.last_application.applicant_email, 'evil@attacker.test', 'the application is kept for a person to read');
});

await check('R7 a period\'s total is the whole period, from the database', async () => {
  await as(U.mgrA, A);
  const v = await one(`select amount_cents, entry_count from affiliate_period_totals_v where period_id = $1`, [period]);
  const l = await one(`select sum(amount_cents) as s, count(*) as n from affiliate_commission_ledger where period_id = $1`, [period]);
  assert.equal(Number(v.amount_cents), Number(l.s));
  assert.equal(Number(v.entry_count), Number(l.n));
  await as(U.ownerB, B);
  assert.equal((await all(`select * from affiliate_period_totals_v`)).length, 0, 'tenant-scoped through the ledger RLS');
});

await check('R8 the payment file is built only from payouts the database just confirmed', async () => {
  const una = await newActive('Una', 'UNA');
  await orderA('1034', '2026-11-02', 'UNA', 100);
  const vic = await newActive('Vic', 'VIC');
  await orderA('1035', '2026-11-02', 'VIC', 100);
  await settle();
  await as(U.mgrA, A);
  const p1 = (await one(`select public.affiliate_build_payout($1, '2027-02-01') as id`, [una])).id;
  const p2 = (await one(`select public.affiliate_build_payout($1, '2027-02-01') as id`, [vic])).id;
  await as(U.finA, A);
  await db.query(`select public.affiliate_approve_payout($1)`, [p1]);
  await db.query(`select public.affiliate_approve_payout($1)`, [p2]);
  // Someone else voids p2 while this page still shows it as approved.
  await db.query(`select public.affiliate_void_payout($1,'duplicate')`, [p2]);
  await as(U.mgrA, A);
  const r = (await one(`select public.affiliate_claim_payout_export($1, $2::uuid[]) as r`, [progA, `{${p1},${p2}}`])).r;
  assert.deepEqual(r.payouts.map((x) => x.id), [p1], 'the voided payout is not in the file');
  assert.deepEqual(r.skipped, [p2]);
  assert.equal((await one(`select status from affiliate_payouts where id = $1`, [p1])).status, 'exported');
  const again = (await one(`select public.affiliate_claim_payout_export($1, null, $2) as r`, [progA, r.batch_id])).r;
  assert.deepEqual(again.payouts, r.payouts, 'a lost file downloads again exactly as confirmed');
  await assert.rejects(db.query(`select public.affiliate_claim_payout_export($1, $2::uuid[])`, [progA, `{${p2}}`]), /still approved/);
  assert.equal((await one(`select public.affiliate_set_payout_export_fingerprint($1,'abc') as n`, [r.batch_id])).n, 1);
});

await check('R9 the staff gate returns the company it judged, or nothing', async () => {
  await as(U.mgrA, A);
  assert.equal((await one(`select public.affiliate_managed_company() as c`)).c, A);
  await as(U.memberA, A);
  assert.equal((await one(`select public.affiliate_managed_company() as c`)).c, null);
  await as(U.mgrAB, B);
  assert.equal((await one(`select public.affiliate_managed_company() as c`)).c, null, 'a manager of A is not one of B');
});

await check('R10 accrual, payout build and approval take the program money lock', async () => {
  // Concurrency itself cannot be exercised on single-connection PGlite; the
  // lock is pinned by structure instead.
  await asSuper();
  for (const f of ['affiliate_accrue_commissions(uuid,date,date,uuid)', 'affiliate_build_payout(uuid,date)',
                   'affiliate_approve_payout(uuid)', 'affiliate_claim_payout_export(uuid,uuid[],uuid)']) {
    const src = (await one(`select pg_get_functiondef('public.${f}'::regprocedure) as s`)).s;
    if (/affiliate_lock_program_money\(/.test(src)) continue;
    // 20261203080000 made build and approve thin gates over a '<name>_for' core.
    // That keeps the guarantee, because the lock is a pg_advisory_xact_lock held
    // for the whole transaction -- but only while the core itself is out of a
    // client's reach, or the gate can simply be stepped around.
    const cores = (await db.query(`select p.proname, pg_get_functiondef(p.oid) as s, p.oid::text as oid
                                     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                    where n.nspname = 'public' and p.proname like 'affiliate\\_%\\_for'`)).rows
      .filter((r) => src.includes(`${r.proname}(`) && /affiliate_lock_program_money\(/.test(r.s));
    assert.ok(cores.length, `${f} neither takes the money lock nor delegates to a core that does`);
    for (const core of cores) {
      for (const role of ['authenticated', 'anon']) {
        assert.equal((await one(`select has_function_privilege($1, $2::oid, 'execute') as x`, [role, core.oid])).x,
          false, `${role} can call ${core.proname}, so the ${f} gate is bypassable`);
      }
    }
  }
});

// ── P: a rep's photo and the program's outreach message (20261111020000) ──
await check('P1 a rep photo must be an https address; a removed photo is a flag, not a blank', async () => {
  await asSuper();
  const aff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email)
    values ($1, $2, 'Photo Rep', 'photo-rep@example.com') returning id, photo_url, photo_hidden`, [A, progA]));
  assert.equal(aff.photo_url, null);
  assert.equal(aff.photo_hidden, false, 'a new rep shows the photo found for them');
  await db.query('update affiliates set photo_url = $1 where id = $2', ['https://x.supabase.co/storage/v1/object/public/affiliate-feed-images/a/b.jpg?v=1', aff.id]);
  for (const bad of ['http://example.com/a.jpg', 'javascript:alert(1)', 'https://e.com/a.jpg" onerror="x']) {
    await assert.rejects(db.query('update affiliates set photo_url = $1 where id = $2', [bad, aff.id]), /affiliates_photo_url_https/, bad);
  }
  await db.query('delete from affiliates where id = $1', [aff.id]);
});

await check('P2 a program outreach message must keep {signup_link}; blank means SILO\'s own', async () => {
  await asSuper();
  await db.query('update affiliate_programs set outreach_subject = null, outreach_body = null where id = $1', [progA]);
  await db.query('update affiliate_programs set outreach_subject = $1, outreach_body = $2 where id = $3', ['Hi from us', 'Join here: {signup_link}', progA]);
  await assert.rejects(db.query('update affiliate_programs set outreach_body = $1 where id = $2', ['No link at all', progA]), /affiliate_programs_outreach_message/);
  await assert.rejects(db.query('update affiliate_programs set outreach_subject = $1 where id = $2', ['  ', progA]), /affiliate_programs_outreach_message/);
  await db.query('update affiliate_programs set outreach_subject = null, outreach_body = null where id = $1', [progA]);
});


// ── L: PayPal payouts -- the first rail that moves money ─────────────────
// The money is the COMPANY's, from their own PayPal to their own affiliates.
// What is tested here is the three things that make that safe: the credential
// is unreadable by every client role, one payout can never be in flight
// twice, and "paid" is something the provider said rather than something a
// person clicked.
const payProg = await seedProgram(U.ownerA, A, 'paypal-rail', { payout_method: 'paypal_payouts' });
let payAff;
let payPayout;

await check('L1 the company PayPal credential is readable by no client role', async () => {
  await asSuper();
  await db.query(`insert into affiliate_payout_connections
      (company_entity_id, provider, environment, client_id, client_secret, account_email, payouts_enabled)
    values ($1, 'paypal', 'sandbox', 'client-abc', 'secret-xyz', 'pay@a.test', true)`, [A]);
  for (const role of ['authenticated', 'anon']) {
    await db.exec(`reset role; set role ${role};`);
    await assert.rejects(db.query('select client_secret from affiliate_payout_connections'),
      /permission denied/, `${role} may not read the credential`);
  }
  await asSuper();
});

await check('L2 members see whether payouts are connected, never the credential', async () => {
  await as(U.memberA, A);
  const row = await one('select * from affiliate_payout_connection_status_v');
  assert.equal(row.credentials_set, true, 'the view says it is configured');
  assert.equal(row.account_email, 'pay@a.test');
  assert.ok(!('client_secret' in row), 'client_secret is not a column of the status view');
  assert.ok(!('client_id' in row), 'client_id is not a column of the status view');
  // Another company's connection is not visible through the definer view.
  await as(U.ownerB, B);
  assert.equal((await all('select * from affiliate_payout_connection_status_v')).length, 0);
});

await check('L3 the send functions are service-role only', async () => {
  for (const user of [U.ownerA, U.finA]) {
    await as(user, A);
    for (const fn of ['affiliate_payout_send_claim', 'affiliate_payout_send_record']) {
      assert.equal(
        (await one(`select has_function_privilege($1, p.oid, 'execute') as can
                      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = $2`, ['authenticated', fn])).can,
        false, `${fn} is not executable by authenticated`);
    }
  }
  await asSuper();
});

await check('L4 a payout cannot be sent before it is approved, or without an address', async () => {
  await asSuper();
  payAff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status,
      terms_version_accepted, terms_accepted_at)
    values ($1, $2, 'PayPal Rep', 'rep@paypal.test', 'active', 1, now()) returning id`, [A, payProg])).id;
  payPayout = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status)
    values ($1, $2, $3, 'USD', 5000, 'paypal_payouts', 'draft') returning id`, [A, payProg, payAff])).id;

  await db.exec('set role service_role');
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $4, $2, $3)', [payPayout, 'sandbox', U.finA, A]),
    /only once it is approved/, 'a draft is not sendable');

  await asSuper();
  await db.query(`update affiliate_payouts set status = 'approved', approved_by = $2, approved_at = now()
    where id = $1`, [payPayout, U.finA]);

  await db.exec('set role service_role');
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $4, $2, $3)', [payPayout, 'sandbox', U.finA, A]),
    /has not given a PayPal address/, 'no address, no payment');

  await asSuper();
  await db.query(`insert into affiliate_payout_accounts
      (company_entity_id, affiliate_id, provider, payout_email) values ($1, $2, 'paypal', $3)`,
    [A, payAff, 'rep@paypal.test']);
});

await check('L4b another company\'s payout cannot be sent, even by the service role', async () => {
  await db.exec('reset role; set role service_role');
  // The id reaches this function from a request body and RLS does not apply to
  // the service role, so the company it was given is the only thing standing
  // between company B and paying company A's affiliate out of B's PayPal.
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $2, $3, $4)', [payPayout, B, 'sandbox', U.ownerB]),
    /belongs to another company/);
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $2, $3, $4)', [payPayout, null, 'sandbox', U.finA]),
    /belongs to another company/, 'and no company at all is not a pass');
  assert.equal((await one('select count(*)::int as n from affiliate_payout_sends where payout_id = $1', [payPayout])).n, 0,
    'no attempt was reserved');
});

await check('L4c nothing can be sent for an amount of nothing', async () => {
  // There is no guard for this in the send path ON PURPOSE: affiliate_payouts
  // refuses the row itself, so a zero or negative payout cannot exist to be
  // sent. That is the invariant the send path leans on, so it is asserted here.
  await asSuper();
  await assert.rejects(db.query(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status)
    values ($1, $2, $3, 'USD', 0, 'paypal_payouts', 'draft')`, [A, payProg, payAff]),
    /amount_cents/, 'a payout of zero cannot be stored');
  await assert.rejects(db.query(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status)
    values ($1, $2, $3, 'USD', -500, 'paypal_payouts', 'draft')`, [A, payProg, payAff]),
    /amount_cents/, 'nor a negative one');
});

await check('L5 one payout is never in flight twice', async () => {
  await db.exec('reset role; set role service_role');
  const claim = (await one('select affiliate_payout_send_claim($1, $4, $2, $3) as r', [payPayout, 'sandbox', U.finA, A])).r;
  assert.equal(claim.attempt, 1);
  assert.equal(claim.payout_email, 'rep@paypal.test');
  assert.equal(claim.amount_cents, 5000);
  // Deterministic, so the same attempt replayed is the same request to PayPal.
  assert.match(claim.request_id, /^silo-[0-9a-f]{32}-1$/);
  assert.equal(claim.sender_batch_id, claim.request_id);

  // The row exists BEFORE the provider is called, and it is state unknown:
  // the call may have been accepted, so another attempt is refused until it
  // has been reconciled.
  const send = await one('select * from affiliate_payout_sends where id = $1', [claim.send_id]);
  assert.equal(send.state, 'unknown');
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $4, $2, $3)', [payPayout, 'sandbox', U.finA, A]),
    /never reported an answer/, 'a timed-out attempt blocks a blind retry');

  // Accepted but not yet successful: still no second attempt.
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)',
    [claim.send_id, 'sent', 'BATCH1', 'ITEM1', 'PENDING']);
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $4, $2, $3)', [payPayout, 'sandbox', U.finA, A]),
    /already has an attempt in state sent/);

  // Sent to an address with no PayPal account. Money has left, nobody has it,
  // and it comes back after 30 days -- so this is NOT paid.
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)',
    [claim.send_id, 'unclaimed', 'BATCH1', 'ITEM1', 'UNCLAIMED']);
  assert.equal((await one('select status from affiliate_payouts where id = $1', [payPayout])).status, 'approved',
    'an unclaimed payment is not a paid payout');
});

await check('L5b a payout with a LIVE attempt in flight cannot be voided', async () => {
  // Voiding releases the commission entries so the next build can claim them.
  // With a real payment at the provider that is the same commission paid
  // twice. Its own payout, so L6 still has the attempt above to finish with.
  await asSuper();
  const vp = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 700, 'paypal_payouts', 'approved', $4, now()) returning id`, [A, payProg, payAff, U.finA])).id;
  await db.exec('set role service_role');
  const vc = (await one('select affiliate_payout_send_claim($1, $2, $3, $4) as r', [vp, A, 'live', U.finA])).r;
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)', [vc.send_id, 'sent', 'BATCHV', 'ITEMV', 'PENDING']);

  await as(U.finA, A);
  await assert.rejects(db.query(`select public.affiliate_void_payout($1, 'changed my mind')`, [vp]),
    /attempt in state sent/);
  assert.equal((await one('select status from affiliate_payouts where id = $1', [vp])).status, 'approved',
    'and it is still the payout it was');

  // Once the attempt is settled -- here the money came back -- the payout is
  // ordinary again, and can be voided or sent afresh.
  await db.exec('reset role; set role service_role');
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)', [vc.send_id, 'returned', 'BATCHV', 'ITEMV', 'RETURNED']);
  await as(U.finA, A);
  await db.query(`select public.affiliate_void_payout($1, 'came back from PayPal')`, [vp]);
  assert.equal((await one('select status from affiliate_payouts where id = $1', [vp])).status, 'void');

  // A SANDBOX attempt does not hold a payout hostage: no money moved, and
  // nothing was settled from it (review cycle 1, finding 3).
  await asSuper();
  const sbx = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 650, 'paypal_payouts', 'approved', $4, now()) returning id`, [A, payProg, payAff, U.finA])).id;
  await db.exec('set role service_role');
  const sc = (await one('select affiliate_payout_send_claim($1, $2, $3, $4) as r', [sbx, A, 'sandbox', U.finA])).r;
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)', [sc.send_id, 'sent', 'BATCHS', 'ITEMS', 'PENDING']);
  await as(U.finA, A);
  await db.query(`select public.affiliate_void_payout($1, 'rehearsal only')`, [sbx]);
  assert.equal((await one('select status from affiliate_payouts where id = $1', [sbx])).status, 'void');

  // An attempt that never answered and is older than the provider's 30-day
  // duplicate window can no longer be reconciled by asking again, so a void
  // with a reason is the only way out of it. A FRESH one still cannot.
  await asSuper();
  const sp = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 800, 'paypal_payouts', 'approved', $4, now()) returning id`, [A, payProg, payAff, U.finA])).id;
  await db.exec('set role service_role');
  const stale = (await one('select affiliate_payout_send_claim($1, $2, $3, $4) as r', [sp, A, 'live', U.finA])).r;
  await as(U.finA, A);
  await assert.rejects(db.query(`select public.affiliate_void_payout($1, 'give up')`, [sp]),
    /attempt in state unknown/, 'an attempt that has just been made is checked, not voided');
  await asSuper();
  await db.query(`update affiliate_payout_sends set created_at = now() - interval '45 days' where id = $1`, [stale.send_id]);
  await as(U.finA, A);
  await db.query(`select public.affiliate_void_payout($1, 'never showed up at PayPal')`, [sp]);
  assert.equal((await one('select status from affiliate_payouts where id = $1', [sp])).status, 'void',
    'and a month later it can be let go of');
  await asSuper();
});

await check('L6 a sandbox payment settles nothing, and a live one is the provider\'s word', async () => {
  await db.exec('reset role; set role service_role');
  const send = await one('select id, environment from affiliate_payout_sends where payout_id = $1 order by attempt desc limit 1', [payPayout]);
  assert.equal(send.environment, 'sandbox');
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5, null, null, $6, $7)',
    [send.id, 'paid', 'BATCH1', 'ITEM1', 'SUCCESS', 25, U.finA]);

  // PayPal's sandbox moves no money. The attempt is paid -- that is the truth
  // about the rehearsal -- and the commission is still owed.
  const afterSandbox = await one('select * from affiliate_payouts where id = $1', [payPayout]);
  assert.equal(afterSandbox.status, 'approved', 'a sandbox success does not extinguish a real commission');
  assert.equal(afterSandbox.external_reference, null);
  assert.equal(afterSandbox.paid_evidence, null);
  assert.equal(Number((await one('select fee_cents from affiliate_payout_sends where id = $1', [send.id])).fee_cents), 25);

  // And it does not make the real payment unsendable: a live attempt may still
  // be claimed on the same payout.
  const live = (await one('select affiliate_payout_send_claim($1, $2, $3, $4, $5) as r', [payPayout, A, 'live', U.finA, 'fp-live-app'])).r;
  assert.equal(live.attempt, 2);
  assert.equal(live.connection_fingerprint, 'fp-live-app', 'the attempt records which PayPal app made it');

  // The live one IS settlement, with PayPal's own ids as the evidence.
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5, null, null, $6, $7)',
    [live.send_id, 'paid', 'BATCH2', 'ITEM2', 'SUCCESS', 25, U.finA]);
  const p = await one('select * from affiliate_payouts where id = $1', [payPayout]);
  assert.equal(p.status, 'marked_paid');
  assert.equal(p.external_reference, 'ITEM2');
  assert.match(p.paid_evidence, /PayPal Payouts \(live\): item ITEM2 in batch BATCH2/);
  assert.equal(p.marked_paid_by, U.finA);

  // A later poll must not rewrite a fact. This is how a paid payout would
  // otherwise quietly become unpaid: a PENDING arriving after the SUCCESS it
  // crossed in flight.
  for (const stale of ['sent', 'unclaimed', 'unknown', 'refused']) {
    await assert.rejects(db.query('select affiliate_payout_send_record($1, $2)', [live.send_id, stale]),
      /already paid and cannot become/, `a stale ${stale} poll cannot reopen a paid attempt`);
  }
  assert.equal((await one('select status from affiliate_payouts where id = $1', [payPayout])).status,
    'marked_paid', 'and none of them touched the payout');

  // RETURNED is the one answer that is NEW INFORMATION rather than a stale
  // read: PayPal returns an unclaimed payment after 30 days, and a payment can
  // be reversed. Refusing it (which is what this did until 20261201214000)
  // left SILO showing the affiliate as paid with the money back in the
  // company's PayPal balance, and nothing in the product able to say so.
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)',
    [live.send_id, 'returned', 'BATCH2', 'ITEM2', 'RETURNED']);
  const back = await one('select * from affiliate_payouts where id = $1', [payPayout]);
  assert.equal(back.status, 'approved', 'the payout is no longer paid, and is payable again');
  assert.equal(back.marked_paid_at, null);
  assert.equal(back.marked_paid_by, null);
  assert.equal(back.external_reference, null);
  assert.equal(back.paid_evidence, null, 'the evidence of a payment that came back is not evidence');
  assert.match(back.note, /PayPal returned this payment/, 'and the payout says what happened');
  assert.equal((await one('select state from affiliate_payout_sends where id = $1', [live.send_id])).state,
    'returned');
  assert.ok(Number((await one(
    `select coalesce(sum(unclaimed_cents), 0) as c from affiliate_balances_v where affiliate_id = $1`,
    [payAff])).c) >= 0, 'the balance view still answers');
  // Once returned, it stays returned: the return is terminal in its turn.
  await assert.rejects(db.query('select affiliate_payout_send_record($1, $2)', [live.send_id, 'paid']),
    /already returned and cannot become paid/);

  // A return says something about THIS attempt and nothing about a payment
  // somebody else, or some other attempt, made on the same payout.
  await asSuper();
  const other = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 600, 'paypal_payouts', 'approved', $4, now()) returning id`, [A, payProg, payAff, U.finA])).id;
  await db.exec('set role service_role');
  const first = (await one('select affiliate_payout_send_claim($1, $2, $3, $4, $5) as r', [other, A, 'live', U.finA, 'fp-live-app'])).r;
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5, null, null, null, $6)',
    [first.send_id, 'paid', 'BATCH9', 'ITEM9', 'SUCCESS', U.finA]);
  // A second attempt on the same payout, recorded paid and then returned: the
  // payout was paid by the FIRST one, so it must stay paid.
  const second = (await one(`insert into affiliate_payout_sends
      (company_entity_id, payout_id, attempt, state, environment, request_id, sender_batch_id,
       payout_email, amount_cents, currency, created_by, connection_fingerprint)
    values ($1, $2, 99, 'paid', 'live', 'req-rogue', 'batch-rogue', 'pat@creator.invalid', 600, 'USD', $3, 'fp-live-app')
    returning id`, [A, other, U.finA])).id;
  await db.query('select affiliate_payout_send_record($1, $2, null, null, $3)', [second, 'returned', 'RETURNED']);
  const stillPaid = await one('select * from affiliate_payouts where id = $1', [other]);
  assert.equal(stillPaid.status, 'marked_paid', 'another attempt coming back does not unpay this payment');
  assert.equal(stillPaid.external_reference, 'ITEM9');

  // A live attempt blocks everything, sandbox included: real money is in
  // flight and nothing else may touch the payout.
  await asSuper();
  const both = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 900, 'paypal_payouts', 'approved', $4, now()) returning id`, [A, payProg, payAff, U.finA])).id;
  await db.exec('set role service_role');
  await db.query('select affiliate_payout_send_claim($1, $2, $3, $4)', [both, A, 'live', U.finA]);
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $2, $3, $4)', [both, A, 'sandbox', U.finA]),
    /never reported an answer/, 'a live attempt in flight blocks a sandbox one too');
});

await check('L6c an unclaimed LIVE payment is still not a paid payout', async () => {
  // PayPal pays an email address. An address with no PayPal account leaves the
  // item UNCLAIMED -- the money has left the company and nobody has it -- for
  // 30 days before it comes back. L5 proves this in sandbox; it has to hold
  // where the money is real, which is the only place settlement happens.
  await asSuper();
  const uc = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 450, 'paypal_payouts', 'approved', $4, now()) returning id`, [A, payProg, payAff, U.finA])).id;
  await db.exec('set role service_role');
  const c = (await one('select affiliate_payout_send_claim($1, $2, $3, $4) as r', [uc, A, 'live', U.finA])).r;
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)', [c.send_id, 'unclaimed', 'BATCHU', 'ITEMU', 'UNCLAIMED']);
  const p = await one('select status, external_reference from affiliate_payouts where id = $1', [uc]);
  assert.equal(p.status, 'approved', 'unclaimed is not paid');
  assert.equal(p.external_reference, null);
  await asSuper();
});

await check('L6b the money paths that must hold a lock, hold it', async () => {
  // Concurrency cannot be executed here -- PGlite is one backend -- so these
  // are asserted structurally against the committed function bodies. Each is
  // the lock a review found missing (cycle 1, findings 1 and 4).
  const voidDef = (await one(`select pg_get_functiondef(to_regprocedure('public.affiliate_void_payout(uuid,text)')) as d`)).d;
  const lockAt = voidDef.indexOf('affiliate_lock_program_money');
  const readAt = voidDef.indexOf('from public.affiliate_payout_sends');
  assert.ok(lockAt > -1, 'void takes the program money lock');
  assert.ok(readAt > -1 && lockAt < readAt,
    'and takes it BEFORE reading the attempts, or a claim can slip in between');
  assert.ok(voidDef.indexOf('delete from public.affiliate_payout_items') > lockAt,
    'and still holds it when the items are released');

  const recDef = (await one(`select pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)')) as d`)).d;
  assert.match(recDef, /where id = p_send for update/,
    'the attempt is locked before its terminal transition is judged');
});

await check('L7 a refused attempt is safe to try again; the manual path still refuses this method', async () => {
  await asSuper();
  const aff2 = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status,
      terms_version_accepted, terms_accepted_at)
    values ($1, $2, 'Second Rep', 'rep2@paypal.test', 'active', 1, now()) returning id`, [A, payProg])).id;
  await db.query(`insert into affiliate_payout_accounts
      (company_entity_id, affiliate_id, provider, payout_email) values ($1, $2, 'paypal', $3)`,
    [A, aff2, 'rep2@paypal.test']);
  const po = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 1200, 'paypal_payouts', 'approved', $4, now()) returning id`,
    [A, payProg, aff2, U.finA])).id;

  await db.exec('set role service_role');
  const first = (await one('select affiliate_payout_send_claim($1, $4, $2, $3) as r', [po, 'sandbox', U.finA, A])).r;
  await db.query('select affiliate_payout_send_record($1, $2, null, null, $3, $4, $5)',
    [first.send_id, 'refused', 'DENIED', 'RECEIVER_UNREGISTERED', 'that address is not a PayPal account']);
  assert.equal((await one('select status from affiliate_payouts where id = $1', [po])).status, 'approved',
    'a refusal leaves the payout approved, ready to try again');
  const second = (await one('select affiliate_payout_send_claim($1, $4, $2, $3) as r', [po, 'sandbox', U.finA, A])).r;
  assert.equal(second.attempt, 2, 'a refused attempt may be followed by another');
  assert.notEqual(second.request_id, first.request_id, 'and it is a NEW key, because PayPal rejects a reused one');

  // The human path is unchanged: nobody may assert a machine payment happened.
  await as(U.finA, A);
  await assert.rejects(
    db.query('select affiliate_mark_payout_paid($1, $2, $3)', [po, 'ref', 'evidence']),
    /is not implemented/, 'a PayPal payout cannot be marked paid by hand');
  await asSuper();
});

await check('L8 the rail is a value the schema accepts, and junk still is not', async () => {
  await asSuper();
  await assert.rejects(db.query(`update affiliate_programs set payout_method = 'venmo-vibes' where id = $1`, [payProg]),
    /payout_method/);
  await assert.rejects(db.query(`insert into affiliate_payout_accounts
      (company_entity_id, affiliate_id, provider, payout_email) values ($1, $2, 'carrier-pigeon', $3)`,
    [A, payAff, 'x@y.test']), /provider/);
  await assert.rejects(db.query(`insert into affiliate_payout_accounts
      (company_entity_id, affiliate_id, provider, payout_email) values ($1, $2, 'paypal', $3)`,
    [A, payAff, 'not-an-address']), /payout_email|email_shape/);
});

// ── N: the daily drift check reads ok on this schema ─────────────────────
// ── L: claiming a launch, and the affiliate's own orders (20261113070000) ──
// A claim is a SIGNAL -- it pays nothing and is not exclusive. The order list
// is the one line 20261110086000 drew and Blake asked to move: the
// affiliate's own side of each order, and nothing of the customer's.
let feedLaunch; let feedPast; let feedProduct;
await check('L1 a launch shared with a program carries its products and its claim state', async () => {
  await as(U.ownerA, A);
  feedLaunch = (await one(
    `insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, event_on)
     values ($1,$2,'launch','L1','Spring drop', current_date + 20) returning id`, [A, progA])).id;
  feedPast = (await one(
    `insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, event_on)
     values ($1,$2,'launch','L2','Old drop', current_date - 20) returning id`, [A, progA])).id;
  feedProduct = (await one(
    `insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, parent_source_id)
     values ($1,$2,'product','launch:L1:Wool cap','Wool cap','L1') returning id`, [A, progA])).id;
  await as(null, null);
  const f = (await one(`select public.affiliate_portal_feed('hash-pat') as f`)).f;
  const titles = f.items.map((i) => i.title);
  assert.deepEqual(titles, ['Spring drop'], 'the past launch is gone and the product is not a card of its own');
  assert.equal(f.items[0].claimed, false);
  assert.deepEqual(f.items[0].push.map((x) => x.title), ['Wool cap']);
  assert.ok(f.items[0].id, 'each item carries its id, so the portal can claim it');
});

await check('L2 claiming is idempotent, reversible, and records the launch it was for', async () => {
  await as(null, null);
  assert.equal((await one(`select public.affiliate_portal_claim('hash-pat',$1,true) as r`, [feedLaunch])).r.claimed, true);
  assert.equal((await one(`select public.affiliate_portal_claim('hash-pat',$1,true) as r`, [feedLaunch])).r.claimed, true);
  await asSuper();
  const rows = await all('select affiliate_id, launch_source_id from affiliate_launch_claims');
  assert.equal(rows.length, 1, 'claiming twice is one claim');
  assert.deepEqual([rows[0].affiliate_id, rows[0].launch_source_id], [affPat, 'L1']);
  await as(null, null);
  const f = (await one(`select public.affiliate_portal_feed('hash-pat') as f`)).f;
  assert.equal(f.items[0].claimed, true, 'the feed says so');
  assert.equal((await one(`select public.affiliate_portal_claim('hash-pat',$1,false) as r`, [feedLaunch])).r.claimed, false);
  await asSuper();
  assert.equal(Number((await one('select count(*) as n from affiliate_launch_claims')).n), 0);
  await as(null, null);
  await db.query(`select public.affiliate_portal_claim('hash-pat',$1,true)`, [feedLaunch]);
});

await check('L3 a claim is refused for a past launch, a product, a paused rep and another program', async () => {
  await as(null, null);
  await assert.rejects(db.query(`select public.affiliate_portal_claim('hash-pat',$1,true)`, [feedPast]), /already happened/);
  await assert.rejects(db.query(`select public.affiliate_portal_claim('hash-pat',$1,true)`, [feedProduct]), /no such launch/);
  // Company B's affiliate, holding their own valid portal link, cannot claim
  // company A's launch -- the id being guessable is the whole point.
  await asSuper();
  const affB = (await one(
    `insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Bee','bee@b.test','active',1,now()) returning id`, [B, progB])).id;
  await db.query(`select public.affiliate_issue_access_token($1,$2,'portal','hash-bee',now() + interval '30 days',$3)`, [B, progB, affB]);
  await as(null, null);
  await assert.rejects(db.query(`select public.affiliate_portal_claim('hash-bee',$1,true)`, [feedLaunch]), /no such launch/);
  // A paused rep may look at their portal, but not put their hand up.
  await asSuper();
  await db.query(`update affiliates set status = 'paused' where id = $1`, [affPat]);
  await as(null, null);
  assert.ok((await one(`select public.affiliate_portal_feed('hash-pat') as f`)).f, 'a paused rep still has a feed');
  await assert.rejects(db.query(`select public.affiliate_portal_claim('hash-pat',$1,true)`, [feedLaunch]), /link is not valid/);
  await asSuper();
  await db.query(`update affiliates set status = 'active' where id = $1`, [affPat]);
});

await check('L4 the order list is this affiliate\'s own orders, and carries no customer data', async () => {
  await as(null, null);
  const o = (await one(`select public.affiliate_portal_orders('hash-pat') as o`)).o;
  assert.ok(Array.isArray(o.orders) && o.orders.length > 0, 'orders are returned');
  assert.equal(Number(o.total), o.orders.length, 'the total counts orders, not ledger lines');
  for (const row of o.orders) {
    assert.ok(row.order_id, 'every row is an order');
    assert.ok(Array.isArray(row.entries) && row.entries.length > 0, 'with the lines behind it');
  }
  const text = JSON.stringify(o);
  assert.ok(!text.includes('customer'), 'no customer data');
  // Another company's affiliate sees nothing of A's.
  const mine = o.orders.map((x) => x.order_id).sort();
  const theirs = ((await one(`select public.affiliate_portal_orders('hash-bee') as o`)).o.orders || []).map((x) => x.order_id);
  for (const id of theirs) assert.ok(!mine.includes(id), 'no cross-company order');
  // The source is the ledger: this function must never read the orders table.
  const src = (await one(`select pg_get_functiondef('public.affiliate_portal_orders(text, integer, integer)'::regprocedure) as d`)).d;
  assert.ok(!src.includes('shopify_orders'), 'built on the ledger, not the orders table');
});

await check('L5 paging is bounded and stable', async () => {
  await as(null, null);
  const page = async (lim, off) => (await one(`select public.affiliate_portal_orders('hash-pat',$1,$2) as o`, [lim, off])).o;
  const full = await page(50, 0);
  if (full.orders.length > 1) {
    const first = await page(1, 0);
    const second = await page(1, 1);
    assert.equal(first.orders.length, 1);
    assert.notEqual(first.orders[0].order_id, second.orders[0].order_id, 'page two is not page one');
  }
  const wild = await page(100000, -5);
  assert.equal(Number(wild.limit), 200, 'the page size is capped');
  assert.equal(Number(wild.offset), 0, 'a negative offset is zero');
  assert.deepEqual((await page(1, 9999)).orders, [], 'past the end is empty, not an error');
});

await check('L7 each order says when its refund hold ends and what is in an approved payout', async () => {
  await as(null, null);
  const o = (await one(`select public.affiliate_portal_orders('hash-pat') as o`)).o;
  const row = o.orders.find((x) => x.order_day);
  assert.ok(row, 'an order with a day');
  await asSuper();
  const hold = (await one(`select p.refund_hold_days as d from affiliates a join affiliate_programs p on p.id = a.program_id where a.id = $1`, [affPat])).d;
  const want = new Date(Date.parse(`${row.order_day}T00:00:00Z`) + Number(hold) * 86400000).toISOString().slice(0, 10);
  assert.equal(String(row.payable_from).slice(0, 10), want, 'payable_from is the order day plus the hold');
  for (const r of o.orders) assert.ok(Number.isFinite(Number(r.approved_cents)), 'approved_cents is a number on every order');
  // Put one of this order's lines in an approved payout: it shows as approved, not paid.
  const prog = (await one('select program_id from affiliates where id = $1', [affPat])).program_id;
  const line = await one(`insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, source, memo, order_id, order_day)
    values ($1,$2,$3,'manual_adjustment',700,'USD','manual','L7 bonus',$4,$5) returning id, amount_cents, program_id, currency`, [A, prog, affPat, row.order_id, row.order_day]);
  {
    const po = await one(`insert into affiliate_payouts(company_entity_id, program_id, affiliate_id, amount_cents, currency, method, status, approved_at, approved_by)
      values ($1,$2,$3,$4,$5,'manual','approved', now(), $6) returning id`, [A, line.program_id, affPat, line.amount_cents, line.currency, U.finA]);
    await db.query(`insert into affiliate_payout_items(company_entity_id, payout_id, ledger_entry_id, amount_cents) values ($1,$2,$3,$4)`, [A, po.id, line.id, line.amount_cents]);
    await as(null, null);
    const again = (await one(`select public.affiliate_portal_orders('hash-pat') as o`)).o.orders.find((x) => x.order_id === row.order_id);
    assert.equal(Number(again.approved_cents) - Number(row.approved_cents), Number(line.amount_cents), 'the approved payout is counted');
    assert.equal(Number(again.paid_cents), Number(row.paid_cents), 'and is not counted as paid');
    await asSuper();
    await db.query('delete from affiliate_payout_items where payout_id = $1', [po.id]);
    await db.query('delete from affiliate_payouts where id = $1', [po.id]);
  }
});

await check('L6 no client role may claim, read orders or read the feed', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const fn of ['public.affiliate_portal_feed(text)', 'public.affiliate_portal_claim(text, uuid, boolean)',
      'public.affiliate_portal_orders(text, integer, integer)']) {
      await asSuper();
      const r = await one(`select has_function_privilege($1, $2, 'execute') as can`, [role, fn]);
      assert.equal(r.can, false, `${role} can call ${fn}`);
    }
  }
  // And a signed-in member cannot write a claim for themselves.
  await as(U.memberA, A);
  await assert.rejects(db.query(
    `insert into affiliate_launch_claims(company_entity_id, program_id, affiliate_id, feed_item_id, launch_source_id)
     values ($1,$2,$3,$4,'L1')`, [A, progA, affPat, feedLaunch]), 'a member can write a claim');
  const seen = await all('select id from affiliate_launch_claims');
  assert.equal(seen.length, 1, 'but a member of the company may read them, for the launch page');
  await as(U.ownerB, B);
  assert.equal((await all('select id from affiliate_launch_claims')).length, 0, 'and another company reads none');
});

await check('L7 unsharing a launch withdraws its claims and its products', async () => {
  await as(U.ownerA, A);
  await db.query('delete from affiliate_feed_items where id = $1', [feedLaunch]);
  await asSuper();
  assert.equal(Number((await one('select count(*) as n from affiliate_launch_claims')).n), 0);
});

// ── M: a launch shares itself (20261113080000) ───────────────────────────
// Saving a launch puts it, and its products, in the feed of every active
// program of the same company that asks for it. Saved by a plain member, who
// has no affiliate rights: the company is the authority, not the caller.
const feedOf = async (prog) => {
  await asSuper();
  return all(`select kind, source_id, title, image_url, product_path, event_on::text as event_on, parent_source_id
                from affiliate_feed_items where program_id = $1 and (kind = 'launch' or parent_source_id is not null)
               order by kind, source_id`, [prog]);
};
let autoLaunch;
await check('M1 a new launch shares itself, with its products, into its own company only', async () => {
  await as(U.memberA, A);
  autoLaunch = (await one(
    `insert into launch_calendar(company_entity_id, title, launch_date, launch_image_url, landing_page_url)
     values ($1, 'Holiday drop', current_date + 10, 'https://cdn.test/h.png', 'https://brand.test/collections/holiday?utm=x') returning id`, [A])).id;
  await db.query(`insert into launch_product_readiness(company_entity_id, launch_id, product_title)
                  values ($1,$2,'Snow cap'), ($1,$2,'Snow cap'), ($1,$2,'  '), ($1,$2,'Scarf')`, [A, autoLaunch]);
  const f = await feedOf(progA);
  const card = f.find((x) => x.kind === 'launch' && x.source_id === autoLaunch);
  assert.ok(card, 'the launch is in the feed');
  assert.equal(card.title, 'Holiday drop');
  assert.equal(card.image_url, 'https://cdn.test/h.png');
  assert.equal(card.product_path, '/collections/holiday', 'the landing page becomes a plain path on the store');
  assert.deepEqual(f.filter((x) => x.parent_source_id === autoLaunch).map((x) => x.title).sort(), ['Scarf', 'Snow cap'],
    'each product once, blank ones skipped');
  assert.equal((await feedOf(progB)).filter((x) => x.source_id === autoLaunch || x.parent_source_id === autoLaunch).length, 0,
    'another company never sees it');
});

await check('M2 a past launch, a draft program, and a program that turned sharing off are left alone', async () => {
  await as(U.ownerA, A);
  const draftProg = (await one(`insert into affiliate_programs(company_entity_id, name, slug, status, commission_percent, currency)
                                values ($1,'Draft','draft-auto','draft',10,'USD') returning id`, [A])).id;
  const offProg = (await one(`insert into affiliate_programs(company_entity_id, name, slug, status, commission_percent, currency, auto_share_launches)
                              values ($1,'Off','off-auto','active',10,'USD', false) returning id`, [A])).id;
  await as(U.memberA, A);
  const past = (await one(`insert into launch_calendar(company_entity_id, title, launch_date) values ($1,'Old',current_date - 3) returning id`, [A])).id;
  const next = (await one(`insert into launch_calendar(company_entity_id, title, launch_date) values ($1,'Next',current_date + 3) returning id`, [A])).id;
  assert.equal((await feedOf(progA)).filter((x) => x.source_id === past).length, 0, 'a launch that already happened is not shared');
  assert.ok((await feedOf(progA)).some((x) => x.source_id === next));
  assert.equal((await feedOf(draftProg)).length, 0, 'a draft program gets nothing');
  assert.equal((await feedOf(offProg)).length, 0, 'a program with sharing off gets nothing');
});

await check('M3 a launch is shared once: unsharing it by hand is final', async () => {
  await as(U.memberA, A);
  await db.query(`update launch_calendar set title = 'Holiday drop!' where id = $1`, [autoLaunch]);
  const cards = (await feedOf(progA)).filter((x) => x.kind === 'launch' && x.source_id === autoLaunch);
  assert.equal(cards.length, 1, 'saving it again writes nothing new');
  assert.equal(cards[0].title, 'Holiday drop', 'and never rewrites what an affiliate was told');
  // A date change moves the shared card (Blake 2026-11-17, nimble), and only that card.
  const otherBefore = (await feedOf(progA)).filter((x) => x.kind === 'launch' && x.source_id !== autoLaunch).map((x) => x.event_on);
  await as(U.memberA, A);
  await db.query(`update launch_calendar set launch_date = current_date + 13 where id = $1`, [autoLaunch]);
  const moved = (await feedOf(progA)).find((x) => x.kind === 'launch' && x.source_id === autoLaunch);
  assert.equal(moved.event_on, (await one(`select (current_date + 13)::text as d`)).d, 'a shared launch follows its new date');
  assert.deepEqual((await feedOf(progA)).filter((x) => x.kind === 'launch' && x.source_id !== autoLaunch).map((x) => x.event_on), otherBefore, 'no other card moves');
  await as(U.ownerA, A);
  await db.query(`delete from affiliate_feed_items where program_id = $1 and (source_id = $2 or parent_source_id = $2)`, [progA, autoLaunch]);
  await as(U.memberA, A);
  await db.query(`update launch_calendar set launch_date = current_date + 11, title = 'Holiday drop' where id = $1`, [autoLaunch]);
  await db.query(`insert into launch_product_readiness(company_entity_id, launch_id, product_title) values ($1,$2,'Mittens')`, [A, autoLaunch]);
  assert.equal((await feedOf(progA)).filter((x) => x.source_id === autoLaunch || x.parent_source_id === autoLaunch).length, 0,
    'an edit or a new product does not bring an unshared launch back');
  // A launch saved without a date is shared when it first gets one.
  const undated = (await one(`insert into launch_calendar(company_entity_id, title) values ($1,'Someday') returning id`, [A])).id;
  assert.equal((await feedOf(progA)).filter((x) => x.source_id === undated).length, 0);
  await db.query(`update launch_calendar set launch_date = current_date + 30 where id = $1`, [undated]);
  assert.ok((await feedOf(progA)).some((x) => x.source_id === undated), 'and shared once it has a date');
});

await check('M4 a failed share never fails the launch save, and no client role can share by hand', async () => {
  await asSuper();
  await db.exec(`alter table affiliate_feed_items add constraint m4_refuse check (title is distinct from 'Refused')`);
  try {
    await as(U.memberA, A);
    const id = (await one(`insert into launch_calendar(company_entity_id, title, launch_date) values ($1,'Refused',current_date + 5) returning id`, [A])).id;
    assert.ok(id, 'the launch saved');
    assert.equal((await feedOf(progA)).filter((x) => x.source_id === id).length, 0, 'and was simply not shared');
  } finally {
    await asSuper();
    await db.exec('alter table affiliate_feed_items drop constraint m4_refuse');
  }
  for (const role of ['anon', 'authenticated', 'silo_integration']) {
    for (const fn of ['affiliate_autoshare_launch(uuid)', 'affiliate_autoshare_launch_products(uuid)']) {
      assert.equal((await one(`select has_function_privilege($1, $2, 'execute') as x`, [role, `public.${fn}`])).x, false, `${role} ${fn}`);
    }
  }
});

// ── S: product seeding (20261113093000) ──────────────────────────────────
// Ask (portal) -> a manager approves (makes a one-use code) -> the seed order
// -> that product's sales on the affiliate's own code, refund window passed,
// seed order excluded -> the half back, once, as a ledger line.
const SEED_CODE_TODAY = async () => (await one(`select (now() at time zone 'America/Los_Angeles')::date::text as d`)).d;
let seedShared; let seedPrivate;
await check('S1 a shared product is approved as it is asked for; a product they name waits; clients cannot write a claim', async () => {
  await asSuper();
  if (!(await one('select 1 as x from affiliate_payout_accounts where affiliate_id = $1', [affPat]))) {
    await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email) values ($1,$2,'paypal','Pat.Pay@PayPal.test')`, [A, affPat]);
  }
  await as(U.ownerA, A);
  const item = (await one(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, product_path)
                           values ($1,$2,'product','snow-cap','Snow cap','/products/snow-cap') returning id`, [A, progA])).id;
  await as(null, null);
  // 20261120030000: the company already chose this product by sharing it, so
  // asking for it is the decision -- the claim arrives approved, with the
  // one-use code and the address it is locked to.
  const r1 = (await one(`select public.affiliate_portal_seed_request('hash-pat',$1,null,null) as r`, [item])).r;
  assert.equal(r1.state, 'approved', 'a product the company shared needs no second yes');
  seedShared = r1.id;
  await asSuper();
  const auto = await one('select state, code, customer_email, decided_by, decided_at is not null as stamped from affiliate_seed_claims where id = $1', [seedShared]);
  assert.match(auto.code, /^PATSEED[0-9A-F]{5}$/, 'with its own one-use code');
  assert.equal(auto.customer_email, 'pat.pay@paypal.test', 'locked to the payout email, where the payback goes');
  assert.equal(auto.decided_by, null, 'and nobody is recorded as having decided it');
  assert.equal(auto.stamped, true);
  await as(null, null);
  const again = (await one(`select public.affiliate_portal_seed_request('hash-pat',$1,null,null) as r`, [item])).r;
  assert.equal(again.id, seedShared, 'asking twice for the same product is one request');
  // Two tabs at once: the replay check and the insert are one critical
  // section, because an automatic approval carries a usable code with it.
  // PGlite is one connection, so this is pinned structurally.
  await asSuper();
  const locks = (await one(`select position('for update' in lower(pg_get_functiondef('public.affiliate_portal_seed_request(text,uuid,text,text)'::regprocedure)))>0 as l`)).l;
  assert.equal(locks, true, 'the affiliate row is locked while the claim is read and written');
  await as(null, null);
  const priv = (await one(`select public.affiliate_portal_seed_request('hash-pat',null,'  Trail jacket ','size M') as r`)).r;
  assert.equal(priv.state, 'requested', 'a product nobody shared still waits for a person');
  seedPrivate = priv.id;
  await assert.rejects(db.query(`select public.affiliate_portal_seed_request('hash-pat',null,'   ',null)`), /name the product/);
  await assert.rejects(db.query(`select public.affiliate_portal_seed_request('nope',null,'x',null)`), /not valid/);
  await asSuper();
  const c = await one('select product_title, product_path, discount_percent::int as pct, multiple::int as mult, refund_days from affiliate_seed_claims where id = $1', [seedShared]);
  assert.deepEqual(c, { product_title: 'Snow cap', product_path: '/products/snow-cap', pct: 50, mult: 3, refund_days: 14 }, 'the program terms are frozen on the claim');
  await as(U.ownerA, A);
  await assert.rejects(db.query(`insert into affiliate_seed_claims(company_entity_id, program_id, affiliate_id, product_title, discount_percent, multiple, refund_days, goal_days)
                                 values ($1,$2,$3,'x',50,3,14,90)`, [A, progA, affPat]), /permission denied/);
  await assert.rejects(db.query(`update affiliate_seed_claims set state = 'earned' where id = $1`, [seedShared]), /permission denied/);
  for (const fn of ['affiliate_portal_seed_request(text,uuid,text,text)', 'affiliate_portal_seeds(text)', 'affiliate_seed_sweep(uuid)']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege($1, $2, 'execute') as x`, [role, `public.${fn}`])).x, false, `${role} ${fn}`);
    }
  }
});

// 20261210220000. Blake, seeing a rep's portal offer the seeding price on
// every product a launch asked them to push: seeding "should only come from
// the 'shared side' of products, not products in a launch container". A
// launch's products are a PLAN -- they carry a title and no store path, so a
// one-product discount cannot be made for one, and a claim against it sits
// approved forever.
await check('S1b seeding is offered on the shared side of products only', async () => {
  await as(U.ownerA, A);
  const launch = (await one(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, event_on)
                             values ($1,$2,'launch','launch-9','Winter drop', current_date + 7) returning id`, [A, progA])).id;
  // With a store path of its own, so what refuses it is the RULE -- a launch
  // tells reps what to push -- and not the missing path.
  const pushed = (await one(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, parent_source_id, product_path)
                             values ($1,$2,'product','launch:launch-9:Winter tee','Winter tee','launch-9','/products/winter-tee') returning id`, [A, progA])).id;
  // A shared row that somehow has no store path is the same dead end, so the
  // gate names both halves rather than trusting them to agree.
  const pathless = (await one(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title)
                               values ($1,$2,'product','no-path','Mystery box') returning id`, [A, progA])).id;
  const shared = (await one(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, product_path)
                             values ($1,$2,'product','rain-hat','Rain hat','/products/rain-hat') returning id`, [A, progA])).id;
  await as(null, null);
  for (const [id, what] of [[pushed, 'a product inside a launch card'], [pathless, 'a shared product with no store path']]) {
    await assert.rejects(db.query(`select public.affiliate_portal_seed_request('hash-pat',$1,null,null)`, [id]),
      /not offered at the seeding price/, `${what} is not claimable at the seeding price`);
  }
  // Refused, not quietly parked: nothing was written either time.
  await asSuper();
  assert.equal((await one('select count(*)::int as n from affiliate_seed_claims where feed_item_id = any($1)', [[pushed, pathless]])).n,
    0, 'and no claim is left behind by a refusal');
  await as(null, null);
  const ok = (await one(`select public.affiliate_portal_seed_request('hash-pat',$1,null,null) as r`, [shared])).r;
  assert.equal(ok.state, 'approved', 'while a product the brand shared is still approved as it is asked for');
  // The production verify predicate, run verbatim against this schema. The
  // base file is frozen, so the check lives in a fragment and only
  // readSharedText('verify') can see it -- a wrong signature or a `prosrc`
  // pattern that never matches would otherwise ship as a permanent verdict
  // with nothing in CI reading it.
  const verify = readSharedText('verify');
  const block = verify.split('-- ── Seeding is offered on the shared side of products only (20261210220000) ──')[1];
  assert.ok(block, 'the verify fragment for this migration is there');
  const stmt = `select${block.split('\nselect')[1].split(';')[0]};`;
  await asSuper();
  const vout = await one(stmt);
  assert.equal(vout.affiliate_seed_shared_products_only_check, 'ok',
    `verify_v2_schema says: ${vout.affiliate_seed_shared_products_only_check}`);
  await db.query('delete from affiliate_seed_claims where feed_item_id = $1', [shared]);
  await db.query('delete from affiliate_feed_items where id = any($1)', [[pushed, pathless, shared, launch]]);
  await as(null, null);
});

await check('S2 only a manager answers; approving makes a one-use code locked to the affiliate', async () => {
  await asSuper();
  if (!(await one('select 1 as x from affiliate_payout_accounts where affiliate_id = $1', [affPat]))) {
    await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email) values ($1,$2,'paypal','Pat.Pay@PayPal.test')`, [A, affPat]);
  }
  await as(U.memberA, A);
  await assert.rejects(db.query('select public.affiliate_seed_decide($1, true)', [[seedPrivate]]), /only an Affiliate Studio manager/);
  await as(U.ownerB, B);
  assert.equal((await one('select public.affiliate_seed_decide($1, true) as r', [[seedPrivate]])).r.decided, 0, 'another company decides nothing');
  await as(U.ownerA, A);
  const r = (await one('select public.affiliate_seed_decide($1, true) as r', [[seedPrivate]])).r;
  assert.deepEqual(r, { decided: 1, skipped: 0 });
  const c = await one('select state, code, customer_email, decided_by from affiliate_seed_claims where id = $1', [seedPrivate]);
  assert.equal(c.state, 'approved');
  assert.match(c.code, /^PATSEED[0-9A-F]{5}$/);
  assert.equal(c.customer_email, 'pat.pay@paypal.test', 'locked to the payout email, where the payback goes');
  assert.equal(c.decided_by, U.ownerA, 'and the person who approved it is on the record');
  // An answer is final, and one that answered itself cannot be answered again.
  assert.equal((await one('select public.affiliate_seed_decide($1, true) as r', [[seedShared]])).r.skipped, 1, 'an automatic approval is not re-decided');
  await as(null, null);
  const another = (await one(`select public.affiliate_portal_seed_request('hash-pat',null,'Rain shell',null) as r`)).r.id;
  await as(U.ownerA, A);
  assert.equal((await one('select public.affiliate_seed_decide($1, false) as r', [[another]])).r.decided, 1);
  assert.equal((await one('select state from affiliate_seed_claims where id = $1', [another])).state, 'declined');
  assert.equal((await one('select public.affiliate_seed_decide($1, true) as r', [[another]])).r.decided, 0, 'an answer is final');
  await as(null, null);
  const portal = (await one(`select public.affiliate_portal_seeds('hash-pat') as r`)).r;
  const mine = portal.claims.find((x) => x.id === seedShared);
  assert.equal(mine.code, null, 'the code is not handed out before it exists in the shop');
  assert.equal(mine.email, 'pat.pay@paypal.test', 'but they are told which email to buy with');
});

await check('S3 the seed order sets the goal; only that product, their own code, past the refund window, counts', async () => {
  await asSuper();
  // Time travel: the claim was approved 60 days ago.
  await db.query(`update affiliate_seed_claims set decided_at = now() - interval '60 days' where id = $1`, [seedShared]);
  const code = (await one('select code from affiliate_seed_claims where id = $1', [seedShared])).code;
  const ord = async (id, codes, daysAgo, subtotal, lines, refunded = 0) => {
    await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, order_number, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
                    values ($1,'a.myshopify.com',$2,$3,'USD',$4,$5,$6::jsonb, now() - ($7 || ' days')::interval)`,
      [A, id, '#' + id, subtotal, refunded, JSON.stringify(codes), String(daysAgo)]);
    for (const [title, qty, price, disc] of lines) {
      await db.query(`insert into shopify_order_lines(company_entity_id, shop_domain, order_id, title, quantity, price, discount_allocated) values ($1,'a.myshopify.com',$2,$3,$4,$5,$6)`,
        [A, id, title, qty, price, disc]);
    }
  };
  // The credited day is the ORDER's own day in the company's timezone, as the
  // real attribution run writes it. Counting back from today instead drifts a
  // day whenever the company's date differs from UTC's, which silently moved
  // the seed order outside the counting window and left its exclusion untested.
  const attr = async (id, aff, basis = 'single_affiliate_code') => db.query(
    `insert into affiliate_attributions(company_entity_id, program_id, affiliate_id, shop_domain, order_id, order_day, order_currency, codes_on_order, basis)
     values ($1,$2,$3,'a.myshopify.com',$4,
             (select (o.shopify_created_at at time zone public.silo_company_timezone(o.company_entity_id))::date
                from shopify_orders o where o.company_entity_id = $1 and o.shop_domain = 'a.myshopify.com' and o.order_id = $4),
             'USD',1,$5)`, [A, progA, aff, id, basis]);
  // The seed purchase: $40 cap at 50% = $20 paid, plus a sock at full price.
  // It ALSO carries Pat's affiliate code, so it is an attributed order -- and
  // must still not count toward its own goal.
  await ord('S-SEED', [code.toLowerCase(), 'PATAFF'], 50, 32, [['Snow cap', 1, 40, 20], ['Sock', 1, 12, 0]]);
  await attr('S-SEED', affPat);
  let r = (await one('select public.affiliate_seed_sweep($1) as r', [progA])).r;
  assert.equal(r.purchased, 1);
  let c = await one('select state, seed_paid_cents::int as paid, goal_cents::int as goal, progress_cents::int as prog from affiliate_seed_claims where id = $1', [seedShared]);
  assert.deepEqual(c, { state: 'purchased', paid: 2000, goal: 6000, prog: 0 }, 'they get back what they paid for THAT item (not the sock); the goal is 3x what they paid; the seed order counts nothing');
  // ... and it counts nothing only because it is excluded by order id: every
  // other condition of the progress query holds for it, asserted here so the
  // line above cannot go vacuously green if these fixtures ever drift.
  const seedCountable = await one(
    `select count(*)::int as n
       from affiliate_attributions at join affiliate_seed_claims c on c.id = $1
      where at.company_entity_id = c.company_entity_id and at.program_id = c.program_id
        and at.affiliate_id = c.affiliate_id and at.order_id = c.seed_order_id
        and at.basis in ('single_affiliate_code', 'first_affiliate_code')
        and at.order_day >= c.seed_order_day
        and at.order_day <= least((now() at time zone public.silo_company_timezone(c.company_entity_id))::date - c.refund_days, c.goal_by)`,
    [seedShared]);
  assert.equal(seedCountable.n, 1, 'the seed order is otherwise countable: only the exclusion by order id keeps it out of the goal');
  // Sales: 30 days ago, 2 caps at $40 = $80, half refunded -> $40 counts.
  await ord('S-1', ['PATAFF'], 30, 80, [['Snow cap', 2, 40, 0]], 40); await attr('S-1', affPat);
  // Another product on Pat's code: does not count.
  await ord('S-2', ['PATAFF'], 30, 500, [['Trail jacket', 1, 500, 0]]); await attr('S-2', affPat);
  // Sam's sale of the cap: not Pat's.
  await ord('S-3', ['SAMAFF'], 30, 400, [['Snow cap', 10, 40, 0]]); await attr('S-3', affSam);
  // Pat's cap sale 5 days ago: still inside the 14-day refund window.
  await ord('S-4', ['PATAFF'], 5, 400, [['Snow cap', 10, 40, 0]]); await attr('S-4', affPat);
  // Mixed carts. Refunds are stored per order, so an order's refund comes off
  // this product's lines in full, never prorated: a cap bought with a jacket
  // and then refunded counts nothing (a share of the order would credit $36).
  await ord('S-6', ['PATAFF'], 30, 400, [['Snow cap', 1, 40, 0], ['Trail jacket', 1, 360, 0]], 40); await attr('S-6', affPat);
  r = (await one('select public.affiliate_seed_sweep($1) as r', [progA])).r;
  c = await one('select state, progress_cents::int as prog from affiliate_seed_claims where id = $1', [seedShared]);
  assert.deepEqual(c, { state: 'purchased', prog: 4000 }, '$40 of $60: refunds netted, other products, other affiliates and fresh sales left out');
  assert.equal(r.earned, 0);
});

await check('S4 reaching the goal writes the payback once, through the ledger and nothing else', async () => {
  await asSuper();
  // Two more caps, 20 days ago: $40 + $80 = $120 >= $60.
  await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, discount_codes, shopify_created_at)
                  values ($1,'a.myshopify.com','S-5','USD',80,'["PATAFF"]'::jsonb, now() - interval '20 days')`, [A]);
  await db.query(`insert into shopify_order_lines(company_entity_id, shop_domain, order_id, title, quantity, price) values ($1,'a.myshopify.com','S-5','snow cap ',2,40)`, [A]);
  await db.query(`insert into affiliate_attributions(company_entity_id, program_id, affiliate_id, shop_domain, order_id, order_day, order_currency, codes_on_order, basis)
                  values ($1,$2,$3,'a.myshopify.com','S-5',(now() at time zone 'America/Los_Angeles')::date - 20,'USD',1,'single_affiliate_code')`, [A, progA, affPat]);
  const before = Number((await one(`select count(*) as n from affiliate_commission_ledger where memo like 'Product seeding%'`)).n);
  const r = (await one('select public.affiliate_seed_sweep($1) as r', [progA])).r;
  assert.equal(r.earned, 1);
  await one('select public.affiliate_seed_sweep($1) as r', [progA]);
  await one('select public.affiliate_seed_sweep($1) as r', [progA]);
  const lines = await all(`select amount_cents::int as amt, kind, order_id, order_day from affiliate_commission_ledger where memo like 'Product seeding%'`);
  assert.equal(lines.length - before, 1, 'three sweeps, one payback');
  assert.deepEqual(lines[lines.length - 1], { amt: 2000, kind: 'manual_adjustment', order_id: null, order_day: null }, 'exactly what they paid, payable at once, not an order');
  const c = await one('select state, reimbursement_ledger_id is not null as paid from affiliate_seed_claims where id = $1', [seedShared]);
  assert.deepEqual(c, { state: 'earned', paid: true });
  await as(null, null);
  const portal = (await one(`select public.affiliate_portal_seeds('hash-pat') as r`)).r;
  assert.equal(portal.claims.find((x) => x.id === seedShared).state, 'earned');
  assert.equal(portal.offer.percent, 50);
});

await check('S4b a seed order refunded or cancelled before the goal: pay what is certainly still paid, else wait', async () => {
  await asSuper();
  const claim = (title, code, order) => one(`insert into affiliate_seed_claims(company_entity_id, program_id, affiliate_id, product_title, discount_percent, multiple, refund_days, goal_days,
                           state, code, customer_email, seed_order_id, seed_order_day, currency, seed_paid_cents, goal_cents, goal_by)
                         values ($1,$2,$3,$4,50,3,14,90,'purchased',$5,'p@x.test',$6,current_date - 40,'USD',2000,6000,current_date + 50)
                         returning id`, [A, progA, affPat, title, code, order]).then((x) => x.id);
  const ord = async (id, daysAgo, refunded, lines, cancelled = false) => {
    await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at, cancelled_at)
                    values ($1,'a.myshopify.com',$2,'USD',0,$3,'["PATAFF"]'::jsonb, now() - ($4 || ' days')::interval, case when $5 then now() end)`,
      [A, id, refunded, String(daysAgo), cancelled]);
    for (const [title, qty, price, disc] of lines) {
      await db.query(`insert into shopify_order_lines(company_entity_id, shop_domain, order_id, title, quantity, price, discount_allocated) values ($1,'a.myshopify.com',$2,$3,$4,$5,$6)`,
        [A, id, title, qty, price, disc]);
    }
  };
  // Each seed order: a $40 shell at 50% = $20.
  //   Rain: returned in full.            Mud: the order cancelled.
  //   Hail: $5 of it refunded (only item) -> $15 is certainly still paid.
  //   Wind: $17 refunded off a cart that also held a $12 sock -- which came back is unknown.
  //   Sun: the $100 jacket beside it returned, the shell kept -- unknown, so NOT cancelled.
  //   Fog: refunds not measured (NULL) -- unknown, so NOT paid.
  const rain = await claim('Rain shell', 'PATSEEDRAIN', 'S-RAIN'); await ord('S-RAIN', 40, 20, [['Rain shell', 1, 40, 20]]);
  const mud = await claim('Mud shell', 'PATSEEDMUD', 'S-MUD'); await ord('S-MUD', 40, 0, [['Mud shell', 1, 40, 20]], true);
  const hail = await claim('Hail shell', 'PATSEEDHAIL', 'S-HAIL'); await ord('S-HAIL', 40, 5, [['Hail shell', 1, 40, 20]]);
  const wind = await claim('Wind shell', 'PATSEEDWIND', 'S-WIND'); await ord('S-WIND', 40, 17, [['Wind shell', 1, 40, 20], ['Sock', 1, 12, 0]]);
  const sun = await claim('Sun shell', 'PATSEEDSUN', 'S-SUN'); await ord('S-SUN', 40, 100, [['Sun shell', 1, 40, 20], ['Trail jacket', 1, 100, 0]]);
  const fog = await claim('Fog shell', 'PATSEEDFOG', 'S-FOG'); await ord('S-FOG', 40, null, [['Fog shell', 1, 40, 20]]);
  // Then each goal is reached: $80 of each shell sold on Pat's code.
  for (const t of ['Rain', 'Mud', 'Hail', 'Wind', 'Sun', 'Fog']) {
    await ord(`S-${t}-SALE`, 20, 0, [[`${t} shell`, 2, 40, 0]]);
    await db.query(`insert into affiliate_attributions(company_entity_id, program_id, affiliate_id, shop_domain, order_id, order_day, order_currency, codes_on_order, basis)
                    values ($1,$2,$3,'a.myshopify.com',$4,(now() at time zone 'America/Los_Angeles')::date - 20,'USD',1,'single_affiliate_code')`, [A, progA, affPat, `S-${t}-SALE`]);
  }
  await one('select public.affiliate_seed_sweep($1) as r', [progA]);
  const st = async (id) => one(`select c.state, c.progress_cents::int as prog, l.amount_cents::int as amt
                                  from affiliate_seed_claims c left join affiliate_commission_ledger l on l.id = c.reimbursement_ledger_id where c.id = $1`, [id]);
  assert.deepEqual(await st(rain), { state: 'cancelled', prog: 8000, amt: null }, 'a returned seed product pays nothing back, goal or not');
  assert.deepEqual(await st(mud), { state: 'cancelled', prog: 8000, amt: null }, 'a cancelled seed order pays nothing back');
  assert.deepEqual(await st(hail), { state: 'earned', prog: 8000, amt: 1500 }, 'a partly refunded seed product pays back only what is still paid');
  assert.deepEqual(await st(wind), { state: 'purchased', prog: 8000, amt: null }, 'a refund on a mixed cart is not guessed at: nothing paid yet');
  assert.deepEqual(await st(sun), { state: 'purchased', prog: 8000, amt: null }, 'another item returned does not cancel the claim');
  assert.deepEqual(await st(fog), { state: 'purchased', prog: 8000, amt: null }, 'a refund not measured pays nothing yet');
});

await check('S5 a claim past its goal date and refund window expires, paying nothing', async () => {
  await asSuper();
  const id = (await one(`insert into affiliate_seed_claims(company_entity_id, program_id, affiliate_id, product_title, discount_percent, multiple, refund_days, goal_days,
                           state, code, customer_email, seed_order_id, seed_order_day, currency, seed_paid_cents, goal_cents, goal_by)
                         values ($1,$2,$3,'Old hat',50,3,14,90,'purchased','PATSEEDOLD1','p@x.test','S-OLD',current_date - 200,'USD',1000,3000,current_date - 110)
                         returning id`, [A, progA, affPat])).id;
  const r = (await one('select public.affiliate_seed_sweep($1) as r', [progA])).r;
  assert.equal(r.expired, 1);
  assert.equal((await one('select state from affiliate_seed_claims where id = $1', [id])).state, 'expired');
});

// ── The agreement as a PDF (20261119010000) ───────────────────────────────
await check('TF1 changing the agreement file is a new terms version; the same file again is not', async () => {
  await as(U.ownerA, A);
  const v0 = (await one('select terms_version from affiliate_programs where id = $1', [progA])).terms_version;
  const sha = 'b'.repeat(64);
  await db.query('update affiliate_programs set terms_file_path = $2, terms_file_name = $3, terms_file_sha256 = $4 where id = $1', [progA, `${progA}/${sha}.pdf`, 'Agreement.pdf', sha]);
  assert.equal((await one('select terms_version from affiliate_programs where id = $1', [progA])).terms_version, v0 + 1);
  await db.query('update affiliate_programs set terms_file_name = $2 where id = $1', [progA, 'Renamed.pdf']);
  assert.equal((await one('select terms_version from affiliate_programs where id = $1', [progA])).terms_version, v0 + 1, 'a new display name alone is not a new version');
  await db.query('update affiliate_programs set terms_file_path = null, terms_file_name = null, terms_file_sha256 = null where id = $1', [progA]);
  assert.equal((await one('select terms_version from affiliate_programs where id = $1', [progA])).terms_version, v0 + 2, 'removing it is a new version too');
});

await check('TF2 the file path must be the program\'s own id and the file\'s hash', async () => {
  await as(U.ownerA, A);
  const sha = 'c'.repeat(64);
  for (const [path, why] of [[`${progB}/${sha}.pdf`, 'another program'], [`${progA}/${'d'.repeat(64)}.pdf`, 'a different hash'], [`${progA}/${sha}.exe`, 'not a pdf']]) {
    await assert.rejects(db.query('update affiliate_programs set terms_file_path = $2, terms_file_name = $3, terms_file_sha256 = $4 where id = $1', [progA, path, 'x.pdf', sha]), /terms_file_check/, why);
  }
  // A CHECK passes on NULL: every partly-filled row must still be refused,
  // above all another program's path with no hash (review on #1326).
  const own = `${progA}/${sha}.pdf`;
  for (const [path, name, hash, why] of [[`${progB}/${sha}.pdf`, 'x.pdf', null, 'another program, no hash'], [own, 'x.pdf', null, 'no hash'],
    [own, null, sha, 'no name'], [null, 'x.pdf', sha, 'no path'], [own, null, null, 'path only'], [null, 'x.pdf', null, 'name only'], [null, null, sha, 'hash only']]) {
    await assert.rejects(db.query('update affiliate_programs set terms_file_path = $2, terms_file_name = $3, terms_file_sha256 = $4 where id = $1', [progA, path, name, hash]), /terms_file_check/, why);
  }
});

await check('TF3 only the company\'s program managers upload, only into their own program, and nobody removes', async () => {
  await asSuper();
  assert.deepEqual(await one(`select public, allowed_mime_types from storage.buckets where id = 'affiliate-terms'`), { public: false, allowed_mime_types: ['application/pdf'] });
  const name = `${progA}/${'e'.repeat(64)}.pdf`;
  await as(U.ownerB, B);
  await assert.rejects(db.query(`insert into storage.objects(bucket_id, name) values ('affiliate-terms', $1)`, [name]), /row-level security/, 'another company cannot write into this program');
  await as(U.memberA, A);
  await assert.rejects(db.query(`insert into storage.objects(bucket_id, name) values ('affiliate-terms', $1)`, [name]), /row-level security/, 'a member who cannot manage programs cannot upload');
  await as(U.ownerA, A);
  await db.query(`insert into storage.objects(bucket_id, name) values ('affiliate-terms', $1)`, [name]);
  assert.equal((await all(`select name from storage.objects where bucket_id = 'affiliate-terms'`)).length, 1);
  await as(U.ownerB, B);
  assert.equal((await all(`select name from storage.objects where bucket_id = 'affiliate-terms'`)).length, 0, 'another company cannot read it');
  await as(U.ownerA, A);
  await db.query(`delete from storage.objects where bucket_id = 'affiliate-terms'`);
  await asSuper();
  assert.equal((await all(`select name from storage.objects where bucket_id = 'affiliate-terms'`)).length, 1, 'a signed version stays: no delete policy');
});

// ── Portal links stay live (20261119020000) ───────────────────────────────
await check('PL1 a new portal link leaves earlier ones working; a new sign-up link still replaces the old one', async () => {
  await asSuper();
  const a = await one(`select id, company_entity_id, program_id from affiliates where company_entity_id = $1 order by created_at limit 1`, [A]);
  const mint = (purpose, hash) => db.query(`select public.affiliate_issue_access_token($1,$2,$3,$4, now() + interval '1 day', $5)`, [a.company_entity_id, a.program_id, purpose, hash, a.id]);
  // Signing up: the link on the page and in the welcome email, then one in each later email.
  await mint('portal', 'pl1-accept'); await mint('portal', 'pl1-code-email'); await mint('portal', 'pl1-signin');
  const live = await all(`select token_hash from affiliate_access_tokens where token_hash like 'pl1-%' and revoked_at is null order by token_hash`);
  assert.deepEqual(live.map((r) => r.token_hash), ['pl1-accept', 'pl1-code-email', 'pl1-signin'], 'every portal link handed out still works');
  await mint('signup', 'pl1-invite-1'); await mint('signup', 'pl1-invite-2');
  const inv = await all(`select token_hash, revoked_at is null as live from affiliate_access_tokens where token_hash like 'pl1-invite-%' order by token_hash`);
  assert.deepEqual(inv.map((r) => [r.token_hash, r.live]), [['pl1-invite-1', false], ['pl1-invite-2', true]], 'only the newest invite works');
  await db.query(`delete from affiliate_access_tokens where token_hash like 'pl1-%'`);
});

// ── Refunds on any credited order (20261119040000) ────────────────────────
await check('RF1 a refund on a credited order whose code was retired is taken back, at the rate it earned', async () => {
  const rex = await newActive('Rex', 'REX');
  await orderA('1090', '2026-11-03', 'REX', 100);
  await settle();
  assert.equal(await ledgerSum('1090'), 1000, '10% of $100');
  await asSuper();
  await db.query(`update affiliate_codes set status = 'retired' where affiliate_id = $1`, [rex]);
  await db.query(`update shopify_orders set refunded_subtotal = 40 where order_id = '1090'`);
  await settle();
  assert.equal(await ledgerSum('1090'), 1000, 'the window pass matches active codes only, so it never sees this refund');
  await asSuper();
  const rate = (await one(`select commission_percent from affiliate_programs where id = $1`, [progA])).commission_percent;
  await db.query(`update affiliate_programs set commission_percent = 50 where id = $1`, [progA]);
  await db.exec('set role service_role');
  const r = (await one(`select public.affiliate_refresh_credited_orders($1) as r`, [progA])).r;
  assert.ok(r.orders_changed >= 1);
  await asSuper();
  assert.equal(await ledgerSum('1090'), 600, 'reduced to 10% of $60, the rate it was accrued at, not today\'s 50%');
  await db.exec('set role service_role');
  await one(`select public.affiliate_refresh_credited_orders($1) as r`, [progA]);
  await asSuper();
  assert.equal(await ledgerSum('1090'), 600, 'running it again changes nothing');
  // A refund that is later reversed in Shopify does not create credit here.
  await db.query(`update shopify_orders set refunded_subtotal = 0 where order_id = '1090'`);
  await db.exec('set role service_role');
  await one(`select public.affiliate_refresh_credited_orders($1) as r`, [progA]);
  await asSuper();
  assert.equal(await ledgerSum('1090'), 600, 'this pass only ever reduces');
  await db.query(`update affiliate_programs set commission_percent = $2 where id = $1`, [progA, rate]);
  await db.query(`update shopify_orders set refunded_subtotal = 40 where order_id = '1090'`);
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await one(`select has_function_privilege($1, 'public.affiliate_refresh_credited_orders(uuid)', 'execute') as x`, [role])).x, false, `${role} cannot call it`);
  }
});

await check('RF2 a credited order whose refunds read unknown once is still reduced when a refund is reported later', async () => {
  const kay = await newActive('Kay', 'KAY');
  await orderA('1091', '2026-11-03', 'KAY', 100);
  await settle();
  assert.equal(await ledgerSum('1091'), 1000, '10% of $100');
  await asSuper();
  await db.query(`update affiliate_codes set status = 'retired' where affiliate_id = $1`, [kay]);
  await db.query(`update shopify_orders set refunded_subtotal = null where order_id = '1091'`);
  await db.exec('set role service_role');
  await one(`select public.affiliate_refresh_credited_orders($1) as r`, [progA]);
  await asSuper();
  assert.equal((await one(`select basis from affiliate_attributions where order_id = '1091'`)).basis, 'refunds_not_measured', 'unknown is recorded as unknown');
  assert.equal(await ledgerSum('1091'), 1000, 'and is not taken as a full refund');
  await db.query(`update shopify_orders set refunded_subtotal = 100 where order_id = '1091'`);
  await db.exec('set role service_role');
  await one(`select public.affiliate_refresh_credited_orders($1) as r`, [progA]);
  await asSuper();
  assert.equal(await ledgerSum('1091'), 0, 'the later full refund is taken back');
  assert.equal((await one(`select basis from affiliate_attributions where order_id = '1091'`)).basis, 'single_affiliate_code', 'and the order is measured again');
});

// ── A refund after approval (20261119030000) ──────────────────────────────
await check('RR1 a refund that lands after approval stops the PayPal send and the export', async () => {
  await asSuper();
  const mk = async (prog, name) => {
    const aff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
      values ($1, $2, $3, $4, 'active', 1, now()) returning id`, [A, prog, name, `${name.toLowerCase()}@rr.test`])).id;
    const po = (await one(`insert into affiliate_payouts(company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
      values ($1, $2, $3, 'USD', 4000, $4, 'approved', $5, now()) returning id`, [A, prog, aff, prog === payProg ? 'paypal_payouts' : 'manual', U.finA])).id;
    return { aff, po };
  };
  const refund = async (prog, aff) => {
    await as(U.finA, A);
    await db.query(`insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, source, memo)
      values ($1,$2,$3,'manual_adjustment',-1500,'USD','manual','refund after approval')`, [A, prog, aff]);
    await asSuper();
  };
  // PayPal send.
  const s = await mk(payProg, 'Rria');
  await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email) values ($1,$2,'paypal','rria@pay.test')`, [A, s.aff]);
  await refund(payProg, s.aff);
  await db.exec('set role service_role');
  await assert.rejects(db.query('select affiliate_payout_send_claim($1, $4, $2, $3)', [s.po, 'sandbox', U.finA, A]),
    /refunds or reductions arrived after this payout was built/);
  await asSuper();
  assert.equal((await one('select count(*)::int as n from affiliate_payout_sends where payout_id = $1', [s.po])).n, 0, 'nothing was reserved, so nothing reached PayPal');
  // Export: the clean payout goes, the refunded one is skipped.
  const clean = await mk(progA, 'Rrb');
  const hit = await mk(progA, 'Rrc');
  await refund(progA, hit.aff);
  await as(U.mgrA, A);
  const r = (await one(`select public.affiliate_claim_payout_export($1, $2::uuid[]) as r`, [progA, `{${clean.po},${hit.po}}`])).r;
  assert.deepEqual(r.payouts.map((x) => x.id), [clean.po], 'only the payout with no new refund is exported');
  assert.deepEqual(r.skipped, [hit.po], 'the refunded one is reported as skipped');
  await asSuper();
  assert.equal((await one('select status from affiliate_payouts where id = $1', [hit.po])).status, 'approved');
  for (const fn of ['affiliate_payout_has_new_reductions']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege($1, 'public.${fn}(uuid)', 'execute') as x`, [role])).x, false, `${role} cannot call ${fn}`);
    }
  }
});

await check('RR2 Retry of an unconfirmed attempt is refused once a refund lands, and the attempt stays as it was', async () => {
  await asSuper();
  const aff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
    values ($1, $2, 'Rrd', 'rrd@rr.test', 'active', 1, now()) returning id`, [A, payProg])).id;
  const po = (await one(`insert into affiliate_payouts(company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 4000, 'paypal_payouts', 'approved', $4, now()) returning id`, [A, payProg, aff, U.finA])).id;
  await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email) values ($1,$2,'paypal','rrd@pay.test')`, [A, aff]);
  await db.exec('set role service_role');
  const claim = (await one('select affiliate_payout_send_claim($1, $4, $2, $3) as r', [po, 'sandbox', U.finA, A])).r;
  await db.query('select affiliate_payout_retry_check($1, $2)', [claim.send_id, A]);
  await assert.rejects(db.query('select affiliate_payout_retry_check($1, $2)', [claim.send_id, B]), /no such attempt in this company/);
  await as(U.finA, A);
  await db.query(`insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, source, memo)
    values ($1,$2,$3,'manual_adjustment',-1500,'USD','manual','refund after the attempt')`, [A, payProg, aff]);
  await db.exec('reset role; set role service_role');
  await assert.rejects(db.query('select affiliate_payout_retry_check($1, $2)', [claim.send_id, A]), /refunds or reductions arrived/);
  await asSuper();
  const sn = await one('select state, provider_batch_id from affiliate_payout_sends where id = $1', [claim.send_id]);
  assert.deepEqual([sn.state, sn.provider_batch_id], ['unknown', null], 'the attempt and its key are kept for investigation');
  assert.equal((await one(`select has_function_privilege('authenticated', 'public.affiliate_payout_retry_check(uuid,uuid)', 'execute') as x`)).x, false);
});

await check('FR1 a regular member reads no earnings, payouts or PayPal addresses; finance does', async () => {
  const T = ['affiliate_commission_ledger', 'affiliate_payouts', 'affiliate_payout_items', 'affiliate_payout_sends', 'affiliate_payout_accounts'];
  await asSuper();
  const all = {};
  for (const t of T) all[t] = Number((await one(`select count(*)::int as n from ${t} where company_entity_id = $1`, [A])).n);
  assert.ok(all.affiliate_commission_ledger > 0 && all.affiliate_payouts > 0, 'there is money to hide');
  await as(U.memberA, A);
  for (const t of T) assert.equal(Number((await one(`select count(*)::int as n from ${t}`)).n), 0, `a member reads nothing from ${t}`);
  assert.equal(Number((await one('select count(*)::int as n from affiliate_balances_v')).n), 0, 'nor through the balances view');
  assert.ok(Number((await one('select count(*)::int as n from affiliates')).n) > 0, 'the program itself stays visible');
  await as(U.finA, A);
  for (const t of ['affiliate_commission_ledger', 'affiliate_payouts']) assert.equal(Number((await one(`select count(*)::int as n from ${t}`)).n), all[t], `finance reads all of ${t}`);
  await asSuper();
});

// ── P: staff scoped to one program, and a share named for some creators ──
// (20261121210000.) Both are additive: null means everything, which is what
// every grant and every share made before it means. The first check is that
// nothing moved for anyone who was there already.
let progSide; let affSide; let shareMain; let sideToken;
await check('P1 nobody is scoped until somebody is given a program-only grant', async () => {
  progSide = await seedProgram(U.ownerA, A, 'scope-side');
  await as(U.mgrA, A);   // holds the company-wide grant from B2
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, false);
  for (const prog of [progA, progSide]) {
    assert.equal((await one('select public.affiliate_visible_program($1) as v', [prog])).v, true,
      'an unscoped grant still means every program');
    assert.equal((await one('select public.can_manage_affiliate_program($1) as v', [prog])).v, true);
  }
  await as(U.memberA, A);
  assert.equal((await one('select public.affiliate_visible_program($1) as v', [progA])).v, true,
    'and someone with no grant at all is not scoped either -- they are stopped by the manage gate, as before');
  assert.equal((await one('select public.can_manage_affiliate_program($1) as v', [progA])).v, false);
});

await check('P2 a program-only grant narrows what that person reads', async () => {
  await as(U.ownerA, A);
  affSide = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Side','side@creator.test','active',1,now()) returning id`, [A, progSide])).id;
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progA]);
  await as(U.memberA, A);
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, true);
  assert.equal((await one('select public.affiliate_visible_program($1) as v', [progA])).v, true);
  assert.equal((await one('select public.affiliate_visible_program($1) as v', [progSide])).v, false);
  const progs = (await all('select slug from affiliate_programs order by slug')).map((r) => r.slug);
  assert.deepEqual(progs, ['creators'], 'the other program is not theirs to see');
  const seen = await all('select program_id from affiliates');
  assert.ok(seen.length > 0, 'they still read their own program');
  assert.equal(seen.filter((r) => r.program_id === progSide).length, 0, 'and none of the other program');
});

await check('P3 a scoped manager writes in their program and nowhere else', async () => {
  await as(U.memberA, A);
  const mine = await db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Theirs','theirs@creator.test','active',1,now()) returning id`, [A, progA]);
  assert.equal(mine.rows.length, 1, 'their own program is theirs to run');
  await assert.rejects(db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Not theirs','no@creator.test','active',1,now())`, [A, progSide]),
    'a program they were not given is refused');
  // An RLS-refused UPDATE succeeds with zero rows rather than erroring.
  const up = await db.query('update affiliates set display_name = $1 where id = $2 returning id', ['Taken over', affSide]);
  assert.equal(up.rows.length, 0, 'and so is editing a creator in it');
  await asSuper();
  assert.equal((await one('select display_name from affiliates where id = $1', [affSide])).display_name, 'Side');
});

await check('P4 one company-wide grant alongside a program grant still means everything', async () => {
  await as(U.ownerA, A);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id) values ($1,$2)', [A, U.memberA]);
  await as(U.memberA, A);
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, false,
    'the wider grant wins; a narrow one never takes access away');
  assert.equal((await one('select public.affiliate_visible_program($1) as v', [progSide])).v, true);
  await as(U.ownerA, A);
  await db.query('delete from affiliate_program_managers where user_id = $1 and program_id is null', [U.memberA]);
  await as(U.memberA, A);
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, true, 'and taking it away scopes them again');
});

await check('P5 an exec or owner is never scoped by a grant', async () => {
  await as(U.ownerA, A);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.ownerA, progA]);
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, false);
  assert.equal((await one('select public.affiliate_visible_program($1) as v', [progSide])).v, true);
  await db.query('delete from affiliate_program_managers where user_id = $1', [U.ownerA]);
});

await check('P6 a grant cannot name another company\'s program', async () => {
  await asSuper();
  await assert.rejects(db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.mgrAB, progB]), 'the composite key refuses a program from company B');
});

await check('P7 one person may be scoped to several programs', async () => {
  await as(U.ownerA, A);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progSide]);
  await as(U.memberA, A);
  for (const prog of [progA, progSide]) {
    assert.equal((await one('select public.affiliate_visible_program($1) as v', [prog])).v, true);
  }
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, true, 'two named programs is still scoped');
  await as(U.ownerA, A);
  await db.query('delete from affiliate_program_managers where user_id = $1 and program_id = $2', [U.memberA, progSide]);
  await assert.rejects(db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progA]), 'but the same program twice is still one grant');
});

await check('P8 a share with no audience reaches everyone; named, only those named', async () => {
  await as(U.ownerA, A);
  shareMain = (await one(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, event_on)
     values ($1,$2,'launch','P8','Named drop', current_date + 10) returning id`, [A, progA])).id;
  const push = (await one(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, parent_source_id)
     values ($1,$2,'product','launch:P8:Cap','Named cap','P8') returning id`, [A, progA])).id;
  sideToken = 'hash-scope-sam';
  await asSuper();   // minting a token is a server-side call, as in A-series
  await db.query(`select public.affiliate_issue_access_token($1,$2,'portal',$3,now() + interval '30 days',$4)`,
    [A, progA, sideToken, affSam]);
  const feed = async (tok) => (await one('select public.affiliate_portal_feed($1) as f', [tok])).f;
  const titleOf = (f) => f.items.filter((i) => i.title === 'Named drop');
  await as(null, null);
  for (const tok of ['hash-pat', sideToken]) {
    assert.equal(titleOf(await feed(tok)).length, 1, `with no audience the share is for everyone (${tok})`);
  }
  await as(U.ownerA, A);
  await db.query('insert into affiliate_feed_audience(company_entity_id, feed_item_id, affiliate_id) values ($1,$2,$3)',
    [A, shareMain, affPat]);
  await as(null, null);
  assert.equal(titleOf(await feed('hash-pat')).length, 1, 'the creator it names still sees it');
  assert.equal(titleOf(await feed(sideToken)).length, 0, 'and nobody else does');
  // A product under a launch carries its own audience the same way.
  await as(U.ownerA, A);
  await db.query('insert into affiliate_feed_audience(company_entity_id, feed_item_id, affiliate_id) values ($1,$2,$3)',
    [A, push, affPat]);
  await db.query('insert into affiliate_feed_audience(company_entity_id, feed_item_id, affiliate_id) values ($1,$2,$3)',
    [A, shareMain, affSam]);
  await as(null, null);
  const samLaunch = titleOf(await feed(sideToken));
  assert.equal(samLaunch.length, 1, 'adding them to the launch lets them in');
  assert.deepEqual(samLaunch[0].push.map((x) => x.title), [], 'but the product under it was not for them');
  assert.deepEqual(titleOf(await feed('hash-pat'))[0].push.map((x) => x.title), ['Named cap']);
});

await check('P9 an audience may only name a creator in that share\'s own program', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query('insert into affiliate_feed_audience(company_entity_id, feed_item_id, affiliate_id) values ($1,$2,$3)',
    [A, shareMain, affSide]), 'a creator from the other program cannot be named');
  await as(U.ownerB, B);
  await assert.rejects(db.query('insert into affiliate_feed_audience(company_entity_id, feed_item_id, affiliate_id) values ($1,$2,$3)',
    [B, shareMain, affPat]), 'and another company cannot write into this share at all');
  await asSuper();
  assert.equal(Number((await one('select count(*)::int as n from affiliate_feed_audience where feed_item_id = $1', [shareMain])).n), 2);
});

await check('P10 the audience table is scoped and is not client-readable by anon', async () => {
  await as(U.memberA, A);   // scoped to progA
  assert.ok(Number((await one('select count(*)::int as n from affiliate_feed_audience')).n) > 0, 'their own program\'s rows');
  await as(U.ownerB, B);
  assert.equal(Number((await one('select count(*)::int as n from affiliate_feed_audience')).n), 0, 'another company reads none');
  await asSuper();
  assert.equal((await one(`select has_function_privilege('authenticated', 'public.affiliate_feed_item_for(uuid,uuid)', 'execute') as x`)).x, false);
  assert.equal((await one(`select has_function_privilege('anon', 'public.affiliate_manager_scoped()', 'execute') as x`)).x, false);
  assert.equal((await one(`select has_function_privilege('anon', 'public.affiliate_visible_program(uuid)', 'execute') as x`)).x, false);
  assert.equal((await one(`select relrowsecurity from pg_class where oid = 'public.affiliate_feed_audience'::regclass`)).relrowsecurity, true);
});

await check('P11 a scoped manager cannot reach another program through a privileged RPC', async () => {
  // The policies in section 3 are not the boundary for a SECURITY DEFINER
  // function: it runs as the owner, so they never see it. Thirteen of those
  // are callable by `authenticated` on the company gate alone, which is why
  // the scope is also a trigger (review of #1350).
  await as(U.ownerA, A);
  const src = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Reachable','reach@creator.test','active',1,now()) returning id`, [A, progA])).id;
  await as(U.memberA, A);   // scoped to progA by P2
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, true, 'still scoped');
  await assert.rejects(db.query('select public.affiliate_add_to_program($1,$2)', [src, progSide]),
    /affiliate_program_scope/, 'the definer RPC is stopped by the trigger, not by a policy');
  await asSuper();
  assert.equal(Number((await one('select count(*)::int as n from affiliates where program_id = $1 and display_name = $2',
    [progSide, 'Reachable'])).n), 0, 'and nothing was written');
  // The same call for the program they WERE given goes through.
  await as(U.ownerA, A);
  const prog3 = await seedProgram(U.ownerA, A, 'scope-third');
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, prog3]);
  await as(U.memberA, A);
  const added = (await one('select public.affiliate_add_to_program($1,$2) as r', [src, prog3])).r;
  assert.equal(added.added, true, 'a program they hold is theirs to add to');
});

await check('P12 a server-side caller is never scoped, so the syncs are untouched', async () => {
  // auth.uid() is null for the service role, a cron and every sync, so the
  // guard takes its first branch and nothing else runs.
  await asSuper();
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, false,
    'with no signed-in user there is nobody to be scoped');
  // And the service role, which has no grant on that function at all, writes
  // through the trigger without it standing in the way.
  await as(null, null);
  const r = await db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Synced','synced@creator.test','active',1,now()) returning id`, [A, progSide]);
  assert.equal(r.rows.length, 1, 'the service role writes any program, as before');
  await asSuper();
  await db.query('delete from affiliates where display_name = $1', ['Synced']);
});

await check('P13 the scope guard is attached to every affiliate table that has a program', async () => {
  await asSuper();
  const missing = await all(`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and (c.relname = 'affiliates' or c.relname like 'affiliate\\_%')
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'program_id' and not a.attisdropped)
       and (select count(*) from pg_trigger t
             where t.tgrelid = c.oid and t.tgname like '%_program_scope_%' and t.tgenabled <> 'D') <> 3
     order by 1`);
  assert.deepEqual(missing.map((r) => r.relname), [],
    'insert, update and delete, on every one of them -- a sweep, so a new table gets it by calling the function');
});

await check('P14 a share\'s audience is replaced in one call, not emptied and refilled', async () => {
  await as(U.ownerA, A);
  const before = await all('select affiliate_id from affiliate_feed_audience where feed_item_id = $1 order by affiliate_id', [shareMain]);
  assert.equal(before.length, 2, 'P8 left two creators named');
  const r = (await one('select public.affiliate_feed_set_audience($1,$2) as r', [shareMain, [affPat]])).r;
  assert.equal(r.named, 1);
  assert.deepEqual((await all('select affiliate_id from affiliate_feed_audience where feed_item_id = $1', [shareMain])).map((x) => x.affiliate_id),
    [affPat], 'the whole audience is replaced');
  // PGlite is one connection, so the lock cannot be raced here. What IS
  // provable is that the function is the only path that needs to be atomic:
  // it does both changes in its own transaction, so no reader can see the
  // share unnarrowed in between.
  assert.equal((await one(`select public.affiliate_feed_set_audience($1,'{}') as r`, [shareMain])).r.named, 0);
  // Read as the server, because affiliate_feed_item_for is deliberately out
  // of reach of every client role.
  await asSuper();
  assert.equal((await one('select public.affiliate_feed_item_for($1,$2) as v', [shareMain, affSam])).v, true,
    'an empty audience hands the share back to everyone');
  await as(U.ownerA, A);
  await db.query('select public.affiliate_feed_set_audience($1,$2)', [shareMain, [affPat]]);
});

await check('P15 the audience RPC refuses a creator from another program, and another program\'s manager', async () => {
  await as(U.ownerA, A);
  await assert.rejects(db.query('select public.affiliate_feed_set_audience($1,$2)', [shareMain, [affSide]]),
    /not in this program/, 'a creator who is not in the share\'s program cannot be named');
  // memberA holds progA and prog3, so a share of progA IS theirs.
  await as(U.memberA, A);
  assert.ok((await one('select public.affiliate_feed_set_audience($1,$2) as r', [shareMain, [affPat]])).r);
  // A manager scoped to another program only must not touch it.
  await as(U.ownerA, A);
  await db.query('delete from affiliate_program_managers where user_id = $1', [U.memberA]);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progSide]);
  await as(U.memberA, A);
  await assert.rejects(db.query('select public.affiliate_feed_set_audience($1,$2)', [shareMain, [affPat]]),
    /not allowed|no such share/, 'and a manager of another program cannot');
  await as(U.ownerB, B);
  await assert.rejects(db.query('select public.affiliate_feed_set_audience($1,$2)', [shareMain, [affPat]]),
    /no such share/, 'nor can another company, which cannot even see it');
  // Put the grants back as P2 left them, for anything after this.
  await as(U.ownerA, A);
  await db.query('delete from affiliate_program_managers where user_id = $1', [U.memberA]);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progA]);
  await asSuper();
});

await check('P16 adding someone to a program a manager holds still needs the program they come FROM', async () => {
  // The reverse direction of P11, and the one the trigger CANNOT see: every
  // row affiliate_add_to_program writes belongs to the destination, which this
  // caller does hold. What it reads is the source: contact details, the
  // carried terms acceptance and the PayPal address (review cycle 2 of #1350).
  await as(U.ownerA, A);
  const src = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Copy Me','copyme@creator.test','active',1,now()) returning id`, [A, progA])).id;
  // That table has no write policy for a client role at all, so the row goes
  // in as the server, which is how the real one gets there.
  await asSuper();
  await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email)
     values ($1,$2,'paypal','copyme@paypal.test')`, [A, src]);
  await as(U.ownerA, A);
  // Scope the manager to the DESTINATION only.
  await db.query('delete from affiliate_program_managers where user_id = $1', [U.memberA]);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progSide]);
  await as(U.memberA, A);
  await assert.rejects(db.query('select public.affiliate_add_to_program($1,$2)', [src, progSide]),
    /not allowed/, 'the program they are copied out of has to be one this caller was given');
  await asSuper();
  assert.equal(Number((await one('select count(*)::int as n from affiliates where program_id = $1 and display_name = $2',
    [progSide, 'Copy Me'])).n), 0, 'and nothing of theirs was copied across');
  assert.equal(Number((await one('select count(*)::int as n from affiliate_payout_accounts where payout_email = $1',
    ['copyme@paypal.test'])).n), 1, 'their payout address stayed where it was');
  // Holding both ends is what makes it allowed.
  await as(U.ownerA, A);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progA]);
  await as(U.memberA, A);
  assert.equal((await one('select public.affiliate_add_to_program($1,$2) as r', [src, progSide])).r.added, true,
    'both ends held, the add goes through');
  // Leave the grants as P2 had them.
  await as(U.ownerA, A);
  await db.query('delete from affiliate_program_managers where user_id = $1', [U.memberA]);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)',
    [A, U.memberA, progA]);
  await asSuper();
});

await check('P17 a save only replaces within the creators it was shown', async () => {
  // The dialog lists the program's creators, and a program past one page, or a
  // creator who has left it, is not among them. Saving the ticked boxes must
  // not drop a recipient the list never offered (review cycle 2 of #1350).
  await as(U.ownerA, A);
  assert.equal((await one('select public.affiliate_feed_set_audience($1,$2) as r', [shareMain, [affPat, affSam]])).r.named, 2);
  const r = (await one('select public.affiliate_feed_set_audience($1,$2,$3) as r', [shareMain, [affSam], [affSam]])).r;
  assert.equal(r.named, 2, 'the creator outside the scope keeps their row');
  assert.deepEqual((await all('select affiliate_id from affiliate_feed_audience where feed_item_id = $1 order by affiliate_id', [shareMain]))
    .map((x) => x.affiliate_id).sort(), [affPat, affSam].sort());
  // Naming somebody the caller did not show is a list claiming authority it
  // never had.
  await assert.rejects(db.query('select public.affiliate_feed_set_audience($1,$2,$3)', [shareMain, [affPat], [affSam]]),
    /not among those offered/);
  // And a null scope is still the whole audience, which is what proves the
  // scope is what preserved the row above.
  assert.equal((await one('select public.affiliate_feed_set_audience($1,$2,null) as r', [shareMain, [affSam]])).r.named, 1);
  await as(U.ownerA, A);
  await db.query('select public.affiliate_feed_set_audience($1,$2)', [shareMain, [affPat]]);
  await asSuper();
});

await check('Q1 one person has one PayPal address across their programs', async () => {
  // Blake, 2026-11-21: "No one PayPal per affiliate" -- the address belongs to
  // the person, not to the membership.
  await asSuper();
  const other = await seedProgram(U.ownerA, A, 'person-second');
  await as(U.ownerA, A);
  await db.query('select public.affiliate_add_to_program($1,$2)', [affPat, other]);
  const twin = (await one('select id from affiliates where company_entity_id = $1 and program_id = $2 and lower(contact_email) = lower((select contact_email from affiliates where id = $3))',
    [A, other, affPat])).id;
  await asSuper();
  // An address given in one program reaches the other, even where that one had
  // no row at all.
  await db.query('delete from affiliate_payout_accounts where affiliate_id in ($1,$2)', [affPat, twin]);
  await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email)
     values ($1,$2,'paypal','pat@paypal.test')`, [A, affPat]);
  assert.deepEqual((await all('select affiliate_id, payout_email from affiliate_payout_accounts where affiliate_id in ($1,$2) order by affiliate_id', [affPat, twin]))
    .map((r) => r.payout_email), ['pat@paypal.test', 'pat@paypal.test'].slice(0, 2), 'both memberships hold the one address');
  assert.equal(Number((await one('select count(*)::int as n from affiliate_payout_accounts where affiliate_id = $1', [twin])).n), 1,
    'a row was written where there was none, so the other program can pay them');
  // And a change on either side moves the person, not one program.
  await db.query(`update affiliate_payout_accounts set payout_email = 'pat.new@paypal.test' where affiliate_id = $1`, [twin]);
  assert.deepEqual((await all('select payout_email from affiliate_payout_accounts where affiliate_id in ($1,$2)', [affPat, twin]))
    .map((r) => r.payout_email), ['pat.new@paypal.test', 'pat.new@paypal.test'], 'an edit on one side moves both');
  // A Stripe Express row is per affiliate by construction and is left alone.
  await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email)
     values ($1,$2,'stripe_express','pat.stripe@paypal.test')`, [A, affPat]);
  assert.equal(Number((await one(`select count(*)::int as n from affiliate_payout_accounts
    where affiliate_id = $1 and provider = 'stripe_express'`, [twin])).n), 0,
    'a Stripe row is not copied across: that account belongs to the one membership');
  await db.query(`delete from affiliate_payout_accounts where provider = 'stripe_express' and affiliate_id = $1`, [affPat]);
  // Somebody else is not swept up in it.
  assert.equal(Number((await one(`select count(*)::int as n from affiliate_payout_accounts pa
     join affiliates a on a.id = pa.affiliate_id
    where a.company_entity_id = $1 and lower(a.contact_email) <> lower((select contact_email from affiliates where id = $2))
      and pa.payout_email like 'pat%@paypal.test'`, [A, affPat])).n), 0,
    'and nobody else is paid at their address');
});

await check('Q2 changing a creator\'s address moves the whole person and ends the link mailed to the old one', async () => {
  await asSuper();
  const other = (await one(`select id from affiliate_programs where company_entity_id = $1 and slug = 'person-second'`, [A])).id;
  const twin = (await one('select id from affiliates where company_entity_id = $1 and program_id = $2 and lower(contact_email) = lower((select contact_email from affiliates where id = $3))',
    [A, other, affPat])).id;
  const was = (await one('select contact_email from affiliates where id = $1', [affPat])).contact_email;
  await db.query(`select public.affiliate_issue_access_token($1,$2,'portal','hash-person-live',now() + interval '30 days',$3)`, [A, progA, affPat]);
  await db.query('update affiliate_access_tokens set mailed_to_hash = public.affiliate_contact_key($1) where token_hash = $2', [was, 'hash-person-live']);
  // The portal link works while the address is still theirs.
  assert.ok(Number((await one(`select count(*)::int as n from public.affiliate_portal_brands('hash-person-live')`)).n) >= 2,
    'and the brand switcher shows both of their programs');
  await as(U.ownerA, A);
  await db.query(`update affiliates set contact_email = 'pat.moved@creator.test' where id = $1`, [affPat]);
  await asSuper();
  assert.equal((await one('select contact_email from affiliates where id = $1', [twin])).contact_email, 'pat.moved@creator.test',
    'their other membership follows, or the brand switcher splits one person in two');
  assert.ok((await one('select revoked_at from affiliate_access_tokens where token_hash = $1', ['hash-person-live'])).revoked_at,
    'and the link mailed to the old address is revoked, not left to fail silently');
  assert.equal(Number((await one(`select count(*)::int as n from public.affiliate_portal_brands('hash-person-live')`)).n), 0,
    'which is what it already did: that check is the authorization and is untouched');
  // Put the address back for anything after this.
  await as(U.ownerA, A);
  await db.query('update affiliates set contact_email = $2 where id = $1', [affPat, was]);
  await asSuper();
});

await check('Q2b a scoped manager may not move a person through a program they were not given', async () => {
  // The cascade is SECURITY DEFINER and reaches every membership and every
  // portal link of that person in the company, so the right to make it is
  // the right to manage ALL of their programs -- checked before anything is
  // written, and said in words rather than as a raw refusal from a table the
  // editor never named (#1351).
  await asSuper();
  const other = (await one(`select id from affiliate_programs where company_entity_id = $1 and slug = 'person-second'`, [A])).id;
  const was = (await one('select contact_email from affiliates where id = $1', [affPat])).contact_email;
  await as(U.ownerA, A);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3) on conflict do nothing',
    [A, U.memberA, progA]);
  await as(U.memberA, A);
  assert.equal((await one('select public.affiliate_manager_scoped() as v')).v, true, 'the grant is a program-only one');
  assert.equal((await one('select public.affiliate_visible_program($1) as v', [other])).v, false, 'and the person\'s other program is not theirs');
  await assert.rejects(db.query(`update affiliates set contact_email = 'pat.taken@creator.test' where id = $1`, [affPat]),
    /affiliate_program_scope/, 'the edit is refused before anything is propagated');
  await asSuper();
  assert.equal((await one('select contact_email from affiliates where id = $1', [affPat])).contact_email, was,
    'and nothing moved: not their own row either');
  // The same edit by someone who manages the whole company still works.
  await as(U.ownerA, A);
  await db.query(`update affiliates set contact_email = 'pat.moved2@creator.test' where id = $1`, [affPat]);
  await asSuper();
  assert.equal((await one('select contact_email from affiliates where id = $1 and company_entity_id = $2', [affPat, A])).contact_email, 'pat.moved2@creator.test');
  await as(U.ownerA, A);
  await db.query('update affiliates set contact_email = $2 where id = $1', [affPat, was]);
  await asSuper();
});

await check('Q3 a person\'s programs are listed only as far as the caller may see them', async () => {
  await as(U.ownerA, A);
  const mine = await all('select program_id, program_name from public.affiliate_person_programs($1) order by program_name', [affPat]);
  assert.ok(mine.length >= 2, 'the owner sees every program this one person is in');
  // A manager given one program sees the one membership they were given: RLS
  // answers, so this is isolation rather than an omission.
  await as(U.memberA, A);
  const scoped = await all('select program_id from public.affiliate_person_programs($1)', [affPat]);
  assert.deepEqual(scoped.map((r) => r.program_id), [progA], 'a scoped manager sees only their own program\'s membership');
  await as(U.ownerB, B);
  assert.deepEqual(await all('select program_id from public.affiliate_person_programs($1)', [affPat]), [],
    'another company sees nothing at all');
  await asSuper();
  assert.equal((await one(`select has_function_privilege('anon','public.affiliate_person_programs(uuid)','execute') as x`)).x, false);
});

// The verify_v2_schema.sql blocks for this module, run as written. A guard a
// mutation removes must also turn the production drift check red.
// ── R: joining the program closes the recruiting message ────────────────
// Blake, 2026-11-24: a creator was DM'd outside SILO, nobody marked it sent,
// and after they were invited and joined, the draft still sat in another
// program's "To approve" one press from being sent to an affiliate.
await check('R1 a membership closes that person\'s open outreach, whichever program drafted it', async () => {
  await asSuper();
  const prog = await seedProgram(U.ownerA, A, 'starter-program');
  await as(U.mgrA, A);
  const pros = (await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, handle, contact_email, status, confidence, confidence_basis)
     values ($1,$2,'Jo Lomas','@jolomas','jo@creator.test','approved',0.9,'test fixture') returning id`, [A, prog])).id;
  await db.query(`insert into affiliate_outreach_drafts(company_entity_id, program_id, prospect_id, recipient_email, subject, body)
     values ($1,$2,$3,'jo@creator.test','Join us','Hello')`, [A, prog, pros]);
  // They are invited into a DIFFERENT program, which is how this happens.
  const other = await seedProgram(U.ownerA, A, 'starter-second');
  await asSuper();
  await db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, from_prospect_id)
     values ($1,$2,'Jo Lomas','jo@creator.test','invited',$3)`, [A, other, pros]);
  const row = await one('select state, outcome_note from affiliate_outreach_drafts where prospect_id = $1', [pros]);
  assert.equal(row.state, 'signed_up', 'the draft is closed the moment they are in the program');
  assert.match(String(row.outcome_note || ''), /already an affiliate/, 'and says why it closed');
});

await check('R2 the person is matched by their address too, not only by the prospect row', async () => {
  await asSuper();
  const prog = (await one(`select id from affiliate_programs where company_entity_id = $1 and slug = 'starter-program'`, [A])).id;
  await as(U.mgrA, A);
  const mine = (await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, handle, contact_email, status, confidence, confidence_basis)
     values ($1,$2,'Kit Rowe','@kitrowe','KIT@creator.test','approved',0.9,'test fixture') returning id`, [A, prog])).id;
  const other = (await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, handle, contact_email, status, confidence, confidence_basis)
     values ($1,$2,'Nobody Else','@nobody','else@creator.test','approved',0.9,'test fixture') returning id`, [A, prog])).id;
  await db.query(`insert into affiliate_outreach_drafts(company_entity_id, program_id, prospect_id, recipient_email, subject, body)
     values ($1,$2,$3,'kit@creator.test','Join us','Hello'), ($1,$2,$4,'else@creator.test','Join us','Hello')`, [A, prog, mine, other]);
  await asSuper();
  // No from_prospect_id at all: added by email, by import, or in another
  // program entirely. The address is the person.
  await db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Kit Rowe','Kit@Creator.test','active',1,now())`, [A, prog]);
  assert.equal((await one('select state from affiliate_outreach_drafts where prospect_id = $1', [mine])).state, 'signed_up',
    'their draft is closed on the address, however it was cased');
  assert.equal((await one('select state from affiliate_outreach_drafts where prospect_id = $1', [other])).state, 'draft',
    'and nobody else is swept up in it');
});

await check('R3 inviting somebody on the do-not-contact list still works, and still closes their draft', async () => {
  await asSuper();
  const prog = (await one(`select id from affiliate_programs where company_entity_id = $1 and slug = 'starter-program'`, [A])).id;
  await as(U.mgrA, A);
  const pros = (await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, handle, contact_email, status, confidence, confidence_basis)
     values ($1,$2,'Rue Vance','@ruevance','rue@creator.test','approved',0.9,'test fixture') returning id`, [A, prog])).id;
  await db.query(`insert into affiliate_outreach_drafts(company_entity_id, program_id, prospect_id, recipient_email, subject, body)
     values ($1,$2,$3,'rue@creator.test','Join us','Hello')`, [A, prog, pros]);
  await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized, reason)
     values ($1,'email','rue@creator.test','opted_out')`, [A]);
  await asSuper();
  // Closing a draft because they joined is not a decision to contact them, so
  // the suppression guard must not refuse it -- the refusal would land on the
  // INSERT of the membership, inside the same transaction.
  await db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, from_prospect_id)
     values ($1,$2,'Rue Vance','rue@creator.test','invited',$3)`, [A, prog, pros]);
  assert.equal((await one('select state from affiliate_outreach_drafts where prospect_id = $1', [pros])).state, 'signed_up',
    'the membership lands and the draft closes with it');
  await db.query(`delete from affiliate_suppressions where company_entity_id = $1 and value_normalized = 'rue@creator.test'`, [A]);
});

await check('R4 a scoped manager\'s invite is never refused by a draft in a program they were not given', async () => {
  // The close is a SECURITY DEFINER trigger, but auth.uid() is still theirs
  // inside it, so the scope guard would refuse the second write and roll back
  // the invite the manager WAS entitled to make.
  await asSuper();
  const progs = await all(`select id, slug from affiliate_programs where company_entity_id = $1 and slug in ('creators','scope-side')`, [A]);
  const mineProg = progs.find((r) => r.slug === 'creators').id;
  const theirsNot = progs.find((r) => r.slug === 'scope-side').id;
  await as(U.ownerA, A);
  await db.query('delete from affiliate_program_managers where company_entity_id = $1 and user_id = $2', [A, U.memberA]);
  await db.query('insert into affiliate_program_managers(company_entity_id, user_id, program_id) values ($1,$2,$3)', [A, U.memberA, mineProg]);
  await asSuper();
  const far = (await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, handle, contact_email, status, confidence, confidence_basis)
     values ($1,$2,'Wen Alder','@wenalder','wen@creator.test','approved',0.9,'test fixture') returning id`, [A, theirsNot])).id;
  const near = (await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, handle, contact_email, status, confidence, confidence_basis)
     values ($1,$2,'Wen Alder','@wenalder2','wen@creator.test','approved',0.9,'test fixture') returning id`, [A, mineProg])).id;
  await db.query(`insert into affiliate_outreach_drafts(company_entity_id, program_id, prospect_id, recipient_email, subject, body)
     values ($1,$2,$3,'wen@creator.test','Join us','Hello'), ($1,$4,$5,'wen@creator.test','Join us','Hello')`,
  [A, theirsNot, far, mineProg, near]);
  await as(U.memberA, A);
  const made = await db.query(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
     values ($1,$2,'Wen Alder','wen@creator.test','active',1,now()) returning id`, [A, mineProg]);
  assert.equal(made.rows.length, 1, 'the invite they were entitled to make goes through');
  await asSuper();
  assert.equal((await one('select state from affiliate_outreach_drafts where prospect_id = $1', [near])).state, 'signed_up',
    'the draft in their own program closes');
  assert.equal((await one('select state from affiliate_outreach_drafts where prospect_id = $1', [far])).state, 'draft',
    'and the one they may not touch is left exactly as it was');
  await as(U.ownerA, A);
  await db.query('delete from affiliate_program_managers where company_entity_id = $1 and user_id = $2', [A, U.memberA]);
});

await check('R5 the new drift check says MISSING on a database that has not had the migration, rather than erroring', async () => {
  // A literal `'f()'::regprocedure` is resolved while the query is planned,
  // before the CASE can reach its MISSING branch, so it THROWS on exactly the
  // database this check exists for: merged, not yet applied (review cycle 2).
  await asSuper();
  const verify = await readVerify();
  const start = verify.indexOf("select 'Affiliate outreach closes on joining' as check_name");
  assert.ok(start > 0, 'the check exists');
  const block = verify.slice(start, verify.indexOf(';', verify.indexOf('end as status', start)));
  await db.exec('begin; savepoint before_drop;');
  await db.exec('drop trigger if exists affiliate_outreach_close_when_joined_trg on public.affiliates;');
  await db.exec('drop function if exists public.affiliate_outreach_close_when_joined();');
  const row = await one(block);
  assert.match(String(row.status), /^MISSING/, 'it reports what to run');
  await db.exec('rollback to savepoint before_drop; commit;');
  assert.ok(await one("select to_regprocedure('public.affiliate_outreach_close_when_joined()') is not null as v"),
    'and the function is back');
});

// ── S: importing reps a brand already runs (20261203030000) ───────────────
// The danger is a code EARNING TODAY. SILO must be able to show what it
// already took without paying commission on any of it, and the history must
// not reach into another tenant's orders.
await check('S1 the code history counts this company\'s orders only, folded, and never a cancelled one', async () => {
  await as(U.memberA, A);
  const rows = await all(`select * from public.affiliate_code_order_history(array['pat10'])`);
  assert.equal(rows.length, 1);
  const h = rows[0];
  assert.equal(h.code, 'PAT10', 'the answer is keyed by the folded code, as Shopify matches');
  // Expected from the OTHER path over the same orders -- the order/code view,
  // which folds with upper() -- so this compares two independent readings
  // rather than restating the function being tested. Earlier checks in this
  // suite refund some of these orders, so nothing here is a fixed number.
  const want = await one(`select count(*) as orders, sum(net_subtotal) as total, count(net_subtotal) as measured
      from shopify_order_discount_codes_v
     where discount_code = 'PAT10' and cancelled_at is null`);
  assert.equal(Number(h.orders), Number(want.orders), 'every order on that code, lower-case rows included');
  assert.equal(Number(h.net_subtotal_sum), Number(want.total));
  assert.equal(Number(h.net_subtotal_measured), Number(want.measured),
    'an order whose refunds were never measured is counted but never summed');
  assert.ok(Number(h.orders) > Number(h.net_subtotal_measured), 'and this fixture has one of those');
  // The cancelled one is excluded, and it exists, so the exclusion is live.
  const cancelled = await one(`select count(*) as n from shopify_order_discount_codes_v
     where discount_code = 'PAT10' and cancelled_at is not null`);
  assert.ok(Number(cancelled.n) > 0, 'the fixture has a cancelled order on this code');
  assert.ok(h.first_order_at < h.last_order_at);
  // A code nobody has used answers with a zero, not with nothing: the preview
  // must be able to say "no orders yet" rather than leave a blank.
  const none = await all(`select * from public.affiliate_code_order_history(array['NEVERUSED'])`);
  assert.equal(Number(none[0].orders), 0);
  assert.equal(none[0].net_subtotal_sum, null, 'no orders means no total, never 0');
  assert.deepEqual(await all(`select * from public.affiliate_code_order_history(array[]::text[])`), []);
  assert.deepEqual(await all(`select * from public.affiliate_code_order_history(null)`), []);
});

await check('S2 another company\'s orders are invisible through the history, both ways', async () => {
  await as(U.ownerB, B);
  const rows = await all(`select * from public.affiliate_code_order_history(array['PAT10'])`);
  assert.equal(Number(rows[0].orders), 1, 'company B sees its own one order on that code text');
  assert.equal(Number(rows[0].net_subtotal_sum), 5000);
  await as(null);
});

await check('S3 an imported rep is an ordinary prospect, and cannot be imported twice', async () => {
  await as(U.mgrA, A);
  const made = await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, contact_email, source, status)
    values ($1,$2,'Pat Trails','pat@trails.test','imported','invited') returning id`, [A, progA]);
  assert.ok(made.id, 'an imported rep needs no handle or profile URL: the email identifies them');
  await assert.rejects(db.query(`insert into affiliate_prospects(company_entity_id, program_id, display_name, contact_email, source, status)
    values ($1,$2,'Pat again',' PAT@Trails.test ','imported','invited')`, [A, progA]), /duplicate|unique/i,
  'the same address twice is one person, whatever the case or the spacing');
  // A code taken over records that it was ADOPTED, and the overlap guard is
  // unchanged by any of this: one code still has one owner. (The Shopify id
  // it is driven by arrives in 20261110160000, which this suite's schema does
  // not carry; the edge-function suite covers that column.)
  const aff = await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, imported_at, from_prospect_id)
    values ($1,$2,'Pat Trails','pat@trails.test','invited', now(), $3) returning id`, [A, progA, made.id]);
  assert.ok((await one(`select imported_at from affiliates where id = $1`, [aff.id])).imported_at,
    'the rep says they came in on a list');
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status, source, adopted_at)
    values ($1,$2,$3,'TRAILS10', current_date, 'active', 'shopify_discount_code', now())`, [A, progA, aff.id]);
  const code = await one(`select adopted_at, starts_on from affiliate_codes where code = 'TRAILS10'`);
  assert.ok(code.adopted_at, 'the row says SILO took this code over rather than making it');
  // One code, one owner: unchanged by the import.
  const other = await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status)
    values ($1,$2,'Jo','jo@trails.test','invited') returning id`, [A, progA]);
  await assert.rejects(db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status, source)
    values ($1,$2,$3,'TRAILS10', current_date, 'active', 'shopify_discount_code')`, [A, progA, other.id]),
  /already assigned to another affiliate/);
  await db.query(`delete from affiliates where id = $1`, [other.id]);
  await db.query(`delete from affiliate_codes where code = 'TRAILS10'`);
  await db.query(`delete from affiliates where id = $1`, [aff.id]);
  await db.query(`delete from affiliate_prospects where id = $1`, [made.id]);
});

await check('S4 an imported code earns from the INSTANT of the import, not from that morning', async () => {
  await as(U.mgrA, A);
  // The brand settled this rep by hand and imported them at midday. Two
  // orders on the SAME company-local day, one each side of that instant:
  // `starts_on` is a day, so without the adoption instant the morning's
  // order would be attributed and paid a second time.
  await asSuper();
  const aff = await newAff('Dana Noon', 'dana@noon.test', 'imported_at=now()');
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status, source, adopted_at, earns_from)
    values ($1,$2,$3,'NOON10','2026-11-20','active','shopify_discount_code','2026-11-20T20:00:00Z','2026-11-20T20:00:00Z')`, [A, progA, aff]);
  for (const [id, at] of [['1101', '2026-11-20T18:00:00Z'], ['1102', '2026-11-20T22:00:00Z']]) {
    await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, order_number, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
      values ($1,'a.myshopify.com',$2,$3,'USD',10000,0,'["NOON10"]',$4)`, [A, id, `#${id}`, at]);
  }
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-20','2026-11-20')`, [progA]);
  const rows = Object.fromEntries((await all(
    `select order_id, basis, affiliate_id, commissionable_cents from affiliate_attributions
      where company_entity_id = $1 and order_id in ('1101','1102')`, [A])).map((r) => [r.order_id, r]));
  assert.equal(rows['1101'].basis, 'code_outside_window', 'the morning order was settled before migration and must not be paid again');
  assert.equal(rows['1101'].affiliate_id, null);
  assert.equal(rows['1102'].basis, 'single_affiliate_code', 'an order after the adoption instant earns normally');
  assert.equal(rows['1102'].affiliate_id, aff);
  assert.equal(Number(rows['1102'].commissionable_cents), 1000000, 'the whole order, in cents');
  // A code only TRACKED by its text -- a free-shipping or batch discount SILO
  // cannot drive, so it has no adoption at all -- carries the same instant,
  // and the morning order stays unpaid (review cycle 2, P1).
  await asSuper();
  await db.query(`update affiliate_codes set adopted_at = null where code = 'NOON10'`);
  await db.query(`delete from affiliate_attributions where company_entity_id = $1 and order_id = '1101'`, [A]);
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-20','2026-11-20')`, [progA]);
  assert.equal((await one(`select basis from affiliate_attributions where order_id = '1101'`)).basis, 'code_outside_window',
    'a tracked-only imported code bounds the same way: the instant, not the day');
  // A code SILO made itself has no instant at all, and the day rule is
  // exactly as it was: the same morning order earns once that code owns it.
  await asSuper();
  await db.query(`update affiliate_codes set earns_from = null where code = 'NOON10'`);
  await db.query(`delete from affiliate_attributions where company_entity_id = $1 and order_id = '1101'`, [A]);
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_resolve_attributions($1,'2026-11-20','2026-11-20')`, [progA]);
  assert.equal((await one(`select basis from affiliate_attributions where order_id = '1101'`)).basis, 'single_affiliate_code',
    'the instant bound applies to imported codes only');
  await asSuper();
  await db.query(`delete from affiliate_attributions where company_entity_id = $1 and order_id in ('1101','1102')`, [A]);
  await db.query(`delete from shopify_orders where company_entity_id = $1 and order_id in ('1101','1102')`, [A]);
  await db.query(`delete from affiliate_codes where code = 'NOON10'`);
  await db.query(`delete from affiliates where id = $1`, [aff]);
});

// ── AF: the 2026-12-04 audit fixes (20261204090000) ───────────────────────
// Each check is a gap the audit found in money that was already live.

await check('AF1 a payout the Friday run approved is recorded as paid, with nobody named', async () => {
  // The exact rows the Friday run leaves: approved, no approver, the flag set.
  await asSuper();
  const ap = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_at, approved_automatically)
    values ($1, $2, $3, 'USD', 900, 'paypal_payouts', 'approved', now(), true) returning id`, [A, payProg, payAff])).id;
  await db.exec('set role service_role');
  // No actor anywhere, which is what affiliate-payouts-scheduled sends.
  const c = (await one('select affiliate_payout_send_claim($1, $2, $3, $4) as r', [ap, A, 'live', null])).r;
  await db.query('select affiliate_payout_send_record($1, $2, $3, $4, $5)', [c.send_id, 'paid', 'BATCHAUTO', 'ITEMAUTO', 'SUCCESS']);
  await asSuper();
  const row = await one('select status, marked_paid_by, marked_paid_at, external_reference, paid_evidence from affiliate_payouts where id = $1', [ap]);
  assert.equal(row.status, 'marked_paid', 'PayPal confirmed it, so it is paid');
  assert.equal(row.marked_paid_by, null, 'and nobody is named for a payment nobody made');
  assert.ok(row.marked_paid_at && row.external_reference === 'ITEMAUTO' && /BATCHAUTO/.test(row.paid_evidence), 'the evidence is the provider\'s own');
  // The rule is not gone: a payout a PERSON approved still needs a person.
  const hp = (await one(`insert into affiliate_payouts
      (company_entity_id, program_id, affiliate_id, currency, amount_cents, method, status, approved_by, approved_at)
    values ($1, $2, $3, 'USD', 800, 'manual', 'approved', $4, now()) returning id`, [A, payProg, payAff, U.finA])).id;
  await assert.rejects(db.query(`update affiliate_payouts set status = 'marked_paid', marked_paid_at = now(),
      external_reference = 'x', paid_evidence = 'y' where id = $1`, [hp]), /affiliate_payouts_paid_has_evidence/);
  await db.query('delete from affiliate_payouts where id = $1', [hp]);
});

await check('AF2 automatic payouts, their ceiling and a shorter hold are the money gate\'s, in the database', async () => {
  const prog = await seedProgram(U.ownerA, A, 'autopay-gate', { refund_hold_days: 14 });
  await as(U.mgrA, A);
  await assert.rejects(db.query(`update affiliate_programs set payout_mode = 'auto_friday' where id = $1`, [prog]),
    /Only someone who can approve payouts/, 'a manager cannot switch it on through the API');
  await assert.rejects(db.query(`update affiliate_programs set auto_pay_ceiling_cents = 99999999 where id = $1`, [prog]),
    /Only someone who can approve payouts/, 'nor raise the ceiling');
  await assert.rejects(db.query(`insert into affiliate_programs(company_entity_id, name, slug, status, commission_percent, payout_mode)
      values ($1, 'born auto', 'born-auto', 'active', 10, 'auto_friday')`, [A]),
    /Only someone who can approve payouts/, 'nor create a program that is already automatic');
  // Everything else on the row is still the manager's.
  await db.query(`update affiliate_programs set name = 'renamed', refund_hold_days = 7 where id = $1`, [prog]);
  // The owner holds both gates: the row policy (manager) and the money gate.
  await as(U.ownerA, A);
  const on = await db.query(`update affiliate_programs set payout_mode = 'auto_friday', auto_pay_ceiling_cents = 50000 where id = $1 returning id`, [prog]);
  assert.equal(on.rows.length, 1, 'someone with the money gate can');
  await as(U.mgrA, A);
  await assert.rejects(db.query(`update affiliate_programs set refund_hold_days = 0 where id = $1`, [prog]),
    /Only someone who can approve payouts/, 'with auto-pay on, a shorter hold pays sooner with nobody approving');
  await db.query(`update affiliate_programs set refund_hold_days = 30, name = 'still editable' where id = $1`, [prog]);
  const row = await one('select payout_mode, auto_pay_ceiling_cents, refund_hold_days from affiliate_programs where id = $1', [prog]);
  assert.deepEqual([row.payout_mode, Number(row.auto_pay_ceiling_cents), row.refund_hold_days], ['auto_friday', 50000, 30]);
  // No person (a migration, a maintenance script) is not a browser.
  await asSuper();
  await db.query(`update affiliate_programs set auto_pay_ceiling_cents = 60000 where id = $1`, [prog]);
  await db.query('delete from affiliate_programs where id = $1', [prog]);
});

await check('AF3 editing a rate does not re-price an order already credited', async () => {
  const uma = await newActive('Uma', 'UMA');
  await orderA('1201', '2026-11-02', 'UMA', 40);
  await settle();
  assert.equal(await ledgerSum('1201'), 400, '10% when it was credited');
  await as(U.mgrA, A);
  await db.query(`update affiliates set commission_kind = 'percent_of_net', commission_percent = 20 where id = $1`, [uma]);
  await orderA('1202', '2026-11-03', 'UMA', 40);
  await settle();
  assert.equal(await ledgerSum('1201'), 400, 'the credited order keeps its rate');
  assert.equal(await ledgerSum('1202'), 800, 'a new order takes the new one');
  // And a refund on the old order is measured at the rate it was credited at.
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 20 where order_id = '1201'`);
  await settle();
  assert.equal(await ledgerSum('1201'), 200, 'half the order back is half of 10%, not a re-price to 20%');
});

await check('AF4 orders placed while a rep was paused stay unpaid after the resume', async () => {
  const pia = await newActive('Pia', 'PIA');
  await orderA('1211', '2026-11-02', 'PIA', 50);   // before the pause, not yet credited
  await as(U.mgrA, A);
  await db.query(`update affiliates set status = 'paused' where id = $1`, [pia]);
  let row = await one('select not_earning_since, not_earning_ranges::text as ranges from affiliates where id = $1', [pia]);
  assert.ok(row.not_earning_since, 'the pause is stamped');
  assert.equal(row.ranges, '{}');
  // The stamp is the database's: a hand-written one is dropped.
  await db.query(`update affiliates set not_earning_since = null, not_earning_ranges = '{[2020-01-01,2020-01-02)}', note = 'tried' where id = $1`, [pia]);
  row = await one('select not_earning_since, not_earning_ranges::text as ranges, note from affiliates where id = $1', [pia]);
  assert.ok(row.not_earning_since && row.ranges === '{}' && row.note === 'tried', 'the edit lands; the pause record does not move');
  // The fixtures' orders are in November, so the pause is moved back to the
  // 3rd -- with the trigger off, which only a superuser can do.
  await asSuper();
  await db.exec('alter table affiliates disable trigger affiliates_not_earning_trg');
  await db.query(`update affiliates set not_earning_since = '2026-11-03T00:00:00Z' where id = $1`, [pia]);
  await db.exec('alter table affiliates enable trigger affiliates_not_earning_trg');
  await orderA('1212', '2026-11-04', 'PIA', 70);   // during the pause
  await settle();
  assert.equal(await ledgerSum('1211') + await ledgerSum('1212'), 0, 'paused: nothing new');
  await as(U.mgrA, A);
  await db.query(`update affiliates set status = 'active' where id = $1`, [pia]);
  row = await one(`select not_earning_since, not_earning_ranges @> '2026-11-04T18:00:00Z'::timestamptz as covers from affiliates where id = $1`, [pia]);
  assert.ok(row.not_earning_since === null && row.covers === true, 'the finished pause is kept');
  const r = await settle();
  assert.equal(await ledgerSum('1211'), 500, 'what they earned before the pause is still theirs');
  assert.equal(await ledgerSum('1212'), 0, 'an order from the pause is not paid after it');
  assert.ok(r.skipped_paused_window >= 1, 'and the run says why');
  // A second pause is a second stretch, not a replacement for the first.
  await db.query(`update affiliates set status = 'terminated' where id = $1`, [pia]);
  await db.query(`update affiliates set status = 'paused' where id = $1`, [pia]);
  await db.query(`update affiliates set status = 'active' where id = $1`, [pia]);
  row = await one(`select not_earning_ranges @> '2026-11-04T18:00:00Z'::timestamptz as covers, not_earning_since from affiliates where id = $1`, [pia]);
  assert.ok(row.covers === true && row.not_earning_since === null);
});

await check('AF5 a refund is taken from the rep who was credited, not the rep the order moved to', async () => {
  const ona = await newActive('Ona', 'MOVED');
  await orderA('1221', '2026-11-02', 'MOVED', 40);
  await orderA('1222', '2026-11-02', 'MOVED', 80);
  await settle();
  assert.equal(await ledgerSum('1221') + await ledgerSum('1222'), 1200);
  // The code is re-issued to somebody else, and the orders follow it.
  await as(U.mgrA, A);
  await db.query(`update affiliate_codes set status = 'retired' where code = 'MOVED' and company_entity_id = $1`, [A]);
  const zed = await newActive('Zed', 'MOVED');
  await settle();
  const moved = await all(`select affiliate_id from affiliate_attributions where order_id in ('1221','1222')`);
  assert.ok(moved.every((m) => m.affiliate_id === zed), 'both attributions now name the new rep');
  const by = async (aff, order) => Number((await one(`select coalesce(sum(amount_cents),0) as s from affiliate_commission_ledger
    where affiliate_id = $1 and order_id = $2`, [aff, order])).s);
  assert.equal(await by(zed, '1221') + await by(zed, '1222'), 0, 'moving an order moves no money');
  // The nightly re-read of older orders.
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 80 where order_id = '1222'`);
  await as(null);
  await db.query('select public.affiliate_refresh_credited_orders($1)', [progA]);
  assert.deepEqual([await by(ona, '1222'), await by(zed, '1222')], [0, 0], 'Ona was credited, so Ona gives it back');
  // And the ordinary accrual.
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 40 where order_id = '1221'`);
  await settle();
  assert.deepEqual([await by(ona, '1221'), await by(zed, '1221')], [0, 0]);
  assert.equal((await one(`select count(*)::int as n from affiliate_commission_ledger where affiliate_id = $1`, [zed])).n, 0,
    'the new rep has no entry at all for orders they never earned on');
});

// ── P: pay on links (20261204040000) ──────────────────────────────────────
// An order with NO affiliate code on it, whose Shopify journey carries a
// visit whose utm_campaign names a rep. Its own program, its own store and
// its own orders, so nothing above is disturbed.
await as(U.ownerA, A);
const progL = await seedProgram(U.ownerA, A, 'links', { commission_percent: 10 });
await db.query(`update affiliate_programs set shop_domains = array['c.myshopify.com'] where id = $1`, [progL]);
const affLee = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                           values ($1,$2,'Lee','lee@links.test','active',1,now()) returning id`, [A, progL])).id;
const affMax = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                           values ($1,$2,'Max','max@links.test','active',1,now()) returning id`, [A, progL])).id;
await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,'LEE10','2026-10-01')`, [A, progL, affLee]);
await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,'MAX20','2026-10-01')`, [A, progL, affMax]);
const leeLink = (await one(`insert into affiliate_links(company_entity_id, program_id, affiliate_id, slug, destination_url, utm_source, utm_medium, utm_campaign, starts_on)
                            values ($1,$2,$3,'lee-fall','https://c.myshopify.com/collections/fall','affiliate','affiliate','lee-fall','2026-10-01') returning id`, [A, progL, affLee])).id;

await asSuper();
await db.query(`insert into affiliate_payout_accounts(company_entity_id, affiliate_id, provider, payout_email)
                values ($1,$2,'paypal','max.pay@paypal.test')`, [A, affMax]);
const conn = (await one(`insert into shopify_connections(company_entity_id, shop_domain) values ($1,'c.myshopify.com') returning id`, [A])).id;
// A visit as Shopify records it. The affiliate link SILO hands out carries
// utm_campaign = the rep's code, in whatever case the browser kept.
const visit = (n, at, campaign, utm = {}) => ({
  id: `gid://shopify/CustomerVisit/${n}`, __typename: 'CustomerVisit', occurredAt: at,
  source: 'instagram', sourceType: null, landingPage: 'https://c.myshopify.com/',
  referrerUrl: 'https://l.instagram.com/',
  utmParameters: { source: 'affiliate', medium: 'affiliate', campaign, content: '', term: '', ...utm },
});
const linkOrder = async (id, created, { codes = null, visits = [], subtotal = 50, refunded = 0, currency = 'USD', cancelled = false, email = 'shopper@buyers.test' } = {}) => {
  await db.query(
    `insert into shopify_orders(company_entity_id, shop_domain, order_id, order_number, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at, cancelled_at, customer_email)
     values ($1,'c.myshopify.com',$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [A, id, `#${id}`, currency, subtotal, refunded, codes ? JSON.stringify(codes) : null, created, cancelled ? created : null, email]);
  if (visits.length) {
    await db.query(
      `insert into shopify_attribution_orders(company_entity_id, connection_id, order_id, evidence)
       values ($1,$2,$3,$4)`,
      [A, conn, id, JSON.stringify({ order: { id: `gid://shopify/Order/${id}`, createdAt: created, customerJourneySummary: { ready: true, moments: { nodes: visits } } } })]);
  }
};
const ORD = '2026-11-10T18:00:00Z';
await linkOrder('3001', ORD, { visits: [visit(1, '2026-11-08T12:00:00Z', 'LEE10')] });
await linkOrder('3002', ORD, { codes: ['WELCOME'], visits: [visit(2, '2026-11-09T12:00:00Z', 'lee10')] });
await linkOrder('3003', ORD, { visits: [visit(3, '2026-11-09T12:00:00Z', 'google-brand')] });
await linkOrder('3004', ORD, { codes: ['LEE10'], visits: [visit(4, '2026-11-09T12:00:00Z', 'LEE10')] });
await linkOrder('3005', ORD, { visits: [visit(5, '2026-09-25T12:00:00Z', 'LEE10')] });
await linkOrder('3006', ORD, { visits: [visit(6, '2026-11-05T12:00:00Z', 'LEE10'), visit(7, '2026-11-09T12:00:00Z', 'MAX20')] });
await linkOrder('3007', ORD, { visits: [visit(8, '2026-11-09T12:00:00Z', 'LEE10')], cancelled: true });
await linkOrder('3008', ORD, { visits: [visit(9, '2026-11-09T12:00:00Z', 'LEE-FALL')] });
await linkOrder('3009', ORD, { visits: [visit(10, '2026-11-09T12:00:00Z', 'LEE10')], currency: 'CAD' });
await linkOrder('3010', ORD, { visits: [visit(11, '2026-11-09T12:00:00Z', 'LEE10')], refunded: null });
// PAT10 is a rep of the OTHER program in this company (progA). This program's
// money is not theirs to earn.
await linkOrder('3012', ORD, { visits: [visit(14, '2026-11-09T12:00:00Z', 'PAT10')] });
// Review cycle 1, P1: the campaign text is not proof on its own. A paid Meta
// campaign the marketing team happened to name after a rep's code must not buy
// that rep a commission -- SILO's own link also carries source and medium
// 'affiliate', and this visit carries neither.
await linkOrder('3013', ORD, { visits: [visit(15, '2026-11-09T12:00:00Z', 'LEE10', { source: 'facebook', medium: 'paid' })] });
// The same collision against a trackable link's own configured tuple.
await linkOrder('3014', ORD, { visits: [visit(16, '2026-11-09T12:00:00Z', 'LEE-FALL', { source: 'klaviyo', medium: 'email' })] });
// A journey that records no UTMs at all cannot name anyone either.
await linkOrder('3015', ORD, { visits: [visit(17, '2026-11-09T12:00:00Z', 'LEE10', { source: null, medium: null })] });
// Audit thread, 2026-12-04: the rep buying through their OWN link. Nobody
// typed a code, so nothing in the order stops them paying themselves.
await linkOrder('3016', ORD, { visits: [visit(18, '2026-11-09T12:00:00Z', 'LEE10')], email: 'Lee@Links.test' });
// The same, caught on the payout address rather than the contact one.
await linkOrder('3017', ORD, { visits: [visit(19, '2026-11-09T12:00:00Z', 'MAX20')], email: 'max.pay@paypal.test' });
// An order with no email at all cannot be identified, and is not held on a guess.
await linkOrder('3018', ORD, { visits: [visit(20, '2026-11-09T12:00:00Z', 'LEE10')], email: null });
const linkRows = async () => Object.fromEntries(
  (await all(`select * from affiliate_attributions where company_entity_id = $1 and shop_domain = 'c.myshopify.com'`, [A]))
    .map((r) => [r.order_id, r]));
const resolveL = async () => (await one(`select public.affiliate_resolve_attributions($1,'2026-11-10','2026-11-10') as r`, [progL])).r;

await check('P1 off by default: not one link row until a company turns it on', async () => {
  await as(U.mgrA, A);
  const r = await resolveL();
  assert.equal(r.credit_link_visits, false, 'the run says the setting is off');
  assert.equal(r.link_rows_written, 0);
  const rows = await linkRows();
  assert.ok(!rows['3001'], 'an order with no code earns nothing while the setting is off');
  assert.equal(rows['3004'].basis, 'single_affiliate_code', 'coded orders resolve exactly as before');
  assert.equal(rows['3004'].credit_source, 'code');
});

await check('P2 on: a link visit credits the rep it names, and nothing else', async () => {
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set credit_link_visits = true where id = $1`, [progL]);
  await as(U.mgrA, A);
  const r = await resolveL();
  assert.equal(r.credit_link_visits, true);
  assert.ok(r.link_rows_written >= 1);
  const rows = await linkRows();
  assert.equal(rows['3001'].basis, 'affiliate_link_visit');
  assert.equal(rows['3001'].credit_source, 'link_visit');
  assert.equal(rows['3001'].affiliate_id, affLee, 'the rep is the one the utm_campaign names');
  assert.equal(Number(rows['3001'].commissionable_cents), 5000);
  assert.equal(rows['3001'].matched_utm_campaign, 'lee10', 'the campaign is recorded as proof, case folded');
  assert.equal(rows['3001'].link_visit_id, 'gid://shopify/CustomerVisit/1', 'the visit is the proof a person can open');
  assert.equal(rows['3001'].matched_code, null, 'no code was typed, so none is claimed');
  assert.equal(Number(rows['3001'].codes_on_order), 0);
  assert.equal(rows['3002'].basis, 'affiliate_link_visit', 'a non-affiliate code on the order does not block link credit');
  assert.equal(rows['3002'].affiliate_id, affLee);
  assert.ok(!rows['3003'], 'a visit that names nobody is not credited to anybody');
  assert.ok(!rows['3012'], 'a visit naming another program\'s rep earns nothing here');
  assert.ok(!rows['3013'], 'a paid campaign named after a rep\'s code is not a visit through their link');
  assert.ok(!rows['3014'], 'nor one named after a trackable link but carrying another source');
  assert.ok(!rows['3015'], 'a visit with no utm source or medium names nobody');
  assert.equal(rows['3016'].basis, 'affiliate_own_order', 'a rep buying through their own link is held, not paid');
  assert.equal(rows['3016'].affiliate_id, affLee, 'the rep is still named, so a person can see whose order it is');
  assert.equal(rows['3016'].commissionable_cents, null, 'and nothing is payable on it');
  assert.equal(rows['3017'].basis, 'affiliate_own_order', 'the payout address counts as the rep too');
  assert.equal(rows['3017'].affiliate_id, affMax);
  assert.equal(rows['3018'].basis, 'affiliate_link_visit', 'an order with no email cannot be identified, so it is not held on a guess');
  assert.ok(!rows['3005'], 'a visit older than the link window is not credited');
  assert.equal(rows['3008'].basis, 'affiliate_link_visit', 'a trackable link slug names its rep too');
  assert.equal(rows['3008'].affiliate_link_id, leeLink);
  assert.equal(rows['3009'].basis, 'currency_mismatch', 'a link order in another currency is held, not converted');
  assert.equal(rows['3009'].commissionable_cents, null);
  assert.equal(rows['3010'].basis, 'refunds_not_measured');
  assert.equal(rows['3010'].commissionable_cents, null);
  assert.equal(rows['3007'].basis, 'order_cancelled', 'a cancelled link order is a known zero');
  assert.equal(Number(rows['3007'].commissionable_cents), 0);
  assert.equal(rows['3007'].affiliate_id, affLee);
});

await check('P2b the pass reads only journeys that can earn, by an index built for it', async () => {
  // The regression this guards: 20261204040000 drove the pass from ORDERS and
  // blew the 30s statement timeout on production's 45-day window, taking that
  // program's CODE commissions down with it.
  const idx = await one(`select pg_get_expr(i.indpred, i.indrelid) as pred
                           from pg_index i
                          where i.indexrelid = 'public.shopify_attribution_orders_affiliate_touch_idx'::regclass`);
  assert.ok(idx && idx.pred, 'the index is partial; a full one would defeat the point');
  const src = (await one(`select pg_get_functiondef('public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure) as d`)).d;
  for (const path of ['moments', 'lastVisit', 'firstVisit']) {
    assert.ok(idx.pred.includes(path), `the index covers ${path}`);
    assert.ok(src.includes(path), `the resolver filters on ${path}`);
  }
  // The two predicates must stay word for word identical or the planner stops
  // using the index and the pass quietly goes back to reading every order.
  const norm = (t) => t.replace(/\s+/g, '').replace(/::jsonb/g, '').replace(/[()]/g, '');
  for (const m of idx.pred.match(/\{"order".*?\}\}\}\}/g) || []) {
    assert.ok(norm(src).includes(norm(m)), 'the resolver carries the same containment test as the index');
  }
  // And it still earns: the orders resolved above came through this path.
  assert.equal((await linkRows())['3001'].basis, 'affiliate_link_visit');
});

await check('P2c a broken link pass never costs the code pass its commissions', async () => {
  await asSuper();
  // Break the link pass from the outside: the evidence column goes away, so
  // every statement in it errors. Code credit must still resolve.
  await db.query(`alter table shopify_attribution_orders rename column evidence to evidence_hidden`);
  await as(U.mgrA, A);
  let r;
  try {
    r = await resolveL();
  } finally {
    await asSuper();
    await db.query(`alter table shopify_attribution_orders rename column evidence_hidden to evidence`);
    await as(U.mgrA, A);
  }
  assert.ok(r.link_error, 'the failure is reported, not swallowed silently');
  assert.equal(r.link_rows_written, 0);
  assert.equal((await linkRows())['3004'].basis, 'single_affiliate_code', 'code credit stands');
  await resolveL();
});

await check('P3 a code outranks a link: one commission per order, and the code is the one', async () => {
  const rows = await linkRows();
  assert.equal(rows['3004'].basis, 'single_affiliate_code', 'the same order carried the code AND the visit');
  assert.equal(rows['3004'].credit_source, 'code');
  assert.equal(rows['3004'].link_visit_id, null, 'no stale link proof is left on a coded row');
  const dupes = await all(`select order_id, count(*) from affiliate_attributions where shop_domain = 'c.myshopify.com' group by 1 having count(*) > 1`);
  assert.equal(dupes.length, 0, 'never two rows for one order');
});

await check('P4 the link pass never turns a refused coded order into a payment', async () => {
  await asSuper();
  // 3004's row, as a REFUSAL: a code was used, outside its dates. The link
  // pass must leave it alone, not pay the visit instead.
  await db.query(`update affiliate_attributions set basis = 'code_outside_window', affiliate_id = null,
                    affiliate_code_id = null, matched_code = null, commissionable_cents = null
                  where company_entity_id = $1 and order_id = '3004'`, [A]);
  await db.query(`update affiliate_codes set status = 'retired' where company_entity_id = $1 and code = 'LEE10'
                    and program_id = $2`, [A, progL]);
  await as(U.mgrA, A);
  await resolveL();
  const r = (await linkRows())['3004'];
  assert.equal(r.basis, 'code_outside_window', 'a refusal stands; a person decides, not the resolver');
  assert.equal(r.affiliate_id, null);
  assert.equal(r.credit_source, 'code');
  await asSuper();
  await db.query(`update affiliate_codes set status = 'active' where company_entity_id = $1 and code = 'LEE10' and program_id = $2`, [A, progL]);
  await db.query(`delete from affiliate_attributions where company_entity_id = $1 and order_id = '3004'`, [A]);
  await as(U.mgrA, A);
  await resolveL();
  assert.equal((await linkRows())['3004'].basis, 'single_affiliate_code');
});

await check('P5 two reps on one order: last touch by default, first or neither on request', async () => {
  assert.equal((await linkRows())['3006'].affiliate_id, affMax, 'the most recent link wins by default');
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set link_credit_tie = 'first_touch' where id = $1`, [progL]);
  await as(U.mgrA, A);
  await resolveL();
  assert.equal((await linkRows())['3006'].affiliate_id, affLee, 'first touch credits the rep who introduced them');
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set link_credit_tie = 'refuse' where id = $1`, [progL]);
  await as(U.mgrA, A);
  await resolveL();
  const r = (await linkRows())['3006'];
  assert.equal(r.basis, 'ambiguous_multiple_affiliate_links');
  assert.equal(r.affiliate_id, null);
  assert.equal(r.commissionable_cents, null, 'nobody is paid, and the order is recorded so it can be explained');
  assert.equal((await linkRows())['3001'].affiliate_id, affLee, 'a single-rep order is untouched by the tie rule');
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set link_credit_tie = 'last_touch' where id = $1`, [progL]);
  await as(U.mgrA, A);
  await resolveL();
});

await check('P6 re-resolving is idempotent, and a refund still corrects a link row', async () => {
  await as(U.mgrA, A);
  const before = Number((await one(`select count(*) as n from affiliate_attributions where shop_domain = 'c.myshopify.com'`)).n);
  await resolveL();
  await resolveL();
  assert.equal(Number((await one(`select count(*) as n from affiliate_attributions where shop_domain = 'c.myshopify.com'`)).n), before);
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 20 where company_entity_id = $1 and order_id = '3001'`, [A]);
  await as(U.mgrA, A);
  await resolveL();
  assert.equal(Number((await linkRows())['3001'].commissionable_cents), 3000, 'the base follows the refund');
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 0 where company_entity_id = $1 and order_id = '3001'`, [A]);
  await as(U.mgrA, A);
  await resolveL();
});

await check('P7 accrual pays a link-credited order with no change of its own', async () => {
  await as(U.mgrA, A);
  await db.query(`select public.affiliate_accrue_commissions($1,'2026-11-10','2026-11-10')`, [progL]);
  const paid = Number((await one(`select coalesce(sum(amount_cents),0) as s from affiliate_commission_ledger
                                  where company_entity_id = $1 and program_id = $2 and order_id = '3001'`, [A, progL])).s);
  assert.equal(paid, 500, '10% of a $50 order the rep\'s link drove');
  const refused = Number((await one(`select coalesce(sum(amount_cents),0) as s from affiliate_commission_ledger
                                     where company_entity_id = $1 and program_id = $2 and order_id = '3003'`, [A, progL])).s);
  assert.equal(refused, 0, 'an order that names nobody pays nobody');
});

await check('P8 turning it back off stops new credit and keeps the credit already given', async () => {
  await asSuper();
  await linkOrder('3011', ORD, { visits: [visit(12, '2026-11-09T13:00:00Z', 'LEE10')] });
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set credit_link_visits = false where id = $1`, [progL]);
  await as(U.mgrA, A);
  await resolveL();
  const rows = await linkRows();
  assert.ok(!rows['3011'], 'nothing new is credited once it is off');
  assert.equal(rows['3001'].basis, 'affiliate_link_visit', 'an order already credited keeps its credit');
  await asSuper();
  await db.query(`update shopify_orders set cancelled_at = $2 where company_entity_id = $1 and order_id = '3001'`, [A, ORD]);
  await as(U.mgrA, A);
  await resolveL();
  assert.equal((await linkRows())['3001'].basis, 'order_cancelled',
    'and a cancellation on it is still taken back, which is why the row is not frozen');
  await asSuper();
  await db.query(`update shopify_orders set cancelled_at = null where company_entity_id = $1 and order_id = '3001'`, [A]);
  await as(U.ownerA, A);
  await db.query(`update affiliate_programs set credit_link_visits = true where id = $1`, [progL]);
  await as(U.mgrA, A);
  await resolveL();
});

await check('P12 the any-age refund sweep takes back a link-credited commission too', async () => {
  // The sweep is what catches a refund after the resolver's window. A link
  // credit left out of it would be the one kind of credited order whose money
  // never comes back.
  await as(U.mgrA, A);
  const ledger = async () => Number((await one(`select coalesce(sum(amount_cents),0) as s from affiliate_commission_ledger
                                                where company_entity_id = $1 and program_id = $2 and order_id = '3001'`, [A, progL])).s);
  assert.equal(await ledger(), 500, 'it was accrued');
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 25 where company_entity_id = $1 and order_id = '3001'`, [A]);
  await db.exec(`set role service_role`);
  await db.query(`select public.affiliate_refresh_credited_orders($1)`, [progL]);
  await asSuper();
  assert.equal(await ledger(), 250, 'half the order came back, so half the commission did');
  assert.equal((await linkRows())['3001'].basis, 'affiliate_link_visit', 'and it is still a link credit');
});

await check('P9 a store the program does not cover is never credited by link', async () => {
  await asSuper();
  await db.query(`insert into shopify_connections(company_entity_id, shop_domain) values ($1,'d.myshopify.com')`, [A]);
  const other = (await one(`select id from shopify_connections where shop_domain = 'd.myshopify.com'`)).id;
  await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, refunded_subtotal, shopify_created_at)
                  values ($1,'d.myshopify.com','4001','USD',90,0,$2)`, [A, ORD]);
  await db.query(`insert into shopify_attribution_orders(company_entity_id, connection_id, order_id, evidence) values ($1,$2,'4001',$3)`,
    [A, other, JSON.stringify({ order: { createdAt: ORD, customerJourneySummary: { ready: true, moments: { nodes: [visit(13, '2026-11-09T12:00:00Z', 'LEE10')] } } } })]);
  await as(U.mgrA, A);
  await resolveL();
  assert.equal(Number((await one(`select count(*) as n from affiliate_attributions where order_id = '4001'`)).n), 0,
    'the program covers c.myshopify.com only');
});

await check('P10 company B cannot read company A\'s link evidence or its link rows', async () => {
  await as(U.ownerB, B);
  assert.equal(Number((await one(`select count(*) as n from shopify_attribution_orders`)).n), 0);
  assert.equal(Number((await one(`select count(*) as n from affiliate_attributions where shop_domain = 'c.myshopify.com'`)).n), 0);
});

await check('P11 nothing about link credit is client-writable', async () => {
  await as(U.mgrA, A);
  await assert.rejects(db.query(`update affiliate_attributions set credit_source = 'link_visit', affiliate_id = $1 where order_id = '3003'`, [affLee]));
  await assert.rejects(db.query(`insert into affiliate_attributions(company_entity_id, program_id, affiliate_id, shop_domain, order_id, order_day, codes_on_order, basis, credit_source, commissionable_cents)
                                 values ($1,$2,$3,'c.myshopify.com','9999','2026-11-10',0,'affiliate_link_visit','link_visit',99999)`, [A, progL, affLee]));
});

// ── Q: a program that is not active (20261210190000) ──────────────────────
//
// The nightly run records orders for every non-draft program, because closing
// a program switches nothing off in the store and a code that leaks after its
// program closes has to be visible. So the refusal to PAY moved into
// accrual itself, and these two are what keep recording from becoming paying.
await check('Q1 a closed program accrues nothing new, and still takes a refund back', async () => {
  await asSuper();
  // An order credited and accrued while the program was running.
  await db.query(`update affiliate_programs set status = 'active' where id = $1`, [progL]);
  await as(U.mgrA, A);
  await resolveL();
  await db.query(`select public.affiliate_accrue_commissions($1,'2026-11-10','2026-11-10')`, [progL]);
  const owed = async () => Number((await one(`select coalesce(sum(amount_cents),0) as s from affiliate_commission_ledger
                                              where company_entity_id = $1 and program_id = $2 and order_id = '3001'`, [A, progL])).s);
  const before = await owed();
  assert.ok(before > 0, 'the rep earned on it while the program was running');

  // The program closes, and a NEW order arrives on its still-live code.
  await asSuper();
  await db.query(`update affiliate_programs set status = 'closed' where id = $1`, [progL]);
  await linkOrder('3020', ORD, { codes: ['LEE10'] });
  await as(U.mgrA, A);
  await resolveL();
  assert.ok((await linkRows())['3020'], 'the order IS recorded -- that is the point of the change');
  const r = (await one(`select public.affiliate_accrue_commissions($1,'2026-11-10','2026-11-10') as r`, [progL])).r;
  assert.equal(Number((await one(`select coalesce(sum(amount_cents),0) as s from affiliate_commission_ledger
                                  where company_entity_id = $1 and program_id = $2 and order_id = '3020'`, [A, progL])).s), 0,
    'and it pays nobody');
  assert.ok(r.skipped_inactive_program >= 1, 'the run says what it refused');

  // ... while a refund on the order that DID earn is still taken back. This
  // is why the caller must not skip accrual on a closed program: the resolver
  // has already written the reduced base onto the attribution, so the any-age
  // re-read sees nothing to disagree with.
  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = subtotal_price where company_entity_id = $1 and order_id = '3001'`, [A]);
  await as(U.mgrA, A);
  await resolveL();
  await db.query(`select public.affiliate_accrue_commissions($1,'2026-11-10','2026-11-10')`, [progL]);
  assert.equal(await owed(), 0, 'the whole order came back, so the whole commission did');

  await asSuper();
  await db.query(`update shopify_orders set refunded_subtotal = 0 where company_entity_id = $1 and order_id = '3001'`, [A]);
  // The attribution goes with the order, or a later accrual would pay a
  // commission on an order that is not there any more -- and the any-age
  // re-read could not correct it, because its join no longer matches.
  await db.query(`delete from affiliate_attributions where company_entity_id = $1 and order_id = '3020'`, [A]);
  await db.query(`delete from shopify_orders where company_entity_id = $1 and order_id = '3020'`, [A]);
  await db.query(`update affiliate_programs set status = 'active' where id = $1`, [progL]);
});

await check('Q3 a program that cannot pay does not keep an order from one that can', async () => {
  // The brand reused a code's text: SUM10 ran on a program that has since
  // closed, and now names a rep on a live one. Before the nightly run
  // recorded closed programs, the closed one never claimed anything; now it
  // can get there first, and the resolver refuses to take over another
  // program's row -- so the live rep would never be credited, and nobody can
  // edit an attribution by hand.
  const progT = await seedProgram(U.ownerA, A, 'takeover', { commission_percent: 10, terms_markdown: 'Be nice.' });
  await asSuper();
  const affTom = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_version_accepted, terms_accepted_at)
                             values ($1,$2,'Tom','tom@takeover.test','active',1,now()) returning id`, [A, progT])).id;
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, ends_on, status)
                  values ($1,$2,$3,'SUM10','2026-09-01','2026-10-01','active')`, [A, progL, affLee]);
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status)
                  values ($1,$2,$3,'SUM10','2026-11-01','active')`, [A, progT, affTom]);
  await db.query(`update affiliate_programs set status = 'closed' where id = $1`, [progL]);
  await linkOrder('3030', ORD, { codes: ['SUM10'] });
  await linkOrder('3031', ORD, { codes: ['SUM10'] });

  // The closed program records both first, as the nightly run now does.
  await as(U.mgrA, A);
  await resolveL();
  const owner = async (id) => await one(`select program_id, affiliate_id, basis from affiliate_attributions
                                          where company_entity_id = $1 and order_id = $2`, [A, id]);
  assert.equal((await owner('3030')).program_id, progL, 'the closed program got there first');
  assert.equal((await owner('3030')).basis, 'code_outside_window', 'and earns nothing on it');

  // One of the two has money on it, which must never change program: accrual
  // reads the ledger by attribution, so a row with an entry stays put.
  await as(U.finA, A);
  await db.query(`insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, attribution_id, kind, amount_cents, currency, source, memo)
                  select $1,$2,$3,id,'manual_adjustment',100,'USD','manual','paid while it was running'
                    from affiliate_attributions where company_entity_id = $1 and order_id = '3031'`, [A, progL, affLee]);

  await as(U.mgrA, A);
  await one(`select public.affiliate_resolve_attributions($1,'2026-11-10','2026-11-10') as r`, [progT]);
  const taken = await owner('3030');
  assert.equal(taken.program_id, progT, 'the live program takes the unpaid row over');
  assert.equal(taken.affiliate_id, affTom, 'and the rep who earned it is credited');
  assert.equal(taken.basis, 'single_affiliate_code');
  assert.equal((await owner('3031')).program_id, progL, 'a row with a ledger entry is left exactly where it is');

  // Two programs that can both pay are unchanged: neither takes the other's.
  await asSuper();
  await db.query(`update affiliate_programs set status = 'active' where id = $1`, [progL]);
  await as(U.mgrA, A);
  await resolveL();
  assert.equal((await owner('3030')).program_id, progT, 'an active program does not lose its row to another active one');
});

await check('Q2 both guards are checked on production', async () => {
  await asSuper();
  const verify = readSharedText('verify');
  for (const name of ['Affiliate closed program reversals', 'Affiliate closed program order takeover']) {
    const start = verify.indexOf(`select\n  '${name}' as check_name`);
    assert.ok(start > 0, `${name}: the check exists in verify_v2_schema.sql plus its fragments`);
    const row = await one(verify.slice(start, verify.indexOf(';', verify.indexOf('end as status', start))));
    assert.equal(row.status, 'ok', `${name}: ${row.status}`);
  }
});

await check('N1 verify_v2_schema.sql reads ok for order codes and Affiliate Studio', async () => {
  await asSuper();
  const verify = await readVerify();
  for (const name of ['Shopify order discount codes', 'Affiliate Studio', 'Affiliate rep photo and outreach message',
    'Affiliate PayPal payouts', 'Affiliate launch claims', 'Affiliate auto-share launches', 'Affiliate product seeding', 'Affiliate add to program', 'Affiliate agreement file', 'Affiliate portal links', 'Affiliate payout refund recheck', 'Affiliate refunds any age', 'Affiliate codes end in Shopify', 'Affiliate portal order state', 'Affiliate finance reads', 'Affiliate program scope', 'Affiliate one person', 'Affiliate outreach closes on joining', 'Affiliate rep import', 'Affiliate link credit', 'Affiliate audit fixes']) {
    const start = verify.indexOf(`select '${name}' as check_name`);
    assert.ok(start > 0, `the ${name} check exists`);
    const end = verify.indexOf(';', verify.indexOf('end as status', start));
    const row = await one(verify.slice(start, end));
    assert.equal(row.status, 'ok', `${name}: ${row.status}`);
  }
});

await asSuper();
console.log(`affiliate-studio-database: ${passed} checks passed${MUT ? ` (mutation ${MUT} -- this should not happen)` : ''}`);
if (MUT) process.exit(0);
