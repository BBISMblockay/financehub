## 2026-12-08 -- Ask SILO: a good answer is no longer filed as a dead end for one clause

The first real answer after the ticket queue shipped was a full list of what SILO can do in two
connected apps. Far down it said "I can't just do stuff in either system proactively", and that
clause classified the whole answer as a dead end, filed a ticket and printed "Reported to SILO."
under it.

`classifyOutcome` now reads refusal and go-elsewhere wording only where an answer says what it
is: the whole of a short answer (400 characters or fewer), or the first 240 characters of a longer
one. An answer with a query, report or connected read behind it was already never a dead end.
`next-step.test.mjs` carries the shape of the false alarm and the two cases that must still file.
