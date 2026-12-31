## Deleting a store's data within 30 days (20261231220000)

`store_deletion_requests` holds one open request per company and store: when it was asked, when it is due
(30 days later), each decision, who approved, and the row counts before and after. Readable by platform admins only.

**Nothing is deleted on a schedule or by the migration.** A Shopify `shop/redact` opens a request, dated from the
uninstall. For an emailed request, a platform admin opens it. In order:

1. `store_deletion_preview(company, shop)`: rows per table. Changes nothing.
2. `store_deletion_open(company, shop, asked_at)`.
3. `store_deletion_approve(id)`: a signed-in platform admin, never a job. Everything goes. If a law requires keeping
   a `decide` table in `store_deletion_scope()`, pass it with the reason: `{"shopify_payouts": "<why>"}`.
4. `store_deletion_step(id)` until it answers `done`. It counts first, over several calls on a large store
   (`counting`). When nothing is left it answers `waiting_until`, 24 hours later: a sync that was already running can
   still write. Call it again then. If rows came back it deletes them and the day starts again. It refuses a store that
   is connected, or was connected again after it asked, and stores the count before and after.

- Customer details go through `shopify_redact_shop_step` (20261230220000). This migration refuses to apply before it.
- `shopify_store_installs` keeps which company had which store and when it was last authorized. It outlives the
  connection, so a removed store is still found and an approval from before a reinstall is still refused. Filled from
  the existing connections and tables on apply, then by a trigger on `shopify_connections`.
- Shopify does not always wait the 48 hours. `shopify_store_installs.uninstalled_at` records the real uninstall, and a
  notice that came sooner is dated from it (20261231230000). Only times Shopify gave count: when either webhook has no
  usable `X-Shopify-Triggered-At`, the request stays blocked and the next step applies.
- A Shopify request that a step refuses as connected again, open or approved: check when the store really left, then
  `store_deletion_open(company, shop, <that time>)`. The old one becomes `superseded` and the new one needs its own
  approval. To find them: `asked_at` earlier than the store's `last_granted_at` in `shopify_store_installs`.
- A store that asks again after coming back gets a new request. The old one becomes `superseded`, keeps its approver,
  decisions and counts, and cannot run.
- The step takes the lock that 20261230220000 uses, alone, so a sync waits for a batch and the two cannot deadlock.
- `silo_orders_day` and `affiliate_attributions` are rebuilt from the orders, so they cannot be deleted while the orders
  are kept. Rows that are kept lose their link to the connection, in batches.
- A product another store of the same company also sells moves to that store instead of being deleted.
- Shopify notices received before this was applied get a request when it is applied.
- An affiliate credit behind a recorded commission stays, because the commission ledger is append-only and says what an
  affiliate is owed. It holds an order number and amounts, no customer. The request records how many stayed.
- Not reached: accounting entries already made from payouts, product names inside purchase orders, SILO's own rollups
  with no store on them (`silo_sales_day`, `silo_product_day`; a day with no rows left waits for the weekly rebuild), sync logs of a
  store already removed, rows staged in `sales_by_day_rebuild`, backups, and what
  a provider keeps.
- On the largest company one empty pass reads its sales rows for several seconds while holding the lock.
- The verify fragment reads `INCOMPLETE` when a table holding store data is missing from the scope.
- Rollback: drop the trigger on `shopify_compliance_requests`, the one on `shopify_connections`, then the functions and both tables. Deleted rows return only
  from a backup.
