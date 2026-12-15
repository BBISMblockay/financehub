## 2026-12-15 — Payout blocks: a rule's state is a pill, its button says Turn on / Turn off

- Each rule row now shows an On/Off pill plus a **Turn on** / **Turn off** button, on both today's Studio and the testing page. Before, the button's own label was "Off", which read as a state rather than an action. On production all 37 rules were still off and no toggle request had ever been sent, while **Apply now** had been pressed twice.
- **Apply now** with every rule off now says "No rule is on…" and runs nothing, instead of reporting "Rules applied."
- Static only. Guards: `blockapplynone`, `blockbtnstate`.
