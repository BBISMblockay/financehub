## 2026-12-08 — The two MCP dialect columns are withheld on purpose, and the drift check now knows

`20261208090000` added `protocol_dialect` / `protocol_dialect_at` to `silo_mcp_connections`, a table
that grants SELECT column by column, and kept both for the service role. The drift check's
"every column is granted or deliberately withheld" list was not told, so it reported CRITICAL on main
from that merge on. Nothing was broken for a person (no page names either column, and the test that
ships with the migration fails if one is ever granted); the check was missing a decision.

- `supabase/verify_v2_schema.sql`: both columns added to the withheld list. A deliberate correction to
  a frozen base file, so the digest in `scripts/check-shared-fragments.mjs` is re-pinned with it.
- `scripts/tests/mcp-directory-database.test.mjs`: runs that same check against the test schema, so a
  column added to this table with no decision fails before the merge (mutation `dialectundecided`).

No migration, no deploy, no production change. Checked read-only on production: the corrected check
answers `ok`.
