-- Today: an answer asked on Today can be KEPT there (20261215100000).
--
-- Blake, 2026-12-15: "ask silo needs to generate answer and canvas reporting
-- here not go to ask silo"; "It's not about linking to it, it's about bringing
-- generative and actions and data to this page". Mockup signed off:
-- https://claude.ai/artifact/TrXe3oJE974cvrxFNAFQy6
--
-- A question typed on Today is answered by the existing silo-chat engine and
-- drawn in place. "Keep on Today" saves the answer's query as an ordinary
-- PRIVATE saved report (silo_chat_saved_reports, source ask_silo, nothing new
-- there) and adds ONE row here: this person keeps that report on their Today,
-- filed under the area whose tables it read. Today re-runs the saved query as
-- the reader through chat_run_readonly_query, so a kept tile costs no model
-- call and RLS stays the boundary.
--
-- Rows are personal: a person reads, adds and removes only their own, in the
-- active company. Nothing else writes here.

create table if not exists public.silo_today_kept (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  created_by uuid not null default auth.uid(),
  report_id uuid not null references public.silo_chat_saved_reports(id) on delete cascade,
  area_key text,
  title text not null,
  created_at timestamptz not null default now(),
  constraint silo_today_kept_title check (length(btrim(title)) between 1 and 200),
  constraint silo_today_kept_area check (area_key is null or area_key ~ '^[a-z][a-z0-9_]{0,40}$'),
  constraint silo_today_kept_once unique (created_by, report_id)
);

alter table public.silo_today_kept enable row level security;

drop policy if exists silo_today_kept_read on public.silo_today_kept;
create policy silo_today_kept_read on public.silo_today_kept
  for select to authenticated
  using (company_entity_id = public.active_company_id() and created_by = auth.uid());

-- Only a report this person can read (its own RLS decides) may be kept.
drop policy if exists silo_today_kept_add on public.silo_today_kept;
create policy silo_today_kept_add on public.silo_today_kept
  for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and created_by = auth.uid()
    and exists (select 1 from public.silo_chat_saved_reports r
                 where r.id = report_id and r.company_entity_id = public.active_company_id())
    -- at most 24 per person per company. Not serialised: two tabs saving at
    -- once can pass 24 by a row or two, so Today loads EVERY own row, never
    -- just 24, and anything kept can always be taken off.
    and (select count(*) from public.silo_today_kept k
          where k.company_entity_id = public.active_company_id() and k.created_by = auth.uid()) < 24
  );

drop policy if exists silo_today_kept_remove on public.silo_today_kept;
create policy silo_today_kept_remove on public.silo_today_kept
  for delete to authenticated
  using (company_entity_id = public.active_company_id() and created_by = auth.uid());

revoke all on table public.silo_today_kept from anon;
revoke update on table public.silo_today_kept from authenticated;
grant select, insert, delete on table public.silo_today_kept to authenticated;

create index if not exists silo_today_kept_mine on public.silo_today_kept (company_entity_id, created_by, created_at desc);

select public.attach_stamp_company_entity_id_triggers();
