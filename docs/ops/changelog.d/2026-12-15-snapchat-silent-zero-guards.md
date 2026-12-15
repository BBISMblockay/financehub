## 2026-12-15 — The other three routes to a silent zero (Snapchat, and every platform)

Follow-up to `2026-12-15-snapchat-breakdown-rows.md`, which merged nine minutes
before these review fixes pushed. The parser fix is what brought Blake's real
Snapchat spend in (62 rows, 2026-11-15..12-15); these are the remaining ways the
same fault — an import that brought back nothing and called itself healthy —
could happen again.

**Snap sends its own verdict WITH HTTP 200.** `request_status` for the request
and `sub_request_status` per entry, neither of which `fetchJsonOrThrow` can
throw on. Unread, a refused request parsed as an answer with no days in it.
Both are thrown now, carrying Snap's `debug_message`, so a refusal names
itself. `okstatus` pins it.

**The account-level fallback keyed on the wrong thing.** It fell back to the ad
account's own series only where no `breakdown_stats` key was present, so a
breakdown answering with entities that carry an empty `timeseries` would have
skipped the fallback and yielded nothing again. It now keys on whether any
series actually has points. `shapeonly` pins it.

**And that fallback is settled once per chunk, not per page.** The stats request
pages at 200, so an account with more than 200 campaigns can answer page 1 with
real per-campaign days and a later page with campaigns that had none. Decided
per page, the ad account's own daily totals then land beside page 1's
per-campaign rows for the same days under a different `row_hash`, and anything
summing `marketing_kpis_daily` by account and day counts the spend twice. The
breakdown's rows and the account's rows are kept apart for the whole chunk and
only one set is kept. `pagefall` pins it.

**The card says it too, not only the toast.** The toast lives fifteen seconds
and only on the manual Sync now, while the run data actually arrives by is the
nightly — which stamped `last_sync { ok: true }` with no warning. Zero rows now
rides out on `syncOutcome` from the campaign path, the Sync now handler and
Search Console, as a WARNING and not an error, because an account with no
delivery really does return nothing: the card says which two things it can be
and a retry stays on offer. It is PREPENDED to any existing warning, because
`scrubSyncError` ends in a 300-character slice and the conversion-refusal
warning alone runs to about 262 of them. Platform-agnostic, because nothing
about zero rows is Snapchat's. `zero-not-noted` pins it.

**Every Snapchat mutation pattern is now asserted on every run of the suite.**
`flatonly` went stale within one PR of being written — the line it searched for
was rewritten by the same change that added it to the CI gate, and the loop
reads any non-zero exit as "the guard is tested", so a vacuous mutation looks
exactly like a working one. The run-handler suite has checked all of its
patterns since #1224; this is the same loop.

**Review cycle 2.** Search Console's zero now counts its SITE rows too — a day
with a site total and no page or query rows is a day Google attributed nothing,
a measured fact, so summing only the detail cuts would have stamped a permanent
false "imported nothing" on a property whose attribution is zero. A conversion-
field refusal that Snap delivers as HTTP 200 falls to the narrower field set
rather than failing the account outright, since `snapchatFieldRefusal` answers a
4xx only and can never see that shape (`ok200hard`). The chunk is pushed one row
at a time rather than spread as call arguments, because the case this split
exists for — more than 200 campaigns over 30 days — is where a spread becomes a
`RangeError`. The card heading reads "Last sync imported nothing." for a
zero-row run instead of understating it as a shortfall (`zero-head`). And the
workflow's mutation list is now asserted against the suite's own, because the
two were duplicated with nothing holding them together — which is the same hole
as a vacuous mutation, one level out.
