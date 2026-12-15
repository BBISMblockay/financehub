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

`.bcn-status--warn` had no rule at all, though six pages already pass `warn` to
`setStatus` (Integrations, Inventory, Launch Calendar, Today, WoW Report), so
every one of those notices rendered as the bare bar. It uses `--bcn-warn`, the
token the pills and dots already use. No new variable.
