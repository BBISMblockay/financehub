-- 20261130220000: give the pay gate a control surface.
--
-- 20261129213000 shipped the gate as data plus one platform-admin RPC
-- (billing_set_company_gate) and no UI, so the only way to exempt a workspace
-- or extend a trial was a hand-written call. Found live 2026-11-30: the
-- Shopify App Review workspace -- the one Shopify's reviewers sign into -- had
-- a trial ending 2026-12-07, mid-review, and nothing in SILO could move it.
--
-- This migration changes no rule and no authority. It only lets the Companies
-- tab of /v2/platform-admin.html SHOW each workspace's gate state, by adding
-- four columns to platform_list_companies(). The write still goes through
-- billing_set_company_gate(), still is_platform_admin() only.
--
-- DROP then CREATE, not CREATE OR REPLACE: a set-returning function's OUT
-- columns are part of its return type, which replace cannot change. The new
-- columns are APPENDED, so every existing column keeps its position, and the
-- grants are re-stated below because a drop takes them with it.

drop function if exists public.platform_list_companies();

create function public.platform_list_companies()
returns table(
  entity_id uuid,
  title text,
  entity_key text,
  created_at timestamptz,
  member_count bigint,
  active_member_count bigint,
  owner_admin_count bigint,
  business_timezone text,
  default_currency text,
  subscription_status text,
  plan_key text,
  last_sync_at timestamptz,
  -- Appended 20261130220000. gate_has_row false is the "created before the
  -- gate existed" case, which is not the same as exempt: nothing to turn off.
  gate_has_row boolean,
  gate_required boolean,
  gate_trial_ends_at timestamptz,
  gate_note text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized';
  end if;

  return query
  select e.id,
         e.title,
         e.entity_key,
         e.created_at,
         (select count(*) from public.entity_memberships em where em.entity_id = e.id),
         (select count(*) from public.entity_memberships em
            join public.profiles pr on pr.id = em.user_id
           where em.entity_id = e.id and coalesce(pr.is_active, true)),
         (select count(*) from public.entity_memberships em
           where em.entity_id = e.id and em.role = 'owner_admin'),
         cs.business_timezone,
         cs.default_currency,
         bs.status,
         bs.plan_key,
         -- finished_at, not created_at: a queued or crashed job is not a sync.
         (select max(sj.finished_at) from public.sync_jobs sj
           where sj.company_entity_id = e.id and sj.status = 'success'),
         (g.company_entity_id is not null),
         g.billing_required,
         g.trial_ends_at,
         g.note
    from public.entities e
    left join public.company_settings cs on cs.company_entity_id = e.id
    left join public.billing_subscriptions bs on bs.company_entity_id = e.id
    left join public.billing_company_gate g on g.company_entity_id = e.id
   where e.entity_type = 'company'
   order by e.created_at desc nulls last, e.title asc;
end;
$function$;

comment on function public.platform_list_companies() is
  'Platform admin only: every tenant on this project, with its membership counts, settings, subscription, last successful sync and PAY GATE state (gate_has_row / gate_required / gate_trial_ends_at / gate_note, appended 20261130220000). Read-only -- the gate is written by billing_set_company_gate(). 20260920120000.';

revoke all on function public.platform_list_companies() from public, anon;
grant execute on function public.platform_list_companies() to authenticated;

select public.refresh_chat_schema_catalog();
