## 2026-12-30 — Tests — The tracker figures check waits for the figures, not for 600 ms

`v2/tests/browser/silo-build-views.test.js` section 7 checks that no figure is drawn from rows the
person cannot see. It slept 600 ms and then looked, but the figures' own page parts load first, so on
a slow runner it looked before a figure could have appeared and passed with its guard removed. The
"Today board guards (builds)" job went red on main that way at `4621d1c0` ("mutation falsezero did
not fail the suite"). It now waits for the grid the tiles stand in, which is put in once those parts
have loaded, and counts the tiles. Test only.
