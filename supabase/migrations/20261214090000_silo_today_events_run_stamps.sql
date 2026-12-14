-- Today, live: a sync's run stamps are not a change.
--
-- 20261214070000 counted an update only where a row's content moved, but
-- ignored just four column names. On production the order sync rewrites
-- `sync_batch_id` and `paid_at_checked_at` on every run, so each batch of 500
-- untouched orders read as "500 orders updated" -- the noise Today exists to
-- remove. The rule is now a pattern on the column NAME, not a list of names,
-- so the next sync's bookkeeping column is covered without a migration:
--   updated_at, synced_at, last_synced_at, last_seen_at, refreshed_at, ...
--   anything ending _checked_at, _synced_at, _seen_at, _refreshed_at,
--     _fetched_at, _ingested_at, _imported_at, _polled_at
--   anything ending batch_id or run_id
-- A value a business reads (status, amounts, shopify_updated_at) still counts.
--
-- 20261214090000.

create or replace function public.silo_today_strip_stamps(p jsonb)
returns jsonb
language sql
immutable
parallel safe
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
    from jsonb_each(p) e
   where e.key !~ '^(updated|synced|last_synced|last_seen|refreshed|fetched)_at$'
     and e.key !~ '_(checked|synced|seen|refreshed|fetched|ingested|imported|polled)_at$'
     and e.key !~ '(^|_)(batch|run)_id$'
$$;

comment on function public.silo_today_strip_stamps(jsonb) is
  'A row as jsonb without the bookkeeping columns a sync rewrites every run (by name pattern), so Today counts only rows whose content moved. 20261214090000.';

revoke all on function public.silo_today_strip_stamps(jsonb) from public;
revoke all on function public.silo_today_strip_stamps(jsonb) from anon;
revoke all on function public.silo_today_strip_stamps(jsonb) from authenticated;

create or replace function public.silo_today_record_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_area text;
  v_person boolean := auth.uid() is not null;
begin
  select s.area_key into v_area
    from public.silo_today_event_sources s
   where s.table_name = tg_table_name and s.active;
  if not found then
    return null;
  end if;
  begin
    if tg_op = 'INSERT' then
      insert into public.silo_today_events (company_entity_id, table_name, area_key, op, row_count, by_person)
      -- PL/pgSQL compiles this per table, so the column resolves on each;
      -- attach only puts it on tables that carry company_entity_id.
      select n.company_entity_id, tg_table_name, v_area, 'insert', count(*)::int, v_person
        from silo_today_new n
       where n.company_entity_id is not null
       group by 1;
    else
      -- Only rows whose content moved; the stamps a sync rewrites every run
      -- (silo_today_strip_stamps) do not count as a change.
      insert into public.silo_today_events (company_entity_id, table_name, area_key, op, row_count, by_person)
      select (c.j ->> 'company_entity_id')::uuid, tg_table_name, v_area, 'update', count(*)::int, v_person
        from (
          select public.silo_today_strip_stamps(to_jsonb(x)) as j from silo_today_new x
          except all
          select public.silo_today_strip_stamps(to_jsonb(y)) from silo_today_old y
        ) c
       where c.j ->> 'company_entity_id' is not null
       group by 1;
    end if;
    -- Three days is enough for "since you last looked"; the table stays small.
    if random() < 0.02 then
      delete from public.silo_today_events where created_at < now() - interval '3 days';
    end if;
  exception when others then
    raise warning 'silo_today_record_event on %: %', tg_table_name, sqlerrm;
  end;
  return null;
end
$$;

revoke all on function public.silo_today_record_event() from public;
revoke all on function public.silo_today_record_event() from anon;
revoke all on function public.silo_today_record_event() from authenticated;
