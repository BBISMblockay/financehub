-- 20261221030000 -- change the quantity on a PO's lines from the SILO canvas.
--
-- Blake 2026-12-21 in Test Company: "Change the qty on PO line X to 200" was
-- sent to PO Builder, because edit_po_lines stayed page-only with the landed
-- cost edits in 20261221020000. PO Builder's line save (v2/po-builder.html
-- saveLine) writes qty and retail_value = qty * retail_price in one update of
-- po_lines, refusing a negative qty, gated by po_builder_can_write(). This is
-- that save as the person (INVOKER, so their RLS decides) for the lines they
-- reviewed: each line must still hold the quantity they saw, all or nothing.
-- The canvas then runs the page's own Pipeline sync (v2/po-pipeline-sync.js),
-- as PO Builder does after a line save.
-- The row edit_po_lines becomes this review, behind the create pilot like
-- every canvas row (its gate is created before the row names it).
-- Idempotent.

create or replace function public.beacon_create_pilot_edit_po_lines()
returns boolean language sql stable security invoker set search_path = ''
as $g$ select public.beacon_create_pilot_gate('edit_po_lines') $g$;
revoke all on function public.beacon_create_pilot_edit_po_lines() from public, anon;
grant execute on function public.beacon_create_pilot_edit_po_lines() to authenticated;

create or replace function public.beacon_save_po_line_qty(p_po uuid, p_lines jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_po record;
  v_line jsonb;
  v_id uuid;
  v_from numeric;
  v_to numeric;
  v_ids uuid[] := '{}';
  v_done int := 0;
  v_out jsonb := '[]'::jsonb;
  v_row jsonb;
begin
  if auth.uid() is null or public.active_company_id() is null then
    raise exception 'Sign in to a workspace first' using errcode = '42501';
  end if;
  if not public.silo_operation_on_for_me('edit_po_lines') then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  if not coalesce(public.po_builder_can_write(), false) then
    raise exception 'Purchasing access in this company is required' using errcode = '42501';
  end if;
  if p_po is null or jsonb_typeof(p_lines) is distinct from 'array'
     or jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 200 then
    raise exception 'Review at least one line quantity on the selected PO' using errcode = '22023';
  end if;
  select h.id, h.po_name into v_po from public.po_headers h
   where h.id = p_po and h.company_entity_id = public.active_company_id();
  if not found then
    raise exception 'That PO is not in this workspace' using errcode = '42501';
  end if;

  for v_line in select e from jsonb_array_elements(p_lines) e loop
    begin
      v_id := (v_line ->> 'id')::uuid;
      v_from := (v_line ->> 'from')::numeric;
      v_to := (v_line ->> 'to')::numeric;
    exception when others then
      raise exception 'Each line needs its id and a quantity as a number' using errcode = '22023';
    end;
    if v_id is null or v_id = any(v_ids) or v_to is null or v_to < 0 or v_to > 10000000
       or v_to <> trunc(v_to) or v_to is not distinct from v_from then
      raise exception 'Each reviewed line appears once with a new whole quantity of 0 or more' using errcode = '22023';
    end if;
    v_ids := v_ids || v_id;
    update public.po_lines l
       set qty = v_to, retail_value = v_to * coalesce(l.retail_price, 0)
     where l.id = v_id and l.po_header_id = v_po.id and l.company_entity_id = public.active_company_id()
       and l.qty is not distinct from v_from
    returning jsonb_build_object('id', l.id, 'sku', l.sku_snapshot, 'qty', l.qty) into v_row;
    if v_row is null then
      raise exception 'A line changed since you reviewed it. Find the PO again.' using errcode = '40001';
    end if;
    v_out := v_out || v_row;
    v_done := v_done + 1;
    v_row := null;
  end loop;

  return jsonb_build_object('po_header_id', v_po.id, 'po_name', v_po.po_name, 'lines', v_out, 'changed', v_done);
end
$fn$;
revoke all on function public.beacon_save_po_line_qty(uuid, jsonb) from public, anon;
grant execute on function public.beacon_save_po_line_qty(uuid, jsonb) to authenticated;
comment on function public.beacon_save_po_line_qty(uuid, jsonb) is
  'Canvas review (v2/beacon-po-lines-review.mjs, mode qty): PO Builder''s line quantity save (qty and retail_value) for the lines a person reviewed; compare-and-set on each reviewed qty, all or nothing, as the caller, only while edit_po_lines is on for them. 20261221030000.';

-- edit_po_lines: the typed review, behind the pilot, keeping PO Builder's gate.
update public.silo_action_capabilities c
   set label = 'Change quantities on a PO''s lines',
       catalog_state = 'canvas',
       safeguards = '{}'::text[],
       service_args = coalesce(c.service_args, '{}'::jsonb)
                      || jsonb_build_object('beacon_pilot_previous_gate', coalesce(nullif(c.gate, 'beacon_create_pilot_edit_po_lines'), 'po_builder_can_write')),
       gate = 'beacon_create_pilot_edit_po_lines'
 where c.capability = 'edit_po_lines';
