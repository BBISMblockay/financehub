-- What a finding says stays true to the records it is about.
--
-- Seen on the first evening in Test Company: a bill approved at 7:34 still read
-- "in review" after the 7:36 check, because the sentence was only written again
-- when the item itself got worse. A check now declares `basis`: the details a
-- sentence about it may quote. When those move the sentence goes and is written
-- again, without the item becoming news.
--
-- Also: the two checks about bills falling due share one item, the missing
-- invoice item says which bills it counts, and a monthly entry is named without
-- the month it was copied from.

-- Same body as 20261224010000 plus `basis`.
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
    'done_headline', left(h ->> 'done_headline', 300),
    'open_href', case when h ->> 'open_href' ~ '^/v[23]/[A-Za-z0-9_./?=&-]+$' then h ->> 'open_href' end,
    'as_of', h ->> 'as_of',
    -- Today's own pictures are drawn from the rows themselves.
    'rows', case when jsonb_typeof(h -> 'picture') is distinct from 'object' then
      (select jsonb_agg(x.r - array['headline', 'why', 'forecast', 'records', 'steps', 'facts', 'done_headline', 'basis'] order by x.o)
         from jsonb_array_elements(p_rows) with ordinality x(r, o) where x.o <= 40) end))
    from (select p_rows -> 0 as h) z
$$;

-- Same body as 20261224010000 plus v_stale.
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
  v_stale boolean;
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
    -- Something the kept sentence may have quoted moved. Not news, and a review
    -- the person has open still stands: only the words are written again.
    v_stale := (f.sources -> v_chk.check_key ->> 'basis') is distinct from (p ->> 'basis');
    v_fresh := v_open or v_changed or v_worse or v_eyes;

    update public.silo_findings x set
      sources = v_sources, lead_check = v_lead, area_key = v_chk.area_key,
      headline = v_l ->> 'headline',
      stake_usd = v_stake, level = v_level, watch = v_l ->> 'watch', records = v_l -> 'records', done_headline = v_l ->> 'done_headline',
      allowed = coalesce(p_allowed, '{}'), access_mark = v_mark, read_at = now(),
      version = x.version + case when v_fresh then 1 else 0 end,
      -- What the look said stands while the facts it was about stand.
      looked_version = case when v_stale then least(x.looked_version, x.version - 1) else x.looked_version end,
      why = case when v_fresh or v_stale or x.looked_version < x.version then v_l ->> 'why' else x.why end,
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

-- Each edit must find its text, or the migration stops.
create or replace function pg_temp.edit_check(p_key text, p_old text, p_new text) returns void language plpgsql as $f$
declare v text;
begin
  select query into v from public.silo_today_checks where check_key = p_key and company_entity_id is null;
  if v is null then raise exception '% is not here', p_key; end if;
  if position(p_new in v) > 0 then return; end if;
  if position(p_old in v) = 0 then raise exception '% has an unexpected shape near: %', p_key, left(p_old, 60); end if;
  update public.silo_today_checks set query = replace(v, p_old, p_new) where check_key = p_key and company_entity_id is null;
end $f$;

do $do$ begin
  -- One item for the bills falling due, whatever is wrong with them.
  perform pg_temp.edit_check('ap.bill_no_file', $q$select a.n || case when a.n = 1 then ' open bill has' else ' open bills have' end || ' no invoice attached' as headline,$q$,
    $q$select 'money.bills_due' as issue,
       a.n || case when a.n = 1 then ' bill' else ' bills' end || case when a.undated = a.n then ' with no due date' when a.undated > 0 then ' due soon or with no due date' else ' due soon' end
         || case when a.n = 1 then ' has' else ' have' end || ' no invoice attached' as headline,
       concat_ws('|', a.n, a.total, (select string_agg(concat_ws(',', b.id, b.workflow_status, b.amount_due, b.due_date), '/' order by b.o) from b where b.o <= 5)) as basis,$q$);
  perform pg_temp.edit_check('ap.bill_no_file', $q$p.amount_due, p.due_date, d.today,$q$, $q$p.amount_due, p.due_date, p.workflow_status, d.today,$q$);
  perform pg_temp.edit_check('ap.bill_no_file', $q$count(*) filter (where due_date < today)::int as past from b$q$, $q$count(*) filter (where due_date < today)::int as past, count(*) filter (where due_date is null)::int as undated from b$q$);

  perform pg_temp.edit_check('money.bills_due', $q$select id, vendor_name, row_number()$q$, $q$select id, vendor_name, amount_due, due_date, workflow_status, row_number()$q$);
  perform pg_temp.edit_check('money.bills_due', $q$       t.n || '|' || round(t.total / 10000) as watch,$q$,
    $q$       t.n || '|' || round(t.total / 10000) as watch,
       concat_ws('|', t.n, t.total, big.day, (select string_agg(concat_ws(',', named.id, named.workflow_status, named.amount_due, named.due_date), '/' order by named.o) from named where named.o <= 2)) as basis,
       'No bills fall due in the next two weeks' as done_headline,$q$);

  perform pg_temp.edit_check('purchasing.late_orders', $q$       'late' as watch,$q$,
    $q$       'late' as watch,
       concat_ws('|', a.n, a.cost, (select string_agg(concat_ws(',', r.po_name, r.status, r.eta, r.factory), '/' order by r.o) from r where r.o <= 5)) as basis,$q$);
  perform pg_temp.edit_check('purchasing.runs_out', $q$       concat_ws('|', t.po_name, t.status, t.eta) as watch,$q$,
    $q$       concat_ws('|', t.po_name, t.status, t.eta) as watch,
       concat_ws('|', t.po_name, t.status, t.eta, t.qty, t.out_on) as basis,$q$);
  -- The week these compare moves each day.
  perform pg_temp.edit_check('marketing.spend_up_return_down', $q$       t.campaign_id as watch,$q$, $q$       t.campaign_id as watch, t.today::text as basis,$q$);

  perform pg_temp.edit_check('marketing.ads_out_of_stock', $q$       'ads' as watch,$q$, $q$       'ads' as watch, a.today::text as basis,$q$);

  -- "Prepaid insurance October 2026" is the prepaid insurance entry.
  perform pg_temp.edit_check('close.missing_recurring', $q$left(btrim(regexp_replace(l.memo, '\s*[—–:-]*\s*[0-9]{4}(-[0-9]{2})?\s*$', '')), 80) as named$q$,
    $q$left(coalesce(nullif(btrim(regexp_replace(regexp_replace(l.memo, '\s*[—–:(-]*\s*\y(' || to_char(l.mon, 'FMMonth') || '|' || to_char(l.mon, 'Mon') || ')\y\.?(,?\s+[0-9]{4})?\)?', '', 'gi'), '\s*[—–:-]*\s*[0-9]{4}(-[0-9]{2})?\s*$', '')), ''), l.memo), 80) as named$q$);
end $do$;

-- The invoice check now speaks through the shared item. Its own old one is not
-- finished, so it must not be reported as done.
update public.silo_findings set status = 'withdrawn' where issue_key = 'ap.bill_no_file' and status in ('open', 'snoozed', 'waiting');
