## Routines (`20261208230000`)

`silo_routines` is a card someone kept plus a WHEN. `silo_routines_tick()` runs
on pg_cron every ten minutes and raises each due routine's card as `proposed`,
`requested_by` the person who kept it; approval is unchanged
(`silo_action_approve`). Rules worth knowing before changing anything here:

- **`level` is pinned to `'raise'`.** The CHECK is the guard, not a default.
  A routine that ACTED would spend the owner's stored vendor credential with
  nobody present.
- **The firing is SQL only.** No edge function, no `NO_JWT_FUNCTIONS` entry.
  `silo_routines_raise_due` and `silo_routines_tick` are revoked from `anon`
  and `authenticated` — a client that could call them could raise every
  workspace's due cards on demand.
- **The slot is claimed by the statement that finds the work.** One
  `with due as (… for update skip locked) update silo_routines … returning
  s.*, due.was_due`; `was_due is null` means the routine was only being armed.
  Do not split that into a find and a separate claim.
- **`silo_routine_next_run_at` is the third copy of the cadence math** (report
  delivery has two in JS). It is pinned against `computeNextRunAt` over 495
  fixtures, including both US and NZ DST changes, and it copies two quirks on
  purpose: strictly tomorrow-or-later, and an unparseable preset becomes
  tomorrow 07:00 rather than NULL.
- **Skip reasons are a closed vocabulary** and the page has a sentence for each
  one. `card_waiting` (a card is visibly waiting) and `card_waiting_race` (the
  unique index refused the insert) are deliberately distinct: a race and a
  waiting card are two different facts.
- **Clients never write these tables.** `silo_routines` and
  `silo_routine_runs` have a SELECT policy only, and `insert, update, delete`
  are revoked from `authenticated`.
