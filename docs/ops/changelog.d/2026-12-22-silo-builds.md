## 2026-12-22 — SILO builds: trackers and custom builds are one thing

- A build is sources (SILO reads and the person's connected apps), blocks (figures, chart, table, an editable typed grid whose own columns survive a refresh, checklist, notes, what-if), row actions (canvas reviews) and an optional schedule (refresh, or add new rows). Stored in `silo_builds` with `silo_build_versions` (20261222030000); a scheduled build runs every 5 minutes through `silo-build-run` as its owner.
- silo-chat's `compose_silo_build` replaces `draft_canvas_tracker` and the canvas tiles tool; a change is sent as the build itself, so it grows in place, forks ("New from this") or restores a version. Old private trackers are copied into builds.
- On the canvas, Keep on Today / Every Monday / Save report / Save dashboard become Save and Schedule; the drawer's Builds tab lists yours and the ones shared with you.
- "create a task to …" now opens the private task card (the model was only ever offered `edit_task`, so it chose that, deliberated ~70 s and named it in the answer). Internal skill and tool ids are scrubbed from every answer.
