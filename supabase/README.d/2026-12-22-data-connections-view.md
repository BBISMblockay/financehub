## `data_connections_v` — connected data sources for Ask SILO (20261222190000)

One row per connected account across Shopify, ad platforms, QuickBooks, banks (Plaid), Redo and Windsor: `source`, `area`, `account_name`, `status` (connected / needs attention / disconnected / off / not checked yet), `detail`, `last_checked_at`. No token, secret or credential column. `security_invoker`, so each source table's own policy decides who sees its rows. Unhidden in `silo_chat_schema_catalog` so Ask SILO can explain a missing or stale figure instead of reporting zero.
