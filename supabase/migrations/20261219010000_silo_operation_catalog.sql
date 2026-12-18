-- The operation catalog (Beacon actions release, PR A).
--
-- silo_action_capabilities has been the list of the CARDS SILO can carry out.
-- It becomes the one list of everything a person does in SILO: read, prepare,
-- save, approve, send, post, reverse, schedule and monitor. Each row names
-- the service that already does the work, who may press it, its undo, and
-- where it is offered (the Beacon canvas, the SILO MCP connector, background
-- prep). The canvas, the MCP tool list and background prep are generated from
-- these rows, so the three hand-written lists stop disagreeing.
--
-- WHAT THIS DOES NOT CHANGE. `active` keeps exactly its meaning: a live card
-- capability. Every existing reader filters on it (silo-chat, silo-action-run,
-- silo-today-background, today-canvas, silo_action_authority_ok), and every
-- row this migration adds is active = false, so no new row can be proposed,
-- approved or run by any existing path. A CHECK pins that: only a row whose
-- catalog_state is 'card' may be active. Running the other rows is PR B's
-- runner, row by row.
--
-- THE RULES THE CHECKS HOLD (a DB test fails if one is broken):
--   * money, and every approve / post / reverse, is pressed by a person and
--     never by an agent (press = 'person_only');
--   * an agent runs nothing on its own except read, prepare and monitor;
--   * a money row names its gate, and no row's gate is one of the gates that
--     pass for nearly everyone (is_admin_user, is_admin, is_authenticated_user,
--     is_active_user) -- CLAUDE.md: never widen money or people authority;
--   * a gate names a real zero-argument boolean function in public (trigger).

-- 1. Columns ---------------------------------------------------------------

alter table public.silo_action_capabilities
  add column if not exists suite text,
  add column if not exists label text,
  add column if not exists verb text,
  add column if not exists phrases text[] not null default '{}',
  add column if not exists inputs jsonb not null default '{"type":"object"}'::jsonb,
  add column if not exists gate text,
  add column if not exists service_kind text,
  add column if not exists service_ref text,
  add column if not exists press text,
  add column if not exists undo text not null default 'none',
  add column if not exists exposure jsonb not null default '{"canvas":true,"mcp":true,"background":false}'::jsonb,
  add column if not exists catalog_state text not null default 'card',
  add column if not exists mcp_aliases text[] not null default '{}',
  add column if not exists money boolean not null default false,
  add column if not exists page_href text,
  add column if not exists safeguards text[] not null default '{}';

comment on column public.silo_action_capabilities.verb is
  'What the operation does: read, prepare, save, approve, send, post, reverse, schedule or monitor. 20261219010000.';
comment on column public.silo_action_capabilities.gate is
  'A zero-argument boolean function in public that says whether the CALLER may do this in the active workspace (e.g. can_manage_journal_entries). NULL = RLS on the record decides (and, for a card, the authority column). Never a gate that passes for nearly everyone. 20261219010000.';
comment on column public.silo_action_capabilities.service_kind is
  'How the work is done: record_write | connected_tool | runner (silo-action-run registry) | reviewed_field (a typed Beacon field handler) | rpc | edge (an edge function) | read (chat_run_readonly_query / a report) | none (no service yet). 20261219010000.';
comment on column public.silo_action_capabilities.press is
  'Who presses it: agent (read/prepare/monitor only, runs without a press), person (an agent may propose, a person presses), person_only (money, approve, post, reverse: an agent may prepare, only a person presses). 20261219010000.';
comment on column public.silo_action_capabilities.catalog_state is
  'card = a live card capability (the only state that may be active); canvas = done in place on the Beacon canvas by a typed native handler (v2/beacon-reviewed-fields.mjs, service_ref = its rule id); tool = works today through a read or an MCP tool, no card; page = works only on its own SILO page; new = no service yet. 20261219010000.';
comment on column public.silo_action_capabilities.mcp_aliases is
  'The SILO MCP tools that already do (part of) this operation. Every MCP tool other than the generic reads is an alias of exactly one row. 20261219010000.';
comment on column public.silo_action_capabilities.safeguards is
  'What must be true of the existing handler before this row may run from Beacon, MCP or background (e.g. a stale-status refusal). A row with any safeguard left can never be active: mapped is not working. 20261219010000.';
comment on column public.silo_action_capabilities.exposure is
  'Where it is offered: {"canvas": bool, "mcp": bool, "background": bool}. Data, so a workspace-wide switch is an update. 20261219010000.';

-- Declared rows judge their own gate. Inactive, so silo_action_authority_ok
-- never reaches the value (it refuses an inactive capability first); PR B
-- teaches it what catalog_gate means before any such row is switched on.
alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_authority_check;
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_authority_check
  check (authority = any (array['po_status', 'task_edit', 'local_only', 'payment_request_edit',
                                'connection_write', 'work_record_edit', 'affiliate_outreach',
                                'affiliate_message', 'catalog_gate']));

-- 2. The existing cards, described --------------------------------------------

update public.silo_action_capabilities c set
  suite = v.suite, label = v.label, verb = v.verb, phrases = v.phrases,
  service_kind = v.kind, service_ref = v.ref, press = 'person', undo = v.undo,
  mcp_aliases = v.aliases, page_href = v.href, catalog_state = 'card'
from (values
  ('call_connected_tool', 'Admin', 'Do something in a connected app', 'send', array['add this to the monday board'], 'connected_tool', 'silo-action-run', 'none', array[]::text[], null),
  ('create_silo_task', 'Tasks', 'Create a task', 'save', array['create task: chase the freight bill'], 'runner', 'create_silo_task', 'none', array['create_task'], '/v2/tasks.html'),
  ('create_tracker_issue', 'Tasks', 'Put a task in a tracker', 'send', array['put this in Linear'], 'runner', 'create_tracker_issue', 'none', array[]::text[], '/v2/tasks.html'),
  ('file_invoice_as_payment_request', 'AP', 'File an invoice as a payment request', 'prepare', array['file this invoice'], 'runner', 'file_invoice_as_payment_request', 'none', array[]::text[], '/v2/purchase_request.html'),
  ('send_affiliate_message', 'Affiliates', 'Send an affiliate a message', 'send', array['message Kaylee'], 'runner', 'send_affiliate_message', 'none', array[]::text[], '/v2/affiliates/index.html'),
  ('send_affiliate_outreach', 'Affiliates', 'Send creator outreach', 'send', array['email these creators'], 'runner', 'send_affiliate_outreach', 'none', array['claim_outreach_to_send', 'mark_outreach_sent'], '/v2/affiliates/index.html'),
  ('send_po_email', 'Purchasing', 'Email a PO to the factory', 'send', array['send PO 341 to the factory'], 'runner', 'send_po_email', 'none', array['po_emails_to_send', 'mark_po_email_sent'], '/v2/factories.html'),
  ('set_ad_idea_status', 'Marketing', 'Move an ad idea', 'save', array['kill that ad idea'], 'record_write', 'ad_ideas', 'revert', array[]::text[], '/v2/ad-studio.html'),
  ('set_booking_status', 'Purchasing', 'Move a freight booking', 'save', array['mark the booking confirmed'], 'record_write', 'shipment_bookings', 'revert', array[]::text[], '/v2/shipments.html'),
  ('set_concept_status', 'Product', 'Move a product concept', 'save', array['move the concept to sampling'], 'record_write', 'product_concepts', 'revert', array[]::text[], '/v3/product-workflow.html'),
  ('set_launch_priority', 'Launch', 'Set a launch''s priority', 'save', array['make the drop high priority'], 'record_write', 'launch_calendar', 'revert', array[]::text[], '/v2/launch-calendar.html'),
  ('set_launch_status', 'Launch', 'Move a launch', 'save', array['mark the drop ready'], 'record_write', 'launch_calendar', 'revert', array[]::text[], '/v2/launch-calendar.html'),
  ('set_marketing_item_priority', 'Marketing', 'Set a marketing item''s priority', 'save', array['make the email high priority'], 'record_write', 'launch_channel_items', 'revert', array[]::text[], '/v2/marketing-ops.html'),
  ('set_marketing_test_status', 'Marketing', 'Move a marketing test', 'save', array['stop that test'], 'record_write', 'marketing_tests', 'revert', array[]::text[], '/v2/marketing-ops.html'),
  ('set_payment_request_state', 'AP', 'Move a payment request', 'save', array['mark it needs info'], 'record_write', 'payment_requests', 'revert', array[]::text[], '/v2/request_manager.html'),
  ('set_po_status', 'Purchasing', 'Move a PO''s status', 'save', array['mark PO 341 as sent to factory'], 'record_write', 'po_headers', 'revert', array['set_po_status', 'po_status_options', 'purchase_orders_for_status'], '/v2/po-builder.html'),
  ('set_request_status', 'Mail', 'Move a mail item', 'save', array['mark that letter handled'], 'record_write', 'mail_items', 'revert', array[]::text[], '/v2/mailroom.html'),
  ('set_task_priority', 'Tasks', 'Set a task''s priority', 'save', array['make that task urgent'], 'record_write', 'launch_tasks', 'revert', array[]::text[], '/v2/tasks.html'),
  ('set_task_stage', 'Tasks', 'Move a task', 'save', array['move the task to done'], 'record_write', 'launch_tasks', 'revert', array[]::text[], '/v2/tasks.html')
) as v(capability, suite, label, verb, phrases, kind, ref, undo, aliases, href)
where c.capability = v.capability;

-- A card this migration does not know (another branch's) still gets a shape,
-- so the NOT NULLs below hold on any database.
update public.silo_action_capabilities set
  suite = coalesce(suite, 'Other'), label = coalesce(label, noun),
  verb = coalesce(verb, 'save'), press = coalesce(press, 'person'),
  service_kind = coalesce(service_kind, case when record_write is not null then 'record_write' else 'runner' end),
  service_ref = coalesce(service_ref, capability)
where suite is null or label is null or verb is null or press is null or service_kind is null;

-- 3. Every other operation, declared -------------------------------------------
--
-- Inactive. catalog_state says where each one works today. Columns:
-- key, suite, label, verb, phrases, service_kind, service_ref, press, undo,
-- state, money, gate, page, needs_connection, mcp_aliases, background.

insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection, active,
   suite, label, verb, phrases, service_kind, service_ref, press, undo, catalog_state,
   money, gate, page_href, mcp_aliases, exposure)
select v.k, left(lower(v.label), 60), 'catalog_gate', null, 'none', v.conn, false,
       v.suite, v.label, v.verb, v.phrases, v.kind, v.ref, v.press, v.undo, v.state,
       v.money, v.gate, v.href, v.aliases,
       jsonb_build_object('canvas', true, 'mcp', true, 'background', v.bg)
from (values
  -- Reads: they already work through Beacon and the MCP read tools.
  ('ask_question', 'Reporting', 'Ask a question or run a report', 'read', array['sales by SKU last quarter'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v3/report-builder.html', false, array['query', 'run_report', 'list_reports', 'describe_tables', 'how_to_use_silo'], true),
  ('read_connected_source', 'Admin', 'Read a connected source live', 'read', array['what does Klaviyo say for last week'], 'read', 'silo_api_windsor_connections', 'agent', 'none', 'tool', false, null, '/v2/integrations.html', true, array['list_connections', 'describe_connection', 'query_connection'], true),
  ('read_purchase_orders', 'Purchasing', 'Find late or open POs', 'read', array['which POs are late'], 'read', 'silo_today_next_steps', 'agent', 'none', 'tool', false, null, '/v2/po-report.html', false, array[]::text[], true),
  ('read_stock', 'Inventory', 'Stock position and runway', 'read', array['what is running out'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/inventory-overview.html', false, array[]::text[], true),
  ('read_sales', 'Sales', 'Sales today and against last year', 'read', array['how are sales today'], 'read', 'silo_today_pulses', 'agent', 'none', 'tool', false, null, '/v2/wow-report.html', false, array[]::text[], true),
  ('read_returns', 'Returns', 'Returns trend', 'read', array['are returns spiking'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/returns-overview.html', false, array[]::text[], true),
  ('read_tasks', 'Tasks', 'What is on my plate', 'read', array['what is assigned to me'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/tasks.html', false, array[]::text[], true),
  ('find_invoice', 'AP', 'Find a bill or invoice', 'read', array['did we get invoice 4471'], 'read', 'invoice-lookup', 'agent', 'none', 'tool', false, null, '/v2/request_manager.html', false, array[]::text[], true),
  ('read_bank', 'Banking', 'Bank balances and feed', 'read', array['cash today'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/cash-forecast.html', false, array[]::text[], true),
  ('read_close', 'Close', 'Month close status', 'read', array['is November closed'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/accounting-month-end.html', false, array[]::text[], true),
  ('read_attribution', 'Marketing', 'Attribution and ad results', 'read', array['which channel drove BFCM'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/silo-attribution.html', false, array[]::text[], true),
  ('read_affiliates', 'Affiliates', 'Affiliate program results', 'read', array['who is earning'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/affiliates/index.html', false, array[]::text[], true),
  ('action_history', 'Shared', 'What SILO did', 'read', array['what did SILO do today'], 'rpc', 'silo_action_history', 'agent', 'none', 'tool', false, null, '/v2/today.html', false, array[]::text[], false),
  -- Monitors.
  ('monitor_orders', 'Sales', 'Live orders', 'monitor', array['tell me when orders come in'], 'edge', 'shopify-order-webhook', 'agent', 'none', 'tool', false, null, '/v2/today.html', false, array[]::text[], true),
  ('watch_area', 'Today', 'Watch an area', 'monitor', array['watch returns'], 'rpc', 'silo_today_watch_start', 'person', 'revert', 'page', false, null, '/v2/today.html', false, array[]::text[], false),
  ('work_while_away', 'Today', 'Work while I am away', 'monitor', array['keep an eye on things while I am out'], 'rpc', 'silo_delegate_grant_start', 'person', 'revert', 'page', false, null, '/v2/today.html', false, array[]::text[], false),
  ('watch_vendor_mail', 'Purchasing', 'Watch my mail for vendor replies', 'monitor', array['tell me when the factory confirms'], 'none', null, 'person', 'revert', 'new', false, null, null, true, array[]::text[], false),
  -- Prepare.
  ('draft_po', 'Purchasing', 'Draft a PO', 'prepare', array['make a PO for 200 duffels from Cincor'], 'rpc', 'generate_next_po_name', 'person', 'none', 'page', false, null, '/v2/po-builder.html', false, array[]::text[], true),
  ('draft_pos_from_demand', 'Purchasing', 'Draft POs from the demand plan', 'prepare', array['reorder what is running out'], 'rpc', 'generate_next_po_name', 'person', 'none', 'page', false, null, '/v2/inventory.html', false, array[]::text[], true),
  ('po_from_concept', 'Purchasing', 'Turn an approved concept into a PO', 'prepare', array['make the PO for this concept'], 'rpc', 'generate_po_from_concept', 'person', 'none', 'page', false, null, '/v3/product-workflow.html', false, array[]::text[], true),
  ('draft_shipment_receipt', 'Purchasing', 'Draft a delivery against a PO', 'prepare', array['we got 400 units of PO 341'], 'rpc', 'silo_api_record_shipment_receipt', 'agent', 'none', 'tool', false, null, '/v2/shipments.html', false, array['pos_awaiting_receipt', 'po_lines_for_receiving', 'record_shipment_receipt'], true),
  ('suggest_restock', 'Inventory', 'Suggest a restock', 'prepare', array['what should I reorder'], 'read', 'chat_run_readonly_query', 'agent', 'none', 'tool', false, null, '/v2/inventory.html', false, array[]::text[], true),
  ('suggest_card_coding', 'Card coding', 'Suggest card coding', 'prepare', array['code last week''s Amex'], 'edge', 'card-categorize', 'agent', 'none', 'tool', false, 'can_manage_journal_entries', '/v2/transactions.html', false, array[]::text[], true),
  ('create_product_concept', 'Product', 'Create or update a product concept', 'prepare', array['make a concept for a leather bag'], 'runner', 'create_product_concept', 'person', 'none', 'tool', false, null, '/v3/product-workflow.html', false, array[]::text[], false),
  -- Save.
  ('book_shipment', 'Purchasing', 'Book or update a shipment', 'save', array['book the ocean freight for PO 341'], 'rpc', 'shipment_bookings', 'person', 'revert', 'page', false, null, '/v2/shipments.html', false, array[]::text[], false),
  ('fill_landed_cost', 'Purchasing', 'Fill cost on PO lines', 'save', array['fill cost on PO Cincor-K3'], 'rpc', 'landed_cost_draft_targets', 'person', 'revert', 'page', false, null, '/v2/po-costing.html', false, array[]::text[], false),
  ('edit_vendor', 'Purchasing', 'Edit a vendor', 'save', array['add a factory contact'], 'rpc', 'factories', 'person', 'revert', 'page', false, null, '/v2/factories.html', false, array[]::text[], false),
  ('tag_products', 'Inventory', 'Tag products', 'save', array['tag these as core'], 'rpc', 'product_tags', 'person', 'revert', 'page', false, null, '/v2/inventory.html', false, array[]::text[], false),
  ('transfer_stock', 'Inventory', 'Transfer stock between locations', 'save', array['move 50 units to store 3'], 'none', null, 'person', 'revert', 'new', false, null, null, false, array[]::text[], false),
  ('edit_launch', 'Launch', 'Edit a launch', 'save', array['move the drop to Friday'], 'rpc', 'launch_calendar', 'person', 'revert', 'page', false, null, '/v2/launch-calendar.html', false, array[]::text[], false),
  ('link_launch_listings', 'Launch', 'Link a launch to its listings', 'save', array['link the 8 matches'], 'rpc', 'silo_confirm_launch_listings', 'person', 'none', 'page', false, null, '/v2/today.html', false, array[]::text[], false),
  ('log_sample', 'Product', 'Log a sample', 'save', array['sample came in'], 'rpc', 'product_samples', 'person', 'revert', 'page', false, null, '/v2/products.html', false, array[]::text[], false),
  ('set_product_cost', 'Product', 'Set a product''s cost', 'save', array['cost of SKU X is 12 dollars'], 'rpc', 'set_product_cost', 'person', 'revert', 'page', false, null, '/v2/product-margin.html', false, array[]::text[], false),
  ('resolve_bank_exception', 'Banking', 'Resolve a bank feed exception', 'save', array['ignore that pending charge'], 'rpc', 'resolve_plaid_exception', 'person', 'none', 'page', false, 'is_exec_or_owner', '/v2/transactions.html', false, array[]::text[], false),
  ('schedule_item', 'Schedules', 'Add a prepaid or schedule item', 'save', array['amortize this over 12 months'], 'rpc', 'schedule_items', 'person', 'revert', 'page', false, 'can_manage_journal_entries', '/v2/schedules.html', false, array[]::text[], false),
  ('save_report', 'Reporting', 'Save a report', 'save', array['save this as a report'], 'rpc', 'silo_chat_saved_reports', 'person', 'none', 'page', false, null, '/v3/report-builder.html', false, array[]::text[], false),
  ('save_build', 'Artifacts', 'Save a private tracker, plan or what-if', 'save', array['make me a tracker for the drop'], 'rpc', 'beacon_private_trackers', 'person', 'none', 'page', false, null, '/v2/today.html', false, array[]::text[], false),
  ('invite_member', 'Admin', 'Invite, change or remove a member', 'save', array['invite Jon as admin'], 'rpc', 'create_org_invite', 'person', 'none', 'page', false, 'is_exec_or_owner', '/v2/settings-team.html', false, array[]::text[], false),
  ('connect_integration', 'Admin', 'Connect an integration', 'save', array['connect Shopify'], 'edge', 'integrations', 'person', 'none', 'page', false, null, '/v2/integrations.html', false, array[]::text[], false),
  ('connect_app', 'Admin', 'Connect an app and pick its write tools', 'save', array['connect Gmail'], 'rpc', 'silo_mcp_connection_save', 'person', 'none', 'page', false, null, '/v2/silo-chat.html', false, array[]::text[], false),
  ('manage_ai_keys', 'Admin', 'Revoke or pause an AI connector', 'save', array['revoke that key'], 'rpc', 'silo_api_revoke', 'person', 'none', 'page', false, 'is_exec_or_owner', '/v2/settings-connect-ai.html', false, array[]::text[], false),
  ('set_spend_caps', 'Admin', 'Set spend caps', 'save', array['cap AI spend at 50 dollars'], 'rpc', 'billing_usage_set', 'person', 'revert', 'page', false, 'is_exec_or_owner', '/v2/billing.html', false, array[]::text[], false),
  -- Schedule.
  ('schedule_report', 'Reporting', 'Email a report on a schedule', 'schedule', array['email this every Monday'], 'edge', 'report-email-deliver', 'person', 'revert', 'page', false, null, '/v3/dashboards.html', false, array[]::text[], false),
  ('recurring_review', 'Artifacts', 'Review something every week', 'schedule', array['every Monday 8am review cash'], 'rpc', 'beacon_review_schedule_save', 'person', 'revert', 'page', false, null, '/v2/today.html', false, array[]::text[], false),
  -- Approve (always a person).
  ('confirm_receiving', 'Purchasing', 'Confirm a delivery', 'approve', array['confirm the delivery'], 'rpc', 'silo_receiving_confirm_draft', 'person_only', 'none', 'page', false, null, '/v2/shipments.html', false, array[]::text[], false),
  ('approve_product_concept', 'Product', 'Approve a product concept', 'approve', array['approve the leather bag concept'], 'runner', 'approve_product_concept', 'person_only', 'none', 'tool', false, null, '/v3/product-workflow.html', false, array[]::text[], false),
  ('approve_customer_account', 'Sales', 'Approve a wholesale customer', 'approve', array['approve this wholesale customer'], 'rpc', 'approve_customer_account', 'person_only', 'none', 'page', false, 'is_owner_admin_of_active_company', '/v2/customers.html', false, array[]::text[], false),
  ('approve_seo_fix', 'SEO', 'Approve and publish an SEO fix', 'approve', array['publish the meta fix'], 'rpc', 'seo_task_publications', 'person_only', 'none', 'page', false, 'can_approve_seo_tasks', '/v2/seo-tasks.html', false, array[]::text[], false),
  ('accept_card_coding', 'Card coding', 'Accept coding and approve a card batch', 'approve', array['accept those'], 'rpc', 'approve_card_import_batch', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false, array[]::text[], false),
  ('approve_payment_request', 'AP', 'Approve a bill for payment', 'approve', array['approve the Cincor bill'], 'rpc', 'silo_today_approve_payment_request', 'person_only', 'none', 'page', true, 'current_user_can_manage_payment_requests', '/v2/request_manager.html', false, array[]::text[], false),
  ('approve_affiliate_payout', 'Affiliates', 'Approve a period and pay commissions', 'approve', array['pay November commissions'], 'rpc', 'affiliate_approve_period', 'person_only', 'none', 'page', true, 'can_approve_affiliate_commissions', '/v2/affiliates/index.html', false, array[]::text[], false),
  ('decide_comp_request', 'People', 'File or decide a comp request', 'approve', array['file a raise for Jon'], 'rpc', 'comp_adjustment_requests', 'person_only', 'none', 'page', true, 'current_user_can_manage_comp_requests', '/v2/comp-requests.html', false, array[]::text[], false),
  ('owner_pay_review', 'People', 'Owner pay review', 'approve', array['open the owner pay review'], 'rpc', 'owner_pay_review_save', 'person_only', 'none', 'page', true, 'is_exec_or_owner', '/v2/owner-pay-review.html', false, array[]::text[], false),
  -- Send.
  ('forward_bills', 'AP', 'Forward approved bills to bill pay', 'send', array['send the approved bills to Melio'], 'edge', 'payment-request-forward-melio', 'person_only', 'none', 'page', true, 'current_user_can_manage_payment_requests', '/v2/request_manager.html', false, array[]::text[], false),
  ('send_customer_invoice', 'AR', 'Create and send a customer invoice', 'send', array['invoice Acme 4,000 dollars'], 'edge', 'stripe-invoice', 'person_only', 'void', 'page', true, 'can_manage_client_invoices', '/v2/invoicing.html', true, array[]::text[], false),
  ('pause_ad', 'Marketing', 'Pause an ad', 'send', array['pause that ad'], 'none', null, 'person', 'none', 'new', false, null, null, true, array[]::text[], false),
  -- Post.
  ('mark_bill_paid', 'AP', 'Mark a bill paid', 'post', array['mark it paid'], 'rpc', 'payment_requests', 'person_only', 'revert', 'page', true, 'current_user_can_manage_payment_requests', '/v2/request_manager.html', false, array[]::text[], false),
  ('post_journal', 'GL', 'Post a journal to QuickBooks', 'post', array['post it to QuickBooks'], 'edge', 'quickbooks-post-journal', 'person_only', 'void', 'page', true, 'can_manage_journal_entries', '/v2/accounting-books.html', true, array[]::text[], false),
  ('make_discount_code', 'Affiliates', 'Make a discount code in the stores', 'post', array['make code ALBY10'], 'edge', 'affiliate-invite', 'person_only', 'none', 'tool', false, 'can_manage_affiliate_programs', '/v2/affiliates/index.html', true, array['affiliate_codes_to_create', 'mark_affiliate_code_created'], false),
  -- Reverse.
  ('undo_action', 'Shared', 'Undo what SILO did', 'reverse', array['undo that'], 'rpc', 'silo_action_undo', 'person_only', 'none', 'tool', false, null, '/v2/today.html', false, array[]::text[], false),
  ('void_journal', 'GL', 'Void a journal', 'reverse', array['void that entry'], 'rpc', 'void_journal_adjustment', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/accounting-books.html', false, array[]::text[], false),
  ('void_customer_invoice', 'AR', 'Void a customer invoice', 'reverse', array['void invoice 1042'], 'edge', 'stripe-invoice', 'person_only', 'none', 'page', true, 'can_manage_client_invoices', '/v2/invoicing.html', true, array[]::text[], false),
  ('refund_return', 'Returns', 'Refund a return', 'reverse', array['refund order 1234'], 'none', null, 'person_only', 'none', 'new', true, 'is_exec_or_owner', null, true, array[]::text[], false)
) as v(k, suite, label, verb, phrases, kind, ref, press, undo, state, money, gate, href, conn, aliases, bg)
on conflict (capability) do nothing;

-- Typed field edits done in place on the Beacon canvas (v2/beacon-reviewed-fields.mjs,
-- one rule per row, service_ref = the rule id). The rule holds the validator;
-- this row is what offers it. State 'canvas' only where the rule is on main;
-- the others still work on their own pages until their handler lands.
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection, active,
   suite, label, verb, phrases, service_kind, service_ref, press, undo, catalog_state,
   money, gate, page_href, mcp_aliases, exposure)
select v.k, left(lower(v.label), 60), 'catalog_gate', null, 'none', false, false,
       v.suite, v.label, 'save', '{}', 'reviewed_field', v.rule, 'person', 'revert', v.state,
       false, null, v.href, '{}', '{"canvas":true,"mcp":false,"background":false}'::jsonb
from (values
  ('field_task_due_date', 'Tasks', 'Change a task due date', 'task_due_date', 'canvas', '/v2/tasks.html'),
  ('field_factory_contact_phone', 'Purchasing', 'Change a factory contact phone', 'factory_contact_phone', 'canvas', '/v2/factories.html'),
  ('field_factory_address', 'Purchasing', 'Change a factory address', 'factory_address', 'page', '/v2/factories.html'),
  ('field_factory_country', 'Purchasing', 'Change a factory country', 'factory_country', 'page', '/v2/factories.html'),
  ('field_factory_short_code', 'Purchasing', 'Change a factory short code', 'factory_short_code', 'page', '/v2/factories.html'),
  ('field_factory_notes', 'Purchasing', 'Change factory notes', 'factory_notes', 'page', '/v2/factories.html'),
  ('field_factory_contact_name', 'Purchasing', 'Change a factory contact name', 'factory_contact_name', 'page', '/v2/factories.html'),
  ('field_factory_contact_email', 'Purchasing', 'Change a factory contact email', 'factory_contact_email', 'page', '/v2/factories.html'),
  ('field_factory_payment_terms', 'Purchasing', 'Change factory payment terms', 'factory_payment_terms', 'page', '/v2/factories.html'),
  ('field_factory_shipping_terms', 'Purchasing', 'Change factory shipping terms', 'factory_shipping_terms', 'page', '/v2/factories.html'),
  ('field_booking_mode', 'Purchasing', 'Change a shipment booking mode', 'booking_mode', 'page', '/v2/shipments.html'),
  ('field_booking_eta', 'Purchasing', 'Change a shipment booking ETA', 'booking_eta', 'page', '/v2/shipments.html'),
  ('field_booking_etd', 'Purchasing', 'Change a shipment booking ETD', 'booking_etd', 'page', '/v2/shipments.html'),
  ('field_booking_forwarder', 'Purchasing', 'Change a shipment booking forwarder', 'booking_forwarder', 'page', '/v2/shipments.html'),
  ('field_booking_container', 'Purchasing', 'Change a shipment booking container', 'booking_container', 'page', '/v2/shipments.html'),
  ('field_incoming_shipment_ship_date', 'Purchasing', 'Change an incoming shipment ship date', 'incoming_shipment_ship_date', 'page', '/v2/shipments.html'),
  ('field_incoming_shipment_eta', 'Purchasing', 'Change an incoming shipment ETA', 'incoming_shipment_eta', 'page', '/v2/shipments.html'),
  ('field_incoming_shipment_carrier', 'Purchasing', 'Change an incoming shipment carrier', 'incoming_shipment_carrier', 'page', '/v2/shipments.html'),
  ('field_incoming_shipment_notes', 'Purchasing', 'Change incoming shipment notes', 'incoming_shipment_notes', 'page', '/v2/shipments.html'),
  ('field_task_complete', 'Tasks', 'Complete a task', 'task_complete', 'page', '/v2/tasks.html'),
  ('field_task_reopen', 'Tasks', 'Reopen a task', 'task_reopen', 'page', '/v2/tasks.html'),
  ('field_task_priority', 'Tasks', 'Set a task priority in place', 'task_priority', 'page', '/v2/tasks.html'),
  ('field_launch_reschedule', 'Launch', 'Reschedule a launch', 'launch_reschedule', 'page', '/v2/launch-calendar.html'),
  ('field_launch_details', 'Launch', 'Edit launch details', 'launch_details', 'page', '/v2/launch-calendar.html'),
  ('field_launch_notes', 'Launch', 'Edit launch notes', 'launch_notes', 'page', '/v2/launch-calendar.html'),
  ('field_marketing_item_date', 'Marketing', 'Reschedule a marketing calendar item', 'marketing_item_date', 'page', '/v2/marketing-ops.html'),
  ('field_marketing_item_owner', 'Marketing', 'Edit a marketing calendar owner label', 'marketing_item_owner', 'page', '/v2/marketing-ops.html'),
  ('field_marketing_item_notes', 'Marketing', 'Edit marketing calendar notes', 'marketing_item_notes', 'page', '/v2/marketing-ops.html')
) as v(k, suite, label, rule, state, href)
on conflict (capability) do nothing;

-- Known safeguards owed before an existing handler is reused (found in review,
-- 2026-12-18). Data, so clearing one is an update with its proof.
update public.silo_action_capabilities c set safeguards = v.s
from (values
  ('confirm_receiving', array['refuse when the receiving draft changed after the person reviewed it']),
  ('send_customer_invoice', array['the Stripe refresh must refuse a status older than the one stored']),
  ('void_customer_invoice', array['the Stripe refresh must refuse a status older than the one stored']),
  ('approve_payment_request', array['one atomic transition that approves only the bill the person reviewed (amount, vendor, due date)']),
  ('pause_ad', array['decision pending: pausing ads from a card']),
  ('transfer_stock', array['decision pending: transfers as a SILO record', 'no service yet']),
  ('refund_return', array['no service yet']),
  ('watch_vendor_mail', array['no service yet'])
) as v(k, s)
where c.capability = v.k and cardinality(c.safeguards) = 0;

-- Another branch's migration that inserts a card the old way (no catalog
-- columns) must still apply: the columns default to an ordinary card's shape,
-- and the trigger below takes the label from the noun.
alter table public.silo_action_capabilities
  alter column suite set default 'Other',
  alter column verb set default 'save',
  alter column service_kind set default 'runner',
  alter column press set default 'person',
  alter column suite set not null,
  alter column label set not null,
  alter column verb set not null,
  alter column service_kind set not null,
  alter column press set not null;

-- 4. The rules, as checks ---------------------------------------------------

alter table public.silo_action_capabilities
  drop constraint if exists silo_operation_verb_check,
  drop constraint if exists silo_operation_kind_check,
  drop constraint if exists silo_operation_press_check,
  drop constraint if exists silo_operation_undo_check,
  drop constraint if exists silo_operation_state_check,
  drop constraint if exists silo_operation_active_is_card,
  drop constraint if exists silo_operation_safeguards_first,
  drop constraint if exists silo_operation_person_presses_money,
  drop constraint if exists silo_operation_agent_only_reads,
  drop constraint if exists silo_operation_money_names_gate,
  drop constraint if exists silo_operation_gate_not_broad,
  drop constraint if exists silo_operation_exposure_shape,
  drop constraint if exists silo_operation_page_href,
  drop constraint if exists silo_operation_label_len;

alter table public.silo_action_capabilities
  add constraint silo_operation_verb_check
    check (verb in ('read', 'prepare', 'save', 'approve', 'send', 'post', 'reverse', 'schedule', 'monitor')),
  add constraint silo_operation_kind_check
    check (service_kind in ('record_write', 'connected_tool', 'runner', 'reviewed_field', 'rpc', 'edge', 'read', 'none')),
  add constraint silo_operation_press_check
    check (press in ('agent', 'person', 'person_only')),
  add constraint silo_operation_undo_check
    check (undo in ('revert', 'void', 'none')),
  add constraint silo_operation_state_check
    check (catalog_state in ('card', 'canvas', 'tool', 'page', 'new')),
  -- Only a live card can be proposed, approved or run by today's paths.
  add constraint silo_operation_active_is_card
    check (not active or catalog_state = 'card'),
  -- Mapped is not working: a row that still owes a safeguard runs nowhere.
  add constraint silo_operation_safeguards_first
    check (not active or cardinality(safeguards) = 0),
  -- Money, approving, posting and reversing: a person presses, always.
  add constraint silo_operation_person_presses_money
    check (not (money or verb in ('approve', 'post', 'reverse')) or press = 'person_only'),
  -- An agent runs on its own only what changes nothing.
  add constraint silo_operation_agent_only_reads
    check (press <> 'agent' or verb in ('read', 'prepare', 'monitor')),
  add constraint silo_operation_money_names_gate
    check (not money or gate is not null),
  add constraint silo_operation_gate_not_broad
    check (gate is null or (gate ~ '^[a-z_][a-z0-9_]{0,62}$'
      and gate not in ('is_admin_user', 'is_admin', 'is_authenticated_user', 'is_active_user'))),
  add constraint silo_operation_exposure_shape
    check (jsonb_typeof(exposure) = 'object'
      and coalesce(jsonb_typeof(exposure -> 'canvas'), 'boolean') = 'boolean'
      and coalesce(jsonb_typeof(exposure -> 'mcp'), 'boolean') = 'boolean'
      and coalesce(jsonb_typeof(exposure -> 'background'), 'boolean') = 'boolean'),
  add constraint silo_operation_page_href
    check (page_href is null or page_href ~ '^/v[23]/[a-z0-9_./-]+\.html(\?[a-z0-9_=&-]*)?$'),
  add constraint silo_operation_label_len
    check (length(btrim(label)) between 1 and 80);

-- A gate must be a real zero-argument boolean function in public. A name is
-- data; this is what stops a typo becoming a gate nobody can pass -- or a
-- missing function becoming a refusal nobody can explain.
create or replace function public.silo_operation_gate_valid()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_fn regprocedure;
begin
  if new.label is null then new.label := left(new.noun, 80); end if;
  if new.gate is null then return new; end if;
  v_fn := to_regprocedure('public.' || quote_ident(new.gate) || '()');
  if v_fn is null then
    raise exception 'gate % is not a function public.%()', new.gate, new.gate using errcode = '22023';
  end if;
  if (select p.prorettype from pg_catalog.pg_proc p where p.oid = v_fn) <> 'pg_catalog.bool'::regtype then
    raise exception 'gate % does not return boolean', new.gate using errcode = '22023';
  end if;
  return new;
end
$fn$;

drop trigger if exists silo_operation_gate_valid on public.silo_action_capabilities;
create trigger silo_operation_gate_valid
  before insert or update of gate, label on public.silo_action_capabilities
  for each row execute function public.silo_operation_gate_valid();

-- The rows inserted above ran before the trigger existed: check them now.
do $chk$
declare r record;
begin
  for r in select capability, gate from public.silo_action_capabilities where gate is not null loop
    if to_regprocedure('public.' || quote_ident(r.gate) || '()') is null then
      raise exception 'operation % names gate % which does not exist', r.capability, r.gate;
    end if;
  end loop;
end
$chk$;

-- 5. Reading the catalog -------------------------------------------------------

-- The canvas and background read: every row offered on that surface, with
-- whether the CALLER passes its gate right now. INVOKER, so the gate runs as
-- the caller (every gate reads auth.uid() and the active workspace); a row
-- with no gate is judged on the record itself (RLS, and for a card its
-- authority) and reads as allowed here.
create or replace function public.silo_operation_catalog(p_surface text default 'canvas')
returns table (
  capability text, suite text, label text, verb text, phrases text[], inputs jsonb,
  service_kind text, press text, undo text, catalog_state text, money boolean,
  page_href text, needs_connection boolean, mcp_aliases text[], safeguards text[],
  allowed boolean, runnable boolean)
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  r record;
  v_ok boolean;
begin
  if p_surface not in ('canvas', 'mcp', 'background') then
    raise exception 'unknown surface %', p_surface using errcode = '22023';
  end if;
  for r in
    select c.* from public.silo_action_capabilities c
     where coalesce((c.exposure ->> p_surface)::boolean, false)
     order by c.suite, c.label
  loop
    v_ok := true;
    if r.gate is not null then
      -- The name passed the CHECK (an identifier) and the trigger (a real
      -- zero-argument boolean function), and is quoted again here.
      execute format('select coalesce(public.%I(), false)', r.gate) into v_ok;
    end if;
    capability := r.capability; suite := r.suite; label := r.label; verb := r.verb;
    phrases := r.phrases; inputs := r.inputs; service_kind := r.service_kind; press := r.press;
    undo := r.undo; catalog_state := r.catalog_state; money := r.money; page_href := r.page_href;
    needs_connection := r.needs_connection; mcp_aliases := r.mcp_aliases; safeguards := r.safeguards;
    allowed := coalesce(v_ok, false);
    -- Runs from the canvas today: a live card, an in-place handler or a read,
    -- nothing owed, and the caller passes the gate. Everything else opens its page.
    -- A read is run where it is asked (Ask SILO / the MCP query tools), so a
    -- 'tool' read counts as runnable on every surface (review of #1850).
    runnable := allowed and cardinality(r.safeguards) = 0
      and ((r.catalog_state = 'card' and r.active) or r.catalog_state = 'canvas' or (r.catalog_state = 'tool' and r.service_kind = 'read'));
    return next;
  end loop;
end
$fn$;

comment on function public.silo_operation_catalog(text) is
  'Every SILO operation offered on a surface (canvas | mcp | background), with whether the caller passes its gate now (allowed) and whether it runs in place today (runnable: a live card or canvas handler, no safeguard owed). INVOKER: gates run as the caller. Read-only. 20261219010000.';
revoke all on function public.silo_operation_catalog(text) from public, anon;
grant execute on function public.silo_operation_catalog(text) to authenticated;

-- The MCP connector's read. It tells a connected agent what SILO does and
-- which of its own tools already do each part, so the agent offers the SILO
-- page instead of saying it cannot. No per-person gate here: every tool still
-- checks its own scope and authority when called, and the catalog itself
-- holds nothing private (labels, verbs, page paths, tool names).
create or replace function public.silo_api_list_operations()
returns table (
  capability text, suite text, label text, verb text, phrases text[],
  press text, catalog_state text, money boolean, page_href text, mcp_aliases text[], safeguards text[])
language sql
stable
security definer
set search_path = ''
as $fn$
  select c.capability, c.suite, c.label, c.verb, c.phrases, c.press, c.catalog_state,
         c.money, c.page_href, c.mcp_aliases, c.safeguards
    from public.silo_action_capabilities c
   where coalesce((c.exposure ->> 'mcp')::boolean, false)
     and exists (select 1 from public.silo_api_grant())
   order by c.suite, c.label
$fn$;

comment on function public.silo_api_list_operations() is
  'The SILO MCP connector''s list_operations tool: every operation offered on MCP, its verb, who presses it, where it works today and which MCP tools already do it. Needs a live grant, no scope (it lists, it does nothing). On silo_api_path_allowed(). 20261219010000.';
revoke all on function public.silo_api_list_operations() from public, anon;
grant execute on function public.silo_api_list_operations() to authenticated, silo_integration;

-- The path gate admits only what it names. Re-stated from 20261128050000
-- with one path added.
create or replace function public.silo_api_path_allowed()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('request.path', true), '') in (
    '/rpc/silo_api_run_report', '/rpc/silo_api_list_reports',
    '/rpc/silo_api_describe_tables', '/rpc/silo_api_query',
    '/rpc/silo_api_windsor_connections',
    '/rpc/silo_api_create_task',
    '/rpc/silo_api_scopes',
    '/rpc/silo_api_claim_outreach',
    '/rpc/silo_api_mark_outreach_sent',
    '/rpc/silo_api_codes_to_create',
    '/rpc/silo_api_mark_code_created',
    '/rpc/silo_api_connect',
    '/rpc/silo_api_record_failure',
    '/rpc/silo_api_pos_awaiting_receipt',
    '/rpc/silo_api_po_lines_for_receiving',
    '/rpc/silo_api_record_shipment_receipt',
    '/rpc/silo_api_po_status_options',
    '/rpc/silo_api_pos_for_status',
    '/rpc/silo_api_set_po_status',
    '/rpc/silo_api_po_emails_to_send',
    '/rpc/silo_api_mark_po_email_sent',
    '/rpc/silo_api_list_operations')
$$;

notify pgrst, 'reload schema';
