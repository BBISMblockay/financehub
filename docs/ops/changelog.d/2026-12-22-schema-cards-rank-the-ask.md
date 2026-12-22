## 2026-12-22 — Ask SILO ranks its data cards on the person's own words

"make me a cash board" never saw the bank balances view: the Today summary
appended to the ask outscored the word "cash", and a name match on "board"
pulled in dashboard and onboarding tables. Cards now rank on the ask itself
(appended page context only when the ask has no words of its own), names match
on whole words, and a keyword equal to the word asked scores like a name, more
so when several keywords share it. `schema-map-lib.mjs`; 4 new tests.
