## 2026-12-29: Trackers that fill themselves

SILO builds on the canvas (Test Company):

- **Columns that start with a value.** "Start new rows as New" sets it on every row that comes in from the schedule, a refresh or + Row. Rows already there are untouched unless asked.
- **The order is saved.** Asked for, or by pressing a heading. Finished rows go last.
- **SILO fills a column you describe** (an action, a date, a category) from each new row, only in blank cells, marked SILO until somebody edits it. At most 25 rows a run; the rest go next time. Metered as canvas usage in Billing (`silo_canvas`, source = the build). Shared code: `_shared/silo-build-fill.mjs`, used by `silo-build-run` (schedule) and `silo-action-run` mode `fill` (a press). Model: `BUILD_FILL_MODEL`, default `claude-haiku-5-5`.
- **The full message.** A grid from a connected app can name a second read (`detail`) that must have answered in the conversation first. The row opens beside the table with its text; signature and earlier replies are folded.
- **One line says what a change did**, read from the build before and after it, with Save and Discard. It replaces the headline.
- **A saved build saves what is typed in it.** Where a run or another tab saved meanwhile, what was typed is laid over that by row and column. A change SILO made still waits for Save.
- **Versions** (20261229020000): one sitting of typing is one version. A changed design, a row that goes and every run still keep the one before.
- Share, Versions, Copy and Delete are under More.
