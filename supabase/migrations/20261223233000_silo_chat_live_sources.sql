-- What SILO is reading, while it reads it.
--
-- A deferred question (20260928140000) is silent until its answer is stored,
-- so the page could only say "Checking sources". This adds the two things
-- missing for it to name them truthfully:
--
--   1. silo_chat_schema_catalog.label: what a person calls a relation. Data,
--      beside its description. Several relations may share one label; a relation
--      with none is shown as other SILO records, never by its table name.
--   2. silo_chat_progress: one row per question being answered, written by
--      silo-chat AS THE ASKER when a read starts and when it ends, removed when
--      the answer is done. It holds labels, states and times: no SQL, no rows,
--      no table names. The finished list travels in the answer itself.
--
-- Access: the asker only, in the company they asked in. Re-runnable.

alter table public.silo_chat_schema_catalog add column if not exists label text;
comment on column public.silo_chat_schema_catalog.label is
  'What a person calls this source, shown while SILO reads it and under its answer. Null: shown as other SILO records.';

update public.silo_chat_schema_catalog c
   set label = v.label
  from (values
    ('payment_requests', 'Bills and payment requests'), ('payment_requests_v', 'Bills and payment requests'),
    ('payment_request_activity', 'Bill history'), ('payment_request_activity_v', 'Bill history'),
    ('payment_request_files', 'Bill attachments'),
    ('po_headers', 'Purchase orders'), ('po_lines', 'Purchase orders'), ('v_po_header_summary', 'Purchase orders'),
    ('v_po_costing_summary', 'Purchase order costs'), ('po_status_options', 'Purchase orders'), ('po_status_history', 'Purchase order history'),
    ('po_vendor_emails', 'Vendor emails'), ('factories', 'Vendors'), ('product_lead_time_v', 'Lead times'),
    ('v_po_incoming_summary', 'Incoming stock'), ('v_po_incoming_lines', 'Incoming stock'), ('v_po_arrival', 'Incoming stock'),
    ('incoming_shipments', 'Shipments'), ('incoming_shipment_lines', 'Shipments'), ('incoming_shipment_drafts', 'Shipments'),
    ('v_po_shipment_lines', 'Shipments'), ('v_shipment_booking_summary', 'Shipment bookings'), ('shipment_bookings', 'Shipment bookings'),
    ('inventory_on_hand', 'Inventory'), ('inventory_on_hand_current_v', 'Inventory'), ('inventory_workboard_v', 'Inventory'),
    ('reorder_plan_v', 'Reorder plan'), ('demand_coverage_by_type_v', 'Stock coverage'),
    ('products_master', 'Products'), ('silo_product_day_v', 'Product sales'), ('locations', 'Locations'),
    ('sales_by_day', 'Sales history'), ('silo_sales_day_v', 'Sales history'), ('sales_by_product_title_daily_v', 'Sales history'),
    ('sales_monthly_product_type_rollup_v', 'Sales history'), ('sales_velocity_by_sku_location_v', 'Sales history'),
    ('sales_sku_location_rollup_v', 'Sales history'), ('sales_by_day_verification_v', 'Sales history'),
    ('silo_orders_day_v', 'Orders'), ('shopify_orders', 'Orders'), ('shopify_orders_v', 'Orders'), ('shopify_order_lines', 'Orders'),
    ('shopify_draft_orders', 'Draft orders'), ('shopify_sessions_daily', 'Store visits'),
    ('shopify_discount_codes_daily', 'Discount codes'), ('shopify_collections', 'Collections'),
    ('shopify_collection_products', 'Collections'), ('shopify_collection_skus_v', 'Collections'),
    ('redo_returns', 'Returns'), ('redo_return_items', 'Returns'),
    ('marketing_kpis_daily', 'Ad spend'), ('marketing_campaign_summary_v', 'Ad spend'), ('marketing_daily_totals_v', 'Ad spend'),
    ('marketing_facts_daily_v', 'Ad spend'), ('connected_source_metrics_daily_v', 'Marketing results'),
    ('meta_ad_performance_daily', 'Ad results'), ('meta_ad_performance_v', 'Ad results'), ('meta_ad_creatives', 'Ad creative'),
    ('ad_ideas', 'Ad ideas'), ('redo_marketing_daily', 'Email and SMS results'), ('redo_marketing_daily_v', 'Email and SMS results'),
    ('silo_attribution_ledger_v', 'Attribution'), ('shopify_attribution_days', 'Attribution'),
    ('launch_calendar', 'Launches'), ('launch_channel_items', 'Launch marketing'), ('launch_product_readiness', 'Launch products'),
    ('launch_product_readiness_v', 'Launch products'), ('launch_stock_readiness_v', 'Launch stock'), ('launch_product_actuals_v', 'Launch sales'),
    ('launch_tasks', 'Tasks'), ('tasks_v', 'Tasks'), ('calendar_events_v', 'Calendar'), ('mail_items_v', 'Mail log'),
    ('affiliates', 'Affiliates'), ('affiliate_programs', 'Affiliates'), ('affiliate_codes', 'Affiliate codes'),
    ('affiliate_attributions', 'Affiliate orders'), ('affiliate_performance_v', 'Affiliate orders'),
    ('affiliate_commission_ledger', 'Affiliate commissions'), ('affiliate_balances_v', 'Affiliate commissions'),
    ('affiliate_outreach_drafts', 'Affiliate outreach'), ('affiliate_prospects', 'Affiliate prospects'),
    ('bank_account_balances_v', 'Bank balances'), ('cash_forecast_items', 'Cash forecast'),
    ('card_transactions', 'Card transactions'), ('card_transactions_v', 'Card transactions'),
    ('journal_adjustments_v', 'Journal entries'), ('accounting_journal_lines_v', 'Journal entries'),
    ('accounting_journal_sources_v', 'Journal entries'), ('accounting_journal_register', 'Journal entries'),
    ('accounting_ledger_v', 'General ledger'), ('quickbooks_report_runs', 'QuickBooks reports'),
    ('quickbooks_accounts', 'Chart of accounts'), ('quickbooks_balance_check_months_v', 'QuickBooks balance checks'),
    ('quickbooks_ledger_mirror_periods', 'QuickBooks ledger'),
    ('stripe_invoices', 'Customer invoices'), ('stripe_invoice_customers', 'Customers'),
    ('customer_accounts', 'Customers'), ('customer_accounts_v', 'Customers'),
    ('profiles', 'Team'), ('entity_memberships', 'Team'), ('company_settings', 'Workspace settings'),
    ('silo_feed_health_v', 'Data updates'), ('data_connections_v', 'Connections'),
    ('search_console_site_daily', 'Search traffic'), ('search_console_page_daily', 'Search traffic'),
    ('search_console_query_daily', 'Search traffic'), ('search_console_query_rollup_v', 'Search traffic'),
    ('search_console_query_rollup_28d_v', 'Search traffic'), ('shopify_landing_pages_daily', 'Store visits'),
    ('klaviyo_flow_daily_v', 'Email and SMS results'), ('klaviyo_message_performance_v', 'Email and SMS results'),
    ('klaviyo_performance_daily', 'Email and SMS results'), ('buy_plan_v', 'Buy plan'), ('buy_plan_titles_v', 'Buy plan'),
    ('buy_plan_sizes_v', 'Buy plan'), ('buy_plan_locations_v', 'Buy plan'), ('revenue_projections', 'Sales projections'),
    ('product_samples_v', 'Samples'), ('product_samples', 'Samples'), ('v_product_sample_summary', 'Samples'),
    ('product_concepts_v', 'Product concepts'), ('product_concepts', 'Product concepts'), ('product_studio_concepts_v', 'Product concepts'),
    ('shopify_customers', 'Customers'), ('shopify_customer_metrics_daily', 'Customers'), ('seo_tasks_v', 'SEO work'),
    ('report_email_schedules_v', 'Scheduled reports')
  ) as v(relname, label)
 where c.relname = v.relname and c.label is distinct from v.label;

create table if not exists public.silo_chat_progress (
  request_id uuid primary key,
  company_entity_id uuid references public.entities(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sources jsonb not null default '[]'::jsonb
    check (jsonb_typeof(sources) = 'array' and jsonb_array_length(sources) <= 40 and length(sources::text) <= 12000),
  updated_at timestamptz not null default now()
);

alter table public.silo_chat_progress enable row level security;

drop policy if exists silo_chat_progress_own on public.silo_chat_progress;
create policy silo_chat_progress_own on public.silo_chat_progress
  for all to authenticated
  using (created_by = (select auth.uid()) and company_entity_id = (select public.active_company_id()))
  with check (created_by = (select auth.uid()) and company_entity_id = (select public.active_company_id()));

select public.attach_stamp_company_entity_id_triggers();

revoke all on public.silo_chat_progress from public, anon, authenticated;
grant select, insert, update, delete on public.silo_chat_progress to authenticated;

comment on table public.silo_chat_progress is
  'The sources SILO is reading for a question it is still answering: labels and states only, one row per question, readable only by the asker, removed when the answer is done.';

select public.refresh_chat_schema_catalog();
update public.silo_chat_schema_catalog
   set is_hidden = true, description = 'Internal: the sources of a question still being answered. Not business data.'
 where relname = 'silo_chat_progress';
