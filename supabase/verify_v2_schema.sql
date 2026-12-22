-- 0. Attribution scheduling state is deliberately service-only.
select 'shopify_attribution_coverage service-only state' as check_name,
 case when c.relrowsecurity
 and not has_table_privilege('anon',c.oid,'SELECT')
 and not has_table_privilege('authenticated',c.oid,'SELECT')
 and not has_table_privilege('authenticated',c.oid,'INSERT')
 and has_table_privilege('service_role',c.oid,'INSERT,UPDATE,SELECT')
 then 'ok' else 'MISSING' end as status
from (values(to_regclass('public.shopify_attribution_coverage'))) t(oid)
left join pg_class c on c.oid=t.oid;
select 'shopify_attribution_coverage history cursor' as check_name,
 case when exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='shopify_attribution_coverage' and column_name='history_day')
 then 'ok' else 'MISSING' end as status;
-- =============================================================================
-- SILO schema check (run in Supabase SQL Editor after migrations)
-- All "ok" rows should show status = 'ok'. Anything "missing" needs apply SQL.
-- =============================================================================

-- 1. Core tables, views, functions
with expected as (
  select * from (values
    ('table',   'factories'),
    ('table',   'po_headers'),
    ('table',   'po_lines'),
    ('table',   'po_costing'),
    ('table',   'po_costing_lines'),
    ('view',    'v_po_header_summary'),
    ('view',    'v_po_costing_summary'),
    ('view',    'v_po_sku_prior_cost'),
    ('routine', 'generate_next_po_name'),
    ('routine', 'next_location_id'),
    ('routine', 'po_builder_can_write'),
    ('routine', 'po_costing_can_write')
  ) as t(kind, name)
),
found as (
  select 'table' as kind, c.relname as name
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'v')
  union all
  select 'view', c.relname
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'v'
  union all
  select 'routine', proname
  from pg_proc
  join pg_namespace n on n.oid = pg_proc.pronamespace
  where n.nspname = 'public'
)
select
  e.kind,
  e.name,
  case when f.name is not null then 'ok' else 'MISSING — run supabase/apply_all_post_merge.sql' end as status
from expected e
left join found f on f.kind = e.kind and f.name = e.name
order by e.kind, e.name;

-- 2. Profile policies (needed for /v2/profile.html)
select
  want.polname as policy_name,
  case when pol.policyname is not null then 'ok' else 'MISSING — run section 3 in apply_all_post_merge.sql' end as status
-- Renamed by 20260913054723: profiles_select_own/profiles_update_own were
-- replaced by the company-scoped read policy and the self-only write policy.
from (values ('profiles_select_active_company'), ('profiles_update_self')) as want(polname)
left join pg_policies pol
  on pol.schemaname = 'public'
 and pol.tablename = 'profiles'
 and pol.policyname = want.polname;

-- 3. Launch comment author columns (migrations 20260603120000 + 20260603130000)
select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run launch_comments_author migrations' end as status
from (values ('user_id'), ('author_name'), ('author_email')) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'launch_comments'
 and col.column_name = want.column_name;

-- 4. Product tracker table (migration 20260604000000)
select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run section 12 in apply_all_post_merge.sql' end as status
from (values ('id'),('product_title'),('launch_id'),('photo_complete'),('is_live')) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'product_tracker'
 and col.column_name = want.column_name;

-- 5. Payment requests legacy import columns (migration 20260609000000)
select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run 20260609000000_payment_requests_legacy_import.sql' end as status
from (values ('legacy_source'), ('legacy_url'), ('legacy_external_id'), ('imported_at')) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'payment_requests'
 and col.column_name = want.column_name;

-- 6. Insert stamp (migration 20260616060000)
select
  want.name,
  case when f.proname is not null then 'ok' else 'MISSING — run 20260616060000_stamp_company_entity_id_on_insert.sql' end as status
from (values ('stamp_company_entity_id'), ('attach_stamp_company_entity_id_triggers')) as want(name)
left join pg_proc f
  on f.proname = want.name
left join pg_namespace n on n.oid = f.pronamespace and n.nspname = 'public';

-- An ANTI-JOIN, not a count comparison. The previous version compared a COUNT
-- of triggers against a COUNT of required tables, and the two were counted
-- over different sets: the denominator excluded seven tables while the
-- numerator counted triggers on all of them. Five of those seven -- the four
-- plaid_* and finance_audit_events -- do carry the trigger, so the numerator
-- sat five ahead permanently and one through five required tables could lose
-- their trigger with this still reading 'ok'. Measured on production
-- 2026-09-20: 169 vs 164, slack 5. That is why 20260919140000's SIX missing
-- tables were caught and five would not have been -- a check that only fires
-- past a threshold of six is credited as coverage it does not provide.
--
-- Each required table is now tested on its own, and the failure NAMES them,
-- because "MISSING" with no list sends the next person to count triggers by
-- hand. The binding is checked too, not just the name: a trigger called
-- stamp_company_entity_id that points somewhere else is exactly what a
-- name-only test waves through.
with required as (
  select c.table_name
  from information_schema.columns c
  join information_schema.tables t
    on t.table_schema = c.table_schema and t.table_name = c.table_name
  where c.table_schema = 'public'
    and c.column_name = 'company_entity_id'
    and t.table_type = 'BASE TABLE'
    -- Service-owned finance records require explicit NOT NULL companies.
    -- This set is deliberately WIDER than attach_stamp_company_entity_id_triggers()'s
    -- own exclusions (which are only inventory_on_hand / sales_by_day): the
    -- helper still maintains a trigger on these five if one goes missing, this
    -- check simply does not require it. Unifying the two sets would either
    -- stop maintaining them or start requiring them -- a decision about
    -- service-owned finance records, not a tidy-up.
    and c.table_name not in ('inventory_on_hand','sales_by_day','plaid_connections','plaid_connection_secrets','plaid_accounts','plaid_sync_exceptions','finance_audit_events')
),
missing as (
  select r.table_name
  from required r
  where not exists (
    select 1
    from pg_trigger tg
    join pg_class cl on cl.oid = tg.tgrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public'
      and cl.relname = r.table_name
      and tg.tgname = 'stamp_company_entity_id'
      and not tg.tgisinternal
      and tg.tgfoid = 'public.stamp_company_entity_id()'::regprocedure
      -- 'O' origin (default) or 'A' always. NOT `<> 'D'`, which also accepts
      -- 'R': a replica-only trigger does not fire for ordinary application
      -- inserts, so the backstop would be off while this read 'ok'.
      and tg.tgenabled in ('O', 'A')
      -- EXACTLY ROW|BEFORE|INSERT. A bitwise `& 4` test requires INSERT
      -- without rejecting UPDATE/DELETE/TRUNCATE/INSTEAD, so BEFORE INSERT OR
      -- UPDATE would pass -- and that re-stamps a cleared company on UPDATE.
      and tg.tgtype = 7
  )
)
select
  (select count(*) from required)::int as required_tables,
  case
    when not exists (select 1 from missing) then 'ok'
    else 'MISSING — run attach_stamp_company_entity_id_triggers(); no stamp trigger on: '
         || (select string_agg(table_name, ', ' order by table_name) from missing)
  end as status;

-- 7. Shopify integration tables
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='shopify_connections') then 'ok' else 'MISSING' end as shopify_connections,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='sync_jobs') then 'ok' else 'MISSING' end as sync_jobs,
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='locations' and column_name='shopify_location_id') then 'ok' else 'MISSING' end as locations_shopify_location_id;

-- 7b. Ad platform direct-API tables (20260807000000_ad_platform_direct_api.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='ad_platform_connections') then 'ok' else 'MISSING' end as ad_platform_connections,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='ad_platform_oauth_states') then 'ok' else 'MISSING' end as ad_platform_oauth_states,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='marketing_kpis_daily') then 'ok' else 'MISSING' end as marketing_kpis_daily,
  case when not exists (select 1 from information_schema.tables where table_schema='public' and table_name='supermetrics_connections') then 'ok' else 'STILL PRESENT' end as supermetrics_connections_dropped,
  case when exists (select 1 from pg_constraint where conname='sync_jobs_job_type_check' and pg_get_constraintdef(oid) like '%google_ads_kpis%') then 'ok' else 'MISSING' end as sync_jobs_ad_platform_types,
  case when exists (select 1 from information_schema.views where table_schema='public' and table_name='v_marketing_mer_daily') then 'ok' else 'MISSING' end as v_marketing_mer_daily,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='meta_ad_performance_daily') then 'ok' else 'MISSING' end as meta_ad_performance_daily,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='meta_ad_creatives') then 'ok' else 'MISSING' end as meta_ad_creatives,
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='marketing_kpis_daily' and column_name='view_content') then 'ok' else 'MISSING' end as meta_funnel_events_columns,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='instagram_media_insights') then 'ok' else 'MISSING' end as instagram_media_insights,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='facebook_page_insights_daily') then 'ok' else 'MISSING' end as facebook_page_insights_daily,
  -- 20261026210000: the Instagram account itself, its account-level reach, and
  -- the Page's own published posts. Everything above them is per-POST or
  -- per-day; none of it named the account or showed what the Page published.
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='instagram_account_profile') then 'ok' else 'MISSING' end as instagram_account_profile,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='instagram_account_insights_daily') then 'ok' else 'MISSING' end as instagram_account_insights_daily,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='facebook_page_posts') then 'ok' else 'MISSING' end as facebook_page_posts;

-- 7d. Redo returns integration (20260812120000_redo_returns_integration.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='redo_connections') then 'ok' else 'MISSING' end as redo_connections,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='redo_returns') then 'ok' else 'MISSING' end as redo_returns,
  case when exists (select 1 from pg_indexes where schemaname='public' and tablename='redo_returns' and indexname='idx_redo_returns_company_return') then 'ok' else 'MISSING' end as redo_returns_unique_idx;

-- 7d2. QuickBooks Online integration (20260826070000_quickbooks_integration.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='quickbooks_connections') then 'ok' else 'MISSING' end as quickbooks_connections,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='quickbooks_oauth_states') then 'ok' else 'MISSING' end as quickbooks_oauth_states,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='quickbooks_accounts') then 'ok' else 'MISSING' end as quickbooks_accounts,
  case when exists (select 1 from pg_indexes where schemaname='public' and tablename='quickbooks_connections' and indexname='uq_quickbooks_connections_company_realm') then 'ok' else 'MISSING' end as quickbooks_connections_unique_idx,
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='accounting_coa_map' and column_name='qbo_account_id') then 'ok' else 'MISSING' end as coa_map_qbo_account_id,
  case when exists (select 1 from pg_policies where schemaname='public' and tablename='quickbooks_connections' and policyname='quickbooks_connections_admin_select') then 'ok' else 'MISSING' end as quickbooks_connections_admin_select,
  -- Credential-bearing table: a non-admin select policy here would expose live OAuth tokens.
  case when not exists (select 1 from pg_policies where schemaname='public' and tablename='quickbooks_connections' and policyname='quickbooks_connections_active_select') then 'ok' else 'OVERBROAD POLICY PRESENT' end as quickbooks_connections_no_broad_select;

-- 7d3. QuickBooks locations + location mapping (20260826090000_quickbooks_locations.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='quickbooks_locations') then 'ok' else 'MISSING' end as quickbooks_locations,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='accounting_location_map') then 'ok' else 'MISSING' end as accounting_location_map,
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='quickbooks_connections' and column_name='location_tracking_enabled') then 'ok' else 'MISSING' end as location_tracking_flag,
  case when exists (select 1 from pg_indexes where schemaname='public' and indexname='uq_accounting_location_map_company_tag') then 'ok' else 'MISSING' end as location_map_unique_idx;

-- 7d4. Per-location revenue/refund accounts (20260826110000_per_location_accounts.sql)
select
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='accounting_location_map' and column_name='qbo_revenue_account_id') then 'ok' else 'MISSING' end as location_revenue_account,
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='accounting_location_map' and column_name='qbo_refunds_account_id') then 'ok' else 'MISSING' end as location_refunds_account;

-- 7d5. QuickBooks reports + posting log (20260827210000_quickbooks_reports.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='quickbooks_report_runs') then 'ok' else 'MISSING' end as quickbooks_report_runs,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='quickbooks_journal_postings') then 'ok' else 'MISSING' end as quickbooks_journal_postings,
  -- The database-level double-post guard. Without it a UI disable is the only thing stopping a duplicate period.
  case when exists (select 1 from pg_indexes where schemaname='public' and indexname='uq_quickbooks_postings_active_claim' and indexdef like 'CREATE UNIQUE INDEX%' and indexdef like '%unknown%' and indexdef like '%submitting%' and indexdef like '%posted%') then 'ok' else 'MISSING' end as posting_double_post_guard;

-- 7d6. Balance sheet schedules (20260827220000_schedule_items.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='schedule_items') then 'ok' else 'MISSING' end as schedule_items,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='schedule_item_transactions') then 'ok' else 'MISSING' end as schedule_item_transactions,
  -- Stops one payment being stamped to two items, which would double-count the balance and break the tie-out.
  case when exists (select 1 from pg_indexes where schemaname='public' and indexname='uq_schedule_item_txn_once') then 'ok' else 'MISSING' end as one_stamp_per_txn,
  case when exists (select 1 from information_schema.views where table_schema='public' and table_name='schedule_item_amortization_v') then 'ok' else 'MISSING' end as amortization_view,
  case when exists (select 1 from information_schema.views where table_schema='public' and table_name='schedule_item_balances_v') then 'ok' else 'MISSING' end as balances_view,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='schedule_excluded_transactions') then 'ok' else 'MISSING' end as schedule_exclusions,
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='schedule_item_files') then 'ok' else 'MISSING' end as schedule_item_files;

-- 7e. Redo return items + customer columns (20260812130000_redo_return_items.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='redo_return_items') then 'ok' else 'MISSING' end as redo_return_items,
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='redo_returns' and column_name='customer_email') then 'ok' else 'MISSING' end as redo_returns_customer_columns;

-- 7f. SILO chat readonly query RPC (20260813180000_silo_chat_readonly_query.sql)
select
  case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'chat_run_readonly_query') then 'ok' else 'MISSING' end as chat_run_readonly_query;

-- 7g. SILO chat taught-knowledge notes (20260813210000_silo_chat_notes.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='silo_chat_notes') then 'ok' else 'MISSING' end as silo_chat_notes,
  case when exists (select 1 from information_schema.views where table_schema='public' and table_name='silo_chat_notes_v') then 'ok' else 'MISSING' end as silo_chat_notes_v,
  case when (select count(*) from pg_policies where schemaname='public' and tablename='silo_chat_notes') = 3 then 'ok' else 'MISSING' end as silo_chat_notes_policies;

-- 7h. SILO chat notes category, brand vs general (20260813220000_silo_chat_notes_category.sql)
select
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='silo_chat_notes' and column_name='category') then 'ok' else 'MISSING' end as silo_chat_notes_category,
  case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='silo_chat_notes_v' and column_name='category') then 'ok' else 'MISSING' end as silo_chat_notes_v_category;

-- 7i. SILO chat manager grants (20260813230000_silo_chat_managers.sql)
select
  case when exists (select 1 from information_schema.tables where table_schema='public' and table_name='silo_chat_managers') then 'ok' else 'MISSING' end as silo_chat_managers,
  case when exists (select 1 from information_schema.views where table_schema='public' and table_name='silo_chat_managers_v') then 'ok' else 'MISSING' end as silo_chat_managers_v,
  case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'can_manage_silo_notes') then 'ok' else 'MISSING' end as can_manage_silo_notes_fn,
  case when (select count(*) from pg_policies where schemaname='public' and tablename='silo_chat_managers') = 3 then 'ok' else 'MISSING' end as silo_chat_managers_policies;

-- 7j. Connection secrets locked to admin-tier reads (20260814000000_lock_connection_secrets_to_admin.sql)
select
  case when exists (select 1 from pg_policies where schemaname='public' and tablename='redo_connections' and policyname='redo_connections_admin_select') then 'ok' else 'MISSING' end as redo_connections_admin_select,
  case when exists (select 1 from pg_policies where schemaname='public' and tablename='ad_platform_connections' and policyname='ad_platform_connections_admin_select') then 'ok' else 'MISSING' end as ad_platform_connections_admin_select,
  case when not exists (select 1 from pg_policies where schemaname='public' and tablename='redo_connections' and policyname='redo_connections_active_select') then 'ok' else 'STALE POLICY STILL PRESENT' end as redo_connections_old_policy_gone,
  case when not exists (select 1 from pg_policies where schemaname='public' and tablename='ad_platform_connections' and policyname='ad_platform_connections_active_select') then 'ok' else 'STALE POLICY STILL PRESENT' end as ad_platform_connections_old_policy_gone;

-- 7c. Inventory MV company index (20260717190000)
select
  case when exists (select 1 from pg_indexes where schemaname='public' and tablename='inventory_on_hand_current_mv' and indexname='inventory_on_hand_current_mv_company_idx') then 'ok' else 'MISSING' end as inventory_mv_company_idx;

select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run 20260623110000_shopify_connections_schema_align.sql' end as status
from (values
  ('last_test_status'),
  ('shop_name'),
  ('shop_currency'),
  ('access_token')
) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'shopify_connections'
 and col.column_name = want.column_name;

select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run 20260623120000_shopify_connections_scopes.sql' end as status
from (values
  ('scopes_granted'),
  ('scopes_missing'),
  ('scopes_checked_at')
) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'shopify_connections'
 and col.column_name = want.column_name;

-- 8. Sales verification company scope (migration 20260624000000)
select
  want.policy_name,
  case when pol.policyname is not null then 'ok' else 'MISSING — run 20260624000000_sales_verification_company_scope.sql' end as status
from (values ('sales_by_day_active_select')) as want(policy_name)
left join pg_policies pol
  on pol.schemaname = 'public'
 and pol.tablename = 'sales_by_day'
 and pol.policyname = want.policy_name;

select
  case
    when exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'refresh_sales_verification_store_comp_summary'
        and pg_get_functiondef(p.oid) ilike '%company_entity_id%'
    ) then 'ok'
    else 'MISSING — run 20260624000000_sales_verification_company_scope.sql'
  end as refresh_sales_verification_per_company;

select
  case
    when exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'sales_verification_filtered_summary'
    ) then 'ok'
    else 'MISSING — run 20260624100000_sales_verification_filtered_summary.sql'
  end as sales_verification_filtered_summary_rpc;

select
  case
    when exists (
      select 1 from pg_views
      where schemaname = 'public' and viewname = 'sales_by_day_verification_v'
    ) then 'ok'
    else 'MISSING — run 20260629120000_shopify_sales_verification_dedupe.sql'
  end as sales_by_day_verification_view;

select
  case
    when exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'purge_better_reports_overlap'
    ) then 'ok'
    else 'MISSING — run 20260629120000_shopify_sales_verification_dedupe.sql'
  end as purge_better_reports_overlap_rpc;

select
  case
    when exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'refresh_sales_verification_store_comp_summary'
        and pg_get_functiondef(p.oid) ilike '%sales_by_day_verification_v%'
    ) then 'ok'
    else 'MISSING — run 20260629120000_shopify_sales_verification_dedupe.sql'
  end as refresh_sales_verification_deduped;

select
  case
    when exists (
      select 1 from pg_indexes
      where schemaname = 'public'
        and tablename = 'locations'
        and indexname = 'locations_company_location_code_key'
    ) then 'ok'
    else 'MISSING — run 20260630120000_locations_company_scoped_unique.sql'
  end as locations_company_scoped_unique;

select
  case
    when exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'refresh_sales_verification_store_comp_summary'
        -- The anchor is each company's own completed day since 20260924130300,
        -- before that it was the Pacific literal (20260707030000).
        and pg_get_functiondef(p.oid) ilike '%silo_company_timezone%'
        and pg_get_functiondef(p.oid) ilike '%day_date < t.today%'
    ) then 'ok'
    else 'MISSING — run 20260924130300_business_timezone_reporting.sql (the complete-day anchor, per company)'
  end as refresh_complete_day_anchor;

select
  case
    when exists (
      select 1 from information_schema.columns
      where table_schema = 'public'
        and table_name = 'product_samples'
        and column_name = 'tracker_id'
    ) then 'ok'
    else 'MISSING — run 20260708000000_product_samples_tracker_link.sql'
  end as product_samples_tracker_link;

select
  case
    when exists (
      select 1 from information_schema.tables
      where table_schema = 'public'
        and table_name = 'product_sample_tracker_links'
    ) then 'ok'
    else 'MISSING — run 20260812000000_product_sample_tracker_links.sql'
  end as product_sample_tracker_links;

select
  case
    when exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'launch_tasks'
        and column_name = 'launch_id' and is_nullable = 'YES'
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'launch_tasks'
        and column_name = 'is_private'
    ) then 'ok'
    else 'MISSING — run 20260708010000_tasks_evergreen_personal.sql'
  end as tasks_evergreen_personal;

select
  case
    when not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'launch_tasks'
        and policyname = 'launch_tasks_active_write' and cmd = 'ALL'
    ) and exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'launch_tasks'
        and policyname = 'launch_tasks_active_insert'
    ) then 'ok'
    else 'MISSING — run 20260721000000_fix_launch_tasks_private_select_leak.sql (private tasks leak to the whole company otherwise)'
  end as launch_tasks_private_select_leak_fix;

select
  case
    when exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'product_tags'
        and column_name = 'company_entity_id'
    ) and exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'product_tags'
        and policyname = 'product_tags_active_select'
    ) then 'ok'
    else 'MISSING — run 20260708020000_product_tags_company_scope.sql'
  end as product_tags_company_scope;

select
  case
    when exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'inventory_on_hand'
        and policyname = 'inventory_on_hand_active_write'
    ) and not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'inventory_on_hand'
        and policyname = 'inventory_on_hand_admin_all'
    ) then 'ok'
    else 'MISSING — run 20260708030000_inventory_on_hand_company_scope.sql'
  end as inventory_on_hand_company_scope;

select
  case
    when exists (
      select 1 from pg_attribute
      where attrelid = 'public.sales_monthly_product_type_rollup_mv'::regclass
        and attname = 'company_entity_id' and not attisdropped
    ) and not has_table_privilege('authenticated', 'public.sales_monthly_product_type_rollup_mv', 'SELECT')
    then 'ok'
    else 'MISSING — run 20260708040000 + 20260708060000'
  end as sales_rollup_mv_company_scope;

select
  case
    when exists (
      select 1 from pg_attribute
      where attrelid = 'public.sales_velocity_by_sku_location_mv'::regclass
        and attname = 'company_entity_id' and not attisdropped
    ) and not has_table_privilege('authenticated', 'public.sales_velocity_by_sku_location_mv', 'SELECT')
      and not has_table_privilege('authenticated', 'public.inventory_on_hand_current_mv', 'SELECT')
    then 'ok'
    else 'MISSING — run 20260708050000 + 20260708060000'
  end as sales_velocity_mv_company_scope;

select
  case
    when exists (
      select 1 from pg_attribute
      where attrelid = 'public.sales_velocity_by_sku_location_mv'::regclass
        and attname = 'product_name' and not attisdropped
    ) and exists (
      select 1 from pg_attribute
      where attrelid = 'public.inventory_workboard_v'::regclass
        and attname = 'product_title' and not attisdropped
    )
    then 'ok'
    else 'MISSING — run 20260821170000_sku_collision_velocity_fix.sql (product-name join key so two products sharing one SKU no longer blend sales/inventory)'
  end as sales_velocity_sku_collision_fix;

select
  case
    when exists (
      select 1 from pg_proc
      where pronamespace = 'public'::regnamespace and proname = 'product_search_rollup'
    ) and has_function_privilege('authenticated', 'public.product_search_rollup(date,date,text,text,boolean)', 'EXECUTE')
    then 'ok'
    else 'MISSING — run 20260821180000_product_search_rollup_rpc.sql (server-side rollup backing v2/bi-product-search.html)'
  end as product_search_rollup_rpc;

select
  case
    when exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'launch_task_templates'
        and policyname = 'launch_task_templates_active_select'
    ) and not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'launch_task_templates'
        and policyname = 'launch task templates read authenticated'
    ) then 'ok'
    else 'MISSING — run 20260709000000_launch_task_templates_company_scope.sql'
  end as launch_task_templates_company_scope;

select
  case
    when exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'shopify_payouts'
    ) and exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'shopify_payouts'
        and policyname = 'shopify_payouts_active_select'
    ) and exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'accounting_coa_map'
    ) and exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'accounting_sales_buckets'
    ) then 'ok'
    else 'MISSING — run 20260709010000_shopify_payouts_accounting.sql'
  end as shopify_payouts_accounting;

-- Action Items & Insights was retired 2026-09-01 (20260901030000) --
-- compute_silo_insights() and silo_insights_digest are gone on purpose. This
-- checks the RETIREMENT held, not that the feature exists: either object
-- reappearing means something (a bad merge, a stale branch re-applying old
-- migrations) resurrected a module that was deliberately removed.
select
  case
    when exists (select 1 from information_schema.tables
                  where table_schema = 'public' and table_name = 'silo_insights_digest')
      then 'UNEXPECTED — silo_insights_digest exists; Action Items was retired 2026-09-01, '
        || 'see 20260901030000_retire_silo_insights.sql'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'compute_silo_insights')
      then 'UNEXPECTED — compute_silo_insights() exists; Action Items was retired 2026-09-01, '
        || 'see 20260901030000_retire_silo_insights.sql'
    else 'ok'
  end as silo_insights_retired;

select
  case
    when (select count(*) from information_schema.tables
          where table_schema = 'public'
            and table_name in ('employees','review_templates','review_template_questions','reviews',
                               'review_answers','review_private_notes','employee_goals','review_access_tokens')) = 8
      and exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'is_exec_or_owner')
      and exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'reviews_can_manage')
      and exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'employees'
                    and policyname = 'employees_active_select')
      and not exists (select 1 from pg_policies
                      where schemaname = 'public' and tablename = 'review_access_tokens')
    then 'ok'
    else 'MISSING — run 20260713200000_performance_reviews_phase1.sql'
  end as performance_reviews_phase1;

select
  case
    when exists (select 1 from pg_policies where schemaname = 'public'
                   and tablename = 'review_templates' and policyname = 'review_templates_employee_select')
     and exists (select 1 from pg_policies where schemaname = 'public'
                   and tablename = 'review_template_questions' and policyname = 'review_template_questions_employee_select')
    then 'ok'
    else 'MISSING — run 20260714170000_reviews_employee_template_read.sql'
  end as reviews_employee_template_read;

select
  case
    when exists (
        select 1
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = 'admin_update_profile'
          and pg_get_functiondef(p.oid) ilike '%entity_memberships%')
     -- This used to also require "no active profile without a membership",
     -- which held while every account was created by a membership-granting
     -- path. Since 20260918120000 it is a legitimate state: an uninvited
     -- signup, or a founder between confirming their email and redeeming
     -- their company-creation invite. Two such founders turned this check
     -- red on every drift run from 2026-10-06. Those accounts are listed on
     -- Silo Admin (platform_list_accounts, 20261009120000) instead, and
     -- admin_update_profile no longer touches anyone outside the caller's
     -- company, so it cannot be the cause of one.
    then 'ok'
    else 'MISSING — run 20260714180000_admin_update_profile_entity_membership.sql'
  end as admin_update_profile_entity_membership;

select
  case
    when exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'handle_new_user'
          and pg_get_functiondef(p.oid) ilike '%org_name%')
     and exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'admin_list_profiles'
          and pg_get_functiondef(p.oid) ilike '%entity_memberships%')
     -- The GUARD, not the comment that used to sit above it: 20260804200000
     -- redefined admin_update_profile with the same guard and without the
     -- comment, and this check read MISSING for five weeks over a correct
     -- function (found by the first scheduled run, 2026-09-10).
     and exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'admin_update_profile'
          and pg_get_functiondef(p.oid) ilike '%em.entity_id = public.active_company_id()%'
          and pg_get_functiondef(p.oid) ilike '%not authorized%')
    then 'ok'
    else 'MISSING — run 20260714190000_new_org_signup_flow.sql'
  end as new_org_signup_flow;

select
  case
    when exists (
        select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'org_invites' and c.relkind = 'r')
     and exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'create_org_invite')
     and exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'accept_org_invite')
     and not exists (
        -- deliberately RPC-only: no policies should exist on org_invites
        select 1 from pg_policies where schemaname = 'public' and tablename = 'org_invites')
    then 'ok'
    else 'MISSING — run 20260714200000_org_invites.sql'
  end as org_invites;

select
  case
    when exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'active_membership_role')
     and exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'is_admin'
          and pg_get_functiondef(p.oid) ilike '%entity_memberships%')
     and exists (
        select 1 from pg_policies
        where schemaname = 'public' and tablename = 'payment_requests'
          and policyname = 'payment_requests_internal_update'
          and qual ilike '%active_company_id%')
    then 'ok'
    else 'MISSING — run 20260714210000_per_company_roles.sql'
  end as per_company_roles;

select
  case
    when (select count(*) from pg_trigger
          where tgname in ('stamp_created_by','stamp_changed_by') and not tgisinternal) >= 24
    then 'ok'
    else 'MISSING — run 20260714220000_stamp_created_by.sql'
  end as stamp_created_by_triggers;

select
  case
    when exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'shopify_draft_orders'
    ) and exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'shopify_draft_orders'
        and policyname = 'shopify_draft_orders_active_select'
    ) and exists (
      select 1 from pg_constraint
      where conname = 'sync_jobs_job_type_check'
        and pg_get_constraintdef(oid) ilike '%draft_orders_sync%'
    ) then 'ok'
    else 'MISSING — run 20260723150000_shopify_draft_orders.sql'
  end as shopify_draft_orders;

-- 8b. shopify_customers + marketing consent (migration 20261124020000)
select
  case
    when exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'shopify_customers'
    ) and exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'shopify_customers'
        and policyname = 'shopify_customers_active_select'
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'company_customer_profiles'
        and column_name = 'email_consent_state'
    ) and exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'refresh_company_customer_consent'
    ) and exists (
      select 1 from pg_constraint
      where conname = 'sync_jobs_job_type_check'
        and pg_get_constraintdef(oid) ilike '%customers_sync%'
    ) then 'ok'
    else 'MISSING — run 20261124020000_shopify_customer_marketing_consent.sql'
  end as shopify_customers_consent;

-- 8b2. Consent rollup in batches (migration 20261125010000). The one-statement
-- rollup is cancelled by the statement timeout for a large company, so the
-- sync calls the step function; without it the Affiliate customer list shows
-- "not checked yet" for almost everyone.
select
  case
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'refresh_company_customer_consent_step'
    ) then 'MISSING — run 20261125010000_customer_consent_batched_rollup.sql'
    when exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'company_customer_profile_state'
        and column_name = 'consent_cursor'
    ) and exists (
      select 1 from pg_indexes
      where schemaname = 'public' and indexname = 'shopify_customers_co_email_consent_cover_idx'
    ) and not has_function_privilege('authenticated', 'public.refresh_company_customer_consent_step(uuid, integer)', 'execute')
      and not has_function_privilege('anon', 'public.refresh_company_customer_consent_step(uuid, integer)', 'execute')
    then 'ok'
    else 'MISSING — run 20261125010000_customer_consent_batched_rollup.sql'
  end as customer_consent_batched_rollup;

-- 8c. Recruiting an existing customer (migration 20261124030000). The
-- identifiable constraint is checked for the EMAIL branch specifically: a
-- customer has no channel yet, so without it their prospect row cannot be
-- inserted at all and the Your Customers tab's Add to outreach fails on every
-- press.
select
  case
    when exists (
      select 1 from pg_constraint
      where conname = 'affiliate_prospects_source_check'
        and pg_get_constraintdef(oid) ilike '%customer%'
    ) and exists (
      select 1 from pg_constraint
      where conname = 'affiliate_prospects_identifiable'
        and pg_get_constraintdef(oid) ilike '%contact_email%'
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'affiliate_programs'
        and column_name = 'customer_outreach_body'
    ) and exists (
      -- The duplicate guard, checked structurally: a customer has no handle
      -- and no profile URL, so affiliate_prospects_identity keys every one of
      -- them as NULL and a unique index permits NULLs without limit. Without
      -- this index two adds of one customer make two prospects and two
      -- signup links, and no browser-side check can prevent it.
      select 1 from pg_indexes
      where schemaname = 'public' and indexname = 'affiliate_prospects_customer_identity'
        and indexdef ilike '%unique%' and indexdef ilike '%contact_email%'
        and indexdef ilike '%company_entity_id%' and indexdef ilike '%program_id%'
    ) then 'ok'
    else 'MISSING — run 20261124030000_affiliate_customer_outreach.sql'
  end as affiliate_customer_outreach;

-- 8d. Your Customers "Find their social accounts" (migration 20261124170000).
-- Checked structurally: the one-running-scan index (without it two presses
-- pay twice), the per-program customer key (without it a customer is searched
-- and paid for again on every press), and that browsers cannot read spend.
select
  case
    when exists (
      select 1 from pg_indexes
      -- Per company since 20261124210000 (8f checks which); per program before.
      where schemaname = 'public' and indexname in ('affiliate_customer_scans_one_running', 'affiliate_customer_scans_one_running_company')
        and indexdef ilike '%unique%' and indexdef ilike '%running%'
    ) and exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('public.affiliate_customer_social') and contype = 'u'
        and (pg_get_constraintdef(oid) ilike '%company_entity_id, program_id, customer_key%'
          or pg_get_constraintdef(oid) ilike 'UNIQUE (company_entity_id, customer_key)')
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'affiliate_programs' and column_name = 'customer_scan_min_followers'
    ) and exists (
      -- Browsers read progress, never spend, and write nothing. A CASE so the
      -- privilege checks run only once both tables exist.
      select 1 from pg_class c
      where c.oid = to_regclass('public.affiliate_customer_scans') and c.relrowsecurity
        and (select relrowsecurity from pg_class where oid = to_regclass('public.affiliate_customer_social'))
        and case when to_regclass('public.affiliate_customer_social') is null then false
          else not has_column_privilege('authenticated', 'public.affiliate_customer_scans', 'cost_usd', 'select')
           and not has_table_privilege('authenticated', 'public.affiliate_customer_social', 'insert') end
    ) then 'ok'
    else 'MISSING — run 20261124170000_affiliate_customer_social_scan.sql'
  end as affiliate_customer_social_scan;

-- 8e. Social finds you can trust (migration 20261124190000): the reason a
-- profile is believed to be the customer, "Not them" as a status, and the one
-- function a browser may call to set it -- never by anon.
select
  case
    when exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'affiliate_customer_social' and column_name = 'match_basis'
    ) and exists (
      select 1 from pg_constraint
      where conname = 'affiliate_customer_social_status_check' and pg_get_constraintdef(oid) ilike '%rejected%'
    ) and to_regprocedure('public.affiliate_customer_social_reject(uuid)') is not null
      and case when to_regprocedure('public.affiliate_customer_social_reject(uuid)') is null then false
        else not has_function_privilege('anon', 'public.affiliate_customer_social_reject(uuid)', 'execute') end
    then 'ok'
    else 'MISSING — run 20261124190000_affiliate_customer_social_trust.sql'
  end as affiliate_customer_social_trust;

-- 8f. The customer scan is the COMPANY's (migration 20261124210000): one
-- answer per customer per company, one running scan per company, program_id
-- not a key and nullable, a deleted program keeps the results (SET NULL, not
-- CASCADE), and reads scoped by company with no program-visibility check.
select
  case
    when exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('public.affiliate_customer_social') and contype = 'u'
        and pg_get_constraintdef(oid) ilike 'UNIQUE (company_entity_id, customer_key)'
    ) and not exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('public.affiliate_customer_social') and contype = 'u'
        and pg_get_constraintdef(oid) ilike '%program_id%'
    ) and exists (
      select 1 from pg_indexes
      where schemaname = 'public' and indexname = 'affiliate_customer_scans_one_running_company'
        and indexdef ilike '%unique%' and indexdef not ilike '%program_id%'
    ) and not exists (
      select 1 from pg_indexes where schemaname = 'public' and indexname = 'affiliate_customer_scans_one_running'
    ) and not exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name in ('affiliate_customer_social', 'affiliate_customer_scans')
        and column_name = 'program_id' and is_nullable = 'NO'
    ) and not exists (
      select 1 from pg_constraint
      where conrelid in (to_regclass('public.affiliate_customer_social'), to_regclass('public.affiliate_customer_scans'))
        and contype = 'f' and confrelid = to_regclass('public.affiliate_programs') and confdeltype <> 'n'
    ) and not exists (
      select 1 from pg_policy
      where polrelid in (to_regclass('public.affiliate_customer_social'), to_regclass('public.affiliate_customer_scans'))
        and pg_get_expr(polqual, polrelid) ilike '%affiliate_visible_program%'
    ) then 'ok'
    else 'MISSING — run 20261124210000_affiliate_customer_social_company.sql'
  end as affiliate_customer_social_company;

-- 8g. Hunt queue mode (migration 20261124230000): the queued search's task id
-- lives on the customer's row, so a later run collects instead of re-posting.
select
  case
    when (select count(*) from information_schema.columns
          where table_schema = 'public' and table_name = 'affiliate_customer_social'
            and column_name in ('serp_task_id', 'serp_task_kind', 'serp_posted_at')) = 3
     and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'affiliate_customer_social_inflight_idx')
    then 'ok'
    else 'MISSING — run 20261124230000_affiliate_customer_social_queue.sql'
  end as affiliate_customer_social_queue;

-- 8h. Find match score (migration 20261124235000): a 0-100 score on every
-- find, the 'niche' basis and the 'count' search kind.
select
  case
    when exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'affiliate_customer_social' and column_name = 'match_score')
     and exists (select 1 from pg_constraint where conname = 'affiliate_customer_social_match_basis_check'
                 and pg_get_constraintdef(oid) ilike '%niche%')
     and exists (select 1 from pg_constraint where conname = 'affiliate_customer_social_serp_task_kind'
                 and pg_get_constraintdef(oid) ilike '%count%')
    then 'ok'
    else 'MISSING — run 20261124235000_affiliate_customer_social_score.sql'
  end as affiliate_customer_social_score;

-- 9. product_tracker <-> launch_product_readiness link (migration 20260723180000)
select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run 20260723180000_link_launch_product_readiness_tracker.sql' end as status
from (values ('product_tracker_id')) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'launch_product_readiness'
 and col.column_name = want.column_name;

-- 10. products_master attributes column (migration 20260723190000)
select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run 20260723190000_products_master_legacy_tag_backfill.sql' end as status
from (values ('attributes')) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'products_master'
 and col.column_name = want.column_name;

-- 11. product_tracker expected_units column (migration 20260723200000)
select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run 20260723200000_product_tracker_expected_units.sql' end as status
from (values ('expected_units')) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'product_tracker'
 and col.column_name = want.column_name;

-- 12. launch_product_readiness factory_id link (migration 20260723210000)
select
  col.column_name,
  case when col.column_name is not null then 'ok' else 'MISSING — run 20260723210000_launch_readiness_factory_link.sql' end as status
from (values ('factory_id')) as want(column_name)
left join information_schema.columns col
  on col.table_schema = 'public'
 and col.table_name = 'launch_product_readiness'
 and col.column_name = want.column_name;

-- 14. employee_managers multi-manager roster (migration 20260804010000)
select
  case
    when exists (select 1 from information_schema.tables
                 where table_schema = 'public' and table_name = 'employee_managers')
      and exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'employee_managers'
                    and policyname = 'employee_managers_active_select')
    then 'ok'
    else 'MISSING — run 20260804010000_employee_managers_multi_manager.sql'
  end as employee_managers_multi_manager,
  -- Every employee should have at least one manager link (0 is fine on a fresh install).
  (select count(*) from public.employees e
    where not exists (select 1 from public.employee_managers em where em.employee_id = e.id)) as employees_missing_a_manager_link;

-- 13. Quick counts (0 is fine on a fresh install)
select
  (select count(*) from public.factories)            as factories,
  (select count(*) from public.po_headers)           as po_headers,
  (select count(*) from public.po_costing)           as po_costing,
  (select count(*) from public.profiles)             as profiles,
  (select count(*) from public.launch_calendar)      as launches,
  (select count(*) from public.shopify_connections)  as shopify_connections;

-- 15. ar_sync_status_v must run as its owner (security_invoker = false) or the
--     AR sync freshness banner (wholesale page + Backend Hub ops panel) silently
--     returns zero rows for every real user — job_sync_state is deny-all RLS
--     for everyone except a bypassrls role (migration 20260805030000).
select
  case
    when not exists (select 1 from pg_class where relname = 'ar_sync_status_v' and relnamespace = 'public'::regnamespace)
      then 'MISSING — ar_sync_status_v view not found'
    when exists (
      select 1 from pg_class
      where relname = 'ar_sync_status_v' and relnamespace = 'public'::regnamespace
        and 'security_invoker=true' = any(reloptions)
    ) then 'MISSING — run 20260805030000_ar_sync_status_v_restore_definer_read.sql'
    else 'ok'
  end as ar_sync_status_v_definer_read;

-- 16. default_page bootstrap (migration 20260805040000) — 0 is fine once
--     everyone has picked their own; this is just visibility, not a hard gate.
select count(*) as profiles_with_no_default_page
from public.profiles where default_page is null;

-- 17. Profile avatars (migration 20260805050000)
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='avatar_url')
      then 'MISSING — profiles.avatar_url column'
    when not exists (select 1 from storage.buckets where id='avatars' and public=true)
      then 'MISSING — avatars storage bucket'
    when (select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname like 'avatars_%') < 4
      then 'MISSING — avatars storage policies'
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='payment_requests_v' and column_name='assigned_to_avatar_url')
      then 'MISSING — payment_requests_v.assigned_to_avatar_url'
    else 'ok'
  end as profile_avatars;

-- 18. mail_items_v avatars (migration 20260805060000)
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='mail_items_v' and column_name='assigned_to_avatar_url')
      then 'MISSING — mail_items_v.assigned_to_avatar_url'
    when not exists (select 1 from pg_class where relname = 'mail_items_v' and 'security_invoker=true' = any(reloptions))
      then 'MISSING — mail_items_v security_invoker'
    else 'ok'
  end as mail_items_v_avatars;

-- 19. sales_comp_as_of RPC (migration 20260805070000)
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='sales_comp_as_of')
      then 'MISSING — run 20260805070000_sales_comp_as_of_rpc.sql'
    else 'ok'
  end as sales_comp_as_of_rpc;

-- 20. TikTok Live schedule (migration 20260807120000)
select
  case
    when to_regclass('public.live_sessions') is null
      then 'MISSING — run 20260807120000_tiktok_live_schedule.sql'
    when not exists (select 1 from pg_indexes where schemaname='public' and indexname='live_sessions_company_slot_key')
      then 'MISSING — live_sessions_company_slot_key unique index'
    when not exists (select 1 from pg_class where relname='live_sessions_v' and 'security_invoker=true' = any(reloptions))
      then 'MISSING — live_sessions_v security_invoker'
    when (select count(*) from pg_policies where schemaname='public' and tablename='live_sessions') < 4
      then 'MISSING — live_sessions RLS policies'
    when not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid where c.relname='live_sessions' and t.tgname='stamp_created_by')
      then 'MISSING — live_sessions stamp_created_by trigger'
    else 'ok'
  end as tiktok_live_schedule;

-- 21. Live schedule payroll payout (migration 20260807150000)
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_sessions' and column_name='payout_total')
      then 'MISSING — run 20260807150000_live_schedule_payroll_payout.sql'
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_sessions_v' and column_name='payout_total')
      then 'MISSING — live_sessions_v not recreated with payout columns'
    when not exists (select 1 from pg_constraint where conname='payment_requests_request_type_check'
                     and pg_get_constraintdef(oid) like '%payroll_payment%')
      then 'MISSING — payroll_payment not in payment_requests_request_type_check'
    else 'ok'
  end as live_schedule_payroll_payout;

-- 21b. Live schedule moderator payout (migration 20261029190000)
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_sessions' and column_name='moderator_name')
      then 'MISSING — run 20261029190000_live_schedule_moderator_payout.sql'
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_sessions' and column_name='moderator_payment_request_id')
      then 'MISSING — live_sessions.moderator_payment_request_id'
    -- Every guard is asserted on its DEFINITION, scoped to this table, and
    -- each clause separately: a constraint replaced by a weaker one of the
    -- same name (check (true), one pay route dropped, the ceiling removed)
    -- is exactly the failure this row exists to catch, and a name-only
    -- lookup would still read 'ok'. Each one forbids a different impossible
    -- row, and losing any single one is silent in the UI.
    when not exists (select 1 from pg_constraint
                     where conrelid = 'public.live_sessions'::regclass
                       and conname = 'live_sessions_moderator_pay_type_check'
                       and pg_get_constraintdef(oid) like '%payroll_payment%'
                       and pg_get_constraintdef(oid) like '%invoice_vendor_payment%'
                       and pg_get_constraintdef(oid) like '%moderator_name IS NOT NULL%')
      then 'MISSING — live_sessions_moderator_pay_type_check (both routes, and only with a name)'
    when not exists (select 1 from pg_constraint
                     where conrelid = 'public.live_sessions'::regclass
                       and conname = 'live_sessions_moderator_payout_check'
                       and pg_get_constraintdef(oid) like '%moderator_name IS NOT NULL%'
                       and pg_get_constraintdef(oid) like '%moderator_payout_total IS NULL%'
                       and pg_get_constraintdef(oid) like '%moderator_payment_request_id IS NULL%')
      then 'MISSING — live_sessions_moderator_payout_check (no payout without a name)'
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_sessions' and column_name='moderator_commission_split')
      then 'MISSING — live_sessions.moderator_commission_split'
    -- Two halves of one rule, each silent on its own: a share with nobody
    -- having agreed to it, and a share bigger than the slot earned.
    when not exists (select 1 from pg_constraint
                     where conrelid = 'public.live_sessions'::regclass
                       and conname = 'live_sessions_moderator_commission_check'
                       and pg_get_constraintdef(oid) like '%moderator_commission_split%')
      then 'MISSING — live_sessions_moderator_commission_check (split agreed)'
    when not exists (select 1 from pg_constraint
                     where conrelid = 'public.live_sessions'::regclass
                       and conname = 'live_sessions_moderator_commission_check'
                       and pg_get_constraintdef(oid) like '%<= COALESCE(commission_amount%')
      then 'MISSING — live_sessions_moderator_commission_check (share ≤ commission)'
    when not exists (select 1 from pg_constraint
                     where conrelid = 'public.live_sessions'::regclass
                       and conname = 'live_sessions_moderator_not_self_check'
                       and pg_get_constraintdef(oid) like '%claimed_by%')
      then 'MISSING — live_sessions_moderator_not_self_check (moderator <> claimer)'
    when not exists (select 1 from pg_constraint
                     where conrelid = 'public.live_sessions'::regclass
                       and conname = 'live_sessions_moderator_split_settled_check'
                       and pg_get_constraintdef(oid) like '%moderator_commission_amount IS NOT NULL%')
      then 'MISSING — live_sessions_moderator_split_settled_check (a finalized split has a share)'
    when not exists (select 1 from information_schema.columns where table_schema='public' and table_name='live_sessions_v' and column_name='moderator_user_email')
      then 'MISSING — live_sessions_v not recreated with the moderator columns'
    else 'ok'
  end as live_schedule_moderator_payout;

-- 22. Organization calendar (migration 20260810120000)
select
  case
    when to_regclass('public.calendar_events') is null
      then 'MISSING — run 20260810120000_org_calendar.sql'
    when (select count(*) from pg_policies where schemaname='public' and tablename='calendar_events') < 4
      then 'MISSING — calendar_events RLS policies'
    when not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid where c.relname='calendar_events' and t.tgname='stamp_created_by')
      then 'MISSING — calendar_events stamp_created_by trigger'
    when not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid where c.relname='calendar_events' and t.tgname='stamp_company_entity_id')
      then 'MISSING — calendar_events stamp_company_entity_id trigger'
    when to_regclass('public.calendar_events_v') is null
      then 'MISSING — calendar_events_v view'
    when not exists (select 1 from pg_class where relname='calendar_events_v' and 'security_invoker=true' = any(reloptions))
      then 'MISSING — calendar_events_v security_invoker'
    when not exists (select 1 from pg_indexes where schemaname='public' and indexname='calendar_events_company_start_idx')
      then 'MISSING — calendar_events_company_start_idx'
    when not exists (select 1 from pg_indexes where schemaname='public' and indexname='payment_requests_company_due_idx')
      then 'MISSING — org-calendar source date indexes'
    else 'ok'
  end as org_calendar;

-- 22. Launch release brief — approved copy / creatives (migration 20260817180000)
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_calendar'
                       and column_name='approved_copy')
      then 'MISSING — run 20260817180000_launch_calendar_approved_copy_creatives.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_calendar'
                       and column_name='approved_creatives')
      then 'MISSING — launch_calendar.approved_creatives'
    else 'ok'
  end as launch_approved_copy_creatives;

-- 23. Sample notifications (migration 20260817190000)
select
  case
    when not exists (select 1 from pg_proc where proname = 'notify_sample_events')
      then 'MISSING — run 20260817190000_sample_notifications.sql'
    when not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                     where c.relname='product_samples' and t.tgname='trg_sample_notify')
      then 'MISSING — trg_sample_notify trigger'
    else 'ok'
  end as sample_notifications;

-- 24. Product samples request_source (migration 20260817200000)
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_samples'
                       and column_name='request_source')
      then 'MISSING — run 20260817200000_product_samples_request_source.sql'
    else 'ok'
  end as product_samples_request_source;

-- 25. Shopify order-level analytics (migration 20260817210000)
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shopify_orders')
      then 'MISSING — run 20260817210000_shopify_order_level_analytics.sql'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shopify_order_lines')
      then 'MISSING — shopify_order_lines'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shopify_channel_map')
      then 'MISSING — shopify_channel_map'
    -- 20261203081500. Attribution reads these three: without them the
    -- catalog load throws and every attribution surface goes blank.
    when (select count(*) from information_schema.columns
           where table_schema='public' and table_name='shopify_channel_map'
             and column_name in ('commerce_channel','credit_name','ad_platform')) <> 3
      then 'MISSING — run 20261203081500_shopify_channel_map_attribution.sql'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='shopify_orders'
                       and policyname='shopify_orders_active_select')
      then 'MISSING — shopify_orders RLS policy'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='shopify_orders_v')
      then 'MISSING — shopify_orders_v view'
    else 'ok'
  end as shopify_order_level_analytics;

-- 25b. Shopify order payment terms (20260930150000). shopify_orders_v must
-- carry the derived overdue fields, and payment_overdue must stay NULL when
-- terms were not returned -- a view recreated without the CASE guard would
-- report every order synced without read_payment_terms as "not overdue".
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public'
                     and table_name='shopify_orders' and column_name='payment_terms_status')
      then 'MISSING — run 20260930150000_shopify_order_payment_terms.sql'
    when not exists (select 1 from pg_constraint where conname='shopify_orders_payment_terms_status_check'
                     and conrelid='public.shopify_orders'::regclass)
      then 'MISSING — shopify_orders_payment_terms_status_check'
    when (select count(*) from information_schema.columns where table_schema='public'
          and table_name='shopify_orders_v' and column_name in ('payment_due_at','total_outstanding','payment_overdue','payment_days_overdue')) <> 4
      then 'MISSING — shopify_orders_v payment terms columns'
    when position('IS DISTINCT FROM ''present''' in pg_get_viewdef('public.shopify_orders_v'::regclass)) = 0
      then 'CRITICAL — shopify_orders_v.payment_overdue no longer returns NULL when terms were not returned'
    else 'ok'
  end as shopify_order_payment_terms;

-- 25c. Shopify order paid date (20261005130000). paid_at comes from payment
-- transactions; shopify_orders_v must carry it, and stay security_invoker.
select
  case
    when (select count(*) from information_schema.columns where table_schema='public'
          and table_name='shopify_orders' and column_name in ('paid_at','paid_at_checked_at')) <> 2
      then 'MISSING — run 20261005130000_shopify_order_paid_at.sql'
    when (select count(*) from information_schema.columns where table_schema='public'
          and table_name='shopify_orders_v' and column_name in ('paid_at','paid_at_checked_at')) <> 2
      then 'MISSING — shopify_orders_v paid_at columns'
    when not coalesce((select 'security_invoker=true' = any(reloptions) from pg_class
                       where oid = 'public.shopify_orders_v'::regclass), false)
      then 'CRITICAL — shopify_orders_v is no longer security_invoker'
    else 'ok'
  end as shopify_order_paid_at;

-- 26. Ask SILO saved reports (migration 20260818050000)
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='silo_chat_saved_reports')
      then 'MISSING — run 20260818050000_silo_chat_saved_reports.sql'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='silo_chat_saved_reports'
                       and policyname='silo_chat_saved_reports_select')
      then 'MISSING — silo_chat_saved_reports RLS policies'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='silo_chat_saved_reports_v')
      then 'MISSING — silo_chat_saved_reports_v view'
    else 'ok'
  end as silo_chat_saved_reports;

-- 27. Orders backfill job type (migration 20260818060000)
select
  case
    when not exists (select 1 from pg_constraint
                     where conname = 'sync_jobs_job_type_check'
                       and pg_get_constraintdef(oid) ilike '%orders_backfill%')
      then 'MISSING — run 20260818060000_orders_backfill_job_type.sql'
    else 'ok'
  end as orders_backfill_job_type;

-- 28. Product samples assignee + notifications (migration 20260818130000)
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_samples'
                       and column_name='assigned_to')
      then 'MISSING — run 20260818130000_product_samples_assignee_notifications.sql'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='product_samples_v')
      then 'MISSING — product_samples_v view'
    -- Since 20260910160000 the trigger is deliberately the cut-down version
    -- production runs (SAMPLE_REQUESTED / SAMPLE_RECEIVED on insert, and
    -- SAMPLE_SIZE_REQUEST for catalog photo pulls only). SAMPLE_ASSIGNED and
    -- SAMPLE_WAREHOUSE_READY are deferred to the Slack rebuild. This asserts
    -- the recorded shape, not the wider one 20260818130000 wrote.
    when not exists (
      select 1 from pg_proc p join pg_language l on l.oid = p.prolang
      where p.proname = 'notify_sample_events' and l.lanname = 'plpgsql'
        and pg_get_functiondef(p.oid) ilike '%SAMPLE_SIZE_REQUEST%'
        and pg_get_functiondef(p.oid) ilike '%new.request_source = ''catalog_photo_request''%'
    )
      then 'MISSING — notify_sample_events() is not the recorded production shape; run 20260910160000_notify_sample_events_as_deployed.sql'
    else 'ok'
  end as product_samples_assignee_notifications;

-- 29. Sample notification log (migration 20260818150000)
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='sample_notification_log')
      then 'MISSING — run 20260818150000_sample_notification_log.sql'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='sample_notification_log_v')
      then 'MISSING — sample_notification_log_v view'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='sample_notification_log'
                       and policyname='sample_notification_log_active_select')
      then 'MISSING — sample_notification_log RLS select policy'
    else 'ok'
  end as sample_notification_log;

-- 30. Sample requested vs received on insert (migration 20260818170000)
select
  case
    when not exists (
      select 1 from pg_proc p join pg_language l on l.oid = p.prolang
      where p.proname = 'notify_sample_events' and l.lanname = 'plpgsql'
        and pg_get_functiondef(p.oid) ilike '%case when coalesce(new.sample_status%'
    )
      then 'MISSING — run 20260818170000_sample_requested_vs_received_on_insert.sql'
    else 'ok'
  end as sample_requested_vs_received_on_insert;

-- 31. Sample insert no double-fire (migration 20260818180000)
select
  case
    when not exists (
      select 1 from pg_proc p join pg_language l on l.oid = p.prolang
      where p.proname = 'notify_sample_events' and l.lanname = 'plpgsql'
        and pg_get_functiondef(p.oid) ilike '%and (new.size_requests is null or btrim(new.size_requests) = '''')%'
    )
      then 'MISSING — run 20260818180000_sample_insert_no_double_fire.sql'
    else 'ok'
  end as sample_insert_no_double_fire;

-- 32. PPS / Full Run received split (migration 20260818190000)
select
  case
    when not exists (
      select 1 from pg_proc p join pg_language l on l.oid = p.prolang
      where p.proname = 'notify_sample_events' and l.lanname = 'plpgsql'
        and pg_get_functiondef(p.oid) ilike '%pps_received%'
        and pg_get_functiondef(p.oid) ilike '%full_run_received%'
    )
      then 'MISSING — run 20260818190000_sample_pps_full_run_received.sql'
    else 'ok'
  end as sample_pps_full_run_received;

-- 33. Sample received transition within family (migration 20260818200000)
-- Superseded by 20260910160000: production never ran the received-on-UPDATE
-- path and the decision is to leave it to the Slack rebuild. The check now
-- guards the opposite drift -- someone re-applying the 20260818 version by
-- hand and reintroducing a notification path nobody decided on.
select
  case
    when exists (
      select 1 from pg_proc p join pg_language l on l.oid = p.prolang
      where p.proname = 'notify_sample_events' and l.lanname = 'plpgsql'
        and pg_get_functiondef(p.oid) ilike '%SAMPLE_WAREHOUSE_READY%'
    )
      then 'UNEXPECTED — notify_sample_events() fires SAMPLE_WAREHOUSE_READY/ASSIGNED again; that is the Slack rebuild''s decision, see 20260910160000'
    else 'ok'
  end as sample_received_transition_within_family;

-- 34. Incoming shipment tracking for PO Report (migration 20260818210000)
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='incoming_shipments')
      then 'MISSING — run 20260818210000_incoming_shipment_lines.sql'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='incoming_shipment_lines')
      then 'MISSING — incoming_shipment_lines table'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='v_po_shipment_lines')
      then 'MISSING — v_po_shipment_lines view'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='incoming_shipments'
                       and policyname='incoming_shipments_active_insert')
      then 'MISSING — incoming_shipments write RLS not widened to any active company member'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='incoming_shipment_lines'
                       and policyname='incoming_shipment_lines_active_insert')
      then 'MISSING — incoming_shipment_lines RLS'
    else 'ok'
  end as incoming_shipment_tracking;

-- 34b. Who created / last changed a shipment (migration 20260923160000)
select
  case
    when (select count(*) from information_schema.columns
          where table_schema='public' and table_name in ('incoming_shipments','incoming_shipment_lines')
            and column_name in ('created_by','updated_by')) <> 4
      then 'MISSING — run 20260923160000_incoming_shipment_audit.sql'
    when (select count(*) from pg_trigger
          where tgname in ('trg_incoming_shipments_audit','trg_incoming_shipment_lines_audit') and not tgisinternal) <> 2
      then 'MISSING — shipment audit triggers'
    when (select count(*) from pg_constraint
          where contype='f' and confrelid='public.profiles'::regclass
            and conrelid in ('public.incoming_shipments'::regclass, 'public.incoming_shipment_lines'::regclass)
            and conname like '%\_by\_fkey') <> 4
      then 'MISSING — run 20260923170000_incoming_shipment_audit_fks.sql (audit columns must reference profiles)'
    else 'ok'
  end as incoming_shipment_audit;

-- 34c. Freight bookings above the shipment, and the single arrival date
--      (migration 20261028220000)
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shipment_bookings')
      then 'MISSING — run 20261028220000_shipment_bookings_and_po_arrival.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='incoming_shipments' and column_name='booking_id')
      then 'MISSING — incoming_shipments.booking_id'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='v_po_arrival')
      then 'MISSING — v_po_arrival view (plan, current ETA, variance per PO)'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='v_shipment_booking_summary')
      then 'MISSING — v_shipment_booking_summary view'
    when (select count(*) from information_schema.columns
          where table_schema='public' and table_name='v_po_incoming_summary'
            and column_name in ('current_eta','effective_arrival_date','arrival_variance_days','arrival_state','shipment_count','status_conflicts_with_shipments')) <> 6
      then 'MISSING — v_po_incoming_summary has not gained the arrival columns'
    when (select count(*) from information_schema.columns
          where table_schema='public' and table_name in ('v_po_header_summary','v_po_open_planning_lines','v_launch_po_product_lookup')
            and column_name = 'current_eta') <> 3
      then 'MISSING — one of the shared PO views has not gained current_eta'
    when not exists (select 1 from pg_trigger
                     where tgname='zz_incoming_shipments_booking_company' and not tgisinternal)
      then 'MISSING — the cross-company booking guard trigger'
    when (select count(*) from pg_policies
          where schemaname='public' and tablename='shipment_bookings') < 4
      then 'MISSING — shipment_bookings RLS policies'
    when not exists (select 1 from pg_trigger
                     where tgrelid='public.shipment_bookings'::regclass
                       and tgname='stamp_company_entity_id' and not tgisinternal)
      then 'MISSING — shipment_bookings company stamp trigger'
    when (select count(*) from public.silo_chat_saved_reports
          where id = 'c1000000-0000-4000-a000-000000000002'
            and queries_run[1] like '%effective_arrival_date%') <> 1
      then 'MISSING — the overdue PO report still measures lateness against the plan alone'
    else 'ok'
  end as shipment_bookings_and_arrival;

-- 35. factories.country (migration 20260818220000) — powers the PO Report shipment map
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='factories' and column_name='country')
      then 'MISSING — run 20260818220000_factories_country.sql'
    else 'ok'
  end as factories_country;

-- Trigram search indexes (migration 20260820130000) — Ask SILO / BI Product Search ILIKE speed
select
  case
    when not exists (select 1 from pg_extension where extname = 'pg_trgm')
      then 'MISSING — run 20260820130000_sales_by_day_trgm_search_indexes.sql (pg_trgm not installed)'
    when not exists (select 1 from pg_indexes where schemaname='public' and tablename='sales_by_day'
                       and indexname='sales_by_day_product_name_trgm_idx')
      then 'MISSING — sales_by_day_product_name_trgm_idx'
    when not exists (select 1 from pg_indexes where schemaname='public' and tablename='sales_by_day'
                       and indexname='sales_by_day_sku_trgm_idx')
      then 'MISSING — sales_by_day_sku_trgm_idx'
    else 'ok'
  end as sales_by_day_trgm_search_indexes;

-- Trigram search indexes on inventory (migration 20260820140000)
select
  case
    when not exists (select 1 from pg_indexes where schemaname='public' and tablename='inventory_on_hand'
                       and indexname='inventory_on_hand_product_title_trgm_idx')
      then 'MISSING — run 20260820140000_inventory_on_hand_trgm_search_indexes.sql'
    when not exists (select 1 from pg_indexes where schemaname='public' and tablename='inventory_on_hand'
                       and indexname='inventory_on_hand_variant_sku_trgm_idx')
      then 'MISSING — inventory_on_hand_variant_sku_trgm_idx'
    else 'ok'
  end as inventory_on_hand_trgm_search_indexes;

-- Saved reports visibility (migration 20260821090000) — My reports vs Company reports
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports'
                       and column_name='visibility')
      then 'MISSING — run 20260821090000_silo_chat_saved_reports_visibility.sql'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='silo_chat_saved_reports'
                       and policyname='silo_chat_saved_reports_select'
                       and qual like '%visibility%')
      then 'MISSING — saved-reports select policy not visibility-aware'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports_v'
                       and column_name='visibility')
      then 'MISSING — silo_chat_saved_reports_v lacks visibility column'
    else 'ok'
  end as silo_chat_saved_reports_visibility;

-- Product Concepts (migration 20260821110000) — Ask SILO's product-generation
-- branch, still gated to PRODUCT_CONCEPT_TESTERS in the silo-chat edge
-- function while it's tested.
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='product_concepts')
      then 'MISSING — run 20260821110000_product_concepts.sql'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='product_concepts'
                       and policyname='product_concepts_select')
      then 'MISSING — product_concepts RLS policies'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='product_concepts_v')
      then 'MISSING — product_concepts_v view'
    else 'ok'
  end as product_concepts;

-- Product Concepts reference images (migration 20260821130000) — reference/
-- inspiration image upload, still gated to PRODUCT_CONCEPT_TESTERS.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts'
                       and column_name='reference_image_urls')
      then 'MISSING — run 20260821130000_product_concept_images.sql'
    when not exists (select 1 from storage.buckets where id='product-concept-images')
      then 'MISSING — product-concept-images storage bucket'
    when not exists (select 1 from pg_policies
                     where schemaname='storage' and tablename='objects'
                       and policyname='product_concept_images_public_read')
      then 'MISSING — product-concept-images storage policies'
    else 'ok'
  end as product_concept_images;

-- Product Concepts PO link (migration 20260821140000) — prep column so an
-- approved concept can be connected to the PO it becomes.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts'
                       and column_name='resulting_po_header_id')
      then 'MISSING — run 20260821140000_product_concept_po_link.sql'
    else 'ok'
  end as product_concept_po_link;

-- Product Concepts full launch-plan fields (migration 20260821160000) —
-- size breakdown, channel split, launch time, marketing spend, weekly
-- revenue projection, email/SMS plan, marketing copy.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts'
                       and column_name='suggested_marketing_copy')
      then 'MISSING — run 20260821160000_product_concept_launch_plan_fields.sql'
    else 'ok'
  end as product_concept_launch_plan_fields;

-- Product Concepts collections (migration 20260821170000) — parent/child
-- grouping for multi-product releases sharing one strategic brief.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts'
                       and column_name='parent_concept_id')
      then 'MISSING — run 20260821170000_product_concept_collections.sql'
    else 'ok'
  end as product_concept_collections;

-- Product Concepts structured workflow (migration 20260825120000) —
-- structured brief columns, per-field evidence classification, and the
-- immutable revision-history table + its write trigger.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts'
                       and column_name='field_evidence')
      then 'MISSING — run 20260825120000_product_concept_structured_workflow.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts'
                       and column_name='current_revision_number')
      then 'MISSING — product_concepts.current_revision_number'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='product_concept_revisions')
      then 'MISSING — product_concept_revisions table'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='product_concept_revisions'
                       and policyname='product_concept_revisions_select')
      then 'MISSING — product_concept_revisions RLS policy'
    -- History must stay immutable: a client-writable policy here would
    -- silently defeat the "preserve prior concept work" guarantee.
    when exists (select 1 from pg_policies
                 where schemaname='public' and tablename='product_concept_revisions'
                   and cmd in ('INSERT','UPDATE','DELETE'))
      then 'UNEXPECTED — product_concept_revisions must have no client write policies'
    when not exists (select 1 from pg_trigger
                     where tgrelid='public.product_concepts'::regclass
                       and tgname='trg_product_concept_revision')
      then 'MISSING — trg_product_concept_revision trigger'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='product_concept_revisions_v')
      then 'MISSING — product_concept_revisions_v view'
    else 'ok'
  end as product_concept_structured_workflow;

-- Product Concepts phase (migration 20260825140000) — completeness axis
-- ('core_draft' | 'full_brief'), orthogonal to the status approval axis.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts'
                       and column_name='phase')
      then 'MISSING — run 20260825140000_product_concept_phase.sql'
    when not exists (select 1 from pg_constraint
                     where conrelid='public.product_concepts'::regclass
                       and conname='product_concepts_phase_check')
      then 'MISSING — product_concepts_phase_check constraint'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='product_concepts_v'
                       and column_name='phase')
      then 'MISSING — phase not exposed on product_concepts_v'
    -- The backfill suspends the revision trigger; a migration that left it
    -- disabled would silently stop recording concept history from then on.
    when not exists (select 1 from pg_trigger
                     where tgrelid='public.product_concepts'::regclass
                       and tgname='trg_product_concept_revision'
                       and tgenabled = 'O')
      then 'BROKEN — trg_product_concept_revision is disabled; concept history is not being recorded'
    else 'ok'
  end as product_concept_phase;

-- Ask SILO schema catalog + health view (migration 20260821210000)
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='silo_chat_schema_catalog')
      then 'MISSING — run 20260821210000_silo_chat_schema_catalog.sql'
    when (select count(*) from public.silo_chat_schema_catalog) = 0
      then 'MISSING — catalog empty: select refresh_chat_schema_catalog()'
    when (select jsonb_array_length(columns) from public.silo_chat_schema_catalog where relname='sales_by_day')
         is distinct from (select count(*)::int from information_schema.columns
                           where table_schema='public' and table_name='sales_by_day')
      then 'STALE — schema changed since last refresh: select refresh_chat_schema_catalog()'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='silo_chat_health_v')
      then 'MISSING — silo_chat_health_v'
    else 'ok'
  end as silo_chat_schema_catalog;

-- Trigram search indexes on shopify_order_lines (migration 20260822010000)
select
  case
    when not exists (select 1 from pg_indexes where schemaname='public' and tablename='shopify_order_lines'
                       and indexname='shopify_order_lines_title_trgm_idx')
      then 'MISSING — run 20260822010000_shopify_order_lines_trgm_indexes.sql'
    when not exists (select 1 from pg_indexes where schemaname='public' and tablename='shopify_order_lines'
                       and indexname='shopify_order_lines_sku_trgm_idx')
      then 'MISSING — shopify_order_lines_sku_trgm_idx'
    else 'ok'
  end as shopify_order_lines_trgm_search_indexes;

-- Compensation Adjustment Requests (migration 20260824000000) — Team module
-- phase 2: raise/bonus/promotion/equity requests routed to finance.
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='comp_adjustment_requests')
      then 'MISSING — run 20260824000000_comp_adjustment_requests.sql'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='comp_adjustment_request_activity')
      then 'MISSING — comp_adjustment_request_activity'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='comp_adjustment_requests_v')
      then 'MISSING — comp_adjustment_requests_v'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname='public' and p.proname='current_user_can_manage_comp_requests')
      then 'MISSING — current_user_can_manage_comp_requests()'
    else 'ok'
  end as comp_adjustment_requests;

-- Launch actuals (migration 20260826010000) — the measurement hop of
-- concept -> PO -> launch -> actuals. Also asserts the PO-side links from
-- 20260825210000, since launch_actuals_v resolves SKUs exclusively through
-- linked_po_id -> po_lines and is meaningless without them.
select
  case
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='launch_actuals_v')
      then 'MISSING — run 20260826010000_launch_actuals.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_actuals_v'
                       and column_name='sku_source')
      then 'MISSING — sku_source not exposed on launch_actuals_v'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_actuals_v'
                       and column_name='window_90d_complete')
      then 'MISSING — window completeness flags not exposed on launch_actuals_v'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_calendar'
                       and column_name='launch_end_date')
      then 'MISSING — run 20260826020000_launch_period.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_actuals_v'
                       and column_name='units_in_period')
      then 'MISSING — period measurement not exposed on launch_actuals_v'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='po_concept_links')
      then 'MISSING — run 20260825210000_concept_to_po_links.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_calendar'
                       and column_name='source_concept_id')
      then 'MISSING — launch_calendar.source_concept_id'
    else 'ok'
  end as launch_actuals;

-- Generate PO from a concept: the duplicate-PO race guard (20260930000000).
-- generated_from_concept_id plus its PARTIAL unique index is what stops two
-- concurrent "Generate PO" attempts for one concept from each creating a
-- real, duplicated PO -- see the migration for the reproduction. A dropped
-- index here silently reopens that race with no other visible symptom.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='po_headers'
                       and column_name='generated_from_concept_id')
      then 'MISSING — run 20260930000000_generate_po_from_concept_uniq.sql'
    when not exists (select 1 from pg_indexes
                     where schemaname='public' and tablename='po_headers'
                       and indexname='po_headers_generated_from_concept_uniq')
      then 'CRITICAL — po_headers_generated_from_concept_uniq index is missing: Generate PO can create duplicate purchase orders'
    when not (select indexdef ilike '%unique%' and indexdef ilike '%where%generated_from_concept_id is not null%'
              from pg_indexes
              where schemaname='public' and tablename='po_headers'
                and indexname='po_headers_generated_from_concept_uniq')
      then 'CRITICAL — po_headers_generated_from_concept_uniq is not a partial unique index on generated_from_concept_id'
    else 'ok'
  end as generate_po_from_concept_uniq;

-- generate_po_from_concept() (20260930000000) makes the PO, its lines and
-- the concept link in one transaction, so a failure cannot leave an empty PO
-- holding the concept's claim. It is SECURITY DEFINER with its own checks,
-- so the grants ARE the boundary: Supabase's default privileges hand
-- EXECUTE on a new public function to anon, which the migration revokes.
select
  case
    when to_regprocedure('public.generate_po_from_concept(uuid)') is null
      then 'MISSING — run 20260930000000_generate_po_from_concept_uniq.sql'
    when not (select prosecdef from pg_proc where oid = to_regprocedure('public.generate_po_from_concept(uuid)'))
      then 'CRITICAL — generate_po_from_concept is not SECURITY DEFINER'
    when not exists (select 1 from pg_proc
                     where oid = to_regprocedure('public.generate_po_from_concept(uuid)')
                       and array_to_string(proconfig, ',') like '%search_path=%')
      then 'CRITICAL — generate_po_from_concept has no pinned search_path'
    when has_function_privilege('anon', 'public.generate_po_from_concept(uuid)', 'execute')
      then 'CRITICAL — anon can execute generate_po_from_concept'
    when not has_function_privilege('authenticated', 'public.generate_po_from_concept(uuid)', 'execute')
      then 'MISSING — authenticated cannot execute generate_po_from_concept: Generate PO is broken'
    else 'ok'
  end as generate_po_from_concept_fn;

-- Strategy notes + unit demand coverage (20260826040000 / 20260826050000).
-- Strategy notes are how a stated human bet overrides a history-only
-- recommendation; demand coverage is the unit-based planning context.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_notes'
                       and column_name='effective_until')
      then 'MISSING — run 20260826040000_silo_chat_strategy_notes.sql'
    when not exists (select 1 from pg_constraint
                     where conrelid='public.silo_chat_notes'::regclass
                       and pg_get_constraintdef(oid) like '%strategy%')
      then 'MISSING — strategy category not allowed by silo_chat_notes check constraint'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_notes_v'
                       and column_name='is_expired')
      then 'MISSING — is_expired not exposed on silo_chat_notes_v'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='demand_coverage_by_type_v')
      then 'MISSING — run 20260826050000_demand_coverage.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='demand_coverage_by_type_v'
                       and column_name='has_sales_history')
      then 'MISSING — has_sales_history not exposed (unproven vs zero demand)'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='demand_coverage_by_type_v'
                       and column_name='momentum_pct')
      then 'MISSING — momentum_pct not exposed (the growth half of the signal)'
    else 'ok'
  end as strategy_notes_and_demand_coverage;

-- ── Marketing Explorer views (20260826060000) ─────────────────────────
-- The defined measure layer behind /v2/marketing-explorer.html. Ratio
-- metrics are computed from summed components inside these views, so a
-- caller that re-derives them from day rows gets the same answer.
select
  case
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='marketing_facts_daily_v')
      then 'MISSING — run 20260826060000_marketing_explorer_views.sql'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='marketing_campaign_summary_v')
      then 'MISSING — marketing_campaign_summary_v not created'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='marketing_daily_totals_v')
      then 'MISSING — marketing_daily_totals_v not created'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='meta_ad_performance_v')
      then 'MISSING — meta_ad_performance_v not created'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='marketing_campaign_summary_v'
                       and column_name='looks_upper_funnel')
      then 'MISSING — looks_upper_funnel not exposed (awareness campaigns would skew portfolio ROAS)'
    when exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                 where n.nspname='public'
                   and c.relname in ('marketing_facts_daily_v','marketing_campaign_summary_v',
                                     'marketing_daily_totals_v','meta_ad_performance_v')
                   and c.relkind='v'
                   and coalesce((c.reloptions::text like '%security_invoker=true%'), false) is false)
      then 'MISSING — a marketing explorer view is not security_invoker (RLS would not propagate)'
    else 'ok'
  end as marketing_explorer_views;

-- ── Launch measurability (20260826070000) ─────────────────────────────
select
  case
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='launch_measurability_v')
      then 'MISSING — run 20260826070000_launch_measurability.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_measurability_v'
                       and column_name='overlapping_launches')
      then 'MISSING — overlapping_launches not exposed (period estimates would look valid when they are not)'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_measurability_v'
                       and column_name='measurability')
      then 'MISSING — measurability not exposed'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='launch_measurability_v'
                       and c.reloptions::text like '%security_invoker=true%')
      then 'MISSING — launch_measurability_v is not security_invoker'
    else 'ok'
  end as launch_measurability;

-- ── Launch product actuals (20260826080000) ───────────────────────────
select
  case
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='launch_product_actuals_v')
      then 'MISSING — run 20260826080000_launch_product_actuals.sql'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='launch_product_sales_v')
      then 'MISSING — launch_product_sales_v not created'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_product_actuals_v'
                       and column_name='resolution_note')
      then 'MISSING — resolution_note not exposed (unmeasured launches would read as weak ones)'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_measurability_v'
                       and column_name='products_resolved')
      then 'MISSING — launch_measurability_v not updated for product-based measurement'
    else 'ok'
  end as launch_product_actuals;

-- ── Ask SILO query timeout (20260826090000) ───────────────────────────
-- Phase-2 concept grounding was being recorded as "unknown" because these
-- queries could not finish inside 10s. If this reverts, briefs go sparse
-- again and the cause is invisible unless you read the unknowns array.
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='chat_run_readonly_query')
      then 'MISSING — chat_run_readonly_query does not exist'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='chat_run_readonly_query'
                       and pg_get_functiondef(p.oid) like '%30s%')
      then 'MISSING — run 20260826100000_chat_query_timeout_30s.sql (still on the old 10s budget)'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='chat_run_readonly_query'
                   and p.prosecdef)
      then 'MISSING — chat_run_readonly_query became SECURITY DEFINER; it must stay INVOKER so RLS scopes every read'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='chat_run_readonly_query'
                       and pg_get_functiondef(p.oid) like '%limit 1000%')
      then 'MISSING — run 20260904320000_readonly_query_pagination.sql (still on the old 500-row cap, or the cap was dropped)'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='chat_run_readonly_query'
                       and p.pronargs = 2)
      then 'MISSING — chat_run_readonly_query(text) has not been replaced by the (text, p_offset) pagination overload'
    -- Caught live 2026-09-04 applying 20260904320000: every migration since
    -- 20260825030904 that recreated this function via drop+create revoked
    -- EXECUTE only from `public`, never from `anon` by name -- and Supabase's
    -- default privileges on the public schema grant EXECUTE to anon on every
    -- newly created function, so each drop+create silently reopened a hole
    -- the original migration (20260813171926) had explicitly closed
    -- (`revoke ... from public, anon`). This function runs arbitrary
    -- read-only SQL as SECURITY INVOKER; it must never depend on RLS alone
    -- to keep an unauthenticated caller out.
    when exists (select 1 from information_schema.routine_privileges
                 where routine_schema='public' and routine_name='chat_run_readonly_query'
                   and grantee='anon')
      then 'MISSING — anon can EXECUTE chat_run_readonly_query. Run: revoke all on function public.chat_run_readonly_query(text, integer) from public, anon;'
    else 'ok'
  end as chat_query_timeout;

-- ── Ask SILO read-only boundary (20260916120000) ──────────────────────
-- The SELECT/WITH check is a check on the SHAPE of the statement text, and a
-- SELECT is not a read: `select public.set_active_company(...)` is a single
-- semicolon-free SELECT that UPDATEs the column every RLS policy in SILO
-- reads. transaction_read_only=on is what makes the refusal the EXECUTOR's,
-- so it holds however the write is reached. If this reverts, nothing errors
-- and nothing looks different -- which is why it is checked here.
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='chat_run_readonly_query')
      then 'MISSING — chat_run_readonly_query does not exist'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='chat_run_readonly_query'
                       and lower(pg_get_functiondef(p.oid)) like '%set transaction read only%')
      then 'CRITICAL — chat_run_readonly_query does not enter a read-only transaction; a SELECT calling a volatile function can still write. Run 20260916120000_chat_readonly_query_read_only_txn.sql'
    -- STABLE looks like the safer declaration and is not one: SPI's
    -- non-volatile guard is per function, so a nested VOLATILE function still
    -- writes, and a non-volatile function cannot set the statement timeout at
    -- all. Measured, not assumed -- see the database test.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='chat_run_readonly_query'
                   and p.provolatile <> 'v')
      then 'CRITICAL — chat_run_readonly_query is no longer VOLATILE; it cannot set its own statement timeout, and non-volatility does not stop a nested volatile function from writing'
    else 'ok'
  end as chat_query_read_only_txn;

-- ── Read-only query identity guard (20261030100000) ───────────────────
-- Read-only transactions allow set_config, and set_config('request.jwt.claims')
-- changes auth.uid(), so without this any signed-in user could read another
-- company's rows through chat_run_readonly_query. Nothing errors if it reverts.
select
  case
    when to_regprocedure('public.silo_sql_refused_function(text)') is null
      then 'CRITICAL — silo_sql_refused_function missing. Run 20261030100000_readonly_query_refuse_identity_switch.sql'
    when public.silo_sql_refused_function('select pg_catalog.set_config(''request.jwt.claims'', ''{}'', true)') is null
      or public.silo_sql_refused_function('select query_to_xml(''x'', true, false, '''')') is null
      or public.silo_sql_refused_function('select 1 as offset_config') is not null
      then 'CRITICAL — silo_sql_refused_function no longer refuses set_config / query_to_xml, or refuses ordinary names'
    when lower(pg_get_functiondef('public.chat_run_readonly_query(text,integer)'::regprocedure)) not like '%silo_sql_refused_function(trimmed)%'
      then 'CRITICAL — chat_run_readonly_query does not call silo_sql_refused_function; a query can switch auth.uid() with set_config. Run 20261030100000'
    when has_function_privilege('anon', 'public.silo_sql_refused_function(text)', 'execute')
      or has_function_privilege('anon', 'public.chat_run_readonly_query(text,integer)', 'execute')
      then 'MISSING — anon can execute the read-only runner or its guard'
    else 'ok'
  end as readonly_query_identity_guard;

-- ── Read-only query egress guard (20261113010000) ─────────────────────
-- The same guard must also refuse the functions that make the DATABASE issue
-- an outbound request. `authenticated` holds EXECUTE on net.http_* and every
-- extensions.http* function AND USAGE on both schemas (Supabase defaults, which
-- cannot safely be revoked -- net.http_post is held by `postgres` only through
-- the bare PUBLIC ACL, and revoking it kills trg_sample_notify). So the refusal
-- list IS the boundary: without it, one SELECT through Ask SILO, a saved
-- report, a v3 tile or the developer API's `query` exfiltrates rows out of a
-- channel SILO does not log, and reaches hosts only the database can see.
-- The last two cases are the near-miss: a report that merely BUILDS a url must
-- still run, or every link column in SILO stops reporting.
select
  case
    when to_regprocedure('public.silo_sql_refused_function(text)') is null
      then 'CRITICAL — silo_sql_refused_function missing. Run 20261113010000_security_review_fixes.sql'
    when public.silo_sql_refused_function('select net.http_post(''https://x.invalid'', ''{}''::jsonb)') is null
      or public.silo_sql_refused_function('select net.http_collect_response(1)') is null
      or public.silo_sql_refused_function('select extensions.http_get(''http://169.254.169.254/'')') is null
      or public.silo_sql_refused_function('select http_post(''x'', ''y'')') is null
      or public.silo_sql_refused_function('select pg_sleep(30)') is null
      then 'CRITICAL — silo_sql_refused_function no longer refuses outbound HTTP or pg_sleep. Run 20261113010000'
    when public.silo_sql_refused_function('select ''http://shop.example/'' || handle as link from products') is not null
      or public.silo_sql_refused_function('select extensions.similarity(a, b) from t') is not null
      then 'BROKEN — the egress guard refuses an ordinary report that builds a URL, or extensions.similarity. Its pattern is too wide'
    else 'ok'
  end as readonly_query_egress_guard;

-- ── ar_sync_status_v discloses no credential (20261113010000) ─────────
-- The view is definer (check 15 above) over job_sync_state, which has no
-- company_entity_id, so there is no tenant filter to hold the line -- the
-- COLUMN LIST is the boundary. Its payload held the Google Sheets
-- publish-to-web CSV URLs that were Critical 1 of the 2026-10-14 audit, and
-- anon could read them (verified live 2026-11-12: 200, 1198 bytes). payload
-- must stay an ALLOWLIST built with jsonb_build_object, never the stored
-- column, or the next key written into that row is disclosed by default.
select
  case
    when to_regclass('public.ar_sync_status_v') is null
      then 'MISSING — ar_sync_status_v view not found'
    when pg_get_viewdef('public.ar_sync_status_v'::regclass) not ilike '%jsonb_build_object%'
      then 'CRITICAL — ar_sync_status_v passes job_sync_state.payload straight through; it holds the retired sheet URLs. Run 20261113010000'
    when pg_get_viewdef('public.ar_sync_status_v'::regclass) ilike '%sources%'
      then 'CRITICAL — ar_sync_status_v names payload.sources, the retired Google Sheets URLs'
    when has_table_privilege('anon', 'public.ar_sync_status_v', 'select')
      then 'CRITICAL — anon can read ar_sync_status_v. Run 20261113010000'
    when not has_table_privilege('authenticated', 'public.ar_sync_status_v', 'select')
      then 'BROKEN — authenticated cannot read ar_sync_status_v; the Ops panel on v2/backend.html shows Unavailable'
    when exists (select 1 from public.job_sync_state
                  where key = 'ar_google_sheets_sync' and payload ? 'sources')
      then 'MISSING — job_sync_state still stores the retired sheet URLs in payload.sources. Run 20261113010000'
    else 'ok'
  end as ar_sync_status_v_no_credentials;

-- ── Integration credentials are not selectable by the browser (20261113010000)
-- These tables carry live OAuth tokens and API keys in plaintext. Their row
-- policies admit any ADMIN of the company and is_admin_user() passes for
-- nearly every profile, so column privileges are what stops a workspace admin
-- reading their tenant's QuickBooks, Klaviyo, Google Ads, Meta and TikTok
-- credentials out of PostgREST. silo_api_exec is checked too: it owns the
-- SECURITY DEFINER silo_api_query, and it inherits from `authenticated` rather
-- than holding its own grant, so it is the MCP path's view of the same thing.
-- A column-level revoke alone is a NO-OP while a table-level SELECT grant
-- stands, so the table grant is asserted gone as well.
select
  case
    when (select count(*) from (
            select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public'
               and c.relname in ('quickbooks_connections', 'klaviyo_connections',
                                 'ad_platform_connections', 'shopify_connections')) x) < 4
      then 'MISSING — a connection table is absent'
    when exists (
      select 1
        from (values ('quickbooks_connections'), ('klaviyo_connections'),
                     ('ad_platform_connections'), ('shopify_connections')) tbl(t)
        cross join (values ('anon'), ('authenticated'), ('silo_api_exec')) rol(r)
        join information_schema.columns col
          on col.table_schema = 'public' and col.table_name = tbl.t
         and col.column_name in ('access_token', 'refresh_token', 'api_key')
       where has_column_privilege(rol.r, ('public.' || tbl.t)::regclass, col.column_name, 'select'))
      then 'CRITICAL — a browser role can SELECT a stored integration credential. Run 20261113010000'
    when exists (
      select 1 from (values ('quickbooks_connections'), ('klaviyo_connections'),
                            ('ad_platform_connections'), ('shopify_connections')) tbl(t)
       where has_table_privilege('authenticated', ('public.' || tbl.t)::regclass, 'select'))
      then 'CRITICAL — a connection table still carries a TABLE-level SELECT grant, which covers every column including the credentials'
    when exists (
      select 1 from (values ('quickbooks_connections'), ('klaviyo_connections'),
                            ('ad_platform_connections')) tbl(t)
       where not has_column_privilege('authenticated', ('public.' || tbl.t)::regclass, 'id', 'select'))
      then 'BROKEN — authenticated lost SELECT on a non-credential column; the Integrations cards will not load'
    when not has_column_privilege('service_role', 'public.quickbooks_connections', 'access_token', 'select')
      then 'BROKEN — service_role cannot read a credential; every sync and edge function stops'
    else 'ok'
  end as connection_credentials_not_browser_readable;

-- ── The ad-platform SELECT policy names a role (20261113010000) ───────
-- Its two siblings are scoped `to authenticated`; this one applied to PUBLIC,
-- so an anon request matched it and got 42501 from active_company_id() rather
-- than an empty result. Noise rather than a leak, fixed so a role-less
-- permissive policy is not left sitting next to two that name their role.
select
  case
    when not exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
                      where c.relname = 'ad_platform_connections'
                        and p.polname = 'ad_platform_connections_admin_select')
      then 'MISSING — ad_platform_connections_admin_select policy not found'
    when exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
                  where c.relname = 'ad_platform_connections'
                    and p.polname = 'ad_platform_connections_admin_select'
                    and p.polroles = '{0}')
      then 'MISSING — ad_platform_connections_admin_select applies to PUBLIC. Run 20261113010000'
    else 'ok'
  end as ad_platform_select_policy_roles;

-- ── Developer API query tool (20261030110000) ─────────────────────────
-- data:read: describe_tables (Ask SILO's catalog, never rows) and query (one
-- read-only SELECT as the person under RLS). The runner must stay owned by
-- silo_api_exec (no relations, no BYPASSRLS), read only, and behind both
-- name guards; nothing errors if any of that reverts.
select
  case
    when to_regprocedure('public.silo_api_query(text,integer,jsonb,jsonb,uuid)') is null
      or to_regprocedure('public.silo_api_describe_tables(text[],text,boolean)') is null
      or to_regprocedure('public.silo_api_refused_name(text)') is null
      then 'MISSING — run 20261030110000_developer_api_query_tool.sql, then 20261222210000_save_dashboard_from_ai.sql'
    when (select pg_get_userbyid(proowner) from pg_proc where oid = 'public.silo_api_query(text,integer,jsonb,jsonb,uuid)'::regprocedure) <> 'silo_api_exec'
      then 'CRITICAL — silo_api_query is not owned by silo_api_exec, so it may bypass RLS'
    when (select pg_get_userbyid(proowner) from pg_proc where oid = 'public.silo_api_describe_tables(text[],text,boolean)'::regprocedure) = 'silo_api_exec'
      then 'BROKEN — silo_api_describe_tables is owned by silo_api_exec and cannot read the schema catalog (its policy admits role authenticated only)'
    when lower(pg_get_functiondef('public.silo_api_query(text,integer,jsonb,jsonb,uuid)'::regprocedure)) not like '%set transaction read only%'
      then 'CRITICAL — silo_api_query no longer runs read only'
    when pg_get_functiondef('public.silo_api_query(text,integer,jsonb,jsonb,uuid)'::regprocedure) not like '%silo_sql_refused_function(v_sql)%'
      or pg_get_functiondef('public.silo_api_query(text,integer,jsonb,jsonb,uuid)'::regprocedure) not like '%silo_api_refused_name(v_sql)%'
      then 'CRITICAL — silo_api_query no longer calls both guards (set_config / hidden relations / definer functions)'
    when pg_get_functiondef('public.silo_api_query(text,integer,jsonb,jsonb,uuid)'::regprocedure) not like '%silo_api_require_scope(''data:read'')%'
      or pg_get_functiondef('public.silo_api_describe_tables(text[],text,boolean)'::regprocedure) not like '%silo_api_require_scope(''data:read'')%'
      then 'CRITICAL — the query tool no longer checks data:read'
    when public.silo_api_refused_name('select * from plaid_accounts') is null
      or public.silo_api_refused_name('select * from auth.users') is null
      or public.silo_api_refused_name('select set_active_company(null)') is null
      or public.silo_api_refused_name('select * from silo_api_grants') is null
      then 'CRITICAL — silo_api_refused_name no longer refuses a hidden relation, another schema, a definer function or silo_api_grants'
    when public.silo_api_refused_name('select count(*) from launch_tasks where company_entity_id = active_company_id()') is not null
      then 'BROKEN — silo_api_refused_name refuses an ordinary query'
    when has_function_privilege('silo_integration', 'public.silo_api_refused_name(text)', 'execute')
         and not pg_has_role('silo_integration', 'silo_api_exec', 'member')
      then 'MISSING — silo_integration can call silo_api_refused_name directly'
    when has_function_privilege('anon', 'public.silo_api_query(text,integer,jsonb,jsonb,uuid)', 'execute')
      or has_function_privilege('silo_revoked', 'public.silo_api_query(text,integer,jsonb,jsonb,uuid)', 'execute')
      or has_function_privilege('anon', 'public.silo_api_describe_tables(text[],text,boolean)', 'execute')
      then 'CRITICAL — anon or silo_revoked can reach the query tool'
    when not has_function_privilege('silo_integration', 'public.silo_api_query(text,integer,jsonb,jsonb,uuid)', 'execute')
      then 'BROKEN — silo_integration cannot run silo_api_query'
    when pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure) not like '%/rpc/silo_api_query%'
      or pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure) not like '%/rpc/silo_api_describe_tables%'
      then 'BROKEN — the path allowlist does not admit the query tool, so every call is refused'
    when pg_get_functiondef('public.silo_api_consent(text,text[])'::regprocedure) not like '%''data:read''%'
      then 'MISSING — consent does not offer data:read, so no connection can use the query tool'
    else 'ok'
  end as developer_api_query_tool;

-- ── Ask SILO request identity (20260916121000) ────────────────────────
-- Without request_id the chat page's crash-recovery path matches on question
-- TEXT, which repeats inside a conversation ("yes", "keep going") and which
-- the exec-visibility select policy does not scope to the reader -- so a
-- dropped request can recover somebody else's answer, or an earlier turn's.
-- The view carries an explicit column list, so a `create or replace` that
-- drops the column does not error; it just makes recovery silently impossible
-- again. Both halves are checked.
select
  case
    when to_regclass('public.silo_chat_audit_log') is null
      then 'MISSING — silo_chat_audit_log does not exist'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_audit_log'
                       and column_name='request_id')
      then 'MISSING — run 20260916121000_silo_chat_audit_request_id.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_audit_log_v'
                       and column_name='request_id')
      then 'CRITICAL — silo_chat_audit_log_v lost request_id; chat crash-recovery falls back to matching question text'
    when not exists (select 1 from pg_indexes
                     where schemaname='public' and tablename='silo_chat_audit_log'
                       and indexname='silo_chat_audit_log_request_idx')
      then 'MISSING — silo_chat_audit_log_request_idx is absent; recovery lookups scan the log'
    else 'ok'
  end as chat_audit_request_id;

-- ── Ask SILO deferred replies (20260928140000) ────────────────────────
-- A long answer is delivered by the page polling this table by request id.
-- Readable by the ASKER only: an exec-read or a select-everything policy here
-- would hand one person's answers (concept cards, web sources) to another.
select
  case
    when to_regclass('public.silo_chat_responses') is null
      then 'MISSING — run 20260928140000_silo_chat_responses.sql (long Ask SILO answers fall back to the audit log)'
    when not (select relrowsecurity from pg_class where oid = 'public.silo_chat_responses'::regclass)
      then 'CRITICAL — silo_chat_responses has RLS disabled'
    when exists (select 1 from pg_policy where polrelid = 'public.silo_chat_responses'::regclass
                   and polcmd in ('r','*') and pg_get_expr(polqual, polrelid) not ilike '%created_by = auth.uid()%')
      then 'CRITICAL — a silo_chat_responses read policy is wider than the asker'
    when exists (select 1 from pg_policy where polrelid = 'public.silo_chat_responses'::regclass
                   and ((polcmd in ('r','*') and pg_get_expr(polqual, polrelid) not ilike '%active_company_id()%')
                     or (polcmd in ('a','*') and coalesce(pg_get_expr(polwithcheck, polrelid), '') not ilike '%active_company_id()%')))
      then 'MISSING — run 20260928150000_silo_chat_responses_company_scope.sql (a reply asked in one company is readable from another)'
    when has_table_privilege('anon', 'public.silo_chat_responses', 'select')
      then 'CRITICAL — anon can read silo_chat_responses'
    when has_table_privilege('authenticated', 'public.silo_chat_responses', 'update')
      or has_table_privilege('authenticated', 'public.silo_chat_responses', 'delete')
      then 'CRITICAL — a client can edit or delete a delivered reply'
    else 'ok'
  end as chat_deferred_responses;

-- ── Top Sellers variance RPC (20260826120000) ─────────────────────────
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='top_sellers_type_variance')
      then 'MISSING — run 20260826120000_top_sellers_type_variance.sql'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='top_sellers_type_variance' and p.prosecdef)
      then 'MISSING — top_sellers_type_variance became SECURITY DEFINER; it must stay INVOKER so RLS scopes it to the caller''s company'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='top_sellers_type_variance'
                       and pg_get_functiondef(p.oid) like '%364%')
      then 'MISSING — the last-year window is not 364 days; 365 misaligns the weekdays and moves the number more than real demand does'
    else 'ok'
  end as top_sellers_type_variance;

-- ── Product-title sales rollup (20260826230000, materialized 20260907120000)
-- The view kept its name and columns; what changed underneath is that it now
-- reads a matview, so the tenant boundary moved from RLS to an explicit filter
-- in a definer wrapper. Both halves are asserted here, because either one
-- missing is a cross-company leak rather than a slow page:
--   * security_invoker MUST be false -- a security_invoker view over a matview
--     RAISES 42501 for every authenticated user (the demand_coverage_by_type_v
--     failure), it does not merely return fewer rows;
--   * the active_company_id() filter MUST be present -- without it the view
--     hands every company's sales to every user, since a matview has no RLS;
--   * the matview MUST NOT be granted to authenticated or anon (the global
--     `reports_runnable` check below catches the authenticated case for every
--     matview at once; this names the one this migration created).
select
  case
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='sales_by_product_title_daily_v')
      then 'MISSING — run 20260826230000_sales_by_product_title_daily.sql'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='sales_by_product_title_daily_mv'
                       and c.relkind='m')
      then 'MISSING — sales_by_product_title_daily_mv; run 20260907120000_sales_by_product_title_daily_mv.sql. '
        || 'Unmaterialized, max(day_date) over this view costs ~6.9s and the Top products report pays it on every run'
    when coalesce((select option_value from pg_options_to_table(
                     (select c.reloptions from pg_class c join pg_namespace n on n.oid=c.relnamespace
                       where n.nspname='public' and c.relname='sales_by_product_title_daily_v'))
                   where option_name='security_invoker'), 'true') <> 'false'
      then 'BROKEN — sales_by_product_title_daily_v is not security_invoker=false; it reads a matview, and as an invoker view it raises 42501 for every user'
    when not exists (select 1 from pg_views v
                     where v.schemaname='public' and v.viewname='sales_by_product_title_daily_v'
                       and v.definition like '%active_company_id()%')
      then 'BROKEN — sales_by_product_title_daily_v lost its active_company_id() filter; a matview has no RLS, so it is now showing every company''s sales to every user'
    when has_table_privilege('anon', 'public.sales_by_product_title_daily_mv', 'SELECT')
      or has_table_privilege('authenticated', 'public.sales_by_product_title_daily_mv', 'SELECT')
      then 'BROKEN — sales_by_product_title_daily_mv is granted to anon or authenticated; the matview carries no RLS, so that is every company''s sales'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='sales_by_product_title_daily_v'
                       and column_name='title_source')
      then 'MISSING — title_source dropped; unmatched SKUs would become indistinguishable from resolved ones'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='refresh_sales_by_product_title_mv')
      then 'MISSING — refresh_sales_by_product_title_mv(); the rollup would freeze at whatever the migration populated'
    when not exists (select 1 from pg_matviews m
                     where m.schemaname='public' and m.matviewname='sales_by_product_title_daily_mv'
                       and m.definition like '%shopify_product_skus%')
      then 'MISSING — the canonical title join is gone (20261104193000); products_master alone is one row per SKU across every store, '
        || 'so the title reverts to whichever store synced last and one product splits across two titles in every report'
    else 'ok'
  end as sales_by_product_title_daily_v;

-- 20261105080000: the same canonical title in products_master.product_title
-- itself -- the column the Catalog tab, PO builder, launch-calendar picker,
-- SEO Studio and the v3 report builder read. A SEPARATE check from the rollup
-- above on purpose: it is a different object, and the rollup's check is lifted
-- verbatim by scripts/tests/product-title-canonical-database.test.mjs, which
-- knows nothing of this function.
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='apply_canonical_product_titles')
      then 'MISSING — apply_canonical_product_titles() (20261105080000); products_master.product_title reverts to whichever '
        || 'store synced last, so the Catalog tab, PO builder and launch-calendar picker disagree with every report'
    when has_function_privilege('authenticated', 'public.apply_canonical_product_titles()', 'EXECUTE')
      or has_function_privilege('anon', 'public.apply_canonical_product_titles()', 'EXECUTE')
      then 'BROKEN — apply_canonical_product_titles() is executable by anon or authenticated; it is a definer function that '
        || 'writes products_master for every company'
    else 'ok'
  end as apply_canonical_product_titles;

-- ── Inventory workboard, materialized (20261012210000) ────────────────
-- The view kept its name, its 40 columns and their order; what changed
-- underneath is that it reads a matview instead of joining two wrapper views on
-- every request, so the tenant boundary moved from those wrappers' own filters
-- to an explicit filter in this definer wrapper. The checks mirror
-- sales_by_product_title_daily_v below, plus one that is specific to this view
-- and is the whole reason it needs watching:
--   * the matview is built across EVERY company (it has no caller to scope it),
--     so company_entity_id MUST be part of both velocity join keys. Without it
--     the join matches on three of the four columns of the UNIQUE index
--     sales_velocity_mv_co_loc_sku_name and one company's inventory picks up
--     another's sales. Measured when this was written: Baseballism's row count
--     goes 67,605 -> 68,931 and the second company gains 2,664 rows claiming
--     matched velocity that is not its own. That is wrong NUMBERS on the
--     inventory page and in the dead-stock report, not a slow page.
select
  case
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='inventory_workboard_mv'
                       and c.relkind='m')
      then 'MISSING — inventory_workboard_mv; run 20261012210000_inventory_workboard_matview.sql. '
        || 'Unmaterialized, /v2/inventory.html rebuilds the whole 67k-row join once per 10k-row page, ~8.6s of database time per load'
    -- pg_matviews, NOT pg_views: a materialized view does not appear in
    -- pg_views at all, and the NULL that lookup returns would make this check
    -- fire CRITICAL on a perfectly correct matview.
    --
    -- ONE CHECK PER JOIN. Counting mentions is too weak and this check used to
    -- count: the correct definition mentions the column seven times, so losing
    -- ONE of the two join predicates leaves five and a `>= 4` test still says
    -- ok -- while that branch borrows another tenant's velocity on any globally
    -- unique key, without changing the row count. Each predicate is matched on
    -- its own, accepting either operand order because pg_get_viewdef may
    -- reorder an equality and reparenthesise.
    when coalesce((select definition from pg_matviews
                   where schemaname='public' and matviewname='inventory_workboard_mv'), '')
         !~ '(t\.company_entity_id\s*=\s*i\.company_entity_id|i\.company_entity_id\s*=\s*t\.company_entity_id)'
      then 'CRITICAL — inventory_workboard_mv no longer joins the velocity matview on company_entity_id (title-match join); it is built across every company, so one tenant''s inventory is taking another tenant''s sales velocity'
    when coalesce((select definition from pg_matviews
                   where schemaname='public' and matviewname='inventory_workboard_mv'), '')
         !~ '(a\.company_entity_id\s*=\s*i\.company_entity_id|i\.company_entity_id\s*=\s*a\.company_entity_id)'
      then 'CRITICAL — inventory_workboard_mv no longer joins the velocity fallback aggregate on company_entity_id; the sku-level fallback is taking another tenant''s sales velocity'
    when coalesce((select option_value from pg_options_to_table(
                     (select c.reloptions from pg_class c join pg_namespace n on n.oid=c.relnamespace
                       where n.nspname='public' and c.relname='inventory_workboard_v'))
                   where option_name='security_invoker'), 'true') <> 'false'
      then 'BROKEN — inventory_workboard_v is not security_invoker=false; it reads a matview, and as an invoker view it raises 42501 for every user'
    when not exists (select 1 from pg_views v
                     where v.schemaname='public' and v.viewname='inventory_workboard_v'
                       and v.definition like '%active_company_id()%')
      then 'CRITICAL — inventory_workboard_v lost its active_company_id() filter; a matview has no RLS, so it is now showing every company''s inventory to every user'
    when has_table_privilege('anon', 'public.inventory_workboard_mv', 'SELECT')
      or has_table_privilege('authenticated', 'public.inventory_workboard_mv', 'SELECT')
      then 'BROKEN — inventory_workboard_mv is granted to anon or authenticated; the matview carries no RLS, so that is every company''s inventory'
    -- Joined by name through pg_class rather than written as
    -- 'public.inventory_workboard_mv'::regclass. A regclass cast of a literal
    -- is constant-folded during planning, so it raises 42P01 before the
    -- MISSING branch above can short-circuit -- i.e. the whole check would
    -- fail to run in exactly the state it exists to report.
    when not exists (select 1 from pg_index ix
                       join pg_class m on m.oid = ix.indrelid
                       join pg_namespace mn on mn.oid = m.relnamespace
                      where mn.nspname='public' and m.relname='inventory_workboard_mv'
                        and ix.indisunique)
      then 'MISSING — inventory_workboard_mv has no unique index, so REFRESH MATERIALIZED VIEW CONCURRENTLY cannot run and the nightly refresh locks the inventory page out'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='refresh_inventory_workboard_mv')
      then 'MISSING — refresh_inventory_workboard_mv(); the workboard would freeze at whatever the migration populated while inventory_on_hand_current_v moved on, and the dead-stock tie-out would go red with no sign that a refresh was the cause'
    when has_function_privilege('anon', 'public.refresh_inventory_workboard_mv()', 'EXECUTE')
      or has_function_privilege('authenticated', 'public.refresh_inventory_workboard_mv()', 'EXECUTE')
      then 'BROKEN — refresh_inventory_workboard_mv() is executable by anon or authenticated; a browser could kick a 300s refresh'
    -- The workboard is DERIVED, so a refresh function that exists but is never
    -- called leaves it frozen. Rather than wire the call into each of the three
    -- callers that refresh a source (scripts/shopify-sync.mjs, the retry step in
    -- shopify-sync.yml and handleInventorySnapshot in shopify-sync-run, one of
    -- them an edge function that only changes when it is deployed), 20261012210000
    -- chains it inside the two source refresh functions. These two checks are
    -- what makes that chaining load-bearing instead of a convention: a later
    -- `create or replace` of either source function that drops the trailing
    -- refresh silently restores the exact bug review cycle 1 of PR #953 caught,
    -- and the symptom would be a stale page rather than an error.
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname='refresh_inventory_current_mv'
        and pg_get_functiondef(p.oid) ~ 'perform\s+public\.refresh_inventory_workboard_mv')
      then 'BROKEN — refresh_inventory_current_mv() no longer refreshes the derived inventory_workboard_mv; a Shopify inventory snapshot now leaves /v2/inventory.html and the dead-stock tie-out reading the previous snapshot'
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname='refresh_sales_velocity_mv'
        and pg_get_functiondef(p.oid) ~ 'perform\s+public\.refresh_inventory_workboard_mv')
      then 'BROKEN — refresh_sales_velocity_mv() no longer refreshes the derived inventory_workboard_mv; sold_30 and days_oos on /v2/inventory.html will sit at the last inventory refresh instead of following the hourly sales sync'
    -- The row-count invariant (the velocity join may neither duplicate nor drop
    -- an inventory row) is deliberately NOT checked here. It needs
    -- `select count(*) from public.inventory_workboard_mv`, and a relation
    -- named in a FROM clause is resolved during parse analysis, so the branch
    -- would raise 42P01 and take this whole check down whenever the matview is
    -- absent -- which is the one state it most needs to report. It is covered
    -- where it belongs instead: the migration asserts it at apply time, per
    -- company and in total, and the nightly report tie-out from 20260904300000
    -- reconciles exactly those two figures on production every night.
    else 'ok'
  end as inventory_workboard_mv;

-- ── Week over Week report RPC (20260826130000) ────────────────────────
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_report')
      then 'MISSING — run 20260826130000_wow_report_rpc.sql'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='wow_report' and p.prosecdef)
      then 'MISSING — wow_report became SECURITY DEFINER; it must stay INVOKER so RLS scopes it'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_report'
                       and pg_get_functiondef(p.oid) like '%distinct on (variant_sku)%')
      then 'MISSING — inventory de-duplication dropped; the matview has duplicate sku/location rows and a naive sum overstates online units by ~5%'
    -- The 364-day rule moved into wow_window (20260901120000) when the report
    -- gained day/month/YTD grains, so it is checked there rather than in
    -- wow_report's own text. It still has to hold: 365 lands the comparison
    -- window on different weekdays, which moves a 7-day number more than real
    -- demand does.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_window'
                       and pg_get_functiondef(p.oid) like '%364%')
      then 'MISSING — wow_window last-year offset is not 364 days; 365 misaligns the weekdays'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_report'
                       and pg_get_functiondef(p.oid) like '%wow_window(p_report_date, p_grain)%')
      then 'MISSING — wow_report no longer delegates its window to wow_window; the grain selector would move the headline and nothing else'
    else 'ok'
  end as wow_report_rpc;

-- ── Week over Week written half (20260826140000) ──────────────────────
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='wow_report_entries')
      then 'MISSING — run 20260826140000_wow_report_entries.sql'
    when not (select relrowsecurity from pg_class where oid='public.wow_report_entries'::regclass)
      then 'MISSING — RLS not enabled on wow_report_entries'
    when (select count(*) from pg_policies where schemaname='public' and tablename='wow_report_entries') < 3
      then 'MISSING — wow_report_entries needs select/insert/update policies'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='wow_report'
                   and pg_get_functiondef(p.oid) like '%inventory_on_hand_current_mv%')
      then 'MISSING — wow_report reads the matview directly; authenticated has no grant on it and it is not company-scoped. Use inventory_on_hand_current_v'
    else 'ok'
  end as wow_report_entries;

-- ── Week over Week period grains (20260901120000) ─────────────────────
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_window')
      then 'MISSING — run 20260901120000_wow_grain_windows.sql'
    -- ROWS 1 is not cosmetic. A set-returning function defaults to an estimate
    -- of 1000 rows and every report RPC joins this one as `cross join w`, so
    -- losing it multiplies every downstream row estimate by 1000 and the
    -- report starts timing out rather than returning a wrong answer.
    when (select prorows from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname='public' and p.proname='wow_window') <> 1
      then 'MISSING — wow_window lost ROWS 1; the planner will estimate 1000 rows per cross join w and the report RPCs will time out'
    -- Every report RPC must take the grain AND actually delegate its window to
    -- wow_window. One that quietly kept its own hand-typed 7-day CTE would
    -- render under a "Month to date" heading while measuring a week.
    when exists (select 1 from unnest(array['wow_report','wow_kpi_compare','wow_funnel','wow_landing_pages',
                                            'wow_discount_codes','wow_paid_media','wow_paid_media_not_synced',
                                            'wow_paid_media_reality']) fn
                 where not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                                   where n.nspname='public' and p.proname=fn
                                     and pg_get_function_identity_arguments(p.oid) like '%p_grain%'
                                     and pg_get_functiondef(p.oid) like '%wow_window(p_report_date, p_grain)%'))
      then 'MISSING — a wow_* report RPC is not on wow_window; its window would disagree with the rest of the report'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='wow_report_entries' and column_name='grain')
      then 'MISSING — wow_report_entries.grain; notes for a day and a week on the same date would overwrite each other'
    when not exists (select 1 from pg_indexes where schemaname='public'
                       and tablename='wow_report_entries'
                       and indexdef like '%(company_entity_id, report_date, grain)%')
      then 'MISSING — the (company, report_date, grain) unique index; the page upserts on that conflict target'
    else 'ok'
  end as wow_report_grains;

-- ── Week over Week sbd column list (20260901130000) ───────────────────
-- Not a style check. `select s.*` in these CTEs materialises ~30 columns of a
-- 1.1M-row table when eight are read, and at YTD that alone was the difference
-- between 3.67s and 0.83s over the same rows -- enough to push wow_report past
-- the 8s statement_timeout `authenticated` carries and fail the page outright.
-- A migration that rebuilds either function from the older repo text would
-- reintroduce it, and the symptom (only the widest grain fails, only for real
-- users, never for a superuser connection) is expensive to rediscover.
select
  case
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname in ('wow_report','wow_kpi_compare')
                   and pg_get_functiondef(p.oid) like '%select s.* from public.sales_by_day s%')
      then 'MISSING — a wow_* sbd CTE is back to select s.*; YTD will exceed the 8s authenticated statement_timeout. Run 20260901130000_wow_narrow_sbd_cte.sql'
    else 'ok'
  end as wow_sbd_narrow;

-- ── Week over Week sales rollup (20260901140000) ──────────────────────
-- The report reads its sales figures from a rollup because seven RPCs firing
-- in parallel over sales_by_day blew the 8s authenticated statement_timeout on
-- all of them at once at YTD. Four things have to stay true or that returns,
-- or worse.
select
  case
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='wow_sales_daily_type_mv' and c.relkind='m')
      then 'MISSING — run 20260901140000_wow_sales_daily_rollup.sql'
    -- Without a unique index the nightly REFRESH cannot run CONCURRENTLY and
    -- takes an AccessExclusiveLock, blocking every reader while it rebuilds.
    when not exists (select 1 from pg_indexes where schemaname='public'
                       and tablename='wow_sales_daily_type_mv'
                       and indexdef like '%UNIQUE%')
      then 'MISSING — wow_sales_daily_type_mv has no unique index; CONCURRENTLY refresh is impossible and the nightly refresh will lock out readers'
    -- security_invoker MUST stay false. The matview carries no RLS and
    -- authenticated holds no grant on it, so an invoker view would fail at
    -- runtime -- and if the grant were then "fixed", it would serve every
    -- company's sales to every caller.
    when coalesce((select option_value from pg_class c
                     join pg_namespace n on n.oid=c.relnamespace,
                   lateral pg_options_to_table(c.reloptions)
                   where n.nspname='public' and c.relname='wow_sales_daily_type_v'
                     and option_name='security_invoker'), 'true') <> 'false'
      then 'MISSING — wow_sales_daily_type_v is not security_invoker=false; it reads a matview that has no RLS'
    when (select count(*) from information_schema.role_table_grants
          where table_schema='public' and table_name='wow_sales_daily_type_mv'
            and grantee in ('anon','authenticated')) > 0
      then 'MISSING — the wow rollup matview is granted to anon/authenticated; it carries no RLS and no company filter. Read it through wow_sales_daily_type_v'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='refresh_wow_sales_daily_mv' and p.prosecdef)
      then 'MISSING — refresh_wow_sales_daily_mv() absent or not SECURITY DEFINER; the nightly sync cannot refresh the rollup and the report would serve stale sales'
    when exists (select 1 from unnest(array['wow_report','wow_kpi_compare']) fn
                 where not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                                   where n.nspname='public' and p.proname=fn
                                     and pg_get_functiondef(p.oid) like '%wow_sales_daily_type_v%'))
      then 'MISSING — wow_report or wow_kpi_compare is back on sales_by_day directly; YTD will exceed the 8s statement_timeout under the page''s parallel load'
    else 'ok'
  end as wow_sales_rollup;

-- ── Week over Week organic posts (20260901150000) ─────────────────────
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_organic_posts')
      then 'MISSING — run 20260901150000_wow_organic_posts.sql'
    -- SECURITY INVOKER or instagram_media_insights' RLS stops scoping it to
    -- the caller's company, exactly as for wow_report.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='wow_organic_posts' and p.prosecdef)
      then 'MISSING — wow_organic_posts became SECURITY DEFINER; it must stay INVOKER so RLS scopes it'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_organic_posts'
                       and pg_get_functiondef(p.oid) like '%wow_window(p_report_date, p_grain)%')
      then 'MISSING — wow_organic_posts does not delegate its window to wow_window; organic would describe a different period than the rest of the report'
    -- history_starts is what lets the page mark a window partial. Organic data
    -- begins 2026-05-21, so a YTD window asks for January and gets May onward;
    -- without this the card prints a confident total that is most of a year short.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_organic_posts'
                       and pg_get_functiondef(p.oid) like '%history_starts%')
      then 'MISSING — wow_organic_posts no longer returns history_starts; a YTD organic total silently short by months would render as complete'
    -- engagement_rate must divide by reach (people), never views (plays).
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_organic_posts'
                       and pg_get_functiondef(p.oid) like '%engagement::numeric/reach%')
      then 'MISSING — engagement_rate no longer divides by reach; dividing by views measures plays, not people, and understates every post'
    else 'ok'
  end as wow_organic_posts;

-- ── Meta objectives + ad-level creatives (20260901160000/170000) ──────
select
  case
    -- Followers must stay its own objective, matched BEFORE subscribers. A
    -- follower buy reports follows, never leads, so folding it back into
    -- subscribers makes that group's cost-per-lead meaningless -- which is why
    -- the code carried a spend_without_leads workaround before the split.
    when public.meta_campaign_group('Instagram Followers 12/30 Activation') <> 'followers'
      then 'MISSING — followers are grouped as subscribers again; run 20260901160000_meta_followers_group.sql'
    when public.meta_campaign_group('Subscribers') <> 'subscribers'
      then 'MISSING — the followers branch is swallowing subscriber campaigns'
    -- Thruplay is matched first on purpose: a video-views campaign with
    -- "followers" in its name is a thruplay buy.
    when public.meta_campaign_group('Max Thru Plays Brand Promotion - Upper Funnel') <> 'thruplay'
      then 'MISSING — thruplay no longer matched first'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_creatives')
      then 'MISSING — run 20260901170000_wow_creatives.sql'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='wow_creatives' and p.prosecdef)
      then 'MISSING — wow_creatives became SECURITY DEFINER; it must stay INVOKER so RLS scopes it'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_creatives'
                       and pg_get_functiondef(p.oid) like '%wow_window(p_report_date, p_grain)%')
      then 'MISSING — wow_creatives does not delegate its window to wow_window'
    -- "Live in the period" is spend > 0, never effective_status: status is the
    -- ad's state NOW, so filtering on it deletes ads retroactively as they are
    -- paused and quietly shrinks last week's report every day.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='wow_creatives'
                   and pg_get_functiondef(p.oid) ~ 'where[^;]*effective_status[[:space:]]*=')
      then 'MISSING — wow_creatives filters on effective_status; that drops every ad that ran in the window and has since been paused'
    else 'ok'
  end as wow_creatives;

-- ── Storefront status on products_master (20260901180000) ─────────────
-- Sammie asked "is this product live on the website" six different ways in the
-- Ask SILO log and the honest answer was no: is_active is true on all 24,056
-- rows, is_discontinued has never been set, lifecycle_status only carries PO
-- states, and created_at is a bulk-load date on 98% of rows. These two columns
-- are the answer, and the catalog note is what stops the next person repeating
-- those six rounds.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='products_master'
                       and column_name='shopify_status')
      then 'MISSING — run 20260901180000_products_shopify_status.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='products_master'
                       and column_name='online_published_at')
      then 'MISSING — products_master.online_published_at; "live on the site" needs the publication date as well as the status'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='products_master' and description like '%shopify_status%')
      then 'MISSING — the products_master catalog note does not mention shopify_status; Ask SILO will keep answering "no such field" and steer people to is_active, which is true on every row'
    else 'ok'
  end as products_storefront_status;

-- ── Shopify sessions / funnel (20260826150000) ────────────────────────
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shopify_sessions_daily')
      then 'MISSING — run 20260826150000_shopify_sessions_daily.sql'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shopify_customer_metrics_daily')
      then 'MISSING — shopify_customer_metrics_daily not created'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='shopify_funnel_daily_v')
      then 'MISSING — shopify_funnel_daily_v not created'
    when exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='shopify_sessions_daily'
                   and column_name in ('conversion_rate','cart_rate'))
      then 'MISSING — a rate column was added to shopify_sessions_daily; store counts only, derive rates in shopify_funnel_daily_v or a weekly roll-up will average percentages'
    when not exists (select 1 from pg_constraint
                     where conname='sync_jobs_job_type_check'
                       and pg_get_constraintdef(oid) like '%sessions_sync%')
      then 'MISSING — sync_jobs job_type check does not allow sessions_sync; the nightly job will fail to log'
    else 'ok'
  end as shopify_sessions_sync;

-- ── Paid-media reality check (20260827180000) ─────────────────────────
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_paid_media_reality')
      then 'MISSING — run 20260827180000_paid_media_reality_check.sql'
    -- Matches an actual FROM clause, not the word in the function's own
    -- comment warning against it -- the first cut of this check matched the
    -- comment and reported MISSING on a correct function.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='wow_paid_media_reality'
                   and pg_get_functiondef(p.oid) ~* 'from\s+public\.shopify_orders')
      then 'MISSING — wow_paid_media_reality reads shopify_orders for new customers; that table is partial backfills (Aug-Oct 2025, Jan/Mar 2026 absent) and would count a returning customer as new. Use shopify_customer_metrics_daily'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_paid_media_reality'
                       and pg_get_functiondef(p.oid) like '%shopify_customer_metrics_daily%')
      then 'MISSING — wow_paid_media_reality no longer reads shopify_customer_metrics_daily; new-customer counts must come from ShopifyQL, not reconstructed'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='wow_paid_media_reality'
                       and pg_get_functiondef(p.oid) like '%tiktok_ads%')
      then 'MISSING — wow_paid_media_reality no longer allowlists platforms; it must name the ad platforms explicitly so ga4 (analytics, not an ad platform) stays out of spend and claimed-revenue rollups'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='ad_platforms_expected'
                       and p.prosecdef)
      then 'MISSING — ad_platforms_expected() absent or no longer SECURITY DEFINER; without it a non-admin reads zero ad_platform_connections rows and platforms_not_synced is permanently empty for them'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='wow_paid_media_reality'
                   and pg_get_functiondef(p.oid) like '%unnest(array[%')
      then 'MISSING — wow_paid_media_reality hardcodes the platform list again; derive it from ad_platforms_expected() so an unconnected platform is not reported as a failed sync forever'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='marketing_kpis_daily'
                       and description like '%CLAIMED, NOT ACTUAL%')
      then 'MISSING — marketing_kpis_daily catalog note absent; Ask SILO will read conversion_value as revenue and sum it across platforms'
    else 'ok'
  end as paid_media_reality;

select
  case
    when not exists (
        select 1 from pg_constraint
         where conrelid = 'public.review_template_questions'::regclass
           and conname = 'review_template_questions_kind_check'
           and pg_get_constraintdef(oid) like '%scale_1_4%')
      then 'MISSING — review_template_questions.kind rejects scale_1_4; the template builder can no longer save a 1-4 rating question'
    when not exists (
        select 1 from pg_constraint
         where conrelid = 'public.review_template_questions'::regclass
           and conname = 'review_template_questions_kind_check'
           and pg_get_constraintdef(oid) like '%scale_1_10%')
      then 'MISSING — scale_1_10 was dropped from the kind check; historical 1-10 questions must keep their kind or every past score reprints out of 4'
    when exists (
        select 1 from public.review_template_questions q
         where q.kind = 'scale_1_10'
           and not exists (select 1 from public.review_answers a
                            where a.question_id = q.id
                              and coalesce((a.value ->> 'score')::numeric, 0) > 4))
      then 'MISSING — a scale_1_10 question with no out-of-range answers was not converted; re-run 20260827200000_review_scale_1_4_and_goal_dates.sql'
    when not exists (
        select 1 from pg_indexes
         where schemaname = 'public' and indexname = 'employee_goals_target_date_idx')
      then 'MISSING — employee_goals_target_date_idx absent; run 20260827200000_review_scale_1_4_and_goal_dates.sql'
    else 'ok'
  end as review_scale_1_4_and_goal_dates;

-- ---------------------------------------------------------------------------
-- Card coding (20260831180000_card_coding.sql)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='card_sources')
      then 'MISSING — card_sources absent; run 20260831180000_card_coding.sql'
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='card_import_batches')
      then 'MISSING — card_import_batches absent; run 20260831180000_card_coding.sql'
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='card_transactions')
      then 'MISSING — card_transactions absent; run 20260831180000_card_coding.sql'
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='card_coding_rules')
      then 'MISSING — card_coding_rules absent; run 20260831180000_card_coding.sql'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                      where n.nspname='public' and p.proname='can_manage_journal_entries')
      then 'MISSING — can_manage_journal_entries() absent; card coding RLS would deny everyone'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                      where n.nspname='public' and p.proname='normalize_merchant')
      then 'MISSING — normalize_merchant() absent; coding rules cannot match'
    -- The browser mirrors this function. If the two disagree, rules stop
    -- matching silently, so the behaviour is asserted rather than assumed.
    when public.normalize_merchant('AMZN Mktp US*2A4XY9') is distinct from 'amzn mktp us'
      then 'MISSING — normalize_merchant() no longer strips a *reference code; every Amazon charge becomes its own merchant and no rule matches twice'
    when public.normalize_merchant('SQ *BLUE BOTTLE 0421') is distinct from 'blue bottle'
      then 'MISSING — normalize_merchant() no longer strips the SQ * processor prefix'
    when public.normalize_merchant('ADOBE  *ACROPRO SUBS') is distinct from 'adobe acropro subs'
      then 'MISSING — normalize_merchant() is over-stripping; a product name after * must survive'
    when not exists (select 1 from pg_views where schemaname='public' and viewname='card_transactions_v')
      then 'MISSING — card_transactions_v absent'
    when not exists (select 1 from pg_views where schemaname='public' and viewname='card_import_batches_v')
      then 'MISSING — card_import_batches_v absent'
    when not exists (select 1 from pg_policies
                      where schemaname='public' and tablename='card_transactions'
                        and policyname='card_transactions_write_draft'
                        and qual like '%draft%' and qual like '%categorized%'
                        and with_check like '%draft%' and with_check like '%categorized%')
      then 'MISSING — transaction writes must be restricted to draft and categorized batches'
    else 'ok'
  end as card_coding;

-- ---------------------------------------------------------------------------
-- Card name / cardholder (20260831190000_card_name_and_holder.sql)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='card_transactions'
                        and column_name='card_name')
      then 'MISSING — card_transactions.card_name absent; run 20260831190000_card_name_and_holder.sql'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='card_transactions'
                        and column_name='clean_merchant')
      then 'MISSING — card_transactions.clean_merchant absent'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='card_coding_rules'
                        and column_name='match_field')
      then 'MISSING — card_coding_rules.match_field absent; card-name rules cannot be stored'
    -- The view must prefer the issuer's cleaned name, or a rule learned on a
    -- Divvy row keyed 'amazon' silently stops matching.
    when (select pg_get_viewdef('public.card_transactions_v'::regclass)) not like '%clean_merchant%'
      then 'MISSING — card_transactions_v no longer keys merchant_norm off clean_merchant'
    else 'ok'
  end as card_name_and_holder;

-- ---------------------------------------------------------------------------
-- QBO entities / per-line entity (20260831200000_qbo_entities_and_line_entity.sql)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='quickbooks_customers')
      then 'MISSING — quickbooks_customers absent; intercompany receivable lines have no entity to name'
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='quickbooks_vendors')
      then 'MISSING — quickbooks_vendors absent'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='card_transactions'
                        and column_name='entity_qbo_id')
      then 'MISSING — card_transactions.entity_qbo_id absent'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='card_coding_rules'
                        and column_name='entity_qbo_id')
      then 'MISSING — card_coding_rules.entity_qbo_id absent; a learned rule loses its entity'
    when public.qbo_account_needs_entity('Accounts Receivable') is not true
      then 'MISSING — qbo_account_needs_entity() no longer flags AR; QuickBooks would reject the entry'
    when public.qbo_account_needs_entity('Expense') is not false
      then 'MISSING — qbo_account_needs_entity() flags plain expenses; every row would demand an entity'
    else 'ok'
  end as qbo_entities_and_line_entity;

-- ---------------------------------------------------------------------------
-- Card coding save path (20260831210000_apply_card_coding_rpc.sql)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname='public' and p.proname='apply_card_coding')
      then 'MISSING — apply_card_coding() absent; the coding page cannot save'
    -- SECURITY DEFINER here would bypass card_transactions_write entirely,
    -- including its refusal to touch a posted batch.
    when (select p.prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname='public' and p.proname='apply_card_coding')
      then 'MISSING — apply_card_coding() is SECURITY DEFINER; it must run as the caller so RLS still applies'
    else 'ok'
  end as apply_card_coding;

-- ---------------------------------------------------------------------------
-- Voiding a posted card batch (20260831220000_void_card_posting.sql)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname='public' and p.proname='void_card_posting')
      then 'MISSING — void_card_posting() absent; an entry deleted in QuickBooks leaves the batch '
        || 'permanently unpostable, because the double-post index only releases on a non-posted row'
    -- quickbooks_journal_postings must stay closed to client writes: this
    -- function is the only sanctioned way in, and it can only void.
    when exists (select 1 from pg_policies
                  where schemaname='public' and tablename='quickbooks_journal_postings'
                    and cmd in ('ALL','UPDATE','INSERT','DELETE'))
      then 'MISSING — quickbooks_journal_postings has a client write policy; what SILO believes it '
        || 'sent to Intuit must not be rewritable from a browser'
    else 'ok'
  end as void_card_posting;

-- ---------------------------------------------------------------------------
-- Rule hits and card-vs-merchant conflicts (20260831230000)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='card_transactions'
                        and column_name='coding_conflict')
      then 'MISSING — card_transactions.coding_conflict absent; a row whose card and merchant '
        || 'disagree would be auto-coded from the merchant instead of held back'
    when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname='public' and p.proname='apply_card_coding') not like '%hit_count%'
      then 'MISSING — apply_card_coding() no longer bumps hit_count; the Used column on the '
        || 'Rules tab reverts to always reading 0'
    else 'ok'
  end as rule_hits_and_conflicts;

-- ---------------------------------------------------------------------------
-- Journal adjustments (20260901000000, 20260901010000, 20260901020000)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='journal_adjustments')
      then 'MISSING — journal_adjustments absent; run 20260901000000_journal_adjustments.sql'
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='journal_adjustment_lines')
      then 'MISSING — journal_adjustment_lines absent'
    when not exists (select 1 from pg_views
                      where schemaname='public' and viewname='journal_adjustments_v')
      then 'MISSING — journal_adjustments_v absent; the Adjustments card on '
        || '/v2/qbo-reports.html renders from it'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname='public' and p.proname='void_journal_adjustment')
      then 'MISSING — void_journal_adjustment() absent; an adjustment whose entry was deleted in '
        || 'QuickBooks becomes permanently unpostable, exactly as card batches did before '
        || 'void_card_posting existed'
    -- The half-guard that shipped first: USING alone refuses to EDIT a posted
    -- row but says nothing about the row being WRITTEN, so a draft could be
    -- moved straight to 'posted' from a browser and SILO would then claim an
    -- entry Intuit never received. Both halves must carry the status clause.
    when exists (
      select 1 from pg_policies
       where schemaname='public'
         and tablename in ('journal_adjustments','card_import_batches')
         and cmd = 'ALL'
         and with_check not like '%posted%')
      then 'MISSING — a posting-status WITH CHECK is absent; a finance user could mark an entry '
        || 'posted from the browser without it ever reaching QuickBooks'
    else 'ok'
  end as journal_adjustments;

-- ---------------------------------------------------------------------------
-- Fixed assets (20260902030000_fixed_assets.sql)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='fixed_assets')
      then 'MISSING — fixed_assets absent; run 20260902030000_fixed_assets.sql'
    when not exists (select 1 from pg_views
                      where schemaname='public' and viewname='fixed_asset_depreciation_v')
      then 'MISSING — fixed_asset_depreciation_v absent; /v2/fixed-assets.html has nothing to post'
    when not exists (select 1 from pg_views
                      where schemaname='public' and viewname='fixed_asset_balances_v')
      then 'MISSING — fixed_asset_balances_v absent; the asset register cannot show net book value'
    -- The divisor bug caught before this shipped: an early disposal must
    -- never force-recognise the remaining depreciable base in the months
    -- actually served (a 24-month/$24,000 asset disposed after 6 months
    -- was recognising the full $24,000 in those 6 months instead of
    -- $6,000). Structural only -- this file stays read-only, so it checks
    -- the view still divides by useful_life_months rather than re-deriving
    -- a period count, not the live arithmetic.
    when (select pg_get_viewdef('public.fixed_asset_depreciation_v'::regclass))
         not like '%nominal_months%'
      then 'MISSING — fixed_asset_depreciation_v no longer names nominal_months as its own concept; '
        || 'check it still divides by useful_life_months rather than the disposal-shortened period '
        || 'count (verified directly against synthetic assets when this view was built: a 24mo/'
        || '$24,000 asset disposed after 6mo must recognise $6,000, not $24,000)'
    -- 20260903190000: a landlord TI reimbursement is its own contra-asset,
    -- amortizing to zero on the same straight-line schedule as any other
    -- asset -- not netted against a specific positive row. That needs
    -- cost <> 0 (was > 0); a cost = 0 constraint violation here means the
    -- widening migration never ran and an AssetGuru-style import will fail.
    when exists (select 1 from pg_constraint
                 where conrelid = 'public.fixed_assets'::regclass
                   and conname = 'fixed_assets_cost_check'
                   and pg_get_constraintdef(oid) not like '%cost <> 0%'
                   and pg_get_constraintdef(oid) not like '%cost <> (0)%')
      then 'MISSING — fixed_assets_cost_check still reads cost > 0; '
        || 'run 20260903190000_fixed_assets_negative_cost.sql so a negative-cost '
        || 'contra-asset (e.g. a landlord TI reimbursement) can be inserted'
    else 'ok'
  end as fixed_assets;
-- ── Storage isolation ────────────────────────────────────────────────
-- Storage RLS is easy to forget because it lives in another schema and is
-- not touched by any normal migration. Before 20260904120000 all 27 policies
-- on storage.objects gated on bucket_id ALONE -- so every authenticated user
-- of every company could read and delete all 375 payment-request
-- attachments and all 51 mailroom scans. This asserts the private buckets
-- have not drifted back.
--
-- The test is that every command on a private bucket names its parent table.
-- A policy mentioning only its bucket is the exact shape of the bug.
select
  case
    when exists (
      select 1 from pg_policies
       where schemaname='storage' and tablename='objects'
         and coalesce(qual,'') || ' ' || coalesce(with_check,'') like '%payment-request-files%'
         and coalesce(qual,'') || ' ' || coalesce(with_check,'') !~* 'payment_requests'
    ) then 'BROKEN — a payment-request-files policy does not check the parent request; every company can read every invoice'
    when exists (
      select 1 from pg_policies
       where schemaname='storage' and tablename='objects'
         and coalesce(qual,'') || ' ' || coalesce(with_check,'') like '%mail-item-files%'
         and coalesce(qual,'') || ' ' || coalesce(with_check,'') !~* 'mail_items'
    ) then 'BROKEN — a mail-item-files policy does not check the parent mail item'
    when exists (
      select 1 from pg_policies
       where schemaname='storage' and tablename='objects'
         and coalesce(qual,'') || ' ' || coalesce(with_check,'') like '%schedule-item-files%'
         and coalesce(qual,'') || ' ' || coalesce(with_check,'') !~* 'schedule_items'
    ) then 'BROKEN — a schedule-item-files policy does not check the parent schedule item'
    -- Four each: select, insert, update, delete. A missing one means a
    -- command fell back to no policy at all, which storage denies -- a
    -- broken feature rather than a leak, but still wrong.
    when (select count(*) from pg_policies
           where schemaname='storage' and tablename='objects'
             and coalesce(qual,'') || ' ' || coalesce(with_check,'') like '%payment-request-files%') < 4
      then 'MISSING — payment-request-files is short a policy; uploads or downloads will fail'
    else 'ok'
  end as storage_isolation;

select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='dashboards')
      then 'MISSING — run 20260828120000_v3_dashboards.sql'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='dashboard_widgets')
      then 'MISSING — dashboard_widgets table'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='dashboards'
                       and policyname='dashboards_select')
      then 'MISSING — dashboards RLS policies'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='dashboard_widgets'
                       and policyname='dashboard_widgets_select')
      then 'MISSING — dashboard_widgets RLS policies'
    when not exists (select 1 from pg_trigger
                     where tgrelid='public.dashboard_widgets'::regclass
                       and tgname='stamp_company_entity_id')
      then 'MISSING — stamp_company_entity_id trigger on dashboard_widgets; re-run attach_stamp_company_entity_id_triggers()'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='dashboard_widgets_v'
                       and column_name='query_sql')
      then 'MISSING — dashboard_widgets_v.query_sql; every widget renders "source report not visible" without it'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='dashboard_widgets_v'
                       and c.reloptions::text like '%security_invoker%')
      then 'MISSING — dashboard_widgets_v is not security_invoker; it would hand a private report''s SQL to every viewer'
    -- The visual_type CHECK is the ONE part of a visual that needs a
    -- migration; a stale one rejects every save of a board using a newer
    -- visual, and the page reports it as a failed save with no clue why.
    when not exists (select 1 from pg_constraint
                     where conrelid='public.dashboard_widgets'::regclass
                       and conname='dashboard_widgets_visual_type_check'
                       and pg_get_constraintdef(oid) like '%matrix%'
                       and pg_get_constraintdef(oid) like '%section%'
                       and pg_get_constraintdef(oid) like '%answer%')
      then 'MISSING — dashboard_widgets.visual_type CHECK does not admit matrix/section/answer; run 20260903200000, 20260903210000 and 20260904340000'
    when not exists (select 1 from pg_constraint
                     where conrelid='public.dashboard_widgets'::regclass
                       and conname='dashboard_widgets_visual_type_check'
                       and pg_get_constraintdef(oid) like '%heatmap%'
                       and pg_get_constraintdef(oid) like '%waterfall%'
                       and pg_get_constraintdef(oid) like '%combo%')
      then 'MISSING — dashboard_widgets.visual_type CHECK does not admit combo/heatmap/waterfall; run 20260908140000'
    when not exists (select 1 from pg_constraint
                     where conrelid='public.dashboard_widgets'::regclass
                       and conname='dashboard_widgets_section_has_title')
      then 'MISSING — dashboard_widgets_section_has_title; an untitled section is an invisible tile that still takes grid space'
    -- The inverse guard: an answer widget with no report has no text to
    -- render at all, an empty tile that looks broken rather than an
    -- intentional heading the way an untitled section would.
    when not exists (select 1 from pg_constraint
                     where conrelid='public.dashboard_widgets'::regclass
                       and conname='dashboard_widgets_answer_has_report')
      then 'MISSING — dashboard_widgets_answer_has_report; an answer widget with no report_id renders nothing'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='dashboard_widgets_v'
                       and column_name='report_answer')
      then 'MISSING — dashboard_widgets_v.report_answer; the answer widget would have no text to render. Run 20260904340000_answer_widget.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports'
                       and column_name='builder_config')
      then 'MISSING — silo_chat_saved_reports.builder_config; every guided report would reopen as raw SQL'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='saved_report_usage')
      then 'MISSING — saved_report_usage(); the report editor would save with no idea how many tiles it changes'
    -- SECURITY DEFINER is the whole point of that function: dashboard_widgets
    -- RLS hides widgets on dashboards the caller cannot see, and an
    -- undercount in a blast-radius warning reads as safety.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='saved_report_usage' and p.prosecdef)
      then 'BROKEN — saved_report_usage() is not SECURITY DEFINER; it would undercount widgets on dashboards the caller cannot see'
    else 'ok'
  end as v3_dashboards;

-- ── Personal saved filter views (20260908130000) ─────────────────────
-- A dashboard's own filter_state is the SHARED position. These are one
-- person's cut of the same board, which previously required duplicating the
-- board and its widgets.
--
-- The RLS check is the one that matters: the select policy has to be
-- creator-only. A widened one would put every colleague's working filters on
-- everyone's board, and unlike most policy drift it would look like a
-- feature rather than a leak.
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='dashboard_filter_views')
      then 'MISSING — run 20260908130000_dashboard_filter_views.sql (the page hides the control without it, it does not break)'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='dashboard_filter_views'
                       and policyname='dashboard_filter_views_select'
                       and qual like '%created_by = auth.uid()%')
      then 'BROKEN — dashboard_filter_views_select is not creator-only; every saved cut would be visible company-wide'
    when (select count(*) from pg_policies
           where schemaname='public' and tablename='dashboard_filter_views') < 4
      then 'MISSING — dashboard_filter_views is short a policy; saving or deleting a view will fail'
    when not exists (select 1 from pg_trigger
                     where tgrelid='public.dashboard_filter_views'::regclass
                       and tgname='stamp_company_entity_id')
      then 'MISSING — stamp_company_entity_id on dashboard_filter_views; every insert would be refused by its own WITH CHECK'
    -- Saving over "My stores" must REPLACE it. Without this index the upsert
    -- has no conflict target and a list grows three entries with one name.
    when not exists (select 1 from pg_indexes
                     where schemaname='public' and tablename='dashboard_filter_views'
                       and indexname='dashboard_filter_views_owner_name_idx')
      then 'MISSING — dashboard_filter_views_owner_name_idx; saving a view over its own name would add a duplicate instead'
    else 'ok'
  end as v3_filter_views;

-- ── How big is a report? (20260907140000) ────────────────────────────
-- The runner pages at 1000 rows. Every surface that RENDERS a report is
-- honest about that already; nothing told the AUTHOR before the report was
-- on somebody's dashboard. These two columns are that record.
--
-- The view check is the one that actually breaks silently:
-- silo_chat_saved_reports_v carries an EXPLICIT column list, so a `create or
-- replace` that forgets these columns does not error -- the picker just stops
-- showing sizes and every report looks small again.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports'
                       and column_name='row_estimate')
      then 'MISSING — run 20260907140000_report_row_estimate.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports'
                       and column_name='row_estimate_at')
      then 'MISSING — row_estimate_at; a count with no date on it is not interpretable'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports_v'
                       and column_name='row_estimate')
      then 'BROKEN — silo_chat_saved_reports_v does not expose row_estimate. The view has an '
        || 'explicit column list, so the picker silently shows no sizes and every oversized '
        || 'report looks small'
    when coalesce((select option_value from pg_options_to_table(
                     (select c.reloptions from pg_class c join pg_namespace n on n.oid=c.relnamespace
                       where n.nspname='public' and c.relname='silo_chat_saved_reports_v'))
                   where option_name='security_invoker'), 'false') <> 'true'
      then 'BROKEN — silo_chat_saved_reports_v lost security_invoker; it would hand every '
        || 'company''s saved reports to every user'
    when has_table_privilege('anon','public.silo_chat_saved_reports_v','SELECT')
      then 'BROKEN — anon can select silo_chat_saved_reports_v'
    -- A stored estimate that is not a count is worse than none: the whole
    -- point of the column is that the number can be trusted.
    when exists (select 1 from public.silo_chat_saved_reports
                 where row_estimate is not null and row_estimate < 0)
      then 'BROKEN — a negative row_estimate exists'
    when exists (select 1 from public.silo_chat_saved_reports
                 where (row_estimate is null) <> (row_estimate_at is null))
      then 'BROKEN — row_estimate and row_estimate_at disagree about whether a measurement '
        || 'exists; neither means anything without the other'
    else 'ok'
  end as report_row_estimate;

-- ── Reports that cannot run ──────────────────────────────────────────
-- A saved report reading a MATERIALIZED VIEW from a security_invoker view
-- does not return fewer rows -- it RAISES 42501, because a matview has no
-- RLS and is therefore not granted to `authenticated`. That is how
-- demand_coverage_by_type_v was broken for every user until 20260904140000.
-- The wrapper views (security_invoker = false, tenant filter inside) are the
-- only correct way to read one.
select
  case
    when exists (
      select 1 from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'm'
         and has_table_privilege('authenticated', c.oid, 'SELECT')
    ) then 'BROKEN — a materialized view is granted to authenticated; matviews have no RLS, so that hands every company''s rows to every user'
    when not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = 'demand_coverage_by_type_v'
    ) then 'MISSING — demand_coverage_by_type_v'
    when exists (
      select 1 from pg_views v
       where v.schemaname = 'public' and v.viewname = 'demand_coverage_by_type_v'
         and v.definition ~ '_mv\b'
    ) then 'BROKEN — demand_coverage_by_type_v reads a matview directly; it will raise 42501 for every authenticated user (use the _v wrappers)'
    -- json, not jsonb. jsonb sorts object keys by (length, bytewise), which
    -- silently reorders the columns of EVERY table visual in /v3/. The
    -- renderer cannot recover the select-list order once jsonb has eaten it.
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'chat_run_readonly_query'
         and pg_get_function_result(p.oid) = 'json'
    ) then 'BROKEN — chat_run_readonly_query does not return json; jsonb reorders result columns and every table tile renders its columns wrong'
    -- is_admin_user() sits in 47 policies across 31 tables. As SECURITY
    -- INVOKER every call re-evaluates profiles'' own RLS (measured 50x
    -- slower), which is what made seven dashboard tiles time out.
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'is_admin_user' and p.prosecdef
    ) then 'SLOW — is_admin_user() is not SECURITY DEFINER; it re-evaluates profiles RLS on every call, in 47 policies across 31 tables'
    when not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = 'demand_coverage_base_mv' and c.relkind = 'm'
    ) then 'MISSING — demand_coverage_base_mv; the Logistics tiles will re-scan 66k inventory rows each and time out'
    else 'ok'
  end as reports_runnable;

-- ── Every system report ties out ─────────────────────────────────────
-- A `system` report carries SILO's name, sits on everyone's screen, and
-- nobody re-derives it -- so the first wrong number there costs more trust
-- than ten missing features. Three boards shipped in one day and all three
-- needed correcting after the fact, every time because someone looked
-- rather than because a check ran.
--
-- A tie-out is a SECOND, INDEPENDENT path to a number the report publishes.
-- This asserts that every system report has at least one, and that at least
-- one of them is a real reconciliation rather than a structural sanity
-- check -- re-running a report's own SQL and comparing it to itself proves
-- nothing.
--
-- Run `select * from run_report_tieouts()` to see the numbers themselves.
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='silo_report_tieouts')
      then 'MISSING — silo_report_tieouts; system reports have no second path to their numbers'
    when exists (select 1 from pg_policies
                  where schemaname='public' and tablename='silo_report_tieouts'
                    and cmd in ('INSERT','UPDATE','ALL'))
      then 'BROKEN — silo_report_tieouts has a client write policy; the runner EXECUTEs what is stored there, so it must be migration-only'
    when (select count(*) from public.silo_chat_saved_reports r
           where r.source = 'system'
             and not exists (select 1 from public.silo_report_tieouts o
                              where o.report_id = r.id and o.enabled)) > 0
      then 'MISSING — ' || (select count(*)::text from public.silo_chat_saved_reports r
                             where r.source = 'system'
                               and not exists (select 1 from public.silo_report_tieouts o
                                                where o.report_id = r.id and o.enabled))
           || ' system report(s) have no tie-out: '
           || (select string_agg(r.title, '; ') from public.silo_chat_saved_reports r
                where r.source = 'system'
                  and not exists (select 1 from public.silo_report_tieouts o
                                   where o.report_id = r.id and o.enabled))
    when (select count(*) from public.silo_chat_saved_reports r
           where r.source = 'system'
             and not exists (select 1 from public.silo_report_tieouts o
                              where o.report_id = r.id and o.enabled
                                and o.kind = 'reconciliation')) > 0
      then 'WEAK — ' || (select string_agg(r.title, '; ') from public.silo_chat_saved_reports r
                          where r.source = 'system'
                            and not exists (select 1 from public.silo_report_tieouts o
                                             where o.report_id = r.id and o.enabled
                                               and o.kind = 'reconciliation'))
           || ' have only sanity checks, no independent reconciliation'
    else 'ok'
  end as system_reports_tie_out;

-- Canned report accuracy definitions (fixture-tested).
-- c3..02, c1..09 and c1..0a were retired in the 2026-09-22 catalog cleanup
-- (20260922170000) and are no longer expected here.
with expected(id) as (select unnest(array['5110de50-0000-4000-a000-000000000001','5110de50-0000-4000-a000-000000000002','5110de50-0000-4000-a000-000000000003','c3000000-0000-4000-a000-000000000001','c3000000-0000-4000-a000-000000000003','c3000000-0000-4000-a000-000000000004','c3000000-0000-4000-a000-000000000005','c3000000-0000-4000-a000-000000000006','c1000000-0000-4000-a000-000000000001','c1000000-0000-4000-a000-000000000005','c1000000-0000-4000-a000-000000000006','c1000000-0000-4000-a000-000000000007','c1000000-0000-4000-a000-000000000008']::uuid[]))
select case
 when exists (select 1 from expected e left join public.silo_chat_saved_reports r on r.id=e.id
              where r.id is null or r.source <> 'system' or r.company_entity_id is not null)
 then 'MISSING — shared canned report definitions'
 when exists (select 1 from expected e join public.silo_chat_saved_reports r on r.id=e.id
              where r.parameters is null or exists (
                select 1 from jsonb_array_elements(r.parameters) p
                where p->>'type'='date' and (p->>'date_basis' is distinct from 'company' or p->>'default' !~ '^today-[0-9]+d$')))
 then 'STALE — canned report defaults must follow the company calendar'
 when exists (select 1 from expected e where not exists (
              select 1 from public.silo_report_tieouts t where t.report_id=e.id and t.enabled
              and t.kind='reconciliation' and t.tolerance<=0.01 and t.check_sql like '%md5(queries_run::text || parameters::text)%'))
 then 'WEAK — canned reports need strict checks tied to their deployed definitions'
 else 'ok' end as canned_report_accuracy;
-- End canned report accuracy definitions.

-- The 2026-09-22 catalog cleanup retired four SILO reports. The seed
-- migrations upsert the catalog, so a re-run of apply_all_post_merge.sql
-- without 20260922170000 as its last include brings them back (and the long
-- titles, and widgets pointing at them). This makes that visible.
select case
 -- 20260922170000 keeps a retired definition while any widget still reads
 -- it (deleting it would blank that tile). Named separately, because the
 -- fix is moving those widgets, not re-running the migration.
 when exists (select 1 from public.dashboard_widgets w
              where w.report_id in ('c1000000-0000-4000-a000-000000000009','c1000000-0000-4000-a000-00000000000a',
                                    'c3000000-0000-4000-a000-000000000002','c3000000-0000-4000-a000-000000000007'))
 then 'STALE — a dashboard widget still reads a retired SILO report; point it at a retained report, then re-run 20260922170000_record_report_catalog_cleanup.sql'
 when exists (select 1 from public.silo_chat_saved_reports
              where id in ('c1000000-0000-4000-a000-000000000009','c1000000-0000-4000-a000-00000000000a',
                           'c3000000-0000-4000-a000-000000000002','c3000000-0000-4000-a000-000000000007'))
 then 'STALE — a retired SILO report is back; re-run 20260922170000_record_report_catalog_cleanup.sql'
 -- Only the two SEEDED boards: their widgets read SILO reports, which no
 -- client can delete, so a null there means a retirement went wrong. A
 -- user's own board may legitimately hold an orphaned tile (report_id is
 -- ON DELETE SET NULL by design) and must not trip this.
 when exists (select 1 from public.dashboard_widgets w
              where w.dashboard_id in ('da5b0a2d-0000-4000-a000-00000000000c','da5b0a2d-0000-4000-a000-00000000000e')
                and w.visual_type <> 'section' and w.report_id is null)
 then 'STALE — a seeded Logistics/Ownership widget has lost its report'
 else 'ok' end as retired_silo_reports;

select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports'
                       and column_name='source')
      then 'MISSING — run 20260828130000_saved_report_source.sql'
    when not exists (select 1 from pg_constraint
                     where conrelid='public.silo_chat_saved_reports'::regclass
                       and conname='silo_chat_saved_reports_global_is_system_check')
      then 'MISSING — the global-is-system CHECK; without it a null-company row need not be source=system, and the SELECT policy would show one user''s report to every company'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='silo_chat_saved_reports'
                       and policyname='silo_chat_saved_reports_insert'
                       and with_check like '%company_entity_id IS NOT NULL%')
      then 'MISSING — insert policy lost its explicit company_entity_id IS NOT NULL guard. Not immediately exploitable (NULL = active_company_id() is NULL, which RLS already treats as failure) but the protection is then emergent from three-valued logic rather than stated, and any NULL-tolerant rewrite of that comparison silently removes it'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='silo_chat_saved_reports'
                       and policyname='silo_chat_saved_reports_insert'
                       and with_check like '%ask_silo%')
      then 'MISSING — insert policy no longer restricts source; a client could create a system report'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='silo_chat_saved_reports'
                       and policyname='silo_chat_saved_reports_update'
                       and with_check like '%ask_silo%')
      then 'MISSING — update policy no longer restricts source; a user could promote their own report to a global system definition'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='silo_chat_saved_reports'
                       and policyname='silo_chat_saved_reports_select'
                       and qual like '%source = ''system''%')
      then 'MISSING — select policy lost the global system branch; central SILO report definitions are invisible to everyone'
    when exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='silo_chat_saved_reports'
                   and column_name in ('question','answer') and is_nullable='NO')
      then 'MISSING — question/answer are still NOT NULL; a system report was never a conversation and cannot be seeded'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='dashboard_widgets_v'
                       and column_name='report_source')
      then 'MISSING — dashboard_widgets_v.report_source'
    else 'ok'
  end as saved_report_source;

select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports'
                       and column_name='columns_metadata')
      then 'MISSING — run 20260828140000_saved_report_column_semantics.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='dashboard_widgets_v'
                       and column_name='report_columns_metadata')
      then 'MISSING — dashboard_widgets_v.report_columns_metadata; dashboards fall back to guessing currency vs count from column names'
    else 'ok'
  end as saved_report_column_semantics;

select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_saved_reports'
                       and column_name='parameters')
      then 'MISSING — run 20260903100000_report_parameters.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='dashboards'
                       and column_name='filter_state')
      then 'MISSING — dashboards.filter_state; a dashboard cannot remember where its slicers were set'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='dashboard_widgets_v'
                       and column_name='report_parameters')
      then 'MISSING — dashboard_widgets_v.report_parameters; every parameterised tile renders "not a declared parameter" because the renderer cannot see the declarations'
    when not exists (select 1 from pg_constraint
                     where conrelid='public.silo_chat_saved_reports'::regclass
                       and conname='silo_chat_saved_reports_parameters_is_array')
      then 'MISSING — the parameters-is-array CHECK; a non-array normalises to zero declarations, so every {{token}} in that report becomes undeclared and the report stops running'
    when not exists (select 1 from pg_constraint
                     where conrelid='public.dashboards'::regclass
                       and conname='dashboards_filter_state_is_object')
      then 'MISSING — the filter_state-is-object CHECK'
    -- A report whose SQL carries a {{token}} it does not declare cannot run
    -- at all: substitution refuses it by design, since the declaration IS
    -- the allowlist. Cheap to check here, and the failure is otherwise only
    -- visible as a broken tile.
    when exists (
      select 1 from public.silo_chat_saved_reports r,
                    unnest(coalesce(r.queries_run, array[]::text[])) as q
       where q ~ '\{\{[a-zA-Z]'
         and exists (
           select 1 from regexp_matches(q, '\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}', 'g') as m
            where not exists (
              select 1 from jsonb_array_elements(coalesce(r.parameters, '[]'::jsonb)) as d
               where lower(d ->> 'key') = lower(m[1]))))
      then 'BROKEN — a saved report uses a {{token}} its parameters do not declare; that report cannot run at all (an undeclared token is refused, not passed through). Fix the report''s parameters or remove the token'
    else 'ok'
  end as report_parameters;

select
  case
    when (select count(*) from public.silo_chat_saved_reports
           where source = 'system'
             and id in ('5110de50-0000-4000-a000-000000000001',
                        '5110de50-0000-4000-a000-000000000002',
                        '5110de50-0000-4000-a000-000000000003',
                        '5110de50-0000-4000-a000-000000000004')) < 4
      then 'MISSING — run 20260828150000_seed_system_reports.sql; dashboards have nothing to build on unless someone has saved an Ask SILO report'
    when exists (select 1 from public.silo_chat_saved_reports
                  where source = 'system' and company_entity_id is not null)
      then 'MISSING — a system report is scoped to one company; system definitions are meant to be global (company_entity_id IS NULL) and reused by every tenant'
    when exists (select 1 from public.silo_chat_saved_reports
                  where source = 'system' and coalesce(array_length(queries_run, 1), 0) = 0)
      then 'MISSING — a system report has no SQL to run'
    when not exists (select 1 from public.silo_chat_saved_reports
                      where id = '5110de50-0000-4000-a000-000000000002'
                        and queries_run[1] like '%x-redo%')
      then 'MISSING — Top Products no longer excludes x-redo; Redo''s Package Protection line item is not merchandise and outranks every real product (8,209 units when this was found). See 20260902100000_fix_top_products_redo_filter.sql'
    else 'ok'
  end as seed_system_reports;

select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_schema_catalog'
                       and column_name='reportable')
      then 'MISSING — run 20260902110000_report_builder_reportable.sql'
    when exists (select 1 from public.silo_chat_schema_catalog
                  where reportable
                    and (relname like 'payroll%' or relname like 'ar\_%' or relname like 'comp\_%'
                      or relname like 'payment\_request%' or relname like 'journal%'
                      or relname like 'quickbooks%' or relname like 'review%'
                      or relname like 'employee%' or relname like 'silo\_chat%'
                      or relname like 'fixed\_asset%' or relname like 'card\_%'
                      or relname like 'accounting\_%' or relname like 'schedule\_%'
                      or relname like 'credit\_facilit%' or relname like 'cash\_forecast%'))
      then 'MISSING — a finance or HR object is offered in the report builder rail; the workbench is for commercial reporting only (RLS is still the boundary, but it should not be OFFERED)'
    when (select count(*) from public.silo_chat_schema_catalog where reportable) = 0
      then 'MISSING — nothing is marked reportable; the report builder rail will be empty'
    else 'ok'
  end as report_builder_reportable;

select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='silo_chat_schema_catalog'
                       and column_name='report_priority')
      then 'MISSING — run 20260902120000_report_builder_start_here.sql'
    when (select count(*) from public.silo_chat_schema_catalog where report_priority = 1) = 0
      then 'MISSING — nothing is marked "Start here"; the report builder rail opens on an undifferentiated alphabetical list'
    when exists (select 1 from public.silo_chat_schema_catalog where report_priority = 1 and not reportable)
      then 'MISSING — an object is starred but not reportable, so it is promoted into a rail it never appears in'
    else 'ok'
  end as report_builder_start_here;

-- ---------------------------------------------------------------------------
-- Cash flow forecast (20260904310000_cash_flow_forecast.sql)
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='credit_facilities')
      then 'MISSING — credit_facilities absent; run 20260904310000_cash_flow_forecast.sql'
    when not exists (select 1 from information_schema.tables
                      where table_schema='public' and table_name='cash_forecast_items')
      then 'MISSING — cash_forecast_items absent'
    when not exists (select 1 from information_schema.check_constraints
                      where constraint_schema = 'public'
                        and constraint_name = 'cash_forecast_items_cadence_matches_kind')
      then 'MISSING — the kind/cadence CHECK is absent; a recurring item could be saved with no '
        || 'cadence (never generates an occurrence) or a one-time item with one (never used, but '
        || 'confusing on the register)'
    else 'ok'
  end as cash_flow_forecast;

-- ---------------------------------------------------------------------------
-- Retired Better Reports inventory archive
-- (20260908120000_drop_retired_better_reports_inventory.sql)
--
-- inventory_on_hand should hold ONLY the current snapshot. The Shopify sync
-- purges and replaces on every run, so anything from a retired source is an
-- archive nothing reads -- it was 3,400,748 rows and ~4.9 GB before it was
-- removed. A non-zero count here means either the migration has not run or a
-- retired pipeline has started writing again.
-- ---------------------------------------------------------------------------
select
  case
    when (select count(*) from public.inventory_on_hand
           where source = 'better_reports') > 0
      then 'MISSING — better_reports rows still present ('
        || (select to_char(count(*),'FM999,999,999') from public.inventory_on_hand
             where source = 'better_reports')
        || ' rows); run 20260908120000_drop_retired_better_reports_inventory.sql'
    when exists (select 1 from pg_indexes
                  where schemaname='public' and tablename='inventory_on_hand'
                    and indexname in ('inventory_on_hand_loc_sku_batch_idx',
                                      'inventory_on_hand_batch_idx'))
      then 'MISSING — the two unused sync_batch_id indexes are back; nothing '
        || 'queries sync_batch_id and every sync run pays to maintain them'
    else 'ok'
  end as inventory_archive_removed;

-- ---------------------------------------------------------------------------
-- Ask SILO catalog: the evidence caveats (20260908150000) are still present.
--
-- These are the schema-side half of the 2026-09-08 evidence-discipline fix;
-- the other half is in the silo-chat edge function's prompt. They matter
-- because a caveat only covers the failure it names: the previous
-- landing-pages description warned against SUMMING the table, and that
-- warning held -- the answer that went wrong did not sum it. It concluded
-- eight collections "don't exist" from a top-N slice instead, which nothing
-- warned about. Descriptions survive refresh_chat_schema_catalog() by
-- design, so a failure here means the migration has not run or something
-- overwrote a description by hand.
-- ---------------------------------------------------------------------------
select
  case
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'shopify_landing_pages_daily'
                        and description like '%ABSENCE IS NOT NONEXISTENCE%')
      then 'MISSING — shopify_landing_pages_daily lost its absence-is-not-'
        || 'nonexistence caveat; run 20260908150000_chat_catalog_evidence_caveats.sql'
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'marketing_kpis_daily'
                        and description like '%GRAIN IS OURS, NOT THE PROVIDER%')
      then 'MISSING — marketing_kpis_daily lost the our-grain-vs-provider-'
        || 'capability caveat; run 20260908150000_chat_catalog_evidence_caveats.sql'
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'sales_by_product_title_daily_v'
                        and description like '%RANKS SALES, NOT AVAILABILITY%')
      then 'MISSING — sales_by_product_title_daily_v lost the availability '
        || 'caveat; run 20260908150000_chat_catalog_evidence_caveats.sql'
    else 'ok'
  end as silo_chat_catalog_evidence_caveats;


-- ---------------------------------------------------------------------------
-- Shopify collections registry (20260909120000): the three tables exist, and
-- the two columns whose NULL semantics are load-bearing are still documented
-- in the Ask SILO catalog.
--
-- published_to_online_store is tri-state (null = UNKNOWN, not "no") and the
-- seo_*_override columns hold overrides only (null = inherits, not
-- "missing SEO"). Both are the kind of fact a reader infers wrongly by
-- default, so if the catalog description loses them the table starts
-- producing confident false findings -- which is the exact failure this
-- registry was built to end.
-- ---------------------------------------------------------------------------
select
  case
    when (select count(*) from information_schema.tables
           where table_schema = 'public'
             and table_name in ('shopify_collections',
                                'shopify_collection_products',
                                'shopify_collection_sync_runs')) < 3
      then 'MISSING — run 20260909120000_shopify_collections_registry.sql'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='products_master'
                        and column_name = 'shopify_product_id')
      then 'MISSING — products_master.shopify_product_id absent; collection '
        || 'membership cannot join to products'
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'shopify_collections'
                        and description like '%TRI-STATE%')
      then 'MISSING — shopify_collections lost the tri-state '
        || 'published_to_online_store note; null will be read as "not published"'
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'shopify_collections'
                        and description like '%OVERRIDES ONLY%')
      then 'MISSING — shopify_collections lost the seo override note; '
        || 'un-customised collections will be reported as missing SEO'
    -- Once the sync shipped (20260909160000) the description had to stop
    -- saying NOT POPULATED YET and start saying how to CHECK -- a registry
    -- is authoritative only for a shop whose latest run finished, and only
    -- as of when it finished. Losing this sentence returns the table to
    -- being read as unconditionally complete.
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'shopify_collections'
                        and description like '%completed_at set%')
      then 'MISSING — shopify_collections no longer tells the model to '
        || 'require a completed sync run before claiming a collection is gone'
    when exists (select 1 from public.silo_chat_schema_catalog
                  where relname = 'shopify_collections'
                    and description like '%NOT POPULATED YET%')
      then 'STALE — shopify_collections still says NOT POPULATED YET, but '
        || 'the collections sync has shipped; run 20260909160000'
    -- The migration seeds these rows with columns = '[]' and then calls
    -- refresh_chat_schema_catalog() to fill them from pg_catalog. If that
    -- call is ever dropped, Ask SILO sees three tables it can name and
    -- describe but whose COLUMNS it does not know, and writes queries
    -- against guessed column names -- the exact failure the catalog exists
    -- to prevent. Caught in review of PR #633, where the refresh had been
    -- run by hand in prod and was missing from the migration, so a rebuild
    -- from apply_all_post_merge.sql would not have reproduced it.
    when exists (select 1 from public.silo_chat_schema_catalog
                  where relname in ('shopify_collections',
                                    'shopify_collection_products',
                                    'shopify_collection_sync_runs')
                    and jsonb_array_length(coalesce(columns, '[]'::jsonb)) = 0)
      then 'MISSING — a collections-registry catalog entry has no columns; '
        || 'run select public.refresh_chat_schema_catalog()'
    else 'ok'
  end as shopify_collections_registry;

-- ── Search Console connection (20260909180000) ──────────────────────────────
-- The whole reason the migration exists: ad_platform_connections' platform
-- CHECK is what stopped the finished Google OAuth plumbing from being reused
-- for Search Console. If either CHECK loses the value, connecting silently
-- fails at the callback's insert with a constraint error and no OAuth error
-- to point at.
select
  case
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_connections_platform_check'
                       and pg_get_constraintdef(oid) like '%search_console%')
      then 'MISSING — ad_platform_connections rejects platform=search_console'
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_oauth_states_platform_check'
                       and pg_get_constraintdef(oid) like '%search_console%')
      then 'MISSING — ad_platform_oauth_states rejects platform=search_console, '
        || 'so google-oauth-start cannot mint a CSRF nonce for it'
    -- Dropping one of the OTHER values while extending the list is the real
    -- risk here, since the constraint is re-typed rather than appended to,
    -- and an existing row would keep working until the next write.
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_connections_platform_check'
                       and pg_get_constraintdef(oid) like '%google_ads%'
                       and pg_get_constraintdef(oid) like '%meta_ads%'
                       and pg_get_constraintdef(oid) like '%tiktok_ads%'
                       and pg_get_constraintdef(oid) like '%ga4%')
      then 'MISSING — extending the platform CHECK dropped an existing platform'
    when not exists (select 1 from information_schema.columns
                     where table_schema = 'public'
                       and table_name = 'ad_platform_connections'
                       and column_name = 'search_console_site_url')
      then 'MISSING — ad_platform_connections.search_console_site_url'
    else 'ok'
  end as search_console_connection;

-- ── Amazon Ads connection (20261120050000) ──────────────────────────────────
-- Amazon adds no table: marketing_kpis_daily.platform has been a name-shape
-- CHECK since 20261103080000, so 'amazon_ads' needs nothing there. What it
-- does need is the two platform CHECKs, the profile/region pair, and the
-- nightly's job_type -- and each one fails in a way that is hard to read from
-- the outside. Without the connections CHECK the OAuth callback dies on its
-- insert with a constraint error and no OAuth error to point at; without the
-- states CHECK amazon-oauth-start cannot even mint a nonce; without
-- amazon_region the sync has a profile id and no host to send it to; without
-- the job_type the nightly's own sync_jobs insert is refused AFTER the data
-- has been fetched and written.
select
  case
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_connections_platform_check'
                       and pg_get_constraintdef(oid) like '%amazon_ads%')
      then 'MISSING — ad_platform_connections rejects platform=amazon_ads'
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_oauth_states_platform_check'
                       and pg_get_constraintdef(oid) like '%amazon_ads%')
      then 'MISSING — ad_platform_oauth_states rejects platform=amazon_ads, '
        || 'so amazon-oauth-start cannot mint a CSRF nonce for it'
    -- Same re-typing risk as the Search Console block above, now including
    -- search_console itself: the list is replaced, never appended to.
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_connections_platform_check'
                       and pg_get_constraintdef(oid) like '%google_ads%'
                       and pg_get_constraintdef(oid) like '%meta_ads%'
                       and pg_get_constraintdef(oid) like '%tiktok_ads%'
                       and pg_get_constraintdef(oid) like '%ga4%'
                       and pg_get_constraintdef(oid) like '%search_console%')
      then 'MISSING — extending the platform CHECK for Amazon dropped an existing platform'
    when (select count(*) from information_schema.columns
          where table_schema = 'public'
            and table_name = 'ad_platform_connections'
            and column_name in ('amazon_profile_id', 'amazon_region')) < 2
      then 'MISSING — ad_platform_connections.amazon_profile_id / amazon_region'
    -- A region outside Amazon's three hosts is a connection that 401s on
    -- every call, so the column refuses one rather than storing it.
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_connections_amazon_region_check'
                       and pg_get_constraintdef(oid) like '%NA%'
                       and pg_get_constraintdef(oid) like '%EU%'
                       and pg_get_constraintdef(oid) like '%FE%')
      then 'MISSING — ad_platform_connections.amazon_region accepts any region'
    when not exists (select 1 from pg_constraint
                     where conname = 'sync_jobs_job_type_check'
                       and conrelid = 'public.sync_jobs'::regclass
                       and pg_get_constraintdef(oid) like '%amazon_ads_kpis%')
      then 'MISSING — sync_jobs rejects job_type=amazon_ads_kpis, so the nightly Amazon sync cannot record a run'
    -- Without this the account picker saves the profile and then cannot queue
    -- the first import, leaving a connection that tests fine and imports
    -- nothing until the nightly.
    when not exists (select 1 from pg_constraint
                     where conrelid = 'public.integration_bootstrap_jobs'::regclass
                       and contype = 'c'
                       and pg_get_constraintdef(oid) like '%integration%'
                       and pg_get_constraintdef(oid) like '%amazon_ads%')
      then 'MISSING — integration_bootstrap_jobs rejects integration=amazon_ads, so a new Amazon connection cannot queue its first import'
    else 'ok'
  end as amazon_ads_connection;

-- ── Search Console daily tables (20260910180000) ────────────────────────────
-- Three grains, three tables, and the site table carrying the per-day
-- attribution the probe measured (query cut recovers 56.9% of clicks). The
-- checks are about what makes the tables HONEST, not merely present: the
-- generated unattributed columns, service-role-only writes, the job_type
-- value the nightly inserts, and the catalog caveats the model reads.
select
  case
    when (select count(*) from information_schema.tables
          where table_schema = 'public'
            and table_name in ('search_console_site_daily', 'search_console_page_daily', 'search_console_query_daily')) < 3
      then 'MISSING — run 20260910180000_search_console_daily.sql'
    when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relrowsecurity
            and c.relname in ('search_console_site_daily', 'search_console_page_daily', 'search_console_query_daily')) < 3
      then 'CRITICAL — a search_console_* table has RLS disabled'
    when exists (select 1 from pg_policies
                 where schemaname = 'public' and tablename like 'search\_console\_%\_daily'
                   and cmd <> 'SELECT')
      then 'CRITICAL — a search_console_* table has a client write policy; writes are the sync''s alone'
    when not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'search_console_site_daily'
                       and column_name = 'unattributed_query_click_share'
                       and is_generated = 'ALWAYS')
      then 'MISSING — search_console_site_daily.unattributed_query_click_share is not a generated column'
    when not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'search_console_page_daily'
                       and column_name = 'page_path' and is_generated = 'ALWAYS')
      then 'MISSING — search_console_page_daily.page_path is not a generated column'
    when not exists (select 1 from pg_constraint
                     where conname = 'sync_jobs_job_type_check'
                       and pg_get_constraintdef(oid) like '%search_console_daily%')
      then 'MISSING — sync_jobs rejects job_type=search_console_daily; the nightly cannot record a run'
    -- The constraint is rewritten from its live definition; if that ever
    -- regresses to a retyped list, an older value goes missing first.
    when not exists (select 1 from pg_constraint
                     where conname = 'sync_jobs_job_type_check'
                       and pg_get_constraintdef(oid) like '%collections_sync%'
                       and pg_get_constraintdef(oid) like '%landing_pages_sync%'
                       and pg_get_constraintdef(oid) like '%ga4_kpis%')
      then 'MISSING — extending sync_jobs_job_type_check dropped an existing value'
    when (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
          where t.tgname = 'stamp_company_entity_id' and not t.tgisinternal
            and c.relname in ('search_console_site_daily', 'search_console_page_daily', 'search_console_query_daily')) < 3
      then 'MISSING — a search_console_* table has no stamp_company_entity_id trigger; run attach_stamp_company_entity_id_triggers()'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname = 'search_console_site_daily'
                       and description like '%QUERY ATTRIBUTION IS PARTIAL%')
      then 'MISSING — search_console_site_daily lost its partial-attribution caveat'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname = 'search_console_query_daily'
                       and description like '%DELIBERATELY INCOMPLETE%')
      then 'MISSING — search_console_query_daily lost its deliberately-incomplete caveat'
    -- 20260910180000 shipped the PAGE row saying a missing page row "genuinely
    -- had no search clicks". Google does not guarantee every row is returned,
    -- so that sentence teaches the exact negative-claim-from-a-partial-list
    -- error this project exists to prevent. 20260910190000 replaces it; this
    -- fails if the wrong sentence is ever back or the correction is absent.
    when exists (select 1 from public.silo_chat_schema_catalog
                 where relname in ('search_console_page_daily', 'search_console_site_daily')
                   and (description like '%genuinely had no search clicks%'
                        or description like '%Page attribution is complete on clicks%'))
      then 'CRITICAL — a search_console_* catalog row again claims page absence means zero clicks; run 20260910190000_search_console_page_absence_caveat.sql'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname = 'search_console_page_daily'
                       and description like '%ABSENCE IS NOT ZERO%')
      then 'MISSING — search_console_page_daily lacks its absence-is-not-zero caveat; run 20260910190000_search_console_page_absence_caveat.sql'
    -- Preserve uncertainty about repeated row counts.
    when (select count(*) from public.silo_chat_schema_catalog
          where relname in ('search_console_query_daily', 'search_console_site_daily')
            and description like '%QUERY ROW OBSERVATION%') < 2
      then 'MISSING — search_console query/site rows lack the query row observation caveat; run 20260910200000_search_console_query_cap_caveat.sql'
    when exists (select 1 from public.silo_chat_schema_catalog
                 where relname in ('search_console_query_daily', 'search_console_site_daily')
                   and description like '%PER-DAY ROW CAP:%')
      then 'CRITICAL — unsupported 5,000-row cap claim has returned'
    -- /v2/seo-overview.html reads through three RPCs (20260910210000). They
    -- must exist, be callable by authenticated, and NOT by anon -- Supabase's
    -- default privileges re-grant EXECUTE on new public functions to anon.
    when (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname in ('search_console_overview', 'search_console_top_pages', 'search_console_top_queries')) < 3
      then 'MISSING — an SEO overview RPC is absent; run 20260910210000_search_console_overview_rpcs.sql'
    when has_function_privilege('anon', 'public.search_console_overview(integer, date)', 'execute')
      or has_function_privilege('anon', 'public.search_console_top_pages(integer, date, integer)', 'execute')
      or has_function_privilege('anon', 'public.search_console_top_queries(integer, date, integer)', 'execute')
      then 'CRITICAL — anon can execute an SEO overview RPC; revoke it (20260910210000 does)'
    when not has_function_privilege('authenticated', 'public.search_console_overview(integer, date)', 'execute')
      then 'MISSING — authenticated cannot execute search_console_overview; the SEO overview page cannot load'
    when exists (select 1 from public.silo_chat_schema_catalog
                 where relname like 'search\_console\_%\_daily'
                   and jsonb_array_length(coalesce(columns, '[]'::jsonb)) = 0)
      then 'MISSING — a search_console_* catalog entry has no columns; run select public.refresh_chat_schema_catalog()'
    else 'ok'
  end as search_console_daily_tables;

-- ── Search Console: the newest completed run wins (20260914130000) ──────────
-- The nightly and the manual backfill overlap with no concurrency gate. The
-- retirement sweep is ordered by synced_at in the sync core, but a plain
-- upsert from an OLDER run resuming after a newer one completed would still
-- rewrite shared identities and the site totals with the older payload. One
-- BEFORE trigger on all three tables refuses that: an update older than the
-- stored row, or a detail insert for a day whose site row a newer run has
-- already written. Without it "overlap is safe" (backfill.yml) is false.
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'search_console_reject_stale_write')
      then 'MISSING — run 20260914130000_search_console_newest_run_wins.sql'
    when (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
          where t.tgname = 'trg_search_console_newest_run_wins' and not t.tgisinternal
            and c.relname in ('search_console_site_daily', 'search_console_page_daily', 'search_console_query_daily')) < 3
      then 'CRITICAL — trg_search_console_newest_run_wins is not on all three search_console_*_daily tables; '
        || 'an older overlapping run can overwrite a newer completed one'
    -- Both halves of the rule must survive an edit: the update guard and the
    -- site-row-newer insert guard.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'search_console_reject_stale_write'
                       and pg_get_functiondef(p.oid) ~ 'new\.synced_at[[:space:]]*<[[:space:]]*old\.synced_at'
                       and pg_get_functiondef(p.oid) ~ 's\.synced_at[[:space:]]*>[[:space:]]*new\.synced_at')
      then 'CRITICAL — search_console_reject_stale_write() lost one half of the newest-run-wins rule'
    else 'ok'
  end as search_console_newest_run_wins;

-- ── Per-shop product/SKU mapping (20260909200000) ───────────────────────────
-- products_master is one row per (company, sku), so its shopify_product_id is
-- whichever store synced last -- measured 2026-09-09: 26.9% of sold SKUs exist
-- in more than one shop, and 43% of stamped rows are contested. This table is
-- what makes collection membership joinable to sales/inventory at all, so the
-- checks below are about the properties that make it CORRECT, not merely
-- present.
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shopify_product_skus')
      then 'MISSING — shopify_product_skus'
    -- Identity must be the VARIANT. A unique index on (company, shop, sku)
    -- would silently re-introduce the collapse this table exists to undo.
    when not exists (select 1 from pg_indexes
                     where schemaname='public' and indexname='shopify_product_skus_identity')
      then 'MISSING — shopify_product_skus_identity unique index (company, shop_domain, shopify_variant_id)'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='shopify_product_skus' and c.relrowsecurity)
      then 'MISSING — RLS not enabled on shopify_product_skus'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='shopify_product_skus'
                       and qual like '%active_company_id%')
      then 'MISSING — shopify_product_skus select policy is not company-scoped'
    when exists (select 1 from pg_policies
                 where schemaname='public' and tablename='shopify_product_skus'
                   and cmd in ('INSERT','UPDATE','DELETE','ALL'))
      then 'UNEXPECTED — shopify_product_skus has a client write policy; it is sync-owned'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='shopify_collection_skus_v')
      then 'MISSING — shopify_collection_skus_v'
    -- sku_unresolved is the honesty column: without it a caller cannot tell
    -- "this collection has no more products" from "we have not mapped them
    -- yet", and a create-or-replace that drops it does not error.
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='shopify_collection_skus_v'
                       and column_name='sku_unresolved')
      then 'MISSING — shopify_collection_skus_v lost sku_unresolved; unmapped products become indistinguishable from absent ones'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='shopify_collection_skus_v'
                       and 'security_invoker=true' = any(c.reloptions))
      then 'MISSING — shopify_collection_skus_v is not security_invoker'
    when exists (select 1 from public.silo_chat_schema_catalog
                 where relname in ('shopify_product_skus','shopify_collection_skus_v')
                   and jsonb_array_length(coalesce(columns,'[]'::jsonb)) = 0)
      then 'MISSING — a product-SKU catalog entry has no columns; run select public.refresh_chat_schema_catalog()'
    -- The table looks like a registry and is not one. Losing this sentence
    -- invites exactly the absence-means-nonexistence claim the collections
    -- work was built to stop.
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='shopify_product_skus' and description like '%NOT A REGISTRY%')
      then 'MISSING — shopify_product_skus catalog entry no longer says it is not a registry'
    else 'ok'
  end as shopify_product_sku_mapping;

-- ── Page inspection (20260909220000) ────────────────────────────────────────
-- shopify_shop_domains IS a security boundary: a row in it authorises an
-- outbound fetch from our infrastructure. The checks that matter are that it
-- stays sync-owned and company-scoped, not merely that it exists.
select
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='shopify_shop_domains')
      then 'MISSING — shopify_shop_domains'
    when exists (select 1 from pg_policies
                 where schemaname='public' and tablename='shopify_shop_domains'
                   and cmd in ('INSERT','UPDATE','DELETE','ALL'))
      then 'CRITICAL — shopify_shop_domains has a client write policy; a row here '
        || 'authorises page-inspect to fetch that host'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='shopify_shop_domains'
                       and qual like '%active_company_id%')
      then 'MISSING — shopify_shop_domains select policy is not company-scoped'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='shopify_shop_domains' and c.relrowsecurity)
      then 'MISSING — RLS not enabled on shopify_shop_domains'
    when not exists (select 1 from pg_indexes
                     where schemaname='public' and indexname='shopify_shop_domains_identity')
      then 'MISSING — shopify_shop_domains_identity unique index (company, host)'
    when not exists (select 1 from information_schema.tables
                     where table_schema='public' and table_name='page_inspections')
      then 'MISSING — page_inspections'
    when exists (select 1 from pg_policies
                 where schemaname='public' and tablename='page_inspections'
                   and cmd in ('INSERT','UPDATE','DELETE','ALL'))
      then 'UNEXPECTED — page_inspections has a client write policy; a hand-written '
        || 'row would look like a capture that never happened'
    -- Completeness columns. A capture without them cannot be compared to
    -- another capture honestly, which is the only reason to store one.
    when (select count(*) from information_schema.columns
          where table_schema='public' and table_name='page_inspections'
            and column_name in ('fetched_at','is_truncated','fetch_error','redirect_chain')) <> 4
      then 'MISSING — page_inspections lost a completeness column '
        || '(fetched_at / is_truncated / fetch_error / redirect_chain)'
    -- The catalog entry must keep saying this is not search data, or the model
    -- will be invited to read meta_robots as an indexing observation.
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='page_inspections'
                       and description like '%no Search Console or search-engine data%')
      then 'MISSING — page_inspections catalog entry no longer disclaims search data'
    when exists (select 1 from public.silo_chat_schema_catalog
                 where relname in ('page_inspections','shopify_shop_domains')
                   and jsonb_array_length(coalesce(columns,'[]'::jsonb)) = 0)
      then 'MISSING — a page-inspection catalog entry has no columns; run select public.refresh_chat_schema_catalog()'
    else 'ok'
  end as page_inspection;

-- ── SEO project workflow (20260909240000) ───────────────────────────────────
-- The two invariants are STRUCTURAL, so they are checked structurally here.
-- Behaviour (triggers, constraints, what the view derives) is exercised
-- against a real database by scripts/sql/verify_seo_workflow.sql.
select
  case
    when (select count(*) from information_schema.tables
          where table_schema='public'
            and table_name in ('seo_projects','seo_tasks','seo_task_revisions',
                               'seo_task_publications','seo_measurements','seo_approvers')) <> 6
      then 'MISSING — an SEO workflow table'
    -- INVARIANT 1, enforced by ABSENCE. If a publication/published/live column
    -- ever appears on seo_tasks, approval can advance it and the guarantee is
    -- gone -- publication must stay the existence of an evidence row.
    when exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='seo_tasks'
                   and (column_name like '%publish%' or column_name = 'is_live'))
      then 'CRITICAL — seo_tasks grew a publication column; approval can now mark '
        || 'something live without evidence. Publication belongs in seo_task_publications'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='can_approve_seo_tasks')
      then 'MISSING — can_approve_seo_tasks()'
    -- It must not quietly widen to every membership admin: 28 of 29 profiles
    -- here carry that role.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='can_approve_seo_tasks'
                   and pg_get_functiondef(p.oid) like '%is_admin_user%')
      then 'CRITICAL — can_approve_seo_tasks() now calls is_admin_user(), which passes '
        || 'for nearly every profile in this company'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='can_approve_seo_tasks'
                       and pg_get_functiondef(p.oid) like '%active_company_id%')
      then 'CRITICAL — can_approve_seo_tasks() no longer scopes the grant to the '
        || 'active company; an approver at one tenant could approve at another'
    -- Approval enforcement lives in the UPDATE policy's WITH CHECK.
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='seo_tasks'
                       and policyname='seo_tasks_update'
                       and with_check like '%can_approve_seo_tasks%')
      then 'CRITICAL — seo_tasks_update no longer gates the approved state server-side'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='seo_tasks'
                       and policyname='seo_tasks_insert'
                       and with_check like '%can_approve_seo_tasks%')
      then 'CRITICAL — a task can be INSERTED already approved'
    -- Revisions are trigger-written history; a client write policy would let
    -- someone rewrite what a page was asked to say.
    when exists (select 1 from pg_policies
                 where schemaname='public' and tablename='seo_task_revisions'
                   and cmd in ('INSERT','UPDATE','DELETE','ALL'))
      then 'CRITICAL — seo_task_revisions has a client write policy; history is rewritable'
    when not exists (select 1 from pg_trigger
                     where tgname='trg_record_seo_task_revision' and not tgisinternal)
      then 'MISSING — trg_record_seo_task_revision'
    when not exists (select 1 from pg_trigger
                     where tgname in ('trg_seo_measurement_window', 'trg_seo_baseline_precedes_publication') and not tgisinternal)
      then 'MISSING — trg_seo_measurement_window (invariant 2; named trg_seo_baseline_precedes_publication before 20260914120000)'
    when not exists (select 1 from pg_constraint
                     where conname='seo_task_publications_verified_needs_evidence')
      then 'MISSING — a verified_capture publication can be recorded with no evidence'
    -- The measurement columns that make a number comparable to another number.
    when (select count(*) from information_schema.columns
          where table_schema='public' and table_name='seo_measurements'
            and column_name in ('source','period_start','period_end','captured_at',
                                'dimensions','filters','is_complete','window_kind')) <> 8
      then 'MISSING — seo_measurements lost a provenance column'
    -- The grant table is written from a browser (/v2/backend.html), so it needs
    -- the same backstops silo_chat_managers has. Both were absent on every
    -- table created 2026-09-09 (20260910130000).
    when not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                     where c.relname='seo_approvers' and t.tgname='stamp_company_entity_id'
                       and not t.tgisinternal)
      then 'MISSING — seo_approvers has no stamp_company_entity_id trigger; run attach_stamp_company_entity_id_triggers()'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='seo_approvers'
                       and column_name='granted_by' and column_default like '%auth.uid()%')
      then 'MISSING — seo_approvers.granted_by has no auth.uid() default (20260910130000)'
    when not exists (select 1 from information_schema.views
                     where table_schema='public' and table_name='seo_tasks_v')
      then 'MISSING — seo_tasks_v'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='seo_tasks_v'
                       and 'security_invoker=true' = any(c.reloptions))
      then 'MISSING — seo_tasks_v is not security_invoker'
    -- The catalog must keep telling the model both rules, or it will read a
    -- delta as a result and an approval as a launch.
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_measurements'
                       and description like '%not proof that the change caused it%')
      then 'MISSING — seo_measurements catalog entry lost the causation caveat'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_tasks'
                       and description like '%NO PUBLICATION COLUMN%')
      then 'MISSING — seo_tasks catalog entry no longer says approval is not publication'
    when exists (select 1 from public.silo_chat_schema_catalog
                 where relname like 'seo\_%'
                   and jsonb_array_length(coalesce(columns,'[]'::jsonb)) = 0)
      then 'MISSING — an SEO catalog entry has no columns; run select public.refresh_chat_schema_catalog()'
    else 'ok'
  end as seo_project_workflow;

-- ── SEO workflow integrity (20260909260000, corrective) ─────────────────────
-- Each check here corresponds to a gap review found in 20260909220000 /
-- 20260909240000. They are separate from the block above because losing one of
-- these does not remove a table -- it silently removes a guarantee.
select
  case
    -- Tenant identity tied to the PARENT ROW. A single-column FK lets a child
    -- carry company A while citing company B's parent, and every downstream
    -- join uses the child's own company id, so the row looks native.
    when (select count(*) from pg_constraint
          where conname in ('seo_tasks_project_company_fkey',
                            'seo_task_revisions_task_company_fkey',
                            'seo_task_publications_task_company_fkey',
                            'seo_task_publications_inspection_company_fkey',
                            'seo_measurements_project_company_fkey',
                            'seo_measurements_task_company_fkey',
                            'seo_measurements_evidence_company_fkey')) <> 7
      then 'CRITICAL — a composite company-scoped foreign key is missing; a child row '
        || 'can cite another tenant''s parent while carrying its own company id'
    -- If the old single-column FKs came back they would coexist with the
    -- composite ones and the weaker one would not be noticed.
    when exists (select 1 from pg_constraint
                 where conname in ('seo_tasks_project_id_fkey',
                                   'seo_task_publications_task_id_fkey',
                                   'seo_measurements_task_id_fkey',
                                   'seo_measurements_project_id_fkey'))
      then 'CRITICAL — a single-column FK was reintroduced alongside the composite one'
    when not exists (select 1 from pg_constraint where conname='seo_projects_id_company_key')
      then 'MISSING — seo_projects (id, company_entity_id) unique key'
    when not exists (select 1 from pg_constraint where conname='page_inspections_id_company_key')
      then 'MISSING — page_inspections (id, company_entity_id) unique key'
    -- The baseline invariant needs BOTH directions: either row can arrive
    -- second. With only the measurement-side trigger, the ordering could be
    -- established and then invalidated by a later publication.
    when not exists (select 1 from pg_trigger
                     where tgname='trg_check_publication_after_baselines' and not tgisinternal)
      then 'CRITICAL — publications are not checked against existing baselines; the '
        || 'baseline invariant can be bypassed by recording the publication second'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_baseline_conflicts')
      then 'MISSING — seo_baseline_conflicts(), the shared definition both triggers use'
    -- Same-day windows. Publication carries a time, a daily window does not, so
    -- >= is required: a baseline ending on the publication date straddles it.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_baseline_conflicts'
                       and pg_get_functiondef(p.oid) like '%>=%')
      then 'CRITICAL — seo_baseline_conflicts no longer rejects a baseline ending ON '
        || 'the publication date'
    -- The allowlist comment must not go back to claiming the host check alone
    -- excludes private addresses. It does not: it stops an attacker NAMING one.
    when not exists (select 1 from pg_description d
                     join pg_class c on c.oid = d.objoid
                     where c.relname='shopify_shop_domains' and d.objsubid=0
                       and d.description like '%necessary and NOT sufficient%')
      then 'MISSING — shopify_shop_domains comment no longer states the allowlist is '
        || 'insufficient on its own; address validation at fetch time is what covers it'
    else 'ok'
  end as seo_workflow_integrity;

-- ── SEO measurement capture (20260914120000) ─────────────────────────────────
-- The doc promised a deterministic baseline function since 2026-09-08 and none
-- existed; these are the pieces that make a measurement reproducible and the
-- publication sequence enforced. Losing any one of them removes a guarantee
-- without removing a table.
select
  case
    when to_regprocedure('public.seo_capture_measurements(uuid,text,date,date)') is null
      then 'MISSING — seo_capture_measurements(); run 20260914120000_seo_measurement_capture.sql'
    when to_regprocedure('public.seo_follow_up_window(uuid,integer)') is null
      then 'MISSING — seo_follow_up_window()'
    when has_function_privilege('anon', 'public.seo_capture_measurements(uuid,text,date,date)', 'execute')
      or has_function_privilege('anon', 'public.seo_follow_up_window(uuid,integer)', 'execute')
      then 'CRITICAL — anon can execute an SEO measurement function'
    when not has_function_privilege('authenticated', 'public.seo_capture_measurements(uuid,text,date,date)', 'execute')
      then 'MISSING — authenticated cannot execute seo_capture_measurements'
    -- SECURITY DEFINER is load-bearing the other way round: the insert policy
    -- refuses the two captured sources from every client, so the function is
    -- the only writer of a captured number. An INVOKER version would be
    -- refused by that policy and the capture would silently stop working.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'seo_capture_measurements' and p.prosecdef)
      then 'CRITICAL — seo_capture_measurements is not SECURITY DEFINER; the insert policy would refuse its own writes'
    when not exists (select 1 from pg_policies
                     where schemaname = 'public' and tablename = 'seo_measurements'
                       and policyname = 'seo_measurements_insert'
                       and with_check like '%search_console_page%' and with_check like '%shopify_landing_pages%')
      then 'CRITICAL — seo_measurements_insert lets a client type in a captured source; a baseline is only as reproducible as the function'
    when not exists (select 1 from pg_indexes
                     where schemaname = 'public' and tablename = 'seo_measurements'
                       and indexname = 'seo_measurements_capture_identity')
      then 'MISSING — seo_measurements_capture_identity; a concurrent capture can duplicate a frozen window'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'check_publication_after_baselines'
                       and pg_get_functiondef(p.oid) like '%follow_up%')
      then 'CRITICAL — a correction publication can land inside an existing follow-up window'
    -- Publication requires approval (the converse of invariant 1) and cannot
    -- be future-dated.
    when not exists (select 1 from pg_trigger where tgname = 'trg_seo_publication_admissible' and not tgisinternal)
      then 'CRITICAL — a publication can be recorded for an unapproved task; trg_seo_publication_admissible is missing'
    -- Both window kinds are ordered: baseline before the first publication,
    -- follow-up after the last. The one-sided predecessor must be gone.
    when not exists (select 1 from pg_trigger where tgname = 'trg_seo_measurement_window' and not tgisinternal)
      then 'CRITICAL — seo_measurements windows are not ordered against publications; trg_seo_measurement_window is missing'
    when exists (select 1 from pg_trigger where tgname = 'trg_seo_baseline_precedes_publication' and not tgisinternal)
      then 'STALE — the one-sided baseline trigger is still attached beside the two-sided one'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'check_seo_measurement_window'
                       and pg_get_functiondef(p.oid) like '%follow_up%')
      then 'CRITICAL — check_seo_measurement_window() no longer orders follow-up windows'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname = 'seo_measurements' and description like '%CAPTURE, DO NOT TYPE%')
      then 'MISSING — seo_measurements catalog entry does not point the model at seo_capture_measurements()'
    else 'ok'
  end as seo_measurement_capture;

-- ── Baseline boundary is a BUSINESS date (20260909300000, corrective) ───────
-- seo_baseline_conflicts() compared a date against timestamptz::date, which
-- reads the session TimeZone, while being declared IMMUTABLE. Measured on this
-- database: '2026-09-01T02:00:00Z'::date is 2026-09-01 under UTC and
-- 2026-08-31 under America/Los_Angeles -- so the boundary the whole invariant
-- rests on moved with a connection setting, and IMMUTABLE let the planner fold
-- a result computed under one timezone for reuse under another.
select
  case
    -- Since 20260924130100 the business timezone is an ARGUMENT (the row's
    -- company's), not the Pacific literal; either way it must be explicit.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_baseline_conflicts'
                       and pg_get_functiondef(p.oid) like '%at time zone p_tz%')
      then 'CRITICAL — seo_baseline_conflicts() no longer pins the publication date to '
        || 'the company''s business timezone; the baseline boundary moves with the session TimeZone '
        || '(run 20260924130100_business_timezone_seo.sql)'
    -- The bare cast is what made it session-dependent. If it comes back the
    -- explicit conversion has been undone.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='seo_baseline_conflicts'
                   and pg_get_functiondef(p.oid) ~ 'p_published[[:space:]]*::[[:space:]]*date')
      then 'CRITICAL — seo_baseline_conflicts() is back to p_published::date, which reads '
        || 'the session TimeZone'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_baseline_conflicts'
                       and p.provolatile = 'i')
      then 'MISSING — seo_baseline_conflicts() is no longer IMMUTABLE; it is called from '
        || 'triggers on both sides of the invariant and from a WHERE clause'
    else 'ok'
  end as seo_baseline_business_timezone;

-- ── SEO competitor / SERP observations (20260926120000) ─────────────────────
-- Two facts the schema keeps distinguishable, checked structurally: an
-- observation is append-only and provider/person-written (no client write
-- policy on the three observation tables), and a run records what it ASKED
-- about (seo_serp_run_keywords) so "observed, nothing returned" is a stored
-- zero and "never observed" is an absent row. Behaviour is exercised by
-- scripts/tests/seo-serp-database.test.mjs against a real PostgreSQL.
select
  case
    when (select count(*) from information_schema.tables
          where table_schema='public'
            and table_name in ('seo_keyword_set','seo_competitor_domains','seo_serp_runs',
                               'seo_serp_run_keywords','seo_serp_observations')) <> 5
      then 'MISSING — an SEO SERP table (20260926120000)'
    when exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                 where n.nspname='public'
                   and c.relname in ('seo_keyword_set','seo_competitor_domains','seo_serp_runs',
                                     'seo_serp_run_keywords','seo_serp_observations')
                   and not c.relrowsecurity)
      then 'CRITICAL — an SEO SERP table has RLS disabled'
    -- Observations, runs and keyword requests are written by the provider
    -- sync (service role) or seo_import_manual_serp_observations() ONLY. A
    -- client write policy would let a person type a ranking.
    when exists (select 1 from pg_policies
                 where schemaname='public'
                   and tablename in ('seo_serp_runs','seo_serp_run_keywords','seo_serp_observations')
                   and cmd in ('INSERT','UPDATE','DELETE','ALL'))
      then 'CRITICAL — a SERP observation table has a client write policy; a ranking can be typed in'
    when (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
          where t.tgname='trg_seo_serp_newest_run_wins' and not t.tgisinternal
            and c.relname in ('seo_serp_runs','seo_serp_run_keywords','seo_serp_observations')) <> 3
      then 'MISSING — trg_seo_serp_newest_run_wins is not on all three SERP tables; an older run can overwrite a newer one'
    -- Every observation names its date, location, device and source as a
    -- NOT NULL column. Loosening one makes rows incomparable.
    when (select count(*) from information_schema.columns
          where table_schema='public' and table_name='seo_serp_observations'
            and column_name in ('provider','observed_on','location_name','language_code','device','search_engine','position','domain','url')
            and is_nullable='NO') <> 9
      then 'CRITICAL — seo_serp_observations lost a NOT NULL on a provenance column'
    when not exists (select 1 from pg_constraint
                     where conname in ('seo_serp_observations_run_company_fkey','seo_serp_observations_keyword_company_fkey',
                                       'seo_serp_run_keywords_run_company_fkey','seo_serp_run_keywords_keyword_company_fkey')
                     having count(*) = 4)
      then 'MISSING — a SERP composite FK (tenant identity tied to the parent row)'
    -- An observation names a keyword the run ASKED about, or the share view's
    -- numerator and denominator drift apart.
    when not exists (select 1 from pg_constraint where conname='seo_serp_observations_requested_keyword_fkey')
      then 'MISSING — seo_serp_observations_requested_keyword_fkey; a result can land in a run that never asked for its keyword'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_import_manual_serp_observations' and p.prosecdef)
      then 'MISSING — seo_import_manual_serp_observations() (SECURITY DEFINER, the one client-side writer)'
    when has_function_privilege('anon', 'public.seo_import_manual_serp_observations(jsonb,date,text,text,text)', 'execute')
      then 'CRITICAL — anon can execute seo_import_manual_serp_observations()'
    when not has_function_privilege('authenticated', 'public.seo_import_manual_serp_observations(jsonb,date,text,text,text)', 'execute')
      then 'MISSING — authenticated cannot execute seo_import_manual_serp_observations()'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_import_manual_serp_observations'
                       and pg_get_functiondef(p.oid) like '%k.company_entity_id = v_company%')
      then 'CRITICAL — the manual import no longer scopes keyword lookups to the caller''s company'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='seo_derive_keyword_candidates' and p.prosecdef)
      then 'CRITICAL — seo_derive_keyword_candidates() became SECURITY DEFINER; it must read registries under the caller''s RLS'
    when has_function_privilege('anon', 'public.seo_derive_keyword_candidates(integer)', 'execute')
      then 'CRITICAL — anon can execute seo_derive_keyword_candidates()'
    when (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public'
            and c.relname in ('seo_serp_observations_v','seo_keyword_landscape_v','seo_competitor_share_v')
            and 'security_invoker=true' = any(c.reloptions)) <> 3
      then 'MISSING — an SEO SERP view is absent or not security_invoker'
    -- The landscape carries BOTH measures under different names; collapsing
    -- them would hand an observed rank off as a Search Console average.
    when (select count(*) from information_schema.columns
          where table_schema='public' and table_name='seo_keyword_landscape_v'
            and column_name in ('our_serp_position','search_console_avg_position_28d','results_in_latest_run','our_serp_movement')) <> 4
      then 'MISSING — seo_keyword_landscape_v lost a load-bearing column'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='seo_competitor_share_v' and column_name='keywords_observed')
      then 'MISSING — seo_competitor_share_v.keywords_observed (the only valid denominator)'
    when not exists (select 1 from pg_constraint
                     where conname='sync_jobs_job_type_check'
                       and pg_get_constraintdef(oid) like '%seo_serp_weekly%')
      then 'MISSING — sync_jobs.job_type does not allow seo_serp_weekly'
    -- The catalog must keep telling the model that absence is not a rank.
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_serp_observations' and description like '%NEVER OBSERVED%')
      then 'MISSING — seo_serp_observations catalog entry lost the never-observed caveat'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_keyword_landscape_v' and description like '%two different measures%')
      then 'MISSING — seo_keyword_landscape_v catalog entry no longer separates observed rank from Search Console average'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_competitor_share_v' and description like '%keywords_observed%')
      then 'MISSING — seo_competitor_share_v catalog entry no longer names its denominator'
    else 'ok'
  end as seo_competitor_serp;

-- ── SEO SERP provider sync (20260926140000) ─────────────────────────────────
-- The weekly DataForSEO fetch is bounded by a per-company schedule row that
-- is OFF by default and approver-only, and resumable through a ledger no
-- client can write. Losing either turns a $0.72/week fetch into an unbounded
-- or double-paid one.
select
  case
    when (select count(*) from information_schema.tables
          where table_schema='public' and table_name in ('seo_serp_schedules','seo_serp_provider_tasks')) <> 2
      then 'MISSING — seo_serp_schedules / seo_serp_provider_tasks (20260926140000)'
    when (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relname in ('seo_serp_schedules','seo_serp_provider_tasks') and c.relrowsecurity) <> 2
      then 'CRITICAL — RLS is off on a SERP sync table'
    when (select column_default from information_schema.columns
          where table_schema='public' and table_name='seo_serp_schedules' and column_name='is_active') <> 'false'
      then 'CRITICAL — seo_serp_schedules.is_active no longer defaults to false; a new company would spend on the provider unasked'
    when not exists (select 1 from pg_policies
                     where schemaname='public' and tablename='seo_serp_schedules' and policyname='seo_serp_schedules_write'
                       and qual like '%can_approve_seo_tasks%' and with_check like '%can_approve_seo_tasks%')
      then 'CRITICAL — seo_serp_schedules_write is not approver-gated'
    when exists (select 1 from pg_policies
                 where schemaname='public' and tablename='seo_serp_provider_tasks' and cmd <> 'SELECT')
      then 'CRITICAL — a client write policy exists on seo_serp_provider_tasks; the ledger is service-role only'
    when not exists (select 1 from pg_constraint where conname='seo_serp_schedules_one_per_company')
      then 'MISSING — seo_serp_schedules_one_per_company'
    when not exists (select 1 from pg_constraint where conname='seo_serp_schedules_devices_valid')
      then 'MISSING — seo_serp_schedules_devices_valid (devices must be a non-empty distinct subset of desktop/mobile)'
    when (select count(*) from pg_constraint
          where conname in ('seo_serp_provider_tasks_run_company_fkey','seo_serp_provider_tasks_keyword_company_fkey')) <> 2
      then 'MISSING — a seo_serp_provider_tasks composite FK'
    when (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
          where c.relname in ('seo_serp_schedules','seo_serp_provider_tasks')
            and t.tgname = 'stamp_company_entity_id' and not t.tgisinternal) <> 2
      then 'MISSING — a SERP sync table has no company stamp trigger'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_serp_provider_tasks' and is_hidden)
      then 'MISSING — seo_serp_provider_tasks is not hidden from the Ask SILO index (it is a ledger, not a ranking source)'
    else 'ok'
  end as seo_serp_provider_sync;

-- ── Keyword-candidate rollup (20260926150000) ────────────────────────────────
-- seo_derive_keyword_candidates() read 405k Search Console rows at click time
-- and took 27.9 s against the browser role's 8 s statement_timeout. It now
-- reads a nightly rollup through a tenant-filtered wrapper; the same four
-- things as the wow rollup have to stay true.
select
  case
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='search_console_query_rollup_mv' and c.relkind='m')
      then 'MISSING — run 20260926150000_seo_candidates_within_timeout.sql'
    when not exists (select 1 from pg_indexes where schemaname='public'
                       and tablename='search_console_query_rollup_mv'
                       and indexdef like '%UNIQUE%')
      then 'MISSING — search_console_query_rollup_mv has no unique index; CONCURRENTLY refresh is impossible'
    when coalesce((select option_value from pg_class c
                     join pg_namespace n on n.oid=c.relnamespace,
                   lateral pg_options_to_table(c.reloptions)
                   where n.nspname='public' and c.relname='search_console_query_rollup_v'
                     and option_name='security_invoker'), 'true') <> 'false'
      then 'MISSING — search_console_query_rollup_v is not security_invoker=false; it reads a matview that has no RLS'
    when (select count(*) from information_schema.role_table_grants
          where table_schema='public' and table_name='search_console_query_rollup_mv'
            and grantee in ('anon','authenticated')) > 0
      then 'CRITICAL — search_console_query_rollup_mv is granted to anon/authenticated; it carries no company filter'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='refresh_search_console_query_rollup_mv' and p.prosecdef)
      then 'MISSING — refresh_search_console_query_rollup_mv() absent or not SECURITY DEFINER'
    when has_function_privilege('authenticated', 'public.refresh_search_console_query_rollup_mv()', 'execute')
      then 'CRITICAL — authenticated can refresh search_console_query_rollup_mv (a 300s definer statement from the browser)'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_derive_keyword_candidates'
                       and pg_get_functiondef(p.oid) like '%search_console_query_rollup_v%')
      then 'CRITICAL — seo_derive_keyword_candidates() is back on search_console_query_daily at click time; Suggest keywords will time out'
    -- seo_collection_candidates() measured 25.6 s with a plain `win` CTE:
    -- the generic plan filters 186k rows calling silo_business_today() per
    -- row. MATERIALIZED makes it a value (20260926160000).
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_collection_candidates'
                       and pg_get_functiondef(p.oid) ilike '%win as materialized%')
      then 'CRITICAL — seo_collection_candidates() lost its MATERIALIZED window CTE; it will time out for every signed-in caller'
    else 'ok'
  end as search_console_query_rollup;

-- ── SEO tactics: page types, SERP features, competitor captures (20260926170000)
-- Three readers of what the SERP fetch already returns. The features table
-- and the competitor-capture table are service-role written and keyed to
-- the run/observation that produced them; the page-type classifier and the
-- path stripper are IMMUTABLE functions the view groups by, so a wrong
-- answer from either misfiles every domain at once.
select
  case
    when (select count(*) from information_schema.tables
          where table_schema='public' and table_name in ('seo_serp_features','seo_competitor_page_inspections')) <> 2
      then 'MISSING — seo_serp_features / seo_competitor_page_inspections (20260926170000)'
    when (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public' and c.relname in ('seo_serp_features','seo_competitor_page_inspections') and c.relrowsecurity) <> 2
      then 'CRITICAL — RLS is off on an SEO tactics table'
    when exists (select 1 from pg_policies
                 where schemaname='public' and tablename in ('seo_serp_features','seo_competitor_page_inspections') and cmd <> 'SELECT')
      then 'CRITICAL — a client write policy exists on seo_serp_features or seo_competitor_page_inspections; both are service-role written'
    when (select count(*) from pg_constraint
          where conname in ('seo_serp_features_run_company_fkey','seo_serp_features_keyword_company_fkey','seo_serp_features_requested_keyword_fkey',
                            'seo_competitor_page_inspections_observation_company_fkey','seo_competitor_page_inspections_keyword_company_fkey',
                            'seo_serp_observations_id_company_key')) <> 6
      then 'MISSING — an SEO tactics composite FK (a feature or capture must belong to the run/observation and company that produced it)'
    when not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                     where c.relname='seo_serp_features' and t.tgname='trg_seo_serp_newest_run_wins' and not t.tgisinternal)
      then 'MISSING — trg_seo_serp_newest_run_wins is not on seo_serp_features; an older run can overwrite a newer one'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_serp_reject_stale_write'
                       and pg_get_functiondef(p.oid) like '%seo_serp_features%')
      then 'CRITICAL — seo_serp_reject_stale_write() no longer names seo_serp_features; feature inserts into a completed run are not refused'
    when (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
          where c.relname in ('seo_serp_features','seo_competitor_page_inspections')
            and t.tgname = 'stamp_company_entity_id' and not t.tgisinternal) <> 2
      then 'MISSING — an SEO tactics table has no company stamp trigger'
    when (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname='public' and p.proname in ('seo_serp_page_path','seo_serp_page_type') and p.provolatile='i') <> 2
      then 'MISSING — seo_serp_page_path() / seo_serp_page_type() (IMMUTABLE)'
    when public.seo_serp_page_path('https://www.baseballism.com/?srsltid=AU7gw4U5') <> '/'
      or public.seo_serp_page_path('https://bl101.com/collections/backpacks?srsltid=abc&utm_source=x#top') <> '/collections/backpacks'
      or public.seo_serp_page_path('https://www.amazon.com/s?k=baseball+backpack&srsltid=zz') <> '/s?k=baseball+backpack'
      then 'CRITICAL — seo_serp_page_path() no longer strips the srsltid/click parameters, so one page groups as many'
    when public.seo_serp_page_type('https://bl101.com/collections/backpacks?srsltid=abc') <> 'collection'
      or public.seo_serp_page_type('https://www.amazon.com/Under-Armour/dp/B0C1/ref=sr_1_1') <> 'product'
      or public.seo_serp_page_type('https://bl101.com/blogs/the-bullpen/best-baseball-gifts') <> 'article'
      or public.seo_serp_page_type('https://www.baseballism.com/?srsltid=x') <> 'home'
      or public.seo_serp_page_type('https://www.youtube.com/watch?v=abc') <> 'video'
      then 'CRITICAL — seo_serp_page_type() misclassifies a known URL shape'
    when (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='public'
            and c.relname in ('seo_competitor_page_types_v','seo_serp_features_v')
            and 'security_invoker=true' = any(c.reloptions)) <> 2
      then 'MISSING — an SEO tactics view is absent or not security_invoker'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='seo_competitor_page_types_v' and column_name='keywords_in_top_10')
      then 'MISSING — seo_competitor_page_types_v.keywords_in_top_10'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_serp_features' and description like '%ABSOLUTE slot%')
      then 'MISSING — seo_serp_features catalog entry no longer says position is an absolute slot, not an organic rank'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_competitor_page_inspections' and description like '%Nothing here is evidence about indexing%')
      then 'MISSING — seo_competitor_page_inspections catalog entry lost its not-evidence-about-search caveat'
    else 'ok'
  end as seo_serp_tactics;

-- ── SEO recommendations, one evidenced view (20260926180000) ────────────────
select
  case
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='seo_recommendations_v' and c.relkind='v')
      then 'MISSING — seo_recommendations_v'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='seo_recommendations_v'
                       and 'security_invoker=true' = any(c.reloptions))
      then 'MISSING — seo_recommendations_v is not security_invoker'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_recommendations_keyword_stem' and p.provolatile='i')
      then 'MISSING — seo_recommendations_keyword_stem() (IMMUTABLE)'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='seo_recommendations_v' and column_name='evidence_strength')
      then 'MISSING — seo_recommendations_v.evidence_strength'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='seo_recommendations_v' and column_name='opportunity_class')
      then 'MISSING — seo_recommendations_v.opportunity_class'
    when exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='seo_recommendations_v'
                   and column_name in ('confidence_pct','confidence_score','confidence_percent'))
      then 'CRITICAL — seo_recommendations_v grew a numeric confidence column; evidence_strength must stay strong/moderate/early only'
    when public.seo_recommendations_keyword_stem('Baseball  Backpacks') <> 'baseball backpack'
      or public.seo_recommendations_keyword_stem('gifts for boys') <> 'gift boy'
      then 'CRITICAL — seo_recommendations_keyword_stem() no longer strips stopwords / trailing s the documented way'
    when not exists (select 1 from public.silo_chat_schema_catalog where relname='seo_recommendations_v')
      then 'MISSING — seo_recommendations_v catalog entry'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_recommendations_v' and description like '%THREE ABSENCES STAY THREE STRINGS%')
      then 'MISSING — seo_recommendations_v catalog entry lost the absence-is-not-zero caveat'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_recommendations_v' and description like '%EXACTLY strong%')
      then 'MISSING — seo_recommendations_v catalog entry lost the evidence_strength vocabulary caveat'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_recommendations_v' and description like '%REVIEWABLE LIST%')
      then 'MISSING — seo_recommendations_v catalog entry lost the never-auto-inserts caveat'
    when not exists (select 1 from pg_indexes
                     where schemaname='public' and tablename='seo_projects'
                       and indexname='seo_projects_recommendations_singleton')
      then 'MISSING — seo_projects_recommendations_singleton; two tabs confirming the first Recommendations task at once can create two "SEO Recommendations" projects'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_recommendations_v' and description like '%ACTUALLY DECLINING%')
      then 'MISSING — seo_recommendations_v catalog entry lost the defend-requires-a-measured-decline caveat '
        || '(20260927120000); a stable or single-run top-3 keyword must not resurface as a "recommendation" -- '
        || 'production showed 91 of 91 defend rows stable before this fix, 74 at rank #1'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_recommendations_v' and description like '%never returned that query, distinct from a measured zero%')
      then 'MISSING — seo_recommendations_v catalog entry lost the never-queried-vs-measured-zero caveat '
        || '(20260927140000); content_brief has no demand filter, so a keyword Search Console never returned must '
        || 'read NULL, never a fabricated 0 identical to an actual measured zero'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='seo_recommendations_v' and description like '%never an empty array meaning zero questions%')
      then 'MISSING — seo_recommendations_v catalog entry lost the no-PAA-block-observed caveat (20260927140000); '
        || 'paa_questions must be NULL when no block was observed, never [] standing in for "zero questions"'
    else 'ok'
  end as seo_recommendations;

-- ── Landscape's 28-day Search Console rollup (20260927170000) ──────────────
-- seo_recommendations_v measured 6.29 s of the browser role's 8 s budget
-- because seo_keyword_landscape_v re-aggregated 116k raw query rows on every
-- read, twice per load. The landscape now reads a nightly rollup through a
-- tenant-filtered wrapper; the same things as the 90-day rollup must stay true.
select
  case
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='search_console_query_rollup_28d_mv' and c.relkind='m')
      then 'MISSING — run 20260927170000_seo_landscape_28d_rollup.sql'
    when not exists (select 1 from pg_indexes where schemaname='public'
                       and tablename='search_console_query_rollup_28d_mv'
                       and indexdef like '%UNIQUE%')
      then 'MISSING — search_console_query_rollup_28d_mv has no unique index; CONCURRENTLY refresh is impossible'
    when coalesce((select option_value from pg_class c
                     join pg_namespace n on n.oid=c.relnamespace,
                   lateral pg_options_to_table(c.reloptions)
                   where n.nspname='public' and c.relname='search_console_query_rollup_28d_v'
                     and option_name='security_invoker'), 'true') <> 'false'
      then 'MISSING — search_console_query_rollup_28d_v is not security_invoker=false; it reads a matview that has no RLS'
    when pg_get_viewdef('public.search_console_query_rollup_28d_v'::regclass) not like '%active_company_id()%'
      then 'CRITICAL — search_console_query_rollup_28d_v lost its active_company_id() filter; every company would read every company''s search queries'
    when (select count(*) from information_schema.role_table_grants
          where table_schema='public' and table_name='search_console_query_rollup_28d_mv'
            and grantee in ('anon','authenticated')) > 0
      then 'CRITICAL — search_console_query_rollup_28d_mv is granted to anon/authenticated; it carries no company filter'
    when pg_get_viewdef('public.seo_keyword_landscape_v'::regclass) like '%search_console_query_daily%'
      then 'CRITICAL — seo_keyword_landscape_v is back on search_console_query_daily; seo_recommendations_v will approach the 8 s timeout'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='refresh_search_console_query_rollup_mv'
                       and pg_get_functiondef(p.oid) like '%search_console_query_rollup_28d_mv%')
      then 'CRITICAL — refresh_search_console_query_rollup_mv() no longer refreshes the 28-day rollup; the landscape would freeze on its last refresh'
    else 'ok'
  end as search_console_query_rollup_28d;

-- ── Ad Studio (20260927190000) ──────────────────────────────────────────────
-- The image archive's bucket must stay private with the parent-row policy as
-- its only client access; ad_ideas must keep its frozen bar and its company
-- scope; ad_studio_ads must not be callable anonymously.
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public'
                       and table_name='meta_ad_creatives' and column_name='image_path')
      then 'MISSING — run 20260927190000_ad_studio.sql'
    when not exists (select 1 from storage.buckets where id='ad-creative-images')
      then 'MISSING — the ad-creative-images bucket'
    when (select public from storage.buckets where id='ad-creative-images')
      then 'CRITICAL — ad-creative-images is public; archived ads are readable by anyone with the path'
    when exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
                   and coalesce(qual,'') || coalesce(with_check,'') like '%ad-creative-images%'
                   and cmd <> 'SELECT')
      then 'CRITICAL — a client write policy exists on ad-creative-images; only the sync writes it'
    when not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
                       and qual like '%ad-creative-images%' and qual like '%meta_ad_creatives%')
      then 'CRITICAL — the ad-creative-images read policy lost its parent-row EXISTS'
    when not exists (select 1 from pg_class where relname='ad_ideas' and relrowsecurity)
      then 'CRITICAL — ad_ideas has RLS off'
    when not exists (select 1 from pg_proc where proname='ad_ideas_guard'
                       and prosrc like '%baseline_snapshot is frozen%')
      then 'CRITICAL — ad_ideas no longer freezes baseline_snapshot; a launched idea could be re-measured against a moved bar'
    when has_function_privilege('anon', 'public.ad_studio_ads(integer)', 'execute')
      then 'CRITICAL — anon can execute ad_studio_ads()'
    when not exists (select 1 from pg_constraint where conname='ad_ideas_status_check'
                       and pg_get_constraintdef(oid) like '%testing%')
      then 'MISSING — run 20261029180000_ad_ideas_testing_status.sql; the idea bank shows a Testing column the database rejects'
    -- The CHECK and the guard are one change: a partial apply could take the
    -- stage and stop before the guard, and then an approved idea demoted to
    -- testing would keep the stamp naming who approved it while this check
    -- still read ok.
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                       where n.nspname='public' and p.proname='ad_ideas_guard'
                         and pg_get_functiondef(p.oid) like '%new.status in (''idea'', ''testing'')%')
      then 'CRITICAL — ad_ideas takes the testing stage but ad_ideas_guard() does not clear approved_by there; a demoted idea would keep the stamp naming who approved it'
    -- The idea in Testing says WHAT it is testing. Without the column the
    -- field saves nothing; without the CHECK, ' Hook ' and 'Hook' become two
    -- entries in the suggestion list the field exists to keep consistent.
    when not exists (select 1 from information_schema.columns where table_schema='public'
                       and table_name='ad_ideas' and column_name='testing_element')
      then 'MISSING — run 20261029210000_ad_ideas_testing_element.sql; the idea dialog offers a Testing element the database has nowhere to put'
    when not exists (select 1 from pg_constraint where conname='ad_ideas_testing_element_check'
                       and pg_get_constraintdef(oid) like '%btrim%')
      then 'CRITICAL — ad_ideas.testing_element lost its trim/length CHECK; untrimmed values split the suggestion list the field exists to keep consistent'
    else 'ok'
  end as ad_studio;

-- ── Marketing tests (20261013120000) ───────────────────────────────────────
-- The two rules this table exists to hold: a started test's design cannot be
-- rewritten (so the measure is never chosen by the result), and a concluded
-- test carries an outcome and what was learned. Plus its company scope, and
-- the composite foreign key that stops a scheduled item naming another
-- company's test -- and that must never cascade a test's delete into the
-- schedule, which is real work the test only borrowed.
select
  case
    when to_regclass('public.marketing_tests') is null
      then 'MISSING — run 20261013120000_marketing_tests.sql'
    when not exists (select 1 from pg_class where oid='public.marketing_tests'::regclass and relrowsecurity)
      then 'CRITICAL — marketing_tests has RLS off'
    when not exists (select 1 from pg_policy where polrelid='public.marketing_tests'::regclass)
      then 'CRITICAL — marketing_tests has RLS on and no policy; the page reads nothing'
    when not exists (select 1 from information_schema.columns where table_schema='public'
                       and table_name='marketing_tests' and column_name='started_at')
      then 'MISSING — marketing_tests.started_at, which the design freeze reads'
    when not exists (select 1 from pg_proc where proname='marketing_tests_guard'
                       and prosrc like '%is frozen once a test has started%')
      then 'CRITICAL — marketing_tests no longer freezes a started test''s design; the metric could be chosen by the result'
    when not exists (select 1 from pg_proc where proname='marketing_tests_guard'
                       and prosrc like '%old.started_at is not null%')
      then 'CRITICAL — the design freeze reads the current status again; moving a test back to planned would thaw it'
    when not exists (select 1 from pg_trigger where tgname='trg_marketing_tests_guard'
                       and tgrelid='public.marketing_tests'::regclass)
      then 'CRITICAL — the marketing_tests guard trigger is not attached'
    when not exists (select 1 from pg_constraint where conname='marketing_tests_concluded_is_answered')
      then 'CRITICAL — a marketing test can be concluded with no outcome and no learning'
    when not exists (select 1 from pg_constraint where conname='marketing_tests_outcome_only_when_concluded')
      then 'CRITICAL — an outcome can be filed on a test that has not concluded'
    when not exists (select 1 from information_schema.columns where table_schema='public'
                       and table_name='launch_channel_items' and column_name='marketing_test_id')
      then 'MISSING — launch_channel_items.marketing_test_id'
    when not exists (select 1 from pg_constraint where conname='launch_channel_items_marketing_test_fkey'
                       and pg_get_constraintdef(oid) like '%company_entity_id%')
      then 'CRITICAL — the schedule''s test link is not company-scoped; an item could name another company''s test'
    when exists (select 1 from pg_constraint where conname='launch_channel_items_marketing_test_fkey'
                   and confdeltype = 'c')
      then 'CRITICAL — deleting a marketing test would CASCADE into the schedule and delete real scheduled work'
    else 'ok'
  end as marketing_tests;

-- ── Shopify client credentials + compliance log (20260928120000) ────────────
-- A store's Dev Dashboard client SECRET must stay unreadable by any client:
-- shopify_connections is readable by every company member, which is why the
-- secret lives in its own table with RLS on, no policy and no grant.
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public'
                       and table_name='shopify_connections' and column_name='auth_method')
      then 'MISSING — run 20260928120000_shopify_client_credentials.sql'
    when to_regclass('public.shopify_client_credentials') is null
      then 'MISSING — shopify_client_credentials'
    when not exists (select 1 from pg_class where oid='public.shopify_client_credentials'::regclass and relrowsecurity)
      then 'CRITICAL — shopify_client_credentials has RLS off'
    when exists (select 1 from pg_policy where polrelid='public.shopify_client_credentials'::regclass)
      then 'CRITICAL — a policy exists on shopify_client_credentials; client secrets must be service-role only'
    when has_table_privilege('authenticated', 'public.shopify_client_credentials', 'select')
      or has_table_privilege('anon', 'public.shopify_client_credentials', 'select')
      then 'CRITICAL — a client role holds SELECT on shopify_client_credentials'
    when exists (select 1 from information_schema.columns where table_schema='public'
                   and table_name='shopify_connections' and column_name ilike '%secret%')
      then 'CRITICAL — a secret column exists on shopify_connections, which every member can read'
    when to_regclass('public.shopify_compliance_requests') is null
      then 'MISSING — shopify_compliance_requests'
    when exists (select 1 from pg_policy where polrelid='public.shopify_compliance_requests'::regclass)
      or has_table_privilege('authenticated', 'public.shopify_compliance_requests', 'select')
      then 'CRITICAL — shopify_compliance_requests is client-readable; it holds customer emails'
    when not exists (select 1 from information_schema.columns where table_schema='public'
                       and table_name='shopify_oauth_states' and column_name='oauth_app')
      then 'MISSING — shopify_oauth_states.oauth_app'
    -- The Admin API token: withheld from members by COLUMN privilege, since
    -- the row's SELECT policy admits the whole company.
    -- The column list comes from the catalog, never from a literal joined to
    -- it: has_column_privilege() ERRORS on a column that does not exist, and a
    -- database built before 20261130200000 has no refresh_token.
    when exists (select 1 from information_schema.columns c
                  where c.table_schema='public' and c.table_name='shopify_connections'
                    and c.column_name in ('access_token', 'refresh_token')
                    and (has_column_privilege('authenticated', 'public.shopify_connections', c.column_name, 'select')
                      or has_column_privilege('anon', 'public.shopify_connections', c.column_name, 'select')))
      then 'CRITICAL — a live Shopify credential column (access_token / refresh_token) is client-readable'
    -- Every OTHER column is granted, so Integrations can name it. The two
    -- credentials above are the only withheld ones: 20261130200000 added
    -- refresh_token and its expiry without re-running the grant block, and
    -- 20261201214000 granted the expiry and withheld the token.
    when exists (select 1 from information_schema.columns c where c.table_schema='public'
                   and c.table_name='shopify_connections'
                   and c.column_name not in ('access_token', 'refresh_token')
                   and not has_column_privilege('authenticated', 'public.shopify_connections', c.column_name, 'select'))
      then 'STALE — a shopify_connections column is not granted to authenticated (Integrations names it and fails); re-run the grant block in 20260928120000'
    when to_regprocedure('public.shopify_save_client_credentials_connection(uuid,text,text,text,text,timestamptz,uuid)') is null
      or to_regprocedure('public.shopify_close_connections(uuid[])') is null
      then 'MISSING — shopify_save_client_credentials_connection / shopify_close_connections'
    when has_function_privilege('authenticated', 'public.shopify_save_client_credentials_connection(uuid,text,text,text,text,timestamptz,uuid)', 'execute')
      or has_function_privilege('anon', 'public.shopify_save_client_credentials_connection(uuid,text,text,text,text,timestamptz,uuid)', 'execute')
      or has_function_privilege('authenticated', 'public.shopify_close_connections(uuid[])', 'execute')
      or has_function_privilege('anon', 'public.shopify_close_connections(uuid[])', 'execute')
      then 'CRITICAL — a client role can EXECUTE a Shopify credential function (service role only)'
    else 'ok'
  end as shopify_client_credentials;

-- ── Shopify-initiated install of the public app (20261007120000) ───────────
-- A parked Admin API token waits in shopify_pending_installs until an admin
-- claims it, so both install tables must be service-role only, and the claim
-- function (which writes shopify_connections as definer) must not be
-- client-callable.
select
  case
    when to_regclass('public.shopify_install_states') is null
      or to_regclass('public.shopify_pending_installs') is null
      then 'MISSING — run 20261007120000_shopify_app_install.sql'
    when not exists (select 1 from pg_class where oid='public.shopify_pending_installs'::regclass and relrowsecurity)
      or not exists (select 1 from pg_class where oid='public.shopify_install_states'::regclass and relrowsecurity)
      then 'CRITICAL — a Shopify install table has RLS off'
    when exists (select 1 from pg_policy where polrelid in ('public.shopify_pending_installs'::regclass, 'public.shopify_install_states'::regclass))
      then 'CRITICAL — a policy exists on a Shopify install table; they hold unclaimed Admin API tokens and must be service-role only'
    when has_table_privilege('authenticated', 'public.shopify_pending_installs', 'select')
      or has_table_privilege('anon', 'public.shopify_pending_installs', 'select')
      or has_table_privilege('authenticated', 'public.shopify_install_states', 'select')
      or has_table_privilege('anon', 'public.shopify_install_states', 'select')
      then 'CRITICAL — a client role can read a Shopify install table'
    when to_regprocedure('public.shopify_claim_pending_install(text,uuid,uuid)') is null
      or to_regprocedure('public.shopify_purge_expired_installs()') is null
      then 'MISSING — shopify_claim_pending_install / shopify_purge_expired_installs'
    when not exists (select 1 from pg_constraint where conrelid = 'public.shopify_pending_installs'::regclass
                       and contype = 'u' and pg_get_constraintdef(oid) like '%shop_domain%')
      then 'CRITICAL — shopify_pending_installs allows two parked tokens per store; an older claim could overwrite a newer token'
    when not exists (select 1 from pg_proc where proname = 'shopify_claim_pending_install'
                       and prosrc like '%request.jwt.claim.sub%')
      then 'STALE — shopify_claim_pending_install no longer records the admin who claimed the install (updated_by)'
    -- Expiring offline tokens (20261130200000). A public-app access token
    -- lasts an hour; without the refresh token carried onto the connection
    -- the store goes dead an hour after it is claimed, and only a reinstall
    -- brings it back.
    when not exists (select 1 from information_schema.columns
                       where table_schema = 'public' and table_name = 'shopify_connections'
                         and column_name = 'refresh_token')
      or not exists (select 1 from information_schema.columns
                       where table_schema = 'public' and table_name = 'shopify_pending_installs'
                         and column_name = 'refresh_token')
      then 'MISSING — run 20261130200000_shopify_expiring_offline_tokens.sql'
    when not exists (select 1 from pg_proc where proname = 'shopify_claim_pending_install'
                       and prosrc like '%refresh_token%')
      then 'STALE — shopify_claim_pending_install drops the refresh token; the store dies an hour after it is claimed'
    when has_function_privilege('authenticated', 'public.shopify_claim_pending_install(text,uuid,uuid)', 'execute')
      or has_function_privilege('anon', 'public.shopify_claim_pending_install(text,uuid,uuid)', 'execute')
      then 'CRITICAL — a client role can execute shopify_claim_pending_install(); it attaches a store to any company'
    when has_function_privilege('anon', 'public.shopify_purge_expired_installs()', 'execute')
      or has_function_privilege('authenticated', 'public.shopify_purge_expired_installs()', 'execute')
      then 'CRITICAL — a client role can execute shopify_purge_expired_installs()'
    else 'ok'
  end as shopify_app_install;

-- ── Meta Ads OAuth state (20261007130000) ──────────────────────────────────
-- meta-oauth-start records its CSRF nonce with platform = meta_ads. The CHECK
-- is re-typed when extended, so every earlier value must survive too.
select
  case
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_oauth_states_platform_check'
                       and pg_get_constraintdef(oid) like '%meta_ads%')
      then 'MISSING — run 20261007130000_meta_oauth_states.sql (ad_platform_oauth_states rejects meta_ads)'
    when not exists (select 1 from pg_constraint
                     where conname = 'ad_platform_oauth_states_platform_check'
                       and pg_get_constraintdef(oid) like '%google_ads%'
                       and pg_get_constraintdef(oid) like '%ga4%'
                       and pg_get_constraintdef(oid) like '%tiktok_ads%'
                       and pg_get_constraintdef(oid) like '%search_console%')
      then 'CRITICAL — ad_platform_oauth_states_platform_check lost an earlier platform when meta_ads was added'
    else 'ok'
  end as meta_oauth_states;

-- ── Sidebar badge counts (20260928170000) ──────────────────────────────────
-- The sidebar calls nav_badge_counts() on every page; without it the SEO row
-- never shows tasks waiting for approval. INVOKER, and never anon.
select
  case
    when to_regprocedure('public.nav_badge_counts()') is null
      then 'MISSING — run 20260928170000_nav_badge_counts.sql'
    when (select prosecdef from pg_proc where oid = 'public.nav_badge_counts()'::regprocedure)
      then 'CRITICAL — nav_badge_counts() is SECURITY DEFINER; its counts must be scoped by the caller''s RLS'
    when has_function_privilege('anon', 'public.nav_badge_counts()', 'execute')
      then 'CRITICAL — anon can execute nav_badge_counts()'
    else 'ok'
  end as nav_badge_counts;

-- ── Ad-platform reconnect in place (20260928160000) ──────────────────────────
-- Without the column the start function cannot record which connection a
-- Reconnect renews, and Integrations' Reconnect button fails.
select
  case
    when not exists (select 1 from information_schema.columns where table_schema='public'
                       and table_name='ad_platform_oauth_states' and column_name='connection_id')
      then 'MISSING — run 20260928160000_ad_platform_oauth_reconnect.sql'
    when exists (select 1 from pg_policy where polrelid='public.ad_platform_oauth_states'::regclass)
      then 'CRITICAL — a policy exists on ad_platform_oauth_states; OAuth nonces are service-role only'
    else 'ok'
  end as ad_platform_oauth_reconnect;

-- ── Empty collections stay visible (20260909320000, corrective) ─────────────
-- The view LEFT-joined product->SKU but INNER-joined collection->membership,
-- so a collection with no products vanished -- an empty collection read as a
-- nonexistent one, the same absence mistake one join further up. Measured when
-- fixed: 45 invisible collections, 42 of them PUBLISHED to the online store.
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='shopify_collection_skus_v'
                       and column_name='collection_is_empty')
      then 'MISSING — shopify_collection_skus_v lost collection_is_empty; published '
        || 'collection pages with no products become invisible again'
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='shopify_collection_skus_v'
                       and column_name='sku_unresolved')
      then 'MISSING — shopify_collection_skus_v lost sku_unresolved'
    -- The actual regression risk: an INNER join, or the missing_since filter
    -- moved back into the WHERE clause, silently re-hides them. Assert the
    -- outcome rather than the SQL text -- every registry collection must be
    -- reachable in the view on its FULL identity.
    when exists (select 1 from public.shopify_collections c
                 where c.missing_since is null
                   and not exists (select 1 from public.shopify_collection_skus_v v
                                   where v.company_entity_id = c.company_entity_id
                                     and v.shop_domain = c.shop_domain
                                     and v.shopify_collection_id = c.shopify_collection_id))
      then 'CRITICAL — a registry collection is missing from shopify_collection_skus_v; '
        || 'the collection->membership join is inner again (or missing_since moved to WHERE)'
    -- The two flags must stay separate facts.
    when exists (select 1 from public.shopify_collection_skus_v
                 where collection_is_empty and sku_unresolved)
      then 'MISSING — an empty collection is flagged sku_unresolved; there is nothing to '
        || 'resolve on a collection with no products, and merging the two hides which is which'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname='shopify_collection_skus_v'
                       and description like '%collection_is_empty%')
      then 'MISSING — catalog entry no longer explains collection_is_empty'
    else 'ok'
  end as collection_skus_empty_visibility;

-- ── A skipped sync step can be recorded (20260909340000) ─────────────
-- A manual backfill on 2026-09-09 was dispatched with sessions_days=730 AND
-- skip_sessions=true, silently resolved that in favour of the skip, and wrote
-- NO record of any kind -- then reported success. The orchestrator now files a
-- sync_jobs row for every stage a run was asked for, including the ones it
-- declined. Without this status value that insert fails the CHECK and the
-- silence comes straight back.
select
  case
    when not exists (select 1 from pg_constraint
                     where conname='sync_jobs_status_check'
                       and pg_get_constraintdef(oid) like '%skipped%')
      then 'MISSING — sync_jobs status check does not allow ''skipped''; run '
        || '20260909340000_sync_jobs_skipped_status.sql, or every requested-but-skipped '
        || 'step goes unrecorded again'
    -- 'cancelled' must survive alongside it. They are different facts: a
    -- cancelled job started and was stopped, a skipped one never started.
    when not exists (select 1 from pg_constraint
                     where conname='sync_jobs_status_check'
                       and pg_get_constraintdef(oid) like '%cancelled%')
      then 'MISSING — sync_jobs status check lost ''cancelled'' when ''skipped'' was added'
    when not exists (select 1 from pg_constraint
                     where conname='sync_jobs_status_check'
                       and pg_get_constraintdef(oid) like '%success%'
                       and pg_get_constraintdef(oid) like '%error%'
                       and pg_get_constraintdef(oid) like '%running%')
      then 'MISSING — sync_jobs status check lost one of success/error/running'
    else 'ok'
  end as sync_jobs_skipped_status;

-- ── Landing-page resume + stale-path sweep (20260909360000) ──────────
-- The sweep DELETES rows and takes a company id as an ARGUMENT, so who may
-- execute it is the whole safety story. `revoke ... from public` does not
-- cover it: Supabase's default privileges on the public schema re-grant
-- EXECUTE to anon and authenticated on any newly created function, which is
-- exactly the hole 20260904330000 closed for chat_run_readonly_query --
-- measured here too, both roles could call the sweep after the first apply.
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='shopify_landing_pages_covered_days')
      then 'MISSING — run 20260909360000_landing_pages_resume_and_sweep.sql; without it a '
        || 'landing-page backfill silently restarts at yesterday instead of resuming'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='shopify_landing_pages_sweep_day')
      then 'MISSING — shopify_landing_pages_sweep_day absent; restated days accumulate paths '
        || 'that have dropped out of their top N'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='shopify_landing_pages_sweep_day'
                   and has_function_privilege('authenticated', p.oid, 'EXECUTE'))
      then 'CRITICAL — authenticated can EXECUTE shopify_landing_pages_sweep_day; it deletes '
        || 'rows and takes company_entity_id as an argument. Re-run the explicit revokes'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname like 'shopify_landing_pages_%'
                   and has_function_privilege('anon', p.oid, 'EXECUTE'))
      then 'CRITICAL — anon can EXECUTE a shopify_landing_pages_* function'
    -- Both must stay INVOKER. As DEFINER the sweep would bypass RLS entirely
    -- and its company_entity_id argument would become a cross-tenant delete.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname like 'shopify_landing_pages_%'
                   and p.prosecdef)
      then 'CRITICAL — a shopify_landing_pages_* function is SECURITY DEFINER; the sweep must '
        || 'run under the caller''s RLS or its company id argument is a cross-tenant delete'
    else 'ok'
  end as landing_pages_resume_and_sweep;

-- ── SEO collection candidates (20260909380000) ───────────────────────
-- The function Ask SILO starts every on-page SEO review from. Its safety
-- property is the shop-scoped host join, not the SSRF allowlist: two primary
-- hosts under one company means a path from store A paired with store B's
-- domain fetches successfully and reports on the wrong store.
select
  case
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='seo_collection_candidates')
      then 'MISSING — run 20260909380000_seo_collection_candidates.sql'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='seo_collection_candidates' and p.prosecdef)
      then 'CRITICAL — seo_collection_candidates is SECURITY DEFINER; it must run under the '
        || 'caller''s RLS or it reads every tenant''s landing pages'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='seo_collection_candidates'
                   and has_function_privilege('anon', p.oid, 'EXECUTE'))
      then 'CRITICAL — anon can EXECUTE seo_collection_candidates'
    -- The load-bearing join, asserted on OUTCOME: every returned row's host
    -- must be registered to that row's own shop, never a sibling store's.
    when exists (
      select 1 from public.seo_collection_candidates(90) c
      where c.storefront_host is not null
        and not exists (select 1 from public.shopify_shop_domains d
                        where d.host = c.storefront_host
                          and d.shop_domain = c.shop_domain))
      then 'CRITICAL — a candidate row carries a host that is not registered to its own shop; '
        || 'the inspect_url would fetch the wrong store'
    -- A subpath is a product page and must never be offered as a collection.
    when exists (select 1 from public.seo_collection_candidates(90)
                 where landing_page_path !~ '^/collections/[^/?#]+$')
      then 'MISSING — a non-root path leaked into seo_collection_candidates'
    -- Coverage must be DATASET-level, not per page. Per-page counts reported as
    -- coverage read as "SILO only holds N days", misstating the evidence base.
    when not exists (select 1 from information_schema.routines r
                     join information_schema.parameters pa on pa.specific_name = r.specific_name
                     where r.routine_schema='public' and r.routine_name='seo_collection_candidates'
                       and pa.parameter_name = 'source_days_available')
      then 'MISSING — seo_collection_candidates lost source_days_available; page presence would '
        || 'again be reported as dataset coverage'
    when exists (select 1 from public.seo_collection_candidates(90)
                 where page_days_present > source_days_available)
      then 'CRITICAL — a page is present on more days than the dataset covers; the coverage '
        || 'CTE is per-page again'
    -- Pacific completed days only: a partial day must never enter a window a
    -- person reads as "the last 90 days".
    when exists (select 1 from public.seo_collection_candidates(90)
                 where source_latest_day >= public.silo_business_today())
      then 'CRITICAL — the window includes today (Pacific); the upper bound is not exclusive '
        || 'or the function is back on current_date'
    when not exists (select 1 from public.seo_collection_candidates(90)
                     where candidate_status is not null)
      then 'MISSING — candidate_status is absent; an unpublished or unregistered page would be '
        || 'offered for a copy rewrite'
    -- The day columns must carry their own caveat. Named page_first_day they
    -- were read as a launch date on the first live run, producing "since
    -- launch on 2026-08-13" for a collection that had sold for two weeks
    -- before that.
    when not exists (select 1 from information_schema.routines r
                     join information_schema.parameters pa on pa.specific_name = r.specific_name
                     where r.routine_schema='public' and r.routine_name='seo_collection_candidates'
                       and pa.parameter_name = 'page_first_day_in_top_n')
      then 'MISSING — the day columns lost the _in_top_n suffix; a first-appearance date reads '
        || 'as a launch date without it'
    when not exists (select 1 from public.seo_collection_candidates(90)
                     where coverage_note like '%IS NOT A LAUNCH DATE%')
      then 'MISSING — coverage_note no longer warns that a first-appearance date is not a '
        || 'launch date'
    else 'ok'
  end as seo_collection_candidates;

-- ── Tasks on initiatives (20260910120000) ─────────────────────────────────
select
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema='public' and table_name='launch_tasks'
                       and column_name='channel_item_id')
      then 'MISSING — launch_tasks.channel_item_id; a task cannot be attached to an initiative'
    -- CASCADE, by the owner's decision (20260910140000): deleting an initiative
    -- deletes its tasks, the same gesture as deleting a launch. A task tied to
    -- neither survives both, which needs no rule -- it references nothing.
    when not exists (select 1 from pg_constraint
                     where conrelid='public.launch_tasks'::regclass and contype='f'
                       and conname='launch_tasks_channel_item_id_fkey'
                       and pg_get_constraintdef(oid) ilike '%on delete cascade%')
      then 'CRITICAL — the initiative link is not ON DELETE CASCADE; deleting an initiative '
        || 'would strand its tasks instead of removing them'
    when not exists (select 1 from pg_trigger
                     where tgrelid='public.launch_tasks'::regclass
                       and tgname='trg_task_launch_from_initiative')
      then 'MISSING — trg_task_launch_from_initiative; launch_id and channel_item_id can now '
        || 'disagree about which launch a task is on'
    -- Without this, the derivation is only true at write time: move an
    -- initiative to another launch and its tasks stay pointing at the old one.
    when not exists (select 1 from pg_trigger
                     where tgrelid='public.launch_channel_items'::regclass
                       and tgname='trg_initiative_move_resyncs_tasks')
      then 'MISSING — trg_initiative_move_resyncs_tasks; moving an initiative would strand '
        || 'its tasks on the previous launch'
    when not exists (select 1 from pg_views where schemaname='public' and viewname='tasks_v')
      then 'MISSING — tasks_v'
    -- security_invoker is NOT optional: launch_tasks hides private tasks from
    -- all but their assignee and creator, and a definer view would hand every
    -- private task to the whole company.
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and c.relname='tasks_v'
                       and c.reloptions::text ilike '%security_invoker=true%')
      then 'CRITICAL — tasks_v is not security_invoker; private tasks would be visible '
        || 'company-wide'
    -- The row that proves the derivation still holds in live data.
    when exists (select 1 from public.launch_tasks t
                 join public.launch_channel_items ci on ci.id = t.channel_item_id
                 where t.launch_id is distinct from ci.launch_id)
      then 'CRITICAL — a task disagrees with its initiative about the launch'
    else 'ok'
  end as tasks_on_initiatives;

-- ── Finance V1 approval + posting controls (20260912000000) ───────────────
select
  case
    when not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='card_import_batches'
        and column_name='approval_snapshot')
      then 'MISSING — card approval snapshots'
    when not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='journal_adjustments'
        and column_name='approval_snapshot')
      then 'MISSING — adjustment approval snapshots'
    when not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quickbooks_journal_postings'
        and column_name='request_key')
      then 'MISSING — durable QBO request identity'
    when not exists (select 1 from pg_indexes
      where schemaname='public' and indexname='uq_quickbooks_postings_active_claim'
        and indexdef ilike '%submitting%' and indexdef ilike '%unknown%'
        and indexdef ilike '%posted%')
      then 'CRITICAL — QBO unknown/submitting outcomes do not retain the duplicate-post lock'
    when not exists (select 1 from pg_indexes
      where schemaname='public' and indexname='uq_journal_adjustments_active_source')
      then 'MISSING — generated journal source identity is not unique'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='approve_card_import_batch')
      then 'MISSING — server-side card approval RPC'
    when not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='approve_journal_adjustment')
      then 'MISSING — server-side adjustment approval RPC'
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public'
        and p.proname in ('approve_card_import_batch','approve_journal_adjustment',
          'reopen_card_import_batch','reopen_journal_adjustment')
        and (has_function_privilege('anon', p.oid, 'execute')
          or has_function_privilege('public', p.oid, 'execute')))
      then 'CRITICAL — a finance approval RPC is callable by anon/PUBLIC'
    when not exists (select 1 from pg_policies
      where schemaname='public' and tablename='card_import_batches'
        and policyname='card_import_batches_update_draft'
        and with_check ilike '%status = ANY%draft%categorized%')
      then 'CRITICAL — browser writes can still create an approved card batch'
    when not exists (select 1 from pg_policies
      where schemaname='public' and tablename='journal_adjustments'
        and policyname='journal_adjustments_update_draft'
        and with_check ilike '%status = ''draft''%')
      then 'CRITICAL — browser writes can still create an approved adjustment'
    else 'ok'
  end as finance_v1_posting_controls;

-- The edge function verifies the stored approval, without reserializing jsonb.
with hash_rpc as (
  select p.* from pg_proc p
  where p.oid = to_regprocedure('public.finance_approval_hash_matches(text,uuid,text,bigint)')
)
select case
  when not exists (select 1 from hash_rpc)
    then 'MISSING — stored approval hash verification RPC'
  when exists (select 1 from hash_rpc p where p.prosecdef or p.prorettype <> 'boolean'::regtype)
    then 'CRITICAL — approval verification must be an invoker boolean RPC'
  when exists (select 1 from hash_rpc p where
    has_function_privilege('anon', p.oid, 'execute')
    or has_function_privilege('authenticated', p.oid, 'execute')
    or not has_function_privilege('service_role', p.oid, 'execute')
    or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
    then 'CRITICAL — stored approval verification must be service-role only'
  when not exists (select 1 from hash_rpc p where
    pg_get_functiondef(p.oid) like '%finance_approval_snapshot_hash(b.approval_snapshot)%'
    and pg_get_functiondef(p.oid) like '%finance_approval_snapshot_hash(a.approval_snapshot)%'
    and pg_get_functiondef(p.oid) like '%approval_hash = p_expected_hash%'
    and pg_get_functiondef(p.oid) like '%approval_version = p_expected_version%')
    then 'CRITICAL — approval verification must bind the stored snapshot to its loaded revision'
  else 'ok'
end as finance_approval_stored_hash;

-- Typed generated sources and legacy adjustment UUIDs share the same void RPC.
with void_rpc as (
  select p.* from pg_proc p
  where p.oid = to_regprocedure('public.void_journal_adjustment(uuid,text)')
)
select case
  when not exists (select 1 from void_rpc)
    then 'MISSING — reasoned adjustment void RPC'
  when exists (select 1 from void_rpc p where
    has_function_privilege('anon', p.oid, 'execute')
    or not has_function_privilege('authenticated', p.oid, 'execute')
    or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
    then 'CRITICAL — adjustment void authorization grant is incorrect'
  when not exists (select 1 from void_rpc p where
    pg_get_functiondef(p.oid) like '%v_user is null%'
    and pg_get_functiondef(p.oid) like '%can_manage_journal_entries()%'
    and pg_get_functiondef(p.oid) like '%approval_snapshot->>''source''%'
    and pg_get_functiondef(p.oid) like '%accounting_source_ref%'
    and pg_get_functiondef(p.oid) like '%''journal_adjustment''%'
    and pg_get_functiondef(p.oid) like '%p.id = v_adj.posting_id%'
    and pg_get_functiondef(p.oid) like '%p.payload_hash = v_adj.approval_hash%'
    and pg_get_functiondef(p.oid) like '%p.connection_id = v_connection%'
    and pg_get_functiondef(p.oid) like '%for update%'
    and pg_get_functiondef(p.oid) like '%v_reason is null%'
    and pg_get_functiondef(p.oid) like '%recovery_note = concat_ws%')
    then 'CRITICAL — adjustment void does not bind its exact posting and preserve the reason'
  else 'ok'
end as finance_adjustment_void_contract;

-- Meta ad destinations. The pairing is the check that matters: an unattributed
-- URL cannot be told apart from a page-post URL standing in for a landing
-- page, which is the one way this feature can quietly say something false.
select 'Meta creative destination' as check_name,
 case when to_regclass('public.meta_ad_creatives') is null then 'MISSING: meta ad creative migration'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='meta_ad_creatives' and column_name='link_url')
   then 'MISSING: link_url; apply 20260915140000'
 when not exists(select 1 from pg_constraint
   where conrelid=to_regclass('public.meta_ad_creatives')
     and conname='meta_ad_creatives_link_source_together')
   then 'CRITICAL: link_url may be stored without the source that says how it was resolved'
 -- Generated, so link_path cannot drift from the URL it describes. A plain
 -- column here would be a second copy of the same derivation.
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='meta_ad_creatives' and column_name='link_path'
   and is_generated='ALWAYS')
   then 'CRITICAL: link_path is not a generated column; it can drift from link_url'
 -- The view lists its columns explicitly, so a create-or-replace that forgets
 -- one makes every ad look like it has no destination rather than erroring.
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='meta_ad_performance_v' and column_name='link_url')
   then 'STALE: meta_ad_performance_v does not expose link_url; re-apply 20260915140000'
 when to_regprocedure('public.wow_creatives(date,text,int)') is not null
   and pg_get_functiondef(to_regprocedure('public.wow_creatives(date,text,int)')) not like '%link_url_source%'
   then 'STALE: wow_creatives does not carry the destination; apply 20260915150000'
 -- The drift this change reconciled: production carried these and the repo did
 -- not, so a rebuild from an older file silently deletes them.
 when to_regprocedure('public.wow_creatives(date,text,int)') is not null
   and pg_get_functiondef(to_regprocedure('public.wow_creatives(date,text,int)')) not like '%cost_per_thruplay%'
   then 'CRITICAL: wow_creatives has lost thruplays/leads; the Marketing Report reads them by name'
 -- Meta's shareable preview of the ad itself (20260923150000). It goes into
 -- an href on three pages, so the web-URL check is the part that matters.
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='meta_ad_creatives' and column_name='preview_shareable_link')
   then 'MISSING: preview_shareable_link; apply 20260923150000'
 when not exists(select 1 from pg_constraint
   where conrelid=to_regclass('public.meta_ad_creatives')
     and conname='meta_ad_creatives_preview_is_web_url')
   then 'CRITICAL: preview_shareable_link accepts values that are not web URLs, and it is rendered as a link'
 when to_regprocedure('public.wow_creatives(date,text,int)') is not null
   and pg_get_functiondef(to_regprocedure('public.wow_creatives(date,text,int)')) not like '%preview_shareable_link%'
   then 'STALE: wow_creatives does not carry the ad preview link; apply 20260923150000'
 else 'ok' end as status;

-- /v2/products.html: a Pipeline item can record the PO it came from. (The
-- youth/adult snapback split that shipped alongside this is purely client-side
-- vocabulary in the size columns -- there is no constraint here to assert.)
select 'Product tracker PO link' as check_name,
 case when to_regclass('public.product_tracker') is null then 'MISSING: product_tracker table'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='product_tracker' and column_name='po_header_id')
   then 'MISSING: product_tracker.po_header_id; apply 20260915230000'
 -- Without the FK the column is a free-text uuid: a PO id that no longer
 -- exists would keep reading as a live link on every Pipeline drawer.
 when not exists(select 1 from pg_constraint c
   where c.conrelid=to_regclass('public.product_tracker') and c.contype='f'
     and c.confrelid=to_regclass('public.po_headers')
     and c.conkey = array[(select attnum from pg_attribute
       where attrelid=to_regclass('public.product_tracker') and attname='po_header_id')])
   then 'CRITICAL: product_tracker.po_header_id has no FK to po_headers'
 -- cascade would delete a pipeline item along with its PO. The pipeline item
 -- is the record of the product, not of the order.
 when exists(select 1 from pg_constraint c
   where c.conrelid=to_regclass('public.product_tracker') and c.contype='f'
     and c.confrelid=to_regclass('public.po_headers') and c.confdeltype <> 'n')
   then 'CRITICAL: product_tracker.po_header_id does not use ON DELETE SET NULL'
 -- v2/po-pipeline-sync.js relies on this index to stop two tabs, or two POs
 -- carrying the same product, adding a second linked Pipeline item for it.
 -- Without it the second insert just lands. Keyed on the COMPANY: the per-PO
 -- index it replaced (20260923180000) let two POs each add one.
 when not exists(select 1 from pg_indexes where schemaname='public'
   and tablename='product_tracker' and indexname='product_tracker_company_product_uniq'
   and indexdef ilike 'create unique index%' and indexdef ilike '%(company_entity_id, lower(btrim(product_title)))%'
   and indexdef ilike '%po_header_id is not null%')
   then 'MISSING: product_tracker_company_product_uniq; apply 20260923190000'
 else 'ok' end as status;

-- Did the newest Meta creative sync actually resolve any ad destinations?
--
-- THE ALARM THAT WAS MISSING. The feature's first production run resolved
-- 0 of 126 -- one refused field dropped every other, including the one the
-- account accepts -- and the only thing that said so was a log line a person
-- happened to paste. This makes the same collapse fail the daily drift check.
--
-- Quiet until a sync has actually run (a fresh database has no rows and is not
-- broken), and judged only on the newest window, since older rows predate the
-- feature and are legitimately null. Coverage is partial by nature -- 82 of 126
-- on 2026-09-16, because VIDEO and some SHARE ads expose no destination field
-- at all -- so this deliberately fires on ZERO, not on a threshold: a number
-- nobody can justify would be tuned until it stopped firing.
select 'Meta ad destination coverage' as check_name,
 case when to_regclass('public.meta_ad_creatives') is null then 'MISSING: meta ad creative migration'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='meta_ad_creatives' and column_name='link_url')
   then 'MISSING: link_url; apply 20260915140000'
 when not exists(select 1 from public.meta_ad_creatives
   where synced_at > now() - interval '3 days')
   then 'ok'
 when not exists(select 1 from public.meta_ad_creatives
   where link_url is not null and synced_at > now() - interval '3 days')
   then 'CRITICAL: the newest Meta creative sync resolved NO ad destinations; a field the account accepts was probably dropped alongside a refused one -- read the run log line [asked: ..., refused: ...]'
 else 'ok' end as status;

-- Is Ask SILO still being told the disproved thing about ad destinations?
--
-- 20260915140000 taught the catalog that effective_object_url is the source
-- page-post ads "rely on", which a live sync disproved: the account refuses
-- that field outright and every resolved destination comes from
-- asset_feed_spec. 20260916030000 corrects the sentence with a targeted
-- replace -- which NO-OPS SILENTLY if production's text has drifted from what
-- the migration expects, leaving the wrong claim in the model's prompt with
-- nothing to show for it.
--
-- So this asserts the outcome rather than trusting the update, and it doubles
-- as a guard against a later migration reintroducing the claim. Same stance as
-- the Search Console caveat that verify goes CRITICAL on if it returns.
select 'Ask SILO ad destination caveat' as check_name,
 case when to_regclass('public.silo_chat_schema_catalog') is null then 'MISSING: schema catalog'
 when not exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_v')
   then 'STALE: meta_ad_performance_v is not in the Ask SILO catalog; run refresh_chat_schema_catalog()'
 when exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_v'
     and description like '%that relies on it%')
   then 'CRITICAL: the catalog still tells Ask SILO that page-post ads rely on effective_object_url, which this account refuses; apply 20260916030000'
 when not exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_v'
     and description like '%link_url_source%')
   then 'STALE: the catalog no longer explains link_url_source; a later migration replaced the description instead of appending'
 else 'ok' end as status;

-- Ask SILO evidence scope + diagnostics (20260916140000).
--
-- Three things, all of which failed silently rather than loudly when they were
-- wrong, which is why they are asserted here rather than left to a reader.
--
--  1. silo_chat_audit_log.diagnostics. The edge function retries its insert
--     WITHOUT this column when it is missing, so a forgotten migration costs
--     diagnostics with no error anywhere -- exactly the "prod is not what the
--     repo claims" gap deployment-drift-check.yml exists for.
--  2. The view's explicit column list. A `create or replace view` that drops
--     the column does not error; every reader just keeps seeing the old shape.
--     Same trap request_id documented.
--  3. The stale coverage claim staying gone. A card that states its own
--     history depth in words cannot notice that it aged: this one said "about
--     7 weeks, from 2026-07-08, too shallow for launch comps" over a table
--     holding 415 days back to 2025-07-28, and steered questions off it. A
--     replacement RANGE would age identically, so the check is that no
--     hardcoded range returns at all, not that a newer one is present.
select 'Ask SILO evidence scope' as check_name,
 case when to_regclass('public.silo_chat_audit_log') is null then 'MISSING: silo_chat_audit_log'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='silo_chat_audit_log' and column_name='diagnostics')
   then 'MISSING: silo_chat_audit_log.diagnostics; apply 20260916140000'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='silo_chat_audit_log_v' and column_name='diagnostics')
   then 'MISSING: silo_chat_audit_log_v does not expose diagnostics; a create-or-replace dropped it'
 when to_regclass('public.silo_chat_schema_catalog') is null then 'MISSING: schema catalog'
 when exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_daily'
     and description ~* '(weeks of history|from 20[0-9]{2}-[0-9]{2}-[0-9]{2}\)|do not use it for launch comps)')
   then 'CRITICAL: the Meta ad-level card states a hardcoded coverage range again; coverage is measured by describe_relations, never written into a card'
 when not exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_daily'
     and description like '%COVERAGE IS MEASURED, NEVER REMEMBERED%')
   then 'STALE: the Meta ad-level card lost its measure-it-first instruction; a later migration replaced the description instead of appending'
 when not exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'marketing_daily_totals_v'
     and description like '%ALREADY COMBINED ACROSS PLATFORMS%')
   then 'STALE: marketing_daily_totals_v no longer warns that its figures pool every platform'
 else 'ok' end as status;

-- Can the Meta creative backfill even record a run?
--
-- scripts/meta-creative-backfill.mjs opens a sync_jobs row with job_type
-- 'meta_creative_backfill' before it fetches anything, so without
-- 20260916150000 the whole backfill dies on its first statement with a CHECK
-- violation. That is a loud failure rather than a silent one -- but it fails
-- at the moment someone runs a 3-hour job they wanted the results of, which
-- is the worst time to discover a migration was never applied. The daily
-- drift check reads this instead.
--
-- Asserted by TRYING the value against the live constraint rather than by
-- pattern-matching its text: a CHECK can be rewritten in any number of
-- equivalent ways, and what matters is whether the insert would be allowed.
select 'Meta creative backfill job type' as check_name,
 case when to_regclass('public.sync_jobs') is null then 'MISSING: sync_jobs'
 when not exists(
   select 1 from pg_constraint
   where conrelid = 'public.sync_jobs'::regclass and contype = 'c'
     and conname = 'sync_jobs_job_type_check'
     and pg_get_constraintdef(oid) like '%meta_creative_backfill%')
   then 'MISSING: sync_jobs.job_type does not accept meta_creative_backfill; apply 20260916150000'
 else 'ok' end as status;

-- Is Ask SILO still telling people a catalog ad has no destination?
--
-- 20260916030000 wrote a coverage caveat onto meta_ad_performance_v's catalog
-- description, and that text reaches the model VERBATIM. It asserted that the
-- ads which resolved nothing "expose no destination field at all" -- an
-- inference drawn from a single 126-ad window, and DISPROVED on 2026-09-17
-- when the probe found 14 of 14 such ads carrying one in template_data or on
-- the page post. It also claimed "no UTMs on any ad" while 759 carry them.
--
-- 20260917120000 replaces that block. A targeted replace NO-OPS SILENTLY when
-- production's text has drifted from what it expects, which would leave the
-- disproved claim in the prompt with nothing to show for it -- so this asserts
-- the OUTCOME rather than trusting the update, and doubles as a guard against
-- a later migration reintroducing it.
select 'Ask SILO ad destination coverage claim' as check_name,
 case when to_regclass('public.silo_chat_schema_catalog') is null then 'MISSING: schema catalog'
 when not exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_v')
   then 'STALE: meta_ad_performance_v is not in the Ask SILO catalog; run refresh_chat_schema_catalog()'
 when exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_v'
     and description like '%expose no destination field at all%')
   then 'CRITICAL: the catalog still tells Ask SILO those ads have no destination field, which the 2026-09-17 probe disproved; apply 20260917120000'
 when exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_v'
     and description like '%no UTMs on any ad%')
   then 'CRITICAL: the catalog still claims no ad carries UTMs; 759 do. Apply 20260917120000'
 when not exists(select 1 from public.silo_chat_schema_catalog
   where relname = 'meta_ad_performance_v'
     and description like '%template_data%')
   then 'STALE: the catalog does not name template_data as a destination source; a later migration replaced the description instead of appending'
 else 'ok' end as status;

-- Demand Planner candidate ledger. Placed ABOVE the Plaid marker on purpose --
-- see the note at the end of this file: everything after that marker is
-- executed by the Plaid fixture, which does not build this schema.
select 'Forecast candidate ledger' as check_name,
 case when to_regclass('public.forecast_candidate_ledger') is null then 'MISSING: forecast candidate ledger migration'
 when not (select relrowsecurity from pg_class where oid=to_regclass('public.forecast_candidate_ledger'))
   then 'CRITICAL: forecast_candidate_ledger RLS disabled'
 -- The ledger's whole value is that a frozen forecast cannot be restated. The
 -- runner writes with the service role, which bypasses RLS, so immutability
 -- lives in the trigger or nowhere.
 when not exists(select 1 from pg_trigger where tgrelid=to_regclass('public.forecast_candidate_ledger')
   and tgname='forecast_candidate_ledger_append_only' and tgenabled<>'D')
   then 'CRITICAL: the append-only trigger is missing or disabled; a frozen forecast can be rewritten'
 -- Idempotency: without this a re-run writes a second, differently-computed
 -- number for the same decision.
 when not exists(select 1 from pg_class where relname='forecast_candidate_ledger_identity_uq' and relkind='i')
   then 'CRITICAL: the candidate/category/horizon/cutoff unique index is missing'
 when not exists(select 1 from pg_constraint where conrelid=to_regclass('public.forecast_candidate_ledger')
   and conname='forecast_ledger_no_lookahead')
   then 'CRITICAL: the no-look-ahead constraint is missing'
 -- Without this a dropped monthly run is not a gap but a licence: the next
 -- run's catch-up would freeze a cutoff whose outcome is already complete, and
 -- the scorer would count it as prospective evidence toward promotion.
 when not exists(select 1 from pg_constraint where conrelid=to_regclass('public.forecast_candidate_ledger')
   and conname='forecast_ledger_frozen_before_outcome' and convalidated)
   then 'CRITICAL: the frozen-before-outcome constraint is missing or NOT VALID; a forecast can be written after its own outcome'
 -- Any row that slipped in before the constraint existed is retrospective
 -- evidence wearing a prospective label.
 when exists(select 1 from public.forecast_candidate_ledger
   where executed_at >= timezone(business_timezone, horizon_end_date::timestamp))
   then 'CRITICAL: a ledger row was frozen at or after its own horizon closed'
 -- Recording the issuance lag protects nothing unless the scorer reads it: a
 -- forecast issued on day 16 is otherwise scored against the whole month,
 -- including the half that had already elapsed before it existed.
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='forecast_candidate_ledger' and column_name='max_issuance_lag_days')
   then 'MISSING: the issuance-lag bound column'
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='forecast_candidate_cycles') not like '%frozen_days_into_horizon > r.max_issuance_lag_days%'
   then 'CRITICAL: the scorer does not gate on the issuance lag; a forecast issued mid-month still counts toward promotion'
 -- Supabase's default privileges grant ALL on a new public table. With RLS and
 -- no policy an UPDATE then succeeds with ZERO ROWS, which reads exactly like a
 -- write that worked, so the revoke has to be explicit.
 when has_table_privilege('authenticated','public.forecast_candidate_ledger','UPDATE')
   or has_table_privilege('authenticated','public.forecast_candidate_ledger','INSERT')
   or has_table_privilege('authenticated','public.forecast_candidate_ledger','DELETE')
   then 'CRITICAL: authenticated can write to forecast_candidate_ledger directly'
 when has_table_privilege('anon','public.forecast_candidate_ledger','SELECT')
   then 'CRITICAL: anon can read forecast_candidate_ledger'
 else 'ok' end as status;

select 'Forecast candidate authorization' as check_name,
 case when to_regprocedure('public.forecast_yoy_shift_v1(uuid,date,text,integer,numeric,numeric)') is null
   then 'MISSING: forecast candidate migration'
 -- The engine functions take an explicit company id. They shipped first as
 -- SECURITY DEFINER functions asking pg_has_role(current_user,'service_role')
 -- -- and inside a definer function current_user is the OWNER, so that
 -- answered yes for every signed-in user. Authorization is the GRANT now; this
 -- asserts it.
 --
 -- Matched by NAME over pg_proc rather than by a written-out signature. Two
 -- reasons, one of which already bit: a hardcoded signature ERRORS rather than
 -- failing when the function's arguments change (adding the issuance-lag
 -- parameter left this check naming a 7-argument form the migration had
 -- dropped, so verify would have thrown after apply instead of reporting.
 -- (Note this comment deliberately does not end in a semicolon: the splitter
 -- that sends this file to production counts end-of-line terminators, and a
 -- comment shaped like one breaks that invariant.)
 -- and a signature names ONE overload, so a leftover or newly added one would
 -- keep its grants with nothing noticing. Every overload of these names must
 -- be unreachable from a browser role, whatever its arguments.
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('forecast_yoy_shift_v1', 'record_forecast_candidate_run',
                       'forecast_actuals_matured_through')
     and (has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or has_function_privilege('anon', p.oid, 'EXECUTE')))
   then 'CRITICAL: an engine function (forecast_yoy_shift_v1 / record_forecast_candidate_run / forecast_actuals_matured_through) is callable by a browser role; they take an arbitrary company id'
 -- ...and the in-function gate must NOT go back to inferring the caller's role.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='forecast_candidate_may_act') like '%pg_has_role%'
   then 'CRITICAL: the tenant gate is inferring the caller role again; inside SECURITY DEFINER that is always the owner'
 -- The planner-facing side, also by name: at least one overload must be
 -- reachable, and none of them may be reachable by anon.
 when not exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'evaluate_forecast_candidate'
     and has_function_privilege('authenticated', p.oid, 'EXECUTE'))
   then 'CRITICAL: a planner cannot read the promotion recommendation'
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('evaluate_forecast_candidate', 'forecast_candidate_cycles',
                       'void_forecast_candidate_run')
     and has_function_privilege('anon', p.oid, 'EXECUTE'))
   then 'CRITICAL: a planner-facing forecast function is callable by anon'
 -- Voiding removes a result from scoring, and a void can turn a HOLD into a
 -- pass by deleting the cycle that broke the streak. Same-company is not a
 -- permission: this must require exec/owner, and deliberately NOT
 -- is_admin_user(), which nearly the whole company passes.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='void_forecast_candidate_run') not like '%is_exec_or_owner%'
   then 'CRITICAL: voiding a frozen forecast is not gated on exec/owner; any member can exclude an unfavourable cycle'
 -- The writer must decide expiry by the CALENDAR too, not only by data
 -- maturity: when the sync lags, the two disagree and the insert hits the
 -- table constraint instead, turning a late sync into a failed job.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='record_forecast_candidate_run') not like '%now())::date >= v_horizon_end%'
   then 'CRITICAL: the writer has no wall-clock expiry test; a lagging sync will raise a constraint violation instead of reporting expired'
 else 'ok' end as status;

select 'Forecast candidate baselines' as check_name,
 case when to_regclass('public.forecast_model_baselines') is null then 'MISSING: forecast baseline table'
 when not (select relrowsecurity from pg_class where oid=to_regclass('public.forecast_model_baselines'))
   then 'CRITICAL: forecast_model_baselines RLS disabled'
 -- An absent baseline must read as "not recorded" and never as "beaten".
 -- Baseballism's two measured rows come from report f98754f7; if they are gone
 -- the promotion gate cannot compare against anything.
 when not exists(select 1 from public.forecast_model_baselines
   where baseline_key='portfolio' and horizon_days=30)
   then 'STALE: no 30-day portfolio baseline recorded; the promotion gate has nothing to compare against'
 when not exists(select 1 from public.forecast_model_baselines
   where baseline_key='category' and sku_category='Youth' and horizon_days=30)
   then 'STALE: no 30-day Youth baseline recorded'
 else 'ok' end as status;

select 'Forecastable product types (modelled, not hardcoded)' as check_name,
 case when to_regclass('public.product_type_profile') is null
   then 'MISSING: product_type_profile; run 20260917180000_product_type_profile.sql'
 when to_regclass('public.product_type_forecastable_v') is null
   then 'MISSING: product_type_forecastable_v'
 when not (select relrowsecurity from pg_class where oid=to_regclass('public.product_type_profile'))
   then 'CRITICAL: product_type_profile RLS disabled'
 when has_table_privilege('anon','public.product_type_profile','SELECT')
   then 'CRITICAL: anon can read product_type_profile'
 -- The classification view must NOT be security_invoker. po_lines RLS is
 -- narrower than company (is_admin_user() OR created_by = auth.uid()), and
 -- "never purchased" is what separates a service line from merchandise -- so an
 -- invoker view hands a buyer and an admin DIFFERENT classifications for the
 -- same type, making the answer a property of the reader.
 when coalesce((select option_value from pg_options_to_table(
        (select reloptions from pg_class where relname='product_type_forecastable_v'))
        where option_name='security_invoker'), 'false') = 'true'
   then 'CRITICAL: product_type_forecastable_v is security_invoker; classification would vary by reader'
 -- The runner is service-role, where active_company_id() is null, so it cannot
 -- read the view at all and needs the explicit-company counterpart.
 when to_regprocedure('public.forecastable_product_types(uuid)') is null
   then 'MISSING: forecastable_product_types(uuid); the monthly runner cannot enumerate categories'
 when has_function_privilege('authenticated','public.forecastable_product_types(uuid)','EXECUTE')
   then 'CRITICAL: forecastable_product_types takes an explicit company and must be service_role only'
 -- Negative on-hand is OVERSOLD stock, which is evidence the type IS stocked.
 -- A `> 0` test classifies it as a service line and drops real merchandise from
 -- every forecast silently (caught on Canvas Totes at -253).
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='forecastable_product_types') like '%coalesce(st.oh,0) > 0%'
   then 'CRITICAL: on-hand tested with > 0; oversold merchandise is misclassified as a service line'
 else 'ok' end as status;

select 'Forecast functions carry no tenant-specific default' as check_name,
 case when to_regprocedure('public.record_forecast_candidate_run(uuid,date,text,text,integer,numeric,numeric,integer)') is null
   then 'MISSING: forecast candidate migration'
 -- A default category is a claim about what is normal, and in a component meant
 -- to serve any tenant the normal category is not one company's catalogue. This
 -- matches any quoted default on a text parameter named p_sku_category.
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public'
     and p.proname in ('record_forecast_candidate_run','forecast_candidate_cycles','evaluate_forecast_candidate')
     and pg_get_function_arguments(p.oid) ~ 'p_sku_category text DEFAULT')
   then 'CRITICAL: a forecast function still defaults its product category to one tenant''s value'
 else 'ok' end as status;

select 'Forecast method selections are prospective' as check_name,
 case when to_regclass('public.forecast_method_selections') is null
   then 'MISSING: forecast_method_selections; run 20260918000000_forecast_method_competition.sql'
 when not (select relrowsecurity from pg_class where oid=to_regclass('public.forecast_method_selections'))
   then 'CRITICAL: forecast_method_selections RLS disabled'
 -- THE constraint. A selection whose evidence reaches the cutoff it governs
 -- could have been made after seeing the result it is used to justify, which is
 -- indistinguishable from no record at all. The job writes with the service
 -- role and bypasses RLS, so this has to be a CHECK.
 when not exists(select 1 from pg_constraint where conrelid=to_regclass('public.forecast_method_selections')
   and conname='fms_evidence_precedes_cutoff' and convalidated)
   then 'CRITICAL: the evidence-precedes-cutoff constraint is missing or NOT VALID'
 -- Any row that slipped in before it existed.
 when exists(select 1 from public.forecast_method_selections where evidence_to >= effective_from_cutoff)
   then 'CRITICAL: a recorded selection was made from evidence reaching its own cutoff'
 when not exists(select 1 from pg_trigger where tgrelid=to_regclass('public.forecast_method_selections')
   and tgname='forecast_method_selections_append_only' and tgenabled<>'D')
   then 'CRITICAL: the append-only trigger is missing or disabled; a recorded selection can be rewritten'
 when not exists(select 1 from pg_class where relname='forecast_method_selections_identity_uq' and relkind='i')
   then 'CRITICAL: the company/category/horizon/cutoff unique index is missing'
 when has_table_privilege('authenticated','public.forecast_method_selections','INSERT')
   or has_table_privilege('authenticated','public.forecast_method_selections','UPDATE')
   or has_table_privilege('authenticated','public.forecast_method_selections','DELETE')
   then 'CRITICAL: authenticated can write forecast_method_selections directly'
 when has_table_privilege('anon','public.forecast_method_selections','SELECT')
   then 'CRITICAL: anon can read forecast_method_selections'
 else 'ok' end as status;

select 'Forecast competition methods' as check_name,
 case when to_regclass('public.forecast_method_selections') is null
   then 'MISSING: forecast competition migration'
 -- Every method must report the newest day it read, and the ledger must bind
 -- it. The ORIGINAL no-look-ahead CHECK keys on Candidate_YoY_Shift_v1's own
 -- provenance columns, which became nullable when the ledger was generalised --
 -- and a CHECK passes trivially on NULL, so without this column the guarantee
 -- would silently apply to one method out of four.
 when not exists(select 1 from pg_attribute where attrelid=to_regclass('public.forecast_candidate_ledger')
   and attname='inputs_through_date' and attnotnull and not attisdropped)
   then 'CRITICAL: forecast_candidate_ledger.inputs_through_date is missing or nullable'
 when not exists(select 1 from pg_constraint where conrelid=to_regclass('public.forecast_candidate_ledger')
   and conname='forecast_ledger_inputs_precede_cutoff' and convalidated)
   then 'CRITICAL: the generic inputs-precede-cutoff constraint is missing or NOT VALID'
 when exists(select 1 from public.forecast_candidate_ledger where inputs_through_date >= cutoff_date)
   then 'CRITICAL: a ledger row read source data at or after its own cutoff'
 -- The scorer and the selector take an explicit company id and read that
 -- company's sales. Inside a SECURITY DEFINER function there is no way to tell
 -- a service-role caller from a user, so an authenticated grant on either is a
 -- tenant leak. Users read the RESULT through forecast_method_selections, whose
 -- RLS scopes it.
 when to_regprocedure('public.score_forecast_methods(uuid,text,integer,date,date)') is null
   then 'MISSING: score_forecast_methods'
 when has_function_privilege('authenticated','public.score_forecast_methods(uuid,text,integer,date,date)','EXECUTE')
   then 'CRITICAL: score_forecast_methods is callable by authenticated with any company id'
 when to_regprocedure('public.select_forecast_method(uuid,text,integer,date,integer,text)') is null
   then 'MISSING: select_forecast_method'
 when has_function_privilege('authenticated','public.select_forecast_method(uuid,text,integer,date,integer,text)','EXECUTE')
   then 'CRITICAL: select_forecast_method is callable by authenticated'
 when to_regprocedure('public.record_forecast_method_run(uuid,date,text,text,integer,integer)') is null
   then 'MISSING: record_forecast_method_run'
 when has_function_privilege('authenticated','public.record_forecast_method_run(uuid,date,text,text,integer,integer)','EXECUTE')
   then 'CRITICAL: record_forecast_method_run is callable by authenticated'
 -- Each competing method exists and is service-role only.
 when to_regprocedure('public.forecast_run_rate_v1(uuid,date,text,integer)') is null
   or to_regprocedure('public.forecast_seasonal_naive_v1(uuid,date,text,integer)') is null
   or to_regprocedure('public.forecast_blend_v1(uuid,date,text,integer)') is null
   then 'MISSING: one of the competing method functions'
 when has_function_privilege('authenticated','public.forecast_run_rate_v1(uuid,date,text,integer)','EXECUTE')
   or has_function_privilege('authenticated','public.forecast_seasonal_naive_v1(uuid,date,text,integer)','EXECUTE')
   or has_function_privilege('authenticated','public.forecast_blend_v1(uuid,date,text,integer)','EXECUTE')
   then 'CRITICAL: a competing method function is callable by authenticated with any company id'
 -- The buy report filters ledger rows on horizon_months, which only exists on
 -- the view. A create-or-replace that drops it does not error -- it just makes
 -- every category read "no forward record yet", which is the exact wrong answer
 -- this column was added to prevent.
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='forecast_candidate_ledger_v' and column_name='horizon_months')
   then 'CRITICAL: forecast_candidate_ledger_v has lost horizon_months; the buy report would report no forward record'
 -- A learned-nothing guard, matching the one on card split rules: the
 -- competition must never store a WEIGHT per category. Fixed weights are the
 -- specification; a fitted one is the search this whole exercise rejected.
 when exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='forecast_method_selections'
   and column_name in ('weight','weights','blend_weight','tuned_parameters'))
   then 'CRITICAL: forecast_method_selections has grown a fitted weight column'
 else 'ok' end as status;

-- ── Tenant boundary: SECURITY DEFINER reachability ──────────────────────────
-- A SECURITY DEFINER function runs as its owner and therefore bypasses RLS
-- completely. Its ONLY boundary is the EXECUTE grant -- and Supabase's default
-- privileges on the `public` schema grant EXECUTE to `public` (so: anon and
-- authenticated) on every newly created function unless it is revoked
-- explicitly. That default is how `chat_run_readonly_query` ended up callable
-- by anon (20260904330000), and on 2026-09-17 an audit found three more:
-- `purge_better_reports_overlap` (deletes another tenant's sales_by_day),
-- `backfill_company_entity_batch` (stamps unclaimed rows with any company id)
-- and `attach_stamp_company_entity_id_triggers` (DDL), all confirmed callable
-- as `anon` against a company the caller had no relationship to.
--
-- The point of an ALLOWLIST rather than a list of the known-bad four: the bug
-- is a DEFAULT, so the next instance arrives by someone adding a perfectly
-- ordinary function and not thinking about grants. A denylist cannot see that
-- one; an allowlist goes red the day it lands. Adding a name here is a
-- deliberate act -- do it only once the function is safe for an
-- UNAUTHENTICATED caller, which in practice means it is a trigger function, or
-- it keys entirely off auth.uid()/active_company_id() (both NULL for anon, so
-- it returns false or no rows), or it gates itself internally.
select 'Definer functions reachable by anon' as check_name,
 case when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f' and p.prosecdef
     and has_function_privilege('anon', p.oid, 'EXECUTE')
     and p.proname not in (
       'ad_platforms_expected','audit_revenue_projections','can_access_entity',
       'can_approve_seo_tasks','can_manage_journal_entries',
       'check_publication_after_baselines','check_seo_measurement_window',
       'check_seo_publication_admissible',
       'current_user_can_manage_payment_requests','employees_autolink_profile',
       'ensure_entity_state','ensure_profile','forecast_candidate_may_act',
       'handle_new_user','handle_user_email_update','is_active_user',
       'is_admin_user','is_authenticated_user','is_entity_admin',
       'is_entity_member','is_owner_admin','is_owner_or_admin','next_location_id',
       'notify_slack_launch_comment','notify_slack_launch_created',
       'notify_slack_payment_request','notify_slack_sample_created',
       'notify_slack_task_created','record_product_concept_revision',
       'record_seo_task_revision','resync_tasks_on_initiative_move',
       'saved_report_usage','stamp_changed_by','stamp_company_entity_id',
       'stamp_created_by','stamp_launch_archived_by','void_card_posting',
       -- Two-step login (20261014000000): PostgREST runs the pre-request hook
       -- as the request's role, anon included, so both MUST stay anon-callable.
       -- Safe: auth.uid() is NULL for anon, so they answer "satisfied" and
       -- disclose nothing; they read only the caller's own factors.
       'mfa_session_satisfied','silo_check_request',
       -- Batch cards (20261207180000): both are TRIGGER functions, which is
       -- the first case this note names. Called directly they raise "can only
       -- be called as a trigger" without touching a row, and neither reads an
       -- argument. They are anon-callable only because of the schema default.
       'silo_action_request_targets_guard','silo_action_request_targets_release'))
   then 'CRITICAL: a SECURITY DEFINER function is executable by anon and is not on the reviewed allowlist'
 else 'ok' end as status;

-- ── An RLS policy the BROWSER can actually satisfy ──────────────────────────
-- A policy is evaluated AS THE CALLER, so every function it names must be
-- EXECUTE-able by that caller. Postgres does not refuse the policy when it is
-- not: the SELECT, INSERT or UPDATE fails at request time with
-- "permission denied for function", for every person the policy was written
-- for, and nothing about the policy's own definition looks wrong. Tests run as
-- the database OWNER never see it, which is why this has to be asked of the
-- live grants.
--
-- That is what shipped to production on 2026-12-01: the three po_vendor_emails
-- queue policies asked the right question, but through
-- silo_api_may_set_po_status(uuid,uuid,uuid) -- internal to the
-- developer-platform tools and deliberately not granted to `authenticated` --
-- so nobody could queue a purchase-order email at all. 20261201194000 fixed
-- that one instance with may_queue_po_vendor_email(), a browser-facing
-- wrapper. This check is the CLASS: every policy on every table, forever.
--
-- The functions are taken from pg_depend, which records the exact pg_proc the
-- policy expression resolved to, so a signature nobody may call is not
-- excused by a same-named overload that everybody may (and built-ins need no
-- special case: everyone holds EXECUTE in pg_catalog).
--
-- EACH browser role is judged on its own. `authenticated` is subject to a
-- policy written `to public` as well as to one naming it.
--
-- `anon` is judged where a policy NAMES anon, and -- because PostgreSQL
-- applies a `to public` policy to anon too -- on EVERY policy of a table that
-- has at least one policy naming anon. That one policy is what makes the table
-- an intended anonymous surface (`access_requests` is the only one today), and
-- on such a table a `to public` policy calling something only `authenticated`
-- may execute would refuse anonymous requests for real. A `to public` policy
-- on an internal table is NOT such a surface: Supabase's default grants leave
-- anon holding table privileges across `public`, so ~180 operational policies
-- are refusing anon through active_company_id() exactly as intended, and
-- judging those would bury the signal.
--
-- A pair is only a fault where that role also holds the table privilege the
-- policy's command needs -- without the grant the policy never runs for it.
with pol as (
  select c.oid as reloid, c.relname as tbl, p.oid as poloid, p.polname, p.polcmd, p.polroles
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
), applies as (
  select pol.*, 'authenticated'::name as rolname
    from pol
   where pol.polroles = '{0}'::oid[]
      or exists (select 1 from pg_roles r
                  where r.oid = any(pol.polroles) and r.rolname = 'authenticated')
  union all
  select pol.*, 'anon'::name
    from pol
   where exists (select 1 from pg_roles r
                  where r.oid = any(pol.polroles) and r.rolname = 'anon')
      or (pol.polroles = '{0}'::oid[]
          and exists (select 1 from pg_policy p2
                       where p2.polrelid = pol.reloid
                         and exists (select 1 from pg_roles r2
                                      where r2.oid = any(p2.polroles)
                                        and r2.rolname = 'anon')))
), subject as (
  select applies.*
    from applies
   where has_table_privilege(applies.rolname, applies.reloid,
           case applies.polcmd when 'r' then 'select' when 'a' then 'insert'
                               when 'w' then 'update' when 'd' then 'delete'
                               else 'select, insert, update, delete' end)
), unreachable as (
  select subject.tbl, subject.polname, subject.rolname,
         d.refobjid::regprocedure::text as fn
    from subject
    join pg_depend d on d.classid = 'pg_policy'::regclass
                    and d.objid = subject.poloid
                    and d.refclassid = 'pg_proc'::regclass
   where not has_function_privilege(subject.rolname, d.refobjid, 'execute')
)
select 'RLS policies name only functions the browser may execute' as check_name,
       coalesce('CRITICAL: an RLS policy calls a function the browser may not execute, so that table refuses the people it is written for: '
                  || string_agg(distinct tbl || '.' || polname || ' (' || rolname || ') -> ' || fn, ', '),
                'ok') as status
  from unreachable;

-- Security audit 2026-10-08 (20261008120000). An invite must not grant more
-- than its sender holds, and the retired `using (true)` PO / Launch policies
-- must stay gone (permissive policies OR together, so one of them back would
-- reopen cross-tenant reads whatever the *_active_* policies say).
select 'Security audit 2026-10-08: invites, retired open policies, PO naming, signed sample-notify' as check_name,
 case
 when pg_get_functiondef('public.create_org_invite(text,text,text)'::regprocedure)
        not like '%only an owner can invite another owner%'
   or pg_get_functiondef('public.create_org_invite(text,text,text)'::regprocedure)
        not like '%only an owner can invite into the %'
   then 'MISSING: create_org_invite lets any admin grant owner or a finance/exec/admin department; apply 20261008120000'
 when exists (
   select 1 from pg_policy
   where polrelid in (select oid from pg_class
                       where relnamespace = 'public'::regnamespace
                         and relname in ('factories','po_headers','po_lines','po_costing','po_costing_lines',
                                         'launch_tasks','launch_assets','launch_comments','launch_system_links'))
     and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid), '')
         not ilike '%active_company_id()%')
   then 'CRITICAL: a PO / costing / Launch policy is not scoped to active_company_id() (cross-tenant); apply 20261008120000'
 when has_function_privilege('anon', 'public.generate_next_po_name(uuid)', 'EXECUTE')
   then 'MISSING: anon can execute generate_next_po_name; apply 20261008120000'
 -- sample-notify is public; the trigger must sign its calls and the function's
 -- once-only claims must be service-only.
 when to_regclass('public.sample_notification_claims') is null
   or pg_get_functiondef('public.notify_sample_events()'::regprocedure) not like '%x-silo-trigger-secret%'
   then 'MISSING: sample-notify claims table or signed notify_sample_events(); apply 20261008120000'
 when not (select relrowsecurity from pg_class where oid = to_regclass('public.sample_notification_claims'))
   or has_table_privilege('anon', 'public.sample_notification_claims', 'select')
   or has_table_privilege('authenticated', 'public.sample_notification_claims', 'select')
   or has_table_privilege('authenticated', 'public.sample_notification_claims', 'insert')
   then 'CRITICAL: sample_notification_claims is readable or writable from a browser session'
 else 'ok' end as status;

-- The four closed by 20260917210000, asserted individually. The allowlist check
-- above would catch an anon re-grant; this one also catches an `authenticated`
-- re-grant, which is the likelier accident (a `create or replace` restores the
-- schema default) and is still cross-tenant: none of these four takes the
-- caller's company from active_company_id(), they all take it as an argument.
select 'Service-role-only tenant primitives' as check_name,
 case
 when to_regprocedure('public.purge_better_reports_overlap(uuid)') is null
   then 'MISSING: purge_better_reports_overlap; apply 20260917210000'
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('purge_better_reports_overlap','backfill_company_entity_batch',
                       'attach_stamp_company_entity_id_triggers','refresh_demand_coverage_base_mv')
     and (has_function_privilege('anon', p.oid, 'EXECUTE')
       or has_function_privilege('authenticated', p.oid, 'EXECUTE')))
   then 'CRITICAL: a cross-tenant service-role primitive is callable from a browser session'
 -- The in-body belt. It must read the `role` GUC, NOT current_user: inside a
 -- SECURITY DEFINER function current_user is the OWNER, so a current_user guard
 -- is inert and merely looks like a control. Measured, and caught by a mutation
 -- test that re-grants EXECUTE and calls as anon/authenticated.
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('purge_better_reports_overlap','backfill_company_entity_batch')
     and pg_get_functiondef(p.oid) not like '%current_setting(''role''%')
   then 'CRITICAL: the service-role guard is missing or reads current_user (inert under SECURITY DEFINER)'
 -- A destructive function must not carry a default target.
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'purge_better_reports_overlap'
     and p.pronargdefaults > 0)
   then 'CRITICAL: purge_better_reports_overlap has a default company again'
 else 'ok' end as status;

-- No RPC may resolve an ambiguous tenant by naming one. `active_company_id()`
-- returns NULL rather than guessing, which is correct; the bug was callers
-- coalescing that NULL to Baseballism's uuid and carrying on. Membership is a
-- grant of access to a tenant's data, so "we don't know which company" has to
-- stop the call.
select 'No silent Baseballism fallback in RPCs' as check_name,
 case when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and p.proname in ('admin_update_profile','approve_access_request')
     and pg_get_functiondef(p.oid) like '%3bd934c9-4cdd-429b-9076-f8f6b45d4eb7%')
   then 'CRITICAL: a membership-granting RPC still defaults its company to Baseballism'
 else 'ok' end as status;

-- ── The tenant boundary must not be self-writable ──────────────────────────
-- active_company_id() is `select active_company_id from profiles where id =
-- auth.uid()`, and EVERY company-scoped policy in SILO is `company_entity_id =
-- active_company_id()`. So profiles.active_company_id is not an ordinary
-- column: it is the input the whole tenant model resolves through. Same for
-- profiles.role, which is_admin()/is_exec_or_owner() fall back to whenever
-- there is no membership row for the active company -- exactly the state a
-- forged active_company_id produces.
--
-- RLS cannot protect either one. `profiles_update_self` is `using (id =
-- auth.uid())`, which constrains WHICH ROW may be written and says nothing
-- about WHICH COLUMNS; column privileges are the only mechanism, and until
-- 20260917210000 they had never been narrowed from the schema default.
-- Measured on production 2026-09-17: one self-UPDATE took a Test Company user
-- to 1,164,910 of Baseballism's sales rows with is_admin() true.
--
-- This check is worth more than the RLS checks above it. A policy that scopes
-- rows by a column its subject can rewrite is not a boundary, and that is not
-- visible in pg_policy -- which is why the first audit of this schema passed it.
select 'Profiles privilege columns are not self-writable' as check_name,
 case
 when has_column_privilege('authenticated','public.profiles','active_company_id','UPDATE')
   then 'CRITICAL: any signed-in user can repoint their own active_company_id at another tenant'
 when has_column_privilege('authenticated','public.profiles','role','UPDATE')
   then 'CRITICAL: any signed-in user can make themselves owner'
 when has_column_privilege('authenticated','public.profiles','is_active','UPDATE')
   then 'CRITICAL: is_active is self-writable'
 when has_column_privilege('authenticated','public.profiles','department','UPDATE')
   then 'CRITICAL: department is self-writable, and finance gates read it'
 when has_column_privilege('authenticated','public.profiles','active_company_id','INSERT')
   or has_column_privilege('authenticated','public.profiles','role','INSERT')
   then 'CRITICAL: the same escalation is open on the INSERT path'
 when has_column_privilege('anon','public.profiles','name','UPDATE')
   or has_column_privilege('anon','public.profiles','name','INSERT')
   then 'CRITICAL: anon can write profiles'
 -- The other half: an over-lock silently breaks the profile page's save, and
 -- the likely response to that is `grant update on profiles`, which reopens
 -- everything above.
 when not has_column_privilege('authenticated','public.profiles','name','UPDATE')
   or not has_column_privilege('authenticated','public.profiles','default_page','UPDATE')
   or not has_column_privilege('authenticated','public.profiles','avatar_url','UPDATE')
   then 'CRITICAL: a user can no longer edit their own name/landing page/avatar; v2/profile.html save is broken'
 else 'ok' end as status;

-- ── Membership is not self-grantable ───────────────────────────────────────
-- entity_memberships is THE authorization primitive: is_admin(),
-- is_exec_or_owner(), is_entity_admin(), can_manage_journal_entries() and
-- set_active_company() all read it. `memberships_insert_self` was a PERMISSIVE
-- insert policy whose entire WITH CHECK was `(user_id = auth.uid())` -- it
-- constrained WHO the row was about and said nothing about WHICH COMPANY or
-- WHICH ROLE, and permissive policies OR, so it granted precisely what the
-- memberships_insert_admin policies beside it existed to withhold.
--
-- It is the one that DEFEATS the profiles fix rather than sitting beside it:
-- nothing is forged, the attacker inserts a real membership row and then calls
-- set_active_company(), which validates membership and duly validates against
-- the row just created. Measured on production 2026-09-18 with 20260917210000
-- applied first -- one INSERT plus one RPC gave a Test Company user 1,165,018
-- Baseballism sales rows, is_admin(), is_exec_or_owner() AND
-- can_manage_journal_entries(), the last being write access to the general
-- ledger.
--
-- Checked as a policy absence AND a grant absence: the policy drop is what
-- closes it today, the revoke is what stops a future permissive policy from
-- reopening it on its own.
select 'Membership is not self-grantable' as check_name,
 case
 when exists (select 1 from pg_policy
   where polrelid = 'public.entity_memberships'::regclass
     and polname = 'memberships_insert_self')
   then 'CRITICAL: any user can enrol themselves into any company as owner_admin'
 when exists (select 1 from pg_policy p
   where p.polrelid = 'public.entity_memberships'::regclass
     and p.polcmd = 'a' and p.polpermissive
     and coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') not like '%is_entity_admin%')
   then 'CRITICAL: a permissive INSERT policy on entity_memberships does not require entity admin'
 when has_table_privilege('authenticated', 'public.entity_memberships', 'INSERT')
   or has_table_privilege('authenticated', 'public.entity_memberships', 'UPDATE')
   or has_table_privilege('authenticated', 'public.entity_memberships', 'DELETE')
   then 'CRITICAL: a browser session can write entity_memberships'
 when has_table_privilege('anon', 'public.entity_memberships', 'INSERT')
   then 'CRITICAL: anon can write entity_memberships'
 -- The other direction: the company picker, login and profile pages all READ
 -- this table to resolve which companies a user belongs to. An over-revoke
 -- breaks sign-in, and the likely response is to restore the whole grant.
 when not has_table_privilege('authenticated', 'public.entity_memberships', 'SELECT')
   then 'CRITICAL: memberships are unreadable; the company picker and login cannot resolve a company'
 else 'ok' end as status;

-- ── Customer accounts: the onboarding form is on the open internet ─────────
-- Four properties, each of which fails silently rather than loudly.
-- Open (shareable) wholesale applications, 20260921120000.
-- The two things that make a PUBLIC row-creating endpoint acceptable: it is
-- off unless a company switched it on, and the writers behind it are not
-- reachable from a browser. Supabase grants EXECUTE on every new public
-- function to anon and authenticated, so the revoke is the whole boundary --
-- without it any signed-in user could rewrite any customer's addresses and
-- contacts by id, and anon could file applications against any tenant.
select 'Customer archiving' as check_name,
 case
 when to_regclass('public.customer_accounts') is null
   then 'MISSING: customer account onboarding migration 20260919140000'
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='customer_accounts' and column_name='archived_at')
   then 'MISSING: archiving migration 20260921160000'
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='customer_accounts_v' and column_name='is_archived')
   then 'STALE: customer_accounts_v predates archived_at; recreate it'
 -- An archived row must not keep its email locked: the partial unique index
 -- and the two live-account lookups all have to exclude it, or a genuine
 -- re-application is refused forever.
 when not exists(select 1 from pg_indexes
   where schemaname='public' and indexname='customer_accounts_live_email_uidx'
     and indexdef like '%archived_at IS NULL%')
   then 'CRITICAL: the live-email index counts archived rows; an archived application locks that address'
 when to_regprocedure('public.set_customer_account_archived(uuid,boolean)') is null
   then 'MISSING: set_customer_account_archived'
 when has_function_privilege('anon',
     to_regprocedure('public.set_customer_account_archived(uuid,boolean)'), 'EXECUTE')
   then 'CRITICAL: archiving is callable with the anon key'
 else 'ok' end as status;

-- The PO Builder vendor PDF prints the company's legal name, ship-to and
-- buyer contact from these columns (20260922130000). Before that they were
-- Baseballism literals in the page, printed for every tenant.
select 'Company document identity' as check_name,
 case
 when (select count(*) from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name in ('legal_name','address_line1','address_line2','city','region','postal_code',
                         'country','phone','purchasing_contact_name','purchasing_contact_phone','purchasing_contact_email')) < 11
   then 'MISSING: company document identity migration 20260922130000'
 else 'ok' end as status;

-- The launch form records an intentional "products not known yet" so an
-- unmeasurable launch stays visible for follow-up (20260922150000). `by` is
-- stamped by trigger, never trusted from the browser, and the flag is cleared
-- by trigger the moment a product is attached or a PO linked, by any writer.
select 'Launch products-unknown flag' as check_name,
 case
 when (select count(*) from information_schema.columns
   where table_schema='public' and table_name='launch_calendar'
     and column_name in ('products_unknown_at','products_unknown_by','products_unknown_note')) < 3
   then 'MISSING: launch products-unknown migration 20260922150000'
 when not exists(select 1 from pg_trigger
   where tgrelid='public.launch_calendar'::regclass and tgname='trg_launch_products_unknown' and not tgisinternal)
   then 'MISSING: trg_launch_products_unknown (products_unknown_by would be client-supplied)'
 when not exists(select 1 from pg_trigger
   where tgrelid='public.launch_product_readiness'::regclass and tgname='trg_launch_products_unknown_clear' and not tgisinternal)
   then 'MISSING: trg_launch_products_unknown_clear (attaching a product would leave a stale "not known yet")'
 when not exists(select 1 from pg_constraint
   where conrelid='public.launch_calendar'::regclass and conname='launch_calendar_products_unknown_consistent')
   then 'MISSING: launch_calendar_products_unknown_consistent'
 else 'ok' end as status;

select 'Attribution reporting stores' as check_name,
 case
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='attribution_store_ids')
   then 'MISSING: attribution reporting stores migration 20261110024500'
 -- Defaulting this to anything but empty would pick stores for every existing
 -- workspace on its behalf. Empty means "not configured", which is what keeps
 -- the Attribution page on its previous behaviour until someone chooses.
 when coalesce((select column_default from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='attribution_store_ids'), '') not like '%{}%'
   then 'CRITICAL: attribution reporting stores do not default to empty'
 when (select is_nullable from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='attribution_store_ids') <> 'NO'
   then 'MISSING: attribution_store_ids should be NOT NULL (null is a third state the page does not read)'
 -- A reporting preference must never have become a collection gate: the sync
 -- reads the coverage allowlist and shopify_attribution_coverage, never this.
 -- prokind='f' is load-bearing: pg_get_functiondef() RAISES 42809 on an
 -- aggregate ('"array_agg" is an aggregate function'), and public carries
 -- aggregates, so without this filter the whole statement errors instead of
 -- answering -- which is how this check went unevaluated from 2026-11-10.
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.prokind='f' and pg_get_functiondef(p.oid) like '%attribution_store_ids%')
   then 'CRITICAL: a database function reads attribution_store_ids; it is a reporting preference, not a collection gate'
 else 'ok' end as status;

select 'Demo workspaces' as check_name,
 case
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='is_demo')
   then 'MISSING: demo workspace flag migration 20261111234000'
 -- Defaulting to true would silence client health for every workspace at once,
 -- which is the one failure mode of this flag that nobody would notice: the
 -- reconcile pass would simply go quiet and stay green.
 when coalesce((select column_default from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='is_demo'), '') not like '%false%'
   then 'CRITICAL: company_settings.is_demo must default to false'
 when (select is_nullable from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='is_demo') <> 'NO'
   then 'MISSING: is_demo should be NOT NULL (null is a third state the pass does not read)'
 -- It means "do not judge this workspace as client health", nothing else. If a
 -- policy or a function ever reads it, it has quietly become a permission or a
 -- data boundary, and RLS -- not a reporting flag -- is this app's boundary.
 when exists(select 1 from pg_policy where pg_get_expr(polqual, polrelid) like '%is_demo%'
    or pg_get_expr(polwithcheck, polrelid) like '%is_demo%')
   then 'CRITICAL: an RLS policy reads company_settings.is_demo; it is a reporting flag, not a permission'
 else 'ok' end as status;

select 'Customer open applications' as check_name,
 case
 when to_regclass('public.customer_accounts') is null
   then 'MISSING: customer account onboarding migration 20260919140000'
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='open_customer_applications')
   then 'MISSING: open applications migration 20260921120000'
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='customer_accounts' and column_name='source')
   then 'MISSING: customer_accounts.source'
 -- Defaulting this on would hand every tenant a public write endpoint they
 -- never asked for.
 when coalesce((select column_default from information_schema.columns
   where table_schema='public' and table_name='company_settings'
     and column_name='open_customer_applications'), '') not like '%false%'
   then 'CRITICAL: open customer applications default to ON'
 when exists(select 1 from unnest(array[
     'public.apply_customer_account_payload(uuid,jsonb)',
     'public.open_customer_application(text,text,text,jsonb)',
     'public.peek_open_customer_application(text)']) f
   where to_regprocedure(f) is not null
     and (has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
       or has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')))
   then 'CRITICAL: an open-application writer is callable with the anon or authenticated key'
 -- ca.* expands at creation time, so a view left over from before the column
 -- existed silently drops it and every application looks invited.
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='customer_accounts_v' and column_name='source')
   then 'STALE: customer_accounts_v predates customer_accounts.source; recreate it'
 else 'ok' end as status;

select 'Customer account onboarding' as check_name,
 case
 when to_regclass('public.customer_accounts') is null
   then 'MISSING: customer account onboarding migration 20260919140000'
 when exists(select 1 from unnest(array['customer_accounts','customer_account_tax_profiles',
     'customer_account_addresses','customer_account_contacts','customer_account_invites',
     'customer_account_activity']) t
   where not (select relrowsecurity from pg_class where oid = to_regclass('public.'||t)))
   then 'CRITICAL: a customer account table has RLS disabled'
 -- The token table is RPC-only. A select policy on it, however well scoped,
 -- puts every live invite hash in front of every member of the company.
 when exists(select 1 from pg_policy where polrelid = 'public.customer_account_invites'::regclass)
   then 'CRITICAL: customer_account_invites has a policy; it is meant to be RPC-only'
 -- The whole reason the tax profile is a separate table: it must be NARROWER
 -- than the directory. If both gates admit the same people, the split is
 -- decoration and an EIN is one join away from a ship-to lookup.
 when not exists(select 1 from pg_policy
   where polrelid = 'public.customer_account_tax_profiles'::regclass and polcmd = 'r'
     and pg_get_expr(polqual, polrelid) like '%can_manage_client_invoices%')
   then 'CRITICAL: the customer tax profile is readable by the whole company; the EIN split is decoration'
 -- Supabase's default privileges grant EXECUTE on every new public function to
 -- anon. For a SECURITY DEFINER submission writer that is the open internet,
 -- reachable with the published anon key. 20260904330000 is the precedent.
 when exists(select 1 from unnest(array[
     'public.customer_onboarding_resolve_token(text,text)',
     'public.submit_customer_account(text,jsonb)',
     'public.claim_customer_card_setup(uuid)',
     'public.record_customer_card_setup(uuid,text,text,text,text,text,text,integer,integer,boolean)',
     'public.bind_customer_account_stripe_customer(uuid,text)']) f
   where to_regprocedure(f) is not null
     and (has_function_privilege('anon', f, 'execute')
       or has_function_privilege('authenticated', f, 'execute')))
   then 'CRITICAL: a service-role-only onboarding RPC is callable with the anon key'
 -- RLS cannot scope a policy to COLUMNS, and Supabase grants `authenticated`
 -- full DML on every new public table -- so the COLUMN privilege is what keeps
 -- a browser session out of the state machine. Without it a finance user can
 -- PATCH status straight to approved, or write the card mirror, which is a
 -- card SILO claims to hold and Stripe has never heard of.
 when exists(select 1 from unnest(array['status','approved_payment_terms','credit_limit',
     'price_tier','stripe_customer_id','card_setup_status','card_last4',
     'card_payment_method_id','default_payment_method_set_at']) c
   where has_column_privilege('authenticated', 'public.customer_accounts', c, 'update'))
   then 'CRITICAL: a customer_accounts state or card-mirror column is directly writable by authenticated'
 when has_table_privilege('authenticated', 'public.customer_accounts', 'insert')
   or has_table_privilege('authenticated', 'public.customer_accounts', 'delete')
   then 'CRITICAL: customer_accounts is client-insertable or deletable; accounts come from the invite RPC only'
 -- The other direction: revoking too much silently breaks the customer page.
 when not has_column_privilege('authenticated', 'public.customer_accounts', 'legal_name', 'update')
   then 'CRITICAL: finance cannot correct a customer name; the column grant was revoked too far'
 else 'ok' end as status;

-- The certificate is the most sensitive object SILO stores for a customer, and
-- storage policies have gone out gating on bucket_id alone before -- three
-- schedule-item-files policies shipped NAMED "by company" with no company
-- clause in any of them (20260904120000). So this asserts the EXISTS is really
-- there, and that it names the TAX PROFILE rather than the account: keyed on
-- the account it would inherit the directory's audience, which is the one
-- thing the separate table exists to prevent.
select 'Customer certificate storage scope' as check_name,
 case
 when to_regclass('public.customer_account_tax_profiles') is null
   then 'MISSING: customer account onboarding migration 20260919140000'
 when not exists(select 1 from storage.buckets where id = 'customer-account-files')
   then 'MISSING: the customer-account-files bucket'
 when (select public from storage.buckets where id = 'customer-account-files')
   then 'CRITICAL: customer-account-files is public; a seller''s permit is served with no RLS at all'
 when (select count(*) from pg_policy
   where polrelid = 'storage.objects'::regclass
     -- BOTH sides coalesced: an INSERT policy has no USING clause at all, so
     -- pg_get_expr(polqual, ...) is NULL there and an uncoalesced concatenation
     -- makes the whole comparison NULL -- which reads as "this policy is not
     -- scoped" for the one policy that governs writing the certificate.
     and coalesce(pg_get_expr(polqual, polrelid), '')
       || coalesce(pg_get_expr(polwithcheck, polrelid), '')
         like '%customer_account_tax_profiles%') < 3
   then 'CRITICAL: a customer-account-files policy does not scope through the tax profile'
 else 'ok' end as status;

-- "Same as" is a pointer, not a copy, and the chain is bounded by construction
-- so the resolving view can be two joins instead of a recursive CTE. Drop a
-- constraint and that view silently starts printing blanks or looping.
select 'Customer address pointer constraints' as check_name,
 case
 when to_regclass('public.customer_account_addresses') is null
   then 'MISSING: customer account onboarding migration 20260919140000'
 when exists(select 1 from unnest(array[
     'customer_account_addresses_business_is_root',
     'customer_account_addresses_no_self_reference',
     'customer_account_addresses_pointer_is_empty']) c
   where not exists(select 1 from pg_constraint where conname = c))
   then 'CRITICAL: an address pointer constraint is missing; a cycle or a half-filled pointer is representable'
 when to_regclass('public.customer_account_addresses_resolved_v') is null
   then 'MISSING: customer_account_addresses_resolved_v'
 else 'ok' end as status;

-- ── Owner grants are company-bound (20261019180000) ──────────────────────
-- admin_update_profile is SECURITY DEFINER, EXECUTE to authenticated, and gated
-- only on is_admin() -- which passes for membership role 'admin'. It mapped
-- p_role='owner' onto membership 'owner_admin' and upserted it with
-- `do update set role = excluded.role`, so an admin calling it with their OWN
-- id became an owner_admin, and could strip an existing one.
--
-- The guard that closes it has to ask about the company being WRITTEN, not the
-- caller's current active company: active_company_id() re-reads
-- profiles.active_company_id, set_active_company() takes no membership lock, and
-- a plpgsql function is volatile, so a switch committed while the call waits on
-- the advisory lock is visible to the next query. An admin of A who owns B could
-- otherwise be granted owner in A. Hence is_owner_admin_of_company(<captured>),
-- in all THREE functions that change owner roles -- a fix in one of them only
-- moves the escalation to the next RPC.
select 'Owner grants are bound to the company being written' as check_name,
 case
 when to_regprocedure('public.admin_update_profile(uuid,text,text,text,boolean,text)') is null
   then 'MISSING: admin_update_profile'
 when to_regprocedure('public.is_owner_admin_of_company(uuid)') is null
   then 'MISSING: run 20261019180000_admin_update_profile_owner_escalation.sql'
 -- The helper must name ONE company and must not fall back to mutable state.
 when (select regexp_replace(prosrc,'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='is_owner_admin_of_company')
      not ilike '%em.entity_id = p_entity_id%'
   then 'CRITICAL: is_owner_admin_of_company does not scope to its argument'
 when (select regexp_replace(prosrc,'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='is_owner_admin_of_company')
      ilike '%active_company_id%'
   then 'CRITICAL: is_owner_admin_of_company re-reads the active company'
 -- Granting owner. Each of the three must ask the company-bound question.
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public'
     and p.proname in ('admin_update_profile','set_workspace_member_role','remove_workspace_member')
     and regexp_replace(p.prosrc,'[[:space:]]+',' ','g')
         not ilike '%is_owner_admin_of_company(%')
   then 'CRITICAL: a function that changes owner roles does not check owner authority for the company it writes'
 -- And none of them may still resolve the caller's active company for it.
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public'
     and p.proname in ('admin_update_profile','set_workspace_member_role','remove_workspace_member')
     and regexp_replace(p.prosrc,'[[:space:]]+',' ','g')
         ilike '%is_owner_admin_of_active_company%')
   then 'CRITICAL: an owner-role function still asks the active-company helper; a company switch mid-call can escalate'
 -- Taking owner away, and the workspace keeps one. The count query is the thing
 -- to look for: the message alone could survive a rewrite that dropped it.
 when (select regexp_replace(prosrc,'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='admin_update_profile')
      not ilike '%where em.entity_id = v_company_id and em.role = ''owner_admin''%'
   then 'CRITICAL: admin_update_profile has no last-owner guard; a workspace can be left with no owner'
 -- One shared per-company key across all three; the owner-count invariant spans
 -- them, and a per-function key leaves "one demoted while another is removed".
 when (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public'
     and p.proname in ('admin_update_profile','set_workspace_member_role','remove_workspace_member')
     and p.prosrc like '%silo-workspace-membership|%'
     and p.prosrc like '%pg_advisory_xact_lock%') <> 3
   then 'CRITICAL: an owner-role function does not take the shared per-company owner lock'
 when not has_function_privilege('authenticated',
     'public.admin_update_profile(uuid,text,text,text,boolean,text)','execute')
   then 'BROKEN: authenticated cannot execute admin_update_profile; the Backend users panel is dead'
 when has_function_privilege('anon',
     'public.admin_update_profile(uuid,text,text,text,boolean,text)','execute')
   then 'CRITICAL: anon can execute admin_update_profile'
 when has_function_privilege('anon','public.is_owner_admin_of_company(uuid)','execute')
   then 'CRITICAL: anon can execute is_owner_admin_of_company'
 -- ── The finance half of the same hole (added 2026-10-19) ─────────────────
 -- profiles.department in ('finance','exec') passes can_manage_journal_entries()
 -- and profiles.role = 'executive' passes is_exec_or_owner(), each on its own,
 -- with no membership change -- so the owner guards above never see either.
 -- Blake's rule: only an owner or an executive may grant them.
 --
 -- These read prosrc with -- comments STRIPPED, because this function's own
 -- comments discuss is_exec_or_owner() by name and an unstripped ilike fires on
 -- the prose that explains the fix.
 when to_regprocedure('public.is_exec_or_owner_of_company(uuid)') is null
   then 'MISSING: run 20261019180000_admin_update_profile_owner_escalation.sql (finance guards)'
 when (select regexp_replace(prosrc,'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='is_exec_or_owner_of_company')
      not ilike '%em.entity_id = p_entity_id%'
   then 'CRITICAL: is_exec_or_owner_of_company does not scope to its argument'
 when (select regexp_replace(regexp_replace(prosrc,'--[^'||chr(10)||']*','','g'),'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='admin_update_profile')
      not ilike '%is_exec_or_owner_of_company(v_company_id)%'
   then 'CRITICAL: admin_update_profile does not gate finance authority on owner-or-exec for the company it writes'
 when (select regexp_replace(regexp_replace(prosrc,'--[^'||chr(10)||']*','','g'),'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='admin_update_profile')
      ilike '%is_exec_or_owner()%'
   then 'CRITICAL: admin_update_profile asks is_exec_or_owner(), which reads session state; a company switch mid-call can grant finance authority'
 when (select regexp_replace(regexp_replace(prosrc,'--[^'||chr(10)||']*','','g'),'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='admin_update_profile')
      not ilike '%in (''finance'', ''exec'', ''admin'')%'
   then 'CRITICAL: admin_update_profile does not refuse the finance, exec and admin departments'
 when (select regexp_replace(regexp_replace(prosrc,'--[^'||chr(10)||']*','','g'),'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='admin_update_profile')
      not ilike '%<> coalesce(v_current_department, '''')%'
   then 'CRITICAL: admin_update_profile refuses a department that was only re-sent, which breaks every save for somebody already in finance'
 when (select regexp_replace(regexp_replace(prosrc,'--[^'||chr(10)||']*','','g'),'[[:space:]]+',' ','g')
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='admin_update_profile')
      not ilike '%v_role::text = ''executive''%'
   then 'CRITICAL: admin_update_profile does not refuse a self-granted global executive role'
 when has_function_privilege('anon','public.is_exec_or_owner_of_company(uuid)','execute')
   then 'CRITICAL: anon can execute is_exec_or_owner_of_company'
 else 'ok' end as status;

-- ── A THIRD claimed region starts on the next line ───────────────────────
-- Everything from the "Workspace Settings administration" marker below down to
-- the "A SECOND claimed region" note is claimed TWICE: workspace-settings-
-- database.test.mjs slices from that marker to that note, and workspace-admin-
-- scope-database.test.mjs slices from its own marker inside it to the same
-- note and asserts the span holds exactly ONE statement. So a new check added
-- anywhere between here and that note fails one of those two tests with a bare
-- count mismatch that names nothing -- which is how the owner-escalation check
-- below ended up here. Add a new check ABOVE this line, not below it.
-- ── Workspace Settings administration (20260920120000) ────────────────────
-- Four SECURITY DEFINER functions that exist BECAUSE entity_memberships and
-- entities take no client writes. If Supabase's default privileges hand any of
-- them to anon, an unauthenticated caller reaches a definer function that
-- edits membership -- which is the authorization primitive everything else
-- reads. 20260904330000 is the precedent: a drop-and-create silently re-granted
-- anon EXECUTE on the SQL-runner RPC.
select 'Workspace membership administration' as check_name,
 case
 when (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('set_workspace_member_role',
     'remove_workspace_member','set_workspace_company_name','platform_list_companies')) <> 4
   then 'MISSING: the workspace settings migration'
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('set_workspace_member_role',
     'remove_workspace_member','set_workspace_company_name','platform_list_companies')
     and not p.prosecdef)
   then 'CRITICAL: a workspace administration function is not SECURITY DEFINER'
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('set_workspace_member_role',
     'remove_workspace_member','set_workspace_company_name','platform_list_companies')
     and has_function_privilege('anon', p.oid, 'execute'))
   then 'CRITICAL: anon can execute a workspace administration function'
 -- The platform list is the one read that crosses every tenant. is_admin_user()
 -- passes for any membership admin, so it would be no gate at all here.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='platform_list_companies') not like '%is_platform_admin%'
   then 'CRITICAL: platform_list_companies is not gated by is_platform_admin()'
 -- The last-owner invariant is check-then-act across two DIFFERENT rows: the
 -- target membership is locked, the owner count is not. Without the shared
 -- per-company advisory lock, two owners each stepping back both count two
 -- owners and both commit -- measured, ZERO owners left
 -- (scripts/tests/workspace-settings-concurrency.test.mjs). Both functions
 -- must take it, and on the SAME key, or the pair is still open.
 when (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('set_workspace_member_role','remove_workspace_member')
     and p.prosrc like '%silo-workspace-membership|%'
     and p.prosrc like '%pg_advisory_xact_lock%') <> 2
   then 'CRITICAL: the shared per-company owner-count lock is missing; a workspace can be left with no owner'
 -- These functions are the ONLY write path. A client grant restored on
 -- entity_memberships would make them beside the point (20260917220000).
 when has_table_privilege('authenticated', 'public.entity_memberships', 'insert')
   or has_table_privilege('authenticated', 'public.entity_memberships', 'update')
   or has_table_privilege('authenticated', 'public.entity_memberships', 'delete')
   then 'CRITICAL: authenticated can write entity_memberships directly'
 -- Renaming goes through a definer function precisely so a browser never holds
 -- entity_key or meta; an UPDATE policy on entities would hand it both.
 when has_table_privilege('authenticated', 'public.entities', 'update')
   and exists(select 1 from pg_policy where polrelid='public.entities'::regclass and polcmd in ('w','*'))
   then 'CRITICAL: entities is client-writable, so a rename can also rewrite entity_key/meta'
 else 'ok' end as status;

-- The entity admin gate must name the entity it is deciding about. Found live
-- 2026-09-20: is_owner_admin() had no entity_id predicate, so an admin of any
-- tenant read every tenant's row through can_access_entity() and could delete
-- one through entities_delete_admin_only. See 20260920160000.
select 'Entity admin gate is company-scoped' as check_name,
 case
 when not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='is_entity_admin')
   then 'MISSING: is_entity_admin'
 -- A zero-argument "am I an admin" helper cannot be scoped to a row, so its
 -- mere existence is the finding -- the next caller reopens the hole.
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='is_owner_admin' and p.pronargs=0)
   then 'CRITICAL: is_owner_admin() is back; it matches every entity, not the one being acted on'
 when exists(select 1 from pg_policy
   where coalesce(pg_get_expr(polqual,polrelid),'') like '%is_owner_admin()%'
      or coalesce(pg_get_expr(polwithcheck,polrelid),'') like '%is_owner_admin()%')
   then 'CRITICAL: a policy is gated on the unscoped is_owner_admin(); policies are OR-ed, so one reopens it'
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='can_access_entity') like '%is_owner_admin%'
   then 'CRITICAL: can_access_entity still ORs in the unscoped gate'
 -- Per-company roles are owner_admin|admin|member|viewer. A gate still testing
 -- role in ('owner','admin') matches NO owner_admin row and locks every owner
 -- out of their own company -- the same stale vocabulary, failing the other way.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='is_entity_admin') not like '%owner_admin%'
   then 'CRITICAL: is_entity_admin tests a stale role vocabulary and excludes every owner_admin'
 -- Founding and destroying a company are definer-function acts, not table DML.
 when has_table_privilege('authenticated', 'public.entities', 'insert')
   then 'CRITICAL: authenticated can INSERT entities, founding a tenant outside the platform-invite flow'
 when has_table_privilege('authenticated', 'public.entities', 'delete')
   then 'CRITICAL: authenticated can DELETE entities'
 else 'ok' end as status;

-- ── Channel scope: which locations a Marketing report covers ─────────
-- The five wow_* RPCs used to carry a hardcoded `location_tag = 'online'`.
-- That is drift from this repo's own stated rule and it only ever worked
-- because Baseballism named their online location "online" -- for a tenant
-- whose codes are `chicago` and `baseballismdsg_dsg` it matches NOTHING, and
-- a Marketing page reads an empty scope as a quiet week. The literal coming
-- back is the regression this check exists to catch.
select 'Channel scope resolves from locations, not a literal' as check_name,
 case
 when to_regprocedure('public.silo_location_slug(text)') is null
   then 'MISSING: channel resolver migration (20260920170000)'
 when to_regprocedure('public.silo_location_channel(text)') is null
   then 'MISSING: silo_location_channel'
 when to_regprocedure('public.silo_channel_location_tags(text)') is null
   then 'MISSING: silo_channel_location_tags'
 when to_regprocedure('public.wow_channel_status(text)') is null
   then 'MISSING: wow_channel_status -- a page cannot tell "not configured" from "sold nothing"'
 -- Behavioural, not merely present. Same reasoning as the normalize_merchant
 -- checks: the slug is one half of a join whose other half lives in
 -- scripts/lib/shopify-sync-core.mjs, and a silently changed slug stops
 -- locations matching sales rows without erroring anywhere.
 when public.silo_location_slug('Field of Dreams') is distinct from 'field_of_dreams'
   then 'CRITICAL: silo_location_slug no longer matches the sync''s slugify()'
 when public.silo_location_slug('  --Online--  ') is distinct from 'online'
   then 'CRITICAL: silo_location_slug no longer trims separator runs'
 -- Every value the Integrations store-type select can emit must map somewhere.
 -- An unmapped one returns NULL, which silently drops that store out of every
 -- channel total rather than failing.
 when public.silo_location_channel('online')    is distinct from 'online'
   or public.silo_location_channel('retail')    is distinct from 'retail'
   or public.silo_location_channel('outlet')    is distinct from 'retail'
   or public.silo_location_channel('pop_up')    is distinct from 'retail'
   or public.silo_location_channel('wholesale') is distinct from 'wholesale'
   or public.silo_location_channel('warehouse') is distinct from 'other'
   then 'CRITICAL: a store_type the Integrations select offers maps to no channel, so that location counts in none'
 -- Unclassified must stay NULL. Folding it into 'other' would make "nobody has
 -- said" indistinguishable from "somebody said none of these".
 when public.silo_location_channel('something nobody has mapped') is not null
   then 'CRITICAL: an unknown store_type is being classified instead of left unclassified'
 -- The literal itself, anywhere in public. This is the actual regression.
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and pg_get_functiondef(p.oid) ~ 'location_tag\)* = ''online'''
 ) then 'CRITICAL: a public function has reintroduced a hardcoded location_tag = online; it will return no rows for any tenant that did not name their store "online"'
 -- The resolver called BARE in a row filter. Same class as the literal above
 -- and the reason the fix for it has to be hoisted: silo_channel_location_tags
 -- is STABLE, so the planner will not fold it to a constant and re-runs it once
 -- per scanned row. Measured on production 2026-10-12, the inventory predicate
 -- in wow_report: 14,960ms and 276,762 buffer hits bare, 110ms hoisted, for
 -- byte-identical rows -- and `authenticated`'s 8s timeout turned that into
 -- cancelled queries and empty sections on /v2/wow-report.html rather than a
 -- slow page. Ask SILO's rewriteSlowShapes() already repairs this shape in
 -- generated SQL; a stored function has nobody to repair it.
 when exists (
   select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and pg_get_functiondef(p.oid) ~ '(=\s*any|<>\s*all)\s*\(\s*(public\.)?silo_channel_location_tags\('
 ) then 'CRITICAL: a public function calls silo_channel_location_tags() bare in a row filter; hoist it -- any((select public.silo_channel_location_tags(...))::text[]) -- or it re-runs once per scanned row'
 -- And the five that were fixed must still be resolving.
 when (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prokind = 'f'
         and p.proname in ('wow_report','wow_data_through','wow_kpi_compare',
                           'wow_online_shop_domains','wow_paid_media_reality')
         and pg_get_functiondef(p.oid) like '%silo_channel_location_tags%') < 5
   then 'CRITICAL: a wow_* RPC no longer resolves its channel through silo_channel_location_tags'
 -- Same class as chat_run_readonly_query's anon grant: Supabase's default
 -- privileges re-grant EXECUTE on any newly created public function.
 when has_function_privilege('anon', 'public.silo_channel_location_tags(text)', 'execute')
   or has_function_privilege('anon', 'public.wow_channel_status(text)', 'execute')
   then 'CRITICAL: a channel resolver is anon-reachable'
 else 'ok' end as status;

-- A notification must name the tenant it is about, and a reply must reach that
-- tenant. The last rung is the one that matters: before 20260920190000 nine of
-- the ten mail functions set no Reply-To at all, so a reply about an invoice
-- went to whatever the From address was -- i.e. to SILO.
select 'Notification sender resolves per tenant' as check_name,
 case
 when not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='resolve_notification_sender')
   then 'MISSING: resolve_notification_sender'
 when to_regclass('public.company_notification_contacts') is null
   then 'MISSING: company_notification_contacts'
 -- The fallback must never name a SILO domain. A resolver that answers with
 -- support@ or notifications@ turns SILO into the reply desk for every tenant
 -- that has not configured anything yet, which is every tenant on day one.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='resolve_notification_sender')
   ~* '(reply|v_reply)[^;]*(get-silo\.com|silo-baseballism\.com)'
   then 'CRITICAL: the Reply-To fallback can resolve to a SILO address'
 when not exists(select 1 from pg_policy where polrelid='public.company_notification_contacts'::regclass
   and polcmd in ('w','a','*','d'))
   then 'CRITICAL: company_notification_contacts has no write policy'
 -- A DEFINER function that takes a company id and is granted to `authenticated`
 -- is an RLS bypass unless it re-checks the caller. Without this an ordinary
 -- member of one tenant could read another tenant's reply address, and its
 -- owner-admin email out of the fallback.
 -- Test the GUARD's own text, not the table name. The owner-admin fallback
 -- further down reads entity_memberships too, so `like '%entity_memberships%'`
 -- was green with the guard deleted -- a verifier that cannot see the bug it
 -- exists to catch (found by the additional review Blake requested on #745,
 -- reproduced by removing only the guard). Both halves are required, so
 -- renaming one does not silently re-open it. scripts/tests/notification-sender.test.mjs
 -- executes THIS statement against a guarded and an unguarded resolver.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='resolve_notification_sender')
   not like '%Not a member of this company%'
   then 'CRITICAL: resolve_notification_sender does not refuse a caller outside the company'
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='resolve_notification_sender')
   not like '%v_actor is not null%'
   then 'CRITICAL: resolve_notification_sender does not gate its caller check on auth.uid()'
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='resolve_notification_sender'
     and has_function_privilege('anon', p.oid, 'execute'))
   then 'CRITICAL: anon can execute resolve_notification_sender'
 else 'ok' end as status;

-- Legacy shared Slack must remain fully disconnected while the integration is
-- paused. sample-notify is intentionally excluded: email still uses it and its
-- optional Slack delivery is secret-gated.
select 'Legacy Slack delivery is paused' as check_name,
  case when exists (
    select 1
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal
      and (t.tgname like 'trg_slack_%' or p.proname like 'notify_slack_%')
  ) or exists (
    select 1 from cron.job
    where jobname = 'silo-daily-slack-summary'
       or command ilike '%send_daily_slack_summary%'
  ) then 'CRITICAL — a legacy Slack trigger or cron is still active'
  else 'ok' end as status;

-- ── Redo marketing reporting (20260924120000) ───────────────────────────────
-- Campaign + automation counts per message/channel/day, written by
-- scripts/redo-marketing-sync.mjs. What keeps the tables honest: service-role
-- writes only, the newest-run-wins trigger (the nightly and a backfill can
-- overlap), a view that carries the caller's RLS, the job_type the sync
-- records, and the catalog caveat that revenue is ATTRIBUTED.
select
  case
    when (select count(*) from information_schema.tables
          where table_schema = 'public'
            and table_name in ('redo_marketing_messages', 'redo_marketing_daily')) < 2
      then 'MISSING — run 20260924120000_redo_marketing_reporting.sql'
    when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relrowsecurity
            and c.relname in ('redo_marketing_messages', 'redo_marketing_daily')) < 2
      then 'CRITICAL — a redo_marketing_* table has RLS disabled'
    when exists (select 1 from pg_policies
                 where schemaname = 'public'
                   and tablename in ('redo_marketing_messages', 'redo_marketing_daily')
                   and cmd <> 'SELECT')
      then 'CRITICAL — a redo_marketing_* table has a client write policy; writes are the sync''s alone'
    when has_table_privilege('anon', 'public.redo_marketing_daily', 'select')
      then 'CRITICAL — anon can read redo_marketing_daily'
    when (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
          where t.tgname = 'trg_redo_marketing_newest_run_wins' and not t.tgisinternal
            and c.relname in ('redo_marketing_messages', 'redo_marketing_daily')) < 2
      then 'MISSING — a redo_marketing_* table lost its newest-run-wins trigger'
    when (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
          where t.tgname = 'stamp_company_entity_id' and not t.tgisinternal
            and c.relname in ('redo_marketing_messages', 'redo_marketing_daily')) < 2
      then 'MISSING — a redo_marketing_* table has no stamp_company_entity_id trigger; run attach_stamp_company_entity_id_triggers()'
    when not exists (select 1 from pg_class
                     where relname = 'redo_marketing_daily_v'
                       and 'security_invoker=true' = any (coalesce(reloptions, '{}')))
      then 'CRITICAL — redo_marketing_daily_v is missing or not security_invoker'
    when not exists (select 1 from pg_constraint
                     where conname = 'sync_jobs_job_type_check'
                       and pg_get_constraintdef(oid) like '%''redo_marketing''%')
      then 'MISSING — sync_jobs rejects job_type=redo_marketing; the nightly cannot record a run'
    when not exists (select 1 from public.silo_chat_schema_catalog
                     where relname = 'redo_marketing_daily_v'
                       and description like '%REDO EMAIL/SMS MARKETING%'
                       and description like '%NOT incremental%')
      then 'MISSING — redo_marketing_daily_v lost its attributed-revenue caveat'
    else 'ok'
  end as redo_marketing_reporting;

-- ── Business-timezone sweep (20260924130000-130400) ────────────────────────
-- Pacific is the FALLBACK for a company with no settings row, written once, in
-- silo_company_timezone(). Any other public function or view that names it is
-- computing a day boundary in Pacific for every tenant -- the state that made
-- onboarding refuse every other timezone until this sweep. Same shape of guard
-- as the `'online'` channel literal above.
select 'Pacific is written in one place' as check_name,
 case
 when to_regprocedure('public.silo_company_timezone(uuid)') is null
   then 'MISSING: silo_company_timezone -- run 20260924130000_business_timezone_core.sql'
 -- The stamp triggers are what make the per-row timezone trustworthy; the
 -- columns alone are not (20260924130100/130200).
 when to_regclass('public.seo_task_publications') is not null
   and not exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                    where t.tgrelid = to_regclass('public.seo_task_publications') and not t.tgisinternal
                      and t.tgname = 'trg_business_timezone_seo_publication' and t.tgenabled <> 'D'
                      and p.proname = 'seo_publication_stamp_business_timezone'
                      and (t.tgtype & 3) = 3 and (t.tgtype & 20) = 20
                      and p.prosrc like '%new.business_timezone := public.silo_company_timezone(new.company_entity_id)%'
                      and p.prosrc like '%new.business_timezone := old.business_timezone%')
   then 'CRITICAL: seo_task_publications has no enabled business_timezone stamp trigger; a writer can choose the timezone'
 when to_regclass('public.forecast_candidate_ledger') is not null
   and not exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                    where t.tgrelid = to_regclass('public.forecast_candidate_ledger') and not t.tgisinternal
                      and t.tgname = 'trg_forecast_ledger_business_timezone' and t.tgenabled <> 'D'
                      and p.proname = 'forecast_ledger_stamp_business_timezone'
                      and (t.tgtype & 3) = 3 and (t.tgtype & 4) = 4
                      and p.prosrc like '%new.business_timezone := public.silo_company_timezone(new.company_entity_id)%')
   then 'CRITICAL: forecast_candidate_ledger has no enabled business_timezone stamp trigger; a writer can choose the timezone'
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.prokind='f' and p.proname <> 'silo_company_timezone'
     and p.prosrc like '%America/Los_Angeles%')
   then 'CRITICAL: ' || (select string_agg(p.proname, ', ' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.prokind='f' and p.proname <> 'silo_company_timezone'
       and p.prosrc like '%America/Los_Angeles%')
     || ' computes a day boundary in Pacific instead of the company''s timezone (run 20260924130000-130300)'
 when exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relkind in ('v','m')
     and pg_get_viewdef(c.oid) like '%America/Los_Angeles%')
   then 'CRITICAL: ' || (select string_agg(c.relname, ', ' order by c.relname)
     from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind in ('v','m')
       and pg_get_viewdef(c.oid) like '%America/Los_Angeles%')
     || ' anchors to Pacific instead of the company''s timezone'
 when to_regprocedure('public.seo_baseline_conflicts(date,timestamptz)') is not null
   then 'CRITICAL: the Pacific-only two-argument seo_baseline_conflicts is back beside the per-company one'
 when has_function_privilege('anon', 'public.silo_company_timezone(uuid)', 'execute')
   then 'CRITICAL: anon can execute silo_company_timezone (a SECURITY DEFINER read of company_settings)'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='forecast_candidate_ledger' and column_name='business_timezone')
   then 'MISSING: forecast_candidate_ledger.business_timezone -- run 20260924130200_business_timezone_forecast.sql'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='seo_task_publications' and column_name='business_timezone')
   then 'MISSING: seo_task_publications.business_timezone -- run 20260924130100_business_timezone_seo.sql'
 else 'ok' end as status;

-- SILO dashboards (20260925120000): a global board every company reads and
-- no client can change. The widget write policies are the lock that matters,
-- since a global board has no owner and exec/owner passed them before
select 'SILO dashboards are global and read-only' as check_name,
 case
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='dashboards' and column_name='source')
   then 'MISSING: dashboards.source -- run 20260925120000_silo_dashboards.sql'
 when not exists(select 1 from pg_constraint where conrelid='public.dashboards'::regclass
   and conname='dashboards_source_matches_scope' and convalidated)
   then 'CRITICAL: dashboards_source_matches_scope is missing; a board can be global without being SILO''s, or SILO''s while scoped'
 when not exists(select 1 from pg_policies where schemaname='public' and tablename='dashboards'
   and policyname='dashboards_select' and qual like '%source = ''system''%')
   then 'MISSING: dashboards_select does not show SILO dashboards'
 when (select count(*) from pg_policies where schemaname='public' and tablename='dashboard_widgets'
   and policyname in ('dashboard_widgets_insert','dashboard_widgets_update','dashboard_widgets_delete')
   and coalesce(qual,'') || coalesce(with_check,'') like '%d.company_entity_id = active_company_id()%') < 3
   then 'CRITICAL: a dashboard_widgets write policy does not scope the parent board to the active company; an exec/owner can change the SILO board for every tenant'
 when exists(select 1 from public.dashboard_widgets w join public.dashboards d on d.id = w.dashboard_id
   where d.source = 'system' and w.company_entity_id is not null)
   then 'CRITICAL: a SILO dashboard carries a company-scoped widget'
 when exists(select 1 from public.dashboard_widgets w join public.dashboards d on d.id = w.dashboard_id
   join public.silo_chat_saved_reports r on r.id = w.report_id
   where d.source = 'system' and not (r.source = 'system' and r.company_entity_id is null))
   then 'CRITICAL: a SILO dashboard names a company report; one tenant''s report on every tenant''s board'
 when not exists(select 1 from public.dashboards where id = '5110da5b-0000-4000-a000-000000000001' and source = 'system')
   then 'MISSING: the SILO Overview dashboard -- run 20260925120000_silo_dashboards.sql'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='dashboards_v' and column_name='source')
   then 'MISSING: dashboards_v.source; the library cannot tell a SILO board from a company one'
 else 'ok' end as status;

-- Direct-link product workflow preview. RPC-only writes, tenant-scoped reads.
select 'Product workflow brief storage' as check_name,
 case when to_regclass('public.product_workflow_briefs') is null then 'MISSING: product_workflow_briefs'
 when not (select relrowsecurity from pg_class where oid=to_regclass('public.product_workflow_briefs')) then 'CRITICAL: brief RLS disabled'
 when has_table_privilege('authenticated',to_regclass('public.product_workflow_briefs'),'INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('anon',to_regclass('public.product_workflow_briefs'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 then 'CRITICAL: direct brief writes or anonymous reads enabled'
 when not exists(select 1 from pg_policies where schemaname='public' and tablename='product_workflow_briefs'
   and policyname='product_workflow_briefs_read' and qual like '%active_company_id()%') then 'MISSING: company read policy'
 else 'ok' end as status;
with expected(signature) as (values
 ('public.save_product_workflow_brief(uuid,uuid,integer,text,uuid,jsonb,text)'),
 ('public.handoff_product_workflow_brief(uuid,uuid,integer,text,date)'),
 ('public.product_workflow_restock_basis(uuid,uuid,integer)'))
select signature as product_workflow_rpc,
 case when to_regprocedure(signature) is null then 'MISSING: product workflow RPC'
 when has_function_privilege('anon',to_regprocedure(signature),'EXECUTE') then 'CRITICAL: anonymous workflow RPC'
 when not has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE') then 'MISSING: authenticated workflow RPC grant'
 else 'ok' end as status from expected;

-- End product workflow preview checks.

-- Product Studio variant spread checks.
with expected(signature,client) as (values
 ('public.product_workflow_catalog_source(uuid,uuid,jsonb)',true),
 ('public.product_workflow_catalog_search(uuid,text)',true),
 ('public.product_workflow_product_basis(uuid,uuid,jsonb,integer)',true),
 ('public.product_workflow_variant_identity(jsonb)',false),
 ('public.product_workflow_check_spread(jsonb,jsonb)',false),
 ('public.product_workflow_check_restock_spread(uuid,jsonb,jsonb)',false))
select signature as product_studio_spread_rpc,
 case when to_regprocedure(signature) is null then 'MISSING: apply 20260927074820_product_studio_variant_spread.sql'
 when has_function_privilege('anon',to_regprocedure(signature),'EXECUTE') then 'CRITICAL: anonymous spread RPC'
 when has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE') is distinct from client then 'CRITICAL: incorrect spread RPC grant'
 else 'ok' end as status from expected;
select 'Product Studio writer spread guards' as check_name,
 case when not exists(select 1 from pg_proc where oid=to_regprocedure('public.save_product_workflow_brief(uuid,uuid,integer,text,uuid,jsonb,text)')
   and prosrc like '%product_workflow_check_spread%' and prosrc like '%product_workflow_check_restock_spread%')
 or not exists(select 1 from pg_proc where oid=to_regprocedure('public.handoff_product_workflow_brief(uuid,uuid,integer,text,date)')
   and prosrc like '%product_workflow_check_spread%' and prosrc like '%product_workflow_variant_identity%')
 then 'MISSING: product-level save or handoff guard' else 'ok' end as status;
-- End Product Studio variant spread checks.

-- Product Studio Ready for PO checks.
-- 20260930120000: the readiness rules run in the database at mark-ready and
-- again at PO creation, and no browser write can attach a concept to a PO
-- except through those functions. A lost trigger or grant here silently
-- reopens the bypass (a concept PO built from unreviewed AI suggestions).
with expected(signature,client) as (values
 ('public.product_concept_po_readiness_issues(uuid,uuid,jsonb)',false),
 ('public.product_concept_po_header(uuid,uuid)',false),
 ('public.product_concept_purchasing_fingerprint(public.product_concepts)',true),
 ('public.generate_po_from_concept(uuid)',true))
select signature as product_studio_ready_rpc,
 case when to_regprocedure(signature) is null then 'MISSING: apply 20260930120000_product_studio_ready_for_po.sql'
 when has_function_privilege('anon',to_regprocedure(signature),'EXECUTE') then 'CRITICAL: anonymous Ready for PO function'
 when has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE') is distinct from client then 'CRITICAL: incorrect Ready for PO function grant'
 else 'ok' end as status from expected;
select 'Product Studio Ready for PO gate' as check_name,
 case when not exists(select 1 from information_schema.columns where table_schema='public' and table_name='product_workflow_briefs' and column_name='po_ready_concept_fingerprint')
   then 'MISSING: apply 20260930120000_product_studio_ready_for_po.sql'
 when not exists(select 1 from pg_proc where oid=to_regprocedure('public.save_product_workflow_brief(uuid,uuid,integer,text,uuid,jsonb,text)')
   and prosrc like '%product_concept_po_readiness_issues%')
 or not exists(select 1 from pg_proc where oid=to_regprocedure('public.handoff_product_workflow_brief(uuid,uuid,integer,text,date)')
   and prosrc like '%product_concept_po_readiness_issues%' and prosrc like '%po_ready_concept_fingerprint%')
 or not exists(select 1 from pg_proc where oid=to_regprocedure('public.generate_po_from_concept(uuid)')
   and prosrc like '%handoff_product_workflow_brief%')
   then 'CRITICAL: a concept-to-PO writer does not enforce Ready for PO'
 else 'ok' end as status;
select 'Concept PO bypass guards' as check_name,
 case when (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
            where t.tgname='trg_guard_concept_po_writes' and not t.tgisinternal and t.tgenabled <> 'D'
              and c.relname in ('po_lines','po_headers','po_concept_links')) <> 3
   then 'CRITICAL: trg_guard_concept_po_writes is missing or disabled on po_lines/po_headers/po_concept_links'
 when (select prosecdef from pg_proc where oid=to_regprocedure('public.guard_concept_po_writes()'))
   then 'CRITICAL: guard_concept_po_writes must be SECURITY INVOKER (it reads current_user)'
 when to_regclass('public.product_studio_concepts_v') is null then 'MISSING: product_studio_concepts_v'
 when has_table_privilege('anon','public.product_studio_concepts_v','select') then 'CRITICAL: anon can read product_studio_concepts_v'
 else 'ok' end as status;
-- End Product Studio Ready for PO checks.

-- Report archive management (20260930203350)
-- Keep above the onboarding/Plaid fixture markers: these checks need reports.
select 'Report archive management structure' as check_name,
  case
    when not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'silo_chat_saved_reports'
                       and column_name = 'archived_at' and data_type = 'timestamp with time zone')
      then 'MISSING — report archived_at; run 20260930203350_saved_report_archive.sql'
    when not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'silo_chat_saved_reports_v'
                       and column_name = 'archived_at')
      then 'MISSING — report view archived_at; archived reports cannot be restored in the library'
    when not coalesce((select 'security_invoker=true' = any(c.reloptions)
                         from pg_class c join pg_namespace n on n.oid = c.relnamespace
                        where n.nspname = 'public' and c.relname = 'silo_chat_saved_reports_v'), false)
      then 'CRITICAL — saved report view lost invoker RLS'
    when pg_get_viewdef('public.silo_chat_saved_reports_v'::regclass) ~* 'WHERE.*archived_at'
      then 'BROKEN — saved report view hides archived rows; filtering belongs to library/pickers'
    when not exists (select 1 from pg_trigger t
                     where t.tgrelid = 'public.silo_chat_saved_reports'::regclass
                       and t.tgname = 'guard_saved_report_archive' and t.tgenabled <> 'D'
                       and t.tgfoid = to_regprocedure('public.guard_saved_report_archive()')
                       and t.tgtype = 23)
      then 'CRITICAL — report archive/ownership trigger missing or misbound; direct PATCH bypass'
    else 'ok'
  end as status;

select 'Report archive management permissions' as check_name,
  case
    when to_regprocedure('public.set_saved_report_archived(uuid,boolean)') is null
      or to_regprocedure('public.saved_report_archive_usage(uuid)') is null
      then 'MISSING — creator-only report archive RPCs; run 20260930203350_saved_report_archive.sql'
    when exists (select 1 from pg_proc p
                  where p.oid in (to_regprocedure('public.set_saved_report_archived(uuid,boolean)'),
                                  to_regprocedure('public.saved_report_archive_usage(uuid)'),
                                  to_regprocedure('public.guard_saved_report_archive()'))
                    and p.prosecdef)
      then 'CRITICAL — report archive functions must be SECURITY INVOKER'
    when exists (select 1 from pg_proc p
                  where p.oid in (to_regprocedure('public.set_saved_report_archived(uuid,boolean)'),
                                  to_regprocedure('public.saved_report_archive_usage(uuid)'))
                    and (has_function_privilege('anon', p.oid, 'execute')
                         or not has_function_privilege('authenticated', p.oid, 'execute')))
      then 'CRITICAL — report archive RPC grants must allow authenticated and deny anon/PUBLIC'
    when has_table_privilege('anon', 'public.silo_chat_saved_reports_v', 'select')
      then 'CRITICAL — anon can read the saved report view'
    else 'ok'
  end as status;
-- End report archive management


-- Early-access contact intake: platform-only queue, service-only writer/quotas.
-- Begin onboarding interest checks.
with objects as (
  select to_regclass('public.onboarding_interest_queue') as queue,
    to_regclass('public.onboarding_interest_rate_buckets') as buckets,
    to_regprocedure('public.submit_onboarding_interest(text,text,text,text)') as writer
)
select 'Early-access intake structure' as check_name,
 case when queue is null or buckets is null or writer is null then 'MISSING: onboarding_interest_queue migration'
 when exists(select 1 from pg_class where oid in (queue,buckets) and not relrowsecurity)
   then 'CRITICAL: intake RLS disabled'
 when (select count(*) from pg_constraint where conrelid=queue and conname in
   ('onboarding_interest_name_valid','onboarding_interest_company_valid','onboarding_interest_email_valid',
    'onboarding_interest_source_valid','onboarding_interest_status_valid')) <> 5
   then 'CRITICAL: intake validation constraints missing'
 when not exists(select 1 from pg_constraint c where c.conrelid=queue and c.contype='u'
   and c.conkey=array[(select attnum from pg_attribute where attrelid=queue and attname='email')])
   then 'CRITICAL: intake email uniqueness missing'
 when (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='submit_onboarding_interest')<>1
   then 'CRITICAL: unexpected intake writer overload'
 when not exists(select 1 from pg_constraint where conrelid=buckets and conname='onboarding_interest_bucket_key_valid'
   and pg_get_constraintdef(oid) = 'CHECK (((bucket_key = ANY (ARRAY[''global:minute''::text, ''global:day''::text])) OR (bucket_key ~ ''^email:[0-9a-f]{64}$''::text)))')
   then 'CRITICAL: intake quota key bound missing or changed'
 when exists(select 1 from pg_proc where oid=writer and prosrc ~* '\m(drop|delete|truncate)\M')
   then 'CRITICAL: intake writer contains a removal operation'
 when (select prosecdef from pg_proc where oid=writer)
   then 'CRITICAL: intake writer must remain SECURITY INVOKER'
 when not exists(select 1 from pg_proc where oid=writer and prosrc like '%pg_advisory_xact_lock%'
   and prosrc like '%on conflict (bucket_key) do update%' and prosrc like '%on conflict (email) do nothing%'
   and prosrc like '%(''email:'' || p_email_key, 3)%')
   then 'CRITICAL: intake atomic/bounded/per-address/preserve-on-duplicate contract changed'
 else 'ok' end as status from objects;

with objects as (
  select to_regclass('public.onboarding_interest_queue') as queue,
    to_regclass('public.onboarding_interest_rate_buckets') as buckets,
    to_regprocedure('public.submit_onboarding_interest(text,text,text,text)') as writer
)
select 'Early-access intake permissions' as check_name,
 case when queue is null or buckets is null or writer is null then 'MISSING: onboarding_interest_queue migration'
 when has_table_privilege('anon',queue,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   or has_any_column_privilege('anon',queue,'SELECT,INSERT,UPDATE,REFERENCES')
   then 'CRITICAL: anonymous intake queue access'
 when has_table_privilege('authenticated',queue,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   or has_any_column_privilege('authenticated',queue,'INSERT,REFERENCES')
   or exists(select 1 from pg_attribute where attrelid=queue and attnum>0 and not attisdropped and attname<>'status'
      and has_column_privilege('authenticated',queue,attnum,'UPDATE'))
   then 'CRITICAL: intake client writes exceed status-only updates'
 when not has_table_privilege('authenticated',queue,'SELECT')
   or not has_column_privilege('authenticated',queue,'status','UPDATE')
   then 'MISSING: platform queue read/status privileges'
 when exists(select 1 from unnest(array['anon','authenticated']) as roles(role)
    where has_table_privilege(role,buckets,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(role,buckets,'SELECT,INSERT,UPDATE,REFERENCES')
       or has_function_privilege(role,writer,'EXECUTE'))
   then 'CRITICAL: intake quota or writer exposed to clients'
 when has_table_privilege('service_role',queue,'DELETE,TRUNCATE')
   or has_table_privilege('service_role',buckets,'DELETE,TRUNCATE')
   then 'CRITICAL: service intake grants permit removal'
 when not has_function_privilege('service_role',writer,'EXECUTE')
   or not has_table_privilege('service_role',queue,'SELECT')
   or not has_table_privilege('service_role',queue,'INSERT')
   then 'MISSING: service intake persistence privileges'
 when (select count(*) from pg_policy where polrelid=queue)<>2
   or exists(select 1 from pg_policy where polrelid=buckets)
   then 'CRITICAL: unexpected intake policy set'
 when not exists(select 1 from pg_policy where polrelid=queue and polcmd='r'
   and polroles=array[(select oid from pg_roles where rolname='authenticated')]
   and regexp_replace(pg_get_expr(polqual,polrelid),'[[:space:]()]','','g')='SELECTis_platform_adminASis_platform_admin')
   or not exists(select 1 from pg_policy where polrelid=queue and polcmd='w'
     and polroles=array[(select oid from pg_roles where rolname='authenticated')]
     and regexp_replace(pg_get_expr(polqual,polrelid),'[[:space:]()]','','g')='SELECTis_platform_adminASis_platform_admin'
     and regexp_replace(pg_get_expr(polwithcheck,polrelid),'[[:space:]()]','','g')='SELECTis_platform_adminASis_platform_admin')
   then 'CRITICAL: intake policies are not exclusively platform-admin scoped'
 else 'ok' end as status from objects;
-- End onboarding interest checks.

-- Early-access auto-invite (20261019000000): service-only, never client-callable.
with objects as (
  select to_regprocedure('public.claim_auto_invite(text,integer)') as claimer,
    to_regprocedure('public.finish_auto_invite(uuid,boolean)') as finisher
)
select 'Early-access auto-invite functions' as check_name,
 case when claimer is null or finisher is null
   or not exists(select 1 from pg_attribute where attrelid='public.onboarding_interest_queue'::regclass
     and attname='auto_invited_at' and not attisdropped)
   then 'MISSING: run 20261019000000_onboarding_interest_auto_invite.sql'
 when exists(select 1 from unnest(array['anon','authenticated']) as roles(role)
    where has_function_privilege(role,claimer,'EXECUTE') or has_function_privilege(role,finisher,'EXECUTE'))
   then 'CRITICAL: auto-invite functions callable by clients'
 when not has_function_privilege('service_role',claimer,'EXECUTE')
   or not has_function_privilege('service_role',finisher,'EXECUTE')
   then 'MISSING: service auto-invite privileges'
 when not exists(select 1 from pg_proc where oid=claimer and prosrc like '%pg_advisory_xact_lock%'
   and prosrc like '%p_daily_cap%' and prosrc like '%status = ''pending'' and expires_at > now()%')
   then 'CRITICAL: auto-invite cap/lock/no-supersede contract changed'
 else 'ok' end as status from objects;

-- ── Workspace admin RPCs are member-scoped (20261009120000) ───────────────
-- The Backend hub's Users panel used to list, and let any company's admin
-- claim, every account that belonged to no company -- in every tenant. People
-- with no company are a platform concern, listed only to platform admins.
select 'Backend admin RPCs see only the active company' as check_name,
 case
 when to_regprocedure('public.platform_list_accounts()') is null
   then 'MISSING: run 20261009120000_workspace_admin_member_scope.sql'
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('admin_list_profiles','admin_counts')
     and regexp_replace(p.prosrc,'[[:space:]]+',' ','g')
         ilike '%or not exists (select 1 from public.entity_memberships em where em.user_id = p.id)%')
   then 'CRITICAL: the backend user list still shows accounts that belong to no company'
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='admin_update_profile'
     and regexp_replace(p.prosrc,'[[:space:]]+',' ','g')
         ilike '%if exists (select 1 from public.entity_memberships em where em.user_id = p_user_id)%')
   then 'CRITICAL: admin_update_profile can pull an account with no company into the caller''s'
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='platform_list_accounts') not like '%is_platform_admin()%'
   then 'CRITICAL: platform_list_accounts is not gated by is_platform_admin()'
 when has_function_privilege('anon','public.platform_list_accounts()','execute')
   then 'CRITICAL: anon can execute platform_list_accounts'
 else 'ok' end as status;

-- ── A SECOND claimed region, and it is not obvious ────────────────────────
-- scripts/tests/company-onboarding-database.test.mjs EXECUTES the checks
-- between the onboarding marker below and the "Plaid ingestion" marker further
-- down, and asserts there are exactly FOUR of them. So that span belongs to
-- onboarding: a check appended anywhere inside it fails that test with a bare
-- count mismatch (`7 !== 4`) that names nothing. This is the same trap the note
-- at the END of this file describes for the Plaid marker, in the other
-- direction -- the tail is claimed by the Plaid fixture, this middle is claimed
-- by the onboarding fixture, and a new check must go ABOVE this line. The
-- Stripe checks below were written between the two markers and moved here.

-- ── Stripe: billing (SILO's revenue) and Connect (the client's) ────────────
-- Three properties, each of which has a way of quietly going missing.
select 'Stripe mirror tables exist and are locked down' as check_name,
 case
 when to_regclass('public.stripe_invoices') is null
   then 'MISSING: run 20260919120000_stripe_billing_and_connect.sql'
 when exists(select 1 from (values ('billing_subscriptions'),('billing_invoices'),
     ('stripe_connect_accounts'),('stripe_invoice_customers'),('stripe_invoices'),
     ('stripe_invoice_lines'),('stripe_webhook_events'),('stripe_connect_setup_claims')) as t(name)
   where not (select relrowsecurity from pg_class where oid = to_regclass('public.'||t.name)))
   then 'CRITICAL: a Stripe table has RLS disabled'
 -- The mirror is read-only to clients BY CONSTRUCTION. A write policy here
 -- means SILO can show an invoice Stripe never issued.
 when exists(select 1 from pg_policies
   where schemaname='public'
     and tablename in ('billing_subscriptions','billing_invoices','stripe_connect_accounts',
                       'stripe_invoice_customers','stripe_invoices','stripe_invoice_lines',
                       'stripe_invoice_requests','billing_plans')
     and cmd <> 'SELECT')
   then 'CRITICAL: a client-writable policy exists on a Stripe mirror table'
 when exists(select 1 from information_schema.role_table_grants
   where table_schema='public'
     and (table_name like 'stripe\_%' or table_name like 'billing\_%')
     and grantee in ('anon','authenticated')
     and privilege_type in ('INSERT','UPDATE','DELETE'))
   then 'CRITICAL: anon or authenticated holds a write grant on a Stripe table'
 else 'ok' end as status;

-- Supabase re-grants EXECUTE to anon on every newly created public function,
-- and every one of these is SECURITY DEFINER. 20260904330000 is the precedent:
-- anon could call chat_run_readonly_query for exactly this reason.
select 'Stripe sync functions are service-role only' as check_name,
 case
 when to_regclass('public.stripe_invoices') is null then 'MISSING: Stripe migration'
 when exists(
   select 1 from unnest(array[
     'stripe_sync_invoice(uuid,text,jsonb,timestamptz)',
     'stripe_sync_subscription(uuid,jsonb,timestamptz)',
     'stripe_sync_connect_account(uuid,jsonb,timestamptz)',
     'stripe_sync_invoice_customer(uuid,text,jsonb,timestamptz)',
     'stripe_record_webhook_event(text,text,text,text,uuid,timestamptz)',
     'stripe_begin_checkout(uuid,text)',
     'stripe_begin_invoice_request(uuid,uuid,text,text,uuid,text)',
     'stripe_complete_invoice_request(uuid,text,text,text)',
     'stripe_claim_connect_setup(uuid,uuid)',
     'stripe_note_connect_setup_account(uuid,text)',
     'stripe_release_connect_setup(uuid)']) as f(sig)
   where has_function_privilege('anon', 'public.'||f.sig, 'execute')
      or has_function_privilege('authenticated', 'public.'||f.sig, 'execute'))
   then 'CRITICAL: a Stripe sync function is callable by anon or authenticated'
 else 'ok' end as status;

-- Two shapes Stripe sends that a strict reader turns into an outage.
--
-- A line whose price is metered, tiered, or added in the Stripe dashboard has
-- no inline `price.unit_amount`; the fallback field is a DECIMAL STRING, and
-- reading it strictly RAISED inside the line loop -- aborting the whole
-- invoice sync, so the webhook answered 500 and Stripe retried a legitimate
-- invoice for three days with no mirror row ever appearing. Asserted by
-- BEHAVIOUR on the exact three inputs (like normalize_merchant's check), not
-- by the function's existence, since existence never was the failure.
--
-- And `ambiguous`: the invoice-request ledger state for "Stripe may have
-- committed and we never heard". Without it, a lost answer is recorded as a
-- plain failure, the browser mints a fresh idempotency key and a real customer
-- receives a second invoice.
select 'Stripe sync accepts what Stripe actually sends' as check_name,
 case
 when to_regclass('public.stripe_invoices') is null then 'MISSING: Stripe migration'
 when to_regproc('public.stripe_decimal_cents') is null
   then 'CRITICAL: the decimal-string unit price reader is missing -- metered lines abort the sync'
 when public.stripe_decimal_cents('{"u":"20"}'::jsonb,'u') is distinct from 20::bigint
   then 'CRITICAL: a decimal STRING unit price must mirror, not raise'
 when public.stripe_decimal_cents('{"u":"150.5"}'::jsonb,'u') is not null
   then 'CRITICAL: a fractional minor unit must be null (unknown), never a rounded guess'
 when public.stripe_decimal_cents('{"u":1999}'::jsonb,'u') is distinct from 1999::bigint
   then 'CRITICAL: a plain number unit price must still be read'
 when not exists(select 1 from pg_constraint c
   where c.conrelid='public.stripe_invoice_requests'::regclass and c.contype='c'
     and pg_get_constraintdef(c.oid) like '%ambiguous%')
   then 'CRITICAL: the ledger cannot record a lost answer -- a retry would bill the customer twice'
 -- One in-flight subscription Checkout per company. Without this, the billing
 -- function's preflight is check-then-act: two requests both read "no live
 -- subscription", both create a session, and a tenant who completes both is
 -- charged twice against a mirror that can only show one subscription.
 when to_regclass('public.billing_checkout_claims') is null
   then 'CRITICAL: checkout creation is unserialized -- two requests can open two subscriptions'
 when (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('stripe_claim_checkout','stripe_note_checkout_session',
                            'stripe_release_checkout','stripe_rotate_checkout_attempt')) < 4
   then 'CRITICAL: the checkout claim is missing one of its four functions'
 -- A resume that does not check WHAT the session was for hands back the old
 -- plan's URL when somebody switches plans, and charges for a plan nobody
 -- picked. The column is the only place that fact is kept.
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='billing_checkout_claims'
     and column_name='plan_fingerprint')
   then 'CRITICAL: a checkout claim cannot tell which plan its session was for'
 when has_table_privilege('authenticated','public.billing_checkout_claims','select')
   then 'CRITICAL: a client can read the checkout claim table -- service role only'
 else 'ok' end as status;

-- An invoice that names one company and another company's Stripe account is
-- the single cross-tenant mistake an edge-function bug could make silently.
-- The composite FK is what makes it unrepresentable, and the staleness trigger
-- is what stops a late webhook retry reverting a paid invoice to open.
select 'Stripe tenant pairing and ordering guards' as check_name,
 case
 when to_regclass('public.stripe_invoices') is null then 'MISSING: Stripe migration'
 when not exists(select 1 from pg_constraint
   where conname='stripe_invoices_account_fk' and contype='f')
   then 'CRITICAL: an invoice can name another company''s Stripe account'
 when not exists(select 1 from pg_constraint
   where conname='stripe_invoice_customers_account_fk' and contype='f')
   then 'CRITICAL: a customer can name another company''s Stripe account'
 when (select count(*) from pg_trigger t
        where t.tgname='stripe_drop_stale_sync' and not t.tgisinternal) < 5
   then 'CRITICAL: the out-of-order webhook guard is missing from a Stripe table'
 when exists(select 1 from public.stripe_invoices i
   where not exists (select 1 from public.stripe_connect_accounts a
     where a.company_entity_id = i.company_entity_id
       and a.stripe_account_id = i.stripe_account_id))
   then 'CRITICAL: an invoice row is not paired with its company''s connected account'
 else 'ok' end as status;

-- ── Company onboarding (20260918120000) ─────────────────────────────────────
-- The gate is the trigger, not the login form: signUp is a public endpoint and
-- the anon key is published, so an org_name in the signup metadata is
-- caller-controlled input. If handle_new_user ever regains that branch,
-- founding a tenant is self-service again and nothing else here would notice.
select 'Company creation is invite-gated' as check_name,
 case
 when not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='redeem_platform_invite')
   then 'MISSING: redeem_platform_invite'
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='handle_new_user') like '%org_name%insert into public.entities%'
   then 'CRITICAL: handle_new_user founds a company from signup metadata again'
 when exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='create_entity_with_owner')
   then 'CRITICAL: create_entity_with_owner is back -- a second, broken company-creation path'
 when exists(select 1 from information_schema.role_table_grants
   where table_schema='public' and table_name='platform_invites'
     and grantee in ('anon','authenticated'))
   then 'CRITICAL: platform_invites is directly reachable from the browser'
 else 'ok' end as status;

-- Founding spends this project's quota, so it is a PLATFORM act. If the gate
-- ever widens to is_admin(), 28 of 29 Baseballism profiles could mint one --
-- the same membership-'admin' blast radius that made the comp-request gate
-- diverge from the AP gate.
select 'Platform invite gate is narrow' as check_name,
 case
 when not exists(select 1 from pg_class where relname='platform_admins')
   then 'MISSING: platform_admins'
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='create_platform_invite') not like '%is_platform_admin()%'
   then 'CRITICAL: create_platform_invite no longer checks is_platform_admin()'
 when (select count(*) from public.platform_admins) = 0
   then 'STALE: nobody can create a company -- platform_admins is empty'
 when exists(select 1 from information_schema.role_table_grants
   where table_schema='public' and table_name='platform_admins'
     and grantee in ('anon','authenticated') and privilege_type in ('INSERT','UPDATE','DELETE'))
   then 'CRITICAL: platform_admins is client-writable -- the gate can grant itself'
 else 'ok' end as status;

-- A stored timezone that the code does not honour reads as configured. The
-- allowlist is the one place that says which ones are real; a company settings
-- row pointing outside it means the refusal was bypassed.
select 'Business timezone is honoured, not just stored' as check_name,
 case
 when not exists(select 1 from pg_class where relname='supported_business_timezones')
   then 'MISSING: supported_business_timezones'
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='silo_business_today') like '%America/Los_Angeles%'
   then 'CRITICAL: silo_business_today hardcodes Pacific again instead of reading the company'
 when exists(select 1 from public.company_settings cs
   where not exists(select 1 from public.supported_business_timezones t
                     where t.tz_name=cs.business_timezone and t.is_supported))
   then 'CRITICAL: a company is set to a timezone SILO does not honour end to end'
 else 'ok' end as status;

-- One company, one currency. accounting_settings.base_currency is MEASURED
-- from QuickBooks' trial balance; company_settings.default_currency is
-- DECLARED at onboarding. Two tables holding one fact is fine only while
-- something refuses to let them disagree.
select 'Declared and booked currency cannot diverge' as check_name,
 case
 when not exists(select 1 from pg_trigger
   where tgname='trg_accounting_currency_matches_declared' and not tgisinternal)
   then 'MISSING: the accounting_settings currency reconciliation trigger'
 when exists(select 1 from public.accounting_settings a
   join public.company_settings c on c.company_entity_id=a.company_entity_id
   where upper(a.base_currency) <> upper(c.default_currency))
   then 'CRITICAL: a company reports in one currency and books in another'
 else 'ok' end as status;

-- On Deck direct-link preview: no client DML or paid preparation RPCs.
select 'On Deck tables and RLS' as check_name,
 case when count(*)=4 and bool_and(c.relrowsecurity) then 'ok' else 'FAIL' end status
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname in ('on_deck_settings','on_deck_proposals','on_deck_attempts','on_deck_events');
select 'On Deck client writes revoked' as check_name,
 case when not exists(select 1 from unnest(array['on_deck_settings','on_deck_proposals','on_deck_attempts','on_deck_events']) t
 cross join unnest(array['anon','authenticated']) r
 where has_table_privilege(r,'public.'||t,'INSERT,UPDATE,DELETE')) then 'ok' else 'FAIL' end status;
select 'On Deck paid preparation is service-only' as check_name,
 case when count(*)=8 and bool_and(not has_function_privilege('anon',p.oid,'EXECUTE')
 and not has_function_privilege('authenticated',p.oid,'EXECUTE') and has_function_privilege('service_role',p.oid,'EXECUTE')) then 'ok' else 'FAIL' end status
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
 and p.proname in ('on_deck_stage','on_deck_source_version','on_deck_reserve','on_deck_finish','on_deck_product_facts','on_deck_seo_facts','on_deck_ad_facts','on_deck_launch_facts');
select 'On Deck decisions require authentication' as check_name,
 case when count(*)=5 and bool_and(not has_function_privilege('anon',p.oid,'EXECUTE') and has_function_privilege('authenticated',p.oid,'EXECUTE')) then 'ok' else 'FAIL' end status
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
 and p.proname in ('on_deck_can_review','on_deck_stats','on_deck_configure','on_deck_request_preparation','on_deck_decide');
select 'On Deck inventory lookup index' as check_name,
 case when exists (
  select 1 from pg_index i join pg_class c on c.oid=i.indexrelid
  join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname='inventory_on_hand_current_mv_company_sku_idx'
    and i.indrelid='public.inventory_on_hand_current_mv'::regclass
    and i.indisvalid and i.indisready
    and pg_get_indexdef(i.indexrelid,1,true)='company_entity_id'
    and pg_get_indexdef(i.indexrelid,2,true)='variant_sku'
    and i.indpred is null
 ) then 'ok' else 'MISSING' end as status;
-- End On Deck preview checks.

-- On Deck coding review (20261004120000): finance-only, authenticated, no anon.
select 'On Deck coding review functions' as check_name,
 case when count(*)=5 and bool_and(not has_function_privilege('anon',p.oid,'EXECUTE') and has_function_privilege('authenticated',p.oid,'EXECUTE'))
   then 'ok' when count(*)<5 then 'MISSING' else 'CRITICAL: an On Deck coding function is executable by anon' end status
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
 and p.proname in ('on_deck_coding_access','on_deck_coding_items','card_import_batch_preview','approve_reviewed_card_import_batch','on_deck_ready_count');
-- The preview must run the real approval and roll it back -- one definition of
-- the entry. A preview that rebuilt the lines itself would drift from approval.
select 'On Deck preview runs approve_card_import_batch and rolls back' as check_name,
 case when not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='card_import_batch_preview') then 'MISSING'
  when (select bool_and(pg_get_functiondef(p.oid) like '%perform public.approve_card_import_batch(p_batch_id)%'
                    and pg_get_functiondef(p.oid) like '%on_deck_preview_rollback%')
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='card_import_batch_preview') then 'ok'
  else 'CRITICAL: card_import_batch_preview no longer previews through the real approval' end status;
-- End On Deck coding review checks.

-- SILO daily ledger (20261005120000): append-only, balanced, finance-read only.
select 'SILO ledger tables, RLS and no client writes' as check_name,
 case when (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
            where n.nspname='public' and c.relname in ('ledger_entries','ledger_lines','accounting_period_locks') and c.relrowsecurity) < 3 then 'MISSING'
  when exists(select 1 from unnest(array['ledger_entries','ledger_lines','accounting_period_locks']) t cross join unnest(array['anon','authenticated']) r
              where has_table_privilege(r,'public.'||t,'INSERT,UPDATE,DELETE')) then 'CRITICAL: a client can write the SILO ledger'
  else 'ok' end as status;
select 'SILO ledger is append-only and recorded by trigger' as check_name,
 case when (select count(*) from pg_trigger where not tgisinternal and tgname in
            ('ledger_entries_immutable','ledger_lines_immutable','ledger_lines_balance','silo_ledger_card_transaction','silo_ledger_card_transaction_delete','silo_ledger_split','silo_ledger_source',
             'silo_ledger_batch','silo_ledger_opening_accepted','silo_ledger_start_moved')) < 10
    or to_regprocedure('public.silo_ledger_blocker(uuid)') is null
  then 'MISSING'
  when has_function_privilege('authenticated','public.silo_ledger_blocker(uuid)','execute')
    or has_function_privilege('anon','public.silo_ledger_batch_status()','execute')
  then 'CRITICAL: a ledger internal is client-callable'
  else 'ok' end as status;
select 'SILO ledger entries balance' as check_name,
 case when to_regclass('public.ledger_lines') is null then 'MISSING'
  when (xpath('/row/n/text()', query_to_xml(
         'select count(*) as n from (select entry_id from public.ledger_lines group by entry_id having sum(case when posting_type=''Debit'' then amount else -amount end) <> 0) x', false, true, '')))[1]::text <> '0'
  then 'CRITICAL: a SILO ledger entry does not balance'
  else 'ok' end as status;
-- End SILO ledger checks.

-- On Deck resolves the company-local date ONCE, in the declare, and folds it into
-- the fingerprint -- it is never recomputed per source read. This check used to
-- also require the literal `day_date>=company_today-90`, the 90-day cutoff on the
-- sales_by_day scan; 20261016170000_on_deck_source_version_cheap.sql removed that
-- scan on purpose, so that half had been asserting the absence of the very fix
-- below it ('On Deck freshness cost'), and it is what the check was reporting
-- MISSING from 2026-10-16 onward. The remaining two halves are the whole of what
-- "cached outside the scan" means now.
select 'On Deck source date cache' as check_name, case when
 position('company_today date:=' in pg_get_functiondef('public.on_deck_source_version(uuid,text)'::regprocedure))>0
 and position('company_today::text' in pg_get_functiondef('public.on_deck_source_version(uuid,text)'::regprocedure))>0
 then 'ok' else 'MISSING' end as status;

-- On Deck review helpers are internal, not client mutation paths.
select 'On Deck review to action' as check_name, case when
 to_regprocedure('public.on_deck_review_content(jsonb,jsonb)') is null
 or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='on_deck_proposals' and column_name='preparation_state')
 then 'MISSING — run 20261014120000_on_deck_review_action.sql'
 when has_function_privilege('anon','public.on_deck_decide(uuid,integer,text,text,jsonb,integer)','execute')
 or has_function_privilege('anon','public.on_deck_context(uuid,integer,text,uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','public.on_deck_review_content(jsonb,jsonb)','execute')
 or has_function_privilege('authenticated','public.on_deck_preparation_state(public.on_deck_proposals)','execute')
 then 'CRITICAL: On Deck review grants widened'
 when position('on_deck_draft_blockers' in pg_get_functiondef('public.on_deck_decide(uuid,integer,text,text,jsonb,integer)'::regprocedure))=0
 or position('on_deck_draft_blockers' in pg_get_functiondef('public.on_deck_finish(uuid,jsonb,integer,integer,text)'::regprocedure))=0
 then 'BROKEN: completeness is not enforced'
 else 'ok' end as status;

-- On Deck evidence drift (20261015013000): a routine sync warns, it does not disable a draft.
-- The three review gates must block on an absent evidence basis and on expiry, NOT on a
-- fingerprint mismatch, and approval must record whether the evidence had drifted.
select 'On Deck evidence drift' as check_name, case when
 (select count(*) from regexp_matches(pg_get_functiondef('public.on_deck_decide(uuid,integer,text,text,jsonb,integer)'::regprocedure),E'coalesce\\(r\\.source_version,''''\\)=''''','g'))<2
 or position('coalesce(r.source_version,'''')=''''' in pg_get_functiondef('public.on_deck_context(uuid,integer,text,uuid,uuid,text)'::regprocedure))=0
 then 'MISSING — run 20261015013000_on_deck_evidence_drift_warns.sql'
 when position('evidence_drifted' in pg_get_functiondef('public.on_deck_decide(uuid,integer,text,text,jsonb,integer)'::regprocedure))=0
 then 'BROKEN: approval no longer records evidence drift'
 when (select count(*) from regexp_matches(pg_get_functiondef('public.on_deck_decide(uuid,integer,text,text,jsonb,integer)'::regprocedure),E'valid_until<=now\\(\\)','g'))<2
 or position('valid_until<=now()' in pg_get_functiondef('public.on_deck_context(uuid,integer,text,uuid,uuid,text)'::regprocedure))=0
 then 'CRITICAL: the 48-hour expiry gate is gone'
 when has_function_privilege('anon','public.on_deck_decide(uuid,integer,text,text,jsonb,integer)','execute')
 or has_function_privilege('anon','public.on_deck_context(uuid,integer,text,uuid,uuid,text)','execute')
 then 'CRITICAL: On Deck review grants widened'
 else 'ok' end as status;

-- On Deck freshness cost (20261016170000): the fingerprint must not scan the two
-- multi-million-row fact tables, and the review payload must resolve it once per
-- workflow. on_deck_review_state measured 4.4-8.6s against the 8s authenticated
-- timeout before this; a regression here takes On Deck down again.
select 'On Deck freshness cost' as check_name, case when
 position('search_console_daily' in pg_get_functiondef('public.on_deck_source_version(uuid,text)'::regprocedure))=0
 then 'MISSING - run 20261016170000_on_deck_source_version_cheap.sql'
 when position('search_console_page_daily' in pg_get_functiondef('public.on_deck_source_version(uuid,text)'::regprocedure))>0
 or position('sales_by_day' in pg_get_functiondef('public.on_deck_source_version(uuid,text)'::regprocedure))>0
 then 'BROKEN: the fingerprint is scanning a multi-million-row fact table again'
 when position('vers->>p.kind' in pg_get_functiondef('public.on_deck_review_state()'::regprocedure))=0
 then 'BROKEN: the fingerprint is resolved once per draft again'
 when not exists(select 1 from pg_indexes where schemaname='public' and tablename='sync_jobs' and indexname='sync_jobs_company_type_status_finished')
 then 'BROKEN: the sync_jobs lookup index is gone'
 when has_function_privilege('authenticated','public.on_deck_source_version(uuid,text)','execute')
 or has_function_privilege('anon','public.on_deck_source_version(uuid,text)','execute')
 then 'CRITICAL: on_deck_source_version is callable from the browser'
 else 'ok' end as status;

-- On Deck action loop (read-only).
select 'On Deck action loop' as check_name, case when
 exists(select 1 from information_schema.columns where table_schema='public' and table_name='on_deck_proposals' and column_name='context_work')
 and to_regprocedure('public.on_deck_context(uuid,integer,text,uuid,uuid,text)') is not null
 and to_regprocedure('public.on_deck_review_state()') is not null
 then 'ok' else 'MISSING' end as status;

-- Posted-period reclass (20261013180000, 20261014020000): the record is client-read-only, the
-- staging RPC is not anon-callable, and the adjustment/reopen guards are attached.
select 'Posted transaction reclass' as check_name,
 case when to_regclass('public.card_transaction_reclasses') is null
        or to_regprocedure('public.stage_card_transaction_reclass(uuid,text,text,text,text,date,text)') is null
   then 'MISSING — run 20261013180000_card_transaction_reclass.sql'
  when not exists (select 1 from pg_class where oid = to_regclass('public.card_transaction_reclasses') and relrowsecurity)
   then 'CRITICAL: card_transaction_reclasses has RLS off'
  when exists (select 1 from unnest(array['anon','authenticated']) r
               where has_table_privilege(r, 'public.card_transaction_reclasses', 'INSERT,UPDATE,DELETE'))
   then 'CRITICAL: a client can write a reclass record directly'
  when has_function_privilege('anon', 'public.stage_card_transaction_reclass(uuid,text,text,text,text,date,text)', 'execute')
   then 'CRITICAL: anon can stage a reclass'
  when not exists (select 1 from pg_trigger where tgname = 'card_reclass_guard_adjustment' and tgrelid = 'public.journal_adjustments'::regclass)
     or not exists (select 1 from pg_trigger where tgname = 'card_reclass_guard_batch_reopen' and tgrelid = 'public.card_import_batches'::regclass)
   then 'CRITICAL: a reclass guard trigger is not attached; edited lines could post or a reclassified period could be recoded'
  when position('lines were edited' in coalesce(pg_get_functiondef(to_regprocedure('public.card_reclass_guard_adjustment()')), '')) = 0
   then 'CRITICAL: approval no longer checks that a reclass adjustment still matches its record'
  when to_regprocedure('public.card_transaction_reclass_from(uuid)') is null
     or position('card_transaction_reclass_from' in coalesce(pg_get_functiondef(to_regprocedure('public.stage_card_transaction_reclass(uuid,text,text,text,text,date,text)')), '')) = 0
   then 'STALE — re-run 20261013180000_card_transaction_reclass.sql: a reclass reverses the row''s own location instead of the location its period posted with'
  when has_function_privilege('anon', 'public.card_transaction_reclass_from(uuid)', 'execute')
   then 'CRITICAL: anon can call the reclass resolver'
  when position('moves through a clearing account' in coalesce(pg_get_functiondef(to_regprocedure('public.stage_card_transaction_reclass(uuid,text,text,text,text,date,text)')), '')) = 0
   then 'STALE — run 20261014020000_card_reclass_all_bank_treatments.sql: posted bank transfers, card payments and deposits cannot be reclassified'
  else 'ok' end as status;
-- End posted transaction reclass checks.

-- Card paydown match (20261125020000): the record exists with RLS on, its integrity trigger is
-- attached (the record is what keeps a paydown out of the entry, so a pairing the transactions do
-- not support must be impossible even for a direct write), and no browser-anon reach.
select 'Card paydown match' as check_name,
 case when to_regclass('public.card_payment_matches') is null
        or to_regprocedure('public.link_card_payment_match(uuid,uuid)') is null
        or to_regprocedure('public.unlink_card_payment_match(uuid)') is null
   then 'MISSING — run 20261125020000_card_payment_match.sql'
  when not exists (select 1 from pg_class where oid = to_regclass('public.card_payment_matches') and relrowsecurity)
   then 'CRITICAL: card_payment_matches has RLS off'
  when not exists (select 1 from pg_trigger where tgname = 'card_payment_match_integrity'
                   and tgrelid = 'public.card_payment_matches'::regclass)
   then 'CRITICAL: the match integrity trigger is not attached; a record could claim a pairing the transactions do not support'
  when has_function_privilege('anon', 'public.link_card_payment_match(uuid,uuid)', 'execute')
    or has_table_privilege('anon', 'public.card_payment_matches', 'SELECT')
   then 'CRITICAL: anon can reach the card paydown match'
  when position('status = ''excluded''' in coalesce(pg_get_functiondef(to_regprocedure('public.link_card_payment_match(uuid,uuid)')), '')) = 0
   then 'STALE — re-run 20261125020000_card_payment_match.sql: matching no longer excludes the card row, so the paydown would post twice'
  when to_regprocedure('public.card_payment_posting_treatment(text)') is null
   then 'MISSING — run 20261125060000_card_payment_match_both_sides.sql'
  when not exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = 'card_payment_matches' and column_name = 'payer_prior')
   then 'MISSING — run 20261125060000_card_payment_match_both_sides.sql: without payer_prior an undo cannot put the paying row back'
  when coalesce(public.card_payment_posting_treatment('Credit Card'), '') <> 'card_payment'
    or public.card_payment_posting_treatment('Expense') is not null
   then 'CRITICAL: the paying row''s treatment no longer follows the account type, so a match could code what approval refuses'
  -- Each branch names something its migration LEAVES BEHIND. A branch that
  -- requires a function a later file drops turns this check red for a function
  -- nothing calls -- which is exactly what card_payment_match_proposals did
  -- here, so 20261125080000 is represented by its index and by the file that
  -- follows it. And the existence test comes FIRST in each pair, because
  -- has_function_privilege() raises on a name that does not exist and would
  -- error instead of reporting the migration as missing.
  when not exists (select 1 from pg_class where relname = 'card_transactions_company_date_idx')
   then 'MISSING — run 20261125080000_card_payment_match_either_side.sql: the date window has no index'
  when to_regprocedure('public.card_payment_source_names(uuid)') is null
    or to_regprocedure('public.card_payment_match_options(uuid,integer)') is null
    or to_regprocedure('public.card_payment_settlement_options(uuid,integer)') is null
    or to_regprocedure('public.card_payment_offers(uuid[],integer)') is null
   then 'MISSING — run 20261125090000_card_payment_match_names.sql: a paydown would be offered against a payment to a different creditor'
  when has_function_privilege('anon', 'public.card_payment_offers(uuid[],integer)', 'execute')
    or has_function_privilege('anon', 'public.card_payment_match_options(uuid,integer)', 'execute')
    or has_function_privilege('anon', 'public.card_payment_settlement_options(uuid,integer)', 'execute')
    or has_function_privilege('anon', 'public.card_payment_source_names(uuid)', 'execute')
   then 'CRITICAL: anon can reach the card paydown offers'
  when position('<> ''other_source''' in coalesce(pg_get_functiondef(to_regprocedure('public.card_payment_offers(uuid[],integer)')), '')) = 0
   then 'STALE — re-run 20261125090000_card_payment_match_names.sql: a payment naming a different account is offered again'
  when position('payer_coded_at' in coalesce(pg_get_functiondef(to_regprocedure('public.unlink_card_payment_match(uuid)')), '')) = 0
   then 'STALE — run 20261125070000_card_payment_match_relink.sql: without the stamp an undo can overwrite coding somebody did themselves'
  else 'ok' end as status;
-- End card paydown match checks.

-- View as rep (20261125030000): a preview link is its own purpose, made only
-- by staff of the company, and never writable.
select 'Affiliate view as rep' as check_name,
 case when to_regprocedure('public.affiliate_issue_preview_token(uuid,text)') is null
        or not exists (select 1 from pg_constraint where conrelid = 'public.affiliate_access_tokens'::regclass
                        and contype = 'c' and pg_get_constraintdef(oid) ilike '%preview%')
   then 'MISSING — run 20261125030000_affiliate_view_as_rep.sql'
  when has_function_privilege('anon', 'public.affiliate_issue_preview_token(uuid,text)', 'execute')
   then 'CRITICAL: anon can mint a rep preview'
  when exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
                and p.proname in ('affiliate_portal_claim', 'affiliate_portal_seed_request', 'affiliate_portal_content_start',
                                  'affiliate_portal_content_finish', 'affiliate_portal_switch_token', 'affiliate_portal_renew_subject',
                                  'affiliate_portal_brands')
                and p.prosrc ilike '%preview%')
   then 'CRITICAL: a portal write, switch, renewal or brand list accepts a read-only preview link'
  when exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
                and p.proname in ('affiliate_portal_content', 'affiliate_portal_feed', 'affiliate_portal_orders', 'affiliate_portal_seeds')
                and p.prosrc not ilike '%''preview''%')
   then 'STALE — re-run 20261125030000_affiliate_view_as_rep.sql: a portal read refuses the preview'
  else 'ok' end as status;
-- End affiliate view as rep checks.

-- Affiliate Studio spend (20261125040000, nightly Discovery 20261125100000):
-- one Studio figure in customer dollars, limits only the company's owner/admin
-- can change, the cap-check figure service-only, and nightly Find and nightly
-- Discovery off unless a company turned them on.
select 'Affiliate Studio spend' as check_name,
 case when to_regclass('public.affiliate_studio_spend_settings') is null
        or to_regprocedure('public.affiliate_studio_spend(uuid,uuid)') is null
        or to_regprocedure('public.affiliate_studio_spend_summary()') is null
   then 'MISSING — run 20261125040000_affiliate_studio_spend.sql'
  when to_regprocedure('public.affiliate_studio_set_spend(boolean,integer,numeric,numeric,boolean,integer,numeric)') is null
        or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_studio_spend_settings' and column_name = 'discovery_nightly_enabled')
        or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_discovery_runs' and column_name = 'nightly')
   then 'MISSING — run 20261125100000_affiliate_studio_nightly_discovery.sql'
  when to_regprocedure('public.affiliate_studio_set_spend(boolean,integer,numeric,numeric)') is not null
   then 'STALE — re-run 20261125100000_affiliate_studio_nightly_discovery.sql: the old 4-argument limits function is still there'
  when not exists (select 1 from pg_class where oid = 'public.affiliate_studio_spend_settings'::regclass and relrowsecurity)
   then 'CRITICAL: affiliate_studio_spend_settings has RLS off'
  when has_function_privilege('anon', 'public.affiliate_studio_set_spend(boolean,integer,numeric,numeric,boolean,integer,numeric)', 'execute')
    or has_function_privilege('anon', 'public.affiliate_studio_spend_summary()', 'execute')
    or has_function_privilege('anon', 'public.affiliate_studio_spend(uuid,uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.affiliate_studio_spend(uuid,uuid)', 'execute')
   then 'CRITICAL: anon or a signed-in user can reach an Affiliate Studio spend function they must not'
  when has_table_privilege('authenticated', 'public.affiliate_studio_spend_settings', 'INSERT')
    or has_table_privilege('authenticated', 'public.affiliate_studio_spend_settings', 'UPDATE')
   then 'CRITICAL: a browser can write Affiliate Studio limits without the owner/admin check'
  when position('is_owner_admin_of_active_company' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_studio_set_spend(boolean,integer,numeric,numeric,boolean,integer,numeric)')), '')) = 0
   then 'STALE — re-run 20261125100000_affiliate_studio_nightly_discovery.sql: changing the limits is not owner/admin only'
  when position('provider_cost_micros' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_studio_spend(uuid,uuid)')), '')) > 0
   then 'CRITICAL: the Studio spend figure reads provider cost'
  when position('open_run' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_studio_spend(uuid,uuid)')), '')) = 0
   then 'STALE — re-run 20261125100000_affiliate_studio_nightly_discovery.sql: a running run''s own spend is not counted'
  else 'ok' end as status;
-- End Affiliate Studio spend checks.

-- Customer finds carry a decision (20261125210000): Shortlisted / Not a fit /
-- Do not contact move a find off the working lists; only a Studio manager
-- writes it, never anon.
select 'Affiliate customer review' as check_name,
 case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_customer_social' and column_name = 'review')
        or to_regprocedure('public.affiliate_customer_social_review(text[],text)') is null
   then 'MISSING — run 20261125210000_affiliate_customer_review.sql'
  when not exists (select 1 from pg_constraint where conname = 'affiliate_customer_social_review_check')
   then 'STALE — re-run 20261125210000_affiliate_customer_review.sql: review has no check'
  when has_function_privilege('anon', 'public.affiliate_customer_social_review(text[],text)', 'execute')
   then 'CRITICAL: anon can change customer find decisions'
  when position('can_manage_affiliate_programs' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_customer_social_review(text[],text)')), '')) = 0
        or position('active_company_id' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_customer_social_review(text[],text)')), '')) = 0
   then 'CRITICAL: customer find decisions are not limited to Studio managers of the active company'
  when exists (select 1 from pg_policy where polrelid = 'public.affiliate_customer_social'::regclass and polcmd <> 'r')
   then 'CRITICAL: affiliate_customer_social is writable from the browser'
  else 'ok' end as status;
-- End affiliate customer review checks.

-- Content offers and post numbers (20261125230000): an offer is a payment
-- once accepted, so only a payout approver makes one; only the affiliate's own
-- portal link answers it.
select 'Affiliate content offers' as check_name,
 case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_content_submissions' and column_name = 'offer_state')
        or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_content_submissions' and column_name = 'view_count')
        or to_regprocedure('public.affiliate_content_offer(uuid,bigint)') is null
        or to_regprocedure('public.affiliate_portal_content_answer(text,uuid,boolean,bigint)') is null
   then 'MISSING — run 20261125230000_affiliate_content_offers_stats.sql'
  when not exists (select 1 from pg_constraint where conname = 'affiliate_content_offer_shape')
        or not exists (select 1 from pg_constraint where conname = 'affiliate_content_stats_shape')
   then 'STALE — re-run 20261125230000_affiliate_content_offers_stats.sql: a check is missing'
  when has_function_privilege('anon', 'public.affiliate_content_offer(uuid,bigint)', 'execute')
   then 'CRITICAL: anon can make content offers'
  when has_function_privilege('anon', 'public.affiliate_portal_content_answer(text,uuid,boolean,bigint)', 'execute')
        or has_function_privilege('authenticated', 'public.affiliate_portal_content_answer(text,uuid,boolean,bigint)', 'execute')
   then 'CRITICAL: a browser session can answer an offer for an affiliate'
  when position('can_approve_affiliate_commissions' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_content_offer(uuid,bigint)')), '')) = 0
   then 'CRITICAL: a content offer does not need payout approval'
  when position('offer_state' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_portal_content(text)')), '')) = 0
   then 'STALE — re-run 20261125230000_affiliate_content_offers_stats.sql: the portal does not show offers'
  else 'ok' end as status;
-- End affiliate content offer checks.

-- SILO ledger mirrors journal adjustments (20261014040000): every posted
-- adjustment is a ledger entry, recorded by trigger, internals not client-callable.
select 'SILO ledger mirrors journal adjustments' as check_name,
 case when to_regprocedure('public.silo_ledger_sync_adjustment(uuid)') is null
        or not exists (select 1 from pg_trigger where tgname = 'silo_ledger_adjustment' and tgrelid = 'public.journal_adjustments'::regclass)
   then 'MISSING — run 20261014040000_silo_ledger_mirror_journal_adjustments.sql'
  when not exists (select 1 from pg_constraint where conname = 'ledger_entries_source_check'
                     and pg_get_constraintdef(oid) like '%journal_adjustment%')
   then 'MISSING — the ledger does not accept journal adjustment entries'
  when has_function_privilege('authenticated', 'public.silo_ledger_sync_adjustment(uuid)', 'execute')
     or has_function_privilege('anon', 'public.silo_ledger_sync_adjustment(uuid)', 'execute')
   then 'CRITICAL: a client can write the ledger through the adjustment mirror'
  when not exists (select 1 from information_schema.columns where table_schema = 'public'
                     and table_name = 'silo_ledger_lines_v' and column_name = 'posting_id')
   then 'MISSING — silo_ledger_lines_v.posting_id, which Books -> Ledger uses to count a mirrored adjustment once'
  when exists (select 1 from public.journal_adjustments a
               join public.accounting_settings st on st.company_entity_id = a.company_entity_id
               join public.accounting_opening_balances ob on ob.company_entity_id = a.company_entity_id and ob.status = 'accepted'
               where a.status = 'posted' and a.entry_date >= st.accounting_start_date
                 and not exists (select 1 from public.ledger_entries e where e.source = 'journal_adjustment' and e.source_id = a.id))
   then 'BROKEN: a posted adjustment inside the books is missing from the SILO ledger'
  else 'ok' end as status;
-- End SILO ledger adjustment mirror checks.

-- Payment requests: 'payroll_payment' as a PAYMENT type (migration
-- 20261029170000). The request-type constraint has carried a value of the same
-- name since 20260807150000, so this asserts the payment_type constraint by
-- name -- checking only that some constraint mentions 'payroll_payment' would
-- pass on the request-type one and report a migration that was never applied.
select 'payment request payroll payment type' as check_name, case
  when not exists (
    select 1 from pg_constraint
    where conrelid = 'public.payment_requests'::regclass
      and conname = 'payment_requests_payment_type_check')
   then 'MISSING — payment_requests_payment_type_check does not exist'
  when pg_get_constraintdef((
    select oid from pg_constraint
    where conrelid = 'public.payment_requests'::regclass
      and conname = 'payment_requests_payment_type_check')) not like '%payroll_payment%'
   then 'MISSING — run 20261029170000_payment_request_payroll_payment_type.sql'
  -- The migration must ADD a value, not replace the set: a request saved as
  -- any earlier type has to keep validating.
  when exists (
    select 1 from unnest(array['check','wire','flexfin','credit_card','other']) t(v)
    where pg_get_constraintdef((
      select oid from pg_constraint
      where conrelid = 'public.payment_requests'::regclass
        and conname = 'payment_requests_payment_type_check')) not like '%''' || t.v || '''%')
   then 'CRITICAL: payment_requests_payment_type_check dropped a payment type that is already stored'
  else 'ok' end as status;

-- Plaid ingestion: metadata uses finance/company RLS; ciphertext is service-only.
with expected(name) as (values ('plaid_connections'),('plaid_connection_secrets'),
  ('plaid_accounts'),('plaid_sync_exceptions'),('finance_audit_events'))
select name as plaid_table,
  case when c.oid is null then 'MISSING — Plaid table'
    when not c.relrowsecurity then 'CRITICAL — Plaid RLS disabled'
    when not exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='company_entity_id' and a.attnotnull)
      then 'CRITICAL — service-owned finance records require explicit NOT NULL companies'
    when has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') then 'CRITICAL — anonymous Plaid table access'
    when name='plaid_connection_secrets' and has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE')
      then 'CRITICAL — browser credential access'
    when has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE') then 'CRITICAL — direct browser Plaid writes'
    when name<>'plaid_connection_secrets' and not has_table_privilege('authenticated',c.oid,'SELECT') then 'MISSING — Plaid metadata read grant'
    else 'ok' end as status
from expected left join pg_class c on c.oid=to_regclass('public.'||name);

-- The cooldown that lets a scheduled sync ask the institution to re-fetch.
-- Without the column the write fails, every attempt is reported as a failed
-- recovery, and the feed stays silent exactly as it did before (20261112040000).
select 'plaid_connections.auto_refresh_requested_at' as plaid_auto_refresh,
  case when not exists(select 1 from pg_attribute a
      where a.attrelid=to_regclass('public.plaid_connections') and a.attname='auto_refresh_requested_at' and not a.attisdropped)
    then 'MISSING — scheduled bank re-fetch cannot record its cooldown'
  else 'ok' end as status;

with expected(signature,browser) as (values
  ('public.plaid_finance_context()',true),
  ('public.configure_plaid_account(uuid,uuid,text,date,uuid)',true),
  ('public.resolve_plaid_exception(uuid,text,uuid)',true),
  ('public.plaid_register_connection(uuid,text,text,text,jsonb,jsonb,uuid)',false),
  ('public.plaid_claim_sync(uuid,uuid)',false),
  ('public.plaid_apply_sync(uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)',false),
  ('public.plaid_release_sync(uuid,uuid,text)',false))
select signature as plaid_rpc,
  case when p.oid is null then 'MISSING — Plaid RPC'
    when has_function_privilege('anon',p.oid,'EXECUTE') then 'CRITICAL — anonymous Plaid RPC'
    when has_function_privilege('authenticated',p.oid,'EXECUTE') is distinct from browser then 'CRITICAL — Plaid RPC authorization grant'
    when signature='public.plaid_finance_context()' and has_function_privilege('service_role',p.oid,'EXECUTE')
      then 'CRITICAL — finance context must use the caller identity'
    when signature<>'public.plaid_finance_context()' and not has_function_privilege('service_role',p.oid,'EXECUTE') then 'MISSING — Plaid service RPC grant'
    else 'ok' end as status
from expected left join pg_proc p on p.oid=to_regprocedure(signature);

-- Several Plaid feeds may share one QuickBooks balancing account (two cards,
-- one account in the chart of accounts). What must stay refused is the SAME
-- card mapped twice, which configure_plaid_account judges with
-- plaid_duplicate_card_feed -- the card_sources trigger cannot, because it
-- fires before plaid_accounts.source_id is set.
select 'public.plaid_duplicate_card_feed' as plaid_duplicate_card_guard,
  case when to_regprocedure('public.plaid_duplicate_card_feed(uuid,uuid,text)') is null
      then 'MISSING — duplicate card feed guard'
    when has_function_privilege('anon',to_regprocedure('public.plaid_duplicate_card_feed(uuid,uuid,text)'),'EXECUTE')
      or has_function_privilege('authenticated',to_regprocedure('public.plaid_duplicate_card_feed(uuid,uuid,text)'),'EXECUTE')
      then 'CRITICAL — duplicate card feed guard is client-callable'
    when position('plaid_duplicate_card_feed' in
      coalesce(pg_get_functiondef(to_regprocedure('public.configure_plaid_account(uuid,uuid,text,date,uuid)')),''))=0
      then 'BROKEN — configure_plaid_account no longer checks for a duplicate card'
    when position('already has an authoritative Plaid feed' in
      coalesce(pg_get_functiondef(to_regprocedure('public.plaid_guard_source_authority()')),''))>0
      then 'BROKEN — one feed per QuickBooks account is back in the source trigger'
    else 'ok' end as status;

with expected(relation,trigger_name) as (values
  ('public.card_sources','plaid_source_authority'),
  ('public.card_transactions','plaid_transaction_integrity'),
  ('public.card_import_batches','plaid_batch_integrity'),
  ('public.quickbooks_journal_postings','plaid_new_posting_claim'),
  ('public.finance_audit_events','finance_audit_immutable'))
select relation as plaid_guard_table,trigger_name,
  case when exists(select 1 from pg_trigger t where t.tgrelid=to_regclass(relation)
    and t.tgname=trigger_name and t.tgenabled<>'D' and not t.tgisinternal)
    then 'ok' else 'MISSING — Plaid integrity trigger' end as status
from expected;

select case when to_regclass('public.uq_plaid_transaction_identity') is null
  or to_regclass('public.uq_plaid_monthly_batch') is null
  or to_regclass('public.uq_plaid_open_exception') is null
  then 'MISSING — Plaid identity or exception uniqueness'
  when has_table_privilege('service_role','public.finance_audit_events','INSERT,UPDATE,DELETE,TRUNCATE')
  then 'CRITICAL — direct service audit mutation'
  else 'ok' end as plaid_identity_and_audit_contract;

-- Bank workspace: unknown historical request is NULL, never a guessed default.
select case when exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='plaid_connections'
    and column_name='history_days_requested' and data_type='integer'
    and is_nullable='YES' and column_default is null)
  then 'ok' else 'MISSING — apply bank_feed_workspace_history after review' end as status;

-- Accounting foundation: local opening history and least-privilege onboarding.
select 'Accounting foundation tables' as check_name,
 case when count(*)=3 and bool_and(c.relrowsecurity) then 'ok' else 'MISSING: accounting foundation migration / RLS' end as status
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'
 and c.relname in ('accounting_settings','accounting_accounts','accounting_opening_balances');
select 'Accounting foundation client grants' as check_name,
 case when count(*)=3 and bool_and(not has_table_privilege('anon',c.oid,'SELECT')
 and not has_table_privilege('authenticated',c.oid,'INSERT')
 and not has_table_privilege('authenticated',c.oid,'UPDATE')
 and not has_table_privilege('authenticated',c.oid,'DELETE')
 and has_table_privilege('authenticated',c.oid,'SELECT')) then 'ok' else 'MISSING: RPC-only accounting writes' end as status
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'
 and c.relname in ('accounting_settings','accounting_accounts','accounting_opening_balances');
select 'Accounting onboarding RPC grants' as check_name,
 case when count(*)=3 and bool_and(not has_function_privilege('anon',p.oid,'EXECUTE')
 and has_function_privilege('authenticated',p.oid,'EXECUTE') and p.prosecdef) then 'ok'
 else 'MISSING: accounting RPC authorization' end as status
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
 and p.proname in ('seed_accounting_from_qbo','accept_accounting_opening_balances','accounting_qbo_connections');
select 'Accounting register invoker' as check_name,
 case when exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname='accounting_journal_register' and c.reloptions @> array['security_invoker=true'])
 then 'ok' else 'MISSING: accounting register invoker view' end as status;


-- QBO historical ledger: retained evidence, no journal posting destination.
with expected(name) as (values ('qbo_history_imports'),('qbo_history_lines'))
select name as history_table,case when c.oid is null then 'MISSING: QBO history migration'
 when not c.relrowsecurity then 'CRITICAL: historical ledger RLS disabled'
 when has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 or has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')
 or not has_table_privilege('authenticated',c.oid,'SELECT') then 'CRITICAL: historical ledger client grants'
 when not exists(select 1 from pg_policy p where p.polrelid=c.oid and p.polname='history_finance_read'
 and pg_get_expr(p.polqual,p.polrelid) like '%active_company_id()%'
 and pg_get_expr(p.polqual,p.polrelid) like '%can_manage_journal_entries()%'
 and pg_get_expr(p.polqual,p.polrelid) like '%is_exec_or_owner()%') then 'CRITICAL: historical ledger finance/company policy'
 when not exists(select 1 from pg_trigger t where t.tgrelid=c.oid and t.tgname='history_immutable'
 and t.tgenabled<>'D' and (t.tgtype::integer & 58)=58
 and t.tgfoid=to_regprocedure('public.finance_deny_audit_mutation()')) then 'CRITICAL: historical ledger immutability'
 else 'ok' end as status from expected left join pg_class c on c.oid=to_regclass('public.'||name);
select 'QBO history import RPC' as check_name,
 case when p.oid is null then 'MISSING: archive_qbo_ledger'
 when not p.prosecdef or has_function_privilege('anon',p.oid,'EXECUTE')
 or not has_function_privilege('authenticated',p.oid,'EXECUTE') then 'CRITICAL: archive RPC grants'
 else 'ok' end as status from (select to_regprocedure('public.archive_qbo_ledger(uuid,uuid)') oid) x left join pg_proc p on p.oid=x.oid;
select 'QBO history number formats' as check_name,
 case when to_regprocedure('public.qbo_report_number(text,text)') is null then 'MISSING: QBO history number-format migration (20260914220000)'
 when has_function_privilege('anon',to_regprocedure('public.qbo_report_number(text,text)'),'EXECUTE')
 or has_function_privilege('authenticated',to_regprocedure('public.qbo_report_number(text,text)'),'EXECUTE') then 'CRITICAL: number parser client grants'
 when to_regprocedure('public.archive_qbo_ledger(uuid,uuid)') is null then 'MISSING: archive_qbo_ledger'
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%qbo_report_number(%'
 or pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) like '%''Invalid ledger movement''%'
 or not exists(select 1 from pg_constraint where conrelid=to_regclass('public.qbo_history_lines') and conname='qbo_history_lines_row_kind_check'
 and pg_get_constraintdef(oid) like '%zero_amount%')
 or not exists(select 1 from pg_constraint where conrelid=to_regclass('public.qbo_history_lines') and conname='qbo_history_lines_transaction_nonzero')
 then 'STALE: archive_qbo_ledger still rejects leading-decimal QBO amounts or zero lines are not their own row kind; apply 20260914220000'
 else 'ok' end as status;
select 'QBO history retention and audit' as check_name,
 case when to_regclass('public.qbo_history_imports') is null then 'MISSING: QBO history migration'
 when exists(select 1 from pg_constraint where conrelid=to_regclass('public.qbo_history_imports') and contype='f'
 and confrelid in (to_regclass('public.quickbooks_connections'),to_regclass('public.quickbooks_report_runs')))
 then 'CRITICAL: archive depends on live connection or report cache'
 when not exists(select 1 from pg_trigger where tgrelid=to_regclass('public.qbo_history_imports') and tgname='finance_audit_event' and tgenabled<>'D')
 then 'CRITICAL: history import audit missing' else 'ok' end as status;
-- Bounded archive (20260915000000). The single-call RPC appended every line
-- to one jsonb value -- quadratic, measured at ~27 minutes for the 36,778-row
-- production report against PostgREST's 8s ceiling, which a function-level
-- statement_timeout cannot raise (the timer is armed before the function's
-- SET applies; measured on PostgreSQL 16). The job/staging tables and the
-- resumable RPC are what keep every call under the ceiling.
select 'QBO history bounded archive' as check_name,
 case when to_regclass('public.qbo_history_jobs') is null or to_regclass('public.qbo_history_staging_sections') is null
   or to_regclass('public.qbo_history_staging_lines') is null then 'MISSING: QBO history bounded-archive migration (20260915000000)'
 when (select count(*) from pg_class where relrowsecurity and oid in (to_regclass('public.qbo_history_jobs'),to_regclass('public.qbo_history_staging_sections'),to_regclass('public.qbo_history_staging_lines')))<>3
  then 'CRITICAL: archive job or staging table has RLS disabled'
 when has_table_privilege('authenticated',to_regclass('public.qbo_history_jobs'),'INSERT,UPDATE,DELETE,TRUNCATE')
  or has_table_privilege('anon',to_regclass('public.qbo_history_jobs'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  or not has_table_privilege('authenticated',to_regclass('public.qbo_history_jobs'),'SELECT')
  or has_table_privilege('authenticated',to_regclass('public.qbo_history_staging_sections'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  or has_table_privilege('authenticated',to_regclass('public.qbo_history_staging_lines'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  or has_table_privilege('anon',to_regclass('public.qbo_history_staging_sections'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  or has_table_privilege('anon',to_regclass('public.qbo_history_staging_lines'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  then 'CRITICAL: archive job/staging client grants (jobs are finance-readable only; staging is closed to every client)'
 when not exists(select 1 from pg_policy p where p.polrelid=to_regclass('public.qbo_history_jobs') and p.polname='history_jobs_finance_read'
  and pg_get_expr(p.polqual,p.polrelid) like '%active_company_id()%' and pg_get_expr(p.polqual,p.polrelid) like '%can_manage_journal_entries()%')
  then 'CRITICAL: archive job progress is not scoped to the finance users of the company'
 when not exists(select 1 from pg_indexes where schemaname='public' and tablename='qbo_history_jobs' and indexname='qbo_history_jobs_one_running')
  then 'CRITICAL: two running jobs for one source are not prevented'
 when to_regprocedure('public.archive_qbo_ledger(uuid,uuid)') is null then 'MISSING: archive_qbo_ledger'
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%qbo_history_staging_lines%'
  or pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) like '%staged:=staged||%'
  then 'STALE: archive_qbo_ledger still accumulates every line in one jsonb value (quadratic; times out past ~2,500 rows); apply 20260915000000'
 when exists(select 1 from pg_proc p, unnest(p.proconfig) c where p.oid=to_regprocedure('public.archive_qbo_ledger(uuid,uuid)') and c like 'statement_timeout=%')
  then 'STALE: archive_qbo_ledger carries a statement_timeout setting that PostgREST does not honour for the calling statement; remove it (see 20260915000000)'
 -- Setup and finalization are not row-bounded and grow with the report
 -- (measured: longest call 3.6s at 100k rows, 6.9s at 150k, against 8s).
 -- Without the size guard the bound is a claim rather than a fact. BOTH
 -- ceilings are required: rows for a sparse ledger, bytes for a dense one
 -- (hashing measured 1.21s at 7.7MB and 7.10s at 15.5MB, so the byte ceiling
 -- is what keeps the hash inside the timeout).
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%qbo_archive_max_rows%'
  or pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%qbo_archive_max_bytes%'
  or pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%pg_column_size(gl.raw_response)%'
  then 'STALE: archive_qbo_ledger lost the report-size guard; its unbounded setup and final copy can cross the statement timeout on a large report'
 -- ORDER, not just presence. Hashing the snapshot is the largest piece of the
 -- unbounded setup, so a ceiling standing after it guards nothing: the
 -- oversized report would be copied and sha256'd in full and only then
 -- refused. Compares first occurrences in the stored body, and matches the
 -- CALL SITE rather than the bare helper name, which also appears in the
 -- comment above the guard.
 when strpos(pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')),'pg_column_size(gl.raw_response)')
    > strpos(pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')),'digest:=public.finance_approval_snapshot_hash')
  then 'CRITICAL: archive_qbo_ledger hashes the source snapshot before checking the report size, so the ceiling does not bound the setup work it exists to bound'
 -- Finalization must record a terminal failure rather than leaving the job
 -- 'running' with every resume repeating the same error.
 when (length(pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')))
   - length(replace(pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')),'exception when others then',''))) / length('exception when others then') < 2
  then 'STALE: archive_qbo_ledger finalization is not inside its own exception block; a final-copy error would strand the job as running'
 when not exists(select 1 from pg_trigger where tgrelid=to_regclass('public.qbo_history_imports') and tgname='finance_audit_event' and tgenabled<>'D'
  and tgfoid=to_regprocedure('public.qbo_history_audit_event()'))
  then 'STALE: the import audit event still copies the multi-megabyte source snapshot into finance_audit_events; apply 20260915000000'
 -- QBO emits one account-less housekeeping section ('Not Specified'); the
 -- archive keeps its rows under a placeholder that cannot be read as a real
 -- account, and still refuses the import outright if such a section carries
 -- money. Losing either half is a different failure: the first makes the
 -- full-year window unarchivable again, the second files real money under a
 -- placeholder.
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%silo:unattributed%'
  then 'STALE: an account-less ledger section refuses the whole import again, so QBO''s own Not Specified bucket blocks the archive; apply 20260915200000'
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%has no QuickBooks account and carries%'
  then 'CRITICAL: an account-less ledger section carrying money would be archived under the unattributed placeholder instead of refusing'
 -- The placeholder skips the trial-balance comparison, so its admission test
 -- is the only thing between a real balance and an archive reading 'matched'.
 -- Amounts alone are not enough: a Beginning Balance row with a blank amount
 -- and a real running balance passes an amounts-only test and keeps that
 -- balance under the placeholder forever.
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%has no QuickBooks account and carries a running balance%'
  then 'CRITICAL: an account-less ledger section carrying a running balance would be archived under the unattributed placeholder instead of refusing'
 -- A blank running balance on the placeholder reads as zero (four of seven
 -- stored windows carry such a row); losing this refuses those windows again.
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%then row_balance:=0%'
  then 'STALE: a blank running balance on the unattributed section refuses the import again; apply 20260915200000'
 -- Summary column 7 is the section's ENDING BALANCE, a separate claim from the
 -- period total in column 6: zero movement and a balance carried out is a
 -- coherent report. A real account would catch it as a trial_balance_mismatch;
 -- the placeholder skips that comparison, so nothing else would look at it.
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%has no QuickBooks account and reports a non-zero ending balance%'
  then 'CRITICAL: an account-less ledger section reporting a balance carried out would be archived under the unattributed placeholder and read as matched'
 -- A trial balance over a DIFFERENT PERIOD than the ledger is a valid report
 -- answering a different question: balance-sheet accounts report as-at, so they
 -- tie either way, but income and expense accounts report activity for the
 -- range. Without this the page's fiscal-year-start request turned a twelve
 -- month ledger against a seven month trial balance into 63 P&L mismatches
 -- worth $33.3m (2026-09-15) that looked like lost history and were not.
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%tb.start_date is distinct from gl.start_date%'
  then 'CRITICAL: a trial balance covering a different period than the ledger is accepted, so every P&L account reconciles against the wrong figure'
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%Header,StartPeriod%'
  then 'CRITICAL: neither report''s declared StartPeriod is checked, so QBO answering for a different range than it was asked passes unnoticed'
 -- The exemption from exception_count is the NOTICE, never the section. A
 -- blanket exemption hides a running balance gap or a period total mismatch
 -- on that section behind an archive that still reads 'matched'.
 when pg_get_functiondef(to_regprocedure('public.archive_qbo_ledger(uuid,uuid)')) not like '%p<>''unattributed_ledger_section''%'
  then 'CRITICAL: every reconciliation problem on the unattributed section is exempt from exception_count, so a real mismatch there still reports matched'
 else 'ok' end as status;

-- Card transaction splits (20260915100000). One coded row carried one account
-- and posted one journal line, so a loan payment's principal and interest could
-- not both be recorded. Splits must total their transaction to the cent: the
-- settlement side of the entry is computed from the batch total, so a split
-- that did not tie would unbalance the entry or move money the statement never
-- moved. The posting snapshot reads card_coding_effective_lines so a split line
-- passes the same account, location and entity checks an ordinary line does.
select 'Card transaction splits' as check_name,
 case when to_regclass('public.card_transaction_splits') is null or to_regclass('public.card_split_rules') is null
   or to_regclass('public.card_split_rule_lines') is null or to_regclass('public.card_coding_effective_lines') is null
  then 'MISSING: card split migration (20260915100000)'
 when (select count(*) from pg_class where relrowsecurity and oid in (to_regclass('public.card_transaction_splits'),
   to_regclass('public.card_split_rules'), to_regclass('public.card_split_rule_lines'))) <> 3
  then 'CRITICAL: a card split table has RLS disabled'
 when has_table_privilege('authenticated', to_regclass('public.card_transaction_splits'), 'INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('anon', to_regclass('public.card_transaction_splits'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('authenticated', to_regclass('public.card_split_rules'), 'INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('authenticated', to_regclass('public.card_split_rule_lines'), 'INSERT,UPDATE,DELETE,TRUNCATE')
  then 'CRITICAL: card splits are client-writable; they may only be written through set_card_transaction_splits'
 when not exists (select 1 from pg_trigger where tgname = 'card_splits_must_tie'
   and tgrelid = to_regclass('public.card_transaction_splits') and tgenabled <> 'D' and tgdeferrable)
  then 'CRITICAL: the deferred tie-out constraint on card splits is missing; an unbalanced split could post'
 when not exists (select 1 from pg_trigger where tgname = 'card_transaction_splits_still_tie'
   and tgrelid = to_regclass('public.card_transactions') and tgenabled <> 'D')
  then 'CRITICAL: a split transaction can be re-coded to one account or have its amount moved'
 when to_regprocedure('public.set_card_transaction_splits(uuid,jsonb,boolean,text)') is null
   or has_function_privilege('anon', to_regprocedure('public.set_card_transaction_splits(uuid,jsonb,boolean,text)'), 'EXECUTE')
  then 'CRITICAL: the split write path is missing or reachable by anon'
 -- A learned split rule stores accounts, never amounts: an amortizing payment
 -- divides differently every month and a remembered figure would look
 -- authoritative while being wrong.
 when exists (select 1 from information_schema.columns where table_schema = 'public'
   and table_name in ('card_split_rules','card_split_rule_lines')
   and (column_name like '%amount%' or column_name like '%proportion%' or column_name like '%percent%'))
  then 'CRITICAL: a split rule can store an amount; only the shape may be learned'
 when pg_get_functiondef(to_regprocedure('public.approve_card_import_batch(uuid)')) not like '%card_coding_effective_lines%'
  then 'STALE: the approval snapshot no longer reads card_coding_effective_lines, so split lines post unvalidated or not at all; apply 20260915100000'
 -- The bank feed's own approval guard judges clearing-account treatment per
 -- POSTED LINE. Back on the parent's account column it silently skips every
 -- split row, so a card payment could be split into expense accounts and
 -- approved where the same row unsplit is refused.
 when to_regprocedure('public.plaid_guard_batch()') is not null
   and pg_get_functiondef(to_regprocedure('public.plaid_guard_batch()')) not like '%card_coding_effective_lines%'
  then 'CRITICAL: the bank feed approval guard judges treatment through the parent account only, so split rows skip its direction and clearing-account checks'
 -- A provider amount correction on a DRAFT split row must drop the split with
 -- the rest of its coding. Without it the tie check raises inside
 -- plaid_apply_sync, which rolls back the cursor too, so that account's feed
 -- stops for good.
 when not exists (select 1 from pg_trigger where tgname = 'card_splits_follow_provider_change'
   and tgrelid = to_regclass('public.card_transactions') and tgenabled <> 'D')
  then 'CRITICAL: a bank correction to a split transaction would fail its sync and wedge that account''s cursor'
 -- A memo the person typed and read back in the preview must be the memo that
 -- posts, not "split 2".
 when pg_get_functiondef(to_regprocedure('public.approve_card_import_batch(uuid)')) not like '%nullif(e.memo%'
  then 'STALE: the approved payload drops split memos the preview showed; apply 20260915100000'
 else 'ok' end as status;

-- Profiles tenant isolation. Policies are OR'd, so one unscoped SELECT policy
-- re-opens the cross-tenant leak that put Baseballism people in Test Company's
-- assignee dropdowns. Assert the count, not just the presence.
select 'Profiles active-company scope' as check_name,
 case when to_regprocedure('public.shares_active_company(uuid)') is null then 'MISSING: shares_active_company helper'
 when (select count(*) from pg_policy where polrelid='public.profiles'::regclass and polcmd='r') <> 1
   then 'CRITICAL: profiles has more than one SELECT policy; an unscoped one re-opens the tenant leak'
 when not exists(select 1 from pg_policy where polrelid='public.profiles'::regclass and polcmd='r'
   and pg_get_expr(polqual,polrelid) like '%shares_active_company%')
   then 'CRITICAL: profiles SELECT policy is not company-scoped'
 when exists(select 1 from pg_policy where polrelid='public.profiles'::regclass and polcmd='w'
   and pg_get_expr(polqual,polrelid) like '%is_owner_admin%')
   then 'CRITICAL: profiles UPDATE policy admits any-tenant owner/admin'
 else 'ok' end as status;

select 'Cashflow override controls' as check_name,
 case when to_regclass('public.cash_forecast_overrides') is null then 'MISSING: cashflow override migration'
 when not (select relrowsecurity from pg_class where oid=to_regclass('public.cash_forecast_overrides')) then 'CRITICAL: cashflow override RLS disabled'
 when not exists(select 1 from pg_constraint where conrelid=to_regclass('public.cash_forecast_overrides') and conname='cash_override_no_overlap') then 'CRITICAL: override overlap guard missing'
 when not exists(select 1 from pg_trigger where tgrelid=to_regclass('public.cash_forecast_overrides') and tgname='finance_audit_event' and tgenabled<>'D') then 'CRITICAL: override audit missing'
 else 'ok' end as status;

select 'Plaid removal classification' as check_name,
 case when to_regclass('public.card_transactions') is null then 'MISSING: card coding migration'
 when not exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='card_transactions' and column_name='removed_from_status')
   then 'MISSING: removed_from_status migration'
 when not exists(select 1 from pg_constraint
   where conname='card_transactions_removed_from_status_check')
   then 'CRITICAL: removed_from_status accepts values other than pending/posted'
 -- The projection must RECORD it, not leave the UI inferring it from a payload.
 when (select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='plaid_project_transaction') not like '%removed_from_status=v_removed_from%'
   then 'CRITICAL: plaid_project_transaction does not stamp removed_from_status'
 -- A removed row with no classification reads as a retracted posting, so an
 -- unbackfilled row would put the feed's own bookkeeping in front of a person.
 when exists(select 1 from public.card_transactions
   where origin='plaid' and provider_status='removed' and removed_from_status is null)
   then 'STALE: removed Plaid rows are unclassified; re-run the 20260915220000 backfill'
 else 'ok' end as status;

-- ── Appending a check below this line has a second obligation ──────────────
-- Everything after the "Plaid ingestion" marker above is executed by
-- scripts/tests/plaid-bank-feed-database.test.mjs against ITS fixture, which
-- builds only the finance/Plaid schema. A check appended at the end of this
-- file therefore fails that job unless the migration it tests is added to the
-- `later` list in that test. #684 and #686 both did this and turned the
-- finance-database job red on every push to main; a third instance landed in
-- the Meta destination work, which is why this note now exists in the file the
-- check gets appended to rather than only in the test that breaks.
--
-- So: put a check for anything OUTSIDE the finance/Plaid schema above the
-- Plaid marker, or BELOW the "End of Plaid fixture checks" marker further
-- down, and only add between the two markers when the fixture genuinely
-- covers it. The fixture slices from the Plaid marker up to that end marker.

-- Prepared coding suggestions (20260923120000). Claude's suggestions are stored
-- apart from accepted coding: preparing writes only card_coding_suggestions,
-- through a service-role writer that refuses answers about facts it did not
-- read; accepting re-checks the row, the facts and the account and then writes
-- through apply_card_coding as the person accepting. A client-writable table
-- would let the browser author a suggestion Claude never made, or mark one
-- accepted without coding anything.
select 'Prepared coding suggestions' as check_name,
 case when to_regclass('public.card_coding_suggestions') is null or to_regclass('public.card_coding_preparation_runs') is null
   or to_regclass('public.card_coding_suggestions_v') is null
  then 'MISSING: prepared coding suggestions migration (20260923120000)'
 when (select count(*) from pg_class where relrowsecurity and oid in (to_regclass('public.card_coding_suggestions'),
   to_regclass('public.card_coding_preparation_runs'))) <> 2
  then 'CRITICAL: a coding suggestion table has RLS disabled'
 when has_table_privilege('authenticated', to_regclass('public.card_coding_suggestions'), 'INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('authenticated', to_regclass('public.card_coding_preparation_runs'), 'INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('anon', to_regclass('public.card_coding_suggestions'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('anon', to_regclass('public.card_coding_preparation_runs'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  then 'CRITICAL: coding suggestions are client-writable; they may only be written by record_card_coding_suggestions'
 when has_function_privilege('authenticated', to_regprocedure('public.record_card_coding_suggestions(uuid,jsonb,boolean)'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.record_card_coding_suggestions(uuid,jsonb,boolean)'), 'EXECUTE')
   or has_function_privilege('authenticated', to_regprocedure('public.card_coding_input_hashes(uuid,uuid[])'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.card_coding_input_hashes(uuid,uuid[])'), 'EXECUTE')
  then 'CRITICAL: the service-role suggestion writer is reachable from the browser'
 when has_function_privilege('anon', to_regprocedure('public.accept_card_coding_suggestions(uuid[])'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.dismiss_card_coding_suggestions(uuid[])'), 'EXECUTE')
  then 'CRITICAL: anon can accept or dismiss coding suggestions'
 when pg_get_functiondef(to_regprocedure('public.accept_card_coding_suggestions(uuid[])')) not like '%public.apply_card_coding(%'
   or pg_get_functiondef(to_regprocedure('public.accept_card_coding_suggestions(uuid[])')) not like '%card_coding_input_hash(v_t) <> v_g.input_hash%'
  then 'CRITICAL: accepting a suggestion no longer re-checks its facts or no longer writes through apply_card_coding'
 when not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'card_coding_suggestions_live')
  then 'CRITICAL: nothing stops two live suggestions for one transaction'
 else 'ok' end as status;

-- Background coding preparation (20260923130000). Preparation runs without a
-- browser: after each bank feed sync and nightly. Which rows need preparing is
-- DERIVED (card_coding_needs_preparation), claims stop two workers paying for
-- the same rows, and the scheduler's functions are service-role only -- a
-- browser that could call next_card_coding_work or claim rows could starve or
-- steer another company's preparation.
select 'Background coding preparation' as check_name,
 case when to_regclass('public.card_coding_preparation_claims') is null
   or to_regprocedure('public.next_card_coding_work(uuid,uuid,integer)') is null
   or to_regprocedure('public.card_coding_needs_preparation(public.card_transactions,public.card_import_batches,public.card_sources)') is null
  then 'MISSING: background coding preparation migration (20260923130000)'
 when not (select relrowsecurity from pg_class where oid = to_regclass('public.card_coding_preparation_claims'))
   or has_table_privilege('authenticated', to_regclass('public.card_coding_preparation_claims'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('anon', to_regclass('public.card_coding_preparation_claims'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  then 'CRITICAL: coding preparation claims are reachable from the browser'
 when has_function_privilege('authenticated', to_regprocedure('public.next_card_coding_work(uuid,uuid,integer)'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.next_card_coding_work(uuid,uuid,integer)'), 'EXECUTE')
   or has_function_privilege('authenticated', to_regprocedure('public.claim_card_coding_preparation(uuid,uuid[],uuid,integer)'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.claim_card_coding_preparation(uuid,uuid[],uuid,integer)'), 'EXECUTE')
   or has_function_privilege('authenticated', to_regprocedure('public.release_card_coding_preparation(uuid)'), 'EXECUTE')
   or has_function_privilege('authenticated', to_regprocedure('public.close_interrupted_card_coding_runs()'), 'EXECUTE')
  then 'CRITICAL: a scheduler-only preparation function is callable from the browser'
 -- The view and the scheduler must share one definition of stale.
 when pg_get_viewdef('public.card_coding_suggestions_v'::regclass) not like '%card_coding_suggestion_stale_reason%'
  then 'STALE: the suggestions view no longer reads card_coding_suggestion_stale_reason; apply 20260923130000'
 -- A retired location must read as stale, or a suggestion naming it stays on
 -- screen as ready, fails when used, and is never replaced.
 when pg_get_functiondef(to_regprocedure('public.card_coding_suggestion_stale_reason(public.card_coding_suggestions,public.card_transactions,public.card_sources)')) not like '%location_unavailable%'
  then 'STALE: a suggestion naming a retired location is not treated as stale; apply 20260923130000'
 else 'ok' end as status;

-- Coding evidence and saved rules (20260923140000). History is matched per
-- merchant BEFORE it is capped, and a row a saved rule codes is never sent to
-- the model. Both functions read every company's rows as service role with an
-- explicit company filter, so they must never be callable from a browser; and
-- the scheduler must know about rules, or it pays for questions a rule
-- already answers on every sync.
select 'Coding evidence and saved rules' as check_name,
 case when to_regprocedure('public.card_coding_history_evidence(uuid,uuid,jsonb,integer,uuid[])') is null
   or to_regprocedure('public.card_coding_rule_match(public.card_transactions,public.card_sources)') is null
   or to_regprocedure('public.card_coding_rule_answered(uuid,uuid[])') is null
  then 'MISSING: coding evidence and saved rules migration (20260923140000)'
 when has_function_privilege('authenticated', to_regprocedure('public.card_coding_history_evidence(uuid,uuid,jsonb,integer,uuid[])'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.card_coding_history_evidence(uuid,uuid,jsonb,integer,uuid[])'), 'EXECUTE')
   or has_function_privilege('authenticated', to_regprocedure('public.card_coding_rule_answered(uuid,uuid[])'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.card_coding_rule_answered(uuid,uuid[])'), 'EXECUTE')
  then 'CRITICAL: a service-only coding evidence function is callable from the browser'
 when pg_get_functiondef(to_regprocedure('public.card_coding_needs_preparation(public.card_transactions,public.card_import_batches,public.card_sources)')) not like '%rule_applies%'
  then 'STALE: background preparation does not skip rows a saved rule answers; apply 20260923140000'
 else 'ok' end as status;

-- Hand-entered days for a Plaid-fed account (20261103070000). A missing apply
-- here is silent in the worst way: the import button is simply refused, and
-- the account that needs it is by definition one nobody is watching.
select case
 when to_regprocedure('public.plaid_import_manual_days(uuid,jsonb)') is null
   or not exists (select 1 from information_schema.columns
     where table_schema='public' and table_name='card_transactions' and column_name='manual_entered_at')
  then 'MISSING: hand-entered feed days migration (20261103070000)'
 when has_function_privilege('anon', to_regprocedure('public.plaid_import_manual_days(uuid,jsonb)'), 'EXECUTE')
  then 'CRITICAL: hand-entered feed days can be created without signing in'
 when not exists (select 1 from pg_constraint where conname='card_transactions_origin_check'
   and pg_get_constraintdef(oid) like '%manual%')
  then 'STALE: card_transactions still refuses the manual origin; apply 20261103070000'
 when pg_get_functiondef(to_regprocedure('public.plaid_project_transaction(uuid,jsonb,boolean)')) not like '%claimed_manual_entry%'
  then 'STALE: the feed does not claim hand-entered rows, so a delivered day would duplicate; apply 20261103070000'
 when pg_get_functiondef(to_regprocedure('public.plaid_guard_transaction()')) not like '%Hand-entered feed days are server-owned%'
  then 'STALE: the row guard still lets a browser invent a hand-entered day; apply 20261103070000'
 when not exists (select 1 from information_schema.columns
   where table_schema='public' and table_name='card_transactions' and column_name='claimed_external_transaction_id')
   or not exists (select 1 from pg_class where relname='uq_plaid_claimed_identity' and relkind='i')
  then 'STALE: a hand-entered row posted into the books cannot record which provider transaction it stands for, so every redelivery of it would raise a new exception; apply 20261103070000'
 when pg_get_functiondef(to_regprocedure('public.silo_ledger_blocker(uuid)')) not like '%''plaid'', ''manual''%'
  then 'STALE: the daily ledger still judges only delivered rows, so a hand-entered row could reach QuickBooks with no accounting treatment; apply 20261103070000'
 else 'ok' end as status;

-- Clearing pending rows an abandoned feed will never retire (20261103200000).
-- Without it the only way to remove one is a hand-written DELETE, and a
-- company that cannot reach the database cannot clear them at all -- which
-- also makes typing the missing days in unsafe, since the bank's eventual
-- post would land on the orphaned row instead of the hand-entered one.
select case
  when to_regprocedure('public.plaid_discard_stale_pending(uuid,text[])') is null
   then 'MISSING: clear-stale-pending migration (20261103200000)'
 when has_function_privilege('anon', to_regprocedure('public.plaid_discard_stale_pending(uuid,text[])'), 'EXECUTE')
  then 'CRITICAL: bank rows can be deleted without signing in'
 when pg_get_functiondef(to_regprocedure('public.plaid_discard_stale_pending(uuid,text[])')) not like '%still delivering%'
  then 'STALE: clearing no longer refuses while the feed is delivering; apply 20261103200000'
 else 'ok' end as status;

-- ── End of Plaid fixture checks ─────────────────────────────────────────────
-- scripts/tests/plaid-bank-feed-database.test.mjs executes every check from
-- the "Plaid ingestion" marker up to this line, and nothing below it. Checks
-- below this line test schema the Plaid fixture does not build (it would
-- report MISSING for them), so they are covered by their own database suites.
-- Keep this line exactly as written: the test locates it by text.

-- Below the marker ON PURPOSE: the Plaid fixture does not apply 20261113200000,
-- so these would report MISSING there and turn the finance-database job red on
-- every push to main -- the trap the note above this marker describes.

-- 20261113200000: the journal -> source drill-down a connected AI reconciles
-- with. Both views are security_invoker (RLS is the boundary; a definer
-- wrapper here would hand one company's ledger to another), neither is
-- writable by a client, and each report carries all of its tie-outs.
with expected(name) as (values ('accounting_journal_lines_v'),('accounting_journal_sources_v'),
                               ('accounting_ledger_v'))
select e.name as journal_drilldown_view,
 case when c.oid is null then 'MISSING: journal drill-down migration 20261113200000'
 when not (c.reloptions @> array['security_invoker=true'])
   then 'CRITICAL: journal drill-down view is not security_invoker -- it would cross tenants'
 when has_table_privilege('anon',c.oid,'SELECT')
   then 'CRITICAL: journal drill-down view readable by anon'
 when not has_table_privilege('authenticated',c.oid,'SELECT')
   then 'BROKEN: journal drill-down view not readable by authenticated'
 when has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE')
   then 'CRITICAL: journal drill-down view is writable'
 else 'ok' end as status
 from expected e left join pg_class c
   on c.relname=e.name and c.relnamespace='public'::regnamespace;
select 'Journal drill-down report tie-outs' as check_name,
 case when not exists(select 1 from public.silo_chat_saved_reports
   where id='c7000000-0000-4000-a000-000000000004' and source='system' and archived_at is null)
   then 'MISSING: Journal entries and their sources report'
 when (select count(*) from public.silo_report_tieouts
        where report_id='c7000000-0000-4000-a000-000000000004' and enabled) <> 2
   then 'BROKEN: the journal drill-down report lost a tie-out'
 when exists (select 1 from public.silo_chat_saved_reports r, unnest(r.queries_run) q
               where r.id='c7000000-0000-4000-a000-000000000004' and q ~ '_mv\M')
   then 'BROKEN: the journal drill-down report reads a materialized view, which has no RLS'
 when exists (select 1 from public.silo_chat_saved_reports r
                join public.silo_report_tieouts t on t.report_id=r.id
               where r.id='c7000000-0000-4000-a000-000000000004' and t.enabled
                 and t.check_sql not like '%' || md5(r.queries_run::text || r.parameters::text) || '%')
   then 'BROKEN: the journal drill-down report tie-outs guard the previous definition, so report-tieouts-nightly reads NO DATA'
 else 'ok' end as status;
-- The continuous ledger's own report. Its four checks are what make the
-- natural-sign conversion and the cut-over rule safe to rely on, so losing
-- one is losing the proof, not just a check.
select 'General ledger by month tie-outs' as check_name,
 case when not exists(select 1 from public.silo_chat_saved_reports
   where id='c7000000-0000-4000-a000-000000000005' and source='system' and archived_at is null)
   then 'MISSING: General ledger by month report'
 when (select count(*) from public.silo_report_tieouts
        where report_id='c7000000-0000-4000-a000-000000000005' and enabled) <> 4
   then 'BROKEN: the general ledger report lost a tie-out'
 when exists (select 1 from public.silo_chat_saved_reports r, unnest(r.queries_run) q
               where r.id='c7000000-0000-4000-a000-000000000005' and q ~ '_mv\M')
   then 'BROKEN: the general ledger report reads a materialized view, which has no RLS'
 when exists (select 1 from public.silo_chat_saved_reports r
                join public.silo_report_tieouts t on t.report_id=r.id
               where r.id='c7000000-0000-4000-a000-000000000005' and t.enabled
                 and t.check_sql not like '%' || md5(r.queries_run::text || r.parameters::text) || '%')
   then 'BROKEN: the general ledger report tie-outs guard the previous definition, so report-tieouts-nightly reads NO DATA'
 else 'ok' end as status;
-- The cut-over must stay DERIVED. A literal date, or a company id used to
-- pick one, is the project's one standing rule broken in the worst place:
-- every other tenant's ledger would then hinge on one company's calendar.
-- to_regclass, never ::regclass: a regclass cast is resolved when the
-- statement is PARSED, so it aborts this whole script on a database where
-- the view is absent instead of reporting MISSING -- which is exactly the
-- database this check exists for.
with def as (select pg_get_viewdef(to_regclass('public.accounting_ledger_v'), true) as d)
select 'Ledger cut-over is derived, not hardcoded' as check_name,
 case when (select d from def) is null
   then 'MISSING: accounting_ledger_v'
 when (select d from def) ~ '''[0-9]{4}-[0-9]{2}-[0-9]{2}'''
   then 'CRITICAL: accounting_ledger_v has a hardcoded cut-over date'
 when (select d from def) ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
   then 'CRITICAL: accounting_ledger_v names a company id'
 when (select d from def) not like '%active_company_id()%'
   then 'BROKEN: accounting_ledger_v does not scope its settings read by company'
 else 'ok' end as status;
-- 20261125140000: a day of history imported more than once is counted ONCE.
-- Imports are immutable, so a re-import leaves both copies in the table; the
-- view must pick the newest import per day, and the tie-out that compares
-- raw lines with the ledger must apply the same rule or it reads red on a
-- correct ledger.
with def as (select pg_get_viewdef(to_regclass('public.accounting_ledger_v'), true) as d)
select 'Ledger counts each imported day once' as check_name,
 case when (select d from def) is null
   then 'MISSING: accounting_ledger_v'
 when (select d from def) not like '%qbo_history_imports%'
   or (select d from def) not like '%period_start%'
   or (select d from def) not like '%qbo_connection_id%'
   then 'BROKEN: accounting_ledger_v sums every import of a period -- run 20261125140000_ledger_history_one_import_per_day.sql'
 when exists (select 1 from public.silo_report_tieouts t
               where t.report_id='c7000000-0000-4000-a000-000000000005' and t.enabled
                 and t.name='No imported history is hidden by the cut-over'
                 and t.check_sql not like '%qbo_history_imports%')
   then 'BROKEN: the cut-over tie-out still counts every import -- run 20261125140000_ledger_history_one_import_per_day.sql'
 else 'ok' end as status;


-- ── Card import approval: entity KIND on AR/AP lines (20261007180000) ──────
-- QuickBooks rejects a payable line whose entity is a customer (and the
-- reverse) at POST time; approval refuses it first so an approved entry
-- always posts.
select
  case
    when not exists (select 1 from pg_proc where proname = 'approve_card_import_batch'
                       and prosrc like '%Payable lines need a vendor and receivable lines need a customer%')
      then 'MISSING — run 20261007180000_card_import_entity_kind_on_approve.sql'
    when not exists (select 1 from pg_proc where proname = 'approve_card_import_batch'
                       and prosrc like '%card_coding_effective_lines%'
                       and prosrc like '%does not total its own amount%')
      then 'CRITICAL — approve_card_import_batch lost the split-line checks (replaced from an older copy?)'
    when has_function_privilege('anon', 'public.approve_card_import_batch(uuid)', 'execute')
      then 'CRITICAL — anon can execute approve_card_import_batch()'
    else 'ok'
  end as card_import_entity_kind;


-- AI credit billing (20261001120000). The ledger a tenant's balance is
-- charged against: closed to clients (no table read, no metering or grant
-- RPC), append-only, and RECONCILED -- the balances and open holds must equal
-- the ledger and the open reservations. Pricing is configured out of the
-- repo; its absence is not an error here (the feature is then `off`).
select 'AI credit ledger' as check_name,
 case when to_regclass('public.ai_credit_ledger') is null
   or to_regclass('public.ai_credit_accounts') is null
   or to_regclass('public.ai_credit_reservations') is null
   or to_regclass('public.ai_credit_included_grants') is null
   or to_regprocedure('public.ai_credit_summary()') is null
   or to_regprocedure('public.ai_credit_reconcile(uuid)') is null
  then 'MISSING: run 20261001120000_ai_credit_billing.sql'
 when exists (select 1 from unnest(array['ai_credit_ledger','ai_credit_accounts','ai_credit_reservations',
                                         'ai_credit_included_grants','ai_provider_rates','ai_billing_settings']) t
               where has_table_privilege('authenticated', to_regclass('public.' || t), 'SELECT,INSERT,UPDATE,DELETE')
                  or has_table_privilege('anon', to_regclass('public.' || t), 'SELECT,INSERT,UPDATE,DELETE'))
  then 'CRITICAL: an AI credit table or private pricing is reachable from the browser'
 when exists (select 1 from unnest(array[
     'ai_credit_open(uuid,uuid,uuid,text,text,bigint,bigint,integer,integer,text)',
     'ai_credit_step(uuid,jsonb,bigint,bigint,integer)',
     'ai_credit_settle(uuid,jsonb,text,text)',
     'ai_credit_sweep(uuid,interval)',
     'ai_credit_add(uuid,text,bigint,text,text,text,text,text,text,text,timestamptz,timestamptz)',
     'ai_credit_grant_included(uuid,jsonb)',
     'ai_credit_grant_purchase(uuid,jsonb)',
     'ai_credit_reconcile(uuid)',
     'ai_credit_expire_included(uuid,timestamptz)',
     'ai_credit_take_included(uuid,bigint)']) f
   where has_function_privilege('authenticated', to_regprocedure('public.' || f), 'EXECUTE')
      or has_function_privilege('anon', to_regprocedure('public.' || f), 'EXECUTE'))
  then 'CRITICAL: an AI credit metering or grant function is callable from the browser (a browser could settle its own request at zero)'
 when has_function_privilege('anon', to_regprocedure('public.ai_credit_summary()'), 'EXECUTE')
  then 'CRITICAL: ai_credit_summary() is callable by anon'
 when not exists (select 1 from pg_trigger where tgname = 'trg_ai_credit_ledger_append_only'
                    and tgrelid = to_regclass('public.ai_credit_ledger'))
  then 'CRITICAL: the AI credit ledger is no longer append-only'
 when not exists (select 1 from pg_constraint where conname = 'ai_credit_never_overheld')
  then 'CRITICAL: an AI credit account can be held beyond its balance'
 when not exists (select 1 from pg_trigger where tgname = 'trg_ai_credit_packs_frozen'
                    and tgrelid = to_regclass('public.ai_credit_packs'))
   or not exists (select 1 from pg_trigger where tgname = 'trg_billing_plans_allowance_frozen'
                    and tgrelid = to_regclass('public.billing_plans'))
  then 'CRITICAL: a sold top-up pack or plan allowance can be edited after sale (a delayed webhook would grant different terms)'
 -- Evaluated only once the objects exist (query_to_xml defers the parse).
 when (xpath('/row/n/text()', query_to_xml(
         'select count(*) as n from public.ai_credit_reconcile() where not ok', false, true, '')))[1]::text <> '0'
  then 'CRITICAL: AI credit balances do not reconcile with the ledger -- select * from ai_credit_reconcile() where not ok'
 else 'ok' end as status;

-- =============================================================================
-- Two-step login enforced by the server (20261014000000)
-- =============================================================================
-- An account with a verified authenticator factor must not reach data with a
-- password-only (aal1) session. The Data API is gated by a PostgREST
-- pre-request hook (one choke point for tables, views and SECURITY DEFINER
-- RPCs), Storage by a restrictive policy. If either is gone, an enrolled
-- user's password alone reads everything RLS allows them.
select 'Two-step login enforced by the server' as check_name,
 case when to_regprocedure('public.silo_check_request()') is null
   or to_regprocedure('public.mfa_session_satisfied()') is null
  then 'MISSING: run 20261014000000_mfa_enforcement.sql'
 when not exists (select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
                  where r.rolname = 'authenticator'
                    and 'pgrst.db_pre_request=public.silo_check_request' = any (s.setconfig))
  then 'CRITICAL: the Data API two-step hook is off -- an enrolled user''s password alone reads every table and RPC. Fix: alter role authenticator set pgrst.db_pre_request = ''public.silo_check_request''; notify pgrst, ''reload config'';'
 when not exists (select 1 from pg_policy
                  where polrelid = to_regclass('storage.objects') and polname = 'mfa_session_required'
                    and not polpermissive
                    and pg_get_expr(polqual, polrelid) ~ 'mfa_session_satisfied'
                    and pg_get_expr(polwithcheck, polrelid) ~ 'mfa_session_satisfied')
  then 'CRITICAL: storage.objects has no restrictive two-step policy -- an enrolled user''s password alone reads and writes files'
 when pg_get_functiondef(to_regprocedure('public.mfa_session_satisfied()')) !~ '''aal2'''
   or pg_get_functiondef(to_regprocedure('public.mfa_session_satisfied()')) !~ 'status = ''verified'''
   or pg_get_functiondef(to_regprocedure('public.silo_check_request()')) !~ 'mfa_session_satisfied\(\)'
  then 'CRITICAL: the two-step check no longer requires aal2 for a verified factor'
 when pg_get_functiondef(to_regprocedure('public.silo_check_request()')) !~ '''headers'''
  then 'CRITICAL: silo_check_request() raises without the headers PostgREST requires -- an enrolled user gets HTTP 500, not 403 mfa_required'
 else 'ok' end as status;

-- =============================================================================
-- Shopify order facts keyed per company (20261013220000)
-- =============================================================================
-- A company-less unique key on any of the four order-fact tables means a
-- second company's sync of a store MOVES the first company's rows into its
-- own tenant. shopify_order_facts_keyed_by_company() is also what the sync's
-- tenant guard reads to decide whether to stand aside, so it must stay
-- service-role only and must stay in step with the keys.
select 'Shopify order facts keyed per company' as check_name,
 case when to_regprocedure('public.shopify_order_facts_keyed_by_company()') is null
  then 'MISSING: run 20261013220000_shopify_order_facts_per_company.sql'
 when exists (select 1 from pg_index i
   where i.indrelid in (to_regclass('public.shopify_orders'), to_regclass('public.shopify_order_lines'),
                        to_regclass('public.shopify_draft_orders'), to_regclass('public.shopify_payouts'))
     and i.indisunique and not i.indisprimary
     and not exists (select 1 from pg_attribute a
       where a.attrelid = i.indrelid and a.attname = 'company_entity_id' and a.attnum = any (i.indkey)))
  then 'CRITICAL: a Shopify order-fact table has a unique key without company_entity_id -- a second company syncing the same store would move the first one''s orders'
 -- query_to_xml defers the parse, so this file still runs before the function exists.
 when (xpath('/row/v/text()', query_to_xml(
         'select public.shopify_order_facts_keyed_by_company() as v', false, true, '')))[1]::text <> 'true'
  then 'CRITICAL: a per-company Shopify order-fact key is missing -- re-run 20261013220000 (the sync is falling back to the old key and the tenant guard is back on)'
 when has_function_privilege('authenticated', to_regprocedure('public.shopify_order_facts_keyed_by_company()'), 'EXECUTE')
   or has_function_privilege('anon', to_regprocedure('public.shopify_order_facts_keyed_by_company()'), 'EXECUTE')
  then 'CRITICAL: shopify_order_facts_keyed_by_company() is callable from the browser'
 else 'ok' end as status;

-- =============================================================================
-- First-connect auto sync: the bootstrap queue (20261013060000)
-- =============================================================================
-- What each branch is guarding, in the order it would hurt:
--  * the queue names every connection a tenant has, so a browser grant for
--    anon, or a missing company filter, discloses one tenant's integrations to
--    another;
--  * claim_integration_bootstrap_jobs() must not be client-callable -- a
--    browser that could claim a job would take work the drainer then never
--    does, and the import would silently never happen;
--  * the lease predicate and the attempt cap inside that function are what
--    stop two drainers paying twice for the same API calls and what stop a
--    dead credential being retried every fifteen minutes for ever;
--  * the partial unique index is what makes a double-click or a reconnect one
--    import rather than two.
select 'Integration bootstrap queue' as check_name,
 case when to_regclass('public.integration_bootstrap_jobs') is null
   or to_regprocedure('public.claim_integration_bootstrap_jobs(integer,integer,integer)') is null
  then 'MISSING: run 20261013060000_integration_bootstrap_jobs.sql'
 when not (select relrowsecurity from pg_class where oid = to_regclass('public.integration_bootstrap_jobs'))
  then 'CRITICAL: RLS is off on integration_bootstrap_jobs -- every tenant can read every other tenant''s connections'
 when has_table_privilege('anon', to_regclass('public.integration_bootstrap_jobs'), 'SELECT')
  then 'CRITICAL: anon holds a grant on integration_bootstrap_jobs'
 when has_function_privilege('authenticated',
        to_regprocedure('public.claim_integration_bootstrap_jobs(integer,integer,integer)'), 'EXECUTE')
   or has_function_privilege('anon',
        to_regprocedure('public.claim_integration_bootstrap_jobs(integer,integer,integer)'), 'EXECUTE')
  then 'CRITICAL: claim_integration_bootstrap_jobs() is callable from the browser -- a claimed job is work no drainer will do'
 when pg_get_functiondef(to_regprocedure('public.claim_integration_bootstrap_jobs(integer,integer,integer)'))
        !~ 'lease_until is null or c\.lease_until < now\(\)'
  then 'CRITICAL: the bootstrap claim no longer honours the lease -- two drainers would run the same first sync and pay twice'
 when pg_get_functiondef(to_regprocedure('public.claim_integration_bootstrap_jobs(integer,integer,integer)'))
        !~ 'attempts < greatest'
  then 'CRITICAL: the bootstrap claim no longer caps attempts -- a dead credential is retried for ever, each attempt a paid API call'
 when pg_get_functiondef(to_regprocedure('public.claim_integration_bootstrap_jobs(integer,integer,integer)'))
        !~ 'for update skip locked'
  then 'CRITICAL: the bootstrap claim no longer locks the rows it selects -- two simultaneous drainers can pick the same job'
 when not exists (
   select 1 from pg_policy p
   where p.polrelid = to_regclass('public.integration_bootstrap_jobs')
     and p.polcmd = 'a'
     and pg_get_expr(p.polwithcheck, p.polrelid) ~ 'active_company_id'
     and pg_get_expr(p.polwithcheck, p.polrelid) ~ 'is_admin_user')
  then 'CRITICAL: anyone signed in can queue a sync, or queue it into another company'
 when not exists (
   select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
   where i.indrelid = to_regclass('public.integration_bootstrap_jobs')
     and i.indisunique
     and c.relname = 'integration_bootstrap_jobs_open_uniq')
  then 'CRITICAL: the one-open-job-per-connection index is gone -- a double-click queues two 60-day imports'
 -- 20261204143000. Without the column the page silently loses every progress
 -- bar; without the generalised reservation every provider but Meta is back
 -- to waiting for the quarter-hour cron, which is what this fixed.
 when not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'integration_bootstrap_jobs'
                    and column_name = 'progress')
  then 'MISSING: run 20261204143000_bootstrap_progress_and_any_provider_dispatch.sql -- first-connect progress bars have no column to read'
 when to_regprocedure('public.reserve_bootstrap_dispatch(uuid)') is null
  then 'MISSING: reserve_bootstrap_dispatch(uuid) -- a connect cannot start its own first import'
 -- Each provider's own connection table has to appear in the body, or that
 -- provider cannot reserve a dispatch and is back to waiting for the cron.
 -- (Testing for the Meta literal instead would not work: Meta's own
 -- ad_sync_leases clause names it, and legitimately.)
 when pg_get_functiondef(to_regprocedure('public.reserve_bootstrap_dispatch(uuid)')) !~ 'shopify_connections'
   or pg_get_functiondef(to_regprocedure('public.reserve_bootstrap_dispatch(uuid)')) !~ 'klaviyo_connections'
   or pg_get_functiondef(to_regprocedure('public.reserve_bootstrap_dispatch(uuid)')) !~ 'redo_connections'
   or pg_get_functiondef(to_regprocedure('public.reserve_bootstrap_dispatch(uuid)')) !~ 'ad_platform_connections'
  then 'DEGRADED: reserve_bootstrap_dispatch() no longer covers every provider -- the ones it dropped wait for the */15 cron (an Amazon connect waited 2h14m on 2026-12-04)'
 when pg_get_functiondef(to_regprocedure('public.reserve_bootstrap_dispatch(uuid)')) !~ 'interval ''2 minutes'''
  then 'CRITICAL: the dispatch throttle is gone -- two tabs, or a retried request, each spend a GitHub Actions runner'
 when pg_get_functiondef(to_regprocedure('public.reserve_bootstrap_dispatch(uuid)')) !~ 'sync_enabled = true'
  then 'CRITICAL: a dispatch no longer requires the connection to be live and sync-enabled -- a runner is spent on a job the drainer cancels on sight'
 when has_function_privilege('authenticated',
        to_regprocedure('public.reserve_bootstrap_dispatch(uuid)'), 'EXECUTE')
   or has_function_privilege('anon',
        to_regprocedure('public.reserve_bootstrap_dispatch(uuid)'), 'EXECUTE')
  then 'CRITICAL: reserve_bootstrap_dispatch() is callable from the browser -- anyone signed in could spend GitHub Actions runners'
 else 'ok' end as status;

-- ── Scheduled report CSV email (20261013180000) ───────────────────────
-- Four things, each one a way this feature fails SILENTLY rather than loudly:
-- the tables missing (the tab just says "not enabled"); RLS off on a table
-- holding recipient lists; a policy that stopped scoping to the active
-- company, which is a cross-tenant read of another workspace's schedules; and
-- the recipient resolver -- a SECURITY DEFINER function with row_security off
-- -- becoming callable by anon, which would hand out staff email addresses to
-- anyone holding a schedule id.
select 'Scheduled report CSV email' as check_name,
  case
    when not exists (select 1 from information_schema.tables
                     where table_schema = 'public' and table_name = 'report_email_schedules')
      then 'MISSING — run 20261013180000_report_email_schedules.sql'
    when exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname in ('report_email_schedules', 'report_email_subscriptions', 'report_email_runs')
        and not c.relrowsecurity)
      then 'CRITICAL — row level security is OFF on a report email table; every workspace can read every other workspace''s schedules and recipient lists'
    when (select count(*) from pg_policies
          where schemaname = 'public' and tablename = 'report_email_schedules'
            -- coalesce BOTH: an INSERT policy has a null qual, so
            -- `qual || with_check` is null and the policy did not count --
            -- the check read CRITICAL on a correct database (production,
            -- 2026-10-14: 3 counted, 4 present).
            and coalesce(qual, '') || coalesce(with_check, '') like '%active_company_id()%') < 4
      then 'CRITICAL — a report_email_schedules policy no longer scopes to active_company_id(); expected all four (select/insert/update/delete) to carry it'
    when exists (select 1 from information_schema.routine_privileges
                 where routine_schema = 'public'
                   and routine_name in ('resolve_report_email_recipients',
                                        'pause_all_report_email_schedules',
                                        'duplicate_report_email_schedule')
                   and grantee = 'anon')
      then 'CRITICAL — anon can EXECUTE a report email RPC. Run: revoke all on function public.resolve_report_email_recipients(uuid) from public, anon;'
    when not exists (select 1 from information_schema.views
                     where table_schema = 'public' and table_name = 'report_email_schedules_v')
      then 'MISSING — report_email_schedules_v is gone; the Scheduled email tab reads it'
    -- The resolver is the ONLY recipient path, so a replacement that dropped
    -- the 'email' branch would silently stop every outside recipient without
    -- failing a run: the schedule keeps its addresses and the mail just never
    -- reaches them.
    when (select pg_get_functiondef(p.oid) from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'resolve_report_email_recipients'
          limit 1) not like '%v_kind = ''email''%'
      then 'MISSING — resolve_report_email_recipients() has no ''email'' branch; run 20261014060000_report_email_external_recipients.sql, or outside recipients are silently dropped'
    -- 20261120040000 completes the 4x2 cadence matrix, which is what lets the
    -- schedule panel offer "how often" and "what time" as two controls. Without
    -- it the panel's 6:00 weekday option is refused by the CHECK at save time
    -- and the person is told a database update is pending -- fail-soft, but the
    -- feature is half there, so say so here rather than leaving it to a report
    -- nobody can schedule.
    when (select pg_get_constraintdef(oid) from pg_constraint
          where conname = 'report_email_schedules_cadence_preset_check'
          limit 1) not like '%weekdays_0600%'
      then 'MISSING — the cadence CHECK still allows only the original four presets; run 20261120040000_report_email_cadence_matrix.sql, or half the delivery times the schedule panel offers are refused on save'
    -- 20261202190000. The runner claims a due row by advancing next_run_at
    -- BEFORE it delivers, so without the failure counter a failed send
    -- forfeits its slot outright -- a whole month, on a monthly schedule, with
    -- nothing sent and nothing said. The retry is what turns that claim back
    -- into a lease, and the column is where its bound is kept.
    when not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'report_email_schedules'
                       and column_name = 'consecutive_failures')
      then 'MISSING — report_email_schedules.consecutive_failures is gone; run 20261202190000_report_email_retry_and_tag_index.sql, or a failed send is skipped to the next slot instead of retried'
    when not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'report_email_schedules_v'
                       and column_name = 'consecutive_failures')
      then 'MISSING — report_email_schedules_v predates the retry column; it selects s.*, which a view stores expanded, so it must be rebuilt (20261202190000) rather than replaced'
    else 'ok'
  end as status;

-- ---------------------------------------------------------------------------
-- Order tag index (migration 20261202190000)
--
-- `where tags = '<tag>'` over shopify_orders is an ordinary reporting shape
-- (one customer's wholesale orders, one campaign's orders). Without this index
-- it is a sequential scan of the whole orders table, which is past the 8s the
-- `authenticated` role allows once the table is large and the cache is cold --
-- and a scheduled 7am send competes with the nightly sync for exactly that
-- cache. That is what failed December's delivery on 2026-12-02.
-- ---------------------------------------------------------------------------
select 'Order tag index' as check_name,
  case
    when not exists (select 1 from pg_indexes
                     where schemaname = 'public' and tablename = 'shopify_orders'
                       and indexname = 'shopify_orders_co_tags_idx')
      then 'MISSING — run 20261202190000_report_email_retry_and_tag_index.sql; a tag-filtered order report falls back to a full table scan and times out'
    else 'ok'
  end as status;

-- ---------------------------------------------------------------------------
-- Report location filter (migrations 20261014080000, 20261014090000)
--
-- The choices view and the two reports that declare the parameter. A report
-- declaring {{location}} whose view is missing errors on every run with an
-- undeclared-token message that names the wrong culprit, and a report whose
-- parameter was dropped while the SQL still carries the token fails the same
-- way -- so both halves are checked, not just the view's existence.
-- ---------------------------------------------------------------------------
select 'Report location filter' as check_name,
  case
    when not exists (select 1 from information_schema.views
                     where table_schema = 'public' and table_name = 'silo_report_locations_v')
      then 'MISSING — silo_report_locations_v is gone; a location slicer has no choices to offer. Run 20261014080000_report_location_filter.sql'
    -- security_invoker is the tenant boundary here: the view has no company
    -- filter of its own and MUST NOT grow one, it relies on RLS through
    -- locations and sales_by_day.
    when not exists (select 1 from pg_class
                     where relname = 'silo_report_locations_v'
                       and 'security_invoker=true' = any(reloptions))
      then 'CRITICAL — silo_report_locations_v is not security_invoker; it has no company filter of its own, so every workspace would see every other workspace''s locations'
    when exists (select 1 from information_schema.table_privileges
                 where table_schema = 'public' and table_name = 'silo_report_locations_v'
                   and grantee = 'anon')
      then 'CRITICAL — anon can read silo_report_locations_v. Run: revoke all on public.silo_report_locations_v from anon;'
    -- The token and the declaration have to move together, in both reports.
    when exists (
      select 1 from public.silo_chat_saved_reports r
       where r.id in ('5110de50-0000-4000-a000-000000000003',
                      '5110de50-0000-4000-a000-000000000002')
         and (exists (select 1 from unnest(r.queries_run) q where q like '%{{location}}%'))
            <> (r.parameters::jsonb @> '[{"key": "location"}]'::jsonb))
      then 'BROKEN — a SILO report uses {{location}} without declaring it, or declares it without using it; every run of that report errors. Run 20261014090000_report_location_parameter.sql'
    -- The fallback branch MUST be driven from `entities` through a LATERAL.
    -- Written the other way round -- scanning sales_by_day and excluding
    -- catalogued companies with `not exists` -- it reads 1.19M rows and takes
    -- 16s under RLS, where `authenticated` is capped at 8s, so the dropdown
    -- silently offers nothing. 20261014180000 is that rewrite.
    when (select pg_get_viewdef('public.silo_report_locations_v'::regclass)) not ilike '%lateral%'
      then 'BROKEN — silo_report_locations_v scans sales_by_day for every company, which exceeds the browser''s 8s timeout and leaves every location slicer empty. Run 20261014180000_report_location_filter_speed.sql'
    -- A tie-out whose report has changed reports NO DATA rather than a stale
    -- pass, which is correct but means the nightly run goes amber until the
    -- check is regenerated. 20261014090000 does that; this catches the case
    -- where the report migration ran and the tie-out half did not.
    when exists (
      select 1 from public.silo_chat_saved_reports r
        join public.silo_report_tieouts t on t.report_id = r.id
       where r.id in ('5110de50-0000-4000-a000-000000000003',
                      '5110de50-0000-4000-a000-000000000002')
         and t.enabled
         and t.check_sql not like '%' || md5(r.queries_run::text || r.parameters::text) || '%')
      then 'BROKEN — a location-filtered report''s tie-out still guards the previous definition, so report-tieouts-nightly will read NO DATA. Re-run the tie-out block of 20261014090000_report_location_parameter.sql'
    else 'ok'
  end as status;

-- Report channel filter (20261021200000). Same two halves as the location
-- filter above: the choices view, and the one report that declares
-- {{channel}}. A report carrying the token without the declaration (or the
-- other way round) errors on every run with a message that names the wrong
-- culprit, so both are checked.
select 'Report channel filter' as check_name,
  case
    when not exists (select 1 from information_schema.views
                     where table_schema = 'public' and table_name = 'silo_report_channels_v')
      then 'MISSING — silo_report_channels_v is gone; a channel slicer has no choices to offer. Run 20261021200000_channel_report_units_and_slicer.sql'
    -- security_invoker is the tenant boundary here: the view has no company
    -- filter of its own and MUST NOT grow one, it relies on RLS through
    -- shopify_orders and shopify_channel_map.
    when not exists (select 1 from pg_class
                     where relname = 'silo_report_channels_v'
                       and 'security_invoker=true' = any(reloptions))
      then 'CRITICAL — silo_report_channels_v is not security_invoker; it has no company filter of its own, so every workspace would see every other workspace''s channels'
    when exists (select 1 from information_schema.table_privileges
                 where table_schema = 'public' and table_name = 'silo_report_channels_v'
                   and grantee = 'anon')
      then 'CRITICAL — anon can read silo_report_channels_v. Run: revoke all on public.silo_report_channels_v from anon;'
    -- Unbounded, the distinct scan reads every order the company ever took:
    -- 393k rows / 3.5s under RLS on Baseballism, against the browser's 8s
    -- cap, which leaves the dropdown silently empty.
    when (select pg_get_viewdef('public.silo_report_channels_v'::regclass)) not ilike '%interval%'
      then 'BROKEN — silo_report_channels_v scans every order a company ever took, which risks the browser''s 8s timeout and an empty channel slicer. Run 20261021200000_channel_report_units_and_slicer.sql'
    when exists (
      select 1 from public.silo_chat_saved_reports r
       where r.id = 'c3000000-0000-4000-a000-000000000003'
         and (exists (select 1 from unnest(r.queries_run) q where q like '%{{channel}}%'))
            <> (r.parameters::jsonb @> '[{"key": "channel"}]'::jsonb))
      then 'BROKEN — Sales by Channel uses {{channel}} without declaring it, or declares it without using it; every run of that report errors. Run 20261021200000_channel_report_units_and_slicer.sql'
    -- Units must come from a source that counts UNITS. line_item_count counts
    -- LINES, and understates every channel by a different amount. Two sources
    -- qualify: shopify_order_lines directly, or silo_orders_day_v, the daily
    -- rollup 20261204215000 repointed this report at -- whose `units` is summed
    -- from shopify_order_lines through (company, shop_domain, order_id), the
    -- same key the report used to join on per order (20261204214500).
    when not exists (select 1 from public.silo_chat_saved_reports r, unnest(r.queries_run) q
                     where r.id = 'c3000000-0000-4000-a000-000000000003'
                       and (q like '%shopify_order_lines%' or q like '%silo_orders_day_v%'))
      then 'STALE — Sales by Channel no longer reads shopify_order_lines, so its units column is missing or counting lines. Run 20261021200000_channel_report_units_and_slicer.sql'
    -- A tie-out whose report has changed reads NO DATA rather than passing
    -- stale: correct, but the nightly run goes amber until it is regenerated.
    when exists (
      select 1 from public.silo_chat_saved_reports r
        join public.silo_report_tieouts t on t.report_id = r.id
       where r.id = 'c3000000-0000-4000-a000-000000000003'
         and t.enabled
         and t.check_sql not like '%' || md5(r.queries_run::text || r.parameters::text) || '%')
      then 'BROKEN — Sales by Channel''s tie-outs still guard the previous definition, so report-tieouts-nightly will read NO DATA. Re-run the tie-out block of 20261021200000_channel_report_units_and_slicer.sql'
    else 'ok'
  end as status;

-- Who keeps the books (20261015190000): the company-wide mode, the claim guard
-- that makes reporting-only cover every posting surface, and the write RPC.
select 'Bookkeeping mode' as check_name,
 case when not exists (select 1 from information_schema.columns where table_schema = 'public'
                         and table_name = 'accounting_settings' and column_name = 'bookkeeping_mode')
        or not exists (select 1 from information_schema.columns where table_schema = 'public'
                         and table_name = 'accounting_settings' and column_name = 'silo_takeover_on')
        or to_regprocedure('public.set_bookkeeping_mode(text,date,uuid)') is null
        or to_regprocedure('public.silo_posting_start_for_source(public.card_sources)') is null
   then 'MISSING — run 20261015190000_bookkeeping_mode.sql'
  -- Reporting-only is a statement about the whole company. Without this trigger
  -- it would only cover bank coding, and a revenue journal would still be sent.
  when not exists (select 1 from pg_trigger where tgname in ('bookkeeping_mode_claim', 'zz_bookkeeping_mode_claim')
                     and tgrelid = 'public.quickbooks_journal_postings'::regclass)
   then 'BROKEN — reporting-only does not cover every posting surface'
  when pg_get_functiondef(to_regprocedure('public.silo_posting_start_for_source(public.card_sources)')) not like '%bookkeeping_mode%'
   then 'BROKEN — the ledger start date ignores the mode, so a reporting-only company still records SILO ledger entries'
  -- accounting_settings has a read policy and no write policy, so the RPC is
  -- the only write path and must stay callable by signed-in finance users.
  when not has_function_privilege('authenticated', 'public.set_bookkeeping_mode(text,date,uuid)', 'execute')
   then 'BROKEN — nobody can save the bookkeeping mode'
  when has_function_privilege('anon', 'public.set_bookkeeping_mode(text,date,uuid)', 'execute')
   then 'BROKEN — set_bookkeeping_mode is callable without signing in'
  -- An item nobody can act on does not belong in the queue: approving an
  -- unapproved period is refused in reporting-only, so On Deck must not ask.
  when pg_get_functiondef(to_regprocedure('public.on_deck_coding_items()')) not like '%bookkeeping_mode%'
   then 'BROKEN — On Deck still asks a reporting-only company to approve coding'
  -- Both sides of the handover race must take the same company lock, or an
  -- approval in flight commits after the count found none.
  when to_regprocedure('public.bookkeeping_mode_lock(uuid)') is null
    or pg_get_functiondef(to_regprocedure('public.card_posting_start_guard()')) not like '%bookkeeping_mode_lock%'
    or pg_get_functiondef(to_regprocedure('public.set_bookkeeping_mode(text,date,uuid)')) not like '%bookkeeping_mode_lock%'
   then 'BROKEN — approval and the handover are not serialized, so a company can land in reporting-only holding an unsent approval'
  else 'ok' end as status;

-- When SILO starts posting an account (20261015020000): the cut-over column,
-- the approval guard, the ledger gate, the On Deck filter, and a paged resync
-- that only finance can call.
select 'Card posting cut-over' as check_name,
 case when not exists (select 1 from information_schema.columns where table_schema = 'public'
                         and table_name = 'card_sources' and column_name = 'posting_start_on')
        or not exists (select 1 from pg_trigger where tgname = 'card_batch_posting_start'
                         and tgrelid = 'public.card_import_batches'::regclass)
        or to_regprocedure('public.silo_ledger_resync_posting_start(uuid,integer,date)') is null
        or not exists (select 1 from pg_trigger where tgname = 'qbo_card_posting_start_claim'
                         and tgrelid = 'public.quickbooks_journal_postings'::regclass)
        or to_regprocedure('public.card_posting_start_refusal(uuid,uuid,date,date,date)') is null
   then 'MISSING — run 20261015020000_card_posting_start.sql'
  -- The gate is the whole point: without it a pre-cut-over month stays in
  -- SILO's own ledger even though QuickBooks already holds it by hand.
  -- 20261015190000 moved the precedence into silo_posting_start_for_source and
  -- silo_ledger_start now delegates to it, so either shape is correct and the
  -- gate must be present in whichever one computes the date.
  when coalesce(pg_get_functiondef(to_regprocedure('public.silo_posting_start_for_source(public.card_sources)')),
                pg_get_functiondef(to_regprocedure('public.silo_ledger_start(public.card_sources)'))) not like '%posting_start_on%'
   then 'BROKEN — the ledger start date ignores posting_start_on, so pre-cut-over transactions still enter the SILO ledger'
  when to_regprocedure('public.silo_posting_start_for_source(public.card_sources)') is not null
   and pg_get_functiondef(to_regprocedure('public.silo_ledger_start(public.card_sources)')) not like '%silo_posting_start_for_source%'
   then 'BROKEN — silo_ledger_start no longer asks silo_posting_start_for_source, so the ledger and the approval guard can disagree'
  when pg_get_functiondef(to_regprocedure('public.on_deck_coding_items()')) not like '%source_posting_start_on%'
   then 'BROKEN — On Deck still lists periods SILO is not to post'
  when not exists (select 1 from information_schema.columns where table_schema = 'public'
                     and table_name = 'card_import_batches_v' and column_name = 'source_posting_start_on')
   then 'MISSING — card_import_batches_v.source_posting_start_on, which Transactions reads to say a period was handled outside SILO'
  -- The resync must reconcile BOTH directions. Reversal-only means clearing a
  -- cut-over leaves those months absent from SILO's ledger with nothing to put
  -- them back, because silo_ledger_on_source ignores this column by design.
  when to_regprocedure('public.silo_ledger_resync_candidates(uuid,uuid,integer,date)') is null
    or pg_get_functiondef(to_regprocedure('public.silo_ledger_resync_candidates(uuid,uuid,integer,date)')) not like '%<>%'
   then 'BROKEN — the cut-over resync only reverses; clearing a date would not restore those ledger entries'
  -- The guard must judge the batch's CONTENTS, or a cut-over inside a period
  -- lets approval freeze pre-cut-over lines that posting would then send.
  when pg_get_functiondef(to_regprocedure('public.card_posting_start_refusal(uuid,uuid,date,date,date)')) not like '%card_coding_effective_lines%'
    or pg_get_functiondef(to_regprocedure('public.card_posting_start_guard()')) not like '%card_posting_start_refusal%'
   then 'BROKEN — the approval guard judges only the period, so a period straddling the cut-over can be approved with pre-cut-over lines in its entry'
  -- A month SILO is not to post must not be sendable even when it is already
  -- approved: the posting claim is the one step every send passes.
  when pg_get_functiondef(to_regprocedure('public.card_import_batch_preview(uuid)')) not like '%card_posting_start_refusal%'
   then 'BROKEN — On Deck still offers to send a month SILO is not to post'
  when has_function_privilege('anon', 'public.card_posting_start_refusal(uuid,uuid,date,date,date)', 'execute')
    or has_function_privilege('authenticated', 'public.card_posting_start_refusal(uuid,uuid,date,date,date)', 'execute')
   then 'CRITICAL: a client can call the cut-over judgement directly'
  when has_function_privilege('anon', 'public.silo_ledger_resync_posting_start(uuid,integer,date)', 'execute')
    or has_function_privilege('anon', 'public.silo_ledger_resync_candidates(uuid,uuid,integer,date)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_ledger_resync_candidates(uuid,uuid,integer,date)', 'execute')
   then 'CRITICAL: a client can reach the ledger resync directly'
  when not has_function_privilege('authenticated', 'public.silo_ledger_resync_posting_start(uuid,integer,date)', 'execute')
   then 'BROKEN — Books & setup cannot run the resync after saving a cut-over'
  else 'ok' end as status;

-- =============================================================================
-- Developer API: a third-party OAuth client can run reports for ONE company
-- and reach nothing else (migration 20261020030000).
--
-- Every row here is an INVARIANT, not a presence test. The whole boundary is
-- Postgres privileges plus RLS, and the way that boundary breaks is quietly:
-- a GRANT issued by a role that is neither owner nor superuser is accepted and
-- does nothing, a new table arrives with Supabase's default grants on it, or a
-- SECURITY DEFINER wrapper ends up owned by a role that owns tables and so
-- stops honouring RLS. So this asks what the roles can actually REACH.
-- =============================================================================
select 'developer API boundary' as check_name, case

  when to_regclass('public.silo_api_grants') is null
   then 'MISSING — run supabase/migrations/20261020030000_developer_api_integration_access.sql'
  when not exists (select 1 from pg_roles where rolname = 'silo_integration')
    or not exists (select 1 from pg_roles where rolname = 'silo_revoked')
    or not exists (select 1 from pg_roles where rolname = 'silo_api_exec')
   then 'MISSING — the integration roles'

  -- The token's role must be able to run one function and read nothing. This is
  -- the claim the whole design rests on, so it is asked of effective privilege
  -- (which accounts for PUBLIC and for role inheritance), not of a grant list.
  when exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p','v','m')
      and has_table_privilege('silo_integration', c.oid, 'SELECT'))
   then 'CRITICAL: silo_integration can SELECT from a public relation: '
        || (select string_agg(c.relname, ', ' order by c.relname)
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','p','v','m')
              and has_table_privilege('silo_integration', c.oid, 'SELECT'))
  when has_schema_privilege('silo_integration', 'storage', 'usage')
   then 'CRITICAL: silo_integration has USAGE on schema storage'
  when has_table_privilege('silo_integration', 'public.silo_api_grants', 'SELECT')
   then 'CRITICAL: a connection can read the grant table, so it can see its own authorization'
  -- EXPLICIT grants only. Effective privilege is the wrong question for
  -- functions: SILO's public schema carries 88 PUBLIC-EXECUTE functions
  -- (pgcrypto's, and others whose ACL was never set), so every role can call
  -- them and listing those here would report a known least-privilege backlog
  -- as a boundary break every night. What makes them unreachable for an
  -- integration is the path allowlist below, asserted separately -- PostgREST
  -- only ever offers the two report RPCs. So what is asked here is the
  -- thing that would be a real mistake: an explicit grant to the integration
  -- roles of something outside the API surface.
  when exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
      aclexplode(p.proacl) a
    where n.nspname = 'public'
      and a.grantee in ('silo_integration'::regrole, 'silo_revoked'::regrole)
      and a.privilege_type = 'EXECUTE'
      and p.proname not in (
        -- The API surface (running a report, and since 20261030050000
        -- listing them), the gate the pre-request hook calls, and the
        -- helpers those need in order to answer at all.
        'silo_api_run_report', 'silo_api_list_reports',
        -- data:read since 20261030110000: the MCP query tool.
        'silo_api_query', 'silo_api_describe_tables',
        -- work:write since 20261104230000: the one write tool, and the scope
        -- list the MCP server reads to decide which tools to advertise
        -- (20261104234500). Both are on silo_api_path_allowed(), which is
        -- what makes them the API surface rather than an extra grant.
        'silo_api_create_task', 'silo_api_scopes',
        -- outreach:send since 20261110093000: claiming approved affiliate
        -- outreach and recording a send. Both on silo_api_path_allowed().
        'silo_api_claim_outreach', 'silo_api_mark_outreach_sent',
        -- codes:create since 20261110160000: listing the affiliate discount
        -- codes a person asked for, and recording the one the bot created in
        -- the company's own Shopify. Both on silo_api_path_allowed().
        'silo_api_codes_to_create', 'silo_api_mark_code_created',
        -- receiving:write since 20261117220000: finding a purchase order,
        -- reading its lines, and DRAFTING a delivery against them for a
        -- person to confirm. All three on silo_api_path_allowed().
        'silo_api_pos_awaiting_receipt', 'silo_api_po_lines_for_receiving',
        'silo_api_record_shipment_receipt',
        -- po_status:write since 20261127213000: the steps this company allows,
        -- the POs that can move, and moving one. po_email:send since
        -- 20261128050000: the queued vendor emails and recording a send. All
        -- five on silo_api_path_allowed().
        'silo_api_po_status_options', 'silo_api_pos_for_status', 'silo_api_set_po_status',
        'silo_api_po_emails_to_send', 'silo_api_mark_po_email_sent',
        'silo_api_list_operations',
        -- reports:write since 20261222210000: reading back the queries a save
        -- names, and the save. Both on silo_api_path_allowed().
        'silo_api_kept_queries', 'silo_api_save_dashboard',
        -- 20261112030000: the MCP server's connect probe and its failure
        -- record. No scope; each touches only the connection's own log.
        -- Both on silo_api_path_allowed().
        'silo_api_connect', 'silo_api_record_failure',
        'silo_check_request', 'mfa_session_satisfied',
        'silo_api_claims', 'silo_api_is_integration', 'silo_api_grant',
        'silo_api_require_scope', 'silo_api_path_allowed', 'active_company_id')
      -- Only this signature, only the live integration role (never revoked).
      and not (p.oid is not distinct from to_regprocedure('public.silo_api_windsor_connections(uuid,integer)')
        and a.grantee = 'silo_integration'::regrole))
   then 'CRITICAL: an integration role is granted EXECUTE outside the API surface: '
        || (select string_agg(distinct p.proname, ', ')
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
              aclexplode(p.proacl) a
            where n.nspname = 'public'
              and a.grantee in ('silo_integration'::regrole, 'silo_revoked'::regrole)
              and a.privilege_type = 'EXECUTE'
              and p.proname not in (
                'silo_api_run_report', 'silo_api_list_reports',
                'silo_api_query', 'silo_api_describe_tables',
                'silo_api_create_task', 'silo_api_scopes',
                'silo_api_claim_outreach', 'silo_api_mark_outreach_sent',
                'silo_api_codes_to_create', 'silo_api_mark_code_created',
                'silo_api_pos_awaiting_receipt', 'silo_api_po_lines_for_receiving',
                'silo_api_record_shipment_receipt',
                'silo_api_po_status_options', 'silo_api_pos_for_status', 'silo_api_set_po_status',
                'silo_api_po_emails_to_send', 'silo_api_mark_po_email_sent',
                'silo_api_list_operations',
                'silo_api_kept_queries', 'silo_api_save_dashboard',
                'silo_api_connect', 'silo_api_record_failure',
                'silo_check_request', 'mfa_session_satisfied',
                'silo_api_claims', 'silo_api_is_integration', 'silo_api_grant',
                'silo_api_require_scope', 'silo_api_path_allowed', 'active_company_id')
      -- Only this signature, only the live integration role (never revoked).
      and not (p.oid is not distinct from to_regprocedure('public.silo_api_windsor_connections(uuid,integer)')
        and a.grantee = 'silo_integration'::regrole))

  -- The dead end has to stay a dead end.
  when exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p','v','m')
      and has_table_privilege('silo_revoked', c.oid, 'SELECT'))
   then 'CRITICAL: silo_revoked can SELECT from a public relation'
  when has_function_privilege('silo_revoked',
         'public.silo_api_run_report(uuid,jsonb,integer,integer)', 'execute')
   then 'CRITICAL: silo_revoked can run reports'

  -- Why a SECURITY DEFINER wrapper is acceptable at all: its owner owns
  -- nothing, so RLS is still in force inside it.
  when (select pg_get_userbyid(proowner) from pg_proc
         where oid = to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)'))
       <> 'silo_api_exec'
   then 'CRITICAL: silo_api_run_report is not owned by silo_api_exec, so it may bypass RLS'
  when exists (select 1 from pg_roles where rolname = 'silo_api_exec' and rolbypassrls)
   then 'CRITICAL: silo_api_exec holds BYPASSRLS, so the report wrapper ignores RLS'
  when exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relowner = 'silo_api_exec'::regrole and c.relkind in ('r','p','v','m','f'))
   then 'CRITICAL: silo_api_exec owns a relation, so the report wrapper bypasses RLS on it'
  -- And why it can read a report's tables at all.
  when not pg_has_role('silo_api_exec', 'authenticated', 'member')
   then 'BROKEN — silo_api_exec is not a member of authenticated, so every report returns an empty page'

  -- PostgREST cannot switch to a role it is not a member of, so a token would
  -- be refused before any gate could explain why.
  when not pg_has_role('authenticator', 'silo_integration', 'member')
    or not pg_has_role('authenticator', 'silo_revoked', 'member')
   then 'BROKEN — authenticator cannot assume an integration role'

  -- The four refusals, read out of the live function bodies rather than
  -- assumed from the migration having run once.
  when pg_get_functiondef(to_regprocedure('public.silo_check_request()')) not like '%integration_revoked%'
   then 'BROKEN — the pre-request hook no longer refuses a revoked connection'
  when pg_get_functiondef(to_regprocedure('public.silo_check_request()')) not like '%silo_api_path_allowed%'
   then 'CRITICAL: the pre-request hook no longer confines an integration to the API path, so it can reach any table or RPC its company allows'
  -- The hook CALLING the allowlist is not enough: a body that answers `true`
  -- is no allowlist, and it is the single change that would open every table
  -- and RPC to an integration token at once. So the list itself has to still
  -- read the request's path and still name the one RPC it allows.
  when pg_get_functiondef(to_regprocedure('public.silo_api_path_allowed()')) not like '%request.path%'
   then 'CRITICAL: silo_api_path_allowed() no longer reads the request path, so every path is allowed'
  when pg_get_functiondef(to_regprocedure('public.silo_api_path_allowed()')) not like '%/rpc/silo_api_run_report%'
   then 'CRITICAL: silo_api_path_allowed() no longer names the report RPC'
  -- Grant state BEFORE assurance, or a revoked connection is told to go and
  -- enter a code that cannot help it.
  when position('integration_revoked' in pg_get_functiondef(to_regprocedure('public.silo_check_request()')))
       > position('mfa_required' in pg_get_functiondef(to_regprocedure('public.silo_check_request()')))
   then 'BROKEN — the pre-request hook answers mfa_required before it answers integration_revoked'
  when pg_get_functiondef(to_regprocedure('public.active_company_id()')) not like '%silo_api_grant%'
   then 'CRITICAL: active_company_id() no longer resolves an integration from its grant'
  -- The fault is a FALLBACK: a grant-derived company coalescing to the
  -- browser's, so a dead connection inherits whatever company the person was
  -- last in. This used to ask `like '%coalesce%'`, which is the word and not
  -- the shape: 20261217040000 added a delegate arm whose
  -- `coalesce(claims ->> 'silo_delegate', '')` is a null-guard on a claim
  -- STRING, and the check went CRITICAL on production for a function that
  -- never had the fault. It was invisible for a day because the hook branches
  -- above it matched first -- one CASE stops at its first match.
  -- Two shapes are asked for instead: a coalesce reaching a company before it
  -- closes, and a coalesce opening an arm of the CASE.
  --
  -- `~*`, not `~`: pg_get_functiondef returns the body as it was WRITTEN, so a
  -- fallback spelled COALESCE would walk past a case-sensitive match. The
  -- `like '%coalesce%'` this replaces had the same hole. Found in review,
  -- cycle 1.
  when pg_get_functiondef(to_regprocedure('public.active_company_id()'))
       ~* '(coalesce\s*\([^)]*(company_entity_id|active_company_id)|then\s*\(?\s*coalesce)'
   then 'CRITICAL: active_company_id() coalesces, so a dead connection can inherit the browser company'
  when pg_get_functiondef(to_regprocedure('public.mfa_session_satisfied()')) not like '%consented_aal%'
   then 'BROKEN — mfa_session_satisfied() no longer reads the grant''s recorded assurance'
  when pg_get_functiondef(to_regprocedure('public.mfa_session_satisfied()')) like '%silo_scopes%'
   then 'CRITICAL: assurance is being read from a token claim'
  -- The resolver must return SETOF: a composite-returning version yields one
  -- all-NULL row when nothing matches, and every `not exists` refusal built on
  -- it fails OPEN.
  when (select p.proretset from pg_proc p where p.oid = to_regprocedure('public.silo_api_grant()')) is not true
   then 'CRITICAL: silo_api_grant() does not return SETOF, so the refusals built on it fail open'
  when pg_get_functiondef(to_regprocedure('public.silo_api_grant()')) not like '%auth_session_id%'
   then 'CRITICAL: silo_api_grant() no longer binds to the Auth session, so an old token can be replayed'
  -- Scopes from the grant, never from the token: a claim is stamped at
  -- issuance and stays stale until the next refresh.
  when pg_get_functiondef(to_regprocedure('public.silo_api_require_scope(text)')) not like '%silo_api_grant%'
    or pg_get_functiondef(to_regprocedure('public.silo_api_require_scope(text)')) like '%silo_scopes%'
   then 'CRITICAL: scopes are being read from the token claim, so narrowing a connection would not take effect'
  when pg_get_functiondef(to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')) not like '%silo_api_require_scope%'
   then 'CRITICAL: the report surface no longer checks scope'
  -- Since 20261030090000 the runner also runs a company's saved reports (RLS
  -- decides which), so what must hold is that every report runs READ ONLY and
  -- a saved report's SQL is a single SELECT/WITH.
  when pg_get_functiondef(to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')) not like '%set transaction read only%'
   then 'CRITICAL: the report runner no longer runs reports in a read-only transaction, so a saved report''s SQL could write'
  when pg_get_functiondef(to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')) not like '%report_not_runnable%'
   then 'CRITICAL: the report runner no longer refuses a saved report that is not a single SELECT/WITH'
  when pg_get_functiondef(to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')) not like '%silo_sql_refused_function(v_final)%'
   then 'CRITICAL: the report runner no longer refuses set_config, so a saved report could switch auth.uid() and read as another user'

  -- Storage runs none of the above.
  when not exists (
    select 1 from pg_policy pol join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'storage' and c.relname = 'objects'
      and pol.polname = 'no_third_party_clients' and not pol.polpermissive)
   then 'CRITICAL: storage.objects has no restrictive no_third_party_clients policy'

  -- GoTrue's side. The hook is what stamps the dead-end role, and a token
  -- already issued cannot be relabelled afterwards.
  when to_regprocedure('public.silo_api_access_token_hook(jsonb)') is null
   then 'MISSING — silo_api_access_token_hook'
  when pg_get_functiondef(to_regprocedure('public.silo_api_access_token_hook(jsonb)')) not like '%silo_revoked%'
   then 'CRITICAL: the access-token hook no longer stamps the dead-end role on a grantless client'
  when has_function_privilege('authenticated', 'public.silo_api_access_token_hook(jsonb)', 'execute')
    or has_function_privilege('anon', 'public.silo_api_access_token_hook(jsonb)', 'execute')
   then 'CRITICAL: a client can call the access-token hook, which writes to the grant table'
  when not has_function_privilege('supabase_auth_admin', 'public.silo_api_access_token_hook(jsonb)', 'execute')
   then 'BROKEN — GoTrue cannot execute the access-token hook'
  when not has_table_privilege('supabase_auth_admin', 'public.silo_api_grants', 'SELECT,UPDATE')
   then 'BROKEN — GoTrue cannot bind a grant to its session'

  -- One live grant per (client, person): v1 is one company per connection, so
  -- a second consent must replace the first rather than leave two.
  when not exists (
    select 1 from pg_class i join pg_index x on x.indexrelid = i.oid
    where i.relname = 'silo_api_grants_one_live' and x.indisunique)
   then 'MISSING — silo_api_grants_one_live, so one person could hold two live grants for one client'

  -- And one live grant per (APPLICATION, person), which is the rule that
  -- actually bites: dynamic client registration gives every reconnect a fresh
  -- client_id, so the index above never once fired and connections
  -- accumulated. 20261102180000.
  when not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'silo_api_grants'
      and column_name = 'app_key' and is_nullable = 'NO')
   then 'MISSING — silo_api_grants.app_key, or it is nullable, so connections are counted per client registration again'
  -- Capped at silo_api_app_connection_limit() live connections per
  -- (application, person), in numbered slots, since 20261104020000: one per
  -- application ended Claude on a second device every time, because web, the
  -- desktop app and the phone all key to claude|claude.ai. The cap lives in
  -- the index, not only in silo_api_consent().
  when to_regprocedure('public.silo_api_app_connection_limit()') is null
   then 'MISSING — silo_api_app_connection_limit, so the number of connections per application is not stated anywhere'
  when not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'silo_api_grants'
      and column_name = 'slot' and is_nullable = 'NO')
   then 'MISSING — silo_api_grants.slot, or it is nullable, so nothing numbers a person''s connections to one application'
  when not exists (
    select 1 from pg_class i join pg_index x on x.indexrelid = i.oid
    where i.relname = 'silo_api_grants_one_live_slot' and x.indisunique)
   then 'MISSING — silo_api_grants_one_live_slot, so a person could hold any number of live connections to one application'
  -- Reads app_key and slot through to_jsonb, not as columns: this file has to
  -- PLAN before the migration is applied, and a bare column name here would
  -- make the whole check error out instead of reporting the branch above.
  when exists (
    select 1 from public.silo_api_grants g
    where g.revoked_at is null
    group by to_jsonb(g) ->> 'app_key', g.user_id, to_jsonb(g) ->> 'slot'
    having count(*) > 1)
   then 'BROKEN — two live connections share one application slot'
  -- Not written as `count(*) > silo_api_app_connection_limit()`: a direct call
  -- to a function that does not exist yet is resolved when this file is
  -- PLANNED, which would make the whole check error out before the migration
  -- is applied instead of reporting the branch above. The range CHECK is what
  -- keeps slot inside what the index can police; the limit itself is the
  -- allocator's, and the branch above catches a duplicate slot.
  when not exists (
    select 1 from pg_constraint
    where conrelid = 'public.silo_api_grants'::regclass
      and conname = 'silo_api_grants_slot_range')
   then 'MISSING — silo_api_grants_slot_range, so a slot could be written outside the range the index polices'
  when pg_get_functiondef(to_regprocedure('public.silo_api_consent(text, text[])'))
         not like '%app_key = v_app%'
   then 'BROKEN — silo_api_consent no longer counts connections by application'
  when pg_get_functiondef(to_regprocedure('public.silo_api_consent(text, text[])'))
         not like '%auth_session_id is null%'
   then 'BROKEN — silo_api_consent no longer clears authorizations that never received a token, so stalled connects hold slots'
  when has_function_privilege('silo_integration', 'public.silo_api_app_connection_limit()', 'execute')
    or has_function_privilege('anon', 'public.silo_api_app_connection_limit()', 'execute')
   then 'CRITICAL: a connection can call silo_api_app_connection_limit'
  when has_function_privilege('authenticated', 'public.silo_api_app_key(text)', 'execute')
    or has_function_privilege('anon', 'public.silo_api_app_key(text)', 'execute')
    or has_function_privilege('silo_integration', 'public.silo_api_app_key(text)', 'execute')
   then 'CRITICAL: a client can call silo_api_app_key, which reads auth.oauth_clients'
  when has_function_privilege('silo_integration', 'public.silo_api_prior_company(text)', 'execute')
    or has_function_privilege('anon', 'public.silo_api_prior_company(text)', 'execute')
   then 'CRITICAL: a connection can read a person''s connection history'
  when not exists (
    select 1 from pg_class i join pg_index x on x.indexrelid = i.oid
    where i.relname = 'silo_api_grants_session' and x.indisunique)
   then 'MISSING — silo_api_grants_session, so one session could answer for two grants'

  -- Nobody writes a grant from a browser. A row-level policy says which ROWS
  -- you may touch, never which COLUMNS, so a client INSERT/UPDATE privilege on
  -- this table is a way to write consented_aal = 'aal2' with no second factor,
  -- rebind a session, widen scopes, move the expiry, or un-revoke a
  -- disconnected connection. The first version of 20261020030000 shipped
  -- exactly that and called it revoke-only in a comment.
  when has_table_privilege('authenticated', 'public.silo_api_grants', 'INSERT')
    or has_table_privilege('authenticated', 'public.silo_api_grants', 'UPDATE')
    or has_table_privilege('authenticated', 'public.silo_api_grants', 'DELETE')
   then 'CRITICAL: authenticated can write silo_api_grants, so consent evidence, scopes, the session binding and revocation are all forgeable'
  when has_table_privilege('anon', 'public.silo_api_grants', 'SELECT')
   then 'CRITICAL: anon can read silo_api_grants'
  -- And the trigger that keeps it revoke-only and bind-once for EVERY writer,
  -- including the consent function, the token hook and a future Developers
  -- screen.
  when not exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'public.silo_api_grants'::regclass
      and t.tgname = 'silo_api_grants_frozen' and not t.tgisinternal)
   then 'MISSING — the silo_api_grants_frozen trigger, so a grant is only as immutable as its writers'
  when pg_get_functiondef(to_regprocedure('public.silo_api_grants_frozen()')) not like '%revocation cannot be undone%'
    or pg_get_functiondef(to_regprocedure('public.silo_api_grants_frozen()')) not like '%rebound to another session%'
   then 'BROKEN — silo_api_grants_frozen no longer refuses undoing a revocation or rebinding a session'
  -- Consent takes only the client and the scopes. Assurance, company, person
  -- and dates are read from request state; an argument for any of them would
  -- be a way to supply it.
  when to_regprocedure('public.silo_api_consent(text,text[])') is null
   then 'MISSING — silo_api_consent(text, text[]), the only way a grant is created'
  when exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'silo_api_consent'
      and p.pronargs <> 2)
   then 'CRITICAL: silo_api_consent takes extra arguments, so a security-relevant field may be supplied rather than derived'
  when pg_get_functiondef(to_regprocedure('public.silo_api_consent(text,text[])')) not like '%silo_api_claims%'
    or pg_get_functiondef(to_regprocedure('public.silo_api_consent(text,text[])')) not like '%aal2%'
   then 'CRITICAL: silo_api_consent no longer reads the approving session''s assurance'
  when to_regprocedure('public.silo_api_revoke(uuid)') is null
   then 'MISSING — silo_api_revoke(uuid), so a connection cannot be disconnected'

  -- The report wrapper executes SQL other people wrote, so its search path is
  -- part of the boundary: it must be able to resolve an unqualified report
  -- table (every shipped report writes them unqualified), must not let a
  -- temporary relation shadow one, and public must stay a schema no untrusted
  -- role can create in.
  when coalesce((select array_to_string(p.proconfig, ',') from pg_proc p
                 where p.oid = to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')), '')
       not like '%search_path=public, pg_temp%'
   then 'CRITICAL: silo_api_run_report''s search_path is not "public, pg_temp" -- either no real report can run, or a temporary relation can shadow one'
  when exists (
    select 1 from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.privilege_type = 'CREATE'
      and a.grantee <> 0
      and pg_get_userbyid(a.grantee) in
          ('anon','authenticated','service_role','authenticator','silo_integration','silo_revoked','silo_api_exec'))
   then 'CRITICAL: a client role can CREATE in schema public, so the report wrapper''s search_path is no longer trusted'
  when exists (
    select 1 from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.privilege_type = 'CREATE' and a.grantee = 0)
   then 'CRITICAL: PUBLIC can CREATE in schema public, so the report wrapper''s search_path is no longer trusted'

  -- Parameter substitution assembles from the template's own segments. The
  -- placeholder version rescanned its own output, so a text value equal to a
  -- later placeholder had that parameter's literal spliced inside its quotes
  -- and became SQL (reproduced in the database, mutation M11).
  -- Matched on the OPERATION, not on a name: the function's own comment
  -- records the placeholder it used to use, so a name match reads its
  -- explanation as the defect. What must be absent is any replacement pass
  -- over the accumulated output -- both the old shapes wrote `replace(v_out,`
  -- or `regexp_replace(v_out,`.
  when pg_get_functiondef(to_regprocedure('public.silo_api_substitute(text,jsonb,jsonb)')) not like '%regexp_split_to_array%'
    or pg_get_functiondef(to_regprocedure('public.silo_api_substitute(text,jsonb,jsonb)')) like '%replace(v_out,%'
   then 'CRITICAL: silo_api_substitute is substituting into its own output again, so a parameter value can become SQL'

  -- Every grant expires, 90 days is the ceiling (Blake, 2026-10-19), and the
  -- resolver must not read a null expiry as live. Two-factor approval is a
  -- moment; an OAuth token reads aal1 and is re-issued hourly forever, so the
  -- date is the only thing that ends a connection nobody revokes.
  when exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'silo_api_grants'
      and column_name = 'expires_at' and is_nullable = 'YES')
   then 'CRITICAL: silo_api_grants.expires_at is nullable, so a connection can be permanent'
  when not exists (
    select 1 from pg_constraint
    where conrelid = 'public.silo_api_grants'::regclass
      and conname = 'silo_api_grants_max_lifetime')
   then 'MISSING — the 90-day grant lifetime ceiling'
  when pg_get_functiondef('public.silo_api_grant()'::regprocedure) like '%expires_at is null%'
   then 'CRITICAL: silo_api_grant() treats a null expiry as live'
  when exists (
    select 1 from public.silo_api_grants
    where revoked_at is null and expires_at > consented_at + interval '90 days')
   then 'CRITICAL: a live grant outlives 90 days from its consent'

  else 'ok' end as status;

-- The server-side period boundaries must be the same set as the browser's
-- PERIOD_SQL map in v3/js/report-params.js, or a report means one thing on a
-- dashboard and another through the API. The names are asserted here; the
-- scripts/tests/report-parameters-sql test asserts the set against the file.
select 'developer API period tokens' as check_name, case
  when to_regprocedure('public.silo_api_period_sql(text,text)') is null
   then 'MISSING — silo_api_period_sql'
  when exists (
    select 1 from unnest(array[
      'week_start','week_end','prior_week_start','prior_week_end',
      'month_start','month_end','prior_month_start','prior_month_end',
      'quarter_start','quarter_end','prior_quarter_start','prior_quarter_end',
      'year_start','year_end','prior_year_start','prior_year_end']) t(tok)
    where public.silo_api_period_sql(t.tok, 'X') is null)
   then 'BROKEN — silo_api_period_sql is missing a period boundary the browser offers'
  when public.silo_api_period_sql('today', 'X') is not null
   then 'BROKEN — silo_api_period_sql treats a relative token as a boundary'
  -- A date must resolve in the COMPANY's calendar, never the server's.
  when pg_get_functiondef(to_regprocedure('public.silo_api_substitute(text,jsonb,jsonb)')) not like '%silo_business_today%'
   then 'CRITICAL: report dates no longer resolve in the company''s calendar'
  when pg_get_functiondef(to_regprocedure('public.silo_api_substitute(text,jsonb,jsonb)')) like '%regexp_replace(v_out, v_ph%'
   then 'CRITICAL: a parameter literal is substituted with regexp_replace, which interprets backslash escapes in its replacement'
  else 'ok' end as status;
-- The idle half of the connection lifetime (20261028070000). The expiry above
-- bounds a connection somebody is still using; this retires one nobody is. It
-- is asserted the same way: as INVARIANTS of the live definitions, because the
-- way this breaks is quietly -- a predicate dropped from one of the three
-- places that has to carry it, or the touch reachable from outside the
-- wrapper, and nothing anywhere says so.
select 'developer API idle window' as check_name, case
  when to_regprocedure('public.silo_api_idle_window()') is null
   then 'MISSING — run supabase/migrations/20261028070000_developer_api_idle_disconnect.sql'
  when to_regprocedure('public.silo_api_touch_grant()') is null
   then 'MISSING — silo_api_touch_grant'
  when public.silo_api_idle_window() <> interval '30 days'
   then 'BROKEN — the idle window is ' || public.silo_api_idle_window()::text || ', not the 30 days policy says'

  -- coalesce(last_used_at, consented_at), both halves. `last_used_at > ...`
  -- alone makes a never-used grant unusable the moment it is created;
  -- `last_used_at is null or ...` makes it immortal. Opposite mistakes, one
  -- correct expression, so the expression itself is what is asserted.
  when pg_get_functiondef(to_regprocedure('public.silo_api_grant()'))
       not like '%coalesce(g.last_used_at, g.consented_at) > now() - public.silo_api_idle_window()%'
   then 'CRITICAL: silo_api_grant() no longer applies the idle window, so an abandoned connection keeps working'
  when (select count(*) from regexp_matches(
          pg_get_functiondef(to_regprocedure('public.silo_api_access_token_hook(jsonb)')),
          'coalesce\(last_used_at, consented_at\) > now\(\) - public\.silo_api_idle_window\(\)', 'g')) <> 2
   then 'CRITICAL: the access-token hook does not apply the idle window to BOTH of its grant lookups'

  -- The order inside the wrapper is the safety argument: the touch is called
  -- after a scope check that resolves through silo_api_grant(), so a grant
  -- that has gone idle is refused before the write that would revive it.
  when strpos(pg_get_functiondef(to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')),
              'silo_api_touch_grant()') = 0
   then 'CRITICAL: silo_api_run_report() no longer records use, so nothing ever moves last_used_at'
  when strpos(pg_get_functiondef(to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')),
              'silo_api_touch_grant()')
     < strpos(pg_get_functiondef(to_regprocedure('public.silo_api_run_report(uuid,jsonb,integer,integer)')),
              'silo_api_require_scope(''reports:read'')')
   then 'CRITICAL: the use is recorded BEFORE the scope check, so a refused request extends the connection it was refused for'
  -- and the touch's own keying, which is the independent second guard: each of
  -- these alone is enough, and the harness proves it takes both to break.
  when pg_get_functiondef(to_regprocedure('public.silo_api_touch_grant()'))
       not like '%public.silo_api_grant()%'
   then 'CRITICAL: silo_api_touch_grant() is not keyed to the live grant, so it can write to an unusable one'

  -- The token's role holds EXECUTE on the wrapper and nothing else. The touch
  -- is reached THROUGH the wrapper, whose owner is silo_api_exec.
  when has_function_privilege('silo_integration', 'public.silo_api_touch_grant()', 'execute')
    or has_function_privilege('silo_revoked', 'public.silo_api_touch_grant()', 'execute')
    or has_function_privilege('authenticated', 'public.silo_api_touch_grant()', 'execute')
    or has_function_privilege('anon', 'public.silo_api_touch_grant()', 'execute')
   then 'CRITICAL: silo_api_touch_grant() is executable outside the API wrapper'
  when not has_function_privilege('silo_api_exec', 'public.silo_api_touch_grant()', 'execute')
   then 'BROKEN — the wrapper''s owner cannot record use; every API request will fail'

  else 'ok' end as status;

-- The consent screen's client lookup. Supabase auto-approves a REPEAT
-- authorization and does not name the client in that response, so without this
-- the screen cannot write a grant and an idle, expired or owner-disconnected
-- connection can never be reconnected (measured in production 2026-10-29).
select 'developer API client lookup' as check_name, case
  when to_regprocedure('public.silo_api_client_for_authorization(text)') is null
   then 'MISSING — run supabase/migrations/20261029234000_developer_api_client_for_authorization.sql'
  when not (select p.prosecdef from pg_proc p
            where p.oid = to_regprocedure('public.silo_api_client_for_authorization(text)'))
   then 'CRITICAL: the lookup is not SECURITY DEFINER, so it cannot read schema auth and the restore silently stops working'

  -- Scoped to the caller's OWN authorizations. Without this predicate anyone
  -- holding an authorization id resolves somebody else's application.
  when pg_get_functiondef(to_regprocedure('public.silo_api_client_for_authorization(text)'))
       not like '%a.user_id = v_user%'
   then 'CRITICAL: the lookup is not scoped to the caller, so one authorization id resolves anyone''s application'
  -- A connection must never resolve an authorization: that is the first line
  -- of silo_api_consent() too.
  when pg_get_functiondef(to_regprocedure('public.silo_api_client_for_authorization(text)'))
       not like '%silo_api_is_integration()%'
   then 'CRITICAL: a connection can resolve an authorization'

  when has_function_privilege('silo_integration', 'public.silo_api_client_for_authorization(text)', 'execute')
    or has_function_privilege('silo_revoked', 'public.silo_api_client_for_authorization(text)', 'execute')
    or has_function_privilege('anon', 'public.silo_api_client_for_authorization(text)', 'execute')
   then 'CRITICAL: a role that must not reach the lookup can execute it'
  when not has_function_privilege('authenticated', 'public.silo_api_client_for_authorization(text)', 'execute')
   then 'BROKEN — a signed-in person cannot reconnect an application'

  else 'ok' end as status;

-- ── Developer API connection labels (20261030190000) ──────────────────
-- Connect AI names a colleague's connection ("ChatGPT", approved by a person)
-- through this lookup. It reads auth.oauth_clients and profiles as definer, so
-- its scope must stay exactly silo_api_grants_select: own grants, or grants of
-- a company where the caller is owner_admin.
select 'developer API connection labels' as check_name, case
  when to_regprocedure('public.silo_api_connection_labels(uuid[])') is null
   then 'MISSING — run supabase/migrations/20261030190000_developer_api_connection_labels.sql'
  when not (select p.prosecdef from pg_proc p
            where p.oid = to_regprocedure('public.silo_api_connection_labels(uuid[])'))
   then 'BROKEN — the labels lookup is not SECURITY DEFINER, so it cannot read application names'
  when pg_get_functiondef(to_regprocedure('public.silo_api_connection_labels(uuid[])'))
       not like '%g.user_id = v_user%'
    or pg_get_functiondef(to_regprocedure('public.silo_api_connection_labels(uuid[])'))
       not like '%em.entity_id = g.company_entity_id%'
    or pg_get_functiondef(to_regprocedure('public.silo_api_connection_labels(uuid[])'))
       not like '%em.role = ''owner_admin''%'
   then 'CRITICAL: the labels lookup is no longer scoped like silo_api_grants_select, so it can name anyone''s connections'
  when pg_get_functiondef(to_regprocedure('public.silo_api_connection_labels(uuid[])'))
       not like '%silo_api_is_integration()%'
   then 'CRITICAL: a connection can list connections'
  when has_function_privilege('silo_integration', 'public.silo_api_connection_labels(uuid[])', 'execute')
    or has_function_privilege('silo_revoked', 'public.silo_api_connection_labels(uuid[])', 'execute')
    or has_function_privilege('anon', 'public.silo_api_connection_labels(uuid[])', 'execute')
   then 'CRITICAL: a role that must not reach the labels lookup can execute it'
  when not has_function_privilege('authenticated', 'public.silo_api_connection_labels(uuid[])', 'execute')
   then 'BROKEN — Connect AI cannot name other people''s connections'
  else 'ok' end as status;

-- ---------------------------------------------------------------------------
-- developer API report catalog (20261030050000)
-- ---------------------------------------------------------------------------
-- What lets a connected application -- an MCP client above all -- find out
-- which reports it can run. The allowlist is the tenant boundary for every
-- Data API request an integration makes, so it is asserted by CONTENT: exactly
-- the two report paths, and in particular never the arbitrary-SQL runner.
select 'developer API report catalog' as check_name, case
  when to_regprocedure('public.silo_api_list_reports()') is null
   then 'MISSING — run supabase/migrations/20261030050000_developer_api_report_catalog.sql'
  when not (select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.silo_api_list_reports()'))
   then 'BROKEN — the catalog is not SECURITY DEFINER, so a connection (which holds no table privileges) can never read it'
  -- Owned by a role that owns tables, a definer function bypasses their RLS.
  when (select pg_get_userbyid(p.proowner) from pg_proc p
        where p.oid = to_regprocedure('public.silo_api_list_reports()')) <> 'silo_api_exec'
   then 'CRITICAL: the catalog is not owned by silo_api_exec, so it runs with the privileges of a role that owns tables'
  when pg_get_functiondef(to_regprocedure('public.silo_api_list_reports()'))
       not like '%silo_api_require_scope(''reports:read'')%'
   then 'CRITICAL: the catalog skips the scope check, so a revoked or narrowed connection can still list reports'
  when pg_get_functiondef(to_regprocedure('public.silo_api_list_reports()'))
       not like '%s.source = ''system''%'
   then 'CRITICAL: the catalog is not limited to SILO''s own reports, so it lists company reports by title and description'
  -- The SQL behind a report never leaves the database. Counting its queries is
  -- the one permitted use, so that is removed before looking for any other.
  when replace(pg_get_functiondef(to_regprocedure('public.silo_api_list_reports()')),
               'array_length(s.queries_run', '') like '%queries_run%'
   then 'CRITICAL: the catalog returns report SQL'
  -- The company-reports overload (20261030090000).
  when to_regprocedure('public.silo_api_list_reports(text)') is not null and (
         (select pg_get_userbyid(p.proowner) from pg_proc p
           where p.oid = to_regprocedure('public.silo_api_list_reports(text)')) <> 'silo_api_exec'
      or pg_get_functiondef(to_regprocedure('public.silo_api_list_reports(text)'))
           not like '%silo_api_require_scope(''reports:read'')%'
      or has_function_privilege('anon', 'public.silo_api_list_reports(text)', 'execute')
      or has_function_privilege('silo_revoked', 'public.silo_api_list_reports(text)', 'execute'))
   then 'CRITICAL: the company-reports catalog is not owned by silo_api_exec, skips the scope check, or is reachable by anon/silo_revoked'
  when to_regprocedure('public.silo_api_list_reports(text)') is not null
   and replace(replace(pg_get_functiondef(to_regprocedure('public.silo_api_list_reports(text)')),
               'array_length(s.queries_run', ''), 'array_length(p.queries_run', '') like '%queries_run%'
   then 'CRITICAL: the company-reports catalog returns report SQL'

  when not has_function_privilege('silo_integration', 'public.silo_api_list_reports()', 'execute')
   then 'BROKEN — a connection cannot list reports; MCP clients will connect and see nothing'
  when has_function_privilege('anon', 'public.silo_api_list_reports()', 'execute')
    or has_function_privilege('silo_revoked', 'public.silo_api_list_reports()', 'execute')
   then 'CRITICAL: a role that must not reach the catalog can execute it'

  when pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure) like '%chat_run_readonly_query%'
   then 'CRITICAL: the integration path allowlist admits the arbitrary-SQL runner'
  when pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure) not like '%/rpc/silo_api_list_reports%'
   then 'BROKEN — the catalog path is not on the allowlist, so every call to it is refused'
  when pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure) not like '%/rpc/silo_api_run_report%'
   then 'BROKEN — the report runner''s path fell off the allowlist'

  else 'ok' end as status;

-- Work-queue SILO reports (20261030060000): Open work, Launches next 30 days,
-- Accounting close status. Global rows the MCP server, the developer API,
-- Ask SILO and dashboards all read, so a missing one is missing everywhere.
select 'Work-queue reports' as check_name,
  case
    when (select count(*) from public.silo_chat_saved_reports
           where id in ('c7000000-0000-4000-a000-000000000001',
                        'c7000000-0000-4000-a000-000000000002',
                        'c7000000-0000-4000-a000-000000000003')
             and source = 'system' and company_entity_id is null and archived_at is null) <> 3
      then 'MISSING — a work-queue report is absent or archived. Run 20261030060000_work_queue_reports.sql'
    when not exists (select 1 from public.silo_chat_saved_reports
                      where id = 'c7000000-0000-4000-a000-000000000001'
                        and queries_run[1] like '%public.on_deck_proposals%')
      then 'MISSING — Open work does not list On Deck drafts. Run 20261030080000_open_work_on_deck.sql'
    -- Never point a global report at a matview: no RLS there.
    when exists (select 1 from public.silo_chat_saved_reports r, unnest(r.queries_run) q
                  where r.id in ('c7000000-0000-4000-a000-000000000001',
                                 'c7000000-0000-4000-a000-000000000002',
                                 'c7000000-0000-4000-a000-000000000003')
                    and q ~ '_mv\M')
      then 'BROKEN — a work-queue report reads a materialized view, which has no RLS and would show every company''s rows'
    when exists (
      select 1 from public.silo_chat_saved_reports r
        join public.silo_report_tieouts t on t.report_id = r.id
       where r.id in ('c7000000-0000-4000-a000-000000000001',
                      'c7000000-0000-4000-a000-000000000002',
                      'c7000000-0000-4000-a000-000000000003')
         and t.enabled
         and t.check_sql not like '%' || md5(r.queries_run::text || r.parameters::text) || '%')
      then 'BROKEN — a work-queue report''s tie-outs still guard the previous definition, so report-tieouts-nightly will read NO DATA. Re-run the tie-out block of 20261030060000_work_queue_reports.sql'
    else 'ok'
  end as status;

-- MCP report speed (20261030070000). A bare active_company_id() in a policy is
-- evaluated once per row, which through an integration token is a grant
-- lookup per row: Sales by Channel went 2.6s in the app to 20.4s over MCP.
-- The touch must not wait on a parallel call's row lock (authenticator's
-- lock_timeout is 8s), and the integration role gets 30s.
select 'MCP report speed' as check_name,
  case
    when exists (
      select 1 from pg_policies p
       where p.schemaname = 'public'
         and p.tablename in ('search_console_query_daily', 'search_console_page_daily', 'search_console_site_daily',
                             'shopify_order_lines', 'shopify_orders', 'shopify_channel_map', 'sales_by_day',
                             'inventory_on_hand', 'products_master', 'locations', 'factories',
                             'meta_ad_performance_daily', 'meta_ad_creatives', 'marketing_kpis_daily',
                             'redo_marketing_daily', 'redo_marketing_messages',
                             'po_headers', 'po_lines', 'incoming_shipments', 'shipment_bookings',
                             'launch_tasks', 'launch_calendar', 'launch_channel_items', 'payment_requests',
                             'card_transactions', 'card_import_batches', 'journal_adjustments')
         and (coalesce(p.qual, '') ~ '(?<!SELECT )(?<![A-Za-z0-9_])(public\.)?active_company_id\(\)'
           or coalesce(p.with_check, '') ~ '(?<!SELECT )(?<![A-Za-z0-9_])(public\.)?active_company_id\(\)'))
      then 'SLOW — a report table''s policy calls active_company_id() once per row again, so MCP reports time out. Run section 1 of 20261030070000_mcp_report_speed.sql'
    when pg_get_functiondef('public.silo_api_touch_grant()'::regprocedure) not ilike '%for update skip locked%'
      then 'BROKEN — silo_api_touch_grant() waits on the grant row lock, so parallel MCP calls fail at lock_timeout. Run 20261030070000_mcp_report_speed.sql'
    when not exists (select 1 from pg_roles r, unnest(r.rolconfig) c
                      where r.rolname = 'silo_integration' and c = 'statement_timeout=30s')
      then 'DRIFT — silo_integration statement_timeout is not 30s'
    else 'ok'
  end as status;

-- Developer API company reports (20261030090000): the MCP / API catalog can
-- list a company's saved reports and the runner runs them read-only.
select 'Developer API company reports' as check_name,
  case
    when to_regprocedure('public.silo_api_list_reports(text)') is null
      then 'MISSING — company saved reports are not listable over MCP. Run 20261030090000_developer_api_company_reports.sql'
    when not has_function_privilege('silo_integration', 'public.silo_api_list_reports(text)', 'execute')
      then 'BROKEN — a connection cannot list company reports'
    else 'ok'
  end as status;

-- Payment request completion sync (20261030120000): completed, workflow_status
-- and date_completed cannot contradict each other. The browser writes
-- payment_requests directly, so the invariant has to be enforced in the
-- database, not only in the Request Manager page.
select 'Payment request completion sync' as check_name,
  case
    when to_regprocedure('public.payment_request_sync_completion()') is null
      then 'MISSING — a completed payment request can still read workflow_status ''new''. Run 20261030120000_payment_request_completion_status_sync.sql'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.payment_requests'::regclass
                        and tgname = 'trg_payment_request_sync_completion'
                        and not tgisinternal)
      then 'MISSING — trg_payment_request_sync_completion is not on payment_requests'
    when exists (select 1 from public.payment_requests
                  where completed
                    and coalesce(workflow_status, '') <> all (array['paid', 'rejected', 'cancelled']))
      then 'DRIFT — completed payment requests are sitting in a non-terminal workflow_status'
    when exists (select 1 from public.payment_requests where completed and date_completed is null)
      then 'DRIFT — completed payment requests with no date_completed'
    else 'ok'
  end as status;

-- Product sample stage dates (20261030130000): entering a pipeline stage
-- stamps the paired date. Before this, 169 of 171 warehouse_ready samples on
-- Baseballism had no warehouse_ready_at and sample lead time was unmeasurable.
-- DRIFT here means the trigger is installed but a row got past it, or the
-- backfill never ran.
select 'Product sample stage dates' as check_name,
  case
    when to_regprocedure('public.product_sample_stamp_stage_date()') is null
      then 'MISSING — a sample can enter a stage with no date. Run 20261030130000_product_sample_stage_dates.sql'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.product_samples'::regclass
                        and tgname = 'trg_product_sample_stage_date'
                        and not tgisinternal)
      then 'MISSING — trg_product_sample_stage_date is not on product_samples'
    else 'ok'
  end as status;
-- Deliberately NOT checked here: a current warehouse_ready/picked_up sample
-- whose paired date is NULL. That looks like a missed backfill and is also the
-- exact shape of a legitimate row -- enter the stage (which logs the
-- transition), then clear the date and save without changing status, which the
-- trigger preserves on purpose and the test suite requires. An absence-only
-- condition cannot tell the two apart from stored state alone, so it would
-- report DRIFT forever on a valid row. The structural checks above are what
-- this file can honestly assert; the backfill itself is proved by
-- scripts/tests/product-sample-stage-dates-database.test.mjs against the
-- committed migration. Found in review on PR #1084.

-- Launch readiness live status (20261030140000): launch_product_readiness
-- .live_status has no writer, so it reads 'not_live' for every row including
-- products that are published and selling. The view derives it from the
-- catalog, and the chat/MCP catalog has to point the model at the view --
-- otherwise a connection reads the stored column and states something false.
select 'Launch readiness live status' as check_name,
  case
    when to_regclass('public.launch_product_readiness_v') is null
      then 'MISSING — live_status is not derived anywhere. Run 20261030140000_launch_product_readiness_live_derived.sql'
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'launch_product_readiness_v'
                        and coalesce(description, '') like '%USE THIS, not the base table%')
      then 'MISSING — launch_product_readiness_v is not described in the chat/MCP catalog'
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'launch_product_readiness'
                        and coalesce(description, '') like '%UNWRITTEN COLUMNS%')
      then 'MISSING — the base table does not warn that live_status is never written'
    else 'ok'
  end as status;

-- Catalog status traps (20261030150000): the four discrepancies that are not
-- defects to repair -- an unmaintained column, a missing date column, Shopify's
-- own behaviour, and two legitimate grains. The only thing between them and a
-- bot stating something false is this catalog text, and a catalog refresh or a
-- description rewrite can drop it silently, so it is verified like any other
-- contract.
select 'Catalog status traps' as check_name,
  coalesce((
    select 'MISSING — ' || string_agg(t.relname || ' (' || t.marker || ')', ', ')
      from (values
              ('launch_calendar',   'STATUS IS NOT MAINTAINED'),
              ('po_headers',        'NO ARRIVAL DATE ON THIS TABLE'),
              ('shopify_orders',    'CANCELLED ORDERS KEEP THEIR FINANCIAL STATUS'),
              ('redo_returns',      'STATUS EXISTS AT TWO GRAINS'),
              ('redo_return_items', 'STATUS EXISTS AT TWO GRAINS'),
              ('po_status_history', 'WHERE PO DATES THAT ACTUALLY HAPPENED LIVE'),
              ('incoming_shipments', 'NOT a complete record')
           ) as t(relname, marker)
     where not exists (select 1 from public.silo_chat_schema_catalog c
                        where c.relname = t.relname
                          and coalesce(c.description, '') like '%' || t.marker || '%')
  ), 'ok') as status;

-- Windsor tenant broker (20261102220000): one Windsor owner key serves every
-- company, so the account -> company mapping IS the tenant boundary. Link
-- tokens are capabilities no client may read; accounts are readable only by
-- admins of their own company; one account belongs to one company; and an
-- account's company is the company of the link it came through.
select 'Windsor tenant broker' as check_name,
  case
    when to_regclass('public.windsor_links') is null or to_regclass('public.windsor_linked_accounts') is null
      then 'MISSING — run 20261102220000_windsor_connections.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.windsor_links'::regclass)
      or not (select relrowsecurity from pg_class where oid = 'public.windsor_linked_accounts'::regclass)
      then 'CRITICAL — RLS is off on a Windsor table'
    when has_table_privilege('authenticated', 'public.windsor_links', 'select')
      or has_table_privilege('anon', 'public.windsor_links', 'select')
      then 'CRITICAL — a client role can read Windsor link tokens'
    when has_table_privilege('anon', 'public.windsor_linked_accounts', 'select')
      or has_table_privilege('authenticated', 'public.windsor_linked_accounts', 'insert')
      or has_table_privilege('authenticated', 'public.windsor_linked_accounts', 'update')
      or has_table_privilege('authenticated', 'public.windsor_linked_accounts', 'delete')
      then 'CRITICAL — a client role can write Windsor accounts, or anon can read them'
    when exists (select 1 from pg_policy where polrelid = 'public.windsor_links'::regclass)
      then 'CRITICAL — windsor_links has a policy; no client may ever read a link token'
    -- Keep the original admin surface and admit only the new executor policy.
    -- The live authorization check below separately requires its installation.
    when not exists (select 1 from pg_policy
      where polrelid='public.windsor_linked_accounts'::regclass
        and polname='windsor_linked_accounts_admin_select')
      or exists (select 1 from pg_policy p
        where p.polrelid='public.windsor_linked_accounts'::regclass
          and not coalesce((
            (p.polname='windsor_linked_accounts_admin_select' and p.polcmd='r'
              and p.polpermissive and p.polroles=array['authenticated'::regrole::oid]
              and p.polwithcheck is null
              and regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]','','g')
                = '((company_entity_id=active_company_id())ANDis_admin_user())')
            or (p.polname='windsor_linked_accounts_mcp_select' and p.polcmd='r'
              and p.polpermissive and p.polroles=array[to_regrole('silo_api_exec')::oid]
              and p.polwithcheck is null
              and regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]','','g')
                = '((company_entity_id=(SELECTactive_company_id()ASactive_company_id))ANDmcp_enabled)')),false))
      then 'CRITICAL — Windsor policies differ from company-admin SELECT and published company-executor SELECT'
    when not exists (select 1 from pg_constraint
                      where conrelid = 'public.windsor_linked_accounts'::regclass
                        and conname = 'windsor_linked_accounts_account_uniq' and contype = 'u')
      then 'CRITICAL — one Windsor account can be attributed to two companies'
    when not exists (select 1 from pg_constraint
                      where conrelid = 'public.windsor_linked_accounts'::regclass
                        and conname = 'windsor_linked_accounts_link_fk' and contype = 'f'
                        and array_length(conkey, 1) = 2)
      then 'CRITICAL — an account''s company is not tied to the company of its link'
    else 'ok'
  end as status;

-- Windsor sync (20261103060000): Windsor rows land under the company of the
-- account's mapping row; klaviyo_performance_daily is readable only within
-- the active company and writable only by the sync (service role).
select 'Windsor sync' as check_name,
  case
    when to_regclass('public.klaviyo_performance_daily') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'windsor_linked_accounts'
                        and column_name = 'history_from')
      then 'MISSING — run 20261103060000_windsor_sync.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.klaviyo_performance_daily'::regclass)
      then 'CRITICAL — RLS is off on klaviyo_performance_daily'
    when has_table_privilege('anon', 'public.klaviyo_performance_daily', 'select')
      or has_table_privilege('authenticated', 'public.klaviyo_performance_daily', 'insert')
      or has_table_privilege('authenticated', 'public.klaviyo_performance_daily', 'update')
      or has_table_privilege('authenticated', 'public.klaviyo_performance_daily', 'delete')
      then 'CRITICAL — a client role can write klaviyo_performance_daily, or anon can read it'
    when (select count(*) from pg_policy where polrelid = 'public.klaviyo_performance_daily'::regclass) <> 1
      or not exists (select 1 from pg_policy
                      where polrelid = 'public.klaviyo_performance_daily'::regclass
                        and polcmd = 'r'
                        and pg_get_expr(polqual, polrelid) like '%active_company_id()%')
      then 'CRITICAL — klaviyo_performance_daily is not select-only within the active company'
    when not exists (select 1 from pg_constraint
                      where conrelid = 'public.sync_jobs'::regclass
                        and conname = 'sync_jobs_job_type_check'
                        and pg_get_constraintdef(oid) like '%windsor_sync%')
      then 'MISSING — sync_jobs does not accept windsor_sync'
    else 'ok'
  end as status;

-- Windsor any connector (20261103080000): connectors with no table of their
-- own land in windsor_metrics_daily (select within the active company only,
-- written only by the sync); marketing_kpis_daily accepts any well-formed
-- platform name so a new ad platform needs no migration.
select 'Windsor any connector' as check_name,
  case
    when to_regclass('public.windsor_metrics_daily') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'windsor_linked_accounts'
                        and column_name = 'refused_fields')
      then 'MISSING — run 20261103080000_windsor_any_connector.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.windsor_metrics_daily'::regclass)
      then 'CRITICAL — RLS is off on windsor_metrics_daily'
    when has_table_privilege('anon', 'public.windsor_metrics_daily', 'select')
      or has_table_privilege('authenticated', 'public.windsor_metrics_daily', 'insert')
      or has_table_privilege('authenticated', 'public.windsor_metrics_daily', 'update')
      or has_table_privilege('authenticated', 'public.windsor_metrics_daily', 'delete')
      then 'CRITICAL — a client role can write windsor_metrics_daily, or anon can read it'
    when (select count(*) from pg_policy where polrelid = 'public.windsor_metrics_daily'::regclass) <> 1
      or not exists (select 1 from pg_policy
                      where polrelid = 'public.windsor_metrics_daily'::regclass
                        and polcmd = 'r'
                        and pg_get_expr(polqual, polrelid) like '%active_company_id()%')
      then 'CRITICAL — windsor_metrics_daily is not select-only within the active company'
    when not exists (select 1 from pg_constraint
                      where conrelid = 'public.marketing_kpis_daily'::regclass
                        and conname = 'marketing_kpis_daily_platform_check'
                        and pg_get_constraintdef(oid) like '%~%')
      then 'MISSING — marketing_kpis_daily still limits platform to a fixed list'
    when to_regclass('public.windsor_field_mappings') is null
      or not exists (select 1 from pg_trigger
                      where tgrelid = 'public.windsor_field_mappings'::regclass
                        and tgname = 'windsor_field_mappings_rewind')
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'windsor_linked_accounts'
                        and column_name = 'mapping_generation')
      or not exists (select 1 from pg_proc
                      where oid = 'public.windsor_field_mappings_rewind()'::regprocedure
                        and prosrc like '%history_from = null%'
                        and prosrc like '%mapping_generation = mapping_generation + 1%')
      then 'MISSING — windsor_field_mappings, its history rewind or mapping_generation'
    when not (select relrowsecurity from pg_class where oid = 'public.windsor_field_mappings'::regclass)
      or has_table_privilege('anon', 'public.windsor_field_mappings', 'select')
      or (select count(*) from pg_policy where polrelid = 'public.windsor_field_mappings'::regclass) <> 1
      or not exists (select 1 from pg_policy
                      where polrelid = 'public.windsor_field_mappings'::regclass
                        and pg_get_expr(polqual, polrelid) like '%active_company_id()%'
                        and pg_get_expr(polqual, polrelid) like '%is_admin_user()%'
                        and pg_get_expr(polwithcheck, polrelid) like '%active_company_id()%'
                        and pg_get_expr(polwithcheck, polrelid) like '%is_admin_user()%')
      then 'CRITICAL — windsor_field_mappings is not confined to admins of the active company'
    else 'ok'
  end as status;

-- ── Catalog coverage for bots (20261103190000) ─────────────────────────────
-- The catalog's curated description/keywords are what Ask SILO's schema map and
-- the MCP describe_tables tool serve, and refresh_chat_schema_catalog()
-- preserves them -- so a relation that has lost them means the migration was
-- never applied or somebody edited the rows away, and a bot goes back to
-- guessing column names on the ledger, payroll, AR, AP and PO surface.
select 'chat catalog coverage' as check_name,
  case
    when to_regclass('public.silo_chat_schema_catalog') is null
      then 'MISSING — silo_chat_schema_catalog'
    when exists (
      select 1 from public.silo_chat_schema_catalog
       where not is_hidden
         and relname in (
           'shopify_client_credentials', 'shopify_install_states',
           'shopify_pending_installs', 'billing_checkout_claims',
           'stripe_connect_setup_claims', 'sample_notification_claims',
           'card_coding_preparation_claims', 'po_sequences',
           'onboarding_interest_rate_buckets', 'qbo_history_staging_sections',
           'qbo_history_staging_lines'
         ))
      then 'CRITICAL — an install/claim/credentials table is visible to the model and to the query tool'
    when exists (
      select 1 from public.silo_chat_schema_catalog
       where (keywords is null or description is null or btrim(description) = '')
         and relname in (
           'ledger_entries', 'ledger_lines', 'silo_ledger_lines_v',
           'accounting_accounts', 'accounting_coa_map', 'accounting_journal_register',
           'accounting_journal_lines_v', 'accounting_journal_sources_v',
           'accounting_ledger_v',
           'journal_adjustments_v', 'journal_adjustment_lines', 'schedule_items',
           'schedule_item_balances_v', 'fixed_asset_balances_v',
           'card_transactions_v', 'card_coding_effective_lines',
           'card_coding_suggestions_v', 'card_coding_rules', 'payroll_register_lines',
           'payroll_register_monthly_v', 'payroll_employee_cost_v',
           'payroll_department_cost_v', 'ar_invoices', 'ar_invoice_workbench_v',
           'ar_customer_rollup_v', 'ar_contact_log', 'payment_requests_v',
           'payment_request_activity_v', 'mail_items_v', 'v_po_header_summary',
           'v_po_arrival', 'v_po_shipment_lines', 'incoming_shipment_lines',
           'v_shipment_booking_summary', 'v_po_costing_summary',
           'product_lead_time_v', 'reorder_plan_v', 'demand_coverage_base_v',
           'shopify_draft_orders', 'shopify_payouts', 'shopify_attribution_days',
           'silo_attribution_campaigns_v', 'search_console_query_rollup_v',
           'facebook_page_insights_daily', 'instagram_account_insights_daily',
           'wow_sales_daily_type_v', 'sales_exception_summary_v',
           'shopify_channel_map', 'shopify_location_mappings', 'product_tags',
           'inventory_workboard_mv', 'tasks_v', 'launch_tasks', 'profiles',
           'entity_memberships', 'entities', 'comp_adjustment_requests_v',
           'product_samples_v', 'customer_accounts_v', 'revenue_projection_history',
           'silo_report_tieouts', 'silo_chat_saved_reports_v', 'sync_jobs'
         ))
      then 'MISSING — a relation seeded by 20261103190000 has lost its description or keywords'
    else 'ok'
  end as status;

select 'Windsor sync consent' as check_name,
  case when exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'windsor_linked_accounts'
      and column_name = 'sync_enabled' and data_type = 'boolean'
      and is_nullable = 'NO' and column_default = 'false')
    and not has_table_privilege('authenticated', 'public.windsor_linked_accounts', 'UPDATE')
    and not has_table_privilege('anon', 'public.windsor_linked_accounts', 'UPDATE')
  then 'ok' else 'BROKEN: Windsor sync consent default/grants' end as status;

select 'Windsor live MCP authorization' as check_name,
  case when exists (select 1 from information_schema.columns where table_schema='public'
    and table_name='windsor_linked_accounts' and column_name='mcp_enabled'
    and is_nullable='NO' and column_default='false')
    and exists (select 1 from pg_proc p join pg_roles r on r.oid=p.proowner
      where p.oid=to_regprocedure('public.silo_api_windsor_connections(uuid,integer)')
        and r.rolname='silo_api_exec' and not r.rolsuper and not r.rolbypassrls and p.prosecdef)
    and not coalesce(has_function_privilege('anon',to_regprocedure('public.silo_api_windsor_connections(uuid,integer)'),'EXECUTE'),true)
    and not coalesce(has_function_privilege('authenticated',to_regprocedure('public.silo_api_windsor_connections(uuid,integer)'),'EXECUTE'),true)
    and exists (select 1 from pg_policies where schemaname='public' and tablename='windsor_linked_accounts'
      and policyname='windsor_linked_accounts_mcp_select' and qual like '%active_company_id%' and qual like '%mcp_enabled%')
  then 'ok' else 'BROKEN: live connector authorization/defaults' end as status;

-- 20261103230000: live MCP use must record grant activity (after the scope
-- check, never before), or an actively used connection idles out at 30 days.
select 'Windsor live MCP activity' as check_name,
  case when exists (select 1 from pg_proc p
    where p.oid=to_regprocedure('public.silo_api_windsor_connections(uuid,integer)')
      and strpos(p.prosrc,'perform public.silo_api_touch_grant();')>0
      and strpos(p.prosrc,'perform public.silo_api_require_scope(''data:read'');')>0
      and strpos(p.prosrc,'perform public.silo_api_require_scope(''data:read'');')
          < strpos(p.prosrc,'perform public.silo_api_touch_grant();'))
  then 'ok' else 'MISSING: run 20261103230000_windsor_live_mcp_activity.sql (live MCP use does not record activity)' end as status;

-- 20261103233717: bots see connected sources under neutral names only.
select 'connected sources neutral names' as check_name,
  case when to_regclass('public.connected_source_metrics_daily_v') is not null
    and exists (select 1 from pg_class where oid='public.connected_source_metrics_daily_v'::regclass
                and 'security_invoker=true' = any(reloptions))
    and exists (select 1 from public.silo_chat_schema_catalog where relname='connected_source_metrics_daily_v' and not is_hidden)
    and not exists (select 1 from public.silo_chat_schema_catalog
                     where not is_hidden and (relname ilike '%windsor%' or description ilike '%windsor%'
                       or keywords::text ilike '%windsor%'))
  then 'ok' else 'MISSING: run 20261103233717_connected_sources_neutral_names.sql (a connected AI sees the vendor name)' end as status;

-- ── Feed health, the surface that makes a stalled sync visible (20261103220000) ──
-- A missing table or a widened policy here is worse than no surface at all: a
-- freshness card that cannot be trusted is read as reassurance. The report's
-- own 48-hour tie-out covers the reconciler stopping; this covers the shape.
select 'integration feed health' as check_name,
  case
    when to_regclass('public.integration_feed_health') is null
      then 'MISSING — integration_feed_health (20261103220000 not applied)'
    when not (select relrowsecurity from pg_class where oid = 'public.integration_feed_health'::regclass)
      or has_table_privilege('anon', 'public.integration_feed_health', 'select')
      or has_table_privilege('authenticated', 'public.integration_feed_health', 'insert')
      or has_table_privilege('authenticated', 'public.integration_feed_health', 'update')
      or has_table_privilege('authenticated', 'public.integration_feed_health', 'delete')
      then 'CRITICAL — a client role can write integration_feed_health, or anon can read it'
    when (select count(*) from pg_policy where polrelid = 'public.integration_feed_health'::regclass) <> 1
      or not exists (select 1 from pg_policy
                      where polrelid = 'public.integration_feed_health'::regclass
                        and polcmd = 'r'
                        and pg_get_expr(polqual, polrelid) like '%active_company_id()%')
      then 'CRITICAL — integration_feed_health is not select-only within the active company'
    when to_regclass('public.silo_feed_health_v') is null
      or not exists (select 1 from pg_class where relname = 'silo_feed_health_v'
                      and 'security_invoker=true' = any(reloptions))
      then 'CRITICAL — silo_feed_health_v is missing or does not run as its caller'
    when not exists (select 1 from public.silo_chat_saved_reports
                      where id = 'c8000000-0000-4000-a000-000000000001'
                        and source = 'system' and company_entity_id is null
                        and archived_at is null)
      then 'MISSING — the Data freshness system report'
    when (select count(*) from public.silo_report_tieouts
           where report_id = 'c8000000-0000-4000-a000-000000000001') < 2
      then 'MISSING — the Data freshness report has lost a tie-out, including the one that catches the reconciler stopping'
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'silo_feed_health_v' and keywords is not null
                        and description like '%BLANK IS NOT ZERO%')
      then 'MISSING — the catalog no longer tells a bot to check feed health before calling data missing'
    else 'ok'
  end as status;


-- ── Meta custom conversions (20261104000500) ────────────────────────────────
-- The events Ads Manager shows and SILO used to discard. The sync writes these
-- tables in its own try/catch, so a missing table is SILENT in the nightly log:
-- this check is the only place it surfaces.
select
  case
    when to_regclass('public.meta_custom_conversion_daily') is null
      then 'MISSING — meta_custom_conversion_daily (20261104000500 not applied)'
    when to_regclass('public.meta_custom_conversions') is null
      then 'MISSING — meta_custom_conversions name lookup'
    when to_regclass('public.meta_custom_conversion_daily_v') is null
      then 'MISSING — meta_custom_conversion_daily_v'
    when not exists (select 1 from pg_class where relname = 'meta_custom_conversion_daily_v'
                      and 'security_invoker=true' = any(reloptions))
      then 'CRITICAL — meta_custom_conversion_daily_v does not run as its caller'
    when not (select relrowsecurity from pg_class where oid = 'public.meta_custom_conversion_daily'::regclass)
      or has_table_privilege('anon', 'public.meta_custom_conversion_daily', 'select')
      or has_table_privilege('authenticated', 'public.meta_custom_conversion_daily', 'insert')
      or has_table_privilege('authenticated', 'public.meta_custom_conversion_daily', 'update')
      or has_table_privilege('authenticated', 'public.meta_custom_conversion_daily', 'delete')
      then 'CRITICAL — a client role can write meta_custom_conversion_daily, or anon can read it'
    when not exists (select 1 from pg_policy
                      where polrelid = 'public.meta_custom_conversion_daily'::regclass
                        and polcmd = 'r'
                        and pg_get_expr(polqual, polrelid) like '%active_company_id()%')
      then 'CRITICAL — meta_custom_conversion_daily is not scoped to the active company'
    when has_table_privilege('authenticated', 'public.meta_custom_conversions', 'insert')
      or has_table_privilege('anon', 'public.meta_custom_conversions', 'select')
      then 'CRITICAL — meta_custom_conversions is writable by a client role, or readable by anon'
    else 'ok'
  end as meta_custom_conversions_status;


-- ── Meta reach and frequency (20261104001000) ───────────────────────────────
select
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='marketing_kpis_daily'
                        and column_name='frequency')
      then 'MISSING — marketing_kpis_daily.frequency (20261104001000 not applied)'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='marketing_kpis_daily'
                        and column_name='reach')
      then 'MISSING — marketing_kpis_daily.reach'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='meta_ad_performance_daily'
                        and column_name='frequency')
      then 'MISSING — meta_ad_performance_daily.frequency'
    when not exists (select 1 from information_schema.columns
                      where table_schema='public' and table_name='meta_ad_performance_daily'
                        and column_name='reach')
      then 'MISSING — meta_ad_performance_daily.reach'
    -- The trap, not the column: a bot that sums reach or averages frequency
    -- reports a number that is simply wrong, and only the catalog can say so.
    when not exists (select 1 from public.silo_chat_schema_catalog
                      where relname = 'marketing_kpis_daily'
                        and description like '%reach is unique people%')
      then 'MISSING — the catalog no longer warns that reach and frequency are not additive'
    else 'ok'
  end as meta_reach_frequency_status;

-- Workspace menu preferences: active-company member reads, admin writes.
select 'workspace_module_visibility boundary' as check_name,
 case when c.relrowsecurity
   and has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE')
   and not has_table_privilege('authenticated', c.oid, 'DELETE')
   and not has_table_privilege('anon', c.oid, 'SELECT')
   and (select count(*) from pg_policies p where p.schemaname='public'
       and p.tablename='workspace_module_visibility'
       and coalesce(p.qual, p.with_check) like '%active_company_id%'
       and coalesce(p.qual, p.with_check) like '%is_active_user%') = 3
   and exists (select 1 from pg_policies p where p.schemaname='public'
       and p.tablename='workspace_module_visibility' and p.cmd='UPDATE'
       and p.qual like '%is_entity_admin%' and p.with_check like '%is_entity_admin%')
 then 'ok' else 'MISSING' end as status
from (values(to_regclass('public.workspace_module_visibility'))) t(oid)
left join pg_class c on c.oid=t.oid;

-- ── The record of what each AI connection did (20261103240000) ──────────────
-- Two things make this log worth having, and both are easy to lose silently:
-- the gate must stay VOLATILE (a STABLE function cannot insert, which is why
-- nothing was recorded before), and no client role may write or widely read a
-- record of who looked at the company's data.
select 'connection call log' as check_name,
  case
    when to_regclass('public.silo_api_call_log') is null
      then 'MISSING — silo_api_call_log (20261103240000 not applied)'
    when (select provolatile from pg_proc
           where oid = 'public.silo_api_require_scope(text)'::regprocedure) <> 'v'
      then 'BROKEN — silo_api_require_scope is not VOLATILE, so no call can be recorded'
    when not exists (select 1 from pg_proc
                      where oid = 'public.silo_api_record_call(text)'::regprocedure)
      then 'MISSING — silo_api_record_call'
    when position('silo_api_record_call' in
                  pg_get_functiondef('public.silo_api_require_scope(text)'::regprocedure)) = 0
      then 'BROKEN — the gate no longer records the call it just authorized'
    when not (select relrowsecurity from pg_class where oid = 'public.silo_api_call_log'::regclass)
      or has_table_privilege('authenticated', 'public.silo_api_call_log', 'insert')
      or has_table_privilege('authenticated', 'public.silo_api_call_log', 'update')
      or has_table_privilege('authenticated', 'public.silo_api_call_log', 'delete')
      or has_table_privilege('anon', 'public.silo_api_call_log', 'select')
      then 'CRITICAL — a client role can write the call log, or anon can read it'
    when (select count(*) from pg_policy
           where polrelid = 'public.silo_api_call_log'::regclass) <> 1
      or not exists (select 1 from pg_policy
                      where polrelid = 'public.silo_api_call_log'::regclass
                        and polcmd = 'r'
                        and pg_get_expr(polqual, polrelid) like '%active_company_id()%'
                        and pg_get_expr(polqual, polrelid) like '%is_exec_or_owner()%')
      then 'CRITICAL — the call log is not select-only to the approver and the company owner'
    when exists (select 1 from pg_proc p
                   join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public'
                    and p.proname in ('silo_api_describe_tables', 'silo_api_list_reports')
                    and p.provolatile <> 'v')
      then 'BROKEN — a catalog tool is STABLE again, so PostgREST runs it read-only and it records nothing (20261104030000)'
    -- 20261112030000: connections counted apart from tool use, failures kept.
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'silo_api_call_log'
                        and column_name = 'outcome')
      or to_regprocedure('public.silo_api_connect()') is null
      or to_regprocedure('public.silo_api_record_failure(text,text)') is null
      then 'MISSING — call log outcomes / connect probe (20261112030000 not applied)'
    when coalesce(has_function_privilege('anon', to_regprocedure('public.silo_api_record_failure(text,text)'), 'execute'), false)
      or coalesce(has_function_privilege('anon', to_regprocedure('public.silo_api_connect()'), 'execute'), false)
      then 'CRITICAL — anon can call the connect probe or write failure rows'
    when pg_get_functiondef(to_regprocedure('public.silo_api_connect()')) not like '%silo_api_record_call%'
      then 'BROKEN — silo_api_connect no longer records the connection'
    when pg_get_functiondef(to_regprocedure('public.silo_api_record_failure(text,text)')) not like '%silo_api_grant()%'
      then 'CRITICAL — silo_api_record_failure no longer takes the grant from the token'
    when pg_get_functiondef(to_regprocedure('public.silo_api_path_allowed()')) not like '%/rpc/silo_api_connect%'
      or pg_get_functiondef(to_regprocedure('public.silo_api_path_allowed()')) not like '%/rpc/silo_api_record_failure%'
      then 'BROKEN — the connect probe or failure record is off the API path, so the MCP server falls back and failures go unrecorded'
    -- 20261112050000: the log is the usage record, so the recorder deletes nothing.
    when pg_get_functiondef('public.silo_api_record_call(text)'::regprocedure) ~* 'delete\s+from'
      then 'BROKEN — silo_api_record_call deletes old call-log rows again (20261112050000 not applied?); the usage record must be kept'
    else 'ok'
  end as status;

-- ── work:write: a connection opening a task (20261104230000) ────────────────
-- The first write any AI connection has. What must stay true: the tool reaches
-- launch_tasks for the integration role ONLY (that role holds no table
-- privileges, so the function is the whole door), `authenticated` never gains
-- it by accident, the write ledger stays unwritable by any client role, and
-- the idempotency index exists -- without it a bot's retry opens a second task
-- nobody can tell from the first.
select 'work:write task tool' as check_name,
  case
    when to_regprocedure('public.silo_api_create_task(text, text, text, date, uuid, text, text, boolean)') is null
      then 'MISSING — silo_api_create_task (20261105000000 not applied)'
    when to_regclass('public.silo_api_writes') is null
      then 'MISSING — silo_api_writes'
    when (select provolatile from pg_proc
           where oid = to_regprocedure('public.silo_api_create_task(text, text, text, date, uuid, text, text, boolean)')) <> 'v'
      then 'BROKEN — silo_api_create_task is not VOLATILE, so PostgREST runs it read-only and no task can be written'
    when not has_function_privilege('silo_integration',
           to_regprocedure('public.silo_api_create_task(text, text, text, date, uuid, text, text, boolean)'), 'execute')
      then 'BROKEN — the integration role cannot call the one write tool it is meant to have'
    when has_function_privilege('authenticated',
           to_regprocedure('public.silo_api_create_task(text, text, text, date, uuid, text, text, boolean)'), 'execute')
      or has_function_privilege('anon',
           to_regprocedure('public.silo_api_create_task(text, text, text, date, uuid, text, text, boolean)'), 'execute')
      then 'CRITICAL — a browser role can call the connection write tool, which bypasses launch_tasks RLS'
    when position('/rpc/silo_api_create_task' in
                  pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      then 'BROKEN — the write path is not on the allowlist, so silo_check_request() refuses every call'
    when position('work:write' in
                  pg_get_functiondef('public.silo_api_consent(text, text[])'::regprocedure)) = 0
      then 'BROKEN — work:write is not an offerable scope, so nobody can grant it'
    when not exists (select 1 from pg_indexes
                      where tablename = 'silo_api_writes'
                        and indexname = 'silo_api_writes_idempotent')
      then 'BROKEN — the idempotency index is gone, so a retry opens a second task'
    when not (select relrowsecurity from pg_class where oid = 'public.silo_api_writes'::regclass)
      or has_table_privilege('authenticated', 'public.silo_api_writes', 'insert')
      or has_table_privilege('authenticated', 'public.silo_api_writes', 'update')
      or has_table_privilege('authenticated', 'public.silo_api_writes', 'delete')
      or has_table_privilege('anon', 'public.silo_api_writes', 'select')
      then 'CRITICAL — a client role can write the ledger that meters and caps connection writes'
    when position('answer_exists' in
                  pg_get_functiondef(to_regprocedure('public.silo_api_create_task(text, text, text, date, uuid, text, text, boolean)'))) = 0
      then 'BROKEN — the write tool no longer hands back the report instead of a task SILO already answers (20261105000000)'
    when (select count(*) from public.silo_chat_schema_catalog
           where relname like 'ar\_%' and not coalesce(is_hidden, false)) > 0
      then 'BROKEN — a retired AR relation is still in the index bots and Ask SILO are shown (20261105000000)'
    when to_regprocedure('public.silo_api_report_dashboard(uuid, uuid, uuid)') is null
      or position('silo_api_report_dashboard' in
                  pg_get_functiondef(to_regprocedure('public.silo_api_report_hint(uuid, uuid, text)'))) = 0
      then 'MISSING — the hint no longer names the dashboard a report is a tile of (20261105003000)'
    when has_function_privilege('authenticated',
           to_regprocedure('public.silo_api_report_dashboard(uuid, uuid, uuid)'), 'execute')
      or has_function_privilege('authenticated',
           to_regprocedure('public.silo_api_report_hint(uuid, uuid, text)'), 'execute')
      or has_function_privilege('silo_integration',
           to_regprocedure('public.silo_api_report_dashboard(uuid, uuid, uuid)'), 'execute')
      or has_function_privilege('silo_integration',
           to_regprocedure('public.silo_api_report_hint(uuid, uuid, text)'), 'execute')
      then 'CRITICAL — a client role can call a lookup that trusts the company and person it is handed, which names a colleague''s private dashboard or report (20261105003000)'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'launch_tasks'
                        and column_name = 'created_by_app')
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'silo_api_grants'
                        and column_name = 'writes_paused_at')
      then 'MISSING — launch_tasks.created_by_app or silo_api_grants.writes_paused_at'
    else 'ok'
  end as status;

-- ── A permission the person ticked cannot go missing (20261104234500) ──────
-- Both halves of the fix found by the first live work:write test: the consent
-- write refuses a scope it does not recognise (it used to drop it, storing a
-- connection without the permission that had just been approved), and
-- silo_api_scopes() exists for the MCP server's tool list, so a read-only
-- connection is not shown a write tool it would be refused.
select 'consent scope strictness' as check_name,
  case
    when to_regprocedure('public.silo_api_scopes()') is null
      then 'MISSING — silo_api_scopes (20261104234500 not applied)'
    when position('unknown_scope' in
                  pg_get_functiondef('public.silo_api_consent(text, text[])'::regprocedure)) = 0
      then 'BROKEN — consent drops an unrecognised scope silently again'
    when position('/rpc/silo_api_scopes' in
                  pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      then 'BROKEN — the scope read is not on the path allowlist, so tools/list cannot filter'
    when not has_function_privilege('silo_integration', to_regprocedure('public.silo_api_scopes()'), 'execute')
      then 'BROKEN — a connection cannot read its own scopes'
    when has_function_privilege('anon', to_regprocedure('public.silo_api_scopes()'), 'execute')
      then 'CRITICAL — anon can read a connection''s scopes'
    else 'ok'
  end as status;
-- Klaviyo native integration (20261109040000): SILO reads Klaviyo's own API
-- through a per-company connection carrying a credential, so even READING the
-- connection row is admin-only; the three data tables are select-only within
-- the active company and written only by the sync (service role); and both
-- queues accept the new vocabulary, without which a first sync cannot even be
-- enqueued.
select 'Klaviyo native integration' as check_name,
  case
    when to_regclass('public.klaviyo_connections') is null
      or to_regclass('public.klaviyo_messages') is null
      or to_regclass('public.klaviyo_message_performance') is null
      or to_regclass('public.klaviyo_flow_daily') is null
      or to_regclass('public.klaviyo_message_performance_v') is null
      or to_regclass('public.klaviyo_flow_daily_v') is null
      then 'MISSING — run 20261109040000_klaviyo_native_integration.sql'
    when exists (select 1 from unnest(array[
                   'klaviyo_connections', 'klaviyo_messages',
                   'klaviyo_message_performance', 'klaviyo_flow_daily',
                   'klaviyo_oauth_states']) as t(n)
                  where not (select relrowsecurity from pg_class
                              where oid = ('public.' || t.n)::regclass))
      then 'CRITICAL — RLS is off on a Klaviyo table'
    when has_table_privilege('anon', 'public.klaviyo_connections', 'select')
      or has_table_privilege('anon', 'public.klaviyo_message_performance', 'select')
      or has_table_privilege('anon', 'public.klaviyo_flow_daily', 'select')
      or has_table_privilege('anon', 'public.klaviyo_oauth_states', 'select')
      or has_table_privilege('authenticated', 'public.klaviyo_oauth_states', 'select')
      then 'CRITICAL — a Klaviyo table is readable by anon, or the PKCE verifier is readable by a client'
    when has_table_privilege('authenticated', 'public.klaviyo_messages', 'insert')
      or has_table_privilege('authenticated', 'public.klaviyo_message_performance', 'insert')
      or has_table_privilege('authenticated', 'public.klaviyo_flow_daily', 'insert')
      or has_table_privilege('authenticated', 'public.klaviyo_message_performance', 'update')
      or has_table_privilege('authenticated', 'public.klaviyo_flow_daily', 'update')
      then 'CRITICAL — a client role can write a Klaviyo data table'
    when not exists (select 1 from pg_policy
                      where polrelid = 'public.klaviyo_connections'::regclass
                        and pg_get_expr(polqual, polrelid) like '%is_admin_user()%')
      then 'CRITICAL — the Klaviyo connection row, which carries a credential, is not admin-only'
    when exists (select 1 from unnest(array[
                   'klaviyo_messages', 'klaviyo_message_performance', 'klaviyo_flow_daily']) as t(n)
                  where not exists (select 1 from pg_policy
                                     where polrelid = ('public.' || t.n)::regclass
                                       and polcmd = 'r'
                                       and pg_get_expr(polqual, polrelid) like '%active_company_id()%'))
      then 'CRITICAL — a Klaviyo data table is not select-only within the active company'
    when exists (select 1 from pg_class c
                  where c.relname in ('klaviyo_message_performance_v', 'klaviyo_flow_daily_v')
                    and c.relkind = 'v'
                    and coalesce((select option_value from pg_options_to_table(c.reloptions)
                                   where option_name = 'security_invoker'), 'false') <> 'true')
      then 'CRITICAL — a Klaviyo view is not security_invoker, so RLS does not apply through it'
    when not exists (select 1 from pg_constraint
                      where conrelid = 'public.sync_jobs'::regclass
                        and conname = 'sync_jobs_job_type_check'
                        and pg_get_constraintdef(oid) ~ '''klaviyo''')
      then 'MISSING — sync_jobs does not accept the klaviyo job type'
    when not exists (select 1 from pg_constraint
                      where conrelid = 'public.integration_bootstrap_jobs'::regclass
                        and contype = 'c'
                        and pg_get_constraintdef(oid) ~ '''klaviyo''')
      then 'MISSING — integration_bootstrap_jobs does not accept klaviyo, so a first sync cannot be queued'
    else 'ok'
  end as status;

-- Klaviyo audiences and account currency (20261110010000): the lists and
-- segments a campaign went to, named, and the account's own currency for SMS
-- cost. The audience table is company-readable and client-unwritable like the
-- other Klaviyo data tables.
select 'Klaviyo audiences and account currency' as check_name,
  case
    when to_regclass('public.klaviyo_audiences') is null
      then 'MISSING — run 20261110010000_klaviyo_audiences.sql'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'klaviyo_messages' and column_name = 'audiences')
      then 'MISSING — klaviyo_messages.audiences; run 20261110010000_klaviyo_audiences.sql'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'klaviyo_connections' and column_name = 'account_currency')
      then 'MISSING — klaviyo_connections.account_currency; run 20261110010000_klaviyo_audiences.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.klaviyo_audiences'::regclass)
      then 'CRITICAL — RLS is off on klaviyo_audiences'
    when has_table_privilege('anon', 'public.klaviyo_audiences', 'select')
      then 'CRITICAL — klaviyo_audiences is readable by anon'
    when has_table_privilege('authenticated', 'public.klaviyo_audiences', 'insert')
      or has_table_privilege('authenticated', 'public.klaviyo_audiences', 'update')
      or has_table_privilege('authenticated', 'public.klaviyo_audiences', 'delete')
      then 'CRITICAL — a client role can write klaviyo_audiences'
    when not exists (select 1 from pg_policy
                      where polrelid = 'public.klaviyo_audiences'::regclass
                        and polcmd = 'r'
                        and pg_get_expr(polqual, polrelid) like '%active_company_id()%')
      then 'CRITICAL — klaviyo_audiences is not select-only within the active company'
    when not exists (select 1 from pg_index i
                      where i.indrelid = 'public.klaviyo_audiences'::regclass and i.indisunique
                        and (select array_agg(a.attname::text order by k.ord)
                               from unnest(i.indkey) with ordinality as k(attnum, ord)
                               join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum)
                            = array['company_entity_id', 'kind', 'klaviyo_id'])
      then 'MISSING — the klaviyo_audiences identity is not unique, so each sync would add every list again'
    else 'ok'
  end as status;

-- Klaviyo audience on the performance report (20261111190000): the audience a
-- campaign was sent to, on the report and the tile that already existed rather
-- than a report of its own.
--
-- The last branch is the one that matters. The audience columns MUST stay
-- per-row subqueries: written as a join the view fans out to one row per
-- audience id, the report's DISTINCT ON collapses it back, and the result is a
-- correct row count with the wrong audience name against it. A structural
-- assertion is used rather than a count, because an account with one list per
-- campaign would pass a count either way.
select 'Klaviyo report audience' as check_name,
  case
    when to_regclass('public.klaviyo_message_performance_v') is null
      then 'MISSING — run 20261109040000_klaviyo_native_integration.sql'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'klaviyo_message_performance_v'
                        and column_name = 'audience_included')
      then 'MISSING — klaviyo_message_performance_v has no audience columns; run 20261111190000_klaviyo_report_audience.sql'
    when not exists (select 1 from public.silo_chat_saved_reports
                      where id = 'c9000000-0000-4000-a000-000000000001'
                        and queries_run::text like '%audience_included%')
      then 'MISSING — Email & SMS Performance (Klaviyo) does not select the audience; run 20261111190000_klaviyo_report_audience.sql'
    when (select count(*) from public.silo_report_tieouts
           where report_id = 'c9000000-0000-4000-a000-000000000001' and enabled) < 3
      then 'WEAK — Email & SMS Performance (Klaviyo) has lost a tie-out; re-run 20261111190000_klaviyo_report_audience.sql'
    when not exists (select 1 from public.silo_report_tieouts
                      where report_id = 'c9000000-0000-4000-a000-000000000001' and enabled
                        and name = 'The audience lookup does not multiply the measured rows')
      then 'WEAK — nothing checks that the audience lookup has not become a join, which would label a campaign with one of its lists and go unnoticed'
    when (select count(*) from public.klaviyo_message_performance_v)
         <> (select count(*) from public.klaviyo_message_performance)
      then 'BROKEN — klaviyo_message_performance_v returns a different number of rows than klaviyo_message_performance, so an audience lookup has become a join and a campaign is labelled with one of its lists'
    else 'ok'
  end as status;

-- Shopify order discount codes and refunds (20261110083000): the per-order
-- codes and refunded merchandise subtotal Affiliate Studio credits from. NULL
-- in either column means "not captured yet", never "none"; the view keeps that.
select 'Shopify order discount codes' as check_name,
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'shopify_orders' and column_name = 'discount_codes')
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'shopify_orders' and column_name = 'refunded_subtotal')
      or to_regclass('public.shopify_order_discount_codes_v') is null
      then 'MISSING — run 20261110083000_shopify_order_discount_codes.sql'
    when coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), 'false') <> 'true'
      then 'CRITICAL — shopify_order_discount_codes_v is not security_invoker, so order RLS does not apply through it'
    when has_table_privilege('anon', 'public.shopify_order_discount_codes_v', 'select')
      then 'CRITICAL — shopify_order_discount_codes_v is readable by anon'
    else 'ok'
  end as status
from pg_class c where c.oid = coalesce(to_regclass('public.shopify_order_discount_codes_v'), 'public.shopify_orders'::regclass);

-- Affiliate Studio (20261110084000, 085000, 086000). The money rules are in
-- the database, not the page, so each one is checked here by structure:
-- client roles cannot write what only a resolver, a gated function or the
-- service role may write; approving money uses the journal-entry gate, not
-- the manager gate; the ledger is append-only; an order is credited once
-- across programs; a ledger line is claimed by one payout; portal functions
-- and token hashes are unreachable from any client role.
select 'Affiliate Studio' as check_name,
  case
    when exists (select 1 from unnest(array[
                   'affiliate_program_managers','affiliate_programs','affiliate_prospect_sources','affiliate_discovery_runs',
                   'affiliate_prospects','affiliate_prospect_observations','affiliate_suppressions','affiliates',
                   'affiliate_access_tokens','affiliate_codes','affiliate_links','affiliate_outreach_batches',
                   'affiliate_outreach_drafts','affiliate_attributions','affiliate_commission_periods',
                   'affiliate_commission_ledger','affiliate_payout_accounts','affiliate_payouts','affiliate_payout_items',
                   'affiliate_notifications']) t(n) where to_regclass('public.' || t.n) is null)
      or to_regprocedure('public.affiliate_portal_accept_terms(text,text,integer,jsonb,text,text)') is null
      then 'MISSING — run 20261110084000_affiliate_studio.sql, 20261110085000_affiliate_studio_ledger.sql and 20261110086000_affiliate_portal.sql, in that order'
    -- The same-company twins are attached by a function a new affiliate
    -- migration calls (20261111181000), rather than a DO block somebody has
    -- to remember to re-run. Without it the twin check below is the only
    -- thing standing between a new table and a cross-company reference.
    when to_regprocedure('public.attach_affiliate_same_company_twins()') is null
      then 'MISSING — run 20261111181000_affiliate_same_company_twins_function.sql'
    -- Without this partial index the order -> code match detoasts
    -- discount_codes for EVERY order in its window, not only the ones that
    -- used a code: measured at 6.8-12.3s for 48 days of one company's orders
    -- against the 8s API statement timeout every caller shares. The nightly
    -- job and Studio's "Update commissions" are both cancelled, so an
    -- affiliate order never appears -- and nothing else goes red, because the
    -- orders themselves imported fine.
    when not exists (select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
                      where c.relname = 'shopify_orders_co_created_coded_idx')
      then 'MISSING — run 20261112220000_affiliate_order_match_index.sql (affiliate orders cannot be matched without it)'
    when exists (select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace
                  where s.nspname = 'public' and c.relkind = 'r' and c.relname like 'affiliate%' and not c.relrowsecurity)
      then 'CRITICAL — RLS is off on an affiliate table'
    when exists (select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace
                  where s.nspname = 'public' and c.relkind in ('r','v') and c.relname like 'affiliate%'
                    and has_table_privilege('anon', c.oid, 'select'))
      then 'CRITICAL — anon can read an affiliate table or view'
    when has_table_privilege('authenticated', 'public.affiliate_access_tokens', 'select')
      or exists (select 1 from information_schema.column_privileges
                  where table_schema = 'public' and table_name = 'affiliate_access_tokens' and column_name = 'token_hash'
                    and grantee in ('authenticated','anon'))
      then 'CRITICAL — a client role can read affiliate access token hashes'
    when exists (select 1 from unnest(array['affiliate_attributions','affiliate_payouts','affiliate_payout_items',
                                            'affiliate_payout_accounts','affiliate_discovery_runs','affiliate_access_tokens',
                                            'affiliate_notifications']) t(n)
                  where has_table_privilege('authenticated', 'public.' || t.n, 'insert')
                     or has_table_privilege('authenticated', 'public.' || t.n, 'update')
                     or has_table_privilege('authenticated', 'public.' || t.n, 'delete'))
      then 'CRITICAL — a client role can write an affiliate table that only a gated function or the service role may write'
    when has_table_privilege('authenticated', 'public.affiliate_commission_ledger', 'update')
      or has_table_privilege('authenticated', 'public.affiliate_commission_ledger', 'delete')
      or not exists (select 1 from pg_trigger where tgrelid = 'public.affiliate_commission_ledger'::regclass
                      and tgname = 'affiliate_ledger_append_only_trg' and tgenabled <> 'D')
      then 'CRITICAL — the affiliate commission ledger is not append-only'
    when exists (select 1 from unnest(array[
                   'public.affiliate_approve_period(uuid,text)','public.affiliate_approve_payout(uuid)',
                   'public.affiliate_mark_payout_paid(uuid,text,text)','public.affiliate_void_payout(uuid,text)']) f(sig)
                  where pg_get_functiondef(to_regprocedure(f.sig)) not like '%can_approve_affiliate_commissions()%')
      or pg_get_functiondef('public.can_approve_affiliate_commissions()'::regprocedure) like '%is_admin_user()%'
      then 'CRITICAL — approving affiliate money does not use the journal-entry gate'
    when pg_get_functiondef('public.affiliate_mark_payout_paid(uuid,text,text)'::regprocedure) not like '%0A000%'
      then 'CRITICAL — a non-manual (unbuilt) payout method can be recorded as paid'
    when exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                  where s.nspname = 'public' and p.proname like 'affiliate_portal%'
                    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))
      or has_function_privilege('authenticated', 'public.affiliate_issue_access_token(uuid,uuid,text,text,timestamptz,uuid,uuid,uuid)', 'execute')
      or has_function_privilege('anon', 'public.affiliate_issue_access_token(uuid,uuid,text,text,timestamptz,uuid,uuid,uuid)', 'execute')
      then 'CRITICAL — a client role can execute an affiliate portal or token function'
    when not exists (select 1 from pg_index i where i.indrelid = 'public.affiliate_attributions'::regclass and i.indisunique
                       and (select array_agg(a.attname::text order by k.ord)
                              from unnest(i.indkey) with ordinality as k(attnum, ord)
                              join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum)
                           = array['company_entity_id','shop_domain','order_id'])
      then 'CRITICAL — an order can be credited by more than one affiliate program'
    when not exists (select 1 from pg_index i where i.indrelid = 'public.affiliate_payout_items'::regclass and i.indisunique
                       and (select array_agg(a.attname::text order by k.ord)
                              from unnest(i.indkey) with ordinality as k(attnum, ord)
                              join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum)
                           = array['ledger_entry_id'])
      then 'CRITICAL — one commission line can be claimed by two payouts'
    when exists (select 1 from unnest(array[
                   'affiliate_commission_periods:affiliate_periods_guard_trg','affiliate_codes:affiliate_codes_guard_trg',
                   'affiliate_outreach_drafts:affiliate_outreach_drafts_guard_trg','affiliate_programs:affiliate_programs_terms_guard_trg',
                   'affiliate_suppressions:affiliate_suppressions_normalize_trg']) g(x)
                  where not exists (select 1 from pg_trigger
                                     where tgrelid = ('public.' || split_part(g.x, ':', 1))::regclass
                                       and tgname = split_part(g.x, ':', 2) and tgenabled <> 'D'))
      then 'CRITICAL — an affiliate guard trigger is missing (period approval, code overlap, outreach suppression, terms version or opt-out normalisation)'
    when exists (select 1 from pg_class c
                  where c.relname in ('affiliate_balances_v','affiliate_performance_v','affiliate_program_health_v')
                    and c.relkind = 'v'
                    and coalesce((select option_value from pg_options_to_table(c.reloptions)
                                   where option_name = 'security_invoker'), 'false') <> 'true')
      then 'CRITICAL — an affiliate view is not security_invoker, so RLS does not apply through it'
    when pg_get_viewdef('public.affiliate_access_token_state_v'::regclass) not like '%active_company_id()%'
      or exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'affiliate_access_token_state_v' and column_name = 'token_hash')
      then 'CRITICAL — the token state view (definer) lost its company filter or exposes the hash'
    -- Review cycle 1 of #1177: these held only by construction, so they are
    -- checked by structure here.
    when exists (select 1 from pg_constraint c
                  join pg_class cl on cl.oid = c.conrelid join pg_namespace n on n.oid = cl.relnamespace
                  join pg_class pl on pl.oid = c.confrelid
                  join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
                  join pg_attribute ca on ca.attrelid = c.conrelid and ca.attnum = c.conkey[1]
                 where c.contype = 'f' and n.nspname = 'public' and array_length(c.conkey, 1) = 1 and pa.attname = 'id'
                   and (cl.relname = 'affiliates' or cl.relname like 'affiliate\_%')
                   and (pl.relname = 'affiliates' or pl.relname like 'affiliate\_%')
                   and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attname = 'company_entity_id' and not a.attisdropped)
                   and exists (select 1 from pg_attribute a where a.attrelid = c.confrelid and a.attname = 'company_entity_id' and not a.attisdropped)
                   and not exists (select 1 from pg_constraint t
                                    where t.contype = 'f' and t.conrelid = c.conrelid and t.confrelid = c.confrelid
                                      and array_length(t.conkey, 1) = 2 and t.conkey[1] = c.conkey[1]))
      then 'CRITICAL — an affiliate reference has no same-company twin, so a row can point at another company''s program or affiliate'
    -- A SET NULL reference's twin must set the same column null
    -- (20261201214000). Beside CASCADE or RESTRICT, a NO ACTION twin is
    -- harmless -- the row goes either way, or the delete is refused either way
    -- -- so those are not asked about. Beside SET NULL it decides whether the
    -- delete happens at all: it works today only because the SET NULL trigger
    -- was created first and so fires first, leaving a NULL the composite
    -- tolerates. Built the other way round the same pair refuses the delete,
    -- and the guarantee at stake is that deleting a program KEEPS what SILO
    -- learned about the company's customers.
    when exists (select 1 from pg_constraint c
                  join pg_class cl on cl.oid = c.conrelid join pg_namespace n on n.oid = cl.relnamespace
                  join pg_class pl on pl.oid = c.confrelid
                  join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
                  join pg_constraint t on t.contype = 'f' and t.conrelid = c.conrelid
                       and t.confrelid = c.confrelid and array_length(t.conkey, 1) = 2
                       and t.conkey[1] = c.conkey[1]
                 where c.contype = 'f' and n.nspname = 'public' and array_length(c.conkey, 1) = 1 and pa.attname = 'id'
                   and (cl.relname = 'affiliates' or cl.relname like 'affiliate\_%')
                   and (pl.relname = 'affiliates' or pl.relname like 'affiliate\_%')
                   and c.confdeltype = 'n' and t.confdeltype <> 'n')
      then 'CRITICAL — a SET NULL affiliate reference has a NO ACTION same-company twin, so deleting the parent can be refused instead of keeping the row; re-run attach_affiliate_same_company_twins()'
    -- The money lock may be taken by the entry point itself OR by a '<name>_for'
    -- core it delegates to: 20261203080000 made build and approve thin gates over
    -- affiliate_build_payout_for / affiliate_approve_payout_for, which is safe
    -- because affiliate_lock_program_money() is a pg_advisory_xact_lock held for
    -- the whole transaction, so a lock taken one call deeper still covers the
    -- caller. A core only counts when NEITHER authenticated NOR anon can execute
    -- it, otherwise the gate is bypassable and the lock proves nothing.
    when exists (select 1 from unnest(array['public.affiliate_accrue_commissions(uuid,date,date,uuid)',
                                            'public.affiliate_build_payout(uuid,date)',
                                            'public.affiliate_approve_payout(uuid)']) f(sig)
                  cross join lateral (select pg_get_functiondef(to_regprocedure(f.sig)) as own) d
                  where d.own not like '%affiliate_lock_program_money(%'
                    and not exists (select 1 from pg_proc p
                                     join pg_namespace n on n.oid = p.pronamespace
                                    where n.nspname = 'public'
                                      and p.proname like 'affiliate\_%\_for'
                                      and d.own like '%' || p.proname || '(%'
                                      and pg_get_functiondef(p.oid) like '%affiliate_lock_program_money(%'
                                      and not has_function_privilege('authenticated', p.oid, 'execute')
                                      and not has_function_privilege('anon', p.oid, 'execute')))
      then 'CRITICAL — accrual or a payout step no longer takes the program money lock, directly or through a non-client-callable _for core, so overlapping runs can double-count'
    when pg_get_functiondef('public.affiliate_periods_guard()'::regprocedure) not like '%tg_op = ''INSERT''%'
      then 'CRITICAL — a commission period can be inserted already approved, skipping the money gate'
    when to_regprocedure('public.affiliate_managed_company()') is null
      or to_regprocedure('public.affiliate_claim_payout_export(uuid,uuid[],uuid)') is null
      or to_regclass('public.affiliate_period_totals_v') is null
      then 'MISSING — re-run 20261110084000 and 20261110085000 (review cycle 1 fixes)'
    when coalesce((select option_value from pg_options_to_table(
                     (select reloptions from pg_class where oid = 'public.affiliate_period_totals_v'::regclass))
                   where option_name = 'security_invoker'), 'false') <> 'true'
      then 'CRITICAL — affiliate_period_totals_v is not security_invoker, so ledger RLS does not apply through it'
    when to_regclass('public.sync_jobs') is not null
      and not exists (select 1 from pg_constraint where conrelid = 'public.sync_jobs'::regclass
                       and conname = 'sync_jobs_job_type_check' and pg_get_constraintdef(oid) ~ 'affiliate_discovery')
      then 'MISSING — sync_jobs does not accept the affiliate_discovery job type'
    else 'ok'
  end as status;

-- The past-customer badge (20261123210000): a discovered creator who has
-- already bought is badged on the prospect row. What must stay true: the
-- customer lookup exists with its indexes and RLS, no browser role can run
-- either function or write the lookup, and the orders-side index carries the
-- SAME customer-key expression the refresh uses -- if those two drift the
-- planner stops using it and the refresh goes back to scanning the orders
-- table, which is the 20261112220000 failure all over again.
select 'Affiliate past-customer badge' as check_name,
  case
    when to_regclass('public.company_customer_profiles') is null
      or to_regclass('public.company_customer_profile_state') is null
      or to_regprocedure('public.refresh_company_customer_profiles(uuid,timestamptz,timestamptz,integer)') is null
      or to_regprocedure('public.affiliate_match_prospect_customers(uuid,integer,interval)') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_prospects'
                        and column_name = 'customer_match_status')
      then 'MISSING — run 20261123210000_affiliate_past_customer_badge.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.company_customer_profiles'::regclass)
      or not (select relrowsecurity from pg_class where oid = 'public.company_customer_profile_state'::regclass)
      then 'CRITICAL — RLS is off on the customer lookup'
    when has_table_privilege('anon', 'public.company_customer_profiles', 'select')
      then 'CRITICAL — anon can read the customer lookup'
    when has_table_privilege('authenticated', 'public.company_customer_profiles', 'insert')
      or has_table_privilege('authenticated', 'public.company_customer_profiles', 'update')
      or has_table_privilege('authenticated', 'public.company_customer_profiles', 'delete')
      then 'CRITICAL — a client role can write the customer lookup'
    when has_function_privilege('authenticated', 'public.refresh_company_customer_profiles(uuid,timestamptz,timestamptz,integer)', 'execute')
      or has_function_privilege('anon', 'public.refresh_company_customer_profiles(uuid,timestamptz,timestamptz,integer)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_match_prospect_customers(uuid,integer,interval)', 'execute')
      or has_function_privilege('anon', 'public.affiliate_match_prospect_customers(uuid,integer,interval)', 'execute')
      then 'CRITICAL — a browser role can run the customer lookup or the prospect matcher'
    when not exists (select 1 from pg_class c where c.relname = 'shopify_orders_co_customer_key_idx')
      then 'MISSING — the orders customer-key index (the refresh scans every order without it)'
    when (select pg_get_indexdef(c.oid) from pg_class c where c.relname = 'shopify_orders_co_customer_key_idx')
           not like '%COALESCE(NULLIF(lower(btrim(customer_email))%cid:%customer_id%'
      then 'CRITICAL — the orders index no longer carries the refresh''s customer-key expression'
    when pg_get_functiondef(to_regprocedure('public.refresh_company_customer_profiles(uuid,timestamptz,timestamptz,integer)'))
           not like '%cid:%customer_id%'
      then 'CRITICAL — the refresh no longer uses the indexed customer key'
    -- Measured on production 2026-11-23: as one aggregate over the company's
    -- orders this plans a seq scan (727,177 rows, 7.32s cold) against the 8s
    -- timeout every caller shares. The per-customer LATERAL is what keeps the
    -- cost proportional to the window instead of the whole history.
    when pg_get_functiondef(to_regprocedure('public.refresh_company_customer_profiles(uuid,timestamptz,timestamptz,integer)'))
           not like '%cross join lateral%'
      then 'CRITICAL — the refresh aggregates the whole order history again instead of one pass per customer'
    -- A matching key expression is not enough: PostgreSQL only uses a PARTIAL
    -- index where it can prove the query is inside the predicate, so the
    -- per-customer pass has to carry it too (20261124001000).
    when (select count(*) from regexp_matches(
            pg_get_functiondef(to_regprocedure('public.refresh_company_customer_profiles(uuid,timestamptz,timestamptz,integer)')),
            'customer_email is not null or o?\.?customer_id is not null', 'g')) < 2
      then 'CRITICAL — the per-customer history pass dropped the index predicate and can scan the orders table'
    when pg_get_functiondef(to_regprocedure('public.affiliate_match_prospect_customers(uuid,integer,interval)'))
           not like '%c.company_entity_id = v_company%'
      then 'CRITICAL — the prospect matcher can read another company''s customers'
    -- 20261124010000: the name in the handle is matched too, because a
    -- discovered creator's profile name is usually a channel name
    -- ("Emily | Baseball Mama") while the matchable name is in the handle.
    -- Nothing below CALLS the helper, and every function here is looked up
    -- through to_regprocedure(), which returns null for a function that is not
    -- there. Both matter for the same reason: a call in a CASE arm is resolved
    -- when the statement is parsed, and a '...'::regprocedure cast is IMMUTABLE
    -- so the planner folds it before any arm runs -- either one would make this
    -- whole file error out on a database that has not had the migration applied
    -- yet, which is the very state it is run to report. The helper's behaviour
    -- is pinned on real PostgreSQL instead, in
    -- scripts/tests/affiliate-past-customer-database.test.mjs (H1, G2).
    when to_regprocedure('public.silo_handle_name_key(text)') is null
      then 'MISSING — run 20261124010000_affiliate_handle_name_match.sql'
    when has_function_privilege('anon', 'public.silo_handle_name_key(text)', 'execute')
      or has_function_privilege('authenticated', 'public.silo_handle_name_key(text)', 'execute')
      then 'CRITICAL — a browser role can run the handle-name helper'
    when pg_get_functiondef(to_regprocedure('public.silo_handle_name_key(text)')) not like '%silo_name_key%'
      or pg_get_functiondef(to_regprocedure('public.silo_handle_name_key(text)')) not like '%^.*/%'
      then 'CRITICAL — the handle-name helper no longer normalizes a handle into a name'
    when pg_get_functiondef(to_regprocedure('public.affiliate_match_prospect_customers(uuid,integer,interval)'))
           not like '%silo_handle_name_key%'
      then 'CRITICAL — the matcher reads the profile name only, so a creator named by their channel is never matched'
    else 'ok'
  end as status;

-- outreach:send (20261110093000): a connection takes affiliate outreach a
-- person approved and records each send; SILO sends nothing. What must stay
-- true: only the integration role can call the two tools, their helpers
-- (which trust their arguments) are callable by nobody, both paths are on the
-- allowlist, consent offers the scope, the tools are VOLATILE, the ledger
-- accepts the claim kind, and one key claims one batch.
select 'outreach:send tools' as check_name,
  case
    when to_regprocedure('public.silo_api_claim_outreach(uuid, integer, text)') is null
      or to_regprocedure('public.silo_api_mark_outreach_sent(uuid, text)') is null
      or not exists (select 1 from information_schema.columns where table_schema = 'public'
                      and table_name = 'affiliate_outreach_batches' and column_name = 'created_by_grant_id')
      or not exists (select 1 from information_schema.columns where table_schema = 'public'
                      and table_name = 'affiliate_outreach_drafts' and column_name = 'sent_via_app')
      then 'MISSING — run 20261110093000_affiliate_outreach_send_scope.sql'
    when exists (select 1 from pg_proc
                  where oid in (to_regprocedure('public.silo_api_claim_outreach(uuid, integer, text)'),
                                to_regprocedure('public.silo_api_mark_outreach_sent(uuid, text)'))
                    and provolatile <> 'v')
      then 'BROKEN — an outreach tool is not VOLATILE, so PostgREST runs it read-only'
    when not has_function_privilege('silo_integration', 'public.silo_api_claim_outreach(uuid, integer, text)', 'execute')
      or not has_function_privilege('silo_integration', 'public.silo_api_mark_outreach_sent(uuid, text)', 'execute')
      then 'BROKEN — the integration role cannot call the outreach tools'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_revoked']) r(role),
                  unnest(array['public.silo_api_claim_outreach(uuid, integer, text)',
                               'public.silo_api_mark_outreach_sent(uuid, text)']) f(fn)
                  where has_function_privilege(r.role, f.fn, 'execute'))
      then 'CRITICAL — a browser role can call an outreach tool, which acts for a grant without one'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration', 'silo_revoked']) r(role),
                  unnest(array['public.affiliate_can_manage_for(uuid, uuid)',
                               'public.silo_api_app_name(text, text)',
                               'public.silo_api_outreach_grant()',
                               'public.affiliate_outreach_mint_signup(uuid, uuid, uuid, text, uuid)']) f(fn)
                  where to_regprocedure(f.fn) is not null and has_function_privilege(r.role, f.fn, 'execute'))
      then 'CRITICAL — an outreach helper that trusts its arguments is callable by a client role'
    when position('/rpc/silo_api_claim_outreach' in pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      or position('/rpc/silo_api_mark_outreach_sent' in pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      then 'BROKEN — an outreach path is not on the allowlist, so silo_check_request() refuses every call'
    when position('outreach:send' in pg_get_functiondef('public.silo_api_consent(text, text[])'::regprocedure)) = 0
      then 'BROKEN — outreach:send is not an offerable scope, so nobody can grant it'
    when not exists (select 1 from pg_constraint where conrelid = 'public.silo_api_writes'::regclass
                      and conname = 'silo_api_writes_kind_check' and pg_get_constraintdef(oid) like '%outreach_claim%')
      then 'BROKEN — the write ledger refuses the outreach_claim kind, so every claim fails'
    when to_regclass('public.affiliate_outreach_batches_claim_once') is null
      then 'BROKEN — affiliate_outreach_batches_claim_once is missing, so a retried claim takes more outreach'
    else 'ok'
  end as status;

-- Affiliate outreach HTML (20261110110000): each claimed message also comes as
-- branded HTML with the signup link as a button. The builder escapes the
-- person's draft and is callable by no client role.
select 'Affiliate outreach HTML' as check_name,
  case
    when to_regprocedure('public.affiliate_outreach_html(text, text, text)') is null
      or position('affiliate_outreach_html' in pg_get_functiondef('public.silo_api_claim_outreach(uuid, integer, text)'::regprocedure)) = 0
      then 'MISSING — run 20261110110000_affiliate_outreach_html.sql'
    when position('Or open this link:' in public.affiliate_outreach_html('x', 'y', 'https://get-silo.com/v2/affiliates/join.html?t=a')) = 0
      then 'MISSING — run 20261110130000_affiliate_outreach_email_button.sql (the email has no visible link under the button)'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration', 'silo_revoked']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_outreach_html(text, text, text)', 'execute'))
      then 'BROKEN — a client role can call affiliate_outreach_html'
    when position('<script>' in public.affiliate_outreach_html('x', '<script>{signup_link}', 'https://get-silo.com/v2/affiliates/join.html?t=a')) > 0
      then 'CRITICAL — affiliate_outreach_html does not escape the draft'
    else 'ok'
  end as status;

-- Affiliate portal feed (20261110150000): brands share launches, products and
-- ads with affiliates; the portal reads them only through a valid portal link.
select 'Affiliate portal feed' as check_name,
  case
    when to_regclass('public.affiliate_feed_items') is null
      or to_regprocedure('public.affiliate_portal_feed(text)') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_programs' and column_name = 'store_url')
      then 'MISSING — run 20261110150000_affiliate_portal_feed.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.affiliate_feed_items'::regclass)
      then 'BROKEN — affiliate_feed_items has RLS off'
    when not exists (select 1 from pg_policy where polrelid = 'public.affiliate_feed_items'::regclass
                      and polname = 'affiliate_feed_items_write'
                      -- Matches both the company-wide gate and the per-program
                      -- one it became in 20261121210000.
                      and position('can_manage_affiliate_program' in pg_get_expr(polwithcheck, polrelid)) > 0)
      then 'BROKEN — sharing with affiliates is not limited to people who manage affiliate programs'
    when not exists (select 1 from pg_constraint where conname = 'affiliate_feed_items_path')
      then 'BROKEN — a shared item may point off the brand''s store'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_portal_feed(text)', 'execute'))
      then 'BROKEN — a client role can call affiliate_portal_feed'
    when position('''portal''' in pg_get_functiondef('public.affiliate_portal_feed(text)'::regprocedure)) = 0
      then 'BROKEN — the feed is readable with a signup link'
    else 'ok'
  end as status;

-- Per-program staff scope and the per-creator share audience (20261121210000).
-- Both mean "everything" when null, so this check is about the machinery
-- existing and still being closed to anon, not about anyone being scoped.
select 'Affiliate program scope' as check_name,
  case
    when to_regprocedure('public.can_manage_affiliate_program(uuid)') is null
      or to_regprocedure('public.affiliate_visible_program(uuid)') is null
      or to_regprocedure('public.affiliate_manager_scoped()') is null
      or to_regclass('public.affiliate_feed_audience') is null
      or to_regprocedure('public.affiliate_feed_set_audience(uuid,uuid[],uuid[])') is null
      or to_regprocedure('public.affiliate_program_scope_guard()') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_program_managers'
                        and column_name = 'program_id')
      then 'MISSING — run 20261121210000_affiliate_program_scoped_access.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.affiliate_feed_audience'::regclass)
      then 'BROKEN — affiliate_feed_audience has RLS off'
    when exists (select 1 from unnest(array['anon']) r(role)
                  where has_function_privilege(r.role, 'public.can_manage_affiliate_program(uuid)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_visible_program(uuid)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_manager_scoped()', 'execute'))
      then 'BROKEN — anon can ask who manages an affiliate program'
    when not has_function_privilege('authenticated', 'public.can_manage_affiliate_program(uuid)', 'execute')
      then 'BROKEN — the policies call a gate the signed-in role cannot execute'
    -- A grant that names no program still means every program, which is what
    -- every grant made before 2026-11-21 means. If that ever stops being true,
    -- everyone holding one silently loses access.
    when (select count(*) from pg_policy where polrelid = 'public.affiliates'::regclass
           and polname = 'affiliates_select'
           and position('affiliate_visible_program' in pg_get_expr(polqual, polrelid)) > 0) <> 1
      then 'BROKEN — reads are not scoped to the programs a manager holds'
    -- A policy is not the boundary for a SECURITY DEFINER function, and
    -- thirteen of those are callable by `authenticated` on the company gate
    -- alone. The trigger is what holds for those, so every affiliate table
    -- that carries a program must have all three of its triggers.
    when exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relkind = 'r'
                    and (c.relname = 'affiliates' or c.relname like 'affiliate\_%')
                    -- Company-level customer tables: program_id is history
                    -- only (20261124210000, 20261125233000).
                    and c.relname not in ('affiliate_customer_scans', 'affiliate_customer_social')
                    and exists (select 1 from pg_attribute a where a.attrelid = c.oid
                                 and a.attname = 'program_id' and not a.attisdropped)
                    and (select count(*) from pg_trigger t where t.tgrelid = c.oid
                          and t.tgname like '%\_program\_scope\_%' and t.tgenabled <> 'D') <> 3)
      then 'BROKEN — an affiliate table with a program has no scope guard, so a definer RPC can write across programs'
    -- And the reverse: a scope guard on a company-level customer table refuses
    -- a scoped manager's company-wide "Not them" (review of #1412).
    when exists (select 1 from pg_trigger t
                  where t.tgrelid in (to_regclass('public.affiliate_customer_scans'), to_regclass('public.affiliate_customer_social'))
                    and t.tgname like '%\_program\_scope\_%')
      then 'BROKEN — a company-level customer table carries a program-scope guard, so a scoped manager cannot decide a customer find'
    when has_function_privilege('anon', 'public.affiliate_feed_set_audience(uuid,uuid[],uuid[])', 'execute')
      then 'BROKEN — anon can change who a share is for'
    else 'ok'
  end as status;

-- Outreach stops when somebody joins (20261124140000): a live membership
-- closes that person's open recruiting drafts, so one cannot sit waiting for
-- an affiliate of this brand.
select 'Affiliate outreach closes on joining' as check_name,
  case
    when to_regprocedure('public.affiliate_outreach_close_when_joined()') is null
      then 'MISSING — run 20261124140000_affiliate_outreach_close_when_joined.sql'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.affiliates'::regclass
                        and tgname = 'affiliate_outreach_close_when_joined_trg' and tgenabled <> 'D')
      then 'BROKEN — a recruiting draft can sit open for somebody who already joined'
    when has_function_privilege('authenticated', 'public.affiliate_outreach_close_when_joined()', 'execute')
      then 'BROKEN — the outreach closer is client-callable'
    -- Closing a draft because they joined is not a decision to contact them,
    -- and the close runs inside the transaction that creates the membership:
    -- leaving 'signed_up' in the suppression check makes inviting a suppressed
    -- person fail at the invite (20261124140000).
    when position('''approved'',''exported'',''sent'')' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_outreach_drafts_guard()')), '')) = 0
      then 'BROKEN — the drafts guard no longer separates contacting from recording an outcome'
    -- A scoped manager's own invite closes only the drafts in their programs,
    -- so a leftover is not by itself a fault; what must not happen is the
    -- closer losing its scope check and refusing their write.
    when position('affiliate_visible_program' in coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_outreach_close_when_joined()')), '')) = 0
      then 'BROKEN — the outreach closer can refuse a membership write a scoped manager is entitled to make'
    else 'ok'
  end as status;

-- One person, one payout address, one email (20261121230000). A membership is
-- still an affiliates row per program; what belongs to the PERSON is their
-- PayPal address and their email, and both are held together by a trigger
-- because several deployed functions write these tables.
select 'Affiliate one person' as check_name,
  case
    when to_regprocedure('public.affiliate_payout_account_mirror()') is null
      or to_regprocedure('public.affiliate_person_email_follows()') is null
      or to_regprocedure('public.affiliate_person_programs(uuid)') is null
      then 'MISSING — run 20261121230000_affiliate_one_person_one_paypal.sql'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.affiliate_payout_accounts'::regclass
                        and tgname = 'affiliate_payout_accounts_mirror' and tgenabled <> 'D')
      then 'BROKEN — a PayPal address written for one membership no longer follows the person'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.affiliates'::regclass
                        and tgname = 'affiliates_person_email_follows' and tgenabled <> 'D')
      then 'BROKEN — changing a creator''s address no longer moves the person or ends their old link'
    when has_function_privilege('anon', 'public.affiliate_person_programs(uuid)', 'execute')
      then 'BROKEN — anon can list which programs a creator is in'
    -- The cascade is SECURITY DEFINER and reaches every program the person is
    -- in, so a scoped manager's right to make it is checked FIRST
    -- (20261124000000).
    when position('affiliate_manager_scoped' in pg_get_functiondef('public.affiliate_person_email_follows()'::regprocedure)) = 0
      or position('affiliate_visible_program' in pg_get_functiondef('public.affiliate_person_email_follows()'::regprocedure)) = 0
      then 'CRITICAL — a program-scoped manager can move a creator through programs they were not given'
    -- The portal token check is the authorization and must stay as it is: the
    -- address a link was mailed to has to STILL be that affiliate's, or an edit
    -- after the mail could walk a token into another company.
    when position('t.mailed_to_hash' in pg_get_functiondef('public.affiliate_portal_brands(text)'::regprocedure)) = 0
      or position('affiliate_contact_key(a.contact_email) = t.mailed_to_hash' in pg_get_functiondef('public.affiliate_portal_brands(text)'::regprocedure)) = 0
      then 'BROKEN — the brand switcher no longer checks that the mailed address is still theirs'
    -- Nobody may be payable at two addresses at once.
    when exists (
      select 1 from public.affiliates a
        join public.affiliate_payout_accounts pa
          on pa.affiliate_id = a.id and pa.company_entity_id = a.company_entity_id and pa.provider = 'paypal'
       where nullif(btrim(pa.payout_email), '') is not null
       group by a.company_entity_id, public.affiliate_contact_key(a.contact_email)
      having count(distinct lower(btrim(pa.payout_email))) > 1)
      then 'BROKEN — one person is payable at two PayPal addresses'
    else 'ok'
  end as status;

-- Affiliate launch claims and the affiliate's own orders (20261113070000):
-- claiming is the affiliate's act through the portal, the order list is
-- service role only, and the launch calendar reads claims under RLS.
select 'Affiliate launch claims' as check_name,
  case
    when to_regclass('public.affiliate_launch_claims') is null
      or to_regprocedure('public.affiliate_portal_claim(text, uuid, boolean)') is null
      or to_regprocedure('public.affiliate_portal_orders(text, integer, integer)') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_feed_items' and column_name = 'parent_source_id')
      then 'MISSING — run 20261113070000_affiliate_launch_claims_and_orders.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.affiliate_launch_claims'::regclass)
      then 'BROKEN — affiliate_launch_claims has RLS off'
    when not exists (select 1 from pg_policy where polrelid = 'public.affiliate_launch_claims'::regclass
                      -- 'can_manage_affiliate_program' matches the per-program
                      -- gate (20261121210000) and the company-wide one alike.
                      and polname = 'affiliate_launch_claims_write'
                      and position('can_manage_affiliate_program' in pg_get_expr(polwithcheck, polrelid)) > 0)
      then 'BROKEN — a claim can be written by anyone who can sign in'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_portal_claim(text, uuid, boolean)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_portal_orders(text, integer, integer)', 'execute'))
      then 'BROKEN — a client role can call the portal''s claim or order functions'
    when position('''portal''' in pg_get_functiondef('public.affiliate_portal_orders(text, integer, integer)'::regprocedure)) = 0
      then 'BROKEN — the order list is readable with a signup link'
    -- The one line this function must never cross: it reads the ledger, not
    -- the orders table, so no customer data can reach an affiliate.
    when position('shopify_orders' in pg_get_functiondef('public.affiliate_portal_orders(text, integer, integer)'::regprocedure)) > 0
      then 'CRITICAL — the affiliate order list reads the orders table'
    else 'ok'
  end as status;

-- Affiliate auto-share launches (20261113080000): a launch shares itself once
-- with each active program that asks for it, and never fails the launch save.
select 'Affiliate auto-share launches' as check_name,
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_programs' and column_name = 'auto_share_launches')
      or to_regprocedure('public.affiliate_autoshare_launch(uuid)') is null
      or to_regprocedure('public.affiliate_autoshare_launch_products(uuid)') is null
      or not exists (select 1 from pg_trigger where tgname = 'trg_affiliate_autoshare_launch'
                      and tgrelid = 'public.launch_calendar'::regclass and not tgisinternal)
      or not exists (select 1 from pg_trigger where tgname = 'trg_affiliate_autoshare_launch_product'
                      and tgrelid = 'public.launch_product_readiness'::regclass and not tgisinternal)
      then 'MISSING — run 20261113080000_affiliate_auto_share_launches.sql'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_autoshare_launch(uuid)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_autoshare_launch_products(uuid)', 'execute'))
      then 'BROKEN — a client role can share a launch into any program'
    -- A launch must save whatever state an affiliate program is in.
    when position('exception when others' in pg_get_functiondef('public.affiliate_autoshare_launch_trg()'::regprocedure)) = 0
      or position('exception when others' in pg_get_functiondef('public.affiliate_autoshare_launch_product_trg()'::regprocedure)) = 0
      then 'BROKEN — a failed share can fail the launch save'
    when position('p.company_entity_id = l.company_entity_id' in pg_get_functiondef('public.affiliate_autoshare_launch(uuid)'::regprocedure)) = 0
      then 'CRITICAL — a launch can be shared into another company''s program'
    else 'ok'
  end as status;

-- Affiliate product seeding (20261113093000): claims are written only through
-- functions, a seed code never reaches the commission resolver, and the
-- payback is written once.
select 'Affiliate product seeding' as check_name,
  case
    when to_regclass('public.affiliate_seed_claims') is null
      or to_regprocedure('public.affiliate_seed_sweep(uuid)') is null
      or to_regprocedure('public.affiliate_seed_decide(uuid[], boolean)') is null
      or to_regprocedure('public.affiliate_portal_seed_request(text, uuid, text, text)') is null
      or to_regprocedure('public.affiliate_portal_seeds(text)') is null
      then 'MISSING — run 20261113093000_affiliate_product_seeding.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.affiliate_seed_claims'::regclass)
      then 'BROKEN — affiliate_seed_claims has RLS off'
    when exists (select 1 from unnest(array['anon', 'authenticated']) r(role)
                  where has_table_privilege(r.role, 'public.affiliate_seed_claims', 'insert')
                     or has_table_privilege(r.role, 'public.affiliate_seed_claims', 'update')
                     or has_table_privilege(r.role, 'public.affiliate_seed_claims', 'delete'))
      then 'BROKEN — a client role can write a seed claim directly'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_seed_sweep(uuid)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_portal_seed_request(text, uuid, text, text)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_portal_seeds(text)', 'execute'))
      then 'BROKEN — a client role can call a seeding service function'
    when not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'affiliate_seed_claims_payback_once')
      then 'CRITICAL — a product seeding payback can be written twice'
    when position('can_manage_affiliate_programs' in pg_get_functiondef('public.affiliate_seed_decide(uuid[], boolean)'::regprocedure)) = 0
      then 'BROKEN — anyone in the company can approve a product request'
    -- 20261120030000: a product the company shared is approved as it is asked
    -- for. Without this apply, every request still waits for a person.
    when position('affiliate_payout_accounts' in pg_get_functiondef('public.affiliate_portal_seed_request(text, uuid, text, text)'::regprocedure)) = 0
      then 'MISSING — run 20261120030000_affiliate_seed_shared_auto.sql'
    when position('affiliate_seed_claims' in pg_get_functiondef((select p.oid from pg_proc p where p.proname = 'affiliate_resolve_attributions'
                                                                 and p.pronamespace = 'public'::regnamespace limit 1))) > 0
      then 'CRITICAL — a seed code can earn commission'
    when position('v_kept' in pg_get_functiondef('public.affiliate_seed_sweep(uuid)'::regprocedure)) = 0
      then 'STALE — run 20261113220000_affiliate_seed_sweep_refunds.sql (a refunded seed order can still be paid back)'
    when position('''id'', g.id' in pg_get_functiondef('public.affiliate_portal_feed(text)'::regprocedure)) = 0
      then 'MISSING — a launch''s products carry no id, so a rep cannot ask for one; run 20261113093000'
    else 'ok'
  end as status;

-- Affiliate portal sign-in by email (20261110170000): the lookup is service
-- role only and reserves each address for 10 minutes before mailing; the
-- statement reads each credited order's current base from its attribution.
select 'Affiliate portal sign-in' as check_name,
  case
    when to_regprocedure('public.affiliate_portal_signin_subjects(text)') is null
      or to_regclass('public.affiliate_portal_signin_throttle') is null
      or position('sales_cents' in pg_get_functiondef('public.affiliate_portal_statement(text)'::regprocedure)) = 0
      then 'MISSING — run 20261110170000_affiliate_portal_signin.sql'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_portal_signin_subjects(text)', 'execute'))
      then 'BROKEN — a client role can look affiliates up by email'
    when exists (select 1 from unnest(array['anon', 'authenticated']) r(role)
                  where has_table_privilege(r.role, 'public.affiliate_portal_signin_throttle', 'select'))
      or not (select relrowsecurity from pg_class where oid = 'public.affiliate_portal_signin_throttle'::regclass)
      then 'BROKEN — a client role can read the sign-in throttle'
    when position('affiliate_portal_signin_throttle' in pg_get_functiondef('public.affiliate_portal_signin_subjects(text)'::regprocedure)) = 0
      then 'BROKEN — email sign-in does not reserve the address before mailing'
    when position('affiliate_attributions' in pg_get_functiondef('public.affiliate_portal_statement(text)'::regprocedure)) = 0
      then 'BROKEN — statement sales read a ledger base that a refund may not have updated'
    else 'ok'
  end as status;

-- Affiliate portal brand switcher (20261110190000): the sibling list and the
-- switch are service role only, answer only for a token BOUND to the address
-- it was mailed to (not a staff-issued link, nor the one signup acceptance
-- returns, which their requester holds), and identify the rep by that bound
-- recipient rather than by contact_email, which a manager of the company may
-- edit after the link was sent.
select 'Affiliate portal brands' as check_name,
  case
    when to_regprocedure('public.affiliate_portal_brands(text)') is null
      or to_regprocedure('public.affiliate_contact_key(text)') is null
      or to_regprocedure('public.affiliate_portal_issue_mailed_token(uuid,uuid,uuid,text,timestamptz,text)') is null
      or to_regprocedure('public.affiliate_portal_switch_token(text,uuid,text,timestamptz)') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_access_tokens'
                        and column_name = 'mailed_to_hash')
      then 'MISSING — run 20261110190000_affiliate_portal_brands.sql'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role),
                             unnest(array['public.affiliate_portal_brands(text)',
                                          'public.affiliate_portal_issue_mailed_token(uuid,uuid,uuid,text,timestamptz,text)',
                                          'public.affiliate_portal_switch_token(text,uuid,text,timestamptz)']) f(fn)
                  where has_function_privilege(r.role, f.fn, 'execute'))
      then 'BROKEN — a client role can list, mint or switch affiliate portal sessions'
    when position('''portal''' in pg_get_functiondef('public.affiliate_portal_brands(text)'::regprocedure)) = 0
      then 'BROKEN — a signup link can switch brands'
    when (select count(*) from unnest(array['public.affiliate_portal_brands(text)',
                                            'public.affiliate_portal_switch_token(text,uuid,text,timestamptz)']) f(fn)
           where position('t.mailed_to_hash is not null' in pg_get_functiondef(f.fn::regprocedure)) > 0
             and position('affiliate_contact_key(a.contact_email) = t.mailed_to_hash'
                          in pg_get_functiondef(f.fn::regprocedure)) > 0) < 2
      then 'BROKEN — a portal link its requester holds, or one whose address was changed after it was sent, can reach another company'
    else 'ok'
  end as status;

-- Affiliate rep photo and program outreach message (20261111020000): a rep's
-- own photo is an https address, and a program's message keeps the signup link.
select 'Affiliate rep photo and outreach message' as check_name,
  case
    when (select count(*) from information_schema.columns where table_schema = 'public'
           and ((table_name = 'affiliates' and column_name in ('photo_url', 'photo_hidden'))
             or (table_name = 'affiliate_programs' and column_name in ('outreach_subject', 'outreach_body')))) < 4
      then 'MISSING — run 20261111020000_affiliate_rep_photo_outreach_message.sql'
    when not exists (select 1 from pg_constraint where conname = 'affiliates_photo_url_https'
                      and position('https://' in pg_get_constraintdef(oid)) > 0)
      then 'BROKEN — a rep photo may be any address, not only https'
    when not exists (select 1 from pg_constraint where conname = 'affiliate_programs_outreach_message'
                      and position('{signup_link}' in pg_get_constraintdef(oid)) > 0)
      then 'BROKEN — a program outreach message may drop the signup link'
    else 'ok'
  end as status;

-- Affiliate loop (20261110180000): joining queues a code for the company's AI,
-- a code going live owes the rep one email (claimed once, service role only),
-- and the nightly run may calculate commissions as the service role while
-- every person keeps the company + manager gate.
select 'Affiliate loop' as check_name,
  case
    when to_regprocedure('public.affiliate_claim_code_notices(uuid, integer)') is null
      or to_regprocedure('public.affiliate_suggest_code(uuid, text, integer)') is null
      or not exists (select 1 from pg_trigger where tgname = 'affiliates_queue_first_code' and tgrelid = 'public.affiliates'::regclass)
      or not exists (select 1 from pg_trigger where tgname = 'affiliate_codes_stamp_live' and tgrelid = 'public.affiliate_codes'::regclass)
      or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_programs' and column_name = 'default_discount_percent')
      or position('service_role' in pg_get_functiondef('public.affiliate_accrue_commissions(uuid, date, date, uuid)'::regprocedure)) = 0
      or position('service_role' in pg_get_functiondef('public.affiliate_resolve_attributions(uuid, date, date)'::regprocedure)) = 0
      or position('affiliate_commissions' in pg_get_constraintdef((select oid from pg_constraint where conname = 'sync_jobs_job_type_check' and conrelid = 'public.sync_jobs'::regclass))) = 0
      then 'MISSING — run 20261110180000_affiliate_loop.sql'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_claim_code_notices(uuid, integer)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_suggest_code(uuid, text, integer)', 'execute'))
      then 'BROKEN — a client role can claim code notices or call the code helper'
    when position('can_manage_affiliate_programs' in pg_get_functiondef('public.affiliate_accrue_commissions(uuid, date, date, uuid)'::regprocedure)) = 0
      or position('can_manage_affiliate_programs' in pg_get_functiondef('public.affiliate_resolve_attributions(uuid, date, date)'::regprocedure)) = 0
      then 'BROKEN — commission calculation lost its manager gate'
    when position('live_noticed_at is null' in pg_get_functiondef('public.affiliate_claim_code_notices(uuid, integer)'::regprocedure)) = 0
      then 'BROKEN — a live-code notice can be claimed twice'
    else 'ok'
  end as status;

-- Affiliate codes created by the person's own AI (20261110160000): pending
-- codes earn nothing and are handed out nowhere; the codes:create tools sit on
-- the outreach fence; links never guess among several Shopify stores; ad
-- pictures shared with affiliates go to a public bucket only managers write.
select 'Affiliate codes via AI' as check_name,
  case
    when to_regprocedure('public.silo_api_codes_to_create(integer)') is null
      or to_regprocedure('public.silo_api_mark_code_created(uuid,text,text)') is null
      or to_regprocedure('public.affiliate_program_store_url(uuid,uuid)') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_codes' and column_name = 'shopify_discount_id')
      then 'MISSING — run 20261110160000_affiliate_codes_via_ai.sql'
    when position('codes:create' in pg_get_functiondef(to_regprocedure('public.silo_api_consent(text,text[])'))) = 0
      then 'BROKEN — the consent screen cannot grant codes:create'
    when position('pg_advisory_xact_lock' in pg_get_functiondef(to_regprocedure('public.silo_api_mark_code_created(uuid,text,text)'))) = 0
      then 'BROKEN — two calls may both take a connection''s last free write'
    when not exists (select 1 from pg_trigger where tgrelid = 'public.silo_api_writes'::regclass
                      and tgname = 'silo_api_writes_cap_guard' and tgenabled <> 'D')
      then 'BROKEN — the write cap is checked only inside each tool, so two tools at once can pass it'
    when not exists (select 1 from pg_constraint where conname = 'affiliate_codes_pending_has_discount')
      then 'BROKEN — a code waiting for Shopify may lack its discount'
    when position('affiliate_program_store_url' in pg_get_functiondef(to_regprocedure('public.affiliate_portal_feed(text)'))) = 0
      then 'BROKEN — the portal feed picks its own store instead of affiliate_program_store_url'
    when position('count(*) = 1' in pg_get_functiondef(to_regprocedure('public.affiliate_program_store_url(uuid,uuid)'))) = 0
      then 'BROKEN — affiliate links may guess among several Shopify stores'
    when exists (select 1 from unnest(array['anon', 'authenticated']) r(role)
                  where has_function_privilege(r.role, to_regprocedure('public.silo_api_mark_code_created(uuid,text,text)'), 'execute')
                     or has_function_privilege(r.role, to_regprocedure('public.silo_api_codes_to_create(integer)'), 'execute')
                     or has_function_privilege(r.role, to_regprocedure('public.affiliate_program_store_url(uuid,uuid)'), 'execute'))
      then 'BROKEN — a browser role can call the codes tools'
    when not exists (select 1 from storage.buckets where id = 'affiliate-feed-images' and public)
      then 'MISSING — the affiliate-feed-images bucket'
    when not exists (select 1 from pg_policy where polrelid = 'storage.objects'::regclass
                      and polname = 'affiliate feed images written by program managers'
                      and position('can_manage_affiliate_programs' in pg_get_expr(polwithcheck, polrelid)) > 0
                      and position('active_company_id' in pg_get_expr(polwithcheck, polrelid)) > 0)
      then 'BROKEN — feed pictures are not limited to managers writing their own company''s folder'
    else 'ok'
  end as status;

-- Company logo (20261110140000): owners upload a logo in Settings -> Company;
-- the stored address is held to this company's folder of a public
-- company-logos bucket on a Supabase host, and the outreach email uses it.
select 'Company logo' as check_name,
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'company_settings' and column_name = 'logo_url')
      or not exists (select 1 from storage.buckets where id = 'company-logos')
      or to_regprocedure('public.affiliate_outreach_html(text, text, text, text)') is null
      then 'MISSING — run 20261110140000_company_logo.sql'
    when not exists (select 1 from pg_constraint where conname = 'company_settings_logo_url_check')
      then 'BROKEN — company_settings.logo_url has no address check'
    when exists (select 1 from storage.buckets where id = 'company-logos'
                  and (not public or 'image/svg+xml' = any(coalesce(allowed_mime_types, array[]::text[])) or allowed_mime_types is null))
      then 'BROKEN — the company-logos bucket is not public, or accepts SVG or any type'
    when (select count(*) from pg_policy where polrelid = 'storage.objects'::regclass
           and polname in ('company_logos_owner_insert', 'company_logos_owner_update', 'company_logos_owner_delete')
           and position('is_owner_admin_of_active_company' in coalesce(pg_get_expr(polwithcheck, polrelid), pg_get_expr(polqual, polrelid))) > 0
           and position('active_company_id' in coalesce(pg_get_expr(polwithcheck, polrelid), pg_get_expr(polqual, polrelid))) > 0) <> 3
      then 'BROKEN — company-logos writes are not limited to owners of the active company, in its own folder'
    when position('v_logo' in pg_get_functiondef('public.silo_api_claim_outreach(uuid, integer, text)'::regprocedure)) = 0
      then 'MISSING — run 20261110140000_company_logo.sql (outreach does not pass the logo)'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration', 'silo_revoked']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_outreach_html(text, text, text, text)', 'execute'))
      then 'BROKEN — a client role can call affiliate_outreach_html'
    when position('<img' in public.affiliate_outreach_html('x', 'y', 'https://a.test/j', 'https://evil.test/p.png')) > 0
      then 'CRITICAL — the outreach email accepts a logo from any address'
    else 'ok'
  end as status;

-- Follow-up outreach (20261110120000): a second approved message to an email
-- the program already has reuses that affiliate record instead of failing on
-- affiliates_identity.
select 'Affiliate follow-up outreach' as check_name,
  case
    when position('lower(btrim(a.contact_email)) = lower(btrim(p_email))' in
           pg_get_functiondef('public.affiliate_outreach_mint_signup(uuid, uuid, uuid, text, uuid)'::regprocedure)) = 0
      then 'MISSING — run 20261110120000_affiliate_followup_outreach.sql'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration', 'silo_revoked']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_outreach_mint_signup(uuid, uuid, uuid, text, uuid)', 'execute'))
      then 'CRITICAL — a client role can call affiliate_outreach_mint_signup'
    else 'ok'
  end as status;

-- Affiliate AI research (20261110100000): the affiliate-research function
-- holds AI credit under feature 'affiliate_research' and writes prospects with
-- source 'ai_research'; either value refused means every research run fails.
select 'Affiliate AI research' as check_name,
  case
    when not exists (select 1 from pg_constraint where conrelid = 'public.ai_credit_reservations'::regclass
                      and conname = 'ai_credit_reservations_feature_check'
                      and pg_get_constraintdef(oid) like '%affiliate_research%')
      or not exists (select 1 from pg_constraint where conrelid = 'public.affiliate_prospects'::regclass
                      and conname = 'affiliate_prospects_source_check'
                      and pg_get_constraintdef(oid) like '%ai_research%')
      then 'MISSING — run 20261110100000_affiliate_ai_research.sql'
    when not exists (select 1 from pg_constraint where conrelid = 'public.ai_credit_reservations'::regclass
                      and conname = 'ai_credit_reservations_feature_check'
                      and pg_get_constraintdef(oid) like '%ask_silo%' and pg_get_constraintdef(oid) like '%payment_request_extract%')
      or not exists (select 1 from pg_constraint where conrelid = 'public.affiliate_prospects'::regclass
                      and conname = 'affiliate_prospects_source_check'
                      and pg_get_constraintdef(oid) like '%csv_import%' and pg_get_constraintdef(oid) like '%applied%')
      then 'BROKEN — a re-added check lost an existing value, so an older feature or prospect source is refused'
    else 'ok'
  end as status;

-- Stored report SQL calls the channel resolver HOISTED (20261111053000).
-- The function check above covers pg_proc only; a SILO report's queries_run
-- and its tie-outs are SQL text in tables, and Attribution vs Sales carried
-- the bare call there until 2026-11-11 -- >55 s per check for Baseballism,
-- which emptied the report in the browser and ran the nightly tie-outs out of
-- time. Same predicate as the function check.
select 'SILO report SQL hoists the channel resolver' as check_name,
  case
    when exists (
      -- stored-sql-bare-resolver
      select 1 from public.silo_chat_saved_reports s, unnest(s.queries_run) x
       where s.source = 'system'
         and x ~ '(=\s*any|<>\s*all)\s*\(\s*(public\.)?silo_channel_location_tags\('
      union all
      select 1 from public.silo_report_tieouts o
       where o.enabled
         and o.check_sql ~ '(=\s*any|<>\s*all)\s*\(\s*(public\.)?silo_channel_location_tags\(')
      then 'CRITICAL: a SILO report or tie-out calls silo_channel_location_tags() bare in a row filter; hoist it -- any((select public.silo_channel_location_tags(...))::text[]) -- or it re-runs once per scanned row (run 20261111053000)'
    else 'ok'
  end as status;

-- Search Console date-window reads are index-only (20261111053100). SEO
-- Performance's Pages and Search queries parts read every detail row in the
-- window; without these they fetch scattered heap pages (4-7 s cold for
-- Baseballism against the browser's 8 s). The vacuum settings keep the newest
-- month -- which the nightly sync rewrites -- visible to an index-only scan.
select 'Search Console covering indexes' as check_name,
  case
    when to_regclass('public.search_console_query_daily_co_day_cover_idx') is null
      or to_regclass('public.search_console_page_daily_co_day_cover_idx') is null
      then 'MISSING: run 20261111053100_search_console_covering_indexes.sql'
    when pg_get_indexdef(to_regclass('public.search_console_query_daily_co_day_cover_idx'))
           not like '%(company_entity_id, day_date) INCLUDE (site_url, query, clicks, impressions, "position")%'
      or pg_get_indexdef(to_regclass('public.search_console_page_daily_co_day_cover_idx'))
           not like '%(company_entity_id, day_date) INCLUDE (site_url, page, page_path, clicks, impressions, "position")%'
      then 'BROKEN: a Search Console covering index no longer carries every column SEO Performance reads; its window reads go back to the heap'
    when exists (select 1 from pg_index i where i.indexrelid in (to_regclass('public.search_console_query_daily_co_day_cover_idx'),
                                                              to_regclass('public.search_console_page_daily_co_day_cover_idx'))
                  and not i.indisvalid)
      then 'BROKEN: a Search Console covering index is INVALID (a failed CREATE INDEX CONCURRENTLY); drop it and re-run 20261111053100'
    when not exists (select 1 from pg_class where oid = 'public.search_console_query_daily'::regclass
                      and 'autovacuum_vacuum_scale_factor=0.01' = any (coalesce(reloptions, '{}')))
      or not exists (select 1 from pg_class where oid = 'public.search_console_page_daily'::regclass
                      and 'autovacuum_vacuum_scale_factor=0.01' = any (coalesce(reloptions, '{}')))
      then 'MISSING: Search Console autovacuum settings -- run 20261111053100'
    else 'ok'
  end as status;

-- Bookkeeping handover safety (20261111201400). Keep outside Plaid fixtures.
select 'Bookkeeping checked transition safety' as check_name,
 case when not exists (select 1 from information_schema.columns where table_schema = 'public'
                         and table_name = 'accounting_settings' and column_name = 'bookkeeping_version'
                         and is_nullable = 'NO')
        or to_regprocedure('public.set_bookkeeping_mode_checked(text,date,uuid,bigint)') is null
   then 'MISSING — run 20261111201400_bookkeeping_transition_safety.sql'
  when not has_function_privilege('authenticated', 'public.set_bookkeeping_mode_checked(text,date,uuid,bigint)', 'execute')
        or has_function_privilege('anon', 'public.set_bookkeeping_mode_checked(text,date,uuid,bigint)', 'execute')
   then 'BROKEN — checked bookkeeping mode RPC privileges changed'
  when pg_get_functiondef(to_regprocedure('public.silo_bookkeeping_mode_claim_guard()')) not like '%bookkeeping_mode_lock%'
        or pg_get_functiondef(to_regprocedure('public.set_bookkeeping_mode_checked(text,date,uuid,bigint)')) not like '%bookkeeping_mode_lock%'
   then 'BROKEN — posting claims and bookkeeping handover are not serialized'
  when exists (select 1 from pg_trigger where tgrelid = 'public.quickbooks_journal_postings'::regclass
                    and tgname = 'bookkeeping_mode_claim' and tgenabled in ('O', 'A'))
   then 'BROKEN — early bookkeeping claim trigger reverses approval lock order'
  when not exists (select 1 from pg_trigger where tgrelid = 'public.quickbooks_journal_postings'::regclass
                    and tgname = 'zz_bookkeeping_mode_claim' and tgenabled in ('O', 'A')
                    and (tgtype::integer & 4) = 4 and (tgtype::integer & 16) = 16)
   then 'BROKEN — bookkeeping guard must cover claim inserts and status updates'
  when pg_get_functiondef(to_regprocedure('public.set_bookkeeping_mode_checked(text,date,uuid,bigint)')) not like '%P0BM3%'
        or pg_get_functiondef(to_regprocedure('public.set_bookkeeping_mode_checked(text,date,uuid,bigint)')) not like '%P0BM4%'
   then 'BROKEN — checked handover lost pending-outcome or expected-version refusal'
  -- The three sibling claim guards cover re-entry into submitting too, or one
  -- arm of the boundary is shorter than the others: a row moved back into
  -- submitting would pass the mode guard while skipping the approval match,
  -- the per-account posting start date and the open bank feed exception.
  -- Judged over the guards this database HAS: production never received
  -- card_import_claim_matches_approval(), so demanding four here would read
  -- BROKEN for a trigger that does not exist and cannot be created by this
  -- migration. Every claim guard present must cover both arms.
  when exists (select 1 from pg_trigger
         where tgrelid = 'public.quickbooks_journal_postings'::regclass and tgenabled in ('O', 'A')
           and tgname in ('plaid_new_posting_claim', 'qbo_card_claim_matches_approval',
                          'qbo_card_posting_start_claim', 'zz_bookkeeping_mode_claim')
           and not ((tgtype::integer & 4) = 4 and (tgtype::integer & 16) = 16))
   then 'BROKEN — a posting claim guard does not cover re-entry into submitting'
  -- The refusals and the list the card shows read ONE predicate each, so a
  -- count and its explanation cannot disagree, and the takeover window is read
  -- from the company row rather than fixed in the function.
  when to_regprocedure('public.silo_claim_blocks_handover(public.quickbooks_journal_postings)') is null
        or to_regprocedure('public.silo_batch_blocks_handover(public.card_import_batches)') is null
        or to_regprocedure('public.silo_handover_blockers()') is null
        or to_regprocedure('public.silo_takeover_window(uuid)') is null
   then 'MISSING — run 20261111201400_bookkeeping_transition_safety.sql'
  when pg_get_functiondef(to_regprocedure('public.set_bookkeeping_mode_checked(text,date,uuid,bigint)')) not like '%silo_claim_blocks_handover%'
        or pg_get_functiondef(to_regprocedure('public.set_bookkeeping_mode_checked(text,date,uuid,bigint)')) not like '%silo_batch_blocks_handover%'
        or pg_get_functiondef(to_regprocedure('public.silo_handover_blockers()')) not like '%silo_claim_blocks_handover%'
        or pg_get_functiondef(to_regprocedure('public.silo_handover_blockers()')) not like '%silo_batch_blocks_handover%'
        or pg_get_functiondef(to_regprocedure('public.set_bookkeeping_mode_checked(text,date,uuid,bigint)')) not like '%silo_takeover_window%'
   then 'BROKEN — a handover refusal, its list and the takeover window no longer share one definition'
  -- A post SILO has already attempted is judged on its status ALONE. Any date
  -- in this predicate means a takeover date moved forward later can stop a
  -- live or unresolved send from blocking the handover.
  when pg_get_functiondef(to_regprocedure('public.silo_claim_blocks_handover(public.quickbooks_journal_postings)'))
         ~ '(period_start|period_end|takeover|accounting_start_date|silo_posting_start|claim_period_owner)'
   then 'BROKEN — an in-progress QuickBooks post is being judged by a date again'
  -- And the converse: an import approved before SILO started posting the
  -- account can never be sent, so it must stay out of the count or the
  -- company is stranded in SILO mode for good.
  when pg_get_functiondef(to_regprocedure('public.silo_batch_blocks_handover(public.card_import_batches)')) not like '%posting_start_on%'
   then 'BROKEN — setup imports no longer excluded from the handover count'
  when pg_get_functiondef(to_regprocedure('public.silo_handover_blockers()')) not like '%review_path%'
   then 'BROKEN — the handover list no longer says where to review each item'
  when pg_get_functiondef(to_regprocedure('public.silo_takeover_window(uuid)')) not like '%takeover_earliest_on%'
        or pg_get_functiondef(to_regprocedure('public.silo_takeover_window(uuid)')) not like '%takeover_latest_on%'
   then 'BROKEN — the takeover window is no longer configurable per company'
  when not has_function_privilege('authenticated', 'public.silo_handover_blockers()', 'execute')
        or has_function_privilege('anon', 'public.silo_handover_blockers()', 'execute')
        or has_function_privilege('anon', 'public.silo_takeover_window(uuid)', 'execute')
   then 'BROKEN — handover blocker list privileges changed'
  else 'ok' end as status;

-- Vendor suggestions as company data, and the nav profile as company data
-- (20261113030000, 20261113040000). Both replaced a company-specific literal
-- in shared code. The vendor list is the one that MATTERED: 195 vendor and
-- ambassador names shipped inside v2/purchase_request.html to every tenant's
-- browser, gated for display by entity_key, which a gate in downloaded
-- JavaScript never was. RLS on the table is the boundary now, so this check
-- fails BROKEN if the table loses it, or if any role but `authenticated`
-- can read it. The flag check is the other half: if nav_profile is unset for
-- the grandfathered workspace, resolveNavProfile answers 'standard' and that
-- workspace silently loses Reviews, Compensation, the TikTok schedule and the
-- Marketing Report from its sidebar.
select 'Company-data nav profile and vendor suggestions' as check_name,
  case
    when to_regclass('public.payment_request_vendor_suggestions') is null
      then 'MISSING — run 20261113030000_payment_request_vendor_suggestions.sql'
    -- Every reference below goes through to_regclass(), never a
    -- 'public.x'::regclass cast: Postgres folds that cast at PLAN time, in an
    -- unreachable CASE branch too, so a cast here would make this whole
    -- statement error out on a database where the table is simply not applied
    -- yet -- which is exactly the state the MISSING branch exists to report.
    when not (select relrowsecurity from pg_class
               where oid = to_regclass('public.payment_request_vendor_suggestions'))
      then 'BROKEN — payment_request_vendor_suggestions has RLS off'
    when not exists (select 1 from pg_policy
                      where polrelid = to_regclass('public.payment_request_vendor_suggestions')
                        and polname = 'payment_request_vendor_suggestions_select'
                        and position('active_company_id' in pg_get_expr(polqual, polrelid)) > 0)
      then 'BROKEN — vendor suggestions are not scoped to the active company'
    when not exists (select 1 from pg_policy
                      where polrelid = to_regclass('public.payment_request_vendor_suggestions')
                        and polname = 'payment_request_vendor_suggestions_write'
                        and position('is_admin_user' in pg_get_expr(polwithcheck, polrelid)) > 0)
      then 'BROKEN — anyone in the company can write vendor suggestions'
    when has_table_privilege('anon', 'public.payment_request_vendor_suggestions', 'select')
      then 'BROKEN — anon can read another company''s vendor names'
    -- A unique INDEX on (company, folded name), not a constraint: uniqueness
    -- is judged on lower(btrim(...)) so one supplier cannot appear twice in a
    -- datalist under two spellings.
    when to_regclass('public.payment_request_vendor_suggestions_once') is null
      then 'BROKEN — one company can hold the same vendor name twice'
    when not exists (select 1 from pg_index
                      where indexrelid = to_regclass('public.payment_request_vendor_suggestions_once')
                        and indisunique
                        and position('lower' in pg_get_indexdef(indexrelid)) > 0)
      then 'BROKEN — vendor name uniqueness is no longer case-folded'
    -- The stamp trigger is the insert backstop for company_entity_id.
    when not exists (select 1 from pg_trigger
                      where tgrelid = to_regclass('public.payment_request_vendor_suggestions')
                        and tgname like '%stamp_company_entity_id%' and tgenabled in ('O', 'A'))
      then 'BROKEN — vendor suggestions can be inserted without a company'
    when not exists (select 1 from public.entities
                      where entity_type = 'company'
                        and meta->>'nav_profile' = 'grandfathered')
      then 'MISSING — run 20261113040000_nav_profile_in_entity_meta.sql (no workspace carries the grandfathered nav profile, so every sidebar is the standard one)'
    else 'ok'
  end as status;
-- Affiliate payouts through PayPal (20261113050000). The rail sends the
-- COMPANY's money from the COMPANY's own PayPal, so what this checks is the
-- three things that make that safe: the credential is unreadable, a payout
-- cannot be in flight twice, and "paid" is the provider's word rather than a
-- person's.
select 'Affiliate PayPal payouts' as check_name,
  case
  when to_regclass('public.affiliate_payout_connections') is null
        or to_regclass('public.affiliate_payout_sends') is null
        or to_regclass('public.affiliate_payout_connection_status_v') is null
        or to_regprocedure('public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)') is null
        or to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)') is null
   then 'MISSING — 20261113050000 is not applied'
  -- client_secret can move the company's money. No client role reads it, and
  -- the status view members DO read must not carry it either.
  when has_table_privilege('authenticated', 'public.affiliate_payout_connections', 'select')
        or has_table_privilege('anon', 'public.affiliate_payout_connections', 'select')
   then 'CRITICAL — a client role can read a company''s PayPal credentials'
  when exists (select 1 from information_schema.columns
                where table_schema = 'public'
                  and table_name = 'affiliate_payout_connection_status_v'
                  and column_name in ('client_id','client_secret'))
   then 'CRITICAL — the payout status view discloses the PayPal credentials'
  when pg_get_viewdef('public.affiliate_payout_connection_status_v'::regclass) not like '%active_company_id()%'
   then 'CRITICAL — the payout status view lost its company filter, which IS its tenant boundary'
  -- Causing a payment is not something a browser session may do directly.
  when has_function_privilege('authenticated', 'public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)', 'execute')
        or has_function_privilege('anon', 'public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)', 'execute')
        or has_function_privilege('authenticated', 'public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)', 'execute')
   then 'BROKEN — a client role may execute the affiliate payout send functions'
  -- The retry guards. An attempt with no answer may already have been
  -- accepted, so sending again is how an affiliate gets paid twice.
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)')) not like '%unknown%'
        or pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)')) not like '%affiliate_lock_program_money%'
   then 'BROKEN — the payout send claim no longer refuses an attempt already in flight'
  -- This function runs as the service role over a payout id that came from a
  -- request body, so p_company is the tenant boundary, not RLS.
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)')) not like '%belongs to another company%'
   then 'CRITICAL — the payout send claim no longer checks the payout''s company'
  -- Voiding releases the payout's ledger entries for the next build. With an
  -- attempt at the provider that is the same commission paid twice.
  when pg_get_functiondef(to_regprocedure('public.affiliate_void_payout(uuid,text)')) not like '%attempt in state%'
   then 'CRITICAL — affiliate_void_payout no longer refuses a payout whose provider attempt is still in flight'
  -- …and it must take the same program money lock the send claim takes, or a
  -- claim can slip between its read and its release (review cycle 1).
  when pg_get_functiondef(to_regprocedure('public.affiliate_void_payout(uuid,text)')) not like '%affiliate_lock_program_money%'
   then 'CRITICAL — affiliate_void_payout no longer serialises against the send claim'
  -- A sandbox payment moves no money, so it must never settle a commission.
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)')) not like '%v_send.environment <> ''live''%'
   then 'CRITICAL — a sandbox payout result can mark a real payout paid'
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)')) not like '%where id = p_send for update%'
   then 'BROKEN — the payout attempt is no longer locked before its terminal transition is judged'
  when not exists (select 1 from pg_indexes
                    where schemaname = 'public' and tablename = 'affiliate_payout_sends'
                      and indexdef like '%UNIQUE%' and indexdef like '%request_id%')
   then 'BROKEN — the payout idempotency key is no longer unique'
  -- Only the provider's confirmation marks a payout paid, and a terminal
  -- answer cannot be rewritten by a later poll.
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)')) not like '%cannot become%'
   then 'BROKEN — a settled payout attempt can be rewritten by a later poll'
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)')) not like '%marked_paid%'
   then 'BROKEN — the provider''s confirmation no longer records the payout as paid'
  -- A payment PayPal takes back after it succeeded is the next fact, not a
  -- stale read (20261201214000). Without this the refresh raised 55006 and
  -- gave up, so SILO went on showing an affiliate as paid with the money back
  -- in the sender's balance, and nothing in the product could say otherwise.
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)'))
         not like '%v_send.state = ''paid'' and p_state = ''returned''%'
   then 'BROKEN — a returned or reversed PayPal payout cannot be recorded; the payout stays marked paid'
  -- It must take the payout off paid, and only the one this attempt paid.
  when pg_get_functiondef(to_regprocedure('public.affiliate_payout_send_record(uuid,text,text,text,text,text,text,bigint,uuid)'))
         not like '%position(v_send.sender_batch_id in coalesce(v_payout.paid_evidence%'
   then 'CRITICAL — a returned attempt could unpay a payout that a different attempt, or a person, paid'
  -- And the human path still refuses to assert a machine payment happened.
  when pg_get_functiondef(to_regprocedure('public.affiliate_mark_payout_paid(uuid,text,text)')) not like '%is not implemented%'
   then 'CRITICAL — a person may now mark a provider payout paid by hand'
  when not exists (select 1 from pg_constraint
                    where conrelid = 'public.affiliate_payouts'::regclass and contype = 'c'
                      and pg_get_constraintdef(oid) like '%paypal_payouts%')
   then 'BROKEN — affiliate_payouts.method no longer accepts paypal_payouts'
  else 'ok' end as status;

-- ── Meta immediate import: leases and targeted claims (20261113220322) ─────
-- Below the Plaid marker on purpose: that fixture does not apply this
-- migration, so these would read MISSING there.
-- The whole point of these objects is that only the service role holds them:
-- a browser that could claim or renew a lease could stall every Meta sync, and
-- a browser that could reserve a dispatch could spend the GitHub throttle.
select 'Meta import leases' as check_name,
 case
  when to_regclass('public.ad_sync_leases') is null
   then 'MISSING: Meta immediate-import migration 20261113220322'
  when to_regprocedure('public.claim_ad_sync_lease(uuid,uuid,uuid,integer)') is null
    or to_regprocedure('public.renew_ad_sync_lease(uuid,uuid,uuid,integer)') is null
    or to_regprocedure('public.release_ad_sync_lease(uuid,uuid,uuid)') is null
    or to_regprocedure('public.claim_integration_bootstrap_job(uuid,integer,integer,integer)') is null
    or to_regprocedure('public.reserve_bootstrap_dispatch(uuid)') is null
   then 'MISSING: a Meta immediate-import RPC; apply 20261113220322'
  when has_table_privilege('anon','public.ad_sync_leases','SELECT')
    or has_table_privilege('authenticated','public.ad_sync_leases','SELECT')
   then 'CRITICAL: ad_sync_leases is readable by a client'
  -- to_regclass, never ::regclass: a regclass cast is resolved when the
  -- statement is PARSED, so on a database without the table it would abort
  -- this whole script instead of reporting MISSING above.
  when not (select relrowsecurity from pg_class where oid = to_regclass('public.ad_sync_leases'))
   then 'CRITICAL: ad_sync_leases has row level security off'
  when has_function_privilege('anon', to_regprocedure('public.claim_ad_sync_lease(uuid,uuid,uuid,integer)'), 'EXECUTE')
    or has_function_privilege('authenticated', to_regprocedure('public.claim_ad_sync_lease(uuid,uuid,uuid,integer)'), 'EXECUTE')
    or has_function_privilege('anon', to_regprocedure('public.renew_ad_sync_lease(uuid,uuid,uuid,integer)'), 'EXECUTE')
    or has_function_privilege('authenticated', to_regprocedure('public.renew_ad_sync_lease(uuid,uuid,uuid,integer)'), 'EXECUTE')
    or has_function_privilege('anon', to_regprocedure('public.release_ad_sync_lease(uuid,uuid,uuid)'), 'EXECUTE')
    or has_function_privilege('authenticated', to_regprocedure('public.release_ad_sync_lease(uuid,uuid,uuid)'), 'EXECUTE')
   then 'CRITICAL: a browser can take or drop a Meta sync lease'
  when has_function_privilege('anon', to_regprocedure('public.claim_integration_bootstrap_job(uuid,integer,integer,integer)'), 'EXECUTE')
    or has_function_privilege('authenticated', to_regprocedure('public.claim_integration_bootstrap_job(uuid,integer,integer,integer)'), 'EXECUTE')
    or has_function_privilege('anon', to_regprocedure('public.reserve_bootstrap_dispatch(uuid)'), 'EXECUTE')
    or has_function_privilege('authenticated', to_regprocedure('public.reserve_bootstrap_dispatch(uuid)'), 'EXECUTE')
   then 'CRITICAL: a browser can claim a bootstrap job or spend the dispatch throttle'
  when not exists (select 1 from information_schema.columns
                    where table_schema='public' and table_name='integration_bootstrap_jobs'
                      and column_name='deferrals')
    or not exists (select 1 from information_schema.columns
                    where table_schema='public' and table_name='integration_bootstrap_jobs'
                      and column_name='dispatch_requested_at')
   then 'MISSING: integration_bootstrap_jobs lost deferrals/dispatch_requested_at; apply 20261113220322'
  -- A deferral that spent the retry budget is the bug this column exists for:
  -- a busy connection would exhaust its five attempts without ever trying.
  when pg_get_functiondef(to_regprocedure('public.claim_integration_bootstrap_job(uuid,integer,integer,integer)')) not like '%attempts - c.deferrals%'
   then 'BROKEN: a deferred bootstrap claim spends the failure budget again'
  -- The throttle is what keeps a reloading browser from dispatching GitHub
  -- over and over.
  when pg_get_functiondef(to_regprocedure('public.reserve_bootstrap_dispatch(uuid)')) not like '%2 minutes%'
   then 'BROKEN: the bootstrap dispatch throttle is gone'
  else 'ok' end as status;

-- Affiliate onboarding invite (20261117020000).
select 'Affiliate onboarding invite can be recorded' as check_name,
  case when not exists (
      select 1 from pg_constraint
      where conrelid = 'public.affiliate_notifications'::regclass
        and conname = 'affiliate_notifications_kind_check'
        and pg_get_constraintdef(oid) like '%signup_invite%')
    then 'MISSING: affiliate_notifications cannot record signup_invite; apply 20261117020000'
    else 'ok' end as status;

select 'Creator photo and stats writes merge' as check_name,
  case when to_regprocedure('public.affiliate_prospect_merge_evidence(uuid,uuid,jsonb,text,text,boolean)') is null
    then 'MISSING: affiliate_prospect_merge_evidence(); apply 20261117020000'
    else 'ok' end as status;

-- Affiliate program stores (20261117030000, 20261117040000).
select 'Affiliate programs cover only their picked stores' as check_name,
  case when not exists (select 1 from information_schema.columns
                         where table_schema = 'public' and table_name = 'affiliate_programs'
                           and column_name = 'shop_domains')
    then 'MISSING: affiliate_programs.shop_domains; apply 20261117030000'
    when pg_get_functiondef(to_regprocedure('public.affiliate_resolve_attributions(uuid,date,date)')) not like '%or lower(o.shop_domain) = any (v_prog.shop_domains)%'
    then 'BROKEN: attribution reads orders from stores the program does not cover; apply 20261117030000'
    when pg_get_functiondef(to_regprocedure('public.affiliate_resolve_attributions(uuid,date,date)')) not like '%and pa.program_id = p_program))%'
    then 'BROKEN: an unticked store freezes refunds on orders already credited; apply 20261117040000'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_notifications'
                        and column_name = 'payout_id')
    then 'MISSING: affiliate_notifications.payout_id; apply 20261117040000'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_payouts'
                        and column_name = 'paid_notice_claimed_at')
    then 'MISSING: affiliate_payouts.paid_notice_claimed_at; apply 20261117040000'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_payouts'
                        and column_name = 'paid_notice_done_at')
    then 'MISSING: affiliate_payouts.paid_notice_done_at; apply 20261117040000'
    when pg_get_functiondef(to_regprocedure('public.affiliate_program_store_url(uuid,uuid)')) not like '%cardinality(p.shop_domains) = 1%'
    then 'BROKEN: links ignore the one store a program picked; apply 20261117030000'
    when has_function_privilege('anon', 'public.affiliate_program_store_url(uuid,uuid)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_program_store_url(uuid,uuid)', 'execute')
    then 'CRITICAL: affiliate_program_store_url is client-callable'
    else 'ok' end as status;

-- Affiliate content uploads and bonuses (20261117050000).
select 'Affiliate content uploads and bonuses' as check_name,
  case when to_regclass('public.affiliate_content_submissions') is null
      or to_regprocedure('public.affiliate_content_decide(uuid[],text)') is null
      or to_regprocedure('public.affiliate_portal_content_start(text,text,text,text,text,bigint)') is null
      or to_regprocedure('public.affiliate_portal_content_finish(text,uuid)') is null
      or to_regprocedure('public.affiliate_portal_content(text)') is null
    then 'MISSING: affiliate content; apply 20261117050000'
    when not (select relrowsecurity from pg_class where oid = 'public.affiliate_content_submissions'::regclass)
    then 'BROKEN: affiliate_content_submissions has RLS off'
    when exists (select 1 from (values ('anon'), ('authenticated')) r(role)
                  where has_table_privilege(r.role, 'public.affiliate_content_submissions', 'insert')
                     or has_table_privilege(r.role, 'public.affiliate_content_submissions', 'update')
                     or has_table_privilege(r.role, 'public.affiliate_content_submissions', 'delete')
                     or has_function_privilege(r.role, 'public.affiliate_portal_content_start(text,text,text,text,text,bigint)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_portal_content_finish(text,uuid)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_portal_content(text)', 'execute'))
    then 'CRITICAL: a client role can write affiliate content or call the portal content functions'
    when coalesce((select public from storage.buckets where id = 'affiliate-content'), true)
    then 'CRITICAL: the affiliate-content bucket is missing or public'
    when position('can_approve_affiliate_commissions' in pg_get_functiondef('public.affiliate_content_decide(uuid[],text)'::regprocedure)) = 0
    then 'CRITICAL: a content bonus can be paid without payout approval; apply 20261117050000'
    when not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'affiliate_content_bonus_once')
    then 'BROKEN: a content bonus could be paid twice; apply 20261117050000'
    else 'ok' end as status;

-- Workspace profile activity containment (outside the Plaid fixture markers).
select 'Workspace profile editing preserves global activity' as check_name,
  case when to_regprocedure('public.admin_update_profile(uuid,text,text,text,boolean,text)') is null
    then 'MISSING: admin_update_profile'
    when not exists (
      select 1 from pg_proc where oid = to_regprocedure('public.admin_update_profile(uuid,text,text,text,boolean,text)')
        and prosrc like '%p_is_active is not null and p_is_active is distinct from v_current_active%'
        and prosrc like '%account status cannot be changed through workspace profile editing%'
        and prosrc like '%pr.id = p_user_id for update%'
        and prosrc !~* 'is_active\s*='
    ) then 'CRITICAL: workspace profile editing can change global activity or lacks the compatibility guard'
    else 'ok' end as status;

-- Affiliate creator codes (20261117200000): a new affiliate's code is their
-- handle or whole name plus the percent, a taken one gets a letter, and SILO
-- can record the seed-code email it sends.
select 'Affiliate creator codes' as check_name,
  case
    when position('BCDEFGHJKLMNPQRSTUVWXYZ' in pg_get_functiondef('public.affiliate_suggest_code(uuid, text, integer)'::regprocedure)) = 0
      or position('new.handle' in pg_get_functiondef('public.affiliate_queue_first_code()'::regprocedure)) = 0
      or position('seed_code' in pg_get_constraintdef((select oid from pg_constraint where conname = 'affiliate_notifications_kind_check' and conrelid = 'public.affiliate_notifications'::regclass))) = 0
      or position('new.launch_date is distinct from old.launch_date' in pg_get_functiondef('public.affiliate_autoshare_launch_trg()'::regprocedure)) = 0
      or position('''earnings''' in pg_get_constraintdef((select oid from pg_constraint where conname = 'affiliate_notifications_kind_check' and conrelid = 'public.affiliate_notifications'::regclass))) = 0
      then 'MISSING — run 20261117200000_affiliate_creator_codes.sql'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.affiliate_suggest_code(uuid, text, integer)', 'execute')
                     or has_function_privilege(r.role, 'public.affiliate_queue_first_code()', 'execute'))
      then 'BROKEN — a client role can call the code helper'
    else 'ok'
  end as status;

-- Affiliate in more programs (20261118010000): a joined person is added to
-- another program of the same company; managers only, never anon.
select 'Affiliate add to program' as check_name,
  case
    when to_regprocedure('public.affiliate_add_to_program(uuid, uuid, text, numeric, integer)') is null
      then 'MISSING — run 20261118010000_affiliate_add_to_program.sql'
    when has_function_privilege('anon', 'public.affiliate_add_to_program(uuid, uuid, text, numeric, integer)', 'execute')
      or position('can_manage_affiliate_programs()' in pg_get_functiondef('public.affiliate_add_to_program(uuid, uuid, text, numeric, integer)'::regprocedure)) = 0
      or position('active_company_id()' in pg_get_functiondef('public.affiliate_add_to_program(uuid, uuid, text, numeric, integer)'::regprocedure)) = 0
      then 'BROKEN — add to program is not gated to managers of the active company'
    -- It copies contact details, carried terms and the payout address OUT of
    -- the program the person is already in, and every row it writes belongs to
    -- the destination, so the scope trigger cannot see it. Since 20261121210000
    -- the source program has to be one the caller holds too.
    when position('can_manage_affiliate_program(v_src.program_id)' in pg_get_functiondef('public.affiliate_add_to_program(uuid, uuid, text, numeric, integer)'::regprocedure)) = 0
      then 'BROKEN — add to program does not require the program it copies FROM'
    else 'ok'
  end as status;

-- Affiliate agreement file (20261119010000): changing the PDF is a new terms
-- version, the bucket is private, only program managers of the active company
-- upload into their own program, and nothing removes a signed version.
select 'Affiliate agreement file' as check_name,
  case
    when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_programs' and column_name = 'terms_file_sha256')
      or not exists (select 1 from storage.buckets where id = 'affiliate-terms')
      then 'MISSING — run 20261119010000_affiliate_terms_file.sql'
    when position('terms_file_sha256' in pg_get_functiondef('public.affiliate_programs_terms_guard()'::regprocedure)) = 0
      then 'BROKEN — a new agreement file does not make a new terms version'
    when not exists (select 1 from pg_constraint where conname = 'affiliate_programs_terms_file_check' and conrelid = 'public.affiliate_programs'::regclass
                       and position('terms_file_sha256 IS NOT NULL' in pg_get_constraintdef(oid)) > 0)
      then 'BROKEN — the agreement file path is not tied to its own program and hash'
    when (select public from storage.buckets where id = 'affiliate-terms')
      or not exists (select 1 from pg_policy where polrelid = 'storage.objects'::regclass and polname = 'affiliate terms written by program managers'
                       and position('can_manage_affiliate_programs()' in pg_get_expr(polwithcheck, polrelid)) > 0
                       and position('active_company_id()' in pg_get_expr(polwithcheck, polrelid)) > 0)
      or exists (select 1 from pg_policy where polrelid = 'storage.objects'::regclass and polcmd in ('d', 'w', '*')
                   and coalesce(pg_get_expr(polqual, polrelid), '') like '%affiliate-terms%')
      then 'BROKEN — agreement files are public, writable by others, or removable'
    else 'ok'
  end as status;

-- Affiliate portal links stay live (20261119020000): issuing a portal link
-- must not revoke the ones just handed out; only sign-up links are one-live.
select 'Affiliate portal links' as check_name,
  case
    when position('if p_purpose = ''signup'' then' in pg_get_functiondef('public.affiliate_issue_access_token(uuid,uuid,text,text,timestamptz,uuid,uuid,uuid)'::regprocedure)) = 0
      then 'MISSING — run 20261119020000_affiliate_portal_links_stay_live.sql'
    when has_function_privilege('anon', 'public.affiliate_issue_access_token(uuid,uuid,text,text,timestamptz,uuid,uuid,uuid)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_issue_access_token(uuid,uuid,text,text,timestamptz,uuid,uuid,uuid)', 'execute')
      then 'BROKEN — browsers can mint affiliate access links'
    else 'ok'
  end as status;

-- A refund after approval stops a payout (20261119030000): both claims run the
-- approval's "new reductions" check inside the money lock.
select 'Affiliate payout refund recheck' as check_name,
  case
    when to_regprocedure('public.affiliate_payout_has_new_reductions(uuid)') is null
      or to_regprocedure('public.affiliate_payout_retry_check(uuid,uuid)') is null
      or position('affiliate_payout_has_new_reductions' in pg_get_functiondef('public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)'::regprocedure)) = 0
      or position('affiliate_payout_has_new_reductions' in pg_get_functiondef('public.affiliate_claim_payout_export(uuid,uuid[],uuid)'::regprocedure)) = 0
      then 'MISSING — run 20261119030000_affiliate_payout_recheck_reductions.sql'
    when has_function_privilege('anon', 'public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_payout_send_claim(uuid,uuid,text,uuid,text)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_payout_has_new_reductions(uuid)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_payout_retry_check(uuid,uuid)', 'execute')
      then 'BROKEN — browsers can call the payout send claim'
    else 'ok'
  end as status;

-- Refunds on credited orders of any age, and on retired codes (20261119040000).
select 'Affiliate refunds any age' as check_name,
  case
    when to_regprocedure('public.affiliate_refresh_credited_orders(uuid)') is null
      then 'MISSING — run 20261119040000_affiliate_refunds_any_age.sql'
    when has_function_privilege('anon', 'public.affiliate_refresh_credited_orders(uuid)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_refresh_credited_orders(uuid)', 'execute')
      then 'BROKEN — browsers can call the credited-order refresh'
    else 'ok'
  end as status;

-- Ending a code turns it off in Shopify (20261119050000): where the outcome is stored.
select 'Affiliate codes end in Shopify' as check_name,
  case
    when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_codes' and column_name = 'shopify_ended_at')
      or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_codes' and column_name = 'shopify_end_error')
      then 'MISSING — run 20261119050000_affiliate_codes_shopify_end.sql'
    else 'ok'
  end as status;

-- Pausing an affiliate turns their code off in Shopify (20261202230000).
select 'Affiliate codes pause in Shopify' as check_name,
  case
    when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_codes' and column_name = 'shopify_paused_at')
      or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliate_codes' and column_name = 'shopify_pause_error')
      then 'MISSING — run 20261202230000_affiliate_codes_shopify_pause.sql'
    else 'ok'
  end as status;

-- A pause and a resume scheduled for a later day (20261203000000). Both
-- columns AND the window check: a resume day before the pause day is a typo,
-- and without the constraint the two-hourly run would pause and resume on the
-- same pass.
select 'Affiliate pause schedule' as check_name,
  case
    when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliates' and column_name = 'pause_on')
      or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'affiliates' and column_name = 'resume_on')
      or not exists (select 1 from pg_constraint where conrelid = 'public.affiliates'::regclass and conname = 'affiliates_pause_window_check')
      then 'MISSING — run 20261203000000_affiliates_pause_schedule.sql'
    else 'ok'
  end as status;

-- Why an affiliate's order earnings are pending, approved or paid
-- (20261119060000): the portal's order list carries the refund-hold end day
-- and the amount in an approved payout, and stays service role only.
select 'Affiliate portal order state' as check_name,
  case
    when position('payable_from' in pg_get_functiondef('public.affiliate_portal_orders(text, integer, integer)'::regprocedure)) = 0
      or position('approved_cents' in pg_get_functiondef('public.affiliate_portal_orders(text, integer, integer)'::regprocedure)) = 0
      then 'MISSING — run 20261119060000_affiliate_portal_order_state.sql'
    when position('refund_hold_days' in pg_get_functiondef('public.affiliate_portal_orders(text, integer, integer)'::regprocedure)) = 0
      then 'BROKEN — payable_from no longer follows the program refund hold'
    when has_function_privilege('anon', 'public.affiliate_portal_orders(text, integer, integer)', 'execute')
      or has_function_privilege('authenticated', 'public.affiliate_portal_orders(text, integer, integer)', 'execute')
      then 'BROKEN — a client role can read portal orders'
    else 'ok'
  end as status;

-- Earnings, payouts and PayPal addresses are finance-only reads
-- (20261119070000): every select policy on these tables carries a gate.
select 'Affiliate finance reads' as check_name,
  case
    when exists (
      select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
       where c.relnamespace = 'public'::regnamespace
         and c.relname in ('affiliate_commission_ledger', 'affiliate_payouts', 'affiliate_payout_items', 'affiliate_payout_sends', 'affiliate_payout_accounts')
         and p.polcmd in ('r', '*')
         and position('can_manage_affiliate_programs' in coalesce(pg_get_expr(p.polqual, p.polrelid), '')) = 0)
      then 'MISSING — run 20261119070000_affiliate_finance_reads.sql (a member can read affiliate money)'
    else 'ok'
  end as status;

-- Receiving drafted by a connected AI (20261117220000): the draft is inert,
-- the scope is grantable, only the integration role may draft, confirming is
-- the CONFIRMING PERSON's write (security invoker, so their RLS and the
-- shipment audit trigger apply), and no browser role may read a draft by id.
select 'Receiving via AI' as check_name,
  case
    when to_regprocedure('public.silo_api_record_shipment_receipt(uuid,jsonb,text,text,text,date,date,date,text,text,text,text,text,text,text,text,text,text)') is null
      or to_regprocedure('public.silo_api_po_lines_for_receiving(uuid)') is null
      or to_regprocedure('public.silo_api_pos_awaiting_receipt(text,integer)') is null
      or to_regprocedure('public.silo_receiving_confirm_draft(uuid)') is null
      or to_regclass('public.incoming_shipment_drafts') is null
      or to_regclass('public.incoming_shipment_draft_lines') is null
      then 'MISSING — run 20261117220000_receiving_write_scope.sql'
    when position('receiving:write' in pg_get_functiondef(to_regprocedure('public.silo_api_consent(text,text[])'))) = 0
      then 'BROKEN — the consent screen cannot grant receiving:write'
    when position('/rpc/silo_api_record_shipment_receipt' in pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      then 'BROKEN — the receiving tools are not on the API path allowlist'
    when (select prosecdef from pg_proc where oid = to_regprocedure('public.silo_receiving_confirm_draft(uuid)'))
      then 'CRITICAL: confirming a drafted receipt runs as the definer, so a member who may not change a PO could change it'
    when position('get diagnostics' in lower(pg_get_functiondef(to_regprocedure('public.silo_receiving_confirm_draft(uuid)')))) = 0
      then 'BROKEN — an RLS-refused PO status change would be reported as applied'
    when position('pg_advisory_xact_lock' in pg_get_functiondef(to_regprocedure('public.silo_api_record_shipment_receipt(uuid,jsonb,text,text,text,date,date,date,text,text,text,text,text,text,text,text,text,text)'))) = 0
      then 'BROKEN — two calls may both take a connection''s last free write'
    when position('shipment_receipt' in pg_get_constraintdef((select oid from pg_constraint where conname = 'silo_api_writes_kind_check' and conrelid = 'public.silo_api_writes'::regclass))) = 0
      then 'BROKEN — a drafted receipt does not count against the connection''s daily writes'
    when exists (select 1 from unnest(array['anon', 'authenticated']) r(role)
                  where has_function_privilege(r.role, to_regprocedure('public.silo_api_record_shipment_receipt(uuid,jsonb,text,text,text,date,date,date,text,text,text,text,text,text,text,text,text,text)'), 'execute')
                     or has_function_privilege(r.role, to_regprocedure('public.silo_receiving_draft_json(uuid,boolean)'), 'execute'))
      then 'BROKEN — a browser role can draft a receipt or read any draft by id'
    when has_function_privilege('silo_integration', to_regprocedure('public.silo_receiving_confirm_draft(uuid)'), 'execute')
      then 'CRITICAL: an AI connection can confirm its own drafted receipt'
    when not exists (select 1 from pg_policies where schemaname = 'public'
                      and tablename = 'incoming_shipment_drafts' and cmd = 'SELECT')
      or exists (select 1 from pg_policies where schemaname = 'public'
                  and tablename = 'incoming_shipment_drafts' and cmd = 'INSERT')
      then 'BROKEN — the drafts table is readable by nobody, or writable by a browser (only the connection''s definer tool writes one)'
    when position('company_entity_id = v_company' in pg_get_functiondef('public.silo_receiving_pending_drafts()'::regprocedure)) = 0
      then 'CRITICAL: the drafted-receipt wrapper is definer with no company filter'
    when not has_table_privilege('authenticated', 'public.incoming_shipment_drafts', 'select, update')
      then 'BROKEN — the confirm card has policies nobody can exercise (no table grant)'
    when has_table_privilege('anon', 'public.incoming_shipment_drafts', 'select')
      or has_table_privilege('silo_integration', 'public.incoming_shipment_drafts', 'select')
      then 'CRITICAL: a drafted receipt is readable by anon or by an AI connection directly'
    when position('v_lines <> v_d.line_count' in pg_get_functiondef('public.silo_receiving_confirm_draft(uuid)'::regprocedure)) = 0
      then 'BROKEN — a PO line deleted after drafting would silently shrink the confirmed delivery'
    else 'ok'
  end as status;

-- Ad metric adjustments (20261120020000): a company's own corrections to ad
-- metrics land on marketing_kpis_daily itself, survive the next sync, and the
-- platform's raw value is recoverable.
select 'ad metric adjustments' as check_name,
  case
    when to_regclass('public.ad_metric_adjustments') is null
      then 'MISSING — no ad_metric_adjustments table'
    when not (select relrowsecurity from pg_class where oid = 'public.ad_metric_adjustments'::regclass)
      then 'CRITICAL: ad_metric_adjustments has no row level security'
    when has_table_privilege('anon', 'public.ad_metric_adjustments', 'select')
      or has_table_privilege('silo_integration', 'public.ad_metric_adjustments', 'insert')
      then 'CRITICAL: an adjustment is readable by anon or writable by an AI connection'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.marketing_kpis_daily'::regclass
                        and tgname = 'zz_apply_ad_metric_adjustments' and not tgisinternal)
      then 'BROKEN — the next sync would put a corrected metric back to the platform''s value'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.ad_metric_adjustments'::regclass
                        and tgname = 'zz_ad_metric_adjustments_no_overlap' and not tgisinternal)
      then 'BROKEN — two active corrections could fight over the same metric'
    when position('pg_advisory_xact_lock' in
                  pg_get_functiondef('public.tg_ad_metric_adjustments_no_overlap()'::regprocedure)) = 0
      then 'BROKEN — two concurrent inserts can both pass the overlap check'
    when position('synced_at is distinct from old.synced_at' in
                  pg_get_functiondef('public.tg_marketing_kpis_apply_adjustments()'::regprocedure)) = 0
      then 'BROKEN — a restated metric would leave a stale value as the platform''s own'
    when position('jsonb_build_object(''silo_adjusted''' in
                  pg_get_functiondef('public.apply_ad_metric_adjustments(uuid,uuid)'::regprocedure)) = 0
      then 'BROKEN — the platform''s raw value is not kept, so deleting an adjustment cannot restore it'
    when position('raise warning' in
                  pg_get_functiondef('public.tg_marketing_kpis_apply_adjustments()'::regprocedure)) = 0
      then 'CRITICAL: a bad adjustment would break every ad sync instead of storing the raw row'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, 'public.apply_ad_metric_adjustments(uuid,uuid)'::regprocedure, 'execute')
                     or has_function_privilege(r.role, 'public.restore_ad_metric_adjustment(uuid,text)'::regprocedure, 'execute'))
      then 'CRITICAL: a browser role or an AI connection can rewrite stored ad metrics'
    else 'ok'
  end as status;

-- Saved rules without a page, and "already in QuickBooks" (20261125130000). The rule function
-- categorizes rows with no person present, so it must be the scheduler's alone and must keep
-- its two fences (rows no person has saved; accounts that are switched on). The by-hand mark
-- only means anything while the claim guard is attached: without it a marked entry posts twice.
select 'Saved rules auto-apply and entered by hand' as check_name,
  case
    when to_regprocedure('public.apply_saved_card_coding_rules(integer)') is null
      or to_regprocedure('public.card_coding_infer_treatment(text,text,text,numeric)') is null
      or to_regprocedure('public.set_entry_entered_in_quickbooks(text,uuid,boolean)') is null
      or to_regprocedure('public.quickbooks_entered_by_hand_list()') is null
      or to_regprocedure('public.card_import_content_fingerprint(uuid,uuid)') is null
      or to_regclass('public.quickbooks_entered_by_hand') is null
      or not exists (select 1 from information_schema.columns where table_schema = 'public'
                      and table_name = 'quickbooks_entered_by_hand' and column_name = 'snapshot')
      then 'MISSING — run 20261125130000_rules_auto_apply_and_entered_by_hand.sql'
    when has_function_privilege('anon', 'public.apply_saved_card_coding_rules(integer)'::regprocedure, 'execute')
      or has_function_privilege('authenticated', 'public.apply_saved_card_coding_rules(integer)'::regprocedure, 'execute')
      then 'CRITICAL: a browser can categorize every switched-on account from saved rules'
    when position('x.updated_by is null' in pg_get_functiondef('public.apply_saved_card_coding_rules(integer)'::regprocedure)) = 0
      or position('xs.auto_prepare_coding' in pg_get_functiondef('public.apply_saved_card_coding_rules(integer)'::regprocedure)) = 0
      then 'BROKEN — saved rules would re-categorize rows a person cleared, or accounts that are switched off'
    when not exists (select 1 from pg_class where oid = to_regclass('public.quickbooks_entered_by_hand') and relrowsecurity)
      then 'CRITICAL: quickbooks_entered_by_hand has RLS off'
    when has_table_privilege('anon', 'public.quickbooks_entered_by_hand', 'SELECT')
      or has_table_privilege('authenticated', 'public.quickbooks_entered_by_hand', 'INSERT')
      or has_table_privilege('authenticated', 'public.quickbooks_entered_by_hand', 'DELETE')
      or has_function_privilege('anon', 'public.set_entry_entered_in_quickbooks(text,uuid,boolean)'::regprocedure, 'execute')
      then 'CRITICAL: the by-hand mark can be read or written outside its function'
    when not exists (select 1 from pg_trigger where tgrelid = 'public.quickbooks_journal_postings'::regclass
                      and tgname = 'qbo_entered_by_hand_claim' and not tgisinternal)
      then 'BROKEN — an entry marked as entered by hand can still be sent to QuickBooks'
    when position('v_now = v_snapshot' in pg_get_functiondef('public.quickbooks_entered_by_hand_claim_guard()'::regprocedure)) = 0
      then 'BROKEN — a by-hand mark would hold back content it was never made on'
    when has_function_privilege('anon', 'public.quickbooks_entered_by_hand_list()'::regprocedure, 'execute')
      or has_function_privilege('authenticated', 'public.card_import_content_fingerprint(uuid,uuid)'::regprocedure, 'execute')
      then 'CRITICAL: by-hand marks or another company''s month contents are readable without the finance gate'
    else 'ok'
  end as status;

-- 20261125160000: the imported-history read policy must ask who the reader is
-- once per query. With the calls bare it asks once per row, and a read of the
-- whole books runs past the browser's 8s limit.
select 'History read policy runs once per query' as check_name,
  case
    when to_regclass('public.qbo_history_lines') is null then 'MISSING: QBO history migration'
    when exists (
      select 1 from (values ('qbo_history_imports'), ('qbo_history_lines')) t(name)
       where not exists (
         select 1 from pg_policy p
          where p.polrelid = to_regclass('public.' || t.name) and p.polname = 'history_finance_read'
            and p.polcmd = 'r'
            and pg_get_expr(p.polqual, p.polrelid) ilike '%select%active_company_id()%'
            and pg_get_expr(p.polqual, p.polrelid) ilike '%select%can_manage_journal_entries()%'
            and pg_get_expr(p.polqual, p.polrelid) ilike '%select%is_exec_or_owner()%'))
      then 'BROKEN: history_finance_read calls its gates per row -- run 20261125160000_history_read_policy_once_per_query.sql'
    else 'ok'
  end as status;

-- QuickBooks ledger mirror (20261125150000): SILO's books read QuickBooks back each night.
-- The mirror is written by one function that keeps the last good read whenever it refuses a
-- report, so that function must be the scheduler's alone and must keep its three checks
-- (sections tie, the month balances, every account has a side). The books view must take a
-- read month from the mirror ONLY -- reading it from the ledger as well counts it twice.
-- to_regprocedure / to_regclass throughout: a cast would abort this script where it is absent.
select 'QuickBooks ledger mirror' as check_name,
  case
    when to_regclass('public.quickbooks_ledger_mirror_periods') is null
      or to_regclass('public.quickbooks_ledger_mirror_lines') is null
      or to_regclass('public.silo_books_ledger_v') is null
      or to_regprocedure('public.quickbooks_ledger_mirror_store(uuid,uuid,date,date,jsonb,jsonb)') is null
      or to_regprocedure('public.quickbooks_ledger_mirror_failed(uuid,uuid,date,text)') is null
      or to_regprocedure('public.quickbooks_ledger_mirror_due(integer,integer)') is null
      then 'MISSING — run 20261125150000_quickbooks_ledger_mirror.sql'
    when exists (select 1 from pg_proc p
                  where p.oid in (to_regprocedure('public.quickbooks_ledger_mirror_store(uuid,uuid,date,date,jsonb,jsonb)'),
                                  to_regprocedure('public.quickbooks_ledger_mirror_failed(uuid,uuid,date,text)'),
                                  to_regprocedure('public.quickbooks_ledger_mirror_due(integer,integer)'))
                    and (has_function_privilege('anon', p.oid, 'execute')
                      or has_function_privilege('authenticated', p.oid, 'execute')))
      then 'CRITICAL: a browser can write or steer the QuickBooks ledger mirror'
    when exists (select 1 from pg_class c
                  where c.oid in (to_regclass('public.quickbooks_ledger_mirror_periods'),
                                  to_regclass('public.quickbooks_ledger_mirror_lines'))
                    and (not c.relrowsecurity
                      or has_table_privilege('anon', c.oid, 'SELECT')
                      or has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE')))
      then 'CRITICAL: the QuickBooks ledger mirror is open (RLS off, readable by anon, or writable by a browser)'
    when (select count(*) from pg_policy
           where polrelid in (to_regclass('public.quickbooks_ledger_mirror_periods'),
                              to_regclass('public.quickbooks_ledger_mirror_lines'))
             and pg_get_expr(polqual, polrelid) like '%active_company_id()%'
             and pg_get_expr(polqual, polrelid) like '%can_manage_journal_entries()%') <> 2
      then 'CRITICAL: the QuickBooks ledger mirror is not limited to the company''s finance users'
    when position('do not add up to its total' in pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_store(uuid,uuid,date,date,jsonb,jsonb)'))) = 0
      or position('the month does not balance' in pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_store(uuid,uuid,date,date,jsonb,jsonb)'))) = 0
      or position('has no known debit or credit side' in pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_store(uuid,uuid,date,date,jsonb,jsonb)'))) = 0
      then 'BROKEN — a QuickBooks report that does not tie out could replace a good month'
    when not exists (select 1 from pg_class c where c.oid = to_regclass('public.silo_books_ledger_v')
                      and c.reloptions @> array['security_invoker=true'])
      or has_table_privilege('anon', to_regclass('public.silo_books_ledger_v'), 'SELECT')
      then 'CRITICAL: silo_books_ledger_v is not security_invoker, or anon can read it'
    when pg_get_viewdef(to_regclass('public.silo_books_ledger_v'), true) not like '%read_through%'
      or pg_get_viewdef(to_regclass('public.silo_books_ledger_v'), true) not like '%NOT (EXISTS%'
      then 'BROKEN — silo_books_ledger_v would count a month SILO has read back twice'
    when pg_get_viewdef(to_regclass('public.silo_books_ledger_v'), true) ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
      then 'CRITICAL: silo_books_ledger_v names a company id'
    else 'ok'
  end as status;

-- QuickBooks settle and Mirror now (20261125235000). The read-back's store function must not
-- carry an UPDATE without a WHERE (production refuses one, and then no month is ever stored);
-- only a signed-in finance user may start a read or accept QuickBooks' version of an entry,
-- and only the accept function writes acceptances.
select 'QuickBooks settle and Mirror now' as check_name,
  case
    when to_regclass('public.quickbooks_entry_settlements') is null
      or to_regclass('public.quickbooks_sent_entries_check_v') is null
      or to_regprocedure('public.quickbooks_ledger_mirror_my_due(timestamptz,integer)') is null
      or to_regprocedure('public.quickbooks_accept_quickbooks_version(uuid,text)') is null
      then 'MISSING — run 20261125235000_quickbooks_settle_and_mirror_now.sql'
    when position('chart AS MATERIALIZED' in pg_get_viewdef(to_regclass('public.quickbooks_sent_entries_check_v'))) = 0
      then 'BROKEN — the sent-entries check reads the chart per account and times out for a signed-in user; run 20261127200000_quickbooks_sent_entries_check_fast.sql'
    when position('::numeric, 0) where true;' in coalesce(pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_store(uuid,uuid,date,date,jsonb,jsonb)')), '')) = 0
      then 'BROKEN — the QuickBooks read-back cannot store a month (UPDATE without WHERE); re-run 20261125235000'
    when has_function_privilege('anon', to_regprocedure('public.quickbooks_ledger_mirror_my_due(timestamptz,integer)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.quickbooks_accept_quickbooks_version(uuid,text)'), 'execute')
      then 'CRITICAL: a signed-out caller can start a QuickBooks read or settle an entry'
    when position('can_manage_journal_entries()' in pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_my_due(timestamptz,integer)'))) = 0
      or position('can_manage_journal_entries()' in pg_get_functiondef(to_regprocedure('public.quickbooks_accept_quickbooks_version(uuid,text)'))) = 0
      or position('active_company_id()' in pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_my_due(timestamptz,integer)'))) = 0
      or position('active_company_id()' in pg_get_functiondef(to_regprocedure('public.quickbooks_accept_quickbooks_version(uuid,text)'))) = 0
      then 'CRITICAL: starting a QuickBooks read or settling an entry is not limited to the company''s finance users'
    when position('p_expected_state' in pg_get_functiondef(to_regprocedure('public.quickbooks_accept_quickbooks_version(uuid,text)'))) = 0
      or position('moved_on' in pg_get_functiondef(to_regprocedure('public.quickbooks_accept_quickbooks_version(uuid,text)'))) = 0
      then 'BROKEN — an acceptance could cover a QuickBooks version the person never saw'
    when exists (select 1 from pg_class c where c.oid = to_regclass('public.quickbooks_entry_settlements')
                    and (not c.relrowsecurity
                      or has_table_privilege('anon', c.oid, 'SELECT')
                      or has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE')))
      then 'CRITICAL: quickbooks_entry_settlements is open (RLS off, readable by anon, or writable by a browser)'
    when not exists (select 1 from pg_class c where c.oid = to_regclass('public.quickbooks_sent_entries_check_v')
                      and c.reloptions @> array['security_invoker=true'])
      or has_table_privilege('anon', to_regclass('public.quickbooks_sent_entries_check_v'), 'SELECT')
      then 'CRITICAL: quickbooks_sent_entries_check_v is not security_invoker, or anon can read it'
    else 'ok'
  end as status;

-- 20261127213000: SILO against QuickBooks account by account. QuickBooks' own
-- balances per month are written only by the service role, read only by the
-- company's finance users, and count only for the lines they were read beside.
select 'QuickBooks balance check' as check_name,
  case
    when to_regclass('public.quickbooks_ledger_mirror_balances') is null
      or to_regclass('public.quickbooks_balance_check_v') is null
      or to_regclass('public.quickbooks_balance_check_months_v') is null
      or to_regprocedure('public.quickbooks_ledger_mirror_balances_store(uuid,uuid,date,date,uuid,jsonb,text)') is null
      or to_regprocedure('public.quickbooks_ledger_mirror_read_store(uuid,uuid,date,date,jsonb,jsonb)') is null
      then 'MISSING — run 20261127213000_quickbooks_balance_check.sql'
    when has_function_privilege('anon', to_regprocedure('public.quickbooks_ledger_mirror_balances_store(uuid,uuid,date,date,uuid,jsonb,text)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.quickbooks_ledger_mirror_balances_store(uuid,uuid,date,date,uuid,jsonb,text)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.quickbooks_ledger_mirror_read_store(uuid,uuid,date,date,jsonb,jsonb)'), 'execute')
      or has_function_privilege('authenticated', to_regprocedure('public.quickbooks_ledger_mirror_read_store(uuid,uuid,date,date,jsonb,jsonb)'), 'execute')
      then 'CRITICAL: a browser can write QuickBooks balances'
    when exists (select 1 from pg_class c where c.oid = to_regclass('public.quickbooks_ledger_mirror_balances')
                    and (not c.relrowsecurity
                      or has_table_privilege('anon', c.oid, 'SELECT')
                      or has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE')))
      then 'CRITICAL: quickbooks_ledger_mirror_balances is open (RLS off, readable by anon, or writable by a browser)'
    when exists (select 1 from pg_class c
                  where c.oid in (to_regclass('public.quickbooks_balance_check_v'), to_regclass('public.quickbooks_balance_check_months_v'))
                    and (not coalesce(c.reloptions @> array['security_invoker=true'], false)
                      or has_table_privilege('anon', c.oid, 'SELECT')))
      then 'CRITICAL: a balance check view is not security_invoker, or anon can read it'
    when position('balances_hash' in pg_get_viewdef(to_regclass('public.quickbooks_balance_check_v'))) = 0
      then 'BROKEN — balances read beside other ledger lines would count; re-run 20261127213000'
    when position('read_token' in pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_balances_store(uuid,uuid,date,date,uuid,jsonb,text)'))) = 0
      then 'BROKEN — an older read could overwrite or clear a newer balance check; re-run 20261127213000'
    when position('balances_read_at' in pg_get_functiondef(to_regprocedure('public.quickbooks_ledger_mirror_due(integer,integer)'))) = 0
      then 'BROKEN — months read before balances existed are never read again for them; re-run 20261127213000'
    else 'ok'
  end as status;

-- A purchase order's step set by a connected AI (po_status:write,
-- 20261125234500): the scope is grantable and on its own path, the steps are
-- COMPANY DATA rather than a list in code, a step that means units arrived
-- cannot be set without a confirmed delivery, the authority is the approving
-- person's, and no browser role can call the connection's tools.
select 'PO step set by AI' as check_name,
  case
    when to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)') is null
      or to_regprocedure('public.silo_api_po_status_options()') is null
      or to_regprocedure('public.silo_api_pos_for_status(text,integer)') is null
      or to_regprocedure('public.silo_api_may_set_po_status(uuid,uuid,uuid)') is null
      or to_regclass('public.po_status_options') is null
      or to_regclass('public.po_status_changes') is null
      then 'MISSING — run 20261125234500_po_status_write_scope.sql'
    when position('po_status:write' in pg_get_functiondef(to_regprocedure('public.silo_api_consent(text,text[])'))) = 0
      then 'BROKEN — the consent screen cannot grant po_status:write'
    when position('/rpc/silo_api_set_po_status' in pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      then 'BROKEN — the PO step tools are not on the API path allowlist'
    when position('po_status' in pg_get_constraintdef((select oid from pg_constraint where conname = 'silo_api_writes_kind_check' and conrelid = 'public.silo_api_writes'::regclass))) = 0
      then 'BROKEN — a step set by a connection does not count against its daily writes'
    when position('v_opt.needs_receipt' in pg_get_functiondef(to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)'))) = 0
      then 'CRITICAL: a connection could mark units as arrived without a delivery anyone confirmed'
    when position('v_opt.ai_settable' in pg_get_functiondef(to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)'))) = 0
      then 'CRITICAL: a connection could set any purchase-order step, including approved or cancelled'
    when position('silo_api_may_set_po_status' in pg_get_functiondef(to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)'))) = 0
      then 'CRITICAL: a connection could move a PO its own person may not change in SILO'
    when position('pg_advisory_xact_lock' in pg_get_functiondef(to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)'))) = 0
      then 'BROKEN — two calls may both take a connection''s last free write'
    when position('v_grant.company_entity_id' in pg_get_functiondef(to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)'))) = 0
      or position('active_company_id' in pg_get_functiondef(to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)'))) > 0
      then 'CRITICAL: the company follows the approver''s session instead of the grant'
    when exists (select 1 from unnest(array['anon', 'authenticated']) r(role)
                  where has_function_privilege(r.role, to_regprocedure('public.silo_api_set_po_status(uuid,text,text,text,text,text)'), 'execute')
                     or has_function_privilege(r.role, to_regprocedure('public.silo_api_may_set_po_status(uuid,uuid,uuid)'), 'execute'))
      then 'BROKEN — a browser role can call the connection''s step tools'
    when has_function_privilege('silo_integration', to_regprocedure('public.silo_po_status_changes_recent(integer,integer)'), 'execute')
      then 'BROKEN — a connection can read the card meant for the person'
    when not (select relrowsecurity from pg_class where oid = 'public.po_status_options'::regclass)
      or not (select relrowsecurity from pg_class where oid = 'public.po_status_changes'::regclass)
      then 'CRITICAL: the PO step tables have RLS off'
    when has_table_privilege('anon', 'public.po_status_options', 'select')
      or has_table_privilege('anon', 'public.po_status_changes', 'select')
      or has_table_privilege('silo_integration', 'public.po_status_options', 'select')
      then 'CRITICAL: the PO step tables are readable by anon or by an AI connection directly'
    when has_table_privilege('authenticated', 'public.po_status_changes', 'insert,update,delete')
      then 'CRITICAL: a browser can write the record of what a connection changed'
    when has_table_privilege('authenticated', 'public.po_status_options', 'truncate')
      or has_table_privilege('authenticated', 'public.po_status_changes', 'truncate')
      then 'CRITICAL: a signed-in role could empty a PO step table -- RLS does not cover TRUNCATE'
    when not has_table_privilege('authenticated', 'public.po_status_options', 'select')
      then 'BROKEN — PO Builder cannot read this company''s steps'
    when exists (select 1 from public.po_headers h
                  where h.company_entity_id is not null
                    and coalesce(btrim(h.status), '') <> ''
                    and not exists (select 1 from public.po_status_options o
                                     where o.company_entity_id = h.company_entity_id
                                       and o.name = btrim(h.status)))
      then 'BROKEN — a purchase order is at a step this company''s list does not have, so PO Builder cannot show it'
    when exists (select 1 from public.po_status_options o
                  where o.ai_settable and o.needs_receipt)
      then 'CRITICAL: a step that means units arrived is also settable by a connection'
    when position('coalesce(auth.uid(), new.created_by)' in pg_get_functiondef('public.log_po_status_change()'::regprocedure)) = 0
      then 'BROKEN — a PO status change is logged against the PO''s creator instead of whoever made it'
    when position('new.company_entity_id' in pg_get_functiondef('public.log_po_status_change()'::regprocedure)) = 0
      then 'BROKEN — a PO status history row takes its company from the session, not from the PO'
    else 'ok'
  end as status;

-- A purchase order emailed to its factory by the person's OWN AI from their
-- OWN mailbox (po_email:send, 20261128050000). SILO sends nothing: a person
-- queues the email in /v2/factories.html, the connection takes it, sends it,
-- and records what it sent. So the checks are: the scope is grantable and on
-- its own paths, a claim counts against the daily cap, the authority to queue
-- or take one is the same authority that moves that PO's step, the attachment
-- link is stored HASHED and dies with the send, the step a sent PO moves to is
-- COMPANY DATA, and no browser role can call the connection's tools or read
-- the token columns.
select 'PO emailed to factory by AI' as check_name,
  case
    when to_regprocedure('public.silo_api_po_emails_to_send(integer,text)') is null
      or to_regprocedure('public.silo_api_mark_po_email_sent(uuid,text)') is null
      or to_regprocedure('public.silo_api_po_email_grant()') is null
      or to_regprocedure('public.po_vendor_email_draft(uuid)') is null
      or to_regprocedure('public.po_vendor_send_step(uuid)') is null
      or to_regclass('public.po_vendor_emails') is null
      then 'MISSING — run 20261128050000_po_email_send_scope.sql'
    when position('po_email:send' in pg_get_functiondef(to_regprocedure('public.silo_api_consent(text,text[])'))) = 0
      then 'BROKEN — the consent screen cannot grant po_email:send'
    when position('/rpc/silo_api_po_emails_to_send' in pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      or position('/rpc/silo_api_mark_po_email_sent' in pg_get_functiondef('public.silo_api_path_allowed()'::regprocedure)) = 0
      then 'BROKEN — the PO email tools are not on the API path allowlist'
    when position('po_email_claim' in pg_get_constraintdef((select oid from pg_constraint where conname = 'silo_api_writes_kind_check' and conrelid = 'public.silo_api_writes'::regclass))) = 0
      then 'BROKEN — a PO email taken by a connection cannot be recorded, so every claim fails'
    when not exists (select 1 from pg_class where oid = 'public.po_vendor_emails'::regclass and relrowsecurity)
      then 'CRITICAL: the PO email queue has RLS off'
    when has_table_privilege('anon', 'public.po_vendor_emails', 'select')
      or has_table_privilege('silo_integration', 'public.po_vendor_emails', 'select')
      then 'CRITICAL: the PO email queue is readable by anon or directly by an AI connection'
    when has_table_privilege('authenticated', 'public.po_vendor_emails', 'truncate')
      then 'CRITICAL: a signed-in role could empty the PO email queue -- RLS does not cover TRUNCATE'
    when exists (select 1 from unnest(array['doc_token_hash', 'doc_token_expires_at', 'sent_evidence']) c(col)
                  where has_column_privilege('authenticated', 'public.po_vendor_emails', c.col, 'update'))
      then 'CRITICAL: a browser could mint or extend a PO document link, or rewrite what a connection recorded'
    when exists (select 1 from unnest(array['anon', 'authenticated']) r(role)
                  where has_function_privilege(r.role, to_regprocedure('public.silo_api_po_emails_to_send(integer,text)'), 'execute')
                     or has_function_privilege(r.role, to_regprocedure('public.silo_api_mark_po_email_sent(uuid,text)'), 'execute')
                     or has_function_privilege(r.role, to_regprocedure('public.silo_api_po_email_grant()'), 'execute'))
      then 'BROKEN — a browser role can call the connection''s PO email tools'
    when not has_function_privilege('authenticated', to_regprocedure('public.po_vendor_email_draft(uuid)'), 'execute')
      then 'BROKEN — the Factories page cannot draft a PO email'
    when position('silo_api_may_set_po_status' in pg_get_functiondef(to_regprocedure('public.silo_api_po_emails_to_send(integer,text)'))) = 0
      then 'CRITICAL: a connection could take an email for a PO its own person may not change in SILO'
    when position('extensions.digest' in pg_get_functiondef(to_regprocedure('public.silo_api_po_emails_to_send(integer,text)'))) = 0
      then 'CRITICAL: the PO document link is stored as given, so anyone who can read the row can fetch the PO'
    when position('doc_token_hash = null' in pg_get_functiondef(to_regprocedure('public.silo_api_mark_po_email_sent(uuid,text)'))) = 0
      then 'BROKEN — a PO document link outlives the email it was minted for'
    when position('claimed_by_grant_id' in pg_get_functiondef(to_regprocedure('public.silo_api_mark_po_email_sent(uuid,text)'))) = 0
      then 'CRITICAL: any connection could record a send against an email another one took'
    when position('pg_advisory_xact_lock' in pg_get_functiondef(to_regprocedure('public.silo_api_po_emails_to_send(integer,text)'))) = 0
      then 'BROKEN — two calls may both take a connection''s last free write'
    when position('v_grant.company_entity_id' in pg_get_functiondef(to_regprocedure('public.silo_api_po_emails_to_send(integer,text)'))) = 0
      or position('active_company_id' in pg_get_functiondef(to_regprocedure('public.silo_api_po_emails_to_send(integer,text)'))) > 0
      then 'CRITICAL: the company follows the approver''s session instead of the grant'
    when position('po_vendor_send_step' in pg_get_functiondef(to_regprocedure('public.silo_api_mark_po_email_sent(uuid,text)'))) = 0
      then 'BROKEN — a sent PO does not move on, so the same email is sent again tomorrow'
    when not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'po_status_options'
                    and column_name = 'is_vendor_send')
      then 'BROKEN — a company cannot say which of its steps means the factory has the PO'
    when not exists (select 1 from pg_indexes where schemaname = 'public'
                      and indexname = 'po_vendor_emails_one_live_per_po')
      then 'BROKEN — one purchase order could have two live emails, and be sent twice'
    -- 20261201194000. The queue policies ask the same question as po_headers'
    -- UPDATE rule, but they must ask it through the BROWSER-FACING predicate:
    -- silo_api_may_set_po_status takes the user as an argument and is internal,
    -- so a policy calling it directly is refused for every signed-in person
    -- (which is what happened on production, 2026-12-01).
    when to_regprocedure('public.may_queue_po_vendor_email(uuid,uuid)') is null
      or not has_function_privilege('authenticated', to_regprocedure('public.may_queue_po_vendor_email(uuid,uuid)'), 'execute')
      then 'BROKEN — nobody can queue a PO email: the browser cannot reach the authority check'
    when has_function_privilege('anon', to_regprocedure('public.may_queue_po_vendor_email(uuid,uuid)'), 'execute')
      then 'BROKEN — a signed-out caller can ask who may queue a PO email'
    when has_function_privilege('authenticated', to_regprocedure('public.silo_api_may_set_po_status(uuid,uuid,uuid)'), 'execute')
      then 'CRITICAL: silo_api_may_set_po_status is client-callable, so anyone signed in can probe another person''s authority'
    when exists (select 1 from pg_policy p
                  where p.polrelid = 'public.po_vendor_emails'::regclass
                    and p.polname in ('po_vendor_emails_queue_insert', 'po_vendor_emails_queue_update',
                                      'po_vendor_emails_queue_delete')
                    and pg_get_expr(coalesce(p.polqual, p.polwithcheck), p.polrelid) like '%silo_api_may_set_po_status%')
      then 'BROKEN — a queue policy calls the internal authority function, which the browser may not execute'
    when (select count(*) from pg_policy p
           where p.polrelid = 'public.po_vendor_emails'::regclass
             and p.polname in ('po_vendor_emails_queue_insert', 'po_vendor_emails_queue_update',
                               'po_vendor_emails_queue_delete')
             and pg_get_expr(coalesce(p.polqual, p.polwithcheck), p.polrelid) like '%may_queue_po_vendor_email%') <> 3
      then 'CRITICAL: a queue policy does not check who is queueing'
    -- 20261201200000. A claim that is never sent must not strand the PO: the
    -- browser cannot move a claimed row and one-live-per-PO blocks queueing
    -- another, so there has to be a way back, and it has to kill the document
    -- link that claim was given.
    -- 20261203050000. A PO email is copied to the people in the company who
    -- are always on one, the list is DATA (the factory's standing list, the
    -- list on the email), and who it went to is written by the database from
    -- that list -- never by the application, and never by a browser.
    when to_regprocedure('public.po_email_clean_cc(text[])') is null
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'po_vendor_emails'
                        and column_name = 'cc_emails')
      or not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'factories'
                        and column_name = 'cc_emails')
      then 'MISSING — run 20261203050000_po_email_cc_and_recipients.sql'
    when has_column_privilege('authenticated', 'public.po_vendor_emails', 'sent_recipients', 'update')
      then 'CRITICAL: a browser could rewrite who a purchase-order email was sent to'
    when not has_column_privilege('authenticated', 'public.po_vendor_emails', 'cc_emails', 'insert')
      or not has_column_privilege('authenticated', 'public.po_vendor_emails', 'cc_emails', 'update')
      or not has_column_privilege('authenticated', 'public.factories', 'cc_emails', 'update')
      then 'BROKEN — nobody can say who a purchase-order email is copied to'
    when position('cc_emails' in pg_get_functiondef(to_regprocedure('public.silo_api_po_emails_to_send(integer,text)'))) = 0
      then 'BROKEN — the cc list a person set is not handed to the AI that sends the email'
    when position('sent_recipients = v_recipients' in pg_get_functiondef(to_regprocedure('public.silo_api_mark_po_email_sent(uuid,text)'))) = 0
      or position('v_e.cc_emails' in pg_get_functiondef(to_regprocedure('public.silo_api_mark_po_email_sent(uuid,text)'))) = 0
      then 'BROKEN — the send record does not keep every recipient SILO handed over'
    when not exists (select 1 from pg_trigger t
                      where t.tgrelid = 'public.po_vendor_emails'::regclass
                        and t.tgname = 'po_vendor_emails_normalize_cc' and not t.tgisinternal)
      or not exists (select 1 from pg_trigger t
                      where t.tgrelid = 'public.factories'::regclass
                        and t.tgname = 'factories_normalize_cc' and not t.tgisinternal)
      then 'BROKEN — a cc list is stored however it was typed'
    when to_regprocedure('public.po_vendor_email_take_back(uuid)') is null
      or not has_function_privilege('authenticated', to_regprocedure('public.po_vendor_email_take_back(uuid)'), 'execute')
      then 'BROKEN — a claimed PO email that is never sent cannot be put back, and its PO cannot be emailed again'
    when exists (select 1 from unnest(array['anon', 'silo_integration']) r(role)
                  where has_function_privilege(r.role, to_regprocedure('public.po_vendor_email_take_back(uuid)'), 'execute'))
      then 'CRITICAL: a connection or a signed-out caller can take a person''s PO email back'
    when position('doc_token_hash = null' in pg_get_functiondef(to_regprocedure('public.po_vendor_email_take_back(uuid)'))) = 0
      then 'CRITICAL: taking a PO email back leaves the document link alive, so a retired claim still opens the PO'
    when position('may_queue_po_vendor_email' in pg_get_functiondef(to_regprocedure('public.po_vendor_email_take_back(uuid)'))) = 0
      then 'CRITICAL: anyone signed in could take another person''s claimed PO email back'
    else 'ok'
  end as status;

-- =============================================================================
-- Landed-cost bill bank (20261128040000)
-- A freight / duty invoice is a BILL, sourced from its inventory_freight payment
-- request, and is SPENT across purchase orders and containers. Everything here
-- exists so the shares can never exceed the bill and can never cross a tenant.
-- =============================================================================
select 'Landed cost bill bank' as check_name,
  case
    when to_regclass('public.landed_cost_bills') is null
      or to_regclass('public.landed_cost_allocations') is null
      then 'MISSING — the bill bank tables are not applied'
    when to_regclass('public.v_landed_cost_bill_balance') is null
      or to_regclass('public.v_po_landed_cost_allocations') is null
      or to_regclass('public.v_po_landed_cost_totals') is null
      then 'MISSING — a bill bank view is not applied'
    when to_regprocedure('public.silo_allocate_landed_cost_bill(uuid,jsonb)') is null
      then 'MISSING — the allocation RPC is not applied'
    when not (select relrowsecurity from pg_class where oid = 'public.landed_cost_bills'::regclass)
      or not (select relrowsecurity from pg_class where oid = 'public.landed_cost_allocations'::regclass)
      then 'CRITICAL: the bill bank tables have RLS off'
    when has_table_privilege('anon', 'public.landed_cost_bills', 'select')
      or has_table_privilege('anon', 'public.landed_cost_allocations', 'select')
      then 'CRITICAL: a signed-out role can read what this company paid in freight'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.landed_cost_allocations'::regclass
                        and tgname = 'zz_landed_cost_allocation_guard' and not tgisinternal)
      then 'CRITICAL: nothing stops a bill being allocated for more than it is worth'
    when position('for update' in pg_get_functiondef('public.landed_cost_allocation_guard()'::regprocedure)) = 0
      then 'BROKEN — two allocations at once can both pass the overspend check'
    when position('company_entity_id' in pg_get_functiondef('public.landed_cost_allocation_guard()'::regprocedure)) = 0
      then 'CRITICAL: a bill from one company could be spent on another company''s purchase order'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.payment_requests'::regclass
                        and tgname = 'zz_landed_cost_bill_sync' and not tgisinternal)
      then 'BROKEN — a freight payment request no longer becomes a bill'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.landed_cost_bills'::regclass
                        and tgname = 'zz_landed_cost_bill_guard' and not tgisinternal)
      then 'CRITICAL: costing can rewrite what a freight invoice says the company owes'
    when not exists (select 1 from pg_trigger
                      where tgrelid = 'public.landed_cost_allocations'::regclass
                        and tgname = 'zz_landed_cost_sync_po_costing' and not tgisinternal)
      then 'BROKEN — a PO''s stored freight no longer follows the bills allocated to it'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'landed_cost_allocations'
                        and column_name = 'shipment_detached')
      then 'BROKEN — deleting a container respreads its freight over the whole PO'
    when to_regclass('public.landed_cost_backfill_log') is null
      then 'MISSING — the record of what the freight correction changed'
    when not (select relrowsecurity from pg_class where oid = 'public.landed_cost_backfill_log'::regclass)
      or has_table_privilege('anon', 'public.landed_cost_backfill_log', 'select')
      or has_table_privilege('authenticated', 'public.landed_cost_backfill_log', 'insert,update,delete')
      then 'CRITICAL: the correction record is readable by anon, or writable from a browser'
    when exists (
      select 1 from public.po_costing pc
      join public.po_costing_lines cl on cl.po_costing_id = pc.id
      where coalesce(pc.alloc_method, 'proportional') = 'proportional'
        and cl.freight_alloc is not null
      group by pc.id, pc.freight_amount
      having abs(sum(cl.freight_alloc) - coalesce(pc.freight_amount, 0)) > 0.02)
      then 'BROKEN — a purchase order''s per-SKU freight shares do not add up to its freight'
    when exists (
      select 1 from public.po_costing pc
      left join public.v_po_landed_cost_totals t on t.po_header_id = pc.po_header_id
      where coalesce(pc.freight_amount, 0) is distinct from coalesce(t.freight_allocated, 0))
      then 'BROKEN — a purchase order''s stored freight disagrees with the bills on it'
    when not exists (select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
                      where i.indrelid = 'public.landed_cost_allocations'::regclass
                        and c.relname = 'landed_cost_allocations_po_key')
      or not exists (select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
                      where i.indrelid = 'public.landed_cost_allocations'::regclass
                        and c.relname = 'landed_cost_allocations_shipment_key')
      then 'BROKEN — the same bill can be put on the same purchase order twice'
    when exists (select 1 from unnest(array['anon', 'authenticated']) r(role)
                  where has_function_privilege(r.role, 'public.landed_cost_allocation_guard()'::regprocedure, 'execute')
                     or has_function_privilege(r.role, 'public.landed_cost_bill_sync()'::regprocedure, 'execute'))
      then 'BROKEN — a browser role can call a trigger function directly'
    when has_function_privilege('anon', 'public.silo_allocate_landed_cost_bill(uuid,jsonb)'::regprocedure, 'execute')
      then 'CRITICAL: a signed-out role can spend a freight bill'
    when not has_function_privilege('authenticated', 'public.silo_allocate_landed_cost_bill(uuid,jsonb)'::regprocedure, 'execute')
      then 'BROKEN — the costing page cannot allocate a bill'
    when exists (
      select 1 from public.landed_cost_bills b
      join (select bill_id, sum(amount) as spent from public.landed_cost_allocations group by bill_id) a
        on a.bill_id = b.id
      where a.spent > b.amount + 0.005)
      then 'BROKEN — a bill is allocated for more than it is worth'
    when exists (
      select 1 from public.landed_cost_allocations a
      join public.landed_cost_bills b on b.id = a.bill_id
      join public.po_headers h on h.id = a.po_header_id
      where h.company_entity_id is distinct from b.company_entity_id)
      then 'CRITICAL: a freight bill is spent on another company''s purchase order'
    else 'ok'
  end as status;

-- =============================================================================
-- The pay gate (20261129213000)
-- Seven free days, then the workspace is locked to Billing -- for companies
-- created from here on. Everything below exists so the gate cannot be lifted by
-- the tenant it applies to, and cannot wall a tenant it does not apply to.
-- =============================================================================
select 'Pay gate and trial' as check_name,
  case
    when to_regclass('public.billing_company_gate') is null
      or to_regclass('public.billing_gate_defaults') is null
      then 'BROKEN — the pay gate tables are missing; apply 20261129213000'
    when not exists (select 1 from public.billing_gate_defaults where id)
      then 'BROKEN — the gate defaults row is missing, so a new workspace gets no trial'
    when not exists (select 1 from pg_trigger
                      where tgname = 'trg_billing_gate_for_new_company'
                        and tgrelid = to_regclass('public.entities'))
      then 'BROKEN — a new workspace is created with no trial window, so it is never gated'
    when exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'billing_company_gate'
                    and not c.relrowsecurity)
      then 'CRITICAL: row level security is off on the pay gate table'
    when exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
                  where c.relname = 'billing_company_gate' and p.polcmd <> 'r')
      then 'CRITICAL: a client can write the pay gate -- a tenant could exempt itself'
    when exists (select 1 from unnest(array['anon','authenticated']) r(role)
                  where has_table_privilege(r.role, 'public.billing_company_gate', 'insert')
                     or has_table_privilege(r.role, 'public.billing_company_gate', 'update')
                     or has_table_privilege(r.role, 'public.billing_company_gate', 'delete'))
      then 'CRITICAL: a browser role holds a write grant on the pay gate'
    when exists (select 1 from unnest(array['anon','authenticated']) r(role)
                  where has_table_privilege(r.role, 'public.billing_gate_defaults', 'select'))
      then 'BROKEN — a browser role can read the gate defaults'
    when not (select prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public' and p.proname = 'billing_entitlement')
      then 'BROKEN — billing_entitlement() is not SECURITY DEFINER, so a member reads "unknown" and walks through the lock'
    when not has_function_privilege('authenticated', 'public.billing_entitlement()'::regprocedure, 'execute')
      then 'BROKEN — the chrome cannot ask whether this workspace is paid up'
    when has_function_privilege('anon', 'public.billing_entitlement()'::regprocedure, 'execute')
      then 'BROKEN — a signed-out role can ask about a company''s trial'
    when pg_get_functiondef('public.billing_set_company_gate(uuid,boolean,timestamptz,text,text)'::regprocedure)
           not like '%is_platform_admin%'
      then 'CRITICAL: the pay gate setter no longer requires a platform admin -- a tenant admin could lift its own wall'
    when exists (select 1 from unnest(array['anon','authenticated']) r(role)
                  where has_function_privilege(r.role, 'public.billing_trial_end_for_checkout(uuid)'::regprocedure, 'execute'))
      then 'BROKEN — a browser role can read a checkout trial end'
    when pg_get_functiondef('public.billing_trial_end_for_checkout(uuid)'::regprocedure)
           not like '%trial_ends_at > now()%'
      then 'BROKEN — checkout could be handed a trial end that has already passed'
    when exists (
      select 1 from public.billing_company_gate
       where trial_ends_at is not null and trial_ends_at < trial_started_at)
      then 'BROKEN — a trial window ends before it starts'
    -- 20261130220000: the gate is only operable if a platform admin can SEE
    -- it. Without these columns the Companies tab draws every workspace as
    -- "ungated" and a trial runs out with nobody watching, which is exactly
    -- what happened to the Shopify review workspace on 2026-11-30.
    when not exists (
      select 1 from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        cross join unnest(p.proargnames) an(name)
       where n.nspname = 'public' and p.proname = 'platform_list_companies'
         and an.name = 'gate_required')
      then 'BROKEN — platform_list_companies() does not report the pay gate, so the admin UI shows every workspace as ungated; apply 20261130220000'
    when has_function_privilege('anon', 'public.platform_list_companies()'::regprocedure, 'execute')
      then 'CRITICAL: a signed-out role can list every tenant and its pay gate'
    when not has_function_privilege('authenticated', 'public.platform_list_companies()'::regprocedure, 'execute')
      then 'BROKEN — the platform admin page cannot list companies; a drop/create lost the grant'
    else 'ok'
  end as status;

-- ── The second billing rail: Shopify App Pricing (20261203050000) ───────────
-- A workspace that installed SILO from the Shopify App Store is billed by
-- Shopify, not by Stripe, because an App Store app may not charge for itself
-- off platform. Three things have to hold: every OTHER workspace still reads as
-- Stripe (or the eighteen that predate the pay gate would lose Stripe
-- billing), only ACTIVE entitles, and a tenant cannot move its own rail.
select 'Shopify App Pricing rail' as check_name,
  case
    when to_regclass('public.shopify_app_subscriptions') is null
      then 'BROKEN — 20261203050000 has not been applied; a Shopify App Store workspace cannot be billed'
    when not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'billing_company_gate'
         and column_name = 'billing_source')
      then 'BROKEN — billing_company_gate has no billing_source; every workspace would be billed by Stripe'
    when exists (select 1 from public.billing_company_gate
                  where billing_source not in ('stripe', 'shopify'))
      then 'CRITICAL: a workspace is on a billing rail that does not exist'
    when coalesce(public.billing_source_for_company('00000000-0000-0000-0000-000000000000'::uuid), '')
         <> 'stripe'
      then 'CRITICAL: an unknown workspace does not default to Stripe -- every pre-existing tenant would stop being billed'
    when exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'shopify_app_subscriptions'
                    and not c.relrowsecurity)
      then 'CRITICAL: row level security is off on the Shopify subscription mirror'
    when exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
                  where c.relname = 'shopify_app_subscriptions' and p.polcmd <> 'r')
      then 'CRITICAL: a client can write the Shopify subscription mirror -- a tenant could grant itself a plan'
    when exists (select 1 from unnest(array['anon','authenticated']) r(role)
                  where has_table_privilege(r.role, 'public.shopify_app_subscriptions', 'insert')
                     or has_table_privilege(r.role, 'public.shopify_app_subscriptions', 'update')
                     or has_table_privilege(r.role, 'public.shopify_app_subscriptions', 'delete'))
      then 'CRITICAL: a browser role holds a write grant on the Shopify subscription mirror'
    when exists (select 1 from unnest(array['anon','authenticated']) r(role)
                  where has_function_privilege(r.role,
                    'public.shopify_app_subscription_upsert(text,text,text,text,text,timestamptz,timestamptz,timestamptz,numeric,text,boolean,text,jsonb)'::regprocedure,
                    'execute'))
      then 'CRITICAL: a browser role can write the Shopify subscription mirror'
    -- Only ACTIVE entitles. If any other Shopify status reached 'subscribed',
    -- a declined or frozen charge would leave the workspace open.
    when pg_get_functiondef('public.billing_entitlement()'::regprocedure) not like '%ACTIVE%'
      then 'BROKEN — billing_entitlement() does not read the Shopify subscription; a Shopify workspace would never be gated'
    when pg_get_functiondef('public.billing_usage_companies()'::regprocedure) not like '%shopify%'
      then 'BROKEN — the nightly usage run does not visit Shopify-billed workspaces, so their usage is never billed'
    -- A posted day needs the id of whichever rail it went to; the original
    -- check demanded a Stripe invoice item, which a Shopify day cannot have.
    when (select pg_get_constraintdef(oid) from pg_constraint
           where conrelid = 'public.billing_usage_postings'::regclass
             and conname = 'billing_usage_posted_has_item') not like '%external_item_id%'
      then 'BROKEN — a Shopify-billed day cannot be written down; apply 20261203050000'
    -- A subscription nobody could confirm must not be acted on in EITHER
    -- direction: it never locks a merchant out, and it never bills one. Both
    -- rules read the one staleness definition, so losing it is losing both.
    when to_regprocedure('public.shopify_billing_staleness()') is null
      then 'BROKEN — the staleness rule is gone; a stale subscription would be trusted'
    when pg_get_functiondef('public.billing_entitlement()'::regprocedure)
         not like '%shopify_billing_staleness%'
      then 'CRITICAL: the pay gate trusts a Shopify subscription of any age -- a cancelled plan whose webhook was missed stays open for ever'
    when pg_get_functiondef('public.billing_usage_next_due(uuid,timestamptz)'::regprocedure)
         not like '%subscription_stale%'
      then 'CRITICAL: the nightly run bills against a Shopify subscription nobody confirmed'
    when pg_get_functiondef('public.billing_usage_companies()'::regprocedure)
         not like '%shopify_billing_staleness%'
      then 'CRITICAL: the nightly list includes a Shopify workspace whose subscription is stale'
    -- Postgres has no min(uuid): this resolved the workspace that owns a shop,
    -- and the whole mirror write path failed at runtime until it was replaced.
    when pg_get_functiondef(
           'public.shopify_app_subscription_upsert(text,text,text,text,text,timestamptz,timestamptz,timestamptz,numeric,text,boolean,text,jsonb)'::regprocedure)
         like '%min(c.company_entity_id)%'
      then 'BROKEN — the mirror writer calls min(uuid), which does not exist; every Shopify billing write fails'
    else 'ok'
  end as status;

-- ── Usage billed monthly on the card (20261130043000) ────────────────────────
-- The three things that make this billing rather than arithmetic: a day cannot
-- be billed twice, no micro is lost, and a workspace cannot bill or unbill
-- itself. Each is a structure rather than a habit, so each can be checked here.
select 'Usage billed on the invoice' as check_name,
  case
    when to_regclass('public.billing_usage_postings') is null
      or to_regclass('public.billing_usage_settings') is null
      or to_regclass('public.billing_usage_attempts') is null
      then 'BROKEN — 20261130043000 has not been applied; metered usage reaches no invoice'
    when not exists (
      select 1 from pg_constraint
       where conrelid = 'public.billing_usage_postings'::regclass
         and contype = 'p'
         and pg_get_constraintdef(oid) like '%company_entity_id%usage_date%line%')
      then 'CRITICAL: billing_usage_postings lost its (company, day, line) key -- a retried night can bill a day twice'
    when not exists (
      select 1 from pg_constraint
       where conrelid = 'public.billing_usage_postings'::regclass
         and conname = 'billing_usage_nothing_lost')
      then 'CRITICAL: the check that every micro is billed or carried is gone -- sub-cent usage can be rounded away'
    when not exists (
      select 1 from pg_constraint
       where conrelid = 'public.billing_usage_postings'::regclass
         and conname = 'billing_usage_posted_has_item')
      then 'BROKEN — a day can be recorded as billed with no Stripe invoice item to show for it'
    when exists (
      select 1 from public.billing_usage_postings
       where micros + carried_micros <> cents * 10000 + remainder_micros)
      then 'CRITICAL: a posting bills an amount that does not match the usage behind it'
    when not (select relrowsecurity from pg_class where oid = 'public.billing_usage_postings'::regclass)
      or not (select relrowsecurity from pg_class where oid = 'public.billing_usage_settings'::regclass)
      then 'BROKEN — usage billing tables without RLS: one workspace can read another''s bill'
    when exists (
      select 1 from pg_policy
       where polrelid in ('public.billing_usage_postings'::regclass,
                          'public.billing_usage_settings'::regclass)
         and polcmd <> 'r')
      then 'CRITICAL: a non-SELECT policy on a usage billing table -- a workspace could write its own bill'
    when exists (
      select 1 from unnest(array['anon','authenticated']) r(role)
       where has_table_privilege(r.role, 'public.billing_usage_postings', 'insert')
          or has_table_privilege(r.role, 'public.billing_usage_postings', 'update')
          or has_table_privilege(r.role, 'public.billing_usage_settings', 'insert')
          or has_table_privilege(r.role, 'public.billing_usage_settings', 'update'))
      then 'CRITICAL: a browser role can write a usage billing table'
    when exists (
      select 1 from unnest(array['anon','authenticated']) r(role)
       where has_function_privilege(r.role, 'public.billing_usage_next_due(uuid,timestamptz)'::regprocedure, 'execute')
          or has_function_privilege(r.role, 'public.billing_usage_record(uuid,date,text,text,text,text,timestamptz)'::regprocedure, 'execute')
          or has_function_privilege(r.role, 'public.billing_usage_companies()'::regprocedure, 'execute'))
      then 'CRITICAL: a browser role can drive the nightly billing functions'
    when pg_get_functiondef('public.billing_usage_record(uuid,date,text,text,text,text,timestamptz)'::regprocedure)
           not like '%billing_usage_day_plan%'
      then 'CRITICAL: the recorder has stopped reading the one place money is worked out -- it bills what its caller claims, and days can be skipped for good'
    when pg_get_functiondef('public.billing_usage_record(uuid,date,text,text,text,text,timestamptz)'::regprocedure)
           not like '%p_status <> (v_plan->>''status'')%'
      then 'CRITICAL: the recorder believes its caller about whether a day is charged -- a held day can be billed anyway'
    when pg_get_functiondef('public.billing_usage_next_due(uuid,timestamptz)'::regprocedure)
           not like '%billing_usage_day_plan%'
      then 'CRITICAL: the night''s list works money out separately from the recorder -- the two can disagree'
    when exists (
      select 1 from unnest(array['anon','authenticated']) r(role)
       where has_function_privilege(r.role, 'public.billing_usage_day_plan(uuid,text,timestamptz)'::regprocedure, 'execute')
          or has_function_privilege(r.role, 'public.billing_usage_next_day(uuid,text,timestamptz)'::regprocedure, 'execute'))
      then 'CRITICAL: a browser role can read the billing plan functions'
    when pg_get_functiondef('public.billing_usage_set(boolean,numeric)'::regprocedure)
           not like '%is_owner_admin_of_active_company%'
      then 'BROKEN — anyone in a workspace can switch its usage billing on or off'
    -- The attempt record: the only durable evidence that a run reached Stripe.
    -- Without the delete in the recorder, every night searches Stripe for days
    -- that are already settled; with first_attempt_at movable, an orphan ages
    -- out of that search and gets charged a second time.
    when pg_get_functiondef('public.billing_usage_record(uuid,date,text,text,text,text,timestamptz)'::regprocedure)
           not like '%delete from public.billing_usage_attempts%'
      then 'CRITICAL: the recorder no longer clears the attempt record -- a settled day looks like an item Stripe may be holding, for ever'
    when pg_get_functiondef('public.billing_usage_attempt_note(uuid,date,text,bigint,timestamptz)'::regprocedure)
           like '%first_attempt_at =%'
      then 'CRITICAL: an attempt''s first timestamp can move -- it is the far edge of the Stripe search, and moving it ages an unrecorded item out of reach'
    when exists (
      select 1 from pg_policy where polrelid = 'public.billing_usage_attempts'::regclass)
      or not (select relrowsecurity from pg_class where oid = 'public.billing_usage_attempts'::regclass)
      then 'BROKEN — the attempts table is reachable from a browser; it is the night''s own record and nobody else''s'
    when exists (
      select 1 from unnest(array['anon','authenticated']) r(role)
       where has_table_privilege(r.role, 'public.billing_usage_attempts', 'select')
          or has_table_privilege(r.role, 'public.billing_usage_attempts', 'insert')
          or has_table_privilege(r.role, 'public.billing_usage_attempts', 'update')
          or has_table_privilege(r.role, 'public.billing_usage_attempts', 'delete'))
      then 'CRITICAL: a browser role can reach the attempts table -- it could send the night searching the wrong window, or none'
    when exists (
      select 1 from unnest(array['anon','authenticated']) r(role)
       where has_function_privilege(r.role, 'public.billing_usage_attempt_seen(uuid,date,text)'::regprocedure, 'execute')
          or has_function_privilege(r.role, 'public.billing_usage_attempt_note(uuid,date,text,bigint,timestamptz)'::regprocedure, 'execute'))
      then 'CRITICAL: a browser role can drive the attempt record'
    else 'ok'
  end as status;

-- ---------------------------------------------------------------------------
-- Check: every column of a column-granted table is either granted to
-- `authenticated` or deliberately withheld.
--
-- WHY THIS EXISTS. On 2026-12-01 the Integrations page went blank for every
-- workspace for four minutes. ad_platform_connections grants SELECT COLUMN BY
-- COLUMN -- access_token and refresh_token are withheld on purpose -- and the
-- migration that added amazon_profile_id / amazon_region granted neither.
-- Postgres answers a select that merely NAMES an ungranted column with
-- "permission denied for table", so the one query that loads every ad
-- connection failed outright and no card rendered, Amazon's or anyone's.
-- Nothing in the repo could see it: the table existed, the columns existed,
-- RLS was right.
--
-- So: a column on one of these tables must appear in WITHHELD below or be
-- granted. Withholding a new column is a one-line addition here, which is the
-- point -- it makes the decision visible instead of accidental.
with withheld(table_name, column_name) as (
  values
    -- OAuth and API credentials. A browser must never read these; the edge
    -- functions use the service role.
    ('ad_platform_connections','access_token'), ('ad_platform_connections','refresh_token'),
    ('klaviyo_connections','access_token'), ('klaviyo_connections','refresh_token'),
    ('klaviyo_connections','api_key'),
    ('quickbooks_connections','access_token'), ('quickbooks_connections','refresh_token'),
    ('shopify_connections','access_token'), ('shopify_connections','refresh_token'),
    ('shopify_connections','refresh_token_expires_at'),
    -- What a scan cost us, not the customer's business.
    ('affiliate_customer_scans','cost_usd'),
    -- The vendor-document link's own secrets and send bookkeeping.
    ('po_vendor_emails','doc_token_hash'), ('po_vendor_emails','doc_token_expires_at'),
    ('po_vendor_emails','claimed_by_grant_id'), ('po_vendor_emails','idempotency_key'),
    -- The bearer token of a connected MCP server (20261205031000). Withheld on
    -- purpose: silo-action-run reads it with the service role and nothing else
    -- ever does. The browser reads this table through
    -- silo_mcp_connections_v, which exposes has_token instead of the token.
    ('silo_mcp_connections','auth_token'),
    -- The same, for what a sign-in leaves behind (20261205073000): a refresh
    -- token mints new access tokens, and the client secret is SILO's identity
    -- at a server that issued one. Both are the service role's alone.
    ('silo_mcp_connections','refresh_token'),
    ('silo_mcp_connections','oauth_client_secret'),
    -- Not secrets, but not the browser's either: how SILO identifies itself
    -- at a vendor and where that vendor sends the person back. The page
    -- reads silo_mcp_connections_v, which carries what it needs to draw a
    -- row, so granting these would widen the table for nothing.
    ('silo_mcp_connections','oauth_client_id'),
    ('silo_mcp_connections','oauth_redirect_uri'),
    ('silo_mcp_connections','oauth_token_endpoint'),
    -- Which MCP dialect the server speaks and when that was learned
    -- (20261208090000). silo-action-run's own note, read and written with
    -- the service role only; the page has no use for it and the view does
    -- not carry it. scripts/tests/mcp-directory-database.test.mjs fails if
    -- either is ever granted.
    ('silo_mcp_connections','protocol_dialect'),
    ('silo_mcp_connections','protocol_dialect_at'),
    -- WHICH HEADER this connection's credential travels in (20261209233000).
    -- Not a secret -- a header name -- but it is how the token is sent, it is
    -- copied from the directory row by the save RPC rather than typed, and
    -- the page draws a row from silo_mcp_connections_v, which does not carry
    -- it. Granting it would widen the table for nothing.
    ('silo_mcp_connections','auth_header'),
    -- The workspace's own registered application (20261211220000): its client
    -- secret is the service role's alone, withheld from the browser by column
    -- grant; the page reads has_secret through silo_mcp_workspace_clients_v.
    ('silo_mcp_workspace_clients','client_secret')
), granted as (
  select p.table_name, p.column_name
    from information_schema.column_privileges p
   where p.table_schema = 'public' and p.grantee = 'authenticated'
     and p.privilege_type = 'SELECT'
), column_granted_tables as (
  -- Only tables that grant per column. A table granted wholesale cannot have
  -- this problem, and a table granted to nobody is not browser-facing at all.
  select distinct table_name from granted
), gaps as (
  select c.table_name || '.' || c.column_name as col
    from information_schema.columns c
    join column_granted_tables t on t.table_name = c.table_name
    left join granted g on g.table_name = c.table_name and g.column_name = c.column_name
    left join withheld w on w.table_name = c.table_name and w.column_name = c.column_name
   where c.table_schema = 'public' and g.column_name is null and w.column_name is null
)
select
  'ad/connection column grants' as check_name,
  case when not exists (select 1 from gaps) then 'ok'
       else 'CRITICAL: a browser cannot select these columns, which breaks every query that names them, for every workspace: '
            || (select string_agg(col, ', ' order by col) from gaps)
            || ' -- grant select (<column>) on public.<table> to authenticated, or add it to the withheld list in this check'
  end as status;

-- The notification bell (20261201230000): a feed of events in two scopes.
-- Three things must hold or the bell is either blind or a leak: routing lives
-- in data (not code), only the revoked writer can post a row, and a person
-- reads their own items plus their department's UNCLAIMED work -- never a row
-- targeted at somebody else.
select 'Notification bell' as check_name,
 case when to_regclass('public.silo_notifications') is null
        or to_regclass('public.silo_notification_reads') is null
        or to_regclass('public.silo_notification_routes') is null
        or to_regclass('public.silo_notifications_v') is null
        or to_regprocedure('public.silo_notify(uuid,text,text,text,text,uuid,uuid,text,uuid,text)') is null
        or to_regprocedure('public.silo_notifications_mark_read(uuid[])') is null
        or to_regprocedure('public.silo_notification_counts()') is null
   then 'MISSING — run 20261201230000_notification_bell.sql'
  when not exists (select 1 from pg_class where oid = 'public.silo_notifications'::regclass and relrowsecurity)
    or not exists (select 1 from pg_class where oid = 'public.silo_notification_reads'::regclass and relrowsecurity)
    or not exists (select 1 from pg_class where oid = 'public.silo_notification_routes'::regclass and relrowsecurity)
   then 'CRITICAL: a notification table has RLS off'
  when to_regprocedure('public.silo_notify(uuid,text,text,text,text,uuid,uuid,text,uuid)') is not null
   then 'STALE — re-run 20261201230000_notification_bell.sql: the old 9-argument writer is still there, unrevoked'
  when has_function_privilege('anon', 'public.silo_notify(uuid,text,text,text,text,uuid,uuid,text,uuid,text)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_notify(uuid,text,text,text,text,uuid,uuid,text,uuid,text)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_notification_department(uuid,text)', 'execute')
    or has_function_privilege('authenticated', 'public.silo_notifications_purge()', 'execute')
   then 'CRITICAL: a browser can post or route its own notifications'
  when has_table_privilege('authenticated', 'public.silo_notifications', 'INSERT')
    or has_table_privilege('authenticated', 'public.silo_notifications', 'UPDATE')
    or has_table_privilege('anon', 'public.silo_notifications', 'SELECT')
   then 'CRITICAL: the notification feed is writable from a browser, or readable by anon'
  when (select count(*) from pg_policy where polrelid = 'public.silo_notifications'::regclass) <> 1
   then 'CRITICAL: silo_notifications must carry exactly one policy (select); any write policy is a way to forge a notification'
  when position('silo_my_department' in coalesce(
         (select pg_get_expr(polqual, polrelid) from pg_policy
           where polrelid = 'public.silo_notifications'::regclass limit 1), '')) = 0
   then 'STALE — re-run 20261201230000_notification_bell.sql: the feed no longer scopes by department'
  -- The regex, not a substring: whether the deparse qualifies the function
  -- with `public.` depends on the search_path this file is run under.
  when coalesce((select pg_get_expr(polqual, polrelid) from pg_policy
                  where polrelid = 'public.silo_notifications'::regclass limit 1), '')
       !~ 'target_user_id IS NULL\) AND (public\.)?is_exec_or_owner'
   then 'CRITICAL: exec/owner can read notifications targeted at another person, not only unclaimed work'
  when not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'silo_notifications' and column_name = 'event_key')
   then 'STALE — re-run 20261201230000_notification_bell.sql: without event_key a draft that becomes ready a second time never notifies again'
  when not exists (select 1 from public.silo_notification_routes where company_entity_id is null)
   then 'STALE — re-run 20261201230000_notification_bell.sql: the product default routes are gone, so no department sees anything'
  when position('''America/Los_Angeles''' in coalesce(pg_get_viewdef('public.silo_notifications_v'::regclass), '')) > 0
   then 'CRITICAL: the notification feed hardcodes a timezone'
  -- The four writers are SECURITY DEFINER trigger functions, and Supabase's
  -- default privileges grant EXECUTE on a new public function to anon and
  -- authenticated unless it is revoked. 20261201230000 shipped without the
  -- revoke and turned the definer-reachability check red the same evening;
  -- 20261202003000 is the revoke. Asked per role so a partial revoke is named.
  when (select bool_or(has_function_privilege('anon', p.oid, 'execute')
                    or has_function_privilege('authenticated', p.oid, 'execute'))
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('tg_notify_payment_request','tg_notify_launch_task',
                             'tg_notify_comp_request','tg_notify_on_deck'))
   then 'STALE — run 20261202003000_notification_bell_trigger_grants.sql: a bell trigger function is still EXECUTE-able by a browser role'
  else 'ok' end as status;
-- End notification bell checks.

-- =============================================================================
-- Conversational onboarding pilot (20261201233000)
-- =============================================================================
-- In the order it would hurt:
--  * a browser grant for anon, or a policy that is not scoped to BOTH the
--    active company and the caller, discloses one owner's setup progress --
--    and the first dashboard they made -- to somebody else;
--  * onboarding_first_dashboard() must stay SECURITY INVOKER. Definer would
--    let it insert a dashboard into a workspace the caller cannot write to,
--    which is the tenant boundary, not a nicety;
--  * the conditional claim (`first_dashboard_id is null`) is the whole of the
--    retry-safety: without it a double click, a refresh or a second tab makes
--    a second dashboard, and the session then names only one of them;
--  * the unique index is what makes the page's insert idempotent, so a
--    refresh during setup cannot start a second conversation.
select 'Onboarding pilot storage' as check_name,
 case when to_regclass('public.onboarding_sessions') is null
   or to_regprocedure('public.onboarding_first_dashboard(text,text,uuid,jsonb,jsonb)') is null
  then 'MISSING: run 20261201233000_onboarding_sessions.sql'
 when not (select relrowsecurity from pg_class where oid = to_regclass('public.onboarding_sessions'))
  then 'CRITICAL: RLS is off on onboarding_sessions -- every tenant can read every other owner''s setup'
 when has_table_privilege('anon', to_regclass('public.onboarding_sessions'), 'SELECT')
  then 'CRITICAL: anon holds a grant on onboarding_sessions'
 when exists (
   select 1 from pg_policy p
   where p.polrelid = to_regclass('public.onboarding_sessions')
     and (coalesce(pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) !~ 'active_company_id'
       or coalesce(pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) !~ 'auth\.uid'))
  then 'CRITICAL: an onboarding_sessions policy is not scoped to both the active company and the caller'
 when (select prosecdef from pg_proc where oid = to_regprocedure('public.onboarding_first_dashboard(text,text,uuid,jsonb,jsonb)'))
  then 'CRITICAL: onboarding_first_dashboard() is SECURITY DEFINER -- it could write a dashboard into a workspace the caller cannot'
 when pg_get_functiondef(to_regprocedure('public.onboarding_first_dashboard(text,text,uuid,jsonb,jsonb)'))
        !~ 'first_dashboard_id is null'
  then 'CRITICAL: the first-dashboard claim is no longer conditional -- a double click or a refresh makes a second dashboard'
 when not exists (
   select 1 from pg_index i
   where i.indrelid = to_regclass('public.onboarding_sessions') and i.indisunique
     -- attname is `name`, and there is no name[] = text[] operator: without
     -- the cast the whole statement fails with 42883 and this check NEVER
     -- runs, which is how it shipped on 2026-12-01.
     and (select array_agg(a.attname::text order by a.attname) from pg_attribute a
           where a.attrelid = i.indrelid and a.attnum = any(i.indkey))
         = array['company_entity_id', 'user_id'])
  then 'BROKEN: onboarding_sessions has no unique (company_entity_id, user_id) -- a refresh can start a second conversation'
 when not exists (
   select 1 from pg_trigger t
   where t.tgrelid = to_regclass('public.onboarding_sessions')
     and not t.tgisinternal
     and pg_get_triggerdef(t.oid) ~ 'stamp_company_entity_id')
  then 'BROKEN: onboarding_sessions is missing the company stamp trigger (attach_stamp_company_entity_id_triggers)'
 else 'ok' end as status;

-- =============================================================================
-- Guided setup for a NEW workspace (20261204013000)
-- The conversation at /v2/onboarding.html opens on entities.meta.onboarding_chat.
-- Nothing wrote that key until this file, which is why the first signup after
-- the pilot shipped never saw it. These checks are about the STAMP existing, not
-- about any one company's answer.
-- =============================================================================
select 'Guided setup for new workspaces' as check_name,
  case
    when to_regclass('public.onboarding_chat_defaults') is null
      then 'BROKEN - onboarding_chat_defaults is missing; apply 20261204013000'
    when not exists (select 1 from public.onboarding_chat_defaults where id)
      then 'BROKEN - the defaults row is missing, so a new workspace is stamped by nothing'
    when not exists (select 1 from pg_trigger
                      where tgname = 'trg_onboarding_chat_for_new_company'
                        and tgrelid = to_regclass('public.entities'))
      then 'BROKEN - a new workspace is created with no onboarding_chat flag, so its owner never gets the guided setup'
    when not (select prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public' and p.proname = 'onboarding_chat_for_new_company')
      then 'BROKEN - onboarding_chat_for_new_company() is not SECURITY DEFINER, so it cannot read its own defaults row and every new workspace is born off'
    when pg_get_functiondef(to_regprocedure('public.onboarding_chat_for_new_company()'))
           !~ 'onboarding_chat'
      then 'BROKEN - the stamp no longer names onboarding_chat'
    when exists (select 1 from unnest(array['anon','authenticated']) r(role)
                  where has_table_privilege(r.role, 'public.onboarding_chat_defaults', 'select')
                     or has_table_privilege(r.role, 'public.onboarding_chat_defaults', 'update'))
      then 'BROKEN - a browser role can read or write the guided-setup default'
    when has_function_privilege('anon', 'public.onboarding_chat_for_new_company()', 'execute')
      or has_function_privilege('authenticated', 'public.onboarding_chat_for_new_company()', 'execute')
      then 'CRITICAL: the SECURITY DEFINER stamp is executable by a browser role - run 20261204220000_onboarding_chat_stamp_not_callable.sql'
 else 'ok' end as status;

-- Importing reps a brand already runs, with the codes those reps already use
-- (20261203030000). The risk this check exists for is a code that is EARNING
-- TODAY: SILO adopts it by Shopify's own discount id and must never recreate,
-- rename, re-date or re-rate it, so `adopted_at` is what says a code was
-- taken over rather than made, and the history function is what lets a brand
-- see the orders a code already took WITHOUT paying commission on them.
select 'Affiliate rep import' as check_name,
  case
    when to_regprocedure('public.affiliate_code_order_history(text[])') is null
      then 'MISSING — run 20261203030000_affiliate_rep_import.sql'
    when not exists (select 1 from pg_attribute
                      where attrelid = to_regclass('public.affiliate_codes')
                        and attname = 'adopted_at' and not attisdropped)
      then 'MISSING — run 20261203030000_affiliate_rep_import.sql (affiliate_codes.adopted_at)'
    when not exists (select 1 from pg_attribute
                      where attrelid = to_regclass('public.affiliates')
                        and attname = 'imported_at' and not attisdropped)
      then 'MISSING — run 20261203030000_affiliate_rep_import.sql (affiliates.imported_at)'
    -- The brand's OWN discount window, restored on a resume so a pause never
    -- re-dates their discount or erases an expiry they set on purpose.
    when (select count(*) from pg_attribute
           where attrelid = to_regclass('public.affiliate_codes')
             and attname in ('adopted_starts_at', 'adopted_ends_at') and not attisdropped) <> 2
      then 'MISSING — run 20261203030000_affiliate_rep_import.sql (affiliate_codes adopted window)'
    -- An adopted code earns from the INSTANT it was taken over, not from the
    -- start of that day: the brand settled the morning's orders by hand.
    when not exists (select 1 from pg_attribute
                      where attrelid = to_regclass('public.affiliate_codes')
                        and attname = 'earns_from' and not attisdropped)
      then 'MISSING — run 20261203030000_affiliate_rep_import.sql (affiliate_codes.earns_from)'
    when position('ac.earns_from' in coalesce(pg_get_functiondef(
           to_regprocedure('public.affiliate_resolve_attributions(uuid, date, date)')), '')) = 0
      then 'BROKEN — the attribution window ignores earns_from, so an order settled before migration can be paid twice'
    -- An imported rep is an ordinary prospect, so every later step (invite,
    -- resend, suppression) is the path that already exists.
    when not exists (select 1 from pg_constraint
                      where conrelid = to_regclass('public.affiliate_prospects')
                        and conname = 'affiliate_prospects_source_check')
      then 'BROKEN — affiliate_prospects has no source check'
    -- An imported rep is identified by their EMAIL: they have no channel yet,
    -- so a constraint demanding a handle or a profile URL refuses every one.
    when position('contact_email' in pg_get_constraintdef(
           (select oid from pg_constraint
             where conrelid = to_regclass('public.affiliate_prospects')
               and conname = 'affiliate_prospects_identifiable'))) = 0
      then 'BROKEN — affiliate_prospects_identifiable does not accept an email, so a rep with no channel cannot be imported'
    when position('imported' in pg_get_constraintdef(
           (select oid from pg_constraint
             where conrelid = to_regclass('public.affiliate_prospects')
               and conname = 'affiliate_prospects_source_check'))) = 0
      then 'BROKEN — affiliate_prospects does not accept the imported source, so a rep import cannot record where a rep came from'
    -- One imported rep per email per program. They have no handle or profile
    -- URL, so affiliate_prospects_identity keys them all as NULL and permits
    -- unlimited duplicates: two imports of one list would be two signup links
    -- to one person.
    when not exists (select 1 from pg_index i
                      where i.indrelid = to_regclass('public.affiliate_prospects')
                        and i.indisunique
                        and i.indexrelid = to_regclass('public.affiliate_prospects_imported_identity'))
      then 'BROKEN — affiliate_prospects_imported_identity is missing or not unique, so one rep can be imported twice'
    -- SECURITY INVOKER: shopify_orders RLS is the whole tenant boundary for
    -- the history, as it is for shopify_order_discount_codes_v.
    when (select prosecdef from pg_proc where oid = to_regprocedure('public.affiliate_code_order_history(text[])'))
      then 'CRITICAL: affiliate_code_order_history() is SECURITY DEFINER — it would read every tenant''s orders'
    when has_function_privilege('anon', to_regprocedure('public.affiliate_code_order_history(text[])'), 'execute')
      then 'CRITICAL: anon can read order history through affiliate_code_order_history()'
    -- Cancelled orders are not history anyone should be shown as sales, and
    -- the index predicate must stay in the function or the planner stops
    -- using it (the #1258 timeout).
    when position('cancelled_at is null' in pg_get_functiondef(to_regprocedure('public.affiliate_code_order_history(text[])'))) = 0
      then 'BROKEN — the code history counts cancelled orders'
    when position('discount_codes is not null' in pg_get_functiondef(to_regprocedure('public.affiliate_code_order_history(text[])'))) = 0
      then 'BROKEN — the code history no longer repeats the partial index predicate, so it cannot use shopify_orders_discount_codes_idx'
    else 'ok'
  end as status;

-- Friday auto-pay (20261203080000). Everything here is a way for an
-- automation that MOVES MONEY to go wrong quietly.
select 'affiliate auto-pay' as check_name,
  case
    when to_regclass('public.affiliate_autopay_runs') is null
      then 'BROKEN — affiliate_autopay_runs is missing, so a Friday run cannot be claimed and a retried workflow would build a second set of payouts'
    -- The two columns v2/affiliates/studio.js reads and writes. Before this
    -- migration neither existed and the Home switch's write would have failed.
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_programs'
                        and column_name in ('payout_mode', 'auto_pay_ceiling_cents')
                      having count(*) = 2)
      then 'BROKEN — affiliate_programs is missing payout_mode or auto_pay_ceiling_cents, so the Friday switch cannot be saved'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_payouts'
                        and column_name = 'approved_automatically')
      then 'BROKEN — affiliate_payouts.approved_automatically is missing, so an unattended approval cannot be told from a person''s'
    -- The claim. Without it a retried or overlapping workflow pays the week
    -- twice, which is the single worst outcome available here.
    when not exists (select 1 from pg_index i
                      where i.indrelid = to_regclass('public.affiliate_autopay_runs')
                        and i.indisunique
                        and i.indexrelid = to_regclass('public.affiliate_autopay_runs_once'))
      then 'CRITICAL: affiliate_autopay_runs_once is missing or not unique — a retried Friday run would build a second set of payouts'
    -- An unattended approval has no approver, so the old
    -- `(approved_at is null) = (approved_by is null)` would refuse every one.
    when position('approved_by IS NULL) OR (approved_at IS NOT NULL' in
           coalesce(pg_get_constraintdef((select oid from pg_constraint
             where conrelid = to_regclass('public.affiliate_payouts')
               and conname = 'affiliate_payouts_approval')), '')) = 0
      then 'BROKEN — affiliate_payouts_approval still demands an approver for every approval, so every Friday auto-pay run fails'
    -- ...and the other half of that trade: approved still implies a time.
    when not exists (select 1 from pg_constraint
                      where conrelid = to_regclass('public.affiliate_payouts')
                        and conname = 'affiliate_payouts_states_in_order')
      then 'BROKEN — affiliate_payouts_states_in_order is gone, so a payout can be approved with no approval time at all'
    when not exists (select 1 from pg_constraint
                      where conrelid = to_regclass('public.affiliate_payouts')
                        and conname = 'affiliate_payouts_auto_has_no_approver')
      then 'BROKEN — nothing stops a row claiming both that a person approved it and that the automation did'
    -- The money gates. These three functions run as the service role and
    -- bypass RLS; a client that can execute one can build and approve a
    -- payout for any affiliate in any company.
    when has_function_privilege('authenticated', to_regprocedure('public.affiliate_build_payout_for(uuid, uuid, date, uuid)'), 'execute')
         or has_function_privilege('anon', to_regprocedure('public.affiliate_build_payout_for(uuid, uuid, date, uuid)'), 'execute')
      then 'CRITICAL: a browser session can execute affiliate_build_payout_for() — it takes the company as an argument and has no gate of its own'
    when has_function_privilege('authenticated', to_regprocedure('public.affiliate_approve_payout_for(uuid, uuid, uuid)'), 'execute')
         or has_function_privilege('anon', to_regprocedure('public.affiliate_approve_payout_for(uuid, uuid, uuid)'), 'execute')
      then 'CRITICAL: a browser session can execute affiliate_approve_payout_for() — approving a payout without the money gate'
    when has_function_privilege('authenticated', to_regprocedure('public.affiliate_autopay_run(date, uuid)'), 'execute')
         or has_function_privilege('anon', to_regprocedure('public.affiliate_autopay_run(date, uuid)'), 'execute')
      then 'CRITICAL: a browser session can execute affiliate_autopay_run() — releasing every workspace''s Friday money on demand'
    -- The browser's own entry points must keep their gates and their names.
    when position('can_approve_affiliate_commissions' in pg_get_functiondef(to_regprocedure('public.affiliate_approve_payout(uuid)'))) = 0
      then 'CRITICAL: affiliate_approve_payout() no longer asks can_approve_affiliate_commissions()'
    when position('can_manage_affiliate_programs' in pg_get_functiondef(to_regprocedure('public.affiliate_build_payout(uuid, date)'))) = 0
      then 'BROKEN — affiliate_build_payout() no longer asks can_manage_affiliate_programs()'
    -- A SQLSTATE ending 000 is the whole CLASS in PostgreSQL: 55000 as the
    -- "nothing payable" code would be caught by nothing else, but the run's
    -- handler for it would then also swallow 55001 (below the minimum) and
    -- 55P03 (lock not available) and report both as a quiet week.
    when position('errcode = ''55000''' in pg_get_functiondef(to_regprocedure('public.affiliate_build_payout_for(uuid, uuid, date, uuid)'))) > 0
      then 'BROKEN — affiliate_build_payout_for() raises the 55000 class code, so the Friday run cannot tell "nobody was owed anything" from "below the minimum" or a lock failure'
    when position('errcode = ''55002''' in pg_get_functiondef(to_regprocedure('public.affiliate_build_payout_for(uuid, uuid, date, uuid)'))) = 0
      then 'BROKEN — affiliate_build_payout_for() no longer raises a specific code for "nothing payable", so the run cannot count that outcome'
    when position('sqlstate ''55000''' in pg_get_functiondef(to_regprocedure('public.affiliate_autopay_run(date, uuid)'))) > 0
      then 'BROKEN — affiliate_autopay_run() handles the 55000 CLASS, so a lock failure would be recorded as a Friday where nobody was owed anything'
    -- The run log names amounts released without a person. It is for whoever
    -- is answerable for that money, not for every member of the workspace.
    when has_table_privilege('anon', 'public.affiliate_autopay_runs', 'select')
      then 'CRITICAL: anon can read affiliate_autopay_runs'
    when has_table_privilege('authenticated', 'public.affiliate_autopay_runs', 'insert')
         or has_table_privilege('authenticated', 'public.affiliate_autopay_runs', 'update')
         or has_table_privilege('authenticated', 'public.affiliate_autopay_runs', 'delete')
      then 'BROKEN — a browser session can write affiliate_autopay_runs, so a Friday claim can be faked or deleted'
    when not (select relrowsecurity from pg_class where oid = to_regclass('public.affiliate_autopay_runs'))
      then 'CRITICAL: affiliate_autopay_runs has RLS disabled — one workspace would read another''s payout runs'
    when not exists (select 1 from pg_policy
                      where polrelid = to_regclass('public.affiliate_autopay_runs')
                        and position('can_approve_affiliate_commissions' in pg_get_expr(polqual, polrelid)) > 0)
      then 'BROKEN — the affiliate_autopay_runs policy no longer narrows to the people who may read a payout attempt'
    -- The duplicate guard. The 2026-11-30 audit found this the one remaining
    -- way to pay somebody twice, and 29 of the 31 live ledger rows are manual.
    when not exists (select 1 from pg_trigger
                      where tgrelid = to_regclass('public.affiliate_commission_ledger')
                        and tgname = 'affiliate_ledger_refuse_duplicate_adjustment_trg'
                        and tgenabled <> 'D')
      then 'BROKEN — nothing refuses a manual adjustment typed twice, which is the one way left to pay an affiliate twice'
    when position('pg_advisory_xact_lock' in
           coalesce(pg_get_functiondef(to_regprocedure('public.affiliate_ledger_refuse_duplicate_adjustment()')), '')) = 0
      then 'BROKEN — the duplicate-adjustment check is not serialized, so two concurrent inserts can both pass it'
    when has_function_privilege('authenticated', to_regprocedure('public.affiliate_ledger_refuse_duplicate_adjustment()'), 'execute')
         or has_function_privilege('anon', to_regprocedure('public.affiliate_ledger_refuse_duplicate_adjustment()'), 'execute')
      then 'BROKEN — a browser session can execute the duplicate-adjustment trigger function directly'
    else 'ok'
  end as status;

-- ── Founding a workspace from a Shopify App Store install (20261203220000) ──
-- The App Store path has to be able to produce a customer: a merchant who
-- installs SILO and has no workspace names one and is set up. The danger is
-- the one 20260918120000 was written for -- signUp is public and the anon key
-- is published, so founding must never be something a caller can ask for. The
-- install's claim is held by an edge function and the function is service-role
-- only; that grant IS the boundary. And the workspace must land on the Shopify
-- rail in the same transaction, because a workspace billed by Stripe after an
-- App Store install is exactly what Shopify paused the app over.
select 'Shopify App Store install founding' as check_name,
  case
    when to_regprocedure('public.shopify_found_company_from_install(text,uuid,text,text,text)') is null
      then 'MISSING — run 20261203220000_shopify_install_founds_company.sql; an App Store install with no workspace is a dead end'
    when exists (select 1 from unnest(array['anon', 'authenticated', 'silo_integration']) r(role)
                  where has_function_privilege(r.role,
                    'public.shopify_found_company_from_install(text,uuid,text,text,text)'::regprocedure,
                    'execute'))
      then 'CRITICAL: a browser or integration role can found a workspace directly, bypassing the install claim'
    when not has_function_privilege('service_role',
            'public.shopify_found_company_from_install(text,uuid,text,text,text)'::regprocedure, 'execute')
      then 'BROKEN — the install function cannot found a workspace, so an App Store install dead-ends'
    when position('shopify' in pg_get_functiondef(
            'public.shopify_found_company_from_install(text,uuid,text,text,text)'::regprocedure)) = 0
      then 'CRITICAL: founding does not set the Shopify billing rail -- an App Store workspace would be charged by Stripe'
    when position('expires_at <= now()' in pg_get_functiondef(
            'public.shopify_found_company_from_install(text,uuid,text,text,text)'::regprocedure)) = 0
      then 'CRITICAL: founding does not refuse a stale install claim'
    when exists (select 1 from public.entities e
                  join public.billing_company_gate g on g.company_entity_id = e.id
                 where e.source = 'shopify_app_store' and g.billing_source <> 'shopify')
      then 'CRITICAL: a workspace founded from the Shopify App Store is being billed by Stripe'
    when exists (select 1 from public.entities e
                 where e.source = 'shopify_app_store'
                   and not exists (select 1 from public.entity_memberships m
                                    where m.entity_id = e.id and m.role = 'owner_admin'))
      then 'BROKEN — a workspace founded from an App Store install has no owner'
    else 'ok'
  end as status;

-- The AI credit gate and the usage ceiling follow the billing rail. Both only
-- bite once ai_billing_settings.mode is 'enforce', which is exactly why they
-- are checked here rather than noticed by a merchant.
select 'AI credit and ceiling follow the billing rail' as check_name,
  case
    when to_regprocedure('public.ai_credit_open(uuid,uuid,uuid,text,text,bigint,bigint,integer,integer,text)') is null
      then 'MISSING — ai_credit_open is absent'
    when position('billing_source_for_company' in pg_get_functiondef(
            'public.ai_credit_open(uuid,uuid,uuid,text,text,bigint,bigint,integer,integer,text)'::regprocedure)) = 0
      then 'CRITICAL: the credit gate ignores the billing rail — in enforce mode a paying Shopify merchant is refused AI over a balance their rail cannot have'
    when position('shopify_app_subscriptions' in pg_get_functiondef(
            'public.billing_usage_day_plan(uuid,text,timestamptz)'::regprocedure)) = 0
      then 'BROKEN — the usage ceiling has no Shopify cycle to measure against, so a monthly ceiling acts as a lifetime one'
    else 'ok'
  end as status;

-- One affiliate code, every store its program sells through (20261204010000).
-- A discount belongs to ONE Shopify store, so a program that ticks several
-- stores needs one discount a store. The risk this check exists for: the
-- per-store records missing while the edge function pauses by them, which
-- would leave a rep's code live at a retail store's checkout after a pause.
select 'Affiliate code stores' as check_name,
  case
    when to_regclass('public.affiliate_code_shops') is null
      then 'MISSING — run 20261204010000_affiliate_code_shops.sql'
    when not (select relrowsecurity from pg_class where oid = 'public.affiliate_code_shops'::regclass)
      then 'BROKEN — affiliate_code_shops has RLS off'
    when (select count(*) from pg_policy where polrelid = 'public.affiliate_code_shops'::regclass) < 2
      then 'BROKEN — affiliate_code_shops is missing its policies'
    when not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'affiliate_code_shops_once')
      then 'BROKEN — a code could hold two records for one store, and a pause would switch only one of them'
    when has_table_privilege('anon', 'public.affiliate_code_shops', 'select')
      then 'CRITICAL: anon can read affiliate_code_shops'
    when not exists (select 1 from pg_trigger where tgname = 'affiliate_code_shops_guard_trg'
                      and tgrelid = 'public.affiliate_code_shops'::regclass)
      then 'BROKEN — the guard that takes a row''s company from its code is missing'
    when not exists (select 1 from pg_constraint
                      where conrelid = 'public.affiliate_code_shops'::regclass
                        and contype = 'f' and array_length(conkey, 1) = 2)
      then 'CRITICAL: affiliate_code_shops has no same-company twin, so a row can name another company''s code — run 20261204050000_affiliate_code_shops_same_company.sql'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_codes'
                        and column_name = 'stores_checked_at')
      then 'BROKEN — the per-store sweep has no cursor, so a company with more live codes than one run reads never has its older ones looked at — run 20261204060000_affiliate_codes_stores_checked_at.sql'
    when to_regprocedure('public.silo_api_mark_code_created(uuid,text,text)') is null
      then 'MISSING — run 20261204010000_affiliate_code_shops.sql (per-store marking)'
    when to_regprocedure('public.silo_api_mark_code_created(uuid,text)') is not null
      then 'BROKEN — both forms of silo_api_mark_code_created exist, so every two-argument call is ambiguous'
    when position('affiliate_code_shops' in pg_get_functiondef(
            'public.silo_api_codes_to_create(integer)'::regprocedure)) = 0
      then 'BROKEN — codes_to_create does not tell an AI which stores a code is already in, so it would make a second discount'
    when not has_function_privilege('silo_integration', 'public.silo_api_mark_code_created(uuid,text,text)', 'execute')
      then 'BROKEN — a connection with codes:create cannot record a created code'
    when has_function_privilege('authenticated', 'public.silo_api_mark_code_created(uuid,text,text)', 'execute')
      then 'CRITICAL: a browser session can record a code as created'
    else 'ok'
  end as status;

-- 20261204090000: the 2026-12-04 affiliate money audit. Each predicate is one
-- of its fixes; without it the gap is open again.
select 'Affiliate audit fixes' as check_name,
  case
    when to_regprocedure('public.affiliate_programs_autopay_guard()') is null
      or (select count(*) from pg_attribute
           where attrelid = to_regclass('public.affiliates')
             and attname in ('not_earning_since', 'not_earning_ranges') and not attisdropped) <> 2
      or not exists (select 1 from pg_attribute
           where attrelid = to_regclass('public.affiliate_payouts')
             and attname = 'paid_notice_tried_at' and not attisdropped)
      then 'MISSING — run 20261204090000_affiliate_audit_fixes.sql'
    when position('approved_automatically' in coalesce((select pg_get_constraintdef(oid) from pg_constraint
           where conrelid = to_regclass('public.affiliate_payouts')
             and conname = 'affiliate_payouts_paid_has_evidence'), '')) = 0
      then 'BROKEN — a payout the Friday run approved cannot be recorded as paid, so a payment PayPal confirmed stays "approved"'
    when not exists (select 1 from pg_trigger
                      where tgname = 'affiliate_programs_autopay_guard_trg'
                        and tgrelid = to_regclass('public.affiliate_programs') and tgenabled <> 'D')
      then 'CRITICAL: any program manager can switch automatic payouts on or raise their ceiling'
    when position('can_approve_affiliate_commissions' in coalesce(pg_get_functiondef(
           to_regprocedure('public.affiliate_programs_autopay_guard()')), '')) = 0
      then 'CRITICAL: the auto-pay guard does not ask the money gate'
    when not exists (select 1 from pg_trigger
                      where tgname = 'affiliates_not_earning_trg'
                        and tgrelid = to_regclass('public.affiliates') and tgenabled <> 'D')
      then 'BROKEN — nothing records when a rep is paused, so orders placed during a pause are paid once they are resumed'
    when position('not_earning_ranges' in coalesce(pg_get_functiondef(
           to_regprocedure('public.affiliate_accrue_commissions(uuid, date, date, uuid)')), '')) = 0
      then 'BROKEN — accrual ignores the pause window, so orders placed during a pause are paid once the rep is resumed'
    when position('v_first.rate_value' in coalesce(pg_get_functiondef(
           to_regprocedure('public.affiliate_accrue_commissions(uuid, date, date, uuid)')), '')) = 0
      then 'BROKEN — accrual re-prices orders already credited whenever a rate is edited'
    when position('v_first.affiliate_id' in coalesce(pg_get_functiondef(
           to_regprocedure('public.affiliate_accrue_commissions(uuid, date, date, uuid)')), '')) = 0
      or position('v_rate.affiliate_id' in coalesce(pg_get_functiondef(
           to_regprocedure('public.affiliate_refresh_credited_orders(uuid)')), '')) = 0
      then 'BROKEN — a refund on an order whose attribution moved is charged to a rep who never earned on it'
    when has_function_privilege('authenticated', 'public.affiliate_refresh_credited_orders(uuid)', 'execute')
      or has_function_privilege('anon', 'public.affiliate_accrue_commissions(uuid, date, date, uuid)', 'execute')
      then 'CRITICAL: a commission function is callable by a role it was never meant for'
    else 'ok'
  end as status;

-- 20261204190000: the few affiliate notifications that matter -- four manager
-- bells and the rep's "your code is paused / back on / has ended" email.
select 'Affiliate key notifications' as check_name,
  case
    when to_regprocedure('public.affiliate_bell_users(uuid, uuid)') is null
      or to_regprocedure('public.affiliate_bell(uuid, uuid, text, text, text, uuid, text, text)') is null
      or to_regprocedure('public.affiliate_claim_status_notices(integer)') is null
      or not exists (select 1 from pg_attribute
           where attrelid = to_regclass('public.affiliates')
             and attname = 'status_notice_state' and not attisdropped)
      then 'MISSING — run 20261204190000_affiliate_key_notifications.sql'
    when (select count(*) from pg_trigger
           where tgenabled <> 'D' and not tgisinternal
             and (tgname, tgrelid) in (
               ('zz_bell_affiliate_joined', to_regclass('public.affiliates')),
               ('zz_bell_affiliate_own_order', to_regclass('public.affiliate_attributions')),
               ('zz_bell_affiliate_autopay', to_regclass('public.affiliate_autopay_runs')),
               ('zz_bell_affiliate_payout_send', to_regclass('public.affiliate_payout_sends')))) <> 4
      then 'BROKEN — a manager bell trigger is missing or disabled, so program managers are not told'
    when position('code_status' in coalesce((select pg_get_constraintdef(oid) from pg_constraint
           where conrelid = to_regclass('public.affiliate_notifications')
             and conname = 'affiliate_notifications_kind_check'), '')) = 0
      then 'BROKEN — the code_status email cannot be logged, so affiliate-invite records nothing for it'
    when exists (select 1 from unnest(array[
             'public.affiliate_bell_users(uuid, uuid)',
             'public.affiliate_bell(uuid, uuid, text, text, text, uuid, text, text)',
             'public.affiliate_claim_status_notices(integer)',
             'public.tg_bell_affiliate_joined()', 'public.tg_bell_affiliate_own_order()',
             'public.tg_bell_affiliate_autopay()', 'public.tg_bell_affiliate_payout_send()']) f
           where has_function_privilege('anon', f, 'execute')
              or has_function_privilege('authenticated', f, 'execute'))
      then 'CRITICAL: a browser can call an affiliate bell function, or claim the rep status emails so they are never sent'
    when position('program_id is null or' in coalesce(pg_get_functiondef(
           to_regprocedure('public.affiliate_bell_users(uuid, uuid)')), '')) = 0
      then 'CRITICAL: a manager given one program is told about every program'
    else 'ok' end as status;

-- Pay on links (20261204040000). An affiliate is credited for an order their
-- LINK drove with no code on it, when the program turns it on. The risks this
-- check exists for: the setting missing while the resolver reads it (every
-- program would resolve as off, silently), the link pass able to overwrite a
-- coded order (two reps paid for one order, or a refusal turned into a
-- payment), and the two new bases missing from the CHECK (the whole pass
-- fails at the insert, and the nightly commissions run goes red).
select 'Affiliate link credit' as check_name,
  case
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_programs'
                        and column_name = 'credit_link_visits')
      then 'MISSING — run 20261204040000_affiliate_link_credit.sql'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_attributions'
                        and column_name = 'credit_source')
      then 'MISSING — run 20261204040000_affiliate_link_credit.sql (credit_source)'
    when (select count(*) from pg_constraint
           where conrelid = 'public.affiliate_attributions'::regclass
             and conname = 'affiliate_attributions_basis_check'
             and position('affiliate_link_visit' in pg_get_constraintdef(oid)) > 0) = 0
      then 'BROKEN — affiliate_link_visit is not an allowed basis, so every link credit fails at the insert'
    when (select count(*) from pg_constraint
           where conrelid = 'public.affiliate_attributions'::regclass
             and conname = 'affiliate_attributions_codes_on_order_check'
             and position('>= 0' in pg_get_constraintdef(oid)) > 0) = 0
      then 'BROKEN — an order with no discount code cannot be recorded, which is exactly what a link credit is'
    when position('credit_source' in pg_get_functiondef(
            'public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure)) = 0
      then 'BROKEN — the resolver does not know about link credit; a merge has reverted it'
    when position('credit_link_visits' in pg_get_functiondef(
            'public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure)) = 0
      then 'BROKEN — the resolver no longer reads the program''s setting, so link credit is not configurable'
    when position('affiliate_attributions.credit_source = ''link_visit''' in pg_get_functiondef(
            'public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure)) = 0
      then 'CRITICAL: the link pass may write over a coded order''s row — one order could pay twice, or a refusal become a payment'
    when position('v.src = ''affiliate'' and v.med = ''affiliate''' in pg_get_functiondef(
            'public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure)) = 0
      then 'CRITICAL: the link pass matches a campaign name alone — a paid campaign named after a rep''s code would pay that rep'
    when position('affiliate_own_order' in pg_get_functiondef(
            'public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure)) = 0
      then 'CRITICAL: the link pass no longer holds a rep''s own purchase, so a rep can open their own link and pay themselves'
    when to_regclass('public.shopify_attribution_orders_affiliate_touch_idx') is null
      then 'MISSING — run 20261204170000_affiliate_link_credit_speed.sql; without the index the link pass reads every order in the window and the nightly resolve times out'
    when (select indpred from pg_index where indexrelid = 'public.shopify_attribution_orders_affiliate_touch_idx'::regclass) is null
      then 'BROKEN — the affiliate-touch index is no longer partial, so it no longer selects the journeys that can earn'
    when position('link_error' in pg_get_functiondef(
            'public.affiliate_resolve_attributions(uuid,date,date)'::regprocedure)) = 0
      then 'BROKEN — the link pass no longer fails soft; a break in it would cost every program its code commissions for the night'
    when exists (select 1 from public.affiliate_attributions
                  where basis = 'affiliate_own_order' and commissionable_cents is not null)
      then 'BROKEN — a rep''s own order carries a payable amount'
    when exists (select 1 from public.affiliate_attributions
                  where credit_source = 'link_visit' and affiliate_code_id is not null)
      then 'BROKEN — a link-credited row claims a discount code; its evidence is a visit, not a code'
    when exists (select 1 from public.affiliate_attributions
                  where basis = 'affiliate_link_visit' and (affiliate_id is null or link_visit_id is null))
      then 'BROKEN — a link credit with no rep or no visit to prove it'
    else 'ok'
  end as status;

-- =============================================================================
-- Daily sales/orders/product rollups (20261204214500) and the SILO reports that
-- read them (20261204215000).
--
-- Three failures are each worse than the slow reports this replaced, so each is
-- named: a rollup nothing refreshes (a frozen number), a rollup a browser could
-- write (any number, under a verified report's name), and a report quietly
-- pointed back at the base tables (the timeout, back again).
--
-- Every object is reached through to_regclass / to_regprocedure rather than a
-- ::regclass cast. A cast of a literal is resolved while this statement is
-- planned, so on a database where the migration has NOT been applied the whole
-- check would fail with "relation does not exist" instead of reporting MISSING
-- -- which is the one case it exists to report.
-- =============================================================================
select 'silo daily rollups' as check_name,
  case
    when to_regclass('public.silo_sales_day') is null
      or to_regclass('public.silo_orders_day') is null
      or to_regclass('public.silo_product_day') is null
      then 'MISSING — run 20261204214500_silo_daily_sales_rollups.sql'
    when to_regclass('public.silo_sales_day_v') is null
      or to_regclass('public.silo_orders_day_v') is null
      or to_regclass('public.silo_product_day_v') is null
      then 'MISSING — the reader views are gone; every report that reads them is broken'
    when (select count(*) from pg_class c
           where c.oid in (to_regclass('public.silo_sales_day'),
                           to_regclass('public.silo_orders_day'),
                           to_regclass('public.silo_product_day'))
             and c.relrowsecurity) <> 3
      then 'CRITICAL: a rollup has RLS switched off — one workspace would read another''s sales'
    when (select count(*) from pg_policy
           where polrelid in (to_regclass('public.silo_sales_day'),
                              to_regclass('public.silo_orders_day'),
                              to_regclass('public.silo_product_day'))
             and polcmd = 'r') <> 3
      then 'BROKEN — a rollup has no select policy, so every report reading it returns nothing'
    when (select count(*) from pg_policy
           where polrelid in (to_regclass('public.silo_sales_day'),
                              to_regclass('public.silo_orders_day'),
                              to_regclass('public.silo_product_day'))
             and polcmd <> 'r') > 0
      then 'CRITICAL: a rollup has a write policy — a browser could publish any number under a SILO report'
    when has_table_privilege('authenticated', 'public.silo_sales_day', 'INSERT')
      or has_table_privilege('authenticated', 'public.silo_orders_day', 'INSERT')
      or has_table_privilege('authenticated', 'public.silo_product_day', 'INSERT')
      then 'BROKEN — authenticated holds INSERT on a rollup; revoke it'
    when to_regprocedure('public.refresh_silo_daily_rollups()') is null
      then 'MISSING — the rebuild function is gone, so the rollups can never be refreshed again'
    when has_function_privilege('authenticated', 'public.refresh_silo_daily_rollups()', 'EXECUTE')
      then 'BROKEN — authenticated can run the rebuild; revoke it (it rewrites every company''s rows)'
    when to_regprocedure('public.refresh_silo_product_day()') is null
      then 'MISSING — the product copy''s rebuild function is gone, so Top Products can never be refreshed again'
    when has_function_privilege('authenticated', 'public.refresh_silo_product_day()', 'EXECUTE')
      then 'BROKEN — authenticated can run the product rebuild; revoke it (it rewrites every company''s rows)'
    when to_regprocedure('public.refresh_wow_sales_daily_mv()') is null
      then 'MISSING — run 20260901140000; the sales and orders rollups chain their rebuild inside it'
    when coalesce(position('refresh_silo_daily_rollups' in
            pg_get_functiondef(to_regprocedure('public.refresh_wow_sales_daily_mv()'))), 0) = 0
      then 'BROKEN — refresh_wow_sales_daily_mv() no longer rebuilds the daily rollups, so every SILO sales report is frozen at its last rebuild'
    when to_regprocedure('public.refresh_sales_by_product_title_mv()') is null
      then 'MISSING — run 20260907120000; silo_product_day chains its rebuild inside it'
    when coalesce(position('refresh_silo_product_day' in
            pg_get_functiondef(to_regprocedure('public.refresh_sales_by_product_title_mv()'))), 0) = 0
      then 'BROKEN — refresh_sales_by_product_title_mv() no longer rebuilds silo_product_day, so Top Products is frozen at its last rebuild (and chaining it anywhere earlier in the sync leaves it one sync behind)'
    when (select count(*) from public.silo_chat_saved_reports
           where source = 'system' and company_entity_id is null
             and id in ('5110de50-0000-4000-a000-000000000001',
                        'c3000000-0000-4000-a000-000000000001',
                        '5110de50-0000-4000-a000-000000000003',
                        'c3000000-0000-4000-a000-000000000006',
                        'c3000000-0000-4000-a000-000000000005',
                        'c3000000-0000-4000-a000-000000000003',
                        '5110de50-0000-4000-a000-000000000002')
             and (array_to_string(queries_run, ' ') like '%silo_sales_day_v%'
               or array_to_string(queries_run, ' ') like '%silo_orders_day_v%'
               or array_to_string(queries_run, ' ') like '%silo_product_day_v%')) <> 7
      then 'BROKEN — a long-range SILO report has been pointed back at the base tables; it will time out at 8s again (20261204215000)'
    when exists (select 1 from public.silo_chat_saved_reports r
                  where r.source = 'system' and r.company_entity_id is null
                    and r.id in ('5110de50-0000-4000-a000-000000000001',
                                 'c3000000-0000-4000-a000-000000000001',
                                 '5110de50-0000-4000-a000-000000000003',
                                 'c3000000-0000-4000-a000-000000000006',
                                 'c3000000-0000-4000-a000-000000000005',
                                 'c3000000-0000-4000-a000-000000000003',
                                 '5110de50-0000-4000-a000-000000000002')
                    and not exists (select 1 from public.silo_report_tieouts t
                                     where t.report_id = r.id and t.kind = 'reconciliation'))
      then 'BROKEN — a rewritten report has no reconciliation; nothing would notice if a rollup drifted'
    else 'ok'
  end as status;

-- Removing a launch (20261204230000). Archiving is a timestamp on
-- launch_calendar, and the ONLY delete path is delete_launch_if_empty(), which
-- is SECURITY DEFINER and counts every child table before it deletes. Six of
-- those children CASCADE, so a delete that skipped the count would take a
-- launch's whole working record -- other people's comments included -- with
-- no undo. The Org Calendar has to exclude an archived launch on all three of
-- its launch branches, or a launch a member removed is still on their calendar.
select 'Launch archiving' as check_name,
 case
 when to_regclass('public.launch_calendar') is null
   then 'MISSING: launch_calendar'
 when not exists(select 1 from information_schema.columns
   where table_schema='public' and table_name='launch_calendar' and column_name='archived_at')
   then 'MISSING: launch archiving migration 20261204230000'
 when not exists(select 1 from pg_indexes
   where schemaname='public' and indexname='launch_calendar_live_idx'
     and indexdef like '%archived_at IS NULL%')
   then 'MISSING: launch_calendar_live_idx; every calendar read scans archived launches'
 when to_regprocedure('public.delete_launch_if_empty(uuid)') is null
   then 'MISSING: delete_launch_if_empty'
 when has_function_privilege('anon',
     to_regprocedure('public.delete_launch_if_empty(uuid)'), 'EXECUTE')
   then 'CRITICAL: deleting a launch is callable with the anon key'
 when not exists(select 1 from pg_trigger
   where tgrelid='public.launch_calendar'::regclass and tgname='stamp_launch_archived_by')
   then 'MISSING: stamp_launch_archived_by; archived_by would be whatever the browser sent'
 when (select count(*) from regexp_matches(
         pg_get_viewdef('public.calendar_events_v'::regclass, true),
         'lc\.archived_at IS NULL', 'g')) <> 3
   then 'CRITICAL: calendar_events_v does not exclude archived launches on all three of its launch branches'
 else 'ok' end as status;

-- Supabase Cron is SILO's clock since 20261205021000, because GitHub's
-- scheduler was firing a 15-minute slot 2% of the time and the daily jobs a
-- median eight hours late. The clock now lives in the database, which brings
-- one failure GitHub never had: a job lost in a restore, or switched off by
-- hand, is SILENT -- no red workflow, no missing log, nothing. This row is
-- that failure's only alarm, so it compares the manifest with cron.job in
-- both directions and checks that the one seam which speaks HTTP still goes
-- through the http extension rather than a stub.
--
-- Every predicate that reads the new tables goes through query_to_xml: a
-- direct reference would fail to PARSE on a database where the migration has
-- not been applied, turning a plain MISSING into an error nobody can read.
select 'Database-scheduled jobs' as check_name,
 case
 when to_regclass('public.silo_cron_jobs') is null
   then 'MISSING: silo_cron_jobs; migration 20261205020000 is not applied'
 when to_regprocedure('public.silo_cron_watchdog()') is null
   then 'MISSING: silo_cron_watchdog; nothing would report a job that stopped'
 when to_regclass('cron.job') is null
   then 'CRITICAL: pg_cron is not installed, so no scheduled job runs at all'
 when has_function_privilege('anon',
     to_regprocedure('public.silo_cron_call(text, jsonb)'), 'EXECUTE')
   or has_function_privilege('authenticated',
     to_regprocedure('public.silo_cron_call(text, jsonb)'), 'EXECUTE')
   then 'CRITICAL: the scheduler can be driven from a browser session'
 when pg_get_functiondef(to_regprocedure('public.silo_cron_http(text, jsonb, jsonb)'))
      not like '%extensions.http(%'
   then 'CRITICAL: silo_cron_http no longer calls the http extension'
 -- The watchdog is in silo_cron_jobs like every other job, and its cron entry
 -- calls it directly rather than through silo_cron_call_once -- so unless it
 -- records its own run it finds ITSELF silent and bells every platform admin
 -- about the one job that is demonstrably working (20261205030000).
 when pg_get_functiondef(to_regprocedure('public.silo_cron_watchdog()')) not like '%silo_cron_run_start(''silo_cron_watchdog'')%'
   then 'BROKEN: silo_cron_watchdog does not record its own run; it will report itself as the silent job'
 -- ...and it skips itself in the lateness loop, which is the actual fix. If
 -- that line goes, the cry-wolf bug is back on the next run.
 when pg_get_functiondef(to_regprocedure('public.silo_cron_watchdog()')) not like '%job_key <> ''silo_cron_watchdog''%'
   then 'BROKEN: silo_cron_watchdog judges itself; it will bell every platform admin about its own silence'
 -- ...and its prune keeps whatever the WIDEST active overdue window needs
 -- (20261205140000). A flat retention shorter than a window deletes the very
 -- row that window has to read: the monthly forecast run would be reported as
 -- stopped on the one day a month it is right, and only then, which is the
 -- hardest kind of false alarm to catch.
 when pg_get_functiondef(to_regprocedure('public.silo_cron_watchdog()')) not like '%max(j.overdue_minutes)%'
   then 'BROKEN: silo_cron_watchdog prunes its log on a fixed window; a job whose overdue window is longer will be reported as stopped'
 else coalesce((xpath('/row/s/text()', query_to_xml($dyn$
   select coalesce(
     (select 'CRITICAL: a job in the manifest has no cron entry: ' || string_agg(j.job_key, ', ')
        from public.silo_cron_jobs j
       where j.is_active
         and not exists (select 1 from cron.job c where c.jobname = j.job_key)),
     (select 'CRITICAL: a job runs on a different schedule than the manifest says: ' || string_agg(j.job_key, ', ')
        from public.silo_cron_jobs j join cron.job c on c.jobname = j.job_key
       where j.is_active and c.schedule <> j.schedule),
     (select 'CRITICAL: a cron job exists that no migration defines: ' || string_agg(c.jobname, ', ')
        from cron.job c
       where c.jobname like 'silo\_%'
         and not exists (select 1 from public.silo_cron_jobs j where j.job_key = c.jobname)),
     (select 'CRITICAL: a job the manifest expects is switched off in cron: ' || string_agg(j.job_key, ', ')
        from public.silo_cron_jobs j join cron.job c on c.jobname = j.job_key
       where j.is_active and not c.active),
     -- The watchdog cannot witness its own silence, so THIS is what does: the
     -- drift check runs this file against production daily (and on every push
     -- under supabase/), so a watchdog that stopped turns a check red instead
     -- of going quiet. Only once it has run at least once -- a database where
     -- the scheduler has never ticked is not a fault.
     (select 'BROKEN: silo_cron_watchdog last ran ' ||
             round(extract(epoch from (now() - max(r.finished_at))) / 60)::text ||
             ' minutes ago; nothing is watching the other jobs'
        from public.silo_cron_runs r
       where r.job_key = 'silo_cron_watchdog'
         and r.outcome in ('ok', 'skipped')
      having max(r.finished_at) < now() - make_interval(mins => coalesce(
               (select j.overdue_minutes from public.silo_cron_jobs j
                 where j.job_key = 'silo_cron_watchdog'), 180))),
     'ok') as s
 $dyn$, false, true, '')))[1]::text, 'ok')
 end as status;

-- Ask SILO can do things (20261205031000). A person approves an action in the
-- chat and SILO performs it through a system the workspace connected itself.
-- The risks this check exists for: the connection's token readable by the
-- browser (it is the customer's own credential for their mailbox), a write
-- tool callable without being on the write allowlist, an action marked done
-- without a confirmation from the connected system, and two attempts of the

select 'Ask SILO actions' as check_name,
  case
    when to_regclass('public.silo_mcp_connections') is null
      then 'MISSING — run 20261205031000_ask_silo_actions_and_mcp_connections.sql'
    when to_regclass('public.silo_action_requests') is null
      then 'MISSING — run 20261205031000 (silo_action_requests)'
    when to_regclass('public.silo_action_runs') is null
      then 'MISSING — run 20261205031000 (silo_action_runs)'
    when to_regclass('public.silo_mcp_results') is null
      then 'MISSING — run 20261205031000 (silo_mcp_results)'
    when has_table_privilege('authenticated', 'public.silo_mcp_connections', 'select')
      then 'CRITICAL: the browser can read silo_mcp_connections, whose auth_token is the customer''s own credential — read it through silo_mcp_connections_v'
    when has_table_privilege('anon', 'public.silo_mcp_connections', 'select')
      then 'CRITICAL: anon can read silo_mcp_connections and its stored tokens'
    when to_regclass('public.silo_mcp_connections_v') is null
      then 'MISSING — run 20261205031000 (silo_mcp_connections_v)'
    when (select count(*) from pg_class c
           where c.oid = 'public.silo_mcp_connections_v'::regclass
             and 'security_invoker=true' = any(c.reloptions)) = 0
      then 'BROKEN — silo_mcp_connections_v is not security_invoker, so one workspace could read another''s connections'
    when position('auth_token' in pg_get_viewdef('public.silo_mcp_connections_v'::regclass)) > 0
      then 'CRITICAL: silo_mcp_connections_v reads auth_token'
    when has_column_privilege('authenticated', 'public.silo_mcp_connections', 'auth_token', 'select')
      then 'CRITICAL: a signed-in user can read the stored credential column'
    when has_column_privilege('authenticated', 'public.silo_mcp_connections', 'refresh_token', 'select')
      then 'CRITICAL: a signed-in user can read the refresh token, which mints new access tokens'
    when has_column_privilege('authenticated', 'public.silo_mcp_connections', 'oauth_client_secret', 'select')
      then 'CRITICAL: a signed-in user can read the OAuth client secret'
    when position('refresh_token' in pg_get_viewdef('public.silo_mcp_connections_v'::regclass)) > 0
      then 'CRITICAL: silo_mcp_connections_v reads refresh_token'
    when not has_column_privilege('authenticated', 'public.silo_mcp_connections', 'label', 'select')
      then 'BROKEN — the view is security_invoker and the browser has no column grant, so every read of silo_mcp_connections_v is permission denied'
    when not has_table_privilege('authenticated', 'public.silo_mcp_connections_v', 'select')
      then 'BROKEN — the Integrations page cannot read the connections view'
    when (select count(*) from pg_constraint
           where conrelid = 'public.silo_mcp_connections'::regclass
             and position('write_allowlist <@ tool_allowlist' in pg_get_constraintdef(oid)) > 0) = 0
      then 'BROKEN — a tool could be marked as changing something without being allowed at all, so the write check has nothing to stand on'
    when (select count(*) from pg_constraint
           where conrelid = 'public.silo_mcp_connections'::regclass
             and position('https://' in pg_get_constraintdef(oid)) > 0) = 0
      then 'BROKEN — a connection may point at a plain http server, which would send the workspace''s token in clear'
    when has_function_privilege('authenticated',
            'public.silo_action_po_email_claim(uuid,uuid,uuid,text)', 'execute')
      then 'CRITICAL: the browser can claim a purchase-order email directly, bypassing the approval the runner checks'
    when has_function_privilege('authenticated',
            'public.silo_action_po_email_mark_sent(uuid,uuid,uuid,text,text)', 'execute')
      then 'CRITICAL: the browser can mark a purchase-order email sent without anything having been sent'
    when has_function_privilege('authenticated',
            'public.silo_action_run_settle(uuid,text,text,text,jsonb,timestamptz)', 'execute')
      then 'CRITICAL: the browser can settle an attempt as ok, which is what marks an outside send done'
    when to_regprocedure('public.silo_actions_enabled(uuid)') is null
      then 'CRITICAL: the pilot gate is gone, so acting outside SILO is no longer switched off by default'
    when (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public'
             and p.proname in ('silo_mcp_connection_save', 'silo_mcp_connection_remove',
                               'silo_action_approve', 'silo_action_po_email_claim')
             and position('silo_actions_enabled' in pg_get_functiondef(p.oid)) > 0) < 4
      then 'CRITICAL: a setup, approval or execution path no longer asks whether this workspace is switched on'
    when (select count(*) from pg_policy
           where polrelid = 'public.silo_action_requests'::regclass
             and polname = 'silo_action_requests_insert'
             and position('silo_actions_enabled' in coalesce(pg_get_expr(polwithcheck, polrelid), '')) > 0) = 0
      then 'CRITICAL: a card can be proposed in a workspace that is not in the pilot'
    when not has_function_privilege('authenticated', 'public.silo_action_approve(uuid,jsonb)', 'execute')
      then 'BROKEN — nobody can approve an action; every card in the chat would refuse'
    -- 20261205060000: the address a connected mail server sends from, asked
    -- once in the chat and kept, so a send can be built with no model. The
    -- column is on a table no browser role may read, so it needs its own
    -- grant or the view it is read through is permission denied. That view is
    -- its own (silo_mcp_connection_senders_v), not a column on
    -- silo_mcp_connections_v, because two migrations appending to one view
    -- collide on merge order -- `create or replace view` can only append.
    when to_regprocedure('public.silo_mcp_connection_set_sender(uuid,text)') is null
      then 'MISSING — run 20261205060000 (silo_mcp_connection_set_sender)'
    when not has_function_privilege('authenticated',
            'public.silo_mcp_connection_set_sender(uuid,text)', 'execute')
      then 'BROKEN — nobody can record which address a connection sends from, so every first send asks again'
    when has_function_privilege('anon', 'public.silo_mcp_connection_set_sender(uuid,text)', 'execute')
      then 'CRITICAL: anon can change which address a workspace sends from'
    when position('silo_actions_enabled' in pg_get_functiondef(
            'public.silo_mcp_connection_set_sender(uuid,text)'::regprocedure)) = 0
      then 'CRITICAL: the sending address can be set in a workspace that is not in the pilot'
    when to_regclass('public.silo_mcp_connection_senders_v') is null
      then 'MISSING — run 20261205060000 (silo_mcp_connection_senders_v)'
    when not has_column_privilege('authenticated', 'public.silo_mcp_connections', 'sender_address', 'select')
      then 'BROKEN — the browser cannot read sender_address, so silo_mcp_connection_senders_v is permission denied'
    -- to_regclass(), not 'public.x'::regclass, for a relation this file may run
    -- BEFORE the migration creates. A regclass literal is resolved when the
    -- statement is PLANNED, so a branch that never runs still aborts the whole
    -- query -- measured against production 2026-12-05, where the cast form
    -- errored with 42P01 instead of reporting MISSING above.
    when (select count(*) from pg_class c
           where c.oid = to_regclass('public.silo_mcp_connection_senders_v')
             and 'security_invoker=true' = any(c.reloptions)) = 0
      then 'BROKEN — silo_mcp_connection_senders_v is not security_invoker, so one workspace could read another''s sending addresses'
    when position('active_company_id' in
            coalesce(pg_get_viewdef(to_regclass('public.silo_mcp_connection_senders_v')), '')) = 0
      then 'BROKEN — silo_mcp_connection_senders_v does not filter by workspace'
    when position('auth_token' in
            coalesce(pg_get_viewdef(to_regclass('public.silo_mcp_connection_senders_v')), '')) > 0
      then 'CRITICAL: silo_mcp_connection_senders_v reads auth_token'
    when not has_table_privilege('authenticated', 'public.silo_mcp_connection_senders_v', 'select')
      then 'BROKEN — a send cannot read the address it would come from, so it asks for it every time'
    when to_regclass('public.silo_action_requests_one_open_per_target') is null
      then 'BROKEN — the one-open-action-per-target index is gone, so suggestions can pile up on one record'
    when to_regclass('public.silo_action_runs_key_unique') is null
      then 'CRITICAL: two attempts of one approved action can carry the same idempotency key, so an email could go out twice'
    when position('finished_at' in pg_get_functiondef(
            'public.silo_action_run_settle(uuid,text,text,text,jsonb,timestamptz)'::regprocedure)) = 0
      then 'BROKEN — settling an attempt does not record when it finished'
    when exists (select 1 from public.silo_action_requests
                  where status = 'done' and approved_by is null)
      then 'BROKEN — an action was performed that nobody approved'
    when exists (select 1 from public.silo_action_runs
                  where outcome = 'ok' and evidence is null)
      then 'BROKEN — an attempt settled ok with nothing from the connected system to show it acted'
    else 'ok'
  end as status;

-- The click-to-connect directory and the sign-in it starts (20261205073000).
-- The two things that must hold: a person cannot read somebody's in-flight
-- PKCE verifier, and a vendor SILO syncs natively is not offered as a tile --
-- a tile beside the native integration would be a second answer to a question
-- SILO's own reconciled data already answers.
select 'MCP directory' as check_name,
  case
    when to_regclass('public.silo_mcp_catalog') is null
      then 'MISSING — run 20261205073000_mcp_directory_click_to_connect.sql'
    when to_regclass('public.silo_mcp_oauth_states') is null
      then 'MISSING — run 20261205073000 (silo_mcp_oauth_states)'
    when has_table_privilege('authenticated', 'public.silo_mcp_oauth_states', 'select')
      then 'CRITICAL: a signed-in user can read an in-flight sign-in, including its PKCE verifier'
    when has_table_privilege('anon', 'public.silo_mcp_oauth_states', 'select')
      then 'CRITICAL: anon can read in-flight sign-ins'
    when to_regclass('public.silo_mcp_catalog_v') is null
      then 'MISSING — run 20261205073000 (silo_mcp_catalog_v)'
    -- pg_get_viewdef prints keywords in upper case, so the stored text reads
    -- `native_provider IS NULL` however the migration spelled it. Matched
    -- case-insensitively, or this reads a guard that is there as missing.
    when position('native_provider is null' in lower(pg_get_viewdef(to_regclass('public.silo_mcp_catalog_v')))) = 0
      then 'BROKEN — the directory no longer withholds a vendor SILO already syncs, so a connected server could become a second source for data a native integration owns'
    when not has_table_privilege('authenticated', 'public.silo_mcp_catalog_v', 'select')
      then 'BROKEN — the Ask SILO tools overlay cannot read the directory'
    when (select count(*) from pg_policy
           where polrelid = 'public.silo_mcp_catalog'::regclass
             and polname = 'silo_mcp_catalog_write'
             and position('is_platform_admin' in coalesce(pg_get_expr(polwithcheck, polrelid), '')) > 0) = 0
      then 'CRITICAL: a workspace admin can edit SILO''s own directory of servers'
    when (select count(*) from pg_constraint
           where conrelid = 'public.silo_mcp_connections'::regclass
             and conname = 'silo_mcp_connections_actions_only_no_reads') = 0
      then 'BROKEN — an actions-only connection may allowlist a read tool, so a vendor SILO syncs natively could be read from twice'
    when (select count(*) from information_schema.columns
           where table_schema = 'public' and table_name = 'silo_mcp_connections'
             and column_name in ('refresh_token', 'token_expires_at', 'oauth_token_endpoint', 'needs_reauth', 'is_actions_only')) < 5
      then 'MISSING — run 20261205073000 (the columns a sign-in and a refresh need)'
    when (select count(*) from public.silo_mcp_catalog where active and native_provider is null) = 0
      then 'BROKEN — the directory is empty, so "Connect a server" offers nothing'
    -- A SHARED connection is the credential the whole workspace acts through.
    -- The callback has no session to ask is_admin_user() with, so it asks this
    -- instead, naming the person and the workspace. Found in review of #1540:
    -- without it, any member could sign in again to a shared connection and
    -- replace everyone's credential with their own.
    -- to_regprocedure, NOT to_regproc: to_regproc takes a bare NAME, so with
    -- an argument list it answers NULL whatever the database holds, and this
    -- check reported the function missing from the day it was written (found
    -- by the 2026-12-07 drift run, with the function present in production).
    when to_regprocedure('public.silo_mcp_user_may_share(uuid, uuid)') is null
      then 'MISSING — run 20261205073000 (silo_mcp_user_may_share)'
    when not (select p.prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public' and p.proname = 'silo_mcp_user_may_share' limit 1)
      then 'BROKEN — silo_mcp_user_may_share must be SECURITY DEFINER; as INVOKER the service role''s read of another person''s membership is not the question being asked'
    when has_function_privilege('authenticated', 'public.silo_mcp_user_may_share(uuid, uuid)', 'execute')
      then 'CRITICAL: a signed-in user can ask whether anybody is an admin of any workspace'
    when has_function_privilege('anon', 'public.silo_mcp_user_may_share(uuid, uuid)', 'execute')
      then 'CRITICAL: anon can ask whether anybody is an admin of any workspace'
    -- The page a sign-in returns to is a KEY the callback maps, never a path
    -- from the request.
    when (select count(*) from pg_constraint
           where conrelid = 'public.silo_mcp_oauth_states'::regclass
             and conname = 'silo_mcp_oauth_states_return_page') = 0
      then 'BROKEN — a sign-in could name any page to return to'
    -- A vendor LISTED with no hosted server yet carries no server address, and
    -- a connectable one must carry one. The sign-in reads the address from the
    -- catalog, so without this CHECK a listed-only row could hold a URL SILO
    -- would go and talk to. 20261205090000.
    when (select count(*) from pg_constraint
           where conrelid = 'public.silo_mcp_catalog'::regclass
             and conname = 'silo_mcp_catalog_url_present') = 0
      then 'MISSING — run 20261205090000_mcp_directory_dtc_curation.sql (silo_mcp_catalog_url_present)'
    when (select count(*) from public.silo_mcp_catalog
           where sign_in_route = 'not_available' and server_url is not null) > 0
      then 'BROKEN — a vendor listed without a sign-in is carrying a server address'
    when position('not_available' in (select pg_get_constraintdef(oid) from pg_constraint
           where conrelid = 'public.silo_mcp_catalog'::regclass
             and conname = 'silo_mcp_catalog_route_check')) = 0
      then 'MISSING — run 20261205090000 (the not_available sign-in route)'
    -- A dynamically registered client is bound to the redirect it was
    -- registered with, so a sign-in may reuse one only while that matches the
    -- redirect SILO asks for. 20261205100000.
    when (select count(*) from information_schema.columns
           where table_schema = 'public' and table_name = 'silo_mcp_connections'
             and column_name = 'oauth_redirect_uri') = 0
      then 'MISSING — run 20261205100000_mcp_connection_redirect_uri.sql'
    when has_column_privilege('authenticated', 'public.silo_mcp_connections', 'oauth_redirect_uri', 'select')
      then 'BROKEN — oauth_redirect_uri is inside the browser''s column grant; it is an implementation detail of the registration and the page has no use for it'
    else 'ok'
  end as status;

-- A directory row for a vendor that will not let SILO sign in. Ten were
-- re-probed on 2026-12-05 AT THE AUTHORIZATION ENDPOINT -- for whichever
-- client SILO would really use, a dynamically registered one included, which
-- is what the sweep before it got wrong by stopping at a 201 from the
-- registration endpoint -- and each refused. Blake: "Remove incompatibility
-- ones", so they are out of the directory (`active = false`) rather than
-- listed. This is DATA, so it is checked here: a later seed or a restored
-- backup could put one back in front of somebody, and they would reach a
-- refusal nothing in SILO can see. 20261205110000 and 20261205120000.
select
  'mcp directory: vendors measured as refusing SILO' as check_name,
  case
    when to_regclass('public.silo_mcp_catalog') is null then 'skip — silo_mcp_catalog not present'
    when (select count(*) from public.silo_mcp_catalog
           where slug in ('shipstation','shippo','intercom','square','richpanel',
                          'omnisend','brevo','figma','canva','aftership',
                          'dropbox','expensify')
             and (active or sign_in_route <> 'not_available')) > 0
      then 'BROKEN — these refuse SILO''s sign-in and must be out of the directory: '
           || (select string_agg(slug, ', ' order by slug) from public.silo_mcp_catalog
                where slug in ('shipstation','shippo','intercom','square','richpanel',
                               'omnisend','brevo','figma','canva','aftership',
                               'dropbox','expensify')
                  and (active or sign_in_route <> 'not_available'))
           || ' — run 20261205110000_mcp_directory_sign_in_measured.sql, 20261205120000_mcp_directory_incompatible_removed.sql and 20261206010000_mcp_directory_dropbox_expensify_removed.sql'
    else 'ok'
  end as status;

-- The directory draws each vendor's own logo from a file SILO serves itself
-- (20261205235000). Two things must hold: the view has to carry the column,
-- or the page reads nothing and every tile silently falls back to letters;
-- and a stored value must be a BARE FILENAME, because the page prepends the
-- directory it serves them from and anything else would aim the tile
-- somewhere SILO does not control.
select
  'mcp directory: vendor logo files' as check_name,
  case
    when to_regclass('public.silo_mcp_catalog') is null then 'skip — silo_mcp_catalog not present'
    when not exists (
           select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'silo_mcp_catalog'
              and column_name = 'icon_file')
      then 'MISSING — run 20261205235000_mcp_directory_logo_files.sql (silo_mcp_catalog.icon_file)'
    when (select count(*) from pg_constraint
           where conrelid = to_regclass('public.silo_mcp_catalog')
             and conname = 'silo_mcp_catalog_icon_file_name') = 0
      then 'MISSING — run 20261205235000_mcp_directory_logo_files.sql (silo_mcp_catalog_icon_file_name)'
    when not exists (
           select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'silo_mcp_catalog_v'
              and column_name = 'icon_file')
      then 'MISSING — run 20261205235000_mcp_directory_logo_files.sql (silo_mcp_catalog_v.icon_file)'
    -- READ THROUGH to_jsonb, NOT as a column. A column name is resolved when
    -- the statement is PLANNED, so `where icon_file ...` in a branch that
    -- never runs still aborts the whole statement on a database where the
    -- migration has not applied yet -- and this file's one production run is
    -- the drift check, whose push-triggered run races the apply and meets
    -- exactly that state. An aborted statement reports nothing, so the branch
    -- above could never deliver its MISSING and every other check in the same
    -- statement would be lost with it. Same trap as a '...'::regclass literal,
    -- from the other side.
    when (select count(*) from public.silo_mcp_catalog c
           where to_jsonb(c) ->> 'icon_file' is not null
             and to_jsonb(c) ->> 'icon_file' !~ '^[a-z0-9][a-z0-9-]{0,48}\.(svg|png)$') > 0
      then 'BROKEN — an icon_file is not a bare filename: '
           || (select string_agg(c.slug, ', ' order by c.slug) from public.silo_mcp_catalog c
                where to_jsonb(c) ->> 'icon_file' is not null
                  and to_jsonb(c) ->> 'icon_file' !~ '^[a-z0-9][a-z0-9-]{0,48}\.(svg|png)$')
    -- How MANY vendors carry a logo is curation, not schema: a vendor added
    -- later with none renders as letters by design, and a daily check has no
    -- business going red over it. Coverage is asserted in the migration's own
    -- test instead.
    else 'ok'
  end as status;

-- The twelve apps measured as working on 2026-12-06 (20261206071500), Stripe
-- among them. Each was checked by FOLLOWING its authorize URL to the vendor's
-- own login; a row that is missing, listed-only or addressless here means the
-- migration did not apply, not that the vendor changed its mind -- a vendor
-- changing its mind is a migration of its own, the way Stripe's was.
-- icon_file is read through to_jsonb for the plan-time reason above.
select
  'mcp directory: the 2026-12-06 apps' as check_name,
  case
    when to_regclass('public.silo_mcp_catalog') is null then 'skip — silo_mcp_catalog not present'
    when (select count(*) from public.silo_mcp_catalog
           where slug in ('mercury','wise','mollie','avalara','attio','wix',
                          'basecamp','monday','airtable','miro','calcom','stripe')) < 12
      then 'MISSING — run 20261206071500_mcp_directory_twelve_more_apps.sql'
    when (select count(*) from public.silo_mcp_catalog c
           where c.slug in ('mercury','wise','mollie','avalara','attio','wix',
                            'basecamp','monday','airtable','miro','calcom','stripe')
             and (not c.active
                  or c.sign_in_route <> 'discover'
                  or c.server_url is null
                  or to_jsonb(c) ->> 'icon_file' is null)) > 0
      then 'BROKEN — these were measured as working and must be pressable with a logo: '
           || (select string_agg(c.slug, ', ' order by c.slug) from public.silo_mcp_catalog c
                where c.slug in ('mercury','wise','mollie','avalara','attio','wix',
                                 'basecamp','monday','airtable','miro','calcom','stripe')
                  and (not c.active
                       or c.sign_in_route <> 'discover'
                       or c.server_url is null
                       or to_jsonb(c) ->> 'icon_file' is null))
           || ' — run 20261206071500_mcp_directory_twelve_more_apps.sql'
    else 'ok'
  end as status;

-- monday.com's address (20261207043000). The directory held
-- https://mcp.monday.com/sse, which is monday's WEB LOGIN -- a GET redirects
-- to /users/sign_in and it sends no WWW-Authenticate at all -- so a sign-in
-- that worked produced a connection every call was refused on. The MCP
-- resource is /mcp, which is what the server's own protected-resource
-- document names. Checked as a literal because the fault was invisible to
-- every other check: the row was present, active, pressable and carried a
-- logo.
select
  'mcp directory: monday points at the MCP server' as check_name,
  case
    when to_regclass('public.silo_mcp_catalog') is null then 'skip — silo_mcp_catalog not present'
    when not exists (select 1 from public.silo_mcp_catalog where slug = 'monday')
      then 'skip — no monday row'
    when (select server_url from public.silo_mcp_catalog where slug = 'monday')
         <> 'https://mcp.monday.com/mcp'
      then 'BROKEN — monday points at '
           || coalesce((select server_url from public.silo_mcp_catalog where slug = 'monday'), 'nothing')
           || ', not at the MCP resource https://mcp.monday.com/mcp'
           || ' — run 20261207043000_monday_mcp_endpoint.sql'
    else 'ok'
  end as status;

-- same approved action sending the same email twice.

-- The capability contract (20261205150000). A second kind of outside write is
-- a ROW in silo_action_capabilities plus a registry entry in the runner, not a
-- branch in the shared approval path -- so the things that must hold are
-- structural: the capability column is an FK (a capability nothing declares
-- cannot be requested), 'unknown' is a settled outcome of its own, the record
-- of what was created outside SILO is written only by the runner, and the only
-- route out of 'unknown' is the recovery function.
select
  'ask silo actions: the capability contract' as check_name,
  case
    when to_regclass('public.silo_action_requests') is null
      then 'skip — Ask SILO actions not present'
    when to_regclass('public.silo_action_capabilities') is null
      then 'MISSING — run 20261205150000_silo_action_capability_contract.sql'
    when to_regclass('public.silo_action_external_records') is null
      then 'MISSING — run 20261205150000 (silo_action_external_records)'
    when not exists (select 1 from pg_constraint
                      where conname = 'silo_action_requests_capability_fkey'
                        and conrelid = to_regclass('public.silo_action_requests'))
      then 'BROKEN — silo_action_requests.capability is not a foreign key, so an action could name a capability no row declares and the approval path would have no authority to check'
    when exists (select 1 from pg_constraint
                  where conname = 'silo_action_requests_capability_check'
                    and conrelid = to_regclass('public.silo_action_requests'))
      then 'BROKEN — the old capability CHECK is still there alongside the FK; the declared rows are the contract'
    when to_regprocedure('public.silo_action_recover_unknown(uuid, text, text, text, text)') is null
      then 'MISSING — run 20261205150000 (silo_action_recover_unknown)'
    when to_regprocedure('public.silo_mcp_connection_set_tool_default(uuid, text, text, text)') is null
      then 'MISSING — run 20261205150000 (silo_mcp_connection_set_tool_default)'
    -- Which authorities exist is checked through the CONSTRAINT, not by
    -- reading the rows: a plain reference to a table resolves when the
    -- statement is planned, so a branch that never runs would still abort the
    -- whole file on a production database where this migration has merged but
    -- not yet applied -- and hide every other check in it.
    when (select pg_get_constraintdef(oid) from pg_constraint
           where conname = 'silo_action_capabilities_authority_check'
             and conrelid = to_regclass('public.silo_action_capabilities')) is null
      then 'BROKEN — silo_action_capabilities has no authority CHECK, so a row could declare an authority silo_action_approve does not check'
    when (select pg_get_constraintdef(oid) from pg_constraint
           where conname = 'silo_action_capabilities_authority_check'
             and conrelid = to_regclass('public.silo_action_capabilities'))
         not like '%po_status%task_edit%local_only%'
      then 'CRITICAL: the authorities silo_action_capabilities allows are not the three silo_action_approve checks — '
           || (select pg_get_constraintdef(oid) from pg_constraint
                where conname = 'silo_action_capabilities_authority_check'
                  and conrelid = to_regclass('public.silo_action_capabilities'))
    when (select pg_get_constraintdef(oid) from pg_constraint
           where conname = 'silo_action_capabilities_proof_check'
             and conrelid = to_regclass('public.silo_action_capabilities')) is null
      then 'BROKEN — silo_action_capabilities has no proof_kind CHECK — run 20261205150000'
    -- 'unknown' is the state the whole generic-write path exists for: an
    -- attempt whose result nobody knows is not a failure, and a row that
    -- cannot tell those apart is eventually used to do the thing twice.
    when position('unknown' in (select pg_get_constraintdef(oid) from pg_constraint
                                 where conname = 'silo_action_runs_outcome_check'
                                   and conrelid = to_regclass('public.silo_action_runs'))) = 0
      then 'BROKEN — silo_action_runs cannot record an unknown outcome, so a lost provider reply would be stored as a failure and retried'
    when position('unknown' in (select pg_get_constraintdef(oid) from pg_constraint
                                 where conname = 'silo_action_requests_status_check'
                                   and conrelid = to_regclass('public.silo_action_requests'))) = 0
      then 'BROKEN — silo_action_requests has no unknown status — run 20261205150000'
    when position('outcome_unknown' in pg_get_functiondef(to_regprocedure('public.silo_action_approve(uuid)'))) = 0
      then 'CRITICAL: silo_action_approve does not refuse an action whose outcome is unknown, so replaying the approval could create the record a second time'
    when position('authority_unknown' in pg_get_functiondef(to_regprocedure('public.silo_action_approve(uuid)'))) = 0
      then 'CRITICAL: silo_action_approve does not fail closed on an authority it cannot check'
    -- Only the runner records what happened outside SILO. A browser that
    -- could write these rows could claim SILO created anything.
    when has_table_privilege('authenticated', 'public.silo_action_external_records', 'insert')
      then 'CRITICAL: the browser can insert silo_action_external_records and claim SILO created something outside it — run 20261205160000_silo_action_records_revoke_browser_writes.sql'
    when has_table_privilege('authenticated', 'public.silo_action_external_records', 'update')
      then 'CRITICAL: the browser can update silo_action_external_records — run 20261205160000'
    -- What an outside action may DO is this table's business, and it is read by
    -- the page and written by migrations alone.
    when has_table_privilege('authenticated', 'public.silo_action_capabilities', 'insert')
      then 'CRITICAL: the browser can insert silo_action_capabilities and declare a capability of its own — run 20261205160000'
    when has_table_privilege('authenticated', 'public.silo_action_capabilities', 'update')
      then 'CRITICAL: the browser can update silo_action_capabilities and change which gate judges an action — run 20261205160000'
    when not has_table_privilege('authenticated', 'public.silo_action_capabilities', 'select')
      then 'BROKEN — the page cannot read the capability list'
    when has_table_privilege('anon', 'public.silo_action_external_records', 'select')
      then 'CRITICAL: anon can read silo_action_external_records'
    when has_function_privilege('authenticated',
           'public.silo_action_recover_unknown(uuid, text, text, text, text)', 'execute')
      then 'CRITICAL: the browser can call silo_action_recover_unknown and settle an unknown action as done without any read of the connected system'
    when to_regprocedure('public.silo_action_record_external(uuid, text, text, text, boolean)') is null
      then 'MISSING — run 20261205150000 (silo_action_record_external)'
    when has_function_privilege('authenticated',
           'public.silo_action_record_external(uuid, text, text, text, boolean)', 'execute')
      then 'CRITICAL: the browser can call silo_action_record_external'
    when not has_function_privilege('service_role',
           'public.silo_action_recover_unknown(uuid, text, text, text, text)', 'execute')
      then 'BROKEN — the runner cannot call silo_action_recover_unknown, so an unknown action can never be resolved'
    -- The per-tool defaults are the generic home for a required argument SILO
    -- must not invent. They are readable by the person who owns the
    -- connection, which is exactly why a credential may not go in them.
    when to_regclass('public.silo_mcp_connection_defaults_v') is null
      then 'MISSING — run 20261205150000 (silo_mcp_connection_defaults_v)'
    when not exists (select 1 from pg_class c
                      where c.oid = to_regclass('public.silo_mcp_connection_defaults_v')
                        and c.reloptions::text like '%security_invoker=true%')
      then 'BROKEN — silo_mcp_connection_defaults_v is not security_invoker, so one workspace could read another''s tool defaults'
    when position('auth_token' in pg_get_viewdef(to_regclass('public.silo_mcp_connection_defaults_v'))) > 0
      then 'CRITICAL: silo_mcp_connection_defaults_v reads auth_token'
    when position('not_a_credential_store' in
           pg_get_functiondef(to_regprocedure('public.silo_mcp_connection_set_tool_default(uuid, text, text, text)'))) = 0
      then 'CRITICAL: silo_mcp_connection_set_tool_default does not refuse a property whose name reads like a credential, and that column is readable by the person'
    when position('tool_not_allowed' in
           pg_get_functiondef(to_regprocedure('public.silo_mcp_connection_set_tool_default(uuid, text, text, text)'))) = 0
      then 'BROKEN — a default can be stored for a tool this connection was never allowed to be asked for'
    -- What SILO offers to change on its OWN record once the outside write
    -- landed. The declaration is data, so these checks are about the bounds on
    -- it: the write runs as the caller, only on the action's own target row,
    -- only for a value the capability offers, and never on an identity, tenant
    -- or audit column.
    when not exists (select 1 from information_schema.columns c
                      where c.table_schema = 'public' and c.table_name = 'silo_action_capabilities'
                        and c.column_name = 'follow_up')
      then 'MISSING — run 20261206004500 (silo_action_capabilities.follow_up)'
    when to_regprocedure('public.silo_action_apply_follow_up(uuid, text)') is null
      then 'MISSING — run 20261206004500 (silo_action_apply_follow_up)'
    when to_regprocedure('public.silo_action_note_follow_up(uuid, text)') is null
      then 'MISSING — run 20261206004500 (silo_action_note_follow_up)'
    when not has_function_privilege('authenticated',
           'public.silo_action_apply_follow_up(uuid, text)', 'execute')
      then 'BROKEN — the page cannot apply the change SILO offers after an outside write'
    when has_function_privilege('anon',
           'public.silo_action_apply_follow_up(uuid, text)', 'execute')
      then 'CRITICAL: anon can call silo_action_apply_follow_up'
    when has_function_privilege('anon',
           'public.silo_action_note_follow_up(uuid, text)', 'execute')
      then 'CRITICAL: anon can call silo_action_note_follow_up'
    when position('security_invoker' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_apply_follow_up(uuid, text)')), '')) = 0
         and position('SECURITY DEFINER' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_apply_follow_up(uuid, text)')), '')) > 0
      then 'CRITICAL: silo_action_apply_follow_up is SECURITY DEFINER, so it would write a row RLS says this person may not touch'
    when position('column_protected' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_apply_follow_up(uuid, text)')), '')) = 0
      then 'CRITICAL: silo_action_apply_follow_up does not refuse an identity, tenant or audit column, so a declaration could move a row between workspaces'
    when position('value_not_offered' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_apply_follow_up(uuid, text)')), '')) = 0
      then 'CRITICAL: silo_action_apply_follow_up writes a value the capability never offered'
    when position('action_not_done' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_apply_follow_up(uuid, text)')), '')) = 0
      then 'CRITICAL: silo_action_apply_follow_up changes a SILO record for an action that is not recorded as done'
    when position('target_not_scoped' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_apply_follow_up(uuid, text)')), '')) = 0
      then 'CRITICAL: silo_action_apply_follow_up writes a table that carries no company_entity_id, so RLS has nothing to judge'
    when position('follow_up_applied' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_note_follow_up(uuid, text)')), '')) = 0
      then 'BROKEN — silo_action_note_follow_up no longer records what changed in SILO'
    -- The note is SECURITY DEFINER and callable by every member, so it has to
    -- prove the change rather than take it on trust (review, #1554): it reads
    -- the target row's current value and refuses unless it matches.
    when position('v_current is distinct from p_value' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_action_note_follow_up(uuid, text)')), '')) = 0
      then 'CRITICAL: silo_action_note_follow_up writes the note without checking the target row, so any member can forge it'
    when to_regprocedure('public.silo_action_note_follow_up(uuid, text, text)') is not null
      then 'CRITICAL: the old 3-argument silo_action_note_follow_up still exists and takes its column from the caller'
    else 'ok'
  end as status;

-- Product margin (20261206050000). Its own statement, and its own name: a
-- margin fault reported under the capability contract's name sends the
-- reader to the wrong migration, and a fixture that builds one of the two
-- fails on the other's MISSING branches.
select
  'product margin' as check_name,
  case
    -- 20261206050000 — product margin. The failure mode these guard is a
    -- page that looks complete: a cost that falls through to a zero, a pick
    -- that keeps answering after the number under it moved, or a margin whose
    -- denominator includes revenue it has no cost for.
    when to_regclass('public.product_cost_decisions') is null
      then 'MISSING — run 20261206050000 (product_cost_decisions)'
    when to_regclass('public.product_cost_pushes') is null
      then 'MISSING — run 20261206050000 (product_cost_pushes)'
    when not exists (select 1 from information_schema.columns c
                      where c.table_schema = 'public' and c.table_name = 'shopify_product_skus'
                        and c.column_name = 'unit_cost')
      then 'MISSING — run 20261206050000 (shopify_product_skus.unit_cost)'
    when to_regclass('public.v_product_cost') is null
      then 'MISSING — run 20261206050000 (v_product_cost)'
    when to_regprocedure('public.product_margin_rows(date,date,text,text,text,int,int,text[])') is null
      then 'MISSING — run 20261206050000 (product_margin_rows)'
    when to_regprocedure('public.product_margin_summary(date,date,text[])') is null
      then 'MISSING — run 20261206050000 (product_margin_summary)'
    when to_regprocedure('public.set_product_cost(text,text,numeric,boolean,text)') is null
      then 'MISSING — run 20261206050000 (set_product_cost)'
    when not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                      where n.nspname = 'public' and c.relname = 'v_product_cost'
                        and 'security_invoker=true' = any (c.reloptions))
      then 'CRITICAL: v_product_cost is not security_invoker, so it would show one company its own costs beside another''s'
    when position('decision_stale' in pg_get_viewdef(to_regclass('public.v_product_cost'))) = 0
      then 'BROKEN — v_product_cost no longer marks a pick stale when the cost under it moved'
    when position('freight_included' in pg_get_viewdef(to_regclass('public.v_product_cost'))) = 0
      then 'BROKEN — v_product_cost no longer says whether freight is in the landed number'
    when position('active_company_id' in
           coalesce(pg_get_functiondef(to_regprocedure('public.product_margin_summary(date,date,text[])')), '')) = 0
      then 'CRITICAL: product_margin_summary does not filter sales by company'
    when position('filter (where j.cost_unit is not null)' in
           coalesce(pg_get_functiondef(to_regprocedure('public.product_margin_summary(date,date,text[])')), '')) = 0
      then 'BROKEN — margin is being totalled over revenue that has no cost'
    when not exists (select 1 from pg_policy
                      where polrelid = to_regclass('public.product_cost_decisions')
                        and polcmd = 'a'
                        and position('po_costing_can_write' in pg_get_expr(polwithcheck, polrelid)) > 0)
      then 'CRITICAL: a cost pick can be written without purchasing or finance authority'
    when has_table_privilege('anon', 'public.product_cost_decisions', 'select')
      then 'CRITICAL: anon can read this company''s cost decisions'
    when has_function_privilege('anon',
           'public.set_product_cost(text,text,numeric,boolean,text)', 'execute')
      then 'CRITICAL: anon can call set_product_cost'
    else 'ok'
  end as status;

-- Cost above price (20261207183000). Its own statement and its own name: a
-- refused cost reported under the margin check's name sends the reader to the
-- wrong migration. What these guard is the opposite failure mode to the one
-- above -- not a page that looks complete, but a page that quietly builds a
-- margin on a number that cannot be a cost.
select
  'cost above price' as check_name,
  case
    when not exists (select 1 from information_schema.columns c
                      where c.table_schema = 'public' and c.table_name = 'company_settings'
                        and c.column_name = 'product_cost_max_price_ratio')
      then 'MISSING — run 20261207183000 (company_settings.product_cost_max_price_ratio)'
    when to_regprocedure('public.product_cost_default_max_price_ratio()') is null
      then 'MISSING — run 20261207183000 (product_cost_default_max_price_ratio)'
    when to_regclass('public.product_price_ref') is null
      then 'MISSING — run 20261207183000 (product_price_ref)'
    when to_regprocedure('public.refresh_product_price_ref(uuid,integer)') is null
      then 'MISSING — run 20261207183000 (refresh_product_price_ref)'
    when not exists (select 1 from information_schema.columns c
                      where c.table_schema = 'public' and c.table_name = 'v_product_cost'
                        and c.column_name = 'rejected_sources')
      then 'MISSING — run 20261207183000 (v_product_cost.rejected_sources)'
    when not exists (select 1 from information_schema.columns c
                      where c.table_schema = 'public' and c.table_name = 'v_product_cost'
                        and c.column_name = 'cost_above_price')
      then 'MISSING — run 20261207183000 (v_product_cost.cost_above_price)'
    when not exists (select 1 from pg_class
                      where oid = to_regclass('public.product_price_ref') and relrowsecurity)
      then 'CRITICAL: product_price_ref has no row level security, so one company could read another''s prices'
    when has_table_privilege('authenticated', 'public.product_price_ref', 'insert')
      then 'CRITICAL: a signed-in caller can write the prices the cost guard judges against'
    when has_function_privilege('authenticated', 'public.refresh_product_price_ref(uuid,integer)', 'execute')
      then 'CRITICAL: a signed-in caller can run the cross-tenant price refresh'
    -- The ceiling itself. Without this expression every candidate is accepted
    -- again, which is exactly the state that read COGS at 94% of revenue.
    -- Read from v_product_cost_live: 20261208120000 renamed the derivation to
    -- that name and left v_product_cost as the cache-or-live union, whose own
    -- definition is a column list and therefore never contains this expression.
    when position('ticket_unit * c.max_ratio' in
           coalesce(pg_get_viewdef(coalesce(to_regclass('public.v_product_cost_live'),
                                            to_regclass('public.v_product_cost'))), '')) = 0
      then 'BROKEN — v_product_cost no longer refuses a cost at or above the selling price'
    -- GROSS, not net: judged after discounts, a clearance sale would lose its
    -- real cost and its real loss.
    when position('total_gross_sales' in
           coalesce(pg_get_functiondef(to_regprocedure('public.refresh_product_price_ref(uuid,integer)')), '')) = 0
      then 'BROKEN — the ticket price is no longer taken before discounts'
    -- The nightly refresh is deliberately NOT checked by reading
    -- silo_cron_jobs: a plain table reference in this file resolves at PLAN
    -- time and would abort every check in it between a merge and its apply.
    -- That the migration defines the job through the watched manifest is
    -- asserted in scripts/tests/cost-above-price-database.test.mjs instead,
    -- and a job that stops running is the cron watchdog's own alarm.
    when to_regprocedure('public.product_margin_summary(date,date,text[])') is not null
     and position('above_price_skus' in
           coalesce(pg_get_functiondef(to_regprocedure('public.product_margin_summary(date,date,text[])')), '')) = 0
      then 'MISSING — run 20261207183000 (product_margin_summary.above_price_skus)'
    when to_regprocedure('public.product_margin_rows(date,date,text,text,text,int,int,text[])') is not null
     and position('above_price' in
           coalesce(pg_get_functiondef(to_regprocedure('public.product_margin_rows(date,date,text,text,text,int,int,text[])')), '')) = 0
      then 'MISSING — run 20261207183000 (product_margin_rows above_price filter)'
    -- The ticket prices themselves. has_table_privilege RAISES on a relation
    -- that does not exist, which aborts this whole statement, so the name here
    -- must be the one the migration creates: a TABLE, product_price_ref, not a
    -- view. It was written v_product_price_ref and the nightly drift run read
    -- "v_product_price_ref does not exist" as production drift when production
    -- was correct.
    when has_table_privilege('anon', 'public.product_price_ref', 'select')
      then 'CRITICAL: anon can read this company''s selling prices'
    else 'ok'
  end as status;

-- ── Drafted freight splits (20261206083000) ─────────────────────────────────
-- Where an unallocated bill belongs, read off the bill's own text. The whole
-- feature is read-only, so what can go wrong is not a bad write: it is a draft
-- that looks decided. A rung falling through to a weaker one, a bill somebody
-- has already allocated being drafted again, or a draft reading across tenants
-- would each put a confident number in front of a person who would confirm it.
select 'Drafted freight splits' as check_name,
  case
    when to_regprocedure('public.landed_cost_draft_targets(uuid)') is null
      then 'MISSING — run 20261206083000 (landed_cost_draft_targets)'
    when to_regprocedure('public.landed_cost_draft_summary()') is null
      then 'MISSING — run 20261206083000 (landed_cost_draft_summary)'
    when to_regprocedure('public.landed_cost_bill_text(uuid)') is null
      then 'MISSING — run 20261206083000 (landed_cost_bill_text)'
    when to_regprocedure('public.landed_cost_regex_literal(text)') is null
      then 'MISSING — run 20261206083000 (landed_cost_regex_literal)'
    -- SECURITY INVOKER is the tenant boundary here: these functions read
    -- po_headers, po_lines and the bills through the caller's own RLS.
    when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname in
                        ('landed_cost_draft_targets', 'landed_cost_draft_summary',
                         'landed_cost_bill_text', 'landed_cost_regex_literal')
                    and p.prosecdef)
      then 'CRITICAL: a drafted-split function is SECURITY DEFINER, so it would read every company''s purchase orders'
    when has_function_privilege('anon', 'public.landed_cost_draft_targets(uuid)', 'execute')
      or has_function_privilege('anon', 'public.landed_cost_draft_summary()', 'execute')
      then 'CRITICAL: anon can read where this company''s freight bills belong'
    -- A bill with any allocation on it is already placed. Drafting it again
    -- would offer to move money a person has put somewhere.
    when position('landed_cost_allocations' in
           coalesce(pg_get_functiondef(to_regprocedure('public.landed_cost_draft_targets(uuid)')), '')) = 0
      then 'BROKEN — landed_cost_draft_targets no longer skips bills that are already allocated'
    -- The strongest rung answers alone. Reached through the `reached` CTE: a
    -- weaker rung offered beside a stronger one is a draft that mixes a PO the
    -- bill NAMES with a PO whose products merely look similar.
    when position('match_strength' in
           coalesce(pg_get_functiondef(to_regprocedure('public.landed_cost_draft_targets(uuid)')), '')) = 0
      then 'BROKEN — landed_cost_draft_targets no longer ranks the rungs, so a weak match can stand beside a strong one'
    -- Units, where any PO in the set has a line with no cost: a value split
    -- would weigh that whole purchase order at nothing.
    when position('uncosted_lines' in
           coalesce(pg_get_functiondef(to_regprocedure('public.landed_cost_draft_summary()')), '')) = 0
      then 'BROKEN — landed_cost_draft_summary no longer falls back to a units split for an uncosted purchase order'
    else 'ok'
  end as status;

-- ── Ask SILO's per-workspace schema map (20261206043000) ────────────────────
-- The cached schema index is built from the relations a workspace's own
-- questions have queried, not from the whole catalog. The record is an
-- optimisation, so most of what can go wrong here is a cost regression -- but
-- two things are not: a browser that could WRITE this table could make one
-- workspace's map describe another's shape, and a read that is not company
-- scoped would do the same. Both are checked structurally.
select
  case
    when not exists (select 1 from information_schema.tables
                      where table_schema = 'public' and table_name = 'silo_chat_relation_use')
      then 'MISSING — run 20261206043000 (silo_chat_relation_use)'
    -- to_regclass, never a ::regclass literal: a regclass CAST is resolved
    -- when the statement is PARSED, so a missing table fails the whole file
    -- with 42P01 instead of printing the MISSING line above it.
    when not (select relrowsecurity from pg_class
               where oid = to_regclass('public.silo_chat_relation_use'))
      then 'CRITICAL: silo_chat_relation_use has no row-level security, so one workspace can read another''s map'
    when exists (select 1 from pg_policy p
                  where p.polrelid = to_regclass('public.silo_chat_relation_use')
                    and p.polcmd <> 'r')
      then 'CRITICAL: silo_chat_relation_use has a write policy, so a browser could teach one workspace''s map another''s relations'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = to_regclass('public.silo_chat_relation_use')
                        and position('active_company_id' in coalesce(pg_get_expr(p.polqual, p.polrelid), '')) > 0)
      then 'CRITICAL: silo_chat_relation_use is readable without a company filter'
    when to_regprocedure('public.silo_chat_note_relation_use(uuid, text[])') is null
      then 'MISSING — run 20261206043000 (silo_chat_note_relation_use)'
    when to_regprocedure('public.silo_chat_note_relation_use(text[])') is not null
      then 'CRITICAL: the old 1-argument silo_chat_note_relation_use still exists and records any name a browser sends it'
    when not exists (select 1 from information_schema.tables
                      where table_schema = 'public' and table_name = 'silo_chat_relation_use_requests')
      then 'MISSING — run 20261206043000 (silo_chat_relation_use_requests)'
    when exists (select 1 from pg_policy p
                  where p.polrelid = to_regclass('public.silo_chat_relation_use_requests')
                    and p.polcmd <> 'r')
      then 'CRITICAL: silo_chat_relation_use_requests has a write policy, so a request could be un-claimed and counted again'
    when not has_function_privilege('authenticated',
           'public.silo_chat_note_relation_use(uuid, text[])', 'execute')
      then 'BROKEN — Ask SILO cannot record which relations a workspace uses, so every question keeps paying for the complete map'
    when has_function_privilege('anon',
           'public.silo_chat_note_relation_use(uuid, text[])', 'execute')
      then 'CRITICAL: anon can write silo_chat_relation_use'
    -- The company comes from the session, never from the caller's arguments.
    when position('active_company_id' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_note_relation_use(uuid, text[])')), '')) = 0
      then 'CRITICAL: silo_chat_note_relation_use does not take the company from the session'
    -- It is callable by every member, so it PROVES the write rather than
    -- trusting it (review cycle 1, #1561). Three guards, each checked here
    -- because losing any one of them lets a member displace the relations
    -- their colleagues' questions are built from.
    when position('l.created_by = auth.uid()' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_note_relation_use(uuid, text[])')), '')) = 0
      then 'CRITICAL: silo_chat_note_relation_use records against a request that is not the caller''s own'
    when position('position(c.relname in v_queries)' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_note_relation_use(uuid, text[])')), '')) = 0
      then 'CRITICAL: silo_chat_note_relation_use records a relation the request never queried, so a member can inflate the map'
    when position('silo_chat_relation_use_requests' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_note_relation_use(uuid, text[])')), '')) = 0
      then 'CRITICAL: silo_chat_note_relation_use does not claim the request, so one real request can be replayed to inflate a count'
    -- A name that is not a visible relation is dropped rather than stored, so
    -- the table cannot be used to park text, and a hidden (credential) table
    -- never reaches a prompt through it.
    when position('silo_chat_schema_catalog' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_note_relation_use(uuid, text[])')), '')) = 0
      then 'CRITICAL: silo_chat_note_relation_use stores any text it is given, without checking it is a visible relation'
    when position('is_hidden = false' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_note_relation_use(uuid, text[])')), '')) = 0
      then 'CRITICAL: silo_chat_note_relation_use can record a hidden relation, which would then be rendered into a prompt'
    else 'ok'
  end as silo_chat_relation_use;

-- Ask SILO prompt keep-alive (20261207041500). This one guards SPEND, not
-- just shape: the candidate window is the difference between a 1.7c cache read
-- and a 33c cache write, and the run log is the only record of which it was.
-- to_regclass/to_regprocedure throughout, never a ::regclass literal -- a
-- regclass CAST is resolved when the statement is PARSED, so a missing object
-- would abort this whole file with 42P01 instead of printing MISSING.
select
  case
    when to_regclass('public.silo_chat_prompt_warm_runs') is null
      then 'MISSING — run 20261207041500 (silo_chat_prompt_warm_runs)'
    when not (select relrowsecurity from pg_class
               where oid = to_regclass('public.silo_chat_prompt_warm_runs'))
      then 'CRITICAL: silo_chat_prompt_warm_runs has no row-level security, so one workspace reads another''s activity'
    when exists (select 1 from pg_policy p
                  where p.polrelid = to_regclass('public.silo_chat_prompt_warm_runs')
                    and p.polcmd <> 'r')
      then 'CRITICAL: silo_chat_prompt_warm_runs has a write policy, so a browser could forge the record of what SILO spent'
    when not exists (select 1 from pg_policy p
                      where p.polrelid = to_regclass('public.silo_chat_prompt_warm_runs')
                        and position('active_company_id' in coalesce(pg_get_expr(p.polqual, p.polrelid), '')) > 0)
      then 'CRITICAL: silo_chat_prompt_warm_runs is readable without a company filter'
    when not has_table_privilege('authenticated', to_regclass('public.silo_chat_prompt_warm_runs'), 'select')
      then 'BROKEN — the keep-alive''s own record is unreadable, so nothing can show whether it read the cache or paid to write it'
    when has_table_privilege('authenticated', to_regclass('public.silo_chat_prompt_warm_runs'), 'insert')
      then 'CRITICAL: a member can insert silo_chat_prompt_warm_runs'
    when to_regprocedure('public.silo_chat_prompt_warm_candidates()') is null
      then 'MISSING — run 20261207041500 (silo_chat_prompt_warm_candidates)'
    when has_function_privilege('authenticated', 'public.silo_chat_prompt_warm_candidates()', 'execute')
      then 'CRITICAL: a member can call silo_chat_prompt_warm_candidates, which reads every company''s activity'
    when has_function_privilege('anon', 'public.silo_chat_prompt_warm_candidates()', 'execute')
      then 'CRITICAL: anon can call silo_chat_prompt_warm_candidates'
    when not has_function_privilege('service_role', 'public.silo_chat_prompt_warm_candidates()', 'execute')
      then 'BROKEN — the scheduler cannot ask which workspaces to warm, so every first question keeps paying the write'
    -- THE WINDOW IS THE BUDGET. Below 45 minutes the entry is alive and the
    -- read buys nothing; past 58 it has expired and the keep-alive pays the
    -- full write on spec. Both bounds are asserted because losing either one
    -- multiplies the bill without changing a single answer.
    when position('45 minutes' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_prompt_warm_candidates()')), '')) = 0
      then 'CRITICAL: the keep-alive window has lost its lower bound, so every tick warms an already-warm workspace'
    when position('58 minutes' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_prompt_warm_candidates()')), '')) = 0
      then 'CRITICAL: the keep-alive window has lost its upper bound, so it pays the full cache write on spec'
    when position('3 hours' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_prompt_warm_candidates()')), '')) = 0
      then 'CRITICAL: the keep-alive no longer stops after the last question, so a workspace nobody uses warms forever'
    when position('ask_silo_prompt_warm' in
           coalesce(pg_get_functiondef(to_regprocedure('public.silo_chat_prompt_warm_candidates()')), '')) = 0
      then 'CRITICAL: a workspace can no longer be taken out of the keep-alive in data'
    else 'ok'
  end as silo_chat_prompt_warm;

-- ---------------------------------------------------------------------------
-- Ask SILO: a card that changes one of SILO's OWN records, and a card for any
-- tool a workspace switched on (20261207060000). Its own block, not appended
-- to the capability contract's, so the drift log names the right migration.
-- ---------------------------------------------------------------------------
select
  'ask silo actions: cards for records and tools' as check_name,
  case
    when to_regclass('public.silo_action_capabilities') is null
      then 'skip — Ask SILO actions not present'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public'
                        and table_name = 'silo_action_capabilities'
                        and column_name = 'record_write')
      then 'MISSING — run 20261207060000_silo_action_record_writes.sql'
    when to_regprocedure('public.silo_action_record_write_options(text)') is null
      then 'MISSING — run 20261207060000 (silo_action_record_write_options)'
    when to_regprocedure('public.silo_action_apply_record_write(uuid, text)') is null
      then 'MISSING — run 20261207060000 (silo_action_apply_record_write)'
    when to_regprocedure('public.silo_action_settle_record_write(uuid)') is null
      then 'MISSING — run 20261207060000 (silo_action_settle_record_write)'
    -- Every argument beyond the card's id turned out to be a way of ASSERTING
    -- the outcome. The first version took `p_changed` from its caller (review
    -- cycle 1), the second read the record but compared it with a value the
    -- CALLER chose, so a direct call naming the record's CURRENT value settled
    -- a card done with the approved change unmade (review cycle 2). Neither
    -- shape may come back alongside the one-argument version.
    when to_regprocedure('public.silo_action_settle_record_write(uuid, text, boolean)') is not null
      then 'CRITICAL: silo_action_settle_record_write still takes the outcome from its caller, so a client can mark a card done without the record changing'
    when to_regprocedure('public.silo_action_settle_record_write(uuid, text)') is not null
      then 'CRITICAL: silo_action_settle_record_write still lets its caller choose the value it settles against, so a card can be marked done on a record that never moved'
    when position('becomes' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_settle_record_write(uuid)')), '')) = 0
      then 'CRITICAL: silo_action_settle_record_write does not settle against the value on the approved card'
    when position('value_not_approved' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_apply_record_write(uuid, text)')), '')) = 0
      then 'CRITICAL: silo_action_apply_record_write does not bind the write to the value the person approved, so an approval for one change could be spent on another'
    -- The write runs as the CALLER on purpose: RLS is the boundary, and a
    -- definer here would let a card change a row its approver may not.
    when (select prosecdef from pg_proc
           where oid = to_regprocedure('public.silo_action_apply_record_write(uuid, text)'))
      then 'CRITICAL: silo_action_apply_record_write is SECURITY DEFINER, so a card could change a record its approver has no permission to change'
    -- An RLS-refused UPDATE changes zero rows and raises nothing, so the row
    -- count is the only honest proof. A function that stopped reporting it
    -- would settle every refused write as done.
    when position('row_count' in lower(coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_apply_record_write(uuid, text)')), ''))) = 0
      then 'CRITICAL: silo_action_apply_record_write no longer reads the row count, so a write RLS refused would settle as done'
    when position('value_not_offered' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_apply_record_write(uuid, text)')), '')) = 0
      then 'CRITICAL: silo_action_apply_record_write no longer checks the value against the options this workspace is offered'
    when position('payment_request_edit' in coalesce(
           (select pg_get_constraintdef(oid) from pg_constraint
             where conname = 'silo_action_capabilities_authority_check'
               and conrelid = to_regclass('public.silo_action_capabilities')), '')) = 0
      then 'BROKEN — the authority CHECK does not allow payment_request_edit, so that capability row cannot exist'
    when position('current_user_can_manage_payment_requests' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_may_edit_payment_request(uuid, uuid, uuid)')), '')) = 0
         and to_regprocedure('public.silo_action_may_edit_payment_request(uuid, uuid, uuid)') is null
      then 'MISSING — run 20261207060000 (silo_action_may_edit_payment_request)'
    -- Approving money is deliberately NOT one of the states a card may set.
    -- That is checked by reading the ROW, which this file cannot do: a plain
    -- reference to the table resolves when the statement is PLANNED, so a
    -- branch that never runs would still abort the whole file on a database
    -- where this migration has merged but not yet applied. The same reason the
    -- capability contract's own block checks authorities through the
    -- constraint. `ask-silo-actions-database.test.mjs` asserts it instead.
    -- A card for a tool has no SILO target, so the one-open-per-target index
    -- cannot see it: without this one, the same ask twice is two records in
    -- somebody else's system.
    when not exists (select 1 from pg_class
                      where relname = 'silo_action_requests_one_open_per_tool'
                        and relkind = 'i')
      then 'BROKEN — nothing stops two open cards for the same tool and arguments — run 20261207060000'
    when has_function_privilege('anon', 'public.silo_action_apply_record_write(uuid, text)', 'execute')
      then 'CRITICAL: anon can call silo_action_apply_record_write'
    when has_function_privilege('anon', 'public.silo_action_record_write_options(text)', 'execute')
      then 'CRITICAL: anon can call silo_action_record_write_options'
    when not has_function_privilege('authenticated', 'public.silo_action_apply_record_write(uuid, text)', 'execute')
      then 'BROKEN — an approved card cannot be carried out'
    else 'ok'
  end as silo_action_record_writes;

-- ---------------------------------------------------------------------------
-- Ask SILO actions: the history, and one card for several records
-- (20261207180000). Its own block, not an addition to the one above, so the
-- drift log names the right migration.
-- ---------------------------------------------------------------------------
select
  'ask silo actions: history and batch cards' as check_name,
  case
    when to_regclass('public.silo_action_requests') is null
      then 'skip — Ask SILO actions not present'
    when to_regclass('public.silo_action_request_targets') is null
      then 'MISSING — run 20261207180000_silo_action_history_and_batches.sql'
    when to_regprocedure('public.silo_action_history(timestamptz, integer)') is null
      then 'MISSING — run 20261207180000 (silo_action_history)'
    when to_regprocedure('public.silo_action_undo(uuid)') is null
      then 'MISSING — run 20261207180000 (silo_action_undo)'
    when to_regprocedure('public.silo_action_record_write_begin(uuid)') is null
      then 'MISSING — run 20261207180000 (silo_action_record_write_begin)'
    -- `partial` is a settled outcome of its own: five of six written is
    -- neither done nor failed, and a card that rounds it to either is untrue.
    when position('partial' in coalesce(
           (select pg_get_constraintdef(oid) from pg_constraint
             where conname = 'silo_action_requests_status_check'
               and conrelid = to_regclass('public.silo_action_requests')), '')) = 0
      then 'BROKEN — `partial` is not an allowed status, so a card that moved some of its records cannot settle — run 20261207180000'
    -- ONE OPEN CARD PER RECORD, judged on the target rows now. Without this a
    -- purchase order can sit on a batch and on a single card at once, and be
    -- moved twice by two approvals.
    when not exists (select 1 from pg_class
                      where relname = 'silo_action_request_targets_one_open'
                        and relkind = 'i'
                        and relam = (select oid from pg_am where amname = 'btree')
                        and exists (select 1 from pg_index
                                     where indexrelid = pg_class.oid and indisunique))
      then 'BROKEN — nothing stops one record sitting on two open cards — run 20261207180000'
    -- What a record held before is SILO''s own record of it, and an undo is
    -- built from it. A browser that could write it could forge an undo into
    -- any value at all.
    when exists (select 1 from information_schema.column_privileges
                  where table_schema = 'public'
                    and table_name = 'silo_action_request_targets'
                    and column_name in ('was', 'becomes')
                    and grantee in ('authenticated', 'anon')
                    and privilege_type in ('INSERT', 'UPDATE'))
      then 'CRITICAL: a browser can write what a record held, so an undo can be forged'
    when exists (select 1 from information_schema.role_table_grants
                  where table_schema = 'public'
                    and table_name = 'silo_action_request_targets'
                    and grantee in ('authenticated', 'anon')
                    and privilege_type in ('UPDATE', 'DELETE'))
      then 'CRITICAL: a browser can rewrite or delete the record of what a card did'
    -- Settling still takes NOTHING but the card. Both earlier shapes gave a
    -- caller a way to assert the outcome instead of reporting it (review
    -- cycles 1 and 2 on 20261207060000).
    when to_regprocedure('public.silo_action_settle_record_write(uuid, text)') is not null
      then 'CRITICAL: silo_action_settle_record_write again lets its caller choose the value it settles against'
    when to_regprocedure('public.silo_action_settle_record_write(uuid, text, boolean)') is not null
      then 'CRITICAL: silo_action_settle_record_write again takes the outcome from its caller'
    -- An undo restores only what SILO recorded. Without this it is a way to
    -- write a value the workspace does not offer at all.
    when position('value_not_restorable' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_apply_record_write(uuid, text)')), '')) = 0
      then 'CRITICAL: an undo card is no longer held to the value SILO recorded, so it could write anything'
    -- An undo may only overwrite the value SILO itself wrote, as a CONDITION
    -- on the write: proposal happens earlier and anybody may move the record
    -- in between (review cycle 1 on 20261207180000).
    when position('and %I::text = $3' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_apply_record_write(uuid, text)')), '')) = 0
      then 'CRITICAL: an undo can overwrite a record somebody moved after the undo was proposed'
    -- An undo is settled done only where SILO's own record of what the record
    -- held says its guarded write matched. Without this, a record somebody
    -- moved back by hand is recorded as the undo's own work (review cycle 2 on
    -- 20261207193000).
    when position('v_target.was is not distinct from v_expected' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_settle_record_write(uuid)')), '')) = 0
      then 'CRITICAL: an undo that wrote nothing can be recorded as done'
    -- The approval covers every record on the card. The per-record loop is
    -- what makes "you may not move that one" a refusal rather than a card
    -- half carried out.
    when position('silo_action_request_targets' in coalesce(
           pg_get_functiondef(to_regprocedure('public.silo_action_approve(uuid, jsonb)')), '')) = 0
      then 'CRITICAL: silo_action_approve no longer checks the authority for every record on the card'
    when (select prosecdef from pg_proc
           where oid = to_regprocedure('public.silo_action_history(timestamptz, integer)'))
      then 'CRITICAL: silo_action_history is SECURITY DEFINER, so it could report another workspace'
    when has_function_privilege('anon', 'public.silo_action_history(timestamptz, integer)', 'execute')
      then 'CRITICAL: anon can read the action history'
    when has_function_privilege('anon', 'public.silo_action_undo(uuid)', 'execute')
      then 'CRITICAL: anon can propose an undo'
    when not has_function_privilege('authenticated', 'public.silo_action_history(timestamptz, integer)', 'execute')
      then 'BROKEN — the history cannot be read'
    else 'ok'
  end as silo_action_history_and_batches;

-- =============================================================================
-- FROZEN: new entries go in supabase/verify_v2_schema.d/, one file per change.
--
-- Every check above stays exactly where it is -- around ninety tests read THIS
-- file and assert their own check is present, and they keep passing untouched.
-- Nothing is appended here again: 15 of the 25 merges to 2026-12-07 did, and
-- an append at the end of a shared file is the one edit git cannot merge, so
-- every open PR had to be re-synced after every merge.
--
-- New checks go in ONE NEW FILE, e.g. supabase/verify_v2_schema.d/silo_action_history.sql,
-- same shape as the checks above, SELECT or WITH only.
--
-- What runs against production is unchanged: scripts/verify-schema-remote.mjs
-- (the daily deployment-drift-check) reads this file AND that directory, splits
-- the lot into statements and sends each on its own, as it always did.
--
-- A test asserting its own NEW check must read base + fragments, because this
-- file will never contain anything new again:
--
--     import { readSharedText } from '../lib/shared-file-fragments.mjs';
--     const verify = readSharedText('verify');
--
-- Conventions: supabase/verify_v2_schema.d/README.md
-- Why, measured:  scripts/lib/shared-file-fragments.mjs
-- Checked by:     scripts/check-shared-fragments.mjs
-- =============================================================================

