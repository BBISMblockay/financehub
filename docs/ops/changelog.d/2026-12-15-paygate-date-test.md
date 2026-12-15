## 2026-12-15 — The paygate date check no longer depends on the calendar

`tests/platform-admin-paygate.browser.mjs` typed a hardcoded `2026-12-20` into
the trial-end box. The fixture's stored trial is `now + 5 days`, so on
2026-12-15 the typed day WAS the stored day — and `/v2/platform-admin.html`
deliberately sends only a date that changed, to avoid silently extending a trial
whenever somebody edits the note. So nothing was sent, `new Date(undefined)`
read as 1970, and `public-landing` went red on main and on every open PR with
`1970 !== 2026`.

The typed day is now derived (`now + 23 days`), the check asserts up front that
it differs from the stored day, and the expected instant is computed from that
same day instead of being spelled out — so the check can never again pass or
fail because of what today is. Page behaviour is unchanged.
