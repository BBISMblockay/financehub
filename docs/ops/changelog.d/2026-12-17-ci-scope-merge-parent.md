## Scope CI to the tested pull request merge

- The v2 and Sync pull request scope gates now compare the synthetic merge
  being tested with its actual first parent. The event payload's older base
  could count unrelated changes already on main and start extra test jobs.
- Scope requires the expected PR head as the second parent and keeps both
  sides of a rename. An unverified checkout, unknown filename, or Git
  failure selects all guards. Main/manual behavior, area patterns (apart
  from including the scope checker itself), and all test suites are unchanged.
