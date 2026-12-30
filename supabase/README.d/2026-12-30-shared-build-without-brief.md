## A shared build's brief goes without its sentences (`20261230050000`)

A brief is written from its owner's rows and kept in the build's `spec`, which
`silo_builds_shared()` hands to the workspace. The function now leaves `lines`
and `of` out of every `brief` block. The rest of the design is unchanged, and
owners read their own row as before.
