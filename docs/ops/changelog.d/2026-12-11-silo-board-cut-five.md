## 2026-12-11 — Today looks like the mockup, and says what moved since you last looked

Blake, on the board that shipped the same morning: "mock up from artifact looks
more sound than our current today page. we need it to look more aligned to
artifact and have the agentic-ness."

`/v2/today.html` now carries the signed-off layout (cut 5) on Beacon tokens: an
editorial decision line with its trade-off on a warn rule, evidence numbered in
the margin on hairlines, a connected trace strip whose dots carry state, a
bordered band for what moved, and a strip of follow-ups. The page had no
horizontal padding of its own, so its headline sat flush against the sidebar
while the page title was indented — that is fixed, and a browser test now
asserts the indent.

Four things make it move, and each is honest about what it knows:

- every check draws the moment it answers, so the strip fills in front of you
- the read clock is live and keeps counting
- **what moved since you last looked is real**: the browser remembers the answer
  each check gave, per workspace, and a check whose answer is no longer the same
  is lit amber with a `moved` tag. A first read lights nothing
- it looks again by itself every five minutes, and never while the tab is hidden

New in the data (`20261211230000`): a `followup` block kind — one row per chip,
a count this workspace can read now plus the page that owns the work — and a
provenance line in `subtitle`, drawn under an opened query, saying what those
rows are not. Still no composer and no person switcher: there is no model on
this page, and it is already composed under the reader's own permissions.

Tests: `scripts/tests/silo-board-database.test.mjs` 23 checks / 39 mutations,
`v2/tests/browser/today-board.test.js` 71 assertions / 16 mutations,
`v2/tests/unit/today-board.test.js`.
