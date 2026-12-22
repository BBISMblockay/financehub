## 2026-12-22 — Ask SILO can see which data sources are connected

New `data_connections_v` (20261222190000): one status row per connected store, ad account, accounting file, bank, returns app and Windsor account, with no tokens or secrets. Every connection table was missing from the query tool's allowlist, so a disconnected bank or a paused store sync read as an empty business. The catalog row tells SILO to name the broken source instead of reporting zero.
