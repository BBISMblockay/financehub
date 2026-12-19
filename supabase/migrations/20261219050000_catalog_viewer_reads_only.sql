-- 20261219050000 -- the operation catalog offers a read-only member reads only.
--
-- The second scenario-bank run (Test Company) offered a VIEWER the task
-- due-date review: rows with no gate read as allowed for every member, and
-- once a review could open after a look-up (#1867) the viewer reached one.
-- A viewer's membership says read-only, so every row that is not a read is
-- now not allowed for them, whatever its gate. RLS on the record is still the
-- boundary; this is what SILO OFFERS. Idempotent: create or replace.

create or replace function public.silo_operation_catalog(p_surface text default 'canvas')
returns table (
  capability text, suite text, label text, verb text, phrases text[], inputs jsonb,
  service_kind text, press text, undo text, catalog_state text, money boolean,
  page_href text, needs_connection boolean, mcp_aliases text[], safeguards text[],
  allowed boolean, runnable boolean)
language plpgsql
stable
security invoker
set search_path = ''
as $fn$
declare
  r record;
  v_ok boolean;
  v_viewer boolean;
begin
  if p_surface not in ('canvas', 'mcp', 'background') then
    raise exception 'unknown surface %', p_surface using errcode = '22023';
  end if;
  for r in
    select c.* from public.silo_action_capabilities c
     where coalesce((c.exposure ->> p_surface)::boolean, false)
     order by c.suite, c.label
  loop
    if v_viewer is null then
      -- A read-only member of the active workspace is offered reads only.
      -- Their own membership row, read as them (INVOKER).
      v_viewer := exists (
        select 1 from public.entity_memberships m
         where m.user_id = auth.uid() and m.entity_id = public.active_company_id()
           and m.role::text = 'viewer');
    end if;
    v_ok := true;
    if r.gate is not null then
      -- The name passed the CHECK (an identifier) and the trigger (a real
      -- zero-argument boolean function), and is quoted again here.
      execute format('select coalesce(public.%I(), false)', r.gate) into v_ok;
    end if;
    capability := r.capability; suite := r.suite; label := r.label; verb := r.verb;
    phrases := r.phrases; inputs := r.inputs; service_kind := r.service_kind; press := r.press;
    undo := r.undo; catalog_state := r.catalog_state; money := r.money; page_href := r.page_href;
    needs_connection := r.needs_connection; mcp_aliases := r.mcp_aliases; safeguards := r.safeguards;
    allowed := coalesce(v_ok, false) and not (v_viewer and r.service_kind <> 'read');
    -- Runs from the canvas today: a live card, an in-place handler or a read,
    -- nothing owed, and the caller passes the gate. Everything else opens its page.
    -- A read is run where it is asked (Ask SILO / the MCP query tools), so a
    -- 'tool' read counts as runnable on every surface (review of #1850).
    runnable := allowed and cardinality(r.safeguards) = 0
      and ((r.catalog_state = 'card' and r.active) or r.catalog_state = 'canvas' or (r.catalog_state = 'tool' and r.service_kind = 'read'));
    return next;
  end loop;
end
$fn$;

comment on function public.silo_operation_catalog(text) is
  'Every SILO operation offered on a surface (canvas | mcp | background), with whether the caller passes its gate now (allowed) and whether it runs in place today (runnable: a live card or canvas handler, no safeguard owed). INVOKER: gates run as the caller. Read-only. 20261219010000; a read-only (viewer) member is offered reads only, 20261219050000.';
revoke all on function public.silo_operation_catalog(text) from public, anon;
grant execute on function public.silo_operation_catalog(text) to authenticated;
