## 2026-12-29 — A change to a build keeps its rows and what was typed

"Change this build" read the source again and put only what that read found into the table, so older rows, and anything typed in them, disappeared (seen on a Gmail tracker whose search covers two days). A change now lays its read into the rows already there: existing rows and typed cells stay, a new column fills where the source has it, and a row leaves only when the person asks for that. A column someone typed in is never turned into a source column. Builds of more than 30 rows, which kept their rows but never got the new column's values, are fixed the same way. `v2/silo-builds.mjs`, `silo-build-core.mjs`, `silo-chat/build-lib.mjs`; mutations `revisereplaces`, `newcolblank`.

Reopening a chat (or reloading the page) drew its last build as a new, unsaved one with no rows or schedule, so pressing Save made a second build with the same name. An answer is now found again as the build it was saved as (`spec.asks`, the request ids it came from); a change never saved comes back as a change to that build; and a build saved again since is shown as it is now. Mutations `chatcopies`, `savedasnew`, `oldchange`.

"Make Status a dropdown" came back as a plain text column: the build tool now takes only real column types, and a column given choices is a choice column.

A build's owner can delete it, from the open build and from Boards. It asks once and says what happened; its versions and schedule go with it.

An unsaved change can no longer be mistaken for a saved one: the build says "Not saved" beside its title and in Boards, offers Discard, keeps a failed save's reason on screen until a save goes through, and the browser asks before the page closes over it. Saving a new build under a name already in use asks whether to update that one. A change asked for in the SILO bar while a build is open changes that build (or asks which was meant), and a change that altered nothing says so. After a save, an older copy still held by the page is let go; Boards had reopened it as if nothing was saved. Mutations `samename`, `quietedit`, `fleeting`, `stalecopy`, `bartonew`, `closesaway`, `nochange`.
