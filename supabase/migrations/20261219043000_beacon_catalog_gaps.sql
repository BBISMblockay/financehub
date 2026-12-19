-- Beacon tool-up (2026-12-19): the actions SILO's pages can do that the
-- operation catalog did not list (gap sweep of every page save at 13c2ad2),
-- the rows whose service named a table or a helper, and the field edits the
-- canvas already runs.
--
-- Nothing here switches anything on. Every new row is active = false, so no
-- existing path can propose, approve or run it (silo_operation_active_is_card
-- also pins that only a card may be active, and silo_operation_service_valid
-- re-checks the service when one is). A row is switched on only after its
-- table's live policy is read, row by row. Money, people and the books are
-- person_only with their narrow gate (the table CHECKs refuse anything else).
--
-- service_kind 'record_write' + a table = the page saves that table directly
-- (PostgREST under the person's RLS); 'rpc' / 'edge' = the named function.
-- 'none' = setup that stays on its own settings page.

-- 1. New rows -----------------------------------------------------------------
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection, active,
   suite, label, verb, phrases, service_kind, service_ref, press, undo, catalog_state,
   money, gate, page_href, mcp_aliases, exposure)
select v.k, left(lower(v.label), 60), 'catalog_gate',
       case when v.kind = 'record_write' then v.ref end, 'none', v.conn, false,
       v.suite, v.label, v.verb, v.phrases, v.kind, v.ref, v.press, v.undo, v.state,
       v.money, v.gate, v.href, '{}'::text[],
       jsonb_build_object('canvas', true, 'mcp', v.kind <> 'none', 'background', false)
from (values
  ('create_ad_idea', 'Marketing', 'Create an ad idea', 'save', array['add an ad idea for the new hat'], 'record_write', 'ad_ideas', 'person', 'none', 'page', false, null, '/v2/ad-studio.html', false),
  ('edit_ad_idea', 'Marketing', 'Edit an ad idea', 'save', array['set the testing element to the hook'], 'record_write', 'ad_ideas', 'person', 'revert', 'page', false, null, '/v2/ad-studio.html', false),
  ('link_ad_idea_live_ads', 'Marketing', 'Link an ad idea to its live ads', 'save', array['link that idea to the two Meta ads'], 'record_write', 'ad_ideas', 'person', 'revert', 'page', false, null, '/v2/ad-studio.html', false),
  ('delete_ad_idea', 'Marketing', 'Delete an ad idea', 'save', array['delete that ad idea'], 'record_write', 'ad_ideas', 'person', 'none', 'page', false, null, '/v2/ad-studio.html', false),
  ('create_marketing_item', 'Marketing', 'Create a marketing calendar item', 'save', array['add an email for Friday'], 'record_write', 'launch_channel_items', 'person', 'none', 'page', false, null, '/v2/marketing-ops.html', false),
  ('delete_marketing_item', 'Marketing', 'Delete a marketing calendar item', 'save', array['drop that SMS'], 'record_write', 'launch_channel_items', 'person', 'none', 'page', false, null, '/v2/marketing-ops.html', false),
  ('link_launch_systems', 'Marketing', 'Link a launch to its marketing systems', 'save', array['link the drop to the Klaviyo flow'], 'record_write', 'launch_system_links', 'person', 'revert', 'page', false, null, '/v2/marketing-overview.html', false),
  ('edit_live_session', 'Marketing', 'Create or edit a live session', 'save', array['schedule a live for Thursday'], 'record_write', 'live_sessions', 'person', 'revert', 'page', false, null, '/v2/live-schedule.html', false),
  ('edit_calendar_event', 'Marketing', 'Create or edit a calendar event', 'save', array['add the trade show to the calendar'], 'record_write', 'calendar_events', 'person', 'revert', 'page', false, null, '/v2/calendar.html', false),
  ('edit_wow_entry', 'Marketing', 'Edit a weekly marketing report entry', 'save', array['note the promo in this week''s report'], 'record_write', 'wow_report_entries', 'person', 'revert', 'page', false, null, '/v2/wow-report.html', false),
  ('create_launch', 'Launch', 'Create a launch', 'save', array['add a launch for the spring drop'], 'record_write', 'launch_calendar', 'person', 'none', 'page', false, null, '/v2/launch-calendar.html', false),
  ('archive_launch', 'Launch', 'Archive a launch', 'save', array['archive the fall drop'], 'record_write', 'launch_calendar', 'person', 'revert', 'canvas', false, null, '/v2/launch-calendar.html', false),
  ('delete_empty_launch', 'Launch', 'Delete an empty launch', 'save', array['delete that empty launch'], 'rpc', 'delete_launch_if_empty', 'person', 'none', 'page', false, null, '/v2/launch-calendar.html', false),
  ('edit_launch_asset', 'Launch', 'Attach or edit a launch asset', 'save', array['attach the lookbook to the drop'], 'record_write', 'launch_assets', 'person', 'revert', 'page', false, null, '/v2/launch-calendar.html', false),
  ('comment_on_launch', 'Launch', 'Comment on a launch', 'save', array['note on the drop that photos are late'], 'record_write', 'launch_comments', 'person', 'none', 'page', false, null, '/v2/launch-calendar.html', false),
  ('edit_launch_readiness', 'Launch', 'Set a product''s readiness on a launch', 'save', array['mark the hat ready for the drop'], 'record_write', 'launch_product_readiness', 'person', 'revert', 'page', false, null, '/v2/launch-calendar.html', false),
  ('edit_task', 'Tasks', 'Edit a task''s title, description or assignee', 'save', array['give the freight task to Jon'], 'record_write', 'launch_tasks', 'person', 'revert', 'page', false, null, '/v2/tasks.html', false),
  ('delete_task', 'Tasks', 'Delete a task', 'save', array['delete that task'], 'record_write', 'launch_tasks', 'person', 'none', 'page', false, null, '/v2/tasks.html', false),
  ('reorder_tasks', 'Tasks', 'Reorder tasks', 'save', array['put the freight task first'], 'record_write', 'launch_tasks', 'person', 'revert', 'page', false, null, '/v2/tasks.html', false),
  ('edit_po_lines', 'Purchasing', 'Change a PO''s lines, quantities or costs', 'save', array['add 24 XL to PO 341'], 'record_write', 'po_lines', 'person', 'revert', 'page', false, null, '/v2/po-builder.html', false),
  ('delete_draft_po', 'Purchasing', 'Delete a draft PO', 'save', array['delete that draft PO'], 'record_write', 'po_headers', 'person', 'none', 'page', false, null, '/v2/po-builder.html', false),
  ('set_po_arrival', 'Purchasing', 'Change a PO''s expected arrival', 'save', array['PO 341 now lands March 3'], 'record_write', 'po_headers', 'person', 'revert', 'canvas', false, null, '/v2/po-builder.html', false),
  ('draft_po_one_line', 'Purchasing', 'Draft a one-line catalog PO', 'prepare', array['order 200 of SKU TEE-XL from Cincor'], 'rpc', 'beacon_save_catalog_po_draft', 'person', 'none', 'canvas', false, null, '/v2/po-builder.html', false),
  ('edit_factory_record', 'Purchasing', 'Create or delete a factory', 'save', array['add a new factory'], 'record_write', 'factories', 'person', 'none', 'page', false, null, '/v2/factories.html', false),
  ('queue_po_email', 'Purchasing', 'Draft, queue or take back a PO email', 'save', array['queue the PO email for Cincor'], 'record_write', 'po_vendor_emails', 'person', 'revert', 'page', false, null, '/v2/factories.html', false),
  ('edit_incoming_shipment', 'Purchasing', 'Create or delete an incoming shipment', 'save', array['add a shipment for PO 341'], 'record_write', 'incoming_shipments', 'person', 'none', 'page', false, null, '/v2/shipments.html', false),
  ('edit_shipment_lines', 'Purchasing', 'Add, edit or remove shipment lines', 'save', array['put 200 hats on that shipment'], 'record_write', 'incoming_shipment_lines', 'person', 'revert', 'page', false, null, '/v2/shipments.html', false),
  ('delete_booking', 'Purchasing', 'Delete a freight booking', 'save', array['delete that booking'], 'record_write', 'shipment_bookings', 'person', 'none', 'page', false, null, '/v2/shipments.html', false),
  ('reject_receiving_draft', 'Purchasing', 'Reject a drafted delivery', 'save', array['reject that delivery draft'], 'rpc', 'silo_receiving_reject_draft', 'person', 'none', 'page', false, null, '/v2/shipments.html', false),
  ('capture_landed_cost_bill', 'Purchasing', 'Capture a landed cost bill', 'save', array['log the freight bill for PO 341'], 'record_write', 'landed_cost_bills', 'person', 'none', 'page', false, null, '/v2/po-costing.html', false),
  ('allocate_landed_cost', 'Purchasing', 'Allocate a landed cost bill across PO lines', 'post', array['spread the freight bill over PO 341'], 'rpc', 'silo_allocate_landed_cost_bill', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/po-costing.html', false),
  ('edit_po_costing', 'Purchasing', 'Edit PO costing lines', 'save', array['set duty on PO 341 to 12 percent'], 'record_write', 'po_costing_lines', 'person', 'revert', 'page', false, null, '/v2/po-costing.html', false),
  ('setup_po_steps', 'Purchasing', 'Set up PO status steps', 'save', array['add a QC step to POs'], 'rpc', 'po_status_options_ensure', 'person', 'none', 'page', false, null, '/v2/settings-company.html', false),
  ('edit_buy_plan', 'Purchasing', 'Change buy or demand plan settings', 'save', array['leave the hat out of the buy plan'], 'record_write', 'buy_plan_settings', 'person', 'revert', 'page', false, null, '/v2/inventory.html', false),
  ('edit_sample', 'Product', 'Edit a sample or add a sample note', 'save', array['note the sample stitching is off'], 'record_write', 'product_samples', 'person', 'revert', 'page', false, null, '/v2/products.html', false),
  ('link_sample_tracker', 'Product', 'Link a sample to a tracker row', 'save', array['link that sample to the hat row'], 'record_write', 'product_sample_tracker_links', 'person', 'revert', 'page', false, null, '/v2/products.html', false),
  ('notify_sample', 'Product', 'Tell someone about a sample', 'send', array['tell Jon the sample is in'], 'edge', 'sample-notify', 'person', 'none', 'page', false, null, '/v2/products.html', false),
  ('edit_product_tracker', 'Product', 'Create, edit or delete a product tracker row', 'save', array['add the hat to the tracker'], 'record_write', 'product_tracker', 'person', 'revert', 'page', false, null, '/v2/products.html', false),
  ('edit_product_master', 'Product', 'Edit a product record', 'save', array['change the hat''s title'], 'record_write', 'products_master', 'person', 'revert', 'page', false, null, '/v2/products.html', false),
  ('set_concept_image', 'Product', 'Set a concept''s image', 'save', array['use this picture for the concept'], 'record_write', 'product_concepts', 'person', 'revert', 'page', false, null, '/v3/product-workflow.html', false),
  ('edit_payment_request', 'AP', 'Edit a payment request', 'save', array['change the due date on the Cincor bill'], 'record_write', 'payment_requests', 'person_only', 'revert', 'page', true, 'current_user_can_manage_payment_requests', '/v2/request_manager.html', false),
  ('attach_payment_request_file', 'AP', 'Attach or remove a file on a payment request', 'save', array['attach this invoice to the Cincor bill'], 'record_write', 'payment_request_files', 'person', 'none', 'page', false, null, '/v2/request_manager.html', false),
  ('note_payment_request', 'AP', 'Add a note to a payment request', 'save', array['note that the vendor called'], 'record_write', 'payment_request_activity', 'person', 'none', 'page', false, null, '/v2/request_manager.html', false),
  ('notify_payment_request', 'AP', 'Tell the approver or submitter', 'send', array['tell the approver it is waiting'], 'edge', 'payment-request-notify', 'person', 'none', 'page', false, null, '/v2/request_manager.html', false),
  ('create_mail_item', 'Mail', 'Log a mail item', 'save', array['log a letter from the IRS'], 'record_write', 'mail_items', 'person', 'none', 'page', false, null, '/v2/mail-intake.html', false),
  ('edit_mail_item', 'Mail', 'Edit a mail item, attach a file or add a note', 'save', array['attach the scan to that letter'], 'record_write', 'mail_items', 'person', 'revert', 'page', false, null, '/v2/mailroom.html', false),
  ('notify_mail_item', 'Mail', 'Tell a mail item''s owner', 'send', array['tell Jon his letter came'], 'edge', 'mail-item-notify', 'person', 'none', 'page', false, null, '/v2/mailroom.html', false),
  ('set_bill_pay_forwarding', 'AP', 'Turn bill pay forwarding on or off', 'save', array['stop forwarding bills'], 'rpc', 'set_bill_pay_forwarding', 'person_only', 'revert', 'page', true, 'current_user_can_manage_payment_requests', '/v2/settings-company.html', false),
  ('draft_customer_invoice', 'AR', 'Draft a customer invoice', 'prepare', array['draft an invoice for Acme'], 'edge', 'stripe-invoice', 'person_only', 'void', 'canvas', true, 'can_manage_client_invoices', '/v2/invoicing.html', true),
  ('create_invoice_customer', 'AR', 'Add an invoicing customer', 'save', array['add Acme as a customer'], 'edge', 'stripe-invoice', 'person_only', 'none', 'page', true, 'can_manage_client_invoices', '/v2/invoicing.html', true),
  ('finalize_customer_invoice', 'AR', 'Finalize or mark an invoice uncollectible', 'post', array['finalize invoice 1042'], 'edge', 'stripe-invoice', 'person_only', 'void', 'page', true, 'can_manage_client_invoices', '/v2/invoicing.html', true),
  ('apply_card_coding', 'Card coding', 'Accept, apply or dismiss coding suggestions', 'post', array['accept the Amex coding'], 'rpc', 'apply_card_coding', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('edit_card_rule', 'Card coding', 'Create, edit or delete a coding rule', 'save', array['always code Uber to travel'], 'record_write', 'card_coding_rules', 'person_only', 'revert', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('edit_card_batch', 'Card coding', 'Create, delete or reopen a card import batch', 'reverse', array['reopen last week''s Amex batch'], 'rpc', 'reopen_card_import_batch', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('edit_card_source', 'Card coding', 'Add, edit or remove a card source', 'save', array['add the new Amex'], 'record_write', 'card_sources', 'person_only', 'revert', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('split_card_transaction', 'Card coding', 'Split a card transaction', 'post', array['split that charge 50/50'], 'rpc', 'set_card_transaction_splits', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('reclass_card_transaction', 'Card coding', 'Reclass a card transaction', 'post', array['move that charge to shipping'], 'rpc', 'stage_card_transaction_reclass', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('link_card_payment', 'Card coding', 'Link or unlink a card payment match', 'post', array['match that payment to the Amex'], 'rpc', 'link_card_payment_match', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('void_card_posting', 'Card coding', 'Void a card posting', 'reverse', array['void that posting'], 'rpc', 'void_card_posting', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/transactions.html', false),
  ('configure_bank_account', 'Banking', 'Configure a bank account or import days', 'save', array['import last week for the checking account'], 'rpc', 'configure_plaid_account', 'person_only', 'none', 'page', true, 'is_exec_or_owner', '/v2/transactions.html', false),
  ('draft_journal', 'GL', 'Draft, edit or delete a journal entry', 'save', array['draft a journal moving 500 to rent'], 'record_write', 'journal_adjustments', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/accounting-books.html', false),
  ('approve_journal', 'GL', 'Approve or reopen a journal entry', 'approve', array['approve that journal'], 'rpc', 'approve_journal_adjustment', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/accounting-books.html', false),
  ('accept_opening_balances', 'GL', 'Accept opening balances', 'approve', array['accept the opening balances'], 'rpc', 'accept_accounting_opening_balances', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/accounting-books.html', false),
  ('edit_account_map', 'GL', 'Edit the account or location map', 'save', array['map Shopify sales to 4000'], 'record_write', 'accounting_coa_map', 'person_only', 'revert', 'page', true, 'can_manage_journal_entries', '/v2/accounting-export.html', false),
  ('edit_fixed_asset', 'GL', 'Add or edit a fixed asset', 'save', array['add the new forklift'], 'record_write', 'fixed_assets', 'person_only', 'revert', 'page', true, 'can_manage_journal_entries', '/v2/fixed-assets.html', false),
  ('link_schedule_transaction', 'Schedules', 'Link or exclude a transaction on a schedule item', 'save', array['link that charge to the insurance prepaid'], 'record_write', 'schedule_item_transactions', 'person_only', 'revert', 'page', true, 'can_manage_journal_entries', '/v2/schedules.html', false),
  ('edit_cash_forecast', 'Cash', 'Add or edit a cash forecast item', 'save', array['add a 20k tax payment in April'], 'record_write', 'cash_forecast_items', 'person', 'revert', 'page', false, null, '/v2/cash-forecast.html', false),
  ('edit_revenue_projection', 'Planning', 'Edit, delete or draft a revenue projection', 'save', array['raise March projection 10 percent'], 'record_write', 'revenue_projections', 'person', 'revert', 'page', false, null, '/v2/projections.html', false),
  ('reset_ledger', 'GL', 'Archive the QuickBooks ledger or restart posting', 'reverse', array['restart posting'], 'rpc', 'silo_ledger_resync_posting_start', 'person_only', 'none', 'page', true, 'can_manage_journal_entries', '/v2/accounting-books.html', false),
  ('edit_affiliate_program', 'Affiliates', 'Create or edit a program and its managers', 'save', array['make a spring creator program'], 'record_write', 'affiliate_programs', 'person', 'revert', 'page', false, null, '/v2/affiliates/index.html', false),
  ('add_affiliate_person', 'Affiliates', 'Add a person or a prospect to a program', 'save', array['add Kaylee to the program'], 'rpc', 'affiliate_add_to_program', 'person', 'none', 'page', false, null, '/v2/affiliates/index.html', false),
  ('create_affiliate_link', 'Affiliates', 'Create a code record or a link', 'save', array['make a link for Kaylee'], 'record_write', 'affiliate_links', 'person', 'none', 'page', false, null, '/v2/affiliates/index.html', false),
  ('edit_outreach_draft', 'Affiliates', 'Create, edit or delete an outreach batch or draft', 'save', array['draft outreach to these ten creators'], 'record_write', 'affiliate_outreach_drafts', 'person', 'revert', 'page', false, null, '/v2/affiliates/index.html', false),
  ('edit_affiliate_template', 'Affiliates', 'Create, edit or delete an email or message template', 'save', array['save this as the intro template'], 'record_write', 'affiliate_email_templates', 'person', 'revert', 'page', false, null, '/v2/affiliates/index.html', false),
  ('edit_affiliate_feed', 'Affiliates', 'Create, edit or delete a feed item', 'save', array['post the new drop to the creator feed'], 'record_write', 'affiliate_feed_items', 'person', 'revert', 'page', false, null, '/v2/affiliates/index.html', false),
  ('suppress_affiliate_contact', 'Affiliates', 'Suppress or unsuppress a contact', 'save', array['stop emailing that creator'], 'record_write', 'affiliate_suppressions', 'person', 'revert', 'page', false, null, '/v2/affiliates/index.html', false),
  ('decide_affiliate_content', 'Affiliates', 'Offer content or decide on submitted content', 'save', array['approve Kaylee''s video'], 'rpc', 'affiliate_content_decide', 'person', 'none', 'page', false, null, '/v2/affiliates/index.html', false),
  ('decide_product_seed', 'Affiliates', 'Decide or cancel a product seed', 'approve', array['send Kaylee the hat'], 'rpc', 'affiliate_seed_decide', 'person_only', 'none', 'page', true, 'can_manage_affiliate_programs', '/v2/affiliates/index.html', false),
  ('review_customer_social', 'Affiliates', 'Review or reject a customer''s social post', 'save', array['approve that customer post'], 'rpc', 'affiliate_customer_social_review', 'person', 'none', 'page', false, null, '/v2/affiliates/index.html', false),
  ('set_studio_spend', 'Affiliates', 'Set ad spend for the studio', 'save', array['set studio spend to 2k'], 'rpc', 'affiliate_studio_set_spend', 'person_only', 'revert', 'page', true, 'can_manage_affiliate_programs', '/v2/affiliates/index.html', false),
  ('block_affiliate_payout', 'Affiliates', 'Block a payout or dismiss a suggested block', 'save', array['hold Kaylee''s payout'], 'rpc', 'affiliate_apply_payout_blocks', 'person_only', 'none', 'page', true, 'can_approve_affiliate_commissions', '/v2/affiliates/index.html', false),
  ('accrue_commissions', 'Affiliates', 'Accrue commissions or submit a period', 'post', array['accrue November commissions'], 'rpc', 'affiliate_accrue_commissions', 'person_only', 'none', 'page', true, 'can_approve_affiliate_commissions', '/v2/affiliates/index.html', false),
  ('build_affiliate_payout', 'Affiliates', 'Build, approve, mark paid or void a payout', 'approve', array['build the November payout'], 'rpc', 'affiliate_build_payout', 'person_only', 'none', 'page', true, 'can_approve_affiliate_commissions', '/v2/affiliates/index.html', false),
  ('edit_employee', 'People', 'Add, edit or remove an employee', 'save', array['add Jon as an employee'], 'record_write', 'employees', 'person_only', 'revert', 'page', true, 'is_exec_or_owner', '/v2/reviews.html', false),
  ('edit_employee_goal', 'People', 'Add, edit or delete a goal', 'save', array['add a Q1 goal for Jon'], 'record_write', 'employee_goals', 'person_only', 'revert', 'page', true, 'is_exec_or_owner', '/v2/reviews.html', false),
  ('edit_review', 'People', 'Create, answer or note a review', 'save', array['start Jon''s review'], 'record_write', 'reviews', 'person_only', 'revert', 'page', true, 'is_exec_or_owner', '/v2/review-editor.html', false),
  ('edit_review_template', 'People', 'Create or edit a review template', 'save', array['add a question to the review template'], 'record_write', 'review_templates', 'person', 'revert', 'page', false, null, '/v2/review-templates.html', false),
  ('send_review', 'People', 'Send or finish a review', 'send', array['send Jon''s review'], 'edge', 'review-send', 'person_only', 'none', 'page', true, 'is_exec_or_owner', '/v2/review-editor.html', false),
  ('file_comp_request', 'People', 'File, edit or withdraw a comp request', 'save', array['file a raise for Jon'], 'record_write', 'comp_adjustment_requests', 'person_only', 'revert', 'page', true, 'current_user_can_manage_comp_requests', '/v2/comp-requests.html', false),
  ('archive_saved_report', 'Reporting', 'Archive or restore a saved report', 'save', array['archive that report'], 'rpc', 'set_saved_report_archived', 'person', 'revert', 'page', false, null, '/v3/report-builder.html', false),
  ('edit_saved_report', 'Reporting', 'Rename or edit a saved report', 'save', array['rename it Weekly margin'], 'record_write', 'silo_chat_saved_reports', 'person', 'revert', 'page', false, null, '/v3/report-builder.html', false),
  ('edit_dashboard', 'Reporting', 'Create, edit or delete a dashboard', 'save', array['add a returns tile to my dashboard'], 'record_write', 'dashboards', 'person', 'revert', 'page', false, null, '/v3/dashboards.html', false),
  ('save_dashboard_view', 'Reporting', 'Save or delete a dashboard filter view', 'save', array['save this filter as West'], 'record_write', 'dashboard_filter_views', 'person', 'revert', 'page', false, null, '/v3/dashboards.html', false),
  ('edit_report_schedule', 'Reporting', 'Edit, pause or delete a report email schedule', 'schedule', array['pause the Monday email'], 'record_write', 'report_email_schedules', 'person', 'revert', 'page', false, null, '/v3/dashboards.html', false),
  ('teach_note', 'Shared', 'Teach SILO a note or remove one', 'save', array['remember that wholesale ships Tuesdays'], 'record_write', 'silo_chat_notes', 'person', 'revert', 'page', false, null, '/v2/silo-chat.html', false),
  ('keep_on_today', 'Today', 'Keep, mark or mute something on Today', 'save', array['mute the returns banner'], 'record_write', 'silo_today_kept', 'person', 'revert', 'page', false, null, '/v2/today.html', false),
  ('stop_watching', 'Today', 'Stop watching, stop work while away, pause a routine', 'monitor', array['stop watching returns'], 'rpc', 'silo_today_watch_stop', 'person', 'revert', 'page', false, null, '/v2/today.html', false),
  ('edit_seo_keywords', 'SEO', 'Add, edit or remove tracked keywords', 'save', array['track "leather duffel"'], 'record_write', 'seo_keyword_set', 'person', 'revert', 'page', false, null, '/v2/seo-keywords.html', false),
  ('set_serp_schedule', 'SEO', 'Set a ranking check schedule', 'schedule', array['check rankings weekly'], 'record_write', 'seo_serp_schedules', 'person', 'revert', 'page', false, null, '/v2/seo-keywords.html', false),
  ('edit_seo_task', 'SEO', 'Create, edit or delete an SEO task or project', 'save', array['add an SEO task for the hat page'], 'record_write', 'seo_tasks', 'person', 'revert', 'page', false, null, '/v2/seo-tasks.html', false),
  ('inspect_page', 'SEO', 'Inspect a page and derive keywords', 'read', array['inspect the hat page'], 'edge', 'page-inspect', 'agent', 'none', 'page', false, null, '/v2/seo-keywords.html', false),
  ('reject_customer_account', 'Sales', 'Reject or archive a wholesale customer', 'approve', array['reject that wholesale application'], 'rpc', 'reject_customer_account', 'person_only', 'none', 'page', false, 'is_owner_admin_of_active_company', '/v2/customers.html', false),
  ('invite_customer', 'Sales', 'Invite a customer to apply, open or close applications', 'send', array['invite Acme to apply'], 'rpc', 'create_customer_account_invite', 'person_only', 'none', 'page', false, 'is_owner_admin_of_active_company', '/v2/customers.html', false),
  ('setup_company', 'Admin', 'Change company settings or modules', 'save', array['rename the workspace'], 'none', null, 'person', 'none', 'page', false, null, '/v2/settings-company.html', false),
  ('setup_member_role', 'Admin', 'Change a member''s role or remove a member', 'save', array['make Jon an admin'], 'none', null, 'person', 'none', 'page', false, 'is_exec_or_owner', '/v2/settings-team.html', false),
  ('setup_two_step', 'Admin', 'Require two-step for the workspace', 'save', array['require two-step'], 'none', null, 'person', 'none', 'page', false, 'is_exec_or_owner', '/v2/settings-team.html', false),
  ('setup_connections', 'Admin', 'Connect or remove a store, ad platform or books', 'save', array['connect Klaviyo'], 'none', null, 'person', 'none', 'page', false, null, '/v2/integrations.html', false),
  ('setup_ai_writes', 'Admin', 'Remove a connected app or pause AI writes', 'save', array['pause AI writes'], 'none', null, 'person', 'none', 'page', false, null, '/v2/settings-connect-ai.html', false),
  ('setup_approvers', 'Admin', 'Set report and SEO approvers', 'save', array['make Jon an SEO approver'], 'none', null, 'person', 'none', 'page', false, null, '/v2/settings-team.html', false),
  ('setup_billing', 'Admin', 'Change the billing plan', 'save', array['upgrade the plan'], 'none', null, 'person', 'none', 'page', false, 'is_exec_or_owner', '/v2/billing.html', false),
  ('setup_profile', 'Admin', 'Update my profile', 'save', array['change my name'], 'none', null, 'person', 'none', 'page', false, null, '/v2/profile.html', false)
) as v(k, suite, label, verb, phrases, kind, ref, press, undo, state, money, gate, href, conn)
on conflict (capability) do nothing;

-- 2. Rows whose service named a table or a helper ------------------------------
-- A table name under 'rpc' cannot be called; these pages save the table
-- directly, so the row says so. The PO drafts name the save, not the PO number
-- generator; live orders name the read the canvas uses, not the Shopify webhook.
update public.silo_action_capabilities c set
  service_kind = v.kind, service_ref = v.ref,
  target_table = case when v.kind = 'record_write' then v.ref else c.target_table end,
  catalog_state = coalesce(v.state, c.catalog_state)
from (values
  ('mark_bill_paid', 'record_write', 'payment_requests', null),
  ('tag_products', 'record_write', 'product_tags', null),
  ('edit_launch', 'record_write', 'launch_calendar', null),
  ('decide_comp_request', 'record_write', 'comp_adjustment_requests', null),
  ('log_sample', 'record_write', 'product_samples', null),
  ('book_shipment', 'record_write', 'shipment_bookings', null),
  ('edit_vendor', 'record_write', 'factories', null),
  ('save_report', 'record_write', 'silo_chat_saved_reports', null),
  ('schedule_item', 'record_write', 'schedule_items', null),
  ('approve_seo_fix', 'record_write', 'seo_task_publications', null),
  ('save_build', 'record_write', 'beacon_private_trackers', null),
  ('draft_po', 'rpc', 'beacon_save_po_draft_lines', 'canvas'),
  ('draft_pos_from_demand', 'rpc', 'beacon_save_po_draft_lines', null),
  ('fill_landed_cost', 'record_write', 'po_lines', null),
  ('monitor_orders', 'read', 'silo_today_pulses', null)
) as v(k, kind, ref, state)
where c.capability = v.k and not c.active;

-- 3. Field edits the canvas runs ------------------------------------------------
-- Every rule in v2/beacon-reviewed-fields.mjs is on main, so each runs in place.
update public.silo_action_capabilities set catalog_state = 'canvas'
where service_kind = 'reviewed_field' and catalog_state = 'page' and not active
  and service_ref = any (array['factory_address', 'factory_country', 'factory_short_code', 'factory_notes', 'booking_mode', 'incoming_shipment_ship_date', 'incoming_shipment_notes', 'factory_contact_name', 'factory_contact_email', 'factory_payment_terms', 'factory_shipping_terms', 'booking_eta', 'booking_etd', 'booking_forwarder', 'booking_container', 'incoming_shipment_eta', 'incoming_shipment_carrier', 'task_due_date', 'task_complete', 'task_reopen', 'task_priority', 'launch_details', 'launch_notes', 'marketing_item_owner', 'marketing_item_notes', 'launch_reschedule', 'marketing_item_date', 'factory_contact_phone']);
