## 2026-12-10 — A closed or paused affiliate program keeps recording its orders

The nightly Affiliate Studio run visited programs with `status = 'active'` only, so the day a
program closed SILO stopped matching orders to its codes and links. Closing a program switches
nothing off in the store, so those codes stay usable at checkout: a code that leaked after its
program closed showed no uses anywhere in SILO. Found on Baseballism's first test code, 156 of
whose 157 uses were unrecorded.

`scripts/lib/affiliate-commissions-core.mjs` now sweeps every program that is not a draft
(`SWEPT_PROGRAM_STATUSES`) and gates the money steps — accrual and the seed payback — on
`EARNING_PROGRAM_STATUSES`, still `active` alone. So a closed or paused program is recorded and
accrues nothing, and the `sync_jobs` record carries `program_status` and `recorded_only` so a run
with no entries reads as the rule rather than as a run that did nothing. Refund reversal on orders
credited while the program was active keeps running for every swept program.

Two new mutations in CI: `activeonly`, `closedaccrues`.
