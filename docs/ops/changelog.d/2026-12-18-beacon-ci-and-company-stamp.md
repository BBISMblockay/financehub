## 2026-12-18 — Beacon's six unrun suites, and the company stamp its tables were missing

Six test suites arrived with #1836 and #1838 and no workflow ran any of them, so
the Unit job's own contract check — every suite under `scripts/tests` is invoked
by some workflow — failed, and `main` was red from 07:19 UTC. They are now a step
at the end of the Unit job, with their own trigger paths.

Running them found one real fault: `beacon-action-handoff` asserted that "Draft a
customer invoice" matches nothing, which stopped being true when #1838 shipped the
AR draft. The assertion now pins the lane the phrase enters (the customer invoice
draft, never AP intake), which is the boundary it was written to protect.

`beacon_private_trackers`, `beacon_review_schedules`, `beacon_review_runs` and
`beacon_catalog_po_requests` were created without the closing
`attach_stamp_company_entity_id_triggers()` sweep, which production's drift check
reports as a MISSING insert stamp. Migration `20261218230000` runs the sweep. No
row was ever at risk of being filed under the wrong company: all four carry
`company_entity_id NOT NULL` with RLS on, and every live caller sets it, so the
only thing the missing trigger could cause is an insert that fails.

Eight migrations merged on 2026-12-18 with no `post_merge.d` fragment, so the
full rebuild did not replay them; all eight are backfilled here, and a new verify
fragment checks the stamp, RLS and anon reachability of the four tables.
