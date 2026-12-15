## A Shopify refusal no longer blames the merchant for the app's own approval

A newly connected Shopify store's first import never reported done. Its
storefront stage exited 1 and the bootstrap job retried it five times and was
then left `pending` for ever — so the Integrations page showed an import that
simply never finished.

The cause was one sentence from Shopify, answering three ShopifyQL reads
(sessions, landing pages, discount codes):

> Access denied for shopifyqlQuery field. Required access: `read_reports`
> access scope. Also: Level 2 access to Customer data including name,
> address, phone, and email fields.

It leads with a scope, and the store had **granted** that scope —
`scopes_granted` listed `read_reports` and `scopes_missing` was empty. What was
actually absent was the app's own Protected Customer Data Level 2 approval,
which Shopify grants per app, not per store. Nothing the merchant did, and no
retry, could resolve it.

The sync now tells the two apart. A scope genuinely absent from the
connection's `scopes_granted` is still recorded as `scope_skipped` and still
fails a manual run, because reconnecting the store fixes it and someone should
see that. A scope the store has granted, refused anyway, is recorded as the
new `app_not_approved` — non-fatal, carrying Shopify's own words — because the
fix belongs to the app and the platform. A denial that names no access scope
at all is deliberately left as a failure: an unexplained refusal is not
something to skip quietly.

The same rule #1653 applied to payouts, where a 402/403 became a skip rather
than a raise. The lesson is the one from that pause too: a log that names the
wrong cause is as bad as no log. Recording this as a missing scope would have
sent whoever read it to re-grant a scope the store already had.
