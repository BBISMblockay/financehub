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

**Review cycle 1 found that half of this fix did nothing, and it was right.** The order's landing
evidence only ever reaches a journey of ONE visit — `allocateCredit()` requires `visits.length === 1`
before raw evidence may replace a visit's own classification, deliberately, because a matching path
across several visits establishes no chronology. So a Meta visit followed by an untagged Snap ad
click still credited Meta however plainly the order's own landing page said Snapchat. And
`sanitizeVisit()` runs each visit's `landingPage` through `safeUrl()`, which drops the query, so the
click id was gone from the visit before anything could read it.

So the click id now rides on the VISIT as well:

- `sanitizeVisit()` keeps `sccid:'present'` off the visit's own landing page (and the landing page
  itself is still stripped, as before). A path that merely contains the word is not a click id —
  the test pins `/sccid-guide`;
- `classify()` credits `Snapchat Ads` from it, so the touch is TIMESTAMPED and takes part in
  last-non-direct like any other. Snap's own `utm_source=snapchat` with a dropped medium counts
  beside it; another platform's tag does not, because that link was that platform's click first;
- and therefore the **journey dictionary** carries it: `CLASSIFY_FIELDS` gains `sccid`, the SQL
  `COMBINATION` gains a sixth element and the decoder reads it. This is exactly what the recorder
  guard in `silo-attribution-overview.test.mjs` exists for — it failed by name the moment
  `classify()` read a sixth field, which is how the dictionary came to be updated at all rather
  than every Snap click classifying against `undefined` with nothing failing.

Six new mutations: `dropsnapclickid`, `snapclickidignored` (stored but never read — the harder
version of the same fault to see), `snapclickidvalue` (kept with its value), `visitsccidstripped`,
`visitsccidignored`, and `sccidnotindictionary` — that last one proved against the **real SQL** in
the PGlite suite, because the dictionary is a query string and a field dropped from it is invisible
to any test that rebuilds the payload in JavaScript.
