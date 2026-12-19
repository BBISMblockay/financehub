-- 20261219061000 -- the operation catalog does not offer an action the
-- workspace switched off for the caller (silo_operation_switches, by role or
-- department, 20261219060000). Same read as 20261219050000 plus that one
-- condition, so SILO never offers what a card or save would then refuse.
-- Idempotent: create or replace.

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
  v_off text[];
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
    if v_off is null then
      -- What this workspace has switched off for this person (role or
      -- department), read once.
      v_off := coalesce(array(select public.silo_operation_off_for_me()), '{}'::text[]);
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
    allowed := coalesce(v_ok, false) and not (v_viewer and r.service_kind <> 'read')
      and not (r.capability = any(v_off));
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
  'Every SILO operation offered on a surface (canvas | mcp | background), with whether the caller passes its gate now (allowed) and whether it runs in place today (runnable: a live card or canvas handler, no safeguard owed). INVOKER: gates run as the caller. Read-only. 20261219010000; a read-only (viewer) member is offered reads only, 20261219050000; an action the workspace switched off for the caller (silo_operation_switches) is not allowed, 20261219061000.';
revoke all on function public.silo_operation_catalog(text) from public, anon;
grant execute on function public.silo_operation_catalog(text) to authenticated;

-- The MCP connector's list_operations: an action switched off for the
-- connected person is not listed (review of #1870). Same as 20261219010000
-- otherwise. auth.uid() in a connection's call is the person who approved it.
create or replace function public.silo_api_list_operations()
returns table (
  capability text, suite text, label text, verb text, phrases text[],
  press text, catalog_state text, money boolean, page_href text, mcp_aliases text[], safeguards text[])
language sql
stable
security definer
set search_path = ''
as $fn$
  select c.capability, c.suite, c.label, c.verb, c.phrases, c.press, c.catalog_state,
         c.money, c.page_href, c.mcp_aliases, c.safeguards
    from public.silo_action_capabilities c
   cross join lateral (select g.company_entity_id from public.silo_api_grant() g limit 1) g
   where coalesce((c.exposure ->> 'mcp')::boolean, false)
     and not public.silo_operation_switched_off(auth.uid(), g.company_entity_id, c.capability)
   order by c.suite, c.label
$fn$;
comment on function public.silo_api_list_operations() is
  'The SILO MCP connector''s list_operations tool: every operation offered on MCP that is not switched off for the connected person, its verb, who presses it, where it works today and which MCP tools already do it. Needs a live grant, no scope. 20261219010000; switches 20261219061000.';
revoke all on function public.silo_api_list_operations() from public, anon;
grant execute on function public.silo_api_list_operations() to authenticated, silo_integration;
