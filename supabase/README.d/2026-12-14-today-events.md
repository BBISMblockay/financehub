## Today, live (20261214070000)

- `silo_today_event_sources` — which tables Today shows live, as data: table, business area
  (`silo_board_areas.area_key`), and what to call one row and many. Ten ship. Adding one is a
  row in a migration plus `select public.silo_today_attach_event_triggers();` (not callable from a
  browser). A source whose table is missing or has no `company_entity_id` is skipped.
- `silo_today_events` — one row per company per write STATEMENT on a watched table: table,
  `insert|update`, `row_count`, `by_person` (a signed-in user vs a sync). **No record content** —
  no key, name, amount or person — because RLS separates companies, not departments, and every
  member reads every event. Read scoped to `active_company_id()`, written only by the trigger,
  published to `supabase_realtime`, kept 3 days (the trigger prunes now and then).
- `silo_today_record_event()` — the statement trigger (transition tables `silo_today_new` /
  `silo_today_old`). An update counts only rows whose content changed, ignoring `updated_at`,
  `synced_at`, `last_synced_at`, `last_seen_at`, so a sync's no-op upsert is no event. **It never
  raises**: it sits on sync tables (orders, stock) and must not fail the write that caused it.
