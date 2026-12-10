## 2026-12-10 — The Routines page is retired; the engine stays

Blake, after reading the page as a user: *"I feel like current keep able routines
are wierd and all time triggered… I don't even understand the keep ables now.
Like what."* and *"remove current routines as roles will pick up routines
later."*

The page asked a person to assemble a cron job out of a sentence we wrote about
our own tables — a number, a frequency and a time, per rule — and in Test
Company seven of the eight rules on offer had no rows to match at all. The one
routine ever saved there (stale product concepts) could never raise a card,
because that workspace holds no product concepts.

**Gone from the app:** the `Routines` nav row (`reports/routines`, a `tabOf` of
Ask SILO) and the `Routines` link in the Ask SILO header. There is no way in
from the app at all, and nothing anywhere can create a routine.

**What `v2/routines.html` keeps: Pause, and nothing else.** An independent
review of this PR put it plainly — before retiring Routines, keep a way to
pause any schedules that still run. The clock does not stop when the page goes,
so the URL now serves a pause-only screen: what is still scheduled, when it
next runs, and Pause or Resume. No rules on offer, no cadence pickers, no
number to tune, no capability id on screen. A new suite,
`v2/tests/browser/routines-paused-only.test.js` (15 checks), asserts both the
pause path and the absence of every retired control, with mutations `nopause`
and `pausestuck`. The old `routines-page.test.js` and its ten mutations go with
the interface they tested.

**Untouched underneath, deliberately:** `silo_routines`, `silo_routine_runs`,
`silo_routine_record_runs`, `silo_routine_finders` and its 8 rows, the 13 action
capabilities, `silo_routine_find`, `silo_routines_tick()` and its pg_cron job.
Roles will take this surface over and use all of it. No migration, no data
change, nothing paused.

**Worth knowing:** the clock still runs, so the one saved routine still fires
every weekday at 7 AM Pacific. It matches nothing and raises nothing, so no
card is stranded — but "nothing is stranded today" is not a pause path, which
is why the screen above exists.

New guard: `ASK_SILO_HEADER_MUTATION=routinesback` restores the header link and
fails the suite, so the retired action cannot quietly come back.
