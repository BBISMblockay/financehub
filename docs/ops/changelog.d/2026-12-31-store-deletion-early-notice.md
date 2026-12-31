## 2026-12-31: a Shopify deletion notice that comes early can be carried out

- Shopify sent `shop/redact` ten minutes after an uninstall, not 48 hours, for a review store it had closed. The
  request it opened was dated before the store connected and could never run. SILO now records the real uninstall and
  dates such a notice from it. A request already stuck is replaced by hand (`20261231230000`).
