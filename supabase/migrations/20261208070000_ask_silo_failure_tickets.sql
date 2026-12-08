-- Ask SILO failure tickets: when Ask SILO fails or cannot deliver, it files a
-- ticket back to the SILO team.
--
-- Blake, 2026-12-08: "If ask silo fails or can't deliver a request that should
-- be a ticket placed back to us and Claude code as something to review fix or
-- debug."
--
-- WHAT A TICKET IS. One row per DISTINCT failure, not per occurrence: the same
-- tool failing the same way raises `occurrences` and adds a sample, so a
-- failure that happens forty times is one line with a count rather than forty
-- lines to read. Each sample points at the record that holds the detail (the
-- chat log row or the action card), so the ticket carries what is needed to
-- reproduce it without copying a customer's conversation into a second place.
--
-- WHO CAN READ IT. Platform admins and nobody else. This is a cross-workspace
-- queue of things that went wrong for customers, so it is NOT a company-scoped
-- table: it has no company_entity_id column on purpose (the stamping trigger
-- would file every ticket under whichever workspace happened to hit it first),
-- and a workspace's own admin has no policy that reaches it. The repository is
-- public, so nothing here is ever to be mirrored into a GitHub issue.
--
-- WHO CAN WRITE IT. Nobody, directly. There is no insert policy and no insert
-- grant. A ticket is filed by silo_chat_file_failure(), a definer that takes
-- only POINTERS from its caller -- which chat answer, which card -- and reads
-- every fact (the tool, the error, the outcome) from that record itself, after
-- checking the record is the caller's own in the caller's active workspace. An
-- argument to a function granted to `authenticated` is an assertion, not an
-- instruction (the lesson of #1570), so the only free text a caller can put on
-- a ticket is the note on a "This didn't help" press, and that is capped.

create table if not exists public.silo_chat_failure_tickets (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null,
  kind text not null,
  reason text,
  tool_name text,
  error_text text,
  occurrences integer not null default 1,
  samples jsonb not null default '[]'::jsonb,
  status text not null default 'open',
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution_note text,
  constraint silo_chat_failure_tickets_fingerprint_key unique (fingerprint),
  constraint silo_chat_failure_tickets_kind_check
    check (kind in ('dead_end', 'card_failed', 'not_helpful')),
  constraint silo_chat_failure_tickets_status_check
    check (status in ('open', 'resolved')),
  constraint silo_chat_failure_tickets_occurrences_check check (occurrences >= 1),
  constraint silo_chat_failure_tickets_error_check
    check (error_text is null or length(error_text) <= 2000),
  constraint silo_chat_failure_tickets_note_check
    check (resolution_note is null or length(resolution_note) <= 2000),
  constraint silo_chat_failure_tickets_samples_check
    check (jsonb_typeof(samples) = 'array' and jsonb_array_length(samples) <= 10)
);

create index if not exists silo_chat_failure_tickets_open_idx
  on public.silo_chat_failure_tickets (last_seen_at desc)
  where status = 'open';

alter table public.silo_chat_failure_tickets enable row level security;

drop policy if exists silo_chat_failure_tickets_select on public.silo_chat_failure_tickets;
create policy silo_chat_failure_tickets_select on public.silo_chat_failure_tickets
  for select to authenticated
  using (public.is_platform_admin());

-- Closing a ticket is the one write a person makes, and only the columns that
-- say so: the facts on a ticket are not editable by anyone.
drop policy if exists silo_chat_failure_tickets_resolve on public.silo_chat_failure_tickets;
create policy silo_chat_failure_tickets_resolve on public.silo_chat_failure_tickets
  for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

revoke all on public.silo_chat_failure_tickets from anon, authenticated;
grant select on public.silo_chat_failure_tickets to authenticated;
grant update (status, resolved_at, resolved_by, resolution_note)
  on public.silo_chat_failure_tickets to authenticated;

-- WHAT HAS BEEN COUNTED, kept for good. `samples` above is ten rows for a
-- person to look at; it cannot also be the record of what was counted, because
-- the eleventh report pushes the first one out and reporting that first card
-- again would then count it twice (review of #1609, cycle 1). One row here per
-- card or answer a ticket has counted; `occurrences` is the number of rows.
-- The primary key is what makes "already counted" true under two reports at
-- once as well as under one after another.
create table if not exists public.silo_chat_failure_ticket_sources (
  ticket_id uuid not null references public.silo_chat_failure_tickets(id) on delete cascade,
  source_id uuid not null,
  counted_at timestamptz not null default now(),
  primary key (ticket_id, source_id)
);

-- Written by the function below and read by nobody else: no policy, no grant.
alter table public.silo_chat_failure_ticket_sources enable row level security;
revoke all on public.silo_chat_failure_ticket_sources from anon, authenticated;

-- The same error with a different id, count or timestamp in it is the same
-- failure. Lower-cased, ids and numbers folded to '#', whitespace collapsed,
-- and cut short so a long vendor message cannot make every ticket unique.
create or replace function public.silo_chat_failure_fingerprint_text(p_text text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select left(btrim(regexp_replace(
           regexp_replace(lower(coalesce(p_text, '')), '[0-9a-f]{8,}|[0-9]+', '#', 'g'),
           '\s+', ' ', 'g')), 160);
$$;

revoke all on function public.silo_chat_failure_fingerprint_text(text) from public, anon, authenticated;

create or replace function public.silo_chat_file_failure(
  p_kind text,
  p_request_id uuid default null,
  p_action_id uuid default null,
  p_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_company uuid := public.active_company_id();
  v_reason text;
  v_tool text;
  v_error text;
  v_fingerprint text;
  v_sample jsonb;
  v_ticket public.silo_chat_failure_tickets%rowtype;
  v_outcome jsonb;
  v_action public.silo_action_requests%rowtype;
  v_source uuid;
  v_new integer;
begin
  -- No session or no workspace is nobody to attribute a failure to.
  if v_user is null or v_company is null then
    return false;
  end if;

  if p_kind = 'card_failed' then
    if p_action_id is null then
      return false;
    end if;
    -- The caller's OWN card, in the workspace they are in, and one that
    -- actually failed. A card that is done, waiting or somebody else's is not
    -- a failure this person can report.
    select * into v_action
      from public.silo_action_requests a
     where a.id = p_action_id
       and a.company_entity_id = v_company
       and (a.requested_by = v_user or a.approved_by = v_user)
       and a.status in ('failed', 'unknown');
    if not found then
      return false;
    end if;
    v_tool := coalesce(nullif(v_action.detail->>'tool', ''), nullif(v_action.detail->>'tool_name', ''), v_action.capability);
    select r.error, r.outcome into v_error, v_reason
      from public.silo_action_runs r
     where r.action_request_id = v_action.id
     order by r.started_at desc
     limit 1;
    v_error := left(coalesce(v_error, v_action.error, ''), 2000);
    v_reason := coalesce(v_reason, v_action.status);
    v_fingerprint := 'card_failed:' || coalesce(v_tool, '') || ':' || public.silo_chat_failure_fingerprint_text(v_error);
    v_sample := jsonb_build_object('action_id', v_action.id);
    v_source := v_action.id;

  elsif p_kind in ('dead_end', 'not_helpful') then
    if p_request_id is null then
      return false;
    end if;
    -- The caller's OWN answer. What kind of dead end it was is read from the
    -- row the chat wrote, never taken from this call.
    select l.diagnostics->'context'->'outcome' into v_outcome
      from public.silo_chat_audit_log l
     where l.request_id = p_request_id
       and l.company_entity_id = v_company
       and l.created_by = v_user
     order by l.created_at desc
     limit 1;
    if not found then
      return false;
    end if;
    if p_kind = 'dead_end' then
      if coalesce(v_outcome->>'state', '') <> 'dead_end' then
        return false;
      end if;
      v_reason := left(coalesce(nullif(v_outcome->>'reason', ''), 'unclassified'), 60);
      v_tool := nullif(left(coalesce(v_outcome->>'tool', ''), 120), '');
      v_error := nullif(left(coalesce(v_outcome->>'error', ''), 2000), '');
      v_fingerprint := 'dead_end:' || v_reason || ':' || coalesce(v_tool, '');
    else
      v_reason := left(coalesce(nullif(v_outcome->>'state', ''), 'unrecorded'), 60);
      -- One ticket per answer a person flagged: what was wrong with it is
      -- theirs to say, and two different answers are two different problems.
      v_fingerprint := 'not_helpful:' || p_request_id::text;
    end if;
    v_sample := jsonb_build_object('request_id', p_request_id);
    v_source := p_request_id;
    if p_kind = 'not_helpful' and nullif(btrim(coalesce(p_note, '')), '') is not null then
      v_sample := v_sample || jsonb_build_object('note', left(btrim(p_note), 500));
    end if;

  else
    return false;
  end if;

  v_sample := v_sample || jsonb_build_object(
    'at', now(), 'company_entity_id', v_company, 'user_id', v_user);

  -- The ticket exists before anything is counted, and its row is held for the
  -- rest of this call: two reports of one failure arriving together queue here
  -- rather than each believing it is first.
  insert into public.silo_chat_failure_tickets
    (fingerprint, kind, reason, tool_name, error_text, samples)
  values
    (v_fingerprint, p_kind, v_reason, v_tool, nullif(v_error, ''), '[]'::jsonb)
  on conflict (fingerprint) do nothing;

  select * into v_ticket
    from public.silo_chat_failure_tickets t
   where t.fingerprint = v_fingerprint
     for update;

  -- THE SAME RECORD REPORTED TWICE IS ONE OCCURRENCE. A second press of "This
  -- didn't help", a retried request, or a card reported again long after its
  -- sample left the ten shown: the key refuses it and nothing changes.
  insert into public.silo_chat_failure_ticket_sources (ticket_id, source_id)
  values (v_ticket.id, v_source)
  on conflict (ticket_id, source_id) do nothing;
  get diagnostics v_new = row_count;
  if v_new = 0 then
    return true;
  end if;

  update public.silo_chat_failure_tickets t
     set occurrences = (select count(*) from public.silo_chat_failure_ticket_sources c
                         where c.ticket_id = t.id),
         last_seen_at = now(),
         -- A failure that comes back after it was closed is open again.
         status = 'open', resolved_at = null, resolved_by = null,
         error_text = coalesce(nullif(v_error, ''), t.error_text),
         samples = (
           select coalesce(jsonb_agg(s.value order by s.ordinality), '[]'::jsonb)
             from jsonb_array_elements(jsonb_build_array(v_sample) || t.samples)
                  with ordinality as s(value, ordinality)
            where s.ordinality <= 10)
   where t.id = v_ticket.id;
  return true;
end;
$$;

revoke all on function public.silo_chat_file_failure(text, uuid, uuid, text) from public, anon;
grant execute on function public.silo_chat_file_failure(text, uuid, uuid, text) to authenticated;
