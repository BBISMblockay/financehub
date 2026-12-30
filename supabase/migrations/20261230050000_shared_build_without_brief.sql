-- A shared build shows its design, never what its owner's reads produced. A
-- brief's sentences are written from those rows and stand in the build's spec,
-- so the workspace gets the brief block without them. Owners read their own
-- row, not this function, and see the brief as before.
create or replace function public.silo_builds_shared(p_id uuid default null)
returns table (id uuid, title text, spec jsonb, schedule jsonb, shared boolean, created_by uuid,
               version integer, updated_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select b.id, b.title,
         case when jsonb_typeof(b.spec -> 'blocks') = 'array' then
           jsonb_set(b.spec, '{blocks}', coalesce((
             select jsonb_agg(case when x.block ->> 'type' = 'brief' then x.block - 'lines' - 'of' else x.block end order by x.n)
               from jsonb_array_elements(b.spec -> 'blocks') with ordinality as x(block, n)), '[]'::jsonb))
         else b.spec end,
         b.schedule, b.shared, b.created_by, b.version, b.updated_at
    from public.silo_builds b
   where b.shared
     and auth.uid() is not null
     and b.company_entity_id = public.active_company_id()
     and b.created_by is distinct from auth.uid()
     and (p_id is null or b.id = p_id)
   order by b.updated_at desc
   limit 200;
$$;
revoke all on function public.silo_builds_shared(uuid) from public, anon;
grant execute on function public.silo_builds_shared(uuid) to authenticated;
