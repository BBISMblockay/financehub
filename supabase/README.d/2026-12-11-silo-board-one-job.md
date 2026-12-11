## silo_board_jobs, silo_next_launch_v (20261211200000)

`silo_board_jobs` is the question `/v2/today.html` answers; `silo_board_blocks.job_key` ties a
block to it. A job and a block are both DATA written only by a migration: no write policy, no write
grant to `authenticated`, no read grant to `anon`, RLS scoped to `active_company_id()`, and a block
is one self-scoping SELECT carrying `{{company}}`. A workspace's own job or block is a ROW with a
`company_entity_id`; nothing about a company belongs in code.

Kinds and their columns, which `v2/today-board.js` enforces row by row:

| kind | columns | extra |
|---|---|---|
| `decision` | `headline`, `tradeoff` | `open_label`, `open_href` |
| `evidence` | `claim` | `detail`, `open_label`, `open_href` |
| `moved` | `label`, `value` | `note` |
| `quiet` | `label` | — |

`silo_next_launch_v` picks one launch per workspace — one that cannot sell what it names first,
then one with nothing linked, then whichever is nearest, over `silo_business_today() - 7 .. + 21`.
It is `security_invoker = true` and reads stock through `inventory_on_hand_current_v`, the definer
wrapper, never the matview (`authenticated` has no grant on the matview, so reading it makes stock
read zero for every signed-in person).

Two rules worth not re-learning. A block must answer with at least one row from a one-row source,
because a block that returns nothing is skipped and a page with nothing on it reads as an
all-clear. And `20261211090000` / `20261211120000` drop `launch_stock_readiness_v` **with
cascade**, because this view depends on it and `apply_all_post_merge.sql` replays every file in
version order in one transaction.
