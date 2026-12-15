## Removing a Shopify store no longer fails on its own data

Pressing **Remove** on a Shopify store in Workspace Settings → Integrations
failed with `violates foreign key constraint
"shopify_orders_connection_id_fkey"` as soon as the store had imported
anything, and nothing else on the page removes a store. Measured on
production 2026-12-14 against a store with three orders.

Migration `20261215020000` gives the four import tables that pointed at the
connection — orders, order lines, draft orders and payouts — `on delete set
null`, matching `shopify_customers` and `sync_jobs`. The imported sales stay
and re-link if the store is connected again.

The confirm now says what happens to the data instead of only "cannot be
undone", and a refusal that names a database constraint is reported in words
a merchant can act on.

The store's attribution snapshots are not kept: those four tables are
primary-keyed on the connection and have no store identity of their own. The
confirm now counts them and says how many days go, so the press takes nothing
silently; `docs/ops/bugs.md` records what keeping them would take.
