-- Private, prepare-only Beacon reviews. One scheduler entry handles every
-- owner's opt-in. No generated SQL, model, network, connector, or send path.
create table public.beacon_review_schedules (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null unique references public.beacon_private_trackers(id) on delete cascade,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  cadence text not null check (cadence in ('daily','weekly')),
  weekday integer check (weekday between 1 and 7),
  local_time time not null check (local_time < time '24:00'),
  timezone text not null,
  is_active boolean not null,
  next_due_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((cadence='daily' and weekday is null) or (cadence='weekly' and weekday is not null)),
  check (is_active = (next_due_at is not null)),
  unique (id,company_entity_id,created_by)
);

create index beacon_review_schedules_due on public.beacon_review_schedules(next_due_at,id)
  where is_active;
create index beacon_review_schedules_owner on public.beacon_review_schedules(company_entity_id,created_by);

create table public.beacon_review_runs (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null,
  company_entity_id uuid not null,
  created_by uuid not null,
  scheduled_for timestamptz not null,
  prepared_at timestamptz not null,
  status text not null default 'prepared' check (status='prepared'),
  source_title text not null,
  source_revision timestamptz not null,
  result jsonb not null,
  unique (schedule_id,scheduled_for),
  foreign key (schedule_id,company_entity_id,created_by)
    references public.beacon_review_schedules(id,company_entity_id,created_by) on delete cascade
);

alter table public.beacon_review_schedules enable row level security;
alter table public.beacon_review_runs enable row level security;
revoke all on public.beacon_review_schedules,public.beacon_review_runs from public,anon,authenticated;
grant select on public.beacon_review_schedules,public.beacon_review_runs to authenticated;

-- RLS uses the current user's authorized active workspace. The cron worker
-- has no session; it repeats the same ownership/membership check per source.
create policy beacon_review_schedules_read_own on public.beacon_review_schedules for select to authenticated
  using (created_by=(select auth.uid()) and company_entity_id=(select public.active_company_id())
    and exists (select 1 from public.entity_memberships m
      where m.entity_id=public.beacon_review_schedules.company_entity_id and m.user_id=(select auth.uid())));
create policy beacon_review_runs_read_own on public.beacon_review_runs for select to authenticated
  using (created_by=(select auth.uid()) and company_entity_id=(select public.active_company_id())
    and exists (select 1 from public.entity_memberships m
      where m.entity_id=public.beacon_review_runs.company_entity_id and m.user_id=(select auth.uid())));

create function public.beacon_review_next_due(
  p_after timestamptz, p_cadence text, p_weekday int, p_local_time time, p_timezone text
) returns timestamptz language plpgsql stable set search_path='' as $$
declare
  d date := (p_after at time zone p_timezone)::date;
  candidate timestamptz;
begin
  if p_cadence='weekly' then
    d := d + ((p_weekday - extract(isodow from d)::int + 7) % 7);
  end if;
  candidate := (d + p_local_time) at time zone p_timezone;
  if candidate <= p_after then
    d := d + case when p_cadence='weekly' then 7 else 1 end;
    candidate := (d + p_local_time) at time zone p_timezone;
  end if;
  return candidate;
end
$$;
revoke all on function public.beacon_review_next_due(timestamptz,text,int,time,text) from public,anon,authenticated;

-- Scheduling is the explicit persistent grant for preparing this one private
-- source. Raw table writes are denied, so a browser cannot forge its due time,
-- scoped identity, source pointer, or receipts.
create function public.beacon_review_schedule_save(
  p_source_id uuid, p_cadence text, p_weekday int, p_local_time time, p_timezone text, p_active boolean
) returns public.beacon_review_schedules
language plpgsql security definer set search_path='' as $$
declare
  v_me uuid := auth.uid();
  v_company uuid := public.active_company_id();
  v_row public.beacon_review_schedules;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if v_me is null or v_company is null
    or nullif(auth.jwt()->>'client_id','') is not null
    or not exists (select 1 from public.entity_memberships m
      where m.entity_id=v_company and m.user_id=v_me) then
    raise exception 'No authorized workspace' using errcode='42501';
  end if;
  perform 1 from public.beacon_private_trackers a
    where a.id=p_source_id and a.company_entity_id=v_company and a.created_by=v_me
    for key share;
  if not found then
    raise exception 'No authorized saved source' using errcode='42501';
  end if;
  if p_active is null or p_cadence is null or p_cadence not in ('daily','weekly')
    or (p_cadence='daily' and p_weekday is not null)
    or (p_cadence='weekly' and (p_weekday is null or p_weekday not between 1 and 7))
    or p_local_time is null or p_local_time >= time '24:00'
    or p_timezone is null or length(p_timezone)>100
    or not exists (select 1 from pg_catalog.pg_timezone_names t where t.name=p_timezone) then
    raise exception 'Invalid review cadence, time, or timezone' using errcode='22023';
  end if;
  insert into public.beacon_review_schedules as old
    (source_id,company_entity_id,created_by,cadence,weekday,local_time,timezone,is_active,next_due_at,updated_at)
  values (p_source_id,v_company,v_me,p_cadence,p_weekday,p_local_time,p_timezone,p_active,
    case when p_active then public.beacon_review_next_due(v_now,p_cadence,p_weekday,p_local_time,p_timezone) end,
    v_now)
  on conflict (source_id) do update set
    cadence=excluded.cadence,weekday=excluded.weekday,local_time=excluded.local_time,timezone=excluded.timezone,
    is_active=excluded.is_active,
    next_due_at=case when old.is_active and excluded.is_active and old.cadence=excluded.cadence
      and old.weekday is not distinct from excluded.weekday and old.local_time=excluded.local_time
      and old.timezone=excluded.timezone then old.next_due_at else excluded.next_due_at end,
    updated_at=excluded.updated_at
  where old.company_entity_id=v_company and old.created_by=v_me
  returning * into v_row;
  if not found then raise exception 'No authorized schedule' using errcode='42501'; end if;
  return v_row;
end
$$;
revoke all on function public.beacon_review_schedule_save(uuid,text,int,time,text,boolean) from public,anon,authenticated;
grant execute on function public.beacon_review_schedule_save(uuid,text,int,time,text,boolean) to authenticated;

-- Bounded database-local prep: at most 50 exact private rows per clock tick,
-- max 24 data rows per source. Scope and authority are not inferred by AI.
-- SKIP LOCKED serializes overlapping ticks/saves; the unique receipt is a
-- second safety net. Source and next time commit with the receipt.
create function public.beacon_review_prepare_due(p_now timestamptz)
returns integer language plpgsql security definer set search_path='' as $$
declare
  s public.beacon_review_schedules;
  a public.beacon_private_trackers;
  v_count integer := 0;
  v_total integer;
  v_open jsonb;
begin
  for s in select * from public.beacon_review_schedules
    where is_active and next_due_at <= p_now
    order by next_due_at,id limit 50 for update skip locked
  loop
    -- The owner may switch to another workspace; this schedule still belongs
    -- to the explicitly selected workspace. Revoked membership pauses it.
    perform 1 from public.entity_memberships m
      where m.entity_id=s.company_entity_id and m.user_id=s.created_by for key share;
    if not found then
      update public.beacon_review_schedules set is_active=false,next_due_at=null,updated_at=p_now where id=s.id;
      continue;
    end if;
    select * into a from public.beacon_private_trackers
      where id=s.source_id and company_entity_id=s.company_entity_id and created_by=s.created_by;
    if not found then
      update public.beacon_review_schedules set is_active=false,next_due_at=null,updated_at=p_now where id=s.id;
      continue;
    end if;
    with rows as (
      select ordinal, left(btrim(row->>'item'),140) as item,
        case row->>'status' when 'Done' then 'Done' when 'In progress' then 'In progress' else 'Not started' end as status,
        coalesce(left(row->>'notes',300),'') as notes
      from jsonb_array_elements(a.items) with ordinality as items(row,ordinal)
      where jsonb_typeof(row->'item')='string'
    )
    select count(*)::integer,
      coalesce(jsonb_agg(jsonb_build_object('item',item,'status',status,'notes',notes) order by ordinal)
        filter (where status<>'Done'),'[]'::jsonb)
    into v_total,v_open from rows where item<>'';

    insert into public.beacon_review_runs
      (schedule_id,company_entity_id,created_by,scheduled_for,prepared_at,source_title,source_revision,result)
    values (s.id,s.company_entity_id,s.created_by,s.next_due_at,p_now,a.title,a.updated_at,
      jsonb_build_object('total_items',v_total,'open_items',v_open))
    on conflict (schedule_id,scheduled_for) do nothing;
    if found then v_count := v_count + 1; end if;

    -- Coalesce an outage into one catch-up review, not a batch of obsolete
    -- copies. Keeping last 30 receipts per schedule bounds duplicated data.
    update public.beacon_review_schedules
      set next_due_at=public.beacon_review_next_due(p_now,s.cadence,s.weekday,s.local_time,s.timezone),
          updated_at=p_now where id=s.id;
    delete from public.beacon_review_runs where id in (
      select id from public.beacon_review_runs where schedule_id=s.id
      order by scheduled_for desc offset 30
    );
  end loop;
  return v_count;
end
$$;
revoke all on function public.beacon_review_prepare_due(timestamptz) from public,anon,authenticated;

create function public.beacon_review_tick()
returns void language plpgsql security definer set search_path='' as $$
declare
  v_run uuid := public.silo_cron_run_start('silo_beacon_review_prepare');
  v_count integer;
begin
  if v_run is null then return; end if;
  begin
    v_count := public.beacon_review_prepare_due(pg_catalog.clock_timestamp());
    perform public.silo_cron_run_finish(v_run,case when v_count=0 then 'skipped' else 'ok' end,
      v_count,jsonb_build_object('prepared',v_count));
  exception when others then
    -- Record failure without dumping row data or leaking the grant.
    perform public.silo_cron_run_finish(v_run,'error',0,jsonb_build_object('sqlstate',SQLSTATE));
  end;
end
$$;
revoke all on function public.beacon_review_tick() from public,anon,authenticated;

select public.silo_cron_define(
  'silo_beacon_review_prepare','Prepare due private Beacon exception reviews',
  '2-59/5 * * * *','select public.beacon_review_tick();',20
);
