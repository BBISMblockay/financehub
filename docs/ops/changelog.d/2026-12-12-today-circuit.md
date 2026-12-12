## 2026-12-12 — Today draws the loop, not a list

Blake, three times over on 2026-12-11: "still too list", "its like a task list
versus filling the loop or closing a gap", "you still in list mode". The board's
numbered findings are now a ring: the same evidence blocks as nodes, and the
state of each hand-off drawn ON the wire between them.

- **New block kind `link`** (`from_key`, `to_key`, `state`, optional `mark`),
  migration `20261212020000`. One declared query measures all six hand-offs on
  the reader's own rows — nothing linked to measure, products that cannot sell,
  a promo sharing a pool, requests past their due date, cash that cannot be
  stated, a catalogue with no cost. `state` is one of `flow`, `weak`, `break`;
  anything else is drawn as an ordinary hand-off rather than invented into a
  fault.
- **`v2/today-circuit.js` + `today-circuit.css`** draw the ring on Beacon tokens
  only. A node is as bad as the worst wire touching it and never worse, so the
  ring cannot claim a condition no query measured. It refuses to draw at all
  with fewer than three nodes or no measured hand-off.
- **Nothing is removed.** The numbered evidence is still in the DOM: it is what
  a screen under 861px draws, and what every screen draws when no link block
  ships or the link query fails.
- Still $0 of model, still read-only, still run as the reader through
  `chat_run_readonly_query`.
