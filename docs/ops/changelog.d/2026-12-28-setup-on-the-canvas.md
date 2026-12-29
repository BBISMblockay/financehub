## 2026-12-28 — Onboarding — A new company starts on the canvas, and its setup opens there by itself

A new owner used to finish signup on a separate setup chat page, and later sign-ins went to Home. A company created from
here on starts on SILO's canvas, where the same guided conversation opens on its own, on the step they left.

- **Same conversation, same saved progress.** It moved out of `/v2/onboarding.html` into `v2/onboarding-conversation.js`;
  the canvas and that page both run it. Steps, permissions and every write are unchanged.
- **Only the owner, only until it is done.** Teammates, and owners who finished, get the canvas itself. One who put it
  off gets a "Continue setup" row. It never opens over something the person has already started.
- **Old links work.** `/v2/onboarding.html`, and the way back from connecting Shopify, land on the same step in the canvas.
- **Companies already on SILO see no change**, including one whose setup is unfinished: they keep the setup page.
- **Every press answers.** Check again says what it found or "Nothing new"; "I have connected it" looks first; a tab that
  opened is no longer reported as blocked; a background read no longer empties a field being typed in; a workspace switched in
  another tab is refused on every press, not just the first.

Migration `20261228233000`: stamps `entities.meta.canvas_home` on new companies only. Off again with one row:
`onboarding_chat_defaults.canvas_for_new_companies`. Tests: `v2/tests/browser/canvas-setup.test.js`,
`scripts/tests/onboarding-chat-default-database.test.mjs`, both with mutations.
