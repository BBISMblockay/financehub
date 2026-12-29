-- One personal release notification for existing connected-AI users.
-- No permission grant, revocation, registration, or automatic reconnect.
-- A later consent without reports:write is deliberate; do not prompt it.
-- The existing bell RLS and read markers apply. One notice per person/company
-- for this release, even when several app slots qualify or migrations replay.
with latest as (
  select distinct on (g.company_entity_id,g.user_id,g.app_key,g.slot)
         g.company_entity_id,g.user_id,g.app_key,g.slot,g.consented_at,g.scopes,g.writes_paused_at
  from public.silo_api_grants g
  join public.profiles p on p.id=g.user_id and p.is_active
  where g.revoked_at is null and g.expires_at > now()
    and coalesce(g.last_used_at,g.consented_at) > now()-interval '30 days'
    and exists (select 1 from public.entity_memberships m
                 where m.entity_id=g.company_entity_id and m.user_id=g.user_id)
  order by g.company_entity_id,g.user_id,g.app_key,g.slot,
           g.consented_at desc,g.generation desc,g.id desc
), eligible as (
  select distinct company_entity_id,user_id from latest
  where consented_at < timestamptz '2026-12-22 21:00:00+00'
    and not ('reports:write'=any(scopes)) and writes_paused_at is null
)
insert into public.silo_notifications
  (company_entity_id,kind,title,url,target_user_id,severity,event_key)
select company_entity_id,'mcp.new_tools',
       'New AI tools: reconnect to save live dashboards',
       '/v2/settings-connect-ai.html#mcp-upgrade',user_id,'info',
       'mcp-dashboard-tools-2026-12-22'
from eligible
on conflict do nothing;
