## 2026-12-12 — Today: one loop per audience, a money loop, and what nothing is watching

Blake, on the ring: "make morphing generative cool and legit and specific to
that person etc department and person", then "Should be owner executive cant
just be one person?", then "Def cool how to ensure all be captured".

- **An audience switcher.** `silo_board_jobs` gains `audience` and
  `audience_label`; the page draws one pill per audience from the data. The
  launch loop is the owner's. An audience is a VIEW and never a permission:
  every block still runs as whoever opened the page.
- **A second loop, "Is the money moving?", for the executive.** What is owed,
  what the bank states, the orders still to become bills, and what can be
  priced, with the four hand-offs between them measured on the workspace's own
  rows. A request with no amount breaks the loop rather than leaving the figure
  short in silence; a balance nobody reported breaks it rather than reading as
  zero.
- **Nodes travel.** An area that is on both loops (money owed, product cost)
  keeps its node, which moves to its new slot when the audience changes, and
  keeps moving through the redraws as each check answers.
- **What is watched.** A lens over fourteen areas of the business
  (`silo_board_areas`): how many checks watch each, how many a hand-off names,
  how often somebody asked about it, and the page that owns the work. An area
  with no check says "nothing is watching it"; a check filed under no area is
  counted in a row of its own. The ask figure counts the questions the READER
  can see.
- Links into a page one folder down (Affiliate Studio) are now followed; a
  dot-dot path is refused separately from the pattern.

Migration `20261212080000_silo_board_audiences.sql`. The three earlier board
migrations that re-add the kind CHECK now list `coverage` too, because the
rebuild replays them after this file's rows exist.
