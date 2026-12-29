## The compensation letter for a review cycle (20261229200000)

- `silo_pay_review.letter_versions`: one row per save; the highest version is the letter in use. Private schema, RLS on, no client grants. A blank medical share or match means the letter leaves that term out.
- `owner_pay_review_save_letter(cycle, expected, letter)`: needs decide and export on an open cycle, and two-step sign-in. Unknown keys are refused; a stale `expected` version gets 40001.
- `owner_pay_review_open` also returns `letter`, null until one is saved; the page then uses its built-in wording.
- Verify: `private_owner_pay_review` in `verify_v2_schema.d/`.
- Rollback: restore `owner_pay_review_open` from 20261229184500, then drop the save function, `silo_pay_review.current_letter` and the table.
