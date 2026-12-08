## 2026-12-08 — Routines: a card you keep, raised again on a clock

Ask SILO can already carry out a card. Until now the only way to have the same
thing happen tomorrow was to ask again, and each ask cost a model round (median
49¢ over the 229 questions of the last 30 days). A **routine** is one of those
cards with a WHEN: the clock raises the identical card, `proposed`, attributed
to the person who kept it, and a person still presses it. No new execution
path, and $0 of model per firing.

- `supabase/migrations/20261208230000_silo_routines.sql`
  - `silo_routines` / `silo_routine_runs`, read-only to clients (the owner and
    the workspace's admins), every write through a definer RPC.
  - `level` is pinned to `'raise'` by a CHECK. Acting unattended would use the
    owner's stored vendor credential with nobody present, which is a decision
    nobody has made.
  - The firing is SQL: `silo_routines_tick()` on pg_cron (`4-59/10 * * * *`),
    the way `silo_cron_watchdog` already runs. No edge function, so this
    migration deploys nothing.
  - The due slot is claimed by the statement that finds the work
    (`for update skip locked` + `returning … was_due`), so two ticks cannot
    raise the same card twice, and a routine's first tick ARMS it rather than
    firing immediately.
  - Every firing lands in `silo_routine_runs` as `raised`, `skipped` (one of
    nine named reasons) or `error`, with a CHECK that only a raised run carries
    an `action_id`. Three firings that error in a row pause the routine.
  - `silo_action_authority_ok(...)` lifts `silo_action_approve`'s authority
    CASE so the clock can ask about a NAMED person; losing that authority
    pauses the routine rather than raising a card that cannot be approved.
  - `silo_action_expire_overdue_for(company)` is now the sweep's body, so the
    expiry that frees the one-open-card slot has a single writer.
- `v2/routines.html` — the routines a person keeps, with each firing's reason
  in words, Pause / Resume / Remove, and their own settled cards to keep.
  Reached from the Ask SILO header; `tabOf` in the nav, so the one-row Ask SILO
  section does not become an expandable group.
- Tests: 12 new checks in `scripts/tests/ask-silo-actions-database.test.mjs`
  (cadence parity against the JS over 495 fixtures, the lease, every skip
  reason, the grants) with 10 mutations proved, and
  `v2/tests/browser/routines-page.test.js` with 6.
