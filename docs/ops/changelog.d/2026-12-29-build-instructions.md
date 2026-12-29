## 2026-12-29 — Canvas — A tracker or build can be changed from its own instructions

A build could only be changed by asking for each change. It now carries what it was told to do, a line for each thing: purpose, what it reads, shows, writes, its order and when it runs. They are closed behind **Instructions** and nothing is shown until that is pressed. The owner rewrites any line, previews what the whole build becomes (one SILO question), then saves or discards; somebody a build is shared with reads them.

- `spec.words` holds the lines, versioned with the build; no migration. Each line remembers the part of the design it was written for (`of`), so a part changed another way (a heading, the schedule, a talked change) reads as what it is now, and the words never say one thing while the build does another. A build with none says what it does from its design.
- What the person wrote is kept word for word. A line SILO could not do is named with the reason and not kept.
- The purpose goes with every fill, on the page and on the schedule (`silo-build-fill.mjs`).
- A list that adds rows keeps the ones a new read does not find, says how many and how many hold typing, and offers to take them out.

Files: `v2/silo-builds.mjs`, `v2/silo-build-core.mjs` and its `_shared` copy, `v2/today-canvas.js`, `v2/today-canvas.css`, `silo-chat/build-lib.mjs`, `_shared/silo-build-fill.mjs`, `silo-build-run/handler.mjs`, `silo-action-run/handler.mjs`. Three functions deploy on merge.
