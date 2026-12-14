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
-- A day outside the bound is never claimed, and nothing else will ever settle
-- it either -- so the prune has to be the one that clears it, or a single
-- refund on a Black Friday order leaves that day dirty FOR EVER: one row per
-- historical day ever touched, and `days_pending` in shopify_live_freshness_v
-- reporting a backlog that can never drain, on the very view a page reads to
-- say "as of N min ago" (found in review). So:
--
--   * shopify_webhook_prune also deletes a day that is DIRTY but can no longer
--     be claimed, once it is a week past the horizon. Deleting it loses nothing
--     -- the row was only ever a note to rebuild, the rebuild belongs to the
--     nightly now, and sales_by_day is untouched by any of this.
--   * days_pending counts only days the LIVE feed still owes, which is what the
--     number has always been read as.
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

-- ------------------------------------------------------------------ prune
-- Same contract, plus the one deletion that keeps the queue finite.
create or replace function public.shopify_webhook_prune(p_days integer default 3)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_rows integer;
begin
  delete from public.shopify_webhook_events
   where received_at < now() - make_interval(days => greatest(coalesce(p_days, 3), 1));
  get diagnostics v_rows = row_count;

  -- A day that is clean and old is finished with.
  delete from public.shopify_live_refresh_days
   where refreshed_at is not null
     and dirty_at <= refreshed_at
     and refreshed_at < now() - interval '7 days';

  -- And a day that is still dirty but can no longer be claimed: the live feed
  -- cannot do it and will never settle it, so keeping the row only reports a
  -- backlog that can never drain. The nightly sync owns that day now.
  delete from public.shopify_live_refresh_days
   where (refreshed_at is null or dirty_at > refreshed_at)
     and day_date < current_date - 10;

  return v_rows;
end;
$$;

revoke all on function public.shopify_webhook_prune(integer) from public, anon, authenticated;

-- ------------------------------------------------------------- freshness
-- days_pending is what a page reads to say how far behind the live feed is, so
-- it counts the days the LIVE feed still owes -- not the ones it has handed to
-- the nightly. Everything else about the view is unchanged (20261214140000).
drop view if exists public.shopify_live_freshness_v;
create view public.shopify_live_freshness_v
with (security_invoker = false) as
select c.id                                          as connection_id,
       c.company_entity_id,
       c.shop_domain,
       s.last_webhook_at,
       s.last_live_refresh_at,
       (c.meta ->> 'last_sales_sync_at')::timestamptz as last_sales_sync_at,
       s.webhooks_registered_at,
       coalesce((select count(*) from public.shopify_live_refresh_days d
                  where d.connection_id = c.id
                    and (d.refreshed_at is null or d.dirty_at > d.refreshed_at)
                    and d.day_date >= current_date - 3
                    and d.day_date <= current_date + 1), 0) as days_pending,
       coalesce(c.sync_enabled, false)                as sync_enabled
  from public.shopify_connections c
  left join public.shopify_live_state s on s.connection_id = c.id
 where c.is_active is true
   and c.company_entity_id = public.active_company_id();

comment on view public.shopify_live_freshness_v is
  'Per Shopify connection of the ACTIVE company: when a webhook last arrived, when a live day rebuild last finished, when the nightly sync last ran, whether the order webhooks are registered, and how many days INSIDE THE LIVE HORIZON are waiting. A definer wrapper with an explicit company filter, because days_pending counts a service-role-only table. 20261214170000.';

revoke all on public.shopify_live_freshness_v from anon;
grant select on public.shopify_live_freshness_v to authenticated;
