## 2026-12-08 — A sending tool whose attachment shape is named by reference is usable

- Asked to draft a PO email, Ask SILO answered that the connected mailbox had no sending tool
  switched on. It did. The mailbox server publishes its attachment as `items: {"$ref":
  "#/$defs/Attachment"}`, SILO read that as shapeless and rejected the tool. `action-registry.mjs`
  now follows a reference into the same schema (`$defs` or `definitions`, a few hops, never a URL)
  and, where the shape has a free file-type field, says the file is a PDF. Runner only; no
  migration.
