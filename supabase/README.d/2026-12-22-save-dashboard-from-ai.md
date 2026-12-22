## Saving a dashboard from a person's own AI (`20261222210000`, `20261222210100`)

- `silo_api_query` takes filters (`p_parameters`, `p_params`) and, for a connection holding `reports:write`,
  keeps what it ran in `silo_api_kept_queries` for 7 days and returns a `query_id`. The table has RLS on, no
  policy and no grants: only the definer functions read it, and only for the person and company that ran it.
- `silo_api_save_dashboard(dashboard, idempotency_key, dashboard_id)` writes a private dashboard with its
  saved reports, all or nothing, naming queries by id. It replaces its own dashboard only while that is
  private and untouched in SILO, and saves beside it otherwise.
- `dashboards.made_in` holds the app, the time and the reports it made. `dashboards_v` carries it.
- `columns_metadata[col].record` names the `silo_record_types` kind a column holds, checked against the
  company's real records. Anything that rewrites `columns_metadata` must keep it.
