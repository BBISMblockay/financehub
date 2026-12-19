-- Beacon tool-up (2026-12-19): a purchase order WITH ITS LINES from the
-- canvas, by the rules PO Builder's own save follows.
--
-- Same as 20261218091000's one-line draft in every rule, with a list of lines:
-- the PO Builder role (po_builder_can_write), the active workspace, the
-- factory's own name sequence (generate_next_po_name), the same header and
-- line columns, one transaction, and the request id as the header id so a
-- retry returns the first save instead of making a second PO. A line may have
-- no unit cost yet, as in PO Builder ("I don't know the cost yet"); the
-- person adds it there. The one-line function stays for anything already
-- calling it.

create or replace function public.beacon_save_po_draft_lines(
  p_company_id uuid, p_request_id uuid, p_factory_id uuid, p_lines jsonb, p_notes text default null
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  bound_company uuid := public.active_company_id();
  existing public.po_headers%rowtype;
  product public.products_master%rowtype;
  line jsonb;
  qty integer;
  cost numeric;
  saved_name text;
  request_fingerprint text;
  prior_fingerprint text;
  saved_id uuid;
  normal jsonb := '[]'::jsonb;
  seen uuid[] := '{}';
  pid uuid;
  n integer := 0;
begin
  if actor is null or bound_company is null or bound_company is distinct from p_company_id
     or not coalesce(public.po_builder_can_write(), false) then
    raise exception 'Purchasing access in this company is required' using errcode = '42501';
  end if;
  if p_request_id is null or p_factory_id is null or jsonb_typeof(p_lines) is distinct from 'array'
     or jsonb_array_length(p_lines) not between 1 and 50 or length(coalesce(p_notes, '')) > 1000 then
    raise exception 'Review the factory and between 1 and 50 lines' using errcode = '22023';
  end if;
  -- Every line checked and written down in one shape BEFORE anything is
  -- saved, so the fingerprint is of what will be written.
  for line in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(line) is distinct from 'object'
       or (line->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (line->>'quantity') !~ '^[0-9]{1,6}$'
       or (line ? 'unit_cost' and jsonb_typeof(line->'unit_cost') not in ('number', 'null'))
       or exists (select 1 from jsonb_object_keys(line) k where k not in ('product_id', 'quantity', 'unit_cost')) then
      raise exception 'Each line needs a catalog item and a quantity' using errcode = '22023';
    end if;
    pid := (line->>'product_id')::uuid;
    qty := (line->>'quantity')::integer;
    cost := case when jsonb_typeof(line->'unit_cost') = 'number' then (line->>'unit_cost')::numeric end;
    if qty not between 1 and 100000 or (cost is not null and (cost not between 0 and 1000000 or scale(cost) > 4)) then
      raise exception 'Review quantity and unit cost' using errcode = '22023';
    end if;
    if pid = any(seen) then
      raise exception 'Each catalog item appears once; change its quantity instead' using errcode = '22023';
    end if;
    seen := seen || pid;
    normal := normal || jsonb_build_array(jsonb_build_object('p', pid, 'q', qty, 'c', trim_scale(cost)));
  end loop;
  request_fingerprint := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    jsonb_build_array('lines', p_factory_id, normal, nullif(btrim(p_notes), ''))::text, 'UTF8')), 'hex');

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 71));
  select fingerprint into prior_fingerprint from public.beacon_catalog_po_requests
    where request_id = p_request_id and company_entity_id = p_company_id and actor_id = actor;
  if found then
    if prior_fingerprint is distinct from request_fingerprint then
      raise exception 'This request already belongs to different draft details' using errcode = '22023';
    end if;
    select * into existing from public.po_headers
      where id = p_request_id and company_entity_id = p_company_id and created_by = actor;
    if not found then
      raise exception 'This request already saved a purchase order that is no longer accessible' using errcode = '22023';
    end if;
    return jsonb_build_object('po_header_id', existing.id, 'po_name', existing.po_name, 'status', existing.status,
      'lines', (select count(*) from public.po_lines l where l.po_header_id = existing.id), 'repeated', true);
  end if;

  if not exists (select 1 from public.factories where id = p_factory_id and company_entity_id = p_company_id and is_active) then
    raise exception 'Select an active factory in this company' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(seen) s(id)
              where not exists (select 1 from public.products_master m
                                 where m.id = s.id and m.company_entity_id = p_company_id
                                   and nullif(btrim(m.sku), '') is not null)) then
    raise exception 'Select catalog SKUs in this company' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_factory_id::text, 72));
  saved_name := public.generate_next_po_name(p_factory_id);
  insert into public.po_headers(id, company_entity_id, po_name, factory_id, order_date, status,
    is_new_product_po, wholesale_triggered, notes, created_by, beacon_request_fingerprint)
  values (p_request_id, p_company_id, saved_name, p_factory_id, public.silo_business_today(), 'Draft',
    false, false, nullif(btrim(p_notes), ''), actor, request_fingerprint)
  on conflict (lower(po_name)) where po_name is not null and btrim(po_name) <> '' do nothing
  returning id into saved_id;
  if saved_id is null then
    saved_name := 'BCN-' || p_request_id::text;
    insert into public.po_headers(id, company_entity_id, po_name, factory_id, order_date, status,
      is_new_product_po, wholesale_triggered, notes, created_by, beacon_request_fingerprint)
    values (p_request_id, p_company_id, saved_name, p_factory_id, public.silo_business_today(), 'Draft',
      false, false, nullif(btrim(p_notes), ''), actor, request_fingerprint);
  end if;

  for line in select value from jsonb_array_elements(normal) loop
    select * into product from public.products_master where id = (line->>'p')::uuid and company_entity_id = p_company_id;
    qty := (line->>'q')::integer;
    cost := (line->>'c')::numeric;
    insert into public.po_lines(company_entity_id, po_header_id, product_master_id, product_type_snapshot,
      title_snapshot, variant_title_snapshot, sku_snapshot, upc_snapshot, barcode_snapshot,
      retail_price, unit_cost, qty, retail_value)
    values (p_company_id, p_request_id, product.id, product.product_type, product.product_title,
      product.variant_title, product.sku, coalesce(product.upc, product.barcode), coalesce(product.barcode, product.upc),
      product.msrp, cost, qty, coalesce(product.msrp, 0) * qty);
    n := n + 1;
  end loop;

  return jsonb_build_object('po_header_id', p_request_id, 'po_name', saved_name, 'status', 'Draft', 'lines', n, 'repeated', false);
end;
$$;

revoke all on function public.beacon_save_po_draft_lines(uuid,uuid,uuid,jsonb,text) from public, anon;
grant execute on function public.beacon_save_po_draft_lines(uuid,uuid,uuid,jsonb,text) to authenticated;
