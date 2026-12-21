## 2026-12-21 — SILO's canvas reviews open with what fits

A review SILO picks on the canvas now opens even when part of what it filled in does not fit that action: the stray field or setting is left out for the person to fill, instead of the whole review being turned down (simulation run 5 after #1877: reviews such as moving a PO's arrival or a shipment's ETA stopped opening, and SILO said the card didn't open). Each review call is recorded in the request's diagnostics (`native_skill_calls`: skill, field names sent, what was left out, why one was turned down; never values).
