-- An explicit Save draft creates the header and its first catalog line in
-- one transaction. Same PO Builder roles, name generation and table RLS.
-- Retain the original request even if a PO is edited or deleted later.
-- Authenticated callers may read only their own active-workspace records;
-- the insert trigger records the claim atomically with its draft.
create table if not exists public.beacon_catalog_po_requests (
  request_id uuid primary key,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  actor_id uuid not null,
  fingerprint text not null
);
alter table public.beacon_catalog_po_requests enable row level security;
revoke all on public.beacon_catalog_po_requests from public, anon, authenticated;
grant select on public.beacon_catalog_po_requests to authenticated;
drop policy if exists beacon_catalog_po_requests_own on public.beacon_catalog_po_requests;
create policy beacon_catalog_po_requests_own on public.beacon_catalog_po_requests
  for select to authenticated using (actor_id = auth.uid() and company_entity_id = public.active_company_id());

alter table public.po_headers add column if not exists beacon_request_fingerprint text;
create or replace function public.record_beacon_catalog_po_request()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.beacon_request_fingerprint is not null then
    if auth.uid() is null or new.created_by is distinct from auth.uid()
       or new.company_entity_id is distinct from public.active_company_id()
       or new.beacon_request_fingerprint !~ '^[a-f0-9]{64}$' then
      raise exception 'Draft receipt scope is invalid' using errcode = '42501';
    end if;
    insert into public.beacon_catalog_po_requests(request_id, company_entity_id, actor_id, fingerprint)
    values (new.id, new.company_entity_id, new.created_by, new.beacon_request_fingerprint);
  end if;
  return new;
end;
$$;
revoke all on function public.record_beacon_catalog_po_request() from public, anon, authenticated;
drop trigger if exists record_beacon_catalog_po_request on public.po_headers;
create trigger record_beacon_catalog_po_request after insert on public.po_headers
  for each row execute function public.record_beacon_catalog_po_request();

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
  request_fingerprint text;
  prior_fingerprint text;
  saved_id uuid;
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
  request_fingerprint := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    jsonb_build_array(p_factory_id, p_product_id, p_quantity, trim_scale(p_unit_cost),
      nullif(btrim(p_notes), ''))::text, 'UTF8')), 'hex');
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
    is_new_product_po, wholesale_triggered, notes, created_by, beacon_request_fingerprint)
  values (p_request_id, p_company_id, saved_name, p_factory_id, public.silo_business_today(), 'Draft',
    false, false, nullif(btrim(p_notes), ''), actor, request_fingerprint)
  on conflict (lower(po_name)) where po_name is not null and btrim(po_name) <> '' do nothing
  returning id into saved_id;

  if saved_id is null then
    -- A different writer/factory may share this globally unique name.
    -- Alternate draft names stay outside the legacy factory/year sequencer.
    saved_name := 'BCN-' || p_request_id::text;
    insert into public.po_headers(id, company_entity_id, po_name, factory_id, order_date, status,
      is_new_product_po, wholesale_triggered, notes, created_by, beacon_request_fingerprint)
    values (p_request_id, p_company_id, saved_name, p_factory_id, public.silo_business_today(), 'Draft',
      false, false, nullif(btrim(p_notes), ''), actor, request_fingerprint);
  end if;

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
