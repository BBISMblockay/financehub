## Today: every area watchable (20261216090000)

- `silo_today_watch_offers` gains `ready_query` (optional SELECT with `{{company}}`; no row = the
  workspace, or this reader under RLS, lacks the data, and the canvas shows `connect_label` with a
  link to `connect_href` instead of the offer), `connect_label` and `connect_href` (`/v2/....html`).
- Eight shipped offers: `purchasing.late_share`, `seo.clicks_drop`, `affiliates.orders_vs_avg`,
  `customers.new_vs_ly`, `cash.below_bills`, `cost.costed_share`, `close.month_unlocked`,
  `team.tasks_overdue`. Backtest rows may carry `base_label` (what the comparison line is) and
  `note`; a single row is a reading of current state, not history.
- Index `shopify_customers_co_created_idx (company_entity_id, shopify_created_at)` for the customers
  offer's backtest.
