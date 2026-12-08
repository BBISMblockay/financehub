-- Product Margin: serve the resolved cost of record from a cache instead of
-- re-resolving every candidate on every read.
--
-- MEASURED 2026-12-08 on production as `authenticated`, with a profile whose
-- active company is the biggest tenant, which is how the browser runs it:
--
--     v_product_cost, 8,349 rows      ~980 ms, warm, every time
--     product_margin_summary(30 days) 1,316 ms warm / 3,078 ms cold
--     product_margin_rows(30 days)    1,326 ms warm / 1,461 ms cold
--     product_margin_shops(30 days)       40 ms  <-- already fine, untouched
--
-- So /v2/product-margin.html costs about 2.7 s warm and 5.8 s cold against an
-- 8 s statement_timeout, and roughly three quarters of each of the two slow
-- reads is the same resolution, done twice per load. The sales side is not the
-- problem: the same 30-day aggregate over sales_by_day on its own is 53 ms.
--
-- WHY A CACHE IS HONEST HERE. The cost of record moves when a PO or its costing
-- changes, when a Shopify catalog sync lands a unit cost, when the nightly
-- ticket-price refresh moves (20261207183000), when the SILO catalog changes,
-- when a person makes a pick, or when the workspace changes its precedence or
-- tolerance. Every one of those is a write somebody makes -- never a function of
-- the clock -- so a cache that is rebuilt when one happens is not stale data, it
-- is the same answer computed once instead of twice a page load.
--
-- WHY NOT A FINGERPRINT, which is what the two caches shipped earlier today use
-- (20261208043000, 20261208080000). Measured: the cheapest honest fingerprint
-- over the sources -- max(updated_at) and a row count for each -- is
-- **810 ms** for this tenant, because shopify_product_skus alone is 64,926 rows
-- and products_master 21,585. A currency check that costs as much as the thing
-- it guards is not a cache. So currency is a FLAG, and the writes that can move
-- the answer are what set it: one statement-level trigger per source table,
-- which marks the cache stale and does nothing else. A statement trigger cannot
-- see which rows changed, and deliberately does not try: it marks every
-- company, so the cost of being conservative is one extra rebuild for a tenant
-- whose data did not move, and the thing that can never happen is a stale cost
-- being served as current.
--
-- Generic by construction: no company, entity_key or id appears anywhere here.

-- ---------------------------------------------------------------------------
-- 1. The cache.
-- ---------------------------------------------------------------------------
-- The column list IS v_product_cost's, in its order, so the view that serves it
-- can select * from here and keep its own column order and types.
create table if not exists public.product_cost_cache (
  company_entity_id   uuid not null,
  sku                 text not null,
  landed_unit         numeric,
  fob_unit            numeric,
  shopify_unit        numeric,
  silo_unit           numeric,
  freight_included    boolean,
  po_name             text,
  po_order_date       date,
  shopify_currency    text,
  shopify_seen_at     timestamptz,
  shopify_shop_domain text,
  decided_source      text,
  decided_unit        numeric,
  decided_at          timestamptz,
  decided_by          uuid,
  priority            text[],
  cost_source         text,
  cost_unit           numeric,
  cost_is_chosen      boolean,
  agreement           text,
  decision_stale      boolean,
  price_ref           numeric,
  price_ref_source    text,
  price_ref_last_day  date,
  price_max_ratio     numeric,
  rejected_sources    text[],
  cost_above_price    boolean,
  constraint product_cost_cache_key primary key (company_entity_id, sku)
);

alter table public.product_cost_cache enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.product_cost_cache'::regclass
                    and p.polname = 'product_cost_cache_select_company') then
    create policy product_cost_cache_select_company
      on public.product_cost_cache
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

-- Supabase's default privileges hand every new public table to authenticated,
-- so the grant is revoked before SELECT is granted back -- otherwise the role
-- holds INSERT, refused today only by the absence of a policy.
revoke all on public.product_cost_cache from public, anon, authenticated;
grant select on public.product_cost_cache to authenticated;

-- Currency, and emptiness, live here rather than being inferred from the
-- presence of rows: a company whose catalogue has no costable SKU at all would
-- otherwise rebuild on every page load, which is the cost being removed
-- (20261208050000 learned the same on the recommendations cache).
create table if not exists public.product_cost_cache_state (
  company_entity_id uuid not null,
  computed_at       timestamptz not null default now(),
  row_count         integer not null default 0,
  stale             boolean not null default true,
  stale_since       timestamptz,
  constraint product_cost_cache_state_key primary key (company_entity_id)
);

alter table public.product_cost_cache_state enable row level security;

do $$
begin
  if not exists (select 1 from pg_policy p
                  where p.polrelid = 'public.product_cost_cache_state'::regclass
                    and p.polname = 'product_cost_cache_state_select_company') then
    create policy product_cost_cache_state_select_company
      on public.product_cost_cache_state
      for select to authenticated
      using (company_entity_id = (select public.active_company_id()));
  end if;
end $$;

revoke all on public.product_cost_cache_state from public, anon, authenticated;
grant select on public.product_cost_cache_state to authenticated;

comment on table public.product_cost_cache is
  'The resolved cost of record per (company, sku) as of the last rebuild -- the '
  'same rows v_product_cost_live derives, computed once instead of twice per '
  'page load. Written only by product_cost_cache_write().';

comment on table public.product_cost_cache_state is
  'Whether one company''s product_cost_cache is current. stale is set by a '
  'statement trigger on every table the cost of record is a function of, and '
  'cleared by a rebuild. row_count makes an empty catalogue cacheable.';

-- Both tables carry company_entity_id, so they take the project's stamping
-- triggers; verify check 6 is red without this.
select public.attach_stamp_company_entity_id_triggers();

-- ---------------------------------------------------------------------------
-- 2. What makes it stale.
-- ---------------------------------------------------------------------------
-- STATEMENT level, not row level, on purpose: a catalog sync writes 64,926
-- shopify_product_skus rows for this tenant alone, and a per-row trigger would
-- make every sync pay for this cache. A statement trigger fires once per
-- statement and cannot see which rows changed, so it marks EVERY company --
-- conservative by construction. The cost of that is one extra rebuild (~1 s,
-- once) for a tenant whose data did not move; what it makes impossible is a
-- changed cost being served as current.
create or replace function public.product_cost_cache_mark_stale()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- EVERY state row, EVERY time -- not only the rows that say they are current.
  -- The write is the point: product_cost_cache_write() takes the same row FOR
  -- UPDATE before it reads a single source, so one of the two always waits for
  -- the other. A trigger that skipped an already-stale row would take no lock,
  -- and a rebuild could then read a snapshot from before an uncommitted sync,
  -- commit stale = false, and serve pre-sync costs as current until the next
  -- unrelated write. The cost of always writing is contention: a transaction
  -- that writes a source holds these rows (one per company) until it commits,
  -- so another source write waits for it. The one window where that is long is
  -- refresh_product_price_ref() at 09:40 UTC, which recomputes a trailing year
  -- in one call (~11 s on the biggest tenant, 1:40 am Pacific).
  --
  -- The rows are taken in COMPANY ORDER, through the subquery, because
  -- product_cost_cache_warm_all() walks companies in the same order one at a
  -- time: without a shared order the two lock the same rows in different
  -- orders and deadlock. Every company has a row (seeded below, and kept by a
  -- trigger on entities), so there is always a row to serialize on -- a
  -- company whose state row did not exist yet would have had no lock, and its
  -- first rebuild could have cleared the flag over an uncommitted first sync.
  update public.product_cost_cache_state
     set stale       = true,
         stale_since = coalesce(stale_since, now())
   where company_entity_id in (
     select s.company_entity_id from public.product_cost_cache_state s
      order by s.company_entity_id
        for update);
  return null;
end;
$$;

revoke all on function public.product_cost_cache_mark_stale() from public, anon, authenticated;

comment on function public.product_cost_cache_mark_stale() is
  'Marks every company''s product_cost_cache stale. A statement trigger on each '
  'table the cost of record is a function of; it cannot see which rows changed '
  'and does not try, because a row-level trigger would make a 65,000-row '
  'catalog sync pay for this cache. It writes every state row unconditionally, '
  'which is what makes a concurrent rebuild wait rather than clear the flag '
  'over data it could not see.';

-- Every company gets a state row up front, marked stale, so the row-lock
-- protocol above always has a row to serialize on and the first rebuild of a
-- brand-new workspace is not a special case.
insert into public.product_cost_cache_state (company_entity_id, row_count, stale, stale_since)
select e.id, 0, true, now() from public.entities e
on conflict (company_entity_id) do nothing;

create or replace function public.product_cost_cache_state_seed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.product_cost_cache_state (company_entity_id, row_count, stale, stale_since)
  select e.id, 0, true, now() from public.entities e
  on conflict (company_entity_id) do nothing;
  return null;
end;
$$;

revoke all on function public.product_cost_cache_state_seed() from public, anon, authenticated;

comment on function public.product_cost_cache_state_seed() is
  'Gives every company a product_cost_cache_state row. A statement trigger on '
  'entities: the staleness protocol locks that row, so a company without one '
  'would have nothing to serialize a first rebuild against.';

drop trigger if exists trg_entities_product_cost_state on public.entities;
create trigger trg_entities_product_cost_state
  after insert on public.entities
  for each statement execute function public.product_cost_cache_state_seed();

-- The sources, named once. Anything that resolves into the cost of record has
-- to be here, or a change to it would be served stale: the PO lines and their
-- costing, the Shopify unit costs, the SILO catalogue, the nightly
-- ticket-price table the above-price guard reads (20261207183000), and the
-- workspace's own precedence and tolerance settings.
--
-- A person's pick (product_cost_decisions) is one of them, and is marked the
-- same way as the rest rather than rebuilding in the picker's own transaction.
-- That is deliberate: a stale cache is served from v_product_cost_live, which
-- resolves the pick, so the person sees the cost they just chose on their very
-- next read -- without paying a full forced rebuild inside the click, and
-- without a row trigger that would rebuild once per row when a company is
-- deleted (product_cost_decisions cascades) or a backfill writes in bulk.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'po_lines', 'po_costing_lines', 'shopify_product_skus', 'products_master',
    'product_price_ref', 'company_settings', 'product_cost_decisions'
  ] loop
    if to_regclass('public.' || v_table) is null then
      raise exception 'product_cost_cache: source table public.% is missing', v_table;
    end if;
    execute format(
      'drop trigger if exists %I on public.%I',
      'trg_' || v_table || '_product_cost_stale', v_table);
    execute format(
      'create trigger %I after insert or update or delete or truncate on public.%I'
      ' for each statement execute function public.product_cost_cache_mark_stale()',
      'trg_' || v_table || '_product_cost_stale', v_table);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. The live derivation keeps its exact text, under a new name.
-- ---------------------------------------------------------------------------
-- A rename, not a rewrite: not one of 20261207183000's branches is retyped
-- here, so a cached cost cannot drift from the cost that has been running.
-- Dependent objects follow the rename, and so does security_invoker = true --
-- so a reader reaching the live view directly still sees exactly what RLS
-- allows, which is why it can stay granted.
do $$
begin
  if to_regclass('public.v_product_cost_live') is null then
    execute 'alter view public.v_product_cost rename to v_product_cost_live';
  end if;
end $$;

comment on view public.v_product_cost_live is
  'The cost of record resolved at read time: ~980 ms for 8,349 SKUs on the '
  'biggest tenant, 2026-12-08, and both margin reads used to pay it. '
  'v_product_cost serves product_cost_cache and falls back to this only for a '
  'company whose cache is stale or has never been built.';

-- ---------------------------------------------------------------------------
-- 4. Writing the cache: one core, two doors (as 20261208080000).
-- ---------------------------------------------------------------------------
create or replace function public.product_cost_cache_write(
  p_company uuid,
  p_force boolean default false
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows  integer;
  v_stale boolean;
begin
  if p_company is null then
    return -1;
  end if;

  -- One rebuild at a time per company: without it every tab open during a sync
  -- runs the same resolution.
  perform pg_advisory_xact_lock(hashtextextended('product_cost_cache:' || p_company::text, 0));

  -- FOR UPDATE, and before the sources are read: this is the other half of the
  -- staleness trigger's unconditional write. Either this gets the row first --
  -- and a source write in flight then waits, and marks the cache stale again
  -- after this commits -- or the source write got there first, and this waits
  -- for it to commit and so reads a snapshot that contains it. Reading the
  -- sources before taking the row is what would let a rebuild clear the flag
  -- over data it never saw.
  select s.stale into v_stale
    from public.product_cost_cache_state s
   where s.company_entity_id = p_company
     for update;

  if not p_force and v_stale is not null and v_stale = false then
    return -1;
  end if;

  delete from public.product_cost_cache c where c.company_entity_id = p_company;

  insert into public.product_cost_cache
  select v.* from public.v_product_cost_live v
   -- The live view is SECURITY INVOKER and the invoker here is this function's
   -- owner, so RLS does not scope it: the company filter has to be explicit, or
   -- one company's rebuild would write another's rows.
   where v.company_entity_id = p_company;

  get diagnostics v_rows = row_count;

  insert into public.product_cost_cache_state
         (company_entity_id, computed_at, row_count, stale, stale_since)
  values (p_company, now(), v_rows, false, null)
  on conflict (company_entity_id)
    do update set computed_at = excluded.computed_at,
                  row_count   = excluded.row_count,
                  stale       = false,
                  stale_since = null;

  return v_rows;
end;
$$;

revoke all on function public.product_cost_cache_write(uuid, boolean) from public, anon, authenticated;
grant execute on function public.product_cost_cache_write(uuid, boolean) to service_role;

comment on function public.product_cost_cache_write(uuid, boolean) is
  'Rebuilds one company''s product_cost_cache from v_product_cost_live when it '
  'is marked stale, and returns the row count; -1 means already current or no '
  'company. Not granted to authenticated: refresh_product_cost_cache() is the '
  'door for a reader, and it passes the caller''s own company.';

-- DOOR ONE: a reader. No company argument, so an authenticated session can
-- only ever rebuild its own company, and only when the flag says it is stale.
create or replace function public.refresh_product_cost_cache()
returns integer
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.product_cost_cache_write(public.active_company_id(), false);
end;
$$;

revoke all on function public.refresh_product_cost_cache() from public, anon;
grant execute on function public.refresh_product_cost_cache() to authenticated, service_role;

comment on function public.refresh_product_cost_cache() is
  'Rebuilds the ACTIVE COMPANY''s product cost cache if it is stale. Definer to '
  'be allowed to write, never to widen what the caller can see: it takes no '
  'company argument, and SECURITY DEFINER changes the role, not the session''s '
  'JWT claims. /v2/product-margin.html calls it before it reads.';

-- DOOR TWO: the nightly job and the syncs, as the service role, for every
-- company that has anything to cost. Ordered, because the per-company advisory
-- locks are held until this commits.
create or replace function public.product_cost_cache_warm_all()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_built   integer := 0;
  v_failed  integer := 0;
begin
  for v_company in
    select e.id from public.entities e
     where exists (select 1 from public.product_price_ref r where r.company_entity_id = e.id)
        or exists (select 1 from public.po_lines pl where pl.company_entity_id = e.id)
        or exists (select 1 from public.shopify_product_skus s where s.company_entity_id = e.id)
        -- A workspace costed only in the SILO catalogue, or only by a person's
        -- pick, has a cost of record too, and would otherwise never be warmed.
        or exists (select 1 from public.products_master pm
                    where pm.company_entity_id = e.id and pm.unit_cost is not null and pm.unit_cost > 0)
        or exists (select 1 from public.product_cost_decisions d where d.company_entity_id = e.id)
     order by 1
  loop
    begin
      perform public.product_cost_cache_write(v_company, true);
      v_built := v_built + 1;
    exception
      -- A cancel is not a data error, and `others` catches admin_shutdown:
      -- a sweep that swallowed either would report a count while leaving
      -- companies on the slow path, and no warning reaches a sync's log.
      when query_canceled or admin_shutdown then
        raise;
      when others then
        v_failed := v_failed + 1;
        raise warning 'product_cost_cache_warm_all: % failed: %', v_company, sqlerrm;
    end;
  end loop;
  -- This whole sweep is ONE transaction, so raising when SOME companies failed
  -- would roll back every company it had just built -- the failure would cost
  -- more than it reports. It warns, and returns the count a caller can act on.
  -- When NOTHING was built it raises, because then there is nothing to lose and
  -- a sweep that silently achieves nothing is a cache that is never built: the
  -- cron watchdog sees that the job ran, not what it did.
  if v_failed > 0 and v_built = 0 then
    raise exception 'product_cost_cache_warm_all: every company failed (% of them); see the server log for each',
      v_failed using errcode = 'data_exception';
  elsif v_failed > 0 then
    raise warning 'product_cost_cache_warm_all: % companies built, % failed (see the server log for each)',
      v_built, v_failed;
  end if;
  return v_built;
end;
$$;

revoke all on function public.product_cost_cache_warm_all() from public, anon, authenticated;
grant execute on function public.product_cost_cache_warm_all() to service_role;

comment on function public.product_cost_cache_warm_all() is
  'Rebuilds every company''s product cost cache. Service role only: it names '
  'companies. Run nightly after the ticket-price refresh, and by the migration '
  'once so the first page load after this applies is already fast.';

-- ---------------------------------------------------------------------------
-- 5. v_product_cost keeps its name, its columns and their order.
-- ---------------------------------------------------------------------------
-- Everything that reads the cost of record -- /v2/product-margin.html through
-- product_margin_summary()/rows(), Ask SILO through chat_run_readonly_query(),
-- any later surface -- goes on reading this name, and gets the same rows.
--
-- The live arm is reached only when this company's cache is stale or has never
-- been built. It is a one-time filter in the plan today (the test is
-- uncorrelated), but the reason it is written this way is not the plan: the
-- readers are STABLE and the report engine runs them in a READ ONLY
-- transaction, so this view CANNOT refresh itself, and a company whose cache a
-- trigger has just marked stale has to get the right answer slowly rather than
-- no answer at all.
--
-- Both arms are judged on ONE company -- the reader's own -- and that is what
-- makes them exclusive: exactly one of them can match, so no row is ever served
-- twice and none is dropped. A connection with NO active company (the service
-- role, the SILO MCP) matches neither the cache arm's company test nor a state
-- row, so it reads the live derivation for every company, which is exactly what
-- this name returned before this migration.
create or replace view public.v_product_cost as
select c.* from public.product_cost_cache c
 where c.company_entity_id = (select public.active_company_id())
   and exists (select 1 from public.product_cost_cache_state s
                where s.company_entity_id = (select public.active_company_id())
                  and s.stale = false)
union all
select v.* from public.v_product_cost_live v
 where not exists (select 1 from public.product_cost_cache_state s
                    where s.company_entity_id = (select public.active_company_id())
                      and s.stale = false)
   -- The arms have to agree about WHOSE rows they are, or a reader's row set
   -- would change with cache freshness. The live derivation is scoped by the
   -- policies under it, and po_lines' select policy is `using (true)`
   -- (20260521110000), so a SKU costed only from a PO line is visible across
   -- tenants through that path. Naming the company here closes that for this
   -- view whichever arm answers -- with NO exemption for a caller that has no
   -- active company, because an authenticated session whose active company is
   -- unset is exactly the caller that must not see another tenant's costs. A
   -- connection that means to read every company (the service role, a
   -- measurement) reads v_product_cost_live and names the company itself.
   and v.company_entity_id = (select public.active_company_id());

alter view public.v_product_cost set (security_invoker = true);

-- `create or replace view` under a name whose ACL went with the rename makes a
-- NEW relation: without this it would hold no grant of its own and fall back to
-- Supabase's defaults, which hand anon select on the cost of record -- the grant
-- 20261206050000 and 20261207183000 both revoked by hand.
revoke all on public.v_product_cost from public, anon;
grant select on public.v_product_cost to authenticated, service_role;

comment on view public.v_product_cost is
  'The cost of record per (company, sku): a person''s pick, else the '
  'workspace''s priority order over candidates that could be costs, else no '
  'cost. Served from product_cost_cache while that is current, and derived live '
  'while it is not -- the same rows either way. A candidate at or above ticket '
  'price x product_cost_max_price_ratio is refused and named in '
  'rejected_sources. Never imputed.';

-- ---------------------------------------------------------------------------
-- 6. Nightly, and once now.
-- ---------------------------------------------------------------------------
-- Ten minutes after the ticket-price refresh (20261207183000, 09:40), because
-- the ticket price is one of the inputs: rebuilding before it would cache a
-- cost judged against yesterday's prices and then be marked stale by that
-- refresh anyway. Defined through silo_cron_define, so the cron watchdog
-- reports a rebuild that stops.
select public.silo_cron_define(
  'product_cost_cache_refresh',
  'Rebuilds the resolved product cost cache the Margin page reads',
  '50 9 * * *',
  'select public.product_cost_cache_warm_all();',
  1560
);

-- NOT warmed from inside this file. The sweep is one transaction over every
-- company, and this transaction already holds the trigger DDL locks taken above
-- (`drop trigger` takes ACCESS EXCLUSIVE) on all seven source tables: warming
-- here would block every tenant's writes to those tables for the length of the
-- sweep, and auto-apply runs at whatever hour a merge lands. The first load of
-- each workspace takes the live path -- which is exactly what it does today --
-- and the 09:50 job builds the rest.

-- Ask SILO's schema map has to know the new names, and the two cache tables are
-- plumbing: v_product_cost is still the name to read, so they are hidden (which
-- is also the allowlist the Developer API and SILO MCP read, 20261030110000).
select public.refresh_chat_schema_catalog();

update public.silo_chat_schema_catalog
   set is_hidden = true
 where relname in ('product_cost_cache', 'product_cost_cache_state');
