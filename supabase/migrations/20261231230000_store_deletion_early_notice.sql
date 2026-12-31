-- A Shopify deletion notice that arrives sooner than 48 hours (2026-12-31).
--
-- shop/redact is documented as 48 hours after an uninstall, and 20261231220000
-- dates its request that way. On 2026-12-31 Shopify sent one ten minutes after
-- the uninstall, for a review store it had closed. The request was dated
-- before the store had connected, read as being about an earlier install, and
-- could never run.
--
-- 20261231220000's function with one rule added. Deletes nothing.
create or replace function public.store_deletion_record(p_company uuid, p_shop text, p_via text, p_asked_at timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare r store_deletion_requests; v_id uuid; v_granted timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('store_deletion:' || p_company || p_shop));
  insert into shopify_store_installs (company_entity_id, shop_domain) values (p_company, p_shop) on conflict do nothing;
  select last_granted_at into v_granted from shopify_store_installs where company_entity_id = p_company and shop_domain = p_shop;
  select * into r from store_deletion_requests
   where company_entity_id = p_company and shop_domain = p_shop and status in ('open', 'approved') for update;
  -- Shopify's 48 hours are not a rule: a store it closes is reported within
  -- minutes, so the date worked back from the notice can fall before the store
  -- last connected. It left after that. A request already dated later stands.
  if p_via = 'shopify' and p_asked_at < v_granted and (r.id is null or r.asked_at < v_granted) then p_asked_at := v_granted; end if;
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
revoke all on function public.store_deletion_record(uuid, text, text, timestamptz) from public, anon, authenticated, service_role;

-- The requests already written down with such a date, for stores not connected.
update public.store_deletion_requests r
   set asked_at = i.last_granted_at, due_at = i.last_granted_at + interval '30 days'
  from public.shopify_store_installs i
 where i.company_entity_id = r.company_entity_id and i.shop_domain = r.shop_domain
   and r.status = 'open' and r.asked_via = 'shopify' and r.asked_at < i.last_granted_at
   and not exists (select 1 from public.shopify_connections c
                    where c.company_entity_id = r.company_entity_id and c.shop_domain = r.shop_domain and c.is_active is true);
