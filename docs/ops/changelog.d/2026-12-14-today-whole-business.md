## 2026-12-14 — Today draws the whole business on the loop

- Every `silo_board_areas` row is now on the business loop, every read. An area a live
  story is filed under is sized by its stake as before; an area whose stories are all under
  $2,500 is drawn small (and still named in the quiet line); every other area is one small
  node that says only what its checks proved this read — clear, left (it raised something a
  person chose to leave), reading, not read, or not watched yet (no check filed under it).
- Pressing a small area dims the rest without magnifying it; the side and the page say what
  is true of it and link to the page that owns it. A zoom on an area of the business holds
  when its story goes quiet; only Other ends.
- Hub reads "N loops · M need you". Phone list carries all areas.
- Tests: `v2/tests/browser/today-canvas.test.js` 143 checks, 49 mutations (new: calmhidden,
  blindclear, failedclear, leftclear, focusgeneric, calmzoomends).
