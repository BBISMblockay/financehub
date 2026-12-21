-- The canvas takes the rest of SILO's page actions (Blake 2026-12-21, card
-- "Yes, 51 move, 7 stay").
--
-- 20261220040000 declared every page record save it could read as one plain
-- record. This file declares the rest the same way, from each page's own save
-- (the fields it sends, what it always sets, the records it may touch), and
-- gives the saves with rules of their own one shared function each:
--   comp requests   beacon_file_comp_request / beacon_decide_comp_request
--   payment request beacon_edit_payment_request / beacon_mark_bill_paid
--   receiving       beacon_confirm_receiving (refuses a draft that changed
--                   after the person reviewed it, the row's owed safeguard)
-- Every row stays in the create pilot (Test Company only until Blake opens
-- it). Sign-ins, two-step, AI access and the billing plan stay on their page
-- (Blake's pick); what a page does that a review cannot (uploads, QuickBooks
-- account pickers, a journal's two-step composer) stays there too, and the
-- row says which part moved.

-- ── pilot gates first ─────────────────────────────────────────────────────
-- The catalog's gate trigger refuses a row whose gate is not a function yet
-- (20261221010000's first apply failed on exactly that), so every gate exists
-- before any row names it.
create or replace function pg_temp.beacon_pilot_wrap(p_cap text)
returns void language plpgsql as $f$
declare v_fn text := 'beacon_create_pilot_' || p_cap;
begin
  if length(v_fn) > 63 or p_cap !~ '^[a-z][a-z0-9_]*$' then
    raise exception 'capability % is too long for a pilot gate', p_cap;
  end if;
  execute format('create or replace function public.%I() returns boolean language sql stable security invoker set search_path = '''' as $g$ select public.beacon_create_pilot_gate(%L) $g$', v_fn, p_cap);
  execute format('revoke all on function public.%I() from public, anon', v_fn);
  execute format('grant execute on function public.%I() to authenticated', v_fn);
  update public.silo_action_capabilities c
     set service_args = c.service_args || jsonb_build_object('beacon_pilot_previous_gate', c.gate), gate = v_fn
   where c.capability = p_cap and coalesce(c.gate, '') not like 'beacon_create_pilot_%';
end $f$;

-- ── comp requests ─────────────────────────────────────────────────────────
-- v2/comp-requests.html saveRequest: the request, then on submit its
-- activity line. A manager may file for themselves (decision 2026-08-25).
create or replace function public.beacon_file_comp_request(
  p_employee_id uuid,
  p_adjustment_type text,
  p_justification text,
  p_submit boolean,
  p_current_compensation text default null,
  p_proposed_compensation text default null,
  p_current_title text default null,
  p_proposed_title text default null,
  p_effective_date date default null,
  p_request uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_id uuid;
  v_status text := case when p_submit then 'submitted' else 'draft' end;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('file_comp_request') then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_justification, '')) = '' then
    raise exception 'Justification is required.' using errcode = '22023';
  end if;
  if p_adjustment_type is distinct from 'promotion' and (p_current_title is not null or p_proposed_title is not null) then
    raise exception 'Titles go with a promotion only.' using errcode = '22023';
  end if;
  insert into public.comp_adjustment_requests
    (company_entity_id, employee_id, adjustment_type, current_compensation, proposed_compensation,
     current_title, proposed_title, effective_date, justification, status, submitted_at)
  values (v_co, p_employee_id, p_adjustment_type, nullif(btrim(p_current_compensation), ''), nullif(btrim(p_proposed_compensation), ''),
          nullif(btrim(p_current_title), ''), nullif(btrim(p_proposed_title), ''), p_effective_date, p_justification, v_status,
          case when p_submit then now() end)
  returning id into v_id;
  if p_submit then
    insert into public.comp_adjustment_request_activity (company_entity_id, request_id, activity_type, message)
    values (v_co, v_id, 'submitted', 'Submitted to finance for review');
  end if;
  return jsonb_build_object('id', v_id, 'status', v_status, 'saved', true);
end
$fn$;
comment on function public.beacon_file_comp_request(uuid, text, text, boolean, text, text, text, text, date, uuid) is
  'File a comp request as the caller (v2/comp-requests.html saveRequest): a draft, or submitted with its activity line. RLS decides who may file. 20261221020000.';
revoke all on function public.beacon_file_comp_request(uuid, text, text, boolean, text, text, text, text, date, uuid) from public, anon;
grant execute on function public.beacon_file_comp_request(uuid, text, text, boolean, text, text, text, text, date, uuid) to authenticated;

-- v2/comp-requests.html btnSaveDecision: status, finance notes, who decided,
-- when (approved/denied), then the activity line. Compare-and-set on the
-- status the person reviewed.
create or replace function public.beacon_decide_comp_request(
  p_comp_adjustment_request_id uuid,
  p_reviewed_status text,
  p_status text,
  p_finance_notes text default null,
  p_request uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_id uuid;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('decide_comp_request') or not coalesce(public.current_user_can_manage_comp_requests(), false) then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  if p_status not in ('in_review', 'needs_info', 'approved', 'denied') then
    raise exception 'Choose one of the listed values for Status.' using errcode = '22023';
  end if;
  update public.comp_adjustment_requests r
     set status = p_status, finance_notes = nullif(btrim(p_finance_notes), ''), reviewed_by = auth.uid(),
         decided_at = case when p_status in ('approved', 'denied') then now() else r.decided_at end
   where r.id = p_comp_adjustment_request_id and r.company_entity_id = v_co
     and r.status = p_reviewed_status and r.status <> 'draft'
  returning r.id into v_id;
  if v_id is null then
    raise exception 'This request changed since you reviewed it, or you cannot decide it.' using errcode = '40001';
  end if;
  insert into public.comp_adjustment_request_activity (company_entity_id, request_id, activity_type, message)
  values (v_co, v_id, 'status_change',
          'Status → ' || initcap(replace(p_status, '_', ' ')) || coalesce(': "' || nullif(btrim(p_finance_notes), '') || '"', ''));
  return jsonb_build_object('id', v_id, 'status', p_status, 'saved', true);
end
$fn$;
comment on function public.beacon_decide_comp_request(uuid, text, text, text, uuid) is
  'Decide a submitted comp request as the caller (v2/comp-requests.html decision): needs current_user_can_manage_comp_requests, compares the reviewed status, writes the activity line. 20261221020000.';
revoke all on function public.beacon_decide_comp_request(uuid, text, text, text, uuid) from public, anon;
grant execute on function public.beacon_decide_comp_request(uuid, text, text, text, uuid) to authenticated;

-- ── payment requests ──────────────────────────────────────────────────────
-- v2/request_manager.html saveRow: the drawer's fields, compared with what the
-- person reviewed, then one activity line per change the page logs.
create or replace function public.beacon_edit_payment_request(
  p_payment_request_id uuid,
  p_reviewed_amount_due numeric,
  p_amount_due numeric default null,
  p_priority text default null,
  p_payment_type text default null,
  p_payment_detail text default null,
  p_internal_notes text default null,
  p_request uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_old public.payment_requests;
  v_new public.payment_requests;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('edit_payment_request') or not coalesce(public.current_user_can_manage_payment_requests(), false) then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  if p_amount_due is not null and p_amount_due < 0 then
    raise exception 'Amount due must be a valid non-negative number.' using errcode = '22023';
  end if;
  select * into v_old from public.payment_requests r
   where r.id = p_payment_request_id and r.company_entity_id = v_co for update;
  if v_old.id is null or v_old.amount_due is distinct from p_reviewed_amount_due then
    raise exception 'This request changed since you reviewed it.' using errcode = '40001';
  end if;
  update public.payment_requests r
     set amount_due = coalesce(round(p_amount_due, 2), r.amount_due),
         priority = coalesce(p_priority, r.priority),
         payment_type = coalesce(p_payment_type, r.payment_type),
         payment_detail = coalesce(nullif(btrim(p_payment_detail), ''), r.payment_detail),
         internal_notes = coalesce(nullif(btrim(p_internal_notes), ''), r.internal_notes),
         updated_by = auth.uid()
   where r.id = v_old.id and r.company_entity_id = v_co
  returning * into v_new;
  if v_new.id is null then
    raise exception 'You cannot change this request.' using errcode = '42501';
  end if;
  insert into public.payment_request_activity
    (company_entity_id, payment_request_id, activity_type, field_name, old_value, new_value, message, created_by)
  select v_co, v_new.id, a.t, a.f, a.o, a.n, a.m, auth.uid()
    from (values
      ('amount_changed', 'amount_due', v_old.amount_due::text, v_new.amount_due::text,
       'Amount changed from ' || coalesce(v_old.amount_due::text, '—') || ' to ' || coalesce(v_new.amount_due::text, '—')),
      ('priority_changed', 'priority', v_old.priority, v_new.priority,
       'Priority changed from ' || coalesce(v_old.priority, '—') || ' to ' || coalesce(v_new.priority, '—')),
      ('payment_type_changed', 'payment_type', v_old.payment_type, v_new.payment_type,
       'Payment type changed from ' || coalesce(v_old.payment_type, '—') || ' to ' || coalesce(v_new.payment_type, '—')),
      ('updated', 'payment_detail', v_old.payment_detail, v_new.payment_detail, 'Payment detail updated'),
      ('updated', 'internal_notes', v_old.internal_notes, v_new.internal_notes, 'Internal notes updated')
    ) a(t, f, o, n, m)
   where a.o is distinct from a.n;
  return jsonb_build_object('id', v_new.id, 'title', v_new.invoice_number, 'saved', true);
end
$fn$;
comment on function public.beacon_edit_payment_request(uuid, numeric, numeric, text, text, text, text, uuid) is
  'Edit a payment request''s drawer fields as the caller (v2/request_manager.html saveRow): needs current_user_can_manage_payment_requests, compares the reviewed amount, logs each change. 20261221020000.';
revoke all on function public.beacon_edit_payment_request(uuid, numeric, numeric, text, text, text, text, uuid) from public, anon;
grant execute on function public.beacon_edit_payment_request(uuid, numeric, numeric, text, text, text, text, uuid) to authenticated;

-- v2/request_manager.html "Mark paid": workflow paid, completed, dated today,
-- the status and completed lines. A request already paid is left as it is.
create or replace function public.beacon_mark_bill_paid(
  p_payment_request_id uuid,
  p_reviewed_amount_due numeric,
  p_payment_detail text default null,
  p_request uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_old public.payment_requests;
  v_id uuid;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('mark_bill_paid') or not coalesce(public.current_user_can_manage_payment_requests(), false) then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  select * into v_old from public.payment_requests r
   where r.id = p_payment_request_id and r.company_entity_id = v_co for update;
  if v_old.id is null or v_old.amount_due is distinct from p_reviewed_amount_due then
    raise exception 'This request changed since you reviewed it.' using errcode = '40001';
  end if;
  if v_old.completed and v_old.workflow_status = 'paid' then
    return jsonb_build_object('id', v_old.id, 'title', v_old.invoice_number, 'saved', false);
  end if;
  update public.payment_requests r
     set workflow_status = 'paid', completed = true, date_completed = coalesce(r.date_completed, current_date),
         payment_detail = coalesce(nullif(btrim(p_payment_detail), ''), r.payment_detail), updated_by = auth.uid()
   where r.id = v_old.id and r.company_entity_id = v_co
  returning r.id into v_id;
  if v_id is null then
    raise exception 'You cannot change this request.' using errcode = '42501';
  end if;
  insert into public.payment_request_activity
    (company_entity_id, payment_request_id, activity_type, field_name, old_value, new_value, message, created_by)
  select v_co, v_id, a.t, a.f, a.o, a.n, a.m, auth.uid()
    from (values
      ('status_changed', 'workflow_status', v_old.workflow_status, 'paid',
       'Status changed from ' || coalesce(v_old.workflow_status, '—') || ' to paid'),
      ('completed_changed', 'completed', v_old.completed::text, 'true', 'Marked paid')
    ) a(t, f, o, n, m)
   where a.o is distinct from a.n;
  return jsonb_build_object('id', v_id, 'title', v_old.invoice_number, 'saved', true);
end
$fn$;
comment on function public.beacon_mark_bill_paid(uuid, numeric, text, uuid) is
  'Mark a payment request paid as the caller (v2/request_manager.html Mark paid): needs current_user_can_manage_payment_requests, compares the reviewed amount, logs the change. 20261221020000.';
revoke all on function public.beacon_mark_bill_paid(uuid, numeric, text, uuid) from public, anon;
grant execute on function public.beacon_mark_bill_paid(uuid, numeric, text, uuid) to authenticated;

-- ── receiving ─────────────────────────────────────────────────────────────
-- The row's owed safeguard: confirming must refuse a draft that changed after
-- the person reviewed it. The person reviews the draft's lines (PO line and
-- quantity) and its received date; this compares them under the draft's lock
-- and only then confirms through the page's own function.
create or replace function public.beacon_confirm_receiving(
  p_incoming_shipment_draft_id uuid,
  p_reviewed_lines jsonb,
  p_reviewed_received_date date default null,
  p_request uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_co uuid := public.active_company_id();
  v_d public.incoming_shipment_drafts;
  v_now jsonb;
  v_seen jsonb;
begin
  if auth.uid() is null or v_co is null then
    raise exception 'Sign in to a workspace first.' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('confirm_receiving') then
    raise exception 'This action is not available to you in this workspace.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_reviewed_lines) is distinct from 'array' then
    raise exception 'Review the delivery''s lines first.' using errcode = '22023';
  end if;
  select * into v_d from public.incoming_shipment_drafts d
   where d.id = p_incoming_shipment_draft_id and d.company_entity_id = v_co for update;
  if v_d.id is null then
    raise exception 'unknown_draft: no such drafted receipt in this company' using errcode = '23514';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('po_line_id', l.po_line_id, 'qty', l.qty) order by l.po_line_id, l.qty), '[]'::jsonb)
    into v_now from public.incoming_shipment_draft_lines l where l.draft_id = v_d.id;
  select coalesce(jsonb_agg(jsonb_build_object('po_line_id', (x ->> 'po_line_id')::uuid, 'qty', (x ->> 'qty')::numeric)
                            order by (x ->> 'po_line_id')::uuid, (x ->> 'qty')::numeric), '[]'::jsonb)
    into v_seen from jsonb_array_elements(p_reviewed_lines) x;
  if v_now is distinct from v_seen or v_d.received_date is distinct from p_reviewed_received_date then
    raise exception 'This delivery changed since you reviewed it. Review it again.' using errcode = '40001';
  end if;
  return to_jsonb(public.silo_receiving_confirm_draft(v_d.id));
end
$fn$;
comment on function public.beacon_confirm_receiving(uuid, jsonb, date, uuid) is
  'Confirm a drafted delivery as the caller only if its lines and received date are still what the person reviewed, then silo_receiving_confirm_draft (the page''s confirm). 20261221020000.';
revoke all on function public.beacon_confirm_receiving(uuid, jsonb, date, uuid) from public, anon;
grant execute on function public.beacon_confirm_receiving(uuid, jsonb, date, uuid) to authenticated;

-- ── record saves, as each page sends them ─────────────────────────────────
-- Same shape as 20261220040000's declarations, plus "find" (the column a
-- person names the record by, where the table's own guess is its id) and
-- "records" (a plain uuid column that links a record of another table).
do $do$
declare
  v_decl jsonb := $j${
    "comment_on_launch": {"modes": ["create"], "src": "v2/launch-calendar.html saveComment",
      "fields": ["launch_id", "comment"], "fixed": {"create": {"user_id": "$me"}}},
    "edit_launch_asset": {"modes": ["create", "edit", "delete"], "src": "v2/launch-calendar.html saveAsset (a link; uploads stay on the page)",
      "fields": ["launch_id", "asset_name", "asset_url", "asset_type", "notes"], "find": "asset_name",
      "fixed": {"create": {"uploaded_by": "$me"}}},
    "edit_launch_readiness": {"modes": ["edit"], "src": "v2/launch-calendar.html saveProductReadiness (statuses; adding a product stays on the page, it links a tracker row)",
      "fields": ["on_hand_status", "size_requests", "sizes_ready", "sizes_picked_up", "product_shot_status", "copy_status",
                 "website_status", "live_status", "readiness_status", "bulk_eta", "expected_units", "notes"], "find": "product_title"},
    "edit_live_session": {"modes": ["create", "delete"], "src": "v2/live-schedule.html submitClaim / unclaim (finalizing pays people and stays on the page)",
      "fields": ["slot_start", "live_location", "notes"], "find": "slot_start",
      "fixed": {"create": {"claimed_by": "$me", "status": "claimed"}}, "where": {"status": "claimed"}},
    "keep_on_today": {"modes": ["create", "delete"], "src": "v2/today-canvas.js keep / unkeep",
      "fields": ["report_id", "area_key", "title"]},
    "link_launch_systems": {"modes": ["create", "delete"], "src": "v2/marketing-launch-links.js",
      "fields": ["launch_id", "link_type", "ref_label", "ref_url", "notes"], "find": "ref_label"},
    "link_sample_tracker": {"modes": ["create"], "src": "v2/products.html sample drawer links",
      "fields": ["sample_id", "tracker_id"]},
    "queue_po_email": {"modes": ["create", "edit", "delete"], "src": "v2/factories.html queueEmail / take back (cc stays on the page)",
      "fields": ["po_header_id", "factory_id", "to_email", "subject", "body"],
      "fixed": {"create": {"status": "queued"}}, "where": {"status": "queued"}},
    "reorder_tasks": {"modes": ["edit"], "src": "v2/tasks.html reorder", "fields": ["sort_order"]},
    "save_dashboard_view": {"modes": ["delete"], "src": "v3/dashboard.html (a view is saved from the dashboard's own filters)",
      "fields": ["name"]},
    "edit_saved_report": {"modes": ["edit"], "src": "v3/js/report-builder-ui.js rename",
      "fields": ["title", "description", "visibility"]},
    "edit_report_schedule": {"modes": ["edit", "delete"], "src": "v3/js/report-email-schedule.js pause / rename / delete (cadence stays on the page: it sets the next run)",
      "fields": ["name", "subject_template", "is_paused", "allow_member_subscribe"]},
    "edit_seo_task": {"modes": ["edit", "delete"], "src": "v2/seo-tasks.html update / delete",
      "fields": ["title", "target_url", "rationale", "proposed_title", "proposed_meta_description", "proposed_body", "priority"]},
    "approve_seo_fix": {"modes": ["create"], "src": "v2/seo-tasks.html btnPublishSave",
      "fields": ["task_id", "published_at", "note"], "records": {"task_id": "seo_tasks"},
      "fixed": {"create": {"method": "manual_confirmation", "published_by": "$me"}}},
    "edit_revenue_projection": {"modes": ["create", "edit", "delete"], "src": "v2/projections.html",
      "fields": ["projection_date", "location_id", "projected_units", "projected_sales", "notes"], "find": "projection_date"},
    "edit_review_template": {"modes": ["edit", "delete"], "src": "v2/review-templates.html (questions stay on the page)",
      "fields": ["title", "description"]},
    "edit_employee_goal": {"modes": ["create", "edit", "delete"], "src": "v2/reviews.html, v2/review-editor.html goals",
      "fields": ["employee_id", "review_id", "title", "description", "target_date", "status"]},
    "edit_employee": {"modes": ["edit", "delete"], "src": "v2/reviews.html employee dialog (adding one links its manager and stays on the page)",
      "fields": ["name", "location", "job_title", "is_active"]},
    "edit_review": {"modes": ["create", "delete"], "src": "v2/reviews.html start / delete a draft (answers stay on the review)",
      "fields": ["template_id", "employee_id", "period_label"], "find": "period_label",
      "fixed": {"create": {"manager_user_id": "$me", "status": "draft"}}, "where": {"status": "draft"}},
    "edit_affiliate_program": {"modes": ["edit"], "src": "v2/affiliates/studio.js save-program (stores and the agreement file stay on the page)",
      "fields": ["niche", "audience_notes", "commission_percent", "attribution_window_days", "refund_hold_days", "payout_minimum_cents",
                 "default_discount_percent", "outreach_subject", "outreach_body", "terms_markdown"]},
    "edit_affiliate_template": {"modes": ["create", "edit", "delete"], "src": "v2/affiliates/studio.js copy-save / copy-reset",
      "fields": ["program_id", "kind", "subject", "heading", "body", "cta_label", "enabled"], "fixed": {"create": {"updated_by": "$me"}, "edit": {"updated_by": "$me"}}},
    "edit_cash_forecast": {"modes": ["create", "edit", "delete"], "src": "v2/cashflow.js plan dialog (bank accounts stay on the page)",
      "fields": ["label", "category", "amount", "kind", "cadence", "start_date", "end_date", "is_active", "notes"],
      "fixed": {"create": {"updated_by": "$me"}, "edit": {"updated_by": "$me"}}},
    "edit_buy_plan": {"modes": ["edit"], "src": "v2/buy-plan.js settings", "fields": ["horizon_days", "mix_window_days"]},
    "edit_card_rule": {"modes": ["edit", "delete"], "src": "v2/transactions.html rules (a new rule's QuickBooks account is picked on the page)",
      "fields": ["pattern", "match_type", "match_field", "vendor_name", "memo_template", "priority", "is_active", "note"], "find": "pattern"},
    "edit_card_source": {"modes": ["edit"], "src": "v2/transactions.html cards",
      "fields": ["display_name", "notes", "is_active", "posting_enabled", "auto_prepare_coding"]},
    "draft_journal": {"modes": ["delete"], "src": "v2/accounting-books.js discardJournal (drafting is the two-step composer on the page)",
      "fields": ["memo"], "find": "memo", "where": {"status": "draft"}}
  }$j$::jsonb;
  r record;
  v_d jsonb;
  v_form jsonb;
  v_props jsonb;
  v_prop jsonb;
  v_key text;
  v_order jsonb;
  v_target jsonb;
begin
  for r in select c.* from public.silo_action_capabilities c
            where c.catalog_state = 'page' and c.service_kind = 'record_write' and cardinality(c.safeguards) = 0
              and coalesce(c.gate, '') !~* 'platform' and v_decl ? c.capability
  loop
    continue when public.beacon_work_refusal('table', r.service_ref) is not null;
    v_d := v_decl -> r.capability;
    v_form := public.beacon_table_form(r.service_ref);
    continue when v_form is null;
    v_props := '{}'::jsonb; v_order := '[]'::jsonb;
    for v_key in select jsonb_array_elements_text(v_d -> 'fields') loop
      continue when not (v_form -> 'properties' ? v_key);
      v_prop := v_form #> array['properties', v_key];
      if v_d -> 'records' ? v_key then
        v_prop := (v_prop - 'format') || jsonb_build_object('x-record', jsonb_build_object('table', v_d #>> array['records', v_key],
                    'find_by', public.beacon_name_column(v_d #>> array['records', v_key]), 'column', v_key));
      end if;
      v_props := v_props || jsonb_build_object(v_key, v_prop);
      v_order := v_order || to_jsonb(v_key);
    end loop;
    continue when v_props = '{}'::jsonb;
    v_target := (v_form -> 'x-target') || jsonb_build_object('where', coalesce(v_d -> 'where', '{}'::jsonb));
    if v_d ? 'find' then v_target := v_target || jsonb_build_object('find_by', v_d -> 'find'); end if;
    update public.silo_action_capabilities c
       set inputs = jsonb_build_object('type', 'object', 'additionalProperties', false, 'x-silo-record', true,
             'x-silo-modes', v_d -> 'modes', 'x-source', v_d -> 'src',
             'properties', v_props, 'x-order', v_order,
             'required', (select coalesce(jsonb_agg(q), '[]'::jsonb) from jsonb_array_elements_text(v_form -> 'required') q where v_props ? q),
             'x-fixed', coalesce(v_d -> 'fixed', '{}'::jsonb),
             'x-target', v_target),
           catalog_state = 'canvas'
     where c.capability = r.capability;
    perform pg_temp.beacon_pilot_wrap(r.capability);
  end loop;
end
$do$;

-- ── rows whose rules live in a shared function now ─────────────────────────
create or replace function pg_temp.beacon_to_function(p_cap text, p_fn text)
returns void language plpgsql as $f$
declare v_form jsonb := public.beacon_function_form(p_fn);
begin
  if v_form is null then raise exception 'SILO cannot offer % as a review', p_fn; end if;
  update public.silo_action_capabilities c
     set service_kind = 'rpc', service_ref = p_fn, inputs = v_form, catalog_state = 'canvas', safeguards = '{}'::text[]
   where c.capability = p_cap and c.catalog_state = 'page';
  if found then perform pg_temp.beacon_pilot_wrap(p_cap); end if;
end $f$;
select pg_temp.beacon_to_function('file_comp_request', 'beacon_file_comp_request');
select pg_temp.beacon_to_function('decide_comp_request', 'beacon_decide_comp_request');
select pg_temp.beacon_to_function('edit_payment_request', 'beacon_edit_payment_request');
select pg_temp.beacon_to_function('mark_bill_paid', 'beacon_mark_bill_paid');
select pg_temp.beacon_to_function('confirm_receiving', 'beacon_confirm_receiving');

-- ── customer invoices: send and void ──────────────────────────────────────
-- The rows' owed safeguard: the Stripe refresh refuses a status older than the
-- one stored. stripe_sync_invoice already skipped an older FETCH; this also
-- skips an older STATUS (body otherwise as 20260919120000).
create or replace function public.stripe_sync_invoice(
  p_company   uuid,
  p_account   text,
  p_payload   jsonb,
  p_synced_at timestamptz default now()
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id       uuid;
  v_invoice  text := p_payload->>'id';
  v_existing timestamptz;
  v_customer text := coalesce(p_payload->>'customer', p_payload->'customer'->>'id');
  v_currency text := lower(coalesce(p_payload->>'currency','usd'));
begin
  if p_company is null or p_account is null or v_invoice is null then
    raise exception 'stripe_sync_invoice: company, account and payload id are required';
  end if;
  if not exists (select 1 from public.stripe_connect_accounts
                  where company_entity_id = p_company and stripe_account_id = p_account) then
    raise exception 'stripe_sync_invoice: % is not the connected account for this company', p_account;
  end if;

  select id, stripe_synced_at into v_id, v_existing
    from public.stripe_invoices
   where company_entity_id = p_company and stripe_invoice_id = v_invoice;
  -- An older fetch arriving late leaves BOTH the invoice and its lines alone.
  if v_id is not null and v_existing > p_synced_at then return v_id; end if;
  -- A fetch that STARTED before a newer change can still FINISH after it, so
  -- its later sync time would put an invoice back to an earlier status (void
  -- read as open). Stripe's statuses only move forward -- draft, open, then
  -- uncollectible, then paid or void -- so a payload ranked below what is
  -- stored is the older read and is left alone. (The owed safeguard of the
  -- send and void rows, 20261221020000.)
  if v_id is not null and (
       select array_position(array['draft','open','uncollectible','paid'], coalesce(p_payload->>'status','draft'))
              < array_position(array['draft','open','uncollectible','paid'], case when i.status = 'void' then 'paid' else i.status end)
         from public.stripe_invoices i where i.id = v_id) then
    return v_id;
  end if;

  insert into public.stripe_invoices (
    company_entity_id, stripe_account_id, stripe_invoice_id, stripe_customer_id,
    customer_name, customer_email, number, status, currency,
    subtotal_cents, tax_cents, total_cents, amount_due_cents, amount_paid_cents,
    amount_remaining_cents, collection_method, description, footer, due_date,
    finalized_at, paid_at, voided_at, marked_uncollectible_at,
    hosted_invoice_url, invoice_pdf_url, stripe_synced_at, raw, updated_at)
  values (
    p_company, p_account, v_invoice, v_customer,
    nullif(p_payload->>'customer_name',''),
    nullif(p_payload->>'customer_email',''),
    nullif(p_payload->>'number',''),
    coalesce(p_payload->>'status','draft'),
    v_currency,
    coalesce(public.stripe_cents(p_payload,'subtotal'), 0),
    public.stripe_cents(p_payload,'tax'),
    coalesce(public.stripe_cents(p_payload,'total'), 0),
    coalesce(public.stripe_cents(p_payload,'amount_due'), 0),
    coalesce(public.stripe_cents(p_payload,'amount_paid'), 0),
    coalesce(public.stripe_cents(p_payload,'amount_remaining'), 0),
    nullif(p_payload->>'collection_method',''),
    nullif(p_payload->>'description',''),
    nullif(p_payload->>'footer',''),
    public.stripe_epoch(nullif(p_payload->>'due_date','')::bigint),
    public.stripe_epoch(nullif(p_payload->'status_transitions'->>'finalized_at','')::bigint),
    public.stripe_epoch(nullif(p_payload->'status_transitions'->>'paid_at','')::bigint),
    public.stripe_epoch(nullif(p_payload->'status_transitions'->>'voided_at','')::bigint),
    public.stripe_epoch(nullif(p_payload->'status_transitions'->>'marked_uncollectible_at','')::bigint),
    nullif(p_payload->>'hosted_invoice_url',''),
    nullif(p_payload->>'invoice_pdf',''),
    p_synced_at, p_payload, now())
  on conflict (company_entity_id, stripe_invoice_id) do update set
    stripe_customer_id      = excluded.stripe_customer_id,
    customer_name           = excluded.customer_name,
    customer_email          = excluded.customer_email,
    number                  = excluded.number,
    status                  = excluded.status,
    currency                = excluded.currency,
    subtotal_cents          = excluded.subtotal_cents,
    tax_cents               = excluded.tax_cents,
    total_cents             = excluded.total_cents,
    amount_due_cents        = excluded.amount_due_cents,
    amount_paid_cents       = excluded.amount_paid_cents,
    amount_remaining_cents  = excluded.amount_remaining_cents,
    collection_method       = excluded.collection_method,
    description             = excluded.description,
    footer                  = excluded.footer,
    due_date                = excluded.due_date,
    finalized_at            = excluded.finalized_at,
    paid_at                 = excluded.paid_at,
    voided_at               = excluded.voided_at,
    marked_uncollectible_at = excluded.marked_uncollectible_at,
    hosted_invoice_url      = excluded.hosted_invoice_url,
    invoice_pdf_url         = excluded.invoice_pdf_url,
    stripe_synced_at        = excluded.stripe_synced_at,
    raw                     = excluded.raw,
    updated_at              = now()
  returning id into v_id;

  -- Lines are REPLACED, not upserted: an edited invoice can lose a line, and a
  -- leftover row would make the mirror's own lines disagree with its total.
  delete from public.stripe_invoice_lines where invoice_id = v_id;

  insert into public.stripe_invoice_lines (
    company_entity_id, invoice_id, stripe_line_id, description, quantity,
    unit_amount_cents, amount_cents, currency, period_start, period_end, metadata)
  select
    p_company,
    v_id,
    l->>'id',
    nullif(l->>'description',''),
    nullif(l->>'quantity','')::numeric,
    coalesce(public.stripe_cents(l->'price','unit_amount'),
             -- Permissive on purpose: this field is a decimal STRING, and the
             -- strict reader raised on it -- aborting the sync for every line
             -- without an inline price. See stripe_decimal_cents.
             public.stripe_decimal_cents(l,'unit_amount_excluding_tax')),
    coalesce(public.stripe_cents(l,'amount'), 0),
    lower(coalesce(l->>'currency', v_currency)),
    public.stripe_epoch(nullif(l->'period'->>'start','')::bigint),
    public.stripe_epoch(nullif(l->'period'->>'end','')::bigint),
    coalesce(l->'metadata','{}'::jsonb)
  from jsonb_array_elements(coalesce(p_payload->'lines'->'data', '[]'::jsonb)) as l
  where l->>'id' is not null;

  -- The customer name on an invoice is denormalised for the list view, but the
  -- customer row is the better source when Stripe expanded neither.
  update public.stripe_invoices i
     set customer_name  = coalesce(i.customer_name, c.name),
         customer_email = coalesce(i.customer_email, c.email)
    from public.stripe_invoice_customers c
   where i.id = v_id
     and c.company_entity_id = p_company
     and c.stripe_customer_id = i.stripe_customer_id;

  return v_id;
end;
$$;

-- The two rows, as v2/invoicing.html calls stripe-invoice: SILO's own invoice
-- row (the function reads the Stripe id from it) and the action.
create or replace function pg_temp.beacon_invoice_edge(p_cap text, p_action text)
returns void language plpgsql as $f$
begin
  update public.silo_action_capabilities c
     set inputs = jsonb_build_object('type', 'object', 'additionalProperties', false, 'x-silo-edge', true,
                    'properties', jsonb_build_object('invoice_id', jsonb_build_object('type', 'string', 'title', 'Invoice',
                      'x-record', jsonb_build_object('table', 'stripe_invoices', 'find_by', 'number', 'column', 'invoice_id'))),
                    'required', '["invoice_id"]'::jsonb, 'x-order', '["invoice_id"]'::jsonb),
         service_args = c.service_args || jsonb_build_object('body', jsonb_build_object('action', p_action)),
         safeguards = '{}'::text[],
         catalog_state = 'canvas'
   where c.capability = p_cap and c.service_kind = 'edge' and c.service_ref = 'stripe-invoice' and c.catalog_state = 'page';
  if found then perform pg_temp.beacon_pilot_wrap(p_cap); end if;
end $f$;
select pg_temp.beacon_invoice_edge('send_customer_invoice', 'send');
select pg_temp.beacon_invoice_edge('void_customer_invoice', 'void');
