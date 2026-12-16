## 2026-12-16 — Attribution: Snapchat is a channel, not "Paid — Other"

Blake: *"Snapchat not showing revenue"*.

Snapchat Ads became a spend source on 2026-12-14. `classify()` had no rule for it, and Snap's own
tagging is `utm_medium=paid_social`, which matched the generic `/paid|cpc|ppc/` test — so every
Snap visit was credited to **`Paid — Other`** while the `Snapchat Ads` row carried the spend. The
row showed money out with no revenue under it, and the checks card could blame its tracking links
for a gap that was SILO's own classification.

Measured on production, the 40,000 most recently fetched orders for the largest store:

| tagging | what it is | count |
|---|---|---|
| `utm_source=snapchat`, `utm_medium=paid_social`, `sourceType=AD` | Snap ad clicks | 68 visits / 12 orders |
| `snapchat.com` referrer, no UTM at all | read as a bare `Referral` | 6 visits |
| `snapchat.com` referrer, `utm_source=facebook&utm_medium=paid` | a Meta-tagged link shared on Snap | 3 visits |

Two rules in `v2/silo-attribution-model.js`, no migration and nothing deployed:

- `snapchat` / `snap` / `snapchat-ads` / `snapchat_ads` / `snapads` with a paid medium **or
  `sourceType=AD`** → **`Snapchat Ads`**, which is the spend source's own string, so the spend and
  the revenue land on ONE row;
- an **untagged** `snapchat.com` referrer → `Snapchat Social — Unspecified`, matching the Meta and
  TikTok unspecified rules. The `!s` and the anchored host are both load-bearing: review cycle 1
  caught the first version catching *tagged* Snap visits, which parked them on a channel that is
  not in the single-visit raw-landing allowlist, so the order-landing upgrade could no longer
  rescue them — the PR's own symptom, in a new place. The third row of the table above is still
  Meta's click.

**History does not fix itself.** The report reads each order's channel from
`evidence->'allocations'-><window>->>'channel'`, written at SYNC time by `allocationWindows()`
(`scripts/shopify-attribution-sync.mjs`), which imports this same model file. So the new rules
cover every order the nightly re-decorates — about the last 7 days — and a Snap-sourced order
older than that keeps its stored `Paid — Other` until something re-writes it. No backfill ships
here; `MODEL_VERSION` is bumped to `silo-last-non-direct-v1.2` so a stale allocation can be told
from a current one.

Snap's click id (`ScCid`) is **not** available — `landingEvidence()`'s allowlist in
`scripts/lib/shopify-attribution-evidence.mjs` drops it, so there is no click-id path to add
without a sync change and a backfill. The UTM tagging is present on every Snap visit measured, so
nothing needs it today.

**The guard** (`scripts/tests/silo-attribution-model.test.mjs`): every `SPEND_SOURCES` channel is
pinned to the real tagging that must classify under that exact name, and a platform with no
tagging has to be named with a reason — adding one to `SPEND_SOURCES` now forces either a rule or
that exemption. One exemption stands, `Klaviyo SMS (flows)`: its spend is flows only, while
`classify()` credits all Klaviyo SMS to `Klaviyo SMS`. The companion guard for the LOGO lives in
`silo-attribution-spend.test.mjs`; this one is for the money.

Seven new mutations: `snapchatunmapped`, `snapchathyphen`, `snapchatnoadtype`,
`snapchatwrongname`, `snapchatreferral`, `snapchattaggedreferral`, `snapchatloosehost`.
