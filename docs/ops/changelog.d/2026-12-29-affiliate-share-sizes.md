## 2026-12-29 — Affiliate Studio — Post tiles, program names and tab rows at the right size

Blake on the live page after #1981: "new display is bad sizings". Found by drawing the page with real
scrollbars, which a headless browser hides (`startSuite({ scrollbars: true })` now asks for them).

- A program's tag took the page's font size instead of a label's, so a long name ran over the next
  tile. It is label-sized and cut at the edge of its place, everywhere it is drawn.
- `.bcn-tabs` (`v2/beacon.css`) scrolled 1px vertically and Windows drew a scrollbar beside it, on
  every page with tabs.
- An Instagram post taller than its frame drew its own scrollbar, which narrowed the picture and let
  Instagram's link line show. The tile's frame no longer scrolls and is slightly larger than the tile.
- The line and columns for views and engagement are drawn only when a post on screen has some.
- Shared: the program chips wrap in their own space with "Who sees it" beside them. Phones always
  show two posts to a row.

Static only. Six mutations added to `affiliate-all-programs.test.js`.
