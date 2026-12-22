-- A report made in a person's own AI is saved into SILO, where it stays live.
--
-- Blake, 2026-12-22: "i think we did allow mcp to save their ai board
-- report...". It did not: SILO's connector could read everything and save
-- nothing, so a report built there was a page of numbers going stale.
--
-- It lands as an ordinary PRIVATE dashboard with its own saved reports, so the
-- whole reporting page works on it: filters, drill, editing, emailing, sharing.
--
--   * query takes filters. SQL may carry {{filter}} tokens with a declaration
--     beside it, the same declarations a saved report has.
--   * query keeps what it ran. A connection allowed to save gets a query_id
--     back, and the exact SQL is kept seven days, private to that person. The
--     save names ids, so nothing is retyped: the heaviest saved query in use is
--     57,000 characters.
--   * silo_api_save_dashboard saves all of it or none of it, from queries that
--     ran here within the week.
--   * Its own permission, reports:write, with its own box on the consent page.
--
-- Idempotent. No begin/commit: auto-apply runs the file in one transaction.

-- ── 1. What the connector ran ────────────────────────────────────────────
create table if not exists public.silo_api_kept_queries (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  user_id           uuid not null references auth.users(id) on delete cascade,
  query_sql         text not null,
  parameters        jsonb not null default '[]'::jsonb,
  sql_hash          text not null,
  -- [{name, type, repeated, samples}] from the newest run that returned rows.
  columns           jsonb not null default '[]'::jsonb,
  -- The last few distinct filter settings it ran with:
  -- [{params, rows_hash, row_count, has_more, ms, at}], newest last.
  runs              jsonb not null default '[]'::jsonb,
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null default now() + interval '7 days',
  constraint silo_api_kept_queries_parameters_is_array check (jsonb_typeof(parameters) = 'array'),
  constraint silo_api_kept_queries_runs_is_array check (jsonb_typeof(runs) = 'array')
);
create unique index if not exists silo_api_kept_queries_one
  on public.silo_api_kept_queries (company_entity_id, user_id, sql_hash);
create index if not exists silo_api_kept_queries_expires_idx
  on public.silo_api_kept_queries (expires_at);

comment on table public.silo_api_kept_queries is
  'SQL a person''s own AI ran over the connector, kept seven days so a dashboard can be saved from it by id. Private to that person: RLS is on with no policy and no role holds a grant, so only the silo_api_* definer functions reach it. 20261222210000.';

-- No policy on purpose. Nobody reads this table from a browser or a query.
alter table public.silo_api_kept_queries enable row level security;
revoke all on public.silo_api_kept_queries
  from public, anon, authenticated, silo_integration, silo_revoked, silo_api_exec;

-- ── 2. Where a saved dashboard came from ─────────────────────────────────
alter table public.dashboards add column if not exists made_in jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'dashboards_made_in_is_object'
                    and conrelid = 'public.dashboards'::regclass) then
    alter table public.dashboards add constraint dashboards_made_in_is_object
      check (made_in is null or jsonb_typeof(made_in) = 'object');
  end if;
end $$;
comment on column public.dashboards.made_in is
  'Set when a person''s own AI saved this dashboard over the connector: {app, saved_at, tiles, report_ids}. saved_at equal to updated_at is what says nobody has edited it in SILO since. Null for a dashboard made in SILO. 20261222210000.';

-- made_in goes last: create or replace may only append a column.
create or replace view public.dashboards_v
with (security_invoker = true) as
select d.id,
       d.company_entity_id,
       d.created_by,
       case when d.source = 'system' then 'SILO'::text else p.name end as created_by_name,
       d.name,
       d.description,
       d.visibility,
       d.filter_state,
       d.created_at,
       d.updated_at,
       (select count(*) from public.dashboard_widgets w where w.dashboard_id = d.id) as widget_count,
       d.source,
       d.made_in
  from public.dashboards d
  left join public.profiles p on p.id = d.created_by;

-- ── 3. The permission ────────────────────────────────────────────────────
create or replace function public.silo_api_consent(
  p_client_id text,
  p_scopes text[] default array['reports:read'::text])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- data:read since 20261030110000 (the query tool).
  -- work:write since 20261104230000: creating a task. Asked for separately on
  -- the consent screen and never implied by a read scope.
  -- outreach:send since 20261110093000: taking approved affiliate outreach to
  -- send from the person's own mailbox, and recording that it was sent. Its
  -- own box on the consent screen, never implied by work:write.
  -- codes:create since 20261110160000: reading the affiliate codes a person
  -- asked to have created in Shopify, and recording each one the person's own
  -- AI created there. Its own box; never implied by another scope.
  -- receiving:write since 20261117220000: reading a purchase order's lines so
  -- the person's own AI can record a shipment receipt against them, as a DRAFT
  -- a person confirms in SILO. Its own box; never implied by another scope.
  -- po_status:write since 20261125234500: moving a purchase order to one of
  -- the steps this company allows an AI to set, applied when the person says
  -- so in their own AI client. Its own box; never implied by receiving:write,
  -- and it can never set a step that needs a delivery confirmed.
  -- po_email:send since 20261128050000: taking the purchase-order emails a
  -- person queued in SILO, with the PO to attach, to send from the person's
  -- own mailbox, and recording that each one was sent. Its own box; never
  -- implied by po_status:write, and it can neither write nor queue an email.
  -- reports:write since 20261222210000: saving a dashboard made in the person's
  -- own AI as a PRIVATE dashboard of theirs. Its own box; never implied by
  -- data:read or work:write, and it can neither share a dashboard nor touch
  -- one a person made or edited in SILO.
  c_offered constant text[] := array['reports:read', 'data:read', 'work:write', 'outreach:send', 'codes:create', 'receiving:write', 'po_status:write', 'po_email:send', 'reports:write'];
  v_user    uuid;
  v_company uuid;
  v_aal     text;
  v_scopes  text[];
  v_app     text;
  v_gen     integer;
  v_limit   integer;
  v_slot    integer;
  v_evict   uuid;
  v_id      uuid;
begin
  -- A connection can never approve anything, least of all itself.
  if public.silo_api_is_integration() then
    raise exception 'integration_not_allowed: a connection cannot approve access'
      using errcode = 'insufficient_privilege';
  end if;

  v_user := auth.uid();
  if v_user is null then
    raise exception 'not_authenticated: sign in to approve access'
      using errcode = 'insufficient_privilege';
  end if;

  v_company := public.active_company_id();
  if v_company is null then
    raise exception 'no_active_company: open the company you are approving access for'
      using errcode = 'check_violation';
  end if;

  if not exists (
    select 1 from public.entity_memberships em
    where em.user_id = v_user and em.entity_id = v_company) then
    raise exception 'not_a_member: you are not a member of that company'
      using errcode = 'insufficient_privilege';
  end if;

  -- The assurance of the session doing the approving, as the session itself
  -- reports it. An OAuth token reads aal1 forever, so the only evidence
  -- two-factor approval happened is what was true HERE, at this moment.
  v_aal := coalesce(nullif(public.silo_api_claims() ->> 'aal', ''), 'aal1');
  if v_aal <> 'aal2' then
    raise exception 'mfa_required: finish two-step login before approving API access'
      using errcode = 'insufficient_privilege';
  end if;

  if coalesce(trim(p_client_id), '') = '' then
    raise exception 'invalid_client: no application was named'
      using errcode = 'check_violation';
  end if;

  -- Scopes are an allowlist, deduplicated, and never empty.
  select coalesce(array_agg(distinct sc), '{}')
    into v_scopes
  from unnest(coalesce(p_scopes, '{}'::text[])) sc
  where sc = any(c_offered);

  -- An unrecognised scope is REFUSED, not dropped. Measured on production
  -- 2026-11-04: an approval that ticked "also let it open tasks" stored the two
  -- read scopes and nothing else, because the page was running an older cached
  -- copy of v2/api-connections.js in which the constant for the write scope did
  -- not exist yet -- so it sent a null, this filter dropped it, and the person
  -- was told the connection was approved with a permission it did not have.
  -- Storing FEWER permissions than the person ticked, silently, is the worst
  -- outcome available here: failing in front of them costs one reload.
  if exists (
    select 1
    from unnest(coalesce(p_scopes, '{}'::text[])) sc
    where sc is null or sc <> all(c_offered)) then
    raise exception 'unknown_scope: SILO does not recognise one of the permissions this page asked for. Reload the approval page and approve again.'
      using errcode = 'check_violation';
  end if;

  if array_length(v_scopes, 1) is null then
    raise exception 'invalid_scope: no recognised scope was requested'
      using errcode = 'check_violation';
  end if;

  -- Up to silo_api_app_connection_limit() live connections per person per
  -- APPLICATION (20261102180000, slots 20261104020000).
  v_app   := public.silo_api_app_key(p_client_id);
  v_limit := public.silo_api_app_connection_limit();

  perform pg_advisory_xact_lock(
    hashtextextended(v_app || ':' || v_user::text, 0));

  select coalesce(max(g.generation), 0) into v_gen
  from public.silo_api_grants g
  where g.app_key = v_app and g.user_id = v_user;

  -- Rule 1: an authorization that never received a token is nobody's
  -- connection.
  update public.silo_api_grants
     set revoked_at = now()
   where app_key = v_app
     and user_id = v_user
     and revoked_at is null
     and auth_session_id is null
     and last_used_at is null;

  -- Rule 1b: this person's live grant for THIS SAME client registration.
  update public.silo_api_grants
     set revoked_at = now()
   where client_id = trim(p_client_id)
     and user_id = v_user
     and revoked_at is null;

  -- Rule 2: the lowest free slot, or the least recently used connection's.
  select s.n into v_slot
  from generate_series(0, v_limit - 1) as s(n)
  where not exists (
    select 1 from public.silo_api_grants g
    where g.app_key = v_app
      and g.user_id = v_user
      and g.revoked_at is null
      and g.slot = s.n)
  order by s.n
  limit 1;

  if v_slot is null then
    select g.id, g.slot into v_evict, v_slot
    from public.silo_api_grants g
    where g.app_key = v_app
      and g.user_id = v_user
      and g.revoked_at is null
      and g.slot < v_limit
    order by g.last_used_at desc nulls last, g.consented_at desc, g.id
    offset greatest(v_limit - 1, 0)
    limit 1;

    if v_evict is null then
      raise exception 'no_connection_slot: disconnect one of your existing connections to this application first'
        using errcode = 'check_violation';
    end if;

    update public.silo_api_grants
       set revoked_at = now()
     where id = v_evict
       and revoked_at is null;
  end if;

  insert into public.silo_api_grants
    (client_id, app_key, slot, user_id, company_entity_id, auth_session_id,
     generation, scopes, consented_aal, consented_at, expires_at)
  values
    (trim(p_client_id), v_app, v_slot, v_user, v_company, null,
     v_gen + 1, v_scopes, v_aal, now(), now() + interval '90 days')
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.silo_api_path_allowed()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('request.path', true), '') in (
    '/rpc/silo_api_run_report', '/rpc/silo_api_list_reports',
    '/rpc/silo_api_describe_tables', '/rpc/silo_api_query',
    '/rpc/silo_api_windsor_connections',
    '/rpc/silo_api_create_task',
    '/rpc/silo_api_scopes',
    '/rpc/silo_api_claim_outreach',
    '/rpc/silo_api_mark_outreach_sent',
    '/rpc/silo_api_codes_to_create',
    '/rpc/silo_api_mark_code_created',
    '/rpc/silo_api_connect',
    '/rpc/silo_api_record_failure',
    '/rpc/silo_api_pos_awaiting_receipt',
    '/rpc/silo_api_po_lines_for_receiving',
    '/rpc/silo_api_record_shipment_receipt',
    '/rpc/silo_api_po_status_options',
    '/rpc/silo_api_pos_for_status',
    '/rpc/silo_api_set_po_status',
    '/rpc/silo_api_po_emails_to_send',
    '/rpc/silo_api_mark_po_email_sent',
    '/rpc/silo_api_list_operations',
    '/rpc/silo_api_kept_queries',
    '/rpc/silo_api_save_dashboard')
$$;

-- One more thing a connection may write.
alter table public.silo_api_writes drop constraint if exists silo_api_writes_kind_check;
alter table public.silo_api_writes add constraint silo_api_writes_kind_check check (
  kind in ('task', 'outreach_claim', 'code_created', 'shipment_receipt', 'po_status',
           'po_email_claim', 'dashboard'));

-- Turning "Create, edit or delete a dashboard" off for someone covers this too.
create or replace function public.silo_api_write_switch_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_cap text := case new.kind
    when 'po_status' then 'set_po_status'
    when 'task' then 'create_silo_task'
    when 'outreach_claim' then 'send_affiliate_outreach'
    when 'code_created' then 'make_discount_code'
    when 'shipment_receipt' then 'draft_shipment_receipt'
    when 'po_email_claim' then 'send_po_email'
    when 'dashboard' then 'edit_dashboard'
  end;
begin
  if v_cap is not null and public.silo_operation_switched_off(new.user_id, new.company_entity_id, v_cap) then
    raise exception 'This action is turned off for you in this workspace.' using errcode = '42501';
  end if;
  return new;
end
$fn$;
revoke all on function public.silo_api_write_switch_check()
  from public, anon, authenticated, silo_integration, silo_revoked;

-- ── 4. Filters on a query ────────────────────────────────────────────────
-- The declarations a saved report carries, checked before they are used. The
-- browser and silo_api_substitute() DROP a declaration they cannot read; here
-- the author is still in the conversation, so it is said instead.
create or replace function public.silo_api_clean_parameters(p_parameters jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out   jsonb := '[]'::jsonb;
  v_item  jsonb;
  v_key   text;
  v_type  text;
  v_seen  text[] := '{}';
  v_clean jsonb;
begin
  if p_parameters is null or jsonb_typeof(p_parameters) = 'null' then
    return v_out;
  end if;
  if jsonb_typeof(p_parameters) <> 'array' then
    raise exception 'invalid_filter: filters must be a list' using errcode = 'check_violation';
  end if;
  if jsonb_array_length(p_parameters) > 30 then
    raise exception 'invalid_filter: 30 filters at most' using errcode = 'check_violation';
  end if;
  for v_item in select value from jsonb_array_elements(p_parameters) loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_filter: each filter is an object with key, type and default' using errcode = 'check_violation';
    end if;
    v_key  := lower(btrim(coalesce(v_item ->> 'key', '')));
    v_type := lower(btrim(coalesce(v_item ->> 'type', '')));
    if v_key !~ '^[a-z][a-z0-9_]{0,60}$' then
      raise exception 'invalid_filter: "%" is not a filter key; use lower case letters, numbers and _', left(v_key, 60)
        using errcode = 'check_violation';
    end if;
    if v_key = any(v_seen) then
      raise exception 'invalid_filter: % is declared twice', v_key using errcode = 'check_violation';
    end if;
    if v_type not in ('date', 'number', 'enum', 'text') then
      raise exception 'invalid_filter: % must be a date, number, enum or text', v_key using errcode = 'check_violation';
    end if;
    if nullif(btrim(coalesce(v_item ->> 'default', '')), '') is null then
      raise exception 'invalid_filter: % needs a default, so the report opens without being asked', v_key
        using errcode = 'check_violation';
    end if;
    if length(v_item ->> 'default') > 200 then
      raise exception 'invalid_filter: the default of % is too long', v_key using errcode = 'check_violation';
    end if;
    v_clean := jsonb_build_object(
      'key', v_key, 'type', v_type,
      'label', left(coalesce(nullif(btrim(coalesce(v_item ->> 'label', '')), ''), initcap(replace(v_key, '_', ' '))), 60),
      'default', v_item ->> 'default');
    if v_type = 'date' then
      -- Always the company's calendar. Without this a relative default such as
      -- month_start is refused by silo_api_substitute(), its own default included.
      v_clean := v_clean || jsonb_build_object('date_basis', 'company');
    end if;
    if v_type = 'text' and v_item ->> 'options_source' in ('location', 'channel') then
      v_clean := v_clean || jsonb_build_object('options_source', v_item ->> 'options_source');
    end if;
    if v_type = 'enum' then
      if jsonb_typeof(coalesce(v_item -> 'options', 'null'::jsonb)) <> 'array'
         or jsonb_array_length(v_item -> 'options') not between 1 and 2000 then
        raise exception 'invalid_filter: % needs between 1 and 2000 options', v_key using errcode = 'check_violation';
      end if;
      v_clean := v_clean || jsonb_build_object('options',
        (select jsonb_agg(o) from jsonb_array_elements_text(v_item -> 'options') o where o <> ''));
      if not coalesce(v_clean -> 'options' ? (v_item ->> 'default'), false) then
        raise exception 'invalid_filter: the default of % must be one of its options', v_key using errcode = 'check_violation';
      end if;
    end if;
    v_seen := v_seen || v_key;
    v_out  := v_out || jsonb_build_array(v_clean);
  end loop;
  return v_out;
end;
$$;
comment on function public.silo_api_clean_parameters(jsonb) is
  'The filter declarations an AI passed with a query, checked and in the shape silo_chat_saved_reports.parameters uses. Raises on anything it cannot use rather than dropping it. 20261222210000.';
revoke all on function public.silo_api_clean_parameters(jsonb)
  from public, anon, authenticated, silo_integration, silo_revoked;
grant execute on function public.silo_api_clean_parameters(jsonb) to silo_api_exec;

-- The columns a page of rows holds, typed by the same rules the dashboard's own
-- profileColumns() uses (v3/js/chart-adapter.js), so a visual accepted at save
-- is one the page can draw.
create or replace function public.silo_api_profile_rows(p_rows json)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with names as (
    select k, min(o) as o, count(*) > 1 as repeated
      from json_object_keys(p_rows -> 0) with ordinality x(k, o)
     group by k
  ), cells as (
    select e.key as k, json_typeof(e.value) as t, e.value #>> '{}' as s
      from (select value from json_array_elements(p_rows) with ordinality r(value, n) where n <= 200) r,
           json_each(r.value) e
     where json_typeof(e.value) <> 'null' and coalesce(e.value #>> '{}', '') <> ''
  ), typed as (
    select k,
           case when bool_or(t in ('object', 'array')) then 'json'
                when bool_and(t = 'boolean') then 'boolean'
                when bool_and(t = 'string' and s ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ]|$)') then 'date'
                when bool_and(t = 'number' or s ~ '^\s*[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?\s*$') then 'number'
                when bool_and(s ~* '^\s*https?://[^\s<>"'']+\s*$') then
                  case when k ~* '(image|img|thumb|thumbnail|photo|picture|avatar|creative)'
                         or bool_and(s ~* '\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)') then 'image' else 'url' end
                else 'string' end as type
      from cells group by k
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', n.k,
           'type', coalesce(t.type, 'string'),
           'repeated', n.repeated,
           'samples', case when t.type = 'string' then
             (select coalesce(jsonb_agg(v.s), '[]'::jsonb) from (
                select distinct c.s from cells c
                 where c.k = n.k and length(c.s) <= 200 order by c.s limit 12) v)
             else '[]'::jsonb end)
         order by n.o), '[]'::jsonb)
    from names n left join typed t on t.k = n.k
$$;
comment on function public.silo_api_profile_rows(json) is
  'Column names, types and a dozen text values from a page of query rows. Types follow profileColumns() in v3/js/chart-adapter.js. 20261222210000.';
revoke all on function public.silo_api_profile_rows(json)
  from public, anon, authenticated, silo_integration, silo_revoked;

-- ── 5. Keeping a query ───────────────────────────────────────────────────
-- Null when this connection may not save, so nothing is kept for one that only
-- reads. Never the reason a query fails: a problem here is a warning.
create or replace function public.silo_api_keep_query(
  p_sql text, p_parameters jsonb, p_params jsonb, p_rows json, p_count integer, p_ms integer)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_grant   public.silo_api_grants;
  v_id      uuid;
  v_columns jsonb;
  v_run     jsonb;
begin
  if not public.silo_api_is_integration() then return null; end if;
  select * into v_grant from public.silo_api_grant() limit 1;
  if v_grant.id is null or v_grant.writes_paused_at is not null
     or not ('reports:write' = any(v_grant.scopes))
     or length(coalesce(p_sql, '')) not between 1 and 200000 then
    return null;
  end if;

  v_columns := case when coalesce(p_count, 0) > 0 then public.silo_api_profile_rows(p_rows) else '[]'::jsonb end;
  v_run := jsonb_build_object(
    'params', coalesce(p_params, '{}'::jsonb), 'rows_hash', md5(p_rows::text),
    'row_count', p_count, 'has_more', p_count >= 1000, 'ms', p_ms, 'at', now());

  insert into public.silo_api_kept_queries as k
    (company_entity_id, user_id, query_sql, parameters, sql_hash, columns, runs)
  values
    (v_grant.company_entity_id, v_grant.user_id, p_sql, coalesce(p_parameters, '[]'::jsonb),
     md5(p_sql || chr(10) || coalesce(p_parameters, '[]'::jsonb)::text), v_columns, jsonb_build_array(v_run))
  on conflict (company_entity_id, user_id, sql_hash) do update
     set columns = case when excluded.columns = '[]'::jsonb then k.columns else excluded.columns end,
         runs = (select jsonb_agg(r order by n)
                   from (select r, n, row_number() over (order by n desc) as back
                           from jsonb_array_elements(k.runs || excluded.runs) with ordinality x(r, n)
                          where n = jsonb_array_length(k.runs) + 1
                             or r -> 'params' <> v_run -> 'params') kept
                  where back <= 6),
         expires_at = now() + interval '7 days'
  returning k.id into v_id;

  -- Seven days means seven days: whoever keeps a query clears a few old ones.
  delete from public.silo_api_kept_queries
   where ctid in (select x.ctid from public.silo_api_kept_queries x
                   where x.expires_at < now() limit 50);
  return v_id;
exception when others then
  raise warning 'silo_api_keep_query could not keep a query: %', sqlerrm;
  return null;
end;
$$;
comment on function public.silo_api_keep_query(text, jsonb, jsonb, json, integer, integer) is
  'Keeps the SQL a connection just ran, seven days, for the person and company of its grant. Returns the id to save by, or null when the connection has no reports:write or its writes are paused. Called by silo_api_query only. 20261222210000.';
revoke all on function public.silo_api_keep_query(text, jsonb, jsonb, json, integer, integer)
  from public, anon, authenticated, silo_integration, silo_revoked;
grant execute on function public.silo_api_keep_query(text, jsonb, jsonb, json, integer, integer) to silo_api_exec;

-- This person's kept queries in the grant's company, unexpired. The one place
-- that decides whose they are.
create or replace function public.silo_api_my_kept_queries(p_ids uuid[])
returns setof public.silo_api_kept_queries
language sql
stable
security definer
set search_path = ''
as $$
  select k.*
    from public.silo_api_kept_queries k
    join public.silo_api_grant() g on g.company_entity_id = k.company_entity_id and g.user_id = k.user_id
   where k.id = any(p_ids)
     and k.expires_at > now()
     and 'reports:write' = any(g.scopes)
$$;
comment on function public.silo_api_my_kept_queries(uuid[]) is
  'The kept queries with these ids that belong to the person and company of the calling grant. 20261222210000.';
revoke all on function public.silo_api_my_kept_queries(uuid[])
  from public, anon, authenticated, silo_integration, silo_revoked;
grant execute on function public.silo_api_my_kept_queries(uuid[]) to silo_api_exec;

-- What the connector checks a dashboard against before it is saved.
create or replace function public.silo_api_kept_queries(p_ids uuid[])
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.silo_api_require_scope('reports:write');
  if not public.silo_api_is_integration() then
    raise exception 'not_a_connection: this tool is for approved AI connections' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(array_length(p_ids, 1), 0) not between 1 and 40 then
    raise exception 'invalid_ids: name between 1 and 40 queries' using errcode = 'check_violation';
  end if;
  return (select coalesce(json_agg(json_build_object(
                   'id', k.id, 'sql', k.query_sql, 'parameters', k.parameters,
                   'columns', (select jsonb_agg(c - 'samples' order by n)
                                 from jsonb_array_elements(k.columns) with ordinality x(c, n)),
                   'runs', k.runs, 'today', public.silo_business_today())), '[]'::json)
            from public.silo_api_my_kept_queries(p_ids) k);
end;
$$;
comment on function public.silo_api_kept_queries(uuid[]) is
  'MCP server, not a tool of its own: the queries a save names, with their SQL, filters, columns and runs. Requires reports:write; another person''s id is simply absent. 20261222210000.';
revoke all on function public.silo_api_kept_queries(uuid[]) from public, anon, authenticated, silo_revoked;
grant execute on function public.silo_api_kept_queries(uuid[]) to silo_integration;

-- ── 6. The query tool, with filters and an id ────────────────────────────
-- Same checks in the same order as 20261030110000. What is new: p_parameters
-- declares filters, p_params sets them, p_query_id re-runs a kept query, and
-- the answer carries query_id.
--
-- READ ONLY now belongs to the block the query runs in, not to the rest of the
-- transaction. PostgreSQL puts a subtransaction's read-only state back when it
-- ends, and a SELECT cannot end one, so the query is as confined as before and
-- SILO can record what it ran afterwards.
drop function if exists public.silo_api_query(text, integer);

create or replace function public.silo_api_query(
  p_sql        text default null,
  p_offset     integer default 0,
  p_parameters jsonb default null,
  p_params     jsonb default null,
  p_query_id   uuid default null)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_page_size constant integer := 1000;
  v_kept    public.silo_api_kept_queries;
  v_text    text;
  v_decl    jsonb;
  v_given   jsonb := '{}'::jsonb;
  v_set     jsonb := '{}'::jsonb;
  v_sql     text;
  v_refused text;
  v_rows    json;
  v_count   integer;
  v_company uuid;
  v_offset  integer := coalesce(p_offset, 0);
  v_from    timestamptz;
  v_ms      integer;
  v_id      uuid;
begin
  perform public.silo_api_require_scope('data:read');

  -- AFTER the scope check and BEFORE read only.
  perform public.silo_api_touch_grant();

  if v_offset < 0 or v_offset > 1000000 then
    raise exception 'invalid_offset: offset must be between 0 and 1000000'
      using errcode = 'check_violation';
  end if;

  v_company := public.active_company_id();
  if v_company is null then
    raise exception 'no_active_company: this request is not scoped to a company'
      using errcode = 'check_violation';
  end if;

  if p_query_id is not null then
    if p_sql is not null or p_parameters is not null then
      raise exception 'invalid_query: pass sql, or a query_id to run again, not both'
        using errcode = 'check_violation';
    end if;
    select * into v_kept from public.silo_api_my_kept_queries(array[p_query_id]) limit 1;
    if v_kept.id is null then
      raise exception 'unknown_query: SILO has no query with that id for you. Queries are kept 7 days; run it again'
        using errcode = 'check_violation';
    end if;
    v_text := v_kept.query_sql;
    v_decl := v_kept.parameters;
  else
    v_text := coalesce(p_sql, '');
    v_decl := public.silo_api_clean_parameters(p_parameters);
  end if;

  if p_params is not null and jsonb_typeof(p_params) <> 'null' then
    if jsonb_typeof(p_params) <> 'object' then
      raise exception 'invalid_filter: filter values must be an object' using errcode = 'check_violation';
    end if;
    select k into v_refused from jsonb_object_keys(p_params) k
     where not exists (select 1 from jsonb_array_elements(v_decl) d where d ->> 'key' = lower(k)) limit 1;
    if v_refused is not null then
      raise exception 'invalid_filter: % is not a filter of this query', left(v_refused, 60) using errcode = 'check_violation';
    end if;
    select coalesce(jsonb_object_agg(lower(e.key), e.value), '{}'::jsonb) into v_given from jsonb_each_text(p_params) e;
  end if;

  if v_text ~ '\{\{' then
    -- The token becomes a whole literal, quotes included.
    if v_text ~ '''\s*\{\{\s*[a-zA-Z][a-zA-Z0-9_]*\s*\}\}\s*''' then
      raise exception 'invalid_filter: write {{filter}} without quotes around it; SILO adds them'
        using errcode = 'check_violation';
    end if;
    v_sql := public.silo_api_substitute(v_text, v_decl, v_given);
    select coalesce(jsonb_object_agg(d ->> 'key', coalesce(nullif(v_given ->> (d ->> 'key'), ''), d ->> 'default')), '{}'::jsonb)
      into v_set
      from jsonb_array_elements(v_decl) d
     where lower(v_text) ~ ('\{\{\s*' || (d ->> 'key') || '\s*\}\}');
  else
    v_sql := v_text;
  end if;

  -- Shape, as chat_run_readonly_query.
  v_sql := btrim(regexp_replace(coalesce(v_sql, ''), '^(\s+|--[^\n]*(\n|$)|/\*.*?\*/)+', ''), E' \t\r\n');
  if right(v_sql, 1) = ';' then
    v_sql := btrim(left(v_sql, length(v_sql) - 1), E' \t\r\n');
  end if;
  if v_sql !~* '^(select|with)\s' then
    raise exception 'query_not_allowed: only a single SELECT or WITH statement can run'
      using errcode = 'check_violation';
  end if;
  if strpos(v_sql, ';') > 0 then
    raise exception 'query_not_allowed: one statement only, with no semicolon'
      using errcode = 'check_violation';
  end if;

  v_refused := public.silo_sql_refused_function(v_sql);
  if v_refused is not null then
    raise exception 'query_not_allowed: the query calls %, which a read-only query may not use', v_refused
      using errcode = 'check_violation';
  end if;
  v_refused := public.silo_api_refused_name(v_sql);
  if v_refused is not null then
    raise exception 'query_not_allowed: % is not available to connections; describe_tables lists what is', v_refused
      using errcode = 'check_violation';
  end if;

  set local statement_timeout = '30s';
  v_from := clock_timestamp();
  begin
    -- Last thing set, as in chat_run_readonly_query. EXECUTE, not a bare SET.
    execute 'set transaction read only';

    -- json_agg, not jsonb_agg: keeps the select-list column order.
    execute format(
      'select coalesce(json_agg(t), ''[]''::json), count(*)::integer
         from (select * from (%s) q limit %s offset %s) t',
      v_sql, c_page_size, v_offset)
      into v_rows, v_count;
  exception when others then
    -- The handler is what makes this block a subtransaction.
    raise;
  end;
  v_ms := (extract(epoch from clock_timestamp() - v_from) * 1000)::integer;

  if v_offset = 0 then
    v_id := public.silo_api_keep_query(v_text, v_decl, v_set, v_rows, v_count, v_ms);
  else
    v_id := p_query_id;
  end if;

  return json_build_object(
    'company_entity_id', v_company,
    'timezone', public.silo_company_timezone(v_company),
    'generated_at', now(),
    'query_id', v_id,
    'offset', v_offset,
    'page_size', c_page_size,
    'row_count', v_count,
    'has_more', v_count = c_page_size,
    'rows', v_rows);
end;
$$;

comment on function public.silo_api_query(text, integer, jsonb, jsonb, uuid) is
  'MCP / developer API query tool: one SELECT/WITH (no semicolon; no set_config or SQL-text functions; only relations Ask SILO''s catalog shows), run as the person under RLS for the grant''s company, READ ONLY, 30s, 1000 rows a page from p_offset. {{filter}} tokens are declared in p_parameters and set in p_params; p_query_id runs a kept query again. Requires data:read; a connection that also has reports:write gets a query_id to save by. SECURITY DEFINER owned by silo_api_exec, which owns no relations -- RLS decides the rows. 20261222210000.';

grant create on schema public to silo_api_exec;
alter function public.silo_api_query(text, integer, jsonb, jsonb, uuid) owner to silo_api_exec;
revoke create on schema public from silo_api_exec;
revoke all on function public.silo_api_query(text, integer, jsonb, jsonb, uuid) from public, anon, silo_revoked;
grant execute on function public.silo_api_query(text, integer, jsonb, jsonb, uuid) to silo_integration, authenticated;

-- ── 7. Which columns are records ─────────────────────────────────────────
-- A column of PO names, products, vendors, launches or bills is labelled so a
-- row can be opened and worked on, and only when its values really are this
-- company's records. The kinds are silo_record_types'.
create or replace function public.silo_api_record_columns(p_company uuid, p_columns jsonb, p_claimed jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_out    jsonb := '{}'::jsonb;
  v_col    jsonb;
  v_name   text;
  v_kind   text;
  v_vals   text[];
  v_found  integer;
begin
  for v_col in select value from jsonb_array_elements(coalesce(p_columns, '[]'::jsonb)) loop
    v_name := v_col ->> 'name';
    v_kind := coalesce(nullif(p_claimed ->> v_name, ''),
      case lower(replace(v_name, ' ', '_'))
        when 'po_name' then 'po' when 'po' then 'po' when 'po_number' then 'po'
        when 'product_title' then 'product' when 'product' then 'product' when 'product_name' then 'product'
        when 'vendor_name' then 'vendor' when 'vendor' then 'vendor'
        when 'launch' then 'launch' when 'launch_title' then 'launch' when 'launch_name' then 'launch'
        when 'payment_request_id' then 'bill' when 'bill_id' then 'bill'
      end);
    if v_kind is null then continue; end if;
    select array_agg(s) into v_vals from jsonb_array_elements_text(v_col -> 'samples') s;
    if v_vals is null then continue; end if;
    if not exists (select 1 from public.silo_record_types t
                    where t.record_type = v_kind and t.active
                      and (t.company_entity_id is null or t.company_entity_id = p_company)) then
      continue;
    end if;
    select count(*) into v_found from unnest(v_vals) s
     where case v_kind
       when 'po' then exists (select 1 from public.po_headers h where h.company_entity_id = p_company and h.po_name = s)
       when 'product' then exists (select 1 from public.products_master m where m.company_entity_id = p_company and m.product_title = s)
       when 'vendor' then exists (select 1 from public.payment_requests r where r.company_entity_id = p_company and r.vendor_name = s)
       when 'launch' then exists (select 1 from public.launch_calendar l where l.company_entity_id = p_company and l.title = s)
       when 'bill' then exists (select 1 from public.payment_requests r where r.company_entity_id = p_company and r.id::text = s)
       else false end;
    -- Two thirds, so a "Total" row does not take the label off the rest.
    if v_found * 3 >= array_length(v_vals, 1) * 2 then
      v_out := v_out || jsonb_build_object(v_name, v_kind);
    end if;
  end loop;
  return v_out;
end;
$$;
comment on function public.silo_api_record_columns(uuid, jsonb, jsonb) is
  'Which of a query''s columns hold this company''s POs, products, vendors, launches or bills, checked against its real records. {column: record_type}. 20261222210000.';
revoke all on function public.silo_api_record_columns(uuid, jsonb, jsonb)
  from public, anon, authenticated, silo_integration, silo_revoked;

-- ── 8. The save ──────────────────────────────────────────────────────────
-- p_dashboard:
--   { name, description, filter_state: {filter key: opening value},
--     reports: [{ query_id, title, description, columns, records } | { title, answer }],
--     tiles:   [{ report: <index into reports, null for a section>, title,
--                 visual_type, visual_config, layout: {x, y, w, h} }] }
-- The MCP server builds this from what the AI sent and says what is wrong with
-- it tile by tile. This function holds what must be true whoever calls it.
create or replace function public.silo_api_save_dashboard(
  p_dashboard       jsonb,
  p_idempotency_key text default null,
  p_dashboard_id    uuid default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_visuals constant text[] := array['table', 'kpi', 'bar', 'line', 'donut', 'matrix', 'section', 'answer',
    'combo', 'heatmap', 'waterfall', 'bubble', 'treemap', 'range'];
  v_grant   public.silo_api_grants;
  v_company uuid;
  v_user    uuid;
  v_app     text;
  v_key     text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_write   uuid;
  v_old     public.dashboards;
  v_saved   timestamptz;
  v_why     text;
  v_id      uuid;
  v_name    text;
  v_reports jsonb;
  v_tiles   jsonb;
  v_state   jsonb;
  v_ids     uuid[] := '{}';
  v_item    jsonb;
  v_kept    public.silo_api_kept_queries;
  v_columns jsonb;
  v_records jsonb;
  v_n       integer := 0;
  v_at      integer;
  v_type    text;
  v_report  uuid;
  v_labels  jsonb := '{}'::jsonb;
begin
  perform public.silo_api_require_scope('reports:write');
  if not public.silo_api_is_integration() then
    raise exception 'not_a_connection: this tool is for approved AI connections; use SILO itself to make a dashboard'
      using errcode = 'insufficient_privilege';
  end if;
  select * into v_grant from public.silo_api_grant() limit 1;
  if v_grant.id is null or v_grant.company_entity_id is null or v_grant.user_id is null then
    raise exception 'integration_revoked: this connection is no longer approved'
      using errcode = 'insufficient_privilege';
  end if;
  if v_grant.writes_paused_at is not null then
    raise exception 'writes_paused: writing is switched off for this connection in Connected apps'
      using errcode = 'insufficient_privilege';
  end if;

  -- The company and the person are the GRANT's, never the session's.
  v_company := v_grant.company_entity_id;
  v_user    := v_grant.user_id;
  if not exists (select 1 from public.entity_memberships em
                  where em.user_id = v_user and em.entity_id = v_company) then
    raise exception 'not_a_member: the person who approved this connection is no longer in that company'
      using errcode = 'insufficient_privilege';
  end if;

  if jsonb_typeof(coalesce(p_dashboard, 'null'::jsonb)) <> 'object' then
    raise exception 'invalid_dashboard: a dashboard is an object with name, reports and tiles' using errcode = 'check_violation';
  end if;
  v_name := btrim(coalesce(p_dashboard ->> 'name', ''));
  if length(v_name) not between 1 and 120 then
    raise exception 'invalid_dashboard: the name must be 1 to 120 characters' using errcode = 'check_violation';
  end if;
  if length(coalesce(p_dashboard ->> 'description', '')) > 1000 then
    raise exception 'invalid_dashboard: the description must be under 1000 characters' using errcode = 'check_violation';
  end if;
  v_reports := coalesce(p_dashboard -> 'reports', '[]'::jsonb);
  v_tiles   := coalesce(p_dashboard -> 'tiles', '[]'::jsonb);
  if jsonb_typeof(v_reports) <> 'array' or jsonb_array_length(v_reports) not between 1 and 40 then
    raise exception 'invalid_dashboard: between 1 and 40 queries and snapshots' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(v_tiles) <> 'array' or jsonb_array_length(v_tiles) not between 1 and 60
     or (select count(*) from jsonb_array_elements(v_tiles) t where t ->> 'visual_type' is distinct from 'section') not between 1 and 40 then
    raise exception 'invalid_dashboard: between 1 and 40 tiles, sections aside' using errcode = 'check_violation';
  end if;

  v_state := coalesce(p_dashboard -> 'filter_state', '{}'::jsonb);
  if jsonb_typeof(v_state) <> 'object' or length(v_state::text) > 10000
     or exists (select 1 from jsonb_each(v_state) e where jsonb_typeof(e.value) <> 'string') then
    raise exception 'invalid_dashboard: the filters it opens on must be an object of text values' using errcode = 'check_violation';
  end if;

  -- Claim the key first, so two retries cannot both save. The ledger's own
  -- triggers hold the daily cap and the workspace's switches.
  insert into public.silo_api_writes (company_entity_id, grant_id, user_id, via, kind, idempotency_key)
  values (v_company, v_grant.id, v_user, 'app', 'dashboard', v_key)
  on conflict (grant_id, kind, idempotency_key) where idempotency_key is not null and grant_id is not null
    do nothing
  returning id into v_write;
  if v_write is null then
    select w.target_id into v_id from public.silo_api_writes w
     where w.grant_id = v_grant.id and w.kind = 'dashboard' and w.idempotency_key = v_key;
    return json_build_object('saved', true, 'replayed', true, 'dashboard_id', v_id,
      'url', 'https://get-silo.com/v3/dashboard.html?id=' || v_id::text);
  end if;

  select nullif(btrim(c.client_name), '') into v_app
    from auth.oauth_clients c where c.id::text = v_grant.client_id and c.deleted_at is null;
  v_app := left(coalesce(v_app, nullif(split_part(coalesce(v_grant.app_key, ''), '|', 1), ''), 'an app'), 80);

  -- Its own dashboard, updated in place only while it is still exactly what was
  -- saved from here. Anything a person has touched or shared is theirs, so the
  -- new version is saved beside it.
  if p_dashboard_id is not null then
    select * into v_old from public.dashboards d
     where d.id = p_dashboard_id and d.company_entity_id = v_company and d.created_by = v_user and d.source = 'user'
       for update;
    if v_old.id is null then
      raise exception 'unknown_dashboard: that is not one of your dashboards in this company' using errcode = 'check_violation';
    end if;
    v_saved := (v_old.made_in ->> 'saved_at')::timestamptz;
    v_why := case
      when v_saved is null then 'it was made in SILO'
      when v_old.visibility <> 'private' then 'it is shared'
      when v_old.updated_at <> v_saved
        or (select count(*) from public.dashboard_widgets w where w.dashboard_id = v_old.id)
             <> (v_old.made_in ->> 'tiles')::integer
        or exists (select 1 from public.dashboard_widgets w where w.dashboard_id = v_old.id and w.updated_at <> v_saved)
        or exists (select 1 from public.silo_chat_saved_reports r
                    where v_old.made_in -> 'report_ids' ? r.id::text and r.updated_at <> v_saved)
        then 'someone edited it in SILO'
    end;
  end if;

  if v_old.id is not null and v_why is null then
    v_id := v_old.id;
    delete from public.dashboard_widgets w where w.dashboard_id = v_id;
    -- The reports only this dashboard used go with the tiles they fed.
    delete from public.silo_chat_saved_reports r
     where v_old.made_in -> 'report_ids' ? r.id::text
       and r.company_entity_id = v_company and r.created_by = v_user and r.visibility = 'private'
       and not exists (select 1 from public.dashboard_widgets w
                        where w.report_id = r.id
                           or (w.company_entity_id = v_company and strpos(w.visual_config::text, r.id::text) > 0))
       and not exists (select 1 from public.report_email_schedules s where s.report_id = r.id)
       and not exists (select 1 from public.silo_today_kept k where k.report_id = r.id);
  else
    insert into public.dashboards (company_entity_id, created_by, name, description, visibility, source)
    values (v_company, v_user, v_name, nullif(btrim(coalesce(p_dashboard ->> 'description', '')), ''), 'private', 'user')
    returning id into v_id;
  end if;

  -- ── The reports ──
  for v_item in select value from jsonb_array_elements(v_reports) loop
    v_n := v_n + 1;
    if length(btrim(coalesce(v_item ->> 'title', ''))) not between 1 and 200 then
      raise exception 'invalid_report: query % needs a title under 200 characters', v_n using errcode = 'check_violation';
    end if;
    if length(coalesce(v_item ->> 'description', '')) > 2000 then
      raise exception 'invalid_report: the description of "%" is too long', v_item ->> 'title' using errcode = 'check_violation';
    end if;

    if v_item ? 'answer' then
      if length(btrim(coalesce(v_item ->> 'answer', ''))) not between 1 and 20000 then
        raise exception 'invalid_report: the text of "%" must be 1 to 20000 characters', v_item ->> 'title' using errcode = 'check_violation';
      end if;
      insert into public.silo_chat_saved_reports
        (company_entity_id, created_by, title, answer, description, visibility, source)
      values (v_company, v_user, btrim(v_item ->> 'title'), v_item ->> 'answer',
              nullif(btrim(coalesce(v_item ->> 'description', '')), ''), 'private', 'manual')
      returning id into v_report;
    else
      if coalesce(v_item ->> 'query_id', '') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
        raise exception 'unknown_query: "%" names no query SILO ran', v_item ->> 'title' using errcode = 'check_violation';
      end if;
      select * into v_kept from public.silo_api_my_kept_queries(array[(v_item ->> 'query_id')::uuid]) limit 1;
      if v_kept.id is null then
        raise exception 'unknown_query: SILO has no query % for you. Queries are kept 7 days; run it again', v_item ->> 'query_id'
          using errcode = 'check_violation';
      end if;
      if v_kept.columns = '[]'::jsonb then
        raise exception 'empty_query: "%" has not returned any rows yet, so SILO cannot tell what it holds', v_item ->> 'title'
          using errcode = 'check_violation';
      end if;
      if exists (select 1 from jsonb_array_elements(v_kept.columns) c where (c ->> 'repeated')::boolean) then
        raise exception 'repeated_column: "%" returns two columns with the same name', v_item ->> 'title'
          using errcode = 'check_violation';
      end if;
      v_columns := coalesce(v_item -> 'columns', '{}'::jsonb);
      if jsonb_typeof(v_columns) <> 'object' or length(v_columns::text) > 100000 then
        raise exception 'invalid_report: the columns of "%" must be an object', v_item ->> 'title' using errcode = 'check_violation';
      end if;
      v_records := public.silo_api_record_columns(v_company, v_kept.columns,
        case when jsonb_typeof(v_item -> 'records') = 'object' then v_item -> 'records' else '{}'::jsonb end);
      select v_columns || coalesce(jsonb_object_agg(e.key,
               case when jsonb_typeof(v_columns -> e.key) = 'object' then v_columns -> e.key else '{}'::jsonb end
               || jsonb_build_object('record', e.value)), '{}'::jsonb)
        into v_columns from jsonb_each_text(v_records) e;
      v_labels := v_labels || v_records;

      insert into public.silo_chat_saved_reports
        (company_entity_id, created_by, title, description, queries_run, columns_metadata, parameters, visibility, source)
      values (v_company, v_user, btrim(v_item ->> 'title'),
              nullif(btrim(coalesce(v_item ->> 'description', '')), ''), array[v_kept.query_sql],
              nullif(v_columns, '{}'::jsonb), v_kept.parameters, 'private', 'manual')
      returning id into v_report;
      -- In use, so it stays for another save.
      update public.silo_api_kept_queries set expires_at = now() + interval '7 days' where id = v_kept.id;
    end if;
    v_ids := v_ids || v_report;
  end loop;

  -- ── The tiles ──
  v_n := 0;
  for v_item in select value from jsonb_array_elements(v_tiles) loop
    v_n := v_n + 1;
    v_type := v_item ->> 'visual_type';
    if v_type is null or v_type <> all(c_visuals) then
      raise exception 'invalid_tile: tile % has no visual SILO draws', v_n using errcode = 'check_violation';
    end if;
    if length(btrim(coalesce(v_item ->> 'title', ''))) not between 1 and 200 then
      raise exception 'invalid_tile: tile % needs a title under 200 characters', v_n using errcode = 'check_violation';
    end if;
    if jsonb_typeof(coalesce(v_item -> 'visual_config', '{}'::jsonb)) <> 'object'
       or length(coalesce(v_item -> 'visual_config', '{}'::jsonb)::text) > 20000 then
      raise exception 'invalid_tile: the settings of tile % must be an object under 20000 characters', v_n using errcode = 'check_violation';
    end if;
    v_report := null;
    if v_type <> 'section' then
      v_at := case when jsonb_typeof(v_item -> 'report') = 'number' then (v_item ->> 'report')::numeric::integer end;
      if v_at is null or v_at < 0 or v_at >= jsonb_array_length(v_reports) then
        raise exception 'invalid_tile: tile % names no query', v_n using errcode = 'check_violation';
      end if;
      if (v_type = 'answer') <> (v_reports -> v_at ? 'answer') then
        raise exception 'invalid_tile: tile % is a snapshot over a query, or a chart over a snapshot', v_n using errcode = 'check_violation';
      end if;
      v_report := v_ids[v_at + 1];
      -- A chart draws one page. Past that it would quietly leave rows out.
      if v_type not in ('table', 'answer') and exists (
           select 1 from public.silo_api_kept_queries k, jsonb_array_elements(k.runs) r
            where k.id = (v_reports -> v_at ->> 'query_id')::uuid and (r ->> 'has_more')::boolean) then
        raise exception 'too_many_rows: "%" returns 1000 rows or more, which only a table can page through. Total it in the query',
          v_item ->> 'title' using errcode = 'check_violation';
      end if;
    end if;
    insert into public.dashboard_widgets
      (dashboard_id, company_entity_id, created_by, report_id, query_index, title, visual_type, visual_config, layout, sort_order)
    values (v_id, v_company, v_user, v_report, 0, btrim(v_item ->> 'title'), v_type,
      coalesce(v_item -> 'visual_config', '{}'::jsonb),
      jsonb_build_object(
        'x', least(greatest(coalesce(case when jsonb_typeof(v_item #> '{layout,x}') = 'number' then (v_item #>> '{layout,x}')::numeric::integer end, 0), 0), 11),
        'y', least(greatest(coalesce(case when jsonb_typeof(v_item #> '{layout,y}') = 'number' then (v_item #>> '{layout,y}')::numeric::integer end, 0), 0), 1000),
        'w', least(greatest(coalesce(case when jsonb_typeof(v_item #> '{layout,w}') = 'number' then (v_item #>> '{layout,w}')::numeric::integer end, 6), 1), 12),
        'h', least(greatest(coalesce(case when jsonb_typeof(v_item #> '{layout,h}') = 'number' then (v_item #>> '{layout,h}')::numeric::integer end, 4), 1), 20)),
      v_n - 1);
  end loop;

  update public.dashboards d
     set name = v_name,
         description = nullif(btrim(coalesce(p_dashboard ->> 'description', '')), ''),
         filter_state = v_state,
         updated_at = now(),
         made_in = jsonb_build_object('app', v_app, 'saved_at', now(), 'tiles', v_n, 'report_ids', to_jsonb(v_ids))
   where d.id = v_id;
  update public.silo_api_writes set target_id = v_id where id = v_write;

  return json_build_object(
    'saved', true, 'replayed', false, 'dashboard_id', v_id,
    'url', 'https://get-silo.com/v3/dashboard.html?id=' || v_id::text,
    'name', v_name, 'made_in', v_app,
    'updated', v_old.id is not null and v_why is null,
    'saved_beside', case when v_why is not null then v_why end,
    'tiles', v_n, 'record_columns', v_labels);
end;
$$;
comment on function public.silo_api_save_dashboard(jsonb, text, uuid) is
  'MCP / developer API tool (reports:write): saves a dashboard a person made in their own AI as a PRIVATE dashboard of theirs with its saved reports, all or nothing, from queries silo_api_query kept. Company and person come from the grant. It updates its own dashboard only while that is private and untouched in SILO, and saves beside it otherwise. Never shares. 20261222210000.';
revoke all on function public.silo_api_save_dashboard(jsonb, text, uuid)
  from public, anon, authenticated, silo_revoked;
grant execute on function public.silo_api_save_dashboard(jsonb, text, uuid) to silo_integration;

-- ── 9. Housekeeping ──────────────────────────────────────────────────────
select public.attach_stamp_company_entity_id_triggers();

-- Never advertised to Ask SILO or the connector: it is other people's SQL.
do $$
begin
  if to_regprocedure('public.refresh_chat_schema_catalog()') is not null then
    perform public.refresh_chat_schema_catalog();
  end if;
  if to_regclass('public.silo_chat_schema_catalog') is not null then
    update public.silo_chat_schema_catalog set is_hidden = true where relname = 'silo_api_kept_queries';
  end if;
end $$;

notify pgrst, 'reload schema';
