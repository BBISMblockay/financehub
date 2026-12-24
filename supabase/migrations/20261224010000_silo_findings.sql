-- 20261224010000_silo_findings.sql
--
-- SILO's findings: the checks Today already declares, run on the background
-- clock Today already has, kept as ONE item per issue until it is over.
--
-- NOTHING HERE IS A SECOND ENGINE. A check is still a silo_today_checks row
-- (one declared SELECT). It runs under the same consent (silo_delegate_grants),
-- as the same person, through the same chat_run_readonly_query. What was
-- missing is the memory between two reads, and that is what this file adds.
--
-- WHO SEES WHAT. A finding belongs to one person in one company, because a
-- read is only ever what that person may see. It is shown while their grant is
-- live AND their access is what it was when it was read: a changed role hides
-- it at once, and it is never reported as "done" for having gone out of sight.
--
-- WHERE IT IS ON. entities.meta.silo_findings: 'on', or a list of profile ids.
-- Unset is off. A grant given before this file does not cover it either: the
-- person turns background work on again, and that grant names 'today_checks'.
--
-- WHO DECIDES. The database decides what is new, worse, over or the same
-- issue. The model only words it and orders the options the check and the
-- record types declared.

-- ── 1. A check may run in the background ────────────────────────────────
-- background: the clock runs it. active keeps its meaning (an open Today runs
-- it), so a row can be background only and no browser is changed by it.
-- keep_rule: { every_minutes, wakes: [table], covers: [check_key], up_pct, up_usd,
--         refresh: 'watch' | 'material', topic }
-- A background check answers one or more ISSUES (column `issue`, default its
-- own key). Besides Today's header it may return why, facts, picture, steps,
-- level and done_headline.
alter table public.silo_today_checks add column if not exists background boolean not null default false;
alter table public.silo_today_checks add column if not exists keep_rule jsonb not null default '{}'::jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'silo_today_checks_keep_rule_object') then
    alter table public.silo_today_checks add constraint silo_today_checks_keep_rule_object check (jsonb_typeof(keep_rule) = 'object');
  end if;
end $$;

-- ── 2. Where it is on, and what access a read was made with ─────────────
create or replace function public.silo_findings_on(p_company uuid, p_user uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select case jsonb_typeof(e.meta -> 'silo_findings')
             when 'string' then lower(btrim(e.meta ->> 'silo_findings')) = 'on'
             when 'array' then (e.meta -> 'silo_findings') ? p_user::text
             else false end
      from public.entities e where e.id = p_company), false)
$$;
revoke all on function public.silo_findings_on(uuid, uuid) from public, anon, authenticated;
grant execute on function public.silo_findings_on(uuid, uuid) to service_role;

create or replace function public.silo_access_mark(p_company uuid, p_user uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select left(md5(concat_ws('|', m.role::text, p.role::text, p.department, p.is_active::text)), 16)
    from public.profiles p
    join public.entity_memberships m on m.user_id = p.id and m.entity_id = p_company
   where p.id = p_user
   limit 1
$$;
revoke all on function public.silo_access_mark(uuid, uuid) from public, anon, authenticated;
grant execute on function public.silo_access_mark(uuid, uuid) to service_role;

-- The person's live grant that covers the checks, if they have one.
create or replace function public.silo_findings_grant(p_company uuid, p_user uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select g.id from public.silo_delegate_grants g
   where g.company_entity_id = p_company and g.user_id = p_user and 'today_checks' = any (g.tools)
     and public.silo_delegate_grant_live(g.id) and public.silo_findings_on(p_company, p_user)
   order by g.created_at desc limit 1
$$;
revoke all on function public.silo_findings_grant(uuid, uuid) from public, anon, authenticated;
grant execute on function public.silo_findings_grant(uuid, uuid) to service_role;

-- What a signed-in person's own policy asks: may I see a row read with this mark?
create or replace function public.silo_findings_shown(p_mark text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.silo_findings_grant(public.active_company_id(), auth.uid()) is not null
     and p_mark is not distinct from public.silo_access_mark(public.active_company_id(), auth.uid())
$$;
revoke all on function public.silo_findings_shown(text) from public, anon;
grant execute on function public.silo_findings_shown(text) to authenticated, service_role;

-- ── 3. The items, and one run record per check and person ───────────────
create table if not exists public.silo_findings (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  user_id           uuid not null,
  issue_key         text not null check (length(issue_key) between 2 and 200),
  area_key          text,
  status            text not null default 'open' check (status in ('open', 'snoozed', 'waiting', 'resolved', 'withdrawn')),
  -- Every check that currently says so: { check_key: what it returned }.
  sources           jsonb not null default '{}'::jsonb check (jsonb_typeof(sources) = 'object'),
  lead_check        text not null,
  headline          text not null check (length(headline) between 1 and 300),
  why               text check (length(why) <= 400),
  stake_usd         numeric,
  level             integer,
  watch             text,
  records           jsonb not null default '[]'::jsonb,
  -- version moves when the facts a draft was made from moved.
  version           integer not null default 1,
  base_stake        numeric,
  base_level        integer,
  moved             text not null default 'new' check (moved in ('new', 'worse', 'changed', 'back', 'due', 'no_answer')),
  moved_from        timestamptz,
  moved_at          timestamptz not null default now(),
  allowed           text[] not null default '{}',
  steps             jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array'),
  evidence          jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  looked_version    integer not null default 0,
  look_token        uuid,
  look_at           timestamptz,
  look_tries        integer not null default 0,
  looks_today       integer not null default 0,
  snooze_until      timestamptz,
  acted_at          timestamptz,
  acted             jsonb,
  waiting_on        text,
  check_at          timestamptz,
  rebase            boolean not null default false,
  read_back         jsonb,
  resolved_at       timestamptz,
  resolved_how      text check (resolved_how in ('acted', 'itself')),
  done_headline     text,
  reopened          integer not null default 0,
  access_mark       text not null,
  found_at          timestamptz not null default now(),
  first_opened_at   timestamptz,
  opened_version    integer not null default 0,
  read_at           timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  unique (company_entity_id, user_id, issue_key)
);
create index if not exists silo_findings_reader on public.silo_findings (user_id, company_entity_id, status);
alter table public.silo_findings enable row level security;
drop policy if exists silo_findings_own on public.silo_findings;
create policy silo_findings_own on public.silo_findings
  for select to authenticated
  using (user_id = (select auth.uid())
         and company_entity_id = (select public.active_company_id())
         and status <> 'withdrawn'
         and public.silo_findings_shown(access_mark));
revoke all on public.silo_findings from anon, authenticated;
grant select on public.silo_findings to authenticated;
grant select, insert, update, delete on public.silo_findings to service_role;
comment on table public.silo_findings is
  'One row per issue SILO is holding for one person in one company, from the declared checks run as them: open, snoozed (set aside), waiting (acted on, being watched), resolved, withdrawn (their access changed). Written only by the background runner and silo_finding_* functions. 20261224010000.';

create table if not exists public.silo_check_runs (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  user_id           uuid not null,
  check_key         text not null references public.silo_today_checks(check_key) on delete cascade,
  next_at           timestamptz not null default now(),
  started_at        timestamptz,
  token             uuid,
  access_mark       text,
  outcome           text check (outcome in ('ok', 'error', 'stopped')),
  error             text,
  ok_at             timestamptz,
  unique (company_entity_id, user_id, check_key)
);
create index if not exists silo_check_runs_due on public.silo_check_runs (next_at);
alter table public.silo_check_runs enable row level security;
revoke all on public.silo_check_runs from anon, authenticated;
grant select, insert, update, delete on public.silo_check_runs to service_role;
comment on table public.silo_check_runs is
  'When each background check last ran for each person and how it ended (ok, error, stopped). An error changes no finding. Runner-only. 20261224010000.';

-- ── 4. The grant names the checks, where they are on ────────────────────
create or replace function public.silo_delegate_grant_start(p_days integer default 14)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me uuid := auth.uid();
  v_co uuid := public.active_company_id();
  v_tools text[];
  v_row public.silo_delegate_grants;
begin
  if v_me is null or v_co is null
     or not exists (select 1 from public.entity_memberships m where m.entity_id = v_co and m.user_id = v_me) then
    raise exception 'No active workspace' using errcode = '42501';
  end if;
  select array_agg(t.tool_key order by t.tool_key) into v_tools from public.silo_delegate_tools_for(v_co) t;
  if v_tools is null then raise exception 'Nothing to read' using errcode = '22023'; end if;
  if public.silo_findings_on(v_co, v_me) then v_tools := v_tools || 'today_checks'::text; end if;
  update public.silo_delegate_grants set revoked_at = now()
   where company_entity_id = v_co and user_id = v_me and purpose = 'today_background' and revoked_at is null;
  insert into public.silo_delegate_grants (company_entity_id, user_id, tools, expires_at)
  values (v_co, v_me, v_tools, now() + make_interval(days => greatest(1, least(coalesce(p_days, 14), 30))))
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'expires_at', v_row.expires_at, 'tools', to_jsonb(v_row.tools));
end $$;
revoke all on function public.silo_delegate_grant_start(integer) from public, anon;
grant execute on function public.silo_delegate_grant_start(integer) to authenticated;

-- ── 5. The runner: claim, read as the person, keep ──────────────────────
-- Which background checks a company has: shipped ones and its own.
create or replace function public.silo_background_checks(p_company uuid)
returns setof public.silo_today_checks
language sql stable security definer set search_path = ''
as $$
  select c.* from public.silo_today_checks c
   where c.background and (c.company_entity_id is null or c.company_entity_id = p_company)
$$;
revoke all on function public.silo_background_checks(uuid) from public, anon, authenticated;
grant execute on function public.silo_background_checks(uuid) to service_role;

create or replace function public.silo_check_claim(p_limit integer default 4)
returns table (run_id uuid, token uuid, check_key text, company_entity_id uuid, user_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  r record;
  v_token uuid;
begin
  -- Set aside until a day that has come, or waiting on an answer that has not.
  update public.silo_findings f
     set status = 'open', moved = case when f.status = 'snoozed' then 'due' else 'no_answer' end,
         moved_from = case when f.status = 'snoozed' then f.moved_at else f.acted_at end,
         moved_at = now(), snooze_until = null, check_at = null
   where ((f.status = 'snoozed' and f.snooze_until <= now()) or (f.status = 'waiting' and f.check_at <= now()))
     and public.silo_findings_grant(f.company_entity_id, f.user_id) is not null;
  -- A check nobody runs any more cannot say its issue is over.
  update public.silo_findings f set status = 'withdrawn'
   where f.status in ('open', 'snoozed', 'waiting')
     and not exists (select 1 from public.silo_background_checks(f.company_entity_id) c where f.sources ? c.check_key);

  insert into public.silo_check_runs (company_entity_id, user_id, check_key)
  select g.company_entity_id, g.user_id, c.check_key
    from (select distinct company_entity_id, user_id from public.silo_delegate_grants
           where revoked_at is null and expires_at > now() and 'today_checks' = any (tools)) g
    cross join lateral public.silo_background_checks(g.company_entity_id) c
   where public.silo_findings_grant(g.company_entity_id, g.user_id) is not null
  on conflict do nothing;

  for r in
    select x.id, x.company_entity_id, x.user_id, x.check_key
      from public.silo_check_runs x
      join public.silo_today_checks c on c.check_key = x.check_key and c.background
     where (x.token is null or x.started_at < now() - interval '5 minutes')
       and (x.next_at <= now()
            or (x.access_mark is not null and x.access_mark is distinct from public.silo_access_mark(x.company_entity_id, x.user_id))
            -- A record this check reads was written since it last looked, no
            -- more often than every five minutes whatever a sync does.
            or (x.started_at < now() - interval '5 minutes'
                and jsonb_typeof(c.keep_rule -> 'wakes') = 'array'
                and exists (select 1 from public.silo_today_events e
                             where e.company_entity_id = x.company_entity_id and e.created_at > x.started_at
                               and (c.keep_rule -> 'wakes') ? e.table_name)))
       and public.silo_findings_grant(x.company_entity_id, x.user_id) is not null
     order by x.next_at
     limit greatest(1, least(coalesce(p_limit, 4), 20))
     for update of x skip locked
  loop
    v_token := gen_random_uuid();
    update public.silo_check_runs x
       set token = v_token, started_at = clock_timestamp(), next_at = clock_timestamp() + interval '30 minutes', access_mark = public.silo_access_mark(r.company_entity_id, r.user_id)
     where x.id = r.id;
    run_id := r.id; token := v_token; check_key := r.check_key; company_entity_id := r.company_entity_id; user_id := r.user_id;
    return next;
  end loop;
end $$;
revoke all on function public.silo_check_claim(integer) from public, anon, authenticated;
grant execute on function public.silo_check_claim(integer) to service_role;

-- The read is the PERSON's: this function is SECURITY INVOKER and drops to
-- `authenticated` with their claims before the declared SELECT, exactly as
-- silo_delegate_read does. It answers the rows and which of SILO's actions
-- that person may run today, judged by the same catalog the canvas asks.
create or replace function public.silo_check_read(p_run uuid, p_token uuid)
returns json
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_run public.silo_check_runs;
  v_grant uuid;
  v_sql text;
  v_rows json;
  v_ok json;
begin
  if current_user <> 'service_role' and not (select rolsuper from pg_roles where rolname = current_user) then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  select * into v_run from public.silo_check_runs where id = p_run and token = p_token;
  if not found then raise exception 'Not a claimed check' using errcode = '42501'; end if;
  v_grant := public.silo_findings_grant(v_run.company_entity_id, v_run.user_id);
  if v_grant is null then raise exception 'Access was stopped' using errcode = '42501'; end if;
  select c.query into v_sql from public.silo_background_checks(v_run.company_entity_id) c where c.check_key = v_run.check_key;
  if v_sql is null then raise exception 'No such check' using errcode = '22023'; end if;
  v_sql := replace(v_sql, '{{company}}', quote_literal(v_run.company_entity_id::text) || '::uuid');
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_run.user_id, 'role', 'authenticated', 'silo_delegate', v_grant)::text, true);
  perform set_config('role', 'authenticated', true);
  v_rows := public.chat_run_readonly_query(v_sql, 0);
  select coalesce(json_agg(k.capability), '[]'::json) into v_ok
    from public.silo_operation_catalog('canvas') k where k.allowed;
  return json_build_object('rows', v_rows, 'allowed', v_ok);
end $$;
revoke all on function public.silo_check_read(uuid, uuid) from public, anon, authenticated;
grant execute on function public.silo_check_read(uuid, uuid) to service_role;

-- What a check's rows say about one issue, as it is kept.
create or replace function public.silo_finding_payload(p_rows jsonb)
returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'headline', left(btrim(h ->> 'headline'), 300),
    'why', left(nullif(btrim(coalesce(h ->> 'why', h ->> 'forecast')), ''), 400),
    'stake', case when (h ->> 'stake_usd') ~ '^-?[0-9]+(\.[0-9]+)?$' then (h ->> 'stake_usd')::numeric end,
    'stake_label', left(h ->> 'stake_label', 80),
    'stake_kind', case when h ->> 'stake_kind' in ('fact', 'estimate') then h ->> 'stake_kind' else 'estimate' end,
    'level', case when (h ->> 'level') ~ '^[0-9]{1,6}$' then (h ->> 'level')::int end,
    'facts', case when jsonb_typeof(h -> 'facts') = 'array' then
      (select jsonb_agg(x.v order by x.o) from jsonb_array_elements(h -> 'facts') with ordinality x(v, o) where jsonb_typeof(x.v) = 'object') end,
    'picture', case when jsonb_typeof(h -> 'picture') = 'object' then h -> 'picture' end,
    'steps', case when jsonb_typeof(h -> 'steps') = 'array' then h -> 'steps' else '[]'::jsonb end,
    'records', case when jsonb_typeof(h -> 'records') = 'array' then h -> 'records' else '[]'::jsonb end,
    'watch', left(h ->> 'watch', 500),
    'done_headline', left(h ->> 'done_headline', 300),
    'open_href', case when h ->> 'open_href' ~ '^/v[23]/[A-Za-z0-9_./?=&-]+$' then h ->> 'open_href' end,
    'as_of', h ->> 'as_of',
    -- Today's own pictures are drawn from the rows themselves.
    'rows', case when jsonb_typeof(h -> 'picture') is distinct from 'object' then
      (select jsonb_agg(x.r - array['headline', 'why', 'forecast', 'records', 'steps', 'facts', 'done_headline'] order by x.o)
         from jsonb_array_elements(p_rows) with ordinality x(r, o) where x.o <= 40) end))
    from (select p_rows -> 0 as h) z
$$;
revoke all on function public.silo_finding_payload(jsonb) from public, anon, authenticated;
grant execute on function public.silo_finding_payload(jsonb) to service_role;

-- The steps on the item: the leading check's, then any other check's.
create or replace function public.silo_finding_steps(p_sources jsonb, p_lead text)
returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_agg(z.s order by z.n), '[]'::jsonb) from (
    select x.s, row_number() over (order by (e.k = p_lead) desc, e.k, x.o) as n
      from jsonb_each(p_sources) e(k, v)
      cross join lateral jsonb_array_elements(e.v -> 'steps') with ordinality x(s, o)) z
   where z.n <= 4
$$;
revoke all on function public.silo_finding_steps(jsonb, text) from public, anon, authenticated;
grant execute on function public.silo_finding_steps(jsonb, text) to service_role;

-- Materially worse: a higher level, or a stake up by both the share and the
-- dollars the check declares. A number drifting is not news.
create or replace function public.silo_finding_worse(p_was numeric, p_now numeric, p_was_level integer, p_now_level integer, p_rule jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(p_now_level > p_was_level, false)
      or coalesce(p_now - p_was >= greatest(coalesce((p_rule ->> 'up_usd')::numeric, 250),
                                            abs(p_was) * coalesce((p_rule ->> 'up_pct')::numeric, 20) / 100.0), false)
$$;
revoke all on function public.silo_finding_worse(numeric, numeric, integer, integer, jsonb) from public, anon, authenticated;
grant execute on function public.silo_finding_worse(numeric, numeric, integer, integer, jsonb) to service_role;

-- Keep: compare what the check says now with what SILO already holds.
create or replace function public.silo_check_keep(p_run uuid, p_token uuid, p_rows jsonb, p_allowed text[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_run public.silo_check_runs;
  v_chk public.silo_today_checks;
  v_mark text;
  f public.silo_findings;
  r record;
  p jsonb;
  v_sources jsonb;
  v_lead text;
  v_l jsonb;
  v_stake numeric;
  v_level integer;
  v_worse boolean;
  v_changed boolean;
  v_open boolean;
  v_eyes boolean;
  v_fresh boolean;
  v_seen text[] := '{}';
  v_opened int := 0; v_moved int := 0; v_same int := 0; v_closed int := 0;
  v_rank int := 0;
  v_top int;
begin
  select * into v_run from public.silo_check_runs where id = p_run and token = p_token for update;
  if not found then return jsonb_build_object('outcome', 'stale'); end if;
  v_mark := public.silo_access_mark(v_run.company_entity_id, v_run.user_id);
  -- Stopped, or their access changed while the read ran: keep nothing.
  if public.silo_findings_grant(v_run.company_entity_id, v_run.user_id) is null or v_mark is distinct from v_run.access_mark then
    update public.silo_check_runs set token = null, outcome = 'stopped', next_at = now() where id = v_run.id;
    return jsonb_build_object('outcome', 'stopped');
  end if;
  select * into v_chk from public.silo_background_checks(v_run.company_entity_id) c where c.check_key = v_run.check_key;
  if not found then return jsonb_build_object('outcome', 'stale'); end if;
  -- An answer this file cannot read is an error, never "nothing found".
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) >= 1000
     or exists (select 1 from jsonb_array_elements(p_rows) x(r) where coalesce(btrim(x.r ->> 'headline'), '') = '') then
    perform public.silo_check_release(p_run, p_token, 'unreadable answer');
    return jsonb_build_object('outcome', 'error');
  end if;

  v_top := greatest(1, least(coalesce((v_chk.keep_rule ->> 'top')::int, 12), 25));
  for r in
    select left(coalesce(nullif(btrim(x.r ->> 'issue'), ''), v_chk.check_key), 200) as issue,
           jsonb_agg(x.r order by x.o) as rows, min(x.o) as o
      from jsonb_array_elements(p_rows) with ordinality x(r, o)
     group by 1 order by min(x.o)
  loop
    v_seen := v_seen || r.issue;
    v_rank := v_rank + 1;
    p := public.silo_finding_payload(r.rows);
    p := jsonb_set(p, '{steps}', coalesce((select jsonb_agg(s.s order by s.o) from jsonb_array_elements(p -> 'steps') with ordinality s(s, o)
           where s.s ->> 'capability' = any (coalesce(p_allowed, '{}')) and s.o <= 4), '[]'::jsonb));
    select * into f from public.silo_findings x
     where x.company_entity_id = v_run.company_entity_id and x.user_id = v_run.user_id and x.issue_key = r.issue for update;
    -- Only the check's biggest few start an item. One already held keeps being
    -- followed when others pass it: falling down a list is not being over.
    if v_rank > v_top and (not found or f.status in ('resolved', 'withdrawn')) then continue; end if;
    if f.id is null then
      insert into public.silo_findings (company_entity_id, user_id, issue_key, area_key, sources, lead_check, headline, why,
             stake_usd, level, watch, records, base_stake, base_level, allowed, steps, access_mark, done_headline)
      values (v_run.company_entity_id, v_run.user_id, r.issue, v_chk.area_key, jsonb_build_object(v_chk.check_key, p), v_chk.check_key,
              p ->> 'headline', p ->> 'why', (p ->> 'stake')::numeric, (p ->> 'level')::int, p ->> 'watch', p -> 'records',
              (p ->> 'stake')::numeric, (p ->> 'level')::int, coalesce(p_allowed, '{}'), p -> 'steps', v_mark, p ->> 'done_headline');
      v_opened := v_opened + 1;
      continue;
    end if;
    -- A read that began before the person acted says nothing about after.
    if f.acted_at is not null and v_run.started_at <= f.acted_at then v_same := v_same + 1; continue; end if;

    -- Their access is not what it was when this was written: nothing read
    -- under it stays. The item is built again from this read alone.
    v_eyes := f.access_mark is distinct from v_mark;
    v_sources := case when v_eyes or f.status in ('resolved', 'withdrawn') then '{}'::jsonb else f.sources end || jsonb_build_object(v_chk.check_key, p);
    -- The check with the most at stake speaks for the issue.
    select k, v into v_lead, v_l from jsonb_each(v_sources) e(k, v)
     order by (v ->> 'stake')::numeric desc nulls last, k limit 1;
    v_stake := (v_l ->> 'stake')::numeric;
    v_level := (select max((v ->> 'level')::int) from jsonb_each(v_sources) e(k, v));
    -- The first read after they acted is the new starting point, not news.
    v_worse := not f.rebase and not v_eyes and public.silo_finding_worse(f.base_stake, v_stake, f.base_level, v_level, v_chk.keep_rule);
    v_changed := not v_eyes and coalesce(v_chk.keep_rule ->> 'refresh', 'watch') = 'watch'
                 and (f.sources -> v_chk.check_key ->> 'watch') is distinct from (p ->> 'watch');
    v_open := f.status in ('resolved', 'withdrawn') or v_worse
              or (f.status = 'waiting' and v_changed and not f.rebase);
    v_fresh := v_open or v_changed or v_worse or v_eyes;

    update public.silo_findings x set
      sources = v_sources, lead_check = v_lead, area_key = v_chk.area_key,
      headline = v_l ->> 'headline',
      stake_usd = v_stake, level = v_level, watch = v_l ->> 'watch', records = v_l -> 'records', done_headline = v_l ->> 'done_headline',
      allowed = coalesce(p_allowed, '{}'), access_mark = v_mark, read_at = now(),
      version = x.version + case when v_fresh then 1 else 0 end,
      -- What the look said stands while the facts it was about stand.
      why = case when v_fresh or x.looked_version < x.version then v_l ->> 'why' else x.why end,
      steps = case when v_fresh or x.looked_version < x.version then public.silo_finding_steps(v_sources, v_lead) else x.steps end,
      look_tries = case when v_fresh then 0 else x.look_tries end,
      evidence = case when v_eyes then '[]'::jsonb else x.evidence end,
      look_token = case when v_eyes then null else x.look_token end,
      -- That they acted, and how, stays; the words about it named what they could see.
      acted = case when v_eyes then x.acted - 'receipt' else x.acted end,
      waiting_on = case when v_eyes then null else x.waiting_on end,
      status = case when v_open then 'open' else x.status end,
      moved = case when x.status = 'resolved' then 'back' when x.status = 'withdrawn' then 'new'
                   when v_worse then 'worse' when v_open then 'changed' else x.moved end,
      moved_from = case when x.status = 'resolved' then x.resolved_at when v_open then coalesce(x.acted_at, x.moved_at) else x.moved_from end,
      moved_at = case when v_open then now() else x.moved_at end,
      base_stake = case when v_open or v_eyes or x.rebase or v_stake <= x.base_stake * 0.8 then v_stake else x.base_stake end,
      base_level = case when v_open or v_eyes or x.rebase then v_level else least(x.base_level, v_level) end,
      -- The first read after their action: what it changed, in the record's own words.
      -- With other eyes there is no before to compare with, so the next read answers.
      read_back = case when v_eyes then null when x.rebase then jsonb_build_object('at', now(), 'changed', coalesce((
          select jsonb_agg(jsonb_build_object('label', n.v ->> 'label', 'was', o.v ->> 'value', 'now', n.v ->> 'value'))
            from jsonb_array_elements(coalesce(p -> 'facts', '[]'::jsonb)) n(v)
            join jsonb_array_elements(coalesce(f.sources -> v_chk.check_key -> 'facts', '[]'::jsonb)) o(v) on o.v ->> 'label' = n.v ->> 'label'
           where o.v ->> 'value' is distinct from n.v ->> 'value'), '[]'::jsonb)) else x.read_back end,
      rebase = v_eyes and x.rebase,
      reopened = x.reopened + case when x.status = 'resolved' then 1 else 0 end,
      snooze_until = case when v_open then null else x.snooze_until end,
      check_at = case when v_open then null else x.check_at end,
      acted_at = case when x.status = 'resolved' then null else x.acted_at end,
      resolved_at = case when x.status = 'resolved' then null else x.resolved_at end,
      resolved_how = case when x.status = 'resolved' then null else x.resolved_how end
     where x.id = f.id;
    if v_open or v_worse or v_changed then v_moved := v_moved + 1; else v_same := v_same + 1; end if;
  end loop;

  -- Issues this check no longer reports.
  for f in
    select * from public.silo_findings x
     where x.company_entity_id = v_run.company_entity_id and x.user_id = v_run.user_id
       and x.status in ('open', 'snoozed', 'waiting') and x.sources ? v_chk.check_key and not (x.issue_key = any (v_seen))
       and (x.acted_at is null or v_run.started_at > x.acted_at)
     for update
  loop
    -- Out of their sight is not the same as over.
    if f.access_mark is distinct from v_mark then
      update public.silo_findings set status = 'withdrawn' where id = f.id;
      continue;
    end if;
    v_sources := f.sources - v_chk.check_key;
    if v_sources = '{}'::jsonb then
      update public.silo_findings set status = 'resolved', resolved_at = now(), read_at = now(), rebase = false, version = f.version + 1,
             resolved_how = case when f.acted_at is not null then 'acted' else 'itself' end, snooze_until = null, check_at = null
       where id = f.id;
      v_closed := v_closed + 1;
    else
      select k, v into v_lead, v_l from jsonb_each(v_sources) e(k, v) order by (v ->> 'stake')::numeric desc nulls last, k limit 1;
      update public.silo_findings set sources = v_sources, lead_check = v_lead, headline = v_l ->> 'headline', why = v_l ->> 'why',
             stake_usd = (v_l ->> 'stake')::numeric, base_stake = (v_l ->> 'stake')::numeric, watch = v_l ->> 'watch',
             records = v_l -> 'records', steps = public.silo_finding_steps(v_sources, v_lead), done_headline = v_l ->> 'done_headline', version = f.version + 1, look_tries = 0, read_at = now()
       where id = f.id;
    end if;
  end loop;

  update public.silo_check_runs
     set token = null, outcome = 'ok', error = null, ok_at = now(),
         -- Asked for again while it was reading (they acted): read again now.
         next_at = case when next_at <= now() then next_at
                        else now() + make_interval(mins => greatest(5, least(coalesce((v_chk.keep_rule ->> 'every_minutes')::int, 60), 1440))) end
   where id = v_run.id;
  return jsonb_build_object('outcome', 'ok', 'opened', v_opened, 'moved', v_moved, 'same', v_same, 'closed', v_closed);
end $$;

create or replace function public.silo_check_release(p_run uuid, p_token uuid, p_error text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  update public.silo_check_runs
     set token = null, outcome = 'error', error = left(coalesce(p_error, 'failed'), 300), next_at = now() + interval '30 minutes'
   where id = p_run and token = p_token
$$;
revoke all on function public.silo_check_keep(uuid, uuid, jsonb, text[]) from public, anon, authenticated;
revoke all on function public.silo_check_release(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.silo_check_keep(uuid, uuid, jsonb, text[]) to service_role;
grant execute on function public.silo_check_release(uuid, uuid, text) to service_role;

-- ── 6. The look: why it matters and which option first ──────────────────
-- One daily cap for a workspace (today_background_per_day) covers both kinds
-- of look; same body as 20261217040000 plus the last subtraction.
create or replace function public.silo_bg_budget_left(p_company uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select greatest(0, least(coalesce((select nullif(x.meta ->> 'today_background_per_day', '')::int
                                       from public.entities x where x.id = p_company), 20), 200))
       - (select count(*)::int from public.silo_bg_work w
           where w.company_entity_id = p_company
             and (w.created_at at time zone public.silo_company_timezone(p_company))::date
               = (now() at time zone public.silo_company_timezone(p_company))::date)
       - (select count(*)::int from public.silo_bg_events e, unnest(e.claimed_for) as cf(grant_id)
           where e.company_entity_id = p_company and e.status = 'claimed'
             and e.claimed_at >= now() - interval '15 minutes'
             and not exists (select 1 from public.silo_bg_work w where w.grant_id = cf.grant_id and w.event_id = e.id)
             and public.silo_delegate_grant_live(cf.grant_id))
       -- Looks at findings spend the same day's allowance.
       - (select coalesce(sum(f.looks_today), 0)::int from public.silo_findings f
           where f.company_entity_id = p_company
             and (f.look_at at time zone public.silo_company_timezone(p_company))::date
               = (now() at time zone public.silo_company_timezone(p_company))::date)
$$;
revoke all on function public.silo_bg_budget_left(uuid) from public, anon, authenticated;
grant execute on function public.silo_bg_budget_left(uuid) to service_role;

create or replace function public.silo_finding_claim()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  f public.silo_findings;
  v_g public.silo_delegate_grants;
  v_tz text;
  v_options jsonb;
begin
  select x.* into f from public.silo_findings x
   where x.status = 'open' and x.looked_version < x.version and x.look_tries < 3
     and (x.look_token is null or x.look_at < now() - interval '5 minutes')
     and public.silo_findings_grant(x.company_entity_id, x.user_id) is not null
     and x.access_mark is not distinct from public.silo_access_mark(x.company_entity_id, x.user_id)
     and public.silo_bg_budget_left(x.company_entity_id) > 0
   order by x.stake_usd desc nulls last, x.moved_at
   limit 1 for update skip locked;
  if not found then return null; end if;
  select * into v_g from public.silo_delegate_grants where id = public.silo_findings_grant(f.company_entity_id, f.user_id);
  v_tz := public.silo_company_timezone(f.company_entity_id);
  update public.silo_findings x
     set look_token = gen_random_uuid(), look_tries = x.look_tries + 1,
         looks_today = case when (x.look_at at time zone v_tz)::date = (now() at time zone v_tz)::date then x.looks_today + 1 else 1 end,
         look_at = now()
   where x.id = f.id returning x.* into f;
  -- What may be offered: the check's own steps, then what the record types
  -- already allow on these records, each one the person may run.
  select coalesce(jsonb_agg(o.s order by o.n), '[]'::jsonb) into v_options from (
    select s.o as n, s.s || jsonb_build_object('key', 's' || s.o) as s
      from jsonb_array_elements(public.silo_finding_steps(f.sources, f.lead_check)) with ordinality s(s, o)
    union all
    select 100 + row_number() over (order by rec.o, a.o), jsonb_build_object('key', 'r' || rec.o || '_' || a.o, 'capability', a.cap,
           'record', rec.r, 'label', c.label)
      from jsonb_array_elements(f.records) with ordinality rec(r, o)
      join lateral (select t.row_actions from public.silo_record_types t where t.record_type = rec.r ->> 'type' and t.active
                     and (t.company_entity_id is null or t.company_entity_id = f.company_entity_id) order by t.company_entity_id nulls last limit 1) t on true
      cross join lateral unnest(t.row_actions) with ordinality a(cap, o)
      join public.silo_action_capabilities c on c.capability = a.cap
     where a.cap = any (f.allowed) and rec.o <= 3
       and not exists (select 1 from jsonb_array_elements(public.silo_finding_steps(f.sources, f.lead_check)) s(s) where s.s ->> 'capability' = a.cap)
  ) o;
  return jsonb_build_object('id', f.id, 'token', f.look_token, 'version', f.version, 'grant_id', v_g.id,
    'company_entity_id', f.company_entity_id, 'user_id', f.user_id, 'area_key', f.area_key, 'moved', f.moved,
    'source', f.sources -> f.lead_check, 'also', f.sources - f.lead_check, 'records', f.records, 'options', v_options,
    'tools', coalesce((select jsonb_agg(jsonb_build_object('tool_key', t.tool_key, 'record_kind', t.record_kind, 'label', t.label, 'description', t.description))
                from public.silo_delegate_tools_for(f.company_entity_id) t where t.tool_key = any (v_g.tools)), '[]'::jsonb));
end $$;
revoke all on function public.silo_finding_claim() from public, anon, authenticated;
grant execute on function public.silo_finding_claim() to service_role;

-- One declared read about one of the finding's own records, as the person:
-- 'card' (the record type's own card) or a delegate tool for that kind.
create or replace function public.silo_finding_read(p_finding uuid, p_token uuid, p_tool text, p_record integer)
returns json
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  f public.silo_findings;
  v_g public.silo_delegate_grants;
  v_rec jsonb;
  v_sql text;
begin
  if current_user <> 'service_role' and not (select rolsuper from pg_roles where rolname = current_user) then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  select * into f from public.silo_findings where id = p_finding and look_token = p_token;
  if not found then raise exception 'Not a claimed finding' using errcode = '42501'; end if;
  select * into v_g from public.silo_delegate_grants where id = public.silo_findings_grant(f.company_entity_id, f.user_id);
  if not found or f.access_mark is distinct from public.silo_access_mark(f.company_entity_id, f.user_id) then
    raise exception 'Access was stopped' using errcode = '42501';
  end if;
  v_rec := f.records -> p_record;
  if v_rec is null then raise exception 'No such record' using errcode = '22023'; end if;
  if p_tool = 'card' then
    select t.card_query into v_sql from public.silo_record_types t
     where t.record_type = v_rec ->> 'type' and t.active and (t.company_entity_id is null or t.company_entity_id = f.company_entity_id)
     order by t.company_entity_id nulls last limit 1;
    v_sql := replace(v_sql, '{{keys}}', 'array[' || quote_literal(v_rec ->> 'key') || ']::text[]');
  else
    if not (p_tool = any (v_g.tools)) then raise exception 'Tool not covered by the grant' using errcode = '42501'; end if;
    select t.sql into v_sql from public.silo_delegate_tools_for(f.company_entity_id) t
     where t.tool_key = p_tool and t.record_kind = v_rec ->> 'type';
    if coalesce(v_rec ->> 'id', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then v_sql := null; end if;
    v_sql := replace(v_sql, '{{record}}', quote_literal(v_rec ->> 'id') || '::uuid');
  end if;
  if v_sql is null then raise exception 'No such read for this record' using errcode = '22023'; end if;
  v_sql := replace(v_sql, '{{company}}', quote_literal(f.company_entity_id::text) || '::uuid');
  perform set_config('request.jwt.claims',
    json_build_object('sub', f.user_id, 'role', 'authenticated', 'silo_delegate', v_g.id)::text, true);
  perform set_config('role', 'authenticated', true);
  return public.chat_run_readonly_query(v_sql, 0);
end $$;
revoke all on function public.silo_finding_read(uuid, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.silo_finding_read(uuid, uuid, text, integer) to service_role;

-- Keep what the look said, only if it is still about today's facts. p_steps
-- were built by the runner from the options above; the capability is checked
-- against what the person may run once more.
create or replace function public.silo_finding_looked(p_finding uuid, p_token uuid, p_version integer, p_why text, p_steps jsonb, p_evidence jsonb)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare f public.silo_findings; v_steps jsonb;
begin
  select * into f from public.silo_findings where id = p_finding for update;
  if not found or f.look_token is distinct from p_token then return 'stale'; end if;
  if public.silo_findings_grant(f.company_entity_id, f.user_id) is null
     or f.access_mark is distinct from public.silo_access_mark(f.company_entity_id, f.user_id) then
    update public.silo_findings set look_token = null where id = f.id;
    return 'stopped';
  end if;
  if f.version <> p_version or f.status not in ('open', 'snoozed') then
    update public.silo_findings set look_token = null where id = f.id;
    return 'superseded';
  end if;
  select coalesce(jsonb_agg(s.s order by s.o), '[]'::jsonb) into v_steps
    from jsonb_array_elements(case when jsonb_typeof(p_steps) = 'array' then p_steps else '[]'::jsonb end) with ordinality s(s, o)
   where s.o <= 3 and s.s ->> 'capability' = any (f.allowed);
  update public.silo_findings x
     set why = coalesce(left(nullif(btrim(p_why), ''), 400), x.why),
         steps = case when jsonb_array_length(v_steps) > 0 then v_steps else x.steps end,
         evidence = case when jsonb_typeof(p_evidence) = 'array' then p_evidence else '[]'::jsonb end,
         looked_version = x.version, look_token = null
   where x.id = f.id;
  return 'prepared';
end $$;
revoke all on function public.silo_finding_looked(uuid, uuid, integer, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.silo_finding_looked(uuid, uuid, integer, text, jsonb, jsonb) to service_role;

create or replace function public.silo_finding_unlook(p_finding uuid, p_token uuid)
returns void language sql security definer set search_path = public, pg_temp
as $$ update public.silo_findings set look_token = null where id = p_finding and look_token = p_token $$;
revoke all on function public.silo_finding_unlook(uuid, uuid) from public, anon, authenticated;
grant execute on function public.silo_finding_unlook(uuid, uuid) to service_role;

-- ── 7. What the person does with one ────────────────────────────────────
-- Their own row, in this workspace, shown to them now. Nothing else.
create or replace function public.silo_finding_mine(p_id uuid)
returns public.silo_findings
language plpgsql security definer set search_path = public, pg_temp
as $$
declare f public.silo_findings;
begin
  select * into f from public.silo_findings x
   where x.id = p_id and x.user_id = auth.uid() and x.company_entity_id = public.active_company_id()
     and x.status <> 'withdrawn' and public.silo_findings_shown(x.access_mark)
   for update;
  if not found then raise exception 'That is no longer here.' using errcode = '42501'; end if;
  return f;
end $$;
revoke all on function public.silo_finding_mine(uuid) from public, anon, authenticated;

create or replace function public.silo_finding_set_aside(p_id uuid, p_version integer, p_until timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = public, pg_temp
as $$
declare f public.silo_findings;
begin
  f := public.silo_finding_mine(p_id);
  if f.version <> p_version or f.status <> 'open' then raise exception 'This changed. Look at it again first.' using errcode = '40001'; end if;
  if p_until is not null and (p_until <= now() or p_until > now() + interval '60 days') then
    raise exception 'Choose a day in the next 60 days.' using errcode = '22023';
  end if;
  update public.silo_findings set status = 'snoozed', snooze_until = p_until, base_stake = stake_usd, base_level = level, moved_at = now() where id = f.id;
  return p_until;
end $$;

create or replace function public.silo_finding_bring_back(p_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare f public.silo_findings;
begin
  f := public.silo_finding_mine(p_id);
  if f.status not in ('snoozed', 'waiting') then return; end if;
  update public.silo_findings set status = 'open', snooze_until = null, check_at = null, moved_at = now() where id = f.id;
end $$;

-- May this step still be pressed? Asked at the press, not at the drawing.
create or replace function public.silo_finding_ready(p_id uuid, p_version integer, p_capability text)
returns boolean
language sql stable security invoker set search_path = ''
as $$
  select exists (select 1 from public.silo_findings f where f.id = p_id and f.version = p_version and f.status = 'open')
     and exists (select 1 from public.silo_operation_catalog('canvas') k where k.capability = p_capability and k.allowed)
$$;

-- An action ran. SILO now watches, and reads the check again at once: only
-- that read can close it.
create or replace function public.silo_finding_acted(p_id uuid, p_capability text, p_receipt text, p_waiting_on text default null, p_check_at timestamptz default null)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare f public.silo_findings;
begin
  f := public.silo_finding_mine(p_id);
  if f.status = 'resolved' then return; end if;
  update public.silo_findings
     set status = 'waiting', acted_at = clock_timestamp(), rebase = true, read_back = null, snooze_until = null,
         acted = jsonb_build_object('capability', left(p_capability, 80), 'receipt', left(btrim(coalesce(p_receipt, '')), 300), 'at', clock_timestamp()),
         waiting_on = left(nullif(btrim(p_waiting_on), ''), 120),
         check_at = least(greatest(coalesce(p_check_at, now() + interval '3 days'), now() + interval '1 hour'), now() + interval '60 days')
   where id = f.id;
  update public.silo_check_runs r set next_at = now()
   where r.company_entity_id = f.company_entity_id and r.user_id = f.user_id and f.sources ? r.check_key;
end $$;

create or replace function public.silo_finding_opened(p_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare f public.silo_findings;
begin
  f := public.silo_finding_mine(p_id);
  update public.silo_findings set first_opened_at = coalesce(first_opened_at, now()), opened_version = f.version where id = f.id;
end $$;

-- The page's one question: is it on for me, until when, and is it reading?
create or replace function public.silo_findings_state()
returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'on', public.silo_findings_on(z.co, z.me),
    'live', z.g is not null,
    'expires_at', (select g.expires_at from public.silo_delegate_grants g where g.id = z.g),
    'covers', case when z.g is null then '[]'::jsonb else coalesce((
      select jsonb_agg(distinct k) from public.silo_background_checks(z.co) c
       cross join lateral (select c.check_key as k union all
         select jsonb_array_elements_text(case when jsonb_typeof(c.keep_rule -> 'covers') = 'array' then c.keep_rule -> 'covers' else '[]'::jsonb end)) x), '[]'::jsonb) end,
    'checked_at', (select max(r.ok_at) from public.silo_check_runs r where r.company_entity_id = z.co and r.user_id = z.me),
    'reading', (select count(*) from public.silo_check_runs r where r.company_entity_id = z.co and r.user_id = z.me and (r.ok_at is null and r.outcome is null or r.access_mark is distinct from public.silo_access_mark(z.co, z.me))),
    'unread', (select coalesce(jsonb_agg(c.title order by c.title), '[]'::jsonb) from public.silo_check_runs r
                join public.silo_today_checks c on c.check_key = r.check_key and c.background
               where r.company_entity_id = z.co and r.user_id = z.me and r.outcome = 'error'))
    from (select public.active_company_id() as co, auth.uid() as me, public.silo_findings_grant(public.active_company_id(), auth.uid()) as g) z
   where z.me is not null and z.co is not null
$$;

-- Ranked here, once, for every device: what is at stake times how new it is.
create or replace function public.silo_findings_list()
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(x) - 'score' order by x.score desc nulls last, x.moved_at desc), '[]'::jsonb) from (
    select f.id, f.issue_key, f.area_key, f.status, f.headline, f.why, f.stake_usd, f.version, f.moved, f.moved_from, f.moved_at,
           f.records, f.steps, f.evidence, f.looked_version = f.version as looked, f.sources -> f.lead_check as source,
           (select coalesce(jsonb_agg(jsonb_build_object('headline', o.v ->> 'headline', 'facts', coalesce(o.v -> 'facts', '[]'::jsonb)) order by o.k), '[]'::jsonb)
              from jsonb_each(f.sources) o(k, v) where o.k <> f.lead_check) as also,
           f.snooze_until, f.acted, f.acted_at, f.waiting_on, f.check_at, f.read_back, f.resolved_at, f.resolved_how, f.done_headline,
           f.found_at, f.read_at, f.first_opened_at,
           coalesce(f.stake_usd, 0) * case when f.opened_version < f.version then 1 when f.moved_at > now() - interval '1 day' then 0.8 else 0.3 end as score
      from public.silo_findings f
     where f.status in ('open', 'snoozed', 'waiting')
        or (f.status = 'resolved' and f.resolved_at >= ((public.silo_business_today() - 1)::timestamp at time zone public.silo_business_timezone()))
  ) x
$$;
do $$ declare s text; begin
  foreach s in array array['silo_finding_set_aside(uuid, integer, timestamptz)', 'silo_finding_bring_back(uuid)', 'silo_finding_ready(uuid, integer, text)',
    'silo_finding_acted(uuid, text, text, text, timestamptz)', 'silo_finding_opened(uuid)', 'silo_findings_state()', 'silo_findings_list()'] loop
    execute 'revoke all on function public.' || s || ' from public, anon';
    execute 'grant execute on function public.' || s || ' to authenticated';
  end loop;
end $$;

-- ── 8. The checks the clock runs ────────────────────────────────────────
-- Shipped checks Today already has. The one for stock is answered by
-- purchasing.runs_out below, per product instead of for one product.
update public.silo_today_checks set background = true
 where company_entity_id is null and origin = 'shipped' and active
   and check_key in ('launch.match', 'marketing.discount_depth', 'sales.online_pace', 'money.bills_due', 'sales.stores');

-- Background only (active = false): no open page runs them, so nothing
-- changes in a workspace where findings are off.
--
-- A step that mails a vendor is offered only while the order sits at the step
-- that mail sets (po_vendor_send_step): sending moves the order there, and a
-- follow-up must never move a shipped order back.
--
-- A product with nothing left stops selling because there is nothing left, so
-- purchasing.runs_out then reads the better of its last 7 and last 28 days.
-- Ad platforms keep adding sales to the last few days, so
-- marketing.spend_up_return_down compares the weeks that ended 3 days ago.
insert into public.silo_today_checks (check_key, company_entity_id, area_key, title, slot, origin, active, background, keep_rule, query) values
('purchasing.runs_out', null, 'purchasing', 'Selling out before the next order lands', 10, 'shipped', false, true,
 '{"every_minutes": 60, "wakes": ["po_headers"], "covers": ["stock.runway"], "top": 5, "up_pct": 20, "up_usd": 500, "refresh": "watch"}',
$q$
with d as (select (select public.silo_business_today()) as today, public.po_vendor_send_step({{company}}) as sent_step,
  exists (select 1 from public.po_headers where company_entity_id = {{company}}) as sees),
s as (
  select v.product_title, sum(v.units_sold) / 28.0 as slow, sum(v.net_sales) / 28.0 as slow_net,
         coalesce(sum(v.units_sold) filter (where v.day_date >= d.today - 7), 0) / 7.0 as fast,
         coalesce(sum(v.net_sales) filter (where v.day_date >= d.today - 7), 0) / 7.0 as fast_net
    from public.sales_by_product_title_daily_v v, d
   where v.company_entity_id = {{company}} and v.day_date between d.today - 28 and d.today - 1
   group by 1 having sum(v.net_sales) > 0 and sum(v.units_sold) > 0
),
i as (
  select product_title, sum(total_available_quantity) as on_hand, max(snapshot_at) as as_of
    from public.inventory_on_hand_current_v
   where company_entity_id = {{company}} and product_type is not null and product_title in (select product_title from s)
   group by 1
),
po as (
  select l.title_snapshot as product_title, h.id, h.po_name, h.status, h.expected_arrival_date as eta, f.factory_name, sum(l.qty) as qty
    from public.po_lines l
    join public.po_headers h on h.id = l.po_header_id
    left join public.factories f on f.id = h.factory_id
    join lateral (select o.is_open from public.po_status_options o
        where o.company_entity_id = h.company_entity_id and lower(btrim(o.name)) = lower(btrim(coalesce(h.status, '')))
        order by o.is_active desc limit 1) so on so.is_open
   where l.company_entity_id = {{company}} and l.title_snapshot in (select product_title from i)
   group by 1, 2, 3, 4, 5, 6
),
nx as (
  select distinct on (po.product_title) po.*, coalesce(po.eta >= d.today, false) as dated
    from po, d
   order by po.product_title, coalesce(po.eta >= d.today, false) desc, case when po.eta >= d.today then po.eta end asc, po.eta desc nulls last, po.po_name
),
z as (
  select y.*, case when y.used_slow then y.slow else y.fast end as rate, case when y.used_slow then y.slow_net else y.fast_net end as per_day
    from (select s.*, i.on_hand, i.as_of, i.on_hand <= 0 and s.slow_net > s.fast_net as used_slow from s join i using (product_title)) y
),
k as (
  select z.*, greatest(z.on_hand, 0) / z.rate as days_left, d.today, d.sent_step, d.sees,
         nx.id as po_id, nx.po_name, nx.status, nx.eta, nx.qty, coalesce(nullif(btrim(nx.factory_name), ''), 'the factory') as factory, coalesce(nx.dated, false) as dated
    from z left join nx using (product_title) cross join d
   where z.rate > 0 and z.per_day > 0
),
t as (
  select k.*, jsonb_build_object('type', 'po', 'key', k.po_name, 'id', k.po_id) as po, jsonb_build_object('type', 'product', 'key', k.product_title) as prod,
         lower(btrim(k.status)) is not distinct from lower(btrim(k.sent_step)) as mailable, k.today + floor(k.days_left)::int as out_on,
         greatest(0, least(case when k.dated then k.eta - k.today else 30 end, 30) - k.days_left) as dark
    from k
),
top as (select * from t where dark >= 1 order by per_day * dark desc, product_title limit 200)
select 'stock|' || t.product_title as issue,
       t.product_title || case when t.on_hand <= 0 then ' is out of stock' else ' sells out ' || to_char(t.out_on, 'FMMon FMDD') end
         || case when not t.sees then ''
        when t.po_name is null then ' with nothing on order'
        when t.dated then ', ' || public.silo_day_count(round(t.dark)::int) || ' before ' || t.po_name || ' lands'
        else ' and ' || t.po_name || ' has no new date' end as headline,
       'About $' || to_char(round(t.per_day * t.dark), 'FM999,999,999') || ' of sales over '
         || public.silo_day_count(round(t.dark)::int) || ' with nothing to sell.' as why,
       round(t.per_day * t.dark) as stake_usd, 'in sales at risk' as stake_label, 'estimate' as stake_kind,
       case when t.on_hand <= 0 then 1 else 0 end as level,
       jsonb_build_array(
         jsonb_build_object('label', 'On hand', 'value', to_char(greatest(t.on_hand, 0), 'FM999,999,990') || ' units', 'kind', 'verified', 'as_of', t.as_of),
         jsonb_build_object('label', 'Selling', 'value', '~' || to_char(greatest(round(t.rate), 1), 'FM999,999') || ' a day', 'kind', 'estimate', 'note', case when t.used_slow then 'last 28 days' else 'last 7 days' end),
         case when not t.sees then jsonb_build_object('label', 'On order', 'value', 'You cannot see orders', 'kind', 'missing')
        when t.po_name is null then jsonb_build_object('label', 'On order', 'value', 'Nothing', 'kind', 'verified')
        else jsonb_build_object('label', t.po_name, 'value', to_char(t.qty, 'FM999,999,990') || ' units', 'kind', 'verified', 'note', t.status) end,
         case when t.po_name is null then null
        when t.dated then jsonb_build_object('label', 'Expected', 'value', to_char(t.eta, 'FMMon FMDD'), 'kind', 'verified')
        when t.eta is null then jsonb_build_object('label', 'Expected', 'value', 'No date on the order', 'kind', 'missing')
        else jsonb_build_object('label', 'Expected', 'value', 'Was ' || to_char(t.eta, 'FMMon FMDD') || ', no new date', 'kind', 'missing') end
       ) as facts,
       jsonb_build_object('kind', 'runway', 'today', t.today, 'out_on', t.out_on, 'lands_on', case when t.dated then t.eta end,
         'on_hand', greatest(t.on_hand, 0), 'lands_label', t.po_name) as picture,
       jsonb_build_array(t.prod)
         || case when t.po_name is null then '[]'::jsonb
        else jsonb_build_array(t.po) end as records,
       (case when t.mailable then jsonb_build_array(jsonb_build_object(
        'capability', 'send_po_email', 'record', t.po,
        'label', case when t.dated then 'Ask ' || t.factory || ' to ship part of ' || t.po_name || ' early' else 'Ask ' || t.factory || ' for a date on ' || t.po_name end,
        'tradeoff', case when t.dated then 'Split shipments can cost more freight' end,
        'recommended', true, 'waiting_on', t.factory, 'check_days', 2,
        'fields', jsonb_build_object(
        'subject', t.po_name || case when t.dated then ': can part of it ship early?' else ': when will it arrive?' end,
        'body', 'Hello,' || chr(10) || chr(10) || t.product_title
        || case when t.on_hand <= 0 then ' is out of stock' else ' will sell out around ' || to_char(t.out_on, 'FMMonth FMDD') end
        || case when t.dated then ', and ' || t.po_name || ' is expected ' || to_char(t.eta, 'FMMonth FMDD') || '.' || chr(10) || chr(10)
        || 'Can any of it ship sooner? If so, how many units and on what date?'
        else ', and we do not have a current arrival date for ' || t.po_name || '.' || chr(10) || chr(10) || 'When will it ship, and when should we expect it?' end
        || chr(10) || chr(10) || 'Thank you'))) else '[]'::jsonb end)
         || jsonb_build_array(jsonb_build_object('capability', 'create_silo_task',
        'record', case when t.po_name is null then t.prod else t.po end,
        'label', case when t.po_name is null then 'Assign someone to reorder ' || t.product_title else 'Assign someone to chase ' || t.po_name end,
        'recommended', not t.mailable,
        'fields', jsonb_build_object('title', case when t.po_name is null then 'Reorder ' || t.product_title
        else 'Chase ' || t.po_name || ': ' || t.product_title || case when t.on_hand <= 0 then ' is out of stock' else ' sells out ' || to_char(t.out_on, 'FMMon FMDD') end end,
        'due_date', t.today + 1))) as steps,
       concat_ws('|', t.po_name, t.status, t.eta) as watch,
       t.product_title || ' is no longer about to sell out' as done_headline, t.as_of, '/v2/po-report.html' as open_href
  from top t
 order by t.per_day * t.dark desc, t.product_title
$q$),
('purchasing.late_orders', null, 'purchasing', 'Orders past their arrival date', 12, 'shipped', false, true,
 '{"every_minutes": 180, "wakes": ["po_headers"], "up_pct": 25, "refresh": "material"}',
$q$
with d as (select (select public.silo_business_today()) as today, public.po_vendor_send_step({{company}}) as sent_step),
h as (
  select h.id, h.po_name, h.status, h.expected_arrival_date as eta, d.today - h.expected_arrival_date as late,
         coalesce(nullif(btrim(f.factory_name), ''), 'the factory') as factory, d.today, d.sent_step,
         (select sum(l.qty * l.unit_cost) from public.po_lines l where l.po_header_id = h.id) as cost
    from public.po_headers h
    cross join d
    left join public.factories f on f.id = h.factory_id
    join lateral (select o.is_open from public.po_status_options o
                   where o.company_entity_id = h.company_entity_id and lower(btrim(o.name)) = lower(btrim(coalesce(h.status, '')))
                   order by o.is_active desc limit 1) so on so.is_open
   where h.company_entity_id = {{company}} and h.expected_arrival_date < d.today
),
a as (select count(*)::int as n, count(*) filter (where late > 30)::int as old, sum(cost) as cost, count(*) filter (where cost is null)::int as uncosted, max(late) as worst from h),
r as (select h.*, row_number() over (order by cost desc nulls last, late desc, po_name) as o from h)
select a.n || case when a.n = 1 then ' open order is' else ' open orders are' end || ' past the arrival date, with no new one' as headline,
       'Stock plans read those dates. ' || case when a.old > 0 then a.old || ' of them ' || case when a.old = 1 then 'is' else 'are' end || ' over a month late.'
         else 'The latest is ' || public.silo_day_count(a.worst) || ' late.' end as why,
       case when a.cost > 0 then '$' || to_char(round(a.cost), 'FM999,999,999') || ' of orders' else a.n || ' late' end as stake_label,
       'fact' as stake_kind,
       floor(ln(a.n) / ln(1.3))::int as level,
       jsonb_build_array(
         jsonb_build_object('label', 'Past their date', 'value', a.n || case when a.n = 1 then ' order' else ' orders' end, 'kind', 'verified'),
         jsonb_build_object('label', 'Value at cost', 'value', coalesce('$' || to_char(round(a.cost), 'FM999,999,999'), 'No costs'), 'kind', case when a.uncosted > 0 then 'estimate' else 'verified' end,
           'note', case when a.uncosted > 0 then a.uncosted || ' without a cost' end),
         jsonb_build_object('label', 'When they arrive', 'value', 'Not known', 'kind', 'missing')) as facts,
       jsonb_build_object('kind', 'list', 'rows', (select jsonb_agg(jsonb_build_object('label', r.po_name, 'note', r.factory, 'value', public.silo_day_count(r.late) || ' late', 'tone', 'neg') order by r.o) from r where r.o <= 5),
         'more', greatest(a.n - 5, 0)) as picture,
       (select jsonb_agg(jsonb_build_object('type', 'po', 'key', r.po_name, 'id', r.id) order by r.o) from r where r.o <= 5) as records,
       jsonb_build_array(jsonb_build_object('capability', 'create_silo_task', 'record', jsonb_build_object('type', 'po', 'key', f.po_name, 'id', f.id),
           'label', 'Assign someone to get new dates', 'recommended', true,
           'fields', jsonb_build_object('title', 'Get new arrival dates for ' || a.n || case when a.n = 1 then ' late order' else ' late orders' end, 'due_date', f.today + 2)))
         || case when lower(btrim(f.status)) = lower(btrim(f.sent_step)) then jsonb_build_array(jsonb_build_object('capability', 'send_po_email',
              'record', jsonb_build_object('type', 'po', 'key', f.po_name, 'id', f.id), 'label', 'Ask ' || f.factory || ' about ' || f.po_name,
              'tradeoff', case when a.n > 1 then 'Covers the largest order only' end, 'waiting_on', f.factory, 'check_days', 2,
              'fields', jsonb_build_object('subject', f.po_name || ': when will it arrive?',
                'body', 'Hello,' || chr(10) || chr(10) || f.po_name || ' was expected ' || to_char(f.eta, 'FMMonth FMDD') || ' and we do not have a new date.' || chr(10) || chr(10)
                        || 'When will it ship, and when should we expect it?' || chr(10) || chr(10) || 'Thank you'))) else '[]'::jsonb end
         || jsonb_build_array(jsonb_build_object('capability', 'set_po_arrival', 'record', jsonb_build_object('type', 'po', 'key', f.po_name, 'id', f.id),
              'label', 'Enter a new date for ' || f.po_name, 'fields', jsonb_build_object('now', f.eta))) as steps,
       'late' as watch, 'Every open order has a current date' as done_headline, '/v2/po-report.html' as open_href
  from a join r f on f.o = 1
$q$),
('close.not_posted', null, 'close', 'Approved entries not in the books', 20, 'shipped', false, true,
 '{"every_minutes": 60, "top": 5, "up_pct": 10, "up_usd": 500, "refresh": "watch"}',
$q$
with d as (select (select public.silo_business_today()) as today),
j as (
  select j.id, j.memo, j.entry_date, coalesce(j.approved_at, j.created_at)::date as approved_on, d.today,
         (select sum(l.amount) from public.journal_adjustment_lines l where l.adjustment_id = j.id and l.posting_type = 'Debit') as amount
    from public.journal_adjustments j, d
   where j.company_entity_id = {{company}} and j.status = 'approved' and j.posting_id is null
     and coalesce(j.approved_at, j.created_at)::date <= d.today - 3
)
select 'close.not_posted|' || j.id as issue,
       left(coalesce(nullif(btrim(j.memo), ''), 'A journal entry'), 90) || ' was approved ' || to_char(j.approved_on, 'FMMon FMDD') || ' but never posted' as headline,
       'SILO has no posting for it, so ' || to_char(j.entry_date, 'FMMonth') || ' may be off by $' || to_char(round(j.amount), 'FM999,999,999') || '.' as why,
       round(j.amount) as stake_usd, 'not posted' as stake_label, 'fact' as stake_kind,
       jsonb_build_array(
         jsonb_build_object('label', 'Approved', 'value', to_char(j.approved_on, 'FMMon FMDD'), 'kind', 'verified'),
         jsonb_build_object('label', 'For', 'value', to_char(j.entry_date, 'FMMonth YYYY'), 'kind', 'verified'),
         jsonb_build_object('label', 'Posted from SILO', 'value', 'No', 'kind', 'verified'),
         jsonb_build_object('label', 'Entered by hand in QuickBooks', 'value', 'Not checked', 'kind', 'missing')) as facts,
       jsonb_build_object('kind', 'list', 'rows', (select jsonb_agg(jsonb_build_object('label', l.qbo_account_name, 'note', l.posting_type, 'value', '$' || to_char(l.amount, 'FM999,999,990.00')) order by l.line_no)
          from public.journal_adjustment_lines l where l.adjustment_id = j.id and l.line_no <= 6)) as picture,
       '[]'::jsonb as records,
       jsonb_build_array(
         jsonb_build_object('capability', 'post_journal', 'record', jsonb_build_object('type', 'journal', 'key', left(coalesce(j.memo, 'Journal entry'), 120), 'id', j.id),
           'label', 'Review the entry and post it', 'recommended', true),
         jsonb_build_object('capability', 'create_silo_task', 'record', jsonb_build_object('type', 'journal', 'key', left(coalesce(j.memo, 'Journal entry'), 120), 'id', j.id),
           'label', 'Assign someone to finish it',
           'fields', jsonb_build_object('title', 'Post or withdraw: ' || left(coalesce(j.memo, 'journal entry'), 100), 'due_date', j.today + 1))) as steps,
       j.id || '|' || j.amount as watch,
       left(coalesce(nullif(btrim(j.memo), ''), 'The entry'), 90) || ' is settled' as done_headline, '/v2/accounting-month-end.html' as open_href
  from j where j.amount > 0
 order by j.amount desc, j.id
 limit 200
$q$),
('close.missing_recurring', null, 'close', 'A monthly entry that has not been drafted', 22, 'shipped', false, true,
 '{"every_minutes": 120, "top": 3, "up_pct": 10, "up_usd": 500, "refresh": "watch"}',
$q$
with d as (select (select public.silo_business_today()) as today),
m as (select d.today, (date_trunc('month', d.today) - make_interval(months => n))::date as mon from d, generate_series(0, 3) n where n > 0 or extract(day from d.today) >= 25),
j as (
  select j.id, j.memo, j.entry_date, date_trunc('month', j.entry_date)::date as mon, j.accounting_source, j.accounting_source_ref,
         btrim(regexp_replace(regexp_replace(lower(j.memo), '\y(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\y', '', 'g'), '[^a-z&]+', ' ', 'g')) as base,
         (select sum(l.amount) from public.journal_adjustment_lines l where l.adjustment_id = j.id and l.posting_type = 'Debit') as amount
    from public.journal_adjustments j, d
   where j.company_entity_id = {{company}} and j.status in ('draft', 'approved', 'posted')
     and j.entry_date >= date_trunc('month', d.today) - interval '6 months'
),
p as (
  select j.base, m.mon as for_mon, min(j.amount) as low, max(j.amount) as high, max(j.id::text) filter (where j.mon = (m.mon - interval '1 month')::date) as last_id,
         jsonb_agg(jsonb_build_object('label', to_char(j.mon, 'FMMon'), 'value', j.amount, 'text', '$' || to_char(j.amount, 'FM999,999,990')) order by j.mon) as bars
    from j, m
   where j.mon < m.mon and j.mon >= m.mon - interval '3 months' and length(j.base) >= 4 and j.amount > 0
   group by j.base, m.mon
  having count(distinct j.mon) = 3 and count(*) = 3
),
t as (
  select p.*, l.memo, l.accounting_source, l.accounting_source_ref, l.amount as last_amount, m.mon, m.today,
         (m.mon + interval '1 month' - interval '1 day')::date as month_end, l.mon as last_mon,
         left(btrim(regexp_replace(l.memo, '\s*[—–:-]*\s*[0-9]{4}(-[0-9]{2})?\s*$', '')), 80) as named
    from p join j l on l.id::text = p.last_id join m on m.mon = p.for_mon
   where not exists (select 1 from j x where x.mon = m.mon and x.base like p.base || '%')
     and not exists (select 1 from public.accounting_period_locks k where k.company_entity_id = {{company}} and k.locked_through >= m.mon)
)
select 'close.missing|' || t.base || '|' || to_char(t.mon, 'YYYY-MM') as issue,
       to_char(t.mon, 'FMMonth') || ' has no ' || t.named || ' entry in SILO' as headline,
       'It was there in each of the last 3 months, ' || case when t.low = t.high then 'always for $' || to_char(t.low, 'FM999,999,990') else 'from $' || to_char(t.low, 'FM999,999,990') || ' to $' || to_char(t.high, 'FM999,999,990') end || '.' as why,
       round(t.last_amount) as stake_usd, 'missing from ' || to_char(t.mon, 'FMMonth') as stake_label, 'estimate' as stake_kind,
       jsonb_build_array(
         jsonb_build_object('label', 'Last 3 months', 'value', 'There every month', 'kind', 'verified'),
         jsonb_build_object('label', to_char(t.mon, 'FMMonth') || ' amount', 'value', '$' || to_char(t.last_amount, 'FM999,999,990.00'), 'kind', 'estimate', 'note', 'same as ' || to_char(t.last_mon, 'FMMonth')),
         jsonb_build_object('label', 'Entered by hand in QuickBooks', 'value', 'Not checked', 'kind', 'missing')) as facts,
       jsonb_build_object('kind', 'bars', 'rows', t.bars || jsonb_build_array(jsonb_build_object('label', to_char(t.mon, 'FMMon'), 'value', 0, 'text', 'None', 'tone', 'neg'))) as picture,
       '[]'::jsonb as records,
       jsonb_build_array(
         jsonb_build_object('capability', 'draft_journal', 'record', jsonb_build_object('type', 'journal', 'key', left(t.memo, 120)),
           'label', 'Draft it from the ' || to_char(t.last_mon, 'FMMonth') || ' entry', 'recommended', true, 'tradeoff', 'Uses last month''s amount',
           'fields', jsonb_build_object('entry_date', t.month_end,
             'memo', replace(replace(replace(t.memo, to_char(t.last_mon, 'YYYY-MM'), to_char(t.mon, 'YYYY-MM')), to_char(t.last_mon, 'FMMonth YYYY'), to_char(t.mon, 'FMMonth YYYY')), to_char(t.last_mon, 'FMMonth'), to_char(t.mon, 'FMMonth')),
             'source', case when position(to_char(t.last_mon, 'YYYY-MM') in coalesce(t.accounting_source_ref, '')) > 0 then t.accounting_source end,
             'source_ref', case when position(to_char(t.last_mon, 'YYYY-MM') in coalesce(t.accounting_source_ref, '')) > 0 then replace(t.accounting_source_ref, to_char(t.last_mon, 'YYYY-MM'), to_char(t.mon, 'YYYY-MM')) end,
             'lines', (select jsonb_agg(jsonb_build_object('accountId', l.qbo_account_id, 'postingType', l.posting_type, 'amount', l.amount, 'locationId', coalesce(l.qbo_location_id, ''),
                         'entity', case when l.entity_qbo_id is not null then l.entity_type || ':' || l.entity_qbo_id else '' end, 'description', '') order by l.line_no)
                         from public.journal_adjustment_lines l where l.adjustment_id::text = t.last_id and l.line_no <= 60))),
         jsonb_build_object('capability', 'create_silo_task', 'record', jsonb_build_object('type', 'journal', 'key', left(t.memo, 120)),
           'label', 'Assign someone to draft it', 'fields', jsonb_build_object('title', 'Draft the ' || to_char(t.mon, 'FMMonth') || ' ' || t.named || ' entry', 'due_date', t.today + 1))) as steps,
       t.base || '|' || t.last_amount as watch,
       to_char(t.mon, 'FMMonth') || ' ' || t.named || ' is settled' as done_headline, '/v2/accounting-month-end.html' as open_href
  from t
 order by t.last_amount desc, t.base
 limit 200
$q$),
('ap.bill_no_file', null, 'ap', 'Bills with no invoice attached', 24, 'shipped', false, true,
 '{"every_minutes": 180, "wakes": ["payment_requests"], "up_pct": 25, "up_usd": 1000, "refresh": "material"}',
$q$
with d as (select (select public.silo_business_today()) as today),
b as (
  select p.id, coalesce(nullif(btrim(p.vendor_name), ''), 'No vendor') as vendor, p.invoice_number, p.amount_due, p.due_date, d.today,
         row_number() over (order by p.amount_due desc nulls last, p.due_date nulls last, p.id) as o
    from public.payment_requests p, d
   where p.company_entity_id = {{company}} and coalesce(p.completed, false) = false
     and coalesce(p.workflow_status, '') not in ('paid', 'cancelled', 'rejected')
     and nullif(btrim(p.file_path), '') is null
     and not exists (select 1 from public.payment_request_files f where f.payment_request_id = p.id)
     and (p.due_date is null or p.due_date <= d.today + 14)
),
a as (select count(*)::int as n, sum(amount_due) as total, count(*) filter (where amount_due is null)::int as unstated, count(*) filter (where due_date < today)::int as past from b)
select a.n || case when a.n = 1 then ' open bill has' else ' open bills have' end || ' no invoice attached' as headline,
       case when a.n = 1 then 'It' else 'They' end || ' cannot be checked before paying' || case when a.past > 0 then ', and ' || a.past || case when a.past = 1 then ' is' else ' are' end || ' already past due.' else '.' end as why,
       round(a.total) as stake_usd, 'without an invoice' as stake_label, case when a.unstated > 0 then 'estimate' else 'fact' end as stake_kind,
       jsonb_build_array(
         jsonb_build_object('label', 'Bills', 'value', a.n::text, 'kind', 'verified'),
         jsonb_build_object('label', 'Total', 'value', coalesce('$' || to_char(a.total, 'FM999,999,990.00'), 'No amounts'), 'kind', case when a.unstated > 0 then 'estimate' else 'verified' end,
           'note', case when a.unstated > 0 then a.unstated || ' with no amount' end),
         jsonb_build_object('label', 'Invoice', 'value', 'Not in SILO', 'kind', 'missing')) as facts,
       jsonb_build_object('kind', 'list', 'rows', (select jsonb_agg(jsonb_build_object('label', b.vendor, 'note', b.invoice_number,
           'value', coalesce('$' || to_char(b.amount_due, 'FM999,999,990'), 'No amount'), 'tone', case when b.due_date < b.today then 'neg' end) order by b.o) from b where b.o <= 5), 'more', greatest(a.n - 5, 0)) as picture,
       (select jsonb_agg(jsonb_build_object('type', 'bill', 'key', b.id, 'id', b.id, 'label', b.vendor) order by b.o) from b where b.o <= 5) as records,
       jsonb_build_array(
         jsonb_build_object('capability', 'create_silo_task', 'record', jsonb_build_object('type', 'bill', 'key', f.id, 'id', f.id, 'label', f.vendor),
           'label', 'Assign someone to collect the ' || case when a.n = 1 then 'invoice' else 'invoices' end, 'recommended', true,
           'fields', jsonb_build_object('title', 'Get the invoice for ' || f.vendor || case when a.n > 1 then ' and ' || (a.n - 1) || ' more' else '' end, 'due_date', f.today + 1))) as steps,
       'nofile' as watch, 'Every bill due soon has its invoice' as done_headline, '/v2/request_manager.html' as open_href
  from a join b f on f.o = 1
$q$),
('marketing.spend_up_return_down', null, 'marketing', 'Spend up, return down', 30, 'shipped', false, true,
 '{"every_minutes": 240, "top": 3, "up_pct": 25, "up_usd": 500, "refresh": "material"}',
$q$
with d as (select (select public.silo_business_today()) as today),
k as (
  select k.platform, k.campaign_id, max(k.campaign_name) as campaign, max(k.day_date) as last_day, d.today,
         sum(k.spend) filter (where k.day_date between d.today - 9 and d.today - 3) as spend,
         coalesce(sum(k.conversion_value) filter (where k.day_date between d.today - 9 and d.today - 3), 0) as sales,
         sum(k.spend) filter (where k.day_date between d.today - 16 and d.today - 10) as spend_was,
         sum(k.conversion_value) filter (where k.day_date between d.today - 16 and d.today - 10) as sales_was,
         max(k.synced_at) as as_of
    from public.marketing_kpis_daily k, d
   where k.company_entity_id = {{company}} and k.campaign_id is not null and k.day_date between d.today - 16 and d.today - 1
   group by k.platform, k.campaign_id, d.today
),
t as (
  select k.*, k.sales / k.spend as ret, k.sales_was / k.spend_was as ret_was, k.spend - k.sales / (k.sales_was / k.spend_was) as extra,
         n.shop, case when lower(n.named) like lower(n.shop) || '%' then n.named else n.shop || ' ' || n.named end as named
    from k cross join lateral (select initcap(replace(replace(k.platform, '_ads', ''), '_', ' ')) as shop, left(coalesce(nullif(btrim(k.campaign), ''), k.campaign_id), 80) as named) n
   where k.spend_was > 0 and k.sales_was > 0 and k.spend >= k.spend_was * 1.15 and k.last_day >= k.today - 2
)
select 'ads|' || t.platform || '|' || t.campaign_id as issue,
       t.named || ' spent ' || round((t.spend / t.spend_was - 1) * 100) || '% more and returned ' || round((1 - t.ret / t.ret_was) * 100) || '% less per dollar' as headline,
       'The same sales would have cost about $' || to_char(round(t.extra), 'FM999,999,999') || ' less at the week before''s return.' as why,
       round(t.extra) as stake_usd, 'spent for no extra sales' as stake_label, 'estimate' as stake_kind,
       jsonb_build_array(
         jsonb_build_object('label', 'Spend, week to ' || to_char(t.today - 3, 'FMMon FMDD'), 'value', '$' || to_char(round(t.spend), 'FM999,999,999'), 'kind', 'verified', 'note', 'was $' || to_char(round(t.spend_was), 'FM999,999,999'), 'as_of', t.as_of),
         jsonb_build_object('label', 'Sales the ads claim', 'value', '$' || to_char(round(t.sales), 'FM999,999,990'), 'kind', 'estimate', 'note', 'counted by ' || t.shop || ', late ones may add'),
         jsonb_build_object('label', 'Profit', 'value', 'Not worked out', 'kind', 'missing', 'note', 'no product costs on this campaign')) as facts,
       jsonb_build_object('kind', 'bars', 'title', 'Sales per $1 of ads', 'rows', jsonb_build_array(
         jsonb_build_object('label', 'Week before', 'value', round(t.ret_was, 2), 'text', '$' || to_char(t.ret_was, 'FM990.00')),
         jsonb_build_object('label', 'This week', 'value', round(t.ret, 2), 'text', '$' || to_char(t.ret, 'FM990.00'), 'tone', 'neg'))) as picture,
       '[]'::jsonb as records,
       jsonb_build_array(jsonb_build_object('capability', 'create_silo_task', 'record', jsonb_build_object('type', 'campaign', 'key', t.campaign_id, 'label', t.named),
         'label', 'Ask for the budget to come back down', 'recommended', true, 'tradeoff', 'Less reach while it is lower',
         'fields', jsonb_build_object('title', 'Bring ' || t.named || ' back to about $' || to_char(round(t.spend_was / 7), 'FM999,990') || ' a day', 'due_date', t.today))) as steps,
       t.campaign_id as watch, t.named || ' is back in line' as done_headline, t.as_of, '/v2/marketing-overview.html' as open_href
  from t
 where t.ret < t.ret_was * 0.8 and t.extra >= 100
 order by t.extra desc, t.campaign_id
 limit 200
$q$),
('marketing.ads_out_of_stock', null, 'marketing', 'Ads for products that are out of stock', 32, 'shipped', false, true,
 '{"every_minutes": 240, "top": 5, "up_pct": 50, "up_usd": 250, "refresh": "material"}',
$q$
with d as (select (select public.silo_business_today()) as today),
a as (
  select a.product_label, sum(a.spend) as spend, max(a.synced_at) as as_of, string_agg(distinct initcap(replace(replace(a.platform, '_ads', ''), '_', ' ')), ' and ') as shops, d.today
    from public.ad_product_performance_daily a, d
   where a.company_entity_id = {{company}} and a.day_date between d.today - 3 and d.today - 1 and nullif(btrim(a.product_label), '') is not null
   group by a.product_label, d.today having sum(a.spend) >= 25
),
i as (
  select i.product_title, sum(i.total_available_quantity) as on_hand, max(i.snapshot_at) as as_of
    from public.inventory_on_hand_current_v i
   where i.company_entity_id = {{company}} and i.product_title in (select product_label from a)
   group by 1 having sum(i.total_available_quantity) <= 0
)
select 'stock|' || i.product_title as issue,
       'Ads are still running for ' || i.product_title || ', which is out of stock' as headline,
       '$' || to_char(round(a.spend), 'FM999,999,999') || ' went to it in the last 3 days on ' || a.shops || '.' as why,
       round(a.spend) as stake_usd, 'spent in 3 days' as stake_label, 'fact' as stake_kind,
       jsonb_build_array(
         jsonb_build_object('label', 'Ad spend, 3 days', 'value', '$' || to_char(round(a.spend), 'FM999,999,999'), 'kind', 'verified', 'note', a.shops, 'as_of', a.as_of),
         jsonb_build_object('label', 'On hand', 'value', '0 units', 'kind', 'verified', 'as_of', i.as_of)) as facts,
       jsonb_build_array(jsonb_build_object('type', 'product', 'key', i.product_title)) as records,
       jsonb_build_array(jsonb_build_object('capability', 'create_silo_task', 'record', jsonb_build_object('type', 'product', 'key', i.product_title),
         'label', 'Ask for its ads to be paused', 'recommended', true,
         'fields', jsonb_build_object('title', 'Pause ads for ' || i.product_title || ' until it is back in stock', 'due_date', a.today))) as steps,
       'ads' as watch, 'Ads for ' || i.product_title || ' stopped, or it is back in stock' as done_headline, a.as_of, '/v2/marketing-overview.html' as open_href
  from a join i on i.product_title = a.product_label
 order by a.spend desc, i.product_title
 limit 200
$q$)
on conflict (check_key) do update set area_key = excluded.area_key, title = excluded.title, slot = excluded.slot, origin = excluded.origin,
  active = excluded.active, background = excluded.background, keep_rule = excluded.keep_rule, query = excluded.query;

select public.attach_stamp_company_entity_id_triggers();
