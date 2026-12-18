#!/usr/bin/env node
/* Free the runners a closed pull request's branch is still holding.
 *
 * GitHub does not cancel a branch's queued or running workflow runs when its
 * pull request merges, and this repository does not delete merged branches, so
 * every merge leaves its whole CI fan-out in the queue -- testing code that is
 * already on main. Measured 2026-12-18: 105 jobs were queued and 78 of them
 * belonged to two branches whose pull requests had merged, one `v2 page tests`
 * run alone being 34 jobs. The live branches and main waited behind them.
 *
 * This runs on `pull_request: closed` and cancels what that branch still has
 * in flight. It never touches another branch, never touches a completed run,
 * and never cancels the run it is itself (which would stop it mid-cancel).
 *
 * Run: GH_TOKEN=... BRANCH=... GITHUB_REPOSITORY=owner/repo node scripts/cancel-branch-ci.mjs
 */

/** A run is still spending a slot while it is in any of these states. */
const LIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested', 'action_required']);

/**
 * The runs worth cancelling. Pure, so the choice is testable without GitHub:
 * this branch's own live runs, never this very run.
 */
export function cancellable(runs, { branch, selfRunId }) {
  const self = String(selfRunId || '');
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => r && r.head_branch === branch && LIVE.has(String(r.status)) && String(r.id) !== self)
    .map((r) => ({ id: r.id, name: r.name, status: r.status }));
}

async function main() {
  const token = process.env.GH_TOKEN;
  const branch = process.env.BRANCH;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token) throw new Error('GH_TOKEN is required');
  if (!branch) throw new Error('BRANCH is required');
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'silo-ci' };
  const url = `https://api.github.com/repos/${repo}/actions/runs`
    + `?branch=${encodeURIComponent(branch)}&per_page=100`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`could not list runs for ${branch}: ${res.status}`);
  const body = await res.json();
  const list = cancellable(body.workflow_runs, { branch, selfRunId: process.env.GITHUB_RUN_ID });
  if (!list.length) {
    console.log(`Nothing in flight for ${branch}.`);
    return;
  }
  let freed = 0;
  for (const run of list) {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${run.id}/cancel`,
      { method: 'POST', headers });
    // 409 is GitHub saying the run finished or never truly queued: not a fault.
    if (r.ok || r.status === 409) freed += r.ok ? 1 : 0;
    else console.log(`  could not cancel ${run.id} (${run.name}): ${r.status}`);
    console.log(`  ${r.ok ? 'cancelled' : 'left'} ${run.name} #${run.id} (${run.status})`);
  }
  console.log(`Freed ${freed} of ${list.length} run(s) still held by ${branch}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
}
