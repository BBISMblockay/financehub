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
-- WRITES ARE PROVED, NOT TRUSTED (review cycle 1, #1561). The first version
-- of this migration let any signed-in member call the recorder with any
-- visible relation name. That crossed no company boundary and could store no
-- arbitrary text, but it did let one member inflate a count and so displace
-- the relations their colleagues' questions are built from -- and this file
-- claimed a browser could not write the map. Three things make that claim true
-- instead:
--
--   1. the row must be an Ask SILO request OF THEIR OWN, in the company they
--      are active in (silo_chat_audit_log, matched on request_id + created_by);
--   2. a relation is recorded only if its name actually appears in the SQL
--      THAT REQUEST RAN (queries_run, which stores the statement AS EXECUTED --
--      the slow-shape rewrites only touch date expressions, never relation
--      names, and a report's SQL goes through the same path), so a name can
--      only be recorded by someone who really queried it;
--   3. each request counts ONCE -- silo_chat_relation_use_requests is claimed
--      with an insert, and a second call for the same request records nothing,
--      so a real request_id cannot be replayed to inflate a count.
--
-- That is why it stays callable by `authenticated` rather than moving to the
-- service role: the function is now the thing that checks, and silo-chat has
-- exactly one service-role client (AI credit) on purpose.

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

-- A POLICY IS NOT A PRIVILEGE. Supabase's default privileges may or may not
-- have granted this table to the browser roles, and silo-chat reads it with
-- the CALLER's token through PostgREST -- so without an explicit select grant
-- every read is permission denied, the record reads as empty, and the complete
-- index is sent forever while looking exactly like success. That is the defect
-- class #1532 shipped. Writes are taken away from both roles explicitly as
-- well: RLS already refuses them for want of a policy, and this says so in
-- privileges too.
revoke all on table public.silo_chat_relation_use from anon, authenticated;
grant select on table public.silo_chat_relation_use to authenticated;

create table if not exists public.silo_chat_relation_use_requests (
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  request_id uuid not null,
  recorded_at timestamptz not null default now(),
  primary key (company_entity_id, request_id)
);

comment on table public.silo_chat_relation_use_requests is
  'One row per Ask SILO request whose relations have been counted into silo_chat_relation_use. Exists so a request cannot be counted twice.';

alter table public.silo_chat_relation_use_requests enable row level security;

drop policy if exists silo_chat_relation_use_requests_select on public.silo_chat_relation_use_requests;
create policy silo_chat_relation_use_requests_select on public.silo_chat_relation_use_requests
  for select to authenticated
  using (company_entity_id = public.active_company_id());

revoke all on table public.silo_chat_relation_use_requests from anon, authenticated;
grant select on table public.silo_chat_relation_use_requests to authenticated;

-- The only write path for either table. SECURITY DEFINER because neither has a
-- write policy at all; the company comes from active_company_id(), never from
-- the caller.
drop function if exists public.silo_chat_note_relation_use(text[]);
create or replace function public.silo_chat_note_relation_use(
  p_request_id uuid,
  p_relnames text[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := public.active_company_id();
  v_queries text;
  v_claimed boolean := false;
  v_count integer := 0;
begin
  if v_company is null or p_request_id is null
     or p_relnames is null or array_length(p_relnames, 1) is null then
    return 0;
  end if;

  -- The caller's OWN request, in the company they are active in. The SQL that
  -- request ran is what a relation name has to appear in, so this read is the
  -- evidence and not just an authorisation check.
  select array_to_string(coalesce(l.queries_run, '{}'::text[]), '
')
    into v_queries
  from public.silo_chat_audit_log l
  where l.request_id = p_request_id
    and l.company_entity_id = v_company
    and l.created_by = auth.uid()
  order by l.created_at desc
  limit 1;

  if v_queries is null then
    return 0;   -- no such request of theirs: nothing is recorded
  end if;

  -- Claim the request. A second call for the same one records nothing, so a
  -- real request_id cannot be replayed to inflate a count.
  insert into public.silo_chat_relation_use_requests (company_entity_id, request_id)
  values (v_company, p_request_id)
  on conflict (company_entity_id, request_id) do nothing;
  v_claimed := found;
  if not v_claimed then
    return 0;
  end if;

  with wanted as (
    select distinct c.relname
    from unnest(p_relnames) as n(name)
    join public.silo_chat_schema_catalog c
      on c.relname = btrim(n.name)
     and c.is_hidden = false
    where position(c.relname in v_queries) > 0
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

revoke all on function public.silo_chat_note_relation_use(uuid, text[]) from public;
revoke all on function public.silo_chat_note_relation_use(uuid, text[]) from anon;
grant execute on function public.silo_chat_note_relation_use(uuid, text[]) to authenticated;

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
