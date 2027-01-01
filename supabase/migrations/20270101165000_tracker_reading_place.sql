-- Where a scheduled tracker got to in a mailbox.
--
-- A tracker of recent mail read at most a few pages a run of "the last two
-- days", so what was past them was never read. The runner now reads on from
-- where it stopped (supabase/functions/_shared/silo-build-window.mjs) and keeps
-- that place here: the time it has read up to, and the stretches not finished.
--
-- The place and the rows are ONE save (silo_build_store_run_v3): both, or
-- neither. Only the runner reads or writes it. It holds times, the mailbox's
-- own page marks and the ids it knows its pages by, and no mail. Re-runnable.

create table if not exists public.silo_build_reading (
  build_id uuid primary key references public.silo_builds(id) on delete cascade,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  place jsonb not null check (jsonb_typeof(place) = 'object' and octet_length(place::text) <= 200000),
  updated_at timestamptz not null default now()
);
create index if not exists silo_build_reading_company_idx on public.silo_build_reading (company_entity_id);
alter table public.silo_build_reading enable row level security;
revoke all on public.silo_build_reading from public, anon, authenticated;
grant all on public.silo_build_reading to service_role;
comment on table public.silo_build_reading is
  'How far a scheduled tracker has read in its owner''s mailbox: begun by the runner, then written only by silo_build_store_run_v3 with the rows it goes with. No policy on purpose: nobody but the runner reads it.';

-- v2 still decides everything about a run, and goes first: who may call (it
-- refuses any role but the runner's), the version, the notices.
-- This adds the place, only where v2 stored the rows.
create or replace function public.silo_build_store_run_v3(p_build uuid, p_version integer, p_rows jsonb, p_outcome text, p_note text, p_added integer, p_place jsonb)
returns boolean language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
begin
  if p_rows is null or p_place is null then raise exception 'A place is stored with its rows' using errcode = '22023'; end if;
  if public.silo_build_store_run_v2(p_build, p_version, p_rows, p_outcome, p_note, p_added) is not true then return false; end if;
  insert into public.silo_build_reading as r (build_id, company_entity_id, place)
  select b.id, b.company_entity_id, p_place from public.silo_builds b where b.id = p_build
  on conflict (build_id) do update set place = excluded.place, updated_at = now();
  return true;
end;
$function$;
revoke all on function public.silo_build_store_run_v3(uuid, integer, jsonb, text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.silo_build_store_run_v3(uuid, integer, jsonb, text, text, integer, jsonb) to service_role;

select public.attach_stamp_company_entity_id_triggers();
