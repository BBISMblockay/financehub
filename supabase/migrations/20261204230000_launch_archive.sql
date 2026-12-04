-- Removing a launch: archive it, and delete only an empty one.
--
-- The Launch Calendar had NO way to remove a launch at all -- the page's eight
-- confirm() dialogs delete a product line, an initiative, a task, an asset, a
-- link or a comment, and never the launch itself. Blake, 2026-12-04: "launch
-- capabilities need to increase, remove a launch etc".
--
-- Asked whether removing should archive or delete, he chose "Archive, and
-- delete only empty ones". The reason that is the right shape is in the
-- foreign keys. Six child tables CASCADE off launch_calendar.id --
-- launch_product_readiness, launch_channel_items, launch_tasks,
-- launch_assets, launch_system_links, launch_comments -- so a plain DELETE
-- takes a launch's whole working record with it, silently, including other
-- people's comments. Two more (product_tracker, marketing_tests) are ON
-- DELETE SET NULL, and product_samples is NO ACTION, which means a launch
-- with samples attached cannot be deleted at all: 4 of the 132 launches on
-- production are in that state, and the error a member would see today is a
-- raw foreign-key violation.
--
-- A TIMESTAMP, not a status. `launch_calendar.status` records where a launch
-- is in its lifecycle (the values in use are planned, assets_needed, ready)
-- and archiving is orthogonal to that: archiving a launch that was ready does
-- not make it unready, and adding an 'archived' status would have conflated
-- the two for every reader of the column. Same reasoning, and the same shape,
-- as 20260921160000 for customer applications.
--
-- Idempotent, and safe to re-run.

alter table public.launch_calendar
  add column if not exists archived_at timestamptz;
alter table public.launch_calendar
  add column if not exists archived_by uuid references auth.users(id) on delete set null;

comment on column public.launch_calendar.archived_at is
  'When this launch was removed from the calendar: hidden from the Launch Calendar and the Org Calendar, still readable, still measured by launch_actuals_v (archiving is not un-selling), and restorable by clearing this. Orthogonal to `status` on purpose. Null means not archived.';
comment on column public.launch_calendar.archived_by is
  'Who archived it. Stamped by stamp_launch_archived_by() from auth.uid(), never accepted from the client.';

-- Every calendar read is "this company's launches around these dates, not
-- archived", so that is the index.
create index if not exists launch_calendar_live_idx
  on public.launch_calendar (company_entity_id, launch_date)
  where archived_at is null;

-- ── who archived it is stamped here, not sent by the browser ──────────────
-- The page updates launch_calendar directly (its RLS is one ALL policy scoped
-- to active_company_id(), as it was before this migration), so archived_by
-- would otherwise be whatever the client put in the payload.
create or replace function public.stamp_launch_archived_by()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
begin
  if new.archived_at is distinct from old.archived_at then
    new.archived_by := case when new.archived_at is null then null else auth.uid() end;
  end if;
  return new;
end;
$fn$;

drop trigger if exists stamp_launch_archived_by on public.launch_calendar;
create trigger stamp_launch_archived_by
  before update on public.launch_calendar
  for each row execute function public.stamp_launch_archived_by();

-- ── the delete, which refuses anything that is not empty ──────────────────
-- SECURITY DEFINER on purpose, with its own company predicate: the counts
-- have to see EVERY child row, including one whose own company_entity_id has
-- drifted and which the caller's RLS would therefore hide. A count that is
-- zero because a row is invisible is exactly how a cascade fires by surprise.
--
-- "Empty" is counted against every table that references the launch, not only
-- the cascading six: a launch holding a product_tracker row, a marketing test
-- or a product sample is not an empty launch, and the sample FK would refuse
-- the delete anyway with nothing a member could act on.
create or replace function public.delete_launch_if_empty(p_launch_id uuid)
returns json
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_company uuid;
  v_title   text;
  v_counts  jsonb;
  v_total   bigint;
begin
  if p_launch_id is null then
    return json_build_object('ok', false, 'reason', 'not_found');
  end if;

  select company_entity_id, title into v_company, v_title
    from public.launch_calendar
   where id = p_launch_id
     and company_entity_id = public.active_company_id();

  -- Another company's launch, or none: the same answer, so the function says
  -- nothing about whether an id exists elsewhere.
  if v_company is null then
    return json_build_object('ok', false, 'reason', 'not_found');
  end if;

  select jsonb_build_object(
    'products',    (select count(*) from public.launch_product_readiness where launch_id = p_launch_id),
    'initiatives', (select count(*) from public.launch_channel_items      where launch_id = p_launch_id),
    'tasks',       (select count(*) from public.launch_tasks              where launch_id = p_launch_id),
    'assets',      (select count(*) from public.launch_assets             where launch_id = p_launch_id),
    'links',       (select count(*) from public.launch_system_links       where launch_id = p_launch_id),
    'comments',    (select count(*) from public.launch_comments           where launch_id = p_launch_id),
    'catalog',     (select count(*) from public.product_tracker           where launch_id = p_launch_id),
    'tests',       (select count(*) from public.marketing_tests           where launch_id = p_launch_id),
    'samples',     (select count(*) from public.product_samples           where launch_id = p_launch_id)
  ) into v_counts;

  select coalesce(sum((value)::bigint), 0) into v_total
    from jsonb_each_text(v_counts);

  if v_total > 0 then
    return json_build_object('ok', false, 'reason', 'not_empty', 'attached', v_counts);
  end if;

  delete from public.launch_calendar
   where id = p_launch_id
     and company_entity_id = v_company;

  return json_build_object('ok', true, 'deleted', p_launch_id, 'title', v_title);
end;
$fn$;

revoke all on function public.delete_launch_if_empty(uuid) from public;
revoke all on function public.delete_launch_if_empty(uuid) from anon;
grant execute on function public.delete_launch_if_empty(uuid) to authenticated;

-- ── the Org Calendar stops showing an archived launch ─────────────────────
-- Rewritten from the LIVE definition rather than retyped, the same way
-- 20260924130300 did it: calendar_events_v has ten branches, the repo's
-- 20260810120000 text is not the definition production runs, and only three
-- branches read launch_calendar. Replacing those three predicates leaves every
-- other branch exactly as deployed, and a re-run is a no-op because the
-- replaced text is already gone.
--
-- `lc.archived_at is null` on the two LEFT JOIN branches deliberately KEEPS an
-- initiative or a task that belongs to no launch at all: lc.archived_at is
-- null for an unmatched row, which is the same answer as "its launch is not
-- archived".
do $$
declare
  v_def text := pg_get_viewdef('public.calendar_events_v'::regclass, true);
  v_new text := pg_get_viewdef('public.calendar_events_v'::regclass, true);
begin
  v_new := replace(v_new,
    'FROM launch_calendar lc
  WHERE lc.launch_date IS NOT NULL',
    'FROM launch_calendar lc
  WHERE lc.launch_date IS NOT NULL AND lc.archived_at IS NULL');
  v_new := replace(v_new,
    'FROM launch_channel_items ci
     LEFT JOIN launch_calendar lc ON lc.id = ci.launch_id
  WHERE ci.scheduled_date IS NOT NULL',
    'FROM launch_channel_items ci
     LEFT JOIN launch_calendar lc ON lc.id = ci.launch_id
  WHERE ci.scheduled_date IS NOT NULL AND lc.archived_at IS NULL');
  v_new := replace(v_new,
    'FROM launch_tasks t
     LEFT JOIN launch_calendar lc ON lc.id = t.launch_id
  WHERE t.due_date IS NOT NULL',
    'FROM launch_tasks t
     LEFT JOIN launch_calendar lc ON lc.id = t.launch_id
  WHERE lc.archived_at IS NULL AND t.due_date IS NOT NULL');
  if v_new <> v_def then
    execute 'create or replace view public.calendar_events_v with (security_invoker = true) as ' || v_new;
  end if;
end $$;

-- Fail CLOSED. If the deparser renders those branches differently, or the live
-- view has drifted, the replaces above match nothing and the Org Calendar
-- would go on showing archived launches while this migration reported success.
do $$
declare
  v_def text := pg_get_viewdef('public.calendar_events_v'::regclass, true);
  v_hits int;
begin
  select count(*) into v_hits
    from regexp_matches(v_def, 'lc\.archived_at IS NULL', 'g');
  if v_hits <> 3 then
    raise exception 'calendar_events_v names lc.archived_at on % of its 3 launch branches -- its live definition does not match what 20261204230000 expects; fix the view by hand', v_hits;
  end if;
end $$;
