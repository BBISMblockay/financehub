## A one-visit Snapchat in-app click can be rescued by its own click id

Snapchat opens links in its own in-app browser. It usually sends no referrer at all, and
such a visit is `Direct`, which was always rescued. The remainder — measured at 6 orders
in the 2026-12-16 window — is where Shopify did record `snapchat.com` as the visit's
referrer or source with the tags lost, which classifies `Snapchat Social — Unspecified`. That channel
was not in the list the single-visit order-landing upgrade may replace, so an order whose
own landing evidence carried `ScCid` credited no ad money at all — the twin of the gap
#1770 closes for TikTok, found while reviewing it.

It is rescued by **Snapchat's own click id** — `rawC.channel === 'Snapchat Ads'` *and*
`ScCid` in the order's landing evidence — not by the generic list and not by a paid UTM.
`ScCid` rides on the destination URL of the very click that landed here, so a matching
path makes it this visit's; a paid UTM is a first-touch tag that an earlier, differently
timed Snap landing on the same product path would carry just as well. A channel that names a platform is a timestamped reading, and a
matching landing path does not establish that the order's landing evidence belongs to that
visit — put in the generic list, a Google click id landing on the same path would take the
visit. `MODEL_VERSION` → `silo-last-non-direct-v1.7`, which skips ahead of the two open
PRs beside this one so that no merge order moves the version backwards.

Two limits, stated rather than fixed: `Meta Social — Unspecified` stays in the generic
list, so any raw channel still replaces it (long-standing, 16,000 orders a month, not this
diff's to change); and an order landing carrying `ScCid` beside another platform's click id
ranks that platform first, so the rescue does not fire and the order still credits no ad
money — rare, and deciding it the other way would credit Snapchat for a link that was the
other platform's click first.

Three mutations: the rescue removed, widened to any raw channel, and the click-id
requirement dropped.

Affects orders synced from here on; the nightly re-covers about seven days, so older
orders keep the channel they were stamped with until a re-decoration.
