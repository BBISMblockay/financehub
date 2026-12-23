-- A column that is blank in one run keeps what an earlier run said it holds.
--
-- save_dashboard tries each query on a second, older window before it saves.
-- silo_api_keep_query() replaced the column profile with the newest run's, so a
-- number that starts later than that window (a cost first recorded last month)
-- came back blank in every row, was profiled as text, and the save was refused
-- with "is not a number".
--
-- Now a column with no values is marked blank, and never overwrites one that
-- had some. Same signatures, same grants, no change to stored rows.

create or replace function public.silo_api_merge_columns(p_was jsonb, p_now jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  -- The newest run says which columns there are and in what order.
  select case when p_now = '[]'::jsonb then p_was else
    (select jsonb_agg(case when n.c ? 'blank' and w.c is not null
                           then w.c || jsonb_build_object('repeated', n.c -> 'repeated')
                           else n.c end order by n.o)
       from jsonb_array_elements(p_now) with ordinality n(c, o)
       left join lateral (
         select x.c from jsonb_array_elements(p_was) x(c)
          where x.c ->> 'name' = n.c ->> 'name' limit 1) w on true) end
$$;
comment on function public.silo_api_merge_columns(jsonb, jsonb) is
  'The columns of a kept query after another run: the newest run''s, except that one blank in every row keeps what an earlier run found in it.';
revoke all on function public.silo_api_merge_columns(jsonb, jsonb)
  from public, anon, authenticated, silo_integration, silo_revoked;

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
         || case when t.type is null then '{"blank": true}'::jsonb else '{}'::jsonb end
         order by n.o), '[]'::jsonb)
    from names n left join typed t on t.k = n.k
$$;
revoke all on function public.silo_api_profile_rows(json)
  from public, anon, authenticated, silo_integration, silo_revoked;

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
     set columns = public.silo_api_merge_columns(k.columns, excluded.columns),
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
revoke all on function public.silo_api_keep_query(text, jsonb, jsonb, json, integer, integer)
  from public, anon, authenticated, silo_integration, silo_revoked;
grant execute on function public.silo_api_keep_query(text, jsonb, jsonb, json, integer, integer) to silo_api_exec;

notify pgrst, 'reload schema';
