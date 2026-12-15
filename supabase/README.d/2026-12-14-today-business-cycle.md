## Today: the business cycle (20261215020000)

`silo_area_handoffs` holds, per pair of neighbouring business areas, one declared SELECT that measures the
hand-off between them: one row of `state` (`flow` | `weak` | `break`), `label`, `headline`, `n`, `open_href`.
Same contract as `silo_today_checks`: run as the reader through `chat_run_readonly_query` with `{{company}}`
filled, written only by migration, a workspace row overrides the shipped (NULL company) one. The shipped
areas' `silo_board_areas.slot` now orders them as a cycle (launches → purchasing → stock → … → close), and
Today draws neighbours as hand-offs. A pair with no declared query is a plain line, never "flowing".
Take every day/company bound from a scalar subquery in WHERE, not a CTE joined into the scan.
