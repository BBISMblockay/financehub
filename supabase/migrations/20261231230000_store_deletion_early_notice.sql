-- A Shopify deletion notice that arrives sooner than 48 hours (2026-12-31).
--
-- shop/redact is documented as 48 hours after an uninstall, and 20261231220000
-- dates its request that way. On 2026-12-31 Shopify sent one ten minutes after
-- the uninstall, for a review store it had closed. The request was dated
-- before the store had connected, read as being about an earlier install, and
-- could never run.
--
-- The real uninstall is now written down when app/uninstalled arrives, and an
-- early notice is dated from it. Without that record, or for a notice raised
-- before that uninstall, nothing changes: the request stays blocked and a
-- platform admin opens one with the date they have checked. Requests already
-- there are not touched. Deletes nothing.
alter table public.shopify_store_installs add column if not exists uninstalled_at timestamptz;

-- 20261230220000's function, which also records when the store left.
create or replace function public.shopify_app_uninstalled(p_shop text, p_uninstalled_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_mirror jsonb; v_shut jsonb; v_later boolean;
begin
  if nullif(btrim(p_shop), '') is null or p_uninstalled_at is null then
    raise exception 'shopify_app_uninstalled: shop and time are required';
  end if;
  perform 1 from shopify_connections where shop_domain = p_shop order by id for update;
  select exists (select 1 from shopify_connections c
    where c.shop_domain = p_shop and c.is_active is true
      and coalesce(c.auth_method, 'oauth') = 'oauth' and c.oauth_app = 'public'
      and greatest(c.authorized_at, c.reopened_at, c.created_at, c.token_expires_at - interval '1 hour') > p_uninstalled_at)
    into v_later;
  if not v_later then
    v_mirror := shopify_app_subscription_upsert(p_shop_domain => p_shop, p_status => 'CANCELLED',
                                                p_raw => jsonb_build_object('webhook', 'app/uninstalled'));
  end if;
  v_shut := shopify_close_uninstalled(p_shop, 'public', p_uninstalled_at);
  -- An uninstall older than the last connection says nothing about it.
  update shopify_store_installs i set uninstalled_at = greatest(i.uninstalled_at, p_uninstalled_at)
   where i.shop_domain = p_shop and i.last_granted_at <= p_uninstalled_at
     and exists (select 1 from shopify_connections c where c.company_entity_id = i.company_entity_id and c.shop_domain = p_shop
                    and coalesce(c.auth_method, 'oauth') = 'oauth' and c.oauth_app = 'public')
     and not exists (select 1 from shopify_connections c
                      where c.company_entity_id = i.company_entity_id and c.shop_domain = p_shop and c.is_active is true);
  return v_shut || jsonb_build_object('applied', coalesce((v_mirror ->> 'applied')::boolean, false),
    'reason', case when v_later then 'reinstalled_since' else v_mirror ->> 'reason' end);
end $$;
revoke all on function public.shopify_app_uninstalled(text, timestamptz) from public, anon, authenticated;
grant execute on function public.shopify_app_uninstalled(text, timestamptz) to service_role;

-- p_uninstalled_by is 48 hours before Shopify raised the notice.
create or replace function public.store_deletion_from_notice(p_shop text, p_uninstalled_by timestamptz)
returns void language sql security definer set search_path = public as $$
  select store_deletion_record(i.company_entity_id, p_shop, 'shopify',
           case when p_uninstalled_by < i.last_granted_at and i.uninstalled_at >= i.last_granted_at
                 and i.uninstalled_at <= p_uninstalled_by + interval '48 hours'
                then i.uninstalled_at else p_uninstalled_by end)
    from shopify_store_installs i
   where i.shop_domain = p_shop
     and not exists (select 1 from shopify_connections c
                      where c.company_entity_id = i.company_entity_id and c.shop_domain = p_shop and c.is_active is true)
$$;
revoke all on function public.store_deletion_from_notice(text, timestamptz) from public, anon, authenticated, service_role;

select public.refresh_chat_schema_catalog();
