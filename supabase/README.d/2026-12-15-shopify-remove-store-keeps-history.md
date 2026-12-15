## Removing a Shopify store keeps what it imported

`shopify_orders`, `shopify_order_lines`, `shopify_draft_orders` and
`shopify_payouts` carried a `connection_id` foreign key with **no delete
rule**, so deleting a `shopify_connections` row — which is all the Remove
button on `v2/integrations.html` does — was refused the moment the store had
imported anything. There was no other way to remove a store.

Migration `20261215020000` gives all four `on delete set null`, which is what
`shopify_customers` and `sync_jobs` already had. The sales stay, the store
stops syncing, and the rows re-link by themselves if the store is connected
again: every one of these tables is unique on `(shop_domain, …,
company_entity_id)`, never on `connection_id`.

`CASCADE` was deliberately not chosen. A merchant removing a store they no
longer sell through would lose the sales history their reports are built on,
the confirm never offers that, and nothing undoes it.

The four **attribution** tables are the exception and stay `CASCADE`:
`shopify_attribution_days`, `_orders`, `_orders_staged` and `_coverage` are
primary-keyed on `connection_id` and carry no `shop_domain`, so there is no
store identity to keep them under, and the attribution report requires a
connection to run at all. The page counts those days and names the number in
the confirm instead, so the press takes nothing silently. `docs/ops/bugs.md`
carries what keeping them would take.
