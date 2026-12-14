-- A live rebuild claims only days the live feed is FOR.
--
-- Found by reading production hours after the live feed shipped: 99 of 240
-- runs in four hours died with WORKER_RESOURCE_LIMIT, with the queue 42 days
-- deep and almost all of it historical. A refund on a Black Friday order marks
-- a 2,500-SKU day dirty, and rebuilding one of those inside an edge worker is
-- the heaviest thing the function ever attempts: the worker is killed, the day
-- settles nothing, and it is claimed again every minute until it burns all
-- eight attempts.
--
-- The webhook now refuses to QUEUE such a day (daysWithinLiveHorizon), but the
-- days already queued would still be claimed -- oldest dirty first, one per run
-- -- so today's sales would wait behind a backlog that can only fail. The bound
-- belongs here as well as there: a claim is where "which days does the live
-- feed do" is finally decided, and this is the one copy no deploy can skip.
--
-- current_date - 3 and + 1, not the function's own two days: the day strings are
-- the SHOP's local day, which can sit either side of the server's, and the
-- bound is deliberately the generous end of the same rule. Everything older is
-- the nightly sync's work, which has hours and a gigabyte to do it in, and
-- everything further ahead is a skewed clock that nothing would ever reconcile.
--
-- A day outside the bound is simply never claimed. It is not deleted and not
-- marked clean: shopify_webhook_prune clears it once it is no longer dirty, and
-- until then it is an honest record that the day is owed to the nightly.
--
-- 20261214170000.

create or replace function public.shopify_claim_live_refresh(
  p_owner         text,
  p_lease_seconds integer default 120,
  p_limit         integer default 3
)
returns table (connection_id uuid, day_date date, company_entity_id uuid, attempts integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(btrim(p_owner), '') = '' then
    raise exception 'shopify_claim_live_refresh needs an owner';
  end if;

  return query
  with due as (
    select d.connection_id, d.day_date
      from public.shopify_live_refresh_days d
      join public.shopify_connections c on c.id = d.connection_id
     where (d.refreshed_at is null or d.dirty_at > d.refreshed_at)
       and (d.claim_expires_at is null or d.claim_expires_at < now())
       and d.attempts < 8
       and d.day_date >= current_date - 3
       and d.day_date <= current_date + 1
       and c.is_active is true
       and coalesce(c.sync_enabled, false) is true
     order by d.dirty_at
     limit greatest(coalesce(p_limit, 3), 1)
     for update of d skip locked
  )
  update public.shopify_live_refresh_days t
     set claimed_by       = btrim(p_owner),
         claim_dirty_at   = t.dirty_at,
         claim_expires_at = now() + make_interval(secs => greatest(coalesce(p_lease_seconds, 120), 10)),
         attempts         = t.attempts + 1
    from due
   where t.connection_id = due.connection_id
     and t.day_date = due.day_date
  returning t.connection_id, t.day_date, t.company_entity_id, t.attempts;
end;
$$;

revoke all on function public.shopify_claim_live_refresh(text, integer, integer)
  from public, anon, authenticated;

-- The days the old function left leased are released, so the ones inside the
-- horizon are claimable at once rather than after their lease runs out. Their
-- attempt counts stay: a day that really is failing should still reach the cap.
update public.shopify_live_refresh_days
   set claimed_by = null, claim_dirty_at = null, claim_expires_at = null
 where claim_expires_at is not null
   and claim_expires_at < now();
