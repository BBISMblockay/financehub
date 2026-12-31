// Shared by the store data deletion tests: the database and the two-connection one.
// Names and keys as in production (pg_attribute / pg_constraint, 2026-12-31).
export const BY_SHOP = ['affiliate_attributions', 'affiliate_code_shops', 'inventory_on_hand', 'products_master', 'sales_by_day', 'shopify_app_subscriptions',
  'shopify_collection_products', 'shopify_collection_sync_runs', 'shopify_collections', 'shopify_customer_metrics_daily', 'shopify_customers',
  'shopify_discount_codes_daily', 'shopify_draft_orders', 'shopify_landing_pages_daily', 'shopify_oauth_states', 'shopify_order_lines', 'shopify_orders',
  'shopify_payouts', 'shopify_product_skus', 'shopify_sessions_daily', 'shopify_shop_domains', 'silo_orders_day'];
export const BY_CONNECTION = ['shopify_attribution_components', 'shopify_attribution_coverage', 'shopify_attribution_days', 'shopify_attribution_orders',
  'shopify_attribution_orders_staged', 'shopify_client_credentials', 'shopify_live_refresh_days', 'shopify_live_state', 'shopify_location_mappings', 'sync_jobs'];
export const KEPT_LINKS = ['shopify_orders', 'shopify_order_lines', 'shopify_payouts', 'shopify_draft_orders', 'shopify_customers'];
export const SCHEMA = `
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('test.role', true), '') $$;
grant usage on schema auth to anon, authenticated, service_role;
create table platform_admins(user_id uuid primary key);
create function is_platform_admin() returns boolean language sql stable security definer as $$ select exists (select 1 from public.platform_admins where user_id = auth.uid()) $$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create function refresh_chat_schema_catalog() returns void language sql as $$ select $$;
create table entities(id uuid primary key);
create table integration_bootstrap_jobs(connection_id uuid); create table integration_feed_health(connection_id uuid);
create table shopify_connections(id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, shop_domain text not null, is_active boolean not null default true,
  created_at timestamptz not null default now(), reopened_at timestamptz, authorized_at timestamptz, auth_method text, oauth_app text, token_expires_at timestamptz);
create function shopify_app_subscription_upsert(p_shop_domain text, p_status text, p_raw jsonb) returns jsonb language sql as $$ select '{"applied":true}'::jsonb $$;
create table shopify_compliance_requests(id uuid primary key default gen_random_uuid(), received_at timestamptz not null default now(), topic text not null, shop_domain text, company_entity_id uuid, uninstalled_by timestamptz);
create table shopify_install_states(shop_domain text); create table shopify_pending_installs(shop_domain text);
create table product_cost_cache(company_entity_id uuid not null, sku text, shopify_shop_domain text);
create table shopify_webhook_events(company_entity_id uuid, shop_domain text, connection_id uuid references shopify_connections(id) on delete cascade);
create table affiliate_commission_ledger(id bigint generated always as identity primary key, attribution_id bigint);
create function affiliate_ledger_append_only() returns trigger language plpgsql as $$ begin raise exception 'append-only'; end $$;
create trigger affiliate_ledger_append_only_trg before update or delete on affiliate_commission_ledger for each row execute function affiliate_ledger_append_only();
${BY_SHOP.map((t) => `create table ${t}(id bigint generated always as identity primary key, company_entity_id uuid not null, shop_domain text not null${{ sales_by_day: ", source text default 'shopify_api'", products_master: ', sku text, notes text', shopify_product_skus: ', sku text, last_seen_at timestamptz' }[t] ?? ''});`).join('\n')}
${KEPT_LINKS.map((t) => `alter table ${t} add connection_id uuid references shopify_connections(id) on delete set null;`).join('\n')}
alter table affiliate_commission_ledger add foreign key (attribution_id) references affiliate_attributions(id) on delete set null;
${BY_CONNECTION.map((t) => `create table ${t}(connection_id uuid references shopify_connections(id) on delete ${t === 'sync_jobs' ? 'set null' : 'cascade'});`).join('\n')}
create table company_customer_profiles(company_entity_id uuid);
-- Stands in for 20261230220000, whose own test proves the erasure.
create function shopify_redaction_writer() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock_shared(hashtext('shopify_privacy_redaction')); return null; end $$;
create function shopify_close_uninstalled(p_shop text, p_app text, p_uninstalled_by timestamptz) returns jsonb language plpgsql as $$ begin
  update shopify_connections set is_active = false where shop_domain = p_shop and coalesce(oauth_app, 'legacy') = p_app and greatest(authorized_at, reopened_at, created_at) <= p_uninstalled_by; return '{}'; end $$;
create function shopify_redaction_lock() returns void language plpgsql as $$ begin perform set_config('lock_timeout', '2s', true); perform pg_advisory_xact_lock(hashtext('shopify_privacy_redaction')); end $$;
create function shopify_redact_shop_step(p_shop text, p_limit integer, p_company uuid) returns jsonb language plpgsql as $$
declare n integer; begin
  delete from company_customer_profiles p where p.company_entity_id = p_company;
  delete from shopify_customers where id in (select id from shopify_customers where company_entity_id = p_company and shop_domain = p_shop limit p_limit);
  get diagnostics n = row_count; return jsonb_build_object('rows', n, 'done', n < p_limit); end $$;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
`;
