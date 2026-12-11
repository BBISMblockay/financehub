## 2026-12-11 — the unreadable-plan warning names the answer actually in force

`ensureShopPlan()` warns when Shopify will not say whether a store is a development
store. When a stored answer existed it kept that answer but the warning still read
"this store is treated as a real one" — false whenever the stored flag was
`partner_development: true`, which is exactly when test orders WERE being imported.
The whole 2.1.4 review failure was a log that did not say what happened, so the
message now names what is in force (development store / real store / nothing stored)
and says the reading is out of date. Behaviour is unchanged; all three copies of the
sync core carry it, and `scripts/tests/shopify-dev-store-orders.test.mjs` pins both
the node and the edge wording against the outcome.
