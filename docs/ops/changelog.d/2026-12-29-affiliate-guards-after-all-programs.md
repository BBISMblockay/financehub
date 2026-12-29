## 2026-12-29: two Affiliate Studio guards repaired after the all-programs change

Main's "Affiliate Studio guards" went red after #1981 and #1985. The page was right; two guards had stopped testing anything.

- `loadgen` (a slower company-wide read must not land on Settings): the check read a tab badge, and badges are not redrawn for a program with no health row, which that fixture lacked. It now lives in `affiliate-all-programs.test.js` with a health row per program, and fails when the guard is removed.
- `plemaildrops` (ticks survive a refused Email): retired. It tested the refusal to email two programs at once, which #1981 removed on purpose. The suite still asserts that one message opens for affiliates of both programs.
