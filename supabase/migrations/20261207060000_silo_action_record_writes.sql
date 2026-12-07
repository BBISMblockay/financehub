-- Ask SILO can change SILO itself, on the card it already uses.
--
-- Blake, 2026-12-07, after the first monday.com test: "And for actions chat
-- wants to take for silo actions like mark a po status or task or purchase
-- request etc". Today the chat reads everything and changes nothing, so
-- "move TEST-PILOT-003 to Sent to Factory" is an answer naming a page to open.
--
-- NOTHING HERE IS NEW MACHINERY. 20261206004500 already does this write, in
-- one narrow place: once an OUTSIDE write succeeds, the card offers to change
-- SILO's own record, and `silo_action_apply_follow_up()` runs the update as
-- the CALLER with the table, the column and the value all declared rather than
-- chosen at the call. This migration stands that on its own feet: the same
-- declaration, the same bounds, the same invoker rule, with no outside write
-- in front of it.
--
-- What bounds the write, in order -- the same list as 20261206004500, because
-- it is the same write:
--   * the table is the CAPABILITY's own target_table and the row its
--     target_id, so a declaration cannot reach a record the action does not
--     already name;
--   * table and column must exist in the catalog, and the column must not be
--     one of the protected ones (identity, tenant, audit);
--   * the table must carry company_entity_id, so RLS has something to judge;
--   * every identifier goes through format('%I') after a catalog check, and
--     the VALUE is always bound as a parameter;
--   * SECURITY INVOKER, so the caller's own RLS decides. An RLS-refused UPDATE
--     changes zero rows without erroring, so the ROW COUNT is what is
--     reported -- never the attempt.
--
-- The one thing that is new: WHERE THE OFFERED VALUES COME FROM. A task's
-- stages are the same in every workspace and can be a static list, but a
-- purchase order's steps are COMPANY DATA (`po_status_options`, see
-- 20261125234500) and a static list in a migration would be a second copy of
-- them that drifts. So a declaration may name a table to read them from, with
-- the flags that decide which of its rows are offered -- which is how
-- `ai_settable` keeps approve, close and cancel a person's alone without this
-- file knowing what any of those words mean.

-- ---------------------------------------------------------------------------
-- 1. The declaration
-- ---------------------------------------------------------------------------

alter table public.silo_action_capabilities
  add column if not exists record_write jsonb;

comment on column public.silo_action_capabilities.record_write is
  'What this capability changes on SILO''s OWN record, as data: { ask, column, names:[what a person calls it], find_by, options:[{value,label}] } or { ask, column, options_from:{table,value_column,...} } where the values are company data. No table -- the row is always the capability''s own target_table and the request''s target_id, so this grants no reach the capability did not have. Null means this capability changes nothing in SILO. 20261207060000.';

alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_record_write_shape;
-- A table CHECK cannot contain a subquery, so this validates what a scalar
-- expression can: the object, the question, plain identifiers, and exactly one
-- of the two ways of naming the values. Everything that needs the catalog is
-- checked by the function, at the moment it is used.
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_record_write_shape check (
    record_write is null or (
      jsonb_typeof(record_write) = 'object'
      and length(btrim(coalesce(record_write->>'ask', ''))) between 1 and 120
      -- A plain column name, so what the write quotes is never a fragment of
      -- SQL even before format('%I') gets it.
      and coalesce(record_write->>'column', '') ~ '^[a-z_][a-z0-9_]{0,62}$'
      and (record_write->'find_by' is null
           or coalesce(record_write->>'find_by', '') ~ '^[a-z_][a-z0-9_]{0,62}$')
      -- The words a PERSON calls this record by, so chat can resolve "mark PO
      -- 341 as sent" against the rows rather than against a list in code. Only
      -- the shape is checked here: a check constraint may hold no subquery, so
      -- per-element validation would need one. Nothing is lost -- a name is
      -- only ever COMPARED with a typed word (jsonb containment), never a
      -- column, a table or anything that reaches SQL, which is why `column`
      -- and `find_by` above are patterned and these are not.
      and (record_write->'names' is null
           or (jsonb_typeof(record_write->'names') = 'array'
               and jsonb_array_length(record_write->'names') between 1 and 6))
      -- Exactly one source of values. Both would be two answers to one
      -- question, and neither offers nothing to choose.
      and (
        (jsonb_typeof(record_write->'options') = 'array'
         and jsonb_array_length(record_write->'options') between 1 and 20
         and record_write->'options_from' is null)
        or
        (jsonb_typeof(record_write->'options_from') = 'object'
         and record_write->'options' is null
         and coalesce(record_write#>>'{options_from,table}', '') ~ '^[a-z_][a-z0-9_]{0,62}$'
         and coalesce(record_write#>>'{options_from,value_column}', '') ~ '^[a-z_][a-z0-9_]{0,62}$')
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Who may approve one
-- ---------------------------------------------------------------------------
-- A capability declares the authority its APPROVER must hold, and
-- silo_action_approve refuses an authority it does not recognise rather than
-- waving it through. Payment requests need one, and theirs is the gate that
-- already guards that table -- parameterised, because the approve path judges
-- a named user and company rather than the session.

create or replace function public.silo_action_may_edit_payment_request(
  p_user uuid,
  p_company uuid,
  p_target uuid
) returns boolean
language sql
security definer
set search_path = public
as $$
  -- The same test current_user_can_manage_payment_requests() makes, asked
  -- about a named person in a named workspace. Kept beside it deliberately: if
  -- that gate widens or narrows, this is the one other place to change.
  select exists (
    select 1
      from public.profiles p
      left join public.entity_memberships em
        on em.user_id = p.id and em.entity_id = p_company
     where p.id = p_user
       and p.is_active = true
       and (
         case when em.role is not null
              then em.role in ('owner_admin', 'admin')
              else p.role::text = 'admin'
         end
         or p.department in ('finance', 'admin', 'exec')
       )
  )
  -- And the row has to be one of this workspace's own.
  and (p_target is null or exists (
    select 1 from public.payment_requests r
     where r.id = p_target and r.company_entity_id = p_company
  ));
$$;

comment on function public.silo_action_may_edit_payment_request(uuid, uuid, uuid) is
  'Whether a named person may move a payment request in a named workspace: the same test current_user_can_manage_payment_requests() makes, asked about a user rather than the session, plus the row being that workspace''s own. The approver''s gate for a record_write capability on payment_requests; the write itself is SECURITY INVOKER, so RLS is still the boundary. 20261207060000.';

revoke all on function public.silo_action_may_edit_payment_request(uuid, uuid, uuid) from public, anon;
grant execute on function public.silo_action_may_edit_payment_request(uuid, uuid, uuid) to authenticated;

alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_authority_check;
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_authority_check
    check (authority in ('po_status', 'task_edit', 'local_only', 'payment_request_edit', 'connection_write'));


-- ---------------------------------------------------------------------------
-- 2b. Who may approve a card that calls a connected tool
-- ---------------------------------------------------------------------------
-- A tool card names no SILO record, so there is nothing in SILO to judge. What
-- there is, is the CONNECTION: it belongs to somebody, it is switched on, and
-- the tool was put in its write list by an admin. Approving one is therefore
-- allowed to the person whose connection it is, or to anyone in the workspace
-- where the connection was deliberately shared -- the same boundary
-- silo_mcp_connections_v draws for reading it.
create or replace function public.silo_action_may_call_connection_tool(
  p_user uuid,
  p_company uuid,
  p_connection uuid
) returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.silo_mcp_connections c
     where c.id = p_connection
       and c.company_entity_id = p_company
       and c.enabled
       and (c.owner_user_id = p_user or c.owner_user_id is null)
  );
$$;

comment on function public.silo_action_may_call_connection_tool(uuid, uuid, uuid) is
  'Whether a named person may approve a card that calls a tool on a connected system: the connection is this workspace''s, switched on, and either theirs or one shared with the whole workspace. Which TOOL may be called is the connection''s own write list, checked by the runner. 20261207060000.';

revoke all on function public.silo_action_may_call_connection_tool(uuid, uuid, uuid) from public, anon;
grant execute on function public.silo_action_may_call_connection_tool(uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The write
-- ---------------------------------------------------------------------------

create or replace function public.silo_action_record_write_options(
  p_capability text
) returns table (value text, label text)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_cap public.silo_action_capabilities;
  v_table text;
  v_value_column text;
  v_label_column text;
  v_order_by text;
  v_where text := '';
  v_flag text;
begin
  select * into v_cap from public.silo_action_capabilities
   where capability = p_capability and active;
  if not found or v_cap.record_write is null then
    return;
  end if;

  -- A static list is the declaration itself.
  if v_cap.record_write->'options' is not null then
    return query
      select o->>'value', coalesce(o->>'label', o->>'value')
        from jsonb_array_elements(v_cap.record_write->'options') o
       where coalesce(o->>'value', '') <> '';
    return;
  end if;

  v_table        := v_cap.record_write#>>'{options_from,table}';
  v_value_column := v_cap.record_write#>>'{options_from,value_column}';
  v_label_column := coalesce(v_cap.record_write#>>'{options_from,label_column}', v_value_column);
  v_order_by     := coalesce(v_cap.record_write#>>'{options_from,order_by}', v_value_column);

  -- Every identifier is checked against the catalog before it is quoted, so a
  -- declaration naming something that is not there refuses rather than runs.
  if exists (
    select 1
      from unnest(array[v_value_column, v_label_column, v_order_by, 'company_entity_id']) wanted
     where not exists (
       select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = v_table
          and c.column_name = wanted)
  ) then
    raise exception 'options_unknown: public.% does not publish the columns % names', v_table, p_capability;
  end if;

  -- The flags that decide which rows are offered. Boolean columns only, named
  -- by the declaration, so `ai_settable` keeps approve and cancel a person's
  -- without this function knowing what either word means.
  for v_flag in
    select jsonb_array_elements_text(coalesce(v_cap.record_write#>'{options_from,where_true}', '[]'::jsonb))
  loop
    if v_flag !~ '^[a-z_][a-z0-9_]{0,62}$' or not exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_table
         and c.column_name = v_flag and c.data_type = 'boolean') then
      raise exception 'options_flag_unknown: public.%.% is not a boolean column', v_table, v_flag;
    end if;
    v_where := v_where || format(' and %I is true', v_flag);
  end loop;
  for v_flag in
    select jsonb_array_elements_text(coalesce(v_cap.record_write#>'{options_from,where_false}', '[]'::jsonb))
  loop
    if v_flag !~ '^[a-z_][a-z0-9_]{0,62}$' or not exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_table
         and c.column_name = v_flag and c.data_type = 'boolean') then
      raise exception 'options_flag_unknown: public.%.% is not a boolean column', v_table, v_flag;
    end if;
    v_where := v_where || format(' and coalesce(%I, false) is false', v_flag);
  end loop;

  -- SECURITY INVOKER and company-scoped: a workspace is offered its own steps
  -- and nobody else's, and RLS on that table decides whether it may read them
  -- at all.
  return query execute format(
    'select %I::text, %I::text from public.%I where company_entity_id = active_company_id()%s order by %I',
    v_value_column, v_label_column, v_table, v_where, v_order_by);
end;
$$;

comment on function public.silo_action_record_write_options(text) is
  'The values a record_write capability may be given, for THIS workspace: either the static list the capability declares, or the rows of the SILO table it names, filtered by the boolean flags it names. SECURITY INVOKER and scoped to active_company_id(), so a company''s own steps are what it is offered. 20261207060000.';

revoke all on function public.silo_action_record_write_options(text) from public, anon;
grant execute on function public.silo_action_record_write_options(text) to authenticated;

create or replace function public.silo_action_apply_record_write(
  p_action_id uuid,
  p_value text
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_action public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_changed integer := 0;
  v_done boolean := false;
begin
  -- Read under the caller's own RLS: an action in another workspace is simply
  -- not there.
  select * into v_action from public.silo_action_requests where id = p_action_id;
  if not found then
    raise exception 'action_not_found: that action is not available in this workspace';
  end if;

  -- A card is a proposal until a person presses it, and silo_action_approve is
  -- the only route to `approved`. That function is where the capability's
  -- authority is checked against the APPROVER, which is why this one does not
  -- repeat the check and must not run ahead of it.
  if v_action.status <> 'approved' then
    raise exception 'action_not_approved: SILO changes the record once the card is approved (this one is %)', v_action.status;
  end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = v_action.capability;
  if not found or v_cap.record_write is null then
    raise exception 'no_record_write: % changes nothing in SILO', v_action.capability;
  end if;

  -- THE VALUE THE PERSON APPROVED, and no other. This function is callable by
  -- `authenticated`, so the argument is an assertion and not an instruction:
  -- without this, somebody who approved "move it to Sent to Factory" could
  -- call it again with any OTHER offered step and that step would be written
  -- and settled as done -- an approval for one change spent on a different
  -- one (review cycle 1, 2026-12-07). The card is the record of what was
  -- approved, so the card decides.
  if coalesce(v_action.detail->>'becomes', '') = '' then
    raise exception 'no_approved_value: that card carries no value to write';
  end if;
  if p_value is distinct from v_action.detail->>'becomes' then
    raise exception 'value_not_approved: that card was approved to set %, not %',
      v_action.detail->>'becomes', p_value;
  end if;

  -- And it must STILL be one this workspace is offered. Anything else is a
  -- value nobody declared, whoever asked for it -- and for a purchase order
  -- that is what keeps approve, close and cancel out of reach. Checked as well
  -- as the line above, not instead of it: a step an admin has since taken off
  -- the list must not be written by a card raised before they did.
  if not exists (
    select 1 from public.silo_action_record_write_options(v_action.capability) o
     where o.value = p_value
  ) then
    raise exception 'value_not_offered: % is not one of the values % may set here', p_value, v_action.capability;
  end if;

  if v_action.target_id is null or v_action.target_table is distinct from v_cap.target_table then
    raise exception 'no_target: that action does not point at a SILO record this can change';
  end if;

  v_column := v_cap.record_write->>'column';

  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = v_column
  ) then
    raise exception 'record_write_unknown: public.%.% does not exist', v_cap.target_table, v_column;
  end if;

  -- A column nobody may change this way, whatever a declaration says: who the
  -- row belongs to, which tenant it is in, and the audit trail. The same list
  -- 20261206004500 keeps, and a new protected column is added to both.
  if v_column in ('id', 'company_entity_id', 'created_at', 'created_by', 'created_by_grant_id',
                  'created_via', 'created_by_app', 'is_private', 'updated_at') then
    raise exception 'column_protected: % is not a column SILO offers to change', v_column;
  end if;

  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = 'company_entity_id'
  ) then
    raise exception 'target_not_scoped: public.% carries no company_entity_id', v_cap.target_table;
  end if;

  -- The write. Identifiers are catalog-verified and quoted; the VALUE is
  -- bound, never interpolated.
  execute format(
    'update public.%I set %I = $1%s where id = $2',
    v_cap.target_table,
    v_column,
    case when exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_cap.target_table
         and c.column_name = 'updated_at'
    ) then ', updated_at = now()' else '' end)
  using p_value, v_action.target_id;
  get diagnostics v_changed = row_count;

  -- Zero rows is RLS refusing, which is a real answer and not an error: the
  -- action settles as failed and says so, rather than reporting the attempt.
  -- The settle function is told nothing about the outcome -- it READS the
  -- record -- so the row count here is a check on the same answer and never
  -- the source of it.
  v_done := public.silo_action_settle_record_write(p_action_id);

  return jsonb_build_object(
    'changed', v_done,
    'rows', v_changed,
    'table', v_cap.target_table,
    'column', v_column,
    'value', p_value);
end;
$$;

comment on function public.silo_action_apply_record_write(uuid, text) is
  'Carries out an APPROVED card that changes one of SILO''s own records: the table and column the capability declares, the row the request names, and a value this workspace is offered. SECURITY INVOKER, so RLS decides; an RLS-refused update changes zero rows and the action settles as failed rather than claiming it happened. 20261207060000.';

revoke all on function public.silo_action_apply_record_write(uuid, text) from public, anon;
grant execute on function public.silo_action_apply_record_write(uuid, text) to authenticated;

-- The action's own row is not writable by the browser -- deliberately -- so
-- settling it goes through a definer helper that can touch this action and
-- these keys and nothing else.
--
-- IT IS TOLD NOTHING AT ALL BEYOND WHICH CARD. It takes the action's id and
-- nothing else, because every other argument turned out to be a way of
-- asserting the outcome rather than reporting it:
--
--   * the first version took `p_changed` from its caller, so a client could
--     mark a card done with the purchase order untouched (review cycle 1);
--   * the second read the record, but compared it to a value the CALLER chose,
--     so `settle(id, 'Draft')` on a card approved to set "Sent to Factory"
--     found the untouched Draft, matched it, and marked the card done anyway
--     (review cycle 2).
--
-- So the value comes from the CARD -- the same `detail.becomes` the write is
-- bound to -- and the comparison is against the record. The only way to a
-- `done` card is a record that really holds the value a person approved.
create or replace function public.silo_action_settle_record_write(
  p_action_id uuid
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_value text;
  v_now text;
  v_done boolean := false;
begin
  -- The caller must be able to SEE the action under their own RLS, which is
  -- what keeps a definer function from settling somebody else's. The second
  -- read, as definer, is what it then settles by.
  if not exists (
    select 1 from public.silo_action_requests
     where id = p_action_id and company_entity_id = active_company_id()
  ) then
    raise exception 'action_not_found: that action is not available in this workspace';
  end if;

  select * into v_action from public.silo_action_requests where id = p_action_id;
  select * into v_cap from public.silo_action_capabilities
   where capability = v_action.capability;
  if not found or v_cap.record_write is null then
    raise exception 'no_record_write: % changes nothing in SILO', v_action.capability;
  end if;
  v_column := v_cap.record_write->>'column';

  -- THE VALUE ON THE CARD. Not an argument: see the note above.
  v_value := v_action.detail->>'becomes';
  if coalesce(v_value, '') = '' then
    raise exception 'no_approved_value: that card carries no value to settle against';
  end if;

  -- The declared column of the declared table, catalog-verified and quoted,
  -- read for THIS action's own row and nothing else. A row that is gone, or a
  -- value that is not the approved one, is a card that did not happen.
  if v_action.target_id is not null
     and v_action.target_table = v_cap.target_table
     and exists (
       select 1 from information_schema.columns c
        where c.table_schema = 'public'
          and c.table_name = v_cap.target_table
          and c.column_name = v_column)
  then
    execute format('select %I::text from public.%I where id = $1', v_column, v_cap.target_table)
      into v_now
      using v_action.target_id;
    v_done := v_now is not null and v_now = v_value;
  end if;

  update public.silo_action_requests
     set status = case when v_done then 'done' else 'failed' end,
         settled_at = now(),
         attempts = attempts + 1,
         result = case when v_done
                       then jsonb_build_object('changed', true, 'value', v_value)
                       else result end,
         error = case when v_done then null
                      else 'Nothing was changed: you may not change that record in SILO.' end,
         updated_at = now()
   where id = p_action_id and status = 'approved';

  return v_done;
end;
$$;

-- Both earlier shapes are dropped rather than left callable beside this one:
-- the one that took the outcome, and the one that took the value to compare.
drop function if exists public.silo_action_settle_record_write(uuid, text, boolean);
drop function if exists public.silo_action_settle_record_write(uuid, text);

comment on function public.silo_action_settle_record_write(uuid) is
  'Settles a record_write action by READING the record it names and comparing it with the value on the CARD: done only where the declared column really holds the value a person approved. SECURITY DEFINER because a settled action is not writable from a browser, and scoped to an action the caller can already see in their own workspace. It takes nothing but the action''s id, so a direct call can assert nothing. 20261207060000.';

revoke all on function public.silo_action_settle_record_write(uuid) from public, anon;
grant execute on function public.silo_action_settle_record_write(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The three Blake named
-- ---------------------------------------------------------------------------
-- Each is a ROW. The next one is another row, and nothing about purchase
-- orders, tasks or payments is written into the chat or the runner.

insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection, record_write)
values
  ('set_po_status', 'purchase-order step', 'po_status', 'po_headers', 'none', false,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     -- What a PERSON calls one, so "mark PO 341 as sent" reaches this row.
     'names', jsonb_build_array('po', 'purchase order', 'purchase-order'),
     -- How a person NAMES one in a sentence. The runner looks the record up by
     -- this column, so "mark Incotexco-480 as sent" finds the row without the
     -- runner knowing what a purchase order is called.
     'find_by', 'po_name',
     'options_from', jsonb_build_object(
       'table', 'po_status_options',
       'value_column', 'name',
       'order_by', 'sort_order',
       -- ai_settable is what keeps approve, close and cancel a person's;
       -- needs_receipt belongs to record_shipment_receipt, not to a step.
       'where_true', jsonb_build_array('ai_settable', 'is_active'),
       'where_false', jsonb_build_array('needs_receipt')))),

  ('set_task_stage', 'task', 'task_edit', 'launch_tasks', 'none', false,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'names', jsonb_build_array('task'),
     'find_by', 'task_title',
     -- The spellings BOTH task surfaces read: v2/tasks.html normalises the
     -- underscore away on read and v2/launch-calendar.html writes it.
     'options', jsonb_build_array(
       jsonb_build_object('value', 'not_started', 'label', 'Not started'),
       jsonb_build_object('value', 'in_progress', 'label', 'In progress'),
       jsonb_build_object('value', 'blocked', 'label', 'Blocked'),
       jsonb_build_object('value', 'complete', 'label', 'Complete')))),

  ('set_payment_request_state', 'payment request', 'payment_request_edit', 'payment_requests', 'none', false,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'names', jsonb_build_array('payment request', 'bill', 'invoice'),
     -- A person says the invoice number, not a uuid.
     'find_by', 'invoice_number',
     -- Approving money is NOT here, by decision (Blake, 2026-12-07): it stays
     -- on the page that owns it. These are the states a person moves a request
     -- through on the way to somebody deciding.
     'options', jsonb_build_array(
       jsonb_build_object('value', 'draft', 'label', 'Draft'),
       jsonb_build_object('value', 'submitted', 'label', 'Submitted'),
       jsonb_build_object('value', 'on_hold', 'label', 'On hold'))))
on conflict (capability) do update
   set noun = excluded.noun,
       authority = excluded.authority,
       target_table = excluded.target_table,
       proof_kind = excluded.proof_kind,
       needs_connection = excluded.needs_connection,
       record_write = excluded.record_write,
       active = true;

-- ---------------------------------------------------------------------------
-- 5. One more authority the approve path recognises
-- ---------------------------------------------------------------------------
-- The CASE that reads `authority` lives in this function on purpose: a
-- function NAME in a table would be dynamic SQL in the one place every action
-- passes through. So adding an authority is a reviewed change here, and adding
-- a capability that reuses one is only a row. Everything below is the live
-- definition with one branch added; the unrecognised-authority refusal is
-- unchanged and is still what makes a new row fail closed.
create or replace function public.silo_action_approve(p_id uuid, p_detail jsonb default null::jsonb)
returns json
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_company uuid := public.active_company_id();
  v_user    uuid := auth.uid();
  v_row     public.silo_action_requests;
  v_cap     public.silo_action_capabilities;
  v_edited  boolean;
  v_ok      boolean;
begin
  if v_company is null or v_user is null then
    raise exception 'no_active_company: sign in and pick a workspace first' using errcode = 'check_violation';
  end if;
  -- Approval is the moment something would happen outside SILO, so the pilot
  -- gate is checked here too and not only where the card was proposed.
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_row
    from public.silo_action_requests
   where id = p_id and company_entity_id = v_company
   for update;

  if v_row.id is null then
    raise exception 'unknown_action: no such action in this workspace' using errcode = 'check_violation';
  end if;
  if v_row.status = 'approved' or v_row.status = 'running' then
    -- Pressing twice is the same approval, not a second one.
    return json_build_object('id', v_row.id, 'status', v_row.status, 'replayed', true);
  end if;
  -- An attempt whose outcome nobody knows is NOT a thing to approve again.
  -- Said by name, because "already failed" would invite exactly the retry this
  -- state exists to prevent.
  if v_row.status = 'unknown' then
    raise exception 'outcome_unknown: SILO cannot say whether that action happened, so it will not be run again. Check the connected system first.'
      using errcode = 'check_violation';
  end if;
  if v_row.status <> 'proposed' then
    raise exception 'not_open: that action is already %', v_row.status using errcode = 'check_violation';
  end if;
  if v_row.expires_at <= now() then
    update public.silo_action_requests
       set status = 'expired', updated_at = now()
     where id = v_row.id and status = 'proposed';
    raise exception 'expired: that suggestion is stale. Ask again and SILO will draft it fresh.'
      using errcode = 'check_violation';
  end if;

  select * into v_cap
    from public.silo_action_capabilities
   where capability = v_row.capability;
  if v_cap.capability is null or v_cap.active is not true then
    raise exception 'capability_withdrawn: SILO no longer carries out %', v_row.capability
      using errcode = 'check_violation';
  end if;

  -- The capability's own authority, checked against the APPROVER -- not the
  -- person who asked the question, and not the model. A capability whose
  -- authority this function does not know is REFUSED, not waved through: an
  -- unrecognised gate must fail closed, because the alternative is a new
  -- capability row quietly granting itself to everyone.
  if v_cap.target_table is not null and v_row.target_id is null then
    raise exception 'not_permitted: that action names nothing in SILO to act on'
      using errcode = 'insufficient_privilege';
  end if;
  v_ok := case v_cap.authority
            when 'po_status'  then public.silo_api_may_set_po_status(v_user, v_company, v_row.target_id)
            when 'task_edit'  then public.silo_action_may_create_tracker_issue(v_user, v_company, v_row.target_id)
            when 'payment_request_edit' then public.silo_action_may_edit_payment_request(v_user, v_company, v_row.target_id)
            -- A tool card names no SILO record, so what is judged is the
            -- CONNECTION it would act through.
            when 'connection_write' then public.silo_action_may_call_connection_tool(v_user, v_company, v_row.connection_id)
            when 'local_only' then true
            else null
          end;
  if v_ok is not true then
    if v_ok is null then
      raise exception 'authority_unknown: SILO does not know how to check who may approve %', v_row.capability
        using errcode = 'insufficient_privilege';
    end if;
    raise exception 'not_permitted: you may not act on that in SILO'
      using errcode = 'insufficient_privilege';
  end if;

  v_edited := p_detail is not null and p_detail <> v_row.detail;

  update public.silo_action_requests
     set status = 'approved',
         approved_by = v_user,
         approved_at = now(),
         detail = coalesce(p_detail, detail),
         user_edited = user_edited or coalesce(v_edited, false),
         updated_at = now()
   where id = v_row.id and status = 'proposed';

  return json_build_object('id', v_row.id, 'status', 'approved', 'replayed', false, 'user_edited', v_edited);
end;
$function$;

comment on function public.silo_action_approve(uuid, jsonb) is
  'A person approves one open action in Ask SILO: records who and when, keeps any edit they made, refuses a stale, already-answered or unknown-outcome proposal, and is the only route from ''proposed'' towards running. The authority checked is the one the capability row declares, and a capability whose authority this function does not recognise is refused. 20261207060000 added payment_request_edit and connection_write.';

-- ---------------------------------------------------------------------------
-- 6. A card for ANY tool a workspace switched on
-- ---------------------------------------------------------------------------
-- Blake, 2026-12-07: "Yeah cards for all tools and connectors." Until now a
-- card needed a capability that named a SILO record, which is why there were
-- exactly two kinds and no others -- a tool an admin had switched on could be
-- CALLED while answering but never proposed.
--
-- This capability names no target table. It carries the connection, the tool
-- and the arguments, and the approve path judges the connection rather than a
-- record, which is what lets a card exist with nothing in SILO behind it. What
-- it may call is unchanged and is not declared here: the tool must be in that
-- connection's own write list, which an admin sets in Integrations, and the
-- runner refuses anything else.
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection)
values
  ('call_connected_tool', 'action on a connected system', 'connection_write', null, 'record', true)
on conflict (capability) do update
   set noun = excluded.noun,
       authority = excluded.authority,
       target_table = excluded.target_table,
       proof_kind = excluded.proof_kind,
       needs_connection = excluded.needs_connection,
       active = true;

-- One open card per (connection, tool, arguments). The existing one-open rule
-- is keyed on target_id and skips a row that has none, so without this a tool
-- card could be proposed twice and approved twice -- two records at the far
-- side for one ask. The digest is over the arguments the card will actually
-- send, so changing one of them is a different card and is allowed.
create unique index if not exists silo_action_requests_one_open_per_tool
  on public.silo_action_requests (
    company_entity_id, capability, connection_id,
    (detail->>'tool'), md5(coalesce(detail->>'arguments', '')))
  where status in ('proposed', 'approved', 'running', 'unknown')
    and target_id is null
    and connection_id is not null;
