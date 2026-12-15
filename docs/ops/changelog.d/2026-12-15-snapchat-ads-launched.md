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

Review cycle 2 corrected three more things in that walk and its guards. `Back`
is derived from where the WALK is, not from the stored cursor: with the cursor
shifted behind, `cursor - 1` threw the person back two apps and deleted an
answer they never asked to redo. It also steps back over an app that is
CONNECTED, which the walk would only step forward over again — landing on the
same question, having discarded their own words. And the static launch-gate
check now matches the opt-in EXPRESSION rather than the word
`beta_integrations`, which also appears in that file's prose and so could not
fail.

**Stated, not fixed:** Snapchat Ads is the first `APP_STEPS` entry whose
Integrations card is CONFIGURATION-gated, so the step is honest only while
`SNAPCHAT_CLIENT_ID` is set on the deployment. It is set. Having the step read
that probe itself is the generic fix and nothing else in the list needs it yet.

**The cursor is no longer a floor at all.** Skipping answered apps stopped the
repeated question but left the other half: a session saved before Snapchat
existed has the inserted step BEHIND its cursor, so the workspace this release
exists to offer Snapchat to is never offered it — production held one such
session, cursor at what was then GA4. `appsWalk()` now reads the whole list
from the start and stops at the first app that is neither connected nor
already answered. What the person did is stored per KEY (their own words, and
the connection in that app's own rows, read fresh every pass); the index
survives nothing, so it decides nothing, and the next connector can be dropped
anywhere in the list with every saved session still right. It follows that an
app stepped over as connected and since disconnected is asked about again,
which is the honest outcome — there is nothing connected and nothing they said.
No migration, no one-time normalization, no version key.
