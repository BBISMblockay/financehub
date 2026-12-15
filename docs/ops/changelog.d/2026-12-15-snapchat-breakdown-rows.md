## 2026-12-15 — Snapchat imported a live account as zero rows and called it done

Blake connected Snapchat Ads against real, running ads and got
"✓ Snapchat Ads synced: 0 daily rows for 2026-11-15 to 2026-12-15. They now
show on the Marketing pages."

**The cause.** `breakdown=campaign` does not put each campaign in its own
`timeseries_stats` entry. Snap answers with ONE entry for the ad ACCOUNT whose
`timeseries_stat` carries no `timeseries` of its own, and hangs each campaign's
series off `timeseries_stat.breakdown_stats.campaign[]`, each with its own `id`
and `timeseries` (developers.snap.com, Measurement). `fetchSnapchatAdsRows`
read `stat.timeseries` alone, so every page yielded nothing while
`request_status` said SUCCESS — no error, no retry, nothing to see.

Both shapes are now read, because the breakdown is a PARAMETER: a request
without one gets the account's own series and the account's id, a request with
one gets each breakdown entity's series and that entity's id. Any breakdown key
is walked, not `campaign` alone, so asking by ad squad needs no change here.

**Why 20 tests and two review cycles missed it.** The fixture answered the
breakdown request with the shape of a request that has no breakdown — the
parser's own assumption, written twice. It now answers the way the parameter
says, and that correction alone fails 7 of the suite's tests against the old
parser. `flatonly` pins it.

**And a run that wrote nothing no longer reads as a finished import.** The run
did reach Snap and did not fail, so this is not the error line; but a tick, a
count of nothing and a promise about pages with nothing on them is exactly how
a broken import passes for an account with no spend. Zero rows now says so, and
says the two things it can mean. `zero-is-success` pins it.

`.bcn-status--warn` had no rule at all, though thirteen files already pass
`warn` to `setStatus` — Integrations, Inventory, Launch Calendar, Today, Today
board, WoW Report, Marketing Ops, Onboarding, PO Report, Ask SILO, Connect AI,
the Windsor test page and the Shopify install script — so every one of those
notices rendered as the bare bar. It uses `--bcn-warn`, the token the pills and
dots already use. No new variable.

**Review found two more routes to the same silent zero, and both are fixed
here.** Snap sends its own verdict WITH HTTP 200: `request_status` for the
request and `sub_request_status` per entry, neither of which
`fetchJsonOrThrow` can throw on. Unread, a refused request parsed as an answer
with no days in it. Both are now thrown, so a refusal names itself. And the
account-level fallback was keyed on a breakdown KEY being present rather than
on days being in it, so a breakdown answering with entities that carry no
`timeseries` would have skipped the account's own series and yielded nothing
again. `okstatus` and `shapeonly` pin them.

**The card says it too, not only the toast.** The toast lives fifteen seconds
and only on the manual Sync now, while the run Blake's data actually arrives by
is the nightly — which stamped `last_sync { ok: true }` with no warning. Zero
rows now rides out on `syncOutcome` from both paths, as a WARNING and not an
error, because an account with no delivery really does return nothing: the card
says which two things it can be and a retry stays on offer. Platform-agnostic,
because nothing about zero rows is Snapchat's. `zero-not-noted` pins it.
