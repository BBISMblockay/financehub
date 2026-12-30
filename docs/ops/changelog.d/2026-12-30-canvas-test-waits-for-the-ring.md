## 2026-12-30 — CI — The canvas test waits for the ring

Two checks in `v2/tests/browser/today-canvas.test.js` read the page once, a frame too early on a busy
runner. "The ring marks it" now waits for the ring, which redraws on the frames after the centre
changes. "No press in the row is cut short" needs every reading over a quarter second to be whole. Test only.
