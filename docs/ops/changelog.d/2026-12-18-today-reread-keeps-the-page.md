## 2026-12-18 — A re-read no longer empties Today, and the composer fits a phone

`today-ask` had two assertions failing on `main`, so every pull request in the
repository was red on `Browser (2/5)`. Both were real faults in the page, not
test noise.

**A re-read emptied the page.** `runChecks()` set `S.entries = {}` and then read
the checks one at a time, calling `render()` as each answered, and `drawn()`
dropped any check still `pending`. So between the first answer and the last,
every refresh drew a page that shrank to ONE story and grew back. The attention
queue's focused row went with it, and because the row to return to is read off
`document.activeElement` at each render, a single render without that row moved
focus to the attention heading — after which `attentionHeadingFocus` was true,
the row's key was gone, and focus never returned even when the row came back two
renders later. The same shape as the duplicate-banner fault earlier today: state
that must outlive a redraw being read back out of the DOM.

Now a check keeps the rows it last answered until its own next answer lands
(`runOne(check, prev)`), a read that could not be made at all clears them, and
`drawn()` no longer drops a pending check — `rows.length` already means it has
answered once. The page stops flickering on every 60-second refresh as a
side-effect.

**The composer overflowed a phone.** `.tc-bottom` is a grid with no explicit
template, so its implicit column is sized by its items' MIN-CONTENT, and the
composer's min-content — its `white-space: nowrap` shortcut key and buttons — is
wider than 390px. The column, and the composer in it, reached ~68px past the
right edge while `.tc-cmd`'s own `width: 100%` resolved against that too-wide
column. `grid-template-columns: minmax(0, 1fr)` lets the column shrink.

Three mutations pin all of it: `emptyonreread`, `wipeonreread`, `cmdoverflow`.
`drawanyway` was re-pinned because its pattern quotes the line that changed.

**`hold` went with it.** `render()` carried
`var hold = S.mode === 'story' && S.cur && pending && !list.some(...)` and
`if (hold) return;` — an open story's check leaving the list mid-read was held
back by skipping the WHOLE redraw. A pending check no longer leaves the list, so
that condition can never be true again and the guard was dead: the mutation that
disabled it stopped failing the canvas suite, which is how it was found. The
`storyflicker` mutation now points at what actually keeps the story — a pending
check staying drawn — so the behaviour is still pinned, by the mechanism that
does it.
