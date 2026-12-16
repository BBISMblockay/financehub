## TikTok's click id is kept, so a truncated TikTok ad click is paid evidence

`ttclid` was in no allowlist. TikTok appends it to the landing URL of every ad click
("About TikTok Click ID", ads.tiktok.com), and SILO threw it away in both places it
could have been read — `landingEvidence()` for the order's own landing URL and
`clickIds()` for each visit's. Measured on production before the change: `ttclid`
appeared **zero times in 16,418 orders** of stored evidence over a fortnight, while
**23% of those orders (3,833) carry a landing URL Shopify truncated at 255 characters**
(the 43% in the click-ids note beside this one is a different window and denominator —
44,460 orders from 23 Nov to 6 Dec, against the 16,418 orders of the fortnight measured here) — and
the UTMs sit at the end of the URL, so they are the first thing lost. That is the shape
of TikTok's $155k of 30-day spend against 235 credited orders.

Now each visit carries `clicks.ttclid`, the order's landing evidence carries
`tracking.ttclid`, and `classify()` / `rawClassification()` credit `TikTok Ads` from it
the way they already do from `gclid` and `ScCid` — below Google, Microsoft and Meta, and
only where no other platform's tag claims the visit. The value itself is dropped; a click
id is a person's identifier and the model needs to know only that the click happened.
`MODEL_VERSION` → `silo-last-non-direct-v1.6`.

Review cycle 1 found that the order-level rule had no source guard where the visit-level
one did, so a landing URL tagged `utm_source=facebook&utm_medium=paid_social` that also
carried a `ttclid` charged TikTok's row for Meta's click (the Meta branch above it fires
only where an ad identifier rides along). It now carries the same guard. The same cycle
added the hyphenated hand-tagged spellings and let TikTok's own click id rescue a
`TikTok Social — Unspecified` visit on a single-visit journey — without that, a
tag-stripped in-app click could not be upgraded by the id at all. Cycle 2 then narrowed
that rescue to TikTok's own id: put in the generic list, ANY order-level evidence
replaced the visit, so a later tiktok.com visit to `/b` against an earlier Google click
id landing on `/b` became Google Ads. A matching path does not establish that the
order's landing evidence belongs to the visit.

Forward-looking: the id was never stored, so no past order can be re-credited from it.
The journey dictionary needed no new element — `clicks` already travels whole, and a test
now pins that every key of it does.
