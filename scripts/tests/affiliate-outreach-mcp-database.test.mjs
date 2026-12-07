// scripts/tests/affiliate-outreach-mcp-database.test.mjs
//
// outreach:send (20261110093000) on real PostgreSQL (PGlite): a SILO AI
// connection takes affiliate outreach a person already APPROVED, sends it from
// the person's own mailbox (SILO sends nothing), and records each send.
//
// The four Affiliate Studio migrations run verbatim first, then this one,
// each twice (apply_all_post_merge.sql re-runs them). The developer-platform
// plumbing it builds on (grants, the scope gate, the write ledger) is a
// fixture with the live shapes.
//
// What this proves:
//   S  the scope: offered by consent, refused when not granted, its own paths
//   C  claim: approved email drafts of ONE active program, the grant's company
//      (never the session's), a working signup link whose hash alone is
//      stored, the affiliate record, "Via <app>" on the batch, one write per
//      draft, suppressed recipients skipped, drafts and other companies never
//   R  a retry with the same key returns the same drafts with fresh links,
//      revokes the first links, and spends nothing
//   L  the cap, a paused or revoked connection, and an approver who does not
//      manage affiliates
//   M  mark sent: only a draft this connection claimed, with evidence, as the
//      approver, tagged with the app; repeatable; refused after an opt-out
//   G  no client role can call the tools or their helpers
//
// Mutations (CI runs each and requires the suite to FAIL):
//   OUTREACH_MCP_MUTATION=session-company  the company follows the session
//   OUTREACH_MCP_MUTATION=no-manager-gate  any member's connection may claim
//   OUTREACH_MCP_MUTATION=drafts-too       unapproved drafts are claimed
//   OUTREACH_MCP_MUTATION=no-cap           the daily write cap is not checked
//   OUTREACH_MCP_MUTATION=seed-any-state   a seed request nobody approved is handed to the AI
//   OUTREACH_MCP_MUTATION=seed-other-company another company's seed code can be marked created
//   OUTREACH_MCP_MUTATION=no-claim-once    the same key claims a second batch
//   OUTREACH_MCP_MUTATION=mark-any         any exported draft may be marked
//   OUTREACH_MCP_MUTATION=ignore-pause     a paused connection still writes
//   OUTREACH_MCP_MUTATION=no-path          the claim path is not on the allowlist
//   OUTREACH_MCP_MUTATION=not-offered      consent does not offer the scope
//   OUTREACH_MCP_MUTATION=plain-token      the raw link is stored, not its hash
//   OUTREACH_MCP_MUTATION=authenticated    a signed-in browser may claim
//   OUTREACH_MCP_MUTATION=active-program   a paused program's drafts are claimed
//   OUTREACH_MCP_MUTATION=html-unescaped   the HTML version does not escape the draft
//   OUTREACH_MCP_MUTATION=html-no-button   the HTML button does not carry the signup link
//   OUTREACH_MCP_MUTATION=followup-by-prospect-only  a follow-up to a known email tries a second record
//   OUTREACH_MCP_MUTATION=followup-reopen-joined     an ended affiliate who had joined is reopened
//   OUTREACH_MCP_MUTATION=html-no-text-link          the email has no visible link under the button
//   OUTREACH_MCP_MUTATION=logo-not-passed            the claim does not pass the company logo to the email
//   OUTREACH_MCP_MUTATION=logo-any-folder            a stored logo may point at another company's folder
//   OUTREACH_MCP_MUTATION=logo-upload-any-folder     an owner may upload into another company's logo folder
//   OUTREACH_MCP_MUTATION=logo-upload-any-member     any member may upload the company logo
//   OUTREACH_MCP_MUTATION=feed-any-member            any member may share items with affiliates
//   OUTREACH_MCP_MUTATION=feed-other-program         an item may be filed under another company's program
//   OUTREACH_MCP_MUTATION=feed-signup-link           a signup link (not a portal link) reads the feed
//   OUTREACH_MCP_MUTATION=feed-other-program-items   the feed shows another program's items
//   OUTREACH_MCP_MUTATION=feed-expired-codes         the feed offers a code that has ended
//   OUTREACH_MCP_MUTATION=feed-offsite-path          a shared item may point at another site
//   OUTREACH_MCP_MUTATION=codes-not-offered          consent does not offer codes:create
//   OUTREACH_MCP_MUTATION=codes-no-path              the codes tool is not on the path allowlist
//   OUTREACH_MCP_MUTATION=codes-any-status           any code (not only a pending one) may be marked created
//   OUTREACH_MCP_MUTATION=codes-no-cap               marking codes created ignores the daily write cap
//   OUTREACH_MCP_MUTATION=codes-no-cap-lock          two calls may both take the last free write
//   OUTREACH_MCP_MUTATION=cap-no-trigger             the cap is checked only inside each tool, not at the write
//   OUTREACH_MCP_MUTATION=codes-pending-earns        the portal hands out a code still waiting for Shopify
//   OUTREACH_MCP_MUTATION=codes-pending-no-reserve   a pending code does not reserve its dates
//   OUTREACH_MCP_MUTATION=codes-store-oldest         with several Shopify stores the oldest one is guessed
//   OUTREACH_MCP_MUTATION=feed-store-guessed         the feed picks its own store again instead of the shared rule
//   OUTREACH_MCP_MUTATION=codes-no-scope             the codes tools do not require codes:create
//   OUTREACH_MCP_MUTATION=feed-images-any-folder     a feed image may be written into another company's folder
//   OUTREACH_MCP_MUTATION=feed-images-any-member     any member may write feed images
//   OUTREACH_MCP_MUTATION=signin-no-limit            email sign-in ignores a portal email just sent from Studio
//   OUTREACH_MCP_MUTATION=signin-no-reserve          two sign-ins for one address both get links (no reservation)
//   OUTREACH_MCP_MUTATION=signin-any-status          email sign-in mails an affiliate the brand ended
//   OUTREACH_MCP_MUTATION=signin-invited-portal      an invited rep is mailed a portal link, not their signup link
//   OUTREACH_MCP_MUTATION=signup-needs-active-program  a rep cannot finish signing up once the program closed
//   OUTREACH_MCP_MUTATION=signin-anon                the browser can look up affiliates by email
//   OUTREACH_MCP_MUTATION=sales-ledger-basis         sales read a stale ledger base, not the order's current one
//   OUTREACH_MCP_MUTATION=sales-other-affiliate      sales include another affiliate's orders
//   OUTREACH_MCP_MUTATION=loop-no-service            the nightly run (service role) is refused by the gate
//   OUTREACH_MCP_MUTATION=loop-service-for-all       the gate lets anyone calculate commissions
//   OUTREACH_MCP_MUTATION=loop-requeue               an affiliate who already has a code gets another
//   OUTREACH_MCP_MUTATION=loop-join-fails            a refused code insert stops the join
//   OUTREACH_MCP_MUTATION=loop-claim-twice           a live notice can be claimed (sent) twice
//   OUTREACH_MCP_MUTATION=loop-claim-public          a signed-in browser can claim live notices
//   OUTREACH_MCP_MUTATION=content-no-money           a content bonus is paid without payout approval
//   OUTREACH_MCP_MUTATION=content-twice              a used piece pays its bonus again
//   OUTREACH_MCP_MUTATION=content-any-company        a manager decides another company's content
//   OUTREACH_MCP_MUTATION=content-unfinished         an upload counts before its file arrived
//   OUTREACH_MCP_MUTATION=content-read-any           any signed-in user reads every company's files
//   OUTREACH_MCP_MUTATION=loop-no-stamp              a code going live owes the rep nothing
//   L  the loop (20261110180000): joining queues a code, going live owes one
//      email claimed once, the nightly run may calculate as the service role
//
// Run:  npm ci --prefix scripts/tests/finance-db && node scripts/tests/affiliate-outreach-mcp-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { rebuildIncludeOrder } from '../lib/shared-file-fragments.mjs';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.OUTREACH_MCP_MUTATION || '';
const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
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
  ownerB:  '10000000-0000-0000-0000-000000000005',
};
const CLIENT = '20000000-0000-0000-0000-000000000001';
const G = {
  send:    '30000000-0000-0000-0000-000000000001',  // mgrA, outreach:send
  other:   '30000000-0000-0000-0000-000000000002',  // ownerA, outreach:send (another connection)
  task:    '30000000-0000-0000-0000-000000000003',  // mgrA, work:write only
  member:  '30000000-0000-0000-0000-000000000004',  // memberA, outreach:send, not a manager
  paused:  '30000000-0000-0000-0000-000000000005',
  revoked: '30000000-0000-0000-0000-000000000006',
};

// ── Fixture ───────────────────────────────────────────────────────────────
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create role silo_integration; create role silo_revoked;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role, silo_integration;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as
  $$ select nullif(current_setting('test.role', true), '') $$;
create table auth.oauth_clients(id uuid primary key, client_name text, deleted_at timestamptz);
create function gen_random_uuid() returns uuid language sql as
  $$ select md5(random()::text || clock_timestamp()::text)::uuid $$;
create table entities(id uuid primary key, title text);
create table profiles(id uuid primary key, email text, is_active boolean not null default true,
  role text, department text, active_company_id uuid);
create table entity_memberships(entity_id uuid, user_id uuid, role text);
create function active_company_id() returns uuid language sql stable security definer as
  $$ select active_company_id from public.profiles where id = auth.uid() $$;
create function is_exec_or_owner() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.profiles p
    left join public.entity_memberships em on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid() and p.is_active
      and (case when em.role is not null then em.role = 'owner_admin' else p.role = 'owner' end))
$$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create function refresh_chat_schema_catalog() returns void language sql as $$ select $$;
create table company_settings(company_entity_id uuid primary key, business_timezone text);
create table shopify_connections(id uuid primary key default gen_random_uuid(), company_entity_id uuid, shop_domain text,
  is_active boolean default true, created_at timestamptz default now());
create function is_owner_admin_of_active_company() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.entity_memberships em
    where em.user_id = auth.uid() and em.entity_id = public.active_company_id() and em.role = 'owner_admin') $$;
-- Storage as Supabase has it, for the logo bucket's policies.
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as
  $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
create function silo_company_timezone(p uuid) returns text language sql stable security definer as
  $$ select 'America/Los_Angeles' $$;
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
  unique (shop_domain, order_id));
create table sync_jobs (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  job_type text not null, status text,
  constraint sync_jobs_job_type_check check (job_type = any (array['shopify'::text])));

-- The developer platform as production has it (20261020030000 onward).
create function silo_api_is_integration() returns boolean language sql stable as
  $$ select current_setting('test.integration', true) = 'on' $$;
create function silo_api_claims() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('test.claims', true), '')::jsonb, '{}'::jsonb) $$;
create table silo_api_grants(
  id uuid primary key default gen_random_uuid(),
  client_id text, app_key text, slot integer, user_id uuid, company_entity_id uuid,
  auth_session_id uuid, generation integer default 1,
  scopes text[] not null default '{}', consented_aal text, consented_at timestamptz,
  expires_at timestamptz, revoked_at timestamptz, last_used_at timestamptz,
  updated_at timestamptz, writes_paused_at timestamptz);
create function silo_api_grant() returns setof silo_api_grants language sql stable as $$
  select g.* from public.silo_api_grants g
   where g.id = nullif(current_setting('test.grant_id', true), '')::uuid and g.revoked_at is null $$;
create function silo_api_require_scope(p_scope text) returns void
language plpgsql volatile security definer set search_path = '' as $fn$
begin
  if not public.silo_api_is_integration() then return; end if;
  if not exists (select 1 from public.silo_api_grant()) then raise exception 'integration_revoked'; end if;
  if not exists (select 1 from public.silo_api_grant() g where p_scope = any(g.scopes)) then
    raise exception 'insufficient_scope';
  end if;
end $fn$;
create function silo_api_app_key(p_client_id text) returns text language sql stable as
  $$ select 'app:' || coalesce(p_client_id, '') $$;
create function silo_api_app_connection_limit() returns integer language sql immutable as $$ select 3 $$;
create function silo_api_write_cap() returns integer language sql stable as
  $$ select coalesce(nullif(current_setting('test.cap', true), '')::integer, 50) $$;
create table silo_api_writes (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null,
  grant_id uuid references silo_api_grants(id) on delete set null, user_id uuid,
  via text not null, kind text not null, target_id uuid, idempotency_key text,
  created_at timestamptz not null default now(),
  constraint silo_api_writes_kind_check check (kind in ('task')));
create function silo_api_consent(p_client_id text, p_scopes text[] default array['reports:read'])
returns uuid language plpgsql security definer set search_path = '' as $fn$
begin raise exception 'stub'; end $fn$;

grant all on all tables in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role, silo_integration;
`);

const files = {
  orders: '20261110083000_shopify_order_discount_codes.sql',
  core: '20261110084000_affiliate_studio.sql',
  ledger: '20261110085000_affiliate_studio_ledger.sql',
  portal: '20261110086000_affiliate_portal.sql',
  send: '20261110093000_affiliate_outreach_send_scope.sql',
  html: '20261110110000_affiliate_outreach_html.sql',
  followup: '20261110120000_affiliate_followup_outreach.sql',
  button: '20261110130000_affiliate_outreach_email_button.sql',
  logo: '20261110140000_company_logo.sql',
  feed: '20261110150000_affiliate_portal_feed.sql',
  codes: '20261110160000_affiliate_codes_via_ai.sql',
  signin: '20261110170000_affiliate_portal_signin.sql',
  loop: '20261110180000_affiliate_loop.sql',
  // Product seeding and its codes through the AI (20261113093000/094000).
  seeding: '20261113093000_affiliate_product_seeding.sql',
  seedcodes: '20261113094000_affiliate_seed_codes_via_ai.sql',
  // The store rule put back into the feed (20261116060000). Applied LAST,
  // as in production, because that is the whole point: 20261113093000
  // re-states the feed from the pre-160000 text and carries the guessing
  // body back with it.
  feedstore: '20261116060000_affiliate_portal_feed_store_guard.sql',
  // Which stores a program covers (20261117030000). After the loop: it
  // re-states the loop's resolver.
  stores: '20261117030000_affiliate_program_stores.sql',
  // Review cycle 1 of #1300: refunds after unticking, the paid notice key.
  storesfix: '20261117040000_affiliate_store_refunds_paid_notice.sql',
  // Affiliate content uploads and the content bonus.
  content: '20261117050000_affiliate_content.sql',
  // Same-company twin keys for the content and payout-notice references.
  twins: '20261117090000_affiliate_same_company_twins.sql',
  // Codes named after the creator; the seed-code notice.
  creator: '20261117200000_affiliate_creator_codes.sql',
  // A rep gets in whether or not the program takes applications: sign-in also
  // answers for an invited rep, and accepting terms no longer reads the
  // program's status. Applied after `signin`, which it re-states.
  repsignin: '20261201180000_affiliate_rep_signin_when_intake_closed.sql',
  // One code, every store the program sells through (20261204010000): the
  // per-store records, and the two codes:create functions re-stated to name
  // the stores and to record one store at a time. Applied last, so these are
  // the live bodies.
  codeshops: '20261204010000_affiliate_code_shops.sql',
  // The twin the one above owed, and the records it backfills (20261204050000).
  codeshopstwin: '20261204050000_affiliate_code_shops_same_company.sql',
  // The sweep's cursor, which the verify check beside the table reads for.
  codescursor: '20261204060000_affiliate_codes_stores_checked_at.sql',
  // The real twin function, which this fixture otherwise stubs out: the
  // migration above CALLS it, and what it attaches is the thing under test.
  twinfn: '20261111181000_affiliate_same_company_twins_function.sql',
};
const sql = {};
let CT = null;
for (const [k, f] of Object.entries(files)) {
  sql[k] = await readFile(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8');
}
function mutate(from, to) {
  // The claim tool is re-stated in the html migration (the live version), so
  // a guard is mutated wherever it appears.
  const hit = ['send', 'html', 'followup', 'button', 'logo', 'feed', 'codes', 'signin', 'repsignin'].filter((k) => sql[k].includes(from));
  assert.ok(hit.length, `mutation ${MUT}: pattern not found`);
  for (const k of hit) sql[k] = sql[k].split(from).join(to);
}
const seedMut = (from, to) => { assert.ok(sql.seedcodes.includes(from), `mutation ${MUT}: pattern not found`); sql.seedcodes = sql.seedcodes.split(from).join(to); };
const storeMut = (from, to) => { assert.ok(sql.feedstore.includes(from), `mutation ${MUT}: pattern not found`); sql.feedstore = sql.feedstore.split(from).join(to); };
const loopMut = (from, to) => { assert.ok(sql.loop.includes(from), `mutation ${MUT}: pattern not found`); sql.loop = sql.loop.split(from).join(to); };
const fixMut = (from, to) => { assert.ok(sql.storesfix.includes(from), `mutation ${MUT}: pattern not found`); sql.storesfix = sql.storesfix.split(from).join(to); };
const contentMut = (from, to) => { assert.ok(sql.content.includes(from), `mutation ${MUT}: pattern not found`); sql.content = sql.content.split(from).join(to); };
const creatorMut = (from, to) => { assert.ok(sql.creator.includes(from), `mutation ${MUT}: pattern not found`); sql.creator = sql.creator.split(from).join(to); };
const storesMut = (from, to) => { assert.ok(sql.stores.includes(from), `mutation ${MUT}: pattern not found`); sql.stores = sql.stores.split(from).join(to); };
const twinMut = (from, to) => { assert.ok(sql.codeshopstwin.includes(from), `mutation ${MUT}: pattern not found`); sql.codeshopstwin = sql.codeshopstwin.split(from).join(to); };
switch (MUT) {
  case '': break;
  // The code is named from the display name again, ignoring the handle.
  case 'creator-no-handle':
    creatorMut("coalesce(nullif(btrim(regexp_replace(coalesce(new.handle, ''), '^@', '')), ''), new.display_name)", 'new.display_name'); break;
  // A content bonus is paid without the money gate.
  case 'content-no-money':
    contentMut('        if not public.can_approve_affiliate_commissions() then', '        if false then'); break;
  // A used piece can be used again, paying its bonus twice.
  case 'content-twice':
    contentMut("    if v_c.state in ('uploading', 'used')", "    if v_c.state in ('uploading')"); break;
  // A manager decides another company's content.
  case 'content-any-company':
    contentMut('     where c.id = any(coalesce(p_ids, \'{}\'::uuid[]))\n       and c.company_entity_id = v_company\n', '     where c.id = any(coalesce(p_ids, \'{}\'::uuid[]))\n'); break;
  // An upload counts before its file arrived.
  case 'content-unfinished':
    contentMut("  if not exists (select 1 from storage.objects o where o.bucket_id = 'affiliate-content' and o.name = v_c.storage_path) then", '  if false then'); break;
  // Any signed-in user reads every company's files.
  case 'content-read-any':
    contentMut("    and exists (select 1 from public.affiliate_content_submissions s\n                 where s.storage_path = name\n                   and s.company_entity_id = public.active_company_id())\n", ''); break;
  // Every store's orders count again, whatever the brand picked.
  case 'stores-any':
    storesMut('      and (v_prog.shop_domains is null or lower(o.shop_domain) = any (v_prog.shop_domains))\n', '');
    fixMut('           or lower(o.shop_domain) = any (v_prog.shop_domains)\n', '           or true\n'); break;
  // Unticking a store freezes refunds on orders already credited.
  case 'stores-freeze':
    fixMut('           or exists (select 1 from public.affiliate_attributions pa', '           or false and exists (select 1 from public.affiliate_attributions pa'); break;
  // Links ignore the one store the brand picked.
  case 'stores-link':
    storesMut('        and cardinality(p.shop_domains) = 1),', '        and false),'); break;
  case 'loop-no-service':
    loopMut("  if coalesce(auth.role()::text, '') <> 'service_role'\n     and (", '  if true and ('); break;
  case 'loop-service-for-all':
    loopMut("  if coalesce(auth.role()::text, '') <> 'service_role'\n     and (", '  if false and ('); break;
  case 'loop-requeue':
    loopMut("                and c.status in ('active', 'pending')) then\n    return null;", "                and false) then\n    return null;"); break;
  // A seed code must be listed with its locks, and only once approved.
  case 'seed-any-state':
    seedMut("         and s.state = 'approved'\n", '\n'); break;
  case 'seed-other-company':
    seedMut("   where s.id = p_code_id and s.company_entity_id = v_company\n", "   where s.id = p_code_id\n"); break;
  case 'loop-join-fails':
    loopMut('  exception when others then\n    raise warning', '  exception when division_by_zero then\n    raise warning'); break;
  case 'loop-claim-twice':
    loopMut('       and c.live_noticed_at is null\n', ''); break;
  case 'loop-claim-public':
    loopMut('grant execute on function public.affiliate_claim_code_notices(uuid, integer) to service_role;', 'grant execute on function public.affiliate_claim_code_notices(uuid, integer) to service_role, authenticated;'); break;
  case 'loop-no-stamp':
    loopMut("    new.live_notice_at := now();", '    null;'); break;
  case 'signin-no-limit':
    mutate("                and n.created_at > now() - interval '10 minutes') then", "                and false) then"); break;
  case 'signin-no-reserve':
    mutate("    where t.sent_at <= now() - interval '10 minutes';", "    where true;"); break;
  // An ended affiliate is mailed a link again (20261201180000 widened this to
  // 'invited' and 'pending_terms' on purpose; 'terminated' is the line).
  case 'signin-any-status':
    mutate("       and a.status in ('invited','pending_terms','active','paused')\n     order by a.created_at", "\n     order by a.created_at");
    mutate("                    and a.status in ('invited','pending_terms','active','paused')) then", "                    and true) then"); break;
  // An invited rep is mailed a PORTAL link, which has no terms acceptance
  // behind it, instead of the signup link they never finished.
  // The program's status gates finishing a signup again, so an invited rep is
  // stranded when applications close.
  case 'signup-needs-active-program':
    mutate("  -- The program's status is deliberately NOT a gate here.",
           "  if v_prog.status <> 'active' then raise exception 'program is %', v_prog.status using errcode = '42501'; end if;\n  -- The program's status is deliberately NOT a gate here."); break;
  case 'signin-invited-portal':
    mutate("           (a.status in ('invited','pending_terms') or a.terms_accepted_at is null)", '           false'); break;
  case 'signin-anon':
    mutate("grant execute on function public.affiliate_portal_signin_subjects(text) to service_role;", "grant execute on function public.affiliate_portal_signin_subjects(text) to service_role, anon;"); break;
  case 'sales-ledger-basis':
    mutate("          select sum(at.commissionable_cents)", "          select sum(coalesce((select l3.basis_cents from public.affiliate_commission_ledger l3 where l3.attribution_id = at.id order by l3.created_at limit 1), at.commissionable_cents))"); break;
  case 'sales-other-affiliate':
    mutate("                              and l2.affiliate_id = v_tok.affiliate_id\n", ''); break;
  case 'codes-not-offered':
    mutate("'outreach:send', 'codes:create'];", "'outreach:send'];"); break;
  case 'codes-no-path':
    mutate("    '/rpc/silo_api_codes_to_create',\n", ''); break;
  case 'codes-any-status':
    mutate("  if v_c.status <> 'pending' then", '  if false then'); break;
  case 'codes-no-cap-lock':
    mutate("  perform pg_advisory_xact_lock(hashtextextended('silo_api_writes:' || v_grant.id::text, 0));\n", ''); break;
  case 'cap-no-trigger':
    mutate("create trigger silo_api_writes_cap_guard\n  before insert on public.silo_api_writes\n  for each row execute function public.silo_api_writes_cap_guard();", 'select 1;'); break;
  case 'codes-no-cap':
    mutate('  if v_used >= public.silo_api_write_cap() then', '  if false then'); break;
  case 'codes-pending-earns':
    mutate("         and c.status = 'active'\n         and c.starts_on <= v_today", "         and c.status in ('active', 'pending')\n         and c.starts_on <= v_today"); break;
  case 'codes-pending-no-reserve':
    mutate("      and c.status in ('active', 'pending')\n      and c.id is distinct from new.id", "      and c.status = 'active'\n      and c.id is distinct from new.id"); break;
  case 'codes-store-oldest':
    mutate("(select case when count(*) = 1 then", "(select case when count(*) >= 1 then"); break;
  // The per-store records without their same-company twin -- how they
  // shipped, and what verify_v2_schema reported CRITICAL on.
  case 'shops-no-twin':
    twinMut('select public.attach_affiliate_same_company_twins();', ''); break;
  // A code made before per-store records is left without one, so what store
  // its own discount id belongs to has to be inferred for ever.
  case 'shops-no-backfill':
    twinMut('  execute format($fmt$', '  if false then execute format($fmt$'); break;
  // The backfill guesses when a program ticks SEVERAL stores, instead of
  // leaving a code whose store cannot be known alone.
  case 'shops-backfill-guess':
    twinMut("(coalesce(array_length(p.shop_domains, 1), 0) = 1\n                  and lower(conn.shop_domain) = lower(p.shop_domains[1]))", '(lower(conn.shop_domain) = any (select lower(x) from unnest(p.shop_domains) x))');
    twinMut('       and 1 = (select count(*) from (%s) t)', '       and 1 <= (select count(*) from (%s) t)'); break;
  // The backfill leaves a code made through the brand's own domain without a
  // record, because nothing ticked and the host names no store of theirs.
  // The sweep left with no cursor at all -- the shape that read the newest
  // 300 codes for ever (verify_v2_schema reads BROKEN).
  case 'shops-no-cursor':
    assert.ok(sql.codescursor.includes('add column if not exists stores_checked_at'), `mutation ${MUT}: pattern not found`);
    sql.codescursor = sql.codescursor.split('add column if not exists stores_checked_at timestamptz;').join('add column if not exists stores_looked_at timestamptz;'); break;
  case 'shops-no-sole':
    twinMut(`               or (coalesce(array_length(p.shop_domains, 1), 0) = 0
                  and 1 = (select count(*) from public.shopify_connections c2
                            where c2.company_entity_id = c.company_entity_id
                              and coalesce(c2.is_active, true)))`, ''); break;
  // The feed back on its own store SELECT -- what 20261113070000 and
  // 20261113093000 each did by accident.
  case 'feed-store-guessed':
    storeMut("  v_store := public.affiliate_program_store_url(v_tok.company_entity_id, v_tok.program_id);",
      `  select coalesce(p.store_url,
           (select 'https://' || lower(sc.shop_domain)
              from public.shopify_connections sc
             where sc.company_entity_id = v_tok.company_entity_id and coalesce(sc.is_active, true)
               and sc.shop_domain ~ '^[A-Za-z0-9.-]+$'
             order by sc.created_at limit 1))
    into v_store
    from public.affiliate_programs p
   where p.id = v_tok.program_id and p.company_entity_id = v_tok.company_entity_id;`); break;
  case 'codes-no-scope':
    mutate("  perform public.silo_api_require_scope('codes:create');", ''); break;
  case 'feed-images-any-folder':
    mutate(`    bucket_id = 'affiliate-feed-images'
    and (storage.foldername(name))[1] = public.active_company_id()::text
    and public.can_manage_affiliate_programs());`, `    bucket_id = 'affiliate-feed-images'
    and public.can_manage_affiliate_programs());`); break;
  case 'feed-images-any-member':
    mutate(`    bucket_id = 'affiliate-feed-images'
    and (storage.foldername(name))[1] = public.active_company_id()::text
    and public.can_manage_affiliate_programs());`, `    bucket_id = 'affiliate-feed-images'
    and (storage.foldername(name))[1] = public.active_company_id()::text);`); break;
  case 'feed-any-member':
    mutate(`  with check (
    company_entity_id = public.active_company_id()
    and public.can_manage_affiliate_programs()
    and exists`, `  with check (
    company_entity_id = public.active_company_id()
    and exists`);
    mutate("  using (company_entity_id = public.active_company_id() and public.can_manage_affiliate_programs())\n  with check (\n    company_entity_id = public.active_company_id()\n    and exists",
      "  using (company_entity_id = public.active_company_id())\n  with check (\n    company_entity_id = public.active_company_id()\n    and exists"); break;
  case 'feed-other-program':
    mutate("    and exists (select 1 from public.affiliate_programs p\n                 where p.id = program_id and p.company_entity_id = affiliate_feed_items.company_entity_id));",
      "    and true);"); break;
  case 'feed-signup-link':
    mutate("     and t.purpose = 'portal'\n", ''); break;
  case 'feed-other-program-items':
    mutate("                 and f.program_id = v_tok.program_id\n", ''); break;
  case 'feed-expired-codes':
    mutate("         and (c.ends_on is null or c.ends_on >= v_today)),", '),'); break;
  case 'feed-offsite-path':
    mutate("and product_path ~ '^/[A-Za-z0-9/_.~%-]*$' and product_path !~ '^//'", "and product_path ~ '^/'"); break;
  case 'logo-not-passed':
    mutate("'html', public.affiliate_outreach_html(v_brand, v_d.body, v_link ->> 'url', v_logo),",
      "'html', public.affiliate_outreach_html(v_brand, v_d.body, v_link ->> 'url', null),"); break;
  case 'logo-any-folder':
    mutate("|| company_entity_id::text || '/logo-", "|| '[0-9a-f-]{36}' || '/logo-"); break;
  case 'logo-upload-any-folder':
    mutate(`  with check (
    bucket_id = 'company-logos'
    and (storage.foldername(name))[1] = public.active_company_id()::text
    and public.is_owner_admin_of_active_company());`, `  with check (
    bucket_id = 'company-logos'
    and public.is_owner_admin_of_active_company());`); break;
  case 'logo-upload-any-member':
    mutate(`  with check (
    bucket_id = 'company-logos'
    and (storage.foldername(name))[1] = public.active_company_id()::text
    and public.is_owner_admin_of_active_company());`, `  with check (
    bucket_id = 'company-logos'
    and (storage.foldername(name))[1] = public.active_company_id()::text);`); break;
  case 'session-company':
    mutate('  v_company := v_grant.company_entity_id;\n',
      '  v_company := coalesce(public.active_company_id(), v_grant.company_entity_id);\n'); break;
  case 'no-manager-gate':
    mutate('  if not public.affiliate_can_manage_for(v_grant.user_id, v_grant.company_entity_id) then', '  if false then'); break;
  case 'drafts-too':
    mutate("             else d.state = 'approved'", "             else d.state in ('approved', 'draft')"); break;
  case 'no-cap':
    mutate('    if v_room <= 0 then', '    v_room := 25;\n    if false then'); break;
  case 'no-claim-once':
    mutate(`create unique index if not exists affiliate_outreach_batches_claim_once
  on public.affiliate_outreach_batches (created_by_grant_id, idempotency_key)
  where created_by_grant_id is not null and idempotency_key is not null;`, '');
    mutate(`    on conflict (created_by_grant_id, idempotency_key)
      where created_by_grant_id is not null and idempotency_key is not null
      do nothing
`, '');
    mutate('    v_replay := v_batch is not null;', '    v_replay := false;'); break;
  case 'mark-any':
    mutate(" or v_d.created_by_grant_id is distinct from v_grant.id then", ' then'); break;
  case 'ignore-pause':
    mutate('  if v_grant.writes_paused_at is not null then', '  if false then'); break;
  case 'no-path':
    mutate("    '/rpc/silo_api_claim_outreach',\n", ''); break;
  case 'not-offered':
    mutate("array['reports:read', 'data:read', 'work:write', 'outreach:send']", "array['reports:read', 'data:read', 'work:write']");
    // codes:create re-states the consent (the live version); drop it there too.
    mutate("array['reports:read', 'data:read', 'work:write', 'outreach:send', 'codes:create']", "array['reports:read', 'data:read', 'work:write', 'codes:create']"); break;
  case 'plain-token':
    mutate("    encode(sha256(convert_to(v_raw, 'UTF8')), 'hex'),", '    v_raw,'); break;
  case 'authenticated':
    mutate('grant execute on function public.silo_api_claim_outreach(uuid, integer, text) to silo_integration;',
      'grant execute on function public.silo_api_claim_outreach(uuid, integer, text) to silo_integration, authenticated;'); break;
  case 'active-program':
    mutate("         and pr.status = 'active'\n       order by d.approved_at", '       order by d.approved_at');
    mutate("       and d.program_id = v_program\n", "       and (d.program_id = v_program or true)\n"); break;
  case 'html-unescaped':
    mutate("  v_esc := replace(replace(replace(replace(v_body, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '\"', '&quot;');",
      '  v_esc := v_body;'); break;
  case 'html-no-button':
    mutate("'html', public.affiliate_outreach_html(v_brand, v_d.body, v_link ->> 'url'",
      "'html', public.affiliate_outreach_html(v_brand, v_d.body, ''"); break;
  case 'followup-by-prospect-only':
    mutate("  if v_aff is null then\n    select a.id, a.status, a.terms_accepted_at into v_aff, v_status, v_accepted", "  if false then\n    select a.id, a.status, a.terms_accepted_at into v_aff, v_status, v_accepted"); break;
  case 'followup-reopen-joined':
    mutate("    if v_accepted is not null then\n      raise exception 'ended_affiliate", "    if false then\n      raise exception 'ended_affiliate"); break;
  case 'html-no-text-link':
    mutate("    || '<p style=\"margin:0 0 18px;font-size:12px;line-height:1.5;color:#77828d\">Or open this link: '\n    || '<a href=\"' || v_url || '\" target=\"_blank\" style=\"color:#2f5fd0;word-break:break-all\">' || v_url || '</a></p>'\n", ''); break;
  default: throw new Error(`unknown mutation ${MUT}`);
}
for (const k of ['orders', 'core', 'ledger', 'portal', 'send', 'html', 'followup', 'button', 'logo', 'feed', 'codes', 'signin', 'repsignin']) {
  await db.exec(sql[k]);
  await db.exec(sql[k]);
}

const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

// ── Identities and data ───────────────────────────────────────────────────
await db.exec(`
insert into entities values ('${A}','Brand A'),('${B}','Brand B');
insert into auth.users values ${Object.values(U).map((u) => `('${u}')`).join(',')};
insert into profiles(id,email,role,active_company_id) values
  ('${U.ownerA}','owner@a.test','owner','${A}'), ('${U.mgrA}','mgr@a.test','member','${B}'),
  ('${U.memberA}','member@a.test','member','${A}'), ('${U.ownerB}','owner@b.test','owner','${B}');
insert into entity_memberships values
  ('${A}','${U.ownerA}','owner_admin'), ('${A}','${U.mgrA}','admin'), ('${B}','${U.mgrA}','owner_admin'),
  ('${A}','${U.memberA}','member'), ('${B}','${U.ownerB}','owner_admin');
insert into auth.oauth_clients values ('${CLIENT}', 'Claude', null);
insert into silo_api_grants(id, client_id, app_key, user_id, company_entity_id, scopes, revoked_at, writes_paused_at) values
  ('${G.send}',    '${CLIENT}', 'claude|', '${U.mgrA}',    '${A}', array['data:read','outreach:send'], null, null),
  ('${G.other}',   '${CLIENT}', 'claude|', '${U.ownerA}',  '${A}', array['outreach:send'], null, null),
  ('${G.task}',    '${CLIENT}', 'claude|', '${U.mgrA}',    '${A}', array['data:read','work:write'], null, null),
  ('${G.member}',  '${CLIENT}', 'claude|', '${U.memberA}', '${A}', array['outreach:send'], null, null),
  ('${G.paused}',  '${CLIENT}', 'claude|', '${U.mgrA}',    '${A}', array['outreach:send'], null, now()),
  ('${G.revoked}', '${CLIENT}', 'claude|', '${U.mgrA}',    '${A}', array['outreach:send'], now(), null);
`);
// mgrA manages affiliates in A by grant (not exec there). Their ACTIVE
// company is B, where they are owner -- so a tool that followed the session
// would act on B.
const prog = async (company, slug, status) => (await one(
  `insert into affiliate_programs(company_entity_id,name,slug,status,commission_percent,currency,terms_markdown)
   values ($1,$2,$3,$4,10,'USD','Be nice.') returning id`, [company, `${slug} program`, slug, status])).id;
const progA = await prog(A, 'creators', 'active');
const progPaused = await prog(A, 'resting', 'paused');
const progB = await prog(B, 'creators', 'active');
await db.query('insert into affiliate_program_managers(company_entity_id,user_id) values ($1,$2)', [A, U.mgrA]);

let n = 0;
async function draft(company, program, email, { state = 'approved', handle = null, body } = {}) {
  n += 1;
  const p = (await one(
    `insert into affiliate_prospects(company_entity_id, program_id, display_name, platform, handle, profile_url, contact_email, status)
     values ($1,$2,$3,'youtube',$4,$5,$6,'approved') returning id`,
    [company, program, `Creator ${n}`, handle || `@creator${n}`, `https://youtube.com/@creator${n}`, email])).id;
  const d = (await one(
    `insert into affiliate_outreach_drafts(company_entity_id, program_id, prospect_id, recipient_email, subject, body)
     values ($1,$2,$3,$4,'Join us', $5) returning id`,
    [company, program, p, email, body ?? 'Hi, join here: {signup_link}\nThanks'])).id;
  if (state !== 'draft') {
    await db.query(`update affiliate_outreach_drafts set state = 'approved', approved_by = $1, approved_at = now() - ($2 || ' minutes')::interval where id = $3`,
      [U.ownerA, String(100 - n), d]);
  }
  return { p, d };
}
const d1 = await draft(A, progA, 'One@Creator.test');
const d2 = await draft(A, progA, 'two@creator.test', { body: 'No placeholder here.' });
const dSupp = await draft(A, progA, 'stop@creator.test');
const dDraft = await draft(A, progA, 'notyet@creator.test', { state: 'draft' });
const dPaused = await draft(A, progPaused, 'paused@creator.test');
const dB = await draft(B, progB, 'b@creator.test');
await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized, reason) values ($1,'email','stop@creator.test','opted_out')`, [A]);

/* One tool call as PostgREST makes it: the integration role, the grant's
   person as auth.uid(), the request path. */
async function tool(fn, args, { grant = G.send, uid = U.mgrA, path = `/rpc/${fn}`, role = 'silo_integration' } = {}) {
  await db.exec('reset role');
  await db.exec(`select set_config('test.grant_id', '${grant}', false), set_config('test.integration', 'on', false),
    set_config('test.uid', '${uid}', false), set_config('request.path', '${path}', false);`);
  await db.exec(`set role ${role}`);
  try {
    const r = await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args);
    return r.rows[0].r;
  } finally {
    await db.exec('reset role');
    await db.exec(`select set_config('test.integration', 'off', false), set_config('test.uid', '', false);`);
  }
}
const claim = (args = [null, 10, null], o) => tool('silo_api_claim_outreach', args, o);
const mark = (args, o) => tool('silo_api_mark_outreach_sent', args, o);

// ── S: the scope ──────────────────────────────────────────────────────────
await check('S1 consent offers outreach:send and still refuses a scope it does not know', async () => {
  await db.exec(`select set_config('test.uid', '${U.mgrA}', false),
    set_config('test.claims', '{"aal":"aal2"}', false), set_config('test.integration', 'off', false)`);
  await db.query('update profiles set active_company_id = $1 where id = $2', [A, U.mgrA]);
  const id = (await one(`select public.silo_api_consent('consent-only-client', array['reports:read','outreach:send']) as id`)).id;
  const g = await one('select scopes from silo_api_grants where id = $1', [id]);
  assert.deepEqual([...g.scopes].sort(), ['outreach:send', 'reports:read']);
  await assert.rejects(db.query(`select public.silo_api_consent('consent-only-client', array['outreach:blast'])`), /unknown_scope/);
  await db.query('update profiles set active_company_id = $1 where id = $2', [B, U.mgrA]);
  await db.exec(`select set_config('test.uid', '', false), set_config('test.claims', '', false)`);
});

await check('S2 both tools are on the API path allowlist, and nothing else was added', async () => {
  for (const path of ['/rpc/silo_api_claim_outreach', '/rpc/silo_api_mark_outreach_sent', '/rpc/silo_api_create_task']) {
    await db.exec(`select set_config('request.path', '${path}', false)`);
    assert.equal((await one('select public.silo_api_path_allowed() as v')).v, true, path);
  }
  for (const path of ['/rpc/affiliate_outreach_mint_signup', '/rpc/affiliate_can_manage_for', '/rpc/silo_api_outreach_grant']) {
    await db.exec(`select set_config('request.path', '${path}', false)`);
    assert.equal((await one('select public.silo_api_path_allowed() as v')).v, false, path);
  }
});

await check('S3 a connection without outreach:send is refused, even one that may open tasks', async () => {
  await assert.rejects(claim(undefined, { grant: G.task }), /insufficient_scope/);
  await assert.rejects(mark([d1.d, 'x'], { grant: G.task }), /insufficient_scope/);
});

// ── L: who may use it at all ──────────────────────────────────────────────
await check('L1 a paused, a revoked, and a non-manager connection claim nothing', async () => {
  await assert.rejects(claim(undefined, { grant: G.paused }), /writes_paused/);
  await assert.rejects(claim(undefined, { grant: G.revoked }), /integration_revoked/);
  await assert.rejects(claim(undefined, { grant: G.member, uid: U.memberA }), /not_an_affiliate_manager/);
  const st = await all(`select state from affiliate_outreach_drafts where company_entity_id = $1 and state <> 'approved' and state <> 'draft'`, [A]);
  assert.deepEqual(st, [], 'and nothing moved');
});

// ── C: claim ──────────────────────────────────────────────────────────────
let first;
await check('C1 claims the approved emails of one active program in the GRANT\'s company', async () => {
  first = await claim([null, 10, 'run-1']);
  const ids = first.claimed.map((c) => c.draft_id).sort();
  assert.deepEqual(ids, [d1.d, d2.d].sort(), 'approved, emailable, unsuppressed, this program only');
  assert.equal(first.program_id, progA);
  assert.equal(first.replayed, false);
  assert.equal(first.via, 'Claude');
  assert.ok(!ids.includes(dB.d) && !ids.includes(dDraft.d) && !ids.includes(dPaused.d));
  assert.deepEqual(first.skipped.map((x) => x.draft_id), [dSupp.d],
    'other programs\' and unapproved drafts are never even looked at; only the suppressed one is reported');
  const bState = await one('select state from affiliate_outreach_drafts where id = $1', [dB.d]);
  assert.equal(bState.state, 'approved', 'the session\'s own company (B) is untouched');
});

await check('C2 each message carries a working personal link, and only its hash is stored', async () => {
  const c1 = first.claimed.find((c) => c.draft_id === d1.d);
  const m = /^https:\/\/get-silo\.com\/v2\/affiliates\/join\.html\?t=([0-9a-f]{64})$/.exec(c1.signup_url);
  assert.ok(m, c1.signup_url);
  assert.match(m[1], /^[A-Za-z0-9_-]{32,128}$/, 'inside the portal\'s token pattern');
  assert.equal(c1.to, 'one@creator.test');
  assert.equal(c1.body, `Hi, join here: ${c1.signup_url}\nThanks`, 'the placeholder is filled');
  const c2 = first.claimed.find((c) => c.draft_id === d2.d);
  assert.ok(c2.body.endsWith(`\n\n${c2.signup_url}`), 'a template without the placeholder still carries the link');
  const tok = await one(`select t.token_hash, t.purpose, t.expires_at > now() + interval '13 days' as long_enough
    from affiliate_access_tokens t join affiliate_outreach_drafts d on d.token_id = t.id where d.id = $1`, [d1.d]);
  assert.equal(tok.purpose, 'signup');
  assert.equal(tok.token_hash, sha(m[1]), 'the portal resolves the link by its SHA-256');
  assert.ok(tok.long_enough);
  const raw = await one(`select count(*)::int as n from affiliate_access_tokens where token_hash = $1`, [m[1]]);
  assert.equal(raw.n, 0, 'the raw token is stored nowhere');
});

await check('C2b each message also comes as branded HTML with the link as a button', async () => {
  const c1 = first.claimed.find((c) => c.draft_id === d1.d);
  assert.ok(c1.html.includes('>Brand A</td>'), 'the company name heads the email');
  const btn = `<a href="${c1.signup_url}"`;
  assert.equal(c1.html.split(btn).length - 1, 2, 'a button and a text link, both to this person\'s own link, and no other');
  assert.ok(c1.html.includes('See the program and join &rarr;</a>'));
  assert.ok(/<td bgcolor="#14181d"[^>]*><a href=/.test(c1.html), 'the button is an email-safe table cell, not a bare styled link');
  assert.ok(c1.html.includes(`Or open this link: ${btn}`) && c1.html.includes(`>${c1.signup_url}</a>`),
    'the link is also shown as text, so a client that drops the button still leaves it visible');
  assert.ok(c1.html.includes('Hi, join here: </p>') && c1.html.includes('>Thanks</p>'), 'the approved words, around the button');
  assert.ok(!c1.html.includes('{signup_link}'));
  const c2 = first.claimed.find((c) => c.draft_id === d2.d);
  assert.equal(c2.html.split(`<a href="${c2.signup_url}"`).length - 1, 2, 'a template without the placeholder gets the button at the end');
  assert.ok(/body/.test(first.next_step) && /html/.test(first.next_step), 'next_step says to send both versions');
  const x = await one(`select public.affiliate_outreach_html('A & <B>', $1, 'https://get-silo.com/v2/affiliates/join.html?t=ab') as h`,
    ['Hi <script>alert(1)</script> "x" & y\n\nJoin: {signup_link}']);
  assert.ok(!x.h.includes('<script>') && x.h.includes('&lt;script&gt;alert(1)&lt;/script&gt; &quot;x&quot; &amp; y'),
    'the draft is escaped, so a message can never inject markup');
  assert.ok(x.h.includes('>A &amp; &lt;B&gt;</td>'), 'the company name is escaped too');
});

await check('C3 the rows say which connection, and the invited affiliate exists', async () => {
  const b = await one('select created_by_grant_id, created_by_app, row_count, exported_by, idempotency_key from affiliate_outreach_batches where id = $1', [first.batch_id]);
  assert.deepEqual(b, { created_by_grant_id: G.send, created_by_app: 'Claude', row_count: 2, exported_by: U.mgrA, idempotency_key: 'run-1' });
  const d = await one('select state, batch_id, changed_by from affiliate_outreach_drafts where id = $1', [d1.d]);
  assert.deepEqual(d, { state: 'exported', batch_id: first.batch_id, changed_by: U.mgrA });
  const a = await one(`select a.status, a.contact_email, p.status as prospect_status from affiliates a
    join affiliate_prospects p on p.affiliate_id = a.id where p.id = $1`, [d1.p]);
  assert.deepEqual(a, { status: 'invited', contact_email: 'one@creator.test', prospect_status: 'invited' });
  const w = await all(`select kind, target_id from silo_api_writes where grant_id = $1 order by target_id`, [G.send]);
  assert.deepEqual(w.map((x) => x.kind), ['outreach_claim', 'outreach_claim'], 'one write per message handed over');
});

await check('C4 a suppressed recipient is skipped with its reason and stays approved', async () => {
  const s = first.skipped.find((x) => x.draft_id === dSupp.d);
  assert.ok(s, JSON.stringify(first.skipped));
  assert.equal(s.reason, 'suppressed');
  assert.equal((await one('select state from affiliate_outreach_drafts where id = $1', [dSupp.d])).state, 'approved');
  assert.equal((await one('select count(*)::int as n from affiliates where from_prospect_id = $1', [dSupp.p])).n, 0,
    'and no affiliate record was left behind');
});

await check('C5 a program that is not active is refused by name, and an unknown one too', async () => {
  await assert.rejects(claim([progPaused, 10, null]), /program_not_active/);
  await assert.rejects(claim([progB, 10, null]), /unknown_program/, 'another company\'s program is not visible');
});

// ── R: retry ──────────────────────────────────────────────────────────────
await check('R1 the same key returns the same drafts with fresh links and spends nothing', async () => {
  const before = (await one('select count(*)::int as n from silo_api_writes where grant_id = $1', [G.send])).n;
  const oldTok = (await one('select token_id from affiliate_outreach_drafts where id = $1', [d1.d])).token_id;
  // More approved drafts arrive; a retry must not pick them up.
  await draft(A, progA, 'late@creator.test');
  const again = await claim([null, 10, 'run-1']);
  assert.equal(again.replayed, true);
  assert.equal(again.batch_id, first.batch_id);
  assert.deepEqual(again.claimed.map((c) => c.draft_id).sort(), first.claimed.map((c) => c.draft_id).sort());
  const c1 = again.claimed.find((c) => c.draft_id === d1.d);
  assert.notEqual(c1.signup_url, first.claimed.find((c) => c.draft_id === d1.d).signup_url);
  const old = await one('select revoked_at is not null as revoked from affiliate_access_tokens where id = $1', [oldTok]);
  assert.equal(old.revoked, true, 'the lost link no longer works');
  const after = (await one('select count(*)::int as n from silo_api_writes where grant_id = $1', [G.send])).n;
  assert.equal(after, before);
});

// ── L2: the cap ───────────────────────────────────────────────────────────
await check('L2 the daily cap stops a claim, and a claim never takes more than is left', async () => {
  const used = (await one('select count(*)::int as n from silo_api_writes where grant_id = $1', [G.send])).n;
  await db.exec(`select set_config('test.cap', '${used}', false)`);
  await assert.rejects(claim([null, 10, 'run-2']), /write_cap_reached/);
  await draft(A, progA, 'later@creator.test');
  await db.exec(`select set_config('test.cap', '${used + 1}', false)`);
  const r = await claim([null, 10, 'run-3']);
  assert.equal(r.claimed.length, 1, 'one write left, one email');
  await db.exec(`select set_config('test.cap', '', false)`);
});

// ── M: mark sent ──────────────────────────────────────────────────────────
await check('M1 marking sent needs evidence, and records the approver and the app', async () => {
  await assert.rejects(mark([d1.d, '  ']), /evidence_required/);
  const r = await mark([d1.d, 'gmail:18c2f0a9']);
  assert.deepEqual(r, { draft_id: d1.d, state: 'sent', replayed: false, evidence: 'gmail:18c2f0a9', via: 'Claude' });
  const d = await one('select state, sent_marked_by, sent_evidence, sent_by_grant_id, sent_via_app from affiliate_outreach_drafts where id = $1', [d1.d]);
  assert.deepEqual(d, { state: 'sent', sent_marked_by: U.mgrA, sent_evidence: 'gmail:18c2f0a9', sent_by_grant_id: G.send, sent_via_app: 'Claude' });
  const again = await mark([d1.d, 'gmail:other']);
  assert.equal(again.replayed, true);
  assert.equal(again.evidence, 'gmail:18c2f0a9', 'a repeat returns the first record and changes nothing');
});

await check('M2 only a draft THIS connection claimed can be marked by it', async () => {
  await assert.rejects(mark([d2.d, 'gmail:1'], { grant: G.other, uid: U.ownerA }), /not_claimed_here/,
    'another connection\'s claim');
  // A person exported one by hand.
  const { d } = await draft(A, progA, 'byhand@creator.test');
  const batch = (await one(`insert into affiliate_outreach_batches(company_entity_id, program_id, row_count, exported_at, exported_by)
    values ($1,$2,1,now(),$3) returning id`, [A, progA, U.ownerA])).id;
  await db.query(`update affiliate_outreach_drafts set state = 'exported', batch_id = $1, exported_at = now() where id = $2`, [batch, d]);
  await assert.rejects(mark([d, 'gmail:2']), /not_claimed_here/, 'a spreadsheet export');
  await assert.rejects(mark([dDraft.d, 'gmail:3']), /not_claimed_here/, 'an unapproved draft');
  await assert.rejects(mark([dB.d, 'gmail:4']), /unknown_draft/, 'another company\'s draft');
});

await check('M3 an opt-out that arrived after the claim refuses the record', async () => {
  await db.query(`insert into affiliate_suppressions(company_entity_id, kind, value_normalized, reason) values ($1,'email','two@creator.test','opted_out')`, [A]);
  await assert.rejects(mark([d2.d, 'gmail:5']), /suppression list/);
  assert.equal((await one('select state from affiliate_outreach_drafts where id = $1', [d2.d])).state, 'exported');
});

// ── G: grants ─────────────────────────────────────────────────────────────
await check('F1 a follow-up to an email the program already has reuses that record, and reopens an ended invite', async () => {
  const aff = (await one(`select a.id from affiliates a join affiliate_outreach_drafts d on d.prospect_id = a.from_prospect_id where d.id = $1`, [d1.d])).id;
  // A second prospect row for the same person (another channel), approved.
  const p2 = (await one(`insert into affiliate_prospects(company_entity_id, program_id, display_name, platform, handle, profile_url, contact_email, status)
    values ($1,$2,'Again','instagram','@again',null,'ONE@creator.test','approved') returning id`, [A, progA])).id;
  const mint = (p) => one(`select public.affiliate_outreach_mint_signup($1,$2,$3,'one@creator.test',$4) as r`, [A, progA, p, U.ownerA]);
  const r1 = (await mint(p2)).r;
  assert.equal(r1.affiliate_id, aff, 'the existing record for that email is reused, not duplicated');
  assert.equal((await one(`select count(*)::int as n from affiliates where program_id = $1 and lower(contact_email) = 'one@creator.test'`, [progA])).n, 1);
  await db.query(`update affiliates set status = 'terminated' where id = $1`, [aff]);
  const r2 = (await mint(p2)).r;
  assert.equal(r2.affiliate_id, aff);
  assert.equal((await one('select status from affiliates where id = $1', [aff])).status, 'invited', 'an ended invite is reopened');
  await db.query(`update affiliates set status = 'active', terms_accepted_at = now(), terms_version_accepted = 1 where id = $1`, [aff]);
  await assert.rejects(mint(p2), /already_affiliate/, 'an active affiliate gets no signup link');
  await db.query(`update affiliates set status = 'terminated' where id = $1`, [aff]);
  await assert.rejects(mint(p2), /ended_affiliate/, 'someone who joined and was ended is not reopened');
});

await check('B1 the company logo, when its owner set one, replaces the initial badge in the email', async () => {
  const host = 'https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/company-logos';
  const good = `${host}/${A}/logo-1762758000000.png`;
  await db.query(`insert into company_settings(company_entity_id, business_timezone) values ($1,'America/Los_Angeles'),($2,'America/Los_Angeles') on conflict do nothing`, [A, B]);
  for (const bad of [`${host}/${B}/logo-1762758000000.png`, `https://evil.test/storage/v1/object/public/company-logos/${A}/logo-1762758000000.png`,
    `${host}/${A}/logo-1762758000000.svg`, `http://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/company-logos/${A}/logo-1762758000000.png`]) {
    await assert.rejects(db.query('update company_settings set logo_url = $1 where company_entity_id = $2', [bad, A]),
      /company_settings_logo_url_check/, `refused: ${bad}`);
  }
  await db.query('update company_settings set logo_url = $1 where company_entity_id = $2', [good, A]);
  const dl = await draft(A, progA, 'logo@creator.test');
  const r = await claim([progA, 10, 'logo-key']);
  const c = r.claimed.find((x) => x.draft_id === dl.d);
  assert.ok(c, 'the new draft was claimed');
  assert.ok(c.html.includes(`<img src="${good}" height="36" alt="Brand A"`), 'the logo heads the email, with the name as its alt text');
  assert.ok(!c.html.includes('bgcolor="#14181d" style="background:#14181d;border-radius:8px;color:#ffffff'), 'and the initial badge is gone');
  assert.ok(c.html.includes('>Brand A</td>'), 'the name still shows next to it');
  const x = await one(`select public.affiliate_outreach_html('A', 'Hi', 'https://x.test/j', 'https://evil.test/p.png"onerror="x') as h`);
  assert.ok(!x.h.includes('<img') && !x.h.includes('evil.test'), 'an address that is not a logo in the bucket is never used');
  await db.query('update company_settings set logo_url = null where company_entity_id = $1', [A]);
});

await check('B2 only an owner of the active company uploads its logo, and only into its own folder', async () => {
  const up = async (uid, name) => {
    await db.exec(`select set_config('test.uid', '${uid}', false)`);
    await db.exec('set role authenticated');
    try { await db.query(`insert into storage.objects(bucket_id, name) values ('company-logos', $1)`, [name]); }
    finally { await db.exec('reset role'); await db.exec(`select set_config('test.uid', '', false)`); }
  };
  await up(U.ownerA, `${A}/logo-1762758000001.png`);
  await assert.rejects(up(U.ownerA, `${B}/logo-1762758000002.png`), /row-level security/, 'not into another company\'s folder');
  await assert.rejects(up(U.memberA, `${A}/logo-1762758000003.png`), /row-level security/, 'a member cannot change the logo');
  const b = await one(`select public, allowed_mime_types from storage.buckets where id = 'company-logos'`);
  assert.equal(b.public, true, 'public, so email clients and the join page can show it');
  assert.ok(!b.allowed_mime_types.some((m) => /svg/.test(m)), 'no SVG, which can carry script');
});

await check('P1 only someone who manages affiliates shares items, for a program of their active company, as safe snapshots', async () => {
  const as = async (uid, q, p) => {
    await db.exec(`select set_config('test.uid', '${uid}', false)`);
    await db.exec('set role authenticated');
    try { return await db.query(q, p); } finally { await db.exec('reset role'); await db.exec(`select set_config('test.uid', '', false)`); }
  };
  const ins = (uid, program, extra = {}) => as(uid, `insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, product_path, image_url)
    values ($1,$2,$3,$4,$5,$6,$7) returning id`, [A, program, extra.kind || 'product', extra.src || `p-${Math.random()}`, extra.title || 'Hat', extra.path ?? '/products/hat', extra.img ?? null]);
  const ok = await ins(U.ownerA, progA, { src: 'hat' });
  assert.equal(ok.rows.length, 1, 'an owner shares a product');
  await assert.rejects(ins(U.memberA, progA), /row-level security/, 'a member cannot share');
  await assert.rejects(ins(U.ownerA, progB), /row-level security/, 'not under another company\'s program');
  for (const path of ['//evil.test/x', 'https://evil.test/x', '/products/a b', '/x"onmouseover=y']) {
    await assert.rejects(ins(U.ownerA, progA, { path }), /affiliate_feed_items_path/, `refused path ${path}`);
  }
  await assert.rejects(ins(U.ownerA, progA, { img: 'javascript:alert(1)' }), /affiliate_feed_items_image/);
  await assert.rejects(ins(U.ownerA, progA, { src: 'hat' }), /affiliate_feed_items_once/, 'one share per item');
  await assert.rejects(db.query(`update affiliate_programs set store_url = 'https://shop.test/path' where id = $1`, [progA]), /affiliate_programs_store_url_check/);
});

await check('P2 a portal link reads its own program\'s feed, the store address, and only the codes in effect today', async () => {
  const aff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_accepted_at, terms_version_accepted)
    values ($1,$2,'Feed Pat','feed@creator.test','active', now(), 1) returning id`, [A, progA])).id;
  const tok = async (purpose) => { const h = sha(`feed-${purpose}-${Math.random()}`); await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,$4,$5, now() + interval '1 day')`, [A, progA, aff, purpose, h]); return h; };
  await db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, ends_on) values
    ($1,$2,$3,'FEEDNOW', current_date - 5, null), ($1,$2,$3,'FEEDOLD', current_date - 30, current_date - 10), ($1,$2,$3,'FEEDSOON', current_date + 10, null)`, [A, progA, aff]);
  await db.query(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title, event_on) values
    ($1,$2,'launch','l-past','Past drop', current_date - 2), ($1,$2,'launch','l-next','Next drop', current_date + 3)`, [A, progA]);
  const progA2 = await prog(A, 'second', 'active');
  await db.query(`insert into affiliate_feed_items(company_entity_id, program_id, kind, source_id, title) values ($1,$2,'product','other','Other program hat')`, [A, progA2]);
  await db.query(`insert into shopify_connections(company_entity_id, shop_domain) values ($1,'brand-a.myshopify.com')`, [A]);
  const feed = (h) => one('select public.affiliate_portal_feed($1) as f', [h]).then((r) => r.f);
  const f = await feed(await tok('portal'));
  assert.deepEqual(f.codes, ['FEEDNOW'], 'only the code in effect today');
  assert.equal(f.store_url, 'https://brand-a.myshopify.com', 'the Shopify domain when no store address is set');
  const titles = f.items.map((i) => i.title);
  assert.ok(titles.includes('Next drop') && titles.includes('Hat'), 'shared items of this program');
  assert.ok(!titles.includes('Past drop'), 'a launch that has passed drops out');
  assert.ok(!titles.includes('Other program hat'), 'never another program\'s items');
  assert.ok(!('source_id' in f.items[0]) && !('company_entity_id' in f.items[0]), 'no internal ids');
  await db.query(`update affiliate_programs set store_url = 'https://shop.brand-a.test' where id = $1`, [progA]);
  assert.equal((await feed(await tok('portal'))).store_url, 'https://shop.brand-a.test', 'the store address when set');
  assert.equal(await feed(await tok('signup')), null, 'a signup link reads nothing');
  assert.equal(await feed(sha('unknown')), null);
  await db.query(`update affiliates set status = 'terminated' where id = $1`, [aff]);
  assert.equal(await feed(await tok('portal')), null, 'an ended affiliate reads nothing');
  for (const role of ['anon', 'authenticated', 'silo_integration']) {
    assert.equal((await one(`select has_function_privilege('${role}', 'public.affiliate_portal_feed(text)', 'execute') as v`)).v, false, role);
  }
});

// ── K: affiliate codes the person's own AI creates in Shopify ─────────────
const GK = {
  codes:  '30000000-0000-0000-0000-000000000011',  // mgrA, codes:create
  member: '30000000-0000-0000-0000-000000000012',  // memberA, codes:create, not a manager
  send:   G.send,                                   // mgrA, outreach:send only
};
await db.query(`insert into silo_api_grants(id, client_id, app_key, user_id, company_entity_id, scopes) values
  ($1, $3, 'claude|', $4, $6, array['codes:create']), ($2, $3, 'claude|', $5, $6, array['codes:create'])`,
  [GK.codes, GK.member, CLIENT, U.mgrA, U.memberA, A]);
const kAff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_accepted_at, terms_version_accepted)
  values ($1,$2,'Code Pat','codes@creator.test','active', now(), 1) returning id`, [A, progA])).id;
const kAff2 = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_accepted_at, terms_version_accepted)
  values ($1,$2,'Code Sam','sam@creator.test','active', now(), 1) returning id`, [A, progA])).id;
const bAff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status)
  values ($1,$2,'B Pat','bpat@creator.test','invited') returning id`, [B, progB])).id;
const pendingCode = async (company, program, aff, code, pct = 15) => (await one(
  `insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status, discount_percent)
   values ($1,$2,$3,$4, current_date - 2, 'pending', $5) returning id`, [company, program, aff, code, pct])).id;
const toCreate = (o) => tool('silo_api_codes_to_create', [null], o);
const created = (args, o) => tool('silo_api_mark_code_created', args, o);

await check('K1 consent offers codes:create, and its two paths are on the allowlist', async () => {
  await db.exec(`select set_config('test.uid', '${U.mgrA}', false),
    set_config('test.claims', '{"aal":"aal2"}', false), set_config('test.integration', 'off', false)`);
  await db.query('update profiles set active_company_id = $1 where id = $2', [A, U.mgrA]);
  const id = (await one(`select public.silo_api_consent('codes-consent-client', array['reports:read','codes:create']) as id`)).id;
  assert.deepEqual([...(await one('select scopes from silo_api_grants where id = $1', [id])).scopes].sort(), ['codes:create', 'reports:read']);
  await assert.rejects(db.query(`select public.silo_api_consent('codes-consent-client', array['codes:delete'])`), /unknown_scope/);
  await db.query('update profiles set active_company_id = $1 where id = $2', [B, U.mgrA]);
  await db.exec(`select set_config('test.uid', '', false), set_config('test.claims', '', false)`);
  for (const path of ['/rpc/silo_api_codes_to_create', '/rpc/silo_api_mark_code_created', '/rpc/silo_api_claim_outreach']) {
    await db.exec(`select set_config('request.path', '${path}', false)`);
    assert.equal((await one('select public.silo_api_path_allowed() as v')).v, true, path);
  }
  for (const path of ['/rpc/silo_api_codes_grant', '/rpc/affiliate_program_store_url']) {
    await db.exec(`select set_config('request.path', '${path}', false)`);
    assert.equal((await one('select public.silo_api_path_allowed() as v')).v, false, path);
  }
});

await check('K2 a code waiting for Shopify says what it gives, earns nothing, and is in no portal', async () => {
  await assert.rejects(db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status)
    values ($1,$2,$3,'NOPCT', current_date, 'pending')`, [A, progA, kAff]), /affiliate_codes_pending_has_discount/);
  await assert.rejects(db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status, discount_percent)
    values ($1,$2,$3,'TOOMUCH', current_date, 'pending', 150)`, [A, progA, kAff]), /affiliate_codes_discount_percent/);
  await pendingCode(A, progA, kAff, 'pat15');
  const h = sha(`k2-${Math.random()}`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'portal',$4, now() + interval '1 day')`, [A, progA, kAff, h]);
  const f = (await one('select public.affiliate_portal_feed($1) as f', [h])).f;
  assert.deepEqual(f.codes, [], 'a pending code is never handed out');
});

await check('K3 the AI reads the pending codes of the GRANT\'s company, only with codes:create, only for a manager', async () => {
  await pendingCode(B, progB, bAff, 'BONLY');
  const r = await toCreate({ grant: GK.codes });
  const codes = r.codes.map((c) => c.code);
  assert.deepEqual(codes, ['PAT15'], 'company A only, folded to upper case');
  assert.equal(Number(r.codes[0].percent_off), 15);
  assert.equal(r.codes[0].affiliate, 'Code Pat');
  assert.match(r.how_to_create, /discount CODE/);
  await assert.rejects(toCreate({ grant: GK.send }), /insufficient_scope/, 'outreach:send is not codes:create');
  await assert.rejects(toCreate({ grant: GK.member, uid: U.memberA }), /not_an_affiliate_manager/);
  await db.query('update silo_api_grants set writes_paused_at = now() where id = $1', [GK.codes]);
  await assert.rejects(toCreate({ grant: GK.codes }), /writes_paused/);
  await db.query('update silo_api_grants set writes_paused_at = null where id = $1', [GK.codes]);
});

await check('K4 marking a code created activates it, as the approver, via the app, once, against the cap', async () => {
  const id = (await one(`select id from affiliate_codes where code = 'PAT15'`)).id;
  await assert.rejects(created([id, 'not-an-id'], { grant: GK.codes }), /invalid_discount_id/);
  const before = Number((await one(`select count(*) n from silo_api_writes where grant_id = $1`, [GK.codes])).n);
  const r = await created([id, '1631384698950'], { grant: GK.codes });
  assert.equal(r.status, 'active');
  assert.equal(r.shopify_discount_id, 'gid://shopify/DiscountCodeNode/1631384698950', 'a bare number is stored as the gid');
  const row = await one('select status, shopify_created_via_app, shopify_created_by_grant_id, changed_by from affiliate_codes where id = $1', [id]);
  assert.deepEqual([row.status, row.shopify_created_via_app, row.shopify_created_by_grant_id, row.changed_by], ['active', 'Claude', GK.codes, U.mgrA]);
  assert.equal(Number((await one(`select count(*) n from silo_api_writes where grant_id = $1 and kind = 'code_created'`, [GK.codes])).n), before + 1);
  const again = await created([id, 'gid://shopify/DiscountCodeNode/1631384698950'], { grant: GK.codes });
  assert.equal(again.replayed, true);
  assert.equal(Number((await one(`select count(*) n from silo_api_writes where grant_id = $1`, [GK.codes])).n), before + 1, 'a replay spends nothing');
  const live = (await one(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,'MADEBYHAND', current_date) returning id`, [A, progA, kAff])).id;
  await assert.rejects(created([live, '5'], { grant: GK.codes }), /not_pending/, 'a code a person made in Shopify is not the AI\'s to record');
  const bId = (await one(`select id from affiliate_codes where code = 'BONLY'`)).id;
  await assert.rejects(created([bId, '6'], { grant: GK.codes }), /unknown_code/, 'never another company\'s code');
  const capped = await pendingCode(A, progA, kAff, 'CAPPED');
  await db.exec(`select set_config('test.cap', '${before + 1}', false)`);
  try { await assert.rejects(created([capped, '7'], { grant: GK.codes }), /write_cap_reached/); }
  finally { await db.exec(`select set_config('test.cap', '', false)`); }
});

await check('K5 a pending code reserves its dates: another affiliate cannot take it meanwhile', async () => {
  await pendingCode(A, progA, kAff, 'RESERVED');
  await assert.rejects(db.query(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on) values ($1,$2,$3,'reserved', current_date)`,
    [A, progA, kAff2]), /already assigned to another affiliate/);
});

await check('K6 with several Shopify stores and no store address, links wait for the brand to name its store', async () => {
  await db.query(`update affiliate_programs set store_url = null where id = $1`, [progA]);
  const h = sha(`k6-${Math.random()}`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'portal',$4, now() + interval '1 day')`, [A, progA, kAff, h]);
  assert.equal((await one('select public.affiliate_portal_feed($1) as f', [h])).f.store_url, 'https://brand-a.myshopify.com', 'one store: its domain');
  await db.query(`insert into shopify_connections(company_entity_id, shop_domain) values ($1,'brand-a-retail.myshopify.com')`, [A]);
  assert.equal((await one('select public.affiliate_portal_feed($1) as f', [h])).f.store_url, null, 'two stores: no guess');
  await db.query(`update affiliate_programs set store_url = 'https://shop.brand-a.test' where id = $1`, [progA]);
  assert.equal((await one('select public.affiliate_portal_feed($1) as f', [h])).f.store_url, 'https://shop.brand-a.test');
});

await check('K7 feed images: public, written only by an affiliate manager, only into their own company\'s folder', async () => {
  const up = async (uid, name) => {
    await db.exec(`select set_config('test.uid', '${uid}', false)`);
    await db.exec('set role authenticated');
    try { await db.query(`insert into storage.objects(bucket_id, name) values ('affiliate-feed-images', $1)`, [name]); }
    finally { await db.exec('reset role'); await db.exec(`select set_config('test.uid', '', false)`); }
  };
  await up(U.ownerA, `${A}/${'a'.repeat(64)}.jpg`);
  await assert.rejects(up(U.ownerA, `${B}/${'b'.repeat(64)}.jpg`), /row-level security/, 'not into another company\'s folder');
  await assert.rejects(up(U.memberA, `${A}/${'c'.repeat(64)}.jpg`), /row-level security/, 'a member cannot');
  const b = await one(`select public, allowed_mime_types from storage.buckets where id = 'affiliate-feed-images'`);
  assert.equal(b.public, true, 'public, so an affiliate\'s portal can show it');
  assert.ok(!b.allowed_mime_types.some((m) => /svg/.test(m)), 'no SVG, which can carry script');
});

await check('K9 marking a code created takes the connection\'s write lock before it counts the cap', async () => {
  // PGlite has one session, so the race itself cannot run here; the lock that
  // prevents it is asserted where it must be: before the count.
  const def = (await one("select pg_get_functiondef('public.silo_api_mark_code_created(uuid,text)'::regprocedure) d")).d;
  const lock = def.indexOf("pg_advisory_xact_lock(hashtextextended('silo_api_writes:' || v_grant.id::text, 0))");
  assert.ok(lock > 0, 'the write lock is taken');
  assert.ok(lock < def.indexOf('from public.silo_api_writes w'), 'before the writes are counted');
});

await check('K10 the cap holds at the write itself, whichever tool writes', async () => {
  // A second tool that counted before the first one wrote (the mixed-tool
  // race) arrives here with its insert; the guard recounts under the lock.
  const used = (await one('select count(*)::int as n from silo_api_writes where grant_id = $1', [G.send])).n;
  const ins = () => db.query(`insert into silo_api_writes (company_entity_id, grant_id, user_id, via, kind) values ($1, $2, $3, 'app', 'task') returning id`, [A, G.send, U.mgrA]);
  try {
    await db.exec(`select set_config('test.cap', '${used}', false)`);
    await assert.rejects(ins(), /write_cap_reached/, 'the write past the cap is refused');
    await db.exec(`select set_config('test.cap', '${used + 1}', false)`);
    const r = await ins();
    await db.query('delete from silo_api_writes where id = $1', [r.rows[0].id]);
  } finally { await db.exec(`select set_config('test.cap', '', false)`); }
  const human = await db.query(`insert into silo_api_writes (company_entity_id, grant_id, user_id, via, kind) values ($1, null, $2, 'app', 'task') returning id`, [A, U.mgrA]);
  await db.query('delete from silo_api_writes where id = $1', [human.rows[0].id]);
});

// ── P: portal sign-in by email, and sales on the statement ───────────────
const clearThrottle = () => db.query('delete from affiliate_portal_signin_throttle');
await check('P1 email sign-in finds every affiliate the brand has not ended, by address on file, any case', async () => {
  await db.query(`update affiliates set status = 'paused' where id = $1`, [kAff2]);
  await clearThrottle();
  const r = await all('select affiliate_id, needs_signup from public.affiliate_portal_signin_subjects($1)', ['  CODES@creator.TEST ']);
  assert.deepEqual(r.map((x) => x.affiliate_id), [kAff]);
  assert.equal(r[0].needs_signup, false, 'a signed affiliate gets a portal link');
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['sam@creator.test'])).length, 1, 'paused may still sign in');
  // 20261201180000: an invited rep who never signed is returned too, flagged
  // so the caller mails the SIGNUP link back instead of a portal link. Before
  // this they got nothing at all, whatever the program's intake was.
  const inv = await all('select affiliate_id, needs_signup from public.affiliate_portal_signin_subjects($1)', ['bpat@creator.test']);
  assert.deepEqual(inv.map((x) => x.affiliate_id), [bAff], 'an invited affiliate gets their signup link back');
  assert.equal(inv[0].needs_signup, true);
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['nobody@creator.test'])).length, 0);
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', [''])).length, 0);
  assert.ok(!(await all('select email_hash from affiliate_portal_signin_throttle')).some((x) => /@/.test(x.email_hash)), 'the throttle holds no address');
  // Ended is ended: the one status this never answers for.
  await db.query(`update affiliates set status = 'terminated' where id = $1`, [kAff2]);
  await clearThrottle();
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['sam@creator.test'])).length, 0, 'a terminated affiliate never signs in');
  await db.query(`update affiliates set status = 'active' where id = $1`, [kAff2]);
});

await check('P1b a rep invited to a program that has since closed can still finish signing up', async () => {
  // 20261201180000. Closing applications is about NEW applicants; this person
  // holds an invite the brand itself issued, so the program's status says
  // nothing about them. Before this, accepting raised "the program is closed
  // and is not accepting signups" and the join page refused outright.
  await db.exec('reset role');
  const closed = await prog(A, 'wrapped', 'closed');
  const aff = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status)
    values ($1,$2,'Shut Pat','shut@creator.test','invited') returning id`, [A, closed])).id;
  const h = sha(`signup-closed-${Math.random()}`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'signup',$4, now() + interval '1 day')`, [A, closed, aff, h]);
  const v = (await one('select terms_version from affiliate_programs where id = $1', [closed])).terms_version;
  const r = await one('select public.affiliate_portal_accept_terms($1,$2,$3) as r', [h, 'Shut Pat', v]);
  assert.equal(r.r.status, 'active', 'the signature is taken and the rep is active');
  assert.equal((await one('select status from affiliates where id = $1', [aff])).status, 'active');
  assert.ok((await one('select revoked_at from affiliate_access_tokens where token_hash = $1', [h])).revoked_at, 'and the signup link is spent');
  // The gates that remain: an ended record is still refused on the same link.
  const h2 = sha(`signup-ended-${Math.random()}`);
  const ended = (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status)
    values ($1,$2,'Gone Pat','gone@creator.test','terminated') returning id`, [A, closed])).id;
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'signup',$4, now() + interval '1 day')`, [A, closed, ended, h2]);
  await assert.rejects(one('select public.affiliate_portal_accept_terms($1,$2,$3) as r', [h2, 'Gone Pat', v]), /terminated/, 'an ended affiliation is still refused');
  await assert.rejects(one('select public.affiliate_portal_accept_terms($1,$2,$3) as r', [sha('nope'), 'Nobody', v]), /not valid/, 'and so is a link that is not one');
});

await check('P2 the address is reserved before anything is returned: a second request in 10 minutes gets nothing', async () => {
  // The two-requests-at-once race serializes on the reservation row; PGlite
  // has one session, so the second request is run after the first, before
  // either mail would have been recorded -- the state a concurrent pair sees.
  await clearThrottle();
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['codes@creator.test'])).length, 1, 'first: the affiliate');
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['CODES@creator.test'])).length, 0, 'second, no mail recorded yet: nothing');
  await db.query(`update affiliate_portal_signin_throttle set sent_at = now() - interval '11 minutes'`);
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['codes@creator.test'])).length, 1, 'after 10 minutes: again');
});

await check('P3 a portal email sent from Studio also counts toward the 10 minutes', async () => {
  await clearThrottle();
  const n = (await one(`insert into affiliate_notifications(company_entity_id, program_id, affiliate_id, kind, to_email, subject, status)
    values ($1,$2,$3,'portal_link','Codes@Creator.test','x','sent') returning id`, [A, progA, kAff])).id;
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['codes@creator.test'])).length, 0, 'just mailed: nothing');
  await db.query(`update affiliate_notifications set created_at = now() - interval '11 minutes' where id = $1`, [n]);
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['codes@creator.test'])).length, 1, 'after 10 minutes: again');
});

await check('P4 no browser or anonymous role can look affiliates up by email or read the throttle', async () => {
  for (const role of ['anon', 'authenticated', 'silo_integration', 'silo_revoked']) {
    assert.equal((await one(`select has_function_privilege('${role}', 'public.affiliate_portal_signin_subjects(text)', 'execute') as v`)).v, false, role);
    assert.equal((await one(`select has_function_privilege('${role}', 'public.affiliate_portal_statement(text)', 'execute') as v`)).v, false, role);
  }
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await one(`select has_table_privilege('${role}', 'public.affiliate_portal_signin_throttle', 'select') as v`)).v, false, role);
  }
});

await check('P6 statement sales: each credited order at its CURRENT base, only this affiliate\'s; none known is null', async () => {
  const h = sha(`s6-${Math.random()}`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'portal',$4, now() + interval '1 day')`, [A, progA, kAff2, h]);
  const st = async () => (await one('select public.affiliate_portal_statement($1) as s', [h])).s.totals;
  await db.query(`insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, kind, amount_cents, currency, source, memo)
    values ($1,$2,$3,'manual_adjustment', 500, 'USD', 'manual', 'bonus')`, [A, progA, kAff2]);
  assert.equal((await st()).sales_cents, null, 'only a manual adjustment: sales unknown');
  const attr = async (aff, order, basis = 'single_affiliate_code') => (await one(`insert into affiliate_attributions(company_entity_id, program_id, affiliate_id, shop_domain, order_id, order_day, codes_on_order, basis, commissionable_cents)
    values ($1,$2,$3,'brand-a.myshopify.com',$4, current_date, 1, $5, 10000) returning id`, [A, progA, aff, order, basis])).id;
  const led = (aff, a, amt, order) => db.query(`insert into affiliate_commission_ledger(company_entity_id, program_id, affiliate_id, attribution_id, kind, amount_cents, currency, rate_kind, rate_value, basis_cents, order_id, order_day)
    values ($1,$2,$3,$4,'accrual',$5,'USD','fixed_per_order',1000,10000,$6,current_date)`, [A, progA, aff, a, amt, order]);
  const a1 = await attr(kAff2, 'S6-1'); const a2 = await attr(kAff2, 'S6-2');
  await led(kAff2, a1, 1000, 'S6-1'); await led(kAff2, a2, 1000, 'S6-2');
  await attr(kAff2, 'S6-3');                                          // attributed, never credited (no ledger row)
  const other = await attr(kAff, 'S6-4'); await led(kAff, other, 1000, 'S6-4');  // another affiliate's order
  assert.equal(Number((await st()).sales_cents), 20000);
  // A $40 partial refund on a fixed-fee order: commission is unchanged, so the
  // accrual appends NO ledger row -- only the attribution's base moves.
  await db.query('update affiliate_attributions set commissionable_cents = 6000 where id = $1', [a1]);
  const t = await st();
  assert.equal(Number(t.sales_cents), 16000, 'order 1 at its refunded base (6000) + order 2 (10000)');
  assert.equal(Number(t.earned_cents), 500 + 1000 + 1000);
  assert.match(String(t.today), /^\d{4}-\d{2}-\d{2}$/, 'the company\'s own day comes with the statement');
});

await check('P5 the verify check for the sign-in migration reads ok once it is applied', async () => {
  const v = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const i = v.indexOf("select 'Affiliate portal sign-in'");
  const q = v.slice(i, v.indexOf('end as status;', i) + 'end as status'.length);
  assert.equal((await one(q)).status, 'ok');
});

await check('G1 no browser or anonymous role can call the tools or their helpers', async () => {
  const fns = [
    'silo_api_claim_outreach(uuid, integer, text)', 'silo_api_mark_outreach_sent(uuid, text)',
    'affiliate_can_manage_for(uuid, uuid)', 'silo_api_app_name(text, text)', 'silo_api_outreach_grant()',
    'affiliate_outreach_mint_signup(uuid, uuid, uuid, text, uuid)', 'affiliate_outreach_html(text, text, text)',
    'affiliate_outreach_html(text, text, text, text)'];
  const codeFns = ['silo_api_codes_to_create(integer)', 'silo_api_mark_code_created(uuid, text)'];
  for (const f of [...codeFns, 'silo_api_codes_grant()', 'affiliate_program_store_url(uuid, uuid)']) {
    for (const role of ['anon', 'authenticated', 'silo_revoked']) {
      assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as v`)).v, false, `${role} ${f}`);
    }
  }
  for (const f of codeFns) assert.equal((await one(`select has_function_privilege('silo_integration', 'public.${f}', 'execute') as v`)).v, true, f);
  for (const f of ['silo_api_codes_grant()', 'affiliate_program_store_url(uuid, uuid)']) {
    assert.equal((await one(`select has_function_privilege('silo_integration', 'public.${f}', 'execute') as v`)).v, false, f);
  }
  for (const f of fns) {
    for (const role of ['anon', 'authenticated', 'silo_revoked']) {
      assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as v`)).v, false, `${role} ${f}`);
    }
  }
  for (const f of fns.slice(2)) {
    assert.equal((await one(`select has_function_privilege('silo_integration', 'public.${f}', 'execute') as v`)).v, false,
      `helpers trust their arguments, so a connection may not call ${f}`);
  }
  for (const f of fns.slice(0, 2)) {
    assert.equal((await one(`select has_function_privilege('silo_integration', 'public.${f}', 'execute') as v`)).v, true, f);
  }
});

await check('G2 the tools are VOLATILE, or PostgREST runs them read-only', async () => {
  const r = await all(`select proname, provolatile from pg_proc where proname in ('silo_api_claim_outreach','silo_api_mark_outreach_sent','silo_api_codes_to_create','silo_api_mark_code_created') order by 1`);
  assert.deepEqual(r.map((x) => x.provolatile), ['v', 'v', 'v', 'v']);
});

// ── L: the loop (20261110180000), applied onto the data above ────────────
await db.exec(`alter table sync_jobs drop constraint sync_jobs_job_type_check;
  alter table sync_jobs add constraint sync_jobs_job_type_check check (job_type = any (array['shopify'::text, 'klaviyo'::text, 'affiliate_discovery'::text, 'windsor_sync'::text]));`);
await db.exec(sql.loop);
await db.exec(sql.loop);
const loopAff = async (name, status = 'active', program = progA) => (await one(`insert into affiliates(company_entity_id, program_id, display_name, contact_email, status, terms_accepted_at, terms_version_accepted)
  values ($1,$2,$3,$4,$5, now(), 1) returning id`, [A, program, name, `${name.replace(/\W/g, '').toLowerCase()}${Math.random().toString(36).slice(2, 6)}@loop.test`, status])).id;
const codesOf = (aff) => all('select code, status, discount_percent, starts_on::text as starts_on from affiliate_codes where affiliate_id = $1 order by created_at', [aff]);

await check('L1 joining queues one code for the AI: first name + the program\'s % off, numbered when taken; never a second', async () => {
  const pat = await loopAff('Pat Lee');
  const c = await codesOf(pat);
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].code, c[0].status, Number(c[0].discount_percent)], ['PAT10', 'pending', 10]);
  const today = (await one(`select ((now() at time zone 'America/Los_Angeles')::date)::text as d`)).d;
  assert.equal(c[0].starts_on, today, 'starts on the company\'s own day');
  const pat2 = await loopAff('pat o\'brien');
  assert.equal((await codesOf(pat2))[0].code, 'PAT10-2', 'the same first name gets a number, any case');
  const inv = await loopAff('Quinn', 'invited');
  assert.equal((await codesOf(inv)).length, 0, 'an invite has no code yet');
  await db.query(`update affiliates set status = 'active' where id = $1`, [inv]);
  assert.equal((await codesOf(inv))[0].code, 'QUINN10', 'accepting the terms queues it');
  await db.query(`update affiliates set status = 'paused' where id = $1`, [inv]);
  await db.query(`update affiliates set status = 'active' where id = $1`, [inv]);
  assert.equal((await codesOf(inv)).length, 1, 'coming back from a pause queues no second code');
  await db.query('update affiliate_programs set default_discount_percent = null where id = $1', [progA]);
  const off = await loopAff('Robin');
  assert.equal((await codesOf(off)).length, 0, 'blank % off: no automatic code');
  await db.query('update affiliate_programs set default_discount_percent = 15 where id = $1', [progA]);
  const bang = await loopAff('!!');
  assert.equal((await codesOf(bang))[0]?.code, 'PARTNER15', 'a name with no letters still gets a code');
  await db.query('update affiliate_programs set default_discount_percent = 10 where id = $1', [progA]);
});

await check('L2 a code that cannot be queued never stops the join', async () => {
  await db.exec(`create function pg_temp_refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$;
    create trigger zz_refuse before insert on affiliate_codes for each row execute function pg_temp_refuse();`);
  try {
    const a = await loopAff('Sky');
    assert.equal((await one('select status from affiliates where id = $1', [a])).status, 'active');
    assert.equal((await codesOf(a)).length, 0);
  } finally { await db.exec('drop trigger zz_refuse on affiliate_codes; drop function pg_temp_refuse();'); }
});

await check('L3 a code going live owes the rep one email, claimed exactly once, only while code and rep are live', async () => {
  const claim = (code = null) => all('select code_id, code from public.affiliate_claim_code_notices($1)', [code]);
  await claim();                                           // clear anything earlier checks made due
  const a = await loopAff('Tess');
  const [{ id }] = await all('select id from affiliate_codes where affiliate_id = $1', [a]);
  assert.equal((await claim()).length, 0, 'pending: nothing owed yet');
  await db.query(`update affiliate_codes set status = 'active' where id = $1`, [id]);
  assert.ok((await one('select live_notice_at from affiliate_codes where id = $1', [id])).live_notice_at, 'going live stamps it');
  const other = await loopAff('Uma');
  const [{ id: id2 }] = await all('select id from affiliate_codes where affiliate_id = $1', [other]);
  await db.query(`update affiliate_codes set status = 'active' where id = $1`, [id2]);
  assert.deepEqual((await claim(id)).map((x) => x.code), ['TESS10'], 'scoped to the one code');
  assert.equal((await claim(id)).length, 0, 'a second claim sends nothing');
  await db.query(`update affiliates set status = 'paused' where id = $1`, [other]);
  assert.equal((await claim()).length, 0, 'a paused rep is not mailed');
  const direct = await one(`insert into affiliate_codes(company_entity_id, program_id, affiliate_id, code, starts_on, status)
    values ($1,$2,$3,'HANDMADE1', current_date, 'active') returning live_notice_at`, [A, progA, kAff]);
  assert.equal(direct.live_notice_at, null, 'a code a person typed in owes no automatic email');
});

await check('L4 the nightly run calculates as the service role; a person still needs the company and manager gate', async () => {
  const run = async (fn) => db.query(`select public.${fn}($1, current_date - 45, current_date + 1) as r`, [progA]);
  await db.exec(`select set_config('test.role', 'service_role', false), set_config('test.uid', '', false)`);
  try {
    assert.ok((await run('affiliate_resolve_attributions')).rows[0].r, 'service role resolves');
    assert.ok((await run('affiliate_accrue_commissions')).rows[0].r, 'service role accrues');
  } finally { await db.exec(`select set_config('test.role', '', false)`); }
  await db.exec(`select set_config('test.role', 'authenticated', false), set_config('test.uid', '${U.memberA}', false)`);
  try {
    await assert.rejects(run('affiliate_accrue_commissions'), /not permitted/, 'a member is refused');
    await assert.rejects(run('affiliate_resolve_attributions'), /not permitted/, 'a member is refused');
  } finally { await db.exec(`select set_config('test.role', '', false), set_config('test.uid', '', false)`); }
  await assert.rejects(run('affiliate_accrue_commissions'), /not permitted/, 'no role and no person is refused');
  await db.exec(`select set_config('test.role', 'authenticated', false), set_config('test.uid', '${U.ownerA}', false)`);
  try { assert.ok((await run('affiliate_accrue_commissions')).rows[0].r, 'the owner in their own company still runs it'); }
  finally { await db.exec(`select set_config('test.role', '', false), set_config('test.uid', '', false)`); }
});

await check('L5 only the service role can claim notices; the helpers are no one\'s to call', async () => {
  for (const role of ['anon', 'authenticated', 'silo_integration', 'silo_revoked']) {
    for (const f of ['affiliate_claim_code_notices(uuid, integer)', 'affiliate_suggest_code(uuid, text, integer)', 'affiliate_queue_first_code()']) {
      assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as v`)).v, false, `${role} ${f}`);
    }
  }
  assert.equal((await one(`select has_function_privilege('service_role', 'public.affiliate_claim_code_notices(uuid, integer)', 'execute') as v`)).v, true);
  assert.equal((await one(`select provolatile from pg_proc where proname = 'affiliate_claim_code_notices'`)).provolatile, 'v');
});

await check('L6 the nightly run can record itself, and every live sync type is kept (appended, not retyped)', async () => {
  for (const t of ['affiliate_commissions', 'klaviyo', 'affiliate_discovery', 'windsor_sync']) {
    await db.query(`insert into sync_jobs(company_entity_id, job_type, status) values ($1, $2, 'success')`, [A, t]);
  }
  await assert.rejects(db.query(`insert into sync_jobs(company_entity_id, job_type) values ($1, 'nope')`, [A]));
});

await check('L7 the verify check for the loop migration reads ok once it is applied', async () => {
  const v = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const i = v.indexOf("select 'Affiliate loop'");
  assert.ok(i > 0, 'verify_v2_schema has the check');
  const q = v.slice(i, v.indexOf('end as status;', i) + 'end as status'.length);
  assert.equal((await one(q)).status, 'ok');
});


// ── M: product-seeding codes through the AI (20261113093000/094000) ───────
// Stubs for what this suite does not load: the PayPal address column and the
// twins helper the seeding migration calls at its tail.
await db.exec(`
alter table public.affiliate_payout_accounts add column if not exists payout_email text;
create or replace function public.attach_affiliate_same_company_twins() returns void language sql as $$ select $$;
`);
await db.exec(sql.seeding); await db.exec(sql.seeding);
await db.exec(sql.seedcodes); await db.exec(sql.seedcodes);

const seedRow = async (state, code) => (await one(
  `insert into affiliate_seed_claims(company_entity_id, program_id, affiliate_id, product_title, product_path, discount_percent, multiple, refund_days, goal_days, state, code, customer_email, decided_at)
   values ($1,$2,$3,'Snow cap','/products/snow-cap',50,3,14,90,$4,$5,'pat.pay@paypal.test', now()) returning id`, [A, progA, kAff, state, code])).id;

await check('M1 approved seed codes are listed apart, with the one-use, one-product, one-customer instruction', async () => {
  await db.exec('reset role');
  const approved = await seedRow('approved', 'CODEPATSEEDAAAAA');
  await seedRow('requested', null);
  const r = await toCreate({ grant: GK.codes });
  assert.deepEqual(r.seed_codes.map((x) => x.code), ['CODEPATSEEDAAAAA'], 'only what a manager approved');
  const x = r.seed_codes[0];
  assert.equal(x.code_id, approved);
  assert.equal(x.product, 'Snow cap');
  assert.equal(x.product_path, '/products/snow-cap');
  assert.equal(x.customer_email, 'pat.pay@paypal.test');
  assert.equal(x.usage_limit, 1);
  assert.equal(Number(x.percent_off), 50);
  assert.match(r.how_to_create_seed_codes, /ONLY to the one product/);
  assert.match(r.how_to_create_seed_codes, /ONCE/);
  assert.match(r.how_to_create_seed_codes, /customer_email/);
  assert.ok(!r.codes.some((c) => c.code === 'CODEPATSEEDAAAAA'), 'never among the affiliate codes');
});

await check('M2 marking a seed code created makes it ready, once, against the cap; it never becomes an affiliate code', async () => {
  await db.exec('reset role');
  const id = (await one(`select id from affiliate_seed_claims where code = 'CODEPATSEEDAAAAA'`)).id;
  const before = Number((await one(`select count(*) n from silo_api_writes where grant_id = $1`, [GK.codes])).n);
  const r = await created([id, '99'], { grant: GK.codes });
  assert.equal(r.kind, 'seed');
  assert.equal(r.replayed, false);
  await db.exec('reset role');
  const row = await one('select state, shopify_discount_id, code_created_by_grant_id from affiliate_seed_claims where id = $1', [id]);
  assert.deepEqual([row.state, row.shopify_discount_id, row.code_created_by_grant_id], ['code_ready', 'gid://shopify/DiscountCodeNode/99', GK.codes]);
  assert.equal(Number((await one(`select count(*) n from affiliate_codes where code = 'CODEPATSEEDAAAAA'`)).n), 0, 'not an affiliate code');
  const again = await created([id, '99'], { grant: GK.codes });
  assert.equal(again.replayed, true);
  await db.exec('reset role');
  assert.equal(Number((await one(`select count(*) n from silo_api_writes where grant_id = $1`, [GK.codes])).n), before + 1);
  const waiting = await seedRow('requested', null);
  await assert.rejects(created([waiting, '100'], { grant: GK.codes }), /not_pending/, 'a request nobody approved is not the AI\'s to record');
  await db.exec('reset role');
  const bSeed = (await one(`insert into affiliate_seed_claims(company_entity_id, program_id, affiliate_id, product_title, discount_percent, multiple, refund_days, goal_days, state, code, customer_email)
     values ($1,$2,$3,'B cap',50,3,14,90,'approved','BPATSEEDBBBBB','b@x.test') returning id`, [B, progB, bAff])).id;
  await assert.rejects(created([bSeed, '101'], { grant: GK.codes }), /unknown_code/, 'never another company\'s');
  await db.exec('reset role');
  const capped = await seedRow('approved', 'CODEPATSEEDCCCCC');
  await db.exec(`select set_config('test.cap', '${before + 1}', false)`);
  try { await assert.rejects(created([capped, '102'], { grant: GK.codes }), /write_cap_reached/); }
  finally { await db.exec(`select set_config('test.cap', '', false)`); }
});

await check('M3 the affiliate-code path is unchanged by the seed branch', async () => {
  await db.exec('reset role');
  const id = await pendingCode(A, progA, kAff2, 'STILLWORKS');
  const r = await created([id, '200'], { grant: GK.codes });
  assert.equal(r.status, 'active');
  assert.equal(r.kind, undefined);
  await db.exec('reset role');
  assert.equal((await one('select status from affiliate_codes where id = $1', [id])).status, 'active');
});

// ── N: the store rule survives a later re-statement (20261116060000) ─────
// K6 above proved the rule right after 20261110160000 applied it. Production
// then applied 20261113070000 and 20261113093000, each of which re-states
// affiliate_portal_feed from the pre-160000 text -- so the rule was gone
// again and nothing noticed, because no check ran after the later migrations.
// This one does, and it runs AFTER sql.feedstore, which is applied last.
// Stubs for what this suite does not load: 20261113070000 adds the launch
// claims table and the parent_source_id column that 20261113093000's feed body
// reads, and this migration carries that body forward unchanged.
await db.exec(`
alter table public.affiliate_feed_items add column if not exists parent_source_id text;
create table if not exists public.affiliate_launch_claims (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  feed_item_id uuid not null,
  affiliate_id uuid not null
);
`);
await db.exec(sql.feedstore); await db.exec(sql.feedstore);

await check('N1 after every later re-statement the feed still asks the shared rule for its store, and never guesses', async () => {
  await db.exec('reset role');
  // Exactly where the regression showed: several active stores, no address.
  await db.query(`update affiliate_programs set store_url = null where id = $1`, [progA]);
  const h = sha(`n1-${Math.random()}`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'portal',$4, now() + interval '1 day')`, [A, progA, kAff, h]);
  const feed = async () => (await one('select public.affiliate_portal_feed($1) as f', [h])).f;
  assert.equal((await feed()).store_url, null, 'several stores and no address: the brand is asked, not guessed at');
  assert.equal((await feed()).store_url,
    (await one('select public.affiliate_program_store_url($1,$2) as v', [A, progA])).v,
    'the feed answers exactly what the shared rule answers');
  await db.query(`update affiliate_programs set store_url = 'https://shop.brand-a.test' where id = $1`, [progA]);
  assert.equal((await feed()).store_url, 'https://shop.brand-a.test', 'the address the brand set still wins');
  // And the feed is still nobody's to call but the service role, since a
  // create or replace keeps whatever grants were there.
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await one(`select has_function_privilege('${role}', 'public.affiliate_portal_feed(text)', 'execute') as v`)).v, false, role);
  }
});

await check('N2 the production verify check for the store rule names the link rule this migration adds', async () => {
  await db.exec('reset role');
  const v = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const i = v.indexOf("select 'Affiliate codes via AI' as check_name");
  assert.ok(i > 0, 'verify_v2_schema has the check');
  const q = v.slice(i, v.indexOf('end as status;', i) + 'end as status'.length);
  assert.match(q, /affiliate links may guess among several Shopify stores/);
  // The block itself reads ok only once per-store marking is applied, which
  // happens further down this file: it names silo_api_mark_code_created's
  // THREE-argument form, the one that replaced the two (20261204010000).
  assert.match(q, /silo_api_mark_code_created\(uuid,text,text\)/);
});

// ── S: which stores a program covers (20261117030000) ───────────────────
await check('S1 only orders from the stores a program picked are credited; links open on the one picked store', async () => {
  await db.exec('reset role');
  await db.exec(`select set_config('test.role', '', false), set_config('test.uid', '', false)`);
  await db.exec(sql.stores);
  await db.exec(sql.stores);
  await db.exec(sql.storesfix);
  await db.exec(sql.storesfix);
  const aff = await loopAff('Vic');
  const [{ id: code }] = await all('select id from affiliate_codes where affiliate_id = $1', [aff]);
  await db.query(`update affiliate_codes set status = 'active', starts_on = current_date - 10 where id = $1`, [code]);
  const cur = (await one('select currency from affiliate_programs where id = $1', [progA])).currency;
  for (const [shop, oid] of [['retail.myshopify.com', 'S-1'], ['Wholesale.myshopify.com', 'S-2']]) {
    await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
      values ($1,$2,$3,$4,40,0,'["VIC10"]', now() - interval '2 days')`, [A, shop, oid, cur]);
  }
  await db.query(`update affiliate_programs set shop_domains = array['retail.myshopify.com'], store_url = null where id = $1`, [progA]);
  await db.exec(`select set_config('test.role', 'service_role', false)`);
  try { await db.query('select public.affiliate_resolve_attributions($1, current_date - 5, current_date + 1)', [progA]); }
  finally { await db.exec(`select set_config('test.role', '', false)`); }
  const got = (await all(`select order_id from affiliate_attributions where order_id in ('S-1','S-2') order by 1`)).map((r) => r.order_id);
  assert.deepEqual(got, ['S-1'], 'the wholesale order is not credited');
  assert.equal((await one('select public.affiliate_program_store_url($1,$2) as u', [A, progA])).u, 'https://retail.myshopify.com');
  await db.query('update affiliate_programs set shop_domains = null where id = $1', [progA]);
  await db.exec(`select set_config('test.role', 'service_role', false)`);
  try { await db.query('select public.affiliate_resolve_attributions($1, current_date - 5, current_date + 1)', [progA]); }
  finally { await db.exec(`select set_config('test.role', '', false)`); }
  assert.equal((await all(`select order_id from affiliate_attributions where order_id in ('S-1','S-2')`)).length, 2, 'NULL = every store');
  await assert.rejects(db.query(`update affiliate_programs set shop_domains = array['Bad Store'] where id = $1`, [progA]), /shop_domains_shape/);
  await assert.rejects(db.query(`update affiliate_programs set shop_domains = array[]::text[] where id = $1`, [progA]), /shop_domains_shape/);
});

await check('S3 unticking a store stops new credit but never freezes a refund on credit already given', async () => {
  const svc = async (fn) => { await db.exec(`select set_config('test.role', 'service_role', false)`);
    try { return (await one(`select public.${fn}($1, current_date - 5, current_date + 1) as r`, [progA])).r; } finally { await db.exec(`select set_config('test.role', '', false)`); } };
  await svc('affiliate_accrue_commissions');
  const earned = async () => Number((await one(`select coalesce(sum(amount_cents), 0) as n from affiliate_commission_ledger where order_id = 'S-1'`)).n);
  const before = await earned();
  assert.ok(before > 0, 'the retail order earned commission while every store counted');
  await db.query(`update affiliate_programs set shop_domains = array['wholesale.myshopify.com'] where id = $1`, [progA]);
  await db.query(`update shopify_orders set refunded_subtotal = 10 where order_id = 'S-1'`);
  const cur = (await one('select currency from affiliate_programs where id = $1', [progA])).currency;
  await db.query(`insert into shopify_orders(company_entity_id, shop_domain, order_id, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
    values ($1,'retail.myshopify.com','S-3',$2,40,0,'["VIC10"]', now() - interval '1 day')`, [A, cur]);
  await svc('affiliate_resolve_attributions');
  assert.equal(Number((await one(`select commissionable_cents from affiliate_attributions where order_id = 'S-1'`)).commissionable_cents), 3000, 'the partial refund is still read');
  assert.equal((await all(`select 1 from affiliate_attributions where order_id = 'S-3'`)).length, 0, 'a new order from the unticked store is not credited');
  await svc('affiliate_accrue_commissions');
  assert.ok(await earned() < before, 'the refund reduces what was earned');
  await db.query('update affiliate_programs set shop_domains = null where id = $1', [progA]);
});

await check('S2 the production verify check for program stores reads ok', async () => {
  await db.exec('reset role');
  const v = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const i = v.indexOf("select 'Affiliate programs cover only their picked stores' as check_name");
  assert.ok(i > 0, 'verify_v2_schema has the check');
  const q = v.slice(i, v.indexOf('end as status;', i) + 'end as status'.length);
  assert.equal((await one(q)).status, 'ok');
});

// ── C: affiliate content (20261117050000) ───────────────────────────────
await check('CT1 an affiliate shares a link or uploads a file; the brand sees a file only once it landed', async () => {
  await db.exec('reset role');
  await db.exec(`select set_config('test.role', '', false), set_config('test.uid', '', false)`);
  await db.exec(sql.content);
  await db.exec(sql.content);
  await db.exec(sql.twins);
  await db.exec(sql.twins);
  await db.exec(sql.creator);
  await db.exec(sql.creator);
  const twins = (await db.query(`select conname from pg_constraint where conname like '%\\_same\\_co' and conrelid in ('public.affiliate_content_submissions'::regclass, 'public.affiliate_notifications'::regclass)`)).rows.map((r) => r.conname).sort();
  assert.ok(['affiliate_content_submissions_affiliate_id_same_co', 'affiliate_content_submissions_bonus_ledger_id_same_co', 'affiliate_content_submissions_program_id_same_co', 'affiliate_notifications_payout_id_same_co'].every((n) => twins.includes(n)), `every reference has a same-company twin (${twins.join(', ')})`);
  const aff = await loopAff('Cam Creates');
  const h = sha(`content-${Math.random()}`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'portal',$4, now() + interval '1 day')`, [A, progA, aff, h]);
  const start = (kind, link, type, bytes, cap = null) => one('select public.affiliate_portal_content_start($1,$2,$3,$4,$5,$6) as r', [h, kind, link, cap, type, bytes]).then((x) => x.r);
  const link = await start('link', 'https://www.instagram.com/p/abc123/', null, null, 'Batting cage reel');
  assert.equal(link.state, 'submitted', 'a link is ready at once');
  await assert.rejects(start('link', 'javascript:alert(1)', null, null), /https/, 'a link must be https');
  await assert.rejects(start('file', null, 'application/pdf', 1000), /photo or a video/, 'only photos and videos');
  await assert.rejects(start('file', null, 'video/mp4', 60 * 1024 * 1024), /50 MB/, 'files up to 50 MB');
  const file = await start('file', null, 'video/mp4', 5_000_000);
  assert.equal(file.state, 'uploading');
  assert.match(file.path, new RegExp(`^${file.id}/content\\.mp4$`), 'the path starts with the row id');
  const finish = () => one('select public.affiliate_portal_content_finish($1,$2) as r', [h, file.id]).then((x) => x.r);
  await assert.rejects(finish(), /did not arrive/, 'no object yet: still uploading');
  const listed = async () => (await one('select public.affiliate_portal_content($1) as r', [h])).r;
  assert.deepEqual((await listed()).items.map((x) => x.state).sort(), ['submitted'], 'an unfinished upload is not listed');
  await db.query(`insert into storage.objects(bucket_id, name) values ('affiliate-content', $1)`, [file.path]);
  assert.equal((await finish()).state, 'submitted');
  assert.equal((await finish()).state, 'submitted', 'a replay answers the same');
  assert.equal((await listed()).items.length, 2);
  // Another affiliate's token cannot finish this one.
  const other = await loopAff('Dee Other');
  const h2 = sha(`content2-${Math.random()}`);
  await db.query(`insert into affiliate_access_tokens(company_entity_id, program_id, affiliate_id, purpose, token_hash, expires_at)
    values ($1,$2,$3,'portal',$4, now() + interval '1 day')`, [A, progA, other, h2]);
  await assert.rejects(db.query('select public.affiliate_portal_content_finish($1,$2)', [h2, file.id]), /no such upload/);
  const b = await one(`select public, file_size_limit from storage.buckets where id = 'affiliate-content'`);
  assert.equal(b.public, false, 'the content bucket is private');
  CT = { aff, link: link.id, file: file.id, path: file.path };
});

await check('CT2 a manager approves or declines; using a piece pays its bonus once, and only with payout approval', async () => {
  const as = async (uid, q, p) => {
    await db.exec(`select set_config('test.uid', '${uid}', false)`);
    await db.exec('set role authenticated');
    try { return await db.query(q, p); } finally { await db.exec('reset role'); await db.exec(`select set_config('test.uid', '', false)`); }
  };
  const decide = async (uid, ids, d) => (await as(uid, 'select public.affiliate_content_decide($1::uuid[], $2) as r', [ids, d])).rows[0].r;
  const ledger = async () => all(`select amount_cents, kind, source, memo from affiliate_commission_ledger where affiliate_id = $1 and memo like 'Content bonus%'`, [CT.aff]);
  // mgrA manages affiliates in A but may not approve money there.
  await db.query('update profiles set active_company_id = $1 where id = $2', [A, U.mgrA]);
  try {
    assert.equal((await decide(U.mgrA, [CT.link], 'approve')).decided, 1, 'a manager approves');
    await assert.rejects(decide(U.memberA, [CT.file], 'decline'), /only an Affiliate Studio manager/, 'a member cannot review');
    // No bonus set: using it pays nothing, so a manager may.
    const r0 = await decide(U.mgrA, [CT.link], 'use');
    assert.equal(r0.decided, 1); assert.equal(Number(r0.bonus_cents), 0);
    assert.equal((await ledger()).length, 0, 'no bonus, no ledger line');
    await db.query('update affiliate_programs set content_bonus_cents = 2500 where id = $1', [progA]);
    await assert.rejects(decide(U.mgrA, [CT.file], 'use'), /payout approval/, 'a bonus needs the money gate');
    assert.equal((await one('select state from affiliate_content_submissions where id = $1', [CT.file])).state, 'submitted', 'the refusal changed nothing');
  } finally { await db.query('update profiles set active_company_id = $1 where id = $2', [B, U.mgrA]); }
  assert.equal((await decide(U.ownerB, [CT.file], 'use')).decided, 0, 'another company cannot touch it');
  const r = await decide(U.ownerA, [CT.file, CT.link], 'use');
  assert.equal(r.decided, 1, 'the file is used'); assert.equal(r.skipped, 1, 'the link was already used');
  assert.equal(Number(r.bonus_cents), 2500);
  assert.deepEqual((await ledger()).map((l) => [Number(l.amount_cents), l.kind, l.source]), [[2500, 'manual_adjustment', 'manual']]);
  const again = await decide(U.ownerA, [CT.file], 'use');
  assert.equal(again.decided, 0, 'a used piece is final');
  assert.equal((await ledger()).length, 1, 'the bonus is paid once');
  const row = await one('select state, bonus_cents, bonus_ledger_id is not null as has_line from affiliate_content_submissions where id = $1', [CT.file]);
  assert.deepEqual([row.state, Number(row.bonus_cents), row.has_line], ['used', 2500, true]);
  await assert.rejects(db.query('update affiliate_programs set content_bonus_cents = 0 where id = $1', [progA]), /content_bonus_shape/);
  await db.query('update affiliate_programs set content_bonus_cents = null where id = $1', [progA]);
});

await check('CT3 files are readable only by the company they belong to; the portal functions are the service role\'s', async () => {
  const read = async (uid) => {
    await db.exec(`select set_config('test.uid', '${uid}', false)`);
    await db.exec('set role authenticated');
    try { return (await db.query(`select name from storage.objects where bucket_id = 'affiliate-content'`)).rows.map((x) => x.name); }
    finally { await db.exec('reset role'); await db.exec(`select set_config('test.uid', '', false)`); }
  };
  assert.deepEqual(await read(U.memberA), [CT.path], 'a member of the company can view it');
  assert.deepEqual(await read(U.ownerB), [], 'another company cannot');
  for (const role of ['anon', 'authenticated']) {
    for (const f of ['affiliate_portal_content_start(text, text, text, text, text, bigint)', 'affiliate_portal_content_finish(text, uuid)', 'affiliate_portal_content(text)']) {
      assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as v`)).v, false, `${role} ${f}`);
    }
    for (const op of ['insert', 'update', 'delete']) {
      assert.equal((await one(`select has_table_privilege('${role}', 'public.affiliate_content_submissions', '${op}') as v`)).v, false, `${role} ${op}`);
    }
  }
  assert.equal((await one(`select has_function_privilege('anon', 'public.affiliate_content_decide(uuid[], text)', 'execute') as v`)).v, false);
});

await check('CT4 the production verify check for affiliate content reads ok', async () => {
  await db.exec('reset role');
  const v = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const i = v.indexOf("select 'Affiliate content uploads and bonuses' as check_name");
  assert.ok(i > 0, 'verify_v2_schema has the check');
  const q = v.slice(i, v.indexOf('end as status;', i) + 'end as status'.length);
  assert.equal((await one(q)).status, 'ok');
});

// ── CR: codes named after the creator (20261117200000) ───────────────────
await check('CR1 a new affiliate\'s code is their handle (else whole name) + percent; a taken one gets a letter', async () => {
  await db.exec('reset role');
  await db.exec(sql.creator);
  const withHandle = (await one(`insert into affiliates(company_entity_id, program_id, display_name, handle, contact_email, status, terms_accepted_at, terms_version_accepted)
    values ($1,$2,'Blake Testings','@blaketestings','bt1@loop.test','active', now(), 1) returning id`, [A, progA])).id;
  assert.equal((await codesOf(withHandle))[0].code, 'BLAKETESTINGS10', 'the handle, without the @');
  const again = (await one(`insert into affiliates(company_entity_id, program_id, display_name, handle, contact_email, status, terms_accepted_at, terms_version_accepted)
    values ($1,$2,'Someone Else','@blake.testings','bt2@loop.test','active', now(), 1) returning id`, [A, progA])).id;
  assert.equal((await codesOf(again))[0].code, 'BLAKETESTINGS10B', 'taken: a letter, no dash');
  const noHandle = await loopAff('Silo Flow Test');
  assert.equal((await codesOf(noHandle))[0].code, 'SILOFLOWTEST10', 'the whole name, not its first word');
  for (const role of ['anon', 'authenticated', 'silo_integration']) {
    assert.equal((await one(`select has_function_privilege('${role}', 'public.affiliate_suggest_code(uuid, text, integer)', 'execute') as v`)).v, false, role);
  }
  await db.query(`insert into affiliate_notifications(company_entity_id, program_id, affiliate_id, kind, to_email, status, provider) values ($1,$2,$3,'seed_code','x@loop.test','sent','resend'),($1,$2,$3,'earnings','x@loop.test','sent','resend')`, [A, progA, noHandle]);
  const v = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const i = v.indexOf("select 'Affiliate creator codes' as check_name");
  assert.ok(i > 0, 'verify_v2_schema has the check');
  assert.equal((await one(v.slice(i, v.indexOf('end as status;', i) + 'end as status'.length))).status, 'ok');
});

console.log(`\n${passed} checks passed${MUT ? ` (mutation ${MUT} did not fail -- the suite is not testing it)` : ''}`);

// ── RS: a rep gets in whether or not applications are open (20261201180000) ─
await check('RS1 an invite email also counts toward the sign-in cooldown', async () => {
  await db.exec('reset role');
  await clearThrottle();
  const n = (await one(`insert into affiliate_notifications(company_entity_id, program_id, affiliate_id, kind, to_email, subject, status)
    values ($1,$2,$3,'signup_invite','BPat@Creator.test','x','sent') returning id`, [B, progB, bAff])).id;
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['bpat@creator.test'])).length, 0, 'just invited: nothing');
  await db.query(`update affiliate_notifications set created_at = now() - interval '11 minutes' where id = $1`, [n]);
  assert.equal((await all('select * from public.affiliate_portal_signin_subjects($1)', ['bpat@creator.test'])).length, 1, 'after 10 minutes: again');
});

// ── CS: one code, every store the program sells through (20261204010000) ──
// A program can tick several Shopify stores, and a discount belongs to ONE
// store -- so a code is a discount in each of them, recorded per store.
await db.exec('reset role');
await db.exec(sql.codeshops);
await db.exec(sql.codeshops);

await check('CS1 the per-store table is company-scoped, RLS on, one row per code per store, and takes its company from the code', async () => {
  assert.equal((await one(`select relrowsecurity from pg_class where oid = 'public.affiliate_code_shops'::regclass`)).relrowsecurity, true);
  const pols = (await all(`select polname from pg_policy where polrelid = 'public.affiliate_code_shops'::regclass order by 1`)).map((r) => r.polname);
  assert.deepEqual(pols, ['affiliate_code_shops_select', 'affiliate_code_shops_write']);
  assert.ok((await all(`select indexname from pg_indexes where schemaname='public' and indexname='affiliate_code_shops_once'`)).length, 'one row per code per store');
  for (const role of ['anon']) {
    for (const priv of ['select', 'insert', 'update', 'delete']) {
      assert.equal((await one(`select has_table_privilege('${role}', 'public.affiliate_code_shops', '${priv}') as v`)).v, false, `${role} ${priv}`);
    }
  }
  // The three-argument form replaces the two: both present would make every
  // existing two-argument call ambiguous.
  assert.equal(Number((await one(`select count(*) n from pg_proc where proname = 'silo_api_mark_code_created'`)).n), 1);
  const three = 'silo_api_mark_code_created(uuid, text, text)';
  for (const role of ['anon', 'authenticated', 'silo_revoked']) {
    assert.equal((await one(`select has_function_privilege('${role}', 'public.${three}', 'execute') as v`)).v, false, role);
  }
  assert.equal((await one(`select has_function_privilege('silo_integration', 'public.${three}', 'execute') as v`)).v, true);
  // Still VOLATILE, and still takes the connection's write lock BEFORE it
  // counts the cap (K9, on the live body).
  assert.equal((await one(`select provolatile from pg_proc where proname = 'silo_api_mark_code_created'`)).provolatile, 'v');
  const def = (await one("select pg_get_functiondef('public.silo_api_mark_code_created(uuid,text,text)'::regprocedure) d")).d;
  assert.ok(def.indexOf("pg_advisory_xact_lock(hashtextextended('silo_api_writes:' || v_grant.id::text, 0))") > 0
    && def.indexOf("pg_advisory_xact_lock(hashtextextended('silo_api_writes:' || v_grant.id::text, 0))") < def.indexOf('from public.silo_api_writes w'),
    'the write lock is taken before the writes are counted');
  const cid = await pendingCode(A, progA, kAff2, 'SAM15');
  // The company is the CODE's, whatever the caller passes: a row filed under
  // another tenant would hand them a discount id.
  await db.query(`insert into affiliate_code_shops(company_entity_id, code_id, shop_domain, shopify_discount_id)
    values ($1,$2,'BRAND-A.myshopify.com','gid://shopify/DiscountCodeNode/900')`, [B, cid]);
  const row = await one('select company_entity_id, shop_domain from affiliate_code_shops where code_id = $1', [cid]);
  assert.equal(row.company_entity_id, A, 'the code\'s company');
  assert.equal(row.shop_domain, 'brand-a.myshopify.com', 'folded');
  await assert.rejects(db.query(`insert into affiliate_code_shops(company_entity_id, code_id, shop_domain, shopify_discount_id)
    values ($1,$2,'brand-a.myshopify.com','gid://shopify/DiscountCodeNode/901')`, [A, cid]), /affiliate_code_shops_once/);
  await assert.rejects(db.query(`insert into affiliate_code_shops(company_entity_id, code_id, shop_domain, shopify_discount_id)
    values ($1,$2,'other.myshopify.com','PriceRule/9')`, [A, cid]), /affiliate_code_shops_discount_id/);
  await db.query('delete from affiliate_code_shops where code_id = $1', [cid]);
  await db.query('delete from affiliate_codes where id = $1', [cid]);
});

await check('CS2 the AI is told every store a code belongs in, and which it is already in', async () => {
  // Company A has two connected stores (K6 added the retail one) and the
  // program ticks both.
  await db.query(`update affiliate_programs set shop_domains = array['brand-a.myshopify.com','brand-a-retail.myshopify.com'] where id = $1`, [progA]);
  const id = await pendingCode(A, progA, kAff, 'TWOSTORE');
  const r = await toCreate({ grant: GK.codes });
  const c = r.codes.find((x) => x.code === 'TWOSTORE');
  assert.deepEqual([...c.stores].sort(), ['brand-a-retail.myshopify.com', 'brand-a.myshopify.com']);
  assert.deepEqual(c.already_in, [], 'nothing made yet');
  assert.match(r.how_to_create, /EVERY store listed in stores/);
  assert.match(r.how_to_create, /ONCE PER STORE/);
  assert.match(r.how_to_create_seed_codes, /ONE store only/, 'a one-use product code stays in one store');
  return id;
});

await check('CS3 a two-store program must say WHICH store, and refuses a store it does not sell through', async () => {
  const id = (await one(`select id from affiliate_codes where code = 'TWOSTORE'`)).id;
  await assert.rejects(created([id, '11'], { grant: GK.codes }), /store_required/, 'no store named, two to mean');
  await assert.rejects(created([id, '11', 'somebody-else.myshopify.com'], { grant: GK.codes }), /unknown_store/);
  assert.equal(Number((await one('select count(*) n from affiliate_code_shops where code_id = $1', [id])).n), 0, 'and nothing recorded');
  assert.equal((await one('select status from affiliate_codes where id = $1', [id])).status, 'pending', 'still waiting');
});

await check('CS4 each store is recorded on its own, the first call makes the code live, and a replay spends nothing', async () => {
  const id = (await one(`select id from affiliate_codes where code = 'TWOSTORE'`)).id;
  const before = Number((await one(`select count(*) n from silo_api_writes where grant_id = $1`, [GK.codes])).n);
  const first = await created([id, '11', 'brand-a.myshopify.com'], { grant: GK.codes });
  assert.equal(first.status, 'active');
  assert.deepEqual(first.still_to_create_in, ['brand-a-retail.myshopify.com'], 'the store still owed it is named');
  assert.match(first.note, /not in brand-a-retail/);
  const code = await one('select status, shopify_discount_id from affiliate_codes where id = $1', [id]);
  assert.deepEqual([code.status, code.shopify_discount_id], ['active', 'gid://shopify/DiscountCodeNode/11']);
  // The second store: recorded against an ALREADY ACTIVE code, which is the
  // whole point of the store parameter.
  const second = await created([id, '12', 'brand-a-retail.myshopify.com'], { grant: GK.codes });
  assert.equal(second.replayed, false);
  assert.deepEqual([...second.created_in].sort(), ['brand-a-retail.myshopify.com', 'brand-a.myshopify.com']);
  assert.deepEqual(second.still_to_create_in, [], 'nothing owed now');
  assert.equal(second.note, null);
  const rows = await all('select shop_domain, shopify_discount_id, shopify_created_via_app from affiliate_code_shops where code_id = $1 order by shop_domain', [id]);
  assert.deepEqual(rows.map((r) => [r.shop_domain, r.shopify_discount_id, r.shopify_created_via_app]), [
    ['brand-a-retail.myshopify.com', 'gid://shopify/DiscountCodeNode/12', 'Claude'],
    ['brand-a.myshopify.com', 'gid://shopify/DiscountCodeNode/11', 'Claude'],
  ]);
  assert.equal((await one('select shopify_discount_id from affiliate_codes where id = $1', [id])).shopify_discount_id,
    'gid://shopify/DiscountCodeNode/11', 'the code keeps the FIRST store\'s id');
  const again = await created([id, '12', 'brand-a-retail.myshopify.com'], { grant: GK.codes });
  assert.equal(again.replayed, true);
  assert.equal(Number((await one(`select count(*) n from silo_api_writes where grant_id = $1`, [GK.codes])).n), before + 2, 'two stores, two writes, and a replay spends nothing');
  // A retired code is nobody\'s to record against, store or no store.
  await db.query(`update affiliate_codes set status = 'retired' where id = $1`, [id]);
  await assert.rejects(created([id, '13', 'brand-a.myshopify.com'], { grant: GK.codes }), /not_pending/);
  await db.query(`update affiliate_codes set status = 'active' where id = $1`, [id]);
  await db.query(`update affiliate_programs set shop_domains = null where id = $1`, [progA]);
});

await check('CS5 one store: the store may still be left out, and the code records that store', async () => {
  await db.query(`update affiliate_programs set shop_domains = array['brand-a.myshopify.com'] where id = $1`, [progA]);
  const id = await pendingCode(A, progA, kAff, 'ONESTORE');
  const r = await created([id, '21'], { grant: GK.codes });
  assert.equal(r.status, 'active');
  assert.equal(r.shop_domain, 'brand-a.myshopify.com', 'the one store it can only have meant');
  assert.deepEqual(r.still_to_create_in, []);
  assert.equal((await one('select shop_domain from affiliate_code_shops where code_id = $1', [id])).shop_domain, 'brand-a.myshopify.com');
  await db.query(`update affiliate_programs set shop_domains = null where id = $1`, [progA]);
});

// The twin the first migration owed, and the records it backfills, applied as
// production applies them: the real function first (this fixture stubs it out
// for the earlier migrations), then the migration that calls it, twice.
await db.exec('reset role');
await db.exec(sql.twinfn.slice(0, sql.twinfn.indexOf('select public.attach_affiliate_same_company_twins();')));
await db.exec(sql.codeshopstwin);
await db.exec(sql.codeshopstwin);

await check('CS7 a per-store record cannot name another company\'s code, and the codes made before records got theirs', async () => {
  await db.exec('reset role');
  const twin = await all(`select conname, pg_get_constraintdef(oid) d from pg_constraint
    where conrelid = 'public.affiliate_code_shops'::regclass and contype = 'f' and array_length(conkey, 1) = 2`);
  assert.equal(twin.length, 1, 'the composite twin is there');
  assert.match(twin[0].d, /\(code_id, company_entity_id\) REFERENCES affiliate_codes\(id, company_entity_id\)/i);
  // Company B's row naming company A's code. The guard corrects the company
  // from the code, so the row lands under A rather than being refused...
  const aCode = await pendingCode(A, progA, kAff, 'TWINTEST');
  await db.query(`insert into affiliate_code_shops(company_entity_id, code_id, shop_domain) values ($1, $2, 'brand-b.myshopify.com')`,
    [B, aCode]);
  assert.equal((await one(`select company_entity_id from affiliate_code_shops where code_id = $1 and shop_domain = 'brand-b.myshopify.com'`, [aCode])).company_entity_id, A,
    'the row takes its company from the code');
  await db.query(`delete from affiliate_code_shops where code_id = $1 and shop_domain = 'brand-b.myshopify.com'`, [aCode]);
  // ...and with the guard out of the way, the KEY refuses it, which is the
  // thing being checked: two defences, not one trigger.
  await db.exec('alter table affiliate_code_shops disable trigger affiliate_code_shops_guard_trg');
  await db.exec('savepoint twin_try');
  await assert.rejects(db.query(
    `insert into affiliate_code_shops(company_entity_id, code_id, shop_domain) values ($1, $2, 'brand-b.myshopify.com')`,
    [B, aCode]), /foreign key|violates/i, 'another company\'s code is refused');
  await db.exec('rollback to savepoint twin_try');
  await db.exec('alter table affiliate_code_shops enable trigger affiliate_code_shops_guard_trg');
  // Deleting the code still takes its records with it: the cascade was
  // created first, so it runs before the twin can refuse.
  await db.query(`insert into affiliate_code_shops(company_entity_id, code_id, shop_domain) values ($1,$2,'brand-a.myshopify.com')
    on conflict (code_id, shop_domain) do nothing`, [A, aCode]);
  await db.query('delete from affiliate_codes where id = $1', [aCode]);
  assert.equal((await all('select 1 from affiliate_code_shops where code_id = $1', [aCode])).length, 0, 'the records went with it');
});

await check('CS8 a code made before per-store records has one, pointing at the store it was made in', async () => {
  await db.exec('reset role');
  // A code with a discount id and NO record, on a program with one store:
  // exactly the shape every code in production had before 20261204010000.
  const old = await pendingCode(A, progA, kAff, 'LEGACY1');
  await db.query(`update affiliate_codes set status = 'active',
      shopify_discount_id = 'gid://shopify/DiscountCodeNode/4242' where id = $1`, [old]);
  await db.query('delete from affiliate_code_shops where code_id = $1', [old]);
  await db.query(`update affiliate_programs set shop_domains = array['brand-a.myshopify.com'] where id = $1`, [progA]);
  await db.exec(sql.codeshopstwin);
  const row = await one('select shop_domain, shopify_discount_id from affiliate_code_shops where code_id = $1', [old]);
  assert.deepEqual([row.shop_domain, row.shopify_discount_id], ['brand-a.myshopify.com', 'gid://shopify/DiscountCodeNode/4242']);
  // Two stores ticked: which one it was made in is NOT knowable, so nothing
  // is written rather than a guess.
  const two = await pendingCode(A, progA, kAff, 'LEGACY2');
  await db.query(`update affiliate_codes set status = 'active',
      shopify_discount_id = 'gid://shopify/DiscountCodeNode/4343' where id = $1`, [two]);
  await db.query('delete from affiliate_code_shops where code_id = $1', [two]);
  await db.query(`insert into shopify_connections(company_entity_id, shop_domain) values ($1,'retail-a.myshopify.com')`, [A]);
  await db.query(`update affiliate_programs set shop_domains = array['brand-a.myshopify.com','retail-a.myshopify.com'] where id = $1`, [progA]);
  await db.exec(sql.codeshopstwin);
  assert.equal((await all('select 1 from affiliate_code_shops where code_id = $1', [two])).length, 0, 'never guessed');
  // Nothing ticked and a store address that is the brand's OWN domain, which
  // names no store of theirs: pickConnection fell back to the company's sole
  // LIVE connection, so that is where the code was made and the record goes
  // there too (review cycle 1 of #1507). An inactive store is not one.
  const own = await pendingCode(A, progA, kAff, 'LEGACY3');
  await db.query(`update affiliate_codes set status = 'active',
      shopify_discount_id = 'gid://shopify/DiscountCodeNode/4444' where id = $1`, [own]);
  await db.query('delete from affiliate_code_shops where code_id = $1', [own]);
  await db.query(`update affiliate_programs set shop_domains = null, store_url = 'https://shop.brand-a.test' where id = $1`, [progA]);
  await db.query(`update shopify_connections set is_active = false
     where company_entity_id = $1 and shop_domain <> 'brand-a.myshopify.com'`, [A]);
  await db.exec(sql.codeshopstwin);
  assert.deepEqual(
    (await all('select shop_domain from affiliate_code_shops where code_id = $1', [own])).map((r) => r.shop_domain),
    ['brand-a.myshopify.com'], 'the one live store');
  await db.query(`update shopify_connections set is_active = true where company_entity_id = $1`, [A]);
  await db.query(`delete from shopify_connections where shop_domain = 'retail-a.myshopify.com'`);
  await db.query(`update affiliate_programs set shop_domains = null where id = $1`, [progA]);
  // The sweep's cursor column, which the check CS6 reads looks for.
  await db.exec(sql.codescursor);
});

await check('CS6 the verify check for this migration reads ok once it is applied, and the blanket affiliate rules hold', async () => {
  const v = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const i = v.indexOf("select 'Affiliate code stores' as check_name");
  assert.ok(i > 0, 'verify_v2_schema has the check');
  const q = v.slice(i, v.indexOf('end as status;', i) + 'end as status'.length);
  assert.equal((await one(q)).status, 'ok');
  // And the codes:create check beside it, which names the SAME function and
  // so could only read ok once per-store marking replaced the two-argument
  // form (it reported MISSING on production until it was pointed at it).
  const k = v.indexOf("select 'Affiliate codes via AI'");
  assert.equal((await one(v.slice(k, v.indexOf('end as status;', k) + 'end as status'.length))).status, 'ok');
  // The two blanket rules, for the table this migration adds. (Other tables
  // in this fixture are cut-down stand-ins, so only this one is asserted.)
  assert.equal((await one(`select relrowsecurity from pg_class where oid = 'public.affiliate_code_shops'::regclass`)).relrowsecurity, true);
  assert.equal((await one(`select has_table_privilege('anon', 'public.affiliate_code_shops', 'select') as v`)).v, false);
  // And the migration is replayed by the post-merge rebuild, with
  // 20260922170000 still last. The rebuild is apply_all_post_merge.sql (frozen)
  // plus supabase/post_merge.d/ in filename order, so read the composed order:
  // the base no longer names the catalog cleanup at all.
  const order = rebuildIncludeOrder();
  const mine = order.indexOf('supabase/migrations/20261204010000_affiliate_code_shops.sql');
  const cleanup = order.indexOf('supabase/migrations/20260922170000_record_report_catalog_cleanup.sql');
  assert.ok(mine >= 0, 'the rebuild includes it');
  assert.ok(cleanup >= 0 && mine < cleanup, 'and replays it before the final catalog cleanup');
});
