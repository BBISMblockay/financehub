## 2026-12-30 — CI — Three more suites wait for the page

`canvas-setup`, `today-ask` and `today-board` each had a check that looked at a fixed moment, which a
busy runner misses. They now wait for the thing they check. Found by running all 24 swept suites many at
once. Test only.
