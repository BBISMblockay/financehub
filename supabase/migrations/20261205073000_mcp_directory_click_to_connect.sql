-- 20261205073000 -- Click to connect: a directory, and a sign-in instead of a key.
--
-- 20261205031000 gave a workspace a way to connect an MCP server by typing its
-- URL and pasting a token the person had fetched from the vendor themselves.
-- That is the right primitive and the wrong front door. This migration adds
-- the two things that turn it into a product:
--
--   1. silo_mcp_catalog -- the directory, as DATA. A platform row per vendor:
--      its name, its category, the mark we draw for it, the server URL, and
--      which rung of the sign-in ladder it sits on. Adding a vendor is an
--      insert, not a release, and no vendor's name appears in code.
--
--   2. silo_mcp_oauth_states -- one single-use row per authorization request,
--      holding the PKCE verifier that must never reach the browser. Same
--      shape as klaviyo_oauth_states (20261109040000), for the same reasons,
--      including the single-statement consume the callback does.
--
-- plus the columns on silo_mcp_connections that an OAuth sign-in produces and
-- a token refresh needs, and the one flag that keeps an actions-only
-- connection out of the reporting path.
--
-- WHY A CURATED TABLE AND NOT A LIVE REGISTRY SEARCH. Measured against the
-- official MCP registry on 2026-12-05: a search for a well-known vendor
-- returns third-party RE-PUBLISHES of that vendor's server ahead of the
-- vendor's own namespace-verified entry, and several large vendors have no
-- verified entry at all. Putting that search in front of a customer would
-- offer them a stranger's proxy beside the real thing. The registry is how we
-- check who owns a namespace when adding a row; it is not the runtime source.
--
-- WHY A VENDOR SILO SYNCS NATIVELY IS NOT A TILE. Where SILO already has a
-- native integration, that integration is the one source of data and
-- reporting. A tile beside it would be a second answer to the same question.
-- Such a vendor still gets a row here -- its MCP server can carry ACTIONS the
-- native link does not cover -- but the row carries native_provider, and a row
-- with native_provider set is never in the directory: it is reached from that
-- integration's own row, and the connection it makes is actions-only.
--
-- Nothing here is specific to one company. The catalog is platform data every
-- workspace reads; a workspace's own connections are its rows.

-- -- 1. The directory ---------------------------------------------------------

create table if not exists public.silo_mcp_catalog (
  slug text primary key,
  name text not null,
  category text not null,

  server_url text not null,

  -- Which rung of the spec's registration ladder this vendor sits on.
  --   'discover'   -- read the server's own metadata and identify SILO with
  --                   its client document (CIMD), or register dynamically if
  --                   the authorization server offers only that. Nothing to
  --                   set up, at the vendor or here.
  --   'own_client' -- the authorization server supports neither, so the
  --                   CUSTOMER registers an application in their own account
  --                   and gives SILO its client id. Their IT does it once.
  -- The runner re-reads the live metadata either way: this column decides what
  -- the connect screen ASKS FOR, never what the flow trusts.
  sign_in_route text not null default 'discover',

  -- The mark drawn on the tile: one SVG path in a 24x24 viewBox, and the
  -- colour behind it. Held here rather than hot-linked, so nothing breaks
  -- when a vendor redesigns and no request leaves the page to fetch a logo.
  -- Null is fine: the page falls back to a lettered tile.
  mark_path text,
  mark_hex text,

  docs_url text,

  -- The native integration this vendor already has in SILO, if any, by the
  -- key that integration is known by. Set means: NOT in the directory, and a
  -- connection made from its own integration row is actions-only.
  native_provider text,

  -- How this row was checked, and when. A row is only added after its own
  -- metadata has been read -- this is where that is written down, so a stale
  -- row is visible as a stale row rather than as a fact.
  verified_note text not null default '',
  verified_at timestamptz,

  sort integer not null default 100,
  active boolean not null default true,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint silo_mcp_catalog_name_len check (length(btrim(name)) between 1 and 80),
  constraint silo_mcp_catalog_route_check check (sign_in_route in ('discover', 'own_client')),
  -- Hosted servers only, same rule as a connection's own URL: SILO is hosted
  -- and cannot reach a localhost or plain-http server.
  constraint silo_mcp_catalog_url_https check (server_url ~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?(/|$)'),
  constraint silo_mcp_catalog_url_len check (length(server_url) <= 500),
  constraint silo_mcp_catalog_mark_hex check (mark_hex is null or mark_hex ~ '^[0-9A-Fa-f]{6}$'),
  -- An SVG path, not markup. The page builds the <svg> itself, so a row can
  -- never introduce an element or an attribute into the page.
  constraint silo_mcp_catalog_mark_path check (mark_path is null or mark_path !~ '[<>]')
);

comment on table public.silo_mcp_catalog is
  'The AI tool server directory, as platform data: one row per vendor SILO lists, with the mark to draw, the server URL and which rung of the registration ladder it sits on. Every workspace reads it; platform admins write it. A row carrying native_provider is NOT in the directory -- that vendor already has a native integration in SILO, and its MCP server is reached from that integration''s own row for ACTIONS alone. 20261205073000.';
comment on column public.silo_mcp_catalog.sign_in_route is
  'What the connect screen asks for: ''discover'' (nothing -- SILO identifies itself with its client document, or registers dynamically) or ''own_client'' (the customer registers an app in their own account and supplies its client id). The flow re-reads the server''s live metadata regardless; this never decides what is trusted.';
comment on column public.silo_mcp_catalog.native_provider is
  'The key of the native SILO integration that already covers this vendor. Set means the vendor is excluded from the directory and reached from its own integration row instead, as an actions-only connection -- so a connected server can never become a second answer to a question SILO''s own reconciled data already answers.';
comment on column public.silo_mcp_catalog.mark_path is
  'One SVG path in a 24x24 viewBox. The page builds the element around it, so a row cannot inject markup; a row with no mark renders as a lettered tile.';

create index if not exists silo_mcp_catalog_directory_idx
  on public.silo_mcp_catalog (active, sort, name) where native_provider is null;

alter table public.silo_mcp_catalog enable row level security;

-- The directory is not secret and carries no credential: every signed-in
-- person reads it. Writing is the platform's, through the policy below --
-- a workspace admin administers their own workspace, not SILO's catalogue.
revoke all on public.silo_mcp_catalog from anon, authenticated;
-- A POLICY IS NOT A PRIVILEGE. The write policy below admits a platform
-- admin, but a policy only narrows what a grant already allows: without these
-- the policy is unreachable and curating the directory is impossible from any
-- browser session, platform admin or not. The grant is to `authenticated`
-- because that is the only role a signed-in session has; is_platform_admin()
-- in the policy is what actually decides. Found by running this migration on
-- real PostgreSQL as the signed-in user, which is the only thing that sees it.
grant select, insert, update, delete on public.silo_mcp_catalog to authenticated;

drop policy if exists silo_mcp_catalog_select on public.silo_mcp_catalog;
create policy silo_mcp_catalog_select on public.silo_mcp_catalog
  for select to authenticated
  using (true);

drop policy if exists silo_mcp_catalog_write on public.silo_mcp_catalog;
create policy silo_mcp_catalog_write on public.silo_mcp_catalog
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

-- What the directory panel reads: active rows that no native integration
-- already covers, in display order.
create or replace view public.silo_mcp_catalog_v
with (security_invoker = true) as
select c.slug,
       c.name,
       c.category,
       c.server_url,
       c.sign_in_route,
       c.mark_path,
       c.mark_hex,
       c.docs_url,
       c.sort
  from public.silo_mcp_catalog c
 where c.active
   and c.native_provider is null
 order by c.sort, c.name;

comment on view public.silo_mcp_catalog_v is
  'The directory as the Integrations page lists it: active catalog rows that no native SILO integration already covers. A natively covered vendor is deliberately absent -- it is offered from its own integration row, for actions only. 20261205073000.';

grant select on public.silo_mcp_catalog_v to authenticated;

-- -- 2. One authorization request in flight -----------------------------------
--
-- Holds the PKCE verifier and everything the callback must not take from the
-- query string. The service role alone touches it: the browser receives the
-- authorize URL and the nonce, never the verifier.

create table if not exists public.silo_mcp_oauth_states (
  nonce text primary key,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  -- WHOSE sign-in this is. The connection the callback writes belongs to this
  -- person, not to whoever happens to finish the redirect.
  user_id uuid not null references auth.users(id) on delete cascade,

  catalog_slug text references public.silo_mcp_catalog(slug) on delete set null,
  label text not null,
  server_url text not null,

  -- Discovered before the person was sent to the vendor, kept so the callback
  -- exchanges against the same authorization server it authorized against.
  issuer text not null,
  token_endpoint text not null,
  client_id text not null,
  client_secret text,
  scope text,
  code_verifier text not null,
  -- Which rung produced client_id: 'cimd', 'dcr' or 'own_client'. Recorded on
  -- the connection too, so "when is a developer application worth applying
  -- for" is a query rather than a guess.
  registration_route text not null,
  -- Which SILO page the person pressed Sign in on, so the vendor's redirect
  -- brings them back to it. A KEY, not a path: the callback maps it, so a
  -- request can never choose where the browser lands.
  return_page text not null default 'silo-chat'
    constraint silo_mcp_oauth_states_return_page
    check (return_page in ('silo-chat', 'integrations')),

  -- Replacing the sign-in of a connection that already exists, rather than
  -- making a new one. Set when a person presses Sign in again.
  connection_id uuid references public.silo_mcp_connections(id) on delete cascade,
  is_shared boolean not null default false,
  is_actions_only boolean not null default false,

  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',

  constraint silo_mcp_oauth_states_route_check
    check (registration_route in ('cimd', 'dcr', 'own_client'))
);

comment on table public.silo_mcp_oauth_states is
  'One in-flight MCP authorization request: the PKCE verifier and the authorization server it was discovered against, for the 10 minutes between sending a person to the vendor and the vendor sending them back. Service role only -- the verifier never reaches a browser. The callback consumes a row in ONE statement, so two callbacks cannot race on one nonce. 20261205073000.';

create index if not exists silo_mcp_oauth_states_expires_idx
  on public.silo_mcp_oauth_states (expires_at);

alter table public.silo_mcp_oauth_states enable row level security;
revoke all on public.silo_mcp_oauth_states from anon, authenticated;
-- No policy for any browser role on purpose: with RLS on and no policy, a
-- signed-in read returns nothing even if a grant were added by accident.

-- -- 3. What a sign-in leaves on the connection --------------------------------

alter table public.silo_mcp_connections
  add column if not exists catalog_slug text references public.silo_mcp_catalog(slug) on delete set null;
alter table public.silo_mcp_connections
  add column if not exists refresh_token text;
alter table public.silo_mcp_connections
  add column if not exists token_expires_at timestamptz;
alter table public.silo_mcp_connections
  add column if not exists oauth_issuer text;
alter table public.silo_mcp_connections
  add column if not exists oauth_client_id text;
alter table public.silo_mcp_connections
  add column if not exists oauth_client_secret text;
alter table public.silo_mcp_connections
  add column if not exists oauth_token_endpoint text;
alter table public.silo_mcp_connections
  add column if not exists oauth_scope text;
-- 'token' is the pasted-credential path that already exists; the other three
-- are the rungs of the sign-in ladder.
alter table public.silo_mcp_connections
  add column if not exists registration_route text not null default 'token';
-- A refresh that the vendor refused, or a 401 from the server itself. Set by
-- the runner, cleared by a fresh sign-in. The page shows it as "Sign in
-- again"; nothing is retried behind the person's back.
alter table public.silo_mcp_connections
  add column if not exists needs_reauth boolean not null default false;
-- The vendor already feeds SILO natively, so this connection exists for the
-- ACTIONS that link does not cover. It is never described to Ask SILO as a
-- source to read, and no tool of it may be allowlisted for reading.
alter table public.silo_mcp_connections
  add column if not exists is_actions_only boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'silo_mcp_connections_registration_route_check'
       and conrelid = 'public.silo_mcp_connections'::regclass)
  then
    alter table public.silo_mcp_connections
      add constraint silo_mcp_connections_registration_route_check
      check (registration_route in ('token', 'cimd', 'dcr', 'own_client'));
  end if;
end $$;

-- An actions-only connection may allowlist nothing that is not also a write:
-- the whole point is that it cannot be read from.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'silo_mcp_connections_actions_only_no_reads'
       and conrelid = 'public.silo_mcp_connections'::regclass)
  then
    alter table public.silo_mcp_connections
      add constraint silo_mcp_connections_actions_only_no_reads
      check (not is_actions_only or tool_allowlist <@ write_allowlist);
  end if;
end $$;

-- The two new secrets join auth_token in being readable by the service role
-- alone. The browser's grant is per column and names neither, so a query that
-- so much as mentions one is refused by Postgres rather than by a convention.
-- Dynamic for the same reason the view below is: a column-level grant
-- REPLACES the previous one, so spelling the list out statically would strip
-- sender_address (20261205060000, in flight) if this file applied second.
do $$
declare
  v_cols text := 'id, company_entity_id, label, server_url, auth_kind, has_token, '
              || 'owner_user_id, is_shared, catalog_slug, registration_route, '
              || 'needs_reauth, is_actions_only, token_expires_at, oauth_issuer, '
              || 'oauth_scope, tool_allowlist, write_allowlist, enabled, last_ok_at, '
              || 'last_error, last_checked_at, created_at, updated_at, created_by';
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'silo_mcp_connections'
       and column_name = 'sender_address')
  then
    v_cols := v_cols || ', sender_address';
  end if;
  execute 'revoke all on public.silo_mcp_connections from anon, authenticated';
  execute format('grant select (%s) on public.silo_mcp_connections to authenticated', v_cols);
end $$;

-- Recreated here because it gains six columns.
--
-- DROP, not `create or replace`: PostgreSQL lets a replace ADD columns at the
-- end and nothing else, so inserting catalog_slug and its neighbours before
-- tool_allowlist fails with "cannot change name of view column". Found by
-- running this migration on real PostgreSQL rather than reading it. Dropping
-- takes the grant with it, which is why the grant is re-stated below.
--
-- 20261205060000, in flight on another branch, used to rebuild this view too;
-- it now reads the sending address through a view of its own and never names
-- this one, so there is no ordering constraint between the two files. The
-- COLUMN GRANT above stays conditional, because that view is security_invoker
-- over this same table and still needs the privilege.
do $$
begin
  execute 'drop view if exists public.silo_mcp_connections_v';
  execute $v$
    create view public.silo_mcp_connections_v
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
           c.catalog_slug,
           c.registration_route,
           c.needs_reauth,
           c.is_actions_only,
           c.token_expires_at,
           c.oauth_scope,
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
       and (c.owner_user_id is null or c.owner_user_id = auth.uid())
  $v$;
end $$;

comment on view public.silo_mcp_connections_v is
  'silo_mcp_connections without its three secrets (auth_token, refresh_token, oauth_client_secret): what the Connect AI page lists. security_invoker, so the underlying table''s own RLS applies -- and the table grants the browser nothing, so this view is the only read path. 20261205073000.';

grant select on public.silo_mcp_connections_v to authenticated;

-- -- 4. Reading the catalog server-side ---------------------------------------
--
-- The start function needs the row behind a slug under the CALLER's session,
-- so a person cannot start a sign-in to a URL of their own choosing by
-- passing a slug that does not exist. It is a plain read of a table they may
-- already read; it exists so the URL comes from the catalog, never from the
-- request body.

-- SETOF, not a bare composite: a function declared `returns
-- public.silo_mcp_catalog` whose select matches nothing still answers ONE row
-- with every column null, which reaches the caller as a truthy object and a
-- null server address rather than as "no such vendor". SETOF answers no rows.
drop function if exists public.silo_mcp_catalog_entry(text);
create or replace function public.silo_mcp_catalog_entry(p_slug text)
returns setof public.silo_mcp_catalog
language sql
stable
security invoker
set search_path = ''
as $$
  select c.* from public.silo_mcp_catalog c
   where c.slug = p_slug and c.active
$$;

comment on function public.silo_mcp_catalog_entry(text) is
  'One catalog row by slug, under the caller''s own session. The connect flow takes the server URL from here and never from its caller, so a slug cannot be used to point SILO at an arbitrary host. 20261205073000.';

revoke all on function public.silo_mcp_catalog_entry(text) from public, anon, silo_revoked;
grant execute on function public.silo_mcp_catalog_entry(text) to authenticated, service_role;

-- -- 4b. May this person share a connection with the whole workspace? ---------
--
-- silo_mcp_connection_save() asks is_admin_user(), which judges the CALLER's
-- own session and their active company. A sign-in cannot: the vendor's
-- redirect reaches mcp-oauth-callback minutes later carrying no SILO session
-- at all, and the write there is the service role's. So the same question
-- needs a form that names the person and the workspace.
--
-- This is is_admin_user()'s rule verbatim -- membership owner_admin/admin for
-- that company, falling back to the global profile role only where the person
-- has no membership row -- with the two implicit arguments made explicit. It
-- is the service role's alone: nothing a browser can call learns anything
-- about another person's authority from it.

create or replace function public.silo_mcp_user_may_share(p_user uuid, p_company uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
    from public.profiles p
    left join public.entity_memberships em
      on em.user_id = p.id and em.entity_id = p_company
    where p.id = p_user
      and p.is_active = true
      and case when em.role is not null
            then em.role in ('owner_admin','admin')
            else p.role::text in ('owner','admin')
          end
  );
$$;

comment on function public.silo_mcp_user_may_share(uuid, uuid) is
  'Is this person an admin of this workspace -- is_admin_user()''s rule with the caller and the active company passed in rather than read from the session. The OAuth callback asks it before writing a SHARED connection, because by then there is no session to ask. service_role only. 20261205073000.';

revoke all on function public.silo_mcp_user_may_share(uuid, uuid)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_mcp_user_may_share(uuid, uuid) to service_role;

-- -- 5. The directory's opening rows -------------------------------------------
--
-- Every row below was probed on 2026-12-05: its protected-resource metadata
-- read, its authorization server's metadata read, and the rung recorded. The
-- marks are the vendors' own, held here so nothing is fetched from them.
--
-- Vendors whose authorization server supports neither client documents nor
-- dynamic registration are deliberately ABSENT (Slack, HubSpot, Asana,
-- Airtable, Monday, Box, Front, Pipedrive, Smartsheet, Zendesk, Stripe):
-- each would need SILO to register a developer application with that vendor,
-- and a tile that cannot sign in is worse than no tile.
--
-- Also absent: vendors with no hosted MCP server at all. mcp.attentive.com,
-- mcp.google.com and mcp.gusto.com do not resolve, and the registry's only
-- entries for some of them are third-party proxies.
--
-- The insert is idempotent and does NOT overwrite a row an operator has since
-- edited by hand, except for the fields that are ours to keep current.

insert into public.silo_mcp_catalog
  (slug, name, category, server_url, sign_in_route, mark_hex, native_provider, verified_note, verified_at, sort)
values
  -- Mail and messaging
  ('resend',      'Resend',      'Mail and messaging', 'https://mcp.resend.com/mcp',          'discover',   '111111', null, 'CIMD and DCR; AS api.resend.com; scopes emails:send, full_access', '2026-12-05', 10),
  ('mailchimp',   'Mailchimp',   'Mail and messaging', 'https://mcp.mailchimp.com/mcp',       'discover',   'D8A800', null, 'CIMD and DCR; AS oauth.mailchimp.com', '2026-12-05', 11),
  ('brevo',       'Brevo',       'Mail and messaging', 'https://mcp.brevo.com/mcp',           'discover',   '0B996E', null, 'DCR; AS mcp.brevo.com', '2026-12-05', 12),
  ('loops',       'Loops',       'Mail and messaging', 'https://mcp.loops.so/mcp',            'discover',   '111111', null, 'CIMD; AS app.loops.so', '2026-12-05', 13),
  ('customerio',  'Customer.io', 'Mail and messaging', 'https://mcp.customer.io/mcp',         'discover',   '7131BE', null, 'DCR; AS mcp.customer.io', '2026-12-05', 14),
  ('twilio',      'Twilio',      'Mail and messaging', 'https://mcp.twilio.com/mcp',          'discover',   'F22F46', null, 'CIMD; AS id.twilio.com', '2026-12-05', 15),
  ('gmail',       'Gmail',       'Mail and messaging', 'https://gmailmcp.googleapis.com/mcp/v1', 'own_client', 'EA4335', null, 'AS accounts.google.com: no DCR, no CIMD, and Gmail scopes are Google''s restricted class, so the customer registers the app in their own Google Cloud project', '2026-12-05', 16),

  -- Money and books
  ('ramp',        'Ramp',        'Money and books',    'https://mcp.ramp.com/mcp',            'discover',   '1F1F1F', null, 'CIMD and DCR; AS mcp.ramp.com', '2026-12-05', 20),
  ('expensify',   'Expensify',   'Money and books',    'https://mcp.expensify.com/mcp',       'discover',   '0185FF', null, 'DCR; AS www.expensify.com', '2026-12-05', 21),
  ('paypal',      'PayPal',      'Money and books',    'https://mcp.paypal.com/mcp',          'discover',   '003087', null, 'DCR; AS mcp.paypal.com', '2026-12-05', 22),
  ('square',      'Square',      'Money and books',    'https://mcp.squareup.com/sse',        'discover',   '3E4348', null, 'DCR; AS mcp.squareup.com', '2026-12-05', 23),
  ('plaid',       'Plaid',       'Money and books',    'https://api.dashboard.plaid.com/mcp/sse', 'discover','111111', null, 'DCR; AS api.dashboard.plaid.com', '2026-12-05', 24),

  -- Customers
  ('intercom',    'Intercom',    'Customers',          'https://mcp.intercom.com/mcp',        'discover',   '1F8DED', null, 'DCR; AS mcp.intercom.com', '2026-12-05', 30),
  ('gorgias',     'Gorgias',     'Customers',          'https://mcp.gorgias.com/mcp',         'discover',   '1B1B3A', null, 'DCR; AS mcp.gorgias.com', '2026-12-05', 31),
  ('close',       'Close',       'Customers',          'https://mcp.close.com/mcp',           'discover',   '14304B', null, 'DCR; AS api.close.com', '2026-12-05', 32),

  -- Work and files
  ('notion',      'Notion',      'Work and files',     'https://mcp.notion.com/mcp',          'discover',   '111111', null, 'CIMD and DCR; AS mcp.notion.com', '2026-12-05', 40),
  ('linear',      'Linear',      'Work and files',     'https://mcp.linear.app/mcp',          'discover',   '5E6AD2', null, 'CIMD and DCR; AS mcp.linear.app', '2026-12-05', 41),
  ('clickup',     'ClickUp',     'Work and files',     'https://mcp.clickup.com/mcp',         'discover',   '7B68EE', null, 'CIMD and DCR; AS mcp.clickup.com', '2026-12-05', 42),
  ('atlassian',   'Atlassian',   'Work and files',     'https://mcp.atlassian.com/v1/sse',    'discover',   '0052CC', null, 'CIMD and DCR; AS auth.atlassian.com', '2026-12-05', 43),
  ('shortcut',    'Shortcut',    'Work and files',     'https://mcp.shortcut.com/mcp',        'discover',   '4999E9', null, 'CIMD and DCR; AS api.app.shortcut.com', '2026-12-05', 44),
  ('dropbox',     'Dropbox',     'Work and files',     'https://mcp.dropbox.com/mcp',         'discover',   '0061FF', null, 'CIMD and DCR; AS www.dropbox.com', '2026-12-05', 45),
  ('canva',       'Canva',       'Work and files',     'https://mcp.canva.com/mcp',           'discover',   '00C4CC', null, 'CIMD and DCR; AS mcp.canva.com', '2026-12-05', 46),
  ('figma',       'Figma',       'Work and files',     'https://mcp.figma.com/mcp',           'discover',   'F24E1E', null, 'DCR; AS api.figma.com', '2026-12-05', 47),
  ('typeform',    'Typeform',    'Work and files',     'https://mcp.typeform.com/mcp',        'discover',   '262627', null, 'DCR; AS mcp.typeform.com', '2026-12-05', 48),

  -- Site and data
  ('webflow',     'Webflow',     'Site and data',      'https://mcp.webflow.com/sse',         'discover',   '146EF5', null, 'DCR; AS mcp.webflow.com', '2026-12-05', 50),
  ('vercel',      'Vercel',      'Site and data',      'https://mcp.vercel.com',              'discover',   '111111', null, 'CIMD and DCR; AS vercel.com', '2026-12-05', 51),
  ('netlify',     'Netlify',     'Site and data',      'https://netlify-mcp.netlify.app/mcp', 'discover',   '00AD9F', null, 'DCR; AS netlify-mcp.netlify.app', '2026-12-05', 52),
  ('sentry',      'Sentry',      'Site and data',      'https://mcp.sentry.dev/mcp',          'discover',   '362D59', null, 'CIMD and DCR; AS mcp.sentry.dev', '2026-12-05', 53),
  ('amplitude',   'Amplitude',   'Site and data',      'https://mcp.amplitude.com/mcp',       'discover',   '1E61F0', null, 'CIMD and DCR; AS mcp.amplitude.com', '2026-12-05', 54),

  -- Anything else
  ('zapier',      'Zapier',      'Anything else',      'https://mcp.zapier.com/api/mcp/mcp',  'discover',   'FF4F00', null, 'DCR; AS mcp.zapier.com', '2026-12-05', 60),

  -- Natively covered: NOT in the directory. Offered from the integration's
  -- own row, for the actions the native link does not cover.
  ('shopify',     'Shopify',     'Store',              'https://mcp.shopify.com/mcp',         'discover',   '5E8E3E', 'shopify', 'Native Shopify integration is the data source; this row exists for actions only', '2026-12-05', 70),
  ('klaviyo',     'Klaviyo',     'Email and SMS',      'https://mcp.klaviyo.com/mcp',         'discover',   '1D6AE5', 'klaviyo', 'Native Klaviyo integration is the data source; this row exists for actions only. CIMD and DCR; AS mcp.klaviyo.com', '2026-12-05', 71)
on conflict (slug) do update
  set name           = excluded.name,
      category       = excluded.category,
      server_url     = excluded.server_url,
      sign_in_route  = excluded.sign_in_route,
      mark_hex       = coalesce(public.silo_mcp_catalog.mark_hex, excluded.mark_hex),
      native_provider = excluded.native_provider,
      verified_note  = excluded.verified_note,
      verified_at    = excluded.verified_at,
      sort           = excluded.sort,
      updated_at     = now();

-- -- 6. Saving a connection, with what a sign-in produces -----------------------
--
-- The browser still calls silo_mcp_connection_save for the paste path and for
-- editing a tool allowlist. The OAuth path writes through the service role in
-- the callback, because it carries three secrets and has no session.
--
-- Two things change here: an actions-only connection cannot have a tool
-- allowlisted for reading, and a save that supplies a token clears
-- needs_reauth -- a person who has just signed in again is signed in again.

drop function if exists public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean);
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
  v_actions boolean;
begin
  if v_company is null then
    raise exception 'no_active_company: pick a workspace first' using errcode = 'check_violation';
  end if;
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;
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

  select owner_user_id, is_actions_only into v_owner, v_actions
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
  -- An actions-only connection exists because SILO already has the vendor's
  -- data natively. Allowing a read tool on it would create a second answer to
  -- a question the native integration already answers.
  if v_actions and not (v_tools <@ v_writes) then
    raise exception 'actions_only: % is connected for actions alone, so only tools that change something can be switched on', btrim(p_label)
      using errcode = 'check_violation';
  end if;

  update public.silo_mcp_connections
     set label = btrim(p_label),
         server_url = btrim(p_server_url),
         tool_allowlist = v_tools,
         write_allowlist = v_writes,
         auth_token = coalesce(v_token, auth_token),
         -- A person who has just supplied a credential is not awaiting one.
         needs_reauth = case when v_token is not null then false else needs_reauth end,
         enabled = coalesce(p_enabled, enabled),
         updated_at = now()
   where id = p_id and company_entity_id = v_company;
  return p_id;
end;
$$;

comment on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean) is
  'Create or update one connected MCP server. It belongs to the CALLER by default -- their own work account, usable by them alone; p_shared makes it the workspace''s, which only an admin may do. Nobody can edit a connection somebody else owns. The token is write-only, and supplying one clears needs_reauth. An actions-only connection refuses a read tool. 20261205073000.';

revoke all on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean)
  from public, anon, silo_revoked;
grant execute on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean) to authenticated;

select public.attach_stamp_company_entity_id_triggers();

-- Public tables and views changed, so Ask SILO's map of the schema is rebuilt.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'refresh_chat_schema_catalog') then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
