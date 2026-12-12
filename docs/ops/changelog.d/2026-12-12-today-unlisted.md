## 2026-12-12 — Today is reachable by URL and offered nowhere

Blake, seeing it in the command palette: *"I saw 'today' in search menu need to
ensure hidden until go live with ut"*. The v4 board was already kept out of the
sidebar with `tabOf`, but `tabOf` deliberately KEEPS a row in "Jump to" — right
for a page that lives in another row's tab strip, wrong for one that is not
finished.

- A nav row may now carry **`unlisted: true`**, and `SiloNav.searchSections()`
  drops it. `v2/silo-chrome.js` runs the palette's list through it and does no
  filtering of its own: the rule lives in `nav-config.js` with every other nav
  rule. `PHONE_TABS` skips an unlisted row too.
- `start/today` carries the flag. Its gates, its id and its URL are unchanged —
  nav is UX and RLS is the boundary, so the page still answers at
  `/v2/today.html` to anyone whose policies allow it. **Removing the flag is
  what ships the page.**
- `v2/tests/unit/nav-unlisted.test.js` asserts the flag removes the row from
  the palette, the sidebar and the phone bar, that the row itself survives with
  its gate and href, and that the filter does not mutate the sections it is
  handed.
