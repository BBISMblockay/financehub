-- One registered application per workspace per vendor, so the second person
-- to connect that vendor does not have to be handed its client secret.
--
-- Why this exists. A vendor whose authorization server supports neither a
-- client metadata document nor dynamic registration (Gmail is the one that
-- matters today) can only be signed in to with an application registered in
-- the CUSTOMER's own account -- the 'own_client' route of
-- 20261205073000. Until now the client id and secret arrived in the request
-- body of the person signing in, and `planSignIn` only ever read them back for
-- a RECONNECT of that same connection. So a colleague connecting their own
-- mailbox against the same application had to be given the secret by hand,
-- which is both a bad experience and the wrong place for a secret to travel.
--
-- An OAuth client identifies the APPLICATION, not an account: each person
-- still runs their own consent and gets their own token, and nobody can send
-- as anybody else. So the application is workspace-level data, saved once by
-- an admin, while the credential it produces stays per person on
-- silo_mcp_connections.
--
-- The secret never reaches a browser: the table grants the browser nothing at
-- all, reads go through a view that does not select it, and writes go through
-- the two functions below.

-- -- 1. The vendor's own stated quota, as DATA ---------------------------------
--
-- Google's Gmail allowance is 5,000 requests a day PER CLOUD PROJECT, which
-- means per application -- so everyone who signs in with the workspace's
-- application shares one pool. That is a fact about a vendor, so it belongs in
-- the catalog row and not in a branch in page code.
alter table public.silo_mcp_catalog
  add column if not exists quota_note text;

comment on column public.silo_mcp_catalog.quota_note is
  'What this vendor limits per APPLICATION rather than per account, in the vendor''s own terms, shown wherever a workspace application is set up or used. Data, so a vendor whose limit changes is one update. NULL means the vendor states none. 20261211220000.';

alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_quota_note_len;
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_quota_note_len
  check (quota_note is null or length(btrim(quota_note)) between 1 and 300);

update public.silo_mcp_catalog
   set quota_note = '5,000 Gmail requests a day for the whole application, shared by everyone who signs in with it. Google''s limit, not SILO''s, and SILO cannot read their counter.'
 where slug = 'gmail'
   and quota_note is distinct from '5,000 Gmail requests a day for the whole application, shared by everyone who signs in with it. Google''s limit, not SILO''s, and SILO cannot read their counter.';

-- The directory view has to carry it, and `create or replace view` may only
-- append at the end of a view another migration already widened, so this one
-- is dropped and recreated with the grant restated (20261205235000's lesson).
drop view if exists public.silo_mcp_catalog_v;

create view public.silo_mcp_catalog_v
with (security_invoker = true) as
select c.slug,
       c.name,
       c.category,
       c.server_url,
       c.sign_in_route,
       c.mark_path,
       c.mark_hex,
       c.icon_file,
       c.docs_url,
       c.quota_note,
       c.sort
  from public.silo_mcp_catalog c
 where c.active
   and c.native_provider is null
 order by c.sort, c.name;

comment on view public.silo_mcp_catalog_v is
  'The directory as the Tools overlay lists it: active catalog rows that no native SILO integration already covers. icon_file names the logo SILO itself serves; quota_note is what the vendor limits per application. 20261211220000.';

grant select on public.silo_mcp_catalog_v to authenticated;

-- -- 2. The workspace's registered application --------------------------------

create table if not exists public.silo_mcp_workspace_clients (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,

  -- WHICH vendor. A catalog slug, because an application registered for Gmail
  -- is no use to any other server. A connection made from a pasted URL has no
  -- slug and therefore no workspace application -- deliberately: SILO cannot
  -- tell two private servers apart by address alone well enough to share a
  -- secret between them.
  catalog_slug text not null references public.silo_mcp_catalog(slug) on delete cascade,

  -- WHICH authorization server it was registered against, and WHICH redirect
  -- it was registered with. Both are part of what makes a client id usable:
  -- the spec binds a client to its authorization server, and four vendors
  -- refuse a redirect that is not the one on the registration (#1542, #1543).
  -- A stored client whose issuer or redirect has moved is not reused; it is
  -- ignored, and the person is asked for a current one.
  issuer text not null,
  redirect_uri text not null,

  client_id text not null,
  client_secret text,

  -- Whether a secret is stored, derived and STORED so the read path never
  -- references client_secret at all -- the same stance as
  -- silo_mcp_connections.has_token (20261205031000).
  has_secret boolean not null generated always as
    (client_secret is not null and btrim(client_secret) <> '') stored,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,

  constraint silo_mcp_workspace_clients_client_id_len
    check (length(btrim(client_id)) between 1 and 400),
  constraint silo_mcp_workspace_clients_secret_len
    check (client_secret is null or length(btrim(client_secret)) between 1 and 1000),
  constraint silo_mcp_workspace_clients_issuer_len
    check (length(btrim(issuer)) between 1 and 400),
  constraint silo_mcp_workspace_clients_redirect_len
    check (length(btrim(redirect_uri)) between 1 and 400),

  -- One application per vendor per workspace. Re-saving replaces it, so a
  -- rotated secret is an update and never a second row a sign-in could pick
  -- the stale half of.
  constraint silo_mcp_workspace_clients_one
    unique (company_entity_id, catalog_slug)
);

comment on table public.silo_mcp_workspace_clients is
  'The application a workspace registered in its own account at a vendor whose sign-in is open to no other client (the ''own_client'' route). Saved once by an admin so every member can then just sign in; the credential a sign-in produces still belongs to the person, on silo_mcp_connections. client_secret is service-role only -- the browser is granted nothing on this table and reads through silo_mcp_workspace_clients_v. 20261211220000.';
comment on column public.silo_mcp_workspace_clients.issuer is
  'The authorization server this client id was registered against. A stored client is reused only while the vendor''s discovered issuer still matches, because a client id is bound to its authorization server.';
comment on column public.silo_mcp_workspace_clients.redirect_uri is
  'The redirect the client was registered with. Reused only while it still equals SILO''s current callback: presenting a redirect the vendor never accepted is refused before the person reaches a login.';

create index if not exists silo_mcp_workspace_clients_company_idx
  on public.silo_mcp_workspace_clients (company_entity_id, catalog_slug);

alter table public.silo_mcp_workspace_clients enable row level security;

-- The secret is readable by the service role alone. The browser's grant is PER
-- COLUMN and does not name client_secret, so a query that so much as mentions
-- it is refused by Postgres rather than by a convention -- the stance
-- 20261205073000 takes on silo_mcp_connections' three secrets.
revoke all on public.silo_mcp_workspace_clients from anon, authenticated;
grant select (id, company_entity_id, catalog_slug, client_id, has_secret,
              issuer, redirect_uri, created_at, updated_at, created_by)
  on public.silo_mcp_workspace_clients to authenticated;

-- Reading is for the workspace: which application the workspace signs in with
-- is not a per-person fact, and a member has to be able to see that one is set
-- before pressing Sign in. Writing has no policy at all -- the two functions
-- below are the only way in, and they ask for an admin.
drop policy if exists silo_mcp_workspace_clients_select on public.silo_mcp_workspace_clients;
create policy silo_mcp_workspace_clients_select on public.silo_mcp_workspace_clients
  for select to authenticated
  using (company_entity_id = public.active_company_id());

select public.attach_stamp_company_entity_id_triggers();

-- What the page reads: everything the grant allows, which is everything except
-- the secret.
drop view if exists public.silo_mcp_workspace_clients_v;

create view public.silo_mcp_workspace_clients_v
with (security_invoker = true) as
select w.id,
       w.company_entity_id,
       w.catalog_slug,
       w.client_id,
       w.has_secret,
       w.issuer,
       w.redirect_uri,
       w.created_at,
       w.updated_at,
       w.created_by
  from public.silo_mcp_workspace_clients w
 where w.company_entity_id = public.active_company_id();

comment on view public.silo_mcp_workspace_clients_v is
  'silo_mcp_workspace_clients without client_secret: which application each vendor is signed in to for the whole workspace. security_invoker, so the table''s own RLS applies -- and the browser''s column grant omits the secret, so this is the only read path. 20261211220000.';

grant select on public.silo_mcp_workspace_clients_v to authenticated;

-- -- 3. Saving one, and forgetting it ----------------------------------------
--
-- Three functions rather than one, because two very different callers need
-- the same rule:
--
--   _apply  the rule itself. Internal: nobody is granted it.
--   _save   a signed-in admin, judged by is_admin_user() on their own session.
--   _put    the OAuth callback, which runs as the service role minutes after
--           the person left SILO and has no session to ask. It passes the
--           company and the person from the single-use state row, and the
--           callback re-asks silo_mcp_user_may_share() first -- the same
--           stance 20261205073000 takes for a SHARED connection.
--
-- The rotation rule lives in _apply, so it cannot be right in one caller and
-- wrong in the other: an empty secret keeps the stored one ONLY while the
-- client id is unchanged (the page can never read a secret back to re-send
-- it). A CHANGED client id with no secret clears it, because keeping the old
-- application's secret would pair it with the new id and every sign-in would
-- then fail at the token endpoint, after consent, carrying a secret that
-- belongs to another application. Found in review, cycle 1.
create or replace function public.silo_mcp_workspace_client_apply(
  p_company      uuid,
  p_user         uuid,
  p_slug         text,
  p_client_id    text,
  p_client_secret text,
  p_issuer       text,
  p_redirect_uri text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_slug text := btrim(coalesce(p_slug, ''));
  v_id   uuid;
begin
  if p_company is null or p_user is null then
    raise exception 'no_company: an application belongs to a workspace and a person' using errcode = 'check_violation';
  end if;
  if v_slug = '' or not exists (select 1 from public.silo_mcp_catalog c where c.slug = v_slug) then
    raise exception 'unknown_slug: SILO does not list that server' using errcode = 'check_violation';
  end if;
  if btrim(coalesce(p_client_id, '')) = '' then
    raise exception 'no_client_id: paste the client id' using errcode = 'check_violation';
  end if;
  -- The issuer and the redirect are what make the stored client usable again,
  -- so a save that cannot state them is refused rather than stored half-blind.
  if btrim(coalesce(p_issuer, '')) = '' or btrim(coalesce(p_redirect_uri, '')) = '' then
    raise exception 'no_binding: the application must be saved with the authorization server and redirect it was registered against' using errcode = 'check_violation';
  end if;

  insert into public.silo_mcp_workspace_clients
    (company_entity_id, catalog_slug, issuer, redirect_uri, client_id, client_secret, created_by)
  values
    (p_company, v_slug, btrim(p_issuer), btrim(p_redirect_uri), btrim(p_client_id),
     nullif(btrim(coalesce(p_client_secret, '')), ''), p_user)
  on conflict (company_entity_id, catalog_slug) do update
    set issuer       = excluded.issuer,
        redirect_uri = excluded.redirect_uri,
        client_id    = excluded.client_id,
        client_secret = case
          when excluded.client_secret is not null then excluded.client_secret
          when public.silo_mcp_workspace_clients.client_id = excluded.client_id
            then public.silo_mcp_workspace_clients.client_secret
          else null
        end,
        updated_at   = now(),
        created_by   = p_user
    returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.silo_mcp_workspace_client_apply(uuid, uuid, text, text, text, text, text)
  from public, anon, authenticated, service_role;

comment on function public.silo_mcp_workspace_client_apply(uuid, uuid, text, text, text, text, text) is
  'The rule for storing a workspace application, in one place for both callers. An empty secret keeps the stored one only while the client id is unchanged; a changed id with no secret clears it, because a new id paired with the old secret fails at the token endpoint after consent. Granted to nobody: reached through _save or _put. 20261211220000.';

-- A signed-in admin, saving one without a sign-in.
create or replace function public.silo_mcp_workspace_client_save(
  p_slug        text,
  p_client_id   text,
  p_client_secret text default null,
  p_issuer      text default null,
  p_redirect_uri text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.active_company_id();
  v_user    uuid := auth.uid();
begin
  if v_company is null or v_user is null then
    raise exception 'no_active_company: sign in and pick a workspace first' using errcode = 'check_violation';
  end if;
  if not public.is_admin_user() then
    raise exception 'not_permitted: only an admin can save the workspace application' using errcode = 'insufficient_privilege';
  end if;
  return public.silo_mcp_workspace_client_apply(
    v_company, v_user, p_slug, p_client_id, p_client_secret, p_issuer, p_redirect_uri);
end;
$$;

revoke all on function public.silo_mcp_workspace_client_save(text, text, text, text, text) from public, anon;
grant execute on function public.silo_mcp_workspace_client_save(text, text, text, text, text) to authenticated;

comment on function public.silo_mcp_workspace_client_save(text, text, text, text, text) is
  'Saves the application a workspace signs in to one vendor with, for every member. Admin only, judged on the caller''s own session. 20261211220000.';

-- The OAuth callback, after a token exchange that proved the secret.
create or replace function public.silo_mcp_workspace_client_put(
  p_company      uuid,
  p_user         uuid,
  p_slug         text,
  p_client_id    text,
  p_client_secret text,
  p_issuer       text,
  p_redirect_uri text)
returns uuid
language sql
volatile
security definer
set search_path = ''
as $$
  select public.silo_mcp_workspace_client_apply(
    p_company, p_user, p_slug, p_client_id, p_client_secret, p_issuer, p_redirect_uri);
$$;

revoke all on function public.silo_mcp_workspace_client_put(uuid, uuid, text, text, text, text, text)
  from public, anon, authenticated, silo_revoked, silo_integration;
grant execute on function public.silo_mcp_workspace_client_put(uuid, uuid, text, text, text, text, text) to service_role;

comment on function public.silo_mcp_workspace_client_put(uuid, uuid, text, text, text, text, text) is
  'The same save for the OAuth callback, which has no session: the company and the person come from the single-use state row, and the callback re-asks silo_mcp_user_may_share() before calling it. service_role only, so a browser cannot store an application for anybody. 20261211220000.';

create or replace function public.silo_mcp_workspace_client_forget(p_slug text)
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
  if v_company is null or auth.uid() is null then
    raise exception 'no_active_company: sign in and pick a workspace first' using errcode = 'check_violation';
  end if;
  if not public.is_admin_user() then
    raise exception 'not_permitted: only an admin can remove the workspace application' using errcode = 'insufficient_privilege';
  end if;

  delete from public.silo_mcp_workspace_clients w
   where w.company_entity_id = v_company
     and w.catalog_slug = btrim(coalesce(p_slug, ''));
  get diagnostics v_rows = row_count;
  -- The ROW COUNT, not "no exception": a delete that matched nothing raises
  -- nothing at all, and the caller has to be able to tell the difference.
  return v_rows > 0;
end;
$$;

revoke all on function public.silo_mcp_workspace_client_forget(text) from public;
grant execute on function public.silo_mcp_workspace_client_forget(text) to authenticated;

comment on function public.silo_mcp_workspace_client_forget(text) is
  'Removes the workspace application for one vendor. Admin only. Returns whether a row was removed, since a delete that matched nothing raises nothing. Connections already signed in keep their own stored client and go on working. 20261211220000.';

-- -- 4. The offer travels on the single-use state row ------------------------
--
-- Found in review, cycle 1: the start function used to save the application
-- BEFORE sending anybody to the vendor. resolveClient only asks the
-- authorization endpoint about the client ID -- the secret is first used at
-- the token endpoint -- so a mistyped secret became the workspace's default,
-- the admin's own sign-in then failed, and every colleague inherited it. The
-- intent rides along here instead, and the callback stores the application
-- only once the exchange has proved the secret works.
alter table public.silo_mcp_oauth_states
  add column if not exists share_client boolean not null default false;

comment on column public.silo_mcp_oauth_states.share_client is
  'This sign-in was started with the application offered to the whole workspace. Stored for the callback, which re-asks the authority and only then saves it -- a secret is proved by the token exchange, never by the authorize probe. 20261211220000.';

-- Public tables and views changed, so Ask SILO's map of the schema is rebuilt.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'refresh_chat_schema_catalog') then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
