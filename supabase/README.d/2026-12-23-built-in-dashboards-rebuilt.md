## Built-in dashboards rebuilt (`20261223090000`)

- Views, both `security_invoker`: `open_po_lines_v` (one row per line of an order whose status the company marks open, less
  units received) and `silo_report_options_v` (platform, factory and product type choices for dashboard pickers).
- Five system reports (`b0a4d000-…`) with eight tie-outs, and the tiles of all five system dashboards. The reports the old
  tiles read stay in the library.
- To change a system dashboard, write a migration that upserts its tiles; `built-in-dashboards-rebuilt-database.test.mjs`
  checks that every tile's columns exist and that no two tiles overlap.
