# verify_v2_schema.d — one file of checks per change

`supabase/verify_v2_schema.sql` is **frozen**. Every check already in it stays
where it is, so the ~90 tests that read that file and assert their own check is
present keep passing untouched. Nothing is appended to it again.

A change that adds schema checks writes **one new file here**:

```
supabase/verify_v2_schema.d/silo_action_history.sql
```

* Name: lower case, letters, digits, `_` and `-`, ending `.sql`.
* Same shape as the base file: one `select` per check, with
  `'<check name>' as check_name` and a status cell whose failure reads
  `MISSING` / `CRITICAL` / `STALE` / `DRIFT` / `WARN` / `FAIL` / `ERROR` —
  that vocabulary is what `scripts/verify-schema-remote.mjs` looks for.
* **SELECT or WITH only.** The scheduled check refuses to send anything else
  and exits 2, which stops the entire production check rather than failing one
  row. `scripts/check-shared-fragments.mjs` fails the build on one.
* Order does not matter here: every statement is sent on its own and only its
  rows are read.

A test that wants to assert its own new check must read **base + fragments**,
not the base file:

```js
import { readSharedText } from '../lib/shared-file-fragments.mjs';
const verify = readSharedText('verify');
```

Reading only `supabase/verify_v2_schema.sql` will never again contain anything
new, so an assertion against it would pass by looking at the wrong file.

**Why.** 15 of the 25 merges to 2026-12-07 appended to the end of the verify
file. `node scripts/check-shared-fragments.mjs` fails if it changes at all. The scheduled drift check (`deployment-drift-check.yml`) and the SQL
editor both see base + fragments, so nothing about what runs against production
changed.
