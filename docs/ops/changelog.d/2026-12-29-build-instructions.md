## 2026-12-29 — Canvas — A tracker or build can be changed from its own instructions

A build could only be changed by asking for each change. It now carries what it was told to do, a line for each thing: purpose, what it reads, shows, writes, its order and when it runs. They are closed behind **Instructions** and nothing is shown until that is pressed. The owner rewrites any line, previews what the whole build becomes (one SILO question), then saves or discards; somebody a build is shared with reads them.

- `spec.words` holds the lines, versioned with the build; no migration. Each line remembers the part of the design it was written for (`of`), so a part changed another way (a heading, the schedule, a talked change) reads as what it is now, and the words never say one thing while the build does another. A build with none says what it does from its design.
- What the person wrote is kept word for word. A line SILO could not do is named with the reason and not kept.
- The purpose goes with every fill, on the page and on the schedule (`silo-build-fill.mjs`).
- A list that adds rows keeps the ones a new read does not find, says how many and how many hold typing, and offers to take them out. Only a read whose answer was checked says so (`rows_read`): a wrong path or an unexpected answer keeps the rows and offers nothing.

Found by Blake on the live tracker the same night, fixed here:
- "Have SILO fill Action Item…" typed in the page's own line under an open tracker was sent as a new request and began a second tracker. It is now a change to the open one, and what is typed while a tracker is still opening waits for it, all of it as one change.
- A row SILO read with nothing in it to fill said "Filled on 0 of 1 row". It says "1 row read, nothing to fill in", apart from a row that could not be read.
- With a row open beside a wide table, long addresses ran over the next column. Columns keep their room and the table scrolls. The email's preview is not repeated over its full text.

Found by an independent review of 6003b75, fixed here:
- "Remove the N you have not typed in" judged typing when the change arrived, so a row typed in after that went with the rest. It is read at the press.
- "Write a status update…" with a tracker open was taken as a change to it. It asks which is meant.
- A change typed while one tracker was opening was lost if another was opened first. It goes back in the line.
- A line written for literal dates was dropped once those dates were made live, long lines were cut at 600 characters, and one page of a longer list could offer to remove rows on the next page.

Files: `v2/silo-builds.mjs`, `v2/silo-build-core.mjs` and its `_shared` copy, `v2/today-canvas.js`, `v2/today-canvas.css`, `silo-chat/build-lib.mjs`, `_shared/silo-build-fill.mjs`, `silo-build-run/handler.mjs`, `silo-action-run/handler.mjs`. Three functions deploy on merge.
