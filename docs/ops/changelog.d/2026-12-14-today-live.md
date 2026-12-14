## 2026-12-14 — Today, live

- New `silo_today_event_sources` / `silo_today_events` (20261214070000): statement triggers on ten
  watched tables write one content-free event per company per write, published to Realtime.
- `/v2/today.html` subscribes: each event slides in as a live banner naming the area and what
  changed ("Money owed · 3 payment requests updated", "Sales · a sync brought in 812 orders"), the
  area's node pulses, and only that area's checks re-run (debounced). The read clock says "Live"
  while the channel is up and falls back to the 5-minute re-look when it is not.
