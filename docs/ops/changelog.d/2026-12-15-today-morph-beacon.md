## Today — Beacon morph station + work pane

- Restructured the Today canvas into a morphing Beacon card (KPI band, filter bar, loop locator foot, In motion column, sticky Ask bar).
- `open_href` from checks and areas docks same-origin v2 pages in an embedded work pane (`?embed=1`) instead of navigating away from Today.
- Added `pages/embed.js` to common `open_href` targets (PO report, launch calendar, inventory, request manager).