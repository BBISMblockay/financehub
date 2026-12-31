## 2026-12-31: a late Shopify deletion or uninstall notice no longer hits a reinstalled store

- `shop/redact` and `app/uninstalled` name a store, not an installation. One that arrived after a reinstall
  closed the new connection, and `shop/redact` also blanked its customers. Both now close only what was
  connected before the uninstall (`20261230220000`).
- Deletion requests erase every copy of the person (customer record, profile, social match, prospect), not
  three fields on two tables, and an email-only request is matched.
- Returns imported from Redo are deleted with the person or the store, and cannot be imported again.
- An uninstall of another app no longer cancels the App Store plan.
- Not decided here: how long order, payout and product records are kept after a store leaves.
