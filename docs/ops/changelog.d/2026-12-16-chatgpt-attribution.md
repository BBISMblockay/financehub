## 2026-12-16 — ChatGPT traffic is two channels in Attribution

ChatGPT referrals and ChatGPT ads are now classified as `ChatGPT Organic` and `ChatGPT Paid`
rather than falling to `Other Tagged` and `Paid — Other`. No new system, page or query: the rule
sits in `v2/silo-attribution-model.js` beside the other platform rules, so every surface that
already reads a classified touch — the Channels table, Channel handoffs, the journey dialog and
the stored allocations the sync writes — carries it.

Measured on production before the change, over 68,600 orders of the largest store
(2026-11-16 to 2026-12-14): 90 orders carry a ChatGPT touch and all 107 visits behind them are
`utm_source=chatgpt.com` with Shopify's own `source: 'ChatGPT'` and either no medium (86) or
`utm_medium=feed` (21). There is not one paid-tagged ChatGPT visit yet, so the organic rule is
what today's traffic needs and the paid rule is for the tagging the ads will carry.

- Paid needs an explicit paid medium on a ChatGPT source. `paid`, `paid_ai`, `paid-ai`, `cpc`
  and `ppc` all land there; a citation or the product feed never does. An ad impression is never
  inferred from an order.
- An untagged `chatgpt.com` / `chat.openai.com` referrer is organic. `openai.com` is the
  company's website, so a link in a blog post there stays an ordinary `Referral`, and a visit
  tagged for another platform stays that platform's.
- Missing journey history still classifies as unknown.

`scripts/tests/silo-attribution-chatgpt.test.mjs` holds the acceptance cases;
`v2/tests/browser/silo-attribution-chatgpt.test.js` drives a synthetic ChatGPT Paid → Organic
Search order through the real page. Four mutations in `attribution-tests.yml`.

`MODEL_VERSION` moves to `silo-last-non-direct-v1.5`, because the same stored ChatGPT visit gives
a different channel before and after this: an allocation written under the old rules and one
recalculated under these must not share a version, or a reconciliation cannot tell which number
came from which. `v1.4` is #1763, open beside this one; both branches rewrite that line, so
whichever merges second resolves a conflict there rather than silently lowering the version.

Stored allocations are written at sync time, so the nightly's ~7-day re-cover is how far back
this reaches on its own; older ChatGPT orders stay on `Other Tagged` until something
re-decorates them.
