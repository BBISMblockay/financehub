## 2026-12-29 — A store reconnected during a long sync keeps syncing

The hourly sync lists every store when it starts and can reach the last one an hour later. A store removed and
reinstalled in between was tried with its retired token and reported "This request requires an active
refresh_token". Each store is now read again at its turn: one removed or paused since is passed over, one reconnected is synced
as it is now, one that cannot be read is not synced and fails the run. A refused renewal anywhere else starts over
once from the stored row, whichever app the store came back through.
