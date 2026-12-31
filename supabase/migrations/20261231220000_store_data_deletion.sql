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
--   store_deletion_approve  a platform admin says yes, and names anything kept
--   store_deletion_step     deletes one bounded batch; call until done
--
-- NOTHING IS DELETED BY THIS MIGRATION OR ON A SCHEDULE. A Shopify
-- shop/redact opens a request by itself; a person approves each one.
--
-- Everything goes unless the person approving says otherwise (Blake,
-- 2026-12-31). A 'decide' table is one that a law may require somebody to
-- keep: keeping it needs the reason written down.
--
-- One thing always stays. The commission ledger is append-only and says what
-- an affiliate is owed or was paid, so the order credit behind an entry stays
-- with it. A credit nobody was paid for goes.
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
  -- when a run first found nothing left; done needs that to hold for a day
  clean_since timestamptz,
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

-- Which company has ever had which store, and when it was last authorized.
-- A store's data only arrives through a connection, so this names every owner,
-- and it outlives the connection: removing a store keeps its history, and an
-- approval given before the store came back must still be refused afterwards.
create table if not exists public.shopify_store_installs (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  shop_domain text not null,
  last_granted_at timestamptz not null default '-infinity',
  primary key (shop_domain, company_entity_id)
);
alter table public.shopify_store_installs enable row level security;
revoke all on public.shopify_store_installs from anon, authenticated;

create or replace function public.store_deletion_note_install()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into shopify_store_installs as i (company_entity_id, shop_domain, last_granted_at)
  values (new.company_entity_id, new.shop_domain, greatest(new.created_at, new.reopened_at, new.authorized_at))
  on conflict (shop_domain, company_entity_id) do update set last_granted_at = greatest(i.last_granted_at, excluded.last_granted_at);
  return null;
end $$;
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
    (35, 'integration_bootstrap_jobs',      'connection', 'connection_id', 'delete', 'first import log'),
    (36, 'integration_feed_health',         'connection', 'connection_id', 'delete', 'sync state'),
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
    (99, 'shopify_store_installs',          'shop', 'shop_domain', 'keep', 'which company had the store and when; refuses an old approval'),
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

-- The same counts, a few seconds at a time: the largest store takes longer
-- than one call may. Carries on from p_have; finished when it adds nothing.
create or replace function public.store_deletion_count_more(p_company uuid, p_shop text, p_have jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; n bigint; v jsonb := coalesce(p_have, '{}'); v_from timestamptz := clock_timestamp();
begin
  for s in select * from store_deletion_scope() x where x.handling <> 'keep' and not coalesce(p_have, '{}') ? x.table_name order by x.ord, x.table_name loop
    execute format('select count(*) from public.%I where %s', s.table_name, store_deletion_where(s.match, s.key_column))
      into n using p_company, p_shop;
    v := v || jsonb_build_object(s.table_name, n);
    exit when clock_timestamp() - v_from > interval '5 seconds';
  end loop;
  return v;
end $$;

-- One open request per store. Asked twice about the same install, the earlier
-- date stands. Asked about a later install, it is a new request and the old one
-- is closed: its date and any approval were about an install that is gone. A
-- late notice about an earlier install leaves a later request as it is.
create or replace function public.store_deletion_record(p_company uuid, p_shop text, p_via text, p_asked_at timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare r store_deletion_requests; v_id uuid; v_granted timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('store_deletion:' || p_company || p_shop));
  insert into shopify_store_installs (company_entity_id, shop_domain) values (p_company, p_shop) on conflict do nothing;
  select last_granted_at into v_granted from shopify_store_installs where company_entity_id = p_company and shop_domain = p_shop;
  select * into r from store_deletion_requests
   where company_entity_id = p_company and shop_domain = p_shop and status in ('open', 'approved') for update;
  if r.id is null then
    insert into store_deletion_requests (company_entity_id, shop_domain, asked_via, asked_at, due_at)
    values (p_company, p_shop, p_via, p_asked_at, p_asked_at + interval '30 days') returning id into v_id;
    return v_id;
  end if;
  if r.asked_at < v_granted and p_asked_at >= v_granted then
    -- The old one keeps its approver, decisions and counts, and cannot run.
    update store_deletion_requests set status = 'superseded', finished_at = now() where id = r.id;
    insert into store_deletion_requests (company_entity_id, shop_domain, asked_via, asked_at, due_at)
    values (p_company, p_shop, p_via, p_asked_at, p_asked_at + interval '30 days') returning id into v_id;
    return v_id;
  elsif p_asked_at < r.asked_at and (r.asked_at < v_granted or p_asked_at >= v_granted) then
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

-- Which rows of a table may go. See the header for the one exception.
create or replace function public.store_deletion_deletable(p_table text, p_match text, p_key text)
returns text language sql immutable set search_path = public as $$
  select store_deletion_where(p_match, p_key) || case when p_table = 'affiliate_attributions'
    then ' and not exists (select 1 from public.affiliate_commission_ledger l where l.attribution_id = affiliate_attributions.id)' else '' end
$$;

-- p_decisions names only what is kept: {"shopify_payouts": "<why it is kept>"}.
create or replace function public.store_deletion_approve(p_id uuid, p_decisions jsonb default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare r store_deletion_requests; v_blank text; v_unknown text;
begin
  -- A signed-in person, never a job: approving is the decision.
  if auth.uid() is null or not is_platform_admin() then
    raise exception 'store_deletion: a platform admin must approve' using errcode = '42501';
  end if;
  select * into r from store_deletion_requests where id = p_id for update;
  if r.id is null or r.status <> 'open' then raise exception 'store_deletion: no open request with that id' using errcode = '22023'; end if;
  if jsonb_typeof(p_decisions) is distinct from 'object' then raise exception 'store_deletion: decisions are required' using errcode = '22023'; end if;
  -- An empty reason is a mistake, not a yes.
  select string_agg(k, ', ') into v_blank from jsonb_object_keys(p_decisions) k where nullif(btrim(p_decisions ->> k), '') is null;
  if v_blank is not null then raise exception 'store_deletion: say why it is kept: %', v_blank using errcode = '22023'; end if;
  select string_agg(k, ', ') into v_unknown from jsonb_object_keys(p_decisions) k
   where not exists (select 1 from store_deletion_scope() s where s.handling = 'decide' and s.table_name = k);
  if v_unknown is not null then raise exception 'store_deletion: not a table to decide: %', v_unknown using errcode = '22023'; end if;
  -- Written out in full, so the record shows what was agreed to.
  select jsonb_object_agg(s.table_name, 'delete') || p_decisions into p_decisions from store_deletion_scope() s where s.handling = 'decide';
  -- A line without its order means nothing, and the reverse loses what was sold.
  if (p_decisions ->> 'shopify_orders' = 'delete') <> (p_decisions ->> 'shopify_order_lines' = 'delete') then
    raise exception 'store_deletion: orders and their lines are kept or deleted together' using errcode = '22023';
  end if;
  -- Both are worked out again from the orders, so they would come back.
  if p_decisions ->> 'shopify_orders' <> 'delete' and 'delete' in (p_decisions ->> 'silo_orders_day', p_decisions ->> 'affiliate_attributions') then
    raise exception 'store_deletion: silo_orders_day and affiliate_attributions are rebuilt from the orders; keep them too, or delete the orders' using errcode = '22023';
  end if;
  update store_deletion_requests set status = 'approved', decisions = p_decisions, approved_by = auth.uid(),
         approved_at = now() where id = p_id;
end $$;

create or replace function public.store_deletion_cancel(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not is_platform_admin() then raise exception 'store_deletion: platform admins only' using errcode = '42501'; end if;
  update store_deletion_requests set status = 'cancelled', finished_at = now() where id = p_id and status in ('open', 'approved');
  if not found then raise exception 'store_deletion: no open request with that id' using errcode = '22023'; end if;
end $$;

-- One batch. Call it until it answers done. It is done only when nothing is
-- left a day after nothing was left: a sync or a nightly rebuild that had
-- already read the store can write rows after the first empty pass.
create or replace function public.store_deletion_step(p_id uuid, p_limit integer default 2000)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r store_deletion_requests; s record; t record; v_left integer := p_limit; n integer; v_step jsonb;
  v_deleted jsonb; v_counts jsonb; v_tables integer; v_remaining bigint; v_kept bigint;
begin
  if not store_deletion_allowed() then raise exception 'store_deletion: platform admins only' using errcode = '42501'; end if;
  if p_limit is null or p_limit not between 1 and 20000 then raise exception 'store_deletion: limit must be 1..20000' using errcode = '22023'; end if;
  select * into r from store_deletion_requests where id = p_id for update;
  if r.id is null or r.status <> 'approved' then raise exception 'store_deletion: this request is not approved' using errcode = '22023'; end if;
  select count(*) into v_tables from store_deletion_scope() x where x.handling <> 'keep';

  -- Counted before anything goes, and outside the lock below.
  if (select count(*) from jsonb_object_keys(coalesce(r.counts_before, '{}'))) < v_tables then
    v_counts := store_deletion_count_more(r.company_entity_id, r.shop_domain, r.counts_before);
    update store_deletion_requests set counts_before = v_counts where id = p_id;
    if (select count(*) from jsonb_object_keys(v_counts)) < v_tables then return jsonb_build_object('done', false, 'counting', true); end if;
  end if;
  if r.counts_after is null and r.clean_since > now() - interval '24 hours' then
    return jsonb_build_object('done', false, 'waiting_until', r.clean_since + interval '24 hours', 'deleted', r.deleted);
  end if;

  -- The erasure's lock first, before any row: every writer of a table that
  -- hangs from a connection shares it, so neither can hold what the other wants.
  perform shopify_redaction_lock();

  -- Held until this batch commits, so a reconnect waits and the next batch
  -- sees it. A store connected again since it asked has new data nobody asked
  -- to delete: that needs a new request.
  perform 1 from shopify_connections where shop_domain = r.shop_domain order by id for update;
  perform 1 from shopify_store_installs where shop_domain = r.shop_domain and company_entity_id = r.company_entity_id for update;
  if exists (select 1 from shopify_connections c
              where c.company_entity_id = r.company_entity_id and c.shop_domain = r.shop_domain and c.is_active is true)
     or exists (select 1 from shopify_store_installs i
                 where i.company_entity_id = r.company_entity_id and i.shop_domain = r.shop_domain and i.last_granted_at > r.asked_at) then
    raise exception 'store_deletion: the store is connected, or was connected again after it asked' using errcode = '55000';
  end if;

  if r.counts_after is null then
    v_deleted := r.deleted;
    -- Customers first, with every copy made from them. Its own rule skips a
    -- company still connected; this one is not.
    v_step := shopify_redact_shop_step(r.shop_domain, least(v_left, 5000), r.company_entity_id);
    n := (v_step ->> 'rows')::int;
    if n > 0 then
      v_deleted := v_deleted || jsonb_build_object('customer_details', coalesce((v_deleted ->> 'customer_details')::bigint, 0) + n);
    end if;
    v_left := v_left - least(n, v_left);

    if (v_step ->> 'done')::boolean then
      for s in select * from store_deletion_scope() x
                where x.handling = 'delete' or (x.handling = 'decide' and r.decisions ->> x.table_name = 'delete')
                order by x.ord, x.table_name loop
        exit when v_left <= 0;
        -- One row per SKU, under whichever store synced it last. A product
        -- another store of this company sells moves to that store.
        if s.table_name = 'products_master' then
          update products_master p set shop_domain = o.shop_domain
            from (select distinct on (k.sku) k.sku, k.shop_domain from shopify_product_skus k
                   where k.company_entity_id = r.company_entity_id and k.shop_domain <> r.shop_domain
                   order by k.sku, k.last_seen_at desc nulls last) o
           where p.company_entity_id = r.company_entity_id and p.shop_domain = r.shop_domain and p.sku = o.sku;
          get diagnostics n = row_count;
          if n > 0 then
            v_deleted := v_deleted || jsonb_build_object('products_moved_to_another_store', coalesce((v_deleted ->> 'products_moved_to_another_store')::bigint, 0) + n);
          end if;
        end if;
        -- Rows that are kept let go of the connection in batches. Left to the
        -- foreign key, one delete would rewrite every kept order at once.
        if s.table_name = 'shopify_connections' then
          for t in select c.conrelid::regclass tbl, a.attname col from pg_constraint c
                     join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
                    where c.contype = 'f' and c.confrelid = 'public.shopify_connections'::regclass and c.confdeltype = 'n' order by 1 loop
            exit when v_left <= 0;
            execute format('update %1$s set %2$I = null where ctid = any (array(select ctid from %1$s where %3$s limit $3))',
                           t.tbl, t.col, store_deletion_where('connection', t.col)) using r.company_entity_id, r.shop_domain, v_left;
            get diagnostics n = row_count; v_left := v_left - n;
          end loop;
          exit when v_left <= 0;
        end if;
        execute format('delete from public.%1$I where ctid = any (array(select ctid from public.%1$I where %2$s limit $3))',
                       s.table_name, store_deletion_deletable(s.table_name, s.match, s.key_column))
          using r.company_entity_id, r.shop_domain, v_left;
        get diagnostics n = row_count;
        v_left := v_left - n;
        if n > 0 then
          v_deleted := v_deleted || jsonb_build_object(s.table_name, coalesce((v_deleted ->> s.table_name)::bigint, 0) + n);
        end if;
      end loop;
    end if;
    if v_left < p_limit or not (v_step ->> 'done')::boolean then
      update store_deletion_requests set deleted = v_deleted, clean_since = null where id = p_id;
      return jsonb_build_object('done', false, 'deleted', v_deleted);
    end if;
    -- Nothing was left to do.
    if r.clean_since is null then
      update store_deletion_requests set deleted = v_deleted, clean_since = now() where id = p_id;
      return jsonb_build_object('done', false, 'waiting_until', now() + interval '24 hours', 'deleted', v_deleted);
    end if;
  end if;

  -- Counted again rather than assumed: this is the evidence.
  v_counts := store_deletion_count_more(r.company_entity_id, r.shop_domain, r.counts_after);
  if (select count(*) from jsonb_object_keys(v_counts)) < v_tables then
    update store_deletion_requests set counts_after = v_counts where id = p_id;
    return jsonb_build_object('done', false, 'counting', true);
  end if;
  select coalesce(sum((v_counts ->> x.table_name)::bigint), 0) into v_remaining from store_deletion_scope() x
   where x.handling = 'delete' or (x.handling = 'decide' and r.decisions ->> x.table_name = 'delete');
  -- The credits that stay with the commission ledger are not left over.
  if r.decisions ->> 'affiliate_attributions' = 'delete' then
    select count(*) into v_kept from affiliate_attributions a where a.company_entity_id = r.company_entity_id and a.shop_domain = r.shop_domain
       and exists (select 1 from affiliate_commission_ledger l where l.attribution_id = a.id);
    v_remaining := v_remaining - v_kept;
    r.deleted := r.deleted || jsonb_build_object('credits_kept_with_the_commission_ledger', v_kept);
  end if;
  if v_remaining > 0 then
    update store_deletion_requests set counts_after = null, clean_since = null where id = p_id;
    return jsonb_build_object('done', false, 'deleted', r.deleted);
  end if;
  update store_deletion_requests set status = 'done', deleted = r.deleted, counts_after = v_counts, finished_at = now() where id = p_id;
  return jsonb_build_object('done', true, 'deleted', r.deleted, 'left', v_counts);
end $$;

-- Shopify's 30 days run from the uninstall, which the webhook logs. A row
-- without it is dated 48 hours before it arrived, the latest it can have been.
-- This only writes the request down.
create or replace function public.store_deletion_from_notice(p_shop text, p_uninstalled_by timestamptz)
returns void language sql security definer set search_path = public as $$
  select store_deletion_record(i.company_entity_id, p_shop, 'shopify', p_uninstalled_by)
    from shopify_store_installs i
   where i.shop_domain = p_shop
     and not exists (select 1 from shopify_connections c
                      where c.company_entity_id = i.company_entity_id and c.shop_domain = p_shop and c.is_active is true)
$$;
create or replace function public.store_deletion_from_shopify()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform store_deletion_from_notice(new.shop_domain, least(new.uninstalled_by, new.received_at - interval '48 hours'));
  return null;
end $$;
revoke all on function public.store_deletion_where(text, text), public.store_deletion_counts(uuid, text),
  public.store_deletion_record(uuid, text, text, timestamptz), public.store_deletion_note_install(),
  public.store_deletion_deletable(text, text, text), public.store_deletion_from_shopify(),
  public.store_deletion_from_notice(text, timestamptz), public.store_deletion_count_more(uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.store_deletion_scope(), public.store_deletion_allowed(), public.store_deletion_preview(uuid, text),
  public.store_deletion_open(uuid, text, timestamptz, text), public.store_deletion_approve(uuid, jsonb),
  public.store_deletion_cancel(uuid), public.store_deletion_step(uuid, integer) from public, anon;
grant execute on function public.store_deletion_scope(), public.store_deletion_allowed(), public.store_deletion_preview(uuid, text),
  public.store_deletion_open(uuid, text, timestamptz, text), public.store_deletion_approve(uuid, jsonb),
  public.store_deletion_cancel(uuid), public.store_deletion_step(uuid, integer) to authenticated, service_role;

-- The stores already here: every table a removed connection left rows in, then
-- every connection. The large tables are read before the triggers exist, so
-- nothing that writes a connection waits for them.
set local statement_timeout = '15min';
set local lock_timeout = '2min';
do $$ declare s record; begin
  for s in select * from public.store_deletion_scope() x where x.handling <> 'keep' and x.match = 'shop' loop
    execute format('insert into public.shopify_store_installs (company_entity_id, shop_domain)
      select t.company_entity_id, t.%1$I from public.%2$I t where t.%1$I is not null and t.company_entity_id is not null group by 1, 2
      on conflict do nothing', s.key_column, s.table_name);
  end loop;
end $$;

drop trigger if exists store_deletion_note_install on public.shopify_connections;
create trigger store_deletion_note_install after insert or update
  on public.shopify_connections for each row
  when (new.company_entity_id is not null and new.shop_domain is not null) execute function public.store_deletion_note_install();
drop trigger if exists store_deletion_from_shopify on public.shopify_compliance_requests;
create trigger store_deletion_from_shopify after insert on public.shopify_compliance_requests
  for each row when (new.topic = 'shop/redact' and new.shop_domain is not null)
  execute function public.store_deletion_from_shopify();

-- Everything that hangs from a connection shares the erasure's lock.
do $$ declare t regclass; begin
  for t in select distinct conrelid::regclass from pg_constraint
            where contype = 'f' and confrelid = 'public.shopify_connections'::regclass and confdeltype in ('n', 'c') loop
    execute format('drop trigger if exists shopify_redaction_writer on %s', t);
    execute format('create trigger shopify_redaction_writer before insert or update on %s for each statement execute function public.shopify_redaction_writer()', t);
  end loop;
end $$;

insert into public.shopify_store_installs as i (company_entity_id, shop_domain, last_granted_at)
select company_entity_id, shop_domain, max(greatest(created_at, reopened_at, authorized_at)) from public.shopify_connections
 where company_entity_id is not null and shop_domain is not null group by 1, 2
on conflict (shop_domain, company_entity_id) do update set last_granted_at = greatest(i.last_granted_at, excluded.last_granted_at);

-- Notices that arrived before this. Their 30 days are already running.
do $$ declare q record; begin
  for q in select shop_domain, least(uninstalled_by, received_at - interval '48 hours') at from public.shopify_compliance_requests n
            where topic = 'shop/redact' and shop_domain is not null
              and not exists (select 1 from public.store_deletion_requests d where d.shop_domain = n.shop_domain)
            order by received_at loop
    perform public.store_deletion_from_notice(q.shop_domain, q.at);
  end loop;
end $$;

select public.attach_stamp_company_entity_id_triggers();
select public.refresh_chat_schema_catalog();
