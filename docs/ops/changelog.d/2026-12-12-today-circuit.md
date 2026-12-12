## 2026-12-12 — Today draws the loop, not a list

Blake, three times over on 2026-12-11: "still too list", "its like a task list
versus filling the loop or closing a gap", "you still in list mode". The board's
numbered findings are now a ring: the same evidence blocks as nodes, and the
state of each hand-off drawn ON the wire between them.

- **New block kind `link`** (`from_key`, `to_key`, `state`, optional `mark`),
  migration `20261212020000`. One declared query measures the launch's four
  hand-offs on the reader's own rows — nothing linked to measure, launch
  products not matched to stock, a promo sharing one pool with something the
  launch sells, and cost set on only some of the launch's products. Each of the
  four is measured on THAT LAUNCH's own products: a promo or an unpriced
  product the launch does not name is not a fault on its ring. `state` is one of `flow`, `weak`, `break`;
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

**Recut the same day, after Blake saw it:** *"every node looks red and the
actual decision gets buried. It's still a list of checks, just arranged in a
circle."* So the main view is now **one decision, its why, and one next move**,
at every width, and the ring plus every check is folded behind a single control
labelled with how much is behind the decision. The ring also became
**launch-scoped**: a check no hand-off names is not a node, so workspace-wide
AP and cash stay on the page as evidence and out of the launch verdict. And the
stock hand-off now reports what it measured — "8 of 8 not matched to stock" —
rather than "cannot sell", which is a different claim.
