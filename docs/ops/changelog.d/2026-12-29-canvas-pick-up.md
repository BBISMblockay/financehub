## 2026-12-29: Pick up where you left off

The canvas home lists up to three of a person's own chats, boards and trackers under what needs them,
newest first, with work not saved yet leading. It replaces the folded list of the same name, which
held only what was open in that tab.

`v2/canvas-pickup.js` reads the person's own rows only; no table, policy or function changed. SILO
does not record what someone last opened, so the date is when they last worked on it. For a build
that is the last version they made themselves: `silo_builds.updated_at` also moves on every scheduled
run, and a run is not the person's work.

The signed-in look (`scripts/beacon-bank/look.mjs`) now waits for a tracker to finish drawing before it
opens a row, so both visits press the same link.
