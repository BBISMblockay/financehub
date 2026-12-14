## 2026-12-14 — a store that was just installed lands on a row you can act on

A connection made by the Shopify app install arrives with `last_test_status`
null, and every control on its row in `v2/integrations.html` is gated on that
field (`testedOk` / `canSync`). So a merchant who finished the install landed on
a row with no sync toggle, no 90d/365d/730d buttons and no "Sync now" — only
Re-test, Reconnect and Remove — and nothing on the page said to press Re-test.
The "Start first import" row, the only thing that enrols a store, was gated the
same way, so it was invisible too.

Measured on production 2026-12-14: four of the last six Shopify connections
never got past that state, three of them Shopify's own app-review stores
(Dec 1, Dec 4 and Dec 11 17:47). Each review came back saying the data didn't
sync. It didn't.

The page now tests an untested, active connection itself, once per row per page
load. A test is a READ of the store, so it needs nobody's consent; **enrolling**
the store — switching the nightly on and queueing the first import — stays the
person's press on "Start first import", so `retest()` takes `{ enrol }` and the
auto-test passes `false`. A store that cannot be reached records
`last_test_status 'error'` and is not retried on every redraw.

Also: the test harness's fake `update()` chain had no `.is()` or `.not()`, so
`v2/integration-enrolment.js`'s pinned write (`.is('meta->>history_backfill',
null)`) raised "query.is is not a function" under test — a TypeError that reads
exactly like a page bug. Both are now accepted and recorded like any other
filter.
