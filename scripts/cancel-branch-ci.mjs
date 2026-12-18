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
 * This runs on `pull_request: closed` and cancels what that branch still has in
 * flight. It never touches another branch, never touches a completed run, never
 * cancels the run it is itself, and -- the two that matter most -- it never
 * touches a run somebody started BY HAND (a dispatched backfill mid-write is
 * exactly the partial state this repo's sync scripts warn about), and it does
 * nothing at all while another pull request is still open on the same branch,
 * whose CI that would be.
 *
 * Run: GH_TOKEN=... BRANCH=... GITHUB_REPOSITORY=owner/repo node scripts/cancel-branch-ci.mjs
 */

/* A run is still spending a slot, or still owed one, in any of these states.
 * Every one of them is also asked of the API below: a state the fetch never
 * asks for is a state this can never cancel, however well the filter reads. */
const LIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested', 'action_required'];
const IS_LIVE = new Set(LIVE);

/* Only CI this branch's own commits started. A `workflow_dispatch` or
 * `repository_dispatch` run is someone's deliberate act -- a backfill, a probe,
 * a by-hand deploy -- and killing one mid-write is worse than a slow queue. */
const OURS = new Set(['push', 'pull_request', 'pull_request_target', 'merge_group']);

/**
 * The runs worth cancelling. Pure, so the choice is testable without GitHub:
 * this branch's own live CI, never a hand-started run, never this very run,
 * never a sibling copy of this same cleanup, and NEVER the default branch --
 * that last guard lives here and not only in the workflow's `if`, because the
 * next caller of this function will not have the workflow's guard.
 */
export function cancellable(runs, { branch, selfRunId, selfWorkflow, defaultBranch = 'main' }) {
  const self = String(selfRunId || '');
  if (!branch || branch === defaultBranch) return [];
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => r && r.head_branch === branch && IS_LIVE.has(String(r.status))
      && OURS.has(String(r.event)) && String(r.id) !== self
      && !(selfWorkflow && r.name === selfWorkflow))
    .map((r) => ({ id: r.id, name: r.name, status: r.status, event: r.event }));
}

const api = (token) => async (path, init) => {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'silo-ci' },
  });
  return res;
};

async function main() {
  const token = process.env.GH_TOKEN;
  const branch = process.env.BRANCH;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token) throw new Error('GH_TOKEN is required');
  if (!branch) throw new Error('BRANCH is required');
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  const call = api(token);
  const owner = repo.split('/')[0];

  // Another pull request open on the same branch is still being reviewed, and
  // these runs are ITS checks. Leave them alone. This FAILS CLOSED: if the
  // question cannot be answered, nothing is cancelled, because the cost of
  // guessing wrong is somebody's checks.
  const open = await call(`/repos/${repo}/pulls?state=open&head=${encodeURIComponent(owner + ':' + branch)}&per_page=20`);
  if (!open.ok) throw new Error(`could not ask whether ${branch} has another open pull request: ${open.status}`);
  const prs = await open.json();
  // REST can still report the pull request that just closed as open, so its own
  // number is excluded the same way this run's own id is.
  const closing = String(process.env.PR_NUMBER || '');
  const others = (Array.isArray(prs) ? prs : []).filter((pr) => String(pr && pr.number) !== closing);
  if (others.length) {
    console.log(`${branch} still has ${others.length} open pull request(s); leaving its runs alone.`);
    return;
  }

  // Ask the server for the live runs only. The newest 100 runs of a busy branch
  // are mostly COMPLETED, so an unfiltered page can miss the queued ones that
  // have been holding a slot longest -- which are the whole point.
  const runs = [];
  for (const status of LIVE) {
    for (let page = 1; page <= 5; page += 1) {
      const res = await call(`/repos/${repo}/actions/runs`
        + `?branch=${encodeURIComponent(branch)}&status=${status}&per_page=100&page=${page}`);
      if (!res.ok) throw new Error(`could not list ${status} runs for ${branch}: ${res.status}`);
      const body = await res.json();
      const got = Array.isArray(body.workflow_runs) ? body.workflow_runs : [];
      runs.push(...got);
      if (got.length < 100) break;
    }
  }

  const list = cancellable(runs, {
    branch,
    selfRunId: process.env.GITHUB_RUN_ID,
    selfWorkflow: process.env.SELF_WORKFLOW,
    defaultBranch: process.env.DEFAULT_BRANCH || 'main',
  });
  if (!list.length) {
    console.log(`Nothing of this branch's own CI is in flight for ${branch}.`);
    return;
  }
  let freed = 0;
  let refused = 0;
  for (const run of list) {
    const r = await call(`/repos/${repo}/actions/runs/${run.id}/cancel`, { method: 'POST' });
    if (r.ok) { freed += 1; console.log(`  cancelled ${run.name} #${run.id} (${run.status})`); continue; }
    // 409 is GitHub saying the run finished or never truly queued: not a fault.
    if (r.status === 409) { console.log(`  already gone: ${run.name} #${run.id}`); continue; }
    refused += 1;
    console.log(`  REFUSED ${run.name} #${run.id}: ${r.status}`);
  }
  console.log(`Freed ${freed} of ${list.length} run(s) still held by ${branch}.`);
  // A refusal means the mechanism has stopped working (a narrowed token, a
  // changed permission). Green here would hide that until the queue filled up.
  if (refused) throw new Error(`${refused} cancel(s) were refused -- this job can no longer free the queue`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
}
