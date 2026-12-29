## 2026-12-29: A merge also deploys the functions that import what it changed

- An edge function bundles every file it imports. When a merge changed a file that another function borrows (`../silo-chat/…` or `_shared/…`), only the function owning the file was deployed, so the borrower ran the old copy and the Deployment drift check stayed red. The merge now reads the imports and deploys both.
- The drift check and the by-hand deploy install the Supabase CLI with the run's own GitHub token, as the merge job already does. Without it the drift check went red on "rate limit exceeded" before comparing anything.
