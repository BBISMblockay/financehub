-- Personal canvas artifacts, not operational tasks or workflow execution.
create table public.beacon_private_trackers (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 100),
  items jsonb not null default '[]'::jsonb check (
    case when jsonb_typeof(items)='array'
      then jsonb_array_length(items)<=24 and octet_length(items::text)<=50000
      else false end
  ),
  updated_at timestamptz not null default now()
);
create index beacon_private_trackers_owner_updated
  on public.beacon_private_trackers(company_entity_id,created_by,updated_at desc);
alter table public.beacon_private_trackers enable row level security;
revoke all on public.beacon_private_trackers from public, anon, authenticated;
grant select, insert on public.beacon_private_trackers to authenticated;
grant update(title, items) on public.beacon_private_trackers to authenticated;
create policy beacon_trackers_read_own on public.beacon_private_trackers for select to authenticated
  using (created_by=auth.uid() and company_entity_id=(select public.active_company_id()));
create policy beacon_trackers_insert_own on public.beacon_private_trackers for insert to authenticated
  with check (created_by=auth.uid() and company_entity_id=(select public.active_company_id()));
create policy beacon_trackers_update_own on public.beacon_private_trackers for update to authenticated
  using (created_by=auth.uid() and company_entity_id=(select public.active_company_id()))
  with check (created_by=auth.uid() and company_entity_id=(select public.active_company_id()));
create function public.beacon_tracker_touch() returns trigger language plpgsql
set search_path = '' as $$
begin
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;
revoke all on function public.beacon_tracker_touch() from public, anon, authenticated;
create trigger beacon_tracker_touch before update on public.beacon_private_trackers
  for each row execute function public.beacon_tracker_touch();
