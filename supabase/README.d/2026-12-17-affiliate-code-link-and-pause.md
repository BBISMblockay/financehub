## Which code an affiliate's links use (20261217223500)

`affiliate_codes.is_link_code` names the code a rep's links apply; at most one
per affiliate (unique partial index, kept to one by
`affiliate_codes_one_link_code_trg`). With none named, every link builder takes
the most recently **added** live code — not the latest `starts_on`, which is
what made a replacement code lose to the code it replaced when the replacement
was adopted with an earlier start date.

`affiliate_codes.paused_at` is this code paused **on its own**: out of the
portal, never the link code, and left alone when the whole affiliate is
resumed. `shopify_paused_at` is unchanged and still records what the store
says, whichever kind of pause turned the code off. Retiring still ends a code
for good.

The rule lives in three places that are kept identical: the codes subquery in
`affiliate_portal_feed`, `pickLinkCode` in `supabase/functions/*/affiliate-mail.mjs`,
and `linkCodeRow` in `v2/affiliates/studio-core.js`.
