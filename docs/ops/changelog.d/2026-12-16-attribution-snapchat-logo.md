## 2026-12-16 — Attribution: the Snapchat Ads logo on Channels

Blake, on the live page: *"attribution page in 'Channels' missing snapchat ads logo"*.

Snapchat Ads became a spend source on 2026-12-14; `platformMark()` in
`v2/silo-attribution-visuals.js` knew Meta, Redo, Google Ads, TikTok and Shopify, so the row drew
the bullet fallback. The mark is now `icon-snapchat-ads` in
`assets/landing/integration-icons.svg` — the same artwork `v2/integrations.html` already ships
inline for its Connect button, lifted into the shared sprite rather than drawn again. Static files
only; no query, no migration.

**The guard** (`scripts/tests/silo-attribution-spend.test.mjs`) pins the two ways this happens:

- every id `platformMark()` can emit must exist as a `<symbol>` in the sprite — a `<use href>` on
  a missing id draws **nothing** and raises no error, so only reading the sprite file sees it;
- the set of `SPEND_SOURCES` channels with **no** mark is asserted exactly, not merely allowed, so
  adding a platform forces either a logo or a named exemption with a reason. That is the step
  skipped when Snapchat was added.

One exemption stands: `Klaviyo SMS (flows)`, because there is no Klaviyo artwork anywhere in the
repo and SILO does not invent a brand mark. A channel a COMPANY maps itself (a marketplace in
`shopify_channel_map`) is not in that list and keeps the bullet on purpose.

Two new mutations: `nosnapmark`, `spritemissingsymbol`. The workflow now watches the sprite file,
which lives outside `v2/*attribution*`.
