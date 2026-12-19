## 2026-12-19 — Field saves carry their own receipt; SILO is the only name users see

- A Beacon field edit and its receipt are one database call; a receipt cannot be logged without the change
  (fixes a read-only member being able to record an edit they did not make).
- "Open the edit" with no value opens the review empty for the person to fill.
- Messages users see say SILO, never Beacon.
- "What SILO can do" is one line per area with counts; an area opens to what runs here, then each page once.
