## Private owner pay review

This one-cycle workflow stores the roster, named reviewers, decisions, an append-only decision history, and metadata-only audit events in an unexposed schema. It ships empty. The three browser RPCs are available only to authenticated sessions. Each rechecks the current assurance level (AAL2), active workspace, active membership/profile, and a UUID grant for that cycle. General owner, executive, admin, and finance permissions do not confer access. Revoking the explicit grant ends future requests; an auditor can verify export events without a log of pay or notes. The write RPC rejects stale concurrent edits and does not write to payroll. Each successful save appends the exact choice, amount, note, confirmation, actor, time and version in the same transaction. This private history is not returned by the browser review or export RPCs.

The chartless summary is the landing view; changes to annual salary and hourly rates are deliberately separate. Supporting details remain visible. The roster is never stored in local browser storage or served as a static asset. Excel export requires its own grant. Anyone allowed to read the full review can still manually copy what they see.

### Rollout

- No use of a shared password. Participants sign in with their own SILO account and must complete two-step verification before any review data is read.
- Verify the intended tenant and the four active employee accounts using the normal admin roster. Owners must confirm who gets export access. Create the cycle closed, seed the approved workbook through a restricted operator path (no real salary rows or UUID allowlist committed to the repo), and exclude all struck-through rows. Never make the private schema available to PostgREST or generic reporting/search/Ask SILO.
- A trusted operator may set a profile UUID only from a confirmed employee-to-SILO match; users with no match or no company avatar see initials. Images must come from SILO's own avatar bucket.
- Verify a nonlisted owner/admin and a wrong-workspace session receive no data, export is restricted, and the authorized reviewer can sign in, review, and save before distributing the private cycle URL. This change does not grant access or send invitations.
- To stop reviews, close the cycle, then revoke individual grants if required. For emergency rollback, revoke execute on the three browser RPCs before removing the route; retain restricted evidence rather than dropping real rows inadvertently.

Migration is idempotent. A PGlite regression replays it twice and checks fail-closed access, tenant isolation, optimistic versioning, exports, and revocation. No production fixture is installed by the migration.
