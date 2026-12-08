## 2026-12-08 -- A merge's migrations and function deploys run in ONE job

Blake, waiting on a fix that was merged but not live: "Runners can't be sped up some how?"

Measured on the merge of #1602: the work was about one minute (10s applying, 24s and 18s
deploying two functions) and it took 8m36s, because the apply and each function were separate
jobs and each waited in GitHub's runner queue on its own (3m15s, 1m29s, 2m58s). The run was
also held 22 minutes behind the previous merge's run, which was slow for the same reason.

- `auto-apply-migrations.yml` is now one job: work out the diff, install the CLI, apply the new
  migrations, deploy the changed functions. One wait per merge.
- The deploy is `scripts/deploy-edge-functions.sh`. It keeps every rule of the called workflow it
  replaces: `main` only, one function at a time, a failure does not stop the rest, and the
  `--no-verify-jwt` list is READ from `deploy-edge-function.yml`, which stays its one home.
- The Supabase CLI is installed BEFORE anything is applied, with a token. On 2026-12-07 the
  install hit GitHub's unauthenticated rate limit after the migration had applied, so a cron job
  existed for fifteen minutes before its function did.
- `deploy-edge-function.yml` is by-hand only now (`workflow_call` removed).
- `scripts/tests/deploy-edge-functions.test.mjs` runs the real script against a fake CLI
  (9 checks, in the Unit job).

Not done here: starting main's test runs after the deploy. GitHub has no job priority and no
way to delay a job without a runner, so it needs main's test triggers rebuilt; left for a
decision.
