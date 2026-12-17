## 2026-12-16 — A Postgres container that will not start says why

`scripts/tests/shopify-attribution-append-concurrency.py` runs its Docker call with
`capture_output=True`, and `CalledProcessError` prints only the exit code — so when the daemon
refused to create the container, CI carried `returned non-zero exit status 125` and nothing to
act on. It happened twice on 2026-12-16, and the one re-run allowed was spent learning only that
it had happened again.

The fatal `docker run` now raises with docker's own stderr in the message. Only that call: the
readiness loop below it catches `CalledProcessError` on purpose, to retry while Postgres is still
booting, and that behaviour is unchanged.
