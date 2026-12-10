## 2026-12-10 — A closed or paused affiliate program keeps recording its orders

The nightly Affiliate Studio run visited programs with `status = 'active'` only, so the day a
program closed SILO stopped matching orders to its codes and links. Closing a program switches
nothing off in the store, so those codes stay usable at checkout: a code that leaked after its
program closed showed no uses anywhere in SILO. Found on Baseballism's first test code, 156 of
whose 157 uses were unrecorded.

`scripts/lib/affiliate-commissions-core.mjs` now sweeps every program that is not a draft
(`SWEPT_PROGRAM_STATUSES`). Recording is not paying, and the refusal to pay lives in the
database: migration `20261210190000` re-states `affiliate_accrue_commissions` so that a program
whose status is not `active` takes a refund back and never writes a new commission — the same
rule a paused rep has had since `20261204090000`. Accrual is therefore still CALLED for every
recorded program, because accrual is also the reversal: skipping it would leave an in-window
refund permanently payable, since the resolver writes the reduced base onto the attribution
first and the any-age re-read then finds nothing to disagree with.

Two smaller rules came with it. A program that can pay is recorded FIRST, because the resolver's
upsert gives an order to whichever program records it first and nothing stops a closed program
sharing a code's text with a live one. And the chained run that fires on every sync stays on the
earning programs; the nightly sweep records the rest. The `sync_jobs` record carries
`program_status` and `recorded_only`, and accrual returns `skipped_inactive_program`.

New mutations: `activeonly`, `closedseeds`, `noaccrue`, `earninglast`, `chainedclosed`
(runner) and `closedprogrampays`, `closednoreversal` (database).
