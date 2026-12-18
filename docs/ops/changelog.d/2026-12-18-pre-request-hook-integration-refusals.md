## 2026-12-18 — the pre-request hook gets its two developer-API refusals back

`public.silo_check_request()` is the PostgREST pre-request hook. 20261020030000 gave it two jobs
for an integration token: refuse a connection whose grant has been revoked (`integration_revoked`)
and confine the token to the API path (`silo_api_path_allowed`). 20261215010000 replaced the whole
function to add the two-step rules and carried neither forward — a `create or replace` of a
function another migration owns, which Postgres accepts in silence. Production ran without both
from the day it applied.

The drift check reported `BROKEN — the pre-request hook no longer refuses a revoked connection`
from the 2026-12-15 scheduled run. The CRITICAL about path confinement sat behind it unprinted,
because the check is one CASE and stops at the first match.

What it opened, read off production on 2026-12-18: `silo_integration` can SELECT no table but holds
EXECUTE on 136 functions in `public` through Supabase's default privileges, and `silo_revoked`
holds 113. The path allowlist is what kept a token to the one report RPC, so without it a live
token could call any of those by name, and a revoked one was not stopped at the door either. 19
grants were live.

20261218235000 restores both with the two-step rules intact. **The integration block now runs
first**, before the always-reachable path list: that list is for a signed-in person finishing
two-step login, and reaching those three paths through its early return is precisely the
confinement being restored. No grant is restated — `create or replace` keeps the function's
privileges, and every role PostgREST switches to already holds EXECUTE.

**The integration block does not `return`.** `mfa_session_satisfied()` has an integration branch of
its own — it asks whether the GRANT was consented at `aal2` — so returning early after the two
refusals would skip a refusal 20261020030000's hook applied by falling through, which would be a
quieter version of the same regression. `mfa_enrollment_overdue()` is person-only by construction
(it begins `auth.uid() is not null`), so a token reaches it and it answers false; no special case is
needed. Raised in review cycle 1 and pinned by two more mutations. The first version of that pin read the
migration's own comment rather than its code — `mfa_session_satisfied` is named in the comment
above the call — so a `return;` placed between the allowed-path block and the executable call
slipped past it. Cycle 2 caught that; every predicate now strips `--` comments first and looks for
the executable `if not public.mfa_session_satisfied()`.

`scripts/tests/pre-request-hook-keeps-every-refusal.test.mjs` is the guard for the class, not the
instance: it reads every migration that defines the hook, in version order, and fails when the
newest drops a refusal an earlier one introduced, or when an early return is placed ahead of the
integration block. Pointed at the tree without 20261218235000 it names the real fault and the
migration that caused it. Each existing suite applied only its OWN migration, which is why none of
them could ever have seen this.
