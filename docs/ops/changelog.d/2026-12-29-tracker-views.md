## 2026-12-29 — Canvas — A tracker can show figures, charts and cards made from its own rows

A tracker's rows could only be drawn one way: as a table. Rows read from a connected app (Gmail) could not feed a figure or a chart at all, because those accepted only a SILO statement.

- A kpi, bars, line or table block may hold a `view` in place of a `source`: a rule over the build's grid (count, sum or average; grouped by a column; open rows; conditions; `once`, the columns that make two rows the same thing said twice). A new `cards` block shows the rows a rule picks. Nothing is stored but the rule, so a figure is always the rows on screen: `_shared/silo-build-views.mjs`, with a verbatim copy in `v2/`.
- A total says how many rows gave it one and how many repeats it left out. Words are never added up: such a block is refused with the reason, and SILO is told to make a typed column first.
- Pressing a figure, a bar or a line narrows the cards and the table to the rows behind it. A card opens its row.
- Renaming a column keeps the blocks on it; removing one, or changing its type so they cannot stand, takes them out and says which.
- Every block has a lasting id (`b1`, `b2`), given on opening to builds from before. A block of a kind this page does not know is kept through a save instead of dropped.
- Off by default. SILO offers the new blocks where `entities.meta.tracker_views = 'on'`, or on a build that already has some. The page draws them wherever they are.

No migration. `silo-chat`, `silo-build-run` and `silo-action-run` deploy on merge (the shared core's list of block types changed; no behavior of the last two does).

Tests: `scripts/tests/silo-build-views.test.mjs`, `v2/tests/browser/silo-build-views.test.js` (both with mutations), and cases in the build-lib, handler, runner and ask-about suites.
