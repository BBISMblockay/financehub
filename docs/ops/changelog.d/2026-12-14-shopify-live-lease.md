## 2026-12-14 — a live rebuild's lease outlives its own run

`shopify-live-refresh` leased a day for 180 seconds. Production, within three
hours of the feature going live, showed that this is shorter than a heavy day's
rebuild: a Black Friday day on Baseballism is 2,500+ SKU rows, its rebuild
outran the lease, another sweep re-claimed the day while the first run was still
working, and the first run's settle then found a different owner and cleared
nothing — which is the guard behaving exactly as designed, since a run whose
lease has been taken must not mark a day clean. The day's `attempts` climbed with
no `last_error` at all (nothing had failed), and after eight of those it parked
at the attempt cap and stopped being refreshed live. Measured at one moment: 3
expired leases, 2 days at the cap, 30 of 42 rows untouched by any of it.

No number was ever wrong: a rebuild writes a day whole, and the nightly sync
reconciles. What was lost was the live refresh of those particular days.

`LEASE_SECONDS` is now 420, past the 400-second wall clock a Supabase worker
gets, so a lease can expire only when the run holding it is genuinely dead. The
cost is bounded by the same fact: a day whose run died waits at most seven
minutes for the minute job instead of three. Mutation `shortlease` puts 180 back
and fails the suite.
