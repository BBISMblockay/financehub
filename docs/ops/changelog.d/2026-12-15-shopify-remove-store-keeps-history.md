## Removing a Shopify store no longer fails on its own data

Pressing **Remove** on a Shopify store in Workspace Settings → Integrations
failed as soon as the store had imported anything, and nothing else on the
page removes a store.

Two faults, one on top of the other. The visible one was
`violates foreign key constraint "shopify_orders_connection_id_fkey"`. The one
underneath, and the one a merchant hits first, was
`canceling statement due to statement timeout`: none of the four import tables
is indexed on `connection_id`, and on production `shopify_order_lines` is
3.09M rows / 2.7 GB, so the delete scanned it end to end — even for a review
store with no orders at all.

Migration `20261215020000` builds the four indexes itself and refuses to
finish unless all four came out valid, rather than leave a Remove that still
times out. A plain `CREATE INDEX` queues writes to those tables for the length
of the build, which only SILO's own sync does; `CONCURRENTLY` would avoid that
but cannot run inside a transaction, in the applier or in the Supabase SQL
editor. It then gives the four tables `on delete set null`, matching `shopify_customers` and `sync_jobs`, adding each constraint
`NOT VALID` and validating it separately so the scan does not hold a heavy
lock. The imported sales stay and re-link if the store is connected again.

The store's attribution snapshots are not kept: those four tables are
primary-keyed on the connection and have no store identity of their own. The
confirm now counts them and says how many days go, so the press takes nothing
silently; `docs/ops/bugs.md` records what keeping them would take.
