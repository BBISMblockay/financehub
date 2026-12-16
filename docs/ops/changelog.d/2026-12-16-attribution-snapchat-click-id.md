## 2026-12-16 — Attribution: keep Snapchat's click id, so an untagged Snap click is still a Snap click

Blake, after Snapchat became its own channel: *"snapchat platform claims more tho so i'm confused"*.

Two different things were in that. Snap's API claims **3,723 purchases and $374,532** against
$55,066 of spend since 2026-11-23; SILO credits about a hundred orders. Part of that is simply what
the two numbers are — Snap counts a purchase when the buyer SAW the ad inside its own window, SILO
credits a visit it can see in Shopify's customer journey, and the platform's figure is the larger
one for every platform. The rest is a real loss, and this is the fix for it.

**13,644 swipes in the first week produced 27 orders carrying any Snapchat evidence at all.** That
ratio cannot be the truth about the traffic. Snapchat opens a link in its own in-app browser, which
sends **no referrer**, so a campaign whose destination URL carries no UTM arrives with no usable
source — Direct at best, more often nothing. What it DOES carry is `ScCid`: Snap appends
`&ScCid=<uuid>` to the destination URL of every ad click (developers.snap.com, Conversions API), so
it is the one identifier an untagged Snap campaign always leaves behind. SILO was throwing it away
at the point of storage, in `landingEvidence()`'s parameter allowlist.

- `scripts/lib/shopify-attribution-evidence.mjs` keeps it as `tracking.sccid = 'present'`, under a
  lowercase key because Snap's own spelling is mixed case. The **value is dropped**, as with
  `gclid`, `fbclid` and every other click id here: a click identifier is a person's identifier, and
  the model needs to know only that the click happened.
- `rawClassification()` in `v2/silo-attribution-model.js` reads it the way it already reads `gclid`
  — a stored Snap click id credits **`Snapchat Ads`**. That reaches an order two ways the model
  already had: as the single-visit raw-landing upgrade when Shopify captured one sourceless visit,
  and as `first_touch_fallback` when it captured none. The rule sits BELOW Google's and Meta's:
  a link carrying another platform's click id was that platform's click first.
- `MODEL_VERSION` → `silo-last-non-direct-v1.3`.

**This is forward-looking only.** The click id was never stored, so no past order can be re-credited
from it — a re-decoration of stored allocations would find nothing to read. What it changes is every
Snap click from the next sync onward.

**It is not the whole answer either.** Whether those clicks were untagged by choice or simply never
tagged is a question about the campaigns, not about SILO, and the stored data cannot answer it
because the dropping happened before the save. The Snap destination URLs are worth a look.

Three new mutations: `dropsnapclickid`, `snapclickidignored` (stored but never read — the harder
version of the same fault to see), `snapclickidvalue` (kept with its value).
