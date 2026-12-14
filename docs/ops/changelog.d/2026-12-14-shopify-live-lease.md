## 2026-12-14 — the live feed stops trying to rebuild Black Friday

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

## And the reason those days were in the queue at all

Reading `silo_cron_runs` for the same hours: **99 of 240 runs died with
`WORKER_RESOURCE_LIMIT`** ("not having enough compute resources"), while the
queue stood 42 days deep and almost all of it historical. A refund or an edit on
a Black Friday order marks a 2,500-SKU day dirty, and rebuilding one of those
inside an edge worker is the heaviest thing this function ever attempts — the
worker is killed, the day settles nothing, and it is retried until it burns all
eight attempts.

So the live feed now has a horizon: `daysWithinLiveHorizon`, two days, applied in
`shopify-order-webhook` before anything is queued. The delivery is still recorded
(Shopify's retries still dedupe) and the response says
`ignored: 'beyond_live_horizon'`. Older days are the nightly sync's work, and it
is better equipped for them: hours and a gigabyte in a GitHub runner, not an edge
worker. Blake asked for same-day sales; two days is that, plus a day for the
shop's own clock. Mutation `anyoldmark`.

`MAX_DAYS_PER_RUN` is 1 for the same reason: three days of a busy store in one
worker is how a run reaches that limit. Throughput does not depend on it — every
delivery kicks a run of its own, with the minute job behind that.

And a lost lease is now reported (`lease_lost`, mutation `quietlease`). The RPC
answering `false` is not an error — another sweep holds the day — but it was the
one failure that left no trace anywhere: attempts climbed, `last_error` stayed
null, the run answered `ok`. That silence is why a lease too short for a heavy
day went unnoticed for hours.

## The bound is in the claim too (20261214170000)

The webhook refusing to queue a historical day does nothing for the days already
queued: `shopify_claim_live_refresh` takes the oldest dirty day first, one per
run, so today's sales would have waited behind a backlog that can only end in a
killed worker. The claim now takes only `current_date - 3 .. + 1` — the generous
end of the same rule, because the day strings are the shop's local day. A day
outside it is never claimed, not deleted and not marked clean: it is an honest
record that the day is owed to the nightly, and `shopify_webhook_prune` clears it
once it is no longer dirty. The migration also releases the leases the old
function left behind, keeping their attempt counts. Mutation `anyoldclaim`.

Four more from this PR's own review, all fixed in it: the suite's fixtures carry
fixed dates while the new horizon is measured against a clock, so every handler
in it is now built with a pinned one (without that the suite would have started
failing three days later with nothing changed); a beyond-horizon delivery IS
recorded, with no day on it, which is what the comment claimed and the code did
not; the horizon bounds the future as well, since a skewed `created_at` yields a
day nothing would ever reconcile; and `pending_more` became `stopped_at_cap`,
because at one day per run the old field was true after every claim.

## And four from the second cycle

- **A dirty day outside the horizon could never drain.** The claim skips it, so
  `shopify_finish_live_refresh` is never called for it and `refreshed_at` stays
  null — and the prune only deleted days that were CLEAN. One refund on a Black
  Friday order would have left that day dirty for ever: a row per historical day
  ever touched, and `days_pending` in `shopify_live_freshness_v` — the view a
  page reads to say "as of N min ago" — permanently reporting a backlog that
  could never drain. The prune now also deletes a dirty day ten days past the
  horizon (the row was only ever a note to rebuild; `sales_by_day` is untouched),
  and `days_pending` counts only days the live feed still owes. Mutations
  `keepunclaimable`, `pendinganyday`.
- `LIVE_DAY_HORIZON_DAYS` now means what it says: 2 admits today, yesterday and
  the day before. It was admitting four days, so raising it to 3 would have
  silently admitted five. The database's bound stays one day looser on purpose.
- Check 14 passed `now` twice and the second, hardcoded one won — so the check
  added in cycle 1 to stop the suite rotting was not using the pinned clock.
- `docs/agents/edge-functions.md` describes both functions as they now are.
  CLAUDE.md sends the next session to that file first.

(And the trap documented earlier in the day caught this PR too: 20261214170000
re-creates the freshness view, so `invokerview` and `viewnofilter` went
vacuously green until they were applied to that file as well. A migration that
re-creates something undoes a mutation of it.)
