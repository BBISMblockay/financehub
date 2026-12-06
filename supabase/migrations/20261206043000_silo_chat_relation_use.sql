-- Ask SILO's schema map, per workspace.
--
-- WHY. The cached workspace block carries an index line, with every column
-- name, for every non-hidden relation in the catalog: 421 relations and
-- 135,621 characters on production (2026-12-06). It is the bulk of the
-- 83,511-token cached prefix, and it is written at the 1-hour cache rate the
-- first time a workspace asks in an hour -- about 90c of a 90c question.
--
-- Measured on the 644 logged questions that ran SQL (6 workspaces, 7,606
-- relation uses): only 162 distinct relations have EVER been queried, and
-- the eight ranked cards alone would have covered every relation a question
-- used in just 31% of them. Cards plus the 40 relations that same workspace
-- had used BEFORE that question covered 76%, and 60 covered 82%. So the map
-- does not need to be complete to be useful -- it needs to be the relations
-- this workspace actually works with, plus a way to reach the rest.
--
-- This table is that record, and nothing else reads or writes it. It is NOT
-- a cache of the catalog: it holds counts of use, keyed by company, and the
-- relation names are always resolved against silo_chat_schema_catalog when
-- the prompt is built, so a renamed or dropped relation simply stops being
-- rendered.
--
-- Writes go only through silo_chat_note_relation_use() below, which stamps
-- active_company_id() itself. There is deliberately no insert/update/delete
-- policy for authenticated: a browser that could write this table could make
-- one workspace's map describe another's shape.

create table if not exists public.silo_chat_relation_use (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  relname text not null,
  uses bigint not null default 0,
  first_used_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  primary key (company_entity_id, relname)
);

comment on table public.silo_chat_relation_use is
  'Which database relations each workspace''s Ask SILO questions actually query, and how often. Read when the system prompt is built, to carry only that workspace''s relations in the cached schema index instead of all of them. Written only by silo_chat_note_relation_use().';

create index if not exists silo_chat_relation_use_company_uses_idx
  on public.silo_chat_relation_use (company_entity_id, uses desc, relname);

alter table public.silo_chat_relation_use enable row level security;

drop policy if exists silo_chat_relation_use_select on public.silo_chat_relation_use;
create policy silo_chat_relation_use_select on public.silo_chat_relation_use
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- The only write path. SECURITY DEFINER because the table has no write
-- policy at all; the company comes from active_company_id(), never from the
-- caller, and a name that is not a visible relation in the catalog is
-- dropped rather than stored, so the table cannot be used to park text.
create or replace function public.silo_chat_note_relation_use(p_relnames text[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := public.active_company_id();
  v_count integer := 0;
begin
  if v_company is null or p_relnames is null or array_length(p_relnames, 1) is null then
    return 0;
  end if;

  with wanted as (
    select distinct c.relname
    from unnest(p_relnames) as n(name)
    join public.silo_chat_schema_catalog c
      on c.relname = btrim(n.name)
     and c.is_hidden = false
  ), upserted as (
    insert into public.silo_chat_relation_use as u (company_entity_id, relname, uses)
    select v_company, w.relname, 1 from wanted w
    on conflict (company_entity_id, relname) do update
      set uses = u.uses + 1,
          last_used_at = now()
    returning 1
  )
  select count(*) into v_count from upserted;

  return v_count;
end;
$$;

revoke all on function public.silo_chat_note_relation_use(text[]) from public;
revoke all on function public.silo_chat_note_relation_use(text[]) from anon;
grant execute on function public.silo_chat_note_relation_use(text[]) to authenticated;

-- BACKFILL from what Ask SILO already logged, so no workspace that has been
-- using it starts from an empty map. diagnostics->queries[*]->scope->relations
-- is the parsed relation list of each statement that ran.
insert into public.silo_chat_relation_use (company_entity_id, relname, uses, first_used_at, last_used_at)
select l.company_entity_id,
       c.relname,
       count(*),
       min(l.created_at),
       max(l.created_at)
from public.silo_chat_audit_log l
cross join lateral jsonb_array_elements(coalesce(l.diagnostics->'queries', '[]'::jsonb)) q
cross join lateral jsonb_array_elements_text(coalesce(q->'scope'->'relations', '[]'::jsonb)) rel
join public.silo_chat_schema_catalog c on c.relname = rel and c.is_hidden = false
where l.company_entity_id is not null
group by l.company_entity_id, c.relname
on conflict (company_entity_id, relname) do nothing;

select public.attach_stamp_company_entity_id_triggers();
