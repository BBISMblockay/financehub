-- A tracker tells its owner about a new emailed answer on a row it already has.
--
-- A grid that looks for replies writes them in a column of its own on rows
-- that stay. Until now only a row's arrival, or its filled column, was told.
-- The message it came in (`_look.id`) joins the row's key in what has been told:
-- the same message read again is silent, the next one is told, also where it
-- says what an earlier one did. A row told without one (before this, or as a new
-- row) has the message it holds put on record first, untold, so only what comes
-- after it counts. A rule that is not about answers goes by the row alone, as it
-- always did. Same switch as before (entities.meta.tracker_notices).
--
-- And a run that could not search the mailbox for every row stores what it did
-- read ('partial'), as the runner always meant: this refused its rows. Re-runnable.

alter table public.silo_build_told add column if not exists answer text not null default '';
do $$ begin
  if (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.silo_build_told'::regclass and contype = 'p') not like '%answer%' then
    alter table public.silo_build_told drop constraint silo_build_told_pkey;
    alter table public.silo_build_told add constraint silo_build_told_pkey primary key (build_id, row_key, answer);
  end if;
end $$;

create or replace function public.silo_build_notice_rule(p_spec jsonb, p_notify jsonb)
returns jsonb language plpgsql immutable set search_path to '' as $$
declare
  v_grid jsonb; v_cols jsonb; v_col text;
begin
  if p_notify ->> 'when' in ('any', 'never') then return pg_catalog.jsonb_build_object('when', p_notify ->> 'when'); end if;
  select b.v into v_grid from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(p_spec -> 'blocks') = 'array' then p_spec -> 'blocks' else '[]'::jsonb end)
    with ordinality b(v, n) where b.v ->> 'type' = 'grid' and coalesce(b.v ->> 'source', '') <> '' order by b.n limit 1;
  v_cols := case when pg_catalog.jsonb_typeof(v_grid -> 'columns') = 'array' then v_grid -> 'columns' else '[]'::jsonb end;
  select c.v ->> 'name' into v_col from pg_catalog.jsonb_array_elements(v_cols) with ordinality c(v, n)
   where c.v ->> 'name' = p_notify ->> 'column' or coalesce(c.v ->> 'fill', '') <> '' or c.v ->> 'name' = v_grid -> 'replies' ->> 'words'
   order by (c.v ->> 'name' = p_notify ->> 'column') desc nulls last, c.n limit 1;
  if v_col is null then return pg_catalog.jsonb_build_object('when', 'any'); end if;
  return pg_catalog.jsonb_build_object('when', 'value', 'column', v_col);
end $$;
revoke all on function public.silo_build_notice_rule(jsonb, jsonb) from public, anon, authenticated;

create or replace function public.silo_build_store_run_v2(p_build uuid, p_version integer, p_rows jsonb, p_outcome text, p_note text, p_added integer)
returns boolean language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_was record; v_tell boolean; v_rule jsonb; v_col text; v_reply boolean; v_keys text[]; v_answers text[]; v_first text; v_n integer; v_notice uuid;
begin
  -- SECURITY DEFINER changes current_user to the function owner. The SQL
  -- role set by PostgREST (or a direct service-role session) is the caller.
  -- Do not trust a JWT claim to authorize this privileged operation.
  if coalesce(nullif(current_setting('role', true), 'none'), session_user) <> 'service_role' then
    raise exception 'Not the runner' using errcode = '42501';
  end if;
  if p_outcome not in ('ok', 'partial', 'failed', 'skipped') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
  if p_rows is not null and (jsonb_typeof(p_rows) <> 'array' or p_outcome not in ('ok', 'partial')) then
    raise exception 'Only a successful row array may replace the grid' using errcode = '22023';
  end if;
  select * into v_was from public.silo_builds where id = p_build for update;
  if v_was.id is null or (p_rows is not null and v_was.version <> p_version) then return false; end if;
  v_tell := public.silo_company_switch(v_was.company_entity_id, 'tracker_notices');

  update public.silo_builds
     set rows = coalesce(p_rows, rows), last_run_outcome = p_outcome, last_run_note = left(p_note, 300), last_run_added = p_added,
         last_ok_at = case when p_outcome = 'ok' then now() else last_ok_at end,
         last_ok_added = case when p_outcome = 'ok' then p_added else last_ok_added end,
         stuck_since = case when p_outcome = 'ok' then null when p_outcome = 'failed' then coalesce(stuck_since, now()) else stuck_since end
   where id = p_build;

  -- It works again: what said it did not is over.
  if p_outcome = 'ok' and v_was.stuck_since is not null then
    update public.silo_notifications set resolved_at = now()
     where company_entity_id = v_was.company_entity_id and source_table = 'silo_builds' and source_id = p_build
       and kind = 'tracker.stuck' and resolved_at is null;
  end if;
  if not v_tell then return true; end if;

  if p_outcome = 'failed' and v_was.stuck_since is null then
    insert into public.silo_notifications (company_entity_id, kind, title, detail, url, source_table, source_id, target_user_id, severity, event_key)
    values (v_was.company_entity_id, 'tracker.stuck', left(v_was.title, 120) || ' did not finish', left(p_note, 200),
            '/v2/today.html?canvas=beacon&build=' || p_build, 'silo_builds', p_build, v_was.created_by, 'warn', now()::text)
    on conflict do nothing;
  end if;

  if p_rows is null then return true; end if;
  v_rule := public.silo_build_notice_rule(v_was.spec, v_was.notify);
  if v_rule ->> 'when' = 'never' then return true; end if;
  v_col := v_rule ->> 'column';
  -- The column its emailed answers land in: a new answer on a row already
  -- there counts, once, and only as SILO wrote it, never as a person typed it.
  v_reply := v_col is not null and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(v_was.spec -> 'blocks') = 'array' then v_was.spec -> 'blocks' else '[]'::jsonb end) b(v)
    where b.v ->> 'type' = 'grid' and b.v -> 'replies' ->> 'words' = v_col);
  -- A row told without a message on record: the one it held, or came back with,
  -- is taken as told. Where that one is only read again, under this run's id; one
  -- whose id is not known yet waits for the run that reads it, never its words.
  if v_reply then
    with had as (
      select o.r ->> '_key' as k, max(nullif(o.r -> '_look' ->> 'id', '')) as msg, max(case when o.r -> '_ai' ->> v_col = o.r ->> v_col then nullif(btrim(o.r ->> v_col), '') end) as says
        from jsonb_array_elements(case when jsonb_typeof(v_was.rows) = 'array' then v_was.rows else '[]'::jsonb end) o(r) group by 1
    ), has as (
      select x.r ->> '_key' as k, max(nullif(x.r -> '_look' ->> 'id', '')) as msg, max(case when x.r -> '_ai' ->> v_col = x.r ->> v_col then nullif(btrim(x.r ->> v_col), '') end) as says
        from jsonb_array_elements(p_rows) x(r) group by 1
    ), held as (
      select t.row_key as k, case when had.k is null or (had.says is not null and has.says is not null and case when had.msg is null or has.msg is null then had.says = has.says else had.msg = has.msg end)
                                  then case when has.says is not null then has.msg end
                                  when had.says is not null then had.msg end as msg
        from public.silo_build_told t left join had on had.k = t.row_key left join has on has.k = t.row_key
       where t.build_id = p_build and t.answer = '' and not exists (select 1 from public.silo_build_told c where c.build_id = p_build and c.row_key = t.row_key and c.answer <> '')
    )
    insert into public.silo_build_told (build_id, row_key, answer, company_entity_id)
    select p_build, h.k, md5(h.msg), v_was.company_entity_id from held h where h.msg is not null on conflict do nothing;
  end if;
  -- New to the tracker on this run, or filled in on it. One still waiting to
  -- be filled is counted on the run that fills it.
  with before as (
    select o.r ->> '_key' as k, o.r ? '_due' as due, case when v_reply then btrim(coalesce(o.r ->> v_col, '')) end as had,
           nullif(o.r -> '_look' ->> 'id', '') as msg
      from jsonb_array_elements(case when jsonb_typeof(v_was.rows) = 'array' then v_was.rows else '[]'::jsonb end) o(r)
  ), found as (
    select x.r ->> '_key' as k, min(x.n) as n,
           case when v_reply then md5(min(coalesce(nullif(x.r -> '_look' ->> 'id', ''), btrim(coalesce(x.r ->> v_col, ''))))) else '' end as answer,
           min(btrim(coalesce(case when v_col is not null then x.r ->> v_col
             else (select e.value from jsonb_each_text(x.r) e where left(e.key, 1) <> '_' and btrim(coalesce(e.value, '')) <> ''
                    order by array_position(array(select c ->> 'name' from jsonb_array_elements(v_was.spec -> 'blocks') b(v), jsonb_array_elements(case when jsonb_typeof(b.v -> 'columns') = 'array' then b.v -> 'columns' else '[]'::jsonb end) c where b.v ->> 'type' = 'grid'), e.key) nulls last limit 1) end, ''))) as says
      from jsonb_array_elements(p_rows) with ordinality x(r, n)
     where coalesce(x.r ->> '_key', '') <> ''
       and not exists (select 1 from before b where b.k = x.r ->> '_key' and not (v_col is not null and b.due)
             and not (v_reply and case when b.msg is null or nullif(x.r -> '_look' ->> 'id', '') is null
                                       then b.had <> btrim(coalesce(x.r ->> v_col, '')) else b.msg <> x.r -> '_look' ->> 'id' end))
       and (not v_reply or x.r -> '_ai' ->> v_col = x.r ->> v_col)
       and (v_col is null or (not x.r ? '_due' and btrim(coalesce(x.r ->> v_col, '')) not in ('', 'false')))
     group by 1
  ), fresh as (
    select f.* from found f
     where not exists (select 1 from public.silo_build_told t where t.build_id = p_build and t.row_key = f.k and (not v_reply or t.answer = f.answer))
  )
  select count(*)::integer, array_agg(f.k order by f.n), array_agg(f.answer order by f.n), (array_agg(f.says order by f.n))[1] into v_n, v_keys, v_answers, v_first from fresh f;
  if v_n = 0 then return true; end if;

  v_notice := gen_random_uuid();
  insert into public.silo_notifications (id, company_entity_id, kind, title, detail, url, source_table, source_id, target_user_id, severity, event_key)
  values (v_notice, v_was.company_entity_id, 'tracker.found',
          left(v_was.title, 120) || ': ' || v_n || case when v_reply then case when v_n = 1 then ' new reply' else ' new replies' end when v_col is null then ' new' when v_n = 1 then ' needs you' else ' need you' end,
          nullif(left(coalesce(v_first, ''), 140) || case when v_n > 1 and coalesce(v_first, '') <> '' then ', and ' || (v_n - 1) || ' more' else '' end, ''),
          '/v2/today.html?canvas=beacon&build=' || p_build || '&notice=' || v_notice,
          'silo_builds', p_build, v_was.created_by, 'info', v_notice::text);
  insert into public.silo_build_told (build_id, row_key, answer, company_entity_id, notification_id)
  select p_build, k.key, k.answer, v_was.company_entity_id, v_notice from unnest(v_keys, v_answers) k(key, answer);
  return true;
end;
$function$;
revoke all on function public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.silo_build_store_run_v2(uuid, integer, jsonb, text, text, integer) to service_role;
