## Removing a Shopify store keeps what it imported

`shopify_orders`, `shopify_order_lines`, `shopify_draft_orders` and
`shopify_payouts` carried a `connection_id` foreign key with **no delete
rule**, so deleting a `shopify_connections` row — which is all the Remove
button on `v2/integrations.html` does — was refused the moment the store had
imported anything. There was no other way to remove a store.

Underneath that was the fault a merchant actually hit first: **none of the
four is indexed on `connection_id`**, and on production `shopify_order_lines`
is 3.09M rows / 2.7 GB and `shopify_orders` 1.07M / 900 MB. Postgres has to
find the referencing rows whatever the delete rule says, so the press died on
`canceling statement due to statement timeout` even for a review store that
had imported nothing. `SET NULL` on its own would have changed nothing.

### The manual step, BEFORE the migration is applied

`CREATE INDEX CONCURRENTLY` cannot run inside a transaction, which
`scripts/lib/apply-migrations-core.mjs` refuses by design, and a plain
`CREATE INDEX` would hold `SHARE` on 2.7 GB for the whole build and block the
nightly sync's writes. So these are run by hand, one at a time, outside any
transaction:

```sql
create index concurrently if not exists shopify_orders_connection_idx
  on public.shopify_orders (connection_id);
create index concurrently if not exists shopify_order_lines_connection_idx
  on public.shopify_order_lines (connection_id);
create index concurrently if not exists shopify_draft_orders_connection_idx
  on public.shopify_draft_orders (connection_id);
create index concurrently if not exists shopify_payouts_connection_idx
  on public.shopify_payouts (connection_id);
```

`20261215020000` **refuses to apply** until all four exist, rather than leave
a Remove that still times out, and its error names the statements.

### What the migration then does

Gives all four `on delete set null`, which is what `shopify_customers` and
`sync_jobs` already had — and each of those was given an index on
`connection_id` at the same time, which is the pattern this finishes. The
constraint is added `NOT VALID` and validated separately, so the scan does not
hold `SHARE ROW EXCLUSIVE` on 2.7 GB inside the applier's single transaction.

The sales stay, and re-link by themselves if the store is connected again:
every one of these tables is unique on `(shop_domain, …, company_entity_id)`,
never on `connection_id`.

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
