-- AFTER AN OUTSIDE WRITE, WHAT CHANGES IN SILO -- asked, never assumed.
--
-- Blake, on seeing the first live tracker issue (2026-12-06): "Ask silo should
-- have asked if something to change on task in silo. Then if user said yes make
-- the change." The create had left the SILO task exactly as it was: the only
-- record that the work had moved to Linear was the action's external-record
-- row, which nothing but the Ask SILO card reads. That is the loop's last step
-- missing -- SILO marks it on the owning page -- and the PO path already does
-- it, because a sent purchase-order email moves the PO's status.
--
-- The design keeps the same rule as the rest of the contract: what a capability
-- may do is DATA. `follow_up` declares the question, the column and the values
-- a person may choose. It cannot name a table: the row changed is always the
-- one the action already acts on (`target_table`/`target_id`), so this adds no
-- reach that the action did not have.
--
-- GENERALISED AT BLAKE'S DIRECTION (2026-12-06): "Generalized allows and
-- writes not just tasks or pos. Other spots in silo too." So the change is NOT
-- a fixed case per table. It is driven by the declaration, and the declaration
-- is what is trusted -- which it can be, because only a migration writes
-- silo_action_capabilities: no role holds insert or update on it (20261205160000
-- took the browser's default grants back).
--
-- What bounds a dynamic write, in order:
--   * the table is the action's own target_table and the row its target_id, so
--     nothing here reaches a record the action did not already act on;
--   * the table and column must EXIST in the catalog, and the column must not
--     be one of the protected ones (identity, tenant, audit);
--   * the table must carry company_entity_id, so the row is tenant-scoped and
--     RLS has something to judge;
--   * both identifiers go through format('%I'), and the VALUE is always bound
--     as a parameter -- never interpolated;
--   * the function is SECURITY INVOKER, so the caller's own RLS decides
--     whether that row may be changed at all.
--
-- The write runs as the CALLER, so RLS decides whether they may touch that row.
-- An RLS-refused UPDATE succeeds with zero rows rather than erroring, so the
-- row count is what the answer reports -- never the attempt.

alter table public.silo_action_capabilities
  add column if not exists follow_up jsonb;

comment on column public.silo_action_capabilities.follow_up is
  'What SILO offers to change on its OWN record once the outside write succeeded, as data: { ask, column, options:[{value,label}] }. No table -- the row is always the action''s own target, so this grants no reach the action did not have. Null means nothing is offered. 20261206004500.';

alter table public.silo_action_capabilities
  drop constraint if exists silo_action_capabilities_follow_up_shape;
-- A table CHECK cannot contain a subquery, so this validates only what a
-- scalar expression can: the object, the question, a plain column name, a
-- done_value that is text if present, and an options array of a sane size.
-- The per-option shape is enforced where it is used -- the function matches
-- the chosen value against the array, and an option with no value can never
-- be chosen.
alter table public.silo_action_capabilities
  add constraint silo_action_capabilities_follow_up_shape check (
    follow_up is null or (
      jsonb_typeof(follow_up) = 'object'
      and length(btrim(coalesce(follow_up->>'ask', ''))) between 1 and 120
      -- A plain column name, so what the write quotes is never a fragment of
      -- SQL even before format('%I') gets it.
      and coalesce(follow_up->>'column', '') ~ '^[a-z_][a-z0-9_]{0,62}$'
      and (follow_up->'done_value' is null or jsonb_typeof(follow_up->'done_value') = 'string')
      and jsonb_typeof(follow_up->'options') = 'array'
      and jsonb_array_length(follow_up->'options') between 1 and 6
    )
  );

-- The tracker capability's own follow-up. `in_progress` is the spelling BOTH
-- task surfaces read (v2/tasks.html normalises the underscore away on read,
-- v2/launch-calendar.html writes it), which is why it is the one offered.
update public.silo_action_capabilities
   set follow_up = jsonb_build_object(
         'ask', 'Anything to change on the task in SILO?',
         'column', 'status',
         -- What this record's own surfaces call finished, so the completion
         -- stamp is declared rather than guessed from the word 'done'.
         'done_value', 'done',
         'options', jsonb_build_array(
           jsonb_build_object('value', 'in_progress', 'label', 'Mark it in progress'),
           jsonb_build_object('value', 'done', 'label', 'Mark it done')))
 where capability = 'create_tracker_issue';

-- The PO email already moves the purchase order as part of the send, so there
-- is nothing left to ask. Stated rather than left to chance.
update public.silo_action_capabilities
   set follow_up = null
 where capability in ('send_po_email', 'file_invoice_as_payment_request');

-- THE NOTE, AND NOTHING ELSE. A settled action is not writable by the browser,
-- which is right: its arguments are the record of what a person approved. So
-- the note of what changed in SILO goes through a definer function that can
-- only ever merge the one key, only on a done action, and only in the caller's
-- own active company.
--
-- REVIEW FINDING, #1554 cycle 1, and the reason this function is not a thin
-- setter: it is SECURITY DEFINER and granted to authenticated, so if it merely
-- wrote what it was handed, ANY member who can see a done action could call it
-- directly and stamp 'the task was marked done' onto it while the task itself
-- never moved -- and on reload the card suppresses the question and reports a
-- change that did not happen. A note that can be written independently of the
-- write it describes is a forged record. So the note PROVES ITSELF:
--
--   * the column is not an argument at all -- it is the capability's own
--     declaration, which only a migration can write;
--   * the value must be one that declaration OFFERS;
--   * the action's target row must ACTUALLY CARRY that value right now, read
--     from the row itself, which is the part a caller who cannot update the
--     row can never satisfy;
--   * a note already there is never overwritten, so one person's record of
--     what they changed cannot be replaced by another's.
--
-- The signature is (uuid, text): the earlier (uuid, text, text) took the
-- column from its caller and is dropped, so a stale grant cannot outlive it.
drop function if exists public.silo_action_note_follow_up(uuid, text, text);

create or replace function public.silo_action_note_follow_up(
  p_action_id uuid,
  p_value text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action public.silo_action_requests;
  v_cap public.silo_action_capabilities;
  v_column text;
  v_current text;
begin
  select * into v_action from public.silo_action_requests
   where id = p_action_id
     and status = 'done'
     and company_entity_id = public.active_company_id();
  if not found then
    return false;
  end if;

  -- Already noted: whoever got there first owns that record.
  if v_action.detail ? 'follow_up_applied' then
    return false;
  end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = v_action.capability;
  if not found or v_cap.follow_up is null then
    return false;
  end if;

  v_column := v_cap.follow_up->>'column';
  if v_column is null
     or not exists (
       select 1 from jsonb_array_elements(v_cap.follow_up->'options') o
        where o->>'value' = p_value
     )
     or v_action.target_id is null
     or v_action.target_table is distinct from v_cap.target_table then
    return false;
  end if;

  -- THE PROOF. The row the action acts on has to hold the value being claimed.
  -- A caller with no UPDATE on that row cannot make this true, so they cannot
  -- write the note. (A legitimate change that is overwritten by somebody else
  -- between the update and this read also fails here: the apply function still
  -- reports the change it made, and nothing false is recorded.)
  begin
    execute format('select (%I)::text from public.%I where id = $1', v_column, v_cap.target_table)
      into v_current using v_action.target_id;
  exception when others then
    return false;
  end;
  if v_current is distinct from p_value then
    return false;
  end if;

  update public.silo_action_requests
     set detail = coalesce(detail, '{}'::jsonb) || jsonb_build_object(
           'follow_up_applied', jsonb_build_object(
             'column', v_column, 'value', p_value, 'at', now(), 'by', auth.uid()))
   where id = p_action_id
     and status = 'done'
     and company_entity_id = public.active_company_id()
     and not (coalesce(detail, '{}'::jsonb) ? 'follow_up_applied');
  return true;
end;
$$;

comment on function public.silo_action_note_follow_up(uuid, text) is
  'Merges the follow_up_applied note onto a DONE action in the caller''s own active company, and only where the action''s target row ACTUALLY carries an offered value for the capability''s declared column -- so the note cannot be written independently of the change it describes (review, #1554). Never overwrites a note already there. Definer because a settled action is deliberately not writable by the browser. 20261206004500.';

revoke all on function public.silo_action_note_follow_up(uuid, text) from public;
revoke all on function public.silo_action_note_follow_up(uuid, text) from anon;
grant execute on function public.silo_action_note_follow_up(uuid, text) to authenticated;

-- ONE DECLARED CHANGE, ON THE ACTION'S OWN TARGET, AS THE CALLER.
create or replace function public.silo_action_apply_follow_up(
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
begin
  -- Read under the caller's own RLS: an action in another workspace simply is
  -- not there.
  select * into v_action from public.silo_action_requests where id = p_action_id;
  if not found then
    raise exception 'action_not_found: that action is not available in this workspace';
  end if;

  -- Only after the outside write actually succeeded. An unknown must not lead
  -- to a change in SILO that asserts it happened, and a failed one has nothing
  -- to record.
  if v_action.status <> 'done' then
    raise exception 'action_not_done: SILO only offers this once the action is recorded as done (this one is %)', v_action.status;
  end if;

  select * into v_cap from public.silo_action_capabilities
   where capability = v_action.capability;
  if not found or v_cap.follow_up is null then
    raise exception 'no_follow_up: % offers nothing to change in SILO', v_action.capability;
  end if;

  -- The value must be one the capability row OFFERS. Anything else is a value
  -- nobody declared, whoever asked for it.
  if not exists (
    select 1 from jsonb_array_elements(v_cap.follow_up->'options') o
     where o->>'value' = p_value
  ) then
    raise exception 'value_not_offered: % is not one of the changes % offers', p_value, v_action.capability;
  end if;

  if v_action.target_id is null or v_action.target_table is distinct from v_cap.target_table then
    raise exception 'no_target: that action does not point at a SILO record this can change';
  end if;

  v_column := v_cap.follow_up->>'column';

  -- THE DECLARATION IS WHAT IS TRUSTED, and these are the bounds on it. The
  -- table is the action's own target; the column is the capability's own
  -- declaration; both must exist in the catalog, so a renamed or dropped
  -- column refuses instead of running.
  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = v_column
  ) then
    raise exception 'follow_up_unknown: public.%.% does not exist', v_cap.target_table, v_column;
  end if;

  -- A column nobody may change this way, whatever a declaration says: who the
  -- row belongs to, which tenant it is in, and the audit trail. This is the
  -- fail-closed half -- a new protected column is added here, not in a caller.
  if v_column in ('id', 'company_entity_id', 'created_at', 'created_by', 'created_by_grant_id',
                  'created_via', 'created_by_app', 'is_private', 'updated_at') then
    raise exception 'column_protected: % is not a column SILO offers to change', v_column;
  end if;

  -- The row has to be tenant-scoped, so RLS has something to judge it by. A
  -- table with no company_entity_id is not a record this path touches.
  if not exists (
    select 1 from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_cap.target_table
       and c.column_name = 'company_entity_id'
  ) then
    raise exception 'target_not_scoped: public.% carries no company_entity_id', v_cap.target_table;
  end if;

  -- The write. Identifiers are catalog-verified and quoted; the VALUE is bound,
  -- never interpolated. `updated_at` is set where the table has one, because
  -- every surface in SILO sorts and shows by it.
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

  -- The completion stamp, where the table keeps one and the value is the one
  -- its own surfaces treat as finished. Declared per capability rather than
  -- guessed: `done_value` is what the follow-up calls finished.
  if v_changed > 0
     and p_value = coalesce(v_cap.follow_up->>'done_value', '')
     and exists (
       select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = v_cap.target_table
          and c.column_name = 'completed_at'
     ) then
    execute format('update public.%I set completed_at = now() where id = $1', v_cap.target_table)
      using v_action.target_id;
  end if;

  -- What was done, on the action, so the card survives a reload and the record
  -- of the change sits with the write that prompted it. Only on a real change.
  --
  -- A settled action is not writable by the browser -- deliberately -- so this
  -- goes through a definer helper that can touch ONE key and nothing else.
  if v_changed > 0 then
    perform public.silo_action_note_follow_up(p_action_id, p_value);
  end if;

  return jsonb_build_object(
    'changed', v_changed > 0,
    'table', v_cap.target_table,
    'column', v_column,
    'value', p_value);
end;
$$;

comment on function public.silo_action_apply_follow_up(uuid, text) is
  'Applies the one change the capability row OFFERS, to the row the action already acts on, as the caller (RLS decides). Refuses an action that is not done, a value nobody offered, and a table/column pair the fixed CASE does not know. Zero rows changed is reported as changed=false, never as success. 20261206004500.';

revoke all on function public.silo_action_apply_follow_up(uuid, text) from public;
revoke all on function public.silo_action_apply_follow_up(uuid, text) from anon;
grant execute on function public.silo_action_apply_follow_up(uuid, text) to authenticated;
