-- 20261217010000: A CARD THAT STOPPED BEFORE ANYTHING STARTED MUST NOT BLOCK ITS RETRY.
--
-- Found live 2026-12-17 00:03 (Test Company, Email affiliates): the runner
-- approved a send_affiliate_message card, then refused it while renewing the
-- Gmail sign-in -- before silo_action_run_start, so no run row, no claim and
-- no call to Gmail. Nothing settled the card. It stayed 'approved', and
-- silo_action_requests_one_open_per_target counts 'approved' as open, so every
-- later Send for that message failed on the unique index, raw text included.
--
-- Two writers, both narrow:
--   1. silo_action_release_unstarted(id, why): the runner calls it, as the
--      approver, when it refuses a card it approved on this press. It settles
--      the card 'failed' ONLY while it is 'approved' and NO silo_action_runs
--      row exists for it -- i.e. provably nothing left SILO.
--   2. silo_action_expire_overdue_for(company): the existing sweep also fails
--      such a card once it has sat approved for 5 minutes with no run, so a
--      runner that died between approve and start (or a card stranded before
--      this release) clears itself the next time anybody drafts in that
--      workspace.
--
-- Both apply only to capabilities whose FIRST side effect is
-- silo_action_run_start. send_po_email claims its draft before the run starts,
-- record writes and local filings settle by other paths: those are left
-- exactly as they were.

create or replace function public.silo_action_unstarted_releasable(p_capability text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_capability in ('send_affiliate_message', 'send_affiliate_outreach', 'create_tracker_issue', 'call_connected_tool');
$$;

create or replace function public.silo_action_release_unstarted(p_action_id uuid, p_error text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_company uuid := public.active_company_id();
  v_user    uuid := auth.uid();
  v_n       integer;
begin
  if v_company is null or v_user is null then
    return false;
  end if;
  update public.silo_action_requests r
     set status = 'failed',
         settled_at = now(),
         error = left(coalesce(nullif(btrim(coalesce(p_error, '')), ''), 'Stopped before anything was sent.'), 2000),
         updated_at = now()
   where r.id = p_action_id
     and r.company_entity_id = v_company
     and r.approved_by = v_user
     and r.status = 'approved'
     and public.silo_action_unstarted_releasable(r.capability)
     and not exists (select 1 from public.silo_action_runs x where x.action_request_id = r.id);
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$function$;

revoke all on function public.silo_action_release_unstarted(uuid, text) from public;
revoke all on function public.silo_action_release_unstarted(uuid, text) from anon;
grant execute on function public.silo_action_release_unstarted(uuid, text) to authenticated;

create or replace function public.silo_action_expire_overdue_for(p_company uuid)
returns integer
language sql
security definer
set search_path to 'public'
as $function$
  with gone as (
    update public.silo_action_requests
       set status = 'expired',
           updated_at = now()
     where company_entity_id = p_company
       and p_company is not null
       and status = 'proposed'
       and expires_at is not null
       and expires_at < now()
    returning 1),
  stranded as (
    update public.silo_action_requests r
       set status = 'failed',
           settled_at = now(),
           error = 'Stopped before anything was sent.',
           updated_at = now()
     where r.company_entity_id = p_company
       and p_company is not null
       and r.status = 'approved'
       and r.updated_at < now() - interval '5 minutes'
       and public.silo_action_unstarted_releasable(r.capability)
       and not exists (select 1 from public.silo_action_runs x where x.action_request_id = r.id)
    returning 1)
  select ((select count(*) from gone) + (select count(*) from stranded))::integer;
$function$;

-- The other half of the release: a run may only START on a card that is still
-- open. Both writers take the card's row lock, so a release and a start on
-- the same card are serialized -- a released card can never then be sent, and
-- a started one can never be released. Unchanged otherwise.
create or replace function public.silo_action_run_start(p_company uuid, p_action_id uuid, p_connection_id uuid, p_tool_name text, p_idempotency_key text)
returns json
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_id       uuid;
  v_existing public.silo_action_runs;
begin
  select * into v_existing
    from public.silo_action_runs
   where action_request_id = p_action_id
     and idempotency_key = p_idempotency_key
     and company_entity_id = p_company;
  if v_existing.id is null then
    perform 1
      from public.silo_action_requests
     where id = p_action_id and company_entity_id = p_company and status in ('approved', 'running')
     for update;
    if not found then
      return json_build_object('run_id', null, 'acquired', false, 'outcome', 'not_open');
    end if;
  end if;

  insert into public.silo_action_runs
    (company_entity_id, action_request_id, connection_id, tool_name, idempotency_key)
  values
    (p_company, p_action_id, p_connection_id, nullif(btrim(coalesce(p_tool_name, '')), ''), p_idempotency_key)
  on conflict (action_request_id, idempotency_key) do nothing
  returning id into v_id;

  if v_id is null then
    select * into v_existing
      from public.silo_action_runs
     where action_request_id = p_action_id
       and idempotency_key = p_idempotency_key
       and company_entity_id = p_company;
    return json_build_object(
      'run_id', v_existing.id, 'acquired', false,
      'outcome', v_existing.outcome, 'evidence', v_existing.evidence,
      'started_at', v_existing.started_at, 'finished_at', v_existing.finished_at);
  end if;

  update public.silo_action_requests
     set status = 'running', attempts = attempts + 1, updated_at = now()
   where id = p_action_id and company_entity_id = p_company and status in ('approved', 'running');

  return json_build_object('run_id', v_id, 'acquired', true, 'outcome', 'running');
end;
$function$;

revoke all on function public.silo_action_unstarted_releasable(text) from public, anon, authenticated;
revoke all on function public.silo_action_expire_overdue_for(uuid) from public, anon, authenticated;
