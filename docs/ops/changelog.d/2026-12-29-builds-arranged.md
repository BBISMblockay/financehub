## 2026-12-29 — Canvas — A build's blocks can be moved, sized, added and removed

SILO decided where every block of a build stood, and the tracker, cards, notes and checklists sat under the figures whatever the person wanted.

- **Arrange** turns every block into a tile on the grid dashboards already use: drag it by its title, size it from its corner, or use its buttons and the arrow keys (Shift sizes it). Wider takes the room from the block beside it. **+ Add block** adds figures, charts and cards of the tracker's own rows, notes or a checklist, and puts back what was just removed. Reset hands the places back to SILO; Cancel changes nothing; Done saves once, as one version. The tracker itself cannot be removed: it holds the rows.
- A place is `at: { x, y, w, h }` on the block, twelve columns wide (`cleanAt`, `placed` in `_shared/silo-build-views.mjs`, verbatim copy in `v2/`). A page from before keeps it through a save. A build where nobody placed anything is drawn exactly as before.
- A change by SILO keeps each block's place, and a new block goes below the rest. The model is never shown the places.
- On a phone the blocks follow each other in the order they were placed, each at its own height. Arrange is for a wide screen.
- A total SILO draws over a chart becomes a figure of its own when the build is arranged (`sum: true` on a kpi).
- Off by default: Arrange is offered where `entities.meta.build_arrange = 'on'`. A build that has places is drawn with them everywhere.

No migration. `silo-chat`, `silo-build-run` and `silo-action-run` deploy on merge; only the first behaves differently.

Tests: `v2/tests/browser/silo-build-arrange.test.js` (with mutations), a case in the build-lib suite, and a signed-in play, `beacon-week.yml` with `live: arrange`.
