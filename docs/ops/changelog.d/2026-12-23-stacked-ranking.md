## 2026-12-23: a stacked "top N" ranks by its total

A stacked bar chart ranked and cut its categories by the FIRST measure alone. A category whose length came from
another piece fell out of the chart, however long its bar: the largest one could be missing from "top 15". It now
ranks by the pieces added up, signs included (`stackedPieces` in `v3/js/chart-adapter.js`), and the tile's footer reads
"Top 15 of 651 by total". A piece far smaller than the first
stays in the stack instead of being drawn as a line on a second axis.

Long names on a stacked ranking sit beside the bars, as they already did for a plain ranking, and every bar is
named while its row is at least 9px tall. A chart's footer uses the column's label, not its key.

Nothing stored changes: boards pick this up when they are opened.
