## Today: audiences, silo_board_areas and the coverage kind (20261212080000)

- **`silo_board_jobs.audience` / `audience_label`.** Which loop a job belongs
  to, for the page's switcher. A view, not a permission: nothing reads or
  filters by it in SQL, and every block runs as the reader.
- **`silo_board_areas`.** The areas coverage is reported over: `area_key`,
  `label`, `slot`, `open_href` (checked by a CHECK to be a `/v2/...html` path
  with no `..`) and `ask_pattern` (a POSIX pattern matched against questions
  asked in Ask SILO, capped at 160 characters). RLS on, read policy scoped to
  the active company or shipped rows, no write policy, no write grant. Written
  only by migration.
- **`silo_board_blocks.area_key`.** The area a check watches. Null is allowed
  and is reported in a row of its own rather than ignored.
- **Block kind `coverage`** — `area, checks, wired, asks, state` (`open_href`,
  `note` extra). Belongs to no job and no suite; `silo_board_blocks_belongs`
  carries that one exemption. A check counts as `wired` when a `link` block's
  query names its key as a quoted literal.
- The ask figure reads `silo_chat_audit_log` as the reader, so it is the
  demand the reader can see (their own questions, or everyone's for an exec or
  the owner), and the query also scopes itself to the company rather than
  leaning on that table's policy.
