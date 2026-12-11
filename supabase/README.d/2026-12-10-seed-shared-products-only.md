## `migrations/20261210220000_affiliate_seed_shared_products_only.sql` — seeding comes from the shared side of products only

Corrects what `migrations/20261113093000_affiliate_product_seeding.sql` says above: "a rep asks from
the portal for a shared product (or a launch's product, or another one by name)". A launch's product
is no longer one of them.

`affiliate_portal_seed_request` now offers the seeding price only on a standalone
`affiliate_feed_items` product row — `parent_source_id is null` — that carries a store path, and
answers `that product is not offered at the seeding price` otherwise. A product inside a launch card
is written by `affiliate_autoshare_launch_products` from `launch_product_readiness`, a PLAN: it has a
title and no `/products/<handle>`, because a product being prepared for a launch need not exist in
the store yet. A seed code is a discount restricted to ONE product, so there is nothing to restrict
it to: `createSeedCodes` answers `no_product` and the claim sits at `approved` showing the rep "Code
on its way" for ever. Both halves of the gate are written, and `verify_v2_schema` reports CRITICAL if
either is lost.

Patched in place over `20261120030000`, which carries the function's live body; the patch raises
rather than guessing if that body has moved. `affiliate_portal_feed`'s edge reader says `seedable` per
row so the portal draws no offer the database would refuse, and a launch's push items carry
`seedable: false` outright. Claims already made are untouched.
