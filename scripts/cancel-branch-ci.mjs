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
 * Run: GH_TOKEN=... BRANCH=... TARGET_REPO=owner/repo node scripts/cancel-branch-ci.mjs
 */

/* A run is still spending a slot, or still owed one, in any of these states.
 * Every one of them is also asked of the API below: a state the fetch never
 * asks for is a state this can never cancel, however well the filter reads. */
const LIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested', 'action_required'];
const IS_LIVE = new Set(LIVE);

// Known test-only PR workflows, identified by repository path (not display name).
const PR_TESTS = new Set([
  '.github/workflows/sync-tests.yml',
  '.github/workflows/v2-inventory-tests.yml',
  '.github/workflows/postgrest-embeds.yml',
  '.github/workflows/silo-chat-tests.yml',
  '.github/workflows/v3-tests.yml',
  '.github/workflows/attribution-tests.yml',
  '.github/workflows/po-booking-tests.yml',
  '.github/workflows/owner-pay-review-tests.yml',
  '.github/workflows/public-landing-tests.yml',
  '.github/workflows/publication-tests.yml',
  '.github/workflows/migration-versions.yml',
]);
const fullSha = value => typeof value==='string' && /^[0-9a-f]{40}$/.test(value);
const positiveId = n => /^[1-9][0-9]*$/.test(String(n));
export const PR_TEST_WORKFLOWS = [...PR_TESTS];
export function validScope(s) {
  return !!(s?.branch && s.defaultBranch && s.branch!==s.defaultBranch &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s.repo) && positiveId(s.repoId) &&
    positiveId(s.pr) && fullSha(s.headSha) && typeof s.closedAt==='string' &&
    Number.isFinite(Date.parse(s.closedAt)));
}
export function hasOpenSibling(prs, scope) {
  if (!validScope(scope) || !Array.isArray(prs)) throw Error('Open PR status is not authoritative');
  for (const p of prs) {
    if (!positiveId(p?.number) || p.state!=='open' || p.head?.ref!==scope.branch ||
        String(p.head?.repo?.id)!==String(scope.repoId)) throw Error('Malformed open PR response');
  }
  // Includes the closing PR if REST still sees it open or someone just reopened it.
  return prs.length>0;
}
export function cancellable(runs, scope) {
  if (!validScope(scope) || !Array.isArray(runs)) return [];
  const sameRepo = r => String(r?.id)===String(scope.repoId) &&
    (r.full_name==null || (typeof r.full_name==='string' && r.full_name.toLowerCase()===scope.repo.toLowerCase()));
  return runs.filter(r=>{
    if (!positiveId(r?.id) || String(r.id)===String(scope.selfRunId) ||
        r.event!=='pull_request' || !PR_TESTS.has(r.path) || !IS_LIVE.has(r.status) ||
        r.head_branch!==scope.branch || r.head_sha!==scope.headSha ||
        !sameRepo(r.repository) || !sameRepo(r.head_repository) ||
        !Number.isFinite(Date.parse(r.created_at)) || Date.parse(r.created_at)>Date.parse(scope.closedAt) ||
        !Array.isArray(r.pull_requests)) return false;
    // GitHub empties `pull_requests` once the pull request is CLOSED, which is
    // the only moment this job ever runs -- proved on #1862's own close
    // (2026-12-19): three runs of this exact branch and head commit all carried
    // `pull_requests: []`, while an open PR's run alongside carried its number,
    // so requiring one entry made the whole cleanup a permanent no-op. The
    // association is still exact without it: a `pull_request` run of one of the
    // branch test workflows, in THIS repository, on THIS branch, at the
    // closed PR's exact head commit, created before it closed -- and the
    // open-sibling check above has already refused to act if any pull request
    // still owns the branch. Where the API does carry the association, it must
    // still name this pull request.
    if (r.pull_requests.length===0) return true;
    if (r.pull_requests.length!==1) return false;
    const p=r.pull_requests[0];
    return String(p?.number)===String(scope.pr) && p.head?.ref===scope.branch &&
      p.head.sha===scope.headSha && sameRepo(p.head.repo) && sameRepo(p.base?.repo) && p.base.ref===scope.defaultBranch;
  }).map(r=>({id:r.id,name:r.name,status:r.status,event:r.event}));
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
  // TARGET_REPO, not GITHUB_REPOSITORY: a workflow cannot set an `env` name
  // with the GITHUB_ prefix -- Actions rejects the run at startup -- so the
  // caller passes it under a name of its own. The automatic variable is the
  // fallback for a by-hand run inside a checkout.
  const repo = process.env.TARGET_REPO || process.env.GITHUB_REPOSITORY;
  if (!token) throw new Error('GH_TOKEN is required');
  if (!branch) throw new Error('BRANCH is required');
  if (!repo) throw new Error('TARGET_REPO is required');
  const scope = { branch, repo, repoId: process.env.REPO_ID, pr: process.env.PR_NUMBER,
    headSha: process.env.HEAD_SHA, closedAt: process.env.CLOSED_AT,
    selfRunId: process.env.GITHUB_RUN_ID, defaultBranch: process.env.DEFAULT_BRANCH };
  if (!validScope(scope)) throw Error('Closed PR scope is not authoritative');
  const call = api(token);
  const owner = repo.split('/')[0];

  // Another pull request open on the same branch is still being reviewed, and
  // these runs are ITS checks. Leave them alone. This FAILS CLOSED: if the
  // question cannot be answered, nothing is cancelled, because the cost of
  // guessing wrong is somebody's checks.
  async function checkOpen() {
    const open = await call(`/repos/${repo}/pulls?state=open&head=${encodeURIComponent(owner + ':' + branch)}&per_page=20`);
    if (!open.ok) throw new Error(`could not confirm open pull requests: ${open.status}`);
    return hasOpenSibling(await open.json(), scope);
  }
  if (await checkOpen()) { console.log('An open PR owns this branch; no cleanup.'); return; }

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
      if (!Array.isArray(body?.workflow_runs)) throw Error('Malformed workflow runs response');
      const got = body.workflow_runs;
      runs.push(...got);
      if (got.length < 100) break;
    }
  }

  const list = cancellable(runs,scope);
  if (!list.length) {
    console.log(`Nothing of this branch's own CI is in flight for ${branch}.`);
    return;
  }
  let freed = 0;
  let refused = 0;
  for (const run of list) {
    // Recheck just before cancellation; exact explicit PR association also
    // prevents cancelling a successor PR's CI at the same ref and commit.
    if (await checkOpen()) { console.log('The branch has an open PR now; stopping cleanup.'); return; }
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
