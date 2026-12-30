-- 20261230090000: a reinstalled Shopify store goes live again at once.
--
-- Shopify removes a store's order webhooks when the app is uninstalled. SILO
-- registers them when shopify_live_state.webhooks_registered_at is empty or a
-- week old, so the stamp from before the uninstall kept a reinstalled store
-- without them for up to a week, while Integrations still said "Live".
--
-- Connecting now clears the stamp: the next sync, which connecting starts,
-- registers them again (a no-op for any that survived), and Integrations says
-- "Live" once it has.

-- Unchanged from 20261229230000 apart from clearing the stamp.
create or replace function public.shopify_start_first_import(p_connection uuid, p_user uuid)
returns uuid
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_c   public.shopify_connections;
  v_job uuid;
begin
  select * into v_c from public.shopify_connections c where c.id = p_connection for update;
  if not found or v_c.is_active is not true then
    return null;
  end if;

  -- Every connect comes through here, whatever SILO heard about the uninstall
  -- before it, and whether or not an import follows.
  update public.shopify_live_state s set webhooks_registered_at = null
   where s.connection_id = p_connection and s.webhooks_registered_at is not null;

  if v_c.meta->>'sync_paused_at' is not null then
    return null;
  end if;

  -- Imported means a history import that SUCCEEDED since the store was last
  -- connected. A stock snapshot, a
  -- catalog sync or an import that failed is not one. Same question as
  -- IMPORT_EVIDENCE in v2/integration-enrolment.js and the worker's own check.
  if exists (
    select 1 from public.sync_jobs s
     where s.connection_id = p_connection
       and s.job_type = 'history_import' and s.status = 'success'
       and s.created_at > coalesce(v_c.reopened_at, '-infinity'::timestamptz)
  ) then
    return null;
  end if;

  update public.shopify_connections c set sync_enabled = true
   where c.id = p_connection and c.sync_enabled is not true;

  -- An open job is reused. A pending one may have spent its tries on the
  -- credentials this connect just replaced, so its failure budget
  -- (attempts - deferrals) starts again. attempts itself never goes down: it is
  -- the worker's ownership check, and reusing a number would let an old worker
  -- write over the new one's run. The wait after a failure goes too.
  insert into public.integration_bootstrap_jobs as j
    (company_entity_id, integration, connection_id, requested_by)
  values (v_c.company_entity_id, 'shopify', p_connection, p_user)
  on conflict (company_entity_id, integration, coalesce(connection_id, '00000000-0000-0000-0000-000000000000'::uuid))
    where status in ('pending', 'running')
  do update set
    deferrals = case when j.status = 'pending' then j.attempts else j.deferrals end,
    lease_until = case when j.status = 'pending' then null else j.lease_until end,
    updated_at = now()
  returning j.id into v_job;

  -- The full import waits for a worker, up to 20 minutes on a busy day. The
  -- minute job that rebuilds single days does not, so the newest orders come in
  -- through it meanwhile. day_date is the SHOP's own date, which can be a day
  -- either side of ours, so all three are asked for, today's first.
  insert into public.shopify_live_refresh_days as d (connection_id, day_date, company_entity_id, dirty_at)
  select p_connection, current_date + o.days, v_c.company_entity_id, now() - o.first * interval '1 second'
    from (values (0, 3), (1, 2), (-1, 1)) as o(days, first)
  on conflict (connection_id, day_date) do update
    set dirty_at = greatest(d.dirty_at, excluded.dirty_at), attempts = 0;
  return v_job;
end;
$function$;

revoke all on function public.shopify_start_first_import(uuid, uuid) from public, anon, authenticated;
grant execute on function public.shopify_start_first_import(uuid, uuid) to service_role;

-- Stores already reconnected on a stamp from before.
update public.shopify_live_state s set webhooks_registered_at = null
  from public.shopify_connections c
 where c.id = s.connection_id and c.reopened_at >= s.webhooks_registered_at;
