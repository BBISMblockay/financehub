## 2026-12-29: Signatures with nothing marking them

A signature with no "--" or "Thanks" above it is now folded in a tracker's row and left out of what SILO reads to fill a column. It has to be the last lines of the message, only contact details, and hold an address the row's own source gives as a value (its From column). The name above goes with it when the address carries that name.

Someone else's contact details, details after a line ending in ":" and an address inside a sentence stay in the message. A message whose row has no address column folds as before. `splitMessage` and `rowAddresses` in `silo-build-core.mjs`.
