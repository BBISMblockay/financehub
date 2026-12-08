## 2026-12-08 — Attribution Overview: "What to check next"

A small deterministic card at the top of the Overview tab, above the pictures that support it.
No new query, no model call, and no company or channel name in the code: every suggestion is
arithmetic on this report's own starts, closes and handoffs, so a workspace with a different
channel mix gets different suggestions from the same rules.

Three rules, in `v2/silo-attribution-next-checks.js`:
- A channel that **starts** meaningfully more orders than it closes is shown with its biggest
  handoff, and the step is to follow that path before cutting it on last click.
- A channel that **closes** meaningfully more than it starts is shown with where those orders
  began, plus a **referring-domain breakdown where the journeys carry one** — one entry per order
  per host, so a real partner can be told from a self-referral. Generalised from Blake's "for
  Referral": the breakdown is offered for any channel whose visits have referring hosts.
- If visit-history coverage or order count is too low, **no budget recommendation is made at all**:
  the card shows the gap, the biggest exclusion reason by name, and one step.

Minimums, all explicit and all shares or counts of the report's own data: 100 eligible journeys,
70% coverage, 30 orders on the bigger side of an imbalance, a gap of 20 orders AND 25% of that
side, and 10 orders behind a named handoff. At most two suggestions, biggest imbalance first.

Each suggestion carries the counts, the period, one step and a drill-down to exactly the orders
its counts came from. The Shopify tie-out, visit-history coverage and sales ÷ spend stay apart;
the card says in one line that an observed handoff is not proof a channel caused the sale, and
nothing changes spend.

`observedJourney()` now carries the referring host on each touch. It is already one of the five
fields the journey read sends (classify reads it), it is never used to classify, and it is the
only thing that can separate a partner from a checkout or self-referral.

A period whose journeys are ALL pending or missing shows that same gap card rather than the old
single generic line: the Overview has nothing to draw, which is exactly when the count, the reason
by name and one step are worth stating (review cycle 1).

17 unit tests over two stores with different channel mixes and two thin ones, plus the card's own
markup; seven mutations (nocoverageblock, nominimums, tinyhandoff, domainpervisit, morethantwo,
nohost, checkslast, zeroeligible).
