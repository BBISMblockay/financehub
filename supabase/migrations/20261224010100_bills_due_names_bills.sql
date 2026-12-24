-- The "Bills falling due" story named its two biggest vendors, so the only
-- press it could offer was the page. It now also names up to two of the bills
-- themselves, by id, the ones still waiting for a decision first: Today then
-- opens that exact bill in place, under the reader's own access. The amounts,
-- the wording and what counts as due are unchanged, and nothing is approved by
-- naming a bill.
do $$
declare v_old text; v_new text;
begin
  select query into v_old from public.silo_today_checks
   where check_key = 'money.bills_due' and company_entity_id is null;
  if v_old is null then raise exception 'money.bills_due is not here'; end if;
  if position('named as (' in v_old) > 0 then return; end if;

  v_new := replace(v_old, 'select p.id, p.vendor_name, p.amount_due, p.due_date' || chr(10),
                          'select p.id, p.vendor_name, p.amount_due, p.due_date, p.workflow_status' || chr(10));
  if v_new = v_old then raise exception 'money.bills_due: its list of bills has an unexpected shape'; end if;
  v_old := v_new;
  v_new := replace(v_old, chr(10) || 'v as (' || chr(10), $q$
named as (
  select id, vendor_name, row_number() over (order by coalesce(workflow_status, 'new') in ('new', 'in_review', 'needs_info') desc,
         due_date, amount_due desc nulls last, id) as o
    from o
),
v as (
$q$);
  if v_new = v_old then raise exception 'money.bills_due: its vendors have an unexpected shape'; end if;
  v_old := v_new;
  v_new := replace(v_old, $q$coalesce((select jsonb_agg(jsonb_build_object('type', 'vendor', 'key', v.vendor_name)) from v), '[]'::jsonb) as records$q$,
    $q$coalesce((select jsonb_agg(jsonb_build_object('type', 'bill', 'key', named.id, 'id', named.id, 'label', named.vendor_name) order by named.o) from named where named.o <= 2), '[]'::jsonb)
         || coalesce((select jsonb_agg(jsonb_build_object('type', 'vendor', 'key', v.vendor_name)) from v), '[]'::jsonb) as records$q$);
  if v_new = v_old then raise exception 'money.bills_due: its records have an unexpected shape'; end if;

  update public.silo_today_checks set query = v_new
   where check_key = 'money.bills_due' and company_entity_id is null;
end $$;
