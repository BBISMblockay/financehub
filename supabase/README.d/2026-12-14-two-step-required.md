## Two-step required per workspace (`20261214210000`)

`mfa_session_satisfied()` (20261014000000) makes an ENROLLED user's session
prove aal2. This migration adds the other half: a workspace can require that its
members enrol at all.

| Object | What it is |
|---|---|
| `entities.meta.mfa_required`, `.mfa_grace_days` | the flag and grace period, as DATA |
| `entity_memberships.mfa_due_at` | the deadline, per membership |
| `mfa_required_for_company(uuid)` | reads that flag |
| `mfa_enrollment_overdue()` | no verified factor, active workspace requires it, own deadline passed |
| `mfa_requirement_status()`, `mfa_switchable_companies()` | the caller's own state; NO arguments |
| `set_workspace_mfa_requirement(boolean, integer)` | owner_admin; flag + every undated deadline in one call |
| `extend_member_mfa_deadline(uuid, integer)` | owner_admin; pushes one date out, never an exemption |
| `remind_workspace_two_step()` | owner_admin; one bell per member without a factor, per day |
| `workspace_two_step_v` | deliberate definer view (it reads `auth.mfa_factors`); its tenant boundary is `entity_id = active_company_id()` plus owner_admin |

The hook refuses every Data API request, including the ones a blocked browser
needs to read its own deadline or switch workspace, so `silo_check_request()`
carries a named `request.path` allowlist for exactly those three RPCs. Rollback
is still one statement:
`alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';`

Tests: `scripts/tests/mfa-required-database.test.mjs` (real Postgres, six
mutations) and `v2/tests/browser/two-step-required.test.js`.
