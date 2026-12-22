## 2026-12-22 — Data freshness check — A demo workspace no longer re-syncs every store

One stale company makes the freshness check re-sync every store inline. A
workspace kept for a vendor's app review has no buyers, so it read as stale on
every pass, kept the check red, and on 2026-12-22 started a second full sync
beside the scheduled one; the two collided on the largest store.

The check now skips workspaces flagged `company_settings.is_demo`, the flag the
daily reconcile pass already uses, and names each one it skipped. The syncs still
cover them. If the flag cannot be read, every company is judged, so a real
store's repair never depends on it.

Files: `scripts/check-sales-freshness.mjs`,
`scripts/tests/freshness-demo-companies.test.mjs`, `sync-tests.yml`. No
migration, nothing to deploy.
The workspace that caused this must be flagged in data for the skip to apply.
