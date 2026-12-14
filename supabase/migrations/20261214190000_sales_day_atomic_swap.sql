-- A day's rebuild becomes one transaction.
--
-- THE BUG, seen on production 2026-12-14
--
-- rebuildSalesDays replaced a day by DELETING that day's sales rows and then
-- upserting the new ones in chunks of 500. Through PostgREST each of those is
-- its own transaction, so between the delete and the last chunk the day is
-- genuinely, visibly incomplete to every reader: Dec 13 was read at $87,750
-- against a real $135,669. Nothing was lost -- the rebuild finished and the
-- number came back -- but the Today band, the dashboards and Ask SILO had
-- already read a partial day, which is what put a false "-$48k" on the page.
--
-- Since the live feed shipped this happens every minute rather than twice a
-- day, which is what made a long-standing shape into a visible fault.
--
-- THE FIX
--
-- The rows are STAGED first, in chunks, into a table no reader looks at, and
-- then one function swaps them in: delete the window's rows and insert the
-- staged ones in a single transaction, so a reader sees the old day or the new
-- day and never half of either. Staging rather than one big call because a
-- rebuild covers a contiguous RUN of days and a busy day alone reaches 3,147
-- rows -- a single payload would be the next thing to break.
--
-- The swap mirrors what the client used to do, exactly:
--   * only this shop's rows, for this source, inside the rebuilt window;
--   * only sales rows (total_orders > 0). Refund rows are dated by the
--     refund's own date, come from orders this fetch never covered, are
--     immutable and additive, and are therefore refreshed by hash instead;
--   * staged rows are inserted on conflict (row_hash), which is how a refund
--     row inside the window is refreshed rather than duplicated.

-- ── Where a rebuild's rows wait ─────────────────────────────────────────────
-- One row per staged sales row, as the jsonb the client already builds, so
-- this table never has to track sales_by_day's own columns. Platform
-- plumbing: service-role only, no policy for anybody, and no stamp trigger --
-- company_entity_id is carried for the prune and for reading the table while
-- debugging, not as a tenant boundary (nothing in a browser can reach it).
create table if not exists public.sales_by_day_rebuild (
  id                bigserial primary key,
  token             uuid not null,
  company_entity_id uuid,
  row               jsonb not null,
  staged_at         timestamptz not null default now()
);

create index if not exists sales_by_day_rebuild_token_idx
  on public.sales_by_day_rebuild (token, id);
create index if not exists sales_by_day_rebuild_staged_idx
  on public.sales_by_day_rebuild (staged_at);

alter table public.sales_by_day_rebuild enable row level security;

revoke all on table public.sales_by_day_rebuild from anon, authenticated;
revoke all on sequence public.sales_by_day_rebuild_id_seq from anon, authenticated;

comment on table public.sales_by_day_rebuild is
  'Staging for one day-rebuild: rows wait here, invisible to every reader, until shopify_commit_sales_day_rebuild swaps them into sales_by_day in a single transaction (20261214190000).';

-- ── The swap ────────────────────────────────────────────────────────────────
-- SECURITY INVOKER on purpose: only the service role calls it, the service
-- role already bypasses RLS, and a definer here would be a second way into
-- sales_by_day for anybody who ever gained EXECUTE.
create or replace function public.shopify_commit_sales_day_rebuild(
  p_token     uuid,
  p_company   uuid,
  p_shop      text,
  p_source    text,
  p_start     date,
  p_end       date,
  p_synced_at timestamptz default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_deleted integer := 0;
  v_inserted integer := 0;
  v_staged integer := 0;
  v_stale date[] := '{}'::date[];
begin
  if p_token is null or p_company is null or coalesce(p_shop, '') = ''
     or coalesce(p_source, '') = '' or p_start is null or p_end is null
     or p_end < p_start
  then
    raise exception 'shopify_commit_sales_day_rebuild: a token, a company, a shop, a source and a window are all required';
  end if;

  -- ONE swap per shop and source at a time.
  --
  -- Atomic is not enough on its own, and this is the fault the review of this
  -- PR found: the nightly run and the minute refresh can rebuild the same day
  -- at once, each from its own fetch. Without this lock the second swap's
  -- DELETE begins before the first commits, so its snapshot never sees the
  -- rows the first inserted; it deletes the OLD rows (already gone) and then
  -- upserts its own, which refreshes a matching hash but cannot remove one the
  -- first run invented -- a line cancelled between the two fetches stays in the
  -- day for ever. Taken BEFORE the delete, the later swap starts its delete
  -- after the earlier one commits and therefore sees everything it wrote.
  --
  -- Transaction-scoped, so it is released by the commit or the rollback and
  -- never by this function. Keyed on company + shop + source rather than the
  -- window: rebuild windows overlap partially, and a per-shop queue of two is
  -- cheaper than reasoning about which ranges intersect.
  perform pg_advisory_xact_lock(
    hashtextextended(p_company::text || '|' || p_shop || '|' || p_source, 0)
  );

  select count(*) into v_staged
    from public.sales_by_day_rebuild s
   where s.token = p_token;

  -- A SLOWER rebuild must not undo a faster, newer one.
  --
  -- The lock serialises two swaps; it says nothing about which FETCH each one
  -- is carrying. The nightly run can read an order, a cancellation can arrive,
  -- the minute refresh can fetch and commit the corrected day -- and the
  -- nightly swap then takes the lock and writes its pre-cancellation rows back
  -- over it. The day is wrong until the next delivery or the next night, with
  -- both swaps atomic and correctly serialised. Found by review cycle 2.
  --
  -- Every row carries the stamp of the fetch that built it, so the day itself
  -- says how fresh it is: a day already holding rows NEWER than this fetch is
  -- left exactly as it is. Judged per day, not per window -- a run covers a
  -- contiguous range, and declining the whole range because its newest day was
  -- overtaken would stop yesterday converging, which is the nightly's job.
  --
  -- p_synced_at null means "do not judge": the stamp is optional so that a
  -- caller with no fetch of its own (a backfill, a by-hand repair) keeps the
  -- old behaviour.
  if p_synced_at is not null then
    select coalesce(array_agg(x.day_date), '{}'::date[])
      into v_stale
      from (
        select d.day_date, max(d.synced_at) as newest
          from public.sales_by_day d
         where d.company_entity_id = p_company
           and d.shop_domain = p_shop
           and d.source = p_source
           and coalesce(d.total_orders, 0) > 0
           and d.day_date >= p_start
           and d.day_date <= p_end
         group by d.day_date
      ) x
     where x.newest > p_synced_at;
  end if;

  delete from public.sales_by_day d
   where d.company_entity_id = p_company
     and d.shop_domain = p_shop
     and d.source = p_source
     and coalesce(d.total_orders, 0) > 0
     and d.day_date >= p_start
     and d.day_date <= p_end
     and not (d.day_date = any (v_stale));
  get diagnostics v_deleted = row_count;

  -- distinct on, because a single INSERT cannot touch one row twice: the
  -- client aggregates per hash already, so this only ever settles a tie, and
  -- it settles it on the newest staged copy.
  insert into public.sales_by_day (
    company_entity_id, location_tag, location_name, source, day_date,
    product_name, sku, product_type, vendor_original,
    total_quantity_sold, total_orders,
    total_gross_sales, total_discounts, total_refunds, total_net_sales,
    taxes, shipping, total_sales,
    shop_domain, sync_batch_id, synced_at, row_hash
  )
  --
  -- coalesce on the three NOT NULL columns that carry a DEFAULT:
  -- jsonb_populate_record returns NULL for a key the json does not hold, and
  -- an explicit NULL does not take a column's default, so a row missing one
  -- would be refused where the old PostgREST upsert simply omitted the column.
  -- The sync always sends all three; this is what keeps that from being
  -- load-bearing. day_date is deliberately NOT coalesced: a row that does not
  -- say which day it is should fail loudly, not land on today.
  select distinct on (r.row_hash)
         r.company_entity_id, coalesce(r.location_tag, 'online'), r.location_name,
         coalesce(r.source, p_source), r.day_date,
         r.product_name, r.sku, r.product_type, r.vendor_original,
         r.total_quantity_sold, r.total_orders,
         r.total_gross_sales, r.total_discounts, r.total_refunds, r.total_net_sales,
         r.taxes, r.shipping, r.total_sales,
         r.shop_domain, r.sync_batch_id, coalesce(r.synced_at, now()), r.row_hash
    from public.sales_by_day_rebuild s
    cross join lateral jsonb_populate_record(null::public.sales_by_day, s.row) r
   where s.token = p_token
     and r.row_hash is not null
     and not (r.day_date = any (v_stale))
   order by r.row_hash, s.id desc
  on conflict (row_hash) do update
    set company_entity_id   = excluded.company_entity_id,
        location_tag        = excluded.location_tag,
        location_name       = excluded.location_name,
        source              = excluded.source,
        day_date            = excluded.day_date,
        product_name        = excluded.product_name,
        sku                 = excluded.sku,
        product_type        = excluded.product_type,
        vendor_original     = excluded.vendor_original,
        total_quantity_sold = excluded.total_quantity_sold,
        total_orders        = excluded.total_orders,
        total_gross_sales   = excluded.total_gross_sales,
        total_discounts     = excluded.total_discounts,
        total_refunds       = excluded.total_refunds,
        total_net_sales     = excluded.total_net_sales,
        taxes               = excluded.taxes,
        shipping            = excluded.shipping,
        total_sales         = excluded.total_sales,
        shop_domain         = excluded.shop_domain,
        sync_batch_id       = excluded.sync_batch_id,
        synced_at           = excluded.synced_at;
  get diagnostics v_inserted = row_count;

  delete from public.sales_by_day_rebuild s where s.token = p_token;

  -- A run that died between staging and the swap leaves its rows behind. They
  -- are invisible and harmless, but they are not free.
  delete from public.sales_by_day_rebuild s
   where s.staged_at < now() - interval '6 hours';

  return jsonb_build_object(
    'deleted', v_deleted, 'inserted', v_inserted, 'staged', v_staged,
    'superseded_days', to_jsonb(v_stale)
  );
end;
$$;

revoke all on function public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)
  from public, anon, authenticated;

-- The first shape of this function, from earlier in this same PR. Dropped so
-- that a three-argument call cannot resolve to it and skip the staleness
-- check: a defaulted argument makes the old signature ambiguous, not replaced.
drop function if exists public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date);

-- The staging table carries company_entity_id, so it takes the repo's stamp
-- trigger like every other table that does. It is not a tenant boundary here
-- -- nothing in a browser can reach this table at all -- but the trigger only
-- ever fills a NULL, the sync always passes the company, and leaving it off
-- would make this the one table that any later call of the attach helper
-- would quietly change.
select public.attach_stamp_company_entity_id_triggers();
