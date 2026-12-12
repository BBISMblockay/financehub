## silo_board_blocks: the link kind and the circuit (20261212010000)

A `link` block is the set of hand-offs between the checks on a job. One row per
wire: `from_key` and `to_key` name two `evidence` blocks of the same job,
`state` is `flow`, `weak` or `break`, and `mark` is the short line drawn on the
wire (truncated at 60 characters by the page rather than allowed to run across
the ring).

`v2/today.html` draws the job's evidence blocks as nodes on a ring and the link
rows as the wires between them. Three properties are deliberate and worth
keeping:

- **A node's state is derived, never declared.** It is the worst state of the
  wires touching it, so the ring can never show a condition no query measured.
- **A wire naming a block that is not on the ring is dropped**, not drawn to an
  edge: `from_key` and `to_key` arrive from a table row.
- **The ring refuses to draw** with fewer than three nodes, with no link block,
  or when the link query failed — and the numbered evidence the page has always
  drawn is what appears instead. It is also what every screen under 861px draws.

A link block carries no `title` (the ring is the heading), so the title CHECK
exempts it alongside `quiet`, `decision` and `followup`.
