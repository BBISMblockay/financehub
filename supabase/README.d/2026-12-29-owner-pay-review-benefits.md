## Employer benefits in the compensation review (20261229184500)

- `silo_pay_review.benefits` (one current set per cycle) and `silo_pay_review.benefit_imports` (who imported, when, which plan year). `silo_pay_review.letter_medical_imports` holds the medical election the last import wrote for each letter; a later import changes a letter only while it still says exactly that. Private schema, RLS on, no client grants.
- `owner_pay_review_import_benefits(cycle, year, expected, covered, people)`: needs decide and export on an open cycle, and two-step sign-in. Unknown keys are refused, so an identifier can't be stored by mistake. `expected` is the last import's id; a stale one gets 40001. `covered` names every benefit the file has a cost for, so a person with no row for one stays unknown.
- `owner_pay_review_save_benefit_participation` and `owner_pay_review_save_letter_benefits` now also mark a medical choice as the reviewer's own.
- `owner_pay_review_open` also returns `benefits_import` and each person's `benefits`.
- Verify: `private_owner_pay_review` in `verify_v2_schema.d/`.
- Rollback: drop the import function and the three tables after restoring `owner_pay_review_open` from 20261217230610.
