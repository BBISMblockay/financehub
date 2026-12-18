## 2026-12-17 — Affiliate links follow the code you name, and one code can be paused

A rep asked for a different code, an admin added the new one beside the old,
and the rep's portal went on handing out the old one: every link builder took
the affiliate's code with the latest **start date**, so a replacement adopted
with an earlier start date lost to the code it replaced, and nothing on screen
said which code the links used.

* `affiliate_codes.is_link_code` — the code the links apply, one per affiliate.
  Studio's All codes table shows "links use this" and offers "Use for links".
* With none named, link builders take the most recently **added** live code.
* `affiliate_codes.paused_at` — pause ONE code: off at checkout, still the
  rep's, still crediting what it already earned, and not switched back on by a
  resume of the whole affiliate. Retire still ends a code for good.
* The rep's portal says "Paused" on such a code and marks the one in their link.

Migration `20261217223500`. The portal feed and statement are rewritten from
their live definitions, so the change is re-runnable and refuses to guess.
