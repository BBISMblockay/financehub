## 2026-12-16 — Attribution: every visit carries its own paid click ids

Blake: *"right for snapchat attributions?"*, after being told 43% of orders have a landing URL
Shopify cut short.

**What the truncation actually costs.** Shopify's order record truncates `landing_site` at 255
characters — 19,131 of the 44,460 orders in a measured fortnight (Nov 23 – Dec 6). The UTMs are not
the loss: Shopify parses those out per visit, untruncated, and SILO already reads them. **Click ids
are**, because they exist only inside the URL and sit at its END, so they are the first thing a cut
removes. And even an intact one reached the model through one route only — `allocateCredit()`
applies the order's raw landing evidence where the journey holds a single visit, so a paid click
anywhere in a longer journey was invisible whatever its identifier said.

So each visit now carries the paid click ids off its own landing page, which Shopify does not
truncate:

- `clickIds()` in `scripts/lib/shopify-attribution-evidence.mjs`, and `sanitizeVisit()` stores the
  result as `clicks` where there is one. Presence markers only (`{gclid:'present'}`), the
  identifier itself discarded as in `landingEvidence()`: a click id is a person's identifier and
  the model needs to know only that the click happened;
- **`fbclid` is deliberately not one of them.** Meta sets it on any link click, organic posts and
  shares included, so its presence proves a Meta visit and not a Meta AD. `rawClassification()` has
  always refused to credit Meta Ads on it alone and a visit must not say otherwise, or an organic
  Instagram link starts charging the ad row. Mutation `fbclidaspaid`;
- `classify()` reads them: Google's `gclid` / `gbraid` / `wbraid`, Microsoft's `msclkid` and
  Snapchat's `ScCid`. Each one credits its own platform only where no OTHER platform's tag is on
  the link — its own tag with a dropped medium still counts, a rival's does not. Mutation
  `clickidbeatsutm`, whose assertion had to be the case no earlier rule settles;
- so the touch is **timestamped** and takes part in last-non-direct like any other: a Google click
  after an earlier Meta visit now credits Google, which no amount of order-level evidence could do.

`MODEL_VERSION` → `silo-last-non-direct-v1.4`.

**This generalises #1760** (which kept Snapchat's `ScCid` for the order and then for the visit) to
every click id the same truncation loses, and replaces the visit's flat `sccid` flag with `clicks`.

**Forward-looking.** The ids were never stored, so no past order can be re-credited from one; the
stripped query string is not recoverable from anything SILO holds. Bounded for honesty: of the
19,131 truncated orders, **1,948** are currently credited to Direct, Unattributed, Referral or
Other Tagged — the rest already took a channel from a journey visit, so the cut cost them nothing.
That 1,948 is the ceiling on what this can move, across every channel, not a forecast.

Five mutations here (`visitclicksstripped`, `visitclicksignored`, `fbclidaspaid`,
`clickidbeatsutm`, `clicksnotindictionary`), the last against the **real SQL** in the PGlite suite,
because the journey dictionary is a query string and a field dropped from it is invisible to any
test that rebuilds the payload in JavaScript.

The v1.3 `sccid` marker this replaces is still read, in the classifier and in the journey
dictionary. Evidence ingested while v1.3 was live stores a bare `sccid` on the visit and no
`clicks` object, and it is never rewritten — the collector re-derives allocations from what is
stored. Dropping it would take the Snap signal off every such visit and hand a Meta-then-Snap
order back to Meta with no new Shopify event behind the change. Two more mutations,
`legacysccidignored` and `legacysccidnotindictionary`, pin both halves.
