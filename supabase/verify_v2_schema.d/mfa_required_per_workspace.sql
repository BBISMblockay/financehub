-- ── Two-step sign-in REQUIRED per workspace (20261215010000) ──
-- Catalogs only: a plain table reference resolves at PLAN time and would abort
-- this file between a merge and its apply.
select
  case
    when to_regprocedure('public.mfa_enrollment_overdue()') is null
      or to_regprocedure('public.mfa_requirement_status()') is null
      or to_regprocedure('public.set_workspace_mfa_requirement(boolean, integer)') is null
      then 'MISSING: run 20261215010000_mfa_required_per_workspace.sql'
    when not exists (select 1 from pg_attribute a
                      where a.attrelid = to_regclass('public.entity_memberships')
                        and a.attname = 'mfa_due_at' and not a.attisdropped)
      then 'MISSING: entity_memberships.mfa_due_at'
    -- The requirement is only real where the hook reads it.
    when pg_get_functiondef(to_regprocedure('public.silo_check_request()')) !~ 'mfa_enrollment_overdue\(\)'
      then 'CRITICAL: the Data API hook no longer refuses a member who never enrolled -- a workspace that requires two-step is not enforcing it'
    when pg_get_functiondef(to_regprocedure('public.silo_check_request()')) !~ 'mfa_enrollment_required'
      then 'CRITICAL: silo_check_request() lost the mfa_enrollment_required code -- the app cannot tell the enrol screen from the code step'
    -- Without the allowlist a blocked session cannot read its own deadline or
    -- switch workspace, and the person has no way out of the block.
    when pg_get_functiondef(to_regprocedure('public.silo_check_request()')) !~ '/rpc/mfa_requirement_status'
      or pg_get_functiondef(to_regprocedure('public.silo_check_request()')) !~ '/rpc/set_active_company'
      then 'CRITICAL: silo_check_request() no longer allowlists the paths a blocked session needs -- a member past the deadline is stuck with no way to enrol or switch workspace'
    when not exists (select 1 from pg_policy
                      where polrelid = to_regclass('storage.objects') and polname = 'mfa_session_required'
                        and not polpermissive
                        and pg_get_expr(polqual, polrelid) ~ 'mfa_enrollment_overdue'
                        and pg_get_expr(polwithcheck, polrelid) ~ 'mfa_enrollment_overdue')
      then 'CRITICAL: storage.objects does not refuse a member who never enrolled -- files stay readable past the deadline'
    -- An argument to a function granted to `authenticated` is an assertion, not
    -- an instruction (#1570, twice): the status RPCs must report on the caller.
    when pg_get_function_identity_arguments(to_regprocedure('public.mfa_requirement_status()')) <> ''
      or pg_get_function_identity_arguments(to_regprocedure('public.mfa_switchable_companies()')) <> ''
      then 'CRITICAL: a two-step status RPC takes an argument -- it must read the caller''s own membership only'
    when pg_get_functiondef(to_regprocedure('public.set_workspace_mfa_requirement(boolean, integer)')) !~ 'is_owner_admin_of_company'
      or pg_get_functiondef(to_regprocedure('public.extend_member_mfa_deadline(uuid, integer)')) !~ 'is_owner_admin_of_company'
      then 'CRITICAL: a two-step write is no longer owner_admin-gated -- any member could require it or move a deadline'
    -- Without this trigger a member who JOINS after the flag is on gets a NULL
    -- deadline, which reads as not due for ever.
    when not exists (
      select 1 from pg_trigger t
       where t.tgrelid = 'public.entity_memberships'::regclass
         and t.tgname = 'entity_memberships_stamp_mfa_due_at'
         and not t.tgisinternal)
      then 'CRITICAL: a new membership is no longer given a two-step deadline -- joining after the flag is on bypasses it'
    when has_function_privilege('anon', to_regprocedure('public.set_workspace_mfa_requirement(boolean, integer)'), 'execute')
      or has_function_privilege('anon', to_regprocedure('public.extend_member_mfa_deadline(uuid, integer)'), 'execute')
      then 'CRITICAL: anon can change a workspace''s two-step requirement'
    else 'ok'
  end as mfa_required_per_workspace;
