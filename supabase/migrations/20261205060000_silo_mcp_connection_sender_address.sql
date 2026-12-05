-- The address a connected mail server sends FROM, kept on the connection.
--
-- Why this is a column and not something SILO works out: a mail provider will
-- only send from an address it has already verified for that account, and
-- nothing in SILO's own data says which address that is. The first real send
-- through a connected mailbox (2026-12-05) needed a person to say it in the
-- chat, and a model to carry it into the send -- which is the expensive way to
-- learn a fact that never changes.
--
-- So it is an INPUT of the capability, in the sense action-registry.mjs means:
-- asked once, in the chat, and then kept on the record that owns it. After
-- that a send can be built with no model at all.
--
-- It is not a secret (it is on every email the provider delivers), but it
-- lives on a table no browser role may read or write, so it is exposed
-- through the same view as the rest and written through its own RPC.

alter table public.silo_mcp_connections
  add column if not exists sender_address text;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'silo_mcp_connections_sender_address_shape'
                    and conrelid = 'public.silo_mcp_connections'::regclass) then
    alter table public.silo_mcp_connections
      add constraint silo_mcp_connections_sender_address_shape
      check (sender_address is null
             or (length(sender_address) <= 320 and sender_address ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'));
  end if;
end $$;

comment on column public.silo_mcp_connections.sender_address is
  'The address this connection sends from, which the provider must already have verified for that account. SILO cannot derive it, so it is asked once in Ask SILO and kept here; after that a send is built from the server''s published schema with no model involved. Not a credential -- every delivered message carries it -- but it sits on a table no browser role reads, so it is exposed through silo_mcp_connections_v and written through silo_mcp_connection_set_sender(). 20261205060000.';

-- The column grant is per column on this table on purpose (the token is not
-- among them), so a new column has to be granted explicitly or the view
-- cannot read it.
grant select (sender_address) on public.silo_mcp_connections to authenticated;

-- Another open change (#1540, the connections directory) rebuilds this same
-- view with six columns of its own appended AFTER sender_address. Because
-- `create or replace view` may only ADD columns at the end, this file's column
-- list would then be DROPPING those six, and Postgres refuses the whole
-- migration -- so a merge in that order would roll back. Running only when the
-- column is not already exposed makes either order work, and it can never
-- narrow the view: the branch is taken only while sender_address is absent.
do $outer$
begin
  if to_regclass('public.silo_mcp_connections_v') is null
     or position('sender_address' in
          pg_get_viewdef('public.silo_mcp_connections_v'::regclass)) = 0 then
    -- One statement per execute: PL/pgSQL's EXECUTE takes a single command.
    execute $view$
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
       c.updated_at,
       -- APPENDED, not inserted: `create or replace view` can add a column at
       -- the end and nothing else. Putting it in the middle renames an
       -- existing column and Postgres refuses the whole file
       -- ("cannot change name of view column"), which is how this was found.
       c.sender_address
  from public.silo_mcp_connections c
 where c.company_entity_id = public.active_company_id()
   and (c.owner_user_id is null or c.owner_user_id = auth.uid());
$view$;
    execute $cmt$
comment on view public.silo_mcp_connections_v is
  'silo_mcp_connections without the token: what the Integrations page lists, plus the address it sends from. security_invoker, so the underlying table''s own RLS applies -- and the table grants nothing but an explicit column list to the browser, so this view is the only read path. 20261205060000.';
$cmt$;
  end if;
end $outer$;

grant select on public.silo_mcp_connections_v to authenticated;

-- Writing it. The table is unwritable from a browser (it holds a live
-- third-party credential), so this is a definer RPC like the save and remove
-- functions beside it, and it checks exactly what they check:
--
--   * a workspace that is not switched on cannot do this even by calling the
--     RPC directly (the pilot gate);
--   * a connection is YOURS -- nobody, admin included, changes the address
--     somebody else's work account sends from;
--   * a SHARED connection is the workspace's, so an admin changes that one.
--
-- It writes one column and reads nothing back, so it cannot be used to see a
-- token, and it is deliberately not part of silo_mcp_connection_save(): that
-- function takes the token and the allowlists, and asking a person in a chat
-- to re-supply those to set an address is how an allowlist gets widened by
-- accident.
create or replace function public.silo_mcp_connection_set_sender(
  p_id uuid,
  p_address text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := public.active_company_id();
  v_address text := nullif(btrim(lower(coalesce(p_address, ''))), '');
  v_owner   uuid;
  v_changed boolean := false;
begin
  if v_company is null then
    raise exception 'no_active_company: pick a workspace first' using errcode = 'check_violation';
  end if;
  if not public.silo_actions_enabled(v_company) then
    raise exception 'actions_disabled: Ask SILO actions are not enabled for this workspace'
      using errcode = 'insufficient_privilege';
  end if;
  if v_address is null then
    raise exception 'address_required: say which address this connection sends from'
      using errcode = 'check_violation';
  end if;
  if v_address !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'address_invalid: that is not an email address' using errcode = 'check_violation';
  end if;

  select owner_user_id into v_owner
    from public.silo_mcp_connections
   where id = p_id and company_entity_id = v_company;
  if not found then
    raise exception 'unknown_connection: no such connection in this workspace'
      using errcode = 'check_violation';
  end if;
  if v_owner is not null and v_owner <> auth.uid() then
    raise exception 'not_permitted: that connection belongs to somebody else'
      using errcode = 'insufficient_privilege';
  end if;
  if v_owner is null and not public.is_admin_user() then
    raise exception 'not_permitted: only an admin can change a shared connection'
      using errcode = 'insufficient_privilege';
  end if;

  update public.silo_mcp_connections
     set sender_address = v_address,
         updated_at = now()
   where id = p_id
     and company_entity_id = v_company
     and coalesce(sender_address, '') <> v_address;
  v_changed := found;

  return v_changed;
end;
$$;

comment on function public.silo_mcp_connection_set_sender(uuid, text) is
  'Sets the address one connected mail server sends from -- asked once in Ask SILO and kept, so later sends need no model to supply it. Definer because the table holds a credential no browser role may touch; it still refuses a workspace without the actions flag, somebody else''s connection, and a shared connection for a non-admin. Returns whether the stored address changed. 20261205060000.';

revoke all on function public.silo_mcp_connection_set_sender(uuid, text) from public, anon, silo_revoked;
grant execute on function public.silo_mcp_connection_set_sender(uuid, text) to authenticated;

-- Self-check, in the same request: the privileges this file is responsible
-- for, asked of the live catalog rather than assumed.
do $$
begin
  if not has_function_privilege('authenticated', 'public.silo_mcp_connection_set_sender(uuid, text)', 'execute') then
    raise exception 'BROKEN: authenticated cannot call silo_mcp_connection_set_sender';
  end if;
  if has_function_privilege('anon', 'public.silo_mcp_connection_set_sender(uuid, text)', 'execute') then
    raise exception 'BROKEN: anon can call silo_mcp_connection_set_sender';
  end if;
  if not exists (select 1 from information_schema.column_privileges
                  where grantee = 'authenticated' and table_schema = 'public'
                    and table_name = 'silo_mcp_connections' and column_name = 'sender_address'
                    and privilege_type = 'SELECT') then
    raise exception 'BROKEN: authenticated cannot read silo_mcp_connections.sender_address';
  end if;
  if exists (select 1 from information_schema.column_privileges
              where grantee in ('authenticated', 'anon') and table_schema = 'public'
                and table_name = 'silo_mcp_connections' and column_name = 'auth_token') then
    raise exception 'BROKEN: a browser role can read silo_mcp_connections.auth_token';
  end if;
end $$;
