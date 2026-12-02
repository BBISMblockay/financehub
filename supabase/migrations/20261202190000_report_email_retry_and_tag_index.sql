-- Scheduled report email: a failed send must not lose its slot, and a
-- tag-filtered order report must not time out.
--
-- Both halves come from the same incident (2026-12-02). A monthly schedule
-- was due 12-01 07:00 in the company's zone. GitHub did not fire the delivery
-- workflow until 12-02 11:40 UTC -- the runner selects on `next_run_at <= now`
-- precisely so a late slot still delivers -- and the run then failed on
-- `canceling statement due to statement timeout`. The runner CLAIMS a due row
-- by advancing next_run_at before it delivers (that claim is what stops two
-- overlapping runs sending twice), so the failure left next_run_at pointing at
-- 2027-01-01 and December's export was never sent, never retried and never
-- announced. `last_error` landed in a column no surface read.
--
-- 1. consecutive_failures turns the claim into a lease a failure can shorten:
--    the runner re-arms next_run_at a short way out, up to a bounded number of
--    attempts, and never past the slot the cadence would have produced anyway.
--    A schedule that is simply broken therefore retries a few times and then
--    waits for its next natural slot, rather than retrying for ever.
-- 2. The report that timed out is `where tags = '<one tag string>'` over
--    shopify_orders, which had no index covering tags: a sequential scan of
--    1.02M rows / 404 MB. Warm that is ~1.2s, cold it is past the 8s the
--    `authenticated` role allows -- and a scheduled send at 03:40 competes
--    with the nightly sync for cache. The index is partial on `tags is not
--    null` (a third of the table), a predicate the planner proves from an
--    equality against a literal, so the report's own query still uses it.
--    Filtering orders by a Shopify tag is a generic reporting shape, not one
--    company's query.
--
-- The index build takes a SHARE lock on shopify_orders for its duration, so a
-- Shopify sync write that lands during the apply waits rather than fails.

alter table public.report_email_schedules
  add column if not exists consecutive_failures integer not null default 0;

comment on column public.report_email_schedules.consecutive_failures is
  'Failed delivery attempts since the last success. The runner re-arms next_run_at for a bounded retry while this is below its cap, and resets it to 0 on a successful send.';

create index if not exists shopify_orders_co_tags_idx
  on public.shopify_orders (company_entity_id, tags)
  where tags is not null;

-- The view is DROPPED and rebuilt, not replaced. It selects `s.*`, which a
-- view stores expanded, so the new column would never appear in it otherwise --
-- and `create or replace view` refuses the rebuild outright, because s.*'s new
-- column lands before target_title and renaming a view column is not a replace.
drop view if exists public.report_email_schedules_v;

create view public.report_email_schedules_v
with (security_invoker = true)
as
select
  s.*,
  coalesce(r.title, d.name) as target_title,
  p.name as created_by_name,
  p.email as created_by_email,
  (select count(*)::integer from public.report_email_subscriptions sub where sub.schedule_id = s.id) as subscriber_count,
  (
    select r2.status
    from public.report_email_runs r2
    where r2.schedule_id = s.id
    order by r2.started_at desc
    limit 1
  ) as last_run_status
from public.report_email_schedules s
left join public.silo_chat_saved_reports r on r.id = s.report_id
left join public.dashboards d on d.id = s.dashboard_id
left join public.profiles p on p.id = s.created_by;

grant select on public.report_email_schedules_v to authenticated;
