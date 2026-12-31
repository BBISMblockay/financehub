## Shopify customer deletion and reinstall (20261230220000)

Adds `shopify_connections.authorized_at` (when the store last granted access; a trigger sets it), an index on
`shopify_orders (shop_domain, customer_id)`, and service-role-only functions. Applying it erases nothing.

- `shopify_redact_customer` / `shopify_redact_shop_step`: one person, or one bounded batch of a store, from
  `shopify_orders`, `shopify_draft_orders`, `shopify_customers`, `company_customer_profiles`,
  `affiliate_customer_social` and customer-sourced `affiliate_prospects`. A person another store of the same
  company still holds keeps a record rebuilt from that store.
- `shopify_close_uninstalled` / `shopify_app_uninstalled`: close only connections granted before the uninstall.
- Kept: order, line, payout, product and sales figures; signed-up affiliates; the do-not-contact list.
- The index builds inside the migration and blocks writes to `shopify_orders` while it runs. Merge it away from
  the nightly sync.
- Verify: `supabase/verify_v2_schema.d/shopify_privacy_redaction.sql`. Tests:
  `scripts/tests/shopify-privacy-webhook.test.mjs`.
- Rollback: put the two functions' previous source back first, then drop the functions, trigger, column and
  index. Erased details cannot be restored except from a backup.
