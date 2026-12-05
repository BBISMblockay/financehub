-- 20261205031000 -- Ask SILO can do things, as the client.
--
-- Until now an action that reaches outside SILO was handed OUT: the MCP
-- server lends a queued purchase-order email to whatever AI the person
-- connected, and that AI sends it from the person's own mailbox. Inside SILO
-- the same email can only be queued and looked at. This migration is the
-- first-party half of that same design, so the work can finish in SILO:
--
--   1. silo_mcp_connections  -- a hosted MCP server the WORKSPACE connected,
--      with its own bearer token and an explicit allowlist of the tools SILO
--      may call on it. SILO is the client; the vendor sees the client's own
--      credential, never ours. The token column is readable by nothing but
--      the service role, and the browser reads silo_mcp_connections_v, which
--      does not carry it.
--
--   2. silo_action_requests  -- one row per action a person has been asked to
--      approve in chat, with what will happen written down before it happens.
--      Nothing executes off the back of a model turn: `approved_by` is a
--      person, and a proposal that nobody answers EXPIRES rather than queuing
--      up (the product rule: one suggestion at a time, no pile of drafts).
--
--   3. silo_action_runs      -- one row per ATTEMPT, with the connection and
--      tool it used and what came back. This is the record trust is later
--      measured from, and it is what makes "did it actually send?" answerable.
--      Settle-on-confirmation lives here: a run with no confirmation stays
--      `running` and surfaces as an exception; it is never assumed sent.
--
--   4. silo_mcp_results      -- what a connected server returned, persisted
--      with its source and an as_of, so the next question is answered from
--      SILO's own stored copy rather than re-fetched. A connected server is
--      never authoritative over SILO's reconciled data; it is a source with
--      a timestamp.
--
--   5. silo_action_po_email_claim / _mark_sent -- the FIRST-PARTY twins of
--      silo_api_po_emails_to_send / silo_api_mark_po_email_sent
--      (20261128050000, cc 20261203010000). Same table, same authority
--      (silo_api_may_set_po_status), same single-use document token, same
--      step move. They differ in exactly one way: there is no grant, so the
--      claim leaves claimed_by_grant_id NULL and stamps claimed_by_app
--      'ask_silo'. That is also what keeps the two paths from stealing each
--      other's work -- the API's mark-sent requires its own grant id, and the
--      first-party one requires the grant id to be NULL.
--
-- `capability` is a CHECKed text column here, not a registry table. The
-- registry (every action as data, with its limits and its undo) is the next
-- PR; when it lands, the check becomes a foreign key and these two rows
-- become the first two registry rows. Deliberate: a one-consumer registry
-- would be a table pretending to be a design.
--
-- Nothing here is company-specific. Defaults are product behaviour; a
-- workspace's own connections and limits are its rows.

-- -- 0. Is this workspace in the pilot? --------------------------------------
--
-- Acting outside SILO is OFF everywhere until a workspace is deliberately
-- switched on, and the switch is the workspace's own DATA, not a branch in
-- code: entities.meta.ask_silo_actions, exactly like meta.nav_profile and
-- meta.beta_integrations. Unset, absent or anything but an on-value means
-- off, so a new workspace, and every workspace that exists today, is off.
--
-- Every path that sets up a connection, probes one, or runs an action asks
-- this function FIRST -- the browser hiding a button is not a gate, and a
-- workspace that calls the endpoint directly is refused here, in the
-- database, under the caller's own session.
create or replace function public.silo_actions_enabled(p_company uuid default null)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select lower(btrim(coalesce(e.meta->>'ask_silo_actions', ''))) in ('on', 'true', 'enabled')
      from public.entities e
     where e.id = coalesce(p_company, public.active_company_id())
  ), false)
$$;

comment on function public.silo_actions_enabled(uuid) is
  'Is Ask SILO allowed to act outside SILO for this workspace? Reads entities.meta.ask_silo_actions (''on''/''true''/''enabled''); anything else, including unset, is FALSE. Off everywhere until a workspace is switched on by data -- never a company named in code. Asked by connection setup, by approval, and by the runner before any outside call. 20261205031000.';

revoke all on function public.silo_actions_enabled(uuid) from public, anon, silo_revoked;
grant execute on function public.silo_actions_enabled(uuid) to authenticated, service_role;

-- -- 1. Connected MCP servers -------------------------------------------------

create table if not exists public.silo_mcp_connections (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  label text not null,
  server_url text not null,
  -- 'bearer' is the only kind today: the token the vendor's own sign-in gave
  -- the person, pasted or stored by the connect flow. Kept as a column rather
  -- than an enum so an OAuth-refresh kind can be added without a rewrite.
  auth_kind text not null default 'bearer',
  auth_token text,
  -- Whether a token is stored, derived and STORED so that the read path
  -- never references auth_token at all. The page needs to know a connection
  -- has a credential; nothing outside the service role may see the
  -- credential, and a column-level grant cannot be given on a column a
  -- query still reads to compute something else.
  has_token boolean not null generated always as
    (auth_token is not null and btrim(auth_token) <> '') stored,

  -- The tools SILO may call on this server, by name. Empty means none: an
  -- allowlist, never "whatever it offers", because a server's tool list can
  -- change under us between one call and the next.
  tool_allowlist text[] not null default '{}'::text[],
  -- The subset of those that CHANGE something outside SILO. A tool in here is
  -- only ever called from an approved silo_action_requests row.
  write_allowlist text[] not null default '{}'::text[],

  enabled boolean not null default false,

  last_ok_at timestamptz,
  last_error text,
  last_checked_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  -- WHOSE connection this is. A person connects their own work account, and
  -- only they act through it: this is the default and the model. NULL means a
  -- shared workspace connection, which an admin configures on purpose (a
  -- shared orders@ mailbox, a read-only data server) and which everyone in
  -- the workspace may use. The ownership is enforced by the policy below and
  -- re-checked by the runner, because an admin managing connector policy must
  -- not thereby be able to send from somebody else's mailbox.
  owner_user_id uuid references auth.users(id) on delete cascade,
  is_shared boolean not null generated always as (owner_user_id is null) stored,

  constraint silo_mcp_connections_label_len check (length(btrim(label)) between 1 and 80),
  constraint silo_mcp_connections_auth_kind_check check (auth_kind in ('bearer')),
  -- Hosted servers only. A localhost or http:// server cannot be reached from
  -- a hosted product, and pretending otherwise fails at call time instead of
  -- at connect time.
  constraint silo_mcp_connections_url_https check (server_url ~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?(/|$)'),
  constraint silo_mcp_connections_url_len check (length(server_url) <= 500),
  constraint silo_mcp_connections_writes_subset
    check (write_allowlist <@ tool_allowlist)
);

comment on table public.silo_mcp_connections is
  'A hosted MCP server this workspace connected, with the token its own sign-in produced and an explicit allowlist of the tools SILO may call on it. SILO acts as the client: the vendor sees the workspace''s credential, not SILO''s. auth_token is readable by the service role alone; the browser reads silo_mcp_connections_v. 20261205031000.';
comment on column public.silo_mcp_connections.tool_allowlist is
  'The only tool names SILO will call on this server. A server''s advertised list can change between calls, so the allowlist is stored here and checked at call time, never taken from the server''s own tools/list.';
comment on column public.silo_mcp_connections.write_allowlist is
  'The allowlisted tools that change something outside SILO. One of these is only ever called to execute an APPROVED silo_action_requests row -- never during an ordinary question.';

-- Idempotent: a database that already has the table from an earlier run of
-- this file gains the derived column here rather than in the create above.
alter table public.silo_mcp_connections
  add column if not exists has_token boolean not null generated always as
    (auth_token is not null and btrim(auth_token) <> '') stored;
alter table public.silo_mcp_connections
  add column if not exists owner_user_id uuid references auth.users(id) on delete cascade;
alter table public.silo_mcp_connections
  add column if not exists is_shared boolean not null generated always as
    (owner_user_id is null) stored;

create index if not exists silo_mcp_connections_company_idx
  on public.silo_mcp_connections (company_entity_id, enabled);

-- Two people may each have a connection called "Gmail": the name is theirs,
-- not the workspace's. Shared ones (owner null) are unique on their own.
drop index if exists public.silo_mcp_connections_company_label_unique;
create unique index if not exists silo_mcp_connections_owner_label_unique
  on public.silo_mcp_connections (company_entity_id, coalesce(owner_user_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(label)));

alter table public.silo_mcp_connections enable row level security;

-- The table holds a live third-party credential, so no browser role reads it
-- at all -- not even an admin's. Reading is the view below; writing is the
-- RPCs below that; the edge function that calls a server reads the token with
-- the service role after it has checked the caller.
revoke all on public.silo_mcp_connections from anon, authenticated;

-- RLS decides WHICH ROWS; the grant decides whether the role may read at all.
-- The view is security_invoker, so without this grant every signed-in read of
-- silo_mcp_connections_v is a permission denied -- a policy is not a
-- privilege. The grant is per COLUMN and auth_token is not among them, so the
-- credential stays unreadable by any browser role, and a query that so much
-- as mentions that column is refused by Postgres rather than by a convention.
grant select (id, company_entity_id, label, server_url, auth_kind, has_token,
              owner_user_id, is_shared,
              tool_allowlist, write_allowlist, enabled, last_ok_at, last_error,
              last_checked_at, created_at, updated_at, created_by)
  on public.silo_mcp_connections to authenticated;

create or replace view public.silo_mcp_connections_v
with (security_invoker = true) as
select c.id,
       c.company_entity_id,
       c.label,
       c.server_url,
       c.auth_kind,
       c.has_token,
       c.owner_user_id,
       c.is_shared,
       coalesce(c.owner_user_id = auth.uid(), false) as is_mine,
       c.tool_allowlist,
       c.write_allowlist,
       c.enabled,
       c.last_ok_at,
       c.last_error,
       c.last_checked_at,
       c.created_at,
       c.updated_at
  from public.silo_mcp_connections c
 where c.company_entity_id = public.active_company_id()
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());

comment on view public.silo_mcp_connections_v is
  'silo_mcp_connections without the token: what the Integrations page lists. security_invoker, so the underlying table''s own RLS applies -- and the table grants nothing to the browser, so this view is the only read path. 20261205031000.';

-- security_invoker means the view needs a policy on the table to read
-- through. Select is allowed for the company's own rows; the view's column
-- list is what keeps the token out.
drop policy if exists silo_mcp_connections_select on public.silo_mcp_connections;
-- Your own connections and the workspace's shared ones. Not a colleague's:
-- an admin may manage connector policy without being able to use somebody
-- else's work account, which is the whole point of per-person connections.
create policy silo_mcp_connections_select on public.silo_mcp_connections
  for select to authenticated
  using (company_entity_id = public.active_company_id()
         and (owner_user_id is null or owner_user_id = auth.uid()));

grant select on public.silo_mcp_connections_v to authenticated;

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'attach_stamp_company_entity_id_triggers') then
    perform public.attach_stamp_company_entity_id_triggers();
  end if;
end $$;

-- Saving a connection carries a secret, so it goes through a definer RPC
-- rather than a table policy: the token is written, and never read back.
--
-- A connection is YOURS by default -- you connect your own work account and
-- only you act through it. p_shared makes it the workspace's instead, which
-- is an admin act and a deliberate one (a shared orders@ mailbox, a read-only
-- data server). Nobody, admin included, may edit or delete a connection
-- somebody else owns.
drop function if exists public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean);
create or replace function public.silo_mcp_connection_save(
  p_id uuid,
  p_label text,
  p_server_url text,
  p_tool_allowlist text[],
  p_write_allowlist text[],
  p_auth_token text default null,
  p_enabled boolean default null,
  p_shared boolean default false)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.active_company_id();
  v_id      uuid;
  v_tools   text[] := coalesce(p_tool_allowlist, '{}'::text[]);
  v_writes  text[] := coalesce(p_write_allowlist, '{}'::text[]);
  v_token   text := nullif(btrim(coalesce(p_auth_token, '')), '');
  v_shared  boolean := coalesce(p_shared, false);
  v_owner   uuid;
begin
  if v_company is null then
    raise exception 'no_active_company: pick a workspace first' using errcode = 'check_violation';
  end if;
  -- The pilot gate, before anything is written. A workspace that is not
  -- switched on cannot connect a server even by calling this RPC directly.
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;
  -- A shared connection is the workspace's, so only an admin may make one.
  -- Connecting your own account is not an admin act: it is the normal case.
  if v_shared and not public.is_admin_user() then
    raise exception 'not_permitted: only an admin can connect a server for the whole workspace'
      using errcode = 'insufficient_privilege';
  end if;
  if not (v_writes <@ v_tools) then
    raise exception 'write_not_allowlisted: every write tool must also be in the allowlist'
      using errcode = 'check_violation';
  end if;

  if p_id is null then
    insert into public.silo_mcp_connections
      (company_entity_id, label, server_url, tool_allowlist, write_allowlist,
       auth_token, enabled, created_by, owner_user_id)
    values
      (v_company, btrim(p_label), btrim(p_server_url), v_tools, v_writes,
       v_token, coalesce(p_enabled, false), auth.uid(),
       case when v_shared then null else auth.uid() end)
    returning id into v_id;
    return v_id;
  end if;

  -- Editing: only your own, or a shared one if you are an admin. A row
  -- somebody else owns reads as unknown, because it is none of this
  -- caller's business that it exists.
  select owner_user_id into v_owner
    from public.silo_mcp_connections
   where id = p_id and company_entity_id = v_company;
  if not found then
    raise exception 'unknown_connection: no such connection in this workspace'
      using errcode = 'check_violation';
  end if;
  if v_owner is distinct from auth.uid() and not (v_owner is null and public.is_admin_user()) then
    raise exception 'not_yours: that connection belongs to somebody else'
      using errcode = 'insufficient_privilege';
  end if;

  update public.silo_mcp_connections
     set label = btrim(p_label),
         server_url = btrim(p_server_url),
         tool_allowlist = v_tools,
         write_allowlist = v_writes,
         -- A save that sends no token keeps the stored one: the form never
         -- shows it, so an edit of the label must not blank it.
         auth_token = coalesce(v_token, auth_token),
         enabled = coalesce(p_enabled, enabled),
         updated_at = now()
   where id = p_id
     and company_entity_id = v_company
  returning id into v_id;
  if v_id is null then
    raise exception 'unknown_connection: no such connection in this workspace'
      using errcode = 'check_violation';
  end if;
  return v_id;
end;
$$;

comment on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean) is
  'Create or update one connected MCP server. It belongs to the CALLER by default -- their own work account, usable by them alone; p_shared makes it the workspace''s, which only an admin may do. Nobody can edit a connection somebody else owns. The token is write-only: omitting it keeps the stored one, and nothing reads it back to a browser. 20261205031000.';

revoke all on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean)
  from public, anon, silo_revoked;
grant execute on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean) to authenticated;

create or replace function public.silo_mcp_connection_remove(p_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.active_company_id();
  v_rows    integer;
begin
  if v_company is null then
    raise exception 'no_active_company: pick a workspace first' using errcode = 'check_violation';
  end if;
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;
  -- Your own, always. A shared one, if you are an admin. Somebody else's,
  -- never: removing it would take their account out from under them, and an
  -- admin's authority is over workspace policy, not over a colleague's
  -- mailbox.
  delete from public.silo_mcp_connections
   where id = p_id and company_entity_id = v_company
     and (owner_user_id = auth.uid()
          or (owner_user_id is null and public.is_admin_user()));
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

comment on function public.silo_mcp_connection_remove(uuid) is
  'Remove one connected MCP server, token and all: your own, or a shared one if you are an admin. Never somebody else''s. Returns false when there was nothing this caller could remove. 20261205031000.';

revoke all on function public.silo_mcp_connection_remove(uuid) from public, anon, silo_revoked;
grant execute on function public.silo_mcp_connection_remove(uuid) to authenticated;

-- -- 2. Actions a person approves in chat -----------------------------------

create table if not exists public.silo_action_requests (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  -- The two capabilities this PR ships. The next PR replaces this check with
  -- a foreign key to the capability registry; the names do not change.
  capability text not null,

  -- What the person is being asked to approve, in their own terms, written
  -- down BEFORE it happens: title is the one line on the card, detail is the
  -- structured version the card renders and the run reads back.
  title text not null,
  detail jsonb not null default '{}'::jsonb,

  -- What it acts on, so one open proposal per thing is enforceable.
  target_table text,
  target_id uuid,

  connection_id uuid references public.silo_mcp_connections(id) on delete set null,

  status text not null default 'proposed',

  requested_by uuid not null references auth.users(id) on delete cascade,
  requested_at timestamptz not null default now(),
  -- A proposal nobody answers goes away. It does not become a queue.
  expires_at timestamptz not null default (now() + interval '30 minutes'),

  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  -- True when the person changed something on the card before approving.
  user_edited boolean not null default false,

  settled_at timestamptz,
  result jsonb,
  error text,
  attempts integer not null default 0,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint silo_action_requests_capability_check
    check (capability in ('send_po_email', 'file_invoice_as_payment_request')),
  constraint silo_action_requests_status_check
    check (status in ('proposed', 'approved', 'running', 'done', 'failed', 'expired', 'cancelled')),
  constraint silo_action_requests_title_len check (length(btrim(title)) between 1 and 200),
  constraint silo_action_requests_error_len check (error is null or length(error) <= 2000),
  -- Done or failed means settled, and settled means it stopped.
  constraint silo_action_requests_settled_shape
    check ((status in ('done', 'failed')) = (settled_at is not null)),
  constraint silo_action_requests_approved_shape
    check (status in ('proposed', 'expired', 'cancelled') or (approved_by is not null and approved_at is not null))
);

comment on table public.silo_action_requests is
  'One action a person was asked to approve in Ask SILO: what will happen, written down before it happens, and who approved it. Nothing executes from a model turn alone -- status leaves ''proposed'' only when a person approves, and an unanswered proposal expires rather than queuing. 20261205031000.';
comment on column public.silo_action_requests.detail is
  'The structured proposal the card shows and the run reads back: for send_po_email the recipient, cc list, subject and body as a person approved them. The run never re-derives what to do from a model turn.';
comment on column public.silo_action_requests.expires_at is
  'A proposal nobody answered stops being offered. The product rule is one suggestion at a time, not a pile of drafts, so staleness is a column and not a cleanup job.';

-- One open proposal per thing. Two "send PO 341" cards is how a factory gets
-- two emails.
create unique index if not exists silo_action_requests_one_open_per_target
  on public.silo_action_requests (company_entity_id, capability, target_id)
  where status in ('proposed', 'approved', 'running') and target_id is not null;

create index if not exists silo_action_requests_company_status_idx
  on public.silo_action_requests (company_entity_id, status, requested_at desc);

alter table public.silo_action_requests enable row level security;

-- Reading: the company's own rows, like any other operational table.
drop policy if exists silo_action_requests_select on public.silo_action_requests;
-- Explicit, not inherited. Supabase's default privileges happen to grant the
-- browser roles on a new public table, but a policy is not a privilege and a
-- table whose privileges came from a default is a table nobody decided about.
-- Each of these matches a policy below, and nothing more: no delete anywhere,
-- and no write at all on a run or a stored result, which only SILO writes.
grant select, insert, update on public.silo_action_requests to authenticated;
revoke all on public.silo_action_requests from anon;

create policy silo_action_requests_select on public.silo_action_requests
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- Proposing: the asking person, for their own company. A proposal changes
-- nothing outside SILO, so this is the ordinary authority; the capability's
-- own authority is checked when it RUNS (and again by the function that does
-- the work), which is where it matters.
drop policy if exists silo_action_requests_insert on public.silo_action_requests;
create policy silo_action_requests_insert on public.silo_action_requests
  for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and public.silo_actions_enabled(company_entity_id)
    and requested_by = auth.uid()
    and status = 'proposed'
    and approved_by is null
    and settled_at is null);

-- Cancelling or editing your own open proposal. Approving does NOT happen
-- here: it goes through silo_action_approve() below, which is what records
-- the approver and hands the row to the runner.
drop policy if exists silo_action_requests_cancel on public.silo_action_requests;
create policy silo_action_requests_cancel on public.silo_action_requests
  for update to authenticated
  using (company_entity_id = public.active_company_id()
         and requested_by = auth.uid()
         and status = 'proposed')
  with check (company_entity_id = public.active_company_id()
              and status in ('proposed', 'cancelled'));

-- -- 3. One row per attempt --------------------------------------------------

create table if not exists public.silo_action_runs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  action_request_id uuid not null references public.silo_action_requests(id) on delete cascade,

  connection_id uuid references public.silo_mcp_connections(id) on delete set null,
  tool_name text,

  -- The key the outside call is made under, so a retry collapses onto the
  -- first attempt instead of sending twice.
  idempotency_key text not null,

  outcome text not null default 'running',
  -- What the outside system gave back that a person could look up: a message
  -- id, a row id, a reference. The thing that makes "did it send?" checkable.
  evidence text,
  error text,
  -- When the data this run acted on, or produced, was true.
  as_of timestamptz,

  started_at timestamptz not null default now(),
  finished_at timestamptz,

  constraint silo_action_runs_outcome_check
    check (outcome in ('running', 'ok', 'error', 'refused', 'timeout')),
  constraint silo_action_runs_evidence_len check (evidence is null or length(evidence) <= 500),
  constraint silo_action_runs_error_len check (error is null or length(error) <= 2000),
  constraint silo_action_runs_finished_shape
    check ((outcome = 'running') = (finished_at is null))
);

comment on table public.silo_action_runs is
  'One row per ATTEMPT at an approved action: which connection and tool, under which idempotency key, what came back, and when. A run that never confirms stays ''running'' and is an exception on the owning page -- SILO does not assume a send that timed out. 20261205031000.';
comment on column public.silo_action_runs.idempotency_key is
  'The key the outside call carries. A retry reuses it so the far side collapses the second attempt onto the first; a new key would be a second email.';

create unique index if not exists silo_action_runs_key_unique
  on public.silo_action_runs (action_request_id, idempotency_key);

create index if not exists silo_action_runs_company_idx
  on public.silo_action_runs (company_entity_id, started_at desc);

alter table public.silo_action_runs enable row level security;

drop policy if exists silo_action_runs_select on public.silo_action_runs;
grant select on public.silo_action_runs to authenticated;
revoke all on public.silo_action_runs from anon;

create policy silo_action_runs_select on public.silo_action_runs
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- Runs are written by the runner with the service role, after it has checked
-- the caller. No browser insert: a run row is a claim about what SILO did.

-- -- 4. What a connected server returned ------------------------------------

create table if not exists public.silo_mcp_results (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  connection_id uuid references public.silo_mcp_connections(id) on delete set null,

  -- Where it came from, kept as text as well as the id: a connection can be
  -- removed, and the row still has to say what its source was.
  source text not null,
  tool_name text not null,
  args_digest text,

  payload jsonb not null,
  -- When the payload was true. NULL means the server did not say, which is
  -- not the same as now.
  as_of timestamptz,

  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,

  constraint silo_mcp_results_source_len check (length(btrim(source)) between 1 and 120),
  constraint silo_mcp_results_tool_len check (length(btrim(tool_name)) between 1 and 120)
);

comment on table public.silo_mcp_results is
  'What a connected MCP server returned, kept with its source and an as_of so the next question is answered from SILO''s stored copy instead of re-fetched. A connected server is a source with a timestamp, never authoritative over SILO''s own reconciled data. 20261205031000.';
comment on column public.silo_mcp_results.as_of is
  'When the payload was true, as the server stated it. NULL means it did not say -- which is not the same as now, and must not be coalesced to it.';

create index if not exists silo_mcp_results_company_tool_idx
  on public.silo_mcp_results (company_entity_id, tool_name, created_at desc);

alter table public.silo_mcp_results enable row level security;

drop policy if exists silo_mcp_results_select on public.silo_mcp_results;
grant select on public.silo_mcp_results to authenticated;
revoke all on public.silo_mcp_results from anon;

create policy silo_mcp_results_select on public.silo_mcp_results
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- -- 5. Approving an action --------------------------------------------------
--
-- The approval is its own statement, not an UPDATE policy: it records WHO
-- approved, refuses a stale or already-answered proposal, and is the only way
-- a row leaves 'proposed' towards running.
create or replace function public.silo_action_approve(
  p_id uuid,
  p_detail jsonb default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.active_company_id();
  v_user    uuid := auth.uid();
  v_row     public.silo_action_requests;
  v_edited  boolean;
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

  -- The capability's own authority, checked against the APPROVER -- not the
  -- person who asked the question, and not the model.
  if v_row.capability = 'send_po_email' then
    if v_row.target_id is null
       or not public.silo_api_may_set_po_status(v_user, v_company, v_row.target_id) then
      raise exception 'not_permitted: you may not act on that purchase order in SILO'
        using errcode = 'insufficient_privilege';
    end if;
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
$$;

comment on function public.silo_action_approve(uuid, jsonb) is
  'A person approves one open action in Ask SILO: records who and when, keeps any edit they made, refuses a stale or already-answered proposal, and is the only route from ''proposed'' towards running. Pressing twice returns the first approval. 20261205031000.';

revoke all on function public.silo_action_approve(uuid, jsonb) from public, anon, silo_revoked;
grant execute on function public.silo_action_approve(uuid, jsonb) to authenticated;

-- A proposal that went stale stops being offered. Called by the runner and by
-- the chat function; cheap enough to run on a read path.
create or replace function public.silo_action_expire_stale()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.silo_action_requests
     set status = 'expired', updated_at = now()
   where status = 'proposed'
     and expires_at <= now()
     and company_entity_id = public.active_company_id();
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

comment on function public.silo_action_expire_stale() is
  'Marks the active company''s unanswered, stale proposals expired. Staleness is a column, so this is tidying rather than the rule itself. 20261205031000.';

revoke all on function public.silo_action_expire_stale() from public, anon, silo_revoked;
grant execute on function public.silo_action_expire_stale() to authenticated;

-- -- 6. The first-party purchase-order email path ---------------------------
--
-- Twins of the integration RPCs, same table and same authority. The runner
-- calls these with the service role AFTER it has checked the caller's JWT, so
-- the user and company are passed in and verified here rather than read from
-- auth.uid() (which is null under the service role).

create or replace function public.silo_action_po_email_claim(
  p_user uuid,
  p_company uuid,
  p_po_header_id uuid,
  p_idempotency_key text)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_e      record;
  v_raw    text;
  v_key    text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_step   text;
  v_replay boolean := false;
begin
  if v_key is null then
    raise exception 'idempotency_key_required: a claim must carry the key its send will be made under'
      using errcode = 'check_violation';
  end if;
  if length(v_key) > 100 then
    raise exception 'invalid_idempotency_key: keep it under 100 characters' using errcode = 'check_violation';
  end if;

  -- The pilot gate again, at the last door before an outside call: the
  -- runner checks it under the caller's own session, and this check holds
  -- even if something reached here with the service role.
  if not public.silo_actions_enabled(p_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;

  -- The caller says who it is acting for; this function decides whether that
  -- is true. Both checks matter: the person must be in that company NOW, and
  -- must be allowed to move that purchase order today.
  if not exists (select 1 from public.profiles p
                  where p.id = p_user and p.active_company_id = p_company and p.is_active) then
    raise exception 'not_in_company: that person is not working in that workspace'
      using errcode = 'insufficient_privilege';
  end if;
  if not public.silo_api_may_set_po_status(p_user, p_company, p_po_header_id) then
    raise exception 'not_permitted: that person may not act on this purchase order in SILO'
      using errcode = 'insufficient_privilege';
  end if;

  v_step := public.po_vendor_send_step(p_company);

  select e.* into v_e
    from public.po_vendor_emails e
   where e.company_entity_id = p_company
     and e.po_header_id = p_po_header_id
     and e.status in ('queued', 'claimed')
   order by e.queued_at
   for update
   limit 1;

  if v_e.id is null then
    raise exception 'nothing_queued: no purchase-order email is waiting for that PO. A person queues it in SILO first.'
      using errcode = 'check_violation';
  end if;

  -- Already claimed: only this path's own claim, under this same key, can be
  -- handed back. A claim an outside connection holds is NOT taken from it.
  if v_e.status = 'claimed' then
    if v_e.claimed_by_grant_id is not null then
      raise exception 'claimed_elsewhere: a connected application is holding that email. Put it back in SILO first.'
        using errcode = 'insufficient_privilege';
    end if;
    if coalesce(v_e.idempotency_key, '') <> v_key then
      raise exception 'claimed_already: that email is already being sent under another key.'
        using errcode = 'check_violation';
    end if;
    v_replay := true;
  end if;

  v_raw := encode(extensions.gen_random_bytes(32), 'hex');

  update public.po_vendor_emails
     set status = 'claimed',
         claimed_at = coalesce(claimed_at, now()),
         claimed_by_grant_id = null,
         claimed_by_app = 'ask_silo',
         idempotency_key = v_key,
         doc_token_hash = encode(extensions.digest(v_raw, 'sha256'), 'hex'),
         doc_token_expires_at = now() + interval '24 hours',
         updated_at = now()
   where id = v_e.id;

  if not v_replay then
    insert into public.silo_api_writes
      (company_entity_id, grant_id, user_id, via, kind, target_id, idempotency_key)
    values
      (p_company, null, p_user, 'ask_silo', 'po_email_claim', v_e.id, v_key);
  end if;

  return json_build_object(
    'draft_id', v_e.id,
    'po_header_id', v_e.po_header_id,
    'to', v_e.to_email,
    'cc', to_jsonb(v_e.cc_emails),
    'subject', v_e.subject,
    'body', v_e.body,
    'replayed', v_replay,
    'moves_po_to', v_step,
    'attachment', json_build_object(
      'filename', (select coalesce(nullif(btrim(coalesce(h.po_name, '')), ''), 'purchase-order') || '.pdf'
                     from public.po_headers h where h.id = v_e.po_header_id),
      'media_type', 'application/pdf',
      'url_path', '/functions/v1/po-document?t=' || v_raw,
      'expires_at', now() + interval '24 hours'));
end;
$$;

comment on function public.silo_action_po_email_claim(uuid, uuid, uuid, text) is
  'First-party twin of silo_api_po_emails_to_send: claims ONE queued purchase-order email for SILO itself to send from the person''s own connected mailbox, under the idempotency key the send will carry. Same table, same authority (silo_api_may_set_po_status) and same single-use document token as the integration path; it leaves claimed_by_grant_id NULL and stamps ''ask_silo'', which is also what stops either path taking the other''s claim. Service role only -- the caller''s JWT is checked by the function that calls it. 20261205031000.';

revoke all on function public.silo_action_po_email_claim(uuid, uuid, uuid, text)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_action_po_email_claim(uuid, uuid, uuid, text) to service_role;

create or replace function public.silo_action_po_email_mark_sent(
  p_user uuid,
  p_company uuid,
  p_draft_id uuid,
  p_evidence text,
  p_sent_via text default 'ask_silo')
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_e        record;
  v_evidence text := btrim(coalesce(p_evidence, ''));
  v_via      text := left(nullif(btrim(coalesce(p_sent_via, '')), ''), 120);
  v_step     text;
  v_moved    boolean := false;
  v_why      text;
  v_rows     integer;
begin
  if v_evidence = '' then
    raise exception 'evidence_required: pass the sent message''s id, so a person can look it up'
      using errcode = 'check_violation';
  end if;
  if length(v_evidence) > 500 then
    raise exception 'invalid_evidence: keep the evidence under 500 characters' using errcode = 'check_violation';
  end if;

  select e.* into v_e
    from public.po_vendor_emails e
   where e.id = p_draft_id and e.company_entity_id = p_company;
  if v_e.id is null then
    raise exception 'unknown_draft: no such queued purchase-order email in this workspace'
      using errcode = 'check_violation';
  end if;

  if v_e.status = 'sent' then
    return json_build_object('recorded', true, 'replayed', true, 'draft_id', v_e.id,
      'po_header_id', v_e.po_header_id, 'sent_at', v_e.sent_at,
      'evidence', v_e.sent_evidence, 'via', v_e.sent_via);
  end if;

  -- Only this path's own claim. An email a connected application is holding
  -- is recorded by that application, with its own grant.
  if v_e.status <> 'claimed' or v_e.claimed_by_grant_id is not null then
    raise exception 'not_claimed: SILO is not holding that email, so it cannot record it as sent'
      using errcode = 'insufficient_privilege';
  end if;

  update public.po_vendor_emails
     set status = 'sent',
         sent_at = now(),
         sent_evidence = v_evidence,
         sent_via = coalesce(v_via, 'ask_silo'),
         doc_token_hash = null,
         doc_token_expires_at = null,
         updated_at = now()
   where id = v_e.id
     and status = 'claimed';
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'draft_moved: that email changed while this was being recorded.'
      using errcode = 'check_violation';
  end if;

  -- The PO moves on, when the company has a step for it and the person may
  -- move it. Either failing is reported, never silent: the send IS recorded.
  v_step := public.po_vendor_send_step(p_company);
  if v_step is null then
    v_why := 'This workspace has no step that means the factory has the order, so the PO was left where it is.';
  elsif not public.silo_api_may_set_po_status(p_user, p_company, v_e.po_header_id) then
    v_why := 'You may not change this purchase order in SILO, so its step was left alone.';
  else
    update public.po_headers
       set status = v_step
     where id = v_e.po_header_id
       and company_entity_id = p_company
       and status is distinct from v_step;
    get diagnostics v_rows = row_count;
    v_moved := v_rows > 0;
    if not v_moved then v_why := 'The purchase order was already at that step.'; end if;
  end if;

  return json_build_object(
    'recorded', true, 'replayed', false,
    'draft_id', v_e.id, 'po_header_id', v_e.po_header_id,
    'sent_at', now(), 'evidence', v_evidence, 'via', coalesce(v_via, 'ask_silo'),
    'po_moved_to', case when v_moved then v_step end,
    'note', v_why,
    'open_in_silo', '/v2/factories.html');
end;
$$;

comment on function public.silo_action_po_email_mark_sent(uuid, uuid, uuid, text, text) is
  'First-party twin of silo_api_mark_po_email_sent: records a purchase-order email SILO sent from the person''s own connected mailbox, with the message id as evidence, retires the document link and moves the PO to the workspace''s vendor-send step when that step allows it. Refuses an email a connected application is holding. Calling it again returns the first record. Service role only. 20261205031000.';

revoke all on function public.silo_action_po_email_mark_sent(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_action_po_email_mark_sent(uuid, uuid, uuid, text, text) to service_role;

-- -- 7. Settling a run ------------------------------------------------------
--
-- The runner records its own attempt. Separate function so the shape of a
-- settled run is one definition: an outcome, a finish time, and evidence when
-- there is any.
-- One attempt, one winner. The row is the claim: whoever INSERTS it calls the
-- far side, and anybody else is told they lost and must not call. Returning
-- the existing id to both (the first version) meant two requests sharing one
-- row and each sending the email -- a JSON-RPC request id is not a vendor
-- idempotency key, so nothing downstream would have collapsed them.
drop function if exists public.silo_action_run_start(uuid, uuid, uuid, text, text);
create or replace function public.silo_action_run_start(
  p_company uuid,
  p_action_id uuid,
  p_connection_id uuid,
  p_tool_name text,
  p_idempotency_key text)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id       uuid;
  v_existing public.silo_action_runs;
begin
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
$$;

comment on function public.silo_action_run_start(uuid, uuid, uuid, text, text) is
  'Opens THE attempt row for an approved action under its idempotency key, and says whether this caller is the one that opened it. acquired = false means another request holds the attempt: that caller must not call the far side, because one attempt is one send. Returns the existing attempt''s outcome so the loser can report it rather than repeat it. 20261205031000.';

revoke all on function public.silo_action_run_start(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_action_run_start(uuid, uuid, uuid, text, text) to service_role;

create or replace function public.silo_action_run_settle(
  p_run_id uuid,
  p_outcome text,
  p_evidence text default null,
  p_error text default null,
  p_result jsonb default null,
  p_as_of timestamptz default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_run    public.silo_action_runs;
  v_status text;
begin
  if p_outcome not in ('ok', 'error', 'refused', 'timeout') then
    raise exception 'invalid_outcome: %', p_outcome using errcode = 'check_violation';
  end if;

  update public.silo_action_runs
     set outcome = p_outcome,
         evidence = left(nullif(btrim(coalesce(p_evidence, '')), ''), 500),
         error = left(nullif(btrim(coalesce(p_error, '')), ''), 2000),
         as_of = coalesce(p_as_of, now()),
         finished_at = now()
   where id = p_run_id
     and outcome = 'running'
  returning * into v_run;

  if v_run.id is null then
    -- Already settled: the first settlement stands. A late second one is not
    -- allowed to rewrite what happened.
    select * into v_run from public.silo_action_runs where id = p_run_id;
    if v_run.id is null then
      raise exception 'unknown_run: no such run' using errcode = 'check_violation';
    end if;
    return json_build_object('run_id', v_run.id, 'outcome', v_run.outcome, 'replayed', true);
  end if;

  -- 'ok' settles the action. Anything else leaves it failed with the reason:
  -- a timeout is NOT a success and not a silent retry -- it is an exception a
  -- person sees, because the far side may or may not have acted.
  v_status := case when p_outcome = 'ok' then 'done' else 'failed' end;

  update public.silo_action_requests
     set status = v_status,
         settled_at = now(),
         result = coalesce(p_result, result),
         error = case when p_outcome = 'ok' then null
                      else left(nullif(btrim(coalesce(p_error, '')), ''), 2000) end,
         updated_at = now()
   where id = v_run.action_request_id;

  return json_build_object('run_id', v_run.id, 'outcome', p_outcome, 'action_status', v_status, 'replayed', false);
end;
$$;

comment on function public.silo_action_run_settle(uuid, text, text, text, jsonb, timestamptz) is
  'Settles one attempt and its action: ''ok'' with the evidence a person can look up, anything else failed with the reason. The first settlement stands -- a late second one cannot rewrite what happened -- and a timeout settles as failed rather than being retried silently, because the far side may already have acted. 20261205031000.';

revoke all on function public.silo_action_run_settle(uuid, text, text, text, jsonb, timestamptz)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_action_run_settle(uuid, text, text, text, jsonb, timestamptz) to service_role;

-- -- 8. Ask SILO's own map ---------------------------------------------------
-- New public tables mean the chat schema catalog has to be refreshed, or the
-- map Ask SILO reasons over does not know they exist.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'refresh_chat_schema_catalog') then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;

-- -- 9. Settling an action the browser performed ----------------------------
--
-- file_invoice_as_payment_request reaches nothing outside SILO: the work is
-- reading the document and handing the person the real Request Manager form
-- with the fields filled in, which happens on their own device. It still gets
-- a proposal, an approval and a settled record, so the audit does not have a
-- hole where the local capabilities are.
--
-- Deliberately narrow: only capabilities that act locally, only by the person
-- who approved it, and it can never mark an outside send as done -- that
-- claim may only come from the runner, which has the evidence.
create or replace function public.silo_action_settle_local(
  p_id uuid,
  p_outcome text,
  p_evidence text default null,
  p_result jsonb default null,
  p_error text default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.active_company_id();
  v_user    uuid := auth.uid();
  v_row     public.silo_action_requests;
  v_status  text;
begin
  if p_outcome not in ('ok', 'error') then
    raise exception 'invalid_outcome: %', p_outcome using errcode = 'check_violation';
  end if;

  select * into v_row
    from public.silo_action_requests
   where id = p_id and company_entity_id = v_company
   for update;
  if v_row.id is null then
    raise exception 'unknown_action: no such action in this workspace' using errcode = 'check_violation';
  end if;
  if v_row.capability <> 'file_invoice_as_payment_request' then
    raise exception 'not_local: that action is carried out by SILO itself, so only its run can settle it'
      using errcode = 'insufficient_privilege';
  end if;
  if v_row.approved_by is distinct from v_user then
    raise exception 'not_approver: only the person who approved it can record what happened'
      using errcode = 'insufficient_privilege';
  end if;
  if v_row.status in ('done', 'failed') then
    return json_build_object('id', v_row.id, 'status', v_row.status, 'replayed', true);
  end if;
  if v_row.status not in ('approved', 'running') then
    raise exception 'not_approved: that action has not been approved' using errcode = 'check_violation';
  end if;

  v_status := case when p_outcome = 'ok' then 'done' else 'failed' end;

  update public.silo_action_requests
     set status = v_status,
         settled_at = now(),
         attempts = attempts + 1,
         result = coalesce(p_result, result),
         error = case when p_outcome = 'ok' then null else left(nullif(btrim(coalesce(p_error, '')), ''), 2000) end,
         updated_at = now()
   where id = v_row.id;

  insert into public.silo_action_runs
    (company_entity_id, action_request_id, tool_name, idempotency_key, outcome, evidence, error, as_of, finished_at)
  values
    (v_company, v_row.id, 'local', v_row.id::text || ':' || (v_row.attempts + 1)::text,
     case when p_outcome = 'ok' then 'ok' else 'error' end,
     left(nullif(btrim(coalesce(p_evidence, '')), ''), 500),
     left(nullif(btrim(coalesce(p_error, '')), ''), 2000), now(), now())
  on conflict (action_request_id, idempotency_key) do nothing;

  return json_build_object('id', v_row.id, 'status', v_status, 'replayed', false);
end;
$$;

comment on function public.silo_action_settle_local(uuid, text, text, jsonb, text) is
  'Records what happened to an action SILO carried out on the person''s own device (file_invoice_as_payment_request), by the person who approved it. It cannot settle an action that reaches outside SILO -- that claim may only come from the runner, which holds the evidence. 20261205031000.';

revoke all on function public.silo_action_settle_local(uuid, text, text, jsonb, text)
  from public, anon, silo_revoked;
grant execute on function public.silo_action_settle_local(uuid, text, text, jsonb, text) to authenticated;
