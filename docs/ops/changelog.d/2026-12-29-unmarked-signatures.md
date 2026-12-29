## 2026-12-29: Signatures with nothing marking them

A signature with no "--" or "Thanks" above it is now folded in a tracker's row and left out of what SILO reads to fill a column. It has to be the message's last lines, only contact details, holding the address of the row's sender. The sender is a source column whose own path says so (`from`, `sender`, `author`), whatever the column is called.

- Under the sender's whole name (the one the source gives; without one, the one the address spells) all of the lines fold. With no such name only an address that ends the message does.
- Someone else's address among the lines, or a line above ending in ":", leaves the message whole. A link or a number a request points at stays.
- A row whose source names no sender folds as before.

`rowSender` and `splitMessage` in `silo-build-core.mjs`.
