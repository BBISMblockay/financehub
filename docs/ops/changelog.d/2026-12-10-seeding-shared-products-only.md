## 2026-12-10 — Seeding is offered on the shared side of products only

Blake, looking at a rep's portal after they claimed a launch: seeding "should only come from
the 'shared side' of products, not products in a launch container". Every product the Tech
Travel launch asked Jose Ramirez to push carried "Get it 65% off", he pressed one, and the
claim was approved on the spot with a code SILO could never make.

**Why it could never be made.** A launch's products come from `launch_product_readiness` — a
plan. `affiliate_autoshare_launch_products` writes them with a title and nothing else, because
a product being prepared for a launch need not exist in the store yet. A seed code is a
discount restricted to ONE product, so with no `/products/<handle>` there is nothing to
restrict it to: `createSeedCodes` answers `no_product` and the claim sits at `approved`,
showing the rep "Code on its way" indefinitely. The Tech Travel sweatpants proved the point
twice over — they shipped under a different title (Game Day Comfort Youth Sweatpants), so even
a title lookup would have missed them.

**The gate** (`20261210220000`, `affiliate_portal_seed_request` patched in place): a product is
claimable at the seeding price only when it is a standalone `affiliate_feed_items` row
(`parent_source_id is null`) WITH a store path. The portal stops drawing the offer under a
launch card; a claim already made still shows its state there. In production the two halves
agree exactly (34 launch rows, all pathless; 8 shared rows, all with a path).

Also: the By-program table's row button said "Setup" while it selected the program and opened
the Program tab. It says "Open".

Claims already made are untouched. Mutations `seedlaunchok`, `seednopathok`, `seedpush`.
