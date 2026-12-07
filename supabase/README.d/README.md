# README.d — one note per change

`supabase/README.md` is **frozen**. Its 6,200 lines of per-feature reference
stay exactly as they are and are still the place to look for anything older
than 2026-12-07; nothing is appended to it again.

A change writes **one new file here** instead, with the same content it used to
append to `README.md`: what the migration creates, the invariants, the gates
and grants, how it behaves when `apply_all_post_merge.sql` replays it, what
verifies it, and the rollback.

* Name: `YYYY-MM-DD-short-slug.md`, lower case, hyphens only.
* Start with a `## ` heading naming the feature.

**Why.** 14 of the 25 merges to 2026-12-07 appended to the end of
`README.md`, which conflicts every time two of them are open at once.
`node scripts/check-shared-fragments.mjs` fails if `README.md` changes at all. Reading
is base file then this directory in name order — `scripts/lib/shared-file-fragments.mjs`
(`readShared('supabaseReadme')`) does that for anything automated.
