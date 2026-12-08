-- A connected server whose sign-in needs something no standard advertises.
--
-- Measured on production 2026-12-08: one mailbox connection held an access
-- token that expired in an hour and NO refresh token, so it asked its owner to
-- sign in again all day. Its authorization server issues a refresh token only
-- when the authorize request carries `access_type=offline`, and issues one
-- again on a repeat consent only with `prompt=consent`. Neither is in its
-- published metadata (read live: no `offline_access` scope, nothing about
-- access types), so discovery cannot learn it.
--
-- Which server needs what is a fact about that server, so it is kept as DATA
-- on its directory row and added to the authorize request by mcp-oauth-start.
-- No host name is in the code.
--
-- A row may ADD parameters. It may never set one of the parameters that ARE
-- the security of the flow (the client, where the code goes, the state, PKCE,
-- the scope, the resource). The function refuses those too; the CHECK is the
-- backstop, because this table is written by migrations and a platform admin.
--
-- Re-runnable: add column if not exists, constraint dropped and re-added, the
-- data statement is an idempotent update.

alter table public.silo_mcp_catalog
  add column if not exists authorize_params jsonb not null default '{}'::jsonb;

comment on column public.silo_mcp_catalog.authorize_params is
  'Extra query parameters this server''s authorize request needs that its metadata does not advertise, e.g. {"access_type":"offline","prompt":"consent"}. Short string values only; never a parameter SILO itself sets (client_id, redirect_uri, state, scope, resource, PKCE).';

create or replace function public.silo_mcp_authorize_params_ok(p jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p is not null
     and jsonb_typeof(p) = 'object'
     and (select count(*) from jsonb_object_keys(p)) <= 8
     and not exists (
       select 1
         from jsonb_each(p) as e(key, value)
        where e.key !~ '^[a-z][a-z0-9_]{0,39}$'
           or e.key in (
             'response_type', 'client_id', 'client_secret', 'redirect_uri', 'state', 'scope', 'resource',
             'code_challenge', 'code_challenge_method', 'code', 'code_verifier', 'nonce', 'request',
             'request_uri', 'response_mode', 'login_hint', 'id_token_hint')
           or jsonb_typeof(e.value) <> 'string'
           or (e.value #>> '{}') !~ '^[A-Za-z0-9_. -]{1,80}$'
     )
$$;

revoke all on function public.silo_mcp_authorize_params_ok(jsonb) from public, anon;
grant execute on function public.silo_mcp_authorize_params_ok(jsonb) to authenticated, service_role;

alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_authorize_params_ok;
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_authorize_params_ok
  check (public.silo_mcp_authorize_params_ok(authorize_params));

-- The one server measured to need it. `prompt=consent` is what makes the
-- refresh token come back on a SECOND sign-in too; without it, signing in
-- again to repair a connection would return an access token alone.
update public.silo_mcp_catalog
   set authorize_params = '{"access_type":"offline","prompt":"consent"}'::jsonb
 where slug = 'gmail'
   and authorize_params is distinct from '{"access_type":"offline","prompt":"consent"}'::jsonb;
