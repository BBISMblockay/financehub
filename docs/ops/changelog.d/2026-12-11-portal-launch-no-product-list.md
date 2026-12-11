## 2026-12-11 — Rep portal: a launch card carries no product list

Blake: "Can we remove list of products from the launch aspect so they gravitate to product list
below instead".

A claimed launch used to list the products it asked the rep to push, as pill rows under the
calendar row. Those products come from `launch_product_readiness` through
`affiliate_autoshare_launch_products` — a PLAN, carrying a title and nothing else. They have no
store path, so the rep could neither open one nor ask for it at the seeding price (the database
refuses such a request, `20261210220000`): the list was names and nothing else, sitting above the
one list that does work.

Gone from both sides. `affiliate-portal`'s feed no longer sends a launch's `push` array at all — a
payload nobody renders is an invitation to render it again — and the portal drops the `.af-push`
rows, their CSS and the `seedState` helper with them. A launch card is still claimable and still
carries the rep's own link; everything a rep can post or ask for is a shared product under Share
and earn.

**A code already asked for is unaffected**: every claim is listed with its code under "Your
products" (`seedCard`), whatever it was asked for against, which is where a claim made against a
launch product before this change still shows. Mutations `launchpushui` (browser) and `launchpush`
(edge) put the list back and fail.

Studio's Share list said `N product(s) to push` on a launch row (review cycle 2). It now says
`N product(s) in it`: nothing is pushed to a rep, so a manager reading the old label believed reps
were told to post three products they never saw. The child feed rows themselves stay — a seed
claim already made against one holds it by foreign key — and so does `affiliate_portal_feed`'s
`push` aggregate, now unread by any caller.
