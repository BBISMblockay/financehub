## Shopify customer deletion and reinstall (20261230220000)

Adds `shopify_connections.authorized_at` (when the store last granted access; a trigger sets it), an index on
`shopify_orders (shop_domain, customer_id)`, and service-role-only functions. Applying it erases nothing.

- `shopify_redact_customer` / `shopify_redact_shop_step`: one person, or one bounded batch of a store, from
  `shopify_orders`, `shopify_draft_orders`, `shopify_customers`, `company_customer_profiles`,
  `affiliate_customer_social` and customer-sourced `affiliate_prospects`. A person another store of the same
  company still holds keeps a record rebuilt from that store.
- `shopify_close_uninstalled` / `shopify_app_uninstalled`: close only connections granted before the uninstall.
- `shopify_redaction_fences` and the `shopify_redaction_guard` triggers on orders, draft orders and customers: a sync
  that fetched a person before the erasure cannot write them back. A fence holds a customer or order id, or a hash of
  the address, never the address. Email fences cover records made before the erasure, so a returning buyer is a new
  customer. A store's fence lifts for a company once it has a live connection to the store again.
- Earlier rows in `shopify_compliance_requests` about the person lose their details and keep that a request came.
- With a customer id, an address only matches records that name no other customer.
- One lock, `shopify_privacy_redaction`: writers of orders, draft orders, customers and the copies share it, taken
  before any row; an erasure takes it alone and gives up after two seconds, and Shopify sends the notice again.
- `refresh_company_customer_profiles` is 20261124001000 with that lock added. `shopify_redaction_copy_guard` refuses a
  new social match or customer prospect with no customer behind it, for two days after any erasure.
- An update that brings no details is never judged, so removing a store later keeps its order history.
- A repeated request reaches only what existed when Shopify first raised it.
- Returns imported from Redo are deleted whole, with their items: those of an erased order, and those carrying the
  erased address. `shopify_redaction_guard` on `redo_returns` refuses them if Redo sends them again. Once a store is
  erased and not reconnected, its company also takes no return it cannot tie to an order of a store it still has.
  Where that company still has another store, an older return whose order SILO never held stays.
- Kept: order, line, payout, product and sales figures; signed-up affiliates; the do-not-contact list.
- The index builds inside the migration and blocks writes to `shopify_orders` while it runs. Merge it away from
  the nightly sync.
- Verify: `supabase/verify_v2_schema.d/shopify_privacy_redaction.sql`. Tests:
  `scripts/tests/shopify-privacy-webhook.test.mjs`.
- Rollback: put the two functions' previous source and 20261124001000 back first, then drop the functions, triggers, fence table,
  column and index. Erased details cannot be restored except from a backup.
