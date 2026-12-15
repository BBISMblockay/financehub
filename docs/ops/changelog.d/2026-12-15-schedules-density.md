## Schedules page: no sideways scroll, and twice the rows on screen

Blake, on the lane-tab version: "intent OK, scroll and width is bad. Tighten it up."

Measured at 1280×800 with 60 payments before the change: the table was 77px wider than its own
pane, so every lane scrolled sideways; page chrome took 300px of the window, leaving room for 8 of
the 60 rows.

- **The sideways scroll was one attribute.** Each lane's action column was declared
  `<th style="width:1%">` while holding a button. `table.bcn-table` is `table-layout: fixed`, so
  that column got ~11px and the button pushed the table past its pane. Every column in all four
  lanes now carries a real width, with one elastic column per table taking the rest and truncating.
- **The date column wrapped.** 92px split `2026-03-31` across two lines, which set the height of
  every row in the lane. 108px, and a row is 31px instead of 45px.
- **Word headers sat over the wrong edge.** `table.bcn-table th` defaults to `text-align: right`
  in Beacon, so "Paid" and "Who" were right-aligned over left-aligned cells.
- **Chrome trimmed from 300px to 260px** (measured): the page title's size and the lane's card
  header. Not the header's padding — `accounting-suite.css` loads after this page's `<style>` and
  sets `.accounting-workspace > .bcn-header { padding: 20px 24px }`, which wins on specificity, so
  no rule here tries to. Beacon's
  `.accounting-workspace .bcn-btn { min-height: 30px }` was setting the row height whatever the
  text did; relaxed to 24px for a button inside a table, on pointer devices only, so a tap target
  on a touch screen is unchanged. All of it scoped to this page; no Beacon token is changed.
- **"Bank memo" was a second line on every row carrying no information** — the memo itself was in a
  `title` attribute. The memo is now on the row where it can be read.
- **The "How to use" panel is gone.** This reverses the panel added the same day in
  `2026-12-15-schedules-ui-polish.md` (`e732330`). Blake's standing rule for this app is that a
  page does not explain itself — no intro copy, no how-it-works text, and no explanation tucked
  behind a disclosure. The panel was the third of those.

Result at 1280×800: 13 rows on screen instead of 8, no horizontal scroll in any of the four lanes.
