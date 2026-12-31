## 2026-12-30 — CI — A merged pull request can give its runners back sooner

The cleanup after a merge needed a runner itself, so it waited 5 to 11 minutes behind the runs it
was there to cancel. Merging a pull request now also queues one tiny job in the exact concurrency
group of each of its four largest test runs, which GitHub's rules say cancels that run as the job is
queued. The existing cleanup is unchanged and still covers the rest, and every unmerged close.
