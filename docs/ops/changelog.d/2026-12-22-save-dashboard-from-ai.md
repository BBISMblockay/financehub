## 2026-12-22: Save a dashboard you made in your own AI

- The SILO connector has a `save_dashboard` tool. Claude, ChatGPT or any connected app can save what it built
  as a live, private dashboard: up to 40 tiles, every visual, sections, filters, measures and joins.
- `query` takes `{{filters}}` and returns a `query_id`. The save names ids, so no SQL is retyped.
- Refused, tile by tile: columns that do not exist, rates added up, charts over 1,000 rows, dates typed into the
  SQL unless declared fixed, and queries that read nothing in SILO. Written text is a dated snapshot.
- New permission `reports:write`, off until ticked. Existing connections reconnect once to get it.
- Tiles say "Fixed: Nov 27–30", "Tags from Dec 22" or "Snapshot: Dec 22" where something does not move, and the
  page says which app made it.
- Report Builder no longer drops a column's label, format or record when a report is saved again.
