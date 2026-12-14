## 2026-12-14 — Today: the business loop and activity banners

- `/v2/today.html` draws the business as loops within one loop (`v2/today-loop.js`): one area per
  `silo_board_areas` row a live story is filed under, sized by the square root of the dollars at
  stake, an area whose stories are all under $2,500 named in a quiet line instead of drawn, and a
  line between two areas only where two of their stories name the same record.
- Areas are persistent nodes placed by a CSS transform, so a change of ranking slides them to their
  new place. Tapping one zooms into its loop, lists its stories and opens its owning page; the
  stories below the lead filter to that area.
- Activity banners slide in when a re-read finds a story moved, new, or gone quiet. The first read
  compares with the last visit through a digest in localStorage, never the values. A check that
  failed is never announced as gone quiet.
- Static only; no migration.
