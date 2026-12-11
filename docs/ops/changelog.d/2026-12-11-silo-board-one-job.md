## 2026-12-11 — Today is one job, not four department lists (#PR, migration 20261211200000)

Blake, on the board that shipped that morning: *"This page looks like just suite department lists.
Not great. Or even close to our plan."* The four suite tabs were the failure, not their contents:
the premise of v4 is that nobody should have to decide whether *"can we still run the next
launch?"* is a Marketing, Buying or Finance question — it is all three — and a tab strip makes you
decide that before you read anything.

- **`silo_board_jobs`** — one row per job: a question in the words a person asks it, and a slot.
  Same safety shape as `silo_board_blocks`: written only by a migration, no write policy, no write
  grant, RLS scoped to the active company. One job ships, `job.launch`.
- **`silo_board_blocks` gains `job_key`** and three kinds — `decision` (headline + tradeoff),
  `evidence` (claim, with an optional detail and a way into the page that owns the record) and
  `moved` (label + value + note). `suite` is now nullable and a CHECK requires one or the other.
- **`silo_next_launch_v`** — one launch per workspace, picked the same way everywhere: one that
  cannot sell what it names first, then one with nothing linked at all, then whichever is nearest,
  over the company's own `today - 7 .. + 21`. The three launch blocks read it instead of carrying
  three copies of the picker.
- **Nine job blocks**: the decision, six pieces of evidence (the launch record, the stock on it, a
  giveaway listing sharing a SKU with a product the shop sells, the money waiting to be paid, what
  the bank feed says, and why margin is not quoted), what moved in 24 hours, and the quiet line.
  Each block answers from a one-row source, so a workspace with no launch still gets a sentence —
  a block that returns nothing is skipped by the page, and a blank page reads as an all-clear.
- **The thirteen department blocks are switched off, not deleted** (`active = false`).
- **An unknown number is never printed as zero.** A connected bank account that has reported no
  balance makes the board say cash cannot be stated, rather than quoting a total that silently
  leaves an unknown amount out of it; a payment request with no amount filled in is named beside
  the figure it is not in. Both are latent on Baseballism today, which is why they are tested.
- **`/v2/today.html`** draws decision → numbered evidence → what moved → quiet line, with a trace
  strip naming the checks that answered. Every claim opens **its own query and the rows it
  returned**, inline: a claim you cannot open is a claim you have to trust. Still no model call,
  still read-only, still every query run as the person reading it.
- Also: `20261211090000` and `20261211120000` now drop `launch_stock_readiness_v` with `cascade`.
  `silo_next_launch_v` is built on it, and `apply_all_post_merge.sql` replays every file in version
  order in one transaction, so without cascade a rebuild stops at the first drop.
