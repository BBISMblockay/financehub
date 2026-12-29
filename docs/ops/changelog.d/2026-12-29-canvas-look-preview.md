## 2026-12-29 — Canvas — A stylesheet can be checked on the live page before it merges

The signed-in canvas runner (`beacon-week.yml`) loads only what is on `main`, so a
styling change could not be seen on the real page, with a real sign-in, until it was
already live. Its new `look` input takes `<commit>:v2/<file>.css` and walks nine
screens (Home, an item, the business map, chats, a chat, the library, a board, a
tracker, a row) on desktop, on a phone and in dark mode, first as they are and then
with that stylesheet laid after `canvas-design.css`.

For each screen it compares every control's name, order and on/off state, press
sizes on the phone, text contrast, sideways scrolling and every request the page
sends. Any difference fails the run. Leaving `look` blank plays the week as before.

Reading only: every edge function, table write, saving RPC and upload is refused
before it leaves the browser, it signs in only the bank's existing finance user, and
the workspace must already allow the bank. A stylesheet that names any address is
refused, since it could send what the page shows. Results are encrypted as before.

Files: `scripts/beacon-bank/look.mjs`, `.github/workflows/beacon-week.yml`,
`scripts/tests/beacon-week.test.mjs`, `sync-tests.yml` (nine new mutations). No
migration, no function deploy, nothing a user sees.
