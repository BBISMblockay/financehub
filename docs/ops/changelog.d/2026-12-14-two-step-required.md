## 2026-12-14 — Two-step sign-in can be required per workspace

An owner can now require two-step sign-in for their workspace, with a deadline
per member. The requirement is the ACTIVE workspace's, judged the same way every
other gate judges the active company.

- Migration `20261214210000_mfa_required_per_workspace.sql`
  - `entities.meta.mfa_required` / `mfa_grace_days` carry the flag and the grace
    period as DATA, the same shape as `nav_profile` and `ask_silo_actions`.
  - `entity_memberships.mfa_due_at` is the deadline per MEMBERSHIP, so two
    workspaces can require it from different dates. A missing deadline reads as
    not-due, never overdue.
  - `public.silo_check_request()` (PostgREST's `pgrst.db_pre_request` hook) now
    also refuses a member who holds no verified factor once their own deadline
    has passed, with code `mfa_enrollment_required`. The hook refuses
    EVERYTHING, so it carries a named allowlist of the way out:
    `mfa_requirement_status`, `mfa_switchable_companies` and
    `set_active_company`. Enrolment is unaffected — it goes to GoTrue, not
    PostgREST. The aal2 rule of 20261014000000 is unchanged.
  - `set_workspace_mfa_requirement(boolean, integer)` writes the flag and every
    undated member's deadline in ONE statement; `extend_member_mfa_deadline()`
    pushes one member's date out (there is no exempt-for-ever flag);
    `remind_workspace_two_step()` bells each member without a factor, once a day.
    All three are owner_admin of the active workspace only.
  - `mfa_requirement_status()` and `mfa_switchable_companies()` take NO
    arguments and read the caller's own rows.
- `v2/two-step.html` — the countdown and enrolment screen, skippable until the
  deadline and not after it. `pages/config.js` installs an app-wide gate that
  sends a 403 carrying `mfa_enrollment_required` there, and fails soft.
- `v2/settings-team.html` — a Two-step card (on/off counts, the requirement
  toggle, one "Remind the N" press) and a Two-step column, owner only.

**Review cycle 1 found two gaps in the first version of this, both fixed here:**

- A member who JOINED a workspace after the flag was on got a NULL deadline,
  which reads as not due for ever. A `before insert` trigger on
  `entity_memberships` now gives them the workspace's own grace from the day
  they join, and `verify_v2_schema` reports CRITICAL if that trigger goes away.
- Turning the requirement off and on again left spent deadlines in place, so
  members without a factor were refused on the spot while the press that did it
  said fourteen days. An off → on transition now re-dates any deadline already
  in the past, and leaves a live countdown alone.
