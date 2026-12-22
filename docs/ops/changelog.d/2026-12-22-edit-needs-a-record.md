## 2026-12-22 — SILO canvas: an edit with no record named does not open

A "create a task" ask still opened the task edit after #1914's guidance (Test Company, 01:46 UTC): the model sent new values with no record. Now a record edit or delete that carries values but names no record is turned back to the model, whose retry help says to name the record or use a create (or the card that creates it). An empty edit still opens for the person to fill.
