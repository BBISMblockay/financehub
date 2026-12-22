## 2026-12-22 — Dashboards: more visuals, real layouts

- Three new visuals: **Bubble** (two measures as position, a third as size, with an optional shaded area), **Treemap** (boxes, optionally grouped by any other dimension the report returns, such as product type) and **Range** (low/typical/high, two values and the gap, or before and after). `20261222193500` widens the `visual_type` CHECK.
- **Calculated measures**: a formula written once and saved on the report, then a column in every tile that uses it. It extends the calculations reports already had (`columns_metadata`, `SiloMetrics`, the `{{input}}` controls); there is no second engine. A measure can filter (`sum(net_sales, channel = "Online")`), take a share (`net_sales / total(net_sales)`), use other measures and read a typed input (`typical_units * {{weeks}} / {{sell_through}}%`). Every group and total works the formula out again, so margin % is never summed or averaged.
- A ratio built in the report builder now carries its formula too, so its totals pool instead of adding up. It applies the next time the report is saved.
- Correcting a column's type no longer reports success when the report is not yours to edit, and keeps the column's label.
- Three options with no database change: a **target** column on Bar, **bars in cells** on Table, and **small charts** on Line and Bar. Table rules can also compare a column with another column of the same row.
- The visual picker shows a picture of each visual.
- **Lead, Grid and Story** arrange a board in one press, with Undo until it is saved or a tile is moved by hand.
- A board somebody has arranged (by a layout or by dragging a tile) now reads at the sizes it was given. Before this, the reading view re-flowed every board to halves and full rows, so an 8 + 4 row was only ever visible while editing. Boards nobody re-arranges look exactly as they did.
