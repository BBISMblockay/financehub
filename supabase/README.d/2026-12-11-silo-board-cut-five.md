## silo_board_blocks: the followup kind and the dock note (20261211230000)

A `followup` block is the strip at the foot of `/v2/today.html`: one row per
chip, `label` + `open_href`. The label leads with a count the workspace can read
right now and the href is the page that owns the work, which the page matches
against its own `^/v2/…\.html` guard before it becomes a link — a chip with
nowhere to go is not drawn. In the mockup these are questions; there is no model
on this page, so a question that only navigates is a promise it cannot keep.

`silo_board_blocks.subtitle` on an `evidence` block is now the line drawn under
an opened query, saying where the rows come from and what they are not. Its
CHECK still caps it at 80 characters, which is short enough that it cannot
become how-it-works copy.

`20261211200000` carries `'followup'` in its own kind CHECK as well, although
`20261211230000` is the file that introduces it: the composed rebuild replays
every migration in version order in one transaction, so the earlier file's
`add constraint` runs again while the follow-up row exists.
