-- A server whose sign-in is a key, and a key that does not travel in
-- `Authorization: Bearer`.
--
-- Everything SILO has connected so far takes its credential the same way:
-- `Authorization: Bearer <token>`, whether the token came from an OAuth
-- sign-in or was pasted. That is an assumption about the vendor, and it is
-- wrong often enough to be data rather than code.
--
-- MEASURED 2026-12-09 against a real server, with no credential at all, which
-- is the cheap way to settle this:
--
--   POST https://api.apparelmagic.com/mcp, no auth
--     -> 401 "Missing authentication. Provide X-MCP-Agent-Token,
--             X-MCP-User-Token, Authorization: Bearer, or X-API-Key header."
--   the same call with a made-up value in each of them, in turn:
--     Authorization: Bearer -> 401 "Invalid MCP OAuth credentials"
--     X-API-Key             -> 401 "Invalid MCP API key credentials"
--     X-MCP-Agent-Token     -> 401 "Invalid MCP agent credentials"
--
-- Three separate validators: `Authorization: Bearer` there is for an OAuth
-- access token, so a customer's API key sent that way is refused. The key
-- belongs in `X-API-Key`.
--
-- And its sign-in is closed to SILO. Its authorization server advertises
-- `client_id_metadata_document_supported: true`, so by metadata alone it
-- looks like a one-press vendor -- but NOTHING A SERVER SAYS ABOUT ITSELF IS
-- PERMISSION, and the authorize endpoint, asked with SILO's own client
-- document, answers 400 with a page that says so in words:
--
--   "This app is not set up to connect with ApparelMagic sign-in. To connect
--    another tool, use an API key from Settings -> AI."
--
-- So this migration adds TWO pieces of vendor fact, both as data on the
-- directory row, and no vendor's name reaches any code path:
--
--   1. `auth_header` -- the header this server's credential travels in. Null
--      means `Authorization: Bearer`, which is every row that exists today.
--
--   2. a fourth `sign_in_route`, 'paste_key' -- this vendor's sign-in is not
--      open to SILO, and the person connects it with a key they create in
--      their own account. Pressing the tile opens the key form rather than
--      starting a sign-in that can only end at a refusal.
--
-- A connection carries the header it was made with, so the runner never has
-- to look a vendor up at call time, and a pasted connection to a server SILO
-- lists is adopted by that row (its slug and its header) rather than being a
-- stranger with the same address.
--
-- Re-runnable: add column if not exists, constraints dropped and re-added,
-- the seed is an idempotent upsert.

-- -- 1. The header a credential travels in -----------------------------------

alter table public.silo_mcp_catalog
  add column if not exists auth_header text;

-- The key form links to where a vendor's key is made, which makes docs_url
-- the first catalog value the page puts in an href. Every other value a row
-- carries is already refused unless it is what it claims to be (a hex
-- triplet, a bare filename, a path with no angle brackets); this one was not
-- checked at all, and `javascript:` in an href runs. Found in review.
alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_docs_url_https;
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_docs_url_https check (
    docs_url is null or docs_url ~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?(/|$)'
  );

alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_auth_header_name;
-- A header TOKEN, and never one the CLIENT sets itself. These headers are
-- added last by the client, so a row naming `mcp-method` or `content-type`
-- would not add a header -- it would overwrite one the protocol depends on,
-- with the credential as its value. Found in review.
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_auth_header_name check (
    auth_header is null
    or (auth_header ~ '^[A-Za-z][A-Za-z0-9-]{1,40}$'
        and lower(auth_header) not in ('authorization', 'content-type', 'accept',
                                       'mcp-session-id', 'mcp-protocol-version',
                                       'mcp-method', 'mcp-name'))
  );

comment on column public.silo_mcp_catalog.auth_header is
  'The HTTP header this server wants its credential in, e.g. X-API-Key. Null means Authorization: Bearer, which is what every OAuth sign-in produces. A header TOKEN only -- no colon, no space, no value -- and never one the client sets itself (authorization, content-type, accept and the four mcp-* routing headers), which it would overwrite rather than add to.';

alter table public.silo_mcp_connections
  add column if not exists auth_header text;

alter table public.silo_mcp_connections
  drop constraint if exists silo_mcp_connections_auth_header_name;
alter table public.silo_mcp_connections
  add constraint silo_mcp_connections_auth_header_name check (
    auth_header is null
    or (auth_header ~ '^[A-Za-z][A-Za-z0-9-]{1,40}$'
        and lower(auth_header) not in ('authorization', 'content-type', 'accept',
                                       'mcp-session-id', 'mcp-protocol-version',
                                       'mcp-method', 'mcp-name'))
  );

comment on column public.silo_mcp_connections.auth_header is
  'The header this connection''s credential is sent in, copied from the directory row when it was made. Null means Authorization: Bearer. Not in the browser''s column grant: it is how the token travels, and the page has no use for it.';

-- -- 2. A vendor whose sign-in is a key --------------------------------------

alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_route_check;
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_route_check
  check (sign_in_route in ('discover', 'own_client', 'not_available', 'paste_key'));

comment on column public.silo_mcp_catalog.sign_in_route is
  'What the connect screen asks for: ''discover'' (nothing -- SILO identifies itself with its client document, or registers dynamically), ''own_client'' (the customer registers an app in their own account and supplies its client id), ''paste_key'' (the vendor''s sign-in is not open to SILO, so the person pastes a key they made in their own account) or ''not_available'' (no hosted server yet -- listed, not pressable). The flow re-reads the server''s live metadata regardless; this never decides what is trusted.';

-- `silo_mcp_catalog_url_present` already says a route other than
-- 'not_available' must carry a server address, so 'paste_key' inherits it.

-- -- 3. A saved connection takes the vendor's header, and its row -------------
--
-- Same signature as before, so nothing that calls it changes. What is new is
-- the lookup: a connection whose address IS a listed vendor's address is that
-- vendor's connection -- it gets the header that vendor wants and the slug
-- that draws its logo. A server SILO does not list keeps today's behaviour
-- exactly: no slug, no header, Authorization: Bearer.
--
-- The lookup is on the ADDRESS, not on anything the caller names, because the
-- caller names no catalog row on this path at all. A trailing slash is the
-- one difference that is not a difference.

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
  v_url     text := btrim(coalesce(p_server_url, ''));
  v_slug    text;
  v_header  text;
  v_moved   boolean := true;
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

  -- The directory row this address belongs to, if any. Active rows only: a
  -- vendor taken out of the directory is not adopted back in through a paste.
  select c.slug, c.auth_header into v_slug, v_header
    from public.silo_mcp_catalog c
   where c.active
     and rtrim(c.server_url, '/') = rtrim(v_url, '/')
   order by c.slug
   limit 1;

  if p_id is null then
    insert into public.silo_mcp_connections
      (company_entity_id, label, server_url, tool_allowlist, write_allowlist,
       auth_token, auth_header, catalog_slug, enabled, created_by, owner_user_id)
    values
      (v_company, btrim(p_label), v_url, v_tools, v_writes,
       v_token, v_header, v_slug, coalesce(p_enabled, false), auth.uid(),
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

  -- ONLY WHEN THE ADDRESS ACTUALLY MOVED. Turning a connection on, or
  -- choosing its tools, calls this function with the address the row already
  -- holds -- so re-deriving on every save would quietly re-answer a question
  -- nobody asked. Two live states make that destructive: a connection made
  -- against an address the catalog has since corrected (20261207043000 moved
  -- monday's and deliberately did NOT repoint existing connections), and one
  -- to a vendor whose row is now active = false. Either would lose its slug
  -- on a plain Turn off -- and with it the corrected address and the
  -- authorize parameters the next sign-in reads off that row -- and a key
  -- connection would lose its header and 401 on every call afterwards, which
  -- is the undiagnosable refusal this column exists to prevent. Found in
  -- review cycle 2.
  select rtrim(server_url, '/') is distinct from rtrim(v_url, '/') into v_moved
    from public.silo_mcp_connections
   where id = p_id and company_entity_id = v_company;

  update public.silo_mcp_connections
     set label = btrim(p_label),
         server_url = v_url,
         tool_allowlist = v_tools,
         write_allowlist = v_writes,
         auth_token = coalesce(v_token, auth_token),
         -- The header follows the ADDRESS: an edit that moves a connection to
         -- a listed vendor's server takes that vendor's header, and one that
         -- moves it away from a listed server drops back to the default. A
         -- stale header is a refused call nobody can diagnose.
         auth_header = case when v_moved then v_header else auth_header end,
         -- AND SO DOES THE SLUG. Kept sticky, a connection adopted at a
         -- vendor's address and later moved to the customer's own server
         -- would still carry that vendor's slug -- and mcp-oauth-start reads
         -- the server address off the catalog row for any connection that
         -- has one, so the next sign-in would silently move the connection
         -- back to the vendor. Losing a logo is the cheaper mistake. Found
         -- in review.
         catalog_slug = case when v_moved then v_slug else catalog_slug end,
         -- A person who has just supplied a credential is not awaiting one.
         needs_reauth = case when v_token is not null then false else needs_reauth end,
         -- ...and neither is the row still carrying the refusal that asked
         -- for it. The OAuth callback clears this on a fresh sign-in; a
         -- pasted key is the same event, and without this a re-keyed
         -- connection reads "Connected" with "Sign in again to reconnect
         -- this app." in red underneath. Found in review cycle 2.
         last_error = case when v_token is not null then null else last_error end,
         enabled = coalesce(p_enabled, enabled),
         updated_at = now()
   where id = p_id and company_entity_id = v_company;
  return p_id;
end;
$$;

comment on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean) is
  'Create or update one connected MCP server. It belongs to the CALLER by default -- their own work account, usable by them alone; p_shared makes it the workspace''s, which only an admin may do. Nobody can edit a connection somebody else owns. The token is write-only, and supplying one clears needs_reauth. An actions-only connection refuses a read tool. A server whose address is a listed vendor''s is adopted by that row: it takes the header that vendor wants its credential in, and the slug that draws its logo. 20261209233000.';

revoke all on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean)
  from public, anon, silo_revoked;
grant execute on function public.silo_mcp_connection_save(uuid, text, text, text[], text[], text, boolean, boolean) to authenticated;

-- -- 4. ApparelMagic -----------------------------------------------------------
--
-- Apparel ERP: product, inventory, order, customer, purchasing, warehouse and
-- financial records. The token is made by an administrator in ApparelMagic
-- under AI Settings -> MCP, assigned to one ApparelMagic user, set Read Only
-- or Full Access, optionally given an expiry, and shown ONCE -- which matches
-- SILO's own model, where a connection belongs to the person who made it and
-- carries their authority at the vendor, not the workspace's.

insert into public.silo_mcp_catalog
  (slug, name, category, server_url, sign_in_route, auth_header, mark_hex, icon_file,
   docs_url, native_provider, verified_note, verified_at, sort)
values
  ('apparelmagic', 'ApparelMagic', 'Inventory and production',
   'https://api.apparelmagic.com/mcp', 'paste_key', 'X-API-Key', '0072EE', 'apparelmagic.png',
   'https://apparelmagic.com/blog/how-apparelmagic-mcp-connects-ai-to-erp-data/', null,
   '2026-12-09: /mcp answers 401 naming four accepted credential headers; a made-up value in each shows three separate validators, and Authorization: Bearer is the OAuth one, so a customer key belongs in X-API-Key. Its authorize endpoint refuses SILO''s client document (400, "This app is not set up to connect with ApparelMagic sign-in. To connect another tool, use an API key from Settings -> AI"), despite advertising client_id_metadata_document_supported. Key: AI Settings -> MCP.',
   '2026-12-09T23:22:00Z', 230)
on conflict (slug) do update
   set name = excluded.name,
       category = excluded.category,
       server_url = excluded.server_url,
       sign_in_route = excluded.sign_in_route,
       auth_header = excluded.auth_header,
       mark_hex = excluded.mark_hex,
       icon_file = excluded.icon_file,
       docs_url = excluded.docs_url,
       verified_note = excluded.verified_note,
       verified_at = excluded.verified_at,
       sort = excluded.sort,
       active = true,
       updated_at = now();

-- Public tables changed, so Ask SILO's map of the schema is rebuilt.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'refresh_chat_schema_catalog') then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
