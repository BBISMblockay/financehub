-- Deleting a store's data within 30 days of being asked (2026-12-31).
--
-- The privacy page promises that synced records are deleted within 30 days of
-- a request, and Shopify requires a store's data to be deleted within 30 days
-- of an uninstall unless the law prevents it. Nothing recorded the request,
-- its due date, or what was deleted.
--
--   store_deletion_scope    every table holding a store's rows, and what
--                           happens to it: 'delete', 'decide' or 'keep'
--   store_deletion_preview  what one store holds now. Changes nothing
--   store_deletion_open     records a request and its due date
--   store_deletion_approve  a platform admin decides every 'decide' table
--   store_deletion_step     deletes one bounded batch; call until done
--
-- NOTHING IS DELETED BY THIS MIGRATION OR ON A SCHEDULE. A Shopify
-- shop/redact opens a request by itself; a person approves each one.
--
-- A 'decide' table has no default. Whether orders, payouts and sales figures
-- are deleted, or kept because a law requires it, is a decision this code
-- refuses to make: approval fails until each has an answer, and keeping one
-- needs the reason written down.
--
-- Needs 20261230220000: it erases the customers and every copy made from them,
-- and says when a store was last authorized and when it was uninstalled. This
-- refuses to apply before it.
do $$ begin
  if to_regprocedure('public.shopify_redact_shop_step(text,integer,uuid)') is null then
    raise exception '20261231220000 needs 20261230220000_shopify_privacy_redaction.sql applied first';
  end if;
end $$;

create table if not exists public.store_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id),
  shop_domain text not null,
  asked_via text not null check (asked_via in ('email', 'shopify')),
  asked_at timestamptz not null,
  due_at timestamptz not null,
  status text not null default 'open' check (status in ('open', 'approved', 'done', 'cancelled', 'superseded')),
  -- table -> 'delete', or the reason it is kept
  decisions jsonb,
  approved_by uuid,
  approved_at timestamptz,
  counts_before jsonb,
  deleted jsonb not null default '{}',
  counts_after jsonb,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists store_deletion_requests_one_open
  on public.store_deletion_requests (company_entity_id, shop_domain) where status in ('open', 'approved');
alter table public.store_deletion_requests enable row level security;
revoke all on public.store_deletion_requests from anon, authenticated;
grant select on public.store_deletion_requests to authenticated;
drop policy if exists store_deletion_requests_platform_read on public.store_deletion_requests;
create policy store_deletion_requests_platform_read on public.store_deletion_requests
  for select to authenticated using ((select public.is_platform_admin()));

-- match: 'shop' compares key_column with the store's domain; 'connection'
-- finds rows through the company's connections to that store.
create or replace function public.store_deletion_scope()
returns table (ord integer, table_name text, match text, key_column text, handling text, why text)
language sql immutable set search_path = public as $$
  values
    (10, 'shopify_customers',               'shop', 'shop_domain', 'delete', 'customer records'),
    (11, 'shopify_draft_orders',            'shop', 'shop_domain', 'delete', 'draft orders'),
    (12, 'shopify_attribution_orders',      'connection', 'connection_id', 'delete', 'visit path per order'),
    (13, 'shopify_attribution_orders_staged','connection', 'connection_id', 'delete', 'visit path per order'),
    (14, 'shopify_attribution_components',  'connection', 'connection_id', 'delete', 'visit figures'),
    (15, 'shopify_attribution_days',        'connection', 'connection_id', 'delete', 'visit figures'),
    (16, 'shopify_attribution_coverage',    'connection', 'connection_id', 'delete', 'visit figures'),
    (17, 'shopify_sessions_daily',          'shop', 'shop_domain', 'delete', 'visit figures'),
    (18, 'shopify_landing_pages_daily',     'shop', 'shop_domain', 'delete', 'visit figures'),
    (19, 'shopify_customer_metrics_daily',  'shop', 'shop_domain', 'delete', 'customer figures'),
    (20, 'shopify_discount_codes_daily',    'shop', 'shop_domain', 'delete', 'discount figures'),
    (21, 'shopify_collection_products',     'shop', 'shop_domain', 'delete', 'collections'),
    (22, 'shopify_collections',             'shop', 'shop_domain', 'delete', 'collections'),
    (23, 'shopify_collection_sync_runs',    'shop', 'shop_domain', 'delete', 'sync log'),
    (24, 'shopify_product_skus',            'shop', 'shop_domain', 'delete', 'product list'),
    (25, 'inventory_on_hand',               'shop', 'shop_domain', 'delete', 'stock'),
    (26, 'affiliate_code_shops',            'shop', 'shop_domain', 'delete', 'where a code was created'),
    (27, 'shopify_shop_domains',            'shop', 'shop_domain', 'delete', 'web addresses'),
    (28, 'shopify_oauth_states',            'shop', 'shop_domain', 'delete', 'sign-in state'),
    (29, 'shopify_webhook_events',          'shop', 'shop_domain', 'delete', 'notice log'),
    (30, 'shopify_live_refresh_days',       'connection', 'connection_id', 'delete', 'sync state'),
    (31, 'shopify_live_state',              'connection', 'connection_id', 'delete', 'sync state'),
    (32, 'shopify_location_mappings',       'connection', 'connection_id', 'delete', 'location links'),
    (33, 'shopify_client_credentials',      'connection', 'connection_id', 'delete', 'app secret'),
    (34, 'sync_jobs',                       'connection', 'connection_id', 'delete', 'sync log'),
    (50, 'shopify_order_lines',             'shop', 'shop_domain', 'decide', 'orders'),
    (51, 'shopify_orders',                  'shop', 'shop_domain', 'decide', 'orders'),
    (52, 'shopify_payouts',                 'shop', 'shop_domain', 'decide', 'payouts behind the accounting'),
    (53, 'sales_by_day',                    'shop', 'shop_domain', 'decide', 'sales figures'),
    (54, 'silo_orders_day',                 'shop', 'shop_domain', 'decide', 'sales figures'),
    (55, 'affiliate_attributions',          'shop', 'shop_domain', 'decide', 'what an affiliate is owed'),
    (56, 'product_cost_cache',              'shop', 'shopify_shop_domain', 'decide', 'product costs'),
    (57, 'products_master',                 'shop', 'shop_domain', 'decide', 'products, with the company''s own edits and purchase orders'),
    (58, 'shopify_app_subscriptions',       'shop', 'shop_domain', 'decide', 'SILO''s own billing record'),
    (90, 'shopify_connections',             'shop', 'shop_domain', 'delete', 'the closed connection, last'),
    (99, 'shopify_compliance_requests',     'shop', 'shop_domain', 'keep', 'the record that a request was handled'),
    (99, 'shopify_redaction_fences',        'shop', 'shop_domain', 'keep', 'stops a running sync refilling what was erased; holds no name or address'),
    (99, 'store_deletion_requests',         'shop', 'shop_domain', 'keep', 'the record that a request was handled'),
    (99, 'shopify_install_states',          'shop', 'shop_domain', 'keep', 'names no company; expires'),
    (99, 'shopify_pending_installs',        'shop', 'shop_domain', 'keep', 'names no company; expires')
$$;

create or replace function public.store_deletion_where(p_match text, p_key text)
returns text language sql immutable set search_path = public as $$
  select case when p_match = 'connection'
    then format('%I in (select id from public.shopify_connections where company_entity_id = $1 and shop_domain = $2)', p_key)
    else format('company_entity_id = $1 and %I = $2', p_key) end
$$;

create or replace function public.store_deletion_counts(p_company uuid, p_shop text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s record; n bigint; v jsonb := '{}';
begin
  for s in select * from store_deletion_scope() where handling <> 'keep' order by ord, table_name loop
    execute format('select count(*) from public.%I where %s', s.table_name, store_deletion_where(s.match, s.key_column))
      into n using p_company, p_shop;
    v := v || jsonb_build_object(s.table_name, n);
  end loop;
  return v;
end $$;

create or replace function public.store_deletion_allowed()
returns boolean language sql stable set search_path = public as $$
  select coalesce(auth.role() = 'service_role', false) or public.is_platform_admin()
$$;

create or replace function public.store_deletion_preview(p_company uuid, p_shop text)
returns table (table_name text, handling text, why text, row_count bigint)
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not store_deletion_allowed() then raise exception 'store_deletion: platform admins only' using errcode = '42501'; end if;
  v := store_deletion_counts(p_company, p_shop);
  return query select s.table_name, s.handling, s.why, (v ->> s.table_name)::bigint
    from store_deletion_scope() s where s.handling <> 'keep' order by s.ord, s.table_name;
end $$;

-- One open request per store. Asked twice, the earlier date stands. Asked
-- after the store had come back, it is a new request and the old one is closed:
-- its date and any approval were about an install that is gone.
create or replace function public.store_deletion_record(p_company uuid, p_shop text, p_via text, p_asked_at timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare r store_deletion_requests; v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('store_deletion:' || p_company || p_shop));
  select * into r from store_deletion_requests
   where company_entity_id = p_company and shop_domain = p_shop and status in ('open', 'approved') for update;
  if r.id is null then
    insert into store_deletion_requests (company_entity_id, shop_domain, asked_via, asked_at, due_at)
    values (p_company, p_shop, p_via, p_asked_at, p_asked_at + interval '30 days') returning id into v_id;
    return v_id;
  end if;
  if p_asked_at > r.asked_at and exists (select 1 from shopify_connections c
      where c.company_entity_id = p_company and c.shop_domain = p_shop and greatest(c.created_at, c.reopened_at, c.authorized_at) > r.asked_at) then
    -- The old one keeps its approver, decisions and counts, and cannot run.
    update store_deletion_requests set status = 'superseded', finished_at = now() where id = r.id;
    insert into store_deletion_requests (company_entity_id, shop_domain, asked_via, asked_at, due_at)
    values (p_company, p_shop, p_via, p_asked_at, p_asked_at + interval '30 days') returning id into v_id;
    return v_id;
  elsif p_asked_at < r.asked_at then
    update store_deletion_requests set asked_at = p_asked_at, due_at = p_asked_at + interval '30 days' where id = r.id;
  end if;
  return r.id;
end $$;

create or replace function public.store_deletion_open(p_company uuid, p_shop text, p_asked_at timestamptz, p_via text default 'email')
returns uuid language plpgsql security definer set search_path = public as $$
declare v_shop text := lower(btrim(p_shop));
begin
  if not store_deletion_allowed() then raise exception 'store_deletion: platform admins only' using errcode = '42501'; end if;
  if p_company is null or coalesce(v_shop, '') = '' or p_asked_at is null or p_asked_at > now() then
    raise exception 'store_deletion: company, store and a past date are required' using errcode = '22023';
  end if;
  return store_deletion_record(p_company, v_shop, p_via, p_asked_at);
end $$;

-- The commission ledger is append-only and points at the order credit behind
-- each entry, so a credit with an entry cannot be deleted. Refused up front:
-- found halfway, the run could never finish.
create or replace function public.store_deletion_check_ledger(p_company uuid, p_shop text, p_decisions jsonb)
returns void language plpgsql stable security definer set search_path = public as $$
declare n bigint;
begin
  if p_decisions ->> 'affiliate_attributions' is distinct from 'delete' then return; end if;
  select count(distinct a.id) into n from affiliate_attributions a
    join affiliate_commission_ledger l on l.attribution_id = a.id
   where a.company_entity_id = p_company and a.shop_domain = p_shop;
  if n > 0 then
    raise exception 'store_deletion: % affiliate credit(s) are behind recorded commissions and cannot be deleted; keep affiliate_attributions with the reason', n
      using errcode = '22023';
  end if;
end $$;

-- p_decisions: {"shopify_orders": "delete", "shopify_payouts": "<why it is kept>", ...}
create or replace function public.store_deletion_approve(p_id uuid, p_decisions jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r store_deletion_requests; v_missing text; v_unknown text; v_counts jsonb;
begin
  -- A signed-in person, never a job: approving is the decision.
  if auth.uid() is null or not is_platform_admin() then
    raise exception 'store_deletion: a platform admin must approve' using errcode = '42501';
  end if;
  select * into r from store_deletion_requests where id = p_id for update;
  if r.id is null or r.status <> 'open' then raise exception 'store_deletion: no open request with that id' using errcode = '22023'; end if;
  if jsonb_typeof(p_decisions) is distinct from 'object' then raise exception 'store_deletion: decisions are required' using errcode = '22023'; end if;
  select string_agg(s.table_name, ', ' order by s.ord) into v_missing from store_deletion_scope() s
   where s.handling = 'decide' and nullif(btrim(p_decisions ->> s.table_name), '') is null;
  if v_missing is not null then raise exception 'store_deletion: not decided: %', v_missing using errcode = '22023'; end if;
  select string_agg(k, ', ') into v_unknown from jsonb_object_keys(p_decisions) k
   where not exists (select 1 from store_deletion_scope() s where s.handling = 'decide' and s.table_name = k);
  if v_unknown is not null then raise exception 'store_deletion: not a table to decide: %', v_unknown using errcode = '22023'; end if;
  -- A line without its order means nothing, and the reverse loses what was sold.
  if (p_decisions ->> 'shopify_orders' = 'delete') <> (p_decisions ->> 'shopify_order_lines' = 'delete') then
    raise exception 'store_deletion: orders and their lines are kept or deleted together' using errcode = '22023';
  end if;
  perform store_deletion_check_ledger(r.company_entity_id, r.shop_domain, p_decisions);
  v_counts := store_deletion_counts(r.company_entity_id, r.shop_domain);
  update store_deletion_requests set status = 'approved', decisions = p_decisions, approved_by = auth.uid(),
         approved_at = now(), counts_before = v_counts where id = p_id;
  return v_counts;
end $$;

create or replace function public.store_deletion_cancel(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not is_platform_admin() then raise exception 'store_deletion: platform admins only' using errcode = '42501'; end if;
  update store_deletion_requests set status = 'cancelled', finished_at = now() where id = p_id and status in ('open', 'approved');
  if not found then raise exception 'store_deletion: no open request with that id' using errcode = '22023'; end if;
end $$;

create or replace function public.store_deletion_step(p_id uuid, p_limit integer default 2000)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r store_deletion_requests; s record; v_left integer := p_limit; n integer; v_step jsonb;
  v_deleted jsonb; v_after jsonb; v_remaining bigint;
begin
  if not store_deletion_allowed() then raise exception 'store_deletion: platform admins only' using errcode = '42501'; end if;
  if p_limit is null or p_limit not between 1 and 20000 then raise exception 'store_deletion: limit must be 1..20000' using errcode = '22023'; end if;
  -- The erasure's own lock first, in its order: a shop/redact arriving now
  -- takes it before the connections, and the reverse would deadlock.
  perform pg_advisory_xact_lock(hashtext('shopify_privacy_redaction'));
  select * into r from store_deletion_requests where id = p_id for update;
  if r.id is null or r.status <> 'approved' then raise exception 'store_deletion: this request is not approved' using errcode = '22023'; end if;

  -- Held until this batch commits, so a reconnect waits and the next batch
  -- sees it. A store connected again since it asked has new data nobody asked
  -- to delete: that needs a new request.
  perform 1 from shopify_connections where shop_domain = r.shop_domain order by id for update;
  if exists (select 1 from shopify_connections c
              where c.company_entity_id = r.company_entity_id and c.shop_domain = r.shop_domain
                and (c.is_active is true or greatest(c.created_at, c.reopened_at, c.authorized_at) > r.asked_at)) then
    raise exception 'store_deletion: the store is connected, or was connected again after it asked' using errcode = '55000';
  end if;

  -- Again, before anything goes: a commission can be recorded after approval.
  perform store_deletion_check_ledger(r.company_entity_id, r.shop_domain, r.decisions);

  v_deleted := r.deleted;
  -- Customers first, with every copy made from them. Its own rule skips a
  -- company still connected; this one is not.
  v_step := shopify_redact_shop_step(r.shop_domain, least(v_left, 5000), r.company_entity_id);
  if (v_step ->> 'rows')::int > 0 then
    v_deleted := v_deleted || jsonb_build_object('customer_details', coalesce((v_deleted ->> 'customer_details')::bigint, 0) + (v_step ->> 'rows')::bigint);
  end if;

  if (v_step ->> 'done')::boolean then
    for s in select * from store_deletion_scope() x
              where x.handling = 'delete' or (x.handling = 'decide' and r.decisions ->> x.table_name = 'delete')
              order by x.ord, x.table_name loop
      exit when v_left <= 0;
      execute format('delete from public.%1$I where ctid = any (array(select ctid from public.%1$I where %2$s limit $3))',
                     s.table_name, store_deletion_where(s.match, s.key_column))
        using r.company_entity_id, r.shop_domain, v_left;
      get diagnostics n = row_count;
      v_left := v_left - n;
      if n > 0 then
        v_deleted := v_deleted || jsonb_build_object(s.table_name, coalesce((v_deleted ->> s.table_name)::bigint, 0) + n);
      end if;
    end loop;
  end if;
  update store_deletion_requests set deleted = v_deleted where id = p_id;
  if v_left <= 0 or not (v_step ->> 'done')::boolean then
    return jsonb_build_object('done', false, 'deleted', v_deleted);
  end if;

  -- Counted again rather than assumed: this is the evidence.
  v_after := store_deletion_counts(r.company_entity_id, r.shop_domain);
  select coalesce(sum((v_after ->> x.table_name)::bigint), 0) into v_remaining from store_deletion_scope() x
   where x.handling = 'delete' or (x.handling = 'decide' and r.decisions ->> x.table_name = 'delete');
  if v_remaining > 0 then return jsonb_build_object('done', false, 'deleted', v_deleted); end if;
  update store_deletion_requests set status = 'done', counts_after = v_after, finished_at = now() where id = p_id;
  return jsonb_build_object('done', true, 'deleted', v_deleted, 'left', v_after);
end $$;

-- Every company holding anything from a store, connected or not: removing a
-- connection keeps its history. Shopify waits five seconds for the webhook, and
-- reading every order of the largest store takes 28. So the three largest tables
-- answer with the first company found, and silo_orders_day, which has a row per
-- company, store and day of orders, answers for any other.
create or replace function public.store_deletion_owners(p_shop text)
returns setof uuid language plpgsql stable security definer set search_path = public as $$
declare s record; v uuid[] := '{}'; v_more uuid[];
begin
  for s in select * from store_deletion_scope() x where x.handling <> 'keep' and x.match = 'shop' loop
    if s.table_name in ('shopify_orders', 'shopify_order_lines', 'sales_by_day') then
      execute format('select array(select company_entity_id from public.%I where %I = $1%s limit 1)', s.table_name, s.key_column,
                     case when s.table_name = 'sales_by_day' then ' and source = ''shopify_api''' else '' end)
        into v_more using p_shop;
    else
      execute format('select array(select e.id from entities e where exists (select 1 from public.%I t where t.company_entity_id = e.id and t.%I = $1))',
                     s.table_name, s.key_column) into v_more using p_shop;
    end if;
    v := v || v_more;
  end loop;
  return query select distinct x from unnest(v) x where x is not null;
end $$;

-- Shopify's 30 days run from the uninstall, which the webhook logs. A row
-- without it is dated 48 hours before it arrived, the latest it can have been.
-- This only writes the request down.
create or replace function public.store_deletion_from_shopify()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform store_deletion_record(o, new.shop_domain, 'shopify', least(new.uninstalled_by, new.received_at - interval '48 hours'))
    from store_deletion_owners(new.shop_domain) o
   where not exists (select 1 from shopify_connections c
                      where c.company_entity_id = o and c.shop_domain = new.shop_domain and c.is_active is true);
  return null;
end $$;
drop trigger if exists store_deletion_from_shopify on public.shopify_compliance_requests;
create trigger store_deletion_from_shopify after insert on public.shopify_compliance_requests
  for each row when (new.topic = 'shop/redact' and new.shop_domain is not null)
  execute function public.store_deletion_from_shopify();

revoke all on function public.store_deletion_where(text, text), public.store_deletion_counts(uuid, text),
  public.store_deletion_record(uuid, text, text, timestamptz), public.store_deletion_owners(text),
  public.store_deletion_check_ledger(uuid, text, jsonb), public.store_deletion_from_shopify() from public, anon, authenticated, service_role;
revoke all on function public.store_deletion_scope(), public.store_deletion_allowed(), public.store_deletion_preview(uuid, text),
  public.store_deletion_open(uuid, text, timestamptz, text), public.store_deletion_approve(uuid, jsonb),
  public.store_deletion_cancel(uuid), public.store_deletion_step(uuid, integer) from public, anon;
grant execute on function public.store_deletion_scope(), public.store_deletion_allowed(), public.store_deletion_preview(uuid, text),
  public.store_deletion_open(uuid, text, timestamptz, text), public.store_deletion_approve(uuid, jsonb),
  public.store_deletion_cancel(uuid), public.store_deletion_step(uuid, integer) to authenticated, service_role;

select public.attach_stamp_company_entity_id_triggers();
