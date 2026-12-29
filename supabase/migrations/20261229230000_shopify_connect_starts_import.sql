-- 20261229230000_shopify_connect_starts_import.sql
--
-- Connecting a Shopify store starts its first import. Until now a claimed
-- install (and an in-app connect) left the store with sync off and nothing
-- queued, so its data arrived only after a person found "Start first import".
--
-- One rule, in one function, called by both connect paths:
--   * a store that has never imported is switched on and its import queued;
--   * a store reopened from closed (uninstalled, then installed again) is
--     switched on and imported again, because the gap was never synced;
--   * a store a PERSON paused (meta.sync_paused_at) is left alone;
--   * a live store that already has import history is left alone.

-- The worker cancels a first import for a store that has sync history. A
-- reopened store has history and still needs the import, so its job says so.
alter table public.integration_bootstrap_jobs
  add column if not exists reimport boolean not null default false;

create or replace function public.shopify_start_first_import(
  p_connection uuid, p_user uuid, p_reopened boolean default false)
returns uuid
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_c   public.shopify_connections;
  v_job uuid;
begin
  select * into v_c from public.shopify_connections c where c.id = p_connection for update;
  if not found or v_c.is_active is not true or v_c.meta->>'sync_paused_at' is not null then
    return null;
  end if;

  -- Imported means a history import that SUCCEEDED. A stock snapshot, a
  -- catalog sync or an import that failed is not one. Same question as
  -- IMPORT_EVIDENCE in v2/integration-enrolment.js and the worker's own check.
  if not coalesce(p_reopened, false) and exists (
    select 1 from public.sync_jobs s
     where s.connection_id = p_connection
       and s.job_type = 'history_import' and s.status = 'success'
  ) then
    return null;
  end if;

  update public.shopify_connections c set sync_enabled = true
   where c.id = p_connection and c.sync_enabled is not true;

  -- An open job is reused. A pending one may have spent its tries on the
  -- credentials this connect just replaced, so its failure budget
  -- (attempts - deferrals) starts again. attempts itself never goes down: it is
  -- the worker's ownership check, and reusing a number would let an old worker
  -- write over the new one's run.
  insert into public.integration_bootstrap_jobs as j
    (company_entity_id, integration, connection_id, requested_by, reimport)
  values (v_c.company_entity_id, 'shopify', p_connection, p_user, coalesce(p_reopened, false))
  on conflict (company_entity_id, integration, coalesce(connection_id, '00000000-0000-0000-0000-000000000000'::uuid))
    where status in ('pending', 'running')
  do update set
    reimport = j.reimport or excluded.reimport,
    deferrals = case when j.status = 'pending' then j.attempts else j.deferrals end,
    updated_at = now()
  returning j.id into v_job;
  return v_job;
end;
$function$;

-- The claim's version. Queueing must never cost the merchant the connection:
-- a failure here undoes only the queueing (sync goes back off with it), the
-- store stays connected, and Integrations offers "Start first import".
create or replace function public.shopify_try_first_import(
  p_connection uuid, p_user uuid, p_reopened boolean default false)
returns uuid
language plpgsql security definer set search_path to 'public'
as $function$
begin
  return public.shopify_start_first_import(p_connection, p_user, p_reopened);
exception when others then
  raise warning 'first import not queued for connection %: %', p_connection, sqlerrm;
  return null;
end;
$function$;

revoke all on function public.shopify_try_first_import(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.shopify_try_first_import(uuid, uuid, boolean) to service_role;

revoke all on function public.shopify_start_first_import(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.shopify_start_first_import(uuid, uuid, boolean) to service_role;

-- Unchanged from 20261130200000 apart from the two calls above.
create or replace function public.shopify_claim_pending_install(p_claim_hash text, p_company uuid, p_user uuid)
returns table(outcome text, connection_id uuid, shop_domain text)
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_p  public.shopify_pending_installs;
  v_c  public.shopify_connections;
  v_id uuid;
begin
  select * into v_p from public.shopify_pending_installs p
   where p.claim_hash = p_claim_hash for update;
  if not found or v_p.expires_at <= now() then
    return query select 'expired'::text, null::uuid, null::text;
    return;
  end if;

  -- The existing shopify_connections update trigger stamps updated_by from
  -- auth.uid(), which is null for this service-role call. Name the admin who
  -- claimed the install for the rest of THIS transaction only (is_local).
  -- Before the lookup below: PERFORM resets FOUND.
  perform set_config('request.jwt.claim.sub', p_user::text, true);

  select * into v_c from public.shopify_connections c
   where c.company_entity_id = p_company and c.shop_domain = v_p.shop_domain
   for update;

  if found and v_c.is_active is true
     and not (v_c.auth_method is not distinct from 'oauth' and v_c.oauth_app is not distinct from 'public') then
    return query select 'connected_other_way'::text, v_c.id, v_p.shop_domain;
    return;
  end if;

  if found then
    -- A closed connection of another kind may still hold its app's secret.
    delete from public.shopify_client_credentials cc where cc.connection_id = v_c.id;
    update public.shopify_connections c set
      access_token             = v_p.access_token,
      auth_method              = 'oauth',
      oauth_app                = 'public',
      token_expires_at         = v_p.token_expires_at,
      refresh_token            = v_p.refresh_token,
      refresh_token_expires_at = v_p.refresh_token_expires_at,
      shop_name         = coalesce(v_p.shop_name, c.shop_name),
      shop_currency     = coalesce(v_p.shop_currency, c.shop_currency),
      scopes_granted    = v_p.scopes_granted,
      scopes_missing    = '[]',
      scopes_checked_at = now(),
      is_active         = true,
      updated_by        = p_user,
      -- a reinstall of the same app keeps the workspace's sync choice; a
      -- connection reopened from closed is switched on below, with its import
      sync_enabled      = case when v_c.is_active is true then c.sync_enabled else false end
    where c.id = v_c.id
    returning c.id into v_id;
    delete from public.shopify_pending_installs p where p.id = v_p.id;
    perform public.shopify_try_first_import(v_id, p_user, v_c.is_active is not true);
    return query select (case when v_c.is_active is true then 'refreshed' else 'connected' end)::text,
                        v_id, v_p.shop_domain;
    return;
  end if;

  insert into public.shopify_connections (
    company_entity_id, shop_domain, access_token, auth_method, oauth_app, token_expires_at,
    refresh_token, refresh_token_expires_at,
    shop_name, shop_currency, scopes_granted, scopes_missing, scopes_checked_at,
    is_active, sync_enabled, created_by)
  values (
    p_company, v_p.shop_domain, v_p.access_token, 'oauth', 'public', v_p.token_expires_at,
    v_p.refresh_token, v_p.refresh_token_expires_at,
    v_p.shop_name, v_p.shop_currency, v_p.scopes_granted, '[]', now(),
    true, false, p_user)
  returning id into v_id;
  delete from public.shopify_pending_installs p where p.id = v_p.id;
  perform public.shopify_try_first_import(v_id, p_user);
  return query select 'connected'::text, v_id, v_p.shop_domain;
end;
$function$;

revoke all on function public.shopify_claim_pending_install(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.shopify_claim_pending_install(text, uuid, uuid) to service_role;
