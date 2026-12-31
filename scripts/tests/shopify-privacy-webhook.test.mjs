// Shopify's privacy webhooks end to end: the shipped handler, a signed
// request, and 20261230220000 applied twice to a REAL PostgreSQL (PGlite).
// Every shop, person, secret and token here is made up. Nothing leaves this
// process: the handler is given this database and no network.
//
// Run:  node scripts/tests/shopify-privacy-webhook.test.mjs
// Needs: npm ci --prefix scripts/tests/finance-db
// Mutations: SHOPIFY_PRIVACY_MUTATION=<name in MUTATIONS>; each must fail.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

import { SCHEMA } from './shopify-privacy-schema.mjs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');
const MIG = 'supabase/migrations/20261230220000_shopify_privacy_redaction.sql';
const HANDLER = 'supabase/functions/shopify-compliance-webhook/handler.mjs';
const BILLING = 'supabase/functions/shopify-billing-webhook/handler.mjs';

const MUTATIONS = {
  'customers-kept': [MIG, 'with gone as (\n      delete from shopify_customers\n       where company_entity_id', 'with gone as (\n      delete from shopify_customers\n       where false and company_entity_id'],
  'email-ignored': [MIG, "v_email text := nullif(lower(btrim(p_email)), '');", 'v_email text := null;'],
  'email-case': [MIG, "v_email text := nullif(lower(btrim(p_email)), '');", "v_email text := nullif(btrim(p_email), '');"],
  'orders-ignored': [MIG, "v_orders text[] := coalesce(p_order_ids, '{}');", "v_orders text[] := '{}';"],
  'draft-order-link': [MIG, ' or d.order_id = any (v_orders))', ')'],
  'other-shop-too': [MIG, 'where o.company_entity_id = v_company and o.shop_domain = p_shop and o.customer_id = any (v_ids)', 'where o.company_entity_id = v_company and o.customer_id = any (v_ids)'],
  'other-shop-by-email': [MIG, "where o.company_entity_id = v_company and o.shop_domain = p_shop\n         and (o.customer_email", 'where o.company_entity_id = v_company\n         and (o.customer_email'],
  'unrelated-company': [MIG, 'if cardinality(coalesce(v_order_rows', 'if true or cardinality(coalesce(v_order_rows'],
  'sent-id-widened': [MIG, 'if v_id is null and v_email is not null then', 'if v_email is not null then'],
  'id-not-first': [MIG, 'or (v_id is null and email_lc = any (v_emails) and', 'or (email_lc = any (v_emails) and'],
  'order-id-not-first': [MIG, ' and (v_id is null or o.customer_id is null or o.customer_id = v_id)', ''],
  'draft-id-not-first': [MIG, ' and (v_id is null or d.customer_id is null or d.customer_id = v_id)\n', '\n'],
  'fence-hits-other-customer': [MIG, ' and (not f.guest_only or new.customer_id is null)', ''],
  'fence-off': [MIG, 'if not v_erased then return new; end if;', 'return new;'],
  'fence-no-order': [MIG, "f.kind = 'order' and f.value", "f.kind = 'none' and f.value"],
  'fence-no-email': [MIG, "and f.kind = 'email'\n", "and f.kind = 'none'\n"],
  'fence-forever': [MIG, "and coalesce(new.shopify_created_at, '-infinity') <= f.fenced_at", ''],
  'fence-no-shop': [MIG, "f.kind = 'shop' and f.value = new", "f.kind = 'none' and f.value = new"],
  'fence-ignores-reinstall': [MIG, "and not exists (select 1 from shopify_connections c where c.company_entity_id = new.company_entity_id", "and not exists (select 1 from shopify_connections c where false and c.company_entity_id = new.company_entity_id"],
  'fence-other-company': [MIG, "f.kind = 'shop' and f.value = new.company_entity_id::text\n                and not exists (select 1 from shopify_connections c where c.company_entity_id = new.company_entity_id", "f.kind = 'shop'\n                and not exists (select 1 from shopify_connections c where c.company_entity_id = f.erased_company_id"],
  'old-log-kept': [MIG, "and (q.payload #>> '{customer,id}' = any (v_all_ids)", "and false and (q.payload #>> '{customer,id}' = any (v_all_ids)"],
  'old-log-email': [MIG, "= any (v_all_emails)\n", "= any (v_all_emails) and false\n"],
  'shop-log-kept': [MIG, "and (q.company_entity_id = any (v_companies) or", "and false and (q.company_entity_id = any (v_companies) or"],
  'new-column-ungranted': [MIG, 'grant select (authorized_at) on public.shopify_connections to authenticated;', ''],
  'fences-readable': [MIG, 'revoke all on public.shopify_redaction_fences from public, anon, authenticated;', 'grant select on public.shopify_redaction_fences to authenticated;'],
  'copies-kept': [MIG, 'delete from affiliate_customer_social\n', 'delete from affiliate_customer_social where false and id is not null and exists (select 1 from affiliate_customer_social\n'],
  'shared-deleted': [MIG, 'and customer_key <> all (v_held);', ';'],
  'shared-stale': [MIG, 'set customer_id = a.customer_id, email_lc = a.email_lc, name_lc = silo_name_key(a.customer_name),', 'set email_lc = a.email_lc,'],
  'portal-link-lost': [MIG, "update affiliate_access_tokens set prospect_id = null\n   where prospect_id = any (p_ids) and affiliate_id is not null;", ''],
  'facts-kept': [MIG, 'and customer_match_key = any (v_keys) and customer_match_key <> all (v_held);', 'and false;'],
  'any-company-keeps': [MIG, 'from entities where id <> all (v_kept) and', "from entities where v_kept = '{}' and"],
  'live-company-erased': [MIG, 'from entities where id <> all (v_kept) and', 'from entities where'],
  'own-app-not-live': [MIG, " or auth_method = 'client_credentials')", ')'],
  'one-company-ignored': [MIG, ' and id = coalesce(p_company, id);', ';'],
  'one-batch': [MIG, 'v_done := n_orders < p_limit and n_drafts < p_limit and n_customers < p_limit and n_returns < p_limit;', 'v_done := true;'],
  'orphans-kept': [MIG, '  if v_done then\n', '  if false then\n'],
  'grants-open': [MIG, 'revoke all on function public.shopify_redact_shop_step(text, integer, uuid) from public, anon, authenticated;', ''],
  'reinstall-closed': [MIG, "<= p_uninstalled_by)\n    returning", '<= now())\n    returning'],
  'renewal-ignored': [MIG, "c.created_at, c.token_expires_at - interval '1 hour')", 'c.created_at)'],
  'grant-not-stamped': [MIG, ' or (old.access_token is distinct from new.access_token and old.scopes_checked_at is distinct from new.scopes_checked_at) then', ' then'],
  'renewal-is-a-grant': [MIG, ' and old.scopes_checked_at is distinct from new.scopes_checked_at) then', ') then'],
  'refresh-token-kept': [MIG, 'refresh_token = null, refresh_token_expires_at = null,\n', ''],
  'no-triggered-at': [HANDLER, "uninstalledBy(req.headers.get('X-Shopify-Triggered-At'), now())", 'uninstalledBy(null, now())'],
  'retry-takes-new-customer': [MIG, "and email_lc = v_email and coalesce(shopify_created_at, '-infinity') <= v_at;", 'and email_lc = v_email;'],
  'retry-takes-new-order': [MIG, "         and coalesce(o.shopify_created_at, '-infinity') <= v_at\n", ''],
  'retry-moves-fence': [MIG, 'v_id is not null, v_at);\n  select', 'v_id is not null, now());\n  select'],
  'request-time-ignored': [HANDLER, "raisedAt(req.headers.get('X-Shopify-Triggered-At'), now())).toISOString()", 'now()).toISOString()'],
  'remove-blanks-history': [MIG, "tg_op = 'UPDATE' and to_jsonb(new)", "false and to_jsonb(new)"],
  'scan-refills': [MIG, "  if cardinality(v_keys) = 0\n", '  if true\n'],
  'open-request-emptied': [MIG, "and not (q.status = 'needs_response' and cardinality(v_kept) > 0)\n", ''],
  'no-delay': [HANDLER, 'export const REDACT_DELAY_MS = 48 * 60 * 60 * 1000;', 'export const REDACT_DELAY_MS = 0;'],
  'uninstall-not-logged': [HANDLER, ' uninstalled_by: leftGiven ? leftBy : null,', ''],
  'guess-logged': [HANDLER, 'leftGiven ? leftBy : null', 'leftBy'],
  'guess-recorded': [BILLING, 'Number.isFinite(t) && t <= now ? new Date(t).toISOString() : null', 'new Date(Number.isFinite(t) ? Math.min(t, now) : now).toISOString()'],
  'uninstall-not-recorded': [BILLING, 'if (leftAt) {', 'if (false) {'],
  'record-failure-hidden': [BILLING, 'if (noted.error) return', 'if (false) return'],
  'pii-in-log': [HANDLER, "if (plan.action !== 'redact_customer') return payload;", 'return payload;'],
  'partial-says-ok': [HANDLER, "unfinished ? new Response('In progress', { status: 503 })", "unfinished ? new Response('OK')"],
  'errors-say-ok': [HANDLER, "return new Response('Error', { status: 500 });", "return new Response('OK');"],
  'late-uninstall-cancels': [MIG, 'if not v_later then', 'if true then'],
  'late-uninstall-closes': [MIG, "shopify_close_uninstalled(p_shop, 'public', p_uninstalled_at)", "shopify_close_uninstalled(p_shop, 'public', now())"],
  'uninstall-closes-first': [MIG, "  if not v_later then\n", "  perform shopify_close_uninstalled(p_shop, 'public', p_uninstalled_at);\n  if not v_later then\n"],
  'uninstall-grants-open': [MIG, 'revoke all on function public.shopify_app_uninstalled(text, timestamptz) from public, anon, authenticated;', ''],
  'uninstall-time-ignored': [BILLING, "Date.parse(headers.get('X-Shopify-Triggered-At') ?? '')", 'NaN'],
  'other-app-uninstall': [BILLING, "if (app !== 'public') {", 'if (false) {'],
  'uninstall-error-ok': [BILLING, "detail: error.message }, 503);\n      const leftAt", "detail: error.message }, 200);\n      const leftAt"],
  'returns-kept': [MIG, 'r.shopify_order_id = any (p_orders)', 'false'],
  'returns-listed-only': [MIG, "v_orders || array(select order_id from shopify_orders where id = any (v_order_rows))", 'v_orders'],
  'returns-no-address': [MIG, "p_shop, '{}', v_emails, v_id, v_at);", "p_shop, '{}', '{}', v_id, v_at);"],
  'returns-new-one-too': [MIG, " and coalesce(r.redo_created_at, '-infinity') <= p_at\n", '\n'],
  'returns-other-shop': [MIG, 'c.shop_domain <> p_shop or (p_id', '(p_id'],
  'returns-other-customer': [MIG, ' or (p_id is not null and o.customer_id <> p_id)', ''],
  'returns-refilled': [MIG, "if exists (select 1 from shopify_redaction_fences f where f.kind in ('order', 'return') and", "if false and exists (select 1 from shopify_redaction_fences f where f.kind in ('order', 'return') and"],
  'returns-unfenced': [MIG, "perform shopify_redaction_fence(p_shop, 'return', p_orders || v_gone);", ''],
  'returns-address-refilled': [MIG, "c.shop_domain and f.kind = 'email'", "c.shop_domain and f.kind = 'none'"],
  'returns-address-forever': [MIG, " and coalesce(new.redo_created_at, '-infinity') <= f.fenced_at", ''],
  'returns-address-other': [MIG, '(k.shop_domain <> c.shop_domain or o.customer_id is not null)', 'false'],
  'returns-shop-kept': [MIG, 'and exists (select 1 from shopify_orders o where o.shop_domain = p_shop and o.order_id = r.shopify_order_id', 'and false and exists (select 1 from shopify_orders o where o.shop_domain = p_shop and o.order_id = r.shopify_order_id'],
  'returns-every-shop': [MIG, 'where o.shop_domain = p_shop and o.order_id = r.shopify_order_id', 'where o.order_id = r.shopify_order_id'],
  'returns-one-batch': [MIG, ' and n_returns < p_limit;', ';'],
  'returns-orderless-kept': [MIG, 'select id from redo_returns where company_entity_id = v_company limit', 'select id from redo_returns where false limit'],
  'returns-shop-refilled': [MIG, "if exists (select 1 from shopify_redaction_fences f where f.kind = 'shop' and", "if false and exists (select 1 from shopify_redaction_fences f where f.kind = 'shop' and"],
  'returns-live-store-refused': [MIG, "and o.order_id = new.shopify_order_id and o.company_entity_id = c.company_entity_id\n                      where", "and o.order_id = new.shopify_order_id and o.company_entity_id = c.company_entity_id\n                      where false and"],
  'returns-reinstall-refused': [MIG, "and not exists (select 1 from shopify_connections c where c.company_entity_id = new.company_entity_id and c.shop_domain = f.shop_domain", "and not exists (select 1 from shopify_connections c where false and c.shop_domain = f.shop_domain"],
  'fence-twice': [MIG, 'from (select distinct u v from', 'from (select u v from'],
  'unsigned-ok': [HANDLER, "if (!app) return new Response('Unauthorized', { status: 401 });", ''],
};
const MUT = process.env.SHOPIFY_PRIVACY_MUTATION || '';
if (process.argv.includes('--list')) { console.log(Object.keys(MUTATIONS).join('\n')); process.exit(0); }
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const source = async (path) => {
  let s = await read(path);
  if (MUT && MUTATIONS[MUT][0] === path) {
    const [, from, to] = MUTATIONS[MUT];
    assert.ok(s.includes(from), `mutation ${MUT}: pattern missing`);
    s = s.replace(from, to);
    if (MUT === 'copies-kept') s = s.replace('and customer_key <> all (v_held);', 'and customer_key <> all (v_held));');
  }
  return s;
};

// The shipped handler, or a mutated copy beside it so its import resolves.
const load = async (path) => {
  if (!MUT || MUTATIONS[MUT][0] !== path) return import(new URL(path, root));
  const copy = new URL(path.replace('handler.mjs', `.mutant-${process.pid}.mjs`), root);
  await writeFile(copy, await source(path));
  try { return await import(copy); } finally { await rm(copy); }
};
const mod = await load(HANDLER);
const billing = await load(BILLING);

const pg = new PGlite();
const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
const one = async (sql, p) => Object.values((await q(sql, p))[0])[0];

await pg.exec(SCHEMA);
// The subscription mirror: its table's columns, and the shipped function.
await pg.exec(`create table shopify_app_subscriptions(company_entity_id uuid primary key, shop_domain text, shop_gid text, subscription_gid text, plan_handle text,
  plan_name text, status text, trial_ends_at timestamptz, cycle_start_at timestamptz, cycle_end_at timestamptz, price_amount numeric, price_currency text, is_test boolean, raw jsonb, synced_at timestamptz)`);
await pg.exec((await read('supabase/migrations/20261203050000_shopify_app_pricing_rail.sql')).match(/create or replace function public\.shopify_app_subscription_upsert[\s\S]*?end \$\$;/)[0]);
const migration = await source(MIG);
await pg.exec(migration);
await pg.exec(migration);

// 20261231230000's, which its own test runs for real. Here: what it is told.
await pg.exec(`create table noted(shop text, left_at timestamptz);
  create function store_deletion_note_uninstall(p_shop text, p_uninstalled_at timestamptz) returns void language sql as $$ insert into noted values (p_shop, p_uninstalled_at) $$`);

const CO = randomUUID(), CO2 = randomUUID(), CO3 = randomUUID();
for (const c of [CO, CO2, CO3]) await q('insert into entities values ($1)', [c]);
const S1 = 'one.myshopify.com', S2 = 'two.myshopify.com';
const SECRET = 'made-up-secret';
const env = { SHOPIFY_PUBLIC_CLIENT_ID: 'x', SHOPIFY_PUBLIC_CLIENT_SECRET: SECRET };
const HOUR = 3600e3, T0 = Date.now();
const at = (h) => new Date(T0 + h * HOUR).toISOString();

const wipe = () => pg.exec(`truncate noted, shopify_redaction_fences, shopify_app_subscriptions, shopify_connections, shopify_client_credentials, shopify_orders, shopify_draft_orders, shopify_customers, company_customer_profiles,
  redo_returns, redo_return_items, affiliate_customer_social, affiliates, affiliate_prospects, affiliate_access_tokens, affiliate_outreach_drafts, affiliate_prospect_observations, affiliate_suppressions, shopify_compliance_requests cascade`);
const connect = async (co, shop, o = {}) => {
  const c = { app: 'public', auth: 'oauth', token: 't', active: true, created: at(-500), ...o };
  const id = await one(`insert into shopify_connections (company_entity_id, shop_domain, access_token, refresh_token, auth_method, oauth_app, is_active, created_at)
    values ($1,$2,$3,'r',$4,$5,$6,$7) returning id`, [co, shop, c.token, c.auth, c.app, c.active, c.created]);
  await q('update shopify_connections set authorized_at = $2, token_expires_at = $3 where id = $1', [id, c.authorized ?? c.created, c.expires ?? null]);
  return id;
};
const order = (co, shop, n, id, email, name, price = 10) => q(`insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_id, customer_email, customer_name, total_price)
  values ($1,$2,$3,$4,$5,$6,$7)`, [co, shop, String(n), id, email, name, price]);
const customer = (co, shop, id, email, name, city = 'Town') => q(`insert into shopify_customers (company_entity_id, shop_domain, customer_id, email, phone, customer_name, city)
  values ($1,$2,$3,$4,'555',$5,$6)`, [co, shop, id, email, name, city]);
const ret = async (co, id, orderId, email, at = '2026-01-01') => {
  const [x] = await q(`insert into redo_returns (company_entity_id, redo_return_id, shopify_order_id, customer_email, customer_name, raw, redo_created_at) values ($1,$2,$3,$4,'Somebody','{"a":1}',$5)
    on conflict (company_entity_id, redo_return_id) do update set customer_email = excluded.customer_email returning id`, [co, id, orderId && String(orderId), email, at]);
  if (x) await q('insert into redo_return_items (company_entity_id, return_id, customer_comment) values ($1,$2,$3)', [co, x.id, 'a comment']);
  return Boolean(x);
};
const returns = async () => (await q('select redo_return_id r from redo_returns order by 1')).map((x) => x.r).join(',');
const copies = async (co, key, name, { orders = 1, consent = null } = {}) => {
  await q(`insert into company_customer_profiles (company_entity_id, customer_key, customer_id, email_lc, name_lc, order_count, lifetime_spend, email_consent_state) values ($1,$2,'old',$2,lower($3),$4,99,$5)`, [co, key, name, orders, consent]);
  await q(`insert into affiliate_customer_social (company_entity_id, customer_key, email_lc, display_name, city, query) values ($1,$2,$2,$3,'Oldtown','"${name}" Oldtown')`, [co, key, name]);
};
const prospect = (co, email, source, key = email) => one(`insert into affiliate_prospects (company_entity_id, display_name, handle, contact_email, source, customer_match_status,
  customer_match_score, customer_match_basis, customer_match_key, customer_match_customer_id, customer_order_count, customer_lifetime_spend)
  values ($1,'P','h',$2,$3,'likely',0.9,'email',$4,'old',3,99) returning id`, [co, email, source, key]);

const adapter = (o = {}) => ({
  rpc: async (fn, args) => {
    if (o.fail === fn) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
    const k = Object.keys(args);
    try {
      const data = await one(`select public.${fn}(${k.map((n, i) => `${n} => $${i + 1}`).join(', ')}) r`, Object.values(args));
      await o.after?.(fn, data);
      return { data, error: null };
    } catch (e) { return { data: null, error: { message: e.message } }; }
  },
  from: (table) => ({
    insert: async (r) => {
      const k = Object.keys(r);
      await q(`insert into ${table} (${k.join(',')}) values (${k.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(r));
      return { error: null };
    },
    select: (cols) => ({ eq: (c, v) => ({ order: (by, { ascending }) => ({ limit: async () => ({ data: await q(`select ${cols} from ${table} where ${c} = $1 order by ${by} ${ascending ? 'asc' : 'desc'} limit 1`, [v]), error: null }) }) }) }),
  }),
});
const send = async (topic, payload, o = {}) => {
  const body = JSON.stringify(payload);
  const headers = { 'X-Shopify-Topic': topic, 'X-Shopify-Hmac-Sha256': o.sig ?? createHmac('sha256', SECRET).update(body).digest('base64') };
  if (o.triggered) headers['X-Shopify-Triggered-At'] = o.triggered;
  const later = [];
  const handler = mod.createHandler({ createDb: () => adapter(o), env, waitUntil: (p) => later.push(p), ...(o.now ? { now: () => o.now } : {}), ...(o.opts ?? {}) });
  const res = await handler(new Request('https://silo.invalid/', { method: 'POST', body, headers }));
  if (!o.killed) await Promise.all(later);
  return { status: res.status, logs: await q('select * from shopify_compliance_requests order by received_at') };
};
// app/uninstalled goes to the billing webhook: its shipped handler, same database.
const LEGACY = 'other-made-up-secret';
const uninstall = async (o = {}) => {
  const body = '{}';
  const headers = { 'X-Shopify-Topic': 'app/uninstalled', 'X-Shopify-Shop-Domain': S1,
    'X-Shopify-Hmac-Sha256': createHmac('sha256', o.secret ?? SECRET).update(body).digest('base64') };
  if (o.triggered) headers['X-Shopify-Triggered-At'] = o.triggered;
  const handle = billing.createHandler({ createDb: () => adapter(o), env: { ...env, SHOPIFY_CLIENT_ID: 'y', SHOPIFY_CLIENT_SECRET: LEGACY } });
  const res = await handle(new Request('https://silo.invalid/', { method: 'POST', body, headers }));
  return { status: res.status, body: await res.json() };
};
const last = (r) => r.logs[r.logs.length - 1];
const people = (co, shop) => one(`select count(*)::int from shopify_orders where company_entity_id=$1 and shop_domain=$2 and (customer_id is not null or customer_email is not null or customer_name is not null)`, [co, shop]);
const n = (table, co) => one(`select count(*)::int from ${table} where company_entity_id = $1`, [co]);

let passed = 0;
const test = async (name, fn) => {
  await wipe();
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); } catch (e) { console.error(`not ok - ${name}`); throw e; }
};

/** One person (id 7) with every copy SILO can make, beside a bystander (8). */
const fullPerson = async () => {
  await connect(CO, S1);
  await order(CO, S1, 101, '7', 'Ann@Example.com', 'Ann Lee');
  await order(CO, S1, 102, null, 'ann@example.com', 'Ann Lee');
  await order(CO, S1, 103, '8', 'bob@example.com', 'Bob Ray');
  await q(`insert into shopify_draft_orders (company_entity_id, shop_domain, draft_order_id, customer_email, customer_name, note, order_id) values ($1,$2,'d1','other@example.com','Ann Lee','call Ann','101')`, [CO, S1]);
  await customer(CO, S1, '7', 'ann@example.com', 'Ann Lee'); await customer(CO, S1, '8', 'bob@example.com', 'Bob Ray');
  await copies(CO, 'ann@example.com', 'Ann Lee'); await copies(CO, 'bob@example.com', 'Bob Ray');
  const p = await prospect(CO, 'Ann@example.com', 'customer');
  await q(`insert into affiliate_outreach_drafts (company_entity_id, prospect_id, recipient_email, body) values ($1,$2,'ann@example.com','Hi Ann')`, [CO, p]);
  await q(`insert into affiliate_prospect_observations (company_entity_id, prospect_id, payload) values ($1,$2,'{}')`, [CO, p]);
  await q(`insert into affiliate_access_tokens (company_entity_id, prospect_id) values ($1,$2)`, [CO, p]);
  const found = await prospect(CO, null, 'serp', 'ann@example.com');
  await prospect(CO, 'bob@example.com', 'customer');
  await q(`insert into affiliate_suppressions (company_entity_id, value_normalized) values ($1,'ann@example.com')`, [CO]);
  return { p, found };
};
const annGone = async ({ guest = true } = {}) => {
  assert.equal(await one(`select count(*)::int from shopify_orders where lower(customer_email)='ann@example.com' or customer_id='7' or customer_name='Ann Lee'`), guest ? 0 : 1, 'orders');
  assert.equal(await one(`select count(*)::int from shopify_customers where customer_id='7'`), 0, 'customer record (phone, city, consent)');
  assert.equal(await people(CO, S1), guest ? 1 : 2, 'the other customer keeps theirs');
  assert.equal(await one(`select count(*)::int from shopify_customers`), 1);
};
const annCopiesGone = async () => {
  assert.equal(await one(`select count(*)::int from company_customer_profiles where customer_key='ann@example.com'`), 0, 'profile');
  assert.equal(await one(`select count(*)::int from affiliate_customer_social where customer_key='ann@example.com'`), 0, 'social find');
  for (const t of ['affiliate_outreach_drafts', 'affiliate_prospect_observations', 'affiliate_access_tokens']) assert.equal(await n(t, CO), 0, t);
  assert.deepEqual((await q(`select contact_email, source from affiliate_prospects order by source`)).map((r) => `${r.source}:${r.contact_email}`), ['customer:bob@example.com', 'serp:null']);
  const [f] = await q(`select customer_match_status s, customer_match_key k, customer_order_count c, customer_lifetime_spend l, customer_match_customer_id i from affiliate_prospects where source='serp'`);
  assert.deepEqual(f, { s: 'unknown', k: null, c: null, l: null, i: null }, 'a prospect found elsewhere loses what the orders said');
  assert.equal(await n('company_customer_profiles', CO), 1); assert.equal(await n('affiliate_customer_social', CO), 1);
  assert.equal(await n('affiliate_suppressions', CO), 1, 'do-not-contact is kept');
};

await test('customers/redact by id and email erases every copy, once, and keeps the sales', async () => {
  await fullPerson();
  const body = { shop_id: 1, shop_domain: S1, customer: { id: 7, email: 'ann@example.com', phone: '555' }, orders_to_redact: [101] };
  const r = await send('customers/redact', body);
  assert.equal(r.status, 200); await annGone(); await annCopiesGone();
  assert.equal(await one('select sum(total_price)::int from shopify_orders'), 30);
  const [d] = await q('select customer_email, customer_name, note from shopify_draft_orders');
  assert.deepEqual(d, { customer_email: null, customer_name: null, note: null }, 'the draft behind a listed order');
  assert.equal(last(r).status, 'redacted'); assert.ok(last(r).rows_redacted > 0); assert.ok(last(r).handled_at);
  assert.doesNotMatch(JSON.stringify(last(r)), /ann@|"555"/i, 'the log does not keep the person');
  const again = await send('customers/redact', body);
  assert.equal(again.status, 200); assert.equal(last(again).rows_redacted, 0, 'a repeat changes nothing'); await annGone(); await annCopiesGone();
});

await test('customers/redact with only an email, in any case', async () => {
  await fullPerson();
  const r = await send('customers/redact', { shop_domain: S1, customer: { email: ' ANN@example.com ' }, orders_to_redact: [] });
  assert.equal(last(r).status, 'redacted'); await annGone(); await annCopiesGone();
});
await test('the database matches an address in any letter case by itself', async () => {
  await fullPerson();
  await q(`select shopify_redact_customer($1, null, ' ANN@Example.COM ')`, [S1]); await annGone(); await annCopiesGone();
});
await test('customers/redact with only an id', async () => {
  await fullPerson();
  await send('customers/redact', { shop_domain: S1, customer: { id: 7 } }); await annGone(); await annCopiesGone();
});
await test('customers/redact with only order ids', async () => {
  await fullPerson();
  await send('customers/redact', { shop_domain: S1, customer: {}, orders_to_redact: [101, 'junk'] }); await annGone(); await annCopiesGone();
});
await test('customers/redact with nothing to match is left for a person', async () => {
  await fullPerson();
  const r = await send('customers/redact', { shop_domain: S1, customer: { phone: '555' }, orders_to_redact: [] });
  assert.equal(r.status, 200); assert.equal(last(r).status, 'needs_response'); assert.equal(last(r).handled_at, null);
  assert.equal(last(r).payload.customer.phone, '555', 'they need what Shopify sent'); assert.equal(await people(CO, S1), 3);
});

await test('an id that was sent is not widened to another customer with the same address', async () => {
  await connect(CO, S1);
  await customer(CO, S1, '7', 'ann@example.com', 'Ann Lee'); await customer(CO, S1, '9', 'ann@example.com', 'Old Owner');
  await order(CO, S1, 1, '7', 'ann@example.com', 'Ann Lee'); await order(CO, S1, 2, '9', 'owner@example.com', 'Old Owner');
  await order(CO, S1, 3, '9', 'ann@example.com', 'Old Owner'); await order(CO, S1, 4, null, 'ann@example.com', 'Ann Lee');
  await q(`insert into shopify_draft_orders (company_entity_id, shop_domain, draft_order_id, customer_id, customer_email, customer_name) values ($1,$2,'d9','9','ann@example.com','Old Owner'), ($1,$2,'d0',null,'ann@example.com','Ann Lee')`, [CO, S1]);
  await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' } });
  const left = async () => {
    assert.deepEqual((await q(`select order_id o, customer_name n from shopify_orders order by order_id`)).map((r) => [r.o, r.n]), [['1', null], ['2', 'Old Owner'], ['3', 'Old Owner'], ['4', null]]);
    assert.deepEqual((await q(`select draft_order_id o, customer_name n from shopify_draft_orders order by 1`)).map((r) => [r.o, r.n]), [['d0', null], ['d9', 'Old Owner']]);
    assert.deepEqual((await q('select customer_id from shopify_customers')).map((r) => r.customer_id), ['9']);
  };
  await left();
  // The next sync writes the other customer again, and that still works.
  await q(`update shopify_orders set customer_email = 'ann@example.com', total_price = 11 where order_id = '3'`); await q(`update shopify_customers set phone = '556'`); await left();
});

await test('a sync that fetched the person before the erasure cannot write them back', async () => {
  await fullPerson(); await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' }, orders_to_redact: [101] });
  await q('delete from shopify_orders where order_id in ($1,$2)', ['101', '102']);
  await order(CO, S1, 101, null, null, 'Ann Lee'); 
  await q(`insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_email, customer_name, total_price, shopify_created_at) values ($1,$2,'102','Ann@example.com','Ann Lee',10, now() - interval '1 day')`, [CO, S1]);
  await order(CO, S1, 104, '7', 'new@example.com', 'Ann Lee');
  await customer(CO, S1, '7', 'ann@example.com', 'Ann Lee');
  await q(`update shopify_draft_orders set customer_name = 'Ann Lee', note = 'call Ann' where draft_order_id = 'd1'`);
  await annGone(); assert.equal(await one('select note from shopify_draft_orders'), null);
  assert.equal(await one('select sum(total_price)::int from shopify_orders'), 40, 'the sales are still written');
  assert.doesNotMatch(JSON.stringify(await q('select * from shopify_redaction_fences')), /ann|example/i, 'the fence does not keep the person');
});
await test('a person\'s returns go with them, and Redo cannot send them back', async () => {
  await fullPerson(); await connect(CO, S2); await order(CO, S2, 501, null, 'ann@example.com', 'Ann Lee'); await order(CO, S1, 104, '9', 'old@example.com', 'Old Owner');
  const all = () => Promise.all([ret(CO, 'r1', 101, 'other@example.com'), ret(CO, 'r2', 102, 'Ann@Example.com '), ret(CO, 'r3', 990, 'ANN@example.com'), ret(CO, 'r7', 991, null), ret(CO, 'ra', 102, 'other@example.com')]);
  await all(); await ret(CO, 'r4', 103, 'bob@example.com'); await ret(CO, 'r5', 501, 'ann@example.com'); await ret(CO, 'r6', 104, 'ann@example.com');
  await ret(CO, 'r8', 992, 'ann@example.com', at(1)); await ret(CO2, 'r9', 993, 'ann@example.com');
  const r = await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' }, orders_to_redact: [101, 991] });
  const left = 'r4,r5,r6,r8,r9';
  assert.equal(last(r).status, 'redacted'); assert.equal(await returns(), left, 'not bob, the other store, the other customer, a later one or another company');
  assert.equal(await one('select count(*)::int from redo_return_items'), 5, 'comments go with their return');
  assert.deepEqual(await all(), [false, false, false, false, false]); assert.equal(await returns(), left);
  assert.ok(await ret(CO, 'r4', 103, 'bob@example.com'), 'others are still updated');
  assert.equal(await ret(CO, 'rb', 994, 'ANN@example.com'), false, 'nor one it had not seen');
  assert.ok(await ret(CO, 'rc', 994, 'ann@example.com', at(1)), 'a later one is new');
  assert.ok(await ret(CO, 'r5', 501, 'ann@example.com')); assert.ok(await ret(CO, 'r6', 104, 'ann@example.com'));
});
await test('a store\'s returns go with it, and a store still connected keeps its own', async () => {
  await connect(CO, S1); await connect(CO, S2); await connect(CO2, S1); await connect(CO3, S2);
  for (let i = 1; i <= 5; i += 1) { await order(CO, S1, i, String(i), `p${i}@example.com`, 'P'); await ret(CO, `a${i}`, i, null); }
  await q('update shopify_orders set customer_id = null, customer_email = null, customer_name = null where order_id in ($1,$2)', ['1', '2']);
  await order(CO, S2, 50, '50', 'q@example.com', 'Q'); await ret(CO, 'b', 50, 'q@example.com'); await ret(CO2, 'c', 60, 'z@example.com'); await ret(CO3, 'd', 70, null);
  await q('update shopify_connections set is_active = false, access_token = null where shop_domain = $1', [S1]);
  let x; let calls = 0; do { x = await one('select shopify_redact_shop_step($1, 2)', [S1]); calls += 1; assert.ok(calls < 20); } while (!x.done);
  assert.equal(await returns(), 'b,d', 'a company left with no customer keeps no return either');
  await q('delete from shopify_orders where shop_domain = $1', [S1]);
  assert.deepEqual([await ret(CO, 'a1', 1, null), await ret(CO, 'a9', null, null), await ret(CO2, 'c', 60, null)], [false, false, false]);
  assert.ok(await ret(CO, 'b2', 50, null), 'the connected store still works'); assert.ok(await ret(CO3, 'd2', 71, null), 'and so does another company');
  await q('update shopify_connections set is_active = true, access_token = $2 where company_entity_id = $1 and shop_domain = $3', [CO, 'new', S1]);
  assert.ok(await ret(CO, 'a10', 1000, null), 'a store that came back works again');
});
await test('a returned count below the batch size is what ends the returns', async () => {
  await connect(CO, S1); await connect(CO, S2); await order(CO, S2, 50, '50', 'q@example.com', 'Q');
  for (let i = 1; i <= 3; i += 1) { await q(`insert into shopify_orders (company_entity_id, shop_domain, order_id) values ($1,$2,$3)`, [CO, S1, String(i)]); await ret(CO, `a${i}`, i, null); }
  await q('update shopify_connections set is_active = false, access_token = null where shop_domain = $1', [S1]);
  assert.equal((await one('select shopify_redact_shop_step($1, 3)', [S1])).done, false);
  assert.equal((await one('select shopify_redact_shop_step($1, 3)', [S1])).done, true); assert.equal(await returns(), '');
});
await test('the Redo webhook answers yes to a return the database refuses', async () => {
  const src = await read('supabase/functions/redo-webhook/index.ts');
  assert.match(src, /\.maybeSingle\(\);\s*if \(upsertErr\) throw upsertErr;[^;]*if \(!savedReturn\) return reply\(\{ ok: true/);
});
await test('an order named more than once is erased once', async () => {
  await fullPerson(); await q(`select shopify_redact_customer($1, '7', null, $2)`, [S1, Array(500).fill('101')]);
  assert.equal(await one(`select count(*)::int from shopify_redaction_fences where kind = 'order'`), 1);
});
await test('a person who comes back after an erasure is a new customer', async () => {
  await fullPerson(); await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' } });
  await q(`insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_email, customer_name, shopify_created_at) values ($1,$2,'900','ann@example.com','Ann Lee', now() + interval '1 day')`, [CO, S1]);
  await customer(CO, S1, '77', 'ann@example.com', 'Ann Lee');
  assert.equal(await one(`select customer_name from shopify_orders where order_id='900'`), 'Ann Lee');
  assert.equal(await one(`select count(*)::int from shopify_customers where customer_id='77'`), 1);
});
await test('a retry does not reach a person who came back after they asked', async () => {
  await fullPerson(); const ask = () => send('customers/redact', { shop_domain: S1, customer: { email: 'ann@example.com' } }, { triggered: at(-2) });
  await q(`update shopify_customers set shopify_created_at = $1`, [at(-100)]); await q(`update shopify_orders set shopify_created_at = $1`, [at(-100)]);
  await ask(); await annGone();
  const back = async (o) => { await q(`insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_id, customer_email, customer_name, shopify_created_at) values ($1,$2,$3,$4,'ann@example.com','Ann Lee',$5)`, [CO, S1, o[0], o[1], at(-1)]); };
  await customer(CO, S1, '77', 'ann@example.com', 'Ann Lee'); await back(['900', '77']); await back(['901', null]);
  await ask(); await back(['902', '77']);
  assert.equal(await one(`select count(*)::int from shopify_customers where customer_id='77'`), 1);
  assert.equal(await one(`select count(*)::int from shopify_orders where order_id in ('900','901','902') and customer_name = 'Ann Lee'`), 3);
});
await test('a scan or an outreach press that read the person before the erasure adds nothing', async () => {
  await fullPerson(); await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' }, orders_to_redact: [101] });
  await q(`insert into affiliate_customer_social (company_entity_id, customer_key, display_name) values ($1,'ann@example.com','Ann Lee')`, [CO]);
  await q(`insert into affiliate_prospects (company_entity_id, contact_email, source) values ($1,'Ann@example.com','customer')`, [CO]);
  assert.equal(await one(`select count(*)::int from affiliate_customer_social where customer_key like 'ann%'`), 0);
  assert.equal(await one(`select count(*)::int from affiliate_prospects where lower(contact_email) like 'ann%'`), 0);
  // Somebody else is still found, and a prospect from elsewhere is not judged.
  await q(`delete from affiliate_customer_social`); await q(`insert into affiliate_customer_social (company_entity_id, customer_key) values ($1,'bob@example.com')`, [CO]);
  await q(`insert into affiliate_prospects (company_entity_id, contact_email, source) values ($1,'zed@example.com','serp')`, [CO]);
  assert.equal(await n('affiliate_customer_social', CO), 1); assert.equal(await one(`select count(*)::int from affiliate_prospects where contact_email='zed@example.com'`), 1);
});
await test('an erasure also clears the person from the requests logged before it', async () => {
  await fullPerson();
  await send('customers/data_request', { shop_id: 1, shop_domain: S1, orders_requested: [101], customer: { id: 7, email: 'ann@example.com', phone: '555' }, data_request: { id: 4 } });
  await send('customers/data_request', { shop_domain: S1, customer: { email: 'Ann@example.com' } });
  await send('customers/data_request', { shop_domain: S1, customer: { id: 8, email: 'bob@example.com' } });
  await send('customers/data_request', { shop_domain: S2, customer: { id: 7, email: 'ann@example.com' } });
  await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com', phone: '555' } });
  const logs = await q('select * from shopify_compliance_requests order by received_at');
  assert.doesNotMatch(JSON.stringify(logs.filter((l) => l.shop_domain === S1)), /ann@|"555"/i);
  assert.equal(logs[0].payload.data_request.id, 4, 'that a request came is kept'); assert.equal(logs[0].status, 'needs_response');
  assert.match(JSON.stringify(logs[2].payload), /bob@/, 'someone else'); assert.match(JSON.stringify(logs[3].payload), /ann@/, 'another store');
  await q('update shopify_connections set is_active = false'); await send('shop/redact', { shop_domain: S1 });
  assert.doesNotMatch(JSON.stringify(await q('select * from shopify_compliance_requests where shop_domain=$1', [S1])), /@/, 'the whole store');
});

await test('a customer another store of the company still holds keeps a record rebuilt from that store', async () => {
  await connect(CO, S1); await connect(CO, S2);
  await order(CO, S1, 1, '7', 'ann@example.com', 'Ann Lee', 50); await order(CO, S2, 2, '70', 'ann@example.com', 'Anna Other', 20);
  await customer(CO, S1, '7', 'ann@example.com', 'Ann Lee', 'Oldtown'); await customer(CO, S2, '70', 'ann@example.com', 'Anna Other', 'Newtown');
  await copies(CO, 'ann@example.com', 'Ann Lee', { orders: 2, consent: 'unsubscribed' });
  const p = await prospect(CO, 'ann@example.com', 'customer');
  await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' } });
  assert.equal(await people(CO, S1), 0); assert.equal(await people(CO, S2), 1, 'the other store is not touched');
  assert.equal(await one('select shop_domain from shopify_customers'), S2);
  const [pr] = await q('select customer_id, name_lc, order_count, lifetime_spend::int spend, email_consent_state c from company_customer_profiles');
  assert.deepEqual(pr, { customer_id: '70', name_lc: 'anna other', order_count: 1, spend: 20, c: 'unsubscribed' });
  const [s] = await q('select display_name, city, query from affiliate_customer_social');
  assert.deepEqual(s, { display_name: 'Anna Other', city: 'Newtown', query: null });
  const [a] = await q('select id, customer_order_count c, customer_lifetime_spend::int l from affiliate_prospects');
  assert.deepEqual(a, { id: p, c: 1, l: 20 });
  // Then the second store erases them as well, and nothing is left.
  await send('customers/redact', { shop_domain: S2, customer: { email: 'ann@example.com' } });
  for (const t of ['company_customer_profiles', 'affiliate_customer_social', 'affiliate_prospects', 'shopify_customers']) assert.equal(await n(t, CO), 0, t);
});

await test('one store in two companies is erased in both; a company without the store is not touched', async () => {
  await connect(CO, S1); await connect(CO2, S1); await connect(CO3, S2);
  for (const [c, s] of [[CO, S1], [CO2, S1], [CO3, S2]]) { await order(c, s, 1, '7', 'ann@example.com', 'Ann Lee'); await customer(c, s, '7', 'ann@example.com', 'Ann Lee'); await copies(c, 'ann@example.com', 'Ann Lee', { orders: 5 }); }
  await send('customers/redact', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' } });
  for (const c of [CO, CO2]) { assert.equal(await people(c, S1), 0); assert.equal(await n('company_customer_profiles', c), 0); assert.equal(await n('shopify_customers', c), 0); }
  assert.equal(await people(CO3, S2), 1); assert.equal(await n('shopify_customers', CO3), 1);
  assert.equal(await one('select order_count from company_customer_profiles where company_entity_id=$1', [CO3]), 5, 'not even rebuilt');
});

await test('an affiliate who signed up keeps their record and their portal link', async () => {
  const { p } = await fullPerson();
  const a = await one(`insert into affiliates (company_entity_id, contact_email, from_prospect_id) values ($1,'ann@example.com',$2) returning id`, [CO, p]);
  await q('insert into affiliate_access_tokens (company_entity_id, affiliate_id, prospect_id) values ($1,$2,$3)', [CO, a, p]);
  await send('customers/redact', { shop_domain: S1, customer: { id: 7 } });
  assert.equal(await one('select from_prospect_id from affiliates'), null);
  assert.deepEqual((await q('select affiliate_id, prospect_id from affiliate_access_tokens')), [{ affiliate_id: a, prospect_id: null }]);
});

const seedShop = async (co, shop, count, prefix = 'c') => {
  for (let i = 0; i < count; i += 1) {
    const e = `${prefix}${i % Math.ceil(count / 2)}@example.com`;   // two orders each, so a person spans batches
    await order(co, shop, `${prefix}${i}`, `${i}`, e, 'Some One');
  }
  for (let i = 0; i < Math.ceil(count / 2); i += 1) { await customer(co, shop, `${i}`, `${prefix}${i}@example.com`, 'Some One'); await copies(co, `${prefix}${i}@example.com`, 'Some One'); }
};
const emptied = async (co, shop) => {
  assert.equal(await people(co, shop), 0, 'orders');
  for (const t of ['shopify_customers', 'company_customer_profiles', 'affiliate_customer_social']) assert.equal(await n(t, co), 0, t);
  assert.equal(await one(`select count(*)::int from affiliate_prospects where company_entity_id=$1 and (source='customer' or customer_match_key is not null)`, [co]), 0);
};

await test('shop/redact erases the store in batches and keeps its order figures', async () => {
  const c = await connect(CO, S1, { active: false });
  await seedShop(CO, S1, 9); await prospect(CO, 'c1@example.com', 'customer');
  // Copies whose order was blanked before this existed: no key leads to them.
  await copies(CO, 'left@example.com', 'Left Over'); await prospect(CO, 'left@example.com', 'customer'); await prospect(CO, null, 'serp', 'left@example.com');
  let steps = 0;
  for (;;) { const s = await one('select shopify_redact_shop_step($1, 2)', [S1]); steps += 1; if (s.done) break; assert.ok(steps < 50, 'never finishes'); }
  assert.ok(steps > 2); await emptied(CO, S1);
  assert.equal(await one('select count(*)::int from shopify_orders'), 9, 'order rows and figures are kept: an open retention question');
  const r = await send('shop/redact', { shop_id: 1, shop_domain: S1 });
  assert.equal(last(r).status, 'redacted');
  assert.deepEqual(await q('select access_token, refresh_token, is_active from shopify_connections where id=$1', [c]), [{ access_token: null, refresh_token: null, is_active: false }]);
});

await test('a step for one company leaves the same store in another alone', async () => {
  await connect(CO, S1, { active: false }); await connect(CO2, S1, { active: false }); await seedShop(CO, S1, 4, 'k'); await seedShop(CO2, S1, 4, 'g');
  assert.equal((await one('select shopify_redact_shop_step($1, 500, $2)', [S1, CO])).done, true);
  await emptied(CO, S1); assert.equal(await people(CO2, S1), 4); assert.equal(await n('shopify_customers', CO2), 2);
});
await test('a shop/redact that runs out of time says so, and the retry finishes it', async () => {
  await connect(CO, S1, { active: false });
  await q(`insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_id, customer_email) select $1, $2, g::text, g::text, g || '@example.com' from generate_series(1, 1200) g`, [CO, S1]);
  const cut = await send('shop/redact', { shop_domain: S1 }, { opts: { answerWithinMs: 0, backgroundMs: 0 } });
  assert.equal(cut.status, 503, 'not a 200 while rows are left'); assert.equal(last(cut).status, 'in_progress'); assert.equal(last(cut).handled_at, null);
  assert.ok(await people(CO, S1) > 0);
  const again = await send('shop/redact', { shop_domain: S1 });
  assert.equal(again.status, 200); assert.equal(last(again).status, 'redacted'); assert.equal(await people(CO, S1), 0);
});
await test('what is left after the answer goes on in the background and is logged', async () => {
  await connect(CO, S1, { active: false });
  await q(`insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_id) select $1, $2, g::text, g::text from generate_series(1, 1200) g`, [CO, S1]);
  const r = await send('shop/redact', { shop_domain: S1 }, { opts: { answerWithinMs: 0 } });
  assert.equal(r.status, 503); assert.deepEqual(r.logs.map((l) => l.status), ['in_progress', 'redacted']); assert.equal(await people(CO, S1), 0);
});

await test('an erased store cannot be refilled by a running sync, until it is installed again', async () => {
  const c = await connect(CO, S1, { active: false }); await connect(CO2, S1, { authorized: at(-1) }); await seedShop(CO, S1, 4);
  await send('shop/redact', { shop_domain: S1 }, { triggered: at(0) });
  await order(CO, S1, 500, '5', 'late@example.com', 'Late Row'); await customer(CO, S1, '5', 'late@example.com', 'Late Row');
  await emptied(CO, S1); assert.equal(await one(`select count(*)::int from shopify_orders where order_id='500'`), 1);
  await order(CO2, S1, 501, '5', 'x@example.com', 'Kept Row'); assert.equal(await people(CO2, S1), 1, 'the company still connected is not fenced');
  await q(`update shopify_connections set is_active=true, access_token='new', scopes_checked_at=now() where id=$1`, [c]);
  await order(CO, S1, 502, '6', 'new@example.com', 'New Row'); assert.equal(await people(CO, S1), 1);
});
await test('removing a store that was erased once and came back keeps its new customers', async () => {
  const c = await connect(CO, S1, { active: false }); await seedShop(CO, S1, 2); await send('shop/redact', { shop_domain: S1 });
  await q(`update shopify_connections set is_active=true, access_token='new', scopes_checked_at=now() where id=$1`, [c]);
  await order(CO, S1, 900, '90', 'new@example.com', 'New Row'); await customer(CO, S1, '90', 'new@example.com', 'New Row');
  await q('update shopify_orders set connection_id=$1', [c]); await q('update shopify_customers set connection_id=$1', [c]);
  await q('delete from shopify_connections where id=$1', [c]);
  assert.equal(await one(`select customer_name from shopify_orders where order_id='900'`), 'New Row');
  assert.equal(await one('select count(*)::int from shopify_customers where connection_id is null'), 1);
});
await test('an open data request survives the exit of one of two companies that hold the store', async () => {
  const c = await connect(CO, S1); await connect(CO2, S1, { app: 'legacy', auth: null });
  await send('customers/data_request', { shop_domain: S1, customer: { id: 7, email: 'ann@example.com' } });
  await q('update shopify_compliance_requests set company_entity_id=$1', [CO]); await q('update shopify_connections set is_active=false where id=$1', [c]);
  await send('shop/redact', { shop_domain: S1 });
  assert.match(JSON.stringify(await q(`select payload from shopify_compliance_requests where topic='customers/data_request'`)), /ann@/);
});
await test('each company is judged by its own connection', async () => {
  await connect(CO, S1, { app: 'legacy', auth: null }); await connect(CO2, S1, { active: false });
  await seedShop(CO, S1, 4, 'k'); await seedShop(CO2, S1, 4, 'g');
  const r = await send('shop/redact', { shop_domain: S1 });
  assert.equal(await people(CO, S1), 4, 'the company still connected through another app keeps its data');
  await emptied(CO2, S1); assert.match(last(r).note, /1 workspace/);
});
await test("a store's own app counts as live even between tokens, and a removed store is still erased", async () => {
  const c = await connect(CO, S1, { auth: 'client_credentials', app: null, token: null });
  await q(`insert into shopify_client_credentials values ($1,'i','s')`, [c]);
  await seedShop(CO, S1, 2); await seedShop(CO2, S1, 2);   // CO2 pressed Remove: rows, no connection
  await send('shop/redact', { shop_domain: S1 });
  assert.equal(await people(CO, S1), 2); assert.equal(await one('select count(*)::int from shopify_client_credentials'), 1);
  assert.equal(await people(CO2, S1), 0); assert.equal(await n('shopify_customers', CO2), 0);
});

// ── A shop/redact that arrives after the store came back ───────────────────
const kept = async (r, c) => {
  assert.equal(r.status, 200); assert.equal(last(r).status, 'kept'); assert.match(last(r).note, /installed again/);
  const [x] = await q('select is_active a, access_token t, refresh_token r, sync_enabled s from shopify_connections where id=$1', [c]);
  assert.equal(x.a, true, 'the reinstalled connection stays open'); assert.ok(x.t && x.r && x.s);
  assert.equal(await people(CO, S1), 4); assert.equal(await n('shopify_customers', CO), 2);
};
await test('uninstalled, reinstalled 20 minutes later, shop/redact 48 hours after the uninstall: kept', async () => {
  const c = await connect(CO, S1, { authorized: at(-47.6) }); await seedShop(CO, S1, 4);
  await kept(await send('shop/redact', { shop_domain: S1 }, { triggered: at(0) }), c);
});
await test('the same event delivered hours late keeps its own time', async () => {
  const c = await connect(CO, S1, { authorized: at(-47.6) }); await seedShop(CO, S1, 4);
  const r = await send('shop/redact', { shop_domain: S1 }, { triggered: at(0), now: T0 + 4 * HOUR });
  await kept(r, c); assert.equal(last(r).uninstalled_by.toISOString(), at(-48), 'and logs the uninstall, not the delivery');
});
await test('Shopify raising it days late: a token renewed since proves the app is back', async () => {
  const c = await connect(CO, S1, { authorized: at(-100), expires: at(0.5) }); await seedShop(CO, S1, 4);
  await kept(await send('shop/redact', { shop_domain: S1 }, { triggered: at(0) }), c);
});
await test('an install that was never followed by another is closed and erased, though its uninstall was never heard', async () => {
  const c = await connect(CO, S1, { authorized: at(-60), expires: at(-48.5) }); await seedShop(CO, S1, 4);
  const r = await send('shop/redact', { shop_domain: S1 }, { triggered: at(0) });
  assert.equal(last(r).status, 'redacted'); assert.equal(await one('select is_active from shopify_connections where id=$1', [c]), false); await emptied(CO, S1);
});
await test('reinstalled, then uninstalled again before the first event arrives: erased', async () => {
  await connect(CO, S1, { authorized: at(-40), active: false }); await seedShop(CO, S1, 4);
  await send('shop/redact', { shop_domain: S1 }, { triggered: at(0) });
  await emptied(CO, S1); assert.equal(await one('select refresh_token from shopify_connections'), null);
});
await test('reinstalled in a different workspace: the old one is erased, the new one kept', async () => {
  await connect(CO, S1, { active: false }); await connect(CO2, S1, { created: at(-47) });
  await seedShop(CO, S1, 4, 'o'); await seedShop(CO2, S1, 4, 'n');
  await send('shop/redact', { shop_domain: S1 }, { triggered: at(0) });
  await emptied(CO, S1); assert.equal(await people(CO2, S1), 4);
});
await test('a store that reconnects while its erasure is running keeps the new connection, and the erasure stops', async () => {
  const c = await connect(CO, S1, { active: false });
  await q(`insert into shopify_orders (company_entity_id, shop_domain, order_id, customer_id) select $1, $2, g::text, g::text from generate_series(1, 1200) g`, [CO, S1]);
  let once = false;
  const r = await send('shop/redact', { shop_domain: S1 }, { after: async (fn) => {
    if (fn !== 'shopify_redact_shop_step' || once) return; once = true;
    await q(`update shopify_connections set access_token='new', refresh_token='new', is_active=true, sync_enabled=true, scopes_checked_at=now() where id=$1`, [c]);
  } });
  assert.equal(await people(CO, S1), 700, 'one batch had committed; nothing after the reconnect is erased');
  assert.equal(await one('select access_token from shopify_connections'), 'new'); assert.equal(last(r).status, 'redacted'); assert.match(last(r).note, /live connection/);
});
await test('a reconnect between the arrival and the close is not closed', async () => {
  // The close reads the row it locks, never a list read earlier.
  const c = await connect(CO, S1, { active: false });
  await q(`update shopify_connections set access_token='new', is_active=true, scopes_checked_at=now() where id=$1`, [c]);
  const out = await one(`select shopify_close_uninstalled($1,'public',$2)`, [S1, at(-48)]);
  assert.deepEqual(out, { closed: 0, reinstalled: 1 });
});
await test('what counts as a new grant: first connect, reopen, new token with its scopes; not a renewal or a Re-test', async () => {
  const c = await connect(CO, S1);
  const stamp = () => one('select authorized_at from shopify_connections where id=$1', [c]);
  const t = await stamp();
  await q(`update shopify_connections set access_token='renewed' where id=$1`, [c]); assert.deepEqual(await stamp(), t, 'renewal');
  await q(`update shopify_connections set scopes_checked_at=now() where id=$1`, [c]); assert.deepEqual(await stamp(), t, 'Re-test');
  await q(`update shopify_connections set access_token='granted', scopes_checked_at=now() + interval '1 second' where id=$1`, [c]);
  assert.ok(await stamp() > t, 'a reinstall SILO never saw leave');
});
// ── app/uninstalled, on time and late ──────────────────────────────────────
const paying = (co) => q(`insert into shopify_app_subscriptions (company_entity_id, shop_domain, status) values ($1,$2,'ACTIVE')`, [co, S1]);
const mirror = () => one('select status from shopify_app_subscriptions');
const link = async (c) => (await q('select is_active a, sync_enabled s, access_token t, refresh_token r from shopify_connections where id=$1', [c]))[0];
await test('app/uninstalled on time cancels the plan, closes the connection and drops its tokens', async () => {
  const c = await connect(CO, S1); await paying(CO);
  const r = await uninstall({ triggered: at(0) });
  assert.deepEqual([r.status, r.body.handled, r.body.connections_closed], [200, true, 1]);
  assert.equal(await mirror(), 'CANCELLED'); assert.deepEqual(await link(c), { a: false, s: false, t: null, r: null });
  assert.equal((await uninstall({ triggered: at(0) })).status, 200, 'a repeat is harmless');
});
await test('app/uninstalled with no time on it is treated as happening now', async () => {
  const c = await connect(CO, S1); await paying(CO);
  await uninstall(); assert.equal(await mirror(), 'CANCELLED'); assert.equal((await link(c)).a, false);
});
await test('app/uninstalled arriving after a reinstall leaves the new connection and its plan alone', async () => {
  const c = await connect(CO, S1, { authorized: at(-1) }); await paying(CO);
  const r = await uninstall({ triggered: at(-1.2) });
  assert.deepEqual([r.status, r.body.handled, r.body.reason, r.body.connections_closed], [200, false, 'reinstalled_since', 0]);
  assert.equal(await mirror(), 'ACTIVE'); assert.deepEqual(await link(c), { a: true, s: true, t: 't', r: 'r' });
});
await test("app/uninstalled after a reinstall into another workspace closes the old one only", async () => {
  const c = await connect(CO, S1); const d = await connect(CO2, S1, { created: at(-1) }); await paying(CO2);
  await uninstall({ triggered: at(-1.2) });
  assert.equal((await link(c)).a, false); assert.equal((await link(d)).a, true); assert.equal(await mirror(), 'ACTIVE');
});
await test("removing another app of ours, or a store's own app, touches neither the plan nor the connection", async () => {
  const c = await connect(CO, S1); await paying(CO);
  const r = await uninstall({ triggered: at(0), secret: LEGACY });
  assert.equal(r.body.reason, 'not_the_public_app'); assert.equal(await mirror(), 'ACTIVE'); assert.equal((await link(c)).a, true);
});
await test('app/uninstalled that cannot be written is sent again, and an unsigned one is refused', async () => {
  const c = await connect(CO, S1); await paying(CO);
  assert.equal((await uninstall({ fail: 'shopify_app_uninstalled' })).status, 503);
  assert.equal((await uninstall({ secret: 'nope' })).status, 401); assert.equal((await link(c)).a, true);
});

await test('only a time Shopify gave is recorded as the uninstall; a guess still closes', async () => {
  for (const triggered of [undefined, 'soon', new Date(Date.now() + HOUR).toISOString()]) {
    await wipe(); const c = await connect(CO, S1); await paying(CO);
    assert.equal((await uninstall({ triggered })).status, 200); assert.equal((await link(c)).a, false);
    assert.equal(await one('select count(*)::int from noted'), 0, String(triggered));
    const r = await send('shop/redact', { shop_domain: S1 }, { triggered }); assert.equal(r.status, 200); assert.equal(last(r).uninstalled_by, null, String(triggered));
  }
  await uninstall({ triggered: at(-1) }); const [x] = await q('select * from noted'); assert.equal(x.shop, S1); assert.equal(x.left_at.toISOString(), at(-1));
  assert.equal((await uninstall({ triggered: at(-1), fail: 'store_deletion_note_uninstall' })).status, 503, 'sent again');
});

await test('the uninstall time: a retry keeps it, and a missing, bad or future one reads as now', () => {
  const now = Date.parse('2026-06-10T00:00:00Z');
  assert.equal(mod.uninstalledBy('2026-06-09T20:00:00.123456789Z', now), '2026-06-07T20:00:00.123Z');
  for (const v of [null, 'soon', '2027-01-01T00:00:00Z']) assert.equal(mod.uninstalledBy(v, now), '2026-06-08T00:00:00.000Z');
});

await test('customers/data_request waits for a person and says where to look', async () => {
  await fullPerson();
  const r = await send('customers/data_request', { shop_domain: S1, orders_requested: [101, 102], customer: { email: 'ann@example.com' }, data_request: { id: 1 } });
  assert.equal(r.status, 200); assert.equal(last(r).status, 'needs_response'); assert.equal(last(r).handled_at, null);
  assert.match(last(r).note, /phone/); assert.match(last(r).note, /Redo/); assert.match(last(r).note, /2 order\(s\)/); assert.match(last(r).note, /no customer id/);
  assert.equal(await people(CO, S1), 3, 'nothing is erased');
});
await test('an unsigned request reads and writes nothing; a failure is logged and sent again', async () => {
  await fullPerson();
  const bad = await send('customers/redact', { shop_domain: S1, customer: { id: 7 } }, { sig: 'nope' });
  assert.equal(bad.status, 401); assert.equal(bad.logs.length, 0); assert.equal(await people(CO, S1), 3);
  for (const [topic, fail] of [['customers/redact', 'shopify_redact_customer'], ['shop/redact', 'shopify_redact_shop_step'], ['shop/redact', 'shopify_close_uninstalled']]) {
    const r = await send(topic, { shop_domain: S1, customer: { id: 7 } }, { fail });
    assert.equal(r.status, 500, fail); assert.equal(last(r).status, 'error'); assert.equal(last(r).handled_at, null);
  }
  assert.equal((await send('orders/create', { shop_domain: S1 })).status, 200);
});
await test('only the service role can run any of it', async () => {
  const rows = await q(`select p.proname f, r.rolname r, has_function_privilege(r.rolname, p.oid, 'execute') ok from pg_proc p cross join (values ('anon'),('authenticated'),('service_role')) r(rolname)
    where p.proname in ('shopify_redact_customer','shopify_redact_shop_step','shopify_close_uninstalled','shopify_app_uninstalled','shopify_settle_redacted_customers','shopify_drop_customer_prospects')`);
  assert.equal(rows.length, 18);
  for (const x of rows) assert.equal(x.ok, x.r === 'service_role' && !/settle|drop/.test(x.f), `${x.r} ${x.f}`);
});
await test('members may read when a store was authorized, and never the fences', async () => {
  assert.equal(await one(`select has_column_privilege('authenticated', 'shopify_connections', 'authorized_at', 'select')`), true);
  assert.equal(await one(`select has_table_privilege('authenticated', 'shopify_redaction_fences', 'select')`), false);
});
await test('the verify fragment reads ok', async () => {
  assert.equal((await q(await read('supabase/verify_v2_schema.d/shopify_privacy_redaction.sql')))[0].result, 'ok applied');
});
console.log(`\n${passed} passed`);
