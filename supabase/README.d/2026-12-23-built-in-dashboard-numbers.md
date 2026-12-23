## Built-in dashboard numbers (`20261223060000`)

- `20261223060000_built_in_dashboard_numbers.sql` edits four system reports and six system tiles, and moves the tie-outs that embed
  the edited SQL to the new text. No schema, policy or grant changes.
- Verify gains one check: every column a built-in tile names must appear in the query it reads, and no built-in
  report may use `current_date`.
