## 2026-12-28 — SILO canvas — Pictures drawn from the thing itself, on home, answers, boards and bills

Built to Blake's signed-off mockup ("A, more creative"), desktop, phone and dark. No migration, no edge function; every
query, action, permission and saved layout is as it was.

- Home: the product's own photo leads, a square for each day of stock left, calendar leaves for bills, coins for what an ad
  dollar brings back, a box for each order past its date (`v2/canvas-pictures.js`).
- Answers and boards: last year pale with what was added on top of it solid, each week's best day named, products standing on
  their own stock, one number on brand blue, each table line's share of the total (`v2/canvas-look.js`). The look is an option
  the canvas passes to the shared dashboard renderer; `/v3/dashboard.html` does not, and is unchanged.
- A bill opened in its row: the invoice file, what it is for and whether that has arrived, and one blue panel to approve it
  (`v2/bill-paper.mjs`). The file is read as the person, typed by its bytes, and never leaves the browser. What Approve sends
  and checks is unchanged.
- A number is set on a chart, or a count on a list, only where both statements read the same records and work the figure out the
  same way (read from their SQL); equal values alone never join them. That number stays its own query, read and
  refreshed with the tile (`over` in `v3/js/dashboard-renderer.js`), and stands when the chart is cut short or fails. The invoice is read again every time its bill is.
