-- Ask SILO could not see whether a data source is connected. Every
-- connection table (Shopify, ad platforms, QuickBooks, banks, Redo, Windsor)
-- was missing from silo_chat_schema_catalog, the query tool's allowlist,
-- and rightly so: several carry tokens or secrets. So "is my bank
-- connected?" or "why is ad spend missing?" had nothing to read, and a stale
-- or disconnected source looked like an empty business.
--
-- This view carries only the status columns, one row per connected account,
-- in one shape for every source. No token, secret, credential or meta column
-- is selected. security_invoker, so each source table's own policies decide
-- who sees its rows (Shopify: everyone in the workspace; ads, QuickBooks,
-- Redo, Windsor: admins; banks: finance or executive). Generic: any company.

create or replace view public.data_connections_v
with (security_invoker = true) as
select s.company_entity_id, 'shopify'::text as source, 'Sales' as area,
       coalesce(nullif(btrim(s.shop_name), ''), nullif(btrim(s.display_name), ''), s.shop_domain) as account_name,
       case when not coalesce(s.is_active, false) or not coalesce(s.sync_enabled, true) then 'off'
            when s.last_test_success is false then 'needs attention'
            when jsonb_typeof(s.scopes_missing) = 'array' and jsonb_array_length(s.scopes_missing) > 0 then 'needs attention'
            else 'connected' end as status,
       left(coalesce(
         case when not coalesce(s.is_active, false) then 'disconnected in SILO'
              when not coalesce(s.sync_enabled, true) then 'sync is turned off' end,
         s.last_test_error,
         case when jsonb_typeof(s.scopes_missing) = 'array' and jsonb_array_length(s.scopes_missing) > 0
              then 'missing permissions: ' || (select string_agg(x, ', ') from jsonb_array_elements_text(s.scopes_missing) x) end), 300) as detail,
       s.last_tested_at as last_checked_at
from public.shopify_connections s
union all
select a.company_entity_id, a.platform, 'Marketing',
       coalesce(nullif(btrim(a.display_name), ''), a.platform),
       case when not coalesce(a.is_active, false) or not coalesce(a.sync_enabled, true) then 'off'
            when a.last_test_success is false or a.last_test_status = 'error' then 'needs attention'
            else 'connected' end,
       left(coalesce(
         case when not coalesce(a.is_active, false) then 'disconnected in SILO'
              when not coalesce(a.sync_enabled, true) then 'sync is turned off' end,
         a.last_test_error), 300), a.last_tested_at
from public.ad_platform_connections a
union all
select q.company_entity_id, 'quickbooks', 'Accounting',
       coalesce(nullif(btrim(q.company_name), ''), 'QuickBooks'),
       case when not coalesce(q.is_active, false) then 'off'
            when q.last_test_success is false then 'needs attention'
            when q.refresh_token_expires_at < now() then 'needs attention'
            else 'connected' end,
       left(coalesce(q.last_test_error,
         case when q.refresh_token_expires_at < now() then 'sign-in expired; reconnect QuickBooks' end), 300),
       coalesce(q.last_tested_at, q.accounts_synced_at)
from public.quickbooks_connections q
union all
select p.company_entity_id, 'bank', 'Cash',
       coalesce(nullif(btrim(p.institution_name), ''), 'Bank'),
       case when p.status = 'disconnected' then 'disconnected'
            when p.last_error_code is not null then 'needs attention'
            else 'connected' end,
       p.last_error_code, p.updated_at
from public.plaid_connections p
union all
select r.company_entity_id, 'redo', 'Returns',
       coalesce(nullif(btrim(r.display_name), ''), 'Redo'),
       case when coalesce(r.is_active, false) then 'connected' else 'off' end,
       null, r.last_event_at
from public.redo_connections r
union all
select w.company_entity_id, coalesce(w.ds_id, 'windsor'), 'Marketing',
       coalesce(nullif(btrim(w.account_name), ''), w.account_id),
       case when not coalesce(w.sync_enabled, true) then 'off'
            -- partial: fields refused or unanswered, or the run stopped short.
            when w.last_sync_status in ('error', 'unsupported', 'partial') then 'needs attention'
            when w.last_sync_status is null then 'not checked yet'
            else 'connected' end,
       left(w.last_sync_error, 300), w.last_synced_at
from public.windsor_linked_accounts w;

comment on view public.data_connections_v is
  'One row per connected data source account with its status (connected, needs attention, disconnected, off, not checked yet). No tokens or secrets. security_invoker: each source table''s RLS applies. 20261222190000.';

revoke all on public.data_connections_v from public, anon;
grant select on public.data_connections_v to authenticated;

do $$
begin
  if to_regclass('public.silo_chat_schema_catalog') is null then
    return;
  end if;
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
  insert into public.silo_chat_schema_catalog (relname, relkind, description, keywords, is_hidden, updated_at)
  values (
    'data_connections_v', 'view',
    $d$Connected data sources: one row per connected account (store, ad account, accounting file, bank, returns app), with status connected / needs attention / disconnected / off / not checked yet, detail (the last error or what is missing) and last_checked_at. Read it whenever figures from a source look missing, empty, stale or short ("no ad spend", "sales stop on", "no bank balance"), and before saying the business has none of something: a source that is off, disconnected or needs attention explains the gap, so name it and say it needs reconnecting rather than reporting zero. A source with no row here is not connected at all. Rows follow each source's own access: a person who cannot see a source's settings sees no row for it, which means "not visible to you", not "not connected".$d$,
    array['connection', 'connected', 'disconnected', 'integration', 'data source', 'sync', 'reconnect', 'missing data', 'stale', 'not syncing'],
    false, now()
  )
  on conflict (relname) do update
     set description = excluded.description,
         keywords = excluded.keywords,
         is_hidden = false,
         updated_at = now();
end $$;
