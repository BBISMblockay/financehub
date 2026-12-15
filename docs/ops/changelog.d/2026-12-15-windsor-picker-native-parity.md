## 2026-12-15 — Amazon and Snapchat are grouped as SILO's own in the Windsor picker

`NATIVE_INTEGRATIONS` in `v2/windsor-picker.js` named neither `amazon` nor
`snapchat`, so the Windsor picker offered both as ordinary Windsor sources
instead of grouping them as SILO's own and pointing at SILO's connector.
Snapchat's launch added them to the sync core's `NATIVE_CONNECTION_TABLES` and
left this list behind; Amazon never had an entry at all.

**What this does and does not fix.** It is presentation: the grouping is never
a filter, and the source stays connectable from the disclosure. One writer per
day is kept by `supersededByNative()`, which reads
`NATIVE_CONNECTION_TABLES` directly, so linking Snapchat through Windsor was
not double-counting spend for a company whose native connection is on. What was
wrong is that the picker sent a person down the Windsor route for a source SILO
syncs itself — no pointer at the real connector, and the native group's count
wrong.

The browser list is no longer a second list to remember: the parity assertion
derives it from `NATIVE_CONNECTION_TABLES`. It lives in
`scripts/tests/windsor-native-precedence.test.mjs` rather than beside the
picker's own unit tests, because only that suite is gated on
`scripts/lib/windsor-sync-core.mjs` — a PR adding a source to the map and
touching no `v2/` file would never have run it in the unit suite, which is
exactly the "forgotten in one of the two places" case. `v2/windsor-picker.js`
joins the same scope list, so a change to either side runs it, and the
`pickerdrop` mutation proves the guard bites. `DIRECT_SYNC_SOURCES` are
shielded by a different mechanism and stay an explicit, asserted exemption.
