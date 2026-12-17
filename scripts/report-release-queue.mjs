// Log workflow creation -> first measured step, including concurrency wait,
// runner scheduling and setup. This observation must never block a release.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function secondsToFirstStep(createdAt, observedAt, attempt) {
  if (Number(attempt) !== 1 || typeof createdAt !== 'string') return null;
  const elapsed = observedAt - Date.parse(createdAt);
  return Number.isFinite(elapsed) && elapsed >= 0 ? Math.floor(elapsed / 1000) : null;
}

async function main(env) {
  if (!env.GITHUB_TOKEN || !/^\d+$/.test(env.GITHUB_RUN_ID ?? '') ||
      !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? '') || Number(env.GITHUB_RUN_ATTEMPT) !== 1) return;
  const observedAt = Date.now();
  const res = await fetch('https://api.github.com/repos/' + env.GITHUB_REPOSITORY + '/actions/runs/' + env.GITHUB_RUN_ID, {
    headers: {Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json'},
    signal: AbortSignal.timeout(4000)
  });
  if (!res.ok) return;
  const run = await res.json();
  const seconds = secondsToFirstStep(run.created_at, observedAt, env.GITHUB_RUN_ATTEMPT);
  if (seconds === null) return;
  const line = 'Time before first measured step (queue + setup): ' + seconds + 's on ' + (env.RUNNER_ARCH || 'unknown architecture');
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, line + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(() => console.log('Queue timing unavailable; continuing.'));
}
