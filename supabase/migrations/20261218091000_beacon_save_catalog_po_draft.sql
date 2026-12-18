-- An explicit Save draft creates the header and its first catalog line in
-- one transaction. Same PO Builder roles, name generation and table RLS.
create or replace function public.beacon_save_catalog_po_draft(
  p_company_id uuid, p_request_id uuid, p_factory_id uuid, p_product_id uuid,
  p_quantity integer, p_unit_cost numeric, p_notes text default null
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  bound_company uuid := public.active_company_id();
  existing public.po_headers%rowtype;
  product public.products_master%rowtype;
  saved_name text;
begin
  if actor is null or bound_company is null or bound_company is distinct from p_company_id
     or not coalesce(public.po_builder_can_write(), false) then
    raise exception 'Purchasing access in this company is required' using errcode = '42501';
  end if;
  if p_request_id is null or p_factory_id is null or p_product_id is null
     or p_quantity is null or not (p_quantity between 1 and 100000)
     or p_unit_cost is null or not (p_unit_cost between 0 and 1000000)
     or scale(p_unit_cost) > 4 or length(coalesce(p_notes, '')) > 1000 then
    raise exception 'Review factory, catalog item, quantity and unit cost' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 71));
  select * into existing from public.po_headers where id = p_request_id;
  if found then
    if existing.company_entity_id is distinct from p_company_id or existing.created_by is distinct from actor then
      raise exception 'Request reference unavailable' using errcode = '42501';
    end if;
    return jsonb_build_object('po_header_id', existing.id, 'po_name', existing.po_name, 'status', existing.status, 'repeated', true);
  end if;

  if not exists (select 1 from public.factories where id = p_factory_id and company_entity_id = p_company_id and is_active) then
    raise exception 'Select an active factory in this company' using errcode = '22023';
  end if;
  select * into product from public.products_master where id = p_product_id and company_entity_id = p_company_id;
  if not found or nullif(btrim(product.sku), '') is null then
    raise exception 'Select a catalog SKU in this company' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_factory_id::text, 72));
  saved_name := public.generate_next_po_name(p_factory_id);

  insert into public.po_headers(id, company_entity_id, po_name, factory_id, order_date, status,
    is_new_product_po, wholesale_triggered, notes, created_by)
  values (p_request_id, p_company_id, saved_name, p_factory_id, public.silo_business_today(), 'Draft',
    false, false, nullif(btrim(p_notes), ''), actor);

  insert into public.po_lines(company_entity_id, po_header_id, product_master_id, product_type_snapshot,
    title_snapshot, variant_title_snapshot, sku_snapshot, upc_snapshot, barcode_snapshot,
    retail_price, unit_cost, qty, retail_value)
  values (p_company_id, p_request_id, product.id, product.product_type, product.product_title,
    product.variant_title, product.sku, coalesce(product.upc, product.barcode), coalesce(product.barcode, product.upc),
    product.msrp, p_unit_cost, p_quantity, coalesce(product.msrp, 0) * p_quantity);

  return jsonb_build_object('po_header_id', p_request_id, 'po_name', saved_name, 'status', 'Draft', 'repeated', false);
end;
$$;

revoke all on function public.beacon_save_catalog_po_draft(uuid,uuid,uuid,uuid,integer,numeric,text) from public, anon;
grant execute on function public.beacon_save_catalog_po_draft(uuid,uuid,uuid,uuid,integer,numeric,text) to authenticated;
