-- Today as each person's own desk, and a higher bar for what reaches it.
--
-- What a person looks after orders their items. It starts from their
-- department (company data on silo_board_areas), and changes only when they say
-- so or accept a suggestion. Order is all it is: it adds no record, no step and
-- no approval, and an area outside their access shows nothing.
--
-- Also: related facts are one item, small amounts and plain totals do not reach
-- the top, an item is read again as the person opens Today, a paused watch is
-- paused in the background too, and looks are capped per person as well as per
-- company.

-- ── 1. What a person said about an area ─────────────────────────────────
-- The list that already holds paused watches. A row about an area is keyed
-- area.<area_key> and carries a stance; every other row stays what it was.
alter table public.silo_today_watch_mutes add column if not exists stance text not null default 'never';
alter table public.silo_today_watch_mutes add column if not exists origin text not null default 'said';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'silo_today_watch_mutes_stance') then
    alter table public.silo_today_watch_mutes add constraint silo_today_watch_mutes_stance
      check (stance in ('never', 'first', 'fewer') and origin in ('said', 'accepted') and (check_key like 'area.%') = (stance <> 'never'));
  end if;
end $$;
comment on table public.silo_today_watch_mutes is
  'What one person told SILO about their own Today in one company: a paused check or a declined suggestion (stance never), or an area to put first or show fewer of (key area.<area_key>). origin says whether they said it or accepted a suggestion. Order only: it never grants access. 20261215120000, 20261224060000.';

-- ── 2. Which departments an area matters to first, and who may open it ──
-- A company says otherwise in entities.meta.area_departments
-- ({ area_key: [department] }). gate is a yes/no function of the reader, the
-- one its work is behind; null is open to everyone, and each row is still theirs
-- to see or not (a member sees the orders and bills that are their own).
alter table public.silo_board_areas add column if not exists departments text[] not null default '{}';
alter table public.silo_board_areas add column if not exists gate text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'silo_board_areas_gate_name') then
    alter table public.silo_board_areas add constraint silo_board_areas_gate_name check (gate is null or gate ~ '^[a-z][a-z_]{2,60}$');
  end if;
end $$;
update public.silo_board_areas a set departments = x.d, gate = x.g
  from (values
    ('launches', array['logistics', 'marketing'], null), ('purchasing', array['logistics', 'ops'], null),
    ('stock', array['logistics', 'ops', 'retail'], null), ('seo', array['marketing'], null), ('marketing', array['marketing'], null),
    ('affiliates', array['marketing'], 'can_manage_affiliate_programs'), ('sales', array['marketing', 'retail', 'exec'], null),
    ('customers', array['marketing', 'retail'], null), ('returns', array['logistics', 'retail'], null),
    ('cash', array['finance', 'exec'], 'can_manage_journal_entries'), ('ap', array['finance'], null),
    ('cost', array['finance'], 'can_manage_journal_entries'), ('close', array['finance'], 'can_manage_journal_entries')) x(k, d, g)
 where a.area_key = x.k and a.company_entity_id is null;

-- May the reader open this area? Asked as them; anything unclear is no.
create or replace function public.silo_area_open(p_area text)
returns boolean
language plpgsql stable security invoker set search_path = public, pg_temp
as $$
declare v_gate text; v_ok boolean;
begin
  select a.gate into v_gate from public.silo_board_areas a where a.area_key = p_area;
  if v_gate is null then return true; end if;
  execute format('select public.%I()', v_gate) into v_ok;
  return coalesce(v_ok, false);
exception when others then return false;
end $$;
revoke all on function public.silo_area_open(text) from public, anon;
grant execute on function public.silo_area_open(text) to authenticated, service_role;

-- One person's order of the areas. Put first (the latest first), then their
-- department's, then the rest, then what they asked to see fewer of.
create or replace function public.silo_desk_order(p_company uuid, p_user uuid)
returns table (area_key text, tier integer, stance text, origin text, since timestamptz, department boolean)
language sql stable security definer set search_path = ''
as $$
  select a.area_key,
         case m.stance when 'first' then m.o::int when 'fewer' then 900 else case when d.mine then 100 else 200 end end,
         m.stance, m.origin, m.created_at, d.mine
    from public.silo_board_areas a
    left join lateral (
      select x.stance, x.origin, x.created_at, x.o from (
        select w.check_key, w.stance, w.origin, w.created_at, least(row_number() over (partition by w.stance order by w.created_at desc, w.id), 99) as o
          from public.silo_today_watch_mutes w
         where w.company_entity_id = p_company and w.created_by = p_user and w.stance <> 'never') x
       where x.check_key = 'area.' || a.area_key) m on true
    cross join lateral (
      select coalesce((select lower(btrim(p.department)) from public.profiles p where p.id = p_user) = any (
        select lower(btrim(y.v)) from public.entities e
          cross join lateral jsonb_array_elements_text(case when jsonb_typeof(e.meta -> 'area_departments' -> a.area_key) = 'array'
            then e.meta -> 'area_departments' -> a.area_key else to_jsonb(a.departments) end) y(v)
         where e.id = p_company), false) as mine) d
   where a.active and (a.company_entity_id is null or a.company_entity_id = p_company)
$$;
revoke all on function public.silo_desk_order(uuid, uuid) from public, anon, authenticated;
grant execute on function public.silo_desk_order(uuid, uuid) to service_role;

-- The same, for whoever is asking, with what they may open.
create or replace function public.silo_desk_areas()
returns table (area_key text, tier integer, stance text, origin text, since timestamptz, department boolean, open boolean)
language sql stable security definer set search_path = ''
as $$
  select o.area_key, o.tier, o.stance, o.origin, o.since, o.department, public.silo_area_open(o.area_key)
    from public.silo_desk_order(public.active_company_id(), auth.uid()) o
   where auth.uid() is not null
$$;
revoke all on function public.silo_desk_areas() from public, anon;
grant execute on function public.silo_desk_areas() to authenticated, service_role;

-- Say it, or accept it. Their own rows under their own policy; null takes it back.
create or replace function public.silo_today_prefer(p_area text, p_stance text, p_origin text default 'said')
returns void
language plpgsql security invoker set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.active_company_id() is null then raise exception 'No active workspace' using errcode = '42501'; end if;
  if p_stance is not null and p_stance not in ('first', 'fewer') then raise exception 'Not a choice' using errcode = '22023'; end if;
  if not exists (select 1 from public.silo_board_areas a where a.area_key = p_area and a.active) then raise exception 'No such area' using errcode = '22023'; end if;
  delete from public.silo_today_watch_mutes
   where company_entity_id = public.active_company_id() and created_by = auth.uid() and check_key = 'area.' || p_area;
  if p_stance is null then return; end if;
  insert into public.silo_today_watch_mutes (company_entity_id, created_by, check_key, until, stance, origin)
  values (public.active_company_id(), auth.uid(), 'area.' || p_area, 'infinity', p_stance, p_origin);
  -- Suggested once: taking the choice back later does not bring it up again.
  if p_origin = 'accepted' then
    insert into public.silo_today_watch_mutes (company_entity_id, created_by, check_key, until, origin)
    values (public.active_company_id(), auth.uid(), 'suggest.' || p_stance || '.' || p_area, 'infinity', 'accepted')
    on conflict do nothing;
  end if;
end $$;
revoke all on function public.silo_today_prefer(text, text, text) from public, anon;
grant execute on function public.silo_today_prefer(text, text, text) to authenticated;

-- ── 3. A paused watch is paused everywhere ──────────────────────────────
-- Pausing the page's check pauses the background one that answers for it.
create or replace function public.silo_check_paused(p_company uuid, p_user uuid, p_check text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.silo_today_watch_mutes w
     where w.company_entity_id = p_company and w.created_by = p_user and w.stance = 'never' and w.until > now()
       and (w.check_key = p_check
            or exists (select 1 from public.silo_today_checks c where c.check_key = p_check and jsonb_typeof(c.keep_rule -> 'covers') = 'array'
                        and (c.keep_rule -> 'covers') ? w.check_key)))
$$;
revoke all on function public.silo_check_paused(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.silo_check_paused(uuid, uuid, text) to service_role;

create or replace function public.silo_checks_paused()
returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(c.check_key), '{}') from public.silo_background_checks(public.active_company_id()) c
   where public.silo_check_paused(public.active_company_id(), auth.uid(), c.check_key)
$$;
revoke all on function public.silo_checks_paused() from public, anon;
grant execute on function public.silo_checks_paused() to authenticated;

-- Same body as 20261224010000 plus the pause.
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
  -- A paused check is neither unread nor about to be read.
  update public.silo_check_runs x
     set outcome = 'stopped', error = null, access_mark = public.silo_access_mark(x.company_entity_id, x.user_id)
   where x.token is null and public.silo_check_paused(x.company_entity_id, x.user_id, x.check_key)
     and (x.outcome = 'error' or (x.outcome is null and x.ok_at is null)
          or x.access_mark is distinct from public.silo_access_mark(x.company_entity_id, x.user_id));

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
       and not public.silo_check_paused(x.company_entity_id, x.user_id, x.check_key)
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

-- Same body as 20261224010000 plus the area's own gate, asked as the person.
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
  v_area text;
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
  select c.query, c.area_key into v_sql, v_area from public.silo_background_checks(v_run.company_entity_id) c where c.check_key = v_run.check_key;
  if v_sql is null then raise exception 'No such check' using errcode = '22023'; end if;
  v_sql := replace(v_sql, '{{company}}', quote_literal(v_run.company_entity_id::text) || '::uuid');
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_run.user_id, 'role', 'authenticated', 'silo_delegate', v_grant)::text, true);
  perform set_config('role', 'authenticated', true);
  -- An area they may not open is not read for them.
  if not public.silo_area_open(v_area) then raise exception 'Access was stopped' using errcode = '42501'; end if;
  v_rows := public.chat_run_readonly_query(v_sql, 0);
  select coalesce(json_agg(k.capability), '[]'::json) into v_ok
    from public.silo_operation_catalog('canvas') k where k.allowed;
  return json_build_object('rows', v_rows, 'allowed', v_ok);
end $$;

-- Stopped is not broken: nothing is said to be unread.
create or replace function public.silo_check_release(p_run uuid, p_token uuid, p_error text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  update public.silo_check_runs
     set token = null, access_mark = case when p_error = 'stopped' then public.silo_access_mark(company_entity_id, user_id) else access_mark end,
         outcome = case when p_error = 'stopped' then 'stopped' else 'error' end, error = left(coalesce(p_error, 'failed'), 300), next_at = now() + interval '30 minutes'
   where id = p_run and token = p_token
$$;

-- ── 4. Related facts are one item ───────────────────────────────────────
-- A check may add: joins, the clause that stands beside another fact; adds,
-- its amount is on top of the others' and not the same money; leads, it is
-- the one to settle first.

-- Same body as 20261224020000 plus those three.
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
    -- What a sentence about it may quote. A digest: nothing here is shown.
    'basis', md5(h ->> 'basis'),
    'joins', left(nullif(btrim(h ->> 'joins'), ''), 160),
    'adds', case when h ->> 'adds' = 'true' then true end,
    'leads', case when h ->> 'leads' = 'true' then true end,
    'done_headline', left(h ->> 'done_headline', 300),
    'open_href', case when h ->> 'open_href' ~ '^/v[23]/[A-Za-z0-9_./?=&-]+$' then h ->> 'open_href' end,
    'as_of', h ->> 'as_of',
    -- Today's own pictures are drawn from the rows themselves.
    'rows', case when jsonb_typeof(h -> 'picture') is distinct from 'object' then
      (select jsonb_agg(x.r - array['headline', 'why', 'forecast', 'records', 'steps', 'facts', 'done_headline', 'basis', 'joins', 'adds', 'leads'] order by x.o)
         from jsonb_array_elements(p_rows) with ordinality x(r, o) where x.o <= 40) end))
    from (select p_rows -> 0 as h) z
$$;

-- Who speaks for an item, what is at stake in all of it, and why.
create or replace function public.silo_finding_voice(p_sources jsonb)
returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('lead', l.k, 'said', l.v,
    'stake', case when coalesce(o.extra, 0) > 0 and l.v ->> 'adds' = 'true' then (l.v ->> 'stake')::numeric + o.extra else (l.v ->> 'stake')::numeric end,
    'why', left(nullif(concat_ws(' ', l.v ->> 'why', o.words), ''), 400))
    from (select e.k, e.v from jsonb_each(p_sources) e(k, v)
           order by coalesce((e.v ->> 'leads')::boolean, false) desc, (e.v ->> 'stake')::numeric desc nulls last, e.k limit 1) l
    cross join lateral (select sum((e.v ->> 'stake')::numeric) filter (where e.v ->> 'adds' = 'true') as extra,
                               string_agg(e.v ->> 'joins', ' ' order by e.k) as words
                          from jsonb_each(p_sources) e(k, v) where e.k <> l.k) o
$$;
revoke all on function public.silo_finding_voice(jsonb) from public, anon, authenticated;
grant execute on function public.silo_finding_voice(jsonb) to service_role;

-- What pressing each step would do: to which record, and with what filled in.
-- Wording is not part of it: an email or a task is read, and can be rewritten,
-- before it goes, and the day a task falls due moves every night.
create or replace function public.silo_finding_acts(p_steps jsonb)
returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('c', s.s -> 'capability', 'r', s.s -> 'record',
           'f', case when jsonb_typeof(s.s -> 'fields') = 'object' then (s.s -> 'fields') - array['due_date', 'title', 'subject', 'body'] end)) order by s.o), '[]'::jsonb)
    from jsonb_array_elements(case when jsonb_typeof(p_steps) = 'array' then p_steps else '[]'::jsonb end) with ordinality s(s, o)
$$;
revoke all on function public.silo_finding_acts(jsonb) from public, anon;
grant execute on function public.silo_finding_acts(jsonb) to authenticated, service_role;

-- Same body as 20261224020000; one voice per item, and nothing from a paused check.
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
  v_voice jsonb;
  v_paused text[];
  v_stake numeric;
  v_level integer;
  v_worse boolean;
  v_changed boolean;
  v_open boolean;
  v_eyes boolean;
  v_stale boolean;
  v_fresh boolean;
  v_redo boolean;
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

  select coalesce(array_agg(c.check_key), '{}') into v_paused from public.silo_background_checks(v_run.company_entity_id) c
   where c.check_key <> v_run.check_key and public.silo_check_paused(v_run.company_entity_id, v_run.user_id, c.check_key);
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
    v_sources := case when v_eyes or f.status in ('resolved', 'withdrawn') then '{}'::jsonb else f.sources - v_paused end || jsonb_build_object(v_chk.check_key, p);
    v_voice := public.silo_finding_voice(v_sources);
    v_lead := v_voice ->> 'lead'; v_l := v_voice -> 'said';
    v_stake := (v_voice ->> 'stake')::numeric;
    v_level := (select max((v ->> 'level')::int) from jsonb_each(v_sources) e(k, v));
    -- The first read after they acted is the new starting point, not news.
    v_worse := not f.rebase and not v_eyes and public.silo_finding_worse(f.base_stake, v_stake, f.base_level, v_level, v_chk.keep_rule);
    v_changed := not v_eyes and coalesce(v_chk.keep_rule ->> 'refresh', 'watch') = 'watch'
                 and (f.sources -> v_chk.check_key ->> 'watch') is distinct from (p ->> 'watch');
    v_open := f.status in ('resolved', 'withdrawn') or v_worse
              or (f.status = 'waiting' and v_changed and not f.rebase);
    -- Something the kept sentence may have quoted moved. Not news, and a review
    -- the person has open still stands: only the words are written again.
    v_stale := (f.sources -> v_chk.check_key ->> 'basis') is distinct from (p ->> 'basis');
    -- What a press would do is not what it was: a review open on it is out of date.
    v_redo := (f.sources ? v_chk.check_key)
              and public.silo_finding_acts(f.sources -> v_chk.check_key -> 'steps') is distinct from public.silo_finding_acts(p -> 'steps');
    v_fresh := v_open or v_changed or v_worse or v_eyes or v_redo;

    update public.silo_findings x set
      sources = v_sources, lead_check = v_lead, area_key = v_chk.area_key,
      headline = v_l ->> 'headline',
      stake_usd = v_stake, level = v_level, watch = v_l ->> 'watch', records = v_l -> 'records', done_headline = v_l ->> 'done_headline',
      allowed = coalesce(p_allowed, '{}'), access_mark = v_mark, read_at = now(),
      version = x.version + case when v_fresh then 1 else 0 end,
      -- What the look said stands while the facts it was about stand.
      looked_version = case when v_stale then least(x.looked_version, x.version - 1) else x.looked_version end,
      why = case when v_fresh or v_stale or x.looked_version < x.version then v_voice ->> 'why' else x.why end,
      steps = case when v_fresh or v_stale or x.looked_version < x.version then public.silo_finding_steps(v_sources, v_lead) else x.steps end,
      look_tries = case when v_fresh or v_stale then 0 else x.look_tries end,
      evidence = case when v_eyes then '[]'::jsonb else x.evidence end,
      look_token = case when v_eyes or v_stale then null else x.look_token end,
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
      v_voice := public.silo_finding_voice(v_sources);
      v_lead := v_voice ->> 'lead'; v_l := v_voice -> 'said';
      update public.silo_findings set sources = v_sources, lead_check = v_lead, headline = v_l ->> 'headline', why = v_voice ->> 'why',
             stake_usd = (v_voice ->> 'stake')::numeric, base_stake = (v_voice ->> 'stake')::numeric, watch = v_l ->> 'watch',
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

-- ── 5. The bar ──────────────────────────────────────────────────────────
-- What may lead a page: a step on a named record, and an amount the company
-- thinks worth raising. An item with no amount stands on its record and step.
create or replace function public.silo_finding_clears(p_steps jsonb, p_stake numeric, p_minimum numeric)
returns boolean
language sql immutable set search_path = ''
as $$
  select exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_steps) = 'array' then p_steps else '[]'::jsonb end) s(s)
                  where nullif(btrim(s.s -> 'record' ->> 'key'), '') is not null and nullif(btrim(s.s ->> 'label'), '') is not null)
     and (p_stake is null or p_stake >= coalesce(p_minimum, 0))
$$;
revoke all on function public.silo_finding_clears(jsonb, numeric, numeric) from public, anon;
grant execute on function public.silo_finding_clears(jsonb, numeric, numeric) to authenticated, service_role;

create or replace function public.silo_minimum_usd(p_company uuid)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select coalesce((select case when e.meta ->> 'silo_minimum_usd' ~ '^[0-9]{1,7}(\.[0-9]+)?$' then (e.meta ->> 'silo_minimum_usd')::numeric end
                     from public.entities e where e.id = p_company), 250)
$$;
revoke all on function public.silo_minimum_usd(uuid) from public, anon, authenticated;
grant execute on function public.silo_minimum_usd(uuid) to service_role;

-- ── 6. Looks: 15 for one person does not come out of another's ──────────
-- entities.meta.today_background_per_person_day. Unset, a company has only the
-- cap it had. Counted like the company's: looks done, looks under way, and
-- looks at findings, on the company's own day.
create or replace function public.silo_bg_person_used(p_company uuid, p_user uuid)
returns integer
language sql stable security definer set search_path = public, pg_temp
as $$
  select (select count(*)::int from public.silo_bg_work w
           where w.company_entity_id = p_company and w.user_id = p_user
             and (w.created_at at time zone public.silo_company_timezone(p_company))::date = (now() at time zone public.silo_company_timezone(p_company))::date)
       + (select count(*)::int from public.silo_bg_events e, unnest(e.claimed_for) cf(grant_id)
            join public.silo_delegate_grants g on g.id = cf.grant_id and g.user_id = p_user
           where e.company_entity_id = p_company and e.status = 'claimed' and e.claimed_at >= now() - interval '15 minutes'
             and not exists (select 1 from public.silo_bg_work w where w.grant_id = cf.grant_id and w.event_id = e.id)
             and public.silo_delegate_grant_live(cf.grant_id))
       + (select coalesce(sum(f.looks_today), 0)::int from public.silo_findings f
           where f.company_entity_id = p_company and f.user_id = p_user
             and (f.look_at at time zone public.silo_company_timezone(p_company))::date = (now() at time zone public.silo_company_timezone(p_company))::date)
$$;
create or replace function public.silo_bg_person_cap(p_company uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when e.meta ->> 'today_background_per_person_day' ~ '^[0-9]{1,3}$' then (e.meta ->> 'today_background_per_person_day')::int end
    from public.entities e where e.id = p_company
$$;
create or replace function public.silo_bg_person_left(p_company uuid, p_user uuid)
returns integer
language sql stable security definer set search_path = public, pg_temp
as $$
  select case when public.silo_bg_person_cap(p_company) is null then 1000 else public.silo_bg_person_cap(p_company) - public.silo_bg_person_used(p_company, p_user) end
$$;
do $$ declare s text; begin
  foreach s in array array['silo_bg_person_used(uuid, uuid)', 'silo_bg_person_cap(uuid)', 'silo_bg_person_left(uuid, uuid)'] loop
    execute 'revoke all on function public.' || s || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || s || ' to service_role';
  end loop;
end $$;

-- Same body as 20261217040000 plus each person's own cap.
create or replace function public.silo_bg_claim(p_limit integer default 3)
returns table (event_id uuid, company_entity_id uuid, source_key text, table_name text, record_kind text, area_key text,
               label text, watched text[], record_id uuid, grant_id uuid, user_id uuid, tools text[])
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  v_max integer := greatest(1, least(coalesce(p_limit, 3), 10));
  v_taken integer := 0;
  v_left integer;
  v_for uuid[];
  v_wait boolean;
begin
  for r in
    select e.id, e.company_entity_id
      from public.silo_bg_events e
     where (e.status = 'new' or (e.status = 'claimed' and e.claimed_at < now() - interval '15 minutes'))
       and e.claims < 3
       and public.silo_bg_budget_left(e.company_entity_id) > 0
     order by e.created_at, e.seq
     for update skip locked
  loop
    exit when v_taken >= v_max;
    -- Another tick is counting this workspace: leave it to that one.
    if not pg_try_advisory_xact_lock(hashtextextended('silo_bg_claim:' || r.company_entity_id, 0)) then continue; end if;
    v_left := public.silo_bg_budget_left(r.company_entity_id);
    if v_left <= 0 then continue; end if;
    select coalesce(array_agg(x.id order by x.created_at, x.id), '{}') into v_for
      from (select g.id, g.created_at from public.silo_delegate_grants g
             where g.company_entity_id = r.company_entity_id and public.silo_delegate_grant_live(g.id)
               and not exists (select 1 from public.silo_bg_work w where w.grant_id = g.id and w.event_id = r.id)
               and public.silo_bg_person_left(r.company_entity_id, g.user_id) > 0
             order by g.created_at, g.id
             limit v_left) x;
    if cardinality(v_for) = 0 then
      -- Owed to someone who has had their looks for today: it waits for them.
      select exists (select 1 from public.silo_delegate_grants g
                      where g.company_entity_id = r.company_entity_id and public.silo_delegate_grant_live(g.id)
                        and not exists (select 1 from public.silo_bg_work w where w.grant_id = g.id and w.event_id = r.id)) into v_wait;
      if v_wait then continue; end if;
      update public.silo_bg_events e set status = 'done' where e.id = r.id;
      continue;
    end if;
    update public.silo_bg_events e
       set status = 'claimed', claimed_at = now(), claims = e.claims + 1, claimed_for = v_for
     where e.id = r.id;
    v_taken := v_taken + 1;
    return query
      select e.id, e.company_entity_id, e.source_key, s.table_name, s.record_kind, s.area_key, s.label, s.watched,
             e.record_id, g.id, g.user_id, g.tools
        from public.silo_bg_events e
        join public.silo_bg_sources s on s.source_key = e.source_key
        join public.silo_delegate_grants g on g.id = any (v_for)
       where e.id = r.id
       order by g.created_at, g.id;
  end loop;
end $$;

create or replace function public.silo_finding_claim()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  f public.silo_findings;
  v_g public.silo_delegate_grants;
  v_tz text;
  v_options jsonb;
begin
  -- What each person would see first is looked at first; what would not reach
  -- their page is not looked at. One item whose records keep moving takes at
  -- most four looks a day.
  for r in
    select x.id, x.company_entity_id, x.user_id
      from public.silo_findings x
      left join lateral (select o.tier from public.silo_desk_order(x.company_entity_id, x.user_id) o where o.area_key = x.area_key) t on true
     where x.status = 'open' and x.looked_version < x.version and x.look_tries < 3
       and (x.look_token is null or x.look_at < now() - interval '5 minutes')
       and (x.looks_today < 4 or (x.look_at at time zone public.silo_company_timezone(x.company_entity_id))::date
              < (now() at time zone public.silo_company_timezone(x.company_entity_id))::date)
       and public.silo_findings_grant(x.company_entity_id, x.user_id) is not null
       and x.access_mark is not distinct from public.silo_access_mark(x.company_entity_id, x.user_id)
       and public.silo_finding_clears(x.steps, x.stake_usd, public.silo_minimum_usd(x.company_entity_id))
       and exists (select 1 from jsonb_object_keys(x.sources) k(k) where not public.silo_check_paused(x.company_entity_id, x.user_id, k.k))
       and public.silo_bg_budget_left(x.company_entity_id) > 0
       and public.silo_bg_person_left(x.company_entity_id, x.user_id) > 0
     order by coalesce(t.tier, 200), x.stake_usd desc nulls last, x.moved_at
  loop
    -- Counted under the lock the other kind of look takes: two ticks cannot
    -- both spend the last one.
    if not pg_try_advisory_xact_lock(hashtextextended('silo_bg_claim:' || r.company_entity_id, 0)) then continue; end if;
    if public.silo_bg_budget_left(r.company_entity_id) <= 0 or public.silo_bg_person_left(r.company_entity_id, r.user_id) <= 0 then continue; end if;
    select x.* into f from public.silo_findings x
     where x.id = r.id and x.status = 'open' and x.looked_version < x.version and (x.look_token is null or x.look_at < now() - interval '5 minutes')
     for update skip locked;
    exit when found;
  end loop;
  if f.id is null then return null; end if;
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

-- ── 7. What they did, and the suggestion it may earn ────────────────────
alter table public.silo_findings add column if not exists acted_days date[] not null default '{}';
alter table public.silo_findings add column if not exists aside_days date[] not null default '{}';

-- Same bodies as 20261224010000 plus the day it happened.
create or replace function public.silo_finding_set_aside(p_id uuid, p_version integer, p_until timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = public, pg_temp
as $$
declare f public.silo_findings; v_day date := (now() at time zone public.silo_company_timezone(public.active_company_id()))::date;
begin
  f := public.silo_finding_mine(p_id);
  if f.version <> p_version or f.status <> 'open' then raise exception 'This changed. Look at it again first.' using errcode = '40001'; end if;
  if p_until is not null and (p_until <= now() or p_until > now() + interval '60 days') then
    raise exception 'Choose a day in the next 60 days.' using errcode = '22023';
  end if;
  update public.silo_findings set status = 'snoozed', snooze_until = p_until, base_stake = stake_usd, base_level = level, moved_at = now(),
         aside_days = (array_append(array_remove(aside_days, v_day), v_day))[greatest(1, cardinality(aside_days) - 10):] where id = f.id;
  return p_until;
end $$;

create or replace function public.silo_finding_acted(p_id uuid, p_capability text, p_receipt text, p_waiting_on text default null, p_check_at timestamptz default null)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare f public.silo_findings; v_day date := (now() at time zone public.silo_company_timezone(public.active_company_id()))::date;
begin
  f := public.silo_finding_mine(p_id);
  if f.status = 'resolved' then return; end if;
  update public.silo_findings
     set status = 'waiting', acted_at = clock_timestamp(), rebase = true,
         acted_days = (array_append(array_remove(acted_days, v_day), v_day))[greatest(1, cardinality(acted_days) - 10):], read_back = null, snooze_until = null,
         acted = jsonb_build_object('capability', left(p_capability, 80), 'receipt', left(btrim(coalesce(p_receipt, '')), 300), 'at', clock_timestamp()),
         waiting_on = left(nullif(btrim(p_waiting_on), ''), 120),
         check_at = least(greatest(coalesce(p_check_at, now() + interval '3 days'), now() + interval '1 hour'), now() + interval '60 days')
   where id = f.id;
  update public.silo_check_runs r set next_at = now()
   where r.company_entity_id = f.company_entity_id and r.user_id = f.user_id and f.sources ? r.check_key;
end $$;

-- Everything My responsibilities and the ring need about the person asking.
create or replace function public.silo_today_desk()
returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$
  with z as (select public.active_company_id() as co, auth.uid() as me),
  a as (select d.* from public.silo_desk_areas() d),
  h as (
    -- The same choice about one area on separate days, in the last 30.
    select f.area_key, x.stance, count(distinct x.day)::int as days
      from z join public.silo_findings f on f.company_entity_id = z.co and f.user_id = z.me and public.silo_findings_shown(f.access_mark)
      cross join lateral (select 'first' as stance, unnest(f.acted_days) as day union all select 'fewer', unnest(f.aside_days)) x
     where x.day > (now() at time zone public.silo_company_timezone(z.co))::date - 30
     group by 1, 2 having count(distinct x.day) >= 3)
  select jsonb_build_object(
    'areas', coalesce((select jsonb_agg(jsonb_build_object('area', a.area_key, 'tier', a.tier, 'stance', a.stance, 'origin', a.origin, 'since', a.since, 'department', a.department, 'open', a.open) order by a.tier) from a), '[]'::jsonb),
    'suggest', coalesce((select jsonb_agg(jsonb_build_object('area', h.area_key, 'stance', h.stance, 'days', h.days) order by h.days desc, h.area_key)
        from h join a on a.area_key = h.area_key and a.open and a.stance is null cross join z
       where not exists (select 1 from public.silo_today_watch_mutes w where w.company_entity_id = z.co and w.created_by = z.me and w.check_key = 'suggest.' || h.stance || '.' || h.area_key)
         -- Both at once says nothing about what they want.
         and not exists (select 1 from h o where o.area_key = h.area_key and o.stance <> h.stance)), '[]'::jsonb),
    'used', public.silo_bg_person_used(z.co, z.me), 'per_day', public.silo_bg_person_cap(z.co), 'minimum', public.silo_minimum_usd(z.co))
    from z where z.me is not null and z.co is not null
$$;
revoke all on function public.silo_today_desk() from public, anon;
grant execute on function public.silo_today_desk() to authenticated;

-- ── 8. The list, in the reader's own order ──────────────────────────────
-- place: 1 to 3 leads the page, no more than two of them from one area. The
-- rest is still here, and the page counts it. p_settled: what the page has just
-- read again and found over, so the next one takes its place.
drop function if exists public.silo_findings_list();
create or replace function public.silo_findings_list(p_settled uuid[] default '{}')
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with d as (select * from public.silo_desk_areas()),
  k as (select public.silo_checks_paused() as paused, (public.silo_today_desk() ->> 'minimum')::numeric as minimum),
  x as (
    select f.id, f.issue_key, f.area_key, f.status, f.headline, f.why, f.stake_usd, f.version, f.moved, f.moved_from, f.moved_at,
           f.records, f.steps, f.evidence, f.looked_version = f.version as looked, f.sources -> f.lead_check as source,
           (select coalesce(jsonb_agg(jsonb_build_object('headline', o.v ->> 'headline', 'facts', coalesce(o.v -> 'facts', '[]'::jsonb)) order by o.k), '[]'::jsonb)
              from jsonb_each(f.sources) o(k, v) where o.k <> f.lead_check) as also,
           f.snooze_until, f.acted, f.acted_at, f.waiting_on, f.check_at, f.read_back, f.resolved_at, f.resolved_how, f.done_headline,
           f.found_at, f.read_at, f.first_opened_at,
           public.silo_finding_clears(f.steps, f.stake_usd, k.minimum) as clears,
           -- Asked to see fewer: still counted, and back in line when it gets much worse.
           case when d.stance = 'fewer' and f.moved = 'worse' then 200 else coalesce(d.tier, 200) end as tier,
           coalesce(f.stake_usd, 0) * case when f.opened_version < f.version then 1 when f.moved_at > now() - interval '1 day' then 0.8 else 0.3 end as score
      from public.silo_findings f
      cross join k
      left join d on d.area_key = f.area_key
     where (f.status in ('open', 'snoozed', 'waiting')
        or (f.status = 'resolved' and f.resolved_at >= ((public.silo_business_today() - 1)::timestamp at time zone public.silo_business_timezone())))
       and d.open is not false
       and not (f.status = 'open' and f.id = any (p_settled))
       and exists (select 1 from jsonb_object_keys(f.sources) s(s) where not s.s = any (k.paused))
  ),
  y as (select x.*, x.status = 'open' and x.clears and x.tier < 900 as may,
               row_number() over (partition by x.status = 'open' and x.clears and x.tier < 900, x.area_key order by x.tier, x.score desc, x.moved_at desc, x.id) as in_area from x),
  v as (select y.*, row_number() over (partition by y.may and y.in_area <= 2 order by y.tier, y.score desc, y.moved_at desc, y.id) as o from y)
  select coalesce(jsonb_agg(to_jsonb(v) - array['score', 'o', 'in_area', 'may']
           || jsonb_build_object('place', case when v.may and v.in_area <= 2 and v.o <= 3 then v.o end)
           order by v.tier, v.score desc, v.moved_at desc, v.id), '[]'::jsonb) from v
$$;
revoke all on function public.silo_findings_list(uuid[]) from public, anon;
grant execute on function public.silo_findings_list(uuid[]) to authenticated;

-- ── 9. Read again just before it shows ──────────────────────────────────
-- As the person, through the same reader every report uses: is it still so?
-- An item may stand on several checks, so each one it stands on is read.
create or replace function public.silo_finding_queries(p_id uuid)
returns table (check_key text, query text, said jsonb, allowed text[])
language sql stable security definer set search_path = ''
as $$
  select c.check_key, replace(c.query, '{{company}}', quote_literal(f.company_entity_id::text) || '::uuid'), f.sources -> c.check_key, f.allowed
    from public.silo_findings f
    join lateral public.silo_background_checks(f.company_entity_id) c on f.sources ? c.check_key
   where f.id = p_id and f.user_id = auth.uid() and f.company_entity_id = public.active_company_id() and public.silo_findings_shown(f.access_mark)
$$;
revoke all on function public.silo_finding_queries(uuid) from public, anon;
grant execute on function public.silo_finding_queries(uuid) to authenticated;

-- still: at least one of its checks reports it. same: every one of them says
-- what the item says, and a press would do the same. The new words are not handed back: a headline without
-- its own facts and steps would be about something else.
create or replace function public.silo_findings_still(p_ids uuid[])
returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare f record; q record; v_rows jsonb; v_row jsonb; v_out jsonb := '[]'::jsonb; v_read integer; v_still boolean; v_same boolean;
begin
  for f in select x.id, x.issue_key from public.silo_findings x where x.id = any (p_ids[1:3]) and x.status = 'open' loop
    begin
      v_read := 0; v_still := false; v_same := true;
      for q in select * from public.silo_finding_queries(f.id) loop
        v_rows := public.chat_run_readonly_query(q.query, 0)::jsonb;
        -- A page of a longer answer cannot say what is missing from it.
        if v_rows is null or jsonb_array_length(v_rows) >= 1000 then raise exception 'Not read'; end if;
        select r.r into v_row from jsonb_array_elements(v_rows) with ordinality r(r, o)
         where left(coalesce(nullif(btrim(r.r ->> 'issue'), ''), q.check_key), 200) = f.issue_key order by r.o limit 1;
        v_read := v_read + 1;
        if v_row is null then v_same := false; continue; end if;
        v_still := true;
        v_same := v_same and left(btrim(v_row ->> 'headline'), 300) is not distinct from q.said ->> 'headline'
          and left(v_row ->> 'watch', 500) is not distinct from q.said ->> 'watch'
          and jsonb_strip_nulls(case when jsonb_typeof(v_row -> 'records') = 'array' then v_row -> 'records' else '[]'::jsonb end) is not distinct from q.said -> 'records'
          and public.silo_finding_acts((select jsonb_agg(s.s order by s.o) from jsonb_array_elements(case when jsonb_typeof(v_row -> 'steps') = 'array' then v_row -> 'steps' else '[]'::jsonb end) with ordinality s(s, o)
                where s.s ->> 'capability' = any (q.allowed) and s.o <= 4)) = public.silo_finding_acts(q.said -> 'steps');
      end loop;
      if v_read > 0 then v_out := v_out || jsonb_build_object('id', f.id, 'still', v_still, 'same', v_same); end if;
    exception when others then
      -- Not read is not settled: the item stands with the time it was read.
      null;
    end;
  end loop;
  return v_out;
end $$;
revoke all on function public.silo_findings_still(uuid[]) from public, anon;
grant execute on function public.silo_findings_still(uuid[]) to authenticated;

-- One that moved: the background reads it now instead of at its next turn.
create or replace function public.silo_findings_reread(p_ids uuid[])
returns void
language sql security definer set search_path = public, pg_temp
as $$
  update public.silo_check_runs r set next_at = now()
    from public.silo_findings f
   where f.id = any (p_ids[1:3]) and f.user_id = auth.uid() and f.company_entity_id = public.active_company_id() and public.silo_findings_shown(f.access_mark)
     and r.company_entity_id = f.company_entity_id and r.user_id = f.user_id and f.sources ? r.check_key
     and r.next_at > now() and coalesce(r.started_at, '-infinity') < now() - interval '1 minute'
$$;
revoke all on function public.silo_findings_reread(uuid[]) from public, anon;
grant execute on function public.silo_findings_reread(uuid[]) to authenticated;

-- ── 10. The Billing tab: looks and what they cost, by person and day ────
create or replace function public.silo_background_usage()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_co uuid := public.active_company_id(); v_tz text; v_meta jsonb;
begin
  if not public.is_admin_user() or not exists (select 1 from public.entity_memberships m where m.user_id = auth.uid() and m.entity_id = v_co) then
    raise exception 'Only a workspace admin can see this.' using errcode = '42501';
  end if;
  select e.meta into v_meta from public.entities e where e.id = v_co;
  v_tz := public.silo_company_timezone(v_co);
  return jsonb_build_object('on', public.silo_findings_on(v_co, auth.uid()) or jsonb_typeof(v_meta -> 'silo_findings') = 'array' and jsonb_array_length(v_meta -> 'silo_findings') > 0,
    'per_company', greatest(0, least(coalesce(nullif(v_meta ->> 'today_background_per_day', '')::int, 20), 200)),
    'per_person', public.silo_bg_person_cap(v_co), 'left', public.silo_bg_budget_left(v_co), 'minimum', public.silo_minimum_usd(v_co),
    'today', (now() at time zone v_tz)::date,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('day', u.day, 'who', u.who, 'looks', u.looks, 'charge_micros', u.charge, 'cost_micros', case when public.is_platform_admin() then u.cost end) order by u.day desc, u.looks desc, u.who)
      from (select (r.created_at at time zone v_tz)::date as day, coalesce(nullif(btrim(p.name), ''), p.email, 'Someone who left') as who,
                   count(*)::int as looks, sum(coalesce(r.computed_charge_micros, 0))::bigint as charge, sum(coalesce(r.provider_cost_micros, 0))::bigint as cost
              from public.ai_credit_reservations r left join public.profiles p on p.id = r.user_id
             where r.company_entity_id = v_co and r.created_at >= now() - interval '30 days' and r.source_ref is not null
               and (exists (select 1 from public.silo_findings f where f.company_entity_id = v_co and f.id::text = r.source_ref)
                 or exists (select 1 from public.silo_bg_events e where e.company_entity_id = v_co and e.id::text = r.source_ref))
             group by 1, r.user_id, 2) u), '[]'::jsonb));
end $$;
create or replace function public.silo_today_minimum_set(p_usd numeric)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_co uuid := public.active_company_id();
begin
  if not public.is_admin_user() or not exists (select 1 from public.entity_memberships m where m.user_id = auth.uid() and m.entity_id = v_co) then
    raise exception 'Only a workspace admin can change this.' using errcode = '42501';
  end if;
  if p_usd is null or p_usd < 0 or p_usd > 1000000 then raise exception 'Enter an amount from 0 to 1,000,000.' using errcode = '22023'; end if;
  update public.entities set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('silo_minimum_usd', round(p_usd)) where id = v_co;
end $$;
do $$ declare s text; begin
  foreach s in array array['silo_background_usage()', 'silo_today_minimum_set(numeric)'] loop
    execute 'revoke all on function public.' || s || ' from public, anon';
    execute 'grant execute on function public.' || s || ' to authenticated';
  end loop;
end $$;

-- ── 11. The checks, in words a person can act on ────────────────────────
-- A step may carry do: its name standing alone, for the head of an item.
create or replace function pg_temp.edit_check(p_key text, p_old text, p_new text) returns void language plpgsql as $f$
declare v text;
begin
  select query into v from public.silo_today_checks where check_key = p_key and company_entity_id is null;
  if v is null then raise exception '% is not here', p_key; end if;
  if position(p_new in v) > 0 then return; end if;
  if position(p_old in v) = 0 then raise exception '% has an unexpected shape near: %', p_key, left(p_old, 60); end if;
  update public.silo_today_checks set query = replace(v, p_old, p_new) where check_key = p_key and company_entity_id is null;
end $f$;

-- Entries of one kind, approved and never posted, are one item, and share it
-- with the month that has none.
update public.silo_today_checks set query = $q$
with d as (select (select public.silo_business_today()) as today),
j as (
  select j.id, j.entry_date, coalesce(j.approved_at, j.created_at)::date as approved_on, d.today,
         left(coalesce(nullif(btrim(j.memo), ''), 'Journal entry'), 90) as named,
         btrim(regexp_replace(regexp_replace(lower(coalesce(j.memo, '')), '\y(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\y', '', 'g'), '[^a-z&]+', ' ', 'g')) as base,
         (select sum(l.amount) from public.journal_adjustment_lines l where l.adjustment_id = j.id and l.posting_type = 'Debit') as amount
    from public.journal_adjustments j, d
   where j.company_entity_id = {{company}} and j.status = 'approved' and j.posting_id is null
     and coalesce(j.approved_at, j.created_at)::date <= d.today - 3
),
g as (select j.*, case when length(j.base) >= 4 then left(j.base, 150) else j.id::text end as grp from j where j.amount > 0),
e as (select g.*, (count(*) over (partition by g.grp))::int as n, sum(g.amount) over (partition by g.grp) as total,
             row_number() over (partition by g.grp order by g.entry_date, g.id) as o from g),
t as (select e.*, jsonb_build_object('type', 'journal', 'key', e.named, 'id', e.id) as rec,
             (select string_agg(x.id || ':' || x.amount, ',' order by x.id) from g x where x.grp = e.grp) as ids from e where e.o = 1)
select 'close.entry|' || t.grp as issue, true as leads, true as adds,
       t.named || ' was approved ' || to_char(t.approved_on, 'FMMon FMDD') || ' but never posted'
         || case when t.n = 2 then ', and 1 more like it' when t.n > 2 then ', and ' || (t.n - 1) || ' more like it' else '' end as headline,
       'SILO has no posting for it, so ' || to_char(t.entry_date, 'FMMonth') || ' may be off by $' || to_char(round(t.amount), 'FM999,999,999') || '.' as why,
       to_char(t.entry_date, 'FMMonth') || ' was approved but never posted.' as joins,
       round(t.total) as stake_usd, 'missing from the books' as stake_label, 'fact' as stake_kind,
       jsonb_build_array(
         jsonb_build_object('label', 'Approved', 'value', to_char(t.approved_on, 'FMMon FMDD'), 'kind', 'verified'),
         jsonb_build_object('label', 'For', 'value', to_char(t.entry_date, 'FMMonth YYYY'), 'kind', 'verified'),
         jsonb_build_object('label', 'Posted from SILO', 'value', 'No', 'kind', 'verified'),
         jsonb_build_object('label', 'Entered by hand in QuickBooks', 'value', 'Not checked', 'kind', 'missing')) as facts,
       jsonb_build_object('kind', 'list', 'rows', (select jsonb_agg(jsonb_build_object('label', l.qbo_account_name, 'note', l.posting_type, 'value', '$' || to_char(l.amount, 'FM999,999,990.00')) order by l.line_no)
          from public.journal_adjustment_lines l where l.adjustment_id = t.id and l.line_no <= 6)) as picture,
       '[]'::jsonb as records,
       jsonb_build_array(
         jsonb_build_object('capability', 'post_journal', 'record', t.rec, 'label', 'Post ' || t.named, 'recommended', true),
         jsonb_build_object('capability', 'create_silo_task', 'record', t.rec, 'label', 'Assign someone to finish it', 'do', 'Get ' || t.named || ' posted',
           'fields', jsonb_build_object('title', 'Post or withdraw: ' || t.named, 'due_date', t.today + 1))) as steps,
       t.ids as watch, t.named || ' is settled' as done_headline, '/v2/accounting-month-end.html' as open_href
  from t
 order by t.total desc, t.id
 limit 200
$q$ where check_key = 'close.not_posted' and company_entity_id is null;

do $do$ begin
  perform pg_temp.edit_check('close.missing_recurring', $q$select 'close.missing|' || t.base || '|' || to_char(t.mon, 'YYYY-MM') as issue,$q$,
    $q$select 'close.entry|' || left(t.base, 150) as issue, true as adds, to_char(t.mon, 'FMMonth') || ' has none yet.' as joins,$q$);
  perform pg_temp.edit_check('close.missing_recurring', $q$'missing from ' || to_char(t.mon, 'FMMonth') as stake_label$q$, $q$'missing from the books' as stake_label$q$);
  perform pg_temp.edit_check('close.missing_recurring', $q$'label', 'Draft it from the ' || to_char(t.last_mon, 'FMMonth') || ' entry'$q$,
    $q$'label', 'Draft the ' || to_char(t.mon, 'FMMonth') || ' ' || t.named || ' entry'$q$);

  perform pg_temp.edit_check('close.missing_recurring', $q$ order by t.last_amount desc, t.base$q$, $q$ order by t.last_amount desc, t.base, t.mon$q$);

  -- The largest late order by name, not a count of them.
  perform pg_temp.edit_check('purchasing.late_orders', $q$select a.n || case when a.n = 1 then ' open order is' else ' open orders are' end || ' past the arrival date, with no new one' as headline,$q$,
    $q$select f.po_name || ' is ' || public.silo_day_count(f.late) || ' late with no new date'
         || case when a.n = 2 then ', and 1 more order is late too' when a.n > 2 then ', and ' || (a.n - 1) || ' more orders are late too' else '' end as headline,$q$);
  perform pg_temp.edit_check('purchasing.late_orders', $q$'label', 'Assign someone to get new dates', 'recommended', true,$q$,
    $q$'label', 'Assign someone to get new dates', 'recommended', true, 'do', 'Get a new date for ' || f.po_name,$q$);

  -- The largest bill by name.
  perform pg_temp.edit_check('ap.bill_no_file', $q$       a.n || case when a.n = 1 then ' bill' else ' bills' end || case when a.undated = a.n then ' with no due date' when a.undated > 0 then ' due soon or with no due date' else ' due soon' end
         || case when a.n = 1 then ' has' else ' have' end || ' no invoice attached' as headline,$q$,
    $q$       case when f.vendor = 'No vendor' then 'A ' else f.vendor || '''s ' end || coalesce('$' || to_char(round(f.amount_due), 'FM999,999,990') || ' ', '') || 'bill'
         || case when f.due_date is null then ' with no due date' else ' due ' || to_char(f.due_date, 'FMMon FMDD') end || ' has no invoice'
         || case when a.n = 2 then ', and 1 more bill has none' when a.n > 2 then ', and ' || (a.n - 1) || ' more bills have none' else '' end as headline,$q$);
  perform pg_temp.edit_check('ap.bill_no_file', $q$'fields', jsonb_build_object('title', 'Get the invoice for '$q$,
    $q$'do', 'Get the invoice from ' || case when f.vendor = 'No vendor' then 'the vendor' else f.vendor end,
           'fields', jsonb_build_object('title', 'Get the invoice for '$q$);

  perform pg_temp.edit_check('purchasing.runs_out', $q$        'recommended', not t.mailable,$q$,
    $q$        'recommended', not t.mailable, 'do', case when t.po_name is null then 'Reorder ' || t.product_title else 'Get a firm date for ' || t.po_name end,$q$);
  perform pg_temp.edit_check('marketing.ads_out_of_stock', $q$'label', 'Ask for its ads to be paused', 'recommended', true,$q$,
    $q$'label', 'Ask for its ads to be paused', 'recommended', true, 'do', 'Pause the ads for ' || i.product_title,$q$);
end $do$;

-- The entries now speak through the shared item. Not finished, so not done.
update public.silo_findings set status = 'withdrawn'
 where (issue_key like 'close.missing|%' or issue_key like 'close.not\_posted|%') and status in ('open', 'snoozed', 'waiting');
