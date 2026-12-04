-- One affiliate code, every store the program sells through (Blake
-- 2026-12-03: "check code for that if program has multiple stores, it will
-- work accordingly").
--
-- A program can tick SEVERAL Shopify stores (affiliate_programs.shop_domains)
-- -- a brand's online store plus its retail stores, which have their own
-- Shopify and their own POS. Orders from every ticked store already credit the
-- affiliate (the attribution resolver reads all of them, 20261203030000), but
-- the Shopify WRITES did not: affiliate_codes carries ONE shopify_discount_id,
-- so SILO refused to make a code at all when more than one store was ticked
-- ('no_store'), and pausing, resuming and ending each touched one discount.
--
-- A discount is per store: the same code text in two stores is two discounts
-- with two ids and two windows. So the per-store facts move to their own row
-- here, one per (code, store), and affiliate_codes keeps the FIRST store's id
-- in shopify_discount_id -- every existing reader of that column (Studio's
-- "made by", the retire button, the MCP record) keeps working unchanged, and a
-- single-store program behaves exactly as it did.
--
-- Why a row per store rather than a jsonb map on the code: a store that
-- refuses (no write_discounts, a store promo already using the text, Shopify
-- down) must be VISIBLE and RETRYABLE on its own, without touching the stores
-- that worked. A row with shopify_discount_id null and shopify_create_error
-- set IS the work queue the sweep walks.

create table if not exists public.affiliate_code_shops (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  code_id           uuid not null references public.affiliate_codes(id) on delete cascade,

  -- The store's myshopify domain, exactly as shopify_connections.shop_domain
  -- and affiliate_programs.shop_domains spell it (lower case, folded by the
  -- trigger below). Not a FK to shopify_connections: a brand that disconnects
  -- and reconnects a store gets a new connection row, and the discount SILO
  -- made in that store is still there.
  shop_domain       text not null check (btrim(shop_domain) <> ''),

  -- The discount in THIS store. Null means SILO has not made it here yet --
  -- never "it is not wanted here".
  shopify_discount_id   text,
  shopify_created_at    timestamptz,
  shopify_created_via_app text,
  shopify_create_error  text,

  -- The same three pairs affiliate_codes carries, per store: off for a pause,
  -- off for good, and why the last attempt did not land.
  shopify_paused_at     timestamptz,
  shopify_pause_error   text,
  shopify_ended_at      timestamptz,
  shopify_end_error     text,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint affiliate_code_shops_discount_id check (
    shopify_discount_id is null or shopify_discount_id ~ '^gid://shopify/DiscountCodeNode/[0-9]{1,20}$')
);

-- One row per code per store: the upsert the edge function uses depends on it,
-- and two rows for one store would let a pause turn one of them off.
create unique index if not exists affiliate_code_shops_once
  on public.affiliate_code_shops (code_id, shop_domain);

create index if not exists affiliate_code_shops_company_idx
  on public.affiliate_code_shops (company_entity_id, code_id);

-- The sweep's work queue: the (code, store) pairs still waiting for Shopify.
create index if not exists affiliate_code_shops_waiting_idx
  on public.affiliate_code_shops (company_entity_id, created_at)
  where shopify_discount_id is null;

create or replace function public.affiliate_code_shops_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.shop_domain := lower(btrim(new.shop_domain));
  if new.shop_domain = '' then
    raise exception 'affiliate_code_shops: shop_domain cannot be blank';
  end if;
  -- The row belongs to the code's own company, whatever the caller passed: a
  -- per-store record under another tenant would hand them a discount id.
  select c.company_entity_id into new.company_entity_id
    from public.affiliate_codes c where c.id = new.code_id;
  if new.company_entity_id is null then
    raise exception 'affiliate_code_shops: no such affiliate code';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists affiliate_code_shops_guard_trg on public.affiliate_code_shops;
create trigger affiliate_code_shops_guard_trg
  before insert or update on public.affiliate_code_shops
  for each row execute function public.affiliate_code_shops_guard();

alter table public.affiliate_code_shops enable row level security;

drop policy if exists affiliate_code_shops_select on public.affiliate_code_shops;
create policy affiliate_code_shops_select on public.affiliate_code_shops
  for select to authenticated
  using (company_entity_id = public.active_company_id());

drop policy if exists affiliate_code_shops_write on public.affiliate_code_shops;
create policy affiliate_code_shops_write on public.affiliate_code_shops
  for all to authenticated
  using (company_entity_id = public.active_company_id() and public.can_manage_affiliate_programs())
  with check (company_entity_id = public.active_company_id() and public.can_manage_affiliate_programs());

-- No affiliate table is anon's to read, and Supabase's default privileges
-- grant every new public table to it.
revoke all on public.affiliate_code_shops from anon;
revoke execute on function public.affiliate_code_shops_guard() from public, anon, authenticated;

comment on table public.affiliate_code_shops is
  'One affiliate code in one Shopify store: the discount id SILO made or adopted there, and whether it is paused, ended or still waiting. A program with several stores ticked (affiliate_programs.shop_domains) gets one row per store, because a discount belongs to a store -- the same code text in two stores is two discounts with two ids. affiliate_codes.shopify_discount_id stays the FIRST store''s id for every existing reader. 20261204010000.';
comment on column public.affiliate_code_shops.shopify_discount_id is
  'The discount in THIS store (gid://shopify/DiscountCodeNode/...). Null = SILO has not made it here yet; shopify_create_error says why the last try did not land, and the pair is the sweep''s work queue.';
comment on column public.affiliate_code_shops.shopify_paused_at is
  'When SILO turned this store''s discount off because the affiliate was paused. The code''s own shopify_paused_at is set only when EVERY store was turned off, so "paused" never means "paused in one of three stores".';

-- ── The codes an AI is asked to create (codes:create) name their stores ────
-- Unchanged in every other way: same two result sets, same instructions for
-- the seed codes. What is new is `stores` on each affiliate code -- the
-- domains the brand ticked for that program -- and the instruction to create
-- the code in EACH of them and record each one.
create or replace function public.silo_api_codes_to_create(p_limit integer default 25)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_grant   public.silo_api_grants;
  v_company uuid;
  v_codes   json;
  v_seeds   json;
begin
  v_grant   := public.silo_api_codes_grant();
  v_company := v_grant.company_entity_id;

  select coalesce(json_agg(x order by x.requested_at, x.code), '[]'::json) into v_codes
    from (
      select c.id as code_id, c.code, c.discount_percent as percent_off,
             c.starts_on, c.ends_on, c.created_at as requested_at,
             pr.name as program, a.display_name as affiliate,
             -- Every store this program sells through: its own ticked list,
             -- else the company's connected stores (which is what one store
             -- meant before this existed).
             coalesce(
               (select array_agg(d order by d) from unnest(pr.shop_domains) as d),
               (select array_agg(sc.shop_domain order by sc.shop_domain)
                  from public.shopify_connections sc
                 where sc.company_entity_id = v_company and coalesce(sc.is_active, true))
             ) as stores,
             -- Stores the code is already in, so a second call creates only
             -- what is missing.
             coalesce((select array_agg(s.shop_domain order by s.shop_domain)
                         from public.affiliate_code_shops s
                        where s.code_id = c.id and s.shopify_discount_id is not null), '{}') as already_in
        from public.affiliate_codes c
        join public.affiliate_programs pr on pr.id = c.program_id and pr.company_entity_id = v_company
        join public.affiliates a on a.id = c.affiliate_id and a.company_entity_id = v_company
       where c.company_entity_id = v_company
         and c.status = 'pending'
       order by c.created_at, c.code
       limit least(greatest(coalesce(p_limit, 25), 1), 50)) x;

  select coalesce(json_agg(y order by y.approved_at, y.code), '[]'::json) into v_seeds
    from (
      select s.id as code_id, s.code, s.discount_percent as percent_off,
             s.product_title as product, s.product_path,
             s.customer_email, 1 as usage_limit, s.decided_at as approved_at,
             pr.name as program, a.display_name as affiliate
        from public.affiliate_seed_claims s
        join public.affiliate_programs pr on pr.id = s.program_id and pr.company_entity_id = v_company
        join public.affiliates a on a.id = s.affiliate_id and a.company_entity_id = v_company
       where s.company_entity_id = v_company
         and s.state = 'approved'
       order by s.decided_at, s.code
       limit least(greatest(coalesce(p_limit, 25), 1), 50)) y;

  return json_build_object(
    'codes', v_codes,
    'timezone', public.silo_company_timezone(v_company),
    'how_to_create',
      'Create each one in the person''s Shopify store as a discount CODE (not an automatic discount): '
      || 'the exact code text, percent_off percent off the whole order, all products, starting on starts_on and '
      || 'ending at the end of ends_on (no end when ends_on is null), in the timezone given, with no minimum and '
      || 'no usage limit. Create it in EVERY store listed in stores -- a discount belongs to one store, and the '
      || 'affiliate earns on orders from all of them -- but skip any store already in already_in. If a discount '
      || 'with that exact code already exists in a store, do not create another: use the existing one''s id. '
      || 'Then call mark_affiliate_code_created ONCE PER STORE with code_id, that store''s shop_domain and the '
      || 'Shopify discount id it has there (gid://shopify/DiscountCodeNode/...). Only for a code you actually '
      || 'created or found in that store.',
    'seed_codes', v_seeds,
    'how_to_create_seed_codes',
      'These are NOT like the codes above. Each is a product-seeding code: create it in the person''s Shopify '
      || 'store as a discount CODE with the exact code text, percent_off percent off, applying ONLY to the one '
      || 'product named in product (product_path is its page on the store, /products/<handle>, when known), '
      || 'usable ONCE in total (usage limit 1, one use per customer), and available ONLY to the Shopify customer '
      || 'with customer_email (find that customer, or create them with that email, and select them as the only '
      || 'eligible customer). No minimum, starting now, no end date. ONE store only, the store the program''s '
      || 'links open: a one-use code made in two stores can be used twice. If you cannot restrict it to that '
      || 'customer and that product, do not create it; tell the person instead. If a discount with that exact '
      || 'code already exists, use its id. Then call mark_affiliate_code_created with the discount id, as for '
      || 'the codes above.',
    'note', case when json_array_length(v_codes) = 0 and json_array_length(v_seeds) = 0 then
      'No codes are waiting. A person asks for one in Affiliate Studio (Affiliates -> Give an affiliate a code), '
      || 'or approves a product request.' end);
end;
$$;

comment on function public.silo_api_codes_to_create(integer) is
  'MCP / developer API tool (codes:create): the affiliate codes a person asked for in Affiliate Studio that are waiting to be created in Shopify (status pending), each with the discount it should give, its dates, the stores it belongs in and the stores it is already in, plus the instruction for creating it; plus approved product-seeding codes (one use, one product, one customer, one store) with their own instruction. Reads only; SILO writes nothing to Shopify. 20261110160000, seed codes 20261113094000, stores 20261204010000.';

revoke all on function public.silo_api_codes_to_create(integer)
  from public, anon, authenticated, silo_revoked;
grant execute on function public.silo_api_codes_to_create(integer) to silo_integration;

-- ── Recording one created code, now per store ─────────────────────────────
-- The two-argument form is DROPPED rather than left beside this one: two
-- functions whose first two parameters match would make every existing
-- two-argument call ambiguous. The new parameter has a default, so a call
-- that passes only the old two still resolves here and still means what it
-- meant -- the program's one store.
drop function if exists public.silo_api_mark_code_created(uuid, text);

create or replace function public.silo_api_mark_code_created(
  p_code_id uuid,
  p_shopify_discount_id text,
  p_shop_domain text default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_grant   public.silo_api_grants;
  v_company uuid;
  v_user    uuid;
  v_app     text;
  v_gid     text := btrim(coalesce(p_shopify_discount_id, ''));
  v_shop    text := nullif(lower(btrim(coalesce(p_shop_domain, ''))), '');
  v_c       record;
  v_s       record;
  v_used    integer;
  v_stores  text[];
  v_known   text[];
  v_missing text[];
  v_row     public.affiliate_code_shops;
begin
  v_grant   := public.silo_api_codes_grant();
  v_company := v_grant.company_entity_id;
  v_user    := v_grant.user_id;
  v_app     := public.silo_api_app_name(v_grant.client_id, v_grant.app_key);

  -- A bare number is the same discount; store the one canonical form.
  if v_gid ~ '^[0-9]{1,20}$' then
    v_gid := 'gid://shopify/DiscountCodeNode/' || v_gid;
  end if;
  if v_gid !~ '^gid://shopify/DiscountCodeNode/[0-9]{1,20}$' then
    raise exception 'invalid_discount_id: pass the Shopify discount id, gid://shopify/DiscountCodeNode/<number>'
      using errcode = 'check_violation';
  end if;

  -- ── A product-seeding code (20261113094000) ────────────────────────────
  -- One store only (see how_to_create_seed_codes), so shop_domain plays no
  -- part here and a seed claim keeps its single id.
  select s.id, s.code, s.state, s.shopify_discount_id, s.code_created_by_grant_id
    into v_s
    from public.affiliate_seed_claims s
   where s.id = p_code_id and s.company_entity_id = v_company
   for update;

  if v_s.id is not null then
    if v_s.state = 'code_ready' and v_s.code_created_by_grant_id = v_grant.id then
      return json_build_object('code_id', v_s.id, 'code', v_s.code, 'status', 'active', 'replayed', true,
        'shopify_discount_id', v_s.shopify_discount_id, 'via', v_app, 'kind', 'seed');
    end if;
    if v_s.state <> 'approved' then
      raise exception 'not_pending: only an approved seed code waiting for Shopify can be marked created; this one is %', v_s.state
        using errcode = 'check_violation';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('silo_api_writes:' || v_grant.id::text, 0));
    select count(*) into v_used
      from public.silo_api_writes w
     where w.grant_id = v_grant.id
       and w.created_at > now() - interval '1 day';
    if v_used >= public.silo_api_write_cap() then
      raise exception 'write_cap_reached: this connection has used its % writes for today', public.silo_api_write_cap()
        using errcode = 'check_violation';
    end if;

    update public.affiliate_seed_claims
       set state = 'code_ready', shopify_discount_id = v_gid, code_created_at = now(),
           code_created_by_grant_id = v_grant.id, code_created_via_app = v_app
     where id = v_s.id;

    insert into public.silo_api_writes (company_entity_id, grant_id, user_id, via, kind, target_id)
    values (v_company, v_grant.id, v_user, 'app', 'code_created', v_s.id);

    return json_build_object('code_id', v_s.id, 'code', v_s.code, 'status', 'active', 'replayed', false,
      'shopify_discount_id', v_gid, 'via', v_app, 'kind', 'seed');
  end if;

  -- ── An affiliate code ────────────────────────────────────────────────────
  select c.id, c.code, c.status, c.program_id, c.shopify_discount_id, c.shopify_created_by_grant_id
    into v_c
    from public.affiliate_codes c
   where c.id = p_code_id and c.company_entity_id = v_company
   for update;

  if v_c.id is null then
    raise exception 'unknown_code: no such affiliate code in this company'
      using errcode = 'check_violation';
  end if;

  -- Which stores this code belongs in, and which it is already in. Both are
  -- reported back, so the caller knows whether anything is still owed.
  select coalesce(
           (select array_agg(d order by d) from unnest(pr.shop_domains) as d),
           (select array_agg(sc.shop_domain order by sc.shop_domain)
              from public.shopify_connections sc
             where sc.company_entity_id = v_company and coalesce(sc.is_active, true)))
    into v_stores
    from public.affiliate_programs pr
   where pr.id = v_c.program_id and pr.company_entity_id = v_company;
  v_stores := coalesce(v_stores, '{}');

  -- A store named that this program does not sell through is refused rather
  -- than recorded: a discount id filed under the wrong store would be paused
  -- and ended in the wrong place.
  if v_shop is not null and array_length(v_stores, 1) is not null and not (v_shop = any(v_stores)) then
    raise exception 'unknown_store: % is not one of this program''s Shopify stores (%)', v_shop, array_to_string(v_stores, ', ')
      using errcode = 'check_violation';
  end if;
  -- No store named: only honest when there is exactly one to mean.
  if v_shop is null then
    if array_length(v_stores, 1) = 1 then
      v_shop := v_stores[1];
    elsif array_length(v_stores, 1) > 1 then
      raise exception 'store_required: this program sells through % stores (%), so pass shop_domain -- the store you created this discount in', array_length(v_stores, 1), array_to_string(v_stores, ', ')
        using errcode = 'check_violation';
    end if;
  end if;

  -- Already recorded for THIS store by this connection: the same answer, no
  -- second change and no second write counted.
  select * into v_row from public.affiliate_code_shops s
   where s.code_id = v_c.id and s.shop_domain = coalesce(v_shop, '')
   for update;
  if v_row.id is not null and v_row.shopify_discount_id = v_gid then
    select coalesce(array_agg(s.shop_domain order by s.shop_domain), '{}') into v_known
      from public.affiliate_code_shops s where s.code_id = v_c.id and s.shopify_discount_id is not null;
    return json_build_object('code_id', v_c.id, 'code', v_c.code, 'status', v_c.status, 'replayed', true,
      'shopify_discount_id', v_gid, 'shop_domain', v_shop, 'via', v_app,
      'stores', v_stores, 'created_in', v_known);
  end if;
  -- The pre-store record of the same thing (one id on the code, 20261110160000).
  if v_row.id is null and v_c.status = 'active' and v_c.shopify_discount_id = v_gid
     and v_c.shopify_created_by_grant_id = v_grant.id then
    return json_build_object('code_id', v_c.id, 'code', v_c.code, 'status', 'active', 'replayed', true,
      'shopify_discount_id', v_gid, 'shop_domain', v_shop, 'via', v_app,
      'stores', v_stores, 'created_in', v_stores);
  end if;

  -- A code that is neither pending nor active is retired or cancelled: there
  -- is nothing to record against it. An ACTIVE code is still open to another
  -- store -- that is the whole point of this function taking a store.
  if v_c.status not in ('pending', 'active') then
    raise exception 'not_pending: only a code waiting for Shopify (from codes_to_create) can be marked created; this one is %', v_c.status
      using errcode = 'check_violation';
  end if;

  -- One connection's writes are counted one call at a time: two calls for
  -- different codes cannot both see the last free write.
  perform pg_advisory_xact_lock(hashtextextended('silo_api_writes:' || v_grant.id::text, 0));
  select count(*) into v_used
    from public.silo_api_writes w
   where w.grant_id = v_grant.id
     and w.created_at > now() - interval '1 day';
  if v_used >= public.silo_api_write_cap() then
    raise exception 'write_cap_reached: this connection has used its % writes for today', public.silo_api_write_cap()
      using errcode = 'check_violation';
  end if;

  -- The per-store record, when a store is known. (A company with no store
  -- connected at all still records the one id on the code, as before.)
  if v_shop is not null then
    insert into public.affiliate_code_shops as s
      (company_entity_id, code_id, shop_domain, shopify_discount_id, shopify_created_at, shopify_created_via_app)
    values (v_company, v_c.id, v_shop, v_gid, now(), v_app)
    on conflict (code_id, shop_domain) do update
      set shopify_discount_id = excluded.shopify_discount_id,
          shopify_created_at = excluded.shopify_created_at,
          shopify_created_via_app = excluded.shopify_created_via_app,
          shopify_create_error = null;
  end if;

  -- Activating it runs the overlap guard: a code another affiliate got in
  -- the meantime refuses here, in the guard's own words. The code's own
  -- shopify_discount_id is the FIRST store's, and is not overwritten by a
  -- later store -- every existing reader of that column means "SILO's code".
  if v_c.status = 'pending' then
    update public.affiliate_codes
       set status = 'active', shopify_discount_id = v_gid, shopify_created_at = now(),
           shopify_created_by_grant_id = v_grant.id, shopify_created_via_app = v_app,
           changed_by = v_user
     where id = v_c.id;
  elsif v_c.shopify_discount_id is null then
    update public.affiliate_codes set shopify_discount_id = v_gid, changed_by = v_user
     where id = v_c.id;
  end if;

  insert into public.silo_api_writes (company_entity_id, grant_id, user_id, via, kind, target_id)
  values (v_company, v_grant.id, v_user, 'app', 'code_created', v_c.id);

  select coalesce(array_agg(s.shop_domain order by s.shop_domain), '{}') into v_known
    from public.affiliate_code_shops s where s.code_id = v_c.id and s.shopify_discount_id is not null;
  select coalesce(array_agg(d order by d), '{}') into v_missing
    from unnest(v_stores) as d where not (d = any(v_known));

  return json_build_object('code_id', v_c.id, 'code', v_c.code, 'status', 'active', 'replayed', false,
    'shopify_discount_id', v_gid, 'shop_domain', v_shop, 'via', v_app,
    'stores', v_stores, 'created_in', v_known, 'still_to_create_in', v_missing,
    'note', case when array_length(v_missing, 1) is not null
      then 'This code is live. It is not in ' || array_to_string(v_missing, ', ')
           || ' yet: create it there too and call this again with that shop_domain.' end);
end;
$$;

comment on function public.silo_api_mark_code_created(uuid, text, text) is
  'MCP / developer API tool (codes:create): records that a code from codes_to_create now exists in Shopify, with the discount id and the store it is in. Called once PER STORE for a program that sells through several (20261204010000): the first call makes the code active, each one writes the affiliate_code_shops row SILO pauses, resumes and ends by. shop_domain may be omitted only when the program has exactly one store. Replaces the two-argument form of 20261110160000.';

revoke all on function public.silo_api_mark_code_created(uuid, text, text)
  from public, anon, authenticated, silo_revoked;
grant execute on function public.silo_api_mark_code_created(uuid, text, text) to silo_integration;

-- The insert backstop for company_entity_id (not automatic; verify check 6).
select public.attach_stamp_company_entity_id_triggers();

-- Ask SILO's map of the public schema.
select public.refresh_chat_schema_catalog();
