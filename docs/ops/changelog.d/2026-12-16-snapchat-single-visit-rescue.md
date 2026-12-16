## A one-visit Snapchat in-app click can be rescued by its own click id

Snapchat opens links in its own in-app browser, which sends the referrer but loses the
tags, so a tag-stripped ad click classifies `Snapchat Social — Unspecified`. That channel
was not in the list the single-visit order-landing upgrade may replace, so an order whose
own landing evidence carried `ScCid` credited no ad money at all — the twin of the gap
#1770 closes for TikTok, found while reviewing it.

It is rescued by **Snapchat's own** click id alone (`rawC.channel === 'Snapchat Ads'`),
not by the generic list. A channel that names a platform is a timestamped reading, and a
matching landing path does not establish that the order's landing evidence belongs to that
visit — put in the generic list, a Google click id landing on the same path would take the
visit. `MODEL_VERSION` → `silo-last-non-direct-v1.7`, which skips ahead of the two open
PRs beside this one so that no merge order moves the version backwards.

Affects orders synced from here on; the nightly re-covers about seven days, so older
orders keep the channel they were stamped with until a re-decoration.
