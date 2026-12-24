## 2026-12-23 — SILO canvas — "Put it back" and "take that off" open filled in

- An edit review with no change in it goes back to the model once, so "put the
  first title back" carries the title. The same call again, or a plain "open the
  edit", still opens it empty (`beaconSkillUnfilled`).
- Emptying a field is a named request (`clear`), so "take that note off" opens
  with the clear proposed. A blank value is still not a clear, and nothing is
  saved before the press.
- Planning Scenarios no longer sticks on "Loading…" when the session is read
  before its calculator script has parsed.
- Follow-up: only `clear: ["value"]` empties a single-value review, and a named
  clear of shipping terms or an arrival date opens instead of asking for a value.
  A clear sent under the wrong name goes back to the model once first.
