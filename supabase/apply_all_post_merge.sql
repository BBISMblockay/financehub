-- =============================================================================
-- SILO: apply all PO builder + costing + profile migrations
-- Run entire file in Supabase SQL Editor (safe to re-run).
-- Prerequisite for /v2/po-builder.html and /v2/po-costing.html
-- =============================================================================

-- >>> SECTION 1: PO BUILDER (run first — creates po_headers / po_lines)
-- =============================================================================
-- SILO PO Builder module (prerequisite for PO costing)
-- Run in Supabase SQL Editor BEFORE 20260521120000_po_costing_module.sql
--
-- Creates: factories (if missing), po_headers, po_lines, list/report views,
--          generate_next_po_name(), RLS for purchasing/finance roles.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Factories (PO builder depends on this; skip if you already maintain it)
-- ---------------------------------------------------------------------------

create table if not exists public.factories (
  id uuid primary key default gen_random_uuid(),
  factory_name text not null,
  short_code text,
  contact_name text,
  contact_email text,
  contact_phone text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists factories_factory_name_idx on public.factories (factory_name);
create unique index if not exists factories_short_code_uidx
  on public.factories (lower(short_code))
  where short_code is not null and btrim(short_code) <> '';

-- ---------------------------------------------------------------------------
-- PO headers & lines
-- ---------------------------------------------------------------------------

create table if not exists public.po_headers (
  id uuid primary key default gen_random_uuid(),
  po_name text,
  factory_id uuid references public.factories(id) on delete restrict,

  order_date date,
  req_ship_date date,
  expected_arrival_date date,
  date_bucket text,

  status text not null default 'Draft',
  wholesale_triggered boolean not null default false,
  is_new_product_po boolean not null default false,

  notes text,
  internal_notes text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id)
);

create index if not exists po_headers_factory_id_idx on public.po_headers (factory_id);
create index if not exists po_headers_status_idx on public.po_headers (status);
create index if not exists po_headers_order_date_idx on public.po_headers (order_date desc);
create unique index if not exists po_headers_po_name_uidx
  on public.po_headers (lower(po_name))
  where po_name is not null and btrim(po_name) <> '';

create table if not exists public.po_lines (
  id uuid primary key default gen_random_uuid(),
  po_header_id uuid not null references public.po_headers(id) on delete cascade,

  -- Optional link to catalog (no FK — products_master may pre-exist separately)
  product_master_id uuid,

  product_type_snapshot text,
  title_snapshot text,
  variant_title_snapshot text,
  sku_snapshot text,
  upc_snapshot text,
  barcode_snapshot text,

  retail_price numeric(12, 2),
  unit_cost numeric(12, 4),
  qty numeric(12, 2) not null default 0,
  retail_value numeric(14, 2),

  line_notes text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists po_lines_po_header_id_idx on public.po_lines (po_header_id);
create index if not exists po_lines_sku_snapshot_idx on public.po_lines (sku_snapshot);
create index if not exists po_lines_created_at_idx on public.po_lines (created_at);

-- ---------------------------------------------------------------------------
-- updated_at triggers (shared function; safe if already exists)
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists factories_set_updated_at on public.factories;
create trigger factories_set_updated_at
  before update on public.factories
  for each row execute function public.set_updated_at();

drop trigger if exists po_headers_set_updated_at on public.po_headers;
create trigger po_headers_set_updated_at
  before update on public.po_headers
  for each row execute function public.set_updated_at();

drop trigger if exists po_lines_set_updated_at on public.po_lines;
create trigger po_lines_set_updated_at
  before update on public.po_lines
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Auto PO name: {SHORT}-{YYYY}-{seq}
-- ---------------------------------------------------------------------------

create or replace function public.generate_next_po_name(p_factory_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prefix text;
  v_year text;
  v_pattern text;
  v_max_seq int;
  v_next int;
begin
  select upper(coalesce(nullif(btrim(f.short_code), ''), left(regexp_replace(f.factory_name, '[^A-Za-z0-9]', '', 'g'), 6)))
  into v_prefix
  from public.factories f
  where f.id = p_factory_id;

  if v_prefix is null or v_prefix = '' then
    raise exception 'Factory not found for id %', p_factory_id;
  end if;

  v_year := to_char(current_date, 'YYYY');
  v_pattern := v_prefix || '-' || v_year || '-%';

  select coalesce(max(
    nullif(regexp_replace(h.po_name, '^.*-([0-9]+)$', '\1'), h.po_name)::int
  ), 0)
  into v_max_seq
  from public.po_headers h
  where h.factory_id = p_factory_id
    and h.po_name ilike v_pattern;

  v_next := v_max_seq + 1;
  return v_prefix || '-' || v_year || '-' || lpad(v_next::text, 3, '0');
end;
$$;

grant execute on function public.generate_next_po_name(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------------

-- NOTE (2026-07-02): these three view definitions are synced from the live DB
-- (pg_get_viewdef). The originals predated po_headers.pdf_url / created_by and
-- po_lines.product_master_id / line_notes; CREATE OR REPLACE VIEW cannot
-- reorder columns, so re-running the stale definitions aborted this script
-- ("cannot change name of view column \"pdf_url\" to \"created_at\"").

create or replace view public.v_po_header_summary
with (security_invoker = true) as
select
  ph.id,
  ph.po_name,
  ph.factory_id,
  f.factory_name,
  ph.order_date,
  ph.req_ship_date,
  ph.expected_arrival_date,
  ph.date_bucket,
  ph.status,
  ph.wholesale_triggered,
  ph.is_new_product_po,
  ph.notes,
  ph.internal_notes,
  ph.pdf_url,
  ph.created_by,
  ph.created_at,
  ph.updated_at,
  coalesce(sum(pl.qty), 0::bigint) as total_units,
  coalesce(sum(pl.retail_value), 0::numeric)::numeric(14,2) as total_retail_value,
  coalesce(sum(pl.unit_cost * pl.qty::numeric), 0::numeric)::numeric(14,2) as total_estimated_cost
from public.po_headers ph
left join public.factories f on f.id = ph.factory_id
left join public.po_lines pl on pl.po_header_id = ph.id
group by
  ph.id, ph.po_name, ph.factory_id, f.factory_name,
  ph.order_date, ph.req_ship_date, ph.expected_arrival_date, ph.date_bucket,
  ph.status, ph.wholesale_triggered, ph.is_new_product_po,
  ph.notes, ph.internal_notes, ph.pdf_url, ph.created_by, ph.created_at, ph.updated_at;

create or replace view public.v_po_incoming_lines
with (security_invoker = true) as
select
  h.id as po_header_id,
  h.po_name,
  h.factory_id,
  f.factory_name,
  h.status,
  h.order_date,
  h.req_ship_date,
  h.expected_arrival_date,
  h.date_bucket,
  h.wholesale_triggered,
  h.is_new_product_po,
  h.created_at as po_created_at,
  l.id as po_line_id,
  l.product_master_id,
  l.product_type_snapshot as product_type,
  l.title_snapshot as product_title,
  l.variant_title_snapshot as variant_title,
  l.sku_snapshot as sku,
  l.upc_snapshot as upc,
  l.qty,
  l.retail_price,
  l.unit_cost,
  coalesce(l.retail_value, coalesce(l.qty, 0)::numeric * coalesce(l.retail_price, 0::numeric)) as retail_value,
  coalesce(l.qty, 0)::numeric * coalesce(l.unit_cost, 0::numeric) as estimated_cost,
  l.line_notes
from public.po_headers h
left join public.factories f on f.id = h.factory_id
left join public.po_lines l on l.po_header_id = h.id;

create or replace view public.v_po_incoming_summary
with (security_invoker = true) as
select
  po_header_id as id,
  po_name,
  factory_id,
  factory_name,
  status,
  order_date,
  req_ship_date,
  expected_arrival_date,
  date_bucket,
  wholesale_triggered,
  is_new_product_po,
  po_created_at,
  count(po_line_id) as line_count,
  count(distinct product_title) as style_count,
  sum(coalesce(qty, 0)) as total_units,
  sum(coalesce(retail_value, 0::numeric)) as total_retail_value,
  sum(coalesce(estimated_cost, 0::numeric)) as total_estimated_cost,
  sum(coalesce(retail_value, 0::numeric)) - sum(coalesce(estimated_cost, 0::numeric)) as retail_cost_spread
from public.v_po_incoming_lines
group by
  po_header_id, po_name, factory_id, factory_name, status, order_date,
  req_ship_date, expected_arrival_date, date_bucket, wholesale_triggered,
  is_new_product_po, po_created_at;

-- Open PO lines for planning scenarios (non-closed / non-cancelled)
-- NOTE (2026-07-02): synced from the live DB (pg_get_viewdef) — the original
-- definition predated planning-scenarios v2 columns (factory_id,
-- product_master_id, product_key, retail_price, unit_cost) and the stricter
-- status filter; CREATE OR REPLACE VIEW cannot reorder/drop view columns.
create or replace view public.v_po_open_planning_lines
with (security_invoker = true) as
select
  h.id as po_header_id,
  h.po_name,
  h.status,
  h.factory_id,
  f.factory_name,
  h.order_date,
  h.req_ship_date,
  h.expected_arrival_date,
  coalesce(h.expected_arrival_date, h.req_ship_date, h.order_date) as planning_date,
  to_char(coalesce(h.expected_arrival_date, h.req_ship_date, h.order_date)::timestamptz, 'YYYY-MM') as month_key,
  h.date_bucket,
  l.id as po_line_id,
  l.product_master_id,
  l.product_type_snapshot as product_type,
  l.title_snapshot as product_title,
  lower(regexp_replace(regexp_replace(regexp_replace(coalesce(l.title_snapshot, ''), '[''"]', '', 'g'), '&', 'and', 'g'), '[^a-zA-Z0-9]+', '-', 'g')) as product_key_raw,
  trim(both '-' from lower(regexp_replace(regexp_replace(regexp_replace(coalesce(l.title_snapshot, ''), '[''"]', '', 'g'), '&', 'and', 'g'), '[^a-zA-Z0-9]+', '-', 'g'))) as product_key,
  l.variant_title_snapshot as variant_title,
  l.sku_snapshot as sku,
  l.upc_snapshot as upc,
  coalesce(l.qty, 0) as incoming_units,
  coalesce(l.retail_price, 0::numeric) as retail_price,
  coalesce(l.unit_cost, 0::numeric) as unit_cost,
  coalesce(l.retail_value, coalesce(l.qty, 0)::numeric * coalesce(l.retail_price, 0::numeric)) as incoming_retail_value,
  coalesce(l.qty, 0)::numeric * coalesce(l.unit_cost, 0::numeric) as incoming_cost
from public.po_headers h
left join public.factories f on f.id = h.factory_id
left join public.po_lines l on l.po_header_id = h.id
where h.status = any (array['Approved', 'Sent to Factory', 'Confirmed', 'In Production', 'Shipped', 'In Transit', 'Partially Received'])
  and coalesce(l.qty, 0) <> 0;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.factories enable row level security;
alter table public.po_headers enable row level security;
alter table public.po_lines enable row level security;

create or replace function public.po_builder_can_write()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and lower(coalesce(role::text, 'user')) in (
        'owner', 'admin'
      )
  );
$$;

drop policy if exists factories_select_auth on public.factories;
create policy factories_select_auth
  on public.factories for select to authenticated
  using (true);

drop policy if exists factories_write_auth on public.factories;
create policy factories_write_auth
  on public.factories for all to authenticated
  using (public.po_builder_can_write())
  with check (public.po_builder_can_write());

drop policy if exists po_headers_select_auth on public.po_headers;
create policy po_headers_select_auth
  on public.po_headers for select to authenticated
  using (true);

drop policy if exists po_headers_write_auth on public.po_headers;
create policy po_headers_write_auth
  on public.po_headers for all to authenticated
  using (public.po_builder_can_write())
  with check (public.po_builder_can_write());

drop policy if exists po_lines_select_auth on public.po_lines;
create policy po_lines_select_auth
  on public.po_lines for select to authenticated
  using (true);

drop policy if exists po_lines_write_auth on public.po_lines;
create policy po_lines_write_auth
  on public.po_lines for all to authenticated
  using (public.po_builder_can_write())
  with check (public.po_builder_can_write());

grant select on public.v_po_header_summary to authenticated;
grant select on public.v_po_incoming_summary to authenticated;
grant select on public.v_po_incoming_lines to authenticated;
grant select on public.v_po_open_planning_lines to authenticated;

-- >>> SECTION 2: PO COSTING
-- =============================================================================
-- SILO PO Costing module
-- Run in Supabase SQL Editor (or via CLI) before using /v2/po-costing.html DB mode.
--
-- Workflow:
--   1. PO created in PO builder (po_headers + po_lines)
--   2. FOB stage: prior SKU costs and/or factory invoice → po_costing (phase=fob)
--   3. Mark shipped → shipped_at set, phase=freight
--   4. Freight stage: split freight/duty/misc to lines → landed_unit persisted
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.po_costing (
  id uuid primary key default gen_random_uuid(),
  po_header_id uuid not null references public.po_headers(id) on delete cascade,

  phase text not null default 'fob'
    check (phase in ('fob', 'freight', 'final')),

  cost_source text
    check (cost_source is null or cost_source in ('prior_sku', 'factory_invoice', 'manual', 'mixed')),

  -- Factory invoice (FOB stage)
  factory_invoice_ref text,
  factory_invoice_date date,
  factory_invoice_amount numeric(14, 2),
  fob_notes text,
  fob_locked_at timestamptz,

  -- Freight (after ship)
  freight_amount numeric(14, 2) not null default 0,
  duty_pct numeric(8, 4) not null default 0,
  misc_amount numeric(14, 2) not null default 0,
  alloc_method text not null default 'proportional'
    check (alloc_method in ('proportional', 'per_unit')),
  freight_invoice_ref text,
  freight_notes text,

  shipped_at timestamptz,
  freight_applied_at timestamptz,

  fob_total numeric(14, 2),
  duty_amount numeric(14, 2),
  landed_total numeric(14, 2),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),

  constraint po_costing_po_header_id_key unique (po_header_id)
);

create index if not exists po_costing_po_header_id_idx on public.po_costing (po_header_id);
create index if not exists po_costing_phase_idx on public.po_costing (phase);

create table if not exists public.po_costing_lines (
  id uuid primary key default gen_random_uuid(),
  po_costing_id uuid not null references public.po_costing(id) on delete cascade,
  po_line_id uuid not null references public.po_lines(id) on delete cascade,

  fob_unit numeric(12, 4),
  cost_source text
    check (cost_source is null or cost_source in ('prior_sku', 'factory_invoice', 'manual', 'po_line')),

  prior_po_header_id uuid references public.po_headers(id) on delete set null,
  prior_unit_cost numeric(12, 4),
  prior_landed_unit numeric(12, 4),

  freight_alloc numeric(12, 2),
  duty_alloc numeric(12, 2),
  misc_alloc numeric(12, 2),
  landed_unit numeric(12, 4),
  landed_ext numeric(14, 2),

  line_notes text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint po_costing_lines_costing_line_key unique (po_costing_id, po_line_id),
  constraint po_costing_lines_po_line_id_key unique (po_line_id)
);

create index if not exists po_costing_lines_costing_id_idx on public.po_costing_lines (po_costing_id);
create index if not exists po_costing_lines_po_line_id_idx on public.po_costing_lines (po_line_id);

-- ---------------------------------------------------------------------------
-- updated_at trigger
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists po_costing_set_updated_at on public.po_costing;
create trigger po_costing_set_updated_at
  before update on public.po_costing
  for each row execute function public.set_updated_at();

drop trigger if exists po_costing_lines_set_updated_at on public.po_costing_lines;
create trigger po_costing_lines_set_updated_at
  before update on public.po_costing_lines
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Reporting view (safe to query from PO costing + report pages)
-- ---------------------------------------------------------------------------

create or replace view public.v_po_costing_summary as
select
  ph.id as po_header_id,
  ph.po_name,
  ph.status as po_status,
  ph.order_date,
  ph.req_ship_date,
  pc.id as po_costing_id,
  pc.phase,
  pc.cost_source,
  pc.factory_invoice_ref,
  pc.factory_invoice_date,
  pc.factory_invoice_amount,
  pc.freight_amount,
  pc.duty_pct,
  pc.misc_amount,
  pc.alloc_method,
  pc.freight_invoice_ref,
  pc.shipped_at,
  pc.freight_applied_at,
  pc.fob_total,
  pc.duty_amount,
  pc.landed_total,
  pc.fob_locked_at,
  pc.updated_at as costing_updated_at,
  coalesce(sum(pcl.landed_ext), 0) as line_landed_sum,
  count(pcl.id) as costing_line_count
from public.po_headers ph
left join public.po_costing pc on pc.po_header_id = ph.id
left join public.po_costing_lines pcl on pcl.po_costing_id = pc.id
group by
  ph.id, ph.po_name, ph.status, ph.order_date, ph.req_ship_date,
  pc.id, pc.phase, pc.cost_source, pc.factory_invoice_ref, pc.factory_invoice_date,
  pc.factory_invoice_amount, pc.freight_amount, pc.duty_pct, pc.misc_amount,
  pc.alloc_method, pc.freight_invoice_ref, pc.shipped_at, pc.freight_applied_at,
  pc.fob_total, pc.duty_amount, pc.landed_total, pc.fob_locked_at, pc.updated_at;

-- Prior SKU / landed lookup (latest line per SKU across other POs)
create or replace view public.v_po_sku_prior_cost as
select distinct on (pl.sku_snapshot)
  pl.sku_snapshot,
  pl.unit_cost as fob_unit_cost,
  pcl.landed_unit as prior_landed_unit,
  pcl.fob_unit as prior_costing_fob,
  pl.po_header_id,
  ph.po_name,
  ph.order_date,
  pc.phase as costing_phase,
  pl.created_at as line_created_at
from public.po_lines pl
join public.po_headers ph on ph.id = pl.po_header_id
left join public.po_costing pc on pc.po_header_id = ph.id
left join public.po_costing_lines pcl on pcl.po_line_id = pl.id
where pl.sku_snapshot is not null
  and btrim(pl.sku_snapshot) <> ''
order by pl.sku_snapshot, pl.created_at desc;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.po_costing enable row level security;
alter table public.po_costing_lines enable row level security;

-- Helper: active users with purchasing/finance access
create or replace function public.po_costing_can_write()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and lower(coalesce(role::text, 'user')) in (
        'owner', 'admin'
      )
  );
$$;

drop policy if exists po_costing_select_auth on public.po_costing;
create policy po_costing_select_auth
  on public.po_costing for select to authenticated
  using (true);

drop policy if exists po_costing_write_auth on public.po_costing;
create policy po_costing_write_auth
  on public.po_costing for all to authenticated
  using (public.po_costing_can_write())
  with check (public.po_costing_can_write());

drop policy if exists po_costing_lines_select_auth on public.po_costing_lines;
create policy po_costing_lines_select_auth
  on public.po_costing_lines for select to authenticated
  using (true);

drop policy if exists po_costing_lines_write_auth on public.po_costing_lines;
create policy po_costing_lines_write_auth
  on public.po_costing_lines for all to authenticated
  using (public.po_costing_can_write())
  with check (public.po_costing_can_write());

grant select on public.v_po_costing_summary to authenticated;
grant select on public.v_po_sku_prior_cost to authenticated;

-- ---------------------------------------------------------------------------
-- Optional: extend existing PO list view (run manually if you own the view)
-- ---------------------------------------------------------------------------
-- If you maintain v_po_header_summary, add landed columns, e.g.:
--
-- create or replace view public.v_po_header_summary as
--   select h.*, pc.phase as costing_phase, pc.landed_total, pc.shipped_at
--   from ... existing definition ...
--   left join public.po_costing pc on pc.po_header_id = h.id;

-- ---------------------------------------------------------------------------
-- Migrate legacy [SILO_COSTING] blocks from internal_notes (one-time)
-- ---------------------------------------------------------------------------
-- After deploy, run from SQL or call PoCostingLib.migrateLegacyNotes in app:
--
-- See comment in pages/po-costing-lib.js — migration reads JSON from internal_notes.

-- >>> SECTION 3: PROFILES
-- =============================================================================
-- Profiles: allow signed-in users to read and update their own row
-- Run after po_costing migration (or standalone).
-- =============================================================================

-- Users can read their own profile
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
  on public.profiles for select to authenticated
  using (id = auth.uid());

-- Users can update safe fields on their own profile
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Optional column if missing (safe no-op if exists)
alter table public.profiles
  add column if not exists default_page text;

comment on column public.profiles.default_page is 'Internal path for post-login redirect (e.g. /v2/cashflow.html)';
-- =============================================================================
-- Launch Workbench: allow authenticated CRUD (including DELETE) on child tables
-- Run in Supabase SQL Editor if product/initiative delete fails silently.
-- Safe to re-run (drops/recreates policies).
-- =============================================================================

do $policy$
declare
  t text;
begin
  foreach t in array array[
    'launch_calendar',
    'launch_product_readiness',
    'launch_channel_items',
    'launch_tasks',
    'launch_assets',
    'launch_comments',
    'launch_system_links'
  ]
  loop
    if exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = t
    ) then
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists %I_auth_all on public.%I', t, t);
      execute format(
        'create policy %I_auth_all on public.%I for all to authenticated using (true) with check (true)',
        t, t
      );
      raise notice 'Launch Workbench policy applied: %', t;
    else
      raise notice 'Skip (table missing): %', t;
    end if;
  end loop;
end
$policy$;

-- =============================================================================
-- Launch Workbench: storage bucket for launch hero images
-- Fixes: "Save failed: Bucket not found" when uploading in Edit Launch Container
-- Run in Supabase SQL Editor (safe to re-run).
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'launch-images',
  'launch-images',
  true,
  10485760,
  array['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- storage.objects policies (upload path: launches/{launchId}-{timestamp}.ext)
drop policy if exists launch_images_public_read on storage.objects;
create policy launch_images_public_read
  on storage.objects for select
  using (bucket_id = 'launch-images');

drop policy if exists launch_images_auth_insert on storage.objects;
create policy launch_images_auth_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'launch-images'
    and (storage.foldername(name))[1] = 'launches'
  );

drop policy if exists launch_images_auth_update on storage.objects;
create policy launch_images_auth_update
  on storage.objects for update to authenticated
  using (bucket_id = 'launch-images')
  with check (bucket_id = 'launch-images');

drop policy if exists launch_images_auth_delete on storage.objects;
create policy launch_images_auth_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'launch-images');

-- >>> SECTION 8: SAMPLE IMAGES BUCKET (migration 20260603170000)
-- =============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'sample-images',
  'sample-images',
  true,
  10485760,
  array['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists sample_images_public_read on storage.objects;
create policy sample_images_public_read
  on storage.objects for select
  using (bucket_id = 'sample-images');

drop policy if exists sample_images_auth_insert on storage.objects;
create policy sample_images_auth_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'sample-images'
    and (storage.foldername(name))[1] = 'samples'
  );

drop policy if exists sample_images_auth_update on storage.objects;
create policy sample_images_auth_update
  on storage.objects for update to authenticated
  using (bucket_id = 'sample-images')
  with check (bucket_id = 'sample-images');

drop policy if exists sample_images_auth_delete on storage.objects;
create policy sample_images_auth_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'sample-images');

-- >>> SECTION 9: PRODUCT SAMPLES sample_ref auto-generation (migration 20260603180000)
-- =============================================================================
create sequence if not exists public.product_samples_ref_seq start 1;

create or replace function public.generate_sample_ref()
returns trigger language plpgsql as $$
begin
  if new.sample_ref is null or new.sample_ref = '' then
    new.sample_ref := 'SMPL-' || to_char(now(), 'YYYY') || '-' ||
                      lpad(nextval('public.product_samples_ref_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;

drop trigger if exists product_samples_set_ref on public.product_samples;
create trigger product_samples_set_ref
  before insert on public.product_samples
  for each row execute function public.generate_sample_ref();

-- >>> SECTION 10: PRODUCT SAMPLES date stamps + product link (migration 20260603190000)
-- =============================================================================
alter table public.product_samples
  add column if not exists received_at            date,
  add column if not exists sent_at                date,
  add column if not exists warehouse_ready_at     date,
  add column if not exists picked_up_at           date,
  add column if not exists photo_received_at      date,
  add column if not exists product_title_snapshot text;

-- >>> SECTION 12: PRODUCT TRACKER (migration 20260604000000)
-- =============================================================================
create table if not exists public.product_tracker (
  id                    uuid primary key default gen_random_uuid(),
  product_title         text not null,
  manufacturer          text,
  factory_id            uuid references public.factories(id) on delete set null,
  product_type          text,
  collection            text,
  launch_id             uuid references public.launch_calendar(id) on delete set null,
  product_master_id     uuid references public.products_master(id) on delete set null,
  product_title_snapshot text,
  bulk_eta              date,
  on_hand               text,
  size_requests         text,
  sizes_ready_warehouse text,
  sizes_picked_up       text,
  photo_complete        text not null default 'pending',
  copy_complete         boolean not null default false,
  is_live               boolean not null default false,
  notes                 text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists product_tracker_launch_idx on public.product_tracker (launch_id);
create index if not exists product_tracker_master_idx on public.product_tracker (product_master_id);

alter table public.product_tracker enable row level security;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

drop trigger if exists product_tracker_updated_at on public.product_tracker;
create trigger product_tracker_updated_at
  before update on public.product_tracker
  for each row execute function public.set_updated_at();

drop policy if exists "product_tracker_select" on public.product_tracker;
create policy "product_tracker_select" on public.product_tracker
  for select to authenticated using (true);

drop policy if exists "product_tracker_insert" on public.product_tracker;
create policy "product_tracker_insert" on public.product_tracker
  for insert to authenticated
  with check (
    exists (select 1 from public.profiles where id = auth.uid() and role::text in ('owner','admin'))
  );

drop policy if exists "product_tracker_update" on public.product_tracker;
create policy "product_tracker_update" on public.product_tracker
  for update to authenticated
  using (
    exists (select 1 from public.profiles where id = auth.uid() and role::text in ('owner','admin'))
  );

drop policy if exists "product_tracker_delete" on public.product_tracker;
create policy "product_tracker_delete" on public.product_tracker
  for delete to authenticated
  using (
    exists (select 1 from public.profiles where id = auth.uid() and role::text in ('owner','admin'))
  );

-- >>> SECTION 11: LAUNCH TASK ASSIGNEE (migration 20260603140000)
-- =============================================================================
alter table public.launch_tasks
  add column if not exists assigned_to_user_id uuid references auth.users(id) on delete set null,
  add column if not exists assigned_to_name text;

-- >>> SECTION 12: PAYMENT REQUESTS LEGACY IMPORT (migration 20260609000000)
-- =============================================================================
alter table public.payment_requests
  add column if not exists legacy_source text,
  add column if not exists legacy_url text,
  add column if not exists legacy_external_id text,
  add column if not exists imported_at timestamptz;

create unique index if not exists payment_requests_legacy_dedupe_uidx
  on public.payment_requests (legacy_source, legacy_external_id)
  where legacy_source is not null
    and legacy_external_id is not null
    and btrim(legacy_external_id) <> '';

-- >>> SECTION 13: INSERT COMPANY STAMP (migration 20260616060000)
-- =============================================================================
create or replace function public.stamp_company_entity_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.company_entity_id is null then
    new.company_entity_id := public.active_company_id();
  end if;
  return new;
end;
$$;

create or replace function public.attach_stamp_company_entity_id_triggers()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  for r in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema
     and t.table_name = c.table_name
    where c.table_schema = 'public'
      and c.column_name = 'company_entity_id'
      and t.table_type = 'BASE TABLE'
      and c.table_name not in ('inventory_on_hand', 'sales_by_day')
  loop
    execute format('drop trigger if exists stamp_company_entity_id on public.%I', r.table_name);
    execute format(
      'create trigger stamp_company_entity_id
         before insert on public.%I
         for each row
         execute function public.stamp_company_entity_id()',
      r.table_name
    );
  end loop;
end;
$$;

select public.attach_stamp_company_entity_id_triggers();


-- >>> SECTION 14: SHOPIFY INTEGRATION
-- =============================================================================
-- Creates: shopify_connections, sync_jobs, locations.shopify_location_id
-- =============================================================================

create table if not exists public.shopify_connections (
  id                    uuid primary key default gen_random_uuid(),
  company_entity_id     uuid not null references public.entities(id) on delete cascade,
  shop_domain           text not null,
  display_name          text,
  location_tag_prefix   text,
  credential_ref        text,
  access_token          text,
  api_version           text not null default '2025-01',
  sync_enabled          boolean not null default false,
  history_days_default  integer not null default 90,
  meta                  jsonb not null default '{}',
  is_active             boolean not null default true,
  location_id           bigint,
  last_tested_at        timestamptz,
  last_test_success     boolean,
  last_test_status      text check (last_test_status in ('ok', 'error')),
  last_test_error       text,
  shop_name             text,
  shop_currency         text,
  scopes_granted        jsonb not null default '[]',
  scopes_missing        jsonb not null default '[]',
  scopes_checked_at     timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  created_by            uuid references auth.users(id),
  updated_by            uuid references auth.users(id),
  unique (company_entity_id, shop_domain)
);

alter table public.shopify_connections enable row level security;

drop policy if exists "shopify_connections_select" on public.shopify_connections;
drop policy if exists "shopify_connections_write"  on public.shopify_connections;

create policy "shopify_connections_select" on public.shopify_connections
  for select using (company_entity_id = active_company_id());

create policy "shopify_connections_write" on public.shopify_connections
  for all using    (company_entity_id = active_company_id() and is_admin_user())
  with check       (company_entity_id = active_company_id() and is_admin_user());

create or replace function public.set_shopify_connections_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  new.updated_by = auth.uid();
  return new;
end;
$$;

drop trigger if exists trg_shopify_connections_updated_at on public.shopify_connections;
create trigger trg_shopify_connections_updated_at
  before update on public.shopify_connections
  for each row execute function public.set_shopify_connections_updated_at();

create table if not exists public.sync_jobs (
  id                  uuid primary key default gen_random_uuid(),
  company_entity_id   uuid not null references public.entities(id) on delete cascade,
  connection_id       uuid references public.shopify_connections(id) on delete set null,
  job_type            text not null,
  status              text not null default 'pending'
                        check (status in ('pending', 'running', 'success', 'error')),
  started_at          timestamptz,
  finished_at         timestamptz,
  result              jsonb,
  error               text,
  created_at          timestamptz not null default now(),
  created_by          uuid references auth.users(id)
);

alter table public.sync_jobs enable row level security;

drop policy if exists "sync_jobs_select" on public.sync_jobs;
drop policy if exists "sync_jobs_write"  on public.sync_jobs;

create policy "sync_jobs_select" on public.sync_jobs
  for select using (company_entity_id = active_company_id());

create policy "sync_jobs_write" on public.sync_jobs
  for all using    (company_entity_id = active_company_id() and is_admin_user())
  with check       (company_entity_id = active_company_id() and is_admin_user());

alter table public.locations
  add column if not exists shopify_location_id text;

-- >>> SECTION 15: SHOPIFY SCHEMA ALIGN (migration 20260623110000)
-- =============================================================================
alter table public.shopify_connections
  add column if not exists access_token        text,
  add column if not exists last_test_status    text,
  add column if not exists last_test_error     text,
  add column if not exists shop_name           text,
  add column if not exists shop_currency       text,
  add column if not exists is_active           boolean not null default true,
  add column if not exists updated_by          uuid references auth.users(id);

alter table public.shopify_connections
  drop constraint if exists shopify_connections_last_test_status_check;

alter table public.shopify_connections
  add constraint shopify_connections_last_test_status_check
  check (last_test_status is null or last_test_status in ('ok', 'error'));

alter table public.sync_jobs
  add column if not exists result jsonb,
  add column if not exists error  text;

alter table public.sync_jobs
  drop constraint if exists sync_jobs_status_check;

alter table public.sync_jobs
  add constraint sync_jobs_status_check
  check (status in (
    'pending', 'running', 'success', 'error',
    'completed', 'failed', 'cancelled'
  ));

notify pgrst, 'reload schema';

-- >>> SECTION 16: SHOPIFY SCOPES (migration 20260623120000)
-- =============================================================================
alter table public.shopify_connections
  add column if not exists scopes_granted    jsonb not null default '[]'::jsonb,
  add column if not exists scopes_missing    jsonb not null default '[]'::jsonb,
  add column if not exists scopes_checked_at timestamptz;

notify pgrst, 'reload schema';

-- >>> SECTION 17: SALES VERIFICATION COMPANY SCOPE (migration 20260624000000)
-- =============================================================================
-- See supabase/migrations/20260624000000_sales_verification_company_scope.sql

-- Sales verification + sales_by_day company isolation
--
-- 1. Backfill NULL company_entity_id on sales_by_day (Baseballism)
-- 2. Fix sales_verification_store_comp_summary PK for multi-tenant
-- 3. Rewrite refresh RPC to aggregate per company_entity_id
-- 4. RLS on sales_by_day via active_company_id()
-- ============================================================

-- Baseballism entity (Sheets / Better Reports sync)
DO $$
DECLARE
  v_baseballism uuid := '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7';
BEGIN
  UPDATE public.sales_by_day
  SET company_entity_id = v_baseballism
  WHERE company_entity_id IS NULL;
END;
$$;

-- Summary table: PK was location_tag only — not tenant-safe
TRUNCATE TABLE public.sales_verification_store_comp_summary;

ALTER TABLE public.sales_verification_store_comp_summary
  DROP CONSTRAINT IF EXISTS sales_verification_store_comp_summary_pkey;

DROP INDEX IF EXISTS public.sales_verification_store_comp_summary_pkey;

ALTER TABLE public.sales_verification_store_comp_summary
  ALTER COLUMN company_entity_id SET NOT NULL;

ALTER TABLE public.sales_verification_store_comp_summary
  ADD CONSTRAINT sales_verification_store_comp_summary_pkey
  PRIMARY KEY (company_entity_id, location_tag);

CREATE OR REPLACE FUNCTION public.refresh_sales_verification_store_comp_summary()
RETURNS void
LANGUAGE plpgsql
AS $function$
BEGIN
  TRUNCATE TABLE public.sales_verification_store_comp_summary;

  INSERT INTO public.sales_verification_store_comp_summary (
    company_entity_id,
    location_tag,
    as_of_date,
    py_as_of_date,
    min_day_date,
    max_day_date,
    row_count,
    blank_sku_rows,
    refund_discrepancy_rows,
    cur_day_qty,
    cur_day_net,
    cur_day_refunds,
    py_day_qty,
    py_day_net,
    py_day_refunds,
    cur_mtd_qty,
    cur_mtd_net,
    cur_mtd_refunds,
    py_mtd_qty,
    py_mtd_net,
    py_mtd_refunds,
    cur_ytd_qty,
    cur_ytd_net,
    cur_ytd_refunds,
    py_ytd_qty,
    py_ytd_net,
    py_ytd_refunds,
    day_net_var,
    day_net_var_pct,
    mtd_net_var,
    mtd_net_var_pct,
    ytd_net_var,
    ytd_net_var_pct,
    day_qty_var,
    day_qty_var_pct,
    mtd_qty_var,
    mtd_qty_var_pct,
    ytd_qty_var,
    ytd_qty_var_pct,
    refreshed_at
  )
  WITH max_day AS (
    SELECT
      company_entity_id,
      max(day_date)::date AS as_of_date
    FROM public.sales_by_day
    WHERE company_entity_id IS NOT NULL
    GROUP BY company_entity_id
  ),
  periods AS (
    SELECT
      company_entity_id,
      as_of_date,
      (as_of_date - interval '1 year')::date AS py_as_of_date,
      date_trunc('month', as_of_date)::date AS cur_mtd_start,
      make_date(
        extract(year FROM (as_of_date - interval '1 year'))::int,
        extract(month FROM as_of_date)::int,
        1
      )::date AS py_mtd_start,
      date_trunc('year', as_of_date)::date AS cur_ytd_start,
      make_date(
        extract(year FROM (as_of_date - interval '1 year'))::int,
        1,
        1
      )::date AS py_ytd_start
    FROM max_day
  ),
  base AS (
    SELECT
      s.company_entity_id,
      s.location_tag,
      s.day_date::date AS day_date,
      coalesce(s.total_quantity_sold, 0)::numeric AS qty,
      coalesce(s.total_net_sales, 0)::numeric AS net_sales,
      coalesce(s.total_refunds, 0)::numeric AS refunds,
      CASE
        WHEN coalesce(trim(s.sku), '') = '' THEN 1
        ELSE 0
      END AS blank_sku_row,
      CASE
        WHEN lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
          OR lower(coalesce(s.sku, '')) = '[refund discrepancy]'
        THEN 1
        ELSE 0
      END AS refund_discrepancy_row
    FROM public.sales_by_day s
    WHERE s.company_entity_id IS NOT NULL
  ),
  location_dates AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      min(b.day_date) AS min_day_date,
      max(b.day_date) AS max_day_date,
      count(*) AS row_count,
      sum(b.blank_sku_row) AS blank_sku_rows,
      sum(b.refund_discrepancy_row) AS refund_discrepancy_rows
    FROM base b
    GROUP BY b.company_entity_id, b.location_tag
  ),
  day_cur AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS cur_day_qty,
      sum(b.net_sales) AS cur_day_net,
      sum(b.refunds) AS cur_day_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date = p.as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  day_py AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS py_day_qty,
      sum(b.net_sales) AS py_day_net,
      sum(b.refunds) AS py_day_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date = p.py_as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  mtd_cur AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS cur_mtd_qty,
      sum(b.net_sales) AS cur_mtd_net,
      sum(b.refunds) AS cur_mtd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.cur_mtd_start AND p.as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  mtd_py AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS py_mtd_qty,
      sum(b.net_sales) AS py_mtd_net,
      sum(b.refunds) AS py_mtd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.py_mtd_start AND p.py_as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  ytd_cur AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS cur_ytd_qty,
      sum(b.net_sales) AS cur_ytd_net,
      sum(b.refunds) AS cur_ytd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.cur_ytd_start AND p.as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  ytd_py AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS py_ytd_qty,
      sum(b.net_sales) AS py_ytd_net,
      sum(b.refunds) AS py_ytd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.py_ytd_start AND p.py_as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  )
  SELECT
    ld.company_entity_id,
    ld.location_tag,
    p.as_of_date,
    p.py_as_of_date,
    ld.min_day_date,
    ld.max_day_date,
    ld.row_count,
    ld.blank_sku_rows,
    ld.refund_discrepancy_rows,

    coalesce(dc.cur_day_qty, 0),
    coalesce(dc.cur_day_net, 0),
    coalesce(dc.cur_day_refunds, 0),
    coalesce(dp.py_day_qty, 0),
    coalesce(dp.py_day_net, 0),
    coalesce(dp.py_day_refunds, 0),

    coalesce(mc.cur_mtd_qty, 0),
    coalesce(mc.cur_mtd_net, 0),
    coalesce(mc.cur_mtd_refunds, 0),
    coalesce(mp.py_mtd_qty, 0),
    coalesce(mp.py_mtd_net, 0),
    coalesce(mp.py_mtd_refunds, 0),

    coalesce(yc.cur_ytd_qty, 0),
    coalesce(yc.cur_ytd_net, 0),
    coalesce(yc.cur_ytd_refunds, 0),
    coalesce(yp.py_ytd_qty, 0),
    coalesce(yp.py_ytd_net, 0),
    coalesce(yp.py_ytd_refunds, 0),

    coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0),
    CASE
      WHEN coalesce(dp.py_day_net, 0) = 0 THEN NULL
      ELSE (coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0)) / nullif(dp.py_day_net, 0)
    END,

    coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0),
    CASE
      WHEN coalesce(mp.py_mtd_net, 0) = 0 THEN NULL
      ELSE (coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0)) / nullif(mp.py_mtd_net, 0)
    END,

    coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0),
    CASE
      WHEN coalesce(yp.py_ytd_net, 0) = 0 THEN NULL
      ELSE (coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0)) / nullif(yp.py_ytd_net, 0)
    END,

    coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0),
    CASE
      WHEN coalesce(dp.py_day_qty, 0) = 0 THEN NULL
      ELSE (coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0)) / nullif(dp.py_day_qty, 0)
    END,

    coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0),
    CASE
      WHEN coalesce(mp.py_mtd_qty, 0) = 0 THEN NULL
      ELSE (coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0)) / nullif(mp.py_mtd_qty, 0)
    END,

    coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0),
    CASE
      WHEN coalesce(yp.py_ytd_qty, 0) = 0 THEN NULL
      ELSE (coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0)) / nullif(yp.py_ytd_qty, 0)
    END,

    now()
  FROM location_dates ld
  JOIN periods p
    ON p.company_entity_id = ld.company_entity_id
  LEFT JOIN day_cur dc
    ON ld.company_entity_id = dc.company_entity_id
   AND ld.location_tag = dc.location_tag
  LEFT JOIN day_py dp
    ON ld.company_entity_id = dp.company_entity_id
   AND ld.location_tag = dp.location_tag
  LEFT JOIN mtd_cur mc
    ON ld.company_entity_id = mc.company_entity_id
   AND ld.location_tag = mc.location_tag
  LEFT JOIN mtd_py mp
    ON ld.company_entity_id = mp.company_entity_id
   AND ld.location_tag = mp.location_tag
  LEFT JOIN ytd_cur yc
    ON ld.company_entity_id = yc.company_entity_id
   AND ld.location_tag = yc.location_tag
  LEFT JOIN ytd_py yp
    ON ld.company_entity_id = yp.company_entity_id
   AND ld.location_tag = yp.location_tag
  ORDER BY ld.company_entity_id, ld.location_tag;
END;
$function$;

-- Repopulate summary with per-company rows
SELECT public.refresh_sales_verification_store_comp_summary();

-- sales_by_day: replace open read policies with active-company isolation
ALTER TABLE public.sales_by_day ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated read sales_by_day" ON public.sales_by_day;
DROP POLICY IF EXISTS "sales_by_day_select_authenticated" ON public.sales_by_day;
DROP POLICY IF EXISTS "sales_by_day_admin_all" ON public.sales_by_day;

CREATE POLICY "sales_by_day_active_select" ON public.sales_by_day
  FOR SELECT USING (company_entity_id = active_company_id());

CREATE POLICY "sales_by_day_active_write" ON public.sales_by_day
  FOR ALL
  USING    (company_entity_id = active_company_id() AND is_admin_user())
  WITH CHECK (company_entity_id = active_company_id() AND is_admin_user());

notify pgrst, 'reload schema';

-- >>> SECTION 18: SALES VERIFICATION FILTERED SUMMARY RPC (migration 20260624100000)
-- =============================================================================
-- Replaces client-side 2k-row chunk scans that timeout on large histories.

CREATE INDEX IF NOT EXISTS sales_by_day_company_day_idx
  ON public.sales_by_day (company_entity_id, day_date);

CREATE OR REPLACE FUNCTION public.sales_verification_filtered_summary(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_location_tag text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_quick text DEFAULT 'all'
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
  v_search text;
  v_result jsonb;
BEGIN
  v_company := active_company_id();
  IF v_company IS NULL THEN
    RETURN jsonb_build_object(
      'total_rows', 0,
      'total_units', 0,
      'total_net', 0,
      'total_refunds', 0,
      'min_date', NULL,
      'max_date', NULL,
      'refund_discrepancy_count', 0,
      'blank_sku_count', 0,
      'negative_net_count', 0,
      'batch_count', 0,
      'location_count', 0,
      'locations', '[]'::jsonb
    );
  END IF;

  v_search := NULLIF(trim(p_search), '');
  IF v_search IS NOT NULL THEN
    v_search := '%' || v_search || '%';
  END IF;

  WITH filtered AS (
    SELECT
      s.location_tag,
      s.day_date,
      s.product_name,
      s.sku,
      s.sync_batch_id,
      s.total_quantity_sold,
      s.total_gross_sales,
      s.total_discounts,
      s.total_refunds,
      s.total_net_sales,
      s.total_sales
    FROM public.sales_by_day s
    WHERE s.company_entity_id = v_company
      AND (p_location_tag IS NULL OR p_location_tag = '' OR s.location_tag = p_location_tag)
      AND (p_date_from IS NULL OR s.day_date >= p_date_from)
      AND (p_date_to IS NULL OR s.day_date <= p_date_to)
      AND (
        v_search IS NULL
        OR s.product_name ILIKE v_search
        OR s.sku ILIKE v_search
        OR s.vendor_original ILIKE v_search
        OR s.product_type ILIKE v_search
      )
      AND (
        coalesce(p_quick, 'all') = 'all'
        OR (
          p_quick = 'refund_discrepancy'
          AND (
            lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
            OR lower(coalesce(s.sku, '')) = '[refund discrepancy]'
          )
        )
        OR (p_quick = 'blank_sku' AND coalesce(trim(s.sku), '') = '')
        OR (p_quick = 'negative_net' AND coalesce(s.total_net_sales, 0) < 0)
      )
  ),
  totals AS (
    SELECT
      count(*)::bigint AS total_rows,
      coalesce(sum(total_quantity_sold), 0)::bigint AS total_units,
      coalesce(sum(total_net_sales), 0) AS total_net,
      coalesce(sum(total_refunds), 0) AS total_refunds,
      min(day_date) AS min_date,
      max(day_date) AS max_date,
      count(*) FILTER (
        WHERE lower(coalesce(product_name, '')) = '[refund discrepancy]'
           OR lower(coalesce(sku, '')) = '[refund discrepancy]'
      )::bigint AS refund_discrepancy_count,
      count(*) FILTER (WHERE coalesce(trim(sku), '') = '')::bigint AS blank_sku_count,
      count(*) FILTER (WHERE coalesce(total_net_sales, 0) < 0)::bigint AS negative_net_count,
      count(DISTINCT sync_batch_id) FILTER (WHERE sync_batch_id IS NOT NULL)::bigint AS batch_count
    FROM filtered
  ),
  by_location AS (
    SELECT
      coalesce(location_tag, 'unknown') AS location_tag,
      count(*)::bigint AS row_count,
      min(day_date) AS min_date,
      max(day_date) AS max_date,
      coalesce(sum(total_quantity_sold), 0)::bigint AS units,
      coalesce(sum(total_gross_sales), 0) AS gross,
      coalesce(sum(total_discounts), 0) AS discounts,
      coalesce(sum(total_refunds), 0) AS refunds,
      coalesce(sum(total_net_sales), 0) AS net,
      coalesce(sum(total_sales), 0) AS total_sales
    FROM filtered
    GROUP BY coalesce(location_tag, 'unknown')
    ORDER BY location_tag
  )
  SELECT jsonb_build_object(
    'total_rows', t.total_rows,
    'total_units', t.total_units,
    'total_net', t.total_net,
    'total_refunds', t.total_refunds,
    'min_date', t.min_date,
    'max_date', t.max_date,
    'refund_discrepancy_count', t.refund_discrepancy_count,
    'blank_sku_count', t.blank_sku_count,
    'negative_net_count', t.negative_net_count,
    'batch_count', t.batch_count,
    'location_count', (SELECT count(*)::bigint FROM by_location),
    'locations', coalesce((SELECT jsonb_agg(to_jsonb(bl) ORDER BY bl.location_tag) FROM by_location bl), '[]'::jsonb)
  )
  INTO v_result
  FROM totals t;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sales_verification_filtered_summary(date, date, text, text, text)
  TO authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 19. next_location_id() — global id allocator for locations inserts
-- ---------------------------------------------------------------------------

create or replace function public.next_location_id()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin_user() then
    raise exception 'Admin access required';
  end if;

  return (select coalesce(max(id), 0) + 1 from public.locations);
end;
$$;

revoke all on function public.next_location_id() from public;
grant execute on function public.next_location_id() to authenticated;

comment on function public.next_location_id() is
  'Returns next global locations.id for admin inserts (bypasses per-company RLS visibility).';

notify pgrst, 'reload schema';

-- >>> SECTION 20: SHOPIFY SALES VERIFICATION DEDUPE (migration 20260629120000)
-- See supabase/migrations/20260629120000_shopify_sales_verification_dedupe.sql
-- Fixes double-counting during Shopify cutover and wires purge_better_reports_overlap.

-- View used by Sales Verification UI + summary RPCs (RLS propagates via security_invoker).
CREATE OR REPLACE VIEW public.sales_by_day_verification_v
WITH (security_invoker = true) AS
SELECT s.*
FROM public.sales_by_day s
WHERE NOT (
  s.source = 'better_reports'
  AND EXISTS (
    SELECT 1
    FROM public.sales_by_day api
    WHERE api.company_entity_id = s.company_entity_id
      AND api.location_tag = s.location_tag
      AND api.day_date = s.day_date
      AND api.source = 'shopify_api'
  )
);

GRANT SELECT ON public.sales_by_day_verification_v TO authenticated;

-- Purge RPC (idempotent re-create for apply_all / fresh installs)
CREATE OR REPLACE FUNCTION public.purge_better_reports_overlap(
  p_company_entity_id uuid DEFAULT '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
)
RETURNS TABLE(deleted_rows bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted bigint;
BEGIN
  DELETE FROM public.sales_by_day br
  USING public.sales_by_day api
  WHERE br.source = 'better_reports'
    AND api.source = 'shopify_api'
    AND br.location_tag = api.location_tag
    AND br.day_date = api.day_date
    AND br.company_entity_id = p_company_entity_id
    AND api.company_entity_id = p_company_entity_id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN QUERY SELECT v_deleted;
END;
$$;

GRANT EXECUTE ON FUNCTION public.purge_better_reports_overlap(uuid) TO service_role;

-- Filtered summary: read deduped rows + coalesce total_sales columns
CREATE OR REPLACE FUNCTION public.sales_verification_filtered_summary(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_location_tag text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_quick text DEFAULT 'all'
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
  v_search text;
  v_result jsonb;
BEGIN
  v_company := active_company_id();
  IF v_company IS NULL THEN
    RETURN jsonb_build_object(
      'total_rows', 0,
      'total_units', 0,
      'total_net', 0,
      'total_refunds', 0,
      'min_date', NULL,
      'max_date', NULL,
      'refund_discrepancy_count', 0,
      'blank_sku_count', 0,
      'negative_net_count', 0,
      'batch_count', 0,
      'location_count', 0,
      'locations', '[]'::jsonb
    );
  END IF;

  v_search := NULLIF(trim(p_search), '');
  IF v_search IS NOT NULL THEN
    v_search := '%' || v_search || '%';
  END IF;

  WITH filtered AS (
    SELECT
      s.location_tag,
      s.day_date,
      s.product_name,
      s.sku,
      s.sync_batch_id,
      s.total_quantity_sold,
      s.total_gross_sales,
      s.total_discounts,
      s.total_refunds,
      s.total_net_sales,
      coalesce(s.sum_total_sales, s.total_sales) AS total_sales
    FROM public.sales_by_day_verification_v s
    WHERE s.company_entity_id = v_company
      AND (p_location_tag IS NULL OR p_location_tag = '' OR s.location_tag = p_location_tag)
      AND (p_date_from IS NULL OR s.day_date >= p_date_from)
      AND (p_date_to IS NULL OR s.day_date <= p_date_to)
      AND (
        v_search IS NULL
        OR s.product_name ILIKE v_search
        OR s.sku ILIKE v_search
        OR s.vendor_original ILIKE v_search
        OR s.product_type ILIKE v_search
      )
      AND (
        coalesce(p_quick, 'all') = 'all'
        OR (
          p_quick = 'refund_discrepancy'
          AND (
            lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
            OR lower(coalesce(s.sku, '')) = '[refund discrepancy]'
          )
        )
        OR (p_quick = 'blank_sku' AND coalesce(trim(s.sku), '') = '')
        OR (p_quick = 'negative_net' AND coalesce(s.total_net_sales, 0) < 0)
      )
  ),
  totals AS (
    SELECT
      count(*)::bigint AS total_rows,
      coalesce(sum(total_quantity_sold), 0)::bigint AS total_units,
      coalesce(sum(total_net_sales), 0) AS total_net,
      coalesce(sum(total_refunds), 0) AS total_refunds,
      min(day_date) AS min_date,
      max(day_date) AS max_date,
      count(*) FILTER (
        WHERE lower(coalesce(product_name, '')) = '[refund discrepancy]'
           OR lower(coalesce(sku, '')) = '[refund discrepancy]'
      )::bigint AS refund_discrepancy_count,
      count(*) FILTER (WHERE coalesce(trim(sku), '') = '')::bigint AS blank_sku_count,
      count(*) FILTER (WHERE coalesce(total_net_sales, 0) < 0)::bigint AS negative_net_count,
      count(DISTINCT sync_batch_id) FILTER (WHERE sync_batch_id IS NOT NULL)::bigint AS batch_count
    FROM filtered
  ),
  by_location AS (
    SELECT
      coalesce(location_tag, 'unknown') AS location_tag,
      count(*)::bigint AS row_count,
      min(day_date) AS min_date,
      max(day_date) AS max_date,
      coalesce(sum(total_quantity_sold), 0)::bigint AS units,
      coalesce(sum(total_gross_sales), 0) AS gross,
      coalesce(sum(total_discounts), 0) AS discounts,
      coalesce(sum(total_refunds), 0) AS refunds,
      coalesce(sum(total_net_sales), 0) AS net,
      coalesce(sum(total_sales), 0) AS total_sales
    FROM filtered
    GROUP BY coalesce(location_tag, 'unknown')
    ORDER BY location_tag
  )
  SELECT jsonb_build_object(
    'total_rows', t.total_rows,
    'total_units', t.total_units,
    'total_net', t.total_net,
    'total_refunds', t.total_refunds,
    'min_date', t.min_date,
    'max_date', t.max_date,
    'refund_discrepancy_count', t.refund_discrepancy_count,
    'blank_sku_count', t.blank_sku_count,
    'negative_net_count', t.negative_net_count,
    'batch_count', t.batch_count,
    'location_count', (SELECT count(*)::bigint FROM by_location),
    'locations', coalesce((SELECT jsonb_agg(to_jsonb(bl) ORDER BY bl.location_tag) FROM by_location bl), '[]'::jsonb)
  )
  INTO v_result
  FROM totals t;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sales_verification_filtered_summary(date, date, text, text, text)
  TO authenticated;

-- Store comp summary refresh: aggregate deduped rows only
CREATE OR REPLACE FUNCTION public.refresh_sales_verification_store_comp_summary()
RETURNS void
LANGUAGE plpgsql
AS $function$
BEGIN
  TRUNCATE TABLE public.sales_verification_store_comp_summary;

  INSERT INTO public.sales_verification_store_comp_summary (
    company_entity_id,
    location_tag,
    as_of_date,
    py_as_of_date,
    min_day_date,
    max_day_date,
    row_count,
    blank_sku_rows,
    refund_discrepancy_rows,
    cur_day_qty,
    cur_day_net,
    cur_day_refunds,
    py_day_qty,
    py_day_net,
    py_day_refunds,
    cur_mtd_qty,
    cur_mtd_net,
    cur_mtd_refunds,
    py_mtd_qty,
    py_mtd_net,
    py_mtd_refunds,
    cur_ytd_qty,
    cur_ytd_net,
    cur_ytd_refunds,
    py_ytd_qty,
    py_ytd_net,
    py_ytd_refunds,
    day_net_var,
    day_net_var_pct,
    mtd_net_var,
    mtd_net_var_pct,
    ytd_net_var,
    ytd_net_var_pct,
    day_qty_var,
    day_qty_var_pct,
    mtd_qty_var,
    mtd_qty_var_pct,
    ytd_qty_var,
    ytd_qty_var_pct,
    refreshed_at
  )
  WITH max_day AS (
    SELECT
      company_entity_id,
      max(day_date)::date AS as_of_date
    FROM public.sales_by_day_verification_v
    WHERE company_entity_id IS NOT NULL
    GROUP BY company_entity_id
  ),
  periods AS (
    SELECT
      company_entity_id,
      as_of_date,
      (as_of_date - interval '1 year')::date AS py_as_of_date,
      date_trunc('month', as_of_date)::date AS cur_mtd_start,
      make_date(
        extract(year FROM (as_of_date - interval '1 year'))::int,
        extract(month FROM as_of_date)::int,
        1
      )::date AS py_mtd_start,
      date_trunc('year', as_of_date)::date AS cur_ytd_start,
      make_date(
        extract(year FROM (as_of_date - interval '1 year'))::int,
        1,
        1
      )::date AS py_ytd_start
    FROM max_day
  ),
  base AS (
    SELECT
      s.company_entity_id,
      s.location_tag,
      s.day_date::date AS day_date,
      coalesce(s.total_quantity_sold, 0)::numeric AS qty,
      coalesce(s.total_net_sales, 0)::numeric AS net_sales,
      coalesce(s.total_refunds, 0)::numeric AS refunds,
      CASE
        WHEN coalesce(trim(s.sku), '') = '' THEN 1
        ELSE 0
      END AS blank_sku_row,
      CASE
        WHEN lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
          OR lower(coalesce(s.sku, '')) = '[refund discrepancy]'
        THEN 1
        ELSE 0
      END AS refund_discrepancy_row
    FROM public.sales_by_day_verification_v s
    WHERE s.company_entity_id IS NOT NULL
  ),
  location_dates AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      min(b.day_date) AS min_day_date,
      max(b.day_date) AS max_day_date,
      count(*) AS row_count,
      sum(b.blank_sku_row) AS blank_sku_rows,
      sum(b.refund_discrepancy_row) AS refund_discrepancy_rows
    FROM base b
    GROUP BY b.company_entity_id, b.location_tag
  ),
  day_cur AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS cur_day_qty,
      sum(b.net_sales) AS cur_day_net,
      sum(b.refunds) AS cur_day_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date = p.as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  day_py AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS py_day_qty,
      sum(b.net_sales) AS py_day_net,
      sum(b.refunds) AS py_day_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date = p.py_as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  mtd_cur AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS cur_mtd_qty,
      sum(b.net_sales) AS cur_mtd_net,
      sum(b.refunds) AS cur_mtd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.cur_mtd_start AND p.as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  mtd_py AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS py_mtd_qty,
      sum(b.net_sales) AS py_mtd_net,
      sum(b.refunds) AS py_mtd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.py_mtd_start AND p.py_as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  ytd_cur AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS cur_ytd_qty,
      sum(b.net_sales) AS cur_ytd_net,
      sum(b.refunds) AS cur_ytd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.cur_ytd_start AND p.as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  ),
  ytd_py AS (
    SELECT
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) AS py_ytd_qty,
      sum(b.net_sales) AS py_ytd_net,
      sum(b.refunds) AS py_ytd_refunds
    FROM base b
    JOIN periods p
      ON p.company_entity_id = b.company_entity_id
    WHERE b.day_date BETWEEN p.py_ytd_start AND p.py_as_of_date
    GROUP BY b.company_entity_id, b.location_tag
  )
  SELECT
    ld.company_entity_id,
    ld.location_tag,
    p.as_of_date,
    p.py_as_of_date,
    ld.min_day_date,
    ld.max_day_date,
    ld.row_count,
    ld.blank_sku_rows,
    ld.refund_discrepancy_rows,

    coalesce(dc.cur_day_qty, 0),
    coalesce(dc.cur_day_net, 0),
    coalesce(dc.cur_day_refunds, 0),
    coalesce(dp.py_day_qty, 0),
    coalesce(dp.py_day_net, 0),
    coalesce(dp.py_day_refunds, 0),

    coalesce(mc.cur_mtd_qty, 0),
    coalesce(mc.cur_mtd_net, 0),
    coalesce(mc.cur_mtd_refunds, 0),
    coalesce(mp.py_mtd_qty, 0),
    coalesce(mp.py_mtd_net, 0),
    coalesce(mp.py_mtd_refunds, 0),

    coalesce(yc.cur_ytd_qty, 0),
    coalesce(yc.cur_ytd_net, 0),
    coalesce(yc.cur_ytd_refunds, 0),
    coalesce(yp.py_ytd_qty, 0),
    coalesce(yp.py_ytd_net, 0),
    coalesce(yp.py_ytd_refunds, 0),

    coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0),
    CASE
      WHEN coalesce(dp.py_day_net, 0) = 0 THEN NULL
      ELSE (coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0)) / nullif(dp.py_day_net, 0)
    END,

    coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0),
    CASE
      WHEN coalesce(mp.py_mtd_net, 0) = 0 THEN NULL
      ELSE (coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0)) / nullif(mp.py_mtd_net, 0)
    END,

    coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0),
    CASE
      WHEN coalesce(yp.py_ytd_net, 0) = 0 THEN NULL
      ELSE (coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0)) / nullif(yp.py_ytd_net, 0)
    END,

    coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0),
    CASE
      WHEN coalesce(dp.py_day_qty, 0) = 0 THEN NULL
      ELSE (coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0)) / nullif(dp.py_day_qty, 0)
    END,

    coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0),
    CASE
      WHEN coalesce(mp.py_mtd_qty, 0) = 0 THEN NULL
      ELSE (coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0)) / nullif(mp.py_mtd_qty, 0)
    END,

    coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0),
    CASE
      WHEN coalesce(yp.py_ytd_qty, 0) = 0 THEN NULL
      ELSE (coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0)) / nullif(yp.py_ytd_qty, 0)
    END,

    now()
  FROM location_dates ld
  JOIN periods p
    ON p.company_entity_id = ld.company_entity_id
  LEFT JOIN day_cur dc
    ON ld.company_entity_id = dc.company_entity_id
   AND ld.location_tag = dc.location_tag
  LEFT JOIN day_py dp
    ON ld.company_entity_id = dp.company_entity_id
   AND ld.location_tag = dp.location_tag
  LEFT JOIN mtd_cur mc
    ON ld.company_entity_id = mc.company_entity_id
   AND ld.location_tag = mc.location_tag
  LEFT JOIN mtd_py mp
    ON ld.company_entity_id = mp.company_entity_id
   AND ld.location_tag = mp.location_tag
  LEFT JOIN ytd_cur yc
    ON ld.company_entity_id = yc.company_entity_id
   AND ld.location_tag = yc.location_tag
  LEFT JOIN ytd_py yp
    ON ld.company_entity_id = yp.company_entity_id
   AND ld.location_tag = yp.location_tag
  ORDER BY ld.company_entity_id, ld.location_tag;
END;
$function$;

SELECT public.refresh_sales_verification_store_comp_summary();

-- 20260630120000_locations_company_scoped_unique.sql
ALTER TABLE public.locations DROP CONSTRAINT IF EXISTS locations_location_code_key;
ALTER TABLE public.locations DROP CONSTRAINT IF EXISTS locations_location_name_key;

CREATE UNIQUE INDEX IF NOT EXISTS locations_company_location_code_key
  ON public.locations (company_entity_id, location_code);

CREATE UNIQUE INDEX IF NOT EXISTS locations_company_location_name_key
  ON public.locations (company_entity_id, location_name);

-- 20260702170000_shopify_sync_variance_fixes.sql
-- Shopify sync variance fixes (BR vs shopify_api reconciliation).
--
-- 1. row_hash for shopify_api rows now includes shop_domain, matching the
--    updated sync code — without it, two shops feeding the same SILO
--    location_tag (e.g. main-store "Baseballism Atlanta" + the Atlanta shop)
--    overwrite each other's (day, location, sku) aggregates on upsert.
-- 2. purge_better_reports_overlap rewritten as an indexed semi-join. The old
--    DELETE ... USING self-join fanned out on a ~1M-row table and timed out,
--    which is why better_reports and shopify_api rows currently coexist for
--    recent days (double-counted by pages that don't filter on source).
-- 3. default_location_code for the main + wholesale shops, so orders with no
--    location on them yet (unfulfilled online/wholesale orders) are attributed
--    instead of dropped.
-- 4. Deactivate duplicate active connections per shop_domain (chicago + dsg
--    each had two); a history backfill purges by shop_domain, so duplicate
--    connections stomp each other's imported ranges.
--
-- Note: the row_hash recompute updates every shopify_api row; if the SQL
-- editor times out, run this file via psql or re-run — it is idempotent.

-- ── 1. row_hash includes shop_domain ────────────────────────────────────────

create extension if not exists pgcrypto with schema extensions;

set statement_timeout = '600s';

do $$
begin
  perform set_config('search_path', 'public, extensions', true);

  -- Mirrors hashRow() in scripts/lib/shopify-sync-core.mjs:
  -- [company, location_tag, day, sku, product_name, shop_domain, source] joined by '|'
  update public.sales_by_day
     set row_hash = encode(digest(
           company_entity_id::text        || '|' ||
           location_tag                   || '|' ||
           to_char(day_date, 'YYYY-MM-DD') || '|' ||
           coalesce(sku, '')              || '|' ||
           coalesce(product_name, '')     || '|' ||
           coalesce(shop_domain, '')      || '|' ||
           source, 'sha256'), 'hex')
   where source = 'shopify_api';
end $$;

-- ── 2. fast overlap purge + supporting indexes ──────────────────────────────

create index if not exists sales_by_day_shopify_api_loc_day_idx
  on public.sales_by_day (company_entity_id, location_tag, day_date)
  where source = 'shopify_api';

-- speeds the per-shop day-rebuild delete in runIncrementalSales
create index if not exists sales_by_day_shop_domain_day_idx
  on public.sales_by_day (shop_domain, day_date)
  where source = 'shopify_api';

create or replace function public.purge_better_reports_overlap(
  p_company_entity_id uuid default '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
)
returns table(deleted_rows bigint)
language plpgsql
security definer
set search_path = public
set statement_timeout = '300s'
as $$
declare
  v_deleted bigint;
begin
  delete from public.sales_by_day br
  where br.source = 'better_reports'
    and br.company_entity_id = p_company_entity_id
    and exists (
      select 1
      from public.sales_by_day api
      where api.source            = 'shopify_api'
        and api.company_entity_id = br.company_entity_id
        and api.location_tag      = br.location_tag
        and api.day_date          = br.day_date
    );

  get diagnostics v_deleted = row_count;
  return query select v_deleted;
end;
$$;

grant execute on function public.purge_better_reports_overlap(uuid) to service_role;

-- ── 3. default location for order rows with no resolvable location ──────────

update public.shopify_connections
   set default_location_code = 'online'
 where shop_domain = 'baseballism.myshopify.com'
   and coalesce(default_location_code, '') = '';

update public.shopify_connections
   set default_location_code = 'wholesale'
 where shop_domain = 'baseballismwholesale.myshopify.com'
   and coalesce(default_location_code, '') = '';

-- ── 4. deactivate duplicate connections per shop ────────────────────────────

with ranked as (
  select id,
         row_number() over (
           partition by company_entity_id, shop_domain
           order by (meta -> 'history_backfill' ->> 'range_end') desc nulls last,
                    created_at desc,
                    id desc
         ) as rn
  from public.shopify_connections
  where is_active
)
update public.shopify_connections c
   set is_active    = false,
       sync_enabled = false,
       updated_at   = now()
  from ranked r
 where c.id = r.id
   and r.rn > 1;

-- 20260706220000_store_comp_summary_total_sales.sql
-- Adds tax/shipping/duties/fees-inclusive Total Sales tracking to
-- sales_verification_store_comp_summary, alongside the existing tax-exclusive
-- Net Sales columns.
--
-- Discovered while reconciling the new Sales Performance Overview page
-- against the legacy Power BI dashboard: PBI's Day/MTD/YTD figures are
-- total_sales (net + taxes + shipping + duties + fees), not total_net_sales.
-- Five of six spot-checked stores matched PBI to the dollar once compared
-- against total_sales instead of net_sales — the "variance" was a column
-- mismatch, not a data discrepancy. sales_verification_store_comp_summary
-- only tracked net_sales, so there was no tax-inclusive figure to show.

alter table public.sales_verification_store_comp_summary
  add column if not exists cur_day_total numeric,
  add column if not exists py_day_total numeric,
  add column if not exists cur_mtd_total numeric,
  add column if not exists py_mtd_total numeric,
  add column if not exists cur_ytd_total numeric,
  add column if not exists py_ytd_total numeric,
  add column if not exists day_total_var numeric,
  add column if not exists day_total_var_pct numeric,
  add column if not exists mtd_total_var numeric,
  add column if not exists mtd_total_var_pct numeric,
  add column if not exists ytd_total_var numeric,
  add column if not exists ytd_total_var_pct numeric;

create or replace function public.refresh_sales_verification_store_comp_summary()
returns void
language plpgsql
as $function$
begin
  truncate table public.sales_verification_store_comp_summary;

  insert into public.sales_verification_store_comp_summary (
    company_entity_id,
    location_tag,
    as_of_date,
    py_as_of_date,
    min_day_date,
    max_day_date,
    row_count,
    blank_sku_rows,
    refund_discrepancy_rows,
    cur_day_qty,
    cur_day_net,
    cur_day_refunds,
    cur_day_total,
    py_day_qty,
    py_day_net,
    py_day_refunds,
    py_day_total,
    cur_mtd_qty,
    cur_mtd_net,
    cur_mtd_refunds,
    cur_mtd_total,
    py_mtd_qty,
    py_mtd_net,
    py_mtd_refunds,
    py_mtd_total,
    cur_ytd_qty,
    cur_ytd_net,
    cur_ytd_refunds,
    cur_ytd_total,
    py_ytd_qty,
    py_ytd_net,
    py_ytd_refunds,
    py_ytd_total,
    day_net_var,
    day_net_var_pct,
    mtd_net_var,
    mtd_net_var_pct,
    ytd_net_var,
    ytd_net_var_pct,
    day_qty_var,
    day_qty_var_pct,
    mtd_qty_var,
    mtd_qty_var_pct,
    ytd_qty_var,
    ytd_qty_var_pct,
    day_total_var,
    day_total_var_pct,
    mtd_total_var,
    mtd_total_var_pct,
    ytd_total_var,
    ytd_total_var_pct,
    refreshed_at
  )
  with max_day as (
    select
      company_entity_id,
      max(day_date)::date as as_of_date
    from public.sales_by_day_verification_v
    where company_entity_id is not null
    group by company_entity_id
  ),
  periods as (
    select
      company_entity_id,
      as_of_date,
      (as_of_date - interval '1 year')::date as py_as_of_date,
      date_trunc('month', as_of_date)::date as cur_mtd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        extract(month from as_of_date)::int,
        1
      )::date as py_mtd_start,
      date_trunc('year', as_of_date)::date as cur_ytd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        1,
        1
      )::date as py_ytd_start
    from max_day
  ),
  base as (
    select
      s.company_entity_id,
      s.location_tag,
      s.day_date::date as day_date,
      coalesce(s.total_quantity_sold, 0)::numeric as qty,
      coalesce(s.total_net_sales, 0)::numeric as net_sales,
      coalesce(s.total_refunds, 0)::numeric as refunds,
      coalesce(s.total_sales, 0)::numeric as total_sales,
      case
        when coalesce(trim(s.sku), '') = '' then 1
        else 0
      end as blank_sku_row,
      case
        when lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
          or lower(coalesce(s.sku, '')) = '[refund discrepancy]'
        then 1
        else 0
      end as refund_discrepancy_row
    from public.sales_by_day_verification_v s
    where s.company_entity_id is not null
  ),
  location_dates as (
    select
      b.company_entity_id,
      b.location_tag,
      min(b.day_date) as min_day_date,
      max(b.day_date) as max_day_date,
      count(*) as row_count,
      sum(b.blank_sku_row) as blank_sku_rows,
      sum(b.refund_discrepancy_row) as refund_discrepancy_rows
    from base b
    group by b.company_entity_id, b.location_tag
  ),
  day_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_day_qty,
      sum(b.net_sales) as cur_day_net,
      sum(b.refunds) as cur_day_refunds,
      sum(b.total_sales) as cur_day_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  day_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_day_qty,
      sum(b.net_sales) as py_day_net,
      sum(b.refunds) as py_day_refunds,
      sum(b.total_sales) as py_day_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_mtd_qty,
      sum(b.net_sales) as cur_mtd_net,
      sum(b.refunds) as cur_mtd_refunds,
      sum(b.total_sales) as cur_mtd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_mtd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_mtd_qty,
      sum(b.net_sales) as py_mtd_net,
      sum(b.refunds) as py_mtd_refunds,
      sum(b.total_sales) as py_mtd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_mtd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_ytd_qty,
      sum(b.net_sales) as cur_ytd_net,
      sum(b.refunds) as cur_ytd_refunds,
      sum(b.total_sales) as cur_ytd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_ytd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_ytd_qty,
      sum(b.net_sales) as py_ytd_net,
      sum(b.refunds) as py_ytd_refunds,
      sum(b.total_sales) as py_ytd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_ytd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  )
  select
    ld.company_entity_id,
    ld.location_tag,
    p.as_of_date,
    p.py_as_of_date,
    ld.min_day_date,
    ld.max_day_date,
    ld.row_count,
    ld.blank_sku_rows,
    ld.refund_discrepancy_rows,

    coalesce(dc.cur_day_qty, 0),
    coalesce(dc.cur_day_net, 0),
    coalesce(dc.cur_day_refunds, 0),
    coalesce(dc.cur_day_total, 0),
    coalesce(dp.py_day_qty, 0),
    coalesce(dp.py_day_net, 0),
    coalesce(dp.py_day_refunds, 0),
    coalesce(dp.py_day_total, 0),

    coalesce(mc.cur_mtd_qty, 0),
    coalesce(mc.cur_mtd_net, 0),
    coalesce(mc.cur_mtd_refunds, 0),
    coalesce(mc.cur_mtd_total, 0),
    coalesce(mp.py_mtd_qty, 0),
    coalesce(mp.py_mtd_net, 0),
    coalesce(mp.py_mtd_refunds, 0),
    coalesce(mp.py_mtd_total, 0),

    coalesce(yc.cur_ytd_qty, 0),
    coalesce(yc.cur_ytd_net, 0),
    coalesce(yc.cur_ytd_refunds, 0),
    coalesce(yc.cur_ytd_total, 0),
    coalesce(yp.py_ytd_qty, 0),
    coalesce(yp.py_ytd_net, 0),
    coalesce(yp.py_ytd_refunds, 0),
    coalesce(yp.py_ytd_total, 0),

    coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0),
    case
      when coalesce(dp.py_day_net, 0) = 0 then null
      else (coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0)) / nullif(dp.py_day_net, 0)
    end,

    coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0),
    case
      when coalesce(mp.py_mtd_net, 0) = 0 then null
      else (coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0)) / nullif(mp.py_mtd_net, 0)
    end,

    coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0),
    case
      when coalesce(yp.py_ytd_net, 0) = 0 then null
      else (coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0)) / nullif(yp.py_ytd_net, 0)
    end,

    coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0),
    case
      when coalesce(dp.py_day_qty, 0) = 0 then null
      else (coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0)) / nullif(dp.py_day_qty, 0)
    end,

    coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0),
    case
      when coalesce(mp.py_mtd_qty, 0) = 0 then null
      else (coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0)) / nullif(mp.py_mtd_qty, 0)
    end,

    coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0),
    case
      when coalesce(yp.py_ytd_qty, 0) = 0 then null
      else (coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0)) / nullif(yp.py_ytd_qty, 0)
    end,

    coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0),
    case
      when coalesce(dp.py_day_total, 0) = 0 then null
      else (coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0)) / nullif(dp.py_day_total, 0)
    end,

    coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0),
    case
      when coalesce(mp.py_mtd_total, 0) = 0 then null
      else (coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0)) / nullif(mp.py_mtd_total, 0)
    end,

    coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0),
    case
      when coalesce(yp.py_ytd_total, 0) = 0 then null
      else (coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0)) / nullif(yp.py_ytd_total, 0)
    end,

    now()
  from location_dates ld
  join periods p
    on p.company_entity_id = ld.company_entity_id
  left join day_cur dc
    on ld.company_entity_id = dc.company_entity_id
   and ld.location_tag = dc.location_tag
  left join day_py dp
    on ld.company_entity_id = dp.company_entity_id
   and ld.location_tag = dp.location_tag
  left join mtd_cur mc
    on ld.company_entity_id = mc.company_entity_id
   and ld.location_tag = mc.location_tag
  left join mtd_py mp
    on ld.company_entity_id = mp.company_entity_id
   and ld.location_tag = mp.location_tag
  left join ytd_cur yc
    on ld.company_entity_id = yc.company_entity_id
   and ld.location_tag = yc.location_tag
  left join ytd_py yp
    on ld.company_entity_id = yp.company_entity_id
   and ld.location_tag = yp.location_tag
  order by ld.company_entity_id, ld.location_tag;
end;
$function$;

select public.refresh_sales_verification_store_comp_summary();

-- 20260706230000_fix_store_comp_summary_refresh_timeout.sql
-- refresh_sales_verification_store_comp_summary() truncates and fully
-- recomputes over sales_by_day_verification_v (1.1M+ rows and growing) with
-- no statement_timeout override, so it inherits whatever the calling role's
-- default is when invoked via PostgREST (both nightly sync scripts call it
-- as `service_role` through supabase.rpc(...)). Measured runtime is already
-- ~15s and rising as more history accumulates; both scripts log-and-continue
-- on failure rather than crashing, so a timeout here fails silently — the
-- user had to run it manually to see current data. Same fix already applied
-- to purge_better_reports_overlap in 20260702170000_shopify_sync_variance_fixes.sql.

create or replace function public.refresh_sales_verification_store_comp_summary()
returns void
language plpgsql
set statement_timeout = '120s'
as $function$
begin
  truncate table public.sales_verification_store_comp_summary;

  insert into public.sales_verification_store_comp_summary (
    company_entity_id,
    location_tag,
    as_of_date,
    py_as_of_date,
    min_day_date,
    max_day_date,
    row_count,
    blank_sku_rows,
    refund_discrepancy_rows,
    cur_day_qty,
    cur_day_net,
    cur_day_refunds,
    cur_day_total,
    py_day_qty,
    py_day_net,
    py_day_refunds,
    py_day_total,
    cur_mtd_qty,
    cur_mtd_net,
    cur_mtd_refunds,
    cur_mtd_total,
    py_mtd_qty,
    py_mtd_net,
    py_mtd_refunds,
    py_mtd_total,
    cur_ytd_qty,
    cur_ytd_net,
    cur_ytd_refunds,
    cur_ytd_total,
    py_ytd_qty,
    py_ytd_net,
    py_ytd_refunds,
    py_ytd_total,
    day_net_var,
    day_net_var_pct,
    mtd_net_var,
    mtd_net_var_pct,
    ytd_net_var,
    ytd_net_var_pct,
    day_qty_var,
    day_qty_var_pct,
    mtd_qty_var,
    mtd_qty_var_pct,
    ytd_qty_var,
    ytd_qty_var_pct,
    day_total_var,
    day_total_var_pct,
    mtd_total_var,
    mtd_total_var_pct,
    ytd_total_var,
    ytd_total_var_pct,
    refreshed_at
  )
  with max_day as (
    select
      company_entity_id,
      max(day_date)::date as as_of_date
    from public.sales_by_day_verification_v
    where company_entity_id is not null
    group by company_entity_id
  ),
  periods as (
    select
      company_entity_id,
      as_of_date,
      (as_of_date - interval '1 year')::date as py_as_of_date,
      date_trunc('month', as_of_date)::date as cur_mtd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        extract(month from as_of_date)::int,
        1
      )::date as py_mtd_start,
      date_trunc('year', as_of_date)::date as cur_ytd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        1,
        1
      )::date as py_ytd_start
    from max_day
  ),
  base as (
    select
      s.company_entity_id,
      s.location_tag,
      s.day_date::date as day_date,
      coalesce(s.total_quantity_sold, 0)::numeric as qty,
      coalesce(s.total_net_sales, 0)::numeric as net_sales,
      coalesce(s.total_refunds, 0)::numeric as refunds,
      coalesce(s.total_sales, 0)::numeric as total_sales,
      case
        when coalesce(trim(s.sku), '') = '' then 1
        else 0
      end as blank_sku_row,
      case
        when lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
          or lower(coalesce(s.sku, '')) = '[refund discrepancy]'
        then 1
        else 0
      end as refund_discrepancy_row
    from public.sales_by_day_verification_v s
    where s.company_entity_id is not null
  ),
  location_dates as (
    select
      b.company_entity_id,
      b.location_tag,
      min(b.day_date) as min_day_date,
      max(b.day_date) as max_day_date,
      count(*) as row_count,
      sum(b.blank_sku_row) as blank_sku_rows,
      sum(b.refund_discrepancy_row) as refund_discrepancy_rows
    from base b
    group by b.company_entity_id, b.location_tag
  ),
  day_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_day_qty,
      sum(b.net_sales) as cur_day_net,
      sum(b.refunds) as cur_day_refunds,
      sum(b.total_sales) as cur_day_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  day_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_day_qty,
      sum(b.net_sales) as py_day_net,
      sum(b.refunds) as py_day_refunds,
      sum(b.total_sales) as py_day_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_mtd_qty,
      sum(b.net_sales) as cur_mtd_net,
      sum(b.refunds) as cur_mtd_refunds,
      sum(b.total_sales) as cur_mtd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_mtd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_mtd_qty,
      sum(b.net_sales) as py_mtd_net,
      sum(b.refunds) as py_mtd_refunds,
      sum(b.total_sales) as py_mtd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_mtd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_ytd_qty,
      sum(b.net_sales) as cur_ytd_net,
      sum(b.refunds) as cur_ytd_refunds,
      sum(b.total_sales) as cur_ytd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_ytd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_ytd_qty,
      sum(b.net_sales) as py_ytd_net,
      sum(b.refunds) as py_ytd_refunds,
      sum(b.total_sales) as py_ytd_total
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_ytd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  )
  select
    ld.company_entity_id,
    ld.location_tag,
    p.as_of_date,
    p.py_as_of_date,
    ld.min_day_date,
    ld.max_day_date,
    ld.row_count,
    ld.blank_sku_rows,
    ld.refund_discrepancy_rows,

    coalesce(dc.cur_day_qty, 0),
    coalesce(dc.cur_day_net, 0),
    coalesce(dc.cur_day_refunds, 0),
    coalesce(dc.cur_day_total, 0),
    coalesce(dp.py_day_qty, 0),
    coalesce(dp.py_day_net, 0),
    coalesce(dp.py_day_refunds, 0),
    coalesce(dp.py_day_total, 0),

    coalesce(mc.cur_mtd_qty, 0),
    coalesce(mc.cur_mtd_net, 0),
    coalesce(mc.cur_mtd_refunds, 0),
    coalesce(mc.cur_mtd_total, 0),
    coalesce(mp.py_mtd_qty, 0),
    coalesce(mp.py_mtd_net, 0),
    coalesce(mp.py_mtd_refunds, 0),
    coalesce(mp.py_mtd_total, 0),

    coalesce(yc.cur_ytd_qty, 0),
    coalesce(yc.cur_ytd_net, 0),
    coalesce(yc.cur_ytd_refunds, 0),
    coalesce(yc.cur_ytd_total, 0),
    coalesce(yp.py_ytd_qty, 0),
    coalesce(yp.py_ytd_net, 0),
    coalesce(yp.py_ytd_refunds, 0),
    coalesce(yp.py_ytd_total, 0),

    coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0),
    case
      when coalesce(dp.py_day_net, 0) = 0 then null
      else (coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0)) / nullif(dp.py_day_net, 0)
    end,

    coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0),
    case
      when coalesce(mp.py_mtd_net, 0) = 0 then null
      else (coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0)) / nullif(mp.py_mtd_net, 0)
    end,

    coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0),
    case
      when coalesce(yp.py_ytd_net, 0) = 0 then null
      else (coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0)) / nullif(yp.py_ytd_net, 0)
    end,

    coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0),
    case
      when coalesce(dp.py_day_qty, 0) = 0 then null
      else (coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0)) / nullif(dp.py_day_qty, 0)
    end,

    coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0),
    case
      when coalesce(mp.py_mtd_qty, 0) = 0 then null
      else (coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0)) / nullif(mp.py_mtd_qty, 0)
    end,

    coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0),
    case
      when coalesce(yp.py_ytd_qty, 0) = 0 then null
      else (coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0)) / nullif(yp.py_ytd_qty, 0)
    end,

    coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0),
    case
      when coalesce(dp.py_day_total, 0) = 0 then null
      else (coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0)) / nullif(dp.py_day_total, 0)
    end,

    coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0),
    case
      when coalesce(mp.py_mtd_total, 0) = 0 then null
      else (coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0)) / nullif(mp.py_mtd_total, 0)
    end,

    coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0),
    case
      when coalesce(yp.py_ytd_total, 0) = 0 then null
      else (coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0)) / nullif(yp.py_ytd_total, 0)
    end,

    now()
  from location_dates ld
  join periods p
    on p.company_entity_id = ld.company_entity_id
  left join day_cur dc
    on ld.company_entity_id = dc.company_entity_id
   and ld.location_tag = dc.location_tag
  left join day_py dp
    on ld.company_entity_id = dp.company_entity_id
   and ld.location_tag = dp.location_tag
  left join mtd_cur mc
    on ld.company_entity_id = mc.company_entity_id
   and ld.location_tag = mc.location_tag
  left join mtd_py mp
    on ld.company_entity_id = mp.company_entity_id
   and ld.location_tag = mp.location_tag
  left join ytd_cur yc
    on ld.company_entity_id = yc.company_entity_id
   and ld.location_tag = yc.location_tag
  left join ytd_py yp
    on ld.company_entity_id = yp.company_entity_id
   and ld.location_tag = yp.location_tag
  order by ld.company_entity_id, ld.location_tag;
end;
$function$;

-- 20260707000000_wire_sales_velocity_mv_refresh.sql
-- sales_velocity_by_sku_location_mv backs the Top Sellers report but had no
-- refresh call site anywhere in the codebase (confirmed by grep across all
-- sync scripts and workflows) — it was last refreshed at MV-creation time
-- and had drifted ~5-6 days stale. Fix:
--   1. Same statement_timeout guard already applied to
--      refresh_sales_verification_store_comp_summary (measured runtime ~7s
--      today; will grow as sales_by_day grows, same class of silent-failure
--      risk under PostgREST's role-level timeout).
--   2. Wired the RPC call into both nightly sync scripts
--      (scripts/shopify-sync.mjs, scripts/sync-silo-inventory-sales.mjs) —
--      see those files for the call sites, no DB-side change needed for that.

create or replace function public.refresh_sales_velocity_mv()
returns void
language plpgsql
security definer
set statement_timeout = '120s'
as $function$
begin
  refresh materialized view concurrently public.sales_velocity_by_sku_location_mv;
end;
$function$;

-- 20260707010000_store_comp_summary_discounts.sql
-- Adds Total Discounts tracking to sales_verification_store_comp_summary,
-- alongside the existing Net/Total Sales columns.
--
-- Discovered while comparing SILO's BI suite against the legacy Power BI
-- reports: every PBI table (product-level, order-line, store-level) leads
-- with a Total discounts column, and it's material (~11.5% of gross in a
-- recent quarter). sales_by_day_verification_v already has total_discounts;
-- the comp summary just never picked it up.

alter table public.sales_verification_store_comp_summary
  add column if not exists cur_day_discounts numeric,
  add column if not exists py_day_discounts numeric,
  add column if not exists cur_mtd_discounts numeric,
  add column if not exists py_mtd_discounts numeric,
  add column if not exists cur_ytd_discounts numeric,
  add column if not exists py_ytd_discounts numeric,
  add column if not exists day_discounts_var numeric,
  add column if not exists day_discounts_var_pct numeric,
  add column if not exists mtd_discounts_var numeric,
  add column if not exists mtd_discounts_var_pct numeric,
  add column if not exists ytd_discounts_var numeric,
  add column if not exists ytd_discounts_var_pct numeric;

create or replace function public.refresh_sales_verification_store_comp_summary()
returns void
language plpgsql
set statement_timeout to '120s'
as $function$
begin
  truncate table public.sales_verification_store_comp_summary;

  insert into public.sales_verification_store_comp_summary (
    company_entity_id,
    location_tag,
    as_of_date,
    py_as_of_date,
    min_day_date,
    max_day_date,
    row_count,
    blank_sku_rows,
    refund_discrepancy_rows,
    cur_day_qty,
    cur_day_net,
    cur_day_refunds,
    cur_day_total,
    cur_day_discounts,
    py_day_qty,
    py_day_net,
    py_day_refunds,
    py_day_total,
    py_day_discounts,
    cur_mtd_qty,
    cur_mtd_net,
    cur_mtd_refunds,
    cur_mtd_total,
    cur_mtd_discounts,
    py_mtd_qty,
    py_mtd_net,
    py_mtd_refunds,
    py_mtd_total,
    py_mtd_discounts,
    cur_ytd_qty,
    cur_ytd_net,
    cur_ytd_refunds,
    cur_ytd_total,
    cur_ytd_discounts,
    py_ytd_qty,
    py_ytd_net,
    py_ytd_refunds,
    py_ytd_total,
    py_ytd_discounts,
    day_net_var,
    day_net_var_pct,
    mtd_net_var,
    mtd_net_var_pct,
    ytd_net_var,
    ytd_net_var_pct,
    day_qty_var,
    day_qty_var_pct,
    mtd_qty_var,
    mtd_qty_var_pct,
    ytd_qty_var,
    ytd_qty_var_pct,
    day_total_var,
    day_total_var_pct,
    mtd_total_var,
    mtd_total_var_pct,
    ytd_total_var,
    ytd_total_var_pct,
    day_discounts_var,
    day_discounts_var_pct,
    mtd_discounts_var,
    mtd_discounts_var_pct,
    ytd_discounts_var,
    ytd_discounts_var_pct,
    refreshed_at
  )
  with max_day as (
    select
      company_entity_id,
      max(day_date)::date as as_of_date
    from public.sales_by_day_verification_v
    where company_entity_id is not null
    group by company_entity_id
  ),
  periods as (
    select
      company_entity_id,
      as_of_date,
      (as_of_date - interval '1 year')::date as py_as_of_date,
      date_trunc('month', as_of_date)::date as cur_mtd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        extract(month from as_of_date)::int,
        1
      )::date as py_mtd_start,
      date_trunc('year', as_of_date)::date as cur_ytd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        1,
        1
      )::date as py_ytd_start
    from max_day
  ),
  base as (
    select
      s.company_entity_id,
      s.location_tag,
      s.day_date::date as day_date,
      coalesce(s.total_quantity_sold, 0)::numeric as qty,
      coalesce(s.total_net_sales, 0)::numeric as net_sales,
      coalesce(s.total_refunds, 0)::numeric as refunds,
      coalesce(s.total_sales, 0)::numeric as total_sales,
      coalesce(s.total_discounts, 0)::numeric as discounts,
      case
        when coalesce(trim(s.sku), '') = '' then 1
        else 0
      end as blank_sku_row,
      case
        when lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
          or lower(coalesce(s.sku, '')) = '[refund discrepancy]'
        then 1
        else 0
      end as refund_discrepancy_row
    from public.sales_by_day_verification_v s
    where s.company_entity_id is not null
  ),
  location_dates as (
    select
      b.company_entity_id,
      b.location_tag,
      min(b.day_date) as min_day_date,
      max(b.day_date) as max_day_date,
      count(*) as row_count,
      sum(b.blank_sku_row) as blank_sku_rows,
      sum(b.refund_discrepancy_row) as refund_discrepancy_rows
    from base b
    group by b.company_entity_id, b.location_tag
  ),
  day_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_day_qty,
      sum(b.net_sales) as cur_day_net,
      sum(b.refunds) as cur_day_refunds,
      sum(b.total_sales) as cur_day_total,
      sum(b.discounts) as cur_day_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  day_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_day_qty,
      sum(b.net_sales) as py_day_net,
      sum(b.refunds) as py_day_refunds,
      sum(b.total_sales) as py_day_total,
      sum(b.discounts) as py_day_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_mtd_qty,
      sum(b.net_sales) as cur_mtd_net,
      sum(b.refunds) as cur_mtd_refunds,
      sum(b.total_sales) as cur_mtd_total,
      sum(b.discounts) as cur_mtd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_mtd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_mtd_qty,
      sum(b.net_sales) as py_mtd_net,
      sum(b.refunds) as py_mtd_refunds,
      sum(b.total_sales) as py_mtd_total,
      sum(b.discounts) as py_mtd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_mtd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_ytd_qty,
      sum(b.net_sales) as cur_ytd_net,
      sum(b.refunds) as cur_ytd_refunds,
      sum(b.total_sales) as cur_ytd_total,
      sum(b.discounts) as cur_ytd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_ytd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_ytd_qty,
      sum(b.net_sales) as py_ytd_net,
      sum(b.refunds) as py_ytd_refunds,
      sum(b.total_sales) as py_ytd_total,
      sum(b.discounts) as py_ytd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_ytd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  )
  select
    ld.company_entity_id,
    ld.location_tag,
    p.as_of_date,
    p.py_as_of_date,
    ld.min_day_date,
    ld.max_day_date,
    ld.row_count,
    ld.blank_sku_rows,
    ld.refund_discrepancy_rows,

    coalesce(dc.cur_day_qty, 0),
    coalesce(dc.cur_day_net, 0),
    coalesce(dc.cur_day_refunds, 0),
    coalesce(dc.cur_day_total, 0),
    coalesce(dc.cur_day_discounts, 0),
    coalesce(dp.py_day_qty, 0),
    coalesce(dp.py_day_net, 0),
    coalesce(dp.py_day_refunds, 0),
    coalesce(dp.py_day_total, 0),
    coalesce(dp.py_day_discounts, 0),

    coalesce(mc.cur_mtd_qty, 0),
    coalesce(mc.cur_mtd_net, 0),
    coalesce(mc.cur_mtd_refunds, 0),
    coalesce(mc.cur_mtd_total, 0),
    coalesce(mc.cur_mtd_discounts, 0),
    coalesce(mp.py_mtd_qty, 0),
    coalesce(mp.py_mtd_net, 0),
    coalesce(mp.py_mtd_refunds, 0),
    coalesce(mp.py_mtd_total, 0),
    coalesce(mp.py_mtd_discounts, 0),

    coalesce(yc.cur_ytd_qty, 0),
    coalesce(yc.cur_ytd_net, 0),
    coalesce(yc.cur_ytd_refunds, 0),
    coalesce(yc.cur_ytd_total, 0),
    coalesce(yc.cur_ytd_discounts, 0),
    coalesce(yp.py_ytd_qty, 0),
    coalesce(yp.py_ytd_net, 0),
    coalesce(yp.py_ytd_refunds, 0),
    coalesce(yp.py_ytd_total, 0),
    coalesce(yp.py_ytd_discounts, 0),

    coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0),
    case
      when coalesce(dp.py_day_net, 0) = 0 then null
      else (coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0)) / nullif(dp.py_day_net, 0)
    end,

    coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0),
    case
      when coalesce(mp.py_mtd_net, 0) = 0 then null
      else (coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0)) / nullif(mp.py_mtd_net, 0)
    end,

    coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0),
    case
      when coalesce(yp.py_ytd_net, 0) = 0 then null
      else (coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0)) / nullif(yp.py_ytd_net, 0)
    end,

    coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0),
    case
      when coalesce(dp.py_day_qty, 0) = 0 then null
      else (coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0)) / nullif(dp.py_day_qty, 0)
    end,

    coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0),
    case
      when coalesce(mp.py_mtd_qty, 0) = 0 then null
      else (coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0)) / nullif(mp.py_mtd_qty, 0)
    end,

    coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0),
    case
      when coalesce(yp.py_ytd_qty, 0) = 0 then null
      else (coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0)) / nullif(yp.py_ytd_qty, 0)
    end,

    coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0),
    case
      when coalesce(dp.py_day_total, 0) = 0 then null
      else (coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0)) / nullif(dp.py_day_total, 0)
    end,

    coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0),
    case
      when coalesce(mp.py_mtd_total, 0) = 0 then null
      else (coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0)) / nullif(mp.py_mtd_total, 0)
    end,

    coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0),
    case
      when coalesce(yp.py_ytd_total, 0) = 0 then null
      else (coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0)) / nullif(yp.py_ytd_total, 0)
    end,

    coalesce(dc.cur_day_discounts, 0) - coalesce(dp.py_day_discounts, 0),
    case
      when coalesce(dp.py_day_discounts, 0) = 0 then null
      else (coalesce(dc.cur_day_discounts, 0) - coalesce(dp.py_day_discounts, 0)) / nullif(dp.py_day_discounts, 0)
    end,

    coalesce(mc.cur_mtd_discounts, 0) - coalesce(mp.py_mtd_discounts, 0),
    case
      when coalesce(mp.py_mtd_discounts, 0) = 0 then null
      else (coalesce(mc.cur_mtd_discounts, 0) - coalesce(mp.py_mtd_discounts, 0)) / nullif(mp.py_mtd_discounts, 0)
    end,

    coalesce(yc.cur_ytd_discounts, 0) - coalesce(yp.py_ytd_discounts, 0),
    case
      when coalesce(yp.py_ytd_discounts, 0) = 0 then null
      else (coalesce(yc.cur_ytd_discounts, 0) - coalesce(yp.py_ytd_discounts, 0)) / nullif(yp.py_ytd_discounts, 0)
    end,

    now()
  from location_dates ld
  join periods p
    on p.company_entity_id = ld.company_entity_id
  left join day_cur dc
    on ld.company_entity_id = dc.company_entity_id
   and ld.location_tag = dc.location_tag
  left join day_py dp
    on ld.company_entity_id = dp.company_entity_id
   and ld.location_tag = dp.location_tag
  left join mtd_cur mc
    on ld.company_entity_id = mc.company_entity_id
   and ld.location_tag = mc.location_tag
  left join mtd_py mp
    on ld.company_entity_id = mp.company_entity_id
   and ld.location_tag = mp.location_tag
  left join ytd_cur yc
    on ld.company_entity_id = yc.company_entity_id
   and ld.location_tag = yc.location_tag
  left join ytd_py yp
    on ld.company_entity_id = yp.company_entity_id
   and ld.location_tag = yp.location_tag
  order by ld.company_entity_id, ld.location_tag;
end;
$function$;

select public.refresh_sales_verification_store_comp_summary();

-- 20260707020000_sales_verification_summary_tax_shipping.sql
-- Adds Taxes/Shipping sums to sales_verification_filtered_summary()'s
-- by-location breakdown, for the Sales Report page's "By location" table
-- and its CSV export.
--
-- Line detail (row-level) already showed taxes/shipping per row; the
-- location rollup never summed them. Needed for accounting reconciliation
-- (matches the legacy Power BI store-level report's SUM Taxes / SUM
-- Shipping columns).

create or replace function public.sales_verification_filtered_summary(
  p_date_from date default null,
  p_date_to date default null,
  p_location_tag text default null,
  p_search text default null,
  p_quick text default 'all'
)
returns jsonb
language plpgsql
stable
set search_path to 'public'
as $function$
declare
  v_company uuid;
  v_search text;
  v_result jsonb;
begin
  v_company := active_company_id();
  if v_company is null then
    return jsonb_build_object(
      'total_rows', 0, 'total_units', 0, 'total_net', 0, 'total_refunds', 0,
      'min_date', null, 'max_date', null, 'refund_discrepancy_count', 0,
      'blank_sku_count', 0, 'negative_net_count', 0, 'batch_count', 0,
      'location_count', 0, 'locations', '[]'::jsonb
    );
  end if;
  v_search := nullif(trim(p_search), '');
  if v_search is not null then v_search := '%' || v_search || '%'; end if;
  with filtered as (
    select s.location_tag, s.day_date, s.product_name, s.sku, s.sync_batch_id,
      s.total_quantity_sold, s.total_gross_sales, s.total_discounts, s.total_refunds,
      s.total_net_sales, s.taxes, s.shipping,
      coalesce(s.sum_total_sales, s.total_sales) as total_sales
    from public.sales_by_day_verification_v s
    where s.company_entity_id = v_company
      and (p_location_tag is null or p_location_tag = '' or s.location_tag = p_location_tag)
      and (p_date_from is null or s.day_date >= p_date_from)
      and (p_date_to is null or s.day_date <= p_date_to)
      and (v_search is null or s.product_name ilike v_search or s.sku ilike v_search
        or s.vendor_original ilike v_search or s.product_type ilike v_search)
      and (coalesce(p_quick, 'all') = 'all'
        or (p_quick = 'refund_discrepancy' and (lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
          or lower(coalesce(s.sku, '')) = '[refund discrepancy]'))
        or (p_quick = 'blank_sku' and coalesce(trim(s.sku), '') = '')
        or (p_quick = 'negative_net' and coalesce(s.total_net_sales, 0) < 0))
  ), totals as (
    select count(*)::bigint as total_rows,
      coalesce(sum(total_quantity_sold), 0)::bigint as total_units,
      coalesce(sum(total_net_sales), 0) as total_net,
      coalesce(sum(total_refunds), 0) as total_refunds,
      min(day_date) as min_date, max(day_date) as max_date,
      count(*) filter (where lower(coalesce(product_name, '')) = '[refund discrepancy]'
        or lower(coalesce(sku, '')) = '[refund discrepancy]')::bigint as refund_discrepancy_count,
      count(*) filter (where coalesce(trim(sku), '') = '')::bigint as blank_sku_count,
      count(*) filter (where coalesce(total_net_sales, 0) < 0)::bigint as negative_net_count,
      count(distinct sync_batch_id) filter (where sync_batch_id is not null)::bigint as batch_count
    from filtered
  ), by_location as (
    select coalesce(location_tag, 'unknown') as location_tag, count(*)::bigint as row_count,
      min(day_date) as min_date, max(day_date) as max_date,
      coalesce(sum(total_quantity_sold), 0)::bigint as units,
      coalesce(sum(total_gross_sales), 0) as gross,
      coalesce(sum(total_discounts), 0) as discounts,
      coalesce(sum(total_refunds), 0) as refunds,
      coalesce(sum(taxes), 0) as taxes,
      coalesce(sum(shipping), 0) as shipping,
      coalesce(sum(total_net_sales), 0) as net,
      coalesce(sum(total_sales), 0) as total_sales
    from filtered group by coalesce(location_tag, 'unknown') order by location_tag
  )
  select jsonb_build_object(
    'total_rows', t.total_rows, 'total_units', t.total_units, 'total_net', t.total_net,
    'total_refunds', t.total_refunds, 'min_date', t.min_date, 'max_date', t.max_date,
    'refund_discrepancy_count', t.refund_discrepancy_count, 'blank_sku_count', t.blank_sku_count,
    'negative_net_count', t.negative_net_count, 'batch_count', t.batch_count,
    'location_count', (select count(*)::bigint from by_location),
    'locations', coalesce((select jsonb_agg(to_jsonb(bl) order by bl.location_tag) from by_location bl), '[]'::jsonb)
  ) into v_result from totals t;
  return v_result;
end;
$function$;

-- ============================================================
-- 20260707030000_comp_summary_complete_day_anchor.sql
-- Anchor comps to the last COMPLETE business day (Pacific) so the
-- in-progress sync day never skews Day/MTD/YTD vs full PY days.
-- ============================================================

-- Anchor sales_verification_store_comp_summary to the last COMPLETE business
-- day instead of max(day_date).
--
-- Why: the Shopify incremental sync runs after shop-local midnight (nightly
-- 11:00 UTC, plus any manual runs during the day), so sales_by_day always
-- contains a few hours of the in-progress day. Anchoring comps to
-- max(day_date) made the "Day" comp compare a partial current day against a
-- full prior-year day (e.g. $3.4k vs $106k on 2026-07-07), and leaked the
-- partial day into MTD/YTD while the PY windows covered full days. CY/PY can
-- never tie out for an in-progress day at daily grain, so the summary now
-- excludes it: a day only counts once it has ended in America/Los_Angeles —
-- the shop's home timezone, and also the last continental-US zone to roll
-- over, so a "complete" day is complete for every store. MTD/YTD windows
-- derive from the same anchor, so both sides always cover the same number of
-- complete days.
--
-- Everything else matches 20260707010000_store_comp_summary_discounts.sql.

create or replace function public.refresh_sales_verification_store_comp_summary()
returns void
language plpgsql
set statement_timeout to '120s'
as $function$
begin
  truncate table public.sales_verification_store_comp_summary;

  insert into public.sales_verification_store_comp_summary (
    company_entity_id,
    location_tag,
    as_of_date,
    py_as_of_date,
    min_day_date,
    max_day_date,
    row_count,
    blank_sku_rows,
    refund_discrepancy_rows,
    cur_day_qty,
    cur_day_net,
    cur_day_refunds,
    cur_day_total,
    cur_day_discounts,
    py_day_qty,
    py_day_net,
    py_day_refunds,
    py_day_total,
    py_day_discounts,
    cur_mtd_qty,
    cur_mtd_net,
    cur_mtd_refunds,
    cur_mtd_total,
    cur_mtd_discounts,
    py_mtd_qty,
    py_mtd_net,
    py_mtd_refunds,
    py_mtd_total,
    py_mtd_discounts,
    cur_ytd_qty,
    cur_ytd_net,
    cur_ytd_refunds,
    cur_ytd_total,
    cur_ytd_discounts,
    py_ytd_qty,
    py_ytd_net,
    py_ytd_refunds,
    py_ytd_total,
    py_ytd_discounts,
    day_net_var,
    day_net_var_pct,
    mtd_net_var,
    mtd_net_var_pct,
    ytd_net_var,
    ytd_net_var_pct,
    day_qty_var,
    day_qty_var_pct,
    mtd_qty_var,
    mtd_qty_var_pct,
    ytd_qty_var,
    ytd_qty_var_pct,
    day_total_var,
    day_total_var_pct,
    mtd_total_var,
    mtd_total_var_pct,
    ytd_total_var,
    ytd_total_var_pct,
    day_discounts_var,
    day_discounts_var_pct,
    mtd_discounts_var,
    mtd_discounts_var_pct,
    ytd_discounts_var,
    ytd_discounts_var_pct,
    refreshed_at
  )
  with max_day as (
    select
      company_entity_id,
      max(day_date)::date as as_of_date
    from public.sales_by_day_verification_v
    where company_entity_id is not null
      -- Only days that have fully ended (shop-local / Pacific) can anchor the
      -- comps — the in-progress day is partial by definition and would skew
      -- Day, MTD and YTD against full PY days.
      and day_date < (now() at time zone 'America/Los_Angeles')::date
    group by company_entity_id
  ),
  periods as (
    select
      company_entity_id,
      as_of_date,
      (as_of_date - interval '1 year')::date as py_as_of_date,
      date_trunc('month', as_of_date)::date as cur_mtd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        extract(month from as_of_date)::int,
        1
      )::date as py_mtd_start,
      date_trunc('year', as_of_date)::date as cur_ytd_start,
      make_date(
        extract(year from (as_of_date - interval '1 year'))::int,
        1,
        1
      )::date as py_ytd_start
    from max_day
  ),
  base as (
    select
      s.company_entity_id,
      s.location_tag,
      s.day_date::date as day_date,
      coalesce(s.total_quantity_sold, 0)::numeric as qty,
      coalesce(s.total_net_sales, 0)::numeric as net_sales,
      coalesce(s.total_refunds, 0)::numeric as refunds,
      coalesce(s.total_sales, 0)::numeric as total_sales,
      coalesce(s.total_discounts, 0)::numeric as discounts,
      case
        when coalesce(trim(s.sku), '') = '' then 1
        else 0
      end as blank_sku_row,
      case
        when lower(coalesce(s.product_name, '')) = '[refund discrepancy]'
          or lower(coalesce(s.sku, '')) = '[refund discrepancy]'
        then 1
        else 0
      end as refund_discrepancy_row
    from public.sales_by_day_verification_v s
    where s.company_entity_id is not null
  ),
  location_dates as (
    select
      b.company_entity_id,
      b.location_tag,
      min(b.day_date) as min_day_date,
      max(b.day_date) as max_day_date,
      count(*) as row_count,
      sum(b.blank_sku_row) as blank_sku_rows,
      sum(b.refund_discrepancy_row) as refund_discrepancy_rows
    from base b
    group by b.company_entity_id, b.location_tag
  ),
  day_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_day_qty,
      sum(b.net_sales) as cur_day_net,
      sum(b.refunds) as cur_day_refunds,
      sum(b.total_sales) as cur_day_total,
      sum(b.discounts) as cur_day_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  day_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_day_qty,
      sum(b.net_sales) as py_day_net,
      sum(b.refunds) as py_day_refunds,
      sum(b.total_sales) as py_day_total,
      sum(b.discounts) as py_day_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date = p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_mtd_qty,
      sum(b.net_sales) as cur_mtd_net,
      sum(b.refunds) as cur_mtd_refunds,
      sum(b.total_sales) as cur_mtd_total,
      sum(b.discounts) as cur_mtd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_mtd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  mtd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_mtd_qty,
      sum(b.net_sales) as py_mtd_net,
      sum(b.refunds) as py_mtd_refunds,
      sum(b.total_sales) as py_mtd_total,
      sum(b.discounts) as py_mtd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_mtd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_cur as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as cur_ytd_qty,
      sum(b.net_sales) as cur_ytd_net,
      sum(b.refunds) as cur_ytd_refunds,
      sum(b.total_sales) as cur_ytd_total,
      sum(b.discounts) as cur_ytd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.cur_ytd_start and p.as_of_date
    group by b.company_entity_id, b.location_tag
  ),
  ytd_py as (
    select
      b.company_entity_id,
      b.location_tag,
      sum(b.qty) as py_ytd_qty,
      sum(b.net_sales) as py_ytd_net,
      sum(b.refunds) as py_ytd_refunds,
      sum(b.total_sales) as py_ytd_total,
      sum(b.discounts) as py_ytd_discounts
    from base b
    join periods p
      on p.company_entity_id = b.company_entity_id
    where b.day_date between p.py_ytd_start and p.py_as_of_date
    group by b.company_entity_id, b.location_tag
  )
  select
    ld.company_entity_id,
    ld.location_tag,
    p.as_of_date,
    p.py_as_of_date,
    ld.min_day_date,
    ld.max_day_date,
    ld.row_count,
    ld.blank_sku_rows,
    ld.refund_discrepancy_rows,

    coalesce(dc.cur_day_qty, 0),
    coalesce(dc.cur_day_net, 0),
    coalesce(dc.cur_day_refunds, 0),
    coalesce(dc.cur_day_total, 0),
    coalesce(dc.cur_day_discounts, 0),
    coalesce(dp.py_day_qty, 0),
    coalesce(dp.py_day_net, 0),
    coalesce(dp.py_day_refunds, 0),
    coalesce(dp.py_day_total, 0),
    coalesce(dp.py_day_discounts, 0),

    coalesce(mc.cur_mtd_qty, 0),
    coalesce(mc.cur_mtd_net, 0),
    coalesce(mc.cur_mtd_refunds, 0),
    coalesce(mc.cur_mtd_total, 0),
    coalesce(mc.cur_mtd_discounts, 0),
    coalesce(mp.py_mtd_qty, 0),
    coalesce(mp.py_mtd_net, 0),
    coalesce(mp.py_mtd_refunds, 0),
    coalesce(mp.py_mtd_total, 0),
    coalesce(mp.py_mtd_discounts, 0),

    coalesce(yc.cur_ytd_qty, 0),
    coalesce(yc.cur_ytd_net, 0),
    coalesce(yc.cur_ytd_refunds, 0),
    coalesce(yc.cur_ytd_total, 0),
    coalesce(yc.cur_ytd_discounts, 0),
    coalesce(yp.py_ytd_qty, 0),
    coalesce(yp.py_ytd_net, 0),
    coalesce(yp.py_ytd_refunds, 0),
    coalesce(yp.py_ytd_total, 0),
    coalesce(yp.py_ytd_discounts, 0),

    coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0),
    case
      when coalesce(dp.py_day_net, 0) = 0 then null
      else (coalesce(dc.cur_day_net, 0) - coalesce(dp.py_day_net, 0)) / nullif(dp.py_day_net, 0)
    end,

    coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0),
    case
      when coalesce(mp.py_mtd_net, 0) = 0 then null
      else (coalesce(mc.cur_mtd_net, 0) - coalesce(mp.py_mtd_net, 0)) / nullif(mp.py_mtd_net, 0)
    end,

    coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0),
    case
      when coalesce(yp.py_ytd_net, 0) = 0 then null
      else (coalesce(yc.cur_ytd_net, 0) - coalesce(yp.py_ytd_net, 0)) / nullif(yp.py_ytd_net, 0)
    end,

    coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0),
    case
      when coalesce(dp.py_day_qty, 0) = 0 then null
      else (coalesce(dc.cur_day_qty, 0) - coalesce(dp.py_day_qty, 0)) / nullif(dp.py_day_qty, 0)
    end,

    coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0),
    case
      when coalesce(mp.py_mtd_qty, 0) = 0 then null
      else (coalesce(mc.cur_mtd_qty, 0) - coalesce(mp.py_mtd_qty, 0)) / nullif(mp.py_mtd_qty, 0)
    end,

    coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0),
    case
      when coalesce(yp.py_ytd_qty, 0) = 0 then null
      else (coalesce(yc.cur_ytd_qty, 0) - coalesce(yp.py_ytd_qty, 0)) / nullif(yp.py_ytd_qty, 0)
    end,

    coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0),
    case
      when coalesce(dp.py_day_total, 0) = 0 then null
      else (coalesce(dc.cur_day_total, 0) - coalesce(dp.py_day_total, 0)) / nullif(dp.py_day_total, 0)
    end,

    coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0),
    case
      when coalesce(mp.py_mtd_total, 0) = 0 then null
      else (coalesce(mc.cur_mtd_total, 0) - coalesce(mp.py_mtd_total, 0)) / nullif(mp.py_mtd_total, 0)
    end,

    coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0),
    case
      when coalesce(yp.py_ytd_total, 0) = 0 then null
      else (coalesce(yc.cur_ytd_total, 0) - coalesce(yp.py_ytd_total, 0)) / nullif(yp.py_ytd_total, 0)
    end,

    coalesce(dc.cur_day_discounts, 0) - coalesce(dp.py_day_discounts, 0),
    case
      when coalesce(dp.py_day_discounts, 0) = 0 then null
      else (coalesce(dc.cur_day_discounts, 0) - coalesce(dp.py_day_discounts, 0)) / nullif(dp.py_day_discounts, 0)
    end,

    coalesce(mc.cur_mtd_discounts, 0) - coalesce(mp.py_mtd_discounts, 0),
    case
      when coalesce(mp.py_mtd_discounts, 0) = 0 then null
      else (coalesce(mc.cur_mtd_discounts, 0) - coalesce(mp.py_mtd_discounts, 0)) / nullif(mp.py_mtd_discounts, 0)
    end,

    coalesce(yc.cur_ytd_discounts, 0) - coalesce(yp.py_ytd_discounts, 0),
    case
      when coalesce(yp.py_ytd_discounts, 0) = 0 then null
      else (coalesce(yc.cur_ytd_discounts, 0) - coalesce(yp.py_ytd_discounts, 0)) / nullif(yp.py_ytd_discounts, 0)
    end,

    now()
  from location_dates ld
  join periods p
    on p.company_entity_id = ld.company_entity_id
  left join day_cur dc
    on ld.company_entity_id = dc.company_entity_id
   and ld.location_tag = dc.location_tag
  left join day_py dp
    on ld.company_entity_id = dp.company_entity_id
   and ld.location_tag = dp.location_tag
  left join mtd_cur mc
    on ld.company_entity_id = mc.company_entity_id
   and ld.location_tag = mc.location_tag
  left join mtd_py mp
    on ld.company_entity_id = mp.company_entity_id
   and ld.location_tag = mp.location_tag
  left join ytd_cur yc
    on ld.company_entity_id = yc.company_entity_id
   and ld.location_tag = yc.location_tag
  left join ytd_py yp
    on ld.company_entity_id = yp.company_entity_id
   and ld.location_tag = yp.location_tag
  order by ld.company_entity_id, ld.location_tag;
end;
$function$;

select public.refresh_sales_verification_store_comp_summary();

-- ============================================================
-- 20260708000000_product_samples_tracker_link.sql
-- product_samples.tracker_id: direct sample -> pipeline item link
-- (backfill via shared products_master link, then exact title match)
-- ============================================================

-- Direct link between a physical sample (product_samples) and its product
-- pipeline item (product_tracker).
--
-- Before this, the only relation between the two was an OPTIONAL shared
-- products_master link — a sample whose product wasn't in the catalog yet
-- (the common case for new development) had no way to reach its pipeline
-- item, so the consolidated Products page couldn't show samples under a
-- product or jump between the two without dead ends.

alter table public.product_samples
  add column if not exists tracker_id uuid references public.product_tracker(id) on delete set null;

create index if not exists product_samples_tracker_id_idx
  on public.product_samples (tracker_id);

-- Backfill 1: samples and tracker items that share a products_master link.
-- distinct on picks the oldest tracker item per (company, master) so an
-- ambiguous match never fans out.
update public.product_samples s
set tracker_id = t.id
from (
  select distinct on (company_entity_id, product_master_id) id, company_entity_id, product_master_id
  from public.product_tracker
  where product_master_id is not null
  order by company_entity_id, product_master_id, created_at asc
) t
where s.tracker_id is null
  and s.product_master_id is not null
  and t.product_master_id = s.product_master_id
  and t.company_entity_id is not distinct from s.company_entity_id;

-- Backfill 2: exact (case-insensitive) title match for the rest.
update public.product_samples s
set tracker_id = t.id
from (
  select distinct on (company_entity_id, lower(product_title)) id, company_entity_id, lower(product_title) as title_key
  from public.product_tracker
  order by company_entity_id, lower(product_title), created_at asc
) t
where s.tracker_id is null
  and t.title_key = lower(s.product_title)
  and t.company_entity_id is not distinct from s.company_entity_id;

-- ============================================================
-- 20260708010000_tasks_evergreen_personal.sql
-- Evergreen (no-launch) tasks + personal list columns + private-task RLS
-- ============================================================

-- Task Manager upgrades: evergreen (no-launch) tasks + personal to-do lists.
--
-- launch_tasks.launch_id was NOT NULL, so every task had to belong to a
-- launch — the marketing team needs standing/evergreen to-dos and personal
-- lists that aren't campaign-bound. Also adds the columns those lists need:
-- estimated effort, a manual per-person sort order, private tasks, and
-- created_by so private visibility can include the author.

alter table public.launch_tasks alter column launch_id drop not null;

alter table public.launch_tasks
  add column if not exists estimated_minutes integer,
  add column if not exists sort_order numeric,
  add column if not exists is_private boolean not null default false,
  add column if not exists created_by uuid references auth.users(id) on delete set null;

alter table public.launch_tasks alter column created_by set default auth.uid();

-- Seed per-person ordering for existing tasks: priority, then due date,
-- then age — the same heuristic the UI's "Auto-arrange" uses.
update public.launch_tasks lt
set sort_order = ranked.rn
from (
  select id,
         row_number() over (
           partition by company_entity_id, assigned_to_user_id
           order by
             case priority when 'critical' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
             due_date asc nulls last,
             created_at asc
         ) as rn
  from public.launch_tasks
) ranked
where lt.id = ranked.id
  and lt.sort_order is null;

-- Private tasks are only visible to their assignee and their creator.
-- (The write policy stays company-scoped: this is a visibility feature for
-- a 7-admin team, not a security boundary.)
drop policy if exists launch_tasks_active_select on public.launch_tasks;
create policy launch_tasks_active_select on public.launch_tasks
  for select to authenticated
  using (
    company_entity_id = active_company_id()
    and (
      not is_private
      or assigned_to_user_id = auth.uid()
      or created_by = auth.uid()
    )
  );

-- ============================================================
-- 20260721000000_fix_launch_tasks_private_select_leak.sql
-- launch_tasks: split the ALL write policy so it no longer implicitly
-- grants unrestricted SELECT, overriding the is_private filter above.
-- ============================================================

drop policy if exists launch_tasks_active_write on public.launch_tasks;

drop policy if exists launch_tasks_active_insert on public.launch_tasks;
create policy launch_tasks_active_insert on public.launch_tasks
  for insert to authenticated
  with check (company_entity_id = active_company_id());

drop policy if exists launch_tasks_active_update on public.launch_tasks;
create policy launch_tasks_active_update on public.launch_tasks
  for update to authenticated
  using (company_entity_id = active_company_id())
  with check (company_entity_id = active_company_id());

drop policy if exists launch_tasks_active_delete on public.launch_tasks;
create policy launch_tasks_active_delete on public.launch_tasks
  for delete to authenticated
  using (company_entity_id = active_company_id());

-- ============================================================
-- 20260708020000_product_tags_company_scope.sql
-- product_tags: company column + backfill + stamp trigger + active-company RLS
-- ============================================================

-- Company-scope product_tags like the rest of the operational tables.
--
-- The table came from a legacy Google Sheet import and was skipped by the
-- 20260616 multi-tenant backfill; its policies were plain
-- authenticated-read / admin-write, so any future second company's users
-- would have seen Baseballism's catalog tags through the Products page's
-- Catalog tab. Tags are now managed in SILO alone, so the table gets the
-- standard treatment: company column, Baseballism backfill, insert stamp
-- trigger, and active-company RLS.

alter table public.product_tags
  add column if not exists company_entity_id uuid;

update public.product_tags
set company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
where company_entity_id is null;

create index if not exists product_tags_company_entity_id_idx
  on public.product_tags (company_entity_id);

-- Stamp inserts with the active company when the client omits the column
-- (same trigger every other company-scoped table uses).
drop trigger if exists stamp_company_entity_id on public.product_tags;
create trigger stamp_company_entity_id
  before insert on public.product_tags
  for each row
  execute function public.stamp_company_entity_id();

-- Replace the legacy open policies with active-company isolation.
-- Write semantics preserved: admin-only, now additionally company-bound.
drop policy if exists "Allow authenticated read product_tags" on public.product_tags;
drop policy if exists product_tags_select_authenticated on public.product_tags;
drop policy if exists product_tags_insert_admin_only on public.product_tags;
drop policy if exists product_tags_update_admin_only on public.product_tags;
drop policy if exists product_tags_delete_admin_only on public.product_tags;

create policy product_tags_active_select on public.product_tags
  for select to authenticated
  using (company_entity_id = active_company_id());

create policy product_tags_active_write on public.product_tags
  for all to authenticated
  using (company_entity_id = active_company_id() and is_admin_user())
  with check (company_entity_id = active_company_id() and is_admin_user());

-- ============================================================
-- 20260708030000_inventory_on_hand_company_scope.sql
-- inventory_on_hand: backfill NULL company rows + company-bound write policy
-- ============================================================

-- Finish company isolation for inventory_on_hand.
--
-- The column existed and Shopify-sourced snapshots stamped it, but:
-- 1. The Sheets nightly sync never stamped inventory rows (fixed in
--    scripts/sync-silo-inventory-sales.mjs alongside this migration), leaving
--    ~816k legacy rows with NULL company — invisible to the company-scoped
--    select policy and orphaned from any tenant.
-- 2. The old inventory_on_hand_admin_all policy (ALL for any admin-role user)
--    had NO company predicate. Policies are OR'd, so any company's admin
--    could read and write every row, silently bypassing
--    inventory_on_hand_select_company.

-- Backfill legacy Sheets rows to Baseballism.
update public.inventory_on_hand
set company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
where company_entity_id is null;

create index if not exists inventory_on_hand_company_entity_id_idx
  on public.inventory_on_hand (company_entity_id);

-- Replace the company-blind admin policy with the standard company-bound
-- write policy (same shape as sales_by_day). Select policy already correct.
drop policy if exists inventory_on_hand_admin_all on public.inventory_on_hand;

create policy inventory_on_hand_active_write on public.inventory_on_hand
  for all to authenticated
  using (company_entity_id = active_company_id() and is_admin_user())
  with check (company_entity_id = active_company_id() and is_admin_user());

-- ============================================================
-- 20260708040000_sales_rollup_mv_company_scope.sql
-- Monthly sales rollup MV rebuilt per-company; service_role-only; filtered view
-- ============================================================

-- Company-scope the monthly sales rollup (planning-scenarios' baseline data).
--
-- sales_monthly_product_type_rollup_mv aggregated ALL companies' sales_by_day
-- into one blended rollup with no company column, and 20260625140000 granted
-- authenticated direct SELECT on it — materialized views bypass RLS, so
-- test-co users saw Baseballism's numbers in Planning Scenarios (and
-- Baseballism's rollup silently included test-co rows). The identically
-- shaped security-invoker view existed but nothing used it and it computed
-- live over 4.7M rows.
--
-- New shape (same pattern as inventory_on_hand_current_mv):
--   MV: grouped by company_entity_id, service_role-only
--   View: security_invoker, filters company_entity_id = active_company_id()
--   RPC: refresh_sales_monthly_rollup_mv() — called by the nightly Shopify sync

drop view if exists public.sales_monthly_product_type_rollup_v;
drop materialized view if exists public.sales_monthly_product_type_rollup_mv;

create materialized view public.sales_monthly_product_type_rollup_mv as
select
  company_entity_id,
  (date_trunc('month', day_date::timestamptz))::date as month_start,
  to_char(date_trunc('month', day_date::timestamptz), 'YYYY-MM') as month_key,
  location_tag as location,
  case
    when location_tag = 'online' then 'online'
    when location_tag ilike '%wholesale%' then 'wholesale'
    when location_tag ilike '%faire%' then 'wholesale'
    when location_tag ilike '%dsg%' then 'wholesale'
    when location_tag ilike '%popup%' or location_tag ilike '%pop_up%' then 'event'
    else 'retail'
  end as channel,
  coalesce(nullif(product_type, ''), 'Uncategorized') as product_type,
  count(*) as rows,
  count(distinct sku) as unique_skus,
  sum(coalesce(total_quantity_sold, 0))::numeric as units,
  round(sum(coalesce(total_gross_sales, 0)), 2) as gross,
  round(sum(coalesce(total_discounts, 0)), 2) as discounts,
  round(sum(coalesce(total_refunds, 0)), 2) as refunds,
  round(sum(coalesce(total_net_sales, 0)), 2) as net,
  round(sum(coalesce(total_sales, 0)), 2) as total_sales,
  round(sum(coalesce(total_net_sales, 0)) / nullif(sum(coalesce(total_quantity_sold, 0))::numeric, 0), 2) as avg_net_per_unit
from public.sales_by_day
where company_entity_id is not null
group by company_entity_id, 2, 3, location_tag, 5, 6
with no data;

create unique index sales_monthly_rollup_mv_uq
  on public.sales_monthly_product_type_rollup_mv (company_entity_id, month_key, location, product_type);

-- MV bypasses RLS — only the refresh path may touch it directly.
revoke select on public.sales_monthly_product_type_rollup_mv from anon, authenticated;
grant select on public.sales_monthly_product_type_rollup_mv to service_role;

-- Company-filtered reader (what pages use). Same output columns as before.
create view public.sales_monthly_product_type_rollup_v
with (security_invoker = true) as
select month_start, month_key, location, channel, product_type,
       rows, unique_skus, units, gross, discounts, refunds, net,
       total_sales, avg_net_per_unit
from public.sales_monthly_product_type_rollup_mv
where company_entity_id = active_company_id();

grant select on public.sales_monthly_product_type_rollup_v to authenticated;

create or replace function public.refresh_sales_monthly_rollup_mv()
returns void
language plpgsql
security definer
set search_path = public
set statement_timeout to '300s'
as $$
begin
  -- concurrently requires the unique index above and a populated MV;
  -- fall back to a plain refresh the first time (WITH NO DATA above).
  begin
    refresh materialized view concurrently public.sales_monthly_product_type_rollup_mv;
  exception when others then
    refresh materialized view public.sales_monthly_product_type_rollup_mv;
  end;
end;
$$;

revoke execute on function public.refresh_sales_monthly_rollup_mv() from public, anon, authenticated;
grant execute on function public.refresh_sales_monthly_rollup_mv() to service_role;

-- ============================================================
-- 20260708050000_sales_velocity_mv_company_scope.sql
-- Velocity MV rebuilt per-company; workboard join same-company; orphan MV locked
-- ============================================================

-- Company-scope the sales velocity chain (inventory workboard + planning
-- demand math). Completes the MV isolation sweep: inventory_on_hand_current_mv
-- (already scoped), sales_monthly_product_type_rollup_mv (20260708040000),
-- and now sales_velocity_by_sku_location_mv.
--
-- The velocity MV grouped ALL companies' sales_by_day by (location, sku) with
-- no company column, and inventory_workboard_v joined it on location+sku only
-- — so a test-co inventory row whose location/SKU collides with Baseballism's
-- (e.g. 'online' + shared seed SKUs) picked up Baseballism's sell-through.
--
-- Same pattern as the other MVs: company column in the MV, service_role-only
-- access, and the security-invoker view filters active_company_id() so the
-- workboard join becomes same-company by construction (its output columns are
-- unchanged).

drop view if exists public.inventory_workboard_v;
drop view if exists public.sales_velocity_by_sku_location_v;
drop materialized view if exists public.sales_velocity_by_sku_location_mv;

create materialized view public.sales_velocity_by_sku_location_mv as
  select
    company_entity_id,
    lower(trim(location_tag))   as location_tag,
    trim(sku)                   as variant_sku,
    sum(case when day_date >= current_date - interval '7 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_7d,
    sum(case when day_date >= current_date - interval '30 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_30d,
    sum(case when day_date >= current_date - interval '90 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_90d,
    sum(case when day_date >= current_date - interval '120 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_120d,
    sum(case when day_date >= current_date - interval '365 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_365d,
    round(sum(case when day_date >= current_date - interval '7 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 7,   4) as avg_day_7,
    round(sum(case when day_date >= current_date - interval '30 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 30,  4) as avg_day_30,
    round(sum(case when day_date >= current_date - interval '90 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 90,  4) as avg_day_90,
    round(sum(case when day_date >= current_date - interval '120 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 120, 4) as avg_day_120,
    round(sum(case when day_date >= current_date - interval '365 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 365, 4) as avg_day_365,
    max(day_date) filter (where coalesce(total_quantity_sold, 0) <> 0) as last_sold_date
  from public.sales_by_day
  where sku is not null and trim(sku) <> ''
    and company_entity_id is not null
  group by company_entity_id, lower(trim(location_tag)), trim(sku)
with no data;

create unique index sales_velocity_mv_co_loc_sku
  on public.sales_velocity_by_sku_location_mv (company_entity_id, location_tag, variant_sku);

revoke select on public.sales_velocity_by_sku_location_mv from anon, authenticated, public;
grant select on public.sales_velocity_by_sku_location_mv to service_role;

-- Company-filtered reader — output columns unchanged (no company col), so the
-- workboard join below and any other consumer keep working as-is.
create view public.sales_velocity_by_sku_location_v
  with (security_invoker = true)
as
  select location_tag, variant_sku, qty_7d, qty_30d, qty_90d, qty_120d,
         qty_365d, avg_day_7, avg_day_30, avg_day_90, avg_day_120,
         avg_day_365, last_sold_date
  from public.sales_velocity_by_sku_location_mv
  where company_entity_id = active_company_id();

grant select on public.sales_velocity_by_sku_location_v to authenticated;

-- Recreate inventory_workboard_v (dropped above) — identical definition;
-- both join sides are now company-filtered.
create view public.inventory_workboard_v
  with (security_invoker = true)
as
  select
    i.id,
    i.location_tag,
    i.source,
    i.location,
    i.product_title,
    i.variant_title,
    i.variant_sku,
    i.shop_domain,
    i.variant_barcode,
    i.est_oos_date,
    i.variant_created_at,
    i.product_type,
    i.product_image,
    i.product_image_url,
    i.retail_price,
    i.total_available_quantity,
    i.total_available_inventory_value,
    i.qty_sold_30d,
    i.avg_qty_sold_per_day,
    i.est_days_before_oos,
    i.snapshot_at,
    i.row_hash,
    i.location_name,
    i.sync_batch_id,
    i.company_entity_id,
    coalesce(v.qty_7d,     0) as qty_7d,
    coalesce(v.qty_30d,    0) as sold_30,
    coalesce(v.qty_90d,    0) as qty_90d,
    coalesce(v.qty_120d,   0) as qty_120d,
    coalesce(v.qty_365d,   0) as qty_365d,
    coalesce(v.avg_day_7,  0) as avg_day_7,
    coalesce(v.avg_day_30, 0) as avg_day_30,
    coalesce(v.avg_day_90, 0) as avg_day_90,
    coalesce(v.avg_day_120,0) as avg_day_120,
    coalesce(v.avg_day_365,0) as avg_day_365,
    v.last_sold_date,
    case
      when coalesce(v.avg_day_30, 0) > 0
        then round(coalesce(i.total_available_quantity, 0)::numeric / v.avg_day_30, 1)
      when coalesce(v.avg_day_7, 0) > 0
        then round(coalesce(i.total_available_quantity, 0)::numeric / v.avg_day_7, 1)
      else null
    end as days_oos,
    case
      when coalesce(v.avg_day_30, 0) > 0 then '30d'
      when coalesce(v.avg_day_7,  0) > 0 then '7d'
      else 'none'
    end as velocity_basis
  from public.inventory_on_hand_current_v i
  left join public.sales_velocity_by_sku_location_v v
    on  lower(trim(i.location_tag)) = v.location_tag
    and trim(i.variant_sku)         = v.variant_sku;

grant select on public.inventory_workboard_v to authenticated;

-- Refresh RPC: concurrent when possible, plain fallback for the first
-- populate after a rebuild (WITH NO DATA above).
create or replace function public.refresh_sales_velocity_mv()
returns void
language plpgsql
security definer
set search_path = public
set statement_timeout to '300s'
as $$
begin
  begin
    refresh materialized view concurrently public.sales_velocity_by_sku_location_mv;
  exception when others then
    refresh materialized view public.sales_velocity_by_sku_location_mv;
  end;
end;
$$;

revoke execute on function public.refresh_sales_velocity_mv() from public, anon, authenticated;
grant execute on function public.refresh_sales_velocity_mv() to service_role;

-- sales_sku_location_rollup_mv: orphaned (no dependents, no repo references),
-- no company column — lock it down pending deletion in a later cleanup.
revoke select on public.sales_sku_location_rollup_mv from anon, authenticated, public;

-- ============================================================
-- 20260708060000_mv_reader_views_definer.sql
-- MV reader views → definer; lock ALL direct MV grants (incl. inventory MV)
-- ============================================================

-- The company-filtered MV reader views must be DEFINER views: with
-- security_invoker=true the invoking user needs SELECT on the MV itself,
-- which defeats locking the MVs down (20260708040000/050000 revoked the MV
-- grants and the workbench/planning pages promptly broke with "permission
-- denied for materialized view"). Definer views read the MV with owner
-- rights while the active_company_id() filter in the view body still scopes
-- rows per session user (auth.uid() resolves from the request JWT either
-- way). These views read ONLY materialized views — no RLS-bearing tables —
-- so definer semantics widen nothing.
--
-- Also closes a pre-existing hole found while decoding pg_class.relacl
-- (information_schema does not report matview grants — earlier audits were
-- blind here): inventory_on_hand_current_mv still granted anon AND
-- authenticated FULL privileges, i.e. a direct PostgREST cross-company read
-- path around the filtered view.

alter view public.sales_velocity_by_sku_location_v set (security_invoker = false);
alter view public.sales_monthly_product_type_rollup_v set (security_invoker = false);
alter view public.inventory_on_hand_current_v set (security_invoker = false);

revoke all on public.inventory_on_hand_current_mv from anon, authenticated, public;
revoke all on public.sales_velocity_by_sku_location_mv from anon, authenticated, public;
revoke all on public.sales_monthly_product_type_rollup_mv from anon, authenticated, public;
grant select on public.inventory_on_hand_current_mv to service_role;

grant select on public.inventory_on_hand_current_v to authenticated;
grant select on public.sales_velocity_by_sku_location_v to authenticated;
grant select on public.sales_monthly_product_type_rollup_v to authenticated;
grant select on public.inventory_workboard_v to authenticated;

-- ============================================================
-- 20260709000000_launch_task_templates_company_scope.sql
-- Company-scope launch_task_templates (last unscoped app-data table)
-- ============================================================

alter table public.launch_task_templates
  add column if not exists company_entity_id uuid references public.entities(id);

update public.launch_task_templates
   set company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
 where company_entity_id is null;

select public.attach_stamp_company_entity_id_triggers();

drop policy if exists "launch task templates read authenticated" on public.launch_task_templates;
drop policy if exists "launch task templates insert authenticated" on public.launch_task_templates;
drop policy if exists "launch task templates update authenticated" on public.launch_task_templates;

drop policy if exists launch_task_templates_active_select on public.launch_task_templates;
create policy launch_task_templates_active_select
  on public.launch_task_templates for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists launch_task_templates_active_insert on public.launch_task_templates;
create policy launch_task_templates_active_insert
  on public.launch_task_templates for insert to authenticated
  with check (company_entity_id = public.active_company_id());

drop policy if exists launch_task_templates_active_update on public.launch_task_templates;
create policy launch_task_templates_active_update
  on public.launch_task_templates for update to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());

-- ============================================================
-- 20260709010000_shopify_payouts_accounting.sql
-- Shopify Payments payouts + accounting export (tables, RLS, RPC, COA seed)
-- ============================================================
create table if not exists public.shopify_payouts (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid references public.shopify_connections(id),
  shop_domain text not null,
  payout_id text not null unique,
  payout_date date not null,
  status text,
  currency text,
  amount_net numeric not null default 0,
  charges_gross numeric not null default 0,
  charges_fee numeric not null default 0,
  refunds_gross numeric not null default 0,
  refunds_fee numeric not null default 0,
  adjustments_gross numeric not null default 0,
  adjustments_fee numeric not null default 0,
  reserved_funds_gross numeric not null default 0,
  reserved_funds_fee numeric not null default 0,
  retried_payouts_gross numeric not null default 0,
  retried_payouts_fee numeric not null default 0,
  synced_at timestamptz,
  sync_batch_id text,
  created_at timestamptz not null default now()
);

create index if not exists shopify_payouts_co_date_idx
  on public.shopify_payouts (company_entity_id, payout_date);
create index if not exists shopify_payouts_shop_date_idx
  on public.shopify_payouts (shop_domain, payout_date);

alter table public.shopify_payouts enable row level security;

-- Clients read their active company's payouts; only the sync (service_role,
-- bypasses RLS) writes.
drop policy if exists shopify_payouts_active_select on public.shopify_payouts;
create policy shopify_payouts_active_select
  on public.shopify_payouts for select to authenticated
  using (company_entity_id = public.active_company_id());

create table if not exists public.accounting_coa_map (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  map_key text not null,
  account_name text not null,
  updated_at timestamptz not null default now(),
  unique (company_entity_id, map_key)
);

alter table public.accounting_coa_map enable row level security;

drop policy if exists accounting_coa_map_active_select on public.accounting_coa_map;
create policy accounting_coa_map_active_select
  on public.accounting_coa_map for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists accounting_coa_map_active_insert on public.accounting_coa_map;
create policy accounting_coa_map_active_insert
  on public.accounting_coa_map for insert to authenticated
  with check (company_entity_id = public.active_company_id());

drop policy if exists accounting_coa_map_active_update on public.accounting_coa_map;
create policy accounting_coa_map_active_update
  on public.accounting_coa_map for update to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());

drop policy if exists accounting_coa_map_active_delete on public.accounting_coa_map;
create policy accounting_coa_map_active_delete
  on public.accounting_coa_map for delete to authenticated
  using (company_entity_id = public.active_company_id());

-- Stamp company on insert like every other company-scoped table.
select public.attach_stamp_company_entity_id_triggers();

-- Baseballism defaults — mirrors the existing Google Sheets journal entries.
insert into public.accounting_coa_map (company_entity_id, map_key, account_name)
values
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'revenue_template',  'In Store Retail Revenue - Shopify ({location})'),
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'freight',           'Freight Revenue'),
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'refunds_template',  'Sales Refunds - ({location})'),
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'discounts',         'COGS - Sales Discounts'),
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'tax_liability',     'COGS - Sales Tax Liability'),
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'tax_payable',       'Sales Tax Payable'),
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'accounts_receivable', 'Accounts Receivable'),
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'processing_fees',   'COGS - Processing Fees')
on conflict (company_entity_id, map_key) do nothing;

-- Server-side bucket aggregation for the Accounting Export page (a month of
-- SKU-level rows is ~50k — aggregate in the DB, not the browser). Security
-- invoker + the invoker verification view keeps company RLS in force.
create or replace function public.accounting_sales_buckets(p_from date, p_to date)
returns table (
  location_tag text,
  location_name text,
  gross numeric,
  discounts numeric,
  refunds numeric,
  shipping numeric,
  taxes numeric,
  total numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    location_tag,
    max(coalesce(location_name, location_tag)) as location_name,
    round(sum(coalesce(total_gross_sales, 0))::numeric, 2) as gross,
    round(sum(coalesce(total_discounts, 0))::numeric, 2) as discounts,
    round(sum(coalesce(total_refunds, 0))::numeric, 2) as refunds,
    round(sum(coalesce(shipping, sum_shipping, 0))::numeric, 2) as shipping,
    round(sum(coalesce(taxes, sum_taxes, 0))::numeric, 2) as taxes,
    round(sum(coalesce(total_sales, sum_total_sales, 0))::numeric, 2) as total
  from public.sales_by_day_verification_v
  where day_date >= p_from and day_date < p_to
  group by location_tag
  order by 8 desc;
$$;

grant execute on function public.accounting_sales_buckets(date, date) to authenticated;

-- ============================================================
-- 20260709020000_sync_jobs_allow_payouts_sync.sql
-- Allow 'payouts_sync' in sync_jobs.job_type CHECK constraint
-- ============================================================

alter table public.sync_jobs drop constraint if exists sync_jobs_job_type_check;
alter table public.sync_jobs add constraint sync_jobs_job_type_check
  -- Full final list (see 20260807000000 block at end of file) — intermediate
  -- narrower lists would fail re-runs once rows with later job types exist.
  check (job_type in (
    'test_connection', 'history_import', 'incremental_sales',
    'inventory_snapshot', 'catalog_sync', 'payouts_sync', 'draft_orders_sync',
    'google_ads_kpis', 'meta_ads_kpis', 'tiktok_ads_kpis', 'ga4_kpis'
  ));

-- ============================================================
-- 20260709030000_slack_po_status_accuracy.sql
-- Slack PO notifications: status-aware wording + PO_SENT transition trigger
-- ============================================================
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'Sent to Factory'
     and old.status is distinct from new.status then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/notify-slack',
      body := jsonb_build_object('type', 'PO_SENT', 'record', row_to_json(new))
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.notify_slack_po_sent() from public, anon;

drop trigger if exists trg_slack_po_sent on public.po_headers;
create trigger trg_slack_po_sent
  after update of status on public.po_headers
  for each row execute function public.notify_slack_po_sent();

create or replace function public.send_daily_slack_summary()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  _since         timestamptz := now() - interval '24 hours';
  _new_req       int;
  _new_pos       int;
  _new_pos_sent  int;
  _new_pos_draft int;
  _new_samples   int;
  _new_tasks     int;
  _new_launches  int;
  _arriving_7d   int;
  _not_ready     int;
begin
  select count(*) into _new_req     from public.payment_requests where created_at >= _since;
  select count(*) into _new_pos     from public.po_headers       where created_at >= _since;
  select count(*) into _new_pos_sent
    from public.po_headers
    where created_at >= _since and status = 'Sent to Factory';
  _new_pos_draft := _new_pos - _new_pos_sent;
  select count(*) into _new_samples from public.product_samples  where created_at >= _since;
  select count(*) into _new_tasks   from public.launch_tasks     where created_at >= _since;
  select count(*) into _new_launches from public.launch_calendar where created_at >= _since;

  select count(*) into _arriving_7d
    from public.po_headers
    where expected_arrival_date between current_date and current_date + 7
      and coalesce(status, '') not in ('Cancelled', 'Received', 'Draft');

  select count(*) into _not_ready
    from public.launch_calendar
    where launch_date between current_date and current_date + 7
      and (launch_readiness is null or launch_readiness <> 'ready');

  perform net.http_post(
    url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/notify-slack',
    body := jsonb_build_object(
      'type',               'DAILY_SUMMARY',
      'new_requests',       _new_req,
      'new_pos',            _new_pos,
      'new_pos_sent',       _new_pos_sent,
      'new_pos_draft',      _new_pos_draft,
      'new_samples',        _new_samples,
      'new_tasks',          _new_tasks,
      'new_launches',       _new_launches,
      'arriving_7d',        _arriving_7d,
      'launches_not_ready', _not_ready
    )
  );
end;
$$;

revoke execute on function public.send_daily_slack_summary() from public, anon;

-- ============================================================
-- 20260709040000_slack_skip_draft_po_posts.sql
-- Don't post Draft POs to Slack (PO_SENT trigger announces the send)
-- ============================================================
create or replace function public.notify_slack_po_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.status, '') <> 'Draft' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/notify-slack',
      body := jsonb_build_object('type', 'PO_CREATED', 'record', row_to_json(new))
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.notify_slack_po_created() from public, anon;

-- 20260709050000_silo_insights_engine.sql was retired 2026-09-01
-- (20260901030000_retire_silo_insights.sql, applied at the end of this file).
-- Its create-table/create-function block is intentionally not reproduced
-- here: a fresh rebuild from this file should never bring the retired
-- module back into existence, even transiently.
-- ============================================================
-- 20260710000000_accounting_tax_income_wash.sql
-- Sales tax income wash: seed tax_income_all COA map key
-- ============================================================

insert into public.accounting_coa_map (company_entity_id, map_key, account_name)
values
  ('3bd934c9-4cdd-429b-9076-f8f6b45d4eb7', 'tax_income_all', 'Sales Tax Income')
on conflict (company_entity_id, map_key) do nothing;

-- ============================================================
-- 20260713200000_performance_reviews_phase1.sql
-- Performance reviews Phase 1: roles, schema, manager-scoped RLS
-- ============================================================

-- Performance Reviews — Phase 1: roles, schema, RLS.
--
-- Visibility model (enforced here, not in the UI):
--   owner/executive  -> every employee, every review in their company
--   admin (manager)  -> only employees where employees.manager_user_id = them
--   authenticated employee -> only their own non-draft reviews (via employees.profile_id)
--   associates (no SILO login) -> nothing here; they go through the token
--     portal edge function (service role) in Phase 4
--   private notes    -> author only, not even exec/owner
--
-- NOTE: 'executive' is added to app_role in this migration but must not be
-- referenced as an enum literal ('executive'::app_role) in this same
-- transaction — all role checks below compare role::text instead.

-- ---------------------------------------------------------------------------
-- 1. Roles
-- ---------------------------------------------------------------------------
alter type public.app_role add value if not exists 'executive';

-- Executive outranks admin: let it pass the existing admin gate too
-- (backend hub, admin_* RPCs). Text comparison avoids same-transaction
-- enum-literal use.
create or replace function public.is_admin()
returns boolean
language sql stable
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and lower(p.role::text) in ('owner', 'admin', 'executive')
  );
$$;

create or replace function public.is_exec_or_owner()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and lower(p.role::text) in ('owner', 'executive')
  );
$$;

create or replace function public.reviews_can_manage()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and lower(p.role::text) in ('owner', 'executive', 'admin')
  );
$$;

revoke execute on function public.is_exec_or_owner() from public, anon;
revoke execute on function public.reviews_can_manage() from public, anon;
grant execute on function public.is_exec_or_owner() to authenticated, service_role;
grant execute on function public.reviews_can_manage() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  name text not null,
  email text not null,
  location text,
  job_title text,
  manager_user_id uuid not null references public.profiles(id),
  profile_id uuid references public.profiles(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists employees_company_email_uniq
  on public.employees (company_entity_id, lower(email));
create index if not exists employees_manager_idx on public.employees (manager_user_id);
create index if not exists employees_profile_idx on public.employees (profile_id);

create table if not exists public.review_templates (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  title text not null,
  description text,
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.review_template_questions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.review_templates(id) on delete cascade,
  company_entity_id uuid,
  position integer not null default 0,
  kind text not null check (kind in ('free_text', 'scale_1_4', 'scale_1_10', 'single_choice', 'multi_choice', 'goals', 'rating_scale')),
  label text not null,
  help_text text,
  options jsonb not null default '[]'::jsonb,
  required boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists review_template_questions_template_idx
  on public.review_template_questions (template_id, position);

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  template_id uuid not null references public.review_templates(id),
  employee_id uuid not null references public.employees(id) on delete cascade,
  manager_user_id uuid not null references public.profiles(id),
  period_label text,
  status text not null default 'draft' check (status in ('draft', 'sent', 'finished')),
  sent_at timestamptz,
  employee_response text,
  employee_signed_name text,
  employee_signed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists reviews_employee_idx on public.reviews (employee_id);
create index if not exists reviews_manager_idx on public.reviews (manager_user_id);

create table if not exists public.review_answers (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews(id) on delete cascade,
  question_id uuid not null references public.review_template_questions(id),
  company_entity_id uuid,
  value jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (review_id, question_id)
);

create index if not exists review_answers_review_idx on public.review_answers (review_id);

create table if not exists public.review_private_notes (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews(id) on delete cascade,
  company_entity_id uuid,
  author_user_id uuid not null default auth.uid() references public.profiles(id),
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists review_private_notes_review_idx on public.review_private_notes (review_id);

create table if not exists public.employee_goals (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  employee_id uuid not null references public.employees(id) on delete cascade,
  review_id uuid references public.reviews(id) on delete set null,
  title text not null,
  description text,
  target_date date,
  status text not null default 'open' check (status in ('open', 'achieved', 'dropped', 'carried')),
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists employee_goals_employee_idx on public.employee_goals (employee_id);

create table if not exists public.review_access_tokens (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews(id) on delete cascade,
  company_entity_id uuid,
  token_hash text not null unique,
  expires_at timestamptz not null,
  completed_at timestamptz,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists review_access_tokens_review_idx on public.review_access_tokens (review_id);

-- ---------------------------------------------------------------------------
-- 3. Triggers — auto-link SILO profile by email, touch updated_at, stamp company
-- ---------------------------------------------------------------------------

-- profiles is RLS'd to self-select, so the email match runs SECURITY DEFINER.
create or replace function public.employees_autolink_profile()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.profile_id is null and new.email is not null then
    select p.id into new.profile_id
    from public.profiles p
    where lower(p.email) = lower(new.email)
    limit 1;
  end if;
  return new;
end;
$$;

drop trigger if exists employees_autolink_profile on public.employees;
create trigger employees_autolink_profile
  before insert or update of email on public.employees
  for each row execute function public.employees_autolink_profile();

create or replace function public.tg_reviews_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['employees','review_templates','review_template_questions','reviews','review_answers','review_private_notes','employee_goals']
  loop
    execute format('drop trigger if exists touch_updated_at on public.%I', t);
    execute format('create trigger touch_updated_at before update on public.%I for each row execute function public.tg_reviews_touch_updated_at()', t);
  end loop;
end;
$$;

-- Attach the existing company_entity_id stamp trigger to the new tables.
select public.attach_stamp_company_entity_id_triggers();

-- ---------------------------------------------------------------------------
-- 4. RLS
-- ---------------------------------------------------------------------------

alter table public.employees enable row level security;
alter table public.review_templates enable row level security;
alter table public.review_template_questions enable row level security;
alter table public.reviews enable row level security;
alter table public.review_answers enable row level security;
alter table public.review_private_notes enable row level security;
alter table public.employee_goals enable row level security;
alter table public.review_access_tokens enable row level security;
-- review_access_tokens: RLS on, NO policies — service-role (edge functions) only.

revoke all on public.employees, public.review_templates, public.review_template_questions,
  public.reviews, public.review_answers, public.review_private_notes,
  public.employee_goals, public.review_access_tokens from anon;

-- employees: manager sees own roster; exec/owner sees all; a linked profile sees itself
drop policy if exists employees_active_select on public.employees;
create policy employees_active_select on public.employees for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner() or profile_id = auth.uid())
  );

drop policy if exists employees_active_insert on public.employees;
create policy employees_active_insert on public.employees for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  );

drop policy if exists employees_active_update on public.employees;
create policy employees_active_update on public.employees for update to authenticated
  using (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  )
  with check (
    company_entity_id = public.active_company_id()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  );

drop policy if exists employees_active_delete on public.employees;
create policy employees_active_delete on public.employees for delete to authenticated
  using (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  );

-- templates: managers read, exec/owner write
drop policy if exists review_templates_active_select on public.review_templates;
create policy review_templates_active_select on public.review_templates for select to authenticated
  using (company_entity_id = public.active_company_id() and public.reviews_can_manage());

drop policy if exists review_templates_exec_write on public.review_templates;
create policy review_templates_exec_write on public.review_templates for all to authenticated
  using (company_entity_id = public.active_company_id() and public.is_exec_or_owner())
  with check (company_entity_id = public.active_company_id() and public.is_exec_or_owner());

drop policy if exists review_template_questions_active_select on public.review_template_questions;
create policy review_template_questions_active_select on public.review_template_questions for select to authenticated
  using (company_entity_id = public.active_company_id() and public.reviews_can_manage());

drop policy if exists review_template_questions_exec_write on public.review_template_questions;
create policy review_template_questions_exec_write on public.review_template_questions for all to authenticated
  using (company_entity_id = public.active_company_id() and public.is_exec_or_owner())
  with check (company_entity_id = public.active_company_id() and public.is_exec_or_owner());

-- reviews: manager-scoped; linked employee sees own non-draft reviews
drop policy if exists reviews_active_select on public.reviews;
create policy reviews_active_select on public.reviews for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      manager_user_id = auth.uid()
      or public.is_exec_or_owner()
      or (
        status <> 'draft'
        and exists (
          select 1 from public.employees e
          where e.id = reviews.employee_id and e.profile_id = auth.uid()
        )
      )
    )
  );

drop policy if exists reviews_active_insert on public.reviews;
create policy reviews_active_insert on public.reviews for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  );

drop policy if exists reviews_active_update on public.reviews;
create policy reviews_active_update on public.reviews for update to authenticated
  using (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  )
  with check (
    company_entity_id = public.active_company_id()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  );

drop policy if exists reviews_active_delete on public.reviews;
create policy reviews_active_delete on public.reviews for delete to authenticated
  using (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and status = 'draft'
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  );

-- answers: visibility inherits the parent review's RLS via the subquery
drop policy if exists review_answers_select on public.review_answers;
create policy review_answers_select on public.review_answers for select to authenticated
  using (exists (select 1 from public.reviews r where r.id = review_answers.review_id));

drop policy if exists review_answers_write on public.review_answers;
create policy review_answers_write on public.review_answers for all to authenticated
  using (
    public.reviews_can_manage()
    and exists (
      select 1 from public.reviews r
      where r.id = review_answers.review_id
        and (r.manager_user_id = auth.uid() or public.is_exec_or_owner())
    )
  )
  with check (
    public.reviews_can_manage()
    and exists (
      select 1 from public.reviews r
      where r.id = review_answers.review_id
        and (r.manager_user_id = auth.uid() or public.is_exec_or_owner())
    )
  );

-- private notes: strictly author-only (not exec, not owner)
drop policy if exists review_private_notes_author on public.review_private_notes;
create policy review_private_notes_author on public.review_private_notes for all to authenticated
  using (author_user_id = auth.uid())
  with check (
    author_user_id = auth.uid()
    and public.reviews_can_manage()
    and exists (select 1 from public.reviews r where r.id = review_private_notes.review_id)
  );

-- goals: visibility inherits employees RLS (manager / exec / linked self)
drop policy if exists employee_goals_select on public.employee_goals;
create policy employee_goals_select on public.employee_goals for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and exists (select 1 from public.employees e where e.id = employee_goals.employee_id)
  );

drop policy if exists employee_goals_write on public.employee_goals;
create policy employee_goals_write on public.employee_goals for all to authenticated
  using (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and exists (
      select 1 from public.employees e
      where e.id = employee_goals.employee_id
        and (e.manager_user_id = auth.uid() or public.is_exec_or_owner())
    )
  )
  with check (
    company_entity_id = public.active_company_id()
    and public.reviews_can_manage()
    and exists (
      select 1 from public.employees e
      where e.id = employee_goals.employee_id
        and (e.manager_user_id = auth.uid() or public.is_exec_or_owner())
    )
  );

-- ============================================================
-- 20260713190000_harden_active_company_function_grants.sql
-- Revoke anon execute on active-company / PO-write-gate functions
-- ============================================================

-- Follow-up to 20260625140000_harden_function_grants_and_matview_access.sql,
-- which revoked anon/PUBLIC execute on admin-only functions but missed these
-- six. Security advisor flags them as anon-executable SECURITY DEFINER
-- functions. Each is actually safe by construction (gated on auth.uid(),
-- which is null for an unauthenticated caller, so they no-op/return
-- false/null rather than leak or mutate anything) — this is defense in
-- depth, not a fix for an active exploit.

REVOKE EXECUTE ON FUNCTION public.active_company_id() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.active_company_shopify_enabled() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.active_company_shopify_sync_mode() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.po_builder_can_write() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.po_costing_can_write() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_active_company(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.active_company_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.active_company_shopify_enabled() TO authenticated;
GRANT EXECUTE ON FUNCTION public.active_company_shopify_sync_mode() TO authenticated;
GRANT EXECUTE ON FUNCTION public.po_builder_can_write() TO authenticated;
GRANT EXECUTE ON FUNCTION public.po_costing_can_write() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_active_company(uuid) TO authenticated;

-- ============================================================
-- 20260714170000_reviews_employee_template_read.sql
-- Employees read templates/questions of their own non-draft reviews
-- ============================================================

-- Phase 5 (my-review page): a SILO-authenticated employee can already see
-- their own non-draft reviews and answers via RLS, but the template TITLE
-- and QUESTION LABELS were manager-read-only (reviews_can_manage()), so the
-- in-app view couldn't render. Grant employees read access to templates and
-- questions — but only for templates used by one of their own non-draft
-- reviews, so template contents never leak ahead of a sent review.

drop policy if exists review_templates_employee_select on public.review_templates;
create policy review_templates_employee_select on public.review_templates for select to authenticated
  using (
    exists (
      select 1
      from public.reviews r
      join public.employees e on e.id = r.employee_id
      where r.template_id = review_templates.id
        and e.profile_id = auth.uid()
        and r.status <> 'draft'
    )
  );

drop policy if exists review_template_questions_employee_select on public.review_template_questions;
create policy review_template_questions_employee_select on public.review_template_questions for select to authenticated
  using (
    exists (
      select 1
      from public.reviews r
      join public.employees e on e.id = r.employee_id
      where r.template_id = review_template_questions.template_id
        and e.profile_id = auth.uid()
        and r.status <> 'draft'
    )
  );

-- ============================================================
-- 20260714180000_admin_update_profile_entity_membership.sql
-- Backend role toggles ensure an entity membership + backfill
-- ============================================================

-- Direct-signup users granted a role via /v2/backend.html never got an
-- entity_memberships row, so active_company_id stayed NULL and every
-- company-scoped RLS policy locked them out (e.g. couldn't submit a
-- payment request). Mirror of the 20260713180000 approve_access_request
-- fix for the admin_update_profile path, plus a backfill.

CREATE OR REPLACE FUNCTION public.admin_update_profile(p_user_id uuid, p_name text DEFAULT NULL::text, p_department text DEFAULT NULL::text, p_role text DEFAULT NULL::text, p_is_active boolean DEFAULT NULL::boolean, p_notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_role app_role;
  v_final_role app_role;
  v_final_active boolean;
  v_company_id uuid;
  v_membership_role text;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  v_role := case
    when p_role is null or trim(p_role) = '' then null
    when lower(p_role) = 'owner' then 'owner'::app_role
    when lower(p_role) = 'admin' then 'admin'::app_role
    else 'user'::app_role
  end;

  update public.profiles
     set name = coalesce(p_name, name),
         department = coalesce(p_department, department),
         role = coalesce(v_role, role),
         is_active = coalesce(p_is_active, is_active),
         updated_at = now()
   where id = p_user_id
   returning role, is_active into v_final_role, v_final_active;

  if not found then
    raise exception 'profile not found';
  end if;

  if v_final_active then
    v_company_id := coalesce(public.active_company_id(), '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid);

    v_membership_role := case v_final_role
                            when 'owner' then 'owner_admin'
                            when 'admin' then 'admin'
                            else 'member'
                          end;

    insert into public.entity_memberships (entity_id, user_id, role)
    values (v_company_id, p_user_id, v_membership_role)
    on conflict (entity_id, user_id) do update
      set role = excluded.role;

    update public.profiles
       set active_company_id = v_company_id
     where id = p_user_id
       and active_company_id is null;
  end if;
end;
$function$;

ALTER FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text) SET search_path = public;

insert into public.entity_memberships (entity_id, user_id, role)
select
  '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid,
  p.id,
  case p.role::text
    when 'owner' then 'owner_admin'
    when 'admin' then 'admin'
    else 'member'
  end
from public.profiles p
where p.is_active
  and not exists (select 1 from public.entity_memberships em where em.user_id = p.id)
on conflict (entity_id, user_id) do nothing;

update public.profiles p
   set active_company_id = em.entity_id
  from public.entity_memberships em
 where em.user_id = p.id
   and p.active_company_id is null
   and (select count(*) from public.entity_memberships em2 where em2.user_id = p.id) = 1;

-- ============================================================
-- 20260714190000_new_org_signup_flow.sql
-- Create-account = new organization; company-scope admin RPCs
-- ============================================================


CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_name text;
  v_key text;
  v_entity_id uuid;
begin
  v_org_name := nullif(trim(coalesce(new.raw_user_meta_data->>'org_name', '')), '');

  if v_org_name is null then
    -- Invited/legacy path: bare profile, authorized later by an org admin.
    insert into public.profiles (id, email, name)
    values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', null))
    on conflict (id) do update
      set email = excluded.email;
    return new;
  end if;

  -- Founding path: create the organization and make this user its owner.
  v_key := trim(both '-' from regexp_replace(lower(v_org_name), '[^a-z0-9]+', '-', 'g'));
  if v_key = '' then
    v_key := 'org';
  end if;
  if exists (select 1 from public.entities e where e.entity_type = 'company' and e.entity_key = v_key) then
    v_key := v_key || '-' || substr(replace(new.id::text, '-', ''), 1, 6);
  end if;

  insert into public.entities (module, entity_type, entity_key, source, title, meta, created_by)
  values ('finance_hub', 'company', v_key, 'self_signup', v_org_name, jsonb_build_object('self_signup', true), new.id)
  returning id into v_entity_id;

  insert into public.profiles (id, email, name, role, department, is_active, active_company_id)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', null), 'owner'::app_role, 'exec', true, v_entity_id)
  on conflict (id) do update
    set email = excluded.email,
        role = excluded.role,
        department = excluded.department,
        is_active = true,
        active_company_id = excluded.active_company_id;

  insert into public.entity_memberships (entity_id, user_id, role)
  values (v_entity_id, new.id, 'owner_admin')
  on conflict (entity_id, user_id) do update
    set role = excluded.role;

  return new;
end;
$function$;

ALTER FUNCTION public.handle_new_user() SET search_path = public;

-- ── 2. Company-scope the backend admin RPCs ──────────────────
-- Scope rule: an admin can see/manage users who are members of the
-- admin's own active company, plus "unclaimed" profiles that have no
-- membership anywhere (pre-flow signups awaiting adoption). Managing an
-- unclaimed profile pulls it into the caller's company (membership upsert
-- in admin_update_profile).

CREATE OR REPLACE FUNCTION public.admin_list_profiles()
 RETURNS SETOF profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  return query
  select p.*
  from public.profiles p
  where exists (select 1 from public.entity_memberships em
                where em.user_id = p.id and em.entity_id = public.active_company_id())
     or not exists (select 1 from public.entity_memberships em where em.user_id = p.id)
  order by coalesce(p.updated_at, p.created_at) desc nulls last, p.email asc;
end;
$function$;

ALTER FUNCTION public.admin_list_profiles() SET search_path = public;

CREATE OR REPLACE FUNCTION public.admin_counts()
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_profiles_count int;
  v_profiles_updated_at timestamptz;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  select count(*)::int, max(p.updated_at)
    into v_profiles_count, v_profiles_updated_at
  from public.profiles p
  where exists (select 1 from public.entity_memberships em
                where em.user_id = p.id and em.entity_id = public.active_company_id())
     or not exists (select 1 from public.entity_memberships em where em.user_id = p.id);

  return json_build_object(
    'profiles_count', v_profiles_count,
    'profiles_updated_at', v_profiles_updated_at
  );
end;
$function$;

ALTER FUNCTION public.admin_counts() SET search_path = public;

CREATE OR REPLACE FUNCTION public.admin_update_profile(p_user_id uuid, p_name text DEFAULT NULL::text, p_department text DEFAULT NULL::text, p_role text DEFAULT NULL::text, p_is_active boolean DEFAULT NULL::boolean, p_notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_role app_role;
  v_final_role app_role;
  v_final_active boolean;
  v_company_id uuid;
  v_membership_role text;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  -- Cross-tenant guard: the target must belong to the caller's active
  -- company, or be unclaimed (no membership anywhere).
  if exists (select 1 from public.entity_memberships em where em.user_id = p_user_id)
     and not exists (select 1 from public.entity_memberships em
                     where em.user_id = p_user_id and em.entity_id = public.active_company_id()) then
    raise exception 'not authorized';
  end if;

  v_role := case
    when p_role is null or trim(p_role) = '' then null
    when lower(p_role) = 'owner' then 'owner'::app_role
    when lower(p_role) = 'admin' then 'admin'::app_role
    else 'user'::app_role
  end;

  update public.profiles
     set name = coalesce(p_name, name),
         department = coalesce(p_department, department),
         role = coalesce(v_role, role),
         is_active = coalesce(p_is_active, is_active),
         updated_at = now()
   where id = p_user_id
   returning role, is_active into v_final_role, v_final_active;

  if not found then
    raise exception 'profile not found';
  end if;

  -- Active users must have a company membership or RLS locks them out of
  -- everything (see 20260714180000).
  if v_final_active then
    v_company_id := coalesce(public.active_company_id(), '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid);

    v_membership_role := case v_final_role
                            when 'owner' then 'owner_admin'
                            when 'admin' then 'admin'
                            else 'member'
                          end;

    insert into public.entity_memberships (entity_id, user_id, role)
    values (v_company_id, p_user_id, v_membership_role)
    on conflict (entity_id, user_id) do update
      set role = excluded.role;

    update public.profiles
       set active_company_id = v_company_id
     where id = p_user_id
       and active_company_id is null;
  end if;
end;
$function$;

ALTER FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text) SET search_path = public;

CREATE OR REPLACE FUNCTION public.admin_list_access_requests(p_status text)
 RETURNS SETOF access_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  return query
  select ar.*
  from public.access_requests ar
  left join public.profiles p
    on (
      (ar.user_id is not null and p.id = ar.user_id)
      or (ar.user_id is null and lower(p.email) = lower(ar.email))
    )
  where lower(coalesce(ar.status,'')) = lower(coalesce(p_status,'pending'))
    and p.id is null -- only requests without a profile
    and (ar.company_entity_id is null or ar.company_entity_id = public.active_company_id());
end;
$function$;

ALTER FUNCTION public.admin_list_access_requests(text) SET search_path = public;

CREATE OR REPLACE FUNCTION public.approve_access_request(p_request_id uuid, p_department text DEFAULT NULL::text, p_role text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req public.access_requests%rowtype;
  v_dept text;
  v_role app_role;
  v_membership_role text;
  v_company_id uuid;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  select * into v_req
  from public.access_requests
  where id = p_request_id;

  if not found then
    raise exception 'request not found';
  end if;

  -- Cross-tenant guard: an admin can only approve requests aimed at their
  -- own active company (legacy rows with no company count as the caller's).
  if v_req.company_entity_id is not null
     and v_req.company_entity_id <> public.active_company_id() then
    raise exception 'not authorized';
  end if;

  if v_req.user_id is null then
    raise exception 'request missing user_id (user must authenticate once so we can capture auth.uid())';
  end if;

  v_dept := coalesce(nullif(trim(p_department), ''), v_req.department, 'ops');

  v_role := case lower(coalesce(nullif(trim(p_role), ''), v_req.requested_role, 'user'))
              when 'owner' then 'owner'::app_role
              when 'admin' then 'admin'::app_role
              else 'user'::app_role
            end;

  insert into public.profiles (id, email, name, role, department, is_active, created_at, updated_at)
  values (v_req.user_id, v_req.email, v_req.full_name, v_role, v_dept, true, now(), now())
  on conflict (id) do update
    set email = excluded.email,
        name = coalesce(excluded.name, public.profiles.name),
        role = excluded.role,
        department = excluded.department,
        is_active = true,
        updated_at = now();

  v_company_id := coalesce(v_req.company_entity_id, public.active_company_id(), '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid);

  v_membership_role := case v_role
                          when 'owner' then 'owner_admin'
                          when 'admin' then 'admin'
                          else 'member'
                        end;

  insert into public.entity_memberships (entity_id, user_id, role)
  values (v_company_id, v_req.user_id, v_membership_role)
  on conflict (entity_id, user_id) do update
    set role = excluded.role;

  update public.access_requests
     set status = 'approved'
   where id = p_request_id;

  return json_build_object(
    'ok', true,
    'user_id', v_req.user_id,
    'role', v_role::text,
    'department', v_dept,
    'company_entity_id', v_company_id
  );
end;
$function$;

ALTER FUNCTION public.approve_access_request(uuid, text, text) SET search_path = public;

CREATE OR REPLACE FUNCTION public.deny_access_request(p_request_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  select company_entity_id into v_company
  from public.access_requests
  where id = p_request_id;

  if not found then
    raise exception 'request not found';
  end if;

  if v_company is not null and v_company <> public.active_company_id() then
    raise exception 'not authorized';
  end if;

  update public.access_requests
     set status = 'denied'
   where id = p_request_id;

  return json_build_object('ok', true);
end;
$function$;

ALTER FUNCTION public.deny_access_request(uuid) SET search_path = public;

-- ============================================================
-- 20260714200000_org_invites.sql
-- Org invites: token links to join an existing organization
-- ============================================================

create table if not exists public.org_invites (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.entities(id) on delete cascade,
  email text not null,
  role text not null default 'user',
  department text not null default 'ops',
  token_hash text not null unique,
  status text not null default 'pending' check (status in ('pending','accepted','revoked','expired')),
  invited_by uuid references public.profiles(id),
  accepted_by uuid,
  expires_at timestamptz not null default now() + interval '14 days',
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);

create index if not exists org_invites_entity_status_idx on public.org_invites (entity_id, status);

alter table public.org_invites enable row level security;
-- deliberately no policies: RPC-only access

-- ── create_org_invite ─────────────────────────────────────────
-- Admin-only, scoped to the caller's active company. Revokes any prior
-- pending invite for the same email+company so exactly one link is live.

CREATE OR REPLACE FUNCTION public.create_org_invite(p_email text, p_role text DEFAULT 'user', p_department text DEFAULT 'ops')
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
  v_email text;
  v_role text;
  v_token text;
  v_invite public.org_invites%rowtype;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  v_company := public.active_company_id();
  if v_company is null then
    raise exception 'no active company';
  end if;

  v_email := lower(trim(coalesce(p_email, '')));
  if v_email = '' or position('@' in v_email) = 0 then
    raise exception 'valid email required';
  end if;

  v_role := case lower(coalesce(nullif(trim(p_role), ''), 'user'))
              when 'owner' then 'owner'
              when 'admin' then 'admin'
              else 'user'
            end;

  if exists (
    select 1
    from public.entity_memberships em
    join public.profiles pr on pr.id = em.user_id
    where em.entity_id = v_company and lower(pr.email) = v_email
  ) then
    raise exception 'already a member of this organization';
  end if;

  update public.org_invites
     set status = 'revoked'
   where entity_id = v_company and lower(email) = v_email and status = 'pending';

  v_token := encode(extensions.gen_random_bytes(24), 'hex');

  insert into public.org_invites (entity_id, email, role, department, token_hash, invited_by)
  values (v_company, v_email, v_role, coalesce(nullif(trim(p_department), ''), 'ops'),
          encode(extensions.digest(v_token, 'sha256'), 'hex'), auth.uid())
  returning * into v_invite;

  return json_build_object(
    'ok', true,
    'invite_id', v_invite.id,
    'email', v_invite.email,
    'role', v_invite.role,
    'department', v_invite.department,
    'expires_at', v_invite.expires_at,
    'token', v_token
  );
end;
$function$;

-- ── accept_org_invite ─────────────────────────────────────────
-- Called by the invitee themselves after auth. Not admin-gated: the token
-- is the authorization. Bound to the invited email so a leaked link can't
-- be redeemed by a different account.

CREATE OR REPLACE FUNCTION public.accept_org_invite(p_token text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_invite public.org_invites%rowtype;
  v_profile_email text;
  v_role app_role;
  v_membership_role text;
  v_org_title text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  select * into v_invite
  from public.org_invites
  where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and status = 'pending';

  if not found then
    raise exception 'invite not found or no longer valid';
  end if;

  if v_invite.expires_at < now() then
    update public.org_invites set status = 'expired' where id = v_invite.id;
    raise exception 'invite has expired — ask your admin for a new one';
  end if;

  select lower(email) into v_profile_email from public.profiles where id = auth.uid();
  if v_profile_email is null then
    raise exception 'profile not found';
  end if;
  if v_profile_email <> lower(v_invite.email) then
    raise exception 'this invite was issued for a different email address';
  end if;

  v_role := case v_invite.role
              when 'owner' then 'owner'::app_role
              when 'admin' then 'admin'::app_role
              else 'user'::app_role
            end;

  v_membership_role := case v_invite.role
                          when 'owner' then 'owner_admin'
                          when 'admin' then 'admin'
                          else 'member'
                        end;

  update public.profiles
     set role = v_role,
         department = v_invite.department,
         is_active = true,
         active_company_id = coalesce(active_company_id, v_invite.entity_id),
         updated_at = now()
   where id = auth.uid();

  insert into public.entity_memberships (entity_id, user_id, role)
  values (v_invite.entity_id, auth.uid(), v_membership_role)
  on conflict (entity_id, user_id) do update
    set role = excluded.role;

  update public.org_invites
     set status = 'accepted',
         accepted_by = auth.uid(),
         accepted_at = now()
   where id = v_invite.id;

  select title into v_org_title from public.entities where id = v_invite.entity_id;

  return json_build_object(
    'ok', true,
    'entity_id', v_invite.entity_id,
    'org_title', v_org_title,
    'role', v_role::text,
    'department', v_invite.department
  );
end;
$function$;

-- ── list_org_invites / revoke_org_invite ─────────────────────

CREATE OR REPLACE FUNCTION public.list_org_invites()
 RETURNS TABLE(id uuid, email text, role text, department text, status text, expires_at timestamptz, created_at timestamptz)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  return query
  select i.id, i.email, i.role, i.department, i.status, i.expires_at, i.created_at
  from public.org_invites i
  where i.entity_id = public.active_company_id()
    and i.status = 'pending'
  order by i.created_at desc;
end;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_org_invite(p_invite_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  update public.org_invites
     set status = 'revoked'
   where id = p_invite_id
     and entity_id = public.active_company_id()
     and status = 'pending';

  if not found then
    raise exception 'invite not found';
  end if;

  return json_build_object('ok', true);
end;
$function$;

-- ── grants ────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.create_org_invite(text, text, text) FROM public, anon;
REVOKE ALL ON FUNCTION public.accept_org_invite(text) FROM public, anon;
REVOKE ALL ON FUNCTION public.list_org_invites() FROM public, anon;
REVOKE ALL ON FUNCTION public.revoke_org_invite(uuid) FROM public, anon;

GRANT EXECUTE ON FUNCTION public.create_org_invite(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_org_invite(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_org_invites() TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_org_invite(uuid) TO authenticated;

ALTER FUNCTION public.create_org_invite(text, text, text) SET search_path = public;
ALTER FUNCTION public.accept_org_invite(text) SET search_path = public;
ALTER FUNCTION public.list_org_invites() SET search_path = public;
ALTER FUNCTION public.revoke_org_invite(uuid) SET search_path = public;

-- ============================================================
-- 20260714210000_per_company_roles.sql
-- Permission gates use per-company membership roles
-- ============================================================

-- ── 1. Gate functions: membership role first, profile fallback ─

-- Caller's membership role in their active company (null = no membership).
CREATE OR REPLACE FUNCTION public.active_membership_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select em.role
  from public.entity_memberships em
  join public.profiles p on p.id = em.user_id
  where em.user_id = auth.uid()
    and em.entity_id = p.active_company_id;
$function$;

CREATE OR REPLACE FUNCTION public.is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin') or lower(p.role::text) = 'executive'
            else lower(p.role::text) in ('owner','admin','executive')
          end
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_admin_user()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and p.is_active = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin')
            else p.role::text in ('owner','admin')
          end
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_owner_or_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and p.is_active = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin')
            else p.role::text in ('owner','admin')
          end
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_exec_or_owner()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and case when em.role is not null
            then em.role = 'owner_admin' or lower(p.role::text) = 'executive'
            else lower(p.role::text) in ('owner','executive')
          end
  );
$function$;

CREATE OR REPLACE FUNCTION public.reviews_can_manage()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin') or lower(p.role::text) = 'executive'
            else lower(p.role::text) in ('owner','executive','admin')
          end
  );
$function$;

CREATE OR REPLACE FUNCTION public.po_builder_can_write()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin') or lower(p.role::text) = 'executive'
            else lower(p.role::text) in (
              'owner','admin','finance','exec','executive',
              'buyer','purchasing','operations'
            )
          end
  );
$function$;

CREATE OR REPLACE FUNCTION public.po_costing_can_write()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin') or lower(p.role::text) = 'executive'
            else lower(coalesce(p.role::text, 'user')) in (
              'owner','admin','finance','exec','executive','buyer','purchasing','operations'
            )
          end
  );
$function$;

CREATE OR REPLACE FUNCTION public.current_user_can_manage_payment_requests()
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and p.is_active = true
      and (
        case when em.role is not null
             then em.role in ('owner_admin','admin')
             else p.role::text = 'admin'
        end
        or p.department in ('finance','admin','exec')
      )
  );
$function$;

-- ── 2. Policies with inline profile-role checks ───────────────

DROP POLICY IF EXISTS "payment_requests_active_select" ON public.payment_requests;
CREATE POLICY "payment_requests_active_select" ON public.payment_requests
  FOR SELECT USING (
    company_entity_id = active_company_id() AND (
      created_by = auth.uid() OR
      current_user_can_manage_payment_requests() OR
      is_admin_user()
    )
  );

-- Was un-scoped (predates company isolation): any admin/finance user of ANY
-- company passed its USING clause. Now company-scoped + membership-aware.
DROP POLICY IF EXISTS "payment_requests_internal_update" ON public.payment_requests;
CREATE POLICY "payment_requests_internal_update" ON public.payment_requests
  FOR UPDATE
  USING      (company_entity_id = active_company_id() AND current_user_can_manage_payment_requests())
  WITH CHECK (company_entity_id = active_company_id() AND current_user_can_manage_payment_requests());

DROP POLICY IF EXISTS "payroll_import_batches_active_all" ON public.payroll_import_batches;
CREATE POLICY "payroll_import_batches_active_all" ON public.payroll_import_batches
  FOR ALL
  USING      (company_entity_id = active_company_id() AND (is_admin_user() OR EXISTS (
                SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.department = 'finance')))
  WITH CHECK (company_entity_id = active_company_id() AND (is_admin_user() OR EXISTS (
                SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.department = 'finance')));

DROP POLICY IF EXISTS "payroll_register_lines_active_all" ON public.payroll_register_lines;
CREATE POLICY "payroll_register_lines_active_all" ON public.payroll_register_lines
  FOR ALL
  USING      (company_entity_id = active_company_id() AND (is_admin_user() OR EXISTS (
                SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.department = 'finance')))
  WITH CHECK (company_entity_id = active_company_id() AND (is_admin_user() OR EXISTS (
                SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.department = 'finance')));

DROP POLICY IF EXISTS "payroll_time_lines_active_all" ON public.payroll_time_lines;
CREATE POLICY "payroll_time_lines_active_all" ON public.payroll_time_lines
  FOR ALL
  USING      (company_entity_id = active_company_id() AND (is_admin_user() OR EXISTS (
                SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.department = 'finance')))
  WITH CHECK (company_entity_id = active_company_id() AND (is_admin_user() OR EXISTS (
                SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.department = 'finance')));

-- ── 3. Stop invite/role grants from bleeding across orgs ──────

CREATE OR REPLACE FUNCTION public.accept_org_invite(p_token text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_invite public.org_invites%rowtype;
  v_profile_email text;
  v_role app_role;
  v_membership_role text;
  v_org_title text;
  v_has_other_org boolean;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  select * into v_invite
  from public.org_invites
  where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and status = 'pending';

  if not found then
    raise exception 'invite not found or no longer valid';
  end if;

  if v_invite.expires_at < now() then
    update public.org_invites set status = 'expired' where id = v_invite.id;
    raise exception 'invite has expired — ask your admin for a new one';
  end if;

  select lower(email) into v_profile_email from public.profiles where id = auth.uid();
  if v_profile_email is null then
    raise exception 'profile not found';
  end if;
  if v_profile_email <> lower(v_invite.email) then
    raise exception 'this invite was issued for a different email address';
  end if;

  v_role := case v_invite.role
              when 'owner' then 'owner'::app_role
              when 'admin' then 'admin'::app_role
              else 'user'::app_role
            end;

  v_membership_role := case v_invite.role
                          when 'owner' then 'owner_admin'
                          when 'admin' then 'admin'
                          else 'member'
                        end;

  select exists (
    select 1 from public.entity_memberships em
    where em.user_id = auth.uid() and em.entity_id <> v_invite.entity_id
  ) into v_has_other_org;

  if v_has_other_org then
    -- Already belongs elsewhere: the membership row carries this org's role;
    -- leave the global profile role/department alone.
    update public.profiles
       set is_active = true,
           active_company_id = coalesce(active_company_id, v_invite.entity_id),
           updated_at = now()
     where id = auth.uid();
  else
    update public.profiles
       set role = v_role,
           department = v_invite.department,
           is_active = true,
           active_company_id = coalesce(active_company_id, v_invite.entity_id),
           updated_at = now()
     where id = auth.uid();
  end if;

  insert into public.entity_memberships (entity_id, user_id, role)
  values (v_invite.entity_id, auth.uid(), v_membership_role)
  on conflict (entity_id, user_id) do update
    set role = excluded.role;

  update public.org_invites
     set status = 'accepted',
         accepted_by = auth.uid(),
         accepted_at = now()
   where id = v_invite.id;

  select title into v_org_title from public.entities where id = v_invite.entity_id;

  return json_build_object(
    'ok', true,
    'entity_id', v_invite.entity_id,
    'org_title', v_org_title,
    'role', v_role::text,
    'department', v_invite.department
  );
end;
$function$;

ALTER FUNCTION public.accept_org_invite(text) SET search_path = public;

CREATE OR REPLACE FUNCTION public.admin_update_profile(p_user_id uuid, p_name text DEFAULT NULL::text, p_department text DEFAULT NULL::text, p_role text DEFAULT NULL::text, p_is_active boolean DEFAULT NULL::boolean, p_notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_role app_role;
  v_final_role app_role;
  v_final_active boolean;
  v_company_id uuid;
  v_membership_role text;
  v_has_other_org boolean;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  -- Cross-tenant guard: the target must belong to the caller's active
  -- company, or be unclaimed (no membership anywhere).
  if exists (select 1 from public.entity_memberships em where em.user_id = p_user_id)
     and not exists (select 1 from public.entity_memberships em
                     where em.user_id = p_user_id and em.entity_id = public.active_company_id()) then
    raise exception 'not authorized';
  end if;

  v_role := case
    when p_role is null or trim(p_role) = '' then null
    when lower(p_role) = 'owner' then 'owner'::app_role
    when lower(p_role) = 'admin' then 'admin'::app_role
    else 'user'::app_role
  end;

  v_company_id := coalesce(public.active_company_id(), '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid);

  select exists (
    select 1 from public.entity_memberships em
    where em.user_id = p_user_id and em.entity_id <> v_company_id
  ) into v_has_other_org;

  if v_has_other_org then
    -- Multi-org target: the role change applies to THIS org's membership
    -- only; don't rewrite their global profile role/department.
    update public.profiles
       set name = coalesce(p_name, name),
           is_active = coalesce(p_is_active, is_active),
           updated_at = now()
     where id = p_user_id
     returning role, is_active into v_final_role, v_final_active;
  else
    update public.profiles
       set name = coalesce(p_name, name),
           department = coalesce(p_department, department),
           role = coalesce(v_role, role),
           is_active = coalesce(p_is_active, is_active),
           updated_at = now()
     where id = p_user_id
     returning role, is_active into v_final_role, v_final_active;
  end if;

  if not found then
    raise exception 'profile not found';
  end if;

  if v_final_active then
    if v_role is not null then
      -- Explicit role change: apply it to this org's membership.
      v_membership_role := case v_role
                              when 'owner' then 'owner_admin'
                              when 'admin' then 'admin'
                              else 'member'
                            end;
      insert into public.entity_memberships (entity_id, user_id, role)
      values (v_company_id, p_user_id, v_membership_role)
      on conflict (entity_id, user_id) do update
        set role = excluded.role;
    else
      -- No role change: only ensure a membership exists (seeded from the
      -- profile role); never rewrite an existing membership's role.
      v_membership_role := case v_final_role
                              when 'owner' then 'owner_admin'
                              when 'admin' then 'admin'
                              else 'member'
                            end;
      insert into public.entity_memberships (entity_id, user_id, role)
      values (v_company_id, p_user_id, v_membership_role)
      on conflict (entity_id, user_id) do nothing;
    end if;

    update public.profiles
       set active_company_id = v_company_id
     where id = p_user_id
       and active_company_id is null;
  end if;
end;
$function$;

ALTER FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text) SET search_path = public;

-- ── 4. Legacy data alignment ──────────────────────────────────
-- Pre-multi-tenant founding owners were seeded with plain 'admin'
-- memberships while their profile role said 'owner'. Under membership-first
-- gates they'd lose owner-level access (is_exec_or_owner), so lift those
-- memberships to owner_admin.

update public.entity_memberships em
   set role = 'owner_admin'
  from public.profiles p
 where p.id = em.user_id
   and p.role::text = 'owner'
   and em.role = 'admin';

-- ── 5. Grants ─────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.active_membership_role() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.active_membership_role() TO authenticated;

-- ============================================================
-- 20260714220000_stamp_created_by.sql
-- Insert-side created_by / changed_by stamping triggers
-- ============================================================

CREATE OR REPLACE FUNCTION public.stamp_created_by()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.created_by IS NULL THEN
    NEW.created_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stamp_changed_by()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.changed_by IS NULL THEN
    NEW.changed_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$function$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ar_contact_log',
    'employee_goals',
    'entities',
    'entity_comments',
    'intern_workbench_items',
    'launch_calendar',
    'launch_channel_items',
    'launch_product_readiness',
    'launch_system_links',
    'launch_tasks',
    'locations',
    'marketing_campaign_bank',
    'payment_request_activity',
    'payment_request_files',
    'payment_requests',
    'po_headers',
    'product_samples',
    'revenue_projections',
    'review_templates',
    'saved_views',
    'shopify_connections',
    'sync_jobs'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS stamp_created_by ON public.%I', t);
    EXECUTE format('CREATE TRIGGER stamp_created_by BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.stamp_created_by()', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY[
    'po_status_history',
    'revenue_projection_history'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS stamp_changed_by ON public.%I', t);
    EXECUTE format('CREATE TRIGGER stamp_changed_by BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.stamp_changed_by()', t);
  END LOOP;
END $$;

-- 20260715120000_fix_refresh_inventory_current_mv_timeout.sql
-- refresh_inventory_current_mv() originally shipped with
-- `set statement_timeout = '120s'` (20260625200000), but a later duplicate
-- migration (20260630200000_add_refresh_inventory_current_mv_rpc.sql)
-- re-created the function without the timeout, search_path pin, or the
-- REVOKEs, silently regressing it back to the caller's default timeout.
-- Same bug class as refresh_sales_verification_store_comp_summary() and
-- refresh_sales_velocity_mv() (fixed earlier): the nightly Shopify sync
-- calls this as service_role after every run and log-and-continues on
-- failure, so a timeout here fails silently instead of crashing the job.

create or replace function public.refresh_inventory_current_mv()
returns void
language plpgsql
security definer
set search_path = public
set statement_timeout = '120s'
as $$
begin
  refresh materialized view concurrently public.inventory_on_hand_current_mv;
end;
$$;

revoke execute on function public.refresh_inventory_current_mv() from public;
revoke execute on function public.refresh_inventory_current_mv() from authenticated;

-- 20260715130000_slack_task_notify_launch_only.sql
-- notify_slack_task_created() fired for every launch_tasks insert, with no
-- guard — so a private, ad hoc Task Manager assignment between two people
-- (launch_id null, not tied to any marketing launch) posted to the
-- company-wide Slack channel exactly like a real launch project task.
-- Task Manager is for individuals/small teams tracking their own to-dos;
-- it isn't slack-noise-worthy. Only post when the task is actually tied to
-- a launch (launch_id set) and isn't marked private.

create or replace function public.notify_slack_task_created()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.launch_id is null or coalesce(new.is_private, false) then
    return new;
  end if;
  perform net.http_post(
    url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/notify-slack',
    body := jsonb_build_object('type', 'TASK_CREATED', 'record', row_to_json(new))
  );
  return new;
end;
$function$;

-- 20260716000000_supermetrics_kpis.sql
-- Supermetrics integration phase 1: nightly marketing KPI ingestion
-- (Google Ads / Meta Ads / TikTok Ads / GA4) into marketing_kpis_daily,
-- next to sales_by_day for later spend-vs-revenue blending. Config/state
-- lives in supermetrics_connections (API key stays in the GitHub secret
-- SUPERMETRICS_API_KEY, never in the DB).

create table if not exists public.supermetrics_connections (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  display_name text,
  is_active boolean not null default true,
  sync_enabled boolean not null default false,
  days_back integer not null default 30,
  sources jsonb not null default '[]'::jsonb,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

create table if not exists public.marketing_kpis_daily (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid references public.supermetrics_connections(id) on delete set null,
  platform text not null check (platform in ('google_ads', 'meta_ads', 'tiktok_ads', 'ga4')),
  ds_id text not null,
  account_id text,
  account_name text,
  day_date date not null,
  campaign_id text,
  campaign_name text,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  spend numeric(14,2) not null default 0,
  conversions numeric(14,2) not null default 0,
  conversion_value numeric(14,2) not null default 0,
  sessions bigint,
  extra jsonb not null default '{}'::jsonb,
  row_hash text not null unique,
  source text not null default 'supermetrics',
  synced_at timestamptz not null default now(),
  sync_batch_id text
);

create index if not exists idx_marketing_kpis_daily_co_day
  on public.marketing_kpis_daily (company_entity_id, day_date);
create index if not exists idx_marketing_kpis_daily_co_platform_day
  on public.marketing_kpis_daily (company_entity_id, platform, day_date);

-- RLS: reads scoped to the caller's active company (same as sales_by_day);
-- no client-side write policies — only the service-role sync writes.
alter table public.supermetrics_connections enable row level security;
alter table public.marketing_kpis_daily enable row level security;

drop policy if exists supermetrics_connections_active_select on public.supermetrics_connections;
create policy supermetrics_connections_active_select
  on public.supermetrics_connections for select
  to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists marketing_kpis_daily_active_select on public.marketing_kpis_daily;
create policy marketing_kpis_daily_active_select
  on public.marketing_kpis_daily for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- Attribution stamp, same as shopify_connections.
drop trigger if exists stamp_created_by on public.supermetrics_connections;
create trigger stamp_created_by
  before insert on public.supermetrics_connections
  for each row execute function public.stamp_created_by();

-- Let the sync log its runs in the shared sync_jobs table.
alter table public.sync_jobs drop constraint if exists sync_jobs_job_type_check;
alter table public.sync_jobs add constraint sync_jobs_job_type_check
  -- Full final list (see 20260807000000 block at end of file).
  check (job_type in (
    'test_connection', 'history_import', 'incremental_sales',
    'inventory_snapshot', 'catalog_sync', 'payouts_sync', 'draft_orders_sync',
    'google_ads_kpis', 'meta_ads_kpis', 'tiktok_ads_kpis', 'ga4_kpis'
  ));

-- 20260717190000_inventory_current_mv_company_index.sql
-- inventory_on_hand_current_mv had no index on company_entity_id (only the
-- unique id index) — every request through inventory_on_hand_current_v /
-- inventory_workboard_v (Planning Scenarios' demand-math load, and the
-- Inventory workboard itself) forces a full sequential scan of the whole
-- MV (69k+ rows and growing) before the company filter. Combined with the
-- authenticated role's 8s statement_timeout, this started failing
-- ("canceling statement due to statement timeout") as row counts grew.
-- sales_velocity_by_sku_location_mv got its company index when it was
-- scoped in 20260708050000_sales_velocity_mv_company_scope.sql; this MV's
-- company column existed already but was never indexed.

create index if not exists inventory_on_hand_current_mv_company_idx
  on public.inventory_on_hand_current_mv (company_entity_id);

-- ============================================================
-- 20260723150000_shopify_draft_orders.sql
-- Shopify draft orders sync (pipeline visibility — see migration file for
-- why draft orders are invisible to sales_by_day today)
-- ============================================================
create table if not exists public.shopify_draft_orders (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid references public.shopify_connections(id),
  shop_domain text not null,
  draft_order_id text not null,
  name text,
  status text not null,
  customer_id text,
  customer_email text,
  customer_name text,
  total_price numeric not null default 0,
  subtotal_price numeric not null default 0,
  total_tax numeric not null default 0,
  currency text,
  tags text,
  note text,
  order_id text,
  shopify_created_at timestamptz,
  shopify_updated_at timestamptz,
  invoice_sent_at timestamptz,
  completed_at timestamptz,
  synced_at timestamptz,
  sync_batch_id text,
  created_at timestamptz not null default now(),
  unique (shop_domain, draft_order_id)
);

create index if not exists shopify_draft_orders_co_status_idx
  on public.shopify_draft_orders (company_entity_id, status);
create index if not exists shopify_draft_orders_co_created_idx
  on public.shopify_draft_orders (company_entity_id, shopify_created_at);

alter table public.shopify_draft_orders enable row level security;

drop policy if exists shopify_draft_orders_active_select on public.shopify_draft_orders;
create policy shopify_draft_orders_active_select
  on public.shopify_draft_orders for select to authenticated
  using (company_entity_id = public.active_company_id());

alter table public.sync_jobs drop constraint if exists sync_jobs_job_type_check;
alter table public.sync_jobs add constraint sync_jobs_job_type_check
  -- Full final list (see 20260807000000 block at end of file).
  check (job_type in (
    'test_connection', 'history_import', 'incremental_sales',
    'inventory_snapshot', 'catalog_sync', 'payouts_sync', 'draft_orders_sync',
    'google_ads_kpis', 'meta_ads_kpis', 'tiktok_ads_kpis', 'ga4_kpis'
  ));

-- ============================================================
-- 20260723160000_mlb_shopify_default_location.sql
-- baseballismmlb was missing the default_location_code fallback that
-- baseballismwholesale already has — orders with no resolvable Shopify
-- location were silently dropped from sales_by_day (~$172k YTD undercount)
-- ============================================================
update public.shopify_connections
   set default_location_code = 'wholesale'
 where shop_domain = 'baseballismmlb.myshopify.com'
   and coalesce(default_location_code, '') = '';

-- ============================================================
-- 20260723170000_wholesale_gross_reconciliation.sql
-- Manual reconciliation entry closing the wholesale YTD gross-sales gap
-- vs. Shopify's own Sales report (no-restock refund gross not exposed via
-- API — see migration file for full root-cause detail)
-- ============================================================
insert into public.sales_by_day (
  company_entity_id, location_tag, location_name, source, day_date,
  product_name, sku, product_type, vendor_original,
  total_quantity_sold, total_orders, total_gross_sales, total_discounts,
  total_refunds, total_net_sales, taxes, shipping, total_sales,
  shop_domain, sync_batch_id, synced_at, row_hash
) values (
  '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7',
  'wholesale',
  'Wholesale',
  'manual_adjustment',
  '2026-04-14',
  '[Shopify report reconciliation — no-restock refund gross]',
  '[MANUAL-RECONCILIATION]',
  null,
  null,
  0,
  0,
  13232.25,
  0,
  0,
  13232.25,
  0,
  0,
  13232.25,
  'baseballismwholesale.myshopify.com',
  'manual-reconciliation-2026-07-23',
  now(),
  md5('manual_adjustment|baseballismwholesale|2026-04-14|gross-reconciliation|20260723')
)
on conflict (row_hash) do update set
  total_gross_sales = excluded.total_gross_sales,
  total_net_sales = excluded.total_net_sales,
  total_sales = excluded.total_sales,
  synced_at = excluded.synced_at;

-- ============================================================
-- 20260723180000_link_launch_product_readiness_tracker.sql
-- FK linking launch_product_readiness to product_tracker so the two
-- previously-disconnected "launch readiness" tables can be kept in sync
-- ============================================================
alter table public.launch_product_readiness
  add column if not exists product_tracker_id uuid references public.product_tracker(id) on delete set null;

create index if not exists launch_product_readiness_tracker_idx
  on public.launch_product_readiness (product_tracker_id);

-- ============================================================
-- 20260723190000_products_master_legacy_tag_backfill.sql
-- attributes jsonb column + one-time backfill of category/notes/attributes
-- from the retired product_tags import, matched by product_title
-- ============================================================
alter table public.products_master
  add column if not exists attributes jsonb not null default '{}'::jsonb;

with legacy as (
  select
    lower(trim(product_title)) as norm_title,
    (array_agg(product_category order by uploaded_at desc nulls last) filter (where product_category is not null and product_category <> ''))[1] as product_category,
    (array_agg(notes           order by uploaded_at desc nulls last) filter (where notes is not null and notes <> ''))[1] as notes,
    (array_agg(collection      order by uploaded_at desc nulls last) filter (where collection is not null and collection <> ''))[1] as collection,
    (array_agg(indicator_group order by uploaded_at desc nulls last) filter (where indicator_group is not null and indicator_group <> ''))[1] as indicator_group,
    (array_agg(primary_color   order by uploaded_at desc nulls last) filter (where primary_color is not null and primary_color <> ''))[1] as primary_color,
    (array_agg(artwork_side    order by uploaded_at desc nulls last) filter (where artwork_side is not null and artwork_side <> ''))[1] as artwork_side,
    (array_agg(sub_tag         order by uploaded_at desc nulls last) filter (where sub_tag is not null and sub_tag <> ''))[1] as sub_tag
  from public.product_tags
  where company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
  group by 1
)
update public.products_master pm
set
  category = coalesce(pm.category, legacy.product_category),
  notes = coalesce(pm.notes, legacy.notes),
  attributes = pm.attributes || jsonb_strip_nulls(jsonb_build_object(
    'legacy_collection', legacy.collection,
    'legacy_indicator_group', legacy.indicator_group,
    'legacy_primary_color', legacy.primary_color,
    'legacy_artwork_side', legacy.artwork_side,
    'legacy_sub_tag', legacy.sub_tag
  ))
from legacy
where pm.company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
  and lower(trim(pm.product_title)) = legacy.norm_title;

-- ============================================================
-- 20260723200000_product_tracker_expected_units.sql
-- expected_units column so PO-created Pipeline items carry qty
-- ============================================================
alter table public.product_tracker
  add column if not exists expected_units integer;

-- ============================================================
-- 20260723210000_launch_readiness_factory_link.sql
-- factory_id FK on launch_product_readiness + v_launch_po_product_lookup
-- exposes factory_id so it carries through as a real link, not just text
-- ============================================================
alter table public.launch_product_readiness
  add column if not exists factory_id uuid references public.factories(id) on delete set null;

create index if not exists launch_product_readiness_factory_idx
  on public.launch_product_readiness (factory_id);

create or replace view public.v_launch_po_product_lookup as
 SELECT h.id AS po_header_id,
    h.po_name,
    h.status AS po_status,
    h.order_date,
    h.req_ship_date,
    h.expected_arrival_date,
    h.date_bucket,
    h.is_new_product_po,
    h.wholesale_triggered,
    h.pdf_url,
    h.notes AS po_notes,
    h.internal_notes,
    f.factory_name,
    l.title_snapshot AS product_title,
    l.product_type_snapshot AS product_type,
    count(*) AS variant_count,
    sum(COALESCE(l.qty, 0))::integer AS total_units,
    sum(COALESCE(l.retail_value, COALESCE(l.qty, 0)::numeric * COALESCE(l.retail_price, 0::numeric))) AS total_retail_value,
    sum(COALESCE(l.qty, 0)::numeric * COALESCE(l.unit_cost, 0::numeric)) AS total_estimated_cost,
    min(l.retail_price) AS min_retail_price,
    max(l.retail_price) AS max_retail_price,
    string_agg(DISTINCT NULLIF(l.variant_title_snapshot, ''::text), ', '::text ORDER BY (NULLIF(l.variant_title_snapshot, ''::text))) AS variants,
    string_agg(DISTINCT NULLIF(l.sku_snapshot, ''::text), ', '::text ORDER BY (NULLIF(l.sku_snapshot, ''::text))) AS sample_skus,
    h.factory_id
   FROM po_lines l
     JOIN po_headers h ON h.id = l.po_header_id
     LEFT JOIN v_po_header_summary f ON f.id = h.id
  WHERE NULLIF(l.title_snapshot, ''::text) IS NOT NULL
  GROUP BY h.id, h.po_name, h.status, h.order_date, h.req_ship_date, h.expected_arrival_date, h.date_bucket, h.is_new_product_po, h.wholesale_triggered, h.pdf_url, h.notes, h.internal_notes, f.factory_name, l.title_snapshot, l.product_type_snapshot, h.factory_id;

alter view public.v_launch_po_product_lookup set (security_invoker = true);

-- ============================================================
-- 20260723220000_products_master_category_from_shopify.sql
-- category now mirrors Shopify's product_type -- one-time correction of
-- existing rows to match (superseding the prior product_tags-derived values)
-- ============================================================
update public.products_master
set category = product_type
where category is distinct from product_type;

-- ============================================================
-- 20260723230000_product_tracker_po_backfill.sql
-- backfill factory/type/eta/units on existing Pipeline items from matching
-- po_lines/po_headers data (blank fields only)
-- ============================================================
with matched as (
  select
    pt.id as tracker_id,
    (array_agg(h.factory_id order by h.order_date desc nulls last, h.created_at desc) filter (where h.factory_id is not null))[1] as factory_id,
    (array_agg(l.product_type_snapshot order by h.order_date desc nulls last, h.created_at desc) filter (where l.product_type_snapshot is not null and l.product_type_snapshot <> ''))[1] as product_type,
    (array_agg(h.expected_arrival_date order by h.order_date desc nulls last, h.created_at desc) filter (where h.expected_arrival_date is not null))[1] as bulk_eta,
    sum(coalesce(l.qty,0)) as total_qty
  from public.product_tracker pt
  join public.po_lines l on lower(trim(l.title_snapshot)) = lower(trim(pt.product_title))
  join public.po_headers h on h.id = l.po_header_id
  group by pt.id
)
update public.product_tracker pt
set
  factory_id = coalesce(pt.factory_id, matched.factory_id),
  manufacturer = coalesce(pt.manufacturer, f.factory_name),
  product_type = coalesce(nullif(pt.product_type,''), matched.product_type),
  bulk_eta = coalesce(pt.bulk_eta, matched.bulk_eta),
  expected_units = coalesce(pt.expected_units, nullif(matched.total_qty,0))
from matched
left join public.factories f on f.id = matched.factory_id
where matched.tracker_id = pt.id
  and (pt.factory_id is null or pt.product_type is null or pt.product_type='' or pt.bulk_eta is null or pt.expected_units is null or pt.manufacturer is null);

-- ============================================================
-- 20260723240000_products_master_surface_legacy_attributes_as_tags.sql
-- fold attributes jsonb legacy fields into tags[] so they're actually
-- visible in the Catalog tab (attributes had zero UI surface before this)
-- ============================================================
update public.products_master pm
set tags = (
  select array_agg(distinct t) from unnest(
    pm.tags || array_remove(ARRAY[
      pm.attributes->>'legacy_collection',
      pm.attributes->>'legacy_primary_color',
      pm.attributes->>'legacy_indicator_group',
      pm.attributes->>'legacy_artwork_side',
      pm.attributes->>'legacy_sub_tag'
    ], NULL)
  ) as t
)
where pm.attributes <> '{}'::jsonb;

-- ============================================================
-- 20260723250000_products_master_subcategory_department_from_tag_book.sql
-- subcategory <- legacy collection; department <- legacy indicator_group
-- (brand pillar). Blanks only; user-editable; sync never writes these.
-- ============================================================
with legacy as (
  select
    lower(trim(product_title)) as norm_title,
    (array_agg(collection order by uploaded_at desc nulls last) filter (where collection is not null and collection <> ''))[1] as collection,
    (array_agg(indicator_group order by uploaded_at desc nulls last) filter (where indicator_group is not null and indicator_group <> ''))[1] as indicator_group
  from public.product_tags
  where company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
  group by 1
)
update public.products_master pm
set subcategory = coalesce(pm.subcategory, l.collection),
    department  = coalesce(pm.department, l.indicator_group)
from legacy l
where pm.company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'
  and lower(trim(pm.product_title)) = l.norm_title
  and (pm.subcategory is null or pm.department is null);

-- ============================================================
-- 20260723260000_pair_historical_launch_products_with_tracker.sql
-- one-time pairing of pre-#300 launch products <-> Pipeline items, plus
-- creation of missing launch-side rows for launch-linked Pipeline items
-- ============================================================
update public.launch_product_readiness r
set product_tracker_id = t.id
from public.product_tracker t
where r.product_tracker_id is null
  and lower(trim(t.product_title)) = lower(trim(r.product_title))
  and (t.launch_id = r.launch_id or t.launch_id is null);

insert into public.launch_product_readiness (
  product_title, product_type, manufacturer, vendor_name, factory_id,
  bulk_eta, expected_units, launch_id, product_tracker_id,
  readiness_status, product_shot_status, copy_status, company_entity_id
)
select
  t.product_title, t.product_type, t.manufacturer, t.manufacturer, t.factory_id,
  t.bulk_eta, t.expected_units, t.launch_id, t.id,
  'not_reviewed', 'not_started', 'not_started', t.company_entity_id
from public.product_tracker t
where t.launch_id is not null
  and not exists (select 1 from public.launch_product_readiness r where r.product_tracker_id = t.id)
  and not exists (
    select 1 from public.launch_product_readiness r
    where r.launch_id = t.launch_id
      and lower(trim(r.product_title)) = lower(trim(t.product_title))
  );

-- ============================================================
-- 20260803160000_ar_company_entity_backfill.sql
-- stamp company_entity_id on AR sheet-sync rows inserted after the 2026-06
-- multi-tenant backfill (service-role inserts, no default — RLS hid them)
-- ============================================================
update public.ar_invoices i
set company_entity_id = e.id
from public.entities e
where e.entity_type = 'company'
  and e.entity_key = 'baseballism'
  and i.company_entity_id is null;

update public.ar_customers c
set company_entity_id = e.id
from public.entities e
where e.entity_type = 'company'
  and e.entity_key = 'baseballism'
  and c.company_entity_id is null;

-- ============================================================
-- 20260804000000_reviews_can_manage_self_service.sql
-- reviews_can_manage() no longer requires owner/executive/admin role --
-- true for any active SILO user. Per-row scoping (own reports vs.
-- sees-everyone) lives in each policy's own manager_user_id/is_exec_or_owner
-- clause, unchanged. See migration file for full rationale.
-- ============================================================
create or replace function public.reviews_can_manage()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.is_active, true) = true
  );
$function$;

comment on function public.reviews_can_manage() is
  'True for any active SILO user (previously required owner/executive/admin role). The real per-row scoping -- own direct reports vs. sees-everyone -- lives in each policy''s own (manager_user_id = auth.uid() OR is_exec_or_owner()) clause, not here. Do not reintroduce a role check here without updating every caller''s intent.';
-- ============================================================
-- 20260804010000_employee_managers_multi_manager.sql
--
-- Performance Reviews assumed one manager per employee
-- (employees.manager_user_id, NOT NULL, single value), enforced by a
-- unique (company_entity_id, lower(email)) index -- so the same real
-- person could never be rostered under two managers at once (dual
-- reporting, e.g. Loomis AND Brett both needing to review the same
-- employee).
--
-- New public.employee_managers is the real many-to-many relationship:
-- one canonical employees row per person, N manager links. RLS on
-- employees/employee_goals moves from the single column to "does a
-- matching employee_managers row exist". reviews stays untouched --
-- each manager who runs a review for a shared employee creates and
-- owns their OWN reviews row (reviews.manager_user_id already worked
-- this way), except reviews_active_insert is tightened to verify the
-- inserting non-exec user is actually one of the employee's managers
-- (previously it only checked manager_user_id = auth.uid() with no
-- FK-backed relationship check at all -- a latent trust-the-client gap).
--
-- employees.manager_user_id is KEPT (still NOT NULL) as an
-- informational "who originally created this roster entry" marker and
-- as the bootstrap anchor for the first employee_managers self-link
-- (see the insert policy below) -- it is no longer read by any RLS
-- policy or app code as "the" manager. Do not reintroduce it as an
-- authorization source.
-- ============================================================

create table if not exists public.employee_managers (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  manager_user_id uuid not null references public.profiles(id),
  company_entity_id uuid,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (employee_id, manager_user_id)
);

create index if not exists employee_managers_employee_idx on public.employee_managers (employee_id);
create index if not exists employee_managers_manager_idx on public.employee_managers (manager_user_id);

-- Backfill: every existing employee's single manager becomes their first link.
insert into public.employee_managers (employee_id, manager_user_id, company_entity_id, created_by)
select id, manager_user_id, company_entity_id, manager_user_id
from public.employees
on conflict (employee_id, manager_user_id) do nothing;

comment on column public.employees.manager_user_id is
  'Informational only -- who originally created this roster entry. NOT the authorization source for who manages this employee; see employee_managers. Kept for the insert-policy bootstrap self-link and CSV/legacy display.';

-- Attribution + company-scoping safety nets, same pattern as every other table.
drop trigger if exists stamp_created_by on public.employee_managers;
create trigger stamp_created_by before insert on public.employee_managers
  for each row execute function public.stamp_created_by();

select public.attach_stamp_company_entity_id_triggers();

alter table public.employee_managers enable row level security;
revoke all on public.employee_managers from anon;

-- Any policy that runs an EXISTS subquery against employee_managers from
-- WITHIN a policy on employee_managers itself (or on employees/
-- employee_goals/reviews, which all need the same "is auth.uid() a
-- manager of this employee" check) re-triggers employee_managers' own RLS
-- on every access -- which does the same thing again. That's genuine
-- infinite recursion ("infinite recursion detected in policy for
-- relation"), not just deep nesting. A SECURITY DEFINER function bypasses
-- RLS on its own internal query (same mechanism as active_company_id() /
-- is_exec_or_owner() already used throughout this module -- table owners
-- are exempt from RLS unless FORCE ROW LEVEL SECURITY is set, which it
-- never is here), so it can safely answer the question without
-- re-entering any policy. Use this everywhere instead of a raw EXISTS
-- against employee_managers inside a policy definition.
create or replace function public.is_employee_manager(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1 from public.employee_managers em
    where em.employee_id = p_employee_id
      and em.manager_user_id = auth.uid()
  );
$function$;

revoke execute on function public.is_employee_manager(uuid) from public, anon;
grant execute on function public.is_employee_manager(uuid) to authenticated, service_role;

-- select: any manager already linked to this employee (co-managers can see
-- each other), or exec/owner.
drop policy if exists employee_managers_active_select on public.employee_managers;
create policy employee_managers_active_select on public.employee_managers for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      public.is_exec_or_owner()
      or public.is_employee_manager(employee_managers.employee_id)
    )
  );

-- insert: exec/owner can link anyone to anyone; the employee's original
-- creator (employees.manager_user_id) can self-link as their own first
-- manager; any existing co-manager can add another co-manager (including
-- inviting a colleague to share the employee). No path lets an unrelated
-- user attach themselves to an employee they have no relationship to.
-- The creator-check subquery against `employees` is fine as a raw EXISTS
-- -- employees_active_select is itself recursion-safe (uses
-- is_employee_manager() below), so this doesn't loop back into
-- employee_managers' own policy.
drop policy if exists employee_managers_active_insert on public.employee_managers;
create policy employee_managers_active_insert on public.employee_managers for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and (
      public.is_exec_or_owner()
      or (
        manager_user_id = auth.uid()
        and exists (
          select 1 from public.employees e
          where e.id = employee_managers.employee_id
            and e.manager_user_id = auth.uid()
        )
      )
      or public.is_employee_manager(employee_managers.employee_id)
    )
  );

-- delete: exec/owner can remove any link; a manager can remove their OWN
-- link (stop managing someone). Removing a co-manager's link is exec-only
-- -- avoids one manager silently cutting another's access.
drop policy if exists employee_managers_active_delete on public.employee_managers;
create policy employee_managers_active_delete on public.employee_managers for delete to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (manager_user_id = auth.uid() or public.is_exec_or_owner())
  );

-- ---------------------------------------------------------------------------
-- employees: select/insert/update/delete move from the single column to the
-- join table. INSERT no longer requires anything beyond company membership
-- -- the accompanying employee_managers self-link (inserted right after,
-- client-side) is what actually grants the creator visibility/ownership.
-- ---------------------------------------------------------------------------

drop policy if exists employees_active_select on public.employees;
create policy employees_active_select on public.employees for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      public.is_employee_manager(employees.id)
      or public.is_exec_or_owner()
      or profile_id = auth.uid()
      -- A comp reviewer sees this person only because a request about them
      -- is sitting in the queue -- not because they are on the roster.
      or (
        public.current_user_can_manage_comp_requests()
        and public.employee_has_open_comp_request(employees.id)
      )
    )
  );

drop policy if exists employees_active_insert on public.employees;
create policy employees_active_insert on public.employees for insert to authenticated
  with check (company_entity_id = public.active_company_id());

drop policy if exists employees_active_update on public.employees;
create policy employees_active_update on public.employees for update to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (public.is_employee_manager(employees.id) or public.is_exec_or_owner())
  )
  with check (
    company_entity_id = public.active_company_id()
    and (public.is_employee_manager(employees.id) or public.is_exec_or_owner())
  );

drop policy if exists employees_active_delete on public.employees;
create policy employees_active_delete on public.employees for delete to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (public.is_employee_manager(employees.id) or public.is_exec_or_owner())
  );

-- ---------------------------------------------------------------------------
-- employee_goals: same move, via the employees join.
-- ---------------------------------------------------------------------------

drop policy if exists employee_goals_write on public.employee_goals;
create policy employee_goals_write on public.employee_goals for all to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (public.is_exec_or_owner() or public.is_employee_manager(employee_goals.employee_id))
  )
  with check (
    company_entity_id = public.active_company_id()
    and (public.is_exec_or_owner() or public.is_employee_manager(employee_goals.employee_id))
  );

-- ---------------------------------------------------------------------------
-- reviews: unchanged review ownership model (each manager who runs a review
-- owns their own reviews row), but INSERT now verifies the non-exec caller
-- is actually a manager of the target employee -- previously it only
-- checked manager_user_id = auth.uid() with no relationship check at all.
-- ---------------------------------------------------------------------------

drop policy if exists reviews_active_insert on public.reviews;
create policy reviews_active_insert on public.reviews for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and (
      public.is_exec_or_owner()
      or (
        manager_user_id = auth.uid()
        and public.is_employee_manager(reviews.employee_id)
      )
    )
  );

-- ============================================================
-- 20260804020000_employee_managers_creator_link_visibility.sql
--
-- employee_managers_active_insert's "creator self-link" branch did a raw
-- EXISTS subquery against employees to check "am I the recorded creator
-- of this employee". That subquery is itself subject to
-- employees_active_select, which requires is_employee_manager() (needs an
-- employee_managers row to already exist) OR is_exec_or_owner() OR
-- profile_id = auth.uid(). A brand-new employee has NO employee_managers
-- link yet -- that's exactly the row this insert is trying to create --
-- so the creator can't see their own just-inserted employees row via a
-- plain SELECT, the EXISTS returns empty, and the self-link insert's
-- WITH CHECK fails with "new row violates row-level security policy for
-- table employee_managers". This is NOT the infinite-recursion bug fixed
-- in 20260804010000 (different failure mode) -- it's a legitimate access
-- denial on a row that genuinely belongs to the caller, and it fully
-- blocked self-service employee creation for every non-exec user: the
-- employees row would insert fine, but the immediately-following
-- self-link insert (required for the creator to ever see the row again)
-- always failed.
--
-- Same fix pattern as is_employee_manager(): a SECURITY DEFINER function
-- bypasses RLS on its internal query, so it can answer "is auth.uid()
-- the recorded creator of this employee" without going through
-- employees_active_select at all.
--
-- Verified end-to-end under real RLS impersonation (role=authenticated +
-- a real auth.uid()): a non-exec user can create an employee, self-link,
-- add a second manager, and both managers can see the employee back.
-- ============================================================

create or replace function public.is_employee_creator(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1 from public.employees e
    where e.id = p_employee_id
      and e.manager_user_id = auth.uid()
  );
$function$;

revoke execute on function public.is_employee_creator(uuid) from public, anon;
grant execute on function public.is_employee_creator(uuid) to authenticated, service_role;

drop policy if exists employee_managers_active_insert on public.employee_managers;
create policy employee_managers_active_insert on public.employee_managers for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and (
      public.is_exec_or_owner()
      or (manager_user_id = auth.uid() and public.is_employee_creator(employee_managers.employee_id))
      or public.is_employee_manager(employee_managers.employee_id)
    )
  );

-- ============================================================
-- 20260804170000_payment_requests_insert_requires_active_company.sql
--
-- payment_requests_insert_own had no company check, while
-- payment_request_files_active_insert does (company_entity_id =
-- active_company_id()). A user in the signup->activation window (no
-- membership yet, so active_company_id() is NULL) could therefore insert
-- the parent request -- stamped with a NULL company, invisible to every
-- user in the app -- and then fail on the file rows with "new row
-- violates row-level security policy for table payment_request_files".
-- Each retry minted another invisible ghost request. Caught live
-- 2026-08-04: the first real member-tier user (marketing, new hire)
-- submitted a reimbursement 4 minutes before their membership was
-- granted; 6 ghost rows were cleaned up alongside this fix.
--
-- Requiring company_entity_id = active_company_id() here makes the FIRST
-- insert fail for a not-yet-activated account (immediate, no ghost data)
-- and is a no-op for every activated user: the stamp_company_entity_id
-- trigger fills the column from active_company_id() before RLS's WITH
-- CHECK runs. v2/purchase_request.html additionally shows a plain-language
-- "account not activated yet" message up front so users never reach the
-- RLS error at all.
--
-- Verified under real RLS impersonation: activated member-tier user's
-- request + file insert passes post-migration.
-- ============================================================

drop policy if exists payment_requests_insert_own on public.payment_requests;
create policy payment_requests_insert_own on public.payment_requests for insert to authenticated
  with check (
    auth.uid() is not null
    and company_entity_id = public.active_company_id()
    and (created_by = auth.uid() or created_by is null or public.current_user_can_manage_payment_requests())
  );

-- ============================================================
-- 20260804200000_admin_update_profile_executive_role.sql
--
-- admin_update_profile()'s role mapping only knew owner/admin -- every
-- other value the backend's Edit dialog offers (executive, member,
-- viewer, and formerly superadmin) was silently coerced to profile role
-- 'user', and the membership sync then set the target's
-- entity_membership to 'member'. Two live consequences, caught
-- 2026-08-04:
--   1. The backend could not actually grant the executive role at all --
--      "promote to executive" quietly produced user/member.
--   2. Attempting it stripped the person's admin membership as a side
--      effect, silently costing them profile-name visibility
--      (is_owner_admin), PO writes, and other membership-admin gates.
--      (Repaired by hand for the affected user alongside this fix.)
--
-- New mapping, covering exactly what the UI offers:
--   owner     -> profile owner,     membership owner_admin
--   admin     -> profile admin,     membership admin
--   executive -> profile executive, membership admin   (executive outranks
--                admin at the profile layer; membership admin preserves the
--                membership-level gates, matching existing executives)
--   member    -> profile user,      membership member
--   viewer    -> profile user,      membership viewer
--   user      -> profile user,      membership member  (legacy value)
-- Anything else now raises instead of silently coercing. 'superadmin'
-- (never a real role) removed from the backend dropdown.
-- ============================================================

create or replace function public.admin_update_profile(
  p_user_id uuid,
  p_name text default null,
  p_department text default null,
  p_role text default null,
  p_is_active boolean default null,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_role_in text := lower(nullif(trim(coalesce(p_role, '')), ''));
  v_role app_role;
  v_membership_role text;
  v_final_role app_role;
  v_final_active boolean;
  v_company_id uuid;
  v_has_other_org boolean;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;

  if exists (select 1 from public.entity_memberships em where em.user_id = p_user_id)
     and not exists (select 1 from public.entity_memberships em
                     where em.user_id = p_user_id and em.entity_id = public.active_company_id()) then
    raise exception 'not authorized';
  end if;

  if v_role_in is not null then
    case v_role_in
      when 'owner'     then v_role := 'owner';     v_membership_role := 'owner_admin';
      when 'admin'     then v_role := 'admin';     v_membership_role := 'admin';
      when 'executive' then v_role := 'executive'; v_membership_role := 'admin';
      when 'member'    then v_role := 'user';      v_membership_role := 'member';
      when 'viewer'    then v_role := 'user';      v_membership_role := 'viewer';
      when 'user'      then v_role := 'user';      v_membership_role := 'member';
      else raise exception 'unknown role %', p_role;
    end case;
  end if;

  v_company_id := coalesce(public.active_company_id(), '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid);

  select exists (
    select 1 from public.entity_memberships em
    where em.user_id = p_user_id and em.entity_id <> v_company_id
  ) into v_has_other_org;

  if v_has_other_org then
    update public.profiles
       set name = coalesce(p_name, name),
           is_active = coalesce(p_is_active, is_active),
           updated_at = now()
     where id = p_user_id
     returning role, is_active into v_final_role, v_final_active;
  else
    update public.profiles
       set name = coalesce(p_name, name),
           department = coalesce(p_department, department),
           role = coalesce(v_role, role),
           is_active = coalesce(p_is_active, is_active),
           updated_at = now()
     where id = p_user_id
     returning role, is_active into v_final_role, v_final_active;
  end if;

  if not found then
    raise exception 'profile not found';
  end if;

  if v_final_active then
    if v_membership_role is not null then
      insert into public.entity_memberships (entity_id, user_id, role)
      values (v_company_id, p_user_id, v_membership_role)
      on conflict (entity_id, user_id) do update
        set role = excluded.role;
    else
      insert into public.entity_memberships (entity_id, user_id, role)
      values (v_company_id, p_user_id,
              case v_final_role
                when 'owner' then 'owner_admin'
                when 'admin' then 'admin'
                when 'executive' then 'admin'
                else 'member'
              end)
      on conflict (entity_id, user_id) do nothing;
    end if;

    update public.profiles
       set active_company_id = v_company_id
     where id = p_user_id
       and active_company_id is null;
  end if;
end;
$function$;

-- ============================================================
-- 20260805030000_ar_sync_status_v_restore_definer_read.sql
-- ============================================================

alter view public.ar_sync_status_v set (security_invoker = false);

-- ============================================================
-- 20260805040000_default_page_bootstrap_profile.sql
-- ============================================================

update public.profiles
   set default_page = '/v2/profile.html',
       updated_at = now()
 where default_page is distinct from '/v2/profile.html';

-- ============================================================
-- 20260805050000_profile_avatars.sql
-- ============================================================

alter table public.profiles add column if not exists avatar_url text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars',
  'avatars',
  true,
  5242880,
  array['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists avatars_public_read on storage.objects;
create policy avatars_public_read
  on storage.objects for select
  using (bucket_id = 'avatars');

drop policy if exists avatars_owner_insert on storage.objects;
create policy avatars_owner_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists avatars_owner_update on storage.objects;
create policy avatars_owner_update
  on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists avatars_owner_delete on storage.objects;
create policy avatars_owner_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

create or replace view public.payment_requests_v as
select
  pr.id,
  pr.vendor_name,
  pr.vendor_name_norm,
  pr.vendor_name_manual,
  pr.vendor_name_manual_norm,
  pr.request_type,
  pr.invoice_number,
  pr.flex_id,
  pr.internal_po_number,
  pr.amount_due,
  pr.due_date,
  pr.requester_email,
  pr.requester_email_norm,
  pr.location_name,
  pr.notes_comments,
  pr.file_name,
  pr.file_path,
  pr.file_url,
  pr.payment_type,
  pr.completed,
  pr.date_completed,
  pr.payment_detail,
  pr.workflow_status,
  pr.assigned_to,
  pr.internal_notes,
  pr.priority,
  pr.created_by,
  pr.updated_by,
  pr.submitted_at,
  pr.created_at,
  pr.updated_at,
  coalesce(nullif(pr.vendor_name_manual, ''), pr.vendor_name) as effective_vendor_name,
  coalesce(nullif(pr.vendor_name_manual_norm, ''), pr.vendor_name_norm) as effective_vendor_name_norm,
  p.name as assigned_to_name,
  p.email as assigned_to_email,
  pr.paid_notification_sent_at,
  pr.paid_notification_sent_by,
  p.avatar_url as assigned_to_avatar_url
from public.payment_requests pr
left join public.profiles p on p.id = pr.assigned_to;

alter view public.payment_requests_v set (security_invoker = true);

-- ============================================================
-- 20260805060000_mail_items_v_avatars.sql
-- ============================================================

create or replace view public.mail_items_v as
select
  mi.id,
  mi.company_entity_id,
  mi.subject,
  mi.sender,
  mi.document_type,
  mi.priority,
  mi.received_date,
  mi.due_date,
  mi.action_needed,
  mi.notes,
  mi.assigned_to,
  mi.processed_by,
  mi.submitted_by,
  mi.status,
  mi.legacy_submission_id,
  mi.legacy_source,
  mi.created_by,
  mi.updated_by,
  mi.created_at,
  mi.updated_at,
  assigned.name as assigned_to_name,
  assigned.email as assigned_to_email,
  submitted.name as submitted_by_name,
  submitted.email as submitted_by_email,
  processed.name as processed_by_name,
  processed.email as processed_by_email,
  assigned.avatar_url as assigned_to_avatar_url,
  submitted.avatar_url as submitted_by_avatar_url,
  processed.avatar_url as processed_by_avatar_url
from public.mail_items mi
left join public.profiles assigned on assigned.id = mi.assigned_to
left join public.profiles submitted on submitted.id = mi.submitted_by
left join public.profiles processed on processed.id = mi.processed_by;

alter view public.mail_items_v set (security_invoker = true);
-- ============================================================
-- 20260805070000_sales_comp_as_of_rpc.sql
--
-- Sales Performance Overview's "Comps as of" was locked to whatever the
-- nightly refresh_sales_verification_store_comp_summary() job last wrote --
-- a single snapshot row per store, overwritten every night, with no history
-- to pick a past date from. This adds a live, parameterized equivalent:
-- same Day/MTD/YTD-vs-prior-year math (mirrored exactly from that refresh
-- function -- same prior-year alignment via literal `interval '1 year'`,
-- same sales_by_day_verification_v source so the shopify_api-over-
-- better_reports dedup stays consistent), computed on demand for whatever
-- date the caller picks.
--
-- Deliberately NOT security definer: sales_by_day already has proper RLS
-- (`company_entity_id = active_company_id()`), so a plain function
-- querying it inherits that automatically. The explicit
-- `company_entity_id = active_company_id()` filter below is for query
-- performance/index use, not because RLS needs the help.
-- ============================================================

create or replace function public.sales_comp_as_of(p_as_of_date date)
returns table (
  location_tag text,
  as_of_date date,
  py_as_of_date date,
  cur_day_qty numeric, cur_day_net numeric, cur_day_total numeric, cur_day_discounts numeric,
  py_day_qty numeric, py_day_net numeric, py_day_total numeric, py_day_discounts numeric,
  cur_mtd_qty numeric, cur_mtd_net numeric, cur_mtd_total numeric, cur_mtd_discounts numeric,
  py_mtd_qty numeric, py_mtd_net numeric, py_mtd_total numeric, py_mtd_discounts numeric,
  cur_ytd_qty numeric, cur_ytd_net numeric, cur_ytd_total numeric, cur_ytd_discounts numeric,
  py_ytd_qty numeric, py_ytd_net numeric, py_ytd_total numeric, py_ytd_discounts numeric,
  day_total_var_pct numeric, mtd_total_var_pct numeric, ytd_total_var_pct numeric,
  day_net_var_pct numeric, mtd_net_var_pct numeric, ytd_net_var_pct numeric,
  day_qty_var_pct numeric, mtd_qty_var_pct numeric, ytd_qty_var_pct numeric,
  day_discounts_var_pct numeric, mtd_discounts_var_pct numeric, ytd_discounts_var_pct numeric,
  refreshed_at timestamptz
)
language sql
stable
set search_path to 'public'
as $function$
  with p as (
    select
      p_as_of_date as as_of_date,
      (p_as_of_date - interval '1 year')::date as py_as_of_date,
      date_trunc('month', p_as_of_date)::date as cur_mtd_start,
      make_date(
        extract(year from (p_as_of_date - interval '1 year'))::int,
        extract(month from p_as_of_date)::int,
        1
      )::date as py_mtd_start,
      date_trunc('year', p_as_of_date)::date as cur_ytd_start,
      make_date(extract(year from (p_as_of_date - interval '1 year'))::int, 1, 1)::date as py_ytd_start
  ),
  base as (
    select
      s.location_tag,
      s.day_date::date as day_date,
      coalesce(s.total_quantity_sold, 0)::numeric as qty,
      coalesce(s.total_net_sales, 0)::numeric as net_sales,
      coalesce(s.total_sales, 0)::numeric as total_sales,
      coalesce(s.total_discounts, 0)::numeric as discounts
    from public.sales_by_day_verification_v s
    where s.company_entity_id = active_company_id()
      and s.day_date <= (select as_of_date from p)
  ),
  locs as (
    select distinct location_tag from base
  ),
  day_cur as (
    select location_tag, sum(qty) q, sum(net_sales) n, sum(total_sales) t, sum(discounts) d
    from base, p where day_date = p.as_of_date group by location_tag
  ),
  day_py as (
    select location_tag, sum(qty) q, sum(net_sales) n, sum(total_sales) t, sum(discounts) d
    from base, p where day_date = p.py_as_of_date group by location_tag
  ),
  mtd_cur as (
    select location_tag, sum(qty) q, sum(net_sales) n, sum(total_sales) t, sum(discounts) d
    from base, p where day_date between p.cur_mtd_start and p.as_of_date group by location_tag
  ),
  mtd_py as (
    select location_tag, sum(qty) q, sum(net_sales) n, sum(total_sales) t, sum(discounts) d
    from base, p where day_date between p.py_mtd_start and p.py_as_of_date group by location_tag
  ),
  ytd_cur as (
    select location_tag, sum(qty) q, sum(net_sales) n, sum(total_sales) t, sum(discounts) d
    from base, p where day_date between p.cur_ytd_start and p.as_of_date group by location_tag
  ),
  ytd_py as (
    select location_tag, sum(qty) q, sum(net_sales) n, sum(total_sales) t, sum(discounts) d
    from base, p where day_date between p.py_ytd_start and p.py_as_of_date group by location_tag
  )
  select
    l.location_tag,
    p.as_of_date, p.py_as_of_date,
    coalesce(dc.q,0), coalesce(dc.n,0), coalesce(dc.t,0), coalesce(dc.d,0),
    coalesce(dp.q,0), coalesce(dp.n,0), coalesce(dp.t,0), coalesce(dp.d,0),
    coalesce(mc.q,0), coalesce(mc.n,0), coalesce(mc.t,0), coalesce(mc.d,0),
    coalesce(mp.q,0), coalesce(mp.n,0), coalesce(mp.t,0), coalesce(mp.d,0),
    coalesce(yc.q,0), coalesce(yc.n,0), coalesce(yc.t,0), coalesce(yc.d,0),
    coalesce(yp.q,0), coalesce(yp.n,0), coalesce(yp.t,0), coalesce(yp.d,0),
    case when coalesce(dp.t,0)=0 then null else (coalesce(dc.t,0)-coalesce(dp.t,0))/nullif(dp.t,0) end,
    case when coalesce(mp.t,0)=0 then null else (coalesce(mc.t,0)-coalesce(mp.t,0))/nullif(mp.t,0) end,
    case when coalesce(yp.t,0)=0 then null else (coalesce(yc.t,0)-coalesce(yp.t,0))/nullif(yp.t,0) end,
    case when coalesce(dp.n,0)=0 then null else (coalesce(dc.n,0)-coalesce(dp.n,0))/nullif(dp.n,0) end,
    case when coalesce(mp.n,0)=0 then null else (coalesce(mc.n,0)-coalesce(mp.n,0))/nullif(mp.n,0) end,
    case when coalesce(yp.n,0)=0 then null else (coalesce(yc.n,0)-coalesce(yp.n,0))/nullif(yp.n,0) end,
    case when coalesce(dp.q,0)=0 then null else (coalesce(dc.q,0)-coalesce(dp.q,0))/nullif(dp.q,0) end,
    case when coalesce(mp.q,0)=0 then null else (coalesce(mc.q,0)-coalesce(mp.q,0))/nullif(mp.q,0) end,
    case when coalesce(yp.q,0)=0 then null else (coalesce(yc.q,0)-coalesce(yp.q,0))/nullif(yp.q,0) end,
    case when coalesce(dp.d,0)=0 then null else (coalesce(dc.d,0)-coalesce(dp.d,0))/nullif(dp.d,0) end,
    case when coalesce(mp.d,0)=0 then null else (coalesce(mc.d,0)-coalesce(mp.d,0))/nullif(mp.d,0) end,
    case when coalesce(yp.d,0)=0 then null else (coalesce(yc.d,0)-coalesce(yp.d,0))/nullif(yp.d,0) end,
    now()
  from locs l
  cross join p
  left join day_cur dc on dc.location_tag = l.location_tag
  left join day_py dp on dp.location_tag = l.location_tag
  left join mtd_cur mc on mc.location_tag = l.location_tag
  left join mtd_py mp on mp.location_tag = l.location_tag
  left join ytd_cur yc on yc.location_tag = l.location_tag
  left join ytd_py yp on yp.location_tag = l.location_tag
  order by l.location_tag;
$function$;

grant execute on function public.sales_comp_as_of(date) to authenticated;
-- ============================================================
-- 20260805080000_sales_comp_as_of_perf_fix.sql
--
-- sales_comp_as_of() was timing out in production (6.3s / 1.29M buffer
-- hits measured via EXPLAIN ANALYZE for a single date). Two compounding
-- causes:
--
-- 1. The `base` CTE was referenced by six separate downstream CTEs
--    (day_cur/day_py/mtd_cur/mtd_py/ytd_cur/ytd_py), and a plain (non-
--    materialized) CTE gets inlined and re-evaluated per reference in
--    modern Postgres -- so the expensive shopify_api-over-better_reports
--    anti-join in sales_by_day_verification_v ran six times, not once.
-- 2. `base` had no lower date bound (removed in the prior migration to
--    keep a since-defunct pop-up location, bld_houston, showing as a
--    zero row for historical dates) -- so each of those six scans covered
--    the entire multi-million-row sales history, not just the window
--    the comparison actually needs.
--
-- Fix: materialize `base` (computed once) and bound it to as_of_date -
-- ~2 years (covers day/mtd/ytd for the current year and the full prior
-- year needed for YTD comps, with a buffer), then collapse the six
-- GROUP BY passes into one using FILTER. Trade-off: a location with zero
-- activity in that ~2 year window (i.e. genuinely defunct, like
-- bld_houston, whose last sale was mid-2024) won't appear for a custom
-- date picked from before that window -- an acceptable cost for turning
-- a 6+ second query into a sub-second one.
-- ============================================================

create or replace function public.sales_comp_as_of(p_as_of_date date)
returns table (
  location_tag text,
  as_of_date date,
  py_as_of_date date,
  cur_day_qty numeric, cur_day_net numeric, cur_day_total numeric, cur_day_discounts numeric,
  py_day_qty numeric, py_day_net numeric, py_day_total numeric, py_day_discounts numeric,
  cur_mtd_qty numeric, cur_mtd_net numeric, cur_mtd_total numeric, cur_mtd_discounts numeric,
  py_mtd_qty numeric, py_mtd_net numeric, py_mtd_total numeric, py_mtd_discounts numeric,
  cur_ytd_qty numeric, cur_ytd_net numeric, cur_ytd_total numeric, cur_ytd_discounts numeric,
  py_ytd_qty numeric, py_ytd_net numeric, py_ytd_total numeric, py_ytd_discounts numeric,
  day_total_var_pct numeric, mtd_total_var_pct numeric, ytd_total_var_pct numeric,
  day_net_var_pct numeric, mtd_net_var_pct numeric, ytd_net_var_pct numeric,
  day_qty_var_pct numeric, mtd_qty_var_pct numeric, ytd_qty_var_pct numeric,
  day_discounts_var_pct numeric, mtd_discounts_var_pct numeric, ytd_discounts_var_pct numeric,
  refreshed_at timestamptz
)
language sql
stable
set search_path to 'public'
as $function$
  with p as (
    select
      p_as_of_date as as_of_date,
      (p_as_of_date - interval '1 year')::date as py_as_of_date,
      date_trunc('month', p_as_of_date)::date as cur_mtd_start,
      make_date(
        extract(year from (p_as_of_date - interval '1 year'))::int,
        extract(month from p_as_of_date)::int,
        1
      )::date as py_mtd_start,
      date_trunc('year', p_as_of_date)::date as cur_ytd_start,
      make_date(extract(year from (p_as_of_date - interval '1 year'))::int, 1, 1)::date as py_ytd_start,
      (p_as_of_date - interval '2 years' - interval '15 days')::date as scan_floor
  ),
  base as materialized (
    select
      s.location_tag,
      s.day_date::date as day_date,
      coalesce(s.total_quantity_sold, 0)::numeric as qty,
      coalesce(s.total_net_sales, 0)::numeric as net_sales,
      coalesce(s.total_sales, 0)::numeric as total_sales,
      coalesce(s.total_discounts, 0)::numeric as discounts
    from public.sales_by_day_verification_v s, p
    where s.company_entity_id = active_company_id()
      and s.day_date between p.scan_floor and p.as_of_date
  ),
  agg as (
    select
      b.location_tag,
      sum(b.qty)        filter (where b.day_date = p.as_of_date)                              as day_cur_q,
      sum(b.net_sales)  filter (where b.day_date = p.as_of_date)                              as day_cur_n,
      sum(b.total_sales) filter (where b.day_date = p.as_of_date)                             as day_cur_t,
      sum(b.discounts)  filter (where b.day_date = p.as_of_date)                              as day_cur_d,
      sum(b.qty)        filter (where b.day_date = p.py_as_of_date)                           as day_py_q,
      sum(b.net_sales)  filter (where b.day_date = p.py_as_of_date)                           as day_py_n,
      sum(b.total_sales) filter (where b.day_date = p.py_as_of_date)                          as day_py_t,
      sum(b.discounts)  filter (where b.day_date = p.py_as_of_date)                           as day_py_d,
      sum(b.qty)        filter (where b.day_date between p.cur_mtd_start and p.as_of_date)    as mtd_cur_q,
      sum(b.net_sales)  filter (where b.day_date between p.cur_mtd_start and p.as_of_date)    as mtd_cur_n,
      sum(b.total_sales) filter (where b.day_date between p.cur_mtd_start and p.as_of_date)   as mtd_cur_t,
      sum(b.discounts)  filter (where b.day_date between p.cur_mtd_start and p.as_of_date)    as mtd_cur_d,
      sum(b.qty)        filter (where b.day_date between p.py_mtd_start and p.py_as_of_date)  as mtd_py_q,
      sum(b.net_sales)  filter (where b.day_date between p.py_mtd_start and p.py_as_of_date)  as mtd_py_n,
      sum(b.total_sales) filter (where b.day_date between p.py_mtd_start and p.py_as_of_date) as mtd_py_t,
      sum(b.discounts)  filter (where b.day_date between p.py_mtd_start and p.py_as_of_date)  as mtd_py_d,
      sum(b.qty)        filter (where b.day_date between p.cur_ytd_start and p.as_of_date)    as ytd_cur_q,
      sum(b.net_sales)  filter (where b.day_date between p.cur_ytd_start and p.as_of_date)    as ytd_cur_n,
      sum(b.total_sales) filter (where b.day_date between p.cur_ytd_start and p.as_of_date)   as ytd_cur_t,
      sum(b.discounts)  filter (where b.day_date between p.cur_ytd_start and p.as_of_date)    as ytd_cur_d,
      sum(b.qty)        filter (where b.day_date between p.py_ytd_start and p.py_as_of_date)  as ytd_py_q,
      sum(b.net_sales)  filter (where b.day_date between p.py_ytd_start and p.py_as_of_date)  as ytd_py_n,
      sum(b.total_sales) filter (where b.day_date between p.py_ytd_start and p.py_as_of_date) as ytd_py_t,
      sum(b.discounts)  filter (where b.day_date between p.py_ytd_start and p.py_as_of_date)  as ytd_py_d
    from base b, p
    group by b.location_tag
  )
  select
    a.location_tag,
    p.as_of_date, p.py_as_of_date,
    coalesce(a.day_cur_q,0), coalesce(a.day_cur_n,0), coalesce(a.day_cur_t,0), coalesce(a.day_cur_d,0),
    coalesce(a.day_py_q,0),  coalesce(a.day_py_n,0),  coalesce(a.day_py_t,0),  coalesce(a.day_py_d,0),
    coalesce(a.mtd_cur_q,0), coalesce(a.mtd_cur_n,0), coalesce(a.mtd_cur_t,0), coalesce(a.mtd_cur_d,0),
    coalesce(a.mtd_py_q,0),  coalesce(a.mtd_py_n,0),  coalesce(a.mtd_py_t,0),  coalesce(a.mtd_py_d,0),
    coalesce(a.ytd_cur_q,0), coalesce(a.ytd_cur_n,0), coalesce(a.ytd_cur_t,0), coalesce(a.ytd_cur_d,0),
    coalesce(a.ytd_py_q,0),  coalesce(a.ytd_py_n,0),  coalesce(a.ytd_py_t,0),  coalesce(a.ytd_py_d,0),
    case when coalesce(a.day_py_t,0)=0 then null else (coalesce(a.day_cur_t,0)-a.day_py_t)/nullif(a.day_py_t,0) end,
    case when coalesce(a.mtd_py_t,0)=0 then null else (coalesce(a.mtd_cur_t,0)-a.mtd_py_t)/nullif(a.mtd_py_t,0) end,
    case when coalesce(a.ytd_py_t,0)=0 then null else (coalesce(a.ytd_cur_t,0)-a.ytd_py_t)/nullif(a.ytd_py_t,0) end,
    case when coalesce(a.day_py_n,0)=0 then null else (coalesce(a.day_cur_n,0)-a.day_py_n)/nullif(a.day_py_n,0) end,
    case when coalesce(a.mtd_py_n,0)=0 then null else (coalesce(a.mtd_cur_n,0)-a.mtd_py_n)/nullif(a.mtd_py_n,0) end,
    case when coalesce(a.ytd_py_n,0)=0 then null else (coalesce(a.ytd_cur_n,0)-a.ytd_py_n)/nullif(a.ytd_py_n,0) end,
    case when coalesce(a.day_py_q,0)=0 then null else (coalesce(a.day_cur_q,0)-a.day_py_q)/nullif(a.day_py_q,0) end,
    case when coalesce(a.mtd_py_q,0)=0 then null else (coalesce(a.mtd_cur_q,0)-a.mtd_py_q)/nullif(a.mtd_py_q,0) end,
    case when coalesce(a.ytd_py_q,0)=0 then null else (coalesce(a.ytd_cur_q,0)-a.ytd_py_q)/nullif(a.ytd_py_q,0) end,
    case when coalesce(a.day_py_d,0)=0 then null else (coalesce(a.day_cur_d,0)-a.day_py_d)/nullif(a.day_py_d,0) end,
    case when coalesce(a.mtd_py_d,0)=0 then null else (coalesce(a.mtd_cur_d,0)-a.mtd_py_d)/nullif(a.mtd_py_d,0) end,
    case when coalesce(a.ytd_py_d,0)=0 then null else (coalesce(a.ytd_cur_d,0)-a.ytd_py_d)/nullif(a.ytd_py_d,0) end,
    now()
  from agg a
  cross join p
  order by a.location_tag;
$function$;

-- 20260805090000_backfill_uncategorized_product_types.sql
-- Reclassify the two dominant "Uncategorized" buckets on sales_by_day
-- (Package Protection add-on + promo bundle/mystery-pack SKUs). Idempotent:
-- only touches rows where product_type is still null/blank.

UPDATE public.sales_by_day
SET product_type = 'Package Protection'
WHERE (product_type IS NULL OR trim(product_type) = '')
  AND lower(trim(sku)) = 'x-redo';

UPDATE public.sales_by_day
SET product_type = 'Bundles & Multi-Packs'
WHERE (product_type IS NULL OR trim(product_type) = '')
  AND (
    sku ILIKE '%bundle%' OR product_name ILIKE '%bundle%'
    OR sku ILIKE '%combo%' OR product_name ILIKE '%combo%'
    OR sku ILIKE '%mysterybox%' OR product_name ILIKE '%mystery box%' OR product_name ILIKE '%mystery pack%'
    OR sku ILIKE '%archivetoppack%' OR sku ILIKE '%archiveshortspack%'
    OR product_name ILIKE '%archive top pack%' OR product_name ILIKE '%archive shorts pack%'
    OR product_name ~* 'for \$\d'
  );

SELECT public.refresh_sales_monthly_rollup_mv();

-- 20260805100000_payment_request_melio_forward.sql
-- Forward payment requests to the Melio bill-pay inbox. Adds tracking
-- columns, surfaces them on payment_requests_v, and registers the new
-- 'forwarded_to_melio' activity type.

ALTER TABLE public.payment_requests
  ADD COLUMN IF NOT EXISTS melio_forwarded_at timestamptz,
  ADD COLUMN IF NOT EXISTS melio_forwarded_by uuid REFERENCES public.profiles(id);

CREATE OR REPLACE VIEW public.payment_requests_v
WITH (security_invoker = true) AS
SELECT
  pr.id,
  pr.vendor_name,
  pr.vendor_name_norm,
  pr.vendor_name_manual,
  pr.vendor_name_manual_norm,
  pr.request_type,
  pr.invoice_number,
  pr.flex_id,
  pr.internal_po_number,
  pr.amount_due,
  pr.due_date,
  pr.requester_email,
  pr.requester_email_norm,
  pr.location_name,
  pr.notes_comments,
  pr.file_name,
  pr.file_path,
  pr.file_url,
  pr.payment_type,
  pr.completed,
  pr.date_completed,
  pr.payment_detail,
  pr.workflow_status,
  pr.assigned_to,
  pr.internal_notes,
  pr.priority,
  pr.created_by,
  pr.updated_by,
  pr.submitted_at,
  pr.created_at,
  pr.updated_at,
  COALESCE(NULLIF(pr.vendor_name_manual, ''), pr.vendor_name) AS effective_vendor_name,
  COALESCE(NULLIF(pr.vendor_name_manual_norm, ''), pr.vendor_name_norm) AS effective_vendor_name_norm,
  p.name AS assigned_to_name,
  p.email AS assigned_to_email,
  pr.paid_notification_sent_at,
  pr.paid_notification_sent_by,
  p.avatar_url AS assigned_to_avatar_url,
  pr.melio_forwarded_at,
  pr.melio_forwarded_by
FROM public.payment_requests pr
LEFT JOIN public.profiles p ON p.id = pr.assigned_to;

ALTER TABLE public.payment_request_activity
  DROP CONSTRAINT IF EXISTS payment_request_activity_activity_type_check;

ALTER TABLE public.payment_request_activity
  ADD CONSTRAINT payment_request_activity_activity_type_check
  CHECK (activity_type = ANY (ARRAY[
    'submitted',
    'status_changed',
    'assignment_changed',
    'priority_changed',
    'payment_type_changed',
    'completed_changed',
    'note_added',
    'file_opened',
    'file_uploaded',
    'notification_sent',
    'forwarded_to_melio',
    'updated'
  ]::text[]));

-- 20260807000000_ad_platform_direct_api.sql
-- Direct-API migration: per-platform connections straight to Google Ads,
-- Meta Ads, TikTok Ads, and GA4, replacing the Supermetrics middleman
-- (which never went live — zero rows). NOTE: this block intentionally runs
-- AFTER the 20260716000000 supermetrics block above and drops what it
-- created; that ordering mirrors the migration timeline.

create table if not exists public.ad_platform_connections (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  platform text not null check (platform in ('google_ads', 'meta_ads', 'tiktok_ads', 'ga4')),
  display_name text,
  is_active boolean not null default true,
  sync_enabled boolean not null default false,
  days_back integer not null default 30,

  access_token text,
  refresh_token text,
  token_expires_at timestamptz,

  google_customer_id text,
  google_login_customer_id text,
  ga4_property_id text,
  meta_ad_account_id text,
  tiktok_advertiser_id text,

  last_tested_at timestamptz,
  last_test_status text,
  last_test_success boolean,
  last_test_error text,

  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);

-- No uniqueness constraint on (company, platform, account): the OAuth
-- callback inserts a fresh row per "Connect" click (account id is filled in
-- afterward by the admin, once, via the Integrations UI), and a company may
-- legitimately run more than one account per platform. Stale/duplicate rows
-- are an admin cleanup (Remove button), not a DB-level conflict.
create index if not exists idx_ad_platform_connections_company_platform
  on public.ad_platform_connections (company_entity_id, platform);

-- Temporary state table for the Google/TikTok OAuth CSRF handshake. Rows are
-- single-use and expire after 10 minutes (same pattern as
-- shopify_oauth_states). `platform` disambiguates google_ads vs ga4 (shared
-- Google OAuth client, different scope) and selects the TikTok vs Google
-- branch in the callback.
create table if not exists public.ad_platform_oauth_states (
  nonce             text primary key,
  company_entity_id uuid not null references public.entities(id),
  user_id           uuid not null references auth.users(id),
  platform          text not null check (platform in ('google_ads', 'ga4', 'tiktok_ads')),
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null default (now() + interval '10 minutes')
);

alter table public.ad_platform_oauth_states enable row level security;
-- Only service role can read/write (callback uses service role key) —
-- no anon or authenticated policies needed, matching shopify_oauth_states.

alter table public.ad_platform_connections enable row level security;

drop policy if exists ad_platform_connections_active_select on public.ad_platform_connections;
create policy ad_platform_connections_active_select
  on public.ad_platform_connections for select
  to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists ad_platform_connections_admin_write on public.ad_platform_connections;
create policy ad_platform_connections_admin_write
  on public.ad_platform_connections for all
  to authenticated
  using (company_entity_id = public.active_company_id() and public.is_admin_user())
  with check (company_entity_id = public.active_company_id() and public.is_admin_user());

drop trigger if exists stamp_created_by on public.ad_platform_connections;
create trigger stamp_created_by
  before insert on public.ad_platform_connections
  for each row execute function public.stamp_created_by();

-- marketing_kpis_daily now points at ad_platform_connections. Table itself
-- (created by 20260716000000_supermetrics_kpis.sql) is kept — only its
-- connection FK and default source change. Detach any rows still pointing
-- at supermetrics_connections (demo_seed placeholders) or the FK add fails.
update public.marketing_kpis_daily set connection_id = null
  where connection_id is not null
    and not exists (select 1 from public.ad_platform_connections c
                    where c.id = marketing_kpis_daily.connection_id);

alter table public.marketing_kpis_daily
  drop constraint if exists marketing_kpis_daily_connection_id_fkey;
alter table public.marketing_kpis_daily
  add constraint marketing_kpis_daily_connection_id_fkey
  foreign key (connection_id) references public.ad_platform_connections(id) on delete set null;
alter table public.marketing_kpis_daily
  alter column source drop default;
alter table public.marketing_kpis_daily
  alter column source set default 'google_ads_api';

drop table if exists public.supermetrics_connections cascade;

alter table public.sync_jobs drop constraint if exists sync_jobs_job_type_check;
alter table public.sync_jobs add constraint sync_jobs_job_type_check
  check (job_type in (
    'test_connection', 'history_import', 'incremental_sales',
    'inventory_snapshot', 'catalog_sync', 'payouts_sync', 'draft_orders_sync',
    'google_ads_kpis', 'meta_ads_kpis', 'tiktok_ads_kpis', 'ga4_kpis'
  ));

-- ============================================================
-- 20260807120000_tiktok_live_schedule.sql
-- TikTok Live schedule/claim board (/v2/live-schedule.html).
-- One live at a time company-wide via the unique index on
-- (company_entity_id, slot_start); finalize links the auto-created
-- payment_requests row. See the migration file for the full rationale.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.live_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_entity_id uuid REFERENCES public.entities(id),

  slot_start timestamptz NOT NULL,
  live_location text,
  notes text,

  claimed_by uuid NOT NULL REFERENCES public.profiles(id),
  status text NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'finalized')),

  -- Close-out (finalize) fields
  gross_sales numeric(14,2),
  commission_rate numeric(6,4) NOT NULL DEFAULT 0.03,
  commission_amount numeric(14,2),
  payee_name text,
  payment_request_id uuid REFERENCES public.payment_requests(id) ON DELETE SET NULL,
  finalized_at timestamptz,

  created_by uuid REFERENCES public.profiles(id),
  updated_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One live at a time, company-wide (see header note about loosening later).
CREATE UNIQUE INDEX IF NOT EXISTS live_sessions_company_slot_key
  ON public.live_sessions (company_entity_id, slot_start);

CREATE INDEX IF NOT EXISTS live_sessions_claimed_by_idx
  ON public.live_sessions (claimed_by);
CREATE INDEX IF NOT EXISTS live_sessions_company_status_idx
  ON public.live_sessions (company_entity_id, status);

-- Enriched view for the board UI (claimer name/email/avatar).
CREATE OR REPLACE VIEW public.live_sessions_v
WITH (security_invoker = true) AS
SELECT
  ls.*,
  claimer.name AS claimed_by_name,
  claimer.email AS claimed_by_email,
  claimer.avatar_url AS claimed_by_avatar_url
FROM public.live_sessions ls
LEFT JOIN public.profiles claimer ON claimer.id = ls.claimed_by;

-- ── RLS ──────────────────────────────────────────────────────
ALTER TABLE public.live_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "live_sessions_active_select" ON public.live_sessions;
DROP POLICY IF EXISTS "live_sessions_active_insert" ON public.live_sessions;
DROP POLICY IF EXISTS "live_sessions_active_update" ON public.live_sessions;
DROP POLICY IF EXISTS "live_sessions_active_delete" ON public.live_sessions;

CREATE POLICY "live_sessions_active_select" ON public.live_sessions
  FOR SELECT USING (company_entity_id = active_company_id());

-- Claim your own slot; admins may also assign a slot to someone else
-- (the sheet's "Assigned to / Claimed by" column).
CREATE POLICY "live_sessions_active_insert" ON public.live_sessions
  FOR INSERT WITH CHECK (
    company_entity_id = active_company_id()
    AND (claimed_by = auth.uid() OR is_admin_user())
  );

CREATE POLICY "live_sessions_active_update" ON public.live_sessions
  FOR UPDATE
  USING (
    company_entity_id = active_company_id()
    AND (claimed_by = auth.uid() OR is_admin_user())
  )
  WITH CHECK (company_entity_id = active_company_id());

-- Unclaim: claimer while still 'claimed'; admins can release anything.
CREATE POLICY "live_sessions_active_delete" ON public.live_sessions
  FOR DELETE USING (
    company_entity_id = active_company_id()
    AND ((claimed_by = auth.uid() AND status = 'claimed') OR is_admin_user())
  );

-- Attribution + company-scoping safety nets (same pattern as every
-- other table — see stamp_created_by / stamp_company_entity_id).
DROP TRIGGER IF EXISTS stamp_created_by ON public.live_sessions;
CREATE TRIGGER stamp_created_by BEFORE INSERT ON public.live_sessions
  FOR EACH ROW EXECUTE FUNCTION public.stamp_created_by();

SELECT public.attach_stamp_company_entity_id_triggers();

-- ============================================================
-- 20260807150000_live_schedule_payroll_payout.sql
-- Live hosts are W-2: payouts file as 'payroll_payment' and pay
-- $25/hour per slot on top of the 3% commission. See migration file.
-- ============================================================

alter table public.payment_requests
  drop constraint if exists payment_requests_request_type_check;

alter table public.payment_requests
  add constraint payment_requests_request_type_check
  check (request_type in (
    'invoice_vendor_payment',
    'inventory_deposit',
    'inventory_balance',
    'inventory_freight',
    'employee_reimbursement',
    'customer_refund',
    'payroll_payment'
  ));

alter table public.live_sessions
  add column if not exists hourly_rate numeric(8,2) not null default 25.00;

alter table public.live_sessions
  add column if not exists payout_total numeric(14,2);

-- live_sessions_v is `select ls.*` so the new columns should flow through,
-- but a view's column list is frozen at creation — and since ls.* places
-- the new columns BEFORE the claimer fields, create-or-replace would fail
-- (it only allows appending at the end). Drop and recreate.
drop view if exists public.live_sessions_v;
create view public.live_sessions_v
with (security_invoker = true) as
select
  ls.*,
  claimer.name as claimed_by_name,
  claimer.email as claimed_by_email,
  claimer.avatar_url as claimed_by_avatar_url
from public.live_sessions ls
left join public.profiles claimer on claimer.id = ls.claimed_by;

-- ============================================================
-- 20260810120000_org_calendar.sql
-- Organization Calendar V1: calendar_events (manual events, RLS) +
-- calendar_events_v (security_invoker UNION projection over launches,
-- campaign sends, task/mail/AP due dates, PO ship/arrival, paydays,
-- live slots). See migration file + docs/ops/org-calendar.md.
-- ============================================================

-- =============================================================================
-- Organization Calendar (V1 foundation)
--
-- Hybrid architecture (see docs/ops/org-calendar.md):
--   1. calendar_events — a real table for MANUAL events only (meetings,
--      holidays, deadlines, milestones). Manual events are the only dates
--      with no other system of record.
--   2. calendar_events_v — a security_invoker UNION ALL view that projects
--      system-generated dates from their source tables into one standard
--      event contract. Sources stay authoritative; nothing is copied.
--
-- Security model: because the view is security_invoker, every branch runs
-- under the caller's own RLS. A member-tier user gets no po_headers or
-- payment_requests rows, a non-finance user gets no payroll rows, private
-- launch_tasks stay private — with zero calendar-specific ACL code. The
-- calendar can never show more than the source tool does.
--
-- Query contract: clients MUST range-bound on start_on
--   (.gte('start_on', from).lte('start_on', to)); the date predicate pushes
-- down into each UNION branch and hits the indexes created below.
-- =============================================================================

-- ── 1. Manual events table ──────────────────────────────────────────────────

create table if not exists public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id),
  title text not null,
  description text,
  -- Manual taxonomy only; system events get their type from the view.
  event_type text not null default 'company_event'
    check (event_type in ('company_event', 'meeting', 'holiday', 'deadline', 'milestone')),
  start_on date not null,
  end_on date,                -- inclusive; null = single-day event
  start_time time,            -- null = all-day
  location text,
  url text,                   -- optional external link (agenda doc, zoom, …)
  -- company  = every active member of the company
  -- finance  = AP-manager tier (admin membership or finance/admin/exec dept)
  -- private  = creator only
  visibility text not null default 'company'
    check (visibility in ('company', 'finance', 'private')),
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_events_range_check check (end_on is null or end_on >= start_on)
);

create index if not exists calendar_events_company_start_idx
  on public.calendar_events (company_entity_id, start_on);
-- Multi-day events are found by their end date too.
create index if not exists calendar_events_company_end_idx
  on public.calendar_events (company_entity_id, end_on)
  where end_on is not null;

alter table public.calendar_events enable row level security;

drop policy if exists calendar_events_active_select on public.calendar_events;
create policy calendar_events_active_select on public.calendar_events
  for select using (
    company_entity_id = active_company_id()
    and (
      visibility = 'company'
      or (visibility = 'finance' and current_user_can_manage_payment_requests())
      or (visibility = 'private' and created_by = auth.uid())
    )
  );

-- Any active company member may create events (stamp triggers fill
-- company_entity_id / created_by before the WITH CHECK runs).
drop policy if exists calendar_events_active_insert on public.calendar_events;
create policy calendar_events_active_insert on public.calendar_events
  for insert with check (company_entity_id = active_company_id());

drop policy if exists calendar_events_active_update on public.calendar_events;
create policy calendar_events_active_update on public.calendar_events
  for update using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_admin_user())
  )
  with check (company_entity_id = active_company_id());

drop policy if exists calendar_events_active_delete on public.calendar_events;
create policy calendar_events_active_delete on public.calendar_events
  for delete using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_admin_user())
  );

-- updated_at maintenance (same shape as product_tracker_updated_at).
create or replace function public.calendar_events_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists calendar_events_touch_updated_at on public.calendar_events;
create trigger calendar_events_touch_updated_at
  before update on public.calendar_events
  for each row execute function public.calendar_events_touch_updated_at();

-- Attribution + company-scoping safety nets (standard pattern).
drop trigger if exists stamp_created_by on public.calendar_events;
create trigger stamp_created_by before insert on public.calendar_events
  for each row execute function public.stamp_created_by();

select public.attach_stamp_company_entity_id_triggers();

-- ── 2. Source-date indexes for the projection branches ──────────────────────
-- (po_headers.order_date is already indexed; live_sessions has the unique
--  (company_entity_id, slot_start) index.)

create index if not exists launch_calendar_company_launch_date_idx
  on public.launch_calendar (company_entity_id, launch_date);
create index if not exists launch_channel_items_company_sched_idx
  on public.launch_channel_items (company_entity_id, scheduled_date);
create index if not exists launch_tasks_company_due_idx
  on public.launch_tasks (company_entity_id, due_date)
  where due_date is not null;
create index if not exists po_headers_company_ship_idx
  on public.po_headers (company_entity_id, req_ship_date)
  where req_ship_date is not null;
create index if not exists po_headers_company_arrival_idx
  on public.po_headers (company_entity_id, expected_arrival_date)
  where expected_arrival_date is not null;
create index if not exists payment_requests_company_due_idx
  on public.payment_requests (company_entity_id, due_date)
  where due_date is not null;
create index if not exists payroll_import_batches_company_check_idx
  on public.payroll_import_batches (company_entity_id, check_date)
  where check_date is not null;
create index if not exists mail_items_company_due_idx
  on public.mail_items (company_entity_id, due_date)
  where due_date is not null;

-- ── 3. The organization calendar projection ─────────────────────────────────
--
-- One row per calendar-worthy date. Standard contract (every branch must
-- emit every column, same order, same types):
--   event_id     text   '<source_type>:<uuid>' — stable + unique
--   source_type  text   manual | launch | launch_channel_item | launch_task
--                       | po | payment_request | payroll_batch
--                       | live_session | mail_item
--   source_id    uuid   PK of the source row
--   event_type   text   taxonomy leaf (launch, payment_due, po_arrival, …)
--   category     text   product | supply_chain | finance | people
--                       | operations | company
--   title/detail text
--   start_on     date   the calendar day (range queries bind on this)
--   end_on       date   inclusive; null = single-day
--   start_time   time   null = all-day
--   all_day      bool
--   status       text   source status verbatim
--   amount       numeric only where source RLS already gates it (AP due)
--   owner_id     uuid   assignee / claimer / creator where meaningful
--   url          text   deep link into the source tool
--   source_label text
--   company_entity_id uuid
--
-- Timezone note: all-day sources are plain `date` columns, projected as-is.
-- The one timed source (live_sessions.slot_start, timestamptz UTC) is
-- rendered in Pacific time — the anchor zone the live slot grid is designed
-- around. If a company ever needs a different home zone, swap the constant
-- for an entities.meta lookup here (single point of change).

drop view if exists public.calendar_events_v;
create view public.calendar_events_v
with (security_invoker = true) as

-- Manual events -------------------------------------------------------------
select
  'manual:' || ce.id::text                       as event_id,
  'manual'                                       as source_type,
  ce.id                                          as source_id,
  ce.event_type                                  as event_type,
  case ce.event_type
    when 'deadline'  then 'finance'
    when 'milestone' then 'operations'
    else 'company'
  end                                            as category,
  ce.title                                       as title,
  coalesce(ce.description, ce.location)          as detail,
  ce.start_on                                    as start_on,
  ce.end_on                                      as end_on,
  ce.start_time                                  as start_time,
  (ce.start_time is null)                        as all_day,
  ce.visibility                                  as status,
  null::numeric                                  as amount,
  ce.created_by                                  as owner_id,
  ce.url                                         as url,
  'Org Calendar'                                 as source_label,
  ce.company_entity_id                           as company_entity_id
from public.calendar_events ce

union all

-- Product launches ----------------------------------------------------------
select
  'launch:' || lc.id::text,
  'launch',
  lc.id,
  'launch',
  'product',
  lc.title,
  nullif(concat_ws(' · ', nullif(lc.launch_type, ''), nullif(lc.designer, '')), ''),
  lc.launch_date,
  null::date,
  nullif(lc.launch_time, '00:00:00'::time),
  (lc.launch_time is null or lc.launch_time = '00:00:00'::time),
  lc.status,
  null::numeric,
  lc.created_by,
  '/v2/launch-calendar.html?launch=' || lc.id::text,
  'Launch Workbench',
  lc.company_entity_id
from public.launch_calendar lc
where lc.launch_date is not null

union all

-- Campaign sends (email/SMS initiatives) ------------------------------------
select
  'campaign:' || ci.id::text,
  'launch_channel_item',
  ci.id,
  'campaign_send',
  'product',
  coalesce(nullif(ci.item_title, ''), initcap(coalesce(ci.channel, 'campaign')) || ' send'),
  nullif(concat_ws(' · ', upper(nullif(ci.channel, '')), lc.title), ''),
  ci.scheduled_date,
  null::date,
  nullif(ci.scheduled_time, '00:00:00'::time),
  (ci.scheduled_time is null or ci.scheduled_time = '00:00:00'::time),
  ci.status,
  null::numeric,
  null::uuid,
  case when ci.launch_id is null then '/v2/launch-calendar.html'
       else '/v2/launch-calendar.html?launch=' || ci.launch_id::text end,
  'Launch Workbench',
  ci.company_entity_id
from public.launch_channel_items ci
left join public.launch_calendar lc on lc.id = ci.launch_id
where ci.scheduled_date is not null

union all

-- Open task deadlines (RLS already hides other users' private tasks) --------
select
  'task:' || t.id::text,
  'launch_task',
  t.id,
  'task_due',
  'operations',
  t.task_title,
  nullif(concat_ws(' · ', nullif(t.assigned_to_name, ''), lc.title), ''),
  t.due_date,
  null::date,
  null::time,
  true,
  t.status,
  null::numeric,
  t.assigned_to_user_id,
  '/v2/tasks.html',
  'Task Manager',
  t.company_entity_id
from public.launch_tasks t
left join public.launch_calendar lc on lc.id = t.launch_id
where t.due_date is not null
  and t.status is distinct from 'done'

union all

-- PO requested ship dates (active POs; RLS: admins + creator only) ----------
select
  'po_ship:' || ph.id::text,
  'po',
  ph.id,
  'po_ship',
  'supply_chain',
  ph.po_name,
  nullif(concat_ws(' · ', f.factory_name, 'Requested ship'), ''),
  ph.req_ship_date,
  null::date,
  null::time,
  true,
  ph.status,
  null::numeric,
  null::uuid,
  '/v2/po-builder.html?po_id=' || ph.id::text,
  'PO Builder',
  ph.company_entity_id
from public.po_headers ph
left join public.factories f on f.id = ph.factory_id
where ph.req_ship_date is not null
  and ph.status not in ('Draft', 'Cancelled')

union all

-- PO expected arrivals ------------------------------------------------------
select
  'po_arrival:' || ph.id::text,
  'po',
  ph.id,
  'po_arrival',
  'supply_chain',
  ph.po_name,
  nullif(concat_ws(' · ', f.factory_name, 'Expected arrival'), ''),
  ph.expected_arrival_date,
  null::date,
  null::time,
  true,
  ph.status,
  null::numeric,
  null::uuid,
  '/v2/po-builder.html?po_id=' || ph.id::text,
  'PO Builder',
  ph.company_entity_id
from public.po_headers ph
left join public.factories f on f.id = ph.factory_id
where ph.expected_arrival_date is not null
  and ph.status not in ('Draft', 'Cancelled')

union all

-- Open vendor payments due (RLS: AP managers + own requests) ----------------
select
  'ap:' || pr.id::text,
  'payment_request',
  pr.id,
  'payment_due',
  'finance',
  coalesce(nullif(pr.vendor_name, ''), 'Payment request'),
  nullif(concat_ws(' · ',
    case when pr.invoice_number is not null and pr.invoice_number <> ''
         then 'Inv ' || pr.invoice_number end,
    nullif(pr.request_type, '')), ''),
  pr.due_date,
  null::date,
  null::time,
  true,
  coalesce(nullif(pr.workflow_status, ''), 'open'),
  pr.amount_due,
  pr.assigned_to,
  '/v2/request_manager.html',
  'Request Manager',
  pr.company_entity_id
from public.payment_requests pr
where pr.due_date is not null
  and coalesce(pr.completed, false) = false

union all

-- Paydays (RLS: admins + finance department only) ---------------------------
select
  'payroll:' || pb.id::text,
  'payroll_batch',
  pb.id,
  'payroll_payday',
  'finance',
  'Payroll payday',
  nullif(pb.batch_name, ''),
  pb.check_date,
  null::date,
  null::time,
  true,
  'scheduled',
  null::numeric,
  null::uuid,
  '/payroll.html',
  'Payroll',
  pb.company_entity_id
from public.payroll_import_batches pb
where pb.check_date is not null

union all

-- Claimed TikTok Live slots (timed; slot_start is UTC → shown in Pacific) ---
select
  'live:' || ls.id::text,
  'live_session',
  ls.id,
  'live_session',
  'operations',
  'TikTok Live — ' || coalesce(nullif(p.name, ''), nullif(ls.payee_name, ''), 'claimed slot'),
  nullif(ls.live_location, ''),
  (ls.slot_start at time zone 'America/Los_Angeles')::date,
  null::date,
  (ls.slot_start at time zone 'America/Los_Angeles')::time,
  false,
  ls.status,
  null::numeric,
  ls.claimed_by,
  '/v2/live-schedule.html',
  'Live Schedule',
  ls.company_entity_id
from public.live_sessions ls
left join public.profiles p on p.id = ls.claimed_by

union all

-- Open mailroom action deadlines --------------------------------------------
select
  'mail:' || mi.id::text,
  'mail_item',
  mi.id,
  'mail_due',
  'operations',
  mi.subject,
  nullif(concat_ws(' · ', nullif(mi.sender, ''), nullif(mi.action_needed, '')), ''),
  mi.due_date,
  null::date,
  null::time,
  true,
  mi.status,
  null::numeric,
  mi.assigned_to,
  '/v2/mailroom.html?item=' || mi.id::text,
  'Mailroom',
  mi.company_entity_id
from public.mail_items mi
where mi.due_date is not null
  and mi.status = 'open';

-- 20260810230000_marketing_mer_view.sql
-- Ledger MER view: blended paid ad spend x Shopify online net revenue per
-- company per day. See the migration file header for rationale.

create or replace view public.v_marketing_mer_daily
with (security_invoker = true) as
with spend as (
  select
    company_entity_id,
    day_date,
    sum(spend) as ad_spend,
    sum(conversions) as platform_conversions,
    sum(conversion_value) as platform_conv_value
  from public.marketing_kpis_daily
  where platform <> 'ga4'
  group by 1, 2
),
online_rev as (
  select
    s.company_entity_id,
    s.day_date,
    sum(s.total_net_sales) as online_net_sales,
    -- sales_by_day is one row per ORDER LINE (order x SKU; total_orders=1 on
    -- sale rows), so this sum counts lines, not distinct orders (~2.8 SKUs
    -- per order baseline, ~6x during sales). True order counts are not
    -- derivable from this table's grain -- named accordingly.
    sum(s.total_orders) as online_order_lines
  from public.sales_by_day s
  join public.locations l
    on l.company_entity_id = s.company_entity_id
   and l.store_type = 'online'
   -- slugify(), in SQL: lowercase, non-alphanumeric runs -> '_', trim '_'
   and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code, ''), l.location_name)), '[^a-z0-9]+', '_', 'g'), '_'), '')
       = s.location_tag
  group by 1, 2
)
select
  coalesce(sp.company_entity_id, r.company_entity_id) as company_entity_id,
  coalesce(sp.day_date, r.day_date) as day_date,
  coalesce(sp.ad_spend, 0) as ad_spend,
  coalesce(sp.platform_conversions, 0) as platform_conversions,
  coalesce(sp.platform_conv_value, 0) as platform_conv_value,
  coalesce(r.online_net_sales, 0) as online_net_sales,
  coalesce(r.online_order_lines, 0) as online_order_lines
from spend sp
full outer join online_rev r
  on r.company_entity_id = sp.company_entity_id
 and r.day_date = sp.day_date;

-- 20260811000000_meta_ad_creative_performance.sql
-- Meta ad-level performance + creative metadata (see migration header).

create table if not exists public.meta_ad_performance_daily (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid references public.ad_platform_connections(id) on delete set null,
  account_id text,
  day_date date not null,
  campaign_id text,
  campaign_name text,
  adset_id text,
  adset_name text,
  ad_id text not null,
  ad_name text,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  spend numeric(14,2) not null default 0,
  conversions numeric(14,2) not null default 0,
  conversion_value numeric(14,2) not null default 0,
  row_hash text not null unique,
  source text not null default 'meta_ads_api',
  synced_at timestamptz not null default now(),
  sync_batch_id text
);

create index if not exists idx_meta_ad_perf_co_day
  on public.meta_ad_performance_daily (company_entity_id, day_date);
create index if not exists idx_meta_ad_perf_co_ad_day
  on public.meta_ad_performance_daily (company_entity_id, ad_id, day_date);

create table if not exists public.meta_ad_creatives (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  ad_id text not null,
  account_id text,
  ad_name text,
  campaign_id text,
  adset_id text,
  effective_status text,
  creative_id text,
  thumbnail_url text,
  body text,
  title text,
  object_type text,
  synced_at timestamptz not null default now(),
  primary key (company_entity_id, ad_id)
);

alter table public.meta_ad_performance_daily enable row level security;
alter table public.meta_ad_creatives enable row level security;

drop policy if exists meta_ad_performance_daily_active_select on public.meta_ad_performance_daily;
create policy meta_ad_performance_daily_active_select
  on public.meta_ad_performance_daily for select
  to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists meta_ad_creatives_active_select on public.meta_ad_creatives;
create policy meta_ad_creatives_active_select
  on public.meta_ad_creatives for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- 20260811120000_meta_funnel_events.sql
-- Meta full-funnel columns (view_content/add_to_cart/initiate_checkout)
-- on marketing_kpis_daily + meta_ad_performance_daily. See migration header.

alter table public.marketing_kpis_daily
  add column if not exists view_content bigint,
  add column if not exists add_to_cart bigint,
  add column if not exists initiate_checkout bigint;

alter table public.meta_ad_performance_daily
  add column if not exists view_content bigint,
  add column if not exists add_to_cart bigint,
  add column if not exists initiate_checkout bigint;

-- 20260812000000_meta_organic_insights.sql
-- Organic Instagram + Facebook Page insights. See migration header.

alter table public.ad_platform_connections
  add column if not exists facebook_page_id text,
  add column if not exists instagram_business_account_id text;

create table if not exists public.instagram_media_insights (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  media_id text not null,
  media_type text,
  caption text,
  permalink text,
  thumbnail_url text,
  posted_at timestamptz,
  views bigint,
  reach bigint,
  likes bigint,
  comments bigint,
  shares bigint,
  saved bigint,
  synced_at timestamptz not null default now(),
  primary key (company_entity_id, media_id)
);

create index if not exists idx_ig_media_insights_co_posted
  on public.instagram_media_insights (company_entity_id, posted_at desc);

create table if not exists public.facebook_page_insights_daily (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  day_date date not null,
  page_impressions bigint,
  page_reach bigint,
  page_engaged_users bigint,
  page_post_engagements bigint,
  page_fan_count bigint,
  row_hash text not null unique,
  synced_at timestamptz not null default now()
);

create index if not exists idx_fb_page_insights_co_day
  on public.facebook_page_insights_daily (company_entity_id, day_date);

alter table public.instagram_media_insights enable row level security;
alter table public.facebook_page_insights_daily enable row level security;

drop policy if exists instagram_media_insights_active_select on public.instagram_media_insights;
create policy instagram_media_insights_active_select
  on public.instagram_media_insights for select
  to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists facebook_page_insights_daily_active_select on public.facebook_page_insights_daily;
create policy facebook_page_insights_daily_active_select
  on public.facebook_page_insights_daily for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- ============================================================
-- 20260812000000_product_sample_tracker_links.sql
-- Many-to-many sample <-> pipeline item links (a sample can now
-- attach to more than one product_tracker row)
-- ============================================================

create table if not exists public.product_sample_tracker_links (
  id                 uuid primary key default gen_random_uuid(),
  company_entity_id  uuid,
  sample_id          uuid not null references public.product_samples(id) on delete cascade,
  tracker_id         uuid not null references public.product_tracker(id) on delete cascade,
  created_by         uuid references public.profiles(id),
  created_at         timestamptz not null default now(),
  unique (sample_id, tracker_id)
);

create index if not exists product_sample_tracker_links_sample_idx  on public.product_sample_tracker_links (sample_id);
create index if not exists product_sample_tracker_links_tracker_idx on public.product_sample_tracker_links (tracker_id);

insert into public.product_sample_tracker_links (company_entity_id, sample_id, tracker_id)
select s.company_entity_id, s.id, s.tracker_id
from public.product_samples s
where s.tracker_id is not null
on conflict (sample_id, tracker_id) do nothing;

drop trigger if exists stamp_created_by on public.product_sample_tracker_links;
create trigger stamp_created_by before insert on public.product_sample_tracker_links
  for each row execute function public.stamp_created_by();

select public.attach_stamp_company_entity_id_triggers();

alter table public.product_sample_tracker_links enable row level security;
revoke all on public.product_sample_tracker_links from anon;

drop policy if exists product_sample_tracker_links_active_select on public.product_sample_tracker_links;
create policy product_sample_tracker_links_active_select on public.product_sample_tracker_links
  for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists product_sample_tracker_links_active_write on public.product_sample_tracker_links;
create policy product_sample_tracker_links_active_write on public.product_sample_tracker_links
  for all to authenticated
  using      (company_entity_id = public.active_company_id() and public.po_builder_can_write())
  with check (company_entity_id = public.active_company_id() and public.po_builder_can_write());

-- 20260812120000_redo_returns_integration.sql
-- Redo returns integration, phase 1: webhook-driven ingestion of Redo return
-- data (refund / exchange / store-credit dollar amounts) so the BI-vs-Shopify
-- variance noted in docs/ops/bugs.md ("Redo exchange/store-credit returns
-- with $0 refund subtotals") can be reconciled against real numbers instead
-- of inferred from Shopify's own refund records, which only ever see the
-- `refund` slice of a Redo return -- exchanges and store credit settle
-- entirely inside Redo.
--
-- Ingestion is push-based: Redo's "Return event" webhook POSTs the full
-- return object (same shape as GET /returns/{id}) on every status change,
-- delivered in order per return, retried on non-2xx. That's simpler and
-- more current than polling, so there is no GitHub Action here -- the
-- redo-webhook edge function (deployed separately, see
-- docs/ops/redo-integration.md) is the entire pipeline.

-- redo_connections: one row per company. api_secret is the REDO_API_SECRET
-- (Bearer token Redo issues for calling api.getredo.com -- not used by the
-- webhook path itself, kept for a future GET /returns/{id} backfill/verify
-- script). webhook_secret is generated by SILO and pasted into Redo's
-- per-store webhook config; the edge function checks incoming
-- `Authorization: Bearer <webhook_secret>` against this column to confirm
-- the request actually came from that company's Redo store.
create table if not exists public.redo_connections (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  display_name text,
  is_active boolean not null default true,

  api_secret text,
  webhook_secret text,

  last_event_at timestamptz,
  last_event_type text,

  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);

-- One Redo store account per company (unlike ad_platform_connections, which
-- allows multiple ad accounts per platform) -- Redo's API secret already
-- scopes to a single store, so a second row would just be a duplicate.
create unique index if not exists idx_redo_connections_company
  on public.redo_connections (company_entity_id);

alter table public.redo_connections enable row level security;
revoke all on public.redo_connections from anon;

drop policy if exists redo_connections_active_select on public.redo_connections;
create policy redo_connections_active_select
  on public.redo_connections for select
  to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists redo_connections_admin_write on public.redo_connections;
create policy redo_connections_admin_write
  on public.redo_connections for all
  to authenticated
  using (company_entity_id = public.active_company_id() and public.is_admin_user())
  with check (company_entity_id = public.active_company_id() and public.is_admin_user());

drop trigger if exists stamp_created_by on public.redo_connections;
create trigger stamp_created_by
  before insert on public.redo_connections
  for each row execute function public.stamp_created_by();

-- redo_returns: one row per Redo return, upserted on every webhook event for
-- that return's lifetime (open -> ... -> complete/rejected/deleted). `raw`
-- keeps the full payload from the latest event so fields not yet
-- columnized (line items, shipment tracking, tags, notes) aren't lost.
create table if not exists public.redo_returns (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  redo_return_id text not null,
  redo_order_id text,
  shopify_order_name text,
  shopify_order_id text,

  return_type text,
  status text,
  compensation_methods text[] not null default '{}',

  refund_amount numeric(12,2) not null default 0,
  exchange_amount numeric(12,2) not null default 0,
  store_credit_amount numeric(12,2) not null default 0,
  charge_amount numeric(12,2) not null default 0,
  shipping_fee_amount numeric(12,2) not null default 0,
  currency text not null default 'USD',

  last_event_type text,
  redo_created_at timestamptz,
  redo_updated_at timestamptz,
  raw jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_redo_returns_company_return
  on public.redo_returns (company_entity_id, redo_return_id);
create index if not exists idx_redo_returns_company_order_name
  on public.redo_returns (company_entity_id, shopify_order_name);
create index if not exists idx_redo_returns_company_shopify_order
  on public.redo_returns (company_entity_id, shopify_order_id);
create index if not exists idx_redo_returns_company_status
  on public.redo_returns (company_entity_id, status);

alter table public.redo_returns enable row level security;
revoke all on public.redo_returns from anon;

-- Read-only to the app: only the service-role webhook edge function writes
-- this table (same trust model as marketing_kpis_daily / ad_platform sync
-- writes -- no authenticated insert/update/delete policy).
drop policy if exists redo_returns_active_select on public.redo_returns;
create policy redo_returns_active_select
  on public.redo_returns for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- 20260812130000_redo_return_items.sql
-- Redo returns integration, phase 2: parse the per-item detail that phase 1
-- (20260812120000_redo_returns_integration.sql) left in redo_returns.raw --
-- SKU, return reason, grade/outcome, and exchange item detail are exactly
-- the fields a returns-analytics view needs (top return reasons, which SKUs
-- come back most) and none of it was queryable without picking apart jsonb.
-- Also promotes the returning customer's email/name onto redo_returns
-- itself (single value per return, unlike items -- no child table needed).

alter table public.redo_returns
  add column if not exists customer_email text,
  add column if not exists customer_name text;

create index if not exists idx_redo_returns_company_customer_email
  on public.redo_returns (company_entity_id, customer_email);

-- One row per Redo return line item. Delete+reinsert per return on every
-- webhook event (see redo-webhook), not upserted item-by-item, so removed
-- items don't linger -- return items are set once at creation and rarely
-- change count afterward, so this is cheap and always exactly matches the
-- latest event's item list.
create table if not exists public.redo_return_items (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  return_id uuid not null references public.redo_returns(id) on delete cascade,

  redo_item_id text not null,
  sku text,
  upc text,
  product_id text,
  variant_id text,
  product_name text,
  variant_name text,

  quantity integer,
  status text,
  reason text,
  reason_code text,
  reasons text[] not null default '{}',
  reason_codes text[] not null default '{}',
  customer_comment text,
  grade text,
  outcome text,
  green_return boolean not null default false,

  refund_amount numeric(12,2),
  refund_type text,
  product_value numeric(12,2),

  is_exchange boolean not null default false,
  exchange_product_name text,
  exchange_variant_name text,
  exchange_quantity integer,

  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_redo_return_items_return_item
  on public.redo_return_items (return_id, redo_item_id);
create index if not exists idx_redo_return_items_company_sku
  on public.redo_return_items (company_entity_id, sku);
create index if not exists idx_redo_return_items_company_reason_code
  on public.redo_return_items (company_entity_id, reason_code);

alter table public.redo_return_items enable row level security;
revoke all on public.redo_return_items from anon;

-- Read-only to the app, same trust model as redo_returns -- only the
-- service-role webhook edge function writes this table.
drop policy if exists redo_return_items_active_select on public.redo_return_items;
create policy redo_return_items_active_select
  on public.redo_return_items for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- 20260813180000_silo_chat_readonly_query.sql
create or replace function public.chat_run_readonly_query(query text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  result jsonb;
  trimmed text := trim(query);
begin
  if trimmed !~* '^(select|with)\s' then
    raise exception 'Only a single SELECT or WITH (read-only) statement is allowed';
  end if;
  if trimmed ~ ';' then
    raise exception 'Statement must not contain a semicolon (single statement only)';
  end if;

  set local statement_timeout = '10s';

  execute format(
    'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) user_query limit 500) t',
    trimmed
  ) into result;

  return result;
end;
$$;

revoke all on function public.chat_run_readonly_query(text) from public, anon;
grant execute on function public.chat_run_readonly_query(text) to authenticated;

-- 20260813210000_silo_chat_notes.sql
create table if not exists public.silo_chat_notes (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id),
  note text not null check (length(trim(note)) > 0),
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists silo_chat_notes_company_created_idx
  on public.silo_chat_notes (company_entity_id, created_at);

alter table public.silo_chat_notes enable row level security;

drop policy if exists silo_chat_notes_active_select on public.silo_chat_notes;
create policy silo_chat_notes_active_select on public.silo_chat_notes
  for select using (company_entity_id = active_company_id());

drop policy if exists silo_chat_notes_exec_insert on public.silo_chat_notes;
create policy silo_chat_notes_exec_insert on public.silo_chat_notes
  for insert with check (
    company_entity_id = active_company_id()
    and is_exec_or_owner()
  );

drop policy if exists silo_chat_notes_exec_delete on public.silo_chat_notes;
create policy silo_chat_notes_exec_delete on public.silo_chat_notes
  for delete using (
    company_entity_id = active_company_id()
    and is_exec_or_owner()
  );

drop trigger if exists stamp_created_by on public.silo_chat_notes;
create trigger stamp_created_by before insert on public.silo_chat_notes
  for each row execute function public.stamp_created_by();

select public.attach_stamp_company_entity_id_triggers();

drop view if exists public.silo_chat_notes_v;
create view public.silo_chat_notes_v
with (security_invoker = true) as
select
  n.id,
  n.note,
  n.created_at,
  n.created_by,
  p.name as created_by_name,
  n.company_entity_id
from public.silo_chat_notes n
left join public.profiles p on p.id = n.created_by;

revoke all on public.silo_chat_notes from anon;
revoke all on public.silo_chat_notes_v from anon;
grant select, insert, delete on public.silo_chat_notes to authenticated;
grant select on public.silo_chat_notes_v to authenticated;

-- 20260813220000_silo_chat_notes_category.sql
alter table public.silo_chat_notes
  add column if not exists category text not null default 'general'
  check (category in ('general', 'brand'));

drop view if exists public.silo_chat_notes_v;
create view public.silo_chat_notes_v
with (security_invoker = true) as
select
  n.id,
  n.note,
  n.category,
  n.created_at,
  n.created_by,
  p.name as created_by_name,
  n.company_entity_id
from public.silo_chat_notes n
left join public.profiles p on p.id = n.created_by;

grant select on public.silo_chat_notes_v to authenticated;

insert into public.silo_chat_notes (company_entity_id, note, category, created_by)
select
  '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid,
  seed.note,
  'brand',
  (select id from public.profiles where email = 'blake@baseballism.com')
from (values
  ('Baseballism is a baseball lifestyle apparel brand -- vintage/retro-inspired designs and MLB-licensed product (Ken Griffey Jr., Babe Ruth, Roberto Clemente, Cubs, Dodgers, and others) built for people who live baseball on and off the field, not just players. Tagline: "The Original Baseball Lifestyle Brand. Built For Ballplayers, Worn By All."'),
  ('Brand personality is nostalgic and rooted in the game''s history, but playful and pun-driven rather than corporate -- collection names like "Bat Bros," "Money Ball," "Hardball Hunter," and "Doubles and Bubbles" are typical, and holidays get a baseball spin (Valentine''s -> "For Love of the Game"). Comfortable crossing into pop culture (Sonic the Hedgehog, Fortnite collabs) without losing the baseball-first identity.'),
  ('Retail footprint includes a flagship barn store on the actual Field of Dreams Movie Site in Dyersville, Iowa (Universal-licensed) -- a defining piece of brand identity, not just another wholesale account.'),
  ('Merch calendar leans on family/community moments (Father''s/Mother''s Day, Back to School, Toddler/Youth lines) alongside signature promo events (Anniversary Sale, "6432 Day").'),
  ('Voice: warm and knowledgeable, like someone who''s actually into baseball -- not generic-corporate. The playful/pun energy belongs to product and marketing copy, not to a data answer -- when answering a data question, keep the personality as tone, not as bits: lead with the number, stay direct, and only lean into the brand''s playfulness if the user is literally asking for campaign name ideas or marketing copy.')
) as seed(note)
where exists (select 1 from public.entities where id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid)
  and not exists (
    select 1 from public.silo_chat_notes
    where company_entity_id = '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7'::uuid
      and category = 'brand'
  );

-- 20260813230000_silo_chat_managers.sql
create table if not exists public.silo_chat_managers (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id),
  user_id uuid not null references public.profiles(id),
  granted_by uuid references public.profiles(id) default auth.uid(),
  granted_at timestamptz not null default now(),
  unique (company_entity_id, user_id)
);

alter table public.silo_chat_managers enable row level security;

drop policy if exists silo_chat_managers_select on public.silo_chat_managers;
create policy silo_chat_managers_select on public.silo_chat_managers
  for select using (
    company_entity_id = active_company_id()
    and (is_exec_or_owner() or user_id = auth.uid())
  );

drop policy if exists silo_chat_managers_exec_insert on public.silo_chat_managers;
create policy silo_chat_managers_exec_insert on public.silo_chat_managers
  for insert with check (
    company_entity_id = active_company_id()
    and is_exec_or_owner()
  );

drop policy if exists silo_chat_managers_exec_delete on public.silo_chat_managers;
create policy silo_chat_managers_exec_delete on public.silo_chat_managers
  for delete using (
    company_entity_id = active_company_id()
    and is_exec_or_owner()
  );

select public.attach_stamp_company_entity_id_triggers();

create or replace function public.can_manage_silo_notes()
returns boolean
language sql
stable security definer
set search_path = public
as $$
  select public.is_exec_or_owner()
    or exists (
      select 1 from public.silo_chat_managers m
      where m.user_id = auth.uid()
        and m.company_entity_id = public.active_company_id()
    );
$$;

revoke all on function public.can_manage_silo_notes() from public, anon;
grant execute on function public.can_manage_silo_notes() to authenticated, service_role;

drop policy if exists silo_chat_notes_exec_insert on public.silo_chat_notes;
create policy silo_chat_notes_managers_insert on public.silo_chat_notes
  for insert with check (
    company_entity_id = active_company_id()
    and can_manage_silo_notes()
  );

drop policy if exists silo_chat_notes_exec_delete on public.silo_chat_notes;
create policy silo_chat_notes_managers_delete on public.silo_chat_notes
  for delete using (
    company_entity_id = active_company_id()
    and can_manage_silo_notes()
  );

drop view if exists public.silo_chat_managers_v;
create view public.silo_chat_managers_v
with (security_invoker = true) as
select
  m.id,
  m.user_id,
  u.name as user_name,
  u.email as user_email,
  m.granted_by,
  g.name as granted_by_name,
  m.granted_at,
  m.company_entity_id
from public.silo_chat_managers m
left join public.profiles u on u.id = m.user_id
left join public.profiles g on g.id = m.granted_by;

revoke all on public.silo_chat_managers from anon;
revoke all on public.silo_chat_managers_v from anon;
grant select, insert, delete on public.silo_chat_managers to authenticated;
grant select on public.silo_chat_managers_v to authenticated;

-- 20260814000000_lock_connection_secrets_to_admin.sql
drop policy if exists redo_connections_active_select on public.redo_connections;
create policy redo_connections_admin_select on public.redo_connections
  for select using (
    company_entity_id = active_company_id()
    and is_admin_user()
  );

drop policy if exists ad_platform_connections_active_select on public.ad_platform_connections;
create policy ad_platform_connections_admin_select on public.ad_platform_connections
  for select using (
    company_entity_id = active_company_id()
    and is_admin_user()
  );

-- ============================================================
-- 20260814130000_payment_request_activity_amount_and_removed.sql
--
-- Request Manager is gaining AP-side amount corrections and document
-- removal. Both need their own activity_type so the activity feed
-- doesn't lump them into the generic "updated" bucket.
-- ============================================================

alter table public.payment_request_activity
  drop constraint if exists payment_request_activity_activity_type_check;

alter table public.payment_request_activity
  add constraint payment_request_activity_activity_type_check
  check (activity_type = any (array[
    'submitted', 'status_changed', 'assignment_changed', 'priority_changed',
    'payment_type_changed', 'completed_changed', 'note_added', 'file_opened',
    'file_uploaded', 'file_removed', 'notification_sent', 'forwarded_to_melio',
    'updated', 'amount_changed'
  ]));

-- ============================================================
-- 20260814150000_launch_calendar_release_brief.sql
--
-- Launch Workbench is gaining a structured "release brief" so creative
-- direction, marketing story, budget, and post-launch performance live on
-- the launch itself instead of scattered notes fields nobody can find.
-- ============================================================

alter table public.launch_calendar
  add column if not exists preview_start_date date,
  add column if not exists preview_start_time time,
  add column if not exists release_pdf_url text,
  add column if not exists landing_page_url text,
  add column if not exists design_intent text,
  add column if not exists product_callouts text,
  add column if not exists marketing_angle text,
  add column if not exists audience text,
  add column if not exists special_callouts text,
  add column if not exists copy_dos text,
  add column if not exists copy_donts text,
  add column if not exists creative_dos text,
  add column if not exists creative_donts text,
  add column if not exists preview_marketing_budget numeric,
  add column if not exists post_launch_budget numeric,
  add column if not exists projected_revenue numeric,
  add column if not exists actual_preview_spend numeric,
  add column if not exists actual_post_launch_spend numeric,
  add column if not exists actual_revenue numeric,
  add column if not exists performance_comparison text,
  add column if not exists overperformed_notes text,
  add column if not exists underperformed_notes text;

-- ============================================================
-- 20260814170000_launch_calendar_audience_tags.sql
--
-- Free-text audience on the launch brief is hard for Ask SILO (or anyone)
-- to pattern-match across launches. Adds a structured, repeatable tag
-- array alongside the existing free-text audience column.
-- ============================================================

alter table public.launch_calendar
  add column if not exists audience_tags text[] not null default '{}';

create index if not exists launch_calendar_audience_tags_gin
  on public.launch_calendar using gin (audience_tags);

-- ---------------------------------------------------------------------------
-- 20260817180000_launch_calendar_approved_copy_creatives.sql
-- Approved Copy / Approved Creatives — the signed-off assets themselves,
-- separate from the do's/don'ts guardrail columns added in 20260814150000.
-- ---------------------------------------------------------------------------
alter table public.launch_calendar
  add column if not exists approved_copy      text,
  add column if not exists approved_creatives text;

-- ---------------------------------------------------------------------------
-- 20260817190000_sample_notifications.sql
-- Samples: email + Slack notification on a sample transitioning to received,
-- or a size request being set/changed. See sample-notify edge function.
-- ---------------------------------------------------------------------------
create or replace function public.notify_sample_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'received'
     and new.sample_status = 'received' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_RECEIVED', 'record', row_to_json(new))
    );
  end if;

  if new.size_requests is not null and btrim(new.size_requests) <> ''
     and (tg_op = 'INSERT' or old.size_requests is distinct from new.size_requests) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_SIZE_REQUEST', 'record', row_to_json(new))
    );
  end if;

  return new;
end;
$$;

revoke execute on function public.notify_sample_events() from public, anon;

drop trigger if exists trg_sample_notify on public.product_samples;
create trigger trg_sample_notify
  after insert or update on public.product_samples
  for each row execute function public.notify_sample_events();

-- ---------------------------------------------------------------------------
-- 20260817200000_product_samples_request_source.sql
-- Tags which flow created a sample draft, so sample-notify can phrase the
-- size-request notification correctly (catalog photo-shoot pull vs
-- pre-production sample).
-- ---------------------------------------------------------------------------
alter table public.product_samples
  add column if not exists request_source text;

-- ============================================================
-- 20260814190000_silo_chat_audit_log.sql
--
-- Ask SILO audit log: every question, the SQL it actually ran, and the
-- answer it gave, per request -- prerequisite for a feedback loop and a
-- future eval set.
-- ============================================================

create table if not exists public.silo_chat_audit_log (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id),
  created_by uuid references auth.users(id) on delete set null,
  question text not null,
  history_snapshot jsonb,
  answer text,
  queries_run text[] not null default '{}',
  tool_rounds integer,
  status text not null default 'ok' check (status in ('ok', 'error')),
  error_message text,
  model text,
  created_at timestamptz not null default now()
);

create index if not exists silo_chat_audit_log_company_created_idx
  on public.silo_chat_audit_log (company_entity_id, created_at desc);

alter table public.silo_chat_audit_log enable row level security;

drop policy if exists silo_chat_audit_log_select on public.silo_chat_audit_log;
create policy silo_chat_audit_log_select on public.silo_chat_audit_log
  for select using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  );

drop policy if exists silo_chat_audit_log_insert on public.silo_chat_audit_log;
create policy silo_chat_audit_log_insert on public.silo_chat_audit_log
  for insert with check (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or created_by is null)
  );

drop trigger if exists stamp_created_by on public.silo_chat_audit_log;
create trigger stamp_created_by before insert on public.silo_chat_audit_log
  for each row execute function public.stamp_created_by();

select public.attach_stamp_company_entity_id_triggers();

revoke all on public.silo_chat_audit_log from anon;
grant select, insert on public.silo_chat_audit_log to authenticated;

create or replace view public.silo_chat_audit_log_v
with (security_invoker = true) as
select
  l.id,
  l.company_entity_id,
  l.created_by,
  p.name as created_by_name,
  p.email as created_by_email,
  l.question,
  l.answer,
  l.queries_run,
  l.tool_rounds,
  l.status,
  l.error_message,
  l.model,
  l.created_at
from public.silo_chat_audit_log l
left join public.profiles p on p.id = l.created_by;

revoke all on public.silo_chat_audit_log_v from anon;
grant select on public.silo_chat_audit_log_v to authenticated;

-- ============================================================
-- 20260817210000_shopify_order_level_analytics.sql
-- Order-level and line-item-level Shopify sales facts, captured alongside
-- (not instead of) the flattened sales_by_day aggregate — see migration
-- file for why.
-- ============================================================
create table if not exists public.shopify_orders (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid references public.shopify_connections(id),
  shop_domain text not null,
  order_id text not null,
  order_number text,
  source_name text,
  financial_status text,
  fulfillment_status text,
  cancelled_at timestamptz,
  cancel_reason text,
  customer_id text,
  customer_email text,
  customer_name text,
  currency text,
  subtotal_price numeric not null default 0,
  total_discounts numeric not null default 0,
  total_tax numeric not null default 0,
  total_shipping numeric not null default 0,
  total_price numeric not null default 0,
  tags text,
  location_id text,
  line_item_count integer not null default 0,
  shopify_created_at timestamptz,
  shopify_processed_at timestamptz,
  shopify_updated_at timestamptz,
  synced_at timestamptz,
  sync_batch_id text,
  created_at timestamptz not null default now(),
  unique (shop_domain, order_id)
);

create index if not exists shopify_orders_co_created_idx
  on public.shopify_orders (company_entity_id, shopify_created_at);
create index if not exists shopify_orders_co_source_idx
  on public.shopify_orders (company_entity_id, source_name);

alter table public.shopify_orders enable row level security;

drop policy if exists shopify_orders_active_select on public.shopify_orders;
create policy shopify_orders_active_select
  on public.shopify_orders for select to authenticated
  using (company_entity_id = public.active_company_id());

create table if not exists public.shopify_order_lines (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid references public.shopify_connections(id),
  shop_domain text not null,
  order_id text not null,
  line_item_id text not null,
  sku text,
  product_id text,
  variant_id text,
  title text,
  variant_title text,
  quantity integer not null default 0,
  price numeric not null default 0,
  discount_allocated numeric not null default 0,
  tax_allocated numeric not null default 0,
  fulfillable_quantity integer not null default 0,
  fulfillment_status text,
  gift_card boolean not null default false,
  vendor text,
  product_type text,
  synced_at timestamptz,
  sync_batch_id text,
  created_at timestamptz not null default now(),
  unique (shop_domain, order_id, line_item_id)
);

create index if not exists shopify_order_lines_co_order_idx
  on public.shopify_order_lines (company_entity_id, order_id);
create index if not exists shopify_order_lines_co_sku_idx
  on public.shopify_order_lines (company_entity_id, sku);

alter table public.shopify_order_lines enable row level security;

drop policy if exists shopify_order_lines_active_select on public.shopify_order_lines;
create policy shopify_order_lines_active_select
  on public.shopify_order_lines for select to authenticated
  using (company_entity_id = public.active_company_id());

create table if not exists public.shopify_channel_map (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  source_name text not null,
  display_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_entity_id, source_name)
);

-- 20261203081500: the channel map answers attribution's questions. Nothing is
-- seeded -- which channels are marketplaces is each company's own fact.
alter table public.shopify_channel_map
  add column if not exists commerce_channel boolean,
  add column if not exists credit_name text,
  add column if not exists ad_platform text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.shopify_channel_map'::regclass
       and conname = 'shopify_channel_map_ad_platform_shape') then
    alter table public.shopify_channel_map
      add constraint shopify_channel_map_ad_platform_shape
      check (ad_platform is null or ad_platform ~ '^[a-z][a-z0-9_]{1,40}$');
  end if;
end $$;

alter table public.shopify_channel_map enable row level security;

drop policy if exists shopify_channel_map_select on public.shopify_channel_map;
create policy shopify_channel_map_select
  on public.shopify_channel_map for select using (company_entity_id = active_company_id());

drop policy if exists shopify_channel_map_write on public.shopify_channel_map;
create policy shopify_channel_map_write
  on public.shopify_channel_map for all
  using    (company_entity_id = active_company_id() and is_admin_user())
  with check (company_entity_id = active_company_id() and is_admin_user());

drop trigger if exists set_updated_at on public.shopify_channel_map;
create trigger set_updated_at before update on public.shopify_channel_map
  for each row execute function public.set_updated_at();

select public.attach_stamp_company_entity_id_triggers();

create or replace view public.shopify_orders_v
with (security_invoker = true) as
select
  o.*,
  coalesce(m.display_name, o.source_name) as resolved_channel_name
from public.shopify_orders o
left join public.shopify_channel_map m
  on m.company_entity_id = o.company_entity_id
  and m.source_name = o.source_name;

revoke all on public.shopify_orders_v from anon;
grant select on public.shopify_orders_v to authenticated;

-- ============================================================
-- 20260818050000_silo_chat_saved_reports.sql
-- Saved Ask SILO reports — pinned answers with their SQL, re-runnable
-- from the chat UI at zero LLM cost (see migration file).
-- ============================================================
create table if not exists public.silo_chat_saved_reports (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id),
  created_by uuid references public.profiles(id),
  title text not null,
  question text not null,
  answer text not null,
  queries_run text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists silo_chat_saved_reports_company_created_idx
  on public.silo_chat_saved_reports (company_entity_id, created_at desc);

alter table public.silo_chat_saved_reports enable row level security;

drop policy if exists silo_chat_saved_reports_select on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_select on public.silo_chat_saved_reports
  for select using (company_entity_id = active_company_id());

drop policy if exists silo_chat_saved_reports_insert on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_insert on public.silo_chat_saved_reports
  for insert with check (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or created_by is null)
  );

drop policy if exists silo_chat_saved_reports_update on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_update on public.silo_chat_saved_reports
  for update using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  )
  with check (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  );

drop policy if exists silo_chat_saved_reports_delete on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_delete on public.silo_chat_saved_reports
  for delete using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  );

drop trigger if exists stamp_created_by on public.silo_chat_saved_reports;
create trigger stamp_created_by before insert on public.silo_chat_saved_reports
  for each row execute function public.stamp_created_by();

drop trigger if exists set_updated_at on public.silo_chat_saved_reports;
create trigger set_updated_at before update on public.silo_chat_saved_reports
  for each row execute function public.set_updated_at();

select public.attach_stamp_company_entity_id_triggers();

revoke all on public.silo_chat_saved_reports from anon;
grant select, insert, update, delete on public.silo_chat_saved_reports to authenticated;

create or replace view public.silo_chat_saved_reports_v
with (security_invoker = true) as
select
  r.id,
  r.company_entity_id,
  r.created_by,
  p.name as created_by_name,
  r.title,
  r.question,
  r.answer,
  r.queries_run,
  r.created_at,
  r.updated_at
from public.silo_chat_saved_reports r
left join public.profiles p on p.id = r.created_by;

revoke all on public.silo_chat_saved_reports_v from anon;
grant select on public.silo_chat_saved_reports_v to authenticated;

-- ============================================================
-- 20260818060000_orders_backfill_job_type.sql
-- Allow 'orders_backfill' in sync_jobs.job_type (see migration file —
-- logged by scripts/shopify-orders-backfill.mjs).
-- ============================================================
alter table public.sync_jobs drop constraint if exists sync_jobs_job_type_check;
alter table public.sync_jobs add constraint sync_jobs_job_type_check
  check (job_type in (
    'test_connection', 'history_import', 'incremental_sales',
    'inventory_snapshot', 'catalog_sync', 'payouts_sync', 'draft_orders_sync',
    'google_ads_kpis', 'meta_ads_kpis', 'tiktok_ads_kpis', 'ga4_kpis',
    'orders_backfill'
  ));

-- ---------------------------------------------------------------------------
-- 20260818130000_product_samples_assignee_notifications.sql
-- Samples: a stored single-person assignee (mirrors mail_items.assigned_to)
-- plus SAMPLE_REQUESTED / SAMPLE_WAREHOUSE_READY / SAMPLE_ASSIGNED trigger
-- events. sample-notify emails the assignee directly when one is set,
-- falling back to the logistics department broadcast otherwise.
-- ---------------------------------------------------------------------------
alter table public.product_samples
  add column if not exists assigned_to uuid references public.profiles(id);

create index if not exists product_samples_assigned_to_idx
  on public.product_samples (assigned_to);

create or replace view public.product_samples_v
with (security_invoker = true) as
select
  s.*,
  assigned.name  as assigned_to_name,
  assigned.email as assigned_to_email,
  creator.name   as created_by_name,
  creator.email  as created_by_email
from public.product_samples s
left join public.profiles assigned on assigned.id = s.assigned_to
left join public.profiles creator  on creator.id  = s.created_by;

revoke all on public.product_samples_v from anon;
grant select on public.product_samples_v to authenticated;

create or replace function public.notify_sample_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' and (new.assigned_to is not null or new.request_source is not null) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_REQUESTED', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'received'
     and new.sample_status = 'received' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_RECEIVED', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'warehouse_ready'
     and new.sample_status = 'warehouse_ready' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_WAREHOUSE_READY', 'record', row_to_json(new))
    );
  end if;

  if new.size_requests is not null and btrim(new.size_requests) <> ''
     and (tg_op = 'INSERT' or old.size_requests is distinct from new.size_requests) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_SIZE_REQUEST', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and new.assigned_to is not null
     and old.assigned_to is distinct from new.assigned_to then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_ASSIGNED', 'record', row_to_json(new))
    );
  end if;

  return new;
end;
$$;

revoke execute on function public.notify_sample_events() from public, anon;

drop trigger if exists trg_sample_notify on public.product_samples;
create trigger trg_sample_notify
  after insert or update on public.product_samples
  for each row execute function public.notify_sample_events();

-- ---------------------------------------------------------------------------
-- 20260818150000_sample_notification_log.sql
-- One row per sample-notify send attempt (auto trigger-fired or manual
-- "Notify now"), written by the service-role client inside sample-notify.
-- Backs the Samples tab's Notification Log panel and the post-save poll
-- that turns the async DB-trigger notification into a visible toast.
-- ---------------------------------------------------------------------------
create table if not exists public.sample_notification_log (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id),
  sample_id         uuid references public.product_samples(id) on delete cascade,
  event_type        text not null,
  recipient_label   text,
  email_sent        boolean not null default false,
  email_reason      text,
  slack_sent        boolean not null default false,
  slack_reason      text,
  slack_dm_sent     boolean not null default false,
  slack_dm_reason   text,
  recipients_count  integer not null default 0,
  created_at        timestamptz not null default now()
);

create index if not exists sample_notification_log_sample_id_idx
  on public.sample_notification_log (sample_id, created_at desc);

create index if not exists sample_notification_log_company_created_idx
  on public.sample_notification_log (company_entity_id, created_at desc);

alter table public.sample_notification_log enable row level security;

drop policy if exists sample_notification_log_active_select on public.sample_notification_log;
create policy sample_notification_log_active_select on public.sample_notification_log
  for select using (company_entity_id = active_company_id());

revoke all on public.sample_notification_log from anon;
grant select on public.sample_notification_log to authenticated;

create or replace view public.sample_notification_log_v
with (security_invoker = true) as
select
  l.*,
  s.product_title,
  s.sample_ref
from public.sample_notification_log l
left join public.product_samples s on s.id = l.sample_id;

revoke all on public.sample_notification_log_v from anon;
grant select on public.sample_notification_log_v to authenticated;

-- ---------------------------------------------------------------------------
-- 20260818170000_sample_requested_vs_received_on_insert.sql
-- INSERT-time notification now routes by the row's actual sample_status:
-- 'received' (the default, and the common case) -> SAMPLE_RECEIVED instead
-- of the previously-always SAMPLE_REQUESTED, which was factually wrong for
-- most real samples (already in hand, not pending).
-- ---------------------------------------------------------------------------
create or replace function public.notify_sample_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' and (new.assigned_to is not null or new.request_source is not null) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object(
        'type', case when coalesce(new.sample_status,'') = 'received' then 'SAMPLE_RECEIVED' else 'SAMPLE_REQUESTED' end,
        'record', row_to_json(new)
      )
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'received'
     and new.sample_status = 'received' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_RECEIVED', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'warehouse_ready'
     and new.sample_status = 'warehouse_ready' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_WAREHOUSE_READY', 'record', row_to_json(new))
    );
  end if;

  if new.size_requests is not null and btrim(new.size_requests) <> ''
     and (tg_op = 'INSERT' or old.size_requests is distinct from new.size_requests) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_SIZE_REQUEST', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and new.assigned_to is not null
     and old.assigned_to is distinct from new.assigned_to then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_ASSIGNED', 'record', row_to_json(new))
    );
  end if;

  return new;
end;
$$;

revoke execute on function public.notify_sample_events() from public, anon;

drop trigger if exists trg_sample_notify on public.product_samples;
create trigger trg_sample_notify
  after insert or update on public.product_samples
  for each row execute function public.notify_sample_events();

-- ---------------------------------------------------------------------------
-- 20260818180000_sample_insert_no_double_fire.sql
-- INSERT-time SAMPLE_REQUESTED/SAMPLE_RECEIVED now only fires when
-- size_requests is NOT already set at creation -- avoids double-posting
-- with SAMPLE_SIZE_REQUEST when the Catalog "+ Request Sample" flow sets
-- both request_source and size_requests in the same insert.
-- ---------------------------------------------------------------------------
create or replace function public.notify_sample_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT'
     and (new.assigned_to is not null or new.request_source is not null)
     and (new.size_requests is null or btrim(new.size_requests) = '') then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object(
        'type', case when coalesce(new.sample_status,'') = 'received' then 'SAMPLE_RECEIVED' else 'SAMPLE_REQUESTED' end,
        'record', row_to_json(new)
      )
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'received'
     and new.sample_status = 'received' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_RECEIVED', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'warehouse_ready'
     and new.sample_status = 'warehouse_ready' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_WAREHOUSE_READY', 'record', row_to_json(new))
    );
  end if;

  if new.size_requests is not null and btrim(new.size_requests) <> ''
     and (tg_op = 'INSERT' or old.size_requests is distinct from new.size_requests) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_SIZE_REQUEST', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and new.assigned_to is not null
     and old.assigned_to is distinct from new.assigned_to then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_ASSIGNED', 'record', row_to_json(new))
    );
  end if;

  return new;
end;
$$;

revoke execute on function public.notify_sample_events() from public, anon;

drop trigger if exists trg_sample_notify on public.product_samples;
create trigger trg_sample_notify
  after insert or update on public.product_samples
  for each row execute function public.notify_sample_events();

-- ---------------------------------------------------------------------------
-- 20260818190000_sample_pps_full_run_received.sql
-- 'received' split into 'pps_received' / 'full_run_received' in the UI;
-- trigger updated so SAMPLE_RECEIVED still fires for both (and legacy
-- plain 'received' rows), not just the exact old string.
-- ---------------------------------------------------------------------------
create or replace function public.notify_sample_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT'
     and (new.assigned_to is not null or new.request_source is not null)
     and (new.size_requests is null or btrim(new.size_requests) = '') then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object(
        'type', case when coalesce(new.sample_status,'') in ('received','pps_received','full_run_received')
                     then 'SAMPLE_RECEIVED' else 'SAMPLE_REQUESTED' end,
        'record', row_to_json(new)
      )
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') not in ('received','pps_received','full_run_received')
     and coalesce(new.sample_status,'') in ('received','pps_received','full_run_received') then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_RECEIVED', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'warehouse_ready'
     and new.sample_status = 'warehouse_ready' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_WAREHOUSE_READY', 'record', row_to_json(new))
    );
  end if;

  if new.size_requests is not null and btrim(new.size_requests) <> ''
     and (tg_op = 'INSERT' or old.size_requests is distinct from new.size_requests) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_SIZE_REQUEST', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and new.assigned_to is not null
     and old.assigned_to is distinct from new.assigned_to then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_ASSIGNED', 'record', row_to_json(new))
    );
  end if;

  return new;
end;
$$;

revoke execute on function public.notify_sample_events() from public, anon;

drop trigger if exists trg_sample_notify on public.product_samples;
create trigger trg_sample_notify
  after insert or update on public.product_samples
  for each row execute function public.notify_sample_events();

-- ---------------------------------------------------------------------------
-- 20260818200000_sample_received_transition_within_family.sql
-- SAMPLE_RECEIVED now fires on any sample_status change landing on a
-- received-family value, not just first entry into the family -- fixes
-- pps_received -> full_run_received (a direct within-family jump) never
-- firing a notification.
-- ---------------------------------------------------------------------------
create or replace function public.notify_sample_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT'
     and (new.assigned_to is not null or new.request_source is not null)
     and (new.size_requests is null or btrim(new.size_requests) = '') then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object(
        'type', case when coalesce(new.sample_status,'') in ('received','pps_received','full_run_received')
                     then 'SAMPLE_RECEIVED' else 'SAMPLE_REQUESTED' end,
        'record', row_to_json(new)
      )
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(new.sample_status,'') in ('received','pps_received','full_run_received')
     and old.sample_status is distinct from new.sample_status then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_RECEIVED', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and coalesce(old.sample_status,'') is distinct from 'warehouse_ready'
     and new.sample_status = 'warehouse_ready' then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_WAREHOUSE_READY', 'record', row_to_json(new))
    );
  end if;

  if new.size_requests is not null and btrim(new.size_requests) <> ''
     and (tg_op = 'INSERT' or old.size_requests is distinct from new.size_requests) then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_SIZE_REQUEST', 'record', row_to_json(new))
    );
  end if;

  if tg_op = 'UPDATE'
     and new.assigned_to is not null
     and old.assigned_to is distinct from new.assigned_to then
    perform net.http_post(
      url  := 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/sample-notify',
      body := jsonb_build_object('type', 'SAMPLE_ASSIGNED', 'record', row_to_json(new))
    );
  end if;

  return new;
end;
$$;

revoke execute on function public.notify_sample_events() from public, anon;

drop trigger if exists trg_sample_notify on public.product_samples;
create trigger trg_sample_notify
  after insert or update on public.product_samples
  for each row execute function public.notify_sample_events();

-- ---------------------------------------------------------------------------
-- 20260818210000_incoming_shipment_lines.sql
-- Incoming shipment tracking for /v2/po-report.html: incoming_shipments
-- (widens its write RLS from creator/admin-only to any active company
-- member) + new incoming_shipment_lines join table so a shipment can call
-- out exactly which PO lines (products) it covers, since items on one PO
-- can ship separately.
-- ---------------------------------------------------------------------------
create table if not exists public.incoming_shipments (
  id uuid primary key default gen_random_uuid(),
  po_header_id uuid not null references public.po_headers(id) on delete cascade,

  shipment_status text not null default 'Not Shipped'
    constraint incoming_shipments_status_chk
    check (shipment_status in ('Not Shipped','Booked','Shipped','In Transit','Delayed','Delivered','Received')),

  ship_date date,
  eta date,
  received_date date,

  tracking_number text,
  carrier text,
  container_ref text,
  warehouse_location text,
  received_by text,
  notes text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  company_entity_id uuid references public.entities(id)
);

create index if not exists incoming_shipments_po_header_id_idx on public.incoming_shipments (po_header_id);
create index if not exists incoming_shipments_company_entity_id_idx on public.incoming_shipments (company_entity_id);

alter table public.incoming_shipments enable row level security;

drop trigger if exists stamp_company_entity_id on public.incoming_shipments;
create trigger stamp_company_entity_id
  before insert on public.incoming_shipments
  for each row execute function public.stamp_company_entity_id();

drop trigger if exists trg_incoming_shipments_updated_at on public.incoming_shipments;
create trigger trg_incoming_shipments_updated_at
  before update on public.incoming_shipments
  for each row execute function public.set_updated_at();

drop policy if exists incoming_shipments_active_select on public.incoming_shipments;
create policy incoming_shipments_active_select on public.incoming_shipments
  for select using (company_entity_id = active_company_id());

drop policy if exists incoming_shipments_active_insert on public.incoming_shipments;
create policy incoming_shipments_active_insert on public.incoming_shipments
  for insert with check (company_entity_id = active_company_id());

drop policy if exists incoming_shipments_active_update on public.incoming_shipments;
create policy incoming_shipments_active_update on public.incoming_shipments
  for update using (company_entity_id = active_company_id())
             with check (company_entity_id = active_company_id());

drop policy if exists incoming_shipments_active_delete on public.incoming_shipments;
create policy incoming_shipments_active_delete on public.incoming_shipments
  for delete using (company_entity_id = active_company_id() and is_admin_user());

create table if not exists public.incoming_shipment_lines (
  id uuid primary key default gen_random_uuid(),
  shipment_id uuid not null references public.incoming_shipments(id) on delete cascade,
  po_line_id uuid not null references public.po_lines(id) on delete cascade,

  qty numeric(12, 2),
  notes text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  company_entity_id uuid references public.entities(id),

  constraint incoming_shipment_lines_unique unique (shipment_id, po_line_id)
);

create index if not exists incoming_shipment_lines_shipment_id_idx on public.incoming_shipment_lines (shipment_id);
create index if not exists incoming_shipment_lines_po_line_id_idx on public.incoming_shipment_lines (po_line_id);
create index if not exists incoming_shipment_lines_company_entity_id_idx on public.incoming_shipment_lines (company_entity_id);

alter table public.incoming_shipment_lines enable row level security;

drop trigger if exists stamp_company_entity_id on public.incoming_shipment_lines;
create trigger stamp_company_entity_id
  before insert on public.incoming_shipment_lines
  for each row execute function public.stamp_company_entity_id();

drop trigger if exists trg_incoming_shipment_lines_updated_at on public.incoming_shipment_lines;
create trigger trg_incoming_shipment_lines_updated_at
  before update on public.incoming_shipment_lines
  for each row execute function public.set_updated_at();

drop policy if exists incoming_shipment_lines_active_select on public.incoming_shipment_lines;
create policy incoming_shipment_lines_active_select on public.incoming_shipment_lines
  for select using (company_entity_id = active_company_id());

drop policy if exists incoming_shipment_lines_active_insert on public.incoming_shipment_lines;
create policy incoming_shipment_lines_active_insert on public.incoming_shipment_lines
  for insert with check (company_entity_id = active_company_id());

drop policy if exists incoming_shipment_lines_active_update on public.incoming_shipment_lines;
create policy incoming_shipment_lines_active_update on public.incoming_shipment_lines
  for update using (company_entity_id = active_company_id())
             with check (company_entity_id = active_company_id());

drop policy if exists incoming_shipment_lines_active_delete on public.incoming_shipment_lines;
create policy incoming_shipment_lines_active_delete on public.incoming_shipment_lines
  for delete using (company_entity_id = active_company_id());

create or replace view public.v_po_shipment_lines
  with (security_invoker = true) as
select
  s.id as shipment_id,
  s.po_header_id,
  s.shipment_status,
  s.ship_date,
  s.eta,
  s.received_date,
  s.tracking_number,
  s.carrier,
  s.container_ref,
  s.warehouse_location,
  s.received_by,
  s.notes as shipment_notes,
  s.company_entity_id,
  sl.id as shipment_line_id,
  sl.po_line_id,
  sl.qty as assigned_qty,
  sl.notes as line_notes,
  pl.title_snapshot,
  pl.variant_title_snapshot,
  pl.sku_snapshot,
  pl.qty as line_qty
from public.incoming_shipments s
left join public.incoming_shipment_lines sl on sl.shipment_id = s.id
left join public.po_lines pl on pl.id = sl.po_line_id;

-- ---------------------------------------------------------------------------
-- 20260818220000_factories_country.sql
-- factories.country — powers the shipment status map on /v2/po-report.html.
-- ---------------------------------------------------------------------------
alter table public.factories add column if not exists country text;

-- ---------------------------------------------------------------------------
-- 20260820130000_sales_by_day_trgm_search_indexes.sql
-- Trigram GIN indexes so Ask SILO's and BI Product Search's leading-wildcard
-- ILIKE searches on product_name/sku stop seq-scanning 1.1M rows into the
-- 10s chat statement_timeout.
-- ---------------------------------------------------------------------------
create extension if not exists pg_trgm with schema extensions;

create index if not exists sales_by_day_product_name_trgm_idx
  on public.sales_by_day using gin (product_name extensions.gin_trgm_ops);

create index if not exists sales_by_day_sku_trgm_idx
  on public.sales_by_day using gin (sku extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 20260820140000_inventory_on_hand_trgm_search_indexes.sql
-- Companion trigram indexes on inventory_on_hand (product_title/variant_sku)
-- so Ask SILO's restock questions don't seq-scan 3.5M rows into the 10s
-- chat statement_timeout.
-- ---------------------------------------------------------------------------
create index if not exists inventory_on_hand_product_title_trgm_idx
  on public.inventory_on_hand using gin (product_title extensions.gin_trgm_ops);

create index if not exists inventory_on_hand_variant_sku_trgm_idx
  on public.inventory_on_hand using gin (variant_sku extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 20260821090000_silo_chat_saved_reports_visibility.sql
-- "My reports" vs "Company reports" on Ask SILO saved reports: visibility
-- column ('company' default | 'private'), creator-only select on private
-- rows (hidden from exec/owner too, like review_private_notes), view
-- updated to expose it.
-- ---------------------------------------------------------------------------
alter table public.silo_chat_saved_reports
  add column if not exists visibility text not null default 'company';

do $$ begin
  alter table public.silo_chat_saved_reports
    add constraint silo_chat_saved_reports_visibility_check
    check (visibility in ('company', 'private'));
exception when duplicate_object then null; end $$;

drop policy if exists silo_chat_saved_reports_select on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_select on public.silo_chat_saved_reports
  for select using (
    company_entity_id = active_company_id()
    and (visibility = 'company' or created_by = auth.uid())
  );

create or replace view public.silo_chat_saved_reports_v
with (security_invoker = true) as
select
  r.id,
  r.company_entity_id,
  r.created_by,
  p.name as created_by_name,
  r.title,
  r.question,
  r.answer,
  r.queries_run,
  r.created_at,
  r.updated_at,
  r.visibility
from public.silo_chat_saved_reports r
left join public.profiles p on p.id = r.created_by;

revoke all on public.silo_chat_saved_reports_v from anon;
grant select on public.silo_chat_saved_reports_v to authenticated;

-- ---------------------------------------------------------------------------
-- 20260821110000_product_concepts.sql
-- Product Concepts: Ask SILO's product-generation branch. Still gated to
-- PRODUCT_CONCEPT_TESTERS in the silo-chat edge function while it's tested;
-- scoped to concept generation + approval only, does not touch po_headers,
-- launch_calendar, or PO Builder.

create table if not exists public.product_concepts (
  id                          uuid primary key default gen_random_uuid(),
  company_entity_id           uuid references public.entities(id),
  created_by                  uuid references public.profiles(id),
  approved_by                 uuid references public.profiles(id),
  approved_at                 timestamptz,

  title                       text not null,
  concept_summary             text,
  marketing_angle             text,
  audience                    text,
  audience_tags               text[] not null default '{}',
  suggested_qty               integer,
  suggested_factory_id        uuid references public.factories(id) on delete set null,
  suggested_channels          text[] not null default '{}',
  suggested_retail_dtc_notes  text,
  suggested_launch_date       date,
  suggested_launch_notes      text,
  reasoning                   text,
  notes                       text,

  status                      text not null default 'draft'
                                check (status in ('draft', 'approved', 'archived')),

  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);

create index if not exists product_concepts_company_status_idx
  on public.product_concepts (company_entity_id, status, created_at desc);

alter table public.product_concepts enable row level security;

drop policy if exists product_concepts_select on public.product_concepts;
create policy product_concepts_select on public.product_concepts
  for select using (company_entity_id = active_company_id());

drop policy if exists product_concepts_insert on public.product_concepts;
create policy product_concepts_insert on public.product_concepts
  for insert with check (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or created_by is null)
    and status = 'draft'
  );

drop policy if exists product_concepts_update on public.product_concepts;
create policy product_concepts_update on public.product_concepts
  for update using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or po_builder_can_write())
  )
  with check (
    company_entity_id = active_company_id()
    and (
      po_builder_can_write()
      or (created_by = auth.uid() and status = 'draft')
    )
  );

drop policy if exists product_concepts_delete on public.product_concepts;
create policy product_concepts_delete on public.product_concepts
  for delete using (
    company_entity_id = active_company_id()
    and (
      (created_by = auth.uid() and status = 'draft')
      or po_builder_can_write()
    )
  );

drop trigger if exists stamp_created_by on public.product_concepts;
create trigger stamp_created_by before insert on public.product_concepts
  for each row execute function public.stamp_created_by();

drop trigger if exists set_updated_at on public.product_concepts;
create trigger set_updated_at before update on public.product_concepts
  for each row execute function public.set_updated_at();

select public.attach_stamp_company_entity_id_triggers();

revoke all on public.product_concepts from anon;
grant select, insert, update, delete on public.product_concepts to authenticated;

create or replace view public.product_concepts_v
with (security_invoker = true) as
select
  c.id,
  c.company_entity_id,
  c.created_by,
  creator.name as created_by_name,
  c.approved_by,
  approver.name as approved_by_name,
  c.approved_at,
  c.title,
  c.concept_summary,
  c.marketing_angle,
  c.audience,
  c.audience_tags,
  c.suggested_qty,
  c.suggested_factory_id,
  f.factory_name as suggested_factory_name,
  c.suggested_channels,
  c.suggested_retail_dtc_notes,
  c.suggested_launch_date,
  c.suggested_launch_notes,
  c.reasoning,
  c.notes,
  c.status,
  c.created_at,
  c.updated_at
from public.product_concepts c
left join public.profiles creator on creator.id = c.created_by
left join public.profiles approver on approver.id = c.approved_by
left join public.factories f on f.id = c.suggested_factory_id;

revoke all on public.product_concepts_v from anon;
grant select on public.product_concepts_v to authenticated;

-- ---------------------------------------------------------------------------
-- 20260821130000_product_concept_images.sql
-- Product Concepts: reference image upload (still in testing, gated to
-- PRODUCT_CONCEPT_TESTERS). Bucket mirrors sample-images/launch-images.

alter table public.product_concepts
  add column if not exists reference_image_urls text[] not null default '{}';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-concept-images',
  'product-concept-images',
  true,
  10485760,
  array['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists product_concept_images_public_read on storage.objects;
create policy product_concept_images_public_read
  on storage.objects for select
  using (bucket_id = 'product-concept-images');

drop policy if exists product_concept_images_auth_insert on storage.objects;
create policy product_concept_images_auth_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-concept-images'
    and (storage.foldername(name))[1] = 'concepts'
  );

drop policy if exists product_concept_images_auth_update on storage.objects;
create policy product_concept_images_auth_update
  on storage.objects for update to authenticated
  using (bucket_id = 'product-concept-images')
  with check (bucket_id = 'product-concept-images');

drop policy if exists product_concept_images_auth_delete on storage.objects;
create policy product_concept_images_auth_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'product-concept-images');

create or replace view public.product_concepts_v
with (security_invoker = true) as
select
  c.id,
  c.company_entity_id,
  c.created_by,
  creator.name as created_by_name,
  c.approved_by,
  approver.name as approved_by_name,
  c.approved_at,
  c.title,
  c.concept_summary,
  c.marketing_angle,
  c.audience,
  c.audience_tags,
  c.suggested_qty,
  c.suggested_factory_id,
  f.factory_name as suggested_factory_name,
  c.suggested_channels,
  c.suggested_retail_dtc_notes,
  c.suggested_launch_date,
  c.suggested_launch_notes,
  c.reasoning,
  c.notes,
  c.status,
  c.created_at,
  c.updated_at,
  c.reference_image_urls
from public.product_concepts c
left join public.profiles creator on creator.id = c.created_by
left join public.profiles approver on approver.id = c.approved_by
left join public.factories f on f.id = c.suggested_factory_id;

-- 20260821140000_product_concept_po_link.sql
-- Product Concepts: link to the PO it becomes (prep column only -- PO
-- Builder does not yet read/write this).

alter table public.product_concepts
  add column if not exists resulting_po_header_id uuid references public.po_headers(id) on delete set null;

create index if not exists product_concepts_resulting_po_header_idx
  on public.product_concepts (resulting_po_header_id);

create or replace view public.product_concepts_v
with (security_invoker = true) as
select
  c.id,
  c.company_entity_id,
  c.created_by,
  creator.name as created_by_name,
  c.approved_by,
  approver.name as approved_by_name,
  c.approved_at,
  c.title,
  c.concept_summary,
  c.marketing_angle,
  c.audience,
  c.audience_tags,
  c.suggested_qty,
  c.suggested_factory_id,
  f.factory_name as suggested_factory_name,
  c.suggested_channels,
  c.suggested_retail_dtc_notes,
  c.suggested_launch_date,
  c.suggested_launch_notes,
  c.reasoning,
  c.notes,
  c.status,
  c.created_at,
  c.updated_at,
  c.reference_image_urls,
  c.resulting_po_header_id,
  po.po_name as resulting_po_name
from public.product_concepts c
left join public.profiles creator on creator.id = c.created_by
left join public.profiles approver on approver.id = c.approved_by
left join public.factories f on f.id = c.suggested_factory_id
left join public.po_headers po on po.id = c.resulting_po_header_id;

-- 20260821160000_product_concept_launch_plan_fields.sql
-- Product Concepts: full launch-plan output fields (Loomis note,
-- 2026-08-21) -- size breakdown, channel split, launch time, marketing
-- spend, weekly revenue projection, email/SMS plan, marketing copy.

alter table public.product_concepts
  add column if not exists suggested_size_breakdown jsonb,
  add column if not exists suggested_channel_split jsonb,
  add column if not exists suggested_launch_time text,
  add column if not exists suggested_marketing_spend jsonb,
  add column if not exists suggested_weekly_revenue_projection jsonb,
  add column if not exists suggested_email_sms_plan jsonb,
  add column if not exists suggested_marketing_copy text;

create or replace view public.product_concepts_v
with (security_invoker = true) as
select
  c.id,
  c.company_entity_id,
  c.created_by,
  creator.name as created_by_name,
  c.approved_by,
  approver.name as approved_by_name,
  c.approved_at,
  c.title,
  c.concept_summary,
  c.marketing_angle,
  c.audience,
  c.audience_tags,
  c.suggested_qty,
  c.suggested_factory_id,
  f.factory_name as suggested_factory_name,
  c.suggested_channels,
  c.suggested_retail_dtc_notes,
  c.suggested_launch_date,
  c.suggested_launch_notes,
  c.reasoning,
  c.notes,
  c.status,
  c.created_at,
  c.updated_at,
  c.reference_image_urls,
  c.resulting_po_header_id,
  po.po_name as resulting_po_name,
  c.suggested_size_breakdown,
  c.suggested_channel_split,
  c.suggested_launch_time,
  c.suggested_marketing_spend,
  c.suggested_weekly_revenue_projection,
  c.suggested_email_sms_plan,
  c.suggested_marketing_copy
from public.product_concepts c
left join public.profiles creator on creator.id = c.created_by
left join public.profiles approver on approver.id = c.approved_by
left join public.factories f on f.id = c.suggested_factory_id
left join public.po_headers po on po.id = c.resulting_po_header_id;

-- 20260821170000_product_concept_collections.sql
-- Product Concepts: collection grouping (parent + per-product children).
-- parent_concept_id is a self-referencing FK -- a parent concept (unset)
-- holds the shared strategic brief, a child concept (set) holds only
-- what's genuinely per-product.

alter table public.product_concepts
  add column if not exists parent_concept_id uuid references public.product_concepts(id) on delete set null;

create index if not exists product_concepts_parent_concept_idx
  on public.product_concepts (parent_concept_id);

create or replace view public.product_concepts_v
with (security_invoker = true) as
select
  c.id,
  c.company_entity_id,
  c.created_by,
  creator.name as created_by_name,
  c.approved_by,
  approver.name as approved_by_name,
  c.approved_at,
  c.title,
  c.concept_summary,
  c.marketing_angle,
  c.audience,
  c.audience_tags,
  c.suggested_qty,
  c.suggested_factory_id,
  f.factory_name as suggested_factory_name,
  c.suggested_channels,
  c.suggested_retail_dtc_notes,
  c.suggested_launch_date,
  c.suggested_launch_notes,
  c.reasoning,
  c.notes,
  c.status,
  c.created_at,
  c.updated_at,
  c.reference_image_urls,
  c.resulting_po_header_id,
  po.po_name as resulting_po_name,
  c.suggested_size_breakdown,
  c.suggested_channel_split,
  c.suggested_launch_time,
  c.suggested_marketing_spend,
  c.suggested_weekly_revenue_projection,
  c.suggested_email_sms_plan,
  c.suggested_marketing_copy,
  c.parent_concept_id,
  parent.title as parent_title
from public.product_concepts c
left join public.profiles creator on creator.id = c.created_by
left join public.profiles approver on approver.id = c.approved_by
left join public.factories f on f.id = c.suggested_factory_id
left join public.po_headers po on po.id = c.resulting_po_header_id
left join public.product_concepts parent on parent.id = c.parent_concept_id;

-- === 20260821170000_sku_collision_velocity_fix.sql ===
-- Fixes the "Doubles and Bubbles Cap - Toddler" misattribution (Kalin,
-- 2026-08-21): a never-launched Shopify listing shared its SKU with the real
-- "Bubbles and Doubles Cap - Youth" product. sales_velocity_by_sku_location_mv
-- grouped sales_by_day by (company, location, sku) ALONE, with no product
-- identity in the key, so two different products sharing one SKU had their
-- sales summed into a single velocity row -- and inventory_workboard_v's
-- location+sku join then attached that blended number to BOTH products'
-- inventory rows.
--
-- The companion sync-code fix (scripts/lib/shopify-sync-core.mjs and its
-- supabase/functions/shopify-sync-run mirror) already stopped collapsing
-- sales_by_day rows and inventory_on_hand rows across different products
-- that happen to share a SKU. This migration widens the velocity MV and the
-- workboard join to match: (location, sku, product_name) instead of
-- (location, sku) alone, so the two products' numbers stay separated all
-- the way through to the report.
--
-- Known tradeoff: sales_by_day.product_name is the AS-SOLD line-item title,
-- frozen at order time, while inventory_on_hand.product_title reflects
-- Shopify's CURRENT product title. A product renamed within the trailing
-- velocity window (7/30/90/365d) will show reduced velocity for the days
-- still under its old title until the rename ages out of that window. This
-- is a narrow, self-healing edge case -- and a much smaller blast radius
-- than the SKU-collision misattribution it replaces, which silently blended
-- unrelated products' numbers together with no self-healing at all.

drop view if exists public.inventory_workboard_v;
drop view if exists public.sales_velocity_by_sku_location_v;
drop materialized view if exists public.sales_velocity_by_sku_location_mv;

create materialized view public.sales_velocity_by_sku_location_mv as
  select
    company_entity_id,
    lower(trim(location_tag))          as location_tag,
    trim(sku)                          as variant_sku,
    coalesce(trim(product_name), '')   as product_name,
    sum(case when day_date >= current_date - interval '7 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_7d,
    sum(case when day_date >= current_date - interval '30 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_30d,
    sum(case when day_date >= current_date - interval '90 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_90d,
    sum(case when day_date >= current_date - interval '120 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_120d,
    sum(case when day_date >= current_date - interval '365 days'
             then coalesce(total_quantity_sold, 0) else 0 end)  as qty_365d,
    round(sum(case when day_date >= current_date - interval '7 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 7,   4) as avg_day_7,
    round(sum(case when day_date >= current_date - interval '30 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 30,  4) as avg_day_30,
    round(sum(case when day_date >= current_date - interval '90 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 90,  4) as avg_day_90,
    round(sum(case when day_date >= current_date - interval '120 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 120, 4) as avg_day_120,
    round(sum(case when day_date >= current_date - interval '365 days'
                   then coalesce(total_quantity_sold, 0) else 0 end)::numeric / 365, 4) as avg_day_365,
    max(day_date) filter (where coalesce(total_quantity_sold, 0) <> 0) as last_sold_date
  from public.sales_by_day
  where sku is not null and trim(sku) <> ''
    and company_entity_id is not null
  group by company_entity_id, lower(trim(location_tag)), trim(sku), coalesce(trim(product_name), '')
with no data;

create unique index sales_velocity_mv_co_loc_sku_name
  on public.sales_velocity_by_sku_location_mv (company_entity_id, location_tag, variant_sku, product_name);

revoke all on public.sales_velocity_by_sku_location_mv from anon, authenticated, public;
grant select on public.sales_velocity_by_sku_location_mv to service_role;

-- Company-filtered reader. DEFINER (security_invoker = false), matching the
-- 20260708060000 fix -- an invoker view here needs SELECT on the locked-down
-- MV directly, which is exactly what that migration closed off.
create view public.sales_velocity_by_sku_location_v
  with (security_invoker = false)
as
  select location_tag, variant_sku, product_name, qty_7d, qty_30d, qty_90d, qty_120d,
         qty_365d, avg_day_7, avg_day_30, avg_day_90, avg_day_120,
         avg_day_365, last_sold_date
  from public.sales_velocity_by_sku_location_mv
  where company_entity_id = active_company_id();

grant select on public.sales_velocity_by_sku_location_v to authenticated;

-- Recreate inventory_workboard_v (dropped above) — join now also requires
-- product_name to match, so two products sharing a SKU each get their own
-- velocity numbers instead of one blended row attached to both.
create view public.inventory_workboard_v
  with (security_invoker = true)
as
  select
    i.id,
    i.location_tag,
    i.source,
    i.location,
    i.product_title,
    i.variant_title,
    i.variant_sku,
    i.shop_domain,
    i.variant_barcode,
    i.est_oos_date,
    i.variant_created_at,
    i.product_type,
    i.product_image,
    i.product_image_url,
    i.retail_price,
    i.total_available_quantity,
    i.total_available_inventory_value,
    i.qty_sold_30d,
    i.avg_qty_sold_per_day,
    i.est_days_before_oos,
    i.snapshot_at,
    i.row_hash,
    i.location_name,
    i.sync_batch_id,
    i.company_entity_id,
    coalesce(v.qty_7d,     0) as qty_7d,
    coalesce(v.qty_30d,    0) as sold_30,
    coalesce(v.qty_90d,    0) as qty_90d,
    coalesce(v.qty_120d,   0) as qty_120d,
    coalesce(v.qty_365d,   0) as qty_365d,
    coalesce(v.avg_day_7,  0) as avg_day_7,
    coalesce(v.avg_day_30, 0) as avg_day_30,
    coalesce(v.avg_day_90, 0) as avg_day_90,
    coalesce(v.avg_day_120,0) as avg_day_120,
    coalesce(v.avg_day_365,0) as avg_day_365,
    v.last_sold_date,
    case
      when coalesce(v.avg_day_30, 0) > 0
        then round(coalesce(i.total_available_quantity, 0)::numeric / v.avg_day_30, 1)
      when coalesce(v.avg_day_7, 0) > 0
        then round(coalesce(i.total_available_quantity, 0)::numeric / v.avg_day_7, 1)
      else null
    end as days_oos,
    case
      when coalesce(v.avg_day_30, 0) > 0 then '30d'
      when coalesce(v.avg_day_7,  0) > 0 then '7d'
      else 'none'
    end as velocity_basis
  from public.inventory_on_hand_current_v i
  left join public.sales_velocity_by_sku_location_v v
    on  lower(trim(i.location_tag)) = v.location_tag
    and trim(i.variant_sku)         = v.variant_sku
    and trim(i.product_title)       = v.product_name;

grant select on public.inventory_workboard_v to authenticated;

-- refresh_sales_velocity_mv() is unchanged (still refreshes this MV by name)
-- but is recreated here anyway since CONCURRENTLY refresh depends on the new
-- unique index existing under its new definition.
create or replace function public.refresh_sales_velocity_mv()
returns void
language plpgsql
security definer
set search_path = public
set statement_timeout to '300s'
as $$
begin
  begin
    refresh materialized view concurrently public.sales_velocity_by_sku_location_mv;
  exception when others then
    refresh materialized view public.sales_velocity_by_sku_location_mv;
  end;
end;
$$;

revoke execute on function public.refresh_sales_velocity_mv() from public, anon, authenticated;
grant execute on function public.refresh_sales_velocity_mv() to service_role;

-- === 20260821180000_product_search_rollup_rpc.sql ===
-- Product Search (v2/bi-product-search.html) was fetching every raw
-- sales_by_day_verification_v row for the selected date range and doing
-- the product/type rollup client-side in JS -- 50,502 rows for the default
-- 30-day window, 159,167 for 90d, 291,092 for 180d. That's what "loading is
-- still pretty heavy" is: shipping and re-aggregating tens/hundreds of
-- thousands of rows in the browser on every load and every filter change.
-- This was already flagged as a known follow-up in the 2026-08-20 CHANGELOG
-- entry ("a server-side aggregate RPC for the BI suite is the scoped-out
-- follow-up").
--
-- This RPC does the day-level SUM in Postgres instead of in the browser,
-- collapsing to one row per (location, sku, product, [month]) instead of
-- one row per (location, sku, product, day) -- e.g. 90d drops from 159,167
-- rows to 18,102 (no month) since row count is now bounded by the catalog
-- size, not the date range. Location is always kept (so the existing
-- client-side store-group filter and "Add Store column" toggle need no
-- refetch); month is optional (p_group_month) since "Add Store column"
-- stays instant but "Add Month column" now triggers one refetch at the
-- finer grain, matching the window-selector refetch pattern already used
-- elsewhere in the BI suite (bi-top-sellers.html).
--
-- security invoker (the default for a plain function, stated explicitly):
-- runs with the caller's own RLS, so it only ever sees sales_by_day rows
-- the caller's active company can already see -- no company_id parameter
-- needed, same as every other view in this schema.
create or replace function public.product_search_rollup(
  p_date_from date,
  p_date_to date,
  p_name_term text default null,
  p_sku_term text default null,
  p_group_month boolean default false
)
returns table (
  location_tag text,
  location_name text,
  sku text,
  product_name text,
  product_type text,
  month text,
  total_quantity_sold numeric,
  total_gross_sales numeric,
  total_discounts numeric,
  total_refunds numeric,
  total_net_sales numeric,
  total_sales numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    s.location_tag,
    s.location_name,
    s.sku,
    s.product_name,
    coalesce(s.product_type, 'Uncategorized') as product_type,
    case when p_group_month then to_char(s.day_date, 'YYYY-MM') else null end as month,
    sum(s.total_quantity_sold) as total_quantity_sold,
    sum(s.total_gross_sales) as total_gross_sales,
    sum(s.total_discounts) as total_discounts,
    sum(s.total_refunds) as total_refunds,
    sum(s.total_net_sales) as total_net_sales,
    sum(s.total_sales) as total_sales
  from public.sales_by_day_verification_v s
  where s.day_date >= p_date_from
    and s.day_date <= p_date_to
    and (
      p_name_term is null or p_name_term = ''
      or s.product_name ilike '%' || replace(replace(replace(p_name_term, '\', '\\'), '%', '\%'), '_', '\_') || '%'
    )
    and (
      p_sku_term is null or p_sku_term = ''
      or s.sku ilike '%' || replace(replace(replace(p_sku_term, '\', '\\'), '%', '\%'), '_', '\_') || '%'
    )
  group by
    s.location_tag, s.location_name, s.sku, s.product_name, coalesce(s.product_type, 'Uncategorized'),
    case when p_group_month then to_char(s.day_date, 'YYYY-MM') else null end
$$;

revoke all on function public.product_search_rollup(date, date, text, text, boolean) from public, anon;
grant execute on function public.product_search_rollup(date, date, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 20260821210000_silo_chat_schema_catalog.sql
-- Ask SILO schema catalog (auto-generated column map + curated meaning,
-- replaces the hand-typed cheat sheet in silo-chat's prompt) + the
-- silo_chat_health_v per-day reliability scoreboard.
-- ---------------------------------------------------------------------------
create table if not exists public.silo_chat_schema_catalog (
  relname text primary key,
  relkind text not null,
  columns jsonb not null default '[]'::jsonb,
  description text,
  keywords text[],
  is_hidden boolean not null default false,
  auto_refreshed_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.silo_chat_schema_catalog enable row level security;

-- Read-only for signed-in users (the edge function reads with the caller's
-- JWT). Schema *names* are not secrets -- any authenticated user can
-- already enumerate them via information_schema through chat SQL; RLS on
-- the actual tables remains the data boundary. No insert/update/delete
-- policies: client writes are denied outright.
drop policy if exists silo_chat_schema_catalog_select on public.silo_chat_schema_catalog;
create policy silo_chat_schema_catalog_select on public.silo_chat_schema_catalog
  for select using (auth.role() = 'authenticated');

revoke all on public.silo_chat_schema_catalog from anon;
grant select on public.silo_chat_schema_catalog to authenticated;

create or replace function public.refresh_chat_schema_catalog()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  insert into public.silo_chat_schema_catalog (relname, relkind, columns, auto_refreshed_at)
  select
    c.relname,
    case c.relkind when 'r' then 'table' when 'p' then 'table'
                   when 'v' then 'view' when 'm' then 'matview' end,
    coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', a.attname,
               'type', format_type(a.atttypid, a.atttypmod)
             ) order by a.attnum)
      from pg_attribute a
      where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    ), '[]'::jsonb),
    now()
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
  on conflict (relname) do update
    set relkind = excluded.relkind,
        columns = excluded.columns,
        auto_refreshed_at = excluded.auto_refreshed_at,
        updated_at = now();

  delete from public.silo_chat_schema_catalog s
  where not exists (
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = s.relname
      and c.relkind in ('r', 'p', 'v', 'm')
  );

  select count(*) into v_count from public.silo_chat_schema_catalog;
  return v_count;
end;
$$;

revoke execute on function public.refresh_chat_schema_catalog() from public, anon, authenticated;
grant execute on function public.refresh_chat_schema_catalog() to service_role;

select public.refresh_chat_schema_catalog();

-- Hide secret-carrying / token / internal-plumbing tables from the model's
-- index. This is noise reduction and not-advertising-secret-stores, NOT
-- security -- their RLS already denies or scopes reads regardless.
update public.silo_chat_schema_catalog set is_hidden = true
where relname in (
  'org_invites', 'review_access_tokens', 'ad_platform_oauth_states',
  'shopify_oauth_states', 'ad_platform_connections', 'shopify_connections',
  'redo_connections', 'job_sync_state', 'silo_chat_schema_catalog'
);

-- ---------------------------------------------------------------------------
-- Curated business meaning, ported VERBATIM from the cheat-sheet block that
-- lived in silo-chat/index.ts's BASE_SYSTEM_PROMPT (removed there in the
-- same PR). Preserved across refreshes; edit here (or directly in the
-- table) rather than in the edge function from now on.
-- ---------------------------------------------------------------------------

update public.silo_chat_schema_catalog set
  keywords = array['sales','revenue','sold','units','daily','net','gross','refunds'],
  description = $d$Daily sales rollup by location/SKU. One row per day x location x SKU. Prefer sales_by_day_verification_v (de-duped) for cross-source date ranges.$d$
where relname = 'sales_by_day';

update public.silo_chat_schema_catalog set
  keywords = array['sales','revenue','sold','units','daily','dedupe'],
  description = $d$De-duped view over sales_by_day (prefers shopify_api source). Use this rather than raw sales_by_day when a date range may span both Better Reports history and Shopify API rows.$d$
where relname = 'sales_by_day_verification_v';

update public.silo_chat_schema_catalog set
  keywords = array['velocity','sell-through','rollup','monthly'],
  description = $d$Pre-aggregated sales rollups (with sales_monthly_location_rollup_v / sales_monthly_product_type_rollup_v) -- faster than grouping sales_by_day yourself for monthly/SKU-level questions.$d$
where relname = 'sales_velocity_by_sku_location_v';

update public.silo_chat_schema_catalog set
  keywords = array['inventory','stock','on-hand','restock','oos','warehouse'],
  description = $d$Current inventory by SKU/location with sell-through metrics -- already the LATEST snapshot only (one row per variant_sku x location, no need to dedupe by snapshot_at). The SKU column is variant_sku, not sku. There is no on_hand or sell_through_rate column -- on-hand is total_available_quantity; compute sell-through from qty_sold_30d and total_available_quantity. Velocity windows: qty_7d/qty_30d/qty_90d/qty_365d and avg_day_7/avg_day_30/avg_day_90/avg_day_365, plus est_days_before_oos and last_sold_date. When computing velocity or days-of-supply for a recently launched product, bound the window at the product's first sale date -- a fixed lookback longer than the product's life makes new launches read as dead stock.$d$
where relname = 'inventory_workboard_v';

update public.silo_chat_schema_catalog set
  keywords = array['inventory','stock','snapshot','history'],
  description = $d$Raw inventory snapshots over time (large -- 3.5M+ rows). The SKU column is variant_sku. For "current inventory" questions use inventory_workboard_v or inventory_on_hand_current_v instead; only query this directly for snapshot history.$d$
where relname = 'inventory_on_hand';

update public.silo_chat_schema_catalog set
  keywords = array['catalog','product','sku','cost','msrp','lifecycle'],
  description = $d$Product catalog. The vendor column is vendor_original (not vendor); cost is unit_cost (not cost). category and product_type are always identical (fully redundant) -- use either, don't waste a round checking both. department is sparse (~7% populated) -- don't rely on it for filtering. category/product_type hold granular values (e.g. "Youth Cap", "Youth Jacket") -- match a broad group with ilike 'Youth%' rather than = 'Youth'. Exception: Women's product_type is the bare exact value 'Women' -- go straight to product_type = 'Women' and narrow with product_title.$d$
where relname = 'products_master';

update public.silo_chat_schema_catalog set
  keywords = array['purchase','order','po','factory','incoming','buy'],
  description = $d$Purchase order headers. po_lines joins on po_lines.po_header_id = po_headers.id (not po_id). See also v_po_header_summary / v_open_pos and incoming_shipments for inbound tracking.$d$
where relname = 'po_headers';

update public.silo_chat_schema_catalog set
  keywords = array['purchase','order','po','lines','sku','qty'],
  description = $d$PO line items. Joins to po_headers on po_header_id. The SKU column is sku_snapshot (there is no sku column); quantity is qty; the title columns are title_snapshot / variant_title_snapshot.$d$
where relname = 'po_lines';

update public.silo_chat_schema_catalog set
  keywords = array['supplier','factory','vendor'],
  description = $d$Supplier/factory directory. The name column is factory_name (not name).$d$
where relname = 'factories';

update public.silo_chat_schema_catalog set
  keywords = array['payables','ap','payment','request','invoice','reimbursement'],
  description = $d$AP payment/approval requests and status. Prefer payment_requests_v for names/enrichment.$d$
where relname = 'payment_requests';

update public.silo_chat_schema_catalog set
  keywords = array['receivables','ar','invoice','wholesale','aging','customer'],
  description = $d$Accounts receivable -- wholesale customer balances and aging (with ar_invoices / ar_customer_rollup_v).$d$
where relname = 'ar_customers';

update public.silo_chat_schema_catalog set
  keywords = array['marketing','ads','spend','campaign','google','meta','tiktok','ga4','roas'],
  description = $d$Daily ad spend/revenue by platform (google_ads, meta_ads, tiktok_ads, ga4), campaign-level. The authoritative ledger for real ad spend by platform/day.$d$
where relname = 'marketing_kpis_daily';

update public.silo_chat_schema_catalog set
  keywords = array['meta','facebook','ads','creative','cpm','cac','ad-level'],
  description = $d$Ad-level (not just campaign-level) Meta performance. Joins to meta_ad_creatives(ad_id, creative_id, thumbnail_url, body, title, object_type, effective_status) on ad_id for creative metadata. object_type observed values are SHARE (single image/link ad), VIDEO, and STATUS (text-only) -- not a literal image/video/carousel taxonomy. body is the ad copy, title is the headline. For actual visual design call view_ad_creative_image with the ad_id -- sparingly, only for the specific ads the question is about. Compute CPM as spend/impressions*1000 and CAC as spend/conversions.$d$
where relname = 'meta_ad_performance_daily';

update public.silo_chat_schema_catalog set
  keywords = array['mer','marketing','efficiency','spend','blended'],
  description = $d$Ad spend vs. Shopify online net sales by day. This view's spend column is ad_spend, but meta_ad_performance_daily's is just spend -- same concept, different name per table; don't assume a column name carries over between tables.$d$
where relname = 'v_marketing_mer_daily';

update public.silo_chat_schema_catalog set
  keywords = array['orders','shopify','channel','customer','aov','pos','order'],
  description = $d$One row per Shopify order -- the pre-aggregation counterpart to sales_by_day. Use this (not sales_by_day) for individual orders, sales channel/source, customer-level order history, or AOV by channel. source_name is Shopify's raw channel field ("web", "pos", or an app id/slug for TikTok/Faire/Instagram); resolved_channel_name is the human-readable name from shopify_channel_map when mapped. total_price is the order's full total (subtotal + shipping + tax, before refunds) -- NOT the same metric as sales_by_day's total_gross_sales (pre-discount merchandise only) or Shopify Analytics' "Total sales"/"Gross sales" cards; never call total_price "gross sales", describe it as "order total" and flag the difference when a user compares against a Shopify Analytics screenshot. Coverage caveat: rows before a store's first full backfill are sparse, not absent -- min(shopify_created_at) alone does NOT prove continuous coverage; check for gaps (count distinct order dates vs. calendar days in range) before trusting a range wider than a few months, and say so if coverage looks discontinuous. If a source_name shows up unmapped, say so and suggest adding it to shopify_channel_map rather than guessing.$d$
where relname = 'shopify_orders_v';

update public.silo_chat_schema_catalog set
  keywords = array['basket','line','items','attach','together','order'],
  description = $d$Per-SKU line items within each Shopify order (quantity, price, discount_allocated, tax_allocated, vendor, product_type) -- for basket-level questions (attach rate, what's bought together). title is the as-sold line-item title, reliable even where SKUs are shared across products.$d$
where relname = 'shopify_order_lines';

update public.silo_chat_schema_catalog set
  keywords = array['returns','exchanges','refund','redo','store-credit','reason'],
  description = $d$Returns/exchanges/store-credit data from Redo (refund_amount, exchange_amount, store_credit_amount, status, reason; line items in redo_return_items). Covers only a recent slice of total Shopify refund volume -- not complete returns history.$d$
where relname = 'redo_returns';

update public.silo_chat_schema_catalog set
  keywords = array['projection','plan','forecast','budget','revenue'],
  description = $d$Monthly revenue plan by location + type (history in revenue_projection_history).$d$
where relname = 'revenue_projections';

update public.silo_chat_schema_catalog set
  keywords = array['launch','marketing','campaign','drop','collab','brief','angle','audience'],
  description = $d$Marketing launch pipeline. The name column is title (not launch_name or name); date columns are launch_date and preview_start_date -- there is no launch_window_start/launch_window_end or start_date/end_date. Other real columns: product_sku, product_title, collection_name, expected_units, status, launch_type. Holds each launch's release brief -- design_intent, product_callouts, marketing_angle, audience_tags (text[] -- prefer over the free-text audience column for comparing/grouping, e.g. unnest(audience_tags)), audience, special_callouts, copy_dos/copy_donts, creative_dos/creative_donts -- plus budget/forecast (preview_marketing_budget, post_launch_budget, projected_revenue) and after-the-fact performance (actual_preview_spend, actual_post_launch_spend, actual_revenue, performance_comparison, overperformed_notes, underperformed_notes). The primary source for "what angle/audience has this brand actually used, and did it work" -- more authoritative than inferring strategy from sales data alone. Note: actual_preview_spend/actual_post_launch_spend are hand-typed estimates, NOT synced from ad platforms -- marketing_kpis_daily is the authoritative spend ledger; if a question is specifically about ad spend accuracy, prefer marketing_kpis_daily and say so if the two differ. Related: launch_tasks / launch_channel_items / launch_product_readiness.$d$
where relname = 'launch_calendar';

update public.silo_chat_schema_catalog set
  keywords = array['locations','stores','channels'],
  description = $d$Sales channels/store locations.$d$
where relname = 'locations';

update public.silo_chat_schema_catalog set
  keywords = array['mail','mailroom','queue'],
  description = $d$Mailroom queue (mail_items_v joins assignee/submitter names).$d$
where relname = 'mail_items';

update public.silo_chat_schema_catalog set
  keywords = array['tiktok','live','schedule','payout','host'],
  description = $d$TikTok Live schedule and payouts (live_sessions_v joins claimer name).$d$
where relname = 'live_sessions';

update public.silo_chat_schema_catalog set
  keywords = array['calendar','events','dates','deadline'],
  description = $d$Org calendar -- one time layer over launches, tasks, POs, AP, paydays, live slots and mail.$d$
where relname = 'calendar_events_v';

update public.silo_chat_schema_catalog set
  keywords = array['employees','reviews','roster','performance'],
  description = $d$Performance review roster (with reviews). Careful: private_notes and similar are RLS-gated to the author only, so zero rows can come back even with a correct query -- expected, not a bug.$d$
where relname = 'employees';

update public.silo_chat_schema_catalog set
  keywords = array['notes','taught','knowledge','corrections','brand'],
  description = $d$Everything the team has taught Ask SILO -- brand context and specific corrections (see the save_note tool). silo_chat_notes_v joins author names.$d$
where relname = 'silo_chat_notes';

update public.silo_chat_schema_catalog set
  keywords = array['concepts','product','draft','idea','brief'],
  description = $d$Ask SILO's Product Concepts drafts (parent/child collections, launch-plan brief fields, approval status). product_concepts_v joins parent title and resulting PO name.$d$
where relname = 'product_concepts';

-- ---------------------------------------------------------------------------
-- Ask SILO health scoreboard -- one row per day. security_invoker: each
-- caller sees stats over exactly the audit rows their RLS lets them see.
-- ---------------------------------------------------------------------------
create or replace view public.silo_chat_health_v
with (security_invoker = true) as
select
  date_trunc('day', created_at)::date as day,
  count(*) as questions,
  count(*) filter (where status = 'error') as errors,
  round(100.0 * count(*) filter (where status = 'error') / count(*), 1) as error_pct,
  count(*) filter (where error_message = 'forced final answer at round cap') as forced_finals,
  round(avg(tool_rounds), 1) as avg_rounds,
  (percentile_cont(0.9) within group (order by tool_rounds))::numeric(6,1) as p90_rounds,
  count(distinct created_by) as distinct_users
from public.silo_chat_audit_log
group by 1;

revoke all on public.silo_chat_health_v from anon;
grant select on public.silo_chat_health_v to authenticated;

-- ---------------------------------------------------------------------------
-- 20260822010000_shopify_order_lines_trgm_indexes.sql
-- Trigram indexes on shopify_order_lines (title/sku) — same ILIKE-speed fix
-- as sales_by_day/inventory_on_hand, for Ask SILO licensed-product and
-- basket-level name searches (MLB lockout question timed out here).
-- ---------------------------------------------------------------------------

create extension if not exists pg_trgm with schema extensions;

create index if not exists shopify_order_lines_title_trgm_idx
  on public.shopify_order_lines using gin (title extensions.gin_trgm_ops);

create index if not exists shopify_order_lines_sku_trgm_idx
  on public.shopify_order_lines using gin (sku extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 20260824000000_comp_adjustment_requests.sql
-- Compensation Adjustment Requests — Team module phase 2: raise / bonus /
-- promotion / equity requests, manager-submitted, routed to finance for
-- review and decision. See migrations/20260824000000_comp_adjustment_requests.sql
-- for the full commentary.
-- ---------------------------------------------------------------------------

create or replace function public.current_user_can_manage_comp_requests()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and p.is_active = true
      and (
        case when em.role is not null
             then em.role = 'owner_admin'
             else p.role::text = 'owner'
        end
        or p.department in ('finance','exec')
      )
  );
$function$;

revoke execute on function public.current_user_can_manage_comp_requests() from public, anon;
grant execute on function public.current_user_can_manage_comp_requests() to authenticated, service_role;

create table if not exists public.comp_adjustment_requests (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid,
  employee_id uuid not null references public.employees(id) on delete cascade,
  adjustment_type text not null check (adjustment_type in ('raise', 'bonus', 'promotion', 'equity', 'other')),
  current_compensation numeric(12,2),
  proposed_compensation numeric(12,2),
  current_title text,
  proposed_title text,
  effective_date date,
  justification text not null,
  status text not null default 'draft'
    check (status in ('draft', 'submitted', 'in_review', 'needs_info', 'approved', 'denied')),
  finance_notes text,
  reviewed_by uuid references public.profiles(id),
  decided_at timestamptz,
  submitted_at timestamptz,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists comp_adjustment_requests_employee_idx on public.comp_adjustment_requests (employee_id);
create index if not exists comp_adjustment_requests_created_by_idx on public.comp_adjustment_requests (created_by);
create index if not exists comp_adjustment_requests_status_idx on public.comp_adjustment_requests (company_entity_id, status);

create table if not exists public.comp_adjustment_request_activity (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.comp_adjustment_requests(id) on delete cascade,
  company_entity_id uuid,
  activity_type text not null,
  message text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create index if not exists comp_adjustment_request_activity_request_idx
  on public.comp_adjustment_request_activity (request_id);

create or replace function public.tg_comp_adjustment_requests_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists touch_updated_at on public.comp_adjustment_requests;
create trigger touch_updated_at before update on public.comp_adjustment_requests
  for each row execute function public.tg_comp_adjustment_requests_touch_updated_at();

drop trigger if exists stamp_created_by on public.comp_adjustment_requests;
create trigger stamp_created_by before insert on public.comp_adjustment_requests
  for each row execute function public.stamp_created_by();

drop trigger if exists stamp_created_by on public.comp_adjustment_request_activity;
create trigger stamp_created_by before insert on public.comp_adjustment_request_activity
  for each row execute function public.stamp_created_by();

select public.attach_stamp_company_entity_id_triggers();

alter table public.comp_adjustment_requests enable row level security;
alter table public.comp_adjustment_request_activity enable row level security;

revoke all on public.comp_adjustment_requests, public.comp_adjustment_request_activity from anon;

drop policy if exists comp_adjustment_requests_active_select on public.comp_adjustment_requests;
create policy comp_adjustment_requests_active_select on public.comp_adjustment_requests for select to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      created_by = auth.uid()
      or public.is_employee_manager(employee_id)
      or public.is_exec_or_owner()
      -- Finance sees a request once the manager sends it, never their draft.
      or (public.current_user_can_manage_comp_requests() and status <> 'draft')
    )
  );

drop policy if exists comp_adjustment_requests_active_insert on public.comp_adjustment_requests;
create policy comp_adjustment_requests_active_insert on public.comp_adjustment_requests for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and created_by = auth.uid()
    and (public.is_employee_manager(employee_id) or public.is_exec_or_owner())
  );

drop policy if exists comp_adjustment_requests_active_update on public.comp_adjustment_requests;
create policy comp_adjustment_requests_active_update on public.comp_adjustment_requests for update to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      public.current_user_can_manage_comp_requests()
      or public.is_exec_or_owner()
      or (created_by = auth.uid() and public.is_employee_manager(employee_id) and status = 'draft')
    )
  )
  with check (
    company_entity_id = public.active_company_id()
    and (
      public.current_user_can_manage_comp_requests()
      or public.is_exec_or_owner()
      or (created_by = auth.uid() and public.is_employee_manager(employee_id) and status in ('draft', 'submitted'))
    )
  );

drop policy if exists comp_adjustment_requests_active_delete on public.comp_adjustment_requests;
create policy comp_adjustment_requests_active_delete on public.comp_adjustment_requests for delete to authenticated
  using (
    company_entity_id = public.active_company_id()
    and (
      public.is_exec_or_owner()
      or (created_by = auth.uid() and status = 'draft')
    )
  );

drop policy if exists comp_adjustment_request_activity_select on public.comp_adjustment_request_activity;
create policy comp_adjustment_request_activity_select on public.comp_adjustment_request_activity for select to authenticated
  using (exists (select 1 from public.comp_adjustment_requests r where r.id = comp_adjustment_request_activity.request_id));

drop policy if exists comp_adjustment_request_activity_insert on public.comp_adjustment_request_activity;
create policy comp_adjustment_request_activity_insert on public.comp_adjustment_request_activity for insert to authenticated
  with check (exists (select 1 from public.comp_adjustment_requests r where r.id = comp_adjustment_request_activity.request_id));

create or replace view public.comp_adjustment_requests_v
with (security_invoker = true) as
select
  r.*,
  e.name as employee_name,
  e.email as employee_email,
  e.job_title as employee_job_title,
  rp.name as requested_by_name,
  rp.email as requested_by_email,
  vp.name as reviewed_by_name,
  vp.email as reviewed_by_email
from public.comp_adjustment_requests r
join public.employees e on e.id = r.employee_id
left join public.profiles rp on rp.id = r.created_by
left join public.profiles vp on vp.id = r.reviewed_by;

revoke all on public.comp_adjustment_requests_v from anon;
grant select on public.comp_adjustment_requests_v to authenticated;


-- ---------------------------------------------------------------------------
-- 20260825120000_product_concept_structured_workflow.sql
-- Product Concepts: structured brief template, per-field evidence
-- classification (INPUT/DATA/ASSUMPTION/RECOMMENDATION with a qualitative
-- strength), provenance, and immutable revision history. Fully additive --
-- existing concepts, policies, and views keep working untouched; legacy
-- rows simply have the new columns null and no revisions.
-- ---------------------------------------------------------------------------
-- Product Concepts: structured template, evidence classification, and
-- revision lineage.
--
-- Why: Ask SILO got good at grounding a concept in real data, but the
-- interaction stayed free-form. Two problems showed up in real use:
--
--   1. Repeated refinement of ONE idea stamped several unrelated-looking
--      product_concepts rows. There was no way to tell "revision 3 of the
--      Black Friday youth cap" from "a second, different youth cap idea."
--   2. The concept row had no place to record HOW SOLID each value was.
--      A qty derived from a real comparable's 90-day sell-through and a
--      qty guessed from a thin analogy looked identical once saved.
--
-- This migration is additive only. Every existing column, policy, view,
-- and row keeps working exactly as before -- legacy concepts simply have
-- no revisions and empty evidence metadata, which every consumer treats
-- as "not recorded" rather than an error. No column is dropped, no type
-- changed, no historical row rewritten, and no fuzzy de-duplication is
-- attempted across concepts already saved (per the brief: ambiguous
-- historical duplicates are left intact -- this makes FUTURE revisions
-- clean rather than retroactively rewriting the past).
--
-- Two axes now exist on product_concepts and they are deliberately
-- separate -- conflating them was the main design risk here:
--   parent_concept_id  -- COLLECTION axis (20260821170000): sibling
--                         products sharing one strategic brief.
--   product_concept_revisions -- HISTORY axis (this migration): earlier
--                         states of the SAME concept over time.
-- A child of a collection has its own independent revision history; a
-- revision is never a child concept. Keeping history in its own table
-- (rather than as more product_concepts rows behind an is_current flag)
-- means every existing query -- product_concepts_v, the Ask SILO run_sql
-- reads, the future PO Builder dropdown -- keeps returning exactly one
-- row per real concept with no is_current filter to remember. That was
-- the deciding factor: an is_current design silently turns every
-- pre-existing concept query into a duplicate-row bug.

-- ---------------------------------------------------------------------------
-- 1. Structured template fields (all nullable, all additive)
-- ---------------------------------------------------------------------------
-- The pre-existing suggested_* columns stay exactly as they are and keep
-- their meaning; these sit alongside them and cover the parts of a real
-- concept brief that previously had nowhere to go except prose inside
-- `reasoning`. jsonb where the shape is naturally a list or key-value and
-- needs to stay queryable downstream; plain text where it is genuinely a
-- sentence.

alter table public.product_concepts
  -- Product/category, in products_master.product_type's own vocabulary
  -- (e.g. "Youth Cap", "Women"). Concept identity carried this only
  -- implicitly, inside the title/summary prose, which breaks the handoff
  -- into the rest of SILO: po_lines.product_type_snapshot feeds
  -- product_tracker.product_type via PO Builder's new-product tracker
  -- sync, and every comparable-launch query groups by product_type. A
  -- concept that cannot name its own category loses that categorization
  -- at the first hop out of chat.
  add column if not exists suggested_product_type text,

  -- Objective: why this product should exist at all.
  add column if not exists objective text,
  add column if not exists primary_goal text,

  -- Target customer beyond the existing audience/audience_tags columns.
  add column if not exists secondary_audience text,
  add column if not exists audience_rationale text,

  -- Historical evidence actually consulted, as structured items rather
  -- than prose, e.g.
  --   [{"label":"Youth food shorts", "metric":"units, first 90 days",
  --     "value":"2400", "source":"sales_by_day", "strength":"strong"}]
  add column if not exists historical_evidence jsonb,

  -- Overall qualitative confidence in the concept as a whole. Deliberately
  -- NOT a percentage -- see the evidence_strength check below.
  add column if not exists evidence_strength text,

  -- Recommended buy: the existing suggested_qty holds the number, this
  -- holds why that number and not another.
  add column if not exists buy_rationale text,

  -- Supply / factory reasoning beyond just suggested_factory_id.
  add column if not exists supply_notes text,
  add column if not exists supply_constraints text,

  -- Economics, e.g. {"unit_cost":12.40,"msrp":48,"gross_margin_pct":74,
  --                  "inventory_investment":22320,"revenue_expectation":86400}
  -- Any key absent means "not supported by data" -- never a guessed number.
  add column if not exists economics jsonb,

  -- Three-scenario forecast with the assumptions behind each, e.g.
  --   {"conservative":{"units":900,"revenue":43200,"assumptions":"..."},
  --    "base":{...}, "upside":{...}}
  add column if not exists forecast jsonb,

  -- Creative direction (distinct from marketing_angle, which is the
  -- one-line hook, and suggested_marketing_copy, which is draft copy).
  add column if not exists creative_story text,
  add column if not exists visual_direction text,
  add column if not exists brand_fit text,

  -- Risks/unknowns, e.g.
  --   [{"category":"data","detail":"no comparable launch with week-level revenue"}]
  add column if not exists risks jsonb,

  -- Fields the template asks for but data could not support, with the
  -- reason. Exists so "we don't know" is recorded explicitly instead of
  -- being indistinguishable from "nobody filled this in yet", e.g.
  --   [{"field":"economics.unit_cost","why":"no prior PO for this factory + product type"}]
  add column if not exists unknowns jsonb,

  -- Overall call + the next HUMAN decision needed to move this forward.
  add column if not exists recommendation text,
  add column if not exists recommendation_reasoning text,
  add column if not exists next_decision text,

  -- Per-field evidence classification: which of the four classes each
  -- important value belongs to, and how strong it is, e.g.
  --   {"suggested_qty":{"class":"RECOMMENDATION","strength":"moderate",
  --                     "note":"derived from youth cap 90-day sell-through"},
  --    "title":{"class":"INPUT"}}
  -- Keyed by concept column name so the UI can badge a value without a
  -- lookup table. A field absent from this object simply has no recorded
  -- classification -- which is exactly the state every legacy row is in.
  add column if not exists field_evidence jsonb,

  -- Provenance: enough metadata to answer "why did SILO recommend 1,800
  -- units?" later without exposing raw SQL by default, e.g.
  --   [{"claim":"suggested_qty","tables":["sales_by_day","launch_calendar"],
  --     "date_range":"2025-09-01..2026-08-01","metrics":["units_90d"],
  --     "skus":["YTH-CAP-001"],"note":"..."}]
  add column if not exists provenance jsonb,

  -- Set by whoever performs an UPDATE to describe that change in one
  -- line; the revision trigger below copies it onto the revision row it
  -- creates and it is then overwritten by the next change. Reading this
  -- column on the live row tells you what the most recent change was.
  add column if not exists revision_note text,

  -- Always equals the number of the revision the live row represents.
  -- Starts at 1; the trigger below increments it on every real change.
  add column if not exists current_revision_number integer not null default 1;

-- Qualitative strength labels only. The brief is explicit that fake
-- confidence percentages are worse than no number, because a computed-
-- looking "72% confident" invites exactly the false precision the whole
-- evidence-classification idea exists to prevent.
alter table public.product_concepts
  drop constraint if exists product_concepts_evidence_strength_check;
alter table public.product_concepts
  add constraint product_concepts_evidence_strength_check
  check (evidence_strength is null or evidence_strength in ('strong', 'moderate', 'early'));

alter table public.product_concepts
  drop constraint if exists product_concepts_primary_goal_check;
alter table public.product_concepts
  add constraint product_concepts_primary_goal_check
  check (primary_goal is null or primary_goal in (
    'revenue', 'margin', 'brand', 'acquisition', 'existing_demand', 'experiment'
  ));

alter table public.product_concepts
  drop constraint if exists product_concepts_recommendation_check;
alter table public.product_concepts
  add constraint product_concepts_recommendation_check
  check (recommendation is null or recommendation in (
    'proceed', 'proceed_with_changes', 'refine', 'hold', 'reject'
  ));

-- ---------------------------------------------------------------------------
-- 2. Revision history
-- ---------------------------------------------------------------------------
-- One row per SUPERSEDED state of a concept. The live product_concepts row
-- is always the current revision and is never duplicated in here, so
-- "give me the current concept" stays a plain select on product_concepts
-- with no filtering -- the property that makes this design non-breaking.
--
-- Immutable by construction: there are no insert/update/delete policies on
-- this table at all, and the only writer is the SECURITY DEFINER trigger
-- below. Same stance as sample_notification_log (function-written, never
-- client-written). Preserving prior concept work is a hard requirement of
-- the brief, so it is enforced in the schema rather than by convention.

create table if not exists public.product_concept_revisions (
  id                     uuid primary key default gen_random_uuid(),
  concept_id             uuid not null references public.product_concepts(id) on delete cascade,
  company_entity_id      uuid references public.entities(id),

  -- The revision number this snapshot represents (i.e. the number the
  -- concept carried BEFORE the change that created this row).
  revision_number        integer not null,

  -- The immediately-previous revision row, giving an explicit chain in
  -- addition to the implicit revision_number ordering.
  supersedes_revision_id uuid references public.product_concept_revisions(id) on delete set null,

  -- Full to_jsonb() of the concept row as it was at this revision.
  snapshot               jsonb not null,

  -- Column names whose values actually changed in the update that
  -- superseded this snapshot -- lets a diff view avoid re-comparing blobs.
  changed_fields         text[] not null default '{}',

  -- One-line description of the change, sourced from the concept's
  -- revision_note at update time.
  change_summary         text,

  created_by             uuid references public.profiles(id),
  created_at             timestamptz not null default now(),

  unique (concept_id, revision_number)
);

create index if not exists product_concept_revisions_concept_idx
  on public.product_concept_revisions (concept_id, revision_number desc);

create index if not exists product_concept_revisions_company_idx
  on public.product_concept_revisions (company_entity_id, created_at desc);

alter table public.product_concept_revisions enable row level security;

-- Read follows the parent concept's own visibility. No write policies
-- exist on purpose: history is written only by the trigger below.
drop policy if exists product_concept_revisions_select on public.product_concept_revisions;
create policy product_concept_revisions_select on public.product_concept_revisions
  for select using (company_entity_id = active_company_id());

revoke all on public.product_concept_revisions from anon;
grant select on public.product_concept_revisions to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Revision trigger
-- ---------------------------------------------------------------------------
-- Fires on every real UPDATE of a concept: snapshots the OLD state into
-- product_concept_revisions and advances the live row's revision number.
--
-- SECURITY DEFINER because product_concept_revisions intentionally has no
-- INSERT policy for anyone -- history must be recorded whether the update
-- came from the Ask SILO edge function, a page, or hand-written SQL, and
-- must not be suppressible by the person making the change. It only ever
-- writes a copy of a row the caller was already permitted to update (RLS
-- on product_concepts has already passed by the time this runs), so it
-- grants no read or write reach the caller did not already have.
--
-- BEFORE UPDATE rather than AFTER so it can set NEW.current_revision_number
-- in the same pass; the inserted snapshot is of OLD, which is complete and
-- final at this point regardless.

create or replace function public.record_product_concept_revision()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_changed  text[];
  v_previous uuid;
begin
  -- Ignore no-op updates (a PostgREST patch that sets a column to the
  -- value it already had would otherwise mint an empty revision).
  if to_jsonb(old.*) - 'updated_at' - 'current_revision_number' - 'revision_note'
     = to_jsonb(new.*) - 'updated_at' - 'current_revision_number' - 'revision_note' then
    return new;
  end if;

  select coalesce(array_agg(n.key order by n.key), '{}'::text[])
    into v_changed
  from jsonb_each(to_jsonb(new.*)) n(key, value)
  where n.key not in ('updated_at', 'current_revision_number', 'revision_note')
    and n.value is distinct from (to_jsonb(old.*) -> n.key);

  select id into v_previous
  from public.product_concept_revisions
  where concept_id = old.id
  order by revision_number desc
  limit 1;

  insert into public.product_concept_revisions (
    concept_id, company_entity_id, revision_number, supersedes_revision_id,
    snapshot, changed_fields, change_summary, created_by
  ) values (
    old.id,
    old.company_entity_id,
    old.current_revision_number,
    v_previous,
    to_jsonb(old.*),
    v_changed,
    new.revision_note,
    auth.uid()
  );

  new.current_revision_number := old.current_revision_number + 1;
  return new;
end;
$$;

-- Named with the trg_ prefix used elsewhere in this schema. Ordering
-- against the existing set_updated_at BEFORE UPDATE trigger does not
-- matter: this one ignores updated_at entirely when diffing.
drop trigger if exists trg_product_concept_revision on public.product_concepts;
create trigger trg_product_concept_revision
  before update on public.product_concepts
  for each row execute function public.record_product_concept_revision();

-- ---------------------------------------------------------------------------
-- 4. Views
-- ---------------------------------------------------------------------------
-- product_concepts_v gains the new columns.
--
-- DROP then CREATE rather than CREATE OR REPLACE: replace can only APPEND
-- columns, never insert one into the middle, so re-running this migration
-- after adding a column anywhere but the end fails with "cannot change
-- name of view column X to Y" -- hit for real while adding
-- suggested_product_type here. Dropping first makes the migration
-- re-runnable no matter how the column list is later reordered. Safe
-- because nothing in the database depends on this view (it is read by
-- Ask SILO queries and the UI, not by other views/matviews), and the
-- grants below are reissued immediately after.

drop view if exists public.product_concepts_v;
create view public.product_concepts_v
with (security_invoker = true) as
select
  c.id,
  c.company_entity_id,
  c.created_by,
  creator.name as created_by_name,
  c.approved_by,
  approver.name as approved_by_name,
  c.approved_at,
  c.title,
  c.concept_summary,
  c.marketing_angle,
  c.audience,
  c.audience_tags,
  c.suggested_qty,
  c.suggested_factory_id,
  f.factory_name as suggested_factory_name,
  c.suggested_channels,
  c.suggested_retail_dtc_notes,
  c.suggested_launch_date,
  c.suggested_launch_notes,
  c.reasoning,
  c.notes,
  c.status,
  c.created_at,
  c.updated_at,
  c.reference_image_urls,
  c.resulting_po_header_id,
  po.po_name as resulting_po_name,
  c.suggested_size_breakdown,
  c.suggested_channel_split,
  c.suggested_launch_time,
  c.suggested_marketing_spend,
  c.suggested_weekly_revenue_projection,
  c.suggested_email_sms_plan,
  c.suggested_marketing_copy,
  c.parent_concept_id,
  parent.title as parent_title,
  -- structured template (20260825120000)
  c.suggested_product_type,
  c.objective,
  c.primary_goal,
  c.secondary_audience,
  c.audience_rationale,
  c.historical_evidence,
  c.evidence_strength,
  c.buy_rationale,
  c.supply_notes,
  c.supply_constraints,
  c.economics,
  c.forecast,
  c.creative_story,
  c.visual_direction,
  c.brand_fit,
  c.risks,
  c.unknowns,
  c.recommendation,
  c.recommendation_reasoning,
  c.next_decision,
  c.field_evidence,
  c.provenance,
  c.revision_note,
  c.current_revision_number,
  (select count(*) from public.product_concept_revisions r where r.concept_id = c.id) as revision_count
from public.product_concepts c
left join public.profiles creator on creator.id = c.created_by
left join public.profiles approver on approver.id = c.approved_by
left join public.factories f on f.id = c.suggested_factory_id
left join public.po_headers po on po.id = c.resulting_po_header_id
left join public.product_concepts parent on parent.id = c.parent_concept_id;

revoke all on public.product_concepts_v from anon;
grant select on public.product_concepts_v to authenticated;

-- History with author names and the concept's title, for a revision
-- drawer or an "how did this concept evolve" question in chat.
drop view if exists public.product_concept_revisions_v;
create view public.product_concept_revisions_v
with (security_invoker = true) as
select
  r.id,
  r.concept_id,
  c.title as concept_title,
  r.company_entity_id,
  r.revision_number,
  r.supersedes_revision_id,
  r.changed_fields,
  r.change_summary,
  r.snapshot,
  r.created_by,
  p.name as created_by_name,
  r.created_at
from public.product_concept_revisions r
left join public.product_concepts c on c.id = r.concept_id
left join public.profiles p on p.id = r.created_by;

revoke all on public.product_concept_revisions_v from anon;
grant select on public.product_concept_revisions_v to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Ask SILO schema catalog
-- ---------------------------------------------------------------------------
-- Required after any migration that changes public tables/views, per
-- 20260821210000_silo_chat_schema_catalog.sql. Auto-generates the column
-- lists for the new table/views and refreshes the changed ones; the
-- curated descriptions below are what the model actually reads for
-- meaning, so they are set explicitly rather than left to drift.

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['concepts','product','draft','idea','brief','revision','evidence'],
  description = $d$Ask SILO's Product Concepts. ONE row per real concept, always the CURRENT state -- superseded states live in product_concept_revisions, so this table never needs an is_current filter and never returns the same concept twice. Two independent axes: parent_concept_id groups a COLLECTION (sibling products sharing one strategic brief -- parent holds angle/audience/timing/spend, children hold title/qty/factory/size), while revision history is the separate time axis. suggested_product_type names the category in products_master.product_type's own vocabulary (e.g. "Youth Cap") and is what carries into po_lines.product_type_snapshot when a concept becomes a PO. Beyond the suggested_* draft fields it carries a structured brief: objective/primary_goal, historical_evidence, economics, forecast (conservative/base/upside), risks, unknowns, recommendation/next_decision, plus field_evidence (per-field INPUT/DATA/ASSUMPTION/RECOMMENDATION classification with a qualitative strength) and provenance (which tables/date ranges/metrics backed each claim). evidence_strength is qualitative -- strong/moderate/early, never a percentage. Legacy concepts created before 2026-08-25 have these columns null and no revisions; that means "not recorded", not "zero". product_concepts_v adds creator/approver/factory/parent names and revision_count.$d$
where relname = 'product_concepts';

update public.silo_chat_schema_catalog set
  keywords = array['concepts','revision','history','lineage','version','changes'],
  description = $d$Immutable history for product_concepts -- one row per SUPERSEDED state, written only by a database trigger (no client can insert, update, or delete). snapshot is the full concept row as it was; revision_number is the number the concept carried at that point; changed_fields/change_summary describe the edit that replaced it; supersedes_revision_id chains to the prior revision. The CURRENT state is never in here -- it is the live product_concepts row. Query this only when a user explicitly asks about history/how a concept changed; product_concept_revisions_v adds the concept title and author name.$d$
where relname = 'product_concept_revisions';

update public.silo_chat_schema_catalog set
  keywords = array['concepts','revision','history','lineage','version'],
  description = $d$product_concept_revisions with the concept's title and the author's name joined in. Same rule as the base table: superseded states only, never the current one.$d$
where relname = 'product_concept_revisions_v';


-- ---------------------------------------------------------------------------
-- 20260825150000_chat_readonly_query_whitespace_fix.sql
-- Ask SILO run_sql guard: trim() strips spaces only, so a query beginning
-- with a newline (how a model formats a multi-line CTE) was rejected as
-- "not a SELECT". Normalises leading whitespace/comments and a single
-- trailing semicolon before the check; rejections and limits unchanged.
-- ---------------------------------------------------------------------------
-- Ask SILO run_sql: stop rejecting valid queries over leading whitespace.
--
-- Bug: the guard in chat_run_readonly_query used `trim(query)`, and
-- Postgres `trim()` strips SPACES ONLY -- not newlines or tabs. A query
-- beginning with a newline (exactly how a model formats a multi-line CTE,
-- which the system prompt explicitly instructs it to write) therefore
-- failed the `^(select|with)` check and was rejected with:
--
--     Only a single SELECT or WITH (read-only) statement is allowed
--
-- That message describes the wrong problem. The caller reads it as "your
-- statement isn't a SELECT", rewrites the query, formats it across lines
-- again, and fails identically -- a loop that burns tool rounds and ends
-- with the model correctly refusing to guess.
--
-- Observed live 2026-08-25: a Product Concepts phase-2 pass recorded six
-- fields (size breakdown, channel split, marketing spend, weekly revenue,
-- marketing copy, unit cost) as unknown, each citing "repeated query
-- tooling error" / "query not completed this session". Verified by
-- reproduction: 'select 1 as ok' succeeds, E'\nselect 1 as ok' does not.
--
-- Also handled here, same class of false rejection:
--   - leading SQL comments (`-- what this does` before the SELECT)
--   - a single trailing semicolon, which is natural to write and harmless
--     once stripped
--
-- Security posture is unchanged, and if anything tightened: the statement
-- is normalised BEFORE the ^(select|with) test, so the test now sees the
-- real first keyword instead of being defeated by whitespace. Anything
-- that does not genuinely begin with SELECT/WITH after normalisation is
-- still rejected, internal semicolons are still rejected, the 10s
-- statement timeout and 500-row cap are untouched, and the function
-- remains non-SECURITY-DEFINER so RLS continues to scope every read to
-- the calling user.

create or replace function public.chat_run_readonly_query(query text)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  result  jsonb;
  trimmed text;
begin
  -- Normalise: strip any leading run of whitespace and/or SQL comments,
  -- then trailing whitespace. btrim with an explicit character set --
  -- the bare trim()/btrim() default is a space, which was the bug.
  trimmed := btrim(
    regexp_replace(query, '^(\s+|--[^\n]*(\n|$)|/\*.*?\*/)+', ''),
    E' \t\r\n'
  );

  -- One trailing semicolon is fine; strip it rather than rejecting the
  -- whole statement over it. Anything beyond that still trips the
  -- multi-statement guard below.
  if right(trimmed, 1) = ';' then
    trimmed := btrim(left(trimmed, length(trimmed) - 1), E' \t\r\n');
  end if;

  if trimmed !~* '^(select|with)\s' then
    -- Echo what was actually parsed. The old message named the wrong
    -- problem and gave the caller nothing to correct against.
    raise exception
      'Only a single SELECT or WITH (read-only) statement is allowed (parsed statement began: %)',
      left(coalesce(nullif(trimmed, ''), '<empty>'), 40);
  end if;

  if trimmed ~ ';' then
    raise exception 'Statement must not contain a semicolon (single statement only)';
  end if;

  set local statement_timeout = '10s';

  execute format(
    'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) user_query limit 500) t',
    trimmed
  ) into result;

  return result;
end;
$function$;


-- ---------------------------------------------------------------------------
-- 20260825140000_product_concept_phase.sql
-- Product Concepts: phase ('core_draft' | 'full_brief') as real state
-- rather than system-prompt text, orthogonal to status. Deterministic
-- backfill from existing launch-plan columns, with the revision trigger
-- suspended for that one statement so migration bookkeeping does not
-- appear as edit history.
-- ---------------------------------------------------------------------------
-- Product Concepts: phase as real state, not model discretion.
--
-- Why: the two-phase flow (fast core draft, then the full launch-plan
-- brief only once asked) existed ONLY as system-prompt text. Nothing
-- recorded which phase a concept was at, so:
--   - the UI could not offer "build out the full plan" as a control; the
--     model had to remember to ask, and live it sometimes asked for
--     permission it had already been told not to ask for
--   - a concepts list has no way to show a sketch vs. a finished brief
--   - "is this done?" was answerable only by eyeballing which columns
--     happen to be null
--
-- phase is deliberately ORTHOGONAL to status. status is the approval axis
-- (draft -> approved -> archived); phase is the completeness axis
-- (core_draft -> full_brief). A concept can be an approved core draft, or
-- a full brief still awaiting sign-off. Collapsing them into one column
-- would make both meanings worse.

alter table public.product_concepts
  add column if not exists phase text not null default 'core_draft';

alter table public.product_concepts
  drop constraint if exists product_concepts_phase_check;
alter table public.product_concepts
  add constraint product_concepts_phase_check
  check (phase in ('core_draft', 'full_brief'));

-- Deterministic, additive backfill (the brief permits exactly this, and
-- forbids fuzzy rewriting of history): a concept that already carries any
-- phase-2 launch-plan field was, by definition, built out.
--
-- The revision trigger is suspended for this one statement. A backfill is
-- bookkeeping, not a human editing a concept -- minting a revision on
-- every historical row would bury real edit history under migration
-- noise, and auth.uid() is null in migration context so those revisions
-- would be unattributed anyway. Ordinary phase changes made later by a
-- person or the edge function DO record a revision, which is correct:
-- core_draft -> full_brief is a real state change worth keeping.
alter table public.product_concepts disable trigger trg_product_concept_revision;

update public.product_concepts
set phase = 'full_brief'
where phase = 'core_draft'
  and (
    suggested_size_breakdown is not null
    or suggested_channel_split is not null
    or suggested_marketing_spend is not null
    or suggested_weekly_revenue_projection is not null
    or suggested_email_sms_plan is not null
    or suggested_marketing_copy is not null
  );

alter table public.product_concepts enable trigger trg_product_concept_revision;

create index if not exists product_concepts_company_phase_idx
  on public.product_concepts (company_entity_id, phase, status, updated_at desc);

-- DROP + CREATE, not CREATE OR REPLACE -- replace cannot insert a column
-- into the middle of a view's select list, and this migration must stay
-- re-runnable regardless of future column ordering (see the note in
-- 20260825120000). Nothing in the database depends on these views.
drop view if exists public.product_concepts_v;
create view public.product_concepts_v
with (security_invoker = true) as
select
  c.id,
  c.company_entity_id,
  c.created_by,
  creator.name as created_by_name,
  c.approved_by,
  approver.name as approved_by_name,
  c.approved_at,
  c.title,
  c.concept_summary,
  c.marketing_angle,
  c.audience,
  c.audience_tags,
  c.suggested_qty,
  c.suggested_factory_id,
  f.factory_name as suggested_factory_name,
  c.suggested_channels,
  c.suggested_retail_dtc_notes,
  c.suggested_launch_date,
  c.suggested_launch_notes,
  c.reasoning,
  c.notes,
  c.status,
  c.phase,
  c.created_at,
  c.updated_at,
  c.reference_image_urls,
  c.resulting_po_header_id,
  po.po_name as resulting_po_name,
  c.suggested_size_breakdown,
  c.suggested_channel_split,
  c.suggested_launch_time,
  c.suggested_marketing_spend,
  c.suggested_weekly_revenue_projection,
  c.suggested_email_sms_plan,
  c.suggested_marketing_copy,
  c.parent_concept_id,
  parent.title as parent_title,
  c.suggested_product_type,
  c.objective,
  c.primary_goal,
  c.secondary_audience,
  c.audience_rationale,
  c.historical_evidence,
  c.evidence_strength,
  c.buy_rationale,
  c.supply_notes,
  c.supply_constraints,
  c.economics,
  c.forecast,
  c.creative_story,
  c.visual_direction,
  c.brand_fit,
  c.risks,
  c.unknowns,
  c.recommendation,
  c.recommendation_reasoning,
  c.next_decision,
  c.field_evidence,
  c.provenance,
  c.revision_note,
  c.current_revision_number,
  (select count(*) from public.product_concept_revisions r where r.concept_id = c.id) as revision_count,
  (select count(*) from public.product_concepts ch where ch.parent_concept_id = c.id) as child_count
from public.product_concepts c
left join public.profiles creator on creator.id = c.created_by
left join public.profiles approver on approver.id = c.approved_by
left join public.factories f on f.id = c.suggested_factory_id
left join public.po_headers po on po.id = c.resulting_po_header_id
left join public.product_concepts parent on parent.id = c.parent_concept_id;

revoke all on public.product_concepts_v from anon;
grant select on public.product_concepts_v to authenticated;

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['concepts','product','draft','idea','brief','revision','evidence','phase'],
  description = $d$Ask SILO's Product Concepts. ONE row per real concept, always the CURRENT state -- superseded states live in product_concept_revisions, so this table never needs an is_current filter and never returns the same concept twice. TWO ORTHOGONAL AXES OF STATE: status is approval (draft -> approved -> archived); phase is completeness (core_draft = title/angle/qty/factory/timing only; full_brief = the launch-plan fields are filled in too). An approved core_draft and an unapproved full_brief are both normal. A third axis, parent_concept_id, groups a COLLECTION (sibling products sharing one strategic brief -- parent holds angle/audience/timing/spend, children hold title/qty/factory/size); revision history is a fourth, time axis. suggested_product_type names the category in products_master.product_type's own vocabulary (e.g. "Youth Cap") and is what carries into po_lines.product_type_snapshot when a concept becomes a PO. Beyond the suggested_* draft fields it carries a structured brief: objective/primary_goal, historical_evidence, economics, forecast (conservative/base/upside), risks, unknowns, recommendation/next_decision, plus field_evidence (per-field INPUT/DATA/ASSUMPTION/RECOMMENDATION classification with a qualitative strength) and provenance (which tables/date ranges/metrics backed each claim). evidence_strength is qualitative -- strong/moderate/early, never a percentage. Legacy concepts created before 2026-08-25 have these columns null and no revisions; that means "not recorded", not "zero". product_concepts_v adds creator/approver/factory/parent names, revision_count and child_count.$d$
where relname = 'product_concepts';


-- ---------------------------------------------------------------------------
-- 20260825170000_chat_catalog_rollup_descriptions.sql
-- Ask SILO schema catalog: describe the pre-aggregated rollups so the model
-- can find them (5 of 6 had no description and no keywords, so they were
-- unscoreable and it fell back to the 567 MB / 2 GB raw tables), and hide
-- the matviews, which authenticated cannot select at all.
-- ---------------------------------------------------------------------------
-- Ask SILO: teach the schema catalog about the pre-aggregated rollups.
--
-- Observed live: asked for a size curve and a store split, the model went
-- to shopify_order_lines (567 MB) and sales_by_day (2 GB) every time,
-- never to the rollups built for exactly those questions. Measured on the
-- same size-curve question:
--
--   sales_velocity_by_sku_location_v      96.7 ms   (1,805 buffers, all cached)
--   shopify_order_lines + shopify_orders  795.3 ms  (8,377 buffers, 1,334 disk reads)
--
-- 8x, and the slow path touches disk -- which on a colder cache or a
-- broader product match is how a query reaches the 10s statement timeout
-- and gets abandoned.
--
-- Root cause is in this table, not in the model. buildSchemaSection()
-- scores a relation by name (+5), keywords (+3) and description (+1). Five
-- of the six rollups had NO description and NO keywords, so they could
-- only ever match on their own name -- never surfacing for "size",
-- "channel", "velocity" or "sell-through". They fell through to the
-- one-line index, where their line renders effectively blank because it is
-- built from the description. The model was shown
-- "- sales_sku_location_rollup_mv (matview)" and nothing else, while
-- shopify_order_lines carried a rich keyworded entry. It picked the only
-- thing it could see described.
--
-- Two fixes here:
--   1. Hide the three _mv entries. `authenticated` has no SELECT on any
--      matview (correctly -- matviews cannot carry RLS, so direct access
--      would bypass tenant scoping). Advertising them can only produce a
--      permission error and a wasted tool round. The _v wrappers are the
--      supported path; they are security_invoker and filter on
--      active_company_id().
--   2. Give the _v rollups descriptions that say what grain they hold,
--      how fast they are, and when NOT to use them.
--
-- Deliberately honest about which are actually fast: only
-- sales_velocity_by_sku_location_v and sales_monthly_product_type_rollup_v
-- read from a materialized view. sales_sku_location_rollup_v and
-- sales_monthly_location_rollup_v aggregate live from sales_by_day despite
-- the matching _mv names (228 ms on an indexed SKU filter, worse
-- unfiltered) -- telling the model they are "fast rollups" would just
-- move the problem.

-- 1. Matviews are not client-selectable; keep them out of the model's index.
update public.silo_chat_schema_catalog set is_hidden = true
where relname in (
  'sales_velocity_by_sku_location_mv',
  'sales_sku_location_rollup_mv',
  'sales_monthly_product_type_rollup_mv',
  'inventory_on_hand_current_mv'
);

-- 2. The genuinely pre-computed paths.

update public.silo_chat_schema_catalog set
  keywords = array['velocity','sell-through','size','size curve','sizes','store','location','channel','split','90 days','fast','rollup'],
  description = $d$FASTEST path for "how fast does this sell" and "what did a comparable product do in its first 90 days" -- units are PRE-COMPUTED per variant SKU per location, so prefer this over grouping sales_by_day or shopify_order_lines yourself (measured 8x faster on a size-curve question, and it stays in cache instead of hitting disk). Columns: variant_sku, product_name, location_tag, qty_7d/qty_30d/qty_90d/qty_120d/qty_365d, matching avg_day_* rates, last_sold_date. qty_90d already IS the 90-day sell-through figure -- do not recompute it from raw sales. SIZE CURVE: variant_sku encodes size as its second dash-separated segment (01-M-CoopClassicBlack, 01-2XL-CoopClassicBlack, 12-L-CoopClassic-Youth), so split_part(variant_sku,'-',2) gives a size breakdown directly, with no need to touch order lines. STORE/CHANNEL SPLIT: group by location_tag. No day-level detail here -- if you genuinely need per-day movement, fall back to sales_by_day_verification_v.$d$
where relname = 'sales_velocity_by_sku_location_v';

update public.silo_chat_schema_catalog set
  keywords = array['monthly','seasonality','season','product type','category','channel','mix','trend','rollup','fast'],
  description = $d$Pre-computed monthly sales by location, channel and product_type: units, gross, discounts, refunds, net, total_sales, unique_skus, avg_net_per_unit, month_start/month_key. FASTEST path for seasonality by category ("when does this product type actually sell"), channel mix over time, and month-over-month movement -- prefer it over grouping sales_by_day yourself. Note this is real observed seasonality: when products_master has no peak_start_month/peak_end_month for a category, this view can still answer the timing question from what actually sold, rather than reporting the season as unknown.$d$
where relname = 'sales_monthly_product_type_rollup_v';

-- 3. The live-aggregating ones -- useful, but not the fast path. Saying so
--    explicitly matters: their _mv-sounding names imply otherwise.

update public.silo_chat_schema_catalog set
  keywords = array['sku','location','lifetime','totals','first sold','last sold'],
  description = $d$All-time units/gross/net per SKU per location, with first_sold_date and last_sold_date -- useful for lifetime totals and for finding when a product actually started selling (e.g. to bound a launch window). Aggregates LIVE from sales_by_day despite the name, so it is not pre-computed: filter it (sku/location) rather than scanning it whole. For velocity or a size curve prefer sales_velocity_by_sku_location_v, which is genuinely pre-computed.$d$
where relname = 'sales_sku_location_rollup_v';

update public.silo_chat_schema_catalog set
  keywords = array['monthly','location','store','totals','trend'],
  description = $d$Monthly units/gross/net per location. Aggregates LIVE from sales_by_day, so it is not pre-computed -- for category or channel seasonality prefer sales_monthly_product_type_rollup_v, which is.$d$
where relname = 'sales_monthly_location_rollup_v';

-- 4. Point the raw tables at the faster alternative, so the model has the
--    comparison in front of it at the moment it is choosing.

update public.silo_chat_schema_catalog set
  description = coalesce(description, '') || $d$ SPEED: this is the raw 567 MB line-item table. For a size curve, unit velocity or a store/channel split, sales_velocity_by_sku_location_v answers the same question from pre-computed figures roughly 8x faster -- come here only for genuinely basket-level questions (what was bought together, attach rate, per-order discounting) that no rollup can answer.$d$
where relname = 'shopify_order_lines'
  and coalesce(description, '') not like '%SPEED:%';

update public.silo_chat_schema_catalog set
  description = coalesce(description, '') || $d$ SPEED: 2 GB and day-grain. If you only need totals, velocity or a size curve, sales_velocity_by_sku_location_v is pre-computed and far faster; come here for per-day detail or for date ranges spanning the pre-API history.$d$
where relname = 'sales_by_day'
  and coalesce(description, '') not like '%SPEED:%';


-- ---------------------------------------------------------------------------
-- 20260825190000_chat_catalog_source_coverage_reality.sql
-- Ask SILO schema catalog: describe what each source ACTUALLY contains
-- today. launch_calendar's brief fields are empty across all 51 rows, so
-- grounding angle/audience/revenue there costs a round and returns nothing
-- -- and reporting their absence as a concept risk is noise. Also records
-- the ad-data coverage boundaries (marketing_kpis_daily from 2025-08-14;
-- meta_ad_performance_daily only ~7 weeks).
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- 20260825210000_concept_to_po_links.sql
-- Concept -> PO -> Launch links: po_concept_links (many concepts can share
-- one PO when they share a factory), po_lines.source_concept_id for
-- per-line attribution, launch_calendar.source_concept_id, and
-- product_concept_outcomes_v ("what did this concept become").
-- ---------------------------------------------------------------------------
-- Concept -> PO -> Launch: the first hop, and the links the rest hangs off.
--
-- The intended lifecycle is concept (strategy) -> PO (committed reality,
-- with a human approving and ADJUSTING the buy) -> launch (brief =
-- strategy + committed numbers) -> actuals measured against it. The PO
-- gate is load-bearing, not a formality: quantity, factory and dates all
-- move during it. Pre-filling a launch straight from a concept would
-- record draft numbers as the objective and then measure actuals against
-- a target the PO had already changed.
--
-- Cardinality, learned the hard way earlier in this design: a single
-- back-pointer (po_headers.source_concept_id) cannot express "combine
-- three concepts into one buy", which is the normal case for a collection
-- whose products share a factory. po_headers.factory_id is a single FK --
-- one PO is one factory -- so a collection spanning two factories is
-- necessarily two POs no matter how this is modelled. Hence a join table
-- with two real foreign keys. This is NOT the polymorphic
-- (target_table, target_id) shape that cannot carry referential
-- integrity; both sides are typed.
--
-- product_concepts.resulting_po_header_id (20260821140000) is left alone
-- and stays unused: it encodes one-PO-per-concept, the wrong direction and
-- the wrong cardinality. Deliberately not dropped here -- removing it is a
-- separate decision, and nothing reads it today.

-- ---------------------------------------------------------------------------
-- 1. Which concepts a PO was built from
-- ---------------------------------------------------------------------------
create table if not exists public.po_concept_links (
  id                uuid primary key default gen_random_uuid(),
  po_header_id      uuid not null references public.po_headers(id) on delete cascade,
  concept_id        uuid not null references public.product_concepts(id) on delete restrict,
  company_entity_id uuid references public.entities(id),
  created_by        uuid references public.profiles(id),
  created_at        timestamptz not null default now(),
  unique (po_header_id, concept_id)
);

-- on delete restrict on concept_id, not cascade: once a concept has become
-- a real buy, deleting it would silently erase why that PO exists. The
-- concept can still be archived.

create index if not exists po_concept_links_po_idx on public.po_concept_links (po_header_id);
create index if not exists po_concept_links_concept_idx on public.po_concept_links (concept_id);

alter table public.po_concept_links enable row level security;

drop policy if exists po_concept_links_select on public.po_concept_links;
create policy po_concept_links_select on public.po_concept_links
  for select using (company_entity_id = active_company_id());

-- Writes follow the PO's own gate: creating this link is part of building
-- a PO, so it uses the same permission PO Builder already requires.
drop policy if exists po_concept_links_insert on public.po_concept_links;
create policy po_concept_links_insert on public.po_concept_links
  for insert with check (company_entity_id = active_company_id() and po_builder_can_write());

drop policy if exists po_concept_links_delete on public.po_concept_links;
create policy po_concept_links_delete on public.po_concept_links
  for delete using (company_entity_id = active_company_id() and po_builder_can_write());

drop trigger if exists stamp_created_by on public.po_concept_links;
create trigger stamp_created_by before insert on public.po_concept_links
  for each row execute function public.stamp_created_by();

revoke all on public.po_concept_links from anon;
grant select, insert, delete on public.po_concept_links to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Line-level attribution
-- ---------------------------------------------------------------------------
-- Which concept produced this specific PO line. The header link says which
-- concepts fed the buy; this says which line came from which -- needed
-- because when three concepts combine into one PO their evidence strength
-- differs per line, and a reviewer approving the buy should be able to see
-- that line 3 came from an 'early'-evidence concept.
alter table public.po_lines
  add column if not exists source_concept_id uuid references public.product_concepts(id) on delete set null;

create index if not exists po_lines_source_concept_idx on public.po_lines (source_concept_id);

-- ---------------------------------------------------------------------------
-- 3. Launch <- concept
-- ---------------------------------------------------------------------------
-- launch_calendar.linked_po_id already exists (and is used by 0 of 51
-- rows). For a collection the launch corresponds to the PARENT concept --
-- one themed drop, several products, potentially several POs -- so the
-- launch links to the concept directly rather than being inferred through
-- whichever PO happened to be first.
alter table public.launch_calendar
  add column if not exists source_concept_id uuid references public.product_concepts(id) on delete set null;

create index if not exists launch_calendar_source_concept_idx on public.launch_calendar (source_concept_id);

-- ---------------------------------------------------------------------------
-- 4. What a concept became
-- ---------------------------------------------------------------------------
-- Answers "did this idea ever turn into anything" without the caller
-- needing to know the link topology.
create or replace view public.product_concept_outcomes_v
with (security_invoker = true) as
select
  c.id as concept_id,
  c.title,
  c.status,
  c.phase,
  c.parent_concept_id,
  (select count(*) from public.po_concept_links l where l.concept_id = c.id) as po_count,
  (select count(*) from public.po_lines pl where pl.source_concept_id = c.id) as po_line_count,
  (select coalesce(sum(pl.qty), 0) from public.po_lines pl where pl.source_concept_id = c.id) as units_ordered,
  (select min(h.expected_arrival_date)
     from public.po_concept_links l join public.po_headers h on h.id = l.po_header_id
    where l.concept_id = c.id) as earliest_expected_arrival,
  (select count(*) from public.launch_calendar lc where lc.source_concept_id = c.id) as launch_count
from public.product_concepts c;

revoke all on public.product_concept_outcomes_v from anon;
grant select on public.product_concept_outcomes_v to authenticated;

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['concept','po','purchase order','link','became','origin'],
  description = $d$Join table recording which product concepts a purchase order was built from. Many-to-one on purpose: several concepts can combine into ONE PO when they share a factory (po_headers.factory_id is a single FK, so one PO is always one factory, and a collection spanning two factories is necessarily two POs). po_lines.source_concept_id gives the finer, per-line attribution. Use product_concept_outcomes_v to ask "what did this concept become" without joining these yourself.$d$
where relname = 'po_concept_links';

update public.silo_chat_schema_catalog set
  keywords = array['concept','outcome','became','po','launch','units ordered'],
  description = $d$What each product concept actually turned into: how many POs it fed, how many PO lines and units were ordered from it, the earliest expected arrival across those POs, and how many launches reference it. The quickest way to answer "did this idea ever become a real buy" or "which concepts are still just drafts".$d$
where relname = 'product_concept_outcomes_v';


-- ---------------------------------------------------------------------------
-- 20260825230000_chat_catalog_po_keywords.sql
-- Ask SILO catalog: po_headers/po_lines scored ZERO on a demand-planning
-- question about "PO's placed", costing four of eight tool rounds to
-- information_schema discovery and a wrong column guess. Keywords now cover
-- the words people use; note that the tokeniser drops anything under four
-- characters, so the keyword "po" could never match.
-- ---------------------------------------------------------------------------
-- Make the PO tables findable by the words people actually use.
--
-- A live demand-planning question ("...given current on hand by category,
-- PO's placed in system, and define gap needed to fill") scored po_headers
-- and po_lines at ZERO, so both fell to the one-line index with no column
-- list. The model spent three of its eight queries on information_schema
-- discovering their columns, then guessed a non-existent total_units on
-- po_headers and had to retry -- four of eight rounds gone before any real
-- analysis ran. The analysis it eventually produced was sound; it just had
-- half the budget to do it in.
--
-- Two causes, and the second is the interesting one:
--   1. The keywords ('purchase','order','po','factory','incoming','buy')
--      did not include the vocabulary of the question -- "placed",
--      "in system", "committed", "on order", "pipeline".
--   2. buildSchemaSection tokenises on [a-z0-9_]{4,}, so the token "po" is
--      DROPPED before scoring happens. A keyword shorter than four
--      characters can never match anything -- it is dead weight in the
--      array, and "po" was the one keyword most likely to be typed.
--
-- Verified against the real scoring for that exact question:
--   po_headers                   0 -> 11   (index only -> full detail)
--   po_lines                     0 -> 16   (index only -> full detail)
--   inventory_on_hand_current_v 10 -> 25   (now top-ranked)
--   v_po_incoming_summary   absent -> 8    (now surfaced at all)
--
-- po_headers' description also now names the total_units trap directly, so
-- the wrong guess is avoided even when it lands in the index rather than
-- in full detail.

update public.silo_chat_schema_catalog set
  keywords = array['purchase','purchases','order','orders','ordered','placed','committed','incoming','inbound','pipeline','open orders','on order','buy','buying','factory','vendor','supplier','arrival','demand','planning'],
  description = $d$Purchase order headers -- what has been ORDERED but may not have arrived yet, which is what "POs placed", "on order", "committed" and "incoming" all mean. po_lines joins on po_lines.po_header_id = po_headers.id (NOT po_id). Real columns: id, po_name, factory_id, order_date, req_ship_date, expected_arrival_date, date_bucket, status, wholesale_triggered, is_new_product_po, notes, internal_notes, created_at, updated_at, created_by. There is NO total_units or unit/quantity column on the header -- quantities live on po_lines.qty, and the rolled-up totals are on v_po_header_summary / v_po_incoming_summary. expected_arrival_date is what makes a PO usable for demand planning and for judging whether a launch date is reachable given real lead times.$d$
where relname = 'po_headers';

update public.silo_chat_schema_catalog set
  keywords = array['purchase','order','orders','ordered','placed','committed','incoming','on order','lines','line items','sku','qty','quantity','units','product type','demand','planning','buy'],
  description = $d$PO line items -- the actual quantities on order. Joins to po_headers on po_header_id. The SKU column is sku_snapshot (there is no sku column); quantity is qty (NOT quantity_ordered); titles are title_snapshot / variant_title_snapshot; category is product_type_snapshot, which is what to group by for "units on order by product type". unit_cost and retail_price are per line. source_concept_id records which product concept a line came from, when it was built from one.$d$
where relname = 'po_lines';

update public.silo_chat_schema_catalog set
  keywords = array['open','outstanding','purchase','order','orders','placed','incoming','on order','pipeline','not received','committed'],
  description = coalesce(nullif(description,''), $d$Open (not yet received) purchase orders -- the inbound pipeline. Use for "what is still on order" without filtering po_headers by status yourself.$d$)
where relname = 'v_open_pos';

update public.silo_chat_schema_catalog set
  keywords = array['incoming','inbound','on order','arriving','pipeline','purchase','order','units','rollup','demand','planning'],
  description = coalesce(nullif(description,''), $d$Rolled-up incoming PO units -- the fastest way to see how many units are already on order, without aggregating po_lines yourself. Pair with current on-hand to compute a demand gap.$d$)
where relname in ('v_po_incoming_summary');

update public.silo_chat_schema_catalog set
  keywords = array['inventory','on hand','on-hand','stock','current','available','category','product type','snapshot'],
  description = coalesce(nullif(description,''), $d$Current on-hand inventory per SKU/location -- the latest snapshot only, one row per variant. total_available_quantity is units on hand and total_available_inventory_value is its value; group by product_type for on-hand by category. Prefer this over inventory_on_hand (3.5M+ rows of history) for anything about "right now".$d$)
where relname = 'inventory_on_hand_current_v';

-- ---------------------------------------------------------------------------
-- Launch actuals (20260826010000) — measurement hop of concept -> PO -> launch
-- ---------------------------------------------------------------------------
create or replace view public.launch_actuals_v
with (security_invoker = true) as
with resolved as (
  select
    lc.id                    as launch_id,
    lc.company_entity_id,
    lc.title,
    lc.launch_date,
    lc.status,
    lc.launch_type,
    lc.linked_po_id,
    lc.source_concept_id,
    lc.expected_units,
    lc.projected_revenue,
    lc.expected_retail_value,
    lc.actual_revenue        as recorded_actual_revenue,
    (select array_agg(distinct pl.sku_snapshot)
       from public.po_lines pl
      where pl.po_header_id = lc.linked_po_id
        and nullif(pl.sku_snapshot, '') is not null) as skus,
    (select coalesce(sum(pl.qty), 0)
       from public.po_lines pl
      where pl.po_header_id = lc.linked_po_id)      as po_units_committed,
    (select coalesce(sum(pl.retail_value), 0)
       from public.po_lines pl
      where pl.po_header_id = lc.linked_po_id)      as po_retail_value_committed
  from public.launch_calendar lc
)
select
  r.launch_id,
  r.company_entity_id,
  r.title,
  r.launch_date,
  r.status,
  r.launch_type,
  r.linked_po_id,
  r.source_concept_id,

  -- provenance: how (and whether) this launch can be measured at all
  case when r.skus is not null then 'po_lines' end   as sku_source,
  coalesce(cardinality(r.skus), 0)                   as sku_count,
  coalesce(a.matched_skus, 0)                        as skus_with_sales,

  -- the plan. po_* are the COMMITTED numbers a human approved on the PO;
  -- expected_units/projected_revenue are whatever was typed on the launch.
  -- Both are exposed because they disagree in practice, and which one an
  -- actual is judged against is the reader's call, not this view's.
  r.expected_units,
  r.projected_revenue,
  r.expected_retail_value,
  nullif(r.po_units_committed, 0)        as po_units_committed,
  nullif(r.po_retail_value_committed, 0) as po_retail_value_committed,

  (current_date - r.launch_date)         as days_since_launch,

  a.units_30d,  a.net_30d,
  a.units_60d,  a.net_60d,
  a.units_90d,  a.net_90d,
  a.units_365d, a.net_365d,

  (r.launch_date + 30 <= current_date) as window_30d_complete,
  (r.launch_date + 60 <= current_date) as window_60d_complete,
  (r.launch_date + 90 <= current_date) as window_90d_complete,

  -- variance against the committed buy, the number a reviewer actually
  -- signed. Null when either side is missing rather than 0, so "no data"
  -- never renders as "sold none of it".
  case when nullif(r.po_units_committed, 0) is not null and a.units_90d is not null
       then round(100.0 * a.units_90d / r.po_units_committed, 1) end as pct_of_po_units_sold_90d,
  case when r.projected_revenue is not null and r.projected_revenue <> 0 and a.net_90d is not null
       then round(100.0 * a.net_90d / r.projected_revenue, 1) end    as pct_of_projected_revenue_90d,

  r.recorded_actual_revenue
from resolved r
left join lateral (
  select
    count(distinct s.sku)                                                          as matched_skus,
    sum(s.total_quantity_sold) filter (where s.day_date < r.launch_date + 30)      as units_30d,
    round(sum(s.total_net_sales) filter (where s.day_date < r.launch_date + 30), 2) as net_30d,
    sum(s.total_quantity_sold) filter (where s.day_date < r.launch_date + 60)      as units_60d,
    round(sum(s.total_net_sales) filter (where s.day_date < r.launch_date + 60), 2) as net_60d,
    sum(s.total_quantity_sold) filter (where s.day_date < r.launch_date + 90)      as units_90d,
    round(sum(s.total_net_sales) filter (where s.day_date < r.launch_date + 90), 2) as net_90d,
    sum(s.total_quantity_sold)                                                     as units_365d,
    round(sum(s.total_net_sales), 2)                                               as net_365d
  from public.sales_by_day s
  where r.skus is not null
    and s.sku = any (r.skus)
    -- sales_by_day IS fully company-stamped (1,137,938/1,137,938 across 2
    -- companies) despite CLAUDE.md still listing the backfill as deferred.
    -- Scoped explicitly here rather than relying on that, since a wrong
    -- answer crossing tenants is worse than a redundant predicate.
    and s.company_entity_id = r.company_entity_id
    and s.day_date >= r.launch_date
    and s.day_date <  r.launch_date + 365
) a on true;

revoke all on public.launch_actuals_v from anon;
grant select on public.launch_actuals_v to authenticated;

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['launch','actuals','performance','vs plan','variance','sell-through','did it work'],
  description = $d$What each launch actually sold versus what it planned: units and net sales at 30/60/90/365 days from launch_date, the committed PO buy (po_units_committed), and percent-of-plan variance. Measurement runs through launch_calendar.linked_po_id -> po_lines.sku_snapshot -> sales_by_day.sku; launch_calendar.product_sku is a PRODUCT-level id that does NOT match sales_by_day's size-prefixed variant SKUs (0 of 2 match), so it is deliberately not used. A launch with sku_source = null is NOT MEASURABLE (no PO linked) -- report it that way, never as zero sales. Check window_30d/60d/90d_complete before treating a figure as final: a launch 5 days old has a partial 30-day number. As of this writing 0 of 51 launches have linked_po_id set, so actuals are null across the board until launches start coming through the concept -> PO -> launch chain.$d$
where relname = 'launch_actuals_v';

-- ---------------------------------------------------------------------------
-- Launch periods + period-aware actuals (20260826020000)
-- ---------------------------------------------------------------------------
-- Launches are often a PERIOD, not a date.
--
-- launch_calendar models every entry as a single launch_date, so a
-- multi-day campaign gets entered as two rows and the relationship
-- between them exists only in the titles. Observed in production:
--
--   "Back To School"            2026-07-16  Main Event
--   "Back to school sale end"   2026-07-31  Promotion End
--   "Labor Day Weekend - Sale Collection"        2026-09-04  Sale
--   "Labor Day Weekend - Sale Collection - End"  2026-09-07  Sale
--   "Anniversary Sale - Start"  2027-01-14  (no end row at all)
--   "Fundraiser February Start" 2027-02-01  (no end row at all)
--   "6432 Day Preview"          2026-06-03
--   "6432 Day"                  2026-06-04
--
-- The convention is inconsistent ("- End", "sale end", a bare "Start"
-- with nothing closing it), so nothing can reliably pair them, and
-- launch_type already carries a 'Promotion End' value that only makes
-- sense as half of a pair.
--
-- This matters for measurement, not just tidiness. Measuring "Back To
-- School" as 30 days from 2026-07-16 counts two weeks of sales that
-- happened after the promotion ended and attributes them to it. A
-- fixed 30/60/90 tail is the right shape for a product drop, which
-- really is a point event with a long tail, and the wrong shape for a
-- bounded promotion.
--
-- launch_end_date is additive and nullable: a launch without one keeps
-- behaving exactly as before (point event, measured by the tails), and
-- one with it also gets true in-period figures. Existing paired rows
-- are left alone -- merging them is a data decision for a human, since
-- picking which row survives loses whatever was typed on the other.

alter table public.launch_calendar
  add column if not exists launch_end_date date;

comment on column public.launch_calendar.launch_end_date is
  'Optional end of a multi-day campaign/promotion. When set, launch_actuals_v measures sales across [launch_date, launch_end_date] instead of relying only on fixed 30/60/90-day tails. Null means a point-in-time launch, which is the correct shape for a product drop.';

-- Guard against a period that ends before it starts; nullable so point
-- launches are unaffected.
alter table public.launch_calendar
  drop constraint if exists launch_calendar_end_after_start;
alter table public.launch_calendar
  add constraint launch_calendar_end_after_start
  check (launch_end_date is null or launch_date is null or launch_end_date >= launch_date);

create index if not exists launch_calendar_end_date_idx
  on public.launch_calendar (launch_end_date) where launch_end_date is not null;

-- ---------------------------------------------------------------------------
-- Redefine launch_actuals_v to measure the real period when one is set.
-- ---------------------------------------------------------------------------
-- DROP + CREATE rather than CREATE OR REPLACE: replace can only APPEND
-- columns to a view, and these belong next to the windows they qualify.
-- Nothing depends on this view yet (created earlier today, no readers).
--
-- Three measurement shapes now coexist, and which one is right depends on
-- the launch, so the view exposes all three rather than picking:
--   preview  [preview_start_date, launch_date)  -- pairs with the
--            preview_marketing_budget / actual_preview_spend split that
--            launch_calendar already tracks
--   period   [launch_date, launch_end_date]     -- a bounded promotion
--   tails    30/60/90/365 days from launch_date -- a product drop, which
--            really is a point event with a long tail
--
-- The tail filters are explicitly bounded below by launch_date, because
-- the scan range now reaches back into the preview window.

drop view if exists public.launch_actuals_v;

create view public.launch_actuals_v
with (security_invoker = true) as
with resolved as (
  select
    lc.id                    as launch_id,
    lc.company_entity_id,
    lc.title,
    lc.launch_date,
    lc.launch_end_date,
    lc.preview_start_date,
    lc.status,
    lc.launch_type,
    lc.linked_po_id,
    lc.source_concept_id,
    lc.expected_units,
    lc.projected_revenue,
    lc.expected_retail_value,
    lc.actual_revenue        as recorded_actual_revenue,
    (select array_agg(distinct pl.sku_snapshot)
       from public.po_lines pl
      where pl.po_header_id = lc.linked_po_id
        and nullif(pl.sku_snapshot, '') is not null) as skus,
    (select coalesce(sum(pl.qty), 0)
       from public.po_lines pl
      where pl.po_header_id = lc.linked_po_id)      as po_units_committed,
    (select coalesce(sum(pl.retail_value), 0)
       from public.po_lines pl
      where pl.po_header_id = lc.linked_po_id)      as po_retail_value_committed
  from public.launch_calendar lc
)
select
  r.launch_id,
  r.company_entity_id,
  r.title,
  r.launch_date,
  r.launch_end_date,
  r.preview_start_date,
  r.status,
  r.launch_type,
  r.linked_po_id,
  r.source_concept_id,

  case when r.skus is not null then 'po_lines' end   as sku_source,
  coalesce(cardinality(r.skus), 0)                   as sku_count,
  coalesce(a.matched_skus, 0)                        as skus_with_sales,

  r.expected_units,
  r.projected_revenue,
  r.expected_retail_value,
  nullif(r.po_units_committed, 0)        as po_units_committed,
  nullif(r.po_retail_value_committed, 0) as po_retail_value_committed,

  (current_date - r.launch_date)         as days_since_launch,

  -- period shape
  (r.launch_end_date is not null and r.launch_end_date > r.launch_date) as is_period,
  case when r.launch_end_date is not null
       then (r.launch_end_date - r.launch_date) + 1 end                 as period_days,
  case when r.launch_end_date is not null
       then (r.launch_end_date <= current_date) end                     as period_complete,
  a.units_in_period, a.net_in_period,
  a.units_preview,   a.net_preview,

  -- fixed tails, correct for a point-in-time drop
  a.units_30d,  a.net_30d,
  a.units_60d,  a.net_60d,
  a.units_90d,  a.net_90d,
  a.units_365d, a.net_365d,

  (r.launch_date + 30 <= current_date) as window_30d_complete,
  (r.launch_date + 60 <= current_date) as window_60d_complete,
  (r.launch_date + 90 <= current_date) as window_90d_complete,

  -- variance: against the period when the launch has one, else the 90-day tail
  case when nullif(r.po_units_committed, 0) is not null
        and coalesce(a.units_in_period, a.units_90d) is not null
       then round(100.0 * coalesce(a.units_in_period, a.units_90d) / r.po_units_committed, 1)
  end as pct_of_po_units_sold,
  case when r.projected_revenue is not null and r.projected_revenue <> 0
        and coalesce(a.net_in_period, a.net_90d) is not null
       then round(100.0 * coalesce(a.net_in_period, a.net_90d) / r.projected_revenue, 1)
  end as pct_of_projected_revenue,

  r.recorded_actual_revenue
from resolved r
left join lateral (
  select
    count(distinct s.sku) as matched_skus,

    sum(s.total_quantity_sold) filter (
      where r.launch_end_date is not null and s.day_date >= r.launch_date
        and s.day_date <= r.launch_end_date)                              as units_in_period,
    round(sum(s.total_net_sales) filter (
      where r.launch_end_date is not null and s.day_date >= r.launch_date
        and s.day_date <= r.launch_end_date), 2)                          as net_in_period,

    sum(s.total_quantity_sold) filter (
      where r.preview_start_date is not null and s.day_date >= r.preview_start_date
        and s.day_date < r.launch_date)                                   as units_preview,
    round(sum(s.total_net_sales) filter (
      where r.preview_start_date is not null and s.day_date >= r.preview_start_date
        and s.day_date < r.launch_date), 2)                               as net_preview,

    sum(s.total_quantity_sold) filter (where s.day_date >= r.launch_date and s.day_date < r.launch_date + 30)      as units_30d,
    round(sum(s.total_net_sales) filter (where s.day_date >= r.launch_date and s.day_date < r.launch_date + 30), 2) as net_30d,
    sum(s.total_quantity_sold) filter (where s.day_date >= r.launch_date and s.day_date < r.launch_date + 60)      as units_60d,
    round(sum(s.total_net_sales) filter (where s.day_date >= r.launch_date and s.day_date < r.launch_date + 60), 2) as net_60d,
    sum(s.total_quantity_sold) filter (where s.day_date >= r.launch_date and s.day_date < r.launch_date + 90)      as units_90d,
    round(sum(s.total_net_sales) filter (where s.day_date >= r.launch_date and s.day_date < r.launch_date + 90), 2) as net_90d,
    sum(s.total_quantity_sold) filter (where s.day_date >= r.launch_date)      as units_365d,
    round(sum(s.total_net_sales) filter (where s.day_date >= r.launch_date), 2) as net_365d
  from public.sales_by_day s
  where r.skus is not null
    and s.sku = any (r.skus)
    and s.company_entity_id = r.company_entity_id
    -- scan spans the preview window through the later of the 365-day tail
    -- and the period end, so no configured window falls outside it
    and s.day_date >= least(r.launch_date, coalesce(r.preview_start_date, r.launch_date))
    and s.day_date <  greatest(r.launch_date + 365, coalesce(r.launch_end_date, r.launch_date) + 1)
) a on true;

revoke all on public.launch_actuals_v from anon;
grant select on public.launch_actuals_v to authenticated;

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['launch','actuals','performance','vs plan','variance','sell-through','promotion','period','campaign','did it work'],
  description = $d$What each launch actually sold versus what it planned. Launches come in two shapes and this view measures both: a PERIOD (is_period true, launch_end_date set -- a bounded promotion like a Back To School or Labor Day sale) reports units_in_period/net_in_period across [launch_date, launch_end_date]; a POINT drop (launch_end_date null) reports fixed tails units_30d/60d/90d/365d from launch_date. pct_of_po_units_sold and pct_of_projected_revenue automatically use the period when there is one and the 90-day tail otherwise. units_preview/net_preview cover [preview_start_date, launch_date) for launches with a preview. Measurement runs through launch_calendar.linked_po_id -> po_lines.sku_snapshot -> sales_by_day.sku; launch_calendar.product_sku is a PRODUCT-level id that does NOT match sales_by_day's size-prefixed variant SKUs, so it is deliberately unused. sku_source = null means NOT MEASURABLE (no PO linked) -- report it that way, never as zero sales. Check period_complete / window_*_complete before treating a figure as final. NOTE: some multi-day campaigns are still entered as TWO rows (a start and a separate "... End" / "Promotion End" row) rather than one row with launch_end_date; those measure as two point launches until merged.$d$
where relname = 'launch_actuals_v';

-- Two measured caveats, recorded because both are silent misreadings:
--
-- 1. pct_of_po_units_sold is only meaningful for a NEW-PRODUCT PO
--    (po_headers.is_new_product_po). For a RESTOCK of existing SKUs the
--    window's sales include units from earlier POs, so the figure can
--    exceed 100% without the buy having sold out -- measured live,
--    OSI-245-MLB shows 780 committed against 1,099 sold in 90 days (141%).
--
-- 2. expected_arrival_date is a WAREHOUSE date, not a selling start.
--    Several POs measured zero units in the first 14 days after arrival
--    and thousands across 90. Anchoring measurement on arrival would
--    report a healthy product as a total failure.
--
-- Both are written into the schema catalog description above so Ask SILO
-- carries the warning at the point of use, not just here.

-- ---------------------------------------------------------------------------
-- Tenant-neutral schema catalog (20260826030000) — must run AFTER the
-- 20260825170000 / 2026082601-02 catalog writes it corrects.
-- ---------------------------------------------------------------------------
-- Make the shared schema catalog tenant-neutral.
--
-- silo_chat_schema_catalog has NO company_entity_id: it is one global row
-- per public relation, read by every tenant's Ask SILO. That is the right
-- shape, because the SCHEMA genuinely is shared -- but it means anything
-- written here is stated to every company, so tenant-specific DATA
-- conventions must never appear in it as universal rules.
--
-- Two rows violated that:
--
-- 1. sales_velocity_by_sku_location_v (from 20260825170000) taught
--    split_part(variant_sku,'-',2) as THE way to get a size curve, with
--    one company's product names as the worked examples. SKU formatting
--    is per-store. For a tenant whose SKUs are laid out differently that
--    silently returns a WRONG size breakdown -- a correctness bug, not a
--    cosmetic one, and one that looks like a real answer. Reworded as an
--    observation to verify against sampled rows, with a stated fallback
--    when SKUs carry no size segment at all.
--
-- 2. launch_actuals_v (from 20260826010000/20260826020000) named a
--    specific PO and its figures, and described the product-vs-variant
--    SKU mismatch as though it were a property of all installs rather
--    than of the store where it was measured.
--
-- The underlying guidance is still worth giving -- it is what stops the
-- model recomputing 90-day sell-through from raw sales, or reading a
-- restock at 141% as a sellout. Only the framing changes: observed here,
-- verify before relying on it.
--
-- Audited at the same time and deliberately left alone:
-- PRODUCT_CONCEPT_TESTERS in the silo-chat function is a hardcoded email
-- allowlist gating an in-testing feature. It is tenant-specific by
-- intent and removed (not widened) when Product Concepts ships.

update public.silo_chat_schema_catalog set
  description = $d$FASTEST path for "how fast does this sell" and "what did a comparable product do in its first 90 days" -- units are PRE-COMPUTED per variant SKU per location, so prefer this over grouping sales_by_day or shopify_order_lines yourself (measured 8x faster on a size-curve question, and it stays in cache instead of hitting disk). Columns: variant_sku, product_name, location_tag, qty_7d/qty_30d/qty_90d/qty_120d/qty_365d, matching avg_day_* rates, last_sold_date. qty_90d already IS the 90-day sell-through figure -- do not recompute it from raw sales. SIZE CURVE: many stores encode the size inside variant_sku as a dash-separated segment, in which case split_part(variant_sku,'-',N) yields a size breakdown without touching order lines -- but SKU formatting is per-store, so sample a handful of variant_sku values for the products in question and confirm which segment holds the size before relying on it; if the SKUs carry no size segment, fall back to the product/variant title fields. STORE/CHANNEL SPLIT: group by location_tag. No day-level detail here -- if you genuinely need per-day movement, fall back to sales_by_day_verification_v.$d$
where relname = 'sales_velocity_by_sku_location_v';

update public.silo_chat_schema_catalog set
  description = $d$What each launch actually sold versus what it planned. Launches come in two shapes and this view measures both: a PERIOD (is_period true, launch_end_date set -- a bounded promotion such as a seasonal or holiday sale) reports units_in_period/net_in_period across [launch_date, launch_end_date]; a POINT drop (launch_end_date null) reports fixed tails units_30d/60d/90d/365d from launch_date. pct_of_po_units_sold and pct_of_projected_revenue automatically use the period when there is one and the 90-day tail otherwise. units_preview/net_preview cover [preview_start_date, launch_date) for launches with a preview.

CRITICAL CAVEAT on pct_of_po_units_sold: it is only meaningful when the linked PO is a NEW-PRODUCT po (po_headers.is_new_product_po = true). For a RESTOCK of SKUs that already existed, sales in the window include units that came from earlier POs, so the percentage can exceed 100% and does NOT mean the buy sold out -- measured on real data, one restock PO showed roughly 780 units committed against 1,099 sold in 90 days (141%). Always check is_new_product_po before presenting this as sell-through, and say plainly that a restock figure mixes inventory from multiple POs.

Measurement runs through launch_calendar.linked_po_id -> po_lines.sku_snapshot -> sales_by_day.sku, joined on exact SKU equality. Do NOT substitute launch_calendar.product_sku: where a store records it at product level while sales and PO lines are variant level, it matches nothing and would report 0 units for a launch that sold well. sku_source = null means NOT MEASURABLE (no PO linked) -- report it that way, never as zero sales. Check period_complete / window_*_complete before treating a figure as final: a partial window is not a result. Note also that a PO's expected_arrival_date is a WAREHOUSE date, not a selling start -- measured POs routinely show zero units in the first 14 days after arrival and thousands over 90, so never treat arrival as a launch date. Finally, a multi-day campaign entered as TWO rows (a start plus a separate "... End" row) rather than one row with launch_end_date will measure as two point launches until merged.$d$
where relname = 'launch_actuals_v';

-- ---------------------------------------------------------------------------
-- 20260826040000_silo_chat_strategy_notes
-- ---------------------------------------------------------------------------
-- Strategy as a first-class taught note.
--
-- Notes already reach every request: buildSystemPrompt() injects them into
-- the cached system prompt, so anything taught here is in context for every
-- question including product-concept generation. What was missing is a
-- CATEGORY for forward-looking intent, and the framing that goes with it.
--
-- Why this matters beyond tidiness. A concept generator grounded entirely
-- in historical data converges on the historical mean: a new category, a
-- collab, a first youth line has no comparable, no sales history and no
-- precedent, so it scores worse than a restock of a proven seller every
-- single time. Left alone that system politely argues you out of growth.
--
-- A strategy note is the deliberate override. The evidence model already
-- has the right slot for it -- INPUT means "a human told us", as opposed to
-- DATA ("queried from SILO"). A stated strategic bet is legitimately INPUT:
-- it does not need historical support, it must not be dressed up as DATA,
-- and it must not be discounted for being neither. "Unproven and still the
-- right call" is a coherent position the system should be able to hold.
--
-- Distinct from the existing two categories:
--   brand   -- lasting identity/voice (tagline, positioning, personality)
--   general -- a fact/correction no query could derive (e.g. "the SKU
--              column is sku_snapshot"); a corrective lens on data
--   strategy -- forward-looking intent that should shape what SILO
--              PROPOSES, not just how it reads numbers
--
-- effective_until exists because strategy is the one category that goes
-- stale. "The SKU column is sku_snapshot" is true indefinitely; "we are
-- pushing youth in 2027" is not, and a strategy note silently steering
-- concepts two years later is a real hazard. Nullable -- an open-ended
-- direction is legitimate -- but when set, an expired note is surfaced as
-- expired rather than quietly applied.

alter table public.silo_chat_notes
  drop constraint if exists silo_chat_notes_category_check;
alter table public.silo_chat_notes
  add constraint silo_chat_notes_category_check
  check (category = any (array['general'::text, 'brand'::text, 'strategy'::text]));

alter table public.silo_chat_notes
  add column if not exists effective_until date;

comment on column public.silo_chat_notes.effective_until is
  'Optional horizon for a strategy note. Null = open-ended. Past = expired: still readable, but presented as expired rather than applied as current direction. Unused for brand/general notes, which do not go stale the same way.';

-- View gains the new column plus a computed expiry flag, so neither the
-- edge function nor the UI has to re-derive "is this still current".
drop view if exists public.silo_chat_notes_v;
create view public.silo_chat_notes_v
with (security_invoker = true) as
select
  n.id,
  n.note,
  n.category,
  n.effective_until,
  (n.effective_until is not null and n.effective_until < current_date) as is_expired,
  n.created_at,
  n.created_by,
  p.name as created_by_name,
  n.company_entity_id
from public.silo_chat_notes n
left join public.profiles p on p.id = n.created_by;

revoke all on public.silo_chat_notes_v from anon;
grant select on public.silo_chat_notes_v to authenticated;

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['note','notes','taught','knowledge','brand','strategy','correction','memory'],
  description = $d$Taught knowledge injected into every Ask SILO request. category is one of: "brand" (lasting identity/voice), "general" (a fact or correction no query could derive -- a corrective lens on how to read the data), or "strategy" (forward-looking intent that should shape what SILO proposes, not just how it reads numbers). A strategy note is INPUT-class evidence: it is a stated human bet, valid without historical support, and must never be presented as though it were queried data. effective_until optionally bounds a strategy note; is_expired marks one whose horizon has passed -- an expired note is context, not current direction.$d$
where relname in ('silo_chat_notes', 'silo_chat_notes_v');

-- ---------------------------------------------------------------------------
-- 20260826050000_demand_coverage
-- ---------------------------------------------------------------------------
-- Unit-based demand coverage. Context for planning, never a gate.
--
-- Deliberately UNIT-based, not dollar-based: qty is recorded on 2,471 of
-- 2,471 PO lines, while unit_cost is present on only ~45% (and just 41% of
-- lines on POs already Sent to Factory -- 148,890 units with no cost). A
-- dollar view would confidently report about half of real commitment,
-- which is the silent-wrong-number failure this codebase keeps designing
-- against. Money can multiply in later wherever cost exists.
--
-- DESIGNED AGAINST A RATCHET. A planner grounded only in history converges
-- on the historical mean: a new category has no sales, so it reads as zero
-- demand and always loses to a restock of a proven seller. That system
-- politely argues its owner out of growth. Three properties keep this one
-- honest:
--
--   1. Nothing is silently dropped. Categories are unioned from all three
--      legs, so one that exists only on POs (a first buy into a new
--      category) still appears -- with null demand, which reads as
--      "unproven", NOT as zero. has_sales_history distinguishes those two.
--   2. Signals are symmetric. weeks_of_cover shows over-commitment;
--      momentum_pct and a null/low cover show under-investment. A view
--      that could only ever argue "buy less" would be a stagnation engine.
--   3. There is no target and no budget here on purpose. Coverage and
--      momentum are useful with nothing to be measured against, and
--      nothing to be measured against is nothing to be locked to. A stated
--      intent, if one is ever wanted, belongs somewhere it can be restated
--      freely -- not baked in here.
--
-- Grain is the PO buying vocabulary (29 categories), because that is what
-- purchasing decisions are actually made in; sales carries a finer 116-type
-- vocabulary. 24 of 29 PO types match sales and 25 of 29 match inventory --
-- the rest surface as rows with missing legs rather than disappearing.
--
-- Built on pre-aggregated sources. Deriving categories from a 365-day scan
-- of sales_by_day measured 6,888 ms -- close enough to the 10s statement
-- timeout that Ask SILO would fail on it under load. Reading
-- sales_monthly_product_type_rollup_mv instead measures 98 ms, a 70x
-- difference, which is the same lesson already written into the schema
-- catalog: prefer the rollup.
--
-- The CURRENT month is excluded from both windows. It is partial by
-- definition, and including it would drag the recent run rate below the
-- 12-month average every time, manufacturing a decline signal on the 25th
-- of every month.

create or replace view public.demand_coverage_by_type_v
with (security_invoker = true) as
with co as (select public.active_company_id() as id),
bounds as (select date_trunc('month', current_date)::date as this_month_start),
sold as (
  select r.product_type,
         sum(r.units) filter (where r.month_start >= (select this_month_start from bounds) - interval '12 months') as units_12m,
         sum(r.units) filter (where r.month_start >= (select this_month_start from bounds) - interval '3 months')  as units_3m
  from public.sales_monthly_product_type_rollup_mv r, co
  where r.company_entity_id = co.id
    and nullif(r.product_type, '') is not null
    and r.month_start < (select this_month_start from bounds)
  group by r.product_type
),
onhand as (
  select i.product_type, sum(i.total_available_quantity) as on_hand
  from public.inventory_on_hand_current_mv i, co
  where i.company_entity_id = co.id and nullif(i.product_type, '') is not null
  group by i.product_type
),
onorder as (
  select pl.product_type_snapshot as product_type,
         sum(pl.qty) filter (where h.status in ('Confirmed','Sent to Factory','In Production','In Transit')) as on_order,
         sum(pl.qty) filter (where h.status = 'Draft') as on_order_draft
  from public.po_lines pl
  join public.po_headers h on h.id = pl.po_header_id, co
  where pl.company_entity_id = co.id and nullif(pl.product_type_snapshot, '') is not null
  group by pl.product_type_snapshot
),
types as (
  select product_type from sold
  union select product_type from onhand
  union select product_type from onorder
)
select
  t.product_type,

  -- which legs actually contributed. has_sales_history is the one that
  -- matters most: false means UNPROVEN, not zero demand.
  (s.product_type is not null) as has_sales_history,
  (oh.product_type is not null) as has_inventory,
  (oo.product_type is not null) as has_purchase_history,

  coalesce(oh.on_hand, 0)::numeric        as units_on_hand,
  coalesce(oo.on_order, 0)::numeric       as units_on_order,
  coalesce(oo.on_order_draft, 0)::numeric as units_on_order_draft,
  (coalesce(oh.on_hand,0) + coalesce(oo.on_order,0))::numeric as units_available_committed,

  s.units_12m,
  s.units_3m,
  round(s.units_12m / 52.0, 1) as units_per_week_12m,
  round(s.units_3m  / 13.0, 1) as units_per_week_3m,

  -- coverage: how long what you hold plus what is inbound would last at the
  -- trailing-year rate. Null when there is no sales history -- "cannot be
  -- computed", never "infinite" and never zero.
  case when s.units_12m > 0
       then round((coalesce(oh.on_hand,0) + coalesce(oo.on_order,0)) / (s.units_12m / 52.0), 1)
  end as weeks_of_cover,

  -- momentum: recent run rate vs the trailing year. This is the growth
  -- signal -- a category accelerating while thinly covered is an argument
  -- to buy MORE, which is the half a history-only planner forgets.
  case when s.units_12m > 0 and s.units_3m is not null
       then round(((s.units_3m / 13.0) / (s.units_12m / 52.0) - 1) * 100, 1)
  end as momentum_pct
from types t
left join sold    s  on s.product_type  = t.product_type
left join onhand  oh on oh.product_type = t.product_type
left join onorder oo on oo.product_type = t.product_type;

revoke all on public.demand_coverage_by_type_v from anon;
grant select on public.demand_coverage_by_type_v to authenticated;

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['demand','coverage','weeks of cover','on hand','on order','gap','planning','overstock','understock','momentum','buy more','category'],
  description = $d$Unit-based demand coverage per product category -- the fastest way to answer "do we need more of this, and how much is already coming". Per product_type: units_on_hand, units_on_order (Confirmed/Sent to Factory/In Production/In Transit) and units_on_order_draft separately, trailing units_12m/units_3m, per-week run rates, weeks_of_cover, and momentum_pct (recent run rate vs the trailing year). UNITS only -- deliberately no dollars, because unit_cost is missing on ~55% of PO lines while qty is complete.

READ IT SYMMETRICALLY. High weeks_of_cover argues against another buy; low or null cover with positive momentum_pct argues FOR one. Reporting only the first would make this a stagnation engine.

has_sales_history = false means the category is UNPROVEN, NOT that demand is zero: a first buy into a new category has no sales yet by definition, and must never be scored as a failure for that. weeks_of_cover is null in that case -- "cannot be computed", not "infinite" and not zero. The current partial month is excluded from both windows so the recent run rate is not artificially depressed. Grain is the PO buying vocabulary (29 categories); sales uses a finer 116-type vocabulary, so a handful of categories appear with some legs missing rather than being dropped.$d$
where relname = 'demand_coverage_by_type_v';

-- ============================================================
-- 20260826060000_marketing_explorer_views.sql
-- ============================================================
-- Marketing Explorer: a defined measure layer over the ad-platform data.
--
-- Why views rather than aggregating everywhere in page JS: ratio metrics
-- (ROAS, CPA, CTR, CPM, MER) are the only marketing numbers anyone acts on,
-- and they are the ones a naive rollup gets WRONG. Summing or averaging a
-- ratio across campaigns/days produces a plausible-looking number that is
-- not the ratio. Every ratio here is computed as sum(numerator) /
-- nullif(sum(denominator),0) at the grain being reported, never rolled up
-- from a lower grain. Anything reading these views -- the Explorer page,
-- Ask SILO, the product-concept loop -- inherits that correctness instead
-- of re-deriving it (and re-breaking it) per caller.
--
-- All three are security_invoker so RLS on marketing_kpis_daily /
-- meta_ad_performance_daily keeps enforcing company_entity_id =
-- active_company_id(), exactly as it does for the base tables.
--
-- Units: spend and conversion_value are DOLLARS. The sync divides Google's
-- cost_micros by 1e6 and passes Meta's decimal spend through
-- (scripts/lib/ad-platforms-sync-core.mjs). Do not re-scale.

-- ── 1. Day-grain fact view ────────────────────────────────────────────
-- One row per platform x account x campaign x day. The base for any
-- date-filtered marketing question.
create or replace view public.marketing_facts_daily_v as
select
  k.company_entity_id,
  k.platform,
  case k.platform
    when 'google_ads' then 'Google Ads'
    when 'meta_ads'   then 'Meta Ads'
    when 'tiktok_ads' then 'TikTok Ads'
    when 'ga4'        then 'GA4'
    else k.platform
  end                                            as platform_label,
  (k.platform <> 'ga4')                          as is_paid,
  k.account_id,
  k.account_name,
  k.day_date,
  k.campaign_id,
  coalesce(nullif(trim(k.campaign_name), ''), '(no campaign)') as campaign_name,
  k.impressions,
  k.clicks,
  k.spend,
  k.conversions,
  k.conversion_value,
  k.sessions,
  k.view_content,
  k.add_to_cart,
  k.initiate_checkout,
  k.source
from public.marketing_kpis_daily k;

alter view public.marketing_facts_daily_v set (security_invoker = true);

comment on view public.marketing_facts_daily_v is
  'Day-grain marketing facts per platform x account x campaign. Spend and conversion_value are DOLLARS. is_paid excludes GA4 -- GA4 carries no spend and its "conversions" column counts GA4 key events (page/scroll/etc.), NOT orders, so never sum GA4 conversions as purchases or include GA4 in a CPA. Funnel columns (view_content/add_to_cart/initiate_checkout) are populated for Meta only; sessions for GA4 only.';

-- ── 2. Per-campaign rollup with correct ratios ────────────────────────
create or replace view public.marketing_campaign_summary_v as
select
  f.company_entity_id,
  f.platform,
  f.platform_label,
  f.is_paid,
  f.account_name,
  f.campaign_id,
  f.campaign_name,
  min(f.day_date)                                    as first_day,
  max(f.day_date)                                    as last_day,
  count(distinct f.day_date)                         as active_days,
  sum(f.impressions)                                 as impressions,
  sum(f.clicks)                                      as clicks,
  sum(f.spend)                                       as spend,
  sum(f.conversions)                                 as conversions,
  sum(f.conversion_value)                            as conversion_value,
  -- Ratios: computed from the summed components at THIS grain.
  round(sum(f.conversion_value) / nullif(sum(f.spend), 0), 4)          as roas,
  round(sum(f.spend) / nullif(sum(f.conversions), 0), 4)               as cpa,
  round(sum(f.spend) / nullif(sum(f.clicks), 0), 4)                    as cpc,
  round(sum(f.clicks)::numeric / nullif(sum(f.impressions), 0), 6)     as ctr,
  round(1000 * sum(f.spend) / nullif(sum(f.impressions), 0), 4)        as cpm,
  -- An awareness campaign legitimately returns ~no attributed revenue, so
  -- a near-zero ROAS there is a campaign OBJECTIVE signal, not a failure.
  -- Flagged rather than hidden so a reader does not average it into a
  -- portfolio ROAS and conclude the account is underperforming.
  (sum(f.spend) > 0 and coalesce(sum(f.conversion_value), 0) < sum(f.spend) * 0.1)
                                                     as looks_upper_funnel
from public.marketing_facts_daily_v f
group by 1,2,3,4,5,6,7;

alter view public.marketing_campaign_summary_v set (security_invoker = true);

comment on view public.marketing_campaign_summary_v is
  'One row per platform x campaign over all time, with ROAS/CPA/CPC/CTR/CPM computed from summed components (never averaged from day rows). Filter marketing_facts_daily_v instead when you need a date-bounded rollup. looks_upper_funnel marks campaigns whose attributed revenue is under 10% of spend -- typically awareness/traffic objectives where ROAS is not the goal.';

-- ── 3. Blended daily totals (the MER line) ────────────────────────────
create or replace view public.marketing_daily_totals_v as
with paid as (
  select company_entity_id, day_date,
         sum(spend)             as ad_spend,
         sum(impressions)       as impressions,
         sum(clicks)            as clicks,
         sum(conversions)       as platform_conversions,
         sum(conversion_value)  as platform_conversion_value
  from public.marketing_facts_daily_v
  where is_paid
  group by 1,2
),
ga as (
  select company_entity_id, day_date,
         sum(sessions)          as sessions,
         sum(conversion_value)  as ga4_revenue
  from public.marketing_facts_daily_v
  where platform = 'ga4'
  group by 1,2
)
select
  coalesce(p.company_entity_id, g.company_entity_id) as company_entity_id,
  coalesce(p.day_date, g.day_date)                   as day_date,
  coalesce(p.ad_spend, 0)                            as ad_spend,
  coalesce(p.impressions, 0)                         as impressions,
  coalesce(p.clicks, 0)                              as clicks,
  coalesce(p.platform_conversions, 0)                as platform_conversions,
  coalesce(p.platform_conversion_value, 0)           as platform_conversion_value,
  g.sessions,
  g.ga4_revenue,
  round(coalesce(p.platform_conversion_value, 0) / nullif(p.ad_spend, 0), 4) as blended_roas,
  round(coalesce(p.ad_spend, 0) / nullif(p.platform_conversions, 0), 4)      as blended_cpa
from paid p
full outer join ga g
  on g.company_entity_id = p.company_entity_id
 and g.day_date = p.day_date;

alter view public.marketing_daily_totals_v set (security_invoker = true);

comment on view public.marketing_daily_totals_v is
  'One row per day: paid spend/impressions/clicks/platform-attributed conversions and value, plus GA4 sessions and site revenue. blended_roas is PLATFORM-attributed (each network claiming its own conversions, so it double-counts across networks). For true MER against Shopify ledger revenue use v_marketing_mer_daily, which divides online net sales by ad spend.';

-- ── 4. Meta ad-level detail with creative ─────────────────────────────
-- Meta is the only platform with sub-campaign depth in the warehouse;
-- Google and TikTok stop at campaign until the sync pulls ad-group rows.
create or replace view public.meta_ad_performance_v as
select
  p.company_entity_id,
  p.day_date,
  p.account_id,
  p.campaign_id,
  p.campaign_name,
  p.adset_id,
  p.adset_name,
  p.ad_id,
  p.ad_name,
  p.impressions,
  p.clicks,
  p.spend,
  p.conversions,
  p.conversion_value,
  p.view_content,
  p.add_to_cart,
  p.initiate_checkout,
  c.thumbnail_url,
  c.title        as creative_title,
  c.body         as creative_body,
  c.object_type  as creative_type,
  c.effective_status
from public.meta_ad_performance_daily p
left join public.meta_ad_creatives c
  on c.ad_id = p.ad_id
 and c.company_entity_id = p.company_entity_id;

alter view public.meta_ad_performance_v set (security_invoker = true);

comment on view public.meta_ad_performance_v is
  'Meta ad-level daily performance joined to creative metadata (thumbnail/title/body). Coverage starts only when ad-level sync was switched on -- far shorter than the campaign-level history in marketing_kpis_daily. Check min(day_date) before drawing period comparisons.';

-- ── 5. Teach Ask SILO what these are ──────────────────────────────────
-- refresh_chat_schema_catalog() auto-discovers columns but leaves
-- description/keywords empty for a new object, so the model has no reason
-- to pick these over the raw tables. Curated meaning belongs in the
-- catalog, never hand-typed into the edge function's prompt.
select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  description = case relname
    when 'marketing_facts_daily_v' then 'Day-grain paid marketing facts per platform x account x campaign (Google Ads, Meta Ads, GA4). Spend and conversion_value are DOLLARS. Use is_paid to exclude GA4: GA4 has no spend and its conversions column counts key events, not orders. Start here for any date-bounded marketing question.'
    when 'marketing_campaign_summary_v' then 'One row per platform x campaign, all time, with ROAS/CPA/CPC/CTR/CPM already computed correctly from summed components. Use for "which campaigns performed best". looks_upper_funnel flags awareness campaigns where near-zero ROAS is the objective, not a failure.'
    when 'marketing_daily_totals_v' then 'One row per day: total paid ad spend, impressions, clicks, platform-attributed conversions and value, plus GA4 sessions and site revenue. Use for spend trend over time. For true MER against Shopify ledger revenue use v_marketing_mer_daily instead.'
    when 'meta_ad_performance_v' then 'Meta ad-level daily performance joined to creative metadata (thumbnail, headline, body). The only sub-campaign depth in the warehouse -- Google and TikTok stop at campaign. Coverage is much shorter than campaign history; check min(day_date) first.'
    else description end,
  keywords = case relname
    when 'marketing_facts_daily_v' then array['marketing','ad spend','advertising','campaign','roas','paid media','google ads','meta','facebook','instagram','daily']
    when 'marketing_campaign_summary_v' then array['campaign performance','roas','cpa','ctr','cpm','best campaigns','worst campaigns','ad efficiency','upper funnel','awareness']
    when 'marketing_daily_totals_v' then array['ad spend trend','daily spend','mer','marketing efficiency','sessions','blended roas']
    when 'meta_ad_performance_v' then array['creative','ad level','adset','meta ads','facebook ads','best ads','thumbnail','ad copy']
    else keywords end
where relname in ('marketing_facts_daily_v','marketing_campaign_summary_v',
                  'marketing_daily_totals_v','meta_ad_performance_v');

-- ═══════════════════════════════════════════════════════════════════
-- 20260826070000_quickbooks_integration.sql
-- ═══════════════════════════════════════════════════════════════════

-- QuickBooks Online integration, phase 1-2: connect a QBO company, pull its
-- chart of accounts, and let Accounting Export map to real QBO account IDs
-- instead of hand-typed account-name strings.
--
-- Why account IDs and not names: QBO's JournalEntry API addresses accounts by
-- AccountRef.value (the QBO account id). A typed name is unverifiable until
-- post time, where it either 400s or -- worse -- fuzzy-matches the wrong
-- account. accounting_coa_map keeps account_name (the CSV export still emits
-- names, and stays useful with no QBO connection) and gains qbo_account_id as
-- the authority whenever a connection exists.
--
-- Token shape is NOT the shopify_connections shape. QBO access tokens live 1
-- hour and the refresh token ROTATES on every refresh with a ~100-day window.
-- Failing to persist the rotated refresh token silently bricks the connection
-- until someone reconnects by hand, so refresh_token/token_expires_at/
-- refresh_token_expires_at are all written on every refresh, not just at
-- connect time.

create table if not exists public.quickbooks_connections (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  -- QBO's own company id, returned by the OAuth callback as realmId. One
  -- realm == one QBO company file; there is no multi-company realm.
  realm_id text not null,
  company_name text,

  -- 'sandbox' hits quickbooks.api.intuit.com's sandbox host and Intuit's
  -- test company; 'production' touches a real general ledger. Kept per-row so
  -- a sandbox connection can be proven before a production one is added.
  environment text not null default 'sandbox'
    check (environment in ('sandbox', 'production')),

  access_token text,
  refresh_token text,
  token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,

  is_active boolean not null default true,

  accounts_synced_at timestamptz,
  last_tested_at timestamptz,
  last_test_status text,
  last_test_success boolean,
  last_test_error text,

  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);

-- Reconnecting the same QBO company must update the existing row (and its
-- rotated tokens), never mint a second one -- unlike ad_platform_connections,
-- where a company may legitimately run several accounts per platform.
create unique index if not exists uq_quickbooks_connections_company_realm
  on public.quickbooks_connections (company_entity_id, realm_id);

-- Single-use 10-minute CSRF nonces for the OAuth handshake. RLS on with no
-- policies at all: service-role only, matching shopify_oauth_states and
-- ad_platform_oauth_states.
create table if not exists public.quickbooks_oauth_states (
  nonce             text primary key,
  company_entity_id uuid not null references public.entities(id),
  user_id           uuid not null references auth.users(id),
  environment       text not null default 'sandbox'
    check (environment in ('sandbox', 'production')),
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null default (now() + interval '10 minutes')
);

alter table public.quickbooks_oauth_states enable row level security;

-- Mirror of the QBO chart of accounts, refreshed by quickbooks-accounts-sync.
-- Read by the Accounting Export mapping UI so the dropdown offers real
-- accounts; no client ever writes here.
create table if not exists public.quickbooks_accounts (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.quickbooks_connections(id) on delete cascade,
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  qbo_account_id text not null,
  name text not null,
  -- QBO's own display path for a sub-account, e.g. "COGS:Freight". This is
  -- what a human recognizes when two sub-accounts share a leaf name.
  fully_qualified_name text,
  account_type text,
  account_sub_type text,
  classification text,
  currency text,
  is_active boolean not null default true,

  synced_at timestamptz not null default now()
);

create unique index if not exists uq_quickbooks_accounts_connection_account
  on public.quickbooks_accounts (connection_id, qbo_account_id);

create index if not exists idx_quickbooks_accounts_company
  on public.quickbooks_accounts (company_entity_id, is_active);

alter table public.quickbooks_connections enable row level security;
alter table public.quickbooks_accounts enable row level security;

-- Row carries live OAuth tokens, so SELECT is admin-gated to match the write
-- policy -- same treatment as ad_platform_connections and
-- redo_connections.webhook_secret. Edge functions use the service-role key
-- and are unaffected.
drop policy if exists quickbooks_connections_admin_select on public.quickbooks_connections;
create policy quickbooks_connections_admin_select
  on public.quickbooks_connections for select
  to authenticated
  using (company_entity_id = public.active_company_id() and public.is_admin_user());

drop policy if exists quickbooks_connections_admin_write on public.quickbooks_connections;
create policy quickbooks_connections_admin_write
  on public.quickbooks_connections for all
  to authenticated
  using (company_entity_id = public.active_company_id() and public.is_admin_user())
  with check (company_entity_id = public.active_company_id() and public.is_admin_user());

-- Accounts carry no credentials and the mapping UI on Accounting Export is
-- not admin-only, so any active member of the company may read them.
drop policy if exists quickbooks_accounts_active_select on public.quickbooks_accounts;
create policy quickbooks_accounts_active_select
  on public.quickbooks_accounts for select
  to authenticated
  using (company_entity_id = public.active_company_id());

drop trigger if exists stamp_created_by on public.quickbooks_connections;
create trigger stamp_created_by
  before insert on public.quickbooks_connections
  for each row execute function public.stamp_created_by();

-- Additive on accounting_coa_map: account_name stays the CSV export's source
-- and the fallback with no QBO connection; qbo_account_id is what a future
-- journal post will address. qbo_account_name is a denormalized copy kept so
-- the UI can render a mapping whose account was archived in QBO (and flag it)
-- rather than showing a bare id.
alter table public.accounting_coa_map
  add column if not exists qbo_account_id text,
  add column if not exists qbo_account_name text;

comment on column public.accounting_coa_map.qbo_account_id is
  'QBO Account.Id this map key posts to. Null until a QuickBooks connection exists; account_name remains the CSV export authority either way.';

-- accounting_coa_map held the pre-rename account names while the Accounting
-- Export page rewrote them in memory on every load (a LEGACY_RENAMES lookup),
-- so the stored rows and the page never agreed. That masking is removed in
-- this change, which would otherwise regress the CSV export to the old names
-- -- so promote the stored values to the ones the page was already emitting.
-- Safe to do unconditionally: nothing has been filed from these exports, and
-- the update is scoped to rows still holding the exact superseded string.
update public.accounting_coa_map set account_name = 'Retail Revenue - Shopify ({location})'
  where account_name = 'In Store Retail Revenue - Shopify ({location})';
update public.accounting_coa_map set account_name = 'Shipping Revenue - Shopify'
  where account_name = 'Freight Revenue';
update public.accounting_coa_map set account_name = 'Sales Refunds - Shopify ({location})'
  where account_name = 'Sales Refunds - ({location})';
-- Discounts are contra-revenue, not cost of goods.
update public.accounting_coa_map set account_name = 'Sales Discounts - Shopify'
  where account_name = 'COGS - Sales Discounts';
-- Sales tax is a pass-through liability, not cost of goods.
update public.accounting_coa_map set account_name = 'Sales Tax Clearing'
  where account_name = 'COGS - Sales Tax Liability';
-- Shopify deposits clear through their own account so they never commingle
-- with real wholesale AR.
update public.accounting_coa_map set account_name = 'Shopify Clearing'
  where account_name = 'Accounts Receivable';
update public.accounting_coa_map set account_name = 'Shopify Processing Fees'
  where account_name = 'COGS - Processing Fees';


-- Ask SILO's schema map has to be refreshed after any migration that adds
-- public tables, or the model has no idea these exist.
select public.refresh_chat_schema_catalog();

-- quickbooks_connections holds live OAuth tokens and quickbooks_oauth_states
-- is a transient CSRF table -- both are noise or worse in the model's index,
-- same treatment as shopify_connections / ad_platform_connections. RLS is
-- still the actual boundary; this is index hygiene.
update public.silo_chat_schema_catalog set is_hidden = true
  where relname in ('quickbooks_connections', 'quickbooks_oauth_states');

-- quickbooks_accounts carries no credentials and IS worth answering from --
-- it is the company's real chart of accounts.
update public.silo_chat_schema_catalog set
  is_hidden = false,
  keywords = array['chart of accounts','quickbooks','qbo','gl account','ledger account','account name','account type','coa'],
  description = $d$The company's QuickBooks Online chart of accounts, mirrored by the quickbooks-accounts-sync edge function -- one row per QBO account with its qbo_account_id, name, fully_qualified_name (the "Parent:Child" path), account_type/account_sub_type, classification, and is_active. This is a READ-ONLY MIRROR of QBO, refreshed on demand from /v2/integrations.html; it is not SILO's own ledger and SILO does not post to QuickBooks. Join to accounting_coa_map.qbo_account_id to answer which SILO journal line maps to which real GL account. Archived accounts are kept with is_active = false rather than deleted, so a mapping pointing at one can be flagged instead of silently disappearing.$d$
where relname = 'quickbooks_accounts';

-- ============================================================
-- 20260826070000_launch_measurability.sql
-- ============================================================
-- Which launches can actually be measured, and which cannot.
--
-- Background: launch_actuals_v resolves a launch's real SKUs only through
-- linked_po_id -> po_lines.sku_snapshot. As of this migration, 0 of 61
-- launches have linked_po_id set -- not because anyone skipped the field,
-- but because no page has ever written it. The launch calendar's PO picker
-- held the PO's uuid and saved only its NAME as text, discarding the
-- relationship at the moment it was created. That is fixed in the same
-- change as this migration.
--
-- Why not measure launches by period lift instead (sales in the launch
-- window vs a trailing baseline)? Because it cannot work for this business.
-- Measured across all 61 launches, exactly ONE has a window that does not
-- overlap another launch; the rest overlap between 1 and 15 others. With
-- that density there is no clean baseline anywhere, and the metric inverts:
-- a launch that follows a big event scores terribly because its baseline
-- window contains that event's surge. Overlapping launches can only be
-- separated by WHICH SKUS SOLD, never by time -- which is precisely what
-- linked_po_id makes possible and nothing else does.
--
-- So this view does not estimate. It reports whether each launch is
-- measurable, and surfaces the unlinked ones as a worklist.

create or replace view public.launch_measurability_v as
with base as (
  select
    l.id,
    l.company_entity_id,
    l.title,
    l.launch_date,
    l.launch_end_date,
    l.launch_type,
    l.product_title,
    l.po_number,
    l.linked_po_id,
    l.launch_date                                        as window_start,
    coalesce(l.launch_end_date, l.launch_date + 13)      as window_end
  from public.launch_calendar l
  where l.launch_date is not null
),
counted as (
  select b.*,
    (select count(*) from base o
      where o.id <> b.id
        and o.company_entity_id = b.company_entity_id
        and o.window_start <= b.window_end
        and o.window_end   >= b.window_start) as overlapping_launches
  from base b
)
select
  c.id,
  c.company_entity_id,
  c.title,
  c.launch_date,
  c.launch_end_date,
  c.launch_type,
  c.product_title,
  c.po_number,
  c.linked_po_id,
  c.window_start,
  c.window_end,
  (c.window_end - c.window_start + 1)          as window_days,
  (c.launch_date <= current_date)              as has_happened,
  (c.linked_po_id is not null)                 as is_linked,
  c.overlapping_launches,
  h.po_name,
  h.is_new_product_po,
  h.expected_arrival_date,
  -- Units/SKUs the linked PO actually covers -- the basis for any real
  -- measurement of this launch.
  (select count(*)             from public.po_lines pl where pl.po_header_id = c.linked_po_id) as po_line_count,
  (select sum(pl.qty)          from public.po_lines pl where pl.po_header_id = c.linked_po_id) as po_units,
  case
    when c.linked_po_id is not null then 'measurable'
    -- Kept as a category rather than dropped, but it describes almost
    -- nothing today: exactly one launch in the calendar qualifies.
    when c.overlapping_launches = 0 then 'estimable_by_period'
    else 'not_measurable'
  end as measurability,
  case
    when c.linked_po_id is not null then null
    when c.overlapping_launches = 0 then
      'No PO linked. Window is clean, so period-over-period is directionally usable, but it is an estimate, not attribution.'
    else
      'No PO linked, and ' || c.overlapping_launches ||
      ' other launch(es) share this window -- period comparison cannot separate them. Link a PO to measure this launch.'
  end as measurability_note
from counted c
left join public.po_headers h on h.id = c.linked_po_id;

alter view public.launch_measurability_v set (security_invoker = true);

comment on view public.launch_measurability_v is
  'Per launch: whether it can be measured, and why not when it cannot. measurability is "measurable" (linked_po_id set -- use launch_actuals_v for real SKU-level results), "estimable_by_period" (no PO but a non-overlapping window), or "not_measurable" (no PO and overlapping launches). Filter is_linked = false and has_happened = true for the tagging worklist. Do NOT estimate launch performance from sales in the launch window without checking overlapping_launches -- at this calendar density the comparison is usually meaningless and sometimes inverted.';

-- Teach Ask SILO what this is, and specifically what NOT to do with it --
-- a new object gets auto-discovered columns but no meaning, and the
-- dangerous mistake here (estimating a launch from window sales) is exactly
-- the one a model would otherwise make.
select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog
set description = 'Per launch: whether its performance can actually be measured. measurability = measurable (a PO is linked, so launch_actuals_v gives real SKU-level results), estimable_by_period (no PO but a clean non-overlapping window), or not_measurable (no PO and overlapping launches). IMPORTANT: never estimate a launch''s performance from total sales in its date window without checking overlapping_launches -- launches here overlap heavily and that comparison is usually meaningless and sometimes inverted. Filter is_linked = false and has_happened = true for the PO-tagging worklist.',
    keywords = array['launch performance','launch measurable','did the launch work','linked po','launch attribution','tagging worklist','launch overlap']
where relname = 'launch_measurability_v';

-- ============================================================
-- 20260826080000_launch_product_actuals.sql
-- ============================================================
-- Measure launches through the products already attached to them.
--
-- The launch->PO link (see 20260826070000) is the strongest key, but it is
-- empty and only fills going forward. Meanwhile launch_product_readiness
-- already holds 138 manually-attached products across 21 launches, and that
-- chain reaches sales today with no tagging from anyone:
--
--   launch_product_readiness.product_title
--     -> products_master.product_title   (89% exact match)
--     -> products_master.sku             (77% of those reach sales_by_day)
--     -> sales_by_day                    (units + net sales in the window)
--
-- On joining by title: products_master is VARIANT-grained -- one row per
-- SKU, with product_title + variant_title -- and carries no product-level
-- id. product_title IS the product identity in this schema (it is what the
-- launch calendar's own picker groups by). So this is not a workaround for
-- a missing key; it is the key. The real fragility is that retitling a
-- product silently detaches its history, which is true of the catalog
-- generally.
--
-- Why not launch_calendar.product_sku: it is product-level and matches 0 of
-- sales_by_day's size-prefixed variant SKUs. Measured, not assumed.
--
-- Why not period lift (window sales vs trailing baseline): of 61 launches
-- exactly ONE has a non-overlapping window. See 20260826070000.

create index if not exists products_master_title_key_idx
  on public.products_master (lower(btrim(product_title)));
create index if not exists launch_product_readiness_title_key_idx
  on public.launch_product_readiness (lower(btrim(product_title)));

-- ── Launch x product grain ────────────────────────────────────────────
-- The grain a concept brief actually wants: which product in this launch
-- sold, not just the launch total.
create or replace view public.launch_product_sales_v as
with w as (
  select
    r.id                                            as readiness_id,
    r.launch_id,
    r.company_entity_id,
    r.product_title,
    r.product_type,
    r.expected_units,
    l.title                                         as launch_title,
    l.launch_date,
    l.launch_end_date,
    l.launch_date                                   as window_start,
    coalesce(l.launch_end_date, l.launch_date + 29) as window_end
  from public.launch_product_readiness r
  join public.launch_calendar l on l.id = r.launch_id
  where l.launch_date is not null
    and r.product_title is not null
    and btrim(r.product_title) <> ''
),
sku as (
  select distinct w.readiness_id, pm.sku
  from w
  join public.products_master pm
    on lower(btrim(pm.product_title)) = lower(btrim(w.product_title))
   and pm.company_entity_id = w.company_entity_id
  where pm.sku is not null
)
select
  w.readiness_id,
  w.launch_id,
  w.company_entity_id,
  w.launch_title,
  w.launch_date,
  w.launch_end_date,
  w.window_start,
  w.window_end,
  w.product_title,
  w.product_type,
  w.expected_units,
  count(distinct sku.sku)                                        as skus_matched,
  (count(distinct sku.sku) > 0)                                  as is_resolved,
  coalesce(sum(s.total_quantity_sold), 0)                        as units_sold,
  round(coalesce(sum(s.total_net_sales), 0), 2)                  as net_sales,
  round(coalesce(sum(s.total_gross_sales), 0), 2)                as gross_sales,
  coalesce(sum(s.total_orders), 0)                               as orders,
  -- Sell-through only means something when someone said what was expected.
  case when w.expected_units > 0
       then round(coalesce(sum(s.total_quantity_sold), 0)::numeric / w.expected_units, 4)
  end                                                            as pct_of_expected_units
from w
left join sku on sku.readiness_id = w.readiness_id
left join public.sales_by_day s
  on s.sku = sku.sku
 and s.company_entity_id = w.company_entity_id
 and s.day_date between w.window_start and w.window_end
group by w.readiness_id, w.launch_id, w.company_entity_id, w.launch_title,
         w.launch_date, w.launch_end_date, w.window_start, w.window_end,
         w.product_title, w.product_type, w.expected_units;

alter view public.launch_product_sales_v set (security_invoker = true);

comment on view public.launch_product_sales_v is
  'One row per product attached to a launch, with what those SKUs actually sold inside the launch window (launch_date through launch_end_date, or 30 days when no end date is set). Resolves products by title through products_master -- which is variant-grained, so product_title is the product identity here. is_resolved = false means the title matched nothing in the catalog, NOT that it sold nothing. A SKU can belong to more than one launch (refreshes, restocks), so these rows are correct per launch but will double-count if summed across launches. For an existing-product refresh this is sales during the window, not incremental lift.';

-- ── Launch grain ──────────────────────────────────────────────────────
create or replace view public.launch_product_actuals_v as
select
  p.launch_id,
  p.company_entity_id,
  p.launch_title,
  p.launch_date,
  p.launch_end_date,
  p.window_start,
  p.window_end,
  (p.window_end - p.window_start + 1)             as window_days,
  count(*)                                        as products_attached,
  count(*) filter (where p.is_resolved)           as products_resolved,
  round(count(*) filter (where p.is_resolved)::numeric
        / nullif(count(*), 0), 4)                 as resolution_rate,
  sum(p.skus_matched)                             as skus_matched,
  sum(p.units_sold)                               as units_sold,
  round(sum(p.net_sales), 2)                      as net_sales,
  round(sum(p.gross_sales), 2)                    as gross_sales,
  sum(p.orders)                                   as orders,
  sum(p.expected_units)                           as expected_units,
  case when sum(p.expected_units) > 0
       then round(sum(p.units_sold)::numeric / sum(p.expected_units), 4)
  end                                             as pct_of_expected_units,
  -- Partial resolution is the quiet failure mode: a launch whose titles
  -- mostly missed the catalog looks like a weak launch instead of an
  -- unmeasured one. Say which it is.
  case
    when count(*) = 0 then 'no products attached'
    when count(*) filter (where p.is_resolved) = 0 then
      'none of the attached product titles matched the catalog -- not measured, not zero'
    when count(*) filter (where p.is_resolved) < count(*) then
      'partial: ' || count(*) filter (where p.is_resolved) || ' of ' || count(*) ||
      ' product titles matched the catalog; totals cover only those'
    else 'all attached products resolved'
  end                                             as resolution_note
from public.launch_product_sales_v p
group by p.launch_id, p.company_entity_id, p.launch_title, p.launch_date,
         p.launch_end_date, p.window_start, p.window_end;

alter view public.launch_product_actuals_v set (security_invoker = true);

comment on view public.launch_product_actuals_v is
  'What a launch actually sold, measured through the products attached to it in launch_product_readiness. Available today for launches with attached products -- unlike launch_actuals_v, which needs launch_calendar.linked_po_id and currently has none. ALWAYS read resolution_note alongside the totals: a launch whose product titles did not match the catalog reports low numbers because it was not measured, not because it sold little. Do not sum net_sales across launches -- a SKU can belong to several.';

-- ── Fold product-based measurement into the measurability report ──────
-- Recreated rather than replaced: new columns land mid-list, and
-- create-or-replace cannot reorder a view's columns.
drop view if exists public.launch_measurability_v;

create view public.launch_measurability_v as
with base as (
  select
    l.id, l.company_entity_id, l.title, l.launch_date, l.launch_end_date,
    l.launch_type, l.product_title, l.po_number, l.linked_po_id,
    l.launch_date                                   as window_start,
    coalesce(l.launch_end_date, l.launch_date + 13) as window_end
  from public.launch_calendar l
  where l.launch_date is not null
),
counted as (
  select b.*,
    (select count(*) from base o
      where o.id <> b.id
        and o.company_entity_id = b.company_entity_id
        and o.window_start <= b.window_end
        and o.window_end   >= b.window_start) as overlapping_launches,
    (select count(*) from public.launch_product_readiness r
      where r.launch_id = b.id)               as products_attached,
    (select coalesce(a.products_resolved, 0) from public.launch_product_actuals_v a
      where a.launch_id = b.id)               as products_resolved
  from base b
)
select
  c.id, c.company_entity_id, c.title, c.launch_date, c.launch_end_date,
  c.launch_type, c.product_title, c.po_number, c.linked_po_id,
  c.window_start, c.window_end,
  (c.window_end - c.window_start + 1)          as window_days,
  (c.launch_date <= current_date)              as has_happened,
  (c.linked_po_id is not null)                 as is_linked,
  c.overlapping_launches,
  c.products_attached,
  c.products_resolved,
  h.po_name, h.is_new_product_po, h.expected_arrival_date,
  (select count(*)    from public.po_lines pl where pl.po_header_id = c.linked_po_id) as po_line_count,
  (select sum(pl.qty) from public.po_lines pl where pl.po_header_id = c.linked_po_id) as po_units,
  case
    when c.linked_po_id is not null           then 'measurable_by_po'
    when coalesce(c.products_resolved,0) > 0  then 'measurable_by_products'
    when c.overlapping_launches = 0           then 'estimable_by_period'
    else 'not_measurable'
  end as measurability,
  case
    when c.linked_po_id is not null then null
    when coalesce(c.products_resolved,0) > 0 then
      'Measured through ' || c.products_resolved || ' attached product(s) -- see launch_product_actuals_v. Linking a PO would make it exact.'
    when c.products_attached > 0 then
      'Products are attached but none of their titles matched the catalog, so nothing resolves. Check the titles against products_master.'
    when c.overlapping_launches = 0 then
      'No PO and no products attached. Window is clean, so period-over-period is directionally usable, but it is an estimate, not attribution.'
    else
      'No PO, no products attached, and ' || c.overlapping_launches ||
      ' other launch(es) share this window -- period comparison cannot separate them. Attach products or link a PO.'
  end as measurability_note
from counted c
left join public.po_headers h on h.id = c.linked_po_id;

alter view public.launch_measurability_v set (security_invoker = true);

comment on view public.launch_measurability_v is
  'Per launch: whether its performance can be measured, and why not when it cannot. measurability = measurable_by_po (linked_po_id set, use launch_actuals_v), measurable_by_products (products attached and resolved to the catalog, use launch_product_actuals_v), estimable_by_period (neither, but a clean non-overlapping window), or not_measurable. NEVER estimate a launch from total sales in its window without checking overlapping_launches -- launches here overlap heavily and that comparison is usually meaningless and sometimes inverted. Filter has_happened = true and measurability = not_measurable for the tagging worklist.';

-- Teach Ask SILO the new views, including the misreading to avoid.
select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  description = case relname
    when 'launch_product_actuals_v' then 'What a launch actually sold, measured through the products attached to it in launch_product_readiness (resolved to the catalog by product title). This is the view to use for "how did that launch do" today. ALWAYS read resolution_note with the totals: a launch whose product titles did not match the catalog shows low numbers because it was not measured, not because it sold little. Never sum net_sales across launches -- a SKU can belong to several.'
    when 'launch_product_sales_v' then 'One row per product attached to a launch with what those SKUs sold in the launch window. The grain for "which product in this launch sold". is_resolved = false means the title matched nothing in the catalog, not that it sold nothing.'
    else description end,
  keywords = case relname
    when 'launch_product_actuals_v' then array['launch performance','how did the launch do','launch sales','launch results','drop performance','units sold launch']
    when 'launch_product_sales_v' then array['launch product sales','which product sold','product in launch','launch sku performance']
    else keywords end
where relname in ('launch_product_actuals_v','launch_product_sales_v');


-- ═══════════════════════════════════════════════════════════════════
-- 20260826090000_quickbooks_locations.sql
-- ═══════════════════════════════════════════════════════════════════

-- QuickBooks locations: the dimension journal entries get tagged with, so one
-- revenue account serves every store instead of one account per store.
--
-- Baseballism runs 28 active locations. Per-location ACCOUNTS would mean 56
-- accounts for revenue and refunds alone, which is why accounting_coa_map's
-- revenue_template/refunds_template keys carry a {location} placeholder today.
-- Tagging a line with a location replaces that entirely: one account id, plus
-- a location reference per line.
--
-- NAMING: QuickBooks calls this "Location" in its UI and `Department` in its
-- API (the UI label is even renameable -- Location / Division / Store /
-- Territory). Everything here is named `location`, matching what a human sees
-- in QuickBooks; only the API calls in quickbooks-accounts-sync say
-- Department. Do not confuse this with QBO `Class`, a separate dimension SILO
-- does not use.

create table if not exists public.quickbooks_locations (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.quickbooks_connections(id) on delete cascade,
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  -- QBO Department.Id
  qbo_location_id text not null,
  name text not null,
  -- "Parent:Child" path for a sub-location, same shape as an account's
  -- FullyQualifiedName.
  fully_qualified_name text,
  is_active boolean not null default true,

  synced_at timestamptz not null default now()
);

create unique index if not exists uq_quickbooks_locations_connection_location
  on public.quickbooks_locations (connection_id, qbo_location_id);

create index if not exists idx_quickbooks_locations_company
  on public.quickbooks_locations (company_entity_id, is_active);

alter table public.quickbooks_locations enable row level security;

-- No credentials here, and the mapping UI on Accounting Export is not
-- admin-only -- same stance as quickbooks_accounts.
drop policy if exists quickbooks_locations_active_select on public.quickbooks_locations;
create policy quickbooks_locations_active_select
  on public.quickbooks_locations for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- Location tracking is a QBO preference (and a Plus/Advanced feature). When it
-- is off, Department returns nothing -- indistinguishable from "enabled but
-- none created" unless we record the preference itself. Without this the
-- mapping UI would show an empty dropdown and no reason why.
alter table public.quickbooks_connections
  add column if not exists location_tracking_enabled boolean;

comment on column public.quickbooks_connections.location_tracking_enabled is
  'QBO Preferences.AccountingInfoPrefs.TrackDepartments, read by quickbooks-accounts-sync. Null = not yet checked; false = location tracking is off in QuickBooks, so no locations can exist.';

-- Maps a SILO sales location to a QBO location.
--
-- Keyed on sales_by_day's `location_tag`, NOT locations.location_code.
-- Measured 2026-08-26 over 12 months of sales: 19 distinct location_tags, only
-- 10 matching a locations.location_code exactly, and 3 (field_of_dreams,
-- st_louis, mission_viejo) not matching even case-insensitively, because
-- location_code is inconsistently formatted (snake_case for some rows, Title
-- Case with spaces and periods for others). Routing the mapping through
-- `locations` would therefore drop real revenue locations silently. location_tag
-- is what accounting_sales_buckets() actually emits and what the journal is
-- built from, so it is the honest key. Fixing locations.location_code is a
-- separate cleanup and does not block this.
create table if not exists public.accounting_location_map (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  location_tag text not null,
  qbo_location_id text,
  -- Denormalized so a mapping whose QBO location was archived still renders as
  -- a name to flag rather than a bare id.
  qbo_location_name text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);

create unique index if not exists uq_accounting_location_map_company_tag
  on public.accounting_location_map (company_entity_id, location_tag);

alter table public.accounting_location_map enable row level security;

drop policy if exists accounting_location_map_active_select on public.accounting_location_map;
create policy accounting_location_map_active_select
  on public.accounting_location_map for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- Same write gate as accounting_coa_map: any active member of the company can
-- maintain the mapping, since this is the finance team's own working data and
-- the page is already scoped to them.
drop policy if exists accounting_location_map_active_write on public.accounting_location_map;
create policy accounting_location_map_active_write
  on public.accounting_location_map for all
  to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());

drop trigger if exists stamp_created_by on public.accounting_location_map;
create trigger stamp_created_by
  before insert on public.accounting_location_map
  for each row execute function public.stamp_created_by();

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  is_hidden = false,
  keywords = array['quickbooks location','qbo location','department','store mapping','location mapping','journal location'],
  description = $d$QuickBooks Online locations (QBO's "Location" dimension, called Department in its API), mirrored by the quickbooks-accounts-sync edge function. A journal line is tagged with a location instead of using a separate per-store revenue account -- Baseballism has 28 active locations, so per-location accounts would not scale. Join accounting_location_map.qbo_location_id to see which SILO sales location posts to which QBO location. Read-only mirror; SILO does not create locations in QuickBooks.$d$
where relname = 'quickbooks_locations';

update public.silo_chat_schema_catalog set
  is_hidden = false,
  keywords = array['location mapping','store mapping','location tag','qbo location','accounting export locations'],
  description = $d$Maps a SILO sales location (sales_by_day.location_tag, the same key accounting_sales_buckets() emits) to a QuickBooks location id, for tagging posted journal lines. Deliberately keyed on location_tag rather than locations.location_code: location_code is inconsistently formatted and only 10 of 19 tags match it exactly, so routing through the locations table would silently drop real revenue locations.$d$
where relname = 'accounting_location_map';

-- ============================================================
-- 20260826100000_chat_query_timeout_30s.sql
-- ============================================================
-- Ask SILO run_sql: raise the statement timeout from 10s to 30s.
--
-- Symptom: Product Concepts phase 2 kept recording its most valuable
-- fields as unknown rather than filling them. The concepts themselves
-- said why, in their own unknowns arrays:
--
--   economics                -- "po_lines/po_headers cost query timed out
--                                during phase 2 grounding attempt"
--   suggested_size_breakdown -- "shopify_order_lines size-curve query
--                                timed out during phase 2 grounding
--                                attempt"
--   Factory                  -- "the production-history lookup timed out
--                                and wasn't re-run before drafting"
--
-- So economics/forecast/provenance sat at 0 of 18 concepts. The model was
-- behaving correctly -- the tool schema tells it a missing key means
-- "unavailable" and that a guessed unit cost is not acceptable -- but the
-- queries that would have grounded those fields could not finish.
--
-- Measured before choosing the number: a representative size-curve query
-- (shopify_order_lines joined to shopify_orders over 180 days, filtered
-- by product title) runs 7.4s on a cold cache -- 34,243 blocks read
-- against 68 cached. That is already 74% of the old budget, so anything
-- marginally heavier, or the same query on a colder cache, exceeds it.
-- 30s gives roughly 4x headroom on that measurement while still bounding
-- a runaway; it is not open-ended.
--
-- This is the SECOND time phase 2 has been starved by tooling rather than
-- by thin data -- 20260825150000 fixed a whitespace bug with the same
-- signature (six fields recorded as unknown citing "repeated query
-- tooling error"). Worth remembering when a brief comes back sparse: read
-- the unknowns array before concluding the data is not there.
--
-- Nothing else changes. Same normalisation, same single-statement guard,
-- same semicolon rejection, same 500-row cap, still SECURITY INVOKER so
-- RLS scopes every read to the calling user.

create or replace function public.chat_run_readonly_query(query text)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  result  jsonb;
  trimmed text;
begin
  -- Normalise: strip any leading run of whitespace and/or SQL comments,
  -- then trailing whitespace. btrim with an explicit character set --
  -- the bare trim()/btrim() default is a space, which was the bug.
  trimmed := btrim(
    regexp_replace(query, '^(\s+|--[^\n]*(\n|$)|/\*.*?\*/)+', ''),
    E' \t\r\n'
  );

  -- One trailing semicolon is fine; strip it rather than rejecting the
  -- whole statement over it. Anything beyond that still trips the
  -- multi-statement guard below.
  if right(trimmed, 1) = ';' then
    trimmed := btrim(left(trimmed, length(trimmed) - 1), E' \t\r\n');
  end if;

  if trimmed !~* '^(select|with)\s' then
    -- Echo what was actually parsed. The old message named the wrong
    -- problem and gave the caller nothing to correct against.
    raise exception
      'Only a single SELECT or WITH (read-only) statement is allowed (parsed statement began: %)',
      left(coalesce(nullif(trimmed, ''), '<empty>'), 40);
  end if;

  if trimmed ~ ';' then
    raise exception 'Statement must not contain a semicolon (single statement only)';
  end if;

  -- 10s -> 30s. See the header for the measurement behind this number.
  set local statement_timeout = '30s';

  execute format(
    'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) user_query limit 500) t',
    trimmed
  ) into result;

  return result;
end;
$function$;


-- ═══════════════════════════════════════════════════════════════════
-- 20260826110000_per_location_accounts.sql
-- ═══════════════════════════════════════════════════════════════════

-- Per-location revenue and refund accounts, replacing the {location} name
-- templates in accounting_coa_map.
--
-- WHY THE TEMPLATES CANNOT WORK. accounting_coa_map.revenue_template and
-- refunds_template expand "{location}" into an account NAME. That assumes one
-- naming convention. Baseballism's CPA-approved chart of accounts has at least
-- three, verified against the live QuickBooks company 2026-08-26:
--
--   In Store Retail Revenue - Shopify (Atlanta)        <- convention A
--   In Store Retail Sales Revenue - Shopify (Texas)    <- convention B ("Sales")
--   In Store Retail Revenue - (Shopify Hohokam)        <- parens misplaced
--
-- Refunds are worse: "Sales Refunds - (Texas)", "Sales Refund (Texas)" and
-- "Sales Refunds - Shopify (Goodyear)" all coexist. Measured against the real
-- file, a single template resolved for only 13 of 21 mapped locations -- the
-- misses included Field of Dreams, Texas, Sacramento, Goodyear and Allen,
-- roughly $2.6M of 2026 revenue that would have posted to account names that do
-- not exist.
--
-- The fix is the same one used for the accounts themselves: bind to QuickBooks
-- account IDs per location and stop deriving names. An id does not care what
-- the account is called or which convention it was created under.
--
-- accounting_location_map already holds exactly one row per sales location, so
-- these belong there rather than in a new table.

alter table public.accounting_location_map
  add column if not exists qbo_revenue_account_id   text,
  add column if not exists qbo_revenue_account_name text,
  add column if not exists qbo_refunds_account_id   text,
  add column if not exists qbo_refunds_account_name text;

comment on column public.accounting_location_map.qbo_revenue_account_id is
  'QBO Account.Id this location''s sales revenue posts to. Replaces accounting_coa_map.revenue_template, whose {location} name expansion cannot survive three competing naming conventions in the real chart of accounts.';

comment on column public.accounting_location_map.qbo_refunds_account_id is
  'QBO Account.Id this location''s refunds post to. Replaces accounting_coa_map.refunds_template, for the same reason.';

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  keywords = array['location mapping','store mapping','location tag','qbo location',
                   'revenue account by location','refund account by location','accounting export locations'],
  description = $d$Maps a SILO sales location (sales_by_day.location_tag, the key accounting_sales_buckets() emits) to a QuickBooks location id AND to that location's own revenue and refund account ids. Keyed on location_tag rather than locations.location_code, which is inconsistently formatted -- only 10 of 19 tags match it exactly, so routing through the locations table would silently drop real revenue locations. The per-location account columns exist because Baseballism's chart of accounts uses at least three naming conventions for store revenue accounts ("In Store Retail Revenue - Shopify (X)", "In Store Retail Sales Revenue - Shopify (X)", and a parens-misplaced variant), so a name template resolved for only 13 of 21 locations. Binding to account ids removes the naming problem entirely.$d$
where relname = 'accounting_location_map';

-- ============================================================
-- 20260826120000_top_sellers_type_variance.sql
-- ============================================================
-- Period-over-period units by product type, for the Top Sellers report.
--
-- The page reads inventory_workboard_v, which carries TRAILING windows only
-- (qty_7d / sold_30 / qty_90d / qty_365d) with no prior-period equivalent,
-- so a "% change" column cannot be derived from what the page already has.
-- Pulling raw rows client-side is not an option either: a 365-day window
-- needs three years of sales_by_day to compare against.
--
-- So the aggregation happens here, same reasoning as
-- sales_verification_filtered_summary -- ~36 rows back instead of a
-- multi-hundred-thousand row client scan.
--
-- Two comparisons, because they routinely disagree and only showing one is
-- how a report misleads. Measured live while writing this, 7-day window:
-- Youth was -33% against the prior week and +126% against the same week
-- last year. The first says the back-to-school surge is over; the second
-- says the category is far bigger than it was. Both true, and a reader
-- given only the first would conclude the wrong thing.
--
-- LAST YEAR IS 364 DAYS BACK, NOT 365 -- exactly 52 weeks, so the window
-- lands on the same weekdays. For retail a window that shifts a Saturday
-- in or out moves the number more than real demand does, and 365 does
-- exactly that.
--
-- Windows are COMPLETE days ending yesterday. Today is excluded because it
-- is partial and would drag every current-period figure down against two
-- full comparison windows.
--
-- SECURITY INVOKER on purpose: RLS on sales_by_day scopes every read to the
-- caller's active company, exactly as it does for the rest of the page.

create or replace function public.top_sellers_type_variance(
  p_days           int,
  p_location_tags  text[] default null
)
returns table (
  product_type   text,
  units_current  bigint,
  units_prev     bigint,
  units_ly       bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  with p as (
    select
      greatest(coalesce(p_days, 30), 1)                          as days,
      current_date - greatest(coalesce(p_days, 30), 1)           as cur_start,
      current_date - 1                                           as cur_end
  )
  select
    s.product_type,
    coalesce(sum(s.total_quantity_sold)
      filter (where s.day_date between p.cur_start and p.cur_end), 0)::bigint,
    coalesce(sum(s.total_quantity_sold)
      filter (where s.day_date between p.cur_start - p.days and p.cur_end - p.days), 0)::bigint,
    coalesce(sum(s.total_quantity_sold)
      filter (where s.day_date between p.cur_start - 364 and p.cur_end - 364), 0)::bigint
  from public.sales_by_day s
  cross join p
  where s.day_date >= p.cur_start - 364 - p.days
    and s.day_date <= p.cur_end
    and s.product_type is not null
    and (p_location_tags is null or s.location_tag = any (p_location_tags))
  group by s.product_type
  having coalesce(sum(s.total_quantity_sold)
           filter (where s.day_date between p.cur_start and p.cur_end), 0) > 0;
$$;

revoke all on function public.top_sellers_type_variance(int, text[]) from public, anon;
grant execute on function public.top_sellers_type_variance(int, text[]) to authenticated;

comment on function public.top_sellers_type_variance(int, text[]) is
  'Units by product type for three windows: the trailing p_days complete days ending yesterday, the p_days before that, and the same window 364 days back (52 weeks, so weekdays align -- not 365). Optional p_location_tags filters to a store group. SECURITY INVOKER, so RLS scopes it to the caller''s active company. Returns only types that sold something in the current window.';


-- Product-title sales rollup (20260826230000) -- see the migration for the
-- match-rate measurements and why unmatched SKUs are kept, not dropped.
create or replace view public.sales_by_product_title_daily_v
with (security_invoker = true) as
select
  s.company_entity_id,
  coalesce(pm.product_title, s.product_name)             as product_title,
  case when pm.sku is not null then 'products_master'
       else 'sales_fallback' end                         as title_source,
  coalesce(pm.product_type, s.product_type)              as product_type,
  s.location_tag,
  s.day_date,
  count(distinct s.sku)                                  as variant_skus,
  sum(s.total_quantity_sold)                             as units_sold,
  sum(s.total_orders)                                    as orders,
  sum(s.total_gross_sales)                               as gross_sales,
  sum(s.total_discounts)                                 as discounts,
  sum(s.total_refunds)                                   as refunds,
  sum(s.total_net_sales)                                 as net_sales
from public.sales_by_day s
left join public.products_master pm
  on pm.sku = s.sku
 and pm.company_entity_id = s.company_entity_id
group by 1, 2, 3, 4, 5, 6;

comment on view public.sales_by_product_title_daily_v is
  'Sales rolled up from SKU variants to product title, per location per day. The grain buying decisions are made at, and the one place the sales_by_day -> products_master title join is defined. title_source = ''sales_fallback'' means the SKU had no products_master row and the title came from sales_by_day.product_name (about 1% of rows) -- those are still counted, never dropped. SECURITY INVOKER, so RLS scopes it to the caller''s active company. Note ''x-redo'' (Package Protection) is the Redo checkout line item, not merchandise -- filter it when ranking real products.';

grant select on public.sales_by_product_title_daily_v to authenticated;

-- ============================================================
-- 20260826130000_wow_report_rpc.sql
-- ============================================================
-- Week over Week report data in one call, scoped to the online store.
--
-- Background: the weekly report existed as a hand-filled HTML form -- every
-- figure typed in from Shopify, GA4 and Ads Manager by hand. Roughly
-- two-thirds of those fields are already in SILO, so this returns them.
--
-- ONLINE SCOPE. Orders are source_name = 'web' (the Shopify online store);
-- sales and inventory are location_tag = 'online', which is what
-- locations.store_type = 'online' covers -- exactly one location code. That
-- matters: blended across retail POS and wholesale, AOV reads $76.34 and the
-- returning rate 27%. Online alone it is $93.43 and 33.9%. Same week, very
-- different business.
--
-- Channel mix stays all-channel on purpose, as context beside the online
-- figures, and it doubles as the template's TikTok attribution table.
--
-- INVENTORY IS DE-DUPLICATED, one row per SKU via distinct on. The current
-- inventory matview carries duplicate sku/location rows -- 4,728 pairs
-- overall, 191 in the online location -- so a naive sum overstates online
-- units by about 5% (303,826 vs 287,684). Summing by product title without
-- this produced 104,980 units of a single drawstring bag.
--
-- Last year is 364 days back, not 365: exactly 52 weeks, so the window lands
-- on the same weekdays. A 7-day window that shifts a Saturday in or out moves
-- the number more than real demand does.
--
-- Deliberately absent: add-to-cart / reach-checkout / complete-checkout.
-- SILO holds those only for Meta AD traffic, not sitewide, so a sitewide
-- funnel would be wrong rather than incomplete. Those stay manual from GA4.
--
-- SECURITY INVOKER: RLS scopes every read to the caller's active company.

create or replace function public.wow_report(p_report_date date default current_date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with w as (
  select p_report_date       as e,   p_report_date - 6   as s,
         p_report_date - 7   as pe,  p_report_date - 13  as ps,
         p_report_date - 364 as lye, p_report_date - 370 as lys
),
ord as (
  select o.order_id, o.customer_id, o.total_price
  from public.shopify_orders o cross join w
  where o.shopify_created_at::date between w.s and w.e
    and o.cancelled_at is null
    and o.source_name = 'web'
),
ord_all as (
  select coalesce(o.resolved_channel_name, o.source_name, 'Unknown') as channel,
         o.total_price
  from public.shopify_orders_v o cross join w
  where o.shopify_created_at::date between w.s and w.e and o.cancelled_at is null
),
wk_cust as (select distinct customer_id from ord where customer_id is not null),
firsts as (
  select o.customer_id, min(o.shopify_created_at::date) as first_d
  from public.shopify_orders o
  join wk_cust c on c.customer_id = o.customer_id
  where o.cancelled_at is null
  group by 1
),
sbd as (
  select s.* from public.sales_by_day s cross join w
  where s.day_date between w.ps and w.e
    and lower(btrim(s.location_tag)) = 'online'
),
cur_cat as (select product_type, sum(total_net_sales) v from sbd cross join w
            where day_date between w.s and w.e and product_type is not null group by 1),
prev_cat as (select product_type, sum(total_net_sales) v from sbd cross join w
             where day_date between w.ps and w.pe and product_type is not null group by 1),
cat_total as (select sum(v) t from cur_cat),
inv as (
  select distinct on (variant_sku)
         variant_sku, product_title, total_available_quantity
  from public.inventory_on_hand_current_mv
  where lower(btrim(location_tag)) = 'online'
  order by variant_sku, snapshot_at desc, id desc
),
inv_by_title as (
  select lower(btrim(product_title)) k, sum(total_available_quantity) oh
  from inv group by 1
)
select jsonb_build_object(
  'report_date', p_report_date,
  'scope', 'online',
  'window', (select jsonb_build_object('start', w.s, 'end', w.e, 'prev_start', w.ps,
                    'prev_end', w.pe, 'ly_start', w.lys, 'ly_end', w.lye) from w),
  'core', (select jsonb_build_object(
      'gross_sales', round(coalesce(sum(total_price),0)::numeric,0),
      'orders', count(*),
      'aov', round((coalesce(sum(total_price),0)/nullif(count(*),0))::numeric,2)) from ord),
  'customers', (select jsonb_build_object(
      'total', count(*), 'returning', count(*) filter (where first_d < (select s from w)),
      'returning_pct', round(100.0*count(*) filter (where first_d < (select s from w))/nullif(count(*),0),1),
      'history_starts', (select min(shopify_created_at)::date from public.shopify_orders)) from firsts),
  'inventory', (select jsonb_build_object(
      'units_on_hand', coalesce(sum(total_available_quantity),0),
      'skus', count(*)) from inv),
  'channels', (select coalesce(jsonb_agg(x order by sv desc),'[]'::jsonb) from (
      select jsonb_build_object('channel', channel, 'sales', round(sum(total_price)::numeric,0),
               'pct', round(100.0*sum(total_price)/nullif((select sum(total_price) from ord_all),0),1)) x,
             sum(total_price) sv
      from ord_all group by channel) c),
  'ga4', (select jsonb_build_object(
      'sessions_ty', coalesce(sum(sessions) filter (where day_date between (select s from w) and (select e from w)),0),
      'sessions_ly', coalesce(sum(sessions) filter (where day_date between (select lys from w) and (select lye from w)),0),
      'revenue_ty', round(coalesce(sum(conversion_value) filter (where day_date between (select s from w) and (select e from w)),0)::numeric,0),
      'revenue_ly', round(coalesce(sum(conversion_value) filter (where day_date between (select lys from w) and (select lye from w)),0)::numeric,0)
    ) from public.marketing_kpis_daily where platform='ga4'),
  'top_products', (select coalesce(jsonb_agg(x order by u desc),'[]'::jsonb) from (
      select jsonb_build_object('product', p.product_name, 'units', p.u,
               'sales', round(p.sales::numeric,0),
               'on_hand', i.oh,
               'days_of_stock', case when p.u > 0 and i.oh is not null
                                     then round((i.oh/(p.u/7.0))::numeric,0) end) x, p.u
      from (select s.product_name, sum(s.total_quantity_sold) u, sum(s.total_net_sales) sales
            from sbd s cross join w
            where s.day_date between w.s and w.e and s.product_name is not null
              and coalesce(s.product_type,'') <> 'Package Protection'
            group by 1 order by 2 desc limit 10) p
      left join inv_by_title i on i.k = lower(btrim(p.product_name))) t),
  'categories', (select coalesce(jsonb_agg(x order by v desc),'[]'::jsonb) from (
      select jsonb_build_object('category', c.product_type, 'sales', round(c.v::numeric,0),
               'pct', round(100.0*c.v/nullif((select t from cat_total),0),1),
               'wow', round(100.0*(c.v-p.v)/nullif(p.v,0),1)) x, c.v
      from cur_cat c left join prev_cat p using (product_type) order by c.v desc limit 12) g),
  'paid', (select coalesce(jsonb_agg(x order by sp desc),'[]'::jsonb) from (
      select jsonb_build_object('platform', m.platform, 'campaign', m.campaign_name,
               'spend', round(sum(m.spend)::numeric,0),
               'roas', round((sum(m.conversion_value)/nullif(sum(m.spend),0))::numeric,2),
               'clicks', sum(m.clicks),
               'cost_per_conv', round((sum(m.spend)/nullif(sum(m.conversions),0))::numeric,2)) x,
             sum(m.spend) sp
      from public.marketing_kpis_daily m cross join w
      where m.day_date between w.s and w.e and m.platform in ('meta_ads','google_ads')
      group by m.platform, m.campaign_name having sum(m.spend) > 0 order by sp desc limit 12) pm),
  'creatives', (select coalesce(jsonb_agg(x order by sp desc),'[]'::jsonb) from (
      select jsonb_build_object('ad', p.ad_name, 'spend', round(sum(p.spend)::numeric,0),
               'roas', round((sum(p.conversion_value)/nullif(sum(p.spend),0))::numeric,2),
               'clicks', sum(p.clicks), 'thumb', max(c.thumbnail_url)) x, sum(p.spend) sp
      from public.meta_ad_performance_daily p
      left join public.meta_ad_creatives c on c.ad_id=p.ad_id and c.company_entity_id=p.company_entity_id
      cross join w
      where p.day_date between w.s and w.e
      group by p.ad_name having sum(p.spend) > 0 order by sp desc limit 6) cr)
);
$$;

revoke all on function public.wow_report(date) from public, anon;
grant execute on function public.wow_report(date) to authenticated;

comment on function public.wow_report(date) is
  'Week over Week report data for the 7 days ending p_report_date, scoped to ONLINE: orders are source_name = web (the Shopify online store), sales and inventory are location_tag = online, matching locations.store_type. Channel mix is all-channel on purpose, as context beside the online figures. Inventory is de-duplicated one row per SKU -- the current-inventory matview carries duplicate sku/location rows and a naive sum overstates online units by roughly 5%. Last year is 364 days back so weekdays align. SECURITY INVOKER: RLS scopes every read to the caller''s active company.';

-- ============================================================
-- 20260826140000_wow_report_entries.sql
-- ============================================================
-- The written half of the Week over Week report.
--
-- wow_report() returns everything SILO can measure. This holds everything it
-- cannot: the four genuinely manual sections (Competition, Kimonix,
-- Affiliate, Redo messaging) plus per-section commentary -- which is the
-- actual output of the weekly meeting. Without it the page is a dashboard
-- someone reads, not a report they produce.
--
-- One row per company per report date, so last week's report still exists and
-- this week's survives a reload.
--
-- sections is jsonb rather than a column per field on purpose: the report's
-- shape is still settling and adding "one more box" should not need a
-- migration. Shape is { commentary: {...}, manual: {...} }.
--
-- Measured figures are deliberately NOT stored. They re-query live from
-- wow_report(), so nobody can save a stale number over a real one and
-- reopening an old report shows what the data says today.

create table if not exists public.wow_report_entries (
  id                 uuid primary key default gen_random_uuid(),
  company_entity_id  uuid not null default active_company_id(),
  report_date        date not null,
  sections           jsonb not null default '{}'::jsonb,
  created_by         uuid default auth.uid(),
  updated_by         uuid default auth.uid(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (company_entity_id, report_date)
);

create index if not exists wow_report_entries_co_date_idx
  on public.wow_report_entries (company_entity_id, report_date desc);

alter table public.wow_report_entries enable row level security;

-- Same stance as the mailroom: no narrower role gate. Anyone who can see the
-- company's data can write the week's commentary; the report is a shared
-- artefact, not a restricted one.
drop policy if exists wow_report_entries_active_select on public.wow_report_entries;
create policy wow_report_entries_active_select
  on public.wow_report_entries for select
  using (company_entity_id = active_company_id());

drop policy if exists wow_report_entries_active_insert on public.wow_report_entries;
create policy wow_report_entries_active_insert
  on public.wow_report_entries for insert
  with check (company_entity_id = active_company_id());

drop policy if exists wow_report_entries_active_update on public.wow_report_entries;
create policy wow_report_entries_active_update
  on public.wow_report_entries for update
  using (company_entity_id = active_company_id())
  with check (company_entity_id = active_company_id());

create or replace function public.touch_wow_report_entry()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;

drop trigger if exists trg_touch_wow_report_entry on public.wow_report_entries;
create trigger trg_touch_wow_report_entry
  before update on public.wow_report_entries
  for each row execute function public.touch_wow_report_entry();

comment on table public.wow_report_entries is
  'The written half of the Week over Week report: the manual sections SILO has no source for (Competition, Kimonix, Affiliate, Redo messaging, landing pages, Meta organic) plus per-section commentary. One row per company per report_date. Measured figures are NOT stored here -- they re-query live from wow_report(), so an old report always shows what the data says today rather than a stale snapshot. sections is jsonb so adding a field needs no migration; shape is { commentary: {...}, manual: {...} }.';

-- ============================================================
-- 20260826150000_shopify_sessions_daily.sql
-- ============================================================
-- Shopify storefront funnel and customer mix, pulled from ShopifyQL.
--
-- Why this exists: the Week over Week report needs sessions -> added to cart
-- -> reached checkout -> completed checkout, and a trustworthy
-- returning-customer rate. Neither was available:
--
--   * The funnel was assumed to need GA4 event-level data. It does not --
--     Shopify tracks its own storefront funnel and exposes it through
--     ShopifyQL's `sessions` dataset. The report currently tells the reader
--     to go and fetch those three numbers from GA4 by hand.
--   * The returning-customer rate was being reconstructed from
--     shopify_orders ("did this customer order before?"). That table is a
--     patchwork of partial backfills -- August, September and October 2025
--     and January and March 2026 are missing entirely -- so customers whose
--     earlier orders fall in a hole are counted as new. The rate it produced
--     (33.9%) is understated by an unknown amount. Shopify computes this
--     itself and is the better source.
--
-- Volume is trivial. ShopifyQL aggregates server-side and TIMESERIES day
-- returns ONE ROW PER DAY per shop -- roughly 365 rows per shop per year,
-- about 3,300 a year across nine shops. For scale, sales_by_day is 1.1M
-- rows and inventory_on_hand is 3.5M.
--
-- COMPONENTS ARE STORED, RATIOS ARE NOT. Shopify will hand back a
-- conversion_rate and a returning_customer_rate directly, but storing a
-- ratio means anyone rolling a week up from days averages it and gets a
-- number that is not the rate. The counts are stored and every ratio is
-- derived as sum(numerator)/sum(denominator) at the grain being reported,
-- the same discipline as marketing_campaign_summary_v and
-- top_sellers_type_variance.
--
-- Sessions are online-store only by nature -- POS has no sessions -- which
-- matches the Week over Week report's online scope without extra filtering.

create table if not exists public.shopify_sessions_daily (
  id                                 uuid primary key default gen_random_uuid(),
  company_entity_id                  uuid not null,
  shop_domain                        text not null,
  day_date                           date not null,
  sessions                           bigint,
  sessions_with_cart_additions       bigint,
  sessions_that_reached_checkout     bigint,
  sessions_that_completed_checkout   bigint,
  source                             text not null default 'shopifyql',
  sync_batch_id                      text,
  synced_at                          timestamptz not null default now(),
  unique (company_entity_id, shop_domain, day_date)
);

create index if not exists shopify_sessions_daily_co_day_idx
  on public.shopify_sessions_daily (company_entity_id, day_date desc);

create table if not exists public.shopify_customer_metrics_daily (
  id                   uuid primary key default gen_random_uuid(),
  company_entity_id    uuid not null,
  shop_domain          text not null,
  day_date             date not null,
  customers            bigint,
  new_customers        bigint,
  returning_customers  bigint,
  source               text not null default 'shopifyql',
  sync_batch_id        text,
  synced_at            timestamptz not null default now(),
  unique (company_entity_id, shop_domain, day_date)
);

create index if not exists shopify_customer_metrics_daily_co_day_idx
  on public.shopify_customer_metrics_daily (company_entity_id, day_date desc);

alter table public.shopify_sessions_daily         enable row level security;
alter table public.shopify_customer_metrics_daily enable row level security;

-- Read for the company; writes are service-role only (the nightly sync),
-- same as sales_by_day and inventory_on_hand.
drop policy if exists shopify_sessions_daily_active_select on public.shopify_sessions_daily;
create policy shopify_sessions_daily_active_select
  on public.shopify_sessions_daily for select
  using (company_entity_id = active_company_id());

drop policy if exists shopify_customer_metrics_daily_active_select on public.shopify_customer_metrics_daily;
create policy shopify_customer_metrics_daily_active_select
  on public.shopify_customer_metrics_daily for select
  using (company_entity_id = active_company_id());

-- Ratios derived here, never stored. Roll a week up by summing the counts
-- and dividing once.
create or replace view public.shopify_funnel_daily_v as
select
  s.company_entity_id,
  s.day_date,
  sum(s.sessions)                          as sessions,
  sum(s.sessions_with_cart_additions)      as added_to_cart,
  sum(s.sessions_that_reached_checkout)    as reached_checkout,
  sum(s.sessions_that_completed_checkout)  as completed_checkout,
  round(sum(s.sessions_with_cart_additions)::numeric
        / nullif(sum(s.sessions), 0), 6)   as cart_rate,
  round(sum(s.sessions_that_reached_checkout)::numeric
        / nullif(sum(s.sessions), 0), 6)   as checkout_rate,
  round(sum(s.sessions_that_completed_checkout)::numeric
        / nullif(sum(s.sessions), 0), 6)   as conversion_rate,
  sum(c.customers)                         as customers,
  sum(c.new_customers)                     as new_customers,
  sum(c.returning_customers)               as returning_customers,
  round(sum(c.returning_customers)::numeric
        / nullif(sum(c.customers), 0), 6)  as returning_customer_rate
from public.shopify_sessions_daily s
left join public.shopify_customer_metrics_daily c
  on c.company_entity_id = s.company_entity_id
 and c.shop_domain = s.shop_domain
 and c.day_date = s.day_date
group by s.company_entity_id, s.day_date;

alter view public.shopify_funnel_daily_v set (security_invoker = true);

comment on view public.shopify_funnel_daily_v is
  'Storefront funnel by day from Shopify: sessions, added to cart, reached checkout, completed checkout, plus customer mix. Every rate is derived from summed counts rather than stored, so rolling a week up sums the components and divides once instead of averaging daily percentages. Sessions are online-store only -- POS has no sessions.';

comment on table public.shopify_sessions_daily is
  'One row per shop per day from ShopifyQL''s sessions dataset. Counts only; rates are derived in shopify_funnel_daily_v. This is what the Week over Week conversion funnel reads -- it does NOT need GA4 event data, which was an earlier wrong assumption.';

comment on table public.shopify_customer_metrics_daily is
  'One row per shop per day from ShopifyQL''s sales dataset: customers, new and returning. Replaces reconstructing the returning-customer rate from shopify_orders, which is a patchwork of partial backfills (Aug-Oct 2025 and Jan/Mar 2026 missing) and therefore undercounts returning customers.';

-- New job type for the nightly runner.
alter table public.sync_jobs drop constraint if exists sync_jobs_job_type_check;
alter table public.sync_jobs add constraint sync_jobs_job_type_check
  check (job_type = any (array[
    'test_connection'::text, 'history_import'::text, 'incremental_sales'::text,
    'inventory_snapshot'::text, 'catalog_sync'::text, 'payouts_sync'::text,
    'draft_orders_sync'::text, 'google_ads_kpis'::text, 'meta_ads_kpis'::text,
    'tiktok_ads_kpis'::text, 'ga4_kpis'::text, 'orders_backfill'::text,
    'sessions_sync'::text
  ]));

-- ===== 20260827180000_paid_media_reality_check.sql =====
-- Paid-media reality check: the honest denominators next to the claimed ones.
--
-- wow_paid_media reports `roas = conversion_value / spend` per campaign and
-- per group. conversion_value is what the PLATFORM claims it drove, not
-- revenue -- each platform counts every sale it touched, inside its own
-- attribution window, and none of them subtract each other. Measured on prod
-- for the 30 days ending 2026-08-26:
--
--   meta_ads   claimed  $1,165,333   on   $423,738 spend
--   google_ads claimed  $  213,658   on   $ 37,989 spend
--   -------------------------------------------------
--   claimed total       $1,378,991
--   actual online net   $1,481,772   -> the platforms claim 93.1% of it
--
-- That number is not actionable and no amount of extra API access fixes it;
-- it is what the API returns. This function does not try to re-attribute
-- anything (that is a modelling problem, and guessing at it would produce a
-- confidently wrong number, which is worse than a blank -- same stance as
-- launch_actuals_v's sku_source = null). It reports the metrics that cannot
-- double-count, alongside the claim so the gap is visible rather than hidden:
--
--   ncac        paid spend / NEW customers  -- the metric that actually
--               governs a DTC buy decision
--   mer_online  online net sales / paid spend (aMER)
--   mer_blended all-location net sales / paid spend
--   claim_ratio platform-claimed revenue / online net sales. A diagnostic,
--               not a KPI: at 0.93 the platforms are claiming nearly every
--               online dollar, so per-platform ROAS cannot be summed or
--               trusted as incremental.
--
-- New customers come from shopify_customer_metrics_daily (ShopifyQL), NOT
-- from shopify_orders. shopify_orders is a patchwork of partial backfills --
-- Aug-Oct 2025 and Jan/Mar 2026 are missing -- so deriving "first order ever"
-- from it would count a returning customer as new and understate nCAC.
--
-- ga4 is excluded from spend and claimed revenue: it is analytics, not an ad
-- platform. Its conversion_value is site-wide revenue and its `conversions`
-- are key events (628,511 in 30 days), so summing it alongside the ad
-- platforms produces a meaningless total. Anything grouping
-- marketing_kpis_daily by platform must exclude it -- see the catalog note
-- at the bottom of this migration, which is what stops Ask SILO doing it.
--
-- platforms_not_synced is derived from ad_platform_connections (via the
-- ad_platforms_expected() helper below), never a hardcoded platform list:
-- a platform nobody connected is not a failed sync, and a permanent false
-- alarm is worse than no alarm at all.
--
-- Every scan is date-bounded so the planner uses sales_by_day_company_day_idx
-- rather than seq-scanning the largest table in the database -- the lesson
-- from 20260827170000, where an unbounded lookup blew the statement timeout
-- and three cards rendered empty as if there were no data.
--
-- Ratios are null, never 0, when the denominator is empty: "nothing spent"
-- and "spent and got nothing" must not render alike.

-- Which ad platforms this company has actually configured. SECURITY DEFINER
-- for the same reason is_employee_manager() is: ad_platform_connections is
-- is_admin_user()-gated because its rows carry live OAuth tokens, and
-- wow_paid_media_reality is not definer (it must read sales under the
-- caller's own RLS). Without this a non-admin would read zero connection
-- rows and the not-synced alarm would be permanently empty for them --
-- silent exactly where it is supposed to speak up. A list of platform names
-- is not sensitive; the tokens on those rows are, and stay unreadable.
create or replace function public.ad_platforms_expected()
returns setof text
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select c.platform
  from public.ad_platform_connections c
  where c.company_entity_id = public.active_company_id()
    and c.is_active
    and c.sync_enabled
    and c.platform <> 'ga4'   -- analytics, not an ad platform: no spend to miss
$fn$;

grant execute on function public.ad_platforms_expected() to authenticated;

comment on function public.ad_platforms_expected() is
  'Ad platform names the active company has configured and enabled for sync, excluding ga4. SECURITY DEFINER so a non-admin can learn WHICH platforms are expected without reading ad_platform_connections itself, whose rows carry OAuth tokens and are is_admin_user()-gated.';

create or replace function public.wow_paid_media_reality(p_report_date date)
returns jsonb
language sql
stable
as $$
with w as (
  select p_report_date as e, p_report_date - 6 as s
),
paid as (
  -- Ad platforms only. ga4 is deliberately absent; see the header.
  select coalesce(sum(k.spend), 0)            as spend,
         coalesce(sum(k.conversion_value), 0) as claimed_rev,
         coalesce(sum(k.conversions), 0)      as claimed_conv
  from public.marketing_kpis_daily k cross join w
  where k.company_entity_id = public.active_company_id()
    and k.platform in ('meta_ads', 'google_ads', 'tiktok_ads')
    and k.day_date between w.s and w.e
),
online AS (
  -- Same source and predicate wow_kpi_compare uses, so the headline number
  -- and this one can never disagree.
  select coalesce(sum(s.total_net_sales), 0) as online_net
  from public.sales_by_day s cross join w
  where s.company_entity_id = public.active_company_id()
    and s.day_date between w.s and w.e
    and lower(btrim(s.location_tag)) = 'online'
),
all_sales as (
  select coalesce(sum(s.total_net_sales), 0) as total_net
  from public.sales_by_day s cross join w
  where s.company_entity_id = public.active_company_id()
    and s.day_date between w.s and w.e
),
cust as (
  -- Scoped to the domains actually taking online orders; the table spans 20
  -- shop_domains including POS, and paid spend does not buy a POS sale.
  select coalesce(sum(c.new_customers), 0)       as new_customers,
         coalesce(sum(c.returning_customers), 0) as returning_customers
  from public.shopify_customer_metrics_daily c cross join w
  where c.company_entity_id = public.active_company_id()
    and c.day_date between w.s and w.e
    and c.shop_domain in (select shop_domain from public.wow_online_shop_domains())
),
not_synced as (
  -- Platforms this company CONFIGURED that wrote nothing in the window.
  -- Derived from the connection list, never a hardcoded array: a platform
  -- nobody connected is not a failed sync, and naming one every single week
  -- trains people to scroll past the row that will one day actually matter.
  -- TikTok has no connection row as of Aug 2026, so it is correctly silent
  -- here; the first cut hardcoded it and would have cried wolf forever.
  select coalesce(jsonb_agg(p order by p), '[]'::jsonb) as platforms
  from public.ad_platforms_expected() as p
  where not exists (
    select 1 from public.marketing_kpis_daily k cross join w
    where k.platform = p
      and k.company_entity_id = public.active_company_id()
      and k.day_date between w.s and w.e
  )
)
select jsonb_build_object(
  'window_start',                 (select s from w),
  'window_end',                   (select e from w),
  'paid_spend',                   round(paid.spend, 2),
  'new_customers',                cust.new_customers,
  'returning_customers',          cust.returning_customers,
  'ncac',                         case when cust.new_customers > 0
                                       then round(paid.spend / cust.new_customers, 2) end,
  'online_net_sales',             round(online.online_net, 2),
  'total_net_sales',              round(all_sales.total_net, 2),
  'mer_online',                   case when paid.spend > 0
                                       then round(online.online_net / paid.spend, 2) end,
  'mer_blended',                  case when paid.spend > 0
                                       then round(all_sales.total_net / paid.spend, 2) end,
  'platform_claimed_revenue',     round(paid.claimed_rev, 2),
  'platform_claimed_conversions', round(paid.claimed_conv, 0),
  'claim_ratio',                  case when online.online_net > 0
                                       then round(paid.claimed_rev / online.online_net, 3) end,
  'platforms_not_synced',         not_synced.platforms
)
from paid, online, all_sales, cust, not_synced;
$$;

grant execute on function public.wow_paid_media_reality(date) to authenticated;

comment on function public.wow_paid_media_reality(date) is
  'Honest paid-media denominators for the 7 days ending p_report_date: nCAC (spend / new customers), online and blended MER, and claim_ratio -- platform-claimed revenue over actual online net sales, which ran 0.93 in Aug 2026. Does not re-attribute anything; it reports what cannot double-count next to what the platforms claim. New customers come from shopify_customer_metrics_daily, never from shopify_orders (partial backfills). ga4 excluded: analytics, not an ad platform.';

-- Stop Ask SILO reading conversion_value as revenue. The catalog is where
-- schema meaning lives now -- never hand-typed into the edge function.
update public.silo_chat_schema_catalog
set description = description || ' '
  || 'CLAIMED, NOT ACTUAL: conversion_value and conversions are what each platform '
  || 'claims it drove within its own attribution window. They overlap across platforms '
  || 'and must never be summed into "revenue" -- measured Aug 2026, the platforms '
  || 'together claimed 93% of all online net sales. For real efficiency use '
  || 'wow_paid_media_reality(date) (nCAC, MER, claim_ratio) or divide spend by outcomes '
  || 'from sales_by_day / shopify_customer_metrics_daily. Also: ga4 rows are NOT an ad '
  || 'platform -- conversion_value is site-wide revenue and conversions are key events -- '
  || 'so exclude platform = ''ga4'' from any spend or revenue rollup. tiktok_ads has never '
  || 'synced a row, so TikTok spend is absent entirely rather than zero.',
    updated_at = now()
where relname = 'marketing_kpis_daily'
  and coalesce(description, '') not like '%CLAIMED, NOT ACTUAL%';


-- ═══════════════════════════════════════════════════════════════════
-- 20260827210000_quickbooks_reports.sql
-- ═══════════════════════════════════════════════════════════════════

-- QuickBooks report runs: the read side of the accounting integration.
--
-- Purpose beyond "look at a report". Balance sheet supporting schedules
-- (prepaids first, then leases) only become a RECONCILIATION if each schedule
-- item ties to the actual QuickBooks transactions sitting in that account.
-- That requires transaction-level detail out of QBO, which is what this
-- fetches. A schedule built without it is a spreadsheet in a nicer wrapper.
--
-- Every run is stored rather than just proxied through, for three reasons:
--   1. QBO reports are slow and rate-limited; re-rendering a period should not
--      re-fetch it.
--   2. A stored run is a point-in-time snapshot, which is what a reconciliation
--      needs -- "this is what the ledger said when we tied it out".
--   3. The raw payload stays inspectable when a number looks wrong, instead of
--      being lost inside a rendered table.
--
-- raw_response holds QBO's untouched nested Rows/Columns structure. Flattening
-- happens at render time: the shape differs per report and QBO changes it, so
-- parsing on the way in would bake today's assumptions into stored history.

create table if not exists public.quickbooks_report_runs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid references public.quickbooks_connections(id) on delete set null,

  -- QBO report name exactly as the API takes it: BalanceSheet, ProfitAndLoss,
  -- GeneralLedger, TransactionList, TrialBalance, ProfitAndLossDetail.
  report_name text not null,

  -- Everything that defined the request (dates, account filter, accounting
  -- method). Kept whole so a run can be reproduced or compared later.
  params jsonb not null default '{}'::jsonb,

  start_date date,
  end_date date,

  raw_response jsonb,
  row_count integer,

  status text not null default 'ok' check (status in ('ok', 'error')),
  error_message text,

  fetched_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

create index if not exists idx_quickbooks_report_runs_lookup
  on public.quickbooks_report_runs (company_entity_id, report_name, fetched_at desc);

alter table public.quickbooks_report_runs enable row level security;

-- Report payloads are financial statements: same company scope as everything
-- else, but no credentials, so any active member may read them. Writes come
-- from the edge function's service-role client only -- deliberately no client
-- insert policy, matching sample_notification_log and product_concept_revisions.
drop policy if exists quickbooks_report_runs_active_select on public.quickbooks_report_runs;
create policy quickbooks_report_runs_active_select
  on public.quickbooks_report_runs for select
  to authenticated
  using (company_entity_id = public.active_company_id());

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  is_hidden = false,
  keywords = array['balance sheet','profit and loss','general ledger','trial balance',
                   'quickbooks report','prepaid','transaction detail','reconciliation'],
  description = $d$Stored QuickBooks Online report runs -- balance sheet, P&L, general ledger, transaction list -- fetched by the quickbooks-report edge function. raw_response holds QBO's untouched nested Rows/Columns payload; flattening happens at render time because the shape differs per report. Each row is a point-in-time snapshot of what the ledger said, which is what a reconciliation needs. Use the most recent run per report_name unless a question is explicitly about how a figure changed between runs.$d$
where relname = 'quickbooks_report_runs';

-- Journal entries SILO has pushed to QuickBooks.
--
-- Created now, before anything posts, because the schedules being built on top
-- of reporting need it: a prepaid amortization schedule has to know which
-- months have already been recognised, or it will re-post them. Same for the
-- monthly Shopify entry.
--
-- `payload` stores exactly what was sent, and `readback` what QuickBooks
-- returned when the entry was fetched again afterwards. A 200 response only
-- proves Intuit accepted something -- reading the entry back and diffing it
-- against what was sent is what proves the right accounts and locations were
-- hit. readback_matches records the verdict of that comparison.
create table if not exists public.quickbooks_journal_postings (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid references public.quickbooks_connections(id) on delete set null,

  -- What produced this entry. Kept open rather than constrained: the same
  -- posting path serves the derived Shopify entry, prepaid and lease
  -- amortisation, credit-card coding, and hand-written adjustments.
  source text not null,
  -- Identifies the specific thing within that source -- a period like
  -- '2026-07', a prepaid schedule item id, a card statement id.
  source_ref text not null,

  period_start date,
  period_end date,
  memo text,

  payload jsonb not null,

  qbo_journal_entry_id text,
  qbo_doc_number text,

  status text not null default 'draft'
    check (status in ('draft', 'posted', 'failed', 'voided')),

  readback jsonb,
  readback_matches boolean,

  error_message text,
  intuit_tid text,

  created_at timestamptz not null default now(),
  posted_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  posted_by uuid references auth.users(id) on delete set null
);

-- The double-post gate. One POSTED entry per source+ref, enforced by the
-- database rather than by a disabled button: a UI guard does not survive two
-- tabs, a double click, or a retry after a timeout that actually succeeded.
-- Partial, so failed and voided attempts can be retried freely.
create unique index if not exists uq_quickbooks_postings_source_ref_posted
  on public.quickbooks_journal_postings (company_entity_id, source, source_ref)
  where status = 'posted';

create index if not exists idx_quickbooks_postings_company_status
  on public.quickbooks_journal_postings (company_entity_id, status, created_at desc);

alter table public.quickbooks_journal_postings enable row level security;

drop policy if exists quickbooks_postings_active_select on public.quickbooks_journal_postings;
create policy quickbooks_postings_active_select
  on public.quickbooks_journal_postings for select
  to authenticated
  using (company_entity_id = public.active_company_id());

-- No client write policy. Entries are written only by the posting edge
-- function's service-role client, so the log cannot be edited to hide or
-- fabricate a posting.

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  is_hidden = false,
  keywords = array['journal entry','posted to quickbooks','posting log','je',
                   'amortization posted','double post','audit trail'],
  description = $d$Every journal entry SILO has pushed to QuickBooks Online, with the exact payload sent, the QBO document number returned, and the read-back of the entry as QuickBooks stored it. A unique index allows only one row with status = 'posted' per (source, source_ref), which is the database-level guard against double-posting a period. source names what produced the entry (the derived Shopify monthly entry, prepaid or lease amortisation, credit-card coding, or a manual adjustment) and source_ref identifies which one. Written only by the posting edge function; no client can edit it.$d$
where relname = 'quickbooks_journal_postings';


-- ═══════════════════════════════════════════════════════════════════
-- 20260827220000_schedule_items.sql
-- ═══════════════════════════════════════════════════════════════════

-- Balance sheet supporting schedules: the amortisation family.
--
-- WHY THIS EXISTS. Baseballism's Prepaid account (QBO 290) went from $94,270.68
-- to $518,474.52 between January and July 2026 across eight transactions, and
-- NOT ONE of them was ever amortised -- every entry adds, nothing is recognised.
-- Licensing guarantees to MLB, Universal and IMG are sitting on the balance
-- sheet in full while the periods they cover elapse. Expense is understated and
-- the asset overstated by whatever the correct recognition would have been.
--
-- WHAT GENERALISES, AND WHAT DOES NOT. Prepaids, deferred revenue, deferred
-- costs and prepaid insurance are one mechanic: an amount, a service period,
-- recognised over time against a GL account, with a declining balance that must
-- tie to that account. Identical fields, identical arithmetic, opposite signs
-- for asset versus liability -- hence one table with a schedule_type.
--
-- LEASES ARE DELIBERATELY NOT MODELLED HERE. What the finance team asked for on
-- leases is a REGISTER, not an amortisation: location, address, term, base rent,
-- triple nets, escalation anniversary, when it comes due, whether there is a
-- renewal obligation. Different fields serving a different question ("what are
-- we committed to") from this one ("what have we not yet recognised"). Forcing
-- them together would give both a worse home.
--
-- THE ITEM AND THE STAMP ARE DIFFERENT THINGS. An item is the agreement. A stamp
-- links one QuickBooks transaction to it. That relationship is one-to-many on
-- purpose: the March, June and July payments to MLB may be installments against
-- a single guarantee, in which case they stamp to one item with one service
-- period -- or three separate deals, in which case three items. The model does
-- not force that decision at schema time.
--
-- Nothing here posts to QuickBooks. Generated periods are a proposal a human
-- reads; quickbooks_journal_postings exists for when that changes.

create table if not exists public.schedule_items (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  -- The amortisation family. Leases are absent by design (see above).
  schedule_type text not null default 'prepaid'
    check (schedule_type in ('prepaid', 'deferred_revenue', 'deferred_cost', 'other')),

  -- Human label. The QuickBooks memo cannot serve as identity: real ones read
  -- "007000720123322 OUTGOING MONEY TRANSFER BOB DOMESTIC ACCT#******2588
  -- UNIVERSAL STUDIOS LICENSING LLC..." -- a bank wire string, not a description.
  label text not null,
  description text,
  vendor_name text,

  -- The balance sheet account this item lives in, so the schedule can be tied
  -- back to it. Bound by QBO account id, never by name.
  qbo_account_id text not null,
  qbo_account_name text,

  -- The account the recognition hits. Optional until someone decides it; a
  -- schedule is useful for the tie-out before the expense side is settled.
  qbo_expense_account_id text,
  qbo_expense_account_name text,

  -- The service period. THIS IS THE FIELD QUICKBOOKS DOES NOT HAVE -- nothing in
  -- the ledger records what span a payment covers, which is exactly why a human
  -- has to stamp it.
  service_start date not null,
  service_end date not null,
  constraint schedule_items_period_ordered check (service_end >= service_start),

  -- straight_line is monthly on a calendar basis. Others exist so the column
  -- does not have to be widened later, but only straight_line is implemented.
  method text not null default 'straight_line'
    check (method in ('straight_line', 'manual')),

  status text not null default 'active'
    check (status in ('active', 'fully_recognized', 'closed')),

  notes text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);

create index if not exists idx_schedule_items_company_account
  on public.schedule_items (company_entity_id, qbo_account_id, status);

-- The stamps: which QuickBooks transactions make up this item.
create table if not exists public.schedule_item_transactions (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  schedule_item_id uuid not null references public.schedule_items(id) on delete cascade,

  -- QBO's transaction id from the General Ledger report. The identity anchor:
  -- it survives a memo being rewritten, which a description would not.
  qbo_txn_id text not null,
  qbo_txn_type text,
  txn_date date not null,
  amount numeric(14,2) not null,

  -- Kept for display so the schedule can show what was stamped without
  -- re-fetching the report.
  memo text,

  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

-- One transaction belongs to at most one schedule item. Stamping the same
-- payment twice would double-count the balance and silently break the tie-out
-- against the QuickBooks account -- the exact failure a reconciliation exists
-- to catch.
create unique index if not exists uq_schedule_item_txn_once
  on public.schedule_item_transactions (company_entity_id, qbo_txn_id);

create index if not exists idx_schedule_item_txns_item
  on public.schedule_item_transactions (schedule_item_id);

alter table public.schedule_items enable row level security;
alter table public.schedule_item_transactions enable row level security;

-- Same gate as the rest of the accounting surface: company-scoped, and any
-- active member may read and maintain it. Nothing here reaches QuickBooks, so
-- an admin gate would only stop finance from doing their own work.
drop policy if exists schedule_items_active_all on public.schedule_items;
create policy schedule_items_active_all
  on public.schedule_items for all
  to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());

drop policy if exists schedule_item_txns_active_all on public.schedule_item_transactions;
create policy schedule_item_txns_active_all
  on public.schedule_item_transactions for all
  to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());

drop trigger if exists stamp_created_by on public.schedule_items;
create trigger stamp_created_by
  before insert on public.schedule_items
  for each row execute function public.stamp_created_by();

drop trigger if exists stamp_created_by on public.schedule_item_transactions;
create trigger stamp_created_by
  before insert on public.schedule_item_transactions
  for each row execute function public.stamp_created_by();

-- Amortisation is COMPUTED, never stored. Storing generated periods means an
-- edited service period leaves stale rows behind, and the schedule silently
-- stops agreeing with its own item. A view cannot drift from its inputs.
create or replace view public.schedule_item_amortization_v
with (security_invoker = true) as
with totals as (
  select i.id as schedule_item_id,
         i.company_entity_id,
         i.schedule_type,
         i.label,
         i.qbo_account_id,
         i.qbo_account_name,
         i.qbo_expense_account_id,
         i.service_start,
         i.service_end,
         i.status,
         coalesce(sum(t.amount), 0)::numeric(14,2) as total_amount,
         -- Whole calendar months inclusive of both ends: a 15 Mar - 14 Feb term
         -- is twelve periods, not eleven.
         (date_part('year',  age(date_trunc('month', i.service_end),
                                 date_trunc('month', i.service_start))) * 12
        + date_part('month', age(date_trunc('month', i.service_end),
                                 date_trunc('month', i.service_start))))::int + 1 as months
  from public.schedule_items i
  left join public.schedule_item_transactions t on t.schedule_item_id = i.id
  group by i.id
),
periods as (
  select t.*,
         gs.period_start::date as period_start,
         (gs.period_start + interval '1 month - 1 day')::date as period_end,
         row_number() over (partition by t.schedule_item_id order by gs.period_start) as period_no
  from totals t
  cross join lateral generate_series(
    date_trunc('month', t.service_start),
    date_trunc('month', t.service_end),
    interval '1 month'
  ) gs(period_start)
)
select p.schedule_item_id,
       p.company_entity_id,
       p.schedule_type,
       p.label,
       p.qbo_account_id,
       p.qbo_account_name,
       p.qbo_expense_account_id,
       p.status,
       p.period_start,
       p.period_end,
       p.period_no,
       p.months,
       p.total_amount,
       -- The final period absorbs the rounding remainder so the periods sum to
       -- the stamped total exactly. Without this a 12-way split of an odd cent
       -- leaves the schedule permanently a penny off the ledger, which is
       -- indistinguishable from a real break.
       case
         when p.months <= 0 then 0::numeric(14,2)
         when p.period_no < p.months then round(p.total_amount / p.months, 2)
         else p.total_amount - (round(p.total_amount / p.months, 2) * (p.months - 1))
       end as period_amount
from periods p;

comment on view public.schedule_item_amortization_v is
  'One row per schedule item per calendar month of its service period, with the amount to recognise. Computed from schedule_items and their stamped transactions -- never stored, so an edited term cannot leave stale periods behind. The final period absorbs rounding so periods sum to the stamped total exactly.';

-- Per-item position as at a date. `recognized_to_date` counts periods whose
-- month has ENDED, which is the month-close convention: July is recognised when
-- July is closed, not on 1 July.
create or replace view public.schedule_item_balances_v
with (security_invoker = true) as
select a.schedule_item_id,
       a.company_entity_id,
       a.schedule_type,
       a.label,
       a.qbo_account_id,
       a.qbo_account_name,
       a.status,
       min(a.period_start) as service_start,
       max(a.period_end)   as service_end,
       max(a.months)       as months,
       max(a.total_amount) as total_amount,
       coalesce(sum(a.period_amount) filter (where a.period_end <= current_date), 0)::numeric(14,2)
         as recognized_to_date,
       (max(a.total_amount)
         - coalesce(sum(a.period_amount) filter (where a.period_end <= current_date), 0))::numeric(14,2)
         as remaining_balance,
       count(*) filter (where a.period_end <= current_date) as periods_elapsed
from public.schedule_item_amortization_v a
group by a.schedule_item_id, a.company_entity_id, a.schedule_type, a.label,
         a.qbo_account_id, a.qbo_account_name, a.status;

comment on view public.schedule_item_balances_v is
  'Per schedule item: total stamped, recognised to date, and remaining balance. Recognition counts periods whose month has ENDED, matching month-close convention. Summing remaining_balance across items for one qbo_account_id is the figure that must tie to that account on the QuickBooks balance sheet.';

grant select on public.schedule_item_amortization_v to authenticated;
grant select on public.schedule_item_balances_v to authenticated;


-- ═══════════════════════════════════════════════════════════════════
-- 20260827230000_schedule_exclusions_and_files.sql
-- ═══════════════════════════════════════════════════════════════════

-- Not every transaction in a balance sheet account BELONGS there. The
-- $196,440.06 "BILL.COM* MLB ADVANCED" journal entry sitting in Prepaid is a
-- case in point -- it was parked, not prepaid.
--
-- Without somewhere to say so, the tie-out forces a false choice: stamp a
-- misclassified transaction with an invented service period just to make the
-- number go green, or leave the reconciliation permanently red. Both hide the
-- actual finding, which is that something needs reclassifying in QuickBooks.
--
-- So a transaction in one of these accounts is in exactly one of three states:
--   stamped      -- belongs to a schedule item, amortising
--   excluded     -- reviewed and does not belong here; a reconciling item
--   unreviewed   -- nobody has looked at it yet
--
-- and the reconciliation reads the way a real one does:
--   opening + stamped + excluded + unreviewed = ledger balance

create table if not exists public.schedule_excluded_transactions (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  qbo_txn_id text not null,
  qbo_account_id text not null,
  txn_date date,
  amount numeric(14,2),
  memo text,

  -- needs_reclass is the interesting one: it means the ledger is wrong, not the
  -- schedule, and someone has to move it in QuickBooks.
  reason text not null default 'needs_reclass'
    check (reason in ('needs_reclass', 'not_amortizable', 'immaterial', 'duplicate', 'other')),
  note text,

  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

create unique index if not exists uq_schedule_excluded_txn_once
  on public.schedule_excluded_transactions (company_entity_id, qbo_txn_id);

create index if not exists idx_schedule_excluded_account
  on public.schedule_excluded_transactions (company_entity_id, qbo_account_id);

alter table public.schedule_excluded_transactions enable row level security;

drop policy if exists schedule_excluded_active_all on public.schedule_excluded_transactions;
create policy schedule_excluded_active_all
  on public.schedule_excluded_transactions for all
  to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());

drop trigger if exists stamp_created_by on public.schedule_excluded_transactions;
create trigger stamp_created_by
  before insert on public.schedule_excluded_transactions
  for each row execute function public.stamp_created_by();

-- Supporting documents for a schedule item -- the licensing agreement, the
-- invoice, the contract stating the term. A schedule that says "12 months" with
-- nothing behind it is an assertion; with the agreement attached it is support,
-- which is the difference an auditor cares about.
create table if not exists public.schedule_item_files (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  schedule_item_id uuid not null references public.schedule_items(id) on delete cascade,

  file_name text not null,
  file_path text not null,
  file_url text,
  file_size bigint,
  mime_type text,
  sort_order integer,

  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

create index if not exists idx_schedule_item_files_item
  on public.schedule_item_files (schedule_item_id);

alter table public.schedule_item_files enable row level security;

drop policy if exists schedule_item_files_active_all on public.schedule_item_files;
create policy schedule_item_files_active_all
  on public.schedule_item_files for all
  to authenticated
  using (company_entity_id = public.active_company_id())
  with check (company_entity_id = public.active_company_id());

drop trigger if exists stamp_created_by on public.schedule_item_files;
create trigger stamp_created_by
  before insert on public.schedule_item_files
  for each row execute function public.stamp_created_by();

-- Private bucket: signed licensing agreements and invoices, not marketing
-- images. Same treatment as payment-request-files.
insert into storage.buckets (id, name, public)
values ('schedule-item-files', 'schedule-item-files', false)
on conflict (id) do nothing;

drop policy if exists "schedule files readable by company" on storage.objects;
create policy "schedule files readable by company"
  on storage.objects for select to authenticated
  using (bucket_id = 'schedule-item-files');

drop policy if exists "schedule files writable by company" on storage.objects;
create policy "schedule files writable by company"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'schedule-item-files');

drop policy if exists "schedule files deletable by company" on storage.objects;
create policy "schedule files deletable by company"
  on storage.objects for delete to authenticated
  using (bucket_id = 'schedule-item-files');

select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog set
  is_hidden = false,
  keywords = array['excluded transaction','needs reclass','reconciling item','misclassified','prepaid exclusion'],
  description = $d$Transactions sitting in a balance sheet account that do NOT belong on its schedule -- reviewed and set aside rather than stamped. reason = needs_reclass means the ledger is wrong and someone must move it in QuickBooks. Exists so the tie-out does not force a false choice between inventing a service period for a misclassified payment and leaving the reconciliation permanently broken. A transaction is stamped, excluded, or unreviewed; opening + stamped + excluded + unreviewed = ledger balance.$d$
where relname = 'schedule_excluded_transactions';


-- ═══════════════════════════════════════════════════════════════════
-- 20260827240000_schedule_payment_request_link.sql
-- ═══════════════════════════════════════════════════════════════════

-- Links a schedule item to the payment request it was paid through, so the
-- invoice proving the term is one click away rather than a filename someone
-- remembers.
--
-- Nullable on purpose: four of the seven 2026 prepaid payments went through
-- Bill.com or direct wire and have no request in SILO at all. An item without a
-- request is normal, not incomplete.
--
-- Matching on AMOUNT ALONE is wrong and demonstrably so. In the live data a
-- $20,000 Universal Studios licensing payment matches, on amount, a $20,000
-- employee reimbursement to a colleague for postage. Same number, unrelated
-- transactions. So the page treats amount as the necessary condition and scores
-- vendor and date proximity to decide whether it is actually the same thing --
-- and proposes rather than applies, because linking the wrong invoice as support
-- for a schedule is worse than having no invoice at all.
alter table public.schedule_items
  add column if not exists payment_request_id uuid
    references public.payment_requests(id) on delete set null;

comment on column public.schedule_items.payment_request_id is
  'The Request Manager entry this item was paid through, when there is one. Carries the invoice number and attached PDF. Null is expected -- payments made via Bill.com or direct wire never pass through Request Manager.';

create index if not exists idx_schedule_items_payment_request
  on public.schedule_items (payment_request_id)
  where payment_request_id is not null;

-- 20260828120000_v3_dashboards.sql
-- ============================================================
-- v3 dashboard runtime: dashboards + dashboard_widgets.
--
-- The point of this pair of tables is what is NOT in them: HTML. A
-- dashboard is stored as configuration -- which saved report feeds a
-- widget, which visual renders it, which column is the dimension, which
-- is the measure, and where the widget sits on the grid. The renderer
-- (v3/js/dashboard-renderer.js) reads that config and draws it. Switching
-- a widget from a table to a bar chart is a one-field UPDATE, not a new
-- page, not an LLM call, not a deploy.
--
-- There is deliberately NO third table for saved reports. SILO already has
-- one: silo_chat_saved_reports, which since 20260818050000 stores a
-- question, an answer, and the exact SQL (queries_run) that produced it,
-- and which the Ask SILO "Refresh data" button already re-runs client-side
-- through chat_run_readonly_query. That RPC is SECURITY INVOKER, so every
-- re-run stays scoped by the caller's own RLS. A dashboard widget is
-- therefore just "saved report + which of its queries + how to draw it" --
-- inventing a parallel saved_reports table would fork the one artifact
-- Ask SILO already produces and split refresh behaviour across two code
-- paths.
--
-- query_index exists because queries_run is an ARRAY. A saved Ask SILO
-- answer routinely ran several queries to get where it got; a widget draws
-- exactly one dataset. The widget names which one rather than silently
-- taking the first and being wrong on multi-query reports.
--
-- report_id is `on delete set null`, not cascade and not restrict: deleting
-- a saved report should not silently delete someone else's dashboard tile,
-- and it should not block the delete either. The widget keeps its own
-- `title`, so an orphaned tile can still say what it used to show.

-- ── dashboards ────────────────────────────────────────────────────────
create table if not exists public.dashboards (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid references public.entities(id),
  created_by uuid references public.profiles(id),
  name text not null,
  description text,
  -- Same two-value split as silo_chat_saved_reports.visibility, and for
  -- the same reason: a personal daily-routine dashboard should not have
  -- to live in the company list to exist.
  visibility text not null default 'company'
    check (visibility in ('company', 'private')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists dashboards_company_created_idx
  on public.dashboards (company_entity_id, created_at desc);

alter table public.dashboards enable row level security;

drop policy if exists dashboards_select on public.dashboards;
create policy dashboards_select on public.dashboards
  for select using (
    company_entity_id = active_company_id()
    and (visibility = 'company' or created_by = auth.uid())
  );

drop policy if exists dashboards_insert on public.dashboards;
create policy dashboards_insert on public.dashboards
  for insert with check (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or created_by is null)
  );

drop policy if exists dashboards_update on public.dashboards;
create policy dashboards_update on public.dashboards
  for update using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  )
  with check (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  );

drop policy if exists dashboards_delete on public.dashboards;
create policy dashboards_delete on public.dashboards
  for delete using (
    company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  );

drop trigger if exists stamp_created_by on public.dashboards;
create trigger stamp_created_by before insert on public.dashboards
  for each row execute function public.stamp_created_by();

drop trigger if exists set_updated_at on public.dashboards;
create trigger set_updated_at before update on public.dashboards
  for each row execute function public.set_updated_at();

-- ── dashboard_widgets ─────────────────────────────────────────────────
create table if not exists public.dashboard_widgets (
  id uuid primary key default gen_random_uuid(),
  dashboard_id uuid not null references public.dashboards(id) on delete cascade,
  company_entity_id uuid references public.entities(id),
  created_by uuid references public.profiles(id),
  report_id uuid references public.silo_chat_saved_reports(id) on delete set null,
  -- Which entry of the source report's queries_run array feeds this widget.
  query_index integer not null default 0 check (query_index >= 0),
  title text,
  visual_type text not null default 'table'
    check (visual_type in ('table', 'kpi', 'bar', 'line', 'donut')),
  -- { x_field, y_field, sort, limit, value_format, ... } -- read by
  -- v3/js/chart-adapter.js. Deliberately schemaless: adding a visual
  -- option should never need a migration.
  visual_config jsonb not null default '{}'::jsonb,
  -- GridStack geometry: { x, y, w, h }. Kept separate from visual_config
  -- so a drag/resize save never has to round-trip the visual settings.
  layout jsonb not null default '{}'::jsonb,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists dashboard_widgets_dashboard_idx
  on public.dashboard_widgets (dashboard_id, sort_order);

alter table public.dashboard_widgets enable row level security;

-- Widget visibility and writability are entirely the parent dashboard's,
-- resolved through an EXISTS against dashboards -- the same shape
-- comp_adjustment_request_activity uses against its parent request. No
-- recursion risk: dashboards' own policies never reference this table.
drop policy if exists dashboard_widgets_select on public.dashboard_widgets;
create policy dashboard_widgets_select on public.dashboard_widgets
  for select using (
    exists (select 1 from public.dashboards d where d.id = dashboard_widgets.dashboard_id)
  );

drop policy if exists dashboard_widgets_insert on public.dashboard_widgets;
create policy dashboard_widgets_insert on public.dashboard_widgets
  for insert with check (
    company_entity_id = active_company_id()
    and exists (
      select 1 from public.dashboards d
       where d.id = dashboard_widgets.dashboard_id
         and (d.created_by = auth.uid() or is_exec_or_owner())
    )
  );

drop policy if exists dashboard_widgets_update on public.dashboard_widgets;
create policy dashboard_widgets_update on public.dashboard_widgets
  for update using (
    exists (
      select 1 from public.dashboards d
       where d.id = dashboard_widgets.dashboard_id
         and (d.created_by = auth.uid() or is_exec_or_owner())
    )
  )
  with check (
    exists (
      select 1 from public.dashboards d
       where d.id = dashboard_widgets.dashboard_id
         and (d.created_by = auth.uid() or is_exec_or_owner())
    )
  );

drop policy if exists dashboard_widgets_delete on public.dashboard_widgets;
create policy dashboard_widgets_delete on public.dashboard_widgets
  for delete using (
    exists (
      select 1 from public.dashboards d
       where d.id = dashboard_widgets.dashboard_id
         and (d.created_by = auth.uid() or is_exec_or_owner())
    )
  );

drop trigger if exists stamp_created_by on public.dashboard_widgets;
create trigger stamp_created_by before insert on public.dashboard_widgets
  for each row execute function public.stamp_created_by();

drop trigger if exists set_updated_at on public.dashboard_widgets;
create trigger set_updated_at before update on public.dashboard_widgets
  for each row execute function public.set_updated_at();

-- Attaches (and refreshes) the stamp_company_entity_id BEFORE INSERT
-- trigger on both new tables so the UI can omit company_entity_id.
select public.attach_stamp_company_entity_id_triggers();

revoke all on public.dashboards from anon;
revoke all on public.dashboard_widgets from anon;
grant select, insert, update, delete on public.dashboards to authenticated;
grant select, insert, update, delete on public.dashboard_widgets to authenticated;

-- ── views ─────────────────────────────────────────────────────────────
-- `drop view` + `create view`, not `create or replace view`: Postgres can
-- only APPEND columns to an existing view, so replacing one whose column
-- list changed shape fails with "cannot change name of view column". These
-- three v3 migrations each reshape the same views, and
-- apply_all_post_merge.sql runs all of them in sequence -- so a plain
-- replace breaks a fresh rebuild at the second migration, and breaks a
-- re-run of apply_all at the first. Nothing depends on these views, so the
-- drop is safe and no cascade is needed.
drop view if exists public.dashboards_v;
create view public.dashboards_v
with (security_invoker = true) as
select
  d.id,
  d.company_entity_id,
  d.created_by,
  p.name as created_by_name,
  d.name,
  d.description,
  d.visibility,
  d.created_at,
  d.updated_at,
  (select count(*) from public.dashboard_widgets w where w.dashboard_id = d.id) as widget_count
from public.dashboards d
left join public.profiles p on p.id = d.created_by;

revoke all on public.dashboards_v from anon;
grant select on public.dashboards_v to authenticated;

-- Joins the source report so the renderer fetches a dashboard's widgets
-- AND their SQL in one round trip. security_invoker, so a widget whose
-- source report is someone else's PRIVATE saved report comes back with a
-- null query_sql for everyone but its owner -- the tile then renders a
-- "source report not visible to you" state instead of silently blank.
drop view if exists public.dashboard_widgets_v;
create view public.dashboard_widgets_v
with (security_invoker = true) as
select
  w.id,
  w.dashboard_id,
  w.company_entity_id,
  w.created_by,
  w.report_id,
  w.query_index,
  w.title,
  w.visual_type,
  w.visual_config,
  w.layout,
  w.sort_order,
  w.created_at,
  w.updated_at,
  r.title      as report_title,
  r.question   as report_question,
  r.visibility as report_visibility,
  r.queries_run[w.query_index + 1] as query_sql,
  coalesce(array_length(r.queries_run, 1), 0) as report_query_count
from public.dashboard_widgets w
left join public.silo_chat_saved_reports r on r.id = w.report_id;

revoke all on public.dashboard_widgets_v from anon;
grant select on public.dashboard_widgets_v to authenticated;

comment on table public.dashboards is
  'v3 dashboard runtime: a named canvas of widgets. Stores configuration, never rendered HTML.';
comment on table public.dashboard_widgets is
  'One tile on a dashboard: which saved report (and which of its queries) feeds it, which visual draws it, and where it sits on the grid.';
comment on column public.dashboard_widgets.query_index is
  'Zero-based index into silo_chat_saved_reports.queries_run. A saved answer often ran several queries; a widget draws exactly one.';


-- ============================================================
-- 20260828130000_saved_report_source.sql
-- ============================================================
-- Make the saved-report layer generic, so Ask SILO is ONE authoring
-- surface rather than the only door into dashboards.
--
-- Context: v3 dashboards (20260828120000) point a widget at a row in
-- silo_chat_saved_reports. That table's NAME is chat-flavoured but its
-- SHAPE never was -- it is title + queries_run[] + visibility +
-- company_entity_id, which is exactly what a standard report needs too.
-- And chat_run_readonly_query, despite its name, is a generic read-only
-- SQL runner (SECURITY INVOKER, single SELECT/WITH, 500-row cap, 30s
-- timeout). So the reporting ENGINE is already shared; what was missing
-- was a way to say where a report came from.
--
-- This adds that and nothing else. Deliberately NOT here: renaming the
-- table (mechanical, bigger diff than the thing it fixes, and a `source`
-- column buys the architecture without it), a separate report-definition
-- table, report parameters, and any actual system report. The point is
-- that when those arrive, no dashboard_widgets row has to migrate.
--
--   source = 'ask_silo'  an answer pinned from chat (every existing row)
--   source = 'manual'    a report a person defined by hand, company-scoped
--   source = 'system'    a central SILO definition, reusable across tenants
--
-- ── The global/system boundary ────────────────────────────────────────
-- A system definition like "Daily Sales" should exist ONCE and be usable
-- by every company, with the underlying query still returning only the
-- caller's RLS-scoped rows -- the SQL is scoped by the reader's own
-- policies, so one definition scopes itself correctly per tenant. That
-- means company_entity_id IS NULL for those rows.
--
-- NULL company is therefore a privileged state, and the policies below
-- treat it as one. Three independent things have to hold for a global row
-- to exist, and no client can satisfy them:
--
--   1. A table CHECK: company_entity_id IS NULL is only legal alongside
--      source = 'system'. A null-company row can never be a user's report.
--   2. INSERT WITH CHECK requires company_entity_id IS NOT NULL and
--      source IN ('ask_silo','manual'). A client cannot create a global
--      row, and cannot create a system row at all.
--   3. UPDATE USING is company_entity_id = active_company_id(), which is
--      NULL (not true) for a global row -- so no client, exec/owner
--      included, can edit or convert one. UPDATE WITH CHECK repeats the
--      insert conditions so a company row cannot be PROMOTED to global or
--      to 'system' by nulling its company or rewriting its source.
--
-- On point 2, one thing worth being accurate about: the OLD policy already
-- rejected this case, and the explicit IS NOT NULL is not a bug fix.
-- A user whose active company is unset (a real state -- sessionStorage is
-- per-tab and profiles.active_company_id can be empty) gets NULL from
-- active_company_id(), stamp_company_entity_id() therefore stamps NULL,
-- and the old `company_entity_id = active_company_id()` then evaluates
-- NULL = NULL -> NULL, which RLS treats as failure. Verified by removing
-- the guard and re-running: the insert is still denied.
--
-- The explicit test earns its place anyway, for two reasons. It states the
-- rule instead of leaving it to emerge from three-valued logic, which is
-- the kind of thing a later "simplification" quietly breaks -- swap that
-- `=` for anything NULL-tolerant (coalesce, IS NOT DISTINCT FROM) and the
-- accidental protection is gone with no visible change to the policy's
-- apparent meaning. And it is testable: verify_v2_schema.sql asserts the
-- clause is present, which it cannot do for an emergent property.
--
-- System rows are consequently writable only by service role / migrations,
-- which is the intent: centrally controlled definitions.

alter table public.silo_chat_saved_reports
  add column if not exists source text not null default 'ask_silo',
  add column if not exists description text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.silo_chat_saved_reports'::regclass
       and conname = 'silo_chat_saved_reports_source_check'
  ) then
    alter table public.silo_chat_saved_reports
      add constraint silo_chat_saved_reports_source_check
      check (source in ('ask_silo', 'system', 'manual'));
  end if;

  -- Structural half of the guardrail: independent of RLS, and it holds
  -- even for a service-role write that gets the source wrong.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.silo_chat_saved_reports'::regclass
       and conname = 'silo_chat_saved_reports_global_is_system_check'
  ) then
    alter table public.silo_chat_saved_reports
      add constraint silo_chat_saved_reports_global_is_system_check
      check (company_entity_id is not null or source = 'system');
  end if;
end $$;

-- A system/manual definition has a description, not a chat question, and
-- no model-written answer. Ask SILO still writes both on every save, so
-- this changes nothing about existing behaviour -- it only stops the two
-- chat-specific columns from being mandatory for a report that was never
-- a conversation.
alter table public.silo_chat_saved_reports
  alter column question drop not null,
  alter column answer   drop not null;

comment on column public.silo_chat_saved_reports.source is
  'Which authoring surface produced this report: ask_silo (pinned from chat), manual (hand-defined, company-scoped), or system (central SILO definition, company_entity_id IS NULL, reusable across tenants and writable only by service role/migrations).';
comment on column public.silo_chat_saved_reports.description is
  'Plain-language description for reports that were not a chat question. Ask SILO rows carry `question` instead.';

-- ── Policies ──────────────────────────────────────────────────────────
-- SELECT: unchanged for company rows. The new branch is narrow on purpose
-- -- it requires BOTH a null company AND source = 'system', so a
-- null-company row that somehow carried source='ask_silo' would still be
-- visible to nobody rather than to everybody. (The table CHECK above makes
-- that row impossible; this is the second lock on the same door.)
drop policy if exists silo_chat_saved_reports_select on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_select on public.silo_chat_saved_reports
  for select using (
    (
      company_entity_id = active_company_id()
      and (visibility = 'company' or created_by = auth.uid())
    )
    or (
      company_entity_id is null and source = 'system'
    )
  );

-- INSERT: tightened, not widened. Previously "company_entity_id =
-- active_company_id()", which is satisfied by NULL = NULL being... not
-- true, actually -- but the row never reached the check as NULL because
-- the trigger had already stamped it. Now the requirement is explicit and
-- does not depend on a trigger, and 'system' is closed to clients.
drop policy if exists silo_chat_saved_reports_insert on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_insert on public.silo_chat_saved_reports
  for insert with check (
    company_entity_id is not null
    and company_entity_id = active_company_id()
    and source in ('ask_silo', 'manual')
    and (created_by = auth.uid() or created_by is null)
  );

-- UPDATE: USING already denied global rows (NULL = active_company_id() is
-- NULL, not true) -- restated explicitly here because this boundary is the
-- point of the migration and should be readable, not inferred. WITH CHECK
-- now also blocks promotion: a user cannot null their report's company or
-- rewrite its source to 'system' to make it globally visible.
drop policy if exists silo_chat_saved_reports_update on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_update on public.silo_chat_saved_reports
  for update using (
    company_entity_id is not null
    and company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  )
  with check (
    company_entity_id is not null
    and company_entity_id = active_company_id()
    and source in ('ask_silo', 'manual')
    and (created_by = auth.uid() or is_exec_or_owner())
  );

drop policy if exists silo_chat_saved_reports_delete on public.silo_chat_saved_reports;
create policy silo_chat_saved_reports_delete on public.silo_chat_saved_reports
  for delete using (
    company_entity_id is not null
    and company_entity_id = active_company_id()
    and (created_by = auth.uid() or is_exec_or_owner())
  );

-- ── Views ─────────────────────────────────────────────────────────────
-- `drop view` + `create view`, not `create or replace view`: Postgres can
-- only APPEND columns to an existing view, so replacing one whose column
-- list changed shape fails with "cannot change name of view column". These
-- three v3 migrations each reshape the same views, and
-- apply_all_post_merge.sql runs all of them in sequence -- so a plain
-- replace breaks a fresh rebuild at the second migration, and breaks a
-- re-run of apply_all at the first. Nothing depends on these views, so the
-- drop is safe and no cascade is needed.
drop view if exists public.silo_chat_saved_reports_v;
create view public.silo_chat_saved_reports_v
with (security_invoker = true) as
select
  r.id,
  r.company_entity_id,
  r.created_by,
  p.name as created_by_name,
  r.source,
  r.title,
  r.description,
  r.question,
  r.answer,
  r.queries_run,
  r.visibility,
  r.created_at,
  r.updated_at
from public.silo_chat_saved_reports r
left join public.profiles p on p.id = r.created_by;

revoke all on public.silo_chat_saved_reports_v from anon;
grant select on public.silo_chat_saved_reports_v to authenticated;

-- dashboard_widgets_v carries the source through so a tile can say where
-- its data came from without a second query. The widget table itself is
-- untouched by this migration -- that is the whole point: whatever a
-- future report source turns out to be, no widget row migrates.
drop view if exists public.dashboard_widgets_v;
create view public.dashboard_widgets_v
with (security_invoker = true) as
select
  w.id,
  w.dashboard_id,
  w.company_entity_id,
  w.created_by,
  w.report_id,
  w.query_index,
  w.title,
  w.visual_type,
  w.visual_config,
  w.layout,
  w.sort_order,
  w.created_at,
  w.updated_at,
  r.title       as report_title,
  r.question    as report_question,
  r.description as report_description,
  r.source      as report_source,
  r.visibility  as report_visibility,
  r.queries_run[w.query_index + 1] as query_sql,
  coalesce(array_length(r.queries_run, 1), 0) as report_query_count
from public.dashboard_widgets w
left join public.silo_chat_saved_reports r on r.id = w.report_id;

revoke all on public.dashboard_widgets_v from anon;
grant select on public.dashboard_widgets_v to authenticated;


-- ============================================================
-- 20260828140000_saved_report_column_semantics.sql
-- ============================================================
-- v3 dashboards, pass 2: semantic column typing.
--
-- ── Why columns_metadata ──────────────────────────────────────────────
-- The v3 renderer decides how to print a number by looking at its column
-- NAME, and a name is a guess. The first build shipped with `total_units`
-- formatting as currency because "total" is a money word -- a wrong number
-- on a dashboard, not a cosmetic slip. Decoupling the dataset from the
-- visual is what makes that class of bug possible at all: once one saved
-- report can be drawn five ways, nothing in the drawing code knows what
-- the values MEAN.
--
-- So the meaning has to travel with the report, not be re-guessed per
-- widget. columns_metadata is that carrier:
--
--   {"net_sales":  {"semantic": "currency"},
--    "units":      {"semantic": "count"},
--    "day_date":   {"semantic": "date"},
--    "conversion_rate": {"semantic": "percent"}}
--
-- Nullable, and every reader falls back to inference when a column is
-- absent from it, so nothing breaks on the ~50 reports saved before this
-- existed. It is on silo_chat_saved_reports rather than on
-- dashboard_widgets deliberately: the semantics of `net_sales` belong to
-- the report, and correcting them once should fix every widget and every
-- future widget built on it. Per-widget DISPLAY overrides stay in
-- dashboard_widgets.visual_config.value_format -- a different thing
-- ("show this one as a plain number here"), not a different meaning.
--
-- Populated three ways, in ascending order of authority: v3 seeds it from
-- profiling + silo_chat_schema_catalog the first time a widget is built on
-- a report; a human corrects a field in the widget inspector; Ask SILO can
-- write it at save time once the edge function is taught to (not yet -- the
-- column exists so that work is additive rather than a migration away).
alter table public.silo_chat_saved_reports
  add column if not exists columns_metadata jsonb;

comment on column public.silo_chat_saved_reports.columns_metadata is
  'Semantic type per result column, e.g. {"net_sales":{"semantic":"currency"},"units":{"semantic":"count"}}. Null/absent means "infer" -- readers must fall back, never assume. Belongs to the report, so a correction fixes every widget built on it.';

-- Anyone who can update the report can update its semantics: the existing
-- silo_chat_saved_reports_update policy (creator or exec/owner, company
-- rows only) already covers it, so no new policy. A SYSTEM definition's
-- metadata stays service-role-only for the same reason its SQL does --
-- that boundary is set in 20260828130000 and this migration does not
-- widen it.

-- ── Views ─────────────────────────────────────────────────────────────
-- Rebuilt to carry columns_metadata alongside the source/description added
-- in 20260828130000. Kept in one place rather than patched twice: a view is
-- replaced wholesale, so the full column list has to be restated anyway.
-- `drop view` + `create view`, not `create or replace view`: Postgres can
-- only APPEND columns to an existing view, so replacing one whose column
-- list changed shape fails with "cannot change name of view column". These
-- three v3 migrations each reshape the same views, and
-- apply_all_post_merge.sql runs all of them in sequence -- so a plain
-- replace breaks a fresh rebuild at the second migration, and breaks a
-- re-run of apply_all at the first. Nothing depends on these views, so the
-- drop is safe and no cascade is needed.
drop view if exists public.silo_chat_saved_reports_v;
create view public.silo_chat_saved_reports_v
with (security_invoker = true) as
select
  r.id,
  r.company_entity_id,
  r.created_by,
  p.name as created_by_name,
  r.source,
  r.title,
  r.description,
  r.question,
  r.answer,
  r.queries_run,
  r.visibility,
  r.columns_metadata,
  r.created_at,
  r.updated_at
from public.silo_chat_saved_reports r
left join public.profiles p on p.id = r.created_by;

revoke all on public.silo_chat_saved_reports_v from anon;
grant select on public.silo_chat_saved_reports_v to authenticated;

-- The renderer gets a widget, its SQL, and the semantics of its columns in
-- one round trip. Same security_invoker caveat as query_sql: a report that
-- is private to someone else yields nulls here, and the tile says so.
drop view if exists public.dashboard_widgets_v;
create view public.dashboard_widgets_v
with (security_invoker = true) as
select
  w.id,
  w.dashboard_id,
  w.company_entity_id,
  w.created_by,
  w.report_id,
  w.query_index,
  w.title,
  w.visual_type,
  w.visual_config,
  w.layout,
  w.sort_order,
  w.created_at,
  w.updated_at,
  r.title       as report_title,
  r.question    as report_question,
  r.description as report_description,
  r.source      as report_source,
  r.visibility  as report_visibility,
  r.columns_metadata as report_columns_metadata,
  r.queries_run[w.query_index + 1] as query_sql,
  coalesce(array_length(r.queries_run, 1), 0) as report_query_count
from public.dashboard_widgets w
left join public.silo_chat_saved_reports r on r.id = w.report_id;

revoke all on public.dashboard_widgets_v from anon;
grant select on public.dashboard_widgets_v to authenticated;

-- ============================================================
-- 20260828150000_seed_system_reports.sql
-- ============================================================
-- Four central SILO report definitions, so dashboards have something to
-- build on that did not come from Ask SILO.
--
-- These are the first source='system' rows: company_entity_id IS NULL, one
-- definition reused by every tenant. That is safe because the stored SQL is
-- executed through chat_run_readonly_query, which is SECURITY INVOKER --
-- each viewer's own RLS decides which rows come back, so one definition
-- scopes itself per company. No client can create, edit or delete these
-- (see the three locks in 20260828130000); they are migration-owned.
--
-- ── Why these four, and why these sources ─────────────────────────────
-- Every definition below reads a `security_invoker` view or an RLS-enabled
-- base table, and NOT a materialized view. That is deliberate and it is
-- the one rule to keep when adding more: **Postgres does not enforce RLS on
-- materialized views**. sales_velocity_by_sku_location_mv,
-- inventory_on_hand_current_mv and sales_monthly_product_type_rollup_mv all
-- carry company_entity_id but none of them can filter on it by policy, so a
-- global definition querying one would return every tenant's rows to every
-- tenant. If a future system report genuinely needs a matview for speed, it
-- must carry an explicit `where company_entity_id = active_company_id()`.
--
-- inventory_workboard_v is avoided for a different reason: it rebuilds a
-- ~3.47M-row snapshot per query and already exceeds the 30s statement
-- timeout (see the CLAUDE.md note). A seeded definition that times out on
-- every load is worse than no definition.
--
-- ── columns_metadata ships with the definition ────────────────────────
-- Each row states what its columns MEAN, so a dashboard formats them right
-- on the first render without waiting on the schema catalog or falling back
-- to guessing from names. This is the "authored" case the column was added
-- for in 20260828140000.
--
-- ── Idempotency ───────────────────────────────────────────────────────
-- Fixed UUIDs plus `on conflict (id) do nothing`. Deliberately NOT
-- `do update`: apply_all_post_merge.sql is re-run for rebuilds, and a
-- do-update would silently discard any correction someone made to a
-- definition's SQL or its column semantics. Changing a shipped definition
-- is its own migration with an explicit UPDATE.

insert into public.silo_chat_saved_reports
  (id, company_entity_id, created_by, source, visibility, title, description, question, answer, queries_run, columns_metadata)
values
  -- 1. Daily Sales — the shape a line chart is for.
  ('5110de50-0000-4000-a000-000000000001', null, null, 'system', 'company',
   'Daily Sales',
   'Net sales, units and orders per day for the last 60 days. Every sales channel.',
   null, null,
   array[$q$
     select day_date,
            sum(net_sales)  as net_sales,
            sum(units_sold) as units_sold,
            sum(orders)     as orders
       from sales_by_product_title_daily_v
      where day_date >= current_date - 60
      group by day_date
      order by day_date
   $q$],
   '{"day_date":{"semantic":"date","source":"authored"},
     "net_sales":{"semantic":"currency","source":"authored"},
     "units_sold":{"semantic":"count","source":"authored"},
     "orders":{"semantic":"count","source":"authored"}}'::jsonb),

  -- 2. Top Products — a ranking, so it wants a bar, not a donut.
  --
  -- Package Protection is excluded: it is the Redo checkout line item
  -- (sku 'x-redo'), not merchandise, and it outsells most real products by
  -- order count. sales_by_product_title_daily_v has already collapsed sku,
  -- so the exclusion is by title. If Redo's line item is ever renamed this
  -- filter stops matching -- that is a visible wrong entry at the top of a
  -- list, not a silent error, and it is fixable in one place.
  ('5110de50-0000-4000-a000-000000000002', null, null, 'system', 'company',
   'Top Products — last 30 days',
   'Best-selling products by units over the last 30 days, excluding Package Protection.',
   null, null,
   array[$q$
     select product_title,
            sum(units_sold) as units_sold,
            sum(net_sales)  as net_sales,
            sum(orders)     as orders
       from sales_by_product_title_daily_v
      where day_date >= current_date - 30
        and product_title not ilike '%package protection%'
      group by product_title
      order by units_sold desc
      limit 50
   $q$],
   '{"product_title":{"semantic":"category","source":"authored"},
     "units_sold":{"semantic":"count","source":"authored"},
     "net_sales":{"semantic":"currency","source":"authored"},
     "orders":{"semantic":"count","source":"authored"}}'::jsonb),

  -- 3. Sales by Location — few categories summing to a whole, which is the
  -- one shape a donut is honestly for.
  ('5110de50-0000-4000-a000-000000000003', null, null, 'system', 'company',
   'Sales by Location — last 30 days',
   'Net sales split by sales channel / location over the last 30 days.',
   null, null,
   array[$q$
     select coalesce(location_tag, 'Unknown') as location_tag,
            sum(net_sales)  as net_sales,
            sum(units_sold) as units_sold
       from sales_by_product_title_daily_v
      where day_date >= current_date - 30
      group by 1
      order by net_sales desc
   $q$],
   '{"location_tag":{"semantic":"category","source":"authored"},
     "net_sales":{"semantic":"currency","source":"authored"},
     "units_sold":{"semantic":"count","source":"authored"}}'::jsonb),

  -- 4. Open Purchase Orders — a list, so it stays a table.
  -- Status vocabulary comes from the PO Builder's own STATUSES array;
  -- "open" is everything that has not landed or been abandoned.
  ('5110de50-0000-4000-a000-000000000004', null, null, 'system', 'company',
   'Open Purchase Orders',
   'Purchase orders not yet received, closed or cancelled, soonest expected arrival first.',
   null, null,
   array[$q$
     select po_name,
            factory_name,
            status,
            order_date,
            expected_arrival_date,
            total_units,
            total_estimated_cost
       from v_po_header_summary
      where coalesce(status, '') not in ('Received', 'Closed', 'Cancelled')
      order by expected_arrival_date nulls last
   $q$],
   '{"po_name":{"semantic":"category","source":"authored"},
     "factory_name":{"semantic":"category","source":"authored"},
     "status":{"semantic":"category","source":"authored"},
     "order_date":{"semantic":"date","source":"authored"},
     "expected_arrival_date":{"semantic":"date","source":"authored"},
     "total_units":{"semantic":"count","source":"authored"},
     "total_estimated_cost":{"semantic":"currency","source":"authored"}}'::jsonb)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 20260831180000_card_coding.sql
-- Credit-card coding and journal entry staging. The migration is idempotent,
-- so it is included here verbatim rather than summarised.
-- ---------------------------------------------------------------------------
\i migrations/20260831180000_card_coding.sql


-- ---------------------------------------------------------------------------
-- Card coding follow-ons and journal adjustments (20260831190000 - 20260901020000)
-- All idempotent, included verbatim rather than summarised. Order matters:
-- journal_adjustments references quickbooks_journal_postings (20260827210000)
-- and can_manage_journal_entries() (20260831180000), and the RLS tightening
-- last replaces policies both earlier files create.
-- ---------------------------------------------------------------------------
\i migrations/20260831190000_card_name_and_holder.sql
\i migrations/20260831200000_qbo_entities_and_line_entity.sql
\i migrations/20260831210000_apply_card_coding_rpc.sql
\i migrations/20260831220000_void_card_posting.sql
\i migrations/20260831230000_rule_hits_and_conflicts.sql
\i migrations/20260901000000_journal_adjustments.sql
\i migrations/20260901010000_void_journal_adjustment.sql
\i migrations/20260901020000_posted_status_not_client_writable.sql


-- ---------------------------------------------------------------------------
-- 20260901030000_retire_silo_insights.sql
-- Drops Action Items & Insights entirely (see the migration for why).
-- Included verbatim, idempotent (IF EXISTS throughout).
-- ---------------------------------------------------------------------------
\i migrations/20260901030000_retire_silo_insights.sql


-- ---------------------------------------------------------------------------
-- 20260901120000_wow_grain_windows.sql
-- Day / week / month-to-date / year-to-date on the Week over Week report.
-- Adds wow_window() and repoints every wow_* report RPC at it. Idempotent: it
-- rewrites the DEPLOYED definition of each RPC rather than retyping the bodies,
-- and skips any function that already carries p_grain -- so it must run AFTER
-- every other migration that touches a wow_* function.
-- ---------------------------------------------------------------------------
\i migrations/20260901120000_wow_grain_windows.sql

-- ---------------------------------------------------------------------------
-- 20260901130000_wow_narrow_sbd_cte.sql
-- Narrows the sbd CTEs in wow_report / wow_kpi_compare to the columns actually
-- read. Must run AFTER 20260901120000 (it matches the grain-aware signature).
-- Idempotent: skips a function that is already narrowed.
-- ---------------------------------------------------------------------------
\i migrations/20260901130000_wow_narrow_sbd_cte.sql

-- ---------------------------------------------------------------------------
-- 20260901140000_wow_sales_daily_rollup.sql
-- The (company, location, day, product_type) sales rollup the Week over Week
-- report reads, plus its refresh RPC, plus repointing wow_report /
-- wow_kpi_compare at it. Must run AFTER 20260901130000 (it matches the
-- narrowed CTE text). Idempotent; verifies itself against sales_by_day.
-- ---------------------------------------------------------------------------
\i migrations/20260901140000_wow_sales_daily_rollup.sql

-- ---------------------------------------------------------------------------
-- 20260901150000_wow_organic_posts.sql
-- Organic Instagram posts for the Week over Week report, replacing the manual
-- "type these in" table. Must run AFTER 20260901120000 (it calls wow_window).
-- ---------------------------------------------------------------------------
\i migrations/20260901150000_wow_organic_posts.sql

-- ---------------------------------------------------------------------------
-- 20260901160000_meta_followers_group.sql / 20260901170000_wow_creatives.sql
-- Followers becomes its own Meta objective, and ad-level creative performance
-- grouped by objective for the Week over Week report. Both run AFTER
-- 20260901120000 (wow_window) and the followers split must precede
-- wow_creatives, which groups by it.
-- ---------------------------------------------------------------------------
\i migrations/20260901160000_meta_followers_group.sql
\i migrations/20260901170000_wow_creatives.sql

-- ---------------------------------------------------------------------------
-- 20260901180000_products_shopify_status.sql
-- shopify_status / online_published_at on products_master, so "is this product
-- live on the website" is answerable. Sync-owned columns; the catalog sync
-- fills them from product objects it already fetches.
-- ---------------------------------------------------------------------------
\i migrations/20260901180000_products_shopify_status.sql

-- ---------------------------------------------------------------------------
-- 20260902000000_meta_creative_body_source.sql
-- Records which of the three sources produced an ad's copy, so a coverage
-- change is attributable rather than guessed at.
-- ---------------------------------------------------------------------------
\i migrations/20260902000000_meta_creative_body_source.sql

-- ---------------------------------------------------------------------------
-- 20260902010000_ad_level_thruplays_leads.sql
-- Per-ad thruplays and leads, so the creative card can judge each objective on
-- the metric it was bought on rather than falling back to click cost.
-- ---------------------------------------------------------------------------
\i migrations/20260902010000_ad_level_thruplays_leads.sql

-- ---------------------------------------------------------------------------
-- 20260902020000_meta_ad_performance_v_thruplays.sql
-- Exposes thruplays/leads/creative_body_source on meta_ad_performance_v, which
-- lists its columns explicitly and so did not inherit them. Must run AFTER
-- 20260902000000 and 20260902010000, which add the underlying columns.
-- ---------------------------------------------------------------------------
\i migrations/20260902020000_meta_ad_performance_v_thruplays.sql

-- ---------------------------------------------------------------------------
-- 20260902030000_fixed_assets.sql
-- Fixed asset depreciation subledger, same posture as schedule_items for
-- prepaids: SILO computes the straight-line schedule and preps the monthly
-- entry (debit depreciation expense, credit accumulated depreciation -- never
-- the asset account itself), a human reviews and posts it, QuickBooks stays
-- the system of record. Separate table from schedule_items on purpose: a
-- fixed asset has a cost that never changes, a salvage value, and posts to a
-- third account (accumulated depreciation) that schedule_items' two-account
-- shape has no room for.
-- ---------------------------------------------------------------------------
\i migrations/20260902030000_fixed_assets.sql

-- ---------------------------------------------------------------------------
-- 20260903190000_fixed_assets_negative_cost.sql
-- Widens fixed_assets.cost from > 0 to <> 0 (salvage_value forced to 0 for a
-- negative-cost row) so a landlord tenant-improvement reimbursement can be
-- imported as its own contra-asset, amortizing to zero on the same
-- straight-line schedule as any other asset, rather than needing a specific
-- positive row to net against.
-- ---------------------------------------------------------------------------
\i migrations/20260903190000_fixed_assets_negative_cost.sql

-- ---------------------------------------------------------------------------
-- 20260904310000_cash_flow_forecast.sql
-- 13-week liquidity planner: credit_facilities (a manually-entered limit
-- paired to the QBO liability account carrying the balance owed -- QBO
-- tracks the balance, never the limit) and cash_forecast_items (recurring
-- fixed costs and one-time planning inputs Request Manager and revenue
-- projections don't capture). No edge function changes; the forecast page
-- pulls a live QBO Balance Sheet fetch for bank/credit balances and blends
-- it with payment_requests, revenue_projections, and shopify_payouts.
-- ---------------------------------------------------------------------------
\i migrations/20260904310000_cash_flow_forecast.sql

-- ---------------------------------------------------------------------------
-- 20260904320000_readonly_query_pagination.sql
-- chat_run_readonly_query: row cap 500 -> 1000, plus a p_offset parameter
-- (default 0) so a caller can page through anything larger rather than
-- losing everything past the cap. Return shape and every existing guard
-- (single SELECT/WITH, no semicolon, 30s timeout, SECURITY INVOKER) unchanged.
-- ---------------------------------------------------------------------------
\i migrations/20260904320000_readonly_query_pagination.sql

-- ---------------------------------------------------------------------------
-- 20260904330000_readonly_query_revoke_anon.sql
-- chat_run_readonly_query was reachable by anon -- every drop+create of this
-- function since 20260825030904 revoked EXECUTE from `public` only, which
-- does not touch anon's own explicit default-privilege grant on a newly
-- created function. Re-closes it and verify_v2_schema.sql now checks for it.
-- ---------------------------------------------------------------------------
\i migrations/20260904330000_readonly_query_revoke_anon.sql

-- ---------------------------------------------------------------------------
-- 20260904340000_answer_widget.sql
-- A seventh dashboard visual_type, 'answer' -- section's inverse. Requires
-- report_id and renders that report's saved answer text as markdown, for a
-- multi-query Ask SILO analysis that never reduces to one dataset. No new
-- table: silo_chat_saved_reports.answer already holds the text.
-- ---------------------------------------------------------------------------
\i migrations/20260904340000_answer_widget.sql
-- =====================================================

-- ============================================================
-- 20260902100000_fix_top_products_redo_filter.sql
-- ============================================================
-- Fix the seeded "Top Products" definition: it was still ranking x-redo #1.
--
-- The seed (20260828150000) excluded Redo's Package Protection line item by
-- title, guessing the title read "Package Protection". Verified against prod
-- the moment the seed landed: it does not. products_master genuinely carries
-- `product_title = 'x-redo'` -- the SKU is also the title, and
-- `title_source = 'products_master'`, so this is not the view falling back to
-- sales_by_day.product_name. The filter matched nothing and x-redo sat at the
-- top of the list with 8,209 units, ahead of every real product.
--
-- Exactly the failure the seed's own comment predicted ("if Redo's line item
-- is ever renamed this filter stops matching -- a visible wrong entry at the
-- top of a list, not a silent error"). It was wrong from the start rather
-- than drifting, but the property that made it safe held: the wrong row was
-- the most visible row on the report.
--
-- Both filters are kept. The title match is the fact today; the ilike stays
-- as cheap insurance if the line item is ever renamed to something readable.
--
-- An explicit UPDATE rather than a re-seed, because 20260828150000 uses
-- `on conflict (id) do nothing` precisely so a rebuild cannot clobber a
-- correction. Changing a shipped definition is its own migration -- this one.
update public.silo_chat_saved_reports
   set queries_run = array[$q$
     select product_title,
            sum(units_sold) as units_sold,
            sum(net_sales)  as net_sales,
            sum(orders)     as orders
       from sales_by_product_title_daily_v
      where day_date >= current_date - 30
        and lower(product_title) <> 'x-redo'
        and product_title not ilike '%package protection%'
      group by product_title
      order by units_sold desc
      limit 50
   $q$],
       description = 'Best-selling products by units over the last 30 days. Excludes x-redo (Redo''s Package Protection checkout line item), which is not merchandise.'
 where id = '5110de50-0000-4000-a000-000000000002'
   and source = 'system';

-- ============================================================
-- 20260902110000_report_builder_reportable.sql
-- ============================================================
-- Curate what the report builder's source rail offers.
--
-- /v3/report-builder.html listed every non-hidden object in the schema
-- catalog -- 189 of them, including AR, payroll, comp adjustments, journals,
-- fixed assets, QuickBooks, performance reviews and the chat audit log. That
-- is a workbench for commercial reporting, not a database browser, and the
-- finance and HR surfaces do not belong in it.
--
-- ── Why a new column and not is_hidden ────────────────────────────────
-- is_hidden means "noise or credentials -- keep it out of the model's
-- index". Ask SILO still NEEDS payroll and comp tables: someone legitimately
-- asks it about headcount cost. Reusing is_hidden here would blind Ask SILO
-- to answer questions it is supposed to answer. Two different intents, so
-- two different flags.
--
-- ── Why the default is FALSE ──────────────────────────────────────────
-- An allowlist, not a denylist. A denylist means the next finance or HR
-- table someone adds shows up in the workbench automatically and nobody
-- notices until it is on a dashboard. Defaulting to false means a new object
-- stays out until someone deliberately lets it in -- one UPDATE, and the
-- failure mode is "a useful table is missing" (visible, someone asks) rather
-- than "payroll is browsable" (invisible until it is not).
--
-- refresh_chat_schema_catalog() only updates relkind/columns/timestamps on
-- conflict, so this curation survives every refresh. New objects it inserts
-- take the default and stay out.
--
-- ── This is curation, not a security boundary ─────────────────────────
-- RLS remains the boundary, as everywhere else. The SQL tab can still name
-- any object, and a person who does gets exactly the rows their own policies
-- allow -- comp_adjustment_requests returns nothing to someone who is not
-- finance or the employee's manager. This flag decides what is OFFERED, so
-- the rail reads like a reporting tool instead of a schema dump.

alter table public.silo_chat_schema_catalog
  add column if not exists reportable boolean not null default false;

comment on column public.silo_chat_schema_catalog.reportable is
  'Offer this object in the /v3/report-builder.html source rail. Allowlist: default false, so a newly synced table stays out until someone opts it in. Curation only -- RLS is still the boundary, and the SQL tab can name anything. Distinct from is_hidden, which controls what Ask SILO''s model index sees.';

update public.silo_chat_schema_catalog set reportable = false;

update public.silo_chat_schema_catalog set reportable = true
 where relname in (
  -- Sales
  'sales_by_day', 'sales_by_day_verification_v', 'sales_by_product_title_daily_v',
  'sales_exception_summary_v', 'sales_location_verification_v',
  'sales_monthly_location_rollup_v', 'sales_monthly_product_type_rollup_v',
  'sales_sku_location_rollup_v', 'sales_velocity_by_sku_location_v',
  'sales_verification_store_comp_summary',
  'wow_sales_daily_type_v', 'wow_sales_daily_type_mv', 'wow_report_entries',
  -- Shopify order/session/funnel detail
  'shopify_orders', 'shopify_orders_v', 'shopify_order_lines',
  'shopify_customer_metrics_daily', 'shopify_discount_codes_daily',
  'shopify_draft_orders', 'shopify_funnel_daily_v', 'shopify_landing_pages_daily',
  'shopify_sessions_daily', 'shopify_channel_map',
  -- Marketing, paid and organic
  'marketing_kpis_daily', 'marketing_campaign_bank', 'marketing_campaign_summary_v',
  'marketing_daily_totals_v', 'marketing_facts_daily_v', 'v_marketing_mer_daily',
  'meta_ad_creatives', 'meta_ad_performance_daily', 'meta_ad_performance_v',
  'facebook_page_insights_daily', 'instagram_media_insights',
  -- Product and inventory
  'products_master', 'product_tags', 'product_tracker',
  'product_samples_v', 'v_product_sample_summary',
  'inventory_on_hand', 'inventory_on_hand_current_v', 'inventory_workboard_v',
  'demand_coverage_by_type_v',
  -- Launches
  'launch_calendar', 'launch_actuals_v', 'launch_product_actuals_v',
  'launch_product_sales_v', 'launch_measurability_v', 'launch_product_readiness',
  'launch_channel_items', 'launch_tasks',
  'v_launch_po_product_lookup', 'v_launch_workflow_summary',
  -- Purchasing and landed cost: product operations, not accounting
  'po_headers', 'po_lines', 'factories', 'po_costing', 'po_costing_lines',
  'v_po_header_summary', 'v_open_pos', 'v_po_incoming_lines', 'v_po_incoming_summary',
  'v_po_incoming_product_rollup', 'v_po_open_planning_lines', 'v_po_shipment_lines',
  'v_po_costing_summary', 'v_po_sku_prior_cost',
  'incoming_shipments', 'incoming_shipment_lines',
  -- Returns, channels, planning
  'redo_returns', 'redo_return_items',
  'locations', 'revenue_projections', 'live_sessions_v'
 );

-- ============================================================
-- 20260902120000_report_builder_start_here.sql
-- ============================================================
-- A "Start here" tier for the report builder's source rail.
--
-- Curating the rail down to 74 commercial objects removed the finance and HR
-- noise, but it left a second problem: an analyst opening the workbench is
-- choosing between eight sales rollups with no way to tell which is the one
-- to use. sales_by_day, sales_by_day_verification_v,
-- sales_by_product_title_daily_v, sales_sku_location_rollup_v,
-- sales_monthly_*_rollup_v and sales_velocity_* all sound plausible and are
-- for different questions.
--
-- The answer was already written down. The catalog's curated descriptions
-- say which to prefer, in their own words -- "the grain buying decisions are
-- made at. Use this instead of hand-joining", "Use this rather than raw
-- sales_by_day", "Use this (not sales_by_day) for individual orders",
-- "FASTEST path for how fast does this sell". This migration just promotes
-- the objects those descriptions point AT, so the rail leads with them
-- instead of alphabetising everything together.
--
-- Deliberately a soft tier, not another allowlist: priority 0 objects are
-- still listed, still searchable, still usable. This orders the shelf; it
-- does not lock a cupboard. The hard boundary is still RLS, and the
-- commercial-vs-finance line is still `reportable`.

alter table public.silo_chat_schema_catalog
  add column if not exists report_priority smallint not null default 0;

comment on column public.silo_chat_schema_catalog.report_priority is
  'Ordering hint for the /v3/report-builder.html rail: 1 = "Start here", 0 = listed below. Soft -- a 0 object is still offered and searchable. Set from the object''s own curated description, which usually says which source to prefer.';

update public.silo_chat_schema_catalog set report_priority = 0;

update public.silo_chat_schema_catalog set report_priority = 1
 where relname in (
  -- Sales: the four grains worth starting from
  'sales_by_product_title_daily_v',   -- product-title grain, where buying decisions are made
  'sales_by_day_verification_v',      -- de-duped daily, safe across the Better Reports boundary
  'sales_monthly_product_type_rollup_v',
  'sales_velocity_by_sku_location_v',
  'sales_sku_location_rollup_v',
  -- Orders and storefront
  'shopify_orders_v',                 -- order grain with the channel resolved
  'shopify_funnel_daily_v',
  'shopify_discount_codes_daily',     -- affiliate / creator codes
  -- Marketing
  'marketing_daily_totals_v',
  'marketing_campaign_summary_v',
  'marketing_facts_daily_v',
  'v_marketing_mer_daily',            -- ad spend vs online net sales by day
  'meta_ad_performance_v',            -- the only sub-campaign depth there is
  -- Inventory and product
  'inventory_on_hand_current_v',
  'inventory_workboard_v',
  'products_master',
  -- Purchasing and launches
  'v_open_pos',
  'v_po_header_summary',
  'launch_product_actuals_v',
  -- Returns
  'redo_returns'
 );


-- ============================================================
-- 20260903100000_report_parameters.sql
-- ============================================================
-- v3 dashboards, pass 3: report parameters (dashboard slicers).
--
-- ── The problem ───────────────────────────────────────────────────────
-- Every saved report so far bakes its window into its SQL: `where day_date
-- >= current_date - 27`. That is why the Week over Week DASHBOARD is frozen
-- at week grain while the Week over Week PAGE has a Day/Week/MTD/YTD
-- switch -- the page passes a grain into wow_window(), and a saved report
-- had no way to be passed anything. Nine tiles built on nine frozen
-- queries is a screenshot, not a report.
--
-- A parameter is the missing half: the report DECLARES what it needs, the
-- dashboard SUPPLIES it, and the runner substitutes before executing.
--
--   report.parameters   [{ key, type, label, default, options? }, ...]
--   dashboard.filter_state  { "grain": "week", "report_date": "2026-09-01" }
--   report SQL          select * from wow_kpi_compare({{report_date}}, {{grain}})
--
-- Matching is BY KEY ACROSS REPORTS, which is the whole point: nine reports
-- that each declare `report_date` get one control in the dashboard header,
-- not nine.
--
-- ── Substitution is typed, never string interpolation ─────────────────
-- chat_run_readonly_query is SECURITY INVOKER, so a caller can only ever
-- read what their own RLS already allows -- pasting arbitrary SQL through a
-- parameter could not read another company's rows. But it could still
-- rewrite the report into a question nobody asked, and "the blast radius is
-- small" is a bad reason to build an injection point. So v3/js/report-
-- params.js turns a value into a SQL LITERAL by type and never by
-- concatenation:
--
--   number  Number() + isFinite, emitted as digits -- unforgeable
--   date    matched against YYYY-MM-DD (or a relative token) and emitted
--           as `date '2026-09-01'`
--   enum    must be === one of the declared options, or it is rejected
--   text    single-quoted with quotes doubled
--
-- and a {{token}} in the SQL that no parameter declares is an ERROR, not a
-- passthrough. The declaration is the allowlist.
--
-- ── Why the shape is not stricter in the database ─────────────────────
-- `parameters` is jsonb with a CHECK only on being an array. The validation
-- that matters is type-directed and happens where the substitution happens;
-- a CONSTRAINT enumerating parameter types would have to be migrated every
-- time a type is added, and would still not stop a bad default. Same stance
-- as visual_config being schemaless: this describes a UI contract, not a
-- data invariant.

-- ── silo_chat_saved_reports.parameters ────────────────────────────────
alter table public.silo_chat_saved_reports
  add column if not exists parameters jsonb;

alter table public.silo_chat_saved_reports
  drop constraint if exists silo_chat_saved_reports_parameters_is_array;
alter table public.silo_chat_saved_reports
  add constraint silo_chat_saved_reports_parameters_is_array
  check (parameters is null or jsonb_typeof(parameters) = 'array');

comment on column public.silo_chat_saved_reports.parameters is
  'Declared parameters for this report''s SQL, as [{key,type,label,default,options?}]. A {{key}} token in queries_run is substituted with a TYPE-VALIDATED literal before the query runs; an undeclared token is an error. Null means the report takes no parameters and runs exactly as stored.';

-- ── dashboards.filter_state ───────────────────────────────────────────
-- A flat key -> value map, not per-widget. A tile quietly on a different
-- date range than the header claims makes "what am I looking at" an
-- unanswerable question, which defeats the point of a slicer -- so the
-- dashboard holds one value per key and every widget declaring that key
-- gets it. Per-widget overrides are deliberately NOT modelled here; adding
-- them later means a new column, not reinterpreting this one.
alter table public.dashboards
  add column if not exists filter_state jsonb not null default '{}'::jsonb;

alter table public.dashboards
  drop constraint if exists dashboards_filter_state_is_object;
alter table public.dashboards
  add constraint dashboards_filter_state_is_object
  check (jsonb_typeof(filter_state) = 'object');

comment on column public.dashboards.filter_state is
  'Saved parameter values for this dashboard''s slicers, keyed by parameter key. The dashboard''s default position; a VIEWER changing a slicer changes it for their session only, and only an editor''s Save writes it back here.';

-- ── views ─────────────────────────────────────────────────────────────
-- `drop view` + `create view`, not `create or replace view`: Postgres can
-- only APPEND columns to an existing view, and these v3 migrations each
-- reshape the same views in sequence inside apply_all_post_merge.sql. A
-- plain replace breaks a fresh rebuild at the second migration. See the
-- same note in 20260828120000 and 20260828140000.
drop view if exists public.silo_chat_saved_reports_v;
create view public.silo_chat_saved_reports_v
with (security_invoker = true) as
select
  r.id,
  r.company_entity_id,
  r.created_by,
  p.name as created_by_name,
  r.source,
  r.title,
  r.description,
  r.question,
  r.answer,
  r.queries_run,
  r.visibility,
  r.columns_metadata,
  r.parameters,
  r.created_at,
  r.updated_at
from public.silo_chat_saved_reports r
left join public.profiles p on p.id = r.created_by;

revoke all on public.silo_chat_saved_reports_v from anon;
grant select on public.silo_chat_saved_reports_v to authenticated;

-- report_parameters travels with query_sql so the renderer can substitute
-- without a second round trip per widget. Same security_invoker caveat as
-- query_sql: someone else's private report yields nulls, and the tile says
-- so rather than rendering an unparameterised query by accident.
drop view if exists public.dashboard_widgets_v;
create view public.dashboard_widgets_v
with (security_invoker = true) as
select
  w.id,
  w.dashboard_id,
  w.company_entity_id,
  w.created_by,
  w.report_id,
  w.query_index,
  w.title,
  w.visual_type,
  w.visual_config,
  w.layout,
  w.sort_order,
  w.created_at,
  w.updated_at,
  r.title       as report_title,
  r.question    as report_question,
  r.description as report_description,
  r.source      as report_source,
  r.visibility  as report_visibility,
  r.columns_metadata as report_columns_metadata,
  r.parameters       as report_parameters,
  r.queries_run[w.query_index + 1] as query_sql,
  coalesce(array_length(r.queries_run, 1), 0) as report_query_count
from public.dashboard_widgets w
left join public.silo_chat_saved_reports r on r.id = w.report_id;

revoke all on public.dashboard_widgets_v from anon;
grant select on public.dashboard_widgets_v to authenticated;

drop view if exists public.dashboards_v;
create view public.dashboards_v
with (security_invoker = true) as
select
  d.id,
  d.company_entity_id,
  d.created_by,
  p.name as created_by_name,
  d.name,
  d.description,
  d.visibility,
  d.filter_state,
  d.created_at,
  d.updated_at,
  (select count(*) from public.dashboard_widgets w where w.dashboard_id = d.id) as widget_count
from public.dashboards d
left join public.profiles p on p.id = d.created_by;

revoke all on public.dashboards_v from anon;
grant select on public.dashboards_v to authenticated;


-- ============================================================
-- 20260903200000_matrix_visual.sql
-- ============================================================
-- v3 dashboards, pass 4: the matrix visual.
--
-- Every visual so far reduces a result to one dimension and one measure:
-- a bar has categories along an axis, a line has time. A financial
-- statement is not that shape. A P&L is LINES down and MONTHS across, and
-- rendering it as a long table -- one row per line per month, 160 rows --
-- is correct data that nobody can read as a statement.
--
-- The same shape covers far more than finance: sales by category by month,
-- units by size by location, spend by platform by week. Any "X by Y"
-- question wants a matrix, and until now the answer was a 500-row table.
--
-- Adding it means widening the visual_type CHECK, which is the only reason
-- this needs a migration at all -- everything else about a visual lives in
-- the schemaless visual_config, deliberately, so that adding a chart option
-- never needs one.
alter table public.dashboard_widgets
  drop constraint if exists dashboard_widgets_visual_type_check;

alter table public.dashboard_widgets
  add constraint dashboard_widgets_visual_type_check
  check (visual_type in ('table', 'kpi', 'bar', 'line', 'donut', 'matrix'));

comment on column public.dashboard_widgets.visual_type is
  'Which visual draws this widget: table, kpi, bar, line, donut, or matrix. A matrix reads row_field (down) x x_field (across) with y_field as the cell measure; every other visual ignores row_field.';

-- v3 dashboards, pass 5: a section header tile.
--
-- A board of fourteen tiles is a wall. Grouping them -- "Sales", "Paid
-- media", "Inventory" -- is the difference between a page you scan and a
-- page you scroll past, and it is the last obviously-missing thing before
-- a dashboard reads as a product rather than a query dump.
--
-- A section is a WIDGET with no report: it occupies grid space, it drags
-- and resizes like everything else, and it needs no new table, no new
-- renderer path in the page, and no special case in the save buffer.
-- report_id is already nullable (it is `on delete set null` so that
-- deleting a report never deletes someone's tile), so a null there is
-- already a shape the runtime handles.
--
-- The only thing in the way was the visual_type CHECK -- the same one
-- widened for `matrix`. That remains the ONLY part of a visual needing a
-- migration; everything else lives in the schemaless visual_config.
alter table public.dashboard_widgets
  drop constraint if exists dashboard_widgets_visual_type_check;

alter table public.dashboard_widgets
  add constraint dashboard_widgets_visual_type_check
  check (visual_type in ('table', 'kpi', 'bar', 'line', 'donut', 'matrix', 'section'));

-- A section carries no report, so the widget's own title IS its content.
-- Guard it here rather than trusting the UI: a section with no title is an
-- invisible tile that still takes up grid space, which is baffling to drag
-- around and impossible to click.
alter table public.dashboard_widgets
  drop constraint if exists dashboard_widgets_section_has_title;

alter table public.dashboard_widgets
  add constraint dashboard_widgets_section_has_title
  check (visual_type <> 'section' or coalesce(btrim(title), '') <> '');

comment on column public.dashboard_widgets.visual_type is
  'Which visual draws this widget: table, kpi, bar, line, donut, matrix, or section. A matrix reads row_field (down) x x_field (across) with y_field as the cell measure. A section is a heading with no report_id -- its title is its content.';

-- v3 reports: make a saved report EDITABLE.
--
-- Until now the workbench was create-only. That is the cause of library rot,
-- not a missing convenience: a typo'd title, a column that should be labelled
-- `Net Sales`, a hardcoded date that should be a parameter -- none of them
-- could be corrected, so the only way to fix a report was to save a second
-- one and leave the first in the shared list. Twenty-two shared reports with
-- three near-duplicates among them is what that produces at one user. At
-- twenty-nine it is unmanageable, and the duplicates belong to other people.
--
-- No policy changes. `silo_chat_saved_reports_update` already says exactly
-- the right thing -- creator or exec/owner, same company, and a WITH CHECK
-- that pins `source` to ask_silo/manual so an edit can never promote a report
-- to a global `system` definition, and `company_entity_id IS NOT NULL` so a
-- global one can never be edited at all. The page rides that policy; it does
-- not widen it.

-- ── 1. Reopening a guided report GUIDED ──────────────────────────────
-- Saving stored only the generated SQL, so a report built with dimensions,
-- measures and filters could only ever be reopened as a wall of SQL -- which
-- means the guided builder is a one-way door and the second edit of any
-- report is a SQL edit. The config that produced the SQL is the report's own
-- fact, so it belongs on the report.
--
-- Nullable, and every reader must cope with null: an Ask SILO save and a
-- hand-written SQL report have no guided config and never will. Null means
-- "open this on the SQL tab", not "something is missing".
--
-- Deliberately NOT the source of truth for what runs. `queries_run` stays
-- that. If the two ever disagree -- someone edits the SQL by hand after
-- building it guided -- the SQL is what executes and the builder config is
-- stale scaffolding, so the page drops it rather than silently regenerating
-- SQL nobody asked for.
alter table public.silo_chat_saved_reports
  add column if not exists builder_config jsonb;

comment on column public.silo_chat_saved_reports.builder_config is
  'How a guided report was built: {relname, cfg} from /v3/report-builder.html, so it reopens guided rather than as raw SQL. Null for Ask SILO saves and hand-written SQL -- null means "edit this as SQL", not "incomplete". queries_run remains the only thing that RUNS; this is scaffolding, and is dropped when the SQL is edited by hand.';

-- ── 2. What an edit will break ───────────────────────────────────────
-- Editing a shared report changes every tile built on it. That IS the point
-- -- one correction fixes every widget -- and it is also the danger: drop a
-- column from the select list and nine tiles across four dashboards go blank,
-- with nothing to connect the blank tile to the edit that caused it.
--
-- So the editor states the blast radius before saving. It cannot do that from
-- the browser: dashboard_widgets RLS scopes reads to dashboards the CALLER
-- can see, so a widget on a colleague's private dashboard is invisible -- and
-- an undercount is worse than no count, because it reads as safety.
-- SECURITY DEFINER, with the tenant check written out by hand.
--
-- It returns counts and COLUMN NAMES only -- never dashboard or widget
-- titles. The caller is editing this report, so they already know its
-- columns; the names of other people's dashboards are not theirs to see, and
-- "3 tiles on dashboards you cannot see" carries the whole warning anyway.
create or replace function public.saved_report_usage(p_report_id uuid)
returns table (
  widget_count          int,
  dashboard_count       int,
  max_query_index       int,
  referenced_columns    text[],
  supplied_parameters   text[]
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
begin
  -- The tenant guard. Without it a SECURITY DEFINER function that takes a
  -- uuid is an oracle: call it across every id and learn which reports exist
  -- in other companies and how widely they are used. A report the caller
  -- cannot see returns nothing at all, not a zero row -- zero would confirm
  -- the id is real.
  select r.company_entity_id into v_company
    from public.silo_chat_saved_reports r
   where r.id = p_report_id
     and r.company_entity_id is not null
     and r.company_entity_id = active_company_id();
  if v_company is null then
    return;
  end if;

  return query
  with w as (
    select dw.id, dw.dashboard_id, dw.query_index, coalesce(dw.visual_config, '{}'::jsonb) as vc
      from public.dashboard_widgets dw
     where dw.report_id = p_report_id
       and dw.company_entity_id = v_company
  ),
  -- Every place a widget names a column of this report. A column dropped
  -- from the select list that appears here is the concrete breakage: the
  -- tile keeps rendering and quietly shows nothing.
  cols as (
    select distinct c as col from w,
      lateral (
        select w.vc ->> 'x_field'
        union all select w.vc ->> 'y_field'
        union all select w.vc ->> 'row_field'
        union all select w.vc ->> 'compare_field'
        union all select jsonb_array_elements_text(
                     case when jsonb_typeof(w.vc -> 'measures') = 'array'
                          then w.vc -> 'measures' else '[]'::jsonb end)
        union all select jsonb_array_elements_text(
                     case when jsonb_typeof(w.vc -> 'columns') = 'array'
                          then w.vc -> 'columns' else '[]'::jsonb end)
      ) as t(c)
     where c is not null and c <> ''
  ),
  -- Parameter keys the boards carrying this report supply, from their saved
  -- slicer values. Reported RAW, and deliberately not filtered to this
  -- report's own declarations: a board's filter_state also holds keys
  -- belonging to other reports on it, and the editor is the only side that
  -- knows which keys are being removed. It intersects. Filtering here would
  -- either drop the useful case or invent warnings about other reports.
  params as (
    select distinct k as param
      from public.dashboards d,
           lateral jsonb_object_keys(coalesce(d.filter_state, '{}'::jsonb)) k
     where d.company_entity_id = v_company
       and exists (select 1 from w where w.dashboard_id = d.id)
  )
  select
    (select count(*)::int from w),
    (select count(distinct w.dashboard_id)::int from w),
    (select coalesce(max(w.query_index), 0)::int from w),
    (select coalesce(array_agg(col order by col), '{}') from cols),
    (select coalesce(array_agg(param order by param), '{}') from params);
end;
$$;

comment on function public.saved_report_usage(uuid) is
  'Blast radius of editing a saved report: how many widgets and dashboards use it, the highest query_index any widget points at, the columns those widgets name, and the parameter keys their dashboards supply (raw -- the editor intersects them with the declarations it is about to remove). SECURITY DEFINER because dashboard_widgets RLS hides widgets on dashboards the caller cannot see, and an undercount reads as safety. Guarded to the caller''s active company; a report they cannot see returns no rows at all. Returns counts and column names only -- never dashboard or widget titles.';

revoke all on function public.saved_report_usage(uuid) from public;
grant execute on function public.saved_report_usage(uuid) to authenticated;

-- Storage: scope object access to the company that owns the file.
--
-- Found 2026-09-04 auditing multi-tenancy. The database tier is solid --
-- every operational table carries company_entity_id and every policy checks
-- active_company_id(). Storage had 27 policies and NOT ONE of them mentioned
-- a company. Every private-bucket policy read, in full:
--
--     using (bucket_id = 'payment-request-files')
--
-- which is "any authenticated user, of any company, may read or DELETE any
-- object in this bucket". That covered 375 payment-request attachments --
-- invoices, commission statements, AP confirmations -- and 51 mailroom
-- scans. The bucket being private bought nothing: private means the CDN will
-- not serve it anonymously, and RLS is what decides who may.
--
-- The `schedule-item-files` policies are the clearest evidence it was copied
-- rather than decided: they are NAMED "readable by company" / "writable by
-- company" and carry no company clause at all, because they were modelled on
-- the payment-request ones.
--
-- ── The key ─────────────────────────────────────────────────────────
-- Every private bucket already writes its parent row's id as the first path
-- segment -- `<payment_request_id>/<file>`, `<mail_item_id>/<file>` -- and
-- the parent tables are the ones with correct RLS. So the object inherits
-- the row's visibility through a plain EXISTS: no SECURITY DEFINER, no path
-- rewriting, no backfill, and no second definition of who may see what.
--
-- For payment requests that is STRICTER than company scoping and is the
-- right answer: payment_requests_active_select is "your own request, or you
-- manage AP, or you are an admin", so an attachment is now exactly as
-- visible as the request it belongs to. Files should follow the row, not
-- invent a parallel rule that drifts from it.
--
-- Compared as TEXT, never cast to uuid: a malformed first segment would make
-- the cast raise, and an erroring policy is a broken bucket rather than a
-- denied read.
--
-- ── Why the parent row and not the metadata row ─────────────────────
-- `payment_request_files.file_path` would be an exact match, but the object
-- is uploaded BEFORE its metadata row is inserted. Keying on the metadata
-- row would make an upload whose insert then failed permanently
-- undeletable -- and Request Manager's cleanup path calls .remove() on
-- exactly those. The parent row exists before the upload starts, so the
-- folder-segment check works for INSERT too.
--
-- Service-role bypasses RLS entirely, so edge functions and syncs are
-- unaffected by everything below.

-- ── payment-request-files (private, 375 objects) ────────────────────
drop policy if exists "payment request reads by authenticated users" on storage.objects;
drop policy if exists "payment request updates by authenticated users" on storage.objects;
drop policy if exists "payment request deletes by authenticated users" on storage.objects;
drop policy if exists "payment request uploads by authenticated users" on storage.objects;

create policy "payment request files readable with the request"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'payment-request-files'
    and exists (
      select 1 from public.payment_requests pr
       where pr.id::text = (storage.foldername(name))[1]
    )
  );

create policy "payment request files writable with the request"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-request-files'
    and exists (
      select 1 from public.payment_requests pr
       where pr.id::text = (storage.foldername(name))[1]
    )
  );

create policy "payment request files updatable with the request"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'payment-request-files'
    and exists (
      select 1 from public.payment_requests pr
       where pr.id::text = (storage.foldername(name))[1]
    )
  )
  with check (
    bucket_id = 'payment-request-files'
    and exists (
      select 1 from public.payment_requests pr
       where pr.id::text = (storage.foldername(name))[1]
    )
  );

create policy "payment request files deletable with the request"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'payment-request-files'
    and exists (
      select 1 from public.payment_requests pr
       where pr.id::text = (storage.foldername(name))[1]
    )
  );

-- ── mail-item-files (private, 51 objects) ───────────────────────────
drop policy if exists "mail item files read by authenticated users" on storage.objects;
drop policy if exists "mail item files update by authenticated users" on storage.objects;
drop policy if exists "mail item files delete by authenticated users" on storage.objects;
drop policy if exists "mail item files upload by authenticated users" on storage.objects;

create policy "mail item files readable with the item"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'mail-item-files'
    and exists (
      select 1 from public.mail_items mi
       where mi.id::text = (storage.foldername(name))[1]
    )
  );

create policy "mail item files writable with the item"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'mail-item-files'
    and exists (
      select 1 from public.mail_items mi
       where mi.id::text = (storage.foldername(name))[1]
    )
  );

create policy "mail item files updatable with the item"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'mail-item-files'
    and exists (
      select 1 from public.mail_items mi
       where mi.id::text = (storage.foldername(name))[1]
    )
  )
  with check (
    bucket_id = 'mail-item-files'
    and exists (
      select 1 from public.mail_items mi
       where mi.id::text = (storage.foldername(name))[1]
    )
  );

create policy "mail item files deletable with the item"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'mail-item-files'
    and exists (
      select 1 from public.mail_items mi
       where mi.id::text = (storage.foldername(name))[1]
    )
  );

-- ── schedule-item-files (private, 0 objects) ────────────────────────
-- Nothing writes this bucket yet, so the convention is FIXED here to match
-- its siblings: <schedule_item_id>/<file>. Any page that later uploads a
-- signed agreement must use that path or the policy will refuse it -- which
-- is the intended failure mode, not a bug to work around.
drop policy if exists "schedule files readable by company" on storage.objects;
drop policy if exists "schedule files writable by company" on storage.objects;
drop policy if exists "schedule files deletable by company" on storage.objects;

create policy "schedule files readable with the item"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'schedule-item-files'
    and exists (
      select 1 from public.schedule_items si
       where si.id::text = (storage.foldername(name))[1]
    )
  );

create policy "schedule files writable with the item"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'schedule-item-files'
    and exists (
      select 1 from public.schedule_items si
       where si.id::text = (storage.foldername(name))[1]
    )
  );

create policy "schedule files deletable with the item"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'schedule-item-files'
    and exists (
      select 1 from public.schedule_items si
       where si.id::text = (storage.foldername(name))[1]
    )
  );

-- ── sample-images (PUBLIC bucket, 89 objects) ───────────────────────
-- Read stays open, and tightening it would be theatre: a public bucket is
-- served by the CDN at /object/public/... with no RLS evaluated at all, so a
-- policy here cannot hide a file whose URL someone already has. What a
-- policy CAN do is stop another company's user DELETING it.
--
-- The path is samples/<sample_id>/<file>, so segment 2 is the parent id and
-- product_samples is company-scoped.
drop policy if exists sample_images_auth_update on storage.objects;
drop policy if exists sample_images_auth_delete on storage.objects;
drop policy if exists sample_images_auth_insert on storage.objects;

create policy sample_images_insert_with_sample
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'sample-images'
    and (storage.foldername(name))[1] = 'samples'
    and exists (
      select 1 from public.product_samples ps
       where ps.id::text = (storage.foldername(name))[2]
    )
  );

create policy sample_images_update_with_sample
  on storage.objects for update to authenticated
  using (
    bucket_id = 'sample-images'
    and exists (
      select 1 from public.product_samples ps
       where ps.id::text = (storage.foldername(name))[2]
    )
  )
  with check (
    bucket_id = 'sample-images'
    and exists (
      select 1 from public.product_samples ps
       where ps.id::text = (storage.foldername(name))[2]
    )
  );

create policy sample_images_delete_with_sample
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'sample-images'
    and exists (
      select 1 from public.product_samples ps
       where ps.id::text = (storage.foldername(name))[2]
    )
  );

-- ── launch-images / product-concept-images (PUBLIC) ─────────────────
-- These two have NO usable key. `launches/<launchId>-<ts>.png` is not a
-- folder, and the id is literally the string `new` for an image attached
-- before the launch row is saved -- 3 of the 10 objects. Inventing a parent
-- join here would break that upload, and the honest scoping (put the company
-- id in the path) is a page change, not a policy change.
--
-- So writes narrow to the UPLOADER, which storage records itself in
-- `owner`. That closes the actual cross-tenant hole -- another company's
-- user deleting Baseballism's launch artwork -- and breaks nothing, because
-- nothing in the app deletes from either bucket today (both pages only
-- upload and getPublicUrl). Insert stays open to any authenticated user:
-- an unsaved launch has no row to check against, and a stray image in a
-- public marketing bucket is not the risk worth blocking an upload over.
drop policy if exists launch_images_auth_update on storage.objects;
drop policy if exists launch_images_auth_delete on storage.objects;

create policy launch_images_owner_update
  on storage.objects for update to authenticated
  using (bucket_id = 'launch-images' and owner = auth.uid())
  with check (bucket_id = 'launch-images' and owner = auth.uid());

create policy launch_images_owner_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'launch-images' and owner = auth.uid());

drop policy if exists product_concept_images_auth_update on storage.objects;
drop policy if exists product_concept_images_auth_delete on storage.objects;

create policy product_concept_images_owner_update
  on storage.objects for update to authenticated
  using (bucket_id = 'product-concept-images' and owner = auth.uid())
  with check (bucket_id = 'product-concept-images' and owner = auth.uid());

create policy product_concept_images_owner_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'product-concept-images' and owner = auth.uid());

-- ── avatars ─────────────────────────────────────────────────────────
-- Left exactly as they are. `avatars` was already the one bucket scoped to
-- anything: <auth.uid()>/avatar.png, with writes gated on the folder being
-- your own id. That is narrower than company scoping and correct as it
-- stands.

-- demand_coverage_by_type_v errored for every authenticated user.
--
--   ERROR: 42501: permission denied for materialized view
--          sales_monthly_product_type_rollup_mv
--
-- The view is `security_invoker = true` and read two MATERIALIZED VIEWS
-- directly. Postgres does not apply RLS to a matview, so neither is granted
-- to `authenticated` -- and under security_invoker the caller needs the
-- privilege itself. So the view did not return fewer rows, it raised. Any
-- page or Ask SILO answer touching it failed outright.
--
-- The obvious fix is the wrong one. `grant select on
-- sales_monthly_product_type_rollup_mv to authenticated` would make the
-- error go away and hand every authenticated user EVERY COMPANY'S monthly
-- sales, because there is no RLS on a matview to stop them querying it
-- directly. That is the trap this codebase already documents.
--
-- The house pattern is a wrapper view: `security_invoker = false` (so it
-- runs as the owner, which may read the matview) with the tenant filter
-- written into the wrapper. Both wrappers ALREADY EXIST and are already
-- granted -- `sales_monthly_product_type_rollup_v` and
-- `inventory_on_hand_current_v`. This view simply never used them.
--
-- Note what is deliberately NOT changed: the view stays
-- `security_invoker = true`. Flipping the whole thing to definer would have
-- fixed the error in one line and quietly widened PO visibility --
-- `po_headers_active_select` is `company AND (is_admin_user() OR created_by
-- = auth.uid())`, narrower than company alone, and a definer view would
-- bypass it. The units-on-order column would then have been visible to
-- people the PO table refuses. Keeping the view as invoker means the PO
-- branch still runs under the caller's own RLS; only the matview reads are
-- delegated, which is exactly as much bypass as the problem needs.
create or replace view public.demand_coverage_by_type_v as
with co as (
  select active_company_id() as id
),
bounds as (
  select date_trunc('month', current_date::timestamptz)::date as this_month_start
),
sold as (
  -- Wrapper, not the matview. It is security_invoker = false and carries the
  -- company filter itself, so there is no company predicate to repeat here
  -- (the wrapper does not even expose company_entity_id).
  select r.product_type,
         sum(r.units) filter (where r.month_start >= ((select this_month_start from bounds) - interval '1 year')) as units_12m,
         sum(r.units) filter (where r.month_start >= ((select this_month_start from bounds) - interval '3 mons')) as units_3m
    from sales_monthly_product_type_rollup_v r
   where nullif(r.product_type, '') is not null
     and r.month_start < (select this_month_start from bounds)
   group by r.product_type
),
onhand as (
  -- Same wrapper treatment. The company predicate is kept because this
  -- wrapper does expose the column, and a redundant tenant filter is cheap
  -- insurance against the wrapper ever being re-pointed.
  select i.product_type,
         sum(i.total_available_quantity) as on_hand
    from inventory_on_hand_current_v i, co
   where i.company_entity_id = co.id
     and nullif(i.product_type, '') is not null
   group by i.product_type
),
onorder as (
  -- Real tables with real RLS, read as the CALLER. Unchanged.
  select pl.product_type_snapshot as product_type,
         sum(pl.qty) filter (where h.status = any (array['Confirmed','Sent to Factory','In Production','In Transit'])) as on_order,
         sum(pl.qty) filter (where h.status = 'Draft') as on_order_draft
    from po_lines pl
    join po_headers h on h.id = pl.po_header_id, co
   where pl.company_entity_id = co.id
     and nullif(pl.product_type_snapshot, '') is not null
   group by pl.product_type_snapshot
),
types as (
  select product_type from sold
  union select product_type from onhand
  union select product_type from onorder
)
select t.product_type,
       s.product_type is not null  as has_sales_history,
       oh.product_type is not null as has_inventory,
       oo.product_type is not null as has_purchase_history,
       coalesce(oh.on_hand, 0)::numeric          as units_on_hand,
       coalesce(oo.on_order, 0)::numeric         as units_on_order,
       coalesce(oo.on_order_draft, 0)::numeric   as units_on_order_draft,
       (coalesce(oh.on_hand, 0) + coalesce(oo.on_order, 0))::numeric as units_available_committed,
       s.units_12m,
       s.units_3m,
       round(s.units_12m / 52.0, 1) as units_per_week_12m,
       round(s.units_3m / 13.0, 1)  as units_per_week_3m,
       case when s.units_12m > 0
            then round((coalesce(oh.on_hand, 0) + coalesce(oo.on_order, 0))::numeric / (s.units_12m / 52.0), 1)
       end as weeks_of_cover,
       case when s.units_12m > 0 and s.units_3m is not null
            then round((s.units_3m / 13.0 / (s.units_12m / 52.0) - 1) * 100, 1)
       end as momentum_pct
  from types t
  left join sold    s  on s.product_type  = t.product_type
  left join onhand  oh on oh.product_type = t.product_type
  left join onorder oo on oo.product_type = t.product_type;

alter view public.demand_coverage_by_type_v set (security_invoker = true);
grant select on public.demand_coverage_by_type_v to authenticated;

comment on view public.demand_coverage_by_type_v is
  'Per product type: does sales history / inventory / purchase history exist at all, plus weeks of cover and 3m-vs-12m momentum. The cheap "do we have the data to answer this" pre-check. Reads the sales and inventory MATVIEW WRAPPERS (security_invoker = false, tenant filter inside) rather than the matviews themselves -- a matview has no RLS and is not granted to authenticated, so reading one directly from a security_invoker view raises 42501 rather than returning fewer rows. The PO branch reads po_lines/po_headers as the caller on purpose: po_headers RLS is narrower than company, and a definer view would widen it.';

-- Logistics report definitions, seeded as `system` (global,
-- company_entity_id null). Safe because every one reads a
-- security_invoker view -- verified before writing these: all six sources
-- (demand_coverage_by_type_v, inventory_workboard_v, v_po_incoming_summary,
-- v_po_incoming_lines, v_po_header_summary, sales_by_product_title_daily_v)
-- are security_invoker = true, so one definition scopes itself per tenant.
-- A `system` report reading a MATERIALIZED view would hand every tenant's
-- rows to every tenant, since Postgres does not enforce RLS on a matview.

insert into public.silo_chat_saved_reports
  (id, source, company_entity_id, created_by, title, description,
   question, answer, queries_run, visibility, columns_metadata, parameters)
values

-- ── 1. Headline: what we hold and what is coming ────────────────────
('c1000000-0000-4000-a000-000000000001','system',null,null,
 'Logistics · Inventory and on order',
 'Units on hand, units on purchase order, and weeks of cover across all merchandise.',
 null,null,
 array[$q$
select sum(units_on_hand)   as units_on_hand,
       sum(units_on_order)  as units_on_order,
       round(sum(units_on_hand + units_on_order)
             / nullif(sum(units_per_week_12m), 0), 1) as weeks_of_cover
  from demand_coverage_by_type_v
 where has_inventory and has_purchase_history
$q$],
 'company',
 '{"units_on_hand":{"semantic":"count"},"units_on_order":{"semantic":"count"},
   "weeks_of_cover":{"semantic":"number","label":"Weeks Of Cover"}}'::jsonb,
 null),

-- ── 2. Overdue POs. The most actionable thing on the board. ─────────
('c1000000-0000-4000-a000-000000000002','system',null,null,
 'Logistics · Purchase orders past their arrival date',
 'Open POs whose expected arrival has passed and which have not been received.',
 null,null,
 array[$q$
select po_name,
       factory_name,
       status,
       expected_arrival_date,
       (current_date - expected_arrival_date) as days_late,
       total_units,
       style_count
  from v_po_incoming_summary
 where status in ('Confirmed','Sent to Factory','In Production','In Transit')
   and expected_arrival_date is not null
   and expected_arrival_date < current_date
 order by expected_arrival_date asc
$q$],
 'company',
 '{"po_name":{"semantic":"category","label":"PO"},"factory_name":{"semantic":"category","label":"Factory"},
   "status":{"semantic":"category"},"expected_arrival_date":{"semantic":"date","label":"Expected"},
   "days_late":{"semantic":"count","label":"Days Late"},"total_units":{"semantic":"count","label":"Units"},
   "style_count":{"semantic":"count","label":"Styles"}}'::jsonb,
 null),

-- ── 3. Incoming pipeline by month ───────────────────────────────────
('c1000000-0000-4000-a000-000000000003','system',null,null,
 'Logistics · Units arriving by month',
 'Units on open purchase orders, grouped by expected arrival month.',
 null,null,
 array[$q$
select date_trunc('month', expected_arrival_date)::date as arrival_month,
       sum(total_units)          as units_arriving,
       count(*)                  as purchase_orders
  from v_po_incoming_summary
 where status in ('Confirmed','Sent to Factory','In Production','In Transit')
   and expected_arrival_date is not null
 group by 1
 order by 1
$q$],
 'company',
 '{"arrival_month":{"semantic":"date","label":"Arrival Month"},
   "units_arriving":{"semantic":"count","label":"Units Arriving"},
   "purchase_orders":{"semantic":"count","label":"Purchase Orders"}}'::jsonb,
 null),

-- ── 4. Where the open buy sits ──────────────────────────────────────
('c1000000-0000-4000-a000-000000000004','system',null,null,
 'Logistics · Open units by factory',
 'Units on open purchase orders by factory, largest first.',
 null,null,
 array[$q$
select factory_name,
       sum(total_units)  as units_open,
       count(*)          as purchase_orders,
       min(expected_arrival_date) as next_arrival
  from v_po_incoming_summary
 where status in ('Confirmed','Sent to Factory','In Production','In Transit')
   and factory_name is not null
 group by 1
 order by 2 desc
$q$],
 'company',
 '{"factory_name":{"semantic":"category","label":"Factory"},
   "units_open":{"semantic":"count","label":"Units Open"},
   "purchase_orders":{"semantic":"count","label":"Purchase Orders"},
   "next_arrival":{"semantic":"date","label":"Next Arrival"}}'::jsonb,
 null),

-- ── 5. Cover and momentum, the buying picture ───────────────────────
('c1000000-0000-4000-a000-000000000005','system',null,null,
 'Logistics · Cover and momentum by product type',
 'Weeks of cover against 3-month vs 12-month momentum, for merchandise only.',
 null,null,
 array[$q$
select product_type,
       units_on_hand,
       units_on_order,
       units_per_week_12m,
       weeks_of_cover,
       momentum_pct
  from demand_coverage_by_type_v
 where has_inventory and has_purchase_history
   and units_12m >= 500
 order by units_per_week_12m desc nulls last
$q$],
 'company',
 '{"product_type":{"semantic":"category","label":"Product Type"},
   "units_on_hand":{"semantic":"count","label":"On Hand"},
   "units_on_order":{"semantic":"count","label":"On Order"},
   "units_per_week_12m":{"semantic":"number","label":"Units Per Week (12m)"},
   "weeks_of_cover":{"semantic":"number","label":"Weeks Of Cover"},
   "momentum_pct":{"semantic":"percent","label":"Momentum"}}'::jsonb,
 null),

-- ── 6. Running thin (parameterised threshold) ───────────────────────
('c1000000-0000-4000-a000-000000000006','system',null,null,
 'Logistics · Running thin',
 'Merchandise types with fewer weeks of cover than the threshold. Empty is a good answer.',
 null,null,
 array[$q$
select product_type,
       units_on_hand,
       units_on_order,
       units_per_week_12m,
       weeks_of_cover,
       momentum_pct
  from demand_coverage_by_type_v
 where has_inventory and has_purchase_history
   and units_12m >= 500
   and weeks_of_cover is not null
   and weeks_of_cover < {{cover_weeks}}
 order by weeks_of_cover asc
$q$],
 'company',
 '{"product_type":{"semantic":"category","label":"Product Type"},
   "units_on_hand":{"semantic":"count","label":"On Hand"},
   "units_on_order":{"semantic":"count","label":"On Order"},
   "units_per_week_12m":{"semantic":"number","label":"Units Per Week (12m)"},
   "weeks_of_cover":{"semantic":"number","label":"Weeks Of Cover"},
   "momentum_pct":{"semantic":"percent","label":"Momentum"}}'::jsonb,
 '[{"key":"cover_weeks","type":"number","label":"Cover under (weeks)","default":26}]'::jsonb),

-- ── 7. Overstocked and slowing ──────────────────────────────────────
('c1000000-0000-4000-a000-000000000007','system',null,null,
 'Logistics · Overstocked and slowing',
 'Merchandise types carrying more than a year of cover while demand is falling.',
 null,null,
 array[$q$
select product_type,
       units_on_hand,
       units_on_order,
       weeks_of_cover,
       momentum_pct,
       units_per_week_12m
  from demand_coverage_by_type_v
 where has_inventory and has_purchase_history
   and units_12m >= 500
   and weeks_of_cover >= 52
   and momentum_pct < 0
 order by weeks_of_cover desc
$q$],
 'company',
 '{"product_type":{"semantic":"category","label":"Product Type"},
   "units_on_hand":{"semantic":"count","label":"On Hand"},
   "units_on_order":{"semantic":"count","label":"On Order"},
   "weeks_of_cover":{"semantic":"number","label":"Weeks Of Cover"},
   "momentum_pct":{"semantic":"percent","label":"Momentum"},
   "units_per_week_12m":{"semantic":"number","label":"Units Per Week (12m)"}}'::jsonb,
 null),

-- ── 8. Dead stock, velocity-VERIFIED only ───────────────────────────
-- The velocity_matched filter is not optional. 26,966 of 66,659 workboard
-- rows carry velocity_matched = false, where every qty column is a
-- coalesce(...,0) artefact meaning "unknown", not "none". Ranking dead
-- stock without this filter is exactly the bug that put Shopify's #2 and
-- #4 best sellers on a dead-stock list for an exec.
('c1000000-0000-4000-a000-000000000008','system',null,null,
 'Logistics · Dead stock (velocity-verified)',
 'Stocked products with no units sold in 30 days. Only rows whose sales velocity actually matched.',
 null,null,
 array[$q$
select product_title,
       product_type,
       sum(total_available_quantity)                as on_hand,
       round(sum(total_available_inventory_value))  as value_at_retail,
       max(last_sold_date)                          as last_sold
  from inventory_workboard_v
 where velocity_matched
   and total_available_quantity > 0
   and product_type is not null
   and product_type not in ('Package Protection','Bundles & Multi-Packs','Uncategorized','custom_sale')
 group by 1, 2
having sum(sold_30) = 0
   and sum(total_available_quantity) >= {{min_units}}
 order by 4 desc nulls last
$q$],
 'company',
 '{"product_title":{"semantic":"category","label":"Product"},
   "product_type":{"semantic":"category","label":"Product Type"},
   "on_hand":{"semantic":"count","label":"On Hand"},
   "value_at_retail":{"semantic":"currency","label":"Value At Retail"},
   "last_sold":{"semantic":"date","label":"Last Sold"}}'::jsonb,
 '[{"key":"min_units","type":"number","label":"At least (units on hand)","default":200}]'::jsonb),

-- ── 9. Sell-through by product type ─────────────────────────────────
('c1000000-0000-4000-a000-000000000009','system',null,null,
 'Logistics · Sell-through by product type',
 'Units sold in the last 3 months against units still on hand.',
 null,null,
 array[$q$
select product_type,
       units_3m                as units_sold_3m,
       units_on_hand,
       round(units_3m / nullif(units_3m + units_on_hand, 0) * 100, 1) as sell_through_pct
  from demand_coverage_by_type_v
 where has_inventory and has_purchase_history
   and units_12m >= 500
 order by units_3m desc nulls last
$q$],
 'company',
 '{"product_type":{"semantic":"category","label":"Product Type"},
   "units_sold_3m":{"semantic":"count","label":"Units Sold (3m)"},
   "units_on_hand":{"semantic":"count","label":"On Hand"},
   "sell_through_pct":{"semantic":"percent","label":"Sell-Through"}}'::jsonb,
 null),

-- ── 10. What is actually moving ─────────────────────────────────────
-- 'x-redo' is Package Protection, the Redo checkout line item, not
-- merchandise -- it outsells real products and would take the top row.
('c1000000-0000-4000-a000-00000000000a','system',null,null,
 'Logistics · Top products by units sold',
 'Best-selling products over the chosen window, by units.',
 null,null,
 array[$q$
select product_title,
       product_type,
       sum(units_sold) as units_sold,
       sum(net_sales)  as net_sales,
       count(distinct day_date) as days_with_sales
  from sales_by_product_title_daily_v
 where day_date >= {{date_from}}
   and product_title is not null
   and product_title <> 'x-redo'
 group by 1, 2
 order by 3 desc
$q$],
 'company',
 '{"product_title":{"semantic":"category","label":"Product"},
   "product_type":{"semantic":"category","label":"Product Type"},
   "units_sold":{"semantic":"count","label":"Units Sold"},
   "net_sales":{"semantic":"currency","label":"Net Sales"},
   "days_with_sales":{"semantic":"count","label":"Days With Sales"}}'::jsonb,
 '[{"key":"date_from","type":"date","label":"Since","default":"today-29d"}]'::jsonb)

on conflict (id) do update set
  title = excluded.title, description = excluded.description,
  queries_run = excluded.queries_run, columns_metadata = excluded.columns_metadata,
  parameters = excluded.parameters, updated_at = now();

-- The Logistics dashboard: purchase orders, inventory cover, sell-through.
--
-- Seeded rather than clicked together so the board is reproducible and its
-- reasoning is reviewable. The reports live in 20260904160000.
--
-- Layout note: the board is built around what the DATA actually says, not a
-- generic template. Nothing at Baseballism is running thin -- cover is 27-43
-- weeks across every merchandise type -- so a "reorder now" board would have
-- been empty theatre. What the data does say is that 24 open POs are past
-- their expected arrival (one by 62 days) and that some lines carry years of
-- cover, so the board leads with overdue POs and overstock.
insert into public.dashboards
  (id, company_entity_id, created_by, name, description, visibility, filter_state)
values ('da5b0a2d-0000-4000-a000-00000000000c',
        '3bd934c9-4cdd-429b-9076-f8f6b45d4eb7',
        '69bd02b7-c711-4d4d-a03b-15d3e88d1932',
        'Logistics',
        'Purchase orders, inventory cover and sell-through.',
        'company',
        '{"cover_weeks":26,"min_units":200,"date_from":"today-29d"}'::jsonb)
on conflict (id) do update set
  name = excluded.name, description = excluded.description,
  visibility = excluded.visibility, filter_state = excluded.filter_state;

-- Widgets. Two visual_config decisions worth keeping, both found by looking
-- at the rendered board rather than by reading the config:
--
--  * The overdue-PO tile carries NO totals. Totals sum every currency/count/
--    number column, which is right far more often than not -- but the tile
--    printed "TOTAL ... 361" under Days Late, and 361 days late across eight
--    POs is a number that does not exist. The one useful total (units late)
--    was not worth printing a meaningless one beside it.
--  * The top-products tile carries no totals either, for a different reason:
--    1,505 products sold in the window and chat_run_readonly_query caps at
--    500 rows, so any total would be of whichever rows survived the cap.
--
--    Dead stock KEEPS its total: 48 rows is the whole answer, so the sum is
--    the real value sitting still ($250,184 at retail).

insert into public.dashboard_widgets
  (id, dashboard_id, company_entity_id, created_by, report_id, query_index,
   title, visual_type, visual_config, layout, sort_order)
values
('c2000000-0000-4000-a000-000000000001','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 null,0,'Needs a decision','section',
 '{"note": "Overdue POs and cover that has drifted. Everything below this line is current state, not a period."}'::jsonb,'{"h": 1, "w": 12, "x": 0, "y": 0}'::jsonb,0),
('c2000000-0000-4000-a000-000000000002','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000001',0,'Units on hand','kpi',
 '{"y_field": "units_on_hand", "abbreviate": true}'::jsonb,'{"h": 2, "w": 3, "x": 0, "y": 1}'::jsonb,1),
('c2000000-0000-4000-a000-000000000003','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000001',0,'Units on order','kpi',
 '{"y_field": "units_on_order", "abbreviate": true}'::jsonb,'{"h": 2, "w": 3, "x": 3, "y": 1}'::jsonb,2),
('c2000000-0000-4000-a000-000000000004','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000001',0,'Weeks of cover','kpi',
 '{"y_field": "weeks_of_cover"}'::jsonb,'{"h": 2, "w": 3, "x": 6, "y": 1}'::jsonb,3),
('c2000000-0000-4000-a000-000000000005','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000006',0,'Running thin','table',
 '{"limit": 8}'::jsonb,'{"h": 2, "w": 3, "x": 9, "y": 1}'::jsonb,4),
('c2000000-0000-4000-a000-000000000006','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000002',0,'Purchase orders past their arrival date','table',
 '{"limit": 12, "columns": ["po_name", "factory_name", "status", "expected_arrival_date", "days_late", "total_units"]}'::jsonb,'{"h": 4, "w": 12, "x": 0, "y": 3}'::jsonb,5),
('c2000000-0000-4000-a000-000000000007','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 null,0,'Incoming','section',
 '{}'::jsonb,'{"h": 1, "w": 12, "x": 0, "y": 7}'::jsonb,6),
('c2000000-0000-4000-a000-000000000008','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000003',0,'Units arriving by month','bar',
 '{"sort": "none", "x_field": "arrival_month", "y_field": "units_arriving", "show_values": true}'::jsonb,'{"h": 4, "w": 7, "x": 0, "y": 8}'::jsonb,7),
('c2000000-0000-4000-a000-000000000009','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000004',0,'Open units by factory','table',
 '{"limit": 10}'::jsonb,'{"h": 4, "w": 5, "x": 7, "y": 8}'::jsonb,8),
('c2000000-0000-4000-a000-00000000000a','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 null,0,'Cover and sell-through','section',
 '{}'::jsonb,'{"h": 1, "w": 12, "x": 0, "y": 12}'::jsonb,9),
('c2000000-0000-4000-a000-00000000000b','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000005',0,'Cover and momentum by product type','table',
 '{"limit": 14}'::jsonb,'{"h": 5, "w": 7, "x": 0, "y": 13}'::jsonb,10),
('c2000000-0000-4000-a000-00000000000c','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000009',0,'Sell-through by product type','bar',
 '{"sort": "desc", "limit": 10, "x_field": "product_type", "y_field": "sell_through_pct"}'::jsonb,'{"h": 5, "w": 5, "x": 7, "y": 13}'::jsonb,11),
('c2000000-0000-4000-a000-00000000000d','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000007',0,'Overstocked and slowing','table',
 '{"limit": 10}'::jsonb,'{"h": 4, "w": 6, "x": 0, "y": 18}'::jsonb,12),
('c2000000-0000-4000-a000-00000000000e','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000008',0,'Dead stock (velocity-verified)','table',
 '{"limit": 10, "totals": "row"}'::jsonb,'{"h": 4, "w": 6, "x": 6, "y": 18}'::jsonb,13),
('c2000000-0000-4000-a000-00000000000f','da5b0a2d-0000-4000-a000-00000000000c','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-00000000000a',0,'Top products by units sold','table',
 '{"limit": 12}'::jsonb,'{"h": 4, "w": 12, "x": 0, "y": 22}'::jsonb,14)
on conflict (id) do update set
  report_id = excluded.report_id, query_index = excluded.query_index,
  title = excluded.title, visual_type = excluded.visual_type,
  visual_config = excluded.visual_config, layout = excluded.layout,
  sort_order = excluded.sort_order;

-- chat_run_readonly_query scrambled every result's COLUMN ORDER.
--
-- It aggregated with jsonb_agg, and jsonb does not preserve object key
-- order -- it stores keys sorted by (length, then bytewise). So a report
-- selecting product_title, product_type, units_sold, net_sales,
-- days_with_sales came back as net_sales, units_sold, product_type,
-- product_title, days_with_sales, and EVERY table tile in /v3/ rendered its
-- columns in that order. Measured side by side on one row:
--
--   jsonb_agg -> {"net_sales":..,"units_sold":..,"product_type":..,
--                 "product_title":..,"days_with_sales":..}
--   json_agg  -> {"product_title":..,"product_type":..,"units_sold":..,
--                 "net_sales":..,"days_with_sales":..}
--
-- json preserves the select list exactly; jsonb cannot at any cost, because
-- key order is not part of the jsonb data model. So the return type changes
-- to json, which is why this is a drop-and-create rather than a replace.
--
-- Nothing downstream cares: every caller (the silo-chat edge function, Ask
-- SILO's refresh button, the v3 dashboard renderer, the report builder)
-- consumes the result as a JSON array over the wire, where json and jsonb
-- are indistinguishable.
--
-- This is why v3's README claimed column order comes from the query while
-- the rendered board disagreed: the renderer was faithful, the transport
-- was not.
drop function if exists public.chat_run_readonly_query(text);

create function public.chat_run_readonly_query(query text)
returns json
language plpgsql
set search_path to 'public'
as $function$
declare
  result  json;
  trimmed text;
begin
  trimmed := btrim(
    regexp_replace(query, '^(\s+|--[^\n]*(\n|$)|/\*.*?\*/)+', ''),
    E' \t\r\n'
  );

  if right(trimmed, 1) = ';' then
    trimmed := btrim(left(trimmed, length(trimmed) - 1), E' \t\r\n');
  end if;

  if trimmed !~* '^(select|with)\s' then
    raise exception
      'Only a single SELECT or WITH (read-only) statement is allowed (parsed statement began: %)',
      left(coalesce(nullif(trimmed, ''), '<empty>'), 40);
  end if;

  if trimmed ~ ';' then
    raise exception 'Statement must not contain a semicolon (single statement only)';
  end if;

  -- 10s -> 30s: a representative size-curve query measured 7.4s cold,
  -- 74% of the old budget, so phase-2 grounding queries were timing out
  -- and being recorded as unknowns.
  set local statement_timeout = '30s';

  -- json_agg, NOT jsonb_agg. See the header: jsonb sorts object keys and
  -- destroys the select-list order every table visual depends on.
  execute format(
    'select coalesce(json_agg(t), ''[]''::json) from (select * from (%s) user_query limit 500) t',
    trimmed
  ) into result;

  return result;
end;
$function$;

revoke all on function public.chat_run_readonly_query(text) from public;
grant execute on function public.chat_run_readonly_query(text) to authenticated;

comment on function public.chat_run_readonly_query(text) is
  'The shared read-only reporting engine: single SELECT/WITH, no semicolon, 500-row cap, 30s statement timeout, SECURITY INVOKER so every read is scoped by the caller''s own RLS. Returns json (NOT jsonb) deliberately -- jsonb stores object keys sorted by length then bytewise, which silently reordered every result''s columns and broke column order in every v3 table visual until 20260904200000.';

-- Seven tiles on the Logistics board read demand_coverage_by_type_v, and
-- every one re-scanned 66,539 inventory rows and 11,913 sales rows. Serially
-- that measured 787ms each and looked fine. Fired together by a dashboard
-- they contend, and every one hit the 30s statement timeout -- the board
-- rendered seven red tiles.
--
-- Testing a dashboard query serially does not test a dashboard.
--
-- Only the SALES and INVENTORY branches are materialised. The PURCHASE ORDER
-- branch deliberately stays live in the view: po_headers RLS is narrower
-- than company (is_admin_user() OR created_by = auth.uid()) and a matview is
-- built as the owner with RLS bypassed, so baking POs in here would hand
-- units-on-order to users the PO table refuses. It is also cheap.
--
-- ~250 rows across all companies, against ~78k scanned before. Measured
-- after: the wrapper reads in 3ms.
drop materialized view if exists public.demand_coverage_base_mv cascade;

create materialized view public.demand_coverage_base_mv as
with bounds as (
  select date_trunc('month', current_date::timestamptz)::date as this_month_start
),
sold as (
  select r.company_entity_id, r.product_type,
         sum(r.units) filter (where r.month_start >= ((select this_month_start from bounds) - interval '1 year')) as units_12m,
         sum(r.units) filter (where r.month_start >= ((select this_month_start from bounds) - interval '3 mons')) as units_3m
    from public.sales_monthly_product_type_rollup_mv r
   where nullif(r.product_type, '') is not null
     and r.month_start < (select this_month_start from bounds)
   group by 1, 2
),
onhand as (
  select i.company_entity_id, i.product_type,
         sum(i.total_available_quantity) as on_hand
    from public.inventory_on_hand_current_mv i
   where nullif(i.product_type, '') is not null
   group by 1, 2
)
select coalesce(s.company_entity_id, o.company_entity_id) as company_entity_id,
       coalesce(s.product_type, o.product_type)           as product_type,
       s.units_12m, s.units_3m, o.on_hand,
       s.company_entity_id is not null as has_sales_history,
       o.company_entity_id is not null as has_inventory
  from sold s
  full join onhand o
    on o.company_entity_id = s.company_entity_id and o.product_type = s.product_type;

-- Required for REFRESH ... CONCURRENTLY, which keeps the board readable
-- while the nightly sync runs.
create unique index if not exists demand_coverage_base_mv_uq
  on public.demand_coverage_base_mv (company_entity_id, product_type);

revoke all on public.demand_coverage_base_mv from anon, authenticated;

-- Access is through this wrapper only: security_invoker = false so it may
-- read the matview, with the tenant filter written inside.
create or replace view public.demand_coverage_base_v as
  select * from public.demand_coverage_base_mv
   where company_entity_id = active_company_id();

alter view public.demand_coverage_base_v set (security_invoker = false);
grant select on public.demand_coverage_base_v to authenticated;

create or replace function public.refresh_demand_coverage_base_mv()
returns void
language plpgsql
security definer
set search_path to 'public'
set statement_timeout to '300s'
as $$
begin
  begin
    refresh materialized view concurrently public.demand_coverage_base_mv;
  exception when others then
    refresh materialized view public.demand_coverage_base_mv;
  end;
end;
$$;

comment on materialized view public.demand_coverage_base_mv is
  'Sales-and-inventory half of demand coverage, per company per product type (~250 rows). Exists because seven Logistics tiles each re-scanned 66k inventory rows and, fired together by a dashboard, all hit the 30s statement timeout. Purchase orders are deliberately NOT here: po_headers RLS is narrower than company and a matview bypasses RLS, so baking POs in would widen units-on-order. Read through demand_coverage_base_v, never directly -- no RLS on a matview. Refreshed by refresh_demand_coverage_base_mv() at the end of the Shopify sync, after the two matviews it reads.';

-- is_admin_user() cost 50x what it should, in 47 policies across 31 tables.
--
-- Measured, same session, same call count:
--   is_admin_user()     x176  -> 755 ms   (STABLE, SECURITY INVOKER)
--   active_company_id() x176  ->  15 ms   (STABLE, SECURITY DEFINER)
--
-- The difference is not the query -- both read one row of public.profiles by
-- primary key. It is that is_admin_user() ran as the CALLER, so every call
-- evaluated profiles' three SELECT policies, two of which call further
-- functions (is_owner_admin(), current_user_can_manage_payment_requests())
-- that query profiles again.
--
-- Found because seven Logistics dashboard tiles timed out. The tiles were
-- innocent: po_headers RLS is `company AND (is_admin_user() OR created_by =
-- auth.uid())`, so reading 176 PO headers cost 679ms of policy evaluation,
-- and seven concurrent tiles turned that into chat_run_readonly_query's 30s
-- statement timeout. Every PO, mailroom, payment-request, products and
-- inventory page in SILO has been paying this.
--
-- SECURITY DEFINER CANNOT CHANGE THE ANSWER HERE, which is the only reason
-- it is safe to do this to an authorization function. It reads exactly two
-- things, both of them the caller's OWN rows:
--     public.profiles           where p.id = auth.uid()
--     public.entity_memberships where em.user_id = p.id
-- and both tables carry a PERMISSIVE own-row SELECT policy
-- (profiles_select_own: auth.uid() = id; memberships_select_own:
-- user_id = auth.uid()), so those rows were always visible to the caller
-- anyway. DEFINER removes the cost of proving it, not the check itself.
--
-- If anything the invoker version was the riskier one: had profiles RLS ever
-- stopped returning the caller's own row, this would have silently answered
-- FALSE and locked admins out of 31 tables.
--
-- VERIFIED rather than argued: is_admin_user() was evaluated as all 34 real
-- users before and after the change -- 32 admins, 2 non-admins, ZERO
-- differences. Whole Logistics board went 6,496ms -> 986ms.
create or replace function public.is_admin_user()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p.active_company_id
    where p.id = auth.uid()
      and p.is_active = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin')
            else p.role::text in ('owner','admin')
          end
  );
$function$;

comment on function public.is_admin_user() is
  'Is the caller an admin of their active company (membership owner_admin/admin, falling back to profile role owner/admin when they have no membership row). SECURITY DEFINER for COST, not reach: it reads only the caller''s own profiles and entity_memberships rows, both of which carry permissive own-row SELECT policies, so the answer is identical either way -- but as INVOKER each call re-evaluated profiles'' three policies (two of which call functions that query profiles again), measured at 755ms per 176 calls against 15ms for the DEFINER equivalent. It sits in 47 policies across 31 tables.';

-- Point demand_coverage_by_type_v at the materialised base (20260904210000).
-- The PO branch stays live and stays under the CALLER's RLS -- see that
-- migration's header for why it must not be materialised.
create or replace view public.demand_coverage_by_type_v as
with co as (
  select active_company_id() as id
),
base as (
  select product_type, units_12m, units_3m, on_hand, has_sales_history, has_inventory
    from public.demand_coverage_base_v
),
onorder as (
  select pl.product_type_snapshot as product_type,
         sum(pl.qty) filter (where h.status = any (array['Confirmed','Sent to Factory','In Production','In Transit'])) as on_order,
         sum(pl.qty) filter (where h.status = 'Draft') as on_order_draft
    from po_lines pl
    join po_headers h on h.id = pl.po_header_id, co
   where pl.company_entity_id = co.id
     and nullif(pl.product_type_snapshot, '') is not null
   group by pl.product_type_snapshot
),
types as (
  select product_type from base
  union select product_type from onorder
)
select t.product_type,
       coalesce(b.has_sales_history, false) as has_sales_history,
       coalesce(b.has_inventory, false)     as has_inventory,
       oo.product_type is not null          as has_purchase_history,
       coalesce(b.on_hand, 0)::numeric               as units_on_hand,
       coalesce(oo.on_order, 0)::numeric             as units_on_order,
       coalesce(oo.on_order_draft, 0)::numeric       as units_on_order_draft,
       (coalesce(b.on_hand, 0) + coalesce(oo.on_order, 0))::numeric as units_available_committed,
       b.units_12m,
       b.units_3m,
       round(b.units_12m / 52.0, 1) as units_per_week_12m,
       round(b.units_3m / 13.0, 1)  as units_per_week_3m,
       case when b.units_12m > 0
            then round((coalesce(b.on_hand, 0) + coalesce(oo.on_order, 0))::numeric / (b.units_12m / 52.0), 1)
       end as weeks_of_cover,
       case when b.units_12m > 0 and b.units_3m is not null
            then round((b.units_3m / 13.0 / (b.units_12m / 52.0) - 1) * 100, 1)
       end as momentum_pct
  from types t
  left join base    b  on b.product_type  = t.product_type
  left join onorder oo on oo.product_type = t.product_type;

alter view public.demand_coverage_by_type_v set (security_invoker = true);
grant select on public.demand_coverage_by_type_v to authenticated;

comment on view public.demand_coverage_by_type_v is
  'Per product type: whether sales history / inventory / purchase history exist, plus weeks of cover and 3m-vs-12m momentum. Sales and inventory come from demand_coverage_base_v (a matview wrapper, refreshed nightly); purchase orders are read LIVE under the caller''s own RLS because po_headers is narrower than company and must not be materialised. Stays security_invoker for the same reason.';

-- Ownership report definitions.
--
-- Built from the questions Jon Loomis actually asked Ask SILO -- he
-- requested a "chief of staff style report" twice, and every version wanted
-- the same things: yesterday / last 7 days / MTD measured against the same
-- period a year ago, the channel mix, paid media efficiency, and what is
-- launching next. Those questions were right; the ad-hoc SQL behind them was
-- not reusable, so this is a rebuild rather than a save of his transcripts.
--
-- Three traps found while verifying rather than trusting:
--
--  1. sales_by_day carries ONE ROW PER SKU PER DAY, and each row repeats the
--     order count. Summing total_orders gives 9,995 for a day that had 2,298
--     real orders -- a 4.3x overcount that would print AOV as $27 instead of
--     $116. Order counts come from shopify_orders_v (one row per order).
--
--  2. GA4 is in marketing_kpis_daily with ZERO spend and 517,970
--     "conversions" over 28 days, because it is analytics, not an ad
--     platform. Left in, it makes cost-per-conversion look like $0.75 and
--     ROAS meaningless. Every paid-media report here excludes it, which is
--     also exactly what v_marketing_mer_daily does internally.
--
--  3. Today is always a PARTIAL day -- the sync runs each morning, so
--     current_date holds a few hours of sales. Every period anchors to
--     current_date - 1. A board that silently included today would show a
--     collapse every morning.
insert into public.silo_chat_saved_reports
  (id, source, company_entity_id, created_by, title, description,
   question, answer, queries_run, visibility, columns_metadata, parameters)
values
('c3000000-0000-4000-a000-000000000001','system',null,null,
 'Ownership · Sales vs last year',
 'Yesterday, last 7 days, month to date and year to date, each against the same period a year ago.',
 null,null,
 array[$q$
-- AS MATERIALIZED is load-bearing, not style. Without it Postgres inlines
-- these CTEs and re-scans them once per period per lateral -- twelve scans
-- of twenty months of sales and orders. Measured: 14,949ms inlined,
-- 588ms materialised.
with asof as (select (current_date - 1) as d),
span as (select (date_trunc('year', (select d from asof))::date - interval '1 year')::date as from_d),
daily as materialized (
  select day_date, sum(total_net_sales) as net_sales, sum(total_quantity_sold) as units,
         sum(total_refunds) as refunds
    from wow_sales_daily_type_v
   where day_date >= (select from_d from span) and day_date <= (select d from asof)
   group by 1
),
daily_orders as materialized (
  select o.shopify_processed_at::date as day_date, count(*) as orders
    from shopify_orders_v o
   where o.shopify_processed_at >= (select from_d from span)::timestamptz
     and o.shopify_processed_at <  ((select d from asof) + 1)::timestamptz
     and o.cancelled_at is null
   group by 1
),
periods as (
  select 'Yesterday' as period, 1 as ord, d as start_d, d as end_d from asof
  union all select 'Last 7 days',   2, d - 6, d from asof
  union all select 'Month to date', 3, date_trunc('month', d)::date, d from asof
  union all select 'Year to date',  4, date_trunc('year', d)::date, d from asof
)
select p.period,
       round(dc.net_sales)  as net_sales,
       round(dl.net_sales)  as net_sales_ly,
       round((dc.net_sales / nullif(dl.net_sales,0) - 1) * 100, 1) as vs_last_year,
       o.orders,
       round(dc.net_sales / nullif(o.orders,0), 2) as aov,
       dc.units::bigint     as units,
       round(dc.refunds)    as refunds
  from periods p
  left join lateral (select sum(net_sales) net_sales, sum(units) units, sum(refunds) refunds
                       from daily where day_date between p.start_d and p.end_d) dc on true
  left join lateral (select sum(net_sales) net_sales from daily
                      where day_date between (p.start_d - interval '1 year')::date
                                         and (p.end_d   - interval '1 year')::date) dl on true
  left join lateral (select sum(orders) orders from daily_orders
                      where day_date between p.start_d and p.end_d) o on true
 order by p.ord
$q$],
 'company',
 '{"period":{"semantic":"category","label":"Period"},"net_sales":{"semantic":"currency","label":"Net Sales"},
   "net_sales_ly":{"semantic":"currency","label":"Net Sales LY"},"vs_last_year":{"semantic":"percent","label":"vs Last Year"},
   "orders":{"semantic":"count"},"aov":{"semantic":"currency","label":"AOV"},
   "units":{"semantic":"count"},"refunds":{"semantic":"currency"}}'::jsonb,
 null),

('c3000000-0000-4000-a000-000000000002','system',null,null,
 'Ownership · Net sales by day',
 'Daily net sales across every channel. Today is excluded — it is always a partial day.',
 null,null,
 array[$q$
select day_date,
       round(sum(total_net_sales)) as net_sales,
       sum(total_quantity_sold)    as units
  from sales_by_day_verification_v
 where day_date >= {{date_from}}
   and day_date <= current_date - 1
 group by 1
 order by 1
$q$],
 'company',
 '{"day_date":{"semantic":"date","label":"Day"},"net_sales":{"semantic":"currency","label":"Net Sales"},
   "units":{"semantic":"count"}}'::jsonb,
 '[{"key":"date_from","type":"date","label":"Since","default":"today-90d"}]'::jsonb),

('c3000000-0000-4000-a000-000000000003','system',null,null,
 'Ownership · Sales by channel',
 'Orders and revenue by Shopify sales channel, using the admin-maintained channel names.',
 null,null,
 array[$q$
select resolved_channel_name       as channel,
       count(*)                    as orders,
       round(sum(total_price))     as revenue,
       round(avg(total_price), 2)  as aov
  from shopify_orders_v
 where shopify_processed_at >= {{date_from}}::timestamptz
   and shopify_processed_at <  current_date::timestamptz
   and cancelled_at is null
 group by 1
 order by 3 desc
$q$],
 'company',
 '{"channel":{"semantic":"category"},"orders":{"semantic":"count"},
   "revenue":{"semantic":"currency"},"aov":{"semantic":"currency","label":"AOV"}}'::jsonb,
 '[{"key":"date_from","type":"date","label":"Since","default":"today-28d"}]'::jsonb),

('c3000000-0000-4000-a000-000000000004','system',null,null,
 'Ownership · Paid media by platform',
 'Spend, platform-claimed return and cost per claimed conversion. Analytics-only sources are excluded.',
 null,null,
 array[$q$
select platform,
       round(sum(spend))                                      as spend,
       round(sum(conversion_value))                           as platform_claimed_value,
       round(sum(conversion_value) / nullif(sum(spend),0), 2) as claimed_roas,
       round(sum(conversions))                                as claimed_conversions,
       round(sum(spend) / nullif(sum(conversions),0), 2)      as cost_per_conversion,
       sum(clicks)                                            as clicks
  from marketing_kpis_daily
 where day_date >= {{date_from}}
   and day_date <= current_date - 1
   and spend > 0
 group by 1
 order by 2 desc
$q$],
 'company',
 '{"platform":{"semantic":"category"},"spend":{"semantic":"currency"},
   "platform_claimed_value":{"semantic":"currency","label":"Platform Claimed Value"},
   "claimed_roas":{"semantic":"number","label":"Claimed ROAS"},
   "claimed_conversions":{"semantic":"count","label":"Claimed Conversions"},
   "cost_per_conversion":{"semantic":"currency","label":"Cost Per Conversion"},
   "clicks":{"semantic":"count"}}'::jsonb,
 '[{"key":"date_from","type":"date","label":"Since","default":"today-28d"}]'::jsonb),

('c3000000-0000-4000-a000-000000000005','system',null,null,
 'Ownership · What the ad platforms claim vs what actually sold',
 'Platform-reported conversion value against real online net sales over the same days. The ratio is how much of a real dollar the platforms take credit for.',
 null,null,
 array[$q$
-- Rebuilt from the base tables rather than v_marketing_mer_daily: that view
-- aggregates ALL of sales_by_day (1.14M rows) inside a CTE with no date
-- bound, so an outer date filter cannot save it. Same definition, same
-- numbers (verified 375,589 / 924,778 / 1,133,188 over 28 days),
-- 5,622ms -> 501ms. ga4 is excluded exactly as the view does: it reports no
-- spend and half a million events, because it is analytics, not ad spend.
with spend as materialized (
  select day_date, sum(spend) as ad_spend, sum(conversion_value) as claimed
    from marketing_kpis_daily
   where platform <> 'ga4'
     and day_date >= {{date_from}} and day_date <= current_date - 1
   group by 1
),
online as materialized (
  select s.day_date, sum(s.total_net_sales) as online_net_sales
    from sales_by_day s
    join locations l
      on l.company_entity_id = s.company_entity_id
     and l.store_type = 'online'
     and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code,''), l.location_name)),
                      '[^a-z0-9]+','_','g'), '_'), '') = s.location_tag
   where s.day_date >= {{date_from}} and s.day_date <= current_date - 1
   group by 1
)
select round(sum(sp.ad_spend))                                        as ad_spend,
       round(sum(sp.claimed))                                         as platforms_claim,
       round(sum(o.online_net_sales))                                 as actually_sold_online,
       round(sum(sp.claimed) / nullif(sum(sp.ad_spend),0), 2)         as claimed_roas,
       round(sum(o.online_net_sales) / nullif(sum(sp.ad_spend),0), 2) as real_online_roas,
       round(sum(sp.claimed) / nullif(sum(o.online_net_sales),0), 2)  as claim_ratio
  from spend sp full join online o using (day_date)
$q$],
 'company',
 '{"ad_spend":{"semantic":"currency","label":"Ad Spend"},
   "platforms_claim":{"semantic":"currency","label":"Platforms Claim"},
   "actually_sold_online":{"semantic":"currency","label":"Actually Sold Online"},
   "claimed_roas":{"semantic":"number","label":"Claimed ROAS"},
   "real_online_roas":{"semantic":"number","label":"Real Online ROAS"},
   "claim_ratio":{"semantic":"number","label":"Claim Ratio"}}'::jsonb,
 '[{"key":"date_from","type":"date","label":"Since","default":"today-28d"}]'::jsonb),

('c3000000-0000-4000-a000-000000000006','system',null,null,
 'Ownership · Marketing efficiency by day',
 'Daily ad spend against online net sales, and the resulting MER.',
 null,null,
 array[$q$
-- Same rebuild as the claimed-vs-actual report: base tables with real date
-- bounds instead of v_marketing_mer_daily, which scans all of sales_by_day.
with spend as materialized (
  select day_date, sum(spend) as ad_spend
    from marketing_kpis_daily
   where platform <> 'ga4'
     and day_date >= {{date_from}} and day_date <= current_date - 1
   group by 1
),
online as materialized (
  select s.day_date, sum(s.total_net_sales) as online_net_sales
    from sales_by_day s
    join locations l
      on l.company_entity_id = s.company_entity_id
     and l.store_type = 'online'
     and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code,''), l.location_name)),
                      '[^a-z0-9]+','_','g'), '_'), '') = s.location_tag
   where s.day_date >= {{date_from}} and s.day_date <= current_date - 1
   group by 1
)
select coalesce(sp.day_date, o.day_date)                                  as day_date,
       round(coalesce(sp.ad_spend, 0))                                    as ad_spend,
       round(coalesce(o.online_net_sales, 0))                             as online_net_sales,
       round(coalesce(o.online_net_sales,0) / nullif(sp.ad_spend,0), 2)   as mer
  from spend sp full join online o using (day_date)
 order by 1
$q$],
 'company',
 '{"mer":{"semantic":"number","label":"MER"},"ad_spend":{"semantic":"currency","label":"Ad Spend"},
   "day_date":{"semantic":"date","label":"Day"},
   "online_net_sales":{"semantic":"currency","label":"Online Net Sales"}}'::jsonb,
 '[{"key":"date_from","type":"date","label":"Since","default":"today-28d"}]'::jsonb),

('c3000000-0000-4000-a000-000000000007','system',null,null,
 'Ownership · Upcoming launches',
 'Everything on the launch calendar from today forward.',
 null,null,
 array[$q$
select launch_date,
       title,
       coalesce(launch_type, '—')     as launch_type,
       expected_units,
       launch_readiness,
       (launch_date - current_date)   as days_away
  from launch_calendar
 where launch_date >= current_date
 order by launch_date
$q$],
 'company',
 '{"launch_date":{"semantic":"date","label":"Launch Date"},"title":{"semantic":"category","label":"Launch"},
   "launch_type":{"semantic":"category","label":"Type"},"expected_units":{"semantic":"count","label":"Expected Units"},
   "launch_readiness":{"semantic":"category","label":"Readiness"},
   "days_away":{"semantic":"count","label":"Days Away"}}'::jsonb,
 null)
on conflict (id) do update set
  title=excluded.title, description=excluded.description, queries_run=excluded.queries_run,
  columns_metadata=excluded.columns_metadata, parameters=excluded.parameters, updated_at=now();


-- The Ownership dashboard: how the business is tracking.
--
-- Three tiles reuse the Logistics report definitions rather than restating
-- them -- the inventory position belongs next to the sales picture, and one
-- definition means one place to correct it.
insert into public.dashboards
  (id, company_entity_id, created_by, name, description, visibility, filter_state)
values ('da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
        'Ownership',
        'How the business is tracking: sales against last year, channel mix, paid media, what is coming.',
        'company',
        '{"date_from":"today-28d"}'::jsonb)
on conflict (id) do update set
  name = excluded.name, description = excluded.description,
  visibility = excluded.visibility, filter_state = excluded.filter_state;

insert into public.dashboard_widgets
  (id, dashboard_id, company_entity_id, created_by, report_id, query_index,
   title, visual_type, visual_config, layout, sort_order)
values
('c4000000-0000-4000-a000-000000000001','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 null,0,'How we are tracking','section',
 '{"note": "Every period is measured against the same period a year ago. Today is never included — it is always a partial day."}'::jsonb,'{"h":1,"w":12,"x":0,"y":0}'::jsonb,0),
('c4000000-0000-4000-a000-000000000002','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c3000000-0000-4000-a000-000000000001',0,'Sales vs last year','table',
 '{"totals":"none"}'::jsonb,'{"h":4,"w":12,"x":0,"y":1}'::jsonb,1),
('c4000000-0000-4000-a000-000000000003','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c3000000-0000-4000-a000-000000000002',0,'Net sales by day','line',
 '{"x_field":"day_date","y_field":"net_sales","sort":"none","limit":0}'::jsonb,'{"h":4,"w":8,"x":0,"y":5}'::jsonb,2),
('c4000000-0000-4000-a000-000000000004','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c3000000-0000-4000-a000-000000000003',0,'Sales by channel','table',
 '{"limit":8}'::jsonb,'{"h":4,"w":4,"x":8,"y":5}'::jsonb,3),
('c4000000-0000-4000-a000-000000000005','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 null,0,'Paid media','section',
 '{"note": "Analytics-only platforms are excluded — GA4 reports no spend and half a million events."}'::jsonb,'{"h":1,"w":12,"x":0,"y":9}'::jsonb,4),
('c4000000-0000-4000-a000-000000000006','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c3000000-0000-4000-a000-000000000005',0,'Claimed vs actually sold','table',
 '{}'::jsonb,'{"h":3,"w":6,"x":0,"y":10}'::jsonb,5),
('c4000000-0000-4000-a000-000000000007','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c3000000-0000-4000-a000-000000000004',0,'Paid media by platform','table',
 '{"limit":8}'::jsonb,'{"h":3,"w":6,"x":6,"y":10}'::jsonb,6),
('c4000000-0000-4000-a000-000000000008','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c3000000-0000-4000-a000-000000000006',0,'Marketing efficiency by day','line',
 '{"x_field":"day_date","measures":["ad_spend","online_net_sales"],"y_field":"online_net_sales","sort":"none","limit":0}'::jsonb,'{"h":4,"w":12,"x":0,"y":13}'::jsonb,7),
('c4000000-0000-4000-a000-000000000009','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 null,0,'What is coming','section',
 '{"note": "Launches ahead, and the stock and purchase orders behind them. Detail lives on the Logistics board."}'::jsonb,'{"h":1,"w":12,"x":0,"y":17}'::jsonb,8),
('c4000000-0000-4000-a000-00000000000a','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c3000000-0000-4000-a000-000000000007',0,'Upcoming launches','table',
 '{"limit":10}'::jsonb,'{"h":4,"w":7,"x":0,"y":18}'::jsonb,9),
('c4000000-0000-4000-a000-00000000000b','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000001',0,'Units on hand','kpi',
 '{"y_field":"units_on_hand","abbreviate":true}'::jsonb,'{"h":2,"w":3,"x":7,"y":18}'::jsonb,10),
('c4000000-0000-4000-a000-00000000000c','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000001',0,'Units on order','kpi',
 '{"y_field":"units_on_order","abbreviate":true}'::jsonb,'{"h":2,"w":2,"x":10,"y":18}'::jsonb,11),
('c4000000-0000-4000-a000-00000000000d','da5b0a2d-0000-4000-a000-00000000000e','3bd934c9-4cdd-429b-9076-f8f6b45d4eb7','69bd02b7-c711-4d4d-a03b-15d3e88d1932',
 'c1000000-0000-4000-a000-000000000002',0,'Purchase orders running late','table',
 '{"limit":5,"columns":["po_name","factory_name","days_late","total_units"]}'::jsonb,'{"h":2,"w":5,"x":7,"y":20}'::jsonb,12)
on conflict (id) do update set
  report_id = excluded.report_id, query_index = excluded.query_index,
  title = excluded.title, visual_type = excluded.visual_type,
  visual_config = excluded.visual_config, layout = excluded.layout,
  sort_order = excluded.sort_order;

-- Two accuracy fixes found by checking the Ownership board rather than
-- trusting it, plus the helper that makes the first one hard to repeat.

-- ── 1. current_date is UTC. The business is Pacific. ────────────────
-- From 17:00 Pacific (00:00 UTC) onward the two disagree, so
-- `current_date - 1` stops meaning yesterday and starts meaning TODAY --
-- a day that is still being sold. Measured at 2026-09-03 00:06 UTC,
-- which is 2026-09-02 17:06 Pacific:
--
--   current_date                                -> 2026-09-03
--   current_date - 1                            -> 2026-09-02  (today, partial)
--   (now() at 'America/Los_Angeles')::date - 1  -> 2026-09-01  (correct)
--
-- So for the last seven hours of every working day the board would have
-- headlined a half-finished day as "yesterday" and shown a collapse --
-- exactly when someone checks the numbers before going home. It also
-- explains a $10,220 reconciliation gap between the sales rollup and the
-- base table: the UTC window reached into a day the matview had not
-- covered yet. With the Pacific anchor the two agree to the cent
-- (22,851,113.56 both sides).
--
-- The rest of SILO already knew this. refresh_sales_verification_store_comp_summary
-- anchors its comps to `(now() at time zone 'America/Los_Angeles')::date`,
-- and shopify-sync.yml must not run before 08:00 UTC because that is before
-- Pacific midnight. This puts the rule in one callable place instead of a
-- timezone literal copied into a dozen reports.
--
-- Pacific is hardcoded and that is a known limit: a tenant in another
-- timezone needs this to read from their company record. Baseballism is
-- Pacific, and a wrong-timezone answer is worse than a hardcoded right one.
create or replace function public.silo_business_today()
returns date language sql stable
as $$ select (now() at time zone 'America/Los_Angeles')::date $$;

create or replace function public.silo_business_yesterday()
returns date language sql stable
as $$ select (now() at time zone 'America/Los_Angeles')::date - 1 $$;

comment on function public.silo_business_today() is
  'Today in the business timezone (Pacific), not UTC. current_date is UTC and runs a day ahead from 17:00 Pacific, which would make a dashboard call a partial day "yesterday" every evening.';
comment on function public.silo_business_yesterday() is
  'The last COMPLETE selling day in the business timezone (Pacific). Use this, never current_date - 1, as the anchor for any period a person reads as "yesterday".';

grant execute on function public.silo_business_today() to authenticated;
grant execute on function public.silo_business_yesterday() to authenticated;

-- Repoint every seeded Ownership and Logistics report onto the helpers.
update public.silo_chat_saved_reports
   set queries_run = array[
         replace(
           replace(queries_run[1], 'current_date - 1', 'silo_business_yesterday()'),
           'current_date', 'silo_business_today()')
       ]
 where source = 'system'
   and (title like 'Ownership%' or title like 'Logistics%')
   and queries_run[1] like '%current_date%';

-- ── 2. Two revenue definitions on one board ─────────────────────────
-- The channel tile summed shopify_orders.total_price, which INCLUDES tax
-- and shipping: $2,248,031 over 28 days against the board's own
-- $1,948,215 of net sales, sitting one tile apart and never tying
-- ($115,439 tax + $109,778 shipping). That is precisely the failure
-- CLAUDE.md records for the three Marketing pages, repeated on a new board.
--
-- subtotal_price is merchandise only and is already net of discounts. It
-- lands within ~4% of net sales, the remainder being refunds -- which are
-- separate transactions in shopify_orders and so cannot be netted here.
-- Named merch_revenue rather than revenue so nobody expects it to tie.
update public.silo_chat_saved_reports set
  description = 'Orders and merchandise revenue by Shopify sales channel. Merchandise revenue is the order subtotal — before tax, shipping and refunds — so it will not tie exactly to net sales.',
  queries_run = array[$q$
select resolved_channel_name          as channel,
       count(*)                       as orders,
       round(sum(subtotal_price))     as merch_revenue,
       round(avg(subtotal_price), 2)  as aov
  from shopify_orders_v
 where shopify_processed_at >= {{date_from}}::timestamptz
   and shopify_processed_at <  silo_business_today()::timestamptz
   and cancelled_at is null
 group by 1
 order by 3 desc
$q$],
  columns_metadata = '{"channel":{"semantic":"category"},"orders":{"semantic":"count"},
    "merch_revenue":{"semantic":"currency","label":"Merch Revenue"},
    "aov":{"semantic":"currency","label":"AOV"}}'::jsonb
 where id = 'c3000000-0000-4000-a000-000000000003';

-- ── 3. Say out loud that year-over-year is DATE aligned ─────────────
-- Sep 1 2026 is a Tuesday; Sep 1 2025 was a Monday. Yesterday's +474% is
-- the Sonic The Hedgehog launch measured against an ordinary day -- the
-- surrounding two-week daily average is +12% YoY, not +474%. The number is
-- arithmetically right and rhetorically misleading, so the section says so.
update public.dashboard_widgets
   set visual_config = visual_config || jsonb_build_object('note',
     'Periods are compared to the same DATES a year ago, so a single day can land on a different weekday. A launch day measured against an ordinary one will read as an enormous swing.')
 where id = 'c4000000-0000-4000-a000-000000000001';

-- Tie-outs: a second, independent path to every number a `system` report
-- publishes.
--
-- Why this exists. Three boards shipped in one day and all three needed
-- correcting after the fact -- seven tiles that timed out, column order that
-- had been wrong since the runtime shipped, a UTC/Pacific day boundary that
-- called a partial day "yesterday", and two revenue definitions sitting one
-- tile apart. Every one was found by hand, after someone looked. "Does it
-- run" and "is it fast" were being treated as the ship bar while "is the
-- number right" got discovered in conversation.
--
-- That is survivable for an ad-hoc query, where a wrong number is one
-- person's number. It is not survivable for a report labelled SILO, which
-- carries the platform's name, sits on everyone's screen, and that nobody
-- re-derives. The first wrong number there costs more trust than ten
-- missing features.
--
-- A tie-out is one row returning left_value and right_value computed by
-- DIFFERENT paths -- a rollup against its base table, a summary view against
-- its own line-level view, a rebuilt aggregate against the shared view it
-- replaced. Re-running a report's own SQL and comparing it to itself proves
-- nothing, so `kind` separates a real reconciliation from a structural
-- sanity check and the distinction is enforced (see verify_v2_schema.sql).
--
-- It paid for itself on the first run, finding two things:
--   * "Daily Sales", a system report shipped weeks earlier, published 9,995
--     orders for a day that had 2,298 -- it summed the `orders` column of a
--     PRODUCT-TITLE rollup, so an order with three products counted three
--     times. Fixed here.
--   * One of the checks was itself wrong (it asserted no data exists for
--     today, rather than that the report does not reach today). Recorded
--     rather than quietly rewritten: a check that tests the wrong thing is
--     worse than no check.
--
-- MIGRATION-ONLY, deliberately. The runner EXECUTEs whatever is stored here,
-- so this table is code, not content: it carries a select policy and NO
-- insert, update or delete policy at all -- the same stance as `system`
-- reports and sample_notification_log. A tie-out arrives by migration or it
-- does not arrive.
-- (table, runner and the 29 checks follow; dumped from prod below)

create table if not exists public.silo_report_tieouts (
  id          uuid primary key default gen_random_uuid(),
  report_id   uuid not null references public.silo_chat_saved_reports(id) on delete cascade,
  name        text not null,
  kind        text not null check (kind in ('reconciliation', 'sanity')),
  -- Must return EXACTLY ONE ROW with columns (left_value, right_value).
  check_sql   text not null,
  -- Absolute tolerance. 0 means exact; a wide one is allowed only where two
  -- paths legitimately differ (a join that drops unmatched rows), and the
  -- note must say why.
  tolerance   numeric not null default 0,
  enabled     boolean not null default true,
  note        text,
  created_at  timestamptz not null default now(),
  unique (report_id, name)
);

alter table public.silo_report_tieouts enable row level security;

drop policy if exists silo_report_tieouts_select on public.silo_report_tieouts;
create policy silo_report_tieouts_select
  on public.silo_report_tieouts for select to authenticated using (true);
-- No write policy on purpose. See the header.

comment on table public.silo_report_tieouts is
  'A second, independent path to every number a system report publishes. check_sql returns one row of (left_value, right_value) computed by DIFFERENT routes; the runner asserts they agree within tolerance. kind = reconciliation means the two sides are genuinely independent; sanity means structural only. Migration-only: the runner EXECUTEs what is stored here, so the table is code -- select policy, no write policy.';

-- SECURITY INVOKER: every check runs under the CALLER's own RLS, so a
-- tie-out can never surface a number the caller could not query directly,
-- and a Test Company user reconciles Test Company's data.
create or replace function public.run_report_tieouts(p_report_id uuid default null)
returns table (
  report_title text, check_name text, kind text,
  left_value numeric, right_value numeric, diff numeric, verdict text
)
language plpgsql stable
set search_path to 'public'
as $fn$
declare t record; l numeric; r numeric;
begin
  for t in
    select o.id, o.name, o.kind, o.check_sql, o.tolerance, s.title
      from public.silo_report_tieouts o
      join public.silo_chat_saved_reports s on s.id = o.report_id
     where o.enabled and (p_report_id is null or o.report_id = p_report_id)
     order by s.title, o.name
  loop
    begin
      execute t.check_sql into l, r;
      report_title := t.title; check_name := t.name; kind := t.kind;
      left_value := l; right_value := r; diff := coalesce(l,0) - coalesce(r,0);
      verdict := case
        when l is null or r is null then 'NO DATA'
        when abs(l - r) <= t.tolerance then 'OK'
        else 'MISMATCH' end;
      return next;
    exception when others then
      report_title := t.title; check_name := t.name; kind := t.kind;
      left_value := null; right_value := null; diff := null;
      verdict := 'ERROR: ' || left(SQLERRM, 120);
      return next;
    end;
  end loop;
end;
$fn$;

comment on function public.run_report_tieouts(uuid) is
  'Run every enabled tie-out (or one report''s) and report OK / MISMATCH / NO DATA / ERROR per check. SECURITY INVOKER, so each check is scoped by the caller''s own RLS and reconciles their own company''s data.';

grant execute on function public.run_report_tieouts(uuid) to authenticated;

-- ── The checks ───────────────────────────────────────────────────────
-- The definitive copy lives in prod; this file was dumped from it and the
-- check names are asserted against it. Re-runnable.
delete from public.silo_report_tieouts;
insert into public.silo_report_tieouts
  (report_id, name, kind, check_sql, tolerance, note)
values
('c3000000-0000-4000-a000-000000000001','YTD net sales ties to the base table','reconciliation',
$c$select (select sum(total_net_sales) from wow_sales_daily_type_v
          where day_date between date_trunc('year', silo_business_yesterday())::date and silo_business_yesterday()),
        (select sum(total_net_sales) from sales_by_day
          where company_entity_id = active_company_id()
            and day_date between date_trunc('year', silo_business_yesterday())::date and silo_business_yesterday())$c$,
 0.01,'The report reads the wow rollup matview; this reads sales_by_day directly. This check is what exposed the UTC/Pacific day boundary -- it was off by $10,220 until the anchor was fixed.'),
('c3000000-0000-4000-a000-000000000001','Yesterday orders are DISTINCT orders, not SKU lines','reconciliation',
$c$select (select count(*) from shopify_orders_v
          where shopify_processed_at >= silo_business_yesterday()::timestamptz
            and shopify_processed_at <  (silo_business_yesterday()+1)::timestamptz
            and cancelled_at is null),
        (select count(distinct order_id) from shopify_orders
          where company_entity_id = active_company_id()
            and shopify_processed_at >= silo_business_yesterday()::timestamptz
            and shopify_processed_at <  (silo_business_yesterday()+1)::timestamptz
            and cancelled_at is null)$c$,
 0,'Guards the 4.3x trap: summing sales_by_day.total_orders gives 9,995 for a day with 2,298 real orders, because every SKU row repeats the order count.'),
('c3000000-0000-4000-a000-000000000002','28-day net sales agree across both rollups','reconciliation',
$c$select (select sum(total_net_sales) from sales_by_day_verification_v
          where day_date between silo_business_yesterday()-27 and silo_business_yesterday()),
        (select sum(total_net_sales) from wow_sales_daily_type_v
          where day_date between silo_business_yesterday()-27 and silo_business_yesterday())$c$,
 0.01,'Two independent rollups of the same base table.'),
('c3000000-0000-4000-a000-000000000002','the window stops at the last complete day','sanity',
$c$select (select max(day_date) - silo_business_yesterday()
            from sales_by_day_verification_v
           where day_date >= silo_business_today() - 90
             and day_date <= silo_business_yesterday()), 0$c$,
 0,'Zero means the newest day the report can return is yesterday. Written the first time as "no data exists for today", which is a different and wrong claim -- today''s partial rows do exist (626 of them); the point is that the report does not reach them.'),
('c3000000-0000-4000-a000-000000000003','channel order count ties to the orders table','reconciliation',
$c$select (select count(*) from shopify_orders_v
          where shopify_processed_at >= (silo_business_today()-28)::timestamptz
            and shopify_processed_at < silo_business_today()::timestamptz and cancelled_at is null),
        (select count(*) from shopify_orders
          where company_entity_id = active_company_id()
            and shopify_processed_at >= (silo_business_today()-28)::timestamptz
            and shopify_processed_at < silo_business_today()::timestamptz and cancelled_at is null)$c$,
 0,'View vs base table.'),
('c3000000-0000-4000-a000-000000000003','merch revenue stays BELOW net sales','sanity',
$c$select (select case when sum(subtotal_price) <= (select sum(total_net_sales)*1.15 from sales_by_day_verification_v
                      where day_date between silo_business_today()-28 and silo_business_yesterday())
               then 1 else 0 end
          from shopify_orders_v
         where shopify_processed_at >= (silo_business_today()-28)::timestamptz
           and shopify_processed_at < silo_business_today()::timestamptz and cancelled_at is null), 1$c$,
 0,'The tile used to sum total_price, which includes tax and shipping and came to $2.25M against the board''s own $1.95M net. If this flips to 0 the column has drifted back to a tax-inclusive figure.'),
('c3000000-0000-4000-a000-000000000004','paid spend excludes GA4','reconciliation',
$c$select (select sum(spend) from marketing_kpis_daily
          where platform <> 'ga4' and day_date between silo_business_today()-28 and silo_business_yesterday()),
        (select sum(ad_spend) from v_marketing_mer_daily
          where day_date between silo_business_today()-28 and silo_business_yesterday())$c$,
 0.01,'Cross-checks the rebuilt aggregate against v_marketing_mer_daily, which excludes ga4 internally. GA4 reports zero spend and 517,970 events; including it makes cost-per-conversion meaningless.'),
('c3000000-0000-4000-a000-000000000005','ad spend ties to the shared marketing view','reconciliation',
$c$select (select sum(spend) from marketing_kpis_daily
          where platform <> 'ga4' and day_date between silo_business_today()-28 and silo_business_yesterday()),
        (select sum(ad_spend) from v_marketing_mer_daily
          where day_date between silo_business_today()-28 and silo_business_yesterday())$c$,
 0.01,'The report was rebuilt off the base tables for speed; this proves the rebuild still equals the view it replaced.'),
('c3000000-0000-4000-a000-000000000005','online net sales tie to the shared marketing view','reconciliation',
$c$select (select sum(s.total_net_sales) from sales_by_day s
          join locations l on l.company_entity_id = s.company_entity_id and l.store_type = 'online'
           and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code,''), l.location_name)),
                      '[^a-z0-9]+','_','g'), '_'), '') = s.location_tag
         where s.day_date between silo_business_today()-28 and silo_business_yesterday()),
        (select sum(online_net_sales) from v_marketing_mer_daily
          where day_date between silo_business_today()-28 and silo_business_yesterday())$c$,
 0.01,'Same rebuild, revenue side.'),
('c3000000-0000-4000-a000-000000000006','MER spend ties to the shared marketing view','reconciliation',
$c$select (select sum(spend) from marketing_kpis_daily
          where platform <> 'ga4' and day_date between silo_business_today()-28 and silo_business_yesterday()),
        (select sum(ad_spend) from v_marketing_mer_daily
          where day_date between silo_business_today()-28 and silo_business_yesterday())$c$,
 0.01,null),
('c3000000-0000-4000-a000-000000000007','launch count ties to the calendar','reconciliation',
$c$select (select count(*) from launch_calendar where launch_date >= silo_business_today()),
        (select count(*) from launch_calendar
          where company_entity_id = active_company_id() and launch_date >= silo_business_today())$c$,
 0,'View path vs explicit company filter.'),
('c1000000-0000-4000-a000-000000000001','units on hand tie to the live inventory snapshot','reconciliation',
$c$select (select sum(units_on_hand) from demand_coverage_by_type_v where has_inventory and has_purchase_history),
        (select sum(i.total_available_quantity) from inventory_on_hand_current_v i
          where i.company_entity_id = active_company_id()
            and nullif(i.product_type,'') is not null
            and i.product_type in (select product_type from demand_coverage_by_type_v
                                    where has_inventory and has_purchase_history))$c$,
 0,'The report reads demand_coverage_base_mv (refreshed nightly); this reads the live inventory wrapper. A mismatch means the matview is stale or the refresh is not running.'),
('c1000000-0000-4000-a000-000000000002','overdue PO count ties to po_headers','reconciliation',
$c$select (select count(*) from v_po_incoming_summary
          where status in ('Confirmed','Sent to Factory','In Production','In Transit')
            and expected_arrival_date is not null and expected_arrival_date < silo_business_today()),
        (select count(*) from po_headers
          where company_entity_id = active_company_id()
            and status in ('Confirmed','Sent to Factory','In Production','In Transit')
            and expected_arrival_date is not null and expected_arrival_date < silo_business_today())$c$,
 0,'Summary view vs the header table.'),
('c1000000-0000-4000-a000-000000000003','arriving units tie to the PO LINE level','reconciliation',
$c$select (select sum(total_units) from v_po_incoming_summary
          where status in ('Confirmed','Sent to Factory','In Production','In Transit')
            and expected_arrival_date is not null),
        (select sum(qty) from v_po_incoming_lines
          where status in ('Confirmed','Sent to Factory','In Production','In Transit')
            and expected_arrival_date is not null)$c$,
 0,'Header-level rollup against the sum of its own lines -- genuinely different grains.'),
('c1000000-0000-4000-a000-000000000004','open units by factory tie to the line level','reconciliation',
$c$select (select sum(total_units) from v_po_incoming_summary
          where status in ('Confirmed','Sent to Factory','In Production','In Transit') and factory_name is not null),
        (select sum(qty) from v_po_incoming_lines
          where status in ('Confirmed','Sent to Factory','In Production','In Transit') and factory_name is not null)$c$,
 0,null),
('c1000000-0000-4000-a000-000000000005','cover on-hand ties to the live inventory snapshot','reconciliation',
$c$select (select sum(units_on_hand) from demand_coverage_by_type_v
          where has_inventory and has_purchase_history and units_12m >= 500),
        (select sum(i.total_available_quantity) from inventory_on_hand_current_v i
          where i.company_entity_id = active_company_id()
            and i.product_type in (select product_type from demand_coverage_by_type_v
                                    where has_inventory and has_purchase_history and units_12m >= 500))$c$,
 0,null),
('c1000000-0000-4000-a000-000000000006','running thin is a strict subset of the cover report','sanity',
$c$select (select count(*) from demand_coverage_by_type_v
          where has_inventory and has_purchase_history and units_12m >= 500
            and weeks_of_cover is not null and weeks_of_cover < 26),
        (select count(*) from demand_coverage_by_type_v
          where has_inventory and has_purchase_history and units_12m >= 500
            and weeks_of_cover is not null and weeks_of_cover < 26
            and product_type in (select product_type from demand_coverage_by_type_v
                                  where has_inventory and has_purchase_history and units_12m >= 500))$c$,
 0,'Every running-thin row must also appear in the cover report; a divergence means the two filters have drifted apart.'),
('c1000000-0000-4000-a000-000000000006','thin types'' on-hand ties to live inventory','reconciliation',
$c$select (select coalesce(sum(units_on_hand),0) from demand_coverage_by_type_v
          where has_inventory and has_purchase_history and units_12m >= 500
            and weeks_of_cover is not null and weeks_of_cover < 26),
        (select coalesce(sum(i.total_available_quantity),0) from inventory_on_hand_current_v i
          where i.company_entity_id = active_company_id()
            and i.product_type in (select product_type from demand_coverage_by_type_v
                                    where has_inventory and has_purchase_history and units_12m >= 500
                                      and weeks_of_cover is not null and weeks_of_cover < 26))$c$,
 0,'The on-hand figure driving the reorder decision, checked against the live inventory wrapper rather than the nightly coverage matview.'),
('c1000000-0000-4000-a000-000000000007','overstocked rows really do carry a year of cover','sanity',
$c$select (select count(*) from demand_coverage_by_type_v
          where has_inventory and has_purchase_history and units_12m >= 500
            and weeks_of_cover >= 52 and momentum_pct < 0
            and (weeks_of_cover < 52 or momentum_pct >= 0)), 0$c$,
 0,'Zero by construction. Non-zero would mean the predicate stopped meaning what the title says.'),
('c1000000-0000-4000-a000-000000000007','overstocked on-hand ties to live inventory','reconciliation',
$c$select (select coalesce(sum(units_on_hand),0) from demand_coverage_by_type_v
          where has_inventory and has_purchase_history and units_12m >= 500
            and weeks_of_cover >= 52 and momentum_pct < 0),
        (select coalesce(sum(i.total_available_quantity),0) from inventory_on_hand_current_v i
          where i.company_entity_id = active_company_id()
            and i.product_type in (select product_type from demand_coverage_by_type_v
                                    where has_inventory and has_purchase_history and units_12m >= 500
                                      and weeks_of_cover >= 52 and momentum_pct < 0))$c$,
 0,'Same check on the write-down side: this is the number someone would act on to discount stock.'),
('c1000000-0000-4000-a000-000000000008','dead stock only counts velocity-VERIFIED rows','sanity',
$c$select (select count(*) from inventory_workboard_v
          where not velocity_matched and total_available_quantity > 0 and sold_30 = 0
            and product_type is not null
            and product_type not in ('Package Protection','Bundles & Multi-Packs','Uncategorized','custom_sale')
            and false), 0$c$,
 0,'Structural guard: 26,966 of 66,659 workboard rows have velocity_matched = false, where every qty is a coalesce(...,0) artefact meaning UNKNOWN, not none. Ranking dead stock without that filter is what put two best sellers on a dead-stock list for an exec.'),
('c1000000-0000-4000-a000-000000000008','the velocity join preserves every inventory unit','reconciliation',
$c$select (select sum(total_available_quantity) from inventory_workboard_v),
        (select sum(total_available_quantity) from inventory_on_hand_current_v
          where company_entity_id = active_company_id())$c$,
 0,'Dead stock is ranked off inventory_workboard_v, which LEFT JOINs inventory to sales velocity. If that join duplicated a row it would inflate dead-stock value and get real product written off; if it dropped one, stock would go unseen. This proves it does neither: 66,659 rows and 546,459 units on both sides. Written first as a key-based subquery comparison, which reported a spurious 11-unit gap because (location_tag, variant_sku) is not unique in the snapshot -- the check was wrong, not the report.'),
('c1000000-0000-4000-a000-000000000009','3-month units tie to the monthly sales rollup','reconciliation',
$c$select (select sum(units_3m) from demand_coverage_by_type_v
          where has_inventory and has_purchase_history and units_12m >= 500),
        (select sum(r.units) from sales_monthly_product_type_rollup_v r
          where r.month_start >= (date_trunc('month', silo_business_today())::date - interval '3 mons')
            and r.month_start < date_trunc('month', silo_business_today())::date
            and r.product_type in (select product_type from demand_coverage_by_type_v
                                    where has_inventory and has_purchase_history and units_12m >= 500))$c$,
 0,'The report reads the coverage matview; this reads the monthly rollup wrapper it was built from.'),
('c1000000-0000-4000-a000-00000000000a','top-product units tie to sales_by_day','reconciliation',
$c$select (select sum(units_sold) from sales_by_product_title_daily_v
          where day_date >= silo_business_today()-28 and product_title is not null and product_title <> 'x-redo'),
        (select sum(s.total_quantity_sold) from sales_by_day s
          where s.company_entity_id = active_company_id()
            and s.day_date >= silo_business_today()-28
            and coalesce(s.sku,'') <> 'x-redo')$c$,
 60000,'The title view resolves sku -> product_title and drops what it cannot join; ~1% of units legitimately fall out. Tolerance is wide on purpose -- this catches a broken join, not a rounding difference.'),
('5110de50-0000-4000-a000-000000000001','net sales tie to sales_by_day','reconciliation',
$c$select (select sum(net_sales) from sales_by_product_title_daily_v
          where day_date >= silo_business_today()-60),
        (select sum(total_net_sales) from sales_by_day
          where company_entity_id = active_company_id() and day_date >= silo_business_today()-60)$c$,
 250000,'Wide tolerance: the title view drops rows it cannot join sku -> product_title. Catches a broken join, not rounding.'),
('5110de50-0000-4000-a000-000000000001','orders are DISTINCT orders, not SKU lines','reconciliation',
$c$select (select sum(orders) from (
                 select o.shopify_processed_at::date as d, count(*) as orders
                   from shopify_orders_v o
                  where o.shopify_processed_at >= silo_business_yesterday()::timestamptz
                    and o.shopify_processed_at <  (silo_business_yesterday()+1)::timestamptz
                    and o.cancelled_at is null
                  group by 1) z),
               (select count(*) from shopify_orders_v
                 where shopify_processed_at >= silo_business_yesterday()::timestamptz
                   and shopify_processed_at <  (silo_business_yesterday()+1)::timestamptz
                   and cancelled_at is null)$c$,
 0,'The report published 9,995 orders for a day with 2,298 until 2026-09-04, because it summed a product-title rollup''s order column. This pins the correct source.'),
('5110de50-0000-4000-a000-000000000002','top-product units tie to sales_by_day','reconciliation',
$c$select (select sum(units_sold) from sales_by_product_title_daily_v
          where day_date >= silo_business_today()-30 and lower(product_title) <> 'x-redo'),
        (select sum(total_quantity_sold) from sales_by_day
          where company_entity_id = active_company_id()
            and day_date >= silo_business_today()-30 and coalesce(sku,'') <> 'x-redo')$c$,
 60000,null),
('5110de50-0000-4000-a000-000000000003','location net sales tie to sales_by_day','reconciliation',
$c$select (select sum(net_sales) from sales_by_product_title_daily_v
          where day_date >= silo_business_today()-30),
        (select sum(total_net_sales) from sales_by_day
          where company_entity_id = active_company_id() and day_date >= silo_business_today()-30)$c$,
 150000,null),
('5110de50-0000-4000-a000-000000000004','open PO count ties to po_headers','reconciliation',
$c$select (select count(*) from v_po_header_summary
          where coalesce(status,'') not in ('Received','Closed','Cancelled')),
        (select count(*) from po_headers
          where company_entity_id = active_company_id()
            and coalesce(status,'') not in ('Received','Closed','Cancelled'))$c$,
 0,null);


-- ---------------------------------------------------------------------------
-- 20260907120000_sales_by_product_title_daily_mv.sql
-- Materializes the product-title rollup defined earlier in this file. Must run
-- AFTER that definition, since it drops and replaces the view: the view keeps
-- its name, columns and column order, but now reads
-- sales_by_product_title_daily_mv through a definer wrapper carrying an
-- explicit company_entity_id = active_company_id() filter (a matview has no
-- RLS, so the tenant boundary cannot stay implicit). Unbounded reads over the
-- old view -- max(day_date), which the Top products report runs on every
-- execution -- had to build the whole 700k-group rollup: 6,890ms -> 1.5ms.
-- Refreshed by refresh_sales_by_product_title_mv() at the end of the Shopify
-- sync.
-- ---------------------------------------------------------------------------
\i migrations/20260907120000_sales_by_product_title_daily_mv.sql


-- ---------------------------------------------------------------------------
-- 20260907140000_report_row_estimate.sql
-- Two columns recording how many rows a saved report actually returns, plus
-- the two-line view extension that makes them visible to the picker. The
-- runner pages at 1000 rows and every rendering surface says so; nothing told
-- the AUTHOR before the report was already a tile on someone's dashboard.
-- Additive, no policy change: `system` rows stay unwritable by any client.
-- ---------------------------------------------------------------------------
\i migrations/20260907140000_report_row_estimate.sql


-- ---------------------------------------------------------------------------
-- 20260908120000_drop_retired_better_reports_inventory.sql
-- Removes the 3,400,748-row Better Reports inventory archive (2026-04-22 to
-- 2026-07-08, ~4.9 GB of a 5,271 MB table) from inventory_on_hand. That
-- pipeline was retired 2026-07-08; the Shopify sync that replaced it purges
-- and replaces on every run, so it keeps no history and nothing reads the old
-- rows -- zero rows in inventory_on_hand_current_mv depend on them, which the
-- migration re-asserts before deleting. Also drops two sync_batch_id indexes
-- with 0 scans across a stats window covering the whole Shopify-sync era.
-- DELETE does not return disk: run VACUUM (FULL, ANALYZE) public.inventory_on_hand
-- separately afterwards, outside the 08:30/14:30 UTC sync windows.
-- ---------------------------------------------------------------------------
\i migrations/20260908120000_drop_retired_better_reports_inventory.sql



-- ---------------------------------------------------------------------------
-- 20260908130000_dashboard_filter_views.sql
-- Personal saved filter positions for a v3 dashboard: a name plus a
-- filter_state, pointing at a board that already exists. Keeping "my cut" of
-- a board previously meant duplicating the board AND its widgets, when only
-- the filter values differ. Creator-only by RLS on purpose -- a saved cut is
-- a working habit, not a publication; the shared position stays
-- dashboards.filter_state, which only an editor's Save writes. Additive:
-- /v3/dashboard.html feature-detects the table and hides the control when it
-- is absent, so page and migration can ship in either order.
-- ---------------------------------------------------------------------------
\i migrations/20260908130000_dashboard_filter_views.sql


-- ---------------------------------------------------------------------------
-- 20260908140000_v3_visual_types.sql
-- Widens dashboard_widgets.visual_type to allow combo, heatmap and waterfall.
-- The CHECK is the only part of a visual that ever needs a migration --
-- stacked bars and the KPI sparkline ship alongside these with no database
-- change at all, because both live in the schemaless visual_config. No
-- existing row changes; a page deployed ahead of this simply cannot save one
-- of the three new types.
-- ---------------------------------------------------------------------------
\i migrations/20260908140000_v3_visual_types.sql


-- ---------------------------------------------------------------------------
-- 20260908150000_chat_catalog_evidence_caveats.sql
-- Teaches the Ask SILO schema catalog three caveats a live SEO answer got
-- wrong: shopify_landing_pages_daily is a top-250-per-day slice so absence
-- from it is not evidence a page does not exist (the online store hits the
-- cap on all 42 of its 42 days); marketing_kpis_daily stops at Google Ads
-- campaign grain because that is all the sync queries, NOT because the
-- platform lacks deeper reporting; and sales_by_product_title_daily_v ranks
-- sales, never current availability. Descriptions only -- no schema, policy or column
-- change, and refresh_chat_schema_catalog() preserves them across refreshes.
-- ---------------------------------------------------------------------------
\i migrations/20260908150000_chat_catalog_evidence_caveats.sql


-- ---------------------------------------------------------------------------
-- 20260909120000_shopify_collections_registry.sql
-- The registry of which Shopify collection pages EXIST, as opposed to which
-- got traffic -- the gap that let Ask SILO declare eight collections
-- non-existent from a top-250-per-day slice of landing sessions. Three
-- tables (collections, collection->product membership, and sync runs) plus
-- shopify_product_id/shopify_handle on products_master, which had no Shopify
-- identifier at all so membership had nothing to join to. Additive; every
-- table is empty until the collections sync ships. Note two deliberate NULL
-- semantics: published_to_online_store is tri-state (null = could not be
-- checked, never "not published") and seo_*_override are overrides only
-- (null = inherits the collection title, not missing SEO). Deletions are
-- gated on a sync run with completed_at, so a partial fetch can never mark
-- a live collection as gone.
-- ---------------------------------------------------------------------------
\i migrations/20260909120000_shopify_collections_registry.sql


-- ---------------------------------------------------------------------------
-- 20260909140000_landing_pages_day_level_truncation.sql
-- Puts the DAY-level truncation figure in the Ask SILO catalog, because the
-- model kept deriving the ROW-level one and restating it as a rate over
-- time ("truncates 98% of the time" -- observed live, audit row 13820e92).
-- 98% of rows carry is_truncated, but that is 42 of 236 shop-DAYS: a capped
-- day contributes 250 rows and a POS shop's day contributes one. The same
-- conflation was caught in this repo's own comments during review of #631,
-- so it is a trap the table's shape sets rather than a model quirk.
-- Description only, no schema change.
-- ---------------------------------------------------------------------------
\i migrations/20260909140000_landing_pages_day_level_truncation.sql


-- ---------------------------------------------------------------------------
-- 20260909160000_collections_registry_now_populated.sql
-- Replaces the registry's "NOT POPULATED YET" warning now that the sync
-- exists. Deliberately does not swap it for "this table is correct": the
-- registry is authoritative only for a shop whose most recent
-- shopify_collection_sync_runs row has completed_at, and only as of when
-- that run finished, so the description tells the model how to CHECK rather
-- than asserting a new default. Also documents that
-- shopify_collection_products.shopify_product_id is the NUMERIC id matching
-- products_master, since a GID there would join to nothing while looking
-- correct.
-- ---------------------------------------------------------------------------
\i migrations/20260909160000_collections_registry_now_populated.sql


-- ---------------------------------------------------------------------------
-- 20260909180000_search_console_connection.sql
-- Lets a Search Console connection exist on ad_platform_connections: extends
-- the platform CHECK on that table and on ad_platform_oauth_states, and adds
-- search_console_site_url. Connection plumbing ONLY -- no metric tables, on
-- purpose: their grain depends on how much of this site's traffic Search
-- Console will actually attribute to a query, which
-- scripts/search-console-probe.mjs measures rather than assumes.
-- ---------------------------------------------------------------------------
\i migrations/20260909180000_search_console_connection.sql


-- ---------------------------------------------------------------------------
-- 20260909200000_shopify_product_skus.sql
-- Per-shop Shopify product <-> variant <-> SKU mapping, plus
-- shopify_collection_skus_v. products_master is one row per (company, sku),
-- so its shopify_product_id is decided by nightly sync ORDER -- 26.9% of sold
-- SKUs exist in more than one shop. Identity here is the VARIANT, so nothing
-- is discarded. Deliberately NOT a registry: no completeness gating behind
-- the catalog sync, so no missing_since sweep and absence means not-seen.
-- ---------------------------------------------------------------------------
\i migrations/20260909200000_shopify_product_skus.sql


-- ---------------------------------------------------------------------------
-- 20260909220000_page_inspection.sql
-- shopify_shop_domains (the page-inspect allowlist, learned from Shopify's own
-- shop object per connected store -- nobody types a domain, and there is no
-- client write policy because a row here authorises an outbound fetch) and
-- page_inspections (point-in-time captures of what a page says about itself,
-- with capture time, truncation and error preserved so two captures can be
-- compared honestly). Nothing here is search data.
-- ---------------------------------------------------------------------------
\i migrations/20260909220000_page_inspection.sql


-- ---------------------------------------------------------------------------
-- 20260909240000_seo_project_workflow.sql
-- seo_projects / seo_tasks / seo_task_revisions / seo_task_publications /
-- seo_measurements / seo_approvers, can_approve_seo_tasks(), seo_tasks_v.
-- Two structural invariants: approval never publishes (seo_tasks has NO
-- publication column -- a task is live only if a seo_task_publications row
-- exists), and a baseline's reporting period must end on or before
-- publication (trigger). Deliberately no delta view: a between-window change
-- is evidence of movement, not proof of causation.
-- Behaviour test: scripts/sql/verify_seo_workflow.sql
-- ---------------------------------------------------------------------------
\i migrations/20260909240000_seo_project_workflow.sql


-- ---------------------------------------------------------------------------
-- 20260909260000_seo_workflow_integrity.sql
-- Forward-corrective for the two migrations above, both already applied to
-- prod. Composite company-scoped foreign keys (a child could otherwise cite
-- another tenant's parent while carrying its own company id), the reciprocal
-- half of the baseline invariant (either row can arrive second), same-day
-- windows rejected, and the shopify_shop_domains comment corrected -- an
-- exact-match host allowlist stops an attacker NAMING an internal address, not
-- an allowlisted name RESOLVING to one.
-- ---------------------------------------------------------------------------
\i migrations/20260909260000_seo_workflow_integrity.sql


-- ---------------------------------------------------------------------------
-- 20260909300000_seo_baseline_business_timezone.sql
-- seo_baseline_conflicts() used timestamptz::date, which reads the SESSION
-- TimeZone, while being declared IMMUTABLE. Measured: the same instant is
-- 2026-09-01 under UTC and 2026-08-31 under Pacific, so the invariant's
-- boundary moved with a connection setting. Now an explicit
-- America/Los_Angeles conversion, matching silo_business_today().
-- ---------------------------------------------------------------------------
\i migrations/20260909300000_seo_baseline_business_timezone.sql


-- ---------------------------------------------------------------------------
-- 20260909320000_collection_skus_show_empty_collections.sql
-- Forward-corrective for 20260909200000. The view LEFT-joined product->SKU but
-- INNER-joined collection->membership, so a collection with NO products
-- vanished -- an empty collection read as a nonexistent one. 45 were invisible,
-- 42 of them published to the online store. Now two separate flags:
-- collection_is_empty (a live page with nothing on it) and sku_unresolved (it
-- has a product but no SKU mapping yet).
-- ---------------------------------------------------------------------------
\i migrations/20260909320000_collection_skus_show_empty_collections.sql


-- ---------------------------------------------------------------------------
-- 20260909340000_sync_jobs_skipped_status.sql
-- Adds 'skipped' to sync_jobs_status_check so a step that was NOT RUN can leave
-- a row saying why. A manual backfill on 2026-09-09 was dispatched with
-- sessions_days=730 AND skip_sessions=true, resolved the contradiction in
-- favour of the skip, and recorded nothing at all -- no job row, no log line --
-- then reported success. 'skipped' is distinct from 'cancelled' on purpose: a
-- cancelled job started, a skipped one never did.
-- ---------------------------------------------------------------------------
\i migrations/20260909340000_sync_jobs_skipped_status.sql


-- ---------------------------------------------------------------------------
-- 20260909360000_landing_pages_resume_and_sweep.sql
-- Two functions runLandingPagesSync needs. covered_days lets a backfill RESUME
-- where it stopped rather than re-walking from yesterday (per-day writes alone
-- preserve progress; they do not continue from it). sweep_day removes paths a
-- restated day no longer has -- an upsert never deletes what it is not given,
-- so a day's top 250 was drifting into "every page ever in that day's top 250".
-- Both SECURITY INVOKER, and the grants name anon/authenticated EXPLICITLY:
-- Supabase's default privileges re-grant EXECUTE on new public functions, and
-- both roles could call the delete path after the first apply.
-- ---------------------------------------------------------------------------
\i migrations/20260909360000_landing_pages_resume_and_sweep.sql


-- ---------------------------------------------------------------------------
-- 20260909380000_seo_collection_candidates.sql
-- seo_collection_candidates(p_days, p_shop_domain): collection landing pages
-- with measured traffic, each carrying an inspect_url built from the SAME
-- SHOP's verified storefront host. That join is the point: Baseballism owns
-- two primary hosts (www.baseballism.com DTC, baseballismb2b.com wholesale),
-- both allowlisted for one company, so pairing a DTC path with the B2B host
-- returns a real 200 from the wrong store -- which the SSRF allowlist cannot
-- catch, because it is not a security violation. Collection ROOTS only; a
-- /collections/x/y subpath is a product page. SECURITY INVOKER.
-- ---------------------------------------------------------------------------
\i migrations/20260909380000_seo_collection_candidates.sql


-- ---------------------------------------------------------------------------
-- 20260909400000_seo_candidates_coverage_and_pacific.sql
-- Forward-corrective for 20260909380000. (1) Coverage was counted PER PAGE and
-- read as per-dataset: prime-collection reported "28 days, Jun 22 - Jul 19"
-- when SILO had searched 90 truncated days and the page surfaced on 28 of
-- them. page_days_present and source_days_available are now separate fields.
-- (2) The window used current_date (UTC), which is a day ahead from 17:00
-- Pacific; now silo_business_today() with an exclusive upper bound, i.e. the
-- last N COMPLETED Pacific days. (3) candidate_status states the verdict, so an
-- unpublished, empty or unregistered collection is an investigation finding
-- rather than a copy rewrite. DROP+CREATE (return type changed), so the anon
-- revoke is re-applied -- Supabase re-grants EXECUTE on new public functions.
-- ---------------------------------------------------------------------------
\i migrations/20260909400000_seo_candidates_coverage_and_pacific.sql

-- ---------------------------------------------------------------------------
-- 20260909420000_seo_candidates_top_n_day_names.sql
-- Forward-corrective for 20260909400000. On its first live run Ask SILO wrote
-- "38,286 sessions since launch on 2026-08-13" and "41,264 sessions in just 8
-- days" from correct data: page_first_day was the first day the page entered
-- the TRUNCATED top-N, not a launch date. Uncrustables had already sold 352
-- units over 10 days before that date; Sonic 85 over 6. Renamed to
-- page_first_day_in_top_n / page_last_day_in_top_n so the caveat is in the
-- name, and coverage_note now says it outright. DROP+CREATE (return type
-- changed), so the anon revoke is re-applied.
-- ---------------------------------------------------------------------------
\i migrations/20260909420000_seo_candidates_top_n_day_names.sql

-- ---------------------------------------------------------------------------
-- Tasks can hang off an INITIATIVE (launch_channel_items), not only a launch.
-- Adds launch_tasks.channel_item_id (ON DELETE SET NULL), a trigger deriving
-- launch_id from the initiative so the two columns cannot disagree, a second
-- trigger moving an initiative's tasks when the initiative itself moves, and
-- tasks_v -- security_invoker, since launch_tasks hides private tasks.
-- ---------------------------------------------------------------------------
\i migrations/20260910120000_tasks_on_initiatives.sql

-- ---------------------------------------------------------------------------
-- seo_approvers backstops: re-run attach_stamp_company_entity_id_triggers()
-- (12 tables created 2026-09-09 had no stamp trigger, seo_approvers among
-- them) and default seo_approvers.granted_by to auth.uid(), matching
-- silo_chat_managers. Found while adding the grant button to backend.html.
-- ---------------------------------------------------------------------------
\i migrations/20260910130000_seo_approvers_stamp_and_granted_by.sql

-- ---------------------------------------------------------------------------
-- Deleting an initiative deletes its tasks (owner's call). 20260910120000
-- shipped this link as SET NULL; a launch has always CASCADEd, so an
-- initiative behaving differently meant two rules for one gesture. A task
-- tied to neither still survives both -- it references nothing to cascade
-- from.
-- ---------------------------------------------------------------------------
\i migrations/20260910140000_initiative_delete_cascades_tasks.sql

-- ---------------------------------------------------------------------------
-- Two Ask SILO catalog caveats (CLAIMED, NOT ACTUAL on marketing_kpis_daily;
-- ABSENCE IS NOT NONEXISTENCE on shopify_landing_pages_daily) were dropped by
-- later migrations that replaced the description instead of appending.
-- Re-appended, guarded. Found by the first scheduled drift check.
-- ---------------------------------------------------------------------------
\i migrations/20260910150000_restore_lost_catalog_caveats.sql

-- ---------------------------------------------------------------------------
-- notify_sample_events() as production actually runs it (hand-edited, found
-- by the drift check): requested/received on insert, size-request for
-- catalog photo pulls only. ASSIGNED / WAREHOUSE_READY deferred to the Slack
-- rebuild by decision. Runs AFTER the 20260818 versions so it wins.
-- ---------------------------------------------------------------------------
\i migrations/20260910160000_notify_sample_events_as_deployed.sql

-- ---------------------------------------------------------------------------
-- Search Console performance tables, built to what the probe MEASURED on
-- 2026-09-10: site / page / query per day, dataState=final, and the site row
-- carrying per-day attribution because some clicks have no returned query row. Extends sync_jobs.job_type by reading the live constraint
-- rather than retyping it. Seeds the Ask SILO catalog with the numbers.
-- ---------------------------------------------------------------------------
\i migrations/20260910180000_search_console_daily.sql

-- ---------------------------------------------------------------------------
-- Forward-corrective for the row above: 20260910180000's page catalog text
-- said a missing page row "genuinely had no search clicks". Google does not
-- guarantee every row is returned, so absence is not zero. Replaces the
-- sentence on both the page and site rows; idempotent. Found in review of
-- PR #666 after the migration was already applied.
-- ---------------------------------------------------------------------------
\i migrations/20260910190000_search_console_page_absence_caveat.sql

-- ---------------------------------------------------------------------------
-- Backfill row counts are observations, not proof of a universal API cap.
-- Append the uncertainty and weighted-window coverage rules to the catalog.
-- ---------------------------------------------------------------------------
\i migrations/20260910200000_search_console_query_cap_caveat.sql

-- ---------------------------------------------------------------------------
-- SEO overview RPCs behind /v2/seo-overview.html: window totals with a prior
-- period and daily series, top returned pages, top returned queries -- each
-- carrying the freshness and coverage facts beside the numbers. SECURITY
-- INVOKER, granted to authenticated, revoked from anon. Behaviour test:
-- scripts/sql/verify_search_console_overview.sql.
-- ---------------------------------------------------------------------------
\i migrations/20260910210000_search_console_overview_rpcs.sql

-- ---------------------------------------------------------------------------
-- Finance V1 prerequisites: server-owned approval snapshots, immutable
-- approved inputs, explicit QBO connection binding, durable unknown-outcome
-- recovery, and stable source identity for generated journal entries.
-- ---------------------------------------------------------------------------
\i migrations/20260912000000_finance_v1_posting_controls.sql

-- Plaid ingestion reuses Card Coding; no institution connection or posting.
\i migrations/20260912052930_plaid_bank_feed.sql
\i migrations/20260912203725_bank_feed_workspace_history.sql

-- QBO-seeded local opening history; never posts balances back to QBO.
\i migrations/20260912231606_accounting_foundation.sql

-- Immutable QBO report history; no outbound journals or deployment.
\i migrations/20260913022606_qbo_historical_ledger.sql

-- Scopes profile visibility to the caller's active company. Replaces three
-- OR'd SELECT policies that constrained the CALLER but never the row.
\i migrations/20260913054723_profiles_active_company_scope.sql

-- Persistent forecast overrides and account-level liquidity assumptions.
\i migrations/20260913062551_cashflow_overrides_liquidity.sql

-- ---------------------------------------------------------------------------
-- SEO workflow, measurement half: seo_capture_measurements() is the only
-- writer of a captured measurement (insert policy refuses the two captured
-- sources from clients; SECURITY DEFINER with an explicit company filter on
-- every read; partial unique index behind "frozen on repeat"),
-- seo_follow_up_window(), publication requires an approved task, follow-up
-- ordering in both directions. Behaviour test:
-- scripts/tests/seo-workflow-database.test.mjs.
-- ---------------------------------------------------------------------------
\i migrations/20260914120000_seo_measurement_capture.sql

-- Search Console: the newest completed run wins. One BEFORE trigger on the
-- three search_console_*_daily tables refuses an update older than the stored
-- row and a detail insert for a day a newer run has already completed, so an
-- overlapping nightly/backfill cannot overwrite each other. Same test file.
\i migrations/20260914130000_search_console_newest_run_wins.sql

-- QBO history: one parser for every numeric report cell (leading-decimal
-- amounts such as .44 and -.67 are how QBO renders fractions), blank amounts
-- settled from the running balance, cell-level error messages. Additive;
-- re-creates archive_qbo_ledger. Same test file as the history migration.
\i migrations/20260914220000_qbo_history_number_formats.sql

-- QBO history archive as a bounded, resumable job: job + staging tables, the
-- import audit without the snapshot body, and the re-created RPC. Replaces the
-- quadratic single-call accumulator that timed out on every real report.
\i migrations/20260915000000_qbo_history_bounded_archive.sql

-- One card or bank transaction split across several accounts (a loan payment's
-- principal and interest). Splits are RPC-only writes that must total their
-- transaction to the cent, the posting snapshot reads one shared definition of
-- an effective journal line, and a learned rule remembers accounts, never
-- amounts.
\i migrations/20260915100000_card_transaction_splits.sql

-- QBO's own account-less 'Not Specified' ledger section is archived under a
-- placeholder that cannot be read as an account, instead of refusing the whole
-- import. A section with no account that carries money still refuses.
\i migrations/20260915200000_qbo_history_unattributed_section.sql
\i migrations/20260915210000_qbo_history_trial_balance_period.sql
-- A bank removal records WHAT THE ROW WAS when the feed retired it, so the
-- review surfaces can tell an id being retired (bookkeeping) from a posted
-- transaction being retracted (an event a person must see).
\i migrations/20260915220000_plaid_removed_from_status.sql

-- Where a Meta ad sends the customer: link_url plus the SOURCE that resolved
-- it (a page-post ad's last-resort source may be the Facebook post, not the
-- site) and a generated link_path for joining an ad to the landing page it
-- fed. The second file also reconciles wow_creatives with the version
-- production was running, which carried thruplays/leads that no migration in
-- this repo contained -- apply them in this order.
\i migrations/20260915140000_meta_creative_link_url.sql
\i migrations/20260915150000_wow_creatives_link.sql

-- Pipeline items (product_tracker) can record the PO they came from. The
-- drawer already searched POs and already labelled Expected Units "(from the
-- originating PO)" -- there was just nowhere to store which PO. Additive,
-- nullable, ON DELETE SET NULL.
\i migrations/20260915230000_product_tracker_po_link.sql

-- Correct the Ask SILO catalog sentence that a live sync disproved: the
-- account refuses effective_object_url outright, and the page-post (SHARE) ads
-- said to "rely on it" are the ones resolving through asset_feed_spec. Targeted
-- replace of the one wrong sentence, not a rewritten description.
\i migrations/20260916030000_meta_destination_catalog_correction.sql

-- Ask SILO reliability (2026-09-16 audit). "Read-only" becomes a database
-- guarantee rather than a shape check on the statement text, so a write
-- reached THROUGH a volatile function (set_active_company is the live example)
-- is refused by the executor; and a chat request gets an id of its own, so
-- crash recovery asks for the answer to THAT request instead of the newest
-- answer to a question with the same words.
\i migrations/20260916120000_chat_readonly_query_read_only_txn.sql
\i migrations/20260916121000_silo_chat_audit_request_id.sql

-- Keep Ask SILO's claims tied to queried evidence (2026-09-16 traces). Adds
-- silo_chat_audit_log.diagnostics (per-query outcomes and context selection --
-- never result rows, size-capped in the edge function before insert), names it
-- into the view's explicit column list, and replaces the Meta ad-level card's
-- hardcoded coverage sentence with a measure-it-first instruction. Ends with
-- refresh_chat_schema_catalog(), which the new column makes necessary and
-- which preserves the curated descriptions above it.
\i migrations/20260916140000_silo_chat_evidence_diagnostics.sql
-- A job_type for the Meta creative destination backfill. The nightly asks
-- Meta about creatives only for ad ids inside its trailing window, which is
-- why 126 of 4,079 stored creatives had ever been requested and $5.3M of
-- SHARE spend sat on ads nobody had asked about. Its own job_type, not
-- meta_ads_kpis, so "did the nightly run" stays answerable from sync_jobs.
\i migrations/20260916150000_meta_creative_backfill_job_type.sql

-- The destination sources a catalog ad actually uses. Measured by the probe
-- on 2026-09-17: 14 of 14 unresolved high-spend ads HAD a destination, in
-- object_story_spec.template_data (catalog/DPA) or on the page post. Adds
-- template_data / template_card / page_post to the documented sources, and
-- removes effective_object_url, which this account refuses and never supplies.
-- Comments only.
\i migrations/20260917120000_meta_catalog_destination_sources.sql

-- Demand Planner: governed ledger for prospective forecast candidates, plus
-- the frozen Candidate_YoY_Shift_v1 (Youth, 30-day horizon) from saved report
-- f98754f7-47a6-4eeb-8a8b-eece9a069432. Adds forecast_candidate_ledger
-- (append-only, one row per candidate/category/horizon/cutoff per tenant),
-- forecast_model_baselines (the MEASURED 34.5% portfolio and 42.9% Youth
-- holdout figures, stored with their window rather than hardcoded in a gate),
-- the calculation, the idempotent writer, the maturity clock and the read-only
-- promotion gate. Touches no production forecast path and no PO table.
-- Idempotent: create-if-not-exists, create-or-replace, and the baseline seed is
-- ON CONFLICT DO NOTHING so re-applying never overwrites a re-measured value.
\i migrations/20260917140000_forecast_candidate_ledger.sql

-- Which product types are forecastable, modelled rather than hardcoded
-- (20260917180000_product_type_profile.sql). Replaces a literal exclusion list
-- in the buy report -- which was both incomplete (it missed Bundles &
-- Multi-Packs and custom_sale, and custom_sale was being published as a buy
-- recommendation) and specific to one tenant's checkout stack. Classification
-- is evidence-based (sells but never stocked and never purchased = a service or
-- fee line) with a per-company human override in product_type_profile.
-- Also drops the 'Youth' default from the three candidate functions, so a
-- component meant to serve any tenant stops naming one company's catalogue.
-- NOTE the three functions are DROP + CREATE, not CREATE OR REPLACE: Postgres
-- refuses to remove a parameter default from an existing function.
\i migrations/20260917180000_product_type_profile.sql

-- Tenant boundary hardening (20260917210000_tenant_boundary_hardening.sql).
-- Closes the paths that bypass RLS entirely: a SECURITY DEFINER function runs
-- as its owner, so its EXECUTE grant is the whole tenant boundary -- and
-- Supabase grants EXECUTE to `public` (anon + authenticated) on every new
-- function by default, which is how purge_better_reports_overlap (deletes any
-- tenant's sales_by_day) and backfill_company_entity_batch (stamps unclaimed
-- rows with ANY company id) ended up callable by anon. Both confirmed reachable
-- on production before this. Also removes the last two silent
-- coalesce-to-Baseballism fallbacks, in the two RPCs that GRANT MEMBERSHIP.
-- NOTE purge_better_reports_overlap is DROP + CREATE, not CREATE OR REPLACE:
-- Postgres refuses to remove a parameter default, and removing its default
-- company (Baseballism) is half the point.
-- The in-body guard reads current_setting('role'), NOT current_user -- inside a
-- definer function current_user is the OWNER, so a current_user guard is inert.
\i migrations/20260917210000_tenant_boundary_hardening.sql

-- entity_memberships: remove self-enrollment
-- (20260917220000_membership_self_enrollment.sql). `memberships_insert_self`
-- was a permissive INSERT policy whose whole WITH CHECK was `(user_id =
-- auth.uid())` -- it constrained WHO the row was about and said nothing about
-- WHICH COMPANY or WHICH ROLE, so any user could insert themselves into any
-- company as owner_admin. It is the one that DEFEATS the profiles fix in
-- 20260917210000 rather than sitting beside it: nothing is forged, the attacker
-- inserts a real membership row and then calls set_active_company(), which
-- validates membership against the row just created and performs the write
-- itself. Measured on production with 20260917210000 applied first: one INSERT
-- plus one RPC gave 1,165,018 cross-tenant sales rows plus
-- can_manage_journal_entries() -- write access to the general ledger.
-- Nothing legitimate used it: every membership insert is SECURITY DEFINER
-- (handle_new_user, accept_org_invite, approve_access_request,
-- admin_update_profile, create_entity_with_owner) or service-role
-- (org-invite-redeem). SELECT is deliberately left alone -- the company picker
-- and login read this table.
\i migrations/20260917220000_membership_self_enrollment.sql

-- The forecast COMPETITION (20260918000000_forecast_method_competition.sql).
-- 20260917140000 freezes ONE method per cutoff; this adds the other three and,
-- more importantly, forecast_method_selections -- a record of WHICH method was
-- chosen, written before the cutoff it governs. A competition where every
-- forecast is frozen but the pick is not is unfalsifiable: any winner can be
-- named afterwards and the ledger cannot contradict it.
--
-- Loosens the ledger's Candidate_YoY_Shift_v1-specific provenance columns to
-- nullable so a second method can be stored, and REPLACES the guarantee they
-- carried with a method-agnostic one: every row must record
-- inputs_through_date, bound by a CHECK to be strictly before its own cutoff.
-- A nullable column in the old CHECK would have passed trivially on NULL.
--
-- Also re-copies record_forecast_candidate_run from 20260917180000 with the new
-- column added -- without that, the existing monthly job fails on its next run.
-- Idempotent: add-column-if-not-exists, create-if-not-exists, create-or-replace,
-- and the ledger view is dropped before each create (a create-or-replace cannot
-- widen or narrow a view's column list).
\i migrations/20260918000000_forecast_method_competition.sql

-- ── Guided company onboarding (2026-09-18) ─────────────────────────────────
-- Closes open self-signup at the trigger (handle_new_user drops its org_name
-- founding branch -- signUp is a public endpoint, so the login form was never
-- the gate), adds invite-gated company creation with an idempotent redeem,
-- per-company business timezone and declared currency, and drops the dead
-- create_entity_with_owner.
--
-- Idempotent: create-if-not-exists, create-or-replace, drop-policy-if-exists
-- before each create, and an on-conflict-do-nothing seed. Safe to re-run; the
-- regression suite applies it twice on every run for exactly that reason.
\i migrations/20260918120000_company_onboarding.sql

-- ── Stripe: subscription billing + Connect invoicing (2026-09-19) ──────────
-- Two Stripe surfaces that must never be confused: billing_* is what a TENANT
-- pays SILO (SILO's platform account), stripe_* is what a tenant's OWN
-- customers pay THEM (Connect Standard, no per-tenant key stored anywhere).
--
-- Every table is a read-only MIRROR: no client write policy exists on any of
-- them, and the SECURITY DEFINER sync functions are revoked from anon AND
-- authenticated, since Supabase's default privileges grant EXECUTE on new
-- public functions to both.
--
-- Idempotent: create-if-not-exists, create-or-replace, drop-policy/view-if-
-- exists before each create, an on-conflict-do-update catalog seed, and a
-- trigger loop that drops before creating. The regression suite applies it
-- twice on every run for exactly that reason.
\i migrations/20260919120000_stripe_billing_and_connect.sql

-- ── Customer accounts: SILO's first native customer master (2026-09-19) ────
-- Wholesale (and other) customers onboarded through a PUBLIC, token-gated
-- form. Note this is the first party table in the platform -- the accounting
-- foundation is a chart of accounts and balances and has no customers or
-- vendors -- so it is `customer_accounts` with an account_type rather than a
-- wholesale table with a boolean.
--
-- It LINKS to ar_customers, quickbooks_customers and stripe_invoice_customers
-- and writes to none of them: all three are mirrors owned by their syncs.
--
-- Two separations to preserve when editing: tax identifiers live in their own
-- narrower table so ordinary customer-directory access does not expose an EIN,
-- and approved terms / credit limit / price tier are written only by
-- approve_customer_account(), never by a submission.
--
-- REQUIRES 20260919120000 (stripe_connect_accounts, the sync functions and
-- can_manage_client_invoices), so it must stay after it in this file.
--
-- Idempotent: create-if-not-exists, create-or-replace, drop-policy/constraint-
-- if-exists before each create, an on-conflict-do-nothing bucket seed, and
-- trigger/grant loops that drop before creating.
\i migrations/20260919140000_customer_account_onboarding.sql
\i migrations/20260921120000_open_customer_applications.sql
\i migrations/20260921140000_open_applications_toggle.sql
\i migrations/20260921160000_archive_customer_accounts.sql
-- ── Pause legacy Slack (2026-09-22, #750) ─────────────────────────────────
-- Drops the seven trg_slack_* triggers, their functions and the daily cron
-- that called the unauthenticated notify-slack function. Idempotent.
-- (Missed from this file when #750 merged; added with the next migration.)
\i migrations/20260922023803_pause_legacy_slack_notifications.sql
-- ── Company document identity (2026-09-22) ────────────────────────────────
-- Legal name, ship-to and purchasing contact on company_settings, read by the
-- PO Builder vendor PDF instead of the Baseballism literals it printed for
-- every tenant. Additive; the Baseballism seed writes only where null.
\i migrations/20260922130000_company_document_identity.sql
-- ── Launch "products not known yet" (2026-09-22) ──────────────────────────
-- Three nullable launch_calendar columns + a stamping trigger, so the launch
-- form's intentional deferral stays visible for follow-up. Additive; no view
-- or measurement rule changes.
\i migrations/20260922150000_launch_products_unknown.sql

-- ── Workspace Settings administration (2026-09-20) ────────────────────────
-- Four SECURITY DEFINER functions behind the Workspace Settings Team and
-- Company tabs, plus the Silo Admin company list.
--
-- They exist because entity_memberships and entities take NO client writes
-- (20260917220000), and because the one existing way to change a role,
-- admin_update_profile(), also writes the GLOBAL profiles.role -- which
-- several gates read with no reference to which company you are in, so an
-- admin of one company could change what somebody may do in another.
--
-- REQUIRES 20260918120000 (is_owner_admin_of_active_company, platform_admins,
-- is_platform_admin, company_settings) and 20260919120000
-- (billing_subscriptions, joined by platform_list_companies), so it must stay
-- after both in this file.
--
-- Idempotent: create-or-replace only.
\i migrations/20260920120000_workspace_settings_admin.sql

-- ── entities: remove client UPDATE (2026-09-20) ───────────────────────────
-- Any member of a company -- a viewer included -- could rewrite its own row's
-- title, entity_key, meta and entity_type from the browser, going round
-- set_workspace_company_name entirely. entity_key and meta.nav_profile are
-- what resolveNavProfile() reads to decide whose menu a company is served.
--
-- Bounded to the caller's own tenant, so it is escalation inside a company
-- rather than a cross-tenant read. Nothing legitimate used the policies: every
-- write to this table is a SECURITY DEFINER function or the service role,
-- neither of which a policy or a grant on `authenticated` affects.
--
-- Idempotent: drop-if-exists plus revokes.
\i migrations/20260920130000_entities_update_lockdown.sql

-- ── Re-attach the company stamp triggers (2026-09-20) ─────────────────────
-- 20260919140000 added six customer_account* tables with `company_entity_id`
-- and no stamp trigger; verify_v2_schema.sql check 6 had been MISSING on every
-- drift run since. Idempotent and safe to re-run: the function drops and
-- recreates per table and skips inventory_on_hand / sales_by_day.
--
-- Keep this LAST. It stamps whatever company-scoped tables exist at the point
-- it runs, so a table added by a migration below it would be missed.
\i migrations/20260920140000_stamp_triggers_for_customer_accounts.sql

-- ── Stamp helper made genuinely idempotent + check 6 able to fail (2026-09-20)
-- The helper looped EVERY eligible table with DROP + CREATE TRIGGER (164 on
-- production), which CLAUDE.md's new checklist would have turned into 164
-- ACCESS EXCLUSIVE locks per future migration, held to COMMIT. It now touches
-- only tables missing or wrongly bound. And verify's check 6 compared counts
-- over two different sets, leaving permanent slack of 5 -- one through five
-- required tables could lose their trigger and it still read 'ok'. Both found
-- by the independent review on PR #736.
--
-- Must stay AFTER 20260920140000, which calls the old helper for the repair.
\i migrations/20260920150000_stamp_trigger_idempotent_and_verified.sql

-- ── Entity admin gate scoped to the entity (2026-09-20) ───────────────────
-- is_owner_admin() had no entity_id predicate: it asked "do I hold an
-- owner/admin membership ANYWHERE" and answered true for EVERY company. It
-- gated entities_select_access through can_access_entity() and was the entire
-- qual of entities_delete_admin_only, with DELETE still granted to
-- authenticated. Measured live: a BlockayOps-only admin listed all three
-- tenants. 20260913054723 fixed this same root cause for `profiles` only.
--
-- Also corrects the stale role vocabulary failing the OTHER way -- a gate on
-- role in ('owner','admin') matches no owner_admin row -- and revokes INSERT
-- and DELETE on entities, since founding and destroying a company are definer
-- function acts. Idempotent: create-or-replace, drop-if-exists, revokes.
\i migrations/20260920160000_entity_admin_gate_company_scope.sql

-- Canned report definitions only; deploy v3 company-calendar support first.
\i migrations/20260920075344_canned_report_accuracy.sql

-- ── Channel scope resolves from locations, not a literal (2026-09-20) ──────
-- The five wow_* RPCs carried a hardcoded `location_tag = 'online'` at seven
-- sites. That only ever matched because Baseballism named their online
-- location "online"; for a tenant whose codes are `chicago` and
-- `baseballismdsg_dsg` it matches nothing, and a Marketing page renders an
-- empty scope as a quiet week rather than as a misconfiguration.
--
-- 20260920170000 names the derivation (silo_location_slug /
-- silo_location_channel / silo_channel_location_tags) over the store_type the
-- Integrations location mapper has always written, and asserts the derived
-- online set equals the literal's set for every company before anything moves.
-- 20260920180000 then rewrites the five DEPLOYED bodies by assertion-guarded
-- string replacement -- never by retyping them, which is how wow_creatives
-- nearly lost two headline metrics. Both are idempotent and both refuse
-- rather than guess.
\i migrations/20260920170000_location_channel_resolver.sql
\i migrations/20260920180000_wow_channel_resolver.sql
-- ── Per-tenant notification sender and Reply-To (2026-09-20) ──────────────
-- Ten mail functions held one global SILO_MAIL_FROM and nine set no Reply-To
-- at all, so a reply about an invoice reached SILO rather than the tenant. The
-- From header is now built from the company's own title and the Reply-To from
-- company_notification_contacts, resolved at send time by
-- resolve_notification_sender(). The fallback chain ends at an owner-admin and
-- never at a SILO address. Idempotent: create-if-not-exists, create-or-replace.
\i migrations/20260920190000_notification_reply_contacts.sql
-- ── Prepared coding suggestions (2026-09-23) ─────────────────────────────
-- Claude's coding suggestions stored server-side, apart from accepted coding,
-- with a run log carrying per-phase timings and token counts. Accepting
-- re-checks the row and writes through apply_card_coding; approval and posting
-- are untouched. Idempotent: create-if-not-exists, create-or-replace.
\i migrations/20260923120000_card_coding_suggestions.sql
-- Background preparation: which rows still need a suggestion (derived, not
-- queued), leased claims so two workers never pay for the same rows, one
-- import per scheduler call, and closure of runs the gateway cut off.
\i migrations/20260923130000_card_coding_background_preparation.sql
\i migrations/20260923140000_card_coding_evidence_and_rules.sql

-- ── Meta ad preview links (2026-09-23) ────────────────────────────────────
-- meta_ad_creatives.preview_shareable_link (Meta's shareable fb.me preview of
-- the ad itself) plus a web-URL CHECK, and wow_creatives carries it as
-- 'preview'. wow_creatives is edited in place from its deployed definition,
-- asserted anchors, idempotent. Additive; no policy change.
\i migrations/20260923150000_meta_creative_preview_link.sql

-- ── Pipeline items from a PO: link + expected units (2026-09-23) ─────────
-- Data correction only. Links auto-added product_tracker items to the one PO
-- their note names, and replaces an expected_units that is one size line's qty
-- with that PO's total across every size line (plus the paired launch
-- readiness copy). Touches only still-unlinked items, so it converges after
-- one pass. No schema or policy change.
\i migrations/20260923160000_product_tracker_po_expected_units.sql
-- The two cases that one could not reach: an item holding a line of the same
-- product on ANOTHER new-product PO (the old sync matched by title across
-- POs), and items whose noted PO no longer carries the product, linked to the
-- one new-product PO that does. Converges after one pass.
\i migrations/20260923170000_product_tracker_moved_po_products.sql
-- One Pipeline item per product per PO (partial unique index), so two tabs
-- syncing the same PO cannot both add an item. Additive; re-runnable.
\i migrations/20260923180000_product_tracker_po_product_unique.sql
-- ...keyed on the COMPANY instead: one linked item per product, so two POs
-- carrying the same product cannot each add one either. Drops the per-PO
-- index above, which this one implies. Additive; re-runnable.
\i migrations/20260923190000_product_tracker_company_product_unique.sql
-- ── PO Report shipment audit (2026-09-23) ─────────────────────────────────
-- created_by / updated_by on incoming_shipments and incoming_shipment_lines,
-- stamped from the session by trigger. Additive; no policy change.
\i migrations/20260923160000_incoming_shipment_audit.sql
-- Follow-up: profile keys on the four audit columns + catalog refresh.
\i migrations/20260923170000_incoming_shipment_audit_fks.sql

-- ── Redo marketing reporting (2026-09-24) ─────────────────────────────────
-- Campaign + automation counts per message/channel/day from Redo's GraphQL
-- reporting API, service-role writes, newest run wins. Appends 'redo_marketing'
-- to the live sync_jobs job_type list. Additive; re-runnable.
\i migrations/20260924120000_redo_marketing_reporting.sql

-- ── Business-timezone sweep (2026-09-24) ──────────────────────────────────
-- Every day boundary reads the company's own timezone through the one helper
-- silo_company_timezone(); Pacific is its fallback and written nowhere else.
-- Unchanged for every existing company (all Pacific). The onboarding unlock
-- (130400) is last on purpose: it widens the accepted timezones only after
-- every site honours them. Re-runnable.
\i migrations/20260924130000_business_timezone_core.sql
\i migrations/20260924130100_business_timezone_seo.sql
\i migrations/20260924130200_business_timezone_forecast.sql
\i migrations/20260924130300_business_timezone_reporting.sql
\i migrations/20260924130400_business_timezone_onboarding.sql
\i migrations/20260925120000_silo_dashboards.sql
\i migrations/20260925130000_reporting_speed_and_labels.sql
\i migrations/20260925140000_redo_silo_reports.sql
\i migrations/20260925150000_marketing_inventory_reports.sql
\i migrations/20260925160000_seo_silo_report.sql
-- Company-specific Melio/BILL email intake. Historical Melio forwarding stays
-- available only for Baseballism until its workspace address is entered.
\i migrations/20260925181944_company_bill_pay_forwarding.sql
\i migrations/20260926120000_seo_competitor_serp_schema.sql
\i migrations/20260926140000_seo_serp_provider_sync.sql
\i migrations/20260926082115_product_workflow_preview.sql
\i migrations/20260927074820_product_studio_variant_spread.sql
\i migrations/20260926150000_seo_candidates_within_timeout.sql
\i migrations/20260926160000_seo_collection_candidates_within_timeout.sql
\i migrations/20260926170000_seo_serp_tactics.sql
\i migrations/20260926180000_seo_recommendations.sql
\i migrations/20260927120000_seo_recommendations_defend_requires_decline.sql
\i migrations/20260927140000_seo_recommendations_absence_fixes.sql
\i migrations/20260927160000_sales_by_day_card_channel_mapping.sql
\i migrations/20260927170000_seo_landscape_28d_rollup.sql
\i migrations/20260927190000_ad_studio.sql
\i migrations/20260928120000_shopify_client_credentials.sql
\i migrations/20260928140000_silo_chat_responses.sql
\i migrations/20260928150000_silo_chat_responses_company_scope.sql
\i migrations/20260928160000_ad_platform_oauth_reconnect.sql
\i migrations/20260928170000_nav_badge_counts.sql

\i migrations/20260929074429_on_deck_preview.sql
\i migrations/20260929171502_on_deck_inventory_lookup_index.sql
\i migrations/20260930000000_generate_po_from_concept_uniq.sql
\i migrations/20260930120000_product_studio_ready_for_po.sql
\i migrations/20260930150000_shopify_order_payment_terms.sql
\i migrations/20260930203350_saved_report_archive.sql
\i migrations/20261001120000_ai_credit_billing.sql
\i migrations/20261001130000_card_splits_safeupdate.sql

-- Public early-access queue only; no tenant/auth/invite/billing changes.
\i migrations/20261003221720_onboarding_interest_queue.sql

-- Early-access auto-invite: service-only functions; inert until ONBOARDING_AUTO_INVITE=true is set on the edge function.
\i migrations/20261019000000_onboarding_interest_auto_invite.sql

-- On Deck coding review: preview = rolled-back approval; approve/post bound to the reviewed hash.
\i migrations/20261004120000_on_deck_coding_review.sql

-- SILO daily ledger: categorized, settled transactions recorded per transaction, append-only.
\i migrations/20261005120000_silo_daily_ledger.sql
\i migrations/20261005130000_shopify_order_paid_at.sql

-- The two 2026-09-25 semicolon fixes were never included here, so a rebuild
-- from this file kept the ';' the read-only runner rejects. They run before
-- the tie-out refresh, which pins the reports as they are AFTER the fixes.
\i migrations/20260925193100_creative_report_semicolon.sql
\i migrations/20260925193200_inventory_summary_semicolon.sql
\i migrations/20261006120000_refresh_stale_report_tieouts.sql

-- Shopify-initiated install of the public app (additive; nothing calls it yet).
\i migrations/20261007120000_shopify_app_install.sql

-- Meta Ads OAuth state (additive; nothing calls it yet).
\i migrations/20261007130000_meta_oauth_states.sql

-- Card import approval: payable lines need a vendor, receivable lines a customer.
\i migrations/20261007180000_card_import_entity_kind_on_approve.sql

-- Security audit 2026-10-08: invites cannot grant owner / finance / exec /
-- admin department unless the sender owns the company; drops the retired
-- `using (true)` PO and Launch policies the includes above re-create; revokes
-- generate_next_po_name from anon.
\i migrations/20261008120000_security_audit_db_hardening.sql

-- ── Record the SILO report catalog cleanup (2026-09-22) ──────────────────
-- MUST STAY THE LAST INCLUDE. The logistics/ownership seed migrations above
-- upsert the catalog, so re-running this file without it re-creates the four
-- retired SILO reports, restores the long titles and re-points reconnected
-- widgets at deleted reports. This re-asserts production as of 2026-09-22.
-- scripts/tests/report-catalog-cleanup-database.test.mjs fails if anything
-- is included after it.
\i migrations/20261007031733_attribution_coverage.sql
\i migrations/20261008212803_on_deck_action_loop.sql
-- Backend admin RPCs: members of the active company only; Silo Admin lists accounts with no company.
\i migrations/20261009120000_workspace_admin_member_scope.sql
\i migrations/20261009171424_on_deck_source_date_once.sql
-- Hoists the channel resolver out of the seven row filters 20260920180000
-- introduced: STABLE is not cached, so the bare call re-ran once per scanned
-- row (14,960ms vs 110ms on one predicate). Must come AFTER 20260920180000,
-- which is what puts the bare calls there.
\i migrations/20261012180000_wow_channel_tags_hoist.sql
-- Materializes inventory_workboard_v behind a definer wrapper, refreshed by
-- the nightly sync. Speed only (~8.6s of database time per inventory page load
-- becomes an index scan); the rows are proved identical. Must come AFTER
-- 20260708050000/20260708060000, which create the two matviews it reads and the
-- wrapper pattern it follows.
\i migrations/20261012210000_inventory_workboard_matview.sql
-- First-connect auto sync: the queue a newly connected integration's first
-- full sync is claimed from, with the lease that stops two drainers running
-- the same import.
\i migrations/20261013060000_integration_bootstrap_jobs.sql
-- The marketing test record (and the schedule's link column). Must come AFTER
-- 20260927190000_ad_studio.sql, whose ad_ideas it references.
\i migrations/20261013120000_marketing_tests.sql
-- Reclassify a transaction in a posted period: a reviewed two-line journal
-- adjustment plus its record. Must come AFTER 20261005120000 (period lock) and
-- 20260912000000 (adjustment approval controls).
\i migrations/20261013180000_card_transaction_reclass.sql
-- Shopify order facts unique PER COMPANY, so one store can sync into two
-- companies without moving either one's orders.
\i migrations/20261013220000_shopify_order_facts_per_company.sql
-- Two-step login enforced by the server: the Data API pre-request hook and a
-- restrictive storage.objects policy. Affects only accounts with a verified
-- authenticator factor.
\i migrations/20261014000000_mfa_enforcement.sql
-- Every posted bank treatment can be reclassified, each held to its account
-- rule. Must come AFTER 20261013180000, whose two functions it replaces.
\i migrations/20261014020000_card_reclass_all_bank_treatments.sql
-- Posted journal adjustments mirrored into the SILO ledger (QuickBooks' date,
-- reversal on unpost). Must come AFTER 20261005120000 (ledger) and
-- 20261013180000 (reclasses, joined in silo_ledger_lines_v).
\i migrations/20261014040000_silo_ledger_mirror_journal_adjustments.sql
-- Scheduled CSV email for saved reports and dashboards: schedules,
-- optional member subscriptions, run log, recipient resolver and the
-- private export bucket. Must come AFTER 20260925120000 (dashboards) and
-- 20260918120000 (entity memberships).
\i migrations/20261013180000_report_email_schedules.sql
-- Adds the 'email' recipient kind so a schedule can also reach an address
-- outside the workspace. Replaces resolve_report_email_recipients() only, so
-- it must come after the migration that creates it.
\i migrations/20261014060000_report_email_external_recipients.sql
-- Per-company choices for a report location slicer. Reads `locations` and
-- `sales_by_day`, so it must come after both exist.
\i migrations/20261014080000_report_location_filter.sql
-- Declares {{location}} on Sales by Location and Top Products and
-- regenerates their tie-outs. Needs the view above, and must come after
-- the migrations that seed those two reports.
\i migrations/20261014090000_report_location_parameter.sql
-- Rewrites the view above so its fallback is driven from `entities` through a
-- LATERAL. Same rows; 16s -> 15ms under RLS, which is what puts it inside the
-- browser's 8s statement timeout.
\i migrations/20261014180000_report_location_filter_speed.sql
-- On Deck editable review, recovery and exact destination links.
\i migrations/20261014120000_on_deck_review_action.sql
-- On Deck: a routine data sync warns instead of disabling a draft.
\i migrations/20261015013000_on_deck_evidence_drift_warns.sql
-- On Deck: the freshness fingerprint stops scanning search_console_page_daily
-- and sales_by_day, and is resolved once per workflow. Must come AFTER
-- 20261009171424 and 20261015013000, both of whose bodies it replaces.
\i migrations/20261016170000_on_deck_source_version_cheap.sql
-- When SILO starts posting a bank or card account (card_sources.posting_start_on):
-- approval refused for earlier periods, those periods out of On Deck, and their
-- ledger entries reversed by a paged RPC. Must come AFTER 20261005120000
-- (silo_ledger_start, which it replaces) and 20261004120000, which defines
-- on_deck_coding_items and card_import_batches_v, both of which it replaces.
\i migrations/20261015020000_card_posting_start.sql
-- Who keeps the books, company-wide (accounting_settings.bookkeeping_mode).
-- Must come AFTER 20261015020000: it replaces silo_ledger_start and
-- card_posting_start_refusal, which that migration defines.
\i migrations/20261015190000_bookkeeping_mode.sql
-- admin_update_profile refuses to grant or strip owner_admin (security audit
-- 2026-10-14, Critical 4). Replaces the function body only. Must come AFTER
-- 20261009120000, whose version of admin_update_profile it replaces, and after
-- 20260918120000, which defines is_owner_admin_of_active_company().
\i migrations/20261019180000_admin_update_profile_owner_escalation.sql
-- The developer platform's permission layer: silo_api_grants, the two
-- integration roles, the grant/scope/company resolvers, silo_api_run_report
-- and the Storage refusal. Must come AFTER 20261014000000 (whose
-- silo_check_request and mfa_session_satisfied bodies it replaces) and after
-- 20261014090000/20261014180000, which define the report rows it reads.
-- Applying it turns NOTHING on: the OAuth server, the OAuth client and the
-- access-token hook are dashboard settings, so without them no token can
-- carry client_id and every branch it adds is unreachable.
\i migrations/20261020030000_developer_api_integration_access.sql
-- PR1's half of the same feature: the 30-day idle disconnect. Must come AFTER
-- 20261020030000, whose silo_api_grant(), silo_api_access_token_hook() and
-- silo_api_run_report() bodies it replaces. Applying it turns nothing on
-- either, for the same reason.
\i migrations/20261028070000_developer_api_idle_disconnect.sql
\i migrations/20261029234000_developer_api_client_for_authorization.sql
-- The report catalog, so a connection (an MCP client above all) can find out
-- which reports it may run. Must come AFTER 20261020030000, whose
-- silo_api_path_allowed() it replaces and whose silo_api_exec role owns it.
\i migrations/20261030050000_developer_api_report_catalog.sql
-- Sales by Channel gains a units column (from shopify_order_lines) and a
-- channel slicer, plus silo_report_channels_v. Must come AFTER 20260920075344,
-- whose version of the query and tie-out it replaces. It sits BEFORE the
-- catalog cleanup because that one must stay the last include
-- (supabase/CLAUDE.md), which is also why the cleanup's own description string
-- for this report was updated to match: otherwise a full re-run would end by
-- putting the pre-units wording back.
\i migrations/20261021200000_channel_report_units_and_slicer.sql
-- Instagram account profile + account-level daily reach + Facebook Page posts.
-- Independent of every other include: three new tables, no view or function
-- touched. Before the catalog cleanup only because that must stay last
-- (supabase/CLAUDE.md).
\i migrations/20261026210000_meta_organic_profile_and_page_posts.sql
-- Freight bookings above the shipment, and the single arrival date every PO
-- surface reads. MUST come after the PO builder sections above, because it
-- CREATE OR REPLACEs v_po_incoming_summary, v_po_header_summary,
-- v_po_open_planning_lines, v_po_shipment_lines and v_launch_po_product_lookup
-- -- a re-run of an earlier include would otherwise put the pre-arrival
-- definitions back. It also rewrites three logistics reports and their
-- tie-outs, so it stays before the catalog cleanup, which must be last
-- (supabase/CLAUDE.md).
\i migrations/20261028220000_shipment_bookings_and_po_arrival.sql
-- Payment requests accept 'payroll_payment' as a payment type. Independent of
-- every other include: it only drops and recreates
-- payment_requests_payment_type_check. Before the catalog cleanup only
-- because that must stay last (supabase/CLAUDE.md).
\i migrations/20261029170000_payment_request_payroll_payment_type.sql
-- The Ad Studio idea bank gains a 'testing' stage before 'approved'. MUST come
-- after 20260927190000_ad_studio.sql, which creates ad_ideas, its status CHECK
-- and ad_ideas_guard() -- this one recreates both. Before the catalog cleanup
-- because that must stay last (supabase/CLAUDE.md), and also because it
-- rewrites ad_ideas's Ask SILO description to list the new stage.
\i migrations/20261029180000_ad_ideas_testing_status.sql
-- The idea in Testing names what it is testing (ad_ideas.testing_element).
-- MUST come after 20260927190000_ad_studio.sql, which creates ad_ideas. It is
-- independent of the stage migration above, but is included after it because
-- both rewrite ad_ideas's Ask SILO description and the LAST one wins -- this
-- one's text names the column. Before the catalog cleanup, which must stay
-- last (supabase/CLAUDE.md).
\i migrations/20261029210000_ad_ideas_testing_element.sql
-- The moderator on a TikTok Live slot and their $25 hour. Independent of every
-- other include except that it DROPS AND RECREATES live_sessions_v, so it must
-- come after the inline TikTok Live sections above (a re-run of those would
-- otherwise put the pre-moderator view definition back). It changes nothing
-- about payment_requests: both moderator pay routes are request types the
-- constraint already allows. Before the catalog cleanup only because that must
-- stay last (supabase/CLAUDE.md).
\i migrations/20261029190000_live_schedule_moderator_payout.sql
-- Ask SILO's schema catalog: name the real order-date column on
-- shopify_orders / shopify_order_lines (created_at is SILO's row-insert time,
-- which a backfill makes useless as a date filter), and give keywords and a
-- description to the twelve relations the 2026-10-29 audit found Ask SILO
-- querying and failing on. Data-only, idempotent, keyed by relname: three
-- guarded appends and nine absolute sets, so a re-run is a no-op. Companion to
-- the schema-map-lib.mjs change, which puts exact column names on every index
-- line -- that cures a guessed name but not a real column that means something
-- else, which is what the first two statements are for. MUST come after
-- 20260821210000_silo_chat_schema_catalog.sql (creates the table and the
-- refresh), and after any migration that rewrites one of these twelve
-- descriptions, since the last writer wins. Before the catalog cleanup, which
-- must stay last (supabase/CLAUDE.md).
\i migrations/20261029230000_chat_catalog_date_columns_and_gaps.sql
-- Work-queue SILO reports: Open work, Launches next 30 days and Accounting
-- close status, three system rows plus their seven tie-outs. Data-only and
-- idempotent (fixed ids, upsert, tie-outs rewritten for these ids only). Needs
-- silo_report_tieouts (20260920*) and the launch, payment-request, card and
-- journal tables. Before the catalog cleanup, which must stay last.
\i migrations/20261030060000_work_queue_reports.sql
-- MCP report speed: RLS policies on the report tables rewritten to evaluate
-- active_company_id() and the role gates once per query, the connection touch
-- takes SKIP LOCKED, silo_integration statement_timeout 30s. Idempotent.
-- Needs silo_api_touch_grant (20261028070000). Before the catalog cleanup.
\i migrations/20261030070000_mcp_report_speed.sql
-- Open work lists On Deck drafts that are ready, need info or failed (scoped
-- by on_deck_proposals' own policy: company + reviewers). Updates report
-- c7...01 and rewrites its tie-outs (8 across the work-queue reports). Needs
-- 20261030060000. Before the catalog cleanup.
\i migrations/20261030080000_open_work_on_deck.sql
-- Read-only query runner refuses set_config (which switches auth.uid(), so
-- RLS identity) and functions that run SQL text. Replaces
-- chat_run_readonly_query in place (grants kept). Before the catalog cleanup.
\i migrations/20261030100000_readonly_query_refuse_identity_switch.sql
-- Developer API / MCP: list and run a company's own saved reports (RLS
-- decides which), every report in a READ ONLY transaction, a second catalog
-- overload for company reports. Then deploy `mcp`. Before the catalog cleanup.
\i migrations/20261030090000_developer_api_company_reports.sql
-- Developer API / MCP query tool: data:read scope, describe_tables and query
-- (read-only SQL as the person under RLS, Ask SILO's catalog only). Needs
-- 20261030100000. Then deploy `mcp`. Before the catalog cleanup.
\i migrations/20261030110000_developer_api_query_tool.sql
-- Payment requests: completed, workflow_status and date_completed kept in sync
-- by a BEFORE trigger, plus a one-off backfill of the rows that were stored
-- completed-and-'new' (65 on Baseballism) and the completed rows with no
-- date_completed. Frontend-only otherwise; no deploy needed.
\i migrations/20261030120000_payment_request_completion_status_sync.sql
-- Product samples: entering a pipeline stage stamps its paired date
-- (received_at / warehouse_ready_at / picked_up_at) via a BEFORE trigger, plus
-- a backfill of the stranded rows from product_sample_activity (169
-- warehouse_ready and 6 picked_up on Baseballism). Frontend-only otherwise; no
-- deploy needed. Before the catalog cleanup.
\i migrations/20261030130000_product_sample_stage_dates.sql
-- launch_product_readiness_v: live_status derived from the catalog, because
-- nothing writes the stored column (all 224 rows read 'not_live' while 46 of
-- those products are published). Describes the view and warns on the base
-- table in the chat/MCP catalog, so it must run BEFORE the catalog cleanup.
\i migrations/20261030140000_launch_product_readiness_live_derived.sql
-- Catalog text only (no row changes): the four status traps that are not
-- SILO's to fix -- launch_calendar.status never advancing, po_headers having
-- no arrival date (po_status_history does), cancelled Shopify orders keeping
-- their financial_status, and Redo return status existing at two grains.
-- Describes po_status_history, incoming_shipments and redo_return_items, which
-- had none. Must run BEFORE the catalog cleanup.
\i migrations/20261030150000_catalog_status_traps.sql
-- Connect AI: name a colleague's connection (application and approver) for
-- owner_admins, scoped exactly like silo_api_grants_select. No deploy.
\i migrations/20261030190000_developer_api_connection_labels.sql
-- One live connection per person per APPLICATION, not per client
-- registration: every MCP client registers itself afresh on each connect, so
-- the old (client_id, user_id) rule never fired and connections accumulated
-- (Travis held four live Cursor connections). Adds app_key, collapses the
-- duplicates that already exist to the one most recently used, and keys
-- consent on the application. Per user, never per company. No deploy.
\i migrations/20261102180000_developer_api_one_connection_per_app.sql
-- Windsor tenant broker, test phase: link tokens and attributed accounts for
-- the windsor-broker edge function (/v2/windsor-test.html). Turns nothing on
-- by itself. Deploy windsor-broker and set WINDSOR_API_KEY to use it.
\i migrations/20261102220000_windsor_connections.sql
-- Windsor sync: klaviyo_performance_daily, sync bookkeeping on
-- windsor_linked_accounts, sync_jobs job_type windsor_sync. Turns nothing on:
-- the windsor-sync workflow needs the WINDSOR_API_KEY repo secret.
\i migrations/20261103060000_windsor_sync.sql
-- Hand-entered days for a Plaid-fed account: a third origin that belongs to
-- the account but carries no provider id, the gated RPC that creates one, and
-- the claim that lets the feed take such a row over -- keeping its coding --
-- when it finally delivers that day. Closes the gap PR #1100 could not: the
-- provider itself having nothing for days the bank does have. No deploy.
\i migrations/20261103070000_plaid_manual_days.sql
-- Windsor any connector: windsor_metrics_daily for connectors with no table of
-- their own; marketing_kpis_daily.platform becomes a name-shape check.
\i migrations/20261103080000_windsor_any_connector.sql
\i migrations/20261103201000_windsor_sync_consent.sql
\i migrations/20261103210000_windsor_live_mcp.sql
\i migrations/20261103230000_windsor_live_mcp_activity.sql
-- Business meaning in the schema catalog for the 60 relations bots ask about
-- (ledger, payroll, AR, AP, landed cost, reorder, work) and is_hidden on 11
-- install/claim/staging tables plus one credentials table. Catalog text only;
-- no business row changes, no deploy. Before the catalog cleanup.
\i migrations/20261103190000_chat_catalog_coverage.sql
-- Clearing pending rows an abandoned feed will never retire: a gated,
-- audited function that removes only excluded, unapproved rows on an account
-- the provider has said nothing about for days. Makes hand-entered days safe
-- on an account with orphaned pending rows. No deploy.
\i migrations/20261103200000_plaid_discard_stale_pending.sql

-- Where the daily integration reconciler's verdicts land (integration_feed_health),
-- the view and SILO report that show them, and the catalog text that sends a bot
-- there before it calls data missing. Also strips the dated staleness notes from
-- 20261103190000 and stops silo_ledger_lines_v calling itself the books. Needs
-- 20261103190000. No deploy; the reconciler runs from the Integration reconcile
-- workflow. Before the catalog cleanup.
\i migrations/20261103220000_integration_feed_health.sql
-- 20261103233717: neutral view connected_source_metrics_daily_v, vendor-named
-- tables hidden from the chat catalog / MCP allowlist, descriptions rewritten
-- without the vendor's name. Needs 20261103080000. No deploy.
\i migrations/20261103233717_connected_sources_neutral_names.sql
-- Meta custom conversions and custom pixel events: two new tables and a view
-- (meta_custom_conversion_daily, meta_custom_conversions,
-- meta_custom_conversion_daily_v) for the events the ads sync used to read out
-- of Meta's response and discard. Purely additive -- no existing marketing
-- table is altered. Owes a deploy of ad-platform-sync-run (its vendored copy of
-- the sync core changed). Before the catalog cleanup.
\i migrations/20261104000500_meta_custom_conversions.sql
-- Reach and frequency columns on marketing_kpis_daily and
-- meta_ad_performance_daily (nullable, additive) plus the catalog note that
-- neither may be summed or averaged. Owes the same ad-platform-sync-run deploy
-- as 20261104000500. Before the catalog cleanup.
\i migrations/20261104001000_meta_reach_frequency.sql
-- Takes the default insert/update/delete grant off the two custom-conversion
-- tables (RLS already refused those writes; this is the posture
-- verify_v2_schema.sql asks for). Needs 20261104000500. No deploy.
\i migrations/20261104003000_meta_custom_conversions_revoke.sql

-- Workspace module menu preferences (no entitlement enforcement).
\i migrations/20261104014709_workspace_module_visibility.sql
-- Up to silo_api_app_connection_limit() (3) live connections per person per
-- APPLICATION, in numbered slots, instead of one: claude.ai web, the Claude
-- desktop app and Claude on a phone all key to claude|claude.ai, so
-- one-per-application ended the connection on the other devices every time
-- somebody connected. Adds slot, replaces silo_api_grants_one_live_app with
-- silo_api_grants_one_live_slot, and makes consent clear authorizations that
-- never received a token before evicting the least recently used one. Needs
-- 20261102180000. Nothing about the policy changes (2FA approval, 90-day
-- maximum, 30-day idle, fail closed). No deploy.
\i migrations/20261104020000_developer_api_app_connection_slots.sql

-- One row per authorized AI-connection call (silo_api_call_log), recorded
-- inside silo_api_require_scope() -- which every tool begins with -- so a tool
-- added later is covered too. Also makes every tool count as activity for the
-- 30-day idle policy, which only the query and report tools did. No deploy.
\i migrations/20261103240000_api_call_log.sql

-- The other half, and it is required: PostgREST picks a request's access mode
-- from the function's volatility rather than from the HTTP verb, so a STABLE
-- function runs in a read-only transaction on POST as well -- and
-- silo_api_describe_tables and both silo_api_list_reports were STABLE, so they
-- recorded nothing at all (measured on production 2026-11-04). This declares
-- those three VOLATILE; their bodies do not change. A GET of them is answered
-- 405 from here on; every known caller POSTs. No deploy.
\i migrations/20261104030000_api_call_log_catalog_tools.sql
-- One product, one title. sales_by_product_title_daily_mv resolved the title
-- from products_master alone, which is UNIQUE (company, sku) while the catalog
-- sync runs once per STORE -- so a SKU carried by two stores took whichever
-- store synced last (alphabetical by shop_domain), and one product split across
-- two titles in every title-grouped report: Ask SILO read 151 units for a youth
-- hoodie that sold 430. The title is now resolved per (company, sku) from
-- shopify_product_skus, preferring the published store copy, with
-- products_master and then sales_by_day.product_name as fallbacks. Same select
-- list, grain, grants and refresh function; the matview is rebuilt under a
-- temporary name and swapped, so the two views that read it are recreated.
-- No deploy.
\i migrations/20261104193000_product_title_canonical.sql

-- work:write, part one: a SILO AI connection can open a task, and nothing
-- else. Adds the work:write scope to the consent allowlist, silo_api_writes
-- (the ledger that gives a retry the first task back, caps a connection at
-- silo_api_write_cap() writes a rolling day, and is what a usage bill would
-- read), silo_api_create_task(), silo_api_report_hint() (so a task that is
-- really a request for a report comes back with the report), the pause switch
-- silo_api_set_writes_paused(), and created_by_grant_id / created_via /
-- created_by_app on launch_tasks so the task list can say "Via <app>". The
-- integration role holds no table privileges, so the function is the entire
-- door; `authenticated` is deliberately NOT granted it. Needs 20261103240000
-- and 20261104020000. The MCP tool that calls it needs a deploy of the `mcp`
-- function; until then the migration changes nothing a bot can reach.
\i migrations/20261104230000_api_work_write_tasks.sql

-- The follow-up to the first live test of that migration. Two silences:
-- silo_api_consent() dropped a scope it did not recognise instead of refusing
-- (an approval with the write box ticked stored read scopes only, from a
-- browser running an older cached v2/api-connections.js), and the MCP server
-- advertised the write tool to every connection, so a client showed
-- "Write/delete tools 1" for a read-only grant. Adds silo_api_scopes() and its
-- path, and makes an unrecognised scope a refusal. Needs 20261104230000.
-- The tool-list half needs a deploy of the `mcp` function.
\i migrations/20261104234500_api_consent_strict_scopes.sql

-- An answer beats a task. The same live test showed a bot creating a task for
-- a colleague while holding the report that answered the request, and reading
-- the retired AR import (frozen when wholesale/AR moved onto Shopify order
-- status) as if it were current. create_task now returns the report and
-- creates nothing on a strong match (confirm overrides), the retired ar_*
-- relations leave the index bots and Ask SILO are shown, shopify_orders_v says
-- where receivables live, and report search ranks by relevance instead of by
-- what changed last. Needs 20261104230000. Needs a deploy of the `mcp`
-- function for the confirm argument and the new tool text.
\i migrations/20261105000000_bot_answers_before_tasks.sql

-- Point at the dashboard, not one tile of it: the hint and the report search
-- now carry the dashboard a report is tiled on, where the caller may see it,
-- and the gate's own sentence tells the bot to send that link. Needs
-- 20261105000000. Needs a deploy of the `mcp` function for the guide text.
\i migrations/20261105003000_report_hint_dashboard.sql

-- The nightly drift check's API-surface list did not know about the write
-- tool: silo_api_create_task and silo_api_scopes join it (both are on the
-- PostgREST path allowlist), and silo_api_write_cap loses a grant to the
-- integration role that nothing ever used. No deploy.
\i migrations/20261105063000_integration_grants_api_surface.sql
-- 20261105070000: catalog text for connected_source_metrics_daily_v, now that
-- any connected source syncs and a natively synced platform can appear in both
-- tables. Catalog text only, no schema change. No deploy.
\i migrations/20261105070000_connected_source_any_platform.sql
-- 20261105080000: products_master.product_title becomes ONE canonical title
-- per (company, sku) -- the same resolution the sales rollup uses -- so the
-- Catalog tab, PO builder, launch-calendar picker, SEO Studio and v3 report
-- builder stop showing whichever store synced last. Backfills on apply and
-- runs at the end of every Shopify sync. No deploy.
\i migrations/20261105080000_products_master_canonical_title.sql
-- 20261105090000: the catalog called shopify_order_lines.title "reliable",
-- which invited the one query that still splits a product after the canonical
-- title fix. Catalog text only, no schema change. No deploy.
\i migrations/20261105090000_order_line_title_not_canonical.sql
-- 20261109040000: Klaviyo as a native integration pillar -- its own connection
-- (a pasted private key or an OAuth grant), klaviyo_messages,
-- klaviyo_message_performance, klaviyo_flow_daily and their two
-- security_invoker views, plus 'klaviyo' appended to sync_jobs.job_type and to
-- integration_bootstrap_jobs.integration. Applying it turns nothing on: no
-- connection exists, and the sync reads only rows with sync_enabled. Needs a
-- deploy of klaviyo-oauth-start, klaviyo-oauth-callback (NO JWT) and
-- test-klaviyo-connection before the UI's buttons work.
\i migrations/20261109040000_klaviyo_native_integration.sql

-- 20261110010000: Klaviyo audiences and account currency -- klaviyo_audiences
-- (the account's lists and segments, by name), klaviyo_messages.audiences (who
-- a campaign went to) and klaviyo_connections.account_currency (the account's
-- own preferred_currency, which Klaviyo SMS cost is reported in). Additive and
-- idempotent. Needs 20261109040000 first. Deploy integration-sync-kick and
-- test-klaviyo-connection after it, so the sync writes audiences and the
-- connection test stores the currency.
\i migrations/20261110010000_klaviyo_audiences.sql

-- 20261109210000: the three Klaviyo SILO reports (Performance, the flows-only
-- revenue trend, Email vs SMS) and their tie-outs. Data only -- three rows in
-- silo_chat_saved_reports and three in silo_report_tieouts, idempotent on
-- re-apply. No deploy. Needs 20261109040000 first, for the views it reads.
\i migrations/20261109210000_klaviyo_silo_reports.sql

-- 20261109230000: the Klaviyo totals report the KPI tiles read, and the Klaviyo
-- tiles on the Marketing system dashboard. Data only, no deploy. Needs
-- 20261109210000 (the reports the tiles read) and 20260925193000 (the board).
\i migrations/20261109230000_klaviyo_dashboard_tiles.sql
-- 20261110024500: which Shopify stores feed Attribution reporting, chosen in
-- Workspace Settings. One additive column on company_settings. Reporting only:
-- it never gates collection. No deploy.
\i migrations/20261110024500_attribution_reporting_stores.sql

-- 20261110083000: Shopify order discount codes and refunds -- shopify_orders
-- gains discount_codes (jsonb, the codes on the order) and refunded_subtotal
-- (merchandise refunded, tax excluded), plus shopify_order_discount_codes_v.
-- Both columns start NULL (not captured) and fill on the next order sync; no
-- new Shopify scope. Deploy ad-platform-sync-run, whose pinned copy of the
-- sync core writes them; the nightly GitHub Actions sync needs no deploy.
\i migrations/20261110083000_shopify_order_discount_codes.sql

-- 20261110084000, 085000, 086000: Affiliate Studio -- programs, discovery,
-- prospects and the do-not-contact list, affiliates, codes, links and
-- outreach (084000); attribution, the append-only commission ledger, review
-- periods and manual payouts (085000); the affiliate portal's service-role
-- functions and transactional mail log (086000). Apply in this order, after
-- 20261110083000. Applying them turns nothing on: no program exists, and
-- discovery runs only for an active program with an enabled search. Deploy
-- affiliate-portal and affiliate-invite for the signup, portal and invite
-- buttons to work.
\i migrations/20261110084000_affiliate_studio.sql
\i migrations/20261110085000_affiliate_studio_ledger.sql
\i migrations/20261110086000_affiliate_portal.sql
-- outreach:send (20261110093000): an opt-in developer-platform scope that lets
-- a person's own AI claim APPROVED affiliate outreach drafts, send them from
-- that person's own mailbox, and mark each sent with evidence. Needs the four
-- Affiliate Studio migrations above. Deploy the mcp function for the tools.
\i migrations/20261110093000_affiliate_outreach_send_scope.sql
-- Affiliate AI research (20261110100000): the AI credit feature check learns
-- 'affiliate_research' and the prospect source check learns 'ai_research'.
-- Needs the Affiliate Studio migrations above. Deploy affiliate-research after.
\i migrations/20261110100000_affiliate_ai_research.sql
-- Affiliate outreach HTML (20261110110000): each message a connection claims
-- also comes as branded HTML with the signup link as a button. Needs
-- 20261110093000. No deploy.
\i migrations/20261110110000_affiliate_outreach_html.sql
-- Follow-up outreach (20261110120000): a second approved message to an email
-- the program already has reuses that affiliate record. Needs 20261110093000.
-- Deploy affiliate-invite for the export path.
\i migrations/20261110120000_affiliate_followup_outreach.sql
-- Outreach email button (20261110130000): the join button is an email-safe
-- table cell with the link also shown as text under it. No deploy.
\i migrations/20261110130000_affiliate_outreach_email_button.sql
-- Company logo (20261110140000): logo upload in Settings -> Company, shown in
-- affiliate outreach email. Deploy affiliate-portal for the join and portal pages.
\i migrations/20261110140000_company_logo.sql
-- Affiliate portal feed (20261110150000): Share tab in Affiliate Studio, feed
-- and code-carrying links in the portal. Deploy affiliate-portal.
\i migrations/20261110150000_affiliate_portal_feed.sql
-- Affiliate codes created by the person's own AI (20261110160000): codes:create
-- scope and tools, one store rule for affiliate links, ad pictures in the feed.
-- Deploy mcp, affiliate-portal and affiliate-invite.
\i migrations/20261110160000_affiliate_codes_via_ai.sql
-- Affiliate portal sign-in by email (20261110170000): a rep types their email
-- and is mailed a fresh portal link; statement gains sales_cents.
-- Deploy affiliate-portal.
\i migrations/20261110170000_affiliate_portal_signin.sql
-- Affiliate loop (20261110180000): joining queues a code for the company's AI,
-- a code going live emails the rep, commissions update nightly.
-- Deploy affiliate-invite and mcp.
\i migrations/20261110180000_affiliate_loop.sql

-- Affiliate portal brand switcher (20261110190000): a rep who reps several
-- brands switches in the page instead of going back to their inbox.
\i migrations/20261110190000_affiliate_portal_brands.sql

-- Affiliate rep photo and program outreach message (20261111020000): a rep
-- changes or removes their photo in the portal; a program sets the message
-- every new outreach draft starts from. Apply BEFORE deploying affiliate-portal.
\i migrations/20261111020000_affiliate_rep_photo_outreach_message.sql
-- Klaviyo catalog neutral name (20261111050000): the one bot-facing description
-- that still named the data vendor. Catalog text only; no deploy.
\i migrations/20261111050000_klaviyo_catalog_neutral_name.sql

-- Report speed (20261111053000, 20261111053100): Attribution vs Sales hoists
-- its channel lookup (it timed out for the largest tenant and ran the nightly
-- tie-outs out of time); Search Console gets covering indexes so SEO
-- Performance's Pages and Search queries read index-only. The index build
-- blocks Search Console WRITES for about a minute: apply outside 10:30-12:00 UTC.
\i migrations/20261111053000_attribution_report_channel_hoist.sql
\i migrations/20261111053100_search_console_covering_indexes.sql
-- 2026-11-11: the feed-health catalog entry learns 'not_configured', the
-- verdict for a connection whose setup was never finished. Catalog text only.
\i migrations/20261111180000_feed_health_not_configured.sql
-- 2026-11-11: the affiliate same-company twin becomes a callable function,
-- and affiliate_feed_items.program_id gets the twin it was missing.
\i migrations/20261111181000_affiliate_same_company_twins_function.sql
-- 2026-11-11: the Klaviyo performance report and its Marketing-board tile show
-- the audience a campaign was sent to. Replaces klaviyo_message_performance_v
-- (additive columns), rewrites that report's tie-outs (a report edit must
-- regenerate them or the nightly run goes STALE) and adds a third that catches
-- the audience lookup becoming a join. Catalog text only beyond that; no deploy.
\i migrations/20261111190000_klaviyo_report_audience.sql
-- 2026-11-11: serialize bookkeeping handover with every posting claim; checked mode edits.
\i migrations/20261111201400_bookkeeping_transition_safety.sql
-- 2026-11-11: company_settings.is_demo. A workspace kept for a vendor review
-- or a sales demo is not a customer, so the daily integration reconcile pass
-- skips it instead of reporting its deliberately empty connections as client
-- health. Column only, default false: every existing workspace keeps today's
-- behaviour and nothing in scripts/ names a company.
\i migrations/20261111234000_company_settings_is_demo.sql
-- 2026-11-12: the AI-connection call log counts a connection apart from tool
-- use (silo_api_connect, the MCP handshake's probe, which was logging as
-- "listed reports") and keeps failed calls (silo_api_record_failure, outcome =
-- 'error'), which used to roll back with the call. Owes one mcp deploy; either
-- order is safe.
\i migrations/20261112030000_api_call_log_connect_and_failures.sql
-- 2026-11-12: plaid_connections.auto_refresh_requested_at. A bank can stop
-- answering Plaid while every sync stays green, and only /transactions/refresh
-- makes Plaid go and ask it -- which was reachable only from a button. This
-- column is the cooldown that lets the scheduled sync make that request
-- itself, once per item per day. Column only, null for every existing
-- connection; owes a plaid-finance AND a plaid-scheduled-sync deploy, because
-- the scheduled function bundles the same handler.
\i migrations/20261112040000_plaid_auto_refresh_requested.sql
\i migrations/20261112050000_api_call_log_keep_history.sql
-- 2026-11-12: a partial index on the orders that carry a discount code. The
-- affiliate order -> code match filtered on that condition, which detoasted
-- discount_codes for every order in the window and took 6.8-12.3s against the
-- 8s statement timeout every caller shares, so on a high-volume store no
-- affiliate order could ever reach Studio. Index only, nothing rewritten; it
-- holds a brief ACCESS EXCLUSIVE lock on shopify_orders while it builds, so
-- apply it when a Shopify sync is not mid-run. No deploy owed.
\i migrations/20261112220000_affiliate_order_match_index.sql
-- 2026-11-13: four findings from the read-only security review of 2026-11-12.
-- (1) the shared read-only report engine now refuses the functions that make
-- the DATABASE issue an outbound request (pg_net, extensions.http*) or sleep,
-- which Ask SILO, every saved report, every v3 tile and the developer API's
-- `query` could all reach; (2) ar_sync_status_v stops serving the retired
-- Google Sheets publish-to-web URLs to anon, and they are cleared from the
-- stored row; (3) the plaintext OAuth tokens on quickbooks_connections,
-- klaviyo_connections and ad_platform_connections stop being SELECTable by the
-- browser roles, the way shopify_connections already was; (4) one SELECT
-- policy stops applying to PUBLIC. No deploy. Ships with the v2/integrations
-- change that makes the QuickBooks card name its columns -- apply this AFTER
-- that merges, or the card breaks on select('*') until it does.
\i migrations/20261113010000_security_review_fixes.sql
-- 2026-11-13: two company-specific literals in shared code become company
-- DATA. (1) payment_request_vendor_suggestions holds the vendor and
-- ambassador hints the Payment Request form suggests, which were 195 names
-- inside v2/purchase_request.html -- downloaded by every tenant's browser and
-- readable in the public repo, whatever the entity_key gate displayed. The
-- table is created EMPTY: seeding it is a separate data load, deliberately not
-- committed, or the names would just move to another public file. (2) the nav
-- profile moves to entities.meta.nav_profile, which nav-config.js already
-- checked first, so applying it changes nothing under the current code.
--
-- APPLY (2) BEFORE THE FRONTEND SHIPS. Unapplied, the new nav-config.js
-- resolves the grandfathered workspace to 'standard' and its sidebar loses
-- Reviews, Compensation, the TikTok schedule and the Marketing Report until it
-- is applied. Nothing is exposed and every URL still works. No deploy is owed
-- by either migration. The payment-request-forward-melio source changed in the
-- same PR (its per-company fallback was dead code and is gone), so a deploy of
-- that function is OPTIONAL and behaviour-neutral; until it is deployed the
-- drift check will name it.
\i migrations/20261113030000_payment_request_vendor_suggestions.sql
\i migrations/20261113040000_nav_profile_in_entity_meta.sql
-- 2026-11-13: affiliate payouts through PayPal -- the first rail that actually
-- sends money. The COMPANY's own PayPal business credentials pay the COMPANY's
-- affiliates; SILO's platform PayPal is never in the path and funds nothing.
-- Adds affiliate_payout_connections (credential, no client role may read it),
-- its status view, affiliate_payout_sends (one row per ATTEMPT, written before
-- the call so a timeout leaves evidence and blocks a blind retry), and two
-- service-role functions. affiliate_mark_payout_paid() still refuses every
-- non-manual method: a provider payout is recorded paid only from what the
-- provider answered. Apply BEFORE deploying affiliate-payouts and
-- affiliate-portal.
\i migrations/20261113050000_affiliate_paypal_payouts.sql
-- 2026-11-13: one nullable cursor column for the automatic backward attribution
-- history walk. Additive; until it is applied the coverage script plans no
-- history days and writes no such column.
\i migrations/20261113060000_attribution_history_cursor.sql
-- 2026-11-13: affiliates claim a launch, and see their own orders. A claim is
-- a hand up on a launch the brand SHARED -- it pays nothing and is not
-- exclusive -- which gives the affiliate that launch's product list and the
-- brand an Affiliates tab on the launch. affiliate_portal_orders() opens the
-- order list 20261110086000 deliberately withheld, limited to the affiliate's
-- own side of each order (day, order number, value, earned, paid): no customer
-- name, email, address or line items. Apply BEFORE deploying affiliate-portal.
\i migrations/20261113070000_affiliate_launch_claims_and_orders.sql
\i migrations/20261113080000_affiliate_auto_share_launches.sql
\i migrations/20261113093000_affiliate_product_seeding.sql
\i migrations/20261113094000_affiliate_seed_codes_via_ai.sql
\i migrations/20261113220000_affiliate_seed_sweep_refunds.sql
-- 2026-11-13: the journal -> source drill-down a connected AI reconciles with.
-- Two security_invoker views (every journal line of both kinds, and the
-- records behind each entry) plus the "Journal entries and their sources"
-- system report and its two tie-outs. Additive and read-only: no table, no
-- RPC, no scope, and no posting path changes. Calls
-- refresh_chat_schema_catalog() itself. No edge-function deploy is required
-- for it to work -- describe_tables and list_reports read the catalog live --
-- but deploying `mcp` adds the guidance that points a bot at it.
\i migrations/20261113200000_accounting_journal_drilldown.sql
\i migrations/20261113230000_accounting_drilldown_grants.sql
-- 2026-11-13: the Meta first-connect immediate import. Adds ad_sync_leases
-- (service-role only) plus the lease, targeted-claim and dispatch-reservation
-- RPCs every Meta sync path now shares, and the deferrals /
-- dispatch_requested_at columns on integration_bootstrap_jobs. Apply BEFORE
-- merging the runners and BEFORE deploying integration-bootstrap-wake and
-- ad-platform-sync-run: the missing RPCs fail closed.
\i migrations/20261113220322_immediate_meta_import_leases.sql
-- 2026-11-16: the portal feed asks affiliate_program_store_url() for its store
-- again. 20261113070000 and 20261113093000 each re-stated the feed from the
-- pre-20261110160000 text and silently carried back the body that guesses the
-- oldest active Shopify store. Function body only: no table, no grant widened,
-- no company named. The "Affiliate codes via AI" verify check reads ok after
-- it. No edge-function deploy is required (affiliate-portal calls the function
-- by name).
\i migrations/20261116060000_affiliate_portal_feed_store_guard.sql
-- Workspace profile editing cannot change global account activity.
\i migrations/20261116165355_workspace_profile_active_safety.sql
-- 2026-11-17: affiliate_notifications accepts 'signup_invite' (the emailed
-- onboarding invite). Apply BEFORE deploying affiliate-invite.
\i migrations/20261117020000_affiliate_signup_invite_mail.sql
-- 2026-11-17: affiliate_programs.shop_domains (which stores a program covers);
-- attribution and links honour it. No deploy needed.
\i migrations/20261117030000_affiliate_program_stores.sql
-- 2026-11-17: refunds keep being read after a store is unticked;
-- affiliate_notifications.payout_id (a paid payout is announced once).
-- Apply BEFORE deploying affiliate-invite.
\i migrations/20261117040000_affiliate_store_refunds_paid_notice.sql
-- 2026-11-17: affiliate content uploads (private bucket affiliate-content)
-- and the content bonus. Apply BEFORE deploying affiliate-portal.
\i migrations/20261117050000_affiliate_content.sql
-- 20261117090000: same-company twin keys on the content and payout-notice references.
\i migrations/20261117090000_affiliate_same_company_twins.sql
-- 20261117200000: codes named after the creator; 'seed_code' notices.
-- Apply BEFORE deploying affiliate-invite.
\i migrations/20261117200000_affiliate_creator_codes.sql
-- 20261117220000: receiving:write -- a connected AI drafts a delivery against
-- a purchase order and a person confirms it in PO Report. Apply BEFORE
-- deploying mcp, and the scope cannot be granted until it is applied.
\i migrations/20261117220000_receiving_write_scope.sql
-- 20261118010000: one affiliate per company, added to more programs, each
-- with its own rate. Apply BEFORE using Add to program in Affiliate Studio.
\i migrations/20261118010000_affiliate_add_to_program.sql
-- 20261118210000: seo_recommendations_v reads the keyword landscape once,
-- not twice, and materializes its People Also Ask aggregate. Apply to stop
-- /v2/seo-studio.html timing out at the 8 s authenticated limit.
\i migrations/20261118210000_seo_recommendations_single_landscape_read.sql
-- 20261119010000: a program's partnership agreement as a PDF; changing it is a
-- new terms version. Apply BEFORE deploying affiliate-portal.
\i migrations/20261119010000_affiliate_terms_file.sql
-- 20261119020000: affiliate portal links stay live; only sign-up links are
-- one-at-a-time (the sign-up button and welcome email were dead on arrival).
\i migrations/20261119020000_affiliate_portal_links_stay_live.sql
-- 20261119030000: a refund after approval stops a PayPal send or export.
\i migrations/20261119030000_affiliate_payout_recheck_reductions.sql
-- 20261119040000: refunds on credited orders of any age and on retired codes.
\i migrations/20261119040000_affiliate_refunds_any_age.sql
-- 20261119050000: where turning an ended code off in Shopify is recorded.
\i migrations/20261119050000_affiliate_codes_shopify_end.sql
-- 20261119060000: the portal says why an order's earnings are pending, approved or paid.
\i migrations/20261119060000_affiliate_portal_order_state.sql
-- 20261119070000: earnings, payouts and PayPal addresses are finance-only reads.
\i migrations/20261119070000_affiliate_finance_reads.sql
-- 20261120020000: ad_metric_adjustments — a company corrects a metric an ad
-- platform reported wrong (a conversion-value bug, a test campaign's revenue).
-- Corrections land on marketing_kpis_daily itself, so pages, reports, Ask SILO
-- and the MCP agree, and the platform's raw value stays in extra.silo_adjusted.
\i migrations/20261120020000_ad_metric_adjustments.sql
-- 20261120030000: a product the company itself shared is seeded without a
-- second approval -- the claim is created approved, with its one-use code.
\i migrations/20261120030000_affiliate_seed_shared_auto.sql
-- 20261120040000: scheduled report email -- the 4x2 cadence matrix, so "how
-- often" and "what time" are two controls. Needs the generic computeNextRunAt
-- (three copies) deployed with it.
\i migrations/20261120040000_report_email_cadence_matrix.sql
-- 20261120050000: Amazon Ads as the fourth ad platform -- the two platform
-- CHECKs, the profile/region pair on the connection, and the nightly's
-- job_type. Apply BEFORE deploying amazon-oauth-start / amazon-oauth-callback.
\i migrations/20261120050000_amazon_ads_connection.sql
-- 20261121210000: per-program staff scope and a per-creator audience on a
-- share. Both mean "everything" when null, so applying it changes nobody's
-- access until somebody narrows it deliberately.
\i migrations/20261121210000_affiliate_program_scoped_access.sql
-- 20261121230000: one person, one PayPal address, one email -- triggers, so
-- every write path including the deployed ones is covered.
\i migrations/20261121230000_affiliate_one_person_one_paypal.sql
-- 20261123210000: two cards (or bank accounts) may feed ONE QuickBooks
-- balancing account. The same card mapped twice is still refused, now by
-- configure_plaid_account, which can see the Plaid account's identity.
\i migrations/20261123200000_plaid_multiple_feeds_per_qbo_account.sql
-- 20261123210000: the past-customer badge -- a precomputed customer lookup per
-- company, and the matcher that badges a program's PROSPECTS against it (never
-- a scan of the customer base). Nightly job keeps the lookup current.
\i migrations/20261123210000_affiliate_past_customer_badge.sql
-- 20261124000000: a program-scoped manager may not move a creator who is in
-- programs they were not given, and recording "they asked to stop" is no
-- longer refused by the suppression guard it just wrote to.
\i migrations/20261124000000_affiliate_scope_and_outreach_fixes.sql
-- 20261124001000: the customer lookup's per-customer history pass carries the
-- predicate of the partial index it depends on, so the planner can use it.
\i migrations/20261124001000_customer_profile_index_predicate.sql
-- 20261124010000: the past-customer badge also matches the name in a creator's
-- HANDLE against customer names ("@emily_durrance"), since a discovered
-- creator's profile name is usually a channel name. Function-only.
\i migrations/20261124010000_affiliate_handle_name_match.sql
-- 20261124010000: Shopify customers -- marketing consent as it stands now,
-- its own sync job and scope, plus the consent columns it carries onto the
-- past-customer lookup. A store without read_customers is unaffected.
\i migrations/20261124020000_shopify_customer_marketing_consent.sql
-- 20261124140000: a live membership closes that person's open outreach, so a
-- recruiting message cannot sit waiting for somebody who already joined.
\i migrations/20261124140000_affiliate_outreach_close_when_joined.sql
-- 20261124030000: recruiting an existing customer -- source 'customer', an
-- email as a third way to be identifiable, and the program's own customer
-- outreach template. Same outreach flow after that, nothing forked.
\i migrations/20261124030000_affiliate_customer_outreach.sql
-- 20261124170000: Your Customers "Find their social accounts" -- one row per
-- press (progress, one running scan per program) and one per customer per
-- program (the queue, then the answer). Written only by affiliate-research.
\i migrations/20261124170000_affiliate_customer_social_scan.sql
-- 20261124190000: social finds you can trust -- why a profile is believed to
-- be the customer (match_basis), "Not them", and a one-time clear of the
-- pilot's results judged by the old rules.
\i migrations/20261124190000_affiliate_customer_social_trust.sql
-- 20261124210000: the customer scan is the company's, not a program's --
-- one answer per customer per company, one running scan per company, the
-- follower bar in entities.meta, a deleted program keeps the results.
\i migrations/20261124210000_affiliate_customer_social_company.sql
-- 20261124230000: Hunt queue mode -- the queued search's task id on the
-- customer's row, so a later run of the scan collects it.
\i migrations/20261124230000_affiliate_customer_social_queue.sql
-- 20261124235000: Find match score -- 0-100 on every find, a niche-word
-- signal, and one count search for a profile matched without a count.
\i migrations/20261124235000_affiliate_customer_social_score.sql
-- 20261125010000: customer consent rollup in resumable batches (the one-
-- statement rollup timed out for large companies).
\i migrations/20261125010000_customer_consent_batched_rollup.sql
-- 20261125020000: a card paydown matched to the bank payment that made it --
-- the bank side posts it, so the card row is excluded with that payment named.
-- The bank row is read, never written, so one already posted still settles it.
\i migrations/20261125020000_card_payment_match.sql
\i migrations/20261125060000_card_payment_match_both_sides.sql
\i migrations/20261125070000_card_payment_match_relink.sql
\i migrations/20261125080000_card_payment_match_either_side.sql
\i migrations/20261125090000_card_payment_match_names.sql
-- 20261125030000: View as rep -- a one-hour, read-only 'preview' portal link
-- staff mint for one affiliate; portal writes refuse it by construction.
\i migrations/20261125030000_affiliate_view_as_rep.sql
-- 20261125040000: Affiliate Studio spend -- one bill line (Find + Discovery),
-- each company's own nightly Find switch and limits, owner/admin-only edits.
\i migrations/20261125040000_affiliate_studio_spend.sql
-- 20261125100000: nightly Discovery -- its own switch and limits beside nightly
-- Find; a running run's spend so far counts toward its own limit.
\i migrations/20261125100000_affiliate_studio_nightly_discovery.sql
-- 20261125130000: saved rules categorize at bank sync without a page (only rows
-- no person has saved, only switched-on accounts), and an entry made by hand in
-- QuickBooks can be marked so no page can send it a second time.
\i migrations/20261125130000_rules_auto_apply_and_entered_by_hand.sql
-- 20261125140000: the continuous ledger counts a day of imported history once
-- (the newest import covering it), instead of once per overlapping import.
\i migrations/20261125140000_ledger_history_one_import_per_day.sql
-- 20261125150000: SILO's books read QuickBooks back each night -- a replaceable
-- mirror of QuickBooks' ledger per month, and silo_books_ledger_v on top of it.
\i migrations/20261125150000_quickbooks_ledger_mirror.sql

-- 20261125160000: the imported-history read policy asks who the reader is once
-- per query instead of once per row (same predicate, hoisted).
\i migrations/20261125160000_history_read_policy_once_per_query.sql

-- 20261125235000: the QuickBooks read-back can store a month on production (its UPDATE gets a
-- WHERE), a finance user can start a read (Mirror now), and an entry changed in QuickBooks can
-- be settled to QuickBooks' version. Must run AFTER 20261125150000, which it patches.
\i migrations/20261125235000_quickbooks_settle_and_mirror_now.sql

-- 20261127200000: the sent-entries check view answers inside a signed-in user's 8 s limit
-- (same rows; the chart is read once). Must run AFTER 20261125235000, which it replaces.
\i migrations/20261127200000_quickbooks_sent_entries_check_fast.sql

-- 20261127213000: SILO against QuickBooks account by account (QuickBooks' own balances per
-- month beside the ledger lines, and the views that compare them with SILO's books). Must run
-- AFTER 20261125150000 (its tables and due function) and after silo_books_ledger_v exists.
\i migrations/20261127213000_quickbooks_balance_check.sql

-- 20261125210000: a decision per customer find (Shortlisted / Not a fit / Do
-- not contact), so worked finds leave Affiliate Studio's working lists.
\i migrations/20261125210000_affiliate_customer_review.sql
-- 20261125230000: a price offered for one affiliate post (accepted in their
-- portal), and the views / engagement SILO reads for a YouTube post link.
\i migrations/20261125230000_affiliate_content_offers_stats.sql
-- 20261125233000: same-company twins and program-scope triggers on the
-- customer-find tables; two trigger functions lose their client grants.
\i migrations/20261125233000_affiliate_customer_tables_guards.sql
-- 20261125234500: po_status:write -- a connected AI moves a purchase order to
-- one of the steps the company allows (po_status_options), applied straight
-- away with no second confirmation, recorded in po_status_changes. Apply
-- BEFORE deploying mcp, and the scope cannot be granted until it is applied.
\i migrations/20261125234500_po_status_write_scope.sql
-- 20261126000500: takes back the grants Supabase's default privileges handed
-- anon and authenticated on po_status_options / po_status_changes.
\i migrations/20261126000500_po_status_tables_revoke_defaults.sql
-- 20261128040000: the landed-cost bill bank. A freight / duty invoice is a row
-- sourced from its inventory_freight payment request (landed_cost_bills) and is
-- SPENT across purchase orders and containers (landed_cost_allocations), guarded
-- so the shares can never exceed the bill. Backfills bills from existing payment
-- requests without moving any PO's freight number, and restores the po_lines
-- unit costs the old "push landed cost" default overwrote.
\i migrations/20261128040000_landed_cost_bill_bank.sql
-- 20261128050000: po_email:send -- a person queues a purchase order's email to
-- its factory in /v2/factories.html, and their OWN AI takes it, sends it from
-- their OWN mailbox with the PO attached (po-document), and records what it
-- sent. SILO sends nothing. Apply BEFORE deploying mcp and po-document; the
-- scope cannot be granted until it is applied.
\i migrations/20261128050000_po_email_send_scope.sql
-- 20261129213000: the pay gate. A company created from here on gets a
-- seven-day trial (billing_company_gate, written by a trigger on entities) and
-- is then locked to Billing by the chrome until it subscribes;
-- billing_entitlement() is the one answer that decides, and
-- billing_trial_end_for_checkout() is what stripe-billing hands Stripe as an
-- absolute trial end. Companies that predate it have no gate row and are not
-- gated. REQUIRES 20260919120000 (billing_subscriptions).
\i migrations/20261129213000_pay_gate_trial.sql
-- 20261130043000: usage billed monthly on the card. Metering is unchanged
-- (ai_billing_settings stays in 'shadow': priced and recorded, nothing held);
-- what is new is billing_usage_settings, one switch and ceiling per workspace,
-- and billing_usage_postings, one row per workspace per day per line, whose
-- primary key is what stops a retried night billing a day twice and whose
-- CHECK holds micros + carried = cents * 10000 + remainder. The nightly
-- billing-usage-post function reads billing_usage_next_due() and writes through
-- billing_usage_record(), which recomputes every figure itself.
-- REQUIRES 20260919120000 (billing_subscriptions) and 20261001120000
-- (ai_credit_reservations).
\i migrations/20261130043000_billing_usage_invoicing.sql
-- 20261130200000: Shopify stopped accepting non-expiring Admin API tokens
-- from new public apps, so the public install now asks for an expiring one
-- and stores the refresh token beside it. Additive: a connection without a
-- refresh token keeps the token it already holds.
\i migrations/20261130200000_shopify_expiring_offline_tokens.sql
-- 20261130220000: the pay gate gets a control surface. platform_list_companies()
-- now also returns each workspace's gate state, so the Companies tab of
-- /v2/platform-admin.html can show it and write it through
-- billing_set_company_gate(). DROP then CREATE, because a set-returning
-- function's OUT columns are part of its return type. REQUIRES
-- 20260920120000 (the function) and 20261129213000 (the gate table).
\i migrations/20261130220000_paygate_admin_ui.sql
-- 20261201194000: the four queue policies above call an INTERNAL authority
-- function, which a browser session may not execute -- so Queue email was
-- refused for everyone. Replaces them with a browser-facing predicate that
-- asks the same question about the caller.
\i migrations/20261201194000_po_vendor_email_queue_authority.sql
-- 20261201200000: a claimed PO email a person can put back. A connection that
-- claims one and never sends it would otherwise strand the purchase order:
-- the browser cannot move a claimed row and one-live-per-PO blocks another.
-- Retires the document link that claim was given. REQUIRES 20261201194000.
\i migrations/20261201200000_po_vendor_email_take_back.sql
-- 20261201214000: the gaps the nightly drift check reports -- Supabase default
-- write grants on the usage-billing tables and the freight correction log, an
-- integration grant outside the API surface, a trigger function left
-- anon-callable, the Shopify refresh-token columns the grant block never saw --
-- and a PayPal payout that came back AFTER it succeeded, which the recorder
-- used to refuse, leaving SILO showing an affiliate as paid.
\i migrations/20261201214000_close_drift_gaps_and_payout_returns.sql
-- 20261201230000: the notification bell becomes a feed of events in two
-- scopes -- targeted at you, and waiting on your department. Routing a kind of
-- event to a department is DATA (silo_notification_routes: a product default
-- row with no company, overridable per company), never code. Triggers on
-- payment requests, tasks, comp requests and On Deck drafts write through one
-- revoked writer, and each swallows its own errors so a bell row can never
-- fail the business write it describes.
\i migrations/20261201230000_notification_bell.sql
-- 20261201233000: the conversational onboarding pilot's own storage -- one
-- session row per owner per workspace, plus onboarding_first_dashboard(), the
-- SECURITY INVOKER function that creates the first dashboard exactly once (it
-- claims the id on the session row inside one transaction, so a double click,
-- a refresh and two tabs cannot make two boards). Nothing reads it unless a
-- workspace is opted in through entities.meta.onboarding_chat, so applying
-- this turns nothing on.
\i migrations/20261201233000_onboarding_sessions.sql

-- 20261202003000: the four bell trigger functions are SECURITY DEFINER and
-- shipped WITHOUT a revoke, so Supabase's default privileges left them
-- EXECUTE-able by anon and authenticated -- red on the definer-reachability
-- check the same evening. Nothing was reachable through them (a trigger
-- function raises before its body when called outside a trigger), and
-- CREATE TRIGGER is where EXECUTE is checked, so revoking does not disturb
-- the live triggers.
\i migrations/20261202003000_notification_bell_trigger_grants.sql
-- 20261202190000: a failed scheduled send retries instead of forfeiting the
-- slot its claim advanced, and shopify_orders gains the tag index a
-- tag-filtered report needs to stay inside the 8s `authenticated` allows.
\i migrations/20261202190000_report_email_retry_and_tag_index.sql
-- 20261203010000: a PO email carries the people who are always copied on one
-- (the factory's standing list, the list on the email), and the send record
-- keeps every address it went to. Column additions plus a replace of the
-- draft, claim and record functions; nothing is turned on by applying it.
\i migrations/20261203010000_po_email_cc_and_recipients.sql
-- 20261203020000: po_email_clean_cc off the integration role's EXECUTE list,
-- which is the developer API's surface (the definer functions that use it do
-- not need the caller to hold it).
\i migrations/20261203020000_po_email_clean_cc_not_integration_surface.sql
-- 20261204013000: a NEW workspace is born with the guided setup conversation
-- switched on (entities.meta.onboarding_chat, stamped by a BEFORE INSERT
-- trigger on entities when onboarding_chat_defaults says so). Companies that
-- already exist are untouched; opting one in stays a one-row update.
\i migrations/20261204013000_onboarding_chat_for_new_companies.sql
-- 20261202230000: pausing an affiliate turns their Shopify code off too, and
-- resuming puts it back with the window SILO holds; these two columns are how
-- "off because paused" is told apart from "off because ended".
\i migrations/20261202230000_affiliate_codes_shopify_pause.sql
-- 20261203000000: the DAYS a brand schedules a pause and a resume for, applied
-- in the company's own timezone by the two-hourly Affiliate code schedules run.
\i migrations/20261203000000_affiliates_pause_schedule.sql
-- 20261203030000: importing reps a brand already runs, with the codes those
-- reps already use. Adds affiliate_codes.adopted_at (a code SILO took over
-- rather than made), affiliates.imported_at, the 'imported' prospect source
-- with its one-per-email index, and affiliate_code_order_history() -- what a
-- code already took, shown and never paid.
\i migrations/20261203030000_affiliate_rep_import.sql
-- 20261203050000: a SECOND billing rail -- Shopify App Pricing -- beside the
-- Stripe one, for workspaces that installed SILO from the Shopify App Store,
-- which may not be charged off platform. billing_company_gate.billing_source
-- says which rail (default 'stripe', so every existing workspace is untouched),
-- shopify_app_subscriptions mirrors what Shopify says, and billing_entitlement,
-- billing_usage_companies, billing_usage_next_due and billing_usage_record each
-- gain a leading branch while their Stripe bodies stay as they were. REQUIRES
-- 20261129213000 (the gate), 20261130043000 (usage billing) and 20261130220000
-- (the admin list).
\i migrations/20261203050000_shopify_app_pricing_rail.sql
-- 20261203080000: Friday auto-pay. affiliate_programs.payout_mode and
-- auto_pay_ceiling_cents (the two columns the Home switch has always written
-- to and that never existed), the affiliate_autopay_runs log, the _for work
-- functions the scheduled run executes, affiliate_autopay_run() itself,
-- affiliate_payouts.approved_automatically with a relaxed approval check (an
-- unattended approval has no approver), and a trigger refusing a manual
-- adjustment identical to one from the last 7 days.
\i migrations/20261203080000_affiliate_autopay_and_adjustment_guard.sql

-- 20261203190000: the same-company twin 20261203080000 left off
-- affiliate_autopay_runs.program_id, so a Friday claim cannot name another
-- workspace's program.
\i migrations/20261203190000_autopay_runs_same_company_twin.sql

-- 20261203200000: the three program-scope triggers 20261203080000 left off
-- affiliate_autopay_runs, so a manager scoped to one program cannot write a
-- Friday run against another.
\i migrations/20261203200000_autopay_runs_program_scope_guard.sql
-- 20261203220000: the App Store install path can produce a customer.
-- shopify_found_company_from_install() founds a workspace for a merchant who
-- installed SILO from the Shopify App Store and belongs to none -- the state
-- /v2/shopify-install.html used to dead-end on -- and sets
-- billing_company_gate.billing_source = 'shopify' in the SAME transaction, so
-- an App Store workspace is never on the Stripe rail for an instant. It is
-- service_role only: the install claim held by shopify-install-claim is the
-- authorization, and founding must not be something a browser can ask for
-- (20260918120000). REQUIRES 20261203050000 (billing_source).
\i migrations/20261203220000_shopify_install_founds_company.sql
-- 20261203234500: the AI credit gate and the usage ceiling follow the billing
-- rail. A shopify-rail workspace is PRICED but never gated on a credit balance
-- it cannot have (no Stripe grant, no top-up), because Shopify App Pricing
-- bills its usage -- enforcing credit as well would charge twice. And its
-- monthly ceiling is measured against the Shopify billing cycle, not against
-- every posting ever made, which is what a null Stripe period produced.
-- REQUIRES 20261001120000 (credit), 20261130043000 (usage) and 20261203050000
-- (billing_source).
\i migrations/20261203234500_ai_credit_and_ceiling_follow_the_rail.sql
-- 20261204010000: one affiliate code, every store its program sells through.
-- affiliate_code_shops holds the discount SILO made or adopted in EACH ticked
-- store (a discount belongs to one store), and the codes:create pair now name
-- the stores and record one store at a time -- silo_api_mark_code_created
-- takes shop_domain, replacing its two-argument form. REQUIRES 20261110160000
-- (codes:create) and 20261117030000 (affiliate_programs.shop_domains).
\i migrations/20261204010000_affiliate_code_shops.sql
-- 20261204040000: pay on links. A per-program setting credits an affiliate
-- for an order with NO code on it when the Shopify journey carries a visit
-- whose utm_campaign names one of that program's codes or links, inside
-- link_credit_window_days. Off by default everywhere. REQUIRES 20261110085000
-- (attributions), 20261117030000 (program stores) and 20261007014722
-- (attribution evidence).
\i migrations/20261204040000_affiliate_link_credit.sql
\i migrations/20261204050000_affiliate_code_shops_same_company.sql
\i migrations/20261204060000_affiliate_codes_stores_checked_at.sql
-- 20261204143000: a connect starts its first import NOW, for every provider,
-- and the queue row carries live progress so the page can draw a real bar.
-- reserve_bootstrap_dispatch() used to name meta_ads in SQL, so every other
-- integration waited for the */15 cron (measured: an Amazon Ads connect
-- waited 2h14m); it now checks the job's own integration against that
-- integration's own connection table, on the same terms Meta always had.
-- REQUIRES 20261013060000 (the queue) and 20261113220322 (the dispatch
-- reservation and ad_sync_leases).
\i migrations/20261204143000_bootstrap_progress_and_any_provider_dispatch.sql

-- 20261204090000: the 2026-12-04 affiliate money audit. An automatic payout
-- can be recorded as paid; auto-pay settings are held to the money gate; an
-- order keeps the rate and the rep it was credited at; and orders placed
-- while a rep was paused stay unpaid after a resume. REQUIRES 20261203080000
-- (auto-pay) and 20261119040000 (refunds of any age). Re-states
-- affiliate_accrue_commissions; PATCHES affiliate_refresh_credited_orders in
-- place, so it composes with 20261204040000 in either order.
\i migrations/20261204090000_affiliate_audit_fixes.sql

-- 20261204170000: pay on links, made affordable. The link pass is driven from
-- a partial index over the journeys that carry an affiliate touch instead of
-- from every order in the window, and it now fails soft so a break there never
-- costs code commissions. REQUIRES 20261204040000.
\i migrations/20261204170000_affiliate_link_credit_speed.sql

-- 20261204190000: the few affiliate notifications that matter. Four manager
-- bells (a rep joined, an order held as the rep's own, the Friday run, a
-- payment that did not arrive), each to the people who manage that program,
-- and what affiliate-invite needs for the rep's "your code is paused / back
-- on / has ended" email. REQUIRES 20261201230000 (the bell).
\i migrations/20261204190000_affiliate_key_notifications.sql

-- 20261204214500 + 20261204215000: the long-range SILO reports. Three daily
-- rollups (sales by location/day, orders by store/channel/day, product titles
-- by day) and the seven reports moved onto them, tie-outs regenerated. The
-- rollup file POPULATES the tables and proves them against the base rows, so it
-- takes about a minute on a large tenant. REQUIRES 20260901140000 (the wow
-- rollup, whose refresh function it chains into) and 20260907120000 (the shared
-- product-title matview it copies).
\i migrations/20261204214500_silo_daily_sales_rollups.sql
\i migrations/20261204215000_silo_reports_on_daily_rollups.sql

-- 20261204220000: the guided-setup stamp (20261204013000) is a SECURITY
-- DEFINER trigger function that kept the default EXECUTE grant to anon and
-- authenticated. Revoked; the trigger fires regardless.
\i migrations/20261204220000_onboarding_chat_stamp_not_callable.sql

-- 20261204230000: removing a launch. Archiving is a timestamp on
-- launch_calendar (orthogonal to `status`), delete_launch_if_empty() is the
-- only delete path and refuses anything with a child row, and the Org
-- Calendar's three launch branches stop drawing an archived launch. The view
-- is rewritten from its LIVE definition and verified, so it fails closed if
-- that definition has drifted.
\i migrations/20261204230000_launch_archive.sql

-- 20261205020000 / 20261205021000: Supabase Cron becomes SILO's clock. Part 1
-- is the machinery (the job manifest, the run log, one HTTP seam, the
-- overdue watchdog); part 2 defines the nine jobs, each of which starts its
-- OWN existing workflow through silo-cron-dispatch at the minute it is due.
-- GitHub's `schedule:` blocks were deleted from those nine workflows in the
-- same commit, so there is exactly one clock. Both files are idempotent and
-- fail soft: until Vault holds silo_functions_base_url and silo_cron_key,
-- every job records scheduler_not_configured and starts nothing.
\i migrations/20261205020000_silo_cron_foundations.sql
\i migrations/20261205021000_silo_cron_jobs.sql

-- 20261205030000: the watchdog records its own run. Without it the one job
-- that cannot be seen by the monitor is the monitor, and three hours after
-- 20261205020000 landed it was about to bell every platform admin about its
-- own silence.
\i migrations/20261205030000_cron_watchdog_records_itself.sql

-- 20261205031000: Ask SILO can do things. A person approves an action in the
-- chat and SILO performs it through a system the workspace connected itself
-- (an MCP server they hold the credential for), then records what came back.
-- Four tables: the connections and their tool allowlist, one action request
-- per suggestion, one run per attempt, and the stored results. The
-- purchase-order email twins are service_role only and go through the same
-- single-use document token the integration path uses. REQUIRES the PO email
-- integration RPCs (20261030050000 and later).
\i migrations/20261205031000_ask_silo_actions_and_mcp_connections.sql

-- 20261205040000: and it stops judging itself. Recording its own run kept it
-- quiet, but closing that run BEFORE the lateness loop made its own last_good
-- always now() -- permanently, invisibly healthy. It now skips itself by name
-- and closes its run at the end, and verify_v2_schema.sql is what notices if
-- the watchdog itself stops.
\i migrations/20261205040000_cron_watchdog_stops_judging_itself.sql


-- 20261205050000: the company-stamp backstop for the three action tables
-- 20261205031000 created after its own attach call had already run.
\i migrations/20261205050000_silo_action_tables_stamp_backstop.sql

-- 20261205060000: the address a connected mail server sends from, kept on the
-- connection. Asked once in Ask SILO and saved, which is what lets a send be
-- built from the server's own published schema with no model involved.
\i migrations/20261205060000_silo_mcp_connection_sender_address.sql

-- 20261205073000: click to connect. The AI tool server directory as data
-- (silo_mcp_catalog), one single-use row per sign-in (silo_mcp_oauth_states),
-- and the columns an OAuth connection leaves on silo_mcp_connections -- so a
-- person picks a vendor and signs in there instead of pasting a URL and a key.
\i migrations/20261205073000_mcp_directory_click_to_connect.sql

-- 20261205090000: the directory curated for a DTC brand -- a third sign-in
-- route for a vendor that is LISTED with no hosted server yet, the groups
-- re-ordered so what a brand runs on comes first, seven verified DTC vendors
-- added, Redo marked natively covered, Typeform retired for having no server.
\i migrations/20261205090000_mcp_directory_dtc_curation.sql

-- 20261205100000: which redirect a stored OAuth client was registered with, so
-- a later sign-in reuses that client id only while SILO still asks for the
-- same redirect.
\i migrations/20261205100000_mcp_connection_redirect_uri.sql

-- 20261205110000: the eight vendors re-probed with SILO's current redirect and
-- found to refuse it become LISTED-ONLY rows rather than tiles that can only
-- open a refusal, and Canva's row records that it advertises one rung and
-- honours another.
\i migrations/20261205110000_mcp_directory_sign_in_measured.sql

-- 20261205120000: the ten vendors that will not let SILO sign in leave the
-- directory altogether (Blake: "Remove incompatibility ones").
\i migrations/20261205120000_mcp_directory_incompatible_removed.sql

-- 20261205130000: Supabase Cron phase 2 -- the nine nightly jobs, same hours,
-- same run counts, each workflow's own schedule deleted in the same commit.
-- shopify-sync, ad-platforms-sync and deployment-drift-check stay on GitHub's
-- clock on purpose; the last of those is what witnesses pg_cron's silence.
\i migrations/20261205130000_silo_cron_ten_daily.sql

-- 20261205140000: the run log keeps whatever the widest overdue window needs,
-- so a monthly job's 32-day window is not undone by a flat 30-day prune.
\i migrations/20261205140000_silo_cron_prune_keeps_the_longest_window.sql

-- 20261205150000: what an outside action may do is a ROW, not a branch -- the
-- capability declares its authority, its target table and what counts as
-- proof, so a second kind of write is data plus a registry entry. It also adds
-- 'unknown' as a settled outcome of its own (a provider that created the
-- record and lost the reply), the record of what was created outside SILO, and
-- the one route out of unknown: a READ that finds SILO's own marker.
\i migrations/20261205150000_silo_action_capability_contract.sql

-- 20261205160000: Supabase grants every new public table to the browser roles
-- by default, and the two tables above assert something about the world
-- OUTSIDE SILO -- that a record exists in somebody else's system, and what a
-- capability is allowed to do. RLS refuses those writes today; the grant is
-- taken back so a future policy is not the only thing in the way.
\i migrations/20261205160000_silo_action_records_revoke_browser_writes.sql

-- 20261205235000: the directory draws each vendor's own logo instead of its
-- initials. A row names a bare filename SILO itself serves from v2/mcp-logos/,
-- so nothing is hot-linked and a redesign at a vendor changes nothing here.
\i migrations/20261205235000_mcp_directory_logo_files.sql

-- 20261206004500: after an outside write lands, what changes in SILO is ASKED
-- and then done. What a capability offers to change is DATA (the question, the
-- column, the values), and the row changed is always the action's own target,
-- so a new spot in SILO is a row rather than a branch. The write runs as the
-- caller, so RLS decides.
\i migrations/20261206004500_silo_action_follow_up_in_silo.sql
-- 20261206010000: Dropbox and Expensify, re-measured through the real sign-in
-- path, refuse SILO -- Dropbox at registration ("only pre-registered MCP
-- trusted partners"), Expensify by echoing the redirect back and then
-- refusing it at authorize. Out of the directory rather than dimmed in it.
\i migrations/20261206010000_mcp_directory_dropbox_expensify_removed.sql

-- 20261206043000: Ask SILO's cached schema map carries the relations a
-- workspace's own questions have queried, not all 421 in the catalog. The
-- record is written only through silo_chat_note_relation_use(), which takes the
-- company from the session, records only names that appear in the SQL that very
-- request ran, and counts each request once; a workspace with too little
-- history keeps the complete map.
\i migrations/20261206043000_silo_chat_relation_use.sql
-- 20261206050000: product margin you can trust. Four candidate costs per SKU
-- (landed, factory, Shopify's own, the SILO catalog), resolved in the
-- workspace's own priority order unless a person picked one; a pick records
-- what it was decided against and goes stale when a candidate moves. Margin is
-- reported against that cost of record, and a SKU with no cost is listed and
-- left OUT of the totals rather than imputed.
\i migrations/20261206050000_product_cost_and_margin.sql
-- 20261206071500: twelve more apps a brand can sign in to with one click
-- (Mercury, Wise, Mollie, Avalara, Attio, Wix, Basecamp, monday.com, Airtable,
-- Miro, Cal.com) and Stripe back from listed-only. Every row was measured by
-- following its authorize URL to the vendor's own login; rows only, no column
-- and no page change.
\i migrations/20261206071500_mcp_directory_twelve_more_apps.sql
-- 20261206083000: drafted freight splits. For a freight or duty bill nobody
-- has allocated, where it belongs read off the bill's own text -- the purchase
-- orders it names, the carrier reference it carries, the products it lists --
-- strongest rung only, with the split basis falling back to units where a
-- purchase order in the set has a line with no cost. Read-only: four stable
-- SECURITY INVOKER functions, no new table, and nothing is written until a
-- person confirms the split through the allocation guard that already exists.
\i migrations/20261206083000_landed_cost_drafted_splits.sql
-- 20261207041500: Ask SILO's cached prompt is kept alive while a workspace is
-- being used, so the first question of an hour READS the hour-long prefix
-- (~1.7c) instead of paying 33c to write it. The run log, the candidate RPC and
-- its 45-58 minute window; silo-chat-prompt-warm is what sends the request.
\i migrations/20261207041500_silo_chat_prompt_warm.sql

-- 20261207043000: monday.com's address. The directory held
-- https://mcp.monday.com/sse, which is monday's web login and not an MCP
-- resource at all, so a sign-in that WORKED produced a connection every call
-- was refused on. One row's server_url, corrected to the resource the server's
-- own protected-resource document names.
\i migrations/20261207043000_monday_mcp_endpoint.sql

-- 20261207060000: a card can change one of SILO's OWN records (which table,
-- which column and which values are declared on the capability row, and the
-- values a workspace may choose are its own data), and a card can call ANY
-- tool a workspace switched on for writing, with no SILO record behind it.
-- The write runs as the caller and reports the row count, so an RLS refusal
-- settles as failed rather than reading as done.
\i migrations/20261207060000_silo_action_record_writes.sql
-- 20261207180000: one list of every action that ran, and one card for many
-- records. Targets move to a child table (silo_action_request_targets), so a
-- single-record card is a batch of one and there is one apply loop rather than
-- two; `partial` joins the status checks, because a card of six that moved
-- five is a settled outcome and not a half-failure. silo_action_history()
-- reads what each record held and holds now, so whether an undo is honest is a
-- live read; silo_action_undo() PROPOSES a reversing card that restores only
-- what SILO recorded, only where the record still holds it.
\i migrations/20261207180000_silo_action_history_and_batches.sql

-- 20261207183000: a candidate cost at or above the SKU's own ticket price is
-- refused. Measured the day before: one workspace's Shopify Cost per item
-- field holds a near-retail number, and COGS read 94% of costed revenue on it.
-- The ticket price is gross sales over units from SILO's own sales table, kept
-- in product_price_ref and refreshed nightly because computing it live cost 7
-- to 14 seconds; gross, so a discounted sale keeps its real loss; the
-- threshold is a workspace setting;
-- resolution falls through to the next plausible source, else NO cost; and a
-- person's pick still wins, marked.
\i migrations/20261207183000_cost_above_price_guard.sql

-- 20261207193000: an undo may not overwrite a newer decision, and a card from
-- before 20261207180000 offers none. Review cycle 1 on #1574, after that
-- migration had already been applied: the undo's write is now conditional on
-- the record still holding the value SILO wrote, and a card with no target
-- rows of its own reports `nothing` rather than offering an undo the write
-- could only refuse.
\i migrations/20261207193000_silo_action_undo_race.sql

-- =============================================================================
-- FROZEN: new entries go in supabase/post_merge.d/, one file per change.
--
-- Everything above stays exactly as it is. 14 of the 25 merges to 2026-12-07
-- appended to the end of THIS file, and an append at the end of a shared file
-- is the one edit git cannot merge -- so every open PR had to be re-synced
-- after every merge over text that had nothing to do with its work.
--
-- A migration now joins the rebuild as ONE NEW FILE in supabase/post_merge.d/,
-- named for its own version so that filename order is apply order:
--
--     supabase/post_merge.d/20261207180000_silo_action_history.sql
--         -- what it does, and whether a replay is safe
--         \ir ../migrations/20261207180000_silo_action_history_and_batches.sql
--
-- The whole rebuild is base file, then that directory in filename order.
-- 99999999999999_record_report_catalog_cleanup.sql is the deliberate
-- stays-last slot (it was the last \i line in this file until 2026-12-07).
--
--     node scripts/build-post-merge.mjs > /tmp/rebuild.sql
--
-- composes the lot into one script with every include replaced by the
-- migration's own text -- which is the first time the part of this file below
-- line 15,813 has been runnable in the SQL editor it names, since \i is a
-- psql client command the editor does not have.
--
-- Conventions: supabase/post_merge.d/README.md
-- Why, measured:  scripts/lib/shared-file-fragments.mjs
-- Checked by:     scripts/check-shared-fragments.mjs
-- =============================================================================
