## 2026-12-29: Affiliate Studio guards well under their time limit

The twenty "Affiliate Studio guards" shards had crept to 24 to 39 minutes against a 40 minute cap, and one was cancelled on #1988. Every guard re-runs the whole suite, and about 80 seconds of that suite was waiting for things that never happen: a timeout passed as the function's argument (so 30 seconds, not 1.5), a click on a row behind an open pop-up, status texts reworded since, and a save that is never sent. Those waits are gone; every assertion is unchanged.

Eight guards the suite defined were in no shard's list and never ran: the seven payout block ones and `adjdupe`. All eight work and are in it now.

Each shard logs how long each guard took, and `ci-scope-gate.test.mjs` fails if a guard or a step belongs to no shard that runs.
