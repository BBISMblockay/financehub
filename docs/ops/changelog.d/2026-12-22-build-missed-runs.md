## 2026-12-22 — Scheduled builds: missed runs show, quiet days are not failures

- A scheduled build whose slot passed without a run shows "Missed" on the build and in the builds list. The last-run pill carries the run's note.
- A build that adds rows (append) reads a connected app's "no matches" answer (Gmail's `{}`) as nothing new instead of failing. A build that replaces its rows still fails closed on it.
- A run refused for the answer's shape records what was wrong as its note, not "could not be read".
