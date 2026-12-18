-- The PostgREST pre-request hook lost both developer-API refusals.
--
-- 20261020030000 gave public.silo_check_request() two jobs for an integration
-- token: refuse a connection whose grant has been revoked
-- (`integration_revoked`), and confine the token to the API path
-- (`silo_api_path_allowed`). 20261215010000 then replaced the whole function to
-- add the two-step rules and carried neither forward -- a `create or replace`
-- of a function another migration owns, which Postgres accepts in silence.
-- Production has been running without them since that migration applied: the
-- drift check reported `BROKEN -- the pre-request hook no longer refuses a
-- revoked connection` from the 2026-12-15 scheduled run, and the CRITICAL
-- about path confinement sat behind it, unprinted, because the check is one
-- CASE and stops at the first match.
--
-- What that opened, read off production on 2026-12-18: silo_integration can
-- SELECT no table, but holds EXECUTE on 136 functions in `public` through
-- Supabase's default privileges, and silo_revoked holds 113. The path
-- allowlist is what kept a token to the one report RPC, so without it a live
-- token could call any of those by name, and a revoked one was not stopped at
-- the door either. 19 grants were live at the time.
--
-- This restores both, with the two-step rules intact. ORDER MATTERS: the
-- integration block runs FIRST, before the always-reachable path list, because
-- that list exists for a signed-in person finishing two-step login and an
-- integration token has no business at any of those three paths -- reaching
-- them through the early return is exactly the confinement this restores.
create or replace function public.silo_check_request()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_path text := coalesce(current_setting('request.path', true), '');
begin
  -- 20261020030000. First, so that no later early return can skip it.
  if public.silo_api_is_integration() then
    if not exists (select 1 from public.silo_api_grant()) then
      raise sqlstate 'PGRST' using
        message = json_build_object(
          'code', 'integration_revoked',
          'message', 'This connection is no longer authorized.',
          'hint', 'Reconnect the application in SILO to continue.')::text,
        detail = json_build_object('status', 403, 'headers', json_build_object())::text;
    end if;
    if not public.silo_api_path_allowed() then
      raise sqlstate 'PGRST' using
        message = json_build_object(
          'code', 'integration_not_allowed',
          'message', 'This connection cannot use that feature.',
          'hint', 'The SILO API serves reports; see the API documentation.')::text,
        detail = json_build_object('status', 403, 'headers', json_build_object())::text;
    end if;
  end if;
  -- NO `return` here, and that is load-bearing. mfa_session_satisfied() has an
  -- integration branch of its own -- it asks whether the GRANT was consented at
  -- aal2 -- so returning early would skip a refusal that 20261020030000's hook
  -- applied by falling through, and would be a quieter version of the same
  -- regression this migration is fixing. mfa_enrollment_overdue() below is
  -- person-only by construction (it begins `auth.uid() is not null`), so a
  -- token reaches it and it answers false, which needs no special case.

  -- 20261215010000. Always reachable, whatever either predicate says. Each is
  -- SECURITY DEFINER, takes either no arguments or a company the caller must
  -- belong to, and reads only the caller's own rows.
  if v_path in ('/rpc/mfa_requirement_status',
                '/rpc/mfa_switchable_companies',
                '/rpc/set_active_company') then
    return;
  end if;

  if not public.mfa_session_satisfied() then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'mfa_required',
        'message', 'Enter the code from your authenticator app to continue.',
        'hint', 'Sign in again to finish two-step login.')::text,
      -- PostgREST parses DETAIL with `status` AND `headers` both required
      -- (PgRaiseErrDetails, v12-v14); without headers it answers 500 PGRST121
      -- instead of this 403.
      detail = json_build_object('status', 403, 'headers', json_build_object())::text;
  end if;

  if public.mfa_enrollment_overdue() then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'mfa_enrollment_required',
        'message', 'Turn on two-step sign-in to continue.',
        'hint', 'This workspace requires it.')::text,
      detail = json_build_object('status', 403, 'headers', json_build_object())::text;
  end if;
end;
$$;

-- No grant is restated: `create or replace` keeps the function's existing
-- privileges, and every role PostgREST switches to already holds EXECUTE
-- (checked live 2026-12-18: anon, authenticated, service_role,
-- silo_integration, silo_revoked, and silo_api_exec through authenticated).
-- Revoking and regranting here would risk breaking every request to fix none.
