## 2026-12-15 — Snapchat Ads is click-to-connect for every workspace

Blake, once the OAuth app and both secret stores were in place: "lets call
snapchat live for all as well and watch data and fix as it comes in."

`UNLAUNCHED_PLATFORMS` in `v2/integrations.html` is now `[]` — Amazon Ads left
it 2026-12-03, Snapchat Ads on 2026-12-15 — so CONFIGURATION is the only gate
either card has, and no workspace needs `entities.meta.beta_integrations` to
see them. A workspace that opted in while Snapchat was gated is unaffected.

`v2/onboarding-status.js` gains a Snapchat Ads step, which is the rule that
list already stated: a platform is offered during onboarding once it has a card
every workspace can see. `amazon_ads` deliberately stays out of it — a
marketplace is not a channel every workspace sells on, so it is offered on
Integrations rather than asked for during onboarding.

**The empty list is kept, not deleted.** It is how the next connector is built
without showing a half-finished card to all 18 workspaces the moment its
client-id secret exists — which is exactly what setting that secret in order to
TEST the flow does. Because nothing a customer sees now depends on
`platformLaunched`, the mechanism could rot unnoticed before that next
connector needs it, so the browser suite now checks it as source — against the
SERVED page, not the file on disk, or a mutation could never reach it — and the
`launch-gate-dead` mutation proves the check bites. `snap-unlaunched` proves the
launch itself: put the entry back and a workspace with no opt-in loses the card.

**One defect this change would have caused, found in review and fixed with
it.** `onboarding_sessions.answers.apps_cursor` is an INDEX into
`APP_STEPS`, so inserting Snapchat Ads after TikTok shifts every app after it
down one and the stored cursor lands back on one the person already walked
past — re-asking it. One live session sat exactly there. `appsWalk()` in
`v2/onboarding.html` now steps over an app this person has ALREADY ANSWERED as
well as one that is connected, reading their own words out of `apps_answers`,
which is keyed by app and so survives any change to the list; the next
connector costs nobody a repeated question. A stepped-over app they answered
reads back as the exchange they had, never as "already connected", which SILO
cannot see and they did not say. `Back` now drops that app's stored answer,
because going back to an app means re-answering it and the walk would
otherwise carry them straight forward again.
