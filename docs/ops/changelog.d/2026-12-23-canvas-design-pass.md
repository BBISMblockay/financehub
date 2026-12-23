## 2026-12-23 — Canvas — One finish across home, boards, lists, reviews and answers

The canvas had been styled feature by feature, so the same thing looked
different in each place: the main button was blue on a board, white in a
generated list and black in the command bar; cards had four radii; tables had
three treatments; charts used a red, green and amber set of their own.
Records and reviews were grey on grey.

`v2/canvas-design.css` (new, linked last in `v2/today.html`) settles it. Beacon
tokens only, every rule scoped to `.tc-preview-beacon`: one accent primary, one
hairline card, one table header and row, and blue for normal with red and amber
kept for the exception. The four-colour ring stays in
the page header; the command bar and answers carry SILO's blue square (Blake,
2026-12-23). On a phone the command bar's two
presses are 44px icons with the same accessible names, so its prompt fits, and
the list of boards reads as a list instead of five folded columns.

No layout, grid, action, permission, query or saved-work change. Files:
`v2/canvas-design.css`, `v2/today.html` (one link),
`v2/tests/browser/canvas-design.test.js` (four mutations, in
`v2-inventory-tests.yml`). Static files only: nothing to apply or deploy.
