## 2026-12-31 — CI — Affiliate Studio guards begin where they are caught

Each of the 289 guards replayed the whole Affiliate Studio suite from the top, up to two and a half
minutes to reach the one assertion that catches it: about half of all page-check time. The suite is
eleven parts now, and `affiliate-studio.starts.json` names the part that catches each guard. A guard
begins there and still goes through every other part if that one passes, so a wrong or missing entry
only costs time. `each-guard.sh` runs an unmutated control for every start it uses, at the sweep's own
load, and refuses a guard whose start has no passing control. Four shards replace eight.

Undo: revert the commit. Nothing else reads the file, and other sweeps run as before.
