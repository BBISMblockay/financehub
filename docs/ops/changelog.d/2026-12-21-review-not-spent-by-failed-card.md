## 2026-12-21 — A record card that was never made no longer blocks the review

`silo-chat`: when the model tried a record card first and the card could not be made (nothing written),
the canvas review was still counted as spent, so "move the shipment ETA" ended with "the review did not
open". Only a card that was actually made, an outside read or another write now spends it, the failed
card's reply points at the review, and `diagnostics.context.native_skill_calls` names whatever spent it
(`spent_by`, tool names only).
