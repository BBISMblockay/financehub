-- A Shopify deletion notice that arrives sooner than 48 hours (2026-12-31).
--
-- shop/redact is documented as 48 hours after an uninstall, and 20261231220000
-- dates its request that way. On 2026-12-31 Shopify sent one ten minutes after
-- the uninstall, for a review store it had closed. The request was dated
-- before the store had connected, read as being about an earlier install, and
-- could never run.
--
-- The real uninstall is now written down when app/uninstalled arrives, and an
-- early notice is dated from it. Both times must be Shopify's own: a time
-- SILO guessed because the header was missing is no evidence of which install
-- it was. Without that, or for a notice raised before the uninstall, nothing
-- changes: the request stays blocked and a platform admin opens one with the
-- date they have checked. Requests already there are not touched. Deletes
-- nothing.
alter table public.shopify_store_installs add column if not exists uninstalled_at timestamptz;

-- Called after shopify_app_uninstalled, only with the time Shopify gave. An
-- uninstall older than the last connection says nothing about it.
create or replace function public.store_deletion_note_uninstall(p_shop text, p_uninstalled_at timestamptz)
returns void language sql security definer set search_path = public as $$
  update shopify_store_installs i set uninstalled_at = greatest(i.uninstalled_at, p_uninstalled_at)
   where i.shop_domain = p_shop and i.last_granted_at <= p_uninstalled_at
     and exists (select 1 from shopify_connections c where c.company_entity_id = i.company_entity_id and c.shop_domain = p_shop
                    and coalesce(c.auth_method, 'oauth') = 'oauth' and c.oauth_app = 'public')
     and not exists (select 1 from shopify_connections c
                      where c.company_entity_id = i.company_entity_id and c.shop_domain = p_shop and c.is_active is true)
$$;
revoke all on function public.store_deletion_note_uninstall(text, timestamptz) from public, anon, authenticated;
grant execute on function public.store_deletion_note_uninstall(text, timestamptz) to service_role;

-- uninstalled_by is 48 hours before Shopify raised the notice, and null when
-- Shopify did not say when.
create or replace function public.store_deletion_from_shopify()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform store_deletion_record(i.company_entity_id, new.shop_domain, 'shopify',
            case when new.uninstalled_by < i.last_granted_at and i.uninstalled_at >= i.last_granted_at
                  and i.uninstalled_at <= new.uninstalled_by + interval '48 hours'
                 then i.uninstalled_at else least(new.uninstalled_by, new.received_at - interval '48 hours') end)
     from shopify_store_installs i
    where i.shop_domain = new.shop_domain
      and not exists (select 1 from shopify_connections c
                       where c.company_entity_id = i.company_entity_id and c.shop_domain = new.shop_domain and c.is_active is true);
  return null;
end $$;
revoke all on function public.store_deletion_from_shopify() from public, anon, authenticated, service_role;

select public.refresh_chat_schema_catalog();
